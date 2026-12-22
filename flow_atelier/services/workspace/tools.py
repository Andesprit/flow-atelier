"""Tool servers (MCP) that a person gives to every agent.

They come on top of the ones an agent loads from its own settings, which are
only read here, to offer them for the other agents too.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shlex
import shutil
import sys
import tomllib
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryFile
from typing import TYPE_CHECKING, Any, TextIO
from urllib.parse import urlsplit

from acp.schema import EnvVariable, HttpHeader, HttpMcpServer, McpServerStdio, SseMcpServer

from flow_atelier.services.executor.login_files import replace_private
from flow_atelier.services.workspace.agents import FLOW_TOOLS
from flow_atelier.services.workspace.git import WorkspaceError

if TYPE_CHECKING:
    from mcp import ClientSession

logger = logging.getLogger(__name__)
Given = McpServerStdio | HttpMcpServer | SseMcpServer

TRY_SECONDS = 90  # The first start of one may download it.
_VARIABLE = re.compile(r"\$\{(?:env:)?(\w+)(?::-([^}]*))?\}")
_SECRET = re.compile(r"key|token|secret|password|auth|bearer", re.IGNORECASE)
_NAME = re.compile(r"[^A-Za-z0-9_-]+")


def _named(words: str) -> str:
    """Name a server after its package or program."""
    scope, _, base = words.rpartition("/")
    base = re.sub(r"(?<=.)@.*|\.(js|mjs|py|exe)$", "", base)
    short = re.sub(r"^(mcp-)?(server-)?|(-mcp)?(-server)?$|^mcp$", "", base)
    return short or scope.rpartition("/")[2].lstrip("@") or base


def _named_after(url: str) -> str:
    address = urlsplit(url)
    host = address.hostname or ""
    if address.port:
        return f"{host}-{address.port}"
    parts = [part for part in host.split(".")[:-1] if part not in ("mcp", "www", "api")]
    return parts[-1] if parts else host


def _strings(value: Any, what: str) -> dict[str, str]:
    if not isinstance(value, dict):
        raise WorkspaceError(f"{what} must hold names and values")
    return {str(key): str(one) for key, one in value.items()}


def _checked(name: str, entry: Any) -> dict[str, Any]:
    """Return one server with only the parts that are used."""
    entry = entry if isinstance(entry, dict) else {}
    url = entry.get("url") or entry.get("serverUrl") or entry.get("httpUrl")
    if isinstance(url, str) and url.startswith(("http://", "https://")):
        kept: dict[str, Any] = {"url": url}
        if entry.get("type") == "sse":
            kept["type"] = "sse"
        if headers := entry.get("headers") or entry.get("http_headers"):
            kept["headers"] = _strings(headers, "The headers")
    elif isinstance(entry.get("command"), str) and entry["command"].strip():
        args = entry.get("args") or []
        if not isinstance(args, list):
            raise WorkspaceError("“args” must be a list")
        kept = {"command": entry["command"].strip(), "args": [str(arg) for arg in args]}
        if env := entry.get("env"):
            kept["env"] = _strings(env, "“env”")
    else:
        raise WorkspaceError(f"“{name}” has no command and no web address")
    if entry.get("enabled") is False or entry.get("disabled") is True:
        kept["enabled"] = False
    return kept


def parsed(text: str) -> dict[str, dict[str, Any]]:
    """Read servers from what a person pasted: a command, an address or the JSON from its docs.

    :raises WorkspaceError: when it is none of these.
    """
    text = text.strip()
    found: Any
    if text.startswith(("http://", "https://")) and not re.search(r"\s", text):
        found = {_named_after(text): {"url": text}}
    elif text.startswith(("{", '"')):
        # Docs often show only what goes inside the braces.
        whole = text if text.startswith("{") else "{" + text.rstrip(",") + "}"
        try:
            found = json.loads(whole)
        except ValueError as exc:
            raise WorkspaceError(f"This is not valid JSON: {exc}") from exc
        for key in ("mcpServers", "servers", "mcp_servers"):
            if isinstance(found.get(key), dict):
                found = found[key]
        if isinstance(found.get("command"), str) or isinstance(found.get("url"), str):
            given = " ".join([found.get("command") or "", *map(str, found.get("args") or [])])
            found = {_of_command(given) if given.strip() else _named_after(found["url"]): found}
    else:
        try:
            # A path on Windows has backslashes, which would be taken as escapes.
            words = [word.strip('"') for word in shlex.split(text, posix=False)] \
                if sys.platform == "win32" else shlex.split(text)
        except ValueError as exc:
            raise WorkspaceError(f"This command cannot be read: {exc}") from exc
        env = {}
        while words and re.match(r"\w+=", words[0]):
            key, _, env[key] = words.pop(0).partition("=")
        if not words:
            raise WorkspaceError("Paste a command, a web address or JSON")
        found = {_of_command(text): {"command": words[0], "args": words[1:], "env": env}}
    if not found:
        raise WorkspaceError("There is no server in this")
    servers = {_NAME.sub("-", name).strip("-")[:48]: _checked(name, entry)
               for name, entry in found.items()}
    if "" in servers or FLOW_TOOLS in servers:
        raise WorkspaceError("Give the server another name")
    return servers


def _of_command(line: str) -> str:
    """Name a server after its command: the package it runs, or else its program."""
    if sys.platform == "win32":  # As above, but only the name counts here.
        line = line.replace("\\", "/")
    words = [word for word in shlex.split(line) if not re.match(r"\w+=", word)]
    plain = [word for word in words[1:] if not word.startswith("-") and "://" not in word]
    if Path(words[0]).name in ("npx", "uvx", "bunx", "pipx", "node", "python", "python3", "bun"):
        return _named(next((word for word in plain if word not in ("run", "exec")), words[0]))
    return _named(words[0])


def _shown(server: dict[str, Any]) -> str:
    """Describe a server in a line, without what may be a key."""
    if "url" in server:
        address = urlsplit(server["url"])
        return f"{address.scheme}://{address.netloc.rpartition('@')[2]}{address.path}"
    words, hide = [Path(server["command"]).name], False
    for arg in server["args"]:
        flag, mark, _ = arg.partition("=")
        secret = bool(_SECRET.search(flag)) and arg.startswith("-")
        words.append("…" if hide else f"{flag}=…" if secret and mark else arg)
        hide = secret and not mark
    return " ".join(words)


def _missing(server: dict[str, Any]) -> list[str]:
    """Return the variables that a server names and this computer does not have."""
    return sorted({name for name, other in _VARIABLE.findall(json.dumps(server))
                   if not other and name not in os.environ})


def _filled(value: Any) -> Any:
    """Put the variables of this computer in the texts of a server."""
    if isinstance(value, dict):
        return {key: _filled(one) for key, one in value.items()}
    if isinstance(value, list):
        return [_filled(one) for one in value]
    if isinstance(value, str):
        return _VARIABLE.sub(lambda m: os.environ.get(m[1]) or m[2] or "", value)
    return value


def _of_claude() -> dict[str, Any]:
    folder = os.environ.get("CLAUDE_CONFIG_DIR") or Path.home()
    text = (Path(folder) / ".claude.json").read_text(encoding="utf-8")
    return dict(json.loads(text).get("mcpServers") or {})


def _of_codex() -> dict[str, Any]:
    folder = os.environ.get("CODEX_HOME") or Path.home() / ".codex"
    text = (Path(folder) / "config.toml").read_text(encoding="utf-8")
    return dict(tomllib.loads(text).get("mcp_servers") or {})


# Where agents keep the servers of their own.
AGENTS: dict[str, tuple[str, Callable[[], dict[str, Any]]]] = {
    "claude-code": ("Claude Code", _of_claude), "codex": ("Codex", _of_codex),
}


def own(harness: str) -> dict[str, Any]:
    """Return the servers an agent loads by itself."""
    if harness not in AGENTS:
        return {}
    try:
        return AGENTS[harness][1]()
    except (OSError, ValueError, AttributeError, TypeError):
        return {}


class ToolServers:
    """The servers a person chose, saved for the whole computer.

    :param global_dir: the user's ``~/.atelier``.
    """

    def __init__(self, global_dir: Path) -> None:
        self.path = global_dir / "tools.json"

    @property
    def servers(self) -> dict[str, dict[str, Any]]:
        """Read the file each time: a person may change it by hand."""
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8"))["mcpServers"]
            return {name: _checked(name, entry) for name, entry in saved.items()}
        except FileNotFoundError:
            return {}
        except (OSError, ValueError, KeyError, TypeError, AttributeError, WorkspaceError) as exc:
            raise WorkspaceError(f"{self.path} cannot be read: {exc}") from exc

    def _save(self, servers: dict[str, dict[str, Any]]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # It may hold keys, so nobody else may read it.
        replace_private(self.path, json.dumps({"mcpServers": servers}, indent=2).encode())

    def view(self) -> dict[str, Any]:
        """Describe the servers here, and those that only one agent has."""
        servers = self.servers
        found = []
        for harness, (agent, _) in AGENTS.items():
            for name, entry in own(harness).items():
                with_agent = self._found(name, entry)
                if with_agent and name not in servers and all(f["name"] != name for f in found):
                    found.append({"name": name, "harness": harness, "agent": agent,
                                  "about": _shown(with_agent)})
        return {
            "servers": [{"name": name, "about": _shown(server), "missing": _missing(server),
                         "on": server.get("enabled", True)} for name, server in servers.items()],
            "found": found,
        }

    @staticmethod
    def _found(name: str, entry: Any) -> dict[str, Any] | None:
        try:
            server = _checked(name, entry)
        except WorkspaceError:
            return None
        # One that needs a folder of its own cannot be given to another agent.
        alone = "command" in server and ("cwd" in entry or server["command"].startswith("."))
        return None if alone or not server.get("enabled", True) else server

    def add(self, text: str) -> list[str]:
        """Add servers from pasted text. One with a name that is known takes its place."""
        added = parsed(text)
        self._save({**self.servers, **added})
        return list(added)

    def take(self, harness: str, name: str) -> None:
        """Give every agent a server that one agent has."""
        server = self._found(name, own(harness).get(name))
        if server is None:
            raise LookupError(f"{harness} has no server “{name}” now")
        self._save({**self.servers, name: server})

    def turn(self, name: str, on: bool) -> None:
        """Switch a server on or off without removing it."""
        servers = self.servers
        server = {key: value for key, value in self._one(name).items() if key != "enabled"}
        self._save({**servers, name: server if on else {**server, "enabled": False}})

    def remove(self, name: str) -> None:
        self._one(name)
        self._save({other: server for other, server in self.servers.items() if other != name})

    def _one(self, name: str) -> dict[str, Any]:
        try:
            return self.servers[name]
        except KeyError:
            raise LookupError(f"There is no server “{name}”") from None

    def given(self, harness: str, http: bool, sse: bool) -> list[Given]:
        """Return the servers for an agent that starts now.

        :param http: it can use servers with a web address.
        :param sse: it can use those of the older kind.
        """
        known = own(harness)
        given: list[Given] = []
        try:
            servers = self.servers
        except WorkspaceError as exc:  # The agent can work without them.
            logger.warning("%s", exc)
            servers = {}
        for name, server in servers.items():
            if not server.get("enabled", True) or name in known:
                continue
            if missing := _missing(server):
                logger.warning("%s goes without %s, which needs %s", harness, name,
                               ", ".join(missing))
                continue
            server = _filled(server)
            if "command" in server:
                given.append(McpServerStdio(
                    name=name, args=server["args"],
                    command=shutil.which(server["command"]) or server["command"],
                    env=[EnvVariable(name=k, value=v) for k, v in server.get("env", {}).items()]))
                continue
            headers = [HttpHeader(name=k, value=v) for k, v in server.get("headers", {}).items()]
            if server.get("type") == "sse":
                if sse:
                    given.append(SseMcpServer(type="sse", name=name, url=server["url"],
                                              headers=headers))
            elif http:
                given.append(HttpMcpServer(type="http", name=name, url=server["url"],
                                           headers=headers))
        return given

    async def attempt(self, name: str) -> list[str]:
        """Start a server as an agent would, and return the names of its tools.

        :raises WorkspaceError: with the reason why it does not work.
        """
        server = self._one(name)
        if missing := _missing(server):
            raise WorkspaceError(f"Set {' and '.join(missing)} where Atelier starts, and start "
                                 "it again")
        # A real file, because the program writes to it.
        with TemporaryFile("w+", encoding="utf-8", errors="replace") as said:
            try:
                async with asyncio.timeout(TRY_SECONDS), _connected(_filled(server), said) as one:
                    await one.initialize()
                    return [tool.name for tool in (await one.list_tools()).tools]
            except TimeoutError:
                why = f"It did not answer within {TRY_SECONDS} seconds"
            except (Exception, BaseExceptionGroup) as exc:  # noqa: BLE001 - told to the person.
                why = _why(exc, server.get("command"))
            said.seek(0)
            last = [line.strip() for line in said.read()[-4000:].splitlines() if line.strip()]
        raise WorkspaceError("\n".join([why, *last[-3:]]))


@asynccontextmanager
async def _connected(server: dict[str, Any], said: TextIO) -> AsyncIterator[ClientSession]:
    # Slow to load, and only needed here.
    import httpx
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.sse import sse_client
    from mcp.client.stdio import stdio_client
    from mcp.client.streamable_http import streamable_http_client

    if "command" in server:
        async with stdio_client(StdioServerParameters(
                command=server["command"], args=server["args"],
                env={**os.environ, **server.get("env", {})}), errlog=said) as (read, write), \
                ClientSession(read, write) as session:
            yield session
    elif server.get("type") == "sse":
        async with sse_client(server["url"], headers=server.get("headers")) as (read, write), \
                ClientSession(read, write) as session:
            yield session
    else:
        async with httpx.AsyncClient(headers=server.get("headers"), timeout=30) as client, \
                streamable_http_client(server["url"], http_client=client) as (read, write, _), \
                ClientSession(read, write) as session:
            yield session


def _why(error: BaseException, program: str | None) -> str:
    """Say in a line why a server could not be reached."""
    from httpx import HTTPStatusError

    while isinstance(error, BaseExceptionGroup):
        error = error.exceptions[0]
    if isinstance(error, HTTPStatusError):
        code = error.response.status_code
        if code in (401, 403):
            return ("It asks for a sign-in. Atelier cannot sign in for you, but a key works: add "
                    "it as a header, as its docs say")
        return f"It answered with error {code}"
    if isinstance(error, FileNotFoundError):
        # Windows does not say which file.
        return f"{error.filename or program or 'Its program'} is not on this computer"
    return str(error) or type(error).__name__
