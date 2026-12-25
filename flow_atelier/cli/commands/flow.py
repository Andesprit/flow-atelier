"""`atelier flow`: start and follow the workspace's flows from a terminal or a script."""
from __future__ import annotations

import http.client
import json
import sys
import time
from enum import Enum
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

import typer

from flow_atelier.cli.main import AtelierTyper, app
from flow_atelier.core.settings import AtelierSettings

flow = AtelierTyper(
    help="Start and follow the flows of the workspace, while `atelier serve` runs.",
    no_args_is_help=True,
    rich_markup_mode="rich",
)
app.add_typer(flow, name="flow")

LOOK_SECONDS = 1
STATES = {"working": "works", "blocked": "needs you", "failed": "failed", "done": "done",
          "idle": "at rest"}
_ID = typer.Argument(..., metavar="FLOW", help="The flow's id, or the beginning of it.")
_WAIT = typer.Option(False, "--wait", help="Wait for the answer and print it. Exits with 1 when "
                     "the flow fails or is stopped, and with 2 when it needs you.")
_JSON = typer.Option(False, "--json", help="Print JSON.")


class Level(str, Enum):
    plan = "plan"
    ask = "ask"
    edits = "edits"
    full = "full"


def _address(settings: AtelierSettings) -> str:
    """Return where the server that has the flows answers."""
    if "serve_url" not in settings.model_fields_set:
        try:
            return (settings.global_atelier_dir / "chats/address").read_text(encoding="utf-8")
        except OSError:
            pass
    return settings.serve_url.rstrip("/")


def _ask(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    """Send one request to the running server and return what it answers."""
    settings = AtelierSettings()
    address = _address(settings)
    where = urlsplit(address)
    make = http.client.HTTPSConnection if where.scheme == "https" else http.client.HTTPConnection
    headers = {"Content-Type": "application/json"}
    if settings.api_token:
        headers["Authorization"] = f"Bearer {settings.api_token}"
    try:
        # A new worktree of a large repository takes a while.
        connection = make(where.hostname or "", where.port, timeout=120)
        connection.request(method, f"{where.path}/work{path}",
                           None if body is None else json.dumps(body), headers)
        with connection.getresponse() as response:
            status, text = response.status, response.read()
    except (OSError, http.client.HTTPException) as exc:
        typer.echo(f"Atelier does not answer at {address}. Start it with `atelier serve`, or set "
                   "ATELIER_SERVE_URL.", err=True)
        raise typer.Exit(1) from exc
    try:
        answer = json.loads(text) if text else None
    except ValueError:
        answer = None
    if status >= 400:
        detail = answer.get("detail") if isinstance(answer, dict) else None
        typer.echo(str(detail or f"Atelier refused this ({status})"), err=True)
        raise typer.Exit(1)
    return answer


def _text(message: str) -> str:
    return sys.stdin.read() if message == "-" else message


def _finish(one: dict[str, Any], wait: bool, as_json: bool) -> None:
    """Print a flow that just got a message: its id, or its answer once it has one."""
    while wait and one["state"] == "working":
        time.sleep(LOOK_SECONDS)
        one = _ask("GET", f"/flows/{one['id']}")
    if as_json:
        typer.echo(json.dumps(one, ensure_ascii=False))
    elif not wait:
        typer.echo(one["id"])
    elif one["answer"]:
        typer.echo(one["answer"])
    if not wait:
        return
    for said in one["wrong"]:
        typer.echo(said, err=True)
    if one["state"] == "blocked":
        for said in one["asks"]:
            typer.echo(f"It asks: {said}", err=True)
        typer.echo("The flow needs you. Answer it in Atelier.", err=True)
        raise typer.Exit(2)
    if one["ended"] != "end_turn":
        raise typer.Exit(1)


@flow.command("start")
def start(
    message: str = typer.Argument(..., help="What the agent should do. - reads it from the "
                                  "standard input."),
    folder: Path = typer.Option(Path("."), "--in", help="The project folder."),
    agent: str = typer.Option("", "--agent", help="The agent, such as codex. The one you used "
                              "last if left out."),
    model: str = typer.Option("", "--model", help="One of the agent's models."),
    level: Level = typer.Option(Level.ask, "--level", help="What the agent may do: plan only, ask "
                                "first, edit files, or all."),
    worktree: bool = typer.Option(False, "--worktree", help="Work in a new worktree."),
    title: str = typer.Option("", "--title", help="A name for the list."),
    wait: bool = _WAIT, as_json: bool = _JSON,
) -> None:
    """Start a flow with a message and print its id."""
    _finish(_ask("POST", "/flows", {
        "folder": str(folder.resolve()), "text": _text(message), "agent": agent, "model": model,
        "level": level.value, "worktree": worktree, "title": title,
    }), wait, as_json)


@flow.command("send")
def send(
    id: str = _ID, message: str = typer.Argument(..., help="The message. - reads it from the "
                                                 "standard input."),
    wait: bool = _WAIT, as_json: bool = _JSON,
) -> None:
    """Send a message to a flow. It waits while the agent works on another one."""
    one = _ask("GET", f"/flows/{quote(id, safe='')}")
    _ask("POST", f"/chats/{one['id']}/messages", {"text": _text(message)})
    _finish(_ask("GET", f"/flows/{one['id']}"), wait, as_json)


@flow.command("list")
def list_flows(as_json: bool = _JSON) -> None:
    """List the flows that are not in the archive, the latest first."""
    flows = _ask("GET", "/flows")
    if as_json:
        typer.echo(json.dumps(flows, ensure_ascii=False))
        return
    for one in flows:
        typer.echo("  ".join([one["id"][:8], f"{STATES.get(one['state'], one['state']):9}",
                              f"{Path(one['space']).name[:20]:20}", one["title"]]))


@flow.command("show")
def show(id: str = _ID, as_json: bool = _JSON) -> None:
    """Print a flow's conversation, or its state and last answer as JSON."""
    one = _ask("GET", f"/flows/{quote(id, safe='')}")
    if as_json:
        typer.echo(json.dumps(one, ensure_ascii=False))
    else:
        typer.echo(_ask("GET", f"/chats/{one['id']}/text")["text"].rstrip())


@flow.command("stop")
def stop(id: str = _ID) -> None:
    """Stop the agent of a flow, and its subflows. The conversation stays."""
    one = _ask("GET", f"/flows/{quote(id, safe='')}")
    _ask("POST", f"/chats/{one['id']}/stop")
