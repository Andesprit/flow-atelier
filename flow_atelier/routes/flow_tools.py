"""The tools this server gives to the agents it runs, over the Model Context Protocol.

Only the few requests a tool server needs, answered as plain JSON. An agent
proves which flow it works for with the key it got when it started.
"""
from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from flow_atelier import __version__
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.subflows import INSTRUCTIONS, TOOLS

logger = logging.getLogger(__name__)
router = APIRouter()
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26")


@router.post("/mcp", include_in_schema=False)
async def flow_tools(request: Request) -> Response:
    """Answer one request of an agent that works in a flow."""
    work = request.app.state.workspace
    key = request.headers.get("authorization", "").removeprefix("Bearer ")
    caller = work.by_key(key) if key else None
    if caller is None:
        return Response(status_code=401)
    try:
        asked = await request.json()
        method, id = str(asked["method"]), asked.get("id")
        params = asked.get("params") or {}
    except (ValueError, KeyError, TypeError, AttributeError):
        return _said(None, error={"code": -32600, "message": "Send one JSON-RPC request"})
    if id is None:  # A notification needs no answer.
        return Response(status_code=202)
    if method == "initialize":
        wanted = params.get("protocolVersion")
        return _said(id, {
            "protocolVersion": wanted if wanted in PROTOCOLS else PROTOCOLS[0],
            "capabilities": {"tools": {}}, "instructions": INSTRUCTIONS,
            "serverInfo": {"name": "atelier", "version": __version__},
        })
    if method == "ping":
        return _said(id, {})
    if method == "tools/list":
        return _said(id, {"tools": TOOLS})
    if method != "tools/call":
        return _said(id, error={"code": -32601, "message": f"No method {method}"})

    async def gone() -> bool:
        return request.app.state.stopping() or await request.is_disconnected()

    failed = False
    try:
        text = await work.subflows.call(caller, str(params.get("name")),
                                        params.get("arguments") or {}, gone)
    except (WorkspaceError, LookupError, OSError) as exc:
        failed, text = True, str(exc)
    except Exception as exc:  # noqa: BLE001 - the agent goes on without this answer
        logger.exception("the tool %s failed", params.get("name"))
        failed, text = True, f"Atelier could not do this: {exc}"
    return _said(id, {"content": [{"type": "text", "text": text}], "isError": failed})


def _said(id: Any, result: dict[str, Any] | None = None,
          error: dict[str, Any] | None = None) -> Response:
    return JSONResponse({"jsonrpc": "2.0", "id": id,
                         **({"error": error} if error else {"result": result})})
