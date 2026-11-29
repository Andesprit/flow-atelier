"""A run started inside a run knows how deep it is, and stops at the limit."""
from __future__ import annotations

import json
import os
import subprocess
import sys

import pytest
from typer.testing import CliRunner

from flow_atelier.cli import app
from flow_atelier.core.atelier import Atelier
from flow_atelier.services.executor.base import (
    DELEGATION_DEPTH_ENV,
    MAX_DELEGATION_DEPTH,
    DelegationLimitError,
    child_environ,
)
from flow_atelier.services.store.filesystem import FilesystemStore


def _write(tmp_path, name, task):
    folder = tmp_path / ".atelier" / "conduits" / name
    folder.mkdir(parents=True)
    (folder / "conduit.yaml").write_text(json.dumps({
        "name": name, "description": name,
        "tasks": [{"step": {"description": "d", "tool": "tool:bash", "task": task}}],
    }))


@pytest.mark.parametrize(("now", "child"), [
    (None, "1"), ("2", "3"), ("-4", "1"), ("not a number", "1"),
])
def test_children_run_one_level_deeper(monkeypatch, now, child):
    if now is not None:
        monkeypatch.setenv(DELEGATION_DEPTH_ENV, now)
    assert child_environ()[DELEGATION_DEPTH_ENV] == child
    # An environment that was already prepared for a child is not counted twice.
    assert child_environ(child_environ())[DELEGATION_DEPTH_ENV] == child


def test_a_run_that_starts_itself_stops_at_the_limit(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("ATELIER_TEST_CLI", f'"{sys.executable}" -m flow_atelier.main')
    _write(tmp_path, "again", 'eval "$ATELIER_TEST_CLI run again"')
    run = subprocess.run(
        [sys.executable, "-m", "flow_atelier.main", "run", "again"],
        capture_output=True, text=True, encoding="utf-8", timeout=120,
        stdin=subprocess.DEVNULL, env={**os.environ, "PYTHONUTF8": "1"},
    )
    assert run.returncode != 0
    assert "delegation limit reached" in " ".join(run.stdout.split())
    store = FilesystemStore(tmp_path / ".atelier", os.environ["ATELIER_GLOBAL_ATELIER_DIR"])
    assert len(store.list_flows("again")) == MAX_DELEGATION_DEPTH


def test_run_json_names_the_limit_and_creates_no_flow(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    _write(tmp_path, "one", "echo hi")
    monkeypatch.setenv(DELEGATION_DEPTH_ENV, str(MAX_DELEGATION_DEPTH))
    result = CliRunner().invoke(app, ["run", "one", "--json"])
    assert result.exit_code == 1 and result.stdout == ""
    assert json.loads(result.stderr)["error"]["code"] == "delegation_limit"
    assert Atelier().store.list_flows("one") == []


def test_the_last_allowed_level_runs(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    _write(tmp_path, "one", "echo depth=$ATELIER_DELEGATION_DEPTH")
    monkeypatch.setenv(DELEGATION_DEPTH_ENV, str(MAX_DELEGATION_DEPTH - 1))
    result = CliRunner().invoke(app, ["run", "one"])
    assert result.exit_code == 0, result.output
    assert f"depth={MAX_DELEGATION_DEPTH}" in result.output


def test_nested_conduits_do_not_count_as_delegation(tmp_path, monkeypatch):
    """tool:conduit has its own depth guard and stays in one process."""
    monkeypatch.chdir(tmp_path)
    _write(tmp_path, "leaf", "echo depth=$ATELIER_DELEGATION_DEPTH")
    folder = tmp_path / ".atelier" / "conduits" / "outer"
    folder.mkdir()
    (folder / "conduit.yaml").write_text(
        "name: outer\ndescription: d\ntasks:\n  - call:\n      description: d\n"
        "      tool: tool:conduit\n      task: leaf\n"
    )
    result = CliRunner().invoke(app, ["run", "outer"])
    assert result.exit_code == 0, result.output
    assert "depth=1" in result.output


def test_worktree_run_at_the_limit_makes_no_checkout(tmp_path, monkeypatch):
    for args in (
        ["init", "-q"], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"],
        ["commit", "-q", "--allow-empty", "-m", "start"],
    ):
        subprocess.run(["git", *args], cwd=tmp_path, check=True)
    monkeypatch.chdir(tmp_path)
    _write(tmp_path, "one", "echo hi")
    monkeypatch.setenv(DELEGATION_DEPTH_ENV, str(MAX_DELEGATION_DEPTH))
    result = CliRunner().invoke(app, ["run", "one", "--worktree", "step"])
    assert result.exit_code == 1
    assert "delegation limit reached" in " ".join(result.output.split())
    worktrees = subprocess.run(
        ["git", "worktree", "list"], cwd=tmp_path, capture_output=True, text=True, check=True
    )
    assert len(worktrees.stdout.splitlines()) == 1


def test_resume_at_the_limit_leaves_the_flow_as_it_was(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    _write(tmp_path, "one", "test -f ready")
    assert CliRunner().invoke(app, ["run", "one"]).exit_code == 1
    (flow_id,) = Atelier().store.list_flows("one")
    (tmp_path / "ready").touch()
    monkeypatch.setenv(DELEGATION_DEPTH_ENV, str(MAX_DELEGATION_DEPTH))
    result = CliRunner().invoke(app, ["run", "--resume", flow_id])
    assert result.exit_code == 1
    assert "delegation limit reached" in " ".join(result.output.split())
    monkeypatch.delenv(DELEGATION_DEPTH_ENV)
    assert CliRunner().invoke(app, ["run", "--resume", flow_id]).exit_code == 0


@pytest.mark.parametrize("extra", [[], ["--json"]])
def test_ask_at_the_limit_starts_no_agent(tmp_path, monkeypatch, extra):
    started = tmp_path / "started"
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("ATELIER_HARNESSES", json.dumps({
        "fake": [sys.executable, "-c", f"open({str(started)!r}, 'w')"],
    }))
    monkeypatch.setenv(DELEGATION_DEPTH_ENV, str(MAX_DELEGATION_DEPTH))
    result = CliRunner().invoke(app, ["ask", "hi", "-p", str(tmp_path), "--harness", "fake", *extra])
    assert result.exit_code == 1, result.output
    assert "delegation limit reached" in " ".join(result.output.split())
    assert not started.exists()
    if extra:
        assert json.loads(result.stderr)["error"]["code"] == "delegation_limit"


async def test_a_run_grouped_under_another_flow_is_counted(tmp_path, monkeypatch):
    """A step's own command can record its runs under the flow that called it."""
    monkeypatch.chdir(tmp_path)
    _write(tmp_path, "one", "echo hi")
    atelier = Atelier()
    parent = await atelier.run_conduit("one", {})
    monkeypatch.setenv(DELEGATION_DEPTH_ENV, str(MAX_DELEGATION_DEPTH))
    with pytest.raises(DelegationLimitError):
        await atelier.engine.run(
            atelier.store.read_conduit("one"), {}, working_dir=tmp_path, parent_flow_id=parent,
        )
