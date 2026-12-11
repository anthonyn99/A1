"""StudyOS browser driver — run a prompt against a logged-in chat UI.

Drives Claude (or Gemini) as *yourself*, using the subscription you already pay
for, instead of a per-token API key. It attaches a file, sends a prompt,
waits for the answer to actually finish, and returns it as markdown.

── WHY THIS EXISTS SEPARATELY FROM MAGI ───────────────────────────────────────
MAGI (in this same repo) does this already, and this file deliberately does NOT
import from it or call its HTTP API. Two reasons:

  1. MAGI is a *council* — it fans one question out to four providers and
     synthesises them. StudyOS wants one good answer from one provider. Different shape, different failure modes.
  2. Coupling StudyOS's pipeline to MAGI's server means StudyOS breaks whenever
     MAGI is mid-refactor, not running, or on a different port.

What IS taken from MAGI is the hard-won *mechanism*: the selector fallback
lists, the four-layer completion gate, the DOM→markdown walker, and the specific
timing constants that were measured against real failures. Those are documented
at each use site. Re-deriving them would mean re-discovering the same bugs.

── THE ETHICAL LINE ───────────────────────────────────────────────────────────
This automates "type into a box I am already logged into". It does NOT:
  - solve CAPTCHAs or bot challenges
  - automate logging in
  - bypass a rate limit
Any of those appearing is a hard stop with a message asking for a human. That
line is deliberate; keep it.

Note that automating a chat web UI may violate the site's terms of service. That
is the operator's call to make for their own account.

── USAGE ──────────────────────────────────────────────────────────────────────
    python driver.py login  --site claude
    python driver.py ask    --site claude --prompt-file p.txt --attach deck.pdf
    python driver.py doctor --site claude
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

# Console programs started from pythonw get a window of their own unless told
# not to: each one flashed a CMD box and stole the keyboard (2026-12-01).
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

import winhide

try:
    import yaml
except ImportError:
    print(json.dumps({"ok": False, "error": "pyyaml missing — pip install pyyaml"}))
    sys.exit(2)

try:
    from playwright.async_api import async_playwright
except ImportError:
    print(json.dumps({"ok": False, "error": "playwright missing — pip install playwright && playwright install chromium"}))
    sys.exit(2)

# stdout/stderr carry this tool's entire result as one line of JSON, and
# Instagram captions routinely contain emoji. A Windows console defaults to
# cp1252, which raises UnicodeEncodeError while printing them — turning a
# finished harvest into a traceback and a non-zero exit. Reconfigure both
# streams to UTF-8 so the result is always printable; errors="backslashreplace"
# keeps a byte that still cannot be encoded from killing the process.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    except Exception:
        pass   # pythonw has no console: streams may be None or unreconfigurable

HERE = Path(__file__).resolve().parent
CONFIG = HERE / "selectors.yaml"
PROFILES = HERE / "profiles"          # one per site; never your real Chrome profile
ARTIFACTS = HERE / "artifacts"        # HTML/screenshot dumps when something fails

# How long Chrome gets to start before the launch is treated as hung.
# `launch_persistent_context` has NO default timeout, so without this a launch
# that never completes blocks the run forever with no output — measured at six
# silent minutes on 2026-09-23. Generous: a cold profile on a busy machine can
# legitimately take ~20s, and a false positive here costs a needless retry.
LAUNCH_TIMEOUT_S = 90

# Long prompts are pasted rather than typed: typing 2,000+ characters at "human
# speed" is both implausible and glacially slow.
PASTE_THRESHOLD = 800


# ── Config ────────────────────────────────────────────────────────────────────
@dataclass
class Site:
    id: str
    display_name: str
    url: str
    headless_ok: bool = False
    input: list[str] = field(default_factory=list)
    submit: list[str] = field(default_factory=list)
    send_key: str = "Enter"
    file_input: list[str] = field(default_factory=list)
    assistant_turn: list[str] = field(default_factory=list)
    stop_button: list[str] = field(default_factory=list)
    streaming_marker: list[str] = field(default_factory=list)
    ready_selector: list[str] = field(default_factory=list)
    strip_patterns: list[str] = field(default_factory=list)
    login_selectors: list[str] = field(default_factory=list)
    rate_limit_selectors: list[str] = field(default_factory=list)
    challenge_selectors: list[str] = field(default_factory=list)
    poll_ms: int = 700
    stability_samples: int = 4
    confirm_samples: int = 3
    stall_timeout_s: int = 90
    hard_timeout_s: int = 600


def load_site(site_id: str) -> Site:
    with open(CONFIG, encoding="utf-8") as fh:
        cfg = yaml.safe_load(fh)
    raw = (cfg.get("sites") or {}).get(site_id)
    if not raw:
        have = ", ".join((cfg.get("sites") or {}).keys())
        raise SystemExit(f"unknown site {site_id!r}; configured: {have}")
    known = {f for f in Site.__dataclass_fields__ if f != "id"}
    return Site(id=site_id, **{k: v for k, v in raw.items() if k in known})


@dataclass
class ReelsSite:
    """A saved-collection harvester (Instagram), not a chat box and not a wizard.

    A second shape beside Site, kept separate because an infinite-scroll grid harvest has nothing in common with either
    but the browser. Widening one of them would add a dozen fields the other
    paths must know to ignore.

    ── THE ONE SHARED CONTRACT ────────────────────────────────────────────────
    check_blockers() reads exactly five attributes: `id`, `display_name`,
    `login_selectors`, `rate_limit_selectors` and `challenge_selectors`. They
    are spelled identically here so the ethical stop — challenge and rate limit
    detected, never solved — works on this path unmodified. Renaming one here
    silently removes that check from the scraper, so test_driver.py pins it.
    """

    id: str
    display_name: str
    url: str
    headless_ok: bool = False
    saved_url: str = ""

    # The grid.
    grid_container: list[str] = field(default_factory=list)
    reel_link: list[str] = field(default_factory=list)
    reel_thumb: list[str] = field(default_factory=list)
    reel_caption: list[str] = field(default_factory=list)

    # Readiness / end-of-feed. loading_more OUTRANKS everything — see
    # _harvest_reels: a spinner still on screen must never read as "done".
    loading_more: list[str] = field(default_factory=list)
    empty_sentinel: list[str] = field(default_factory=list)

    # Sentinels — the five-attribute contract above.
    login_selectors: list[str] = field(default_factory=list)
    rate_limit_selectors: list[str] = field(default_factory=list)
    challenge_selectors: list[str] = field(default_factory=list)

    # Pacing. Ranges, not constants: a fixed delay is a recognisable pattern.
    scroll_pause_s: list[float] = field(default_factory=lambda: [1.5, 4.0])
    settle_pause_s: list[float] = field(default_factory=lambda: [0.8, 2.0])
    max_scrolls: int = 40
    stall_polls: int = 3
    poll_ms: int = 1200
    nav_timeout_s: int = 60
    # Bounds for the loading-wait branch and for the harvest as a whole. Both
    # exist because `max_scrolls` does not bound a branch that never scrolls.
    max_waits: int = 12
    harvest_timeout_s: int = 600


def load_reels_site(site_id: str) -> ReelsSite:
    with open(CONFIG, encoding="utf-8") as fh:
        cfg = yaml.safe_load(fh)
    raw = (cfg.get("reels") or {}).get(site_id)
    if not raw:
        have = ", ".join((cfg.get("reels") or {}).keys())
        raise SystemExit(f"unknown reels site {site_id!r}; configured: {have}")
    known = {f for f in ReelsSite.__dataclass_fields__ if f != "id"}
    return ReelsSite(id=site_id, **{k: v for k, v in raw.items() if k in known})


def is_reels_site(site_id: str) -> bool:
    """True when this id names a saved-collection harvester.

    Without it `login --site instagram` would hit
    load_site(), die with "unknown site", and make the one sanctioned way to
    authenticate this path impossible.
    """
    try:
        with open(CONFIG, encoding="utf-8") as fh:
            cfg = yaml.safe_load(fh)
    except Exception:
        return False
    return site_id in (cfg.get("reels") or {})


class DriverError(Exception):
    """Carries a machine-readable `kind` so callers can branch without regexes."""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind
        self.message = message


# ── Selector resolution ───────────────────────────────────────────────────────
async def resolve(page, candidates, timeout_ms=0, require_visible=True):
    """First candidate that matches (and is visible, if required). None if none.

    Deliberately dumb: it never guesses or repairs a selector. A miss is reported
    as a miss, because silently matching the wrong element means scraping the
    wrong text and presenting it as a real answer.
    """
    deadline = time.monotonic() + (timeout_ms / 1000)
    while True:
        for sel in candidates or []:
            try:
                loc = page.locator(sel)
                count = await loc.count()
                if count == 0:
                    continue
                if require_visible and not await loc.first.is_visible():
                    continue
                return {"selector": sel, "locator": loc, "count": count}
            except Exception:
                continue
        if time.monotonic() >= deadline:
            return None
        await asyncio.sleep(0.15)


async def any_matches(page, candidates) -> bool:
    for sel in candidates or []:
        try:
            if await page.locator(sel).count() > 0:
                return True
        except Exception:
            continue
    return False


# ── DOM → markdown ────────────────────────────────────────────────────────────
# Read the DOM, not inner_text(). The site already rendered the model's markdown
# into real elements; flattening to text destroys every structural marker the
# slide-coverage verifier keys on ("## Slide 7"). Runs as ONE evaluate call so
# the page is walked atomically — a React re-render mid-walk either throws or is
# invisible, never stitches a half-updated tree together.
DOM_TO_MARKDOWN_JS = r"""
(el) => {
  const SKIP = new Set(['BUTTON','SVG','PATH','SCRIPT','STYLE','NOSCRIPT']);
  const inline = (n) => {
    if (n.nodeType === 3) return n.nodeValue;
    if (n.nodeType !== 1 || SKIP.has(n.tagName)) return '';
    const kids = () => Array.from(n.childNodes).map(inline).join('');
    switch (n.tagName) {
      case 'BR':     return '\n';
      case 'B': case 'STRONG': return '**' + kids() + '**';
      case 'I': case 'EM':     return '*' + kids() + '*';
      case 'CODE':   return n.closest('pre') ? kids() : '`' + kids() + '`';
      case 'MARK':   return '==' + kids() + '==';
      case 'A': {
        const h = n.getAttribute('href');
        return h ? '[' + kids() + '](' + h + ')' : kids();
      }
      default: return kids();
    }
  };
  const block = (n, depth) => {
    if (n.nodeType === 3) return n.nodeValue.trim() ? n.nodeValue : '';
    if (n.nodeType !== 1 || SKIP.has(n.tagName)) return '';
    const kids = () => Array.from(n.childNodes).map(c => block(c, depth)).join('');
    switch (n.tagName) {
      case 'H1': return '\n# '      + inline(n).trim() + '\n';
      case 'H2': return '\n## '     + inline(n).trim() + '\n';
      case 'H3': return '\n### '    + inline(n).trim() + '\n';
      case 'H4': return '\n#### '   + inline(n).trim() + '\n';
      case 'H5': return '\n##### '  + inline(n).trim() + '\n';
      case 'H6': return '\n###### ' + inline(n).trim() + '\n';
      case 'P':  return '\n' + inline(n).trim() + '\n';
      case 'BLOCKQUOTE':
        return '\n' + inline(n).trim().split('\n').map(l => '> ' + l).join('\n') + '\n';
      case 'PRE': {
        const code = n.querySelector('code');
        const lang = code ? (code.className.match(/language-([\w+-]+)/) || [,''])[1] : '';
        return '\n```' + lang + '\n' + (n.innerText || '').replace(/\n$/, '') + '\n```\n';
      }
      case 'UL': case 'OL': {
        const ordered = n.tagName === 'OL';
        let i = 0, out = '\n';
        for (const li of Array.from(n.children)) {
          if (li.tagName !== 'LI') continue;
          i++;
          const pad = '  '.repeat(depth);
          const nested = Array.from(li.children).filter(c => c.tagName === 'UL' || c.tagName === 'OL');
          const own = Array.from(li.childNodes)
            .filter(c => !(c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL')))
            .map(inline).join('').trim();
          out += pad + (ordered ? i + '. ' : '- ') + own + '\n';
          for (const sub of nested) out += block(sub, depth + 1);
        }
        return out;
      }
      case 'TABLE': {
        const rows = Array.from(n.querySelectorAll('tr'));
        if (!rows.length) return '';
        let out = '\n';
        rows.forEach((tr, ri) => {
          const cells = Array.from(tr.children).map(td => inline(td).trim().replace(/\|/g, '\\|'));
          out += '| ' + cells.join(' | ') + ' |\n';
          if (ri === 0) out += '| ' + cells.map(() => '---').join(' | ') + ' |\n';
        });
        return out + '\n';
      }
      case 'HR': return '\n---\n';
      default:   return kids();
    }
  };
  return block(el, 0).replace(/\n{3,}/g, '\n\n').trim();
}
"""


# ── Browser launch ────────────────────────────────────────────────────────────
def chrome_version() -> str:
    """Read the installed Chrome version so the spoofed UA never drifts stale."""
    for cmd in (
        r'(Get-Item "C:\Program Files\Google\Chrome\Application\chrome.exe").VersionInfo.ProductVersion',
        r'(Get-Item "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe").VersionInfo.ProductVersion',
    ):
        try:
            out = subprocess.run(["powershell", "-NoProfile", "-Command", cmd],
                                 capture_output=True, text=True, timeout=10, creationflags=NO_WINDOW)
            v = (out.stdout or "").strip()
            if re.match(r"^\d+\.", v):
                return v
        except Exception:
            continue
    return "141.0.0.0"


def headless_user_agent() -> str:
    """Headless Chrome's UA literally contains 'HeadlessChrome/141...' instead of
    'Chrome/141...', and that single token is what Cloudflare's check keys on.
    Strip it and the same headless browser loads normally.

    Narrowly scoped to one fingerprinting signal — this is not a CAPTCHA solver.
    Whether it still works depends on Cloudflare's current rules; if a real
    challenge appears anyway, we stop and ask for a human.
    """
    return (f"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            f"(KHTML, like Gecko) Chrome/{chrome_version()} Safari/537.36")


async def launch(pw, site, headless: bool, visible: bool = False):
    """Persistent per-site profile, real Chrome.

    launch_persistent_context (not launch() + storage_state) because a persistent
    user-data dir keeps IndexedDB and refresh tokens; the cookie-JSON approach
    drops them, which is why those sessions die within days. Log in once by hand
    and the profile stays authenticated for weeks, like a normal browser.

    """
    profile = PROFILES / site.id
    profile.mkdir(parents=True, exist_ok=True)

    # Keep the profile healthy before Chrome opens it, not after it breaks.
    # Only safe while nothing holds the profile — deleting a live browser's
    # cache corrupts the logged-in session this whole design exists to keep.
    if not _profile_holder_pids(profile):
        try:
            groom_profile(profile)
        except Exception as e:                      # noqa: BLE001
            # Hygiene must never be the reason a run cannot start.
            print(f"[driver] profile grooming skipped: {str(e)[:120]}",
                  file=sys.stderr, flush=True)
    args = [
        "--disable-blink-features=AutomationControlled",
        "--no-first-run",
        "--no-default-browser-check",
    ]
    if headless:
        args.append(f"--user-agent={headless_user_agent()}")
    if not visible:
        # Headful but parked off-screen: fully real and rendering, just not on
        # anyone's monitor. The practical answer to a site that detects headless.
        # Headless gets it too: Chrome's new headless can still own a frame with
        # a taskbar button, and winhide finds a parked frame before its pid.
        args.append("--window-position=-32000,-32000")

    extra = {}

    # BOUNDED, AND RETRIED ONCE AFTER CLEARING A STALE PROFILE LOCK.
    #
    # MEASURED (2026-09-23): a headless launch hung with no output and no
    # browser process — the run sat idle for six minutes before it was killed,
    # while a headful launch moments later started Chrome in under 15 seconds.
    # `launch_persistent_context` has no default timeout, so a launch that never
    # completes blocks the whole run forever and reports nothing.
    #
    # The usual cause is profile contention: a Chrome from a previous run has
    # not fully exited and still holds this user-data dir, which normally
    # surfaces as "Opening in existing browser session" (exit code 21) but can
    # also just hang. Chrome marks ownership with SingletonLock/-Cookie/-Socket
    # in the profile root; when no live process holds the profile, those are
    # stale and safe to remove.
    #
    # Deliberately NOT killing Chrome by image name — that would take down the
    # user's own browser. Only processes whose command line names THIS profile
    # count as holders, which is the same discrimination rule the staging-dir
    # cleanup uses: identify the owner, never guess from a name.
    async def _launch():
        return await pw.chromium.launch_persistent_context(
            user_data_dir=str(profile),
            channel="chrome",
            headless=headless,
            args=args,
            viewport={"width": 1280, "height": 900},
            **extra,
        )

    async def _bounded():
        try:
            return await asyncio.wait_for(_launch(), timeout=LAUNCH_TIMEOUT_S)
        except (asyncio.TimeoutError, Exception) as first:
            # Only a hang or a contention error earns a second attempt. Anything
            # else (a missing Chrome, a bad flag) would fail identically twice.
            contention = isinstance(first, asyncio.TimeoutError) or _is_profile_busy(first)
            if not contention:
                raise
            freed = _free_stale_profile(profile)
            print(f"[driver] browser launch did not complete "
                  f"({type(first).__name__}); cleared {freed} stale profile lock(s) "
                  f"and retrying once", file=sys.stderr, flush=True)
            try:
                return await asyncio.wait_for(_launch(), timeout=LAUNCH_TIMEOUT_S)
            except asyncio.TimeoutError:
                raise DriverError(
                    "browser_launch_failed",
                    f"Chrome did not start within {LAUNCH_TIMEOUT_S}s, twice, for "
                    f"the '{site.id}' profile. Close any Chrome window still using "
                    f"it ({profile}) and run again. Nothing was generated or "
                    f"downloaded, so no quota was spent.") from first

    # Off-screen still means a taskbar button (and so can new headless), and
    # Chrome opens new frames mid-run; keep them all hidden until
    # close_quietly (winhide.py).
    hider = None
    if not visible:
        hider = winhide.KeepHidden(lambda: _profile_holder_pids(profile)).start()
    try:
        ctx = await _bounded()
    except BaseException:
        if hider is not None:
            hider.stop()
        raise
    if hider is not None:
        _HIDERS[id(ctx)] = hider
    return ctx


# The taskbar hider of each live context, stopped by close_quietly.
_HIDERS: dict[int, "winhide.KeepHidden"] = {}


def _is_profile_busy(exc: Exception) -> bool:
    """True when a launch failure is Chrome refusing to share a profile.

    Matched on the message because Playwright raises a generic Error for it.
    """
    m = str(exc).lower()
    return ("existing browser session" in m
            or "singletonlock" in m
            or "profile appears to be in use" in m
            or "failed to launch" in m and "exit code 21" in m)


def _free_stale_profile(profile: Path) -> int:
    """Remove Chrome's ownership markers IF no live process holds the profile.

    Returns how many were removed. Zero means something is genuinely using it,
    and the caller should NOT keep trying — deleting a live browser's lock
    corrupts the profile that holds the logged-in session.
    """
    holder = _profile_holder_pids(profile)
    if holder:
        print(f"[driver] profile {profile.name} is held by live pid(s) "
              f"{sorted(holder)}; leaving its locks alone",
              file=sys.stderr, flush=True)
        return 0
    removed = 0
    for name in ("SingletonLock", "SingletonCookie", "SingletonSocket"):
        p = profile / name
        try:
            if p.exists() or p.is_symlink():
                p.unlink()
                removed += 1
        except OSError:
            pass
    return removed


def _profile_holder_pids(profile: Path) -> set[int]:
    """PIDs of live processes whose command line names this profile.

    By COMMAND LINE, never by image name: killing or even counting "chrome"
    generally would sweep in the user's own browser.
    """
    if os.name != "nt":
        return set()
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             "Get-CimInstance Win32_Process -Filter \"Name LIKE 'chrome%'\" | "
             "Where-Object { $_.CommandLine -like '*" + profile.name + "*' } | "
             "Select-Object -ExpandProperty ProcessId"],
            capture_output=True, text=True, timeout=15, creationflags=NO_WINDOW)
        return {int(x) for x in out.stdout.split() if x.strip().isdigit()}
    except Exception:                               # noqa: BLE001
        return set()


# Caches Chrome rebuilds on demand. None of these holds a cookie, a token or
# any part of the logged-in session — that lives in Default/Cookies,
# Default/Login Data, Default/Local Storage and Local State, none of which is
# listed here or ever touched.
_DISPOSABLE_PROFILE_PATHS = (
    "BrowserMetrics", "DeferredBrowserMetrics", "Crashpad",
    "CrashpadMetrics-active.pma", "GrShaderCache", "ShaderCache",
    "GPUPersistentCache", "optimization_guide_model_store", "Snapshots",
    "component_crx_cache", "extensions_crx_cache",
    "Default/Cache", "Default/Code Cache", "Default/GPUCache",
    "Default/DawnGraphiteCache", "Default/DawnWebGPUCache",
    "Default/Service Worker/CacheStorage",
)

# TWO TRIGGERS, because size alone is the weaker signal.
#
# Measured an hour after a full groom: the profile was back to 94MB, 47MB of it
# `optimization_guide_model_store` — Chrome's ML models, large, legitimate, and
# nothing to do with the failure. A size-only rule set low enough to catch the
# real problem would therefore fire on every launch and delete useful caches
# forever.
#
# CRASH DUMPS are the signal that actually tracks the failure. The profile that
# killed every download had 37 of them; a healthy one has none. Chrome only
# writes a dump when a process died, so any accumulation means this profile is
# crashing — exactly the state that takes downloads with it.
# TUNED DOWN 2026-09-23 (second incident). The first thresholds were set from a
# single observation — 37 dumps, 296MB — and were far too loose: the next crash
# happened at **2 dumps and 99MB**, under both, so grooming never ran and the
# download died exactly as before.
#
# The lesson is that these are not "how bad is it" gauges. A profile that has
# crashed AT ALL is already in the state that kills downloads; waiting for a
# fifth dump just means four more dead decks. One dump is the signal.
PROFILE_BLOAT_MB = 150          # real bloat measured at 296MB; crashed again at 99MB
PROFILE_MAX_CRASH_DUMPS = 0     # ANY dump means this profile has already crashed


def _dir_size_mb(path: Path) -> float:
    total = 0
    try:
        for p in path.rglob("*"):
            try:
                if p.is_file():
                    total += p.stat().st_size
            except OSError:
                pass
    except OSError:
        return 0.0
    return total / (1024 * 1024)


def groom_profile(profile: Path, *, force: bool = False) -> float:
    """Drop Chrome's disposable caches when a profile has bloated.

    ── WHY THIS RUNS AUTOMATICALLY ────────────────────────────────────────────
    MEASURED 2026-09-23, and it cost most of a day: every deck download died
    early (348KB, 819KB, 890KB, 939KB) and looked like a NotebookLM stall, a
    selector drift or a popup bug. It was none of those. The profile had grown
    to 296MB — 41MB of BrowserMetrics, 37 Crashpad dumps — and Chrome
    disconnected within ~2s of ANY large download starting. The isolating
    proof: identical code and URL, a FRESH profile completed 8MB while this one
    died at 63KB. After grooming (296MB -> 3.9MB) the very next fetch pulled
    the full 16MB deck.

    Left as a note in a runbook this would rot, and the failure it prevents is
    indistinguishable from a site problem — precisely the kind of thing a human
    should never be asked to remember. So it runs on every launch, costs a
    directory walk, and does nothing until the profile is genuinely bloated.

    Returns the MB reclaimed (0.0 when nothing needed doing).

    NEVER removes anything holding the session: cookies, tokens, Local Storage
    and Local State are untouched, so the login survives. Callers must ensure
    no Chrome is running on this profile — deleting a live browser's cache
    corrupts it.
    """
    if not profile.exists():
        return 0.0
    try:
        dumps = len(list((profile / "Crashpad" / "reports").glob("*.dmp")))
    except OSError:
        dumps = 0
    before = _dir_size_mb(profile)
    # Either trigger is enough. Crash dumps are the precise signal; size is the
    # backstop for a profile that bloats without crashing yet.
    if not force and before < PROFILE_BLOAT_MB and dumps <= PROFILE_MAX_CRASH_DUMPS:
        return 0.0
    if dumps > PROFILE_MAX_CRASH_DUMPS:
        print(f"[driver] '{profile.name}' profile has {dumps} crash dumps — "
              f"grooming before Chrome kills another download",
              file=sys.stderr, flush=True)
    # KEEP THE NEWEST DUMP BEFORE DELETING THE REST.
    #
    # Grooming runs at launch, so it deletes the dump written by the PREVIOUS
    # run — the one piece of evidence explaining why that run died. Measured
    # 2026-09-23: nine consecutive failures, each reporting "has 1 crash
    # dumps", and every attempt to read one found zero, because this function
    # had just removed it. Diagnosis was impossible by construction.
    try:
        reports = profile / "Crashpad" / "reports"
        dumps = sorted(reports.glob("*.dmp"), key=lambda f: f.stat().st_mtime)
        if dumps:
            keep = ARTIFACTS / "last-browser-crash.dmp"
            keep.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(dumps[-1], keep)
    except Exception:                               # noqa: BLE001
        pass

    for rel in _DISPOSABLE_PROFILE_PATHS:
        target = profile / rel
        try:
            if target.is_dir():
                shutil.rmtree(target, ignore_errors=True)
            elif target.exists():
                target.unlink()
        except OSError:
            pass
    freed = before - _dir_size_mb(profile)
    if freed > 0:
        print(f"[driver] groomed '{profile.name}' profile: {before:.0f}MB -> "
              f"{before - freed:.0f}MB (a bloated profile kills large "
              f"downloads; login preserved)", file=sys.stderr, flush=True)
    return freed


async def close_quietly(ctx) -> None:
    """Close a browser context without ever failing the run.

    MEASURED (2026-09-23): a fetch downloaded the deck in full — 16,213,300
    bytes, valid %PDF- header, %%EOF trailer, 15 pages on disk — and then
    reported `{"ok": false, "kind": "unexpected"}` because the `finally:
    await ctx.close()` raised "Target page, context or browser has been
    closed". The browser had already gone away; closing it again is a no-op
    that happens to throw.

    That turns a SUCCESS into a FAILURE after the work is done, which is the
    worst possible direction for this error to point: the bridge would refuse
    to file a deck it actually has, and a retry would go looking for a deck
    that is already sitting in outputs/.

    Teardown is not part of the result. Swallow it.
    """
    try:
        await ctx.close()
    except Exception as e:                          # noqa: BLE001
        print(f"[driver] ignoring teardown error: {str(e)[:120]}",
              file=sys.stderr, flush=True)
    hider = _HIDERS.pop(id(ctx), None)
    if hider is not None:
        hider.stop()


async def save_artifacts(page, tag: str) -> str:
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    base = ARTIFACTS / f"{tag}-{stamp}"
    try:
        (base.with_suffix(".html")).write_text(await page.content(), encoding="utf-8")
        await page.screenshot(path=str(base.with_suffix(".png")), full_page=False)
    except Exception:
        pass
    return str(base)


# ── Sentinels ─────────────────────────────────────────────────────────────────
async def check_blockers(page, site: Site, *, pre_send: bool):
    """Fail fast and loudly. Never try to solve a challenge or log in."""
    if await any_matches(page, site.challenge_selectors):
        raise DriverError("bot_challenge",
                          f"{site.display_name} showed a human-verification challenge. "
                          f"Run:  python driver.py login --site {site.id}")
    if await any_matches(page, site.rate_limit_selectors):
        raise DriverError("rate_limited",
                          f"{site.display_name} says the usage limit is reached. Wait for the reset.")
    # Only pre-send: several UIs keep a permanent "Log in" control visible in the
    # sidebar even while happily answering, so checking mid-answer aborts healthy
    # runs. A session that genuinely dies mid-generation surfaces as a stall.
    if pre_send and await any_matches(page, site.login_selectors):
        raise DriverError("needs_login",
                          f"Not signed in to {site.display_name}. Run:  python driver.py login --site {site.id}")


# ── Send ──────────────────────────────────────────────────────────────────────
async def type_prompt(page, box, text: str):
    """Real keyboard events only.

    NEVER set .value / .textContent: these composers are React/ProseMirror/Quill
    based and listen for input events. Assigning directly leaves the framework's
    state unaware, so the send button stays disabled and nothing sends.

    Newlines go as Shift+Enter — plain Enter SUBMITS. Typing "a\\nb\\nc" with
    literal newlines sends "a" and abandons "bc" in the box.
    """
    await box.click()
    # Clear any stale draft the profile kept from a previous run.
    await page.keyboard.press("Control+A")
    await page.keyboard.press("Delete")

    if len(text) >= PASTE_THRESHOLD:
        # A person would paste this much. CDP insertText fires the input events
        # the framework needs, unlike a direct value assignment.
        cdp = await page.context.new_cdp_session(page)
        for i, line in enumerate(text.split("\n")):
            if i:
                await page.keyboard.press("Shift+Enter")
            if line:
                await cdp.send("Input.insertText", {"text": line})
        return

    for line_i, line in enumerate(text.split("\n")):
        if line_i:
            await page.keyboard.press("Shift+Enter")
        i = 0
        while i < len(line):
            n = random.randint(18, 60)
            await page.keyboard.type(line[i:i + n], delay=random.uniform(8, 26))
            i += n
            if random.random() < 0.25:
                await asyncio.sleep(random.uniform(0.12, 0.45))


async def attach_files(page, site: Site, paths: list[Path]):
    """Attach before typing — how a person uses the composer."""
    if not paths:
        return
    box = await resolve(page, site.file_input, timeout_ms=3000, require_visible=False)
    if not box:
        raise DriverError("no_file_input",
                          f"No file input matched on {site.display_name}; "
                          f"{len(paths)} attachment(s) could not be sent.")
    await box["locator"].first.set_input_files([str(p) for p in paths])
    # The site renders the preview and finishes reading the file asynchronously
    # after set_input_files resolves; sending immediately can drop the upload.
    await asyncio.sleep(2.5)


# ── Completion ────────────────────────────────────────────────────────────────
async def read_latest(page, site: Site) -> tuple[str, int]:
    r = await resolve(page, site.assistant_turn, timeout_ms=0, require_visible=False)
    if not r or r["count"] == 0:
        return "", 0
    node = r["locator"].nth(r["count"] - 1)
    try:
        return ((await node.evaluate(DOM_TO_MARKDOWN_JS)) or "").strip(), r["count"]
    except Exception:
        # Node swapped mid-read by a re-render: treat as "not ready", fall back
        # to plain text so a serializer failure degrades rather than losing it.
        try:
            return (await node.inner_text()).strip(), r["count"]
        except Exception:
            return "", r["count"]


async def wait_for_completion(page, site: Site, baseline: tuple[str, int],
                              saw_active: bool = False) -> dict:
    """Four layered gates. See the module docstring of MAGI's completion.py.

    1. BASELINE. Snapshot turn count AND last-turn text before sending. Two UI
       shapes exist: append-style (a new node per answer -> count grows) and
       fill-style (an empty node pre-rendered, answer streams into it -> count
       never changes). Without checking BOTH, a race returns the PREVIOUS
       answer and it looks completely valid. This is the nastiest failure here.
    2. STREAMING MARKER / STOP BUTTON appearing then clearing — the site telling
       us directly that it finished. The only semantically clean signals.
    3. CONFIRM WINDOW. A cleared signal is necessary but not sufficient: some
       UIs emit a preamble, clear the flag while thinking, then stream the real
       answer into the same node. Require N consecutive identical polls AFTER
       the signal clears.
    4. STALL / HARD TIMEOUT so nothing hangs forever.
    """
    base_text, base_turns = baseline
    started = time.monotonic()
    last_text, last_growth = "", time.monotonic()
    stable = 0
    poll = site.poll_ms / 1000

    while True:
        await asyncio.sleep(poll)
        elapsed = time.monotonic() - started

        if elapsed > site.hard_timeout_s:
            return {"text": last_text, "reason": "hard_timeout", "clean": False}

        await check_blockers(page, site, pre_send=False)

        text, turns = await read_latest(page, site)

        # Gate 1 — must be a genuinely NEW answer, by either UI shape.
        is_new = turns > base_turns or (text and text != base_text)
        if not is_new:
            if time.monotonic() - last_growth > site.stall_timeout_s:
                return {"text": "", "reason": "stall_timeout", "clean": False}
            continue

        if text != last_text:
            last_text, last_growth, stable = text, time.monotonic(), 0
        else:
            stable += 1

        # Gate 2 — is the site still generating?
        active = False
        if site.streaming_marker and await any_matches(page, site.streaming_marker):
            active = True
        if not active and site.stop_button:
            r = await resolve(page, site.stop_button, timeout_ms=0, require_visible=True)
            active = bool(r)
        if active:
            saw_active = True
            stable = 0
            last_growth = time.monotonic()
            continue

        # Gate 3 — signal cleared; require sustained quiet before believing it.
        if saw_active:
            if stable >= site.confirm_samples and last_text:
                return {"text": last_text, "reason": "stream_marker", "clean": True}
        elif stable >= site.stability_samples and last_text:
            # Never saw a semantic signal — probably fine, but say so.
            return {"text": last_text, "reason": "stability", "clean": False}

        if time.monotonic() - last_growth > site.stall_timeout_s:
            return {"text": last_text, "reason": "stall_timeout", "clean": bool(last_text)}


def strip_trailing(text: str, patterns: list[str]) -> str:
    """Remove known chrome from an answer.

    Applied REPEATEDLY until nothing more matches, because the prefix patterns
    are anchored to the start of the text: Claude narrates several tool-use
    lines in a row when a file is attached, and a single pass removes only the
    first, leaving the rest at the top of the generated note.

    Bounded so a pattern that can match its own output cannot spin forever.
    """
    for _ in range(10):
        before = text
        for p in patterns or []:
            text = re.sub(p, "", text)
        if text == before:
            break
    return text.strip()


# ── Commands ──────────────────────────────────────────────────────────────────
async def cmd_ask(args) -> dict:
    site = load_site(args.site)
    prompt = Path(args.prompt_file).read_text(encoding="utf-8") if args.prompt_file else args.prompt
    if not prompt or not prompt.strip():
        raise DriverError("bad_input", "empty prompt")

    attachments = []
    for a in args.attach or []:
        p = Path(a)
        if not p.exists():
            raise DriverError("bad_input", f"attachment not found: {a}")
        attachments.append(p)

    headless = site.headless_ok and not args.headful
    async with async_playwright() as pw:
        ctx = await launch(pw, site, headless=headless)
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        try:
            await page.goto(site.url, wait_until="domcontentloaded", timeout=60000)
            if site.ready_selector:
                await resolve(page, site.ready_selector, timeout_ms=30000, require_visible=False)
            await check_blockers(page, site, pre_send=True)

            box = await resolve(page, site.input, timeout_ms=20000)
            if not box:
                path = await save_artifacts(page, f"{site.id}-no-input")
                raise DriverError("no_input", f"Composer not found on {site.display_name}. Artifacts: {path}")

            baseline = await read_latest(page, site)
            await attach_files(page, site, attachments)
            await type_prompt(page, box["locator"].first, prompt)

            sent = await resolve(page, site.submit, timeout_ms=4000)
            if sent:
                await sent["locator"].first.click()
            else:
                await page.keyboard.press(site.send_key)

            # Catch the generation signal before the main poll loop starts.
            # Measured against live Claude: both signals DO fire, but a short
            # answer can finish inside one 700ms poll, so the loop never sees
            # them and the result is downgraded to low-confidence "stability"
            # even though generation completed cleanly. Sampling fast for the
            # first couple of seconds closes that window. A long deck rewrite
            # never needed this; a short one silently lost its clean signal.
            saw_signal = False
            for _ in range(20):                       # 2s at 100ms
                await asyncio.sleep(0.1)
                if site.streaming_marker and await any_matches(page, site.streaming_marker):
                    saw_signal = True
                    break
                if site.stop_button and await resolve(page, site.stop_button, timeout_ms=0):
                    saw_signal = True
                    break

            out = await wait_for_completion(page, site, baseline, saw_active=saw_signal)
            text = strip_trailing(out["text"], site.strip_patterns)
            if not text:
                path = await save_artifacts(page, f"{site.id}-empty")
                raise DriverError("empty_answer", f"No answer captured ({out['reason']}). Artifacts: {path}")
            return {"ok": True, "site": site.id, "text": text,
                    "reason": out["reason"], "clean": out["clean"], "chars": len(text)}
        finally:
            await close_quietly(ctx)


class _RunLock:
    """One run at a time, enforced across PROCESSES.

    The bridge serialises its own jobs, but the CLI is a separate entry point
    and two overlapping runs fight over one Chrome profile — so this lives at
    the lowest level that both share. A stale lock (the process died without releasing) is detected
    by checking whether that pid is still alive, rather than by a timeout.
    """

    def __init__(self, path: Path):
        self.path = path

    def _stale(self) -> bool:
        try:
            pid = int(self.path.read_text(encoding="utf-8").strip())
        except Exception:
            return True
        if pid == os.getpid():
            return True
        try:
            # Signal 0 checks liveness without touching the process.
            out = subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 f"(Get-Process -Id {pid} -ErrorAction SilentlyContinue) -ne $null"],
                capture_output=True, text=True, timeout=10, creationflags=NO_WINDOW)
            return "True" not in (out.stdout or "")
        except Exception:
            return True

    def __enter__(self):
        if self.path.exists() and not self._stale():
            raise DriverError(
                "already_running",
                f"another run is already in progress (pid "
                f"{self.path.read_text(encoding='utf-8').strip()}). Two runs "
                f"would fight over one browser profile, so this one is "
                f"refusing to start. Wait for it, or stop it first.")
        self.path.write_text(str(os.getpid()), encoding="utf-8")
        return self

    def __exit__(self, *exc):
        try:
            if self.path.exists() and \
                    self.path.read_text(encoding="utf-8").strip() == str(os.getpid()):
                self.path.unlink()
        except Exception:
            pass
        return False


# ══════════════════════════════════════════════════════════════════════════════
# Saved-reels harvest (Instagram)
# ══════════════════════════════════════════════════════════════════════════════
# Results are POSTed to Veda's Worker (V1/workers/studyos-api /reels), which
# writes Firestore with the service account. NOTHING is stored locally and
# nothing is served over loopback: the widget reads only the cloud, so a phone
# behaves exactly like this PC.
#
# This module holds no Firebase credential and must never gain one — a scraper
# driving a logged-in Instagram session is exactly the process that should not
# also hold cloud write access. The Worker is the only thing with keys.

# ── THE CLOUD IS THE ONLY STORE ─────────────────────────────────────────────
# There is deliberately NO local reels file. The harvest POSTs straight to
# Veda's Worker (V1/workers/studyos-api, on her Cloudflare account) which writes
# Firestore with the service account, and every device reads from there. A local
# copy would be a second source of truth that only one machine can see, and the
# whole point of this path is that the phone works.
#
# The scrape itself cannot move to the cloud: Workers cannot drive a browser,
# and reading a saved collection needs a logged-in Instagram session. So this
# command is the one local step, and it stores nothing.
REELS_API = os.environ.get("REELS_API",
                           "https://studyos-api.vedapatel05.workers.dev/reels")
# Auth for that route. Set once:  setx REELS_KEY "<the REELS_KEY secret>"
REELS_KEY_ENV = "REELS_KEY"
# Cloudflare's browser-integrity check answers 1010 to urllib's default
# "Python-urllib/3.x" agent, which reads as a failed publish rather than a
# blocked one. A plain UA clears it; this is our own authenticated request to
# our own Worker, so nothing is being circumvented.
REELS_UA = "studyos-reels-harvester/1.0"

# Where thumbnail bytes live. Reachable from every device, unlike IG's signed
# CDN urls, which expire within days — storing one of those guarantees a broken
# image later, so the bytes are copied once and referenced by key.
FILES_API = os.environ.get(
    "REELS_FILES_API", "https://studyos-files.vedapatel05.workers.dev")

# Per-run upload ceiling. That KV namespace is free-plan (~1000 writes/DAY) and
# SHARED with StudyOS's own file uploads, so a greedy harvest would break file
# uploads somewhere completely unrelated. Reads are free, so an already-cached
# thumbnail costs nothing and a re-run is cheap.
REELS_THUMB_UPLOADS = 150


# Bounds the per-run thumbnail work the PAGE will do. The Workers KV namespace
# it uploads into is free-plan (~1000 writes/day) and SHARED with StudyOS file
# uploads, so an unbounded first run could burn the day's quota and break file
# uploads as a side effect. Reels past the cap are still recorded; they just
# collect their thumbnail on a later run.
REELS_THUMB_CAP = 60


def _pace(rng) -> float:
    """Sample a delay from a [lo, hi] pair.

    Ranges, not constants, everywhere a delay is used: the original MAGI sketch
    typed with a fixed 15ms delay, and a metronome is a recognisable pattern. A
    bare number is accepted too, so a config that hardcodes one still works.
    """
    try:
        lo, hi = float(rng[0]), float(rng[1])
    except (TypeError, IndexError, ValueError):
        try:
            return max(0.0, float(rng))
        except (TypeError, ValueError):
            return 0.0
    if hi < lo:
        lo, hi = hi, lo
    return random.uniform(lo, hi)


def shortcode_of(href: str):
    """The stable id in an Instagram permalink, or None.

    /reel/<code>/, /reels/<code>/ and /p/<code>/ all appear in a saved grid — a
    saved reel is sometimes filed under /p/ — and all three carry the same
    shortcode, which is what makes it a safe dedup key across them.

    A pure function so the dedup rule is testable without a browser.

    BOUNDED AT 12, AND THE SEGMENT MUST END. Instagram shortcodes are
    fixed-width base64url: 11 characters, or 12 on some older posts. The
    pattern used to be `{5,}` with no upper bound and no requirement that the
    path segment end, so anything path-safe that followed was swallowed into
    the code. OBSERVED 2026-09-17: one reel in Boosts stored as
    `DVomTTOEnkot0nscGQGISyTIassL9DojYviFsQ0` — the real code `DVomTTOEnko`
    plus a 28-char tracking blob. It still PLAYED (Instagram ignores trailing
    junk on a permalink, verified: both forms return HTTP 200), so nothing
    looked broken — but shortcode is the dedup key in merge_reels() and the
    thumbnail key in thumb_key(), so the same reel arriving once with a suffix
    and once without becomes two permanent entries that never reconcile, each
    with its own thumbnail upload. Capping the run and requiring the segment to
    end at / ? # or end-of-string makes the key stable no matter what IG
    appends.
    """
    if not href:
        return None
    m = re.search(r"/(?:reel|reels|p)/([A-Za-z0-9_-]{5,})", href)
    if not m:
        return None
    code = m.group(1)
    # Over-long means IG appended something to the segment (see above). Keep
    # the leading 11 — the real shortcode — rather than returning None, which
    # would silently DROP a genuinely saved reel from the harvest. Verified
    # against the live site: the 11-char prefix of the observed bad value
    # resolves to the same reel.
    return code[:11] if len(code) > 12 else code


def clean_caption(raw: str) -> str:
    """Instagram alt text reduced to the part worth reading in a 330px card.

    IG hands over the whole post body, which is typically a headline followed
    by spacer dots and a hashtag block:

        "Animation done by me for a game trailer!\n.\n.\n.\n#digitalart #art"

    The widget clamps to two lines, so rendered raw the card often shows "." or
    nothing but hashtags. MEASURED: 42 of the first 60 real captions look like
    this, so it is the normal case, not an edge case.

    Rules, in order:
      * split on newlines and drop spacer-only lines ('.', '·', '-', '')
      * drop lines that are purely hashtags/mentions — they carry no meaning
        at card size, and the reel is one tap away for anyone who wants them
      * keep the first surviving line as the headline
      * if NOTHING survives (a hashtag-only post), fall back to the original
        first non-empty line, because a wrong-looking caption still beats an
        empty card
      * strip trailing hashtags from the chosen line
      * collapse whitespace

    A pure function, so the rules are testable without a browser.
    """
    if not raw:
        return ""
    lines = [ln.strip() for ln in raw.replace("\r", "\n").split("\n")]
    spacer = {"", ".", "..", "...", "·", "-", "—", "_"}

    def is_tags_only(ln: str) -> bool:
        toks = ln.split()
        return bool(toks) and all(t.startswith(("#", "@")) for t in toks)

    kept = [ln for ln in lines if ln not in spacer and not is_tags_only(ln)]

    # An emoji-only opener ("🐿️🐿️🐿️") survives the filters above but says
    # nothing at card size, and the real sentence is usually the next line.
    # Prefer the first line that contains an actual word; fall back to the
    # emoji line rather than dropping the caption entirely.
    def has_word(ln: str) -> bool:
        return any(ch.isalnum() for ch in ln)

    head = next((ln for ln in kept if has_word(ln)),
                kept[0] if kept else
                next((ln for ln in lines if ln not in spacer), ""))

    # Trailing hashtags on the headline itself ("great tip #trading #fyp").
    toks = head.split()
    while toks and toks[-1].startswith(("#", "@")):
        toks.pop()
    out = " ".join(toks) if toks else head

    return " ".join(out.split())[:300]


def merge_reels(old, new):
    """Union by shortcode, newest metadata winning, order preserved.

    MERGE, never replace. A harvest that IG cut short mid-scroll returns a
    partial list, and replacing on that would silently drop reels the widget was
    already showing. New entries append, so the feed keeps a stable order
    between runs instead of reshuffling whenever IG reorders its grid.

    A field that came back empty this run does NOT clobber a good stored value:
    that is how a thumbKey collected on an earlier run survives a later harvest
    which skipped thumbnails because it hit the cap.
    """
    out = []
    index = {}
    for r in list(old or []) + list(new or []):
        code = (r or {}).get("shortcode")
        if not code:
            continue
        if code in index:
            merged = dict(out[index[code]])
            for k, v in r.items():
                if v not in (None, "", []):
                    merged[k] = v
            out[index[code]] = merged
        else:
            index[code] = len(out)
            out.append(dict(r))
    return out


def _reels_key() -> str:
    key = os.environ.get(REELS_KEY_ENV, "").strip()
    if not key:
        raise DriverError(
            "reels_no_key",
            f"{REELS_KEY_ENV} is not set. This command writes to Veda's Worker, "
            f"so it needs the shared key:\n"
            f"  PowerShell:  $env:{REELS_KEY_ENV} = '<key>'   (one shell)\n"
            f"               setx {REELS_KEY_ENV} '<key>'      (permanent)\n"
            f"Set the same value as the Worker secret:\n"
            f"  cd V1/workers/studyos-api && npx wrangler secret put {REELS_KEY_ENV}")
    return key


def read_reels_cloud() -> dict:
    """The stored document, straight from the Worker. {} when unreachable.

    Read before every harvest so the merge and the empty-result refusal both
    compare against what is actually published, not a local guess.
    """
    import urllib.request
    req = urllib.request.Request(
        REELS_API, method="GET",
        headers={"X-Reels-Key": _reels_key(), "User-Agent": REELS_UA})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception:
        return {}


def read_reels_cfg() -> dict:
    """Which reel the person is actually watching, straight from
    dashboards/veda_reels_cfg via the Worker's read-only /reels-cfg route.

    The widget writes this doc directly with its own Firebase SDK (already
    authenticated — no need to round-trip a write through this Worker), but
    this script has no Firebase SDK of its own, so it reads it back through the
    one route built for that. {} on any failure — a video-URL batch with no
    watch position just falls back to starting from the top of the list, which
    is a worse prioritization, never a broken one.
    """
    import urllib.request
    req = urllib.request.Request(
        REELS_API.replace("/reels", "/reels-cfg"), method="GET",
        headers={"X-Reels-Key": _reels_key(), "User-Agent": REELS_UA})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception:
        return {}


def write_reels_cloud(doc: dict) -> dict:
    """Publish the harvest. The Worker caps the document and refuses an empty
    list over a populated one, so those guards hold even if this is called by
    something else later."""
    import urllib.request, urllib.error
    body = json.dumps(doc, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        REELS_API, data=body, method="PUT",
        headers={"X-Reels-Key": _reels_key(), "Content-Type": "application/json",
                 "User-Agent": REELS_UA})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8")[:300]
        except Exception:
            pass
        raise DriverError("reels_publish_failed",
                          f"the Worker rejected the harvest ({e.code}): {detail}")
    except Exception as e:
        raise DriverError("reels_publish_failed",
                          f"could not reach {REELS_API}: {str(e)[:200]}")


async def resolve_ig_user(page) -> str:
    """The signed-in account's handle, read off the session itself.

    Asking for --user was friction with a sharp edge: the obvious placeholder
    (<your-handle>) is a PowerShell parse error, and the handle is something the
    logged-in profile already knows. So it is auto-detected and the flag becomes
    an override rather than a requirement.

    Two sources, cheapest first, and NEITHER navigates anywhere new:
      1. the `ds_user_id` cookie plus IG's own web_profile_info endpoint, read
         from inside the authenticated page so no separate auth is involved;
      2. the profile link IG renders in its own nav.
    Returns "" when neither works, and the caller then asks for --user rather
    than guessing.
    """
    # 1. IG's own bootstrap payload names the viewer. Read from the page's own
    #    fetch so the session cookies ride along automatically.
    try:
        handle = await page.evaluate("""async () => {
          const pick = (o) => (o && (o.username || (o.user && o.user.username))) || '';
          // The shared-data blob, when this build still ships it.
          try {
            if (window._sharedData && window._sharedData.config
                && window._sharedData.config.viewer) {
              const u = pick(window._sharedData.config.viewer);
              if (u) return u;
            }
          } catch (e) {}
          // Otherwise ask the endpoint the app itself uses.
          try {
            const r = await fetch('/api/v1/users/web_profile_info/?username=',
                                  {headers: {'x-ig-app-id': '936619743392459'}});
            if (r.ok) {
              const j = await r.json();
              const u = pick(j && j.data);
              if (u) return u;
            }
          } catch (e) {}
          return '';
        }""")
        if handle:
            return str(handle).strip().lstrip("@")
    except Exception:
        pass

    # 2. The profile link in IG's own nav — /<handle>/ with nothing after it.
    for sel in ("a[href^='/'][role='link'] img[alt*='profile picture' i]",
                "nav a[href^='/']"):
        try:
            loc = page.locator(sel)
            for i in range(min(await loc.count(), 12)):
                el = loc.nth(i)
                href = await el.get_attribute("href")
                if not href:
                    anc = el.locator("xpath=ancestor::a[1]")
                    if await anc.count():
                        href = await anc.first.get_attribute("href")
                m = re.fullmatch(r"/([A-Za-z0-9._]{1,30})/", href or "")
                if m and m.group(1) not in (
                        "explore", "reels", "direct", "accounts", "p"):
                    return m.group(1)
        except Exception:
            continue
    return ""


COLLECTIONS_JS = """() => {
  const out = [];
  const seen = new Set();
  document.querySelectorAll("a[href]").forEach(a => {
    const href = a.getAttribute("href") || "";
    // /<user>/saved/<slug>/ — split rather than regex, so this string needs no
    // backslash escapes and cannot be broken by a mangled insertion again.
    const clean = href.split("?")[0].split("#")[0];
    const parts = clean.split("/").filter(Boolean);
    const i = parts.indexOf("saved");
    if (i < 0 || parts.length < i + 2) return;
    const slug = parts[i + 1];
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    // The numeric id that follows the slug, when present. A collection's real
    // URL is /saved/<slug>/<id>/ — the slug alone redirects to the index, so
    // the full path is what the harvest must navigate to. "all-posts" is the
    // one exception: it has no id and works as a bare slug.
    const id = (parts.length > i + 2) ? parts[i + 2] : "";
    // textContent, not innerText: no newline handling needed, and IG renders
    // the tile name and its count as separate descendants.
    const bits = [];
    a.querySelectorAll("span,div").forEach(e => {
      const t = (e.textContent || "").trim();
      if (t && t.length < 60 && bits.indexOf(t) < 0) bits.push(t);
    });
    out.push({ slug: slug, id: id, path: clean,
               name: bits[0] || slug, meta: bits[1] || "" });
  });
  return out;
}"""


async def discover_collections(page) -> list:
    """Every saved collection, read off IG's own saved index.

    Read from the page the harvest is already on, so it costs no extra visit.
    Published alongside the reels so the widget can offer a picker without the
    page ever talking to Instagram — the whole app reads only the cloud.

    "all-posts" is IG's built-in everything bucket; it is kept in the list
    because it is a legitimate choice, just not usually the interesting one.
    """
    try:
        raw = await page.evaluate(COLLECTIONS_JS)
    except Exception as e:
        # NEVER silent. A JS error here used to return [] and read exactly like
        # "this account has no collections" — which cost real debugging time.
        raise DriverError(
            "ig_collections_js",
            f"the collection reader failed to run: {str(e)[:160]}. This is a "
            f"code fault, not an empty account — fix COLLECTIONS_JS in "
            f"driver.py.")
    seen, out = set(), []
    for c in raw or []:
        slug = (c.get("slug") or "").strip()
        if not slug or slug in seen:
            continue
        seen.add(slug)
        # IG renders the tile's count as a second line ("12 posts").
        n = 0
        m = re.search(r"(\d+)", str(c.get("meta") or ""))
        if m:
            n = int(m.group(1))
        out.append({"slug": slug,
                    # The full path is what the harvest navigates to; the slug
                    # alone redirects to the index for every collection except
                    # all-posts.
                    "id": (c.get("id") or "").strip()[:40],
                    "path": (c.get("path") or "").strip()[:200],
                    "name": (c.get("name") or slug).strip()[:120],
                    "count": n})
    return out


async def _harvest_reels(page, site: ReelsSite) -> dict:
    """Scroll the saved grid, collecting tiles until the feed is exhausted.

    ── POLL ORDER IS THE CONTRACT ─────────────────────────────────────────────
    `loading_more` is checked BEFORE any end-of-feed verdict, and while it
    matches, nothing else can mean "done". This is the ordering a deck run
    learned the hard way: a readiness selector matched a *generating*
    placeholder, the loop returned early, and the failure surfaced somewhere
    else entirely. Here the equivalent bug returns a truncated list that looks
    like a complete one — no error, just missing reels. A drifting selector
    should cost a stall timeout, not silent data loss.

    ── DEAD vs SLOW ───────────────────────────────────────────────────────────
    The only honest end-of-feed signal is growth: the tile count not moving
    across `stall_polls` consecutive polls while nothing is loading. Note the
    guard fires at a count of ZERO too. Requiring count > 0 first was a real bug
    on the download path (a transfer that never started sat out the whole 600s
    budget reporting a misleading timeout) — a harvest that never starts is just
    as dead as one that dies mid-scroll, and both are bounded the same way.
    """
    seen = {}
    scrolls = 0
    stalled = 0
    last_count = -1
    stopped = "exhausted"
    deadline = time.monotonic() + site.harvest_timeout_s

    grid = await resolve(page, site.grid_container, timeout_ms=8000)
    if not grid:
        path = await save_artifacts(page, f"{site.id}-grid")
        raise DriverError(
            "ig_grid_missing",
            f"{site.display_name}: no element matched `grid_container`. The "
            f"selector guess is wrong — repair it in selectors.yaml under "
            f"reels.{site.id}.grid_container. Artifacts: {path}")

    while scrolls < site.max_scrolls:
        # A wall clock over the whole harvest. `max_scrolls` alone is not a
        # bound: any branch that continues without scrolling escapes it, which
        # is precisely the hang this loop shipped with. A deadline holds
        # regardless of which branch misbehaves.
        if time.monotonic() > deadline:
            stopped = "harvest_timeout"
            break

        await check_blockers(page, site, pre_send=False)

        # 1. Read whatever has mounted.
        #
        #    THERE IS NO "STILL LOADING" GATE, deliberately. Measured against
        #    the live saved grid: IG's infinite-scroll sentinel is permanent
        #    (count=1 forever), is never CSS-hidden (is_visible()=True forever)
        #    and sits far below the fold (top=3043, moving as you scroll). No
        #    form of that check can separate "fetching" from "that element
        #    exists", and two harvests returned 0 reels proving it.
        #
        #    GROWTH is the signal, and it is sufficient: while IG is fetching,
        #    the tile count rises; `stall_polls` consecutive polls with no new
        #    tiles is the only honest end-of-feed verdict. `stall_polls` is what
        #    absorbs a slow fetch — each poll costs one scroll-pause, so a page
        #    that is merely slow gets several beats before it is called done.
        for sel in site.reel_link or []:
            try:
                anchors = page.locator(sel)
                for i in range(await anchors.count()):
                    a = anchors.nth(i)
                    href = await a.get_attribute("href")
                    code = shortcode_of(href or "")
                    if not code or code in seen:
                        continue
                    thumb, caption = None, None
                    for tsel in site.reel_thumb or []:
                        img = a.locator(tsel).first
                        if await img.count():
                            thumb = (await img.get_attribute("src")
                                     or await img.get_attribute("srcset"))
                            break
                    for csel in site.reel_caption or []:
                        cap = a.locator(csel).first
                        if await cap.count():
                            caption = await cap.get_attribute("alt")
                            break
                    seen[code] = {
                        "shortcode": code,
                        "url": f"https://www.instagram.com/reel/{code}/",
                        "thumbSrc": thumb or "",
                        "caption": clean_caption(caption or ""),
                    }
            except Exception:
                continue

        # 2. Growth check — the end-of-feed verdict. See above.
        count = len(seen)
        stalled = stalled + 1 if count == last_count else 0
        last_count = count
        if stalled >= site.stall_polls:
            break

        # 3. Scroll on, at human pace.
        try:
            await page.mouse.wheel(0, random.randint(600, 1100))
        except Exception:
            await page.keyboard.press("PageDown")
        scrolls += 1
        await asyncio.sleep(_pace(site.scroll_pause_s))
    else:
        # Hit the cap rather than the end of the feed. Reported, never silent:
        # the caller needs to know this list is a prefix, not the whole set.
        stopped = "scroll_cap"

    return {"reels": list(seen.values()), "scrolls": scrolls, "stoppedAt": stopped}


def thumb_key(shortcode: str) -> str:
    return "reel_" + shortcode


def thumb_exists(key: str) -> bool:
    """Is this thumbnail already in KV?

    A GET is a READ, effectively unmetered; a PUT is one of ~1000 daily writes.
    So checking first is close to free and is what keeps a re-harvest from
    costing anything at all.
    """
    import urllib.request
    req = urllib.request.Request(
        f"{FILES_API}/f/{key}", method="GET", headers={"User-Agent": REELS_UA})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status == 200
    except Exception:
        return False


def _pc_pass_header() -> dict:
    """The Guardian pass for scripts on this PC: the file store takes an upload
    only with one (A1 docs/Guardian/README.md, "The pass"). A1_PASS wins, else
    ~/.a1/pc-pass, written by `node A1-Priv/tools/pc-pass.mjs mint`."""
    tok = os.environ.get("A1_PASS", "").strip()
    if not tok:
        try:
            with open(os.path.join(os.path.expanduser("~"), ".a1", "pc-pass"), encoding="utf-8") as fh:
                tok = fh.read().strip()
        except OSError:
            tok = ""
    return {"X-A1-Pass": tok} if tok else {}


def upload_thumb(key: str, src: str) -> bool:
    """Copy one IG thumbnail into KV. False on any failure.

    Never retried: a missing thumbnail degrades to a caption-only tile, which
    beats spending a write on a signed url that has already expired.
    """
    import urllib.request
    if not src:
        return False
    try:
        get = urllib.request.Request(src, headers={"User-Agent": REELS_UA})
        with urllib.request.urlopen(get, timeout=30) as r:
            if r.status != 200:
                return False
            body = r.read()
            mime = r.headers.get("Content-Type") or "image/jpeg"
        if not body or len(body) > 512 * 1024:
            return False
        put = urllib.request.Request(
            f"{FILES_API}/f/{key}", data=body, method="PUT",
            headers={"Content-Type": mime, "User-Agent": REELS_UA,
                     "X-File-Name": key + ".jpg", **_pc_pass_header()})
        with urllib.request.urlopen(put, timeout=60) as r:
            return r.status == 200
    except Exception:
        return False


# How long a batch of extracted videoUrls is trusted for. MEASURED 2026-09-16:
# the signed CDN url's own `oe=` expiry decoded to ~1.5 days from the moment it
# was issued. Stored as an absolute epoch-ms deadline per reel so the widget
# can fall back to the iframe embed the instant one goes stale, rather than
# guessing from "how long ago was this harvest".
REELS_VIDEO_URL_TTL_MS = 36 * 60 * 60 * 1000  # 36h — under the measured ~1.5 days, on purpose

def video_url_deadline(url: str, now_ms: int) -> int:
    """When a signed IG mp4 url stops serving, in epoch ms.

    The url carries its own deadline as `oe=<hex epoch seconds>`, and it is
    NOT a fixed distance from extraction: measured 2026-09-26, 21 of 69 urls
    403'd while `now + REELS_VIDEO_URL_TTL_MS` still called them fresh — some
    by more than a day. The TTL stays as a ceiling for a url without `oe=`.
    """
    ttl = now_ms + REELS_VIDEO_URL_TTL_MS
    m = re.search(r"[?&]oe=([0-9A-Fa-f]+)", url or "")
    return min(ttl, int(m.group(1), 16) * 1000) if m else ttl


def reel_video_deadline(r: dict, now_ms: int) -> int:
    """A stored reel's real deadline. min() with the url's own oe=, because
    docs harvested before video_url_deadline existed carry a guessed deadline
    that can be a day late. 0 for a reel with no videoUrl."""
    if not r.get("videoUrl"):
        return 0
    return min(r.get("videoUrlExpiresAt", 0),
               video_url_deadline(r["videoUrl"], now_ms))


# A url expiring within this window is re-extracted rather than kept. Wide on
# purpose: the oe= deadlines are scattered across the day, and the bridge's
# auto-refresh (server.py) runs a whole harvest when the FIRST one nears, so a
# narrow window would mean one full harvest per reel instead of one per batch.
REELS_VIDEO_REEXTRACT_AHEAD_MS = 12 * 60 * 60 * 1000


# Per-run cap on video-URL extractions. Each one is a REAL page visit (~9-10s,
# Instagram will not serve this instagram.com surface headless) to a specific
# reel, unlike a thumbnail (a plain image fetch). Bounded so "start playing
# nicely" cannot turn into an hour-long harvest, and because it is a repeated,
# automated visit to a logged-in personal account — the same restraint that
# governs every other part of this scraper.
REELS_VIDEO_BATCH = 40


def _unescape_json_scalar(raw: str) -> str:
    """Undo JSON-string escaping, however many layers deep. Handles \\uXXXX,
    \\/, \\\\, and the other single-char JSON escapes, re-applied until the
    string stops changing (this field is nested through more than one layer
    of JSON-stringify on a real capture, e.g. `https:\\\\\\/\\\\\\/host...`)."""
    esc_map = {"n": "\n", "t": "\t", "r": "\r", '"': '"', "'": "'",
               "\\": "\\", "/": "/"}

    def repl(m):
        token = m.group(1)
        if token[:1] == "u" and len(token) == 5:
            return chr(int(token[1:], 16))
        return esc_map.get(token, token)

    pat = re.compile(r"\\(u[0-9a-fA-F]{4}|.)")
    val = raw
    for _ in range(6):                        # enough headroom for any depth seen
        nxt = pat.sub(repl, val)
        if nxt == val:
            break
        val = nxt
    return val


def extract_video_url(html: str):
    """Instagram's own progressive-download mp4 URL, out of an embed page's
    HTML — however many layers of JSON-string escaping it has been through.

    MEASURED 2026-09-16: this is a genuine, complete, single-file mp4 (a real
    `ftyp` header, `video/mp4`, no session or cookies needed — confirmed from a
    browser that had never visited instagram.com). It is NOT the same thing as
    the <video> element's own `blob:` src, which streams DASH fragments (79
    tiny ~800-byte pieces measured for one 13s reel) — there is no single
    downloadable file behind that. This field is what makes a real, looping
    <video> tag possible at all.

    Several rewrites of this got a real capture wrong before landing here:
      1. "skip 2 chars on any backslash" ran past an ESCAPED closing quote and
         read to the end of the string.
      2. Counting backslash PARITY to decide "escaped vs not" was the textbook
         JSON-string-parsing answer, and wrong for this data: the delimiter
         width and the value's own internal escape depth are independent —
         parity-counting conflated them.
      3. A single combined regex with a literal `\"` in the pattern SOURCE is
         a trap in Python's `re`: `\"` is not "backslash then quote", it is
         the (redundant) escaped form of a bare `"` — the backslash is
         consumed by the regex engine itself and never required to be present
         in the text. That silently made every delimiter optional-only, which
         happened to still pass hand-built fixtures but broke on the deeper,
         doubly-escaped nesting a live embed page actually uses
         (`video_url\\":\\"https:\\\\\\/\\\\\\/scontent...`, verified via a
         real `page.content()` capture saved to disk and inspected byte-by-byte).
    The fix: scan character positions directly instead of building a
    backslash-laden regex pattern string at all — find "video_url", then walk
    past its key-quote, colon, and opening value-quote (each optionally
    preceded by exactly one literal backslash, checked with a plain slice
    comparison, never baked into regex source), collect raw value chars until
    the matching closing quote, and hand the raw body to
    `_unescape_json_scalar` for real JSON-escape decoding.

    Absent entirely for some reels (measured: a post that Instagram itself
    reports as removed/broken), which correctly yields None here.
    """
    return _scan_json_string_value(html, "video_url")


def _scan_json_string_value(html: str, key: str):
    """The scanner described above, for any key. Split out so `video_versions`
    can reuse it — the escaping problem it solves is identical, and
    re-implementing it was how three of the four bugs above got written."""
    n = len(html)
    for km in re.finditer(re.escape(key), html):
        j = km.end()
        if html[j:j + 2] == "\\\"":
            j += 2
        elif html[j:j + 1] == '"':
            j += 1
        else:
            continue
        while j < n and html[j] in ": \t\r\n":
            j += 1
        if html[j:j + 2] == "\\\"":
            j += 2
            escaped = True
        elif html[j:j + 1] == '"':
            j += 1
            escaped = False
        else:
            continue
        start = j
        closed = False
        while j < n:
            if escaped and html[j:j + 2] == "\\\"":
                closed = True
                break
            if not escaped and html[j] == '"':
                closed = True
                break
            j += 1
        if not closed:
            continue
        val = _unescape_json_scalar(html[start:j])
        if val.startswith("http"):
            return val
    return None


def extract_video_versions_url(html: str):
    """The progressive mp4 out of `video_versions`, for reels whose page has
    no `video_url` at all.

    MEASURED 2026-09-17: a subset of reels (17 of 57 in Boosts) serve NO
    `video_url` on either the embed or the real page — those are DASH-only as
    far as that key is concerned, which is why the widget kept falling back to
    the iframe and its "Watch on Instagram" overlay for exactly those.
    Their real (non-embed) page does carry `video_versions`, a list of
    progressive renditions shaped like:

        "video_versions":[{"type":101,"url":"https://...mp4?..."} , ...]

    and the url inside it decodes to `xpv_progressive...` — the same complete,
    single-file mp4 the working reels use, on the same CDN host. So this is
    not a second-class source; it is the same asset under a different key.

    Takes the FIRST entry: Instagram orders these best-first, and every sample
    inspected had the highest rendition at index 0.
    """
    i = html.find("video_versions")
    if i == -1:
        return None
    # Bounded window: the first url after the key, without scanning a 290KB
    # document for every candidate.
    window = html[i:i + 4000]
    val = _scan_json_string_value(window, "url")
    if val and val.startswith("http") and ".mp4" in val:
        return val
    return None


# A post's own key in a page's JSON, in either escaping a capture has shown.
def _code_key(code: str) -> str:
    return r'"code\\?"\s*:\s*\\?"' + re.escape(code) + r'\\?"'

_ANY_CODE = re.compile(r'"code\\?"\s*:\s*\\?"([A-Za-z0-9_-]{9,})\\?"')


def post_scope(html: str, code: str):
    """The slice of a /reel/<code>/ page that describes THAT post, or None.

    The real page is not one post: it is Instagram's clips feed, and the
    target is only its first node, followed by suggested reels, each with its
    own `video_versions`. Reading the whole page took the first mp4 on it,
    whoever's it was. MEASURED 2026-09-26: DdkxntMJR30 is a PHOTO (its
    video_versions is null) and had been stored with a neighbour's video. The
    slice runs from the post's own "code" to the next post's. None when the
    code is absent, which means no video rather than a guess.
    """
    m = re.search(_code_key(code), html)
    if not m:
        return None
    for n in _ANY_CODE.finditer(html, m.end()):
        if n.group(1) != code:
            return html[m.start():n.start()]
    return html[m.start():]


REELS_REMOVED_TEXT = "Sorry, this page isn't available"


def reel_page_kind(html: str, code: str):
    """"removed" | "image" when the real page proves the post has no video to
    extract, else None. Only a positive answer: an unrecognised page is None
    and gets retried, since a transient failure must not strand a real video.

    removed: the author deleted it (DVpfUIngmp6, 2026-09-26) — IG's own
             not-found page.
    image:   the post is a photo (media_type 1) with no video anywhere in its
             own scope. A carousel's children are photos too, so any
             media_type 2/8 or an mp4 in scope rules this out.
    """
    if REELS_REMOVED_TEXT in html:
        return "removed"
    scope = post_scope(html, code)
    if not scope:
        return None
    mt = set(re.findall(r'media_type\\?"\s*:\s*(\d+)', scope))
    if mt == {"1"} and ".mp4" not in scope:
        return "image"
    return None


async def attach_video_urls(reels: list, page, watch_shortcode: str,
                            batch: int = 0) -> dict:
    """Give a BATCH of reels a real, autoplay-and-loop-capable video URL,
    starting from wherever the person is actually watching.

    This is the one operation in the whole harvest that visits a reel's OWN
    page rather than the saved grid — required because the progressive mp4 URL
    only appears there, and it is why this cannot cover every reel every run
    (measured ~9-10s per visit; 1239 reels would be over three hours).

    Batch order starts at `watch_shortcode`'s position and wraps forward
    through the list, so "the reel someone is on right now" and the ones they
    are about to scroll to are prioritized over reels far behind them —
    without that, a video URL would only ever land near the front of a large
    collection, never on what is actually being watched.

    Failures are per-reel and never fatal to the run: a reel with no video_url
    (removed post, a transient miss) simply keeps its existing entry — the
    widget's iframe fallback is what handles that, not a retry here.

    `batch` overrides REELS_VIDEO_BATCH for this run (0 = use the default).
    The default is tuned for a collection far larger than it can ever cover in
    one pass; a small collection can be covered completely, which is what
    removes the iframe fallback — and its "Watch on Instagram" overlay — from
    every reel in it.
    """
    if not reels:
        return {"extracted": 0, "skipped": 0}
    cap = batch if batch and batch > 0 else REELS_VIDEO_BATCH
    start = 0
    if watch_shortcode:
        for i, r in enumerate(reels):
            if r.get("shortcode") == watch_shortcode:
                start = i
                break
    order = reels[start:] + reels[:start]

    extracted = skipped = 0
    now = int(time.time() * 1000)
    for r in order:
        if extracted >= cap:
            break
        code = r.get("shortcode")
        if not code:
            continue
        # Proven to have no video (see reel_page_kind): a visit finds nothing.
        if r.get("kind") in ("image", "removed"):
            continue
        # Already fresh from an earlier run — no need to spend a visit on it.
        if reel_video_deadline(r, now) > now + REELS_VIDEO_REEXTRACT_AHEAD_MS:
            continue
        try:
            await page.goto(f"https://www.instagram.com/reel/{code}/embed/",
                            wait_until="domcontentloaded", timeout=20000)
            await asyncio.sleep(_pace([1.2, 2.4]))
            html = await page.content()
            url = extract_video_url(html)
        except Exception:
            url = None
        # SECOND VISIT, only for reels the embed had nothing for. MEASURED
        # 2026-09-17: some reels carry no `video_url` on the embed page at
        # all, but their REAL page still lists a progressive mp4 under
        # `video_versions`. Those are precisely the ones that were stuck on
        # the iframe fallback. Deliberately a fallback rather than the first
        # choice: it is a second page visit, so it is only spent where the
        # cheap path already came back empty.
        if not url:
            try:
                await page.goto(f"https://www.instagram.com/reel/{code}/",
                                wait_until="domcontentloaded", timeout=25000)
                await asyncio.sleep(_pace([2.0, 3.5]))
                html = await page.content()
                scope = post_scope(html, code) or ""
                url = extract_video_url(scope) or extract_video_versions_url(scope)
                if not url:
                    kind = reel_page_kind(html, code)
                    if kind:
                        # Drop the stored url too: for DdkxntMJR30 it was a
                        # neighbour's video, and a dead one only feeds the
                        # auto-refresh a reel it can never fix.
                        r.pop("videoUrl", None)
                        r.pop("videoUrlExpiresAt", None)
                        r["kind"] = kind
                        skipped += 1
                        continue
            except Exception:
                pass
        if url:
            r["videoUrl"] = url
            r["videoUrlExpiresAt"] = video_url_deadline(url, now)
            extracted += 1
        else:
            skipped += 1
    return {"extracted": extracted, "skipped": skipped}


def attach_thumbs(reels: list) -> dict:
    """Give every reel a thumbKey, uploading only what is missing.

    Order matters: check KV first (free), upload second (metered), and stop at
    the per-run ceiling. Reels past the ceiling keep thumbKey:"" and collect
    their image on a later run — the widget renders those as caption tiles,
    which is a correct intermediate state rather than a bug.
    """
    had = uploaded = skipped = 0
    for r in reels:
        code = r.get("shortcode")
        if not code:
            continue
        key = thumb_key(code)
        if thumb_exists(key):
            r["thumbKey"] = key
            had += 1
            continue
        if uploaded >= REELS_THUMB_UPLOADS:
            r["thumbKey"] = ""
            skipped += 1
            continue
        if upload_thumb(key, r.get("thumbSrc") or ""):
            r["thumbKey"] = key
            uploaded += 1
        else:
            r["thumbKey"] = ""
            skipped += 1
    return {"cached": had, "uploaded": uploaded, "pending": skipped}


async def cmd_reels(args) -> dict:
    """Harvest one saved collection and publish it to the cloud.

    --dry-run stops after navigation and selector resolution, before the scroll
    harvest. That is the whole repair loop for a guessed selector and it costs
    one page load instead of a full scrape. More page visits is precisely the
    cost this design exists to avoid, so repairing by re-running a real harvest
    is the wrong move.
    """
    site = load_reels_site(args.site)
    headless = site.headless_ok and not args.headful
    collection = args.collection or "all-posts"

    # --user is now an OVERRIDE, not a requirement: when it is absent the handle
    # is read off the logged-in session inside _reels_run, which also avoids the
    # placeholder-in-a-shell trap that <your-handle> creates in PowerShell.
    user = (args.user or "").strip().lstrip("@")
    target = None if not user else (
        (site.saved_url or site.url).replace("{user}", user)
                                    .replace("{collection}", collection))

    # One harvest at a time, across PROCESSES — the CLI and the bridge are
    # separate entry points. Two overlapping harvests
    # would fight over the single Instagram browser profile AND double the
    # automated traffic to a logged-in personal account. Staleness is judged by
    # PID liveness rather than a timeout: the bridge runs as pythonw, so a lock
    # left behind by a crash must not block every later run forever.
    with _RunLock(HERE / ".reels-run.lock"):
        return await _reels_run(site, args, target, collection, headless, user)


async def _reels_run(site, args, target, collection, headless, user="") -> dict:
    """The harvest proper. Split out of cmd_reels so the run lock wraps it.

    The lock is acquired by the command, and the body that actually drives
    the browser is a separate function.
    """
    async with async_playwright() as pw:
        ctx = await launch(pw, site, headless=headless)
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        try:
            # Land on the site root first when the handle is unknown: the
            # session names its own account, so one navigation both proves we
            # are signed in and tells us where the saved page lives.
            await page.goto(target or site.url, wait_until="domcontentloaded",
                            timeout=site.nav_timeout_s * 1000)
            await asyncio.sleep(_pace(site.settle_pause_s))

            # Sentinels before anything else: a logged-out page renders an empty
            # grid indistinguishable from an empty collection.
            await check_blockers(page, site, pre_send=True)

            collections = []

            # --collections reads IG's saved INDEX, which is the only page that
            # lists collections. A supplied --user skips the index below (it is
            # only visited to resolve the handle), so go there explicitly or
            # discovery runs on a collection page and finds nothing.
            if getattr(args, "collections", False) and user:
                await page.goto(f"https://www.instagram.com/{user}/saved/",
                                wait_until="domcontentloaded",
                                timeout=site.nav_timeout_s * 1000)
                await asyncio.sleep(_pace(site.settle_pause_s))
                await check_blockers(page, site, pre_send=True)
                collections = await discover_collections(page)

            if not target:
                user = await resolve_ig_user(page)
                if not user:
                    path = await save_artifacts(page, f"{site.id}-nouser")
                    raise DriverError(
                        "ig_no_user",
                        "could not read the signed-in handle off the session. "
                        "Pass it explicitly:  python driver.py reels --user "
                        "yourhandle   (no angle brackets — PowerShell treats "
                        f"'<' as an operator). Artifacts: {path}")
                # Already authenticated and on instagram.com: stop at the
                # saved index to read the collection list before drilling into
                # one. One page load, and the widget gets its picker.
                await page.goto(f"https://www.instagram.com/{user}/saved/",
                                wait_until="domcontentloaded",
                                timeout=site.nav_timeout_s * 1000)
                await asyncio.sleep(_pace(site.settle_pause_s))
                await check_blockers(page, site, pre_send=True)
                collections = await discover_collections(page)

                # Prefer the path discovered on the index: it carries the
                # numeric id, without which IG bounces straight back here.
                hit = next((c for c in collections
                            if c.get("slug") == collection and c.get("path")), None)
                target = ("https://www.instagram.com" + hit["path"].rstrip("/") + "/"
                          ) if hit else (site.saved_url or site.url) \
                    .replace("{user}", user).replace("{collection}", collection)
                await page.goto(target, wait_until="domcontentloaded",
                                timeout=site.nav_timeout_s * 1000)
                await asyncio.sleep(_pace(site.settle_pause_s))
                await check_blockers(page, site, pre_send=True)

            # A collection URL that lost its numeric id redirects to the saved
            # INDEX, which has no reels on it. Harvesting there yields zero and
            # looks like an empty collection, so it is caught explicitly.
            landed = page.url.rstrip("/")
            if collection != "all-posts" and landed.endswith("/saved"):
                raise DriverError(
                    "ig_collection_redirect",
                    f"'{collection}' redirected to the saved index, so its "
                    f"numeric id is missing. Refresh the collection list "
                    f"first:  python driver.py reels --collections")

            walked = {}
            for fname in ("grid_container", "reel_link", "reel_thumb", "reel_caption"):
                r = await resolve(page, getattr(site, fname), timeout_ms=6000,
                                  require_visible=(fname == "grid_container"))
                walked[fname] = r["selector"] if r else "(no match)"

            is_empty = await any_matches(page, site.empty_sentinel)

            # ── --collections: publish the picker, harvest nothing ───────
            # Cheap (one page load, no scrolling) and it is how a collection
            # made in the IG app becomes selectable in the widget. Publishing
            # only the index leaves the stored reels untouched.
            if getattr(args, "collections", False):
                if not collections:
                    collections = await discover_collections(page)
                cur = read_reels_cloud()
                write_reels_cloud({
                    "user": user,
                    "collection": cur.get("collection") or "",
                    "collections": collections,
                    "filesBase": cur.get("filesBase")
                        or "https://studyos-files.vedapatel05.workers.dev",
                    "reels": cur.get("reels") or [],
                })
                return {"ok": True, "user": user, "collections": collections,
                        "published": len(collections),
                        "stoppedAt": "collections only"}

            if args.dry_run:
                path = await save_artifacts(page, f"{site.id}-dryrun")
                return {"ok": True, "dryRun": True, "matched": walked,
                        "emptySentinel": is_empty, "url": target, "user": user,
                        "stoppedAt": "before harvest", "artifacts": path}

            # ── probe: the change gate, one screen, no scrolling ────────────
            # Reads only what has already mounted and compares the newest
            # shortcodes against the cache. Cheap relative to a harvest (one
            # screen vs up to 40 scrolls) but NOT free: it is still a page
            # visit to a logged-in account, which is why the watcher that uses
            # it is opt-in and rate-floored rather than on by default.
            #
            # "Changed" is deliberately conservative: a NEW top-of-grid
            # shortcode, or a count that grew. A reel merely being unsaved does
            # not trigger a harvest, because the merge would not remove it
            # anyway and a visit that cannot change the outcome is a visit not
            # worth making.
            if getattr(args, "probe", False):
                seen = []
                for sel in site.reel_link or []:
                    try:
                        anchors = page.locator(sel)
                        for i in range(await anchors.count()):
                            code = shortcode_of(
                                await anchors.nth(i).get_attribute("href") or "")
                            if code and code not in seen:
                                seen.append(code)
                    except Exception:
                        continue
                cached = [r.get("shortcode") for r in
                          (read_reels_cloud().get("reels") or [])]
                fresh = [c for c in seen if c not in set(cached)]
                return {"ok": True, "probe": True, "user": user,
                        "collection": collection,
                        "seen": len(seen), "cached": len(cached),
                        "newOnScreen": len(fresh),
                        "changed": bool(fresh) or not cached,
                        "stoppedAt": "probe only"}

            if is_empty:
                # An explicitly empty collection is a real answer, but it still
                # must not overwrite a good cached list — see the refusal below.
                got = {"reels": [], "scrolls": 0, "stoppedAt": "empty_sentinel"}
            else:
                got = await _harvest_reels(page, site)
            got["collections"] = collections

            # ── Empty-result refusal + merge, done HERE (before ctx.close()) ──
            # Both moved up from after the browser closed, because video-URL
            # extraction below needs the MERGED list (a watched reel may have
            # been harvested in an earlier run, not this one) while the page is
            # still open — extracting one requires an actual page visit, which
            # is impossible once the context is gone.
            cache = read_reels_cloud()
            stored = cache.get("reels") or []
            same = (cache.get("collection") or "") == collection

            if not got["reels"] and stored and same:
                # A logged-out page, a changed selector and a genuinely empty
                # collection all produce zero tiles, and only the last is not a
                # bug — see the full rationale where this used to live, kept
                # verbatim below since the decision has not changed, only WHEN
                # it is checked.
                raise DriverError(
                    "ig_empty_harvest",
                    f"harvested 0 reels but {len(stored)} are cached — "
                    f"refusing to overwrite. Usually a changed selector or an "
                    f"expired session: run  python driver.py reels --dry-run  "
                    f"to see which.")

            merged = merge_reels(stored, got["reels"]) if same else got["reels"]

            # ── Video URLs, prioritized by watch position ──────────────────
            # The one operation that needs the page open per-reel, so it runs
            # last, right before the context closes. Reads the actual watch
            # position from the widget's own config doc; a read failure just
            # starts the batch from the top of the list rather than failing
            # the whole harvest over a non-essential prioritization signal.
            cfg = read_reels_cfg()
            videos = await attach_video_urls(
                merged, page, cfg.get("watchShortcode") or "",
                getattr(args, "videos", 0) or 0)
        finally:
            await close_quietly(ctx)

    # Thumbnails, after the browser closes: these are plain HTTP image fetches
    # (urllib), not page visits, so they do not need Playwright at all — this
    # is the only moment the signed CDN thumbnail urls are still valid, and the
    # only writer that has them.
    thumbs = attach_thumbs(merged)

    doc = {
        "user": user,
        "collection": collection,
        "collections": got.get("collections") or [],
        "filesBase": FILES_API,
        "reels": merged,
    }
    res = write_reels_cloud(doc)
    return {"ok": True, "count": res.get("count", len(merged)),
            "new": len(merged) - (len(stored) if same else 0),
            "omitted": res.get("omitted", 0),
            "collections": res.get("collections", 0),
            "replacedCollection": (not same) and bool(stored),
            "thumbs": thumbs,
            "videos": videos,
            "scrolls": got["scrolls"], "stoppedAt": got["stoppedAt"],
            "publishedTo": REELS_API}


async def cmd_login(args) -> dict:
    """Open the site visibly so a human can sign in once. Never automated.

    Dispatches on whether the id names a chat site or the reels harvester.
    """
    if is_reels_site(args.site):
        site = load_reels_site(args.site)
    else:
        site = load_site(args.site)
    async with async_playwright() as pw:
        ctx = await launch(pw, site, headless=False, visible=True)
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        await page.goto(site.url, wait_until="domcontentloaded", timeout=60000)
        print(f"\n  A browser window is open for {site.display_name}.")
        print("  Sign in (and clear any challenge) by hand, then press Enter here.\n")
        await asyncio.get_event_loop().run_in_executor(None, input)
        logged_in = not await any_matches(page, site.login_selectors)
        await close_quietly(ctx)
        return {"ok": True, "site": site.id, "logged_in": logged_in,
                "profile": str(PROFILES / site.id)}


async def cmd_doctor(args) -> dict:
    """Report which selectors still match — the early warning for UI churn."""
    site = load_site(args.site)
    headless = site.headless_ok and not args.headful
    async with async_playwright() as pw:
        ctx = await launch(pw, site, headless=headless)
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        try:
            await page.goto(site.url, wait_until="domcontentloaded", timeout=60000)
            if site.ready_selector:
                await resolve(page, site.ready_selector, timeout_ms=20000, require_visible=False)
            report = {}
            for field_name in ("input", "submit", "file_input", "assistant_turn",
                               "stop_button", "streaming_marker", "ready_selector"):
                cands = getattr(site, field_name)
                r = await resolve(page, cands, timeout_ms=0,
                                  require_visible=field_name in ("input", "submit"))
                report[field_name] = r["selector"] if r else None
            return {
                "ok": True, "site": site.id,
                "signed_in": not await any_matches(page, site.login_selectors),
                "challenge": await any_matches(page, site.challenge_selectors),
                "matched": report,
                "missing": [k for k, v in report.items() if v is None and getattr(site, k)],
            }
        finally:
            await close_quietly(ctx)


def main():
    ap = argparse.ArgumentParser(description="StudyOS browser driver")
    sub = ap.add_subparsers(dest="cmd", required=True)

    a = sub.add_parser("ask", help="run a prompt and print the answer as JSON")
    a.add_argument("--site", default="claude")
    a.add_argument("--prompt")
    a.add_argument("--prompt-file")
    a.add_argument("--attach", action="append")
    a.add_argument("--headful", action="store_true", help="force a real window")

    rl = sub.add_parser(
        "reels", help="harvest a saved Instagram collection and publish it "
                      "to Veda's Worker (nothing is stored locally)")
    rl.add_argument("--site", default="instagram")
    rl.add_argument("--user", default="",
                    help="your Instagram handle; auto-detected from the "
                         "signed-in session when omitted")
    rl.add_argument("--collection", default="all-posts",
                    help="the collection slug as it appears in the saved URL")
    rl.add_argument("--headful", action="store_true", help="force a real window")
    rl.add_argument("--dry-run", action="store_true",
                    help="navigate and resolve selectors, stopping BEFORE the "
                         "scroll harvest — the cheap repair loop")
    rl.add_argument("--collections", action="store_true",
                    help="list your saved collections and publish them as the "
                         "widget's picker; harvests no reels")
    rl.add_argument("--probe", action="store_true",
                    help="read the first screen only and report whether the "
                         "collection changed; no scrolling, no write")
    rl.add_argument("--videos", type=int, default=0, metavar="N",
                    help=f"how many reels to extract a real video URL for this "
                         f"run (default {REELS_VIDEO_BATCH}). Each one is a "
                         f"~10s page visit. A reel without one falls back to "
                         f"the Instagram embed, which cannot autoplay and shows "
                         f"a 'Watch on Instagram' overlay — so set this at or "
                         f"above the collection size to cover all of it")

    lo = sub.add_parser("login", help="open the site so a human can sign in")
    lo.add_argument("--site", default="claude")

    d = sub.add_parser("doctor", help="check which selectors still match")
    d.add_argument("--site", default="claude")
    d.add_argument("--headful", action="store_true")

    args = ap.parse_args()
    fn = {"ask": cmd_ask,
          "reels": cmd_reels, "login": cmd_login, "doctor": cmd_doctor}[args.cmd]
    # flush=True on every exit path. A run takes minutes and its single
    # line of JSON is the whole result; buffered behind a pipe it arrives only
    # at process exit, and a caller reading the stream early sees nothing at
    # all. That cost several debugging cycles looking at empty output files.
    try:
        print(json.dumps(asyncio.run(fn(args)), ensure_ascii=False), flush=True)
    except DriverError as e:
        print(json.dumps({"ok": False, "kind": e.kind, "error": e.message},
                         ensure_ascii=False), flush=True)
        sys.exit(1)
    except Exception as e:
        print(json.dumps({"ok": False, "kind": "unexpected", "error": str(e)[:500]},
                         ensure_ascii=False), flush=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
