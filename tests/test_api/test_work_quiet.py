"""Flows that are put off or archived by themselves, and what keeps the computer awake."""
import asyncio
import sys
import time

import pytest

from flow_atelier.services.api import awake
from tests.test_api.test_work import chat_view, new_chat, wait
from tests.test_api.test_work_flows import session, use


def view(client, id):
    return chat_view(client, id)["detail"]


def put_off(client, id, until):
    response = client.patch(f"/work/chats/{id}", json={"snoozed": until})
    assert response.status_code == 200, response.text
    return response.json()


def test_a_flow_that_was_put_off_comes_back_as_news(serve, project):
    client = serve(turns=[{"chunks": ["hello"]}])
    id = new_chat(client, project, "Hi")
    wait(client, id)
    assert put_off(client, id, time.time() + 1)["snoozed"]
    assert view(client, id)["state"] == "idle"  # Seen, so it is not among what waits.
    deadline = time.monotonic() + 15
    while view(client, id)["snoozed"]:
        assert time.monotonic() < deadline
        time.sleep(0.2)
    assert view(client, id)["state"] == "done"
    # The person can bring it back too, or write to it.
    put_off(client, id, time.time() + 9999)
    assert put_off(client, id, 0)["snoozed"] is None
    put_off(client, id, time.time() + 9999)
    client.post(f"/work/chats/{id}/messages", json={"text": "Go on"})
    assert view(client, id)["snoozed"] is None


def test_a_question_of_a_subflow_brings_its_flow_back(serve, project):
    client = serve(turns=[{"chunks": ["first"]}])
    parent = new_chat(client, project, "Split this")
    wait(client, parent)
    use(client, parent, "start_flow", task="Do a part", agent="other")
    child = next(s for s in client.app.state.workspace.agents.values() if s.parent == parent)
    wait(client, child.id)
    put_off(client, parent, time.time() + 9999)
    child.waiting = True
    client.portal.call(asyncio.to_thread, lambda: None)
    child._refresh()
    assert view(client, parent)["snoozed"] is None


def test_flows_nobody_uses_go_to_the_archive(serve, project):
    client = serve(turns=[{"chunks": ["a"]}])
    work = client.app.state.workspace
    never = client.patch("/work/settings", json={"archive_after": None}).json()
    assert never["archive_after"] is None
    old, pinned, news, asked, fresh = (new_chat(client, project, "Hi") for _ in range(5))
    for id in (old, pinned, news, asked, fresh):
        wait(client, id)
        session(client, id).unseen = id == news
        session(client, id).updated_at -= 0 if id == fresh else 20 * 86_400
    client.patch(f"/work/chats/{pinned}", json={"pinned": True})
    client.post("/work/later", json={"chat": asked, "message": {"text": "x"},
                                     "at": time.time() + 999})
    work.tidy()
    assert not session(client, old).archived
    settings = client.patch("/work/settings", json={"archive_after": 14}).json()
    assert settings["archive_after"] == 14 and settings["keep_awake"] is True
    assert [id for id, s in work.agents.items() if s.archived] == [old]
    assert client.patch("/work/settings", json={"archive_after": 0}).status_code == 422


def test_what_keeps_the_computer_awake(serve, project):
    client = serve(turns=[{"chunks": ["slow"], "delay_before": 2}])
    work = client.app.state.workspace
    assert (work.awake(False), work.awake(True)) == (None, "-s")
    id = new_chat(client, project, "Hi")
    wait(client, id, state=("working",))
    assert (work.awake(False), work.awake(True)) == ("-i", "-i")
    client.patch("/work/settings", json={"keep_awake": False})
    assert (work.awake(False), work.awake(True)) == (None, "-i")


@pytest.mark.skipif(sys.platform == "win32", reason="the stand-in for caffeinate is a script")
async def test_caffeinate_is_held_only_while_wanted(tmp_path, monkeypatch):
    log = tmp_path / "log"
    fake = tmp_path / "caffeinate"
    fake.write_text(f'#!/bin/sh\necho "$1" >> {log}\ntrap \'echo end >> {log}; exit\' TERM\n'
                    'while :; do sleep 0.05; done\n')
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}:/usr/bin:/bin")
    monkeypatch.setattr(awake, "LOOK_SECONDS", 0.02)
    want = "-i"
    task = asyncio.create_task(awake.stay_awake(lambda: want))

    async def until(lines):
        async with asyncio.timeout(10):
            while (log.read_text().split() if log.exists() else []) != lines:
                await asyncio.sleep(0.02)

    await until(["-i"])
    want = None
    await until(["-i", "end"])
    want = "-s"
    await until(["-i", "end", "-s"])
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await until(["-i", "end", "-s", "end"])
