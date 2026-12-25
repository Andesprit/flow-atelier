"""Start the server when the person signs in to this computer.

So the phone finds Atelier, and planned messages are sent, with no terminal open.
The login service waits while a server from a terminal has the port, and goes on
in its place when that one stops.
"""
from __future__ import annotations

import logging
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

from flow_atelier.services.scheduler.service import ServiceStatus, login_service

logger = logging.getLogger(__name__)

PORT = 8000
WAIT_SECONDS = 2
SHELL_SECONDS = 15
_MARK = "--atelier-environment--"
# What belongs to the shell that was asked, not to the person's setup.
_ITS_OWN = {"_", "PWD", "OLDPWD", "SHLVL", "TERM", "TERM_PROGRAM", "TERM_SESSION_ID"}


def server_argv(store_dir: Path, folder: Path, port: int) -> list[str]:
    """Return the command that a login service runs.

    :param store_dir: the global Atelier directory.
    :param folder: the folder the server works in, as if started there.
    :param port: the port of its page.
    """
    # The command line imports this module, so not at the top.
    from flow_atelier.cli.updater import service_executable

    # -P keeps a json.py in the home folder from being taken for Python's own.
    launcher = ([service_executable()] if getattr(sys, "frozen", False)
                else [sys.executable, "-P", "-m", "flow_atelier.main"])
    return [*launcher, "serve", "--port", str(port), "--at-login", str(folder.resolve()),
            "--global-atelier-dir", str(store_dir.resolve())]


class AtLogin:
    """The login service of this computer's server.

    :param store_dir: the global Atelier directory.
    :param folder: the folder this server was started in.
    """

    def __init__(self, store_dir: Path, folder: Path, port: int = PORT) -> None:
        self.store_dir, self.folder, self.port = store_dir, folder, port
        # Whether this very server is the one that the login service started.
        self.running = False

    @property
    def on(self) -> bool:
        """Whether the server starts at the next sign-in."""
        return self.status().installed

    def status(self) -> ServiceStatus:
        """Read the state of the login service."""
        return login_service("server").status()

    def turn_on(self) -> None:
        """Start the server now and at each sign-in."""
        env = {k: os.environ[k] for k in ("PATH", "LANG") if os.environ.get(k)}
        login_service("server").install(
            server_argv(self.store_dir, self.folder, self.port), env, self.store_dir,
            start=not self.running)

    def turn_off(self) -> bool:
        """Remove the login service. Return whether it was there.

        The server that the service runs goes on until the person signs out: stopping
        it would close the page that asked.
        """
        return login_service("server").uninstall(stop=not self.running)


def shell_environment(shell: str | None = None) -> dict[str, str]:
    """Return what the person's shell sets, which a login service does not know.

    Agents may need a key or a folder that is only named there.
    """
    shell = shell or os.environ.get("SHELL") or "/bin/sh"
    asked = f"printf %s {_MARK}; env -0; printf %s {_MARK}"
    try:
        said = subprocess.run(
            [shell, "-i", "-l", "-c", asked], stdin=subprocess.DEVNULL, capture_output=True,
            timeout=SHELL_SECONDS, start_new_session=True, check=False,
        ).stdout.decode(errors="surrogateescape")
    except (OSError, subprocess.TimeoutExpired) as exc:
        logger.warning("could not read the environment of %s: %s", shell, exc)
        return {}
    found = said.split(_MARK)
    if len(found) < 3:
        logger.warning("%s did not say its environment", shell)
        return {}
    pairs = (entry.partition("=") for entry in found[1].split("\0"))
    return {name: value for name, sep, value in pairs if sep and name not in _ITS_OWN}


def taken(host: str, port: int) -> bool:
    """Whether another program listens on the port."""
    try:
        with socket.create_server((host, port)):
            return False
    except OSError:
        return True


def begin(folder: Path, host: str, port: int) -> None:
    """Get ready as the login service: the person's environment, the folder, a free port."""
    if os.name != "nt":
        os.environ.update(shell_environment())
    try:
        os.chdir(folder)
    except OSError as exc:
        logger.warning("could not open %s: %s", folder, exc)
    if taken(host, port):
        logger.info("Port %s is in use. Waiting to go on when it is free.", port)
        while taken(host, port):
            time.sleep(WAIT_SECONDS)

