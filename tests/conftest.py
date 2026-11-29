"""Global pytest configuration.

Fails the run immediately if any required env var is missing, so tests
don't die halfway with cryptic errors. Add new settings here as they
become genuinely required.
"""
from __future__ import annotations

import os
from pathlib import Path

import pytest

REQUIRED_ENV_VARS: list[str] = []


def pytest_configure(config: pytest.Config) -> None:
    """Abort collection if any required env var is missing.

    :param config: pytest config (unused)
    :returns: None
    """
    missing = [name for name in REQUIRED_ENV_VARS if not os.environ.get(name)]
    if missing:
        pytest.exit(f"missing required env vars: {missing}", returncode=2)


@pytest.fixture(autouse=True)
def _isolate_global_atelier_dir(tmp_path_factory, monkeypatch, request):
    """Point the global atelier dir at a throwaway tmp path for every test.

    Prevents tests from reading or writing the real ``~/.atelier``.

    :param tmp_path_factory: pytest tmp_path_factory fixture.
    :param monkeypatch: pytest monkeypatch fixture.
    """
    home = tmp_path_factory.mktemp("atelier_home")
    global_dir = home / ".atelier"
    global_dir.mkdir()
    if request.node.get_closest_marker("live") is None:
        for key in ("CODEX_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"):
            monkeypatch.delenv(key, raising=False)
        monkeypatch.setenv("HOME", str(home))
        monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(global_dir))
    monkeypatch.setenv("ATELIER_NO_UPDATE_CHECK", "1")
    # The suite may itself be running inside an Atelier run.
    monkeypatch.delenv("ATELIER_DELEGATION_DEPTH", raising=False)
    yield Path(global_dir)
