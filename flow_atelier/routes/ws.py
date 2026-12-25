"""``/ws/run-conduit`` WebSocket route."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import suppress
from pathlib import Path
from typing import Any

from fastapi import APIRouter, WebSocket
from pydantic import TypeAdapter, ValidationError
from starlette.websockets import WebSocketDisconnect, WebSocketState

from flow_atelier.core.atelier import Atelier
from flow_atelier.modules.engine import (
    check_unknown_inputs,
    current_flow_id,
    current_task,
)
from flow_atelier.schemas.api import InputAnswer
from flow_atelier.schemas.flow import new_flow_id, parse_flow_id
from flow_atelier.schemas.log import TaskEvent
from flow_atelier.schemas.progress import FlowStatus, TaskStatus
from flow_atelier.schemas.ws import (
    AgentInputAnswerMessage,
    AttachMessage,
    CancelMessage,
    ClientMessage,
    HitlAnswerMessage,
    ResumeMessage,
    RunMessage,
)
from flow_atelier.services.api.base import get_atelier, origin_allowed, websocket_authenticated
from flow_atelier.services.api.server_runs import ServerRuns
from flow_atelier.services.api.ws_hitl import WsHitlExecutor
from flow_atelier.services.api.ws_manager import LiveRun, Viewer, WebSocketBroker
from flow_atelier.services.api.ws_sink import WsPromptSink

router = APIRouter()
_client_message_adapter = TypeAdapter(ClientMessage)


def _step_status_for(event: TaskEvent) -> str:
    """Map a :class:`TaskEvent` to the WS step-status string.

    :param event: task event emitted by the engine.
    :returns: ``"completed"``, ``"failed"`` or the raw status value.
    """
    if event.status == TaskStatus.completed and event.success:
        return "completed"
    if event.status == TaskStatus.completed and not event.success:
        return "failed"
    return event.status.value


@router.websocket("/ws/run-conduit")
async def run_conduit_ws(websocket: WebSocket) -> None:
    """Accept a WS connection, multiplex flow runs over it.

    The socket shows and steers runs but does not own them: they belong to the
    server and go on when it closes. ``attach`` brings a new socket up to date
    with the runs still going. When ``atelier.scheduler_bus`` is attached
    (i.e. running under ``atelier serve``), the socket also subscribes
    to scheduler broadcasts so scheduled fires reach the UI live.

    :param websocket: the incoming Starlette WebSocket connection.
    """
    base_atelier: Atelier = get_atelier(websocket)  # type: ignore[arg-type]

    # Browser WebSockets cannot set headers, so the bearer token (when
    # configured) is checked from the ?token= query parameter instead. The
    # check runs *before* accept() so an unauthenticated peer never completes
    # the upgrade (Starlette turns a pre-accept close into an HTTP 403 denial).
    if not websocket_authenticated(websocket):
        await websocket.close(code=1008, reason="invalid or missing API token")
        return
    if not origin_allowed(websocket):
        await websocket.close(code=1008, reason="origin not allowed")
        return

    await websocket.accept()

    broker: WebSocketBroker = websocket.app.state.live_runs
    runs: ServerRuns = websocket.app.state.server_runs
    outbox: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    show: Viewer = outbox.put_nowait

    async def _send(payload: dict[str, Any]) -> None:
        """Queue a JSON payload for this socket.

        :param payload: JSON-serializable envelope to deliver.
        """
        show(payload)

    async def _write() -> None:
        """Deliver queued payloads, so no run ever waits for this page to read."""
        with suppress(WebSocketDisconnect, RuntimeError):
            while True:
                await websocket.send_json(await outbox.get())

    writer = asyncio.create_task(_write())
    scheduler_bus = getattr(base_atelier, "scheduler_bus", None)
    if scheduler_bus is not None:
        scheduler_bus.subscribe(_send)

    try:
        while True:
            try:
                raw = await websocket.receive_json()
            except WebSocketDisconnect:
                break
            try:
                message = _client_message_adapter.validate_python(raw)
            except ValidationError as e:
                await _send(
                    {
                        "type": "error",
                        "message": f"invalid envelope: {e.errors()[0]['msg']}",
                    }
                )
                continue
            if isinstance(message, RunMessage):
                _spawn_run(base_atelier, broker, runs, show, message)
            elif isinstance(message, ResumeMessage):
                _spawn_resume(base_atelier, broker, runs, show, message)
            elif isinstance(message, AttachMessage):
                show(broker.attach(show, message.origin))
            elif isinstance(message, HitlAnswerMessage):
                try:
                    broker.answer_form(
                        message.flow_id, message.request_id, dict(message.answers)
                    )
                except KeyError:
                    await _send(
                        {
                            "type": "error",
                            "flow_id": message.flow_id,
                            "message": "no pending hitl request for this flow",
                        }
                    )
                except ValueError as e:
                    await _send(
                        {"type": "error", "flow_id": message.flow_id, "message": str(e)}
                    )
            elif isinstance(message, AgentInputAnswerMessage):
                try:
                    broker.answer(
                        message.flow_id,
                        message.request_id,
                        InputAnswer(answer=message.answer),
                    )
                except KeyError:
                    # Unknown id, wrong flow, or a turn that already moved on.
                    await _send(
                        {
                            "type": "error",
                            "flow_id": message.flow_id,
                            "message": (
                                "no pending agent input request "
                                f"{message.request_id!r} for this flow"
                            ),
                        }
                    )
                except ValueError as e:
                    await _send(
                        {"type": "error", "flow_id": message.flow_id, "message": str(e)}
                    )
            elif isinstance(message, CancelMessage):
                broker.cancel(message.flow_id)
    finally:
        broker.detach(show)
        writer.cancel()
        if scheduler_bus is not None:
            scheduler_bus.unsubscribe(_send)
        try:
            if websocket.application_state == WebSocketState.CONNECTED:
                await websocket.close()
        except RuntimeError:
            pass


# ── Shared WS helpers ─────────────────────────────────────────────────────


def _wire_atelier(
    base_atelier: Atelier,
    broker: WebSocketBroker,
    run: LiveRun,
) -> tuple[Atelier, Callable[[TaskEvent], None], Callable[[str, str], None], Callable[[str], None]]:
    """Create a per-flow Atelier wired for WebSocket broadcasting.

    :param base_atelier: connection-scoped Atelier used as template.
    :param broker: WebSocketBroker for fan-out.
    :param run: the run about to start, made live here.
    :returns: the atelier, task-event callback, task-starting callback,
        and flow-started callback.
    """
    flow_id = run.flow_id
    # Inherit the connection's settings rather than re-rooting at the global
    # dir: a run must resolve conduits from the same project+global stores that
    # produced the ``GET /conduits`` list the client picked from. The per-flow
    # Atelier exists only to own a flow-scoped prompt sink and HITL executor.
    atelier = Atelier(
        settings=base_atelier.settings,
        prompt_sink=WsPromptSink(broker, flow_id),
    )
    broker.open_run(run)
    atelier.executors["tool:hitl"] = WsHitlExecutor(
        broker=broker, flow_id=flow_id
    )

    def on_task_event(event: TaskEvent) -> None:
        """Emit per-step and step-status envelopes for a task event.

        Uses ``event.flow_id`` so nested conduit events carry the child's
        flow identity instead of the parent's.

        :param event: task event produced by the engine.
        """
        fid = event.flow_id or flow_id
        if not event.tool.startswith("harness:"):
            for step in event.steps:
                broker.send(
                    {
                        "type": "step",
                        "flow_id": fid,
                        "task": event.task,
                        "step": step.model_dump(mode="json"),
                    }
                )
        broker.send(
            {
                "type": "step_status",
                "flow_id": fid,
                "step": event.task,
                "status": _step_status_for(event),
            }
        )

    def on_task_starting(name: str, tool: str) -> None:
        """Emit a step_status=running envelope when a task starts.

        Reads ``current_flow_id()`` so nested conduit tasks are attributed
        to the child flow.

        :param name: task name entering the running state.
        :param tool: tool kind string for the task.
        """
        fid = current_flow_id(flow_id)
        broker.send(
            {
                "type": "step_status",
                "flow_id": fid,
                "step": name,
                "status": "running",
            }
        )

    def on_flow_started(child_flow_id: str) -> None:
        """Send a ``started`` envelope for a child (sub-conduit) flow.

        The top-level flow's ``started`` is already emitted by
        :func:`_drive_lifecycle`, so this only fires for child flows, whose
        message carries ``parent_flow_id``/``parent_task`` for nested display.
        Emitting it for the top-level too produced a duplicate ``started`` that
        the frontend rendered as a spurious "flow resumed" on fresh runs.

        :param child_flow_id: the flow id of the child flow that just started.
        """
        if child_flow_id == flow_id:
            return
        broker.adopt(child_flow_id, flow_id)
        cname = ""
        try:
            cname, _, _ = parse_flow_id(child_flow_id)
        except ValueError:
            pass
        parent_task = current_task("") or None
        broker.send(
            {
                "type": "started",
                "flow_id": child_flow_id,
                "parent_flow_id": flow_id,
                "parent_task": parent_task,
                "conduit_name": cname,
            }
        )

    return atelier, on_task_event, on_task_starting, on_flow_started


def _send_children_lifecycle(
    atelier: Atelier,
    broker: WebSocketBroker,
    flow_id: str,
) -> None:
    """Recursively send logs + lifecycle events for child flows (deepest first).

    Gracefully handles flows that were never persisted to disk (e.g. when
    the conduit was not found).

    :param atelier: per-flow Atelier instance.
    :param broker: WebSocketBroker for fan-out.
    :param flow_id: parent flow whose children to process.
    """
    try:
        child_ids = atelier.store.list_child_flows(flow_id)
    except FileNotFoundError:
        return
    for child_id in child_ids:
        _send_children_lifecycle(atelier, broker, child_id)
        for entry in atelier.store.read_logs(child_id):
            broker.send(
                {
                    "type": "log",
                    "flow_id": child_id,
                    "entry": entry.model_dump(mode="json"),
                }
            )
        try:
            progress = atelier.store.read_progress(child_id)
            if progress.status == FlowStatus.completed:
                broker.send({"type": "flow_complete", "flow_id": child_id})
            else:
                broker.send(
                    {"type": "flow_failed", "flow_id": child_id, "error": "child flow failed"}
                )
        except (FileNotFoundError, ValueError):
            broker.send(
                {"type": "flow_failed", "flow_id": child_id, "error": "status unknown"}
            )


def _send_logs(
    atelier: Atelier,
    broker: WebSocketBroker,
    flow_id: str,
) -> None:
    """Stream the persisted log entries of ``flow_id`` as ``log`` envelopes.

    Sent on every exit of a run, not only success: a failed task's command,
    stdout and stderr are on disk before the engine raises, and without them
    the client gets ``flow_failed`` with nothing to explain it. A flow that
    was never persisted (conduit not found, missing inputs) has no entries.

    :param atelier: per-flow Atelier instance.
    :param broker: WebSocketBroker for fan-out.
    :param flow_id: flow whose entries to stream.
    """
    try:
        entries = atelier.store.read_logs(flow_id)
    except FileNotFoundError:
        return
    for entry in entries:
        broker.send(
            {
                "type": "log",
                "flow_id": flow_id,
                "entry": entry.model_dump(mode="json"),
            }
        )


async def _drive_lifecycle(
    atelier: Atelier,
    broker: WebSocketBroker,
    flow_id: str,
    coro: Awaitable[None],
) -> None:
    """Drive a flow to completion and broadcast lifecycle envelopes.

    Sends ``started``, awaits *coro*, then streams logs and sends
    ``flow_complete``.  On cancellation or error streams the logs written
    so far and sends ``flow_failed``.
    Child flow logs and lifecycle are sent before the parent's own.

    :param atelier: per-flow Atelier instance.
    :param broker: WebSocketBroker for fan-out.
    :param flow_id: flow identifier for this run.
    :param coro: the engine run or resume coroutine.
    """
    broker.send({"type": "started", "flow_id": flow_id}, keep=False)
    try:
        await coro
    except asyncio.CancelledError:
        _send_children_lifecycle(atelier, broker, flow_id)
        _send_logs(atelier, broker, flow_id)
        broker.send({"type": "flow_failed", "flow_id": flow_id, "error": "cancelled"})
        raise
    except Exception as e:  # noqa: BLE001
        _send_children_lifecycle(atelier, broker, flow_id)
        _send_logs(atelier, broker, flow_id)
        broker.send({"type": "flow_failed", "flow_id": flow_id, "error": str(e)})
        return

    _send_children_lifecycle(atelier, broker, flow_id)
    _send_logs(atelier, broker, flow_id)
    broker.send({"type": "flow_complete", "flow_id": flow_id})


# ── Spawn entry-points ────────────────────────────────────────────────────


def _launch(
    runs: ServerRuns,
    atelier: Atelier,
    broker: WebSocketBroker,
    run: LiveRun,
    coro: Awaitable[None],
) -> None:
    """Hand a wired run to the server, which keeps it when its page goes away.

    :param runs: the server's runs.
    :param atelier: per-flow Atelier instance.
    :param broker: WebSocketBroker for fan-out.
    :param run: the live run to drive.
    :param coro: the engine run or resume coroutine.
    """
    run.task = runs.start(_drive_lifecycle(atelier, broker, run.flow_id, coro))
    runs.name(run.flow_id, run.task)
    # Not at the end of the lifecycle: a run cancelled before its first step
    # never gets there.
    run.task.add_done_callback(lambda _: broker.close_run(run.flow_id))


def _spawn_run(
    base_atelier: Atelier,
    broker: WebSocketBroker,
    runs: ServerRuns,
    viewer: Viewer,
    message: RunMessage,
) -> None:
    """Wire a per-flow Atelier and start the run task.

    Trust model: ``message.run_path`` becomes the execution ``working_dir``
    verbatim, so a caller who can post a ``RunMessage`` chooses where bash and
    harness tasks run. This is the same boundary as ``tool:bash`` and
    ``open-path`` — anyone who can reach this endpoint can already run shell —
    so it grants no new privilege, but the cwd is intentionally unconstrained.

    :param base_atelier: connection-scoped :class:`Atelier` used as template.
    :param broker: :class:`WebSocketBroker` that fans envelopes out.
    :param runs: the server's runs.
    :param viewer: the page that asked.
    :param message: :class:`RunMessage` describing what to run.
    """
    flow_id = new_flow_id(message.conduit_name)
    run = LiveRun(
        flow_id,
        message.conduit_name,
        run_path=message.run_path,
        inputs=dict(message.inputs),
        origin=message.origin,
        viewers={viewer},
    )
    atelier, on_event, on_starting, on_started = _wire_atelier(base_atelier, broker, run)

    async def _run() -> None:
        conduit = atelier.store.read_conduit(message.conduit_name)
        working_dir = Path(message.run_path) if message.run_path else None
        if message.launch_digest is not None:
            from flow_atelier.services.api.launch import validate_launch

            working_dir = validate_launch(atelier, conduit, message.run_path, message.launch_digest)
        # Before the engine, which would drop the key: the client gets
        # flow_failed naming it instead of "missing" or a silent default.
        check_unknown_inputs(
            conduit, message.inputs, subject=f"run of {message.conduit_name!r}"
        )
        await atelier.engine.run(
            conduit,
            dict(message.inputs),
            on_task_event=on_event,
            on_task_starting=on_starting,
            on_flow_started=on_started,
            working_dir=working_dir,
            flow_id=flow_id,
        )

    _launch(runs, atelier, broker, run, _run())


def _spawn_resume(
    base_atelier: Atelier,
    broker: WebSocketBroker,
    runs: ServerRuns,
    viewer: Viewer,
    message: ResumeMessage,
) -> None:
    """Wire a per-flow Atelier and resume a failed run.

    A run that is still going here is not started a second time: the page is
    attached to it instead.

    :param base_atelier: connection-scoped :class:`Atelier` used as template.
    :param broker: :class:`WebSocketBroker` that fans envelopes out.
    :param runs: the server's runs.
    :param viewer: the page that asked.
    :param message: :class:`ResumeMessage` with the flow id to resume.
    """
    flow_id = message.flow_id
    if broker.is_live(flow_id):
        viewer(broker.attach(viewer, message.origin))
        return
    run = LiveRun(flow_id, "", origin=message.origin, viewers={viewer})
    # An unknown or damaged run is reported by the resume itself.
    with suppress(FileNotFoundError, ValueError):
        run.conduit_name = parse_flow_id(flow_id)[0]
        run.run_path = base_atelier.store.read_progress(flow_id).run_path or ""
        run.inputs = base_atelier.store.read_input(flow_id)
    atelier, on_event, on_starting, on_started = _wire_atelier(base_atelier, broker, run)

    async def _resume() -> None:
        await atelier.resume_flow(
            flow_id,
            on_task_event=on_event,
            on_task_starting=on_starting,
            on_flow_started=on_started,
        )

    _launch(runs, atelier, broker, run, _resume())
