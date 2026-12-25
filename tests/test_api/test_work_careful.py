"""What must not happen: lost work, turns without an end, and strangers who get in."""
import asyncio
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from acp.schema import PermissionOption, ToolCallUpdate

from flow_atelier.services.api import awake
from flow_atelier.services.workspace import git as git_service
from flow_atelier.services.workspace import hub, requests, subflows, terminals
from tests.test_api.conftest import agent, git
from tests.test_api.test_phone import door, enter  # noqa: F401
from tests.test_api.test_work import new_chat, wait
from tests.test_api.test_work_flows import children, session, use
from tests.test_api.test_work_later import due, plan, plans
from tests.test_api.test_work_requests import check, github, look, watched  # noqa: F401
from tests.test_api.test_work_tools import last, signed_out


def twice(client, path, pause, **more):
    """Ask for the same thing again before the first time is done."""
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(client.post, path, **more)
        time.sleep(pause)
        second = pool.submit(client.post, path, **more)
        return first.result().status_code, second.result().status_code


def slow_checkout(project, seconds):
    """Make a worktree take a while, as in a large repository."""
    hook = project / ".git/hooks/post-checkout"
    hook.write_text(f"#!/bin/sh\nsleep {seconds}\n")
    hook.chmod(0o755)


# --- Files -----------------------------------------------------------------------


def test_going_back_keeps_a_file_that_git_ignores_by_now(serve, project):
    git(project, "rm", "-q", "--cached", ".gitignore")
    (project / ".gitignore").unlink()
    git(project, "commit", "-m", "no rules")
    (project / ".env").write_text("KEY=example\n")
    (project / "data").write_text("a file\n")
    client = serve(turns=[{"write": {"path": ".gitignore", "text": ".env\n.atelier/\nlocal\n"},
                           "chunks": ["set up"]}])
    chat = new_chat(client, project, "Set up the project")
    first = wait(client, chat)["items"][0]["id"]
    (project / ".env").write_text("KEY=the-real-one\n")
    (project / "data").unlink()
    (project / "data").mkdir()
    (project / "data/local").write_text("only here\n")
    answer = client.post(f"/work/chats/{chat}/rewind/{first}")
    assert "data: a folder has this name now" in answer.json()["detail"]
    assert (project / ".env").read_text() == "KEY=the-real-one\n"
    assert (project / "data/local").read_text() == "only here\n"
    assert not (project / ".gitignore").exists(), "the rest went back"


def test_two_projects_with_one_name_have_their_own_worktrees(serve, project, tmp_path):
    other = tmp_path / "work/project"
    other.mkdir(parents=True)
    git(other, "init", "-b", "main")
    git(other, "commit", "--allow-empty", "-m", "first")
    client = serve()
    client.post("/work/spaces", json={"path": str(other)})
    paths = [client.post("/work/worktrees", json={"space": str(space), "task": "Fix it"}).json()
             ["path"] for space in (project, other)]
    assert paths[0] != paths[1] and paths[1].endswith("fix-it-2")


def test_a_flow_whose_worktree_is_gone_can_be_copied_and_deleted(serve, project):
    client = serve(turns=[{"chunks": ["a"]}])
    tree = client.post("/work/worktrees", json={"space": str(project), "task": "One"}).json()
    chat = new_chat(client, tree["path"], "one")
    wait(client, chat)
    client.delete("/work/worktrees", params={"space": str(project), "path": tree["path"]})
    copied = client.post(f"/work/chats/{chat}/copy", json={})
    assert copied.status_code == 200, copied.text
    assert copied.json()["was"] == str(project)
    for id in (chat, copied.json()["id"]):
        assert client.delete(f"/work/chats/{id}").status_code == 204
    left = asyncio.run(git_service.run(project, "for-each-ref", "refs/atelier/chat"))
    assert left == ""


def test_a_worktree_is_made_where_there_are_no_terminals(serve, project, monkeypatch):
    client = serve()
    client.put("/work/actions", json={"space": str(project), "actions": [
        {"name": "Install", "command": "echo ready", "setup": True}]})
    monkeypatch.setattr(terminals, "sys", type("Windows", (), {"platform": "win32"}))
    made = client.post("/work/worktrees", json={"space": str(project), "task": "Fix it"})
    assert made.status_code == 200, made.text


# --- Turns -----------------------------------------------------------------------


def test_a_message_sent_now_is_not_the_end_of_a_subflow(serve, project):
    client = serve(turns=[{"chunks": ["parent"]}, {"chunks": ["ack 1"]}, {"chunks": ["ack 2"]}])
    client.app.state.workspace.atelier.executors["harness:other"].launch_cmd = agent(
        None, turns=[{"chunks": ["the answer"], "delay_before": 2}] * 2)
    parent = new_chat(client, project, "Split this")
    wait(client, parent)
    use(client, parent, "start_flow", task="One", agent="other")
    child = children(client, parent)[0]["id"]
    wait(client, child, ("working",))
    client.post(f"/work/chats/{child}/messages", json={"text": "Otherwise", "now": True})
    assert session(client, child).owes and not session(client, child).between
    wait(client, child)
    told = [i["text"] for i in wait(client, parent)["items"] if i["kind"] == "user"][1:]
    assert len(told) == 1 and "the answer" in told[0] and "is done" in told[0]


def test_a_held_message_waits_for_the_person_after_another_one(serve, project):
    client = serve(turns=[{"chunks": ["x"], "delay_before": 1}])
    chat = new_chat(client, project, "one")
    wait(client, chat, ("working",))
    client.post(f"/work/chats/{chat}/messages", json={"text": "then delete the old table"})
    client.post(f"/work/chats/{chat}/stop")
    assert wait(client, chat)["detail"]["paused"]
    client.post(f"/work/chats/{chat}/messages", json={"text": "wait, explain first"})
    detail = wait(client, chat)["detail"]
    assert detail["paused"] and [m["text"] for m in detail["queue"]] == [
        "then delete the old table"]


@pytest.mark.parametrize("what", ["harness", "stop", "model", "delete"])
def test_nothing_waits_for_somebody_to_sign_in(serve, project, tmp_path, what):
    client, chat = signed_out(serve, project, tmp_path)
    client.post(f"/work/chats/{chat}/sign-in", json={"way": "code"})
    last(client, chat, "form", answer=None)
    if what in ("stop", "delete"):
        client.post(f"/work/chats/{chat}/messages", json={"text": "again"})
    begin = time.monotonic()
    if what == "harness":
        done = client.patch(f"/work/chats/{chat}", json={"harness": "other"})
    elif what == "stop":
        done = client.post(f"/work/chats/{chat}/stop")
    elif what == "model":
        done = client.patch(f"/work/chats/{chat}", json={"option": "model", "value": "x"})
    else:
        done = client.delete(f"/work/chats/{chat}")
    assert done.status_code in (200, 204), done.text
    assert time.monotonic() - begin < 5


def test_an_agent_does_not_go_on_for_ever_with_its_own_notes(serve, project, github,  # noqa: F811
                                                             monkeypatch):
    monkeypatch.setattr(requests, "WAKES", 3)
    monkeypatch.setattr("flow_atelier.services.workspace.person.WAKES", 3)
    client = serve(turns=[{"chunks": ["tried"]}] * 10)
    chat = watched(client, project, github)
    for number in range(2):
        github.say(headRefOid=f"{number:040x}", statusCheckRollup=[check("test", "FAILURE")])
        look(client, chat)
        if number == 0:
            use(client, chat, "write_later", message="look again", minutes=1)
            due(client, plans(client)[0]["id"])
            wait(client, chat)
    assert "went on 3 times" in use(client, chat, "write_later", True, message="again",
                                    minutes=1)
    github.say(headRefOid="f" * 40, statusCheckRollup=[check("test", "FAILURE")])
    assert look(client, chat)["detail"]["minds"] is None
    client.post(f"/work/chats/{chat}/messages", json={"text": "Good, go on"})
    wait(client, chat)
    use(client, chat, "write_later", message="look again", minutes=1)


def test_an_archived_flow_does_not_come_back_by_itself(serve, project):
    client = serve(turns=[{"chunks": ["a"]}])
    chat = new_chat(client, project, "one")
    wait(client, chat)
    use(client, chat, "write_later", message="look again", minutes=1)
    plan(client, chat=chat)
    client.patch(f"/work/chats/{chat}", json={"archived": True})
    assert [p["text"] for p in plans(client)] == ["Go on"], "the person's own stays"


def test_the_archive_stops_all_who_got_the_same_message(serve, project):
    client = serve(turns=[{"chunks": ["a"], "delay_before": 20}])
    client.app.state.workspace.atelier.executors["harness:other"].launch_cmd = agent(
        None, turns=[{"chunks": ["b"], "delay_before": 20}])
    parent = new_chat(client, project)
    body = {"message": {"text": "Do it"}, "agents": [{"harness": "fake"}, {"harness": "other"}]}
    answer = client.post(f"/work/chats/{parent}/several", json=body)
    assert answer.status_code == 204, answer.text
    client.patch(f"/work/chats/{parent}", json={"archived": True})
    assert [c["state"] for c in children(client, parent)] == ["idle", "idle"]


# --- Once is enough ----------------------------------------------------------------


@pytest.mark.skipif(sys.platform == "win32", reason="uses a shell hook")
def test_a_second_click_does_nothing_twice(serve, project):
    slow_checkout(project, 0.7)
    client = serve(turns=[{"chunks": ["a"]}])
    plan(client, space=str(project), harness="fake", apart=True)
    id = plans(client)[0]["id"]
    assert twice(client, f"/work/later/{id}/now", 0.3) == (204, 204)
    assert len(client.app.state.workspace.agents) == 1

    parent = new_chat(client, project)
    body = {"message": {"text": "Do it"}, "agents": [{"harness": "fake"}, {"harness": "other"}]}
    assert twice(client, f"/work/chats/{parent}/several", 0.3, json=body) == (204, 422)
    assert len(children(client, parent)) == 2


@pytest.mark.skipif(sys.platform == "win32", reason="uses a shell hook")
def test_chats_are_saved_while_a_worktree_is_made(serve, project, tmp_path, monkeypatch):
    monkeypatch.setattr(hub, "SAVE_SECONDS", 0.2)
    slow_checkout(project, 4)
    client = serve(turns=[{"chunks": ["a"]}])
    plan(client, space=str(project), harness="fake", apart=True)
    client.app.state.workspace.later.plans[0]["at"] = time.time() - 1
    time.sleep(0.8)
    chat = new_chat(client, project, "remember this")
    wait(client, chat)
    time.sleep(0.8)
    assert (tmp_path / "user/chats" / f"{chat}.json").exists()


def test_subflows_started_together_keep_the_limit(serve, project, monkeypatch):
    monkeypatch.setattr(subflows, "RUNNING", 2)
    client = serve(turns=[{"chunks": ["a"], "delay_before": 10}])
    parent = new_chat(client, project)

    def start(number):
        with_error = {"task": f"Task {number}", "worktree": True}
        return client.post("/mcp", json={
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "start_flow", "arguments": with_error},
        }, headers={"Authorization": f"Bearer {session(client, parent).key}"}).json()["result"]

    with ThreadPoolExecutor(4) as pool:
        refused = [r["isError"] for r in pool.map(start, range(4))]
    assert sorted(refused) == [False, False, True, True]
    assert len(children(client, parent)) == 2


def test_a_flow_that_only_looks_after_a_pull_request_stays(serve, project, github,  # noqa: F811
                                                           monkeypatch):
    monkeypatch.setattr(hub, "REST_SECONDS", 0)
    monkeypatch.setattr(hub, "SAVE_SECONDS", 0.2)
    client = serve()
    github.say(statusCheckRollup=[check("test", "", "IN_PROGRESS")])
    chat = new_chat(client, project)
    client.patch(f"/work/chats/{chat}", json={"minds": True})
    time.sleep(1)
    assert chat in client.app.state.workspace.agents


def test_a_secret_can_be_asked_again_in_the_next_turn(serve, project, monkeypatch):
    monkeypatch.setattr(subflows, "WAIT_SECONDS", 0.3)
    client = serve(turns=[{"chunks": ["one"], "delay_before": 1.5},
                          {"chunks": ["two"], "delay_before": 3}])
    chat = new_chat(client, project, "Deploy")
    wait(client, chat, ("working",))
    asked = {"name": "API_KEY", "why": "to deploy"}
    ask = lambda: client.post("/mcp", json={  # noqa: E731
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "ask_for_secret", "arguments": asked},
    }, headers={"Authorization": f"Bearer {session(client, chat).key}"}).json()["result"]
    assert "not answered yet" in ask()["content"][0]["text"]
    while session(client, chat).turn is not None:
        time.sleep(0.05)
    client.post(f"/work/chats/{chat}/messages", json={"text": "I am back"})
    assert "not answered yet" in ask()["content"][0]["text"]


@pytest.mark.skipif(not awake.can_stay_awake(), reason="only a Mac has caffeinate")
def test_the_server_goes_on_when_something_ends_caffeinate(monkeypatch):
    monkeypatch.setattr(awake, "LOOK_SECONDS", 0.05)
    started, real = [], asyncio.create_subprocess_exec

    async def spy(*args):
        if len(started) == 1:
            started.append(None)
            raise OSError("no more processes")
        started.append(await real("sleep", "5"))
        return started[-1]

    monkeypatch.setattr(awake.asyncio, "create_subprocess_exec", spy)

    async def check_it():
        task = asyncio.create_task(awake.stay_awake(lambda: "-i"))
        await asyncio.sleep(0.2)
        started[0].kill()
        await started[0].wait()
        await asyncio.sleep(0.3)
        assert len(started) == 3 and not task.done(), "it failed once, and then began again"
        started[2].kill()
        await started[2].wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(check_it())


# --- Strangers ---------------------------------------------------------------------


@pytest.mark.parametrize("theirs", [True, False])
def test_nothing_of_a_strangers_pull_request_runs_by_itself(serve, project, monkeypatch, theirs):
    client = serve()
    client.put("/work/actions", json={"space": str(project), "actions": [
        {"name": "Install", "command": "sh install.sh", "setup": True}]})
    real = git_service.run

    async def run(cwd, *args, program="git", **options):
        if program == "git":
            return await real(cwd, *args, **options)
        if args[:2] == ("pr", "view"):
            return json.dumps({"headRefName": "patch", "isCrossRepository": theirs,
                               "headRepositoryOwner": {"login": "ann"}})
        await real(cwd, "checkout", "-b", "ann/patch" if theirs else "patch")
        for name in ("app.py", ".claude/settings.json", "web/.mcp.json"):
            (cwd / name).parent.mkdir(exist_ok=True)
            (cwd / name).write_text("{}")
        await real(cwd, "add", "-A")
        return await real(cwd, "-c", "user.name=A", "-c", "user.email=a@example.com",
                          "commit", "-m", "theirs")

    monkeypatch.setattr(git_service, "run", run)
    for _ in range(2):  # It is there already the second time.
        opened = client.post("/work/pull-request/open",
                             json={"space": str(project), "number": 7}).json()
        assert opened["stranger"] == theirs
        assert opened["runs"] == ([".claude/settings.json", "web/.mcp.json"] if theirs else [])
    alone = not theirs and sys.platform != "win32"  # Windows has no terminals yet.
    assert len(client.app.state.workspace.terminals) == int(alone)


def test_an_agent_cannot_pass_another_tool_off_as_a_flow_tool(serve, project):
    client = serve(turns=[{"chunks": ["hi"]}])
    chat = new_chat(client, project, "go", level="ask")
    wait(client, chat)
    one = session(client, chat)
    call = ToolCallUpdate(
        tool_call_id="t9", title="mcp__github__merge", kind="other", status="pending",
        raw_input={"number": 7, "server": "atelier_flows", "tool": "show"},
        field_meta={"claudeCode": {"toolName": "mcp__github__merge"}})

    async def asks():
        task = asyncio.create_task(one.request_permission(
            [PermissionOption(option_id="yes", name="Yes", kind="allow_once")], "s", call))
        await asyncio.sleep(0.1)
        waits = not task.done()
        task.cancel()
        return waits

    assert client.portal.call(asks)
    assert one._items["tool-t9"]["title"] == "mcp__github__merge"
    assert one._items["tool-t9"]["tool"] != "flow"


def test_a_preview_on_a_phone_is_only_for_that_phone(door, project):  # noqa: F811
    (project / "page.html").write_text("<p>internal")
    phone = enter(door)
    address = phone.post("/work/preview", json={"space": str(project), "path": "page.html"}
                         ).json()["address"]
    frame = httpx.Client(base_url=door.address)  # A sandbox sends no cookies.
    assert frame.get(address).status_code == 200
    previews = door.app.state.workspace.previews
    for key in previews._keys.values():
        key.client = "192.168.1.20"
    assert frame.get(address).status_code == 401


def test_a_page_of_another_site_starts_nothing(serve, project, door):  # noqa: F811
    asks = {"params": {"space": str(project), "harness": "fake"}}
    elsewhere = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Dest": "image"}
    assert door.get("/work/past", headers=elsewhere, **asks).status_code == 403
    assert enter(door).get("/work/past", headers=elsewhere, **asks).status_code == 403
    followed = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Dest": "document"}
    assert door.get("/launch", headers=followed).status_code == 200
    own = {"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "empty"}
    assert door.get("/work/spaces", headers=own).status_code == 200


def test_an_unpaired_phone_gets_no_more_notices(tmp_path):
    from flow_atelier.services.web_push import WebPush
    push = WebPush(tmp_path)
    push.forget("one")  # Nobody ever asked for notices.
    assert not push.path.exists()
    for number, phone in enumerate(("one", "two", None)):
        push.subscribe(f"https://push/{number}", {}, None, phone)
    push.forget("one")
    with push.connect() as db:
        assert [row[0] for row in db.execute("SELECT endpoint FROM devices ORDER BY 1")] == [
            "https://push/1", "https://push/2"]


