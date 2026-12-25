"""Terminals the server owns: a closed page leaves them running."""
from __future__ import annotations

import asyncio
import contextlib
import os
import re
import signal
import struct
import subprocess
import sys
from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any
from uuid import uuid4

from flow_atelier.services.executor.base import child_environ
from flow_atelier.services.workspace.git import WorkspaceError

SCROLLBACK_BYTES = 2 * 1024 * 1024
# How long a new shell waits for the size of the page that shows it.
SIZE_SECONDS = 2
# How long keys wait for a new shell's prompt. Sent before it, they would show twice.
PROMPT_SECONDS = 2
READ_BYTES = 64 * 1024
# A page that reads this far behind is dropped; it reconnects and gets the scrollback.
VIEWER_BYTES = 4 * 1024 * 1024

_TITLE = re.compile(rb"\x1b\](?:0|2);([^\x07\x1b]{0,200})(?:\x07|\x1b\\)")
# The open status report agents such as pi send: OSC 7501 ; state=working:app=codex
_STATUS = re.compile(rb"\x1b\]7501;([^\x07\x1b]{0,400})(?:\x07|\x1b\\)")
_NOTICE = re.compile(rb"\x1b\](?:9;(?!\d+(?:;|\x07|\x1b))|777;notify;)[^\x07\x1b]*(?:\x07|\x1b\\)")
_OSC = re.compile(rb"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
REPORTED = {"working": "working", "blocked": "blocked", "error": "failed", "done": "done",
            "idle": "idle"}
SHELLS = {"zsh", "bash", "fish", "sh", "dash", "ksh", "tcsh", "nu"}


class Viewer:
    """One page showing a terminal: what it still has to be sent."""

    def __init__(self, replay: bytes) -> None:
        self.waiting = bytearray(replay)
        self.ready = asyncio.Event()
        self.ready.set()
        self.lost = False

    def feed(self, data: bytes) -> None:
        """Queue output, or give up on a page that stopped reading."""
        if len(self.waiting) + len(data) > VIEWER_BYTES:
            self.lost = True
        else:
            self.waiting += data
        self.ready.set()

    async def take(self) -> bytes:
        """Return everything queued, waiting for the first byte."""
        await self.ready.wait()
        self.ready.clear()
        data = bytes(self.waiting)
        self.waiting.clear()
        return data


class Terminal:
    """A shell or program on its own pseudo-terminal.

    :param space: the folder it belongs to.
    :param command: a shell command line to run first, or ``None`` for a plain shell.
    :param changed: called when the title or state changes.
    """

    def __init__(self, space: str, command: str | None,
                 changed: Callable[[Terminal], None]) -> None:
        self.id = uuid4().hex
        self.space = space
        self.changed = changed
        self.name: str | None = None
        self.title: str | None = None
        self.program: str | None = None
        self.reported: str | None = None
        self.app: str | None = None
        self.unseen = False
        self.exit_code: int | None = None
        self.history = bytearray()
        self.viewers: set[Viewer] = set()
        self.size = (80, 24)
        self.fd = -1
        self.proc: subprocess.Popen[bytes] | None = None
        self._tail = b""
        self._watch: asyncio.Task[None] | None = None
        self._sized = asyncio.Event()
        self._spoke = asyncio.Event()
        # Typed rather than exec'd, so the shell stays when the program ends.
        self._typed = bytearray(f"{command}\n".encode() if command else b"")
        self._writing = False

    def start(self, cwd: Path) -> None:
        """Start the shell once a page tells its size, or shortly after without one.

        A shell draws its first prompt for the size it starts with, and cannot
        take it back when the real one is narrower.

        :raises WorkspaceError: on Windows, which has no pseudo-terminals here.
        """
        if sys.platform == "win32":
            raise WorkspaceError("Terminals are not available on Windows yet")
        self._watch = asyncio.create_task(self._begin(cwd))

    async def _begin(self, cwd: Path) -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._sized.wait(), SIZE_SECONDS)
        try:
            self._launch(cwd)
        except OSError as exc:
            self.exit_code = 1
            self.history += f"Could not start the shell: {exc}\r\n".encode()
            for viewer in self.viewers:
                viewer.feed(bytes(self.history))
            self.changed(self)
            return
        self._writing = True
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._spoke.wait(), PROMPT_SECONDS)
        self._write()
        await self._follow()

    def _launch(self, cwd: Path) -> None:
        import pty

        shell = os.environ.get("SHELL") or "/bin/sh"
        argv = [shell, "-l"]
        env = {**child_environ(), "TERM": "xterm-256color", "COLORTERM": "truecolor",
               "TERM_PROGRAM": "atelier"}
        master, slave = pty.openpty()
        try:
            self.fd = master
            self.resize(*self.size)
            self.proc = subprocess.Popen(
                argv, cwd=cwd, env=env, preexec_fn=partial(os.login_tty, slave),
                pass_fds=(slave,),
            )
        except OSError:
            os.close(master)
            self.fd = -1
            raise
        finally:
            os.close(slave)
        os.set_blocking(master, False)
        asyncio.get_running_loop().add_reader(master, self._read)

    def _read(self) -> None:
        try:
            data = os.read(self.fd, READ_BYTES)
        except BlockingIOError:
            return
        except OSError:  # Linux reports a closed terminal as an error.
            data = b""
        if not data:
            self._ended()
            return
        self._spoke.set()
        self.history += data
        if len(self.history) > SCROLLBACK_BYTES:
            cut = self.history.find(b"\n", len(self.history) - SCROLLBACK_BYTES * 3 // 4)
            del self.history[: max(cut + 1, 1)]
        for viewer in self.viewers:
            viewer.feed(data)
        self._notice(data)

    def _notice(self, data: bytes) -> None:
        """Read the title, status and attention signals a program sent."""
        text = self._tail + data
        before = (self.title, self.state)
        if found := _TITLE.findall(text):
            self.title = found[-1].decode(errors="replace").strip() or None
        if found := _STATUS.findall(text):
            report = dict(
                part.split("=", 1) for part in found[-1].decode(errors="replace").split(":")
                if "=" in part
            )
            was = self.reported
            self.reported = REPORTED.get(report.get("state", ""))
            self.app = report.get("app") or self.app
            if was == "working" and self.reported in ("done", "idle"):
                self.unseen = not self.viewers
        # A bell ends some OSC strings too, so those are taken out first.
        if not self.viewers and (_NOTICE.search(text) or b"\x07" in _OSC.sub(b"", text)):
            self.unseen = True
        start = text.rfind(b"\x1b]")
        unfinished = start >= 0 and not _OSC.match(text, start) and len(text) - start < 600
        self._tail = text[start:] if unfinished else b""
        if (self.title, self.state) != before:
            self.changed(self)

    async def _follow(self) -> None:
        """Name the program in front, so the page can tell a busy terminal from a prompt."""
        while True:
            await asyncio.sleep(1)
            program = None
            with contextlib.suppress(OSError):
                group = os.tcgetpgrp(self.fd)
                if self.proc and group != self.proc.pid:
                    program = await _program(group)
            if program != self.program:
                if program is None:  # Back at the prompt: its status went with it.
                    self.reported = self.app = None
                    self.unseen = self.unseen or not self.viewers
                self.program = program
                self.changed(self)

    def _ended(self) -> None:
        if self._watch:
            self._watch.cancel()
        if self.fd < 0:
            return
        asyncio.get_running_loop().remove_reader(self.fd)
        os.close(self.fd)
        self.fd = -1
        self.program = self.reported = None
        if self.proc:
            with contextlib.suppress(subprocess.TimeoutExpired):
                self.proc.wait(0.2)
            self.exit_code = self.proc.returncode if self.proc.returncode is not None else 0
        for viewer in self.viewers:
            viewer.ready.set()
        self.changed(self)

    @property
    def state(self) -> str:
        """``working``, ``blocked``, ``failed``, ``done``, ``idle`` or ``ended``."""
        if self.exit_code is not None:
            return "ended"
        if self.reported in ("working", "blocked", "failed"):
            return self.reported
        if self.unseen:
            return "done"
        return "working" if self.program and not self.reported else "idle"

    def view(self) -> dict[str, Any]:
        """Describe the terminal for the sidebar."""
        return {
            "id": self.id, "kind": "terminal", "space": self.space, "state": self.state,
            "title": self.name or self.title or self.program or "Terminal",
            "agent": self.app, "program": self.program, "exit_code": self.exit_code,
        }

    def open(self) -> Viewer:
        """Add a page and give it the scrollback."""
        viewer = Viewer(bytes(self.history))
        self.viewers.add(viewer)
        if self.unseen:
            self.unseen = False
            self.changed(self)
        return viewer

    def write(self, data: bytes) -> None:
        """Send what the person typed, after anything still waiting to be read."""
        if self.exit_code is None:
            self._typed += data
        if not self._writing:
            self._write()

    def _write(self) -> None:
        self._writing = False
        while self._typed and self.fd >= 0:
            try:
                del self._typed[:os.write(self.fd, self._typed)]
            except BlockingIOError:
                # The program is not reading. Finish a large paste when it does.
                self._writing = True
                asyncio.get_running_loop().call_later(0.02, self._write)
                return
            except OSError:
                self._typed.clear()

    def resize(self, cols: int, rows: int) -> None:
        """Tell the program its new size."""
        import fcntl
        import termios

        self.size = (max(2, min(cols, 1000)), max(1, min(rows, 1000)))
        self._sized.set()
        if self.fd >= 0:
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ,
                        struct.pack("HHHH", self.size[1], self.size[0], 0, 0))

    async def close(self) -> None:
        """End the shell and everything it started."""
        if self.proc and self.proc.returncode is None:
            groups = {self.proc.pid}
            with contextlib.suppress(OSError):
                groups.add(os.tcgetpgrp(self.fd))
            for sig in (signal.SIGHUP, signal.SIGKILL):
                for group in groups:
                    with contextlib.suppress(ProcessLookupError, PermissionError):
                        os.killpg(group, sig)
                for _ in range(20):
                    if self.proc.poll() is not None:
                        break
                    await asyncio.sleep(0.05)
                else:
                    continue
                break
        self._ended()


async def _program(group: int) -> str | None:
    """Name what a process group runs, or ``None`` for a shell at its prompt or a gone one."""
    proc = await asyncio.create_subprocess_exec(
        "ps", "-o", "command=", "-p", str(group),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    words = (await proc.communicate())[0].decode(errors="replace").split()
    if not words:
        return None
    name = Path(words[0]).name.lstrip("-")
    if name in ("node", "python", "python3") and len(words) > 1 and not words[1].startswith("-"):
        name = Path(words[1]).stem
    if name not in SHELLS:
        return name
    # "sh build.sh" and "sh -c 'make'" run something. "zsh -l" waits for the person, and so
    # does the "bash --rcfile <file>" of tools that open a prepared shell.
    if words[1:2] in (["--rcfile"], ["--init-file"]):
        return None
    script = next((word for word in words[1:] if not word.startswith("-")), None)
    return Path(script).name if script else None
