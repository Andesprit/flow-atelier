"""CLI test: the demo runs with no login and stays out of the current project."""
from __future__ import annotations

import os
import re

from typer.testing import CliRunner

from flow_atelier.cli import app


def test_demo_fails_once_then_passes_and_is_marked_simulated(tmp_path, monkeypatch):
    """The real test fails, the loop retries, both reviews run, nothing lands in the cwd."""
    here = tmp_path / "project"
    here.mkdir()
    monkeypatch.chdir(here)
    # Set first, so monkeypatch restores whatever the command leaves behind.
    monkeypatch.setenv("ATELIER_ATELIER_DIR", str(here / "elsewhere"))
    monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(tmp_path / "global"))
    monkeypatch.setenv("ATELIER_NO_UPDATE_CHECK", "1")
    result = CliRunner().invoke(app, ["demo"])
    assert result.exit_code == 0, result.stdout
    out = re.sub(r"\s+", " ", result.stdout)
    assert "simulated shell scripts" in out
    assert out.index("TESTS FAILED") < out.index("TESTS PASSED")
    assert "Accept, with two follow-ups" in out
    assert out.index("Passed on retry.") < out.index("✗1")
    assert "summed task time" in out
    assert "1. [simulated agent] Correct" in out
    assert os.listdir(here) == []
