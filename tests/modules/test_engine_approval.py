"""A ``tool:hitl`` task with ``approval: true`` lets the run go on only on a yes.

The rule under test: a rejection fails the gate, so no dependent runs and the
run ends failed with a reason that says "approval rejected". It is an answer,
not a failed try: no loop and no retry asks again. A resume does ask again.
"""
from __future__ import annotations

import asyncio
from typing import Any

import pytest

from flow_atelier.modules.engine import Engine
from flow_atelier.schemas.conduit import Conduit
from flow_atelier.schemas.log import ExecutionResult
from flow_atelier.schemas.progress import FlowStatus, TaskStatus
from flow_atelier.services.executor.base import ExecutorBase
from flow_atelier.services.executor.conduit import ConduitExecutor
from flow_atelier.services.executor.hitl import ApprovalRejected, HitlExecutor
from flow_atelier.services.store.filesystem import FilesystemStore


class Recorder(ExecutorBase):
    """Succeed at every shell step, remembering which ones ran."""

    def __init__(self) -> None:
        self.ran: list[str] = []

    async def execute(self, task, resolved_command, context):
        self.ran.append(task.name)
        return ExecutionResult(output=f"{task.name} done", stdout=f"{task.name} done")


@pytest.fixture
def store(tmp_path):
    return FilesystemStore(tmp_path / ".atelier")


@pytest.fixture
def answers(monkeypatch):
    """Script what the person types; an empty list is closed stdin."""
    script: list[str] = []

    async def respond(prompt: str, hint: str = "") -> str:
        if not script:
            raise EOFError
        return script.pop(0)

    monkeypatch.setattr("flow_atelier.cli.rendering.multiline_input.multiline_input", respond)
    return script


def _engine(store) -> tuple[Engine, Recorder]:
    bash = Recorder()
    return Engine(
        {"tool:hitl": HitlExecutor(), "tool:bash": bash, "tool:conduit": ConduitExecutor()}, store,
    ), bash


def _conduit(name: str, tasks: list[dict[str, Any]]) -> Conduit:
    return Conduit.model_validate({
        "name": name, "description": "d",
        "tasks": [{"description": "d", **task} for task in tasks],
    })


GATE = {"name": "approve", "description": "d", "tool": "tool:hitl", "approval": True,
        "task": "Ship it?", "inputs": {"ok": "Ship it?"}}


def _step(name: str, *depends_on: str) -> dict[str, Any]:
    return {"name": name, "description": "d", "tool": "tool:bash", "task": "x",
            "depends_on": list(depends_on)}


async def test_yes_runs_the_dependents(store, answers):
    answers[:] = [" Yes "]
    engine, bash = _engine(store)
    flow_id = await engine.run(_conduit("t", [GATE, _step("deploy", "approve")]), {})

    assert bash.ran == ["deploy"]
    assert store.read_progress(flow_id).status == FlowStatus.completed
    assert store.read_outputs(flow_id)["approve"] == "ok: 'yes'"
    assert store.read_input(flow_id)["ok"] == "yes"


@pytest.mark.parametrize(("given", "said"), [
    (["no"], "answered 'no'"),
    ([""], "no answer"),
    (["yes please"], "answered 'yes please'"),
    ([], "no answer"),
], ids=["no", "empty", "not-quite-yes", "closed-stdin"])
async def test_anything_else_fails_the_run_before_any_dependent(store, answers, given, said):
    answers[:] = given
    engine, bash = _engine(store)
    conduit = _conduit("t", [
        GATE, _step("deploy", "approve"), _step("announce", "deploy"),
        _step("declined", "approve.output.not_match(yes)"),
    ])
    with pytest.raises(ApprovalRejected, match="task 'approve' failed: approval rejected: ") as exc:
        await engine.run(conduit, {})

    assert said in str(exc.value)
    assert bash.ran == []
    [flow_id] = store.list_flows()
    progress = store.read_progress(flow_id)
    assert progress.status == FlowStatus.failed
    assert progress.tasks["approve"].status == TaskStatus.failed
    assert progress.tasks["approve"].reason == f"approval rejected: {said}"
    assert progress.tasks["announce"].status == TaskStatus.cancelled
    [entry] = store.read_logs(flow_id)
    assert entry.extra["approval_rejected"] is True
    assert "ok" not in store.read_input(flow_id)


async def test_a_value_gate_takes_any_answer_as_before(store, answers):
    answers[:] = ["no"]
    engine, bash = _engine(store)
    gate = {**GATE, "approval": False}
    flow_id = await engine.run(_conduit("t", [gate, _step("deploy", "approve")]), {})

    assert bash.ran == ["deploy"]
    assert store.read_outputs(flow_id)["approve"] == "ok: 'no'"


@pytest.mark.parametrize("given", [["no", "yes"], ["y", "no", "yes"]], ids=["first", "second"])
@pytest.mark.parametrize("loop", [{}, {"until": "output.match(never)"}], ids=["plain", "until"])
async def test_a_repeated_gate_stops_at_the_first_no(store, answers, given, loop):
    answers[:] = given
    engine, _ = _engine(store)
    with pytest.raises(ApprovalRejected):
        await engine.run(_conduit("t", [{**GATE, "repeat": 3, **loop}]), {})
    assert answers == ["yes"]


@pytest.mark.parametrize("shape", ["inline", "named", "deep"])
@pytest.mark.parametrize("loop", [
    {"repeat": 3, "until": "output.match(never)"},
    {"repeat": 3, "until": "output.match(never)", "on_failed_try": "fail"},
    {"repeat": 3},
    {"retries": 2},
    {"repeat": 3, "until": "output.match(never)", "retries": 2},
], ids=["until", "fail", "plain", "retries", "until-retries"])
async def test_no_loop_or_retry_around_the_gate_asks_again(store, answers, shape, loop):
    answers[:] = ["no", "yes", "yes"]
    body = [_step("change"), {**GATE, "depends_on": ["change"]}, _step("apply", "approve")]
    if shape == "deep":
        store.write_conduit(_conduit("gate", [GATE]))
        body[1] = {"name": "approve", "description": "d", "tool": "tool:conduit",
                   "task": "gate", "depends_on": ["change"], "retries": 1}
    call = {"name": "work", "tool": "tool:conduit", **loop}
    if shape == "named":
        store.write_conduit(_conduit("body", body))
        call["task"] = "body"
    else:
        call = {**call, "tasks": body}
        call["task"] = "~inline~outer~work"
    outer = _conduit("outer", [call, _step("deploy", "work")])
    store.write_conduit(outer)
    engine, bash = _engine(store)
    with pytest.raises(ApprovalRejected, match="approval rejected: answered 'no'"):
        await engine.run(outer, {})

    assert answers == ["yes", "yes"], "the person was asked once"
    assert bash.ran == ["change"]
    [flow_id] = [f for f in store.list_flows() if f.split("_")[-1] == "outer"]
    progress = store.read_progress(flow_id)
    assert progress.status == FlowStatus.failed
    assert progress.tasks["work"].status == TaskStatus.failed
    assert "[tool:" in progress.tasks["work"].reason, "the reason names the nested gate"
    assert progress.tasks["deploy"].status == TaskStatus.cancelled
    [entry] = store.read_logs(flow_id)
    assert entry.extra["approval_rejected"] is True
    assert "failed_try" not in entry.extra


async def test_resume_asks_again_and_uses_the_new_answer(store, answers):
    answers[:] = ["no"]
    engine, bash = _engine(store)
    conduit = _conduit("t", [_step("build"), {**GATE, "depends_on": ["build"]},
                             _step("deploy", "approve")])
    with pytest.raises(ApprovalRejected):
        await engine.run(conduit, {})
    [flow_id] = store.list_flows()

    answers[:] = ["still no"]
    with pytest.raises(ApprovalRejected, match="still no"):
        await engine.run(conduit, store.read_input(flow_id), resume_from=flow_id)
    assert bash.ran == ["build"]

    answers[:] = ["yes"]
    await engine.run(conduit, store.read_input(flow_id), resume_from=flow_id)
    assert (answers, bash.ran) == ([], ["build", "deploy"])
    assert store.read_progress(flow_id).status == FlowStatus.completed


async def test_resume_of_a_loop_asks_again_in_the_same_try(store, answers):
    answers[:] = ["no"]
    outer = _conduit("outer", [
        {"name": "work", "tool": "tool:conduit", "task": "~inline~outer~work", "repeat": 3,
         "until": "output.match(apply done)",
         "tasks": [_step("change"), {**GATE, "depends_on": ["change"]}, _step("apply", "approve")]},
        _step("deploy", "work"),
    ])
    store.write_conduit(outer)
    engine, bash = _engine(store)
    with pytest.raises(ApprovalRejected):
        await engine.run(outer, {})
    [flow_id] = [f for f in store.list_flows() if f.split("_")[-1] == "outer"]

    answers[:] = ["yes"]
    await engine.run(outer, store.read_input(flow_id), resume_from=flow_id)
    assert (answers, bash.ran) == ([], ["change", "apply", "deploy"])
    assert store.read_progress(flow_id).tasks["work"].iteration == 1


async def test_a_no_stops_parallel_work_like_any_failure(store, answers):
    answers[:] = ["no"]

    class Slow(Recorder):
        async def execute(self, task, resolved_command, context):
            await asyncio.sleep(30)

    engine = Engine({"tool:hitl": HitlExecutor(), "tool:bash": Slow()}, store)
    with pytest.raises(ApprovalRejected):
        await asyncio.wait_for(engine.run(_conduit("t", [GATE, _step("other")]), {}), 10)
    [flow_id] = store.list_flows()
    assert store.read_progress(flow_id).tasks["other"].status == TaskStatus.cancelled
