"""MAGI reads and writes the coding accounts' usage through ORCA (ORCA docs/usage-move.md, Phases 3 and 6).

A fake ORCA stands in (orca_usage._call / ask), so no test asks this PC's real one (conftest.py).
"""

import time

import pytest

from magi.code.agents import limits, models, orca_usage, usage_fetch


@pytest.fixture()
def orca(monkeypatch, tmp_path):
    """ORCA on, answering from `state`; → (state, calls)."""
    monkeypatch.setattr(limits, "_path", lambda: tmp_path / "browser_limits.json")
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


def test_the_browser_units_stay_magis(orca, tmp_path):
    _, calls = orca
    limits.mark("browser", "chatgpt", time.time() + 60, "x")
    assert not [c for c in calls if c[0] == "NOTE"]
    assert limits.blocked_until("browser", "chatgpt")
    assert (tmp_path / "browser_limits.json").is_file(), "the browser units keep their own file"


def test_claude_and_codex_write_no_file_of_magis_own(orca, tmp_path):
    assert "agent_limits" not in open(limits.__file__, encoding="utf-8").read()
    limits.mark("codex", "codex1", time.time() + 60, "limited")
    limits.note_usage("claude", "system", "five_hour", 0.3, None)
    limits.note_account("claude", "system", {"plan": "max"})
    assert not (tmp_path / "browser_limits.json").exists()


def test_the_usage_refresh_asks_orca_not_the_provider(orca):
    import inspect

    src = inspect.getsource(usage_fetch)
    assert "urlopen" not in src and "api.anthropic.com" not in src and "chatgpt.com" not in src
    usage_fetch._last.clear()
    limits.mark("codex", "codex1", time.time() + 999, "old")
    got = usage_fetch.refresh("codex", "codex1")
    assert got == {"30d": {"utilization": 0.25, "resets_at": got["30d"]["resets_at"]}}
    assert limits._load("codex").get("codex:codex1") is None, \
        "the provider says there is room: this engine's own stale limit is cleared"


def test_orca_down_means_no_reading_but_a_runs_own_limit_still_counts():
    assert usage_fetch.refresh("codex", "anthonypn99") == {}
    assert orca_usage.view() is None and orca_usage.logins() is None
    assert orca_usage.ask("GET", "/v1/usage") == (0, None)
    limits.mark("claude", "system", time.time() + 600, "rate_limit_event")
    limits.note_usage("claude", "system", "five_hour", 0.9, time.time() + 600)
    assert limits.blocked_until("claude", "system") and limits.usage("claude", "system")["five_hour"]["utilization"] == 0.9
    assert "claude:system" in limits.snapshot()["limits"]


def test_caps_are_orcas_and_a_set_goes_to_both(orca, monkeypatch, tmp_path):
    _, calls = orca
    monkeypatch.setattr(models, "_prefs_path", lambda: tmp_path / "code_models.json")
    p = models.prefs()
    assert p["caps"]["claude"] == {"five_hour": 70} and p["warn_at"] == 85
    models.set_cap("claude", "seven_day", 90)
    models.set_warn(80)
    puts = [c[2] for c in calls if c[0] == "PUT"]
    assert {"agent": "claude", "window": "seven_day", "pct": 90} in puts and {"warn_at": 80} in puts


# -- the login folders move into ORCA's (Phase 3) ------------------------------------------------------------

@pytest.fixture()
def homes(monkeypatch, tmp_path):
    from magi.code.agents import slots

    magi_cli = tmp_path / "magi" / "cli"
    (magi_cli / "codex-codex1").mkdir(parents=True)
    (magi_cli / "codex-codex1" / "auth.json").write_text("{}", encoding="utf-8")
    (magi_cli / "claude-spare").mkdir()
    (magi_cli / "labels.json").write_text('{"codex:codex1": "ashtayray1"}', encoding="utf-8")
    monkeypatch.setattr(slots, "_magi_root", lambda: magi_cli)
    monkeypatch.setenv("ORCA_LOGINS_ROOT", str(tmp_path / "orch"))
    monkeypatch.setattr("magi.settings.active_profile", lambda: "tony")
    return slots, magi_cli, tmp_path / "orch" / "tony"


def test_logins_move_to_orcas_folder_once_and_magis_empty_folder_goes(homes):
    slots, magi_cli, orca = homes
    assert slots.cli_root() == magi_cli                     # not moved yet: MAGI's folder
    assert sorted(slots.move_logins()) == ["claude-spare", "codex-codex1", "labels.json"]
    assert slots.cli_root() == orca and (orca / "codex-codex1" / "auth.json").is_file()
    assert slots.label_of("codex", "codex1") == "ashtayray1" and "spare" in slots.list_slots("claude")
    assert not magi_cli.exists(), "MAGI's emptied login folder is removed"
    assert slots.move_logins() == []                        # once


def test_a_folder_with_something_else_in_it_is_kept(homes):
    slots, magi_cli, orca = homes
    (magi_cli / "notes.txt").write_text("mine", encoding="utf-8")
    slots.move_logins()
    assert (magi_cli / "notes.txt").is_file()


def test_a_login_in_use_keeps_them_all_where_they_are(homes, monkeypatch):
    import os as _os

    slots, magi_cli, orca = homes
    real = _os.rename

    def busy(a, b):
        if str(a).endswith("codex-codex1"):
            raise PermissionError("in use")
        real(a, b)

    monkeypatch.setattr(slots.os, "rename", busy)
    assert slots.move_logins() == []
    assert (magi_cli / "claude-spare").is_dir() and (magi_cli / "labels.json").is_file()
    assert slots.cli_root() == magi_cli


def test_a_login_already_in_orcas_folder_is_never_overwritten(homes):
    slots, magi_cli, orca = homes
    (orca / "codex-codex1").mkdir(parents=True)
    (orca / "codex-codex1" / "auth.json").write_text('{"newer": 1}', encoding="utf-8")
    assert slots.move_logins() == []
    assert (orca / "codex-codex1" / "auth.json").read_text(encoding="utf-8") == '{"newer": 1}'
    assert (magi_cli / "codex-codex1").is_dir() and (magi_cli / "claude-spare").is_dir()


def test_magi_tells_orca_where_it_is(monkeypatch, tmp_path):
    import json as _json

    from magi.code.agents import slots
    from magi.settings import ROOT

    monkeypatch.setenv("ORCA_LOGINS_ROOT", str(tmp_path / "orch" / "logins"))
    monkeypatch.setattr("magi.settings.active_profile", lambda: "tony")
    slots.tell_orca_where_magi_is()
    # ORCA reads <logins root>/../magi.json (ORCA app/usage/logins.py magi_root)
    assert _json.loads((tmp_path / "orch" / "magi.json").read_text(encoding="utf-8")) == {"root": str(ROOT)}


# -- the Units sheet's two panels are ORCA's (Phase 6) ---------------------------------------------------------

@pytest.fixture()
def panels(monkeypatch):
    """A fake ORCA for the panel routes; `answer[(method, path)]` = (status, body)."""
    from magi.engine import claude_resets, kickstart

    monkeypatch.setattr(kickstart, "active_profile", lambda: "tony")
    monkeypatch.setattr(claude_resets, "active_profile", lambda: "tony")
    answer, calls = {}, []

    def ask(method, path, body=None):
        calls.append((method, path, body))
        return answer.get((method, path), (0, None))

    monkeypatch.setattr(orca_usage, "ask", ask)
    return answer, calls


def test_the_kickstart_panel_and_its_buttons_are_orcas(panels):
    import asyncio

    from magi.engine import kickstart

    answer, calls = panels
    p = {"enabled": True, "not_before": "06:00", "week_cap": 95, "message": "k", "state": {"status": "sent"}}
    answer[("GET", "/v1/usage/kickstart/claude")] = (200, p)
    assert kickstart.panel("claude") == p
    answer[("PUT", "/v1/usage/kickstart/claude")] = (200, {**p, "week_cap": 70})
    assert asyncio.run(kickstart.save("claude", {"week_cap": 70})) == (200, {**p, "week_cap": 70})
    answer[("POST", "/v1/usage/kickstart/claude/run")] = (200, p)
    assert asyncio.run(kickstart.run("claude"))[0] == 200
    assert ("PUT", "/v1/usage/kickstart/claude", {"week_cap": 70}) in calls
    answer[("GET", "/v1/usage/kickstart/codex")] = (200, {})
    assert kickstart.panel("codex") is None, "no account for it: no section"


def test_orca_down_is_a_quiet_panel_never_a_crash(panels, monkeypatch):
    from magi.code.agents import slots
    from magi.engine import claude_resets, kickstart

    monkeypatch.setattr(slots, "list_slots", lambda agent: ["system"] if agent == "claude" else [])
    k = kickstart.panel("claude")
    assert k["orca_down"] and k["enabled"] is False and "not running" in k["detail"]
    r = claude_resets.panel("claude")
    assert r["orca_down"] and r["unit"] == "claude-pro" and r["agent"] == "claude"
    assert kickstart.panel("codex") is None and claude_resets.panel("codex") is None, "no Codex sign-in: no panel"
    answer, _ = panels
    answer[("GET", "/v1/usage/kickstart/claude")] = (404, {"detail": "Not Found"})
    assert "needs its update" in kickstart.panel("claude")["detail"]


def test_the_routes_forward_to_orca_and_say_when_it_is_away(panels, monkeypatch):
    from fastapi.testclient import TestClient

    from magi import app as appmod

    answer, calls = panels
    c = TestClient(appmod.app, base_url="http://127.0.0.1:8000", raise_server_exceptions=False)
    h: dict = {}
    r = c.post("/api/units/claude-pro/kickstart/run", headers=h)
    assert r.status_code == 503 and "ORCA is not running" in r.json()["detail"]
    answer[("PUT", "/v1/usage/kickstart/claude")] = (400, {"detail": "Not before must be a time like 06:00."})
    r = c.post("/api/units/claude-pro/kickstart", json={"not_before": "6am"}, headers=h)
    assert r.status_code == 400 and "06:00" in r.json()["detail"]
    answer[("PUT", "/v1/usage/resets/codex")] = (200, {"agent": "codex", "enabled": False, "unit": "chatgpt"})
    r = c.post("/api/units/codex/resets", json={"enabled": False, "evil": 1}, headers=h)
    assert r.status_code == 200 and r.json()["resets_push"]["enabled"] is False
    assert ("PUT", "/v1/usage/resets/codex", {"enabled": False}) in calls


def test_the_units_sheet_hears_how_far_behind_orca_is(monkeypatch):
    """Veda's ORCA sat 32 commits behind unnoticed (2026-12-23): /healthz's "update" reaches the sheet."""
    import io
    import json as _json

    asked = []

    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(orca_usage, "port", lambda: 8010)
    monkeypatch.setattr(orca_usage.urllib.request, "urlopen",
                        lambda url, timeout=None: (asked.append(url), Resp(_json.dumps(
                            {"service": "orca", "update": {"behind": 32, "stuck": True,
                                                           "blocked_by": [".claude/settings.json"], "checked_at": 1.0,
                                                           "head": "abc"}}).encode()))[1])
    orca_usage.invalidate()
    got = orca_usage.update_status()
    assert got == {"behind": 32, "stuck": True, "blocked_by": [".claude/settings.json"], "checked_at": 1.0}
    assert orca_usage.update_status() == got and len(asked) == 1  # reused, not asked again
    orca_usage.invalidate()


def test_no_orca_no_update_line():
    orca_usage.invalidate()
    assert orca_usage.update_status() is None


def test_a_busy_orca_keeps_its_port_a_gone_one_does_not(monkeypatch):
    """A timeout is a busy ORCA (sweep 2026-12-23): only refused or reset forgets the port."""
    import urllib.error

    from magi.code.agents import orca_usage

    forgot = []
    monkeypatch.setattr(orca_usage, "port", lambda: 8010)
    monkeypatch.setattr(orca_usage, "forget_port", lambda: forgot.append(1))
    for err, want in ((urllib.error.URLError(TimeoutError("timed out")), []),
                      (TimeoutError("timed out"), []),
                      (urllib.error.URLError(ConnectionRefusedError()), [1])):
        forgot.clear()

        def boom(*a, _e=err, **k):
            raise _e

        monkeypatch.setattr(orca_usage.urllib.request, "urlopen", boom)
        assert orca_usage.ask("GET", "/v1/usage?read=0") == (0, None)
        assert forgot == want, err
