"""Keeping Claude Code and Codex current on the engine PC.

A model the account lists can still be refused by an older CLI ("Claude
Code 2.1.278 does not support this model; version 2.1.280 or newer is
required", found live), so the CLIs' versions are part of what decides
which models MAGI can use. This module says how far behind each one is and
updates it -- when you press **Update now**, or by itself when
`auto_update` is on (the default).

    Claude Code   claude update                      (its own updater)
    Codex         npm install -g @openai/codex@<newest version with a build for this PC>

Rules that keep an update from ever getting in the way:

  * **Never mid-work.** Not while a Code Mode task is running, not during a
    sign-in, and an agent reports itself unavailable while its CLI is being
    replaced -- the chain simply uses the next one for a minute. Windows
    cannot overwrite a running .exe anyway; this makes that a non-event.
  * **Automatic updates only while idle,** checked every 10 minutes, asking
    npm for the latest version at most every 6 hours -- and at once when a
    model is waiting on a newer version.
  * **Nothing here touches a login.** Sign-ins live in the slot folders
    (slots.py), not in the install; an update keeps every account signed in.
  * **Never a version without a build for this PC.** Found 2026-10-08:
    Codex 0.162.0 was published with no Windows build (`@openai/codex@
    0.162.0-win32-x64` 404), npm skipped the missing "optional" package
    without an error, and the installed Codex crashed on every start
    ("Missing optional dependency @openai/codex-win32-x64"). So `latest`
    counts a Codex version only once its build for this platform exists,
    the update installs that exact version, and an update after which the
    CLI no longer starts is undone (the version before is put back).
  * The install is the one on PATH (`slots.cli_path`) -- the copy MAGI runs.
    The Claude desktop app and the VS Code extension carry their own.
"""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field

from ... import proc
from . import models, slots

PACKAGE = {"claude": "@anthropic-ai/claude-code", "codex": "@openai/codex"}
NAME = {"claude": "Claude Code", "codex": "Codex CLI"}
LATEST_TTL = 6 * 3600
CHECK_EVERY = 10 * 60
UPDATE_TIMEOUT = 10 * 60
LOG_KEEP = 200

_latest: dict[str, tuple[float, str]] = {}
_lock = threading.Lock()


@dataclass
class Job:
    agent: str
    auto: bool = False
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:10])
    state: str = "running"          # running | done | failed
    before: str = ""
    after: str = ""
    text: str = ""
    started: float = field(default_factory=time.time)
    ended: float | None = None

    def to_dict(self) -> dict:
        return asdict(self)


JOBS: dict[str, Job] = {}           # the latest job per agent


def _npm() -> str | None:
    for n in ("npm.cmd", "npm"):
        p = shutil.which(n)
        if p:
            return p
    return None


def _npm_root() -> "Path | None":
    """npm's global node_modules on this PC (Windows: %APPDATA%\\npm\\node_modules), or None."""
    from pathlib import Path
    appdata = os.environ.get("APPDATA")
    root = Path(appdata) / "npm" / "node_modules" if appdata else None
    return root if root and root.is_dir() else None


def _codex_left_behind() -> bool:
    """Codex's npm package is on disk but its `codex` command is gone: an install stopped half way (2026-12-22, the
    vendor folder empty and no codex.cmd). `cli_path` then says "not installed", which kept both the rollback and
    the 30-minute repair from ever running, so the CLI stayed broken until someone reinstalled it by hand."""
    root = _npm_root()
    return bool(root and (root / "@openai" / "codex").is_dir() and not slots.cli_path("codex"))


def _clear_npm_leftovers() -> list[str]:
    """npm renames a package to `.<name>-XXXXXXXX` while it replaces it and removes that folder at the end; one left
    behind by an install that was cut off makes the next install of the same package fail (ENOTEMPTY). Only
    Codex's own leftovers are removed, and only folders npm itself made."""
    root = _npm_root()
    gone = []
    if root and (root / "@openai").is_dir():
        for d in (root / "@openai").glob(".codex-*"):
            if d.is_dir():
                shutil.rmtree(d, ignore_errors=True)
                gone.append(d.name)
    return gone


def _log(line: str) -> None:
    """One line per update in the profile's data folder, so a CLI broken by an update leaves a trace.
    Keeps its newest LOG_KEEP lines (a few updates a week, so months of history)."""
    p = models.data_dir() / "cli_updates.log"
    try:
        old = p.read_text(encoding="utf-8").splitlines()[-(LOG_KEEP - 1):] if p.exists() else []
        p.write_text("\n".join(old + [f"{time.strftime('%Y-%m-%dT%H:%M:%S')}  {line}"]) + "\n", encoding="utf-8")
    except OSError:
        pass


def _platform_tag() -> str:
    """Codex's platform package suffix for this PC ("win32-x64")."""
    import platform
    import sys
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}.get(
        platform.machine().lower(), "x64")
    osn = "win32" if sys.platform == "win32" else ("darwin" if sys.platform == "darwin" else "linux")
    return f"{osn}-{arch}"


def _has_build(npm: str, version: str) -> bool:
    """Is Codex `version` published for this PC (its platform package)?"""
    try:
        r = proc.run([npm, "view", f"{PACKAGE['codex']}@{version}-{_platform_tag()}", "version"],
                     capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL,
                     encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        return False
    return r.returncode == 0 and bool((r.stdout or "").strip())


def latest(agent: str, *, force: bool = False) -> str:
    """The newest published version (`npm view`), cached 6 hours -- for
    Codex, the newest that has a build for this PC."""
    hit = _latest.get(agent)
    if hit and not force and time.time() - hit[0] < LATEST_TTL:
        return hit[1]
    v = ""
    npm = _npm()
    if npm and agent in PACKAGE:
        try:
            r = proc.run([npm, "view", PACKAGE[agent], "version"], capture_output=True, text=True,
                         timeout=60, stdin=subprocess.DEVNULL, encoding="utf-8", errors="replace")
            out = (r.stdout or "").strip().splitlines()
            cand = out[-1].strip() if out else ""
            v = cand if models._ver(cand) and r.returncode == 0 else ""
            if v and agent == "codex" and not _has_build(npm, v):
                v = ""          # not for this PC yet: keep the last usable answer
        except Exception:  # noqa: BLE001 -- no answer is "unknown", not an error
            v = ""
    _latest[agent] = (time.time(), v if v else (hit[1] if hit else ""))
    return _latest[agent][1]


def updating(agent: str) -> bool:
    j = JOBS.get(agent)
    return bool(j and j.state == "running")


def busy() -> str:
    """Why an update must wait, or ""."""
    from .. import tasks
    if tasks.running():
        return "A Code Mode task is running; the update waits for it to finish."
    from . import login
    if any(getattr(j, "state", "") in ("starting", "waiting") for j in login.JOBS.values()):
        return "A sign-in is in progress; the update waits for it."
    return ""


def status(agent: str, *, check: bool = False) -> dict:
    installed = models.cli_version(agent) if slots.cli_path(agent) else ""
    newest = latest(agent, force=check) if installed else ""
    behind = bool(installed and newest and models._ver(newest) > models._ver(installed))
    j = JOBS.get(agent)
    return {"agent": agent, "name": NAME[agent], "installed": installed, "latest": newest,
            "outdated": behind, "waiting": models.waiting_on_cli(agent),
            "job": j.to_dict() if j else None}


def _argv(agent: str) -> list[str] | None:
    if agent == "claude":
        exe = slots.cli_path("claude")
        return [exe, "update"] if exe else None
    npm = _npm()
    # Never "@latest": that is how a version with no build for this PC got in.
    want = latest("codex") or models.cli_version("codex")
    if not want:
        return None
    return [npm, "install", "-g", f"{PACKAGE['codex']}@{want}"] if npm else None


def _env() -> dict[str, str]:
    env = dict(os.environ)
    # MAGI's task runs switch the updater off; the update itself must not.
    env.pop("DISABLE_AUTOUPDATER", None)
    return env


def _run(job: Job) -> None:
    argv = _argv(job.agent)
    try:
        if job.agent == "codex":
            left = _clear_npm_leftovers()
            if left:
                _log(f"codex: removed npm leftovers {', '.join(left)}")
        if not argv:
            raise RuntimeError(f"{NAME[job.agent]} or npm is not installed on this PC.")
        r = proc.run(argv, capture_output=True, text=True, timeout=UPDATE_TIMEOUT, env=_env(),
                     stdin=subprocess.DEVNULL, encoding="utf-8", errors="replace")
        out = ((r.stdout or "") + "\n" + (r.stderr or "")).strip()
        job.after = models.cli_version(job.agent, fresh=True)
        if r.returncode != 0 or not job.after:
            job.state = "failed"
            tail = out[-400:] or f"exited {r.returncode}"
            job.text = f"The update did not finish: {tail}"
            if job.agent == "codex" and job.before and not job.after:
                # It no longer starts: put the version that did back.
                npm = _npm()
                if npm:
                    proc.run([npm, "install", "-g", f"{PACKAGE['codex']}@{job.before}"],
                             capture_output=True, text=True, timeout=UPDATE_TIMEOUT, env=_env(),
                             stdin=subprocess.DEVNULL, encoding="utf-8", errors="replace")
                    back = models.cli_version("codex", fresh=True)
                    job.text += (f" Codex {job.before} was put back." if back == job.before else
                                 f" Putting Codex {job.before} back did not work either; "
                                 f"reinstall it: npm install -g {PACKAGE['codex']}@{job.before}")
        else:
            job.state = "done"
            job.text = (f"Updated {NAME[job.agent]} from {job.before} to {job.after}."
                        if job.after != job.before else
                        f"{NAME[job.agent]} {job.after} is already the latest.")
            _latest[job.agent] = (time.time(), max(job.after, latest(job.agent),
                                                   key=models._ver))
    except subprocess.TimeoutExpired:
        job.state, job.text = "failed", "The update took longer than 10 minutes and was stopped."
    except Exception as e:  # noqa: BLE001 -- the job must end with a sentence
        job.state, job.text = "failed", f"The update did not run: {e}"
    finally:
        job.ended = time.time()
        models.cli_version(job.agent, fresh=True)
        _log(f"{job.agent}: {job.state} ({'auto' if job.auto else 'by hand'}) {job.before or '-'} -> {job.after or '-'}: {(job.text or '')[:300]}")


def start(agent: str, *, auto: bool = False, wait: bool = False) -> Job:
    """Begin updating one CLI. Raises ValueError with the reason it cannot."""
    if agent not in PACKAGE:
        raise ValueError(f"Unknown agent {agent!r}.")
    if not slots.cli_path(agent) and not (agent == "codex" and _codex_left_behind()):
        raise ValueError(f"{NAME[agent]} is not installed on this PC.")
    with _lock:
        if updating(agent):
            return JOBS[agent]
        why = busy()
        if why:
            raise ValueError(why)
        job = Job(agent=agent, auto=auto, before=models.cli_version(agent, fresh=True))
        JOBS[agent] = job
    t = threading.Thread(target=_run, args=(job,), name=f"update-{agent}", daemon=True)
    t.start()
    if wait:
        t.join()
    return job


_last_auto: dict[str, float] = {}
_last_repair: dict[str, float] = {}
REPAIR_EVERY = 30 * 60


def auto_tick(now: float | None = None) -> list[str]:
    """One pass of the automatic updater. Returns the agents it started.
    Blocking (npm, --version); run it in an executor."""
    now = now or time.time()
    if not models.prefs().get("auto_update", True) or busy():
        return []
    started = []
    for agent in PACKAGE:
        broken = agent == "codex" and _codex_left_behind()
        if (not slots.cli_path(agent) and not broken) or updating(agent):
            continue
        if agent == "codex" and (broken or not models.cli_version(agent, fresh=True)):
            # Installed but it does not start -- e.g. a version with no build
            # for this PC got in before the check that now keeps it out. No
            # version means it never looks "behind", so it is repaired here:
            # the newest version that has a build for this PC, every 30 min.
            if now - _last_repair.get(agent, 0) >= REPAIR_EVERY and latest(agent, force=True):
                _last_repair[agent] = now
                try:
                    start(agent, auto=True)
                    started.append(agent)
                except ValueError:
                    pass
            continue
        waiting = bool(models.waiting_on_cli(agent))
        # Ask npm at most every LATEST_TTL -- sooner when a model is waiting.
        due = waiting or now - _last_auto.get(agent, 0) >= LATEST_TTL
        if not due:
            continue
        _last_auto[agent] = now
        st = status(agent, check=True)
        if st["outdated"] or (waiting and st["latest"]):
            try:
                start(agent, auto=True)
                started.append(agent)
            except ValueError:
                pass
    return started


async def auto_loop(first_delay: float = 90.0) -> None:
    """Started with the engine. Quiet unless there is something to update."""
    await asyncio.sleep(first_delay)
    loop = asyncio.get_running_loop()
    while True:
        try:
            await loop.run_in_executor(None, auto_tick)
        except Exception:  # noqa: BLE001 -- an update check must never take the engine down
            pass
        await asyncio.sleep(CHECK_EVERY)
