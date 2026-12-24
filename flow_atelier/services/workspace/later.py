"""Messages that are sent later: once, or again and again.

One goes to a flow that is there already, or opens a new flow each time. The
computer has to be on, with the server running. What was missed is sent once,
as soon as both are true again.
"""
from __future__ import annotations

import json
import logging
import time
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from flow_atelier.services.executor.login_files import replace_private
from flow_atelier.services.workspace.agents import _title, workflow_of
from flow_atelier.services.workspace.git import WorkspaceError

if TYPE_CHECKING:
    from flow_atelier.services.workspace.hub import Workspace

logger = logging.getLogger(__name__)

EVERY = ("hour", "day", "weekday", "week")
PLANS = 200
YEAR_SECONDS = 366 * 86_400
# What the page is not told: it can be long, or says nothing to a person.
_KEPT = ("message", "picked")


def following(at: float, every: str, now: float) -> float:
    """Return the first time after ``now`` in a series that begins with ``at``."""
    # Without a zone, so that nine o'clock stays nine o'clock when summer time begins.
    when = datetime.fromtimestamp(at)
    step = timedelta(hours=1) if every == "hour" else timedelta(days=7 if every == "week" else 1)
    while when.timestamp() <= now or (every == "weekday" and when.weekday() > 4):
        when += step
    return when.timestamp()


class Later:
    """The messages a person planned.

    :param hub: the workspace whose flows get them.
    """

    def __init__(self, hub: Workspace) -> None:
        self.hub = hub
        self.path = hub.atelier.settings.global_atelier_dir / "later.json"
        self.plans: list[dict[str, Any]] = []
        self._sending: set[str] = set()

    def load(self) -> None:
        """Read the saved plans."""
        try:
            self.plans = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            self.plans = []
        except (OSError, ValueError) as exc:
            logger.warning("could not read the planned messages: %s", exc)

    @property
    def attached(self) -> set[str]:
        """The files that planned messages bring, by id."""
        return {file["id"] for plan in self.plans for file in plan["message"].get("attached", [])}

    def news(self) -> dict[str, Any]:
        """Tell a page about the plans, the next one first."""
        plans = [{**{k: v for k, v in plan.items() if k not in _KEPT},
                  "text": plan["message"]["text"]} for plan in self.plans]
        return {"type": "later", "plans": sorted(plans, key=lambda plan: plan["at"])}

    def _changed(self) -> None:
        try:
            if self.plans:
                replace_private(self.path, json.dumps(self.plans).encode())
            else:
                self.path.unlink(missing_ok=True)
        except OSError as exc:  # Such as a full disk.
            logger.warning("could not save the planned messages: %s", exc)
        self.hub.say(self.news())

    @staticmethod
    def _time(at: float, every: str | None) -> float:
        now = time.time()
        if at > now + YEAR_SECONDS:
            raise WorkspaceError("Choose a time within a year")
        if every:
            return following(at, every, now)
        if at < now - 60:
            raise WorkspaceError("This time is over. Choose a later one.")
        return at

    def add(self, message: dict[str, Any], at: float, every: str | None,
            chat: str | None, **new: Any) -> None:
        """Plan a message.

        :param chat: the flow that gets it, or ``None`` to open a new one each time.
        :param new: how to open one: its ``space``, ``harness``, ``level`` and ``picked``, and
            ``apart`` when it works in a new worktree. Or ``by``, when no person planned it.
        """
        if len(self.plans) >= PLANS:
            raise WorkspaceError(f"There can be up to {PLANS} planned messages")
        at = self._time(at, every)
        if chat:
            session = self.hub.chat(chat)
            new |= {"space": session.space, "harness": session.harness}
            if not session.title:  # It is in use now, so it stays.
                session.title = _title(message["text"], session.workflow)
                session._refresh()
        self.plans.append({"id": uuid4().hex, "message": message, "at": at, "every": every,
                           "chat": chat, "on": True, "ran": None, "flow": None, "error": None,
                           **new})
        self._changed()

    def get(self, id: str) -> dict[str, Any]:
        """Return one plan."""
        plan = next((plan for plan in self.plans if plan["id"] == id), None)
        if plan is None:
            raise WorkspaceError("This message was already sent, or taken back")
        return plan

    def moved(self, old: str, new: str) -> None:
        """Open new flows in the place where a folder is now."""
        for plan in self.plans:
            if plan["space"] == old:
                plan["space"] = new
            if workflow_of(plan["harness"])[1] == old:
                plan["harness"] = plan["harness"].removesuffix(old) + new
        self._changed()

    def change(self, id: str, on: bool | None = None, text: str | None = None,
               at: float | None = None, every: str | None = None) -> None:
        """Change a plan. Its time and how often it repeats change together."""
        plan = self.get(id)
        if at is not None:
            plan["at"], plan["every"], plan["on"] = self._time(at, every), every, True
        elif on and plan["every"]:
            plan["at"] = following(plan["at"], plan["every"], time.time())
        if on is not None:
            plan["on"] = on
        if text:
            plan["message"]["text"] = text
        plan["error"] = None
        self._changed()

    def remove(self, id: str) -> dict[str, Any]:
        """Take a plan back.

        :returns: its message, to be written again.
        """
        plan = self.get(id)
        self.plans.remove(plan)
        self._changed()
        message: dict[str, Any] = plan["message"]
        return message

    def forget(self, chat: str, own: bool = False) -> None:
        """Drop the plans of a flow that is deleted.

        :param own: only those its agent made for itself.
        """
        kept = [plan for plan in self.plans
                if plan["chat"] != chat or (own and not plan.get("by"))]
        if len(kept) < len(self.plans):
            self.plans = kept
            self._changed()

    async def due(self) -> None:
        """Send every message whose time has come."""
        now = time.time()
        for plan in [p for p in self.plans if p["on"] and p["at"] <= now]:
            # Settled before anything can go wrong, so a broken plan does not run in a circle.
            if plan["every"]:
                plan["at"] = following(plan["at"], plan["every"], now)
            else:
                plan["on"] = False
            await self.run(plan)

    async def run(self, plan: dict[str, Any]) -> None:
        """Send a planned message now. One that does not repeat is done then."""
        if plan["id"] in self._sending:  # Such as a second click.
            return
        self._sending.add(plan["id"])
        last = self.hub.agents.get(plan["flow"] or "")
        try:
            if last is not None and (
                any(waiting.get("plan") == plan["id"] for waiting in last.queue)
                or (not plan["chat"] and last.turn is not None)
            ):
                raise WorkspaceError("Left out, because the one before it was not done yet")
            plan["flow"] = await self._send(plan)
        except Exception as exc:  # noqa: BLE001 - shown in the list
            plan["error"] = str(exc.args[0] if exc.args else exc)
            logger.warning("a planned message was not sent: %s", exc)
        else:
            plan["ran"], plan["error"] = time.time(), None
            if not plan["every"] and plan in self.plans:
                self.plans.remove(plan)
        finally:
            self._sending.discard(plan["id"])
        self._changed()

    async def _send(self, plan: dict[str, Any]) -> str:
        message = {**plan["message"], "plan": plan["id"], "by": plan.get("by")}
        if plan["chat"]:
            chat = self.hub.chat(plan["chat"])
            await self.hub.back(chat)
            if chat.archived:
                self.hub.put_away(chat, False)
        else:
            space = plan["space"]
            if plan["apart"]:
                space = (await self.hub.add_worktree(space, task=message["text"]))["path"]
            chat = await self.hub.new_chat(space, plan["harness"], plan["level"],
                                           dict(plan["picked"]))
        chat.send(message)
        return chat.id
