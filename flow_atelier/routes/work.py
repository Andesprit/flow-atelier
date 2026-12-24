"""The workspace API: folders, files, git, terminals and agent chats."""
from __future__ import annotations

import asyncio
import contextlib
import json
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi import Path as PathParam
from pydantic import BaseModel, ConfigDict, Field
from starlette.requests import HTTPConnection

from flow_atelier.services.api.awake import can_stay_awake
from flow_atelier.services.api.base import origin_allowed, websocket_authenticated
from flow_atelier.services.api.phone import DEVICE
from flow_atelier.services.api.sites import running
from flow_atelier.services.workspace import editors, git, shown, spaces, words
from flow_atelier.services.workspace.agents import LEVELS, WORKFLOW, check_image
from flow_atelier.services.workspace.git import Conflict, WorkspaceError
from flow_atelier.services.workspace.hub import Page, Workspace
from flow_atelier.services.workspace.past import places
from flow_atelier.services.workspace.workflows import RUN

router = APIRouter(prefix="/work", tags=["workspace"])
sockets = APIRouter()
# A page in a sandbox can show no token. It has a key in its address.
previews = APIRouter()

Level = Literal["plan", "ask", "edits", "full"]
Scope = Literal["uncommitted", "branch"]
assert Level.__args__ == LEVELS  # type: ignore[attr-defined]


def open_workspace(connection: HTTPConnection) -> Workspace:
    """Return this server's workspace, opening it on first use."""
    workspace: Workspace = connection.app.state.workspace
    workspace.start()
    return workspace


async def get_workspace(request: Request) -> Any:
    """Provide the workspace to a route and turn its refusals into HTTP errors."""
    try:
        yield open_workspace(request)
    except Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except WorkspaceError as exc:
        raise HTTPException(422, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, str(exc.args[0] if exc.args else exc)) from exc
    except OSError as exc:
        raise HTTPException(422, exc.strerror or str(exc)) from exc


Work = Annotated[Workspace, Depends(get_workspace)]


class Body(BaseModel):
    """A request body that refuses fields it does not know."""

    model_config = ConfigDict(extra="forbid")


# --- Folders ---------------------------------------------------------------------


class Folder(Body):
    path: str


@router.get("/spaces")
async def list_spaces(work: Work) -> dict[str, Any]:
    """List open folders with their worktrees."""
    return {"spaces": await work.spaces.view(), "lost": work.lost()}


@router.get("/spaces/past")
async def past_spaces(work: Work) -> list[str]:
    """List the folders to add where agents or workflows worked before, the latest first."""
    listed = await work.spaces.view()
    known = {p["path"] for p in listed} | {w["path"] for p in listed for w in p["worktrees"]}
    runs = work.atelier.store.flow_projects(global_only=True).values()
    ran = sorted({str(p) for p in runs if Path(p).is_dir()})
    return [p for p in dict.fromkeys([*await asyncio.to_thread(places), *ran]) if p not in known]


class NewPlace(Body):
    path: str
    now: str


@router.post("/spaces/found")
async def found_space(body: NewPlace, work: Work) -> dict[str, str]:
    """Go on with the flows of a folder that was moved, renamed or deleted."""
    return {"path": await work.found(body.path, body.now)}


class NewFolder(Body):
    path: str
    name: str = Field("", max_length=100)


@router.post("/spaces")
async def add_space(body: NewFolder, work: Work) -> dict[str, str]:
    """List a folder, or a new one with this name inside it."""
    path = body.path
    if body.name:
        folder = Path(path).expanduser()
        if not folder.is_absolute() or not folder.is_dir():
            raise WorkspaceError("Choose an existing folder")
        path = str(await git.start(folder, body.name))
    return {"path": str(work.spaces.add(path))}


@router.post("/spaces/none")
async def no_project(work: Work) -> dict[str, str]:
    """List the folder for flows that are about no project."""
    return {"path": str(work.spaces.without())}


@router.delete("/spaces", status_code=204)
async def remove_space(path: str, work: Work) -> Response:
    work.spaces.remove(path)
    return Response(status_code=204)


class Settings(Body):
    archive_after: int | None = Field(None, ge=1, le=365)
    keep_awake: bool | None = None
    tidy_worktrees: bool | None = None


@router.get("/settings")
async def read_settings(work: Work) -> dict[str, Any]:
    """Return what the person chose for the workspace, and what this computer can do."""
    return {**work.spaces.settings, "can_stay_awake": can_stay_awake()}


@router.patch("/settings")
async def change_settings(body: Settings, work: Work) -> dict[str, Any]:
    """Change the settings that are named."""
    work.spaces.set(**body.model_dump(exclude_unset=True))
    work.tidy()
    return await read_settings(work)


@router.get("/limits")
async def read_limits(work: Work) -> list[dict[str, Any]]:
    """Return what is left of the plans of the agents, as far as they told."""
    return work.quotas.view()


@router.post("/limits")
async def look_at_limits(work: Work) -> list[dict[str, Any]]:
    """Ask the agents the person has used what is left of their plans."""
    await work.quotas.look()
    return work.quotas.view()


class Pasted(Body):
    text: str = Field(min_length=1, max_length=50_000)


class Found(Body):
    harness: str
    name: str


class Turned(Body):
    on: bool


@router.get("/tools")
def list_tools(work: Work) -> dict[str, Any]:
    """List the tool servers that every agent gets, and those that only one has."""
    return work.tools.view()


@router.post("/tools")
async def add_tools(body: Pasted, work: Work) -> dict[str, Any]:
    """Add servers from a command, a web address or the JSON from their docs."""
    added = work.tools.add(body.text)
    work.equip()
    return {**work.tools.view(), "added": added}


@router.post("/tools/found")
async def take_tools(body: Found, work: Work) -> dict[str, Any]:
    """Give every agent a server that one agent has."""
    work.tools.take(body.harness, body.name)
    work.equip()
    return work.tools.view()


@router.patch("/tools/{name}")
async def turn_tools(name: str, body: Turned, work: Work) -> dict[str, Any]:
    """Switch a server on or off."""
    work.tools.turn(name, body.on)
    work.equip()
    return work.tools.view()


@router.delete("/tools/{name}")
async def remove_tools(name: str, work: Work) -> dict[str, Any]:
    """Remove a server from the list."""
    work.tools.remove(name)
    work.equip()
    return work.tools.view()


@router.post("/tools/{name}/try")
async def try_tools(name: str, work: Work) -> dict[str, list[str]]:
    """Start a server and list what it can do."""
    return {"tools": await work.tools.attempt(name)}


class Clone(Body):
    address: str = Field(min_length=1, max_length=1000)
    folder: str


@router.post("/clone")
async def clone(body: Clone, work: Work) -> dict[str, str]:
    """Copy a repository into a folder and list it."""
    folder = Path(body.folder).expanduser()
    if not folder.is_absolute() or not folder.is_dir():
        raise WorkspaceError("Choose an existing folder")
    return {"path": str(work.spaces.add(str(await git.clone(body.address, folder))))}


class Action(Body):
    name: str = Field(min_length=1, max_length=60)
    command: str = Field(min_length=1, max_length=10_000)
    # Runs by itself in each new worktree.
    setup: bool = False


class Actions(Body):
    space: str
    actions: list[Action] = Field(max_length=50)


@router.put("/actions", status_code=204)
async def save_actions(body: Actions, work: Work) -> Response:
    """Save the commands a person runs often in a folder and its worktrees."""
    await work.spaces.resolve(body.space)
    work.spaces.set_actions(body.space, [action.model_dump() for action in body.actions])
    return Response(status_code=204)


@router.get("/editors")
def list_editors(work: Work) -> list[dict[str, str]]:
    """List the programs on this computer that can open a folder."""
    return editors.installed()


class Show(Body):
    space: str
    editor: str
    path: str = ""
    line: int | None = Field(None, ge=1)


@router.post("/editors", status_code=204)
async def show_in_editor(body: Show, work: Work) -> Response:
    """Open a folder, or one of its files, in another program on this computer."""
    root = await work.spaces.resolve(body.space)
    file = await work.spaces.file(body.space, body.path) if body.path else None
    editors.show(body.editor, root, file, body.line)
    return Response(status_code=204)


@router.get("/folders")
def list_folders(work: Work, path: str = "~") -> dict[str, Any]:
    """List the folders inside one, for the folder picker."""
    folder = Path(path).expanduser()
    if not folder.is_absolute() or not folder.is_dir():
        raise HTTPException(422, "Choose an existing folder")
    folder = folder.resolve()
    inside = []
    for child in folder.iterdir():
        with contextlib.suppress(OSError):
            if child.is_dir() and not child.name.startswith("."):
                inside.append({"name": child.name, "path": str(child),
                               "git": (child / ".git").exists()})
    inside.sort(key=lambda c: c["name"].lower())
    return {"path": str(folder), "folders": inside,
            "parent": str(folder.parent) if folder.parent != folder else None}


class NewWorktree(Body):
    space: str
    branch: str | None = None
    task: str = ""
    base: str | None = None


@router.post("/worktrees")
async def new_worktree(body: NewWorktree, work: Work) -> dict[str, str]:
    """Check out a branch in its own folder."""
    return await work.add_worktree(body.space, (body.branch or "").strip(), body.task, body.base)


@router.delete("/worktrees", status_code=204)
async def remove_worktree(work: Work, space: str, path: str, force: bool = False) -> Response:
    await work.remove_worktree(space, path, force)
    return Response(status_code=204)


@router.get("/branches")
async def list_branches(space: str, work: Work, repo: str = "") -> dict[str, Any]:
    root = await work.spaces.repo(space, repo)
    here, remote, base, trees = await asyncio.gather(
        git.branches(root), git.remote_branches(root), git.base_branch(root), git.worktrees(root))
    # Git has a branch open in one folder only.
    return {"branches": here, "remote": remote, "base": base, "trees": [
        tree for tree in trees if tree["branch"] and Path(tree["path"]).resolve() != root]}


# --- Files -----------------------------------------------------------------------


@router.get("/files")
async def list_files(space: str, work: Work) -> dict[str, Any]:
    return await spaces.list_files(await work.spaces.resolve(space))


@router.get("/file")
async def read_file(space: str, path: str, work: Work) -> dict[str, Any]:
    return spaces.read_file(await work.spaces.file(space, path))


@router.get("/raw")
async def show_file(space: str, path: str, request: Request, work: Work) -> Response:
    """Return a picture, sound, video or PDF as it is.

    A whole path may lead out of the folder: agents keep their screenshots anywhere.
    """
    file = Path(path) if Path(path).is_absolute() else await work.spaces.file(space, path)
    return shown.show(file, request.headers)


@router.get("/kept/{id}/{name}")
async def show_kept(id: Annotated[str, PathParam(pattern="^[0-9a-f]{32}$")], name: str,
                    request: Request, work: Work) -> Response:
    """Return a file that a message or a step of a flow came with."""
    return shown.show(Path(work.attachment(id, name)["path"]), request.headers)


@router.get("/kept/{id}/{name}/text")
async def read_kept(id: Annotated[str, PathParam(pattern="^[0-9a-f]{32}$")], name: str,
                    work: Work) -> dict[str, Any]:
    """Return the text of a file that a message came with."""
    return spaces.read_file(Path(work.attachment(id, name)["path"]))


class Preview(Body):
    """A page in a folder, or the only file of what an agent showed."""

    space: str = ""
    path: str
    kept: str = Field("", pattern="^([0-9a-f]{32})?$")


@router.post("/preview")
async def open_preview(body: Preview, request: Request, work: Work) -> dict[str, str]:
    """Give a web page in a folder an address that opens it in a sandbox."""
    if body.kept:
        file = Path(work.attachment(body.kept, body.path)["path"])
        root = file.parent
    else:
        root = await work.spaces.resolve(body.space)
        file = await work.spaces.file(body.space, body.path)
    return {"address": work.previews.open(root, file, request.scope.get(DEVICE),
                                          request.client and request.client.host)}


@previews.get(shown.PAGE + "{key}/{name:path}")
async def show_page(key: str, name: str, request: Request, work: Work) -> Response:
    return work.previews.answer(key, name, request.headers)


class SaveFile(Body):
    space: str
    path: str
    text: str = Field(max_length=spaces.TEXT_LIMIT)
    digest: str | None = None


@router.put("/file")
async def save_file(body: SaveFile, work: Work) -> dict[str, str]:
    path = await work.spaces.file(body.space, body.path)
    return {"digest": spaces.write_file(path, body.text, body.digest)}


class MoveFile(Body):
    space: str
    path: str
    to: str


@router.post("/file/move", status_code=204)
async def move_file(body: MoveFile, work: Work) -> Response:
    spaces.move_file(await work.spaces.file(body.space, body.path),
                     await work.spaces.file(body.space, body.to))
    return Response(status_code=204)


@router.delete("/file", status_code=204)
async def delete_file(space: str, path: str, work: Work) -> Response:
    await asyncio.to_thread(spaces.delete_file, await work.spaces.file(space, path))
    return Response(status_code=204)


@router.get("/search")
async def search(space: str, q: Annotated[str, Query(min_length=2, max_length=200)],
                 work: Work) -> dict[str, Any]:
    return await spaces.search(await work.spaces.resolve(space), q)


@router.get("/word")
async def find_word(space: str, word: Annotated[str, Query(min_length=1, max_length=200)],
                    path: str, line: int, work: Work) -> dict[str, Any]:
    """Find where a name in the code is defined or, asked from there, where it is used."""
    return await words.places(await work.spaces.resolve(space), word, path, line)


# --- Local sites ---------------------------------------------------------------------


@router.get("/sites")
async def list_sites(work: Work) -> list[dict[str, Any]]:
    """List the servers that run in the person's folders."""
    return await asyncio.to_thread(running, await work.spaces.known())


class Site(Body):
    port: int = Field(ge=1, le=65535)


@router.post("/sites")
async def open_site(body: Site, request: Request, work: Work) -> dict[str, Any]:
    """Tell a page where it finds a site that runs on this computer, with ways to point at it."""
    if work.address and body.port == urlsplit(work.address).port:
        raise WorkspaceError("Atelier itself uses this port")
    try:
        return await request.app.state.sites.open(body.port, request.scope.get(DEVICE))
    except ValueError as exc:
        raise WorkspaceError(str(exc)) from exc


# --- Git ---------------------------------------------------------------------------


@router.get("/changes")
async def changes(space: str, work: Work, repo: str = "",
                  scope: Scope = "uncommitted") -> dict[str, Any]:
    """Describe a repository's branch and changed files."""
    root = await work.spaces.resolve(space)
    found = await asyncio.to_thread(spaces.repositories, root)
    if repo not in found:
        repo = found[0] if found else ""
    if not found:
        inside = await asyncio.to_thread(spaces.around, root)
        return {"repos": [], "repo": "", "branch": None, "base": None, "files": [],
                "inside": inside and str(inside)}
    described = await git.changes(await work.spaces.repo(space, repo), scope)
    return {"repos": found, "repo": repo, **described}


@router.get("/diff")
async def diff(space: str, path: str, work: Work, repo: str = "", old_path: str | None = None,
               scope: Scope = "uncommitted", before: str | None = None,
               after: str | None = None, whitespace: bool = True) -> dict[str, str]:
    """Return one file's diff: in the working files, or between two commits or snapshots."""
    root = await work.spaces.repo(space, repo)
    for name in (path, old_path):
        if name:
            await work.spaces.file(str(root) if not repo else space,
                                   f"{repo}/{name}" if repo else name)
    for ref in (before, after):
        if ref and not (len(ref) in (40, 64) and all(c in "0123456789abcdef" for c in ref)):
            raise WorkspaceError("Unknown snapshot")
    if before:
        return {"patch": await git.patch(root, path, old_path, before, after, whitespace)}
    old = await git.compare_ref(root, scope)
    return {"patch": await git.patch(root, path, old_path, old, None, whitespace)}


class Repo(Body):
    space: str
    repo: str = ""


class Commit(Repo):
    message: str
    paths: list[str]
    push: bool = False


@router.post("/commit")
async def commit(body: Commit, work: Work) -> dict[str, Any]:
    """Commit the chosen files, then push when asked."""
    root = await work.spaces.repo(body.space, body.repo)
    result: dict[str, Any] = {"commit": await git.commit(root, body.message, body.paths),
                              "pushed": None, "push_error": None}
    if body.push:
        try:
            result["pushed"] = await git.push(root)
        except WorkspaceError as exc:  # The commit stands; say so.
            result["push_error"] = str(exc)
    return result


@router.post("/push")
async def push(body: Repo, work: Work) -> dict[str, str]:
    return {"branch": await git.push(await work.spaces.repo(body.space, body.repo))}


class Publish(Repo):
    name: str = Field(max_length=200)
    private: bool = True


@router.post("/publish")
async def publish(body: Publish, work: Work) -> dict[str, str]:
    """Put a repository that is only on this computer on GitHub."""
    root = await work.spaces.repo(body.space, body.repo)
    return {"url": await git.publish(root, body.name.strip(), body.private)}


@router.post("/fetch", status_code=204)
async def fetch(body: Repo, work: Work) -> Response:
    """Learn what is new on the server, without changing any file."""
    await git.fetch(await work.spaces.repo(body.space, body.repo))
    return Response(status_code=204)


@router.post("/pull", status_code=204)
async def pull(body: Repo, work: Work) -> Response:
    """Bring in the server's new commits, when nothing has to be merged."""
    root = await work.spaces.repo(body.space, body.repo)
    await git.fetch(root)
    async with git.still(root):
        work.check_quiet(str(root))
        await git.pull(root)
    return Response(status_code=204)


class Switch(Repo):
    branch: str = Field(min_length=1, max_length=250)
    create: bool = False


@router.post("/switch", status_code=204)
async def switch(body: Switch, work: Work) -> Response:
    """Move a folder to another branch, or to a new one that starts where it is."""
    root = await work.spaces.repo(body.space, body.repo)
    async with git.still(root):
        work.check_quiet(str(root))
        await git.switch(root, body.branch, body.create)
    work.spaces.forget()
    return Response(status_code=204)


@router.get("/commits")
async def commits(space: str, work: Work, repo: str = "",
                  skip: Annotated[int, Query(ge=0)] = 0) -> list[dict[str, Any]]:
    return await git.commits(await work.spaces.repo(space, repo), 50, skip)


Hash = Annotated[str, Query(pattern=r"^[0-9a-f]{40,64}$")]


@router.get("/commit")
async def commit_files(space: str, id: Hash, work: Work, repo: str = "") -> dict[str, Any]:
    """List what one commit changed, and the two sides to compare."""
    root = await work.spaces.repo(space, repo)
    parent = await git.parent_of(root, id)
    return {"before": parent, "after": id, "files": await git.changed_between(root, parent, id)}


class CommitMessage(Repo):
    paths: list[str] = Field(min_length=1)
    harness: str
    picked: list[tuple[str, str]] = Field(default_factory=list)


@router.post("/commit-message")
async def commit_message(body: CommitMessage, work: Work) -> dict[str, str]:
    """Let an agent write the message for a commit of these files."""
    root = await work.spaces.repo(body.space, body.repo)
    readable = []
    for path in body.paths:
        with contextlib.suppress(WorkspaceError):  # Such as a link that leads out of the folder.
            await work.spaces.file(body.space, f"{body.repo}/{path}" if body.repo else path)
            readable.append(path)
    return {"message": await work.commit_message(root, body.paths, readable, body.harness,
                                                 dict(body.picked))}


class Discard(Repo):
    paths: list[str]


@router.post("/discard")
async def discard(body: Discard, work: Work) -> dict[str, Any]:
    """Undo uncommitted changes in some files, keeping a copy to bring them back."""
    root = await work.spaces.repo(body.space, body.repo)
    kept = await git.snapshot(root, "refs/atelier/discarded")
    paths = await git.restore(root, await git.compare_ref(root, "uncommitted"), body.paths, kept)
    return {"snapshot": kept, "paths": paths}


class Restore(Repo):
    snapshot: str = Field(pattern=r"^[0-9a-f]{40,64}$")
    paths: list[str]


@router.post("/restore", status_code=204)
async def restore(body: Restore, work: Work) -> Response:
    """Bring back files that were just discarded."""
    root = await work.spaces.repo(body.space, body.repo)
    await git.restore(root, body.snapshot, body.paths)
    return Response(status_code=204)


class Bring(Body):
    space: str
    source: str


@router.post("/bring")
async def bring(body: Bring, work: Work) -> dict[str, Any]:
    """Put the work of another copy of the repository in this folder's files."""
    root, source = [await work.spaces.repo(name) for name in (body.space, body.source)]
    async with git.still(root):
        for folder in (root, source):
            work.check_quiet(str(folder))
        kept, paths = await git.bring(root, source)
    return {"snapshot": kept, "paths": paths}


@router.get("/pull-request")
async def pull_request(space: str, work: Work, repo: str = "") -> dict[str, Any]:
    """Describe the pull request of a folder's branch, with its checks."""
    return {"pull_request": await work.requests.view(await work.spaces.repo(space, repo))}


class PullRequest(Repo):
    title: str
    body: str = ""
    draft: bool = False


@router.get("/issues")
async def list_issues(space: str, work: Work) -> list[dict[str, Any]]:
    """List the open issues and pull requests of a folder's repository, the newest first."""
    return await work.requests.listed(await work.spaces.resolve(space))


class RequestNumber(Body):
    space: str
    number: int = Field(ge=1)


@router.post("/pull-request/open")
async def open_pull_request(body: RequestNumber, work: Work) -> dict[str, Any]:
    """Check out the branch of a pull request in a worktree of its own."""
    return await work.open_request(body.space, body.number)


@router.post("/pull-request")
async def create_pull_request(body: PullRequest, work: Work) -> dict[str, str]:
    root = await work.spaces.repo(body.space, body.repo)
    await git.push(root)
    return {"url": await git.create_pull_request(root, body.title, body.body, body.draft)}


class Merge(Repo):
    method: Literal["squash", "merge", "rebase"]
    # The commit the person saw.
    head: str = Field(pattern=r"^[0-9a-f]{40,64}$")
    # Not now, but once its checks pass.
    wait: bool = False


@router.post("/pull-request/merge", status_code=204)
async def merge_pull_request(body: Merge, work: Work) -> Response:
    root = await work.spaces.repo(body.space, body.repo)
    await work.requests.merge(root, body.method, body.head, body.wait)
    return Response(status_code=204)


@router.post("/pull-request/ready", status_code=204)
async def ready_pull_request(body: Repo, work: Work) -> Response:
    """Say that a draft is ready for review."""
    await work.requests.ready(await work.spaces.repo(body.space, body.repo))
    return Response(status_code=204)


# --- Chats ---------------------------------------------------------------------------


@router.get("/agents")
async def agents(work: Work) -> list[dict[str, Any]]:
    return work.harnesses()


class Image(Body):
    mime: Literal["image/png", "image/jpeg", "image/webp", "image/gif"]
    data: str


class Attached(BaseModel):
    """What a file became when it was attached. Where it is, the server knows itself."""

    id: str = Field(pattern=r"^[0-9a-f]{32}$")
    name: str = Field(max_length=300)


class Message(Body):
    """What a person sends. The last fields are for a workflow."""

    text: str = Field(max_length=120_000)
    files: list[str] = Field(default_factory=list, max_length=100)
    # From outside the folder, sent before to ``/work/attachments``.
    attached: list[Attached] = Field(default_factory=list, max_length=20)
    images: list[Image] = Field(default_factory=list, max_length=20)
    # Other flows that the text names, by id.
    about: list[str] = Field(default_factory=list, max_length=10)
    inputs: dict[str, str] = Field(default_factory=dict)
    # What the person reviewed. A workflow that changed since then does not run.
    digest: str | None = None


class Send(Message):
    # The same for each try to send it, so that a phone that lost the answer can try again.
    id: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    # Stop the current turn and go before the other waiting messages.
    now: bool = False


class NewChat(Body):
    space: str
    harness: str
    level: Level = "ask"
    picked: list[tuple[str, str]] = Field(default_factory=list)
    message: Message | None = None


async def _message(work: Workspace, space: str, harness: str,
                   message: Message) -> dict[str, Any]:
    given = message.text.strip() or message.images or message.attached
    if not given and not harness.startswith(WORKFLOW):
        raise WorkspaceError("Write a message first")
    for name in message.files:
        await work.spaces.file(space, name)
    for image in message.images:
        check_image(image.data)
    return {**message.model_dump(exclude={"now", "id"}),
            "about": [{"id": id, "title": work.chat(id).title or "New flow"}
                      for id in message.about],
            "attached": [work.attachment(file.id, file.name) for file in message.attached]}


@router.post("/attachments")
async def attach(name: str, request: Request, work: Work) -> dict[str, str]:
    """Keep a file for the next message. The body is the file itself.

    Its ``path`` is for an answer to an agent, which is only text.
    """
    file = await work.attach(name, request.stream())
    return {**file, "path": str(work.attached / file["id"] / file["name"])}


@router.get("/chats/search")
async def search_chats(q: Annotated[str, Query(min_length=2, max_length=200)],
                       work: Work) -> list[dict[str, Any]]:
    """Find chats by what was said in them."""
    return work.find(q)


@router.get("/past")
async def list_past(space: str, harness: str, work: Work) -> list[dict[str, Any]]:
    """List what a person talked about with an agent in a folder, outside Atelier."""
    return await work.past.listed(await work.spaces.resolve(space), harness)


class PastChat(Body):
    space: str
    harness: str
    id: str = Field(min_length=1, max_length=300)
    title: str = Field("", max_length=1000)
    level: Level = "ask"


@router.post("/past")
async def open_past(body: PastChat, work: Work) -> dict[str, Any]:
    """Go on here with a conversation that began outside Atelier."""
    root = await work.spaces.resolve(body.space)
    return (await work.past.open(root, body.harness, body.id, body.title, body.level)).view()


@router.post("/chats")
async def new_chat(body: NewChat, work: Work) -> dict[str, Any]:
    message = (await _message(work, body.space, body.harness, body.message)
               if body.message else None)
    chat = await work.new_chat(body.space, body.harness, body.level, dict(body.picked))
    if message:
        chat.send(message)
    return chat.view()


class ChatChange(Body):
    title: str | None = Field(None, min_length=1, max_length=200)
    level: Level | None = None
    harness: str | None = None
    option: str | None = None
    value: str | None = None
    archived: bool | None = None
    pinned: bool | None = None
    # Out of the list until this time. 0 brings it back.
    snoozed: float | None = None
    # Look after the pull request of its folder.
    minds: bool | None = None


@router.patch("/chats/{chat_id}")
async def change_chat(chat_id: str, body: ChatChange, work: Work) -> dict[str, Any]:
    """Rename a chat, or change its agent, model, permissions or place in the list."""
    chat = work.chat(chat_id)
    if body.title is not None:
        chat.title, chat.named = body.title.strip() or chat.title, True
    if body.archived is not None:
        if body.archived:
            await work.subflows.stop(chat, every=True)
        work.put_away(chat, body.archived)
    if body.pinned is not None:
        chat.pinned = body.pinned
    if body.snoozed is not None:
        work.snooze(chat, body.snoozed)
    if body.minds is not None:
        await work.requests.watch(chat, body.minds)
    if body.harness and body.harness != chat.harness:
        await chat.switch(body.harness, work.usable(body.harness))
        work._spawn(work._warm(chat))
    if body.level:
        await chat.set_level(body.level)
    if body.option and body.value is not None:
        await chat.pick(body.option, body.value)
    chat._refresh()
    return chat.view()


@router.delete("/chats/{chat_id}", status_code=204)
async def delete_chat(chat_id: str, work: Work, worktrees: bool = False) -> Response:
    """Delete a chat with its subflows, and the worktrees only they used when asked."""
    await (work.delete_with_worktrees if worktrees else work.delete_chat)(chat_id)
    return Response(status_code=204)


@router.get("/chats/{chat_id}/text")
async def read_words(chat_id: str, work: Work) -> dict[str, str]:
    """Return what was said in a chat, for the person to paste elsewhere."""
    chat = work.chat(chat_id)
    return {"text": f"# {chat.title or 'New flow'}\n\n{chat.words()}\n"}


@router.get("/chats/{chat_id}/find")
async def find_messages(chat_id: str, work: Work,
                        q: Annotated[str, Query(max_length=200)] = "") -> list[dict[str, Any]]:
    """Find messages in a chat, or list those of the person."""
    return work.chat(chat_id).find(q.strip())


class Making(Body):
    # What the person says will differ in the next runs.
    differs: str = Field("", max_length=20_000)


@router.post("/chats/{chat_id}/workflow", status_code=204)
async def turn_into_workflow(chat_id: str, body: Making, work: Work) -> Response:
    """Ask a chat's agent for a workflow of the whole chat, with all that is recorded of it."""
    chat = work.chat(chat_id)
    if chat.workflow:
        raise WorkspaceError("Choose an agent for this flow first. It writes the workflow.")
    if not any(item["kind"] == "turn_end" for item in chat.items):
        raise WorkspaceError("Nothing was done in this flow yet")
    await work.back(chat)
    differs = body.differs.strip()
    chat.send({"text": "Turn this flow into a workflow." + (
        f"\n\nWhat differs each time: {differs}" if differs else ""), "makes": True})
    if chat.archived:
        work.put_away(chat, False)
    return Response(status_code=204)


class Agent(Body):
    harness: str
    picked: list[tuple[str, str]] = Field(default_factory=list)


class Several(Body):
    message: Message
    agents: list[Agent]


@router.post("/chats/{chat_id}/several", status_code=204)
async def ask_several(chat_id: str, body: Several, work: Work) -> Response:
    """Give the first message of a chat to several agents, each in its own worktree."""
    chat = work.chat(chat_id)
    await work.subflows.ask_several(
        chat, await _message(work, chat.space, chat.harness, body.message),
        [(agent.harness, dict(agent.picked)) for agent in body.agents])
    return Response(status_code=204)


@router.post("/chats/{chat_id}/messages", status_code=204)
async def send_message(chat_id: str, body: Send, work: Work) -> Response:
    """Start a turn, or queue the message while the agent works."""
    chat = work.chat(chat_id)
    await work.back(chat)
    given = await _message(work, chat.space, chat.harness, body)
    if body.id and chat.has(body.id):
        return Response(status_code=204)
    message = chat.send({**given, "id": body.id} if body.id else given)
    if chat.archived:  # It goes on, so it belongs in the list again.
        work.put_away(chat, False)
    if body.now and any(waiting["id"] == message for waiting in chat.queue):
        await chat.send_now(message)
    return Response(status_code=204)


@router.post("/chats/{chat_id}/stop", status_code=204)
async def stop_chat(chat_id: str, work: Work) -> Response:
    """Stop a flow, and the subflows its agent waits for."""
    await work.subflows.stop(work.chat(chat_id))
    return Response(status_code=204)


@router.post("/chats/{chat_id}/queue/resume", status_code=204)
async def resume_queue(chat_id: str, work: Work, digest: str = "") -> Response:
    work.chat(chat_id).resume_queue(digest)
    return Response(status_code=204)


@router.post("/chats/{chat_id}/queue/{message_id}/now", status_code=204)
async def send_now(chat_id: str, message_id: str, work: Work) -> Response:
    """Stop the current turn and send this waiting message next."""
    await work.chat(chat_id).send_now(message_id)
    return Response(status_code=204)


@router.delete("/chats/{chat_id}/queue/{message_id}")
async def unqueue(chat_id: str, message_id: str, work: Work) -> dict[str, Any]:
    """Take a waiting message back, so the person can edit it."""
    return work.chat(chat_id).unqueue(message_id)


class Answer(Body):
    option: str


@router.post("/chats/{chat_id}/asks/{ask_id}", status_code=204)
async def answer(chat_id: str, ask_id: str, body: Answer, work: Work) -> Response:
    work.chat(chat_id).answer(ask_id, body.option)
    return Response(status_code=204)


class Filled(Body):
    # Empty when the person skips the questions.
    answer: list[tuple[str, str | float | bool | list[str]]] = Field(default_factory=list)


@router.post("/chats/{chat_id}/forms/{form_id}", status_code=204)
async def fill_form(chat_id: str, form_id: str, body: Filled, work: Work) -> Response:
    """Answer the questions an agent asked."""
    work.chat(chat_id).fill(form_id, dict(body.answer))
    return Response(status_code=204)


@router.post("/chats/{chat_id}/folder", status_code=204)
async def bring_folder(chat_id: str, work: Work) -> Response:
    """Check out the deleted worktree of a chat again."""
    await work.back(work.chat(chat_id))
    return Response(status_code=204)


@router.post("/chats/{chat_id}/restart", status_code=204)
async def restart_agent(chat_id: str, work: Work) -> Response:
    """End an idle agent's process. It starts again with the next message, as set up by then."""
    chat = work.chat(chat_id)
    if chat.turn is not None:
        raise WorkspaceError("Stop the agent before you start it again")
    await chat.halt()
    return Response(status_code=204)


class Move(Body):
    # A new worktree when there is none.
    space: str | None = None
    # Copy the changes of the folder it leaves.
    files: bool = False


@router.post("/chats/{chat_id}/move")
async def move_chat(chat_id: str, body: Move, work: Work) -> dict[str, Any]:
    """Go on with a chat in another folder, or in a new worktree."""
    chat = work.chat(chat_id)
    await work.move(chat, body.space, body.files)
    return chat.view()


class SignIn(Body):
    way: str


@router.post("/chats/{chat_id}/sign-in")
async def sign_in(chat_id: str, body: SignIn, work: Work) -> dict[str, Any]:
    """Sign in to an agent, and return the terminal in which that happens, if any."""
    terminal = await work.sign_in(work.chat(chat_id), body.way)
    return {"terminal": terminal and terminal.view()}


@router.get("/chats/{chat_id}/item")
async def read_item(chat_id: str, id: str, work: Work) -> dict[str, Any]:
    """Return one item of a transcript with the long output that the transcript leaves out."""
    return work.chat(chat_id).item(id)


@router.post("/chats/{chat_id}/rewind/{message_id}")
async def rewind(chat_id: str, message_id: str, work: Work) -> dict[str, Any]:
    """Put the files back as they were before a message."""
    chat = work.chat(chat_id)
    return {"paths": await chat.rewind(message_id, lambda: work.check_quiet(chat.space))}


class Cut(Body):
    files: bool = False


@router.post("/chats/{chat_id}/cut/{message_id}")
async def cut_chat(chat_id: str, message_id: str, body: Cut, work: Work) -> dict[str, Any]:
    """Take a message and all after it out of a chat, and return it to write again."""
    return await work.cut_chat(chat_id, message_id, body.files)


class Copy(Body):
    until: str | None = None
    # Belongs to the flow it was copied from, for a question beside it.
    side: bool = False


@router.post("/chats/{chat_id}/copy")
async def copy_chat(chat_id: str, body: Copy, work: Work) -> dict[str, Any]:
    """Open a new chat with this conversation, up to one of its items."""
    return (await work.copy_chat(chat_id, body.until, body.side)).view()


@router.post("/chats/{chat_id}/continue", status_code=204)
async def continue_run(chat_id: str, work: Work) -> Response:
    """Continue the chat's last run, which failed, keeping the steps that are done."""
    chat = work.chat(chat_id)
    at = next((i for i, item in reversed([*enumerate(chat.items)]) if item["kind"] == "run"), None)
    if at is None:
        raise WorkspaceError("There is no run to continue in this flow")
    run = chat.items[at]
    if chat.workflow != run["name"]:  # An agent just fixed what was wrong.
        asked = next((i for i in reversed(chat.items[:at]) if i["kind"] == "user"), {})
        await chat.switch(asked.get("to") or WORKFLOW + run["name"], None)
    chat.send({"text": "Continue the run", "resume": run["flow"]})
    return Response(status_code=204)


# --- Messages for later ------------------------------------------------------------------


Every = Literal["hour", "day", "weekday", "week"]


class NewPlan(NewChat):
    """A message with the time to send it, for a flow or for a new one each time."""

    space: str = ""
    harness: str = ""
    chat: str | None = None
    # The new flow works in its own worktree.
    apart: bool = False
    message: Message
    at: float
    every: Every | None = None


@router.post("/later", status_code=204)
async def plan_message(body: NewPlan, work: Work) -> Response:
    """Send a message at a later time, once or again and again."""
    chat = work.chat(body.chat) if body.chat else None
    space, harness = (chat.space, chat.harness) if chat else (body.space, body.harness)
    if chat is None:
        await work.spaces.resolve(space)
        work.usable(harness)
    work.later.add(await _message(work, space, harness, body.message), body.at, body.every,
                   body.chat, space=space, harness=harness, level=body.level,
                   picked=dict(body.picked), apart=body.apart)
    return Response(status_code=204)


class PlanChange(Body):
    on: bool | None = None
    text: str | None = Field(None, max_length=120_000)
    at: float | None = None
    every: Every | None = None


@router.patch("/later/{plan_id}", status_code=204)
async def change_plan(plan_id: str, body: PlanChange, work: Work) -> Response:
    work.later.change(plan_id, **body.model_dump())
    return Response(status_code=204)


@router.post("/later/{plan_id}/now", status_code=204)
async def send_plan_now(plan_id: str, work: Work) -> Response:
    """Send a planned message now. One that repeats keeps its times."""
    plan = work.later.get(plan_id)
    await work.later.run(plan)
    if plan["error"]:
        raise WorkspaceError(plan["error"])
    return Response(status_code=204)


@router.delete("/later/{plan_id}")
async def forget_plan(plan_id: str, work: Work) -> dict[str, Any]:
    """Take a planned message back, so the person can write it again."""
    return work.later.remove(plan_id)


# --- Workflows and their runs -----------------------------------------------------------


@router.get("/workflows")
async def list_workflows(space: str, work: Work) -> list[dict[str, Any]]:
    root = await work.spaces.resolve(space)
    return await asyncio.to_thread(work.workflows.listed, str(root))


@router.get("/workflows/{name}")
async def review_workflow(name: str, space: str, work: Work,
                          home: str | None = None) -> dict[str, Any]:
    """Say what a workflow may do in this folder, for a person to read before it runs.

    ``home`` is the open folder that has the workflow, when it is another one.
    """
    root = await work.spaces.resolve(space)
    if home:
        home = str(await work.spaces.resolve(home))
    return await asyncio.to_thread(work.workflows.review, str(root), name, home)


@router.post("/runs/{flow_id}/chat")
async def chat_about_run(flow_id: str, body: NewChat, work: Work) -> dict[str, Any]:
    """Open a chat that begins with a run, to run it again or to ask an agent about it."""
    chat = await work.new_chat(body.space, body.harness, body.level, dict(body.picked))
    try:
        chat.adopt(await work.workflows.told(flow_id))
    except BaseException:
        await work.delete_chat(chat.id)
        raise
    return chat.view()


class RunChange(Body):
    title: str | None = Field(None, min_length=1, max_length=200)
    archived: bool | None = None
    pinned: bool | None = None


@router.patch("/runs/{flow_id}", status_code=204)
async def change_run(flow_id: str, body: RunChange, work: Work) -> Response:
    """Rename a run in the list, or put it away."""
    work.runs.mark(flow_id, **body.model_dump(exclude_none=True))
    return Response(status_code=204)


@router.delete("/runs/{flow_id}", status_code=204)
async def delete_run(flow_id: str, work: Work) -> Response:
    await work.runs.delete(flow_id)
    return Response(status_code=204)


# --- Terminals --------------------------------------------------------------------------


class NewTerminal(Body):
    space: str
    command: str | None = Field(None, max_length=10_000)
    folder: str = ""


@router.post("/terminals")
async def new_terminal(body: NewTerminal, work: Work) -> dict[str, Any]:
    return (await work.new_terminal(body.space, body.command, body.folder)).view()


class TerminalChange(Body):
    title: str = Field(max_length=200)


@router.patch("/terminals/{terminal_id}")
async def rename_terminal(terminal_id: str, body: TerminalChange, work: Work) -> dict[str, Any]:
    terminal = work.terminal(terminal_id)
    terminal.name = body.title.strip() or None
    terminal.changed(terminal)
    return terminal.view()


@router.delete("/terminals/{terminal_id}", status_code=204)
async def close_terminal(terminal_id: str, work: Work) -> Response:
    await work.close_terminal(terminal_id)
    return Response(status_code=204)


# --- Sockets ------------------------------------------------------------------------------


async def _accept(websocket: WebSocket) -> Workspace | None:
    """Check who is asking and open the workspace; close the socket on a refusal."""
    if not websocket_authenticated(websocket):
        await websocket.close(code=1008, reason="invalid or missing API token")
        return None
    if not origin_allowed(websocket):
        await websocket.close(code=1008, reason="origin not allowed")
        return None
    await websocket.accept()
    try:
        return open_workspace(websocket)
    except WorkspaceError as exc:
        await websocket.send_json({"type": "refused", "message": str(exc)})
        await websocket.close(code=1013)
        return None


async def _both(websocket: WebSocket, send: Any, receive: Any) -> None:
    """Send and receive until either side ends."""
    sender = asyncio.create_task(send())
    try:
        await receive()
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        sender.cancel()
        with contextlib.suppress(asyncio.CancelledError, WebSocketDisconnect, RuntimeError):
            await sender


@sockets.websocket("/ws/work")
async def work_socket(websocket: WebSocket) -> None:
    """Push the sidebar's entries, and the transcripts the page watches.

    The page sends ``{"type": "watch" | "unwatch" | "seen", "session": <id>}``, ``writes``
    when the person begins a message to a flow, ``more``
    for the part of a transcript that comes before an item (back ``to`` another one), or a
    ``ping`` to learn whether the connection still works.
    """
    work = await _accept(websocket)
    if work is None:
        return
    page = Page()
    work.pages.add(page)
    page.push({"type": "sessions", "sessions": work.sessions()})
    page.push(work.later.news())
    work.runs.look.set()

    async def send() -> None:
        while True:
            for message in await page.take():
                await websocket.send_text(json.dumps(message))

    async def receive() -> None:
        while True:
            message = await websocket.receive_json()
            kind, session = message.get("type"), str(message.get("session"))
            if kind == "ping":
                page.push({"type": "pong"})
            elif kind == "watch":
                work.watch(page, session, message.get("from"))
            elif kind == "more":
                work.earlier(page, session, str(message.get("from")), message.get("to"))
            elif kind == "writes" and session in work.agents:
                work.expect(work.agents[session])
            elif kind == "unwatch":
                page.watching.discard(session)
            elif kind == "seen" and session in work.agents:
                work.agents[session].seen()
            elif kind == "seen" and session in work.runs.views:
                work.runs.mark(session.removeprefix(RUN), seen=True)

    # A phone pairs with each computer by itself, so that each can turn it away.
    others = (contextlib.nullcontext() if websocket.scope.get(DEVICE)
              else websocket.app.state.computers.looked_at(page))
    try:
        with others:
            await _both(websocket, send, receive)
    finally:
        work.pages.discard(page)


@sockets.websocket("/ws/terminals/{terminal_id}")
async def terminal_socket(websocket: WebSocket, terminal_id: str) -> None:
    """Connect a page to a terminal: bytes both ways, sizes as JSON text."""
    work = await _accept(websocket)
    if work is None:
        return
    try:
        terminal = work.terminal(terminal_id)
    except LookupError as exc:
        await websocket.close(code=4404, reason=str(exc.args[0]))
        return
    viewer = terminal.open()

    async def send() -> None:
        old = True
        while True:
            data = await viewer.take()
            if data:
                await websocket.send_bytes(data)
            if old:  # Everything after this happens now.
                await websocket.send_json({"type": "live"})
                old = False
            if viewer.lost:
                await websocket.close(code=1013, reason="too far behind")
                return
            if terminal.exit_code is not None and not viewer.waiting:
                await websocket.send_json({"type": "ended", "code": terminal.exit_code})
                await viewer.ready.wait()

    async def receive() -> None:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                return
            if (data := message.get("bytes")) is not None:
                terminal.write(data)
            elif text := message.get("text"):
                size = json.loads(text)
                terminal.resize(int(size["cols"]), int(size["rows"]))

    try:
        await _both(websocket, send, receive)
    finally:
        terminal.viewers.discard(viewer)
