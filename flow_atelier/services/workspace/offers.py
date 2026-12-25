"""What each agent offered when it started last: its models, its commands and so on.

An agent needs seconds to start. Until it does, a flow shows this.
"""
from __future__ import annotations

import copy
import json
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any

from flow_atelier.services.executor.login_files import replace_private

if TYPE_CHECKING:
    from flow_atelier.services.workspace.agents import AgentSession

logger = logging.getLogger(__name__)


class Offers:
    """The last offer of every agent, saved for the next start.

    :param path: the file that keeps them.
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        self.known: dict[str, dict[str, Any]] = {}
        self._saved = ""

    def load(self) -> None:
        """Read what was saved."""
        try:
            self._saved = self.path.read_text(encoding="utf-8")
            self.known = json.loads(self._saved)
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            logger.warning("could not read what the agents offer: %s", exc)

    def save(self) -> None:
        """Write what changed since the last time."""
        text = json.dumps(self.known)
        if text in (self._saved, "{}"):
            return
        self._saved = text
        try:
            replace_private(self.path, text.encode())
        except OSError as exc:  # Such as a full disk.
            logger.warning("could not save what the agents offer: %s", exc)

    def options(self, harness: str) -> list[dict[str, Any]]:
        """Return an agent's models and other choices."""
        found: list[dict[str, Any]] = self.known.get(harness, {}).get("options", [])
        return found

    def keep(self, session: AgentSession, **offer: Any) -> None:
        """Remember what the agent of a flow offers."""
        self.known.setdefault(session.harness, {}).update(copy.deepcopy(offer))

    def show(self, session: AgentSession) -> None:
        """Give a flow what its agent offered last, with what was picked in this flow."""
        known = self.known.get(session.harness, {})
        session.options = [{**option, "current": session.picked.get(option["id"],
                                                                    option["current"])}
                           for option in self.options(session.harness)]
        session.commands = known.get("commands", [])
        session.images = known.get("images", False)
