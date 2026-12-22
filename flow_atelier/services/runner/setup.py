"""Interactive local pairing shared by the CLI and the pinned setup client."""

import asyncio
import getpass
import re
import sys
import tempfile
from pathlib import Path

from flow_atelier.core.settings import AtelierSettings
from flow_atelier.services.runner.client import Client
from flow_atelier.services.runner.local import Local, PolicyError
from flow_atelier.services.runner.project_check import install
from flow_atelier.services.runner.worker import Worker


def read_pairing_code() -> str:
    """Hide interactive input and read one line from an explicitly redirected stream."""
    if sys.stdin is None:
        raise ValueError("Enter a pairing code.")
    # getpass opens the console on Windows even when stdin is a pipe. It
    # can also open /dev/tty instead of the pipe on Unix.
    if sys.stdin.isatty():
        code = getpass.getpass("Pairing code (hidden): ")
    else:
        code = sys.stdin.readline()
    if not code.strip():
        raise ValueError("Enter a pairing code.")
    return code.strip()


def make_sample(project):
    bundle = project / ".atelier/conduits/build-report"
    bundle.mkdir(parents=True)
    (bundle / "conduit.yaml").write_text(
        """name: build-report
description: Write and check a local report
tasks:
  - name: write_report
    description: Write a timestamp to the local report
    tool: tool:bash
    task: 'sh "{{conduit_dir}}/report.sh"'
  - name: verify_report
    description: Check that the report exists
    tool: tool:bash
    task: 'sh "{{conduit_dir}}/verify.sh"'
    depends_on: [write_report]
"""
    )
    (bundle / "report.sh").write_text(
        'date -u "+Built on this computer at %Y-%m-%d %H:%M:%S UTC" >> report.txt\n',
        newline="\n",  # A shell takes the end of a line on Windows for a part of the name.
    )
    (bundle / "verify.sh").write_text("test -s report.txt\n", newline="\n")


def review(lines):
    print(*lines, sep="\n")
    print("The paired account can run this version with your local permissions.")
    if input("Approve after reviewing these files? [y/N] ").lower() not in {"y", "yes"}:
        raise SystemExit("Approval cancelled. Run setup again when ready.")


def add_project(local, sample, check_project=False):
    if sample:
        project = Path(tempfile.mkdtemp(prefix="sample-", dir=local.user_dir))
        make_sample(project)
        label, name = "Sample project", "build-report"
        print("Each run appends a timestamp to", project / "report.txt")
    else:
        path = input("Local project folder [current directory]: ").strip() or "."
        project = Path(path).expanduser().resolve(strict=True)
        if not project.is_dir():
            raise SystemExit("Choose a project directory.")
        if check_project:
            print("Install project-check in .atelier/conduits and write .atelier/project-check.txt")
            print("on each run. Scans source files for merge markers. No project code runs.")
            if input("Install this workflow? [y/N] ").lower() not in {"yes", "y"}:
                raise SystemExit("No files changed.")
            print("Review the files under", install(project))
            name = "project-check"
        else:
            name = input("Conduit name: ").strip()
        if not re.fullmatch("[A-Za-z0-9_-]{1,100}", name):
            raise SystemExit("Use an existing conduit name.")
        label = "My project"
    # Reuse an existing registration for the same project on repeat approval.
    previous = next((r for r in local.folders() if r["path"] == str(project)), None)
    new = previous is None
    if previous:
        label = previous["label"]
    if new and not sample:
        label = input("Project label to show in the dashboard [My project]: ").strip() or label
        if not re.fullmatch("[A-Za-z0-9 _-]{1,80}", label):
            raise SystemExit("Use up to 80 letters, numbers, spaces, _ or - for the label.")
    alias = None
    try:
        local.check(project, name, label)
    except PolicyError as error:
        if "--public-name" not in str(error):
            raise
        print("The privacy filter hides this name. Pick an unrelated public name.")
        alias = input("Public name: ").strip()
        if not alias:
            raise SystemExit("No public name chosen. No approval changed.")
        local.check(project, name, label, alias)
    folder = local.expose(project, label)
    print(f"Project ID: {folder}. The dashboard receives the label and approved names.")
    try:
        local.approve(folder, name, review, alias=alias)
    except (OSError, ValueError, SystemExit, KeyboardInterrupt, EOFError):
        if new:
            local.unexpose(folder)
        raise


def connect(
    origin: str,
    *,
    computer: str | None = None,
    check: str | None = None,
    path: Path = Path("."),
    public_name: str | None = None,
    job: str | None = None,
):
    """Pair and start the runner, or inspect local evidence without any network request."""
    local = Local(AtelierSettings().global_atelier_dir)
    if check:
        print(*local.check(path, check, alias=public_name), sep="\n")
        print("Eligible. No pairing, approval or execution performed.")
        return
    if job:
        if not re.fullmatch("[a-f0-9]{32}", job):
            raise ValueError("Enter the full run ID from Remote.")
        with local.db() as db:
            row = db.execute("SELECT * FROM jobs WHERE job=?", (job,)).fetchone()
        if not row:
            raise ValueError("No mapping here. Check the paired computer before retrying.")
        print("Local state:", row["state"])
        print("Local flow:", row["run"])
        print("History:", local.root / "runs" / job)
        if row["reason"]:
            print("Reason:", row["reason"])
        print("Inspect the local result and side effects before resolving or retrying.")
        return
    if computer and not re.fullmatch("[0-9a-f]{32}", computer):
        raise ValueError("Invalid computer ID")
    client = Client(origin, local.root)
    print("Flow Atelier Remote", client.origin)
    try:
        identity = local.identity()
    except ValueError:
        print("Use only a code you created in your own account on this site.")
        local.pair(client, read_pairing_code(), expected=computer)
        identity = local.identity()
    if identity["origin"] != client.origin:
        raise SystemExit("This computer is already paired with another service.")
    print("Paired computer ID:", identity["id"])
    if computer and identity["id"] != computer:
        raise SystemExit(
            "This runner has a different pairing. No approvals were changed. "
            "If you recognize the ID under Computers, use the restart command there. "
            "To clear a previous pairing, disconnect it, then run this command "
            "without --computer and its ID and choose 3."
        )
    approvals = [r for r in local.folders() if r["name"]]
    for row in approvals:
        print(f"  {row['label']} ({row['id']}) · {row['name']}")
    if approvals:
        print("Check that this computer ID belongs to your account before starting.")
        print("Enter to start the runner with the approvals above.")
    print("1  Try a sample that writes a local report")
    print("2  Add or reapprove your own conduit")
    print("3  Forget this pairing after disconnecting in the dashboard")
    print("4  Install a project check for unresolved merge markers")
    if approvals:
        print("5  Revoke a local approval")
    choice = input("Choose an option: ").strip()
    if choice == "3":
        if (
            input("Delete this local identity, approvals and pending records? Type FORGET: ")
            == "FORGET"
        ):
            local.unpair()
            print("Forgot this pairing.")
        return
    if choice in {"1", "2", "4"}:
        add_project(local, choice == "1", choice == "4")
    elif choice == "5" and approvals:
        for i, row in enumerate(approvals, 1):
            print(f"{i}  {row['label']} ({row['id']}) / {row['name']}")
        selected = input("Number to revoke: ")
        if not selected.isdigit() or not 1 <= int(selected) <= len(approvals):
            raise ValueError("Invalid selection. No changes made.")
        row = approvals[int(selected) - 1]
        if input("Remove this approval? [y/N] ").lower() not in {"yes", "y"}:
            raise SystemExit("Approval unchanged.")
        local.revoke(row["id"], row["name"])
        print("Approval revoked. Syncing the updated list.")
    elif choice or not approvals:
        raise SystemExit("Start setup again and choose an option.")
    for warning in local.advertisement_warnings():
        print("Warning:", warning)
    print("Return to the dashboard to run a conduit. Keep this terminal open.")
    print(
        "Press Ctrl+C to stop. Repeat this command to restart or add a conduit.",
        flush=True,
    )
    try:
        asyncio.run(Worker(local, client).serve())
    except PermissionError:
        raise SystemExit("Runner disconnected. To pair again, rerun setup and choose 3.") from None
