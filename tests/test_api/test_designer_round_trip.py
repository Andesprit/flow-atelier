"""Opening a conduit in the Designer and saving it keeps every field.

Two tests share ``tests/fixtures/designer_round_trip.json``. This one proves it
is what the API serves for a conduit using every task field, and that sending it
back with one edit stores that conduit with only that edit. The frontend's
``designer-round-trip.test.tsx`` proves that is what the Designer sends back.
A new task field fails here until the recipe below and the fixture have it.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml
from starlette.testclient import TestClient

from flow_atelier.core.atelier import Atelier
from flow_atelier.schemas.conduit import TaskDefinition
from flow_atelier.services.api.app import FastApiServer

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "designer_round_trip.json"

# Every task field, each with a value that is not its default.
RECIPE = r"""
name: every_field
description: Uses every task field
timeout: 900
max_concurrency: 2
inputs:
  goal: {description: what to build, default: a "small" fix}
  snake_case: {description: no default}
interaction:
  questions: hybrid
  permissions: hybrid
  supervisor:
    tool: harness:codex
    instructions: Be brief
    max_replies: 4
    timeout: 60
    max_context_chars: 1000
tasks:
  - name: plan
    description: plan it
    tool: harness:claude-code:opus:high
    task: "Plan {{inputs.goal}}"
    session: main
    permissions: read-only
    interactive: true
    deny_cloud_config: true
    timeout: 120
    retries: 2
    retry_backoff: 1.5
  - name: review
    description: review it
    tool: harness:codex
    task: "Review {{plan.output}}"
    depends_on: ["plan.output.match('READY|GO')"]
    different_harness_from: plan
    permissions: edits
  - name: fix
    description: fix until green
    tool: tool:conduit
    depends_on: [plan, "review.output.not_match(APPROVED)"]
    repeat: 4
    until: output.match(TESTS PASSED)
    on_exhaust: fail
    on_failed_try: fail
    stagnation_limit: 3
    inputs:
      snake_case: "{{inputs.snake_case}}"
      options: {maxRetries: 3, keep_this: [1, true, {innerKey: x}]}
    tasks:
      - name: edit
        description: edit the code
        tool: harness:claude-code
        task: "Fix {{inputs.snake_case}}"
        permissions: full
        retries: 1
      - name: wait
        description: wait for the port
        tool: tool:bash
        task: curl "$INPUT_SNAKE_CASE"
        depends_on: [edit]
        repeat: 3
        while: output.match(refused)
        on_failed_try: fail
  - name: ask
    description: ask a person
    tool: tool:hitl
    task: Ship it?
    depends_on: [fix]
    inputs: {approve: yes or no, whyNot: a reason}
  - name: approve
    description: Approve the release
    tool: tool:hitl
    approval: true
    task: Proceed?
    depends_on: [ask]
    inputs: {ok: Confirm}
"""


@pytest.fixture
def stored(tmp_path, _isolate_global_atelier_dir):
    """Store the recipe and yield a client, the facade and its parsed conduit."""
    atelier = Atelier(base_dir=tmp_path / ".atelier")
    folder = atelier.store.base_dir / "conduits" / "every_field"
    folder.mkdir(parents=True)
    (folder / "conduit.yaml").write_text(RECIPE, encoding="utf-8")
    app = FastApiServer().create_app(atelier)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        yield client, atelier, atelier.store.read_conduit("every_field")


def test_the_recipe_uses_every_task_field(stored):
    """A new field must join the round trip: add it here and to the fixture."""
    _, _, conduit = stored
    used: set[str] = set()
    todo = list(conduit.tasks)
    while todo:
        task = todo.pop()
        used |= {
            name for name, field in TaskDefinition.model_fields.items()
            if getattr(task, name) != field.get_default(call_default_factory=True)
        }
        todo += task.tasks or []
    assert used == set(TaskDefinition.model_fields)


def test_the_api_serves_the_fixture(stored):
    client, _, _ = stored
    served = client.get("/conduits/every_field").json()
    served.pop("run_path")
    assert len(served.pop("recipe_scope")) == 64
    assert served == json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_saving_what_the_designer_sends_changes_only_the_edit(stored):
    client, atelier, before = stored
    sent = json.loads(FIXTURE.read_text(encoding="utf-8"))
    [ask] = [t for t in sent["tasks"] if t["name"] == "ask"]
    ask["description"] = "ask the owner"
    assert client.patch("/conduits/every_field", json=sent).status_code == 200

    expected = before.model_dump()
    [ask] = [t for t in expected["tasks"] if t["name"] == "ask"]
    ask["description"] = "ask the owner"
    path = atelier.store.base_dir / "conduits" / "every_field" / "conduit.yaml"
    assert atelier.store.read_conduit("every_field").model_dump() == expected
    # And every key the author wrote is still in the file.
    written = yaml.safe_load(path.read_text(encoding="utf-8"))
    for old, new in zip(yaml.safe_load(RECIPE)["tasks"], written["tasks"], strict=True):
        assert set(old) <= set(new), old["name"]
