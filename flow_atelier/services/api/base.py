"""Abstract HTTP server contract + DI helpers."""
from __future__ import annotations

import secrets
from abc import ABC, abstractmethod
from collections.abc import Iterable
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request, WebSocket
from starlette.requests import HTTPConnection

from flow_atelier.core.atelier import Atelier
from flow_atelier.services.api.phone import DEVICE

SESSION_COOKIE = "__Host-atelier-session"


class ApiServerBase(ABC):
    """Builds a FastAPI app bound to a single :class:`Atelier` instance."""

    @abstractmethod
    def create_app(
        self,
        atelier: Atelier,
        *,
        cors_origins: Iterable[str] | None = None,
        api_token: str | None = None,
        allowed_hosts: Iterable[str] | None = None,
    ) -> FastAPI:
        """Return a configured :class:`FastAPI` instance.

        :param atelier: facade to bind via dependency injection
        :param cors_origins: other pages' origins that may call the API;
            ``None`` admits only pages this server served
        :param api_token: bearer token required on every request when set;
            ``None`` disables auth (local trust)
        :param allowed_hosts: accepted ``Host`` header values; ``None`` means
            loopback only (blocks DNS rebinding)
        """


def get_atelier(request: Request) -> Atelier:
    """FastAPI dependency: returns the :class:`Atelier` bound to the app.

    :param request: incoming FastAPI request whose app holds the facade
    """
    return request.app.state.atelier


def require_token(request: Request) -> None:
    """FastAPI dependency: enforce the bearer token when one is configured.

    :param request: incoming request whose app may hold ``state.api_token``
    :raises HTTPException: 401 when a token is set and the header is wrong
    """
    token = getattr(request.app.state, "api_token", None)
    if not token or request.scope.get(DEVICE):
        return
    auth = request.headers.get("authorization", "")
    if auth:
        if secrets.compare_digest(auth.encode(), f"Bearer {token}".encode()):
            return
    elif valid_session(request):
        if origin_permitted(request.headers.get("origin"), request.headers.get("host", ""),
                            request.app.state.cors_origins):
            return
        raise HTTPException(403, "Origin not allowed")
    raise HTTPException(status_code=401, detail="invalid or missing API token")


def valid_session(connection: HTTPConnection) -> bool:
    cookie = connection.cookies.get(SESSION_COOKIE, "")
    return secrets.compare_digest(cookie.encode(), connection.app.state.session_key)


def websocket_authenticated(websocket: WebSocket) -> bool:
    expected = websocket.app.state.api_token
    supplied = websocket.query_params.get("token")
    if not expected or websocket.scope.get(DEVICE):
        return True
    if supplied is not None:
        return secrets.compare_digest(supplied.encode(), expected.encode())
    return valid_session(websocket)


def origin_permitted(origin: str | None, host: str, cors_origins: Iterable[str]) -> bool:
    """Return whether a request that carries ``origin`` may use this server.

    A client that sends no ``Origin``, such as the CLI, a script or ``curl``,
    is not a browser page and passes. A page passes only when this server
    served it (its origin's host and port are the request's ``Host``) or it
    was named with ``--cors-origin``. Any other page, including one on
    another local port, may not drive an API that runs shell commands.

    :param origin: the request's ``Origin`` header, if any.
    :param host: the request's ``Host`` header.
    :param cors_origins: origins configured with ``--cors-origin``.
    :returns: ``True`` when the request may proceed.
    """
    if not origin:
        return True
    if origin in cors_origins:
        return True
    return urlsplit(origin).netloc == host


def origin_allowed(websocket: WebSocket) -> bool:
    """Return whether the page that opened ``websocket`` may use it.

    CORS does not apply to WebSockets, and the ``Host`` pin does not help
    either: a page on any site can open ``ws://127.0.0.1:8000/...`` and the
    browser sends a loopback ``Host``. Only ``Origin`` names the page; see
    :func:`origin_permitted`.

    :param websocket: the incoming connection.
    :returns: ``True`` when the connection may proceed.
    """
    return origin_permitted(
        websocket.headers.get("origin"),
        websocket.headers.get("host", ""),
        getattr(websocket.app.state, "cors_origins", []),
    )
