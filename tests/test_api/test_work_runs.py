"""Workflows in the workspace: runs that answer a chat, and runs as sessions."""
import asyncio
import time

import pytest
import yaml

from flow_atelier.services.workspace.runs import RunThread, changes, main_input
from tests.test_api.conftest import agent
from tests.test_api.test_work import HOST, chat_view, kinds, new_chat, said, wait

HELLO = {
    "name": "hello",
    "description": "Say hello",
    "inputs": {"prompt": "What to say", "tone": {"description": "How", "default": "plain"}},
    "tasks": [
        {"name": "shout", "description": "Say it", "tool": "tool:bash",
         "task": "echo '{{inputs.prompt}} ({{inputs.tone}})' | tee said.txt"},
        {"name": "agent", "description": "Ask an agent", "tool": "harness:fake",
         "task": "Look at this: {{shout.output}}", "depends_on": ["shout"]},
    ],
}
GATE = {
    "name": "gate", "description": "Ask first",
    "tasks": [
        {"name": "approve", "description": "Your yes", "tool": "tool:hitl", "approval": True,
         "task": "Ship it?", "inputs": {"ok": "Yes or no"}},
        {"name": "ship", "description": "Ship", "tool": "tool:bash", "task": "echo shipped",
         "depends_on": ["approve"]},
    ],
}


@pytest.fixture
def workflow(project):
    """Save a workflow in the project."""
    def save(spec, **more):
        spec = {**spec, **more}
        folder = project / ".atelier/conduits" / spec["name"]
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "conduit.yaml").write_text(yaml.safe_dump(spec, sort_keys=False))
        return f"workflow:{spec['name']}"

    return save


def sh(name, script):
    """A workflow of one shell step."""
    return {"name": name, "description": name, "tasks": [
        {"name": "only", "description": "The step", "tool": "tool:bash", "task": script}]}


def post(client, path, **body):
    response = client.post(path, json=body)
    assert response.is_success, response.text
    return response.json() if response.content else None


def run_of(view):
    return next(item for item in reversed(view["items"]) if item["kind"] == "run")


def result_of(view):
    return [result["text"] for result in run_of(view)["results"]]


def listed(client, wanted, timeout=15):
    """Wait until the page's list satisfies ``wanted`` and return the sessions in it."""
    deadline = time.monotonic() + timeout
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        sessions = {}
        while True:
            message = socket.receive_json()
            if message["type"] == "sessions":
                sessions = {s["id"]: s for s in message["sessions"]}
            elif message["type"] == "session":
                sessions[message["session"]["id"]] = message["session"]
            elif message["type"] in ("gone", "unlisted"):
                sessions.pop(message["session"], None)
            if wanted(sessions):
                return sessions
            assert time.monotonic() < deadline, sessions


def outside(client, project, name, **inputs):
    """Run a workflow the way another program does: nobody asked for it in a chat."""
    return post(client, "/mobile/runs", run_path=str(project), conduit_name=name, inputs=inputs,
                confirmed_folder=str(project), interactive=True)["flow_id"]


# --- A workflow answers a chat ---------------------------------------------------


def test_a_message_runs_the_workflow(serve, project, workflow):
    client = serve(turns=[{"chunks": ["Looks ", "fine"]}])
    chat = new_chat(client, project, "Good morning", harness=workflow(HELLO))
    view = wait(client, chat)

    assert kinds(view) == ["user", "run", "turn_end"]
    user, run, end = view["items"]
    assert (user["text"], user["to"]) == ("Good morning", "workflow:hello")
    assert (run["name"], run["status"]) == ("hello", "completed")
    assert run["results"] == [{"task": "agent", "text": "Looks fine", "code": False}]
    assert end["reason"] == "end_turn" and [f["path"] for f in end["files"]] == ["said.txt"]
    assert view["detail"]["title"] == "hello: Good morning"

    thread = chat_view(client, f"run:{run['flow']}")
    assert kinds(thread) == ["step", "tool", "step", "assistant", "run_end"]
    shout, printed, asked, answer, over = thread["items"]
    assert (shout["name"], shout["tool"], shout["state"]) == ("shout", "tool:bash", "completed")
    assert printed["text"] == "Good morning (plain)" and printed["step"] == shout["id"]
    assert asked["prompt"] == "Look at this: Good morning (plain)"
    assert (answer["text"], answer["step"]) == ("Looks fine", asked["id"])
    assert over["results"] == run["results"]
    assert thread["detail"]["inputs"] == {"prompt": "Good morning", "tone": "plain"}


def test_a_chat_fills_in_the_other_inputs(serve, project, workflow):
    client = serve(turns=[{"chunks": ["ok"]}])
    chat = new_chat(client, project, harness=workflow(HELLO))
    post(client, f"/work/chats/{chat}/messages", text="Hi", inputs={"tone": "loud"})
    view = wait(client, chat)

    assert view["items"][0]["inputs"] == {"tone": "loud"}
    assert (project / "said.txt").read_text() == "Hi (loud)\n"


def test_a_missing_input_is_named_and_nothing_runs(serve, project, workflow):
    client = serve()
    chat = new_chat(client, project, harness=workflow(HELLO))
    post(client, f"/work/chats/{chat}/messages", text="")
    view = wait(client, chat)

    assert kinds(view) == ["user", "notice", "turn_end"]
    assert view["items"][1]["text"] == "hello still needs: prompt"
    assert view["detail"]["state"] == "failed"


def test_a_workflow_without_inputs_refuses_a_message(serve, project, workflow):
    client = serve()
    chat = new_chat(client, project, "Hello?", harness=workflow(sh("quiet", "true")))
    assert "takes no message" in wait(client, chat)["items"][1]["text"]


def test_an_unknown_workflow_says_so(serve, project):
    client = serve()
    chat = new_chat(client, project, "Hello?", harness="workflow:nope")
    assert "no workflow called nope" in wait(client, chat)["items"][1]["text"]


def test_a_workflow_that_changed_since_it_was_reviewed_does_not_run(serve, project, workflow):
    client = serve()
    harness = workflow(sh("quiet", "touch first"))
    review = client.get("/work/workflows/quiet", params={"space": str(project)}).json()
    assert review["effects"] and review["file"].endswith("conduit.yaml")
    workflow(sh("quiet", "touch second"))
    chat = new_chat(client, project, harness=harness)
    post(client, f"/work/chats/{chat}/messages", text="", digest=review["digest"])
    view = wait(client, chat)

    assert view["detail"]["state"] == "failed" and "run" not in kinds(view)
    assert not (project / "second").exists()


def test_a_running_workflow_can_be_stopped(serve, project, workflow):
    client = serve()
    chat = new_chat(client, project, harness=workflow(sh("slow", "sleep 60")))
    post(client, f"/work/chats/{chat}/messages", text="")
    deadline = time.monotonic() + 15
    while "run" not in kinds(view := chat_view(client, chat)):
        assert time.monotonic() < deadline
        time.sleep(0.05)
    assert view["detail"]["state"] == "working"
    post(client, f"/work/chats/{chat}/messages", text="", inputs={})
    post(client, f"/work/chats/{chat}/stop")
    view = wait(client, chat)

    assert run_of(view)["status"] == "stopped"
    assert view["items"][-1]["reason"] == "cancelled"
    # What waited is held back, as after any stop.
    assert view["detail"]["paused"] and len(view["detail"]["queue"]) == 1


def test_a_workflow_that_atelier_cut_off_says_so(serve, project, workflow):
    client = serve()
    chat = new_chat(client, project, harness=workflow(sh("slow", "sleep 60")))
    post(client, f"/work/chats/{chat}/messages", text="")
    deadline = time.monotonic() + 15
    while "run" not in kinds(chat_view(client, chat)):
        assert time.monotonic() < deadline
        time.sleep(0.05)
    for part in ("server_runs", "workspace"):  # As a server that closes does it.
        client.portal.call(getattr(client.app.state, part).stop)

    again = serve()
    flow = next(f for f in again.get("/work/flows").json() if f["id"] == chat)
    assert (flow["state"], flow["line"]) == ("failed", "It was cut off before it ended.")
    post(again, f"/work/chats/{chat}/continue")
    assert chat_view(again, chat)["detail"]["state"] == "working"


def test_a_workflow_stopped_twice_is_not_left_running(serve, project, workflow, monkeypatch):
    client = serve()
    chat = new_chat(client, project, harness=workflow(sh("slow", "sleep 60")))
    post(client, f"/work/chats/{chat}/messages", text="")
    deadline = time.monotonic() + 15
    while "run" not in kinds(chat_view(client, chat)):
        assert time.monotonic() < deadline
        time.sleep(0.05)
    session = client.app.state.workspace.chat(chat)
    runs = session.workflows.runs
    stop_run = runs.stop_run

    async def slowly(flow):  # The person presses Stop again before it has gone away.
        await asyncio.sleep(0.3)
        return await stop_run(flow)

    monkeypatch.setattr(runs, "stop_run", slowly)

    async def twice():
        first = asyncio.create_task(session.stop())
        await asyncio.sleep(0.1)
        await session.stop()
        await first

    client.portal.call(twice)
    run = run_of(wait(client, chat))
    assert run["status"] == "stopped"
    # The record on disk says the same.
    assert chat_view(client, f"run:{run['flow']}")["items"][-1]["status"] == "stopped"


def test_messages_wait_their_turn(serve, project, workflow):
    client = serve()
    recipe = {**sh("log", "sleep 0.3; echo {{inputs.text}} >> log.txt; cat log.txt"),
              "inputs": {"text": "A line"}}
    chat = new_chat(client, project, "one", harness=workflow(recipe))
    post(client, f"/work/chats/{chat}/messages", text="two")
    view = wait(client, chat)

    assert kinds(view) == ["user", "run", "turn_end"] * 2
    assert result_of(view) == ["one\ntwo"]
    assert view["detail"]["line"] == "one"


def test_an_approval_blocks_the_chat_until_it_is_answered(serve, project, workflow):
    client = serve()
    chat = new_chat(client, project, harness=workflow(GATE))
    post(client, f"/work/chats/{chat}/messages", text="")
    view = wait(client, chat, state=("blocked",))
    flow = run_of(view)["flow"]
    assert next(s for s in client.get("/work/flows").json() if s["id"] == chat)["line"] == "Ship it?"
    thread = chat_view(client, f"run:{flow}")
    assert thread["detail"]["state"] == "blocked"
    asked = next(i for i in thread["items"] if i["kind"] == "request")
    assert asked["request"]["prompt"] == "Ship it?" and asked["request"]["approval"]
    assert asked["step"] == f"{flow}/approve/1"
    post(client, f"/mobile/runs/{flow}/inputs/{asked['id']}", answers={"ok": "yes"})
    view = wait(client, chat)

    assert (run_of(view)["status"], result_of(view)) == ("completed", ["shipped"])
    thread = chat_view(client, f"run:{flow}")
    gate = next(i for i in thread["items"] if i["kind"] == "gate")
    assert (gate["prompt"], gate["answer"], gate["allowed"]) == ("Ship it?", "yes", True)


def test_a_no_at_an_approval_is_not_a_failure(serve, project, workflow):
    client = serve()
    chat = new_chat(client, project, harness=workflow(GATE))
    post(client, f"/work/chats/{chat}/messages", text="")
    flow = run_of(wait(client, chat, state=("blocked",)))["flow"]
    asked = next(i for i in chat_view(client, f"run:{flow}")["items"] if i["kind"] == "request")
    post(client, f"/mobile/runs/{flow}/inputs/{asked['id']}", answers={"ok": "no"})
    view = wait(client, chat, state=("idle",))
    assert (run_of(view)["status"], run_of(view)["text"]) == (
        "stopped", "The answer at “approve” was no.")
    thread = chat_view(client, f"run:{flow}")
    assert thread["detail"]["status"] == "stopped"
    assert [i["state"] for i in thread["items"] if i["kind"] == "step"] == [
        "stopped", "cancelled"]


def test_a_failed_run_continues_where_it_stopped(serve, project, workflow):
    client = serve()
    recipe = {"name": "two", "description": "Two steps", "tasks": [
        {"name": "first", "description": "a", "tool": "tool:bash", "task": "echo x >> first.txt"},
        {"name": "second", "description": "b", "tool": "tool:bash",
         "task": "echo why >&2; test -f ready && echo done", "depends_on": ["first"]}]}
    chat = new_chat(client, project, harness=workflow(recipe))
    post(client, f"/work/chats/{chat}/messages", text="")
    view = wait(client, chat)
    failed = run_of(view)
    assert failed["status"] == "failed" and view["detail"]["state"] == "failed"
    assert failed["text"].startswith("step second:\nwhy")
    (project / "ready").touch()
    # An agent may have fixed it in between.
    client.patch(f"/work/chats/{chat}", json={"harness": "fake"})
    post(client, f"/work/chats/{chat}/continue")
    view = wait(client, chat)

    assert (run_of(view)["flow"], run_of(view)["status"]) == (failed["flow"], "completed")
    assert result_of(view) == ["done"]
    assert view["items"][1]["continued"] is True
    assert (project / "first.txt").read_text() == "x\n"


def test_nothing_to_continue_is_refused(serve, project, workflow):
    client = serve()
    chat = new_chat(client, project, harness=workflow(GATE))
    assert client.post(f"/work/chats/{chat}/continue").status_code == 422


def test_an_agent_is_told_about_a_run_in_the_middle(serve, project, workflow, tmp_path):
    log = tmp_path / "log"
    log.mkdir()
    client = serve(turns=[{"chunks": ["blue"]}], resumed_turns=[{"chunks": ["I see"]}],
                   reload="resume")
    client.app.state.atelier.executors["harness:fake"].launch_cmd = agent(
        tmp_path, record_path=str(log), reload="resume", turns=[{"chunks": ["blue"]}],
        resumed_turns=[{"chunks": ["I see"]}])
    chat = new_chat(client, project, "What colour?")
    wait(client, chat)
    workflow({**sh("paint", "echo painted {{inputs.text}}"), "inputs": {"text": "What"}})
    client.patch(f"/work/chats/{chat}", json={"harness": "workflow:paint"})
    post(client, f"/work/chats/{chat}/messages", text="the wall")
    assert result_of(wait(client, chat)) == ["painted the wall"]
    client.patch(f"/work/chats/{chat}", json={"harness": "fake"})
    post(client, f"/work/chats/{chat}/messages", text="What happened?")
    view = wait(client, chat)

    assert said(view) == ["blue", "I see"]
    assert [i["to"] for i in view["items"] if i["kind"] == "user"] == [
        "fake", "workflow:paint", "fake"]
    latest = max(log.glob("*.jsonl"), key=lambda path: path.stat().st_mtime)
    last = latest.read_text().splitlines()[-1]
    assert "since your last turn" in last and "painted the wall" in last
    # Its own session still knows this.
    assert "What colour?" not in last


# --- Runs as sessions ------------------------------------------------------------


def test_a_run_from_elsewhere_is_a_session(serve, project, workflow):
    client = serve()
    workflow(sh("quiet", "echo hi"))
    listed(client, lambda sessions: True)  # The list counts news from here.
    flow = outside(client, project, "quiet")
    id = f"run:{flow}"
    view = listed(client, lambda s: s.get(id, {}).get("state") == "done")[id]
    assert (view["kind"], view["title"], view["space"]) == ("run", "quiet", str(project))

    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        socket.send_json({"type": "seen", "session": id})
    listed(client, lambda s: s.get(id, {}).get("state") == "idle")
    assert client.patch(f"/work/runs/{flow}", json={"title": "Greeting"}).status_code == 204
    listed(client, lambda s: s.get(id, {}).get("title") == "Greeting")
    assert client.patch(f"/work/runs/{flow}", json={"archived": True}).status_code == 204
    listed(client, lambda s: s.get(id, {}).get("archived"))
    assert client.delete(f"/work/runs/{flow}").status_code == 204
    listed(client, lambda s: id not in s)


def test_a_failed_and_a_waiting_run_ask_for_attention(serve, project, workflow):
    client = serve()
    workflow(sh("broken", "exit 3"))
    workflow(GATE)
    listed(client, lambda sessions: True)
    broken = outside(client, project, "broken")
    listed(client, lambda s: s.get(f"run:{broken}", {}).get("state") == "failed")
    gate = outside(client, project, "gate")
    listed(client, lambda s: s.get(f"run:{gate}", {}).get("state") == "blocked")
    assert client.delete(f"/work/runs/{gate}").status_code == 422
    asked = next(i for i in chat_view(client, f"run:{gate}")["items"] if i["kind"] == "request")
    post(client, f"/mobile/runs/{gate}/inputs/{asked['id']}", answers={"ok": "no"})
    listed(client, lambda s: s.get(f"run:{gate}", {}).get("status") == "stopped"
           and (s[f"run:{gate}"]["state"], s[f"run:{gate}"]["ended"]) == ("idle", "cancelled"))


def test_a_run_of_a_chat_is_not_listed_twice(serve, project, workflow):
    client = serve()
    chat = new_chat(client, project, harness=workflow(sh("quiet", "echo hi")))
    post(client, f"/work/chats/{chat}/messages", text="")
    flow = run_of(wait(client, chat))["flow"]
    workflow(sh("other", "echo hi"))
    other = outside(client, project, "other")
    sessions = listed(client, lambda s: f"run:{other}" in s)
    assert f"run:{flow}" not in sessions
    assert client.delete(f"/work/chats/{chat}").status_code == 204
    again = outside(client, project, "other")
    assert f"run:{flow}" not in listed(client, lambda s: f"run:{again}" in s)


def test_a_chat_begins_with_a_run_from_elsewhere(serve, project, workflow, tmp_path):
    log = tmp_path / "log"
    log.mkdir()
    client = serve()
    client.app.state.atelier.executors["harness:fake"].launch_cmd = agent(
        tmp_path, record_path=str(log), turns=[{"chunks": ["The third step"]}])
    workflow(sh("broken", "echo it broke >&2; exit 3"))
    flow = outside(client, project, "broken")
    listed(client, lambda s: s.get(f"run:{flow}", {}).get("status") == "failed")
    chat = post(client, f"/work/runs/{flow}/chat", space=str(project), harness="fake")["id"]
    assert kinds(chat_view(client, chat)) == ["user", "run"]
    post(client, f"/work/chats/{chat}/messages", text="Why?")
    view = wait(client, chat)

    assert said(view) == ["The third step"]
    told = "".join(path.read_text() for path in log.glob("*"))
    assert "it broke" in told and flow in told
    assert f"run:{flow}" not in listed(client, lambda s: chat in s and not any(
        id.startswith("run:") for id in s))


def test_a_run_that_goes_on_in_a_flow_can_still_be_read(serve, project, workflow):
    client = serve()
    workflow(sh("quiet", "echo hi"))
    flow = outside(client, project, "quiet")
    listed(client, lambda s: s.get(f"run:{flow}", {}).get("status") == "completed")
    heard = []
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        socket.send_json({"type": "watch", "session": f"run:{flow}"})
        post(client, f"/work/runs/{flow}/chat", space=str(project), harness="fake")
        while not {"unlisted", "items"} <= set(heard):
            message = socket.receive_json()
            if message.get("session") == f"run:{flow}":
                heard.append(message["type"])
    assert "gone" not in heard


def test_a_run_that_still_works_cannot_begin_a_chat(serve, project, workflow):
    client = serve()
    workflow(GATE)
    flow = outside(client, project, "gate")
    response = client.post(f"/work/runs/{flow}/chat",
                           json={"space": str(project), "harness": "fake"})
    assert response.status_code == 422 and "Wait" in response.json()["detail"]
    assert not [s for s in listed(client, lambda s: f"run:{flow}" in s) if "run:" not in s]


def test_a_page_follows_a_run_piece_by_piece(serve, project, workflow):
    client = serve(turns=[{"chunks": ["word " * 60, "more " * 60, "last"], "delay_before": 0.2}])
    workflow(HELLO)
    flow = outside(client, project, "hello", prompt="Hi")
    items, states = {}, []
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        socket.send_json({"type": "watch", "session": f"run:{flow}"})
        while not any(i["kind"] == "run_end" for i in items.values()):
            message = socket.receive_json()
            if message.get("session") != f"run:{flow}":
                continue
            if message["type"] == "items":
                items = {i["id"]: i for i in message["items"]}
            elif message["type"] == "item":
                items[message["item"]["id"]] = message["item"]
            elif message["type"] == "append":
                items[message["item"]]["text"] += message["text"]
            elif message["type"] == "detail":
                states.append(message["detail"]["state"])
    # What the page built up is what it would read afresh, in the same order within each step.
    fresh = chat_view(client, f"run:{flow}")["items"]
    of_step = lambda item: item.get("step") or ""  # noqa: E731
    assert sorted(items.values(), key=of_step) == sorted(fresh, key=of_step)
    assert next(i for i in items.values() if i["kind"] == "assistant")["text"].endswith("last")


def test_a_sub_run_reads_inside_its_step(serve, project, workflow):
    client = serve()
    workflow(sh("inner", "echo from inside"))
    workflow({"name": "outer", "description": "Outer", "tasks": [
        {"name": "call", "description": "Run inner", "tool": "tool:conduit", "task": "inner"}]})
    flow = outside(client, project, "outer")
    listed(client, lambda s: s.get(f"run:{flow}", {}).get("status") == "completed")
    thread = chat_view(client, f"run:{flow}")

    call, only, ran, end = thread["items"]
    assert (call["name"], only["name"], only["step"]) == ("call", "only", call["id"])
    assert (ran["text"], ran["step"]) == ("from inside", only["id"])
    assert end["results"][0]["text"] == "from inside"
    # Only the run itself is a session.
    assert len([s for s in listed(client, lambda s: True) if s.startswith("run:")]) == 1


def test_a_missing_run_is_gone(serve):
    client = serve()
    with client.websocket_connect("/ws/work", headers=HOST) as socket:
        socket.send_json({"type": "watch", "session": "run:nope"})
        while (message := socket.receive_json())["type"] != "gone":
            pass
        assert message["session"] == "run:nope"


def test_the_folder_lists_its_workflows(serve, project, workflow):
    client = serve()
    workflow(HELLO)
    workflow(GATE)
    broken = project / ".atelier/conduits/bad"
    broken.mkdir()
    (broken / "conduit.yaml").write_text("name: bad\ntasks: 3\n")
    found = {w["name"]: w for w in
             client.get("/work/workflows", params={"space": str(project)}).json()}

    assert found["hello"]["main"] == "prompt" and found["gate"]["main"] is None
    assert found["hello"]["inputs"][1] == {"name": "tone", "about": "How", "default": "plain"}
    assert [s["name"] for s in found["gate"]["steps"]] == ["approve", "ship"]
    assert found["bad"]["error"]
    assert client.get("/work/workflows/bad", params={"space": str(project)}).status_code == 422


# --- Reading ----------------------------------------------------------------------


def test_the_message_goes_to_the_input_it_fits():
    from flow_atelier.schemas.conduit import Conduit

    def main(**inputs):
        return main_input(Conduit(name="x", description="x", inputs=inputs, tasks=[
            {"name": "a", "description": "a", "tool": "tool:bash", "task": "true"}]))

    assert main(count={"default": "3"}, goal={"default": "x"}) == "goal"
    assert main(count={"default": "3"}, repo="Which repository") == "repo"
    assert main(count={"default": "3"}) is None


def test_changes_send_only_what_is_new():
    step = {"id": "s", "kind": "step", "state": "running"}
    text = {"id": "t", "kind": "assistant", "text": "Hel", "step": "s"}
    assert changes([step, text], [step, {**text, "text": "Hello"}]) == [
        {"type": "append", "item": "t", "text": "lo"}]
    assert changes([step], [{**step, "state": "completed"}, text]) == [
        {"type": "item", "item": {**step, "state": "completed"}}, {"type": "item", "item": text}]
    # A step that went before another one makes the page draw all of it again.
    first = {"id": "r", "kind": "step", "state": "running"}
    assert changes([step], [first, step]) is None
    assert changes([step, text], [step]) is None


def test_an_older_run_without_saved_messages_still_shows_its_answer(
    serve, project, workflow, tmp_path,
):
    client = serve(turns=[{"chunks": ["The answer"]}])
    workflow(HELLO)
    flow = outside(client, project, "hello", prompt="Hi")
    listed(client, lambda s: s.get(f"run:{flow}", {}).get("status") == "completed")
    atelier = client.app.state.atelier
    steps = next(tmp_path.rglob(f"{flow}/steps.jsonl"))
    steps.write_text("".join(line for line in steps.read_text().splitlines(True)
                             if '"message"' not in line))
    items = asyncio.run(asyncio.to_thread(RunThread(atelier, flow).items))
    assert [i["text"] for i in items if i["kind"] == "assistant"] == ["The answer"]
