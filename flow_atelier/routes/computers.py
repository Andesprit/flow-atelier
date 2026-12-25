"""The person's other computers. Only a page on this one sees them."""
from __future__ import annotations

from html import escape
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import BaseModel

from flow_atelier.services.api.computers import Computers, Unreachable
from flow_atelier.services.api.phone import DEVICE

router = APIRouter(prefix="/computers", tags=["computers"])


def _here(request: Request) -> Computers:
    if request.scope.get(DEVICE):
        raise HTTPException(403, "Pair this device with the other computer itself")
    return request.app.state.computers


def _known(computer_id: str, computers: Annotated[Computers, Depends(_here)]) -> Computers:
    if computer_id not in computers.known:
        raise HTTPException(404, "This computer is not in the list")
    return computers


Here = Annotated[Computers, Depends(_here)]
Known = Annotated[Computers, Depends(_known)]


class Address(BaseModel):
    address: str
    code: str = ""


@router.post("")
async def add(body: Address, computers: Here) -> dict[str, Any]:
    """Pair with another computer, with the link or the code its page shows."""
    try:
        return await computers.add(body.address, body.code)
    except Unreachable as exc:
        raise HTTPException(409, str(exc)) from exc


class Name(BaseModel):
    name: str


@router.put("/{computer_id}")
async def rename(computer_id: str, body: Name, computers: Known) -> Response:
    """Call a computer something else here."""
    computers.rename(computer_id, body.name)
    return Response(status_code=204)


@router.delete("/{computer_id}", status_code=204)
async def remove(computer_id: str, computers: Known) -> Response:
    """Take a computer off the list, and unpair from it."""
    await computers.remove(computer_id)
    return Response(status_code=204)


@router.get("/{computer_id}/open")
async def go(computer_id: str, computers: Known, flow: str | None = None) -> Response:
    """Lead the browser to a computer's page, or to one flow there."""
    try:
        return RedirectResponse(await computers.way(computer_id, flow), 303,
                                headers={"Referrer-Policy": "no-referrer"})
    except Unreachable as exc:
        return HTMLResponse(
            '<!doctype html><meta name="viewport" content="width=device-width">'
            '<title>Atelier</title><p style="font: 16px system-ui; margin: 2rem; color: #777">'
            f"{escape(str(exc))}</p>", 502)
