"""ORCA keeps the coding accounts' usage, and runs the reset reminders and the morning kickstart; MAGI asks it
(ORCA docs/usage-move.md, Phases 3 and 6).

ORCA's `orch serve` on this PC answers `GET /v1/usage` (every login of the profile: its windows, account,
remembered limit), takes `POST /v1/usage/note` (a limit or a reading a MAGI run saw) and `PUT /v1/usage/caps`
(Tony's caps), and serves the Units sheet's two panels (`/v1/usage/resets/<agent>`, `/v1/usage/kickstart/<agent>`).
Local only: ORCA refuses anything that is not from this PC.

ORCA down: no reading (the CLI's own limit message is the backstop, and a run's limits are kept in memory meanwhile,
code/agents/limits.py), and the panels say ORCA is not running. A stopped ORCA never stops a Code Mode run.
Standard library only. Never sends or holds a token.
"""

from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
from concurrent.futures import ThreadPoolExecutor
import urllib.request
from pathlib import Path
from typing import Any

#: One answer is reused this long: the readers behind it read each provider at most once a minute anyway.
CACHE_S = 30.0
#: Where ORCA was not found is not asked again for this long (no retry storm on a PC with ORCA stopped).
MISS_S = 60.0
TIMEOUT_S = 4.0
#: A write may wait on a kickstart send (up to 90 s in ORCA) or a forced reset post.
SEND_S = 120.0
#: ORCA moves off 8000 when MAGI holds it (ORCA app/localport.py): its first free fallback ports.
CANDIDATES = (8000, 8010, *range(8050, 8060))

_lock = threading.Lock()
# One port scan at a time: callers that arrive together used to each probe all 14 ports.
_scan_lock = threading.Lock()
_port: tuple[float, int | None] = (0.0, None)
_views: dict[tuple[str, bool], tuple[float, dict | None]] = {}


def _orca_repo() -> Path:
    return Path(os.environ.get("ORCA_REPO") or (Path(__file__).resolve().parents[4] / "ORCA"))


def _is_orca(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=2) as r:
            return json.loads(r.read().decode("utf-8")).get("service") == "orca"
    except (OSError, ValueError, AttributeError):
        return False


def port() -> int | None:
    """ORCA's port on this PC, or None. ORCA_PORT, then ORCA's data/port.json, then its usual ports."""
    global _port
    with _lock:
        if time.time() - _port[0] < (300.0 if _port[1] else MISS_S):
            return _port[1]
    with _scan_lock:
        now = time.time()
        with _lock:   # another caller may have just scanned
            if now - _port[0] < (300.0 if _port[1] else MISS_S):
                return _port[1]
        found = _scan()
        with _lock:
            _port = (now, found)
        return found


def _scan() -> int | None:
    tries: list[int] = []
    if os.environ.get("ORCA_PORT", "").isdigit():
        tries.append(int(os.environ["ORCA_PORT"]))
    try:
        saved = json.loads((_orca_repo() / "data" / "port.json").read_text(encoding="utf-8")).get("port")
        if isinstance(saved, int):
            tries.append(saved)
    except (OSError, ValueError, AttributeError):
        pass
    return next((p for p in dict.fromkeys([*tries, *CANDIDATES]) if _is_orca(p)), None)


def _profile() -> str:
    from ...settings import active_profile

    return active_profile()


def ask(method: str, path: str, body: dict | None = None) -> tuple[int, dict | None]:
    """(status, answer) from ORCA; status 0 when ORCA is not there. An error ORCA itself gave (400, 404) keeps the
    port: ORCA answered."""
    p = port()
    if p is None:
        return 0, None
    req = urllib.request.Request(f"http://127.0.0.1:{p}{path}", method=method,
                                 data=None if body is None else json.dumps(body).encode("utf-8"),
                                 headers={"X-Orca-Profile": _profile(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=SEND_S if method != "GET" else 30 if "read=1" in path else TIMEOUT_S) as r:
            got = json.loads(r.read().decode("utf-8"))
            return r.status, got if isinstance(got, dict) else None
    except urllib.error.HTTPError as e:
        try:
            got = json.loads(e.read().decode("utf-8") or "{}")
        except (OSError, ValueError):
            got = {}
        return e.code, got if isinstance(got, dict) else {}
    except (OSError, ValueError) as e:
        # Refused or reset: ORCA is gone, look for it again. A timeout is a busy ORCA, not a missing one
        # (forgetting it made the next minute say "ORCA is not running" while it was).
        if not isinstance(getattr(e, "reason", e), TimeoutError):
            forget_port()
        return 0, None


def _call(method: str, path: str, body: dict | None = None) -> dict | None:
    status, got = ask(method, path, body)
    return got if 200 <= status < 300 else None


def forget_port() -> None:
    global _port
    with _lock:
        _port = (time.time(), None) if _port[1] else _port


def view(read: bool = False, force: bool = False) -> dict | None:
    """ORCA's answer for this profile ({logins: [...], caps, warn_at}), reused for CACHE_S.
    A plain look is ORCA's stored figures only (fast, nothing asked of a provider); `read` has ORCA read every
    login first (its readers still read each one at most once a minute); `force` skips that minute, for the end
    of a run."""
    prof = _profile()
    now = time.time()
    with _lock:
        hit = _views.get((prof, read))
        if hit and not force and now - hit[0] < CACHE_S:
            return hit[1]
    got = _call("GET", "/v1/usage?read=1&fresh=1" if force else "/v1/usage?read=1" if read else "/v1/usage?read=0")
    with _lock:
        _views[(prof, read)] = (now, got)
        if read and got is not None:
            _views[(prof, False)] = (now, got)
    return got


def invalidate() -> None:
    global _update
    with _lock:
        _views.clear()
        _update = (0.0, None)


def logins(read: bool = False, force: bool = False) -> dict[str, dict] | None:
    """{"<agent>:<slot>": login} from ORCA, or None when ORCA is not there."""
    v = view(read, force)
    if v is None:
        return None
    return {str(x.get("id")): x for x in (v.get("logins") or []) if isinstance(x, dict) and x.get("id")}


def note(key: str, **body: Any) -> None:
    """Tell ORCA what a run saw (usage, account, block, clear), off the caller's thread; never raises."""

    def send() -> None:
        try:
            if _call("POST", "/v1/usage/note", {"key": key, **body}) is not None:
                invalidate()
        except Exception:  # noqa: BLE001 -- a note must never break a run
            pass

    _notes().submit(send)


_note_pool: ThreadPoolExecutor | None = None


def _notes() -> ThreadPoolExecutor:
    """One thread sends the notes, in order (it was a new thread per note)."""
    global _note_pool
    with _lock:
        if _note_pool is None:
            _note_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="orca-usage-note")
        return _note_pool


_update: tuple[float, dict | None] = (0.0, None)


def update_status() -> dict | None:
    """ORCA's updater on this PC from its /healthz ({behind, stuck, blocked_by, ...}), reused for 5 minutes, so the
    Units sheet shows a stuck ORCA the same day. None when ORCA is down or too old to say."""
    global _update
    now = time.time()
    with _lock:
        if now - _update[0] < 300.0:
            return _update[1]
    got: dict | None = None
    p = port()
    if p is not None:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{p}/healthz", timeout=TIMEOUT_S) as r:
                u = json.loads(r.read().decode("utf-8")).get("update")
                if isinstance(u, dict):
                    got = {k: u.get(k) for k in ("behind", "stuck", "blocked_by", "checked_at")}
        except (OSError, ValueError, AttributeError):
            pass
    with _lock:
        _update = (now, got)
    return got


def put_caps(body: dict) -> dict | None:
    got = _call("PUT", "/v1/usage/caps", body)
    if got is not None:
        invalidate()
    return got
