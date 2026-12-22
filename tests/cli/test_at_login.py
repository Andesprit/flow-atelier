"""The server that starts at login: what it runs, what it knows, and whose place it takes."""
from __future__ import annotations

import os
import plistlib
import signal
import socket
import subprocess
import sys
import time

import httpx
import pytest
from typer.testing import CliRunner

from flow_atelier.cli.main import app
from flow_atelier.services import at_login
from flow_atelier.services.scheduler.service import Launchd, ServiceError, Systemd
from tests._shell import CLI
from tests.cli.test_schedule_service import FakeLaunchctl

posix = pytest.mark.skipif(os.name == "nt", reason="reads a POSIX shell")


class Recorded(FakeLaunchctl):
    """A launchd that also keeps what it was asked."""

    def __init__(self) -> None:
        self.calls: list[str] = []

    def __call__(self, argv):
        self.calls.append(argv[1])
        return super().__call__(argv)


@pytest.fixture
def launchd(tmp_path, monkeypatch):
    """Put a fake service manager in the place of the real one."""
    manager = Recorded()
    agent = Launchd(tmp_path / "home", manager, uid=501, kind="server")
    monkeypatch.setattr(at_login, "login_service", lambda kind: agent)
    monkeypatch.setattr("flow_atelier.cli.commands.service.login_service", lambda kind: agent)
    agent.manager = manager
    return agent


def test_install_status_and_uninstall(launchd, tmp_path, monkeypatch):
    store = tmp_path / "global"
    monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(store))
    monkeypatch.setenv("PATH", "/agents/bin:/usr/bin")
    monkeypatch.setenv("LANG", "es_CO.UTF-8")
    monkeypatch.setenv("SECRET_TOKEN", "x")
    monkeypatch.chdir(tmp_path)
    runner = CliRunner()

    done = runner.invoke(app, ["service", "install", "--port", "8123"])
    assert done.exit_code == 0, done.output
    plist = plistlib.loads(launchd.definition.read_bytes())
    assert plist["Label"] == "com.andesprit.atelier.server"
    assert plist["ProgramArguments"][-7:] == [
        "serve", "--port", "8123", "--at-login", str(tmp_path.resolve()),
        "--global-atelier-dir", str(store.resolve())]
    assert plist["EnvironmentVariables"] == {"PATH": "/agents/bin:/usr/bin", "LANG": "es_CO.UTF-8"}
    assert "Open http://127.0.0.1:8123" in done.stdout
    assert "Login service: running (pid 99)" in done.stdout
    assert f"Logs: {store.resolve() / 'server.log'}" in done.stdout

    assert "no longer starts" in runner.invoke(app, ["service", "uninstall"]).stdout
    assert not launchd.definition.exists() and not launchd.manager.loaded
    assert "not installed" in runner.invoke(app, ["service", "status"]).stdout
    assert "was not set" in runner.invoke(app, ["service", "uninstall"]).stdout


def test_a_refusal_is_said_without_a_traceback(monkeypatch):
    def refuse(kind):
        raise ServiceError("supported on macOS, Linux and Windows")

    monkeypatch.setattr(at_login, "login_service", refuse)
    monkeypatch.setattr("flow_atelier.cli.commands.service.login_service", refuse)
    for command in ("install", "status", "uninstall"):
        result = CliRunner().invoke(app, ["service", command])
        assert result.exit_code == 1 and "supported on" in result.stderr


def test_the_server_that_the_service_runs_never_stops_itself(launchd, tmp_path):
    """Its own page has the switch, so turning it either way must leave it running."""
    this = at_login.AtLogin(tmp_path / "store", tmp_path)
    this.turn_on()
    assert launchd.manager.calls == ["bootout", "bootstrap"]
    this.running = True
    launchd.manager.calls.clear()
    assert this.turn_off() is True
    assert not this.on and launchd.manager.loaded
    this.turn_on()
    assert this.on and "bootout" not in launchd.manager.calls


def test_a_systemd_unit_goes_without_stopping_it(tmp_path):
    calls = []

    def run(argv):
        calls.append(argv[2:])
        return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

    unit = Systemd(tmp_path, run, kind="server")
    unit.install(["atelier"], {}, tmp_path, start=False)
    unit.uninstall(stop=False)
    name = "atelier-server.service"
    assert calls == [["daemon-reload"], ["enable", name], ["disable", name], ["daemon-reload"]]


@posix
def test_the_shells_own_setup_is_read(tmp_path, monkeypatch):
    shell = tmp_path / "shell"
    shell.write_text('#!/bin/sh\necho Welcome\nexport KEY="two\nlines" PATH="/more:$PATH"\n'
                     'cd /\nexec /bin/sh -c "$4"\n')
    shell.chmod(0o755)
    found = at_login.shell_environment(str(shell))
    assert found["KEY"] == "two\nlines"
    assert found["PATH"] == f"/more:{os.environ['PATH']}"
    assert "PWD" not in found

    shell.write_text("#!/bin/sh\nexit 1\n")
    assert at_login.shell_environment(str(shell)) == {}
    monkeypatch.setattr(at_login, "SHELL_SECONDS", 0.2)
    shell.write_text("#!/bin/sh\nexec sleep 30\n")
    assert at_login.shell_environment(str(shell)) == {}


@posix
def test_it_waits_for_the_port_and_goes_on_in_its_place(tmp_path):
    with socket.create_server(("127.0.0.1", 0)) as free:
        port = free.getsockname()[1]
    first, second = tmp_path / "first", tmp_path / "second"
    for folder in (first, second):
        folder.mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith("ATELIER_")} | {
        "HOME": str(tmp_path), "SHELL": "/bin/sh", "ATELIER_NO_UPDATE_CHECK": "1", "NO_COLOR": "1"}
    page = httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=10)
    started = []

    def start(name, folder, *more):
        log = (tmp_path / f"{name}.log").open("w")
        started.append(subprocess.Popen(
            [sys.executable, "-u", "-c", CLI, "serve", "--port", str(port), "--no-scheduler", *more],
            cwd=folder, env=env, stdout=log, stderr=log))
        return started[-1]

    def until(ready):
        deadline = time.monotonic() + 60
        while not ready():
            assert time.monotonic() < deadline, [p.read_text() for p in tmp_path.glob("*.log")]
            time.sleep(0.1)

    def folders():
        try:
            return {s["path"] for s in page.get("/work/spaces").json()["spaces"]}
        except httpx.TransportError:
            return None

    try:
        terminal = start("terminal", first)
        until(folders)
        waiting = start("login", tmp_path, "--at-login", str(second),
                        "--global-atelier-dir", str(tmp_path / "global"))
        until(lambda: "Waiting to go on" in (tmp_path / "login.log").read_text())
        # Another one from a terminal says where Atelier is, and has its folder listed there.
        third = tmp_path / "third"
        third.mkdir()
        assert start("third", third).wait(30) == 1
        assert "Atelier already runs at" in (tmp_path / "third.log").read_text()
        assert folders() == {str(first.resolve()), str(third.resolve())}

        terminal.send_signal(signal.SIGINT)
        terminal.wait(20)
        until(folders)
        assert folders() == {str(second.resolve())}
        assert waiting.poll() is None
        assert (tmp_path / "global" / "chats" / "open.lock").exists()
    finally:
        for one in started:
            one.kill()
            one.wait()
