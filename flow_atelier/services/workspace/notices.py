"""Tell the person's phones that a flow needs them, or ended, when nobody looks at it."""
from __future__ import annotations

import asyncio
from importlib.util import find_spec
from typing import TYPE_CHECKING, Any

from flow_atelier.services.web_push import WebPush

if TYPE_CHECKING:
    from flow_atelier.services.workspace.hub import Workspace

# Long enough for an open page to say that the person sees it already.
WAIT_SECONDS = 5
STATES = ("blocked", "done", "failed")


class Notices:
    """Send one notice for each change that a person should know about.

    :param hub: the workspace whose flows and terminals are followed.
    """

    def __init__(self, hub: Workspace) -> None:
        self.hub = hub
        self.push = WebPush(hub.atelier.settings.global_atelier_dir)
        self._states: dict[str, str] = {}
        self._waiting: dict[str, asyncio.Task[Any]] = {}

    def changed(self, view: dict[str, Any]) -> None:
        """Note the state of a flow or terminal, and plan a notice when it is news."""
        id, state = view["id"], view["state"]
        was = self._states.get(id)
        self._states[id] = state
        if was == state:
            return
        if task := self._waiting.pop(id, None):
            task.cancel()
        if was and state in STATES and self.push.path.exists() and find_spec("pywebpush"):
            self._waiting[id] = self.hub._spawn(self._tell(id, state))

    def known(self, id: str) -> str | None:
        """Return the state of a flow before its last change."""
        return self._states.get(id)

    def again(self, id: str) -> None:
        """Let the state that a flow is in be news once more."""
        self._states[id] = "idle"

    async def _tell(self, id: str, state: str) -> None:
        await asyncio.sleep(WAIT_SECONDS)
        self._waiting.pop(id, None)
        views = self.hub.sessions()
        view = next((v for v in views if v["id"] == id), None)
        if view is None or view["state"] != state or view.get("archived") \
                or view.get("snoozed"):
            return
        # It goes on when its subflows end.
        if state == "done" and any(v.get("parent") == id and v["state"] in ("working", "blocked")
                                   for v in views):
            return
        await asyncio.to_thread(self.push.send, {
            "flow": id, "title": view["title"][:120], "state": state,
            "line": (view.get("line") or "")[:200],
        }, self.hub.atelier.settings.vapid_subject)
