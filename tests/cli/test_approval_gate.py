"""`atelier run` past a human gate with ``approval: true``, at the process boundary."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from flow_atelier.core.atelier import Atelier

CLI = [sys.executable, "-m", "flow_atelier.main"]
RECIPE = """\
name: ship
description: d
tasks:
  - name: build
    description: d
    tool: tool:bash
    task: echo built >> built
  - name: approve
    description: d
    tool: tool:hitl
    approval: true
    depends_on: [build]
    task: Ship it?
    inputs: {ok: release 1.0}
  - name: deploy
    description: d
    tool: tool:bash
    depends_on: [approve]
    task: echo shipped > deployed
"""


@pytest.fixture(autouse=True)
def project(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("ATELIER_SERVE_URL", "offline://test")
    path = Path(".atelier/conduits/ship/conduit.yaml")
    path.parent.mkdir(parents=True)
    path.write_text(RECIPE)


def atelier(*args: str, typed: str = "") -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [*CLI, *args], input=typed, capture_output=True, encoding="utf-8", timeout=60,
    )


def said(result: subprocess.CompletedProcess[str]) -> str:
    return " ".join(result.stdout.split())


@pytest.mark.parametrize("typed", ["yes\n", "Y\n"])
def test_yes_deploys(typed):
    result = atelier("run", "ship", typed=typed)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "y or yes approves" in said(result)
    assert Path("deployed").exists()


@pytest.mark.parametrize(("typed", "answer"), [
    ("no\n", "answered 'no'"), ("\n", "no answer"), ("", "no answer"),
], ids=["no", "empty", "closed"])
def test_anything_else_stops_the_run_and_every_report_says_why(typed, answer):
    result = atelier("run", "ship", typed=typed)
    assert result.returncode == 1
    assert not Path("deployed").exists()
    assert f"flow failed: task 'approve' failed: approval rejected: {answer}" in said(result)
    assert "Traceback" not in result.stdout + result.stderr

    status = json.loads(atelier("status", "latest", "--json").stdout)
    assert status["status"] == "failed"
    assert status["tasks"]["approve"]["reason"] == f"approval rejected: {answer}"
    assert "approval rejected" in said(atelier("status", "latest"))

    report = json.loads(atelier("diagnose", "latest", "--json").stdout)
    [failure] = report["failures"]
    assert (failure["task"], failure["kind"]) == ("approve", "approval_rejected")
    text = said(atelier("diagnose", "latest"))
    assert "a person did not approve this step" in text
    assert "a resume asks again" in text


def test_json_result_tells_a_rejection_from_a_crash():
    rejected = atelier("run", "ship", "--json", typed="no\n")
    assert rejected.returncode == 1
    fid, = Atelier().list_flows()
    assert json.loads(rejected.stdout) == {
        "flow_id": fid, "status": "failed", "reason": "approval_rejected",
    }
    path = Path(".atelier/conduits/ship/conduit.yaml")
    path.write_text(RECIPE.replace("echo shipped > deployed", "exit 3"))
    crashed = atelier("run", "ship", "--json", typed="yes\n")
    assert crashed.returncode == 1
    assert set(json.loads(crashed.stdout)) == {"flow_id", "status"}


def test_resume_asks_again_and_keeps_the_finished_work():
    assert atelier("run", "ship", typed="no\n").returncode == 1
    fid, = Atelier().list_flows()
    assert "ok" not in Atelier().store.read_input(fid)

    again = atelier("run", "--resume", fid)
    assert again.returncode == 1
    assert "approval rejected: no answer" in said(again)
    assert not Path("deployed").exists()

    resumed = atelier("run", "--resume", fid, typed="yes\n")
    assert resumed.returncode == 0, resumed.stdout + resumed.stderr
    assert Path("deployed").exists()
    assert Path("built").read_text().splitlines() == ["built"]


def test_a_nested_rejection_is_reported_on_the_run_that_called_it():
    path = Path(".atelier/conduits/release/conduit.yaml")
    path.parent.mkdir(parents=True)
    path.write_text(
        "name: release\ndescription: d\ntasks:\n"
        "  - name: call\n    description: d\n    tool: tool:conduit\n    task: ship\n"
    )
    result = atelier("run", "release", "--json", typed="no\n")
    assert json.loads(result.stdout)["reason"] == "approval_rejected"
    fid = json.loads(result.stdout)["flow_id"]
    report = json.loads(atelier("diagnose", fid, "--json").stdout)
    [failure] = report["failures"]
    assert (failure["task"], failure["kind"]) == ("call", "approval_rejected")
    [nested] = report["nested_failures"]
    assert nested["reason"] == "approval rejected: answered 'no'"
