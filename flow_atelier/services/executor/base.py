"""Abstract executor contract and FlowContext."""
from __future__ import annotations

import asyncio
import os
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from flow_atelier.schemas.conduit import AgentPermissions, TaskDefinition
from flow_atelier.schemas.interaction import InteractionPolicy
from flow_atelier.schemas.log import ExecutionResult, IntermediateStep
from flow_atelier.services.store.base import StoreBase

# Atelier's own secrets, which no agent or shell step needs. The API token
# would let a step, or an agent it delegates to, drive the local server as
# the person who started it.
PRIVATE_ENV = frozenset({"ATELIER_API_TOKEN"})
PUBLISHER_ENV = frozenset({
    "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN",
    "GH_CONFIG_DIR", "SSH_AUTH_SOCK", "SSH_ASKPASS", "GIT_ASKPASS", "GIT_SSH_COMMAND",
})
# How many Atelier runs this process is already inside, handed to every agent
# and shell step. It stops runs that start runs by accident; a step can change
# its own environment, so it is not a security boundary.
DELEGATION_DEPTH_ENV = "ATELIER_DELEGATION_DEPTH"
MAX_DELEGATION_DEPTH = 5
_dropped_credential_env: ContextVar[frozenset[str]] = ContextVar(
    "dropped_credential_env", default=frozenset(),
)


def close_output_pipes(proc: asyncio.subprocess.Process) -> None:
    """Release both subprocess readers before the event loop closes.

    StreamReader has no public close method. An inherited writer can keep it
    open after cancellation, leaving Windows to finalize an open pipe after
    the loop has shut down. A reader already at EOF may have no transport.
    """
    for stream in (proc.stdout, proc.stderr):
        if stream is None:
            continue
        transport = getattr(stream, "_transport", None)
        if transport is not None:
            with suppress(OSError, ValueError):
                transport.close()


@contextmanager
def drop_credential_env(*names: str) -> Iterator[None]:
    """Exclude named credentials from child environments in this async context."""
    token = _dropped_credential_env.set(_dropped_credential_env.get().union(names))
    try:
        yield
    finally:
        _dropped_credential_env.reset(token)


def delegation_depth() -> int:
    """Return how many Atelier runs started this process, one inside the other."""
    try:
        return max(0, int(os.environ.get(DELEGATION_DEPTH_ENV, "0")))
    except ValueError:
        return 0


class DelegationLimitError(RuntimeError):
    """A run was started too many runs deep."""


def check_delegation_depth() -> None:
    """Refuse to start a run inside too many others.

    :raises DelegationLimitError: at :data:`MAX_DELEGATION_DEPTH` runs deep.
    """
    if delegation_depth() >= MAX_DELEGATION_DEPTH:
        raise DelegationLimitError(
            f"delegation limit reached: this is already inside {delegation_depth()} Atelier "
            f"runs that started each other (the limit is {MAX_DELEGATION_DEPTH}). Check for an "
            f"agent or shell step that starts itself again. If this is intended, unset "
            f"{DELEGATION_DEPTH_ENV} for the command"
        )


def child_environ(source: Mapping[str, str] | None = None) -> dict[str, str]:
    """Return the environment an agent or shell step inherits.

    :returns: this process's environment minus private and context-excluded credentials,
        one run deeper.
    """
    excluded = PRIVATE_ENV | _dropped_credential_env.get()
    source = os.environ if source is None else source
    env = {k: v for k, v in source.items() if k not in excluded}
    return {**env, DELEGATION_DEPTH_ENV: str(delegation_depth() + 1)}


@dataclass
class FlowContext:
    """Runtime context handed to each executor invocation.

    ``run_nested_conduit`` lets ``tool:conduit`` call back into the engine.
    """

    flow_id: str
    store: StoreBase
    inputs: dict[str, Any]
    task_outputs: dict[str, str] = field(default_factory=dict)
    task_tools: dict[str, str] = field(default_factory=dict)
    """The tool every task of this flow actually runs on, backing
    ``{{<task>.tool}}`` when an executor resolves its own templates. Already
    reflects this run's per-task agent selections, so it is what ran, not
    what the recipe named."""
    task_workspaces: dict[str, str] = field(default_factory=dict)
    """The directory every task of this flow works in, backing
    ``{{<task>.workspace}}`` when an executor resolves its own templates. A
    task given its own Git checkout by ``--worktree`` names that checkout;
    every other task names the run's shared working directory."""
    timeout: int = 3600
    working_dir: Path | None = None
    """Working directory for subprocess / agent execution — this task's own
    checkout when one was created for it, otherwise the run's shared
    directory. When ``None``, executors use the process cwd."""
    show_steps: bool = True
    """Stream intermediate steps (thinking, tool calls, tool results) to the
    executor's :class:`PromptSink` as they happen. Independent of
    ``task.interactive`` (which gates raw message-chunk streaming)."""
    on_step: Callable[[IntermediateStep], Awaitable[None]] | None = None
    """Persist one intermediate step the moment it arrives. The engine only
    writes a :class:`LogEntry` once a task returns, so without this a run
    that is stopped or crashes loses its whole trace, and a running flow is
    not tailable from another terminal. ``None`` disables persistence."""
    run_nested_conduit: Callable[[str, dict[str, Any], str], Awaitable[str]] | None = None
    """Callback: (conduit_name, inputs, parent_flow_id) -> child flow_id."""
    loop_history: list[str] = field(default_factory=list)
    """This task's prior-iteration outputs, oldest first. Backs
    ``{{loop.previous}}`` / ``{{loop.history}}`` when an executor resolves
    its own templates (e.g. nested-conduit / hitl inputs). Shared by
    reference with the engine, so it reflects iterations completed so far."""
    loop_history_limit: int = 0
    """Max iterations ``{{loop.history}}`` renders, newest kept; <= 0 means
    unlimited. Mirrors the engine's configured limit."""
    loop_history_entry_chars: int = 0
    """Max characters per rendered ``{{loop.history}}`` entry; <= 0 means
    unlimited. Mirrors the engine's configured limit."""
    conduit_dir: Path | None = None
    """Absolute install dir of the running conduit, backing ``{{conduit_dir}}``
    when an executor resolves its own templates (e.g. nested-conduit inputs).
    ``None`` when the conduit is not registered in the store."""
    shell_env: dict[str, str] = field(default_factory=dict)
    """The values this task's template could use, keyed by the environment
    variable that carries them (``INPUT_<NAME>``, ``OUTPUT_<TASK>``,
    ``LOOP_*``). Set by the engine for ``tool:bash`` steps, which export them
    so a script reads a value without the shell parsing it as code."""

    resume_session: str | None = None
    """The agent's id of an earlier session this invocation should continue,
    set by the engine for a task that names a ``session``. ``None`` opens a
    new session."""

    agent_permissions: AgentPermissions | None = None
    """What agent tasks may do without asking when a task names no
    ``permissions`` of its own (``ATELIER_AGENT_PERMISSIONS``). ``None`` when
    unset, which runs them with ``full`` permissions."""

    interaction: InteractionPolicy = field(default_factory=InteractionPolicy)
    supervisor_executor: ExecutorBase | None = None
    supervisor_run: bool = False
    interactive_harnesses: bool = False
    conduit_description: str = ""


class ExecutorBase(ABC):
    """Every tool/harness implements this interface."""

    @abstractmethod
    async def execute(
        self,
        task: TaskDefinition,
        resolved_command: str,
        context: FlowContext,
    ) -> ExecutionResult:
        """Run the task and return its ExecutionResult.

        ``resolved_command`` is the ``task`` field with templates already
        resolved by the engine.

        :param task: the task definition to execute.
        :param resolved_command: the task command with templates resolved.
        :param context: runtime :class:`FlowContext` for the execution.
        :returns: :class:`ExecutionResult` describing the outcome.
        """

    def is_available(self) -> tuple[bool, str]:
        """Report whether this executor can actually run right now.

        A preflight probe used by readiness checks (``atelier check`` and the
        top of ``atelier run``) to fail fast on an unrunnable conduit instead
        of dying mid-DAG. The default is always-ready; executors backed by an
        external CLI override this to confirm the binary is on PATH.

        :returns: ``(ready, reason)`` — ``reason`` is empty when ready, else a
            short human cause (e.g. ``"`npx` not found on PATH"``).
        """
        return (True, "")
