"""How a finished agent turn becomes a task result, and how the agent is closed.

A calling agent acts on the exit code, so a turn the agent ended normally but
that holds no answer, or only the agent's own error message, must not be
reported as success.
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any

import pytest
from acp.schema import AgentMessageChunk, TextContentBlock, ToolCallStart

from flow_atelier.schemas.conduit import TaskDefinition
from flow_atelier.services.executor.base import FlowContext
from flow_atelier.services.executor.harness import (
    AGENT_CLOSE_GRACE_SECONDS,
    AcpHarnessExecutor,
    _BufferingClient,
    _close_agent_quickly,
)

FAKE_AGENT = Path(__file__).resolve().parents[2] / "fixtures" / "fake_acp_agent.py"


class _Sink:
    """PromptSink double for a non-interactive run."""

    async def display(self, text: str) -> None:
        """Ignore displayed text.

        :param text: the text shown.
        """

    async def request_input(self, prompt: str) -> str:
        """Fail: a single-turn task never asks.

        :param prompt: the question.
        """
        raise AssertionError("not asked")


async def _run(turn: dict[str, Any]) -> Any:
    """Run one non-interactive agent task whose single turn is ``turn``.

    :param turn: the fake agent's scripted turn.
    :returns: the task's ExecutionResult.
    """
    argv = [sys.executable, str(FAKE_AGENT), "--script", json.dumps({"turns": [turn]})]
    executor = AcpHarnessExecutor(launch_cmd=argv, sink=_Sink())
    task = TaskDefinition(name="h", description="d", task="x", tool="harness:fake")
    context = FlowContext(flow_id="fake", store=None, inputs={}, timeout=30)  # type: ignore[arg-type]
    return await executor.execute(task, "x", context)


@pytest.mark.parametrize(("chunks", "reason"), [
    ([], "agent returned no answer"),
    (["  \n"], "agent returned no answer"),
    (["Error: Not logged in. Please run /login"], "agent reported an error"),
    (["Invalid API key · Please run /login"], "agent reported an error"),
    (["The 'gpt-x' model is not supported when using Codex with a ChatGPT account."],
     "agent reported an error"),
])
async def test_a_turn_with_no_real_answer_fails(chunks: list[str], reason: str) -> None:
    """An empty reply, or one that is only a login or account error, failed."""
    result = await _run({"chunks": chunks})
    assert result.exit_code == 1
    assert result.stderr.startswith(reason)
    assert result.usage_limit is None


async def test_a_usage_limit_said_in_words_gets_the_limit_and_its_reset() -> None:
    """The engine's wait-and-retry needs the limit, not a plain failure."""
    result = await _run({"chunks": ["You've hit your usage limit. Try again in 2 hours."]})
    assert result.exit_code == 1
    assert result.stderr.startswith("agent reported a usage limit")
    assert result.usage_limit is not None
    assert result.usage_limit.resets_at is not None


@pytest.mark.parametrize("text", [
    "Claude Code plans have a 5-hour session limit.",
    "Not logged in? Then run gh auth login. " + "Details. " * 80,
    "The answer is 42.",
])
async def test_a_real_answer_that_mentions_limits_or_logins_succeeds(text: str) -> None:
    """Only a short reply that matches a narrow notice is judged a failure."""
    result = await _run({"chunks": [text]})
    assert result.exit_code == 0, result.stderr


async def test_a_turn_that_did_work_is_not_judged_by_its_words(tmp_path) -> None:
    """A turn with tool calls succeeds even with no closing text."""
    result = await _run({
        "ask_permission": {"summary": "edit NOTES.md", "kind": "edit",
                           "options": [{"id": "allow", "label": "Allow"}]},
        "chunks": [],
    })
    assert result.exit_code == 0, result.stderr


@pytest.mark.skipif(sys.platform == "win32", reason="the quick close is POSIX only")
async def test_an_agent_that_ignores_stdin_closing_is_ended_promptly() -> None:
    """codex-acp takes ~2 s to exit once stdin closes; the close does not wait it out."""
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-c", "import time; time.sleep(30)",
        stdin=asyncio.subprocess.PIPE,
    )
    started = time.monotonic()
    await _close_agent_quickly(proc)
    await asyncio.wait_for(proc.wait(), 5)
    assert time.monotonic() - started < AGENT_CLOSE_GRACE_SECONDS + 1.5
    assert proc.returncode is not None and proc.returncode != 0


def test_the_api_token_never_reaches_an_agent(monkeypatch) -> None:
    """A delegated agent must not be able to drive the local server."""
    monkeypatch.setenv("ATELIER_API_TOKEN", "secret")
    monkeypatch.setenv("SOME_KEY", "kept")
    env = AcpHarnessExecutor(launch_cmd=["x"], sink=_Sink())._spawn_env()
    assert "ATELIER_API_TOKEN" not in env
    assert env["SOME_KEY"] == "kept"


@pytest.mark.skipif(sys.platform == "win32", reason="process groups are POSIX only")
async def test_a_timed_out_agent_takes_what_it_started_with_it(tmp_path) -> None:
    """A tool or server the agent started does not outlive a timeout."""
    import os
    import signal as signal_module

    pidfile = tmp_path / "child.pid"
    script = json.dumps({"turns": [{"chunks": ["late"], "delay_before": 60}]})
    # The shell starts a background child, then becomes the agent.
    launch = [
        "sh", "-c",
        f'sleep 300 & echo $! > "{pidfile}"; exec "$0" "$@"',
        sys.executable, str(FAKE_AGENT), "--script", script,
    ]
    executor = AcpHarnessExecutor(launch_cmd=launch, sink=_Sink())
    task = TaskDefinition(name="h", description="d", task="x", tool="harness:fake")
    context = FlowContext(flow_id="fake", store=None, inputs={}, timeout=3)  # type: ignore[arg-type]
    result = await executor.execute(task, "x", context)
    assert result.exit_code == 124
    child = int(pidfile.read_text())
    for _ in range(50):
        try:
            os.kill(child, 0)
        except ProcessLookupError:
            break
        await asyncio.sleep(0.1)
    else:
        os.kill(child, signal_module.SIGKILL)
        raise AssertionError("the agent's background child outlived the timeout")


class _LiveSink(_Sink):
    """Keeps what an interactive person would have seen."""

    def __init__(self) -> None:
        """Start with nothing shown."""
        self.shown = ""

    async def display(self, text: str) -> None:
        """Record displayed text.

        :param text: the text shown.
        """
        self.shown += text


def _say(text: str, message_id: str | None = None) -> AgentMessageChunk:
    """Build one streamed piece of the agent's message.

    :param text: the piece.
    :param message_id: the message it belongs to, when the agent says.
    """
    return AgentMessageChunk(
        session_update="agent_message_chunk", message_id=message_id,
        content=TextContentBlock(type="text", text=text),
    )


_TOOL = ToolCallStart(session_update="tool_call", tool_call_id="t", title="ls")


@pytest.mark.parametrize(("updates", "expected"), [
    # Said before and after a tool call: two paragraphs.
    ([_say("Checking."), _TOOL, _say("It "), _say("passed.")], "Checking.\n\nIt passed."),
    ([_say("One.", "a"), _say("Two.", "b")], "One.\n\nTwo."),
    # A tool that starts inside a message does not split it.
    ([_say("one sen", "a"), _TOOL, _say("tence", "a")], "one sentence"),
    ([_say("Checking.\n"), _TOOL, _say("Passed.")], "Checking.\nPassed."),
    ([_TOOL, _say("Passed.")], "Passed."),
])
async def test_separate_messages_do_not_run_together(updates: list[Any], expected: str) -> None:
    """Two messages read as two, in the saved answer and on screen."""
    sink = _LiveSink()
    client = _BufferingClient(sink, stream_messages=True)
    for update in updates:
        await client.session_update("s", update)
    await client.flush_pending()
    assert "".join(client.buffer) == expected
    assert sink.shown == expected


@pytest.mark.parametrize(("chunks", "shown"), [
    (["Done. [ATEL", "IER_", "DONE]"], "Done. "),
    (["See [", "1] and [ATELIER", " docs]"], "See [1] and [ATELIER docs]"),
    (["ends with ["], "ends with ["),
])
async def test_the_done_marker_never_shows_in_pieces(chunks: list[str], shown: str) -> None:
    """A marker streamed in pieces stays hidden; text that only looks like it does not."""
    sink = _LiveSink()
    client = _BufferingClient(sink, stream_messages=True)
    for chunk in chunks:
        await client.session_update("s", _say(chunk))
    await client.flush_pending()
    assert sink.shown == shown


async def test_an_old_adapter_error_is_one_sentence_with_the_fix() -> None:
    """Codex's JSON error body becomes its message and the command that helps."""
    body = json.dumps({"type": "error", "status": 400, "error": {
        "type": "invalid_request_error",
        "message": "The 'gpt-x' model is not supported when using Codex with a ChatGPT account.",
    }})
    result = await _run({"chunks": [body]})
    assert result.exit_code == 1
    assert "{" not in result.stderr
    assert "The 'gpt-x' model is not supported" in result.stderr
    assert "atelier harness sync" in result.stderr


@pytest.mark.parametrize(("chunks", "blocks"), [
    # A path is never cut in two, however the agent streams it.
    (["See `core/", "atelier.py:6", "02`.\nNext", " line."], ["See `core/atelier.py:602`.\n", "Next line."]),
    # The blank line between paragraphs survives a chunk that ends in one newline.
    (["One.\n", "\n", "Two."], ["One.\n\n", "Two."]),
    (["word " * 150, "word " * 60], ["word " * 210]),
    (["x" * 1200, "y"], ["x" * 1200, "y"]),
])
async def test_live_text_is_shown_in_whole_lines(chunks: list[str], blocks: list[str]) -> None:
    """A run prints each block on its own line, so blocks end where lines do."""
    shown: list[str] = []

    class Blocks(_Sink):
        """Records each printed block."""

        async def display_message(self, text: str) -> None:
            """Record one block.

            :param text: the block.
            """
            shown.append(text)

    client = _BufferingClient(Blocks(), stream_steps=True)
    for chunk in chunks:
        await client.session_update("s", _say(chunk))
    await client.flush_pending()
    assert shown == blocks
