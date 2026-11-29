"""WebSocketBroker unit tests."""
from __future__ import annotations

import asyncio

import pytest

from flow_atelier.schemas.api import InputAnswer, InputField
from flow_atelier.services.api import ws_manager
from flow_atelier.services.api.run_inputs import RunInputs, RunScope
from flow_atelier.services.api.ws_manager import LiveRun, WebSocketBroker


@pytest.fixture
def broker() -> WebSocketBroker:
    """Provide a broker with two live runs, ``T-1`` and ``T-2``."""
    broker = WebSocketBroker(RunInputs())
    for flow_id in ("T-1", "T-2"):
        broker.open_run(LiveRun(flow_id, "hello"))
    return broker


def _attach(broker: WebSocketBroker, origin: str = "dashboard") -> tuple[list, list]:
    """Attach a recording page; return what it is sent and what it was shown."""
    sent: list[dict] = []
    return sent, broker.attach(sent.append, origin)["runs"]


async def _ask(broker: WebSocketBroker, kind: str = "question", flow_id: str = "T-1"):
    """Ask something and return the waiting task and its request id."""
    fields = [InputField(name="q", description="?")] if kind == "form" else []
    request = RunScope(broker.inputs, flow_id).request(kind, "your reply:", fields)
    task = asyncio.create_task(
        broker.ask(request, {"type": "agent_input_request", "flow_id": flow_id})
    )
    await asyncio.sleep(0)
    return task, request.request_id


async def test_send_reaches_the_pages_watching_that_run(broker):
    """Every attached page gets the envelope; one that left does not."""
    here, _ = _attach(broker)
    also, _ = _attach(broker)
    gone: list[dict] = []
    broker.attach(gone.append, "dashboard")
    broker.detach(gone.append)
    broker.send({"type": "log", "flow_id": "T-1"})
    broker.send({"type": "log", "flow_id": "T-ghost"})
    assert here == also == [{"type": "log", "flow_id": "T-1"}]
    assert gone == []


async def test_a_page_that_attaches_later_gets_what_it_missed_in_order(broker):
    """The snapshot replays a run, its nested child runs included."""
    broker.adopt("C-1", "T-1")
    broker.send({"type": "started", "flow_id": "T-1"}, keep=False)
    broker.send({"type": "step_status", "flow_id": "T-1", "step": "a", "status": "running"})
    broker.send({"type": "started", "flow_id": "C-1", "parent_flow_id": "T-1"})
    broker.send({"type": "agent_message", "flow_id": "C-1", "text": "hi"})
    broker.send({"type": "step_status", "flow_id": "T-1", "step": "a", "status": "completed"})
    _, [first, second] = _attach(broker)
    assert [(e["type"], e["flow_id"]) for e in first["events"]] == [
        ("step_status", "T-1"), ("started", "C-1"), ("agent_message", "C-1"),
        ("step_status", "T-1"),
    ]
    assert all(e["at"] >= first["started_at"] for e in first["events"])
    assert second["events"] == []


async def test_only_the_newest_output_is_replayed(broker, monkeypatch):
    """A chatty run stays bounded, and never loses a step's status."""
    monkeypatch.setattr(ws_manager, "OUTPUT_KEPT", 2)
    broker.open_run(LiveRun("T-3", "chatty", origin="kanban"))
    broker.send({"type": "step_status", "flow_id": "T-3", "step": "a", "status": "running"})
    for text in "abc":
        broker.send({"type": "agent_message", "flow_id": "T-3", "text": text})
    _, [run] = _attach(broker, "kanban")
    assert [e["type"] for e in run["events"]] == ["step_status"] + ["agent_message"] * 2
    assert [e["text"] for e in run["events"][1:]] == ["b", "c"]


async def test_a_run_that_ended_is_not_live(broker):
    """Closing a run drops it and its child runs (idempotent)."""
    broker.adopt("C-1", "T-1")
    broker.close_run("T-1")
    broker.close_run("T-1")
    sent, runs = _attach(broker)
    assert [r["flow_id"] for r in runs] == ["T-2"]
    broker.send({"type": "log", "flow_id": "C-1"})
    assert sent == []
    assert not broker.is_live("T-1") and broker.is_live("T-2")


async def test_cancel_stops_only_that_run(broker):
    """Cancel reaches the run's task; an unknown flow is a no-op."""
    run = LiveRun("T-3", "hello", task=asyncio.create_task(asyncio.sleep(60)))
    broker.open_run(run)
    await asyncio.sleep(0)
    broker.cancel("T-ghost")
    broker.cancel("T-1")  # no task yet
    assert not run.task.cancelling()
    broker.cancel("T-3")
    with pytest.raises(asyncio.CancelledError):
        await run.task


# ── questions ─────────────────────────────────────────────────────────────


async def test_a_question_waits_with_no_page_and_is_shown_on_attach(broker):
    """A question asked while nobody watches is there for the next page."""
    task, request_id = await _ask(broker)
    sent, [run, _] = _attach(broker)
    assert [(e["type"], e["request_id"]) for e in run["events"]] == [
        ("agent_input_request", request_id)
    ]
    broker.answer("T-1", request_id, InputAnswer(answer="blue"))
    assert await task == "blue"
    assert sent == [{"type": "input_closed", "flow_id": "T-1", "request_id": request_id}]
    assert broker.attach(sent.append, "dashboard")["runs"][0]["events"] == []


async def test_concurrent_questions_do_not_take_each_others_answers(broker):
    """Two simultaneous prompts in one flow stay independent."""
    task_a, id_a = await _ask(broker)
    task_b, id_b = await _ask(broker)
    assert id_a != id_b
    broker.answer("T-1", id_b, InputAnswer(answer="for-b"))
    assert await task_b == "for-b"
    assert not task_a.done()
    broker.answer("T-1", id_a, InputAnswer(answer="for-a"))
    assert await task_a == "for-a"


async def test_a_question_takes_one_answer_from_its_own_run(broker):
    """Unknown id, wrong run, or already answered: refused."""
    task, request_id = await _ask(broker)
    for flow_id, rid in (("T-1", "not-a-request"), ("T-2", request_id)):
        with pytest.raises(KeyError):
            broker.answer(flow_id, rid, InputAnswer(answer="x"))
    assert not task.done()
    broker.answer("T-1", request_id, InputAnswer(answer="blue"))
    with pytest.raises(KeyError):
        broker.answer("T-1", request_id, InputAnswer(answer="again"))
    await task
    with pytest.raises(KeyError):
        broker.answer("T-1", request_id, InputAnswer(answer="late"))


async def test_a_cancelled_question_is_withdrawn(broker):
    """A turn that was cancelled leaves nothing to answer, on any page."""
    sent, _ = _attach(broker)
    task, request_id = await _ask(broker)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert sent[-1]["type"] == "input_closed"
    with pytest.raises(KeyError):
        broker.answer("T-1", request_id, InputAnswer(answer="late"))


async def test_a_child_flow_answers_through_the_run_it_belongs_to(broker):
    """A nested interactive step prompts, and is answered, under its own id."""
    broker.adopt("C-1", "T-1")
    task, request_id = await _ask(broker)
    broker.answer("C-1", request_id, InputAnswer(answer="blue"))
    assert await task == "blue"


async def test_a_form_answer_without_an_id_goes_to_the_only_form(broker):
    """Clients that send only the flow id keep working."""
    question, _ = await _ask(broker)
    form, _ = await _ask(broker, "form")
    with pytest.raises(ValueError, match="q"):
        broker.answer_form("T-1", None, {})
    broker.answer_form("T-1", None, {"q": "y"})
    assert await form == {"q": "y"}
    with pytest.raises(KeyError):
        broker.answer_form("T-1", None, {"q": "y"})
    question.cancel()


async def test_a_form_answer_without_an_id_is_refused_while_several_wait(broker):
    """A "yes" meant for one gate must never approve another."""
    first, first_id = await _ask(broker, "form")
    second, second_id = await _ask(broker, "form")
    with pytest.raises(ValueError, match="several questions are waiting"):
        broker.answer_form("T-1", None, {"q": "yes"})
    await asyncio.sleep(0)
    assert not first.done() and not second.done()
    assert [r.request_id for r in broker.inputs.pending("T-1")] == [first_id, second_id]
    broker.answer_form("T-1", second_id, {"q": "z"})
    broker.answer_form("T-1", first_id, {"q": "y"})
    assert (await first, await second) == ({"q": "y"}, {"q": "z"})
