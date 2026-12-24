"""Finished runs and jobs do not pile up in the engine (sweep 2026-12-23).

Every finished deliberation, Studio card and brainstorm job used to stay in
its map, with its broadcast and full text, for the life of the process. Now
the newest KEEP_DONE finished of each kind stay (a late stream still gets its
end) and older ones go. Brainstorm jobs carry their session, so deleting a
session mid-round is refused (the lookup by session id never found a job).
"""

from __future__ import annotations

import asyncio

import pytest
from fastapi import HTTPException


def test_prune_keeps_the_newest_finished_and_every_live_one():
    from magi import app as app_mod

    jobs = {f"j{i}": {"done": i % 2 == 0} for i in range(10)}   # j0 j2 ... j8 done
    app_mod._prune_done(jobs, keep=2)
    assert sorted(jobs) == ["j1", "j3", "j5", "j6", "j7", "j8", "j9"]


def test_prune_with_few_finished_keeps_them_all():
    from magi import app as app_mod

    jobs = {"a": {"done": True}, "b": {"done": False}}
    app_mod._prune_done(jobs, keep=24)
    assert sorted(jobs) == ["a", "b"]


class _FakeDb:
    def __init__(self):
        self.deleted = []

    async def delete_session(self, sid):
        self.deleted.append(sid)
        return 1


def test_delete_session_mid_round_is_refused(monkeypatch, tmp_path):
    from magi import app as app_mod

    fake = _FakeDb()
    monkeypatch.setattr(app_mod, "db", fake)
    monkeypatch.setattr(app_mod, "_uploads", lambda: tmp_path)
    monkeypatch.setattr(app_mod, "_brainstorm_jobs", {
        "job1": {"session": "s1", "done": False},
        "job2": {"session": "s2", "done": True},
    })
    with pytest.raises(HTTPException) as e:
        asyncio.run(app_mod.delete_brainstorm("s1"))
    assert e.value.status_code == 409 and fake.deleted == []


def test_delete_session_forgets_its_finished_jobs(monkeypatch, tmp_path):
    from magi import app as app_mod

    fake = _FakeDb()
    jobs = {"job1": {"session": "s1", "done": True}, "job2": {"session": "s2", "done": True}}
    monkeypatch.setattr(app_mod, "db", fake)
    monkeypatch.setattr(app_mod, "_uploads", lambda: tmp_path)
    monkeypatch.setattr(app_mod, "_brainstorm_jobs", jobs)
    out = asyncio.run(app_mod.delete_brainstorm("s1"))
    assert out["removed"] == 1 and fake.deleted == ["s1"] and list(jobs) == ["job2"]
