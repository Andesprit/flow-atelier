"""A conversation with one coding agent, or one workflow, in one folder.

The server owns the agent, its queue and the transcript, so a page may close
and come back. The transcript is a list of items the page draws in order; an
item is only ever added, replaced by its id, or given more text.

A workflow answers a message with a run. The run keeps its own record, so the
transcript only names it and says how it ended.
"""
from __future__ import annotations

import asyncio
import base64
import copy
import difflib
import logging
import re
import sys
import time
from collections import deque
from collections.abc import Callable
from contextlib import AsyncExitStack, suppress
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

import acp
from acp.schema import (
    AgentMessageChunk,
    AgentPlanUpdate,
    AgentThoughtChunk,
    AllowedOutcome,
    AvailableCommandsUpdate,
    ConfigOptionUpdate,
    CurrentModeUpdate,
    DeniedOutcome,
    FileEditToolCallContent,
    ImageContentBlock,
    RequestPermissionResponse,
    ResourceContentBlock,
    SessionInfoUpdate,
    TextContentBlock,
    ToolCallProgress,
    ToolCallStart,
    UsageUpdate,
)

from flow_atelier.services.executor.harness import (
    EDIT_TOOL_KINDS,
    AcpHarnessExecutor,
    _client_reviewed_mode,
    _drain_agent_stderr,
    _model_choice,
    _pick_permissive_mode,
    _ProbeClient,
    _resolve_cmd,
    _spawn_agent,
    mode_enforces,
)
from flow_atelier.services.workspace import git
from flow_atelier.services.workspace.git import WorkspaceError

if TYPE_CHECKING:
    from flow_atelier.services.workspace.workflows import Workflows

logger = logging.getLogger(__name__)

# The name of an answerer that is a workflow starts with this.
WORKFLOW = "workflow:"
LEVELS = ("plan", "ask", "edits", "full")
READ_KINDS = frozenset({"read", "search", "think"})
TOOL_TEXT = 20_000
CUT = "[earlier output left out]\n"
DIFF_SOURCE = 200_000
HANDOFF_TEXT = 24_000
CONNECT_SECONDS = 120
SNAPSHOT_SECONDS = 30
CANCEL_SECONDS = 5
LEGACY_MODEL = "session_model"
# Colours and cursor moves in a command's output, which the chat shows as plain text.
_ESCAPES = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")

# Mode names for each level, most wanted first. The engine's own picks cover ``full``.
_LEVEL_MODES = {
    "plan": ("plan", "read-only", "readonly"),
    "ask": ("default", "read-only", "normal", "ask"),
    "edits": ("acceptedits", "accept", "workspace-write", "default"),
}


def mode_for(level: str, modes: Any) -> str | None:
    """Return the agent's own mode that fits ``level``, or ``None`` to stay put."""
    if modes is None:
        return None
    ids = [mode.id for mode in modes.available_modes or []]
    if level == "full":
        if picked := _pick_permissive_mode(modes) or _client_reviewed_mode(modes):
            return picked
        # Back from Codex's read-only mode, which would ask about every step.
        return next((mode for mode in ids if mode == "workspace-write"), None)
    for wanted in _LEVEL_MODES[level]:
        for mode in ids:
            if wanted == mode.lower() or (wanted != "ask" and wanted in mode.lower()):
                return mode
    return None


def edit_patch(path: str, old: str | None, new: str) -> str:
    """Return an edit as a unified diff, the one form the page draws."""
    if len(old or "") + len(new) > DIFF_SOURCE:
        return f"--- a/{path}\n+++ b/{path}\n\\ This edit is too large to show\n"
    return "".join(f"{line}\n" for line in difflib.unified_diff(
        (old or "").splitlines(), new.splitlines(), f"a/{path}", f"b/{path}", lineterm="",
    ))


class AgentSession(_ProbeClient):
    """One conversation.

    :param saved: the stored session, as :meth:`dump` wrote it.
    :param executor: how to start the agent, or ``None`` when it is not installed here.
    :param emit: called with each change to the transcript.
    :param changed: called when the sidebar entry changes.
    :param workflows: runs the workflows a chat may answer with.
    """

    def __init__(self, saved: dict[str, Any], executor: AcpHarnessExecutor | None,
                 emit: Callable[[AgentSession, dict[str, Any]], None],
                 changed: Callable[[AgentSession], None], workflows: Workflows) -> None:
        super().__init__()
        self.id: str = saved["id"]
        self.space: str = saved["space"]
        self.harness: str = saved["harness"]
        self.title: str | None = saved.get("title")
        self.named: bool = saved.get("named", False)
        self.level: str = saved.get("level", "ask")
        self.created_at: float = saved.get("created_at") or time.time()
        self.updated_at: float = saved.get("updated_at") or self.created_at
        self.items: list[dict[str, Any]] = saved.get("items", [])
        self.agent_session: str | None = saved.get("agent_session")
        # The model and effort the person picked, sent again to every new process.
        self.picked: dict[str, str] = saved.get("picked", {})
        self.unseen: bool = saved.get("unseen", False)
        self.archived: bool = saved.get("archived", False)
        self.usage: dict[str, Any] | None = saved.get("usage")
        self.queue: list[dict[str, Any]] = saved.get("queue", [])
        # The last item the agent's own session knows of. It is told what came after.
        self.told: str | None = saved.get("told")
        # The agent a workflow took over from, to go back to where it was.
        self.parked: dict[str, Any] | None = saved.get("parked")
        # A message that was waiting when the server stopped is not sent by surprise.
        self.paused: bool = bool(self.queue)
        self.outcome: str = "failed" if saved.get("working") else saved.get("outcome", "idle")
        self.executor = executor
        self.emit = emit
        self.changed = changed
        self.workflows = workflows
        self.waiting = False  # The workflow asks for something.
        self.options: list[dict[str, Any]] = []
        self.commands: list[dict[str, str]] = []
        self.images = False
        self.note: str | None = None
        self.connecting = False
        self.closed = False
        self._stopping = False
        self._heard = False  # The agent got this turn's message.
        self.last_used = time.monotonic()
        self.turn: asyncio.Task[None] | None = None
        self.asked: dict[str, asyncio.Future[str | None]] = {}
        self._items = {item["id"]: item for item in self.items}
        self._stack = AsyncExitStack()
        self._proc: asyncio.subprocess.Process | None = None
        self._session: Any = None
        self._stderr: deque[str] = deque(maxlen=20)
        self._lock = asyncio.Lock()
        self._ignore = False
        self._open: tuple[str, str | None] | None = None
        self._mode: str | None = None  # The last mode set here, not by the agent.
        if saved.get("working"):
            self._settle_tools("failed")
            if self.items and self.items[-1]["kind"] == "run":
                self._add("run", id=self.items[-1]["id"], status="crashed")
            self._add("notice", text="The server stopped during this turn. Send a message to "
                                     "continue.", tone="error")

    # --- What the page sees ---------------------------------------------------

    @property
    def workflow(self) -> str | None:
        """The workflow that answers here, or ``None`` when an agent does."""
        return self.harness.removeprefix(WORKFLOW) if self.harness.startswith(WORKFLOW) else None

    @property
    def runs(self) -> list[str]:
        """The workflow runs this conversation holds."""
        return [item["flow"] for item in self.items if item["kind"] == "run"]

    @property
    def attached(self) -> set[str]:
        """The files given to this conversation from outside the folder, by id."""
        return {file["id"] for message in (*self.items, *self.queue)
                for file in message.get("attached", [])}

    @property
    def state(self) -> str:
        """``working``, ``blocked``, ``failed``, ``done`` or ``idle``."""
        if self.asked or self.waiting:
            return "blocked"
        if self.turn is not None:
            return "working"
        if self.outcome == "failed":
            return "failed"
        return "done" if self.unseen else "idle"

    def view(self) -> dict[str, Any]:
        """Describe the session for the sidebar."""
        return {
            "id": self.id, "kind": "agent", "space": self.space, "state": self.state,
            "title": self.title or "New chat", "harness": self.harness, "level": self.level,
            "created_at": self.created_at, "updated_at": self.updated_at,
            "unseen": self.unseen, "archived": self.archived,
        }

    def detail(self) -> dict[str, Any]:
        """Describe what surrounds the transcript: choices, queue and limits."""
        return {
            **self.view(), "options": self.options, "commands": self.commands,
            "images": self.images, "usage": self.usage, "queue": self.queue,
            "paused": self.paused, "connecting": self.connecting, "note": self.note,
        }

    def dump(self) -> dict[str, Any]:
        """Return everything needed to continue after a restart."""
        return {
            "id": self.id, "space": self.space, "harness": self.harness, "title": self.title,
            "named": self.named, "level": self.level, "created_at": self.created_at,
            "updated_at": self.updated_at, "agent_session": self.agent_session,
            "picked": self.picked, "unseen": self.unseen, "archived": self.archived,
            "usage": self.usage, "queue": self.queue, "outcome": self.outcome,
            "working": self.turn is not None, "told": self.told, "parked": self.parked,
            "items": self.items,
        }

    def _add(self, kind: str, id: str | None = None, **fields: Any) -> dict[str, Any]:
        """Add an item, or replace the fields of the one with this id."""
        item = self._items.get(id) if id else None
        if item is None:
            item = {"id": id or uuid4().hex, "kind": kind, "at": time.time()}
            self.items.append(item)
            self._items[item["id"]] = item
        item.update(fields)
        # A copy: the text added next is sent on its own.
        self.emit(self, {"type": "item", "item": dict(item)})
        return item

    def adopt(self, story: tuple[dict[str, Any], dict[str, Any]]) -> None:
        """Begin with a run that was started elsewhere."""
        asked, run = story
        self.title = _title(asked["text"], run["name"])
        for item in (asked, run):
            self._add(**item)
        self._refresh()

    def _refresh(self) -> None:
        self.emit(self, {"type": "detail", "detail": self.detail()})
        self.changed(self)

    # --- The agent process ----------------------------------------------------

    async def connect(self) -> None:
        """Start the agent, or continue its session, unless it is already running."""
        async with self._lock:
            if self.workflow or (self._proc and self._proc.returncode is None):
                return
            await self._disconnect()
            if self.closed:
                raise WorkspaceError("This chat was closed")
            if self.executor is None:
                raise WorkspaceError(f"{self.harness} is not set up on this computer")
            if not Path(self.space).is_dir():
                raise WorkspaceError(f"{self.space} no longer exists")
            self.connecting = True
            self._refresh()
            try:
                async with asyncio.timeout(CONNECT_SECONDS):
                    await self._start()
            except TimeoutError:
                await self._disconnect()
                raise WorkspaceError(
                    f"{self.harness} did not start within {CONNECT_SECONDS} seconds"
                ) from None
            except BaseException:
                await self._disconnect()
                raise
            finally:
                self.connecting = False
                self._refresh()

    async def _start(self) -> None:
        assert self.executor is not None
        cmd, *args = self.executor.launch_cmd
        spawn = acp.spawn_agent_process if sys.platform == "win32" else _spawn_agent
        self._received = self._handled = 0
        self._stderr.clear()
        self._conn, self._proc = await self._stack.enter_async_context(
            spawn(self, _resolve_cmd(cmd), *args, cwd=self.space,
                  env=self.executor._spawn_env(), observers=[self.observe])
        )
        drain = asyncio.create_task(_drain_agent_stderr(self._proc.stderr, self._stderr))
        self._stack.callback(drain.cancel)
        init = await self._conn.initialize(protocol_version=acp.PROTOCOL_VERSION)
        caps = init.agent_capabilities
        self.images = bool(caps and caps.prompt_capabilities and caps.prompt_capabilities.image)
        opened = None
        if self.agent_session:
            opened = await self._continue(caps)
        if opened is None:
            opened = await self._conn.new_session(cwd=self.space, mcp_servers=[])
            self.agent_session = opened.session_id
            self.told = None
        self._session = opened
        self._take_options(opened.config_options)
        for option, value in list(self.picked.items()):
            try:
                await self._pick(option, value)
            except Exception as exc:  # noqa: BLE001 - a retired model must not block the chat
                logger.info("could not set %s to %s: %s", option, value, exc)
                self.picked.pop(option)
        await self._enter_level()

    async def _continue(self, caps: Any) -> Any:
        """Reopen the agent's own session, or return ``None`` when it cannot."""
        sessions = getattr(caps, "session_capabilities", None)
        options: dict[str, Any] = {"cwd": self.space, "session_id": self.agent_session,
                                   "mcp_servers": []}
        self._ignore = True  # A reload repeats the whole conversation.
        try:
            if getattr(sessions, "resume", None) is not None:
                return await self._conn.resume_session(**options)
            if getattr(caps, "load_session", False):
                opened = await self._conn.load_session(**options)
                await self.await_pending_updates()
                return opened
        except Exception as exc:  # noqa: BLE001
            logger.info("could not reopen agent session %s: %s", self.agent_session, exc)
        finally:
            self._ignore = False
        self.agent_session = None
        return None

    async def _disconnect(self) -> None:
        stack, self._stack = self._stack, AsyncExitStack()
        self._proc = self._session = None
        await stack.aclose()

    async def rest(self) -> None:
        """Stop an agent nobody is using. The next message starts it again."""
        if self.turn is None and not self._lock.locked():
            async with self._lock:
                await self._disconnect()

    # --- Choices --------------------------------------------------------------

    def _take_options(self, options: Any) -> None:
        """Keep the model, effort and other choices the agent offers."""
        self.options = []
        for option in options or []:
            if getattr(option, "type", None) != "select" or option.category == "mode":
                continue
            choices = []
            for entry in option.options:
                nested = getattr(entry, "options", None)
                choices += [
                    {"value": o.value, "name": o.name, "description": o.description}
                    for o in (nested if nested is not None else [entry])
                ]
            self.options.append({
                "id": option.id, "name": option.name, "category": option.category,
                "current": option.current_value, "choices": choices,
            })
        legacy = getattr(self._session, "models", None)
        if legacy and not any(o["category"] == "model" or o["id"] == "model"
                              for o in self.options):
            self.options.insert(0, {
                "id": LEGACY_MODEL, "name": "Model", "category": "model",
                "current": legacy.current_model_id,
                "choices": [{"value": m.model_id, "name": m.name, "description": m.description}
                            for m in legacy.available_models],
            })

    async def _pick(self, option: str, value: str) -> None:
        if option == LEGACY_MODEL:
            await self._conn.set_session_model(model_id=value, session_id=self.agent_session)
            choice = _model_choice(self._session)
            if choice is not None and self._session.models:
                self._session.models.current_model_id = value
                self._take_options(self._session.config_options)
            return
        if any(o["id"] == option and o["current"] == value for o in self.options):
            return
        answer = await self._conn.set_config_option(
            config_id=option, session_id=self.agent_session, value=value
        )
        self._take_options(answer.config_options)

    async def pick(self, option: str, value: str) -> None:
        """Choose a model, an effort, or another value the agent offers."""
        if self.workflow:
            raise WorkspaceError("A workflow has no such choice")
        await self.connect()
        known = next((o for o in self.options if o["id"] == option), None)
        if known is None or value not in {c["value"] for c in known["choices"]}:
            raise WorkspaceError(f"{self.harness} does not offer {value}")
        await self._pick(option, value)
        self.picked[option] = value
        self._refresh()

    async def set_level(self, level: str) -> None:
        """Choose how much the agent may do without asking."""
        if level not in LEVELS:
            raise WorkspaceError(f"Unknown permission level {level!r}")
        self.level = level
        if self._session is not None:
            await self._enter_level()
        self._refresh()

    async def _enter_level(self) -> None:
        """Move the agent to its own mode for the level, and say when it has none."""
        modes = getattr(self._session, "modes", None)
        mode = mode_for(self.level, modes)
        if mode and modes and mode != modes.current_mode_id:
            self._mode = mode
            await self._conn.set_session_mode(mode_id=mode, session_id=self.agent_session)
            modes.current_mode_id = mode
        current = modes.current_mode_id if modes else None
        asks = current is not None and (
            mode_enforces(current, "edits") or current.lower() in ("plan", "workspace-write")
        )
        self.note = None if self.level == "full" or asks else (
            "This agent decides on its own when to ask. Atelier can only check what it asks about."
        )

    # --- Turns ----------------------------------------------------------------

    def send(self, message: dict[str, Any]) -> str:
        """Start a turn, or queue the message behind the current one.

        :returns: the message's id.
        """
        message = {"id": uuid4().hex, **message}
        if self.turn is not None:
            self.queue.append(message)
            self._refresh()
        else:
            self._begin(message)
        return str(message["id"])

    def _begin(self, message: dict[str, Any]) -> None:
        if self.closed:
            raise WorkspaceError("This chat was closed")
        self._stopping = self._heard = False
        self.outcome, self.unseen = "idle", False
        self.last_used = time.monotonic()
        self.updated_at = time.time()
        if not self.title:
            self.title = _title(message["text"], self.workflow)
        user = self._add("user", id=message["id"], text=message["text"],
                         files=message.get("files", []), to=self.harness,
                         attached=message.get("attached", []),
                         inputs=message.get("inputs") or {},
                         images=[{"mime": i["mime"], "data": i["data"]}
                                 for i in message.get("images", [])])
        # Cancelled until the turn says otherwise: it may be stopped at any step.
        end = {"reason": "cancelled", "files": [], "before": None, "after": None}
        started = time.time()
        self.turn = asyncio.create_task(self._run(user, message, end))
        # A callback, because a task stopped before its first step runs none of its own code.
        self.turn.add_done_callback(lambda _: self._end(user, end, time.time() - started))
        self._refresh()

    async def _run(self, user: dict[str, Any], message: dict[str, Any],
                   end: dict[str, Any]) -> None:
        """Take one turn, writing how it went into ``end``."""
        handoff = None
        try:
            async with self._lock:  # Files may still be going back to an earlier message.
                before = await self._snapshot(user["id"], "before")
            if before:
                end["before"] = before
                self._add("user", id=user["id"], snapshot=before)
            if self.workflow:
                end["reason"] = await self._run_workflow(self.workflow, user, message)
            else:
                await self.connect()
                if self._stopping:
                    raise asyncio.CancelledError
                handoff, self._heard = self._story(user["id"]), True
                result = await self._conn.prompt(
                    session_id=self.agent_session, prompt=self._blocks(message, handoff)
                )
                await self.await_pending_updates()
                end["reason"] = result.stop_reason
        except asyncio.CancelledError:
            pass  # The changes made so far are still listed below.
        except Exception as exc:  # noqa: BLE001 - shown in the chat
            end["reason"] = "failed"
            self._heard = self._heard and handoff is None
            self._add("notice", text=self._explain(exc), tone="error")
            if self._proc is not None and self._proc.returncode is not None:
                await self._disconnect()
        finally:
            self._open = None
            self._answer_all(None)
            self._settle_tools("failed" if end["reason"] in ("failed", "cancelled")
                               else "completed")
        if end["before"] and (after := await self._snapshot(user["id"], "after")):
            end["after"] = after
            with suppress(WorkspaceError):
                end["files"] = await git.changed_between(Path(self.space), end["before"], after)

    async def _run_workflow(self, name: str, user: dict[str, Any],
                            message: dict[str, Any]) -> str:
        """Run a workflow and wait for it. A message with ``resume`` continues an earlier run.

        :returns: the turn's stop reason.
        """
        id = f"{user['id']}-run"
        again = message.get("resume")
        launch = asyncio.ensure_future(
            self.workflows.runs.resume(again) if again else
            self.workflows.launch(self.space, name, message)
        )
        stopped, why = False, None
        try:
            # Shielded: a run that is just starting has to be stopped by its id.
            flow = await asyncio.shield(launch)
            for item in self.items:
                if item["kind"] == "run" and item["flow"] == flow:
                    self._add("run", id=item["id"], continued=True)
            self._add("run", id=id, flow=flow, name=name, status="running", text="")
            # Its first step may have asked before this chat knew the run.
            self.waiting = flow in self.workflows.runs.inputs.waiting_runs()
            self._refresh()
            why = await self.workflows.runs.wait(flow)
        except asyncio.CancelledError:
            stopped = True
            flow = await launch
            await self.workflows.runs.stop_run(flow)
        self.waiting = False
        ended = await self.workflows.outcome(flow)
        if ended["status"] == "running":  # It ended without saying so.
            ended["status"] = "crashed"
        if ended["status"] != "completed":
            ended["text"] = ended["text"] or why or ""
        self._add("run", id=id, flow=flow, name=name, **ended)
        if stopped or ended["status"] == "stopped":
            return "cancelled"
        return "end_turn" if ended["status"] == "completed" else "failed"

    def _end(self, user: dict[str, Any], end: dict[str, Any], seconds: float) -> None:
        """Close the turn, whatever ended it, and send the next waiting message."""
        self._add("turn_end", id=f"{user['id']}-end", seconds=round(seconds, 1), **end)
        self.waiting = False
        if self._heard:
            self.told = self.items[-1]["id"]
        self.turn = None
        self.updated_at = time.time()
        self.last_used = time.monotonic()
        self.outcome = "failed" if end["reason"] == "failed" else "idle"
        self.unseen = end["reason"] != "cancelled"
        # After a stop or an error the person decides whether the rest still applies. A stop
        # may also come when the agent is done and only its changes are being listed.
        self.paused = bool(self.queue) and (
            self._stopping or self.closed or end["reason"] in ("failed", "cancelled")
        )
        if self.queue and not self.paused:
            self._begin(self.queue.pop(0))
        else:
            self._refresh()

    async def _snapshot(self, turn: str, when: str) -> str | None:
        """Save the folder's files so this turn can be shown and undone."""
        root = Path(self.space)
        if not (root / ".git").exists():
            return None
        try:
            async with git.still(root), asyncio.timeout(SNAPSHOT_SECONDS):
                return await git.snapshot(root, f"{self.refs}/{turn}/{when}")
        except (WorkspaceError, TimeoutError, OSError) as exc:
            logger.info("no snapshot for %s: %s", self.space, exc)
            return None

    @property
    def refs(self) -> str:
        """Where this session's snapshots are kept, out of every branch list."""
        return f"refs/atelier/chat/{self.id}"

    def _blocks(self, message: dict[str, Any], handoff: str | None) -> list[Any]:
        blocks: list[Any] = []
        if handoff:
            blocks.append(TextContentBlock(type="text", text=handoff))
        blocks.append(TextContentBlock(type="text", text=message["text"]))
        for name in message.get("files", []):
            path = Path(self.space) / name
            blocks.append(ResourceContentBlock(
                type="resource_link", name=name, uri=path.as_uri(),
            ))
        for file in message.get("attached", []):
            blocks.append(ResourceContentBlock(
                type="resource_link", name=file["name"], uri=Path(file["path"]).as_uri(),
            ))
        for image in message.get("images", []):
            blocks.append(ImageContentBlock(
                type="image", data=image["data"], mime_type=image["mime"],
            ))
        return blocks

    def _story(self, until: str) -> str | None:
        """Tell the agent what was said here without it, before the message ``until``."""
        ids = [item["id"] for item in self.items]
        begin = ids.index(self.told) + 1 if self.told in ids else 0
        parts = []
        for item in self.items[begin:ids.index(until)]:
            if item["kind"] == "user":
                parts.append(f"User: {item['text']}")
            elif item["kind"] == "assistant":
                parts.append(f"Assistant: {item['text']}")
            elif item["kind"] == "tool" and item.get("status") == "completed":
                parts.append(f"(Assistant used a tool: {item['title']})")
            elif item["kind"] == "notice" and item.get("snapshot"):
                parts.append(f"(The user changed the files here. {item['text']})")
            elif item["kind"] == "run" and not item.get("continued"):
                said = [item["text"], *(r["text"] for r in item.get("results", []))]
                parts.append(
                    f"(The Atelier workflow {item['name']} ran. It ended as {item['status']}. "
                    f"`atelier diagnose {item['flow']}` says more.)\n" + "\n\n".join(said).strip()
                )
        if not parts:
            return None
        text = "\n\n".join(parts)
        if len(text) > HANDOFF_TEXT:
            text = "[earlier messages left out]\n" + text[-HANDOFF_TEXT:]
        return (
            ("This happened in the conversation since your last turn. " if begin else
             "You are continuing a conversation that began in another session. This is what was "
             "said so far. ")
            + "The files may have changed since; read them before relying on it.\n\n"
            f"<conversation>\n{text}\n</conversation>\n\nThe user's next message:"
        )

    def _explain(self, exc: Exception) -> str:
        """Say what went wrong, with the agent's last words when it died."""
        text = str(exc).strip() or type(exc).__name__
        if isinstance(exc, ConnectionError):
            text = f"{self.harness} stopped before it finished."
        data = getattr(exc, "data", None)
        if isinstance(data, dict):
            detail = data.get("details") or data.get("message")
            if isinstance(detail, str) and detail not in text:
                text = f"{text}: {detail}"
        if self._proc is not None and self._proc.returncode is not None and self._stderr:
            text += "\n" + "\n".join(list(self._stderr)[-5:])
        if not self.workflow and ("auth" in text.lower() or "login" in text.lower()):
            text += f"\nSign in to {self.harness} in a terminal, then send your message again."
        return text

    async def stop(self) -> None:
        """Stop the current turn. Waiting messages stay in the queue."""
        turn = self.turn
        if turn is None:
            return
        if self._stopping and self._session is None:
            # It is ending already. A second stop would cut short what it still has to clean up.
            await asyncio.wait({turn})
            return
        self._stopping = True
        self._answer_all(None)
        if self._session is not None:
            with suppress(Exception):
                await asyncio.wait_for(self._conn.cancel(session_id=self.agent_session), 1)
            done, _ = await asyncio.wait({turn}, timeout=CANCEL_SECONDS)
            if done:
                return
        turn.cancel()
        await asyncio.wait({turn})
        # It did not stop when asked, so its process cannot be trusted to be idle.
        async with self._lock:
            await self._disconnect()

    async def send_now(self, message_id: str) -> None:
        """Stop the current turn and send this waiting message next."""
        message = self._waiting(message_id)
        self.queue.remove(message)
        waiting, self.queue = self.queue, []
        await self.stop()
        self.queue = [*waiting, *self.queue]
        self.paused = False
        if self.turn is None:
            self._begin(message)
        else:
            self.queue.insert(0, message)
            self._refresh()

    def resume_queue(self) -> None:
        """Send the messages that were held back after a stop, an error or a restart."""
        self.paused = False
        if self.queue and self.turn is None:
            self._begin(self.queue.pop(0))

    def unqueue(self, message_id: str) -> dict[str, Any]:
        """Take a waiting message back out of the queue."""
        message = self._waiting(message_id)
        self.queue.remove(message)
        self.paused = self.paused and bool(self.queue)
        self._refresh()
        return message

    def _waiting(self, message_id: str) -> dict[str, Any]:
        for message in self.queue:
            if message["id"] == message_id:
                return message
        raise WorkspaceError("This message was already sent")

    async def rewind(self, message_id: str, check: Callable[[], None]) -> list[str]:
        """Put the folder's files back as they were before a message.

        :param check: raises while some agent works in the folder.
        """
        async with self._lock:
            return await self._rewind(message_id, check)

    async def _rewind(self, message_id: str, check: Callable[[], None]) -> list[str]:
        item = self._items.get(message_id)
        if not item or not item.get("snapshot"):
            raise WorkspaceError("There is no saved copy of the files for this message")
        root, notice = Path(self.space), uuid4().hex
        async with git.still(root):
            check()
            # The files as they are now, so this can be undone the same way.
            now = await git.snapshot(root, f"{self.refs}/{notice}/before")
            paths, text = None, "Only some files were restored."
            try:
                paths = await git.restore(root, item["snapshot"], now=now)
                count = f"{len(paths)} file{'' if len(paths) == 1 else 's'}"
                text = "The files already matched that point." if not paths else (
                    f"Restored {count} to before “{_title(item['text'])}”."
                    if item["kind"] == "user" else f"Put {count} back.")
            finally:
                self._add("notice", id=notice, tone="info", text=text,
                          snapshot=None if paths == [] else now)
        return paths

    async def cut(self, message_id: str, files: bool,
                  check: Callable[[], None]) -> dict[str, Any]:
        """Take a message and all that came after it out of the conversation.

        :param message_id: the message the person wants to write again.
        :param files: also put the folder's files back as they were before it.
        :param check: raises while some agent works in the folder.
        :returns: the message, to be written again.
        """
        async with self._lock:
            message = self._items.get(message_id)
            if message is None or message["kind"] != "user":
                raise WorkspaceError("This message is no longer in the chat")
            notice = []
            if files:
                await self._rewind(message_id, check)
                notice = [self.items[-1]]
            # A message may have been sent meanwhile. Nothing waits between here and the end.
            if self.turn is not None:
                raise WorkspaceError("Stop the agent before changing the conversation")
            # An agent cannot forget: a new session of it is told what is left.
            self.agent_session = self.told = self.parked = None
            self.items = [*self.items[:self.items.index(message)], *notice]
            self._items = {item["id"]: item for item in self.items}
            for flow in set(self.runs):  # Its continuation may be gone.
                last = [i for i in self.items if i["kind"] == "run" and i["flow"] == flow][-1]
                last.pop("continued", None)
            self.outcome, self.unseen = "idle", False
            self.emit(self, {"type": "items", "items": [dict(item) for item in self.items],
                             "detail": self.detail()})
            self.changed(self)
            self._ignore = True  # Its last words belong to what was taken out.
            try:
                await self._disconnect()
            finally:
                self._ignore = False
        return message

    def copy(self, until: str | None) -> dict[str, Any]:
        """Return a new chat, as :meth:`dump` would, that begins with this conversation.

        :param until: the last item to copy, or ``None`` for every turn that has ended.
        """
        ids = [item["id"] for item in self.items]
        if until is not None:
            if until not in ids:
                raise WorkspaceError("This message is no longer in the chat")
            end = ids.index(until) + 1
        else:
            end = len(ids)
        if self.turn is not None:  # What is still being written stays here.
            end = min(end, max(i for i, item in enumerate(self.items) if item["kind"] == "user"))
        if not end:
            raise WorkspaceError("There is nothing to copy yet")
        return {
            "id": uuid4().hex, "space": self.space, "harness": self.harness, "level": self.level,
            "title": _title(f"{self.title or 'New chat'} (copy)"), "named": True,
            "picked": dict(self.picked), "items": copy.deepcopy(self.items[:end]),
        }

    async def switch(self, harness: str, executor: AcpHarnessExecutor | None) -> None:
        """Continue the conversation with another agent, or with a workflow."""
        if self.turn is not None:
            raise WorkspaceError("Stop the agent before changing it")
        async with self._lock:
            await self._disconnect()
        if self.agent_session:
            # Its session stays, so a workflow can take one turn in the middle.
            self.parked = {"harness": self.harness, "agent_session": self.agent_session,
                           "told": self.told, "picked": self.picked, "usage": self.usage}
        self.harness, self.executor = harness, executor
        back = self.parked if self.parked and self.parked["harness"] == harness else {}
        self.agent_session, self.told = back.get("agent_session"), back.get("told")
        self.picked, self.usage = back.get("picked", {}), back.get("usage")
        self.options, self.commands, self.note, self.images = [], [], None, False
        self._refresh()

    async def halt(self) -> None:
        """Stop the turn and the agent's process. The next message starts it again."""
        await self.stop()
        async with self._lock:
            await self._disconnect()

    async def close(self) -> None:
        """Stop for good: nothing starts the agent again."""
        self.closed = True
        await self.halt()

    # --- What the agent sends ---------------------------------------------------

    def _settle_tools(self, status: str) -> None:
        for item in reversed(self.items):
            if item["kind"] == "user":
                break
            if item["kind"] == "tool" and item.get("status") in ("pending", "in_progress"):
                self._add("tool", id=item["id"], status=status)
            elif item["kind"] == "ask" and item["answer"] is None:
                self._add("ask", id=item["id"], answer="Cancelled", allowed=False)

    async def session_update(self, session_id: str, update: Any, **kwargs: Any) -> None:
        """Turn one agent update into a transcript item."""
        try:
            if not self._ignore:
                self._take(update)
        finally:
            self._handled += 1
            if self._handled >= self._received:
                self._idle.set()

    def _take(self, update: Any) -> None:
        if isinstance(update, AgentMessageChunk | AgentThoughtChunk):
            kind = "assistant" if isinstance(update, AgentMessageChunk) else "thought"
            self._text(kind, getattr(update.content, "text", None) or "", update.message_id)
        elif isinstance(update, ToolCallStart | ToolCallProgress):
            self._tool(update)
        elif isinstance(update, AgentPlanUpdate):
            user = next((i for i in reversed(self.items) if i["kind"] == "user"), None)
            self._add("plan", id=f"{user['id'] if user else self.id}-plan", entries=[
                {"text": e.content, "status": e.status} for e in update.entries
            ])
        elif isinstance(update, AvailableCommandsUpdate):
            self.commands = [{"name": c.name, "description": c.description}
                             for c in update.available_commands]
            self._refresh()
        elif isinstance(update, ConfigOptionUpdate):
            self._take_options(update.config_options)
            self._refresh()
        elif isinstance(update, CurrentModeUpdate):
            self._mode_changed(update.current_mode_id)
        elif isinstance(update, UsageUpdate):
            self.usage = {"used": update.used, "size": update.size,
                          "cost": update.cost.amount if update.cost else None}
            self._refresh()
        elif isinstance(update, SessionInfoUpdate) and update.title and not self.named:
            self.title = _title(update.title)
            self._refresh()

    def _text(self, kind: str, text: str, message_id: str | None) -> None:
        """Add to the message being written, or start the next one."""
        if not text:
            return
        last = self.items[-1] if self.items else None
        if last and last["kind"] == kind and self._open == (kind, message_id):
            last["text"] += text
            self.emit(self, {"type": "append", "item": last["id"], "text": text})
            return
        if not text.strip():
            return
        self._open = (kind, message_id)
        self._add(kind, text=text)

    def _tool(self, update: Any) -> None:
        item_id = f"tool-{update.tool_call_id}"
        fields: dict[str, Any] = {}
        if update.title:
            fields["title"] = update.title
        if update.kind:
            fields["tool"] = update.kind
        if update.status:
            fields["status"] = update.status
        if update.locations:
            fields["paths"] = [
                {"path": self._short(place.path), "line": place.line} for place in update.locations
            ]
        if update.content is not None:
            patches, texts = [], []
            for block in update.content:
                if isinstance(block, FileEditToolCallContent):
                    patches.append(edit_patch(self._short(block.path), block.old_text,
                                              block.new_text))
                elif text := getattr(getattr(block, "content", None), "text", None):
                    texts.append(text)
            if patches:
                fields["patch"] = "".join(patches)
            if texts:
                fields["text"] = _tail("\n".join(texts))
        raw = update.raw_input
        if isinstance(raw, dict):
            command = raw.get("command")
            if isinstance(command, list):
                command = " ".join(str(part) for part in command)
            # Most agents title the call with the command itself.
            if isinstance(command, str) and (update.title or "") not in command:
                fields["command"] = command[:2000]
        meta = update.field_meta or {}
        ended = meta.get("terminal_exit")
        if isinstance(ended, dict) and ended.get("exit_code") is not None:
            fields["exit_code"] = ended["exit_code"]
        item = self._items.get(item_id)
        if item is None:
            fields = {"title": "Tool", "tool": "other", "status": "pending", **fields}
        # Codex and Claude send a command's output beside the call, as it is printed.
        for name in ("terminal_output_delta", "terminal_output"):
            data = meta.get(name)
            if isinstance(data, dict) and isinstance(data.get("data"), str):
                printed = _ESCAPES.sub("", data["data"])
                fields["text"] = _tail(fields.get("text", (item or {}).get("text", "")) + printed)
        self._add("tool", id=item_id, **fields)

    def _short(self, path: str) -> str:
        """Return a path inside the folder without the folder's own name."""
        with suppress(ValueError):
            return Path(path).relative_to(self.space).as_posix()
        return path

    def _mode_changed(self, mode: str) -> None:
        """Follow a mode the agent changed itself, such as leaving its plan mode."""
        modes = getattr(self._session, "modes", None)
        if modes:
            modes.current_mode_id = mode
        if self._session is None or mode == self._mode:
            return
        self._mode = None
        lowered = mode.lower()
        if "bypass" in lowered or "full-access" in lowered:
            self.level = "full"
        elif "accept" in lowered:
            self.level = "edits"
        elif "plan" in lowered:
            self.level = "plan"
        elif self.level == "plan" and "read-only" not in lowered:
            self.level = "ask"
        self._refresh()

    async def request_permission(self, options: list[Any], session_id: str, tool_call: Any,
                                 **kwargs: Any) -> RequestPermissionResponse:
        """Answer from the permission level, or ask the person and wait."""
        kind = tool_call.kind or self._items.get(f"tool-{tool_call.tool_call_id}", {}).get("tool")
        self._tool(tool_call)
        decision = self._decide(kind)
        if decision is not None:
            wanted = ("allow_once", "allow_always") if decision else ("reject_once",
                                                                      "reject_always")
            for name in wanted:
                for option in options:
                    if option.kind == name:
                        return _chose(option.option_id)
            if not decision:
                return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))
        tool = self._items[f"tool-{tool_call.tool_call_id}"]
        ask = self._add("ask", call=tool["id"], title=tool["title"], tool_kind=kind, answer=None,
                        options=[{"id": o.option_id, "name": o.name, "kind": o.kind}
                                 for o in options])
        future: asyncio.Future[str | None] = asyncio.get_running_loop().create_future()
        self.asked[ask["id"]] = future
        self._refresh()
        try:
            answer = await future
        finally:
            self.asked.pop(ask["id"], None)
        chosen = next((o for o in options if o.option_id == answer), None)
        self._add("ask", id=ask["id"], answer=chosen.name if chosen else "Cancelled",
                  allowed=bool(chosen and chosen.kind.startswith("allow")))
        self._refresh()
        if chosen is None:
            return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))
        return _chose(chosen.option_id)

    def _decide(self, kind: str | None) -> bool | None:
        """Return the level's own answer to a request, or ``None`` to ask the person."""
        if self.level == "full" and kind != "switch_mode":
            return True
        if kind in READ_KINDS:
            return True
        if self.level == "edits" and kind in EDIT_TOOL_KINDS:
            return True
        # A plan ends with the agent asking to start; that is the person's call.
        if self.level == "plan" and kind != "switch_mode":
            return False
        return None

    def answer(self, ask_id: str, option: str) -> None:
        """Give the person's answer to a waiting request."""
        future = self.asked.get(ask_id)
        item = self._items.get(ask_id)
        if future is None or future.done() or item is None:
            raise WorkspaceError("This question was already answered")
        if option not in {o["id"] for o in item["options"]}:
            raise WorkspaceError("Choose one of the offered answers")
        future.set_result(option)

    def _answer_all(self, option: str | None) -> None:
        for future in list(self.asked.values()):
            if not future.done():
                future.set_result(option)

    def seen(self) -> None:
        """Record that the person looked at the result."""
        if self.unseen or self.outcome == "failed":
            self.unseen = False
            self.outcome = "idle"
            self._refresh()


class Errand(AgentSession):
    """An agent that answers one question outside any chat. Nothing of it is saved."""

    def __init__(self, space: Path, harness: str, executor: AcpHarnessExecutor | None,
                 workflows: Workflows, picked: dict[str, str]) -> None:
        super().__init__({"id": uuid4().hex, "space": str(space), "harness": harness,
                          "picked": picked}, executor, lambda *_: None, lambda *_: None, workflows)

    def _decide(self, kind: str | None) -> bool:
        return kind in READ_KINDS  # Nobody is there to ask.

    async def answer_to(self, question: str) -> str:
        """Ask, and return the last thing the agent said."""
        try:
            async with asyncio.timeout(CONNECT_SECONDS):
                await self.connect()
                await self._conn.prompt(session_id=self.agent_session, prompt=self._blocks(
                    {"text": question}, None))
                await self.await_pending_updates()
        except TimeoutError:
            raise WorkspaceError(f"{self.harness} took too long to answer") from None
        except WorkspaceError:
            raise
        except Exception as exc:  # noqa: BLE001 - shown on the page
            raise WorkspaceError(self._explain(exc)) from exc
        finally:
            await self.close()
        said = [item["text"].strip() for item in self.items if item["kind"] == "assistant"]
        if not said:
            raise WorkspaceError(f"{self.harness} gave no answer")
        return str(said[-1])


def _chose(option_id: str) -> RequestPermissionResponse:
    return RequestPermissionResponse(
        outcome=AllowedOutcome(outcome="selected", option_id=option_id)
    )


def _title(text: str, workflow: str | None = None) -> str:
    line = next((line.strip() for line in text.splitlines() if line.strip()), None)
    if workflow:
        line = f"{workflow}: {line}" if line else workflow
    line = line or "New chat"
    return line if len(line) <= 60 else line[:59].rstrip() + "…"


def _tail(text: str) -> str:
    """Keep the end of long output, where a command says how it went."""
    if len(text) <= TOOL_TEXT:
        return text
    return CUT + text[-TOOL_TEXT + len(CUT):]


def check_image(data: str, limit: int = 10_000_000) -> None:
    """Refuse an image that is not valid base64 or is too large for an agent."""
    try:
        size = len(base64.b64decode(data, validate=True))
    except ValueError:
        raise WorkspaceError("This image could not be read") from None
    if size > limit:
        raise WorkspaceError("Images can be up to 10 MB")
