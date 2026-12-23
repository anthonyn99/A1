"""Remembered usage limits, per agent and account slot.

When an agent hits its allowance and says when it resets, the chain should
skip it until then -- not rediscover the same wall on the next task, spending
a CLI launch and a few seconds to be told what it was told ten minutes ago.

Local to the engine and never synced: a limit belongs to an account slot on
THIS machine, and the slot's login does not exist anywhere else.

Claude and Codex: ORCA keeps these figures (ORCA docs/usage-move.md, Phases 3
and 6). Every write is sent to ORCA and also held in this process's memory,
and every read takes the newer of the two, so a limit a run just hit counts at
once (before ORCA's answer is re-read) and still counts while ORCA is stopped.
The browser units' limits are MAGI's own: data/<profile>/browser_limits.json.
"""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

from ...settings import data_dir
from . import orca_usage

# When an agent says "limited" without saying until when, assume a short wait
# rather than none. Retrying immediately just hits the wall again; waiting a
# whole five-hour window on a guess would sideline a working agent all day.
DEFAULT_BACKOFF_S = 15 * 60


#: Claude's and Codex's own figures from this process ({} after a restart: ORCA has them). Keyed like the file,
#: so its size is one entry per login and window.
_MEM: dict = {}


def _orca_agent(agent: str) -> bool:
    return agent in ("claude", "codex")   # ORCA keeps the coding accounts; the browser units stay MAGI's


def _path() -> Path:
    return data_dir() / "browser_limits.json"


def _load(agent: str = "browser") -> dict:
    if _orca_agent(agent):
        return _MEM
    try:
        return json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _save(d: dict, agent: str = "browser") -> None:
    if _orca_agent(agent):
        return                # _MEM itself was changed
    p = _path()
    # A tmp name of its own per write: two threads sharing one ".tmp" made
    # replace() fail on Windows.
    tmp = p.with_name(f"{p.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(d, indent=1), encoding="utf-8")
    tmp.replace(p)


# Every read-modify-write holds this: runs note usage from worker threads, and
# without it the second save overwrote the first one's new readings.
_lock = threading.RLock()


def _locked(fn):
    def run(*a, **k):
        with _lock:
            return fn(*a, **k)
    run.__name__, run.__doc__ = fn.__name__, fn.__doc__
    return run


def key(agent: str, slot: str) -> str:
    return f"{agent}:{slot}"


@_locked
def mark(agent: str, slot: str, resets_at: float | None, reason: str = "") -> float:
    """Record a limit. Returns when it lifts."""
    until = resets_at if resets_at and resets_at > time.time() else time.time() + DEFAULT_BACKOFF_S
    d = _load(agent)
    d[key(agent, slot)] = {"until": until, "reason": reason, "at": time.time()}
    _save(d, agent)
    _tell(agent, slot, block={"resets_at": until, "reason": reason})
    return until


@_locked
def clear_local(agent: str, slot: str) -> None:
    """MAGI's own remembered limit only (ORCA already cleared its own)."""
    d = _load(agent)
    if d.pop(key(agent, slot), None) is not None:
        _save(d, agent)


@_locked
def clear(agent: str, slot: str) -> None:
    d = _load(agent)
    if d.pop(key(agent, slot), None) is not None:
        _save(d, agent)
    if _remote(agent, slot).get("limited_until"):
        _tell(agent, slot, clear=True)


def blocked_until(agent: str, slot: str) -> float | None:
    """When this slot is usable again, or None if it is usable now (the later
    of MAGI's own limit and the one ORCA remembers, from its own runs)."""
    rec = _load(agent).get(key(agent, slot)) or {}
    until = max(float(rec.get("until") or 0), float(_remote(agent, slot).get("limited_until") or 0))
    if until <= time.time():
        return None
    return until


@_locked
def note_usage(agent: str, slot: str, window: str, utilization: float,
               resets_at: float | None) -> None:
    """Keep the latest utilisation an agent reported, for the UI.

    Claude reports this on every run (five-hour and seven-day windows), which
    is what lets MAGI show "71% of the week used" BEFORE the wall rather than
    only announcing it after.
    """
    d = _load(agent)
    u = d.setdefault("_usage", {}).setdefault(key(agent, slot), {})
    u[window] = {"utilization": utilization, "resets_at": resets_at, "at": time.time()}
    _save(d, agent)
    _tell(agent, slot, usage={window: {"utilization": utilization, "resets_at": resets_at}})


@_locked
def note_account(agent: str, slot: str, info: dict) -> None:
    """What the provider says about the ACCOUNT, beside its windows: whether
    usage credits are on and not spent, the plan, whether it may send now.
    Written only when it changed, so the minute-by-minute usage read does
    not rewrite the file for nothing."""
    d = _load(agent)
    acc = d.setdefault("_account", {})
    k = key(agent, slot)
    new = {**info, "at": time.time()}
    old = acc.get(k) or {}
    if {x: y for x, y in old.items() if x != "at"} == {x: y for x, y in new.items() if x != "at"}:
        return
    acc[k] = new
    _save(d, agent)
    _tell(agent, slot, account=info)


def account(agent: str, slot: str) -> dict:
    mine = (_load(agent).get("_account") or {}).get(key(agent, slot), {})
    theirs = _remote(agent, slot).get("account") or {}
    return theirs if float(theirs.get("at") or 0) > float(mine.get("at") or 0) else mine


def usage(agent: str, slot: str) -> dict:
    return _newer((_load(agent).get("_usage") or {}).get(key(agent, slot), {}), _remote(agent, slot).get("usage") or {})


# ── ORCA's side (docs/usage-move.md Phase 3) ───────────────────────────────

def _remote(agent: str, slot: str) -> dict:
    """This login as ORCA has it ({} when ORCA is not there or has no such login)."""
    if not _orca_agent(agent):
        return {}
    try:
        return (orca_usage.logins() or {}).get(key(agent, slot)) or {}
    except Exception:  # noqa: BLE001 -- ORCA's answer must never break a run
        return {}


def _tell(agent: str, slot: str, **body) -> None:
    if _orca_agent(agent):
        orca_usage.note(key(agent, slot), **body)


def _newer(mine: dict, theirs: dict) -> dict:
    """Per window, the reading taken last (ORCA's lanes read it too)."""
    out = dict(mine or {})
    for win, w in (theirs or {}).items():
        if isinstance(w, dict) and float(w.get("at") or 0) > float((out.get(win) or {}).get("at") or 0):
            out[win] = w
    return out


def aged(usage_by_window: dict, now: float | None = None) -> dict:
    """A window whose reset time has passed has reset: 0%, not the figure from
    before the reset. Without this, "5h used 90%" from last night stayed on
    screen all morning on an account that was fresh."""
    now = now or time.time()
    out = {}
    for win, w in (usage_by_window or {}).items():
        r = w.get("resets_at") if isinstance(w, dict) else None
        try:
            past = r is not None and float(r) <= now
        except (TypeError, ValueError):
            past = False
        out[win] = ({**w, "utilization": 0.0, "resets_at": None, "reset": True}
                    if past else w)
    return out


def snapshot() -> dict:
    """Everything, for /api/code/agents."""
    now = time.time()
    lim, use = {}, {}
    with _lock:
        for d in (_load("browser"), _MEM):
            lim.update({k: v for k, v in d.items()
                        if not k.startswith("_") and float(v.get("until") or 0) > now})
            use.update({k: dict(v) for k, v in (d.get("_usage") or {}).items()})
    try:
        remote = orca_usage.logins() or {}
    except Exception:  # noqa: BLE001 -- ORCA's answer must never break a page
        remote = {}
    for k, x in remote.items():
        if float(x.get("limited_until") or 0) > max(now, float((lim.get(k) or {}).get("until") or 0)):
            lim[k] = {"until": float(x["limited_until"]), "reason": x.get("limit_reason") or "", "at": now}
        use[k] = _newer(use.get(k, {}), x.get("usage") or {})
    return {"limits": lim, "usage": {k: aged(v, now) for k, v in use.items()}}
