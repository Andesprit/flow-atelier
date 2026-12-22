"""Messages that are sent at a later time, once or again and again."""
import time
from datetime import datetime, timedelta

import pytest

from flow_atelier.services.workspace.later import following
from tests.test_api.conftest import git
from tests.test_api.test_work import HOST, chat_view, new_chat, said, wait


def plans(client):
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        while (message := socket.receive_json())["type"] != "later":
            pass
        return message["plans"]


def plan(client, seconds=3600, **body):
    return client.post("/work/later", json={
        "message": {"text": "Go on"}, "at": time.time() + seconds, **body})


def due(client, id):
    """Let the time of a plan come."""
    later = client.app.state.workspace.later
    later.get(id)["at"] = time.time() - 1
    client.portal.call(later.due)


def flows(client):
    return client.app.state.workspace.agents


@pytest.mark.parametrize("every, days", [("day", [1, 2, 3, 4, 5]), ("weekday", [1, 4, 5, 6, 7]),
                                         ("week", [7, 14, 21, 28, 35])])
@pytest.mark.skipif(not hasattr(time, "tzset"), reason="Windows has one zone per computer")
def test_a_repeated_time_stays_the_same_on_the_clock(every, days, monkeypatch, request):
    request.addfinalizer(time.tzset)
    monkeypatch.setenv("TZ", "Europe/Madrid")
    time.tzset()
    first = datetime(2026, 10, 22, 9, 0)  # A Thursday, with summer time ending on Sunday.
    at, found = first.timestamp(), []
    for _ in days:
        at = following(at, every, at)
        found.append(datetime.fromtimestamp(at))
    assert found == [first + timedelta(days=n) for n in days]


def test_what_was_missed_is_sent_once():
    now = time.time()
    assert following(now - 10 * 3600 - 60, "hour", now) == pytest.approx(now + 3540, abs=1)


def test_a_message_is_sent_to_its_flow_when_the_time_comes(serve, project):
    client = serve(turns=[{"chunks": ["first"]}, {"chunks": ["second"]}])
    chat = new_chat(client, project, "one")
    wait(client, chat)
    client.patch(f"/work/chats/{chat}", json={"archived": True})
    assert plan(client, chat=chat).status_code == 204
    (planned,) = plans(client)
    assert (planned["text"], planned["chat"], planned["every"]) == ("Go on", chat, None)
    client.portal.call(client.app.state.workspace.later.due)
    assert said(wait(client, chat)) == ["first"]

    due(client, planned["id"])
    view = wait(client, chat)
    assert said(view) == ["first", "second"]
    assert not view["detail"]["archived"]
    assert plans(client) == []


def test_a_repeated_message_opens_a_flow_each_time(serve, project):
    client = serve(turns=[{"chunks": ["the news"]}])
    assert plan(client, space=str(project), harness="fake", level="edits", every="day",
                apart=True).status_code == 204
    (planned,) = plans(client)
    for count in (1, 2):
        due(client, planned["id"])
        assert len(flows(client)) == count
        for id in flows(client):
            assert said(wait(client, id)) == ["the news"]
    assert len({chat.space for chat in flows(client).values()} | {str(project)}) == 3
    (after,) = plans(client)
    assert after["at"] > time.time() + 80_000
    assert after["ran"] and after["flow"] in flows(client) and after["error"] is None

    client.patch(f"/work/later/{planned['id']}", json={"on": False})
    due(client, planned["id"])
    assert len(flows(client)) == 2


def test_a_repeated_flow_does_not_run_twice_at_once(serve, project):
    client = serve(turns=[{"chunks": ["slow"], "delay_before": 2}])
    plan(client, space=str(project), harness="fake", every="hour")
    id = plans(client)[0]["id"]
    due(client, id)
    due(client, id)
    assert len(flows(client)) == 1
    assert "not done yet" in plans(client)[0]["error"]


def test_a_plan_that_fails_stays_in_the_list_and_does_not_try_again(serve, project, tmp_path):
    folder = tmp_path / "gone"
    folder.mkdir()
    git(folder, "init", "-b", "main")
    client = serve(turns=[{"chunks": ["x"]}])
    client.post("/work/spaces", json={"path": str(folder)})
    assert plan(client, space=str(folder), harness="fake").status_code == 204
    folder.rename(tmp_path / "moved")
    id = plans(client)[0]["id"]
    due(client, id)
    (failed,) = plans(client)
    assert failed["error"] and not failed["on"]
    assert client.post(f"/work/later/{id}/now").status_code == 422
    (tmp_path / "moved").rename(folder)
    assert client.post(f"/work/later/{id}/now").status_code == 204
    assert plans(client) == []


def test_plans_are_changed_taken_back_and_kept_over_a_restart(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["x"]}])
    chat = new_chat(client, project)
    plan(client, chat=chat)
    plan(client, chat=chat, message={"text": "Another"})
    first, second = plans(client)
    noon = int(time.time()) + 7200
    client.patch(f"/work/later/{first['id']}", json={"at": noon, "every": "week", "text": "Now"})
    assert client.delete(f"/work/later/{second['id']}").json()["text"] == "Another"
    assert client.delete(f"/work/later/{second['id']}").status_code == 422

    client.portal.call(client.app.state.workspace.stop)
    (kept,) = plans(client)
    assert (kept["text"], kept["at"], kept["every"]) == ("Now", noon, "week")
    assert chat_view(client, chat)["detail"]["title"] == "Go on", "an empty flow stays"

    client.delete(f"/work/chats/{chat}")
    assert plans(client) == []
    assert not (tmp_path / "user/later.json").exists()


def test_a_plan_that_can_never_work_is_refused(serve, project):
    client = serve(turns=[])
    here = {"space": str(project), "harness": "fake"}
    assert plan(client, -3600, **here).status_code == 422
    assert plan(client, 400 * 86_400, **here).status_code == 422
    assert plan(client, space=str(project), harness="nobody").status_code == 422
    assert plan(client, chat="nobody").status_code == 404
    assert plan(client, **here, message={"text": " "}).status_code == 422
    assert plan(client, **here, every="minute").status_code == 422
    assert plans(client) == []


def test_a_flow_says_when_its_plan_can_be_used_again(serve, project):
    resets = int(time.time()) + 3600
    meta = {"_claude/rateLimit": {"status": "rejected", "resetsAt": resets,
                                  "rateLimitType": "five_hour", "utilization": 1}}
    client = serve(turns=[
        {"chunks": ["Working"], "usage_limit": {"data": {"errorKind": "rate_limit"},
                                                "meta": meta}},
        {"chunks": ["You've hit your usage limit. Try again in 2 hours."]},
        {"chunks": ["Fine"]},
    ])
    chat = new_chat(client, project, "one")
    view = wait(client, chat)
    notice = [i for i in view["items"] if i["kind"] == "notice"][-1]
    assert (view["detail"]["state"], notice["resets"]) == ("failed", resets)
    assert view["detail"]["usage"]["plan"] == [
        {"name": "5 hours", "used": 1, "resets": resets, "status": "rejected"}]
    client.post(f"/work/chats/{chat}/messages", json={"text": "two"})
    notice = [i for i in wait(client, chat)["items"] if i["kind"] == "notice"][-1]
    assert notice["resets"] == pytest.approx(time.time() + 7200, abs=30)
    client.post(f"/work/chats/{chat}/messages", json={"text": "three"})
    assert wait(client, chat)["detail"]["state"] != "failed"
