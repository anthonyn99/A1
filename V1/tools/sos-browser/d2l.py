"""
d2l.py — read each course's own deadlines from Brightspace, for StudyOS.

StudyOS imports deadlines from the Brightspace calendar feed. The feed misses
anything an instructor hid from the calendar, so this reads the same items
from the course itself — dropbox folders, quizzes and discussion topics —
and StudyOS (js/d2l-sync.js) compares the two.

HOW: a persistent Chrome profile (profiles/d2l) signed in to Brightspace once
by hand (`python d2l.py login --host <school host>`, or the Sign in button in
StudyOS's Brightspace panel). Each check opens it headless and calls D2L's own
JSON API (the Valence routes D2L's web pages use) from inside the page, so the
session cookie does the authenticating: no API key, no HTML scraping, read
only. About 3 requests per course plus one per discussion forum.

Never writes anywhere. The result goes back to the caller (the bridge route
/api/d2l/verify, or stdout for the CLI).

  python d2l.py login  --host kennesaw.view.usg.edu
  python d2l.py verify --host kennesaw.view.usg.edu --ou 4034534 --ou 4034316
  python d2l.py content --host kennesaw.view.usg.edu --ou 4034534

Course files: list_content / fetch_files (below TOC_JS) read the Content
tool the same way, for StudyOS's import of each course's files.
"""
from __future__ import annotations

import argparse
import asyncio
import getpass
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from types import SimpleNamespace

from playwright.async_api import async_playwright

import driver
from driver import DriverError, HERE, close_quietly, launch

SITE = SimpleNamespace(id="d2l")            # launch() reads only .id
LOCK = HERE / ".d2l-run.lock"
LOGIN_WAIT_S = 300
HOST_RE = re.compile(r"^[a-z0-9.-]+\.[a-z]{2,}$")


def check_host(host: str) -> str:
    h = (host or "").strip().lower()
    h = re.sub(r"^https?://", "", h).split("/")[0]
    if not HOST_RE.match(h):
        raise DriverError("bad_host", f"not a Brightspace host: {host!r}")
    return h


def check_ous(ous) -> list[str]:
    out = [str(o).strip() for o in (ous or []) if re.fullmatch(r"\d{1,12}", str(o).strip())]
    if not out:
        raise DriverError("no_courses", "no course ids to check")
    return out[:20]


# Runs inside the Brightspace page: same origin, so the signed-in session
# authenticates every call. Returns raw lists; Python normalizes them.
COLLECT_JS = r"""
async ({ ous }) => {
  const get = async (path) => {
    const r = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || ct.indexOf('json') === -1) return { err: r.status || 'not-json' };
    return { data: await r.json() };
  };
  const ver = await get('/d2l/api/versions/');
  if (ver.err) return { signedIn: false, err: 'versions ' + ver.err };
  const latest = (code) => {
    const p = (ver.data || []).find((x) => x.ProductCode === code);
    return p ? p.LatestVersion : null;
  };
  const lp = latest('lp'), le = latest('le');
  const me = await get('/d2l/api/lp/' + lp + '/users/whoami');
  if (me.err) return { signedIn: false, err: 'whoami ' + me.err };

  const courses = {};
  for (const ou of ous) {
    const c = { folders: [], quizzes: [], topics: [], errors: [] };
    const f = await get('/d2l/api/le/' + le + '/' + ou + '/dropbox/folders/');
    if (f.err) c.errors.push('dropbox ' + f.err); else c.folders = f.data || [];

    let next = '/d2l/api/le/' + le + '/' + ou + '/quizzes/';
    for (let page = 0; next && page < 10; page++) {
      const q = await get(next);
      if (q.err) { c.errors.push('quizzes ' + q.err); break; }
      c.quizzes = c.quizzes.concat((q.data && q.data.Objects) || []);
      next = q.data && q.data.Next ? new URL(q.data.Next, location.origin).pathname + new URL(q.data.Next, location.origin).search : null;
    }

    const fo = await get('/d2l/api/le/' + le + '/' + ou + '/discussions/forums/');
    if (fo.err) c.errors.push('forums ' + fo.err);
    else {
      for (const forum of (fo.data || []).slice(0, 40)) {
        const t = await get('/d2l/api/le/' + le + '/' + ou + '/discussions/forums/' + forum.ForumId + '/topics/');
        if (t.err) { c.errors.push('topics ' + t.err); continue; }
        (t.data || []).forEach((tp) => { tp._forumHidden = !!forum.IsHidden; c.topics.push(tp); });
      }
    }
    courses[ou] = c;
  }
  return { signedIn: true, versions: { lp, le }, courses };
}
"""


# ── Course files (Content) ───────────────────────────────────────────────────
# StudyOS (js/d2l-files.js) imports each course's files into matching modules.
# TOC_JS lists them (one request per course); fetch_files downloads chosen ones
# through the context's own request client, which shares the signed-in cookies,
# so nothing goes through a download dialog or the Downloads folder.
TOC_JS = r"""
async ({ ous }) => {
  const get = async (path) => {
    const r = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || ct.indexOf('json') === -1) return { err: r.status || 'not-json' };
    return { data: await r.json() };
  };
  const ver = await get('/d2l/api/versions/');
  if (ver.err) return { signedIn: false, err: 'versions ' + ver.err };
  const latest = (code) => {
    const p = (ver.data || []).find((x) => x.ProductCode === code);
    return p ? p.LatestVersion : null;
  };
  const le = latest('le');
  const me = await get('/d2l/api/lp/' + latest('lp') + '/users/whoami');
  if (me.err) return { signedIn: false, err: 'whoami ' + me.err };
  const courses = {};
  for (const ou of ous) {
    const t = await get('/d2l/api/le/' + le + '/' + ou + '/content/toc');
    courses[ou] = t.err ? { err: 'toc ' + t.err } : { modules: (t.data && t.data.Modules) || [] };
  }
  return { signedIn: true, le, courses };
}
"""

# What gets imported, and as what. Office files become PDFs on the bridge.
FILE_KINDS = {
    ".pdf": "pdf",
    ".ppt": "office", ".pptx": "office", ".pps": "office", ".ppsx": "office",
    ".doc": "office", ".docx": "office", ".rtf": "office",
}
SKIP_REASON = {
    ".mp4": "video", ".mov": "video", ".m4v": "video", ".webm": "video", ".avi": "video", ".wmv": "video",
    ".mp3": "audio", ".m4a": "audio", ".wav": "audio",
    ".zip": "archive", ".rar": "archive", ".7z": "archive",
    ".html": "web page", ".htm": "web page",
    ".xls": "spreadsheet", ".xlsx": "spreadsheet", ".csv": "spreadsheet",
}
MAX_FILE_BYTES = 40 * 1024 * 1024       # a whole textbook would eat the 1 GB cloud store
MAX_FILES_PER_FETCH = 25


def _ext(topic: dict) -> str:
    """The file's extension, from its Url (D2L keeps the uploaded name there),
    else from its title."""
    for s in (topic.get("Url") or "", topic.get("Title") or ""):
        path = urllib.parse.unquote(str(s).split("?")[0].split("#")[0])
        m = re.search(r"(\.[A-Za-z0-9]{1,5})$", path)
        if m:
            return m.group(1).lower()
    return ""


def _modified_ms(v) -> int:
    iso = _iso(v)
    if not iso:
        return 0
    try:
        from datetime import datetime
        return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return 0


def _url_key(topic: dict) -> str:
    """Where the file lives on D2L. One uploaded file is often linked from
    several modules (the same slides under "Stacks" and "Queues"); this key
    imports it once."""
    return urllib.parse.unquote(str(topic.get("Url") or "").split("?")[0]).lower()[-300:]


def normalize_toc(raw: dict) -> dict:
    """D2L's table of contents -> per course, the modules to mirror and what
    was skipped, with why.

    The module that becomes a StudyOS module is the first one on the way down
    that holds files itself: courses wrap everything in folders ("Learning
    Modules" > "Module 1 (8/24-9/6)" > "3. Recursion (Chapter 18)"), and the
    folders alone would put a whole term in one module. Files deeper than that
    module fold into it. A file linked from several modules is listed once,
    under the first. Hidden modules and topics are left out: the student cannot
    see them."""
    out = {}
    for ou, c in (raw.get("courses") or {}).items():
        if c.get("err"):
            out[ou] = {"error": c["err"], "modules": [], "skipped": []}
            continue
        mods, skipped, seen = [], [], set()

        def importable(node):
            files = []
            for t in node.get("Topics") or []:
                if t.get("IsHidden"):
                    continue
                title = str(t.get("Title") or "").strip()[:160]
                ext = _ext(t)
                is_file = (t.get("TypeIdentifier") == "File") or t.get("ActivityType") == 1
                if not is_file:
                    skipped.append({"title": title, "reason": "link"})
                elif t.get("IsBroken"):
                    skipped.append({"title": title, "reason": "broken on D2L"})
                elif ext in FILE_KINDS:
                    key = _url_key(t) or "t" + str(t.get("TopicId"))
                    if key not in seen:
                        seen.add(key)
                        # fname: the name a download from D2L gets ("19slide"),
                        # so StudyOS can spot a file already uploaded by hand.
                        fname = re.sub(r"\.[^.]*$", "", key.rsplit("/", 1)[-1])[:120]
                        files.append({"topicId": str(t.get("TopicId")), "title": title, "ext": ext,
                                      "fname": fname, "modified": _modified_ms(t.get("LastModifiedDate"))})
                else:
                    skipped.append({"title": title, "reason": SKIP_REASON.get(ext, "other file type")})
            return files

        def walk(node, owner):
            if node.get("IsHidden"):
                return
            files = importable(node)
            if owner is None and files:
                owner = {"id": str(node.get("ModuleId")),
                         "title": str(node.get("Title") or "").strip()[:120], "files": []}
                mods.append(owner)
            if owner is not None:
                owner["files"].extend(files)
            for sub in node.get("Modules") or []:
                walk(sub, owner)

        for m in c.get("modules") or []:
            walk(m, None)
        out[ou] = {"modules": mods, "skipped": skipped[:200]}
    return out


async def _open_signed(pw, host: str):
    """Brightspace opened headless, given up to 10 s to come back from SSO."""
    ctx, page = await _open(pw, host, visible=False)
    for _ in range(10):
        if host in (page.url or ""):
            break
        await asyncio.sleep(1)
    return ctx, page


async def list_content(host: str, ous) -> dict:
    """Each course's importable files, grouped by top-level module. Read only."""
    host, ous = check_host(host), check_ous(ous)
    with driver._RunLock(LOCK):
        async with async_playwright() as pw:
            ctx, page = await _open_signed(pw, host)
            try:
                raw = await page.evaluate(TOC_JS, {"ous": ous})
            finally:
                await close_quietly(ctx)
    if not raw or not raw.get("signedIn"):
        return {"ok": False, "kind": "signin_needed",
                "error": "Brightspace is signed out on this PC.", "detail": (raw or {}).get("err")}
    return {"ok": True, "at": int(time.time() * 1000), "host": host, "le": raw.get("le"),
            "courses": normalize_toc(raw)}


def _safe_name(title: str, ext: str) -> str:
    base = re.sub(r"[\\/:*?\"<>|\x00-\x1f]+", " ", title or "file").strip() or "file"
    base = re.sub(r"\s+", " ", base)[:120]
    if not base.lower().endswith(ext):
        base += ext
    return base


async def fetch_files(host: str, ou: str, files: list, dest: Path) -> dict:
    """Download the chosen file topics of one course into `dest` (the bridge's
    own staging folder). files: [{topicId, title, ext}]. One Chrome run; each
    file is fetched with the page's signed-in cookies. Returns, in order,
    {topicId, name, path, size} or {topicId, error}."""
    host = check_host(host)
    ou = check_ous([ou])[0]
    picked = [f for f in (files or []) if re.fullmatch(r"\d{1,12}", str(f.get("topicId", "")))]
    if not picked:
        raise DriverError("no_files", "no files to fetch")
    picked = picked[:MAX_FILES_PER_FETCH]
    dest.mkdir(parents=True, exist_ok=True)
    out = []
    with driver._RunLock(LOCK):
        async with async_playwright() as pw:
            ctx, page = await _open_signed(pw, host)
            try:
                raw = await page.evaluate(TOC_JS, {"ous": []})
                if not raw or not raw.get("signedIn"):
                    return {"ok": False, "kind": "signin_needed",
                            "error": "Brightspace is signed out on this PC.", "detail": (raw or {}).get("err")}
                le = raw.get("le")
                for i, f in enumerate(picked):
                    tid = str(f["topicId"])
                    ext = str(f.get("ext") or "").lower()
                    name = _safe_name(str(f.get("title") or ""), ext)
                    try:
                        r = await ctx.request.get(f"https://{host}/d2l/api/le/{le}/{ou}/content/topics/{tid}/file",
                                                  timeout=180000)
                        if not r.ok:
                            out.append({"topicId": tid, "error": f"D2L answered {r.status}"})
                            continue
                        size = int(r.headers.get("content-length") or 0)
                        if size > MAX_FILE_BYTES:
                            out.append({"topicId": tid, "error": "larger than 40 MB, open it on D2L"})
                            continue
                        body = await r.body()
                        if len(body) > MAX_FILE_BYTES:
                            out.append({"topicId": tid, "error": "larger than 40 MB, open it on D2L"})
                            continue
                        if not body:
                            out.append({"topicId": tid, "error": "empty file"})
                            continue
                        path = dest / f"{i}{ext or '.bin'}"
                        path.write_bytes(body)
                        out.append({"topicId": tid, "name": name, "path": str(path), "size": len(body)})
                    except Exception as e:           # noqa: BLE001
                        out.append({"topicId": tid, "error": str(e)[:200]})
            finally:
                await close_quietly(ctx)
    return {"ok": True, "files": out}


def _iso(v) -> str:
    """D2L UTCDateTime ("2026-10-06T03:59:00.000Z") or empty."""
    return v if isinstance(v, str) and re.match(r"^\d{4}-\d{2}-\d{2}T", v) else ""


def normalize(raw: dict) -> list[dict]:
    """One row per item that has a deadline: {ou, tool, id, title, due}.
    The deadline is the due date, else the end of availability, as D2L's own
    calendar does. Hidden items are left out: the student cannot see them."""
    items = []
    for ou, c in (raw.get("courses") or {}).items():
        for f in c.get("folders") or []:
            if f.get("IsHidden"):
                continue
            avail = f.get("Availability") or {}
            due = _iso(f.get("DueDate")) or _iso(avail.get("EndDate"))
            if due:
                items.append({"ou": ou, "tool": "assignment", "id": f"db{f.get('Id')}",
                              "title": str(f.get("Name") or "").strip(), "due": due})
        for q in c.get("quizzes") or []:
            if q.get("IsActive") is False:
                continue
            due = _iso(q.get("DueDate")) or _iso(q.get("EndDate"))
            if due:
                items.append({"ou": ou, "tool": "quiz", "id": f"qi{q.get('QuizId')}",
                              "title": str(q.get("Name") or "").strip(), "due": due})
        for t in c.get("topics") or []:
            if t.get("IsHidden") or t.get("_forumHidden"):
                continue
            due = _iso(t.get("DueDate")) or _iso(t.get("EndDate"))
            if due:
                items.append({"ou": ou, "tool": "discussion", "id": f"tp{t.get('TopicId')}",
                              "title": str(t.get("Name") or "").strip(), "due": due})
    return items


async def _open(pw, host: str, *, visible: bool, headless: bool | None = None):
    ctx = await launch(pw, SITE, headless=(not visible) if headless is None else headless, visible=visible)
    page = ctx.pages[0] if ctx.pages else await ctx.new_page()
    await page.goto(f"https://{host}/d2l/home", wait_until="domcontentloaded", timeout=60000)
    return ctx, page


async def _signed_in(page, host: str) -> bool:
    if host not in (page.url or ""):
        return False                     # still on the school's sign-in pages
    try:
        r = await page.evaluate(COLLECT_JS, {"ous": []})
        return bool(r and r.get("signedIn"))
    except Exception:                    # mid-navigation
        return False


async def verify(host: str, ous, *, headful: bool = False) -> dict:
    host, ous = check_host(host), check_ous(ous)
    with driver._RunLock(LOCK):
        async with async_playwright() as pw:
            ctx, page = await _open(pw, host, visible=headful)
            try:
                # SSO may bounce through the school's sign-in and back.
                for _ in range(10):
                    if host in (page.url or ""):
                        break
                    await asyncio.sleep(1)
                raw = await page.evaluate(COLLECT_JS, {"ous": ous})
            finally:
                await close_quietly(ctx)
    if not raw or not raw.get("signedIn"):
        return {"ok": False, "kind": "signin_needed",
                "error": "Brightspace is signed out on this PC.", "detail": (raw or {}).get("err")}
    errors = {ou: c.get("errors") for ou, c in (raw.get("courses") or {}).items() if c.get("errors")}
    return {"ok": True, "at": int(time.time() * 1000), "host": host,
            "items": normalize(raw), "errors": errors}


async def login(host: str) -> dict:
    """Open Brightspace in a real window and wait (up to 5 minutes) for the
    person to finish signing in, then close it. Never types anything."""
    host = check_host(host)
    with driver._RunLock(LOCK):
        async with async_playwright() as pw:
            ctx, page = await _open(pw, host, visible=True)
            try:
                deadline = time.time() + LOGIN_WAIT_S
                while time.time() < deadline:
                    if await _signed_in(page, host):
                        return {"ok": True, "signedIn": True}
                    await asyncio.sleep(3)
                return {"ok": False, "kind": "signin_timeout",
                        "error": "Sign-in was not finished within 5 minutes."}
            finally:
                await close_quietly(ctx)


# ── Saved sign-in + automatic sign-in ────────────────────────────────────────
# Veda's D2L email and password live in Windows Credential Manager (keyring),
# under service "studyos-d2l", one entry per host. Never on disk, in the repo,
# in Firestore, in a log or in any reply. The sign-in types them into
# Microsoft's page, reads the number-match code and pushes it to her phone
# (studyos-api /notify); she types it into Authenticator. MFA stays hers.
#
# Safety: the password is typed ONCE per attempt; a rejected password marks the
# entry bad and nothing retries until it is saved again (no lockouts); at most
# one automatic attempt per AUTO_EVERY_S, so her phone is never spammed.
KEYRING_SERVICE = "studyos-d2l"
AUTO_EVERY_S = 6 * 3600
SIGNIN_TIMEOUT_S = 240
NOTIFY_URL = "https://studyos-api.vedapatel05.workers.dev/notify"


def _keyring():
    import keyring                     # Windows Credential Manager
    return keyring


def load_login(host: str) -> dict | None:
    try:
        raw = _keyring().get_password(KEYRING_SERVICE, host)
        rec = json.loads(raw) if raw else None
        return rec if isinstance(rec, dict) and rec.get("email") and rec.get("password") else None
    except Exception:
        return None


def _store(host: str, rec: dict) -> None:
    _keyring().set_password(KEYRING_SERVICE, host, json.dumps(rec))


def save_login(host: str, email: str, password: str) -> dict:
    host = check_host(host)
    email = (email or "").strip()
    if not email or "@" not in email or not password:
        raise DriverError("bad_login", "An email and a password are both needed.")
    _store(host, {"email": email, "password": password, "bad": False, "lastTry": 0})
    return login_status(host)


def forget_login(host: str) -> dict:
    host = check_host(host)
    try:
        _keyring().delete_password(KEYRING_SERVICE, host)
    except Exception:
        pass
    return login_status(host)


def login_status(host: str) -> dict:
    """What the panel may know: never the password."""
    rec = load_login(check_host(host))
    if not rec:
        return {"ok": True, "saved": False}
    user, _, dom = rec["email"].partition("@")
    return {"ok": True, "saved": True, "email": (user[:2] + "…@" + dom) if dom else "…",
            "bad": bool(rec.get("bad")), "lastTry": int(rec.get("lastTry") or 0)}


def _mark(host: str, **kw) -> None:
    rec = load_login(host)
    if rec:
        rec.update(kw)
        _store(host, rec)


def _reels_key() -> str:
    """The key the bridge shares with studyos-api (set once with setx)."""
    k = os.environ.get("REELS_KEY", "").strip()
    if k or os.name != "nt":
        return k
    try:                               # set after this process started
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as h:
            return str(winreg.QueryValueEx(h, "REELS_KEY")[0]).strip()
    except OSError:
        return ""


def notify(title: str, body: str) -> bool:
    """Push to every StudyOS device. False on any failure; never raises."""
    key = _reels_key()
    if not key:
        print("[d2l] notify skipped: REELS_KEY not set", file=sys.stderr, flush=True)
        return False
    req = urllib.request.Request(NOTIFY_URL, method="POST",
                                 data=json.dumps({"title": title, "body": body}).encode("utf-8"),
                                 # Cloudflare refuses urllib's default agent (error 1010).
                                 headers={"Content-Type": "application/json", "X-Reels-Key": key,
                                          "User-Agent": "studyos-bridge/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status == 200
    except Exception as e:             # noqa: BLE001
        print(f"[d2l] notify failed: {str(e)[:120]}", file=sys.stderr, flush=True)
        return False


def _selectors() -> dict:
    import yaml
    with open(driver.CONFIG, encoding="utf-8") as fh:
        return (yaml.safe_load(fh) or {}).get("d2l_login") or {}


async def _first(page, cands):
    hit = await driver.resolve(page, cands, 0)
    return hit["locator"].first if hit else None


async def _click(page, cands) -> bool:
    el = await _first(page, cands)
    if not el:
        return False
    try:
        await el.click(timeout=5000)
        return True
    except Exception:
        return False


async def _settle(page) -> None:
    """Let Microsoft's page finish loading: typed too early, a field is wiped
    when its script starts."""
    try:
        await page.wait_for_load_state("networkidle", timeout=8000)
    except Exception:
        pass
    await page.wait_for_timeout(600)


async def auto_login(host: str, *, force: bool = False, dry_run: bool = False) -> dict:
    """Sign in to D2L with the saved login. The number-match code goes to
    Veda's phone; the sign-in finishes when she enters it in Authenticator."""
    host = check_host(host)
    rec = load_login(host) or ({} if dry_run else None)
    if rec is None:
        return {"ok": False, "kind": "no_login", "error": "No D2L sign-in is saved."}
    if rec.get("bad") and not dry_run:
        return {"ok": False, "kind": "login_bad",
                "error": "The saved D2L password was rejected. Save it again."}
    if not (force or dry_run) and time.time() - float(rec.get("lastTry") or 0) < AUTO_EVERY_S:
        return {"ok": False, "kind": "recent", "error": "Tried within the last 6 hours."}
    S = _selectors()
    if not dry_run:
        _mark(host, lastTry=time.time())

    with driver._RunLock(LOCK):
        async with async_playwright() as pw:
            # Off-screen but not headless: Microsoft challenges headless more.
            ctx, page = await _open(pw, host, visible=False, headless=False)
            try:
                if dry_run:
                    await page.wait_for_timeout(4000)
                    found = {k: (await driver.resolve(page, v, 0)) is not None for k, v in S.items()}
                    return {"ok": True, "dryRun": True, "host": re.sub(r"^https?://([^/]+).*", r"\1", page.url),
                            "matches": found}
                typed_pw = False
                email_tries = 0
                sent = None
                deadline = time.time() + SIGNIN_TIMEOUT_S
                while time.time() < deadline:
                    if host in (page.url or "") and await _signed_in(page, host):
                        # Close the loop on her phone: the number she entered
                        # worked. Silent when nothing was typed (already in).
                        if typed_pw or sent is not None:
                            notify("D2L sign-in", "Signed in to D2L")
                        return {"ok": True, "signedIn": True}
                    if typed_pw and await _first(page, S.get("password_error")):
                        _mark(host, bad=True)
                        notify("D2L sign-in failed",
                               "Your saved D2L password was rejected. Save it again in StudyOS > Brightspace.")
                        return {"ok": False, "kind": "login_bad", "error": "The saved D2L password was rejected."}
                    if await _first(page, S.get("username_error")):
                        # Only a rejection of the saved email itself is "bad".
                        # Microsoft shows the same box for an EMPTY field (the
                        # page cleared it while loading): type it again then.
                        em = await _first(page, S.get("email"))
                        val = (await em.input_value()).strip().lower() if em else ""
                        if val and val == rec["email"].strip().lower():
                            _mark(host, bad=True)
                            notify("D2L sign-in failed",
                                   "Your saved D2L email was not recognised. Save it again in StudyOS > Brightspace.")
                            return {"ok": False, "kind": "login_bad", "error": "The saved D2L email was rejected."}
                    if await _first(page, S.get("kmsi_marker")):
                        box = await _first(page, S.get("kmsi_dont_ask"))
                        if box:
                            try:
                                await box.check(timeout=3000)
                            except Exception:
                                pass
                        await _click(page, S.get("kmsi_yes"))
                        await page.wait_for_timeout(2500)
                        continue
                    num = await _first(page, S.get("number"))
                    if num:
                        n = re.sub(r"\D", "", (await num.inner_text()) or "")
                        if n and n != sent:
                            sent = n
                            notify("D2L sign-in", f"Enter {n} in Microsoft Authenticator")
                        await page.wait_for_timeout(1500)
                        continue
                    if sent is None and await _first(page, S.get("approve_wait")):
                        sent = ""
                        notify("D2L sign-in", "Approve the sign-in in Microsoft Authenticator")
                        await page.wait_for_timeout(1500)
                        continue
                    pwd = await _first(page, S.get("password"))
                    if pwd and not typed_pw:
                        await _settle(page)
                        await pwd.fill(rec["password"])
                        if not await pwd.input_value():
                            continue           # not taken yet; nothing sent, so retrying is safe
                        typed_pw = True        # submitted once per attempt, never again
                        await _click(page, S.get("submit"))
                        await page.wait_for_timeout(2500)
                        continue
                    em = await _first(page, S.get("email"))
                    if em and not typed_pw and (await em.input_value()).strip().lower() != rec["email"].strip().lower():
                        email_tries += 1
                        if email_tries > 4:
                            return {"ok": False, "kind": "signin_failed",
                                    "error": "The sign-in page would not take the email."}
                        await _settle(page)
                        await em.fill(rec["email"])
                        if (await em.input_value()).strip().lower() == rec["email"].strip().lower():
                            await _click(page, S.get("submit"))
                        await page.wait_for_timeout(2500)
                        continue
                    tile = page.locator("div[role='listitem'], div[role='button']").filter(has_text=rec["email"])
                    if await tile.count():
                        try:
                            await tile.first.click(timeout=5000)
                        except Exception:
                            pass
                        await page.wait_for_timeout(2500)
                        continue
                    await page.wait_for_timeout(1000)
                notify("D2L sign-in timed out", "Open StudyOS > Brightspace and choose Sign in to D2L to try again.")
                return {"ok": False, "kind": "signin_timeout", "error": "Sign-in did not finish in time."}
            finally:
                await close_quietly(ctx)


def main():
    ap = argparse.ArgumentParser(description="StudyOS: read Brightspace deadlines")
    sub = ap.add_subparsers(dest="cmd", required=True)
    lg = sub.add_parser("login", help="open Brightspace so you can sign in once")
    lg.add_argument("--host", required=True)
    vf = sub.add_parser("verify", help="print each course's deadlines as JSON")
    vf.add_argument("--host", required=True)
    vf.add_argument("--ou", action="append", required=True, help="a D2L course id; repeat")
    vf.add_argument("--headful", action="store_true")
    ct = sub.add_parser("content", help="print each course's importable files as JSON (read only)")
    ct.add_argument("--host", required=True)
    ct.add_argument("--ou", action="append", required=True, help="a D2L course id; repeat")
    sv = sub.add_parser("save-login", help="save your D2L email + password in Windows Credential Manager")
    sv.add_argument("--host", required=True)
    sv.add_argument("--email", required=True)
    fg = sub.add_parser("forget-login", help="remove the saved D2L sign-in")
    fg.add_argument("--host", required=True)
    al = sub.add_parser("auto-login", help="sign in with the saved login; the code goes to your phone")
    al.add_argument("--host", required=True)
    al.add_argument("--dry-run", action="store_true",
                    help="load the sign-in page and report which selectors match; types nothing")
    a = ap.parse_args()
    try:
        if a.cmd == "save-login":
            out = save_login(a.host, a.email, getpass.getpass("D2L password (not shown): "))
        elif a.cmd == "forget-login":
            out = forget_login(a.host)
        elif a.cmd == "auto-login":
            out = asyncio.run(auto_login(a.host, force=True, dry_run=a.dry_run))
        elif a.cmd == "login":
            out = asyncio.run(login(a.host))
        elif a.cmd == "content":
            out = asyncio.run(list_content(a.host, a.ou))
        else:
            out = asyncio.run(verify(a.host, a.ou, headful=a.headful))
    except DriverError as e:
        out = {"ok": False, "kind": e.kind, "error": e.message}
    print(json.dumps(out, ensure_ascii=False, indent=1), flush=True)
    sys.exit(0 if out.get("ok") else 1)


if __name__ == "__main__":
    main()
