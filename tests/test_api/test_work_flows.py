"""Flows that start other flows, and agents that ask questions."""
import json
import os
import sys
import time

from flow_atelier.services.workspace import subflows
from flow_atelier.services.workspace.agents import checked_answer, form_fields
from tests.test_api.conftest import git
from tests.test_api.test_work import HOST, chat_view, kinds, new_chat, said, wait

SLOW = {"chunks": ["slow answer"], "delay_before": 2.5}


def session(client, id):
    return client.app.state.workspace.agents[id]


def ask(client, id, method, params=None, key=None):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": method,
                                     "params": params or {}},
                       headers={"Authorization": f"Bearer {key or session(client, id).key}"})


def use(client, id, name, /, fails=False, **given):
    """Use one of the flow tools, as the agent of a flow does."""
    result = ask(client, id, "tools/call", {"name": name, "arguments": given}).json()["result"]
    assert result["isError"] == fails, result
    return result["content"][0]["text"]


def children(client, id):
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        return [s for s in socket.receive_json()["sessions"] if s.get("parent") == id]


def test_only_an_agent_of_this_server_reaches_the_tools(serve, project):
    client = serve(turns=[])
    id = new_chat(client, project)
    assert ask(client, id, "tools/list", key="wrong").status_code == 401
    assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"}).status_code == 401
    hello = ask(client, id, "initialize", {"protocolVersion": "2025-06-18"}).json()["result"]
    assert hello["protocolVersion"] == "2025-06-18"
    names = {t["name"] for t in ask(client, id, "tools/list").json()["result"]["tools"]}
    assert {"start_flow", "wait_for_flows", "read_flow", "send_to_flow", "stop_flow"} <= names
    note = client.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                       headers={"Authorization": f"Bearer {session(client, id).key}"})
    assert note.status_code == 202
    assert ask(client, id, "resources/list").json()["error"]["code"] == -32601


def test_a_subflow_answers_the_agent_that_started_it(serve, project):
    client = serve(turns=[{"chunks": ["first"]}, {"chunks": ["thanks"]}])
    parent = new_chat(client, project, "Split this", level="edits")
    wait(client, parent)
    text = use(client, parent, "start_flow", task="Do a part", title="The part", agent="other")
    assert "Started subflow" in text
    child = children(client, parent)[0]
    assert (child["title"], child["harness"], child["level"]) == ("The part", "other", "edits")
    wait(client, child["id"])
    # The parent's agent gets a turn of its own to use the answer.
    deadline = time.monotonic() + 10
    while said(view := wait(client, parent)) != ["first", "thanks"]:
        assert time.monotonic() < deadline, view
    report = [i for i in view["items"] if i["kind"] == "user"][-1]
    assert report["flows"] == [{"id": child["id"], "title": "The part"}]
    assert "from the other agent" in report["text"]
    card = next(i for i in view["items"] if i["kind"] == "flow")
    assert (card["flow"], card["title"]) == (child["id"], "The part")


def test_an_agent_that_waits_gets_the_answer_once(serve, project):
    client = serve(turns=[{"chunks": ["first"]}])
    parent = new_chat(client, project, "Split this")
    before = wait(client, parent)
    use(client, parent, "start_flow", task="Do a part", agent="other")
    text = use(client, parent, "wait_for_flows")
    assert "is done" in text
    assert "<answer>\nfrom the other agent\n</answer>" in text
    time.sleep(0.3)
    after = wait(client, parent)
    assert kinds(after) == [*kinds(before), "flow"]  # No second report.
    assert use(client, parent, "wait_for_flows") == "None of your subflows works now."


def test_reports_wait_for_the_turn_and_go_away_when_read(serve, project):
    client = serve(turns=[SLOW, {"chunks": ["thanks"]}])
    parent = new_chat(client, project, "Split this")
    wait(client, parent, state=("working",))
    use(client, parent, "start_flow", task="One", agent="other")
    use(client, parent, "start_flow", task="Two", agent="other")
    for child in children(client, parent):
        wait(client, child["id"])
    # A subflow is idle a moment before its report gets here.
    deadline = time.monotonic() + 10
    while [len(m["flows"]) for m in chat_view(client, parent)["detail"]["queue"]] != [2]:
        assert time.monotonic() < deadline, chat_view(client, parent)["detail"]["queue"]
        time.sleep(0.05)
    one, two = (c["id"] for c in children(client, parent))
    assert "User: One" in use(client, parent, "read_flow", flow=one[:8])
    queue = chat_view(client, parent)["detail"]["queue"]
    assert [f["id"] for f in queue[0]["flows"]] == [two]
    deadline = time.monotonic() + 10
    while said(view := wait(client, parent)) != ["slow answer", "thanks"]:
        assert time.monotonic() < deadline, view


def test_a_subflow_can_work_in_its_own_copy(serve, project):
    client = serve(turns=[])
    parent = new_chat(client, project)
    git(project, "checkout", "-b", "feature")
    (project / "new.py").write_text("x\n")
    git(project, "add", "-A")
    git(project, "commit", "-m", "second")
    client.put("/work/actions", json={"space": str(project), "actions": [
        {"name": "Install", "command": "echo ready", "setup": True}]})
    text = use(client, parent, "start_flow", task="Do a part", title="Fix the login",
               agent="other", worktree=True)
    assert "on the branch atelier/fix-the-login" in text
    child = children(client, parent)[0]
    assert child["space"] != str(project)
    view = wait(client, child["id"])
    # It begins at the commit the parent is on, not at the main folder's branch.
    assert client.get("/work/files", params={"space": child["space"]}).json()["files"] == [
        ".gitignore", "app.py", "new.py"]
    assert "brief" not in view["items"][0]
    if sys.platform != "win32":  # It has no terminals yet.
        terminals = client.app.state.workspace.terminals.values()
        assert [(t.name, t.space) for t in terminals] == [("Install", child["space"])]
    assert child["space"] in use(client, parent, "wait_for_flows", flows=[child["id"]])


def test_a_workflow_needs_the_person_below_full_access(serve, project):
    folder = project / ".atelier/conduits/greet"
    folder.mkdir(parents=True)
    (folder / "conduit.yaml").write_text(
        "name: greet\ndescription: Greets\ninputs:\n  prompt: Who to greet\n"
        "tasks:\n- name: hi\n  description: Say hi\n  tool: tool:bash\n"
        "  task: echo hello {{inputs.prompt}}\n")
    (project / ".atelier/conduits/broken").mkdir()
    (project / ".atelier/conduits/broken/conduit.yaml").write_text("name: broken\n")
    client = serve(turns=[{"chunks": ["ok"]}] * 5)
    parent = new_chat(client, project, level="ask")
    listed = use(client, parent, "list_workflows")
    assert "- greet: Greets\n  - prompt (main): Who to greet" in listed
    assert "- broken: cannot run" in listed
    assert "no workflow called nope" in use(
        client, parent, "start_flow", fails=True, task="x", workflow="nope")
    text = use(client, parent, "start_flow", task="Ana", workflow="greet")
    assert "has to allow" in text
    child = children(client, parent)[0]["id"]
    held = wait(client, child, state=("blocked",))
    assert held["detail"]["held"] and held["items"] == []
    client.post(f"/work/chats/{child}/queue/resume")
    view = wait(client, child)
    assert view["items"][1]["results"][0]["text"] == "hello Ana"

    # Refused: the agent hears it.
    use(client, parent, "start_flow", task="Bo", workflow="greet")
    child = next(c["id"] for c in children(client, parent) if c["state"] == "blocked")
    waiting = chat_view(client, child)["detail"]["queue"][0]["id"]
    client.delete(f"/work/chats/{child}/queue/{waiting}")
    deadline = time.monotonic() + 10
    while not any("did not allow" in i.get("text", "") for i in wait(client, parent)["items"]):
        assert time.monotonic() < deadline

    # With full access nobody is asked; with plan only it cannot run at all.
    client.patch(f"/work/chats/{parent}", json={"level": "full"})
    assert "allow" not in use(client, parent, "start_flow", task="Cy", workflow="greet")
    client.patch(f"/work/chats/{parent}", json={"level": "plan"})
    use(client, parent, "start_flow", fails=True, task="Di", workflow="greet")


def test_subflows_have_limits(serve, project, monkeypatch):
    client = serve(turns=[SLOW])
    parent = new_chat(client, project)
    use(client, parent, "start_flow", task="One")
    child = children(client, parent)[0]["id"]
    use(client, child, "start_flow", task="Two", agent="other")
    grandchild = children(client, child)[0]["id"]
    assert "cannot start its own" in use(client, grandchild, "start_flow", fails=True, task="Three")
    monkeypatch.setattr(subflows, "RUNNING", 1)
    assert "Wait for one" in use(client, parent, "start_flow", fails=True, task="Four")
    monkeypatch.setattr(subflows, "RUNNING", 8)
    refused = use(client, parent, "start_flow", fails=True, task="Four", agent="nobody")
    assert "no agent called nobody" in refused and "fake, other" in refused
    # Another flow's subflows are not its business.
    stranger = new_chat(client, project)
    use(client, stranger, "read_flow", fails=True, flow=child)


def test_stopping_a_flow_stops_what_it_waits_for(serve, project):
    client = serve(turns=[{"chunks": ["late"], "delay_before": 20}])
    parent = new_chat(client, project, "Split this")
    wait(client, parent, state=("working",))
    use(client, parent, "start_flow", task="One")
    child = children(client, parent)[0]["id"]
    wait(client, child, state=("working",))
    client.post(f"/work/chats/{parent}/stop")
    assert wait(client, child)["items"][-1]["reason"] == "cancelled"
    view = wait(client, parent)
    assert (view["detail"]["state"], view["detail"]["queue"]) == ("idle", [])


def test_deleting_a_flow_deletes_its_subflows(serve, project):
    client = serve(turns=[])
    parent = new_chat(client, project)
    use(client, parent, "start_flow", task="One", agent="other")
    assert client.delete(f"/work/chats/{parent}").status_code == 204
    assert client.app.state.workspace.agents == {}


def test_a_report_survives_a_restart(serve, project):
    client = serve(turns=[{"chunks": ["late"], "delay_before": 20}])
    parent = new_chat(client, project, "hello")
    wait(client, parent, state=("working",))
    client.post(f"/work/chats/{parent}/stop")
    use(client, parent, "start_flow", task="One")
    wait(client, children(client, parent)[0]["id"], state=("working",))
    client.__exit__(None, None, None)
    again = serve(turns=[{"chunks": ["thanks"]}])
    view = chat_view(again, parent)
    assert view["detail"]["paused"] and "Subflow" in view["detail"]["queue"][0]["text"]
    again.post(f"/work/chats/{parent}/queue/resume")
    assert said(wait(again, parent))[-1] == "thanks"


# --- Questions ------------------------------------------------------------------------------


CLAUDE = {"type": "object", "properties": {
    "question_0": {"type": "string", "title": "Database", "description": "Which database?",
                   "oneOf": [{"const": "Postgres", "title": "Postgres", "description": "Safe"},
                             {"const": "SQLite", "title": "SQLite"}]},
    "question_0_custom": {"type": "string", "title": "Other", "description": "Type your own"},
    "question_1": {"type": "array", "title": "Extras",
                   "items": {"anyOf": [{"const": "Tests", "title": "Tests"},
                                       {"const": "Docs", "title": "Docs"}]}},
}}


def test_a_question_beside_a_flow_goes_to_a_copy_that_belongs_to_it(serve, project):
    client = serve(turns=[{"chunks": ["the answer"]}] * 2)
    flow = new_chat(client, project, "Do the work")
    wait(client, flow)
    side = client.post(f"/work/chats/{flow}/copy", json={"side": True}).json()
    assert (side["parent"], side["title"]) == (flow, "New flow")
    client.post(f"/work/chats/{side['id']}/messages", json={"text": "Why this way?"})
    view = wait(client, side["id"])
    assert said(view) == ["the answer", "the answer"]
    assert view["detail"]["title"] == "Why this way?"
    # The person asked, so the agent of the flow is told nothing.
    assert kinds(wait(client, flow)).count("user") == 1
    copy = client.post(f"/work/chats/{flow}/copy", json={}).json()
    assert (copy["parent"], copy["title"]) == (None, "Do the work (copy)")


def test_a_secret_answer_reaches_only_the_agent(serve, project):
    schema = {"type": "object", "properties": {"token": {
        "type": "string", "title": "Your token?", "_meta": {"codex": {"isSecret": True}}}}}
    client = serve(turns=[{"question": {"message": "Sign in", "requestedSchema": schema}}])
    chat = new_chat(client, project, "Build it")
    form = wait(client, chat, state=("blocked",))["items"][-1]
    client.post(f"/work/chats/{chat}/forms/{form['id']}", json={"answer": [["token", "s3cret"]]})
    view = wait(client, chat)
    assert "s3cret" in said(view)[0]
    asked = next(i for i in view["items"] if i["kind"] == "form")
    assert asked["answer"] == [["token", "(not kept)"]]


def test_an_agent_asks_questions_and_gets_the_answers(serve, project):
    client = serve(turns=[{"question": {"message": "Choose", "requestedSchema": CLAUDE}}] * 2)
    chat = new_chat(client, project, "Build it")
    form = wait(client, chat, state=("blocked",))["items"][-1]
    assert [(f["id"], f["type"], f["of"]) for f in form["fields"]] == [
        ("question_0", "choice", None), ("question_0_custom", "string", "question_0"),
        ("question_1", "choices", None)]
    url = f"/work/chats/{chat}/forms/{form['id']}"
    assert client.post(url, json={"answer": [["question_0", "Oracle"]]}).status_code == 422
    client.post(url, json={"answer": [["question_0", "SQLite"], ["question_1", ["Docs"]]]})
    view = wait(client, chat)
    assert said(view) == ['[answer:{"action": "accept", "content": '
                          '{"question_0": "SQLite", "question_1": ["Docs"]}}]']
    asked = next(i for i in view["items"] if i["kind"] == "form")
    assert asked["answer"] == [["question_0", "SQLite"], ["question_1", ["Docs"]]]
    assert client.post(url, json={"answer": []}).status_code == 422

    # Skipped: the agent goes on without an answer.
    client.post(f"/work/chats/{chat}/messages", json={"text": "Again"})
    form = wait(client, chat, state=("blocked",))["items"][-1]
    client.post(f"/work/chats/{chat}/forms/{form['id']}", json={"answer": []})
    assert said(wait(client, chat))[-1] == '[answer:{"action": "decline"}]'


def test_the_forms_of_both_agents_are_read(serve, project):
    codex = form_fields({"properties": {
        "db": {"type": "string", "title": "Which database?", "description": "Database",
               "oneOf": [{"const": "A"}], "_meta": {"codex": {"isOther": True}}},
        "db_note": {"type": "string", "title": "Additional answer or note",
                    "_meta": {"codex": {"questionId": "db", "role": "user_note"}}},
    }, "required": ["db"]})
    assert [(f["text"], f["label"], f["of"], f["required"]) for f in codex] == [
        ("Which database?", "Database", None, True),
        ("Additional answer or note", None, "db", False)]
    number = form_fields({"properties": {"n": {"type": "integer", "title": "How many"}}})
    assert checked_answer(number, {"n": "3", "other": "x"}) == {"n": 3}


def test_a_flow_is_pinned_and_comes_back_from_the_archive_when_written_to(serve, project):
    client = serve(turns=[{"chunks": ["one"]}, {"chunks": ["two"]}])
    chat = new_chat(client, project, "go")
    wait(client, chat)
    pinned = client.patch(f"/work/chats/{chat}", json={"pinned": True, "archived": True}).json()
    assert pinned["pinned"] and pinned["archived"]
    assert client.app.state.workspace.agents[chat].dump()["pinned"]
    assert client.post(f"/work/chats/{chat}/messages", json={"text": "again"}).status_code == 204
    assert not wait(client, chat)["detail"]["archived"]


def test_a_message_can_name_another_flow(serve, project, tmp_path):
    record = tmp_path / "prompts"
    record.mkdir()
    client = serve(turns=[{"chunks": ["the answer"]}], record_path=str(record))
    other = new_chat(client, project, "Look at the login")
    wait(client, other)
    space = {"space": str(project), "harness": "fake"}
    text = "Go on from @“Look at the login”"
    refused = client.post("/work/chats", json={**space, "message": {"text": text, "about": ["x"]}})
    assert refused.status_code == 404
    id = client.post("/work/chats", json={
        **space, "message": {"text": text, "about": [other]}}).json()["id"]
    view = wait(client, id)
    user = view["items"][0]
    assert user["about"] == [{"id": other, "title": "Look at the login"}]
    [prompt] = [blocks for path in record.glob("*.jsonl") for line in path.read_text().splitlines()
                if text in json.dumps(blocks := json.loads(line), ensure_ascii=False)]
    # This agent takes no tools, so it gets what was said there.
    assert "User: Look at the login" in prompt[1]["text"]
    assert "Assistant: the answer" in prompt[1]["text"]

    # One with the tools gets the last answer, and may read the rest of that flow alone.
    here = session(client, id)
    here.equipped = True
    told = here.others(here, other)
    assert f"id {other[:8]}" in told and "<answer>\nthe answer\n</answer>" in told
    assert "User: Look at the login" in use(client, id, "read_flow", flow=other[:8])
    use(client, other, "read_flow", fails=True, flow=id)
    use(client, id, "send_to_flow", fails=True, flow=other, message="Hi")
    client.delete(f"/work/chats/{other}")
    assert "deleted" in here.others(here, other)


def test_a_conversation_is_read_as_plain_text(serve, project):
    client = serve(turns=[{"chunks": ["It is ", "done."]}])
    chat = new_chat(client, project, "Add a discount")
    wait(client, chat)
    text = client.get(f"/work/chats/{chat}/text").json()["text"]
    assert text == "# Add a discount\n\nUser: Add a discount\n\nAssistant: It is done.\n"


def test_an_agent_shows_pictures_and_pages_in_the_conversation(serve, project):
    client = serve(turns=[{"chunks": ["ok"]}])
    id = new_chat(client, project, "Show me")
    wait(client, id)
    (project / "chart.png").write_bytes(b"\x89PNG chart")
    use(client, id, "show", path="chart.png", title="Sales")
    use(client, id, "show", html="<!doctype html><h1>Report</h1>", title="Report")
    assert "no file" in use(client, id, "show", fails=True, path="gone.png")
    assert "not a picture" in use(client, id, "show", fails=True, path="app.py")
    chart, page = (i for i in chat_view(client, id)["items"] if i["kind"] == "shown")
    # It stays when the file goes, and after the hour in which unused files are deleted.
    (project / "chart.png").unlink()
    [kept] = chart["attached"]
    assert (chart["text"], kept["name"]) == ("Sales", "chart.png")
    assert client.get(f"/work/kept/{kept['id']}/chart.png").content == b"\x89PNG chart"
    assert {kept["id"], page["attached"][0]["id"]} <= client.app.state.workspace.attached_ids()
    opened = client.post("/work/preview", json={"kept": page["attached"][0]["id"],
                                                "path": "page.html"}).json()
    shown = client.get(opened["address"])
    assert "<h1>Report</h1>" in shown.text and "sandbox" in shown.headers["content-security-policy"]


def test_a_secret_reaches_the_agent_as_a_file_only(serve, project, monkeypatch):
    monkeypatch.setattr(subflows, "WAIT_SECONDS", 0.2)
    client = serve(turns=[SLOW])
    id = new_chat(client, project, "Deploy it")
    wait(client, id, "working")
    asked = {"name": "API_KEY", "why": "To deploy. It is in the dashboard."}
    assert "letters" in use(client, id, "ask_for_secret", fails=True, name="../key", why="x")
    assert "not answered yet" in use(client, id, "ask_for_secret", **asked)
    [form] = (i for i in chat_view(client, id)["items"] if i["kind"] == "form")
    assert form["fields"][0]["secret"] and form["answer"] is None
    client.post(f"/work/chats/{id}/forms/{form['id']}", json={"answer": [["value", "s3cret"]]})
    said = use(client, id, "ask_for_secret", **asked)
    assert "s3cret" not in said
    file = next((client.app.state.workspace.folder / "secrets" / id).iterdir())
    assert str(file) in said and file.read_text() == "s3cret"
    if sys.platform != "win32":
        assert file.stat().st_mode & 0o77 == 0
    # Nor is it in what is saved or shown.
    wait(client, id)
    assert "s3cret" not in json.dumps(chat_view(client, id)["items"])
    os.utime(file, (0, 0))
    client.app.state.workspace.person.tidy()
    assert not file.exists()
    assert "while you work" in use(client, id, "ask_for_secret", fails=True, **asked)


def test_an_agent_comes_back_later(serve, project):
    client = serve(turns=[{"chunks": ["on it"]}, {"chunks": ["green now"]}])
    id = new_chat(client, project, "Watch the build")
    wait(client, id)
    assert "Planned for" in use(client, id, "write_later", message="Look again", minutes=5)
    assert "a week" in use(client, id, "write_later", fails=True, message="x", minutes=0.5)
    later = client.app.state.workspace.later
    [plan] = later.plans
    assert (plan["chat"], plan["by"], plan["every"]) == (id, "agent", None)
    plan["at"] = 0
    client.portal.call(later.due)
    assert said(wait(client, id)) == ["on it", "green now"]
    asked = [i for i in chat_view(client, id)["items"] if i["kind"] == "user"][-1]
    assert "a note to itself" in asked["text"] and "Look again" in asked["text"]
    for _ in range(3):
        use(client, id, "write_later", message="Look again", minutes=5)
    assert "already" in use(client, id, "write_later", fails=True, message="More", minutes=5)
