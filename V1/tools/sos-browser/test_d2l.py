"""
Tests for d2l.py (the Brightspace course pages check) and its bridge route.

No browser and no network: normalize() is fed D2L's JSON shapes, and the
route's cache is driven with d2l.verify stubbed out. Writes nothing on disk.

  py -3.11 test_d2l.py
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tempfile as _tempfile  # noqa: E402
import server  # noqa: E402
import d2l  # noqa: E402

# Never touch the real job journal (see test_server.py, "THE TEST MUST NEVER").
server.JOBS_FILE = Path(_tempfile.mkdtemp(prefix="sos-test-d2l-")) / "jobs.json"

PASS = FAIL = 0


def t(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok   " + name)
    else:
        FAIL += 1
        print("  FAIL " + name + ("  " + str(extra) if extra else ""))


# ── normalize(): D2L's own shapes -> one deadline per item ─────────────────
RAW = {"signedIn": True, "courses": {"4034534": {
    "folders": [
        {"Id": 1, "Name": "A05 Queues", "DueDate": None,
         "Availability": {"StartDate": None, "EndDate": "2026-10-06T03:59:00.000Z"}, "IsHidden": False},
        {"Id": 2, "Name": "Lab 4", "DueDate": "2026-10-17T03:59:00.000Z", "Availability": None, "IsHidden": False},
        {"Id": 3, "Name": "Draft (hidden)", "DueDate": "2026-10-20T03:59:00.000Z", "IsHidden": True},
        {"Id": 4, "Name": "Ungraded practice", "DueDate": None, "Availability": None, "IsHidden": False},
    ],
    "quizzes": [
        {"QuizId": 9, "Name": "Midterm Exam", "DueDate": None, "EndDate": "2026-10-17T03:59:00.000Z", "IsActive": True},
        {"QuizId": 10, "Name": "Old quiz", "DueDate": "2026-09-01T03:59:00.000Z", "IsActive": False},
    ],
    "topics": [
        {"TopicId": 77, "Name": "Module 2 Response", "EndDate": "2026-09-07T03:00:00.000Z", "IsHidden": False},
        {"TopicId": 78, "Name": "In a hidden forum", "DueDate": "2026-09-07T03:00:00.000Z", "_forumHidden": True},
    ],
    "errors": [],
}}}
rows = d2l.normalize(RAW)
by = {r["id"]: r for r in rows}
t("dropbox: Availability End is the deadline when there is no due date",
  by.get("db1", {}).get("due") == "2026-10-06T03:59:00.000Z")
t("dropbox: a due date wins", by.get("db2", {}).get("due") == "2026-10-17T03:59:00.000Z")
t("hidden dropbox, undated dropbox and inactive quiz are left out",
  "db3" not in by and "db4" not in by and "qi10" not in by, sorted(by))
t("quiz: end date as the deadline", by.get("qi9", {}).get("tool") == "quiz")
t("discussion topic kept, one in a hidden forum left out",
  "tp77" in by and "tp78" not in by)
t("every row names its course", all(r["ou"] == "4034534" for r in rows))

# ── input checks ────────────────────────────────────────────────────────────
t("host is normalised from a URL", d2l.check_host("https://kennesaw.view.usg.edu/d2l/home") == "kennesaw.view.usg.edu")
for bad in ["", "javascript:alert(1)", "a b.com", "localhost"]:
    try:
        d2l.check_host(bad)
        t(f"bad host refused: {bad!r}", False)
    except d2l.DriverError:
        t(f"bad host refused: {bad!r}", True)
t("course ids: digits only, capped", d2l.check_ous(["1", "x", "2;drop"] + [str(i) for i in range(40)])[:1] == ["1"]
  and len(d2l.check_ous([str(i) for i in range(40)])) == 20)

# ── the route: origin gate and one cached result ───────────────────────────
t("StudyOS's origin may ask", server.d2l_origin_allowed("https://tradeboard.vedapatel05.workers.dev"))
t("localhost dev may ask", server.d2l_origin_allowed("http://localhost:8080"))
t("any other site may not", not server.d2l_origin_allowed("https://evil.example"))
t("no origin may not", not server.d2l_origin_allowed(None))

calls = []


async def fake_verify(host, ous, headful=False):
    calls.append((host, tuple(ous)))
    return {"ok": True, "at": 1, "host": host, "items": [], "errors": {}}

real_verify = d2l.verify
d2l.verify = fake_verify
try:
    body = {"host": "kennesaw.view.usg.edu", "ous": ["2", "1"]}
    a = server._d2l_run("verify", body)
    b = server._d2l_run("verify", {"host": "kennesaw.view.usg.edu", "ous": ["1", "2"]})
    t("a second ask within 6 h is served from the cache", len(calls) == 1 and b.get("cached") is True, calls)
    server._d2l_run("verify", {**body, "force": True})
    t("force reads again", len(calls) == 2)
    server._d2l_run("verify", {"host": "kennesaw.view.usg.edu", "ous": ["3"]})
    t("the cache holds one entry, never grows", len(server._d2l_cache) == 1)
    t("a bad host is an error, not a crash",
      server._d2l_run("verify", {"host": "x", "ous": ["1"]}).get("kind") == "bad_host")
finally:
    d2l.verify = real_verify

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
