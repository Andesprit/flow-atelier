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
import secrets
import signal
import sys
import time
from collections import deque
from collections.abc import Callable
from contextlib import AsyncExitStack, suppress
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import unquote
from uuid import uuid4

import acp
from acp.router import Route
from acp.schema import (
    AgentMessageChunk,
    AgentPlanUpdate,
    AgentThoughtChunk,
    AllowedOutcome,
    AuthCapabilities,
    AuthMethodAgent,
    AuthMethodTerminal,
    AvailableCommandsUpdate,
    ClientCapabilities,
    ConfigOptionUpdate,
    CurrentModeUpdate,
    DeniedOutcome,
    ElicitationCapabilities,
    ElicitationFormCapabilities,
    ElicitationUrlCapabilities,
    FileEditToolCallContent,
    HttpHeader,
    HttpMcpServer,
    ImageContentBlock,
    RequestPermissionResponse,
    ResourceContentBlock,
    SessionInfoUpdate,
    TextContentBlock,
    ToolCallProgress,
    ToolCallStart,
    UsageUpdate,
    UserMessageChunk,
)

from flow_atelier.services.executor.acp_registry import without_npx
from flow_atelier.services.executor.harness import (
    EDIT_TOOL_KINDS,
    ERROR_REPLY_MAX_CHARS,
    AcpHarnessExecutor,
    _client_reviewed_mode,
    _drain_agent_stderr,
    _model_choice,
    _pick_permissive_mode,
    _ProbeClient,
    _resolve_cmd,
    _signal_agent_group,
    _spawn_agent,
    mode_enforces,
)
from flow_atelier.services.executor.usage_limit import (
    CLAUDE_RATE_LIMIT_META,
    claude_reset,
    is_usage_limit,
    is_usage_limit_reply,
    parse_reset,
)
from flow_atelier.services.workspace import git
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.shown import PICTURES

if TYPE_CHECKING:
    from flow_atelier.services.api.server_runs import ServerRuns
    from flow_atelier.services.workspace.tools import Given
    from flow_atelier.services.workspace.workflows import Workflows

logger = logging.getLogger(__name__)

# The name of an answerer that is a workflow starts with this. One of another folder ends with
# that folder: ``workflow:release@/home/me/shop``.
WORKFLOW = "workflow:"
LEVELS = ("plan", "ask", "edits", "full")
READ_KINDS = frozenset({"read", "search", "think"})
TOOL_TEXT = 20_000
CUT = "[earlier output left out]\n"
DIFF_SOURCE = 200_000
HANDOFF_TEXT = 24_000
LINE_TEXT = 140
PART = 150  # Items of a transcript sent at once.
HELD_TEXT = 1000
# The longest picture from a step that is kept, as the agent sends it.
PICTURE_TEXT = 20_000_000
CONNECT_SECONDS = 120
SIGN_IN_SECONDS = 600
_SIGN_IN = re.compile(r"auth(?!ors?\b)|log ?in\b|sign ?in\b", re.IGNORECASE)
_BUSY = re.compile(r"overloaded|temporarily unavailable|too many requests", re.IGNORECASE)
AUTH_REQUIRED = -32000  # What the protocol answers to an agent that is not signed in.
CUT_OFF = "Atelier was closed during this turn. Send a message to continue."
RUN_CUT_OFF = "It was cut off before it ended."
SNAPSHOT_SECONDS = 30
CANCEL_SECONDS = 5
# How long an idle agent gets to end by itself. Codex takes two seconds, and nobody waits for that.
CLOSE_SECONDS = 0.2
LEGACY_MODEL = "session_model"
# The limits of a Claude plan, in a person's words.
PLAN_LIMITS = {
    "five_hour": "5 hours", "seven_day": "week", "seven_day_opus": "week, Opus",
    "seven_day_sonnet": "week, Sonnet",
}
# The tools an agent gets from here to start and follow subflows, by server name.
FLOW_TOOLS = "atelier_flows"
# What the transcript calls them.
_FLOW_TOOL_TITLES = {
    "start_flow": "Start a subflow", "wait_for_flows": "Wait for subflows",
    "read_flow": "Read a subflow", "send_to_flow": "Write to a subflow",
    "stop_flow": "Stop a subflow", "list_flows": "List the subflows",
    "list_agents": "List the agents", "list_workflows": "List the workflows",
    "show": "Show something", "ask_for_secret": "Ask for a secret",
    "write_later": "Plan to come back", "workflow_guide": "Read how to write a workflow",
    "save_workflow": "Save a workflow",
}
# Every agent process says what this client can do: questions shown as a form, and the
# steps of an agent's own subagents.
CLIENT = ClientCapabilities(
    auth=AuthCapabilities(terminal=True),
    elicitation=ElicitationCapabilities(form=ElicitationFormCapabilities(),
                                        url=ElicitationUrlCapabilities()),
    field_meta={"subagent-transcript": True},
)
# Colours and cursor moves in a command's output, which the chat shows as plain text.
_ESCAPES = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")

# A file that a message named, the way an agent repeats it.
_FILE_LINK = re.compile(r"\[@[^\]]*\]\(file://([^)\s]+)\)")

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


def workflow_of(harness: str) -> tuple[str | None, str | None]:
    """Return the workflow that an answerer is, and the folder it is from when it names one."""
    if not harness.startswith(WORKFLOW):
        return None, None
    name, _, home = harness.removeprefix(WORKFLOW).partition("@")
    return name, home or None


def edit_patch(path: str, old: str | None, new: str) -> str:
    """Return an edit as a unified diff, the one form the page draws."""
    if len(old or "") + len(new) > DIFF_SOURCE:
        return f"--- a/{path}\n+++ b/{path}\n\\ This edit is too large to show\n"
    return "".join(f"{line}\n" for line in difflib.unified_diff(
        (old or "").splitlines(), new.splitlines(), f"a/{path}", f"b/{path}", lineterm="",
    ))


def first_line(text: str) -> str:
    """Return the first line with words in it, without its Markdown, for a list."""
    lines = (line.strip("#*> ") for line in re.sub(r"\*\*|`", "", text).splitlines())
    return next((line[:LINE_TEXT] for line in lines if line), "")


def question(runs: ServerRuns, flow_id: str) -> str:
    """Return what a run asks the person now, in one line."""
    return next((first_line(asked.prompt) for asked in runs.inputs.pending(flow_id)), "")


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
        self.pinned: bool = saved.get("pinned", False)
        # Out of the list until this time, or until it needs the person.
        self.snoozed: float | None = saved.get("snoozed")
        # The flow this one belongs to. ``owes`` while that flow's agent waits for its end.
        self.parent: str | None = saved.get("parent")
        self.owes: bool = saved.get("owes", False)
        # One of several agents that got the same message, until it answers.
        self.trial: bool = saved.get("trial", False)
        # An agent wants to run this, and the person has to allow it first.
        self.held: bool = saved.get("held", False)
        # The deleted worktree it worked in: its project, branch and commit.
        self.tree: dict[str, str] | None = saved.get("tree")
        # The pull request it looks after, and what it knows of it.
        self.minds: dict[str, Any] | None = saved.get("minds")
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
        # Set by the hub: where this session's agent finds its flow tools, and who hears
        # that nothing is left to do here.
        self.key = secrets.token_urlsafe(32)
        self.tools: Callable[[], str | None] = lambda: None
        # The servers the person gives to every agent.
        self.given: Callable[[str, bool, bool], list[Given]] = lambda *_: []
        self.rested: Callable[[AgentSession], None] = lambda _: None
        # Names the flows that worked in the same folder since a time.
        self.beside: Callable[[AgentSession, float], list[str]] = lambda *_: []
        # Says what an agent must know of another flow that the person names in a message.
        self.others: Callable[[AgentSession, str], str] = lambda _, id: ""
        # Tells all that was done here before a message that wants a workflow of it.
        self.record: Callable[[AgentSession, str], str] = lambda _, id: ""
        # Keeps a picture that a step made, and says how to find it.
        self.keep: Callable[[str, bytes], dict[str, str]] | None = None
        # Told when the agent runs and has nothing else to answer. ``plan`` is what it said
        # of the limits of the person's plan.
        self.ready: Callable[[AgentSession], None] = lambda _: None
        self.plan: Callable[[str], list[dict[str, Any]]] = lambda _: []
        # Remembers what the agent offers, and shows that before it runs again.
        self.offered: Callable[..., None] = lambda *_, **__: None
        self.expect: Callable[[AgentSession], None] = lambda _: None
        self.equipped = False  # This session's agent has the flow tools.
        self.options: list[dict[str, Any]] = []
        self.commands: list[dict[str, str]] = []
        self.images = False
        self.note: str | None = None
        self.connecting = False
        self.closed = False
        # Its turn was stopped for a message that begins the next one in a moment.
        self.between = False
        # On the way to another folder: messages wait until it is there.
        self.moving = False
        self.replays = False  # It began elsewhere, and its agent tells here what was said.
        self._stopping = False
        self.stops = 0  # How often a turn was stopped.
        self._cut = False  # Atelier closed during the turn, which nobody stopped.
        self._starting: asyncio.Task[None] | None = None
        self._leaving = False
        # Waiting messages, the first in the queue, that were written after a stop. They go
        # by themselves, while the ones before them wait for the person.
        self._fresh: set[str] = set()
        self._ending = False  # The process is on its way out, so no turn may use it.
        self.sign_ins: list[Any] = []  # The ways to sign in that the agent offers.
        self._signing: asyncio.Task[None] | None = None
        self._heard = False  # The agent got this turn's message.
        self._resets: datetime | None = None  # When the agent said that its plan goes on.
        self.last_used = time.monotonic()
        self.turn: asyncio.Task[None] | None = None
        self.asked: dict[str, asyncio.Future[Any]] = {}
        self._items = {item["id"]: item for item in self.items}
        self._stack = AsyncExitStack()
        self._proc: asyncio.subprocess.Process | None = None
        self._session: Any = None
        self._stderr: deque[str] = deque(maxlen=20)
        self._lock = asyncio.Lock()
        self._ignore = False
        # The message being written, for the agent (``None``) and each of its own subagents.
        self._open: dict[str | None, tuple[str, str | None, dict[str, Any]]] = {}
        self._mode: str | None = None  # The last mode set here, not by the agent.
        if saved.get("working"):
            self._settle_tools("failed")
            self._add("notice", text=CUT_OFF, tone="error")
        # The server ended before it was known how this run did.
        for item in [i for i in self.items if i["kind"] == "run" and i["status"] == "running"]:
            self._add("run", id=item["id"], status="crashed", text=RUN_CUT_OFF)
            self.outcome = "failed"

    # --- What the page sees ---------------------------------------------------

    @property
    def workflow(self) -> str | None:
        """The workflow that answers here, or ``None`` when an agent does."""
        return workflow_of(self.harness)[0]

    @property
    def makes(self) -> bool:
        """Whether this turn is about making a workflow, which the person asked for."""
        asked = next((i for i in reversed(self.items)
                      if i["kind"] == "user" and not i.get("flows")), {})
        return bool(asked.get("makes"))

    @property
    def used(self) -> bool:
        """Whether it holds anything worth keeping."""
        return bool(self.items or self.title or self.minds)

    @property
    def runs(self) -> list[str]:
        """The workflow runs this conversation holds."""
        return [item["flow"] for item in self.items if item["kind"] == "run"]

    @property
    def attached(self) -> set[str]:
        """The files this conversation holds from outside the folder, by id."""
        return {file["id"] for message in (*self.items, *self.queue)
                for name in ("attached", "pictures") for file in message.get(name, [])}

    @property
    def line(self) -> str:
        """What a list says about this flow: what it asks or does now, or what it said last."""
        for flow in self.runs[-1:] if self.waiting else []:
            if asked := question(self.workflows.runs, flow):
                return asked
        for item in reversed(self.items):
            if item["kind"] == "form" and item["answer"] is None:
                asked = [item["text"], *(field["text"] for field in item["fields"])]
                return next((text[:LINE_TEXT] for text in asked if text), "")
            if item["kind"] == "tool" and self.turn is not None:
                return str(item["title"])[:LINE_TEXT]
            if item["kind"] in ("assistant", "notice", "run") and not item.get("within"):
                results = [one["text"] for one in item.get("results", [])]
                return first_line(item["text"] or "".join(results[-1:]) or item.get("name", ""))
            if item["kind"] == "flow" and item.get("group"):
                asked = sum(i.get("group") == item["group"] for i in self.items)
                return f"Asked {asked} agents"
            if item["kind"] == "user":
                break
        return ""

    @property
    def ended(self) -> str | None:
        """Why the last turn ended, or ``None`` before the first one did."""
        return next((i["reason"] for i in reversed(self.items) if i["kind"] == "turn_end"), None)

    @property
    def state(self) -> str:
        """``working``, ``blocked``, ``failed``, ``done`` or ``idle``."""
        if self.asked or self.waiting or self.held:
            return "blocked"
        if self.turn is not None:
            return "working"
        if self.outcome == "failed":
            return "failed"
        return "done" if self.unseen else "idle"

    @property
    def stopping(self) -> bool:
        """Whether the person stopped the turn, which is not over yet."""
        return self._stopping and self.turn is not None

    def view(self) -> dict[str, Any]:
        """Describe the session for the sidebar."""
        return {
            "id": self.id, "kind": "agent", "space": self.space, "state": self.state,
            "title": self.title or "New flow", "harness": self.harness, "level": self.level,
            "created_at": self.created_at, "updated_at": self.updated_at,
            "unseen": self.unseen, "archived": self.archived, "parent": self.parent,
            "pinned": self.pinned, "snoozed": self.snoozed,
            "line": self.line, "ended": self.ended, "was": self.tree and self.tree["project"],
        }

    def detail(self) -> dict[str, Any]:
        """Describe what surrounds the transcript: choices, queue and limits."""
        return {
            **self.view(), "options": self.options, "commands": self.commands,
            "images": self.images, "usage": self.usage, "queue": self.queue,
            "paused": self.paused, "held": self.held, "connecting": self.connecting,
            "stopping": self.stopping,
            "minds": self.minds and self.minds["number"],
            "note": self.note, "plan": self.plan(self.harness),
        }

    def part(self, begin: str | None = None, end: str | None = None) -> dict[str, Any]:
        """Return the end of the transcript, which is what a page shows first.

        :param begin: the first item to return, for a page that had more than that before.
        :param end: return what comes before this item instead.
        """
        ids = [item["id"] for item in self.items]
        stop = ids.index(end) if end else len(ids)
        if begin in ids[:stop]:
            start = ids.index(begin)
        else:
            start = max(0, stop - PART)
            # Begin with a message, unless the turn is very long.
            start = next((i for i in range(start, max(0, start - PART), -1)
                          if self.items[i]["kind"] == "user"), start)
        return {"items": [light(item) for item in self.items[start:stop]], "earlier": start,
                "before": ids[start - 1] if start else None}

    def find(self, text: str) -> list[dict[str, Any]]:
        """Return the messages in which something was said, the first one first.

        :param text: what to look for; with nothing, every message of the person.
        """
        wanted, found = text.casefold(), []
        for item in self.items:
            mine = item["kind"] == "user" and not item.get("flows")
            told = item["kind"] == "assistant" and not item.get("within")
            said = item.get("text") if mine or told else None
            if said and (wanted or mine) and (at := said.casefold().find(wanted)) >= 0:
                begin = max(0, at - 40)
                found.append({
                    "id": item["id"], "mine": mine, "at": item.get("at"),
                    "text": ("…" if begin else "") + " ".join(said[begin:at + 120].split()),
                })
        return found

    def item(self, id: str) -> dict[str, Any]:
        """Return one item of the transcript with all that it holds."""
        if id not in self._items:
            raise WorkspaceError("This is no longer in the flow")
        return dict(self._items[id])

    def dump(self) -> dict[str, Any]:
        """Return everything needed to continue after a restart."""
        return {
            "id": self.id, "space": self.space, "harness": self.harness, "title": self.title,
            "named": self.named, "level": self.level, "created_at": self.created_at,
            "updated_at": self.updated_at, "agent_session": self.agent_session,
            "picked": self.picked, "unseen": self.unseen, "archived": self.archived,
            "pinned": self.pinned, "snoozed": self.snoozed,
            "usage": self.usage, "queue": self.queue, "outcome": self.outcome,
            "working": self.turn is not None, "told": self.told, "parked": self.parked,
            "parent": self.parent, "owes": self.owes, "held": self.held, "minds": self.minds,
            "trial": self.trial, "tree": self.tree,
            "items": self.items,
        }

    def _add(self, kind: str, id: str | None = None, **fields: Any) -> dict[str, Any]:
        """Add an item, or replace the fields of the one with this id."""
        item = self._items.get(id) if id else None
        if item is None:
            item = {"id": id or uuid4().hex, "kind": kind, "at": time.time()}
            self.items.append(item)
            self._items[item["id"]] = item
            self._open.pop(fields.get("within"), None)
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
        while True:
            async with self._lock:
                if not self._leaving:
                    return await self._connect()
            await asyncio.sleep(0.02)  # Another agent takes its place in a moment.

    async def _connect(self) -> None:
        if self.workflow or (self._proc and self._proc.returncode is None):
            return
        await self._disconnect()
        if self.closed:
            raise WorkspaceError("This flow was closed")
        if self.executor is None:
            raise WorkspaceError(f"{self.harness} is not set up on this computer")
        if not Path(self.space).is_dir():
            raise WorkspaceError(f"{self.space} no longer exists")
        self.connecting = True
        self._refresh()
        try:
            async with asyncio.timeout(CONNECT_SECONDS):
                self._starting = asyncio.create_task(self._start())
                await self._starting
        except asyncio.CancelledError:
            await self._disconnect()
            if self._leaving and not asyncio.current_task().cancelling():
                raise WorkspaceError("The agent was changed or stopped") from None
            raise
        except TimeoutError:
            await self._disconnect()
            raise WorkspaceError(
                f"{self.harness} did not start within {CONNECT_SECONDS} seconds"
            ) from None
        except BaseException:
            await self._disconnect()
            raise
        finally:
            self._starting = None
            self.connecting = False
            self._refresh()

    async def launch(self) -> Any:
        """Start the agent's process, without a session, and return what it can do."""
        assert self.executor is not None
        cmd, *args = without_npx(self.executor.launch_cmd)
        # Agents write longer lines than asyncio reads unless told.
        spawn = (partial(acp.spawn_agent_process, transport_kwargs={"limit": 8 * 1024 * 1024})
                 if sys.platform == "win32" else _spawn_agent)
        self._received = self._handled = 0
        self._stderr.clear()
        self._conn, self._proc = await self._stack.enter_async_context(
            spawn(self, _resolve_cmd(cmd), *args, cwd=self.space,
                  env=self.executor._spawn_env(), observers=[self.observe])
        )
        drain = asyncio.create_task(_drain_agent_stderr(self._proc.stderr, self._stderr))
        self._stack.callback(drain.cancel)
        init = await self._conn.initialize(protocol_version=acp.PROTOCOL_VERSION,
                                           client_capabilities=CLIENT)
        self.sign_ins = list(init.auth_methods or [])
        return init.agent_capabilities

    async def _start(self) -> None:
        caps = await self.launch()
        self.images = bool(caps and caps.prompt_capabilities and caps.prompt_capabilities.image)
        opened = None
        if self.agent_session:
            opened = await self._continue(caps)
        if opened is None:
            opened = await self._conn.new_session(cwd=self.space,
                                                  mcp_servers=self._servers(caps))
            self.agent_session = opened.session_id
            self.told = None
        self._session = opened
        self._take_options(opened.config_options)
        self.offered(self, options=self.options, images=self.images)
        for option, value in list(self.picked.items()):
            try:
                await self._pick(option, value)
            except Exception as exc:  # noqa: BLE001 - a retired model must not block the chat
                logger.info("could not set %s to %s: %s", option, value, exc)
                self.picked.pop(option)
        await self._enter_level()
        self.ready(self)

    async def _continue(self, caps: Any) -> Any:
        """Reopen the agent's own session, or return ``None`` when it cannot."""
        sessions = getattr(caps, "session_capabilities", None)
        options: dict[str, Any] = {"cwd": self.space, "session_id": self.agent_session,
                                   "mcp_servers": self._servers(caps)}
        if self.replays:
            opened = await self._conn.load_session(**options)
            await self.await_pending_updates()
            return opened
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

    def _servers(self, caps: Any) -> list[Given]:
        """Return the tool servers to give the agent: the person's, and this one's.

        Those with a web address only go to an agent that can use them.
        """
        address = self.tools()
        mcp = getattr(caps, "mcp_capabilities", None)
        http = bool(getattr(mcp, "http", False))
        self.equipped = address is not None and http
        given = self.given(self.harness, http, bool(getattr(mcp, "sse", False)))
        if not self.equipped:
            return given
        return [*given, HttpMcpServer(type="http", name=FLOW_TOOLS, url=address, headers=[
            HttpHeader(name="Authorization", value=f"Bearer {self.key}")])]

    def on_connect(self, connection: Any) -> None:
        """Answer an agent's questions, which this version of the ACP package has no route for."""
        connection._conn._handler.add_route(
            Route("elicitation/create", self._question, "request"))
        connection._conn._handler.add_route(
            Route("elicitation/complete", None, "notification", optional=True))

    async def _disconnect(self) -> None:
        stack, self._stack = self._stack, AsyncExitStack()
        proc, self._proc, self._session = self._proc, None, None
        if proc and sys.platform != "win32":
            with suppress(Exception):
                proc.stdin.close()
            with suppress(TimeoutError):
                await asyncio.wait_for(proc.wait(), CLOSE_SECONDS)
            _signal_agent_group(proc, signal.SIGTERM)  # With the commands it left behind.
        await stack.aclose()

    async def _leave(self) -> None:
        """End the agent's process, without waiting for one that still starts."""
        self._leaving = True
        if self._starting is not None:
            self._starting.cancel()
        try:
            async with self._lock:
                await self._disconnect()
        finally:
            self._leaving = False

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
        if self._session is None:  # It shows at once. The agent hears of it when it runs.
            self.options = [{**o, "current": value} if o["id"] == option else o
                            for o in self.options]
            self._refresh()
        if self._signing is not None and not self._signing.done():
            self.picked[option] = value  # Nobody can say more before the person is signed in.
            return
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

    def has(self, message_id: str) -> bool:
        """Whether this message is here already, sent or waiting."""
        return message_id in self._items or any(m["id"] == message_id for m in self.queue)

    def send(self, message: dict[str, Any]) -> str:
        """Start a turn, or queue the message behind the current one.

        :returns: the message's id.
        """
        message = {"id": uuid4().hex, **message}
        if self.turn is None and not self.moving and not self._ending:
            self._begin(message)
        elif self.moving or self._stopping and not self.between:
            # Written after the person pressed stop, so it is not one of those that wait for them.
            self.queue.insert(len(self._fresh), message)
            self._fresh.add(message["id"])
            self._refresh()
        else:
            self.queue.append(message)
            self._refresh()
        return str(message["id"])

    def tell(self, message: dict[str, Any]) -> None:
        """Give the agent a report, such as one about its subflows, which no person wrote.

        Reports that come while it works wait together, as one message.

        :param message: its ``flows`` say, for each subflow or other source, what to tell in
            ``text``.
        """
        last = self.queue[-1] if self.queue else None
        if self.turn is None and not self.paused and not self.moving:
            self._begin({"id": uuid4().hex, **message})
            return
        if last and last.get("flows"):
            last["flows"] = [*last["flows"], *message["flows"]]
            last["text"] = "\n\n".join(f["text"] for f in last["flows"])
        else:
            self.queue.append({"id": uuid4().hex, **message})
        self._refresh()

    def untell(self, flow: str) -> None:
        """Take back a report that still waits: the agent just read it another way."""
        for message in [m for m in self.queue if m.get("flows")]:
            message["flows"] = [f for f in message["flows"] if f["id"] != flow]
            message["text"] = "\n\n".join(f["text"] for f in message["flows"])
            if not message["flows"]:
                self.queue.remove(message)
                self.paused = self.paused and bool(self.queue)

    def hold(self, message: dict[str, Any]) -> None:
        """Keep a first message until the person allows it."""
        self.queue.append({"id": uuid4().hex, **message})
        self.paused = self.held = True
        self.title = self.title or _title(message["text"], self.workflow)
        self._refresh()

    def _begin(self, message: dict[str, Any]) -> None:
        if self.closed:
            raise WorkspaceError("This flow was closed")
        self._stopping = self._heard = self.held = False
        self._resets = self.snoozed = None
        self.outcome, self.unseen = "idle", False
        self.last_used = time.monotonic()
        self.updated_at = time.time()
        if not self.title:
            self.title = _title(message["text"], self.workflow)
        more = {name: message[name] for name in ("about", "by", "makes") if message.get(name)}
        user = self._add("user", id=message["id"], text=message["text"], **more,
                         files=message.get("files", []), to=self.harness,
                         attached=message.get("attached", []),
                         inputs=message.get("inputs") or {},
                         **({"flows": [{n: v for n, v in f.items() if n != "text"}
                                       for f in message["flows"]]}
                            if message.get("flows") else {}),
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
                if (last := self.items[-1])["kind"] == "assistant" and (
                    len(last["text"]) <= ERROR_REPLY_MAX_CHARS
                    and is_usage_limit_reply(last["text"])
                ):  # Some agents only say it.
                    end["reason"] = "failed"
                    self._add("notice", text="The plan of this agent is used up for now.",
                              tone="error", resets=self._reset(last["text"]))
        except asyncio.CancelledError:
            pass  # The changes made so far are still listed below.
        except Exception as exc:  # noqa: BLE001 - shown in the chat
            end["reason"] = "failed"
            self._heard = self._heard and handoff is None
            await self.await_pending_updates()
            why = self._explain(exc)
            limited = not self.workflow and is_usage_limit(getattr(exc, "data", None), why)
            said = self.items[-1]
            self._add("notice", text=why, tone="error", **({"resets": self._reset(
                f"{why} {said['text'] if said['kind'] == 'assistant' else ''}")}
                if limited else {}), **self._ways_in(exc, why))
            if self._proc is not None and self._proc.returncode is not None:
                await self._disconnect()
        finally:
            self._open = {}
            self._answer_all(None)
            self._settle_tools({"failed": "failed", "cancelled": "stopped"}.get(
                end["reason"], "completed"))
        if end["before"] and (after := await self._snapshot(user["id"], "after")):
            end["after"] = after
            with suppress(WorkspaceError):
                end["files"] = await git.changed_between(Path(self.space), end["before"], after)

    def _reset(self, text: str) -> float | None:
        """Return when the agent's plan can be used again, when it said so."""
        resets = self._resets or parse_reset(text[-2000:], datetime.now().astimezone())
        return resets.timestamp() if resets else None

    async def _run_workflow(self, name: str, user: dict[str, Any],
                            message: dict[str, Any]) -> str:
        """Run a workflow and wait for it. A message with ``resume`` continues an earlier run.

        :returns: the turn's stop reason.
        """
        id = f"{user['id']}-run"
        again = message.get("resume")
        launch = asyncio.ensure_future(
            self.workflows.runs.resume(again) if again else
            self.workflows.launch(self.space, name, message, workflow_of(self.harness)[1])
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
        reading = asyncio.ensure_future(self.workflows.outcome(flow))
        try:
            ended = await asyncio.shield(reading)
        except asyncio.CancelledError:  # Such as a server that ends. The page has to know it.
            stopped, ended = True, await reading
        if ended["status"] == "running":  # It ended without saying so.
            ended["status"] = "crashed"
        if ended["status"] != "completed":
            ended["text"] = ended["text"] or why or (
                "" if ended["status"] == "stopped" else RUN_CUT_OFF)
        self._add("run", id=id, flow=flow, name=name, **ended)
        if stopped and not self._cut or ended["status"] == "stopped":
            return "cancelled"
        return "end_turn" if ended["status"] == "completed" else "failed"

    def _end(self, user: dict[str, Any], end: dict[str, Any], seconds: float) -> None:
        """Close the turn, whatever ended it, and send the next waiting message."""
        if self._cut and end["reason"] == "cancelled" and not self.workflow:
            end["reason"] = "failed"
            self._add("notice", text=CUT_OFF, tone="error")
        if end["files"] and (others := self.beside(self, time.time() - seconds)):
            end["beside"] = others
        self._add("turn_end", id=f"{user['id']}-end", seconds=round(seconds, 1), **end)
        self.waiting = False
        if self._heard:
            self.told = self.items[-1]["id"]
        self.turn = None
        self.updated_at = time.time()
        self.last_used = time.monotonic()
        self.outcome = "failed" if end["reason"] == "failed" else "idle"
        if self._session is not None:
            self.ready(self)
        # The end of a subflow is news for the agent that waits for it, not for the person.
        self.unseen = end["reason"] != "cancelled" and not (self.owes or self.trial)
        # After a stop or an error the person decides whether the rest still applies. A stop
        # may also come when the agent is done and only its changes are being listed.
        self.paused = bool(self.queue) and not self.between and (
            self.paused or self._stopping or self.closed
            or end["reason"] in ("failed", "cancelled")
        )
        if end["reason"] == "failed" and not self._stopping:
            self._fresh.clear()
        if self.between or self._ending:
            self._refresh()
        elif not self.go_on():
            self._refresh()
            self.rested(self)

    def go_on(self) -> bool:
        """Send the next message, unless it waits for the person.

        :returns: whether the agent works now.
        """
        if self.turn is None and self.queue and not self.closed and not self.moving and (
                not self.paused or self.queue[0]["id"] in self._fresh):
            message = self.queue.pop(0)
            self._fresh.discard(message["id"])
            self.paused = self.paused and bool(self.queue)
            self._begin(message)
        return self.turn is not None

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
        if handoff and not message.get("makes"):  # The record has all of it.
            blocks.append(TextContentBlock(type="text", text=handoff))
        blocks.append(TextContentBlock(type="text", text=message["text"]))
        for flow in message.get("about", []):
            blocks.append(TextContentBlock(type="text", text=self.others(self, flow["id"])))
        if message.get("makes"):
            blocks.append(TextContentBlock(type="text", text=self.record(self, message["id"])))
        if message.get("brief"):  # What a subflow's agent must know beside its task.
            blocks.append(TextContentBlock(type="text", text=message["brief"]))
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
        text = self.words(begin, ids.index(until))
        if not text:
            return None
        if len(text) > HANDOFF_TEXT:
            text = "[earlier messages left out]\n" + text[-HANDOFF_TEXT:]
        return (
            ("This happened in the conversation since your last turn. " if begin else
             "You are continuing a conversation that began in another session. This is what was "
             "said so far. ")
            + "The files may have changed since; read them before relying on it.\n\n"
            f"<conversation>\n{text}\n</conversation>\n\nThe user's next message:"
        )

    def words(self, begin: int = 0, end: int | None = None) -> str:
        """Return a part of the conversation as text, for an agent to read."""
        parts = []
        for item in self.items[begin:end]:
            if item.get("within"):  # The agent's own subagents: it told what they found.
                continue
            if item["kind"] == "user":
                parts.append(f"User: {item['text']}")
            elif item["kind"] == "assistant":
                parts.append(f"Assistant: {item['text']}")
            elif item["kind"] == "tool" and item.get("status") == "completed":
                parts.append(f"(Assistant used a tool: {item['title']})")
            elif item["kind"] == "shown":
                parts.append(f"(Assistant showed the user {item['attached'][0]['name']}: "
                             f"{item['text']})")
            elif item["kind"] == "workflow":
                parts.append(f"(Assistant saved the Atelier workflow {item['name']}.)")
            elif item["kind"] == "notice" and item.get("snapshot"):
                parts.append(f"(The user changed the files here. {item['text']})")
            elif item["kind"] == "notice" and item.get("moved"):
                parts.append(f"(The user moved this conversation to another folder. Work in "
                             f"{item['moved']} from here on, and leave the one before alone.)")
            elif item["kind"] == "flow":
                parts.append(f"(The subflow {item['flow'][:8]} “{item['title']}” "
                             f"({item['harness']}) worked on this. read_flow shows what it did.)")
            elif item["kind"] == "run" and not item.get("continued"):
                said = [item["text"], *(r["text"] for r in item.get("results", []))]
                parts.append(
                    f"(The Atelier workflow {item['name']} ran. It ended as {item['status']}. "
                    f"`atelier diagnose {item['flow']}` says more.)\n" + "\n\n".join(said).strip()
                )
        return "\n\n".join(parts)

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
        if self._signed_out(exc, text) and not self._ways_in(exc, text):
            text += f"\nSign in to {self.harness} in a terminal, then send your message again."
        return text

    def _signed_out(self, exc: Exception, text: str) -> bool:
        if self.workflow or is_usage_limit(getattr(exc, "data", None), text):
            return False  # Some agents tell of a used up plan with the same code.
        if _BUSY.search(text):
            return False  # Nor is this one, whatever its code says.
        return getattr(exc, "code", None) == AUTH_REQUIRED or bool(_SIGN_IN.search(text))

    def _ways_in(self, exc: Exception, text: str) -> dict[str, Any]:
        """Return the ways to sign in that the agent offers, when that is what it lacks."""
        # Those that take a key have no page or program to open.
        ways = [{"id": way.id, "name": way.name, "about": way.description or ""}
                for way in self.sign_ins if isinstance(way, AuthMethodAgent | AuthMethodTerminal)
                and not {"api-key", "gateway"} & {*(way.field_meta or {})}]
        return {"ways": ways} if ways and self._signed_out(exc, text) else {}

    def sign_in_command(self, way: str) -> list[str] | None:
        """Return the command that signs in a terminal, or ``None`` when the agent does it."""
        found = next((one for one in self.sign_ins if one.id == way), None)
        if found is None or self.executor is None:
            raise WorkspaceError(f"{self.harness} does not offer this any more. Send your "
                                 "message again to see how to sign in.")
        if not isinstance(found, AuthMethodTerminal):
            return None
        command, *args = self.executor.launch_cmd
        extra = ["env", *(f"{name}={value}" for name, value in found.env.items())] \
            if found.env else []
        return [*extra, _resolve_cmd(command), *args, *(found.args or [])]

    def sign_in(self, way: str) -> None:
        """Let the agent open its page to sign in, and say in the chat how that ended."""
        if self._signing is not None:
            self._signing.cancel()
        self._signing = asyncio.create_task(self._sign_in(way))

    async def _sign_in(self, way: str) -> None:
        try:
            async with self._lock, asyncio.timeout(SIGN_IN_SECONDS):
                await self._disconnect()
                try:
                    await self.launch()
                    await self._conn.authenticate(method_id=way)
                finally:  # The next message starts it again, signed in.
                    self._answer_all(None)
                    await self._disconnect()
        except TimeoutError:
            self._add("notice", tone="error", text="Nobody signed in, so it stopped waiting.")
        except Exception as exc:  # noqa: BLE001 - shown in the chat
            self._add("notice", text=self._explain(exc), tone="error",
                      ways=self._ways_in(exc, "auth").get("ways", []))
        else:
            self._add("notice", tone="info", text=f"You are signed in to {self.harness}.")

    async def stop(self) -> None:
        """Stop the current turn. Waiting messages stay in the queue."""
        if self._signing is not None:  # The turn may be waiting for it.
            self._signing.cancel()
        turn = self.turn
        if turn is None:
            return
        if self._stopping and self._session is None:
            # It is ending already. A second stop would cut short what it still has to clean up.
            await asyncio.wait({turn})
            return
        if not self._stopping:
            self._fresh.clear()  # What was written before this stop waits for the person.
            self.stops += 1
        self._stopping = True
        self._answer_all(None)
        self._refresh()
        if self._session is not None:
            with suppress(Exception):
                await asyncio.wait_for(self._conn.cancel(session_id=self.agent_session), 1)
            done, _ = await asyncio.wait({turn}, timeout=CANCEL_SECONDS)
            if done:
                return
        # It did not stop when asked, so its process cannot be trusted to be idle.
        self._ending = True
        try:
            turn.cancel()
            await asyncio.wait({turn})
            async with self._lock:
                await self._disconnect()
        finally:
            self._ending = False
        if not self.between and not self.go_on():
            self.rested(self)

    async def send_now(self, message_id: str) -> None:
        """Stop the current turn and send this waiting message next."""
        message = self._waiting(message_id)
        self.queue.remove(message)
        self.queue.insert(0, message)
        self._fresh.clear()
        self.between = True
        try:
            await self.stop()
        finally:
            self.between = False
        self.resume_queue()

    def resume_queue(self, digest: str = "") -> None:
        """Send the messages that were held back after a stop, an error or a restart.

        :param digest: the workflow that was held, as the person read it.
        """
        if self.held and self.queue and digest:
            self.queue[0]["digest"] = digest
        self.paused = False
        if not self.moving:
            self.go_on()

    def unqueue(self, message_id: str) -> dict[str, Any]:
        """Take a waiting message back out of the queue."""
        message = self._waiting(message_id)
        self.queue.remove(message)
        self._fresh.discard(message_id)
        self.paused = self.paused and bool(self.queue)
        if self.held:
            self.held = False
            self._add("notice", text="The person did not allow this workflow.", tone="info")
            self.rested(self)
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
                raise WorkspaceError("This message is no longer in the flow")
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
            self.emit(self, {"type": "items", **self.part(), "detail": self.detail()})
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
                raise WorkspaceError("This message is no longer in the flow")
            end = ids.index(until) + 1
        else:
            end = len(ids)
        if self.turn is not None:  # What is still being written stays here.
            end = min(end, max(i for i, item in enumerate(self.items) if item["kind"] == "user"))
        if not end:
            raise WorkspaceError("There is nothing to copy yet")
        return {
            "id": uuid4().hex, "space": self.space, "harness": self.harness, "level": self.level,
            "title": _title(f"{self.title or 'New flow'} (copy)"), "named": True,
            "picked": dict(self.picked), "items": copy.deepcopy(self.items[:end]),
            "tree": self.tree,
        }

    async def switch(self, harness: str, executor: AcpHarnessExecutor | None) -> None:
        """Continue the conversation with another agent, or with a workflow."""
        if self.turn is not None:
            raise WorkspaceError("Stop the agent before changing it")
        if self._signing is not None:
            self._signing.cancel()
        await self._leave()
        if self.agent_session:
            # Its session stays, so a workflow can take one turn in the middle.
            self.parked = {"harness": self.harness, "agent_session": self.agent_session,
                           "told": self.told, "picked": self.picked, "usage": self.usage}
        self.harness, self.executor = harness, executor
        back = self.parked if self.parked and self.parked["harness"] == harness else {}
        self.agent_session, self.told = back.get("agent_session"), back.get("told")
        self.picked, self.usage = back.get("picked", {}), back.get("usage")
        self.options, self.commands, self.note, self.images = [], [], None, False
        self.expect(self)
        self._refresh()

    async def move(self, space: str, name: str) -> None:
        """Go on in another folder. The agent hears of it with the next message."""
        if self._signing is not None:
            self._signing.cancel()
        self.space, self.tree = space, None
        self._add("notice", tone="info", text=f"This flow goes on in {name}.", moved=space)
        await self._leave()
        self._refresh()

    def hush(self) -> None:
        """Let all that waits here wait for the person, also what they wrote after a stop."""
        self._fresh.clear()
        self.paused = bool(self.queue)

    async def halt(self) -> None:
        """Stop the turn and the agent's process. The next message starts it again."""
        await self.stop()
        await self._leave()

    async def close(self) -> None:
        """Stop for good: nothing starts the agent again."""
        self._cut = self.turn is not None and not self._stopping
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
            elif item["kind"] == "form" and item["answer"] is None:
                self._add("form", id=item["id"], answer=[])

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
            self._text(kind, getattr(update.content, "text", None) or "", update.message_id,
                       _within(update))
        elif isinstance(update, UserMessageChunk):
            if self.replays:
                self._text("user", self._was_said(getattr(update.content, "text", None) or ""),
                           update.message_id)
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
            self.offered(self, commands=self.commands)
            self._refresh()
        elif isinstance(update, ConfigOptionUpdate):
            self._take_options(update.config_options)
            self._refresh()
        elif isinstance(update, CurrentModeUpdate):
            self._mode_changed(update.current_mode_id)
        elif isinstance(update, UsageUpdate):
            plan = {limit["name"]: limit for limit in (self.usage or {}).get("plan", [])}
            info = (update.field_meta or {}).get(CLAUDE_RATE_LIMIT_META)
            if isinstance(info, dict) and info.get("rateLimitType") in PLAN_LIMITS:
                self._resets = claude_reset(update.field_meta)
                name = PLAN_LIMITS[info["rateLimitType"]]
                plan[name] = {"name": name, "used": info.get("utilization"),
                              "resets": info.get("resetsAt"), "status": info.get("status")}
            self.usage = {"used": update.used, "size": update.size,
                          "cost": update.cost.amount if update.cost else None,
                          "plan": list(plan.values())}
            self._refresh()
        elif isinstance(update, SessionInfoUpdate) and update.title and not self.named:
            self.title = _title(update.title)
            self._refresh()

    def _text(self, kind: str, text: str, message_id: str | None,
              within: str | None = None) -> None:
        """Add to the message being written, or start the next one."""
        if not text:
            return
        opened = self._open.get(within)
        if opened and opened[:2] == (kind, message_id):
            opened[2]["text"] += text
            self.emit(self, {"type": "append", "item": opened[2]["id"], "text": text})
            return
        if not text.strip():
            return
        item = self._add(kind, text=text, **({"within": within} if within else {}), **(
            {"files": [], "images": [], "attached": [], "inputs": {}, "to": self.harness}
            if kind == "user" else {}))
        self._open[within] = (kind, message_id, item)

    def _was_said(self, text: str) -> str:
        """Return a person's old message the way they wrote it, without what the agent added."""
        if text.startswith("[Request interrupted by user"):
            return ""

        def name(link: re.Match[str]) -> str:
            path = unquote(link[1])
            if sys.platform == "win32":  # There is a slash before the drive.
                path = path.lstrip("/")
            path = self._short(path)
            return "@" + (Path(path).name if Path(path).is_absolute() else path)

        # A link is a part of its own, with no space before it.
        return (" " if _FILE_LINK.match(text) else "") + _FILE_LINK.sub(name, text)

    def _tool(self, update: Any) -> None:
        item_id = f"tool-{update.tool_call_id}"
        fields: dict[str, Any] = {}
        if update.title:
            fields["title"] = update.title
        if update.kind:
            fields["tool"] = update.kind
        if update.status:
            # An agent has no other word for what the person ended.
            fields["status"] = "stopped" if (
                self._stopping and update.status == "failed") else update.status
        if update.locations:
            fields["paths"] = [
                {"path": self._short(place.path), "line": place.line} for place in update.locations
            ]
        if update.content is not None:
            patches, texts, pictures = [], [], []
            for block in update.content:
                if isinstance(block, FileEditToolCallContent):
                    patches.append(edit_patch(self._short(block.path), block.old_text,
                                              block.new_text))
                elif text := getattr(getattr(block, "content", None), "text", None):
                    texts.append(text)
                elif picture := self._picture(getattr(block, "content", None)):
                    pictures.append(picture)
            if pictures:
                fields["pictures"] = pictures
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
            if within := _within(update):
                fields["within"] = within
        if name := _flow_tool(update):
            fields |= {"title": _FLOW_TOOL_TITLES.get(name, name), "tool": "flow", "name": name}
        elif item and item["tool"] == "flow" and not _tool_name(update):
            fields.pop("title", None)
            fields.pop("tool", None)
        # Codex and Claude send a command's output beside the call, as it is printed.
        for name in ("terminal_output_delta", "terminal_output"):
            data = meta.get(name)
            if isinstance(data, dict) and isinstance(data.get("data"), str):
                printed = _ESCAPES.sub("", data["data"])
                fields["text"] = _tail(fields.get("text", (item or {}).get("text", "")) + printed)
        self._add("tool", id=item_id, **fields)
        if item is None:
            self.changed(self)  # The list says what each flow is doing.

    def _picture(self, block: Any) -> dict[str, str] | None:
        """Keep the picture a step came with, such as a screenshot."""
        if self.keep is None or not isinstance(block, ImageContentBlock):
            return None
        if block.mime_type not in PICTURES.values() or len(block.data) > PICTURE_TEXT:
            return None
        with suppress(ValueError, OSError):
            return self.keep(block.mime_type, base64.b64decode(block.data, validate=True))
        return None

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
        self._tool(tool_call)
        tool = self._items[f"tool-{tool_call.tool_call_id}"]
        kind = "flow" if tool["tool"] == "flow" else tool_call.kind or tool["tool"]
        if tool.get("name") == "save_workflow" and not self.makes:
            kind = "edit"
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
        ask = self._add("ask", call=tool["id"], title=tool["title"], tool_kind=kind, answer=None,
                        options=[{"id": o.option_id, "name": o.name, "kind": o.kind}
                                 for o in options],
                        **({"within": tool["within"]} if "within" in tool else {}))
        answer = await self._answered(ask["id"])
        chosen = next((o for o in options if o.option_id == answer), None)
        self._add("ask", id=ask["id"], answer=chosen.name if chosen else "Cancelled",
                  allowed=bool(chosen and chosen.kind.startswith("allow")))
        self._refresh()
        if chosen is None:
            return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))
        return _chose(chosen.option_id)

    async def _answered(self, id: str) -> Any:
        """Wait for the person's answer; ``None`` when the turn ends without one."""
        self.asked[id] = asyncio.get_running_loop().create_future()
        self._refresh()
        try:
            return await self.asked[id]
        finally:
            self.asked.pop(id, None)

    async def _question(self, params: dict[str, Any]) -> dict[str, Any]:
        """Show the agent's questions as a form, and return what the person wrote."""
        fields = form_fields(params.get("requestedSchema") or {})
        url = str(params.get("url") or "") if params.get("mode") == "url" else ""
        if not (url.startswith(("https://", "http://")) or (
                params.get("mode", "form") == "form" and fields)):
            return {"action": "decline"}
        form = self._add("form", text=str(params.get("message") or ""), fields=fields, answer=None,
                         **({"url": url} if url else {}))
        answer = await self._answered(form["id"])
        secret = {f["id"] for f in fields if f["secret"]}
        self._add("form", id=form["id"], answer=[
            (id, "(not kept)" if id in secret else value) for id, value in (answer or {}).items()])
        self._refresh()
        if answer is None:
            return {"action": "cancel"}
        if url:
            return {"action": "accept" if answer else "decline"}
        return {"action": "accept", "content": answer} if answer else {"action": "decline"}

    def fill(self, form_id: str, answer: dict[str, Any]) -> None:
        """Give the person's answers to the agent's questions. An empty answer skips them."""
        future, form = self.asked.get(form_id), self._items.get(form_id)
        if future is None or future.done() or form is None or form["kind"] != "form":
            raise WorkspaceError("These questions were already answered")
        future.set_result({"opened": True} if form.get("url") and answer
                          else checked_answer(form["fields"], answer))

    def _decide(self, kind: str | None) -> bool | None:
        """Return the level's own answer to a request, or ``None`` to ask the person."""
        # Its own subflows can do no more than this flow may.
        if kind == "flow":
            return True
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
        if future is None or future.done() or item is None or item["kind"] != "ask":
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

    async def _question(self, params: dict[str, Any]) -> dict[str, Any]:
        return {"action": "decline"}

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


def _within(update: Any) -> str | None:
    """Return the call of the agent's own subagent that this update belongs to."""
    meta = (update.field_meta or {}).get("claudeCode")
    parent = meta.get("parentToolUseId") if isinstance(meta, dict) else None
    return f"tool-{parent}" if isinstance(parent, str) else None


def _tool_name(update: Any) -> str | None:
    """Return the name Claude gives a tool, which nothing the agent writes can change."""
    meta = (update.field_meta or {}).get("claudeCode")
    name = meta.get("toolName") if isinstance(meta, dict) else None
    return name if isinstance(name, str) else None


def _flow_tool(update: Any) -> str | None:
    """Return the name of the flow tool a call uses, or ``None`` for any other call."""
    raw = update.raw_input
    if name := _tool_name(update):
        # What the tool was given says nothing: the agent wrote that.
        found = name.removeprefix(f"mcp__{FLOW_TOOLS}__")
        return found if found != name else None
    if isinstance(raw, dict) and raw.get("server") == FLOW_TOOLS:  # Codex.
        return str(raw.get("tool"))
    return None


def form_fields(schema: dict[str, Any]) -> list[dict[str, Any]]:
    """Return an agent's questions as fields the page can draw.

    A text field that only adds words to a choice names that choice in ``of``.
    """
    fields: list[dict[str, Any]] = []
    for id, spec in (schema.get("properties") or {}).items():
        kind, own = spec.get("type"), (spec.get("_meta") or {}).get("codex") or {}
        choices = spec.get("oneOf") or [{"const": v} for v in spec.get("enum") or []]
        if kind == "array":
            items = spec.get("items") or {}
            choices = items.get("anyOf") or [{"const": v} for v in items.get("enum") or []]
        text, label = spec.get("description"), spec.get("title")
        if own:  # Codex puts the question in the title.
            text, label = label, text
        of = own.get("questionId") if own.get("role") == "user_note" else (
            id.removesuffix("_custom") if id.endswith("_custom") else None)
        fields.append({
            "id": id, "text": text, "label": label, "default": spec.get("default"),
            "type": "choices" if kind == "array" else "choice" if choices else kind or "string",
            "of": of if any(f["id"] == of for f in fields) else None,
            "secret": bool(own.get("isSecret")), "required": id in (schema.get("required") or []),
            "options": [{
                "value": c.get("const"), "name": c.get("title") or str(c.get("const")),
                "about": c.get("description"),
                "preview": next((m.get("preview") for m in (c.get("_meta") or {}).values()
                                 if isinstance(m, dict)), None),
            } for c in choices],
        })
    return fields


def checked_answer(fields: list[dict[str, Any]], answer: dict[str, Any]) -> dict[str, Any]:
    """Return a person's answers as the agent's form wants them, without the empty ones."""
    found: dict[str, Any] = {}
    for field in fields:
        value, offered = answer.get(field["id"]), [o["value"] for o in field["options"]]
        if value in (None, "", []):
            continue
        given = value if isinstance(value, list) else [value]
        if offered and any(v not in offered for v in given):
            raise WorkspaceError("Choose one of the offered answers")
        if field["type"] in ("number", "integer"):
            try:
                value = float(value) if field["type"] == "number" else int(value)
            except (TypeError, ValueError):
                raise WorkspaceError(f"{field['label'] or field['id']} must be a number") from None
        found[field["id"]] = given if field["type"] == "choices" else value
    return found


def _chose(option_id: str) -> RequestPermissionResponse:
    return RequestPermissionResponse(
        outcome=AllowedOutcome(outcome="selected", option_id=option_id)
    )


def _title(text: str, workflow: str | None = None) -> str:
    line = next((line.strip() for line in text.splitlines() if line.strip()), None)
    if workflow:
        line = f"{workflow}: {line}" if line else workflow
    line = line or "New flow"
    return line if len(line) <= 60 else line[:59].rstrip() + "…"


def light(item: dict[str, Any]) -> dict[str, Any]:
    """Copy an item without what a page shows only when asked to: long output and pictures."""
    if item["kind"] == "user" and item.get("images"):
        return {**item, "held": True,
                "images": [{"mime": image["mime"], "data": ""} for image in item["images"]]}
    if item["kind"] == "tool" and item["status"] in ("completed", "failed", "stopped"):
        patch = item.get("patch") or ""
        if len(patch) + len(item.get("text") or "") > HELD_TEXT:
            lines = [line for line in patch.splitlines() if not line.startswith(("+++", "---"))]
            return {**{k: v for k, v in item.items() if k not in ("text", "patch")}, "held": True,
                    "added": sum(line.startswith("+") for line in lines),
                    "removed": sum(line.startswith("-") for line in lines)}
    return dict(item)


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
