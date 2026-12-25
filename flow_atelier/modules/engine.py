"""Async DAG engine.

Given a parsed Conduit and inputs, the engine:

1. Validates the DAG (unknown deps, cycles, invalid regex).
2. Creates a flow via the store.
3. Runs tasks concurrently. All tasks whose deps are satisfied are launched
   in parallel (bounded by ``conduit.max_concurrency``).
4. Handles ``repeat``, fail-fast, per-task timeout, skip propagation via
   conditional dependencies and templating SkipSignals.

The engine is pure business logic: it holds no knowledge of filesystems or
CLIs beyond the ``StoreBase`` / ``ExecutorBase`` interfaces it is given.
"""
from __future__ import annotations

import asyncio
import contextlib
import difflib
import os
import signal
import socket
import sys
import traceback
from collections.abc import Callable, Mapping
from contextvars import ContextVar
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

from flow_atelier.modules.binding import bind_conduit, child_bindings, provenance_note
from flow_atelier.modules.conditions import (
    Dependency,
    DependencyParseError,
    evaluate,
    evaluate_loop_predicate,
    parse_dependencies,
    parse_output_predicate,
)
from flow_atelier.modules.liveness import is_crashed
from flow_atelier.modules.nested_failure import latest_nested_failure, loop_note
from flow_atelier.modules.plan import transitive_dependents
from flow_atelier.modules.templating import (
    SkipSignal,
    TemplateError,
    extract_task_refs,
    extract_template_refs,
    resolve,
    shell_env,
)
from flow_atelier.modules.workspace import workspace_note
from flow_atelier.schemas.conduit import (
    CONDUIT_NAME_RE,
    MAX_NESTED_CONDUIT_DEPTH,
    AgentPermissions,
    Conduit,
    TaskDefinition,
    ToolType,
    inline_child_conduit,
    inline_conduit_name,
    split_harness_tool,
)
from flow_atelier.schemas.flow import parse_flow_id
from flow_atelier.schemas.interaction import InteractionPolicy
from flow_atelier.schemas.log import (
    ExecutionResult,
    IntermediateStep,
    LogEntry,
    StepKind,
    StepRecord,
    TaskEvent,
    UsageLimit,
)
from flow_atelier.schemas.progress import (
    FlowStatus,
    LoopOutcome,
    PendingAsk,
    Progress,
    TaskProgress,
    TaskStatus,
    Workspaces,
)
from flow_atelier.services.executor.base import (
    ExecutorBase,
    FlowContext,
    check_delegation_depth,
)
from flow_atelier.services.executor.bash import to_bash_path
from flow_atelier.services.executor.hitl import ApprovalRejected
from flow_atelier.services.executor.prompt_sink import AskQuestion
from flow_atelier.services.store.base import StoreBase

TaskEventCallback = Callable[[TaskEvent], None]
FlowStartedCallback = Callable[[str], None]
TaskStartingCallback = Callable[[str, str], None]


class ConduitValidationError(ValueError):
    pass


class ConduitCycleError(ConduitValidationError):
    """Raised when nested ``tool:conduit`` runs form a cycle or exceed depth."""


# Margin added to conduit.timeout for the engine's backstop wait_for, so
# executors that self-enforce ctx.timeout always finish gracefully first.
BACKSTOP_GRACE_SECONDS = 5

# Waiting out an agent's usage limit: how long past the stated reset to
# retry, and how long to wait when the agent did not say when it resets.
USAGE_LIMIT_MARGIN_SECONDS = 60
USAGE_LIMIT_UNKNOWN_RESET_SECONDS = 1800

# Printed once per run when an agent task starts with full permissions nobody
# chose. Choosing any level, full included, silences it.
PERMISSIONS_NOTICE = (
    "[flow-atelier] note: agents run with full permissions (they can edit files "
    "and run commands). Set permissions: edits or read-only on the task, or "
    "ATELIER_AGENT_PERMISSIONS for every run, to limit them; see "
    "https://flow-atelier.andesprit.com/docs/configuration/security/#agent-permissions"
)


def _now() -> str:
    """Return the current UTC timestamp as an ISO-8601 ``Z`` suffixed string.

    :returns: ISO-8601 timestamp ending with ``Z``.
    """
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


_current_task_ctx: ContextVar[str] = ContextVar("current_task_name", default="")
_current_flow_ctx: ContextVar[str] = ContextVar("current_flow_id", default="")
_nested_path_ctx: ContextVar[tuple[tuple[str, int, int], ...]] = ContextVar(
    "nested_task_path", default=()
)


def current_nested_path() -> tuple[tuple[str, int, int], ...]:
    """Return the calling task and pass of each enclosing nested flow."""
    return _nested_path_ctx.get()


def current_flow_id(default: str = "") -> str:
    """Return the flow id of the run executing on this task (child-aware).

    Public accessor over the internal ``_current_flow_ctx`` ContextVar so
    callers outside this module don't depend on the private name.

    :param default: value to return when no flow context is set.
    :returns: the current flow id, or ``default``.
    """
    return _current_flow_ctx.get(default)


def current_task(default: str = "") -> str:
    """Return the name of the task currently executing on this run.

    Public accessor over the internal ``_current_task_ctx`` ContextVar.

    :param default: value to return when no task context is set.
    :returns: the current task name, or ``default``.
    """
    return _current_task_ctx.get(default)


def resolve_executor(executors: dict[str, ExecutorBase], tool: str) -> ExecutorBase | None:
    """Look up the executor for ``tool``, binding model and effort when named.

    ``harness:<name>:<model>[:<effort>]`` shares the ``harness:<name>``
    executor; the suffixes yield a *copy* pinned to them, so two tasks naming
    the same harness with different models run side by side without one
    rebinding the other.

    :param executors: mapping of tool string to executor.
    :param tool: a task's ``tool`` string.
    :returns: the executor, or ``None`` when no executor is registered.
    """
    base, model, effort = split_harness_tool(tool)
    executor = executors.get(base)
    if executor is None or model is None:
        return executor
    return executor.with_model(model, effort)  # type: ignore[attr-defined]


def accepted_input_keys(conduit: Conduit) -> set[str]:
    """Return every input key ``conduit`` can use.

    A key counts when it is declared under ``inputs:`` or referenced as
    ``{{inputs.<key>}}`` in a task body or a task ``inputs:`` map (a
    ``tool:conduit`` forward). Any other key the engine silently drops, so
    callers reject those before a run starts or a schedule is installed.

    :param conduit: the parsed conduit.
    :returns: the set of input keys the conduit declares or references.
    """
    accepted = set(conduit.inputs)
    for t in conduit.tasks:
        for template in (
            t.task, t.session or "", *(v for v in t.inputs.values() if isinstance(v, str))
        ):
            accepted |= {r.value for r in extract_template_refs(template) if r.kind == "input"}
    return accepted


def check_unknown_inputs(
    conduit: Conduit, inputs: Mapping[str, Any], *, subject: str
) -> None:
    """Raise when ``inputs`` carries a key ``conduit`` can never use.

    The engine drops such a key, so a typo of a required key would fail as
    *missing* without naming what was sent, and a typo of a key with a
    default would quietly run with the default. The message names every
    bad key, suggests the closest accepted key, and lists what the conduit
    accepts.

    :param conduit: the parsed conduit the inputs are meant for.
    :param inputs: the supplied input map.
    :param subject: what carried the inputs, e.g. ``"schedule for 'hello'"``;
        it leads the message.
    :raises ValueError: when a key is neither declared nor referenced.
    """
    accepted = accepted_input_keys(conduit)
    unknown = sorted(set(inputs) - accepted)
    if not unknown:
        return
    hint = "".join(
        f" (did you mean {close[0]!r} for {key!r}?)"
        for key in unknown
        if (close := difflib.get_close_matches(key, sorted(accepted), n=1))
    )
    accepts = (
        f"{conduit.name!r} accepts inputs: {sorted(accepted)}"
        if accepted
        else f"{conduit.name!r} accepts no inputs"
    )
    raise ValueError(f"{subject} has unknown inputs: {unknown}{hint}; {accepts}")


def validate_conduit(conduit: Conduit) -> dict[str, list[Dependency]]:
    """Validate the conduit DAG and return its parsed dependency map.

    Two responsibilities, both load-bearing: it *validates* the DAG (unknown
    dependencies, cycles, invalid regexes, stray template references) and it
    *parses* each task's ``depends_on`` into :class:`Dependency` objects, which
    the run loop later relies on. Raises on any validation failure.

    :param conduit: parsed conduit whose tasks/dependencies to validate.
    :returns: mapping of task name to its list of parsed dependencies.
    """
    tools = {t.name: t.tool for t in conduit.tasks}
    task_names = tools.keys()
    parsed: dict[str, list[Dependency]] = {}
    for t in conduit.tasks:
        try:
            parsed_deps = parse_dependencies(t.depends_on)
        except DependencyParseError as e:
            raise ConduitValidationError(
                f"task {t.name!r}: {e}"
            ) from e
        for d in parsed_deps:
            if d.task not in task_names:
                raise ConduitValidationError(
                    f"task {t.name!r} depends on unknown task {d.task!r}"
                )
        parsed[t.name] = parsed_deps

    # Cycle detection via DFS
    WHITE, GREY, BLACK = 0, 1, 2
    color = {name: WHITE for name in parsed}

    def visit(name: str, stack: list[str]) -> None:
        """DFS-visit ``name``, raising on grey-revisit cycles.

        :param name: task name to visit next.
        :param stack: current DFS stack used to render cycle paths.
        """
        if color[name] == GREY:
            cycle = " -> ".join(stack[stack.index(name):] + [name])
            raise ConduitValidationError(f"circular dependency: {cycle}")
        if color[name] == BLACK:
            return
        color[name] = GREY
        stack.append(name)
        for d in parsed[name]:
            visit(d.task, stack)
        stack.pop()
        color[name] = BLACK

    for name in parsed:
        visit(name, [])

    # Template refs must point at a (transitive) dependency: resolution
    # order is otherwise a scheduling race — the ref resolves if the
    # other task happens to finish first and silently skips if not.
    closure: dict[str, set[str]] = {}

    def reachable(name: str) -> set[str]:
        """Return the set of task names transitively reachable from ``name``.

        :param name: task whose dependency closure to compute.
        """
        if name not in closure:
            deps = {d.task for d in parsed[name]}
            closure[name] = deps.union(
                *(reachable(d) for d in deps)
            ) if deps else set()
        return closure[name]

    for t in conduit.tasks:
        # A literal tool:conduit target becomes a single filesystem path
        # component at read time; reject traversal at author time. Templated
        # targets are skipped here (resolved/validated at run time).
        if (
            t.tool == ToolType.conduit
            and "{{" not in t.task
            and not CONDUIT_NAME_RE.match(t.task.strip())
            and not (
                t.tasks is not None
                and t.task == inline_conduit_name(conduit.name, t.name)
            )
        ):
            raise ConduitValidationError(
                f"task {t.name!r}: tool:conduit target {t.task!r} is not a valid "
                "conduit name (letters, digits, '_' and '-' only)"
            )

        allowed = reachable(t.name)
        other = t.different_harness_from
        if other is not None and (
            other not in allowed or not tools[other].startswith("harness:")
            or not t.tool.startswith("harness:")
        ):
            raise ConduitValidationError(
                f"task {t.name!r}: different_harness_from requires two harness tasks "
                f"and {other!r} in its depends_on chain"
            )
        targets = [t.task, *([t.session] if t.session else [])]
        if t.tool == ToolType.conduit:
            targets += [v for v in t.inputs.values() if isinstance(v, str)]
        for template in targets:
            for ref in extract_template_refs(template):
                # `.tool` and `.workspace` carry no output, so they cannot
                # race — but holding them to the same dependency rule keeps a
                # label, or the directory a result came out of, pinned to the
                # same edge as the result it describes.
                if ref.kind in ("task", "task_tool", "task_workspace"):
                    if ref.value not in task_names:
                        raise ConduitValidationError(
                            f"task {t.name!r} references unknown task "
                            f"{ref.value!r}"
                        )
                    if ref.value not in allowed:
                        raise ConduitValidationError(
                            f"task {t.name!r} references {ref.value!r} which is "
                            f"not in its depends_on chain; add it as a dependency"
                        )
                elif ref.kind == "loop":
                    if t.repeat <= 1:
                        raise ConduitValidationError(
                            f"task {t.name!r} uses {{{{{ref.raw}}}}} but does "
                            f"not loop (repeat is 1); loop.* is only available "
                            f"when repeat > 1"
                        )
                elif ref.kind == "unknown":
                    raise ConduitValidationError(
                        f"task {t.name!r} has an unrecognized template "
                        f"expression {{{{{ref.raw}}}}}"
                    )
                # ref.kind == "input": not validated — inputs may be supplied
                # at run time via --input or HITL, so they need not be declared.

        if t.tasks is not None:
            try:
                validate_conduit(inline_child_conduit(conduit, t))
            except ConduitValidationError as exc:
                raise ConduitValidationError(
                    f"{conduit.name}.{t.name}.{exc}"
                ) from exc

    return parsed


def _upstream_tasks(parsed: dict[str, list[Dependency]], name: str) -> set[str]:
    """Return every task ``name`` depends on, directly or through others.

    :param parsed: ``{task_name: [parsed deps]}`` from :func:`validate_conduit`.
    :param name: the task whose dependency chain to collect.
    :returns: the names of all its direct and transitive dependencies.
    """
    found: set[str] = set()
    frontier = [name]
    while frontier:
        for dep in parsed[frontier.pop()]:
            if dep.task not in found:
                found.add(dep.task)
                frontier.append(dep.task)
    return found


class Engine:
    """Async DAG executor for :class:`Conduit` definitions.

    :param executors: mapping of tool string (e.g. ``"tool:bash"``) to executor
    :param store: :class:`StoreBase` used to read conduits and persist flow state
    """

    def __init__(
        self,
        executors: dict[str, ExecutorBase],
        store: StoreBase,
        loop_history_limit: int = 10,
        loop_history_entry_chars: int = 40000,
        usage_limit_max_wait: float = 21600,
        agent_permissions: AgentPermissions | None = None,
        step_instructions: Callable[[Path], str] | None = None,
    ) -> None:
        """Wire the engine with its executor registry and persistence store.

        :param executors: mapping of tool string to :class:`ExecutorBase`.
        :param store: :class:`StoreBase` used to read conduits and persist flow state.
        :param loop_history_limit: max iterations ``{{loop.history}}`` renders,
            newest kept; <= 0 means unlimited.
        :param loop_history_entry_chars: max characters per rendered
            ``{{loop.history}}`` entry; <= 0 means unlimited.
        :param usage_limit_max_wait: seconds one task may spend waiting for
            its agent's usage limit to reset before it fails; <= 0 fails at
            once.
        :param agent_permissions: what agent tasks may do when a task names
            no ``permissions`` of its own; ``None`` when nobody chose, which
            runs them with ``full`` permissions and prints
            :data:`PERMISSIONS_NOTICE`.
        """
        self.executors = executors
        self.store = store
        self.loop_history_limit = loop_history_limit
        self.loop_history_entry_chars = loop_history_entry_chars
        self.usage_limit_max_wait = usage_limit_max_wait
        self.agent_permissions = agent_permissions
        self.step_instructions = step_instructions
        # One turn at a time per named agent session, keyed by (scope, name).
        self._session_locks: dict[tuple[str, str], asyncio.Lock] = {}
        # Top-level runs that already printed PERMISSIONS_NOTICE.
        self._permissions_noticed: set[str] = set()

    def _check_independent_harnesses(self, conduit: Conduit) -> None:
        """Check effective bindings before either task can edit the checkout."""
        tools = {task.name: split_harness_tool(task.tool)[0] for task in conduit.tasks}
        for task in conduit.tasks:
            other = task.different_harness_from
            if other is None:
                continue
            pair = []
            for name in (other, task.name):
                tool = tools[name]
                executor = self.executors.get(tool)
                if executor is None:
                    raise ConduitValidationError(f"task {name!r}: missing harness {tool!r}")
                ok, reason = executor.is_available()
                if not ok:
                    raise ConduitValidationError(f"task {name!r}: {tool} unavailable: {reason}")
                # Registry aliases can register separate executors for the same launcher.
                pair.append(getattr(executor, "launch_cmd", executor))
            if pair[0] == pair[1]:
                raise ConduitValidationError(
                    f"tasks {other!r} and {task.name!r} require different harnesses"
                )

    async def _notice_permissions(
        self, t: TaskDefinition, conduit: Conduit, scope: str, flow_id: str, iteration: int
    ) -> None:
        """Say once per run that an agent runs with permissions nobody chose.

        Not for a conduit whose ``interaction.permissions`` sends requests to
        a person or a supervisor: they see each request before it is allowed.
        The line goes to stderr and into the task's steps, so the run page
        shows it too. ``atelier logs`` does not: it shows a finished try's
        steps from its log entry, which the line is not part of.

        :param t: the task about to run.
        :param conduit: the conduit it belongs to.
        :param scope: the top-level run's flow id, shared by its nested runs.
        :param flow_id: the flow ``t`` runs in.
        :param iteration: the iteration ``t`` starts at.
        """
        if (
            not t.tool.startswith("harness:")
            or t.permissions is not None
            or self.agent_permissions is not None
            or (conduit.interaction and conduit.interaction.permissions != "approve_all")
            or scope in self._permissions_noticed
        ):
            return
        self._permissions_noticed.add(scope)
        print(PERMISSIONS_NOTICE, file=sys.stderr, flush=True)
        await self.store.append_step(
            flow_id,
            StepRecord(
                task=t.name,
                iteration=iteration,
                step=IntermediateStep(kind=StepKind.interaction, text=PERMISSIONS_NOTICE),
            ),
        )

    def _usage_limit_wait(
        self, result: ExecutionResult, waited: float
    ) -> float | None:
        """Return how long to wait before retrying a turn refused for usage.

        :param result: the failed attempt's result.
        :param waited: seconds this task already spent waiting for limits.
        :returns: seconds to sleep, or ``None`` when the failure is not a usage
            limit or its reset is past the task's waiting budget.
        """
        limit = result.usage_limit
        if limit is None:
            return None
        if limit.resets_at is None:
            wait = float(USAGE_LIMIT_UNKNOWN_RESET_SECONDS)
        else:
            reset = datetime.fromisoformat(limit.resets_at)
            wait = max(
                (reset - datetime.now(UTC)).total_seconds(), 0.0
            ) + USAGE_LIMIT_MARGIN_SECONDS
        if waited + wait > self.usage_limit_max_wait:
            return None
        return wait

    async def _wait_for_usage_limit(
        self,
        flow_id: str,
        progress: Progress,
        t: TaskDefinition,
        iteration: int,
        result: ExecutionResult,
        wait: float,
    ) -> None:
        """Record and sleep through a usage-limit wait, then let the task retry.

        The task stays running, with the wait as its progress reason, so
        ``atelier status`` and the dashboard say why nothing is happening.
        ``atelier stop`` cancels the sleep like any running task.

        :param flow_id: the flow the task belongs to.
        :param progress: the flow's progress record, persisted with the reason.
        :param t: the waiting task.
        :param iteration: the iteration being retried.
        :param result: the attempt the agent refused.
        :param wait: seconds to sleep.
        """
        until = datetime.now().astimezone() + timedelta(seconds=wait)
        until_text = until.strftime("%Y-%m-%d %H:%M %Z")
        reason = f"usage limit reached; waiting until {until_text} to retry"
        task_progress = progress.tasks.get(t.name)
        if task_progress is not None:
            task_progress.reason = reason
            self.store.write_progress(flow_id, progress)
        detail = result.usage_limit.detail if result.usage_limit else ""
        print(
            f"[flow-atelier] {t.name}: {reason}" + (f" ({detail})" if detail else ""),
            file=sys.stderr,
            flush=True,
        )
        await self.store.append_step(
            flow_id,
            StepRecord(
                task=t.name,
                iteration=iteration,
                step=IntermediateStep(kind=StepKind.stderr, text=reason),
            ),
        )
        await asyncio.sleep(wait)
        if task_progress is not None:
            task_progress.reason = None
            self.store.write_progress(flow_id, progress)

    # ------------------------------------------------------------------ public

    async def run(
        self,
        conduit: Conduit,
        inputs: dict[str, Any],
        parent_flow_id: str | None = None,
        on_task_event: TaskEventCallback | None = None,
        on_flow_started: FlowStartedCallback | None = None,
        on_task_starting: TaskStartingCallback | None = None,
        show_steps: bool = True,
        working_dir: Path | None = None,
        flow_id: str | None = None,
        resume_from: str | None = None,
        ancestor_conduits: tuple[str, ...] = (),
        stoppable: bool = False,
        invoking_task: str | None = None,
        task_agents: Mapping[str, str] | None = None,
        workspaces: Workspaces | None = None,
        session_scope: str | None = None,
        stop_event: asyncio.Event | None = None,
    ) -> str:
        """Execute a conduit to completion, returning the flow id.

        :param conduit: parsed :class:`Conduit` definition
        :param inputs: conduit input map (must cover all required keys)
        :param parent_flow_id: parent flow id for nested ``tool:conduit`` runs
        :param on_task_event: optional callback invoked after each task
            iteration with a :class:`TaskEvent`; used by the CLI renderer.
        :param on_flow_started: optional callback invoked with the new flow
            id, immediately after it is created and before any task runs.
            Lets callers (e.g. the CLI) record the id so they can surface it
            even if the flow later fails. It is forwarded to nested
            ``tool:conduit`` runs, so it fires again for each child: the first
            call of a fresh run is this flow. Not called for a resumed flow.
        :param on_task_starting: optional callback invoked once per task as it
            transitions to running for the first time, with ``(task_name, tool)``.
        :param show_steps: whether nested executors should surface per-step
            progress events.
        :param working_dir: working directory for task execution.
        :param flow_id: optional pre-generated flow id; when ``None`` the
            store generates one. Ignored when ``resume_from`` is set.
        :param resume_from: flow id of a prior failed run to resume; skips
            already-completed tasks and reuses their persisted outputs.
        :param ancestor_conduits: names of the conduits already on the nested
            ``tool:conduit`` call stack above this run; used to detect cycles
            and bound recursion depth. Empty for a top-level run.
        :param stop_event: a cooperative stop request from a local worker.
        :param stoppable: when True and this is a top-level run, install a
            ``SIGTERM`` handler that gracefully cancels the run and finalizes
            it as ``stopped`` (the ``atelier stop`` path). Off by default so
            nested runs and the shared scheduler daemon never hijack SIGTERM.
        :param invoking_task: for nested ``tool:conduit`` runs, the name of the
            parent step that spawned this child; recorded on the child's
            progress so resume can match the right child when a parent has two
            steps invoking the same sub-conduit. ``None`` for top-level runs.
        :param task_agents: agent selections relative to this conduit. Direct
            choices are already applied; dotted choices are forwarded only
            through their named calling task to each child invocation.
        :param workspaces: the separate checkouts already created for some of
            this run's tasks, recorded on progress before anything executes and
            used as those tasks' working directory. Every other task keeps
            ``working_dir``. Not forwarded to nested ``tool:conduit`` runs, for
            the same reason ``task_agents`` is not.
        :param session_scope: flow id under which named agent sessions are
            saved. ``None`` for a top-level run, which uses its own flow id;
            forwarded to nested ``tool:conduit`` runs so a task in a child that
            is run again and again can continue the session an earlier child
            started.
        :returns: the new flow id on success
        :raises ConduitValidationError: DAG is invalid (cycle, unknown dep, bad regex)
        :raises ConduitCycleError: nested conduits form a cycle or exceed depth
        :raises DelegationLimitError: this process is inside too many other runs
        :raises ValueError: required inputs are missing
        :raises ApprovalRejected: a person did not approve a step
        :raises Exception: first task failure propagates after fail-fast cancel
        """
        with contextlib.ExitStack() as locks:
            return await self._run(
                conduit, inputs, parent_flow_id, on_task_event, on_flow_started,
                on_task_starting, show_steps, working_dir, flow_id, resume_from,
                ancestor_conduits, stoppable, invoking_task, task_agents,
                workspaces, session_scope, locks=locks, stop_event=stop_event,
            )

    async def _run(
        self,
        conduit: Conduit,
        inputs: dict[str, Any],
        parent_flow_id: str | None = None,
        on_task_event: TaskEventCallback | None = None,
        on_flow_started: FlowStartedCallback | None = None,
        on_task_starting: TaskStartingCallback | None = None,
        show_steps: bool = True,
        working_dir: Path | None = None,
        flow_id: str | None = None,
        resume_from: str | None = None,
        ancestor_conduits: tuple[str, ...] = (),
        stoppable: bool = False,
        invoking_task: str | None = None,
        task_agents: Mapping[str, str] | None = None,
        workspaces: Workspaces | None = None,
        session_scope: str | None = None,
        *,
        locks: contextlib.ExitStack,
        stop_event: asyncio.Event | None = None,
    ) -> str:
        if not ancestor_conduits:
            check_delegation_depth()
        # Guard nested tool:conduit recursion before any flow dir is created:
        # a self- or mutually-referential conduit would otherwise recurse
        # until the host exhausts the stack or the disk fills.
        if conduit.name in ancestor_conduits:
            chain = " -> ".join((*ancestor_conduits, conduit.name))
            raise ConduitCycleError(f"nested conduit cycle detected: {chain}")
        if len(ancestor_conduits) >= MAX_NESTED_CONDUIT_DEPTH:
            chain = " -> ".join((*ancestor_conduits, conduit.name))
            raise ConduitCycleError(
                f"nested conduit depth exceeded {MAX_NESTED_CONDUIT_DEPTH}: {chain}"
            )

        # Absolute dir the conduit loaded from, backing {{conduit_dir}}.
        # None when the conduit isn't registered in the store (e.g. ad-hoc run).
        try:
            conduit_dir = self.store.conduit_dir(conduit.name)
        except FileNotFoundError:
            conduit_dir = None

        # Apply declared defaults, then require inputs that have none.
        # Defaults bypass resolve(), which is single-pass, so a substituted
        # default value is never re-scanned — resolve {{conduit_dir}} here (D5).
        def _apply_default(value: Any) -> Any:
            if conduit_dir is not None and isinstance(value, str):
                return value.replace("{{conduit_dir}}", str(conduit_dir))
            return value

        inputs = {
            **{
                k: _apply_default(spec.default)
                for k, spec in conduit.inputs.items()
                if spec.default is not None
            },
            **inputs,
        }
        missing = [k for k in conduit.inputs if k not in inputs]
        if missing:
            raise ValueError(f"missing required inputs: {missing}")

        parsed_deps = validate_conduit(conduit)
        self._check_independent_harnesses(conduit)

        instructions = ""
        if self.step_instructions and any(t.tool.startswith("harness:") for t in conduit.tasks):
            instructions = self.step_instructions(working_dir or Path.cwd())

        if resume_from is not None:
            flow_id = resume_from
        else:
            flow_id = self.store.create_flow(
                conduit.name, inputs, parent_flow_id, flow_id=flow_id,
                project=(working_dir or Path.cwd()).resolve(),
            )
        if not locks.enter_context(self.store.lock_writer(flow_id)):
            raise ValueError(f"flow {flow_id} already has an active writer")
        if resume_from is not None:
            prior = self.store.read_progress(flow_id)
            if prior.status not in (FlowStatus.failed, FlowStatus.running):
                raise ValueError(f"cannot resume a {prior.status.value} flow")
            prior_outputs = self.store.read_outputs(flow_id)
        _current_flow_ctx.set(flow_id)
        session_scope = session_scope or flow_id
        if on_flow_started is not None and resume_from is None:
            try:
                on_flow_started(flow_id)
            except Exception as cb_exc:  # noqa: BLE001
                # Caller-supplied callback bugs must never break the flow.
                print(
                    f"[flow-atelier] on_flow_started callback raised: "
                    f"{type(cb_exc).__name__}: {cb_exc}",
                    file=sys.stderr,
                )
                traceback.print_exc(file=sys.stderr)

        # Engine bookkeeping (run dir, invoking step) lives on progress, NOT in
        # input.yaml, so it can never collide with a user-declared input or leak
        # into the {{inputs.*}} namespace on resume. On resume, recover the prior
        # values when this run doesn't supply fresh ones.
        if working_dir:
            run_path = str(working_dir.resolve())
        elif resume_from is not None:
            run_path = prior.run_path
        else:
            run_path = str(Path.cwd())
        if invoking_task is None and resume_from is not None:
            invoking_task = prior.invoking_task

        # Only a top-level stoppable run installs a graceful-stop SIGTERM
        # handler; record that on progress so ``atelier stop`` can refuse flows
        # (daemon/serve/nested) that share or hijack the process's SIGTERM.
        install_stop_handler = stoppable and not ancestor_conduits

        progress = Progress(
            status=FlowStatus.running,
            tasks={
                t.name: TaskProgress(status=TaskStatus.pending, of=t.repeat)
                for t in conduit.tasks
            },
            started_at=prior.started_at if resume_from and prior.pending_ask else _now(),
            heartbeat_at=datetime.fromisoformat(_now()),
            runner_pid=os.getpid(),
            runner_host=socket.gethostname(),
            run_path=run_path,
            invoking_task=invoking_task,
            stoppable=install_stop_handler,
            task_agents=dict(task_agents or {}),
            workspaces=workspaces,
        )
        self.store.write_progress(flow_id, progress)

        # A quiet tool or human prompt still owns its writer lease.
        loop = asyncio.get_running_loop()

        def heartbeat() -> None:
            nonlocal timer
            timer = loop.call_later(15, heartbeat)
            progress.heartbeat_at = datetime.fromisoformat(_now())
            self.store.write_heartbeat(flow_id, progress)

        timer = loop.call_later(15, heartbeat)
        locks.callback(lambda: timer.cancel())

        # Mutable runtime state
        statuses: dict[str, TaskStatus] = {
            t.name: TaskStatus.pending for t in conduit.tasks
        }
        outputs: dict[str, str] = {}
        skip_reasons: dict[str, str] = {}
        task_map = {t.name: t for t in conduit.tasks}
        # What `{{<task>.tool}}` resolves to: the tool each task runs on in
        # *this* flow. Selections are already applied to ``conduit``, so this
        # is the effective choice, not the recipe's default.
        effective_tools = {name: t.tool for name, t in task_map.items()}
        # Where each task works, backing ``{{<task>.workspace}}`` and the cwd
        # handed to its executor: its own checkout when one was created for it,
        # otherwise the run's shared directory (the process's, when unset).
        shared_dir = str(Path(working_dir).resolve()) if working_dir else str(Path.cwd())
        given = dict(workspaces.paths) if workspaces is not None else {}
        task_dirs = {name: given.get(name, shared_dir) for name in task_map}

        # Seed state from prior run when resuming
        prior_iterations: dict[str, list[str]] = {}
        if resume_from is not None:
            for tname, tp in prior.tasks.items():
                # A completed task with no saved output (a run from before
                # outputs were written first, killed between the two
                # writes) runs again rather than passing on an empty answer.
                if (
                    tp.status == TaskStatus.completed
                    and prior_outputs.get(tname) is not None
                ):
                    statuses[tname] = TaskStatus.completed
                    outputs[tname] = prior_outputs[tname]
                    progress.tasks[tname] = tp
            # Rebuild loop history for tasks that will re-run, so they
            # continue at the next iteration with {{loop.*}} context intact.
            # Append order is chronological even across repeated resumes.
            executed: dict[str, str] = {}
            for entry in self.store.read_logs(flow_id):
                # A failed try that a loop counted is history too.
                if entry.exit_code != 0 and not entry.extra.get("failed_try"):
                    continue
                executed[entry.task] = entry.tool
                if statuses.get(entry.task) == TaskStatus.completed:
                    continue
                prior_iterations.setdefault(entry.task, []).append(
                    _try_text(entry, entry.iteration, entry.of)
                )
            # Work this resume keeps rather than redoes was produced by the tool
            # the log recorded, which is not necessarily the one the recipe
            # names now. Pin that history so the label a downstream prompt
            # carries — and the agent this run reports for the task — is the
            # one that actually did it.
            for tname, tool in executed.items():
                current = effective_tools.get(tname)
                if statuses.get(tname) != TaskStatus.completed:
                    continue
                if current is None or current == tool:
                    continue
                # Agents only, on both sides: a task the recipe has since
                # turned into a `tool:` step, or that was one, has no agent to
                # attribute and must not have one recorded for it.
                if not (tool.startswith("harness:") and current.startswith("harness:")):
                    continue
                effective_tools[tname] = tool
                progress.task_agents[tname] = tool
            self.store.write_progress(flow_id, progress)

        runtime_inputs = dict(inputs)  # mutable copy (HITL may append)

        semaphore = asyncio.Semaphore(conduit.max_concurrency)
        running: dict[str, asyncio.Task[None]] = {}
        failed = False
        failure_error: Exception | None = None

        def _safe_emit(event: TaskEvent) -> None:
            """Forward ``event`` to ``on_task_event``, swallowing callback errors.

            :param event: :class:`TaskEvent` to dispatch to the renderer.
            """
            if on_task_event is None:
                return
            try:
                on_task_event(event)
            except Exception as cb_exc:  # noqa: BLE001
                # Renderer bugs must never break the flow.
                print(
                    f"[flow-atelier] on_task_event callback raised: "
                    f"{type(cb_exc).__name__}: {cb_exc}",
                    file=sys.stderr,
                )
                traceback.print_exc(file=sys.stderr)

        def emit_event(
            t: TaskDefinition,
            iteration: int,
            result: ExecutionResult,
            duration: float,
            loop_condition_met: bool | None = None,
        ) -> None:
            """Emit a TaskEvent for a completed/failed iteration.

            :param t: task definition that just executed.
            :param iteration: 1-based iteration index within ``t.repeat``.
            :param result: :class:`ExecutionResult` returned by the executor.
            :param duration: wall-clock duration of the iteration in seconds.
            """
            _safe_emit(
                TaskEvent(
                    flow_id=flow_id,
                    task=t.name,
                    tool=t.tool,
                    iteration=iteration,
                    of=t.repeat,
                    exit_code=result.exit_code,
                    duration_seconds=round(duration, 3),
                    output=result.output,
                    stdout=result.stdout,
                    stderr=result.stderr,
                    success=result.success,
                    status=TaskStatus.completed if result.success else TaskStatus.failed,
                    live_streamed=result.live_streamed or t.interactive,
                    loop_condition_met=loop_condition_met,
                    steps=result.steps,
                )
            )

        def emit_disposition(
            name: str, status: TaskStatus, reason: str = ""
        ) -> None:
            """Emit a TaskEvent for a non-running disposition (skip/cancel).

            :param name: task name whose disposition is being reported.
            :param status: terminal :class:`TaskStatus` (skipped or cancelled).
            :param reason: optional human-readable reason for the disposition.
            """
            t = task_map[name]
            _safe_emit(
                TaskEvent(
                    flow_id=flow_id,
                    task=t.name,
                    tool=t.tool,
                    of=t.repeat,
                    success=False,
                    status=status,
                    reason=reason,
                )
            )

        def mark_skipped(name: str, reason: str) -> None:
            """Mark a task as skipped, persist progress, and emit a disposition.

            :param name: task name being skipped.
            :param reason: human-readable explanation for the skip.
            """
            statuses[name] = TaskStatus.skipped
            skip_reasons[name] = reason
            progress.tasks[name] = TaskProgress(
                status=TaskStatus.skipped,
                of=task_map[name].repeat,
                reason=reason,
            )
            self.store.write_progress(flow_id, progress)
            emit_disposition(name, TaskStatus.skipped, reason)

        def mark_running(
            name: str, iteration: int, start_iteration: int = 1
        ) -> None:
            """Transition a task to running state and persist progress.

            :param name: task name entering the running state.
            :param iteration: 1-based iteration number about to execute.
            :param start_iteration: first iteration this run executes (> 1
                when resuming); the starting callback fires on it.
            """
            statuses[name] = TaskStatus.running
            progress.tasks[name] = TaskProgress(
                status=TaskStatus.running,
                iteration=iteration,
                of=task_map[name].repeat,
            )
            progress.current_tasks = [
                n for n, s in statuses.items() if s == TaskStatus.running
            ]
            self.store.write_progress(flow_id, progress)
            if iteration == start_iteration and on_task_starting is not None:
                try:
                    on_task_starting(name, task_map[name].tool)
                except Exception:  # noqa: BLE001
                    pass

        def mark_completed(
            name: str, iteration: int, reason: str = "",
            loop_outcome: LoopOutcome | None = None,
        ) -> None:
            """Mark a task as completed at ``iteration`` and persist progress.

            :param name: task name that has finished successfully.
            :param iteration: 1-based iteration number that completed the task.
            :param reason: optional note recorded on the task progress
                (e.g. loop exhaustion without a predicate match).
            """
            statuses[name] = TaskStatus.completed
            progress.tasks[name] = TaskProgress(
                status=TaskStatus.completed,
                iteration=iteration,
                of=task_map[name].repeat,
                reason=reason or None,
                loop_outcome=loop_outcome,
            )
            progress.current_tasks = [
                n for n, s in statuses.items() if s == TaskStatus.running
            ]
            self.store.write_progress(flow_id, progress)

        def mark_failed(
            name: str, reason: str = "", loop_outcome: LoopOutcome | None = None
        ) -> None:
            """Mark a task as failed and persist progress.

            :param name: task name that has failed.
            :param reason: human-readable explanation for the failure,
                surfaced in the status ``reason`` column (empty -> None).
            """
            statuses[name] = TaskStatus.failed
            progress.tasks[name] = TaskProgress(
                status=TaskStatus.failed,
                iteration=progress.tasks[name].iteration,
                of=task_map[name].repeat,
                reason=reason or None,
                loop_outcome=loop_outcome,
            )
            self.store.write_progress(flow_id, progress)

        async def run_task(t: TaskDefinition) -> None:
            """Execute one task end-to-end including repeats and loop predicates.

            :param t: task definition to execute.
            """
            nonlocal failed, failure_error
            _current_task_ctx.set(t.name)
            _current_flow_ctx.set(flow_id)
            try:
                # Resolve {{task.output}} templates now (inputs resolved per-iteration)
                unavailable = {
                    n for n, s in statuses.items()
                    if s in (TaskStatus.skipped, TaskStatus.failed, TaskStatus.cancelled)
                }
                loop_history: list[str] = list(prior_iterations.get(t.name, []))
                start_iteration = min(len(loop_history) + 1, t.repeat)

                # {{conduit_dir}} is engine-computed in the host namespace; a
                # tool:bash body may run under WSL/git-bash (Windows), where a
                # raw `D:\...` path is mangled. Translate it to the resolved
                # bash's namespace for bash tasks only — harness/nested tasks
                # run native on the host and want the host path unchanged.
                task_conduit_dir: Path | str | None = conduit_dir
                if conduit_dir is not None and t.tool == ToolType.bash:
                    task_conduit_dir = to_bash_path(conduit_dir)
                # Same for `{{<task>.workspace}}` in a shell body.
                task_workspaces = (
                    {n: to_bash_path(d) for n, d in task_dirs.items()}
                    if t.tool == ToolType.bash
                    else task_dirs
                )

                def _render(template: str) -> str:
                    return resolve(
                        template, runtime_inputs, outputs,
                        unavailable_tasks=unavailable, loop_history=loop_history,
                        loop_history_limit=self.loop_history_limit,
                        loop_history_entry_chars=self.loop_history_entry_chars,
                        conduit_dir=task_conduit_dir,
                        task_tools=effective_tools,
                        task_workspaces=task_workspaces,
                    )

                def _shell_env(iteration: int) -> dict[str, str]:
                    # What _render can substitute, as environment variables a
                    # tool:bash script reads without the shell parsing them.
                    # Outputs come from the depends_on chain only, the rule
                    # validation holds {{<task>.output}} to: any other output
                    # would be there or not by timing.
                    upstream = _upstream_tasks(parsed_deps, t.name)
                    return shell_env(
                        runtime_inputs,
                        {n: out for n, out in outputs.items() if n in upstream},
                        unavailable_tasks=unavailable, loop_history=loop_history,
                        loop_history_limit=self.loop_history_limit,
                        loop_history_entry_chars=self.loop_history_entry_chars,
                        iteration=iteration if t.repeat > 1 else None,
                    )

                def _resolve_session() -> str | None:
                    # Resolved like the prompt, so a name can follow an input
                    # or an earlier output and start afresh when that changes.
                    if t.session is None:
                        return None
                    return _render(t.session).strip() or None

                def _resolve_task() -> str:
                    text = _render(t.task)
                    # An agent reading a result must be told who produced it. A
                    # label written before this run chose its agents can say
                    # the wrong name; the correction is appended rather than
                    # substituted into text the user owns. Agent tasks only: a
                    # shell body is not prose and must not gain lines.
                    if t.tool.startswith("harness:"):
                        text += provenance_note(text, effective_tools)
                        # And where the results it quotes were actually made,
                        # when the workers had checkouts of their own.
                        text += workspace_note(
                            extract_task_refs(t.task), workspaces
                        )
                    return text

                try:
                    resolved = _resolve_task()
                    session_name = _resolve_session()
                except SkipSignal as e:
                    mark_skipped(t.name, str(e))
                    return
                except TemplateError as e:
                    reason = str(e)
                    mark_failed(t.name, reason)
                    if not failed:
                        failed = True
                        failure_error = ValueError(f"task {t.name!r}: {reason}")
                    return

                executor = resolve_executor(self.executors, t.tool)
                if executor is None:
                    reason = f"no executor registered for tool {t.tool!r}"
                    mark_failed(t.name, reason)
                    if not failed:
                        failed = True
                        failure_error = ValueError(reason)
                    return
                await self._notice_permissions(
                    t, conduit, session_scope, flow_id, start_iteration
                )

                # An explicit per-task timeout supersedes the conduit-wide
                # ceiling for this task only; None inherits conduit.timeout.
                effective_timeout = (
                    t.timeout if t.timeout is not None else conduit.timeout
                )

                ctx = FlowContext(
                    flow_id=flow_id,
                    store=self.store,
                    inputs=runtime_inputs,
                    agent_permissions=self.agent_permissions,
                    interaction=conduit.interaction or InteractionPolicy(),
                    interactive_harnesses=conduit.interaction is not None,
                    conduit_description=conduit.description,
                    supervisor_executor=(
                        resolve_executor(self.executors, conduit.interaction.supervisor.tool)
                        if conduit.interaction and conduit.interaction.supervisor else None
                    ),
                    task_outputs=outputs,
                    task_tools=effective_tools,
                    task_workspaces=task_dirs,
                    timeout=effective_timeout,
                    working_dir=Path(task_dirs[t.name]),
                    show_steps=show_steps,
                    run_nested_conduit=self._make_nested_runner(
                        on_task_event,
                        on_flow_started=on_flow_started,
                        on_task_starting=on_task_starting,
                        show_steps=show_steps,
                        working_dir=working_dir,
                        ancestor_conduits=(*ancestor_conduits, conduit.name),
                        invoking_task=t.name,
                        task_agents=task_agents,
                        session_scope=session_scope,
                    ),
                    loop_history=loop_history,
                    loop_history_limit=self.loop_history_limit,
                    loop_history_entry_chars=self.loop_history_entry_chars,
                    conduit_dir=conduit_dir,
                )

                async def _execute(prompt: str, name: str | None) -> ExecutionResult:
                    """Run one attempt, in the task's named agent session if it has one.

                    The session's id is saved after every attempt that opened
                    one, even a failed or timed-out attempt, so a retry or a
                    later task continues the conversation instead of starting
                    cold. A session saved by a different agent is not offered:
                    one agent cannot reload another's conversation.

                    :param prompt: the resolved prompt for this attempt.
                    :param name: the resolved session name, or ``None``.
                    :returns: the executor's :class:`ExecutionResult`.
                    """
                    if t.tool.startswith("harness:"):
                        prompt = instructions + prompt
                    if resume_from and prior.pending_ask:
                        ctx.resume_session = prior.pending_ask.session_id
                    if name is None:
                        return await executor.execute(t, prompt, ctx)
                    harness = t.tool.split(":")[1]
                    lock = self._session_locks.setdefault(
                        (session_scope, name), asyncio.Lock()
                    )
                    async with lock:
                        saved = self.store.read_sessions(session_scope).get(name)
                        ctx.resume_session = (
                            saved["id"]
                            if saved and saved.get("harness") == harness
                            else None
                        )
                        result = await executor.execute(t, prompt, ctx)
                        if result.agent_session_id:
                            sessions = self.store.read_sessions(session_scope)
                            sessions[name] = {
                                "id": result.agent_session_id, "harness": harness
                            }
                            self.store.write_sessions(session_scope, sessions)
                        return result

                def _make_step_sink(iteration: int):
                    """Build the per-iteration live step persistence hook.

                    :param iteration: 1-based iteration the steps belong to.
                    :returns: coroutine function appending one step to the store.
                    """

                    async def _persist(step) -> None:
                        """Append one live step record for this iteration.

                        :param step: the :class:`IntermediateStep` to persist.
                        """
                        await self.store.append_step(
                            flow_id,
                            StepRecord(task=t.name, iteration=iteration, step=step),
                        )

                    return _persist

                # Pre-parse the loop predicate once per task. Schema enforces
                # that at most one of `until` / `while_` is set, so we end up
                # with a single (compiled_pattern, negate) plus a mode tag.
                # Already validated at conduit-load time, so this cannot raise
                # in practice.
                loop_predicate: tuple | None = None
                loop_mode: str = "until"
                if t.until is not None:
                    loop_predicate = parse_output_predicate(t.until)
                    loop_mode = "until"
                elif t.while_ is not None:
                    loop_predicate = parse_output_predicate(t.while_)
                    loop_mode = "while"

                # HITL waits on a human: it must not hold a concurrency
                # slot (starving parallel-ready tasks) nor be killed by
                # the backstop timeout while the user is away.
                is_hitl = t.tool == ToolType.hitl

                async with (contextlib.nullcontext() if is_hitl else semaphore):
                    last_output = ""
                    predicate_matched = False
                    # Identical-output streak over this run only; seeded
                    # resume history must not insta-trip the guard.
                    stagnant_streak = 0
                    for iteration in range(start_iteration, t.repeat + 1):
                        # Rebound per iteration so persisted steps carry the
                        # iteration they actually belong to.
                        ctx.on_step = _make_step_sink(iteration)
                        if t.tool == ToolType.bash:
                            ctx.shell_env = _shell_env(iteration)
                        if iteration > start_iteration:
                            try:
                                resolved = _resolve_task()
                                session_name = _resolve_session()
                            except (SkipSignal, TemplateError) as e:
                                # Mid-loop the task has already produced
                                # output, so a silent skip would lie: fail.
                                reason = f"iteration {iteration}: {e}"
                                mark_failed(t.name, reason)
                                if not failed:
                                    failed = True
                                    failure_error = ValueError(
                                        f"task {t.name!r} {reason}"
                                    )
                                return
                        mark_running(t.name, iteration, start_iteration)
                        # A transient non-zero exit is re-attempted in place up
                        # to `retries` extra times before tripping fail-fast
                        # (or, in a loop with a condition, counting as a try).
                        # HITL is exempt: a human declining a prompt is not a
                        # transient failure, so it never auto-retries.
                        max_attempts = 1 if is_hitl else 1 + t.retries
                        # Waiting out a usage limit repeats the attempt
                        # without spending one of the task's retries.
                        limit_waited = 0.0
                        attempt = 0
                        while attempt < max_attempts:
                            attempt += 1
                            started = _now()
                            start_ts = datetime.now(UTC)
                            # Whether a loop with a condition may count this
                            # attempt, should it fail for good, as a try.
                            countable = not is_hitl
                            nested = None
                            rejected = False
                            try:
                                # Grace margin: executors that self-enforce
                                # ctx.timeout (bash, harness) return a graceful
                                # result preserving output; this outer wrapper is
                                # the backstop for those that don't, and must not
                                # win the race against them. HITL is exempt: a
                                # human stepping away is not a timeout.
                                result = await asyncio.wait_for(
                                    _execute(resolved, session_name),
                                    timeout=(
                                        None
                                        if is_hitl
                                        else effective_timeout + BACKSTOP_GRACE_SECONDS
                                    ),
                                )
                            except TimeoutError:
                                result = ExecutionResult(
                                    exit_code=124,
                                    stderr=f"engine timeout after {effective_timeout}s",
                                )
                            except Exception as exc:  # noqa: BLE001
                                rejected = isinstance(exc, ApprovalRejected)
                                nested = (
                                    latest_nested_failure(
                                        self.store, flow_id, t.name, since=started
                                    )
                                    if t.tool == ToolType.conduit else None
                                )
                                if nested:
                                    nested = replace(nested, iteration=iteration, of=t.repeat)
                                # A body that never ran (a missing input, say)
                                # is a recipe error, and a tool:hitl step in
                                # it is a human's answer: neither is a try.
                                if t.tool == ToolType.conduit and (
                                    nested is None or nested.hitl or rejected
                                ):
                                    countable = False
                                result = ExecutionResult(
                                    exit_code=1,
                                    stdout=nested.output if nested else "",
                                    stderr=(
                                        nested.summary if nested else
                                        str(exc) if rejected else
                                        f"{type(exc).__name__}: {exc}"
                                    ),
                                    child_flow_id=nested.flow_id if nested else None,
                                    usage_limit=(
                                        UsageLimit.model_validate(nested.usage_limit)
                                        if nested and nested.usage_limit else None
                                    ),
                                )
                            finished = _now()
                            duration = (
                                datetime.now(UTC) - start_ts
                            ).total_seconds()
                            # Only stamp attempt metadata when retries are
                            # actually in play; with no retries the log entry
                            # stays byte-for-byte identical to pre-retry behavior.
                            attempt_extra = (
                                {"attempt": attempt, "of_attempts": max_attempts}
                                if max_attempts > 1
                                else {}
                            )
                            if session_name is not None:
                                attempt_extra = {
                                    **attempt_extra,
                                    "session": session_name,
                                    "session_continued": result.session_continued,
                                }
                            # A loop with a condition counts a try that failed
                            # for good as one more try that did not meet it.
                            # A human's answer and a usage limit still fail,
                            # and so does any failure with on_failed_try: fail.
                            failed_try = (
                                not result.success
                                and attempt >= max_attempts
                                and loop_predicate is not None
                                and t.on_failed_try == "retry"
                                and countable
                                and result.usage_limit is None
                            )
                            if failed_try:
                                attempt_extra = {**attempt_extra, "failed_try": True}
                            if nested is not None and nested.hitl:
                                # So a loop that calls this run sees it too.
                                attempt_extra = {**attempt_extra, "hitl_failed": True}
                            if rejected:
                                attempt_extra = {**attempt_extra, "approval_rejected": True}
                            await self.store.append_log(
                                flow_id,
                                LogEntry(
                                    task=t.name,
                                    tool=t.tool,
                                    iteration=iteration,
                                    of=t.repeat,
                                    command=resolved,
                                    stdout=result.stdout,
                                    stderr=result.stderr,
                                    exit_code=result.exit_code,
                                    output=result.output,
                                    last_turn_output=result.last_turn_output,
                                    started_at=started,
                                    finished_at=finished,
                                    duration_seconds=round(duration, 3),
                                    extra={**attempt_extra, **(
                                        {"child_flow_id": result.child_flow_id}
                                        if result.child_flow_id else {}
                                    ), **(
                                        {"usage_limit": result.usage_limit.model_dump()}
                                        if result.usage_limit else {}
                                    ), **(
                                        {"timings": result.timings}
                                        if result.timings else {}
                                    ), **(
                                        # Pass history must not report an
                                        # unknown condition for a plain repeat.
                                        {"no_loop_condition": True}
                                        if t.tool == ToolType.conduit
                                        and t.repeat > 1 and loop_predicate is None
                                        else {}
                                    )},
                                    steps=result.steps,
                                    usage=result.usage,
                                    session=result.session,
                                ),
                            )
                            if isinstance(result, AskQuestion):
                                assert result.agent_session_id is not None
                                progress.pending_ask = PendingAsk(
                                    # The exact flow ID also identifies its first question.
                                    request_id=uuid4().hex if resume_from else flow_id,
                                    question=result.question,
                                    session_id=result.agent_session_id,
                                    tool=t.tool,
                                    permissions=t.permissions or self.agent_permissions or "full",
                                    timeout=effective_timeout,
                                )
                                return
                            if result.success:
                                break
                            # A nested run fails at once and hands the limit
                            # to the top-level run, whose wait no task
                            # timeout bounds; its retry resumes this child.
                            wait = (
                                None if ancestor_conduits
                                else self._usage_limit_wait(result, limit_waited)
                            )
                            if wait is not None:
                                limit_waited += wait
                                attempt -= 1
                                await self._wait_for_usage_limit(
                                    flow_id, progress, t, iteration, result, wait
                                )
                                continue
                            emit_event(t, iteration, result, duration)
                            # A rejected approval is an answer: retrying the
                            # call around it would only ask again.
                            if attempt < max_attempts and not rejected:
                                await asyncio.sleep(t.retry_backoff)
                                continue
                            if failed_try:
                                break
                            reason = result.stderr.strip()[:200]
                            if not rejected:
                                reason = f"exit={result.exit_code} stderr={reason}"
                            if result.usage_limit is not None and not ancestor_conduits:
                                reason = _usage_limit_reason(result, limit_waited)
                            mark_failed(t.name, reason)
                            if not failed:
                                failed = True
                                failure_error = (
                                    ApprovalRejected if rejected else RuntimeError
                                )(f"task {t.name!r} failed: {reason}")
                            return
                        previous_output = last_output
                        last_output = _try_text(result, iteration, t.repeat)
                        loop_history.append(last_output)
                        if t.stagnation_limit is not None:
                            if (
                                iteration > start_iteration
                                and last_output == previous_output
                            ):
                                stagnant_streak += 1
                            else:
                                stagnant_streak = 1
                            if stagnant_streak >= t.stagnation_limit:
                                if result.success:
                                    emit_event(t, iteration, result, duration)
                                reason = (
                                    f"stagnated: {stagnant_streak} identical "
                                    "consecutive outputs"
                                )
                                mark_failed(t.name, reason)
                                if not failed:
                                    failed = True
                                    failure_error = RuntimeError(
                                        f"task {t.name!r} {reason}"
                                    )
                                return
                        if not result.success:
                            # A failed try never meets the condition, and its
                            # event went out with the attempt: try again.
                            continue
                        pass_met: bool | None = None
                        if loop_predicate is not None:
                            # Conduit tasks evaluate the predicate against the
                            # outputs of every nested sub-task (any-match),
                            # not just the conduit's aggregate result.output.
                            if t.tool == ToolType.conduit:
                                scope_outputs = result.sub_outputs
                            else:
                                # Match against the last turn only (same value
                                # history stores): full output can echo prior
                                # iterations via {{loop.history}} and
                                # false-positive the predicate.
                                scope_outputs = [last_output]
                            pass_met = await evaluate_loop_predicate(
                                loop_predicate, scope_outputs, loop_mode
                            )
                        emit_event(t, iteration, result, duration, pass_met)
                        if pass_met:
                            predicate_matched = True
                            break
                    completion_reason = ""
                    loop_outcome = None
                    if loop_predicate is not None and not predicate_matched:
                        condition = (
                            f"until: {t.until}" if t.until is not None
                            else f"while: {t.while_}"
                        )
                        loop_outcome = LoopOutcome(
                            condition=condition,
                            met=False,
                            dependents=transitive_dependents(parsed_deps, t.name),
                        )
                        # `result` is the last try's: say when it failed, so
                        # the reason does not read as a clean miss.
                        last_failure = (
                            f"; the last try failed: exit={result.exit_code} "
                            f"stderr={result.stderr.strip()[:200]}"
                            if not result.success else ""
                        )
                        # A last try that still failed fails the task whatever
                        # on_exhaust says, so a red loop never runs its
                        # dependents; `complete` covers a clean miss only.
                        if t.on_exhaust == "fail" or not result.success:
                            reason = (
                                f"exhausted {t.repeat} iterations without "
                                f"matching its loop predicate{last_failure}"
                            )
                            mark_failed(t.name, reason, loop_outcome)
                            if not failed:
                                failed = True
                                failure_error = RuntimeError(
                                    f"task {t.name!r} {reason}"
                                )
                            return
                        completion_reason = (
                            f"loop exhausted without predicate match{last_failure}"
                        )
                    elif loop_predicate is not None:
                        condition = (
                            f"until: {t.until}" if t.until is not None
                            else f"while: {t.while_}"
                        )
                        loop_outcome = LoopOutcome(condition=condition, met=True)
                    outputs[t.name] = last_output
                    # Output first: a crash between the two writes must not
                    # leave a task saved as completed with no output, which
                    # a resume would read as an empty answer.
                    self.store.write_outputs(flow_id, outputs)
                    mark_completed(
                        t.name, iteration, reason=completion_reason,
                        loop_outcome=loop_outcome,
                    )
            except asyncio.CancelledError:
                if statuses[t.name] not in (
                    TaskStatus.completed, TaskStatus.failed, TaskStatus.skipped
                ):
                    statuses[t.name] = TaskStatus.cancelled
                    progress.tasks[t.name] = TaskProgress(
                        status=TaskStatus.cancelled, of=t.repeat
                    )
                    self.store.write_progress(flow_id, progress)
                    emit_disposition(
                        t.name, TaskStatus.cancelled, "fail-fast: upstream failed"
                    )
                raise

        # ------------------------------------------------------------------ loop
        # Install a SIGTERM handler for a stoppable top-level run so
        # ``atelier stop`` can trigger the same graceful cancel path that
        # Ctrl-C does, but finalize the flow as ``stopped`` rather than
        # ``failed``. Only the outermost run arms it: nested runs and the
        # shared scheduler daemon must keep their own SIGTERM semantics.
        stop_requested = False
        sigterm_installed = False
        active_run_task = asyncio.current_task()
        def _request_stop() -> None:
            nonlocal stop_requested
            if not stop_requested and active_run_task is not None:
                stop_requested = True
                active_run_task.cancel()

        async def listen(event: asyncio.Event) -> None:
            await event.wait()
            _request_stop()

        listener = asyncio.create_task(listen(stop_event)) if stop_event is not None else None
        if install_stop_handler:
            loop = asyncio.get_running_loop()
            try:
                loop.add_signal_handler(signal.SIGTERM, _request_stop)
                sigterm_installed = True
            except (NotImplementedError, RuntimeError):
                sigterm_installed = False
        try:
            if stop_event is not None and stop_event.is_set():
                stop_requested = True
                raise asyncio.CancelledError
            while True:
                # Evaluate all pending tasks; launch satisfied, skip unsatisfiable.
                for name, t in task_map.items():
                    if statuses[name] != TaskStatus.pending:
                        continue
                    if failed:
                        break
                    deps = parsed_deps[name]
                    decision = "satisfied"
                    skip_reason: str | None = None
                    for d in deps:
                        r, reason = await evaluate(d, statuses, outputs)
                        if r == "skip":
                            decision = "skip"
                            skip_reason = reason
                            break
                        if r == "wait":
                            decision = "wait"
                            break
                    if decision == "skip":
                        mark_skipped(name, skip_reason or "dependency not met")
                    elif decision == "satisfied":
                        statuses[name] = TaskStatus.running  # reserve
                        running[name] = asyncio.create_task(run_task(t))

                # Termination check
                pending_exists = any(
                    s == TaskStatus.pending for s in statuses.values()
                )
                if not running and not pending_exists:
                    break
                if failed and not running:
                    break

                # Wait for at least one task transition
                if running:
                    done, _pending = await asyncio.wait(
                        list(running.values()),
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for d in done:
                        name_done = next(n for n, task in running.items() if task is d)
                        running.pop(name_done)
                        # propagate exceptions only for engine bugs; task bodies trap them
                        exc = d.exception()
                        if (
                            exc
                            and not isinstance(exc, asyncio.CancelledError)
                            and not failed
                        ):
                            failed = True
                            failure_error = exc
                else:
                    # No running tasks but still pending — every pending task
                    # waits on something that can no longer change. Engine bug;
                    # fail loud instead of hanging forever.
                    raise RuntimeError(
                        "engine stalled: pending tasks but nothing running"
                    )

                if failed and running:
                    for rt in running.values():
                        rt.cancel()
                    await asyncio.gather(*running.values(), return_exceptions=True)
                    running.clear()

            if progress.pending_ask:
                # No process waits between machine ask turns. Keep wait/prune semantics
                # for a running flow, and never leave a stale signal target behind.
                progress.runner_pid = None
                progress.runner_host = None
                progress.stoppable = False
                self.store.write_progress(flow_id, progress)
                return flow_id

            # Mark any still-pending tasks (due to fail-fast) as cancelled
            for name, s in statuses.items():
                if s == TaskStatus.pending:
                    statuses[name] = TaskStatus.cancelled
                    progress.tasks[name] = TaskProgress(
                        status=TaskStatus.cancelled, of=task_map[name].repeat
                    )
                    emit_disposition(
                        name, TaskStatus.cancelled, "upstream failed"
                    )

            progress.current_tasks = []
            progress.finished_at = _now()
            if not failed:
                # Publish the final output map *before* the completed status:
                # `completed` is what another process waits for (`atelier
                # wait`), and it must never see it while outputs.yaml still
                # holds the intermediate map written after the last task.
                # Leaving the in-memory status at `running` until this write
                # returns sends a failed write through the failure
                # finalization below instead of reporting success.
                self.store.write_outputs(
                    flow_id,
                    {name: outputs.get(name) for name in task_map},
                )
            progress.status = FlowStatus.failed if failed else FlowStatus.completed
            self.store.write_progress(flow_id, progress)

            if failed:
                raise failure_error or RuntimeError("flow failed")
            return flow_id
        except BaseException:
            # Cancel running tasks so child flows get cleaned up and
            # their progress is written as failed instead of left as running.
            if running:
                for rt in running.values():
                    rt.cancel()
                await asyncio.gather(*running.values(), return_exceptions=True)
            # Ensure progress reflects a terminal state. A deliberate stop
            # (SIGTERM via ``atelier stop``) finalizes as ``stopped``; every
            # other interruption (crash, Ctrl-C, task error) stays ``failed``.
            progress.current_tasks = []
            progress.finished_at = _now()
            if progress.status == FlowStatus.running:
                progress.pending_ask = None
                progress.status = (
                    FlowStatus.stopped if stop_requested else FlowStatus.failed
                )
            self.store.write_progress(flow_id, progress)
            raise
        finally:
            if listener is not None:
                listener.cancel()
                await asyncio.gather(listener, return_exceptions=True)
            if sigterm_installed:
                with contextlib.suppress(NotImplementedError, RuntimeError):
                    loop.remove_signal_handler(signal.SIGTERM)

    # ------------------------------------------------------------------ helpers

    def find_child_to_resume(
        self, parent_flow_id: str, conduit_name: str, invoking_task: str | None
    ) -> str | None:
        """Find the most recent resumable child flow for a conduit.

        Matches a ``failed`` child unconditionally, and a ``running`` child only
        when it looks crashed (:func:`is_crashed`). The child must acquire
        its writer lease before it can execute. A child is considered only
        when it was spawned by the same parent step (``invoking_task``), so a
        parent with two distinct steps invoking the same sub-conduit resumes the
        child belonging to the step being re-run rather than the most recent
        child of that name. A failed child that a loop already counted as a
        try is never resumed: the next try starts a fresh child that sees the
        new feedback. Such a child started before the loop's newest counted
        try finished, which holds even when its log entry could not name it,
        as after a timeout.

        :param parent_flow_id: parent flow to search under
        :param conduit_name: child conduit name to match
        :param invoking_task: name of the parent step whose child to match
        :returns: child flow id to resume, or None
        """
        counted_until = max(
            (
                datetime.fromisoformat(entry.finished_at)
                for entry in self.store.read_logs(parent_flow_id)
                if entry.task == invoking_task and entry.extra.get("failed_try")
            ),
            default=None,
        )
        for fid in reversed(self.store.list_child_flows(parent_flow_id)):
            try:
                cname, _, _ = parse_flow_id(fid)
            except ValueError:
                continue
            if cname != conduit_name:
                continue
            try:
                p = self.store.read_progress(fid)
            except (FileNotFoundError, ValueError):
                continue
            if p.invoking_task != invoking_task:
                continue
            if p.status == FlowStatus.failed:
                counted = (
                    counted_until is not None
                    and p.started_at is not None
                    and datetime.fromisoformat(p.started_at) <= counted_until
                )
                return None if counted else fid
            if p.status == FlowStatus.running:
                # The child's writer lease arbitrates a stale but still-owned run.
                return fid if is_crashed(p) else None
            return None  # most recent child for this step already completed
        return None

    def _make_nested_runner(
        self,
        on_task_event: TaskEventCallback | None = None,
        on_flow_started: FlowStartedCallback | None = None,
        on_task_starting: TaskStartingCallback | None = None,
        show_steps: bool = True,
        working_dir: Path | None = None,
        ancestor_conduits: tuple[str, ...] = (),
        invoking_task: str | None = None,
        task_agents: Mapping[str, str] | None = None,
        session_scope: str | None = None,
    ):
        """Build the nested-conduit runner passed to executors via FlowContext.

        :param on_task_event: optional task-event callback forwarded to the child run.
        :param on_flow_started: optional flow-started callback forwarded to the child.
        :param on_task_starting: optional task-starting callback forwarded to the child.
        :param show_steps: whether the nested run should surface per-step progress.
        :param working_dir: working directory forwarded to nested runs.
        :param ancestor_conduits: conduit names already on the nested-run stack,
            forwarded to each child run so cycles/depth are caught.
        :param invoking_task: name of the parent step this runner belongs to;
            bound per-task so the executor-facing callback signature stays
            ``(conduit_name, child_inputs, parent_flow_id)``. Used to record and
            match the child against the right parent step on resume.
        :param session_scope: flow id under which named agent sessions are
            saved, forwarded so children share the top-level run's sessions.
        :returns: an async callable ``(conduit_name, child_inputs, parent_flow_id)``
            that loads and runs the named child conduit.
        """
        async def _run_nested(conduit_name: str, child_inputs, parent_flow_id):
            """Load and run a child conduit, returning its flow id.

            :param conduit_name: name of the child conduit to load from the store.
            :param child_inputs: input map passed to the child conduit.
            :param parent_flow_id: flow id of the parent run, for linkage.
            """
            child_conduit = self.store.read_conduit(conduit_name)
            parent_pass = self.store.read_progress(parent_flow_id).tasks[invoking_task or ""]
            selected = child_bindings(task_agents or {}, invoking_task or "")
            child_conduit = bind_conduit(
                child_conduit,
                {k: v for k, v in selected.items() if "." not in k},
            )

            # Resume an existing failed child if one exists
            resume_id = self.find_child_to_resume(
                parent_flow_id, conduit_name, invoking_task
            )
            path_token = _nested_path_ctx.set((*_nested_path_ctx.get(), (
                invoking_task or conduit_name, parent_pass.iteration, parent_pass.of,
            )))
            try:
                if resume_id is not None:
                    prior_inputs = self.store.read_input(resume_id)
                    return await self.run(
                        child_conduit,
                        prior_inputs,
                        parent_flow_id,
                        resume_from=resume_id,
                        on_task_event=on_task_event,
                        on_flow_started=on_flow_started,
                        on_task_starting=on_task_starting,
                        show_steps=show_steps,
                        working_dir=working_dir,
                        ancestor_conduits=ancestor_conduits,
                        invoking_task=invoking_task,
                        task_agents=selected,
                        session_scope=session_scope,
                    )

                return await self.run(
                    child_conduit,
                    child_inputs,
                    parent_flow_id,
                    on_task_event=on_task_event,
                    on_flow_started=on_flow_started,
                    on_task_starting=on_task_starting,
                    show_steps=show_steps,
                    working_dir=working_dir,
                    ancestor_conduits=ancestor_conduits,
                    invoking_task=invoking_task,
                    task_agents=selected,
                    session_scope=session_scope,
                )
            finally:
                _nested_path_ctx.reset(path_token)

        return _run_nested


def _try_text(result: ExecutionResult | LogEntry, iteration: int, of: int) -> str:
    """Return what ``{{loop.previous}}`` and ``{{loop.history}}`` keep for one try.

    A successful try keeps its last-turn output, or its output when it has
    none. A failed try that a loop counted keeps a first line naming its exit
    code, then its output, then its error text, so the next try can see why it
    failed. It adds no try number: the error line of a ``tool:conduit`` body
    names the loop iteration for the log and the failure panel, and that part
    is left out here, so identical failures can still trip
    ``stagnation_limit``.

    :param result: the try's last attempt, live or as saved in the log.
    :param iteration: the 1-based iteration the try ran in.
    :param of: the task's iteration count.
    :returns: the text the loop history keeps for that try.
    """
    if result.exit_code == 0:
        return (
            result.last_turn_output
            if result.last_turn_output is not None
            else result.output
        )
    body = (
        result.last_turn_output
        if result.last_turn_output is not None
        else result.output or result.stdout
    )
    parts = (
        f"[this try failed with exit code {result.exit_code}]",
        body.strip(),
        result.stderr.strip().replace(loop_note(iteration, of), "", 1),
    )
    return "\n".join(part for part in parts if part)


def _usage_limit_reason(result: ExecutionResult, waited: float) -> str:
    """Explain a task that failed on a usage limit it could not wait out.

    :param result: the refused attempt's result.
    :param waited: seconds the task already spent waiting.
    :returns: a one-line failure reason naming the reset time when known.
    """
    limit = result.usage_limit
    resets = (
        datetime.fromisoformat(limit.resets_at).astimezone().strftime("%Y-%m-%d %H:%M %Z")
        if limit is not None and limit.resets_at
        else "an unknown time"
    )
    waited_text = f" after waiting {round(waited / 60)} min" if waited else ""
    return (
        f"usage limit reached{waited_text}; it resets at {resets}, past "
        "ATELIER_USAGE_LIMIT_MAX_WAIT. Resume with 'atelier run --resume' after the reset"
    )
