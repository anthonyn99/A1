"""Put a rebuilt ready-made MP3 on Tony's Google Drive, never in the repo.

Tony, 2026-12-24: "future re-recordings go to drive, so Git stops stacking
memory". Every byte of an MP3 committed to A1 stays in its history for good,
and the Gita's audio was re-recorded three times in October (about 517 MB of
old copies). So narrate.py, podcast.py and video.py hand each finished MP3 to
ship() below: it goes up through the shruti-drive worker (the same route the
page's "Save" uses, Shruti/app/media.js upload) to Tony's Drive, folder
Shruti/<book>/<chapter>/, and the index keeps its permanent link. The page
plays an index entry whose mp3 is a link from there (media.js shippedUrl).
The transcript (.json, small text) stays in the repo beside the index.

The key is Tony's Orca key: the user variable QUANT_API_KEY that
A1-Priv tools/pc-setup.ps1 sets on his PC (A1-Priv docs/TradeHub/new-pc.md),
or SHRUTI_ORCA_KEY to use another. SHRUTI_DRIVE points the tools at another
worker (tests use a local fake).

The repo's pre-commit hook (.githooks/pre-commit, section 6) also unstages any
added or changed MP3 under Shruti/books/*/media/, so one can never land again.
"""
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DRIVE = os.environ.get("SHRUTI_DRIVE", "https://shruti-drive.av1-2.workers.dev").rstrip("/")
BYTES_PER_SECOND = 48000 / 8   # every ready-made MP3 is 48 kbps constant bitrate


def key():
    k = (os.environ.get("SHRUTI_ORCA_KEY") or os.environ.get("QUANT_API_KEY") or "").strip()
    if not k:
        raise SystemExit("No Orca key: QUANT_API_KEY is not set (A1-Priv tools/pc-setup.ps1 sets it), or set SHRUTI_ORCA_KEY")
    return k


def _call(method, url, body=None, ctype=None, k=None):
    req = urllib.request.Request(url, data=body, method=method)
    req.add_header("authorization", "Bearer " + (k or key()))
    req.add_header("user-agent", "Shruti-tools/1")   # Cloudflare refuses Python's default one (error 1010)
    if ctype:
        req.add_header("content-type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read() or b"{}").get("error")
        except ValueError:
            msg = None
        raise RuntimeError(f"Drive {method} failed ({msg or e.code})") from None


def _drive_id(link):
    """The Drive file id inside one of this worker's links, else None."""
    if not isinstance(link, str) or not link.startswith(DRIVE + "/f/"):
        return None
    return urllib.parse.unquote(link[len(DRIVE) + 3:].split("?", 1)[0]) or None


def ship(data, book, chapter, name, old=None):
    """Upload one MP3; return its index fields {"mp3": permanent link, "bytes": n}.

    old: the index entry this one replaces. A Drive copy it pointed at is
    deleted after the new one is up; a repo copy (a bare file name) is removed
    from the working tree, so the commit is a deletion, never new bytes.
    """
    if not data or data[0] != 0xFF:
        raise RuntimeError(f"{name}: not an MP3")
    k = key()
    q = urllib.parse.urlencode({"book": book, "chapter": chapter, "name": name, "owner": "tony", "acct": "tony"})
    j = _call("PUT", DRIVE + "/f?" + q, bytes(data), "audio/mpeg", k)
    if not j.get("url"):
        raise RuntimeError(f"{name}: the worker gave no permanent link (is SIGN_KEY set?)")
    prev = (old or {}).get("mp3")
    gone = _drive_id(prev)
    if gone and gone != j.get("id"):
        try:
            _call("DELETE", DRIVE + "/f/" + urllib.parse.quote(gone, safe="") + "?a=tony", k=k)
        except RuntimeError as e:
            print(f"  (the old Drive copy stays: {e})")
    elif isinstance(prev, str) and prev and not re.match(r"^https?://", prev):
        local = Path(__file__).resolve().parent.parent / "books" / book / "media" / prev
        if local.exists():
            local.unlink()
    return {"mp3": j["url"], "bytes": len(data)}
