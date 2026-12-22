"""What is left of the plans that a person's agents use."""
from __future__ import annotations

import asyncio
import logging
import time
from contextlib import suppress
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

import acp

from flow_atelier.services.workspace.agents import WORKFLOW, AgentSession, Errand

if TYPE_CHECKING:
    from flow_atelier.services.workspace.hub import Workspace

logger = logging.getLogger(__name__)

ASK_SECONDS = 15
# Flows that work at the same time share a plan. One of them asks for all.
AGAIN_SECONDS = 30
UNKNOWN_METHOD = -32601


class Quotas:
    """The limits that each agent told of, for as long as this server runs.

    :param hub: the workspace whose agents are asked.
    """

    def __init__(self, hub: Workspace) -> None:
        self.hub = hub
        self.known: dict[str, dict[str, Any]] = {}
        self._asked: dict[str, float] = {}
        self._silent: set[str] = set()

    def of(self, harness: str) -> list[dict[str, Any]]:
        """Return the limits of an agent's plan that are not over yet."""
        limits = self.known.get(harness, {}).get("limits", [])
        return [one for one in limits if not one["resets"] or one["resets"] > time.time()]

    def soon(self, session: AgentSession) -> None:
        """Ask a running agent, unless it was asked just now."""
        if (session.harness in self._silent or session.workflow
                or time.monotonic() - self._asked.get(session.harness, -1e9) < AGAIN_SECONDS):
            return
        self._asked[session.harness] = time.monotonic()
        self.hub._spawn(self.ask(session))

    async def ask(self, session: AgentSession) -> None:
        """Ask a running agent what is left of its plan. This uses nothing of it."""
        try:
            async with asyncio.timeout(ASK_SECONDS):
                said = await session._conn._conn.send_request("quota/status", {})
        except acp.RequestError as exc:
            if exc.code == UNKNOWN_METHOD:
                self._silent.add(session.harness)
            return
        except Exception as exc:  # noqa: BLE001 - it is only a number on the page
            logger.info("%s did not say what is left of its plan: %s", session.harness, exc)
            return
        limits = read(said)
        if not limits:
            return
        self.known[session.harness] = {"limits": limits, "at": time.time()}
        for other in self.hub.agents.values():
            if other.harness == session.harness:
                other.emit(other, {"type": "detail", "detail": other.detail()})

    async def look(self) -> None:
        """Ask every agent the person has used, starting those that rest."""
        flows = [s for s in self.hub.agents.values() if not s.harness.startswith(WORKFLOW)]
        used = {s.harness for s in flows} - self._silent
        await asyncio.gather(*(self._look(harness, flows) for harness in used))

    async def _look(self, harness: str, flows: list[AgentSession]) -> None:
        up = next((s for s in flows if s.harness == harness and s._session is not None), None)
        if up is not None:
            return await self.ask(up)
        with suppress(Exception):  # Such as an agent that was removed since.
            reader = Errand(Path.home(), harness, self.hub.usable(harness), self.hub.workflows, {})
            try:
                await reader.connect()
                await self.ask(reader)
            finally:
                await reader.close()

    def view(self) -> list[dict[str, Any]]:
        """List what is known, by agent."""
        return [{"harness": harness, "at": known["at"], "limits": self.of(harness)}
                for harness, known in sorted(self.known.items())]


def read(said: Any) -> list[dict[str, Any]]:
    """Return an answer to ``quota/status`` as limits with a name, a share and an end."""
    limits = []
    for pool in (said or {}).get("pools") or []:
        meters = [m for m in pool.get("meters") or [] if m.get("usedPercent") is not None]
        whose = pool.get("label") if pool.get("poolId") not in ("plan", "codex") else None
        for meter in meters:
            name = meter.get("label") or meter.get("window") or meter["meterId"]
            if whose:
                name = whose if len(meters) == 1 else f"{whose}, {name}"
            resets = None
            with suppress(KeyError, TypeError, ValueError):
                resets = datetime.fromisoformat(meter["resetsAt"]).timestamp()
            limits.append({"name": name, "used": meter["usedPercent"] / 100, "resets": resets,
                           "status": meter.get("status") or "ok"})
    return limits
