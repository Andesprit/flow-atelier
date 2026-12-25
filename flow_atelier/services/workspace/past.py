"""Conversations a person had with an agent outside Atelier, to go on with here."""
from __future__ import annotations

import asyncio
import json
import os
import re
import tempfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from flow_atelier.services.workspace.agents import (
    CONNECT_SECONDS,
    AgentSession,
    Errand,
    _title,
)
from flow_atelier.services.workspace.git import WorkspaceError

if TYPE_CHECKING:
    from flow_atelier.services.workspace.hub import Workspace

MOST = 200
# The latest files that are asked where their conversation was, and what they say about it.
FILES = 400
WHERE = re.compile(rb'"cwd":\s*("(?:[^"\\]|\\.)*")')
# What is done here is not a project someone comes back to.
PASSING = {Path(tempfile.gettempdir()).resolve(), Path("/tmp").resolve()}


class Past:
    """List and open the conversations that agents keep by themselves.

    :param hub: the workspace that takes them in.
    """

    def __init__(self, hub: Workspace) -> None:
        self.hub = hub

    @asynccontextmanager
    async def _reached(self, session: AgentSession) -> AsyncIterator[None]:
        """Say in words a person can use why an agent did not answer, and close it then."""
        try:
            async with asyncio.timeout(CONNECT_SECONDS):
                yield
        except BaseException as exc:
            await session.close()
            if isinstance(exc, TimeoutError):
                raise WorkspaceError(f"{session.harness} took too long to answer") from None
            if isinstance(exc, WorkspaceError) or not isinstance(exc, Exception):
                raise
            raise WorkspaceError(session._explain(exc)) from exc

    async def listed(self, root: Path, harness: str) -> list[dict[str, Any]]:
        """Return an agent's own conversations in a folder that no flow holds, latest first."""
        reader = Errand(root, harness, self.hub.usable(harness), self.hub.workflows, {})
        found: dict[str, dict[str, Any]] = {}
        async with self._reached(reader):
            caps = await reader.launch()
            able = getattr(getattr(caps, "session_capabilities", None), "list", None)
            cursor = None
            while able is not None and getattr(caps, "load_session", False) and len(found) < MOST:
                answer = await reader._conn.list_sessions(cwd=str(root), cursor=cursor)
                for s in answer.sessions:
                    if Path(s.cwd).resolve() == root:
                        found[s.session_id] = {"id": s.session_id, "title": s.title or "",
                                               "updated_at": _seconds(s.updated_at)}
                cursor = answer.next_cursor
                if not cursor:
                    break
        await reader.close()
        for known in self._known():
            found.pop(known, None)
        return sorted(found.values(), key=lambda s: -(s["updated_at"] or 0))[:MOST]

    def _known(self) -> set[str | None]:
        return {id for s in self.hub.agents.values()
                for id in (s.agent_session, (s.parked or {}).get("agent_session"))}

    async def open(self, root: Path, harness: str, id: str, title: str,
                   level: str) -> AgentSession:
        """Make a flow of a conversation: its agent repeats it, and goes on with it."""
        if id in self._known():
            raise WorkspaceError("This conversation is in a flow already")
        session = self.hub._session(
            {"id": uuid4().hex, "space": str(root), "harness": harness, "level": level,
             "agent_session": id, "title": _title(title) if title else None},
            self.hub.usable(harness))
        told, session.changed = session.changed, lambda _: None
        session.replays = True
        async with self._reached(session):
            await session.connect()
            if not session.items:
                raise WorkspaceError("This conversation is empty")
        session.replays, session._open = False, {}
        session._settle_tools("completed")
        session.told = session.items[-1]["id"]
        session.changed = told
        self.hub.agents[session.id] = session
        session._refresh()
        return session


def places() -> list[str]:
    """Return the projects where this person's agents worked, the latest first.

    They come from the files that Claude Code and Codex keep about their conversations.
    """
    claude = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    codex = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    files = []
    for file in (*claude.glob("projects/*/*.jsonl"), *codex.glob("sessions/*/*/*/*.jsonl")):
        with suppress(OSError):
            files.append((file.stat().st_mtime, file))
    found: dict[Path, None] = {}
    seen = set()
    for _, file in sorted(files, reverse=True)[:FILES]:
        with suppress(OSError, ValueError):
            with file.open("rb") as read:
                # It comes early, but a long first message may be before it.
                said = WHERE.search(start := read.read(65536)) or WHERE.search(
                    start + read.read(2_000_000))
            if said is None or said[1] in seen:
                continue
            seen.add(said[1])
            if (project := _project(Path(json.loads(said[1])).resolve())) is not None:
                found.setdefault(project)
    # A folder inside another one is a part of it, unless it is a repository.
    return [str(p) for p in found if (p / ".git").exists() or not found.keys() & set(p.parents)]


def _project(folder: Path) -> Path | None:
    """Return the repository around a folder, or the folder, when someone would open it."""
    home = Path.home().resolve()
    root = next((p for p in (folder, *folder.parents)
                 if (p / ".git").exists() and p != home), folder)
    mark = root / ".git"
    passing = {*PASSING, home / "Library", home / "AppData"}
    if (not root.is_dir() or root in (home, *home.parents) or passing & {root, *root.parents}
            or any(part.startswith(".") for part in root.parts)
            # A worktree is shown below its repository.
            or mark.is_file() and "/worktrees/" in mark.read_text(encoding="utf-8")):
        return None
    return root


def _seconds(at: str | None) -> float | None:
    try:
        return datetime.fromisoformat(at).timestamp() if at else None
    except ValueError:
        return None
