"""A flow that goes on in another folder, and an agent that starts anew."""
import asyncio
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from flow_atelier.services.workspace import git as repository
from flow_atelier.services.workspace.git import WorkspaceError
from tests.test_api.conftest import git, rename
from tests.test_api.test_work import new_chat, said, wait


@pytest.fixture
def heard(tmp_path):
    """Return what the agents were asked, each request as they got it."""
    folder = tmp_path / "heard"
    folder.mkdir()

    def read():
        files = sorted(folder.glob("*.jsonl"), key=lambda file: file.stat().st_mtime)
        return [json.loads(line) for file in files for line in file.read_text().splitlines()]

    read.path = str(folder)
    return read


def write(client, chat, text):
    client.post(f"/work/chats/{chat}/messages", json={"text": text}).raise_for_status()
    return wait(client, chat, state=("done", "failed"))


def move(client, chat, space=None, files=False):
    return client.post(f"/work/chats/{chat}/move", json={"space": space, "files": files})


@pytest.mark.parametrize("reload", ["resume", None], ids=["it remembers", "it does not"])
def test_a_flow_goes_on_in_a_worktree_with_its_changes(serve, project, heard, reload):
    script = {"reload": reload} if reload else {}
    client = serve(record_path=heard.path, resumed_turns=[{"chunks": ["there"]}], turns=[
        {"chunks": ["here"], "write": {"path": "new.txt", "text": "made\n"}}], **script)
    chat = new_chat(client, project, "Fix the login")
    wait(client, chat)

    moved = move(client, chat, files=True).json()
    there = Path(moved["space"])
    assert there.name == "atelier-fix-the-login" and there != project
    assert (there / "new.txt").read_text() == (project / "new.txt").read_text() == "made\n"

    view = write(client, chat, "Go on")
    assert view["items"][3]["text"] == "This flow goes on in atelier/fix-the-login."
    asked = json.dumps(heard()[-1])
    assert "moved this conversation to another folder" in asked
    assert json.dumps(str(there))[1:-1] in asked
    # One that remembers hears only what is new.
    assert ("Fix the login" in asked.split("next message")[0]) is (reload is None)
    # What an earlier turn changed can still be read and undone.
    turn = next(i for i in view["items"] if i["kind"] == "turn_end")
    assert client.get("/work/diff", params={
        "space": moved["space"], "path": "new.txt", "before": turn["before"],
        "after": turn["after"]}).json()["patch"]


def test_a_flow_comes_back_from_its_worktree_with_its_commits(serve, project):
    client = serve(turns=[{"chunks": ["a"]}])
    tree = client.post("/work/worktrees", json={"space": str(project), "task": "One"}).json()
    chat = new_chat(client, tree["path"], "one")
    wait(client, chat)
    (Path(tree["path"]) / "app.py").write_text("one\ntwo\nthree\n")
    git(tree["path"], "commit", "-am", "third")
    (project / "app.py").write_text("zero\none\ntwo\nfour\n")

    answer = move(client, chat, str(project), files=True)
    assert "Both sides changed the same lines in app.py" in answer.json()["detail"]
    assert answer.status_code == 409  # The page offers to let an agent do it.
    assert (project / "app.py").read_text() == "zero\none\ntwo\nfour\n"

    (project / "app.py").write_text("zero\none\ntwo\n")
    assert move(client, chat, str(project), files=True).json()["space"] == str(project)
    assert (project / "app.py").read_text() == "zero\none\ntwo\nthree\n"


def test_a_flow_stays_in_its_repository_and_moves_only_when_it_rests(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["a"], "delay_before": 3}])
    other = tmp_path / "other"
    other.mkdir()
    git(other, "init", "-b", "main")
    client.post("/work/spaces", json={"path": str(other)})
    chat = new_chat(client, project, "one")
    assert "Stop the agent" in move(client, chat).json()["detail"]
    assert "Stop the agent" in client.post(f"/work/chats/{chat}/restart").json()["detail"]
    client.post(f"/work/chats/{chat}/stop")
    wait(client, chat)
    assert "not copies of the same" in move(client, chat, str(other)).json()["detail"]
    assert "not one of your open folders" in move(client, chat, "/nowhere").json()["detail"]
    assert len(client.get("/work/spaces").json()["spaces"][0]["worktrees"]) == 0


@pytest.fixture
def slowly(monkeypatch):
    """Make the work take a second to arrive, and return a way to do more meanwhile."""
    bring = repository.bring

    async def late(*folders):
        await asyncio.sleep(1)
        return await bring(*folders)

    monkeypatch.setattr(repository, "bring", late)
    with ThreadPoolExecutor() as pool:
        def begin(*what, **more):
            going = pool.submit(move, *what, **more)
            time.sleep(0.6)
            return going

        yield begin


def test_a_message_written_during_a_move_waits_for_it(serve, project, heard, slowly):
    client = serve(record_path=heard.path, turns=[{"chunks": ["a"]}, {"chunks": ["b"]}])
    chat = new_chat(client, project, "one")
    wait(client, chat)
    going = slowly(client, chat, files=True)
    client.post(f"/work/chats/{chat}/messages", json={"text": "Go on"}).raise_for_status()
    assert "on its way" in move(client, chat).json()["detail"]
    there = going.result().json()["space"]
    view = wait(client, chat, state=("done",))
    assert [i["kind"] for i in view["items"]][-4:] == ["notice", "user", "assistant", "turn_end"]
    assert json.dumps(there)[1:-1] in json.dumps(heard()[-1])


def test_an_agent_in_the_other_folder_begins_after_the_work_arrived(serve, project, slowly):
    client = serve(turns=[{"chunks": ["a"], "write": {"path": "new.txt", "text": "its own\n"}}])
    chat = new_chat(client, project)
    tree = client.post("/work/worktrees", json={"space": str(project), "branch": "side"}).json()
    other = new_chat(client, tree["path"])
    (project / "new.txt").write_text("brought\n")
    going = slowly(client, chat, tree["path"], files=True)
    client.post(f"/work/chats/{other}/messages", json={"text": "Write"}).raise_for_status()
    assert going.result().status_code == 200
    turn = next(i for i in wait(client, other, state=("done",))["items"]
                if i["kind"] == "turn_end")
    assert (Path(tree["path"]) / "new.txt").read_text() == "its own\n"
    patch = client.get("/work/diff", params={
        "space": tree["path"], "path": "new.txt", "before": turn["before"],
        "after": turn["after"]}).json()["patch"]
    assert "-brought" in patch and "+its own" in patch


def test_a_move_that_fails_leaves_no_worktree(serve, project, monkeypatch):
    async def fail(*_):
        raise WorkspaceError("The disk is full")

    client = serve(turns=[])
    chat = new_chat(client, project)
    monkeypatch.setattr(repository, "bring", fail)
    assert "disk is full" in move(client, chat, files=True).json()["detail"]
    assert client.get("/work/spaces").json()["spaces"][0]["worktrees"] == []
    monkeypatch.undo()
    assert move(client, chat, files=True).status_code == 200


def test_a_flow_of_a_deleted_worktree_stays_in_its_repository(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["a"]}])
    other = tmp_path / "other"
    other.mkdir()
    git(other, "init", "-b", "main")
    client.post("/work/spaces", json={"path": str(other)})
    tree = client.post("/work/worktrees", json={"space": str(project), "branch": "side"}).json()
    chat = new_chat(client, tree["path"], "one")
    wait(client, chat)
    client.request("DELETE", "/work/worktrees", params={
        "space": str(project), "path": tree["path"]}).raise_for_status()
    assert not Path(tree["path"]).exists()
    assert "not copies of the same" in move(client, chat, str(other)).json()["detail"]
    assert move(client, chat, str(project), files=True).json()["space"] == str(project)


def test_a_flow_without_a_project_can_get_one(serve, project):
    client = serve(turns=[{"chunks": ["a"]}])
    loose = client.post("/work/spaces/none").json()["path"]
    chat = new_chat(client, loose, "An idea")
    wait(client, chat)
    assert move(client, chat, str(project)).json()["space"] == str(project)


def test_an_agent_starts_again_and_remembers(serve, project):
    client = serve(reload="resume", turns=[{"chunks": ["before"]}],
                   resumed_turns=[{"chunks": ["after"]}])
    chat = new_chat(client, project, "one")
    wait(client, chat)
    assert client.post(f"/work/chats/{chat}/restart").status_code == 204
    assert said(write(client, chat, "two")) == ["before", "after"]


def test_flows_go_on_where_their_renamed_folder_is(serve, project, tmp_path, heard):
    old, now = tmp_path / "shop", tmp_path / "store"
    old.mkdir()
    git(old, "init", "-b", "main")
    git(old, "commit", "--allow-empty", "-m", "one")
    client = serve(record_path=heard.path, turns=[{"chunks": ["a"]}])
    space = client.post("/work/spaces", json={"path": str(old)}).json()["path"]
    client.put("/work/actions", json={
        "space": space, "actions": [{"name": "test", "command": "pytest", "setup": False}]})
    tree = client.post("/work/worktrees", json={"space": space, "task": "One"}).json()["path"]
    chat, apart = new_chat(client, space, "Fix it"), new_chat(client, tree, "In a worktree")
    wait(client, chat), wait(client, apart)
    client.post("/work/later", json={
        "message": {"text": "Look"}, "at": time.time() + 9000, "every": None, "chat": None,
        "space": space, "harness": "fake", "level": "ask", "picked": {}})

    rename(client, old, now)
    assert client.get("/work/spaces").json()["lost"] == [
        {"path": space, "listed": True, "trees": [tree]}]
    assert client.post("/work/spaces/found", json={
        "path": space, "now": str(tmp_path / "nowhere")}).status_code == 422
    answer = client.post("/work/spaces/found", json={"path": space, "now": str(now)})
    assert answer.status_code == 200, answer.text
    found = answer.json()["path"]

    spaces = client.get("/work/spaces").json()
    shop = next(s for s in spaces["spaces"] if s["path"] == found)
    assert spaces["lost"] == [] and shop["actions"][0]["name"] == "test"
    # Git knows the worktree again, in which a flow never left its place.
    assert [t["path"] for t in shop["worktrees"]] == [tree]
    git(Path(tree), "status")  # Raises when it does not.
    assert write(client, chat, "Go on")["detail"]["state"] != "failed"
    assert any(found in part["text"] for part in heard()[-1])
    assert write(client, apart, "Go on")["detail"]["state"] != "failed"
    # One that is still there does not give its flows away.
    refused = client.post("/work/spaces/found", json={"path": found, "now": str(project)})
    assert refused.status_code == 422
