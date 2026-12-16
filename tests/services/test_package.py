"""Package service tests (source resolution, fetch, manifest parse)."""
import subprocess
from pathlib import Path

import pytest

from flow_atelier.schemas.package import PackageManifest
from flow_atelier.services.package import (
    PackageError,
    delete_lockfile_entry,
    fetch_source,
    install_package,
    read_lockfile,
    read_package,
    resolve_source,
    write_lockfile,
)

CONDUIT_YAML = """
name: demo
description: demo
tasks:
  - go:
      description: go
      task: "echo hi"
      tool: tool:bash
      depends_on: []
"""

MANIFEST_YAML = """
name: demo-pkg
version: 1
conduits:
  - demo
skills:
  - idea
"""


def _make_repo(root, *, manifest=True):
    """Build a package repo fixture under ``root``.

    :param root: directory to populate.
    :param manifest: when True, write atelier-package.yaml.
    """
    conduit = root / ".atelier" / "conduits" / "demo"
    conduit.mkdir(parents=True)
    (conduit / "conduit.yaml").write_text(CONDUIT_YAML)
    (conduit / "picker.py").write_text("print('pick')\n")
    skill = root / "skills" / "idea"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("# idea\n")
    if manifest:
        (root / "atelier-package.yaml").write_text(MANIFEST_YAML)
    return root


def _manifest():
    """Return the demo manifest (one conduit)."""
    return PackageManifest(name="demo-pkg", conduits=["demo"])


def test_resolve_owner_repo_to_github_url():
    """owner/repo shorthand resolves to the GitHub HTTPS URL."""
    src = resolve_source("goldenguille/autonomous-projects")
    assert src.is_git is True
    assert src.location == (
        "https://github.com/goldenguille/autonomous-projects.git"
    )
    assert Path(src.cache_name).name == "autonomous-projects"


def test_resolve_git_url_keeps_url_and_derives_cache_name():
    """A full .git URL is kept as-is with cache name from its basename."""
    src = resolve_source("https://github.com/owner/repo.git")
    assert src.is_git is True
    assert src.location == "https://github.com/owner/repo.git"
    assert Path(src.cache_name).name == "repo"


def test_resolve_local_path(tmp_path):
    """An existing local path resolves to a non-git absolute source."""
    repo = _make_repo(tmp_path / "pkgsrc")
    src = resolve_source(str(repo))
    assert src.is_git is False
    assert src.location == str(repo.resolve())
    assert src.cache_name == "pkgsrc"


def test_resolve_unknown_source_raises():
    """A source that is neither URL, owner/repo, nor path raises."""
    with pytest.raises(PackageError):
        resolve_source("not a valid source!!")


def test_fetch_local_copytrees_into_cache(tmp_path):
    """A local source is copytree'd into the cache under its cache name."""
    repo = _make_repo(tmp_path / "pkgsrc")
    cache = tmp_path / "cache"
    src = resolve_source(str(repo))
    dest = fetch_source(src, cache)
    assert dest == cache / "pkgsrc"
    assert (dest / "atelier-package.yaml").exists()
    assert (dest / ".atelier" / "conduits" / "demo" / "conduit.yaml").exists()


def test_fetch_local_overwrites_existing_cache(tmp_path):
    """Re-fetching a local source replaces a stale cache directory."""
    repo = _make_repo(tmp_path / "pkgsrc")
    cache = tmp_path / "cache"
    src = resolve_source(str(repo))
    fetch_source(src, cache)
    (repo / "NEW.txt").write_text("new")
    dest = fetch_source(src, cache)
    assert (dest / "NEW.txt").exists()


def test_fetch_git_without_git_on_path_raises(tmp_path, monkeypatch):
    """A git source errors clearly when git is not on PATH."""
    monkeypatch.setattr("flow_atelier.services.package.shutil.which", lambda _: None)
    src = resolve_source("owner/repo")
    with pytest.raises(PackageError, match="git is required"):
        fetch_source(src, tmp_path / "cache")


@pytest.mark.parametrize("url", [
    r"C:\projects\alice\tools.git",
    r"\\server\share\alice\tools.git",
    "git@example.test:tools.git",
])
def test_cache_name_preserves_only_the_repo_leaf_on_all_platforms(url):
    from pathlib import PureWindowsPath

    src = resolve_source(url)
    assert src.location == url
    cache = PureWindowsPath(src.cache_name)
    assert len(cache.parts) == 2 and not cache.drive and cache.name == "tools"


def test_same_named_git_repos_do_not_share_a_cache(tmp_path):
    """Fetching bob/tools after alice/tools returns Bob's files, not Alice's clone."""
    cache = tmp_path / "cache"
    for owner in ("alice", "bob", "alice"):
        repo = tmp_path / owner / "tools.git"
        if not repo.exists():
            repo.mkdir(parents=True)
            (repo / "OWNER").write_text(owner)
            for args in (
                ["init", "-q"], ["add", "."],
                ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "x"],
            ):
                subprocess.run(["git", "-C", str(repo), *args], check=True)
        dest = fetch_source(resolve_source(str(repo)), cache)
        assert (dest / "OWNER").read_text() == owner
        assert dest.name == "tools"


def test_read_package_declared_manifest(tmp_path):
    """read_package returns the declared conduits/skills from the manifest."""
    repo = _make_repo(tmp_path / "pkgsrc")
    manifest = read_package(repo)
    assert isinstance(manifest, PackageManifest)
    assert manifest.name == "demo-pkg"
    assert manifest.conduits == ["demo"]


def test_read_package_fallback_discovers_and_warns(tmp_path, caplog):
    """Without a manifest, read_package discovers conduits/skills and warns."""
    repo = _make_repo(tmp_path / "pkgsrc", manifest=False)
    with caplog.at_level("WARNING"):
        manifest = read_package(repo)
    assert manifest.conduits == ["demo"]
    assert any("atelier-package.yaml" in r.message for r in caplog.records)


# ------------------------------------------------------------------ install


def test_install_copies_whole_conduit_dir(tmp_path):
    """install_package copies the whole conduit dir into the conduit root."""
    repo = _make_repo(tmp_path / "pkgsrc")
    conduit_root = tmp_path / "global" / "conduits"
    report = install_package(
        repo, _manifest(), conduit_root=conduit_root, scope="global",
    )
    assert report.conduits_installed == ["demo"]
    assert (conduit_root / "demo" / "conduit.yaml").exists()
    assert (conduit_root / "demo" / "picker.py").exists()


def test_install_invalid_conduit_yaml_raises(tmp_path):
    """A conduit whose conduit.yaml fails validation is reported, not skipped."""
    repo = _make_repo(tmp_path / "pkgsrc")
    (repo / ".atelier" / "conduits" / "demo" / "conduit.yaml").write_text(
        "name: demo\n"  # missing required fields
    )
    with pytest.raises(PackageError, match="invalid conduit.yaml"):
        install_package(
            repo, _manifest(), conduit_root=tmp_path / "g" / "conduits",
            scope="global",
        )


def test_lockfile_roundtrips(tmp_path):
    """write_lockfile then read_lockfile returns the recorded entry."""
    path = tmp_path / "installed.json"
    write_lockfile(path, "demo-pkg", {"source": "x", "conduits": ["demo"]})
    write_lockfile(path, "other", {"source": "y"})
    data = read_lockfile(path)
    assert data["demo-pkg"]["conduits"] == ["demo"]
    assert data["other"]["source"] == "y"


def test_delete_lockfile_entry_removes_and_returns(tmp_path):
    """delete_lockfile_entry returns the entry and drops it from the file."""
    path = tmp_path / "installed.json"
    write_lockfile(path, "demo-pkg", {"source": "x"})
    write_lockfile(path, "other", {"source": "y"})
    entry = delete_lockfile_entry(path, "demo-pkg")
    assert entry == {"source": "x"}
    assert read_lockfile(path) == {"other": {"source": "y"}}
    assert delete_lockfile_entry(path, "missing") is None


def test_install_exact_commit_then_refresh_a_moving_branch(tmp_path):
    repo = tmp_path / "example.git"
    repo.mkdir()

    def git(*args):
        return subprocess.check_output([
            "git", "-C", str(repo), "-c", "user.name=T",
            "-c", "user.email=t@example.invalid", *args,
        ], text=True).strip()

    git("init", "-q", "-b", "main")
    source = resolve_source(str(repo))
    cache = tmp_path / "cache"
    (repo / "example.txt").write_text("one")
    git("add", ".")
    git("commit", "-qm", "one")
    revision = git("rev-parse", "HEAD")
    git("tag", "v1")
    (repo / "example.txt").write_text("two")
    git("commit", "-qam", "two")
    for ref, expected in ((revision, "one"), ("main", "two"), ("v1", "one"), (None, "two")):
        dest = fetch_source(source, cache, ref=ref)
        assert (dest / "example.txt").read_text() == expected
    (repo / "example.txt").write_text("three")
    git("commit", "-qam", "three")
    assert (fetch_source(source, cache, ref="main") / "example.txt").read_text() == "three"
    with pytest.raises(PackageError):
        fetch_source(source, cache, ref="missing")
    assert (dest / "example.txt").read_text() == "three"
