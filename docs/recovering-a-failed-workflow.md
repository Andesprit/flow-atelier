# Recovering a failed workflow

`atelier diagnose <flow_id>` reads a finished or broken run back from what it
saved, and keeps evidence apart from advice:

```bash
atelier diagnose latest            # what failed, what is kept, what to do next
atelier diagnose <flow_id> --json  # the same report as one object, for a script
```

It names the task that actually failed, with a bounded tail of its own output,
and lists a cancelled downstream task apart from it rather than as a second
failure — while never calling that cancellation work that never ran, because a
task can be cancelled mid-flight with its changes already on disk. It shows the work that completed, the agent that produced it —
attributed from the log entry that proves what ran, from the run's saved choice,
or called `unknown`, never guessed from the current recipe — and whether its
result is still saved. Every suggested command carries the run's full id and is
printed for you to run: diagnose starts no agent and writes nothing.

A runner saves a heartbeat every 15 seconds while it owns the run, including
while a tool is silent or waiting for a person. A dead local PID or a heartbeat
at least two minutes old shows as *crashed*. After a machine wakes, its next beat
restores *running*. A saved agent question shows as *needs input* between turns.
Resume requires the writer lock. Older records without heartbeats still use the
local PID check. A stopped run is pointed at `atelier run --again`
instead, and a completed one is told there is nothing to recover. Resume re-reads the conduit file as it stands
now, so the report names any task that file has gained or lost since the run
rather than promising the old shape will run again.

The [walkthrough](#walkthrough) covers the whole path: break a run, read it back, repair it, and finish it without paying
for the completed agent work twice.

## Walkthrough

A run across several agents fails on its third task. Twenty minutes of agent
work is already saved, the terminal that printed the error is gone, and the
question is not "what broke" but "what do I still have, and what will it cost
to finish".

`atelier diagnose <flow>` answers that from what the run saved: the task that
actually failed, the work that is kept and who produced it, and the exact
commands to read or continue it. This is a 4-minute exercise. You will break a
run on purpose, read it back, repair it, and finish it without paying for the
agent work twice.

You should have done [Orchestrating several agents in one
workflow](multi-agent-workflow.md) first.

### Before you start

One agent you are logged into. The guide uses `claude-code`; any name from
`atelier list harnesses` works if you change it in both places below.

Run `bash` first. A failed line then closes that inner shell and leaves your
terminal open. Type `exit` when you finish.

```bash
atelier --version || exit 1
```

The blocks below are Bash — macOS, Linux, WSL or Git Bash. They quote every
path and gate every line, so you can paste them into a script without adding
error handling of your own.

### 1. A workflow with something to lose

```bash
work_dir="$(mktemp -d)/incident work" || exit 1
mkdir -p "$work_dir/.atelier/conduits/triage" || exit 1
cd "$work_dir" || exit 1
echo "working in: $work_dir"
cat > .atelier/conduits/triage/conduit.yaml <<'YAML' || exit 1
name: triage
description: an agent reads the incident, a check runs, an agent concludes
tasks:
  - name: analyse
    description: the expensive part
    tool: harness:claude-code
    task: "In one sentence, name the most likely cause of a retry storm."
  - name: verify
    description: a local check that will fail
    tool: tool:bash
    depends_on: [analyse]
    task: |
      if [ -f approved.txt ]; then
        echo "check passed"
      else
        echo "approved.txt is missing" >&2
        exit 4
      fi
  - name: conclude
    description: needs both
    tool: harness:claude-code
    depends_on: [analyse, verify]
    task: "Combine {{analyse.output}} and {{verify.output}} into one line."
YAML
```

`analyse` costs a real agent turn. `verify` fails until a file exists.
`conclude` needs both, so it never starts.

### 2. Break it

```bash
atelier run triage
echo "exit: $?"
```

The agent answers, the check fails, and the run stops. Copy the first recovery
command, `atelier diagnose <flow-id>`. Both `run` and `wait` print the exact
ID so you can inspect the same run even if another one starts. This exercise
uses `latest` because its workspace contains just one run.

### 3. Ask what you have

```bash
atelier diagnose latest || exit 1
```

Read it top to bottom. It tells you four different things, and keeps them
apart:

- **What failed.** `verify`, exit 4, with the tail of its own output. The
  cancelled `conclude` is listed apart, under *cut off when the run failed* — a
  cancellation is not a second failure, and reporting it as one sends you
  hunting for a bug that isn't there. Nor is it reported as work that never
  happened: a task can be cancelled while it is running, so the report says
  whether its own saved records show it executing, and says *unknown* when they
  cannot settle it rather than promising nothing was touched.
- **What is kept.** `analyse`, the agent that actually produced it, and the
  size of its saved result. A resume replays that result; it does not ask the
  agent again.
- **Where the agent attribution comes from.** `from its log entry` means that
  is what ran. `from this run's saved choice` means the run recorded the
  selection but never got a log for it. `unknown` means nothing saved says —
  the report will not guess from the current recipe, because you may have
  edited it since.
- **What you can do.** Each line is a command with this run's full id already
  in it, ready to paste. Diagnose runs none of them.

Add `--json` for the same report as one object — the shape a coding agent or a
script should read, and what makes `diagnose` useful to something that is not
a person:

```bash
atelier diagnose latest --json | head -30 || exit 1
```

#### Observing a flow from a script

`atelier wait <flow-id> --json` writes one terminal result to stdout, for
example `{"flow_id":"20260101_aaaaaaaa_triage","status":"failed"}`. The exit
code is 0 for completion or 1 for a failed, stopped or crashed flow.

If the command cannot produce a result, stdout is empty. Stderr carries one
JSON object with a stable error code and a human-readable message:

```json
{"error":{"code":"unknown_flow","message":"unknown flow: latest — no flows recorded yet","flow_id":"latest"}}
```

An ambiguous prefix reports `ambiguous_flow_id` and the full list of
`candidates`. Invalid arguments exit 2 and may name the `parameter` and its
`allowed` values or numeric bound. A timeout exits 124 with `wait_timeout`.
Interrupting the wait exits 130 with `interrupted`. Both leave the runner active.

### 4. Repair, then finish

The report named the missing file. Create it, then run the resume line it
printed:

```bash
touch approved.txt || exit 1
atelier run --resume latest || exit 1
```

Watch what starts: `verify` and `conclude`, not `analyse`. The agent turn you
already paid for is replayed from the saved result.

```bash
atelier outputs latest || exit 1
atelier diagnose latest || exit 1
```

The second report now says *completed*, with nothing to recover.

### Loops that finish without meeting their condition

By default, reaching `repeat` without meeting `until` or `while` completes
the task when its last try exited 0. Dependents can then run on its last
output. A last try that still failed fails the task, whatever `on_exhaust`
says. `atelier check` and
`atelier plan` warn about this when the loop has dependents. After the run,
`atelier status <flow>` and `atelier diagnose <flow>` show the unmet condition
and which dependents ran. To stop the workflow in this case, add
`on_exhaust: fail` to the looping task in its `conduit.yaml`; to allow more
attempts, raise its `repeat` count. A completed run needs a new run after
editing the recipe.

In a loop with `until` or `while`, a failed try does not fail the run: the
loop tries again until `repeat` runs out, and the run fails only if the last
try fails too. When an agent fails inside a repeated
child conduit and the parent run fails, diagnose the parent flow. Its failure
summary names the child task, agent, and loop iteration. The
recovery command is `atelier run --resume <parent-flow-id>`; use
`--agent <loop-task>.<child-task>=<harness>` with that command to swap a failing
agent for the unfinished work. The child's raw traceback remains available in
`atelier logs <child-flow-id> --show all`.

### What diagnose will not tell you

- **Which tasks a resume will run.** It reports what completed and what did
  not, separately. Resume re-reads the conduit file as it stands *now*, so if
  you edited or renamed tasks since the run, the shape that runs is the
  current one. The report says so, and names any task the file gained or lost.
- **That a run is safe to resume, when it might still be going.** A saved
  `running` status shows as *crashed* when the local runner PID has exited or
  its last heartbeat is at least two minutes old. A stalled runner can recover
  after waking. Resume requires exclusive ownership of the writer lease. Older
  records without heartbeats rely on the local PID check.
- **What a stopped run would do next.** Resume does not take a stopped or
  completed flow. A stopped run is pointed at `atelier run --again <id>`, which
  starts a fresh run of the same recipe and inputs; a completed run is told
  there is nothing to recover, with no command to run.
- **Anything it had to guess.** A missing outputs file, a task with no log
  entry, a recipe that no longer parses: each is reported as unavailable, with
  the evidence that *does* exist. A task whose only record is the live steps
  it wrote before being killed says exactly that.

Retrying unfinished work costs what it costs: `atelier run --resume` starts
real agents again for the tasks that did not complete, and they can spend
tokens and change your files. The report says that on the line that suggests
it.
