"""Conversations a person had with an agent outside Atelier, to go on with here."""
from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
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


def _seconds(at: str | None) -> float | None:
    try:
        return datetime.fromisoformat(at).timestamp() if at else None
    except ValueError:
        return None
