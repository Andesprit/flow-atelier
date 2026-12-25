"""Workflows that an agent writes from its conversation."""
import yaml

from flow_atelier.cli.commands.check import _check_one
from flow_atelier.core.atelier import Atelier
from flow_atelier.services.workspace.authoring import EXAMPLE, GUIDE
from tests.test_api.conftest import git
from tests.test_api.test_work import new_chat, wait
from tests.test_api.test_work_flows import use

GREET = """\
# The person reads this.
name: greet
description: Greets someone
inputs:
  goal: Who to greet
tasks:
  - hi:
      description: Say hi
      tool: tool:bash
      task: echo "hello $INPUT_GOAL"
"""


ASKED = GREET + """\
  - ask:
      description: The person decides
      tool: tool:hitl
      approval: true
      depends_on: [hi]
      inputs:
        fine: Is it fine?
      task: "{{hi.output}}"
"""


def cards(client, id):
    return [i for i in wait(client, id)["items"] if i["kind"] == "workflow"]


def test_the_example_in_the_guide_is_right(project, monkeypatch):
    folder = project / ".atelier/conduits/add-endpoint"
    folder.mkdir(parents=True)
    (folder / "conduit.yaml").write_text(EXAMPLE)
    monkeypatch.setattr(Atelier, "tool_readiness", lambda *_, **__: [])  # No agents needed here.
    checked = _check_one(Atelier(base_dir=project / ".atelier"), "add-endpoint", "project",
                         recursive=True)
    assert checked["error"] is None
    assert "warnings" not in checked
    assert checked["required_inputs"] == ["goal"]
    assert EXAMPLE in GUIDE
    assert "{{inputs.goal}}" in GUIDE.replace(EXAMPLE, "")
    assert "{{{" not in GUIDE


def test_an_agent_saves_a_workflow_that_the_person_can_run(serve, project):
    client = serve(turns=[])
    id = new_chat(client, project)
    assert "tool:hitl" in use(client, id, "workflow_guide")
    told = use(client, id, "save_workflow", definition=GREET)
    assert "Saved as greet" in told and "It asks for: goal." in told
    # As the agent wrote it, with its comments.
    saved = project / ".atelier/conduits/greet/conduit.yaml"
    assert saved.read_text() == GREET
    card = cards(client, id)[0]
    assert (card["name"], card["space"], card["steps"]) == ("greet", str(project), 1)
    run = new_chat(client, project, "Ana", harness="workflow:greet")
    assert wait(client, run)["items"][1]["results"][0]["text"] == "hello Ana"

    # Another agent's work is not lost by accident.
    other = ASKED.replace("hello", "bye")
    assert "already" in use(client, id, "save_workflow", fails=True, definition=other)
    assert saved.read_text() == GREET
    use(client, id, "save_workflow", definition=other, replace=True)
    assert saved.read_text() == other
    assert [p.name for p in saved.parent.iterdir()] == ["conduit.yaml"]


def test_a_workflow_that_cannot_run_is_not_kept(serve, project):
    client = serve(turns=[])
    id = new_chat(client, project)
    folder = project / ".atelier/conduits/greet"
    wrong = GREET.replace("task: echo", "depends_on: [hey]\n      task: echo")
    told = use(client, id, "save_workflow", fails=True, definition=wrong)
    assert "unknown task" in told and "hey" in told
    assert not folder.exists()
    nobody = GREET.replace("tool:bash", "harness:nobody")
    assert "nobody" in use(client, id, "save_workflow", fails=True, definition=nobody)
    missing = GREET.replace("tool:bash", "tool:conduit").replace('echo "hello $INPUT_GOAL"', "gone")
    assert "gone" in use(client, id, "save_workflow", fails=True, definition=missing)
    use(client, id, "save_workflow", definition=GREET)
    use(client, id, "save_workflow", fails=True, definition=wrong, replace=True)
    assert (folder / "conduit.yaml").read_text() == GREET
    for bad in ("name: [", "just words", "name: ../up\n", yaml.safe_dump({"tasks": []})):
        use(client, id, "save_workflow", fails=True, definition=bad)
    assert len(cards(client, id)) == 1
    client.patch(f"/work/chats/{id}", json={"level": "plan"})
    assert "only plan" in use(client, id, "save_workflow", fails=True, definition=GREET,
                              replace=True)


def test_a_workflow_from_a_worktree_is_not_lost_with_it(serve, project):
    (project / ".gitignore").write_text("node_modules/\n")
    git(project, "commit", "-qam", "Share the workflows")
    client = serve(turns=[])
    tree = client.post("/work/worktrees", json={"space": str(project), "branch": "side"}).json()
    id = new_chat(client, tree["path"])
    use(client, id, "save_workflow", definition=GREET)
    assert cards(client, id)[0]["space"] == tree["path"]  # Git takes it along.
    (project / ".git/info").mkdir(exist_ok=True)  # For all worktrees.
    (project / ".git/info/exclude").write_text(".atelier/\n")
    use(client, id, "save_workflow", definition=GREET.replace("greet", "wave"))
    assert cards(client, id)[1]["space"] == str(project)
    assert (project / ".atelier/conduits/wave/conduit.yaml").exists()
