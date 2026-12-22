"""MAGI's half of the handshake with ORCA (engine/handover.py; ORCA docs/usage-move.md Phases 4-5)."""

import asyncio
import json
import time

import pytest

from magi.engine import claude_resets, handover


@pytest.fixture()
def shake(monkeypatch, tmp_path):
    monkeypatch.setenv("ORCA_HANDOVER_DIR", str(tmp_path))
    monkeypatch.setenv("ORCA_USAGE_TAKEOVER", "1")
    return tmp_path


def claim(folder, state="claimed", at=None, job="resets"):
    (folder / f"tony-{job}.orca.json").write_text(json.dumps({"state": state, "at": at or time.time()}), encoding="utf-8")


def said(folder, job="resets"):
    return json.loads((folder / f"tony-{job}.magi.json").read_text(encoding="utf-8"))["state"]


def test_no_orca_magi_runs_and_says_so(shake):
    assert handover.magi_turn("tony", "resets") and said(shake) == "running"


def test_a_fresh_claim_makes_magi_stand_down(shake):
    claim(shake)
    assert not handover.magi_turn("tony", "resets") and said(shake) == "released"


def test_a_stale_claim_or_a_returned_job_is_magis_again(shake):
    claim(shake, at=time.time() - handover.ORCA_STALE_S - 1)
    assert handover.magi_turn("tony", "resets")
    claim(shake, state="returned")
    assert handover.magi_turn("tony", "resets") and said(shake) == "running"


def test_the_rollback_switch_on_magis_side_keeps_the_job(shake, monkeypatch):
    claim(shake)
    monkeypatch.setenv("ORCA_USAGE_TAKEOVER", "0")
    assert handover.magi_turn("tony", "resets")


def test_the_reset_loop_posts_nothing_while_orca_has_it(shake, monkeypatch):
    claim(shake)
    monkeypatch.setattr(claude_resets, "active_profile", lambda: "tony")
    monkeypatch.setattr(claude_resets, "post", lambda *a, **k: pytest.fail("MAGI posted while ORCA owns the job"))
    monkeypatch.setattr(claude_resets, "account_slot", lambda agent: pytest.fail("MAGI looked at the account"))
    asyncio.run(claude_resets._tick(True, "claude"))
    assert said(shake) == "released"


def test_the_kickstart_sends_nothing_while_orca_has_it(shake, monkeypatch):
    from magi.engine import kickstart

    claim(shake, job="kickstart")
    monkeypatch.setattr(kickstart, "active_profile", lambda: "tony")
    monkeypatch.setattr(kickstart, "account_slot", lambda agent: pytest.fail("MAGI looked at the account"))
    assert asyncio.run(kickstart._tick(True, "claude")) is False
    assert said(shake, "kickstart") == "released"
