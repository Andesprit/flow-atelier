"""Compare one built source distribution with the committed release tree."""

import argparse
import hashlib
import io
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def inventory(archive, prefix=""):
    entries = {}
    for member in archive:
        if member.isdir():
            continue
        name = member.name.removeprefix(prefix)
        if not member.isfile() or not member.name.startswith(prefix) or name in entries:
            raise SystemExit(f"Invalid or duplicate archive entry: {member.name}")
        with archive.extractfile(member) as source:
            entries[name] = (
                hashlib.file_digest(source, "sha256").digest(),
                bool(member.mode & 0o111),
            )
    return entries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sdist", type=Path)
    package = parser.parse_args().sdist
    tracked = subprocess.check_output(["git", "archive", "--format=tar", "HEAD"], cwd=ROOT)
    with tarfile.open(fileobj=io.BytesIO(tracked), mode="r:") as reference:
        expected = inventory(reference)
    with tarfile.open(package, mode="r:gz") as archive:
        actual = inventory(archive, package.name.removesuffix(".tar.gz") + "/")
    if actual.pop("PKG-INFO", None) is None:
        raise SystemExit("Missing distribution metadata (PKG-INFO)")
    differences = sorted(
        k for k in actual.keys() | expected.keys() if actual.get(k) != expected.get(k)
    )
    if differences:
        raise SystemExit(
            f"Source distribution differs from HEAD in {len(differences)} files: "
            + ", ".join(differences[:5])
        )
    print(f"Matched {len(expected)} files including executable flags, plus PKG-INFO.")


if __name__ == "__main__":
    main()
