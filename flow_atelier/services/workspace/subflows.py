"""Flows that belong to another flow, and the tools an agent gets to start them.

An agent can give a part of its work to another agent, or to a workflow, and
hear when it is done. Each subflow is a session like any other: the person can
open it, answer it, stop it and write to it.
"""
from __future__ import annotations

import asyncio
import time
from collections import Counter
from collections.abc import Callable
from contextlib import suppress
from itertools import takewhile
from pathlib import Path
from typing import TYPE_CHECKING, Any

from flow_atelier.services.workspace import authoring, git
from flow_atelier.services.workspace.agents import WORKFLOW, AgentSession, _title
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.person import tools

if TYPE_CHECKING:
    from flow_atelier.services.workspace.hub import Workspace

# How far subflows can start subflows, and how many one flow can have.
DEPTH = 2
RUNNING = 8
TOTAL = 60
# How many agents can get the same message.
SEVERAL = 6
# Agents give up on a tool that takes longer than a minute.
WAIT_SECONDS = 50
ANSWER_TEXT = 12_000
READ_TEXT = 24_000
NAMED_TEXT = 4_000

BRIEF = """\
You were started by another agent to do the task above, as its subflow. It sees none of your \
work, only your last message. Finish with a message that says what you did or found, which files \
you changed, how you checked it, and what is left or uncertain. Do only this task."""
SHARED = "You work in the same folder as the agent that started you. Leave other changes alone."
OWN_COPY = """\
You work in your own copy of the repository, on the branch {branch}. Commit your work to that \
branch before you finish: the agent that started you gets it from there."""

INSTRUCTIONS = """\
Tools to work with other agents in Atelier. A flow is one conversation with an agent, or one run \
of a workflow. Start subflows for work that can go on beside yours, for another agent's opinion, \
or for a workflow the person asks for. Do small things yourself. Other tools show the person \
something, ask them for a secret, and bring you back later. When the person asks for a new \
workflow, or wants to do again what you did here, read workflow_guide first."""

_ID = {"type": "string", "description": "A subflow's id, as start_flow returned it."}


def _tool(name: str, about: str, /, needs: tuple[str, ...] = (), reads: bool = False,
          destroys: bool = False, **fields: Any) -> dict[str, Any]:
    return {
        "name": name, "description": about,
        "inputSchema": {"type": "object", "properties": fields, "required": list(needs),
                        "additionalProperties": False},
        "annotations": {"readOnlyHint": reads, "destructiveHint": destroys,
                        "openWorldHint": False},
    }


TOOLS = [
    _tool(
        "start_flow",
        "Start a subflow: another agent that works on one task beside you, or a workflow. It "
        "returns at once. You get a message when the subflow ends, so finish your turn when you "
        "have nothing else to do; use wait_for_flows only when you need the answer to go on in "
        "this turn. The other agent does not see this conversation. Start several at once for "
        "independent tasks.",
        needs=("task",),
        task={"type": "string", "description":
              "Everything the agent needs: the goal, the files to look at, what is decided, and "
              "what to report back. For a workflow, the text for its main input."},
        title={"type": "string", "description": "A few words that name the task for the person."},
        agent={"type": "string", "description":
               "The agent, as list_agents names it. Leave it out to use the same agent as you."},
        model={"type": "string", "description":
               "One of the agent's models, as list_agents names them."},
        worktree={"type": "boolean", "description":
                  "Give it its own copy of the repository on a new branch. Use this when it "
                  "changes files while you or another subflow do too. It starts from your last "
                  "commit, without your uncommitted changes."},
        workflow={"type": "string", "description":
                  "Run this workflow, as list_workflows names it, in place of an agent."},
        inputs={"type": "object", "additionalProperties": {"type": "string"}, "description":
                "The workflow's other inputs, by name."},
    ),
    _tool(
        "wait_for_flows",
        f"Wait until subflows end, at most {WAIT_SECONDS} seconds, and return their answers. Call "
        "it again while they work. It returns early when one asks the person something.",
        reads=True,
        flows={"type": "array", "items": _ID,
               "description": "Which subflows. Leave it out for all that work."},
        any={"type": "boolean", "description": "Return as soon as one of them ends."},
    ),
    _tool("read_flow", "Read the conversation so far of a subflow, or of a flow that the person "
          "named, the latest part of it.",
          needs=("flow",), reads=True, flow=_ID),
    _tool(
        "send_to_flow",
        "Write to a subflow: a follow-up after it ended, which it answers with all it knows, or a "
        "correction while it works. You get a message when it ends again.",
        needs=("flow", "message"), flow=_ID, message={"type": "string"},
        now={"type": "boolean", "description":
             "Stop what it does and send this first. Otherwise it waits for the current turn."},
    ),
    _tool("stop_flow", "Stop a subflow. Its conversation and its changes stay.",
          needs=("flow",), flow=_ID),
    _tool("list_flows", "List your subflows and how each one is doing.", reads=True),
    _tool("list_agents", "List the agents on this computer, with the models known for each.",
          reads=True),
    _tool("list_workflows", "List the workflows of this folder, with their inputs.", reads=True),
    *tools(_tool),
    *authoring.tools(_tool),
]
_NAMES = {tool["name"]: tool for tool in TOOLS}


class Subflows:
    """Start, follow and end the flows that belong to other flows.

    :param hub: the workspace that holds them.
    """

    def __init__(self, hub: Workspace) -> None:
        self.hub = hub
        # Subflows an agent waits for in this moment: they answer there, not by a message.
        self._awaited: Counter[str] = Counter()
        # Subflows that are being made, by the flow at the top.
        self._making: Counter[str] = Counter()

    # --- The tree ---------------------------------------------------------------------

    def of(self, parent: AgentSession) -> list[AgentSession]:
        """Return a flow's own subflows, the first started first."""
        return sorted((s for s in self.hub.agents.values() if s.parent == parent.id),
                      key=lambda s: s.created_at)

    def under(self, parent: AgentSession) -> list[AgentSession]:
        """Return a flow's subflows and theirs."""
        return [found for child in self.of(parent) for found in (child, *self.under(child))]

    def _root(self, session: AgentSession) -> tuple[AgentSession, int]:
        depth = 0
        while session.parent and (parent := self.hub.agents.get(session.parent)):
            session, depth = parent, depth + 1
        return session, depth

    def _one(self, parent: AgentSession, id: str) -> AgentSession:
        found = [s for s in self.under(parent) if id and s.id.startswith(id.strip().lower())]
        if len(found) != 1:
            raise WorkspaceError(f"You have no subflow {id}. list_flows shows the ones you have.")
        return found[0]

    # --- What agents can do --------------------------------------------------------------

    async def call(self, caller: AgentSession, name: str, given: dict[str, Any],
                   gone: Callable[[], Any]) -> str:
        """Use one tool for a flow's agent, and return what the agent reads.

        :param gone: tells whether the agent stopped listening for the answer.
        """
        tool = _NAMES.get(name)
        if tool is None:
            raise WorkspaceError(f"There is no tool called {name}")
        if caller.closed or caller.archived:
            raise WorkspaceError("This flow was closed")
        known = tool["inputSchema"]
        if unknown := given.keys() - known["properties"].keys():
            raise WorkspaceError(f"{name} does not take {', '.join(sorted(unknown))}")
        if missing := [n for n in known["required"] if not given.get(n)]:
            raise WorkspaceError(f"{name} needs {', '.join(missing)}")
        if name == "wait_for_flows":
            return await self._wait(caller, given.get("flows") or [], bool(given.get("any")), gone)
        person = self.hub.person
        if name == "ask_for_secret":
            return await person.ask_for_secret(caller, **given, seconds=WAIT_SECONDS)
        if name in ("workflow_guide", "save_workflow"):
            return str(await getattr(self.hub.authoring, name)(caller, **given))
        if name in ("show", "write_later"):
            return str(await getattr(person, name)(caller, **given))
        return str(await getattr(self, f"_{name}")(caller, **given))

    async def _start_flow(self, caller: AgentSession, task: str, title: str = "",
                          agent: str = "", model: str = "", worktree: bool = False,
                          workflow: str = "", inputs: dict[str, str] | None = None) -> str:
        root, depth = self._root(caller)
        if depth >= DEPTH:
            raise WorkspaceError("A subflow this deep cannot start its own. Do the work here.")
        self._check_room(root)
        if len(self.under(root)) + self._making[root.id] >= TOTAL:
            raise WorkspaceError(f"This flow already started {TOTAL} subflows. Do the rest here.")
        self._making[root.id] += 1  # A model often starts several at once.
        stops = caller.stops
        try:
            return await self._make(caller, task, title, agent, model, worktree, workflow, inputs,
                                    lambda: caller.stopping or caller.stops != stops
                                    or caller.closed or caller.archived)
        finally:
            self._making[root.id] -= 1

    def _check_room(self, root: AgentSession) -> None:
        working = sum(s.turn is not None for s in self.under(root))
        if working + self._making[root.id] >= RUNNING:
            raise WorkspaceError(f"{RUNNING} subflows already work. Wait for one to end.")

    async def _make(self, caller: AgentSession, task: str, title: str, agent: str, model: str,
                    worktree: bool, workflow: str, inputs: dict[str, str] | None,
                    over: Callable[[], bool]) -> str:
        message: dict[str, Any] = {"text": task}
        if workflow:
            if caller.level == "plan":
                raise WorkspaceError("A workflow can change files, and you may only plan now")
            harness, picked = WORKFLOW + workflow, {}
            message["inputs"] = {n: str(v) for n, v in (inputs or {}).items()}
            await self.hub.workflows.check(caller.space, workflow, message)
            reviewed = (await asyncio.to_thread(
                self.hub.workflows.review, caller.space, workflow))["digest"]
        else:
            harness = self.agent(agent) if agent else caller.harness
            picked = self.model(harness, model) if model else (
                dict(caller.picked) if harness == caller.harness else {})
        self.hub.usable(harness)
        space, branch = caller.space, None
        if worktree:
            if caller.level == "plan":
                raise WorkspaceError("You may only plan now, so there is nothing to keep apart")
            made = await self.hub.add_worktree(space, task=title or task, here=True)
            space, branch = made["path"], made["branch"]
        if not workflow:
            message["brief"] = "\n\n".join(
                [BRIEF, OWN_COPY.format(branch=branch) if branch else SHARED])
        child = await self.hub.new_chat(space, harness, caller.level, picked, parent=caller.id)
        if over():  # The person stopped the flow while this one was made.
            await self.hub.delete_chat(child.id)
            if branch:
                await self.hub.remove_worktree(caller.space, space, True)
            raise WorkspaceError("The person stopped this flow")
        if title:
            child.title, child.named = _title(title), True
        child.owes = True
        caller._add("flow", flow=child.id, title=child.title or _title(task, child.workflow),
                    harness=harness)
        what = f"Started subflow {child.id[:8]}" + (f" on the branch {branch}" if branch else "")
        if workflow and caller.level != "full":
            # A workflow runs commands on its own, which this agent may not do without asking.
            # The person allows it as it is now: one that changed since does not run.
            child.hold({**message, "digest": reviewed})
            return (f"{what}, but the person has to allow the workflow first. You get a message "
                    "when it ends. Finish your turn if you have nothing else to do.")
        child.send(message)
        return (f"{what}. You get a message when it ends, or use wait_for_flows if you cannot go "
                "on without it.")

    async def _read_flow(self, caller: AgentSession, flow: str) -> str:
        named = [self.hub.agents[id] for id in self._named_in(caller) if id in self.hub.agents]
        child = next((s for s in named if flow and s.id.startswith(flow.strip().lower())),
                     None) or self._one(caller, flow)
        text = child.words() or "Nothing was said yet."
        if len(text) > READ_TEXT:
            text = "[earlier messages left out]\n" + text[-READ_TEXT:]
        if child.turn is None:
            caller.untell(child.id)
        where = "" if child.space == caller.space else f" Its folder is {child.space}."
        return f"{self._status(child)}{where}\n\n{text}"

    @staticmethod
    def _named_in(caller: AgentSession) -> set[str]:
        """Return the flows that the person named in a flow."""
        return {flow["id"] for item in caller.items for flow in item.get("about", [])}

    async def _send_to_flow(self, caller: AgentSession, flow: str, message: str,
                            now: bool = False) -> str:
        child = self._one(caller, flow)
        if child.held:
            raise WorkspaceError("The person has not allowed this workflow yet")
        if child.workflow:
            raise WorkspaceError("A workflow takes no messages. Start it again in its place.")
        if child.archived:
            raise WorkspaceError("The person put this subflow away")
        if child.turn is None:
            self._check_room(self._root(caller)[0])
        child.owes = True
        id = child.send({"text": message})
        if now and any(waiting["id"] == id for waiting in child.queue):
            await child.send_now(id)
        return "Sent. You get a message when it ends."

    async def _stop_flow(self, caller: AgentSession, flow: str) -> str:
        child = self._one(caller, flow)
        child.owes = False
        await self.stop(child)
        return self._status(child)

    async def _list_flows(self, caller: AgentSession) -> str:
        return "\n".join(self._status(s) for s in self.under(caller)) or "You have no subflows."

    async def _list_agents(self, caller: AgentSession) -> str:
        lines = []
        for agent in self.hub.harnesses():
            if not agent["available"] or not agent["installed"]:
                continue
            models = [c["name"] if c["name"] == c["value"] else f"{c['name']} ({c['value']})"
                      for o in self.hub.offers.options(agent["id"]) if o["category"] == "model"
                      for c in o["choices"]]
            lines.append(f"- {agent['id']}" + (" (you)" if agent["id"] == caller.harness else "")
                         + (f". Models: {', '.join(models)}" if models else ""))
        return "\n".join(lines) or "No other agent is installed."

    async def _list_workflows(self, caller: AgentSession) -> str:
        lines = []
        for found in await asyncio.to_thread(self.hub.workflows.listed, caller.space):
            if found["error"]:
                lines.append(f"- {found['name']}: cannot run, its file has an error")
                continue
            inputs = [
                f"  - {i['name']}" + (" (main)" if i["name"] == found["main"] else "")
                + ("" if i["default"] is None else f", default {i['default']!r}")
                + (f": {i['about']}" if i["about"] else "") for i in found["inputs"]
            ]
            lines.append("\n".join([f"- {found['name']}: {found['description'] or ''}", *inputs]))
        return "\n".join(lines) or "This folder has no workflows."

    async def _wait(self, caller: AgentSession, ids: list[str], one: bool,
                    gone: Callable[[], Any]) -> str:
        flows = [self._one(caller, id) for id in ids] if ids else [
            s for s in self.under(caller) if s.turn is not None or s.held or s.owes]
        if not flows:
            return "None of your subflows works now."
        self._awaited.update(s.id for s in flows)
        told: list[str] = []
        try:
            await self._until_over(flows, one, gone)
            if not await gone():
                for child in flows:
                    over = self._over(child)
                    if over:
                        child.owes = False
                        caller.untell(child.id)
                    told.append(self.report(child) if over else self._status(child))
        finally:
            self._awaited.subtract(s.id for s in flows)
            for child in flows:
                if self._over(child):
                    self.rested(child)
        return "\n\n".join(told)

    @staticmethod
    def _over(child: AgentSession) -> bool:
        return child.turn is None and not child.held and not child.between

    async def _until_over(self, flows: list[AgentSession], one: bool,
                          gone: Callable[[], Any]) -> None:
        """Wait until all these flows end, or one, or one needs the person."""
        until = time.monotonic() + WAIT_SECONDS
        blocked = {s.id for s in flows if s.state == "blocked"}
        while left := max(0.0, until - time.monotonic()):
            going = [s for s in flows if not self._over(s)]
            if not going or (one and len(going) < len(flows)) or any(
                s.state == "blocked" and s.id not in blocked for s in going
            ):
                return
            if turns := {s.turn for s in going if s.turn is not None}:
                # In short steps: a question to the person ends no turn.
                await asyncio.wait(turns, timeout=min(1, left),
                                   return_when=asyncio.FIRST_COMPLETED)
            else:
                await asyncio.sleep(min(1, left))
            if await gone():
                return

    def agent(self, name: str) -> str:
        """Return the id of the agent a model named, which is often a little off."""
        found = [a for a in self.hub.harnesses() if a["available"]]
        ids = [a["id"] for a in found]
        wanted = name.strip().lower()
        for match in (lambda id: id.lower() == wanted, lambda id: id.lower().startswith(wanted),
                      lambda id: wanted in id.lower()):
            if id := next((id for id in ids if match(id)), None):
                return id
        names = ", ".join(a["id"] for a in found if a["installed"])
        raise WorkspaceError(f"There is no agent called {name}. You can use: {names}")

    def model(self, harness: str, name: str) -> dict[str, str]:
        option = next((o for o in self.hub.offers.options(harness) if o["category"] == "model"),
                      None)
        if option is None:  # Not seen yet. The agent says when it does not know the name.
            return {"model": name}
        wanted = name.strip().lower()
        for match in (lambda c: wanted in (c["value"].lower(), c["name"].lower()),
                      lambda c: wanted in c["value"].lower() or wanted in c["name"].lower()):
            if found := next((c["value"] for c in option["choices"] if match(c)), None):
                return {option["id"]: found}
        names = ", ".join(c["value"] for c in option["choices"])
        raise WorkspaceError(f"{harness} has no model {name}. It offers: {names}")

    # --- The same message for several agents ------------------------------------------------

    async def ask_several(self, parent: AgentSession, message: dict[str, Any],
                          agents: list[tuple[str, dict[str, str]]]) -> None:
        """Give one message to several agents, each in its own copy of the repository.

        The flow they belong to answers nothing itself: it shows how each one did. Agents that
        may only plan share the folder.

        :param agents: who gets it, each with the model and other options picked for it.
        """
        if parent.items or parent.turn is not None or self._making[parent.id]:
            raise WorkspaceError("Ask several agents in a new flow. They do not know this one.")
        if not 2 <= len(agents) <= SEVERAL:
            raise WorkspaceError(f"Choose between 2 and {SEVERAL} agents")
        for harness, _ in agents:
            if harness.startswith(WORKFLOW):
                raise WorkspaceError("Only agents can get the same message, not workflows")
            self.hub.usable(harness)
        self._making[parent.id] += len(agents)
        try:
            await self._ask_each(parent, message, agents)
        finally:
            self._making[parent.id] -= len(agents)

    async def _ask_each(self, parent: AgentSession, message: dict[str, Any],
                        agents: list[tuple[str, dict[str, str]]]) -> None:
        folders = [parent.space] * len(agents)
        if parent.level != "plan":
            if not (Path(parent.space) / ".git").exists():
                raise WorkspaceError("They would all change the same files. Choose a folder with "
                                     "Git, or let them only plan.")
            folders = [(await self.hub.add_worktree(parent.space, task=message["text"], here=True))
                       ["path"] for _ in agents]
        parent.title = parent.title or _title(message["text"])
        parent.updated_at = time.time()
        asked = parent._add("user", to=parent.harness, inputs={}, **{
            name: message.get(name, []) for name in ("text", "files", "images", "attached",
                                                     "about")})
        children = []
        for (harness, picked), space in zip(agents, folders, strict=True):
            child = await self.hub.new_chat(space, harness, parent.level, picked, parent=parent.id)
            child.title, child.named, child.trial = self._named(harness, picked), True, True
            parent._add("flow", flow=child.id, title=child.title, harness=harness,
                        group=asked["id"])
            children.append(child)
        for child in children:  # Together, so that none is over before the last one began.
            child.send(message)
        parent._refresh()

    def _named(self, harness: str, picked: dict[str, str]) -> str:
        """Return an agent's name with that of its model, when one is picked."""
        for option in self.hub.offers.options(harness):
            if option["category"] == "model" and option["id"] in picked:
                return next((f"{harness} · {c['name']}" for c in option["choices"]
                             if c["value"] == picked[option["id"]]), harness)
        return harness

    # --- What agents are told ---------------------------------------------------------------

    def told_of(self, caller: AgentSession, id: str) -> str:
        """Tell an agent of another flow, which the person named in a message."""
        flow = self.hub.agents.get(id)
        if flow is None:
            return "(The user named a flow that was deleted since.)"
        about = f"The user names the flow “{flow.title or 'New flow'}”, a conversation with " \
                f"{flow.workflow or flow.harness} in {flow.space}. "
        if not caller.equipped:
            return f"{about}This is what was said there.\n\n<flow>\n" \
                   f"{flow.words()[-READ_TEXT:]}\n</flow>"
        said = next((i["text"] for i in reversed(flow.items)
                     if i["kind"] == "assistant" and not i.get("within")), "")
        return f"{about}Read it with read_flow, with the id {flow.id[:8]}." + (
            f" Its last answer:\n\n<answer>\n{said[:NAMED_TEXT]}\n</answer>" if said else "")

    def _status(self, child: AgentSession) -> str:
        going = {"working": "works", "blocked": "waits for the person"}.get(child.state)
        if going is None:
            end = next((i for i in reversed(child.items) if i["kind"] == "turn_end"), None)
            going = "has not started" if end is None else {
                "failed": "failed", "cancelled": "was stopped",
            }.get(end["reason"], "is done")
        line = f" Now: {child.line}" if child.state == "working" and child.line else ""
        return f"Subflow {child.id[:8]} “{child.title or 'New flow'}” ({child.harness}) " \
               f"{going}.{line}"

    def report(self, child: AgentSession) -> str:
        """Say how a subflow ended, in words for the agent that started it."""
        parts, end = [self._status(child)], self.end(child)
        if files := end.get("files"):
            names = [f["path"] for f in files]
            more = f" and {len(names) - 30} more" if len(names) > 30 else ""
            parts.append(f"It changed {', '.join(names[:30])}{more}.")
        if Path(child.space) != Path(self._space(child)):
            parts.append(f"Its folder is {child.space}.")
        said, wrong = self.answer(child)
        parts += wrong
        if len(said) > ANSWER_TEXT:
            said = said[:ANSWER_TEXT] + "\n[the rest is left out; read_flow shows it]"
        if said:
            parts.append(f"<answer>\n{said}\n</answer>")
        return "\n".join(parts)

    @staticmethod
    def _last(flow: AgentSession) -> list[dict[str, Any]]:
        """Return what came after a flow's last message, the latest first."""
        return list(takewhile(lambda item: item["kind"] != "user", reversed(flow.items)))

    def end(self, flow: AgentSession) -> dict[str, Any]:
        """Return how the work on a flow's last message ended; empty while it goes on."""
        return next((i for i in self._last(flow) if i["kind"] == "turn_end"), {})

    def answer(self, flow: AgentSession) -> tuple[str, list[str]]:
        """Return what a flow said last to its last message, and what went wrong with it."""
        last, end = self._last(flow), self.end(flow)
        said = next((i["text"] for i in last if i["kind"] == "assistant" and i["text"].strip()
                     and not i.get("within")), "")
        wrong = []
        for item in last:
            if item["kind"] == "run":
                said = "\n\n".join([item["text"], *(r["text"] for r in item.get("results", []))])
            elif item["kind"] == "notice" and (item.get("tone") == "error" or not end):
                wrong.append(item["text"])
        return said.strip(), wrong

    def _space(self, child: AgentSession) -> str:
        parent = self.hub.agents.get(child.parent or "")
        return parent.space if parent else child.space

    def rested(self, child: AgentSession) -> None:
        """Tell the agent that started a flow, or the person who did, that it ended."""
        if child.trial and not self.hub.closing:
            child.trial = False
            parent = self.hub.agents.get(child.parent or "")
            if parent and not any(s.trial for s in self.of(parent)):
                parent.unseen, parent.updated_at = True, time.time()
                parent._refresh()
        if not child.owes or self.hub.closing or self._awaited[child.id] > 0:
            return
        child.owes = False
        self.tell(child, self.report(child))

    def tell(self, child: AgentSession, text: str) -> None:
        """Give the flow that a subflow belongs to a report about it."""
        parent = self.hub.agents.get(child.parent or "")
        if parent is None or parent.archived or parent.closed:
            return
        if parent.workflow:  # Nobody there reads messages; the next agent is told.
            parent._add("notice", text=text, tone="info")
            return
        parent.tell({"text": text, "flows": [
            {"id": child.id, "title": child.title or "", "text": text}]})

    # --- Together with the flow they belong to ---------------------------------------------------

    async def stop(self, session: AgentSession, every: bool = False) -> None:
        """Stop a flow and the subflows that work for it.

        :param every: also those the person went on with alone.
        """
        family = [s for s in self.under(session) if every or s.owes or s.trial]
        for child in family:
            child.owes = child.trial = False
            if every:  # They go out of sight, so nothing may begin there.
                child.hush()
        if every:
            session.hush()
        await asyncio.gather(*(s.stop() for s in (session, *family)))

    def catch_up(self) -> None:
        """Keep the reports of subflows that the server's last stop cut short.

        They wait in the queue: no agent starts again before the person says so.
        """
        for child in list(self.hub.agents.values()):
            parent = self.hub.agents.get(child.parent or "")
            if child.trial:
                self.rested(child)
            if child.owes and not child.held and parent:
                parent.paused = True
                self.rested(child)


async def head(root: Path) -> str | None:
    """Return the commit a folder is on, or ``None`` before the first one."""
    with suppress(WorkspaceError):
        return (await git.run(root, "rev-parse", "HEAD")).strip()
    return None
