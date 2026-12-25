"""`atelier service`: start the server at login."""
from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import typer

from flow_atelier.cli.main import AtelierTyper, app
from flow_atelier.core.settings import AtelierSettings
from flow_atelier.services.at_login import PORT, AtLogin
from flow_atelier.services.scheduler.service import ServiceError, login_service

service = AtelierTyper(
    help="Start Atelier when you sign in to this computer, for your phone and planned messages.",
    no_args_is_help=True,
    rich_markup_mode="rich",
)
app.add_typer(service, name="service")


@contextmanager
def _refusals() -> Iterator[None]:
    """Report what the service manager refuses, without a traceback."""
    try:
        yield
    except (OSError, ServiceError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(1) from exc


@service.command("install")
def install(port: int = typer.Option(PORT, "--port", min=1, max=65535, help="Port of the page."),
            ) -> None:
    """Start Atelier now and at every sign-in, in this folder.

    While a server from a terminal has the port, it waits and then goes on in its
    place. Run it again after an update, or to change the folder or the port.
    """
    with _refusals():
        AtLogin(AtelierSettings().global_atelier_dir, Path.cwd(), port).turn_on()
    typer.echo(f"Atelier starts when you sign in. Open http://127.0.0.1:{port}")
    status()


@service.command("uninstall")
def uninstall() -> None:
    """Stop it and no longer start it at login."""
    with _refusals():
        there = AtLogin(AtelierSettings().global_atelier_dir, Path.cwd()).turn_off()
    typer.echo("Atelier no longer starts at login" if there
               else "Atelier was not set to start at login")


@service.command("status")
def status() -> None:
    """Show whether it is set up, whether it runs and where it logs."""
    with _refusals():
        manager = login_service("server")
        state = manager.status()
    if not state.installed:
        typer.echo("Login service: not installed")
        return
    pid = f" (pid {state.pid})" if state.pid else ""
    typer.echo(f"Login service: {'running' if state.running else 'not running'}{pid}")
    typer.echo(f"Definition: {state.definition}")
    typer.echo(f"Logs: {manager.log_hint(AtelierSettings().global_atelier_dir)}")
