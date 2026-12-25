"""Use this server from a phone, or from any other device the person pairs.

The normal address answers only on this computer and trusts whoever asks. Phones
come in through a second door: another port, open to the network, that lets
nobody past without the cookie a device gets when it is paired. A one-time code,
shown on this computer, pairs a device once.
"""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
from collections.abc import Awaitable, Callable, Coroutine, Iterator
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import uvicorn
from starlette.datastructures import Headers
from starlette.requests import HTTPConnection, Request
from starlette.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    RedirectResponse,
    Response,
)
from starlette.types import ASGIApp, Receive, Scope, Send

from flow_atelier.services.executor.login_files import replace_private

logger = logging.getLogger(__name__)

COOKIE = "atelier-phone"
# Set by the door on every request it lets through: the id of the paired device.
DEVICE = "atelier.device"
FIRST_PORT = 8470
PORTS = 20
UNUSED_SECONDS = 30 * 86_400
COOKIE_SECONDS = 400 * 86_400
CODE_SECONDS = 10 * 60
CODE_TRIES = 5
PASS_SECONDS = 60
# Without letters and digits that look alike.
CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
SEEN_SECONDS = 60
BODY_BYTES = 4096
# Where a link may lead once a browser is paired.
_INSIDE = re.compile(r"/work(/flow/[\w:.%-]+)?")
_STATIC = Path(__file__).resolve().parents[2] / "dist"
# What a browser fetches for the icon and the installed app, often without cookies.
_PUBLIC = {"/favicon.svg", "/manifest.webmanifest", "/pwa/icon-192.png", "/pwa/icon-512.png"}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class _Server(uvicorn.Server):
    """A server beside the main one, which alone answers Ctrl+C."""

    @contextlib.contextmanager
    def capture_signals(self) -> Iterator[None]:
        yield


def serve_beside(app: ASGIApp, door: socket.socket) -> tuple[uvicorn.Server, asyncio.Task[Any]]:
    """Answer on another port, for as long as the main server runs."""
    server = _Server(uvicorn.Config(
        app, interface="asgi3", lifespan="off", log_level="warning", access_log=False,
        proxy_headers=False, server_header=False, timeout_graceful_shutdown=1))
    return server, asyncio.create_task(server.serve(sockets=[door]))


def from_elsewhere(headers: Headers) -> bool:
    """Return whether another site's page asks, in a way that names no origin.

    Such a page can load any address as a picture or in a frame. It cannot read
    the answer, but the server would do the work. A person who follows a link
    from another site opens a page of their own, which is fine.
    """
    return (
        not headers.get("origin")
        and headers.get("sec-fetch-site") in ("cross-site", "same-site")
        and headers.get("sec-fetch-dest") != "document"
    )


def own_page(headers: Headers) -> bool:
    """Whether a request comes from a page of this server, or from no page."""
    origin = headers.get("origin")
    return not from_elsewhere(headers) and (not origin or urlsplit(origin).netloc in (
        headers.get("host"), headers.get("x-forwarded-host")))


class Phone:
    """The paired devices, and the door they come in through.

    :param path: where the devices are saved. Only hashes of their keys are.
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        self.app: ASGIApp | None = None
        # Says which device opened the preview that an address belongs to. A page in a
        # sandbox sends no cookies.
        self.previewed: Callable[[str, str | None], str | None] = lambda path, client: None
        # Told which device was unpaired.
        self.forgotten: Callable[[str], None] = lambda id: None
        self.on = False
        self.port: int | None = None
        self.devices: dict[str, dict[str, Any]] = {}
        self._code: dict[str, Any] | None = None
        # By a pass that works once: a device's key, and until when.
        self._passes: dict[str, tuple[str, float]] = {}
        self._live: dict[str, set[asyncio.Task[Any]]] = {}
        self._server: uvicorn.Server | None = None
        self._serving: asyncio.Task[Any] | None = None
        # What else to close when nobody may come in any more.
        self.shutting: list[Callable[[], Awaitable[None]]] = []
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            self.on, self.port = bool(saved["on"]), saved["port"]
            self.devices = {d["id"]: d for d in saved["devices"]}
        except FileNotFoundError:
            pass  # No phone was ever paired.
        except (OSError, ValueError, KeyError, TypeError) as exc:
            logger.warning("could not read the paired devices in %s: %s", path, exc)

    def _save(self) -> None:
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        replace_private(self.path, json.dumps(
            {"on": self.on, "port": self.port, "devices": [*self.devices.values()]}).encode())

    # --- The door -----------------------------------------------------------------

    @property
    def listening(self) -> bool:
        """Whether devices can reach this server now."""
        return self._serving is not None and not self._serving.done()

    async def resume(self) -> None:
        """Open the door again when it was open the last time."""
        if self.on and not self.listening:
            with contextlib.suppress(OSError):  # Another Atelier server has the port.
                await self._listen()

    async def open(self) -> None:
        """Let paired devices in, now and after each restart."""
        if not self.listening:
            await self._listen()
        self.on = True
        self._save()

    async def shut(self) -> None:
        """Let nobody in. The devices stay paired for the next time."""
        self.on, self._code = False, None
        self._save()
        await self.stop()

    async def _listen(self) -> None:
        door = self._bind()
        self.port = door.getsockname()[1]
        self._server, self._serving = serve_beside(self._door, door)

    def _bind(self) -> socket.socket:
        # A device remembers the address it was paired at, so the port stays the same.
        ports = ([self.port] if self.port and self.devices
                 else range(FIRST_PORT, FIRST_PORT + PORTS))
        for port in ports:
            try:
                return socket.create_server(("", port))
            except OSError as exc:
                last = exc
        raise last

    async def stop(self) -> None:
        """Close the door for as long as this server runs."""
        for id in list(self._live):
            self._drop(id)
        for close in self.shutting:
            await close()
        if self._server and self._serving:
            self._server.should_exit = True
            await asyncio.wait([self._serving], timeout=5)
            self._serving.cancel()
        self._server = self._serving = None

    # --- Pairing ---------------------------------------------------------------------

    def new_code(self) -> dict[str, Any]:
        """Return a code that pairs one device in the next minutes."""
        self._code = {
            "code": "".join(secrets.choice(CODE_LETTERS) for _ in range(8)),
            "until": time.time() + CODE_SECONDS, "tries": CODE_TRIES,
        }
        return {"code": self._code["code"], "until": self._code["until"]}

    @property
    def code(self) -> dict[str, Any] | None:
        """The code that still pairs a device, if any."""
        if self._code and (self._code["until"] < time.time() or self._code["tries"] <= 0):
            self._code = None
        return self._code

    def _pair(self, given: str, name: str) -> str | None:
        """Return a new device's key when the code is right. A code works once."""
        code = self.code
        if code is None:
            return None
        plain = re.sub(r"[^A-Z0-9]", "", given.upper())
        if not secrets.compare_digest(plain.encode(), code["code"].encode()):
            code["tries"] -= 1
            return None
        self._code = None
        key, now = secrets.token_urlsafe(32), time.time()
        id = secrets.token_hex(8)
        self.devices[id] = {"id": id, "name": name.strip()[:80] or "Phone", "key": _hash(key),
                            "created": now, "seen": now}
        self._save()
        return key

    def new_pass(self, key: str) -> str:
        """Return what lets a browser in as the device with this key, once and soon."""
        now = time.time()
        self._passes = {p: kept for p, kept in self._passes.items() if kept[1] > now}
        self._passes[given := secrets.token_urlsafe(32)] = (key, now + PASS_SECONDS)
        return given

    def forget(self, id: str) -> None:
        """Unpair a device and end what it has open."""
        if self.devices.pop(id, None):
            self._save()
            self.forgotten(id)
        self._drop(id)

    def _drop(self, id: str) -> None:
        for task in self._live.pop(id, set()):
            task.cancel()

    def device_of(self, key: str) -> dict[str, Any] | None:
        """Return the device that a key belongs to."""
        hashed = _hash(key)
        return next((d for d in self.devices.values()
                     if secrets.compare_digest(d["key"], hashed)), None)

    def _device(self, scope: Scope) -> dict[str, Any] | None:
        """Return the paired device a request comes from."""
        if not (given := HTTPConnection(scope).cookies.get(COOKIE)):
            return None
        if (device := self.device_of(given)) is None:
            return None
        now = time.time()
        if now - device["seen"] > UNUSED_SECONDS:
            self.forget(device["id"])
            return None
        if now - device["seen"] > SEEN_SECONDS:
            device["seen"] = now
            self._save()
        return device

    def view(self) -> dict[str, Any]:
        """Describe the devices for the page on this computer."""
        return {
            "on": self.listening, "port": self.port,
            "devices": [{**{n: d[n] for n in ("id", "name", "created", "seen")},
                         "connected": bool(self._live.get(d["id"]))}
                        for d in sorted(self.devices.values(), key=lambda d: -d["seen"])],
        }

    # --- Requests ----------------------------------------------------------------------

    async def _door(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Let a paired device through to the server, and show anyone else the pairing page."""
        assert self.app is not None
        headers = Headers(scope=scope)
        client = (scope.get("client") or [None])[0]
        if scope["type"] == "http" and (
                opener := self.previewed(scope["path"], client)) in self.devices:
            scope[DEVICE] = opener
            return await self.app(scope, receive, send)
        if not own_page(headers):
            return await self._refuse(scope, receive, send, 403, "Origin not allowed")
        device = self._device(scope)
        if device is None:
            return await self._stranger(scope, receive, send, headers)
        if scope["path"] == "/pair":  # Paired before.
            to = Request(scope).query_params.get("to", "")
            # With an empty end, or the browser would keep the pass in the address.
            return await RedirectResponse((to if _INSIDE.fullmatch(to) else "/") + "#")(
                scope, receive, send)
        scope[DEVICE] = device["id"]
        if scope["type"] == "http":
            return await self.app(scope, receive, send)
        await self.while_paired(device["id"], self.app(scope, receive, send), send)

    async def while_paired(self, id: str, work: Coroutine[Any, Any, None], send: Send) -> None:
        """Do what a device asked for, and end it when the device is unpaired."""
        task = asyncio.ensure_future(work)
        live = self._live.setdefault(id, set())
        live.add(task)
        try:
            await task
        except asyncio.CancelledError:
            with contextlib.suppress(Exception):
                await send({"type": "websocket.close", "code": 4401})
        finally:
            live.discard(task)

    async def _refuse(self, scope: Scope, receive: Receive, send: Send, status: int,
                      why: str) -> None:
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        await JSONResponse({"detail": why}, status, headers={"X-Atelier-Pair": "1"})(
            scope, receive, send)

    async def _stranger(self, scope: Scope, receive: Receive, send: Send,
                        headers: Headers) -> None:
        path, method = scope["path"], scope.get("method")
        if scope["type"] == "http" and method == "GET" and path in _PUBLIC:
            return await FileResponse(_STATIC / path.lstrip("/"))(scope, receive, send)
        if scope["type"] == "http" and method == "GET" and "text/html" in headers.get("accept", ""):
            return await _page()(scope, receive, send)
        if (method, path) == ("POST", "/phone/pair"):
            return await (await self._answer(scope, receive, headers))(scope, receive, send)
        await self._refuse(scope, receive, send, 401, "This device is not paired")

    async def _answer(self, scope: Scope, receive: Receive, headers: Headers) -> Response:
        """Pair the device that sends the right code."""
        body = b""
        async for part in Request(scope, receive).stream():
            body += part
            if len(body) > BODY_BYTES:
                return JSONResponse({"detail": "This is no code"}, 413)
        try:
            given = json.loads(body)
            if ticket := given.get("pass"):
                key, until = self._passes.pop(str(ticket), ("", 0.0))
                if until < time.time() or self.device_of(key) is None:
                    return JSONResponse({"detail": "This link is over. Open it again from "
                                         "Atelier on your computer."}, 403)
                return self._welcome(key, scope, headers)
            code, name = str(given["code"])[:40], str(given.get("name") or "")
        except (ValueError, KeyError, TypeError, AttributeError):
            return JSONResponse({"detail": "Send the code"}, 422)
        if self.code is None:
            return JSONResponse(
                {"detail": "This code is over. Make a new one on your computer."}, 403)
        key = self._pair(code, name)
        if key is None:
            return JSONResponse({"detail": "This code is not right." if self.code else
                                 "Too many wrong tries. Make a new code on your computer."}, 403)
        return self._welcome(key, scope, headers)

    def _welcome(self, key: str, scope: Scope, headers: Headers) -> Response:
        answer = JSONResponse({"paired": True, "computer": computer_name()})
        answer.set_cookie(
            COOKIE, key, max_age=COOKIE_SECONDS, httponly=True, samesite="lax",
            secure=headers.get("x-forwarded-proto") == "https" or scope["scheme"] == "https")
        return answer


# --- Where a phone finds this computer ------------------------------------------------------


def computer_name() -> str:
    """Return what the person calls this computer."""
    return (sys.platform == "darwin" and _run("scutil", "--get", "ComputerName").strip()
            or socket.gethostname().removesuffix(".local"))


def _run(*command: str) -> str:
    try:
        # Tailscale writes UTF-8, also where the console of Windows has another code page.
        return subprocess.run(command, capture_output=True, encoding="utf-8", errors="replace",
                              timeout=3).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def _numbers() -> list[str]:
    """Return this computer's IPv4 addresses on networks, the main one first."""
    listed = _run("ip", "-4", "addr") if shutil.which("ip") else _run("ifconfig")
    found = re.findall(r"inet (\d+\.\d+\.\d+\.\d+)", listed)
    with contextlib.suppress(OSError), socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.connect(("10.255.255.255", 1))  # Sends nothing: it only picks the network.
        found.insert(0, probe.getsockname()[0])
    return [n for n in dict.fromkeys(found) if not n.startswith(("127.", "169.254.", "0."))]


def _in_tailnet(number: str) -> bool:
    first, second = map(int, number.split(".")[:2])
    return first == 100 and 64 <= second < 128


def _tailscale() -> str | None:
    places = ("/Applications/Tailscale.app/Contents/MacOS/Tailscale",)
    return shutil.which("tailscale") or next((p for p in places if Path(p).exists()), None)


def addresses(port: int) -> dict[str, Any]:
    """Return the addresses a phone can use, the best one for most people first.

    ``secure`` marks those where a browser allows notifications.
    """
    found: list[dict[str, Any]] = []
    command = _tailscale()
    if command:
        name = ""
        with contextlib.suppress(ValueError, KeyError, AttributeError):
            name = json.loads(_run(command, "status", "--json"))["Self"]["DNSName"].rstrip(".")
        served = _run(command, "serve", "status", "--json")
        if name and re.search(rf"(?:127\.0\.0\.1|localhost):{port}\b", served):
            found.append({"url": f"https://{name}", "where": "tailscale", "secure": True})
        elif name:
            found.append({"url": f"http://{name}:{port}", "where": "tailscale", "secure": False})
    numbers = _numbers()
    if sys.platform == "darwin" and (host := _run("scutil", "--get", "LocalHostName").strip()):
        # Stays the same when the router gives this computer another number.
        found.append({"url": f"http://{host}.local:{port}", "where": "name", "secure": False})
    found += [{"url": f"http://{n}:{port}", "secure": False,
               "where": "tailscale" if _in_tailnet(n) else "network"} for n in numbers]
    return {"addresses": found, "tailscale": bool(command)}


# --- The page a device sees before it is paired ------------------------------------------------


def _page() -> HTMLResponse:
    nonce = secrets.token_urlsafe(16)
    html = (_STATIC / "pair.html").read_text(encoding="utf-8")
    return HTMLResponse(html.replace("NONCE", nonce), headers={
        "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": (
            f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
            "connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; "
            "form-action 'none'; frame-ancestors 'none'"),
    })
