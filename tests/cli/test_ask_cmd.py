"""CLI tests for ``atelier ask``."""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
import time
from pathlib import Path

import pytest
from click import unstyle
from typer.testing import CliRunner

from flow_atelier.cli import app
from flow_atelier.schemas.conduit import split_harness_tool
from tests._runs import legacy_record, project_store

FAKE_AGENT = Path(__file__).resolve().parents[1] / "fixtures" / "fake_acp_agent.py"


@pytest.mark.parametrize(
    "harness",
    [None, "custom-agent:m2", "custom-agent:opus[1m]", "custom-agent:m2:max"],
)
def test_ask_runs_an_interactive_agent_session_in_path(tmp_path, monkeypatch, harness) -> None:
    """The query, path and optional model and effort reach the agent.

    :param tmp_path: pytest temporary directory fixture.
    :param monkeypatch: pytest monkeypatch fixture.
    :param harness: optional custom agent, model and effort to select.
    """
    project = tmp_path / "target-project"
    project.mkdir()
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("ATELIER_ATELIER_DIR", str(tmp_path / ".atelier"))
    script = json.dumps(
        {
            "models": {"current": "m1", "available": [
                {"id": "m1", "name": "One"}, {"id": "m2", "name": "Two"},
                {"id": "opus[1m]", "name": "Opus 1M"},
            ]},
            # "max" exists only once m2 is selected, so an effort suffix is
            # only honoured if the model went first.
            "efforts": {
                "current": "medium",
                "available": ["low", "medium", "high"],
                "per_model": {"m2": {"current": "high", "available": ["high", "max"]}},
            },
            "turns": [
                {"chunks": ["Which colour? "], "stop": "end_turn"},
                {"chunks": ["Blue it is. [ATELIER_DONE]"], "stop": "end_turn"},
            ]
        }
    )
    launch = [sys.executable, str(FAKE_AGENT), "--script", script]
    if harness:
        monkeypatch.setenv("ATELIER_HARNESSES", json.dumps({"custom-agent": launch}))
    else:
        monkeypatch.setenv("ATELIER_CLAUDE_LAUNCH_CMD", json.dumps(launch))

    query = "Help me write a specification"
    result = CliRunner().invoke(
        app,
        ["ask", query, "--path", str(project)] + (["--harness", harness] if harness else []),
        input="blue\n",
    )

    assert result.exit_code == 0, result.output
    assert "Which colour?" in result.output
    assert "Blue it is." in result.output
    assert "[ATELIER_DONE]" not in result.output

    store = project_store(tmp_path)
    [flow_id] = store.list_project_flows(project)
    assert store.read_progress(flow_id).run_path == str(project.resolve())
    logs = [log.model_dump() for log in store.read_logs(flow_id)]
    assert logs[-1]["command"] == query
    assert logs[-1]["task"] == "chat"
    assert logs[-1]["tool"] == f"harness:{harness or 'claude-code'}"
    assert "Blue it is." in logs[-1]["output"]
    if harness:
        _, model, effort = split_harness_tool(f"harness:{harness}")
        assert f"[config_set:model={model}]" in result.output
        if effort:
            assert f"[config_set:reasoning_effort={effort}]" in result.output


def test_ask_requires_a_path(tmp_path, monkeypatch) -> None:
    """The command refuses to start without an explicit target directory.

    :param tmp_path: pytest temporary directory fixture.
    :param monkeypatch: pytest monkeypatch fixture.
    """
    monkeypatch.chdir(tmp_path)
    result = CliRunner().invoke(app, ["ask", "hello"])
    assert result.exit_code == 2
    assert "--path" in unstyle(result.output)


@pytest.mark.parametrize(
    "harness",
    ["", "Bad Name", "codex:", "codex:m:", "codex:m:a:b", "codex::high"],
)
def test_ask_invalid_harness_is_a_usage_error(tmp_path, monkeypatch, harness) -> None:
    """Malformed harness options explain the error without starting a flow."""
    monkeypatch.chdir(tmp_path)
    result = CliRunner().invoke(
        app, ["ask", "hello", "--path", str(tmp_path), "--harness", harness],
    )
    assert result.exit_code == 2, result.output
    assert "--harness" in unstyle(result.output)
    assert "Traceback" not in result.output
    assert not (tmp_path / ".atelier" / "flows").exists()


def test_ask_permissions_flag_sets_the_level(tmp_path, monkeypatch) -> None:
    """``--permissions read-only`` reaches the agent; a bad level is a usage error.

    :param tmp_path: pytest temporary directory fixture.
    :param monkeypatch: pytest monkeypatch fixture.
    """
    project = tmp_path / "target-project"
    project.mkdir()
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("ATELIER_ATELIER_DIR", str(tmp_path / ".atelier"))
    monkeypatch.delenv("ATELIER_AGENT_PERMISSIONS", raising=False)
    script = json.dumps({
        "modes": {"current": "agent", "available": [
            {"id": "read-only", "name": "Read Only"}, {"id": "agent", "name": "Agent"},
        ]},
        "turns": [{"chunks": ["Looked only. [ATELIER_DONE]"]}],
    })
    launch = [sys.executable, str(FAKE_AGENT), "--script", script]
    monkeypatch.setenv("ATELIER_HARNESSES", json.dumps({"custom-agent": launch}))

    result = CliRunner().invoke(app, [
        "ask", "Review it", "--path", str(project), "--harness", "custom-agent",
        "--permissions", "read-only",
    ])
    assert result.exit_code == 0, result.output
    store = project_store(tmp_path)
    [flow_id] = store.list_project_flows(project)
    logs = [log.model_dump() for log in store.read_logs(flow_id)]
    assert "[mode_set:read-only]" in logs[-1]["output"]

    result = CliRunner().invoke(app, [
        "ask", "Review it", "--path", str(project), "--permissions", "none",
    ])
    assert result.exit_code == 2
    assert "full, edits, read-only" in unstyle(result.output)


@pytest.fixture
def ask_process(tmp_path):
    """Run one ask in a fresh CLI process with a scripted ACP adapter."""
    def invoke(*args, script=None, **stdin):
        env = {
            **os.environ,
            "ATELIER_ATELIER_DIR": str(tmp_path / ".atelier"),
            "ATELIER_HARNESSES": json.dumps({"fake": [
                sys.executable, str(FAKE_AGENT), "--script", json.dumps(script or {}),
            ]}),
        }
        return subprocess.run(
            [sys.executable, "-m", "flow_atelier.main", "ask", *args],
            capture_output=True, encoding="utf-8", errors="replace", cwd=tmp_path,
            env=env, timeout=15, **stdin,
        )
    return invoke


@pytest.fixture
def machine_ask(ask_process):
    """Run each turn with ``--json`` and stdin closed."""
    def invoke(*args, script=None, success=True):
        proc = ask_process(*args, "--json", script=script, stdin=subprocess.DEVNULL)
        if success:
            assert proc.returncode == 0, proc.stderr
            return json.loads(proc.stdout)
        assert proc.returncode != 0
        assert proc.stdout == ""
        return json.loads(proc.stderr)["error"]
    return invoke


@pytest.mark.parametrize("reload", ["resume", "load"])
def test_read_and_answer_pending_session(machine_ask, tmp_path, reload):
    records = tmp_path / "protocol"
    records.mkdir()
    script = {
        "reload": reload, "record_path": str(records),
        "turns": [{"chunks": ["Which colour (色)?"]}],
        "replay": ["OLD HISTORY"],
        "resumed_turns": [{"chunks": ["Blue it is. [ATELIER_DONE]"]}],
    }
    first = machine_ask("Pick a colour", "--path", ".", "--harness", "fake", script=script)
    flow_id = first["flow_id"]
    assert first["status"] == "needs_input" and first["question"] == "Which colour (色)?"
    assert machine_ask(flow_id) == first
    store = project_store(tmp_path)
    pending = store.read_progress(flow_id)
    assert pending.pending_ask and pending.runner_pid is None and pending.finished_at is None
    assert machine_ask(flow_id, "--request-id", "stale", "--answer", "wrong", success=False)["code"] == "no_pending_question"
    assert machine_ask(flow_id) == first

    reply = ["latest", "--answer", "blue {{inputs.literal}}"]
    if reload == "load":
        reply += ["--request-id", first["request_id"]]
    result = machine_ask(*reply, script=script)
    assert result["flow_id"] == flow_id
    assert result["status"] == "completed" and result["answer"] == "Blue it is."
    assert machine_ask(flow_id) == result
    assert machine_ask(*reply, script=script, success=False)["code"] == "no_pending_question"
    progress = store.read_progress(flow_id)
    assert progress.pending_ask is None
    assert progress.started_at == pending.started_at
    assert store.read_outputs(flow_id)["chat"] == result["answer"]

    events = [json.loads(line) for f in records.glob("*.events") for line in f.read_text().splitlines()]
    reopened = [e for e in events if e["event"] == f"{reload}_session"]
    assert len(reopened) == 1 and reopened[0]["session_id"] == pending.pending_ask.session_id
    assert sum(e["event"] == "new_session" for e in events) == 1
    prompts = [json.loads(line)[0]["text"] for f in records.glob("*.jsonl") for line in f.read_text().splitlines()]
    assert len(prompts) == 2 and any(p.startswith("blue {{inputs.literal}}") for p in prompts)


def test_an_agent_error_fails_the_ask_instead_of_waiting(machine_ask, tmp_path):
    """The agent's own error is a failure, not a question for the person."""
    error = "The 'gpt-x' model is not supported when using Codex with a ChatGPT account."
    failure = machine_ask(
        "Explain this", "--path", ".", "--harness", "fake",
        script={"turns": [{"chunks": [error]}]}, success=False,
    )
    assert "gpt-x" in failure["message"] and "atelier harness sync" in failure["message"]
    store = project_store(tmp_path)
    [flow_id] = store.list_project_flows(tmp_path)
    assert store.read_progress(flow_id).pending_ask is None


@pytest.mark.parametrize(("args", "expected"), [([], 20), (["--timeout", "30"], 30)])
def test_ask_uses_project_timeout_unless_explicit(machine_ask, tmp_path, args, expected):
    store = project_store(tmp_path)
    store.base_dir.mkdir()
    (store.base_dir / "settings.json").write_text('{"defaultTimeout": 20}')
    result = machine_ask("Help", "--path", ".", "--harness", "fake", *args,
                         script={"reload": "resume", "turns": [{"chunks": ["Where?"]}]})
    assert store.read_progress(result["flow_id"]).pending_ask.timeout == expected


def test_machine_ask_reports_what_the_flow_recorded(machine_ask, tmp_path):
    usage = {"input_tokens": 7, "output_tokens": 3, "total_tokens": 10}
    script = {
        "reload": "resume", "turns": [{"chunks": ["Where?"], "usage": usage}],
        "resumed_turns": [{"chunks": ["Here. [ATELIER_DONE]"]}],
    }
    first = machine_ask(
        "Help", "--path", ".", "--harness", "fake", "--permissions", "full", script=script,
    )
    assert first["harness"] == "fake" and first["permissions"] == "full"
    assert first["usage"] == usage
    [entry] = project_store(tmp_path).read_logs(first["flow_id"])
    assert first["duration_seconds"] == entry.duration_seconds > 0
    # The level is saved only with a pending question, and this agent reports no usage.
    last = machine_ask(first["flow_id"], "--answer", "here", script=script)
    assert last["harness"] == "fake" and last["duration_seconds"] > 0
    assert "permissions" not in last and "usage" not in last


def test_direct_answer_and_legacy_progress(machine_ask, tmp_path):
    result = machine_ask(
        "Say hello", "--path", ".", "--harness", "fake",
        script={"turns": [{"chunks": ["Hello! [ATELIER_DONE]"]}]},
    )
    assert result["status"] == "completed" and result["answer"] == "Hello!"
    path = legacy_record(project_store(tmp_path), result["flow_id"]) / "progress.json"
    progress = json.loads(path.read_text())
    progress.pop("pending_ask", None)
    path.write_text(json.dumps(progress))
    assert machine_ask(result["flow_id"]) == result


def test_machine_ask_reports_engine_value_error_as_json(machine_ask, tmp_path):
    script = {"reload": "resume", "turns": [{"chunks": ["Which one?"]}]}
    first = machine_ask("Choose", "--path", ".", "--harness", "fake", script=script)
    flow_id = first["flow_id"]
    # Reading an invalid UTF-8 outputs file raises ValueError during engine resume.
    (legacy_record(project_store(tmp_path), flow_id) / "outputs.yaml").write_bytes(b"\xff")
    error = machine_ask(flow_id[:-4], "--answer", "blue", script=script, success=False)
    assert error["code"] == "ask_failed"
    assert error["flow_id"] == flow_id
    assert "decode" in error["message"]


def test_pending_ask_status_and_diagnosis(machine_ask, tmp_path, monkeypatch):
    monkeypatch.setenv("ATELIER_ATELIER_DIR", str(tmp_path / ".atelier"))
    script = {"reload": "resume", "turns": [{"chunks": ["Which one?"]}]}
    first = machine_ask("Choose", "--path", ".", "--harness", "fake", script=script)
    flow_id = first["flow_id"]
    read = f"atelier ask {flow_id} --json"
    for command in ("status", "diagnose"):
        shown = CliRunner().invoke(app, [command, flow_id])
        assert shown.exit_code == 0, shown.output
        assert "needs input" in shown.stdout and read in shown.stdout
        assert "--resume" not in shown.stdout
    report = CliRunner().invoke(app, ["diagnose", flow_id, "--json"])
    data = json.loads(report.stdout)
    assert data["observed"]["state"] == "needs_input"
    commands = [step["command"] for step in data["next_steps"]]
    assert read in commands
    assert not any("--resume" in (command or "") for command in commands)


def test_machine_ask_cannot_substitute_a_fresh_session(machine_ask, tmp_path):
    records = tmp_path / "protocol"
    records.mkdir()
    script = {"turns": [{"chunks": ["Question?"]}], "record_path": str(records)}
    start = ["Help", "--path", ".", "--harness", "fake"]
    unsupported = machine_ask(*start, script=script, success=False)
    assert unsupported["code"] == "session_unsupported"
    script.update(reload="resume", reload_fails="session expired")
    question = machine_ask(*start, script=script)
    failed = machine_ask(
        question["flow_id"], "--request-id", question["request_id"], "--answer", "do it",
        script=script, success=False,
    )
    assert failed["code"] == "session_unavailable"
    assert machine_ask(question["flow_id"], "--answer", "do it", success=False)["code"] == "no_pending_question"
    assert sum(len(p.read_text().splitlines()) for p in records.glob("*.jsonl")) == 2


def test_ask_can_cancel_a_pending_turn(machine_ask, tmp_path):
    script = {
        "reload": "load", "turns": [{"chunks": ["Where?"]}],
        "resumed_turns": [{"chunks": ["When?"]}],
    }
    first = machine_ask("Help", "--path", ".", "--harness", "fake", "--timeout", "2", script=script)
    flow_id = first["flow_id"]
    reply = [flow_id, "--answer", "here", "--request-id", first["request_id"]]
    with project_store(tmp_path).lock_ask(flow_id) as acquired:
        assert acquired
        assert machine_ask(*reply, success=False)["code"] == "ask_busy"
    time.sleep(2.1)
    second = machine_ask(*reply, script=script)
    assert second["status"] == "needs_input" and second["question"] == "When?"
    assert second["request_id"] != first["request_id"]
    assert machine_ask(*reply, success=False)["code"] == "no_pending_question"
    assert machine_ask(flow_id, "--answer", "here", success=False)["code"] == "no_pending_question"
    assert machine_ask(flow_id) == second
    assert machine_ask(flow_id, "--cancel")["status"] == "stopped"
    assert machine_ask(flow_id, "--answer", "here", "--request-id", first["request_id"], success=False)["code"] == "no_pending_question"


@pytest.mark.parametrize(("turn", "timeout", "message"), [
    ({"delay_before": 5}, "1", "timeout"),
    ({"usage_limit": {"data": {"errorKind": "rate_limit"}}}, "10", "usage limit"),
])
def test_machine_ask_bounds_active_execution(machine_ask, turn, timeout, message):
    error = machine_ask("Help", "--path", ".", "--harness", "fake", "--timeout", timeout,
                        script={"turns": [turn]}, success=False)
    assert message in error["message"]
    assert machine_ask(error["flow_id"])["status"] == "failed"


def _closed_stdin():
    os.close(0)


def _write_only_stdin():
    """The stdin ``nohup`` leaves behind on Linux."""
    os.dup2(os.open(os.devnull, os.O_WRONLY), 0)


_UNIX = pytest.mark.skipif(os.name == "nt", reason="Windows reports NUL as a terminal")


@pytest.mark.parametrize("stdin", [
    {"input": ""},
    pytest.param({"stdin": subprocess.DEVNULL}, marks=_UNIX),
    pytest.param({"preexec_fn": _closed_stdin}, marks=_UNIX),
    pytest.param({"preexec_fn": _write_only_stdin}, marks=_UNIX),
])
def test_no_terminal_saves_the_question_and_says_how_to_answer(ask_process, tmp_path, stdin):
    script = {
        "reload": "resume", "turns": [{"chunks": ["Which {{colour}}?"]}],
        "resumed_turns": [{"chunks": ["And the shade?"]}],
    }
    proc = ask_process("Pick {{one}}", "--path", ".", "--harness", "fake", script=script, **stdin)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "Which {{colour}}?" in proc.stdout
    store = project_store(tmp_path)
    [flow_id] = store.list_project_flows(tmp_path)
    progress = store.read_progress(flow_id)
    assert progress.status.value == "running" and progress.runner_pid is None
    pending = progress.pending_ask
    assert f"\nflow_id: {flow_id}\n" in proc.stdout
    assert f"\nrequest_id: {pending.request_id}\n" in proc.stdout
    reply = f'atelier ask {flow_id} --answer "TEXT" --request-id {pending.request_id}'
    assert reply in proc.stdout

    # The printed command works as it is, and its own follow-up says the same.
    proc = ask_process(*shlex.split(reply)[2:], script=script, **stdin)
    assert proc.returncode == 0, proc.stderr
    pending = store.read_progress(flow_id).pending_ask
    assert "And the shade?" in proc.stdout
    assert f"\nflow_id: {flow_id}\n" in proc.stdout
    assert f"\nrequest_id: {pending.request_id}\n" in proc.stdout
    reply = f'atelier ask {flow_id} --answer "TEXT" --request-id {pending.request_id}'
    assert reply in proc.stdout

    script["resumed_turns"] = [{"chunks": ["Blue it is. [ATELIER_DONE]"]}]
    proc = ask_process(*shlex.split(reply)[2:], script=script, **stdin)
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout == "Blue it is.\n"


def test_piped_answers_are_used_before_a_question_is_saved(ask_process, tmp_path):
    records = tmp_path / "protocol"
    records.mkdir()
    script = {
        "reload": "resume", "record_path": str(records),
        "turns": [{"chunks": ["Which colour?"]}, {"chunks": ["Which shade?"]}],
        "resumed_turns": [{"chunks": ["Dark blue it is. [ATELIER_DONE]"]}],
    }
    start = ["Pick a colour", "--path", ".", "--harness", "fake"]
    proc = ask_process(*start, script=script, input="blue\n")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    store = project_store(tmp_path)
    [flow_id] = store.list_project_flows(tmp_path)
    assert store.read_progress(flow_id).pending_ask.question == "Which shade?"
    proc = ask_process(flow_id, "--answer", "dark", script=script, input="")
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout == "Dark blue it is.\n"
    prompts = [
        json.loads(line)[0]["text"]
        for f in records.glob("*.jsonl") for line in f.read_text().splitlines()
    ]
    assert sorted(p.split("\n")[0] for p in prompts) == ["Pick a colour", "blue", "dark"]


@pytest.mark.parametrize(("script", "args", "message"), [
    ({"turns": [{"chunks": ["Which colour?"]}]}, [], "cannot resume or load sessions"),
    ({"turns": [{"delay_before": 5}]}, ["--timeout", "1"], "timeout"),
    ({"turns": [{"usage_limit": {"data": {"errorKind": "rate_limit"}}}]}, [], "usage limit"),
])
def test_no_terminal_turn_is_bounded(ask_process, tmp_path, script, args, message):
    proc = ask_process("Help", "--path", ".", "--harness", "fake", *args, script=script, input="")
    assert proc.returncode == 1
    assert message in proc.stdout
    store = project_store(tmp_path)
    [flow_id] = store.list_project_flows(tmp_path)
    assert f"flow_id: {flow_id}" in proc.stdout
    assert store.read_progress(flow_id).status.value == "failed"


@_UNIX
def test_end_of_input_on_a_terminal_still_ends_the_conversation(ask_process, tmp_path):
    import pty
    import tty

    script = {"reload": "resume", "turns": [{"chunks": ["Which colour?"]}]}
    master, terminal = pty.openpty()
    try:
        tty.setraw(terminal)  # so Ctrl-D waits as a key, not as an end of file
        os.write(master, b"\x04")
        proc = ask_process(
            "Pick", "--path", ".", "--harness", "fake", script=script, stdin=terminal,
        )
    finally:
        os.close(master)
        os.close(terminal)
    assert proc.returncode == 1
    assert "interactive input unavailable: EOFError" in proc.stdout
    store = project_store(tmp_path)
    [flow_id] = store.list_project_flows(tmp_path)
    assert store.read_progress(flow_id).pending_ask is None
