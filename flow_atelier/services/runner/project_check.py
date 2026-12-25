"""The same self-contained bundle is available to the CLI and guided setup."""

from pathlib import Path

RECIPE = """name: project-check
description: Find unresolved merge markers in project sources without running project code
tasks:
  - name: check_sources
    description: Scan text files and save a local report in .atelier/project-check.txt
    tool: tool:bash
    task: 'python3 -I -S "{{conduit_dir}}/check.py"'
    timeout: 120
"""

# Standalone, so users can inspect and approve every byte of the program.
CHECK = r'''"""Report conflict markers in regular source files. No network or project imports."""
import os
import stat
import tempfile
from pathlib import Path

skip = {".git", ".hg", ".svn", ".atelier", ".venv", "venv", "node_modules",
        "dist", "target", "build", "__pycache__", ".cache"}
extensions = set((".py .js .mjs .cjs .jsx .ts .tsx .html .css .scss .md .rst .txt "
                  ".go .rs .sql .swift .rb .sh .java .cpp .c .h .cs .json .yml .yaml "
                  ".toml .vue .svelte .php .kt .dart .xml .graphql .ex .exs").split())
report = Path(".atelier")
if report.is_symlink() or not report.is_dir():
    raise SystemExit("Expected a local .atelier directory")
count = skipped = 0
issues = []


def walk_error(error):
    issues.append("Could not read a directory")


for root, dirs, files in os.walk(".", onerror=walk_error):
    dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in skip
                     and not (Path(root) / d).is_symlink())
    for name in sorted(files):
        path = Path(root) / name
        if path.suffix.lower() not in extensions:
            continue
        try:
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size > 2_000_000:
                skipped += 1
                continue
            with path.open("rb") as stream:
                data = stream.read(2_000_001)
            if b"\0" in data or len(data) > 2_000_000:
                skipped += 1
                continue
            count += 1
            for number, line in enumerate(data.splitlines(), 1):
                if line.startswith((b"<<<<<<< ", b">>>>>>> ")):
                    issues.append(f"{ascii(str(path))} line {number} has a merge marker")
                    break
        except OSError:
            issues.append(f"Could not read {ascii(str(path))}")

if not count:
    issues.append("No supported source or text files to check")
summary = f"Checked {count} files, skipped {skipped}, found {len(issues)} problems"
with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=report, delete=False) as stream:
    stream.write("\n".join([summary, *issues]) + "\n")
os.replace(stream.name, report / "project-check.txt")
print(summary)
raise SystemExit(1 if issues else 0)
'''


def install(project: Path) -> Path:
    """Create an inspectable bundle. Never replace or extend an existing recipe."""
    folder = project.resolve(strict=True)
    if not folder.is_dir():
        raise ValueError("Choose a project directory")
    for part in (".atelier", "conduits"):
        folder = folder / part
        if folder.is_symlink():
            raise ValueError("Cannot install through a symlink")
        folder.mkdir(exist_ok=True)
    bundle = folder / "project-check"
    files = {"conduit.yaml": RECIPE, "check.py": CHECK}
    if bundle.is_symlink():
        raise ValueError("Choose a project without a linked project-check recipe")
    if bundle.exists():
        if bundle.is_dir() and {p.name for p in bundle.iterdir()} == files.keys() and all(
            not (bundle / file).is_symlink()
            and (bundle / file).is_file()
            and (bundle / file).read_text(encoding="utf-8") == body
            for file, body in files.items()
        ):
            return bundle
        raise ValueError("Existing project-check bundle left unchanged")
    bundle.mkdir()
    for file, body in files.items():
        with (bundle / file).open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(body)
    return bundle
