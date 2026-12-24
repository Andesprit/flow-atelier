![flow-atelier](https://raw.githubusercontent.com/Andesprit/flow-atelier/main/atelier.jpg)

# Flow Atelier

Run a shell command, hand a job to a coding agent, or save a repeatable workflow
in YAML. Each run keeps its inputs, task results and logs on your machine.

[Documentation](https://flow-atelier.andesprit.com/docs/)

## Start with the public release (0.14.1)

On macOS (Apple Silicon) or Linux (x86_64), install Atelier and add it to the
current shell. Windows and Python installs are in the
[install guide](https://flow-atelier.andesprit.com/docs/getting-started/install/).

```bash
curl -fsSL https://raw.githubusercontent.com/Andesprit/flow-atelier/main/install.sh | bash
export PATH="$HOME/.atelier/bin:$PATH"
```

Run this in an empty folder with Bash available:

```bash
atelier --version
atelier init
atelier run hello --input name=world
atelier outputs latest
```

Look for `hello world` and a run ID. This example stays local and needs no agent
login. On **0.14.1**, a prompt that asks an agent to read only can still run
with full permissions. Inspect the YAML before using an AI starter. Opening
`atelier serve` can start schedules. For [Remote](https://flow-atelier-remote.andesprit.com/),
use guided setup on macOS or Linux. Its separate helper runs a pinned runner
with Git and uv. The public 0.14.1 release has no `runner` command.

## Preview 0.15.0

The rest of this guide describes the candidate built from this branch. Check
`atelier --version` before using the demo, runner or `--no-scheduler` flag.

```bash
atelier demo --open
```

A test fails, a loop fixes the code until it passes, and two reviews run at once.
The loop, the test and the parallel reviews are real. The agents are simulated
shell scripts, so the demo needs no AI account. It works in `~/.atelier/demo`.

![The demo's run page with its steps and the result](https://raw.githubusercontent.com/Andesprit/flow-atelier/main/docs/img/run.jpg)

## Use the preview in your project

```bash
atelier init
atelier run hello --input name=world
```

Look for `hello world` and the final `flow_id:` line. This step uses Bash and
needs no AI account. A **conduit** is the saved recipe. A **flow** is one run.

With Claude Code or Codex installed, the preview writes `explain` at initialization. The agent reads
the project, without changing it, and writes a brief for a newcomer. Agent steps
need Node.js. Check that the agent can start, then watch the run in your browser.

```bash
atelier check explain --probe && atelier run explain --open
```

`pair` is the other starter: one agent proposes a change and another reviews it.
Upgrading from 0.14? Read the [upgrade notes](https://flow-atelier.andesprit.com/docs/upgrading/).

## Ask one agent

For a single assignment, start with one agent. In a Git project with Codex
and its code-review skill installed, ask for a result you can check.

```bash
atelier ask "Use your code-review skill on the last commit. Give one regression with file, line and a way to reproduce it, or say no finding." --path . --harness codex --permissions read-only
```

On the 0.15.0 preview, open the workspace: agents, terminals, files, git changes
and workflow runs in one page, on your computer or your phone. This command
leaves the scheduler off.

```bash
atelier serve --no-scheduler
```

See [the workspace guide](https://flow-atelier.andesprit.com/docs/guides/workspace/).

## Choose the smallest workflow

Give one agent its skills, a goal and an acceptance check. A task owns one
checkable result. Split for clean context, parallel work, an independent test
or review, or a different permission level or agent.

| What you need | Where to start |
| --- | --- |
| One answer now, or the same check every week | [Ask one read-only agent or save a one-step conduit](https://flow-atelier.andesprit.com/docs/first-workflow/) |
| A code change with a reproducible test | [Plan and build in one task, run a shell test, then review the diff](https://flow-atelier.andesprit.com/docs/loop-agents-graph/) |
| A decision backed by evidence | [Have a second reader check each claim against its source](https://flow-atelier.andesprit.com/docs/multi-agent-workflow/) |
| Independent reviews of one commit | [Run a read-only panel and combine its findings](https://flow-atelier.andesprit.com/docs/multi-agent-workflow/#review-one-commit-in-parallel) |
| Two competing implementations | [Run the same fixture in each writer’s checkout](https://flow-atelier.andesprit.com/docs/parallel-agents-in-separate-checkouts/) |

![Dashboard](https://raw.githubusercontent.com/Andesprit/flow-atelier/main/docs/img/dashboard.jpg)

Agents run with full permissions by default. The read-only examples request a
restricted mode explicitly. See [security and agent permissions](https://flow-atelier.andesprit.com/docs/configuration/security/)
and the [command reference](https://flow-atelier.andesprit.com/docs/reference/cli/).

See the [roadmap](https://flow-atelier.andesprit.com/docs/roadmap/)
for the current state of the project.

## Contributing and license

To contribute, see [Contributing](https://flow-atelier.andesprit.com/docs/contributing/) and
[Development](https://flow-atelier.andesprit.com/docs/contributing/development/). To report a security problem in private,
see [SECURITY.md](https://github.com/Andesprit/flow-atelier/blob/main/SECURITY.md). Licensed under [Apache 2.0](https://github.com/Andesprit/flow-atelier/blob/main/LICENSE).
