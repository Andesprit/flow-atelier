"""Pair phones with this server. Only a page on this computer may."""
from __future__ import annotations

import asyncio
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from flow_atelier.services.api.phone import DEVICE, Phone, addresses

router = APIRouter(prefix="/phone", tags=["phone"])


def _here(request: Request) -> Phone:
    if request.scope.get(DEVICE):
        raise HTTPException(403, "Change this on the computer Atelier runs on")
    return request.app.state.phone


Here = Annotated[Phone, Depends(_here)]


@router.get("")
async def read(phone: Here) -> dict[str, Any]:
    """Say whether phones can come in, where, and which ones are paired."""
    view = phone.view()
    where = (await asyncio.to_thread(addresses, view["port"]) if view["on"]
             else {"addresses": [], "tailscale": False})
    return {**view, **where}


class Switch(BaseModel):
    on: bool


@router.put("")
async def switch(body: Switch, phone: Here) -> dict[str, Any]:
    """Open or close the port that paired devices use."""
    try:
        await (phone.open() if body.on else phone.shut())
    except OSError as exc:
        raise HTTPException(
            409, f"Port {phone.port} is in use, most likely by another Atelier server: {exc}"
        ) from exc
    return await read(phone)


@router.post("/code")
async def code(phone: Here) -> dict[str, Any]:
    """Make the code that pairs the next device."""
    if not phone.listening:
        raise HTTPException(409, "Turn phone access on first")
    return phone.new_code()


@router.delete("/devices/{device_id}", status_code=204)
async def forget(device_id: str, phone: Here) -> Response:
    """Unpair a device and close what it has open."""
    phone.forget(device_id)
    return Response(status_code=204)
