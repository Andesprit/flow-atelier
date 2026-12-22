"""Git for the workspace: what changed, commits, worktrees and turn snapshots.

Every call runs the user's own ``git`` with their configuration, hooks and
credentials: a commit made here must be the one their terminal would make.
"""
from __future__ import annotations

import asyncio
import os
import re
import shutil
import sys
import tempfile
from collections.abc import Callable
from contextlib import suppress
from itertools import batched
from pathlib import Path
from typing import Any
from weakref import WeakValueDictionary

from flow_atelier.services.executor.base import child_environ

EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
# Untracked files over this size are listed without counting their lines.
COUNT_LIMIT = 1_000_000
PATCH_LIMIT = 400_000
# File names are sent on standard input, and never read as patterns.
LISTED = ("--pathspec-from-file=-", "--pathspec-file-nul")
LITERAL = {"GIT_LITERAL_PATHSPECS": "1"}
# Who makes the commits that no branch shows.
AUTHOR = {
    "GIT_AUTHOR_NAME": "Atelier", "GIT_AUTHOR_EMAIL": "atelier@localhost",
    "GIT_COMMITTER_NAME": "Atelier", "GIT_COMMITTER_EMAIL": "atelier@localhost",
}


class WorkspaceError(ValueError):
    """Something the person has to fix, in words the page can show."""


class Conflict(WorkspaceError):
    """Two sides changed the same thing."""


_still: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()


def still(root: Path | str) -> asyncio.Lock:
    """Return the lock that keeps a folder's files as they are.

    Held to change many files at once, and to save them before a turn: a turn
    that began halfway would take the rest of the change for its own.
    """
    return _still.setdefault(str(root), asyncio.Lock())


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
    async def between() -> list[dict[str, Any]]:
        return await changed_between(root, await compare_ref(root, scope))

    status, base, files = await asyncio.gather(
        run(root, "status", "--porcelain=v2", "--branch", "-z", "-uall",
            env={"GIT_OPTIONAL_LOCKS": "0"}),
        base_branch(root), between(),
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
    known = {file["path"] for file in files}
    for file in files:
        if file["path"] in conflicts:
            file["status"] = "U"
    # A nested repository shows up as one untracked folder; it has its own changes.
    new = [path for path in untracked if path not in known and not path.endswith("/")]

    def read() -> None:
        files.extend({"path": path, "old_path": None, "status": "?",
                      "added": _lines(root / path), "removed": 0} for path in new)
        for file in files:
            # Lets the page read a diff again only when its file was written.
            with suppress(OSError):
                file["edited"] = os.lstat(root / file["path"]).st_mtime

    await asyncio.to_thread(read)
    files.sort(key=lambda file: file["path"])
    return {"branch": branch, "base": base, "files": files}


async def patch(root: Path, path: str, old_path: str | None, old: str,
                new: str | None = None, spaces: bool = True) -> str:
    """Return the diff of one file between two trees, or a tree and the working files.

    :param spaces: ``False`` leaves out lines where only spaces changed.
    """
    paths = [p for p in (old_path, path) if p]
    refs = [old] if new is None else [old, new]
    env = {"GIT_OPTIONAL_LOCKS": "0", "GIT_LITERAL_PATHSPECS": "1"}
    text = await run(
        root, "diff", "--no-color", "--no-ext-diff", "-M", *([] if spaces else ["-w"]),
        *refs, "--", *paths, env=env,
    )
    if not text and new is None and (root / path).is_file() and (
        # Empty also when only spaces changed in a file git knows.
        spaces or not await run(root, "ls-files", "--", path, env=env)
    ):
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


async def publish(root: Path, name: str, private: bool) -> str:
    """Make a repository on GitHub for this one, push the branch, and return its address."""
    if not re.fullmatch(r"([\w.-]+/)?[\w.-]+", name) or name.startswith("-"):
        raise WorkspaceError("Write a name for the repository, such as shop or team/shop")
    out = await run(root, "repo", "create", name, "--private" if private else "--public",
                    "--source", ".", "--push", program="gh", timeout=600)
    return next((word for word in out.split() if word.startswith("https://")), "")


async def fetch(root: Path) -> None:
    """Learn what is new on the server, without changing any file."""
    await run(root, "fetch", "--prune", timeout=600)


async def pull(root: Path) -> None:
    """Bring the commits that :func:`fetch` found into the branch, when none has to be merged."""
    try:
        await run(root, "merge", "--ff-only", "@{upstream}", timeout=600)
    except WorkspaceError as exc:
        if "fast-forward" not in str(exc):
            raise
        raise WorkspaceError(
            "This branch and the server both have new commits. Merge or rebase them in a "
            "terminal, or ask the agent to do it."
        ) from exc


async def switch(root: Path, branch: str, create: bool) -> None:
    """Move the folder to another branch, or to a new one that starts here.

    Changes that are not committed come along; git refuses when they do not fit.
    """
    await _check_branch(root, branch)
    await run(root, "switch", *(["-c"] if create else []), branch, timeout=300)


async def commits(root: Path, limit: int, skip: int = 0) -> list[dict[str, Any]]:
    """List the current branch's commits, the newest first.

    ``pushed`` is ``False`` for one that no server branch has, when there is a server.
    """
    if not await has_commit(root):
        return []
    text, mine, remotes = await asyncio.gather(
        run(root, "log", "-z", "--no-show-signature", "--format=%H%x00%P%x00%an%x00%at%x00%s",
            f"--max-count={limit}", f"--skip={skip}", "HEAD"),
        run(root, "rev-list", f"--max-count={skip + limit}", "HEAD", "--not", "--remotes"),
        run(root, "remote"),
    )
    unpushed = set(mine.split()) if remotes else set()
    return [
        {"id": id, "parent": parents.split(" ")[0] or None, "author": author, "at": int(at),
         "subject": subject, "pushed": id not in unpushed}
        for id, parents, author, at, subject in batched(text.split("\0")[:-1], 5, strict=True)
    ]


async def parent_of(root: Path, commit_id: str) -> str:
    """Return the first parent of a commit, or the empty tree for the very first one."""
    with suppress(WorkspaceError):
        return (await run(root, "rev-parse", "--verify", "-q", f"{commit_id}^")).strip()
    return EMPTY_TREE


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
            # By its time, git knows which files may have changed within the same second.
            shutil.copy2(index, copy)
        env = {"GIT_INDEX_FILE": str(copy), **AUTHOR}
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
    # Git ignores these now, such as a file with keys, so no snapshot has what they hold.
    for path in await ignored(root, [p for p, status in files.items()
                                      if status == "D" and os.path.lexists(root / p)]):
        files.pop(path, None)
    # The old ignore rules come back first: they say which of the new files to leave alone.
    rules = {p: status for p, status in files.items() if Path(p).name == ".gitignore"}
    done = await _put_back(root, target, rules)
    rest = {p: status for p, status in files.items() if p not in rules}
    for path in await ignored(root, [p for p, status in rest.items() if status == "A"]):
        rest.pop(path, None)
    return done + await _put_back(root, target, rest)


async def ignored(root: Path, paths: list[str]) -> list[str]:
    """Return those of ``paths`` that the ignore rules name, as they are now."""
    if not paths:
        return []
    return (await run(root, "check-ignore", "--no-index", "-z", "--stdin",
                      data="\0".join(paths), ok=(0, 1))).split("\0")[:-1]


async def ignores_workflows(root: Path) -> bool:
    """Whether a new worktree comes without the project's workflows."""
    return bool(await ignored(root, [".atelier/conduits/new/conduit.yaml"]))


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
    back = []
    for path, status in files.items():
        if status in ("D", "T") and (root / path).is_dir() and not (root / path).is_symlink():
            # Git would delete all that is in it.
            failed.append(f"{path}: a folder has this name now")
        elif status != "A":
            back.append(path)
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


async def check_same(root: Path, other: Path) -> None:
    """Refuse two folders that are not checkouts of one repository."""
    folders = [await run(path, "rev-parse", "--path-format=absolute", "--git-common-dir")
               for path in (root, other)]
    if folders[0] != folders[1]:
        raise WorkspaceError("These two folders are not copies of the same repository")


async def bring(root: Path, source: Path) -> tuple[str, list[str]]:
    """Put the work of another checkout of the same repository in this one's files.

    That is what its branch and its working files hold and this checkout does not. Nothing is
    committed. When both sides changed the same lines, nothing changes at all.

    :returns: a snapshot of the files as they were, and the paths that changed.
    :raises WorkspaceError: when the two sides do not fit together.
    """
    await check_same(root, source)
    theirs = (await run(source, "rev-parse", "HEAD")).strip()
    base = (await run(root, "merge-base", "HEAD", theirs)).strip()
    now = await snapshot(root, "refs/atelier/brought")
    sides = [(await run(root, "commit-tree", f"{side}^{{tree}}", "-p", base, "-m", "atelier",
                        env=AUTHOR)).strip() for side in (now, await snapshot(source))]
    merged, *clashes = (await run(root, "merge-tree", "--write-tree", "--name-only", "-z",
                                  "--no-messages", *sides, ok=(0, 1))).split("\0")[:-1]
    if clashes:
        names = ", ".join(clashes[:5]) + (" and more" if len(clashes) > 5 else "")
        raise Conflict(f"Both sides changed the same lines in {names}. Nothing was changed.")
    return now, await restore(root, merged, None, now)


async def keep_snapshots(root: Path, refs: dict[str, str]) -> None:
    """Give snapshots more hidden refs, so they outlive the ones they have.

    :param refs: the snapshot each new ref names. One that git already dropped is left out.
    """
    if not refs:
        return
    known = await run(root, "cat-file", "--batch-check=%(objectname) %(objecttype)",
                      data="\n".join(refs.values()) + "\n")
    there = {line.split(" ")[0] for line in known.splitlines() if line.endswith(" commit")}
    data = "".join(f"update {ref} {id}\n" for ref, id in refs.items() if id in there)
    if data:
        await run(root, "update-ref", "--stdin", data=data)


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
                entry["path"] = str(Path(value))  # Git writes C:/ on Windows.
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


async def remote_branches(root: Path) -> list[str]:
    """List the branches only the server has, without the server's own name."""
    text = await run(
        root, "for-each-ref", "--sort=-committerdate", "--format=%(refname:lstrip=3)",
        "refs/remotes",
    )
    here = set(await branches(root))
    names = dict.fromkeys(name for name in text.split("\n") if name and name != "HEAD")
    return [name for name in names if name not in here]


async def _check_branch(root: Path, branch: str) -> None:
    try:
        await run(root, "check-ref-format", "--branch", branch)
    except WorkspaceError:
        raise WorkspaceError(f"{branch!r} is not a valid branch name") from None


def worktree_path(folder: Path, branch: str) -> Path:
    """Return where a branch is checked out in a folder for worktrees."""
    slug = "".join(c if c.isalnum() or c in "._-" else "-" for c in branch).strip(".-")
    return folder / (slug or "worktree")


async def add_worktree(root: Path, folder: Path, branch: str, base: str | None) -> Path:
    """Check out ``branch`` in its own folder, creating it from ``base`` when new.

    :returns: the new checkout.
    """
    await _check_branch(root, branch)
    path = worktree_path(folder, branch)
    if path.exists():
        raise WorkspaceError(f"{path} already exists")
    folder.mkdir(parents=True, exist_ok=True)
    if branch in await branches(root):
        await run(root, "worktree", "add", str(path), branch, timeout=300)
    else:
        await run(root, "worktree", "add", "--no-track", "-b", branch, str(path),
                  base or "HEAD", timeout=300)
    return path.resolve()


async def restore_worktree(root: Path, path: Path, branch: str, commit: str) -> None:
    """Check out a worktree again where it was, on its branch when that is free."""
    await run(root, "worktree", "prune")
    path.parent.mkdir(parents=True, exist_ok=True)
    if any(tree["branch"] == branch for tree in await worktrees(root)):
        what = ["--detach", str(path), commit]
    elif branch in await branches(root):
        what = [str(path), branch]
    else:
        what = ["-b", branch, str(path), commit] if branch else ["--detach", str(path), commit]
    await run(root, "worktree", "add", *what, timeout=300)


async def repair_worktrees(root: Path) -> None:
    """Tell the worktrees of a repository that was moved where it is now."""
    await run(root, "worktree", "repair")


def _leads(link: Path) -> Path:
    """Return the path in a file of Git, which may be seen from the folder of the file."""
    text = link.read_text(encoding="utf-8").removeprefix("gitdir:").strip()
    return Path(os.path.normpath(link.parent / text))


def main_of(tree: Path) -> Path | None:
    """Return the main folder of a worktree, which may be gone, or ``None`` for others."""
    with suppress(OSError):
        link = _leads(tree / ".git")
        if link.parent.name == "worktrees":
            return link.parents[2]
    return None


async def repair_worktree(root: Path, old: str, new: Path) -> None:
    """Tell a repository where one of its worktrees is now, when it had one at ``old``."""
    for link in (root / ".git/worktrees").glob("*/gitdir"):
        if _leads(link).parent == Path(old):
            await run(root, "worktree", "repair", str(new))


async def remove_worktree(root: Path, path: Path, force: bool) -> None:
    """Delete a worktree's folder. Its branch stays, unless all of it is in another one."""
    branch = (await run(path, "branch", "--show-current")).strip()
    args = ["worktree", "remove", *(["--force"] if force else []), str(path)]
    await run(root, *args, timeout=300)
    if branch.startswith("atelier/"):  # Named here, so nobody else counts on it.
        with suppress(WorkspaceError):
            await run(root, "branch", "-d", branch)


async def start(folder: Path, name: str) -> Path:
    """Make a new folder with a repository in it, ready for worktrees."""
    path = folder / name.strip()
    if path.parent != folder or name.strip().startswith("."):
        raise WorkspaceError("Write a name for the new folder, without slashes")
    if path.exists():
        raise WorkspaceError(f"{path} already exists")
    path.mkdir()
    await run(path, "init")
    with suppress(WorkspaceError):  # Git may not know the person's name yet.
        await run(path, "commit", "--allow-empty", "--message", "Start")
    return path.resolve()


def delete_folder(path: Path) -> None:
    """Delete a folder with all in it, also what Git made read-only, which Windows keeps."""
    def again(remove: Callable[[str], Any], name: str, _: BaseException) -> None:
        os.chmod(name, 0o600)
        remove(name)

    shutil.rmtree(path, onexc=again if sys.platform == "win32" else None)


async def clone(address: str, folder: Path) -> Path:
    """Copy a repository into a new folder inside ``folder``.

    :param address: anything ``git clone`` takes, or ``owner/name`` for one on GitHub.
    :returns: the new folder.
    """
    address = address.strip()
    if re.fullmatch(r"[\w.-]+/[\w.-]+", address):
        address = f"https://github.com/{address}"
    name = re.split(r"[/:\\]", address.rstrip("/\\"))[-1].removesuffix(".git")
    if not name or name.startswith(".") or address.startswith("-"):
        raise WorkspaceError("Write the address of a repository")
    path = folder / name
    if path.exists():
        raise WorkspaceError(f"{path} already exists")
    try:
        await run(folder, "clone", "--", address, str(path), timeout=1800)
    except BaseException:  # A stopped copy would be in the way of the next try.
        with suppress(OSError):
            delete_folder(path)
        raise
    return path.resolve()
