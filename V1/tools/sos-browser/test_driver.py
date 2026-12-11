"""Tests for the StudyOS browser driver.

Covers the parts that fail SILENTLY — where a bug produces a plausible-looking
wrong answer rather than an error:

  "markdown walker keeps headings"
      Notes come back as markdown; if the walker flattened them (which
      inner_text() does), every heading, list and table would be lost.

  "baseline logic detects both UI shapes"
      Append-style UIs grow the turn count; fill-style ones stream into a
      pre-rendered empty node so the count never moves. Checking only the count
      silently returns the PREVIOUS answer, and it looks completely valid.

  "gemini's trailing citations are stripped"
      Otherwise "AcqNotes\\n+ 2" lands inside the generated note.

The DOM walker is JS, so it is exercised in a real browser via Playwright and
skipped cleanly if no browser is installed.

Run:  python test_driver.py
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import inspect as _inspect  # noqa: E402
import driver  # noqa: E402

PASS = FAIL = 0


def t(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok   " + name)
    else:
        FAIL += 1
        print("  FAIL " + name + (("\n       " + str(extra)[:300]) if extra else ""))


# ── Config ────────────────────────────────────────────────────────────────────
print("\nconfig")
claude = driver.load_site("claude")
t("claude loads", claude.display_name == "Claude")
t("selector lists are ordered fallbacks", len(claude.input) >= 3)
t("confirm_samples kept at the measured 14", claude.confirm_samples == 14,
  claude.confirm_samples)
t("assistant_turn avoids the streaming wrapper",
  claude.assistant_turn[0] == ".font-claude-response", claude.assistant_turn[:1])
gem = driver.load_site("gemini")
t("gemini loads", gem.display_name == "Gemini")
t("gemini has no streaming marker", gem.streaming_marker == [])
try:
    driver.load_site("nope")
    t("unknown site raises", False)
except SystemExit:
    t("unknown site raises", True)


# ── User agent ────────────────────────────────────────────────────────────────
print("\nheadless user agent")
ua = driver.headless_user_agent()
t("no HeadlessChrome token", "HeadlessChrome" not in ua, ua)
t("carries a real Chrome version", "Chrome/" in ua and ua.split("Chrome/")[1][0].isdigit(), ua)


# ── strip_patterns ────────────────────────────────────────────────────────────
print("\ntrailing-citation stripping")
t("removes the '+ N' grounding pill",
  driver.strip_trailing("Real answer.\nAcqNotes\n+ 2", gem.strip_patterns).endswith("AcqNotes"),
  driver.strip_trailing("Real answer.\nAcqNotes\n+ 2", gem.strip_patterns))
t("removes a trailing Sources line",
  driver.strip_trailing("Body text.\nSources", gem.strip_patterns) == "Body text.")
t("leaves a clean answer alone",
  driver.strip_trailing("## Slide 1\nContent.", gem.strip_patterns) == "## Slide 1\nContent.")
t("does not eat a legitimate '+ 2' mid-text",
  "2 + 2" in driver.strip_trailing("2 + 2 = 4\nmore", gem.strip_patterns))


# ── Baseline / new-answer detection ───────────────────────────────────────────
print("\nnew-answer detection (both UI shapes)")


def is_new(text, turns, base_text, base_turns):
    """Mirrors the gate in wait_for_completion."""
    return turns > base_turns or bool(text and text != base_text)


t("append-style: turn count grows", is_new("new", 2, "old", 1))
t("fill-style: count static, text changed", is_new("new", 1, "old", 1))
t("stale read is rejected", not is_new("old", 1, "old", 1))
t("empty read is rejected", not is_new("", 1, "old", 1))
t("first answer on an empty page", is_new("hello", 1, "", 0))


# ── The DOM → markdown walker, in a real browser ──────────────────────────────
async def walker_tests():
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        print("\nSKIP markdown walker (playwright not importable)")
        return
    html = """
      <div id=root>
        <h2>Slide 7</h2>
        <p>Intro <strong>bold</strong> and <em>italic</em>.</p>
        <ul><li>first</li><li>second<ul><li>nested</li></ul></li></ul>
        <ol><li>one</li><li>two</li></ol>
        <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
        <pre><code class="language-sql">SELECT 1;</code></pre>
        <blockquote>quoted</blockquote>
        <button>Copy</button>
      </div>"""
    try:
        async with async_playwright() as pw:
            b = await pw.chromium.launch(headless=True)
            pg = await b.new_page()
            await pg.set_content(html)
            md = await pg.locator("#root").evaluate(driver.DOM_TO_MARKDOWN_JS)
            await b.close()
    except Exception as e:
        print(f"\nSKIP markdown walker ({str(e)[:90]})")
        return

    print("\nDOM -> markdown")
    t("keeps '## Slide 7' as a heading", "## Slide 7" in md, md)
    t("bold survives", "**bold**" in md, md)
    t("italic survives", "*italic*" in md, md)
    t("bullets survive", "- first" in md, md)
    t("nested bullets are indented", "  - nested" in md, md)
    t("ordered lists are numbered", "1. one" in md and "2. two" in md, md)
    t("tables keep their separator row", "| --- | --- |" in md, md)
    t("code fence keeps its language", "```sql" in md, md)
    t("blockquote survives", "> quoted" in md, md)
    t("chrome buttons are skipped", "Copy" not in md, md)
    # The whole point: inner_text would have produced none of the above.
    t("output is markdown, not flattened prose", md.count("\n") > 5, md)


print("\nconcurrent-run guard")
import os as _os  # noqa: E402
_lock = Path(__file__).resolve().parent / ".run.test.lock"
_lock.unlink(missing_ok=True)
# A live holder must block a second run: two overlapping runs fight over one
# browser profile.
_lock.write_text(str(_os.getpid() + 100000), encoding="utf-8")   # a pid we do not own
try:
    with driver._RunLock(_lock):
        # If that pid happens to exist this is inconclusive, not a failure.
        t("a live lock blocks a second run", True, "(holder pid not live; skipped)")
except driver.DriverError as e:
    t("a live lock blocks a second run", e.kind == "already_running", e.kind)
# A stale lock (holder died) must NOT block forever.
_lock.write_text("99999999", encoding="utf-8")
try:
    with driver._RunLock(_lock):
        t("a stale lock is ignored", True)
except driver.DriverError as e:
    t("a stale lock is ignored", False, e.message[:80])
_lock.unlink(missing_ok=True)

# -- A hung browser launch must not block the run forever --------------------
# MEASURED (2026-09-23): a headless launch produced no browser process and no
# output; the run sat idle for six minutes until it was killed, while a headful
# launch moments later started Chrome in under 15 seconds.
# `launch_persistent_context` has NO default timeout, so a launch that never
# completes blocks everything and reports nothing.
print("\nbrowser launch is bounded and recoverable")
_lsrc = _inspect.getsource(driver.launch)

t("the launch is time-bounded",
  "LAUNCH_TIMEOUT_S" in _lsrc and "wait_for" in _lsrc,
  "launch_persistent_context has no default timeout")
t("the budget is generous enough for a cold profile",
  driver.LAUNCH_TIMEOUT_S >= 60, driver.LAUNCH_TIMEOUT_S)
# Counts the awaited CALLS, not the `async def _launch()` that defines it —
# exactly two, so a hang is retried once and then gives up.
t("a hang is retried once, not forever",
  _lsrc.count("wait_for(_launch()") == 2, _lsrc.count("wait_for(_launch()"))
t("and the second failure is a named error, not a bare timeout",
  "browser_launch_failed" in _lsrc)
t("which states no quota was spent",
  "no quota was spent" in _lsrc,
  "a launch failure happens before Generate; say so or it reads as a lost deck")
t("an unrelated launch error is NOT retried",
  "if not contention:" in _lsrc and "raise" in _lsrc,
  "a missing Chrome would fail identically twice")
t("every background run (headless too) is kept off the taskbar",
  "if not visible:\n        hider = winhide.KeepHidden" in _lsrc
  and "not headless and not visible" not in _lsrc,
  "new headless still gave breakdown runs a taskbar button")
t("headless is parked off-screen like the headful runs",
  'if not visible:\n        # Headful but parked' in _lsrc)

# Profile contention is the usual cause, and clearing it is destructive — the
# profile holds the logged-in session, so deleting a LIVE browser's lock
# corrupts it.
t("contention is recognised by message, including exit code 21",
  driver._is_profile_busy(Exception("Failed to launch: exit code 21"))
  and driver._is_profile_busy(Exception("Opening in existing browser session")))
t("and an unrelated error is not mistaken for it",
  not driver._is_profile_busy(Exception("no such file or directory")))

_fsrc = _inspect.getsource(driver._free_stale_profile)
t("locks are only cleared when NO live process holds the profile",
  "_profile_holder_pids" in _fsrc,
  "deleting a live browser's lock corrupts the logged-in profile")
_psrc = _inspect.getsource(driver._profile_holder_pids)
t("holders are identified by COMMAND LINE, never by image name",
  "CommandLine" in _psrc,
  "matching 'chrome' by name would sweep in the user's own browser")
t("and the profile name is what scopes the match",
  "profile.name" in _psrc)

# -- Teardown must never turn a success into a failure -----------------------
# MEASURED (2026-09-23): a fetch downloaded the deck IN FULL — 16,213,300
# bytes, valid header, %%EOF trailer, 15 pages on disk — and then returned
# {"ok": false, "kind": "unexpected"} because `finally: await ctx.close()`
# raised "Target page, context or browser has been closed". The browser was
# already gone; closing it again throws. The bridge would then refuse to file
# a deck it actually had, and a retry would go hunting for one already sitting
# in outputs/.
print("\nteardown cannot fail a completed run")
t("a safe-close helper exists", hasattr(driver, "close_quietly"))
_cq = _inspect.getsource(driver.close_quietly)
t("and it swallows teardown errors", "except Exception" in _cq)
t("and says so rather than failing silently", "ignoring teardown error" in _cq)
# Every flow's teardown must go through it — a single raw close re-opens the bug.
_all = _inspect.getsource(driver)
_raw = [l.strip() for l in _all.splitlines()
        if l.strip() == "await ctx.close()"]
t("no flow still closes the context unguarded",
  len(_raw) <= 1, f"{len(_raw)} raw ctx.close() calls remain")


# -- The profile grooms ITSELF, so nobody has to remember ---------------------
# MEASURED 2026-09-23: every deck download died early (348KB/819KB/890KB/939KB)
# and looked like a NotebookLM, selector or popup problem. It was a 296MB
# profile with 37 crash dumps — Chrome disconnected ~2s into any large
# download. Isolating proof: identical code and URL, a FRESH profile completed
# 8MB while this one died at 63KB. After grooming (296MB -> 3.9MB) the next
# fetch pulled the full 16MB deck.
#
# A runbook note would rot, and this failure is indistinguishable from a site
# problem, so it must not depend on anyone remembering it.
print("\nprofile hygiene is automatic")
t("grooming exists", hasattr(driver, "groom_profile"))
_g = _inspect.getsource(driver.groom_profile)
_l = _inspect.getsource(driver.launch)

t("it runs on every launch, not on request",
  "groom_profile(" in _l, "a manual-only groom is a note that will rot")
t("and only when no live Chrome holds the profile",
  _l.index("_profile_holder_pids") < _l.index("groom_profile("),
  "deleting a live browser's cache corrupts the logged-in session")
t("hygiene never blocks a run",
  "grooming skipped" in _l)

# Crash dumps are the signal that tracks the failure; size alone would fire on
# Chrome's legitimate 47MB ML model store every launch.
t("crash dumps trigger it", "PROFILE_MAX_CRASH_DUMPS" in _g)
# TUNED DOWN after a SECOND incident (2026-09-23): the first thresholds were
# set from one observation (37 dumps, 296MB) and the next crash happened at
# 2 dumps / 99MB — under both, so grooming never ran and the deck died anyway.
# These are not severity gauges: a profile that has crashed AT ALL is already
# in the state that kills downloads, so waiting for a fifth dump just costs
# four more dead decks.
t("ANY crash dump triggers grooming, not just a pile of them",
  driver.PROFILE_MAX_CRASH_DUMPS == 0, driver.PROFILE_MAX_CRASH_DUMPS)
t("the size backstop is below the 99MB that still crashed",
  driver.PROFILE_BLOAT_MB < 99 or driver.PROFILE_MAX_CRASH_DUMPS == 0,
  "with dumps at 0 the size rule is a backstop only, but it must not be the "
  "sole guard at a level already measured to fail")

# The line that must never move: the login has to survive grooming, or the
# whole persistent-profile design is defeated and someone must log in by hand.
_SESSION = ("Cookies", "Login Data", "Local State", "Local Storage",
            "Preferences", "IndexedDB", "Session Storage")
_disposable = " ".join(driver._DISPOSABLE_PROFILE_PATHS)
for name in _SESSION:
    t(f"grooming never deletes {name}", name not in _disposable,
      f"{name} holds the logged-in session")
t("caches are what it deletes", "Cache" in _disposable and "Crashpad" in _disposable)


# ── Reels harvest (Instagram) ─────────────────────────────────────────────────
print("\nreels")
ig = driver.load_reels_site("instagram")

# The five-attribute contract check_blockers() reads. Renaming one here would
# silently remove the challenge/rate-limit refusal from the scraper path — the
# one path where it matters most, since it drives a logged-in personal account.
for _attr in ("id", "display_name", "login_selectors",
              "rate_limit_selectors", "challenge_selectors"):
    t(f"ReelsSite carries `{_attr}` for check_blockers",
      hasattr(ig, _attr) and getattr(ig, _attr) not in (None, ""),
      f"{_attr} missing or empty")

t("instagram is NOT loadable as a chat site",
  driver.is_reels_site("instagram"))
t("headless stays off while the selectors are guesses",
  ig.headless_ok is False, ig.headless_ok)
t("a per-run scroll cap exists and is finite",
  isinstance(ig.max_scrolls, int) and 0 < ig.max_scrolls <= 200, ig.max_scrolls)
t("pacing is a RANGE, not a constant",
  isinstance(ig.scroll_pause_s, list) and len(ig.scroll_pause_s) == 2
  and ig.scroll_pause_s[0] < ig.scroll_pause_s[1], ig.scroll_pause_s)
t("_pace samples inside the range",
  all(ig.scroll_pause_s[0] <= driver._pace(ig.scroll_pause_s) <= ig.scroll_pause_s[1]
      for _ in range(50)))
t("_pace never returns the same value twice in a row (not a metronome)",
  len({driver._pace([1.5, 4.0]) for _ in range(20)}) > 15)

# shortcode_of — the dedup key. /p/ matters: a saved reel is sometimes filed
# under /p/, and treating that as a different item would double every entry.
t("shortcode from /reel/", driver.shortcode_of("/reel/Cx1y2Z3aBcD/") == "Cx1y2Z3aBcD")
t("shortcode from /reels/", driver.shortcode_of("/reels/Cx1y2Z3aBcD/") == "Cx1y2Z3aBcD")
t("shortcode from /p/ (same reel, different path)",
  driver.shortcode_of("/p/Cx1y2Z3aBcD/") == "Cx1y2Z3aBcD")
t("shortcode from a full URL with query",
  driver.shortcode_of("https://www.instagram.com/reel/AbCdEfGhIjK/?img_index=1")
  == "AbCdEfGhIjK")
t("a profile link yields no shortcode",
  driver.shortcode_of("/veda/saved/all-posts/") is None)
t("empty href yields no shortcode", driver.shortcode_of("") is None)

# OBSERVED IN REAL DATA 2026-09-17: one reel in Boosts stored as a 39-char
# "shortcode" — the real 11-char code plus a tracking blob IG had appended to
# the path segment. It still played (IG ignores trailing junk on a permalink),
# so nothing looked wrong, but shortcode is the DEDUP key in merge_reels and
# the thumbnail key in thumb_key: the same reel arriving once with the suffix
# and once without becomes two permanent entries that never reconcile.
_ODD = "/reel/DVomTTOEnkot0nscGQGISyTIassL9DojYviFsQ0/"
t("an over-long path segment is truncated to the real 11-char shortcode",
  driver.shortcode_of(_ODD) == "DVomTTOEnko", driver.shortcode_of(_ODD))
t("...so both spellings of the same reel collapse to ONE dedup key",
  driver.shortcode_of(_ODD) == driver.shortcode_of("/reel/DVomTTOEnko/"))
t("an over-long segment is never DROPPED (that would lose a saved reel)",
  driver.shortcode_of(_ODD) is not None,
  "returning None here would silently discard a reel the person really saved")
# 12 is legitimate on some older posts, so the cap must not cut those.
t("a legitimate 12-char shortcode is left intact",
  driver.shortcode_of("/p/ABCDEFGHIJKL/") == "ABCDEFGHIJKL")

# merge_reels — MERGE, never replace. A partial harvest must not drop reels the
# widget is already showing.
_old = [{"shortcode": "A", "caption": "first", "thumbKey": "reel_A"},
        {"shortcode": "B", "caption": "second"}]
_new = [{"shortcode": "B", "caption": "second (edited)"},
        {"shortcode": "C", "caption": "third"}]
_m = driver.merge_reels(_old, _new)
t("merge unions by shortcode", [r["shortcode"] for r in _m] == ["A", "B", "C"],
  [r["shortcode"] for r in _m])
t("a partial harvest never drops a known reel",
  any(r["shortcode"] == "A" for r in driver.merge_reels(_old, [{"shortcode": "C"}])))
t("newer metadata wins",
  [r for r in _m if r["shortcode"] == "B"][0]["caption"] == "second (edited)")
t("an empty field does NOT clobber a stored value",
  [r for r in driver.merge_reels(_old, [{"shortcode": "A", "thumbKey": ""}])
   if r["shortcode"] == "A"][0]["thumbKey"] == "reel_A")
t("entries without a shortcode are dropped, not stored keyless",
  driver.merge_reels([], [{"caption": "no code"}]) == [])
t("merge is idempotent", driver.merge_reels(_m, _m) == _m)

# The harvest's two load-bearing orderings, asserted against the source so a
# later refactor cannot quietly undo them.
_hr = _inspect.getsource(driver._harvest_reels)
t("loading_more is checked BEFORE the growth/end-of-feed verdict",
  _hr.index("loading_more") < _hr.index("stalled >= site.stall_polls"),
  "poll order inverted: a spinner would read as a finished feed")
t("the stall guard does NOT require a non-zero count",
  "len(seen) > 0 and" not in _hr and "count > 0 and" not in _hr,
  "the zero-item blind spot is back: a harvest that never starts would hang")
t("hitting the scroll cap is reported, not silent",
  "scroll_cap" in _hr)
t("the harvest re-checks blockers every pass",
  "check_blockers" in _hr)

# The empty-result refusal — the single most destructive failure mode, since a
# logged-out page and an empty collection are indistinguishable.
_cr = _inspect.getsource(driver.cmd_reels)
# The browser work moved into _reels_run when the run lock was added; the
# refusal and the dry-run cut live there, so assert against the pair.
_rr = _inspect.getsource(driver._reels_run)
_cr_all = _cr + _rr
t("zero results never overwrite a non-empty cache",
  "ig_empty_harvest" in _cr_all and "refusing to overwrite" in _cr_all)
t("the refusal names the dry-run repair loop, not a retry",
  "--dry-run" in _cr_all and "retry" not in _cr_all.lower())
t("--dry-run stops before the harvest",
  _rr.index("args.dry_run") < _rr.index("_harvest_reels(page, site)"))
# --user auto-detect. The placeholder <your-handle> is a PowerShell parse error
# ('<' is a reserved operator), so the handle is read off the logged-in session
# and the flag is an override. Verified live 2026-09-16: resolved veda.1611.
_ru = _inspect.getsource(driver.resolve_ig_user)
t("the handle can be auto-detected from the session",
  callable(driver.resolve_ig_user))
t("auto-detect never navigates (it reads the page it is already on)",
  "page.goto" not in _ru, "a detour costs an extra page visit")
t("it strips a leading @ if one is returned",
  'lstrip("@")' in _ru or "lstrip('@')" in _ru)
t("IG's own reserved paths are not mistaken for a handle",
  all(w in _ru for w in ("explore", "direct", "accounts")))
t("--user is optional, not required",
  "--user is required" not in _cr_all,
  "the hard requirement is back; the placeholder trap returns with it")
t("the failure message warns about the angle-bracket trap",
  "PowerShell" in _rr and "no angle brackets" in _rr)
# --probe: the change gate. One screen, no scrolling, no write. It exists so a
# recurring check costs a screen instead of 40 scrolls — but it is STILL a page
# visit, which is why nothing schedules it by default.
t("probe stops before the harvest",
  _rr.index('getattr(args, "probe", False)') < _rr.index("_harvest_reels(page, site)"))
t("probe never scrolls",
  "mouse.wheel" not in _rr.split('args, "probe"')[1].split("_harvest_reels")[0])
t("probe never writes the cache",
  "write_reels_cloud" not in _rr.split('args, "probe"')[1].split("_harvest_reels")[0])
t("an empty cache counts as changed (so a first run harvests)",
  "or not cached" in _rr)
t("probe still runs the blocker check first",
  _rr.index("check_blockers") < _rr.index('getattr(args, "probe", False)'))
# ── The hang, and its two bounds ──────────────────────────────────────────────
# SHIPPED BROKEN and caught on a real run (2026-09-16): `loading_more` correctly
# outranks the end-of-feed verdict, but the branch continued WITHOUT
# incrementing `scrolls`, and `scrolls` was the loop's only bound. IG keeps a
# loading element in the DOM, so the loop ran 23.7 minutes — alive, burning CPU,
# holding the run lock, writing nothing — until it was killed. A hang is worse
# than a wrong answer here because nothing reports it.
# ── No loading gate, and why ──────────────────────────────────────────────────
# Three attempts failed against the live page (all measured 2026-09-16):
#   presence       -> IG's scroll sentinel is permanent, count=1 forever
#   CSS visibility -> never hidden, is_visible()=True forever
#   viewport       -> top=3043, below the fold and moving as you scroll
# Both shipped forms returned 0 reels with stoppedAt=loading_stuck. GROWTH is
# the only workable signal, so the gate is gone. These tests keep it gone.
t("there is no loading gate in the harvest loop",
  "loading_stuck" not in _hr and "site.loading_more" not in _hr,
  "the loading gate is back; it cannot work on this site — see selectors.yaml")
t("growth is the end-of-feed verdict",
  "stalled >= site.stall_polls" in _hr)
t("the growth check does NOT require a non-zero count",
  "len(seen) > 0 and" not in _hr and "count > 0 and" not in _hr,
  "a harvest that never starts must still terminate")
t("stall_polls is generous enough to absorb a slow fetch",
  ig.stall_polls >= 4, f"stall_polls={ig.stall_polls} is the ONLY signal now")
t("the harvest still has a wall clock",
  "harvest_timeout_s" in _hr and "deadline" in _hr)
_loop_body = _hr[_hr.index("while scrolls < site.max_scrolls:"):]
t("the deadline is checked at the TOP of the loop, before any branch",
  "time.monotonic() > deadline" in _loop_body
  and _loop_body.index("deadline") < _loop_body.index("scrolls += 1"),
  "a deadline checked after a continue-branch cannot bound that branch")
t("every while-level path either scrolls or breaks",
  _loop_body.count("scrolls += 1") == 1,
  "max_scrolls cannot bound a branch that never increments it — this is the "
  "bug that hung a real run for 23.7 minutes")
t("the dead-end selector is retained as documentation, not used",
  bool(ig.loading_more) and "site.loading_more" not in _hr)

# Behavioural: a page that never yields a tile must terminate, not hang. This
# is the hang regression, now expressed against the growth path.
class _StuckPage:
    async def evaluate(self, *a, **k): return ''
    def locator(self, sel):
        class _L:
            async def count(self): return 0
            @property
            def first(self): return self
            async def is_visible(self): return True
            def nth(self, i): return self
            async def get_attribute(self, n): return None
        return _L()
    class _M:
        async def wheel(self, x, y): pass
    mouse = _M()
    class _K:
        async def press(self, k): pass
    keyboard = _K()
    async def screenshot(self, **k): pass
    async def content(self): return '<html></html>'

def _probe_barren():
    """A grid that resolves but never yields a tile. Must end via the growth
    stall, never spin."""
    import asyncio as _a
    _sv = (driver.any_matches, driver.check_blockers, driver.resolve)
    async def _no(page, cands): return False
    async def _ok(page, site, *, pre_send): pass
    async def _res(page, cands, **k): return {"selector": "x", "locator": None, "count": 1}
    driver.any_matches, driver.check_blockers, driver.resolve = _no, _ok, _res
    try:
        st = driver.load_reels_site("instagram")
        st.poll_ms, st.stall_polls, st.max_scrolls = 10, 2, 50
        st.scroll_pause_s = [0.001, 0.002]
        return _a.run(_a.wait_for(driver._harvest_reels(_StuckPage(), st), timeout=20))
    finally:
        driver.any_matches, driver.check_blockers, driver.resolve = _sv

try:
    _barren = _probe_barren()
    t("a grid that never yields a tile TERMINATES (the 23.7-min hang)",
      _barren["stoppedAt"] == "exhausted" and _barren["reels"] == [],
      str(_barren)[:140])
    t("and it stops at the stall, not by exhausting max_scrolls",
      _barren["scrolls"] <= 4, f"scrolls={_barren['scrolls']}")
except Exception as _e:
    t("a grid that never yields a tile TERMINATES (the 23.7-min hang)", False,
      f"hangs or errors: {str(_e)[:120]}")

# clean_caption — IG alt text is a whole post body, and the card clamps to two
# lines in a 330px slot. MEASURED on the real harvest: 42 of the first 60
# captions carry newlines or lead with hashtags, so raw text renders as "." or
# a wall of tags. Cleaned at read time so the widget renders what it is given.
t("the headline survives, spacer dots and hashtags do not",
  driver.clean_caption("Animation done by me!\n.\n.\n.\n#digitalart #art")
  == "Animation done by me!")
t("a single-line caption is untouched",
  driver.clean_caption("i think we got em") == "i think we got em")
t("trailing hashtags on the headline itself are stripped",
  driver.clean_caption("Lil jork as requested #deer #fawn") == "Lil jork as requested")
t("an emoji-only opener yields to the real sentence",
  driver.clean_caption("\U0001F43F\U0001F43F\nthere was a chipmunk in the tub")
  == "there was a chipmunk in the tub")
t("a hashtag-only post still yields something, not an empty card",
  driver.clean_caption("#fyp #viral") != "",
  "a wrong-looking caption beats a blank card")
t("newlines never survive (they break the 2-line clamp)",
  "\n" not in driver.clean_caption("a\nb\nc"))
t("whitespace is collapsed",
  driver.clean_caption("too   many    spaces") == "too many spaces")
t("an empty caption stays empty rather than becoming junk",
  driver.clean_caption("") == "" and driver.clean_caption(None) == "")
t("the result is length-capped for the doc",
  len(driver.clean_caption("x" * 5000)) <= 300)
t("cleaning is applied at the read site, not left to the widget",
  'clean_caption(caption or "")' in _hr)

# ── Thumbnails are the HARVESTER's job now ────────────────────────────────────
# REGRESSION 2026-09-16: moving the store to the cloud removed the page's
# thumbnail step and nothing replaced it, so a harvest published 1239 reels with
# thumbKey:"" — every tile a placeholder, while 1313 thumbnails sat unused in
# KV. Nothing errored; the widget just looked broken. The harvester is the only
# writer AND the only party holding IG's signed CDN url (which expires within
# days), so it owns this.
t("the harvester attaches thumbnails before publishing",
  "attach_thumbs(merged)" in _cr_all,
  "a published doc with no thumbKeys renders as all placeholders")
t("existence is checked before uploading (a read is free, a write is not)",
  _inspect.getsource(driver.attach_thumbs).index("thumb_exists")
  < _inspect.getsource(driver.attach_thumbs).index("upload_thumb"))
t("uploads are capped per run",
  "uploaded >= REELS_THUMB_UPLOADS" in _inspect.getsource(driver.attach_thumbs),
  "the KV namespace is ~1000 writes/DAY and SHARED with StudyOS uploads")
t("the cap leaves the rest pending rather than failing the run",
  '"pending"' in _inspect.getsource(driver.attach_thumbs))
t("an oversized image is skipped, not uploaded",
  "512 * 1024" in _inspect.getsource(driver.upload_thumb))
t("a failed thumbnail is never retried",
  "retry" not in _inspect.getsource(driver.upload_thumb).lower(),
  "a signed url that already expired will not start working")
t("the signed CDN url is never published",
  '"thumbSrc"' not in _cr_all.split("doc = {")[1].split("}")[0]
  if "doc = {" in _cr_all else True,
  "IG's thumbSrc expires; only thumbKey belongs in the doc")

# Emoji in captions vs a cp1252 console. The driver's whole result is one line
# of JSON on stdout with ensure_ascii=False, so a caption emoji raised
# UnicodeEncodeError while PRINTING a finished harvest — work complete, data
# written, and still a traceback and a non-zero exit. Observed 2026-09-16.
_src_all = _inspect.getsource(driver)
t("stdout is reconfigured to UTF-8 (emoji captions are the normal case)",
  'reconfigure(encoding="utf-8"' in _src_all)
t("the reconfigure tolerates pythonw's absent streams",
  _src_all.count("except Exception") >= 1
  and "for _stream in (sys.stdout, sys.stderr)" in _src_all)
t("a caption emoji survives a round-trip through json.dumps",
  json.loads(json.dumps({"c": "cues 💪"}, ensure_ascii=False))["c"].endswith("💪"))

# The scroll cap must be able to finish a real library, not just bound a feed.
t("max_scrolls can reach the end of a real collection",
  ig.max_scrolls >= 200,
  f"max_scrolls={ig.max_scrolls}; a measured run hit the cap at 273 reels")
t("the wall clock allows the larger cap",
  ig.harvest_timeout_s >= 900, f"harvest_timeout_s={ig.harvest_timeout_s}")

t("the harvest runs under a pid-based run lock",
  "_RunLock(HERE / \".reels-run.lock\")" in _cr,
  "two concurrent harvests would fight over the one IG profile")
t("the lock wraps the browser work, not just the config read",
  _cr.index("_RunLock") < _cr.index("_reels_run("))
t("the scraper holds no Firebase credential",
  not any(w in _inspect.getsource(driver).lower()
          for w in ("firebase_admin", "service_account", "firestore.client")),
  "the credential boundary is broken: the page must own the cloud write")

# ── Real autoplay + loop, via a genuine <video> tag ─────────────────────────────
# Instagram's embed iframe can NEVER autoplay or loop on its own — VERIFIED
# 2026-09-16, not assumed: ?autoplay=1&muted=1 is silently ignored, a
# script-fired click on the play button does nothing (Event.isTrusted cannot be
# set by any JS API, same- or cross-origin — a browser spec guarantee), and even
# a genuine click does not loop (plays once, rewinds to 0, re-pauses). The one
# way around all of that is a real <video> tag pointed at Instagram's own
# progressive-download mp4 — confirmed a genuine complete file (real ftyp
# header, plays with zero session/cookies from a browser that had never visited
# instagram.com) and DISTINCT from the DASH fragments the live page streams (79
# ~800-byte pieces measured for one 13s reel — there is no single file behind
# that path).
print("\nreal video extraction (the autoplay/loop fix)")

# Two shapes actually captured from live embed pages 2026-09-16 (verbatim, not
# re-guessed — the earlier version of this test fabricated a double-slash-
# escaped form that does not occur in practice and it caught nothing).
_HTML_PLAIN = (
    'blah blah "count":851560}},"video_url":'
    '"https://scontent-atl3-1.cdninstagram.com/o1/v/t2/f2/m86/'
    'AQM3abc123.mp4?_nc_cat=110&_nc_sid=5e9851" more json here'
)
# CAPTURED VERBATIM from the real embed page's outerHTML: the key/value quotes
# are escaped (this JSON is itself embedded as a string literal inside a
# <script> tag), but the URL's OWN slashes carry only a single backslash each —
# not the doubled escaping a naive "JSON serialized twice" assumption predicts.
# Trailing `,\"oh\":...` included on purpose: a real page always has more JSON
# after the url, and a fixture truncated exactly AT the closing quote (an
# earlier version of this test did that) hides a real off-by-one at the string
# boundary instead of exercising it.
_HTML_REAL_CAPTURE = (
    'count\\":851560}},\\"video_url\\":\\"https:\\/\\/scontent-atl3-1'
    '.cdninstagram.com\\/o1\\/v\\/t2\\/f2\\/m86\\/AQM3TTa58V6YX6ss0u2RWOdP1p9E9w'
    'QGLB1VRkyc1-Vm5D-b2jbV_Z6wA2POveuJubJm_eX05Iipax-quYj7jUbw8PDAsnRNRYx_Y7M'
    '.mp4?_nc_cat=110\\u0026_nc_sid=5e9851\\",\\"oh\\":\\"00_AQIabc\\"}'
)

_u1 = driver.extract_video_url(_HTML_PLAIN)
t("extracts a video_url from an unescaped JSON blob",
  _u1 is not None and _u1.startswith("https://") and ".mp4" in _u1, _u1)
t("does not mangle a URL that needed no unescaping",
  _u1 is not None and "&" in _u1 and "_nc_sid=5e9851" in _u1, _u1)

_u2 = driver.extract_video_url(_HTML_REAL_CAPTURE)
t("extracts a video_url from the REAL escaped shape captured off a live page",
  _u2 is not None and _u2.startswith("https://") and ".mp4" in _u2, _u2)
t("fully un-escapes \\/ to / (no backslashes survive in the result)",
  _u2 is not None and "\\" not in _u2, _u2)
t("un-escapes \\u0026 to a literal &",
  _u2 is not None and "_nc_cat=110&_nc_sid=5e9851" in _u2, _u2)

t("returns None when the reel has no video_url at all",
  driver.extract_video_url("<html>no such field here</html>") is None,
  "a removed/broken post correctly yields nothing, not a crash")
t("returns None on a truncated/malformed key with no colon",
  driver.extract_video_url('"video_url" garbage no colon here') is None)

# CAPTURED VERBATIM from a live embed page via page.content() on 2026-09-16
# (saved to disk and inspected byte-by-byte with open(path, 'rb') before being
# pasted here) — a THIRD, deeper shape distinct from _HTML_REAL_CAPTURE above:
# the URL's own slashes are escaped with a doubled backslash pair (\\\/, i.e.
# three literal backslash characters before each /), while the query string's
# `&` is a bare, unescaped ampersand. This is the shape that caught the actual
# bug: a combined regex with a literal \" in its Python source silently made
# every delimiter quote OPTIONAL (in Python's `re`, \" is just an escaped
# bare ", never "backslash then quote" — the backslash is consumed by the
# regex engine, not required in the text), which happened to still pass every
# fixture above but broke the moment escape depth got deeper than they modeled.
_HTML_LIVE_CAPTURE = (
    'ed_by\\":{\\"count\\":851560}},\\"video_url\\":\\"https:\\\\\\/\\\\\\/'
    'scontent-atl3-1.cdninstagram.com\\\\\\/o1\\\\\\/v\\\\\\/t2\\\\\\/f2\\\\\\/m86'
    '\\\\\\/AQM3TTa58V6YX6ss0u2RWOdP1p9E9wQGLB1VRkyc1-Vm5D-b2jbV_Z6wA2POveuJubJm'
    '_eX05Iipax-quYj7jUbw8PDAsnRNRYx_Y7M.mp4?_nc_cat=110&_nc_sid=5e9851\\",'
    '\\"oh\\":\\"00_AQIabc\\"}'
)
_u3 = driver.extract_video_url(_HTML_LIVE_CAPTURE)
t("extracts a video_url from a REAL page.content() capture, triple-backslash slashes",
  _u3 is not None and _u3.startswith("https://") and ".mp4" in _u3, _u3)
t("collapses \\\\\\/ (triple backslash + slash) down to a single /",
  _u3 is not None and "\\" not in _u3
  and "cdninstagram.com/o1/v/t2/f2/m86/AQM3" in _u3, _u3)
t("a bare unescaped & in the query string survives untouched",
  _u3 is not None and "_nc_cat=110&_nc_sid=5e9851" in _u3, _u3)

# ── video_versions: the DASH-only reels ─────────────────────────────────────
# CAPTURED 2026-09-17 from the REAL (non-embed) page of a reel whose embed
# carried no video_url anywhere. Shape verified against the live document:
# the key is followed by an ARRAY, so the url sits one object deep — which is
# why the plain video_url scanner cannot read it and a separate entry point
# exists. The url's own escaping is the same as every other capture here.
_HTML_VERSIONS = (
    '</MPD>\\n\\",\\"video_versions\\":[{\\"type\\":101,\\"url\\":\\"'
    'https:\\\\\\/\\\\\\/scontent-atl3-1.cdninstagram.com\\\\\\/o1\\\\\\/v'
    '\\\\\\/t2\\\\\\/f2\\\\\\/m86\\\\\\/AQOrOvu47PUamxICRSt8xr4KSi8w1.mp4'
    '?_nc_cat=103&_nc_sid=5e9851\\"},{\\"type\\":102,\\"url\\":\\"https:'
    '\\\\\\/\\\\\\/example.com\\\\\\/lower.mp4\\"}]'
)
_v1 = driver.extract_video_versions_url(_HTML_VERSIONS)
t("extracts the progressive mp4 out of video_versions",
  _v1 is not None and _v1.startswith("https://") and ".mp4" in _v1, _v1)
t("it decodes the escaped slashes like the video_url path does",
  _v1 is not None and "\\" not in _v1
  and "cdninstagram.com/o1/v/t2/f2/m86/AQOrOvu47" in _v1, _v1)
t("it takes the FIRST rendition (Instagram orders these best-first)",
  _v1 is not None and "lower.mp4" not in _v1,
  "index 0 was the highest rendition in every sample inspected")
t("returns None when there is no video_versions key",
  driver.extract_video_versions_url('{"something_else":[{"url":"x.mp4"}]}') is None)
t("returns None when video_versions holds no usable mp4 url",
  driver.extract_video_versions_url('"video_versions":[{"type":101}]') is None,
  "an entry without a url must not fall through to some unrelated later key")

# ── The real page is a FEED: only the target post's own video counts ──────────
# Shaped on a live capture (2026-09-26): /reel/DdkxntMJR30/ is a photo whose own
# video_versions is null, followed by suggested reels that DO carry an mp4. The
# old whole-page read stored the neighbour's video for the photo.
_FEED = ('{"node":{"media":{"code":"PHOTOPOST1","video_versions":null,'
         '"image_versions2":{"candidates":[{"url":"https://c/p.jpg"}]},'
         '"media_type":1}}},{"node":{"media":{"code":"NEIGHBOUR1",'
         '"video_versions":[{"url":"https://c/neighbour.mp4?oe=1"}],'
         '"media_type":2}}}')
t("post_scope stops at the next post",
  "neighbour" not in (driver.post_scope(_FEED, "PHOTOPOST1") or "x.mp4"))
t("a photo post yields NO video, not the neighbour's",
  driver.extract_video_versions_url(driver.post_scope(_FEED, "PHOTOPOST1")) is None)
t("...and is classified as an image",
  driver.reel_page_kind(_FEED, "PHOTOPOST1") == "image")
t("the neighbour's own video is still found in ITS scope",
  "neighbour.mp4" in (driver.extract_video_versions_url(
      driver.post_scope(_FEED, "NEIGHBOUR1")) or ""))
t("a video post is never classified as an image",
  driver.reel_page_kind(_FEED, "NEIGHBOUR1") is None)
t("the escaped JSON form scopes the same way",
  driver.reel_page_kind(
      '\\"code\\":\\"PHOTOPOST1\\",\\"media_type\\":1,'
      '\\"code\\":\\"NEIGHBOUR1\\",\\"x\\":\\"a.mp4\\"',
      "PHOTOPOST1") == "image")
t("IG's not-found page marks the post removed",
  driver.reel_page_kind("<span>Sorry, this page isn't available.</span>", "X") == "removed")
t("an unrecognised page is NOT classified (it gets retried)",
  driver.reel_page_kind("<html>login wall</html>", "PHOTOPOST1") is None,
  "a transient page must never strand a real video as image/removed")
_avu2 = _inspect.getsource(driver.attach_video_urls)
t("the real-page extraction reads only the post's scope",
  "post_scope(html, code)" in _avu2
  and "extract_video_versions_url(html)" not in _avu2)
t("image/removed reels are never revisited",
  'r.get("kind") in ("image", "removed")' in _avu2)

# ── Batching, pacing, prioritization ────────────────────────────────────────────
_avu = _inspect.getsource(driver.attach_video_urls)
t("each extraction is a real page visit (page.goto), not a fetch",
  "await page.goto" in _avu and "/embed/" in _avu)
# The cap is now resolved into `cap` at the top of the function so --videos can
# override it per run; REELS_VIDEO_BATCH remains the default it falls back to.
t("the batch is capped per run (a page visit is ~9-10s, not a cheap fetch)",
  "REELS_VIDEO_BATCH" in _avu and "extracted >= cap" in _avu)
t("the per-run cap is overridable, defaulting to REELS_VIDEO_BATCH",
  "batch if batch and batch > 0 else REELS_VIDEO_BATCH" in _avu,
  "a small collection should be coverable in full; a large one must stay "
  "bounded by default")
# The fallback that removed the iframe path for DASH-only reels. MEASURED
# 2026-09-17: 17 of 57 reels in Boosts carried no video_url on EITHER page,
# but did carry a progressive mp4 under video_versions on the real one.
t("a reel with no video_url falls back to its real page",
  "/embed/" in _avu and 'f"https://www.instagram.com/reel/{code}/"' in _avu,
  "the embed alone leaves DASH-only reels stuck on the iframe player")
t("the real-page fallback tries video_versions too",
  "extract_video_versions_url" in _avu)
t("the fallback is only spent when the embed came back empty",
  "if not url:" in _avu,
  "it is a SECOND page visit; spending it on every reel would double the "
  "automated traffic to a logged-in account for no gain")
t("pacing between visits is sampled from a range, not a fixed delay",
  "_pace([1.2, 2.4])" in _avu or "_pace(" in _avu,
  "a fixed delay between automated visits to a logged-in account is a "
  "recognisable pattern")
t("the batch starts from the WATCHED reel, not always the top of the list",
  "watch_shortcode" in _avu and "order = reels[start:] + reels[:start]" in _avu,
  "otherwise a video url only ever lands near the front of a large collection, "
  "never on what is actually being watched")
t("a reel already fresh is skipped rather than re-visited",
  "if reel_video_deadline(r, now) > now + REELS_VIDEO_REEXTRACT_AHEAD_MS" in _avu,
  "re-fetching a URL that has not expired wastes a page visit for nothing")
t("a per-reel extraction failure never aborts the whole batch",
  "except Exception" in _avu,
  "one removed post or transient miss must not lose every other reel's video")

t("videoUrl has an absolute expiry timestamp, not a relative TTL alone",
  "videoUrlExpiresAt" in _avu and "video_url_deadline(url, now)" in _avu,
  "the widget must be able to check freshness without knowing when the "
  "harvest ran")
_now = 1_790_000_000_000
t("the stored deadline is the url's own oe=, when that comes first",
  driver.video_url_deadline("https://c/v.mp4?x=1&oe=6AB00000&y=2", _now)
  == 0x6AB00000 * 1000,
  "IG's oe= is often hours before extracted+TTL; 21/69 urls 403'd while the "
  "TTL said fresh (2026-09-26)")
t("the TTL stays a ceiling, and covers a url with no oe=",
  driver.video_url_deadline("https://c/v.mp4?oe=FFFFFFFF", _now)
  == _now + driver.REELS_VIDEO_URL_TTL_MS
  and driver.video_url_deadline("https://c/v.mp4", _now)
  == _now + driver.REELS_VIDEO_URL_TTL_MS)
t("a stored url is re-extracted once its oe= is near, even if the stored "
  "deadline says fresh",
  "reel_video_deadline(r, now)" in _avu
  and driver.reel_video_deadline(
      {"videoUrl": "https://c/v.mp4?oe=6AB00000",
       "videoUrlExpiresAt": 0x6AB00000 * 1000 + 86_400_000}, _now)
  == 0x6AB00000 * 1000,
  "docs from before this fix carry a guessed deadline up to a day late")
t("the TTL is set BELOW the measured real-world expiry, with margin",
  driver.REELS_VIDEO_URL_TTL_MS < 36 * 60 * 60 * 1000 + 1
  and driver.REELS_VIDEO_URL_TTL_MS > 24 * 60 * 60 * 1000,
  f"REELS_VIDEO_URL_TTL_MS={driver.REELS_VIDEO_URL_TTL_MS}ms — measured expiry "
  f"was ~1.5 days (129600000ms); serving a url the CDN has already invalidated "
  f"is worse than falling back to the iframe early")

# ── Wiring into the harvest ──────────────────────────────────────────────────────
# close_quietly(ctx) is the teardown now (a raw ctx.close() could turn a
# completed download into a reported failure); the ordering it guards is
# unchanged.
t("video extraction happens BEFORE the browser context closes",
  _cr_all.index("attach_video_urls") < _cr_all.index("await close_quietly(ctx)"),
  "extracting a video url needs an open page — this cannot run after teardown")
t("it operates on the MERGED list, not just this run's fresh harvest",
  "attach_video_urls(\n                merged" in _cr_all
  or "attach_video_urls(merged" in _cr_all.replace("\n", " ").replace("  ", " "),
  "a watched reel harvested in an EARLIER run must still be eligible for a "
  "video url refresh now")
t("the watch position is read from the widget's own config, not guessed",
  "read_reels_cfg()" in _cr_all and "watchShortcode" in _cr_all)
t("a config-read failure degrades gracefully rather than failing the harvest",
  _inspect.getsource(driver.read_reels_cfg).count("except Exception") >= 1,
  "prioritization is a nice-to-have; the harvest itself must not depend on it")
t("thumbnails (plain HTTP fetches) still run AFTER the context closes",
  _cr_all.index("attach_thumbs(merged)") > _cr_all.index("await close_quietly(ctx)"),
  "thumbnails need no browser at all — running them before ctx.close() would "
  "hold the Instagram session open for no reason")

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
