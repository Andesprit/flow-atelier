"""What was done in a flow, told to an agent that makes a workflow of it.

:meth:`AgentSession.words` tells what was said. This also tells who did what: the commands and how
they ended, the files, the person's answers, and all of that for the subflows.
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable
from typing import Any

from flow_atelier.modules.keys import leave_out_keys
from flow_atelier.services.workspace.agents import READ_KINDS, AgentSession

RECORD_TEXT = 80_000
# How much is told of an answer, a command and the output of one that failed. The next line is
# for a longer conversation.
CUTS = ((6_000, 2_000, 800), (2_000, 800, 300), (600, 300, 120), (200, 160, 0))
ENDS = {"end_turn": "Done", "cancelled": "The person stopped it", "failed": "It failed"}

Item = dict[str, Any]


def record(flow: AgentSession, others: dict[str, AgentSession], until: str) -> str:
    """Tell what was done in a flow and in its subflows, without the keys that were used in it.

    :param others: every flow by its id, to find the subflows.
    :param until: the message where the record ends.
    """
    text = ""
    for cuts in CUTS:
        text = leave_out_keys(_Record(others, *cuts).of(flow, until))
        if len(text) <= RECORD_TEXT:
            return text
    # The beginning has the goal, and the end has what the person was happy with.
    begin = RECORD_TEXT // 3
    return (f"{text[:begin]}\n\n[The record is too long. A part of the middle is left out.]\n\n"
            f"{text[begin - RECORD_TEXT:]}")


def _cut(text: str, most: int) -> str:
    text = leave_out_keys(text.strip())  # First, because a part of a key does not look like one.
    return text if len(text) <= most else f"{text[:most].rstrip()} […]"


class _Record:
    def __init__(self, others: dict[str, AgentSession], answer: int, command: int,
                 failure: int) -> None:
        self.others = others
        self.answer, self.command, self.failure = answer, command, failure

    def of(self, flow: AgentSession, until: str | None = None, depth: int = 0) -> str:
        """Tell one flow, with its subflows where they were started."""
        items = flow.items
        if until is not None:
            items = items[:next(i for i, item in enumerate(items) if item["id"] == until)]
        within: dict[str, list[Item]] = defaultdict(list)
        for item in items:
            if item.get("within"):
                within[item["within"]].append(item)
        parts: list[str] = []
        reads: list[str] = []

        def read_so_far() -> None:
            if reads:
                parts.append(f"- Read: {_cut(', '.join(dict.fromkeys(reads)), self.command)}")
                reads.clear()

        for item in items:
            if item.get("within"):
                continue
            if item["kind"] == "tool" and item["tool"] in READ_KINDS and (
                    item.get("status") == "completed" and item["id"] not in within):
                reads.append(item["title"])
                continue
            tell: Callable[..., str] | None = getattr(self, f"_{item['kind']}", None)
            if tell and (told := tell(item, flow, within, depth)):
                read_so_far()
                parts.append(told)
        read_so_far()
        return "\n".join(parts)

    def _user(self, item: Item, flow: AgentSession, _: Any, depth: int) -> str:
        if item.get("flows"):  # A subflow's report. What it did stands where it began.
            return ""
        who = "Task" if depth else "The person"
        said = [f"\n{'#' * (depth + 2)} {who}, to {item.get('to') or flow.harness}"]
        if item["text"].strip():
            said.append(_cut(item["text"], self.answer * 2))
        said += [f"{name}: {_cut(value, self.command)}"
                 for name, value in (item.get("inputs") or {}).items()]
        if files := [*item.get("files", []), *(f["name"] for f in item.get("attached", []))]:
            said.append(f"With the files: {', '.join(files)}")
        if item.get("images"):
            said.append(f"With {len(item['images'])} pictures")
        return "\n".join(said)

    def _assistant(self, item: Item, *_: Any) -> str:
        return f"Answer: {_cut(item['text'], self.answer)}" if item["text"].strip() else ""

    def _tool(self, item: Item, flow: AgentSession, within: dict[str, list[Item]],
              depth: int, pad: str = "") -> str:
        done = item.get("status") == "completed" and not item.get("exit_code")
        line = f"{pad}- {_cut(item.get('command') or item['title'], self.command)}"
        paths = dict.fromkeys(p["path"] for p in item.get("paths", []))
        if new := [path for path in paths if path not in line]:
            line += f" ({', '.join(new[:8])})"
        if not done:
            code, said = item.get("exit_code"), leave_out_keys(item.get("text", "").strip())
            line += f" -> failed{f' with exit code {code}' if code else ''}"
            line += f": {said[-self.failure:]}" if said and self.failure else ""
        inner = [self._tool(step, flow, within, depth, f"{pad}  ")
                 for step in within.get(item["id"], []) if step["kind"] == "tool"]
        return "\n".join([line, *inner])

    def _ask(self, item: Item, *_: Any) -> str:
        return "" if item.get("allowed", True) else f"- The person did not allow: {item['title']}"

    def _form(self, item: Item, *_: Any) -> str:
        names = {field["id"]: field["text"] for field in item["fields"]}
        given = "; ".join(f"{names.get(id) or id}: {value}" for id, value in item["answer"] or [])
        return f"- Asked the person: {_cut(item['text'], self.command)} {given or 'No answer'}"

    def _flow(self, item: Item, flow: AgentSession, _: Any, depth: int) -> str:
        head = f"\n{'#' * (depth + 3)} Subflow “{item['title']}”, by {item['harness']}"
        child = self.others.get(item["flow"])
        if child is None:
            return f"{head}\n(It was deleted.)"
        if item.get("group"):
            head += ", one of several agents that got the same message"
        if child.space != flow.space:
            head += f", in its own folder {child.space}"
        return f"{head}{_settings(child)}\n{self.of(child, depth=depth + 1)}\n" \
               f"{'#' * (depth + 3)} End of “{item['title']}”"

    def _run(self, item: Item, *_: Any) -> str:
        said = "\n".join([item["text"], *(r["text"] for r in item.get("results", []))])
        return f"- The workflow {item['name']} ran and ended as {item['status']}. " \
               f"{_cut(said, self.answer)}"

    def _shown(self, item: Item, *_: Any) -> str:
        return f"- Showed the person {item['attached'][0]['name']}: {item['text']}"

    def _workflow(self, item: Item, *_: Any) -> str:
        return f"- Saved the workflow {item['name']} from this conversation. When the person " \
               "wants that one changed, save it again with replace."

    def _notice(self, item: Item, *_: Any) -> str:
        if item.get("snapshot"):
            return f"- The person took changes back. {item['text']}"
        return f"- {item['text']}" if item.get("tone") == "error" else ""

    def _turn_end(self, item: Item, *_: Any) -> str:
        files = [f["path"] for f in item.get("files") or []]
        changed = f" It changed {', '.join(files[:40])}" + (
            f" and {len(files) - 40} more." if len(files) > 40 else ".") if files else ""
        return f"{ENDS.get(item['reason'], item['reason'])}.{changed}"


def _settings(flow: AgentSession) -> str:
    """Name the model and the other things picked for a flow's agent."""
    picked = ", ".join(f"{name} {value}" for name, value in flow.picked.items())
    return f" ({picked})" if picked else ""
