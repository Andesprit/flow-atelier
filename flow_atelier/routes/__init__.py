"""FastAPI routers.

Each module mounts a single router for one resource. The
:func:`register_routes` helper attaches each router to the app, kept in
this module so the app factory and ``atelier serve`` command share one
mount point.
"""
from __future__ import annotations

from fastapi import Depends, FastAPI


def register_routes(app: FastAPI) -> None:
    """Register every resource router on the given FastAPI app.

    :param app: FastAPI application that receives the routers.
    """
    from flow_atelier.routes import (
        chat,
        computers,
        conduits,
        flow_tools,
        flows,
        flows_ws,
        mobile,
        outside,
        phone,
        push,
        schedules,
        tasks,
        work,
        ws,
    )
    from flow_atelier.services.api.base import require_token

    # REST routers enforce the optional bearer token; the WS routes check
    # their ?token= query param themselves (browser WS cannot set headers).
    deps = [Depends(require_token)]
    app.include_router(conduits.router, dependencies=deps)
    app.include_router(schedules.router, dependencies=deps)
    app.include_router(chat.router, dependencies=deps)
    app.include_router(tasks.router, dependencies=deps)
    app.include_router(flows.router, dependencies=deps)
    app.include_router(mobile.router, dependencies=deps)
    app.include_router(phone.router, dependencies=deps)
    app.include_router(computers.router, dependencies=deps)
    app.include_router(push.router, dependencies=deps)
    app.include_router(work.router, dependencies=deps)
    app.include_router(outside.router, dependencies=deps)
    app.include_router(work.sockets)
    app.include_router(work.previews)
    # Its callers are the agents this server started, each with its own key.
    app.include_router(flow_tools.router)
    app.include_router(ws.router)
    app.include_router(flows_ws.router)
