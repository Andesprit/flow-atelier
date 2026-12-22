"""The workspace API: folders, files, git, terminals and agent chats."""
from __future__ import annotations

import asyncio
import contextlib
import json
from pathlib import Path
from typing import Annotated, Any, Literal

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
from pydantic import BaseModel, ConfigDict, Field
from starlette.requests import HTTPConnection

from flow_atelier.services.api.base import origin_allowed, websocket_authenticated
from flow_atelier.services.workspace import git, spaces
from flow_atelier.services.workspace.agents import LEVELS, check_image
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.hub import Page, Workspace, branch_name
from flow_atelier.services.workspace.spaces import Conflict

router = APIRouter(prefix="/work", tags=["workspace"])
sockets = APIRouter()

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
    """List open folders with their worktrees, and folders with past runs to add."""
    listed = await work.spaces.view()
    known = {p["path"] for p in listed} | {w["path"] for p in listed for w in p["worktrees"]}
    past = work.atelier.store.flow_projects(global_only=True).values()
    return {
        "spaces": listed,
        "suggested": sorted({str(p) for p in past if Path(p).is_dir()} - known),
    }


@router.post("/spaces")
async def add_space(body: Folder, work: Work) -> dict[str, str]:
    return {"path": str(work.spaces.add(body.path))}


@router.delete("/spaces", status_code=204)
async def remove_space(path: str, work: Work) -> Response:
    work.spaces.remove(path)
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
    root = await work.spaces.repo(body.space)
    trees = await git.worktrees(root)
    main = Path(trees[0]["path"])
    branch = (body.branch or "").strip()
    if not branch:
        taken = set(await git.branches(root))
        branch = wanted = branch_name(body.task)
        number = 2
        while branch in taken:
            branch, number = f"{wanted}-{number}", number + 1
    path = await git.add_worktree(
        main, work.spaces.worktree_dir / main.name, branch, body.base
    )
    await work.spaces.view()
    return {"path": str(path), "branch": branch}


@router.delete("/worktrees", status_code=204)
async def remove_worktree(work: Work, space: str, path: str, force: bool = False) -> Response:
    await work.remove_worktree(space, path, force)
    return Response(status_code=204)


@router.get("/branches")
async def list_branches(space: str, work: Work) -> dict[str, Any]:
    root = await work.spaces.repo(space)
    return {"branches": await git.branches(root), "base": await git.base_branch(root)}


# --- Files -----------------------------------------------------------------------


@router.get("/files")
async def list_files(space: str, work: Work) -> dict[str, Any]:
    return await spaces.list_files(await work.spaces.resolve(space))


@router.get("/file")
async def read_file(space: str, path: str, work: Work) -> dict[str, Any]:
    return spaces.read_file(await work.spaces.file(space, path))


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
    spaces.delete_file(await work.spaces.file(space, path))
    return Response(status_code=204)


@router.get("/search")
async def search(space: str, q: Annotated[str, Query(min_length=2, max_length=200)],
                 work: Work) -> dict[str, Any]:
    return await spaces.search(await work.spaces.resolve(space), q)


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
        return {"repos": [], "repo": "", "branch": None, "base": None, "files": []}
    described = await git.changes(await work.spaces.repo(space, repo), scope)
    return {"repos": found, "repo": repo, **described}


@router.get("/diff")
async def diff(space: str, path: str, work: Work, repo: str = "", old_path: str | None = None,
               scope: Scope = "uncommitted", before: str | None = None,
               after: str | None = None) -> dict[str, str]:
    """Return one file's diff: in the working files, or between two turn snapshots."""
    root = await work.spaces.repo(space, repo)
    for name in (path, old_path):
        if name:
            await work.spaces.file(str(root) if not repo else space,
                                   f"{repo}/{name}" if repo else name)
    for ref in (before, after):
        if ref and not (len(ref) in (40, 64) and all(c in "0123456789abcdef" for c in ref)):
            raise WorkspaceError("Unknown snapshot")
    if before:
        return {"patch": await git.patch(root, path, old_path, before, after)}
    return {"patch": await git.patch(root, path, old_path, await git.compare_ref(root, scope))}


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


@router.get("/pull-request")
async def pull_request(space: str, work: Work, repo: str = "") -> dict[str, Any]:
    return {"pull_request": await git.pull_request(await work.spaces.repo(space, repo))}


class PullRequest(Repo):
    title: str
    body: str = ""
    draft: bool = False


@router.post("/pull-request")
async def create_pull_request(body: PullRequest, work: Work) -> dict[str, str]:
    root = await work.spaces.repo(body.space, body.repo)
    await git.push(root)
    return {"url": await git.create_pull_request(root, body.title, body.body, body.draft)}


# --- Chats ---------------------------------------------------------------------------


@router.get("/agents")
async def agents(work: Work) -> list[dict[str, Any]]:
    return work.harnesses()


class Image(Body):
    mime: Literal["image/png", "image/jpeg", "image/webp", "image/gif"]
    data: str


class Message(Body):
    text: str = Field(max_length=120_000)
    files: list[str] = Field(default_factory=list, max_length=100)
    images: list[Image] = Field(default_factory=list, max_length=20)


class Send(Message):
    # Stop the current turn and go before the other waiting messages.
    now: bool = False


class NewChat(Body):
    space: str
    harness: str
    level: Level = "ask"
    picked: list[tuple[str, str]] = Field(default_factory=list)
    message: Message | None = None


async def _message(work: Workspace, space: str, message: Message) -> dict[str, Any]:
    if not message.text.strip() and not message.images:
        raise WorkspaceError("Write a message first")
    for name in message.files:
        await work.spaces.file(space, name)
    for image in message.images:
        check_image(image.data)
    return message.model_dump(exclude={"now"})


@router.post("/chats")
async def new_chat(body: NewChat, work: Work) -> dict[str, Any]:
    message = await _message(work, body.space, body.message) if body.message else None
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


@router.patch("/chats/{chat_id}")
async def change_chat(chat_id: str, body: ChatChange, work: Work) -> dict[str, Any]:
    """Rename a chat, or change its agent, model, permissions or place in the list."""
    chat = work.chat(chat_id)
    if body.title is not None:
        chat.title, chat.named = body.title.strip() or chat.title, True
    if body.archived is not None:
        if body.archived:
            await chat.stop()
        chat.archived = body.archived
    if body.harness and body.harness != chat.harness:
        executor = work._executor(body.harness)
        if executor is None or not executor.is_available()[0]:
            raise WorkspaceError(f"{body.harness} is not set up on this computer")
        await chat.switch(body.harness, executor)
        work._spawn(work._warm(chat))
    if body.level:
        await chat.set_level(body.level)
    if body.option and body.value is not None:
        await chat.pick(body.option, body.value)
    chat._refresh()
    return chat.view()


@router.delete("/chats/{chat_id}", status_code=204)
async def delete_chat(chat_id: str, work: Work) -> Response:
    await work.delete_chat(chat_id)
    return Response(status_code=204)


@router.post("/chats/{chat_id}/messages", status_code=204)
async def send_message(chat_id: str, body: Send, work: Work) -> Response:
    """Start a turn, or queue the message while the agent works."""
    chat = work.chat(chat_id)
    message = chat.send(await _message(work, chat.space, body))
    if body.now and any(waiting["id"] == message for waiting in chat.queue):
        await chat.send_now(message)
    return Response(status_code=204)


@router.post("/chats/{chat_id}/stop", status_code=204)
async def stop_chat(chat_id: str, work: Work) -> Response:
    await work.chat(chat_id).stop()
    return Response(status_code=204)


@router.post("/chats/{chat_id}/queue/resume", status_code=204)
async def resume_queue(chat_id: str, work: Work) -> Response:
    work.chat(chat_id).resume_queue()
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


@router.post("/chats/{chat_id}/rewind/{message_id}")
async def rewind(chat_id: str, message_id: str, work: Work) -> dict[str, Any]:
    """Put the files back as they were before a message."""
    return {"paths": await work.chat(chat_id).rewind(message_id)}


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

    The page sends ``{"type": "watch" | "unwatch" | "seen", "session": <id>}``.
    """
    work = await _accept(websocket)
    if work is None:
        return
    page = Page()
    page.push({"type": "sessions", "sessions": work.sessions()})
    work.pages.add(page)

    async def send() -> None:
        while True:
            for message in await page.take():
                await websocket.send_text(json.dumps(message))

    async def receive() -> None:
        while True:
            message = await websocket.receive_json()
            kind, session = message.get("type"), str(message.get("session"))
            if kind == "watch":
                work.watch(page, session)
            elif kind == "unwatch":
                page.watching.discard(session)
            elif kind == "seen" and session in work.agents:
                work.agents[session].seen()

    try:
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
