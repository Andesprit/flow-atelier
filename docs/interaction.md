# Conduit interaction policies

Add an `interaction` block to choose who answers harness questions and who
approves tool operations. The designer exposes the same settings in its conduit
panel. The policy applies to all harness tasks in this conduit; it enables their
interactive reply loop even when a task omits `interactive: true`.

```yaml
name: supervised_build
description: Implement a feature using existing project conventions
interaction:
  questions: hybrid
  permissions: approve_all
  supervisor:
    tool: harness:codex
    instructions: |
      Make implementation decisions using the task and existing conventions.
      Ask the human about scope changes and unspecified product preferences.
    max_replies: 8
    timeout: 120
    max_context_chars: 200000
tasks:
  - implement:
      description: Add pagination
      task: Add pagination following the project's existing conventions.
      tool: harness:claude-code
```

| Setting | Choices | Default within `interaction` |
| --- | --- | --- |
| `questions` | `human`, `supervisor`, `hybrid` | `human` |
| `permissions` | `approve_all`, `human`, `supervisor`, `hybrid` | `approve_all` |

- `human`: route every request to terminal input or the WebSocket client.
- `supervisor`: the configured harness always decides. Failure, invalid output,
  or an exhausted budget fails the task; it never falls back to a human.
- `hybrid`: the supervisor answers or explicitly escalates. Supervisor failures
  and budget limits also escalate to the human input channel.
- `approve_all`: automatically select an available allow option for tool
  permissions, preferring `allow_always`. This does not answer questions.

A supervisor is required when either setting uses `supervisor` or `hybrid`.
`supervisor.tool` names any registered `harness:<name>`; readiness checks include
that harness. Invalid policies and unknown fields in the policy are rejected.
There are no task-level policy overrides. Nested conduits use their own policy;
`tool:hitl` gates continue to require human answers.

## Compatibility

Omitting `interaction` (or setting it to `null`) preserves existing behavior:
tasks opt into human conversations with `interactive: true`, other harness tasks
run one turn, and tool permission requests are automatically allowed. An explicit
`interaction: {questions: human}` enables human conversations for every harness
task in the conduit. PATCH accepts `interaction: null` to remove a policy;
omitting the field preserves the saved policy.

## Context and decisions

Each decision runs a separate supervisor session through the existing harness
executor, using its installed CLI and login. It receives the conduit description,
task definition, resolved inputs, every prompt sent to the worker, the complete
ACP session updates exposed by the worker, and previous human/supervisor
answers and escalations. Permission decisions also receive the full current
tool request and exact offered option ids. Private harness information that is
not exposed through ACP cannot be included.

The supervisor returns a validated JSON answer or escalation. For permissions it
must select an offered option id or `cancel`; choosing a rejection option sends
that rejection back to the worker. Invalid human permission input fails the task
without granting the operation. The supervisor is instructed not to use tools;
its own ACP permission requests are denied, it runs in the agent's read-only mode
when the agent offers one, and it cannot recursively supervise itself or request
human input.

Text around the JSON object, such as a start-up warning or a code fence, is
allowed. A reply that holds two different decisions is no decision: the worker
writes the session the supervisor reads, so a decision the supervisor quotes
from it while explaining its own must never be taken as the answer. In
`supervisor` mode that fails the task; in `hybrid` mode the request goes to the
human.

Human and supervisor answers are displayed with their source and persisted as
`interaction` steps. Final task logs include a `session` array with the full
observed conversation, including supervisor usage when reported. The normal task
`usage` field continues to describe the worker; supervisor usage is separate.
Task outputs remain worker output, with only the final worker turn passed to
downstream tasks.

## Limits and permissions

`max_replies` bounds supervisor calls per task execution attempt across questions
and permissions together. `timeout` bounds each supervisor call; the task timeout
also bounds the complete interaction, including human waits. Repeated task
iterations and retries start new sessions and budgets. Worker conversations
retain the existing overall interactive-turn limit.

`max_context_chars` bounds the serialized supervisor prompt. Exceeding it fails
in supervisor mode or escalates in hybrid mode. History is never silently
truncated; automatic context compaction is not implemented. A disconnected or
unavailable human input channel follows the existing input failure/timeout
behavior. Resume restarts an unfinished task, not its suspended ACP session.

For permission modes other than `approve_all`, Atelier does not enable a bypass
mode. If the harness starts in a recognized bypass mode, Atelier switches to an
advertised default/normal/ask/code mode or fails if none exists. Permission
routing governs requests actually exposed by the harness over ACP; it is not an
OS sandbox and cannot intercept operations that the harness executes without
requesting permission.

A task's `permissions` level (`full`, `edits` or `read-only`, see
[Security](configuration/security.md)) is applied before any policy. A request the
level does not allow is rejected without asking a human or the supervisor.
With `edits` or `read-only`, Atelier also picks a read-only harness mode when
one is offered, so the human or the supervisor is still asked about edits.

## Ask from a script

Start with an explicit working directory. With `--json`, each invocation exits
as soon as the agent finishes its answer or asks a follow-up question.

```sh
atelier ask "Help me choose a test strategy" --path . --harness codex --json
```

A finished turn returns `{"flow_id":"…","status":"completed","answer":"…"}`.
A follow-up returns `{"flow_id":"…","status":"needs_input","question":"…","request_id":"…","permissions":"…"}`,
with the permission level the answer turn will use. Both also carry what the
flow recorded for its last turn: `harness`, `duration_seconds`, and `usage` when
the agent reports it.
Read the turn again or answer it in a later process from the same project store.

```sh
atelier ask "$flow_id" --json
atelier ask "$flow_id" --answer "Use the integration suite" --request-id "$request_id" --json
```

For the first question, you can use the flow ID, a unique prefix, or `latest`
with just `--answer TEXT`. Pass the returned request ID for subsequent questions.
Reusing a consumed ID fails, including
when the agent has already asked another question. The answer continues the
original ACP session in its saved directory, with its harness, model, effort,
permission level and turn timeout. The adapter must support ACP session resume
or load for follow-ups. If it cannot restore that session, the command reports
an error on stderr before sending the reply. Starting an answer turn consumes
the pending question. If the session is unavailable or the adapter crashes,
you cannot retry that reply.

`--json` never reads stdin. Without `--json` and without a terminal, each line
piped in answers one question, as before. When the next line is not there,
because stdin is closed, is `/dev/null`, or has ended, the question is saved
instead of failing the turn. Atelier prints its `flow_id:`, its `request_id:` and
the command that answers it, and exits with 0. Every other ending has the exit
code `--json` gives it, and a turn refused for usage fails at once. A pipe that
stays open but sends nothing cannot be told from an answer still being written,
so the turn waits for it. Redirect stdin from `/dev/null`, or use `--json`.

```sh
atelier ask "Help me choose a test strategy" --path . --harness codex < /dev/null
```

To let one agent hand work to another this way, install the
`delegate-via-atelier` skill from
[flow-atelier-skills](https://github.com/Andesprit/flow-atelier-skills).

A pending question has no deadline and holds no runner process. Cancel it with
`atelier ask "$flow_id" --cancel --json`. During an active turn, use
`atelier stop "$flow_id"`. The optional `--timeout SECONDS` on the initial ask
bounds active execution on each invocation. While waiting, `atelier status
"$flow_id" --json` includes the saved question under `pending_ask`, and
`atelier wait` continues to treat the flow as running.
