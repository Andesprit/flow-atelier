import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from flow_atelier.core.atelier import Atelier
from flow_atelier.services.api.app import FastApiServer


def test_mobile_launch_uses_selected_project_and_returns_a_readable_run(tmp_path: Path):
    server = Atelier(base_dir=tmp_path / "server" / ".atelier")
    project = tmp_path / "work"
    recipe = project / ".atelier/conduits/probe/conduit.yaml"
    recipe.parent.mkdir(parents=True)
    recipe.write_text(
        "name: probe\ndescription: test\ninputs: {value: text}\ntasks:\n"
        "  - name: write\n    tool: tool:bash\n    description: write\n"
        "    task: echo {{inputs.value}} > result\n"
    )
    with TestClient(FastApiServer().create_app(server), base_url="http://localhost") as client:
        assert client.get("/mobile/projects").json() == []
        assert client.get("/mobile/conduits", params={"project": str(project)}).json()[0]["name"] == "probe"
        body = {"conduit_name": "probe", "run_path": str(project), "inputs": {}}
        assert client.post("/mobile/runs", json={**body, "confirmed_folder": str(project)}).status_code == 422
        body["inputs"] = {"value": "phone"}
        body["launch_id"] = str(uuid4())
        assert client.post("/mobile/runs", json=body).status_code == 422
        body["confirmed_folder"] = str(project)
        with ThreadPoolExecutor(2) as pool:
            first, response = pool.map(lambda _: client.post("/mobile/runs", json=body), range(2))
        assert first.json() == response.json()
        assert response.status_code == 202, response.text
        flow_id = response.json()["flow_id"]
        for _ in range(150):
            if server.store.read_progress(flow_id).finished_at:
                break
            time.sleep(0.02)
        assert (project / "result").read_text().strip() == "phone"
        assert client.get(f"/flows/{flow_id}").status_code == 200
        assert list(server.store.flow_projects()) == [flow_id]
        assert client.get("/mobile/projects").json() == [str(project)]
        assert client.post("/mobile/runs", json={**body, "inputs": {"value": "new"}}).status_code == 409



def _wait(check, what: str):
    for _ in range(250):
        if value := check():
            return value
        time.sleep(0.02)
    raise AssertionError(f"timed out waiting for {what}")


def test_interactive_launch_waits_for_a_form_and_continues_with_the_answers(tmp_path: Path):
    server = Atelier(base_dir=tmp_path / "server" / ".atelier")
    project = tmp_path / "work"
    for name, yaml in {
        "gate": "name: gate\ndescription: test\ntasks:\n"
        "  - name: ask\n    tool: tool:hitl\n    description: ask\n"
        "    task: Approve the release?\n    inputs: {approve: yes or no}\n"
        "  - name: write\n    tool: tool:bash\n    description: write\n    depends_on: [ask]\n"
        "    task: echo {{inputs.approve}} > result\n",
        "outer": "name: outer\ndescription: test\ntasks:\n"
        "  - name: inner\n    tool: tool:conduit\n    description: nested\n    task: gate\n",
    }.items():
        recipe = project / f".atelier/conduits/{name}/conduit.yaml"
        recipe.parent.mkdir(parents=True)
        recipe.write_text(yaml)
    with TestClient(FastApiServer().create_app(server), base_url="http://localhost") as client:
        body = {"conduit_name": "gate", "run_path": str(project), "inputs": {},
                "confirmed_folder": str(project)}
        refused = client.post("/mobile/runs", json=body)
        assert refused.status_code == 422, "a client that cannot answer still gets a clear refusal"
        assert "human-input" in refused.json()["detail"]

        response = client.post("/mobile/runs", json={**body, "interactive": True})
        assert response.status_code == 202, response.text
        flow_id = response.json()["flow_id"]
        [request] = _wait(lambda: client.get("/mobile/inputs").json(), "the form")
        assert request["flow_id"] == flow_id
        assert request["sub_flow_id"] is None
        assert request["task"] == "ask"
        assert request["kind"] == "form"
        assert request["prompt"] == "Approve the release?"
        assert request["fields"] == [{"name": "approve", "description": "yes or no"}]
        assert client.get("/mobile/inputs", params={"flow_id": "other"}).json() == []
        [listed] = [f for f in client.get("/flows").json() if f["flow_id"] == flow_id]
        assert listed["status"] == "needs_input"

        url = f"/mobile/runs/{flow_id}/inputs/{request['request_id']}"
        assert client.post(f"/mobile/runs/other/inputs/{request['request_id']}",
                           json={"answers": {"approve": "yes"}}).status_code == 404
        missing = client.post(url, json={"answers": {}})
        assert missing.status_code == 422
        assert "approve" in missing.json()["detail"]
        assert client.post(url, json={"answers": {"approve": "yes"}}).status_code == 204
        assert client.post(url, json={"answers": {"approve": "no"}}).status_code == 404

        _wait(lambda: server.store.read_progress(flow_id).finished_at, "the run to end")
        assert server.store.read_progress(flow_id).status.value == "completed"
        assert (project / "result").read_text().strip() == "yes"
        assert server.store.read_input(flow_id)["approve"] == "yes"
        assert client.get("/mobile/inputs").json() == []

        nested = client.post("/mobile/runs", json={**body, "conduit_name": "outer", "interactive": True})
        outer_id = nested.json()["flow_id"]
        [request] = _wait(lambda: client.get("/mobile/inputs").json(), "the nested form")
        assert request["flow_id"] == outer_id, "requests use the run GET /flows lists"
        assert request["sub_flow_id"] and request["sub_flow_id"] != outer_id
        [listed] = [f for f in client.get("/flows").json() if f["flow_id"] == outer_id]
        assert listed["status"] == "needs_input"
        answer = client.post(f"/mobile/runs/{outer_id}/inputs/{request['request_id']}",
                             json={"answers": {"approve": "later"}})
        assert answer.status_code == 204
        _wait(lambda: server.store.read_progress(outer_id).finished_at, "the nested run to end")
        assert server.store.read_progress(outer_id).status.value == "completed"
        assert (project / "result").read_text().strip() == "later"


async def test_agent_questions_wait_for_a_nonempty_answer_and_are_withdrawn_on_cancel():
    import asyncio

    from flow_atelier.schemas.api import InputAnswer
    from flow_atelier.services.api.run_inputs import RunInputs, RunScope, ServerPromptSink

    inputs = RunInputs()
    sink = ServerPromptSink(RunScope(inputs, root="20261122_abcd_demo"))
    reply = asyncio.create_task(sink.request_input("Which caller should I focus on?"))
    await asyncio.sleep(0)
    [request] = inputs.pending()
    assert (request.kind, request.prompt, request.flow_id) == (
        "question", "Which caller should I focus on?", "20261122_abcd_demo")
    assert inputs.waiting_runs() == {"20261122_abcd_demo"}
    with pytest.raises(ValueError, match="nonempty"):
        inputs.answer("20261122_abcd_demo", request.request_id, InputAnswer(answer="  "))
    inputs.answer("20261122_abcd_demo", request.request_id, InputAnswer(answer="the CLI"))
    assert await reply == "the CLI"
    assert inputs.pending() == []

    waiting = asyncio.create_task(sink.request_input("Still there?"))
    await asyncio.sleep(0)
    [request] = inputs.pending()
    waiting.cancel()
    await asyncio.gather(waiting, return_exceptions=True)
    assert inputs.pending() == []
    with pytest.raises(KeyError):
        inputs.answer("20261122_abcd_demo", request.request_id, InputAnswer(answer="late"))


@pytest.mark.parametrize(("answer", "status"), [("yes", "completed"), ("no", "failed"), ("", "failed")])
def test_interactive_launch_continues_past_an_approval_only_on_yes(tmp_path: Path, answer, status):
    server = Atelier(base_dir=tmp_path / "server" / ".atelier")
    project = tmp_path / "work"
    recipe = project / ".atelier/conduits/gate/conduit.yaml"
    recipe.parent.mkdir(parents=True)
    recipe.write_text(
        "name: gate\ndescription: test\ntasks:\n"
        "  - name: ask\n    tool: tool:hitl\n    description: ask\n    approval: true\n"
        "    task: Approve the release?\n    inputs: {approve: release 1.0}\n"
        "  - name: write\n    tool: tool:bash\n    description: write\n    depends_on: [ask]\n"
        "    task: echo shipped > result\n"
    )
    with TestClient(FastApiServer().create_app(server), base_url="http://localhost") as client:
        flow_id = client.post("/mobile/runs", json={
            "conduit_name": "gate", "run_path": str(project), "inputs": {},
            "confirmed_folder": str(project), "interactive": True,
        }).json()["flow_id"]
        [request] = _wait(lambda: client.get("/mobile/inputs").json(), "the form")
        assert request["fields"][0]["description"].startswith("release 1.0")
        assert "y or yes approves" in request["fields"][0]["description"]
        url = f"/mobile/runs/{flow_id}/inputs/{request['request_id']}"
        assert client.post(url, json={"answers": {"approve": answer}}).status_code == 204
        _wait(lambda: server.store.read_progress(flow_id).finished_at, "the run to end")
        assert server.store.read_progress(flow_id).status.value == status
        assert (project / "result").exists() is (status == "completed")
        if status == "failed":
            [failure] = client.get(f"/flows/{flow_id}/summary").json()["failures"]
            assert failure["kind"] == "approval_rejected"
            assert failure["reason"].startswith("approval rejected: ")
            log = client.get(f"/flows/{flow_id}/tasks/ask/log").json()
            assert any(line["text"].startswith("approval rejected: ")
                       for line in log["rounds"][0]["lines"])


def test_a_launched_run_can_be_stopped_continued_and_started_again(tmp_path: Path):
    server = Atelier(base_dir=tmp_path / "server" / ".atelier")
    project = tmp_path / "work"
    for name, first, second in (("slow", "echo ready", "sleep 30"),
                                ("retry", "echo once >> count", "test -e fixed")):
        recipe = project / f".atelier/conduits/{name}/conduit.yaml"
        recipe.parent.mkdir(parents=True)
        recipe.write_text(
            f"name: {name}\ndescription: test\ninputs: {{to_whom: text}}\ntasks:\n"
            f"  - name: first\n    tool: tool:bash\n    description: a\n    task: {first}\n"
            f"  - name: second\n    tool: tool:bash\n    description: b\n    depends_on: [first]\n"
            f"    task: {second}\n"
        )

    def start(name: str) -> str:
        return client.post("/mobile/runs", json={
            "conduit_name": name, "run_path": str(project), "inputs": {"to_whom": "Ann"},
            "confirmed_folder": str(project), "interactive": True,
        }).json()["flow_id"]

    def status(flow_id: str) -> str:
        [run] = [f for f in client.get("/flows").json() if f["flow_id"] == flow_id]
        return run["status"]

    with TestClient(FastApiServer().create_app(server), base_url="http://localhost") as client:
        slow = start("slow")
        _wait(lambda: server.store.read_progress(slow).current_tasks == ["second"], "the slow step")
        assert client.post(f"/mobile/runs/{slow}/resume").status_code == 422, "still running"
        assert client.post(f"/mobile/runs/{slow}/stop").status_code == 204
        assert status(slow) == "stopped", "stopped on purpose is not a failure"
        assert client.post(f"/mobile/runs/{slow}/stop").status_code == 409
        assert client.get(f"/mobile/runs/{slow}/launch").json() == {"inputs": {"to_whom": "Ann"}}

        retry = start("retry")
        _wait(lambda: status(retry) == "failed", "the failure")
        (project / "fixed").touch()
        response = client.post(f"/mobile/runs/{retry}/resume")
        assert (response.status_code, response.json()) == (202, {"flow_id": retry})
        _wait(lambda: status(retry) == "completed", "the run to finish")
        assert (project / "count").read_text() == "once\n", "the finished step does not run twice"
        assert client.post(f"/mobile/runs/{retry}/resume").status_code == 422, "nothing left to do"
        for path in ("resume", "stop"):
            assert client.post(f"/mobile/runs/20260101_abcd1234_gone/{path}").status_code in (404, 409)
        assert client.get("/mobile/runs/20260101_abcd1234_gone/launch").status_code == 404
