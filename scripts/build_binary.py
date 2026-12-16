"""Build the CLI from a synced, locked build environment.

Release identity use is explicit. This command never accesses a notary profile
or uploads a file. Sign embedded Mac libraries while producing the one-file archive.
"""

import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def verify_metadata(binary):
    """Verify the one-file payload before handing it to any publication job."""
    from PyInstaller.archive.readers import CArchiveReader

    reader = CArchiveReader(str(binary))
    metadata = {
        path.replace("\\", "/").split("/", 1)[1]: path
        for path in reader.toc
        if path.startswith("flow_atelier-") and ".dist-info/" in path.replace("\\", "/")
    }
    required = {"METADATA", "WHEEL", "entry_points.txt"}
    if not required.issubset(metadata) or any(
        name not in required and not name.startswith("licenses/") for name in metadata
    ):
        raise SystemExit("Incorrect packaged metadata, check for local installation records")
    notices = [ROOT / name for name in ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md")]
    for notice in [*notices, *(ROOT / "licenses/frontend").glob("*.txt")]:
        member = metadata.get("licenses/" + notice.relative_to(ROOT).as_posix())
        if not member or reader.extract(member) != notice.read_bytes():
            raise SystemExit(f"Missing or changed packaged notice: {notice.name}")
    print("Verified packaged metadata, licenses and notices")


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
        str(ROOT / "scripts/atelier.spec"),
        "--distpath",
        str(output),
        "--workpath",
        str(work),
        "--clean",
        "--noconfirm",
    ]
    if mac:
        command.extend(("--", "--mac-signing-identity", mac))
    subprocess.run(command, cwd=ROOT, check=True)
    verify_metadata(output / ("atelier.exe" if sys.platform == "win32" else "atelier"))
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
