"""The pull request of a folder's branch: how it stands, and the flows that look after one.

A flow that looks after its pull request gets a message when a check fails,
someone reviews it or it no longer merges, so its agent can go on by itself.
What a stranger writes there is told to the person only: it must not give
orders to an agent.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

from flow_atelier.services.workspace import git
from flow_atelier.services.workspace.git import WorkspaceError

if TYPE_CHECKING:
    from flow_atelier.services.workspace.agents import AgentSession
    from flow_atelier.services.workspace.hub import Workspace

logger = logging.getLogger(__name__)

FIELDS = ("number,title,url,state,isDraft,reviewDecision,mergeable,headRefOid,author,"
          "statusCheckRollup,comments,reviews")
LOOK_SECONDS = 60
KEPT_SECONDS = 15
# After this many turns without a word from the person, a flow stops by itself.
WAKES = 10
COMMENT_TEXT = 4000
_TRUSTED = ("OWNER", "MEMBER", "COLLABORATOR")
_REVIEWS = {"APPROVED": "approved", "CHANGES_REQUESTED": "changes", "REVIEW_REQUIRED": "needed"}
_JOB = re.compile(r"/actions/runs/\d+/job/(\d+)")


def _state_of(check: dict[str, Any]) -> str:
    """Return ``passed``, ``failed`` or ``running`` for one check of any kind."""
    if "context" in check:  # An older kind of check, from another service.
        said = check.get("state")
        return ("passed" if said == "SUCCESS" else
                "running" if said in ("PENDING", "EXPECTED") else "failed")
    if check.get("status") != "COMPLETED":
        return "running"
    return "passed" if check.get("conclusion") in ("SUCCESS", "NEUTRAL", "SKIPPED") else "failed"


def described(found: dict[str, Any]) -> dict[str, Any]:
    """Describe a pull request, as ``gh`` returned it, for the page."""
    checks: dict[str, dict[str, Any]] = {}
    # One that ran again takes the place of its first try.
    for check in sorted(found["statusCheckRollup"], key=lambda c: c.get("startedAt") or ""):
        name = check.get("context") or " / ".join(
            part for part in (check.get("workflowName"), check.get("name")) if part)
        checks[name] = {"name": name, "state": _state_of(check),
                        "url": check.get("detailsUrl") or check.get("targetUrl")}
    request = {
        "number": found["number"], "title": found["title"], "url": found["url"],
        "state": found["state"], "draft": found["isDraft"], "head": found["headRefOid"],
        "review": _REVIEWS.get(found["reviewDecision"]),
        "conflicts": found["mergeable"] == "CONFLICTING",
        "checks": sorted(checks.values(), key=lambda c: (c["state"] != "failed", c["name"])),
    }
    return {**request, "fix": to_fix(request)}


def to_fix(request: dict[str, Any]) -> str | None:
    """Ask an agent to make a pull request work, or return ``None`` when nothing is wrong."""
    failed = [check for check in request["checks"] if check["state"] == "failed"]
    wrong = []
    if failed:
        wrong.append(f"These checks failed on commit {request['head'][:7]}:\n" + "\n".join(
            f"- {check['name']}: " + (f"`gh run view --job {job[1]} --log-failed`"
                                      if (job := _JOB.search(check["url"] or "")) else
                                      check["url"] or "no address")
            for check in failed))
    if request["conflicts"]:
        wrong.append("Its branch has conflicts with the branch it goes into. Bring that branch "
                     "in and settle them.")
    if not wrong:
        return None
    return (
        f"Pull request #{request['number']} needs work: {request['url']}\n\n"
        + "\n\n".join(wrong) + "\n\nFind the cause, fix it and check it here. Then commit and "
        "push to this branch. If a failure has nothing to do with these changes, say so and "
        "push nothing."
    )


def wakes(chat: AgentSession) -> int:
    """Count the turns that began by themselves since the person last wrote."""
    count = 0
    for item in reversed(chat.items):
        if item["kind"] == "user":
            if not item.get("flows") and not item.get("by"):
                break
            count += bool(item.get("by") or any(one.get("url") for one in item["flows"]))
    return count


class Requests:
    """The pull requests of the open folders.

    :param hub: the workspace whose flows look after them.
    """

    def __init__(self, hub: Workspace) -> None:
        self.hub = hub
        self._read: dict[str, tuple[float, asyncio.Task[dict[str, Any] | None]]] = {}

    async def _found(self, root: Path) -> dict[str, Any] | None:
        """Ask GitHub, at most once in a while for each folder."""
        at, task = self._read.get(str(root), (0.0, None))
        if task is None or time.monotonic() - at > KEPT_SECONDS:
            task = asyncio.create_task(self._ask(root))
            self._read[str(root)] = (time.monotonic(), task)
        return await asyncio.shield(task)

    @staticmethod
    async def _ask(root: Path) -> dict[str, Any] | None:
        try:
            text = await git.run(root, "pr", "view", "--json", FIELDS, program="gh")
        except WorkspaceError as exc:
            if "no pull requests found" in str(exc):
                return None
            raise
        found: dict[str, Any] = json.loads(text)
        return found

    async def listed(self, root: Path) -> list[dict[str, Any]]:
        """Return the open issues and pull requests, for a person to name one in a message."""
        async def ask(kind: str) -> list[dict[str, Any]]:
            fields = "number,title,updatedAt"
            text = await git.run(root, kind, "list", "--limit", "50", "--json", fields,
                                 program="gh")
            return [{"number": one["number"], "title": one["title"], "kind": kind,
                     "at": one["updatedAt"]} for one in json.loads(text)]

        both = await asyncio.gather(ask("issue"), ask("pr"), return_exceptions=True)
        # A repository can have its issues turned off.
        found = [one for some in both if not isinstance(some, BaseException) for one in some]
        if not found and isinstance(both[1], WorkspaceError):
            raise both[1]
        return sorted(found, key=lambda one: one["at"], reverse=True)

    async def branch(self, root: Path, number: int) -> tuple[str, bool]:
        """Return the branch a pull request comes from, and whether somebody else's copy has it.

        Such a branch gets their name before it, as it may be called like one here.
        """
        text = await git.run(root, "pr", "view", str(number), "--json",
                             "headRefName,isCrossRepository,headRepositoryOwner", program="gh")
        found = json.loads(text)
        owner = (found.get("headRepositoryOwner") or {}).get("login")
        name = str(found["headRefName"])
        theirs = bool(found["isCrossRepository"])
        return f"{owner}/{name}" if theirs and owner else name, theirs

    async def view(self, root: Path) -> dict[str, Any] | None:
        """Describe the pull request of a folder's branch, or return ``None``."""
        found = await self._found(root)
        return described(found) if found else None

    async def merge(self, root: Path, method: str, head: str, wait: bool) -> None:
        """Merge the pull request, unless it changed since the person saw it.

        :param head: the commit the person saw.
        :param wait: let GitHub merge it once its checks pass.
        """
        await git.run(root, "pr", "merge", f"--{method}", "--match-head-commit", head,
                      *(["--auto"] if wait else []), program="gh", timeout=120)
        self._read.pop(str(root), None)

    async def ready(self, root: Path) -> None:
        """Say that a draft is ready for review."""
        await git.run(root, "pr", "ready", program="gh")
        self._read.pop(str(root), None)

    # --- Looking after one --------------------------------------------------------

    async def watch(self, chat: AgentSession, on: bool) -> None:
        """Let a flow look after the pull request of its folder, or stop that."""
        if on:
            if chat.workflow:
                raise WorkspaceError("Choose an agent for this flow first")
            found = await self._found(await self.hub.spaces.repo(chat.space))
            if found is None or found["state"] != "OPEN":
                raise WorkspaceError("This branch has no open pull request")
            chat.minds = {"number": found["number"], "told": [
                one["id"] for one in (*found["comments"], *found["reviews"])]}
            self._tell(chat, found)
        else:
            chat.minds = None
        chat._refresh()

    async def follow(self) -> None:
        """Look at the pull requests that flows look after, for as long as the server runs."""
        while True:
            await asyncio.sleep(LOOK_SECONDS)
            for chat in list(self.hub.agents.values()):
                # While it works it may be fixing just that.
                if chat.minds is None or chat.turn or chat.queue or chat.archived:
                    continue
                try:
                    await self.look(chat)
                except Exception as exc:  # noqa: BLE001 - such as no network; it tries again.
                    logger.info("no news of the pull request of %s: %s", chat.id, exc)

    async def look(self, chat: AgentSession) -> None:
        """Tell a flow what is new in its pull request."""
        found = await self._found(await self.hub.spaces.repo(chat.space))
        if chat.minds is None or chat.turn is not None:
            return
        if found is None or found["number"] != chat.minds["number"]:
            chat.minds = None  # The folder is on another branch now.
            chat._refresh()
        else:
            self._tell(chat, found)

    def _tell(self, chat: AgentSession, found: dict[str, Any]) -> None:
        minds, request = chat.minds, described(found)
        assert minds is not None
        name, head = f"Pull request #{request['number']}", request["head"]
        if request["state"] != "OPEN":
            chat.minds = None
            return self._note(chat, f"{name} was {request['state'].lower()}.")

        def news(key: str) -> bool:
            if key in minds["told"]:
                return False
            minds["told"].append(key)
            return True

        orders: list[tuple[str, str]] = []  # In a few words, and in full for the agent.
        states = [check["state"] for check in request["checks"]]
        failed = [check["name"] for check in request["checks"] if check["state"] == "failed"]
        # All of them at once: a fix for the first alone would run the others in vain.
        broken = "running" not in states and failed and news(f"failed {head} {failed}")
        if (broken or (request["conflicts"] and news(f"conflicts {head}"))) and request["fix"]:
            what = f"{', '.join(failed)} failed" if broken else "it has conflicts"
            orders.append((what, request["fix"]))
        for one in (*found["comments"], *found["reviews"]):
            who = one["author"]["login"]
            mine = one.get("viewerDidAuthor") or who == found["author"]["login"]
            if one.get("state") == "PENDING" or not news(one["id"]) or mine:
                continue
            if one["authorAssociation"] not in _TRUSTED:
                self._note(chat, f"{who} wrote on {name.lower()}. The agent was not told, because "
                                 "this person does not belong to the repository.")
                continue
            orders.append(self._said(who, one, request))
        if orders:
            if wakes(chat) >= WAKES:
                chat.minds = None
                return self._note(chat, f"{name} has news again, after {WAKES} rounds without a "
                                        "word from you. The agent stopped looking after it.")
            chat.tell({"text": "\n\n".join(text for _, text in orders), "flows": [
                {"id": "", "title": f"{name}: {what}", "url": request["url"], "text": text}
                for what, text in orders]})
        elif states and set(states) == {"passed"} and news(f"passed {head}"):
            self._note(chat, f"All checks of {name.lower()} passed.")
        self.hub._dirty.add(chat.id)

    @staticmethod
    def _said(who: str, one: dict[str, Any], request: dict[str, Any]) -> tuple[str, str]:
        number, words = request["number"], (one["body"] or "")[:COMMENT_TEXT]
        about = f"pull request #{number} ({request['url']})"
        if "state" not in one:
            return f"{who} commented", (
                f"{who} commented on {about}:\n\n<comment>\n{words}\n</comment>\n\nDo what it "
                "asks for, or say why not. Push what you change.")
        verdict = {"APPROVED": "approved it", "CHANGES_REQUESTED": "asked for changes"}.get(
            one["state"], "reviewed it")
        return f"{who} {verdict}", (
            f"{who} reviewed {about} and {verdict}." + (
                f"\n\n<comment>\n{words}\n</comment>" if words else "") +
            f"\n\nRead the comments on single lines with `gh api "
            f"repos/{{owner}}/{{repo}}/pulls/{number}/comments`. Do what they ask for, or say "
            "why not. Push what you change.")

    def _note(self, chat: AgentSession, text: str) -> None:
        chat._add("notice", text=text, tone="info")
        chat.updated_at, chat.unseen = time.time(), True
        chat._refresh()
