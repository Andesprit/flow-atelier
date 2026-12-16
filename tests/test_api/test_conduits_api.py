"""/conduits CRUD round-trip tests."""
from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path

import httpx
import pytest
from typer.testing import CliRunner

from flow_atelier.cli import app as cli
from flow_atelier.core.atelier import Atelier
from flow_atelier.core.settings import AtelierSettings
from flow_atelier.services.api.app import FastApiServer


@pytest.fixture
async def client(tmp_path, _isolate_global_atelier_dir):
    """Yield an httpx client wired to a fresh Atelier instance.

    :param tmp_path: pytest temp directory fixture.
    :param _isolate_global_atelier_dir: isolated global atelier dir fixture.
    """
    global_dir: Path = _isolate_global_atelier_dir
    atelier = Atelier(
        settings=AtelierSettings(
            atelier_dir=tmp_path / ".atelier",
            global_atelier_dir=global_dir,
        ),
    )
    app = FastApiServer().create_app(atelier)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as c:
        yield c


def _payload(name: str = "release_notes", description: str = "Generate notes"):
    """Build a baseline conduit payload.

    :param name: conduit name to embed in the payload.
    :param description: conduit description to embed in the payload.
    """
    return {
        "name": name,
        "description": description,
        "tasks": [
            {
                "name": "echo",
                "description": "echo",
                "task": "echo hi",
                "tool": "tool:bash",
                "depends_on": [],
            }
        ],
    }


# ---------------------------------------------------------------- read


async def test_list_conduits_returns_empty_array(client):
    """Verify GET /conduits returns an empty array initially.

    :param client: httpx client fixture.
    """
    resp = await client.get("/conduits")
    assert resp.status_code == 200
    assert resp.json() == []


async def test_get_unknown_conduit_returns_404(client):
    """Verify GET /conduits/<unknown> returns 404 with an error body.

    :param client: httpx client fixture.
    """
    resp = await client.get("/conduits/ghost")
    assert resp.status_code == 404
    assert "detail" in resp.json()


# ---------------------------------------------------------------- broken files

# Each broken conduit maps to its file and the reason the server must give.
_BROKEN_CONDUITS = {
    # The flow sequence never closes, so the YAML itself does not parse.
    "yaml_typo": (
        "name: yaml_typo\ndescription: d\ntasks:\n"
        "  - name: t\n    description: t\n    tool: tool:bash\n    task: [unclosed\n",
        "invalid YAML",
    ),
    # Parses fine, but the schema requires a description.
    "no_description": (
        "name: no_description\ntasks:\n"
        "  - name: t\n    description: t\n    tool: tool:bash\n    task: echo hi\n",
        "description: Field required",
    ),
}


def _write_broken(tmp_path: Path, name: str) -> None:
    """Write one of :data:`_BROKEN_CONDUITS` straight into the project store.

    :param tmp_path: pytest temp directory the client's store lives in.
    :param name: key of the broken conduit to write.
    """
    folder = tmp_path / ".atelier" / "conduits" / name
    folder.mkdir(parents=True)
    (folder / "conduit.yaml").write_text(_BROKEN_CONDUITS[name][0], encoding="utf-8")


@pytest.mark.parametrize("broken", sorted(_BROKEN_CONDUITS))
async def test_list_skips_a_broken_conduit_and_logs_why(client, tmp_path, caplog, broken):
    """Verify one broken conduit.yaml does not take GET /conduits down.

    The dashboard reads a failed list as "can't reach the API", so the good
    conduits must still come back and the server log must name the bad one.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    :param caplog: pytest log capture fixture.
    :param broken: key of the broken conduit to write.
    """
    await client.post("/conduits", json=_payload())
    _write_broken(tmp_path, broken)

    with caplog.at_level(logging.WARNING, logger="flow_atelier.routes.conduits"):
        resp = await client.get("/conduits")

    assert resp.status_code == 200
    assert [item["name"] for item in resp.json()] == ["release_notes"]
    [record] = [r for r in caplog.records if r.name == "flow_atelier.routes.conduits"]
    assert record.levelno == logging.WARNING
    assert broken in record.getMessage()
    assert _BROKEN_CONDUITS[broken][1] in record.getMessage()


@pytest.mark.parametrize("broken", [*sorted(_BROKEN_CONDUITS), "is_dir"])
async def test_list_shows_a_broken_conduit_when_asked(client, tmp_path, monkeypatch, broken):
    """Verify ?broken=true adds each broken conduit with the text `atelier check` gives.

    Only when asked: other clients read the list as conduits they can run.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    :param monkeypatch: pytest monkeypatch fixture.
    :param broken: key of the broken conduit to write.
    """
    await client.post("/conduits", json=_payload())
    if broken == "is_dir":
        (tmp_path / ".atelier" / "conduits" / "is_dir" / "conduit.yaml").mkdir(parents=True)
    else:
        _write_broken(tmp_path, broken)
    monkeypatch.chdir(tmp_path)
    checked = await asyncio.to_thread(CliRunner().invoke, cli, ["check", broken, "--json"])
    [row] = json.loads(checked.stdout)

    plain = (await client.get("/conduits")).json()
    listed = (await client.get("/conduits?broken=true")).json()
    by_name = {item["name"]: item for item in listed}

    assert by_name.pop(broken) == {"name": broken, "error": row["error"]}
    assert list(by_name.values()) == plain
    assert "error" not in plain[0]
    project = (await client.get("/mobile/conduits", params={"project": str(tmp_path)})).json()
    assert [item["name"] for item in project] == ["release_notes"]


@pytest.mark.parametrize("broken", sorted(_BROKEN_CONDUITS))
async def test_get_broken_conduit_returns_422_with_the_reason(client, tmp_path, broken):
    """Verify GET /conduits/<broken> says what is wrong instead of a 500.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    :param broken: key of the broken conduit to write.
    """
    _write_broken(tmp_path, broken)

    resp = await client.get(f"/conduits/{broken}")

    assert resp.status_code == 422
    assert _BROKEN_CONDUITS[broken][1] in resp.json()["detail"]


async def test_an_unreadable_conduit_yaml_never_answers_500(
    client, tmp_path, _isolate_global_atelier_dir
):
    """Verify a conduit.yaml that is a folder is a broken conduit on every route.

    Reading it raises an ``OSError`` (``IsADirectoryError``, or
    ``PermissionError`` on Windows), not the ``ValueError`` of a YAML typo.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    :param _isolate_global_atelier_dir: isolated global atelier dir fixture.
    """
    (tmp_path / ".atelier" / "conduits" / "is_dir" / "conduit.yaml").mkdir(parents=True)
    # A run of it from before the file broke, as the run page would show.
    flow_id = Atelier(
        settings=AtelierSettings(
            atelier_dir=tmp_path / ".atelier",
            global_atelier_dir=_isolate_global_atelier_dir,
        ),
    ).store.create_flow("is_dir", {})
    schedule = {
        "conduit_name": "is_dir",
        "run_path": str(tmp_path),
        "schedule": {"mode": "interval", "name": "often", "every_minutes": 5},
    }

    assert (await client.get("/conduits")).json() == []
    assert (await client.get("/conduits/is_dir")).status_code == 422
    patched = await client.patch("/conduits/is_dir", json={"description": "x"})
    assert patched.status_code == 400
    assert (await client.post("/schedules", json=schedule)).status_code == 400
    view = await client.get(f"/flows/{flow_id}")
    assert view.status_code == 200
    assert view.json()["conduit_name"] == "is_dir"


async def test_get_inline_loop_body_returns_404(client, tmp_path):
    """Verify an inline loop body's internal name is not served as a conduit.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    """
    folder = tmp_path / ".atelier" / "conduits" / "inl"
    folder.mkdir(parents=True)
    (folder / "conduit.yaml").write_text(
        "name: inl\ndescription: d\ntasks:\n"
        "  - name: loop\n    description: t\n    tool: tool:conduit\n    tasks:\n"
        "      - name: s\n        description: s\n        tool: tool:bash\n"
        "        task: echo x\n",
        encoding="utf-8",
    )

    assert (await client.get("/conduits/~inline~inl~loop")).status_code == 404


@pytest.mark.parametrize("name", ["%2E%2E", "%2E", "a%5Cb"])
async def test_a_name_that_is_not_a_conduit_name_returns_404(client, name):
    """Verify ``..``, ``.`` and a backslash name answer 404 instead of a 500.

    :param client: httpx client fixture.
    :param name: URL-encoded path segment to request.
    """
    assert (await client.get(f"/conduits/{name}")).status_code == 404
    assert (await client.delete(f"/conduits/{name}")).status_code == 404


# ---------------------------------------------------------------- create


async def test_create_conduit_returns_201_and_persists(client):
    """Verify POST /conduits returns 201 and the conduit is listed afterwards.

    :param client: httpx client fixture.
    """
    resp = await client.post("/conduits", json=_payload())
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["name"] == "release_notes"

    listed = await client.get("/conduits")
    items = listed.json()
    assert any(item["name"] == "release_notes" for item in items)


async def test_inline_body_loads_and_an_editor_cannot_silently_drop_it(client):
    payload = _payload()
    payload["tasks"] = [{
        "name": "loop", "description": "fix and test", "tool": "tool:conduit",
        "repeat": 2, "until": "output.match(PASS)",
        "tasks": [
            {"name": "fix", "description": "fix", "tool": "tool:bash", "task": "echo FIX"},
            {"name": "test", "description": "test", "tool": "tool:bash",
             "depends_on": ["fix"], "task": "echo PASS"},
        ],
    }]
    created = await client.post("/conduits", json=payload)
    assert created.status_code == 201, created.text
    loaded = await client.get("/conduits/release_notes")
    assert loaded.status_code == 200
    assert [task["name"] for task in loaded.json()["tasks"][0]["tasks"]] == ["fix", "test"]
    flattened = loaded.json()["tasks"]
    flattened[0].pop("tasks")
    refused = await client.patch("/conduits/release_notes", json={"tasks": flattened})
    assert refused.status_code == 400
    assert "preserve its nested tasks" in refused.json()["detail"]
    reread = await client.get("/conduits/release_notes")
    assert len(reread.json()["tasks"][0]["tasks"]) == 2


async def test_designer_style_save_preserves_inline_loop_and_agent_model(client):
    """A full task-list PATCH from the designer must keep the starter's loop intact."""
    payload = _payload(name="ship")
    payload["tasks"] = [{
        "name": "fix_until_green", "description": "fix until tests pass",
        "tool": "tool:conduit", "repeat": 4,
        "until": "output.match(TESTS PASSED)", "on_exhaust": "fail",
        "inputs": {"goal": "{{inputs.goal}}"},
        "tasks": [
            {"name": "fix", "description": "fix", "tool": "harness:claude-code:opus[1m]:high", "task": "Fix it"},
            {"name": "test", "description": "test", "tool": "tool:bash", "depends_on": ["fix"], "task": "echo TESTS PASSED"},
        ],
    }]
    created = await client.post("/conduits", json=payload)
    assert created.status_code == 201, created.text
    before = (await client.get("/conduits/ship")).json()
    editor_payload = {
        key: before[key]
        for key in ("name", "description", "inputs", "timeout", "max_concurrency", "interaction", "tasks")
    }
    saved = await client.patch("/conduits/ship", json=editor_payload)
    assert saved.status_code == 200, saved.text
    after = (await client.get("/conduits/ship")).json()
    assert after == before
    assert after["tasks"][0]["tasks"][0]["tool"] == "harness:claude-code:opus[1m]:high"

    editor_payload["tasks"][0]["until"] = "not a predicate"
    invalid = await client.patch("/conduits/ship", json=editor_payload)
    assert invalid.status_code == 422
    assert "predicate must start" in invalid.text


async def test_create_conduit_collision_returns_409(client):
    """Verify creating a conduit with a duplicate name returns 409.

    :param client: httpx client fixture.
    """
    await client.post("/conduits", json=_payload())
    resp = await client.post("/conduits", json=_payload())
    assert resp.status_code == 409


async def test_create_conduit_invalid_returns_400(client):
    """Verify an invalid conduit payload returns 400 or 422.

    :param client: httpx client fixture.
    """
    bad = {"name": "x", "description": "d"}  # missing tasks
    resp = await client.post("/conduits", json=bad)
    assert resp.status_code in (400, 422)


async def test_create_conduit_traversal_name_rejected(client, tmp_path):
    """Verify a path-traversal conduit name is rejected and writes nothing outside.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    """
    outside = tmp_path / "evil"
    resp = await client.post(
        "/conduits", json=_payload(name=f"../../../../{outside}")
    )
    assert resp.status_code in (400, 422)
    assert not outside.exists()


async def test_update_conduit_traversal_rename_rejected(client, tmp_path):
    """Verify renaming a conduit to a traversal name is rejected.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    """
    await client.post("/conduits", json=_payload())
    outside = tmp_path / "evil"
    resp = await client.patch(
        "/conduits/release_notes",
        json={"name": f"../../../../{outside}"},
    )
    assert resp.status_code in (400, 422)
    assert not outside.exists()


# ---------------------------------------------------------------- update


async def test_update_conduit_partial_returns_200(client):
    """Verify PATCH /conduits/<name> applies partial updates.

    :param client: httpx client fixture.
    """
    await client.post("/conduits", json=_payload(description="old"))
    resp = await client.patch(
        "/conduits/release_notes", json={"description": "new"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["description"] == "new"


async def test_update_unknown_returns_404(client):
    """Verify patching an unknown conduit returns 404.

    :param client: httpx client fixture.
    """
    resp = await client.patch(
        "/conduits/ghost", json={"description": "anything"}
    )
    assert resp.status_code == 404


async def test_update_rename_to_existing_returns_409(client):
    """Verify renaming a conduit onto an existing name returns 409.

    :param client: httpx client fixture.
    """
    await client.post("/conduits", json=_payload(name="conduit_a"))
    await client.post("/conduits", json=_payload(name="conduit_b", description="B"))
    resp = await client.patch("/conduits/conduit_a", json={"name": "conduit_b"})
    assert resp.status_code == 409
    # conduit_b's description is unchanged.
    got = await client.get("/conduits/conduit_b")
    assert got.json()["description"] == "B"


# ---------------------------------------------------------------- delete


async def test_delete_conduit_returns_204(client):
    """Verify DELETE /conduits/<name> returns 204 and removes the conduit.

    :param client: httpx client fixture.
    """
    await client.post("/conduits", json=_payload())
    resp = await client.delete("/conduits/release_notes")
    assert resp.status_code == 204
    listed = await client.get("/conduits")
    assert listed.json() == []


async def test_delete_unknown_returns_404(client):
    """Verify deleting an unknown conduit returns 404.

    :param client: httpx client fixture.
    """
    resp = await client.delete("/conduits/ghost")
    assert resp.status_code == 404


# ---------------------------------------------------------------- open-path


async def test_open_path_invokes_opener(client, monkeypatch, tmp_path):
    """Verify POST /conduits/open-path opens a recorded flow run path.

    :param client: httpx client fixture.
    :param monkeypatch: pytest monkeypatch fixture.
    :param tmp_path: pytest temp directory fixture.
    """
    await client.post("/conduits", json=_payload())
    # Register the path as a known flow run_path so the opener accepts it.
    atelier = client._transport.app.state.atelier
    run_path = tmp_path / "runs"
    run_path.mkdir()
    _fid = atelier.store.create_flow("release_notes", {})
    _progress = atelier.store.read_progress(_fid)
    _progress.run_path = str(run_path)
    atelier.store.write_progress(_fid, _progress)
    calls = []

    class _FakeProc:
        def poll(self):
            """Return ``None`` to indicate the fake process is still running."""
            return None

    def fake_popen(cmd, *a, **kw):
        """Capture the command and return a fake process handle.

        :param cmd: subprocess command argv passed to Popen.
        :param a: positional args forwarded by callers (ignored).
        :param kw: keyword args forwarded by callers (ignored).
        """
        calls.append(cmd)
        return _FakeProc()

    monkeypatch.setattr("subprocess.Popen", fake_popen)
    resp = await client.post(
        "/conduits/open-path",
        json={"conduit_name": "release_notes", "run_path": str(run_path)},
    )
    assert resp.status_code == 200
    assert resp.json() == {"opened": True}
    assert calls


async def test_open_path_refuses_unknown_path(client, monkeypatch):
    """Verify POST /conduits/open-path refuses a path with no recorded flow.

    :param client: httpx client fixture.
    :param monkeypatch: pytest monkeypatch fixture.
    """
    await client.post("/conduits", json=_payload())
    calls = []
    monkeypatch.setattr("subprocess.Popen", lambda *a, **k: calls.append(a))
    resp = await client.post(
        "/conduits/open-path",
        json={"conduit_name": "release_notes", "run_path": "/tmp/not-a-flow"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"opened": False}
    assert not calls


async def test_conduit_reads_carry_a_default_run_path(client, tmp_path):
    """Verify reads expose the server's working directory as `run_path`.

    The UI requires a working directory before it will run anything, and only
    the server knows where it was started; without this the field starts empty
    and every user hand-types an absolute path.

    :param client: httpx client fixture bound to the API.
    :param tmp_path: pytest temp directory fixture.
    """
    await client.post("/conduits", json=_payload())
    expected = str(tmp_path)

    listed = await client.get("/conduits")
    fetched = await client.get("/conduits/release_notes")

    assert listed.json()[0]["run_path"] == expected
    assert fetched.json()["run_path"] == expected


async def test_run_path_is_not_persisted_to_disk(client, tmp_path):
    """Verify `run_path` stays response-only and never lands in conduit.yaml.

    :param client: httpx client fixture bound to the API.
    :param tmp_path: pytest temp directory fixture.
    """
    await client.post("/conduits", json={**_payload(), "run_path": "/somewhere/else"})
    on_disk = (tmp_path / ".atelier/conduits/release_notes/conduit.yaml").read_text()

    assert "run_path" not in on_disk
    assert (await client.get("/conduits/release_notes")).json()["run_path"] == str(tmp_path)


async def test_patch_accepts_the_input_shape_reads_return(client):
    """Verify a conduit read from the API can be PATCHed straight back.

    The UI edits what GET returned, so the object form of `inputs`
    ({description, default}) must be accepted on update — a string-only
    annotation made every save fail with 422 for any conduit declaring inputs.

    :param client: httpx client fixture bound to the API.
    """
    payload = {**_payload(), "inputs": {"repo_url": "The git repo URL"}}
    await client.post("/conduits", json=payload)

    fetched = (await client.get("/conduits/release_notes")).json()
    assert fetched["inputs"]["repo_url"] == {
        "description": "The git repo URL",
        "default": None,
    }

    resp = await client.patch(
        "/conduits/release_notes",
        json={"description": "edited", "inputs": fetched["inputs"]},
    )

    assert resp.status_code == 200
    assert resp.json()["inputs"]["repo_url"]["description"] == "The git repo URL"


async def test_patch_still_accepts_the_string_shorthand(client):
    """Verify the plain-string shorthand for inputs keeps working on update.

    :param client: httpx client fixture bound to the API.
    """
    await client.post("/conduits", json=_payload())

    resp = await client.patch(
        "/conduits/release_notes", json={"inputs": {"branch": "Branch to deploy"}}
    )

    assert resp.status_code == 200
    assert resp.json()["inputs"]["branch"]["description"] == "Branch to deploy"


@pytest.mark.parametrize("tool", [
    "harness:codex",
    "harness:codex:gpt-5.1-codex",
    "harness:claude-code:opus[1m]",
    "harness:opencode:anthropic/claude-sonnet-4-5",
])
async def test_interaction_policy_round_trip_patch_and_remove(client, tool):
    """Keep policies across saves, validate replacements, and allow explicit removal."""
    policy = {
        "questions": "hybrid", "permissions": "human",
        "supervisor": {"tool": tool, "instructions": "Keep the existing API"},
    }
    created = await client.post("/conduits", json={**_payload(), "interaction": policy})
    assert created.status_code == 201, created.text
    got = (await client.get("/conduits/release_notes")).json()
    assert got["interaction"]["supervisor"]["tool"] == tool
    assert got["interaction"]["supervisor"]["instructions"] == "Keep the existing API"
    saved = await client.patch("/conduits/release_notes", json={"description": "Updated"})
    assert saved.json()["interaction"] == got["interaction"]
    policy["supervisor"]["tool"] = "harness:codex:updated-model"
    updated = await client.patch("/conduits/release_notes", json={"interaction": policy})
    assert updated.status_code == 200, updated.text
    fetched = (await client.get("/conduits/release_notes")).json()
    assert fetched["interaction"]["supervisor"]["tool"] == "harness:codex:updated-model"
    invalid = await client.patch("/conduits/release_notes", json={
        "interaction": {"questions": "supervisor"},
    })
    assert invalid.status_code == 422
    removed = await client.patch("/conduits/release_notes", json={"interaction": None})
    assert removed.status_code == 200, removed.text
    assert (await client.get("/conduits/release_notes")).json()["interaction"] is None


# ---------------------------------------------------------------- unknown fields


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"max_concurreny": 5}, "max_concurreny"),
        (
            {"tasks": [{
                "name": "echo", "description": "echo", "task": "echo hi",
                "tool": "tool:bash", "depend_on": [],
            }]},
            "depend_on",
        ),
        (
            {"inputs": {"topic": {"description": "t", "defaut": "x"}}},
            "defaut",
        ),
    ],
)
async def test_create_rejects_an_unknown_field_instead_of_dropping_it(
    client, tmp_path, body, field
):
    """The designer and any agent posting YAML share the loader's vocabulary.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    :param body: the payload override carrying the misspelled field.
    :param field: the field name the response has to point at.
    """
    resp = await client.post("/conduits", json={**_payload(), **body})

    assert resp.status_code == 422
    assert field in resp.text
    assert not (tmp_path / ".atelier/conduits/release_notes").exists()


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"max_concurreny": 5}, "max_concurreny"),
        (
            {"tasks": [{
                "name": "echo", "description": "echo", "task": "echo hi",
                "tool": "tool:bash", "depend_on": [],
            }]},
            "depend_on",
        ),
        (
            {"inputs": {"topic": {"description": "t", "defaut": "x"}}},
            "defaut",
        ),
    ],
)
async def test_update_rejects_an_unknown_field_and_leaves_the_file_alone(
    client, tmp_path, body, field
):
    """A rejected edit must not be a half-applied one.

    :param client: httpx client fixture.
    :param tmp_path: pytest temp directory fixture.
    :param body: the patch carrying the misspelled field.
    :param field: the field name the response has to point at.
    """
    await client.post("/conduits", json=_payload())
    on_disk = tmp_path / ".atelier/conduits/release_notes/conduit.yaml"
    before = on_disk.read_bytes()

    resp = await client.patch("/conduits/release_notes", json=body)

    assert resp.status_code == 422
    assert field in resp.text
    assert on_disk.read_bytes() == before


async def test_a_full_definition_still_round_trips_through_create_and_patch(client):
    """Loops, defaults and a policy survive POST, GET and PATCH unchanged.

    :param client: httpx client fixture.
    """
    payload = {
        **_payload(),
        "inputs": {
            "topic": {"description": "no default"},
            "tone": {"description": "has one", "default": ""},
        },
        "interaction": {"questions": "human", "permissions": "approve_all"},
        "tasks": [{
            "name": "loop",
            "description": "keep going",
            "task": "echo hi",
            "tool": "tool:bash",
            "repeat": 3,
            "while": "output.match(again)",
            "on_exhaust": "fail",
            "inputs": {"forwarded": "{{inputs.topic}}"},
        }],
    }
    assert (await client.post("/conduits", json=payload)).status_code == 201

    fetched = (await client.get("/conduits/release_notes")).json()
    assert fetched["tasks"][0]["while"] == "output.match(again)"
    assert fetched["inputs"]["tone"] == {"description": "has one", "default": ""}
    assert fetched["run_path"]

    # What GET returned goes straight back out, response-only field included.
    assert (await client.post(
        "/conduits", json={**fetched, "name": "copy"}
    )).status_code == 201
    patched = await client.patch(
        "/conduits/release_notes", json={"tasks": fetched["tasks"]}
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["tasks"][0]["while"] == "output.match(again)"


async def test_approval_survives_create_read_list_and_update(client):
    """The designer saves what it read, so no route may drop the field.

    :param client: httpx client fixture.
    """
    gate = {
        "name": "approve", "description": "d", "task": "Ship it?", "tool": "tool:hitl",
        "approval": True, "inputs": {"ok": "Ship it?"}, "depends_on": [],
    }
    body = {"name": "work", "description": "d", "task": "~inline~gated~work",
            "tool": "tool:conduit", "depends_on": [], "tasks": [gate]}
    created = await client.post("/conduits", json={**_payload("gated"), "tasks": [gate, body]})
    assert created.status_code == 201, created.text

    def approvals(conduit):
        """Read the field back from the gate and from its inline twin."""
        return [conduit["tasks"][0]["approval"], conduit["tasks"][1]["tasks"][0]["approval"]]

    assert approvals(created.json()) == [True, True]
    read = (await client.get("/conduits/gated")).json()
    assert approvals(read) == [True, True]
    assert approvals((await client.get("/conduits")).json()[0]) == [True, True]
    patched = await client.patch("/conduits/gated", json={"tasks": read["tasks"]})
    assert patched.status_code == 200, patched.text
    assert approvals((await client.get("/conduits/gated")).json()) == [True, True]

    refused = await client.patch(
        "/conduits/gated", json={"tasks": [{**_payload()["tasks"][0], "approval": True}]}
    )
    assert refused.status_code == 422
    assert "approval requires tool:hitl" in refused.text


async def test_stale_designer_save_cannot_replace_a_new_definition(client):
    initial = (await client.post("/conduits", json=_payload())).json()
    original_scope = initial["recipe_scope"]
    change = {"description": "first edit", "recipe_scope": original_scope}
    saved = await client.patch("/conduits/release_notes", json=change)
    assert saved.status_code == 200 and saved.json()["recipe_scope"] != original_scope
    stale = await client.patch("/conduits/release_notes", json={**change, "description": "lost"})
    assert stale.status_code == 409
    assert (await client.get("/conduits/release_notes")).json()["description"] == "first edit"
