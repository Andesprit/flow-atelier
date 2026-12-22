"""The same message for several agents, and the work of one brought home."""
import subprocess
from pathlib import Path

from tests.test_api.conftest import git
from tests.test_api.test_work import kinds, new_chat, said, wait
from tests.test_api.test_work_flows import children, session, use

WRITES = [{"chunks": ["I made it"], "write": {"path": "made.txt", "text": "by the agent\n"}}]


def branches(project):
    return subprocess.run(["git", "branch", "--format=%(refname:short)"], cwd=project,
                          capture_output=True, text=True, check=True).stdout.split()


def several(client, chat, *agents, text="Fix the login"):
    return client.post(f"/work/chats/{chat}/several", json={
        "message": {"text": text}, "agents": [{"harness": a} for a in agents]})


def bring(client, project, source):
    return client.post("/work/bring", json={"space": str(project), "source": source})


def test_several_agents_get_the_same_message_each_in_its_own_copy(serve, project):
    client = serve(turns=WRITES)
    parent = new_chat(client, project, level="edits")
    assert several(client, parent, "fake").status_code == 422
    assert several(client, parent, "fake", "workflow:x").status_code == 422
    assert several(client, parent, "fake", "other").status_code == 204

    tries = children(client, parent)
    assert [t["title"] for t in tries] == ["fake", "other"]
    assert len({str(project), *(t["space"] for t in tries)}) == 3
    ends = [wait(client, t["id"]) for t in tries]
    assert [said(end) for end in ends] == [["I made it"], ["from the other agent"]]
    assert not (project / "made.txt").exists()

    # The flow they belong to took no turn. It is news once, when the last one is over.
    view = wait(client, parent, state=("done",))
    assert kinds(view) == ["user", "flow", "flow"]
    asked, *cards = view["items"]
    assert {c["group"] for c in cards} == {asked["id"]}
    assert (view["detail"]["title"], view["detail"]["line"]) == ("Fix the login", "Asked 2 agents")
    assert [t["state"] for t in children(client, parent)] == ["idle", "idle"]
    assert several(client, parent, "fake", "other").status_code == 422

    # Its own agent can look at what they did.
    text = use(client, parent, "read_flow", flow=tries[0]["id"][:8])
    assert "I made it" in text and tries[0]["space"] in text
    assert "read_flow shows" in session(client, parent).words()


def test_the_work_of_one_is_brought_home_and_the_rest_deleted(serve, project):
    client = serve(turns=WRITES)
    parent = new_chat(client, project, level="edits")
    several(client, parent, "fake", "other")
    first, second = children(client, parent)
    wait(client, first["id"])
    wait(client, parent, state=("done",))

    (project / "app.py").write_text("one\nmine\n")  # The person's own work stays.
    git(project, "add", "app.py")
    done = bring(client, project, first["space"]).json()
    assert done["paths"] == ["made.txt"]
    assert (project / "made.txt").read_text() == "by the agent\n"
    assert (project / "app.py").read_text() == "one\nmine\n"
    client.post("/work/restore", json={"space": str(project), **done})
    assert not (project / "made.txt").exists()

    # Work that is in a commit comes too. What does not fit changes nothing.
    theirs = Path(second["space"])
    (theirs / "app.py").write_text("one\ntheirs\n")
    (theirs / "more.txt").write_text("more\n")
    git(theirs, "add", "-A")
    git(theirs, "commit", "-m", "theirs")
    refused = bring(client, project, second["space"])
    assert refused.status_code == 409 and "app.py" in refused.json()["detail"]
    assert not (project / "more.txt").exists()
    (project / "app.py").write_text("zero\none\ntwo\n")
    git(project, "commit", "-am", "ours")
    (project / "app.py").write_text("one\ntwo\n")
    assert sorted(bring(client, project, second["space"]).json()["paths"]) == [
        "app.py", "more.txt"]
    assert (project / "app.py").read_text() == "one\ntheirs\n"

    assert len(branches(project)) == 3
    client.delete(f"/work/chats/{parent}", params={"worktrees": True})
    assert not Path(first["space"]).exists() and not theirs.exists()
    # A branch with a commit of its own stays.
    assert branches(project) == ["atelier/fix-the-login-2", "main"]
    assert (project / "more.txt").exists()


def test_a_worktree_stays_while_something_else_works_in_it(serve, project):
    client = serve(turns=[])
    parent = new_chat(client, project, level="edits")
    several(client, parent, "fake", "other")
    first, second = children(client, parent)
    guest = new_chat(client, first["space"], "Look at it")
    wait(client, guest)
    for child in (first, second):
        wait(client, child["id"])
        client.delete(f"/work/chats/{child['id']}", params={"worktrees": True})
    assert Path(first["space"]).exists() and not Path(second["space"]).exists()
    client.delete(f"/work/chats/{guest}")
    assert Path(first["space"]).exists() and project.exists()


def test_a_folder_without_git_takes_only_plans(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["a plan"]}])
    plain = tmp_path / "plain"
    plain.mkdir()
    client.post("/work/spaces", json={"path": str(plain)})
    parent = new_chat(client, plain, level="edits")
    assert "only plan" in several(client, parent, "fake", "other").json()["detail"]
    client.patch(f"/work/chats/{parent}", json={"level": "plan"})
    assert several(client, parent, "fake", "other").status_code == 204
    assert {c["space"] for c in children(client, parent)} == {str(plain.resolve())}
    wait(client, parent, state=("done",))


def test_a_restart_ends_what_the_agents_were_doing(serve, project):
    client = serve(turns=[{"chunks": ["late"], "delay_before": 30}])
    parent = new_chat(client, project, level="edits")
    several(client, parent, "fake", "other")
    first, second = children(client, parent)
    wait(client, first["id"], state=("working",))
    wait(client, second["id"])
    client.__exit__(None, None, None)
    client = serve(turns=[])
    states = {c["id"]: c["state"] for c in children(client, parent)}
    assert states == {first["id"]: "failed", second["id"]: "idle"}
    assert not session(client, first["id"]).trial
    assert session(client, parent).unseen
