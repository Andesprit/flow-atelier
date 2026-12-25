"""Other programs on this computer that can open a folder or a file."""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

from flow_atelier.services.executor.base import child_environ
from flow_atelier.services.workspace.git import WorkspaceError

# The command, the name people know, and how the command takes a line of a file.
EDITORS = {
    "code": ("VS Code", "-g"),
    "cursor": ("Cursor", "-g"),
    "windsurf": ("Windsurf", "-g"),
    "zed": ("Zed", ""),
    "subl": ("Sublime Text", ""),
    "idea": ("IntelliJ IDEA", None),
    "pycharm": ("PyCharm", None),
    "webstorm": ("WebStorm", None),
}
_MAC_NAMES = {"code": "Visual Studio Code"}
FILES = "files"
# Windows runs a ``.cmd`` through its shell, which would read these in a file's name.
_SHELL = set('&|<>^%!"')


def _app(editor: str) -> Path | None:
    """Return the Mac app of an editor whose command was never installed."""
    if sys.platform != "darwin":
        return None
    name = _MAC_NAMES.get(editor, EDITORS[editor][0])
    places = (Path("/Applications"), Path.home() / "Applications")
    return next((p for place in places if (p := place / f"{name}.app").is_dir()), None)


def _viewer() -> tuple[str, str]:
    """Return the program that shows folders, and its name."""
    if sys.platform == "darwin":
        return "open", "Finder"
    if sys.platform == "win32":
        return "explorer", "File Explorer"
    return "xdg-open", "File manager"


def installed() -> list[dict[str, str]]:
    """List what can open a folder here."""
    found = [{"id": id, "name": name} for id, (name, _) in EDITORS.items()
             if shutil.which(id) or _app(id)]
    command, name = _viewer()
    if shutil.which(command):
        found.append({"id": FILES, "name": name})
    return found


def command_for(editor: str, folder: Path, file: Path | None, line: int | None) -> list[str]:
    """Return the command that opens a folder, or one file at a line.

    :raises WorkspaceError: when the editor is unknown or not installed.
    """
    target = str(file or folder)
    if editor == FILES:
        if sys.platform == "darwin":
            # Only shown. Opening a script, or a folder with a name like "x.app", would run it.
            return ["open", "-R", target]
        return [_viewer()[0], str(file.parent if file else folder)]
    if editor not in EDITORS:
        raise WorkspaceError(f"{editor!r} is not an editor Atelier knows")
    name, at_line = EDITORS[editor]
    if command := shutil.which(editor):
        if command.lower().endswith((".cmd", ".bat")) and _SHELL.intersection(target + str(folder)):
            raise WorkspaceError(f"{name} cannot open a name with characters such as & or %")
        if file and line and at_line is not None:
            target = f"{file}:{line}"
        flags = [at_line] if file and at_line else []
        # The folder too, so the file opens in its project's window.
        return [command, *([str(folder)] if file and at_line else []), *flags, target]
    if app := _app(editor):
        return ["open", "-a", str(app), target]
    raise WorkspaceError(f"{name} is not installed on this computer")


def show(editor: str, folder: Path, file: Path | None = None, line: int | None = None) -> None:
    """Open a folder or a file in another program, and do not wait for it."""
    subprocess.Popen(
        command_for(editor, folder, file, line), cwd=folder, env=child_environ(),
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
