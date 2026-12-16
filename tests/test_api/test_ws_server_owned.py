"""Runs started over /ws/run-conduit belong to the server, not to the page."""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from flow_atelier.core.atelier import Atelier
from flow_atelier.core.settings import AtelierSettings
from flow_atelier.schemas.progress import FlowStatus
from flow_atelier.services.api.app import FastApiServer

FAKE_AGENT = Path(__file__).resolve().parents[1] / "fixtures" / "fake_acp_agent.py"

CONDUITS = {
    # Held open by a file, so a test decides when the run may finish; `beat`
    # grows for as long as the shell lives, whatever the platform's pids mean.
    "slow": "name: slow\ndescription: d\ntasks:\n"
    "  - name: wait\n    tool: tool:bash\n    description: d\n"
    "    task: until [ -e go ]; do echo x >> beat; sleep 0.05; done; echo done > result\n",
    "gate": "name: gate\ndescription: d\ntasks:\n"
    "  - name: ask\n    tool: tool:hitl\n    description: d\n    task: Ship it?\n"
    "    inputs: {approve: yes or no, why: a reason}\n"
    "  - name: write\n    tool: tool:bash\n    description: d\n    depends_on: [ask]\n"
    "    task: echo \"$INPUT_APPROVE\" > result\n",
    "outer": "name: outer\ndescription: d\ntasks:\n"
    "  - name: inner\n    tool: tool:conduit\n    description: d\n    task: chat\n",
    "chat": "name: chat\ndescription: d\ntasks:\n"
    "  - name: talk\n    tool: harness:fake\n    description: d\n"
    "    task: Pick a colour\n    interactive: true\n",
    "fails_once": "name: fails_once\ndescription: d\ntasks:\n"
    "  - name: wait\n    tool: tool:bash\n    description: d\n"
    "    task: if [ ! -e again ]; then touch again; exit 3; fi;"
    " until [ -e go ]; do sleep 0.05; done; echo done > result\n",
}


@pytest.fixture
def env(tmp_path, _isolate_global_atelier_dir):
    """Build an app over a project with the conduits above."""
    script = json.dumps({"turns": [
        {"chunks": ["Which colour? "], "stop": "end_turn"},
        {"chunks": ["Blue it is. [ATELIER_DONE]"], "stop": "end_turn"},
    ]})
    atelier = Atelier(settings=AtelierSettings(
        atelier_dir=tmp_path / ".atelier",
        global_atelier_dir=_isolate_global_atelier_dir,
        harnesses={"fake": [sys.executable, str(FAKE_AGENT), "--script", script]},
    ))
    for name, text in CONDUITS.items():
        folder = atelier.store.base_dir / "conduits" / name
        folder.mkdir(parents=True)
        (folder / "conduit.yaml").write_text(text)
    app = FastApiServer().create_app(atelier)
    with TestClient(app, base_url="http://127.0.0.1", headers={"host": "127.0.0.1"}) as client:
        yield atelier, client, tmp_path


def _until(ws, *kinds: str, limit: int = 80) -> list[dict]:
    """Read envelopes until one of ``kinds`` arrives."""
    seen = []
    for _ in range(limit):
        seen.append(ws.receive_json())
        if seen[-1]["type"] in kinds:
            return seen
    raise AssertionError(seen)


def _wait(check, what: str, seconds: float = 10):
    """Poll ``check`` until it returns something truthy."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if value := check():
            return value
        time.sleep(0.02)
    raise AssertionError(f"timed out waiting for {what}")


def _start(client, path: Path, name: str, **fields) -> str:
    """Start ``name`` on a socket, close that socket, and return the run's id."""
    with client.websocket_connect("/ws/run-conduit") as ws:
        ws.send_json({"type": "run", "conduit_name": name, "inputs": {},
                      "run_path": str(path), **fields})
        return _until(ws, "started", "flow_failed")[-1]["flow_id"]


def _attach(ws, origin: str = "dashboard") -> list[dict]:
    """Ask for the runs still going and return them."""
    ws.send_json({"type": "attach", "origin": origin})
    return _until(ws, "attached")[-1]["runs"]


def _shell_ended(path: Path) -> bool:
    """Whether the ``slow`` shell stopped writing."""
    size = (path / "beat").stat().st_size
    time.sleep(0.4)
    return (path / "beat").stat().st_size == size


def _status(atelier: Atelier, flow_id: str) -> FlowStatus:
    return atelier.store.read_progress(flow_id).status


def test_a_run_finishes_after_its_page_closes(env):
    atelier, client, path = env
    flow_id = _start(client, path, "slow")
    _wait((path / "beat").exists, "the shell to start")
    time.sleep(0.3)
    assert _status(atelier, flow_id) == FlowStatus.running
    (path / "go").touch()
    _wait(lambda: _status(atelier, flow_id) == FlowStatus.completed, "the run to finish")
    assert (path / "result").read_text().strip() == "done"
    with client.websocket_connect("/ws/run-conduit") as ws:
        assert _attach(ws) == [], "a finished run is history, not live"


def test_a_resumed_run_finishes_after_its_page_closes(env):
    atelier, client, path = env
    with client.websocket_connect("/ws/run-conduit") as ws:
        ws.send_json({"type": "run", "conduit_name": "fails_once", "inputs": {},
                      "run_path": str(path)})
        flow_id = _until(ws, "flow_failed")[-1]["flow_id"]
        ws.send_json({"type": "resume", "flow_id": flow_id})
        _until(ws, "started")
    time.sleep(0.3)
    with client.websocket_connect("/ws/run-conduit") as ws:
        [run] = _attach(ws)
        assert (run["flow_id"], run["conduit_name"]) == (flow_id, "fails_once")
        assert run["run_path"] == str(path), "a resumed run says where it runs"
    (path / "go").touch()
    _wait(lambda: _status(atelier, flow_id) == FlowStatus.completed, "the run to finish")


def test_a_waiting_form_survives_a_reload_and_takes_the_answer(env):
    atelier, client, path = env
    flow_id = _start(client, path, "gate")
    [request] = _wait(lambda: client.get("/mobile/inputs").json(), "the form")
    assert (request["flow_id"], request["kind"]) == (flow_id, "form")
    assert request["prompt"] == "Ship it?"
    [listed] = [f for f in client.get("/flows").json() if f["flow_id"] == flow_id]
    assert listed["status"] == "needs_input"

    with client.websocket_connect("/ws/run-conduit") as ws:
        [run] = _attach(ws)
        assert run["flow_id"] == flow_id
        assert run["conduit_name"] == "gate"
        assert run["run_path"] == str(path)
        assert run["started_at"]
        assert {"type": "step_status", "step": "ask", "status": "running"}.items() <= next(
            e for e in run["events"] if e["type"] == "step_status"
        ).items()
        [form] = [e for e in run["events"] if e["type"] == "hitl_request"]
        assert form["request_id"] == request["request_id"]
        assert [i["name"] for i in form["inputs"]] == ["approve", "why"]
        assert form["inputs"][0]["description"] == "Ship it?\n\nyes or no"

        answer = {"type": "hitl_answer", "flow_id": flow_id, "request_id": form["request_id"]}
        ws.send_json({**answer, "answers": {"approve": "yes"}})
        assert "why" in _until(ws, "error")[-1]["message"]
        assert client.get("/mobile/inputs").json() == [request], "still waiting"
        ws.send_json({**answer, "answers": {"approve": "yes", "why": "ready"}})
        seen = _until(ws, "flow_complete", "flow_failed")
    assert seen[-1]["type"] == "flow_complete"
    closed = [e for e in seen if e["type"] == "input_closed"]
    assert [e["request_id"] for e in closed] == [form["request_id"]]
    assert (path / "result").read_text().strip() == "yes"
    assert atelier.store.read_input(flow_id)["why"] == "ready"


def test_a_nested_agent_question_survives_a_reload(env):
    atelier, client, path = env
    flow_id = _start(client, path, "outer")
    [request] = _wait(lambda: client.get("/mobile/inputs").json(), "the question")
    assert (request["flow_id"], request["kind"]) == (flow_id, "question")
    with client.websocket_connect("/ws/run-conduit") as ws:
        [run] = _attach(ws)
        [child] = [e for e in run["events"] if e["type"] == "started"]
        assert (child["parent_flow_id"], child["parent_task"]) == (flow_id, "inner")
        assert any("Which colour?" in e["text"] for e in run["events"]
                   if e["type"] == "agent_message")
        [question] = [e for e in run["events"] if e["type"] == "agent_input_request"]
        assert question["flow_id"] == child["flow_id"]
        ws.send_json({"type": "agent_input_answer", "flow_id": question["flow_id"],
                      "request_id": question["request_id"], "answer": "blue"})
        seen = _until(ws, "flow_complete", "flow_failed")
        while seen[-1]["flow_id"] != flow_id:
            seen += _until(ws, "flow_complete", "flow_failed")
    assert seen[-1]["type"] == "flow_complete"
    assert _status(atelier, flow_id) == FlowStatus.completed


def test_a_question_can_be_answered_from_another_client_while_the_page_watches(env):
    _, client, path = env
    with client.websocket_connect("/ws/run-conduit") as ws:
        ws.send_json({"type": "run", "conduit_name": "gate", "inputs": {}, "run_path": str(path)})
        form = _until(ws, "hitl_request")[-1]
        url = f"/mobile/runs/{form['flow_id']}/inputs/{form['request_id']}"
        assert client.post(url, json={"answers": {"approve": "no", "why": "x"}}).status_code == 204
        seen = _until(ws, "flow_complete", "flow_failed")
    assert any(e["type"] == "input_closed" and e["request_id"] == form["request_id"] for e in seen)
    assert (path / "result").read_text().strip() == "no"


def test_cancel_after_a_reload_stops_the_run_and_its_shell(env):
    atelier, client, path = env
    flow_id = _start(client, path, "slow")
    _wait((path / "beat").exists, "the shell to start")
    with client.websocket_connect("/ws/run-conduit") as ws:
        _attach(ws)
        ws.send_json({"type": "cancel", "flow_id": flow_id})
        assert _until(ws, "flow_failed")[-1]["error"] == "cancelled"
    _wait(lambda: _shell_ended(path), "the shell to end")
    assert _status(atelier, flow_id) == FlowStatus.failed, "a cancelled run can be resumed"


def test_each_screen_gets_only_the_runs_it_started(env):
    _, client, path = env
    board = _start(client, path, "slow", origin="kanban")
    with client.websocket_connect("/ws/run-conduit") as ws:
        assert _attach(ws) == []
        assert [r["flow_id"] for r in _attach(ws, "kanban")] == [board]
        (path / "go").touch()
        _until(ws, "flow_complete")


def test_resuming_a_run_that_is_still_going_only_shows_it(env):
    atelier, client, path = env
    flow_id = _start(client, path, "slow")
    with client.websocket_connect("/ws/run-conduit") as ws:
        ws.send_json({"type": "resume", "flow_id": flow_id})
        assert [r["flow_id"] for r in _until(ws, "attached")[-1]["runs"]] == [flow_id]
        (path / "go").touch()
        assert _until(ws, "flow_complete", "flow_failed")[-1]["type"] == "flow_complete"
    assert _status(atelier, flow_id) == FlowStatus.completed


@pytest.mark.parametrize("launch", ["socket", "http"])
def test_server_shutdown_stops_the_run_and_saves_it_as_failed(
    tmp_path, _isolate_global_atelier_dir, launch,
):
    """Stopping the server leaves no process, and no run that still reads as running."""
    atelier = Atelier(base_dir=tmp_path / ".atelier")
    folder = atelier.store.base_dir / "conduits" / "slow"
    folder.mkdir(parents=True)
    (folder / "conduit.yaml").write_text(CONDUITS["slow"])
    app = FastApiServer().create_app(atelier)
    with TestClient(app, base_url="http://127.0.0.1", headers={"host": "127.0.0.1"}) as client:
        if launch == "socket":
            flow_id = _start(client, tmp_path, "slow")
        else:
            flow_id = client.post("/mobile/runs", json={
                "conduit_name": "slow", "run_path": str(tmp_path), "inputs": {},
                "confirmed_folder": str(tmp_path),
            }).json()["flow_id"]
        _wait((tmp_path / "beat").exists, "the shell to start")
    _wait(lambda: _shell_ended(tmp_path), "the shell to end")
    progress = atelier.store.read_progress(flow_id)
    assert progress.status == FlowStatus.failed
    assert progress.finished_at
