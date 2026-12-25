"""Find keys and passwords that are written out in a text, such as a workflow file.

A heuristic: it knows the usual shapes, and does not take a name such as ``$TOKEN`` or
``{{inputs.token}}`` for the key itself. It cannot promise that a text has none.
"""
from __future__ import annotations

import re

from flow_atelier.schemas.conduit import Conduit

LEFT_OUT = "[a key was left out here]"

# These have a shape of their own, wherever they stand.
_SHAPES = re.compile(
    r"""(?x)
    -----BEGIN\ [A-Z ]*PRIVATE\ KEY-----(?:[\s\S]*?-----END\ [A-Z ]*PRIVATE\ KEY-----|[\s\S]*)
    | \b(?:sk|pk|rk)[-_](?=[\w-]*\d)[\w-]{16,}
    | \bgh[pousr]_[A-Za-z0-9]{16,} | \bgithub_pat_\w{20,} | \bglpat-[\w-]{16,}
    | \bxox[abeprs]-[A-Za-z0-9-]{10,} | \b(?:AKIA|ASIA)[0-9A-Z]{16}\b | \bAIza[\w-]{30,}
    | \bnpm_[A-Za-z0-9]{30,} | \bpypi-[\w-]{30,}
    | \beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*
    | (?<=://)[^\s:/@"'${}<>]+:[^\s:/@"'${}<>]+(?=@)
    | (?i:(?<=bearer\ )|(?<=basic\ ))(?=[\w.~+/-]*\d)[\w.~+/-]{16,}=*
    """
)
_PASSWORD = r"(?:password|passwd|passphrase|pwd)"
_SECRET = r"(?:api[_-]?key|access[_-]?key|private[_-]?key|secret|token)"


def _named(name: str) -> str:
    """Match such a name up to its value: ``x_name = ``, ``"name": `` or ``--name ``."""
    name = rf"[\w-]*{name}(?:[_-]?(?:value|key|\d+))?"
    return rf"""(?:(?<![\w-]){name}["']?\s*[=:]\s*|(?<!\S)--{name}\ +)"""


# A value given to such a name. That of a password can be a word; others have letters and digits.
_GIVEN = re.compile(
    rf"""(?xi)
    (?:
        {_named(_PASSWORD)}
        (?P<a>"[^"\s${{}}<>]{{6,}}"|'[^'\s${{}}<>]{{6,}}'
            |(?![/.~])(?=\S*\d)[^\s"'${{}}<>()\[\],;]{{6,}})
      | {_named(_SECRET)}
        (?P<b>(?!["']?[/.~])(?=["']?[^\s"':]*\d)(?=["']?[^\s"':]*[a-z])
            (?:"[^":\s${{}}<>]{{12,}}"|'[^':\s${{}}<>]{{12,}}'|[^:\s"'${{}}<>()\[\],;]{{12,}}))
    )(?![\w(\[.:])
    """
)
_NAME = re.compile(rf"(?i){_PASSWORD}|{_SECRET}")


def find_keys(text: str) -> list[int]:
    """Return the numbers of the lines where a key or a password seems to be written out."""
    starts = [m.start() for m in _SHAPES.finditer(text)]
    starts += [m.start(m.lastgroup or 0) for m in _GIVEN.finditer(text)]
    return sorted({text.count("\n", 0, start) + 1 for start in starts})


def leave_out_keys(text: str) -> str:
    """Return the text without the keys and passwords that seem to be written out in it."""
    def without(m: re.Match[str]) -> str:
        begin, end = (at - m.start() for at in m.span(m.lastgroup or 0))
        return m[0][:begin] + LEFT_OUT + m[0][end:]

    return _GIVEN.sub(without, _SHAPES.sub(LEFT_OUT, text))


def inputs_with_keys(conduit: Conduit) -> list[str]:
    """Return the inputs for a key or a password that have one as their default."""
    return [name for name, spec in conduit.inputs.items()
            if spec.default and _NAME.search(name) and not re.search(r"[\s${<]", spec.default)
            and (re.search(rf"(?i){_PASSWORD}", name) or len(spec.default) >= 12)]
