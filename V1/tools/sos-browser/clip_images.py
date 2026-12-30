"""clip_images.py: the images of a Notebook page, saved where Claude Code can open them.

The Notebook's Copy all button puts one text on the clipboard. Claude Code's
prompt box takes image files OR text from a paste, never both, so the page's
images travel as paths inside the text: the page posts them here, this saves
them and answers with their paths.

RULES:
  - The page never names a file or folder. The name is the content's hash, so
    copying the same page again writes nothing new.
  - Only PNG, JPEG, GIF and WebP, judged by the bytes, not by what the page says.
  - Files unused for KEEP_DAYS are removed on the next copy: only names this
    module makes, only directly inside its own folder.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import os
import re
import tempfile
import time
from pathlib import Path

MAX_IMAGES = 60
MAX_BYTES = 15 * 1024 * 1024            # one image
MAX_BODY = 100 * 1024 * 1024            # the whole request, checked before it is read
KEEP_DAYS = 14
OURS = re.compile(r"^[0-9a-f]{20}\.(png|jpg|gif|webp)$")

ROOT = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "StudyOS" / "copied-images"


def kind(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _decode(src) -> bytes | None:
    """A base64 data URL's bytes, or None when it is not one or is too big."""
    if not isinstance(src, str) or not src.startswith("data:image/"):
        return None
    head, _, b64 = src.partition(",")
    if not head.endswith(";base64") or len(b64) > MAX_BYTES * 4 // 3 + 4:
        return None
    try:
        data = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError):
        return None
    return data if len(data) <= MAX_BYTES else None


def _save(data: bytes, ext: str) -> str:
    path = ROOT / f"{hashlib.sha256(data).hexdigest()[:20]}.{ext}"
    if path.is_file() and path.stat().st_size == len(data):
        os.utime(path)                   # used again: keep it
    else:
        path.write_bytes(data)
    return path.as_posix()


def _clean() -> None:
    cutoff = time.time() - KEEP_DAYS * 86400
    for f in ROOT.iterdir():
        try:
            if OURS.match(f.name) and f.is_file() and f.stat().st_mtime < cutoff:
                f.unlink()
        except OSError:
            pass                         # open somewhere: next time


def save(images) -> dict:
    """{ok, paths}: one path per image, in order; None for one that was refused."""
    if not isinstance(images, list) or not images:
        return {"ok": False, "error": "no images"}
    if len(images) > MAX_IMAGES:
        return {"ok": False, "error": f"more than {MAX_IMAGES} images"}
    try:
        ROOT.mkdir(parents=True, exist_ok=True)
        paths = []
        for src in images:
            data = _decode(src)
            ext = kind(data) if data else None
            paths.append(_save(data, ext) if ext else None)
        _clean()
    except OSError as e:
        return {"ok": False, "error": f"could not save: {e}"}
    return {"ok": True, "paths": paths}
