"""Workflows in the workspace: what a folder has, and every run as a session.

A run that answers a chat belongs to that chat. Any other one, started from a
terminal, a schedule or the run page, is a session of its own.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import TYPE_CHECKING, Any

from flow_atelier.cli.rendering.render import format_conduit_error
from flow_atelier.core.atelier import Atelier
from flow_atelier.schemas.api import PriorFlow
from flow_atelier.schemas.conduit import Conduit
from flow_atelier.services.api.launch import preview, resolve_folder
from flow_atelier.services.api.server_runs import ServerRuns, project_atelier
from flow_atelier.services.executor.login_files import replace_private
from flow_atelier.services.store.events import RunRecordError
from flow_atelier.services.workspace.agents import WORKFLOW, question
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.runs import Item, RunThread, _at, changes, main_input

if TYPE_CHECKING:
    from flow_atelier.services.workspace.hub import Page, Workspace

logger = logging.getLogger(__name__)

# How a run's id is told apart from a chat's on the page's connection.
RUN = "run:"
FOLLOW_SECONDS = 0.3
LIST_SECONDS = 2
LISTED_DAYS = 7
OVER = {"completed": "done", "failed": "failed", "crashed": "failed"}
# The same in the words of a flow's last turn.
ENDED = {"completed": "end_turn", "failed": "failed", "crashed": "failed", "stopped": "cancelled"}


class Workflows:
    """Start a folder's workflows and say what they are.

    :param runs: the server's own runs.
    """

    def __init__(self, runs: ServerRuns) -> None:
        self.runs = runs

    async def launch(self, space: str, name: str, message: dict[str, Any],
                     home: str | None = None) -> str:
        """Run a workflow for a chat message, which fills in the main input.

        :param home: the folder that has the workflow, when it is not the one to run in.
        :returns: the run's id.
        """
        return await self.runs.launch(space, name, await self.check(home or space, name, message),
                                      message.get("digest"), home=home)

    async def check(self, home: str, name: str, message: dict[str, Any]) -> dict[str, str]:
        """Return the inputs a message gives a workflow.

        :raises WorkspaceError: when it cannot run with them.
        """
        conduit = await asyncio.to_thread(self._read, home, name)
        inputs = {n: v for n, v in (message.get("inputs") or {}).items() if v.strip()}
        if message["text"].strip():
            main = main_input(conduit)
            if main is None:
                raise WorkspaceError(f"{name} takes no message. Fill in its fields instead.")
            inputs[main] = message["text"]
            if attached := message.get("attached"):
                inputs[main] += "\n\nAttached files:\n" + "\n".join(
                    f"- {file['path']}" for file in attached)
        missing = [n for n, spec in conduit.inputs.items()
                   if spec.default is None and n not in inputs]
        if missing:
            raise WorkspaceError(f"{name} still needs: {', '.join(missing)}")
        return inputs

    def _read(self, home: str, name: str) -> Conduit:
        try:
            return project_atelier(self.runs.atelier, home).store.read_conduit(name)
        except FileNotFoundError:
            raise WorkspaceError(f"There is no workflow called {name} in {home}") from None
        except ValueError as exc:
            raise WorkspaceError(format_conduit_error(exc)) from exc

    async def outcome(self, flow_id: str) -> Item:
        """Say how a run ended, with its results or what went wrong."""
        def read() -> Item:
            return self._ended(RunThread(self.runs.atelier, flow_id))

        return await asyncio.to_thread(read)

    @staticmethod
    def _ended(thread: RunThread) -> Item:
        thread.items()
        status = thread.status
        done = status == "completed"
        no = thread.refused() if status == "stopped" else ""
        return {"status": status,
                "text": "" if done else f"The answer at “{no}” was no." if no else thread.failure(),
                "results": thread.results() if done else []}

    async def told(self, flow_id: str) -> tuple[Item, Item]:
        """Return a run that ended as a message and its answer, to begin a chat with."""
        def read() -> tuple[Item, Item]:
            thread = RunThread(self.runs.atelier, flow_id)
            ended = self._ended(thread)
            if thread.going:
                raise WorkspaceError("Wait until the run ends")
            name, inputs = thread.view.conduit_name, dict(thread.given)
            main = conduit_source = None
            try:
                conduit = thread.atelier.store.read_conduit(name)
                conduit_source = thread.atelier.store.conduit_source(name)
            except (OSError, ValueError):
                pass  # Deleted or broken since. What it was given still shows.
            else:
                main = main_input(conduit)
                # The answers to the run's own questions are saved beside its inputs.
                inputs = {n: v for n, v in inputs.items() if n in conduit.inputs}
            begun = _at(thread.view.started_at) or time.time()
            home, to = self.runs.home(flow_id), WORKFLOW + name
            if home and home != thread.view.run_path and conduit_source != "global":
                to += f"@{home}"
            return (
                {"kind": "user", "at": begun, "text": inputs.pop(main or "", ""),
                 "inputs": inputs, "to": to, "files": [], "images": []},
                {"kind": "run", "at": begun, "flow": flow_id, "name": name, **ended},
            )

        return await asyncio.to_thread(read)

    def listed(self, space: str) -> list[dict[str, Any]]:
        """List a folder's workflows, and the ones for every folder."""
        atelier = project_atelier(self.runs.atelier, space)
        found: list[dict[str, Any]] = []
        for name, source in atelier.store.list_conduits_with_source():
            try:
                conduit = atelier.store.read_conduit(name)
            except FileNotFoundError:
                continue
            except Exception as exc:  # noqa: BLE001 - one broken file must not hide the rest
                found.append({"name": name, "source": source, "error": format_conduit_error(exc)})
                continue
            found.append({
                "name": name, "source": source, "description": conduit.description,
                "main": main_input(conduit), "error": None,
                "inputs": [{"name": n, "about": spec.description, "default": spec.default}
                           for n, spec in conduit.inputs.items()],
                "steps": [{"name": t.name, "tool": t.tool, "about": t.description}
                          for t in conduit.tasks],
            })
        return found

    def review(self, space: str, name: str, home: str | None = None) -> dict[str, Any]:
        """Say what a workflow may do here, and the digest that holds it to that."""
        conduit = self._read(home or space, name)
        atelier = project_atelier(self.runs.atelier, home or space)
        shown = preview(atelier, conduit, resolve_folder(atelier, space))
        return {"effects": shown.effects, "digest": shown.launch_digest, "file": shown.recipe_path}


class _Followed:
    def __init__(self, thread: RunThread) -> None:
        self.thread = thread
        self.items: list[Item] = []
        self.detail: dict[str, Any] = {}
        self.damaged = False
        self.lock = asyncio.Lock()


class RunSessions:
    """The runs of the open folders, and what their pages are told about them.

    :param hub: the workspace, for its pages and chats.
    :param workflows: the server's own runs.
    """

    def __init__(self, hub: Workspace, workflows: Workflows) -> None:
        self.hub = hub
        self.runs = workflows.runs
        self.atelier: Atelier = workflows.runs.atelier
        self.path = hub.folder / "runs.json"
        self.views: dict[str, dict[str, Any]] = {}
        # What the person did with a run: read, renamed, put away.
        self.marks: dict[str, dict[str, Any]] = {}
        self.since = time.time()
        # Runs that answer a chat, listed as that chat.
        self.claimed: set[str] = set()
        self._followed: dict[str, _Followed] = {}
        # Whether a failed run failed, or a person said no, by its id and when it ended.
        self._ends: dict[tuple[str, str | None], str] = {}
        self.look = asyncio.Event()

    def load(self) -> None:
        """Read what the person did with earlier runs."""
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8"))
            self.since, self.marks = float(saved["since"]), dict(saved["runs"])
        except (OSError, ValueError, KeyError, TypeError):
            self._save()  # Runs from before now are not news.

    def _save(self) -> None:
        try:
            replace_private(self.path, json.dumps(
                {"since": self.since, "runs": self.marks}).encode())
        except OSError as exc:  # Such as a full disk.
            logger.warning("could not save the list of runs: %s", exc)

    # --- The list ---------------------------------------------------------------------

    async def keep_list(self) -> None:
        """Keep the list current while a page is open."""
        while True:
            if self.hub.pages:
                try:
                    await self.read_list()
                except Exception:  # noqa: BLE001 - the next look tries again
                    logger.warning("could not list the runs", exc_info=True)
            try:
                async with asyncio.timeout(LIST_SECONDS):
                    await self.look.wait()
            except TimeoutError:
                pass
            self.look.clear()

    async def read_list(self) -> None:
        """Look for new and changed runs, and tell the pages."""
        since = time.time() - LISTED_DAYS * 86_400
        found, known = await asyncio.gather(
            asyncio.to_thread(self.atelier.list_prior_flows, modified_since=since),
            self.hub.spaces.known(),
        )
        views = {}
        shown = [flow for flow in found if flow.project in known
                 and flow.flow_id not in self.claimed
                 and not self.marks.get(flow.flow_id, {}).get("hidden")]
        await asyncio.to_thread(self._read_ends, shown)
        for flow in shown:
            view = self._view(flow)
            views[view["id"]] = view
        for id in self.views.keys() - views.keys():
            # Its record may still be there, such as for a run that a flow goes on with.
            self.hub.say({"type": "unlisted", "session": id})
        for id, view in views.items():
            if self.views.get(id) != view:
                self.hub.say({"type": "session", "session": view})
        self.views = views
        if stale := self.marks.keys() - {flow.flow_id for flow in found}:
            # The list only goes back so far; a mark of an older run has no use.
            for flow_id in stale:
                if time.time() - self.marks[flow_id].get("at", 0) > LISTED_DAYS * 86_400:
                    del self.marks[flow_id]

    def _read_ends(self, flows: list[PriorFlow]) -> None:
        """See which of the failed runs only stopped at a person's no."""
        for flow in flows:
            key = (flow.flow_id, flow.finished_at)
            if flow.status == "failed" and key not in self._ends:
                try:
                    thread = RunThread(self.atelier, flow.flow_id)
                    thread.items()
                    self._ends[key] = thread.status
                except (OSError, ValueError, LookupError, RunRecordError):
                    self._ends[key] = flow.status

    def _view(self, flow: PriorFlow) -> dict[str, Any]:
        status = self._ends.get((flow.flow_id, flow.finished_at), flow.status)
        mark = self.marks.get(flow.flow_id, {})
        begun, ended = _at(flow.started_at), _at(flow.finished_at)
        if flow.status == "running":
            state = "blocked" if self.waits(flow.flow_id) else "working"
        elif mark.get("seen") or (ended or begun or 0) < self.since:
            state = "idle"
        else:
            state = OVER.get(status, "idle")
        return {
            "id": RUN + flow.flow_id, "kind": "run", "space": flow.project, "state": state,
            "title": mark.get("title") or flow.conduit_name, "workflow": flow.conduit_name,
            "created_at": begun, "updated_at": ended or begun, "status": status,
            "archived": mark.get("archived", False), "pinned": mark.get("pinned", False),
            "line": question(self.runs, flow.flow_id), "ended": ENDED.get(status),
        }

    def waits(self, flow_id: str) -> bool:
        """Whether a run started here waits for a person."""
        return flow_id in self.runs.inputs.waiting_runs()

    def mark(self, flow_id: str, **what: Any) -> None:
        """Remember what the person did with a run."""
        self.marks[flow_id] = {**self.marks.get(flow_id, {}), **what, "at": time.time()}
        self._save()
        self.look.set()

    async def delete(self, flow_id: str) -> None:
        """Delete a run's records."""
        try:
            await asyncio.to_thread(self.atelier.store.delete_flow, flow_id)
        except RunRecordError as exc:
            raise WorkspaceError("Stop the run before deleting it") from exc
        self.marks.pop(flow_id, None)
        self._save()
        self.look.set()

    # --- One run ------------------------------------------------------------------------

    def watch(self, page: Page, id: str) -> None:
        """Send a page one run's conversation, then each change to it."""
        page.watching.add(id)
        self.hub._spawn(self._show(page, id))

    async def _show(self, page: Page, id: str) -> None:
        followed = await self._refresh(id)
        if followed and id in page.watching:
            page.push({"type": "items", "session": id, "items": followed.items,
                       "detail": followed.detail})

    async def follow(self) -> None:
        """Keep the pages that show a run up to date with its files."""
        while True:
            await asyncio.sleep(FOLLOW_SECONDS)
            shown = {id for page in self.hub.pages for id in page.watching if id.startswith(RUN)}
            for id in self._followed.keys() - shown:
                del self._followed[id]
            for id in shown:
                await self._refresh(id)

    async def _refresh(self, id: str) -> _Followed | None:
        """Read a run again and send what changed to the pages that show it."""
        try:
            if id not in self._followed:
                thread = await asyncio.to_thread(RunThread, self.atelier, id.removeprefix(RUN))
                self._followed.setdefault(id, _Followed(thread))
            followed = self._followed[id]
            async with followed.lock:
                items = await asyncio.to_thread(followed.thread.items)
                items = items + self._requests(followed.thread.flow_id, items)
                detail = self._detail(id, followed.thread)
                messages = changes(followed.items, items)
                was, followed.items, followed.detail = followed.detail, items, detail
                if messages is None:
                    messages = [{"type": "items", "items": items, "detail": detail}]
                elif was != detail:
                    messages.append({"type": "detail", "detail": detail})
                for message in messages:
                    self.hub.say({**message, "session": id}, id)
            return followed
        except FileNotFoundError:
            self.hub._gone(id)
        except Exception:  # noqa: BLE001 - one unreadable run must not stop the others
            followed = self._followed.get(id)
            if followed is None or not followed.items:
                self.hub._gone(id)
            if followed is None or not followed.damaged:  # It is read again several times a second.
                logger.warning("could not read the run %s", id, exc_info=True)
            if followed:
                followed.damaged = True
        return None

    def _requests(self, flow_id: str, items: list[Item]) -> list[Item]:
        """Return what a run waits for, each under the step that asks."""
        found = []
        for asked in self.runs.inputs.pending(flow_id):
            step = next((i["id"] for i in reversed(items) if i["kind"] == "step"
                         and i["flow"] == (asked.sub_flow_id or flow_id)
                         and i["name"] == asked.task), None)
            found.append({"id": asked.request_id, "kind": "request", "step": step,
                          "at": _at(asked.asked_at), "request": asked.model_dump(mode="json")})
        return found

    def _detail(self, id: str, thread: RunThread) -> dict[str, Any]:
        view, listed = thread.view, self.views.get(id, {})
        status = thread.status
        going = "blocked" if self.waits(thread.flow_id) else "working"
        return {
            "id": id, "kind": "run", "space": view.run_path or "", "flow": thread.flow_id,
            "title": listed.get("title") or view.conduit_name, "workflow": view.conduit_name,
            "state": going if status == "running" else listed.get("state", "idle"),
            "status": status, "started_at": _at(view.started_at),
            "finished_at": _at(view.finished_at), "parent": view.parent_flow_id,
            "inputs": thread.given, "here": self.runs.owns(thread.flow_id),
        }
