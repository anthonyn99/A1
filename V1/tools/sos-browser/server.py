"""StudyOS local pipeline bridge.

Serves the SAME /api/ai/* contract as workers/studyos-ai, but backed by the
browser driver instead of an API key. StudyOS's ⚡ Run button, Jobs panel and
auto-run all speak this shape already, so pointing config.cloudflare.ai.baseUrl
at http://127.0.0.1:8781 is the only client change needed.

  POST   /api/ai/jobs           create        -> { ok, job }
  GET    /api/ai/jobs           list recent
  GET    /api/ai/jobs/<id>      one job
  POST   /api/ai/jobs/<id>/retry
  DELETE /api/ai/jobs/<id>
  GET    /api/ai/budget         always $0 — a subscription, not per-token
  GET    /health
  GET    /api/apps          Veda's PC apps for TaskHub AI prep (origin-gated, see launcher.py)
  POST   /api/launch        open a prep kit's apps + sites  (origin-gated)
  POST   /api/close         close her apps by id, gracefully unless force  (origin-gated, Neo)
  GET    /api/running       which of her apps are open now  (origin-gated, Neo)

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

import driver
import launcher
import pdfrender
import tts

HERE = Path(__file__).resolve().parent
JOBS_FILE = HERE / "jobs.json"
UPLOADS = HERE / "uploads"
OUTPUTS = HERE / "outputs"

SLIDES_PER_CHUNK = 15
MAX_ATTEMPTS = 2          # a browser run is slow; don't grind on a broken one

# Two shapes of job, chosen per-job by the client.
#
#   rewrite     the original flow: Claude rewrites a deck slide by slide, and
#               pdfrender pairs each answer with the real slide image.
#   notebooklm  NotebookLM generates a NEW deck from the source and we catch
#               the download. No chunking, no coverage check, no layout stage.
#   ask         ONE Claude ask: the prompt, the source attached, the raw answer
#               text back. The topic breakdown drives it (js/modules/ai.js),
#               and parses/validates/repairs the answer ITSELF — the same code
#               path as every API provider — so this mode knows nothing about
#               lessons. No PDF is ever built from it.
#
# Absent `mode` means 'rewrite', so every job already in jobs.json keeps working
# with no migration.
MODES = ("rewrite", "notebooklm", "ask")

# Retryable = "the identical run again might just work".
#
# This table is the single most consequential judgment in the deck path. Every
# NotebookLM selector is an unverified guess, so selector misses will be common
# — and MAX_ATTEMPTS=2 on a non-retryable-in-practice failure means two browser
# launches and two artifact dumps to learn exactly what the first one said.
RETRYABLE_KINDS = {
    # rewrite path (unchanged behaviour)
    "slide_gap", "empty_answer", "unexpected",
    # deck path: transient, or the far side's own failure
    "nlm_generation_failed",    # NotebookLM's own failure badge; often transient
    "nlm_timeout",              # generation outran the deadline
    "nlm_source_timeout",       # ingest was slow; a second run often clears it
    "nlm_empty_download",       # zero bytes; a re-click usually works
    # Everything below is a DOWNLOAD-stage failure, which means generation
    # already succeeded and the deck is finished in its notebook. Since a job
    # that knows its notebookUrl retries via cmd_fetch (see
    # _run_notebooklm_job), retrying these costs no quota and no generation —
    # it just re-opens the notebook and downloads. Before the notebook URL was
    # recorded these were correctly NOT retryable, because a retry meant
    # regenerating from scratch.
    "nlm_no_download",          # the menu/trigger missed, or nothing completed
    "nlm_staging_gone",         # the landing folder was deleted mid-transfer
    "nlm_browser_gone",         # Chrome died mid-download; the deck is fine
    "browser_oom",              # the MACHINE ran out of RAM, not a browser fault
}
# The subset above that is only SAFE to retry when the notebook is already
# known. See is_retryable().
_DOWNLOAD_STAGE_KINDS = {
    "nlm_no_download", "nlm_staging_gone", "nlm_empty_download",
    # Chrome died mid-transfer. Generation already succeeded, so with a known
    # notebook this retries as a no-quota cmd_fetch; without one it would
    # REGENERATE, which is exactly what this set exists to prevent.
    "nlm_browser_gone",
    # Same reasoning, and MORE important here: an out-of-memory kill will
    # repeat until the machine has headroom, so a retry that regenerates would
    # spend quota to fail identically.
    "browser_oom",
}


def is_retryable(kind: str, job: dict) -> bool:
    """Whether a failure of `kind` on `job` is worth another attempt.

    Not a plain set lookup, because for DOWNLOAD-stage failures the answer
    depends on the job: generation has already succeeded and the deck is
    finished in its notebook, so

      * WITH a notebookUrl, the retry is a cmd_fetch — re-open the notebook and
        download. It spends no quota, so it is worth trying.
      * WITHOUT one, the retry falls back to cmd_deck and REGENERATES, pressing
        Generate a second time and burning another slice of a hard daily quota
        to recover from what is usually a selector miss that will fail
        identically.

    The same failure kind is therefore cheap or ruinous depending on one field,
    which no static table can express. Split out as a function so the tests can
    pin the real decision rather than the contents of a set.
    """
    if kind not in RETRYABLE_KINDS:
        return False
    if kind in _DOWNLOAD_STAGE_KINDS and not (job or {}).get("notebookUrl"):
        return False
    return True
# Deliberately NOT retryable, and each for its own reason:
#
#   needs_login / bot_challenge / rate_limited
#       THE ETHICAL STOP. Retrying one of these is precisely the bypass this
#       tool refuses to perform. Pinned by test_server.py.
#   nlm_no_* (every selector miss)
#       The markup will not have changed in the 90 seconds before attempt 2.
#       A retry burns a browser launch to fail identically; the fix is a human
#       editing selectors.yaml, guided by `deck --dry-run`.
#   nlm_not_pdf
#       The site handed back something that is not a deck. Cause unknown, and a
#       retry risks filing garbage into a class.
#   nlm_queued
#       Out of quota: NotebookLM deferred the deck to a later window instead of
#       generating it. Retrying in 90 seconds cannot change a quota reset that
#       is hours away — it would just queue a second deferred deck. Same family
#       as rate_limited, and treated the same way.
#   bad_input
#       The source file is gone. Running again will not bring it back.

# ── Slides / Word → PDF ───────────────────────────────────────────────────────
# The topic breakdown reads PDFs only (pdf.js: page text, the checks, figure
# pages). A .pptx reaches it as the PDF PowerPoint exports, a .docx as the PDF
# Word exports — the real pages, figures and all — so every check runs
# unchanged. Content-addressed: the same file is converted once, ever.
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


# ── Slide coverage ────────────────────────────────────────────────────────────
# Mirrors workers/studyos-ai/worker.js missingSlides(). Any heading level plus an
# optional separator: live Claude answers "### Slide 1" when asked for "##".
_SLIDE_RE = re.compile(r"^#{1,6}\s*Slide\s*[:#-]?\s*(\d+)", re.I | re.M)


def missing_slides(text: str, lo: int, hi: int) -> list[int]:
    seen = {int(m.group(1)) for m in _SLIDE_RE.finditer(text or "")}
    return [i for i in range(lo, hi + 1) if i not in seen]


def trim_to_first_slide(text: str) -> str:
    """Drop everything before the first slide heading.

    When a file is attached, Claude narrates its tool use above the answer
    ("Reading the file-reading router skill…", "Read 15 files, ran 2 commands",
    "I've now reviewed all 15 slides…"). Those lines render inside the same
    response node, so the DOM serializer picks them up and they land at the top
    of the generated note.

    Chasing each phrasing with a regex is whack-a-mole — the wording changes per
    run. This uses the one STRUCTURAL fact that holds: the prompt demands the
    answer begin at "## Slide N", so anything before the first such heading is
    preamble by definition.

    Deliberately a no-op when no heading is found, rather than returning "":
    a chunk with no headings is already a coverage failure, and the caller's
    error should name that rather than an empty answer.
    """
    if not text:
        return text
    m = _SLIDE_RE.search(text)
    if not m:
        return text
    # Keep from the START OF THE LINE the heading sits on.
    start = text.rfind("\n", 0, m.start()) + 1
    return text[start:].strip()


# ── The output stage ──────────────────────────────────────────────────────────
def download_name(job: dict) -> str:
    """The filename the /pdf route serves a finished job under.

    The suffix must name the path that ACTUALLY produced these bytes. This was
    hardcoded to "Rewritten", which labelled every NotebookLM deck as a Claude
    rewrite — the one artifact it is not. The two are deliberately allowed to
    coexist for a single source (see the (sourceFileId, mode) dedup key in
    studyos.js), so once both are saved the filename is the only thing telling
    them apart. Mirrors the suffix fileResult() picks in pipeline.js; the two
    must stay in step.
    """
    stem = re.sub(r"[^\w.\- ]", "_",
                  Path(job.get("sourceName") or "deck.pdf").stem)
    suffix = "Slides" if job.get("mode") == "notebooklm" else "Rewritten"
    return f"{stem} - {suffix}.pdf"


def build_job_pdf(job: dict, *, force: bool = False) -> bool:
    """Render a finished job's text into a PDF deck on disk.

    Split out of _run_job so the /pdf route can call it too. Jobs generated
    before this stage existed have their text but no deck, and without an
    on-demand build they were a dead end: the idempotency cache answers
    "already generated" and refuses to re-run, so there was no way left to ask
    for the output at all.

    Never raises — a layout failure records `pdfError` and returns False, so it
    can never cost a caller the (expensive) generated text.
    """
    # A NotebookLM deck was DOWNLOADED, not assembled here — there is no text to
    # lay out against slide images. Without this guard the /pdf route (which
    # calls this with force=True whenever the file is missing from disk) would
    # rasterise the SOURCE deck and pair it against the marker string from
    # _run_notebooklm_job, producing a plausible-looking, entirely wrong PDF.
    # That is the nastiest failure available in this file.
    #
    # Returning False makes /pdf answer 404, which is the truth: a deleted
    # NotebookLM output can only be recovered by running the job again.
    # An `ask` answer is JSON for the client, never a deck — laying it out
    # against the attached source's pages would be the same confident, wrong
    # PDF as the notebooklm case below.
    if job.get("mode") == "ask":
        return False

    if job.get("mode") == "notebooklm":
        have = bool(job.get("pdfPath") and Path(job["pdfPath"]).exists())
        if not have:
            with _lock:
                job["hasPdf"] = False
                job["pdfError"] = "the downloaded deck is gone; re-run this job"
                _save()
        return have

    if not force and job.get("pdfPath") and Path(job["pdfPath"]).exists():
        return True
    if not job.get("result"):
        return False

    if not job.get("filePath") or not Path(job["filePath"]).exists():
        with _lock:
            job["hasPdf"] = False
            job["pdfError"] = "the source PDF is no longer on disk"
            _save()
        return False

    try:
        stem = Path(job.get("sourceName") or "deck.pdf").stem
        pdf_bytes = pdfrender.build_deck_pdf(
            job["filePath"], job["result"], stem + " \u2014 Rewritten")
        OUTPUTS.mkdir(parents=True, exist_ok=True)
        out_file = OUTPUTS / (job["id"] + ".pdf")
        out_file.write_bytes(pdf_bytes)
    except Exception as e:
        print("[pdf] job " + job["id"] + " assembly failed: " + str(e))
        with _lock:
            job["hasPdf"] = False
            job["pdfError"] = str(e)[:300]
            _save()
        return False

    with _lock:
        # The bytes stay on disk and are fetched from /pdf on demand. Inlining
        # 11MB of base64 here would ride along on every poll of this job.
        job["pdfPath"] = str(out_file)
        job["hasPdf"] = True
        job["pdfBytes"] = len(pdf_bytes)
        job.pop("pdfError", None)
        _save()
    return True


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

    # A job from a mode this bridge no longer serves (the reverted study-kit
    # `kit` / `grade` jobs still sit in jobs.json) must NOT fall through to the
    # rewrite branch: Retry would silently run a paid rewrite nobody asked for.
    mode = job.get("mode") or "rewrite"
    if mode not in MODES:
        _fail(job, f"mode {mode!r} is no longer supported", retryable=False)
        return

    try:
        if mode == "notebooklm":
            _run_notebooklm_job(job)
        elif mode == "ask":
            _run_ask_job(job)
        else:
            _run_rewrite_job(job)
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


def _run_notebooklm_job(job: dict):
    """One generation, one download. No chunking: NotebookLM produces the whole
    deck in a single pass, so slideCount is advisory at most."""
    if not job.get("filePath") or not Path(job["filePath"]).exists():
        raise driver.DriverError("bad_input",
                                 "the source PDF is no longer on disk")

    OUTPUTS.mkdir(parents=True, exist_ok=True)
    out_file = OUTPUTS / (job["id"] + ".pdf")

    with _lock:
        job["progress"] = 5
        _save()

    # Persisted the instant Generate is pressed, which is when this job becomes
    # expensive to lose. See the recovery branch below.
    def _remember_notebook(url: str):
        with _lock:
            job["notebookUrl"] = url
            _save()

    # ── RECOVERY: the deck already exists, so do not pay for it twice ────────
    #
    # MEASURED, 2026-09-14: a run generated its deck (~11 min of quota), the
    # download started, and this process was killed mid-transfer. The staged
    # file was truncated and correctly refused; the job was marked interrupted
    # on the next start. But the DECK was fine, sitting finished in its
    # notebook — and because every `deck` run creates a NEW notebook, retrying
    # regenerated it from scratch and spent the quota a second time.
    #
    # So when a job already knows its notebook, a retry fetches rather than
    # generates: no notebook created, no upload, no Generate pressed.
    if job.get("notebookUrl"):
        args = argparse.Namespace(
            site=job.get("site") or "notebooklm",
            url=job["notebookUrl"], out=str(out_file), headful=False,
        )
        out = asyncio.run(driver.cmd_fetch(args))
    else:
        args = argparse.Namespace(
            site=job.get("site") or "notebooklm",
            prompt=job["prompt"], prompt_file=None,
            source=job["filePath"], out=str(out_file),
            headful=False, dry_run=False,
            on_notebook_url=_remember_notebook,
        )
        # Deliberately no per-step progress ladder. Reporting 20/40/60 would
        # mean threading a callback from here into the driver, puncturing the
        # "all Google UI churn in one function" boundary for a cosmetic gain. A
        # job that says "running" for twenty minutes is honest.
        out = asyncio.run(driver.cmd_deck(args))

    with _lock:
        job["status"] = "done"
        job["progress"] = 100
        job["finishedAt"] = int(time.time() * 1000)
        # NOT EMPTY, and not text either. Three places gate on the truthiness
        # of `result`: build_job_pdf above, fileResult in pipeline.js, and
        # resumeWatches in pipeline-ui.js (via hasResult). An empty result here
        # means the deck downloads perfectly and is then never filed into the
        # class — the exact silent dead end the resumeWatches comment describes.
        # A marker is one line; teaching three consumers about hasPdf instead is
        # three chances to miss one. Do not "clean this up" to "".
        job["result"] = f"NotebookLM slide deck ({out['bytes']} bytes)"
        job["pdfPath"] = str(out_file)
        job["hasPdf"] = True
        job["pdfBytes"] = out["bytes"]
        job["sections"] = []          # no chunks on this path
        job.pop("pdfError", None)
        _save()


def _run_rewrite_job(job: dict):
    """The original Claude path, moved here VERBATIM from _run_job.

    Unchanged on purpose: a regression in the working path should be impossible
    to introduce by inspection of this diff.
    """
    total = int(job.get("slideCount") or SLIDES_PER_CHUNK)
    sections = job.get("sections") or []
    outline = job.get("outline") or ""
    attach = [Path(job["filePath"])] if job.get("filePath") else []

    start = job.get("nextSlide") or 1
    for lo in range(start, total + 1, SLIDES_PER_CHUNK):
        hi = min(lo + SLIDES_PER_CHUNK - 1, total)

        guard = (
            f"\n\nYou are being given ONE SEGMENT of a longer deck: slides {lo}-{hi}.\n"
            f"Cover EVERY slide in {lo}-{hi} inclusive, in order, and stop at {hi}.\n"
            f'Begin each slide\'s section with a heading of exactly the form "## Slide N".\n'
        )
        if outline:
            guard += f"\nFor continuity, earlier segments covered:\n{outline}\n(Do not repeat them.)"

        args = argparse.Namespace(
            site=job.get("site") or "claude",
            prompt=job["prompt"] + guard,
            prompt_file=None,
            # Attach the deck on the FIRST chunk only: the conversation keeps
            # it, and re-uploading per chunk wastes minutes and can trip an
            # attachment limit.
            attach=[str(p) for p in attach] if lo == start else None,
            headful=False,
        )
        out = asyncio.run(driver.cmd_ask(args))
        text = trim_to_first_slide(out.get("text") or "")

        gaps = missing_slides(text, lo, hi)
        if gaps:
            raise driver.DriverError(
                "slide_gap",
                f"slides not covered: {', '.join(map(str, gaps))}")

        sections.append({"from": lo, "to": hi, "text": text,
                         "site": out.get("site"), "clean": out.get("clean")})
        outline = (outline + f"\nSlides {lo}-{hi} covered.")[-2000:]

        with _lock:
            job["sections"] = sections
            job["outline"] = outline
            job["nextSlide"] = hi + 1
            job["progress"] = round(hi / total * 100)
            # A chunk that finished on the weakest gate is worth surfacing:
            # the text is probably fine, but it was never confirmed.
            job["lowConfidence"] = any(not s.get("clean") for s in sections)
            _save()

    result_text = "\n\n".join(s["text"] for s in sections)

    with _lock:
        job["status"] = "done"
        job["progress"] = 100
        job["finishedAt"] = int(time.time() * 1000)
        job["result"] = result_text
        _save()

    # Lay the text out against the real slide images. Deliberately AFTER the
    # text is journaled above, and build_job_pdf swallows its own errors: a
    # layout failure must not throw away a generation that cost many minutes
    # of browser time. The job keeps its text; pdfError says what went wrong.
    build_job_pdf(job)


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
# imports driver, so it calls straight into cmd_reels the same way
# _run_notebooklm_job calls cmd_deck.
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


def _d2l_run(action: str, body: dict) -> dict:
    import d2l                       # playwright import stays off the startup path
    try:
        if action == "files":
            with _d2l_lock:              # queue behind a running check, not fail
                return _d2l_files(body)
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
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, data: bytes, ctype: str, filename: str = ""):
        """Raw-body twin of _send(), for the generated PDF."""
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if filename:
            self.send_header("Content-Disposition",
                             f'inline; filename="{filename}"')
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Firebase-AppCheck")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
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
                               "modes": list(MODES), "convert": True, "tts": tts.available()})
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
        if p == "/api/tts/voices":
            try:
                return self._send({"ok": True, "voices": tts.voices(), "default": tts.DEFAULT_VOICE})
            except tts.TTSError as e:
                return self._send({"ok": False, "kind": e.kind, "error": str(e)}, 503)
        if p == "/api/ai/budget":
            # A subscription, not per-token billing. Reported as zero spend with
            # no cap so the UI's budget line stays truthful rather than fake.
            return self._send({"ok": True, "spend": 0, "cap": 0,
                               "provider": "browser", "note": "subscription, not metered"})
        if p == "/api/ai/jobs":
            with _lock:
                ordered = sorted(_jobs.values(), key=lambda j: j.get("createdAt", 0), reverse=True)
                # Capped PER KIND. One topic breakdown is 1 + N `ask` jobs, and
                # a single shared cap of 50 let two of them push an unfiled
                # deck out of the list — and resumeWatches only files what the
                # list shows.
                decks = [j for j in ordered if j.get("mode") != "ask"][:50]
                asks = [j for j in ordered if j.get("mode") == "ask"][:40]
                jobs = sorted(decks + asks, key=lambda j: j.get("createdAt", 0), reverse=True)
                slim = [{k: v for k, v in j.items()
                         if k not in ("result", "sections", "prompt", "filePath", "pdfPath")} for j in jobs]
                for s, j in zip(slim, jobs):
                    s["hasResult"] = bool(j.get("result"))
            return self._send({"ok": True, "jobs": slim})
        # The generated deck's bytes. Served from disk rather than inlined into
        # the job JSON, which is polled repeatedly while a job runs — an 11MB
        # base64 blob would ride along on every one of those polls.
        # Matched BEFORE the single-job route below, which would otherwise
        # swallow "<id>/pdf" as an id.
        m = re.match(r"^/api/ai/jobs/([\w.-]+)/pdf$", p)
        if m:
            with _lock:
                job = _jobs.get(m.group(1))
            if not job:
                return self._send({"ok": False, "error": "not found"}, 404)
            # Build it now if this job has never had one. Jobs finished before
            # the layout stage shipped have their text but no deck, and the
            # idempotency cache refuses to re-run them — so without this they
            # could never produce output again. Also covers a deck deleted off
            # disk, and a job whose first layout attempt failed.
            if not job.get("pdfPath") or not Path(job["pdfPath"]).exists():
                if not build_job_pdf(job, force=True):
                    return self._send(
                        {"ok": False,
                         "error": job.get("pdfError") or "no pdf for this job"}, 404)
            try:
                data = Path(job["pdfPath"]).read_bytes()
            except OSError as e:
                return self._send({"ok": False, "error": f"pdf unreadable: {e}"}, 410)
            return self._send_bytes(data, "application/pdf",
                                    download_name(job))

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
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw or b"{}")
        except Exception:
            return self._send({"ok": False, "error": "bad json"}, 400)

        if p == "/api/ai/jobs":
            return self._create(body)

        if p in ("/api/d2l/verify", "/api/d2l/login", "/api/d2l/credentials",
                 "/api/d2l/content", "/api/d2l/files"):
            # Reads the student's courses, so only StudyOS may ask.
            if not d2l_origin_allowed(self.headers.get("Origin")):
                return self._send({"ok": False, "error": "origin not allowed"}, 403)
            if not isinstance(body, dict):
                return self._send({"ok": False, "error": "bad body"}, 400)
            return self._send(_d2l_run(p.rsplit("/", 1)[1], body))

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

        if p == "/api/ai/jobs/adopt":
            return self._adopt(body)

        if p == "/api/convert/pdf":
            return self._convert(body)

        if p == "/api/tts":
            # The explainer's voice: lines of narration -> one MP3 + word timings (tts.py).
            try:
                out = tts.synth(body.get("lines") or [], body.get("voice") or tts.DEFAULT_VOICE)
            except tts.TTSError as e:
                return self._send({"ok": False, "kind": e.kind, "error": str(e)}, 400 if e.kind == "bad_request" else 503)
            return self._send({"ok": True, "voice": out["voice"], "lines": out["lines"],
                               "mp3B64": base64.b64encode(out["mp3"]).decode("ascii")})

        m = re.match(r"^/api/ai/jobs/([\w.-]+)/filed$", p)
        if m:
            # The app has written this result into a class. Recorded so a later
            # reload does not re-file it and re-toast "Note ready" forever.
            with _lock:
                job = _jobs.get(m.group(1))
                if not job:
                    return self._send({"ok": False, "error": "not found"}, 404)
                job["filed"] = True
                _save()
            return self._send({"ok": True, "job": {"id": job["id"], "filed": True}})

        m = re.match(r"^/api/ai/jobs/([\w.-]+)/retry$", p)
        if m:
            with _lock:
                job = _jobs.get(m.group(1))
                if not job:
                    return self._send({"ok": False, "error": "not found"}, 404)
                job.update(status="queued", error="", attempts=0)
                _queue.append(job["id"])
                _save()
            _ensure_worker()
            return self._send({"ok": True, "job": job})
        return self._send({"ok": False, "error": "not found"}, 404)

    def do_DELETE(self):
        m = re.match(r"^/api/ai/jobs/([\w.-]+)$", urlparse(self.path).path)
        if not m:
            return self._send({"ok": False, "error": "not found"}, 404)
        with _lock:
            _jobs.pop(m.group(1), None)
            _save()
        return self._send({"ok": True, "deleted": m.group(1)})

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

    def _adopt(self, body):
        """File a deck that was downloaded BY HAND into a class.

        ── WHY THIS EXISTS ────────────────────────────────────────────────────
        The browser download is the one step that cannot be made reliable from
        here: it depends on a Chrome that has been observed dying mid-transfer
        for reasons outside this tool. When it fails the deck is NOT lost — it
        is finished in its notebook and can be saved from any normal browser in
        two clicks.

        This turns that saved file into an ordinary finished job, so everything
        downstream — the dedup, the destination module, the "Deck ready" toast,
        the cloud upload — works exactly as it does for an automated run. It is
        the difference between "the pipeline failed" and "one step was done by
        hand", and it costs no quota.

        Body: { pdfPath, classId, outputModuleId?, sourceName?, notebookUrl? }
        """
        src = Path(str(body.get("pdfPath") or "")).expanduser()
        if not src.is_file():
            return self._send({"ok": False,
                               "error": f"no file at {src}"}, 400)
        try:
            head = src.open("rb").read(5)
        except OSError as e:
            return self._send({"ok": False, "error": f"unreadable: {e}"}, 400)
        if head != b"%PDF-":
            return self._send({"ok": False,
                               "error": "that file is not a PDF"}, 400)
        if not body.get("classId"):
            return self._send({"ok": False, "error": "classId required"}, 400)

        job_id = "sb_" + uuid.uuid4().hex[:10]
        OUTPUTS.mkdir(parents=True, exist_ok=True)
        dest = OUTPUTS / f"{job_id}.pdf"
        # Copied, not moved: the user's own download stays where they put it.
        shutil.copy2(src, dest)

        job = {
            "id": job_id,
            "fileId": body.get("fileId") or "",
            "sourceName": body.get("sourceName") or src.name,
            "promptId": body.get("promptId") or "manual",
            "promptVersion": 1,
            "prompt": "(downloaded by hand)",
            "classId": body.get("classId"),
            "outputModuleId": body.get("outputModuleId") or "",
            "mode": "notebooklm",
            "site": "notebooklm",
            "status": "done",
            "progress": 100,
            "attempts": 0,
            "costUsd": 0,
            "result": f"NotebookLM slide deck ({dest.stat().st_size} bytes)",
            "pdfPath": str(dest),
            "hasPdf": True,
            "notebookUrl": body.get("notebookUrl") or "",
            "adopted": True,
            "createdAt": int(time.time() * 1000),
            "finishedAt": int(time.time() * 1000),
        }
        with _lock:
            _jobs[job_id] = job
            _save()
        return self._send({"ok": True, "job": job})

    def _create(self, body):
        prompt = (body.get("prompt") or "").strip()
        if not prompt:
            return self._send({"ok": False, "error": "prompt required"}, 400)

        # Validated here rather than branched on later: a client typo should
        # fail at create time, not fall through to an unknown runner branch.
        mode = body.get("mode") or "rewrite"
        if mode not in MODES:
            return self._send({"ok": False,
                               "error": f"unknown mode {mode!r}; "
                                        f"expected one of {', '.join(MODES)}"}, 400)

        # Idempotency, matching the Worker: same file + prompt + version returns
        # the existing result instead of re-running a slow browser job.
        #
        # MODE IS PART OF THE KEY. Without it, the same file+prompt run through
        # both paths collides and the cache hands back the other path's job —
        # a silent wrong answer rather than an error. This does invalidate every
        # fingerprint written before this change, so the first re-run of an old
        # job regenerates once. That one-off cost beats a conditional key that
        # breaks the day a third mode appears.
        fp = (f"{body.get('fileId')}|{body.get('promptId')}"
              f"|{body.get('promptVersion', 1)}|{mode}")

        # THE DESTINATION IS NOT PART OF THE KEY, AND MUST NOT BE.
        #
        # The cache answers "these bytes were already generated", which depends
        # on the source, the prompt and the mode — not on where the result gets
        # filed. Adding classId/outputModuleId to the fingerprint would make
        # "same deck, different module" a cache MISS and regenerate it, burning
        # a slice of a hard daily NotebookLM quota (~11 min) to produce a file
        # that already exists on disk.
        #
        # But the cached job carries the destination of the run that CREATED
        # it, and the client files the deck using the job it gets back. So
        # returning the old record verbatim filed the deck into whatever module
        # the FIRST run targeted, silently ignoring the destination just chosen
        # in the Run sheet. That is the "generated perfectly, landed in the
        # wrong place / nowhere" bug: nothing failed, the deck simply went
        # somewhere else.
        #
        # Retarget the cached job to THIS request's destination before handing
        # it back. The result bytes are reused; only where they get filed is
        # taken from the current request, which is the half the caller actually
        # chose. Persisted so a later resumeWatches() sweep — which re-files
        # from the stored record, not from this response — agrees with it.
        with _lock:
            for j in _jobs.values():
                if j.get("fingerprint") == fp and j.get("status") == "done":
                    want_cls = body.get("classId") or ""
                    want_mod = body.get("outputModuleId") or ""
                    # An empty classId means the caller did not say; keep what
                    # the job already had rather than blanking a good value.
                    if want_cls and (j.get("classId") != want_cls
                                     or j.get("outputModuleId") != want_mod):
                        j["classId"] = want_cls
                        j["outputModuleId"] = want_mod
                        # It has to be filed AGAIN — into the new destination —
                        # so clear the marker that tells resumeWatches to skip it.
                        j.pop("filed", None)
                        _save()
                    return self._send({"ok": True, "cached": True, "job": j})

        file_path = None
        if body.get("fileB64"):
            UPLOADS.mkdir(parents=True, exist_ok=True)
            name = re.sub(r"[^\w.\-]", "_", body.get("sourceName") or "deck.pdf")
            try:
                raw = base64.b64decode(body["fileB64"])
            except Exception as e:
                return self._send({"ok": False, "error": f"bad attachment: {e}"}, 400)
            # Named by CONTENT, not a random id. A topic breakdown sends the same
            # PDF with every ask (each is a fresh chat), and nothing ever deletes
            # uploads — random names stored a 15-topic document sixteen times.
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
            "outputModuleId": body.get("outputModuleId") or "",
            "slideCount": max(1, min(600, int(body.get("slideCount") or SLIDES_PER_CHUNK))),
            "mode": mode,
            # Forced, not merely defaulted: this is the trust boundary. A job
            # with mode=notebooklm and site=claude would send cmd_deck to
            # load_deck_site('claude'), which exits. The client sets this too;
            # this is the half that has to be right.
            "site": ("notebooklm" if mode == "notebooklm"
                     else (body.get("site") or "claude")),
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
# run `python server.py` first makes the ⚡ button the only thing in StudyOS with a
# manual step, and a button that is dead until you remember something is a button
# you stop pressing.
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
