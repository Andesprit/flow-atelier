"""The workspace API: folders, files, git, agent chats and terminals."""
import asyncio
import contextlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from threading import Thread

import pytest
from acp.schema import ToolCallProgress, ToolCallStart

from flow_atelier.services.workspace import git as git_service
from flow_atelier.services.workspace import hub
from flow_atelier.services.workspace.terminals import Terminal, _program
from tests.test_api.conftest import agent, git

HOST = {"host": "localhost"}
MODES = {
    "current": "default",
    "available": [
        {"id": "default", "name": "Default"},
        {"id": "acceptEdits", "name": "Accept edits"},
        {"id": "plan", "name": "Plan"},
        {"id": "bypassPermissions", "name": "Bypass"},
    ],
}
ALLOW = [
    {"id": "yes", "label": "Allow", "kind": "allow_once"},
    {"id": "no", "label": "Reject", "kind": "reject_once"},
]


def chat_view(client, chat_id):
    """Read a chat the way a page does: from its first messages on the socket."""
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        socket.receive_json()
        socket.send_json({"type": "watch", "session": chat_id})
        while (message := socket.receive_json())["type"] != "items":
            pass
        return message


def wait(client, chat_id, state=("idle", "done", "failed"), timeout=30):
    deadline = time.monotonic() + timeout
    while True:
        view = chat_view(client, chat_id)
        if view["detail"]["state"] in state and not view["detail"]["connecting"]:
            return view
        assert time.monotonic() < deadline, view
        time.sleep(0.05)


def reached(record, timeout=30):
    """Wait until the agent writes a message to its record, so a stop has something to stop."""
    deadline = time.monotonic() + timeout
    while not record.exists():
        assert time.monotonic() < deadline
        time.sleep(0.02)


def new_chat(client, project, text=None, **body):
    message = {"message": {"text": text}} if text else {}
    response = client.post(
        "/work/chats", json={"space": str(project), "harness": "fake", **message, **body}
    )
    assert response.status_code == 200, response.text
    return response.json()["id"]


def kinds(view):
    return [item["kind"] for item in view["items"]]


def said(view):
    return [item["text"] for item in view["items"] if item["kind"] == "assistant"]


# --- Folders and files -----------------------------------------------------------


def test_files_are_listed_read_and_saved(serve, project):
    client = serve()
    space = {"space": str(project)}
    (project / "ignored").mkdir()
    (project / "ignored/x").write_text("x")
    assert client.get("/work/files", params=space).json()["files"] == [".gitignore", "app.py"]

    opened = client.get("/work/file", params={**space, "path": "app.py"}).json()
    assert opened["text"] == "one\ntwo\n"
    saved = client.put("/work/file", json={
        **space, "path": "app.py", "text": "changed\n", "digest": opened["digest"]})
    assert saved.status_code == 200
    assert (project / "app.py").read_text() == "changed\n"

    # The page still has the first digest: another writer's work must not be lost.
    late = client.put("/work/file", json={
        **space, "path": "app.py", "text": "lost\n", "digest": opened["digest"]})
    assert late.status_code == 409
    assert (project / "app.py").read_text() == "changed\n"


@pytest.mark.parametrize("path", ["../outside", "/etc/hosts", ".git/config", "", "link/secret"])
def test_files_outside_a_folder_are_refused(serve, project, tmp_path, path):
    (tmp_path / "elsewhere").mkdir()
    (tmp_path / "elsewhere/secret").write_text("secret")
    (project / "link").symlink_to(tmp_path / "elsewhere")
    client = serve()
    for response in (
        client.get("/work/file", params={"space": str(project), "path": path}),
        client.put("/work/file", json={"space": str(project), "path": path, "text": "x"}),
        client.delete("/work/file", params={"space": str(project), "path": path}),
    ):
        assert response.status_code == 422, response.text
    assert (tmp_path / "elsewhere/secret").read_text() == "secret"


def test_a_folder_that_was_not_added_is_refused(serve, tmp_path):
    other = tmp_path / "other"
    other.mkdir()
    client = serve()
    assert client.get("/work/files", params={"space": str(other)}).status_code == 422
    assert client.post("/work/spaces", json={"path": str(other)}).status_code == 200
    assert client.get("/work/files", params={"space": str(other)}).json()["files"] == []
    client.delete("/work/spaces", params={"path": str(other)})
    assert client.get("/work/files", params={"space": str(other)}).status_code == 422


def test_a_folder_of_repositories_lists_and_compares_each(serve, project):
    client = serve()
    client.post("/work/spaces", json={"path": str(project.parent)})
    space = {"space": str(project.parent)}
    (project / "app.py").write_text("one\n2\n")
    assert "project/app.py" in client.get("/work/files", params=space).json()["files"]
    found = client.get("/work/changes", params=space).json()
    assert (found["repos"], found["repo"]) == (["project"], "project")
    patch = client.get("/work/diff", params={**space, "repo": "project", "path": "app.py"})
    assert "+2" in patch.json()["patch"]
    hits = client.get("/work/search", params={**space, "q": "ONE"}).json()["hits"]
    assert hits == [{"path": "project/app.py", "line": 1, "text": "one"}]


# --- Git -----------------------------------------------------------------------------


def test_changes_diff_and_commit_only_the_chosen_files(serve, project):
    client = serve()
    space = {"space": str(project)}
    (project / "app.py").write_text("one\nTWO\n")
    (project / "new file.txt").write_text("a\nb\n")
    found = client.get("/work/changes", params=space).json()
    assert found["branch"]["name"] == "main"
    assert [(f["path"], f["status"], f["added"], f["removed"]) for f in found["files"]] == [
        ("app.py", "M", 1, 1), ("new file.txt", "?", 2, 0)]
    patch = client.get("/work/diff", params={**space, "path": "new file.txt"}).json()["patch"]
    assert "+a\n+b\n" in patch

    done = client.post("/work/commit", json={
        **space, "message": "Add a file", "paths": ["new file.txt"]})
    assert done.status_code == 200, done.text
    left = client.get("/work/changes", params=space).json()["files"]
    assert [f["path"] for f in left] == ["app.py"]
    log = subprocess.run(["git", "log", "-1", "--format=%s"], cwd=project, capture_output=True)
    assert log.stdout == b"Add a file\n"


def test_discarded_changes_can_be_brought_back(serve, project):
    client = serve()
    space = {"space": str(project)}
    (project / "app.py").write_text("mine\n")
    (project / "new.txt").write_text("new\n")
    gone = client.post("/work/discard", json={**space, "paths": ["app.py", "new.txt"]}).json()
    assert (project / "app.py").read_text() == "one\ntwo\n"
    assert not (project / "new.txt").exists()
    back = client.post("/work/restore", json={**space, **gone})
    assert back.status_code == 204, back.text
    assert (project / "app.py").read_text() == "mine\n"
    assert (project / "new.txt").read_text() == "new\n"


def test_discarding_unstages_too(serve, project):
    client = serve()
    (project / "app.py").write_text("mine\n")
    (project / "new.txt").write_text("new\n")
    git(project, "add", "-A")
    client.post("/work/discard", json={"space": str(project), "paths": ["app.py", "new.txt"]})
    status = subprocess.run(["git", "status", "--short"], cwd=project, capture_output=True)
    assert status.stdout == b""


def test_a_file_that_becomes_ignored_again_is_kept(serve, project):
    client = serve()
    (project / ".gitignore").write_text("secret.env\n")
    git(project, "commit", "-am", "ignore")
    (project / "secret.env").write_text("key\n")
    (project / ".gitignore").write_text("")
    client.post("/work/discard", json={
        "space": str(project), "paths": [".gitignore", "secret.env"]})
    assert (project / ".gitignore").read_text() == "secret.env\n"
    assert (project / "secret.env").read_text() == "key\n"


def test_a_folder_takes_back_the_place_of_a_file(serve, project):
    client = serve()
    (project / "lib").mkdir()
    (project / "lib/a.py").write_text("a\n")
    git(project, "add", "-A")
    git(project, "commit", "-m", "lib")
    (project / "lib/a.py").unlink()
    (project / "lib").rmdir()
    (project / "lib").write_text("now a file\n")
    # Another repository inside this one is not the person's change to undo.
    (project / "inner").mkdir()
    git(project / "inner", "init")
    git(project / "inner", "commit", "--allow-empty", "-m", "inner")
    done = client.post("/work/discard", json={
        "space": str(project), "paths": ["lib", "lib/a.py", "inner"]})
    assert done.status_code == 200, done.text
    assert (project / "lib/a.py").read_text() == "a\n"
    assert (project / "inner/.git").is_dir()


@pytest.mark.parametrize("staged", [True, False])
def test_a_rename_is_committed_and_discarded_whole(serve, project, staged):
    client = serve()
    space = {"space": str(project)}

    def move():
        if staged:
            git(project, "mv", "app.py", "main.py")
        else:
            (project / "app.py").rename(project / "main.py")

    def left():
        return client.get("/work/changes", params=space).json()["files"]

    move()
    client.post("/work/discard", json={**space, "paths": ["app.py", "main.py"]})
    assert ((project / "app.py").exists(), (project / "main.py").exists()) == (True, False)
    assert left() == []
    move()
    done = client.post("/work/commit", json={
        **space, "message": "Rename", "paths": ["app.py", "main.py"]})
    assert done.status_code == 200, done.text
    assert left() == []
    git(project, "rm", "main.py")
    done = client.post("/work/commit", json={**space, "message": "Rm", "paths": ["main.py"]})
    assert done.status_code == 200, done.text
    assert left() == []


def test_push_sets_the_upstream_and_reports_a_missing_remote(serve, project, tmp_path):
    client = serve()
    space = {"space": str(project)}
    missing = client.post("/work/push", json=space)
    assert (missing.status_code, "no remote" in missing.text) == (422, True)
    git(tmp_path, "init", "--bare", "remote.git")
    git(project, "remote", "add", "origin", str(tmp_path / "remote.git"))
    assert client.post("/work/push", json=space).json() == {"branch": "main"}
    branch = client.get("/work/changes", params=space).json()["branch"]
    assert branch == {"name": "main", "upstream": "origin/main", "ahead": 0, "behind": 0}


def test_a_worktree_is_its_own_folder_and_keeps_a_branch_with_commits(serve, project):
    client = serve()
    made = client.post("/work/worktrees", json={
        "space": str(project), "task": "Fix the login page!"}).json()
    tree = Path(made["path"])
    assert made["branch"] == "atelier/fix-the-login-page"
    assert (tree / "app.py").exists()
    listed = client.get("/work/spaces").json()["spaces"]
    assert [w["path"] for w in listed[0]["worktrees"]] == [str(tree)]

    (tree / "app.py").write_text("saved\n")
    git(tree, "commit", "-am", "Fix it")
    (tree / "app.py").write_text("work\n")
    params = {"space": str(project), "path": str(tree)}
    assert client.delete("/work/worktrees", params=params).status_code == 422
    assert tree.exists()
    assert client.delete("/work/worktrees", params={**params, "force": True}).status_code == 204
    assert not tree.exists()
    branches = client.get("/work/branches", params={"space": str(project)}).json()["branches"]
    assert "atelier/fix-the-login-page" in branches

    # One without commits of its own leaves nothing behind.
    tree = client.post("/work/worktrees", json={"space": str(project), "task": "Empty"}).json()
    params["path"] = tree["path"]
    assert client.delete("/work/worktrees", params=params).status_code == 204
    branches = client.get("/work/branches", params={"space": str(project)}).json()["branches"]
    assert tree["branch"] not in branches


# --- Chats --------------------------------------------------------------------------------


def test_a_turn_shows_the_answer_and_what_it_changed(serve, project):
    client = serve(turns=[{"chunks": ["Hello ", "there"],
                           "write": {"path": "made.txt", "text": "by the agent\n"}}])
    view = wait(client, new_chat(client, project, "Make a file"))
    assert kinds(view) == ["user", "assistant", "turn_end"]
    assert said(view) == ["Hello there"]
    assert view["detail"]["title"] == "Make a file"
    assert view["detail"]["state"] == "done"
    end = view["items"][-1]
    assert [(f["path"], f["status"], f["added"]) for f in end["files"]] == [("made.txt", "A", 1)]
    patch = client.get("/work/diff", params={
        "space": str(project), "path": "made.txt", "before": end["before"],
        "after": end["after"]}).json()["patch"]
    assert "+by the agent" in patch
    # The snapshot must not touch what the person has staged or committed.
    status = subprocess.run(["git", "status", "--short"], cwd=project, capture_output=True)
    assert status.stdout == b"?? made.txt\n"


def test_a_page_that_follows_a_turn_reads_each_word_once(serve, project):
    words = [f"w{n} " for n in range(200)]
    client = serve(turns=[{"chunks": words, "delay_before": 0.5}])
    chat = new_chat(client, project)
    text = {}
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        socket.send_json({"type": "watch", "session": chat})
        client.post(f"/work/chats/{chat}/messages", json={"text": "go"})
        while True:
            message = socket.receive_json()
            if message["type"] == "item":
                item = message["item"]
                text[item["id"]] = item.get("text", "")
                if item["kind"] == "turn_end":
                    break
            elif message["type"] == "append":
                text[message["item"]] += message["text"]
    assert "".join(words) in text.values()


def test_files_go_back_to_before_a_message(serve, project):
    (project / "mine.txt").write_text("not committed\n")
    client = serve(turns=[{"chunks": ["ok"], "write": {"path": "app.py", "text": "broken\n"}}])
    chat = new_chat(client, project, "Change it")
    message = wait(client, chat)["items"][0]["id"]
    assert (project / "app.py").read_text() == "broken\n"
    assert client.post(f"/work/chats/{chat}/rewind/{message}").json() == {"paths": ["app.py"]}
    assert (project / "app.py").read_text() == "one\ntwo\n"
    assert (project / "mine.txt").read_text() == "not committed\n"
    undo = chat_view(client, chat)["items"][-1]
    assert (undo["kind"], bool(undo["snapshot"])) == ("notice", True)
    client.post(f"/work/chats/{chat}/rewind/{undo['id']}")
    assert (project / "app.py").read_text() == "broken\n"


def test_a_turn_names_the_flows_that_worked_beside_it(serve, project):
    client = serve(turns=[{"chunks": ["ok"], "delay_before": 1,
                           "write": {"path": "app.py", "text": "one\n"}}])
    assert "beside" not in wait(client, new_chat(client, project, "Before"))["items"][-1]
    (project / "app.py").write_text("two\n")
    chats = [new_chat(client, project, text) for text in ("Fix it", "Test it")]
    ends = [wait(client, chat)["items"][-1] for chat in chats]
    assert [end["beside"] for end in ends] == [["Test it"], ["Fix it"]]


def test_a_change_of_the_same_size_in_the_same_second_is_saved(project):
    time.sleep(1 - time.time() % 1)
    (project / "app.py").write_text("one\ntwo\n", newline="\n")
    git(project, "add", "app.py")
    (project / "app.py").write_text("two\none\n", newline="\n")
    time.sleep(1 - time.time() % 1)
    saved = asyncio.run(git_service.snapshot(project))
    text = asyncio.run(git_service.run(project, "show", f"{saved}:app.py"))
    assert text.split() == ["two", "one"]


def test_an_ignored_file_survives_going_back(serve, project):
    (project / ".gitignore").write_text(".atelier/\nsecret.env\n")
    (project / "secret.env").write_text("key\n")
    client = serve(turns=[{"chunks": ["ok"], "write": {"path": ".gitignore",
                                                       "text": ".atelier/\n"}}])
    chat = new_chat(client, project, "Change it")
    message = wait(client, chat)["items"][0]["id"]
    client.post(f"/work/chats/{chat}/rewind/{message}")
    assert "secret.env" in (project / ".gitignore").read_text()
    assert (project / "secret.env").read_text() == "key\n"


@pytest.fixture
def slow_snapshots(monkeypatch):
    """Make saving the files take long enough to press Stop, before or after the answer."""
    when = {"slow": ""}
    real = git_service.snapshot

    async def snapshot(root, ref=None):
        if when["slow"] and str(ref).endswith(when["slow"]):
            await asyncio.sleep(2)
        return await real(root, ref)

    monkeypatch.setattr(git_service, "snapshot", snapshot)
    return when


@pytest.mark.parametrize("moment", ["before", "after"])
def test_stop_works_while_the_files_are_saved(serve, project, slow_snapshots, moment):
    client = serve(turns=[{"chunks": ["first"]}, {"chunks": ["second"]}])
    slow_snapshots["slow"] = moment
    chat = new_chat(client, project, "one")
    client.post(f"/work/chats/{chat}/messages", json={"text": "two"})
    if moment == "after":
        while said(chat_view(client, chat)) != ["first"]:
            time.sleep(0.05)
    client.post(f"/work/chats/{chat}/stop")
    view = wait(client, chat)
    assert [i["text"] for i in view["items"] if i["kind"] == "user"] == ["one"]
    assert view["items"][-1]["kind"] == "turn_end"
    assert (view["detail"]["paused"], len(view["detail"]["queue"])) == (True, 1)
    slow_snapshots["slow"] = ""
    client.post(f"/work/chats/{chat}/queue/resume")
    time.sleep(0.2)
    assert said(wait(client, chat))


def test_a_turn_stopped_before_its_first_step_ends(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}])
    chat = new_chat(client, project)
    wait(client, chat)
    session = client.app.state.workspace.chat(chat)

    async def send_and_cancel():
        session.send({"text": "hi"})
        session.turn.cancel()

    client.portal.call(send_and_cancel)
    view = wait(client, chat)
    assert kinds(view) == ["user", "turn_end"]
    assert view["items"][-1]["reason"] == "cancelled"


def test_deleting_a_chat_ends_it_with_messages_waiting(serve, project, slow_snapshots):
    client = serve(turns=[{"chunks": ["first"]}, {"chunks": ["second"]}])
    slow_snapshots["slow"] = "after"
    chat = new_chat(client, project, "one")
    client.post(f"/work/chats/{chat}/messages", json={"text": "two"})
    while said(chat_view(client, chat)) != ["first"]:
        time.sleep(0.05)
    session = client.app.state.workspace.chat(chat)
    assert client.delete(f"/work/chats/{chat}").status_code == 204
    time.sleep(0.3)
    assert (session.turn, session._proc) == (None, None)
    assert [i["text"] for i in session.items if i["kind"] == "user"] == ["one"]


def test_a_chat_that_cannot_be_saved_is_saved_later(serve, project, tmp_path, monkeypatch):
    client = serve(turns=[{"chunks": ["half an emoji \ud83d"]}])
    real, refused = hub.replace_private, []

    def full(path, data):
        if path.stem in refused:
            raise OSError("No space left on device")
        real(path, data)

    monkeypatch.setattr(hub, "replace_private", full)
    first = new_chat(client, project)
    refused.append(first)  # Before the server saves by itself, every few seconds.
    client.post(f"/work/chats/{first}/messages", json={"text": "one"})
    second = new_chat(client, project, "two")
    for chat in (first, second):
        wait(client, chat)
    save = client.app.state.workspace.save
    client.portal.call(save)
    files = [tmp_path / f"user/chats/{chat}.json" for chat in (first, second)]
    assert [f.exists() for f in files] == [False, True]
    monkeypatch.setattr(hub, "replace_private", real)
    client.portal.call(save)
    assert all(f.exists() for f in files)


def test_a_message_sent_during_a_turn_waits_for_it(serve, project):
    client = serve(turns=[{"chunks": ["first"], "delay_before": 1}, {"chunks": ["second"]}])
    chat = new_chat(client, project, "one")
    client.post(f"/work/chats/{chat}/messages", json={"text": "two"})
    view = wait(client, chat, ("working",))
    assert [m["text"] for m in view["detail"]["queue"]] == ["two"]
    assert client.app.state.workspace.busy, "a server that stops when idle must wait for it"
    view = wait(client, chat)
    assert said(view) == ["first", "second"]
    assert not client.app.state.workspace.busy


def test_stopping_holds_the_queue_until_the_person_says(serve, project):
    client = serve(turns=[{"chunks": ["never"], "delay_before": 30}, {"chunks": ["second"]}])
    chat = new_chat(client, project, "one")
    wait(client, chat, ("working",))
    client.post(f"/work/chats/{chat}/messages", json={"text": "two"})
    assert client.post(f"/work/chats/{chat}/stop").status_code == 204
    view = wait(client, chat)
    assert view["items"][-1]["reason"] == "cancelled"
    assert (view["detail"]["paused"], len(view["detail"]["queue"])) == (True, 1)
    taken = view["detail"]["queue"][0]["id"]
    assert client.delete(f"/work/chats/{chat}/queue/{taken}").json()["text"] == "two"
    assert not wait(client, chat)["detail"]["paused"]


def test_a_message_written_after_a_stop_is_sent(serve, project, tmp_path):
    # The agent does not listen to the stop, so it takes a while.
    client = serve(turns=[{"chunks": ["never"], "delay_before": 30}],
                   reload="resume", resumed_turns=[{"chunks": ["second"]}],
                   record_path=str(tmp_path / "prompts"))
    chat = new_chat(client, project, "one")
    reached(tmp_path / "prompts")
    url = f"/work/chats/{chat}"
    client.post(f"{url}/messages", json={"text": "waits"})
    stop = Thread(target=client.post, args=(f"{url}/stop",))
    stop.start()
    deadline = time.monotonic() + 4
    while not chat_view(client, chat)["detail"]["stopping"]:
        assert time.monotonic() < deadline
        time.sleep(0.02)
    client.post(f"{url}/messages", json={"text": "do this instead"})
    stop.join()
    deadline = time.monotonic() + 20
    while not said(view := wait(client, chat)):
        assert time.monotonic() < deadline, view
    assert [i["text"] for i in view["items"] if i["kind"] == "user"] == ["one", "do this instead"]
    detail = view["detail"]
    assert [m["text"] for m in detail["queue"]] == ["waits"]
    assert detail["paused"] and not detail["stopping"]


def test_a_message_can_go_before_the_others_and_end_the_turn(serve, project):
    client = serve(modes=MODES, turns=[
        {"ask_permission": {"summary": "Do it", "kind": "execute", "options": ALLOW}},
        {"chunks": ["a"]}, {"chunks": ["b"]}])
    chat = new_chat(client, project, "one", level="ask")
    wait(client, chat, ("blocked",))
    url = f"/work/chats/{chat}/messages"
    assert client.post(url, json={"text": " "}).status_code == 422
    client.post(url, json={"text": "later"})
    client.post(url, json={"text": "at once", "now": True})
    deadline = time.monotonic() + 20
    while "b" not in said(view := wait(client, chat)):
        assert time.monotonic() < deadline, view
    assert [i["text"] for i in view["items"] if i["kind"] == "user"] == ["one", "at once", "later"]
    [ask] = [i for i in view["items"] if i["kind"] == "ask"]
    assert ask["answer"] == "Cancelled"


def test_a_question_nobody_answered_is_closed_with_its_turn(serve, project):
    client = serve(modes=MODES, turns=[{"chunks": ["done"], "ask_permission": {
        "summary": "Do it", "kind": "execute", "options": ALLOW}}])
    chat = new_chat(client, project, "go", level="ask")
    wait(client, chat, ("blocked",))
    client.post(f"/work/chats/{chat}/stop")
    view = wait(client, chat)
    [ask] = [i for i in view["items"] if i["kind"] == "ask"]
    assert (ask["answer"], ask["allowed"]) == ("Cancelled", False)


def test_a_command_shows_what_it_prints_while_it_runs(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}])
    chat = new_chat(client, project, "go")
    wait(client, chat)
    follow = client.app.state.workspace.chat(chat)._take
    call = {"tool_call_id": "t", "session_update": "tool_call_update"}
    for update in (
        ToolCallStart(tool_call_id="t", title="Tests", kind="execute", status="in_progress",
                      raw_input={"command": ["pytest", "-q"]}, session_update="tool_call"),
        ToolCallProgress(**call, field_meta={"terminal_output_delta": {"data": "\x1b[32mone\n"}}),
        ToolCallProgress(**call, field_meta={"terminal_output_delta": {"data": "two\n"}}),
        ToolCallProgress(**call, status="completed", field_meta={"terminal_exit": {"exit_code": 1}}),
    ):
        client.portal.call(follow, update)
    [tool] = [i for i in chat_view(client, chat)["items"] if i["kind"] == "tool"]
    assert (tool["command"], tool["text"], tool["exit_code"]) == ("pytest -q", "one\ntwo\n", 1)


@pytest.mark.parametrize(("level", "kind", "asked", "allowed"), [
    ("ask", "execute", True, None),
    ("ask", "edit", True, None),
    ("ask", "read", False, True),
    ("edits", "edit", False, True),
    ("edits", "execute", True, None),
    ("plan", "edit", False, False),
    ("plan", "switch_mode", True, None),
    ("full", "execute", False, True),
])
def test_the_permission_level_decides_what_is_asked(
    serve, project, level, kind, asked, allowed,
):
    client = serve(modes=MODES, turns=[{"chunks": ["done"], "ask_permission": {
        "summary": "Do it", "kind": kind, "options": ALLOW}}])
    chat = new_chat(client, project, "go", level=level)
    if asked:
        ask = next(i for i in wait(client, chat, ("blocked",))["items"] if i["kind"] == "ask")
        assert ask["title"] == "Do it"
        wrong = client.post(f"/work/chats/{chat}/asks/{ask['id']}", json={"option": "maybe"})
        assert wrong.status_code == 422
        client.post(f"/work/chats/{chat}/asks/{ask['id']}", json={"option": "yes"})
        view = wait(client, chat)
        answered = next(i for i in view["items"] if i["kind"] == "ask")
        assert (answered["answer"], answered["allowed"]) == ("Allow", True)
    else:
        view = wait(client, chat)
        assert "ask" not in kinds(view)
        assert ("[perm:yes]" in "".join(said(view))) is allowed


def test_a_chat_continues_after_the_server_restarts(serve, project):
    script = dict(reload="resume", turns=[{"chunks": ["before"]}],
                  resumed_turns=[{"chunks": ["after"]}])
    client = serve(**script)
    chat = new_chat(client, project, "one")
    wait(client, chat)
    client.app.state.workspace.save()
    client.portal.call(client.app.state.workspace.stop)

    again = serve(**script)
    view = wait(again, chat)
    assert said(view) == ["before"]
    again.post(f"/work/chats/{chat}/messages", json={"text": "two"})
    time.sleep(0.2)
    assert said(wait(again, chat)) == ["before", "after"]


def test_a_turn_that_atelier_cut_off_is_not_one_that_the_person_stopped(serve, project):
    client = serve(turns=[{"chunks": ["never"], "delay_before": 30}])
    cut, stopped = new_chat(client, project, "one"), new_chat(client, project, "two")
    for chat in (cut, stopped):
        wait(client, chat, ("working",))
    client.post(f"/work/chats/{stopped}/stop")
    client.portal.call(client.app.state.workspace.stop)

    again = serve()
    view = chat_view(again, cut)
    assert view["detail"]["state"] == "failed"
    assert [i["kind"] for i in view["items"]] == ["user", "notice", "turn_end"]
    assert "Atelier was closed" in view["items"][1]["text"]
    view = chat_view(again, stopped)
    assert (view["detail"]["state"], view["items"][-1]["reason"]) == ("idle", "cancelled")


def test_another_agent_is_told_what_was_said(serve, project, tmp_path):
    log = tmp_path / "log"
    log.mkdir()
    client = serve(turns=[{"chunks": ["blue"]}])
    client.app.state.atelier.executors["harness:other"].launch_cmd = agent(
        tmp_path, record_path=str(log), turns=[{"chunks": ["I see blue"]}])
    chat = new_chat(client, project, "What colour?")
    wait(client, chat)
    client.patch(f"/work/chats/{chat}", json={"harness": "other"})
    wait(client, chat)  # Its session is open before the next message is written.
    client.post(f"/work/chats/{chat}/messages", json={"text": "Are you sure?"})
    time.sleep(0.2)
    view = wait(client, chat)
    assert said(view) == ["blue", "I see blue"]
    heard = "".join(p.read_text() for p in log.iterdir())
    assert "User: What colour?" in heard and "Assistant: blue" in heard


def test_an_agent_that_cannot_start_says_why(serve, project):
    client = serve()
    client.app.state.atelier.executors["harness:fake"].launch_cmd = [
        sys.executable, "-c", "import sys; sys.exit('no licence found')"]
    view = wait(client, new_chat(client, project, "hi"))
    assert view["detail"]["state"] == "failed"
    notice = next(i for i in view["items"] if i["kind"] == "notice")
    assert notice["tone"] == "error"


def test_deleting_a_chat_removes_its_file_and_snapshots(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["ok"]}])
    chat = new_chat(client, project, "hi")
    wait(client, chat)
    client.app.state.workspace.save()
    assert (tmp_path / f"user/chats/{chat}.json").exists()
    assert client.delete(f"/work/chats/{chat}").status_code == 204
    assert not (tmp_path / f"user/chats/{chat}.json").exists()
    refs = subprocess.run(["git", "for-each-ref", "refs/atelier"], cwd=project,
                          capture_output=True)
    assert refs.stdout == b""


def test_a_second_server_does_not_share_the_chats(serve):
    first, second = serve(), serve()
    assert first.get("/work/spaces").status_code == 200
    refused = second.get("/work/spaces")
    assert (refused.status_code, "another Atelier server" in refused.text) == (422, True)
    first.portal.call(first.app.state.workspace.stop)
    assert second.get("/work/spaces").status_code == 200


# --- Terminals ---------------------------------------------------------------------------


pytestmark_posix = pytest.mark.skipif(sys.platform == "win32", reason="needs a pseudo-terminal")


@pytestmark_posix
def test_a_terminal_outlives_the_page(serve, project, monkeypatch):
    monkeypatch.setenv("SHELL", "/bin/sh")
    client = serve()
    made = client.post("/work/terminals", json={"space": str(project)}).json()
    url = f"/ws/terminals/{made['id']}"

    def read_until(socket, text):
        seen = b""
        while text not in seen:
            seen += socket.receive().get("bytes") or b""

    with client.websocket_connect(url, headers=HOST) as socket:
        assert json.loads(socket.receive_text()) == {"type": "live"}
        socket.send_text(json.dumps({"cols": 101, "rows": 31}))
        socket.send_bytes(b"stty size; echo $((40+2))-$(basename $PWD)\n")
        read_until(socket, b"31 101")
        read_until(socket, b"42-project")
    with client.websocket_connect(url, headers=HOST) as socket:
        read_until(socket, b"42-project")
        # Old output comes first, then word that the rest is new.
        assert json.loads(socket.receive_text()) == {"type": "live"}
        socket.send_bytes(b"exit 3\n")
        while "text" not in (message := socket.receive()):
            pass
        assert json.loads(message["text"]) == {"type": "ended", "code": 3}
    assert client.delete(f"/work/terminals/{made['id']}").status_code == 204
    assert client.delete(f"/work/terminals/{made['id']}").status_code == 404


@pytestmark_posix
def test_an_agent_in_a_terminal_reports_its_status(serve, project, monkeypatch):
    monkeypatch.setenv("SHELL", "/bin/sh")
    client = serve()
    report = r"printf '\033]7501;state=blocked:app=pi\033\\'; sleep 5"
    made = client.post("/work/terminals", json={"space": str(project), "command": report}).json()
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        while True:
            message = socket.receive_json()
            found = [message.get("session"), *message.get("sessions", [])]
            if any(isinstance(s, dict) and s["state"] == "blocked" for s in found):
                break
    entry = next(s for s in client.app.state.workspace.sessions() if s["id"] == made["id"])
    assert (entry["agent"], entry["state"]) == ("pi", "blocked")


@pytestmark_posix
def test_keys_typed_after_a_large_paste_come_after_it():
    async def scenario():
        out, into = os.pipe()
        os.set_blocking(into, False)
        os.set_blocking(out, False)
        terminal = Terminal("/", None, lambda _: None)
        terminal.fd = into
        terminal.write(b"x" * 500_000)
        terminal.write(b"typed")
        read = b""
        while len(read) < 500_005:
            with contextlib.suppress(BlockingIOError):
                read += os.read(out, 65536)
            await asyncio.sleep(0.001)
        terminal.fd = -1
        os.close(out)
        os.close(into)
        return read

    assert asyncio.run(asyncio.wait_for(scenario(), 20)).endswith(b"xtyped")


@pytestmark_posix
@pytest.mark.parametrize(("args", "name"), [
    (["build.sh"], "build.sh"),
    (["-c", "sleep 5; true"], "sleep"),
    (["-i"], None),
])
def test_a_running_script_is_a_program_and_a_prompt_is_not(tmp_path, args, name):
    (tmp_path / "build.sh").write_text("sleep 5\ntrue\n")
    with subprocess.Popen(["/bin/sh", *args], cwd=tmp_path, stdin=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as shell:
        try:
            assert asyncio.run(_program(shell.pid)) == name
        finally:
            shell.kill()


@pytest.mark.parametrize("path", ["/ws/work", "/ws/terminals/x"])
def test_sockets_refuse_other_pages(serve, path):
    from starlette.websockets import WebSocketDisconnect

    client = serve()
    with pytest.raises(WebSocketDisconnect), client.websocket_connect(
        path, headers={**HOST, "origin": "http://evil.example"}
    ) as socket:
        socket.receive_json()
