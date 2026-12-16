"""Record the source and exact generated files the landing page should deploy."""

import hashlib
import json
import subprocess
import tomllib
from pathlib import Path


def stamp(site: Path) -> None:
    def git(*args):
        return subprocess.check_output(["git", *args], text=True).strip()

    path = site / "revision.json"
    revision = {
        "commit": git("rev-parse", "HEAD"),
        "dirty": bool(git("status", "--porcelain", "--untracked-files=normal")),
        "version": tomllib.loads(Path("pyproject.toml").read_text())["project"]["version"],
        "files": {
            item.relative_to(site).as_posix(): hashlib.sha256(item.read_bytes()).hexdigest()
            for item in sorted(site.rglob("*"))
            if item.is_file() and item != path
        },
    }
    path.write_text(json.dumps(revision, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    stamp(Path("site"))
