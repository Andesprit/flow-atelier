"""Where a name in the code is defined, or else used.

It reads lines, not programs: a name that many things share gives several places, the likeliest
first. In return it knows every language at once and needs nothing installed.
"""
from __future__ import annotations

import asyncio
import re
from itertools import batched
from pathlib import Path, PurePosixPath
from typing import Any

from flow_atelier.services.workspace import git
from flow_atelier.services.workspace.spaces import AT_ONCE, repositories

MOST = 100
LINE = 500
_KEYWORDS = ("def|class|function|func|fn|fun|interface|type|struct|enum|union|trait|const|let|var|"
             "val|module|namespace|mod|protocol|record|object|typedef|macro_rules!|sub|proc|"
             "defmodule|defp|package|component|CREATE TABLE|create table")
_TYPED = ("static|final|const|public|private|protected|internal|extern|constexpr|readonly|"
          "volatile|export|abstract|override|virtual|async|inline|unsafe")
_OTHER = ("return|await|if|else|elif|for|while|switch|throw|new|yield|case|and|or|not|in|is|"
          "print|echo|assert|raise|del|using|import|from")
_IN_PARENS = r"\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)"

# Files that use each other's names.
_FAMILIES = [set(names.split()) for names in (
    ".ts .tsx .js .jsx .mjs .cjs .mts .cts .vue .svelte .astro",
    ".c .h .cc .cpp .cxx .hh .hpp .m .mm", ".py .pyi", ".java .kt .kts .scala .groovy",
    ".rb .erb .rake", ".css .scss .sass .less",
)]


def _family(path: str) -> set[str]:
    suffix = PurePosixPath(path).suffix
    return next((family for family in _FAMILIES if suffix in family), {suffix})


def _defines(word: str) -> list[re.Pattern[str]]:
    """Return what a line looks like that defines ``word``, the surest first."""
    name = rf"(?<![\w$.]){re.escape(word)}(?![\w$])"
    receiver = rf"(?:{_IN_PARENS}\s*)?(?:self\.)?[*&]?"
    typed = r"(?:[\w<>\[\],.:*&?|]+\s+)*[*&]*"
    return [re.compile(pattern) for pattern in (
        rf"(?<![\w$.#-])(?:#\s*define|{_KEYWORDS})\*?\s+"
        rf"(?:(?:class|struct|mut)\s+)*{receiver}(?:\w+\.)*{re.escape(word)}(?![\w$])",
        rf"^{name}\s*(?::[^=]+)?=(?!=)",
        rf"^\s*(?:(?:{_TYPED})\s+)+{typed}{name}\s*(?:[=;(<{{:]|$)",
        rf"^\s*(?!(?:{_OTHER})\b){typed}{name}\s*(?:<[^>()]*>)?{_IN_PARENS}[^;=()]*\{{\s*$",
        rf"^\s*{name}\s*[:=]\s*(?:async\s*)?(?:function\b|lambda\b|{_IN_PARENS}[^=;]*=>|\w+\s*=>)",
    )]


def _shared(one: str, other: str) -> int:
    """Count the folders two files have in common."""
    count = 0
    for a, b in zip(PurePosixPath(one).parts, PurePosixPath(other).parts, strict=False):
        if a != b:
            break
        count += 1
    return count


async def places(root: Path, word: str, path: str, line: int) -> dict[str, Any]:
    """Find where a name is defined. From its definition, or without one, where it is used.

    :param path: the file it was asked from, with the ``line``. Places near it come first.
    :returns: the ``hits``, and whether each of them ``defines`` the name.
    """
    listed: list[tuple[str, str]] = []
    for some in batched(await asyncio.to_thread(repositories, root), AT_ONCE, strict=False):
        texts = await asyncio.gather(*(git.run(
            root / name, "grep", "--untracked", "-I", "-n", "-w", "-F", "-z", "--no-color",
            "-e", word, ok=(0, 1),
        ) for name in some))
        listed += zip(some, texts, strict=True)
    # A common word is on very many lines.
    return await asyncio.to_thread(_choose, listed, word, path, line)


def _choose(listed: list[tuple[str, str]], word: str, path: str, line: int) -> dict[str, Any]:
    """Choose from the lines that ``git grep`` found in each repository."""
    looks = _defines(word)
    asked_there = False
    found: list[dict[str, Any]] = []
    for name, text in listed:
        for row in text.split("\n"):
            if row.count("\0") < 2:
                continue
            file, number, content = row.split("\0", 2)
            if len(content) > LINE:  # Built files, which nobody reads.
                continue
            file = f"{name}/{file}" if name else file
            if (file, int(number)) == (path, line):
                asked_there = any(look.search(content) for look in looks)
            else:
                found.append({"path": file, "line": int(number), "text": content.rstrip()})
    family = _family(path)

    def near(hit: dict[str, Any]) -> tuple[Any, ...]:
        return (hit["path"] != path, -_shared(hit["path"], path), hit["path"], hit["line"])

    defined = []
    for hit in [] if asked_there else found:
        sure = next((n for n, look in enumerate(looks) if look.search(hit["text"])), None)
        # Another language has its own of that name.
        if sure is not None and PurePosixPath(hit["path"]).suffix in family:
            defined.append((sure > 0, *near(hit), hit))
    hits = [entry[-1] for entry in sorted(defined, key=lambda entry: entry[:-1])]
    return {"defines": bool(hits), "hits": (hits or sorted(found, key=near))[:MOST]}
