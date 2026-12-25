"""FastAPI app factory.

Builds a FastAPI instance bound to a single :class:`Atelier` facade.
Routes are mounted from :mod:`flow_atelier.routes`. Business logic lives on the
facade; routes do at most: validate → call facade → serialize.
"""
from __future__ import annotations

import gzip
import hashlib
import mimetypes
import re
import secrets
from collections.abc import Iterable
from contextlib import asynccontextmanager, nullcontext
from functools import cache
from importlib.util import find_spec
from pathlib import Path
from urllib.parse import urlsplit

from anyio import Lock, create_task_group
from fastapi import Depends, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers, MutableHeaders
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from flow_atelier import __version__
from flow_atelier.core.atelier import Atelier
from flow_atelier.services.api.awake import can_stay_awake, stay_awake
from flow_atelier.services.api.base import (
    SESSION_COOKIE,
    ApiServerBase,
    origin_permitted,
    require_token,
)
from flow_atelier.services.api.computers import Computers
from flow_atelier.services.api.phone import DEVICE, Phone, from_elsewhere
from flow_atelier.services.api.run_inputs import RunInputs
from flow_atelier.services.api.server_runs import ServerRuns
from flow_atelier.services.api.sites import Sites
from flow_atelier.services.api.ws_manager import WebSocketBroker
from flow_atelier.services.at_login import AtLogin
from flow_atelier.services.store.events import AmbiguousFlowId, RunRecordError
from flow_atelier.services.store.retention import daily_cleanup
from flow_atelier.services.web_push import WebPush
from flow_atelier.services.workspace.hub import Workspace
from flow_atelier.services.workspace.shown import PAGE

# Windows reads the type from its registry, where another program may have changed it.
mimetypes.add_type("text/javascript", ".js")

# Bundled SPA assets. Lives inside the package (flow_atelier/dist/) so it ships
# in the wheel and is found both from a source checkout and an installed wheel.
_STATIC_DIR = Path(__file__).resolve().parents[2] / "dist"

# Host header values that legitimately reach a loopback-bound server. CORS
# alone cannot defend this API: in a DNS-rebinding attack the attacker's page
# resolves its *own* hostname to 127.0.0.1, so the browser treats the request
# as same-origin and never sends an Origin the CORS layer could reject. Pinning
# Host is what actually closes it — without this, any page a user visits while
# `atelier serve` runs can POST /tasks/run and execute shell commands.
LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"]


def _header_host(raw: str) -> str:
    """Extract the hostname from a ``Host`` header value.

    Strips the port and, for IPv6 literals, the surrounding brackets:
    ``[::1]:8000`` -> ``::1``.

    :param raw: raw ``Host`` header value, possibly empty.
    :returns: the lowercased hostname, or ``""`` when unparseable.
    """
    try:
        return (urlsplit(f"//{raw}").hostname or "").lower()
    except ValueError:
        return ""


class HostHeaderMiddleware:
    """Reject requests whose ``Host`` header is not explicitly allowed.

    Stands in for Starlette's ``TrustedHostMiddleware``, which parses the
    header as ``host.split(":")[0]``. That turns ``[::1]:8000`` into ``[``,
    so an IPv6 loopback entry can never match and the server answers every
    request to ``http://[::1]:port`` with ``400 Invalid host header`` —
    including the WebSocket the UI depends on. :func:`urlsplit` handles the
    bracketed form, and does not depend on a quirk of the installed
    Starlette.

    A rejected WebSocket is closed with a policy-violation code rather than
    handed an HTTP response, which is not valid on a ``websocket`` scope.
    """

    def __init__(self, app: ASGIApp, allowed_hosts: Iterable[str],
                 api_token: str | None = None) -> None:
        """Wrap ``app``, admitting only ``allowed_hosts``.

        :param app: the downstream ASGI application.
        :param allowed_hosts: accepted hostnames; ``"*"`` admits everything.
        """
        self.app = app
        self.allowed = {h.lower() for h in allowed_hosts}
        self.authenticated = bool(api_token)
        self.allow_any = "*" in self.allowed

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Pass the request through when its ``Host`` is allowed, else reject.

        :param scope: ASGI connection scope.
        :param receive: ASGI receive channel.
        :param send: ASGI send channel.
        """
        # A paired phone was checked at the door, and uses names this server cannot list.
        if scope["type"] not in ("http", "websocket") or scope.get(DEVICE):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        error, status = "Invalid host header", 400
        if not self.authenticated and any(
            h in headers for h in ("forwarded", "x-forwarded-for", "x-forwarded-host")
        ):
            error, status = "Forwarded requests require ATELIER_API_TOKEN", 403
        elif self.allow_any or _header_host(headers.get("host", "")) in self.allowed:
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        await PlainTextResponse(error, status_code=status)(scope, receive, send)


@cache
def _zipped(path: str) -> bytes:
    """A file of the bundled page, compressed once for as long as the server runs."""
    return gzip.compress(Path(path).read_bytes(), 6)


class Assets(StaticFiles):
    """The page's scripts, styles and fonts.

    A file's name changes with its content, so a browser never has to ask for it again.
    """

    def file_response(self, full_path, stat_result, scope, status_code=200) -> Response:
        headers = {"Cache-Control": "public, max-age=31536000, immutable",
                   "Vary": "Accept-Encoding"}
        if str(full_path).endswith((".js", ".css")) and "gzip" in Headers(scope=scope).get(
                "accept-encoding", ""):
            return Response(_zipped(str(full_path)), media_type=mimetypes.guess_type(full_path)[0],
                            headers={**headers, "Content-Encoding": "gzip"})
        response = super().file_response(full_path, stat_result, scope, status_code)
        response.headers.update(headers)
        return response


class Zipped(GZipMiddleware):
    """Compress answers, but not files: pictures are small already, and videos come in parts."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["path"].startswith(("/work/raw", "/work/kept/", PAGE)):
            return await self.app(scope, receive, send)
        await super().__call__(scope, receive, send)


class NoStoreMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def send_headers(message):
            if message["type"] == "http.response.start" and not (
                message["status"] < 400 and scope["path"].startswith("/assets/")
            ):
                MutableHeaders(scope=message).setdefault("Cache-Control", "no-store")
            await send(message)

        await self.app(scope, receive, send_headers)


class OriginGuardMiddleware:
    """Refuse an HTTP request sent by a web page this server did not serve.

    CORS only stops a page from *reading* a cross-origin response. A
    ``fetch`` that needs no preflight, or any request the server acts on
    before the browser checks the answer, still runs. Without a token, an
    open page on another local port (a dev server, a tool's local UI) could
    otherwise start shell commands here. Requests with no ``Origin`` (the
    CLI, scripts) pass; see :func:`origin_permitted`.
    """

    def __init__(self, app: ASGIApp, cors_origins: Iterable[str]) -> None:
        """Wrap ``app``, admitting pages from this server and ``cors_origins``.

        :param app: the downstream ASGI application.
        :param cors_origins: origins configured with ``--cors-origin``.
        """
        self.app = app
        self.cors_origins = list(cors_origins)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Pass the request through when its ``Origin`` may use this server.

        :param scope: ASGI connection scope.
        :param receive: ASGI receive channel.
        :param send: ASGI send channel.
        """
        if scope["type"] != "http" or scope.get(DEVICE):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        # A page in a sandbox has no origin. The key in its address is what lets it in.
        if scope["path"].startswith(PAGE) or not from_elsewhere(headers) and origin_permitted(
                headers.get("origin"), headers.get("host", ""), self.cors_origins):
            await self.app(scope, receive, send)
            return
        await PlainTextResponse(
            "Origin not allowed: start atelier serve with --cors-origin to admit "
            "another page",
            status_code=403,
        )(scope, receive, send)


class FastApiServer(ApiServerBase):
    """Default :class:`ApiServerBase` implementation."""

    def create_app(
        self,
        atelier: Atelier,
        *,
        cors_origins: Iterable[str] | None = None,
        api_token: str | None = None,
        allowed_hosts: Iterable[str] | None = None,
    ) -> FastAPI:
        """Build the FastAPI app, attach CORS, and register all routes.

        :param atelier: facade exposed via ``app.state.atelier``
        :param cors_origins: other pages' origins that may call the API;
            ``None`` admits only pages this server served (the API can run
            shell commands, so another page must never drive it)
        :param api_token: bearer token required on every request when set;
            ``None`` disables auth (local trust)
        :param allowed_hosts: accepted ``Host`` header values; ``None`` means
            loopback only. See :data:`LOOPBACK_HOSTS` for why this matters.
        """
        @asynccontextmanager
        async def lifespan(app):
            # The owning scheduler already runs retention for this global store.
            cleanup = nullcontext() if hasattr(atelier, "scheduler_daemon") else daily_cleanup(
                atelier.settings.global_atelier_dir, atelier.settings.cleanup_period_days
            )
            try:
                async with cleanup, create_task_group() as background:
                    app.state.launch_lock = Lock()
                    app.state.launches = {}
                    if can_stay_awake():
                        background.start_soon(stay_awake, lambda: app.state.workspace.awake(
                            app.state.phone.listening))
                    if find_spec("pywebpush") is not None:
                        push = WebPush(atelier.settings.global_atelier_dir)
                        push.told_elsewhere = app.state.workspace.runs.claimed
                        background.start_soon(push.watch, atelier)
                    try:
                        yield
                    finally:
                        app.state.workspace.closing = True  # No flow hears of what ends now.
                        await app.state.server_runs.stop()
                        background.cancel_scope.cancel()
            finally:
                app.state.computers.stop()
                await app.state.phone.stop()
                await app.state.sites.stop()
                await app.state.workspace.stop()
                for chat in list(app.state.chats.values()):
                    await chat.close()

        app = FastAPI(title="flow-atelier", version=__version__, lifespan=lifespan)

        @app.exception_handler(500)
        async def server_error(request: Request, exc: Exception) -> PlainTextResponse:
            return PlainTextResponse(
                "Internal Server Error", 500, headers={"Cache-Control": "no-store"}
            )

        @app.exception_handler(RunRecordError)
        async def record_error(request: Request, exc: RunRecordError) -> JSONResponse:
            status = 409 if isinstance(exc, AmbiguousFlowId) else 422
            return JSONResponse({"detail": str(exc)}, status_code=status)

        allowed_hosts = list(allowed_hosts or LOOPBACK_HOSTS)
        app.state.local_history = set(allowed_hosts).issubset(LOOPBACK_HOSTS)
        app.state.chats = {}
        app.state.run_inputs = RunInputs()
        app.state.server_runs = ServerRuns(atelier, app.state.run_inputs)
        app.state.live_runs = WebSocketBroker(app.state.run_inputs)
        app.state.atelier = atelier
        app.state.workspace = Workspace(atelier, app.state.server_runs)
        app.state.api_token = api_token or ""
        app.state.stopping = lambda: False
        app.state.session_key = secrets.token_hex(32).encode()
        app.state.phone = phone = Phone(atelier.settings.global_atelier_dir / "phone.json")
        # Over the air, unlike on this computer, a smaller answer is a faster one.
        phone.app = Zipped(app, minimum_size=1000, compresslevel=5)
        phone.previewed = app.state.workspace.previews.device
        phone.forgotten = WebPush(atelier.settings.global_atelier_dir).forget
        app.state.sites = Sites(phone)
        app.state.computers = Computers(
            atelier.settings.global_atelier_dir / "computers.json", phone)
        app.state.at_login = AtLogin(atelier.settings.global_atelier_dir, Path.cwd())

        @app.post("/session", dependencies=[Depends(require_token)])
        def start_session() -> Response:
            response = Response(status_code=204)
            if api_token:
                response.set_cookie(SESSION_COOKIE, app.state.session_key.decode(), secure=True,
                                    httponly=True, samesite="strict")
            return response

        @app.delete("/session", dependencies=[Depends(require_token)])
        def forget_session() -> Response:
            response = Response(status_code=204)
            response.delete_cookie(SESSION_COOKIE, secure=True, httponly=True, samesite="strict")
            return response

        app.state.cors_origins = list(cors_origins or [])

        # The bundled UI is served from this origin and needs no CORS. Only
        # an origin named with --cors-origin, such as the Vite dev server,
        # may call the API from another page.
        if cors_origins:
            app.add_middleware(
                CORSMiddleware,
                allow_origins=list(cors_origins),
                allow_credentials=True,
                allow_methods=["*"],
                allow_headers=["*"],
            )
        # With a token, a page that does not have it is refused anyway, and a
        # proxy in front of the server may not keep the Host the page used.
        if not api_token:
            app.add_middleware(OriginGuardMiddleware, cors_origins=list(cors_origins or []))

        # Added last, so it is the outermost layer: `add_middleware` prepends,
        # and the Host check has to run before CORS gets to answer a preflight
        # on behalf of a host we do not accept.
        app.add_middleware(
            HostHeaderMiddleware,
            api_token=api_token,
            allowed_hosts=list(allowed_hosts) if allowed_hosts else LOOPBACK_HOSTS,
        )

        app.add_middleware(NoStoreMiddleware)

        # Routes mount themselves below — imported here to avoid
        # circular imports between routes and the app factory.
        from flow_atelier.routes import register_routes

        register_routes(app)

        # SPA static files — registered last so API/WS routes take priority.
        if _STATIC_DIR.is_dir():

            app.mount(
                "/assets",
                Assets(directory=_STATIC_DIR / "assets"),
                name="spa-assets",
            )

            @app.get("/favicon.svg")
            async def _favicon():
                return FileResponse(_STATIC_DIR / "favicon.svg")

            @app.get("/{full_path:path}")
            async def _spa_fallback(full_path: str, request: Request):
                if full_path in {"sw.js", "manifest.webmanifest", "pwa/icon-192.png",
                                 "pwa/icon-512.png"}:
                    return FileResponse(_STATIC_DIR / full_path,
                                        headers={"Cache-Control": "no-cache"})
                workspace = hashlib.sha256(
                    f"{atelier.settings.atelier_dir.resolve()}\\0{atelier.settings.global_atelier_dir.resolve()}".encode()
                ).hexdigest()
                html = (_STATIC_DIR / "index.html").read_text(encoding="utf-8")
                meta = f'<meta name="atelier-workspace" content="{workspace}">'
                html = html.replace("<head>", f"<head>{meta}", 1)
                # Not every browser counts its own server's sockets as 'self'.
                host = request.headers.get("host", "")
                named = re.fullmatch(r"[\w.:\[\]-]+", host)
                own = f"ws://{host} wss://{host}; " if named else "; "
                # A phone gets the sites of this computer from other ports of the same name.
                beside = (f" http://{urlsplit(f'//{host}').hostname}:*"
                          if named and request.scope.get(DEVICE) else "")
                return HTMLResponse(html, headers={
                    "Cache-Control": "no-store",
                    # The only inline script applies the saved theme before first paint.
                    "Content-Security-Policy": (
                        "default-src 'self'; "
                        "script-src 'self' 'sha256-JNTlmzrbyyW4v/QwdsSEArMpuUjLsuKlZbAHaDnWnHU='; "
                        "style-src 'self' 'unsafe-inline'; "
                        f"connect-src 'self' ws://127.0.0.1:* ws://localhost:* {own}"
                        # Pictures added to a chat, and the person's own local site in a pane.
                        "img-src 'self' data:; "
                        f"frame-src 'self' http://localhost:* http://127.0.0.1:*{beside}; "
                        "frame-ancestors 'none'; "
                        "object-src 'none'; base-uri 'self'"
                    ),
                })

        return app
