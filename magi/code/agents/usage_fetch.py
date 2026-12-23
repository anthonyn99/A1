"""What each coding account has left: ORCA's reading (ORCA docs/usage-move.md, Phases 3 and 6).

ORCA reads each login's usage from its provider (Claude's oauth usage answer, Codex's `wham/usage`), at most once
a minute per login, never refreshing a token, and keeps the account's credits and plan beside the windows. MAGI
asks ORCA for it here and reads no provider itself. ORCA down: no fresh reading; what this engine's own runs saw
still shows (code/agents/limits.py), and a window past its reset reads 0% (`limits.aged`).
"""

from __future__ import annotations

import time

from . import limits, orca_usage, slots

MIN_INTERVAL = 60.0

_last: dict[str, tuple[float, dict]] = {}


def refresh(agent: str, slot: str, *, force: bool = False) -> dict[str, dict]:
    """Fresh windows for one slot, from ORCA. Blocking; run it in an executor. Returns {} when nothing could be
    read (the stored figures, aged by limits.snapshot, are what the UI shows then)."""
    k = limits.key(agent, slot)
    now = time.time()
    hit = _last.get(k)
    if hit and not force and now - hit[0] < MIN_INTERVAL:
        return hit[1]
    got = _from_orca(agent, slot, force)
    _last[k] = (now, got or {})
    return got or {}


def _from_orca(agent: str, slot: str, force: bool) -> dict[str, dict] | None:
    """ORCA's windows for this slot, or None (ORCA stopped, or a login ORCA does not know). ORCA clears its own
    outdated limit; this engine's remembered one is cleared on the same rule (the provider says there is room).
    The account (credits, plan) is read from ORCA where it is needed (limits.account)."""
    try:
        x = (orca_usage.logins(read=True, force=force) or {}).get(limits.key(agent, slot))
    except Exception:  # noqa: BLE001 -- ORCA's answer must never break a page
        return None
    if not x:
        return None
    windows = {w: {"utilization": float(v.get("utilization") or 0), "resets_at": v.get("resets_at")}
               for w, v in (x.get("usage") or {}).items() if isinstance(v, dict)}
    acct = x.get("account") or {}
    allowed = acct.get("allowed") if agent == "codex" else (all(w["utilization"] < 1.0 for w in windows.values()) if windows else None)
    cr = acct.get("credits") or {}
    if allowed is False and cr.get("enabled") and not cr.get("exhausted"):
        allowed = True       # the plan is used up but usage credits carry on: the account can still work
    if windows and allowed and not x.get("limited_until"):
        limits.clear_local(agent, slot)
    return windows


def refresh_all(force: bool = False) -> None:
    for agent in slots.AGENTS:
        for slot in slots.list_slots(agent):
            try:
                refresh(agent, slot, force=force)
            except Exception:  # noqa: BLE001 -- a usage read must never break a page
                pass
