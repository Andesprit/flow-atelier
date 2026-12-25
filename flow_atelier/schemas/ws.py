"""WebSocket message envelopes for ``/ws/run-conduit`` (per SPEC §6).

Discriminated unions on ``type``. snake_case JSON in both directions.
"""
from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from flow_atelier.schemas.log import IntermediateStep, LogEntry


class _WsBase(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ----------------------------------------------------------------- client → server


#: Which screen a run belongs to; a page that attaches gets only its own.
Origin = Literal["dashboard", "kanban"]


class RunMessage(_WsBase):
    """Client tells the server to start a flow."""

    type: Literal["run"] = "run"
    conduit_name: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    run_path: str
    launch_digest: str | None = None
    origin: Origin = "dashboard"


class AttachMessage(_WsBase):
    """Client asks for the runs still going, and to follow them from here."""

    type: Literal["attach"] = "attach"
    origin: Origin = "dashboard"


class HitlAnswerMessage(_WsBase):
    """Client supplies HITL answers for a paused flow.

    ``request_id`` echoes the id issued with the form. Without it the answer is
    taken only while a single form of this flow is waiting.
    """

    type: Literal["hitl_answer"] = "hitl_answer"
    flow_id: str
    request_id: str | None = None
    answers: dict[str, Any] = Field(default_factory=dict)


class CancelMessage(_WsBase):
    """Client requests cancel of a running flow."""

    type: Literal["cancel"] = "cancel"
    flow_id: str


class ResumeMessage(_WsBase):
    """Client tells the server to resume a failed flow."""

    type: Literal["resume"] = "resume"
    flow_id: str
    origin: Origin = "dashboard"


class AgentInputAnswerMessage(_WsBase):
    """Client supplies the next turn for an interactive harness task.

    ``request_id`` is required and echoes the id the server issued: a flow
    can have several interactive tasks in flight, and without the id a
    reply could be handed to whichever prompt happened to be waiting.
    """

    type: Literal["agent_input_answer"] = "agent_input_answer"
    flow_id: str
    request_id: str
    answer: str


ClientMessage = Annotated[
    RunMessage
    | AttachMessage
    | HitlAnswerMessage
    | CancelMessage
    | ResumeMessage
    | AgentInputAnswerMessage,
    Field(discriminator="type"),
]


# ----------------------------------------------------------------- server → client


class StartedMessage(_WsBase):
    """Server signals that the flow has been registered and is starting."""

    type: Literal["started"] = "started"
    flow_id: str
    parent_flow_id: str | None = None
    parent_task: str | None = None
    conduit_name: str = ""


class LiveRunMessage(_WsBase):
    """A run still going, as it is now.

    ``events`` are the envelopes that tell its story so far, each with the time
    it was sent in ``at``, then the questions still waiting for an answer.
    """

    flow_id: str
    conduit_name: str
    run_path: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    started_at: str
    events: list[dict[str, Any]] = Field(default_factory=list)


class AttachedMessage(_WsBase):
    """Server lists every run still going from the screen that asked."""

    type: Literal["attached"] = "attached"
    runs: list[LiveRunMessage] = Field(default_factory=list)


class LogMessage(_WsBase):
    """Server emits a log entry produced by a finished iteration."""

    type: Literal["log"] = "log"
    flow_id: str
    entry: LogEntry


class StepStatusMessage(_WsBase):
    """Server emits a per-step status transition."""

    type: Literal["step_status"] = "step_status"
    flow_id: str
    step: str
    status: str


class StepMessage(_WsBase):
    """Server emits an intermediate step from a running task."""

    type: Literal["step"] = "step"
    flow_id: str
    task: str
    step: IntermediateStep


class HitlRequestMessage(_WsBase):
    """Server requests human input for a paused HITL gate."""

    type: Literal["hitl_request"] = "hitl_request"
    flow_id: str
    task: str = ""
    request_id: str = ""
    inputs: list[dict[str, Any]] = Field(default_factory=list)


class AgentMessageMessage(_WsBase):
    """Server streams a chunk of an interactive agent's prose.

    Emitted per chunk as the agent speaks, so the client can read the
    question before the matching :class:`AgentInputRequestMessage` lands.
    """

    type: Literal["agent_message"] = "agent_message"
    flow_id: str
    task: str = ""
    text: str


class AgentInputRequestMessage(_WsBase):
    """Server asks for the next turn of an interactive harness task."""

    type: Literal["agent_input_request"] = "agent_input_request"
    flow_id: str
    task: str = ""
    request_id: str
    prompt: str


class InputClosedMessage(_WsBase):
    """Server signals that a question no longer waits for an answer."""

    type: Literal["input_closed"] = "input_closed"
    flow_id: str
    request_id: str


class FlowCompleteMessage(_WsBase):
    """Server signals flow finished successfully."""

    type: Literal["flow_complete"] = "flow_complete"
    flow_id: str


class FlowFailedMessage(_WsBase):
    """Server signals flow exited with an error."""

    type: Literal["flow_failed"] = "flow_failed"
    flow_id: str
    error: str = ""


class ErrorMessage(_WsBase):
    """Server signals a transport/parse error not bound to a flow."""

    type: Literal["error"] = "error"
    flow_id: str | None = None
    message: str


ServerMessage = Annotated[
    StartedMessage
    | AttachedMessage
    | LogMessage
    | StepStatusMessage
    | StepMessage
    | HitlRequestMessage
    | AgentMessageMessage
    | AgentInputRequestMessage
    | InputClosedMessage
    | FlowCompleteMessage
    | FlowFailedMessage
    | ErrorMessage,
    Field(discriminator="type"),
]
