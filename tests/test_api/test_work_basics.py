"""Going back in a chat, copies of it, attached files, branches, commits and editors."""
import asyncio
import subprocess
import time
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from flow_atelier.services.workspace import editors, hub
from flow_atelier.services.workspace import git as git_service
from flow_atelier.services.workspace.agents import AgentSession
from flow_atelier.services.workspace.git import WorkspaceError
from tests.test_api.conftest import agent, git
from tests.test_api.test_work import HOST, chat_view, new_chat, said, wait


def out(folder, *args):
    return subprocess.run(["git", *args], cwd=folder, check=True, capture_output=True,
                          text=True).stdout.strip()


def say(client, chat, text, **more):
    sent = client.post(f"/work/chats/{chat}/messages", json={"text": text, **more})
    assert sent.status_code == 204, sent.text
    time.sleep(0.2)
    return wait(client, chat)


@pytest.fixture
def heard(tmp_path):
    """What the agent was sent, in its own words."""
    log = tmp_path / "log"
    log.mkdir()
    known = []  # Each agent has a file, named by its process: that says nothing of its age.

    def read():
        known.extend(sorted(p for p in log.glob("*.jsonl") if p not in known))
        return "".join(p.read_text() for p in known)

    read.path = str(log)
    return read


# --- Going back in a chat --------------------------------------------------------------


def test_a_message_is_taken_back_with_all_that_came_after_it(serve, project, heard):
    client = serve(record_path=heard.path, turns=[
        {"chunks": ["first answer"]},
        {"chunks": ["second answer"], "write": {"path": "app.py", "text": "broken\n"}},
    ])
    chat = new_chat(client, project, "one")
    wait(client, chat)
    view = say(client, chat, "two")
    message = [i for i in view["items"] if i["kind"] == "user"][1]
    cut = client.post(f"/work/chats/{chat}/cut/{message['id']}", json={"files": True})
    assert cut.json()["text"] == "two"

    view = chat_view(client, chat)
    assert [i["kind"] for i in view["items"]] == ["user", "assistant", "turn_end", "notice"]
    assert (project / "app.py").read_text() == "one\ntwo\n"
    before = heard()
    say(client, chat, "three")
    # Its new session is told what is left, and nothing of what was taken back.
    told = heard().removeprefix(before)
    assert "first answer" in told and "three" in told
    assert "second answer" not in told


def test_the_files_stay_when_only_the_words_go_back(serve, project):
    client = serve(turns=[{"chunks": ["ok"], "write": {"path": "app.py", "text": "new\n"}}])
    chat = new_chat(client, project, "one")
    message = wait(client, chat)["items"][0]["id"]
    assert client.post(f"/work/chats/{chat}/cut/{message}", json={}).status_code == 200
    assert chat_view(client, chat)["items"] == []
    assert (project / "app.py").read_text() == "new\n"
    assert client.post(f"/work/chats/{chat}/cut/{message}", json={}).status_code == 422


def test_a_chat_that_works_is_not_cut(serve, project):
    client = serve(turns=[{"chunks": ["ok"], "delay_before": 1}])
    chat = new_chat(client, project, "one")
    message = chat_view(client, chat)["items"][0]["id"]
    assert client.post(f"/work/chats/{chat}/cut/{message}", json={}).status_code == 422
    assert said(wait(client, chat)) == ["ok"]


def test_a_message_sent_while_another_goes_back_is_kept(serve, project, monkeypatch):
    client = serve(turns=[{"chunks": ["ok"]}])
    chat = new_chat(client, project, "one")
    message = wait(client, chat)["items"][0]["id"]
    work, leave = client.app.state.workspace, AgentSession._disconnect

    async def slowly(self):
        await asyncio.sleep(0.3)
        await leave(self)

    monkeypatch.setattr(AgentSession, "_disconnect", slowly)

    async def both():
        cut = asyncio.create_task(work.cut_chat(chat, message, False))
        await asyncio.sleep(0.1)
        work.chat(chat).send({"text": "two"})
        await cut

    client.portal.call(both)
    view = wait(client, chat)
    assert [i["text"] for i in view["items"] if i["kind"] == "user"] == ["two"]
    assert said(view) == ["ok"]


def test_a_chat_whose_first_message_went_back_stays(serve, project, monkeypatch):
    monkeypatch.setattr(hub, "SAVE_SECONDS", 0.05)
    client = serve(turns=[{"chunks": ["ok"]}])
    chat = new_chat(client, project, "one")
    message = wait(client, chat)["items"][0]["id"]
    client.app.state.workspace.save()
    client.post(f"/work/chats/{chat}/cut/{message}", json={})
    monkeypatch.setattr(hub, "REST_SECONDS", 0)
    time.sleep(0.4)
    assert chat in client.app.state.workspace.agents
    client.portal.call(client.app.state.workspace.stop)
    # What was taken back does not return with the server.
    assert chat_view(serve(), chat)["items"] == []


def test_files_do_not_go_back_under_another_agent(serve, project):
    client = serve(turns=[{"chunks": ["ok"], "write": {"path": "b.py", "text": "b\n"}}])
    first = new_chat(client, project, "one")
    message = wait(client, first)["items"][0]["id"]
    (project / "b.py").unlink()
    client.app.state.atelier.executors["harness:other"].launch_cmd = agent(
        project, turns=[{"chunks": ["ok"], "write": {"path": "c.py", "text": "c\n"}},
                        {"chunks": ["late"], "delay_before": 1}])
    second = new_chat(client, project, "one", harness="other")
    wait(client, second)
    client.post(f"/work/chats/{second}/messages", json={"text": "two"})
    for path, body in ((f"cut/{message}", {"files": True}), (f"rewind/{message}", None)):
        assert client.post(f"/work/chats/{first}/{path}", json=body).status_code == 422
    assert (project / "c.py").exists()
    assert len(chat_view(client, first)["items"]) > 1
    wait(client, second)


# --- Copies ------------------------------------------------------------------------------


def test_a_copy_goes_its_own_way_and_keeps_its_snapshots(serve, project, heard):
    client = serve(record_path=heard.path, turns=[
        {"chunks": ["first answer"], "write": {"path": "app.py", "text": "new\n"}},
        {"chunks": ["second answer"]},
    ])
    chat = new_chat(client, project, "one")
    end = wait(client, chat)["items"][-1]
    assert end["kind"] == "turn_end"
    say(client, chat, "two")
    copy = client.post(f"/work/chats/{chat}/copy", json={"until": end["id"]}).json()["id"]
    assert said(chat_view(client, copy)) == ["first answer"]
    whole = client.post(f"/work/chats/{chat}/copy", json={}).json()["id"]
    assert said(chat_view(client, whole)) == ["first answer", "second answer"]

    before = heard()
    say(client, copy, "other way")
    assert "first answer" in heard().removeprefix(before)
    assert len(said(chat_view(client, chat))) == 2

    # The first chat goes away with its snapshots; the copy can still undo its turn.
    client.delete(f"/work/chats/{chat}")
    git(project, "reflog", "expire", "--expire=now", "--all")
    git(project, "gc", "--prune=now")
    message = chat_view(client, copy)["items"][0]["id"]
    assert client.post(f"/work/chats/{copy}/rewind/{message}").status_code == 200
    assert (project / "app.py").read_text() == "one\ntwo\n"


def test_a_copy_of_a_chat_that_works_ends_before_the_turn(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}, {"chunks": ["late"], "delay_before": 1}])
    chat = new_chat(client, project, "one")
    wait(client, chat)
    client.post(f"/work/chats/{chat}/messages", json={"text": "two"})
    copy = client.post(f"/work/chats/{chat}/copy", json={}).json()["id"]
    view = chat_view(client, copy)
    assert [i["kind"] for i in view["items"]] == ["user", "assistant", "turn_end"]
    assert view["detail"]["state"] == "idle"


def test_chats_are_found_by_what_was_said(serve, project):
    client = serve(turns=[{"chunks": ["The walrus is in the garden"]}])
    chat = new_chat(client, project, "Where is it?")
    wait(client, chat)
    found = client.get("/work/chats/search", params={"q": "WALRUS"}).json()
    said = next(i for i in chat_view(client, chat)["items"] if i["kind"] == "assistant")
    assert found == [{"session": chat, "item": said["id"], "text": "The walrus is in the garden"}]
    assert client.get("/work/chats/search", params={"q": "penguin"}).json() == []


# --- Attached files -------------------------------------------------------------------------


def test_any_file_can_be_attached(serve, project, heard, tmp_path):
    client = serve(record_path=heard.path, turns=[{"chunks": ["read it"]}])
    file = client.post("/work/attachments", params={"name": "../notes.pdf"}, content=b"%PDF").json()
    assert "/" not in file["name"]
    chat = new_chat(client, project)
    wait(client, chat)
    view = say(client, chat, "", attached=[file])
    kept = tmp_path / "user/chats/files" / file["id"] / file["name"]
    assert kept.read_bytes() == b"%PDF" and file["path"] == str(kept)
    assert view["items"][0]["attached"][0]["path"] == str(kept)
    read = client.get(f"/work/kept/{file['id']}/{kept.name}/text").json()
    assert (read["text"], read["reason"]) == ("%PDF", None)
    assert not (project / file["name"]).exists()
    client.delete(f"/work/chats/{chat}")
    assert not kept.exists()


def test_a_copy_keeps_the_attached_file(serve, project, tmp_path):
    client = serve(turns=[{"chunks": ["ok"]}])
    file = client.post("/work/attachments", params={"name": "a.txt"}, content=b"a").json()
    chat = new_chat(client, project)
    say(client, chat, "look", attached=[file])
    copy = client.post(f"/work/chats/{chat}/copy", json={}).json()["id"]
    client.delete(f"/work/chats/{chat}")
    assert (tmp_path / "user/chats/files" / file["id"]).exists()
    client.delete(f"/work/chats/{copy}")
    assert not (tmp_path / "user/chats/files" / file["id"]).exists()


def test_a_file_that_is_too_large_or_gone_is_refused(serve, project, tmp_path, monkeypatch):
    monkeypatch.setattr(hub, "FILE_BYTES", 3)
    client = serve()
    refused = client.post("/work/attachments", params={"name": "a"}, content=b"1234")
    assert refused.status_code == 422
    assert list((tmp_path / "user/chats/files").iterdir()) == []
    chat = new_chat(client, project)
    for id in ("0" * 32, "../" * 10 + "aa"):
        gone = client.post(f"/work/chats/{chat}/messages", json={
            "text": "x", "attached": [{"id": id, "name": "a"}]})
        assert gone.status_code == 422


@pytest.mark.parametrize(("name", "kept"), [
    ("..", "file"), ("", "file"), (".env", ".env"), ("a/b\\c:d.txt", "a_b_c_d.txt"),
    ("x\0y", "x_y"), ("report. ", "report"), ("a" * 9 + " " + "b" * 145 + ".txt", "b" * 145 + ".txt"),
])
def test_file_names_from_a_browser_are_safe(name, kept):
    assert hub.file_name(name) == kept
    assert hub.file_name(kept) == kept  # The page sends the name back.


# --- Branches and commits --------------------------------------------------------------------


def test_a_folder_moves_to_another_branch(serve, project):
    client = serve()
    space = {"space": str(project)}
    assert client.post("/work/switch", json={**space, "branch": "work", "create": True}
                       ).status_code == 204
    assert client.get("/work/spaces").json()["spaces"][0]["branch"] == "work"
    (project / "app.py").write_text("work\n")
    git(project, "commit", "-am", "on work")
    assert client.post("/work/switch", json={**space, "branch": "main"}).status_code == 204
    assert (project / "app.py").read_text() == "one\ntwo\n"
    # Work that does not fit the other branch is never lost.
    (project / "app.py").write_text("mine\n")
    assert client.post("/work/switch", json={**space, "branch": "work"}).status_code == 422
    assert (project / "app.py").read_text() == "mine\n"
    # One that a worktree has open says where.
    tree = client.post("/work/worktrees", json={**space, "branch": "work"}).json()["path"]
    [other] = client.get("/work/branches", params=space).json()["trees"]
    assert other["branch"] == "work" and Path(other["path"]).samefile(tree)
    for bad in ("--detach", "a b", "missing"):
        assert client.post("/work/switch", json={**space, "branch": bad}).status_code == 422


def test_a_branch_does_not_change_under_an_agent(serve, project):
    client = serve(turns=[{"chunks": ["ok"], "delay_before": 1}])
    chat = new_chat(client, project, "one")
    refused = client.post("/work/switch", json={
        "space": str(project), "branch": "work", "create": True})
    assert refused.status_code == 422
    assert "“one” is working in project. Stop it first." in refused.json()["detail"]
    # Nor from a folder around it.
    client.post("/work/spaces", json={"path": str(project.parent)})
    around = {"space": str(project.parent), "repo": "project", "branch": "work", "create": True}
    assert client.post("/work/switch", json=around).status_code == 422
    wait(client, chat)


def test_a_turn_that_starts_during_a_pull_keeps_its_files(serve, project, monkeypatch):
    client = serve(turns=[{"chunks": ["ok"], "delay_before": 0.5}] * 3)
    chat = new_chat(client, project)
    wait(client, chat)

    async def fetch(root):  # The network is slow, and the person goes on.
        client.app.state.workspace.chat(chat).send({"text": "go"})

    async def pull(root):  # So does the merge.
        client.app.state.workspace.chat(chat).send({"text": "go on"})
        await asyncio.sleep(0.3)
        (project / "theirs.py").write_text("x\n")

    monkeypatch.setattr(git_service, "fetch", fetch)
    monkeypatch.setattr(git_service, "pull", pull)
    space = {"space": str(project)}
    assert "Stop it first" in client.post("/work/pull", json=space).text
    wait(client, chat)
    monkeypatch.setattr(git_service, "fetch", AsyncMock())
    assert client.post("/work/pull", json=space).status_code == 204
    assert wait(client, chat)["items"][-1]["files"] == []


def test_new_commits_of_others_are_pulled(serve, project, tmp_path):
    client = serve()
    space = {"space": str(project)}
    git(tmp_path, "init", "--bare", "-b", "main", "remote.git")
    git(project, "remote", "add", "origin", str(tmp_path / "remote.git"))
    git(project, "push", "-u", "origin", "main")
    git(tmp_path, "clone", "remote.git", "theirs")
    (tmp_path / "theirs/app.py").write_text("theirs\n")
    git(tmp_path / "theirs", "commit", "-am", "theirs")
    git(tmp_path / "theirs", "push", "origin", "main", "main:their-branch")

    assert client.post("/work/fetch", json=space).status_code == 204
    assert client.get("/work/changes", params=space).json()["branch"]["behind"] == 1
    listed = client.get("/work/branches", params=space).json()
    assert (listed["branches"], listed["remote"]) == (["main"], ["their-branch"])
    assert client.post("/work/pull", json=space).status_code == 204
    assert (project / "app.py").read_text() == "theirs\n"
    assert client.post("/work/switch", json={**space, "branch": "their-branch"}).status_code == 204

    # Both sides moved: say so instead of merging.
    git(project, "switch", "main")
    (tmp_path / "theirs/app.py").write_text("again\n")
    git(tmp_path / "theirs", "commit", "-am", "again")
    git(tmp_path / "theirs", "push", "origin", "main")
    git(project, "commit", "--allow-empty", "-m", "mine")
    both = client.post("/work/pull", json=space)
    assert (both.status_code, "both have new commits" in both.text) == (422, True)


def test_commits_are_listed_with_what_they_changed(serve, project, tmp_path):
    client = serve()
    space = {"space": str(project)}
    git(tmp_path, "init", "--bare", "remote.git")
    git(project, "remote", "add", "origin", str(tmp_path / "remote.git"))
    git(project, "push", "-u", "origin", "main")
    (project / "app.py").write_text("one\n  two\nthree\n")
    git(project, "commit", "-am", "second")
    listed = client.get("/work/commits", params=space).json()
    assert [(c["subject"], c["author"], c["pushed"]) for c in listed] == [
        ("second", "T", False), ("first", "T", True)]

    second = client.get("/work/commit", params={**space, "id": listed[0]["id"]}).json()
    assert [(f["path"], f["added"], f["removed"]) for f in second["files"]] == [("app.py", 2, 1)]
    sides = {**space, "path": "app.py", "before": second["before"], "after": second["after"]}
    assert "+  two" in client.get("/work/diff", params=sides).json()["patch"]
    quiet = client.get("/work/diff", params={**sides, "whitespace": False}).json()["patch"]
    assert "+three" in quiet and "+  two" not in quiet

    # A signed commit, whose check git would print among them, by someone with an odd name.
    signed = (f"tree {out(project, 'rev-parse', 'HEAD^{tree}')}\nparent {listed[0]['id']}\n"
              "author A\x1fB <a@example.com> 1 +0000\ncommitter A <a@example.com> 1 +0000\n"
              "gpgsig -----BEGIN SSH SIGNATURE-----\n eA==\n -----END SSH SIGNATURE-----\n\n"
              "third\n")
    (project / ".git/signed").write_text(signed, newline="\n")
    git(project, "reset", "--soft", out(project, "hash-object", "-t", "commit", "-w",
                                        ".git/signed"))
    git(project, "config", "log.showSignature", "true")
    third = client.get("/work/commits", params=space).json()[0]
    assert (third["id"], third["author"], third["subject"]) == (
        out(project, "rev-parse", "HEAD"), "A\x1fB", "third")
    first = client.get("/work/commit", params={**space, "id": listed[1]["id"]}).json()
    assert {f["path"] for f in first["files"]} == {".gitignore", "app.py"}


def test_a_change_of_only_spaces_is_not_shown_as_a_new_file(serve, project):
    client = serve()
    (project / "app.py").write_text("one\n    two\n")
    (project / "new.py").write_text("new\n")
    ask = {"space": str(project), "whitespace": False}
    assert client.get("/work/diff", params={**ask, "path": "app.py"}).json()["patch"] == ""
    assert "+new" in client.get("/work/diff", params={**ask, "path": "new.py"}).json()["patch"]


def test_an_agent_writes_the_commit_message(serve, project, heard):
    client = serve(record_path=heard.path, turns=[{"chunks": ["```\nCount to three\n```"]}])
    (project / "app.py").write_text("one\ntwo\nthree\n")
    (project / "other.py").write_text("not chosen\n")
    written = client.post("/work/commit-message", json={
        "space": str(project), "paths": ["app.py"], "harness": "fake"})
    assert written.json() == {"message": "Count to three"}
    assert "+three" in heard() and "- first" in heard() and "not chosen" not in heard()
    assert client.app.state.workspace.agents == {}


def test_a_commit_message_is_written_without_files_from_outside(serve, project, tmp_path, heard):
    client = serve(record_path=heard.path, turns=[{"chunks": ["Link the notes"]}])
    (tmp_path / "private").mkdir()
    (tmp_path / "private/key").write_text("secret words\n")
    (project / "docs").symlink_to(tmp_path / "private")
    written = client.post("/work/commit-message", json={
        "space": str(project), "paths": ["docs", "docs/key"], "harness": "fake"})
    assert written.status_code == 200
    assert "- docs" in heard() and "secret words" not in heard()


def test_an_agent_that_wants_to_act_for_a_commit_message_is_refused(serve, project):
    client = serve(turns=[{"chunks": ["Done"], "ask_permission": {
        "summary": "rm", "kind": "execute", "options": [
            {"id": "yes", "label": "Allow", "kind": "allow_once"},
            {"id": "no", "label": "Reject", "kind": "reject_once"}]}}])
    (project / "app.py").write_text("x\n")
    written = client.post("/work/commit-message", json={
        "space": str(project), "paths": ["app.py"], "harness": "fake"})
    assert written.status_code == 200 and "Done" in written.json()["message"]


# --- Folders ------------------------------------------------------------------------------------


def test_a_repository_is_copied_and_listed(serve, project, tmp_path):
    client = serve()
    into = tmp_path / "code"
    into.mkdir()
    made = client.post("/work/clone", json={"address": str(project), "folder": str(into)})
    assert made.json() == {"path": str(into / "project")}
    assert (into / "project/app.py").exists()
    assert str(into / "project") in [s["path"] for s in client.get("/work/spaces").json()["spaces"]]
    for address in (str(project), "--upload-pack=touch x", "ext::sh -c x", str(tmp_path / "no")):
        refused = client.post("/work/clone", json={"address": address, "folder": str(into)})
        assert refused.status_code == 422, address
    assert [p.name for p in into.iterdir()] == ["project"]


def test_a_copy_that_was_cut_short_is_not_in_the_way(monkeypatch, tmp_path):
    async def cut_short(folder, *args, **options):
        (tmp_path / "project/.git").mkdir(parents=True)
        raise WorkspaceError("git clone took longer than 1800 seconds")

    monkeypatch.setattr(git_service, "run", cut_short)
    with pytest.raises(WorkspaceError):
        asyncio.run(git_service.clone("owner/project", tmp_path))
    assert list(tmp_path.iterdir()) == []


def test_the_commands_of_a_folder_are_kept_for_the_person(serve, project):
    client = serve()
    actions = [{"name": "Test", "command": "pytest", "setup": False}]
    assert client.put("/work/actions", json={"space": str(project), "actions": actions}
                      ).status_code == 204
    client.post("/work/spaces", json={"path": str(project.parent)})
    assert client.get("/work/spaces").json()["spaces"][0]["actions"] == actions
    assert out(project, "status", "--porcelain") == ""


def test_an_editor_opens_the_folder_and_a_line(monkeypatch, tmp_path):
    monkeypatch.setattr(editors.shutil, "which", lambda name: f"/bin/{name}")
    file = tmp_path / "a.py"
    assert editors.command_for("code", tmp_path, file, 3) == [
        "/bin/code", str(tmp_path), "-g", f"{file}:3"]
    assert editors.command_for("zed", tmp_path, file, 3) == ["/bin/zed", f"{file}:3"]
    assert editors.command_for("idea", tmp_path, None, None) == ["/bin/idea", str(tmp_path)]
    # Shown, never opened: that could run it.
    monkeypatch.setattr(editors.sys, "platform", "linux")
    assert editors.command_for("files", tmp_path / "x", file, None) == ["xdg-open", str(tmp_path)]
    monkeypatch.setattr(editors.sys, "platform", "darwin")
    app = tmp_path / "Guide.app/README.md"
    assert editors.command_for("files", tmp_path, app, None) == ["open", "-R", str(app)]
    # Windows gives these names to its shell.
    monkeypatch.setattr(editors.shutil, "which", lambda name: f"C:/{name}.CMD")
    with pytest.raises(WorkspaceError):
        editors.command_for("code", tmp_path, tmp_path / "a&calc&.py", 3)
    with pytest.raises(WorkspaceError):
        editors.command_for("rm", tmp_path, None, None)


def test_only_files_of_the_folder_open_in_an_editor(serve, project, monkeypatch):
    shown = []
    monkeypatch.setattr(editors, "show", lambda *what: shown.append(what))
    client = serve()
    body = {"space": str(project), "editor": "code"}
    assert client.post("/work/editors", json={**body, "path": "app.py", "line": 2}
                       ).status_code == 204
    assert client.post("/work/editors", json={**body, "path": "../x"}).status_code == 422
    assert shown == [("code", project, project / "app.py", 2)]


def test_the_agents_a_person_has_come_first(serve, monkeypatch, tmp_path):
    client = serve(turns=[])
    hub = client.app.state.workspace
    found = {"claude": "/bin/claude", "npx": "/bin/npx"}
    monkeypatch.setattr("shutil.which", lambda name, *_, **__: found.get(name))
    monkeypatch.setattr("pathlib.Path.home", lambda: tmp_path)
    monkeypatch.setattr(hub.atelier.settings, "harnesses", {})

    def usable():
        return {a["id"]: a["installed"] for a in client.get("/work/agents").json()
                if a["available"]}

    # npx could fetch dozens of others.
    agents = usable()
    assert next(iter(agents)) == "claude-code" and list(agents.values()).count(True) == 1
    assert len(agents) > 5
    found["codex"] = "/bin/codex"
    del found["claude"]
    assert next(iter(usable())) == "codex"
    # An agent can be there without its own command, such as with a desktop app.
    (tmp_path / ".claude").mkdir()
    assert list(usable())[:2] == ["claude-code", "codex"]


def test_what_an_agent_offers_is_there_before_it_runs(serve, project):
    script = dict(turns=[{"chunks": ["ok"]}], reload="resume",
                  models={"current": "m1", "available": [{"id": "m1", "name": "One"},
                                                         {"id": "m2", "name": "Two"}]},
                  efforts={"current": "low", "available": ["low", "high"]})
    client = serve(**script)
    chat = new_chat(client, project, "one")
    wait(client, chat)

    def current(server, id):
        return {o["id"]: o["current"] for o in chat_view(server, id)["detail"]["options"]}

    assert current(client, chat) == {"model": "m1", "reasoning_effort": "low"}
    client.patch(f"/work/chats/{chat}", json={"option": "model", "value": "m2"})
    hub = client.app.state.workspace
    hub.save()
    client.portal.call(hub.stop)

    again = serve(**script)
    hub = again.app.state.workspace
    # Nothing runs yet, and its model is the one that was picked in it.
    assert current(again, chat) == {"model": "m2", "reasoning_effort": "low"}
    assert hub.agents[chat]._session is None
    # A new flow does not take over what was picked in another one.
    fresh = hub._session({"id": "f", "space": str(project), "harness": "fake"}, None)
    assert {o["id"]: o["current"] for o in fresh.options}["model"] == "m1"
    assert [c["name"] for c in fresh.options[0]["choices"]] == ["One", "Two"]
    assert hub._session({"id": "w", "space": str(project), "harness": "workflow:x"},
                        None).options == []


def test_a_part_of_a_repository_names_all_of_it(serve, project):
    client = serve(turns=[])
    (project / "web/src").mkdir(parents=True)
    part = client.post("/work/spaces", json={"path": str(project / "web/src")}).json()["path"]
    found = client.get("/work/changes", params={"space": part}).json()
    assert found["repos"] == [] and found["inside"] == str(project.resolve())


def test_a_new_project_is_a_repository_ready_for_worktrees(serve, tmp_path, monkeypatch):
    for name in ("GIT_AUTHOR", "GIT_COMMITTER"):
        monkeypatch.setenv(f"{name}_NAME", "Ana")
        monkeypatch.setenv(f"{name}_EMAIL", "ana@example.com")
    client = serve()
    body = {"path": str(tmp_path), "name": " shop "}
    path = client.post("/work/spaces", json=body).json()["path"]
    assert Path(path) == (tmp_path / "shop").resolve()
    here = next(s for s in client.get("/work/spaces").json()["spaces"] if s["path"] == path)
    assert here["git"] and here["name"] == "shop"
    assert client.post("/work/worktrees", json={"space": path, "branch": "one"}).status_code == 200
    for name in ("shop", "a/b", "../out", ".git"):
        assert client.post("/work/spaces", json={**body, "name": name}).status_code == 422
    assert not (tmp_path.parent / "out").exists()


def test_a_flow_can_be_about_no_project(serve, tmp_path):
    client = serve(turns=[{"write": {"path": "note.txt", "text": "hi"}, "chunks": ["ok"]}])
    path = client.post("/work/spaces/none").json()["path"]
    assert client.post("/work/spaces/none").json()["path"] == path
    listed = client.get("/work/spaces").json()["spaces"]
    assert [s["git"] for s in listed if s["name"] == "No project"] == [False]
    wait(client, new_chat(client, path, "Write a note"), ("done",))
    assert (Path(path) / "note.txt").read_text() == "hi"
    assert client.request("DELETE", "/work/spaces", params={"path": path}).status_code == 204
    assert (Path(path) / "note.txt").exists()


def flow_in_a_worktree(client, project, task="Add a file"):
    tree = client.post("/work/worktrees", json={"space": str(project), "task": task}).json()
    id = new_chat(client, tree["path"], "Go")
    wait(client, id, ("done",))
    return id, Path(tree["path"]), tree["branch"]


def flow_of(client, id):
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        return next(s for s in socket.receive_json()["sessions"] if s["id"] == id)


def test_a_flow_outlives_its_worktree_and_gets_it_back(serve, project):
    client = serve(turns=[{"write": {"path": "new.txt", "text": "new"}, "chunks": ["ok"]}])
    id, path, branch = flow_in_a_worktree(client, project)
    git(path, "add", "-A")
    git(path, "commit", "-m", "New file")
    params = {"space": str(project), "path": str(path)}
    assert client.delete("/work/worktrees", params=params).status_code == 204
    assert not path.exists()
    gone = flow_of(client, id)
    assert gone["archived"] and gone["was"] == str(project)
    assert said(chat_view(client, id)) == ["ok"], "what was said can be read"

    assert client.post(f"/work/chats/{id}/folder").status_code == 204
    assert (path / "new.txt").read_text() == "new"
    assert out(path, "branch", "--show-current").strip() == branch
    assert flow_of(client, id)["was"] is None
    assert client.post(f"/work/chats/{id}/folder").status_code == 204, "it is there already"


def test_a_message_brings_back_a_worktree_whose_branch_is_gone(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}])
    id, path, branch = flow_in_a_worktree(client, project)
    client.delete("/work/worktrees", params={"space": str(project), "path": str(path)})
    assert branch not in out(project, "branch"), "nothing was done on it"
    assert client.post(f"/work/chats/{id}/messages", json={"text": "More"}).status_code == 204
    wait(client, id, ("done",))
    assert out(path, "branch", "--show-current").strip() == branch
    assert not flow_of(client, id)["archived"]


def test_the_archive_takes_the_clean_worktrees_when_asked(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}])
    id, kept, _ = flow_in_a_worktree(client, project, "Before the setting")
    client.patch(f"/work/chats/{id}", json={"archived": True})

    assert client.patch("/work/settings", json={"tidy_worktrees": True}).json()["tidy_worktrees"]
    _, dirty, _ = flow = flow_in_a_worktree(client, project, "Has changes")
    (dirty / "mine.txt").write_text("not committed")
    client.patch(f"/work/chats/{flow[0]}", json={"archived": True})
    id, shared, _ = flow_in_a_worktree(client, project, "Two flows here")
    new_chat(client, shared, "Me too")
    client.patch(f"/work/chats/{id}", json={"archived": True})
    id, clean, _ = flow_in_a_worktree(client, project, "All is committed")
    client.patch(f"/work/chats/{id}", json={"archived": True})
    for _ in range(100):
        if flow_of(client, id)["was"]:
            break
        time.sleep(0.05)
    assert not clean.exists() and flow_of(client, id)["was"] == str(project)
    assert kept.exists() and dirty.exists() and shared.exists()


def test_a_message_sent_again_is_taken_once(serve, project):
    client = serve(turns=[{"chunks": ["one"], "delay_before": 1}, {"chunks": ["two"]}])
    id = new_chat(client, project)
    path, first, second = f"/work/chats/{id}/messages", "a" * 32, "b" * 32
    for _ in range(2):
        assert client.post(path, json={"id": first, "text": "Go"}).status_code == 204
    for _ in range(2):  # The second one waits for the turn.
        assert client.post(path, json={"id": second, "text": "And then"}).status_code == 204
    wait(client, id, ("done",))
    assert client.post(path, json={"id": second, "text": "And then"}).status_code == 204
    assert [i["text"] for i in chat_view(client, id)["items"] if i["kind"] == "user"] == [
        "Go", "And then"]
    assert client.post(path, json={"id": "x", "text": "No"}).status_code == 422


def test_changing_an_agent_that_still_starts_does_not_wait_for_it(serve, project, monkeypatch):
    launch = AgentSession.launch

    async def slowly(self):
        if self.harness == "fake":
            await asyncio.sleep(20)
        return await launch(self)

    monkeypatch.setattr(AgentSession, "launch", slowly)
    client = serve(turns=[])
    id = new_chat(client, project)
    began = time.monotonic()
    assert client.patch(f"/work/chats/{id}", json={"harness": "other"}).status_code == 200
    say(client, id, "Hello")
    view = wait(client, id, ("done",))
    assert said(view) == ["from the other agent"]
    new = new_chat(client, project)
    assert client.delete(f"/work/chats/{new}").status_code == 204
    assert time.monotonic() - began < 10
