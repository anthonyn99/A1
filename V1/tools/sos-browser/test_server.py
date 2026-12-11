"""Tests for the StudyOS bridge's job routing.

Covers the decisions that are invisible at runtime until they cost something:

  "the ethical line is in the retry table"
      needs_login / bot_challenge / rate_limited must never be retryable.
      Retrying one of those IS the bypass this tool refuses to perform, and the
      refusal lives in one set literal that a well-meaning edit could widen.

  "retired modes never run"
      Jobs of the removed rewrite / NotebookLM / kit modes still sit in
      jobs.json. A Retry must fail them, never spend a Claude message.

Run:  python test_server.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import shutil as _shutil  # noqa: E402
import tempfile as _tempfile  # noqa: E402
import server  # noqa: E402

# THE TEST MUST NEVER WRITE THE REAL JOB JOURNAL.
#
# MEASURED (2026-09-23): running this file DESTROYED jobs.json — the live
# history of every bridge job.
#
# The mechanism is quiet and entirely plausible. `import server` does NOT call
# `_load()` (only main() does), so `server._jobs` is `{}` in a test process.
# Several functions under test journal their work
# by calling `_save()`, which faithfully writes that empty dict over the real
# file. Every test passed while doing it.
#
# Redirecting the module's JOBS_FILE at a temp path fixes it for the whole
# file, including tests that do not stub `_save` themselves, and it cannot be
# forgotten by the next test added below.
_tmp_jobs = Path(_tempfile.mkdtemp(prefix="sos-test-jobs-"))
server.JOBS_FILE = _tmp_jobs / "jobs.json"
import atexit  # noqa: E402
atexit.register(lambda: _shutil.rmtree(_tmp_jobs, ignore_errors=True))

_HERE = Path(__file__).resolve().parent

PASS = FAIL = 0


def t(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok   " + name)
    else:
        FAIL += 1
        print("  FAIL " + name + (("\n       " + str(extra)[:300]) if extra else ""))


# ── Modes ─────────────────────────────────────────────────────────────────────
print("\nmodes")
t("ask is the only mode", server.MODES == ("ask",), server.MODES)


# ── The ethical line ──────────────────────────────────────────────────────────
print("\nretry table — the ethical line")
for kind in ("needs_login", "bot_challenge", "rate_limited"):
    t(f"{kind} is NOT retryable", kind not in server.RETRYABLE_KINDS)


# ── Genuinely transient ───────────────────────────────────────────────────────
print("\nretry table — transient failures DO retry")
for kind in ("empty_answer", "unexpected"):
    t(f"{kind} is retryable", server.is_retryable(kind, {"id": "j"}))
t("bad_input is NOT retryable (the file is gone)",
  not server.is_retryable("bad_input", {"id": "j"}))


# ── The ask cache ─────────────────────────────────────────────────────────────
# Same file + prompt + version returns the finished answer instead of re-running
# a slow browser ask; an unfinished job never satisfies it.
print("\nask cache")


class _FakeCreate(server.Handler):
    """Drives the real Handler._create without a socket."""

    def __init__(self):
        self.sent = None

    def _send(self, obj, status=200):
        self.sent = (obj, status)
        return obj


def _create(body):
    h = _FakeCreate()
    h._create(body)
    return h.sent[0]


_real_jobs = server._jobs
_real_save = server._save
_real_queue = server._queue
_real_worker = server._ensure_worker
server._save = lambda: None
server._ensure_worker = lambda: None
try:
    _done = {"id": "sb_done", "mode": "ask", "status": "done", "result": "answer",
             "fingerprint": "f1|p1|1|ask"}
    server._jobs = {"sb_done": _done}
    server._queue = []
    _ask = {"prompt": "x", "fileId": "f1", "promptId": "p1", "promptVersion": 1, "mode": "ask"}
    out = _create(_ask)
    t("a repeat ask is served from the cache",
      out.get("cached") is True and out["job"]["id"] == "sb_done")
    out = _create(dict(_ask, promptVersion=2))
    t("a prompt edit busts the cache", not out.get("cached"))
    server._jobs = {"sb_run": dict(_done, id="sb_run", status="running")}
    out = _create(_ask)
    t("an unfinished job is not served from the cache",
      not out.get("cached") and out["job"]["id"] != "sb_run")
    out = _create({"prompt": "x", "mode": "notebooklm"})
    t("a retired mode is refused at create time",
      out.get("ok") is False and "unknown mode" in out.get("error", ""), out)
    out = _create({"prompt": "x"})
    t("an absent mode means ask", out["job"]["mode"] == "ask", out["job"])
finally:
    server._jobs = _real_jobs
    server._queue = _real_queue
    server._save = _real_save
    server._ensure_worker = _real_worker

print("\nask mode — one fresh-chat ask, the text is the result")
_orig_ask, _orig_save = server.driver.cmd_ask, server._save
try:
    server._save = lambda: None
    _asked = []
    async def _fake_ask(args):
        _asked.append(args)
        return {"text": "```json\n{\"ok\": true}\n```", "clean": True, "site": "claude"}
    server.driver.cmd_ask = _fake_ask
    _src = _tmp_jobs / "ask-src.pdf"
    _src.write_bytes(b"%PDF-1.4 test")
    _job = {"id": "ask1", "mode": "ask", "prompt": "list the topics",
            "filePath": str(_src), "site": "claude", "status": "queued", "attempts": 0}
    server._jobs["ask1"] = _job
    server._run_job("ask1")
    t("the job is done", _job["status"] == "done", _job)
    t("the raw answer is the result", _job.get("result", "").startswith("```json"))
    t("the source was attached to the ask", _asked and _asked[0].attach == [str(_src)])
    t("the prompt went through unchanged", _asked and _asked[0].prompt == "list the topics")

    # A repair ask carries the broken text instead of the file.
    _asked.clear()
    _job2 = {"id": "ask2", "mode": "ask", "prompt": "fix this JSON", "filePath": "",
             "site": "claude", "status": "queued", "attempts": 0}
    server._jobs["ask2"] = _job2
    server._run_job("ask2")
    t("a file-less ask attaches nothing", _asked and _asked[0].attach is None)

    # An empty answer is a failure, not a done job with nothing in it.
    async def _empty(args): return {"text": "  ", "clean": True}
    server.driver.cmd_ask = _empty
    _job3 = {"id": "ask3", "mode": "ask", "prompt": "x", "filePath": "",
             "site": "claude", "status": "queued", "attempts": 0}
    server._jobs["ask3"] = _job3
    server._queue.clear()
    server._run_job("ask3")
    t("an empty answer is not 'done'", _job3["status"] != "done", _job3)
    server._queue.clear()

    print("\nretired modes — never run")
    _ran = []
    server.driver.cmd_ask = lambda args: _ran.append(args)
    for _mode in ("kit", "notebooklm", "rewrite", None):
        _old = {"id": "kit1", "prompt": "old job", "filePath": "",
                "status": "queued", "attempts": 0}
        if _mode:
            _old["mode"] = _mode
        server._jobs["kit1"] = _old
        server._run_job("kit1")
        t(f"a {_mode or 'mode-less'} job fails instead of running",
          _old["status"] == "error" and not _ran, _old)
        t("...and says why", "no longer supported" in (_old.get("error") or ""))
finally:
    server.driver.cmd_ask, server._save = _orig_ask, _orig_save
    for k in ("ask1", "ask2", "ask3", "kit1"):
        server._jobs.pop(k, None)
    server._queue.clear()

print("\ntest isolation")
t("the journal path is redirected away from the real file",
  server.JOBS_FILE != _HERE / "jobs.json", server.JOBS_FILE)
t("and points somewhere temporary", "sos-test-jobs-" in str(server.JOBS_FILE))
# The real proof: journal now, with the empty _jobs that caused the loss, and
# confirm the real file is untouched.
_real_journal = _HERE / "jobs.json"
_before = _real_journal.read_bytes() if _real_journal.exists() else None
server._save()
t("calling _save() leaves the real journal byte-identical",
  (_real_journal.read_bytes() if _real_journal.exists() else None) == _before,
  "the test just overwrote the live job history")


# ── reels: auto-refresh of expiring video urls ────────────────────────────────
print("\nreels auto-refresh")
_now = 1_790_000_000_000
def _reel(deadline_ms):
    return {"videoUrl": "https://c/v.mp4?oe=%X" % (deadline_ms // 1000),
            "videoUrlExpiresAt": deadline_ms + 86_400_000}   # stored guess: a day late
t("a url whose oe= is within the hour is due, even if the stored deadline says fresh",
  server._reels_videos_due({"reels": [_reel(_now + 30 * 60_000)]}, _now))
t("urls all hours away are not due",
  not server._reels_videos_due({"reels": [_reel(_now + 5 * 3_600_000)]}, _now))
t("reels without a videoUrl, or an unreadable doc, never trigger",
  not server._reels_videos_due({"reels": [{"shortcode": "x"}]}, _now)
  and not server._reels_videos_due({}, _now))

_calls = []
_orig = (server.driver.read_reels_cloud, server._reels_harvest)
server.driver.read_reels_cloud = lambda: {"reels": [_reel(int(server.time.time() * 1000))]}
server._reels_harvest = lambda why: _calls.append(why) or True
try:
    server._reels_last_auto = server._reels_last_auto_check = 0.0
    server._reels_auto_tick()
    server._reels_last_auto_check = 0.0          # skip the 10-min check spacing
    server._reels_auto_tick()
    t("a due url triggers ONE harvest, and the 6h floor blocks a repeat",
      len(_calls) == 1,
      f"{len(_calls)} harvests — a reel whose extraction keeps failing would "
      "otherwise re-harvest the whole collection at every check")
    server._reels_harvest = lambda why: _calls.append(why) and False  # lock held
    _calls.clear(); server._reels_unfixable.clear()
    server._reels_last_auto = server._reels_last_auto_check = 0.0
    server._reels_auto_tick()
    t("a harvest locked out by a manual run is retried, not dropped",
      len(_calls) == 1 and server._reels_last_auto == 0.0)
    # A reel whose url is still dead after the harvest aimed at it must not
    # keep triggering harvests (two Boosts reels did exactly that, 2026-09-26).
    _dead = {"reels": [dict(_reel(_now - 86_400_000), shortcode="dead")]}
    server.driver.read_reels_cloud = lambda: _dead
    server._reels_harvest = lambda why: _calls.append(why) or True
    _calls.clear(); server._reels_unfixable.clear()
    server._reels_last_auto = server._reels_last_auto_check = 0.0
    server._reels_auto_tick()
    t("a url still dead after its harvest is marked unfixable",
      len(_calls) == 1 and "dead" in server._reels_unfixable)
    t("...and no longer makes a check due",
      not server._reels_videos_due(_dead, _now))
    t("a fixable reel expiring alongside it still does",
      server._reels_videos_due({"reels": _dead["reels"] + [
          dict(_reel(_now + 60_000), shortcode="ok")]}, _now))
finally:
    server.driver.read_reels_cloud, server._reels_harvest = _orig
    server._reels_last_auto = server._reels_last_auto_check = 0.0
    server._reels_unfixable.clear()


# ── Slides → PDF ──────────────────────────────────────────────────────────────
# PowerPoint is stubbed; UPLOADS points at a temp dir, never the real one.
print("\nslides → pdf: converted once, checked, never guessed")
_orig_up, _orig_export = server.UPLOADS, server._powerpoint_export
_tmp_up = Path(_tempfile.mkdtemp(prefix="sos-test-uploads-"))
server.UPLOADS = _tmp_up
_exports = []
try:
    def _fake_export(src, out):
        _exports.append(src)
        out.write_bytes(b"%PDF-1.7 fake")
    server._powerpoint_export = _fake_export
    p1 = server.convert_to_pdf(b"deck-bytes", "Ch 2 (part 1).pptx")
    t("a deck converts to a PDF under uploads/converted",
      p1.exists() and p1.parent == _tmp_up / "converted" and p1.read_bytes().startswith(b"%PDF-"))
    t("the source is stored under a safe name", _exports and " " not in _exports[0].name, _exports)
    p2 = server.convert_to_pdf(b"deck-bytes", "renamed.pptx")
    t("the same bytes again are a cache hit, not a second export",
      p2 == p1 and len(_exports) == 1, len(_exports))
    server.convert_to_pdf(b"other-deck", "x.pptx")
    t("different bytes convert again", len(_exports) == 2)

    server._powerpoint_export = lambda src, out: out.write_bytes(b"<html>nope")
    try:
        server.convert_to_pdf(b"bad-deck", "bad.pptx"); _err = None
    except server.ConvertError as e:
        _err = e
    t("output that is not a PDF is an error", _err is not None)
    _bad = server.hashlib.sha256(b"bad-deck").hexdigest()[:16]
    t("...and is not cached",
      not [p for p in (_tmp_up / "converted").iterdir() if p.name.startswith(_bad)])

    def _raise(src, out):
        raise server.ConvertError("PowerPoint is not installed on this PC")
    server._powerpoint_export = _raise
    try:
        server.convert_to_pdf(b"no-pp", "x.pptx"); _err = None
    except server.ConvertError as e:
        _err = e
    t("a missing PowerPoint surfaces as ConvertError", _err and "not installed" in str(_err))
finally:
    server.UPLOADS, server._powerpoint_export = _orig_up, _orig_export
    _shutil.rmtree(_tmp_up, ignore_errors=True)


# ── Word → PDF ────────────────────────────────────────────────────────────────
# Same route as slides; the extension picks the app. Both apps stubbed.
print("\nword → pdf: Word for documents, PowerPoint for decks")
_orig_up, _orig_pp, _orig_word = server.UPLOADS, server._powerpoint_export, server._word_export
_tmp_up = Path(_tempfile.mkdtemp(prefix="sos-test-uploads-"))
server.UPLOADS = _tmp_up
_by = []
try:
    def _fake(app):
        def f(src, out):
            _by.append((app, src.name))
            out.write_bytes(b"%PDF-1.7 fake")
        return f
    server._powerpoint_export, server._word_export = _fake("pp"), _fake("word")
    for i, n in enumerate(["Essay.docx", "old.doc", "notes.rtf", "lab.odt", "macro.docm"]):
        server.convert_to_pdf(f"doc-{i}".encode(), n)
    t("every Word format goes to Word", [a for a, _ in _by] == ["word"] * 5, _by)
    t("...keeping its own extension (never opened as a .pptx)",
      all(not s.endswith(".pptx") for _, s in _by), _by)
    _by.clear()
    server.convert_to_pdf(b"deck", "Ch 2.pptx")
    server.convert_to_pdf(b"noext", "lecture")
    t("decks, and names with no extension, still go to PowerPoint", [a for a, _ in _by] == ["pp", "pp"], _by)
    _by.clear()
    server.convert_to_pdf(b"doc-0", "Essay again.docx")
    t("the same document again is a cache hit", not _by, _by)

    def _no_word(src, out):
        raise server.ConvertError("Word is not installed on this PC")
    server._word_export = _no_word
    try:
        server.convert_to_pdf(b"no-word", "x.docx"); _err = None
    except server.ConvertError as e:
        _err = e
    t("a missing Word surfaces as ConvertError", _err and "Word is not installed" in str(_err))

    server._word_export = lambda src, out: out.write_bytes(b"PK\x03\x04 not a pdf")
    try:
        server.convert_to_pdf(b"bad-doc", "bad.docx"); _err = None
    except server.ConvertError as e:
        _err = e
    t("a Word export that is not a PDF is an error naming Word", _err and str(_err).startswith("Word"), _err)
finally:
    server.UPLOADS, server._powerpoint_export, server._word_export = _orig_up, _orig_pp, _orig_word
    _shutil.rmtree(_tmp_up, ignore_errors=True)


print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
