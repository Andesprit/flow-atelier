"""Local configuration and outbound runner loop."""

import asyncio
import os
import sys
from datetime import UTC, datetime
from pathlib import Path

import typer

from flow_atelier.cli.main import AtelierTyper, app
from flow_atelier.cli.updater import service_executable
from flow_atelier.core.settings import AtelierSettings
from flow_atelier.services.runner.client import Client
from flow_atelier.services.runner.local import Local
from flow_atelier.services.runner.worker import Worker
from flow_atelier.services.scheduler.service import (
    ServiceError,
    scheduler_service,
    service_environment,
)
from flow_atelier.services.store.events import file_lock

runner = AtelierTyper(help="Pair and run an outbound worker.", no_args_is_help=True)
app.add_typer(runner, name="runner")


def _local() -> Local:
    return Local(AtelierSettings().global_atelier_dir)


@runner.command()
def connect(
    origin: str = "https://flow-atelier-remote.andesprit.com",
    computer: str | None = None,
    job: str | None = None,
):
    """Guided pairing, sample, project check and restart. Use --job to check local history."""
    from flow_atelier.services.runner.setup import connect as guided

    try:
        guided(origin, computer=computer, job=job)
    except (OSError, ValueError) as error:
        raise typer.BadParameter(str(error)) from None


@runner.command()
def pair(origin: str):
    """Pair with an HTTPS control plane using a single-use invitation."""
    from flow_atelier.services.runner.setup import read_pairing_code

    try:
        token = read_pairing_code()
        local = _local()
        local.pair(Client(origin, local.root), token)
    except PermissionError:
        raise typer.BadParameter("Pairing refused. Check access and use a new code.") from None
    except (OSError, ValueError) as error:
        raise typer.BadParameter(str(error)) from None


@runner.command()
def expose(path: Path, label: str):
    """Register a local folder and print its opaque ID."""
    typer.echo(_local().expose(path, label))


@runner.command()
def check(
    conduit: str, path: Path = typer.Option(Path(".")), label: str = "My project",
    public_name: str | None = None,
):
    """Check a local bundle before pairing. No work is run or approved."""
    try:
        lines = _local().check(path, conduit, label, public_name)
    except (ValueError, OSError) as error:
        raise typer.BadParameter(str(error)) from None
    for line in lines:
        typer.echo(line)
    typer.echo("Eligible for Remote. Review the files and local permissions before approving.")


@runner.command()
def sample():
    """Create build-report in a new scratch project. No remote approval is granted."""
    from flow_atelier.services.runner.setup import make_sample

    project = Path.cwd()
    if (project / ".atelier").exists() or (project / ".atelier").is_symlink():
        raise typer.BadParameter("Choose a new directory without .atelier.")
    make_sample(project)
    typer.echo("Each run appends a timestamp to report.txt in this directory.")


@runner.command()
def project_check(path: Path = typer.Option(Path("."))):
    """Install a small reviewable project check without running or approving it."""
    from flow_atelier.services.runner.project_check import install

    try:
        bundle = install(path)
    except (ValueError, OSError) as error:
        raise typer.BadParameter(str(error)) from None
    typer.echo(f"Review {bundle} then run atelier runner check project-check in that project.")
    typer.echo("Runs write .atelier/project-check.txt. The report stays on this computer.")


@runner.command()
def approve(
    folder: str, conduit: str, yes: bool = typer.Option(False, "--yes"),
    public_name: str | None = None,
):
    """Approve the current recipe and its bundled dependencies in one folder."""
    local = _local()

    def review(lines: list[str]) -> None:
        for line in lines:
            typer.echo(line)
        if not yes:
            typer.confirm("Approve this digest?", default=False, abort=True)

    local.approve(folder, conduit, review, alias=public_name)
    for warning in local.advertisement_warnings(folder):
        typer.echo(f"Warning: {warning}", err=True)


@runner.command()
def folders():
    """List local folder IDs, labels, paths, and approved conduit digests."""
    for row in _local().folders():
        approval = f"{row['name']} {row['digest'][:12]}" if row["name"] else "(no approvals)"
        if row["alias"]:
            approval += f" (public name {row['alias']})"
        typer.echo(f"{row['id']}  {row['label']}  {ascii(row['path'])}  {approval}")


@runner.command()
def revoke(folder: str, conduit: str | None = typer.Argument(None)):
    """Withdraw approval for a conduit or all conduits in a folder."""
    _local().revoke(folder, conduit)


@runner.command()
def unexpose(folder: str):
    """Remove a folder registration and its approvals."""
    _local().unexpose(folder)


@runner.command()
def unpair():
    """Forget this identity, its folder registrations, and its pending records."""
    _local().unpair()


@runner.command()
def status():
    """Show online state and the last acknowledged heartbeat (UTC)."""
    local = _local()
    online, last_ack = local.status()
    when = datetime.fromtimestamp(last_ack, UTC).isoformat() if last_ack is not None else "never"
    state = "online" if online else "offline"
    typer.echo(f"{local.identity()['id']} {state}  last heartbeat {when}")

    with local.db() as db:
        error, withheld = db.execute("SELECT last_error,withheld FROM runner_state").fetchone()
        if withheld:
            typer.echo(f"Task names withheld by privacy filter: {withheld}")
        if error:
            typer.echo(f"Last error: {error}")
        for row in db.execute("SELECT job,reason FROM jobs WHERE state='refused' "
                              "ORDER BY rowid DESC LIMIT 5"):
            typer.echo(f"{row['job']} refused: {row['reason'] or 'reason unavailable'}")


@runner.command()
def start(
    global_atelier_dir: Path | None = typer.Option(None, "--global-atelier-dir", hidden=True),
    log_file: Path | None = typer.Option(None, "--log-file", hidden=True),
):
    """Poll for work and publish heartbeats until interrupted."""
    local = Local(global_atelier_dir) if global_atelier_dir else _local()
    if log_file:
        sys.stdout = sys.stderr = log_file.open("a", encoding="utf-8", buffering=1)
    client = Client(local.identity()["origin"], local.root)
    for warning in local.advertisement_warnings():
        typer.echo(f"Warning: {warning}", err=True)
    try:
        asyncio.run(Worker(local, client).serve())
    except PermissionError:
        if global_atelier_dir:
            typer.echo("Runner disconnected. Pair again before restarting.", err=True)
            return
        raise typer.BadParameter("runner identity revoked or refused") from None


service = AtelierTyper(help="Optionally run this computer at login.", no_args_is_help=True)
runner.add_typer(service, name="service")


def _change_service(install: bool) -> None:
    local = _local()
    try:
        manager = scheduler_service(runner=True)
        with file_lock(local.root / "execution.lock", wait=False) as idle:
            if not idle:
                raise ServiceError("Wait for the current job to finish first.")
            if not install:
                removed = manager.uninstall()
                typer.echo("Runner service removed" if removed else "Runner service absent")
                return
            local.identity()
            if not manager.status().running:
                with file_lock(local.root / "poll.lock", wait=False) as stopped:
                    if not stopped:
                        raise ServiceError("Stop the foreground runner first.")
            argv = [service_executable()]
            if not getattr(sys, "frozen", False):
                argv.extend(["-I", "-m", "flow_atelier.main"])
            argv.extend(["runner", "start", "--global-atelier-dir", str(local.user_dir)])
            manager.install(argv, service_environment(os.environ), local.root)
            typer.echo("Runner service installed. " + manager.install_note)
            typer.echo("Logs: " + manager.log_hint(local.root))
    except (OSError, ServiceError, ValueError) as exc:
        raise typer.BadParameter(str(exc)) from None


@service.command("install")
def service_install():
    """Start this paired runner at login with the current approvals."""
    _change_service(True)


@service.command("uninstall")
def service_uninstall():
    """Stop automatic startup. Keep the pairing and approvals."""
    _change_service(False)


@service.command("status")
def service_status():
    """Show the OS login service and log location."""
    try:
        manager = scheduler_service(runner=True)
        state = manager.status()
    except ServiceError as exc:
        raise typer.BadParameter(str(exc)) from None
    typer.echo("running" if state.running else "stopped" if state.installed else "not installed")
    typer.echo(str(state.definition))
    if state.installed:
        typer.echo("Logs: " + manager.log_hint(_local().root))
