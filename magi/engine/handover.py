"""MAGI's half of the handshake with ORCA (ORCA app/usage/handover.py; ORCA docs/usage-move.md, Phases 4 and 5).

ORCA now posts the reset reminders and sends the morning kickstart for the profile its PC serves. Each side writes
only its own file in %LOCALAPPDATA%\\orch\\handover\\:

    <profile>-<job>.orca.json   ORCA: {"state": "claimed" | "returned", "at": epoch}
    <profile>-<job>.magi.json   MAGI: {"state": "running" | "released", "at": epoch}

MAGI, every tick, before it does anything: while ORCA's claim is fresh it stands down ("released"); otherwise
(ORCA returned the job with ORCA_USAGE_TAKEOVER=0, or ORCA has not ticked for ORCA_STALE_S) it writes "running" and
runs the job as before. ORCA runs it only after it reads "released", or once MAGI has gone quiet. Never both.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

#: ORCA's claim is current this long: three of its 5-minute ticks.
ORCA_STALE_S = 960.0


def folder() -> Path:
    base = os.environ.get("ORCA_HANDOVER_DIR")
    if base:
        return Path(base)
    return Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "orch" / "handover"


def _file(profile: str, job: str, side: str) -> Path:
    return folder() / f"{profile}-{job}.{side}.json"


def read(profile: str, job: str, side: str) -> dict:
    try:
        d = json.loads(_file(profile, job, side).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _write(profile: str, job: str, state: str, now: float) -> None:
    p = _file(profile, job, "magi")
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(f"{p.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps({"state": state, "at": now}), encoding="utf-8")
        tmp.replace(p)
    except OSError:
        pass


def orca_has_it(profile: str, job: str, now: float | None = None) -> bool:
    """True while ORCA's claim on the job is fresh (and ORCA itself may answer the panel)."""
    t = time.time() if now is None else now
    orca = read(profile, job, "orca")
    return orca.get("state") == "claimed" and t - float(orca.get("at") or 0) < ORCA_STALE_S


def magi_turn(profile: str, job: str, now: float | None = None) -> bool:
    """MAGI's tick: whether MAGI runs the job now; says so (or that it stands down) in its own file."""
    t = time.time() if now is None else now
    if os.environ.get("ORCA_USAGE_TAKEOVER", "1").strip() != "0" and orca_has_it(profile, job, t):
        _write(profile, job, "released", t)
        return False
    _write(profile, job, "running", t)
    return True
