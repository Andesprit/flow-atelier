"""The person's other computers that run Atelier too.

This server pairs with another one the way a phone does, and follows its flows, so that a page
here shows them beside its own. To open one, the browser gets a pass that pairs it as the same
device, and from then on talks to that computer by itself.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import math
import re
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path, PureWindowsPath
from typing import Any
from urllib.parse import quote, urlsplit

from flow_atelier.services.api.phone import COOKIE, FIRST_PORT, Phone, computer_name
from flow_atelier.services.executor.login_files import replace_private
from flow_atelier.services.workspace.hub import Page

logger = logging.getLogger(__name__)

# How long to wait before each new try to reach a computer.
AGAIN = (1, 2, 5, 10, 20)
# News of the same moment goes to the pages together.
TELL_SECONDS = 0.2
WAIT_SECONDS = 8
# How many flows of a computer the pages show, and how many are kept to choose from.
MOST = 200
KEPT = 5_000
# The largest message and the largest answer taken from another computer.
MESSAGE_BYTES = 16_000_000
ANSWER_BYTES = 1_000_000
STATES = ("working", "blocked", "failed", "done", "idle", "ended")


class Unreachable(Exception):
    """A computer does not answer, or does not let this one in."""


class Computers:
    """The other computers, and what goes on there while a page here looks.

    :param path: where they are saved, each with the key it gave this computer.
    :param phone: the devices paired with this computer, to know it from the others.
    """

    def __init__(self, path: Path, phone: Phone) -> None:
        self.path, self.phone = path, phone
        self.known: dict[str, dict[str, Any]] = {}
        self._states: dict[str, str] = {}
        self._flows: dict[str, dict[str, dict[str, Any]]] = {}
        self._followers: dict[str, asyncio.Task[None]] = {}
        self._pages: set[Page] = set()
        self._telling: asyncio.TimerHandle | None = None
        try:
            self.known = {one["id"]: one for one in json.loads(path.read_text(encoding="utf-8"))}
        except FileNotFoundError:
            pass
        except (OSError, ValueError, KeyError, TypeError) as exc:
            logger.warning("could not read the other computers in %s: %s", path, exc)

    def _save(self) -> None:
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        replace_private(self.path, json.dumps([*self.known.values()]).encode())

    # --- Which ones -----------------------------------------------------------------

    async def add(self, address: str, code: str) -> dict[str, Any]:
        """Pair with the Atelier at an address, or at the link its page shows.

        :raises Unreachable: when it is not there, or the code is wrong.
        """
        url, in_link = _read(address)
        answer, said = await self._ask(url, "POST", "/phone/pair", json={
            "code": code.strip() or in_link, "name": f"Atelier on {computer_name()}"})
        if answer.status_code != 200 or not (key := answer.cookies.get(COOKIE)):
            raise Unreachable(str(said.get("detail") or "This is no address of Atelier"))
        if itself := self.phone.device_of(key):
            self.phone.forget(itself["id"])
            raise Unreachable("This is the address of this computer. Use the one that Atelier "
                              "shows on the other computer.")
        # Paired again, such as at a new address after the old one was lost.
        name = str(said.get("computer") or urlsplit(url).hostname)[:80]
        same = next((one for one in self.known.values() if one["url"] == url), None)
        if same:
            await self._leave(same)
        one = {"name": name, **(same or {"id": secrets.token_hex(6)}), "url": url, "key": key}
        self.known[one["id"]] = one
        self._save()
        self._stop(one["id"])
        self._follow()
        self._tell()
        return self._view(one)

    def rename(self, id: str, name: str) -> None:
        """Give a computer another name here."""
        self.known[id]["name"] = name.strip()[:80] or self.known[id]["name"]
        self._save()
        self._tell()

    async def remove(self, id: str) -> None:
        """Forget a computer, and let it forget this one when it can be reached."""
        one = self.known.pop(id)
        self._save()
        self._stop(id)
        self._states.pop(id, None)
        self._flows.pop(id, None)
        self._tell()
        await self._leave(one)

    async def _leave(self, one: dict[str, Any]) -> None:
        with contextlib.suppress(Unreachable):
            await self._ask(one["url"], "DELETE", "/phone/me", key=one["key"])

    async def way(self, id: str, flow: str | None) -> str:
        """Return an address that opens a computer's page in this browser, once.

        :param flow: the flow to show there.
        """
        one = self.known[id]
        answer, said = await self._ask(one["url"], "POST", "/phone/pass", key=one["key"])
        if answer.status_code == 401:
            raise Unreachable(f"{one['name']} no longer knows this computer. Remove it from the "
                              "list and connect it again.")
        to = "/work" + (f"/flow/{quote(flow, safe='')}" if flow else "")
        if not (ticket := said.get("pass")):
            raise Unreachable(f"{one['name']} runs an Atelier that is too old for this.")
        return f"{one['url']}/pair?to={quote(to, safe='')}#pass={quote(str(ticket))}"

    async def _ask(self, url: str, method: str, path: str, key: str = "",
                   **more: Any) -> tuple[Any, dict[str, Any]]:
        """Return a computer's answer, with what it says."""
        import httpx

        cookie = {"Cookie": f"{COOKIE}={key}"} if key else None
        body = b""
        try:
            async with (httpx.AsyncClient(timeout=WAIT_SECONDS, trust_env=False) as client,
                        client.stream(method, url + path, headers=cookie, **more) as answer):
                async for part in answer.aiter_bytes():
                    body += part
                    if len(body) > ANSWER_BYTES:
                        raise Unreachable(f"There is something else than Atelier at {url}")
        except (httpx.HTTPError, httpx.InvalidURL) as exc:
            raise Unreachable(f"Nothing answers at {url}. Is that computer awake, on the same "
                              "network, and is phone access on there?") from exc
        said = None
        with contextlib.suppress(ValueError):
            said = json.loads(body)
        return answer, said if isinstance(said, dict) else {}

    # --- What goes on there ------------------------------------------------------------

    def _view(self, one: dict[str, Any]) -> dict[str, Any]:
        flows = sorted(self._flows.get(one["id"], {}).values(),
                       key=lambda flow: -(flow["updated_at"] or 0))[:MOST]
        return {"id": one["id"], "name": one["name"], "url": one["url"],
                "state": self._states.get(one["id"], "connecting"), "flows": flows}

    def news(self) -> dict[str, Any]:
        """Describe every computer for the pages."""
        return {"type": "computers", "computers": [self._view(o) for o in self.known.values()]}

    def _tell(self) -> None:
        if self._telling is None:
            self._telling = asyncio.get_running_loop().call_later(TELL_SECONDS, self._tell_now)

    def _tell_now(self) -> None:
        self._telling, news = None, self.news()
        for page in self._pages:
            page.push(news)

    @contextmanager
    def looked_at(self, page: Page) -> Iterator[None]:
        """Follow the computers for as long as some page here shows them."""
        self._pages.add(page)
        try:
            self._follow()
            page.push(self.news())
            yield
        finally:
            self._pages.discard(page)
            if not self._pages:
                self.stop()

    def _follow(self) -> None:
        for id in self.known if self._pages else ():
            if id not in self._followers:
                self._followers[id] = asyncio.create_task(self._keep(id))

    def _stop(self, id: str) -> None:
        if task := self._followers.pop(id, None):
            task.cancel()

    def stop(self) -> None:
        """Hang up on every computer."""
        for id in [*self._followers]:
            self._stop(id)

    def _set(self, id: str, state: str) -> None:
        if self._states.get(id) != state:
            self._states[id] = state
            self._tell()

    async def _keep(self, id: str) -> None:
        """Stay connected to a computer, however often it goes to sleep."""
        tries = 0
        while True:
            try:
                await self._listen(id)
            except PermissionError:
                self._set(id, "refused")
                return
            except Exception as exc:  # A computer that is off fails in many ways.
                logger.debug("lost %s: %s", id, exc)
            if self._states.get(id) == "open":
                tries = 0
            self._set(id, "away")
            await asyncio.sleep(AGAIN[min(tries, len(AGAIN) - 1)])
            tries += 1

    async def _listen(self, id: str) -> None:
        from websockets.asyncio.client import connect
        from websockets.exceptions import InvalidStatus

        class Straight(connect):
            """Goes only where the person said, and not on to a server of this computer."""

            def process_redirect(self, exc: Exception) -> Exception:
                return exc

        one = self.known[id]
        try:
            async with Straight(
                re.sub("^http", "ws", one["url"]) + "/ws/work", max_size=MESSAGE_BYTES, proxy=None,
                additional_headers={"Cookie": f"{COOKIE}={one['key']}"},
                open_timeout=WAIT_SECONDS,
            ) as there:
                async for said in there:
                    self._hear(id, json.loads(said))
        except InvalidStatus as exc:
            if exc.response.status_code in (401, 403):
                raise PermissionError from exc
            raise

    def _hear(self, id: str, said: dict[str, Any]) -> None:
        flows = self._flows.setdefault(id, {})
        before, kind = dict(flows), said.get("type")
        if kind == "sessions":
            flows.clear()
            self._set(id, "open")
        elif kind == "gone":
            flows.pop(str(said.get("session")), None)
        for told in (said["sessions"] if kind == "sessions" else
                     [said["session"]] if kind == "session" else ()):
            flow = _flow(told)
            flows.pop(flow["id"], None)
            if flow["id"] and flow["kind"] in ("agent", "run") and len(flows) < KEPT and not (
                told.get("archived") or told.get("snoozed")
            ):
                flows[flow["id"]] = flow
        if flows != before:
            self._tell()


def _flow(told: dict[str, Any]) -> dict[str, Any]:
    """Return what a page here shows of a flow there.

    That computer may run another version of Atelier, so nothing is taken as it comes.
    """
    def text(field: str) -> str:
        return str(told.get(field) or "")[:500]

    def number(field: str) -> float | None:
        value = told.get(field)
        return value if isinstance(value, int | float) and math.isfinite(value) else None

    state = text("state")
    return {
        "id": text("id"), "kind": text("kind"), "title": text("title") or "New flow",
        "state": state if state in STATES else "idle", "parent": text("parent") or None,
        "pinned": told.get("pinned") is True, "created_at": number("created_at"),
        "updated_at": number("updated_at"),
        # The name of its folder. This reads the paths of every system.
        "space": PureWindowsPath(text("was") or text("space")).name,
    }


def _read(address: str) -> tuple[str, str]:
    """Return the address of a server, and the code when the link has one."""
    address = address.strip()
    if "://" not in address:
        address = f"http://{address}"
    try:
        parts = urlsplit(address)
        port = parts.port
    except ValueError:
        parts = port = None
    if parts is None or parts.scheme not in ("http", "https") or not parts.hostname:
        raise Unreachable("This is no address. It looks like http://mac-mini.local:8470")
    host = f"[{parts.hostname}]" if ":" in parts.hostname else parts.hostname
    if port is None and parts.scheme == "http":
        port = FIRST_PORT
    return f"{parts.scheme}://{host}{f':{port}' if port else ''}", parts.fragment
