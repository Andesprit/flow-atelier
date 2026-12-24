"""Every open chat and terminal, saved on disk and pushed to the pages that watch."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import shlex
import shutil
import subprocess
import sys
import time
from collections.abc import AsyncIterator
from contextlib import ExitStack, suppress
from pathlib import Path
from typing import Any
from uuid import uuid4

from flow_atelier.core.atelier import Atelier
from flow_atelier.services.api.server_runs import ServerRuns
from flow_atelier.services.executor.harness import AcpHarnessExecutor
from flow_atelier.services.executor.login_files import replace_private
from flow_atelier.services.store.events import file_lock
from flow_atelier.services.workspace import git
from flow_atelier.services.workspace.agents import WORKFLOW, AgentSession, Errand, workflow_of
from flow_atelier.services.workspace.authoring import Authoring
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.later import Later
from flow_atelier.services.workspace.notices import Notices
from flow_atelier.services.workspace.offers import Offers
from flow_atelier.services.workspace.past import Past
from flow_atelier.services.workspace.person import Person
from flow_atelier.services.workspace.quota import Quotas
from flow_atelier.services.workspace.requests import Requests
from flow_atelier.services.workspace.shown import PICTURES, Previews, file_name
from flow_atelier.services.workspace.spaces import Spaces
from flow_atelier.services.workspace.subflows import Subflows, head
from flow_atelier.services.workspace.terminals import Terminal
from flow_atelier.services.workspace.tools import ToolServers
from flow_atelier.services.workspace.workflows import RUN, RunSessions, Workflows

logger = logging.getLogger(__name__)

SAVE_SECONDS = 3
FLUSH_SECONDS = 0.04
# An agent nobody talked to for this long is stopped; its next message starts it again.
REST_SECONDS = 20 * 60
CHATS_FOUND = 20
# How much of a change the agent reads to write its commit message.
DIFF_TEXT = 60_000
COMMIT_PROMPT = """\
Write the message for one git commit. Everything you need is below: use no tools and change \
nothing.

Answer with the message only, with no quotes and no comments around it. The first line says what \
the commit does, in at most 72 characters. Add an empty line and a short body only when the diff \
does not show why the change was made or what a reader must know. Follow the style and language \
of the recent messages.

Recent messages:
{recent}

Files in this commit:
{files}

The diff:
{diff}"""
FILE_BYTES = 50_000_000
# A file that was attached but never sent, or whose message is gone, is kept this long.
UNUSED_SECONDS = 7 * 86_400
# The names people know, before the rest of the registry.
FAVOURITES = ("claude-code", "codex", "gemini", "opencode", "copilot", "cursor")
# Their own programs, and the folders these keep in the person's home.
PROGRAMS = {"claude-code": ("claude", ".claude"), "codex": ("codex", ".codex"),
            "gemini": ("gemini", ".gemini"), "cursor": ("cursor-agent", None)}
# These fetch an agent when it is first used, so they say nothing about who has it.
FETCHERS = {"npx", "uvx", "bunx", "pnpm"}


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


def _serves(session: AgentSession) -> bool:
    """Whether a site that the agent started still runs. It would end with the agent."""
    from flow_atelier.services.api.sites import running

    if session._proc is None or sys.platform == "win32":
        return False
    for site in running([session.space]):
        with suppress(OSError):
            if os.getpgid(site["pid"]) == session._proc.pid:
                return True
    return False


class Workspace:
    """The chats, terminals and workflow runs of one server.

    :param atelier: supplies the installed agents and the user's folder.
    :param runs: the runs this server owns.
    """

    def __init__(self, atelier: Atelier, runs: ServerRuns) -> None:
        self.atelier = atelier
        global_dir = atelier.settings.global_atelier_dir.resolve()
        self.spaces = Spaces(global_dir, atelier.settings.atelier_dir.resolve().parent)
        self.folder = global_dir / "chats"
        self.attached = self.folder / "files"
        self.agents: dict[str, AgentSession] = {}
        self.terminals: dict[str, Terminal] = {}
        self.pages: set[Page] = set()
        self.workflows = Workflows(runs)
        self.runs = RunSessions(self, self.workflows)
        self.subflows = Subflows(self)
        self.notices = Notices(self)
        self.later = Later(self)
        self.person = Person(self)
        self.authoring = Authoring(self)
        self.requests = Requests(self)
        self.past = Past(self)
        self.tools = ToolServers(global_dir)
        self.previews = Previews()
        self.quotas = Quotas(self)
        # Where this server answers on this computer, once it does. Agents get tools from it.
        self.address: str | None = None
        self.offers = Offers(global_dir / "offers.json")
        self.closing = False
        runs.inputs.changed = self._asked
        self._dirty: set[str] = set()
        self._tasks: set[asyncio.Task[Any]] = set()
        self._backs = asyncio.Lock()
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
        self._announce()
        self.later.load()
        self.offers.load()
        self._load()
        self.runs.load()
        for work in (self._keep(), self.runs.keep_list(), self.runs.follow(),
                     self.requests.follow()):
            self._spawn(work)

    def serves(self, address: str) -> None:
        """Say where this server answers, unless another one has the workspace."""
        self.address = address
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        with file_lock(self.folder / "open.lock", wait=False) as free:
            if free or self.open:
                self._announce()

    def _announce(self) -> None:
        if self.address:  # For `atelier flow`.
            replace_private(self.folder / "address", self.address.encode())

    def _spawn(self, work: Any) -> asyncio.Task[Any]:
        task = asyncio.create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    def _load(self) -> None:
        for path in self.folder.glob("*.json"):
            if path == self.runs.path:
                continue
            try:
                saved = json.loads(path.read_text(encoding="utf-8"))
                session = self._session(saved, self._executor(saved["harness"]))
            except (OSError, ValueError, KeyError, TypeError) as exc:
                logger.warning("could not read the saved chat %s: %s", path, exc)
                continue
            self.agents[session.id] = session
            self.runs.claimed.update(session.runs)
        self.subflows.catch_up()
        used = self.attached_ids()
        for path in self.attached.glob("*"):
            with suppress(OSError):
                if path.name not in used and time.time() - path.stat().st_mtime > UNUSED_SECONDS:
                    shutil.rmtree(path)

    def attached_ids(self) -> set[str]:
        """The attached files that a flow or a planned message still has."""
        return self.later.attached.union(*(s.attached for s in self.agents.values()))

    async def _keep(self) -> None:
        """Every few seconds, save changed chats, send planned messages and stop idle agents."""
        tidy, sending = 0.0, None
        while True:
            await asyncio.sleep(SAVE_SECONDS)
            self.save()
            if sending is None or sending.done():  # Making a worktree can take minutes.
                sending = self._spawn(self.later.due())
            for session in self.agents.values():
                if session.snoozed and session.snoozed <= time.time():
                    self.wake(session)
            if time.monotonic() > tidy:
                tidy = time.monotonic() + 3600
                self.tidy()
                self.person.tidy()
            watched = {id for page in self.pages for id in page.watching}
            for session in list(self.agents.values()):
                if time.monotonic() - session.last_used < REST_SECONDS:
                    continue
                with suppress(Exception):
                    if await asyncio.to_thread(_serves, session):
                        session.last_used = time.monotonic()
                    elif session.used or session.id in watched:
                        await session.rest()
                    else:  # Opened and never used.
                        await self.delete_chat(session.id)

    def save(self) -> None:
        """Write every chat that changed since the last save."""
        self.offers.save()
        dirty, self._dirty = self._dirty, set()
        for session in (self.agents[id] for id in dirty if id in self.agents):
            if not session.used:
                continue
            try:
                replace_private(self.folder / f"{session.id}.json",
                                json.dumps(session.dump()).encode())
            except (OSError, ValueError, TypeError) as exc:  # Such as a full disk.
                logger.warning("could not save the chat %s: %s", session.id, exc)
                self._dirty.add(session.id)

    async def stop(self) -> None:
        """Stop every agent and terminal, keeping the chats for the next start."""
        with suppress(OSError):
            if self.address and (self.folder / "address").read_text() == self.address:
                (self.folder / "address").unlink()
        if not self.open:
            return
        self.closing = True
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(
            *tasks,
            *(s.close() for s in self.agents.values()),
            *(t.close() for t in self.terminals.values()),
            return_exceptions=True,
        )
        self.save()
        self._lock.close()
        self.open = self.closing = False

    # --- Pages ----------------------------------------------------------------

    def say(self, message: dict[str, Any], to: str | None = None) -> None:
        """Tell every page, or only those that show the session ``to``."""
        for page in self.pages:
            if to is None or to in page.watching:
                page.push(message)

    def _emit(self, session: AgentSession, message: dict[str, Any]) -> None:
        self._dirty.add(session.id)
        if message["type"] == "item" and message["item"]["kind"] == "run":
            self.runs.claimed.add(message["item"]["flow"])
            self.runs.look.set()
        self.say({**message, "session": session.id}, session.id)

    def _asked(self, flow_id: str) -> None:
        """A run started or stopped waiting for a person."""
        waits = self.runs.waits(flow_id)
        for session in self.agents.values():
            if session.turn is not None and flow_id in session.runs[-1:]:
                session.waiting = waits
                session._refresh()
        self.runs.look.set()

    def _changed(self, session: AgentSession | Terminal) -> None:
        if isinstance(session, AgentSession):
            self._dirty.add(session.id)
            state = session.state
            if state in ("blocked", "failed") and state != self.notices.known(session.id):
                self._needed(session)
        view = session.view()
        self.notices.changed(view)
        self.say({"type": "session", "session": view})

    def _gone(self, session_id: str) -> None:
        for page in self.pages:
            page.watching.discard(session_id)
            page.push({"type": "gone", "session": session_id})

    def sessions(self) -> list[dict[str, Any]]:
        """Describe every chat, terminal and run."""
        return [*(s.view() for s in (*self.agents.values(), *self.terminals.values())),
                *self.runs.views.values()]

    @property
    def busy(self) -> bool:
        """Whether an agent is in a turn or a terminal runs a program."""
        return any(s["state"] in ("working", "blocked") or s.get("program")
                   for s in self.sessions() if s["kind"] != "run")

    def watch(self, page: Page, session_id: str, begin: str | None = None) -> None:
        """Send a page the end of one chat, or a whole run, then each change to it.

        :param begin: the first item the page already has.
        """
        if session_id.startswith(RUN):
            return self.runs.watch(page, session_id)
        session = self.agents.get(session_id)
        if session is None:
            page.push({"type": "gone", "session": session_id})
            return
        page.watching.add(session_id)
        page.push({"type": "items", "session": session_id, **session.part(begin),
                   "detail": session.detail()})

    def earlier(self, page: Page, session_id: str, end: str, begin: str | None = None) -> None:
        """Send a page the part of a chat that comes before one of its items.

        :param begin: the item the page wants to show, for more than the usual part.
        """
        session = self.agents.get(session_id)
        if session is not None:
            with suppress(ValueError):  # The item was taken out meanwhile.
                page.push({"type": "earlier", "session": session_id, "to": end,
                           **session.part(begin, end)})

    # --- Chats ------------------------------------------------------------------

    def _executor(self, harness: str) -> AcpHarnessExecutor | None:
        executor = self.atelier.executors.get(f"harness:{harness}")
        return executor if isinstance(executor, AcpHarnessExecutor) else None

    def _installed(self, name: str, command: str) -> bool:
        """Tell whether the person has an agent, rather than only a way to fetch it."""
        program, folder = PROGRAMS.get(name, (name, None))
        return (
            name in self.atelier.settings.harnesses
            or Path(command).stem not in FETCHERS and shutil.which(command) is not None
            or shutil.which(program) is not None
            or folder is not None and (Path.home() / folder).is_dir()
        )

    def harnesses(self) -> list[dict[str, Any]]:
        """List the agents that can be started here: those the person has, then well-known names."""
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
                          "plan": self.quotas.of(name),
                          "installed": self._installed(name, executor.launch_cmd[0])})
        return sorted(found, key=lambda agent: not (agent["available"] and agent["installed"]))

    def _session(self, saved: dict[str, Any], executor: AcpHarnessExecutor | None) -> AgentSession:
        session = AgentSession(saved, executor, self._emit, self._changed, self.workflows)
        session.tools = lambda: self.address and f"{self.address}/mcp"
        session.given = self.tools.given
        session.rested = self.subflows.rested
        session.beside = self._beside
        session.others = self.subflows.told_of
        session.record = self.authoring.turn_into
        session.keep = self._keep_picture
        session.ready = self.quotas.soon
        session.plan = self.quotas.of
        session.offered = self.offers.keep
        session.expect = self.offers.show
        session.expect(session)
        return session

    def _beside(self, session: AgentSession, since: float) -> list[str]:
        """Return the titles of the other flows that worked in a flow's folder since a time."""
        return [s.title for s in self.agents.values()
                if s is not session and s.space == session.space and (
                    s.turn is not None or any(i["kind"] == "turn_end" and i["at"] >= since
                                              for i in s.items[-20:]))]

    def by_key(self, key: str) -> AgentSession | None:
        """Return the flow whose agent has this key."""
        return next((s for s in self.agents.values()
                     if secrets.compare_digest(s.key.encode(), key.encode())), None)

    async def new_chat(self, space: str, harness: str, level: str,
                       picked: dict[str, str] | None = None,
                       parent: str | None = None) -> AgentSession:
        """Open a chat and start its agent, so its models are ready to choose from.

        :param parent: the flow this one belongs to.
        """
        root = await self.spaces.resolve(space)
        session = self._session(
            {"id": uuid4().hex, "space": str(root), "harness": harness, "level": level,
             "picked": picked or {}, "parent": parent},
            self.usable(harness),
        )
        self.agents[session.id] = session
        self._changed(session)
        self._spawn(self._warm(session))
        return session

    def usable(self, harness: str) -> AcpHarnessExecutor | None:
        """Return how to start an agent; ``None`` for a workflow, which needs none.

        :raises WorkspaceError: when the agent cannot run on this computer.
        """
        if harness.startswith(WORKFLOW):
            return None
        executor = self._executor(harness)
        if executor is None:
            raise WorkspaceError(f"{harness} is not an agent Atelier knows")
        available, why = executor.is_available()
        if not available:
            raise WorkspaceError(f"{harness} cannot start: {why}")
        return executor

    def expect(self, session: AgentSession) -> None:
        """Start an agent that rests while the person still writes to it."""
        session.last_used = time.monotonic()
        self._spawn(self._warm(session))

    async def _warm(self, session: AgentSession) -> None:
        with suppress(Exception):  # The first message reports the reason.
            await session.connect()

    def chat(self, session_id: str) -> AgentSession:
        """Return an open chat."""
        try:
            return self.agents[session_id]
        except KeyError:
            raise LookupError("This flow no longer exists") from None

    def _needed(self, session: AgentSession) -> None:
        """Bring back what the person put off when it, or a subflow of it, needs them."""
        above: AgentSession | None = session
        while above:
            if above.snoozed:
                self.wake(above)
            above = self.agents.get(above.parent or "")

    def snooze(self, session: AgentSession, until: float | None) -> None:
        """Take a flow out of the list until a time, or bring it back now."""
        session.snoozed = until if until and until > time.time() else None
        session.unseen = session.unseen and session.snoozed is None
        session._refresh()

    def wake(self, session: AgentSession) -> None:
        """Bring a flow back that the person put off, as news."""
        session.snoozed, session.unseen = None, True
        self.notices.again(session.id)
        session._refresh()

    def tidy(self) -> None:
        """Move flows that nobody used for long into the archive."""
        days = self.spaces.settings["archive_after"]
        if not days:
            return
        old = time.time() - days * 86_400
        planned = {plan["chat"] for plan in self.later.plans}
        for session in list(self.agents.values()):
            if (session.parent or session.archived or session.pinned or session.snoozed
                    or session.minds or session.id in planned):
                continue
            if all(one.state in ("idle", "failed") and not one.unseen and one.updated_at < old
                   for one in (session, *self.subflows.under(session))):
                self.put_away(session, True)

    def awake(self, phone: bool) -> str | None:
        """Say how to keep this computer awake now, as ``caffeinate`` names it.

        :param phone: phones may come in, so it stays awake for them on mains power.
        """
        states = ("working", "blocked") if phone else ("working",)
        busy = self.open and any(s["state"] in states and s["kind"] != "terminal"
                                 for s in self.sessions())
        if busy and (phone or self.spaces.settings["keep_awake"]):
            return "-i"
        return "-s" if phone else None

    def equip(self) -> None:
        """Let idle agents start again with the next message, with the tools as they are now."""
        for session in self.agents.values():
            if session.state not in ("working", "blocked"):
                self._spawn(session.rest())

    def put_away(self, session: AgentSession, archived: bool) -> None:
        """Move a chat and its subflows into the archive, or back to the list."""
        for one in (session, *self.subflows.under(session)):
            one.archived = archived
            if archived:
                self.later.forget(one.id, own=True)
            one._refresh()
        if archived and self.spaces.settings["tidy_worktrees"]:
            self._spawn(self._tidy_worktrees({
                one.space for one in (session, *self.subflows.under(session))}))

    async def _tidy_worktrees(self, spaces: set[str]) -> None:
        """Delete worktrees made here in which nothing is open and all is committed."""
        for project in await self.spaces.view():
            for tree in project["worktrees"]:
                path = tree["path"]
                if not (tree["managed"] and tree["branch"] and path in spaces) or any(
                        s["space"] == path and not s.get("archived") for s in self.sessions()):
                    continue
                with suppress(WorkspaceError):  # Such as one with changes.
                    await self.remove_worktree(project["path"], path, False)

    async def back(self, session: AgentSession) -> None:
        """Check out the deleted worktree of a chat again, for it to be read or to go on."""
        tree, path = session.tree, Path(session.space)
        if tree is None:
            return
        async with self._backs:  # Two pages may ask at once.
            if not path.is_dir():
                main = Path(tree["project"])
                if not main.is_dir():
                    raise WorkspaceError(f"{main} no longer exists")
                self.spaces.add(str(main))
                await git.restore_worktree(main, path, tree["branch"], tree["commit"])
                await self._ready(main, path)
            for one in self.agents.values():
                if one.space == session.space and one.tree:
                    one.tree = None
                    self._dirty.add(one.id)
                    one._refresh()

    def lost(self) -> list[dict[str, Any]]:
        """Return the folders, in the list or with flows, that are not where they were.

        Each comes with the worktrees that lost it, where flows work.
        """
        trees: dict[str, list[str]] = {}
        places = {s.tree["project"] if s.tree else s.space for s in self.agents.values()}
        for place in sorted(places):
            if (main := git.main_of(Path(place))) and not main.is_dir():
                trees.setdefault(str(main), []).append(place)
        listed = self.spaces.missing()
        return [{"path": p, "listed": p in listed, "trees": trees.get(p, [])}
                for p in sorted({*places, *listed, *trees}) if not Path(p).is_dir()]

    async def found(self, old: str, new: str) -> str:
        """Go on elsewhere with all that was in a folder that is not where it was.

        :returns: the full path of the folder it is now.
        """
        path = Path(new).expanduser()
        if Path(old).is_dir():
            raise WorkspaceError(f"{old} is still there")
        if not path.is_absolute() or not path.is_dir():
            raise WorkspaceError("Choose an existing folder, written as a full path")
        here = [s for s in self.agents.values() if s.space == old]
        if any(s.turn is not None or s.moving for s in here):
            raise WorkspaceError("Stop the agents that work there first")
        path = path.resolve()
        self.spaces.replace(old, path)
        # A worktree that is something else by now cannot be repaired, and the rest goes on.
        with suppress(WorkspaceError):
            if (path / ".git").is_dir():
                await git.repair_worktrees(path)
            else:
                for main in self.spaces.projects():
                    await git.repair_worktree(main, old, path)
        for session in self.agents.values():
            if workflow_of(session.harness)[1] == old:
                session.harness = session.harness.removesuffix(old) + str(path)
                self._dirty.add(session.id)
                session._refresh()
            if session.tree and session.tree["project"] == old:
                session.tree["project"] = str(path)
                self._dirty.add(session.id)
                session._refresh()
        self.later.moved(old, str(path))
        for session in here:
            await session.move(str(path), path.name)
        return str(path)

    async def move(self, session: AgentSession, space: str | None, files: bool) -> None:
        """Go on with a chat in another folder, or in a new worktree.

        :param files: copy what the chat's folder has and the other one does not.
        :raises WorkspaceError: when both folders changed the same lines, or the chat's earlier
            files are in another repository.
        """
        if session.turn is not None:
            raise WorkspaceError("Stop the agent before you move this flow")
        if session.moving:
            raise WorkspaceError("This flow is on its way to another folder")
        session.moving, made = True, None
        try:
            await self.back(session)
            if space is None:
                made = space = (await self.add_worktree(
                    session.space, task=session.title or "", here=True))["path"]
            await self._move(session, await self.spaces.resolve(space), files)
        except BaseException:
            if made and (session.closed or session.space != made):
                with suppress(WorkspaceError):
                    await self.remove_worktree(session.space, made, True)
            raise
        finally:
            session.moving = False
            session.go_on()  # With what was written meanwhile.

    async def _move(self, session: AgentSession, there: Path, files: bool) -> None:
        old = Path(session.space)
        if there == old:
            return
        if (old / ".git").exists():
            await git.check_same(there, old)
            if files:
                async with git.still(there):  # No turn begins there meanwhile.
                    self.check_quiet(str(there))
                    await git.bring(there, old)
        trees = [tree for project in await self.spaces.view() for tree in project["worktrees"]]
        if session.closed:
            raise WorkspaceError("This flow was deleted")
        await session.move(str(there), next(
            (t["branch"] or t["name"] for t in trees if t["path"] == str(there)), there.name))

    async def delete_with_worktrees(self, session_id: str) -> None:
        """Delete a chat and its subflows, and the worktrees that nothing else works in."""
        session = self.chat(session_id)
        used = {s.space for s in (session, *self.subflows.under(session))}
        await self.delete_chat(session_id)
        used -= {s.space for s in self.agents.values()}
        for project in await self.spaces.view():
            for tree in project["worktrees"]:
                if tree["managed"] and tree["path"] in used:
                    await self.remove_worktree(project["path"], tree["path"], True)

    async def delete_chat(self, session_id: str) -> None:
        """Delete a chat, its subflows, its saved file and its snapshots."""
        session = self.chat(session_id)
        await session.close()
        for child in self.subflows.of(session):
            await self.delete_chat(child.id)
        self.agents.pop(session_id, None)
        if session.owes:  # It never began, so its end was not told.
            session.owes = False
            self.subflows.tell(session, f"The person deleted the subflow “{session.title}”.")
        for flow_id in session.runs:  # Its runs stay in the history, not in the list.
            self.runs.mark(flow_id, hidden=True)
        self._dirty.discard(session_id)
        (self.folder / f"{session_id}.json").unlink(missing_ok=True)
        self.later.forget(session_id)
        self.person.forget(session_id)
        for id in session.attached - self.attached_ids():
            shutil.rmtree(self.attached / id, ignore_errors=True)
        root = self._repository(session)
        if (root / ".git").exists():
            with suppress(WorkspaceError):
                await git.drop_snapshots(root, session.refs)
        self._gone(session_id)

    @staticmethod
    def _repository(session: AgentSession) -> Path:
        """Return a folder of the repository that has a chat's snapshots."""
        return Path(session.tree["project"] if session.tree else session.space)

    async def cut_chat(self, session_id: str, message_id: str, files: bool) -> dict[str, Any]:
        """Take a message and all after it out of a chat, and return it to write again."""
        session = self.chat(session_id)
        had = set(session.runs)
        message = await session.cut(message_id, files, lambda: self.check_quiet(session.space))
        for flow_id in had - set(session.runs):
            self.runs.mark(flow_id, hidden=True)
        return message

    async def copy_chat(self, session_id: str, until: str | None,
                        side: bool = False) -> AgentSession:
        """Open a chat that begins with a copy of another one.

        :param side: the copy belongs to the other one, and its next message names it.
        """
        source = self.chat(session_id)
        saved = source.copy(until)
        if side:
            saved |= {"parent": source.id, "title": None, "named": False}
        session = self._session(saved, source.executor)
        kept = {
            f"{session.refs}/{item['id']}/{name}": item[name]
            for item in session.items for name in ("snapshot", "before", "after") if item.get(name)
        }
        if kept:
            await git.keep_snapshots(self._repository(session), kept)
        self.agents[session.id] = session
        self._changed(session)
        return session

    def find(self, text: str) -> list[dict[str, Any]]:
        """Find chats in which something was said, the latest first."""
        found: list[dict[str, Any]] = []
        for session in sorted(self.agents.values(), key=lambda s: -s.updated_at):
            if said := session.find(text):
                found.append({"session": session.id, "item": said[-1]["id"],
                              "text": said[-1]["text"]})
            if len(found) >= CHATS_FOUND:
                break
        return found

    async def attach(self, name: str, content: AsyncIterator[bytes]) -> dict[str, str]:
        """Keep a file from the person's browser for a message to come."""
        file = {"id": uuid4().hex, "name": file_name(name)}
        folder = self.attached / file["id"]
        folder.mkdir(mode=0o700, parents=True)
        try:
            size = 0
            with (folder / file["name"]).open("wb") as out:
                async for part in content:
                    size += len(part)
                    if size > FILE_BYTES:
                        raise WorkspaceError(f"Files can be up to {FILE_BYTES // 1_000_000} MB")
                    out.write(part)
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            raise
        return file

    def _keep_picture(self, mime: str, data: bytes) -> dict[str, str]:
        """Keep a picture that a step of an agent made, once for each picture."""
        kind = next(kind for kind, known in PICTURES.items() if known == mime)
        file = {"id": hashlib.sha256(data).hexdigest()[:32], "name": f"picture{kind}"}
        folder = self.attached / file["id"]
        if not (folder / file["name"]).exists():
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            (folder / file["name"]).write_bytes(data)
        return file

    def attachment(self, id: str, name: str) -> dict[str, str]:
        """Return an attached file with its path, for the agent to read."""
        path = self.attached / id / file_name(name)
        if not path.is_file():
            raise WorkspaceError(f"{name} is no longer here. Attach it again.")
        return {"id": id, "name": path.name, "path": str(path)}

    async def commit_message(self, root: Path, paths: list[str], readable: list[str],
                             harness: str, picked: dict[str, str]) -> str:
        """Ask an agent for the message of a commit with these files.

        :param readable: the ones whose changes the agent is shown.
        """
        old = await git.compare_ref(root, "uncommitted")
        diff = ""
        for path in readable[:200]:
            if len(diff) < DIFF_TEXT:
                diff += await git.patch(root, path, None, old)
        if len(diff) > DIFF_TEXT:
            diff = diff[:DIFF_TEXT] + "\n[the rest is left out]"
        recent = "\n".join(f"- {c['subject']}" for c in await git.commits(root, 10)) or "- (none)"
        errand = Errand(root, harness, self.usable(harness), self.workflows, picked)
        self._tasks.add(task := asyncio.create_task(errand.answer_to(
            COMMIT_PROMPT.format(files="\n".join(f"- {p}" for p in paths[:200]), recent=recent,
                                 diff=diff))))
        task.add_done_callback(self._tasks.discard)
        said = await task
        return re.sub(r"^```\w*\n|\n```$", "", said).strip()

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

    async def sign_in(self, session: AgentSession, way: str) -> Terminal | None:
        """Sign in to an agent, in a terminal when that is how it does it."""
        command = session.sign_in_command(way)
        if command is None:
            session.sign_in(way)
            return None
        line = (subprocess.list2cmdline if sys.platform == "win32" else shlex.join)(command)
        terminal = await self.new_terminal(session.space, line)
        terminal.name = f"Sign in to {session.harness}"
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

    def check_quiet(self, space: str) -> None:
        """Refuse to change files under an agent that is working on them.

        :raises WorkspaceError: when a chat of this folder, or of one around or inside it, is in
            a turn.
        """
        root = Path(space)
        for session in self.agents.values():
            other = Path(session.space)
            if session.turn is not None and (
                other.is_relative_to(root) or root.is_relative_to(other)
            ):
                name = f"“{session.title or 'New flow'}”"
                raise WorkspaceError(
                    f"{name} waits for your answer in {other.name}. Answer it or stop it first."
                    if session.state == "blocked" else
                    f"{name} is working in {other.name}. Stop it first.")

    async def add_worktree(self, space: str, branch: str = "", task: str = "",
                           base: str | None = None, here: bool = False) -> dict[str, str]:
        """Check out a branch in its own folder, and run the commands that get it ready.

        :param task: names a new branch when ``branch`` is empty.
        :param here: begin at the commit ``space`` is on.
        """
        root = await self.spaces.repo(space)
        main = Path((await git.worktrees(root))[0]["path"])
        folder = self.spaces.worktree_dir / main.name
        if not branch:
            taken = set(await git.branches(root))
            branch = wanted = branch_name(task)
            number = 2
            # Another project may have the same name, and so the same place for its worktrees.
            while branch in taken or git.worktree_path(folder, branch).exists():
                branch, number = f"{wanted}-{number}", number + 1
        path = await git.add_worktree(main, folder, branch,
                                      await head(root) if here else base)
        await self._ready(main, path)
        return {"path": str(path), "branch": branch}

    async def open_request(self, space: str, number: int) -> dict[str, Any]:
        """Check out the branch of a pull request in its own folder, or find where it is.

        From somebody else's copy it may hold anything, so nothing of it runs by itself.

        :returns: the ``path``, the ``branch``, whether it is from a ``stranger``, and the files
            of it that agents ``run`` when they start.
        """
        root = await self.spaces.repo(space)
        trees = await git.worktrees(root)
        main = Path(trees[0]["path"])
        path = self.spaces.worktree_dir / main.name / f"pr-{number}"
        name, stranger = await self.requests.branch(root, number)
        for tree in trees:
            if tree["branch"] == name or Path(tree["path"]) == path.resolve():
                await self.spaces.view()
                there = Path(tree["path"]).resolve()
                return {"path": str(there), "branch": tree["branch"] or name, "stranger": stranger,
                        "runs": await self._started_by_agents(root, there) if stranger else []}
        if path.exists():
            raise WorkspaceError(f"{path} already exists")
        path.parent.mkdir(parents=True, exist_ok=True)
        await git.run(root, "worktree", "add", "--detach", str(path), timeout=300)
        try:
            # This also works for a branch in somebody else's copy, and knows where to push.
            await git.run(path, "pr", "checkout", str(number), program="gh", timeout=300)
        except BaseException:
            await git.run(root, "worktree", "remove", "--force", str(path))
            raise
        if not stranger:
            await self._ready(main, path.resolve())
        await self.spaces.view()
        return {"path": str(path.resolve()), "branch": name, "stranger": stranger,
                "runs": await self._started_by_agents(root, path) if stranger else []}

    @staticmethod
    async def _started_by_agents(root: Path, path: Path) -> list[str]:
        """Return the files changed in a worktree that can hold commands an agent runs unasked."""
        try:
            text = await git.run(path, "diff", "--name-only", "-z", f"{await head(root)}...HEAD")
        except WorkspaceError:  # The two have no commit in common.
            text = await git.run(path, "ls-files", "-z")
        return [name for name in text.split("\0") if _AGENT_FILES.search(name)]

    async def _ready(self, main: Path, path: Path) -> None:
        """Get a new worktree ready: with the project's workflows, and the person's commands."""
        flows = ".atelier/conduits"
        if (main / flows).is_dir() and await git.ignores_workflows(path):
            def there(folder: str, names: list[str]) -> list[str]:
                """Name what the branch has itself."""
                its = path / flows / Path(folder).relative_to(main / flows)
                return [n for n in names if os.path.lexists(its / n) and not (
                    (its / n).is_dir() and not (its / n).is_symlink()
                    and (Path(folder) / n).is_dir() and not (Path(folder) / n).is_symlink())]

            await asyncio.to_thread(shutil.copytree, main / flows, path / flows, symlinks=True,
                                    dirs_exist_ok=True, ignore=there)
        folders = await self.spaces.view()
        actions = next((f["actions"] for f in folders if f["path"] == str(main.resolve())), [])
        for action in actions:
            if action.get("setup"):
                try:
                    terminal = await self.new_terminal(str(path), action["command"])
                except WorkspaceError as exc:  # Windows has no terminals here. The folder is good.
                    logger.warning("%s did not run in %s: %s", action["name"], path, exc)
                    continue
                terminal.name = action["name"]
                self._changed(terminal)

    async def remove_worktree(self, project: str, path: str, force: bool) -> None:
        """Close what runs in a worktree and delete its folder."""
        root = await self.spaces.repo(project)
        tree = await self.spaces.resolve(path)
        if tree == root:
            raise WorkspaceError("This is the main folder, not a worktree")
        if not force and (await git.changes(tree))["files"]:
            raise WorkspaceError("This worktree has changes that are not committed")
        here = [s for s in self.agents.values() if s.space == str(tree)]
        for session in here:
            session.hush()
            await session.halt()
        for terminal in [t for t in self.terminals.values() if t.space == str(tree)]:
            await self.close_terminal(terminal.id)
        was = {"project": (await git.worktrees(root))[0]["path"], "commit": await head(tree),
               "branch": (await git.run(tree, "branch", "--show-current")).strip()}
        await git.remove_worktree(root, tree, force)
        await self.spaces.view()
        for session in here:  # What was said stays to be read.
            session.tree = was
            session.archived = session.archived or session.parent is None
            self._changed(session)
            session._refresh()


_BRANCH = re.compile(r"[^a-z0-9]+")
# Hooks, tool servers and settings that agents read from the folder they work in.
_AGENT_FILES = re.compile(
    r"(^|/)(\.(claude|codex|gemini|cursor|opencode|agents)/|\.mcp\.json$|opencode\.jsonc?$)")


def branch_name(text: str) -> str:
    """Suggest a branch name for a task in the person's words."""
    words = _BRANCH.sub("-", text.lower()).strip("-").split("-")
    return "atelier/" + ("-".join(words[:6]) or "work")
