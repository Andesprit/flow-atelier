"""CLI tests for `atelier add` — install a package from a local path."""
from __future__ import annotations

import builtins
import json
import os

import pytest
from typer.testing import CliRunner

from flow_atelier.cli import app

CONDUIT_YAML = """
name: demo
description: demo
tasks:
  - go:
      description: go
      task: "echo hi"
      tool: tool:bash
      depends_on: []
"""

MANIFEST_YAML = """
name: demo-pkg
version: 1
conduits:
  - demo
skills:
  - idea
"""


@pytest.fixture
def env(tmp_path, monkeypatch):
    """Isolated HOME + atelier dirs and a local package source.

    :param tmp_path: pytest temp directory fixture.
    :param monkeypatch: pytest monkeypatch fixture.
    """
    home = tmp_path / "home"
    home.mkdir()
    global_dir = tmp_path / "global"
    (global_dir / "conduits").mkdir(parents=True)
    proj = tmp_path / "proj"
    (proj / ".atelier" / "conduits").mkdir(parents=True)
    monkeypatch.chdir(proj)
    for k in list(os.environ):
        if k.startswith("ATELIER_"):
            monkeypatch.delenv(k, raising=False)
    # Redirect Path.home() on both POSIX (HOME) and Windows (USERPROFILE) so the
    # "no skills written" assertions check an isolated home, never the real one.
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("ATELIER_GLOBAL_ATELIER_DIR", str(global_dir))
    monkeypatch.setenv("ATELIER_NO_UPDATE_CHECK", "1")

    pkg = tmp_path / "pkgsrc"
    conduit = pkg / ".atelier" / "conduits" / "demo"
    conduit.mkdir(parents=True)
    (conduit / "conduit.yaml").write_text(CONDUIT_YAML)
    skill = pkg / "skills" / "idea"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("# idea\n")
    (pkg / "atelier-package.yaml").write_text(MANIFEST_YAML)

    return {"home": home, "global": global_dir, "proj": proj, "pkg": pkg}


def test_add_installs_conduit_and_lockfile(env):
    """`add <local>` populates the conduit + installed.json, ignoring skills."""
    result = CliRunner().invoke(app, ["install", str(env["pkg"])])
    assert result.exit_code == 0, result.output
    assert (env["global"] / "conduits" / "demo" / "conduit.yaml").exists()
    # The manifest's `skills:` key is ignored: nothing is copied to the user.
    assert not (env["home"] / ".claude" / "skills" / "idea").exists()
    assert not (env["home"] / ".agents" / "skills" / "idea").exists()
    lock = json.loads((env["global"] / "installed.json").read_text())
    assert lock["demo-pkg"]["conduits"] == ["demo"]
    assert "skills" not in lock["demo-pkg"]
    assert "atelier run demo" in result.output


def test_add_project_flag_installs_into_project_store(env):
    """`add --project` installs the conduit into ./.atelier, not global."""
    result = CliRunner().invoke(app, ["install", str(env["pkg"]), "--project"])
    assert result.exit_code == 0, result.output
    assert (env["proj"] / ".atelier" / "conduits" / "demo" / "conduit.yaml").exists()
    assert not (env["global"] / "conduits" / "demo").exists()


def test_add_no_project_flag_installs_global(env):
    """`add --no-project` installs into the global store."""
    result = CliRunner().invoke(app, ["install", str(env["pkg"]), "--no-project"])
    assert result.exit_code == 0, result.output
    assert (env["global"] / "conduits" / "demo" / "conduit.yaml").exists()


def test_add_no_flag_non_tty_defaults_global_without_prompt(env):
    """No flag on a non-TTY stdin (CliRunner) installs global, no prompt shown."""
    result = CliRunner().invoke(app, ["install", str(env["pkg"])])
    assert result.exit_code == 0, result.output
    assert (env["global"] / "conduits" / "demo" / "conduit.yaml").exists()
    assert "globally" not in result.output  # interactive prompt text absent


def test_add_no_flag_tty_prompts_and_p_installs_project(env, monkeypatch):
    """No flag on a TTY prompts; answering 'p' installs into the project store."""
    import types

    # CliRunner swaps the real sys.stdin, so rebind the name the command reads.
    fake_sys = types.SimpleNamespace(stdin=types.SimpleNamespace(isatty=lambda: True))
    monkeypatch.setattr("flow_atelier.cli.commands.add.sys", fake_sys)
    monkeypatch.setattr(builtins, "input", lambda prompt="": "p")
    result = CliRunner().invoke(app, ["install", str(env["pkg"])])
    assert result.exit_code == 0, result.output
    assert (env["proj"] / ".atelier" / "conduits" / "demo" / "conduit.yaml").exists()
    assert not (env["global"] / "conduits" / "demo").exists()


def test_prompt_scope_resolves_answers_and_reasks(monkeypatch):
    """g/empty -> global (False), p -> project (True); invalid input re-asks."""
    from flow_atelier.cli.commands.add import _prompt_scope

    answers = iter(["", "g", "x", "p"])
    monkeypatch.setattr(builtins, "input", lambda prompt="": next(answers))
    assert _prompt_scope() is False  # empty -> global
    assert _prompt_scope() is False  # g -> global
    assert _prompt_scope() is True  # x (re-ask) then p -> project


def test_add_collision_skips_without_force_exit_zero(env):
    """A second `add` skips the existing skill, warns, and exits 0."""
    assert CliRunner().invoke(app, ["install", str(env["pkg"])]).exit_code == 0
    result = CliRunner().invoke(app, ["install", str(env["pkg"])])
    assert result.exit_code == 0, result.output
    assert "~" in result.output  # skipped marker
    assert "skipped" in result.output


def test_add_force_overwrites(env):
    """`add --force` overwrites an existing conduit."""
    assert CliRunner().invoke(app, ["install", str(env["pkg"])]).exit_code == 0
    installed = env["global"] / "conduits" / "demo" / "conduit.yaml"
    installed.write_text("# clobbered\n")
    result = CliRunner().invoke(app, ["install", str(env["pkg"]), "--force"])
    assert result.exit_code == 0, result.output
    assert installed.read_text() == CONDUIT_YAML


def test_remove_deletes_recorded_dirs(env):
    """`remove` deletes exactly the recorded conduit dir."""
    assert CliRunner().invoke(app, ["install", str(env["pkg"])]).exit_code == 0
    result = CliRunner().invoke(app, ["uninstall", "demo-pkg"])
    assert result.exit_code == 0, result.output
    assert not (env["global"] / "conduits" / "demo").exists()
    assert json.loads((env["global"] / "installed.json").read_text()) == {}


def test_remove_unknown_package_errors(env):
    """Removing an unknown package exits 1 with a clear message."""
    result = CliRunner().invoke(app, ["uninstall", "nope"])
    assert result.exit_code == 1
    assert "not installed" in result.output
    assert "Traceback" not in result.output


def test_update_force_propagates_source_change(env):
    """`update --force` re-installs and propagates a changed source file."""
    assert CliRunner().invoke(app, ["install", str(env["pkg"])]).exit_code == 0
    # modify the source conduit
    (env["pkg"] / ".atelier" / "conduits" / "demo" / "conduit.yaml").write_text(
        CONDUIT_YAML.replace("echo hi", "echo CHANGED")
    )
    result = CliRunner().invoke(app, ["update", "demo-pkg", "--force"])
    assert result.exit_code == 0, result.output
    installed = (
        env["global"] / "conduits" / "demo" / "conduit.yaml"
    ).read_text()
    assert "echo CHANGED" in installed


def test_update_without_force_preserves_lockfile_ownership(env):
    """`update` without --force keeps conduits owned in the lockfile."""
    assert CliRunner().invoke(app, ["install", str(env["pkg"])]).exit_code == 0
    assert CliRunner().invoke(app, ["update", "demo-pkg"]).exit_code == 0
    lock = json.loads((env["global"] / "installed.json").read_text())
    assert lock["demo-pkg"]["conduits"] == ["demo"]


def test_update_unknown_package_errors(env):
    """Updating an unknown package exits 1 referencing `atelier add`."""
    result = CliRunner().invoke(app, ["update", "nope"])
    assert result.exit_code == 1
    assert "not installed" in result.output
    assert "atelier add" in result.output


def test_add_and_remove_aliases_still_work(env):
    """`add` and `remove` stay as hidden aliases of `install` and `uninstall`."""
    assert CliRunner().invoke(app, ["add", str(env["pkg"]), "--no-project"]).exit_code == 0
    result = CliRunner().invoke(app, ["remove", "demo-pkg"])
    assert result.exit_code == 0, result.output
    assert "│ add " not in CliRunner().invoke(app, ["--help"]).output


# ---------------------------------------------------- project-scoped ownership


def _project(tmp_path, monkeypatch, name, own=False):
    """Create a project, enter it, and optionally write a hand-made `demo` there."""
    proj = tmp_path / name
    (proj / ".atelier" / "conduits").mkdir(parents=True, exist_ok=True)
    demo = proj / ".atelier" / "conduits" / "demo" / "conduit.yaml"
    if own:
        demo.parent.mkdir()
        demo.write_text(CONDUIT_YAML.replace("echo hi", "echo MINE"))
    monkeypatch.chdir(proj)
    return demo


def _atelier(*args):
    return CliRunner().invoke(app, list(args))


def test_uninstall_leaves_another_projects_own_conduit(env, tmp_path, monkeypatch):
    """Uninstalling from a project that did not install the package deletes nothing."""
    installed = _project(tmp_path, monkeypatch, "a")
    assert _atelier("install", str(env["pkg"]), "--project").exit_code == 0
    mine = _project(tmp_path, monkeypatch, "b", own=True)
    result = _atelier("uninstall", "demo-pkg")
    assert result.exit_code == 1, result.output
    assert str(tmp_path / "a") in result.output.replace("\n", "")
    assert "MINE" in mine.read_text()
    assert installed.exists()
    monkeypatch.chdir(tmp_path / "a")
    assert _atelier("uninstall", "demo-pkg").exit_code == 0
    assert not installed.exists()


def test_update_force_leaves_another_projects_own_conduit(env, tmp_path, monkeypatch):
    """Updating from a project that did not install the package writes nothing there."""
    _project(tmp_path, monkeypatch, "a")
    assert _atelier("install", str(env["pkg"]), "--project").exit_code == 0
    mine = _project(tmp_path, monkeypatch, "b", own=True)
    result = _atelier("update", "demo-pkg", "--force")
    assert result.exit_code == 1, result.output
    assert "MINE" in mine.read_text()


def test_same_package_in_two_projects_is_owned_separately(env, tmp_path, monkeypatch):
    """Two project installs keep two records; each project removes only its own."""
    a = _project(tmp_path, monkeypatch, "a")
    assert _atelier("install", str(env["pkg"]), "--project").exit_code == 0
    b = _project(tmp_path, monkeypatch, "b")
    assert _atelier("install", str(env["pkg"]), "--project").exit_code == 0
    monkeypatch.chdir(tmp_path / "a")
    assert _atelier("uninstall", "demo-pkg").exit_code == 0
    assert not a.exists() and b.exists()
    monkeypatch.chdir(tmp_path / "b")
    assert _atelier("update", "demo-pkg", "--force").exit_code == 0
    assert _atelier("uninstall", "demo-pkg").exit_code == 0
    assert not b.exists()
    assert json.loads((env["global"] / "installed.json").read_text()) == {}


def test_project_and_global_installs_of_one_package(env, tmp_path, monkeypatch):
    """The project install goes first; the global one is untouched by it."""
    everywhere = env["global"] / "conduits" / "demo"
    assert _atelier("install", str(env["pkg"]), "--no-project").exit_code == 0
    a = _project(tmp_path, monkeypatch, "a")
    assert _atelier("install", str(env["pkg"]), "--project").exit_code == 0
    result = _atelier("uninstall", "demo-pkg")
    assert result.exit_code == 0, result.output
    assert str(a.parents[1]) in result.output.replace("\n", "")
    assert not a.exists() and everywhere.exists()
    assert _atelier("uninstall", "demo-pkg").exit_code == 0
    assert not everywhere.exists()


def _legacy_record(env, **extra):
    (env["global"] / "installed.json").write_text(json.dumps({"demo-pkg": {
        "source": str(env["pkg"]), "ref": "", "conduits": ["demo"],
        "scope": "project", **extra,
    }}))


@pytest.mark.parametrize("command", [["uninstall"], ["update", "--force"]])
def test_record_without_a_project_is_refused(env, tmp_path, monkeypatch, command):
    """A 0.14 project record does not say which project, so nothing is touched."""
    _legacy_record(env)
    mine = _project(tmp_path, monkeypatch, "b", own=True)
    result = _atelier(command[0], "demo-pkg", *command[1:])
    assert result.exit_code == 1, result.output
    assert "--project --force" in " ".join(result.output.split())
    assert "MINE" in mine.read_text()


def test_reinstall_replaces_a_record_without_a_project(env, tmp_path, monkeypatch):
    """The command the refusal prints gives the project its own record."""
    _legacy_record(env)
    a = _project(tmp_path, monkeypatch, "a", own=True)
    assert _atelier("install", str(env["pkg"]), "--project", "--force").exit_code == 0
    assert _atelier("uninstall", "demo-pkg").exit_code == 0
    assert not a.exists()
    assert json.loads((env["global"] / "installed.json").read_text()) == {}


def test_install_elsewhere_keeps_a_record_without_a_project(env, tmp_path, monkeypatch):
    """Another project's install must not drop the record the first one still needs."""
    _legacy_record(env, ref="v 1")
    _project(tmp_path, monkeypatch, "b")
    assert _atelier("install", str(env["pkg"]), "--project").exit_code == 0
    _project(tmp_path, monkeypatch, "a", own=True)
    result = _atelier("uninstall", "demo-pkg")
    assert result.exit_code == 1, result.output
    assert "--project --force --ref 'v 1'" in " ".join(result.output.split())


def test_record_under_the_plain_name_with_a_project(env, tmp_path, monkeypatch):
    """A record that names its project works there and nowhere else."""
    a = _project(tmp_path, monkeypatch, "a", own=True)
    _legacy_record(env, root=str(a.parents[1].resolve()))
    mine = _project(tmp_path, monkeypatch, "b", own=True)
    assert _atelier("uninstall", "demo-pkg").exit_code == 1
    assert mine.exists()
    monkeypatch.chdir(tmp_path / "a")
    assert _atelier("uninstall", "demo-pkg").exit_code == 0
    assert not a.exists()


def test_global_record_from_before_still_works(env, tmp_path, monkeypatch):
    """A 0.14 global record has no root and needs none."""
    assert _atelier("install", str(env["pkg"]), "--no-project").exit_code == 0
    lock = env["global"] / "installed.json"
    data = json.loads(lock.read_text())
    del data["demo-pkg"]["root"]
    lock.write_text(json.dumps(data))
    mine = _project(tmp_path, monkeypatch, "b", own=True)
    assert _atelier("update", "demo-pkg", "--force").exit_code == 0
    assert _atelier("uninstall", "demo-pkg").exit_code == 0
    assert not (env["global"] / "conduits" / "demo").exists()
    assert "MINE" in mine.read_text()
