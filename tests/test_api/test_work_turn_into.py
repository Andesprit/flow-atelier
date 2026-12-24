"""A flow that becomes a workflow, and workflows that run in another folder."""
import json

import pytest

from flow_atelier.services.workspace import record
from tests.test_api.conftest import git
from tests.test_api.test_work import chat_view, new_chat, wait
from tests.test_api.test_work_authoring import GREET, cards
from tests.test_api.test_work_flows import session, use
from tests.test_api.test_work_runs import HELLO, post, result_of, run_of, sh, workflow  # noqa: F401


def prompts(folder):
    return [json.loads(line) for path in folder.glob("*.jsonl")
            for line in path.read_text().splitlines()]


def did(chat, title, kind="execute", id=None, **more):
    """Add a step the way an agent's report of one does."""
    chat._add("tool", id=id, title=title, tool=kind, **{"status": "completed", **more})


@pytest.fixture
def asked(tmp_path):
    folder = tmp_path / "prompts"
    folder.mkdir()
    return folder


def test_the_agent_gets_all_that_was_done(serve, project, asked):
    client = serve(turns=[{"chunks": ["The film is ready."]}, {"chunks": ["Saved."]}],
                   record_path=str(asked))
    id = new_chat(client, project, "Make a film about rivers")
    wait(client, id)
    flow = session(client, id)
    did(flow, "Read notes.md", "read")
    did(flow, "Read plan.md", "read")
    did(flow, "Render", command="python3 render.py --fps 30")
    did(flow, "npm test", status="failed", exit_code=2, text="2 tests failed")
    did(flow, "Edit render.py", "edit", paths=[{"path": "render.py", "line": 1},
                                                {"path": "/tmp/voice.py", "line": None}])
    did(flow, "Look for music", id="tool-sub", kind="other")
    did(flow, "Fetch the list", within="tool-sub")
    flow._add("ask", title="git push", allowed=False, answer="No", options=[])
    flow._add("form", text="Which voice?", fields=[{"id": "v", "text": "Voice"}],
              answer=[("v", "Ana")])

    # A handoff: another agent did a part, and it had one of its own.
    child = new_chat(client, project, "Write the script", harness="other")
    grand = new_chat(client, project, "Check the facts", harness="other")
    for one in (child, grand):
        wait(client, one)
    session(client, child).parent, session(client, grand).parent = id, child
    session(client, child).picked = {"model": "small"}
    flow._add("flow", flow=child, title="Script", harness="other")
    session(client, child)._add("flow", flow=grand, title="Facts", harness="other")

    post(client, f"/work/chats/{id}/workflow", differs="The topic")
    view = wait(client, id)
    mine = [i for i in view["items"] if i["kind"] == "user"][-1]
    assert mine["text"] == "Turn this flow into a workflow.\n\nWhat differs each time: The topic"
    [prompt] = [p for p in prompts(asked) if mine["text"] in p[0].get("text", "")]
    told = prompt[1]["text"]
    assert told.startswith("The person pressed a button")
    kept = told[told.index("<record>"):told.index("</record>")]
    for part in (
        "## The person, to fake\nMake a film about rivers", "Answer: The film is ready.",
        "- Read: Read notes.md, Read plan.md\n", "- python3 render.py --fps 30\n",
        "- npm test -> failed with exit code 2: 2 tests failed",
        "- Edit render.py (/tmp/voice.py)", "- Look for music\n  - Fetch the list",
        "- The person did not allow: git push", "- Asked the person: Which voice? Voice: Ana",
        "### Subflow “Script”, by other (model small)\n\n### Task, to other\nWrite the script",
        "Answer: from the other agent", "#### Subflow “Facts”, by other\n",
    ):
        assert part in kept, (part, kept)
    assert "What differs each time" not in kept  # The message itself is no part of the work.
    # This agent has none of Atelier's tools, so it writes the file itself.
    assert "atelier check" in told and "with save_workflow, which" not in told


def test_a_long_flow_still_fits(serve, project, asked, monkeypatch):
    client = serve(turns=[{"chunks": ["ok"]}])
    id = new_chat(client, project, "Begin here")
    wait(client, id)
    flow = session(client, id)
    for number in range(40):
        flow._add("assistant", text=f"Answer {number}. " + "word " * 1500)
        did(flow, f"step {number}", command=f"run {number} " + "x" * 900)
    last = flow._add("user", text="Good", to="fake")["id"]
    text = record.record(flow, {}, last)
    assert len(text) <= record.RECORD_TEXT
    assert all(f"run {number} " in text for number in range(40))
    monkeypatch.setattr(record, "RECORD_TEXT", 3000)
    text = record.record(flow, {}, last)
    assert len(text) < 3200 and "Begin here" in text and "run 39" in text and "left out" in text


def test_a_workflow_that_names_its_own_folder_is_warned_of(serve, project):
    client = serve(turns=[])
    id = new_chat(client, project)
    tied = GREET.replace("echo", f"cd {project} && echo")
    assert "in another project" in use(client, id, "save_workflow", definition=tied)
    assert "in another project" not in use(client, id, "save_workflow", definition=GREET,
                                           replace=True)


def test_a_key_that_was_used_is_not_told_and_not_saved(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}])
    id = new_chat(client, project, "Log in with password: swordfish9")
    wait(client, id)
    flow = session(client, id)
    key = "ghp_" + "a1B2" * 9
    did(flow, "Push", command=f"git push https://x:{key}@github.com/a/b")
    did(flow, "Fetch", command="x" * 1990 + f" TOKEN={key}")  # Cut in the middle of the key.
    did(flow, "Ask", status="failed", exit_code=1, text=f"no access with {key}")
    told = record.record(flow, {}, flow._add("user", text="Good", to="fake")["id"])
    assert "git push" in told and "no access" in told
    assert "ghp_" not in told and "swordfish9" not in told and "a1B2" not in told

    folder = project / ".atelier/conduits/greet"
    wrong = GREET.replace("echo", f"TOKEN={key} echo")
    said = use(client, id, "save_workflow", fails=True, definition=wrong)
    assert "conduit.yaml, line 10" in said and key not in said and not folder.exists()
    said = use(client, id, "save_workflow", fails=True, definition=GREET,
               files={"run.sh": f"\nexport API_KEY={key}\n"})
    assert "run.sh, line 2" in said and not folder.exists()
    asks = GREET.replace("  goal: Who to greet\n",
                         "  goal: Who to greet\n  password: {default: swordfish}\n")
    assert "the default of password" in use(client, id, "save_workflow", fails=True,
                                            definition=asks)
    use(client, id, "save_workflow", definition=GREET.replace("echo", "TOKEN=$TOKEN echo"))
    assert "Saved as greet" in use(client, id, "save_workflow", definition=GREET, replace=True)


def test_what_can_become_a_workflow(serve, project, workflow):  # noqa: F811
    client = serve(turns=[{"chunks": ["ok"]}])
    empty = new_chat(client, project)
    wait(client, empty)
    assert client.post(f"/work/chats/{empty}/workflow", json={}).status_code == 422
    ran = new_chat(client, project, harness=workflow(sh("only", "echo hi")))
    assert client.post(f"/work/chats/{ran}/workflow", json={}).status_code == 422


def test_the_button_also_works_in_a_flow_that_may_only_plan(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}])
    id = new_chat(client, project, "Look around", level="plan")
    wait(client, id)
    assert "only plan" in use(client, id, "save_workflow", fails=True, definition=GREET)
    post(client, f"/work/chats/{id}/workflow")
    wait(client, id)
    assert "Saved as greet" in use(client, id, "save_workflow", definition=GREET)
    post(client, f"/work/chats/{id}/messages", text="Now something else")
    wait(client, id)
    use(client, id, "save_workflow", fails=True, definition=GREET, replace=True)


def test_a_workflow_keeps_its_scripts_beside_it(serve, project):
    client = serve(turns=[])
    id = new_chat(client, project)
    script = GREET.replace('echo "hello $INPUT_GOAL"', 'bash "{{conduit_dir}}/bin/hi.sh"')
    folder = project / ".atelier/conduits/greet"
    for bad in ("../up.sh", "/tmp/x", "conduit.yaml", "Conduit.YAML", ".env", "a//..", ""):
        use(client, id, "save_workflow", fails=True, definition=script, files={bad: "x"})
    wrong = script.replace("task: bash", "depends_on: [hey]\n      task: bash")
    use(client, id, "save_workflow", fails=True, definition=wrong, files={"bin/hi.sh": "x"})
    assert not folder.exists()
    use(client, id, "save_workflow", definition=script,
        files={"bin/hi.sh": 'echo "hi from the script, $INPUT_GOAL"\n'})
    assert cards(client, id)[0]["name"] == "greet"
    use(client, id, "save_workflow", fails=True, definition=wrong, replace=True,
        files={"bin/hi.sh": "broken", "new.sh": "x"})
    assert "from the script" in (folder / "bin/hi.sh").read_text()
    assert not (folder / "new.sh").exists()
    run = new_chat(client, project, "Ana", harness="workflow:greet")
    assert result_of(wait(client, run)) == ["hi from the script, Ana"]


# --- Where a workflow runs ------------------------------------------------------------


@pytest.fixture
def shop(tmp_path):
    folder = tmp_path / "shop"
    folder.mkdir()
    git(folder, "init", "-b", "main")
    git(folder, "config", "user.name", "T")
    git(folder, "config", "user.email", "t@example.com")
    git(folder, "commit", "--allow-empty", "-m", "first")
    return folder


def add(client, folder):
    assert client.post("/work/spaces", json={"path": str(folder)}).is_success


def test_a_workflow_runs_in_the_folder_the_person_chose(serve, project, shop, workflow):  # noqa: F811
    client = serve(turns=[{"chunks": ["ok"]}])
    from_project = f"{workflow(HELLO)}@{project}"
    where = {"space": str(shop), "home": str(project)}
    assert client.get("/work/workflows/hello", params=where).status_code == 422  # Not open yet.
    add(client, shop)
    reviewed = client.get("/work/workflows/hello", params=where).json()
    assert reviewed["file"].startswith(str(project))
    assert client.get("/work/workflows/hello", params={"space": str(shop)}).status_code == 422

    chat = new_chat(client, shop, harness=from_project)
    post(client, f"/work/chats/{chat}/messages", text="Hi", digest=reviewed["digest"])
    view = wait(client, chat)
    assert run_of(view)["status"] == "completed", view["items"]
    assert (shop / "said.txt").read_text() == "Hi (plain)\n"
    assert not (project / "said.txt").exists()
    assert view["detail"]["title"] == "hello: Hi"

    # The page can begin another flow with this run, which knows where the workflow is.
    again = post(client, f"/work/runs/{run_of(view)['flow']}/chat", space=str(shop),
                 harness=from_project)
    assert chat_view(client, again["id"])["items"][0]["to"] == from_project


def test_a_run_in_another_folder_continues_with_the_same_workflow(
        serve, project, shop, workflow):  # noqa: F811
    client = serve(turns=[{"chunks": ["ok"]}, {"chunks": ["ok"]}])
    add(client, shop)
    spec = sh("half", "test -f ready && echo done")
    chat = new_chat(client, shop, harness=f"{workflow(spec)}@{project}")
    post(client, f"/work/chats/{chat}/messages", text="")
    assert run_of(wait(client, chat))["status"] == "failed"
    (shop / "ready").write_text("")
    client.patch(f"/work/chats/{chat}", json={"harness": "fake"})  # An agent repaired it.
    wait(client, chat)
    post(client, f"/work/chats/{chat}/continue")
    view = wait(client, chat)
    assert run_of(view)["status"] == "completed", view["items"]
    assert view["detail"]["harness"] == f"workflow:half@{project}"


def test_a_folder_that_moved_keeps_its_workflows(serve, project, shop, workflow, tmp_path):  # noqa: F811
    client = serve(turns=[])
    add(client, shop)
    folder = shop / ".atelier/conduits/only"
    folder.mkdir(parents=True)
    (folder / "conduit.yaml").write_text(json.dumps(sh("only", 'basename "$PWD"')))
    chat = new_chat(client, project, harness=f"workflow:only@{shop}")
    post(client, f"/work/chats/{chat}/messages", text="")
    assert result_of(wait(client, chat)) == [project.name]
    shop.rename(tmp_path / "store")
    found = client.post("/work/spaces/found", json={
        "path": str(shop), "now": str(tmp_path / "store")})
    assert found.is_success, found.text
    post(client, f"/work/chats/{chat}/messages", text="")
    view = wait(client, chat)
    assert view["detail"]["harness"] == f"workflow:only@{tmp_path / 'store'}"
    assert run_of(view)["status"] == "completed"
