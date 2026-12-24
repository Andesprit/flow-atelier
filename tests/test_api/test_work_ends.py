"""What ends with a flow, and what goes on: commands, subflows, waiting messages, worktrees."""
import asyncio
import json
import os
import shutil
import sys
import time
from pathlib import Path
from threading import Thread

import pytest

from flow_atelier.services.workspace import hub
from tests.test_api import conftest
from tests.test_api.conftest import git, rename
from tests.test_api.test_work import chat_view, new_chat, reached, wait
from tests.test_api.test_work_authoring import GREET
from tests.test_api.test_work_flows import children, use

# The scripted agent, with a command that goes on when its agent is told to end.
BUSY = """
import runpy, subprocess, sys, time
command = subprocess.Popen(["sleep", "60"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL)
open(sys.argv[1], "w").write(str(command.pid))
sys.argv = sys.argv[2:]
seconds = float(sys.argv.pop())
try:
    runpy.run_path(sys.argv[0], run_name="__main__")
finally:
    time.sleep(seconds)
"""


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no process groups")
@pytest.mark.parametrize("seconds", ["1", "0"])  # An agent that ends slowly, or at once.
def test_the_commands_of_an_agent_end_with_it(serve, project, tmp_path, monkeypatch, seconds):
    busy, command = tmp_path / "busy.py", tmp_path / "command"
    busy.write_text(BUSY)
    monkeypatch.setattr(conftest, "agent", lambda _, **script: [
        sys.executable, str(busy), str(command), str(conftest.FAKE), "--script",
        json.dumps(script), seconds])
    client = serve(turns=[{"chunks": ["x"]}])
    chat = new_chat(client, project, "one")
    wait(client, chat, ("done",))
    pid = int(command.read_text())
    assert alive(pid)
    client.delete(f"/work/chats/{chat}").raise_for_status()
    until = time.monotonic() + 5
    while alive(pid):
        assert time.monotonic() < until
        time.sleep(0.05)


def test_a_subflow_that_was_being_made_ends_with_a_stop(serve, project, tmp_path, monkeypatch):
    ready = hub.Workspace._ready

    async def slowly(self, *folders):
        await asyncio.sleep(1.5)
        await ready(self, *folders)

    monkeypatch.setattr(hub.Workspace, "_ready", slowly)
    client = serve(turns=[{"chunks": ["never"], "delay_before": 4}],
                   record_path=str(tmp_path / "prompts"))
    chat = new_chat(client, project, "one")
    reached(tmp_path / "prompts")
    told = []
    start = Thread(target=lambda: told.append(
        use(client, chat, "start_flow", fails=True, task="Look", worktree=True)))
    start.start()
    time.sleep(0.7)
    client.post(f"/work/chats/{chat}/stop").raise_for_status()
    start.join()
    assert told == ["The person stopped this flow"]
    assert not children(client, chat)
    assert not client.get("/work/spaces").json()["spaces"][0]["worktrees"]


def test_a_subflow_that_was_being_made_outlives_the_turn(serve, project, monkeypatch):
    ready = hub.Workspace._ready

    async def slowly(self, *folders):
        await asyncio.sleep(1)
        await ready(self, *folders)

    monkeypatch.setattr(hub.Workspace, "_ready", slowly)
    client = serve(turns=[{"chunks": ["one"], "delay_before": 0.6}, {"chunks": ["two"]}])
    chat = new_chat(client, project, "one")
    # The turn ends by itself while the worktree is made: nobody stopped anything.
    assert "Started subflow" in use(client, chat, "start_flow", task="Look", worktree=True)
    assert len(children(client, chat)) == 1


@pytest.mark.parametrize("how", ["archive", "remove the worktree"])
def test_a_message_after_a_stop_waits_when_its_flow_is_put_away(serve, project, tmp_path, how):
    client = serve(turns=[{"chunks": ["never"], "delay_before": 30}], reload="resume",
                   resumed_turns=[{"chunks": ["second"]}], record_path=str(tmp_path / "prompts"))
    tree = client.post("/work/worktrees", json={"space": str(project), "branch": "side"}).json()
    chat = new_chat(client, tree["path"], "one")
    reached(tmp_path / "prompts")
    url = f"/work/chats/{chat}"
    stop = Thread(target=client.post, args=(f"{url}/stop",))
    stop.start()
    while not chat_view(client, chat)["detail"]["stopping"]:
        time.sleep(0.02)
    client.post(f"{url}/messages", json={"text": "do this instead"}).raise_for_status()
    if how == "archive":
        client.patch(url, json={"archived": True}).raise_for_status()
    else:
        client.delete("/work/worktrees", params={
            "space": str(project), "path": tree["path"], "force": True}).raise_for_status()
    stop.join()
    view = wait(client, chat)
    assert view["detail"]["archived"] and view["detail"]["paused"]
    assert [m["text"] for m in view["detail"]["queue"]] == ["do this instead"]


@pytest.mark.skipif(not (shutil.which("lsof") or shutil.which("lsof", path="/usr/sbin"))
                    or sys.platform == "win32", reason="nothing tells which sites run")
def test_an_idle_agent_stays_while_its_site_runs(serve, project, tmp_path, monkeypatch):
    busy, command = tmp_path / "busy.py", tmp_path / "command"
    busy.write_text(BUSY.replace(
        '["sleep", "60"]', '[sys.executable, "-m", "http.server", "0", "--bind", "127.0.0.1"]'))
    monkeypatch.setattr(conftest, "agent", lambda _, **script: [
        sys.executable, str(busy), str(command), str(conftest.FAKE), "--script",
        json.dumps(script), "0"])
    monkeypatch.setattr(hub, "SAVE_SECONDS", 0.2)
    client = serve(turns=[{"chunks": ["It runs"]}])
    chat = new_chat(client, project, "Start the site")
    wait(client, chat, ("done",))
    flow = client.app.state.workspace.agents[chat]
    until = time.monotonic() + 20
    while not hub._serves(flow):  # Python takes a moment to listen.
        assert time.monotonic() < until
        time.sleep(0.1)
    monkeypatch.setattr(hub, "REST_SECONDS", 0.1)
    time.sleep(2)
    assert flow._proc is not None
    os.kill(int(command.read_text()), 9)
    while flow._proc is not None:
        assert time.monotonic() < until
        time.sleep(0.1)


def repository(folder):
    folder.mkdir()
    git(folder, "init", "-b", "main")
    (folder / ".gitignore").write_text(".trees/\n")
    git(folder, "add", "-A")
    git(folder, "commit", "-m", "x")
    return folder


def test_a_moved_folder_is_found_when_one_of_its_worktrees_is_something_else(
        serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["a"]}])
    other = repository(tmp_path / "other")
    git(other, "worktree", "add", "-b", "side", str(tmp_path / "side"))
    shutil.rmtree(tmp_path / "side")
    git(tmp_path, "init", "side")
    client.post("/work/spaces", json={"path": str(other)}).raise_for_status()
    chat = new_chat(client, other, "one")
    wait(client, chat)
    now = rename(client, other, tmp_path / "renamed")
    client.post("/work/spaces/found",
                json={"path": str(other), "now": str(now)}).raise_for_status()
    assert chat_view(client, chat)["detail"]["space"] == str(now)


def test_a_worktree_that_moved_with_its_project_works_again(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["a"]}])
    other = repository(tmp_path / "other")
    git(other, "worktree", "add", "-b", "side", str(other / ".trees/side"))
    client.post("/work/spaces", json={"path": str(other)}).raise_for_status()
    chat = new_chat(client, other / ".trees/side", "one")
    wait(client, chat)
    now = rename(client, other, tmp_path / "renamed")
    for path in ("", ".trees/side"):
        client.post("/work/spaces/found", json={
            "path": str(other / path), "now": str(now / path)}).raise_for_status()
    assert chat_view(client, chat)["detail"]["space"] == str(now / ".trees/side")
    client.get("/work/changes", params={"space": str(now / ".trees/side")}).raise_for_status()
    assert now.name in {space["name"] for space in client.get("/work/spaces").json()["spaces"]
                        if len(space["worktrees"]) == 1}


def test_a_worktree_with_relative_paths_is_at_home_and_can_be_moved(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["x"]}])
    tree = tmp_path / "tree"
    git(project, "-c", "worktree.useRelativePaths=true", "worktree", "add", "-b", "side", str(tree))
    chat = new_chat(client, tree, "one")
    wait(client, chat)
    assert client.get("/work/spaces").json()["lost"] == []
    now = rename(client, tree, tmp_path / "deep-tree")
    client.post("/work/spaces/found", json={"path": str(tree), "now": str(now)}).raise_for_status()
    client.get("/work/changes", params={"space": str(now)}).raise_for_status()
    assert chat_view(client, chat)["detail"]["space"] == str(now)


def test_a_new_worktree_keeps_the_workflows_its_branch_has(serve, project):
    client = serve(turns=[])
    flows = project / ".atelier/conduits"
    (flows / "greet").mkdir(parents=True)
    (flows / "greet/conduit.yaml").write_text(GREET)
    (project / "shared").mkdir()
    (project / "shared/conduit.yaml").write_text(GREET)
    (flows / "linked").symlink_to("../../shared")
    git(project, "add", "-f", ".")
    git(project, "commit", "-m", "Workflows")
    (project / ".gitignore").write_text(".atelier/\n")
    git(project, "add", ".gitignore")
    git(project, "commit", "-m", "Ignore them")
    (flows / "greet/conduit.yaml").write_text(GREET.replace("hello", "changed here"))
    (flows / "mine").mkdir()
    (flows / "mine/conduit.yaml").write_text(GREET)
    tree = client.post("/work/worktrees", json={"space": str(project), "branch": "side"}).json()
    assert not client.get("/work/changes", params={"space": tree["path"]}).json()["files"]
    assert (Path(tree["path"]) / ".atelier/conduits/mine/conduit.yaml").is_file()
