"""The folders a person works in, and the files inside them.

A *space* is a folder the person added, or a git worktree of one. The page can
only name files inside a space, so every path it sends goes through
:meth:`Spaces.file`.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import shutil
from contextlib import suppress
from itertools import batched
from pathlib import Path
from typing import Any

from flow_atelier.services.executor.login_files import replace_private
from flow_atelier.services.workspace import git
from flow_atelier.services.workspace.git import WorkspaceError

FILE_LIMIT = 40_000
TEXT_LIMIT = 2_000_000
SEARCH_LIMIT = 300
# Repositories asked at the same time, in a folder that holds many.
AT_ONCE = 8
# Folders never worth listing in a project without git.
SKIPPED = {"node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build", "target"}


SETTINGS = {
    # Days until a flow that nobody uses goes to the archive, or ``None`` for never.
    "archive_after": 14,
    # The computer does not fall asleep while a flow works.
    "keep_awake": True,
    # The worktree of a flow is deleted with its move to the archive, when all is committed.
    "tidy_worktrees": False,
}


class Conflict(WorkspaceError):
    """The file changed on disk after the page read it."""


def digest(content: bytes) -> str:
    """Return the id of a file's exact content."""
    return hashlib.sha256(content).hexdigest()


class Spaces:
    """The person's folders, saved for the whole computer.

    :param global_dir: the user's ``~/.atelier``.
    :param home: the folder this server was started in; always listed.
    """

    def __init__(self, global_dir: Path, home: Path) -> None:
        self.path = global_dir / "workspace.json"
        self.worktree_dir = global_dir / "worktrees"
        self.loose = global_dir / "no-project"
        self.home = home.resolve()
        self._known: set[Path] = set()

    def _read(self) -> dict[str, Any]:
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return saved if isinstance(saved, dict) else {}

    def _saved(self) -> list[str]:
        return [p for p in self._read().get("projects", []) if isinstance(p, str)]

    def _save(self, **changed: Any) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        replace_private(self.path, json.dumps({**self._read(), **changed}, indent=2).encode())

    def set_actions(self, project: str, actions: list[dict[str, Any]]) -> None:
        """Save the commands a person runs often in a folder.

        They are kept for this person, never in the folder: a repository from
        somebody else must not bring commands that run here.
        """
        self._save(actions={**self._read().get("actions", {}), project: actions})

    @property
    def settings(self) -> dict[str, Any]:
        """What the person chose for the workspace on this computer."""
        return {**SETTINGS, **self._read().get("settings", {})}

    def set(self, **changed: Any) -> None:
        """Change some of the settings."""
        self._save(settings={**self.settings, **changed})

    def projects(self) -> list[Path]:
        """Return the listed folders that still exist, this server's own first."""
        listed = [self.home, *(Path(p) for p in self._saved())]
        return [p for p in dict.fromkeys(listed) if p.is_dir()]

    def missing(self) -> set[str]:
        """Return the listed folders that are not there now."""
        return {p for p in self._saved() if not Path(p).is_dir()}

    def add(self, folder: str) -> Path:
        """List a folder."""
        path = Path(folder).expanduser()
        if not path.is_absolute() or not path.is_dir():
            raise WorkspaceError("Choose an existing folder, written as a full path")
        path = path.resolve()
        if path not in self.projects():
            self._save(projects=[*self._saved(), str(path)])
        return path

    def without(self) -> Path:
        """List the folder for flows that are about no project."""
        self.loose.mkdir(parents=True, exist_ok=True)
        return self.add(str(self.loose.resolve()))

    def remove(self, folder: str) -> None:
        """Stop listing a folder. Its files stay."""
        if Path(folder) == self.home:
            raise WorkspaceError("This is the folder the server was started in")
        self._save(projects=[p for p in self._saved() if p != folder])
        self._known.clear()

    def replace(self, old: str, new: Path) -> None:
        """List a folder where it is now, with the commands that are run often there."""
        self.add(str(new))
        actions = self._read().get("actions", {})
        if old in actions:
            actions.setdefault(str(new), actions.pop(old))
        self._save(projects=[p for p in self._saved() if p != old], actions=actions)
        self._known.clear()

    async def view(self) -> list[dict[str, Any]]:
        """Describe every folder and its worktrees."""
        projects = self.projects()
        found = await asyncio.gather(*(self._describe(p) for p in projects))
        actions = self._read().get("actions", {})
        for project in found:
            project["actions"] = actions.get(project["path"], [])
        # A worktree the person also added on its own is listed once, under its project.
        nested = {w["path"] for p in found for w in p["worktrees"]}
        found = [p for p in found if p["path"] not in nested]
        self._known = {Path(p["path"]) for p in found} | {
            Path(w["path"]) for p in found for w in p["worktrees"]
        }
        return found

    async def _describe(self, path: Path) -> dict[str, Any]:
        project: dict[str, Any] = {
            "path": str(path), "branch": None,
            "name": "No project" if path == self.loose.resolve() else path.name or str(path),
            "git": (path / ".git").exists(), "worktrees": [], "home": path == self.home,
        }
        if project["git"]:
            with suppress(WorkspaceError):
                trees = await git.worktrees(path)
                for tree in trees:
                    if Path(tree["path"]).resolve() == path:
                        project["branch"] = tree["branch"]
                # Only the main checkout lists its worktrees.
                if trees and Path(trees[0]["path"]).resolve() == path:
                    project["worktrees"] = [
                        {"path": str(Path(t["path"]).resolve()), "branch": t["branch"],
                         "name": t["branch"] or Path(t["path"]).name,
                         "managed": Path(t["path"]).is_relative_to(self.worktree_dir.resolve())}
                        for t in trees[1:]
                    ]
        return project

    def forget(self) -> None:
        """Read the folders' worktrees again the next time they are needed."""
        self._known.clear()

    async def known(self) -> set[str]:
        """Return the paths of the listed folders and worktrees."""
        if not self._known:
            await self.view()
        return {str(path) for path in self._known}

    async def resolve(self, space: str) -> Path:
        """Return the folder of a listed space.

        :raises WorkspaceError: when the page names any other folder.
        """
        path = Path(space)
        if path not in self._known or not path.is_dir():
            await self.view()
        if path not in self._known or not path.is_dir():
            raise WorkspaceError(f"{space} is not one of your open folders")
        return path

    async def file(self, space: str, name: str) -> Path:
        """Return a file's full path, refusing anything outside its space."""
        root = await self.resolve(space)
        path = root / name
        real = path.resolve()
        if not name or not real.is_relative_to(root) or real == root:
            raise WorkspaceError(f"{name!r} is outside this folder")
        if ".git" in real.relative_to(root).parts:
            raise WorkspaceError("Git's own files cannot be opened here")
        return path

    async def repo(self, space: str, name: str = "") -> Path:
        """Return the repository to use: the space itself, or one inside it."""
        root = await self.file(space, name) if name else await self.resolve(space)
        if not (root / ".git").exists():
            raise WorkspaceError("This folder is not a git repository")
        return root


def repositories(root: Path) -> list[str]:
    """Return the repositories in a folder: itself (``""``), else those one or two levels in."""
    if (root / ".git").exists():
        return [""]
    found = []
    for pattern in ("*/.git", "*/*/.git"):
        for path in sorted(root.glob(pattern)):
            parts = path.parent.relative_to(root).parts
            if not SKIPPED.intersection(parts) and not any(p.startswith(".") for p in parts):
                found.append("/".join(parts))
    return found


def around(root: Path) -> Path | None:
    """Return the repository that a folder is a part of."""
    # Some people keep the settings in their home folder in one.
    return next((p for p in root.parents if (p / ".git").exists() and p != Path.home()), None)


async def _tracked(root: Path) -> list[str]:
    text = await git.run(root, "ls-files", "-co", "--exclude-standard", "--deduplicate", "-z")
    return [p for p in text.split("\0") if p and not p.endswith("/")]


def _walk(root: Path) -> tuple[list[str], list[str]]:
    """Return the files outside any repository, and the repositories."""
    files: list[str] = []
    found: list[str] = []
    for folder, folders, names in os.walk(root):
        here = "" if folder == str(root) else Path(folder).relative_to(root).as_posix() + "/"
        if here and (".git" in folders or ".git" in names):
            folders.clear()
            found.append(here)
        else:
            folders[:] = [f for f in folders if f not in SKIPPED and not f.startswith(".")]
            files += [here + n for n in names if n != ".DS_Store"]
        if len(files) > FILE_LIMIT:
            break
    return files, found


async def list_files(root: Path) -> dict[str, Any]:
    """List a folder's files, leaving out what each repository ignores."""
    if (root / ".git").exists():
        files = await _tracked(root)
    else:
        files, found = await asyncio.to_thread(_walk, root)
        for some in batched(found, AT_ONCE, strict=False):
            listed = await asyncio.gather(*(_tracked(root / name) for name in some))
            for name, inside in zip(some, listed, strict=True):
                files += [name + p for p in inside]
    files.sort()
    return {"files": files[:FILE_LIMIT], "truncated": len(files) > FILE_LIMIT}


def read_file(path: Path) -> dict[str, Any]:
    """Read a text file, with the digest a later save must name."""
    if not path.is_file():
        raise WorkspaceError(f"{path.name} does not exist")
    size = path.stat().st_size
    if size > TEXT_LIMIT:
        return {"text": None, "digest": None, "size": size, "reason": "too_large"}
    content = path.read_bytes()
    try:
        text = content.decode("utf-8")
        if "\0" in text:
            raise ValueError
    except ValueError:
        return {"text": None, "digest": digest(content), "size": size, "reason": "binary"}
    return {"text": text, "digest": digest(content), "size": size, "reason": None}


def write_file(path: Path, text: str, expected: str | None) -> str:
    """Save a file unless it changed since the page read it.

    :param path: the file.
    :param text: its new content.
    :param expected: the digest the page last read, or ``None`` for a new file.
    :returns: the new content's digest.
    :raises Conflict: when the file on disk is not the one the page read.
    """
    current = digest(path.read_bytes()) if path.is_file() else None
    if current != expected:
        raise Conflict(
            f"{path.name} already exists" if expected is None
            else f"{path.name} changed on disk after you opened it"
        )
    content = text.encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    # In place, so the file keeps its permissions, links and watchers.
    path.write_bytes(content)
    return digest(content)


def move_file(path: Path, target: Path) -> None:
    """Rename a file or folder."""
    if not path.exists():
        raise WorkspaceError(f"{path.name} does not exist")
    if target.exists():
        raise WorkspaceError(f"{target.name} already exists")
    target.parent.mkdir(parents=True, exist_ok=True)
    path.rename(target)


def delete_file(path: Path) -> None:
    """Delete a file or folder."""
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
    elif path.exists() or path.is_symlink():
        path.unlink()
    else:
        raise WorkspaceError(f"{path.name} does not exist")


async def search(root: Path, query: str) -> dict[str, Any]:
    """Find text in a folder's files, ignoring case.

    :returns: up to :data:`SEARCH_LIMIT` matching lines.
    """
    hits: list[dict[str, Any]] = []
    for some in batched(await asyncio.to_thread(repositories, root), AT_ONCE, strict=False):
        texts = await asyncio.gather(*(git.run(
            root / name, "grep", "--untracked", "-I", "-n", "-i", "-F", "-z", "--no-color",
            "-e", query, ok=(0, 1),
        ) for name in some))
        for name, text in zip(some, texts, strict=True):
            for line in text.split("\n"):
                if line.count("\0") < 2:
                    continue
                path, number, content = line.split("\0", 2)
                hits.append({"path": f"{name}/{path}" if name else path, "line": int(number),
                             "text": content.strip()[:300]})
                if len(hits) >= SEARCH_LIMIT:
                    return {"hits": hits, "truncated": True}
    return {"hits": hits, "truncated": False}
