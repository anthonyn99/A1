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
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
import time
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


async def _open(pw, host: str, *, visible: bool):
    ctx = await launch(pw, SITE, headless=not visible, visible=visible)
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


def main():
    ap = argparse.ArgumentParser(description="StudyOS: read Brightspace deadlines")
    sub = ap.add_subparsers(dest="cmd", required=True)
    lg = sub.add_parser("login", help="open Brightspace so you can sign in once")
    lg.add_argument("--host", required=True)
    vf = sub.add_parser("verify", help="print each course's deadlines as JSON")
    vf.add_argument("--host", required=True)
    vf.add_argument("--ou", action="append", required=True, help="a D2L course id; repeat")
    vf.add_argument("--headful", action="store_true")
    a = ap.parse_args()
    try:
        out = asyncio.run(login(a.host) if a.cmd == "login" else verify(a.host, a.ou, headful=a.headful))
    except DriverError as e:
        out = {"ok": False, "kind": e.kind, "error": e.message}
    print(json.dumps(out, ensure_ascii=False, indent=1), flush=True)
    sys.exit(0 if out.get("ok") else 1)


if __name__ == "__main__":
    main()
