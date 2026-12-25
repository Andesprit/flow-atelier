"""Flows for what is not the page: a command in a terminal, a script, an agent elsewhere.

These say less than the page's own routes, and find the folder, the agent and the model by the
names people use.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter

from flow_atelier.routes.work import Body, Level, Work
from flow_atelier.services.workspace.agents import AgentSession
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.hub import Workspace

router = APIRouter(prefix="/work/flows", tags=["workspace"])


class NewFlow(Body):
    folder: str
    text: str
    # What the latest flow used, when left out.
    agent: str = ""
    model: str = ""
    level: Level = "ask"
    title: str = ""
    worktree: bool = False


@router.get("")
async def list_flows(work: Work) -> list[dict[str, Any]]:
    """List the flows that are not in the archive, the latest first."""
    return sorted((s.view() for s in work.agents.values() if not s.archived),
                  key=lambda flow: -flow["updated_at"])


@router.post("")
async def start_flow(body: NewFlow, work: Work) -> dict[str, Any]:
    """Start a flow with its first message."""
    if not body.text.strip():
        raise WorkspaceError("Write a message first")
    space = await _space(work, body.folder)
    # Not a subflow, whose agent was chosen by another one.
    before = max((s for s in work.agents.values() if not s.workflow and not s.parent),
                 key=lambda s: (s.space == space, s.updated_at), default=None)
    if body.agent:
        harness = work.subflows.agent(body.agent)
    elif before:
        harness = before.harness
    else:
        harness = next((a["id"] for a in work.harnesses() if a["available"] and a["installed"]),
                       "")
    work.usable(harness)
    picked = work.subflows.model(harness, body.model) if body.model else (
        dict(before.picked) if before and before.harness == harness else {})
    if body.worktree:
        space = (await work.add_worktree(space, task=body.title or body.text, here=True))["path"]
    flow = await work.new_chat(space, harness, body.level, picked)
    if body.title.strip():
        flow.title, flow.named = body.title.strip()[:200], True
    flow.send({"text": body.text})
    return _told(work, flow)


@router.get("/{flow_id}")
async def read_flow(flow_id: str, work: Work) -> dict[str, Any]:
    """Say how a flow is doing: its state, its last answer and what it asks the person.

    :param flow_id: its id, or the beginning of it.
    """
    found = [s for s in work.agents.values() if s.id.startswith(flow_id)]
    if len(found) != 1:
        raise LookupError(f"There is no flow {flow_id}" if not found
                          else f"More than one flow begins with {flow_id}")
    return _told(work, found[0])


def _told(work: Workspace, flow: AgentSession) -> dict[str, Any]:
    answer, wrong = work.subflows.answer(flow)
    asks = [item.get("title") or " ".join(filter(None, (
        item["text"], *(field["text"] or field["label"] or field["id"]
                        for field in item.get("fields", []) if not field["of"]))))
        for item in flow.items if item["id"] in flow.asked]
    state = flow.state
    # An agent that ended its turn to wait for its subflows has not given its answer yet.
    if state in ("idle", "done") and (going := [s for s in work.subflows.under(flow) if s.owes]):
        needing = [s.title for s in going if s.state == "blocked"]
        state, asks = "blocked" if needing else "working", needing
    return {**flow.view(), "state": state, "answer": answer, "wrong": wrong,
            "ended": work.subflows.end(flow).get("reason"), "asks": asks}


async def _space(work: Workspace, folder: str) -> str:
    """Return the listed folder around this one, which is added to the list if there is none."""
    path = Path(folder).expanduser().resolve()
    around = [space for space in await work.spaces.known() if path.is_relative_to(space)]
    return max(around, key=len) if around else str(work.spaces.add(str(path)))
