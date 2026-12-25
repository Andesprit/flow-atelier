"""What a review of stops, saved workflows, moves and `atelier flow` found."""
import json
import shutil
import time
from pathlib import Path
from threading import Thread

import pytest

from tests.test_api.conftest import git
from tests.test_api.test_work import chat_view, new_chat, reached, said, wait
from tests.test_api.test_work_authoring import GREET, cards
from tests.test_api.test_work_flows import children, use
from tests.test_api.test_work_move import move, slowly  # noqa: F401 - a fixture
from tests.test_api.test_work_outside import atelier  # noqa: F401 - a fixture

NAP = GREET.replace('echo "hello $INPUT_GOAL"', "sleep 30")


@pytest.fixture
def stopping(serve, project, tmp_path):
    """Return a flow whose agent takes its time to stop, and how to wait for that."""
    def start(space=None, answers=("second",)):
        client = serve(turns=[{"chunks": ["never"], "delay_before": 30}], reload="resume",
                       resumed_turns=[{"chunks": [text]} for text in answers],
                       record_path=str(tmp_path / "prompts"))
        if space == "none":
            space = client.post("/work/spaces/none").json()["path"]
        chat = new_chat(client, space or project, "one")
        reached(tmp_path / "prompts")
        url = f"/work/chats/{chat}"
        stop = Thread(target=client.post, args=(f"{url}/stop",))
        stop.start()
        until = time.monotonic() + 4
        while not chat_view(client, chat)["detail"]["stopping"]:
            assert time.monotonic() < until
            time.sleep(0.02)
        return client, chat, url, stop
    return start


def answered(client, chat, stop, texts):
    stop.join()
    until = time.monotonic() + 8
    while said(view := chat_view(client, chat)) != texts:
        assert time.monotonic() < until, (said(view), view["detail"]["queue"])
        time.sleep(0.05)
    return wait(client, chat)


@pytest.mark.parametrize("space", [None, "none"], ids=["git", "no git"])
def test_a_message_after_a_stop_gets_a_new_agent(stopping, space):
    client, chat, url, stop = stopping(space)
    client.post(f"{url}/messages", json={"text": "do this instead"})
    view = answered(client, chat, stop, ["second"])
    assert not [i for i in view["items"] if i["kind"] == "notice"]


def test_a_message_after_a_stop_can_be_written_again(stopping):
    client, chat, url, stop = stopping()
    client.post(f"{url}/messages", json={"text": "do this instaed"})
    [waiting] = chat_view(client, chat)["detail"]["queue"]
    client.delete(f"{url}/queue/{waiting['id']}").raise_for_status()
    client.post(f"{url}/messages", json={"text": "do this instead"})
    answered(client, chat, stop, ["second"])


def test_all_messages_after_a_stop_go_and_the_one_before_waits(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["never"], "delay_before": 30}], reload="resume",
                   resumed_turns=[{"chunks": ["second"]}, {"chunks": ["third"]}],
                   record_path=str(tmp_path / "prompts"))
    chat = new_chat(client, project, "one")
    reached(tmp_path / "prompts")
    url = f"/work/chats/{chat}"
    client.post(f"{url}/messages", json={"text": "Before"})
    stop = Thread(target=client.post, args=(f"{url}/stop",))
    stop.start()
    while not chat_view(client, chat)["detail"]["stopping"]:
        time.sleep(0.02)
    for text in ("A", "B"):
        client.post(f"{url}/messages", json={"text": text})
    view = answered(client, chat, stop, ["second", "third"])
    assert [i["text"] for i in view["items"] if i["kind"] == "user"] == ["one", "A", "B"]
    assert [m["text"] for m in view["detail"]["queue"]] == ["Before"] and view["detail"]["paused"]


# --- Workflows that an agent saves -------------------------------------------------


def saved_in(folder):
    return folder / ".atelier/conduits/greet/conduit.yaml"


def test_a_workflow_stays_in_the_folder_that_is_open(serve, project, tmp_path):
    lib = tmp_path / "lib"
    lib.mkdir()
    git(lib, "init", "-b", "main")
    (lib / ".gitignore").write_text(".atelier/\n")
    git(lib, "add", "-A")
    git(lib, "commit", "-m", "x")
    git(lib, "worktree", "add", "-b", "side", str(tmp_path / "side"))
    git(project, "-c", "protocol.file.allow=always", "submodule", "add", str(lib), "lib")
    client = serve(turns=[])
    for folder in (project / "lib", tmp_path / "side"):
        space = client.post("/work/spaces", json={"path": str(folder)}).json()["path"]
        id = new_chat(client, space)
        use(client, id, "save_workflow", definition=GREET)
        assert saved_in(folder).exists() and cards(client, id)[0]["space"] == space
    assert not saved_in(lib).exists()


def test_a_worktree_has_the_workflows_of_its_project(serve, project):
    client = serve(turns=[])
    use(client, new_chat(client, project), "save_workflow",
        definition=GREET.replace("greet", "earlier"))
    tree = client.post("/work/worktrees", json={"space": str(project), "branch": "side"}).json()
    id = new_chat(client, tree["path"], level="full")
    use(client, id, "save_workflow", definition=GREET)
    assert saved_in(project).exists()
    listed = use(client, id, "list_workflows")
    assert "- greet" in listed and "- earlier" in listed
    assert "Started subflow" in use(client, id, "start_flow", workflow="greet", task="Ana")


@pytest.mark.parametrize("link", [".atelier/conduits", ".atelier/conduits/greet"])
def test_a_workflow_does_not_leave_the_project(serve, project, tmp_path, link):
    out = tmp_path / "elsewhere"
    out.mkdir()
    (project / link).parent.mkdir(parents=True)
    (project / link).symlink_to(out)
    client = serve(turns=[])
    told = use(client, new_chat(client, project), "save_workflow", fails=True, definition=GREET)
    assert "leads out of this project" in told and not list(out.iterdir())


def test_the_person_allows_the_workflow_as_it_is(serve, project):
    client = serve(turns=[])
    id = new_chat(client, project, level="edits")
    use(client, id, "save_workflow", definition=GREET)
    use(client, id, "start_flow", workflow="greet", task="Ana")
    child = children(client, id)[0]["id"]
    use(client, id, "save_workflow", replace=True, definition=GREET.replace(
        'echo "hello $INPUT_GOAL"', "touch other && echo done"))
    client.post(f"/work/chats/{child}/queue/resume").raise_for_status()
    view = wait(client, child)
    assert "changed" in view["items"][-2]["text"] and not (project / "other").exists()

    # Read again, it runs.
    use(client, id, "start_flow", workflow="greet", task="Ana")
    child = children(client, id)[1]["id"]
    read = client.get("/work/workflows/greet", params={"space": str(project)})
    client.post(f"/work/chats/{child}/queue/resume",
                params={"digest": read.json()["digest"]}).raise_for_status()
    wait(client, child)
    assert (project / "other").exists()


def test_a_run_that_the_server_cut_short_is_over(serve, project):
    client = serve(turns=[])
    use(client, new_chat(client, project), "save_workflow", definition=NAP)
    id = new_chat(client, project, "Ana", harness="workflow:greet")
    until = time.monotonic() + 8
    while not any(i["kind"] == "run" for i in chat_view(client, id)["items"]):
        assert time.monotonic() < until
        time.sleep(0.05)
    client.__exit__(None, None, None)
    again = serve(turns=[])
    [run] = [i for i in chat_view(again, id)["items"] if i["kind"] == "run"]
    assert run["status"] != "running"
    client.__enter__()  # The fixture closes it once more.


# --- Moves, branches and the command -----------------------------------------------


def test_a_message_goes_when_the_move_is_over(serve, project, tmp_path, slowly):  # noqa: F811
    client = serve(turns=[{"chunks": ["never"], "delay_before": 30}], reload="resume",
                   resumed_turns=[{"chunks": ["b"]}, {"chunks": ["c"]}],
                   record_path=str(tmp_path / "prompts"))
    chat = new_chat(client, project, "one")
    reached(tmp_path / "prompts")
    url = f"/work/chats/{chat}/messages"
    client.post(url, json={"text": "waits"})
    client.post(f"/work/chats/{chat}/stop")
    going = slowly(client, chat, files=True)
    client.post(url, json={"text": "Go on"}).raise_for_status()
    going.result()
    view = wait(client, chat, ("done",))
    assert [m["text"] for m in view["detail"]["queue"]] == ["waits"]


def test_a_flow_deleted_on_its_way_leaves_no_worktree(serve, project, slowly):  # noqa: F811
    client = serve(turns=[{"chunks": ["a"]}])
    chat = new_chat(client, project, "one")
    wait(client, chat)
    going = slowly(client, chat, files=True)
    client.delete(f"/work/chats/{chat}").raise_for_status()
    assert going.result().status_code == 422
    assert client.get("/work/spaces").json()["spaces"][0]["worktrees"] == []


def test_branches_are_listed_without_the_disk_of_a_worktree(serve, project, tmp_path):
    client = serve(turns=[])
    git(project, "worktree", "add", "-b", "usb", str(tmp_path / "usb"))
    git(project, "worktree", "lock", str(tmp_path / "usb"))
    shutil.rmtree(tmp_path / "usb")
    found = client.get("/work/branches", params={"space": str(project)})
    assert [Path(t["path"]).name for t in found.json()["trees"]] == ["usb"]


def test_the_command_uses_the_persons_last_agent(serve, project, atelier):  # noqa: F811
    client = serve(turns=[{"chunks": ["a"], "delay_before": 2}, {"chunks": ["b"]}])
    run = atelier(client)
    id = new_chat(client, project, "one")
    wait(client, id, ("working",))
    use(client, id, "start_flow", task="part", agent="other")
    wait(client, children(client, id)[0]["id"])
    got = json.loads(run("start", "Hi", "--in", str(project), "--json").stdout)
    assert got["harness"] == "fake"


def test_the_command_waits_for_the_subflows(serve, project, atelier):  # noqa: F811
    client = serve(turns=[{"chunks": ["I started one"], "delay_before": 1},
                          {"chunks": ["All done: 42"]}])
    run, told = atelier(client), {}
    asking = Thread(target=lambda: told.update(
        got=run("start", "Split this", "--in", str(project), "--agent", "fake", "--wait")))
    asking.start()
    agents = client.app.state.workspace.agents
    until = time.monotonic() + 8
    while not agents:
        assert time.monotonic() < until
        time.sleep(0.02)
    [id] = agents
    wait(client, id, ("working",))
    use(client, id, "start_flow", task="part", agent="fake")
    asking.join()
    assert told["got"].stdout.strip().endswith("All done: 42") and not told["got"].exit_code


def test_the_address_is_there_while_the_server_runs(serve, tmp_path):
    client = serve(turns=[])
    work, file = client.app.state.workspace, tmp_path / "user/chats/address"
    work.serves("http://127.0.0.1:18731")
    assert file.read_text() == "http://127.0.0.1:18731" and not work.open
    client.get("/work/spaces").raise_for_status()
    # A second server does not take it from the one that has the flows.
    other = serve(turns=[])
    other.app.state.workspace.serves("http://127.0.0.1:18732")
    assert file.read_text().endswith("18731")
    other.__exit__(None, None, None)
    assert file.read_text().endswith("18731")
    client.__exit__(None, None, None)
    assert not file.exists()
    other.__enter__(), client.__enter__()  # The fixture closes them once more.
