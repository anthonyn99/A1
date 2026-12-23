"""Claude and Codex reset times on the owner's TaskHub, as the Units sheet shows them: ORCA posts them.

Where they go (unchanged since MAGI's engine posted them, until 2026-12-22):

    ORCA --POST--> taskhub-reminders /<agent>-resets --> Firestore
                     dashboards/<agent>_resets_<profile>   (TaskHub renders it)
                     reminders/<id>                        (the push at reset)

ORCA's `orch serve` on this PC posts them for the profile it serves (ORCA app/usage/resets.py: what goes on the
calendar, how often usage is read, the backoff), with this profile's MAGI API token, which the worker checks
against the copy MAGI's console publishes. Since 2026-12-23 (ORCA docs/usage-move.md, Phase 6) MAGI has no copy
of it: this file only shows ORCA's panel and forwards the sheet's settings.

ORCA not running (or too old to know the route): a quiet panel that says so, with its switches off. Never a crash.
"""

from __future__ import annotations

import asyncio

from ..settings import active_profile

PROFILES = ("tony", "veda")
AGENTS = ("claude", "codex")


def available() -> bool:
    return active_profile() in PROFILES


def _ask(agent: str, method: str, body: dict | None = None) -> tuple[int, dict | None]:
    try:
        from ..code.agents import orca_usage
        return orca_usage.ask(method, f"/v1/usage/resets/{agent}", body)
    except Exception:  # noqa: BLE001 -- ORCA's answer must never break a page
        return 0, None


def _unit_without_orca(agent: str) -> str | None:
    """Which Units row the quiet panel sits on while ORCA is away: ChatGPT for Codex, the Claude row matching the
    remembered plan (Claude (Paid) when none is known). None without a sign-in for it."""
    try:
        from ..code.agents import models, slots
        names = slots.list_slots(agent)
        if not names:
            return None
        if agent == "codex":
            return "chatgpt"
        plans = [models.plan_of("claude", s) for s in names]
        return "claude" if plans and all(p == "free" for p in plans) else "claude-pro"
    except Exception:  # noqa: BLE001 -- Code Mode is optional
        return None


def panel(agent: str = "claude") -> dict | None:
    """Reset settings and status for the Units sheet: ORCA's, or the quiet ORCA-down one. Blocking (one local call)."""
    if not available() or agent not in AGENTS:
        return None
    status, got = _ask(agent, "GET")
    if status == 200 and got and got.get("agent") == agent:
        return got
    if status not in (0, 404):
        return None
    unit = _unit_without_orca(agent)
    if unit is None:
        return None
    why = "ORCA is not running on this PC" if status == 0 else "ORCA on this PC needs its update"
    return {"orca_down": True, "detail": why, "enabled": False, "notify": False, "weekly": False,
            "profile": active_profile(), "agent": agent, "account": None, "unit": unit,
            "items": [], "pushed_at": None, "ok": None, "busy": False}


async def save(agent: str, changes: dict) -> tuple[int, dict]:
    """Any of enabled, notify, weekly, kept by ORCA, which posts at once so TaskHub matches (off removes the events
    and the reminders). -> (status, panel or error)."""
    body = {k: bool(v) for k, v in (changes or {}).items() if k in ("enabled", "notify", "weekly")}
    status, got = await asyncio.to_thread(_ask, agent, "PUT", body)
    return status, got or {}
