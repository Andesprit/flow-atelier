# PyInstaller supplies SPECPATH, Analysis, PYZ and EXE when it reads the spec.
import argparse
from pathlib import Path

from PyInstaller.utils.hooks import collect_all, collect_data_files, copy_metadata

args = argparse.ArgumentParser()
args.add_argument("--mac-signing-identity")
options = args.parse_args()
root = Path(SPECPATH).parent
data = collect_data_files("flow_atelier") + copy_metadata("flow-atelier")
data.append((str(root / "flow_atelier/product_events.py"), "flow_atelier"))
binaries = []
imports = []
for package in ("uvicorn", "apscheduler", "tzdata", "acp"):
    files, libraries, modules = collect_all(package)
    data.extend(files)
    binaries.extend(libraries)
    imports.extend(modules)

analysis = Analysis(
    [str(root / "scripts/atelier_entry.py")],
    datas=data,
    binaries=binaries,
    hiddenimports=imports,
)


def include_file(name):
    # Analysis adds installation records when it sees importlib.metadata.version().
    # Keep our version and attribution files. Drop build paths and installer caches.
    path = Path(name)
    if path.parts[0].startswith("flow_atelier-") and path.parts[0].endswith(".dist-info"):
        return path.parts[1] in {"METADATA", "WHEEL", "entry_points.txt", "licenses"}
    return True


exe = EXE(
    PYZ(analysis.pure),
    analysis.scripts,
    analysis.binaries,
    [entry for entry in analysis.datas if include_file(entry[0])],
    [],
    name="atelier",
    console=True,
    codesign_identity=options.mac_signing_identity,
)
