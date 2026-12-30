"""StudyOS local browser bridge.

Runs Claude asks through the logged-in browser (driver.py) for StudyOS's
"Claude Paid (browser)" AI provider (js/modules/ai.js), plus the PC-side helpers
StudyOS and TaskHub need:

  POST   /api/ai/jobs           create an ask -> { ok, job }
  GET    /api/ai/jobs/<id>      one job
  POST   /api/convert/pdf       a slide deck or Word file -> its PDF
  POST   /api/d2l/*             D2L course sync (d2l.py, d2l_detail.py; origin-gated)
  POST   /api/assign/*          Assignment prep's folders in Documents\\StudyOS (workspace.py, origin-gated)
  GET    /health
  GET    /api/apps          Veda's PC apps for TaskHub AI prep (origin-gated, see launcher.py)
  POST   /api/launch        open a prep kit's apps + sites  (origin-gated)
  POST   /api/close         close her apps by id, gracefully unless force  (origin-gated, Neo)
  GET    /api/running       which of her apps are open now  (origin-gated, Neo)
  POST   /api/clip-images   a Notebook page's images -> files' paths, for Copy all (origin-gated, clip_images.py)

── WHY A SEPARATE PROCESS AND NOT THE WORKER ─────────────────────────────────
A Cloudflare Worker cannot drive a browser. The whole point of the browser route
is that it runs where the logged-in Chrome profile lives, which is this machine.
That is also this bridge's one real limitation: it is reachable from StudyOS in
a browser ON THIS PC, not from the phone.

── JOBS OUTLIVE THE PAGE, NOT THE PROCESS ────────────────────────────────────
Jobs run on a background thread and are journaled to jobs.json after every
state change, so closing the StudyOS tab does not touch them and a crash does
not lose history. They do NOT survive this process being killed mid-run: such a
job is marked 'interrupted' on the next start rather than left claiming to be
running, because a job stuck at "running" forever is worse than one that says
it died.

── CONCURRENCY ───────────────────────────────────────────────────────────────
One job at a time, by design. Each job drives a real browser profile, and two
jobs sharing one profile fight over the same Chrome instance — the exact
"Opening in existing browser session" failure seen during development.

Run:  python server.py            (or: python server.py --port 8781)
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import clip_images
import driver
import launcher

HERE = Path(__file__).resolve().parent
JOBS_FILE = HERE / "jobs.json"
UPLOADS = HERE / "uploads"

MAX_ATTEMPTS = 2          # a browser run is slow; don't grind on a broken one

# One shape of job: `ask`, ONE Claude ask in a fresh chat with the source
# attached, the raw answer text back. ai.js parses and validates the answer
# itself, the same code path as every API provider. Jobs of the retired modes
# still in jobs.json (rewrite, notebooklm, kit) fail instead of running.
MODES = ("ask",)

# Retryable = "the identical run again might just work".
#
# Deliberately NOT retryable:
#   needs_login / bot_challenge / rate_limited
#       THE ETHICAL STOP. Retrying one of these is precisely the bypass this
#       tool refuses to perform. Pinned by test_server.py.
#   bad_input
#       The source file is gone. Running again will not bring it back.
RETRYABLE_KINDS = {"empty_answer", "unexpected"}


def is_retryable(kind: str, job: dict) -> bool:
    """Whether a failure of `kind` on `job` is worth another attempt."""
    return kind in RETRYABLE_KINDS


# ── Slides / Word → PDF ───────────────────────────────────────────────────────
# StudyOS's AI reads PDFs only. A .pptx reaches it as the PDF PowerPoint
# exports, a .docx as the PDF Word exports — the real pages, figures and all.
# Content-addressed: the same file is converted once, ever.
CONVERT_TIMEOUT = 180
WORD_EXT = re.compile(r"\.(docx?|docm|rtf|odt)$", re.I)
SLIDES_EXT = re.compile(r"\.(pptx?|ppsx?)$", re.I)


class ConvertError(Exception):
    pass


_convert_lock = threading.Lock()     # one Office export at a time


def _ps_quote(p: Path) -> str:
    return "'" + str(p).replace("'", "''") + "'"


def _powerpoint_export(src: Path, out: Path) -> None:
    """PowerPoint (COM, via PowerShell) saves `src` as a PDF at `out`.

    Quits PowerPoint only if this call started it: a deck she has open stays
    open."""
    script = (
        "$ErrorActionPreference = 'Stop'; "
        "$was = @(Get-Process POWERPNT -ErrorAction SilentlyContinue).Count; "
        "try { $pp = New-Object -ComObject PowerPoint.Application } "
        "catch { Write-Output 'NO_POWERPOINT'; exit 3 }; "
        # Open(FileName, ReadOnly=msoTrue, Untitled=msoFalse, WithWindow=msoFalse)
        f"$p = $pp.Presentations.Open({_ps_quote(src)}, -1, 0, 0); "
        "try { "
        f"  $p.SaveAs({_ps_quote(out)}, 32) "          # 32 = ppSaveAsPDF
        "} finally { $p.Close() }; "
        "if ($was -eq 0 -and $pp.Presentations.Count -eq 0) { $pp.Quit() }; "
        "Write-Output 'ok'"
    )
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                           capture_output=True, text=True, timeout=CONVERT_TIMEOUT,
                           creationflags=flags)
    except subprocess.TimeoutExpired:
        raise ConvertError(f"PowerPoint took over {CONVERT_TIMEOUT}s to export the slides")
    except FileNotFoundError:
        raise ConvertError("PowerShell is not available on this PC")
    said = ((r.stdout or "") + (r.stderr or "")).strip()
    if "NO_POWERPOINT" in said:
        raise ConvertError("PowerPoint is not installed on this PC, so its slides cannot be "
                           "turned into a PDF. Export the deck to PDF yourself and upload that.")
    if r.returncode != 0:
        raise ConvertError("PowerPoint could not export the slides: " + said[-400:])


def _word_export(src: Path, out: Path) -> None:
    """Word (COM, via PowerShell) exports `src` as a PDF at `out`.

    Opened read-only with no conversion prompt and closed without saving.
    Unlike PowerPoint, COM gives Word its OWN hidden instance (/Automation)
    even when she has Word open, so "was Word already running" is the wrong
    test: it left one hidden WINWORD.EXE behind per conversion. Quit when
    THIS instance holds no documents — hers live in her own instance."""
    script = (
        "$ErrorActionPreference = 'Stop'; "
        "try { $w = New-Object -ComObject Word.Application } "
        "catch { Write-Output 'NO_WORD'; exit 3 }; "
        "$w.Visible = $false; $w.DisplayAlerts = 0; "
        # Open(FileName, ConfirmConversions=False, ReadOnly=True, AddToRecentFiles=False)
        f"$d = $w.Documents.Open({_ps_quote(src)}, $false, $true, $false); "
        "try { "
        f"  $d.ExportAsFixedFormat({_ps_quote(out)}, 17) "   # 17 = wdExportFormatPDF
        "} finally { $d.Close(0) }; "                         # 0 = wdDoNotSaveChanges
        "if ($w.Documents.Count -eq 0) { $w.Quit() }; "      # Quit(0) is a by-ref arg in PS: errors
        "Write-Output 'ok'"
    )
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                           capture_output=True, text=True, timeout=CONVERT_TIMEOUT,
                           creationflags=flags)
    except subprocess.TimeoutExpired:
        raise ConvertError(f"Word took over {CONVERT_TIMEOUT}s to export the document")
    except FileNotFoundError:
        raise ConvertError("PowerShell is not available on this PC")
    said = ((r.stdout or "") + (r.stderr or "")).strip()
    if "NO_WORD" in said:
        raise ConvertError("Word is not installed on this PC, so this document cannot be "
                           "turned into a PDF. Export it to PDF yourself and upload that.")
    if r.returncode != 0:
        raise ConvertError("Word could not export the document: " + said[-400:])


def convert_to_pdf(raw: bytes, name: str) -> Path:
    """The PDF of a slide deck's or Word document's bytes, converting only on
    a cache miss. The extension picks the app: Word for .docx/.doc/.docm/.rtf/
    .odt, PowerPoint for everything else (a name with no extension was always
    a deck)."""
    digest = hashlib.sha256(raw).hexdigest()[:16]
    out_dir = UPLOADS / "converted"
    out = out_dir / f"{digest}.pdf"
    with _convert_lock:
        if out.exists() and out.stat().st_size > 0:
            return out
        out_dir.mkdir(parents=True, exist_ok=True)
        safe = re.sub(r"[^\w.\-]", "_", name or "slides.pptx")
        word = bool(WORD_EXT.search(safe))
        if not word and not SLIDES_EXT.search(safe):
            safe += ".pptx"
        src = UPLOADS / f"{digest}-{safe}"
        if not src.exists() or src.stat().st_size != len(raw):
            src.write_bytes(raw)
        tmp = out_dir / f"{digest}.part.pdf"
        tmp.unlink(missing_ok=True)
        (_word_export if word else _powerpoint_export)(src, tmp)
        # Checked, not assumed: a PDF, and not an empty one.
        try:
            head = tmp.read_bytes()[:5] if tmp.exists() else b""
        except OSError:
            head = b""
        if head != b"%PDF-":
            tmp.unlink(missing_ok=True)
            raise ConvertError(("Word" if word else "PowerPoint") + " did not produce a PDF")
        tmp.replace(out)
        return out


_jobs: dict[str, dict] = {}
_lock = threading.Lock()
_queue: list[str] = []
_worker_started = False


# ── Persistence ───────────────────────────────────────────────────────────────
def _save():
    """Journal after every state change. Called with _lock held."""
    try:
        JOBS_FILE.write_text(json.dumps(_jobs, ensure_ascii=False), encoding="utf-8")
    except Exception as e:
        print(f"[bridge] could not journal jobs: {e}")


def _load():
    global _jobs
    if not JOBS_FILE.exists():
        return
    try:
        _jobs = json.loads(JOBS_FILE.read_text(encoding="utf-8"))
    except Exception:
        _jobs = {}
        return
    # A job marked 'running' cannot still be running — this process just
    # started. Saying so beats leaving it claiming progress forever.
    for j in _jobs.values():
        if j.get("status") in ("running", "queued"):
            j["status"] = "interrupted"
            j["error"] = "the bridge restarted while this job was in flight"
    _save()


# ── The runner ────────────────────────────────────────────────────────────────
def _run_job(job_id: str):
    with _lock:
        job = _jobs.get(job_id)
        if not job or job["status"] in ("done", "canceled"):
            return
        job["status"] = "running"
        job["startedAt"] = job.get("startedAt") or int(time.time() * 1000)
        job["attempts"] = job.get("attempts", 0) + 1
        _save()

    # A job from a retired mode (rewrite, notebooklm, kit, grade: they still
    # sit in jobs.json) must never run, or Retry would spend a Claude message
    # nobody asked for. An absent mode was the old rewrite default.
    mode = job.get("mode") or "rewrite"
    if mode not in MODES:
        _fail(job, f"mode {mode!r} is no longer supported", retryable=False)
        return

    try:
        _run_ask_job(job)
    except driver.DriverError as e:
        _fail(job, e.message, retryable=is_retryable(e.kind, job))
    except Exception as e:
        _fail(job, str(e)[:400], retryable=True)


def _run_ask_job(job: dict):
    """One fresh-chat ask; the answer text is the result.

    EVERY ask is a new chat (driver.cmd_ask opens claude.ai/new each time), so
    the source is attached to this one ask whenever the job carries it. A
    repair ask arrives with no file on purpose: it carries the broken text in
    its prompt instead.
    """
    attach = ([job["filePath"]]
              if job.get("filePath") and Path(job["filePath"]).exists() else None)
    if job.get("filePath") and not attach:
        raise driver.DriverError("bad_input", "the source PDF is no longer on disk")

    args = argparse.Namespace(
        site=job.get("site") or "claude",
        prompt=job["prompt"],
        prompt_file=None,
        attach=attach,
        headful=False,
    )
    out = asyncio.run(driver.cmd_ask(args))
    text = out.get("text") or ""
    if not text.strip():
        raise driver.DriverError("empty_answer", "Claude returned an empty answer")

    with _lock:
        job["status"] = "done"
        job["progress"] = 100
        job["finishedAt"] = int(time.time() * 1000)
        job["result"] = text
        job["lowConfidence"] = not out.get("clean")
        _save()


def _fail(job: dict, message: str, *, retryable: bool):
    with _lock:
        can_retry = retryable and job.get("attempts", 0) < MAX_ATTEMPTS
        job["status"] = "queued" if can_retry else "error"
        job["error"] = message
        _save()
        if can_retry:
            _queue.append(job["id"])


def _worker_loop():
    while True:
        job_id = None
        with _lock:
            if _queue:
                job_id = _queue.pop(0)
        if job_id:
            try:
                _run_job(job_id)
            except Exception as e:
                print(f"[bridge] job {job_id} crashed: {e}")
        else:
            time.sleep(1)


def _ensure_worker():
    global _worker_started
    if not _worker_started:
        threading.Thread(target=_worker_loop, daemon=True).start()
        _worker_started = True


# ── Reels: one-click refresh from the widget ──────────────────────────────────
# The widget cannot scrape Instagram itself — only this PC has the logged-in
# session — so a click there just writes a timestamp into the synced
# dashboards/veda_reels_cfg doc. This loop is the other half: it polls that
# same doc (via the Worker's existing read-only /reels-cfg route, the one
# read_reels_cfg() already uses for watch-position lookups) and, on a new
# request, runs a real harvest in-process. No subprocess: this module already
# imports driver, so it calls straight into cmd_reels.
REELS_WATCH_POLL_S = 12
REELS_WATCH_COLLECTION = "boosts"
# Generous enough to cover Boosts entirely (57 reels at the time of writing).
# Only reels MISSING a still-fresh url cost a visit, so a routine refresh
# spends nothing here — the cap only bites the first run after an expiry.
REELS_WATCH_VIDEO_BATCH = 120
_reels_watch_started = False
_reels_last_seen_refresh = 0

# ── Auto-refresh of expiring video urls ──
# IG's signed mp4 urls die within ~a day (each url's oe=), and a reel with a
# dead one falls back to the IG embed: a play button, "Watch on Instagram", the
# likes row — the noise the widget exists to avoid, and no autoplay. So the
# bridge re-harvests on its own when the FIRST url is about to die, re-extracting
# every url due within driver.REELS_VIDEO_REEXTRACT_AHEAD_MS in the same run.
# Chosen 2026-09-26 over storing the mp4s (it costs IG visits, not shared KV
# space). It only runs while this PC is on: a reel whose url expired while the
# PC was off is refreshed on the first check after the bridge starts.
REELS_AUTO_CHECK_S = 10 * 60          # reads the whole doc, so not every 12s tick
REELS_AUTO_AHEAD_MS = 60 * 60 * 1000  # trigger when the earliest url is this close
# Floor between AUTOMATIC harvests. A reel whose extraction keeps failing keeps
# its dead url, so without this it would re-trigger a full harvest every check.
REELS_AUTO_MIN_GAP_S = 6 * 60 * 60
_reels_last_auto = 0.0
_reels_last_auto_check = 0.0
# Shortcodes an auto harvest ran for and could NOT fix. Measured 2026-09-26:
# two Boosts reels have come back with no url on every run for days, so their
# dead deadline would make every check "due" — a full harvest every 6h,
# forever, for nothing. They stop counting until the bridge restarts (one
# retry per restart). A manual refresh still covers them.
_reels_unfixable: set = set()


def _reels_harvest(why: str) -> bool:
    """One Boosts harvest in-process. False only when another run holds the
    lock, so the caller can try again next tick instead of dropping it."""
    args = argparse.Namespace(
        site="instagram", user="", collection=REELS_WATCH_COLLECTION,
        headful=False, dry_run=False, collections=False, probe=False,
        # Cover the whole collection, so no reel is left on the iframe
        # fallback (which cannot autoplay and shows Instagram's own
        # "Watch on Instagram" overlay). Boosts is small enough that this
        # is a few minutes; the CLI default stays tuned for big ones.
        videos=REELS_WATCH_VIDEO_BATCH,
    )
    try:
        out = asyncio.run(driver.cmd_reels(args))
        print(f"[reels-watch] {why}: harvested {REELS_WATCH_COLLECTION}: {out}")
    except driver.DriverError as e:
        if e.kind == "already_running":
            # A manual `driver.py reels` is already mid-run on this PC.
            return False
        print(f"[reels-watch] {why}: harvest failed: {e.kind}: {e.message}")
    except Exception as e:
        print(f"[reels-watch] {why}: harvest crashed: {e}")
    return True


def _reels_due_codes(doc: dict, now_ms: int, horizon_ms: int) -> set:
    """Shortcodes whose stored video url dies before now + horizon."""
    out = set()
    for r in doc.get("reels") or []:
        d = driver.reel_video_deadline(r, now_ms)
        if d and d < now_ms + horizon_ms:
            out.add(r.get("shortcode"))
    return out


def _reels_videos_due(doc: dict, now_ms: int) -> bool:
    """True when some stored video url, not already known to be unfixable,
    dies within REELS_AUTO_AHEAD_MS."""
    return bool(_reels_due_codes(doc, now_ms, REELS_AUTO_AHEAD_MS)
                - _reels_unfixable)


def _reels_auto_tick():
    global _reels_last_auto, _reels_last_auto_check
    now = time.time()
    if now - _reels_last_auto_check < REELS_AUTO_CHECK_S:
        return
    _reels_last_auto_check = now
    if now - _reels_last_auto < REELS_AUTO_MIN_GAP_S:
        return
    doc = driver.read_reels_cloud()        # {} when unreachable: nothing due
    if not _reels_videos_due(doc, int(now * 1000)):
        return
    _reels_last_auto = now
    if not _reels_harvest("video urls expiring"):
        _reels_last_auto = 0.0             # locked out: retry at the next check
        return
    # Whatever is STILL dead after a harvest aimed at it was not fixable.
    now_ms = int(time.time() * 1000)
    _reels_unfixable.update(
        _reels_due_codes(driver.read_reels_cloud(), now_ms, 0))


def _reels_watch_loop():
    global _reels_last_seen_refresh
    while True:
        time.sleep(REELS_WATCH_POLL_S)
        try:
            _reels_auto_tick()
        except Exception as e:
            print(f"[reels-watch] auto-refresh check failed: {e}")
        try:
            cfg = driver.read_reels_cfg()
        except Exception as e:
            print(f"[reels-watch] cfg read failed: {e}")
            continue
        requested = cfg.get("refreshRequestedAt") or 0
        if not requested or requested <= _reels_last_seen_refresh:
            continue
        # Mark it seen before running: a harvest can take minutes, and a
        # second poll tick landing mid-run must not queue a repeat of the
        # same request once the lock below clears.
        _reels_last_seen_refresh = requested
        # _reels_last_seen_refresh lives in memory, so after every bridge
        # restart the LAST request ever made looks new — and re-harvested an
        # already-answered one: extra automated visits to a personal IG
        # account for nothing. Every harvest publishes a fresh savedAt, so a
        # request older than the published doc has been answered. A failed
        # read ({}) falls through to harvesting, the safe direction.
        if requested <= (driver.read_reels_cloud().get("savedAt") or 0):
            continue
        if not _reels_harvest("refresh requested"):
            # Un-mark it seen so the NEXT tick tries again once that run
            # releases the lock, instead of dropping this request.
            _reels_last_seen_refresh = 0


def _ensure_reels_watcher():
    global _reels_watch_started
    if not _reels_watch_started:
        threading.Thread(target=_reels_watch_loop, daemon=True).start()
        _reels_watch_started = True


# ── HTTP ──────────────────────────────────────────────────────────────────────
# ── Brightspace deadlines (d2l.py) ───────────────────────────────────────────
# StudyOS asks for each course's own deadlines to check its calendar import
# against. One result is kept for D2L_CACHE_S per (host, courses), so several
# tabs and reloads cost one Chrome run, not one each.
D2L_ORIGINS = {
    "https://tradeboard.vedapatel05.workers.dev",   # StudyOS (V1/workers/site)
    "https://anthonyn99.github.io",
}
D2L_CACHE_S = 6 * 3600
_d2l_cache: dict = {}
_d2l_content_cache: dict = {}        # same rule for the course files list
_d2l_lock = threading.Lock()


def d2l_origin_allowed(origin: str | None) -> bool:
    o = (origin or "").strip().rstrip("/").lower()
    if o in D2L_ORIGINS:
        return True
    pu = urlparse(o)
    return pu.scheme in ("http", "https") and pu.hostname in ("localhost", "127.0.0.1") and not pu.path


def _d2l_signed(host: str, run) -> dict:
    """run() once; if Brightspace is signed out, sign in with the saved login
    (at most once per 6 h, see d2l.auto_login) and run() once more."""
    import d2l
    out = run()
    if not out.get("ok") and out.get("kind") == "signin_needed":
        st = d2l.login_status(host)
        if st.get("bad"):
            out = {**out, "kind": "login_bad"}
        elif st.get("saved"):
            al = asyncio.run(d2l.auto_login(host))
            out = run() if al.get("ok") else {**out, "autoLogin": al.get("kind")}
            if al.get("kind") == "login_bad":
                out = {**out, "kind": "login_bad"}
    return out


# ── Brightspace course files (d2l.list_content / fetch_files) ────────────────
# StudyOS (js/d2l-files.js) lists a course's files, then asks for a batch:
# the bridge downloads them into STAGING (its own gitignored folder, never
# Downloads), turns slides and Word files into PDFs, and StudyOS collects each
# with GET /api/d2l/staged/<token>/<i>. A served file is deleted at once; a
# batch nobody collects is swept after STAGE_TTL_S, and the folder is emptied
# when the bridge starts.
STAGING = UPLOADS / "d2l-staging"
STAGE_TTL_S = 3600
_staged: dict = {}                   # token -> {"at": t, "items": {i: {...}}}
_staged_lock = threading.Lock()


def _sweep_staging(everything: bool = False) -> None:
    with _staged_lock:
        now = time.time()
        for tok in [k for k, v in _staged.items() if everything or now - v["at"] > STAGE_TTL_S]:
            shutil.rmtree(STAGING / tok, ignore_errors=True)
            _staged.pop(tok, None)
        if everything:
            shutil.rmtree(STAGING, ignore_errors=True)


def _pdf_of(path: Path, name: str) -> bytes:
    """A slide deck's or Word file's PDF, leaving nothing behind: the
    converter's copies are removed unless they were already cached."""
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()[:16]
    out = UPLOADS / "converted" / f"{digest}.pdf"
    had = out.exists()
    pdf = convert_to_pdf(raw, name)
    try:
        return pdf.read_bytes()
    finally:
        if not had:
            out.unlink(missing_ok=True)
            for src in UPLOADS.glob(f"{digest}-*"):
                src.unlink(missing_ok=True)


def _d2l_files(body: dict) -> dict:
    import d2l
    host = d2l.check_host(body.get("host", ""))
    ou = d2l.check_ous([body.get("ou")])[0]
    _sweep_staging()
    tok = uuid.uuid4().hex
    dest = STAGING / tok
    res = _d2l_signed(host, lambda: asyncio.run(d2l.fetch_files(host, ou, body.get("files") or [], dest)))
    if not res.get("ok"):
        shutil.rmtree(dest, ignore_errors=True)
        return res
    items, listed = {}, []
    for i, f in enumerate(res.get("files") or []):
        if f.get("error"):
            listed.append({"topicId": f["topicId"], "error": f["error"]})
            continue
        path, name = Path(f["path"]), f["name"]
        try:
            if d2l.FILE_KINDS.get(path.suffix.lower()) == "office":
                data = _pdf_of(path, name)
                path.unlink(missing_ok=True)
                path = path.with_suffix(".pdf")
                path.write_bytes(data)
                name = re.sub(r"\.\w+$", "", name) + ".pdf"
        except (ConvertError, OSError) as e:
            path.unlink(missing_ok=True)
            listed.append({"topicId": f["topicId"], "error": str(e)[:300]})
            continue
        items[i] = {"path": path, "name": name}
        listed.append({"topicId": f["topicId"], "i": i, "name": name, "size": path.stat().st_size,
                       "mime": "application/pdf"})
    if items:
        with _staged_lock:
            _staged[tok] = {"at": time.time(), "items": items}
    else:
        shutil.rmtree(dest, ignore_errors=True)
    return {"ok": True, "token": tok, "files": listed}


def _take_staged(tok: str, i: int):
    """(bytes, name) of one staged file, removed as it is handed over."""
    with _staged_lock:
        batch = _staged.get(tok)
        item = batch and batch["items"].pop(i, None)
        if batch is not None and not batch["items"]:
            _staged.pop(tok, None)
    if not item:
        return None
    try:
        data = item["path"].read_bytes()
    except OSError:
        return None
    finally:
        item["path"].unlink(missing_ok=True)
        if tok not in _staged:
            shutil.rmtree(STAGING / tok, ignore_errors=True)
    return data, item["name"]


_d2l_detail_cache: dict = {}         # same rule for Assignment prep's detail read


def _d2l_run(action: str, body: dict) -> dict:
    import d2l                       # playwright import stays off the startup path
    try:
        if action == "files":
            with _d2l_lock:              # queue behind a running check, not fail
                return _d2l_files(body)
        if action == "detail":
            # Assignment prep (js/modules/assignment-prep.js): the graded items
            # due soon, with their files and submission state. d2l_detail.py.
            import d2l_detail
            host = d2l.check_host(body.get("host", ""))
            ous = d2l.check_ous(body.get("ous"))
            ids = sorted(d2l_detail._wanted(body.get("ids")))
            key = "detail|" + host + "|" + ",".join(sorted(ous)) + "|" + ",".join(ids)
            with _d2l_lock:
                hit = _d2l_detail_cache.get(key)
                if hit and not body.get("force") and time.time() - hit[0] < D2L_CACHE_S:
                    return {**hit[1], "cached": True}
                out = _d2l_signed(host, lambda: asyncio.run(d2l_detail.detail(host, ous, ids)))
                if out.get("ok"):
                    _d2l_detail_cache.clear()
                    _d2l_detail_cache[key] = (time.time(), out)
                return out
        if action == "content":
            host = d2l.check_host(body.get("host", ""))
            ous = d2l.check_ous(body.get("ous"))
            key = "content|" + host + "|" + ",".join(sorted(ous))
            with _d2l_lock:
                hit = _d2l_content_cache.get(key)
                if hit and not body.get("force") and time.time() - hit[0] < D2L_CACHE_S:
                    return {**hit[1], "cached": True}
                out = _d2l_signed(host, lambda: asyncio.run(d2l.list_content(host, ous)))
                if out.get("ok"):
                    _d2l_content_cache.clear()
                    _d2l_content_cache[key] = (time.time(), out)
                return out
        if action == "credentials":
            # The saved D2L sign-in (Windows Credential Manager). Replies never
            # carry the password; see d2l.login_status.
            op = body.get("op")
            host = body.get("host", "")
            if op == "save":
                return d2l.save_login(host, body.get("email", ""), body.get("password", ""))
            if op == "forget":
                return d2l.forget_login(host)
            return d2l.login_status(host)
        if action == "login":
            with _d2l_lock:
                _d2l_cache.clear()
                st = d2l.login_status(body.get("host", ""))
                if st.get("saved") and not st.get("bad"):
                    # Saved login: the number-match code goes to her phone.
                    return asyncio.run(d2l.auto_login(body.get("host", ""), force=True))
                return asyncio.run(d2l.login(body.get("host", "")))
        host = d2l.check_host(body.get("host", ""))
        ous = d2l.check_ous(body.get("ous"))
        key = host + "|" + ",".join(sorted(ous))
        with _d2l_lock:
            hit = _d2l_cache.get(key)
            if hit and not body.get("force") and time.time() - hit[0] < D2L_CACHE_S:
                return {**hit[1], "cached": True}
            out = _d2l_signed(host, lambda: asyncio.run(d2l.verify(host, ous)))
            if out.get("ok"):
                _d2l_cache.clear()           # one entry: the cache never grows
                _d2l_cache[key] = (time.time(), out)
            return out
    except driver.DriverError as e:
        return {"ok": False, "kind": e.kind, "error": e.message}
    except Exception as e:                   # noqa: BLE001
        return {"ok": False, "kind": "unexpected", "error": str(e)[:300]}


# ── Assignment prep's folder on this PC (workspace.py) ───────────────────────
# One folder per graded item in Documents\StudyOS. The instructor's files are
# downloaded only when new or changed on D2L (from-d2l\.studyos.json), and
# her own files are never touched; see workspace.py.
ASSIGN_STAGING = UPLOADS / "assign-staging"
FOLDER_ROLES = ("spec", "starter", "other")


def _assign_workspace(body: dict) -> dict:
    import d2l
    import d2l_detail
    import workspace
    host = d2l.check_host(body.get("host", ""))
    ou = d2l.check_ous([body.get("ou")])[0]
    item = body.get("item") if isinstance(body.get("item"), dict) else {}
    m = re.fullmatch(r"(db|qi|tp)(\d{1,12})", str(item.get("id", "")))
    if not m:
        return {"ok": False, "kind": "bad_input", "error": "bad item id"}
    dest = workspace.folder_for(str(body.get("className") or ""), str(item.get("title") or ""))
    state = workspace.read_state(dest)
    d2l_dir = dest / "from-d2l"
    topics = []
    for s in item.get("sources") or []:
        if not isinstance(s, dict) or s.get("role") not in FOLDER_ROLES:
            continue
        if not re.fullmatch(r"\d{1,12}", str(s.get("topicId", ""))):
            continue
        name = d2l._safe_name(str(s.get("title") or "file"), str(s.get("ext") or "").lower())
        if state.get("t" + str(s["topicId"])) == s.get("modified") and (d2l_dir / workspace.safe_part(name, "file")).exists():
            continue                     # unchanged on D2L, already here
        topics.append(s)
    atts = []
    if m.group(1) == "db":
        atts = [a for a in (item.get("attachments") or []) if isinstance(a, dict)
                and re.fullmatch(r"\d{1,12}", str(a.get("fileId", ""))) and ("a" + str(a["fileId"])) not in state]
    stage = ASSIGN_STAGING / uuid.uuid4().hex
    files, res = [], {}
    try:
        if topics or atts:
            res = _d2l_signed(host, lambda: asyncio.run(d2l_detail.fetch_for_workspace(
                host, ou, topics, atts, m.group(2) if m.group(1) == "db" else None, stage)))
            if not res.get("ok"):
                return res
            files = [f for f in res.get("files") or [] if f.get("path")]
            for s in topics:
                state["t" + str(s["topicId"])] = s.get("modified")
            for a in atts:
                state["a" + str(a["fileId"])] = 1
        out = workspace.write_workspace(dest, str(body.get("brief") or ""), str(body.get("claude") or ""), files)
        if out.get("ok"):
            workspace.write_state(dest, state)
            out["errors"] = [f"{f['name']}: {f['error']}" for f in res.get("files") or [] if f.get("error")][:10]
            if body.get("open") in ("code", "explorer"):
                out["opened"] = workspace.open_folder(dest, body["open"]).get("opened")
        return out
    finally:
        shutil.rmtree(stage, ignore_errors=True)


def _assign_run(action: str, body: dict) -> dict:
    import workspace
    try:
        if action == "workspace":
            with _d2l_lock:              # it may drive the D2L profile
                return _assign_workspace(body)
        dest = workspace.inside_root(body.get("path"))
        if not dest:
            return {"ok": False, "kind": "bad_input", "error": "that folder is outside Documents\\StudyOS"}
        if action == "open":
            return workspace.open_folder(dest, "explorer" if body.get("app") == "explorer" else "code")
        if action == "draft":
            return workspace.draft_files(dest)
        return {"ok": False, "error": "unknown action"}
    except driver.DriverError as e:
        return {"ok": False, "kind": e.kind, "error": e.message}
    except Exception as e:                   # noqa: BLE001
        return {"ok": False, "kind": "unexpected", "error": str(e)[:300]}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *a):
        pass                                    # keep the console readable

    def _send(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        # StudyOS is served from a file:// page or a workers.dev origin, so the
        # bridge must allow cross-origin reads. It binds to 127.0.0.1 only, so
        # nothing off this machine can reach it regardless.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Firebase-AppCheck")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, data: bytes, ctype: str, filename: str = ""):
        """Raw-body twin of _send(), for PDFs."""
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if filename:
            self.send_header("Content-Disposition",
                             f'inline; filename="{filename}"')
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Firebase-AppCheck")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self._send({}, 204)

    def do_GET(self):
        p = urlparse(self.path).path
        if p == "/health":
            return self._send({"ok": True, "bridge": "sos-browser",
                               "driver": True, "jobs": len(_jobs),
                               "modes": list(MODES), "convert": True})
        if p == "/api/apps":
            if not launcher.origin_allowed(self.headers.get("Origin")):
                launcher.log("apps-refused", self.headers.get("Origin"), None)
                return self._send({"ok": False, "error": "origin not allowed"}, 403)
            listed = launcher.public_list()
            launcher.log("apps", self.headers.get("Origin"), len(listed))
            return self._send({"ok": True, "apps": listed})
        if p == "/api/running":
            # Which of her apps are open now (Neo: "what's open?", "close all but Spotify").
            if not launcher.origin_allowed(self.headers.get("Origin")):
                launcher.log("running-refused", self.headers.get("Origin"), None)
                return self._send({"ok": False, "error": "origin not allowed"}, 403)
            return self._send({"ok": True, "running": launcher.running()})
        m = re.match(r"^/api/d2l/staged/([0-9a-f]{32})/(\d{1,3})$", p)
        if m:
            # One D2L course file, handed over once (see _d2l_files).
            if not d2l_origin_allowed(self.headers.get("Origin")):
                return self._send({"ok": False, "error": "origin not allowed"}, 403)
            got = _take_staged(m.group(1), int(m.group(2)))
            if not got:
                return self._send({"ok": False, "error": "not found"}, 404)
            return self._send_bytes(got[0], "application/pdf")

        m = re.match(r"^/api/ai/jobs/([\w.-]+)$", p)
        if m:
            with _lock:
                job = _jobs.get(m.group(1))
            return self._send({"ok": True, "job": job} if job
                              else {"ok": False, "error": "not found"}, 200 if job else 404)
        return self._send({"ok": False, "error": "not found"}, 404)

    def do_POST(self):
        p = urlparse(self.path).path
        length = int(self.headers.get("Content-Length") or 0)
        if p == "/api/clip-images":
            # Writes files on this PC, so only the sites that show a Notebook
            # may ask. Both checks come before the body is read.
            origin = self.headers.get("Origin")
            refused = (("origin not allowed", 403) if not (launcher.origin_allowed(origin) or d2l_origin_allowed(origin))
                       else ("too big", 413) if length > clip_images.MAX_BODY else None)
            if refused:
                self.close_connection = True     # the unread body must not become the next request
                return self._send({"ok": False, "error": refused[0]}, refused[1])
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw or b"{}")
        except Exception:
            return self._send({"ok": False, "error": "bad json"}, 400)

        if p == "/api/ai/jobs":
            return self._create(body)

        if p in ("/api/d2l/verify", "/api/d2l/login", "/api/d2l/credentials",
                 "/api/d2l/content", "/api/d2l/files", "/api/d2l/detail"):
            # Reads the student's courses, so only StudyOS may ask.
            if not d2l_origin_allowed(self.headers.get("Origin")):
                return self._send({"ok": False, "error": "origin not allowed"}, 403)
            if not isinstance(body, dict):
                return self._send({"ok": False, "error": "bad body"}, 400)
            return self._send(_d2l_run(p.rsplit("/", 1)[1], body))

        if p in ("/api/assign/workspace", "/api/assign/open", "/api/assign/draft"):
            # Writes and reads her folders in Documents\StudyOS: StudyOS only.
            if not d2l_origin_allowed(self.headers.get("Origin")):
                return self._send({"ok": False, "error": "origin not allowed"}, 403)
            if not isinstance(body, dict):
                return self._send({"ok": False, "error": "bad body"}, 400)
            return self._send(_assign_run(p.rsplit("/", 1)[1], body))

        if p == "/api/launch":
            # Opens programs on this PC, so unlike the job routes it answers
            # only TaskHub's own origin. See launcher.py.
            if not launcher.origin_allowed(self.headers.get("Origin")):
                launcher.log("launch-refused", self.headers.get("Origin"), None)
                return self._send({"ok": False, "error": "origin not allowed"}, 403)
            if not isinstance(body, dict):
                return self._send({"ok": False, "error": "bad body"}, 400)
            res = launcher.launch(body.get("apps"), body.get("urls"), focus=body.get("focus"))
            launcher.log("launch", self.headers.get("Origin"),
                         {"asked": {"apps": body.get("apps"), "urls": body.get("urls"),
                                    "focus": (str(body.get("focus"))[:80] if body.get("focus") else None)}, **res})
            return self._send(res)

        if p == "/api/close":
            # Closes programs on this PC, so like /api/launch it answers only
            # TaskHub's own origin. See launcher.close().
            if not launcher.origin_allowed(self.headers.get("Origin")):
                launcher.log("close-refused", self.headers.get("Origin"), None)
                return self._send({"ok": False, "error": "origin not allowed"}, 403)
            if not isinstance(body, dict):
                return self._send({"ok": False, "error": "bad body"}, 400)
            res = launcher.close(body.get("apps"), force=body.get("force") is True,
                                 allow_browser=body.get("browser") is True)
            launcher.log("close", self.headers.get("Origin"),
                         {"asked": {"apps": body.get("apps"), "force": body.get("force") is True}, **res})
            return self._send(res)

        if p == "/api/clip-images":
            return self._send(clip_images.save(body.get("images") if isinstance(body, dict) else None))

        if p == "/api/convert/pdf":
            return self._convert(body)

        return self._send({"ok": False, "error": "not found"}, 404)

    def _convert(self, body):
        """A slide deck or Word document (base64) → its PDF's bytes. See convert_to_pdf."""
        try:
            raw = base64.b64decode(body.get("fileB64") or "", validate=True)
        except Exception as e:
            return self._send({"ok": False, "error": f"bad file: {e}"}, 400)
        if not raw:
            return self._send({"ok": False, "error": "no file"}, 400)
        name = body.get("sourceName") or "slides.pptx"
        try:
            out = convert_to_pdf(raw, name)
            data = out.read_bytes()
        except ConvertError as e:
            return self._send({"ok": False, "error": str(e)}, 422)
        except OSError as e:
            return self._send({"ok": False, "error": f"could not convert: {e}"}, 500)
        pdf_name = re.sub(r"[^\w.\-]", "_", re.sub(r"\.\w+$", "", name)) + ".pdf"
        return self._send_bytes(data, "application/pdf", pdf_name)

    def _create(self, body):
        prompt = (body.get("prompt") or "").strip()
        if not prompt:
            return self._send({"ok": False, "error": "prompt required"}, 400)

        # Validated here rather than branched on later: a client typo should
        # fail at create time, not fall through to an unknown runner branch.
        mode = body.get("mode") or "ask"
        if mode not in MODES:
            return self._send({"ok": False,
                               "error": f"unknown mode {mode!r}; "
                                        f"expected one of {', '.join(MODES)}"}, 400)

        # Idempotency, matching the Worker: same file + prompt + version returns
        # the finished answer instead of re-running a slow browser ask.
        fp = (f"{body.get('fileId')}|{body.get('promptId')}"
              f"|{body.get('promptVersion', 1)}|{mode}")
        with _lock:
            for j in _jobs.values():
                if j.get("fingerprint") == fp and j.get("status") == "done":
                    return self._send({"ok": True, "cached": True, "job": j})

        file_path = None
        if body.get("fileB64"):
            UPLOADS.mkdir(parents=True, exist_ok=True)
            name = re.sub(r"[^\w.\-]", "_", body.get("sourceName") or "deck.pdf")
            try:
                raw = base64.b64decode(body["fileB64"])
            except Exception as e:
                return self._send({"ok": False, "error": f"bad attachment: {e}"}, 400)
            # Named by CONTENT, not a random id. Every ask is a fresh chat that
            # resends its PDF, and nothing ever deletes uploads — random names
            # stored one document once per ask.
            digest = hashlib.sha256(raw).hexdigest()[:16]
            file_path = UPLOADS / f"{digest}-{name}"
            try:
                if not file_path.exists() or file_path.stat().st_size != len(raw):
                    file_path.write_bytes(raw)
            except Exception as e:
                return self._send({"ok": False, "error": f"bad attachment: {e}"}, 400)

        job = {
            "id": "sb_" + uuid.uuid4().hex[:10],
            "fileId": body.get("fileId") or "",
            "sourceName": body.get("sourceName") or "",
            "promptId": body.get("promptId") or "inline",
            "promptVersion": body.get("promptVersion") or 1,
            "prompt": prompt,
            "classId": body.get("classId") or "",
            "mode": mode,
            "site": body.get("site") or "claude",
            "filePath": str(file_path) if file_path else "",
            "fingerprint": fp,
            "status": "queued", "progress": 0, "attempts": 0, "costUsd": 0,
            "createdAt": int(time.time() * 1000),
        }
        with _lock:
            _jobs[job["id"]] = job
            _queue.append(job["id"])
            _save()
        _ensure_worker()
        return self._send({"ok": True, "job": job})


# ── autostart ─────────────────────────────────────────────────────────────────
# The bridge is the one part of StudyOS that cannot be "just a page": the logged-in
# Chrome profile lives on this PC, so a browser tab can never start it. Having to
# run `python server.py` first would make the Claude browser provider the only
# thing in StudyOS with a manual step.
#
# So the bridge becomes a logon item. After this, opening StudyOS is enough.
#
# A STARTUP SHORTCUT, NOT A SCHEDULED TASK — the same decision, for the same
# reason, as `magi autostart` (see magi/cli/serve.py): Register-ScheduledTask
# needs elevation, and an autostart that prompts for admin to install is not an
# autostart. The Startup folder is per-user, needs no rights, and is somewhere
# you can see and delete by hand.
#
# pythonw.exe, not python.exe: a console window on every logon is exactly the
# thing this exists to remove.
SHORTCUT_NAME = "StudyOS Bridge.lnk"


def _startup_dir() -> Path:
    return (Path(os.environ["APPDATA"]) / "Microsoft" / "Windows"
            / "Start Menu" / "Programs" / "Startup")


def _healthy(port: int, timeout: float = 2.0) -> bool:
    """True when something is already answering /health on this port."""
    import urllib.request
    try:
        with urllib.request.urlopen(
                f"http://127.0.0.1:{port}/health", timeout=timeout) as r:
            return json.loads(r.read()).get("ok") is True
    except Exception:
        return False


def _pythonw() -> Path:
    """The windowless twin of the interpreter running this script."""
    exe = Path(sys.executable)
    cand = exe.with_name("pythonw.exe")
    return cand if cand.exists() else exe


def autostart(action: str, port: int) -> int:
    if os.name != "nt":
        print("  autostart is Windows-only (it writes a Startup-folder shortcut).")
        return 1

    lnk = _startup_dir() / SHORTCUT_NAME

    if action == "status":
        print()
        print(f"  startup shortcut: {'present' if lnk.exists() else 'not installed'}")
        print(f"  {lnk}")
        print(f"  bridge on 127.0.0.1:{port}: "
              f"{'up' if _healthy(port) else 'not responding'}")
        print()
        return 0

    if action == "off":
        try:
            lnk.unlink()
            print(f"\n  Removed {lnk.name} - the bridge no longer starts at logon.")
        except FileNotFoundError:
            print("\n  Nothing to remove; it was not installed.")
        print("  Any bridge already running is left alone.\n")
        return 0

    pyw = _pythonw()
    here = Path(__file__).resolve().parent
    lnk.parent.mkdir(parents=True, exist_ok=True)

    # Quoting: the repo path contains no quotes, but it may contain spaces, so
    # every path goes inside single quotes for PowerShell.
    script = (
        "$w = New-Object -ComObject WScript.Shell; "
        f"$s = $w.CreateShortcut('{lnk}'); "
        f"$s.TargetPath = '{pyw}'; "
        f"$s.Arguments = '\"{here / 'server.py'}\" --port {port}'; "
        f"$s.WorkingDirectory = '{here}'; "
        "$s.Description = 'StudyOS pipeline bridge'; "
        "$s.WindowStyle = 7; "
        "$s.Save(); "
        "if (Test-Path $s.FullName) { 'ok' } else { throw 'shortcut not written' }"
    )
    r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive",
                        "-Command", script], capture_output=True, text=True)
    out = (r.stdout or r.stderr).strip()
    # Checked, not assumed: a script that prints its own confirmation regardless
    # of what the cmdlet did reports success while silently failing.
    if r.returncode != 0 or "ok" not in out:
        print(f"\n  [X] could not write the shortcut:\n{out}\n")
        return 1

    print(f"\n  Installed {lnk.name} - the bridge now starts when you log in.")

    if _healthy(port):
        print(f"  Already running on 127.0.0.1:{port}.\n")
        return 0

    # Start it now rather than making you log out to see it work.
    print("  Starting it now...")
    subprocess.Popen([str(pyw), str(here / "server.py"), "--port", str(port)],
                     cwd=str(here))
    for _ in range(30):
        if _healthy(port, timeout=1):
            print(f"\n  The bridge is up on 127.0.0.1:{port}. Open StudyOS and")
            print("  press the lightning button - no terminal needed again.\n")
            return 0
        time.sleep(1)
    print("\n  [!] Installed, but it has not answered yet.")
    print(f"      Check `python server.py autostart status` in a moment.\n")
    return 0


def main():
    ap = argparse.ArgumentParser(description="StudyOS local pipeline bridge")
    ap.add_argument("--port", type=int, default=8781)
    sub = ap.add_subparsers(dest="cmd")
    a = sub.add_parser("autostart", help="run the bridge at logon")
    a.add_argument("action", nargs="?", default="on",
                   choices=["on", "off", "status"])
    args = ap.parse_args()

    if args.cmd == "autostart":
        raise SystemExit(autostart(args.action, args.port))

    # Refuse to start a second copy. Two bridges on one port means the newcomer
    # dies with a confusing bind error, and two driving one Chrome profile is the
    # "Opening in existing browser session" failure. Silent under pythonw, where
    # there is no console to read anyway.
    if _healthy(args.port, timeout=1):
        print(f"  A bridge is already running on 127.0.0.1:{args.port}. Nothing to do.")
        return

    _load()
    _sweep_staging(everything=True)      # D2L files a past run never handed over
    shutil.rmtree(ASSIGN_STAGING, ignore_errors=True)   # and a folder refresh that died midway
    _ensure_worker()
    _ensure_reels_watcher()
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"  StudyOS bridge on http://127.0.0.1:{args.port}")
    print(f"  Point config.cloudflare.ai.baseUrl at that, and set enabled: true.")
    print(f"  {len(_jobs)} job(s) in history. Ctrl+C to stop.\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n  stopped.")


if __name__ == "__main__":
    main()
