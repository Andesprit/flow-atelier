"""Tools with which an agent reaches the person: show something, ask for a secret, come back later.

They stand beside the ones for other flows in ``subflows.py``, and answer in the same way.
"""
from __future__ import annotations

import asyncio
import re
import shutil
import time
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from flow_atelier.services.executor.login_files import replace_private
from flow_atelier.services.workspace.agents import AgentSession
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.requests import WAKES, wakes
from flow_atelier.services.workspace.shown import MEDIA, PAGES, file_name

if TYPE_CHECKING:
    from flow_atelier.services.workspace.hub import Workspace

FILE_BYTES = 50_000_000
PAGE_TEXT = 1_000_000
# How long a secret stays in its file.
SECRET_SECONDS = 24 * 3600
PLANNED = 3
WEEK_MINUTES = 7 * 24 * 60


class Person:
    """What the agents of a workspace show, ask and plan.

    :param hub: the workspace.
    """

    def __init__(self, hub: Workspace) -> None:
        self.hub = hub
        self.secrets = hub.folder / "secrets"
        self._asking: dict[tuple[str, str, str], asyncio.Task[str]] = {}

    async def show(self, caller: AgentSession, path: str = "", html: str = "",
                   title: str = "") -> str:
        """Put a picture, a video, a PDF or a page in the conversation."""
        file = {"id": uuid4().hex, "name": ""}
        folder = self.hub.attached / file["id"]
        if html:
            if len(html) > PAGE_TEXT:
                raise WorkspaceError("A page can have up to a million characters")
            file["name"] = "page.html"
            folder.mkdir(mode=0o700, parents=True)
            (folder / file["name"]).write_text(html, encoding="utf-8")
        else:
            found = (Path(caller.space) / Path(path).expanduser()).resolve()
            if not path or not found.is_file():
                raise WorkspaceError(f"There is no file {path}")
            if found.suffix.lower() not in MEDIA | PAGES:
                raise WorkspaceError(f"{found.name} is not a picture, a sound, a video, a PDF or "
                                     "an HTML page. Name other files in your answer.")
            if found.stat().st_size > FILE_BYTES:
                raise WorkspaceError("A file can be up to 50 MB")
            file["name"] = file_name(found.name)
            folder.mkdir(mode=0o700, parents=True)
            await asyncio.to_thread(shutil.copyfile, found, folder / file["name"])
        caller._add("shown", text=title.strip()[:200], attached=[file])
        return "The person sees it in the conversation now. Do not repeat what it shows."

    # --- Secrets ----------------------------------------------------------------------

    async def ask_for_secret(self, caller: AgentSession, name: str, why: str,
                             seconds: float) -> str:
        """Ask the person for a key or a password, and return the file that has it."""
        if not re.fullmatch(r"[A-Za-z][\w-]{0,60}", name):
            raise WorkspaceError("Name the secret with letters, digits, - and _, such as API_KEY")
        if caller.turn is None:
            raise WorkspaceError("Ask while you work on a message")
        # What was asked in an earlier turn was settled when that one ended.
        turn = next(item["id"] for item in reversed(caller.items) if item["kind"] == "user")
        for old in [k for k in self._asking if k[0] == caller.id and k[1] != turn]:
            del self._asking[old]
        which = (caller.id, turn, name)
        asking = self._asking.get(which)
        if asking is None:
            asking = self._asking[which] = asyncio.create_task(self._ask(caller, name, why))
        done, _ = await asyncio.wait([asking], timeout=seconds)
        if not done:
            return ("The person has not answered yet. Call ask_for_secret again with the same "
                    "name to go on waiting, or do something else first.")
        self._asking.pop(which, None)
        return asking.result()

    async def _ask(self, caller: AgentSession, name: str, why: str) -> str:
        field = {"id": "value", "text": why, "label": name, "default": None, "type": "string",
                 "of": None, "secret": True, "required": True, "options": []}
        form = caller._add("form", text="", fields=[field], answer=None)
        given = await caller._answered(form["id"])
        caller._add("form", id=form["id"], answer=[("value", "(not kept)")] if given else [])
        caller._refresh()
        if not given:
            return ("The person did not give it. Go on without it, or say in your answer why you "
                    "need it.")
        folder = self.secrets / caller.id
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        replace_private(folder / name, str(given["value"]).encode())
        return (f"The person gave it. For a day it is in the file {folder / name}\n"
                "Read it from there inside the command that needs it, such as "
                f'"$(cat \'{folder / name}\')". Never print it, and never write it anywhere else.')

    def forget(self, chat: str) -> None:
        """Delete the secrets of a flow that is deleted."""
        shutil.rmtree(self.secrets / chat, ignore_errors=True)

    def tidy(self) -> None:
        """Delete the secrets that had their time."""
        for file in self.secrets.glob("*/*"):
            with suppress(OSError):
                if time.time() - file.stat().st_mtime > SECRET_SECONDS:
                    file.unlink()

    # --- Later ----------------------------------------------------------------------------

    async def write_later(self, caller: AgentSession, message: str, minutes: float) -> str:
        """Plan a message of an agent to itself."""
        if caller.parent:
            raise WorkspaceError("Finish with what you have. Only the flow that the person started "
                                 "can come back later.")
        if not 1 <= minutes <= WEEK_MINUTES:
            raise WorkspaceError("Choose a time between one minute and a week")
        mine = [p for p in self.hub.later.plans if p["chat"] == caller.id and p.get("by")]
        if len(mine) >= PLANNED:
            raise WorkspaceError(f"You have {PLANNED} messages planned already")
        if wakes(caller) >= WAKES:
            raise WorkspaceError(f"You went on {WAKES} times without a word from the person. Say "
                                 "where things are and end your turn; they decide what is next.")
        at = time.time() + minutes * 60
        now = time.strftime("%H:%M")
        text = f"(The agent planned this at {now}, as a note to itself.)\n\n{message.strip()}"
        self.hub.later.add({"text": text}, at, None, caller.id, by="agent")
        return (f"Planned for {time.strftime('%A %H:%M', time.localtime(at))}. End your turn when "
                "you have nothing else to do: the message starts your next one. The person sees "
                "the plan and can take it back.")


def tools(tool: Callable[..., dict[str, Any]]) -> list[dict[str, Any]]:
    """Return what an agent reads about these tools."""
    return [
        tool(
            "show",
            "Show the person a picture, a video, a PDF or a web page in the conversation itself. "
            "Use it for results that are better seen than told: a chart, a table with many "
            "numbers, a mock-up, a screenshot. Give either a file or the source of a page.",
            path={"type": "string", "description": "A file, from the folder you work in or by "
                  "its whole path."},
            html={"type": "string", "description":
                  "A complete HTML page, with its styles and data inside. It may load libraries "
                  "from the web, over https. It is as wide as the conversation, about 350 to 750 "
                  "pixels, and is read in light and dark themes, so set its own background."},
            title={"type": "string", "description": "A few words above it."},
        ),
        tool(
            "ask_for_secret",
            "Ask the person for a key, a token or a password that you need for a command. They "
            "type it in a private field, and you get the name of a file that has it. Never ask "
            "for a secret in the conversation.",
            needs=("name", "why"),
            name={"type": "string", "description": "What to call it, such as STRIPE_API_KEY."},
            why={"type": "string", "description":
                 "One sentence for the person: what it is for, and where they find it."},
        ),
        tool(
            "write_later",
            "Send yourself a message in this conversation after some time, to look at something "
            "again: a build, a deployment, an answer from someone. Your turn ends in the "
            "meantime. Do not use it for subflows, which tell you themselves when they end.",
            needs=("message", "minutes"),
            message={"type": "string", "description": "What to do then."},
            minutes={"type": "number", "description": "How many minutes from now."},
        ),
    ]
