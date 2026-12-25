"""WsHitlExecutor tests."""
from __future__ import annotations

import asyncio
from typing import Any

import pytest
import yaml

from flow_atelier.schemas.conduit import TaskDefinition, ToolType
from flow_atelier.services.api.run_inputs import RunInputs
from flow_atelier.services.api.ws_hitl import WsHitlExecutor
from flow_atelier.services.api.ws_manager import WebSocketBroker
from flow_atelier.services.executor.base import FlowContext
from flow_atelier.services.executor.hitl import ApprovalRejected
from flow_atelier.services.store.filesystem import FilesystemStore


@pytest.fixture
def store(tmp_path):
    """Filesystem-backed store fixture pre-seeded with a hello conduit.

    :param tmp_path: pytest temp directory fixture.
    """
    s = FilesystemStore(tmp_path / ".atelier")
    conduit_dir = s.base_dir / "conduits" / "hello"
    conduit_dir.mkdir(parents=True)
    (conduit_dir / "conduit.yaml").write_text(
        "name: hello\ndescription: d\ntasks:\n  - t: {description: d, task: echo, tool: tool:bash, depends_on: []}\n"
    )
    return s


class _FakeBroker:
    """Minimal broker stub returning a fixed answer map.

    :param answers: the ``hitl_answer`` payload the WebSocket client "sent".
    """

    def __init__(self, answers: dict[str, Any]) -> None:
        self.answers = answers
        self.inputs = RunInputs()
        self.sent = []

    async def ask(self, request, envelope):
        self.sent.append(envelope)
        return self.answers


def _task() -> TaskDefinition:
    """Build a HITL TaskDefinition that declares two inputs."""
    return TaskDefinition(
        name="ask",
        description="d",
        task="I need some details:",
        tool=ToolType.hitl,
        depends_on=[],
        inputs={"confirm": "type yes", "notes": "any notes"},
    )


async def test_ws_hitl_collects_complete_answers(store):
    """A complete answer set succeeds and is persisted.

    :param store: filesystem store fixture.
    """
    flow_id = store.create_flow("hello", {})
    ctx = FlowContext(flow_id=flow_id, store=store, inputs={})
    broker = _FakeBroker({"confirm": "yes", "notes": "all good"})

    result = await WsHitlExecutor(broker, flow_id).execute(
        _task(), "I need some details:", ctx
    )

    assert result.exit_code == 0
    assert yaml.safe_load(result.output) == {"confirm": "yes", "notes": "all good"}
    assert ctx.inputs["confirm"] == "yes"
    on_disk = yaml.safe_load((store._flow_dir(flow_id) / "input.yaml").read_text())
    assert on_disk["confirm"] == "yes"
    assert on_disk["notes"] == "all good"


async def test_ws_hitl_missing_input_fails_loud(store):
    """An answer set omitting a declared input fails instead of under-resolving.

    :param store: filesystem store fixture.
    """
    flow_id = store.create_flow("hello", {})
    ctx = FlowContext(flow_id=flow_id, store=store, inputs={})
    broker = _FakeBroker({"confirm": "yes"})  # 'notes' omitted

    result = await WsHitlExecutor(broker, flow_id).execute(
        _task(), "I need some details:", ctx
    )

    assert result.exit_code == 1
    assert "notes" in result.stderr
    assert result.output == ""
    # Nothing should have been half-persisted from the incomplete answer set.
    assert "confirm" not in ctx.inputs


def _approval(name: str = "approve") -> TaskDefinition:
    """Build a HITL TaskDefinition that asks for an approval."""
    return TaskDefinition(
        name=name, description="d", task="Ship it?", tool=ToolType.hitl,
        approval=True, inputs={"ok": "deploy to production"},
    )


async def test_ws_approval_accepts_a_yes_and_says_only_yes_continues(store):
    """The dashboard shows the rule in the question it already displays.

    :param store: filesystem store fixture.
    """
    flow_id = store.create_flow("hello", {})
    ctx = FlowContext(flow_id=flow_id, store=store, inputs={})
    broker = _FakeBroker({"ok": " YES "})

    result = await WsHitlExecutor(broker, flow_id).execute(_approval(), "Ship it?", ctx)

    assert (result.exit_code, result.output) == (0, "ok: 'yes'")
    assert ctx.inputs["ok"] == "yes"
    [field] = broker.sent[0]["inputs"]
    assert field["name"] == "ok"
    assert field["description"].startswith("Ship it?\n\ndeploy to production")
    assert "y or yes approves" in field["description"]


@pytest.mark.parametrize("answers", [
    {"ok": "no"}, {"ok": ""}, {}, {"ok": None}, {"ok": True}, {"other": "yes"},
])
async def test_ws_approval_rejects_everything_else(store, answers):
    """Nothing is saved, so a resume cannot read the old answer back.

    :param store: filesystem store fixture.
    :param answers: the answer map a client sent.
    """
    flow_id = store.create_flow("hello", {})
    ctx = FlowContext(flow_id=flow_id, store=store, inputs={})
    with pytest.raises(ApprovalRejected, match="^approval rejected: "):
        await WsHitlExecutor(_FakeBroker(answers), flow_id).execute(_approval(), "Ship it?", ctx)
    assert ctx.inputs == store.read_input(flow_id) == {}


async def test_parallel_approvals_require_the_current_request_id(store):
    """A stale or unaddressed yes must never approve the other form."""
    flow_id = store.create_flow("hello", {})
    broker = WebSocketBroker(RunInputs())
    executor = WsHitlExecutor(broker, flow_id)

    def start(name: str) -> asyncio.Task:
        ctx = FlowContext(flow_id=flow_id, store=store, inputs={})
        return asyncio.create_task(executor.execute(_approval(name), "Ship it?", ctx))

    first, second = start("legal"), start("security")
    await asyncio.sleep(0)
    one, two = broker.inputs.pending(flow_id)
    assert all("y or yes approves" in req.fields[0].description for req in (one, two))
    with pytest.raises(ValueError, match="several"):
        broker.answer_form(flow_id, None, {"ok": "yes"})
    broker.answer_form(flow_id, one.request_id, {"ok": "yes"})
    assert (await first).exit_code == 0
    with pytest.raises(KeyError):
        broker.answer_form(flow_id, one.request_id, {"ok": "yes"})
    with pytest.raises(ValueError, match="approval requires"):
        broker.answer_form(flow_id, None, {"ok": "yes"})
    assert not second.done()
    broker.answer_form(flow_id, two.request_id, {"ok": "no"})
    with pytest.raises(ApprovalRejected):
        await second
