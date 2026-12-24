"""Runs that belong to the server instead of the page that started them."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Coroutine
from pathlib import Path
from typing import Any

from flow_atelier.core.atelier import Atelier
from flow_atelier.core.settings import AtelierSettings
from flow_atelier.modules.engine import FlowStartedCallback, check_unknown_inputs
from flow_atelier.services.api.run_inputs import (
    RunInputs,
    RunScope,
    ServerHitlExecutor,
    ServerPromptSink,
)
from flow_atelier.services.executor.prompt_sink import AskTurnSink

logger = logging.getLogger(__name__)


def project_atelier(base: Atelier, path: str, scope: RunScope | None = None) -> Atelier:
    """Return the facade for another folder's workflows and settings.

    :param base: this server's own facade.
    :param path: the folder, as a full path.
    :param scope: where a person answers the run's questions; ``None`` when nobody can.
    :raises ValueError: when the folder does not exist.
    """
    folder = Path(path)
    if not folder.is_absolute() or not folder.is_dir():
        raise ValueError("Choose an existing absolute folder on the Atelier server.")
    folder = folder.resolve()
    settings = AtelierSettings(
        atelier_dir=folder / ".atelier", global_atelier_dir=base.settings.global_atelier_dir,
        _env_file=folder / ".env",
    )
    if scope is not None:
        # People answer through /mobile/runs/{flow_id}/inputs, in child conduits too.
        runner = Atelier(settings=settings, prompt_sink=ServerPromptSink(scope))
        runner.executors["tool:hitl"] = ServerHitlExecutor(scope)
        return runner
    runner = Atelier(settings=settings, prompt_sink=AskTurnSink())
    # A detached run has no terminal to read from, including in child conduits.
    runner.executors.pop("tool:hitl")
    return runner


class ServerRuns:
    """Every run this server started for a page, a phone or an editor.

    Plain asyncio tasks rather than an anyio task group: a cancelled group
    cancels again at every await, which cuts short the engine's own cleanup
    and leaves a stopped run saved as still running.

    :param atelier: this server's own facade.
    :param inputs: where runs wait for a person's answers.
    """

    def __init__(self, atelier: Atelier, inputs: RunInputs) -> None:
        self.atelier = atelier
        self.inputs = inputs
        self._tasks: set[asyncio.Task[Any]] = set()
        self._flows: dict[str, tuple[asyncio.Task[Any], asyncio.Event | None]] = {}

    def start(self, work: Coroutine[Any, Any, Any]) -> asyncio.Task[Any]:
        """Run ``work`` until it ends or the server stops.

        :param work: drives one run; it must handle its own errors.
        :returns: the task, so the run can be cancelled on its own.
        """
        task = asyncio.create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    def name(
        self, flow_id: str, task: asyncio.Task[Any], stop: asyncio.Event | None = None,
    ) -> None:
        """Remember which run ``task`` drives and how to ask it to stop."""
        self._flows[flow_id] = (task, stop)
        task.add_done_callback(lambda _: self._flows.pop(flow_id, None))

    async def launch(
        self, folder: str, conduit_name: str, inputs: dict[str, str],
        digest: str | None = None, interactive: bool = True, home: str | None = None,
    ) -> str:
        """Start a conduit in a folder and return the run's id.

        :param folder: the project to run in.
        :param conduit_name: one of its conduits, or a global one.
        :param inputs: the conduit's inputs.
        :param digest: what the person reviewed; a conduit that changed since is refused.
        :param interactive: a person can answer the run's questions.
        :param home: the project that has the conduit, when it runs in another one.
        :raises FileNotFoundError: when there is no such conduit.
        :raises ValueError: when the run cannot start.
        """
        scope = RunScope(self.inputs) if interactive else None
        runner = project_atelier(self.atelier, home or folder, scope)
        directory = Path(folder).resolve()
        if not directory.is_dir():
            raise ValueError("Choose an existing absolute folder on the Atelier server.")

        async def run(on_start: FlowStartedCallback, stop: asyncio.Event) -> None:
            conduit = runner.store.read_conduit(conduit_name)
            if digest is not None:
                from flow_atelier.services.api.launch import validate_launch

                validate_launch(runner, conduit, folder, digest)
            check_unknown_inputs(conduit, inputs, subject="mobile launch")
            if scope is None and any(task.tool == "tool:hitl" for task in conduit.tasks):
                raise ValueError("Use the interactive dashboard for human-input steps.")
            await runner.engine.run(
                conduit, inputs, on_flow_started=on_start, show_steps=False,
                working_dir=directory, stop_event=stop,
            )

        return await self._begin(run, scope)

    def home(self, flow_id: str) -> str | None:
        """Return the project that a run's conduit is from; ``None`` for an old record."""
        journal = self.atelier.store.journal(flow_id)
        return str(Path(journal.header()["store"]).parent) if journal else None

    async def resume(self, flow_id: str) -> str:
        """Continue a failed or crashed run here, keeping the steps that are done."""
        scope = RunScope(self.inputs)
        path = self.atelier.store.read_progress(flow_id).run_path or ""
        runner = project_atelier(self.atelier, self.home(flow_id) or path, scope)

        async def run(on_start: FlowStartedCallback, stop: asyncio.Event) -> None:
            # A resume makes no new run, so its first step is the news.
            await runner.resume_flow(
                flow_id, on_task_starting=lambda *_: on_start(flow_id), show_steps=False,
                stop_event=stop,
            )
            on_start(flow_id)

        return await self._begin(run, scope)

    async def _begin(
        self, run: Callable[[FlowStartedCallback, asyncio.Event], Awaitable[object]],
        scope: RunScope | None,
    ) -> str:
        """Take over a run and return its id as soon as it has one."""
        started: asyncio.Future[str] = asyncio.get_running_loop().create_future()
        stop = asyncio.Event()

        async def execute() -> str | None:
            def on_start(flow_id: str) -> None:
                if not started.done():  # Child runs share this callback.
                    if scope is not None:
                        scope.root = flow_id
                    started.set_result(flow_id)

            try:
                await run(on_start, stop)
            except Exception as exc:
                if not started.done():
                    started.set_exception(exc)
                else:
                    logger.exception("Run failed after launch")
                return str(exc)
            finally:
                started.cancel()  # Stopped before it started; otherwise already done.
            return None

        task = self.start(execute())
        flow_id = await started
        self.name(flow_id, task, stop)
        return flow_id

    async def wait(self, flow_id: str) -> str | None:
        """Wait until a run started here has ended and saved everything.

        :returns: the error that ended it, if one did.
        """
        if flow_id not in self._flows:
            return None
        task = self._flows[flow_id][0]
        await asyncio.wait([task])
        return None if task.cancelled() else task.result()

    async def stop_run(self, flow_id: str) -> bool:
        """Stop one run and wait for its cleanup.

        :returns: False when this server is not running ``flow_id``.
        """
        if flow_id not in self._flows:
            return False
        task, stop = self._flows[flow_id]
        stop.set() if stop else task.cancel()
        await asyncio.wait([task])
        return True

    def owns(self, flow_id: str) -> bool:
        """Whether this server is running ``flow_id``, so a page can stop it."""
        return flow_id in self._flows

    async def stop(self) -> None:
        """Cancel every run and wait until each has cleaned up after itself."""
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
