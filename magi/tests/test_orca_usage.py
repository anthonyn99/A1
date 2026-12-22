"""MAGI reads and writes the coding accounts' usage through ORCA (ORCA docs/usage-move.md, Phase 3).

A fake ORCA stands in (orca_usage._call), so no test asks this PC's real one.
"""

import time

import pytest

from magi.code.agents import limits, models, orca_usage, usage_fetch


@pytest.fixture()
def orca(monkeypatch, tmp_path):
    """ORCA on, answering from `state`; → (state, calls)."""
    monkeypatch.setattr(limits, "_path", lambda: tmp_path / "agent_limits.json")
    monkeypatch.setenv(orca_usage.TAKEOVER_ENV, "1")
    monkeypatch.setattr(orca_usage, "_profile", lambda: "tony")
    orca_usage.invalidate()
    now = time.time()
    state = {"logins": [
        {"id": "codex:codex1", "usage": {"30d": {"utilization": 0.25, "resets_at": now + 9000, "at": now}},
         "account": {"allowed": True, "at": now}, "limited_until": None, "limit_reason": ""},
        {"id": "claude:system", "usage": {"five_hour": {"utilization": 0.5, "resets_at": now + 600, "at": now}},
         "account": {}, "limited_until": now + 300, "limit_reason": "ORCA's run hit it"},
    ], "caps": {"claude": {"five_hour": 70}, "codex": {}}, "warn_at": 85}
    calls = []

    def call(method, path, body=None):
        calls.append((method, path, body))
        if method == "GET":
            return state
        return {"ok": True}

    monkeypatch.setattr(orca_usage, "_call", call)
    monkeypatch.setattr(orca_usage, "note", lambda key, **b: calls.append(("NOTE", key, b)))
    yield state, calls
    orca_usage.invalidate()


def test_a_limit_orca_remembers_blocks_the_slot_here_too(orca):
    assert limits.blocked_until("claude", "system") > time.time()
    assert limits.blocked_until("codex", "codex1") is None


def test_readings_come_from_orca_when_newer(orca):
    assert limits.usage("codex", "codex1")["30d"]["utilization"] == 0.25
    limits.note_usage("codex", "codex1", "30d", 0.4, None)          # a MAGI run's newer reading wins
    assert limits.usage("codex", "codex1")["30d"]["utilization"] == 0.4
    snap = limits.snapshot()
    assert "claude:system" in snap["limits"] and snap["usage"]["codex:codex1"]["30d"]["utilization"] == 0.4


def test_every_write_is_told_to_orca(orca):
    _, calls = orca
    limits.mark("codex", "codex1", time.time() + 60, "limited")
    limits.note_account("codex", "codex1", {"plan": "plus"})
    limits.clear("claude", "system")                     # ORCA has a limit for it: ORCA is told to clear it
    told = [(c[1], sorted(c[2])) for c in calls if c[0] == "NOTE"]
    assert ("codex:codex1", ["block"]) in told and ("codex:codex1", ["account"]) in told
    assert ("claude:system", ["clear"]) in told


def test_the_browser_units_stay_magis(orca):
    _, calls = orca
    limits.mark("browser", "chatgpt", time.time() + 60, "x")
    assert not [c for c in calls if c[0] == "NOTE"]
    assert limits.blocked_until("browser", "chatgpt")


def test_the_usage_refresh_asks_orca_not_the_provider(orca, monkeypatch):
    monkeypatch.setattr(usage_fetch, "fetch_codex_full", lambda slot: pytest.fail("MAGI read the provider itself"))
    usage_fetch._last.clear()
    limits.mark("codex", "codex1", time.time() + 999, "old")
    got = usage_fetch.refresh("codex", "codex1")
    assert got == {"30d": {"utilization": 0.25, "resets_at": got["30d"]["resets_at"]}}
    rec = limits._load().get("codex:codex1")
    assert rec is None, "the provider says there is room: MAGI's own stale limit is cleared"


def test_orca_down_means_magi_reads_as_before(monkeypatch, tmp_path):
    monkeypatch.setattr(limits, "_path", lambda: tmp_path / "agent_limits.json")
    monkeypatch.setenv(orca_usage.TAKEOVER_ENV, "1")
    monkeypatch.setattr(orca_usage, "port", lambda: None)
    orca_usage.invalidate()
    usage_fetch._last.clear()
    monkeypatch.setattr(usage_fetch, "fetch_codex_full", lambda slot: ({"5h": {"utilization": 0.1, "resets_at": None}}, {}))
    assert usage_fetch.refresh("codex", "anthonypn99") == {"5h": {"utilization": 0.1, "resets_at": None}}
    assert limits.usage("codex", "anthonypn99")["5h"]["utilization"] == 0.1


def test_the_rollback_switch_keeps_orca_out(monkeypatch):
    monkeypatch.setenv(orca_usage.TAKEOVER_ENV, "0")
    monkeypatch.setattr(orca_usage, "port", lambda: pytest.fail("asked for ORCA with the switch off"))
    assert orca_usage.view() is None and orca_usage.logins() is None


def test_caps_are_orcas_and_a_set_goes_to_both(orca, monkeypatch, tmp_path):
    _, calls = orca
    monkeypatch.setattr(models, "_prefs_path", lambda: tmp_path / "code_models.json")
    p = models.prefs()
    assert p["caps"]["claude"] == {"five_hour": 70} and p["warn_at"] == 85
    models.set_cap("claude", "seven_day", 90)
    models.set_warn(80)
    puts = [c[2] for c in calls if c[0] == "PUT"]
    assert {"agent": "claude", "window": "seven_day", "pct": 90} in puts and {"warn_at": 80} in puts
