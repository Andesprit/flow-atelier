"""Show a site that runs on this computer on a paired phone, or with ways to point at it.

``localhost`` on a phone is the phone. So each site gets a port of its own, open to the
network, that lets paired devices alone through and asks the site as this computer would.
The port is what keeps a site's scripts apart from Atelier's page.

Each page also gets a script of ours, ``point.js``. It tells the pane around the page where
the page is and what went wrong in it, and lets the person point at something in it. The
computer itself opens a site this way only to point at it, through ports of its own that
answer nobody else.
"""
from __future__ import annotations

import asyncio
import contextlib
import os
import re
import secrets
import shutil
import socket
import subprocess
from collections.abc import AsyncIterator, Iterable, Iterator
from functools import partial
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode

import uvicorn
from starlette.datastructures import Headers
from starlette.requests import HTTPConnection, Request
from starlette.responses import (
    FileResponse,
    HTMLResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from starlette.types import Receive, Scope, Send

from flow_atelier.services.api.phone import Phone, own_page, serve_beside

COOKIE = "atelier-site"
FIRST_PORT = 8500
PORTS = 20
# Whose key a page on this computer has.
_HERE = "here"
_POINT = "/atelier-point.js"
_SCRIPT = Path(__file__).with_name("point.js")
_HEAD = re.compile(rb"<head(?:\s[^>]*)?>", re.IGNORECASE)
_TOP = re.compile(rb"\s*(?:<!doctype[^>]*>\s*)?(?:<html[^>]*>)?", re.IGNORECASE)
# Between two servers, not between the browser and the site.
_HOP = {"connection", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding",
        "upgrade"}


class Sites:
    """The local sites that paired devices look at.

    :param phone: knows the paired devices.
    """

    def __init__(self, phone: Phone) -> None:
        self.phone = phone
        phone.shutting.append(self._stop_away)
        self._keys: dict[str, str] = {}
        # By the site's port, and whether the door is for this computer alone.
        self._doors: dict[tuple[int, bool], tuple[int, uvicorn.Server, asyncio.Task[Any]]] = {}
        self._client: Any = None

    async def open(self, site: int, device: str | None) -> dict[str, Any]:
        """Return where a device finds a local site, and the key that lets it in there.

        :param site: the port the site has on this computer.
        :param device: the paired device that asks, or ``None`` for this computer.
        """
        inside, device = device is None, device or _HERE
        if site in {self.phone.port, *(door for door, _, _ in self._doors.values())}:
            raise ValueError("Atelier itself uses this port")
        if (site, inside) not in self._doors or self._doors[site, inside][2].done():
            door = self._bind(inside)
            server, task = serve_beside(partial(self._serve, site, inside), door)
            self._doors[site, inside] = (door.getsockname()[1], server, task)
        key = next((k for k, owner in self._keys.items() if owner == device), None)
        if key is None:
            self._keys[key := secrets.token_urlsafe(32)] = device
        return {"port": self._doors[site, inside][0], "key": key}

    def _bind(self, inside: bool) -> socket.socket:
        first = FIRST_PORT + PORTS * inside
        for port in range(first, first + PORTS):
            with contextlib.suppress(OSError):
                return socket.create_server(("127.0.0.1" if inside else "", port))
        raise OSError(f"Ports {first} to {first + PORTS - 1} are all in use")

    def _known(self, key: str | None, inside: bool) -> str | None:
        """Return the device that a key belongs to, if it may come in at this door."""
        device = self._keys.get(key or "")
        return device if device == _HERE and inside or device in self.phone.devices else None

    async def _stop_away(self) -> None:
        """Close the ports that are open to the network."""
        self._keys = {key: owner for key, owner in self._keys.items() if owner == _HERE}
        await self._close([which for which in self._doors if not which[1]])

    async def stop(self) -> None:
        """Close every site's port."""
        self._keys.clear()
        await self._close([*self._doors])

    async def _close(self, which: list[tuple[int, bool]]) -> None:
        doors = [self._doors.pop(one) for one in which]
        for _, server, _ in doors:
            server.should_exit = True
        if doors:
            await asyncio.wait([task for _, _, task in doors], timeout=5)
        for _, _, task in doors:
            task.cancel()
        if self._client and not self._doors:
            await self._client.aclose()
            self._client = None

    # --- Requests -------------------------------------------------------------------

    async def _serve(self, site: int, inside: bool, scope: Scope, receive: Receive,
                     send: Send) -> None:
        """Let a device with a key through to the site."""
        web = scope["type"] == "http"
        query = parse_qsl(scope["query_string"].decode("latin-1"), keep_blank_values=True)
        given = dict(query).get(COOKIE)
        if web and self._known(given, inside):
            rest = urlencode([(name, value) for name, value in query if name != COOKIE])
            # Not //host, which a browser takes for another address.
            path = "/" + scope["raw_path"].decode("latin-1").lstrip("/")
            answer: Response = RedirectResponse(path + (f"?{rest}" if rest else ""), 303)
            answer.set_cookie(COOKIE, str(given), httponly=True, samesite="lax")
            answer.headers["Cache-Control"] = "no-store"
            return await answer(scope, receive, send)
        device = self._known(HTTPConnection(scope).cookies.get(COOKIE), inside)
        if device is None or not (web or own_page(Headers(scope=scope))):
            if web:
                return await _says("Open this site from Atelier on this device.", 401)(
                    scope, receive, send)
            return await send({"type": "websocket.close", "code": 1008})
        if web and scope["path"] == _POINT:
            return await FileResponse(_SCRIPT, headers={"Cache-Control": "no-cache"})(
                scope, receive, send)
        work = self._ask if web else self._relay
        await self.phone.while_paired(device, work(site, scope, receive, send), send)

    async def _ask(self, site: int, scope: Scope, receive: Receive, send: Send) -> None:
        import httpx

        if self._client is None:
            self._client = httpx.AsyncClient(
                trust_env=False, limits=httpx.Limits(max_connections=None))
        request = Request(scope, receive)
        path = scope["raw_path"] + (b"?" + scope["query_string"] if scope["query_string"] else b"")
        has_body = {"content-length", "transfer-encoding"} & set(request.headers)
        # A page, which gets our script, and not something a page asks for.
        page = request.method == "GET" and "text/html" in request.headers.get("accept", "")
        headers = [*_sent(scope, site)]
        if page:
            headers = [one for one in headers if one[0] != b"accept-encoding"]
            headers.append((b"accept-encoding", b"identity"))
        try:
            answer = await self._client.send(httpx.Request(
                scope["method"], httpx.URL(f"http://localhost:{site}", raw_path=path),
                headers=headers, content=request.stream() if has_body else None,
            ), stream=True)
        except httpx.TransportError:
            # A server often starts a moment after its page is opened.
            return await _says(f"Nothing answers at port {site} on your computer. This page "
                               "opens when the site starts.", 502, again=True)(
                scope, receive, send)
        try:
            here = request.headers.get("host", "")
            received = [*_received(answer.headers.multi_items(), site, here)]
            body = answer.aiter_raw()
            if (page and answer.headers.get("content-type", "").startswith("text/html")
                    and "content-encoding" not in answer.headers and answer.status_code != 304):
                body, received = _with_script(body, received)
            passed = StreamingResponse(body, answer.status_code)
            passed.raw_headers = received
            await passed(scope, receive, send)
        finally:
            await answer.aclose()

    async def _relay(self, site: int, scope: Scope, receive: Receive, send: Send) -> None:
        from websockets.asyncio.client import connect
        from websockets.exceptions import WebSocketException

        await receive()  # It asks to connect.
        headers = {name.decode("latin-1"): value.decode("latin-1")
                   for name, value in _sent(scope, site)}
        path = scope["raw_path"].decode("latin-1")
        query = scope["query_string"].decode("latin-1")
        try:
            async with connect(
                f"ws://localhost:{site}{path}{'?' + query if query else ''}",
                origin=headers.get("origin"),  # type: ignore[arg-type]
                subprotocols=scope.get("subprotocols") or None,
                additional_headers={k: v for k, v in headers.items() if k == "cookie"},
                compression=None, max_size=None, proxy=None, ping_interval=None,
            ) as there:
                await send({"type": "websocket.accept", "subprotocol": there.subprotocol})

                async def up() -> None:
                    while (said := await receive())["type"] == "websocket.receive":
                        text = said.get("text")
                        await there.send(said["bytes"] if text is None else text)

                async def down() -> None:
                    async for said in there:
                        kind = "text" if isinstance(said, str) else "bytes"
                        await send({"type": "websocket.send", kind: said})

                ways = [asyncio.create_task(up()), asyncio.create_task(down())]
                try:
                    await asyncio.wait(ways, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for way in ways:
                        way.cancel()
                    await asyncio.gather(*ways, return_exceptions=True)
        except (OSError, WebSocketException, TimeoutError):
            pass
        with contextlib.suppress(Exception):  # The phone may have closed it.
            await send({"type": "websocket.close"})


def _sent(scope: Scope, site: int) -> Iterator[tuple[bytes, bytes]]:
    """Return a request's headers as a browser on this computer would send them."""
    here = Headers(scope=scope).get("host", "").encode("latin-1")
    there = f"localhost:{site}".encode()
    yield b"host", there
    for name, value in scope["headers"]:
        if name.decode("latin-1") in _HOP or name == b"host":
            continue
        if name == b"cookie":
            value = b"; ".join(one for one in value.split(b"; ") if not one.startswith(b"atelier-"))
            if not value:
                continue
        elif name in (b"origin", b"referer"):
            value = re.sub(rb"^https?://" + re.escape(here), b"http://" + there, value)
        yield name, value


def _received(headers: list[tuple[str, str]], site: int,
              here: str) -> Iterator[tuple[bytes, bytes]]:
    """Return a site's headers as they are right for a browser on another device."""
    for name, value in headers:
        # The site says who may show it, and means its own address.
        if name in _HOP or name == "x-frame-options":
            continue
        if name == "location":
            value = re.sub(rf"^https?://(localhost|127\.0\.0\.1|\[::1\]):{site}(?=/|$)",
                           f"http://{here}", value)
        elif name == "set-cookie":
            if value.startswith("atelier-"):
                continue
            value = re.sub(r";\s*domain=[^;]*", "", value, flags=re.IGNORECASE)
        yield name.encode("latin-1"), value.encode("latin-1")


def _with_script(body: AsyncIterator[bytes], headers: list[tuple[bytes, bytes]],
                 ) -> tuple[AsyncIterator[bytes], list[tuple[bytes, bytes]]]:
    """Put our script first in a page, and let the page's own rules allow it."""
    nonce, kept = b"", []
    for name, value in headers:
        if name == b"content-security-policy":
            if known := re.search(rb"'nonce-([^']+)'", value):
                nonce = b' nonce="' + known[1] + b'"'
            # The pane is no page that the site knows, and the script is from its address.
            value = re.sub(rb"frame-ancestors[^;]*;?", b"", value)
            value = re.sub(rb"(script-src(?:-elem)?)(?= )", rb"\1 'self'", value).replace(
                b"'self' 'none'", b"'self'")
        # The length is another one now.
        if name != b"content-length":
            kept.append((name, value))
    script = b'<script src="' + _POINT.encode() + b'"' + nonce + b"></script>"

    async def whole() -> AsyncIterator[bytes]:
        start, done = b"", False
        async for part in body:
            if done:
                yield part
                continue
            start += part
            found = _HEAD.search(start)
            if found or len(start) > 65536:
                at = found.end() if found else 0
                yield start[:at] + script + start[at:]
                done = True
        if not done:
            found = _TOP.match(start)
            at = found.end() if found else 0
            yield start[:at] + script + start[at:]

    return whole(), kept


def _says(text: str, status: int, again: bool = False) -> HTMLResponse:
    refresh = '<meta http-equiv="refresh" content="2">' if again else ""
    return HTMLResponse(
        f'<!doctype html><meta name="viewport" content="width=device-width">{refresh}'
        f'<p style="font: 16px system-ui; margin: 2rem; color: #555">{text}</p>',
        status, headers={"Cache-Control": "no-store"})


# --- What runs here -------------------------------------------------------------------------


def running(folders: Iterable[str]) -> list[dict[str, Any]]:
    """Return the servers that were started in these folders, by port."""
    lsof = shutil.which("lsof") or shutil.which("lsof", path="/usr/sbin")
    if lsof is None:
        return []

    def ask(*about: str) -> Iterator[tuple[str, dict[str, list[str]]]]:
        """Return each process with the fields that lsof tells of it."""
        try:
            said = subprocess.run([lsof, "-nP", "-w", "-a", *about], capture_output=True,
                                  text=True, timeout=5).stdout
        except (OSError, subprocess.SubprocessError):
            return
        for part in re.split(r"^p", said, flags=re.MULTILINE)[1:]:
            pid, *lines = part.splitlines()
            fields: dict[str, list[str]] = {}
            for line in lines:
                fields.setdefault(line[:1], []).append(line[1:])
            yield pid, fields

    servers = dict(ask("-iTCP", "-sTCP:LISTEN", "-Fpcn"))
    servers.pop(str(os.getpid()), None)
    if not servers:
        return []
    found: dict[int, dict[str, Any]] = {}
    for pid, fields in ask("-d", "cwd", "-p", ",".join(servers), "-Fpn"):
        folder = (fields.get("n") or [""])[0]
        root = next((root for root in sorted(folders, key=len, reverse=True)
                     if Path(folder).is_relative_to(root)), None)
        if root is None:
            continue
        for name in servers[pid].get("n", []):
            host, _, port = name.rpartition(":")
            if port.isdigit() and host in ("*", "127.0.0.1", "[::1]", "0.0.0.0", "[::]"):
                found[int(port)] = {
                    "port": int(port), "pid": int(pid),
                    "name": (servers[pid].get("c") or ["server"])[0],
                    "folder": Path(folder).relative_to(root).as_posix().removeprefix("."),
                    "space": root,
                }
    return [found[port] for port in sorted(found)]
