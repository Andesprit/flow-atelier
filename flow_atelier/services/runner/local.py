"""Local runner identity, folder policy and verified executable copies."""

import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import tempfile
import time
import uuid
from collections.abc import Callable
from contextlib import closing, contextmanager
from pathlib import Path

from pydantic import TypeAdapter

from flow_atelier.modules.engine import accepted_input_keys, check_unknown_inputs
from flow_atelier.schemas.conduit import (
    MAX_NESTED_CONDUIT_DEPTH,
    TaskDefinition,
    ToolType,
    inline_child_conduit,
)
from flow_atelier.schemas.runner import Folder, Label, ManagedFolder, ManagedPoll, Name, Pair, Poll
from flow_atelier.services.runner.privacy import outbound, private_values, public_name
from flow_atelier.services.store.events import file_lock
from flow_atelier.services.store.filesystem import FilesystemStore


class PolicyError(ValueError):
    """A local refusal reason containing no recipe or job payload."""


def _check_shell_entry(command: str, bundle: Path) -> None:
    """A general shell program cannot be inspected for all files it may execute."""
    command = command.strip()
    if not shutil.which("bash"):
        raise PolicyError("tool:bash requires bash on PATH")
    if re.fullmatch(r"""(?:true|false|pwd|echo|printf)(?:[ \t]+[A-Za-z0-9_ ./:'"=,+%@-]+)?""",
                    command):
        return
    entry = re.fullmatch(
        r"""(?:(?:bash|sh|python|python3(?: -I -S)?|node)[ \t]+)?(['"]?)"""
        r"""\{\{conduit_dir\}\}/([A-Za-z0-9_./-]+)\1(?:[ \t]+[A-Za-z0-9_.=-]+)*""",
        command,
    )
    if entry:
        relative = Path(entry[2])
        if (not relative.is_absolute() and ".." not in relative.parts
                and (bundle / relative).is_file()):
            interpreter = command.split(maxsplit=1)[0]
            if interpreter in {"bash", "sh", "python", "python3", "node"}:
                if not shutil.which(interpreter):
                    raise PolicyError(f"the bundled helper requires {interpreter} on PATH")
            elif os.name != "nt" and not os.access(bundle / relative, os.X_OK):
                raise PolicyError("bundled helper needs execute permission or an interpreter")
            return
    raise PolicyError("use a bundled helper under {{conduit_dir}} for this shell task")


class Local:
    def __init__(self, user_dir: Path):
        self.user_dir = user_dir.resolve()
        self.root = self.user_dir / "runner"
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.root.is_symlink():
            raise ValueError("runner state must be a local directory")
        if os.name == "posix":
            self.root.chmod(0o700)
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS identity (
                    slot INTEGER PRIMARY KEY CHECK(slot=1), origin TEXT, id TEXT, token TEXT);
                CREATE TABLE IF NOT EXISTS folders (
                    id TEXT PRIMARY KEY, label TEXT, path TEXT, dev TEXT, ino TEXT);
                CREATE TABLE IF NOT EXISTS approvals (
                    folder TEXT, name TEXT, digest TEXT, PRIMARY KEY(folder,name));
                CREATE TABLE IF NOT EXISTS heartbeat (
                    slot INTEGER PRIMARY KEY CHECK(slot=1), last_ack REAL, refused INTEGER);
                CREATE TABLE IF NOT EXISTS jobs (
                    job TEXT PRIMARY KEY, folder TEXT, conduit TEXT, run TEXT, state TEXT,
                    reason TEXT);
                CREATE TABLE IF NOT EXISTS records (
                    sequence INTEGER PRIMARY KEY, body TEXT NOT NULL, created REAL);
                CREATE TABLE IF NOT EXISTS runner_state (
                    slot INTEGER PRIMARY KEY CHECK(slot=1), sequence INTEGER, last_error TEXT);
            """)
            db.execute("BEGIN IMMEDIATE")
            if "withheld" not in {r["name"] for r in db.execute("PRAGMA table_info(runner_state)")}:
                db.execute("ALTER TABLE runner_state ADD COLUMN withheld INTEGER DEFAULT 0")
            if "alias" not in {r["name"] for r in db.execute("PRAGMA table_info(approvals)")}:
                db.execute("ALTER TABLE approvals ADD COLUMN alias TEXT")
            if "grant_id" not in {r["name"] for r in db.execute("PRAGMA table_info(approvals)")}:
                db.execute("ALTER TABLE approvals ADD COLUMN grant_id TEXT")
                db.execute("UPDATE approvals SET grant_id=lower(hex(randomblob(16)))")
            if "reason" not in {r["name"] for r in db.execute("PRAGMA table_info(jobs)")}:
                db.execute("ALTER TABLE jobs ADD COLUMN reason TEXT")
            if "created" not in {r["name"] for r in db.execute("PRAGMA table_info(records)")}:
                db.execute("ALTER TABLE records ADD COLUMN created REAL")
                db.execute("UPDATE records SET created=?", (time.time(),))
            db.execute("INSERT OR IGNORE INTO runner_state(slot,sequence) "
                       "SELECT 1,COALESCE(MAX(sequence),0) FROM records")

        with file_lock(self.root / "execution.lock", wait=False) as idle:
            if idle:
                self._merge_registrations()

    def _merge_registrations(self) -> None:
        """Reconcile old duplicate IDs. Never choose between conflicting permissions."""
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            groups = {}
            for row in db.execute("SELECT * FROM folders ORDER BY rowid"):
                groups.setdefault((row["path"], row["dev"], row["ino"]), []).append(row["id"])
            for ids in groups.values():
                if len(ids) == 1:
                    continue
                grants = {}
                advertised = {}
                for fid in ids:
                    for row in db.execute("SELECT * FROM approvals WHERE folder=?", (fid,)):
                        name = row["name"]
                        grants.setdefault(name, set()).add((row["digest"], row["alias"]))
                        advertised.setdefault(row["alias"] or name, set()).add(name)
                    db.execute("DELETE FROM approvals WHERE folder=?", (fid,))
                db.executemany("DELETE FROM folders WHERE id=?", [(fid,) for fid in ids[1:]])
                for name, options in grants.items():
                    digest, alias = next(iter(options))
                    if len(options) == 1 and len(advertised[alias or name]) == 1:
                        db.execute(
                            "INSERT INTO approvals(folder,name,digest,alias,grant_id) "
                            "VALUES (?,?,?,?,?)",
                            (ids[0], name, digest, alias, uuid.uuid4().hex),
                        )
                    else:
                        db.execute("UPDATE runner_state SET last_error="
                                   "'Conflicting registrations removed. Review approvals again.'")

    @contextmanager
    def db(self):
        with closing(sqlite3.connect(self.root / "runner.sqlite3")) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    def pair(self, client, token: str, *, expected: str | None = None) -> None:
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM identity").fetchone():
                raise ValueError("runner already paired")
            identity = client.post("pair", Pair(), token)
            if expected and identity.id != expected:
                raise PolicyError("different pairing. Recreate the code from your own dashboard")
            db.execute("INSERT INTO identity VALUES (1,?,?,?)",
                       (client.origin, identity.id, identity.token.get_secret_value()))

    def identity(self):
        with self.db() as db:
            row = db.execute("SELECT * FROM identity").fetchone()
        if row is None:
            raise ValueError("pair this runner first")
        return row

    def expose(self, folder: Path, label: str) -> str:
        TypeAdapter(Label).validate_python(label)
        path = folder.resolve(strict=True)
        info = path.stat()
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError("expected a directory")
        fid = uuid.uuid4().hex
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            existing = db.execute(
                "SELECT id, path, dev, ino FROM folders WHERE path=? OR (dev=? AND ino=?) "
                "ORDER BY rowid LIMIT 1", (str(path), str(info.st_dev), str(info.st_ino)),
            ).fetchone()
            if existing:
                if self.folder_path(existing["id"]) != path:
                    raise PolicyError("registration changed. Check runner folders before removal")
                return existing["id"]
            db.execute("INSERT INTO folders VALUES (?,?,?,?,?)",
                       (fid, label, str(path), str(info.st_dev), str(info.st_ino)))
        return fid

    def folders(self) -> list[sqlite3.Row]:
        with self.db() as db:
            return db.execute("""SELECT folders.*,name,digest,alias,grant_id FROM folders
                LEFT JOIN approvals ON folders.id=approvals.folder ORDER BY id,name""").fetchall()

    def revoke(self, fid: str, name: str | None) -> None:
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM folders WHERE id=?", (fid,)).fetchone():
                raise PolicyError("unknown runner folder")
            db.execute("DELETE FROM approvals WHERE folder=? AND (? IS NULL OR name=?)",
                       (fid, name, name))

    def unexpose(self, fid: str) -> None:
        with file_lock(self.root / "execution.lock", wait=False) as idle, self.db() as db:
            if not idle:
                raise ValueError("wait for the active job to finish before removing a folder")
            if not db.execute("DELETE FROM folders WHERE id=?", (fid,)).rowcount:
                raise PolicyError("unknown runner folder")
            db.execute("DELETE FROM approvals WHERE folder=?", (fid,))

    def unpair(self) -> None:
        with (file_lock(self.root / "poll.lock", wait=False) as stopped,
              file_lock(self.root / "execution.lock", wait=False) as idle, self.db() as db):
            if not stopped or not idle:
                raise ValueError("stop the runner before unpairing")
            for table in ("identity", "folders", "approvals", "heartbeat", "records", "jobs"):
                db.execute(f"DELETE FROM {table}")
            db.execute("UPDATE runner_state SET sequence=0,last_error=NULL,withheld=0")

    def folder_path(self, fid: str) -> Path:
        with self.db() as db:
            row = db.execute("SELECT * FROM folders WHERE id=?", (fid,)).fetchone()
        if row is None:
            raise PolicyError("unknown runner folder")
        path = Path(row["path"])
        info = path.stat()
        if (path != path.resolve(strict=True)
                or (str(info.st_dev), str(info.st_ino)) != (row["dev"], row["ino"])):
            raise PolicyError("registered directory changed")
        return path

    def inventory(self) -> list[Folder]:
        folders = {}
        for row in self.folders():
            fid = row["id"]
            if fid not in folders:
                folders[fid] = Folder(id=fid, label=row["label"], conduits=[])
            if row["name"] is not None:
                folders[fid].conduits.append(row["alias"] or row["name"])
        return list(folders.values())

    def advertisement_warnings(self, fid: str | None = None):
        with self.db() as db:
            identity = db.execute("SELECT token FROM identity").fetchone()
        inventory = self.inventory()
        public = outbound(Poll(folders=inventory, claim=False), self.root,
                          identity[0] if identity else "")
        for folder, filtered in zip(inventory, public.folders, strict=True):
            if fid is None or fid == folder.id:
                if folder.label != filtered.label:
                    yield f"Folder {folder.id}: label will not be advertised"
                count = len(folder.conduits) - len(filtered.conduits)
                if count:
                    yield f"Folder {folder.id}: {count} approved name(s) will not be advertised"

    def send(self, client, route, message):
        identity = self.identity()
        if client.origin != identity["origin"]:
            raise ValueError("runner credential belongs to another origin")
        safe = outbound(message, self.root, identity["token"])
        if route == "records" and safe != message:
            # Record the change once even if transmission fails and has to be retried.
            with self.db() as db:
                for record, filtered in zip(message.records, safe.records, strict=True):
                    if record.task and filtered.task is None:
                        updated = db.execute(
                            "UPDATE records SET body=? WHERE sequence=? AND body=?",
                            (filtered.model_dump_json(exclude_none=True), record.sequence,
                             record.model_dump_json(exclude_none=True)),
                        ).rowcount
                        if updated:
                            self.warn_withheld(db)
        message = safe
        try:
            return client.post(route, message, identity["token"])
        except PermissionError:
            with self.db() as db:
                db.execute("UPDATE heartbeat SET refused=1")
            raise

    @staticmethod
    def warn_withheld(db) -> None:
        import sys

        db.execute("UPDATE runner_state SET withheld=withheld+1")
        total = db.execute("SELECT withheld FROM runner_state").fetchone()[0]
        if total == 1:
            print("Warning: task name withheld from Remote. See atelier runner status.",
                  file=sys.stderr, flush=True)

    def poll(self, client, *, claim: bool = True):
        if getattr(client, "protocol", 1) == 1:
            reply = self.send(client, "poll", Poll(folders=self.inventory(), claim=claim))
        if getattr(client, "protocol", 1) == 2:
            folders = {}
            for row in self.folders():
                fid = row["id"]
                if fid not in folders:
                    folders[fid] = ManagedFolder(id=fid, label=row["label"], grants={})
                folder = folders[fid]
                if row["name"]:
                    folder.grants[row["alias"] or row["name"]] = row["grant_id"]
            reply = self.send(client, "poll2", ManagedPoll(folders=list(folders.values()),
                                                           claim=claim))
        with self.db() as db:
            db.execute("INSERT OR REPLACE INTO heartbeat VALUES (1,?,0)", (time.time(),))
        return reply

    def status(self) -> tuple[bool, float | None]:
        with self.db() as db:
            row = db.execute("SELECT last_ack,refused FROM heartbeat").fetchone()
        if row is None:
            return False, None
        return not row["refused"] and time.time() - row["last_ack"] < 60, row["last_ack"]

    def _private_values(self):
        with self.db() as db:
            row = db.execute("SELECT token FROM identity").fetchone()
        return private_values(self.root, row["token"] if row else "")

    @contextmanager
    def _bundle(self, project: Path, name: str, *, review: bool):
        source = FilesystemStore(project / ".atelier", self.user_dir)
        with tempfile.TemporaryDirectory(dir=self.root) as tmp:
            copy = Path(tmp)
            manifest = {}
            lines = []
            masked_tasks = 0
            secrets = self._private_values() if review else set()

            def visit(conduit: str, ancestors: tuple[str, ...], provided: dict) -> None:
                TypeAdapter(Name).validate_python(conduit)
                if conduit in ancestors or len(ancestors) >= MAX_NESTED_CONDUIT_DEPTH:
                    raise PolicyError("cyclic or too deeply nested conduit")
                dest = copy / "conduits" / conduit
                if dest.exists():
                    validate_inputs(FilesystemStore(copy).read_conduit(conduit), provided)
                    return
                src = source.conduit_dir(conduit)
                if src.resolve() != src:
                    raise PolicyError("symlink in conduit path")
                # Preserve links while copying so validation never follows them.
                shutil.copytree(src, dest, symlinks=True)
                if review:
                    lines.append(f"Conduit {conduit} from {ascii(str(src))}")
                for path in sorted(dest.rglob("*")):
                    mode = path.lstat().st_mode
                    if stat.S_ISLNK(mode):
                        raise PolicyError("symlink in conduit bundle")
                    if stat.S_ISDIR(mode):
                        continue
                    if not stat.S_ISREG(mode):
                        raise PolicyError("expected regular conduit file")
                    key = path.relative_to(copy).as_posix()
                    if review:
                        lines.append(f"  {'+x' if mode & 0o111 else '-x'} {ascii(key)}")
                    with path.open("rb") as stream:
                        manifest[key] = (mode & 0o111,
                                         hashlib.file_digest(stream, "sha256").hexdigest())
                recipe = FilesystemStore(copy).read_conduit(conduit)
                validate_inputs(recipe, provided)
                if recipe.interaction is not None:
                    raise PolicyError("interaction policies require an attended run")

                def children(tasks: list[TaskDefinition], scope: str) -> None:
                    nonlocal masked_tasks
                    for task in tasks:
                        if review and not public_name(task.name, secrets):
                            masked_tasks += 1
                        if task.interactive:
                            raise PolicyError("interactive steps require an attended run")
                        if task.tasks:
                            validate_inputs(inline_child_conduit(recipe, task), task.inputs)
                            children(task.tasks, f"{scope}.{task.name}")
                        elif task.tool == ToolType.conduit:
                            visit(task.task.strip(), (*ancestors, conduit), task.inputs)
                        elif task.tool == ToolType.bash:
                            _check_shell_entry(task.task, dest)
                            if review:
                                lines.append(f"  {scope}.{task.name} shell: {ascii(task.task)}")
                        elif task.tool == ToolType.hitl:
                            raise PolicyError("tool:hitl requires an attended run")
                        elif task.tool.startswith("harness:"):
                            if task.permissions is None:
                                raise PolicyError(
                                    "each unattended agent needs explicit permissions"
                                )
                            if review:
                                lines.append(f"  {scope}.{task.name} {task.tool} "
                                             f"permissions={task.permissions}")
                        else:
                            raise PolicyError("unsupported unattended tool")
                children(recipe.tasks, conduit)

            def validate_inputs(recipe, provided: dict) -> None:
                check_unknown_inputs(recipe, provided, subject="Remote launch")
                required = accepted_input_keys(recipe) - {
                    key for key, spec in recipe.inputs.items() if spec.default is not None
                }
                if missing := required - provided.keys():
                    raise PolicyError(
                        f"{len(missing)} required input(s) missing. Add local defaults or pass "
                        "values to the child recipe"
                    )

            visit(name, (), {})
            if masked_tasks:
                lines.append(f"Warning: {masked_tasks} task name(s) will be withheld from Remote.")

            digest = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()
            yield copy, digest, [*lines, f"SHA-256 {digest}"]

    def check(
        self, project: Path, name: str, label: str = "My project", alias: str | None = None,
    ) -> list[str]:
        """Review exactly what dispatch would verify, without pairing or approving."""
        TypeAdapter(Label).validate_python(label)
        project = project.resolve(strict=True)
        if not project.is_dir():
            raise PolicyError("expected a directory")
        with self._bundle(project, name, review=True) as (_, _, lines):
            secrets = self._private_values()
            if not public_name(label, secrets, label=True):
                lines.append("Warning: project label withheld. The dashboard will show its ID.")
            if not public_name(alias or name, secrets):
                raise PolicyError("name withheld by privacy filter. Use a safe --public-name.")
            return lines

    def approved_name(self, fid: str, advertised: str, grant: str | None = None) -> str:
        with self.db() as db:
            row = db.execute(
                "SELECT name,grant_id FROM approvals WHERE folder=? AND COALESCE(alias,name)=?",
                (fid, advertised),
            ).fetchone()
        if row is None:
            raise PolicyError("conduit requires local approval")
        if grant and row["grant_id"] != grant:
            raise PolicyError("approval changed after launch. Request a new run")
        return row["name"]

    @contextmanager
    def snapshot(
        self, fid: str, name: str, *, review: Callable[[list[str]], None] | None = None,
        alias: str | None = None,
    ):
        project = self.folder_path(fid)
        if review is None:
            with self.db() as db:
                if not db.execute("SELECT 1 FROM approvals WHERE folder=? AND name=?",
                                  (fid, name)).fetchone():
                    raise PolicyError("conduit requires local approval")
        if alias is not None and not public_name(alias, self._private_values()):
            raise PolicyError("choose a public name that passes the privacy filter")
        with self._bundle(project, name, review=review is not None) as (copy, digest, lines):
            if review is not None:
                if alias:
                    lines.append(f"Advertise as {alias}")
                review(lines)
            with self.db() as db:
                if review is not None:
                    db.execute("BEGIN IMMEDIATE")
                    self.folder_path(fid)
                    if db.execute(
                        "SELECT 1 FROM approvals WHERE folder=? AND name<>? "
                        "AND COALESCE(alias,name)=?", (fid, name, alias or name),
                    ).fetchone():
                        raise PolicyError("public name already used in this project")
                    db.execute(
                        "INSERT OR REPLACE INTO approvals(folder,name,digest,alias,grant_id)"
                        " VALUES (?,?,?,?,?)",
                        (fid, name, digest, alias, uuid.uuid4().hex),
                    )
                else:
                    row = db.execute("SELECT digest FROM approvals WHERE folder=? AND name=?",
                                     (fid, name)).fetchone()
                    if row is None or row[0] != digest:
                        raise PolicyError("conduit requires local approval")
            yield project, copy

    def approve(
        self, fid: str, name: str, review: Callable[[list[str]], None] = lambda _: None,
        *, alias: str | None = None,
    ) -> None:
        with self.snapshot(fid, name, review=review, alias=alias):
            pass
