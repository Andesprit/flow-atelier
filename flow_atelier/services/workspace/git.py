"""Git for the workspace: what changed, commits, worktrees and turn snapshots.

Every call runs the user's own ``git`` with their configuration, hooks and
credentials: a commit made here must be the one their terminal would make.
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import tempfile
from contextlib import suppress
from pathlib import Path
from typing import Any

from flow_atelier.services.executor.base import child_environ

EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
# Untracked files over this size are listed without counting their lines.
COUNT_LIMIT = 1_000_000
PATCH_LIMIT = 400_000
# File names are sent on standard input, and never read as patterns.
LISTED = ("--pathspec-from-file=-", "--pathspec-file-nul")
LITERAL = {"GIT_LITERAL_PATHSPECS": "1"}


class WorkspaceError(ValueError):
    """Something the person has to fix, in words the page can show."""


async def run(
    cwd: Path | str,
    *args: str,
    program: str = "git",
    env: dict[str, str] | None = None,
    data: str | None = None,
    timeout: float = 60,
    ok: tuple[int, ...] = (0,),
) -> str:
    """Run one command and return its output.

    :param cwd: the directory to run in.
    :param args: arguments after the program name.
    :param program: the executable; ``git`` unless given.
    :param env: variables added to the inherited environment.
    :param data: text for standard input.
    :param timeout: seconds before the command is killed.
    :param ok: exit codes that count as success.
    :returns: standard output.
    :raises WorkspaceError: when the program is missing, fails or times out.
    """
    if not shutil.which(program):
        raise WorkspaceError(f"{program} is not installed on this computer")
    proc = await asyncio.create_subprocess_exec(
        program, *args, cwd=str(cwd),
        env={**child_environ(), "GIT_TERMINAL_PROMPT": "0", "GH_PROMPT_DISABLED": "1",
             **(env or {})},
        stdin=asyncio.subprocess.PIPE if data is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await asyncio.wait_for(
            proc.communicate(data.encode() if data is not None else None), timeout
        )
    except TimeoutError:
        raise WorkspaceError(f"{program} {args[0]} took longer than {timeout:g} seconds") from None
    finally:
        if proc.returncode is None:
            with suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()
    if proc.returncode not in ok:
        reason = (err or out).decode(errors="replace").strip()
        raise WorkspaceError(reason or f"{program} {args[0]} failed")
    return out.decode(errors="replace")


async def has_commit(root: Path) -> bool:
    """Return whether the checkout has a commit yet."""
    try:
        await run(root, "rev-parse", "--verify", "-q", "HEAD")
    except WorkspaceError:
        return False
    return True


async def base_branch(root: Path) -> str | None:
    """Return the branch work is compared with: the remote's default, else main or master."""
    with suppress(WorkspaceError):
        return (await run(root, "rev-parse", "--abbrev-ref", "origin/HEAD")).strip()
    for name in ("origin/main", "origin/master", "main", "master"):
        with suppress(WorkspaceError):
            await run(root, "rev-parse", "--verify", "-q", name)
            return name
    return None


async def compare_ref(root: Path, scope: str) -> str:
    """Return the commit that ``scope`` compares the working files with.

    :param root: the checkout.
    :param scope: ``uncommitted``, or ``branch`` for everything since the base branch.
    """
    if not await has_commit(root):
        return EMPTY_TREE
    if scope == "branch" and (base := await base_branch(root)):
        with suppress(WorkspaceError):
            return (await run(root, "merge-base", base, "HEAD")).strip()
    return "HEAD"


def _counts(text: str) -> dict[str, tuple[int | None, int | None]]:
    """Read ``git diff --numstat -z``: the added and removed lines of each file."""
    fields = text.split("\0")
    counts: dict[str, tuple[int | None, int | None]] = {}
    index = 0
    while index < len(fields) and fields[index]:
        added, removed, path = fields[index].split("\t", 2)
        if not path:  # A rename puts its two names in the next two fields.
            path = fields[index + 2]
            index += 2
        counts[path] = tuple(None if n == "-" else int(n) for n in (added, removed))  # type: ignore
        index += 1
    return counts


def _names(text: str) -> list[dict[str, Any]]:
    """Read ``git diff --name-status -z`` into one entry for each file."""
    fields = text.split("\0")
    files = []
    index = 0
    while index < len(fields) and fields[index]:
        code = fields[index][0]
        old = None
        if code in "RC":
            old, path = fields[index + 1], fields[index + 2]
            index += 3
        else:
            path = fields[index + 1]
            index += 2
        files.append({"path": path, "old_path": old, "status": code})
    return files


def _lines(path: Path) -> int | None:
    """Count the lines of a new file; ``None`` for a binary or very large one."""
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > COUNT_LIMIT:
            return None
        content = path.read_bytes()
    except OSError:
        return None
    if b"\0" in content[:8000]:
        return None
    return content.count(b"\n") + (not content.endswith(b"\n") and bool(content))


async def changed_between(root: Path, old: str, new: str | None = None) -> list[dict[str, Any]]:
    """List the files that differ between two trees, or a tree and the working files."""
    refs = [old] if new is None else [old, new]
    names, counts = await asyncio.gather(
        run(root, "diff", "--name-status", "-M", "-z", *refs, env={"GIT_OPTIONAL_LOCKS": "0"}),
        run(root, "diff", "--numstat", "-M", "-z", *refs, env={"GIT_OPTIONAL_LOCKS": "0"}),
    )
    numbers = _counts(counts)
    files = _names(names)
    for file in files:
        file["added"], file["removed"] = numbers.get(file["path"], (None, None))
    return files


async def changes(root: Path, scope: str = "uncommitted") -> dict[str, Any]:
    """Describe the checkout's branch and every changed file.

    :param root: the checkout.
    :param scope: ``uncommitted``, or ``branch`` for everything since the base branch.
    """
    status = await run(
        root, "status", "--porcelain=v2", "--branch", "-z", "-uall",
        env={"GIT_OPTIONAL_LOCKS": "0"},
    )
    branch: dict[str, Any] = {"name": None, "upstream": None, "ahead": 0, "behind": 0}
    untracked = []
    conflicts = set()
    for field in status.split("\0"):
        if field.startswith("# branch.head "):
            name = field.removeprefix("# branch.head ")
            branch["name"] = None if name == "(detached)" else name
        elif field.startswith("# branch.upstream "):
            branch["upstream"] = field.removeprefix("# branch.upstream ")
        elif field.startswith("# branch.ab "):
            ahead, behind = field.removeprefix("# branch.ab ").split()
            branch.update(ahead=int(ahead), behind=-int(behind))
        elif field.startswith("? "):
            untracked.append(field[2:])
        elif field.startswith("u "):
            conflicts.add(field.split(" ", 10)[10])
    base = await base_branch(root)
    files = await changed_between(root, await compare_ref(root, scope))
    known = {file["path"] for file in files}
    for file in files:
        if file["path"] in conflicts:
            file["status"] = "U"
    # A nested repository shows up as one untracked folder; it has its own changes.
    files += [
        {"path": path, "old_path": None, "status": "?", "added": _lines(root / path),
         "removed": 0}
        for path in untracked if path not in known and not path.endswith("/")
    ]
    files.sort(key=lambda file: file["path"])
    for file in files:
        # Lets the page read a diff again only when its file was written.
        with suppress(OSError):
            file["edited"] = os.lstat(root / file["path"]).st_mtime
    return {"branch": branch, "base": base, "files": files}


async def patch(root: Path, path: str, old_path: str | None, old: str,
                new: str | None = None) -> str:
    """Return the diff of one file between two trees, or a tree and the working files."""
    paths = [p for p in (old_path, path) if p]
    refs = [old] if new is None else [old, new]
    text = await run(
        root, "diff", "--no-color", "--no-ext-diff", "-M", *refs, "--", *paths,
        env={"GIT_OPTIONAL_LOCKS": "0", "GIT_LITERAL_PATHSPECS": "1"},
    )
    if not text and new is None and (root / path).is_file():
        text = await run(
            root, "diff", "--no-color", "--no-ext-diff", "--no-index", "--", os.devnull, path,
            ok=(0, 1),
        )
    if len(text) > PATCH_LIMIT:
        cut = text.rfind("\n", 0, PATCH_LIMIT)
        text = text[: cut + 1] + "\\ This diff is too long to show in full\n"
    return text


async def commit(root: Path, message: str, paths: list[str]) -> str:
    """Commit the working version of ``paths`` and nothing else.

    :returns: the new commit's short id.
    """
    if not message.strip():
        raise WorkspaceError("Write a commit message first")
    if not paths:
        raise WorkspaceError("Choose at least one file to commit")
    # Only files that exist are added: git refuses the name of one that ``git rm`` removed.
    if there := [path for path in paths if os.path.lexists(root / path)]:
        await run(root, "add", "-A", *LISTED, data="\0".join(there), env=LITERAL)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", delete_on_close=False) as text:
        text.write(message.strip() + "\n")
        text.close()
        # The user's hooks run here and may be slow.
        await run(
            root, "commit", "--only", "-F", text.name, *LISTED, data="\0".join(paths),
            env=LITERAL, timeout=600,
        )
    return (await run(root, "rev-parse", "--short", "HEAD")).strip()


async def push(root: Path) -> str:
    """Push the current branch, setting its upstream the first time."""
    name = (await run(root, "branch", "--show-current")).strip()
    if not name:
        raise WorkspaceError("Check out a branch before pushing")
    remotes = (await run(root, "remote")).split()
    if not remotes:
        raise WorkspaceError("This repository has no remote to push to")
    try:
        await run(root, "rev-parse", "--abbrev-ref", "@{upstream}")
        await run(root, "push", timeout=600)
    except WorkspaceError as exc:
        if "upstream" not in str(exc):
            raise
        remote = "origin" if "origin" in remotes else remotes[0]
        await run(root, "push", "-u", remote, "HEAD", timeout=600)
    return name


async def pull_request(root: Path) -> dict[str, Any] | None:
    """Return the current branch's pull request, or ``None`` when it has none."""
    try:
        text = await run(
            root, "pr", "view", "--json", "number,title,url,state,isDraft", program="gh",
        )
    except WorkspaceError as exc:
        if "no pull requests found" in str(exc):
            return None
        raise
    found = json.loads(text)
    return {**{k: found[k] for k in ("number", "title", "url", "state")},
            "draft": found["isDraft"]}


async def create_pull_request(root: Path, title: str, body: str, draft: bool) -> str:
    """Open a pull request for the pushed branch and return its address."""
    if not title.strip():
        raise WorkspaceError("Write a title for the pull request")
    args = ["pr", "create", "--title", title.strip(), "--body-file", "-"]
    if draft:
        args.append("--draft")
    out = await run(root, *args, program="gh", data=body, timeout=120)
    return out.strip().splitlines()[-1]


# --- Snapshots ---------------------------------------------------------------


async def snapshot(root: Path, ref: str | None = None) -> str:
    """Save every file git does not ignore as a commit no branch shows.

    The user's index and branch stay untouched: the files are added to a copy
    of the index.

    :param root: the checkout.
    :param ref: a hidden ref that keeps the snapshot, or ``None`` for a
        short-lived one that git may drop later.
    :returns: the snapshot's commit id.
    """
    index = Path((await run(root, "rev-parse", "--path-format=absolute", "--git-path",
                            "index")).strip())
    with tempfile.TemporaryDirectory(prefix="atelier-index-") as scratch:
        copy = Path(scratch) / "index"
        if index.is_file():  # Keeps git from reading every unchanged file again.
            shutil.copyfile(index, copy)
        env = {
            "GIT_INDEX_FILE": str(copy),
            "GIT_AUTHOR_NAME": "Atelier", "GIT_AUTHOR_EMAIL": "atelier@localhost",
            "GIT_COMMITTER_NAME": "Atelier", "GIT_COMMITTER_EMAIL": "atelier@localhost",
        }
        await run(root, "-c", "advice.addEmbeddedRepo=false", "add", "-A", "--ignore-errors",
                  env=env, ok=(0, 1))
        tree = (await run(root, "write-tree", env=env)).strip()
        commit_id = (await run(root, "commit-tree", tree, "-m", "atelier snapshot",
                               env=env)).strip()
    if ref:
        await run(root, "update-ref", ref, commit_id)
    return commit_id


async def restore(root: Path, target: str, paths: list[str] | None = None,
                  now: str | None = None) -> list[str]:
    """Put files back as they were in ``target``, removing ones made since.

    A file git ignores is never removed: no snapshot has a copy of it from before.

    :param root: the checkout.
    :param target: a snapshot, or any commit.
    :param paths: only these files, or ``None`` for all of them.
    :param now: a snapshot of the files as they are, when the caller just took one.
    :returns: the paths that changed.
    :raises WorkspaceError: when some file could not be changed; the others were.
    """
    now = now or await snapshot(root)
    text = await run(root, "diff", "--name-status", "--no-renames", "-z", target, now)
    wanted = None if paths is None else set(paths)
    files = {f["path"]: f["status"] for f in _names(text) if wanted is None or f["path"] in wanted}
    # The old ignore rules come back first: they say which of the new files to leave alone.
    rules = {p: status for p, status in files.items() if Path(p).name == ".gitignore"}
    done = await _put_back(root, target, rules)
    rest = {p: status for p, status in files.items() if p not in rules}
    if made := [p for p, status in rest.items() if status == "A"]:
        ignored = await run(root, "check-ignore", "--no-index", "-z", "--stdin",
                            data="\0".join(made), ok=(0, 1))
        for path in ignored.split("\0")[:-1]:
            rest.pop(path, None)
    return done + await _put_back(root, target, rest)


async def _put_back(root: Path, target: str, files: dict[str, str]) -> list[str]:
    """Remove the added files among ``files``, then write the others as in ``target``."""
    changed, failed = [], []
    # Removing goes first: a new file may be in the way of an old folder, or have the
    # same name in other letters on a disk that does not tell them apart.
    for path in (p for p, status in files.items() if status == "A"):
        made = root / path
        if made.is_dir() and not made.is_symlink():  # Another repository inside this one.
            continue
        try:
            made.unlink(missing_ok=True)
        except OSError as exc:
            failed.append(f"{path}: {exc.strerror}")
            continue
        changed.append(path)
        with suppress(OSError):  # Stops at the first folder that still holds something.
            for parent in made.parents:
                if parent == root:
                    break
                parent.rmdir()
    back = [p for p, status in files.items() if status != "A"]
    if back:
        try:
            await run(root, "restore", f"--source={target}", "--worktree", *LISTED,
                      data="\0".join(back), env=LITERAL)
        except WorkspaceError as exc:
            failed.append(str(exc))
        changed += back
    if changed:  # What was staged for these files is older than what they hold now.
        await run(root, "reset", "-q", *LISTED, data="\0".join(changed), env=LITERAL)
    if failed:
        raise WorkspaceError("Some files could not be restored. " + " ".join(failed))
    return changed


async def drop_snapshots(root: Path, prefix: str) -> None:
    """Forget the hidden refs under ``prefix`` so git can reclaim their space."""
    refs = await run(root, "for-each-ref", "--format=delete %(refname)", prefix)
    if refs:
        await run(root, "update-ref", "--stdin", data=refs)


# --- Worktrees ---------------------------------------------------------------


async def worktrees(root: Path) -> list[dict[str, Any]]:
    """List the checkout and its worktrees, the main one first."""
    found = []
    text = await run(root, "worktree", "list", "--porcelain", "-z")
    for block in text.split("\0\0"):
        entry: dict[str, Any] = {"path": None, "branch": None}
        fields = [field for field in block.split("\0") if field]
        for field in fields:
            key, _, value = field.partition(" ")
            if key == "worktree":
                entry["path"] = value
            elif key == "branch":
                entry["branch"] = value.removeprefix("refs/heads/")
        if entry["path"] and not any(f.startswith(("prunable", "bare")) for f in fields):
            found.append(entry)
    return found


async def branches(root: Path) -> list[str]:
    """List local branches, the most recently used first."""
    text = await run(
        root, "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"
    )
    return text.split("\n")[:-1]


async def add_worktree(root: Path, folder: Path, branch: str, base: str | None) -> Path:
    """Check out ``branch`` in its own folder, creating it from ``base`` when new.

    :returns: the new checkout.
    """
    try:
        await run(root, "check-ref-format", "--branch", branch)
    except WorkspaceError:
        raise WorkspaceError(f"{branch!r} is not a valid branch name") from None
    slug = "".join(c if c.isalnum() or c in "._-" else "-" for c in branch).strip(".-")
    path = folder / (slug or "worktree")
    if path.exists():
        raise WorkspaceError(f"{path} already exists")
    folder.mkdir(parents=True, exist_ok=True)
    if branch in await branches(root):
        await run(root, "worktree", "add", str(path), branch, timeout=300)
    else:
        await run(root, "worktree", "add", "--no-track", "-b", branch, str(path),
                  base or "HEAD", timeout=300)
    return path.resolve()


async def remove_worktree(root: Path, path: Path, force: bool) -> None:
    """Delete a worktree's folder. Its branch stays."""
    args = ["worktree", "remove", *(["--force"] if force else []), str(path)]
    await run(root, *args, timeout=300)
