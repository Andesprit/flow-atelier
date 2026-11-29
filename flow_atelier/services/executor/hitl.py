"""tool:hitl executor — prompts the user for named inputs on stdin."""
from __future__ import annotations

import asyncio
import sys
from typing import Any

import yaml

from flow_atelier.schemas.conduit import TaskDefinition
from flow_atelier.schemas.log import ExecutionResult
from flow_atelier.services.executor.base import ExecutorBase, FlowContext

# HITL tasks bypass the engine's concurrency semaphore (a human may be away),
# so nothing else serializes two ready HITL tasks. There is exactly one stdin;
# this process-wide lock keeps at most one prompt session owning the terminal.
_STDIN_LOCK = asyncio.Lock()


class ApprovalRejected(RuntimeError):
    """A person did not approve a ``tool:hitl`` task with ``approval: true``.

    Raised for the gate itself and for each run it ends, so a caller can tell
    a "no" from a crash.
    """


def gate_questions(task: TaskDefinition) -> dict[str, Any]:
    """Return what a gate asks, saying so when only a yes continues.

    :param task: the ``tool:hitl`` task.
    :returns: input name to description, as every client shows it.
    """
    if not task.approval:
        return task.inputs
    return {
        name: f"{description} [y or yes approves, anything else rejects]"
        for name, description in task.inputs.items()
    }


def gate_answers(task: TaskDefinition, answers: dict[str, Any]) -> dict[str, Any]:
    """Return the answers a gate saves, the one place that decides an approval.

    A value gate takes any answer. An approval takes ``y`` or ``yes`` and saves
    ``yes``, so a condition on its output never depends on the spelling. A
    rejected answer is not saved: a resume asks again and cannot read it back.

    :param task: the ``tool:hitl`` task.
    :param answers: what the person answered, by input name.
    :returns: the answers to save.
    :raises ApprovalRejected: the approval was not given.
    """
    if not task.approval:
        return answers
    name = next(iter(task.inputs))
    answer = str(answers.get(name) or "").strip()
    if answer.lower() not in ("y", "yes"):
        said = f"answered {answer!r}" if answer else "no answer"
        raise ApprovalRejected(f"approval rejected: {said}")
    return {name: "yes"}


class HitlExecutor(ExecutorBase):
    """Presents the task's preamble then asks for each named input.

    The task's ``inputs`` map (``{name: description}``) drives the prompts.
    Each response is:
      1. Written to ``input.yaml`` as a top-level key (overwrite on collision)
      2. Added to ``context.inputs`` so downstream ``{{inputs.x}}`` works
    The executor's ``output`` is a YAML serialization of the collected map.
    """

    async def execute(
        self,
        task: TaskDefinition,
        resolved_command: str,
        context: FlowContext,
    ) -> ExecutionResult:
        """Prompt the user for each named input and persist answers.

        :param task: task whose ``inputs`` map drives the prompts
        :param resolved_command: preamble text shown before prompting
        :param context: runtime :class:`FlowContext`; inputs are written to
            ``input.yaml`` and appended to ``context.inputs``
        :returns: :class:`ExecutionResult` with a YAML dump of the collected map
        :raises ApprovalRejected: the task is an approval and the answer is no yes
        """
        collected: dict[str, str] = {}
        preamble_lines: list[str] = []

        if resolved_command.strip():
            preamble_lines.append(resolved_command.strip())
        preamble_lines.append(f"[hitl] Task '{task.name}' needs the following inputs:")
        preamble_text = "\n".join(preamble_lines) + "\n"

        from flow_atelier.cli.rendering.multiline_input import (
            SUBMIT_HINT,
            multiline_input,
        )

        async with _STDIN_LOCK:
            print(preamble_text, file=sys.stdout, flush=True)
            for name, description in gate_questions(task).items():
                prompt = f"  {name} ({description}): "
                try:
                    if sys.stdin is None:  # started with stdin closed
                        raise EOFError
                    response = await multiline_input(prompt, hint=SUBMIT_HINT)
                except EOFError:
                    gate_answers(task, {})
                    # Input stream ran dry (e.g. a scripted run that didn't
                    # supply enough answers). Mirror the harness's friendly
                    # report instead of dying with a bare EOFError traceback.
                    return ExecutionResult(
                        exit_code=1,
                        stdout=preamble_text,
                        stderr="interactive input unavailable: EOFError",
                        output="",
                    )
                # Piped stdin doesn't echo keystrokes nor add a newline; print
                # the consumed value so scripted transcripts read like a real
                # terminal session instead of two prompts smashed together.
                if not sys.stdin.isatty():
                    print(response, file=sys.stdout, flush=True)
                response = gate_answers(task, {name: response})[name]
                collected[name] = response
                context.store.append_input(context.flow_id, name, response)
                context.inputs[name] = response

        output = yaml.safe_dump(collected, sort_keys=False).strip()
        return ExecutionResult(
            exit_code=0,
            stdout=preamble_text + output,
            stderr="",
            output=output,
        )
