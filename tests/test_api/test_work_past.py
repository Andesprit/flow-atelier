"""Conversations that began outside Atelier."""
import json
import os
from pathlib import Path

from flow_atelier.services.workspace import past as elsewhere
from tests.test_api.test_work import chat_view, kinds, new_chat, said, wait

OLD = [
    {"id": "old-1", "title": "Fix the login", "updated_at": "2026-12-01T10:00:00Z"},
    {"id": "old-2", "title": "Write the docs", "updated_at": "2026-12-03T10:00:00.000Z"},
    {"id": "old-3", "title": "Somewhere else", "cwd": "/elsewhere"},
    {"id": "old-4"},
]
TALK = [{"user": "Fix the login"}, {"user": "a link to the file"}, "I read ", "the code. ", {"user": "And now?"}, "It works.",
        {"user": "[Request interrupted by user]"}]


def past(client, project, harness="fake"):
    return client.get("/work/past", params={"space": str(project), "harness": harness})


def take(client, project, id="old-1", **body):
    return client.post("/work/past", json={"space": str(project), "harness": "fake", "id": id,
                                           "title": "Fix the login", **body})


def test_an_old_conversation_goes_on_as_a_flow(serve, project, tmp_path):
    record = tmp_path / "record"
    record.mkdir()
    TALK[1]["user"] = f"[@app.py]({project.as_uri()}/app.py)"
    client = serve(reload="load", past=OLD, replay=TALK, turns=[{"chunks": ["and tested"]}],
                   record_path=str(record))
    listed = past(client, project).json()
    assert [(s["id"], s["title"]) for s in listed] == [
        ("old-2", "Write the docs"), ("old-1", "Fix the login"), ("old-4", "")]
    assert listed[0]["updated_at"] == 1796292000

    made = take(client, project, level="edits").json()
    assert (made["title"], made["level"], made["state"]) == ("Fix the login", "edits", "idle")
    view = chat_view(client, made["id"])
    assert kinds(view) == ["user", "assistant", "user", "assistant"]
    assert said(view) == ["I read the code. ", "It works."]
    assert view["items"][0]["text"] == "Fix the login @app.py"

    # It is one conversation now: the list leaves it out, and it is not opened twice.
    assert [s["id"] for s in past(client, project).json()] == ["old-2", "old-4"]
    assert "already" in take(client, project).json()["detail"]

    client.post(f"/work/chats/{made['id']}/messages", json={"text": "Test it"})
    view = wait(client, made["id"], state=("done",))
    assert said(view)[-1] == "and tested"
    # The agent knows the conversation, so it is not told it again.
    prompts = "".join(p.read_text() for p in record.glob("*.jsonl"))
    assert "Test it" in prompts and "<conversation>" not in prompts


def test_an_agent_that_cannot_list_has_nothing_to_show(serve, project):
    client = serve(reload="load")
    assert past(client, project).json() == []
    assert past(client, project, "nope").status_code == 422


def test_a_conversation_that_does_not_open_leaves_nothing(serve, project):
    client = serve(reload="load", past=OLD, reload_fails="session not found")
    refused = take(client, project)
    assert refused.status_code == 422 and "session not found" in refused.json()["detail"]
    client.__exit__(None, None, None)
    client = serve(reload="load", past=OLD, replay=[])
    assert "empty" in take(client, project).json()["detail"]
    assert client.app.state.workspace.agents == {}
    assert new_chat(client, project)


def test_the_projects_where_agents_worked_are_offered(serve, project, tmp_path, monkeypatch):
    monkeypatch.setattr(elsewhere, "PASSING", set())
    home = Path.home()
    folders = {name: tmp_path / name for name in ("shop", "notes", "tree", "gone")}
    for name in ("shop/.git", "shop/web", "notes/old", "tree"):
        (tmp_path / name).mkdir(parents=True)
    (folders["tree"] / ".git").write_text(f"gitdir: {tmp_path}/shop/.git/worktrees/tree\n")
    (home / "Library").mkdir()
    worked = [
        (".claude/projects/a/1.jsonl", tmp_path / "notes" / "old"),
        (".claude/projects/b/1.jsonl", folders["notes"]),
        (".claude/projects/c/1.jsonl", folders["tree"]),
        (".claude/projects/d/1.jsonl", home),
        (".claude/projects/e/1.jsonl", home / "Library"),
        (".codex/sessions/2026/12/01/1.jsonl", tmp_path / "shop" / "web"),
        (".codex/sessions/2026/12/02/1.jsonl", folders["gone"]),
        (".codex/sessions/2026/12/03/1.jsonl", project),
    ]
    for at, (name, folder) in enumerate(worked):
        file = home / name
        file.parent.mkdir(parents=True)
        file.write_text('{"type":"first"}\n' + json.dumps({"payload": {"cwd": str(folder)}}) + "\n")
        os.utime(file, (1000 + at, 1000 + at))
    (home / ".codex/sessions/2026/12/03/2.jsonl").write_text('{"cwd": "')
    assert serve().get("/work/spaces/past").json() == [str(folders["shop"]), str(folders["notes"])]
