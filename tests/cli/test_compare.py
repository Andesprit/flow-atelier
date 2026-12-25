"""Compare saved real CLI runs of the inline fix loop."""
from __future__ import annotations

import json

from tests.cli.test_agent_binding_workflow import Project


def _project(tmp_path):
    project = Project(tmp_path)
    project.extras["claude-code"] = {"modes": {
        "current": "default",
        "available": [{"id": m, "name": m} for m in ("default", "plan", "bypassPermissions")],
    }}
    project.apply_agents()
    created = project.cli("create", "ship", "--template", "fix-loop")
    assert created.returncode == 0, created.stdout + created.stderr
    (project.work / "check.sh").write_text(
        'n=$(cat .attempts 2>/dev/null || echo 0)\n'
        'n=$((n + 1))\n'
        'echo "$n" > .attempts\n'
        'if [ "$n" -lt 2 ]; then exit 1; fi\n'
    )
    return project


def test_compare_swapped_loop_agents_and_latest_pair(tmp_path):
    project = _project(tmp_path)
    recipe = project.recipe("ship")
    first = project.cli(
        "run", "ship", "--input", "goal=fix tests",
        "--input", "test_command=bash check.sh",
        "--agent", "fix_until_green.fix=codex",
    )
    assert first.returncode == 0, first.stdout + first.stderr
    first_id = project.flow_id(first)
    # Keep the counter to prove the comparator reports observed pass counts;
    # it does not attribute the difference to the agent swap.
    second = project.cli(
        "run", "ship", "--again", first_id,
        "--agent", "fix_until_green.fix=claude-code",
    )
    assert second.returncode == 0, second.stdout + second.stderr
    second_id = project.flow_id(second)
    before = {fid: project.saved_bytes(fid) for fid in (first_id, second_id)}

    pair = project.cli("compare", first_id, second_id, "--json")
    assert pair.returncode == 0, pair.stdout + pair.stderr
    data = json.loads(pair.stdout)
    assert data["conduit"] == "ship"
    assert [run["flow_id"] for run in data["runs"]] == [first_id, second_id]
    assert all(run["status"] == "completed" for run in data["runs"])
    assert all(run["duration_seconds"] >= 0 for run in data["runs"])
    a, b = data["runs"]
    assert a["tasks"]["fix_until_green.fix"]["agent"] == "harness:codex"
    assert b["tasks"]["fix_until_green.fix"]["agent"] == "harness:claude-code"
    assert a["tasks"]["fix_until_green"]["loop"] == {
        "passes": 2, "max_passes": 4, "condition_met": True,
    }
    assert b["tasks"]["fix_until_green"]["loop"] == {
        "passes": 1, "max_passes": 4, "condition_met": True,
    }
    assert data["tasks"] == sorted(data["tasks"], key=lambda row: row["task"])
    assert next(row for row in data["tasks"] if row["task"] == "fix_until_green.fix")["different"]
    assert a["tasks"]["review_correctness"]["agent"] == "harness:claude-code"
    assert a["tasks"]["fix_until_green.test"]["agent"] == "tool:bash"

    text = project.cli("compare", "ship")
    assert text.returncode == 0, text.stdout + text.stderr
    assert first_id in text.stdout and second_id in text.stdout
    assert "2/4 condition met" in text.stdout
    assert "1/4 condition met" in text.stdout
    assert "condition met" in text.stdout
    assert "changed" in text.stdout
    assert project.recipe("ship") == recipe
    assert {fid: project.saved_bytes(fid) for fid in before} == before


def test_compare_errors_and_recipe_version_missing_task(tmp_path):
    project = _project(tmp_path)
    one = project.cli("compare", "ship")
    assert one.returncode != 0
    assert "two runs" in one.stdout
    assert "atelier run ship" in one.stdout
    first = project.cli("run", "ship", "--input", "goal=fix tests",
                        "--input", "test_command=bash check.sh")
    assert first.returncode == 0, first.stdout + first.stderr
    first_id = project.flow_id(first)
    assert project.cli("compare", "ship").returncode != 0
    alias = project.cli("compare", "latest")
    assert alias.returncode == 1
    flat = " ".join(alias.stdout.split())
    assert "compare needs a second flow id" in flat
    assert "atelier compare latest <other-flow-id>" in flat
    assert "two runs of latest" not in flat

    project.install("other", """\
name: other
description: another conduit
tasks:
  - name: task
    description: say hello
    task: echo hello
    tool: tool:bash
    depends_on: []
""")
    other = project.cli("run", "other")
    assert other.returncode == 0, other.stdout + other.stderr
    different = project.cli("compare", first_id, project.flow_id(other))
    assert different.returncode != 0
    assert "different conduits" in different.stdout

    # `atelier create` writes the platform's line endings, and this edit matches "\n".
    recipe = project.recipe("ship").decode().replace("\r\n", "\n")
    project.install("ship", recipe.replace(
        "  - verdict:\n",
        "  - new_step:\n      description: added later\n"
        "      task: echo new\n      tool: tool:bash\n"
        "      depends_on: [fix_until_green]\n  - verdict:\n",
    ))
    second = project.cli("run", "ship", "--again", first_id)
    assert second.returncode == 0, second.stdout + second.stderr
    compared = project.cli("compare", first_id, project.flow_id(second), "--json")
    assert compared.returncode == 0, compared.stdout + compared.stderr
    row = next(row for row in json.loads(compared.stdout)["tasks"]
               if row["task"] == "new_step")
    assert row["first"] is None
    assert row["second"]["status"] == "completed"
    assert row["different"] is True


def test_compare_names_planned_agent_of_a_task_that_never_ran(tmp_path):
    project = _project(tmp_path)
    for command in ("bash check.sh", "false"):
        run = project.cli("run", "ship", "--input", "goal=fix tests",
                          "--input", f"test_command={command}")
        assert run.returncode in (0, 1), run.stdout + run.stderr
    compared = project.cli("compare", "ship", "--json")
    assert compared.returncode == 0, compared.stdout + compared.stderr
    row = next(row for row in json.loads(compared.stdout)["tasks"]
               if row["task"] == "verdict")
    assert row["second"] == {"status": "cancelled", "agent": "harness:claude-code",
                             "planned": True, "loop": None}
    project.env["COLUMNS"] = "200"
    text = project.cli("compare", "ship").stdout
    assert "harness:claude-code (planned)" in text
    assert "agent unrecorded" not in text


def test_compare_points_a_failed_loop_body_at_diagnose(tmp_path):
    project = _project(tmp_path)
    # A loop with `until` counts a failed body as a try and goes on; a plain
    # repeat still stops on it before any condition is checked.
    recipe = project.recipe("ship").decode().replace("\r\n", "\n")
    project.install("ship", recipe.replace(
        "      until: output.match(TESTS PASSED)\n      on_exhaust: fail\n", ""
    ))
    ok = project.cli("run", "ship", "--input", "goal=fix tests",
                     "--input", "test_command=true")
    assert ok.returncode == 0, ok.stdout + ok.stderr
    project.break_agent("codex")
    broken = project.cli("run", "ship", "--input", "goal=fix tests",
                         "--input", "test_command=true",
                         "--agent", "fix_until_green.fix=codex")
    assert broken.returncode == 1
    project.env["COLUMNS"] = "200"
    text = project.cli("compare", "ship").stdout
    assert "condition unknown" in text
    assert f"atelier diagnose {project.flow_id(broken)}" in text
