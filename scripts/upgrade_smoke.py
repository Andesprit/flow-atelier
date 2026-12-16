"""Use the previous public CLI and a candidate with an isolated, disposable user profile."""

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def test_upgrade(stable: Path, candidate: Path, root: Path):
    home, project, tools = root / "home", root / "project", root / "bin"
    for folder in (home, project, tools):
        folder.mkdir()
    paths = [str(tools), "/usr/bin", "/bin"]
    if os.name == "nt":
        paths = [str(tools), os.environ["SYSTEMROOT"] + r"\System32"]
        bash = Path(shutil.which("bash") or "").resolve(strict=True)
        paths.append(str(bash.parent))
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper() in {"SYSTEMROOT", "COMSPEC", "PATHEXT", "TMP", "TEMP", "WINDIR"}
    }
    env.update(
        PATH=os.pathsep.join(paths),
        HOME=str(home),
        USERPROFILE=str(home),
        ATELIER_GLOBAL_ATELIER_DIR=str(home / ".atelier"),
        ATELIER_NO_UPDATE_CHECK="1",
        PYTHONUTF8="1",
        NO_COLOR="1",
        COLUMNS="180",
    )

    def cli(binary, *args):
        p = subprocess.run(
            [binary, *args],
            cwd=project,
            env=env,
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=120,
            stdin=subprocess.DEVNULL,
        )
        if p.returncode:
            raise RuntimeError(f"{args} failed\n{p.stdout}\n{p.stderr}")
        return p.stdout + p.stderr

    assert "0.14.1" in cli(stable, "--version")
    assert "0.15.0" in cli(candidate, "--version")
    conf = project / ".atelier"
    starter = conf / "conduits"
    cli(stable, "init")
    assert (starter / "hello/conduit.yaml").exists()
    assert not (starter / "pair").exists()
    # Model an installed agent for starter discovery only. No calls to providers.
    shim = tools / ("codex.cmd" if os.name == "nt" else "codex")
    shim.write_text("@exit /b 1\n" if os.name == "nt" else "#!/bin/sh\nexit 1\n")
    shim.chmod(0o755)
    cli(stable, "init")
    stock, custom = [starter / name / "conduit.yaml" for name in ("pair", "explain")]
    prior = stock.read_bytes()
    edited = b"# my adjustment\n" + custom.read_bytes()
    custom.write_bytes(edited)
    result = cli(stable, "run", "hello", "--input", "name=world")
    flow = re.search(r"[0-9]{8}_[a-z0-9]+_hello", result)[0]
    assert "hello world" in cli(stable, "outputs", flow).lower()
    legacy = conf / "flows" / flow
    assert legacy.exists()
    report = cli(candidate, "init")
    assert "upgraded" in report and "warning" in report and "writable agent tasks" in report
    assert b"permissions: read-only" in stock.read_bytes()
    assert stock.read_bytes().replace(b"    permissions: read-only\n", b"") == prior
    assert custom.read_bytes() == edited
    print("PASS stock upgraded, custom preserved, writable warning")
    assert "hello world" in cli(candidate, "outputs", flow).lower()
    assert flow in cli(candidate, "migrate", "runs", "--dry-run")
    assert legacy.exists()
    migration = cli(candidate, "migrate", "runs")
    archive = conf / "migrated-runs" / flow
    assert archive.exists() and not legacy.exists(), migration
    assert "hello world" in cli(candidate, "outputs", flow).lower()
    # A restored copy, never a move or overwrite of a user's actual history.
    shutil.copytree(archive, legacy)
    assert "hello world" in cli(stable, "outputs", flow).lower()
    print("PASS preview, migration, and fresh legacy restore from the kept archive")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="atelier upgrade ") as scratch:
        test_upgrade(
            Path(sys.argv[1]).resolve(strict=True),
            Path(sys.argv[2]).resolve(strict=True),
            Path(scratch),
        )
