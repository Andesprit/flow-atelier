import json
import shutil
import socket
import uuid

import pytest
import yaml
from typer.testing import CliRunner

from flow_atelier.cli import app
from flow_atelier.services.runner.local import Local, PolicyError
from flow_atelier.services.runner.project_check import install
from flow_atelier.services.runner.worker import Worker
from tests.runner.plane import Plane
from tests.runner.test_registration import recipe, step


def test_reuses_resolved_registration_and_reconciles_old_ids(tmp_path):
    project = tmp_path / "project"
    local = Local(tmp_path / "state")
    recipe(project, "build", [step("tool:bash", "true")])
    fid = local.expose(project, "My project")
    local.approve(fid, "build")
    assert local.expose(project / ".atelier" / "..", "New label") == fid
    assert local.inventory()[0].label == "My project"
    other = uuid.uuid4().hex
    with local.db() as db:
        db.execute("INSERT INTO folders SELECT ?,label,path,dev,ino FROM folders", (other,))
        db.execute("INSERT INTO approvals SELECT ?,name,digest,alias,grant_id FROM approvals", (other,))
        db.execute("INSERT INTO approvals(folder,name,digest) VALUES (?,?,?)", (other, "child", "test"))
        db.execute("INSERT INTO approvals(folder,name,digest) VALUES (?,?,?)", (fid, "child", "different"))
    local = Local(local.user_dir)
    assert [f.id for f in local.inventory()] == [fid]
    assert local.inventory()[0].conduits == ["build"]
    local.revoke(fid, "build")
    assert not Local(local.user_dir).inventory()[0].conduits


def test_missing_inputs_in_every_call_and_no_approval_on_check(tmp_path, monkeypatch):
    monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(tmp_path / "user"))
    child = recipe(tmp_path, "unit", [step("tool:bash", "true")]) / "conduit.yaml"
    raw = yaml.safe_load(child.read_text())
    raw["inputs"] = {"branch": {"description": "branch to test"}}
    child.write_text(yaml.safe_dump(raw))
    recipe(tmp_path, "parent", [
        {**step("tool:conduit", "unit"), "name": "first", "inputs": {"branch": "main"}},
        {**step("tool:conduit", "unit"), "name": "second"},
    ])
    local = Local(tmp_path / "user")
    cli = CliRunner()
    for name in ("unit", "parent"):
        result = cli.invoke(app, ["runner", "check", name, "--path", str(tmp_path)])
        assert result.exit_code and "required input" in result.output
    raw["inputs"]["branch"]["default"] = "main"
    child.write_text(yaml.safe_dump(raw))
    result = cli.invoke(app, ["runner", "check", "parent", "--path", str(tmp_path)])
    assert not result.exit_code and "Eligible" in result.output
    assert local.inventory() == []
    with pytest.raises(ValueError, match="pair"):
        local.identity()


def test_unattended_grants_must_be_explicit_and_are_pinned(tmp_path):
    local = Local(tmp_path / "user")
    (local.user_dir / "settings.json").write_text('{"agent_permissions":"full"}')
    fid = local.expose(tmp_path, "Manuals")
    recipe(tmp_path, "parent", [step("tool:conduit", "child")])
    agent = step("harness:codex", "review")
    recipe(tmp_path, "child", [agent])
    with pytest.raises(PolicyError, match="explicit permissions"):
        local.approve(fid, "parent")
    recipe(tmp_path, "child", [{**agent, "permissions": "read-only"}])
    local.approve(fid, "parent")
    recipe(tmp_path, "child", [{**agent, "permissions": "full"}])
    with pytest.raises(PolicyError, match="approval"), local.snapshot(fid, "parent"):
        pytest.fail("changed grant admitted")
    recipe(tmp_path, "child", [{**agent, "interactive": True, "permissions": "full"}])
    with pytest.raises(PolicyError, match="interactive"):
        local.check(tmp_path, "parent")


async def test_filtered_public_alias_runs_without_exposing_private_name(
    tmp_path, monkeypatch, capsys
):
    plane = Plane()
    local = Local(tmp_path / "user")
    monkeypatch.setattr(socket, "gethostname", lambda: "dev")
    monkeypatch.setenv("SENSITIVE_PASS", "xy")
    (local.user_dir / "settings.json").write_text('{"agent_permissions":"full"}')
    (local.root / "redact.json").write_text(json.dumps(["secretlabel", "hiddenstep"]))
    recipe(tmp_path, "xy123", [{**step("tool:bash", "true"), "name": "hiddenstep"}])
    with pytest.raises(PolicyError, match="public-name"):
        local.check(tmp_path, "xy123")
    alias = "device-full-task-run"
    lines = local.check(tmp_path, "xy123", "secretlabel", alias)
    assert any("task name" in line for line in lines)
    assert any("project label" in line for line in lines)
    fid = local.expose(tmp_path, "secretlabel")
    local.approve(fid, "xy123", alias=alias)
    recipe(tmp_path, "two", [step("tool:bash", "true")])
    with pytest.raises(PolicyError, match="used"):
        local.approve(fid, "two", alias=alias)
    local.pair(plane, plane.invite("one"))
    local.poll(plane)
    jid = plane.enqueue("one", {local.identity()["id"]: fid}, alias)
    worker = Worker(local, plane)
    await worker.tick()
    await worker.active
    await worker.tick()
    assert plane.jobs[jid]["state"] == "completed"
    assert "withheld" in capsys.readouterr().err
    for private in ("xy123", "hiddenstep", "secretlabel"):
        assert private not in str(plane.traffic)


@pytest.mark.skipif(not shutil.which("python3"), reason="requires python3 on PATH")
async def test_real_project_report_passes_and_fails_locally(tmp_path):
    project = tmp_path / "src"
    project.mkdir()
    source = project / "app.py"
    source.write_text('raise AssertionError("project code must not run")')
    (project / ".private").mkdir()
    (project / ".private" / "ignored.py").write_text("<<<<<<< hidden")
    bundle = install(project)
    assert install(project) == bundle
    plane = Plane()
    local = Local(tmp_path / "user")
    local.check(project, "project-check")
    local.pair(plane, plane.invite("one"))
    fid = local.expose(project, "Example")
    local.approve(fid, "project-check")
    local.poll(plane)
    worker = Worker(local, plane)
    report = project / ".atelier/project-check.txt"
    for expected in ("completed", "failed"):
        jid = plane.enqueue("one", {local.identity()["id"]: fid}, "project-check")
        await worker.tick()
        await worker.active
        await worker.tick()
        assert plane.jobs[jid]["state"] == expected
        assert "Checked 1 files" in report.read_text()
        source.write_text("<<<<<<< main\nlocal\n>>>>>>> upstream\n")
    assert "line 1 has a merge marker" in report.read_text()
    assert "app.py" not in str(plane.traffic)
    (bundle / "check.py").write_text("user edit")
    with pytest.raises(ValueError, match="unchanged"):
        install(project)
    assert (bundle / "check.py").read_text() == "user edit"


def test_rejects_missing_interpreter_and_unbound_inline_input(tmp_path, monkeypatch):
    from flow_atelier.services.runner import local as registration

    local = Local(tmp_path / "user")
    folder = recipe(tmp_path, "tooling", [step("tool:bash", 'node "{{conduit_dir}}/check.js"')])
    (folder / "check.js").write_text("console.log(42)")
    which = registration.shutil.which
    monkeypatch.setattr(registration.shutil, "which", lambda exe: None if exe == "node" else which(exe))
    with pytest.raises(PolicyError, match="requires node"):
        local.check(tmp_path, "tooling")
    child = {**step("harness:codex", "check {{inputs.branch}}"), "permissions": "read-only"}
    recipe(tmp_path, "inline", [{
        "name": "nested", "description": "inline child", "tool": "tool:conduit", "tasks": [child],
    }])
    with pytest.raises(PolicyError, match="required input"):
        local.check(tmp_path, "inline")


def test_short_token_prefix_and_ordinary_task_names(monkeypatch):
    from flow_atelier.services.runner.privacy import public_name

    monkeypatch.setattr("socket.gethostname", lambda: "dev.local")
    assert public_name("sk-short", set()) is None
    assert public_name("prefix_sk-test", set()) is None
    assert public_name("task-run", set()) == "task-run"
    assert public_name("device-review", set()) == "device-review"
    assert public_name("dev-review", set()) is None


def test_guide_uses_the_actual_guided_setup_entrypoint(monkeypatch):
    from pathlib import Path
    from shlex import split

    guide = Path(__file__).resolve().parents[2] / "docs/getting-started/remote.md"
    command = next(line for line in guide.read_text().splitlines()
                   if line.startswith("atelier runner connect"))
    calls = []
    monkeypatch.setattr("flow_atelier.services.runner.setup.connect",
                        lambda origin, **kwargs: calls.append(origin))
    result = CliRunner().invoke(app, split(command)[1:])
    assert result.exit_code == 0, result.output
    assert calls == ["https://flow-atelier-remote.andesprit.com"]
