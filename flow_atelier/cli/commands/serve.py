"""`atelier serve` command."""
from __future__ import annotations

import asyncio
import http.client
import json
import logging
import os
import re
import sys
import time
import webbrowser
from collections.abc import Callable
from contextlib import asynccontextmanager, suppress
from pathlib import Path

import typer

from flow_atelier.cli._shared import _migrate_schedules, console
from flow_atelier.cli.main import app
from flow_atelier.core.atelier import Atelier
from flow_atelier.core.settings import AtelierSettings
from flow_atelier.modules.liveness import is_runner_alive
from flow_atelier.schemas.api import ScheduledJob
from flow_atelier.schemas.log import TaskEvent
from flow_atelier.services.at_login import begin, taken
from flow_atelier.services.scheduler import (
    SchedulerAlreadyRunning,
    SchedulerDaemon,
    default_local_zone,
)
from flow_atelier.services.workspace.git import WorkspaceError


class _IdleClock:
    """ASGI wrapper that knows how long the server has gone without a client.

    An open request or WebSocket (a run page left open) holds the clock at
    zero; the clock starts when the last one closes.
    """

    def __init__(self, app) -> None:
        """Wrap ``app``.

        :param app: the ASGI application to serve.
        """
        self.app = app
        self.open = 0
        self.last = time.monotonic()

    async def __call__(self, scope, receive, send) -> None:
        """Count the connection while ``app`` serves it."""
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return
        self.open += 1
        try:
            await self.app(scope, receive, send)
        finally:
            self.open -= 1
            self.last = time.monotonic()

    def touch(self) -> None:
        """Restart the clock: something is still using the server."""
        self.last = time.monotonic()

    def idle_seconds(self) -> float:
        """Seconds since the last client left, or 0 while one is connected."""
        return 0.0 if self.open else time.monotonic() - self.last


class _WithoutTokens(logging.Filter):
    """Takes the access token out of the addresses that uvicorn logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(
                re.sub(r"([?&]token=)[^&\s]+", r"\1***", arg) if isinstance(arg, str) else arg
                for arg in record.args)
        return True


def _listed_by_running(host: str, port: int) -> bool:
    """Whether another Atelier server has the port; it then lists this folder too."""
    connection = http.client.HTTPConnection(host, port, timeout=10)
    try:
        connection.request("POST", "/work/spaces", json.dumps({"path": str(Path.cwd())}), {
            "Content-Type": "application/json",
        })
        with connection.getresponse() as response:
            return response.status == 200 and "path" in json.loads(response.read(10_000))
    except (OSError, ValueError, TypeError, http.client.HTTPException):
        return False
    finally:
        connection.close()


@app.command(
    "serve",
    help="Start the dashboard server, with the embedded scheduler.",
)
def serve_cmd(
    host: str = typer.Option("127.0.0.1", "--host", help="Bind host."),
    port: int = typer.Option(
        8000, "--port", help="Bind port (use 0 for an ephemeral port)."
    ),
    reload_interval: float = typer.Option(
        30.0, "--reload-interval",
        help="Seconds between schedule store rescans."
    ),
    cors_origin: list[str] = typer.Option(
        [], "--cors-origin",
        help="Another page's origin that may call the API, such as the Vite dev "
        "server http://localhost:5173 (repeatable). Default: only pages this "
        "server serves."
    ),
    log_level: str = typer.Option(
        "INFO", "--log-level",
        help="Logging level for the server."
    ),
    no_scheduler: bool = typer.Option(
        False, "--no-scheduler", help="Serve the dashboard and API without firing schedules."
    ),
    open_browser: bool = typer.Option(
        False, "--open", help="Open the dashboard in your browser."
    ),
    exit_with_stdin: bool = typer.Option(False, "--exit-with-stdin", hidden=True),
    idle_exit: float = typer.Option(
        0.0, "--idle-exit", min=0, metavar="MINUTES",
        help="Stop after this many minutes with no open page, no request, no "
        "running flow in this directory and no scheduled run. 0 (default) "
        "keeps the server up until you stop it."
    ),
    at_login: Path | None = typer.Option(
        None, "--at-login", hidden=True,
        help="Work in this folder and wait for the port. `atelier service` sets it.",
    ),
    global_atelier_dir: Path | None = typer.Option(None, "--global-atelier-dir", hidden=True),
    log_file: Path | None = typer.Option(
        None, "--log-file", hidden=True,
        help="Append all output to this file. The Windows login service sets it.",
    ),
) -> None:
    """Run the FastAPI HTTP and WebSocket server with the embedded scheduler.

    :param host: bind host for the HTTP server.
    :param port: bind port (use 0 for an ephemeral port).
    :param reload_interval: seconds between schedule store rescans.
    :param cors_origin: other pages' origins that may call the API; when
        empty, only pages this server serves may.
    :param log_level: logging level for uvicorn and the daemon.
    :param no_scheduler: disable the embedded scheduler.
    :param open_browser: open the dashboard once the server is up.
    :param idle_exit: minutes of idleness before the server stops itself;
        0 never stops.
    :param at_login: the folder to work in, when the login service starts this.
    :param global_atelier_dir: the global store, which that service cannot know.
    :param log_file: file that receives stdout and stderr, for consoles nobody sees.
    """
    if global_atelier_dir is not None:
        os.environ["ATELIER_GLOBAL_ATELIER_DIR"] = str(global_atelier_dir)
    if log_file is not None:
        log_file.parent.mkdir(parents=True, exist_ok=True)
        sys.stdout = sys.stderr = log_file.open("a", encoding="utf-8", buffering=1)

    import uvicorn

    # Imported here so other commands never pay for FastAPI start-up.
    from flow_atelier.services.api.app import LOOPBACK_HOSTS, FastApiServer
    from flow_atelier.services.api.scheduler_bus import SchedulerEventBus

    logging.basicConfig(
        level=getattr(logging, log_level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)-7s %(name)s — %(message)s",
    )
    if at_login is not None:
        begin(at_login, host, port)

    settings = AtelierSettings()
    # With a token nobody is asked: any program can have the port, and would learn it.
    if port and not settings.api_token and taken(host, port) and _listed_by_running(host, port):
        console.print(f"Atelier already runs at [bold]http://{host}:{port}[/bold]. "
                      "This folder is in its list now.")
        if open_browser:
            webbrowser.open(f"http://{host}:{port}")
        raise typer.Exit(0 if open_browser else 1)

    # Conduits and flows resolve exactly as they do for the CLI: project store
    # (./.atelier) first, global store (~/.atelier) as fallback. Rooting the
    # facade at the global dir instead would hide every conduit `atelier init`
    # creates from the UI.
    atelier = Atelier(settings=settings)
    bus = SchedulerEventBus()
    atelier.scheduler_bus = bus  # type: ignore[attr-defined]

    async def _broadcasting_executor(
        job: ScheduledJob, working_dir: Path, report: Callable[[str], None]
    ) -> None:
        """Run the conduit and fan lifecycle envelopes out to the bus.

        :param report: daemon's flow-id reporter, fed the captured id so the
            scheduler can record which run this fire produced.
        """
        base = {
            "schedule_id": job.id,
            "schedule_name": job.schedule.name,
            "conduit_name": job.conduit_name,
            "run_path": str(working_dir),
        }
        # Root the run at the job's own run_path, matching the daemon's default
        # fire action (services/scheduler/runner.py) so a scheduled conduit
        # resolves against the project it was scheduled for.
        scheduled_atelier = Atelier(base_dir=working_dir / ".atelier")
        captured: dict[str, str | None] = {"flow_id": None}
        # Strong references for fire-and-forget broadcasts — the loop keeps
        # only a weak reference to a bare create_task, which can be GC'd
        # mid-flight and drop the envelope.
        pending: set[asyncio.Task] = set()

        def _spawn(coro) -> None:
            task = asyncio.create_task(coro)
            pending.add(task)
            task.add_done_callback(pending.discard)

        def _on_started(flow_id: str) -> None:
            # The engine also reports each nested tool:conduit run; keep the first.
            if captured["flow_id"] is not None:
                return
            captured["flow_id"] = flow_id
            report(flow_id)
            _spawn(
                bus.broadcast(
                    {"type": "scheduled_run_started", "flow_id": flow_id, **base}
                )
            )

        def _on_task_event(event: TaskEvent) -> None:
            _spawn(
                bus.broadcast(
                    {
                        "type": "scheduled_task_event",
                        "flow_id": captured["flow_id"],
                        "event": event.model_dump(mode="json"),
                        **base,
                    }
                )
            )

        try:
            flow_id = await scheduled_atelier.run_conduit(
                job.conduit_name,
                dict(job.inputs),
                on_flow_started=_on_started,
                on_task_event=_on_task_event,
                working_dir=working_dir,
            )
        except Exception as e:  # noqa: BLE001
            await bus.broadcast(
                {
                    "type": "scheduled_run_failed",
                    "flow_id": captured["flow_id"],
                    "error": str(e),
                    **base,
                }
            )
            raise
        await bus.broadcast(
            {"type": "scheduled_run_complete", "flow_id": flow_id, **base}
        )

    scheduled_runs = 0

    async def _counted_executor(
        job: ScheduledJob, working_dir: Path, report: Callable[[str], None]
    ) -> None:
        """Run one scheduled fire, counted so ``--idle-exit`` waits for it."""
        nonlocal scheduled_runs
        scheduled_runs += 1
        try:
            await _broadcasting_executor(job, working_dir, report)
        finally:
            scheduled_runs -= 1

    # Refuse rather than warn. This API runs shell commands, so an
    # unauthenticated bind that anything but loopback can reach is a remote
    # code execution surface, and `api_token` now defaults to empty — a
    # printed warning scrolls past in the same second the port opens.
    if host not in ("127.0.0.1", "localhost", "::1") and not settings.api_token:
        console.print(
            f"[red]error:[/red] refusing to serve on non-loopback host {host!r} "
            "without ATELIER_API_TOKEN. Anyone who can reach this address could "
            "run shell commands via the API. Set ATELIER_API_TOKEN, or bind "
            "127.0.0.1 (the default)."
        )
        raise typer.Exit(1)

    # Pin the accepted Host header so a rebound DNS name cannot drive this API
    # (see LOOPBACK_HOSTS). A wildcard bind can be reached under any number of
    # names we cannot enumerate here, so it accepts all of them — safe only
    # because the check above has already established that a wildcard bind
    # carries a token.
    wildcard_bind = host in ("0.0.0.0", "::", "")
    allowed_hosts = ["*"] if wildcard_bind else sorted({host, *LOOPBACK_HOSTS})

    cors = list(cors_origin) if cors_origin else None
    api_app = FastApiServer().create_app(
        atelier,
        cors_origins=cors,
        api_token=settings.api_token or None,
        allowed_hosts=allowed_hosts,
    )
    scheduler_status = "Scheduler disabled"
    if not no_scheduler:
        _migrate_schedules(atelier.schedule_store, settings.atelier_dir)
        daemon = SchedulerDaemon(
            atelier.schedule_store,
            executor=_counted_executor,
            default_zone=default_local_zone(),
            default_working_dir=Path.cwd(),
            reload_interval_seconds=reload_interval,
        )

        server_lifespan = api_app.router.lifespan_context

        @asynccontextmanager
        async def _lifespan(app):
            """FastAPI lifespan context that starts and stops the scheduler daemon.

            :param app: the FastAPI application receiving the lifespan event.
            """
            nonlocal scheduler_status
            try:
                await daemon.start()
            except SchedulerAlreadyRunning as exc:
                scheduler_status = f"Scheduler disabled (running in pid {exc.pid})"
                typer.echo(f"{exc}; serving without scheduler", err=True)
                async with server_lifespan(app):
                    yield
                return
            scheduler_status = f"Schedule store: {atelier.schedule_store.schedules_dir.resolve()}"
            # The schedules API can resync jobs immediately on the owning daemon.
            atelier.scheduler_daemon = daemon  # type: ignore[attr-defined]
            try:
                async with server_lifespan(app):
                    yield
            finally:
                del atelier.scheduler_daemon
                await daemon.stop()

        api_app.router.lifespan_context = _lifespan

    clock = api_app.state.phone.app.app = _IdleClock(api_app)
    config = uvicorn.Config(
        clock,
        host=host,
        port=port,
        log_level=log_level.lower(),
        lifespan="on",
        timeout_graceful_shutdown=1 if exit_with_stdin else None,
    )
    for name in ("uvicorn.access", "uvicorn.error"):
        logging.getLogger(name).addFilter(_WithoutTokens())
    server = uvicorn.Server(config)
    # A request that waits for something ends early, or it would hold up the stop.
    api_app.state.stopping = lambda: server.should_exit

    def _flow_running_here() -> bool:
        """Return True while a flow under this directory's store is running."""
        for fid in atelier.list_flows():
            try:
                if is_runner_alive(atelier.store.read_progress(fid)):
                    return True
            except (FileNotFoundError, ValueError):
                continue
        return False

    async def _stop_when_idle() -> None:
        """Ask uvicorn to exit once nothing has used the server for a while."""
        limit = idle_exit * 60
        while not server.should_exit:
            await asyncio.sleep(min(30.0, limit / 4))
            # Skip the flow scan while a page is open: the clock is held anyway.
            if not clock.open and (
                scheduled_runs or api_app.state.workspace.busy or _flow_running_here()
            ):
                clock.touch()
            elif clock.idle_seconds() >= limit:
                console.print(
                    f"[green]atelier serve[/green] idle for {idle_exit:g} "
                    "minutes, stopping"
                )
                server.should_exit = True

    async def _open_workspace() -> None:
        """Follow the flows with no page open, once no other server does."""
        while True:
            try:
                return api_app.state.workspace.start()
            except WorkspaceError:
                await asyncio.sleep(10)

    async def _run() -> None:
        """Start uvicorn and print the actual bind address once it is ready."""
        opening = None
        serve_task = asyncio.create_task(server.serve())
        idle_watch = asyncio.create_task(_stop_when_idle()) if idle_exit else None
        # Wait for uvicorn to bind so we can print the actual port.
        loop = asyncio.get_running_loop()
        if exit_with_stdin:
            # The parent process holds the only writer. EOF survives its crash or kill.
            fd = sys.stdin.fileno()

            def stdin_ready() -> None:
                if not os.read(fd, 4096):
                    loop.remove_reader(fd)
                    server.should_exit = True

            loop.add_reader(fd, stdin_ready)
            if not any(
                executor.is_available()[0]
                for name, executor in atelier.executors.items() if name.startswith("harness:")
            ):
                typer.echo("No agent harness found on PATH")
        deadline = loop.time() + 10.0
        while not server.started and not serve_task.done() and loop.time() < deadline:
            await asyncio.sleep(0.05)
        actual = port
        try:
            if server.servers:
                actual = server.servers[0].sockets[0].getsockname()[1]
        except (AttributeError, IndexError, OSError):
            pass
        page_host = "127.0.0.1" if wildcard_bind else f"[{host}]" if ":" in host else host
        if server.started:
            api_app.state.workspace.address = f"http://{page_host}:{actual}"
            api_app.state.at_login.running = at_login is not None
            if port and not idle_exit:
                api_app.state.at_login.port = port
            await api_app.state.phone.resume()
            if at_login is not None:
                opening = asyncio.create_task(_open_workspace())
            elif not idle_exit and api_app.state.workspace.later.path.exists():
                with suppress(WorkspaceError):  # Another server sends the planned messages.
                    api_app.state.workspace.start()
        stops = f", stops after {idle_exit:g} idle minutes" if idle_exit else ""
        console.print(
            f"[green]atelier serve[/green] running at "
            f"[bold]http://{host}:{actual}[/bold]{stops}"
        )
        typer.echo(f"Project store: {settings.atelier_dir.resolve()}")
        typer.echo(scheduler_status)
        if open_browser and server.started:
            webbrowser.open(f"http://{page_host}:{actual}")
        await serve_task
        if opening is not None:
            opening.cancel()
        if exit_with_stdin:
            loop.remove_reader(fd)
            # Let cancelled HTTP runs reap their subprocesses before asyncio.run closes.
            await asyncio.gather(*server.server_state.tasks, return_exceptions=True)
        if idle_watch is not None:
            idle_watch.cancel()

    try:
        asyncio.run(_run())
    except KeyboardInterrupt:
        pass


@app.command("serve-hooks", help="Serve signed error webhooks on a separate loopback port.")
def serve_hooks_cmd(port: int = typer.Option(8001, min=1, max=65535)) -> None:
    import uvicorn

    from flow_atelier.services.api.error_hooks import create_webhook_app

    uvicorn.run(create_webhook_app(AtelierSettings()), host="127.0.0.1", port=port)
