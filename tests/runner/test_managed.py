"""Verify cancellation against an actual engine and shell in a temporary project."""

import asyncio
import uuid

import pytest

from flow_atelier.schemas.runner import Ack, ManagedAck, ManagedDispatch, ManagedJob
from flow_atelier.services.runner.worker import Worker
from tests.runner.plane import Plane
from tests.runner.test_dispatch import prepared


class ManagedPeer:
    protocol = 2
    origin = Plane.origin

    def __init__(self, fid):
        self.fid = fid
        self.job = None
        self.stop = None
        self.statuses = []
        self.records = []
        self.grant = None

    def post(self, route, message, token):
        if route == "poll2":
            folder, = message.folders
            self.grant = self.grant or folder.grants["run"]
            if not self.job:
                self.job = ManagedJob(id=uuid.uuid4().hex, folder=self.fid, conduit="run",
                                      grant=self.grant)
            return ManagedDispatch(job=self.job if message.claim else None,
                                   after=len(self.records), stop=self.stop)
        if route == "records":
            self.records.extend(message.records)
            return Ack()
        assert route == "result2"
        self.statuses.append(message.status)
        return ManagedAck(stop=message.status == "started" and message.job == self.stop)


async def test_stop_active_process_confirmed_after_cleanup_and_safe_replay(tmp_path):
    local, fid = prepared(tmp_path, Plane(), "user")
    project = tmp_path / "project"
    helper = project / ".atelier/conduits/run/helper"
    helper.write_text("echo launched >> count\nsleep 30\necho finished >> count\n")
    local.approve(fid,"run")
    peer = ManagedPeer(fid)
    worker = Worker(local, peer)
    await worker.tick()
    marker = project / "count"
    async with asyncio.timeout(10):
        while not marker.exists():
            await asyncio.sleep(0.02)
        peer.stop = peer.job.id
        await worker.tick()
        await worker.active
    assert peer.statuses == ["started", "cancelled"]
    # A lost result response redelivers the same ID. It cannot repeat the shell command.
    await worker.tick()
    await worker.active
    assert peer.statuses == ["started", "cancelled", "cancelled"]
    assert marker.read_text().splitlines() == ["launched"]
    assert peer.records[-1].status == "cancelled"
    with local.db() as db:
        assert db.execute("SELECT state FROM jobs").fetchone()[0] == "cancelled"


@pytest.mark.parametrize("change", ["reapproved", "stop_before_start"])
def test_pending_stop_and_reapproval_never_launch(tmp_path, change):
    local, fid = prepared(tmp_path, Plane(), "user")
    peer = ManagedPeer(fid)
    worker = Worker(local, peer)
    job = local.poll(peer).job
    if change == "reapproved":
        local.approve(fid, "run")
    else:
        peer.stop = job.id
    worker.dispatch(job)
    assert peer.statuses[-1] == ("refused" if change == "reapproved" else "cancelled")
    assert not (tmp_path / "project/count").exists()
