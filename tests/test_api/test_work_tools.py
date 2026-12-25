"""Tool servers that a person gives to every agent."""
import json
import os
import sys
import time

import pytest

from flow_atelier.services.workspace import tools
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.tools import ToolServers, parsed
from tests.test_api.test_work import chat_view, kinds, new_chat, said, wait

SERVER = '''
import os
from mcp.server.fastmcp import FastMCP
server = FastMCP("one")
if "WORD" not in os.environ:
    raise SystemExit("It needs a WORD")

@server.tool()
def greet() -> str:
    return "Hello"

server.run()
'''


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A home folder with servers in the settings of two agents."""
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    monkeypatch.delenv("CODEX_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path / "person"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "person"))
    codex = tmp_path / "person" / ".codex"
    codex.mkdir(parents=True)
    (tmp_path / "person" / ".claude.json").write_text(json.dumps({"mcpServers": {
        "docs": {"type": "http", "url": "https://docs.example.com/mcp?key=secret",
                 "headers": {"Authorization": "Bearer hidden"}},
        "both": {"command": "both"}}}))
    (codex / "config.toml").write_text(
        '[mcp_servers.both]\ncommand = "both"\n'
        '[mcp_servers.shell]\ncommand = "node"\nargs = ["shell.js", "--api-key", "hidden"]\n'
        '[mcp_servers.near]\ncommand = "./near"\ncwd = "/x"\n'
        '[mcp_servers.off]\ncommand = "off"\nenabled = false\n')


def test_reads_what_the_docs_of_a_server_say():
    playwright = {"command": "npx", "args": ["-y", "@playwright/mcp@latest"]}
    assert parsed("npx -y @playwright/mcp@latest") == {"playwright": playwright}
    assert parsed(json.dumps({"mcpServers": {"pw": playwright}})) == {"pw": playwright}
    # Only the inside, as docs often show it.
    assert parsed('"pw": ' + json.dumps(playwright) + ",") == {"pw": playwright}
    assert parsed(json.dumps(playwright)) == {"playwright": playwright}
    assert parsed("TOKEN=a uvx mcp-server-git --repository .") == {"git": {
        "command": "uvx", "args": ["mcp-server-git", "--repository", "."], "env": {"TOKEN": "a"}}}
    assert list(parsed("npx -y @modelcontextprotocol/server-filesystem /tmp")) == ["filesystem"]
    assert list(parsed("docker run -i mcp/fetch")) == ["docker"]
    assert parsed("https://mcp.linear.app/mcp") == {"linear": {"url": "https://mcp.linear.app/mcp"}}
    assert list(parsed("http://localhost:3845/mcp")) == ["localhost-3845"]
    sse = {"type": "sse", "url": "https://x.example/sse", "headers": {"X": "1"}}
    assert parsed(json.dumps({"servers": {"old one": sse}})) == {"old-one": sse}
    for wrong in ("{", "{}", '{"a": {}}', "'", '{"atelier_flows": {"command": "x"}}',
                  '{"a": {"command": "x", "args": "y"}}', '{"a": 3}'):
        with pytest.raises(WorkspaceError):
            parsed(wrong)


def test_shows_servers_without_their_keys(serve, project, home, monkeypatch):
    monkeypatch.delenv("NOT_SET", raising=False)
    client = serve(turns=[])
    view = client.get("/work/tools").json()
    assert view["servers"] == []
    assert [(f["name"], f["agent"], f["about"]) for f in view["found"]] == [
        ("docs", "Claude Code", "https://docs.example.com/mcp"), ("both", "Claude Code", "both"),
        ("shell", "Codex", "node shell.js --api-key …")]
    view = client.post("/work/tools/found", json={"harness": "claude-code", "name": "docs"}).json()
    assert "docs" not in [f["name"] for f in view["found"]]
    view = client.post("/work/tools", json={"text": json.dumps({
        "git": {"command": "git-mcp", "args": ["--token=abc"], "env": {"A": "${NOT_SET}"}}})}).json()
    assert view["added"] == ["git"]
    assert view["servers"][1] == {"name": "git", "about": "git-mcp --token=…",
                                  "missing": ["NOT_SET"], "on": True}
    assert "hidden" not in json.dumps(view) and "secret" not in json.dumps(view)
    saved = client.app.state.workspace.tools.path
    assert "Bearer hidden" in saved.read_text()
    if sys.platform != "win32":
        assert saved.stat().st_mode & 0o077 == 0
    assert client.patch("/work/tools/git", json={"on": False}).json()["servers"][1]["on"] is False
    assert [s["name"] for s in client.delete("/work/tools/git").json()["servers"]] == ["docs"]
    assert client.delete("/work/tools/git").status_code == 404
    assert client.post("/work/tools/found", json={"harness": "codex", "name": "near"}).status_code == 404
    saved.write_text("{")
    assert "cannot be read" in client.get("/work/tools").json()["detail"]
    assert client.app.state.workspace.tools.given("fake", True, True) == []


def test_an_agent_gets_them_when_it_can_use_them(tmp_path, home, monkeypatch):
    monkeypatch.setenv("TOKEN", "abc")
    servers = ToolServers(tmp_path)
    servers.add(json.dumps({
        "run": {"command": "no-such-program", "args": ["${env:TOKEN}", "${OTHER:-else}"],
                "env": {"KEY": "${TOKEN}"}},
        "docs": {"url": "https://x.example", "headers": {"Authorization": "Bearer ${TOKEN}"}},
        "old": {"url": "https://y.example", "type": "sse"},
        "needs": {"command": "x", "env": {"A": "${NOT_SET}"}},
        "off": {"command": "x", "enabled": False}}))
    run, docs, old = servers.given("fake", True, True)
    assert (run.command, run.args) == ("no-such-program", ["abc", "else"])
    assert [(e.name, e.value) for e in run.env] == [("KEY", "abc")]
    assert [(h.name, h.value) for h in docs.headers] == [("Authorization", "Bearer abc")]
    assert old.type == "sse"
    assert [s.name for s in servers.given("fake", False, False)] == ["run"]
    # Claude Code has one with this name, and keeps its own.
    assert [s.name for s in servers.given("claude-code", True, True)] == ["run", "old"]


def test_a_new_server_reaches_a_flow_that_is_open(serve, project, tmp_path, home):
    record = tmp_path / "record"
    record.mkdir()
    client = serve(turns=[{"chunks": ["one"]}, {"chunks": ["two"]}], record_path=str(record))
    chat = new_chat(client, project, "go")
    wait(client, chat)
    session = client.app.state.workspace.agents[chat]
    given = []
    session.given = lambda *args: given.append(args) or client.app.state.workspace.tools.given(*args)
    client.post("/work/tools", json={"text": "some-server --stdio"})
    client.post(f"/work/chats/{chat}/messages", json={"text": "again"})
    wait(client, chat)
    assert {args[0] for args in given} == {"fake"}


async def test_tries_a_server(tmp_path, home, monkeypatch):
    script = tmp_path / "one.py"
    script.write_text(SERVER)
    servers = ToolServers(tmp_path)
    server = {"command": sys.executable, "args": [str(script)]}
    servers.add(json.dumps({"good": {**server, "env": {"WORD": "x"}}, "bad": server,
                            "gone": {"command": "no-such-program"},
                            "away": {"url": "http://127.0.0.1:9/mcp"},
                            "needs": {"command": "x", "args": ["${NOT_SET}"]}}))
    assert await servers.attempt("good") == ["greet"]
    with pytest.raises(WorkspaceError, match="It needs a WORD"):
        await servers.attempt("bad")
    with pytest.raises(WorkspaceError, match="no-such-program"):
        await servers.attempt("gone")
    with pytest.raises(WorkspaceError):
        await servers.attempt("away")
    with pytest.raises(WorkspaceError, match="Set NOT_SET"):
        await servers.attempt("needs")
    monkeypatch.setattr(tools, "TRY_SECONDS", 0.5)
    servers.add(json.dumps({"slow": {"command": sys.executable,
                                     "args": ["-c", "import time; time.sleep(60)"]}}))
    with pytest.raises(WorkspaceError, match="did not answer"):
        await servers.attempt("slow")
    assert os.environ.get("WORD") is None


# --- Signing in ------------------------------------------------------------------


WAYS = [{"id": "page", "name": "A page"}, {"id": "code", "name": "A code"},
        {"id": "program", "name": "A program", "args": ["--cli", "log in"]},
        {"id": "key", "name": "A key", "meta": {"api-key": {}}}]


def signed_out(serve, project, tmp_path):
    client = serve(auth_methods=WAYS, fail_session="Please log in",
                   signs_in=str(tmp_path / "in"), turns=[{"chunks": ["hello"]}])
    id = new_chat(client, project, "hi")
    notice = wait(client, id, ("failed",))["items"][-2]
    assert notice["ways"] == [{"id": way["id"], "name": way["name"], "about": ""}
                              for way in WAYS[:3]], "a key has nothing to open"
    assert "in a terminal" not in notice["text"]
    return client, id


def last(client, id, kind, **fields):
    for _ in range(200):
        item = chat_view(client, id)["items"][-1]
        if item["kind"] == kind and all(item.get(k) == v for k, v in fields.items()):
            return item
        time.sleep(0.05)
    raise AssertionError(item)


def test_an_agent_signs_in_on_its_page_and_the_message_goes_again(serve, project, tmp_path):
    client, id = signed_out(serve, project, tmp_path)
    assert client.post(f"/work/chats/{id}/sign-in", json={"way": "page"}).json() == {
        "terminal": None}
    last(client, id, "notice", text="You are signed in to fake.")

    asked = next(i["id"] for i in chat_view(client, id)["items"] if i["kind"] == "user")
    message = client.post(f"/work/chats/{id}/cut/{asked}", json={"files": False}).json()
    client.post(f"/work/chats/{id}/messages", json={"text": message["text"]})
    view = wait(client, id, ("done",))
    assert said(view) == ["hello"] and kinds(view) == ["user", "assistant", "turn_end"]


def test_a_used_up_plan_is_no_reason_to_sign_in(serve, project):
    client = serve(auth_methods=WAYS, turns=[
        {"fail_auth": "You've hit your 5-hour limit", "chunks": []}])
    notice = wait(client, new_chat(client, project, "hi"), ("failed",))["items"][-2]
    assert "limit" in notice["text"] and "ways" not in notice and "resets" in notice


def test_an_agent_that_is_busy_needs_no_sign_in(serve, project):
    client = serve(auth_methods=WAYS, turns=[
        {"fail_auth": "The model is overloaded. Try again in a minute.", "chunks": []}])
    notice = wait(client, new_chat(client, project, "hi"), ("failed",))["items"][-2]
    assert "overloaded" in notice["text"] and "ways" not in notice


def test_an_agent_signs_in_with_a_code(serve, project, tmp_path):
    client, id = signed_out(serve, project, tmp_path)
    client.post(f"/work/chats/{id}/sign-in", json={"way": "code"})
    form = last(client, id, "form", answer=None)
    assert (form["text"], form["url"], form["fields"]) == (
        "Enter the code ABCD", "https://example.com/device", [])
    assert chat_view(client, id)["detail"]["state"] == "blocked"
    client.post(f"/work/chats/{id}/forms/{form['id']}", json={"answer": []})
    assert last(client, id, "notice", tone="error")["ways"], "one can try again"

    client.post(f"/work/chats/{id}/sign-in", json={"way": "code"})
    form = last(client, id, "form", answer=None)
    client.post(f"/work/chats/{id}/forms/{form['id']}", json={"answer": [["opened", True]]})
    last(client, id, "notice", text="You are signed in to fake.")


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no terminals yet")
def test_an_agent_signs_in_with_a_program(serve, project, tmp_path):
    client, id = signed_out(serve, project, tmp_path)
    terminal = client.post(f"/work/chats/{id}/sign-in", json={"way": "program"}).json()["terminal"]
    assert terminal["title"] == "Sign in to fake" and terminal["space"] == str(project)
    typed = client.app.state.workspace.terminals[terminal["id"]]._typed.decode()
    assert typed.endswith(" --cli 'log in'\n")
    client.delete(f"/work/terminals/{terminal['id']}")
    assert client.post(f"/work/chats/{id}/sign-in", json={"way": "gone"}).status_code == 422
