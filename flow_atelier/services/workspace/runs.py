"""A workflow run read as a conversation: its steps, what each did, and the result.

Everything comes from the files a run writes, so one started from a terminal or
by a schedule reads the same as one started on the page. The items are the ones
of :mod:`flow_atelier.services.workspace.agents`, plus a ``step`` that others
name as the place they belong to, and a ``run_end`` with the result.
"""
from __future__ import annotations

import json
import os
import re
from collections import defaultdict
from datetime import datetime
from typing import Any

import yaml

from flow_atelier.cli.rendering.render import _redact, _tool_arg
from flow_atelier.core.atelier import Atelier
from flow_atelier.modules.engine import PERMISSIONS_NOTICE
from flow_atelier.modules.flow_view import _stamped_by, build_task_log
from flow_atelier.modules.liveness import display_status
from flow_atelier.schemas.api import FlowTaskView, FlowView
from flow_atelier.schemas.conduit import Conduit
from flow_atelier.schemas.log import IntermediateStep, LogEntry, StepKind
from flow_atelier.services.workspace.agents import _tail

Item = dict[str, Any]
PRINTED = (StepKind.stdout, StepKind.stderr)
RESULT_TEXT = 60_000
# Inputs people write a sentence in, by the names recipes give them.
MAIN_INPUTS = (
    "prompt", "message", "task", "goal", "request", "question", "idea", "topic", "instructions",
    "description", "text", "input",
)
# The part of a tool's saved result that a person reads. It may be cut short, so not JSON.
_PRINTED = re.compile(
    r'"(?:formatted_output|aggregated_output|output|stdout|content|text|error|message)"\s*:\s*'
    r'"((?:[^"\\]|\\.)+)'
)
_STRING = re.compile(r'"((?:[^"\\]|\\.)+)')


def main_input(conduit: Conduit) -> str | None:
    """Return the input that a chat message fills in, or ``None`` when none fits."""
    if named := next((name for name in MAIN_INPUTS if name in conduit.inputs), None):
        return named
    return next((n for n, spec in conduit.inputs.items() if spec.default is None), None)


def _at(value: str | None) -> float | None:
    try:
        return datetime.fromisoformat(value).timestamp() if value else None
    except ValueError:
        return None


def _printed(raw: str) -> str:
    """Return the text in a tool's saved result, which is JSON cut at a fixed length."""
    found = _PRINTED.search(raw) or _STRING.match(raw)
    if found is None:
        return "" if raw[:1] in ("{", "[") else raw
    try:
        return str(json.loads(f'"{found[1]}"'))
    except ValueError:  # Cut in the middle of an escaped character.
        return found[1]


class RunThread:
    """One run, read again only where its files changed.

    :param atelier: a facade over the store that holds the run.
    :param flow_id: the run.
    :param under: for a sub-run, the id of the step that started it.
    :raises FileNotFoundError: when there is no such run.
    """

    def __init__(self, atelier: Atelier, flow_id: str, under: str | None = None) -> None:
        self.flow_id = flow_id
        self.under = under
        self.atelier = atelier.for_flow(flow_id)
        self.view: FlowView = self.atelier.get_flow_view(flow_id)
        # The inputs it was started with.
        self.given = {name: str(value)
                      for name, value in self.atelier.store.read_input(flow_id).items()}
        self._signature: Any = None
        self._offset = 0
        self._steps: dict[tuple[str, int], list[IntermediateStep]] = defaultdict(list)
        self._entries: dict[tuple[str, int], list[LogEntry]] = {}
        self._reasons: dict[str, str | None] = {}
        self._children: dict[tuple[str, int], str] = {}
        self._subs: dict[str, RunThread] = {}
        self._built: dict[str, tuple[Any, list[Item]]] = {}

    # --- Reading ----------------------------------------------------------------

    def _read(self) -> None:
        store = self.atelier.store
        signature = store.flow_files_signature(self.flow_id)
        progress = store.read_progress(self.flow_id)
        # A sub-run's folder appears just before the engine says which step started it.
        unlinked = any(
            t.tool == "tool:conduit" and t.status == "running"
            and (t.name, t.iteration) not in self._children for t in self.view.tasks
        )
        if (signature == self._signature and not unlinked
                and display_status(progress) == self.view.display_status):
            return
        self._signature = signature
        self.view = self.atelier.get_flow_view(self.flow_id)
        self._reasons = {name: t.reason for name, t in progress.tasks.items()}
        records, self._offset = store.read_steps(self.flow_id, self._offset)
        for record in records:
            self._steps[record.task, record.iteration].append(record.step)
        entries = defaultdict(list)
        for entry in store.read_logs(self.flow_id):
            entries[entry.task, entry.iteration].append(entry)
        self._entries = dict(entries)
        for task in self.view.tasks:
            if task.tool != "tool:conduit":
                continue
            log = build_task_log(
                task.name, task.tool, progress.tasks.get(task.name),
                [e for (name, _), found in entries.items() if name == task.name for e in found],
                [], self.atelier.task_sub_runs(self.flow_id, task.name),
            )
            for found in log.rounds:
                if found.child_flow_id:
                    self._children[task.name, found.iteration] = found.child_flow_id

    @property
    def going(self) -> bool:
        """Whether the run still works or waits, as far as its files say."""
        return self.view.display_status == "running"

    def items(self) -> list[Item]:
        """Return the conversation as it is now."""
        self._read()
        rounds: list[tuple[float, FlowTaskView, int]] = []
        for task in self.view.tasks:
            numbers = {n for name, n in (*self._steps, *self._entries) if name == task.name}
            if task.status == "running" or not numbers:
                numbers.add(task.iteration)
            for number in sorted(numbers):
                rounds.append((self._began(task.name, number) or float("inf"), task, number))
        # In the order they began. What did not begin yet stays in the order of the recipe,
        # what runs first.
        rounds.sort(key=lambda r: (r[0], r[1].status != "running"))
        items = [item for _, task, number in rounds for item in self._round(task, number)]
        if self.under is None and not self.going:
            items.append(self._end())
        return items

    def _began(self, task: str, number: int) -> float | None:
        entries = self._entries.get((task, number))
        steps = self._steps.get((task, number))
        times = [_at(entries[0].started_at) if entries else None,
                 _at(steps[0].timestamp) if steps else None]
        return min((t for t in times if t is not None), default=None)

    # --- One round of one step ------------------------------------------------------

    def _round(self, task: FlowTaskView, number: int) -> list[Item]:
        key = (task.name, number)
        header = f"{self.flow_id}/{task.name}/{number}"
        steps, entries = self._steps.get(key, []), self._entries.get(key, [])
        child = self._children.get(key)
        known = (task, self.going, len(steps), len(entries), child)
        cached = self._built.get(header)
        if cached and cached[0] == known:
            items = cached[1]
        else:
            items = self._build(header, task, number, steps, entries)
            self._built[header] = (known, items)
        if child is None:
            return items
        if child not in self._subs:
            try:
                self._subs[child] = RunThread(self.atelier, child, header)
            except FileNotFoundError:
                return items
        return [*items, *self._subs[child].items()]

    def _build(self, header: str, task: FlowTaskView, number: int,
               steps: list[IntermediateStep], entries: list[LogEntry]) -> list[Item]:
        running = task.status == "running" and task.iteration == number
        last = entries[-1] if entries else None
        if running:
            state = "running" if self.going else "stopped"
        elif last is not None:
            state = ("completed" if last.exit_code == 0 else
                     "stopped" if last.extra.get("approval_rejected") else "failed")
        else:
            state = task.status
        top: Item = {
            "id": header, "kind": "step", "name": task.name, "tool": task.tool,
            "about": task.description, "round": number, "of": task.of, "state": state,
            "flow": self.flow_id, "at": self._began(task.name, number), "seconds": None,
            "prompt": None,
            "reason": self._reasons.get(task.name) if running or not entries else None,
        }
        if entries and not running:
            top["seconds"] = round(sum(e.duration_seconds for e in entries), 1)
        agent = task.tool.startswith("harness:")
        if agent and last is not None:
            top["prompt"] = _redact(last.command).strip()
        inside: list[Item] = []
        remaining = list(steps)
        for index, entry in enumerate(entries):
            end = datetime.fromisoformat(entry.finished_at)
            cut = 0
            while cut < len(remaining) and _stamped_by(remaining[cut], end):
                cut += 1
            mine, remaining = remaining[:cut], remaining[cut:]
            inside += self._attempt(f"{header}/{index}", task, mine, entry)
        if remaining or running:
            inside += self._attempt(f"{header}/{len(entries)}", task, remaining, None)
        ended = state != "running"
        for item in inside:
            if ended and item["kind"] == "tool" and item["status"] == "in_progress":
                item["status"] = "completed" if state == "completed" else "failed"
        items = [top, *({**item, "step": header} for item in inside)]
        if self.under:
            items[0]["step"] = self.under
        return items

    def _attempt(self, id: str, task: FlowTaskView, steps: list[IntermediateStep],
                 entry: LogEntry | None) -> list[Item]:
        """Return what one try did. ``entry`` is missing while it runs."""
        failed = entry is not None and entry.exit_code != 0
        items = _talk(id, [s for s in steps if s.kind not in PRINTED], self.view.run_path or "")
        if task.tool.startswith("harness:"):
            if entry is None:
                return items
            text = (entry.last_turn_output or entry.output).strip()
            # An older Atelier saved an agent's words only at the end.
            if text and not any(item["kind"] == "assistant" for item in items):
                items.append({"id": f"{id}/said", "kind": "assistant", "text": _redact(text)})
            if failed and entry.stderr.strip():
                items.append(_error(id, entry.stderr))
        elif task.tool == "tool:hitl":
            if entry is not None:
                items.append({
                    "id": f"{id}/gate", "kind": "gate", "prompt": _redact(entry.command.strip()),
                    "answer": _redact(_answers(entry)), "allowed": not failed,
                })
        elif task.tool == "tool:conduit":
            if failed and entry is not None and entry.stderr.strip():
                items.append(_error(id, entry.stderr))
        elif entry is not None or steps:
            printed = "".join(f"{s.text.rstrip(chr(10))}\n" for s in steps if s.kind in PRINTED)
            if entry is not None:  # Saved whole at the end; the live lines may be cut short.
                printed = "\n".join(t.rstrip() for t in (entry.stdout, entry.stderr) if t.strip())
            command = _redact(entry.command.strip()) if entry else ""
            shell = task.tool == "tool:bash"
            items.append({
                "id": f"{id}/ran", "kind": "tool", "tool": "execute" if shell else "other",
                "title": task.description or task.name,
                "status": "in_progress" if entry is None else "failed" if failed else "completed",
                "text": _tail(_redact(printed)),
                **({"command": command} if command else {}),
                **({"exit_code": entry.exit_code} if failed and entry else {}),
            })
        return items

    # --- The result -------------------------------------------------------------------

    def _end(self) -> Item:
        begun, ended = _at(self.view.started_at), _at(self.view.finished_at)
        return {
            "id": f"{self.flow_id}/end", "kind": "run_end", "at": ended,
            "status": self.status, "results": self.results(),
            "seconds": round(ended - begun, 1) if begun and ended else None,
        }

    def results(self) -> list[Item]:
        """Return what the last steps gave: those that no other step waits for."""
        needed = {name for task in self.view.tasks for name in task.depends_on}
        found: list[Item] = []
        for task in self.view.tasks:
            if task.name in needed or task.status != "completed" or task.tool == "tool:hitl":
                continue
            entries = [e for (name, _), es in self._entries.items() if name == task.name
                       for e in es]
            last = max(entries, key=lambda e: e.finished_at, default=None)
            if last is None:
                continue
            child = self._children.get((task.name, last.iteration))
            if child in self._subs:
                found += self._subs[child].results()
                continue
            text = (last.last_turn_output or last.output or last.stdout).strip()
            if text:
                found.append({"task": task.name, "text": _redact(text)[:RESULT_TEXT],
                              "code": task.tool == "tool:bash"})
        return found

    def refused(self) -> str:
        """Name the approval step where a person said no, if one did."""
        for (name, _), entries in self._entries.items():
            if entries[-1].extra.get("approval_rejected"):
                return name
        return next((found for child in self._subs.values() if (found := child.refused())), "")

    @property
    def status(self) -> str:
        """How the run is doing. A person who says no at an approval stops it."""
        status = self.view.display_status
        return "stopped" if status == "failed" and self.refused() else status

    def failure(self) -> str:
        """Say which step failed and with what, for an agent that has to fix it."""
        for (name, _), entries in reversed(self._entries.items()):
            last = entries[-1]
            if last.exit_code == 0:
                continue
            child = self._subs.get(self._children.get((name, last.iteration), ""))
            if child is not None and (inner := child.failure()):
                return f"{name} › {inner}"
            why = (last.stderr.strip() or last.stdout.strip() or last.output.strip()
                   or f"exit code {last.exit_code}")
            return f"step {name}:\n{_redact(why)[-3000:]}"
        return ""


def _talk(id: str, steps: list[IntermediateStep], root: str) -> list[Item]:
    """Turn an agent's saved steps into messages, thoughts and tool calls."""
    def short(path: str) -> str:
        return path.removeprefix(root + os.sep)

    items: list[Item] = []
    calls: dict[str, Item] = {}
    for index, step in enumerate(steps):
        last = items[-1] if items else None
        if step.kind in (StepKind.message, StepKind.thinking):
            kind, gap = ("assistant", "") if step.kind == StepKind.message else ("thought", "\n")
            if last and last["kind"] == kind:
                last["text"] += gap + step.text
            else:
                items.append({"id": f"{id}/{index}", "kind": kind, "text": step.text})
        elif step.kind == StepKind.tool_call:
            title, arg = _redact(step.tool_name) or "Tool", short(_tool_arg(step))
            item = {
                "id": f"{id}/{index}", "kind": "tool", "title": title,
                "tool": step.tool_kind or "other", "status": "in_progress",
                "paths": [{"path": short(path), "line": None} for path in step.locations],
            }
            if arg and arg.rstrip("…") not in title:
                if step.tool_kind == "execute":
                    item["command"] = arg
                else:
                    item["title"] = f"{title} {arg}"
            items.append(item)
            calls[step.tool_call_id] = item
        elif step.kind == StepKind.tool_result:
            if (item := calls.get(step.tool_call_id)) is None:
                continue
            item["status"] = "failed" if step.tool_status == "failed" else "completed"
            if text := _printed(step.tool_output).strip():
                item["text"] = _redact(text)
        elif step.kind == StepKind.interaction and step.text != PERMISSIONS_NOTICE:
            items.append({"id": f"{id}/{index}", "kind": "notice", "tone": "info",
                          "text": _redact(step.text.strip())})
    for item in items:
        if item["kind"] in ("assistant", "thought"):
            item["text"] = _redact(item["text"].lstrip("\n"))
    return items


def _error(id: str, text: str) -> Item:
    return {"id": f"{id}/error", "kind": "notice", "tone": "error",
            "text": _redact(text.strip())[-3000:]}


def _answers(entry: LogEntry) -> str:
    """Return a gate's saved answers in one readable line for each."""
    if entry.exit_code != 0:
        return entry.stderr.strip()
    try:
        saved = yaml.safe_load(entry.output)
    except yaml.YAMLError:
        saved = None
    if not isinstance(saved, dict):
        return entry.output.strip()
    if len(saved) == 1:
        return str(next(iter(saved.values())))
    return "\n".join(f"{name}: {value}" for name, value in saved.items())


def changes(old: list[Item], new: list[Item]) -> list[dict[str, Any]] | None:
    """Return the messages that turn ``old`` into ``new`` on a page that has ``old``.

    The page keeps the order in which items of the same step arrive, so only that
    order matters.

    :returns: the messages, or ``None`` when only sending everything again will do.
    """
    def order(items: list[Item]) -> dict[str | None, list[str]]:
        groups: dict[str | None, list[str]] = defaultdict(list)
        for item in items:
            groups[item.get("step")].append(item["id"])
        return groups

    after = order(new)
    if any(after[step][:len(ids)] != ids for step, ids in order(old).items()):
        return None
    had = {item["id"]: item for item in old}
    messages: list[dict[str, Any]] = []
    for item in new:
        was = had.get(item["id"])
        if was == item:
            continue
        grown = item.get("text") or ""
        if (was and was.get("text") and grown.startswith(was["text"])
                and {**was, "text": ""} == {**item, "text": ""}):
            messages.append({"type": "append", "item": item["id"],
                             "text": grown[len(was["text"]):]})
        else:
            messages.append({"type": "item", "item": item})
    return messages
