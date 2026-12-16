"""Resolve a local launch twice, at review and at dispatch.

The scope is a cache key. The launch digest detects a stale local UI, including
project/global shadowing and changed permission defaults. Neither authorizes
a caller. Normal dashboard authentication still applies.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import TYPE_CHECKING

from flow_atelier.schemas.api import LaunchPreview
from flow_atelier.services.scheduler.triggers import default_local_zone

if TYPE_CHECKING:
    from flow_atelier.core.atelier import Atelier
    from flow_atelier.schemas.conduit import Conduit

_CHANGED = "The project, recipe or permissions changed. Reload and review before starting."


def _digest(data: object) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()


def recipe_scope(atelier: Atelier, recipe: Conduit) -> str:
    return _digest([
        atelier.settings.atelier_dir.resolve(),
        atelier.store.conduit_dir(recipe.name).resolve(),
        recipe.model_dump(mode="json"),
    ])


def resolve_folder(atelier: Atelier, directory: str) -> Path:
    if not directory.strip():
        raise ValueError("Choose an existing working directory.")
    folder = (atelier.settings.atelier_dir.resolve().parent / directory).resolve()
    if not folder.is_dir():
        raise ValueError("Working directory does not exist.")
    return folder


def preview(atelier: Atelier, recipe: Conduit, folder: Path) -> LaunchPreview:
    effects: list[str] = []
    definitions: dict[str, str] = {}

    def visit(current: Conduit, parents: tuple[str, ...]) -> None:
        if current.name in parents:
            raise ValueError("A child recipe calls itself. Check the workflow before starting.")
        if current.name in definitions:
            return
        if len(definitions) >= 256 or len(parents) >= 64:
            raise ValueError("Cannot preview this many nested workflows. Review locally.")
        definitions[current.name] = recipe_scope(atelier, current)

        def steps(tasks, prefix: str) -> None:
            for task in tasks:
                path = f"{prefix}.{task.name}"
                if task.tasks:
                    steps(task.tasks, path)
                elif task.tool == "tool:conduit":
                    child = task.task.strip()
                    if child not in atelier.store.list_conduits():
                        raise ValueError(f"Cannot resolve nested workflow at {path}.")
                    visit(atelier.store.read_conduit(child), (*parents, current.name))
                elif task.tool.startswith("harness:"):
                    grant = task.permissions or atelier.settings.agent_permissions or "full"
                    via = "" if task.permissions else " (inherited)"
                    effects.append(f"{path} · {task.tool} · {grant}{via}")
                elif task.tool == "tool:bash":
                    effects.append(
                        f"{path} · Shell · can change files and access the network\n{task.task}"
                    )
                elif task.tool == "tool:hitl":
                    kind = "Approval required" if task.approval else "Question · check conditions"
                    effects.append(f"{path} · {kind}")
                else:
                    effects.append(f"{path} · {task.tool} · runs with local access")

        steps(current.tasks, current.name)

    visit(recipe, ())
    return LaunchPreview(
        run_path=str(folder),
        source=atelier.store.conduit_source(recipe.name),
        recipe_path=str((atelier.store.conduit_dir(recipe.name) / "conduit.yaml").resolve()),
        effects=effects,
        launch_digest=_digest([folder, definitions, effects]),
        timezone=default_local_zone().key,
    )


def validate_launch(atelier: Atelier, recipe: Conduit, directory: str, digest: str) -> Path:
    folder = resolve_folder(atelier, directory)
    if preview(atelier, recipe, folder).launch_digest != digest:
        raise ValueError(_CHANGED)
    return folder


def preview_target(
    atelier: Atelier, name: str, directory: str, scope: str, *, schedule: bool,
) -> LaunchPreview:
    recipe = atelier.store.read_conduit(name)
    if recipe_scope(atelier, recipe) != scope:
        raise ValueError(_CHANGED)
    folder = resolve_folder(atelier, directory)
    if schedule:
        # The scheduler opens the selected folder again when it fires. An
        # ordinary dashboard run keeps the server's recipe store instead.
        from flow_atelier.core.atelier import Atelier

        target = Atelier(base_dir=folder / ".atelier")
        if (
            name not in target.store.list_conduits()
            or target.store.conduit_dir(name).resolve() != atelier.store.conduit_dir(name).resolve()
        ):
            raise ValueError("The scheduled folder resolves a different or missing recipe. "
                             "Open the dashboard in that project to schedule it.")
        return preview(target, target.store.read_conduit(name), folder)
    return preview(atelier, recipe, folder)
