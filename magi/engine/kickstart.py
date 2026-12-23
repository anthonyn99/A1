"""The daily Claude and Codex kickstart, as the Units sheet shows it: ORCA sends it (ORCA docs/usage-move.md).

Claude's five-hour allowance starts counting at the first message, not on the clock, so one tiny message just after
"Not before" puts the resets where Tony wants them. MAGI's engine sent it until 2026-12-22; since then ORCA's
`orch serve` on this PC does (ORCA app/usage/kickstart.py: the rules, the two CLI commands, one send per account a
day), and since 2026-12-23 MAGI has no copy of it. This file only shows ORCA's panel and forwards the sheet's
settings and "Send now".

ORCA not running (or too old to know the route): a quiet panel that says so, with its controls off. Never a crash.
"""

from __future__ import annotations

import asyncio

from ..settings import active_profile

PROFILES = ("tony", "veda")
AGENTS = ("claude", "codex")


def _ask(agent: str, method: str, path: str = "", body: dict | None = None) -> tuple[int, dict | None]:
    try:
        from ..code.agents import orca_usage
        return orca_usage.ask(method, f"/v1/usage/kickstart/{agent}{path}", body)
    except Exception:  # noqa: BLE001 -- ORCA's answer must never break a page
        return 0, None


def _has_login(agent: str) -> bool:
    try:
        from ..code.agents import slots
        return bool(slots.list_slots(agent))
    except Exception:  # noqa: BLE001 -- Code Mode is optional
        return False


def orca_down(status: int) -> dict:
    """The panel while ORCA is not there to send it (status 0) or does not know the route yet (404)."""
    why = "ORCA is not running on this PC" if status == 0 else "ORCA on this PC needs its update"
    return {"orca_down": True, "detail": why, "enabled": False, "state": {}, "last": {}, "busy": False}


def panel(agent: str = "claude") -> dict | None:
    """What the Units sheet shows: ORCA's panel, None where there is no account for it, or the quiet ORCA-down one.
    Blocking (one local call)."""
    if active_profile() not in PROFILES or agent not in AGENTS:
        return None
    status, got = _ask(agent, "GET")
    if status == 200:
        return got if got and "enabled" in got else None
    if status in (0, 404) and _has_login(agent):
        return orca_down(status)
    return None


async def save(agent: str, changes: dict) -> tuple[int, dict]:
    """The sheet's settings, kept by ORCA, which re-decides at once. -> (status, panel or error)."""
    status, got = await asyncio.to_thread(_ask, agent, "PUT", "", changes)
    return status, got or {}


async def run(agent: str) -> tuple[int, dict]:
    """"Send now": ORCA's send, past Not before and an open window, never past the cap or a limit."""
    status, got = await asyncio.to_thread(_ask, agent, "POST", "/run", {})
    return status, got or {}
