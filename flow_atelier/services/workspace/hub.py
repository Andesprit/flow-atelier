"""Every open chat and terminal, saved on disk and pushed to the pages that watch."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from contextlib import ExitStack, suppress
from pathlib import Path
from typing import Any
from uuid import uuid4

from flow_atelier.core.atelier import Atelier
from flow_atelier.services.executor.harness import AcpHarnessExecutor
from flow_atelier.services.executor.login_files import replace_private
from flow_atelier.services.store.events import file_lock
from flow_atelier.services.workspace import git
from flow_atelier.services.workspace.agents import AgentSession
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.spaces import Spaces
from flow_atelier.services.workspace.terminals import Terminal

logger = logging.getLogger(__name__)

SAVE_SECONDS = 3
FLUSH_SECONDS = 0.04
# An agent nobody talked to for this long is stopped; its next message starts it again.
REST_SECONDS = 20 * 60
# The names people know, before the rest of the registry.
FAVOURITES = ("claude-code", "codex", "gemini", "opencode", "copilot", "cursor")


class Page:
    """One connected page: which sessions it shows and what it is still owed."""

    def __init__(self) -> None:
        self.watching: set[str] = set()
        self.waiting: list[dict[str, Any]] = []
        self.ready = asyncio.Event()

    def push(self, message: dict[str, Any]) -> None:
        """Queue a message, joining text that follows text of the same item."""
        last = self.waiting[-1] if self.waiting else None
        if (
            last and message["type"] == "append" == last["type"]
            and (last["session"], last["item"]) == (message["session"], message["item"])
        ):
            self.waiting[-1] = {**last, "text": last["text"] + message["text"]}
        elif (
            last and message["type"] == "item" == last["type"]
            and last["item"]["id"] == message["item"]["id"]
        ):
            self.waiting[-1] = message
        else:
            self.waiting.append(message)
        self.ready.set()

    async def take(self) -> list[dict[str, Any]]:
        """Return what is queued, a short moment after the first message."""
        await self.ready.wait()
        await asyncio.sleep(FLUSH_SECONDS)
        self.ready.clear()
        taken, self.waiting = self.waiting, []
        return taken


class Workspace:
    """The chats and terminals of one server.

    :param atelier: supplies the installed agents and the user's folder.
    """

    def __init__(self, atelier: Atelier) -> None:
        self.atelier = atelier
        global_dir = atelier.settings.global_atelier_dir.resolve()
        self.spaces = Spaces(global_dir, atelier.settings.atelier_dir.resolve().parent)
        self.folder = global_dir / "chats"
        self.agents: dict[str, AgentSession] = {}
        self.terminals: dict[str, Terminal] = {}
        self.pages: set[Page] = set()
        self._dirty: set[str] = set()
        self._tasks: set[asyncio.Task[Any]] = set()
        self._lock = ExitStack()
        self.open = False

    def start(self) -> None:
        """Load saved chats and begin saving changes, unless already done.

        Chats belong to the computer, not to one server. Two servers saving the
        same chat would undo each other, so the first one keeps them.

        :raises WorkspaceError: when another server has the workspace open.
        """
        if self.open:
            return
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        with ExitStack() as lock:
            if not lock.enter_context(file_lock(self.folder / "open.lock", wait=False)):
                raise WorkspaceError(
                    "The workspace is already open in another Atelier server on this computer. "
                    "Use that one, or stop it and reload this page."
                )
            self._lock = lock.pop_all()
        self.open = True
        self._load()
        self._spawn(self._keep())

    def _spawn(self, work: Any) -> asyncio.Task[Any]:
        task = asyncio.create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    def _load(self) -> None:
        for path in self.folder.glob("*.json"):
            try:
                saved = json.loads(path.read_text(encoding="utf-8"))
                session = AgentSession(
                    saved, self._executor(saved["harness"]), self._emit, self._changed
                )
            except (OSError, ValueError, KeyError, TypeError) as exc:
                logger.warning("could not read the saved chat %s: %s", path, exc)
                continue
            self.agents[session.id] = session

    async def _keep(self) -> None:
        """Save changed chats every few seconds and stop agents nobody uses."""
        while True:
            await asyncio.sleep(SAVE_SECONDS)
            self.save()
            watched = {id for page in self.pages for id in page.watching}
            for session in list(self.agents.values()):
                if time.monotonic() - session.last_used < REST_SECONDS:
                    continue
                with suppress(Exception):
                    if session.items or session.id in watched:
                        await session.rest()
                    else:  # Opened and never used.
                        await self.delete_chat(session.id)

    def save(self) -> None:
        """Write every chat that changed since the last save."""
        dirty, self._dirty = self._dirty, set()
        for session in (self.agents[id] for id in dirty if id in self.agents):
            if not session.items:
                continue
            try:
                replace_private(self.folder / f"{session.id}.json",
                                json.dumps(session.dump()).encode())
            except (OSError, ValueError, TypeError) as exc:  # Such as a full disk.
                logger.warning("could not save the chat %s: %s", session.id, exc)
                self._dirty.add(session.id)

    async def stop(self) -> None:
        """Stop every agent and terminal, keeping the chats for the next start."""
        if not self.open:
            return
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(
            *(s.close() for s in self.agents.values()),
            *(t.close() for t in self.terminals.values()),
            return_exceptions=True,
        )
        self.save()
        self._lock.close()
        self.open = False

    # --- Pages ----------------------------------------------------------------

    def _emit(self, session: AgentSession, message: dict[str, Any]) -> None:
        self._dirty.add(session.id)
        for page in self.pages:
            if session.id in page.watching:
                page.push({**message, "session": session.id})

    def _changed(self, session: AgentSession | Terminal) -> None:
        if isinstance(session, AgentSession):
            self._dirty.add(session.id)
        for page in self.pages:
            page.push({"type": "session", "session": session.view()})

    def _gone(self, session_id: str) -> None:
        for page in self.pages:
            page.watching.discard(session_id)
            page.push({"type": "gone", "session": session_id})

    def sessions(self) -> list[dict[str, Any]]:
        """Describe every chat and terminal."""
        return [s.view() for s in (*self.agents.values(), *self.terminals.values())]

    @property
    def busy(self) -> bool:
        """Whether an agent is in a turn or a terminal runs a program."""
        return any(s["state"] in ("working", "blocked") or s.get("program")
                   for s in self.sessions())

    def watch(self, page: Page, session_id: str) -> None:
        """Send a page one chat's whole transcript, then each change to it."""
        session = self.agents.get(session_id)
        if session is None:
            page.push({"type": "gone", "session": session_id})
            return
        page.watching.add(session_id)
        # A copy: the live items keep changing while this one waits to be sent.
        page.push({"type": "items", "session": session_id,
                   "items": [dict(item) for item in session.items],
                   "detail": session.detail()})

    # --- Chats ------------------------------------------------------------------

    def _executor(self, harness: str) -> AcpHarnessExecutor | None:
        executor = self.atelier.executors.get(f"harness:{harness}")
        return executor if isinstance(executor, AcpHarnessExecutor) else None

    def harnesses(self) -> list[dict[str, Any]]:
        """List the agents that can be started here, well-known names first."""
        seen: dict[tuple[str, ...], str] = {}
        names = [n.removeprefix("harness:") for n in self.atelier.executors
                 if n.startswith("harness:")]
        order = [n for n in FAVOURITES if n in names]
        order += sorted(n for n in self.atelier.settings.harnesses if n not in order)
        order += sorted(n for n in names if n not in order)
        found = []
        for name in order:
            executor = self._executor(name)
            if executor is None:
                continue
            command = tuple(executor.launch_cmd)
            if command in seen:  # A second name for the same agent.
                continue
            seen[command] = name
            found.append({"id": name, "available": executor.is_available()[0],
                          "favourite": name in FAVOURITES
                          or name in self.atelier.settings.harnesses})
        return found

    async def new_chat(self, space: str, harness: str, level: str,
                       picked: dict[str, str] | None = None) -> AgentSession:
        """Open a chat and start its agent, so its models are ready to choose from."""
        root = await self.spaces.resolve(space)
        executor = self._executor(harness)
        if executor is None:
            raise WorkspaceError(f"{harness} is not an agent Atelier knows")
        available, why = executor.is_available()
        if not available:
            raise WorkspaceError(f"{harness} cannot start: {why}")
        session = AgentSession(
            {"id": uuid4().hex, "space": str(root), "harness": harness, "level": level,
             "picked": picked or {}},
            executor, self._emit, self._changed,
        )
        self.agents[session.id] = session
        self._changed(session)
        self._spawn(self._warm(session))
        return session

    async def _warm(self, session: AgentSession) -> None:
        with suppress(Exception):  # The first message reports the reason.
            await session.connect()

    def chat(self, session_id: str) -> AgentSession:
        """Return an open chat."""
        try:
            return self.agents[session_id]
        except KeyError:
            raise LookupError("This chat no longer exists") from None

    async def delete_chat(self, session_id: str) -> None:
        """Delete a chat, its saved file and its snapshots."""
        session = self.chat(session_id)
        await session.close()
        self.agents.pop(session_id, None)
        self._dirty.discard(session_id)
        (self.folder / f"{session_id}.json").unlink(missing_ok=True)
        root = Path(session.space)
        if (root / ".git").exists():
            with suppress(WorkspaceError):
                await git.drop_snapshots(root, session.refs)
        self._gone(session_id)

    # --- Terminals ----------------------------------------------------------------

    async def new_terminal(self, space: str, command: str | None = None,
                           folder: str = "") -> Terminal:
        """Open a terminal in a space."""
        root = await self.spaces.resolve(space)
        cwd = await self.spaces.file(space, folder) if folder else root
        terminal = Terminal(str(root), command, self._changed)
        terminal.start(cwd)
        self.terminals[terminal.id] = terminal
        self._changed(terminal)
        return terminal

    def terminal(self, terminal_id: str) -> Terminal:
        """Return an open terminal."""
        try:
            return self.terminals[terminal_id]
        except KeyError:
            raise LookupError("This terminal no longer exists") from None

    async def close_terminal(self, terminal_id: str) -> None:
        """End a terminal and everything running in it."""
        terminal = self.terminal(terminal_id)
        await terminal.close()
        self.terminals.pop(terminal_id, None)
        self._gone(terminal_id)

    async def remove_worktree(self, project: str, path: str, force: bool) -> None:
        """Close what runs in a worktree and delete its folder; its branch stays."""
        root = await self.spaces.repo(project)
        tree = await self.spaces.resolve(path)
        if tree == root:
            raise WorkspaceError("This is the main folder, not a worktree")
        if not force and (await git.changes(tree))["files"]:
            raise WorkspaceError("This worktree has changes that are not committed")
        for session in [s for s in self.agents.values() if s.space == str(tree)]:
            await session.halt()
        for terminal in [t for t in self.terminals.values() if t.space == str(tree)]:
            await self.close_terminal(terminal.id)
        await git.remove_worktree(root, tree, force)
        await self.spaces.view()


_BRANCH = re.compile(r"[^a-z0-9]+")


def branch_name(text: str) -> str:
    """Suggest a branch name for a task in the person's words."""
    words = _BRANCH.sub("-", text.lower()).strip("-").split("-")
    return "atelier/" + ("-".join(words[:6]) or "work")
