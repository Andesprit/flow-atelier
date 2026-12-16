"""Exercise login definitions with isolated homes and fake OS service managers."""

import plistlib

import pytest
from typer.testing import CliRunner

from flow_atelier.cli import app
from flow_atelier.services.runner.local import Local
from flow_atelier.services.scheduler.service import Launchd, scheduler_service
from flow_atelier.services.store.events import file_lock
from tests.runner.plane import Plane
from tests.services.scheduler.test_service import FakeManager


@pytest.mark.parametrize("platform", ["darwin", "linux"])
def test_service_install_has_no_tokens_and_does_not_touch_scheduler(
    tmp_path, monkeypatch, platform,
):
    user = tmp_path / "global home"
    monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(user))
    monkeypatch.setenv("SECRET_KEY", "do-not-persist")
    plane = Plane()
    local = Local(user)
    local.pair(plane, plane.invite("one"))
    target = "gui/501/com.andesprit.atelier.runner"
    fake = FakeManager({
        ("launchctl", "print", target): [(113, "absent")],
        ("launchctl", "bootout", target): [(113, "absent"), (113, "absent")],
    })
    service = (Launchd(tmp_path, fake, uid=501, runner=True) if platform == "darwin" else
               scheduler_service(platform, {}, tmp_path, fake, runner=True))
    monkeypatch.setattr("flow_atelier.cli.commands.runner.scheduler_service",
                        lambda runner: service)

    def invoke(command):
        return CliRunner().invoke(app, ["runner", "service", command])

    result = invoke("install")
    assert result.exit_code == 0, result.exception
    raw = service.definition.read_bytes()
    assert b"do-not-persist" not in raw and local.identity()["token"].encode() not in raw
    if platform == "darwin":
        plist = plistlib.loads(raw)
        assert plist["ProgramArguments"][-4:] == [
            "runner", "start", "--global-atelier-dir", str(user.resolve()),
        ]
        assert plist["Label"] == "com.andesprit.atelier.runner"
        assert plist["StandardErrorPath"].endswith("runner.log")
    else:
        assert b'"runner" "start" "--global-atelier-dir"' in raw
        assert service.definition.name == "atelier-runner.service"
    assert "runner" in invoke("status").output
    with file_lock(local.root / "execution.lock", wait=False):
        assert invoke("uninstall").exit_code != 0
    assert service.definition.exists()
    assert invoke("uninstall").exit_code == 0
    assert not service.definition.exists()
    assert local.identity() and all("scheduler" not in str(c) for c in fake.calls)


def test_runner_task_uses_distinct_name_and_log(tmp_path):
    manager = scheduler_service("win32", {"USERNAME": "test"}, tmp_path, runner=True)
    assert manager.definition == "Flow Atelier Runner"
    xml = manager.task_xml(["atelier", "runner", "start"], tmp_path)
    assert "runner.log" in xml and "runner start" in xml and "scheduler.log" not in xml
