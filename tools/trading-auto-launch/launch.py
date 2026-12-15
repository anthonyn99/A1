"""
Trading Auto Launch
=====================
On every market weekday (Mon–Fri, skipping NYSE holidays), the FIRST time you
wake / unlock / boot your laptop at or after 6 AM in this PC's own time zone, it
first makes you confirm your Daily Reminder, and only then opens:
  - WeBull Desktop   →  left   panel
  - TradeHub         →  middle panel  (focus the existing tab or open one when
                        absent, then move its window to the middle panel)
  - TaskHub          →  right  panel  (Brave app shortcut)

THE ANALYSIS TAB IS NOT PART OF THIS FLOW ANY MORE. The prompt you picked in
TradeHub → Analysis (2026-11-01) and its saved links go out ON THEIR
OWN, from a second scheduled task: `launch.py --analysis`, at 6 AM in this PC's
own time zone (Mountain, Eastern, wherever it is; the same rule TradeHub builds
its tabs by), or the first time the PC is opened after that. It never waits for
the Daily Reminder or for anything else here. See DAILY ANALYSIS.

6 AM is wall-clock time all year: standard and daylight time alike. Every check
here reads the PC's local clock, and setup() registers the 6 AM trigger WITHOUT
a UTC offset, so Task Scheduler does not pin it to UTC (a pinned trigger drifts
to 5 or 7 AM when the clocks change).

You can also deploy this whole flow ON DEMAND from TradeHub → Analysis → "Deploy
Trading Auto Launch". Because TradeHub is already open there, it reuses that
window instead of opening a new one (see --from-tradehub). That button reaches this
script through the tradingautolaunch:// URL protocol registered by --setup.

THE DAILY REMINDER GATE runs before any of that (after the WiFi check): it fetches
TradeHub → Playbook → Daily Reminder and shows it in a scrollable dialog. Nothing
launches until you click Confirm; closing it cancels the launch and leaves the day
unmarked, so the next wake/unlock asks again. See the DAILY REMINDER GATE config
block below.

The daily analysis is the automated equivalent of clicking "Launch Analysis": it fetches the
prompt you picked in TradeHub's Analysis tab (TradeHub pushes it to the trade-dashboard
Cloudflare worker) and opens the AI site with that prompt already sent — no manual
paste / Enter. WHICH site is whatever TradeHub → Analysis → "AI destination" is set to
(ChatGPT, Claude, Gemini, …); the two stay in sync automatically. See the AI ANALYSIS
AUTOMATION config block below.
PRECONDITIONS: stay signed in to that AI site in Brave's default profile, and keep the
Vault extension enabled — it is what types the prompt into the composer and sends it.

NOTE: Editing this file's behavior does NOT require re-running --setup — Task
Scheduler runs the script fresh each trigger. Only re-run --setup if the TRIGGERS
or task settings change.

It fires on ALL of these so nothing is missed on a laptop:
  - waking from sleep + unlocking the screen   (session-unlock trigger)
  - a fresh boot / login                        (logon trigger)
  - already-on-and-unlocked at 6 AM             (daily trigger)
  - classic wake-from-sleep event               (power event trigger)
It only launches ONCE per day (first qualifying trigger wins), only on days the
US stock market is open, and it runs even when the laptop is on battery.

USAGE
-----
  1. Tweak the layout coordinates below if windows land in the wrong spot.
  2. Run ONCE to (re)install into Task Scheduler:
         python launch.py --setup
     (If it complains about permissions, run that from an Administrator terminal.)
  3. Done. Runs silently from now on.

  To remove:   python launch.py --uninstall
  Test now:    python launch.py --test           (runs the full flow immediately,
                                                    reminder gate included)
  Reminder:    python launch.py --test-reminder  (just the gate — launches nothing)
  Logs:        tools/trading-auto-launch/launch.log

  NOTE: If you had an older version installed, you MUST re-run --setup so the new
  battery / unlock / market-day behavior takes effect.
"""

# ==============================================================================
#  LAYOUT — pixel coordinates on your 5120 × 1440 ultrawide
#  Format: [left_x, top_y, width, height]
#  Tweak widths until each window lands where you want it.
# ==============================================================================

SCREEN_W = 5120
SCREEN_H = 1440   # native panel height. The ACTUAL window height is auto-reduced at
                  # runtime to the work area (screen minus the Windows taskbar) so no
                  # window content ever hides behind the taskbar. See _apply_work_area().

# Three equal columns that exactly tile the 5120-wide screen (widths sum to 5120, no
# gaps). The height value here is a placeholder — _apply_work_area() overwrites it with
# the real usable height at launch. The launcher also compensates for Windows' invisible
# ~7px DWM window border (see _place) so the VISIBLE edges of the three windows sit
# perfectly flush against each other and the screen edges.
WEBULL_POS   = [   0, 0, 1707, SCREEN_H]   # ← left
TRADEHUB_POS = [1707, 0, 1706, SCREEN_H]   # ← middle
TASKHUB_POS  = [3413, 0, 1707, SCREEN_H]   # ← right

# ==============================================================================
#  URLs
# ==============================================================================

# TradeHub lives in the private repo (A1-Priv) since 2026-10-10.
TRADEHUB_URL = "https://a1-priv.av1.workers.dev/tradehub.html"
# TaskHub opens via its installed Brave app (app-id below) — no URL needed here

# ==============================================================================
#  AI ANALYSIS AUTOMATION
#  After the morning windows open, fetch the prompt you selected in TradeHub's
#  Analysis tab (TradeHub pushes it to this worker) and get it ANSWERED — no manual
#  paste / Enter.
#
#  WHICH DESTINATION: TradeHub → Analysis → "Send to" pushes the ticked units (Orca,
#  MAGI) or a chat site's aiUrl alongside the prompt. Nothing to configure here.
#
#  ORCA (2026-12-15) — the units answer in the background on this PC, through
#  ORCA's own local address; no tab opens. TradeHub shows the run and its report.
#
#  MAGI — THE DEFAULT PATH. The existing console receives the prompt and unit list
#  in its URL fragment. When absent, MAGI opens with that fragment and convenes.
#  A fragment never reaches a server, so a
#  long prompt cannot 431, nothing extra is stored to carry it, and no extension is
#  involved at all. The MAGI engine must be running on this PC (it starts at logon).
#
#  A CHAT SITE — the other path, for a destination you have to type into. The AI tab
#  is opened with a "#tbauto" marker in its URL and the VAULT EXTENSION does the
#  rest — its content script runs inside the AI page, so it
#  can pull the prompt, type it into the composer and click send. That is the only
#  approach that actually works:
#    · A ?q=<prompt> URL is out — real prompts are long enough that the URL plus the
#      site's auth cookies overflow the server's header limit (HTTP 431).
#    · OS keystrokes are out — the old code pressed Shift+Esc to focus ChatGPT's
#      message box, but Shift+Esc is BRAVE'S OWN Task Manager shortcut. Brave ate it,
#      the Task Manager opened on top, and the following Ctrl+V + Enter landed in
#      THAT window, where Enter is "End task". Nothing was ever typed into ChatGPT.
#
#  The prompt is still copied to the clipboard as a manual fallback.
#
#  PRECONDITIONS: for MAGI, the engine running on this PC and each unit signed in
#  (magi login <site>). For a chat site, being signed in to it in Brave's default
#  profile, with the Vault extension enabled.
# ==============================================================================

CHATGPT_ANALYSIS_ENABLED = True   # master switch for the whole AI analysis step
TD_WORKER_URL            = "https://trade-dashboard.av1-2.workers.dev"

# On the morning run saved links open as tabs in the existing TradeHub window, so
# this position is only used when there is no TradeHub window to add them to.
CHATGPT_POS = [1707, 0, 1706, SCREEN_H]

# ==============================================================================
#  DAILY ANALYSIS  (its own scheduled task since 2026-11-01)
#  The prompt and saved links launch on their own. News topics stay in Debrief.
#  `launch.py --analysis` runs from the TradingDailyAnalysis task on the same four
#  triggers (6 AM daily, logon, unlock, wake) and sends it ONCE per market day,
#  at the first trigger at or after ANALYSIS_HOUR in THIS PC'S OWN time zone, so
#  6 AM is 6 AM local in Mountain or Eastern alike, exactly as TradeHub builds
#  its tabs (tbLastMorningSlot). Before 6 it simply exits: the 6 AM trigger, or
#  the next unlock after it, sends it. No process sits waiting, and the only
#  network call is the one GET of /analysis-config the launch always made (a
#  worker read: no KV write, no cron, nothing new on Cloudflare).
# ==============================================================================

ANALYSIS_HOUR      = 6
ANALYSIS_TASK_NAME = "TradingDailyAnalysis"
# MAGI convenes on arrival, so at a cold boot the console must not beat its
# engine (it starts at the same logon). Tony's engine answers here; the run waits
# up to MAGI_ENGINE_WAIT seconds for it, then opens MAGI regardless.
MAGI_ENGINE_HEALTH = "http://127.0.0.1:8000/api/health"
MAGI_ENGINE_WAIT   = 180
# ORCA on this PC (docs/deliberation.md in its repo). It starts at the same logon,
# so a cold boot waits for it up to ORCA_WAIT seconds.
ORCA_LOCAL   = "http://127.0.0.1:8010"
ORCA_PROFILE = "tony"
ORCA_WAIT    = 180

# ==============================================================================
#  DAILY REMINDER GATE
#  Before ANY trading app opens, the launcher shows you the TradeHub Playbook page
#  "Daily Reminder" (Playbook → Daily Reminder) and waits for you to click Confirm.
#  Nothing — WeBull, TradeHub, TaskHub, ChatGPT, searches — opens until you do.
#  The point is to force a review of your rules and mindset before the session.
#
#  HOW IT WORKS: TradeHub pushes that page to the trade-dashboard worker as Markdown
#  (POST /daily-reminder) whenever you edit it; the launcher GETs it here and renders
#  it in a scrollable dialog. Closing the dialog WITHOUT confirming cancels the whole
#  launch and leaves the day unmarked, so the next wake/unlock asks again.
#
#  If the reminder can't be fetched (worker down, or you've never written the page),
#  the dialog still appears with a notice — the gate is never silently skipped.
# ==============================================================================

DAILY_REMINDER_ENABLED = True   # master switch for the pre-launch confirmation gate
DAILY_REMINDER_FETCH_ATTEMPTS = 3    # GET retries before showing the fallback notice

# ==============================================================================
#  WEBULL POST-LAUNCH ACTIONS
#  After WeBull opens it lands on the Trading tab. These actions switch it to the
#  Trackers tab and the Individual Margin account.
#
#  The account switch is NOT a fixed coordinate click. WeBull reorders its account
#  dropdown — the currently-active account floats to the top — so "Margin" is the
#  first row some mornings and the second row others. A hardcoded y was a coin flip.
#
#  Instead we drive it through Windows UI Automation, which WeBull exposes:
#    * the top-right account label ("Individual Cash(CVX2HTH9)") is readable, so we
#      always know which account is live;
#    * the dropdown's account rows are CheckBoxes with AutomationId 'tradeAccountNew'
#      sitting above the "More Account(s) Available" heading, so we get their real
#      on-screen rectangles no matter how they're ordered — and can never stray onto
#      Futures/Events or the Logout button below them.
#  Their text isn't exposed, so we click a candidate row and re-read the label to
#  confirm. That makes the switch self-correcting: it ends only when WeBull actually
#  reports the Margin account, and it says so in the log either way.
#
#  The Trackers tab is still a coordinate click (offset from the window's TOP-LEFT,
#  tuned for the left-panel 1707px placement). Re-measure it with --webull-coords if
#  WeBull ever changes its tab row — or set WEBULL_AUTO_ACTIONS = False to disable.
# ==============================================================================

WEBULL_AUTO_ACTIONS = True
WEBULL_WINDOW_WAIT = 60    # seconds the launch waits for WeBull's window before opening the browser tabs
WEBULL_LATE_WAIT   = 180   # then the last step (tab/account switch) keeps looking this much longer
WEBULL_ACTION_DELAY = 2    # seconds before clicking. WeBull opened first and has been up
                           # ~25s by the time this runs, so it's already loaded — small buffer only.
                           # Not the thing that decides whether the clicks land: the run waits for
                           # the FOREGROUND to settle after the browser opens its tabs, and retries
                           # the focus for 12s, because that race is what skipped this step on
                           # 2026-09-14 ("could not focus the window").

# (x, y) offsets from the WeBull window's top-left (measured via --webull-coords):
WEBULL_TRACKERS_TAB   = (626, 60)    # the "Trackers" tab in the tab row
WEBULL_ACCOUNT_BUTTON = (1470, 18)   # top-right account dropdown ("Individual Cash(…)")

WEBULL_TARGET_ACCOUNT = "margin"     # case-insensitive substring of the account to select,
                                     # matched against WeBull's own label ("Individual Margin(…)")
WEBULL_ACCOUNT_TRIES  = 6            # max candidate rows to try before giving up
WEBULL_MARGIN_ITEM    = (1452, 214)  # LAST-RESORT fallback only: used if UI Automation is
                                     # unavailable, in which case we click this blind. Row 1 of
                                     # the account list is y=180, row 2 y=214, row 3 y=248.

# ==============================================================================
#  TRIGGER WINDOW  (this PC's local time, standard or daylight)
# ==============================================================================

TRIGGER_HOUR = 6    # Earliest launch time. Open before this → it waits until 6:00 AM.
LATEST_HOUR  = 12   # If your FIRST open of the day is at/after this hour (noon),
                    # it won't auto-launch — assumes you're not starting a trading day.

# WiFi/network gate. Opening the laptop lid fires the unlock trigger INSTANTLY, but
# WiFi takes a few seconds to reconnect after sleep — and everything here (WeBull,
# TradeHub, ChatGPT, the worker) needs the internet. So before launching we wait for a
# REAL connection. If it never comes within CONNECTIVITY_WAIT seconds we bail WITHOUT
# marking the day done, so the next wake/unlock simply retries. (Normal WiFi reconnect
# is well under 30s; the generous cap only matters if the network is truly slow/down.)
CONNECTIVITY_WAIT = 300   # max seconds to wait for internet after the laptop wakes

# ==============================================================================
#  EXECUTABLE PATHS  (auto-detected — override here if detection fails)
# ==============================================================================

WEBULL_EXE_OVERRIDE = r""   # e.g. r"C:\Program Files (x86)\Webull Desktop\Webull Desktop.exe"
BRAVE_EXE_OVERRIDE  = r""   # e.g. r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"

# TaskHub is installed as a Brave app shortcut — this is its app-id (do not change)
TASKHUB_APP_ID        = "eejkbnfcmekdcdpjpiocgkmnjabcieoj"
TASKHUB_PROFILE_DIR   = "Default"

# ==============================================================================
#  END OF CONFIGURATION
# ==============================================================================

import argparse
import base64
import ctypes
import ctypes.wintypes as wt
import json
import math
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve()
STATE_FILE  = SCRIPT_PATH.parent / ".last_run"
ANALYSIS_STATE_FILE = SCRIPT_PATH.parent / ".last_analysis"
# The last Daily Reminder fetched, so a worker outage still shows Tony's own text
# (2026-11-19: account 2 ran out of free requests, the worker answered 429 and
# only the generic fallback showed). Git-ignored: the reminder is personal.
REMINDER_CACHE_FILE = SCRIPT_PATH.parent / ".daily_reminder.json"
LOG_FILE   = SCRIPT_PATH.parent / "launch.log"
TASK_NAME   = "TradingAutoLaunch"
TASK_FOLDER = "\\Custom\\"
# Old task names removed on --setup / --uninstall so a rename never leaves a dead
# task behind. "MorningLauncher" and "TradingAutoLauncher" are both prior names.
LEGACY_TASK_NAMES = ["MorningLauncher", "TradingAutoLauncher"]
# Custom URL protocol the TradeHub "Deploy" button uses to launch this script
# on-demand (registered under HKCU by --setup). e.g. tradingautolaunch://deploy
PROTOCOL = "tradingautolaunch"
# Prior protocol name, unregistered on --setup / --uninstall for a clean rename.
LEGACY_PROTOCOLS = ["tradingautolauncher"]

# ──────────────────────────────────────────────────────────────────────────────
# Time / timezone
# ──────────────────────────────────────────────────────────────────────────────
# Everything runs on THIS PC'S local clock (it was Mountain until 2026-11-02):
# 6 AM is 6 AM wherever the PC is, as TradeHub's tabs build. Windows applies
# daylight saving to the local clock itself, so 6 AM stays 6 AM all year.

def seconds_until_trigger() -> float:
    # Through .timestamp(), which reads a naive datetime as local time with
    # daylight saving applied: subtracting the two datetimes directly would be an
    # hour off on the morning the clocks change.
    now    = datetime.now()
    target = now.replace(hour=TRIGGER_HOUR, minute=0, second=0, microsecond=0)
    return max(target.timestamp() - now.timestamp(), 0.0)


# ──────────────────────────────────────────────────────────────────────────────
# Network connectivity  (don't launch until WiFi is actually up)
# ──────────────────────────────────────────────────────────────────────────────

def has_internet(timeout: float = 3.0) -> bool:
    """True only if the machine can REALLY reach the internet — not just 'an adapter
    is up'. We open a TCP connection to a well-known host on 443, which exercises DNS
    resolution + routing + a real handshake, so it can't be fooled by a half-up WiFi
    link that has an IP but no working uplink yet. Tries two hosts so one being down
    doesn't produce a false negative."""
    for host in ("www.google.com", "1.1.1.1"):
        try:
            with socket.create_connection((host, 443), timeout=timeout):
                return True
        except OSError:
            continue
    return False


def wait_for_connectivity(timeout: int = CONNECTIVITY_WAIT, interval: float = 3.0) -> bool:
    """Block until the laptop has a real internet connection, up to `timeout` seconds.
    Returns True as soon as it's online (usually within a few seconds of opening the
    lid), or False if it never connected in time."""
    if has_internet():
        return True
    log("No internet yet (WiFi still reconnecting?) — waiting for a connection...")
    deadline = time.time() + timeout
    while time.time() < deadline:
        time.sleep(interval)
        if has_internet():
            waited = timeout - (deadline - time.time())
            log(f"Internet connected after ~{waited:.0f}s — proceeding.")
            return True
    return False


# ──────────────────────────────────────────────────────────────────────────────
# US stock market (NYSE) calendar
# ──────────────────────────────────────────────────────────────────────────────

def _easter(year: int) -> date:
    """Gregorian Easter Sunday (anonymous algorithm)."""
    a = year % 19
    b = year // 100
    c = year % 100
    d = b // 4
    e = b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i = c // 4
    k = c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day   = ((h + l - 7 * m + 114) % 31) + 1
    return date(year, month, day)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    """n-th `weekday` (Mon=0) of a month, e.g. 3rd Monday of January."""
    first = date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return date(year, month, 1) + timedelta(days=offset + (n - 1) * 7)


def _last_weekday(year: int, month: int, weekday: int) -> date:
    """Last `weekday` (Mon=0) of a month, e.g. last Monday of May."""
    if month == 12:
        last = date(year, 12, 31)
    else:
        last = date(year, month + 1, 1) - timedelta(days=1)
    offset = (last.weekday() - weekday) % 7
    return last - timedelta(days=offset)


def _observed(d: date) -> date:
    """NYSE weekend-observation: Sat holiday → Fri before, Sun holiday → Mon after."""
    if d.weekday() == 5:      # Saturday
        return d - timedelta(days=1)
    if d.weekday() == 6:      # Sunday
        return d + timedelta(days=1)
    return d


def _observed_new_year(year: int) -> date:
    """New Year's Day is the ONE exception to the Sat→Fri rule: when Jan 1 falls on
    a Saturday the NYSE does NOT close the preceding Friday (Dec 31 stays a trading
    day). Sunday still rolls forward to Monday."""
    d = date(year, 1, 1)
    if d.weekday() == 6:      # Sunday → observed Monday
        return d + timedelta(days=1)
    return d                  # weekday as-is; Saturday → not observed (falls on weekend)


def _nyse_holidays(year: int) -> set:
    return {
        _observed_new_year(year),           # New Year's Day
        _nth_weekday(year, 1, 0, 3),        # MLK Jr. Day        (3rd Mon Jan)
        _nth_weekday(year, 2, 0, 3),        # Washington's Bday  (3rd Mon Feb)
        _easter(year) - timedelta(days=2),  # Good Friday
        _last_weekday(year, 5, 0),          # Memorial Day       (last Mon May)
        _observed(date(year, 6, 19)),       # Juneteenth
        _observed(date(year, 7, 4)),        # Independence Day
        _nth_weekday(year, 9, 0, 1),        # Labor Day          (1st Mon Sep)
        _nth_weekday(year, 11, 3, 4),       # Thanksgiving       (4th Thu Nov)
        _observed(date(year, 12, 25)),      # Christmas Day
    }


def is_market_day(d: date) -> bool:
    """True on a regular US-stock-market trading day (Mon–Fri, not an NYSE holiday)."""
    if d.weekday() >= 5:                    # Saturday / Sunday
        return False
    if d in _nyse_holidays(d.year):
        return False
    return True


# ──────────────────────────────────────────────────────────────────────────────
# State / logging
# ──────────────────────────────────────────────────────────────────────────────

def already_ran_today() -> bool:
    return STATE_FILE.exists() and STATE_FILE.read_text().strip() == str(date.today())


def mark_ran():
    STATE_FILE.write_text(str(date.today()))


def analysis_ran_today() -> bool:
    return ANALYSIS_STATE_FILE.exists() and ANALYSIS_STATE_FILE.read_text().strip() == str(date.today())


def mark_analysis():
    ANALYSIS_STATE_FILE.write_text(str(date.today()))


_ECHO = False   # when True, log() also prints to the console (set by --test-chatgpt)


# Both logs here only ever grow: launch.log is ours, debug.log is the browser's
# error output (certificate noise) landing in this folder. Lines older than
# LOG_KEEP_DAYS are dropped on each run. cleanup-rules.json items
# trading-launch-log and trading-debug-log.
LOG_KEEP_DAYS = 30
_LOG_DATE = (
    (re.compile(r"^\[(\d{4})-(\d{2})-(\d{2}) "), True),   # launch.log: [2026-09-29 13:59:45]
    (re.compile(r"^\[(\d{2})(\d{2})/\d{6}"), False),      # debug.log:  [0929/093114.446:ERROR...
)


def _line_date(line: str, today: date):
    for rx, has_year in _LOG_DATE:
        m = rx.match(line)
        if not m:
            continue
        try:
            if has_year:
                return date(int(m[1]), int(m[2]), int(m[3]))
            d = date(today.year, int(m[1]), int(m[2]))
            return d if d <= today else date(today.year - 1, d.month, d.day)
        except ValueError:
            return None
    return None


def trim_logs(today=None) -> None:
    """Drop log lines older than LOG_KEEP_DAYS. Never raises: a log is not worth
    a failed launch, and a file the browser holds open is simply tried again
    on the next run."""
    today = today or date.today()
    cutoff = today - timedelta(days=LOG_KEEP_DAYS)
    for p in (LOG_FILE, SCRIPT_PATH.parent / "debug.log"):
        try:
            if not p.exists():
                continue
            lines = p.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)
            keep, out = True, []
            for ln in lines:
                d = _line_date(ln, today)
                if d is not None:
                    keep = d >= cutoff
                if keep:                 # an undated line goes with the line above it
                    out.append(ln)
            if len(out) == len(lines):
                continue
            tmp = p.with_suffix(p.suffix + ".tmp")
            tmp.write_text("".join(out), encoding="utf-8")
            tmp.replace(p)
        except Exception:
            try:
                p.with_suffix(p.suffix + ".tmp").unlink(missing_ok=True)
            except Exception:
                pass


def log(msg: str):
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}\n"
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line)
    if _ECHO:
        try:
            sys.stdout.write(line)
            sys.stdout.flush()
        except Exception:
            pass


# ──────────────────────────────────────────────────────────────────────────────
# Win32 window helpers  (ctypes only — no extra packages)
# ──────────────────────────────────────────────────────────────────────────────

_u32           = ctypes.windll.user32
_k32           = ctypes.windll.kernel32
_dwm           = ctypes.windll.dwmapi
_WNDENUMPROC   = ctypes.WINFUNCTYPE(ctypes.c_bool, wt.HWND, wt.LPARAM)
_SW_RESTORE    = 9
_SWP_NOZORDER  = 0x0004
_SWP_NOACTIVATE = 0x0010
_SPI_GETWORKAREA = 0x0030
_DWMWA_EXTENDED_FRAME_BOUNDS = 9
_VK_MENU         = 0x12   # ALT
# Used by _focus_window_patient to release the Windows foreground lock.
_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP   = 0x0004
_CF_UNICODETEXT  = 13
_GMEM_MOVEABLE   = 0x0002

# 64-bit-safe signatures — the default int return type truncates HANDLE/pointer
# values, which corrupts the clipboard handles and crashes. Set once at import.
_k32.GlobalAlloc.restype  = ctypes.c_void_p
_k32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
_k32.GlobalLock.restype   = ctypes.c_void_p
_k32.GlobalLock.argtypes  = [ctypes.c_void_p]
_k32.GlobalUnlock.argtypes = [ctypes.c_void_p]
_k32.GlobalFree.argtypes  = [ctypes.c_void_p]
_u32.OpenClipboard.argtypes     = [ctypes.c_void_p]
_u32.SetClipboardData.restype   = ctypes.c_void_p
_u32.SetClipboardData.argtypes  = [ctypes.c_uint, ctypes.c_void_p]

# Process-name lookup (to make sure we only ever drive BRAVE windows — never VS Code,
# a terminal, etc. — before sending any tab-switch / paste keystrokes).
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_k32.OpenProcess.restype  = ctypes.c_void_p
_k32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
_k32.QueryFullProcessImageNameW.argtypes = [ctypes.c_void_p, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD)]
_k32.QueryFullProcessImageNameW.restype  = wt.BOOL
_k32.CloseHandle.argtypes = [ctypes.c_void_p]


def _hwnd_process_name(hwnd) -> str:
    """Lower-case executable name that owns hwnd (e.g. 'brave.exe'), or '' on failure."""
    pid = _hwnd_pid(hwnd)
    if not pid:
        return ""
    h = _k32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(4096)
        size = wt.DWORD(4096)
        if _k32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return Path(buf.value).name.lower()
        return ""
    finally:
        _k32.CloseHandle(h)


def _is_brave_hwnd(hwnd) -> bool:
    """True only if hwnd belongs to the Brave browser process."""
    return bool(hwnd) and _hwnd_process_name(hwnd) == "brave.exe"


def _work_area_height() -> int:
    """Usable height of the primary monitor with the taskbar excluded, so windows
    don't hide behind it. Falls back to the full screen height if the query fails."""
    r = wt.RECT()
    if _u32.SystemParametersInfoW(_SPI_GETWORKAREA, 0, ctypes.byref(r), 0):
        h = r.bottom - r.top
        if 0 < h <= SCREEN_H:
            return h
    return SCREEN_H


def _apply_work_area():
    """Reduce each window's height to the taskbar-free work area, in place."""
    h = _work_area_height()
    for pos in (WEBULL_POS, TRADEHUB_POS, TASKHUB_POS, CHATGPT_POS):
        pos[3] = h
    log(f"Usable height (taskbar excluded) = {h}px")


def _get_window_rect(hwnd):
    r = wt.RECT()
    if _u32.GetWindowRect(hwnd, ctypes.byref(r)):
        return r
    return None


def _get_frame_bounds(hwnd):
    """The window's true VISIBLE rectangle (DWM extended frame), which excludes the
    invisible resize border. Returns None if unavailable (older / custom-chrome windows)."""
    r = wt.RECT()
    res = _dwm.DwmGetWindowAttribute(
        wt.HWND(hwnd), _DWMWA_EXTENDED_FRAME_BOUNDS,
        ctypes.byref(r), ctypes.sizeof(r))
    return r if res == 0 else None


def _all_visible_hwnds() -> list:
    out = []
    @_WNDENUMPROC
    def cb(hwnd, _):
        if _u32.IsWindowVisible(hwnd) and _u32.GetWindowTextLengthW(hwnd) > 0:
            out.append(hwnd)
        return True
    _u32.EnumWindows(cb, 0)
    return out


def _hwnd_pid(hwnd) -> int:
    pid = wt.DWORD()
    _u32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return pid.value


def _hwnd_title(hwnd) -> str:
    n = _u32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    _u32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def _place(hwnd, x: int, y: int, w: int, h: int):
    """Position a window so its VISIBLE frame lands exactly on (x, y, w, h).

    Windows draws an invisible ~7px resize border around most Chromium/Electron
    windows (WeBull, Brave). SetWindowPos targets that invisible OUTER frame, so
    tiling windows edge-to-edge leaves visible gaps. We place once, measure the
    border via the DWM extended frame bounds, then re-place with compensation so the
    visible edges sit flush against each other and the screen edges."""
    _u32.ShowWindow(hwnd, _SW_RESTORE)
    time.sleep(0.25)
    _u32.SetWindowPos(hwnd, 0, x, y, w, h, _SWP_NOZORDER | _SWP_NOACTIVATE)
    time.sleep(0.15)

    wr = _get_window_rect(hwnd)
    fb = _get_frame_bounds(hwnd)
    if wr and fb:
        ml = fb.left   - wr.left      # invisible border widths (usually 0,0,7,7,7)
        mt = fb.top    - wr.top
        mr = wr.right  - fb.right
        mb = wr.bottom - fb.bottom
        if any(v > 0 for v in (ml, mt, mr, mb)):
            _u32.SetWindowPos(hwnd, 0,
                              x - ml, y - mt,
                              w + ml + mr, h + mt + mb,
                              _SWP_NOZORDER | _SWP_NOACTIVATE)


def _wait_for_title_window(substr: str, timeout: int = 40) -> int | None:
    """Return first visible HWND whose title contains substr (case-insensitive)."""
    sub = substr.lower()
    deadline = time.time() + timeout
    while time.time() < deadline:
        for hwnd in _all_visible_hwnds():
            if sub in _hwnd_title(hwnd).lower():
                return hwnd
        time.sleep(1)
    return None


def _wait_for_webull_main(pid: int, timeout: int = 180, min_w: int = 600, min_h: int = 400) -> int | None:
    """Return WeBull's main window: the largest visible window owned by `pid` or titled
    'webull' that is at least min_w x min_h (never the small helper strip). None on timeout."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        best, best_area = None, 0
        for hwnd in _all_visible_hwnds():
            if _hwnd_pid(hwnd) != pid and "webull" not in _hwnd_title(hwnd).lower():
                continue
            r = _get_window_rect(hwnd)
            if not r:
                continue
            w, h = r.right - r.left, r.bottom - r.top
            if w >= min_w and h >= min_h and w * h > best_area:
                best, best_area = hwnd, w * h
        if best:
            return best
        time.sleep(1)
    return None


def _find_largest_title_window(substr: str) -> int | None:
    """Return the LARGEST visible window whose title contains substr — i.e. the main
    app window, not a helper/secondary window that shares the title."""
    sub = substr.lower()
    best, best_area = None, 0
    for hwnd in _all_visible_hwnds():
        if sub in _hwnd_title(hwnd).lower():
            r = _get_window_rect(hwnd)
            if r:
                area = (r.right - r.left) * (r.bottom - r.top)
                if area > best_area:
                    best, best_area = hwnd, area
    return best


def _find_brave_window_by_title(substr: str, timeout: int = 2) -> int | None:
    """Return a visible BRAVE window whose title contains substr — used to find the
    TradeHub browser window without matching a VS Code / editor window that merely has
    'tradehub' in its title."""
    sub = substr.lower()
    deadline = time.time() + timeout
    while time.time() < deadline:
        for hwnd in _all_visible_hwnds():
            if sub in _hwnd_title(hwnd).lower() and _is_brave_hwnd(hwnd):
                return hwnd
        time.sleep(0.3)
    return None


def _wait_for_new_window(known: set, timeout: int = 25) -> int | None:
    """Return first HWND that appears after `known` was snapshotted."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        current = set(_all_visible_hwnds())
        new = current - known
        if new:
            return next(iter(new))
        time.sleep(0.8)
    return None


def _all_brave_hwnds() -> set:
    """Every visible Brave browser window right now."""
    return {h for h in _all_visible_hwnds() if _is_brave_hwnd(h)}


def _wait_for_any_brave_window(timeout: int = 40) -> bool:
    """Block until at least one Brave window exists (used on a cold start)."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if _all_brave_hwnds():
            return True
        time.sleep(0.5)
    return False


def _settle_brave_restore(quiet: float = 2.5, timeout: int = 20):
    """After a cold start, Brave may open several restored-session windows one after
    another. Wait until that stops — i.e. the Brave window count holds steady for
    `quiet` seconds (or `timeout` elapses) — so those restored windows are all
    accounted for BEFORE we ask for our own dedicated window."""
    deadline = time.time() + timeout
    last_count, stable_since = -1, time.time()
    while time.time() < deadline:
        c = len(_all_brave_hwnds())
        if c != last_count:
            last_count, stable_since = c, time.time()
        elif time.time() - stable_since >= quiet:
            return
        time.sleep(0.5)


def _wait_for_new_brave_window(known: set, timeout: int = 20) -> int | None:
    """Return the BRAVE window that appeared after `known` was snapshotted.

    Stricter than _wait_for_new_window on purpose: the morning workspace must land
    in a real Brave browser window, so a random popup/tooltip from another app can
    never be mistaken for it. When Brave spawns more than one window we take the
    largest — the browser frame, not a transient child."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        new = _all_brave_hwnds() - known
        if new:
            def area(h):
                r = _get_window_rect(h)
                return (r.right - r.left) * (r.bottom - r.top) if r else 0
            return max(new, key=area)
        time.sleep(0.5)
    return None


# ──────────────────────────────────────────────────────────────────────────────
# Executable detection
# ──────────────────────────────────────────────────────────────────────────────

def _find_webull() -> str | None:
    if WEBULL_EXE_OVERRIDE and Path(WEBULL_EXE_OVERRIDE).exists():
        return WEBULL_EXE_OVERRIDE
    candidates = [
        r"C:\Program Files (x86)\Webull Desktop\Webull Desktop.exe",
        r"C:\Program Files\Webull Desktop\Webull Desktop.exe",
        Path.home() / "AppData" / "Local" / "Webull" / "Webull.exe",
        Path.home() / "AppData" / "Local" / "Programs" / "Webull Desktop" / "Webull Desktop.exe",
    ]
    for p in candidates:
        if Path(p).exists():
            return str(p)
    return None


def _find_brave() -> str | None:
    """Find Brave browser — supports the same --window-position/--window-size flags as Chrome."""
    if BRAVE_EXE_OVERRIDE and Path(BRAVE_EXE_OVERRIDE).exists():
        return BRAVE_EXE_OVERRIDE
    candidates = [
        r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
        r"C:\Program Files (x86)\BraveSoftware\Brave-Browser\Application\brave.exe",
        Path.home() / "AppData" / "Local" / "BraveSoftware" / "Brave-Browser" / "Application" / "brave.exe",
    ]
    for p in candidates:
        if Path(p).exists():
            return str(p)
    return None


def _find_chrome_proxy() -> str | None:
    """Find chrome_proxy.exe inside Brave's install dir — used to launch installed PWA apps."""
    brave = _find_brave()
    if brave:
        proxy = Path(brave).parent / "chrome_proxy.exe"
        if proxy.exists():
            return str(proxy)
    return None


# ──────────────────────────────────────────────────────────────────────────────
# Opening each app
# ──────────────────────────────────────────────────────────────────────────────

def open_webull():
    """Launch + position WeBull, returning its window HWND (or None) so post-launch
    UI actions (tab + account switch) can drive it."""
    exe = _find_webull()
    if not exe:
        log("ERROR: WeBull not found. Set WEBULL_EXE_OVERRIDE at the top of this file.")
        return None

    x, y, w, h = WEBULL_POS
    log("Launching WeBull...")
    proc = subprocess.Popen([exe])

    # WeBull (Electron) may hand off to a child process, so the main window is matched by
    # PID OR title, and only a real app-sized one counts (it also shows a ~180x27 helper).
    # Its start-up time keeps growing (13-24 s in November, 31 s on 1 Dec, over 50 s on
    # 2 Dec, when the old 30+20 s cap gave up and the margin/Trackers switch was skipped),
    # so it gets a generous WEBULL_WINDOW_WAIT.
    started = time.time()
    hwnd = _wait_for_webull_main(proc.pid, timeout=WEBULL_WINDOW_WAIT)

    if hwnd is None:
        log(f"WARNING: WeBull window not found after {WEBULL_WINDOW_WAIT}s; it may not be positioned correctly.")
        return None
    log(f"WeBull window up after {time.time() - started:.0f}s.")

    time.sleep(2)   # let WeBull finish painting before we resize it
    _place(hwnd, x, y, w, h)
    log(f"WeBull → ({x},{y}) {w}×{h}")
    return hwnd


def _click_at(x: int, y: int, hover: float = 0.12):
    """Left-click at absolute screen coords (x, y).

    `hover` is the pause between the cursor ARRIVING (which is what paints the app's
    hover highlight) and the button going down. It exists so the target app has
    processed the move before the press — clicking in the same frame as the move can
    land on whatever was under the cursor a moment earlier. Menu rows that appear
    mid-flight need the default; a static, always-present control like the Trackers
    tab does not, so those callers pass a shorter value."""
    _u32.SetCursorPos(int(x), int(y))
    time.sleep(hover)
    _u32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    time.sleep(0.03)
    _u32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)


# --- WeBull account switching via UI Automation -------------------------------
# PowerShell is the shortest path to UIAutomationClient (it ships with Windows; the
# Python COM bindings would be a third-party install). Each call takes ~0.4s.

_PS_UIA_PREAMBLE = r"""
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$AE    = [System.Windows.Automation.AutomationElement]
$ANY   = [System.Windows.Automation.Condition]::TrueCondition
$DESC  = [System.Windows.Automation.TreeScope]::Descendants
$tops  = $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $ANY)
"""

# The top-right account label in WeBull's main window, e.g. "Individual Cash(CVX2HTH9)".
_PS_WB_ACCOUNT = _PS_UIA_PREAMBLE + r"""
$btn = New-Object System.Windows.Automation.PropertyCondition(
    $AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
foreach ($w in $tops) {
    if ($w.Current.ClassName -ne 'WBWindow') { continue }
    foreach ($b in $w.FindAll($DESC, $btn)) {
        $n = $b.Current.Name
        if ($n -match '\([A-Z0-9]{6,}\)\s*$') { $n; exit 0 }
    }
}
"""

# The account rows of the OPEN dropdown, as "x<TAB>y<TAB>on|off" screen coordinates.
# Only 'tradeAccountNew' checkboxes above the "More Account(s) Available" heading count —
# that bound is what keeps us off Futures/Events and the Logout item further down.
_PS_WB_ROWS = _PS_UIA_PREAMBLE + r"""
foreach ($w in $tops) {
    if ($w.Current.ClassName -ne 'WBCustomBaseDialog') { continue }
    $kids  = $w.FindAll($DESC, $ANY)
    $limit = [double]::MaxValue
    foreach ($k in $kids) {
        if ($k.Current.ControlType.ProgrammaticName -eq 'ControlType.Text' -and
            $k.Current.Name -match 'More Account') { $limit = $k.Current.BoundingRectangle.Y }
    }
    $found = $false
    foreach ($k in $kids) {
        if ($k.Current.ControlType.ProgrammaticName -ne 'ControlType.CheckBox') { continue }
        if ($k.Current.AutomationId -ne 'tradeAccountNew') { continue }
        $rc = $k.Current.BoundingRectangle
        if ($rc.Y -ge $limit) { continue }
        $on = 'off'
        try {
            $tp = $k.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
            if ($tp.Current.ToggleState -eq 'On') { $on = 'on' }
        } catch { }
        "{0}`t{1}`t{2}" -f [int]($rc.X + $rc.Width / 2), [int]($rc.Y + $rc.Height / 2), $on
        $found = $true
    }
    if ($found) { exit 0 }
}
"""


def _ps_out(script: str, timeout: int = 20, input_text: str | None = None) -> str:
    """Run a PowerShell snippet, return stdout. '' on any failure — every caller treats
    an empty result as "UI Automation unavailable" and falls back."""
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                           capture_output=True, text=True, input=input_text, timeout=timeout,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return (r.stdout or "").strip()
    except Exception as e:
        log(f"UI Automation call failed ({type(e).__name__}).")
        return ""


_PS_BRAVE_ADDRESS = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
$DESC = [System.Windows.Automation.TreeScope]::Descendants
$tabType = New-Object System.Windows.Automation.PropertyCondition(
    $AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)
$addressName = New-Object System.Windows.Automation.PropertyCondition(
    $AE::NameProperty, 'Address and search bar')
function Get-Address($window) {
    $edit = $window.FindFirst($DESC, $addressName)
    if ($edit -and $edit.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit) {
        $edit
    }
}
function Get-Page($value) {
    if (-not $value) { return }
    if ($value -notmatch '^[a-z]+://') { $value = 'https://' + $value }
    $parsed = [Uri]$value
    if ($parsed.Scheme -eq 'https') { $parsed }
}
function Initialize-Keyboard {
    if (-not ('MorningLaunch.BrowserWindow' -as [type])) {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -Name BrowserWindow -Namespace MorningLaunch -MemberDefinition '
            [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();'
    }
}
$page = [Uri][Console]::ReadLine()
"""

_PS_BRAVE_FIND_TAB = _PS_BRAVE_ADDRESS + r"""
$tabTitle = [Console]::ReadLine()
$allowKeys = [Console]::ReadLine() -eq 'activate'
$uncertain = $false
foreach ($hwnd in ([Console]::ReadLine() -split ' ')) {
    try {
        $window = $AE::FromHandle([IntPtr][long]$hwnd)
        foreach ($tab in $window.FindAll($DESC, $tabType)) {
            if ($tab.Current.Name -notmatch ('\b' + $tabTitle + '\b')) { continue }
            $selection = $null
            try {
                $selection = $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
                if (-not $selection.Current.IsSelected) { $selection.Select() }
            } catch { }
            if (-not $selection -or -not $selection.Current.IsSelected) {
                if (-not $allowKeys) { "activate $hwnd"; exit }
                Initialize-Keyboard
                $tab.SetFocus()
                if (-not $tab.Current.HasKeyboardFocus -or
                    [MorningLaunch.BrowserWindow]::GetForegroundWindow() -ne [IntPtr][long]$hwnd) {
                    $uncertain = $true
                    continue
                }
                [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
            }
            $address = Get-Address $window
            if (-not $address) { $uncertain = $true; continue }
            $pattern = $address.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            for ($i = 0; $i -lt 5; $i++) {
                $current = Get-Page $pattern.Current.Value
                if ($current -and $current.GetLeftPart([UriPartial]::Path) -ceq $page.GetLeftPart([UriPartial]::Path)) {
                    $hwnd
                    exit
                }
                Start-Sleep -Milliseconds 60
            }
            if (-not $selection -or -not $selection.Current.IsSelected) { $uncertain = $true }
        }
    } catch { $uncertain = $true }
}
if ($uncertain) { 'blocked' } else { 'missing' }
"""

_PS_BRAVE_SET_FRAGMENT = _PS_BRAVE_ADDRESS + r"""
$hwnd = [IntPtr][long][Console]::ReadLine()
$fragment = [Console]::ReadLine()
$window = $AE::FromHandle($hwnd)
$address = Get-Address $window
if (-not $address) { exit }
$value = $address.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
$current = Get-Page $value.Current.Value
if (-not $current -or $current.GetLeftPart([UriPartial]::Path) -cne $page.GetLeftPart([UriPartial]::Path)) { exit }
$destination = $current.GetLeftPart([UriPartial]::Query) + $fragment
if ($current.AbsoluteUri -ceq $destination) { 'sent'; exit }
Initialize-Keyboard
if ([MorningLaunch.BrowserWindow]::GetForegroundWindow() -ne $hwnd) { exit }
$address.SetFocus()
$value.SetValue($destination)
if (-not $address.Current.HasKeyboardFocus -or $value.Current.Value -cne $destination -or
    [MorningLaunch.BrowserWindow]::GetForegroundWindow() -ne $hwnd) { exit }
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
'sent'
"""


def _find_brave_tab(url: str, title: str) -> int | None:
    """Select an existing app tab, including inactive tabs in other windows."""
    windows = sorted(_all_brave_hwnds())
    if not windows:
        return None
    primary = _primary_brave_hwnd()
    if primary in windows:
        windows.remove(primary)
        windows.insert(0, primary)
    while windows:
        handles = " ".join(map(str, windows))
        result = _ps_out(_PS_BRAVE_FIND_TAB, input_text=f"{url}\n{title}\nselect\n{handles}\n")
        if result.startswith("activate "):
            candidate = result.removeprefix("activate ")
            if not candidate.isdigit() or int(candidate) not in windows or not _focus_window(int(candidate)):
                raise RuntimeError(f"Could not activate a Brave window to look for {title}")
            windows.remove(int(candidate))
            result = _ps_out(_PS_BRAVE_FIND_TAB, input_text=f"{url}\n{title}\nactivate\n{candidate}\n")
            if result == "missing":
                continue
            if result == candidate:
                return int(candidate)
        if result == "missing":
            return None
        if result.isdigit() and int(result) in windows:
            return int(result)
        raise RuntimeError(f"Brave could not verify the {title} tab")
    return None


def _reuse_brave_tab(url: str, title: str) -> int | None:
    """Focus the matching tab and deliver a fragment using its current page URL."""
    base, mark, fragment = url.partition("#")
    hwnd = _find_brave_tab(base, title)
    if hwnd is None:
        return None
    if not _focus_window(hwnd):
        raise RuntimeError(f"Could not focus the open {title} tab")
    if mark and _ps_out(_PS_BRAVE_SET_FRAGMENT, input_text=f"{base}\n{hwnd}\n#{fragment}\n") != "sent":
        raise RuntimeError(f"Could not deliver the request to the open {title} tab")
    return hwnd


def _wb_current_account() -> str:
    """WeBull's own label for the live account, e.g. 'Individual Cash(CVX2HTH9)'."""
    return next(iter(_ps_out(_PS_WB_ACCOUNT).splitlines()), "").strip()


def _wb_account_rows() -> list:
    """[(x, y, is_current), …] screen coords of the open dropdown's account rows."""
    rows = []
    for line in _ps_out(_PS_WB_ROWS).splitlines():
        parts = line.strip().split("\t")
        if len(parts) == 3:
            try:
                rows.append((int(parts[0]), int(parts[1]), parts[2] == "on"))
            except ValueError:
                pass
    rows.sort(key=lambda r: r[1])
    # Belt-and-braces: keep only the unbroken run of rows starting at the top. Real
    # account rows are stacked 34px apart; the Futures/Events promos below the heading
    # sit after a visible gap. This still holds if WeBull renames that heading.
    keep = rows[:1]
    for r in rows[1:]:
        if r[1] - keep[-1][1] > 40:
            break
        keep.append(r)
    return keep


def webull_select_account(ox: int, oy: int) -> bool:
    """Switch WeBull to WEBULL_TARGET_ACCOUNT, wherever that row happens to be today.

    Opens the account dropdown, asks UI Automation for the real account-row rectangles,
    clicks one, then re-reads the account label to confirm. Repeats with the next
    candidate until WeBull reports the target account. Returns True once confirmed."""
    want = WEBULL_TARGET_ACCOUNT.lower()

    label = _wb_current_account()
    if not label:
        return False                      # UI Automation unavailable → caller falls back
    if want in label.lower():
        log(f"WeBull: already on {label} — no account switch needed.")
        return True

    for attempt in range(WEBULL_ACCOUNT_TRIES):
        rows = _wb_account_rows()         # the dropdown may already be open
        if not rows:
            _click_at(ox + WEBULL_ACCOUNT_BUTTON[0], oy + WEBULL_ACCOUNT_BUTTON[1])
            time.sleep(0.6)               # let the dropdown render
            rows = _wb_account_rows()
        if not rows:
            log("WeBull: account dropdown did not open (no rows found).")
            return False
        # Never re-click the row that's already selected — it's the account we're
        # trying to move away from, and clicking it just closes the menu.
        candidates = [r for r in rows if not r[2]] or rows
        x, y, _ = candidates[attempt % len(candidates)]
        _click_at(x, y)
        time.sleep(1.0)                   # let the account switch settle

        label = _wb_current_account()
        if want in label.lower():
            log(f"WeBull: switched to {label}.")
            return True

    log(f"WeBull: could not reach a '{WEBULL_TARGET_ACCOUNT}' account after "
        f"{WEBULL_ACCOUNT_TRIES} tries — left on {label}.")
    return False


def _wait_webull_ready(timeout: float = 60.0) -> bool:
    """Block until WeBull has loaded far enough to show its account label.

    That label comes from the same UI Automation tree webull_select_account
    reads, so "the label is readable" is exactly "the switch can work". Returns
    False at the timeout rather than hanging the morning; the step then carries
    on and its own checks decide what is safe to do."""
    t0 = time.time()
    while time.time() - t0 < timeout:
        if _wb_current_account():
            log(f"WeBull: loaded after {time.time() - t0:.0f}s of waiting.")
            return True
        time.sleep(1.0)
    log(f"WeBull: account label still unreadable after {timeout:.0f}s — trying anyway.")
    return False


def webull_post_launch(hwnd, initial_delay=None):
    """After WeBull loads, switch it to the Trackers tab + the Individual Margin account
    via coordinate clicks (WeBull has no scripting API). Clicks are offset from the
    window's top-left, so they follow the window wherever it's placed."""
    if not WEBULL_AUTO_ACTIONS:
        return
    if not hwnd:
        # The launch wait gave up; WeBull may still be on its way. One more patient look
        # (the PID is unknown here, so title only) before skipping the switch.
        hwnd = _wait_for_webull_main(-1, timeout=WEBULL_LATE_WAIT)
        if not hwnd:
            log(f"WeBull: window never appeared (waited {WEBULL_WINDOW_WAIT + WEBULL_LATE_WAIT}s) — "
                "skipping tab/account switch.")
            return
        log("WeBull: window found late — placing it and doing the tab/account switch now.")
        time.sleep(2)
        _place(hwnd, *WEBULL_POS)

    wait = WEBULL_ACTION_DELAY if initial_delay is None else initial_delay
    time.sleep(wait)
    # Moving this step earlier took away the ~20s of loading it used to get for
    # free, so readiness is now MEASURED rather than assumed: WeBull is ready
    # when UI Automation can read its account label, which is the very thing
    # the account switch depends on.
    _wait_webull_ready()

    # This step runs LAST, straight after the browser tabs are opened, and Brave
    # is still raising its window while we get here. Wait that out before asking
    # for the foreground, or we ask during the one moment Windows will refuse.
    _foreground_settled()

    # Re-resolve the CURRENT WeBull window rather than trusting the handle captured at
    # launch — Electron apps can recreate their top-level window while loading, which
    # would silently invalidate an old hwnd even though WeBull is still open. BOTH are
    # tried: a re-resolve that lands on some other "webull" top-level window (a helper,
    # a torn-off panel) is unfocusable, and the handle from launch is then the good one.
    tried, focused = [], None
    for cand in (_find_largest_title_window("webull"), hwnd):
        if not cand or cand in tried:
            continue
        tried.append(cand)
        if _focus_window_patient(cand):
            focused = cand
            break
    if focused is None:
        log("WeBull: could not bring the window to the front after 12s — skipping "
            "tab/account switch. (Clicking blind would land in whatever IS in front.)")
        return
    hwnd = focused
    r = _get_frame_bounds(hwnd) or _get_window_rect(hwnd)
    if not r:
        log("WeBull: no window rectangle — skipping tab/account switch.")
        return
    ox, oy = r.left, r.top

    # 1) Switch account. Done first because switching account can reset the active tab.
    #    Locates the Margin row via UI Automation and verifies the result (see the
    #    WEBULL POST-LAUNCH ACTIONS notes above), because the dropdown's row order moves.
    if not webull_select_account(ox, oy):
        # UI Automation unavailable — fall back to the old blind coordinate click so the
        # morning is no worse off than before. This one is a guess at the row position.
        log("WeBull: UI Automation unavailable — falling back to the fixed "
            f"WEBULL_MARGIN_ITEM click at {WEBULL_MARGIN_ITEM}.")
        _click_at(ox + WEBULL_ACCOUNT_BUTTON[0], oy + WEBULL_ACCOUNT_BUTTON[1])
        time.sleep(0.6)   # let the dropdown render
        _click_at(ox + WEBULL_MARGIN_ITEM[0], oy + WEBULL_MARGIN_ITEM[1])
        time.sleep(0.5)   # let the account switch settle

    # 2) Switch to the Trackers tab (last, so it's the final visible state).
    #    WeBull is already the foreground window here (we just clicked in it), so the
    #    focus call returns instantly, and the tab is a static control that's been on
    #    screen the whole time — no need to dwell on it before pressing.
    if not _focus_window_patient(hwnd, timeout=4.0):
        log("WeBull: lost the foreground before the Trackers tab — not clicking blind.")
        return
    _click_at(ox + WEBULL_TRACKERS_TAB[0], oy + WEBULL_TRACKERS_TAB[1], hover=0.04)
    log("WeBull: Trackers tab selected.")


def _primary_brave_hwnd():
    """The Brave window to treat as "the one you already have open": whichever is in
    front if that's Brave, otherwise the largest — the main browser frame rather than
    a small popup or a torn-off tab. None if there is no such window.

    TaskHub is skipped: it runs as a Brave APP window, which has no tab strip, so a
    URL handed to it bounces into some other window anyway. It belongs to the same
    brave.exe process as real browser windows, so nothing but its title tells them
    apart."""
    braves = {h for h in _all_brave_hwnds() if "taskhub" not in _hwnd_title(h).lower()}
    if not braves:
        return None
    fg = _u32.GetForegroundWindow()
    if fg in braves:
        return fg
    def area(h):
        r = _get_window_rect(h)
        return (r.right - r.left) * (r.bottom - r.top) if r else 0
    return max(braves, key=area)


def _open_browser_window(browser: str, url: str, pos: list):
    """Open url in the Brave window you already have open and return its HWND.

    The workspace is built around the window that is already there: a bare
    `brave <url>` is handed to the running instance over IPC and lands as a TAB in
    the last-focused window, so we focus the chosen window first to make that
    choice deterministic, then confirm the tab arrived by finding the Brave window
    whose title now names the page. Everything else the launcher opens in the
    browser (the AI site + the searches) is added to the window returned here, so
    the whole session stays together. That window is then moved to its panel — the
    three-panel layout is the point of the launcher.

    COLD START: if Brave is fully closed we start it plainly first and let its
    session restore finish, then use a restored window like any other. Only when
    Brave ends up with no window at all does this open one itself (positioned), and
    then it VERIFIES a genuinely new window appeared and asks once more if it
    didn't — with an instance already running, --new-window can be answered over
    IPC by reusing a window instead."""
    x, y, w, h = pos

    if not _all_brave_hwnds():
        log("Brave is closed — starting it first and letting its session restore finish...")
        subprocess.Popen([browser])          # plain start → restores previous session if configured
        if _wait_for_any_brave_window(timeout=40):
            _settle_brave_restore()          # wait until restored windows stop appearing
        else:
            log("Brave didn't come up in time on cold start — continuing anyway.")

    before = _all_brave_hwnds()

    # ── Reuse: add the page as a tab to the window that's already open ──────────
    target = _primary_brave_hwnd()
    if target:
        _focus_window(target)                # so Brave's "last-focused window" is this one
        log("Brave is already open — adding the page as a tab to that window.")
        subprocess.Popen([browser, url])
        # Confirm where it landed by title rather than trusting the focus: if Brave
        # put the tab in a different window, that window is the workspace now.
        page = url.rstrip("/").rsplit("/", 1)[-1].split(".")[0] or ""
        hwnd = _find_brave_window_by_title(page, timeout=20) if page else None
        if not hwnd:
            # The title never matched (a redirect, a slow load). The tab still went
            # to the focused window, so use it — but only if it's still a real
            # Brave window.
            hwnd = target if target in _all_brave_hwnds() else None
            if hwnd:
                log(f"Couldn't confirm the tab by title for {url} — using the focused "
                    f"Brave window.")
        if hwnd:
            _place(hwnd, x, y, w, h)
            return hwnd
        log(f"WARNING: lost track of the Brave window for {url} — opening a dedicated "
            f"one instead.")

    # ── Nothing to reuse: open a window of our own, positioned ─────────────────
    for attempt in (1, 2):
        # Before asking again, check whether attempt 1's window simply arrived late
        # (a very slow cold start can outrun the wait below). Without this the retry
        # would spawn a SECOND window and orphan the first.
        late = _all_brave_hwnds() - before
        if late:
            hwnd = max(late, key=lambda h_: (lambda r: (r.right - r.left) * (r.bottom - r.top) if r else 0)(_get_window_rect(h_)))
            log("Brave's window showed up late — using it instead of opening another.")
        else:
            subprocess.Popen([
                browser,
                f"--window-position={x},{y}",
                f"--window-size={w},{h}",
                "--new-window",
                url,
            ])
            # A cold start (no Brave running) has to boot the whole browser, so give
            # the first attempt a long look before concluding it never came.
            hwnd = _wait_for_new_brave_window(before, timeout=25 if attempt == 1 else 12)
        if hwnd:
            time.sleep(1)
            _place(hwnd, x, y, w, h)
            return hwnd
        log(f"No NEW Brave window appeared for {url} (attempt {attempt}/2)"
            + (" — asking Brave again." if attempt == 1 else "."))

    log(f"WARNING: could not open a dedicated Brave window for {url}. Its tabs may "
        f"land in an existing window.")
    return None


def open_tradehub(debrief: bool = False):
    """Focus TradeHub or open it if absent. The morning run arms its Debrief."""
    url = TRADEHUB_URL + ("#tbdebrief" if debrief else "")
    try:
        hwnd = _reuse_brave_tab(url, "TradeHub")
    except RuntimeError as e:
        log(str(e))
        return None
    if hwnd:
        _place(hwnd, *TRADEHUB_POS)
        log("Reusing the open TradeHub tab.")
        return hwnd

    brave = _find_brave()
    if not brave:
        log("ERROR: Brave not found. Set BRAVE_EXE_OVERRIDE at the top of this file.")
        return None

    log("Opening TradeHub..." + (" (Analysis → Debrief once the morning is in)" if debrief else ""))
    return _open_browser_window(brave, url, TRADEHUB_POS)


def open_taskhub_app():
    """Launch TaskHub as its installed Brave app shortcut, then position it."""
    x, y, w, h = TASKHUB_POS

    # If TaskHub is already open (e.g. left over from a prior --test run), just
    # reposition it — relaunching would be an IPC round-trip to the already-running
    # Brave process that can occasionally stall for tens of seconds, blocking every
    # step after it (ChatGPT, the WeBull tab/account switch) for no reason.
    existing = _find_brave_window_by_title("taskhub", timeout=1)
    if existing:
        _place(existing, x, y, w, h)
        log(f"TaskHub: already open — repositioned → ({x},{y}) {w}×{h}")
        return

    proxy = _find_chrome_proxy()
    if not proxy:
        log("ERROR: chrome_proxy.exe not found inside Brave's directory.")
        return

    snapshot = set(_all_visible_hwnds())

    log("Opening TaskHub as Brave app...")
    subprocess.Popen([
        proxy,
        f"--profile-directory={TASKHUB_PROFILE_DIR}",
        f"--app-id={TASKHUB_APP_ID}",
    ])

    hwnd = _wait_for_new_window(snapshot, timeout=15)
    if hwnd is None:
        # Fallback: search by window title
        hwnd = _wait_for_title_window("taskhub", timeout=8)
    if hwnd is None:
        # Last resort: it may have opened without registering as "new" against the
        # snapshot (a window-enumeration race) — one more direct sweep before giving up.
        hwnd = _find_largest_title_window("taskhub")

    if hwnd:
        time.sleep(1)
        _place(hwnd, x, y, w, h)
        log(f"TaskHub → ({x},{y}) {w}×{h}")
    else:
        log("WARNING: TaskHub window not detected in time; it may not be positioned correctly.")


# ──────────────────────────────────────────────────────────────────────────────
# ChatGPT analysis automation
# ──────────────────────────────────────────────────────────────────────────────

def _fetch_analysis_config(attempts: int = 5, delay: float = 3.0):
    """GET the Analysis-tab selection (prompt + searches) that TradeHub pushed to the
    worker. Retries a few times so a freshly-opened TradeHub has time to push on the
    very first run. Returns the parsed dict, or None if never available."""
    url = TD_WORKER_URL.rstrip("/") + "/analysis-config"
    for i in range(max(1, attempts)):
        try:
            # A real User-Agent is required — Cloudflare's edge 403s the default
            # "Python-urllib" agent before the request ever reaches the worker.
            req = urllib.request.Request(url, headers={
                "Cache-Control": "no-cache",
                "User-Agent": "TradingAutoLaunch/1.0 (+https://anthonyn99.github.io/A1)",
            })
            with urllib.request.urlopen(req, timeout=15) as r:
                data = json.loads(r.read().decode("utf-8"))
            if data.get("ok") and (data.get("text") or "").strip():
                return data
        except Exception as e:
            log(f"ChatGPT: analysis-config fetch attempt {i+1} failed: {e}")
        if i < attempts - 1:
            time.sleep(delay)
    return None


def _resolve_search_url(query: str) -> str:
    """Resolve only standalone links. Debrief handles topic searches."""
    t = (query or "").strip()
    if re.match(r"^https?://", t, re.I):
        return t
    if re.match(r"^www\.", t, re.I):
        return "https://" + t
    if "." in t and " " not in t and "?" not in t:
        return "https://" + t
    return ""


def _host_of(u: str) -> str:
    """Hostname, lowercased, without a leading 'www.'. (Not lstrip('www.') — that
    strips any leading w/. characters and would turn wsj.com into sj.com.)"""
    try:
        h = (urllib.parse.urlparse(u).hostname or "").lower()
    except Exception:
        return ""
    return h[4:] if h.startswith("www.") else h


def _is_ai_url(u: str, ai_url: str) -> bool:
    """True if a configured search entry points at the AI destination itself — those
    are skipped so the AI tab isn't opened a second time (the duplicate would be the
    one left in front, with nothing typed into it). ChatGPT's two hostnames are
    always treated as the same site."""
    h, a = _host_of(u), _host_of(ai_url)
    if not h or not a:
        return False
    chatgpt = {"chatgpt.com", "chat.openai.com"}
    if h in chatgpt and a in chatgpt:
        return True
    return h == a or h.endswith("." + a)


def _is_magi_url(u: str) -> bool:
    """Is this the MAGI console? Matched on the PAGE, not the host: magi.html shares
    anthonyn99.github.io with every other A1 page, so a hostname test would treat a
    search pointing at TaskHub as the AI tab and silently drop it."""
    try:
        path = (urllib.parse.urlparse(u).path or "").lower()
    except Exception:
        return False
    return path.endswith("/magi.html") or path == "/magi.html"


def _magi_link(base_url: str, text: str, units: list) -> str:
    """magi.html#tb=<base64url JSON> — the same hand-off TradeHub's Launch Analysis
    button uses, built here so the morning run lands in exactly the same place.

    The payload carries a timestamp so two mornings running the same prompt are two
    distinct urls: a console left open from yesterday only notices a fragment that
    actually changed."""
    payload = {"v": 1, "src": "autolaunch", "q": text, "units": list(units),
               "run": 1, "t": int(time.time() * 1000)}
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    return base_url.split("#", 1)[0] + "#tb=" + b64


def _mark_autosubmit(u: str) -> str:
    """Tag the AI URL with #tbauto. That marker is the whole hand-off to the Vault
    extension: its content script sees it, pulls this same Analysis prompt from the
    worker, brings the tab to the front and types + sends it. A Python process can't
    tell the extension a tab id, so the URL is the only channel we have.

    Any existing fragment is replaced — none of these sites use one on the entry
    page, and keeping both would just risk the SPA router choking on it."""
    base = u.split("#", 1)[0]
    return base + "#tbauto"


def _set_clipboard_text(text: str) -> bool:
    """Put text on the Windows clipboard as CF_UNICODETEXT (no external packages).
    On success the OS owns the allocated handle, so we must NOT free it."""
    try:
        if not _u32.OpenClipboard(None):
            return False
        try:
            _u32.EmptyClipboard()
            data = text.encode("utf-16-le") + b"\x00\x00"
            h = _k32.GlobalAlloc(_GMEM_MOVEABLE, len(data))
            if not h:
                return False
            p = _k32.GlobalLock(h)
            if not p:
                _k32.GlobalFree(h)
                return False
            ctypes.memmove(p, data, len(data))
            _k32.GlobalUnlock(h)
            if not _u32.SetClipboardData(_CF_UNICODETEXT, h):
                _k32.GlobalFree(h)
                return False
            return True
        finally:
            _u32.CloseClipboard()
    except Exception as e:
        log(f"ChatGPT: clipboard set failed: {e}")
        return False


def _focus_window(hwnd) -> bool:
    """Bring hwnd to the true foreground. A background process (our launcher) is
    normally BLOCKED from SetForegroundWindow — Windows just flashes the taskbar. The
    reliable workaround is to briefly AttachThreadInput to the current foreground
    window's thread, which lets our SetForegroundWindow succeed. Returns True if hwnd
    actually became foreground.

    Already-foreground is answered INSTANTLY. That's the common case right after we've
    just clicked inside the window (WeBull's account switch), and the old code still
    burned a fixed 0.4s settle before its first check — dead time the user sees as a
    pause before the next click lands."""
    if _u32.GetForegroundWindow() == hwnd:
        return True
    for _ in range(4):
        try:
            fg = _u32.GetForegroundWindow()
            cur_tid = _k32.GetCurrentThreadId()
            fg_tid = 0
            if fg:
                pid = wt.DWORD()
                fg_tid = _u32.GetWindowThreadProcessId(fg, ctypes.byref(pid))
            attached = bool(fg_tid) and fg_tid != cur_tid and \
                bool(_u32.AttachThreadInput(cur_tid, fg_tid, True))
            _u32.ShowWindow(hwnd, _SW_RESTORE)
            _u32.BringWindowToTop(hwnd)
            _u32.SetForegroundWindow(hwnd)
            if attached:
                _u32.AttachThreadInput(cur_tid, fg_tid, False)
        except Exception as e:
            log(f"Focus error: {e}")
        # Poll for the focus change instead of sleeping a flat 0.4s — the switch is
        # usually done in well under 100ms, so this returns as soon as it lands and
        # only spends the full budget when the window is genuinely slow to come up.
        for _ in range(8):
            time.sleep(0.05)
            if _u32.GetForegroundWindow() == hwnd:
                return True
    return False


def _foreground_settled(timeout: float = 8.0, quiet: float = 1.2) -> None:
    """Wait until whatever is grabbing the foreground has finished doing it.

    Windows refuses SetForegroundWindow while another process is mid-activation
    -- that is the foreground lock, and it is why AttachThreadInput alone is not
    enough. Brave raises its window ASYNCHRONOUSLY as it opens tabs, so the
    moment right after `brave <urls>` returns is the worst possible time to ask
    for the foreground, and it is exactly when the morning run used to ask.

    Returns as soon as the foreground has held still for `quiet`, or at
    `timeout` regardless -- a machine where something keeps stealing focus must
    still get its WeBull actions attempted rather than waiting forever."""
    deadline = time.time() + timeout
    last, since = _u32.GetForegroundWindow(), time.time()
    while time.time() < deadline:
        time.sleep(0.15)
        fg = _u32.GetForegroundWindow()
        if fg != last:
            last, since = fg, time.time()
        elif time.time() - since >= quiet:
            return


def _focus_window_patient(hwnd, timeout: float = 12.0) -> bool:
    """_focus_window, but it keeps asking.

    One call gives up after about 1.6 seconds, which is right for "is this
    window still there" and wrong for "another app is currently taking the
    foreground": that lock is transient, and the answer a second later is
    usually yes. Giving up after 1.6s is what made the morning skip WeBull's
    tab and account switch entirely."""
    deadline = time.time() + timeout
    unlocked = False
    while True:
        if _focus_window(hwnd):
            return True
        if time.time() >= deadline:
            return False
        # Halfway through, release the foreground lock the one way Windows
        # documents: SetForegroundWindow is allowed for the process that received
        # the last input event, so give this process one -- a bare Alt tap. It
        # carries no meaning of its own, and focus moves to WeBull straight after,
        # so nothing that briefly noticed it is left in a changed state.
        if not unlocked and time.time() >= deadline - timeout / 2:
            unlocked = True
            try:
                _u32.keybd_event(_VK_MENU, 0, 0, 0)
                _u32.keybd_event(_VK_MENU, 0, 2, 0)      # KEYEVENTF_KEYUP
            except Exception:
                pass
        time.sleep(0.4)


#  ── The Vault extension owns chat-composer automation ───────────────────────
#  The old flow was: Ctrl+9 / Ctrl+Tab to find the ChatGPT tab, Shift+Esc to focus
#  its composer, Ctrl+V, Enter. Shift+Esc is BRAVE'S OWN Task Manager shortcut —
#  the browser eats it before the page ever sees it, so the Task Manager opened
#  on top, then Ctrl+V went nowhere and Enter activated its "End task" button.
#  Blind keystrokes aimed at a web page were never safe: the extension can type
#  into the composer directly, and does (see Vault/vault-ai-prompt.js).


def _analysis_destination(cfg: dict):
    """(ai_url, magi_units, use_magi) from the pushed Analysis config.

    A non-empty unit list IS the signal that Analysis is set to the council. Both
    halves are required: a stale KV record could hold units from before the
    destination was changed back to a chat site. An empty aiUrl means "no AI tab
    at all", a deliberate setting; a config from before aiUrl existed means ChatGPT."""
    magi_units = [str(u) for u in (cfg.get("magiUnits") or []) if str(u).strip()]
    ai_url = (cfg.get("aiUrl") or "").strip()
    if "aiUrl" not in cfg:
        ai_url = "https://chatgpt.com/"
    return ai_url, magi_units, bool(magi_units) and _is_magi_url(ai_url)


def _analysis_window():
    """The Brave window the searches and the prompt go into: TradeHub's when one is
    open, else the browser window you already have (_primary_brave_hwnd: the one in
    front, else the largest; never TaskHub's app window). None when Brave has no
    window at all -- only then does the daily analysis open one of its own."""
    try:
        return _find_brave_tab(TRADEHUB_URL, "TradeHub") or _primary_brave_hwnd()
    except RuntimeError:
        return _primary_brave_hwnd()


def open_analysis_searches(brave: str, cfg: dict):
    """Explicit links picked in TradeHub → Analysis, opened by the daily analysis
    just before the prompt goes out: INTO the Brave window already open (TradeHub's
    if there is one, else any browser window -- 2026-11-03, Tony: a window full of
    A1 tabs was open and they still went to a window of their own), else in one new
    window at CHATGPT_POS. The AI tab then follows them into that same window."""
    ai_url, _, use_magi = _analysis_destination(cfg)
    # A search that points at the AI destination itself is skipped: the daily
    # analysis opens that tab next, with the prompt in it.
    tabs = [u for u in (_resolve_search_url(q) for q in (cfg.get("searches") or []))
            if u and not (_host_of(u) == 'google.com' and urllib.parse.urlparse(u).path == '/search')
            and not (_is_magi_url(u) if use_magi else _is_ai_url(u, ai_url))]
    if not tabs:
        log("Searches: news topics are available in Debrief; no extra links to open.")
        return

    target_hwnd = _analysis_window()
    if target_hwnd:
        # Focus it first so Brave adds the tabs there (a bare `brave <urls>` goes to
        # the last-focused browser window).
        _focus_window(target_hwnd)
        log(f"Searches: adding {len(tabs)} tab(s) to the open Brave window...")
        subprocess.Popen([brave] + tabs)
        return
    x, y, w, h = CHATGPT_POS
    snapshot = _all_brave_hwnds()
    log(f"Searches: no Brave window open — opening 1 window with {len(tabs)} tab(s)...")
    subprocess.Popen([brave, f"--window-position={x},{y}", f"--window-size={w},{h}", "--new-window"] + tabs)
    hwnd = _wait_for_new_brave_window(snapshot, timeout=25)
    if hwnd:
        time.sleep(1)
        _place(hwnd, x, y, w, h)


def _wait_for_magi_engine(timeout: int = MAGI_ENGINE_WAIT) -> bool:
    """True once the MAGI engine on this PC answers /api/health (loopback only)."""
    end = time.time() + max(0, timeout)
    while True:
        try:
            with urllib.request.urlopen(MAGI_ENGINE_HEALTH, timeout=4) as r:
                if json.loads(r.read().decode("utf-8")).get("ok"):
                    return True
        except Exception:
            pass
        if time.time() >= end:
            return False
        time.sleep(5)


def _orca_units(cfg: dict) -> list:
    """The units Orca asks, when Analysis is set to Orca; else []."""
    return [str(u) for u in (cfg.get("orcaUnits") or []) if str(u).strip()]


def _wait_for_orca(timeout: int = ORCA_WAIT) -> bool:
    """True once ORCA on this PC answers (loopback only)."""
    end = time.time() + max(0, timeout)
    while True:
        try:
            with urllib.request.urlopen(ORCA_LOCAL + "/healthz", timeout=4) as r:
                if json.loads(r.read().decode("utf-8")).get("ok"):
                    return True
        except Exception:
            pass
        if time.time() >= end:
            return False
        time.sleep(5)


def _start_orca_run(prompt: str, name: str, units: list, client_id: str) -> bool:
    """Start the Daily Report in Orca; True once Orca has it. It runs in the
    background and TradeHub shows it. A report already running is joined, and
    `client_id` makes a repeated call the same run, so nothing runs twice."""
    if not _wait_for_orca():
        log(f"Daily analysis: Orca did not answer within {ORCA_WAIT}s.")
        return False
    body = json.dumps({"prompt": prompt, "units": units, "kind": "daily", "title": name[:200],
                       "join": True, "client_id": client_id}).encode("utf-8")
    for attempt in range(3):
        try:
            req = urllib.request.Request(ORCA_LOCAL + "/v1/deliberations", data=body, method="POST",
                headers={"Content-Type": "application/json", "X-Orca-Profile": ORCA_PROFILE})
            with urllib.request.urlopen(req, timeout=30) as r:
                run = json.loads(r.read().decode("utf-8"))
            log(f"Daily analysis: '{name}' is running in Orca ({run.get('id')}, {len(units)} units).")
            return True
        except urllib.error.HTTPError as e:
            # Orca's own answer (no unit ready, too many runs): asking again at once changes nothing.
            log(f"Daily analysis: Orca answered {e.code}: {e.read().decode('utf-8', 'replace')[:300]}")
            return False
        except Exception as e:
            log(f"Daily analysis: could not reach Orca ({e}).")
            if attempt < 2:
                time.sleep(5)
    return False


def deploy_daily_report():
    """The Deploy button's Daily Report: a new one every press, unless one is
    already running. It counts as the day's report. Only for Orca: a chat site
    would open a tab over the windows being placed."""
    if not CHATGPT_ANALYSIS_ENABLED:
        return
    cfg = _fetch_analysis_config()
    units = _orca_units(cfg) if cfg else []
    if not units:
        log("Deploy: no Daily Report to start (" + ("Analysis is not set to Orca" if cfg
            else "the Analysis settings could not be read") + ").")
        return
    if _start_orca_run((cfg.get("text") or "")[:16000], cfg.get("name") or "Prompt", units,
                       f"deploy-{int(time.time() * 1000)}"):
        mark_analysis()


def open_ai_prompt(test: bool = False) -> bool:
    """Open the saved links picked in TradeHub → Analysis, then send its prompt to
    its AI destination. True once it is out (or there is deliberately nothing to
    send), False when it could not be, so the day stays unmarked and the next
    trigger tries again.

    ORCA: the run starts on this PC in the background and no tab opens. MAGI: the console receives the prompt and ticked units in the URL fragment.
    It reuses the existing tab and queues behind a running council. A fragment never reaches a server,
    so a long prompt cannot 431. A CHAT SITE: the tab opens with the #tbauto marker
    and the Vault extension fetches this same prompt, types it in and sends it (see
    the AI ANALYSIS AUTOMATION block for why nothing else works in Brave).

    The tab goes into the Brave window already open (focused first, so `brave <url>`
    lands there), or Brave starts if it is closed. Either way the prompt also goes
    on the clipboard as a fallback."""
    if not CHATGPT_ANALYSIS_ENABLED:
        log("Daily analysis: switched off (CHATGPT_ANALYSIS_ENABLED).")
        return True
    brave = _find_brave()
    cfg = _fetch_analysis_config()
    if not cfg:
        log("Daily analysis: no prompt from the worker yet — open TradeHub's Analysis tab "
            "once so it syncs.")
        return False
    prompt = (cfg.get("text") or "")[:16000]
    name   = cfg.get("name") or "Prompt"
    orca_units = _orca_units(cfg)
    if orca_units:
        day = f"test-{int(time.time() * 1000)}" if test else str(date.today())
        sent = _start_orca_run(prompt, name, orca_units, f"autolaunch-{day}")
        if sent and brave:
            open_analysis_searches(brave, cfg)
        return sent
    if not brave:
        log("Daily analysis: Brave not found.")
        return False
    open_analysis_searches(brave, cfg)
    ai_url, magi_units, use_magi = _analysis_destination(cfg)
    if not ai_url:
        log("Daily analysis: TradeHub's AI destination is set to none — nothing to send.")
        return True
    if _set_clipboard_text(prompt):
        log(f"Daily analysis: prompt '{name}' ({len(prompt)} chars) copied to the clipboard.")
    if use_magi:
        if not _wait_for_magi_engine():
            log(f"Daily analysis: the MAGI engine did not answer within {MAGI_ENGINE_WAIT}s — "
                "sending the handoff anyway.")
        url = _magi_link(ai_url, prompt, magi_units)
        # The Daily Reminder opens at the same moment and takes the keyboard focus the
        # address bar needs (2026-12-08 and 12-15: no report those mornings). Try twice,
        # then open the link: a new MAGI tab hands its prompt to the open one and closes.
        for attempt in range(2):
            try:
                if _reuse_brave_tab(url, "MAGI"):
                    log(f"Daily analysis: sent '{name}' to the open MAGI tab.")
                    return True
                break
            except RuntimeError as e:
                log(f"Daily analysis: {e}" + (" — retrying." if attempt == 0 else
                    " — opening a new tab, which passes it on."))
                if attempt == 0:
                    time.sleep(3)
    else:
        url = _mark_autosubmit(ai_url)
    # Focus the window where a new destination tab belongs when needed.
    target_hwnd = _analysis_window()
    if target_hwnd:
        _focus_window(target_hwnd)
    subprocess.Popen([brave, url])
    log(f"Daily analysis: opened the {_host_of(ai_url) or 'AI'} tab for '{name}'.")
    return True


def run_daily_analysis(test: bool = False):
    """The scheduled daily analysis (--analysis). Once per market day, at the
    first trigger at or after ANALYSIS_HOUR local. Independent of the Daily
    Reminder and of Trading Auto Launch: neither waits for the other."""
    log("Daily analysis: triggered" + (" [TEST]" if test else ""))
    if not test:
        if analysis_ran_today():
            log("Daily analysis: already sent today — skipping.")
            return
        today = date.today()
        if not is_market_day(today):
            log(f"Daily analysis: {today} is a weekend or NYSE holiday — skipping.")
            return
        now = datetime.now()
        if now.hour < ANALYSIS_HOUR:
            log(f"Daily analysis: {now:%H:%M} local is before {ANALYSIS_HOUR}:00 — the "
                f"{ANALYSIS_HOUR} AM trigger (or the next unlock after it) sends it.")
            return
    if not wait_for_connectivity():
        log(f"Daily analysis: no internet after {CONNECTIVITY_WAIT}s — the next trigger retries.")
        return
    if open_ai_prompt(test) and not test:
        mark_analysis()


# ──────────────────────────────────────────────────────────────────────────────
# Daily Reminder gate  (mandatory confirmation before anything launches)
# ──────────────────────────────────────────────────────────────────────────────

def _save_reminder_cache(r: dict) -> None:
    """Keep the reminder just fetched, with today's date, for a day the worker is down."""
    try:
        REMINDER_CACHE_FILE.write_text(json.dumps({**r, "fetched": str(date.today())}), encoding="utf-8")
    except Exception as e:
        log(f"Daily Reminder: could not keep a local copy ({e}).")


def _load_reminder_cache():
    """The last reminder fetched → {'title','markdown','fetched'}, or None."""
    try:
        c = json.loads(REMINDER_CACHE_FILE.read_text(encoding="utf-8"))
        if (c.get("markdown") or "").strip():
            return c
    except Exception:
        pass
    return None


def _fetch_daily_reminder(attempts: int = DAILY_REMINDER_FETCH_ATTEMPTS, delay: float = 2.0):
    """GET the Playbook's Daily Reminder page that TradeHub pushed to the worker.
    Returns {'title','markdown'} or None if it never came."""
    url = TD_WORKER_URL.rstrip("/") + "/daily-reminder"
    for i in range(max(1, attempts)):
        try:
            # A real User-Agent is required — Cloudflare's edge 403s "Python-urllib"
            # before the request ever reaches the worker.
            req = urllib.request.Request(url, headers={
                "Cache-Control": "no-cache",
                "User-Agent": "TradingAutoLaunch/1.0 (+https://anthonyn99.github.io/A1)",
            })
            with urllib.request.urlopen(req, timeout=15) as r:
                data = json.loads(r.read().decode("utf-8"))
            if data.get("ok") and (data.get("markdown") or "").strip():
                got = {"title": data.get("title") or "Daily Reminder",
                       "markdown": data["markdown"]}
                _save_reminder_cache(got)
                return got
            log("Daily Reminder: worker returned no content.")
            return None
        except urllib.error.HTTPError as e:
            if e.code == 404:
                log("Daily Reminder: none set yet — write the TradeHub → Playbook → "
                    "Daily Reminder page and it'll show here tomorrow.")
                return None
            log(f"Daily Reminder: fetch attempt {i+1} failed: HTTP {e.code}")
        except Exception as e:
            log(f"Daily Reminder: fetch attempt {i+1} failed: {e}")
        if i < attempts - 1:
            time.sleep(delay)
    return None


# Dialog palette — mirrors TradeHub's MAGI theme (tradehub.html #tradeboard-root):
# charcoal surfaces and the pastel MAGI purple. Gold is NOT used here: in the
# theme it only ever means a favourite or a warning, never "this is the accent".
_RD_BG, _RD_SURF, _RD_BORDER = "#1a1a1d", "#232327", "#34343a"
_RD_BDL                      = "#45454c"   # outline at rest (--bdl)
_RD_TX, _RD_DIM              = "#f4f3f0", "#adadb2"
_RD_ACCENT      = "#c0aeea"   # --ac MAGI purple
_RD_ACCENT_SOFT = "#dbd0f5"   # --acp light purple: titles and accent text
_RD_MUTED       = "#8d8d94"   # faint, least prominent copy
_RD_SB          = "#9898a8"   # scrollbar thumb (the web's rgba(152,152,168,..))


def _rd_ui_font(root) -> str:
    """The theme's face is Inter. Use it when it's installed; otherwise the
    nearest Windows UI face, so the dialog never falls back to Tk's default."""
    import tkinter.font as tkfont
    have = set(tkfont.families(root))
    for name in ("Inter", "Segoe UI Variable Text", "Segoe UI"):
        if name in have:
            return name
    return "Segoe UI"


def _rd_mix(fg: str, bg: str, a: float) -> str:
    """fg over bg at alpha `a`. Tk has no alpha, so fades are blended by hand."""
    f = [int(fg[i:i + 2], 16) for i in (1, 3, 5)]
    b = [int(bg[i:i + 2], 16) for i in (1, 3, 5)]
    return "#%02x%02x%02x" % tuple(round(b[i] + (f[i] - b[i]) * a) for i in range(3))


def _rd_shade(c: str, k: float) -> str:
    """CSS brightness(k): the filter MAGI's hover (1.15) and press (.94) use."""
    return "#%02x%02x%02x" % tuple(min(255, round(int(c[i:i + 2], 16) * k)) for i in (1, 3, 5))


def _rd_theme_titlebar(root):
    """Paint the native title bar in the dialog's charcoal (Windows 11 DWM
    attributes: dark mode, caption colour, caption text, border). Older Windows
    just ignores them and keeps its stock bar."""
    import ctypes
    from ctypes import wintypes
    def bgr(c):
        return int(c[5:7] + c[3:5] + c[1:3], 16)
    root.update_idletasks()
    hwnd = int(root.wm_frame(), 16)
    dwm = ctypes.windll.dwmapi
    for attr, val in ((20, 1), (35, bgr(_RD_BG)), (36, bgr(_RD_TX)), (34, bgr(_RD_BORDER))):
        v = ctypes.c_int(val)
        dwm.DwmSetWindowAttribute(wintypes.HWND(hwnd), attr, ctypes.byref(v), ctypes.sizeof(v))


def _rd_track(s: str) -> str:
    """Uppercase with a hair space between letters: Tk has no letter-spacing, and
    MAGI's .btn is tracked 1px."""
    return "\u200a".join(s.upper())


# Inline markdown: bold / italic / strike / code / links. Split-capturing, so the
# text between matches survives in the same pass. Underscore emphasis only counts
# at word edges (CommonMark's rule): `max_risk_per_trade` is a name, not "risk"
# in italics.
_RD_INLINE_RE = re.compile(
    r"(\*\*[^*]+\*\*|(?<!\w)__[^_]+__(?!\w)|~~[^~\n]+~~|\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w)"
    r"|`[^`]+`|\[[^\]]+\]\([^)\s]+\))")


def _rd_insert_inline(t, s: str, base: str):
    """Insert `s` into the Text widget, styling inline markdown as it goes.

    Tk resolves competing tags by priority rather than merging them, so a styled
    run carries exactly one font tag ('b'/'i'/'codespan') — these are created
    after the body tags so they win. That's also why headings don't come through
    here: bold inside a heading would render at body size. See _rd_strip_inline."""
    for part in _RD_INLINE_RE.split(s):
        if not part:
            continue
        if len(part) > 4 and (part.startswith("**") and part.endswith("**")
                              or part.startswith("__") and part.endswith("__")):
            t.insert("end", part[2:-2], (base, "b"))
        elif len(part) > 4 and part.startswith("~~") and part.endswith("~~"):
            t.insert("end", part[2:-2], (base, "s"))
        elif len(part) > 2 and part.startswith("`") and part.endswith("`"):
            t.insert("end", part[1:-1], (base, "codespan"))
        elif part.startswith("[") and "](" in part:
            t.insert("end", part[1:part.index("](")], (base, "link"))
        elif len(part) > 2 and (part.startswith("*") and part.endswith("*")
                                or part.startswith("_") and part.endswith("_")):
            t.insert("end", part[1:-1], (base, "i"))
        else:
            t.insert("end", part, base)


def _rd_strip_inline(s: str) -> str:
    """Drop inline markdown markers — for headings, which render at one size."""
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"(?<!\w)__([^_]+)__(?!\w)", r"\1", s)
    s = re.sub(r"~~([^~\n]+)~~", r"\1", s)
    s = re.sub(r"\*([^*\n]+)\*", r"\1", s)
    s = re.sub(r"(?<!\w)_([^_\n]+)_(?!\w)", r"\1", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"\[([^\]]+)\]\([^)\s]+\)", r"\1", s)
    return s


def _rd_render_markdown(t, md: str):
    """Render the reminder's Markdown into a Tk Text widget: headings, bullets,
    numbered lists, blockquotes, rules, fenced code and tables. Tables and code
    go in as monospace lines — enough to read a reminder at a glance."""
    t.configure(state="normal")
    t.delete("1.0", "end")
    lines = md.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    in_code, code_buf = False, []
    blanks = 0            # collapse runs of blank lines to one

    for line in lines:
        stripped = line.strip()

        if stripped.startswith("```") or stripped.startswith("~~~"):
            if in_code:
                t.insert("end", "\n".join(code_buf) + "\n", "code")
                code_buf, in_code = [], False
            else:
                in_code = True
            blanks = 0
            continue
        if in_code:
            code_buf.append(line)
            continue

        if not stripped:
            # The heading/quote tags already carry their own spacing, so a run of
            # blank lines would just push the reminder off the first screen.
            if blanks == 0 and t.index("end-1c") != "1.0":
                t.insert("end", "\n")
            blanks += 1
            continue
        blanks = 0

        if re.fullmatch(r"(\s*[-*_]\s*){3,}", stripped):
            t.insert("end", "─" * 72 + "\n", "hr")
            continue

        m = re.match(r"^(#{1,6})\s+(.*)$", stripped)
        if m:
            lvl = len(m.group(1))
            tag = "h1" if lvl == 1 else "h2" if lvl == 2 else "h3"
            t.insert("end", _rd_strip_inline(m.group(2)).rstrip("# ") + "\n", tag)
            continue

        if stripped.startswith(">"):
            # The bar goes in under its own upright tag — tagging it 'quote' would
            # slant it with the italic font and it reads as a slash.
            t.insert("end", "▌  ", "quotebar")
            _rd_insert_inline(t, stripped.lstrip("> ").strip(), "quote")
            t.insert("end", "\n")
            continue

        # A table row — kept monospace so the columns still line up. The
        # |---|---| delimiter under the header is structure, not content, so it's
        # dropped rather than printed at the reader.
        if stripped.startswith("|") and stripped.endswith("|"):
            if not re.fullmatch(r"\|[\s:|-]*\|", stripped):
                t.insert("end", stripped + "\n", "code")
            continue

        m = re.match(r"^([ \t]*)[-*+]\s+(.*)$", line)
        if m:
            depth = len(m.group(1).expandtabs(4)) // 2
            tag = f"list_{depth}"
            if not t.tag_names().count(tag):
                left = 8 + depth * 32
                t.tag_configure(tag, lmargin1=left, lmargin2=left + 22,
                                font=t.tag_cget("body", "font"), foreground=_RD_DIM)
            t.insert("end", "•  ", (tag, "bullet"))
            _rd_insert_inline(t, m.group(2), tag)
            t.insert("end", "\n", tag)
            continue

        m = re.match(r"^([ \t]*)(\d{1,9})[.)]\s+(.*)$", line)
        if m:
            depth = len(m.group(1).expandtabs(4)) // 2
            tag = f"list_{depth}"
            if not t.tag_names().count(tag):
                left = 8 + depth * 32
                t.tag_configure(tag, lmargin1=left, lmargin2=left + 22,
                                font=t.tag_cget("body", "font"), foreground=_RD_DIM)
            t.insert("end", m.group(2) + ".  ", (tag, "bullet"))
            _rd_insert_inline(t, m.group(3), tag)
            t.insert("end", "\n", tag)
            continue

        _rd_insert_inline(t, stripped, "body")
        t.insert("end", "\n")

    if in_code and code_buf:          # unterminated fence — don't lose the content
        t.insert("end", "\n".join(code_buf) + "\n", "code")
    t.configure(state="disabled")


class _RdOverlayScrollbar:
    """A scrollbar drawn INSIDE the text area, over its right padding, so it is
    part of the surface instead of a column of its own. Invisible when the
    content fits; fades in on any scroll, hover or drag, and fades back out once
    things go still. The thumb is grabbable, and a click on the track jumps
    there (and keeps dragging)."""

    W, THUMB, THUMB_HOT = 14, 6, 8       # strip width; thumb width at rest / hovered
    IDLE_MS, FADE_STEPS, FADE_MS = 900, 10, 22
    REST_ALPHA = 0.5                     # the web's --tb-sb-a when shown

    def __init__(self, text):
        import tkinter as tk
        self.text = text
        self.cv = tk.Canvas(text, width=self.W, bg=_RD_SURF, bd=0,
                            highlightthickness=0, cursor="arrow")
        self.cv.place(relx=1.0, x=-4, rely=0.0, y=6, anchor="ne",
                      relheight=1.0, height=-12)
        self.first, self.last = 0.0, 1.0
        self.alpha = 0.0
        self.hover = self.drag = False
        self.grab = 0.0                  # where inside the thumb it was grabbed
        self._idle = self._fade = None
        self.on_grab = lambda: None      # set by the dialog: stops a running glide
        cv = self.cv
        cv.bind("<Enter>", lambda e: self._hover(True))
        cv.bind("<Leave>", lambda e: self._hover(False))
        cv.bind("<ButtonPress-1>", self._press)
        cv.bind("<B1-Motion>", self._move)
        cv.bind("<ButtonRelease-1>", self._release)
        cv.bind("<Configure>", lambda e: self._draw())
        text.configure(yscrollcommand=self.set)

    # Text's yscrollcommand: fires on every change of view, however it came about.
    def set(self, first, last):
        self.first, self.last = float(first), float(last)
        if self._fits():
            self._cancel()
            self.alpha = 0.0
        else:
            self.wake()
        self._draw()

    def _fits(self):
        return self.first <= 0.0 and self.last >= 1.0

    def _cancel(self):
        for k in ("_idle", "_fade"):
            job = getattr(self, k)
            if job:
                self.cv.after_cancel(job)
                setattr(self, k, None)

    def wake(self):
        """Show now, and (re)start the countdown to fading out."""
        if self._fits():
            return
        self._cancel()
        self.alpha = 1.0
        self._draw()
        if not (self.hover or self.drag):
            self._idle = self.cv.after(self.IDLE_MS, self._fade_out)

    def _fade_out(self, step=0):
        self._idle = self._fade = None
        if self.hover or self.drag or self._fits():
            return
        step += 1
        self.alpha = max(0.0, 1.0 - step / self.FADE_STEPS)
        self._draw()
        if step < self.FADE_STEPS:
            self._fade = self.cv.after(self.FADE_MS, self._fade_out, step)

    def _hover(self, on):
        self.hover = on
        self.wake()                      # on leave this restarts the idle countdown

    def _geom(self):
        h = max(1, self.cv.winfo_height())
        length = max(36.0, (self.last - self.first) * h)
        top = min(self.first * h, h - length)
        return h, top, length

    def _draw(self):
        cv = self.cv
        cv.delete("all")
        if self._fits() or self.alpha <= 0:
            return
        h, top, length = self._geom()
        hot = self.hover or self.drag
        base = _RD_ACCENT if self.drag else _RD_SB
        a = self.alpha * (1.0 if self.drag else 0.75 if hot else self.REST_ALPHA)
        w = self.THUMB_HOT if hot else self.THUMB
        x = self.W / 2
        cv.create_line(x, top + w / 2, x, top + length - w / 2, width=w,
                       capstyle="round", fill=_rd_mix(base, _RD_SURF, a))

    def _press(self, e):
        if self._fits():
            return
        self.on_grab()
        h, top, length = self._geom()
        if top <= e.y <= top + length:
            self.grab = e.y - top
        else:                            # track click: centre the thumb there, then drag on
            self.grab = length / 2
            self._move(e)
        self.drag = True
        self.wake()

    def _move(self, e):
        h, top, length = self._geom()
        frac = min(1.0, max(0.0, (e.y - self.grab) / max(1.0, h - length)))
        self.text.yview_moveto(frac * (1.0 - (self.last - self.first)))

    def _release(self, e):
        self.drag = False
        self.wake()


def _show_reminder_dialog(title: str, markdown: str, notice: str = "") -> bool:
    """Show the reminder and BLOCK until the user answers. True only on Confirm.

    Raises if Tk is unavailable — the caller decides what that means (it cancels
    the launch; the gate is never skipped just because the dialog failed)."""
    import tkinter as tk

    result = {"confirmed": False}
    root = tk.Tk()
    root.title("Daily Reminder — TradeHub")
    root.configure(bg=_RD_BG)
    UI = _rd_ui_font(root)

    # Centre on the primary monitor's work area. On the 5120-wide ultrawide a
    # full-width dialog would be unreadable, so it stays a comfortable column.
    w, h = 940, min(820, max(520, _work_area_height() - 160))
    sw = _u32.GetSystemMetrics(0) or SCREEN_W
    sh = _u32.GetSystemMetrics(1) or SCREEN_H
    root.geometry(f"{w}x{h}+{max(0,(sw-w)//2)}+{max(0,(sh-h)//2)}")
    root.minsize(560, 420)

    # ── header ──
    head = tk.Frame(root, bg=_RD_BG)
    head.pack(fill="x", padx=28, pady=(22, 0))
    tk.Label(head, text=title or "Daily Reminder", bg=_RD_BG, fg=_RD_ACCENT_SOFT,
             font=(UI, 20, "bold"), anchor="w").pack(fill="x")
    # Uppercase, letter-spaced sub-label — the suite's section-label voice.
    tk.Label(head, text="R E V I E W   B E F O R E   T H E   S E S S I O N",
             bg=_RD_BG, fg=_RD_MUTED, font=(UI, 8, "bold"), anchor="w").pack(fill="x", pady=(6, 0))
    if notice:
        tk.Label(head, text=notice, bg=_RD_BG, fg=_RD_DIM, font=(UI, 9),
                 anchor="w", justify="left", wraplength=w - 70).pack(fill="x", pady=(9, 0))
    tk.Frame(head, bg=_RD_BORDER, height=1).pack(fill="x", pady=(16, 0))

    # ── body: the text fills the whole card; the scrollbar floats inside it ──
    body = tk.Frame(root, bg=_RD_BG)
    body.pack(fill="both", expand=True, padx=28, pady=(14, 0))
    txt = tk.Text(body, bg=_RD_SURF, fg=_RD_DIM, bd=0, highlightthickness=1,
                  highlightbackground=_RD_BORDER, highlightcolor=_RD_BORDER,
                  wrap="word", padx=28, pady=20, spacing1=2, spacing3=5,
                  cursor="arrow", insertwidth=0)
    txt.pack(fill="both", expand=True)
    sbar = _RdOverlayScrollbar(txt)

    # One face throughout, as in the app; headings differ by size and weight.
    txt.tag_configure("body",   font=(UI, 11),                foreground=_RD_DIM,    lmargin1=2, lmargin2=2)
    txt.tag_configure("h1",     font=(UI, 16, "bold"),        foreground=_RD_ACCENT_SOFT, spacing1=10, spacing3=4)
    txt.tag_configure("h2",     font=(UI, 14, "bold"),        foreground=_RD_TX,     spacing1=9,  spacing3=3)
    txt.tag_configure("h3",     font=(UI, 12, "bold"),        foreground=_RD_TX,     spacing1=7,  spacing3=2)
    txt.tag_configure("quote",  font=(UI, 11, "italic"),      foreground=_RD_ACCENT_SOFT, lmargin1=6, lmargin2=28)
    txt.tag_configure("quotebar", font=(UI, 11),              foreground=_RD_ACCENT, lmargin1=6)
    txt.tag_configure("bullet", font=(UI, 11),                foreground=_RD_ACCENT)
    txt.tag_configure("hr",     foreground=_RD_BORDER)
    txt.tag_configure("code",   font=("Consolas", 10),        foreground=_RD_TX,     lmargin1=12, lmargin2=12)
    # Created AFTER the block tags so they win Tk's tag-priority contest.
    txt.tag_configure("b",        font=(UI, 11, "bold"),      foreground=_RD_TX)
    txt.tag_configure("i",        font=(UI, 11, "italic"))
    txt.tag_configure("s",        font=(UI, 11, "overstrike"))
    txt.tag_configure("codespan", font=("Consolas", 10),      foreground=_RD_ACCENT_SOFT)
    txt.tag_configure("link",     font=(UI, 11, "underline"), foreground=_RD_ACCENT)

    _rd_render_markdown(txt, markdown)

    # Read-only, but keep wheel/keyboard scrolling. Like a browser, scrolling is
    # in pixels and eased: each notch adds a short distance to a pending
    # total, and a ~120 Hz loop eats a fraction of what's left, so motion
    # glides in and settles instead of jumping a line at a time.
    # Time-based, not step-based: each frame advances by how much real time has
    # passed (exponential ease, ~60ms time constant), so uneven timer ticks don't
    # show up as stutter. ~60 fps; timeBeginPeriod(1) below gives Windows timers
    # the 1ms resolution that makes a 16ms tick actually land on 16ms.
    sc = {"pending": 0.0, "carry": 0.0, "job": None, "t": 0.0}
    try:
        ctypes.windll.winmm.timeBeginPeriod(1)
    except Exception:
        pass

    def glide():
        sc["job"] = None
        now = time.perf_counter()
        dt = min(0.05, now - sc["t"])
        sc["t"] = now
        step = sc["pending"] * (1.0 - math.exp(-dt / 0.09))
        if abs(sc["pending"]) < 2.0:                 # finish the last pixels
            step = sc["pending"]
        sc["pending"] -= step
        sc["carry"] += step
        whole = int(sc["carry"])
        sc["carry"] -= whole
        before = txt.yview()
        if whole:
            txt.yview_scroll(whole, "pixels")
            if txt.yview() == before:                # hit the top/bottom: drop the rest
                sc["pending"] = 0.0
        if abs(sc["pending"]) >= 0.5:
            sc["job"] = txt.after(16, glide)
        else:
            sc["pending"] = sc["carry"] = 0.0

    def nudge(px):
        sc["pending"] += px
        sbar.wake()
        if sc["job"] is None:
            sc["t"] = time.perf_counter() - 0.016
            glide()

    def stop_glide():
        if sc["job"]:
            txt.after_cancel(sc["job"])
        sc.update(pending=0.0, carry=0.0, job=None)
    sbar.on_grab = stop_glide           # grabbing the thumb takes over from the glide

    def wheel(e):
        nudge(-e.delta / 120 * 54)
        return "break"

    def key(px=None, page=None, to=None):
        def go(e):
            if to is not None:
                stop_glide()
                txt.yview_moveto(to)
                sbar.wake()
            else:
                nudge(px if px is not None else page * txt.winfo_height() * 0.9)
            return "break"
        return go
    for k, kw in (("<Down>", dict(px=60)), ("<Up>", dict(px=-60)),
                  ("<Next>", dict(page=1)), ("<Prior>", dict(page=-1)),
                  ("<Home>", dict(to=0.0)), ("<End>", dict(to=1.0))):
        root.bind(k, key(**kw))
    txt.bind("<MouseWheel>", wheel)
    sbar.cv.bind("<MouseWheel>", wheel)

    # ── footer ──
    foot = tk.Frame(root, bg=_RD_BG)
    foot.pack(fill="x", padx=28, pady=(14, 22))

    def confirm():
        result["confirmed"] = True
        root.destroy()

    def cancel():
        result["confirmed"] = False
        root.destroy()

    tk.Label(foot, text="Closing without confirming cancels the launch.",
             bg=_RD_BG, fg=_RD_MUTED, font=(UI, 9)).pack(side="left")

    # MAGI's .btn: 10px / 700 / uppercase / tracked, a 1px --bdl outline at rest
    # that turns accent on hover, no fill. Hover LIFTS (brightness 1.15); a press
    # sinks it (brightness .94 and 1px down) until the pointer lets go: the same
    # mechanics hoverfx.js gives the web side. The outer Frame's colour is the 1px
    # outline, since Tk has no border-radius.
    kbd = {"on": False}                  # focus ring is keyboard-only, like :focus-visible
    root.bind_all("<KeyPress>", lambda e: kbd.update(on=True), add="+")
    root.bind_all("<ButtonPress>", lambda e: kbd.update(on=False), add="+")

    def themed_button(parent, label, command, ink):
        ring = tk.Frame(parent, bg=_RD_BDL)
        # The outline is a fixed 1px of `ring` on every side (the inner frame); only
        # the label inside moves for the press, so the bottom edge never clips.
        face = tk.Frame(ring, bg=_RD_BG, cursor="hand2")
        face.pack(padx=1, pady=1)
        lab = tk.Label(face, text=_rd_track(label), bg=_RD_BG, fg=ink,
                       font=(UI, 8, "bold"), cursor="hand2", takefocus=1)
        lab.pack(padx=18, pady=(10, 10))
        st = {"hover": False, "down": False, "focus": False}

        def paint():
            k = 0.94 if st["down"] else 1.15 if st["hover"] else 1.0
            lit = st["hover"] or st["down"] or st["focus"]
            ring.configure(bg=_rd_shade(_RD_ACCENT, k) if lit else _RD_BDL)
            face.configure(bg=_rd_shade(_RD_BG, k))
            lab.configure(bg=_rd_shade(_RD_BG, k), fg=_rd_shade(ink, k))
            lab.pack_configure(pady=(11, 9) if st["down"] else (10, 10))

        def enter(e):
            st["hover"] = True
            paint()

        def leave(e):
            st["hover"] = False
            paint()

        def down(e):
            st["down"] = True
            lab.focus_set()
            paint()

        def up(e):
            was = st["down"]
            st["down"] = False
            paint()
            rx, ry = ring.winfo_rootx(), ring.winfo_rooty()
            if was and 0 <= e.x_root - rx < ring.winfo_width() and 0 <= e.y_root - ry < ring.winfo_height():
                command()

        # Label and face share one bindtag, so the whole button (padding included)
        # is hot, not just the text.
        tag = "RdBtn%d" % id(ring)
        for wdg in (lab, face):
            wdg.bindtags((tag,) + wdg.bindtags())
        root.bind_class(tag, "<Enter>", enter)
        root.bind_class(tag, "<Leave>", leave)
        root.bind_class(tag, "<ButtonPress-1>", down)
        root.bind_class(tag, "<ButtonRelease-1>", up)
        lab.bind("<FocusIn>", lambda e: (st.update(focus=kbd["on"]), paint()))
        lab.bind("<FocusOut>", lambda e: (st.update(focus=False), paint()))
        lab.bind("<space>", lambda e: command())
        return ring, lab

    ok_ring, ok_lab = themed_button(foot, "Confirm — I've read this", confirm, _RD_ACCENT)
    ok_ring.pack(side="right")
    no_ring, _ = themed_button(foot, "Not now", cancel, _RD_TX)
    no_ring.pack(side="right", padx=(0, 10))

    # The X and Escape mean "not now" — deliberately NOT a confirm. Enter is left
    # unbound so a stray keypress can't dismiss the gate you're meant to read.
    root.protocol("WM_DELETE_WINDOW", cancel)
    root.bind("<Escape>", lambda e: cancel())

    # We're a background task, so Windows won't hand us the foreground for free:
    # -topmost guarantees it's visible, and the AttachThreadInput dance in
    # _focus_window is what actually puts the caret/keyboard on it.
    root.attributes("-topmost", True)
    root.update_idletasks()
    root.lift()
    try:
        _rd_theme_titlebar(root)
    except Exception:
        pass                         # cosmetic only
    try:
        root.focus_force()
        frame = root.wm_frame()
        if frame:
            _focus_window(int(frame, 16))
    except Exception:
        pass
    ok_lab.focus_set()

    root.mainloop()
    try:
        ctypes.windll.winmm.timeEndPeriod(1)
    except Exception:
        pass
    return result["confirmed"]


def daily_reminder_gate() -> bool:
    """Show the Daily Reminder and return True only once it's confirmed.

    This is the hard gate in front of the whole morning launch. It returns False on
    "Not now", on a closed window, and if the dialog itself can't be shown — in
    every one of those cases the caller must launch NOTHING."""
    if not DAILY_REMINDER_ENABLED:
        return True

    r = _fetch_daily_reminder()
    cached = None if r else _load_reminder_cache()
    if r:
        title, markdown, notice = r["title"], r["markdown"], ""
    elif cached:
        # The worker is down: Tony's own reminder, as last fetched, rather than a generic page.
        title, markdown = cached.get("title") or "Daily Reminder", cached["markdown"]
        notice = f"The reminder couldn't be fetched just now — showing your copy from {cached.get('fetched') or 'earlier'}."
        log(f"Daily Reminder: worker unreachable — showing the local copy from {cached.get('fetched')}.")
    else:
        # Still gate the morning — just say why the page is missing.
        title = "Daily Reminder"
        markdown = ("## Your Daily Reminder couldn't be loaded\n\n"
                    "The launcher couldn't reach the reminder you wrote in "
                    "**TradeHub → Playbook → Daily Reminder**.\n\n"
                    "- Open that page in TradeHub and it'll sync for tomorrow.\n"
                    "- Take a moment now to run through your rules from memory.\n\n"
                    "> Capital preservation comes before profits. There will always "
                    "be another opportunity.")
        notice = "Showing a fallback — the reminder page couldn't be fetched."
        log("Daily Reminder: showing fallback notice (page unavailable).")

    try:
        confirmed = _show_reminder_dialog(title, markdown, notice)
    except Exception as e:
        log(f"Daily Reminder: could not show the dialog ({e}) — cancelling the launch "
            f"rather than skipping the gate.")
        return False

    log("Daily Reminder: confirmed — continuing with the launch." if confirmed
        else "Daily Reminder: NOT confirmed — launch cancelled.")
    return confirmed


# ──────────────────────────────────────────────────────────────────────────────
# Main routine
# ──────────────────────────────────────────────────────────────────────────────

def _launch_all(test: bool, from_tradehub: bool = False):
    label = " [DEPLOY-FROM-TRADEHUB]" if from_tradehub else (" [TEST]" if test else "")
    log("=== Trading Auto Launch starting ===" + label)

    # HARD GATE: review the Daily Reminder first. Nothing below runs until it's
    # confirmed. On refusal we return WITHOUT mark_ran(), so the next wake/unlock
    # asks again rather than the launch being silently skipped.
    if not daily_reminder_gate():
        log("=== Cancelled at the Daily Reminder — nothing was launched ===")
        return

    if from_tradehub:
        # In the background: waiting for Orca must not hold up the windows.
        threading.Thread(target=deploy_daily_report).start()

    _apply_work_area()   # size windows to the taskbar-free height before opening them
    webull_hwnd = open_webull()

    open_tradehub(debrief=not from_tradehub)

    time.sleep(1.5)
    open_taskhub_app()
    # The Analysis prompt and its search tabs are not opened here: they go out
    # at 6 AM on their own (run_daily_analysis); only Deploy starts a report (above). The WeBull step needs the
    # foreground, which it lost on 09-14 and 09-16 to the Vault extension typing
    # a prompt.
    webull_post_launch(webull_hwnd)
    if not test:
        mark_ran()
    log("=== Done ===")


def deploy_from_tradehub():
    """On-demand deploy triggered by the TradeHub Analysis "Deploy" button (via the
    tradingautolaunch:// URL protocol). Runs the full flow — reminder gate, WeBull,
    TaskHub, window layout — but reuses the already-open TradeHub window. Bypasses the
    time/market/once-per-day gates (you asked for it explicitly) and marks the day
    done so a later auto-trigger won't double-launch."""
    log("Triggered via TradeHub Deploy button")
    if not wait_for_connectivity(timeout=60):
        log("Deploy-from-TradeHub: no internet — aborting.")
        return
    _launch_all(test=False, from_tradehub=True)


def run_morning(test: bool = False):
    log("Triggered" + (" [TEST]" if test else ""))

    if test:
        _launch_all(test=True)
        return

    if already_ran_today():
        log("Already launched today — skipping.")
        return

    today = date.today()
    if not is_market_day(today):
        log(f"{today} is a weekend or NYSE holiday — market closed, skipping.")
        return

    now = datetime.now()
    if now.hour < TRIGGER_HOUR:
        wait = seconds_until_trigger()
        log(f"Woke before {TRIGGER_HOUR}:00 — waiting {wait / 60:.1f} min until market-open prep time.")
        time.sleep(wait)
    elif now.hour >= LATEST_HOUR:
        log(f"First open of the day at {now:%H:%M} local is past the morning window "
            f"({TRIGGER_HOUR}:00–{LATEST_HOUR}:00) — not auto-launching. "
            f"Run 'python launch.py --test' to open manually.")
        return

    # WiFi gate: everything below needs the internet. Wait for a real connection first,
    # and if it never comes, return WITHOUT marking the day done — so the next wake /
    # unlock (once WiFi is up) retries instead of the morning being silently lost.
    if not wait_for_connectivity():
        log(f"Still no internet after {CONNECTIVITY_WAIT}s — NOT launching. Today stays "
            f"unmarked, so the next wake/unlock will retry once WiFi is connected.")
        return

    _launch_all(test=False)


# ──────────────────────────────────────────────────────────────────────────────
# Task Scheduler setup / uninstall
# ──────────────────────────────────────────────────────────────────────────────

def _pythonw() -> str:
    exe = Path(sys.executable)
    pw  = exe.parent / "pythonw.exe"
    return str(pw) if pw.exists() else str(exe)


def _register_protocol():
    """Register the tradingautolaunch:// URL protocol (HKCU — no admin needed) so
    the TradeHub Analysis "Deploy" button can launch this script. Clicking that button
    navigates to tradingautolaunch://deploy, which runs us with --from-tradehub."""
    pw     = _pythonw()
    script = str(SCRIPT_PATH)
    cmd_value = f'"{pw}" "{script}" --from-tradehub "%1"'
    ps = f"""
$root = 'HKCU:\\Software\\Classes\\{PROTOCOL}'
New-Item -Path $root -Force | Out-Null
New-ItemProperty -Path $root -Name '(Default)' -Value 'URL:Trading Auto Launch' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $root -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
$cmd = "$root\\shell\\open\\command"
New-Item -Path $cmd -Force | Out-Null
New-ItemProperty -Path $cmd -Name '(Default)' -Value '{cmd_value}' -PropertyType String -Force | Out-Null
Write-Host 'Protocol registered.'
"""
    r = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True)
    if r.returncode == 0:
        print(f"Registered URL protocol '{PROTOCOL}://' → TradeHub Deploy button will work.")
    else:
        print(f"WARNING: could not register the '{PROTOCOL}://' protocol (Deploy button "
              f"won't launch the app until this succeeds):\n{r.stderr}")


def _unregister_protocol(name: str = PROTOCOL):
    ps = f"Remove-Item -Path 'HKCU:\\Software\\Classes\\{name}' -Recurse -Force -ErrorAction SilentlyContinue"
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True)


def _remove_task(name: str):
    """Best-effort removal of a scheduled task by name (used to drop the legacy one)."""
    ps = (f"Unregister-ScheduledTask -TaskName '{name}' -TaskPath '{TASK_FOLDER}' "
          f"-Confirm:$false -ErrorAction SilentlyContinue")
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True)


def setup():
    # The morning windows, and (its own task, never waiting on the first) the
    # daily prompt + search tabs. Both on the same four triggers; the 6 AM one
    # is the PC's local time.
    for name, arg, limit, desc in (
        (TASK_NAME, "", 12,
         f"Opens WeBull + TradeHub + TaskHub on the first wake/unlock/login of each market weekday (>= {TRIGGER_HOUR} AM local)."),
        (ANALYSIS_TASK_NAME, " --analysis", 1,
         f"Opens saved TradeHub links and sends the Analysis prompt to its AI at {ANALYSIS_HOUR} AM local (or the first wake/unlock/login after) on each market day."),
    ):
        _register_task(name, arg, limit, desc)
    print(f"\nInstalled '{TASK_FOLDER}{TASK_NAME}' and '{TASK_FOLDER}{ANALYSIS_TASK_NAME}'.")
    print("Triggers: session-unlock (open laptop) | logon (boot) | daily 6 AM | wake event.")
    print("Runs on battery, only on market weekdays, once per day. Logs -> " + str(LOG_FILE))

    # Drop any pre-rename tasks so we don't leave a dead one (e.g. an old
    # "MorningLauncher" / "TradingAutoLauncher") behind.
    for legacy in LEGACY_TASK_NAMES:
        _remove_task(legacy)
    # Clear any prior-named protocol registration before installing the current one.
    for legacy in LEGACY_PROTOCOLS:
        _unregister_protocol(legacy)
    # Register the URL protocol used by the TradeHub Deploy button.
    _register_protocol()


def _register_task(name: str, arg: str, hours: int, desc: str):
    pw       = _pythonw()
    script   = str(SCRIPT_PATH)
    work_dir = str(SCRIPT_PATH.parent)

    ps = f"""
$action   = New-ScheduledTaskAction -Execute '{pw}' -Argument '"{script}"{arg}' -WorkingDirectory '{work_dir}'

# Settings tuned for a LAPTOP:
#   -AllowStartIfOnBatteries / -DontStopIfGoingOnBatteries → run even when unplugged
#     (this is the #1 reason a laptop task silently never runs)
#   -WakeToRun          → let the daily trigger wake the machine
#   -StartWhenAvailable → re-run a missed trigger as soon as possible
#   -RestartCount       → retry a few times if it fails to start
$settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit (New-TimeSpan -Hours {hours}) `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -WakeToRun `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

# Run interactively as the logged-on user so the GUI windows actually draw on the desktop
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Limited

# Trigger 1: daily at {TRIGGER_HOUR}:00 AM — fires when the laptop is already on & unlocked.
# New-ScheduledTaskTrigger writes the start WITH today's UTC offset (…T06:00:00-07:00),
# which turns on "Synchronize across time zones": the trigger is pinned to UTC and
# fires at 5 or 7 AM once the clocks change. Rewritten without the offset, it is
# plain local wall-clock time, 6 AM in standard and daylight time alike.
$dailyTrigger = New-ScheduledTaskTrigger -Daily -At {TRIGGER_HOUR}:00
$dailyTrigger.StartBoundary = (Get-Date -Hour {TRIGGER_HOUR} -Minute 0 -Second 0).ToString("yyyy-MM-dd'T'HH:mm:ss")

# Trigger 2: fresh boot / login (covers cold starts).
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERNAME"

# Trigger 3: SESSION UNLOCK — the key one for a laptop. Opening the lid on a
#            Windows 11 (Modern Standby) machine wakes + unlocks WITHOUT a fresh
#            logon, so this is what actually fires when you open your laptop.
$sessionClass  = Get-CimClass -ClassName MSFT_TaskSessionStateChangeTrigger -Namespace 'Root/Microsoft/Windows/TaskScheduler'
$unlockTrigger = $sessionClass | New-CimInstance -ClientOnly
$unlockTrigger.StateChange = 8   # 8 = SessionUnlock
$unlockTrigger.UserId      = "$env:USERDOMAIN\\$env:USERNAME"
$unlockTrigger.Enabled     = $True

# Trigger 4: classic wake-from-sleep event (belt-and-suspenders for machines that
#            still emit Power-Troubleshooter event 1).
$wakeClass   = Get-CimClass -ClassName MSFT_TaskEventTrigger -Namespace 'Root/Microsoft/Windows/TaskScheduler'
$wakeTrigger = $wakeClass | New-CimInstance -ClientOnly
$wakeTrigger.Subscription = '<QueryList><Query Id="0" Path="System"><Select Path="System">*[System[Provider[@Name=''Microsoft-Windows-Power-Troubleshooter''] and EventID=1]]</Select></Query></QueryList>'
$wakeTrigger.Enabled = $True

Register-ScheduledTask -TaskName '{name}' -TaskPath '{TASK_FOLDER}' `
    -Action $action -Trigger @($dailyTrigger, $logonTrigger, $unlockTrigger, $wakeTrigger) `
    -Principal $principal -Settings $settings `
    -Description '{desc}' -Force
Write-Host 'Registered.'
"""
    result = subprocess.run(["powershell", "-NoProfile", "-Command", ps],
                            capture_output=True, text=True)
    if result.returncode != 0:
        print(f"ERROR: Could not register {name}. Try running from an Administrator terminal.")
        print(result.stderr)
        sys.exit(1)
    print(f"{name}: {result.stdout.strip()}")


def uninstall():
    ps = (f"Unregister-ScheduledTask -TaskName '{TASK_NAME}' "
          f"-TaskPath '{TASK_FOLDER}' -Confirm:$false")
    r = subprocess.run(["powershell", "-NoProfile", "-Command", ps],
                       capture_output=True, text=True)
    _remove_task(ANALYSIS_TASK_NAME)
    for legacy in LEGACY_TASK_NAMES:   # also clear any legacy tasks if they linger
        _remove_task(legacy)
    _unregister_protocol()
    for legacy in LEGACY_PROTOCOLS:
        _unregister_protocol(legacy)
    print("Removed." if r.returncode == 0 else f"Error: {r.stderr}")


# ──────────────────────────────────────────────────────────────────────────────
# Entry point
# ──────────────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Trading Auto Launch")
    parser.add_argument("--setup",     action="store_true", help="Install into Task Scheduler + register the tradingautolaunch:// protocol")
    parser.add_argument("--uninstall", action="store_true", help="Remove from Task Scheduler + unregister the protocol")
    parser.add_argument("--test",      action="store_true", help="Open everything immediately, skipping time / market / once-per-day checks")
    parser.add_argument("--from-tradehub", action="store_true", help="On-demand deploy from the TradeHub button: run the full flow but reuse the already-open TradeHub window")
    parser.add_argument("--analysis", action="store_true", help="The daily analysis (its own scheduled task): send TradeHub's Analysis prompt to its AI, once per market day at/after 6 AM local")
    parser.add_argument("--test-analysis", "--test-chatgpt", dest="test_analysis", action="store_true", help="Send the Analysis prompt now, skipping the day/time checks; prints progress to the console")
    parser.add_argument("--test-reminder", action="store_true", help="Run ONLY the Daily Reminder gate (fetch TradeHub → Playbook → Daily Reminder + show the confirm dialog); launches nothing")
    parser.add_argument("--test-webull", action="store_true", help="Run ONLY the WeBull tab/account switch on an already-open WeBull window (for tuning the click coordinates); prints progress to the console")
    parser.add_argument("--webull-coords", action="store_true", help="Print the mouse cursor's offset from the WeBull window as you hover — use it to read exact click coordinates for the WEBULL_* settings")
    # The protocol handler invokes us as `... --from-tradehub "tradingautolaunch://deploy"`,
    # so accept (and ignore) a trailing URL argument rather than erroring on it.
    parser.add_argument("protocol_url", nargs="?", help=argparse.SUPPRESS)
    args = parser.parse_args()
    trim_logs()
    # The Deploy button's protocol names this file by path. When the file moved (the
    # 2026-11-03 A1 layout put it in tools/), the old registration kept pointing at the
    # old path and the button silently did nothing. Every scheduled run puts it right.
    if not (args.setup or args.uninstall):
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{PROTOCOL}\shell\open\command") as k:
                registered = winreg.QueryValue(k, None) or ""
            if str(SCRIPT_PATH).lower() not in registered.lower():
                log(f"Deploy protocol pointed at an old path ({registered}); registering it again.")
                _register_protocol()
        except OSError:
            log("Deploy protocol not registered; registering it.")
            _register_protocol()
        except Exception as e:
            log(f"Deploy protocol check skipped: {e}")

    if args.setup:
        setup()
    elif args.uninstall:
        uninstall()
    elif args.from_tradehub:
        deploy_from_tradehub()
    elif args.analysis:
        run_daily_analysis()
    elif args.webull_coords:
        # Tuning aid: put WeBull in its morning position (left panel), then hover over
        # each target and read its offset from the window top-left.
        _ECHO = True
        _apply_work_area()
        wb = _find_largest_title_window("webull")
        if not wb:
            log("No WeBull window found — open WeBull first.")
        else:
            _place(wb, *WEBULL_POS)      # move it to the morning position so coords match
            _focus_window(wb)
            time.sleep(0.6)
            r = _get_frame_bounds(wb) or _get_window_rect(wb)
            log(f"WeBull placed at top-left=({r.left},{r.top}) size={r.right-r.left}x{r.bottom-r.top}")
            log("WeBull is now the LEFT panel. Hover over Trackers / the account dropdown / "
                "(after opening it) Individual Margin. Offsets print for 25s:")
            pt = wt.POINT()
            end = time.time() + 25
            last = None
            while time.time() < end:
                if _u32.GetCursorPos(ctypes.byref(pt)):
                    off = (pt.x - r.left, pt.y - r.top)
                    if off != last:
                        inside = "" if (0 <= off[0] <= r.right - r.left and 0 <= off[1] <= r.bottom - r.top) else "   <-- OUTSIDE WeBull"
                        log(f"  offset-from-webull = {off}   (screen {pt.x},{pt.y}){inside}")
                        last = off
                time.sleep(0.4)
    elif args.test_webull:
        _ECHO = True
        log("=== WeBull actions test ===")
        _apply_work_area()
        wb = _find_largest_title_window("webull")
        if not wb:
            log("WeBull test: no open WeBull window found — open WeBull first.")
        else:
            _place(wb, *WEBULL_POS)      # move it to the morning position so coords match
            webull_post_launch(wb, initial_delay=2)   # WeBull already loaded → short wait
        log("=== WeBull actions test done ===")
    elif args.test_reminder:
        _ECHO = True
        log("=== Daily Reminder gate test ===")
        ok = daily_reminder_gate()
        log(f"Result: {'CONFIRMED — the real run would launch now.' if ok else 'NOT confirmed — the real run would launch nothing.'}")
        log("=== Daily Reminder gate test done ===")
    elif args.test_analysis:
        _ECHO = True
        log("=== Daily analysis test ===")
        run_daily_analysis(test=True)
        log("=== Daily analysis test done ===")
    else:
        run_morning(test=args.test)
