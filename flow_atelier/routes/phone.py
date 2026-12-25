"""Pair phones with this server. Only a page on this computer may."""
from __future__ import annotations

import asyncio
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from flow_atelier.services.api.phone import COOKIE, DEVICE, Phone, addresses
from flow_atelier.services.scheduler.service import ServiceError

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


@router.get("/at-login")
def read_at_login(request: Request, phone: Here) -> dict[str, Any]:
    """Say whether Atelier starts when the person signs in to this computer."""
    try:
        return {"supported": True, "on": request.app.state.at_login.on}
    except ServiceError:
        return {"supported": False, "on": False}


@router.put("/at-login")
def switch_at_login(body: Switch, request: Request, phone: Here) -> dict[str, Any]:
    """Start Atelier at each sign-in, or no longer."""
    try:
        at_login = request.app.state.at_login
        at_login.turn_on() if body.on else at_login.turn_off()
    except (OSError, ServiceError) as exc:
        raise HTTPException(409, str(exc)) from exc
    return read_at_login(request, phone)


@router.post("/code")
async def code(phone: Here) -> dict[str, Any]:
    """Make the code that pairs the next device."""
    if not phone.listening:
        raise HTTPException(409, "Turn phone access on first")
    return phone.new_code()


def _away(request: Request) -> str:
    if not (device := request.scope.get(DEVICE)):
        raise HTTPException(403, "Only a paired device has this")
    return device


Away = Annotated[str, Depends(_away)]


@router.post("/pass")
async def new_pass(request: Request, device: Away) -> dict[str, str]:
    """Let a paired device open its page in another program, such as a browser."""
    return {"pass": request.app.state.phone.new_pass(request.cookies[COOKIE])}


@router.delete("/me", status_code=204)
async def leave(request: Request, device: Away) -> Response:
    """Unpair the device that asks."""
    request.app.state.phone.forget(device)
    return Response(status_code=204)


@router.delete("/devices/{device_id}", status_code=204)
async def forget(device_id: str, phone: Here) -> Response:
    """Unpair a device and close what it has open."""
    phone.forget(device_id)
    return Response(status_code=204)
