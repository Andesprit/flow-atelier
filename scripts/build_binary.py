"""Build the CLI from a synced, locked build environment.

Release identity use is explicit. This command never accesses a notary profile
or uploads a file. Sign embedded Mac libraries while producing the one-file archive.
"""

import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--work", type=Path, default=ROOT / "build")
    parser.add_argument("--mac-signing-identity", help="Explicit Developer ID Application identity")
    options = parser.parse_args()
    mac = options.mac_signing_identity
    if mac is not None and (
        sys.platform != "darwin" or not mac.startswith("Developer ID Application: ")
    ):
        parser.error("provide the full Developer ID Application identity on macOS only")
    work = options.work.resolve()
    output = options.output.resolve()
    command = [
        sys.executable,
        "-m",
        "PyInstaller",
        str(ROOT / "scripts/atelier_entry.py"),
        "--distpath",
        str(output),
        "--workpath",
        str(work),
        "--specpath",
        str(work),
        "--onefile",
        "--name",
        "atelier",
        "--clean",
        "--noconfirm",
        "--copy-metadata",
        "flow-atelier",
        "--collect-data",
        "flow_atelier",
        "--add-data",
        f"{ROOT / 'flow_atelier/product_events.py'}:flow_atelier",
    ]
    for package in ("uvicorn", "apscheduler", "tzdata", "agent_client_protocol"):
        command.extend(("--collect-all", package))
    if mac:
        command.extend(("--codesign-identity", mac))
    subprocess.run(command, cwd=ROOT, check=True)
    if sys.platform == "darwin":
        binary = str(output / "atelier")
        subprocess.run(["codesign", "--verify", "--deep", "--strict", binary], check=True)
        details = subprocess.run(
            ["codesign", "--display", "--verbose=4", binary],
            check=True,
            capture_output=True,
            text=True,
        ).stderr
        if mac:
            if not all(
                token in details for token in (f"Authority={mac}\n", "Timestamp=", "runtime")
            ):
                raise SystemExit("Developer ID, timestamp or hardened runtime verification failed")
        elif "Signature=adhoc" not in details:
            raise SystemExit("Expected an ad hoc test build")
        print("Mac signing verified" if mac else "Mac ad hoc test signature verified")


if __name__ == "__main__":
    main()
