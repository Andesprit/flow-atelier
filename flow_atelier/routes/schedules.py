"""``/schedules`` REST routes."""
from __future__ import annotations

import logging
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from flow_atelier.core.atelier import Atelier
from flow_atelier.schemas.api import CreateScheduleInput, ScheduledJob
from flow_atelier.services.api.base import get_atelier
from flow_atelier.services.scheduler import default_local_zone
from flow_atelier.services.scheduler.runner import compute_planned_view

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/schedules", tags=["schedules"])


class PlannedSchedule(BaseModel):
    id: str
    folder: str
    timezone: str
    next_fire: str | None
    last_status: str | None
    last_flow_id: str | None


class SchedulerStatus(BaseModel):
    active: bool
    timezone: str
    entries: list[PlannedSchedule]


@router.get("/status", response_model=SchedulerStatus)
def scheduler_status(atelier: Atelier = Depends(get_atelier)) -> SchedulerStatus:
    """Show the local scheduler lease and planned times, including while offline."""
    from zoneinfo import ZoneInfo

    store = atelier.schedule_store
    zone = default_local_zone()
    zones = {job.id: job.schedule.timezone or zone.key for job in store.list()}
    planned = compute_planned_view(store, default_zone=zone, default_working_dir=Path.cwd())
    entries = []
    for plan in planned:
        tz = zones.get(plan.id, zone.key)
        entries.append(PlannedSchedule(
            id=plan.id,
            folder=str(plan.working_dir.resolve()),
            timezone=tz,
            next_fire=(plan.next_fire_time.astimezone(ZoneInfo(tz)).isoformat()
                       if plan.next_fire_time else None),
            last_status=plan.last_run.status if plan.last_run else None,
            last_flow_id=plan.last_run.flow_id if plan.last_run else None,
        ))
    return SchedulerStatus(
        active=store.daemon_owner() is not None, timezone=zone.key, entries=entries,
    )


@router.get("", response_model=list[ScheduledJob])
async def list_schedules(atelier: Atelier = Depends(get_atelier)) -> list[ScheduledJob]:
    """Return every persisted :class:`ScheduledJob`.

    :param atelier: injected :class:`Atelier` facade.
    :returns: the scheduled jobs.
    """
    return atelier.list_schedules()


@router.post("", status_code=status.HTTP_201_CREATED, response_model=ScheduledJob)
async def create_schedule(
    payload: CreateScheduleInput, atelier: Atelier = Depends(get_atelier)
) -> ScheduledJob:
    """Create a scheduled job and hot-sync the embedded daemon if attached.

    :param payload: parsed :class:`CreateScheduleInput` body.
    :param atelier: injected :class:`Atelier` facade.
    :returns: the created :class:`ScheduledJob`.
    """
    try:
        job = atelier.create_schedule(payload)
    except (OSError, ValueError) as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    # Hot-register with the embedded daemon if one is attached.
    daemon = getattr(atelier, "scheduler_daemon", None)
    if daemon is not None:
        try:
            await daemon.sync()
        except Exception:  # noqa: BLE001 — daemon must survive sync errors
            logger.warning(
                "scheduler sync after create failed (schedule %s)",
                job.id,
                exc_info=True,
            )
    return job


@router.delete("/{schedule_id}", response_model=ScheduledJob)
async def delete_schedule(
    schedule_id: str, atelier: Atelier = Depends(get_atelier)
) -> ScheduledJob:
    """Delete a scheduled job and hot-sync the embedded daemon if attached.

    :param schedule_id: identifier of the scheduled job from the URL path.
    :param atelier: injected :class:`Atelier` facade.
    :returns: the deleted :class:`ScheduledJob`.
    """
    try:
        job = atelier.delete_schedule(schedule_id)
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    daemon = getattr(atelier, "scheduler_daemon", None)
    if daemon is not None:
        try:
            await daemon.sync()
        except Exception:  # noqa: BLE001
            logger.warning(
                "scheduler sync after delete failed (schedule %s)",
                schedule_id,
                exc_info=True,
            )
    return job
