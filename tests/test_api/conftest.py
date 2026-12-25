"""A project with git, and a server whose agents follow a script."""
import contextlib
import json
import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from flow_atelier.core.atelier import Atelier
from flow_atelier.core.settings import AtelierSettings
from flow_atelier.services.api.app import FastApiServer

FAKE = Path(__file__).resolve().parents[1] / "fixtures/fake_acp_agent.py"


def git(folder, *args):
    subprocess.run(
        ["git", "-c", "user.name=T", "-c", "user.email=t@example.com", *args],
        cwd=folder, check=True, capture_output=True,
    )


def rename(client, old, new):
    """Rename a folder. Windows refuses while an idle agent runs in it, so end those first."""
    if sys.platform == "win32":
        for agent in client.app.state.workspace.agents.values():
            client.portal.call(agent.rest)
        until = time.monotonic() + 10
        while time.monotonic() < until:  # It lets go of a folder a moment after the process.
            with contextlib.suppress(PermissionError):
                return old.rename(new)
            time.sleep(0.2)
    return old.rename(new)


@pytest.fixture
def project(tmp_path):
    folder = tmp_path / "project"
    folder.mkdir()
    git(folder, "init", "-b", "main")
    git(folder, "config", "user.name", "T")
    git(folder, "config", "user.email", "t@example.com")
    # The same bytes on Windows, where a new line would become two characters.
    (folder / ".gitignore").write_text("ignored/\n.atelier/\n", newline="\n")
    (folder / "app.py").write_text("one\ntwo\n", newline="\n")
    git(folder, "add", "-A")
    git(folder, "commit", "-m", "first")
    return folder


def agent(tmp_path, **script):
    return [sys.executable, str(FAKE), "--script", json.dumps(script)]


@pytest.fixture
def serve(tmp_path, project, monkeypatch):
    """Start a server whose ``fake`` agent follows a script."""
    opened = []

    def start(**script):
        # In the environment, so that a workflow's own settings have these agents too.
        monkeypatch.setenv("ATELIER_HARNESSES", json.dumps({
            "fake": agent(tmp_path, **script),
            "other": agent(tmp_path, turns=[{"chunks": ["from the other agent"]}]),
        }))
        settings = AtelierSettings(
            atelier_dir=project / ".atelier", global_atelier_dir=tmp_path / "user",
        )
        client = TestClient(
            FastApiServer().create_app(Atelier(settings=settings)), base_url="http://localhost"
        )
        client.__enter__()
        opened.append(client)
        return client

    yield start
    for client in opened:
        client.__exit__(None, None, None)
