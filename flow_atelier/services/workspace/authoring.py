"""Workflows that an agent writes from its conversation with the person.

An agent knows little of the format, so it reads a short guide first. What it writes has to pass
the same check as ``atelier check`` before it stays.
"""
from __future__ import annotations

import asyncio
import os
import re
from collections.abc import Callable
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Any
from uuid import uuid4

import yaml

from flow_atelier.core.atelier import Atelier
from flow_atelier.modules.keys import LEFT_OUT, find_keys, inputs_with_keys
from flow_atelier.schemas.conduit import Conduit
from flow_atelier.services.api.server_runs import project_atelier
from flow_atelier.services.workspace import git
from flow_atelier.services.workspace.agents import AgentSession
from flow_atelier.services.workspace.git import WorkspaceError
from flow_atelier.services.workspace.record import record

if TYPE_CHECKING:
    from flow_atelier.services.workspace.hub import Workspace

DEFINITION_TEXT = 200_000

EXAMPLE = """\
name: add-endpoint
description: Add an API endpoint with tests, and have another agent review it
inputs:
  goal: What the endpoint should do
  test_command: {description: The command that runs the tests, default: npm test}
tasks:
  - build:
      description: Write the endpoint and its tests
      tool: harness:claude-code
      session: builder
      task: |
        Add an endpoint to the API in src/routes. Goal: {{inputs.goal}}
        Follow the pattern of src/routes/users.ts. Add tests beside it.
  - green:
      description: Repair until the tests pass
      tool: tool:conduit
      depends_on: [build]
      repeat: 4
      until: output.match(TESTS PASS)
      on_exhaust: fail
      inputs:
        test_command: "{{inputs.test_command}}"
        last: "{{loop.previous}}"
      tasks:
        - repair:
            description: Fix what the last test run showed
            tool: harness:claude-code
            session: builder
            task: |
              Fix what this test run shows. If nothing follows, change nothing.
              {{inputs.last}}
        - test:
            description: Run the tests
            tool: tool:bash
            depends_on: [repair]
            task: eval "$INPUT_TEST_COMMAND" && echo "TESTS PASS"
  - review:
      description: Another agent reads the change
      tool: harness:codex
      permissions: read-only
      depends_on: [green]
      task: |
        Review the uncommitted changes. They should do this: {{inputs.goal}}
        List what must change before a merge, or say that nothing must.
  - approve:
      description: The person decides
      tool: tool:hitl
      approval: true
      depends_on: [review]
      inputs:
        commit: Commit this change?
      task: "{{review.output}}"
  - commit:
      description: Commit the change
      tool: tool:bash
      depends_on: [approve]
      task: git add -A && git commit -m "$INPUT_GOAL"
"""

GUIDE = f"""\
A workflow (also called a conduit) is a YAML file that Atelier runs: steps with an order, done by \
agents, shell commands and people. The person starts it from a box where they write the main \
input, and sees every step.

How to make a good one from a conversation
- Keep the steps that worked, in their final form. Leave out the detours.
- Make an input of what differs the next time: the feature, the file, the ticket. Everything else \
stays as it is, with the paths, commands and rules you learned.
- The person chooses the project to run it in at each start, and every step begins in its folder. \
So the project is no input. Write paths from that folder on, and never the full path of this one.
- An agent step knows nothing of this conversation. Its text needs the goal, the files, the rules \
and what to report.
- Let a command do what a command can do: tests, builds, formatting, Git. Use an agent where \
judgement is needed.
- Let a command step print what an agent has to read, such as `tail -n +1 notes/*`, and put its \
output in the agent's text.
- Let the outcome of a command decide whether the work is done, not the words of an agent.
- Put an approval before a step that is hard to undo: a push, a deployment, a deletion.
- Three to seven steps are usual. Do not add steps that nobody asked for.

Rules of the format
- name: letters, digits, - and _. Task names: letters, digits and _ only.
- inputs: `name: description` is needed at every start; `name: {{description: ..., default: ...}}` \
is not. An input called goal, prompt or task is the main one. Values are text.
- tasks is a list with one key each, the task's name. Each has description, tool and task.
- tool: `tool:bash` runs task as a command. `harness:<agent>` gives task to an agent; use the ids \
of list_agents. `harness:<agent>:<model>` picks a model. `tool:hitl` asks the person: task is what \
they read, inputs are the questions, `approval: true` with one input stops the run unless they \
say yes. `tool:conduit` runs another workflow named in task, or the steps under its own tasks.
- depends_on: the steps that go first. Steps that do not depend on each other run side by side, in \
the same folder, so two of them must not change the same files. \
`'review.output.match(VERDICT: OK)'` goes on only when that step's output matches, and otherwise \
this step and all after it are skipped; not_match is the opposite.
- In the text for an agent or a person: `{{{{inputs.goal}}}}`, `{{{{build.output}}}}` (also list \
build in depends_on), `{{{{loop.previous}}}}` in a loop.
- In a command never write `{{{{...}}}}`. Read `"$INPUT_GOAL"`, `"$OUTPUT_BUILD"` and \
`"$LOOP_PREVIOUS"`, with the quotes. Only `{{{{conduit_dir}}}}` is fine: the folder of the \
workflow's own file, for a script or a text saved beside it, as in \
`python3 "{{{{conduit_dir}}}}/render.py"`.
- Loops: repeat (the most tries) with until or while, such as `output.match(TESTS PASS)`. \
`on_exhaust: fail` stops the run when the tries are used up. A try that fails is followed by the \
next one. Steps inside a loop see only the inputs that the loop passes on.
- For agents: `session: <name>` goes on in the same conversation as the other steps with that \
name and agent. Leave `permissions` out for a step that changes files or runs commands; its agent \
then works without questions. `read-only` and `edits` refuse commands, even `ls`, and many agents \
write files with one. `read-only` is right for a step that judges what stands in its text.
- Also: timeout in seconds (3600 if left out), `retries` for a step that may fail by chance.

Example

```yaml
{EXAMPLE}```

Workflows of a project are in .atelier/conduits/<name>/conduit.yaml. """
SAVE = """\
Save a new or a changed one with save_workflow, which checks it and says what is wrong."""
# For an agent that cannot use Atelier's tools.
WRITE = """\
Write the file yourself, and files it needs beside it. Then run `atelier check <name>` and repair \
what it says."""

MAKE = """\
The person pressed a button to turn this whole conversation into a workflow, so that the work can \
be done again the way it was done here, also by a smaller model. Below is what Atelier recorded: \
every message, what each agent did, and the work of the subflows. It has more than you remember, \
because other agents did a part of it.

- Find the steps that led to what the person was happy with. A later correction counts over what \
came before it: write it into the step as a rule. Leave out what failed, what was taken back, and \
questions that changed nothing.
- Keep who did what. The work of another agent or of a subflow becomes a step for that agent, \
with its model when the record names one. Subflows that worked side by side become steps that do \
not depend on each other. A workflow that ran becomes a step with tool:conduit.
- Where a command did the work, use that command. Where an agent did, write down all that was \
learned here: the files, the rules, the form of the result, and how to check it.
- What the person says will differ is an input, and so is what plainly differs each time. Give an \
input the value from here as its default when that is a good one again, so that the workflow can \
run without filling in much.
- A script or a longer text that the work needs, and that the project does not keep, goes beside \
the workflow, and the steps read it from {{conduit_dir}}.
- Never write a key, a password or a token in it, because workflows are shared. The record has \
"{LEFT_OUT}" where one was used. Read it from an environment variable there, and say which one has \
to be set.
- Only write the workflow. Do not do the work again, change the project or run the workflow.

Then tell the person in a few sentences which steps it has, what it asks for, which agents work \
without questions, and what you left out of this conversation."""


class Authoring:
    """What the agents of a workspace can do to write workflows.

    :param hub: the workspace.
    """

    def __init__(self, hub: Workspace) -> None:
        self.hub = hub

    async def workflow_guide(self, caller: AgentSession) -> str:
        """Return what an agent has to know to write a workflow."""
        return GUIDE + SAVE

    def turn_into(self, flow: AgentSession, message: str) -> str:
        """Return all that a flow's agent needs to make a workflow of the whole flow.

        :param message: the message that asks for it, where the record ends.
        """
        return (f"{MAKE.replace('{LEFT_OUT}', LEFT_OUT)}\n\n<record>\nIn the folder {flow.space}\n"
                f"{record(flow, self.hub.agents, message)}\n</record>\n\n"
                f"<guide>\n{GUIDE}{SAVE if flow.equipped else WRITE}\n</guide>")

    async def save_workflow(self, caller: AgentSession, definition: str,
                            files: dict[str, str] | None = None, replace: bool = False) -> str:
        """Check a workflow that an agent wrote, keep it in the project and show it.

        :param files: what its steps read from its own folder, as text by name.
        """
        if caller.level == "plan" and not caller.makes:
            raise WorkspaceError("You may only plan now. Put the workflow in your answer.")
        name = _name(definition)
        space = await self._home(caller)
        texts = {"conduit.yaml": definition, **_beside(files or {})}
        done = await asyncio.to_thread(self._save, space, name, texts, replace)
        conduit, warnings = done
        if space != Path(caller.space):  # For this flow to use it too.
            for file, text in texts.items():
                await asyncio.to_thread(
                    _write, _file(Path(caller.space), name, file), text.encode())
        caller._add("workflow", name=name, space=str(space), text=conduit.description,
                    steps=len(conduit.tasks))
        needed = [n for n, spec in conduit.inputs.items() if spec.default is None]
        told = [f"Saved as {name}, and it passes the check. The person sees it with a button to "
                "run it. Do not run it unless they ask."]
        if needed:
            told.append(f"It asks for: {', '.join(needed)}.")
        if any(root in text for text in texts.values() for root in {str(space), caller.space}):
            warnings = [*warnings, f"it names the folder {space}, so in another project it would "
                        "still work on this one. Every step begins in the project's folder"]
        if warnings:
            told.append("The check warns of this. Repair what matters and save it again with "
                        "replace:\n" + "\n".join(f"- {w}" for w in warnings))
        return "\n".join(told)

    async def _home(self, caller: AgentSession) -> Path:
        """Return the folder that keeps a flow's workflows.

        In a worktree, that is the main folder when Git does not take workflows along: they
        would be lost with the worktree.
        """
        space = Path(caller.space)
        if (space / ".git").is_file() and await git.ignores_workflows(space):
            main = str(Path((await git.worktrees(space))[0]["path"]).resolve())
            if main in await self.hub.spaces.known():  # Not when only the worktree is open.
                return Path(main)
        return space

    def _save(self, space: Path, name: str, texts: dict[str, str],
              replace: bool) -> tuple[Conduit, list[str]]:
        # The command line's own check. It registers a command, so it is not needed earlier.
        from flow_atelier.cli.commands.check import _check_one

        # One of its own can ask the person, which the one that only lists workflows cannot.
        atelier = Atelier(settings=project_atelier(
            self.hub.workflows.runs.atelier, str(space)).settings)
        paths = {_file(space, name, file): text for file, text in texts.items()}
        before = {path: path.read_bytes() if path.exists() else None for path in paths}
        if before[_file(space, name)] is not None and not replace:
            raise WorkspaceError(f"There is a workflow called {name} already. Choose another "
                                 "name, or give replace when the person wants that one changed.")
        try:
            for path, text in paths.items():
                _write(path, text.encode())
            checked = _check_one(atelier, name, "project", recursive=True)
            if checked["error"]:
                raise WorkspaceError(f"It was not saved, because it cannot run:\n"
                                     f"{checked['error']}")
            conduit = atelier.store.read_conduit(name)
            _refuse_keys(conduit, texts)
            return conduit, checked.get("warnings", [])
        except BaseException:
            for path, was in before.items():
                if was is not None:
                    _write(path, was)
                    continue
                path.unlink(missing_ok=True)
                folder = path.parent
                while folder.name != "conduits" and folder.is_dir() and not any(folder.iterdir()):
                    folder.rmdir()
                    folder = folder.parent
            raise


def _name(definition: str) -> str:
    if len(definition) > DEFINITION_TEXT:
        raise WorkspaceError("The definition is too long for a workflow")
    try:
        data = yaml.safe_load(definition)
    except yaml.YAMLError as exc:
        raise WorkspaceError(f"It was not saved, because it is not valid YAML: {exc}") from exc
    name = data.get("name") if isinstance(data, dict) else None
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", name):
        raise WorkspaceError("Give the whole file, with a name of letters, digits, - and _. "
                             "workflow_guide shows the format.")
    return name


def _refuse_keys(conduit: Conduit, texts: dict[str, str]) -> None:
    where = [f"{file}, line {line}" for file, text in texts.items() for line in find_keys(text)]
    where += [f"the default of {name}" for name in inputs_with_keys(conduit)]
    if where:
        raise WorkspaceError(
            f"It was not saved, because a key or a password seems to be in it: {'; '.join(where)}. "
            "Workflows are shared. Read it from an environment variable, and tell the person "
            "which one to set.")


def _beside(files: dict[str, str]) -> dict[str, str]:
    for name, text in files.items():
        parts = PurePosixPath(name).parts
        if not parts or name.lower() == "conduit.yaml" or not all(
                re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]*", part) for part in parts):
            raise WorkspaceError(f"{name!r} cannot be the name of a file beside a workflow. Use "
                                 "a name such as render.py or prompts/review.md.")
        if not isinstance(text, str) or len(text) > DEFINITION_TEXT:
            raise WorkspaceError(f"{name} has to be text, and not longer than "
                                 f"{DEFINITION_TEXT} characters")
    return files


def _file(space: Path, name: str, file: str = "conduit.yaml") -> Path:
    path = space / ".atelier/conduits" / name / file
    if not path.resolve().is_relative_to(space.resolve()):  # A link, which a repository can bring.
        raise WorkspaceError(f"{path.parent} leads out of this project, so it was not saved")
    return path


def _write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    new = path.with_name(f".{uuid4().hex}")
    try:
        new.write_bytes(data)
        os.replace(new, path)
    finally:
        new.unlink(missing_ok=True)


def tools(tool: Callable[..., dict[str, Any]]) -> list[dict[str, Any]]:
    """Return what an agent reads about these tools."""
    return [
        tool(
            "workflow_guide",
            "Read how to write an Atelier workflow: what makes a good one, the format, and an "
            "example. Read it before you write or change a workflow.",
            reads=True,
        ),
        tool(
            "save_workflow",
            "Save a workflow that the person asked for in this project, such as the steps of this "
            "conversation to run again with other inputs. It is checked first. The person gets a "
            "button to run it.",
            needs=("definition",), destroys=True,
            definition={"type": "string", "description": "The whole conduit.yaml, as text."},
            files={"type": "object", "additionalProperties": {"type": "string"}, "description":
                   "Scripts and texts to keep beside it, as text by name, such as render.py. The "
                   "steps find them in {{conduit_dir}}. Files of the project stay where they are."},
            replace={"type": "boolean", "description":
                     "Put it in the place of the workflow with the same name."},
        ),
    ]
