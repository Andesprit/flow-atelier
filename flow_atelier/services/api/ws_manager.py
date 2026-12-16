"""The runs ``/ws/run-conduit`` started, and the pages watching them.

One broker serves the whole app. A run belongs to the server: it keeps going,
and its questions stay answerable, while no page is connected. A page that
opens later attaches and is brought up to date.
"""
from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from operator import itemgetter
from typing import Any

from flow_atelier.schemas.api import InputAnswer, InputRequest
from flow_atelier.services.api.run_inputs import RunInputs

#: Hands one JSON envelope to a page. Must not block: it is called by the run.
Viewer = Callable[[dict[str, Any]], None]

# Output envelopes kept per run for a page that attaches later. Older output is
# still in the run's log, which the page gets when the run ends.
OUTPUT_KEPT = 1000
_OUTPUT_TYPES = {"step", "agent_message", "log"}


def _now() -> str:
    return datetime.now(UTC).isoformat()


@dataclass
class LiveRun:
    """One run still going: what it was started with and what it has said."""

    flow_id: str
    conduit_name: str
    run_path: str = ""
    inputs: dict[str, Any] = field(default_factory=dict)
    #: the screen that started it, so a reload shows it there again
    origin: str = "dashboard"
    viewers: set[Viewer] = field(default_factory=set)
    task: asyncio.Task[Any] | None = None
    started_at: str = field(default_factory=_now)
    #: envelopes still waiting for a person, by request id
    questions: dict[str, dict[str, Any]] = field(default_factory=dict)
    _sent: int = 0
    _state: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    _output: deque[tuple[int, dict[str, Any]]] = field(
        default_factory=lambda: deque(maxlen=OUTPUT_KEPT)
    )

    def keep(self, payload: dict[str, Any]) -> None:
        """Remember ``payload``, and when it was sent, for pages that attach later."""
        self._sent += 1
        kept = self._output if payload["type"] in _OUTPUT_TYPES else self._state
        kept.append((self._sent, {**payload, "at": _now()}))

    def snapshot(self) -> dict[str, Any]:
        """Everything a page needs to show this run as it is now."""
        return {
            "flow_id": self.flow_id,
            "conduit_name": self.conduit_name,
            "run_path": self.run_path,
            "inputs": self.inputs,
            "started_at": self.started_at,
            "events": [
                *(e for _, e in sorted([*self._state, *self._output], key=itemgetter(0))),
                *self.questions.values(),
            ],
        }


class WebSocketBroker:
    """Routes flow-scoped traffic between live runs and the pages watching them.

    :param inputs: where questions wait for an answer, shared with ``/mobile``.
    """

    def __init__(self, inputs: RunInputs) -> None:
        """Start with no runs.

        :param inputs: the server's pending-question registry.
        """
        self.inputs = inputs
        self._runs: dict[str, LiveRun] = {}
        # Nested child flow -> the top-level run it belongs to.
        self._roots: dict[str, str] = {}

    def _run_of(self, flow_id: str) -> LiveRun | None:
        """Return the live run ``flow_id`` is, or is nested in."""
        return self._runs.get(self._roots.get(flow_id, flow_id))

    # ------------------------------------------------------------------ flow lifecycle

    def open_run(self, run: LiveRun) -> None:
        """Make ``run`` live.

        :param run: the run about to start.
        """
        self._runs[run.flow_id] = run

    def is_live(self, flow_id: str) -> bool:
        """Return whether ``flow_id`` is a run that has not ended."""
        return flow_id in self._runs

    def adopt(self, child_flow_id: str, flow_id: str) -> None:
        """Route a nested child flow's traffic to the run it belongs to.

        :param child_flow_id: the child flow.
        :param flow_id: the top-level run.
        """
        self._roots[child_flow_id] = flow_id

    def close_run(self, flow_id: str) -> None:
        """Forget a run that ended (idempotent).

        :param flow_id: the top-level run.
        """
        self._runs.pop(flow_id, None)
        self._roots = {c: root for c, root in self._roots.items() if root != flow_id}

    # ------------------------------------------------------------------ pages

    def attach(self, viewer: Viewer, origin: str) -> dict[str, Any]:
        """Show ``viewer`` every live run started from ``origin``.

        :param viewer: the page's outbound queue.
        :param origin: the screen asking.
        :returns: the ``attached`` envelope; what the runs do next follows it.
        """
        runs = [run for run in self._runs.values() if run.origin == origin]
        for run in runs:
            run.viewers.add(viewer)
        return {"type": "attached", "runs": [run.snapshot() for run in runs]}

    def detach(self, viewer: Viewer) -> None:
        """Stop sending to a page that left; its runs go on.

        :param viewer: the page's outbound queue.
        """
        for run in self._runs.values():
            run.viewers.discard(viewer)

    def send(self, payload: dict[str, Any], *, keep: bool = True) -> None:
        """Show ``payload`` to every page watching its run.

        :param payload: JSON-serialisable envelope to send.
        :param keep: whether a page that attaches later gets it too.
        """
        run = self._run_of(payload["flow_id"])
        if run is None:
            return
        if keep:
            run.keep(payload)
        for viewer in list(run.viewers):
            viewer(payload)

    # ------------------------------------------------------------------ questions

    async def ask(self, request: InputRequest, envelope: dict[str, Any]) -> Any:
        """Show a question to every page watching and wait for its answer.

        :param request: the question, as ``GET /mobile/inputs`` lists it.
        :param envelope: the same question for the socket.
        :returns: the answer text for a question, or the answers map for a form.
        """
        envelope = {**envelope, "request_id": request.request_id}
        run = self._run_of(request.flow_id)
        if run is not None:
            run.questions[request.request_id] = envelope
        # Nothing here yields before `ask` is waiting, so no page can answer first.
        self.send(envelope, keep=False)
        try:
            return await self.inputs.ask(request)
        finally:
            if run is not None:
                run.questions.pop(request.request_id, None)
            # Answered elsewhere, or the turn is over: no page should still ask.
            self.send(
                {
                    "type": "input_closed",
                    "flow_id": envelope["flow_id"],
                    "request_id": request.request_id,
                },
                keep=False,
            )

    def answer(self, flow_id: str, request_id: str, payload: InputAnswer) -> None:
        """Hand an answer to the question ``request_id``.

        :param flow_id: the run, or the nested child flow that asked.
        :param request_id: the id issued with the question.
        :param payload: the person's answer.
        :raises KeyError: no such question is waiting for this flow.
        :raises ValueError: the answer does not fit the question.
        """
        self.inputs.answer(self._roots.get(flow_id, flow_id), request_id, payload)

    def answer_form(
        self, flow_id: str, request_id: str | None, answers: dict[str, Any]
    ) -> None:
        """Hand ``answers`` to a waiting ``tool:hitl`` step.

        :param flow_id: the run that asked.
        :param request_id: the id issued with the form; a client that does not
            send one can answer only a single non-approval form.
        :param answers: collected answers keyed by input name.
        :raises KeyError: no form is waiting for this flow.
        :raises ValueError: an answer is missing, or it is not clear which of
            several forms is meant.
        """
        if request_id is None:
            waiting = [r for r in self.inputs.pending(flow_id) if r.kind == "form"]
            if not waiting:
                raise KeyError(flow_id)
            if len(waiting) > 1:
                # A "yes" meant for one gate must never approve another.
                raise ValueError(
                    "several questions are waiting; reload the page and answer again"
                )
            if waiting[0].approval:
                raise ValueError(
                    "approval requires the current request_id. Reload and answer again"
                )
            request_id = waiting[0].request_id
        self.answer(flow_id, request_id, InputAnswer(answers=answers))

    # ------------------------------------------------------------------ cancel

    def cancel(self, flow_id: str) -> None:
        """Best-effort cancel of the run ``flow_id`` (no-op if unknown).

        :param flow_id: flow identifier
        """
        run = self._runs.get(flow_id)
        if run is not None and run.task is not None:
            run.task.cancel()
