"""Files that the browser shows as they are: pictures, sound, video, PDF and web pages.

A web page in a folder may come from an agent or from a repository someone else wrote, and
its scripts run in the person's browser. So it opens in a sandbox: it cannot act as a page
of this server, and it can load only the files a page is made of. The sandbox also sends no
cookies, so a random key in the address says which folder the page may use.
"""
from __future__ import annotations

import re
import secrets
import time
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

from starlette.responses import FileResponse, Response

from flow_atelier.services.workspace.git import WorkspaceError

PAGE = "/work/page/"
KEYS = 100
KEY_SECONDS = 12 * 3600

PICTURES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
    ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp",
    ".ico": "image/x-icon", ".svg": "image/svg+xml",
}
MEDIA = PICTURES | {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg",
    ".flac": "audio/flac", ".pdf": "application/pdf",
}
# A page may read these from its own scripts, as a module or a font has to be.
_READABLE = {
    ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
    ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
}
PAGES = {".html": "text/html", ".htm": "text/html"}
_IN_A_PAGE = PAGES | _READABLE | MEDIA
_UNSAFE = re.compile(r'[\x00-\x1f<>:"/\\|?*]')
_DOCTYPE = re.compile(rb"\s*(?:\xef\xbb\xbf)?\s*<!doctype[^>]*>", re.IGNORECASE)
# The sandbox has no storage, and a page that asks for it would stop there. This one
# forgets what it is given when the page is closed. And only the page knows how high it is.
_FIRST = b"""<script>for (const name of ["localStorage", "sessionStorage"]) {
  const kept = new Map();
  Object.defineProperty(window, name, { value: {
    getItem: (key) => kept.get(String(key)) ?? null, key: (at) => [...kept.keys()][at] ?? null,
    setItem: (key, value) => void kept.set(String(key), String(value)),
    removeItem: (key) => void kept.delete(String(key)), clear: () => kept.clear(),
    get length() { return kept.size; },
  } });
}
if (window.parent !== window) new ResizeObserver(() => window.parent.postMessage({
  atelier: "height", height: Math.ceil(document.documentElement.getBoundingClientRect().height),
}, "*")).observe(document.documentElement);</script>"""


def file_name(name: str) -> str:
    """Return a name from a browser as one that any disk takes."""
    clean = _UNSAFE.sub("_", name).strip().rstrip(" .")
    if len(clean) > 150:
        clean = clean[-150:].lstrip(" .")
    return clean or "file"


def show(file: Path, asked: Mapping[str, str]) -> Response:
    """Return a picture, a sound, a video or a PDF for the browser to show.

    :param file: the file.
    :param asked: the request's headers.
    """
    kind = MEDIA.get(file.suffix.lower())
    if kind is None:
        raise WorkspaceError(f"{file.name} is not a picture, a sound, a video or a PDF")
    headers = {"Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff",
               "Cross-Origin-Resource-Policy": "same-origin"}
    if kind == "application/pdf":  # A browser's own reader does not open in a sandbox.
        headers["Content-Security-Policy"] = "frame-ancestors 'self'"
    else:  # An SVG can hold scripts, and runs them when it is opened by itself.
        headers["Content-Security-Policy"] = (
            "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox")
    return _answer(file, kind, headers, asked)


def _answer(file: Path, kind: str, headers: dict[str, str], asked: Mapping[str, str]) -> Response:
    if not file.is_file():
        raise LookupError(f"{file.name} does not exist")
    found = file.stat()
    headers["ETag"] = f'"{found.st_mtime_ns:x}-{found.st_size:x}"'
    if asked.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    return FileResponse(file, media_type=kind, headers=headers, stat_result=found)


@dataclass
class _Key:
    root: Path
    device: str | None
    client: str | None
    until: float


class Previews:
    """The folders whose pages a browser may open now, each by a key only it knows."""

    def __init__(self) -> None:
        self._keys: dict[str, _Key] = {}

    def open(self, root: Path, file: Path, device: str | None, client: str | None) -> str:
        """Return the address of a page.

        :param root: the folder the page may load its other files from.
        :param file: the page.
        :param device: the paired phone that asks, if one does.
        :param client: the network address it asks from.
        """
        if file.suffix.lower() not in PAGES:
            raise WorkspaceError(f"{file.name} is not a web page")
        key = secrets.token_urlsafe(32)
        self._keys[key] = _Key(root, device, client, time.time() + KEY_SECONDS)
        for old in list(self._keys)[:-KEYS]:
            del self._keys[old]
        return f"{PAGE}{key}/{quote(file.relative_to(root).as_posix())}"

    def _find(self, key: str) -> _Key:
        found = self._keys.get(key)
        if found is None or found.until < time.time():
            raise LookupError("This preview is over. Open it again.")
        return found

    def device(self, path: str, client: str | None) -> str | None:
        """Return the paired phone that opened the preview an address belongs to, if any.

        :param client: who asks now. The page itself knows its key, and can tell it to others.
        """
        if not path.startswith(PAGE):
            return None
        try:
            found = self._find(path[len(PAGE):].partition("/")[0])
        except LookupError:
            return None
        return found.device if found.client == client else None

    def answer(self, key: str, name: str, asked: Mapping[str, str]) -> Response:
        """Return a page, or a file that a page is made of."""
        root = self._find(key).root
        file = (root / name).resolve()
        kind = _IN_A_PAGE.get(file.suffix.lower())
        if kind is None or not file.is_relative_to(root.resolve()) or ".git" in file.parts:
            raise LookupError(f"{name} is not a part of a page")
        host = asked.get("host", "")
        own = f"http://{host}{PAGE}{key}/" if re.fullmatch(r"[\w.:\[\]-]+", host) else ""
        headers = {
            "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            # Pages use libraries and fonts from the web. Reading files is not among it.
            "Content-Security-Policy": (
                "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups "
                "allow-popups-to-escape-sandbox; "
                f"default-src {own} https: data: blob: 'unsafe-inline' 'unsafe-eval'; "
                "connect-src https: data: blob:; frame-ancestors 'self'"
            ),
        }
        if file.suffix.lower() in _READABLE:
            headers["Access-Control-Allow-Origin"] = "*"
        if kind != "text/html" or not file.is_file():
            return _answer(file, kind, headers, asked)
        text = file.read_bytes()
        start = begin.end() if (begin := _DOCTYPE.match(text)) else 0
        return Response(text[:start] + _FIRST + text[start:], media_type=kind, headers=headers)
