"""Notices to the person's phone about flows."""
import json
import time
from datetime import UTC, datetime

import pytest

from flow_atelier.schemas.api import PriorFlow
from flow_atelier.services.web_push import WebPush
from flow_atelier.services.workspace import notices
from tests.test_api.test_work import HOST, new_chat, wait


@pytest.fixture
def sent(monkeypatch):
    """Record what would go to the push providers of two devices."""
    pytest.importorskip("pywebpush")
    posted = []
    monkeypatch.setattr(notices, "WAIT_SECONDS", 0.3)
    monkeypatch.setattr("pywebpush.webpush", lambda **kwargs: posted.append(kwargs))
    return posted


def subscribed(client) -> WebPush:
    push = client.app.state.workspace.notices.push
    push.public_key()
    for name in ("a", "b"):
        push.subscribe(f"https://fcm.googleapis.com/{name}", {}, "https://phone.example")
    return push


def test_a_flow_that_ends_out_of_sight_gives_each_device_one_notice(serve, project, sent):
    client = serve(turns=[{"chunks": ["The sum is **right** now.\nMore."]}])
    subscribed(client)
    id = new_chat(client, project, "Fix the sum")
    wait(client, id)
    deadline = time.monotonic() + 5
    while len(sent) < 2:
        assert time.monotonic() < deadline
        time.sleep(0.05)
    time.sleep(0.5)
    assert [s["subscription_info"]["endpoint"][-1] for s in sent] == ["a", "b"]
    assert json.loads(sent[0]["data"]) == {
        "flow": id, "title": "Fix the sum", "state": "done", "line": "The sum is right now."}
    assert sent[0]["headers"] == {"Urgency": "high"}
    assert sent[0]["vapid_claims"]["sub"] == "https://phone.example"


def test_what_the_person_saw_already_is_no_news(serve, project, sent):
    client = serve(turns=[{"chunks": ["done"]}])
    subscribed(client)
    id = new_chat(client, project, "Fix the sum")
    wait(client, id)
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        socket.send_json({"type": "seen", "session": id})
        time.sleep(0.8)
    assert sent == []


def test_a_device_that_is_gone_is_forgotten(serve, project, monkeypatch):
    pywebpush = pytest.importorskip("pywebpush")
    from requests import Response

    client = serve(turns=[])
    push = subscribed(client)
    gone = Response()
    gone.status_code = 410

    def refuse(**kwargs):
        if kwargs["subscription_info"]["endpoint"].endswith("a"):
            raise pywebpush.WebPushException("gone", response=gone)

    monkeypatch.setattr("pywebpush.webpush", refuse)
    push.send({"flow": "x"}, None)
    with push.connect() as db:
        assert db.execute("SELECT endpoint FROM devices").fetchall() == [
            ("https://fcm.googleapis.com/b",)]


def test_a_run_that_answers_a_flow_gives_no_second_notice(serve, project, sent):
    client = serve(turns=[])
    push = subscribed(client)
    push.told_elsewhere = {"20261221_abcdef12_greet"}
    class Runs:
        settings = client.app.state.atelier.settings

        @staticmethod
        def list_prior_flows(**_):
            now = datetime.now(UTC).isoformat()
            return [PriorFlow(flow_id=f"20261221_abcdef{n}_greet", conduit_name="greet",
                              project="/p", status="completed", finished_at=now) for n in (12, 13)]

    push.deliver(Runs())
    assert len(sent) == 2  # One run, two devices.
