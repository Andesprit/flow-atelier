"""What is left of a person's plans, as their agents tell it."""
import time

from flow_atelier.services.workspace import quota
from flow_atelier.services.workspace.quota import read
from tests.test_api.test_work import chat_view, new_chat, wait

SOON = "2099-01-01T00:00:00.000Z"
QUOTA = {"pools": [{"poolId": "plan", "label": "Plan usage", "meters": [
    {"meterId": "five_hour", "label": "5-hour limit", "usedPercent": 40, "resetsAt": SOON}]}]}


def test_reads_the_limits_of_both_kinds_of_plan():
    assert read({"pools": [
        QUOTA["pools"][0],
        {"poolId": "seven_day_opus", "label": "Opus weekly", "meters": [
            {"meterId": "seven_day", "label": "Weekly limit", "usedPercent": 100,
             "status": "exceeded"}]},
        {"poolId": "other", "label": "Spark", "meters": [
            {"meterId": "primary", "window": "PT5H", "usedPercent": 1},
            {"meterId": "secondary", "label": "Weekly limit", "usedPercent": 2,
             "resetsAt": "no date"}]},
        {"poolId": "credits", "label": "Credits", "meters": [
            {"meterId": "balance", "remaining": 0}]},
        {"poolId": "empty"},
    ]}) == [
        {"name": "5-hour limit", "used": 0.4, "resets": 4070908800.0, "status": "ok"},
        {"name": "Opus weekly", "used": 1, "resets": None, "status": "exceeded"},
        {"name": "Spark, PT5H", "used": 0.01, "resets": None, "status": "ok"},
        {"name": "Spark, Weekly limit", "used": 0.02, "resets": None, "status": "ok"},
    ]
    assert read(None) == read({}) == read({"pools": None}) == []


def share(client, chat):
    return [round(limit["used"], 2) for limit in chat_view(client, chat)["detail"]["plan"]]


def eventually(look, wanted):
    end = time.time() + 15
    while look() != wanted and time.time() < end:
        time.sleep(0.05)
    assert look() == wanted


def test_a_flow_knows_what_is_left_and_so_do_others_of_its_agent(serve, project, monkeypatch):
    client = serve(turns=[{"chunks": ["ok"]}], quota=QUOTA)
    assert client.get("/work/limits").json() == []
    chat = new_chat(client, project)
    eventually(lambda: share(client, chat), [0.4])
    # A turn that follows at once does not ask again.
    client.post(f"/work/chats/{chat}/messages", json={"text": "go"})
    wait(client, chat)
    assert share(client, chat) == [0.4]
    monkeypatch.setattr(quota, "AGAIN_SECONDS", 0)
    client.post(f"/work/chats/{chat}/messages", json={"text": "go"})
    wait(client, chat)
    eventually(lambda: share(client, chat), [0.5])
    [known] = client.get("/work/limits").json()
    assert (known["harness"], known["limits"][0]["name"]) == ("fake", "5-hour limit")
    # A limit that is over says nothing any more.
    client.app.state.workspace.quotas.known["fake"]["limits"][0]["resets"] = 1
    assert share(client, chat) == []


def test_looking_starts_an_agent_that_rests_and_leaves_out_silent_ones(serve, project):
    client = serve(turns=[], quota=QUOTA)
    work = client.app.state.workspace
    one, other = new_chat(client, project), new_chat(client, project, harness="other")
    for chat in (one, other):
        eventually(lambda chat=chat: work.chat(chat)._session is not None, True)
    eventually(lambda: work.quotas._silent, {"other"})
    client.portal.call(work.chat(one).rest)
    work.quotas.known.clear()
    [known] = client.post("/work/limits").json()
    assert (known["harness"], known["limits"][0]["used"]) == ("fake", 0.4)
    assert work.chat(one)._session is None
