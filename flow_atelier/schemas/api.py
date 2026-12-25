"""Request/response DTOs for the FastAPI HTTP layer (snake_case).

Mirrors the SPEC §5–§6 frontend contract. Each DTO is a thin Pydantic v2
shape; complex validation lives on the underlying domain models
(:class:`Conduit`, :class:`TaskDefinition`, :class:`LogEntry`).
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from flow_atelier.schemas.conduit import Conduit, InputSpec, TaskDefinition
from flow_atelier.schemas.interaction import InteractionPolicy
from flow_atelier.schemas.log import LogEntry

_HHMM_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


class PreviewRequest(BaseModel):
    """Preview a run or a scheduler fire using the displayed recipe."""

    model_config = ConfigDict(extra="forbid")
    recipe_scope: str
    run_path: str
    schedule: bool = False


class LaunchPreview(BaseModel):
    """Resolved launch target and access for the local dashboard."""

    run_path: str
    source: Literal["project", "global"]
    recipe_path: str
    effects: list[str]
    launch_digest: str
    timezone: str


class CreateConduitInput(Conduit):
    """Body for ``POST /conduits``: a full conduit definition."""

    # Accepted and dropped, like `OpenPathInput.conduit_name`: `Conduit` now
    # rejects fields it does not know, and a client that POSTs back the object
    # a GET handed it carries the response-only `run_path`. It is the server's
    # own field echoed home, not a misspelled control, so refusing it would
    # break that round trip for nothing. `create_conduit` excludes it before
    # the definition is built, so it still never reaches conduit.yaml.
    run_path: str = ""
    recipe_scope: str | None = Field(default=None, exclude=True)


class UpdateConduitInput(BaseModel):
    """Body for ``PATCH /conduits/:name``: partial update over a conduit."""

    model_config = ConfigDict(extra="forbid")

    recipe_scope: str | None = Field(default=None, exclude=True)
    name: str | None = None
    description: str | None = None
    timeout: int | None = None
    max_concurrency: int | None = None
    # Accepts both shapes `Conduit` accepts: the plain-string shorthand and the
    # full {description, default} object. Reads return the object form, so a
    # string-only annotation made every edit-and-save round trip 422 for any
    # conduit that declares inputs. `update_conduit` re-validates through
    # `Conduit`, which normalizes either shape.
    inputs: dict[str, InputSpec | str] | None = None
    tasks: list[TaskDefinition] | None = None
    interaction: InteractionPolicy | None = None


class ConduitDTO(Conduit):
    """Response shape for conduit reads — the on-disk model plus ``run_path``."""

    # Response-only: never read from or written to conduit.yaml. A run needs a
    # working directory, and the server is the only side that knows where it
    # was started, so it hands the UI a default instead of leaving an empty box
    # the user must hand-type an absolute path into.
    run_path: str = ""
    recipe_scope: str = ""

    @classmethod
    def from_conduit(cls, conduit: Conduit, run_path: str, recipe_scope: str = "") -> ConduitDTO:
        """Build a DTO from a stored conduit plus the server's default run path.

        :param conduit: the conduit as read from disk.
        :param run_path: working directory a run should default to.
        :param recipe_scope: opaque project and resolved recipe identifier.
        :returns: the populated :class:`ConduitDTO`.
        """
        return cls.model_validate({
            **conduit.model_dump(), "run_path": run_path, "recipe_scope": recipe_scope,
        })


class BrokenConduitDTO(BaseModel):
    """A conduit whose file does not load, as ``GET /conduits?broken=true`` lists it."""

    name: str
    #: what ``atelier check`` says about the file
    error: str


class OpenPathInput(BaseModel):
    """Body for ``POST /conduits/open-path``: open a flow's run path."""

    model_config = ConfigDict(extra="forbid")

    # Accepted but unused server-side; the bundled frontend still transmits it,
    # so removing it under extra="forbid" would 422 the live open-path button.
    conduit_name: str
    run_path: str


class OpenPathOutput(BaseModel):
    """Response shape for ``POST /conduits/open-path``."""

    opened: bool


class FlowLogsOutput(BaseModel):
    """Response shape for ``GET /flows/:flow_id/logs``.

    ``logs`` spans the flow and all of its descendants (each entry tagged with
    ``extra["flow_id"]``); ``children`` lists only the flow's direct children.
    """

    run_path: str | None = None
    logs: list[LogEntry] = Field(default_factory=list)
    children: list[str] = Field(default_factory=list)


class FlowTaskView(BaseModel):
    """One task on the run page's map: what it depends on and how far it got."""

    model_config = ConfigDict(extra="forbid")

    name: str
    tool: str
    description: str = ""
    depends_on: list[str] = Field(default_factory=list)
    status: str
    iteration: int = 1
    of: int = 1


class FlowView(BaseModel):
    """Response shape for ``GET /flows/:flow_id``: the run page's map."""

    model_config = ConfigDict(extra="forbid")

    flow_id: str
    conduit_name: str
    status: str
    display_status: str
    started_at: str | None = None
    finished_at: str | None = None
    run_path: str | None = None
    parent_flow_id: str | None = None
    """For a sub-run, the run whose ``parent_task`` started it."""
    parent_task: str | None = None
    current_tasks: list[str] = Field(default_factory=list)
    tasks: list[FlowTaskView] = Field(default_factory=list)


class TaskLogLine(BaseModel):
    """One line of a task's log, as the terminal would show it.

    ``text`` is already condensed and credential-masked, the same way the CLI
    masks what it prints.
    """

    model_config = ConfigDict(extra="forbid")

    at: str | None = None
    kind: str
    text: str
    level: Literal["info", "warn", "error"] = "info"


class TaskLogRound(BaseModel):
    """One iteration of a task and the lines it produced."""

    model_config = ConfigDict(extra="forbid")

    iteration: int
    status: str
    started_at: str | None = None
    duration_seconds: float | None = None
    exit_code: int | None = None
    child_flow_id: str | None = None
    """For a ``tool:conduit`` task, the sub-run this round started."""
    lines: list[TaskLogLine] = Field(default_factory=list)


class TaskLogView(BaseModel):
    """Response shape for ``GET /flows/:flow_id/tasks/:task/log``."""

    model_config = ConfigDict(extra="forbid")

    task: str
    tool: str
    status: str
    reason: str | None = None
    of: int = 1
    rounds: list[TaskLogRound] = Field(default_factory=list)


class RunResult(BaseModel):
    """One task's saved result, as the run page shows it.

    ``state`` keeps apart what a reader would otherwise conflate: ``text`` a
    saved result, ``empty`` a saved empty string, ``none`` a saved null (the
    task recorded no result), ``missing`` no entry for the task at all.
    ``text`` is credential-masked before it is bounded.
    """

    model_config = ConfigDict(extra="forbid")

    task: str
    status: str
    state: Literal["text", "empty", "none", "missing"]
    text: str | None = None
    chars: int = 0
    truncated: bool = False


class RunFailure(BaseModel):
    """A failed task and the bounded, masked words that explain it."""

    model_config = ConfigDict(extra="forbid")

    task: str
    kind: str | None = None
    exit_code: int | None = None
    reason: str | None = None
    channel: str | None = None
    excerpt: str | None = None
    truncated: bool = False


class RunNextStep(BaseModel):
    """One suggested command, from ``atelier diagnose``. Nothing runs it.

    ``command`` is the bare command; ``copy_text`` is what to paste, with the
    project folder (or store) selected so it reaches this run.
    """

    model_config = ConfigDict(extra="forbid")

    what: str
    command: str | None = None
    copy_text: str | None = None
    side_effects: str | None = None
    #: the command starts, resumes or stops work, rather than only reading
    acts: bool = False


class RunSummary(BaseModel):
    """Response shape for ``GET /flows/:flow_id/summary``: result and next step.

    ``final`` is true only for a completed run whose files did not move while
    this was read; otherwise ``results`` are what was saved so far.
    """

    model_config = ConfigDict(extra="forbid")

    flow_id: str
    status: str
    observed_state: str
    observed_certainty: str
    observed_note: str
    settled: bool
    settled_note: str | None = None
    final: bool
    workspace: str | None = None
    store: str
    store_note: str | None = None
    parent_flow_id: str | None = None
    parent_task: str | None = None
    results: list[RunResult] = Field(default_factory=list)
    results_unavailable: str | None = None
    full_results_command: str
    failures: list[RunFailure] = Field(default_factory=list)
    unavailable: list[str] = Field(default_factory=list)
    next_steps: list[RunNextStep] = Field(default_factory=list)


class TaskRoundPatch(BaseModel):
    """A round's current state and the lines it gained since the last update."""

    model_config = ConfigDict(extra="forbid")

    iteration: int
    status: str
    started_at: str | None = None
    duration_seconds: float | None = None
    exit_code: int | None = None
    child_flow_id: str | None = None
    append: list[TaskLogLine] = Field(default_factory=list)


class TaskLogUpdate(BaseModel):
    """What changed in a task's log: its state, and each round that grew.

    A round the client does not have yet arrives with all its lines in
    ``append``.
    """

    model_config = ConfigDict(extra="forbid")

    task: str
    status: str
    reason: str | None = None
    of: int = 1
    rounds: list[TaskRoundPatch] = Field(default_factory=list)


class RunTaskInput(BaseModel):
    """Body for ``POST /tasks/run``: an ad-hoc one-task conduit."""

    model_config = ConfigDict(extra="forbid")

    name: str
    description: str = ""
    task: str
    tool: str
    run_path: str


class RunTaskOutput(BaseModel):
    """Response shape for ``POST /tasks/run``.

    ``success`` is not inferable from the rest: a run that died before its
    first task logged anything returns an empty ``logs`` and a blank
    ``flow_id``, which is byte-identical to a task that produced no output.
    """

    flow_id: str
    logs: list[LogEntry] = Field(default_factory=list)
    success: bool = True
    error: str = ""


class ScheduleConfig(BaseModel):
    """Inline schedule configuration — recurring (days×times) or one-shot."""

    model_config = ConfigDict(extra="forbid")

    mode: Literal["recurring", "once", "interval"]
    name: str = ""
    days: list[int] | None = None
    times: list[str] | None = None
    run_at: datetime | None = None
    every_minutes: int | None = None
    timezone: str | None = None

    @field_validator("timezone")
    @classmethod
    def _validate_timezone(cls, v: str | None) -> str | None:
        """Reject a timezone string ``ZoneInfo`` cannot construct.

        :param v: IANA timezone name to validate, or ``None``.
        :returns: the validated name unchanged, or ``None`` if not provided.
        """
        if v is None:
            return v
        try:
            ZoneInfo(v)
        except (ZoneInfoNotFoundError, ValueError) as e:
            raise ValueError(f"invalid timezone: {v!r}") from e
        return v

    @field_validator("days")
    @classmethod
    def _validate_days(cls, v: list[int] | None) -> list[int] | None:
        """Ensure each entry in ``days`` is an ISO 8601 day-of-week (1..7).

        :param v: list of day numbers to validate, or ``None``.
        :returns: the validated list unchanged, or ``None`` if not provided.
        """
        if v is None:
            return v
        for d in v:
            if d < 1 or d > 7:
                raise ValueError(
                    f"day must be ISO 8601 day-of-week (1..7), got {d!r}"
                )
        return v

    @field_validator("times")
    @classmethod
    def _validate_times(cls, v: list[str] | None) -> list[str] | None:
        """Ensure each entry in ``times`` matches the 24h ``HH:mm`` format.

        :param v: list of time strings to validate, or ``None``.
        :returns: the validated list unchanged, or ``None`` if not provided.
        """
        if v is None:
            return v
        for t in v:
            if not _HHMM_RE.match(t):
                raise ValueError(
                    f"time must be 'HH:mm' 24h string, got {t!r}"
                )
        return v

    @field_validator("every_minutes")
    @classmethod
    def _validate_every_minutes(cls, v: int | None) -> int | None:
        """Ensure ``every_minutes`` is a positive count of minutes.

        :param v: interval in minutes to validate, or ``None``.
        :returns: the validated value unchanged, or ``None`` if not provided.
        """
        if v is not None and v < 1:
            raise ValueError(f"every_minutes must be >= 1, got {v!r}")
        return v

    @field_validator("run_at", mode="before")
    @classmethod
    def _parse_iso(cls, v: Any) -> Any:
        """Parse an ISO 8601 string into a ``datetime``, accepting a trailing ``Z``.

        :param v: raw value; parsed when it is a string, otherwise returned as-is.
        :returns: a ``datetime`` when ``v`` is a valid ISO string, otherwise ``v`` unchanged.
        """
        if isinstance(v, str):
            try:
                return datetime.fromisoformat(v.replace("Z", "+00:00"))
            except ValueError as e:
                raise ValueError(f"invalid ISO 8601 datetime: {v!r}") from e
        return v

    @model_validator(mode="after")
    def _check_mode_fields(self) -> ScheduleConfig:
        """Ensure required fields are present for the selected ``mode``.

        :returns: the validated ``ScheduleConfig`` instance.
        """
        if self.mode == "recurring":
            if not self.days:
                raise ValueError("recurring schedule requires at least one day")
            if not self.times:
                raise ValueError("recurring schedule requires at least one time")
        elif self.mode == "interval":
            if self.every_minutes is None:
                raise ValueError("interval schedule requires every_minutes")
        else:  # once
            if self.run_at is None:
                raise ValueError("once schedule requires run_at")
        return self


class CreateScheduleInput(BaseModel):
    """Body for ``POST /schedules``."""

    model_config = ConfigDict(extra="forbid")

    conduit_name: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    run_path: str
    launch_digest: str | None = Field(default=None, exclude_if=lambda value: value is None)
    schedule: ScheduleConfig

    @model_validator(mode="after")
    def _reject_past_run_at(self) -> CreateScheduleInput:
        """Reject a one-shot whose ``run_at`` is already in the past.

        A past ``run_at`` yields a ``DateTrigger`` that never fires, so the
        schedule installs cleanly but becomes a zombie indistinguishable from
        one that already ran. The check lives here, not on
        :class:`ScheduleConfig`, so persisted :class:`ScheduledJob` records
        (whose ``run_at`` is naturally in the past once fired) still load.

        :returns: the validated input instance.
        """
        run_at = self.schedule.run_at
        if self.schedule.mode == "once" and run_at is not None:
            now = (
                datetime.now(run_at.tzinfo)
                if run_at.tzinfo is not None
                else datetime.now()
            )
            if run_at <= now:
                raise ValueError("once schedule run_at must be in the future")
        return self


class ScheduleRunRecord(BaseModel):
    """One durable record of a scheduler fire: when, outcome, and the flow id.

    ``flow_id`` is nullable because a fire can fail before ``on_flow_started``
    ever runs (e.g. a conduit read error), so there is no run to point at.
    """

    model_config = ConfigDict(extra="forbid")

    ran_at_iso: str
    status: Literal["succeeded", "failed"]
    flow_id: str | None = None


class ScheduledJob(BaseModel):
    """Server-side representation of a persisted schedule (per SPEC §7)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    conduit_name: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    run_path: str
    launch_digest: str | None = Field(default=None, exclude_if=lambda value: value is None)
    schedule: ScheduleConfig
    created_at: int
    runs_completed: int = 0


class PriorFlow(BaseModel):
    """List entry for ``GET /flows``."""

    model_config = ConfigDict(extra="forbid")

    flow_id: str
    conduit_name: str
    project: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    status: str


class InputField(BaseModel):
    """One value a ``tool:hitl`` step asks a person for."""

    model_config = ConfigDict(extra="forbid")

    name: str
    description: str = ""


class InputRequest(BaseModel):
    """A server-owned run waiting for a person: a form or an agent's question.

    ``flow_id`` is the run as ``GET /flows`` lists it. When a nested conduit
    asked, ``sub_flow_id`` names that sub-run.
    """

    model_config = ConfigDict(extra="forbid")

    request_id: str
    flow_id: str
    sub_flow_id: str | None = None
    task: str
    kind: Literal["form", "question"]
    prompt: str
    fields: list[InputField] = Field(default_factory=list)
    asked_at: str
    approval: bool = Field(default=False, exclude_if=lambda value: not value)


class InputAnswer(BaseModel):
    """Body for answering an :class:`InputRequest`: ``answers`` for a form,
    ``answer`` for a question."""

    model_config = ConfigDict(extra="forbid")

    answer: str | None = None
    answers: dict[str, Any] | None = None
