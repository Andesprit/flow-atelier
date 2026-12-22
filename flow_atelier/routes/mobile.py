"""Project-scoped, server-owned launches for the local mobile dashboard."""
from __future__ import annotations

from collections.abc import Awaitable
from time import monotonic
from uuid import UUID

from anyio import CancelScope
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from flow_atelier.core.atelier import Atelier
from flow_atelier.routes.conduits import list_conduits, preview_launch
from flow_atelier.schemas.api import (
    ConduitDTO,
    InputAnswer,
    InputRequest,
    LaunchPreview,
    PreviewRequest,
)
from flow_atelier.schemas.progress import Progress
from flow_atelier.schemas.ws import RunMessage
from flow_atelier.services.api.base import get_atelier
from flow_atelier.services.api.server_runs import project_atelier

router = APIRouter(prefix="/mobile", tags=["mobile"])


def _project(base: Atelier, path: str) -> Atelier:
    try:
        return project_atelier(base, path)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/projects")
def projects(atelier: Atelier = Depends(get_atelier)) -> list[str]:
    return sorted({str(path) for path in atelier.store.flow_projects(global_only=True).values()})


@router.get("/conduits")
async def project_conduits(
    project: str, atelier: Atelier = Depends(get_atelier),
) -> list[ConduitDTO]:
    return await list_conduits(atelier=_project(atelier, project))


@router.post("/conduits/{name}/preview", response_model=LaunchPreview)
def mobile_preview(
    name: str, payload: PreviewRequest, atelier: Atelier = Depends(get_atelier),
) -> LaunchPreview:
    """Preview the same project that the mobile launch will open."""
    return preview_launch(name, payload, _project(atelier, payload.run_path))


class MobileLaunch(RunMessage):
    launch_id: UUID | None = None
    confirmed_folder: str | None = None
    # The client answers human-input steps and agent questions through
    # /mobile/runs/{flow_id}/inputs, so the run may wait for them.
    interactive: bool = False


@router.post("/runs", status_code=202)
async def launch(
    payload: MobileLaunch, request: Request, atelier: Atelier = Depends(get_atelier),
) -> dict[str, str]:
    state = request.app.state
    async with state.launch_lock:
        now = monotonic()
        state.launches = {key: entry for key, entry in state.launches.items() if entry[0] > now}
        if previous := state.launches.get(payload.launch_id):
            if previous[1] != payload:
                raise HTTPException(409, "This launch ID was already used for another request.")
            return {"flow_id": previous[2]}
        folder = str(_project(atelier, payload.run_path).settings.atelier_dir.parent)
        if payload.confirmed_folder != payload.run_path and folder not in projects(atelier):
            raise HTTPException(422, "Confirm this folder to run its own recipes.")
        with CancelScope(shield=True):
            flow_id = await _started(state.server_runs.launch(
                payload.run_path, payload.conduit_name, payload.inputs, payload.launch_digest,
                payload.interactive,
            ))
            if payload.launch_id:
                state.launches[payload.launch_id] = (monotonic() + 300, payload, flow_id)
        return {"flow_id": flow_id}


async def _started(launch: Awaitable[str]) -> str:
    """Wait for a run's id, and say in HTTP terms why there is none."""
    try:
        return await launch
    except FileNotFoundError as exc:
        raise HTTPException(404, "Conduit not found in the selected project") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def _saved(atelier: Atelier, flow_id: str) -> Progress:
    try:
        return atelier.store.read_progress(flow_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, f"There is no run {flow_id}.") from exc


@router.get("/runs/{flow_id}/launch")
def launched_with(
    flow_id: str, atelier: Atelier = Depends(get_atelier),
) -> dict[str, dict[str, str]]:
    """The inputs a run was given, to start it again."""
    _saved(atelier, flow_id)
    given = atelier.store.read_input(flow_id)
    return {"inputs": {name: str(value) for name, value in given.items()}}


@router.post("/runs/{flow_id}/resume", status_code=202)
async def resume_run(
    flow_id: str, request: Request, atelier: Atelier = Depends(get_atelier),
) -> dict[str, str]:
    """Continue a failed or crashed run here, keeping the steps that are done."""
    _saved(atelier, flow_id)
    async with request.app.state.launch_lock:
        with CancelScope(shield=True):
            return {"flow_id": await _started(request.app.state.server_runs.resume(flow_id))}


@router.post("/runs/{flow_id}/stop", status_code=204)
async def stop_run(flow_id: str, request: Request) -> Response:
    """Stop a run that was launched here."""
    if not await request.app.state.server_runs.stop_run(flow_id):
        raise HTTPException(
            409, f"This server is not running it. Stop it where it was started, "
                 f"or with: atelier stop {flow_id}",
        )
    return Response(status_code=204)


@router.get("/inputs")
def pending_inputs(request: Request, flow_id: str | None = None) -> list[InputRequest]:
    """What server-owned runs are waiting for, oldest first."""
    return request.app.state.run_inputs.pending(flow_id)


@router.post("/runs/{flow_id}/inputs/{request_id}", status_code=204)
async def answer_input(
    flow_id: str, request_id: str, payload: InputAnswer, request: Request,
) -> Response:
    """Answer one waiting request; the run continues with it."""
    try:
        request.app.state.run_inputs.answer(flow_id, request_id, payload)
    except KeyError as exc:
        raise HTTPException(
            404, "Nothing is waiting under this ID: it was answered, or the run ended."
        ) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return Response(status_code=204)
