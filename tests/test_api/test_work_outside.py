"""Flows started and followed from a terminal."""
import io
import json
from urllib.parse import urlsplit

import pytest
from typer.testing import CliRunner

from flow_atelier.cli import app
from flow_atelier.cli.commands import flow
from tests.test_api.test_work import wait


@pytest.fixture
def atelier(monkeypatch, tmp_path):
    """Run ``atelier flow``, with a test server in the place of the real one."""
    monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(tmp_path / "nobody"))
    monkeypatch.setattr(flow, "LOOK_SECONDS", 0.05)

    def start(client):
        class Connection:
            def __init__(self, host, port, timeout):
                self.at = f"http://{host}:{port}"

            def request(self, method, path, body, headers):
                self.answer = client.request(method, path, content=body, headers=headers)

            def getresponse(self):
                response = io.BytesIO(self.answer.content)
                response.status = self.answer.status_code
                return response

        monkeypatch.setattr(flow.http.client, "HTTPConnection", Connection)

        def run(*args, exits=0, **more):
            result = CliRunner().invoke(app, ["flow", *args], **more)
            assert result.exit_code == exits, result.output
            return result

        return run

    return start


def test_a_script_starts_a_flow_and_goes_on_with_it(serve, project, atelier):
    client = serve(turns=[{"chunks": ["Nine ", "tests"]}, {"chunks": ["Fixed"]}])
    run = atelier(client)
    (project / "src").mkdir()
    # From a folder inside the project, with an agent named as people do.
    id = run("start", "Count the tests", "--in", str(project / "src"), "--agent", "FAKE",
             "--title", "Tests").stdout.strip()
    view = wait(client, id)["detail"]
    assert (view["space"], view["harness"], view["level"], view["title"]) == (
        str(project), "fake", "ask", "Tests")
    assert run("send", id[:6], "-", "--wait", input="Fix them\n").stdout == "Fixed\n"
    assert run("list").stdout.split()[0] == id[:8]
    assert "Nine tests" in run("show", id[:6]).stdout
    told = json.loads(run("show", id[:6], "--json").stdout)
    assert (told["answer"], told["ended"], told["asks"]) == ("Fixed", "end_turn", [])
    # The next one uses the same agent.
    assert json.loads(run("start", "Hi", "--in", str(project), "--json").stdout)["harness"] == "fake"


def test_it_says_how_the_flow_ended(serve, project, atelier):
    client = serve(turns=[
        {"ask_permission": {"kind": "execute", "summary": "Run it", "options": [
            {"id": "yes", "label": "Yes", "kind": "allow_once"}]}},
        {"fail_auth": "Sign in first"}])
    run = atelier(client)
    asked = run("start", "one", "--in", str(project), "--agent", "fake", "--wait", exits=2)
    assert "It asks: Run it" in asked.stderr and "needs you" in asked.stderr
    [id] = [one["id"] for one in json.loads(run("list", "--json").stdout)]
    run("stop", id)
    assert "Sign in first" in run("send", id, "two", "--wait", exits=1).stderr


def test_it_says_the_questions_of_the_agent(serve, project, atelier):
    schema = {"type": "object", "properties": {"name": {
        "type": "string", "title": "What is the new name?"}}}
    run = atelier(serve(turns=[{"question": {"message": "", "requestedSchema": schema}}]))
    asked = run("start", "one", "--in", str(project), "--agent", "fake", "--wait", exits=2)
    assert "It asks: What is the new name?" in asked.stderr


def test_what_is_wrong_is_said(serve, project, atelier):
    client = serve(turns=[])
    run = atelier(client)
    assert "no flow zzz" in run("show", "zzz", exits=1).stderr
    assert "Write a message" in run("start", " ", "--in", str(project), exits=1).stderr
    assert "no agent called nobody" in run(
        "start", "x", "--in", str(project), "--agent", "nobody", exits=1).stderr


def test_it_finds_the_server_by_the_address_it_left(tmp_path, monkeypatch):
    monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(tmp_path))
    monkeypatch.delenv("ATELIER_SERVE_URL", raising=False)
    settings = flow.AtelierSettings()
    assert urlsplit(flow._address(settings)).port == 8000
    (tmp_path / "chats").mkdir()
    (tmp_path / "chats/address").write_text("http://127.0.0.1:9123")
    assert flow._address(settings) == "http://127.0.0.1:9123"
    monkeypatch.setenv("ATELIER_SERVE_URL", "http://127.0.0.1:9000/")
    assert flow._address(flow.AtelierSettings()) == "http://127.0.0.1:9000"
    said = CliRunner().invoke(app, ["flow", "list"])
    assert said.exit_code == 1 and "atelier serve" in said.stderr
