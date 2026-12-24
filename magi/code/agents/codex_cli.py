"""Codex, through the Codex CLI, signed in with a ChatGPT account.

    codex app-server ...                 (first choice: codex_appserver.py)
    codex exec --json --sandbox read-only --skip-git-repo-check
               --ignore-user-config --ignore-rules -C <root> -
    codex exec <the same flags> resume <thread id> -     (a follow-up, Track F)

A run goes through the app server when it can, because that takes a message
you type mid-run into the running turn (`turn/steer`) -- `exec` cannot, so
on `exec` such a message stops the run and resumes the thread with it. The
app server is held to exactly the containment below; anything that keeps it
from starting a turn sends the run to `exec`, before the model saw anything.

Runs on whatever ChatGPT account its slot is signed into -- including a Free
one, which covers local coding tasks on a rolling five-hour window plus weekly
limits. No API key, and it is deliberately NOT the account the council's
ChatGPT browser unit uses: its login lives in its own CODEX_HOME (slots.py).

  --sandbox read-only    Codex's own OS-level sandbox, and the default anyway;
                         stated so a config change can never widen it in read
                         mode.
  --ignore-user-config   no $CODEX_HOME/config.toml -- the run is defined by
  --ignore-rules         this command line, not by files a repo could carry.
  -                      the prompt arrives on stdin (see claude_cli.py for why
                         prose never goes through a .cmd shim's argv).

No `--ephemeral` since Track F: a thread with no rollout on disk cannot be
resumed, and a follow-up (or a message that interrupts a run) resumes it.
The rollouts land in the slot's $CODEX_HOME/sessions; cleanup-rules.json
removes the old ones. On a resume every flag above still goes BEFORE the
`resume` subcommand -- `codex exec resume --sandbox …` is refused -- and the
sandbox mode and `-C` apply to the resumed turn (verified live, 0.159.2).

The event schema is Codex's own (sdk/typescript/src/events.ts, generated from
codex-rs/exec/src/exec_events.rs): thread.started, turn.started,
item.started/updated/completed carrying a typed item, turn.completed with
usage, turn.failed, and error.
"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Any

from .base import CodingAgent, EventFn, Mode, Outcome, Result, Task, stage_images
from . import codex_appserver as AS, codex_sandbox, limits, models, slots
from ._proc import WAKE, Stream, reap

_UNAUTH = re.compile(r"401 unauthorized|missing bearer|not logged in|"
                     r"please (log|sign) in|unauthori[sz]ed|token (is )?expired", re.I)
_LIMIT = re.compile(r"usage limit|hit your (usage )?limit|rate.?limit|429|"
                    r"quota|too many requests|try again (in|at)", re.I)
# "try again in 2 hours 13 minutes" / "resets in 45m" -> seconds from now.
_IN = re.compile(r"(?:try again|resets?)\s+in\s+((?:\d+\s*\w+\s*)+)", re.I)


# Features that reach off this machine or start other agents. Off in every
# mode: a prompt-injected run with a browser or an app connector could carry
# project content anywhere. (All present in 0.155; an unknown name would be
# an error, so this list only ever names features the CLI reports.)
DISABLED_FEATURES = ("browser_use", "browser_use_external", "computer_use",
                     "in_app_browser", "apps", "plugins", "image_generation",
                     "multi_agent", "hooks")

# Both modes on Windows need a sandbox implementation named. Without one,
# read-only mode has nothing to run a command in, so EVERY shell command is
# refused ("rejected: blocked by policy") -- and Codex reads the workspace
# through its shell, so a read task could not even list a folder (Tony,
# 2026-09-29: "are there any files unused?" came back "the read-only
# environment rejected the directory listing command"). Verified live: with
# `unelevated`, read-only lists and reads files and a write is still "Access
# denied". Values are unquoted: see WRITE_CONFIG.
# Since 2026-10-04 the ELEVATED sandbox, never `unelevated`: in `unelevated`
# a command could DELETE files anywhere you can (codex_sandbox.py). Elevated
# needs a one-time setup per PC; `available()` checks it first.
SANDBOX_CONFIG = (f"windows.sandbox={codex_sandbox.IMPL}",)

# Write mode on Windows. Without `windows.sandbox`, workspace-write silently
# degrades to read-only ("writing is blocked by read-only sandbox"). And by
# default workspace-write also lets commands write to %TEMP% -- verified live:
# a probe file landed there -- so the temp exemptions are switched off, which
# leaves the worktree as the only writable place (a write to the home folder
# came back UnauthorizedAccessException). Values are unquoted on purpose: `-c`
# parses TOML and falls back to a plain string, and quotes would have to
# survive codex.cmd's cmd.exe parsing.
WRITE_CONFIG = (f"windows.sandbox={codex_sandbox.IMPL}",
                "sandbox_workspace_write.exclude_tmpdir_env_var=true",
                "sandbox_workspace_write.exclude_slash_tmp=true",
                "sandbox_workspace_write.network_access=false",
                "web_search=disabled")


def build_argv(exe: str, task: Task, model: str | None = None,
               effort: str | None = None, resume: str = "",
               images: list[Path] | None = None) -> list[str]:
    """`images`: files to attach to the prompt (staged outside the workspace;
    Codex reads them itself, before any sandbox applies). A fresh run takes
    them as `exec --image` -- placed first, because exec's --image takes
    several values and would swallow a positional after it -- and a resume
    as the `resume` subcommand's own --image, which takes one each. Both
    forms verified to parse on 0.159.3."""
    sandbox = "read-only" if task.mode == Mode.READ else "workspace-write"
    argv = [exe, "exec"]
    if not resume:
        for p in images or []:
            argv += ["--image", str(p)]
    argv += ["--json", "--sandbox", sandbox, "--skip-git-repo-check",
            "--ignore-user-config", "--ignore-rules",
            "-C", str(task.root)]
    if task.mode == Mode.WRITE:
        # Track V3: the private copies of the other workspaces this task
        # changes, writable beside -C. Verified 2026-10-08 on the ELEVATED
        # sandbox: a listed extra root is writable, an unlisted sibling still
        # refuses writes and deletes ("Access is denied").
        for _, copy in task.writes:
            argv += ["--add-dir", str(copy)]
    for f in DISABLED_FEATURES:
        argv += ["--disable", f]
    for c in (WRITE_CONFIG if task.mode == Mode.WRITE else SANDBOX_CONFIG):
        if c.endswith("network_access=false") and (task.shell or {}).get("internet"):
            # Track W2: the project's "internet in the sandbox" switch, the
            # same one the agents' shell follows (set on the engine PC).
            c = "sandbox_workspace_write.network_access=true"
        argv += ["-c", c]
    if model:
        argv += ["-m", model]
    if effort:
        # Unquoted, like WRITE_CONFIG: TOML falls back to a plain string.
        argv += ["-c", f"model_reasoning_effort={effort}"]
    if resume:
        argv += ["resume", resume]
        for p in images or []:
            argv += ["--image", str(p)]
    argv.append("-")
    return argv


# A resume of a thread this CODEX_HOME has no rollout for (exit 1, stderr).
_MISS = re.compile(r"no rollout found for thread id|thread/resume failed", re.I)

# Codex sometimes answered a READ task "I can't read README.md because this
# workspace is mounted read-only and I don't have a file-reading tool" without
# trying a single command (2 of ~8 on 2026-09-30; the next 3 identical tasks
# read fine). Its shell CAN read here (SANDBOX_CONFIG), so it is told so...
READ_HINT = ("(From MAGI: your shell works in this read-only workspace. Read files "
             "with commands such as `Get-Content`, `type`, `dir` or `rg` before "
             "answering; only writing is blocked.)")

# ...and a reply that gives up anyway, with no tool call, is not an answer:
# it is handed on (UNAVAILABLE) rather than shown as the result.
# Seen so far (2026-09-30): "I can't read README.md because ... I don't have
# a file-reading tool"; "I can't identify the file without inspecting the
# workspace, and this session only permits read access through tools that
# aren't available here".
_GAVE_UP = re.compile(
    r"\b(?:can(?:'|’)?t|cannot|unable to|not able to)\s+"
    r"(?:read|access|open|inspect|view|list|see|identify|determine|check|examine|look at)\b"
    r"|\b(?:don(?:'|’)t|do not)\s+have\s+(?:a\s+|any\s+)?(?:file[- ]reading|shell|file[- ]access)\b"
    r"|\bwithout\s+(?:inspecting|reading|access(?:ing)?|looking at)\s+(?:the\s+)?(?:workspace|files?|repo)"
    r"|\btools?\s+(?:that\s+)?(?:aren(?:'|’)t|are not|isn(?:'|’)t|is not)\s+available\b",
    re.I)


def gave_up(text: str, tools: list[str]) -> bool:
    """An OK reply that says it could not read the workspace, having never
    tried. Pure, for tests."""
    return not tools and bool(_GAVE_UP.search(text or ""))


def parse_line(line: str) -> dict[str, Any] | None:
    """One JSONL line -> a normalised event, or None. Pure, for tests."""
    line = line.strip()
    if not line.startswith("{"):
        return None
    try:
        d = json.loads(line)
    except ValueError:
        return None
    t = d.get("type")
    if t == "thread.started":
        return {"k": "init", "session_id": d.get("thread_id", "")}
    if t == "error":
        return {"k": "error", "text": d.get("message", "")}
    if t == "turn.failed":
        return {"k": "failed", "text": ((d.get("error") or {}).get("message") or "")}
    if t == "turn.completed":
        return {"k": "done", "usage": d.get("usage") or {}}
    if t in ("item.completed", "item.started"):
        item = d.get("item") or {}
        it = item.get("type")
        # Only COMPLETED items become transcript: a started agent_message has
        # no text yet, and a started command has no output.
        done = t == "item.completed"
        if it == "agent_message" and done:
            return {"k": "text", "text": item.get("text", "")}
        if it == "command_execution" and not done:
            return {"k": "tool", "name": "Bash", "target": item.get("command", "")}
        if it == "file_change" and done:
            paths = ", ".join(c.get("path", "") for c in item.get("changes") or [])
            return {"k": "tool", "name": "Edit", "target": paths}
        if it == "web_search" and not done:
            return {"k": "tool", "name": "WebSearch", "target": item.get("query", "")}
        if it == "mcp_tool_call" and not done:
            return {"k": "tool", "name": f"{item.get('server')}.{item.get('tool')}", "target": ""}
        if it == "error" and done:
            return {"k": "error", "text": item.get("message", "")}
    return None


def classify_failure(text: str) -> Outcome:
    if _UNAUTH.search(text or ""):
        return Outcome.UNAUTHED
    if _LIMIT.search(text or ""):
        return Outcome.LIMITED
    return Outcome.TASK_FAILED


def parse_reset(text: str) -> float | None:
    """ "try again in 2 hours 13 minutes" -> an absolute timestamp. """
    m = _IN.search(text or "")
    if not m:
        return None
    secs = 0
    for n, unit in re.findall(r"(\d+)\s*([a-z]+)", m.group(1).lower()):
        n = int(n)
        if unit.startswith("d"):
            secs += n * 86400
        elif unit.startswith("h"):
            secs += n * 3600
        elif unit.startswith("m"):
            secs += n * 60
        elif unit.startswith("s"):
            secs += n
    return time.time() + secs if secs else None


def _window_name(minutes: float) -> str:
    """Codex names its windows in minutes; the UI wants "5h" or "30d"."""
    mins = int(minutes or 0)
    if mins <= 0:
        return "window"
    if mins < 60:
        return f"{mins}m"
    if mins < 1440:
        return f"{mins // 60}h"
    return f"{mins // 1440}d"


def session_usage(slot: str) -> dict[str, dict]:
    """How much of its allowance this Codex account has used.

    `codex exec --json` never says -- it reports tokens, not windows. The
    numbers do exist, in the rollout file Codex writes for the session:
    `rate_limits.primary/secondary`, each with `used_percent`,
    `window_minutes` and `resets_at`. So MAGI reads the newest rollout rather
    than spending a run to be told, and the percentage shown is as fresh as
    the last time this account was used.
    """
    d = slots.slot_dir("codex", slot)
    root = (d / "sessions") if d else None
    if not root or not root.is_dir():
        return {}
    files = sorted((p for p in root.rglob("rollout-*.jsonl") if p.is_file()),
                   key=lambda p: p.stat().st_mtime, reverse=True)
    for p in files[:3]:
        try:
            # The last mention wins: a long session updates it as it goes.
            # Only the tail is read -- a busy session's rollout is megabytes,
            # and this runs every time Accounts is opened.
            with p.open("rb") as fh:
                fh.seek(max(0, p.stat().st_size - 512 * 1024))
                raw = fh.read().decode("utf-8", "replace")
        except OSError:
            continue
        i = raw.rfind('"rate_limits"')
        if i < 0:
            continue
        chunk = raw[max(0, raw.rfind("\n", 0, i)):]
        line = chunk.split("\n", 2)[1] if chunk.startswith("\n") else chunk.split("\n", 1)[0]
        try:
            rl = _find_rate_limits(json.loads(line))
        except ValueError:
            continue
        if not rl:
            continue
        out: dict[str, dict] = {}
        for which in ("primary", "secondary"):
            w = rl.get(which)
            if not isinstance(w, dict) or w.get("used_percent") is None:
                continue
            out[_window_name(w.get("window_minutes", 0))] = {
                "utilization": float(w["used_percent"]) / 100.0,
                "resets_at": w.get("resets_at"),
                "at": p.stat().st_mtime,
            }
        if out:
            return out
    return {}


def _find_rate_limits(node) -> dict | None:
    """`rate_limits` sits at a different depth in different Codex versions."""
    if isinstance(node, dict):
        if isinstance(node.get("rate_limits"), dict):
            return node["rate_limits"]
        for v in node.values():
            hit = _find_rate_limits(v)
            if hit:
                return hit
    elif isinstance(node, list):
        for v in node:
            hit = _find_rate_limits(v)
            if hit:
                return hit
    return None


class CodexCLIAgent(CodingAgent):
    kind = "cli"

    def __init__(self, slot: str, model: str | None = None):
        self.slot = slot
        self.model = model
        self.id = f"codex:{slot}"
        self.label = f"Codex ({slots.label_of('codex', slot) or slot})"

    async def available(self) -> tuple[bool, str]:
        if not slots.cli_path("codex"):
            return False, "Codex CLI is not installed."
        from . import updates
        if updates.updating("codex"):
            return False, "Codex is being updated — back in a minute"
        until, why = models.cap_block("codex", self.slot)
        if until:
            return False, f"{why} — until {_when(until)}"
        until = limits.blocked_until("codex", self.slot)
        if until:
            return False, "Limited until " + time.strftime("%H:%M", time.localtime(until))
        used_up = models.plan_used_up("codex", self.slot)
        cr = models.credits("codex", self.slot)
        if used_up and not (cr.get("enabled") and not cr.get("exhausted")):
            return False, f"Plan limit reached until {_when(used_up)}; no ChatGPT credits to carry on"
        loop = asyncio.get_running_loop()
        st = await loop.run_in_executor(None, slots.status, "codex", self.slot)
        if not st.signed_in:
            return False, st.detail or "Not signed in."
        # Only in the elevated sandbox (codex_sandbox.py): checked once per
        # Codex version, a minute at most, never a fallback to unelevated.
        ok, why = await loop.run_in_executor(
            None, codex_sandbox.ready_for_task, slots.cli_path("codex"),
            slots.env_for("codex", self.slot), models.codex_cli_version() or "?")
        if not ok:
            return False, why
        return True, st.detail or ""

    def _pick(self, task: Task) -> dict:
        if self.model:
            return {"model": self.model, "effort": None, "auto": False, "label": self.model,
                    "why": "fixed", "note": ""}
        return models.choose("codex", self.slot, task.prompt, str(task.mode))

    async def run(self, task: Task, *, emit: EventFn, cancel: asyncio.Event) -> Result:
        exe = slots.cli_path("codex")
        if not exe:
            return Result(Outcome.UNAVAILABLE, detail="Codex CLI is not installed.")
        images = task.images_for(self.id)
        if not images:
            return await self._run(exe, task, [], emit=emit, cancel=cancel)
        from ...settings import data_dir
        stage = data_dir() / "code_uploads" / f"{task.id}-codex-{uuid.uuid4().hex[:6]}"
        try:
            paths = await asyncio.get_running_loop().run_in_executor(
                None, stage_images, images, stage)
            return await self._run(exe, task, paths, emit=emit, cancel=cancel)
        finally:
            shutil.rmtree(stage, ignore_errors=True)

    async def _run(self, exe: str, task: Task, images: list[Path], *, emit: EventFn,
                   cancel: asyncio.Event) -> Result:
        pick = self._pick(task)
        if pick.get("note"):
            await emit({"k": "note", "text": pick["note"]})
        await emit({"k": "model", "agent": "codex", "slot": self.slot,
                    **{k: pick.get(k) for k in ("model", "label", "effort", "auto", "why")}})
        resume = task.resume_for(self.id)
        prompt = task.prompt_for(self.id)
        if task.mode == Mode.READ:
            prompt = f"{READ_HINT}\n\n{prompt}"
        # The app server first: it takes what you type mid-run without
        # stopping (codex_appserver.py). None = it could not start a turn
        # here, before anything reached the model -- `exec` instead.
        res = await self._run_app(exe, task, images, pick, resume, prompt,
                                  emit=emit, cancel=cancel)
        if res is not None:
            return res
        try:
            s = Stream(build_argv(exe, task, pick.get("model"), pick.get("effort"), resume,
                                  images),
                       cwd=task.root, env=slots.env_for("codex", self.slot), stdin_text=prompt)
        except OSError as exc:
            return Result(Outcome.UNAVAILABLE, detail=f"Could not start Codex: {exc}")

        texts: list[str] = []
        errors: list[str] = []
        tools: list[str] = []
        session = ""
        failed = ""
        finished = False
        capped: list[str] = []

        def trip(why: str) -> None:
            if not capped:
                capped.append(why)
                s.kill()
        watch = asyncio.ensure_future(models.cap_watch("codex", self.slot, trip))
        await emit({"k": "note", "text": f"Codex ({self.slot}) is " + (
            "editing a sandbox copy of the workspace." if task.mode == Mode.WRITE
            else "reading the workspace.")})

        try:
            async for raw in s.lines(cancel):
                ev = parse_line(raw)
                if not ev:
                    continue
                k = ev["k"]
                if k == "init":
                    session = ev["session_id"]
                elif k == "text":
                    texts.append(ev["text"])
                    await emit(ev)
                elif k == "tool":
                    tools.append(ev["name"])
                    await emit(ev)
                elif k == "error":
                    errors.append(ev["text"])
                    # A 401 is not going to fix itself on reconnect 3 of 5. Stop
                    # now rather than spend the retries finding that out.
                    if _UNAUTH.search(ev["text"]):
                        s.kill()
                        break
                elif k == "failed":
                    failed = ev["text"]
                elif k == "done":
                    finished = True
        finally:
            watch.cancel()

        text = "\n\n".join(t for t in texts if t).strip()
        if cancel.is_set():
            # Halt, or an interrupt (the chain tells them apart).
            await reap(s)
            return Result(Outcome.CANCELLED, text=text, session_id=session, tools_used=tools)
        await s.wait()

        if resume and not session and _MISS.search("\n".join(errors) + "\n"
                                                   + "\n".join(s.stderr_tail)):
            return Result(Outcome.RESUME_MISS, detail="Codex no longer has that session.",
                          tools_used=tools)
        if s.stalled:
            # The watchdog ended it (_proc.STALL_S): handed on, like a crash.
            await emit({"k": "note", "text": f"Codex {s.stalled} — stopped it."})
            return Result(Outcome.UNAVAILABLE, text=text, detail=f"Codex {s.stalled}.",
                          session_id=session, tools_used=tools)
        if capped:
            return Result(Outcome.LIMITED, text=text, detail=capped[0], session_id=session,
                          tools_used=tools)
        if finished and not failed:
            limits.clear("codex", self.slot)
            if task.mode == Mode.READ and gave_up(text, tools):
                await emit({"k": "note", "text": "Codex said it could not read the workspace "
                            "without trying to — handing on."})
                return Result(Outcome.UNAVAILABLE, text=text,
                              detail="Codex answered without reading the workspace.",
                              session_id=session, tools_used=tools)
            return Result(Outcome.OK, text=text, session_id=session, tools_used=tools)

        why = failed or "\n".join(errors[-3:]) or "\n".join(s.stderr_tail)
        outcome = classify_failure(why)
        if outcome == Outcome.TASK_FAILED and not texts and not tools:
            # Nothing happened at all -- the run never got as far as the task.
            outcome = Outcome.UNAVAILABLE
        resets = None
        if outcome == Outcome.LIMITED:
            resets = limits.mark("codex", self.slot, parse_reset(why), "codex")
        return Result(outcome, text=text, detail=why[-600:], resets_at=resets,
                      session_id=session, tools_used=tools)


    async def _run_app(self, exe: str, task: Task, images: list[Path], pick: dict,
                       resume: str, prompt: str, *, emit: EventFn,
                       cancel: asyncio.Event) -> Result | None:
        """One run on `codex app-server` (codex_appserver.py), steered as it
        goes. None when it cannot start a turn here: the caller runs `exec`."""
        ver = models.codex_cli_version() or "?"
        ok, why = AS.usable(slots.slot_dir("codex", self.slot), ver)
        if not ok:
            return None
        try:
            s = Stream(AS.build_argv(exe, task), cwd=task.root,
                       env=slots.env_for("codex", self.slot), keep_stdin=True)
        except OSError:
            return None
        sess = AS.Session()
        steer = task.steer
        texts: list[str] = []
        errors: list[str] = []
        tools: list[str] = []
        session = ""
        failed = ""
        info = ""
        finished = False
        turn_on = False         # a turn is running now
        started = False         # the first turn started: no going back to exec
        no_steer = False        # this Codex refused turn/steer: next turn instead
        carry: list[str] = []   # delivered, but refused by turn/steer
        steering: dict[int, list[str]] = {}
        seen_usage: dict[str, float] = {}
        capped: list[str] = []
        p = models.prefs()

        def trip(why: str) -> None:
            if not capped:
                capped.append(why)
                s.kill()
        watch = asyncio.ensure_future(models.cap_watch("codex", self.slot, trip))

        async def deliver() -> None:
            """At a tool call: what you typed goes into this very turn."""
            if steer is None or not turn_on or not sess.turn or no_steer:
                return
            msgs = steer.deliver()
            if not msgs:
                return
            s.write_line(sess.req("turn/steer", {
                "threadId": sess.thread, "expectedTurnId": sess.turn,
                "input": [{"type": "text", "text": AS.steer_text(msgs)}]}))
            steering[sess.next_id] = msgs
            task.added += [m for m in msgs if m not in task.added]
            await emit({"k": "note", "text": f"{self.label} takes your message at its next step."})

        # A server that never gets as far as a turn is not waited on: `exec`.
        boot = asyncio.get_running_loop().call_later(AS.BOOT_S, s.kill)

        def start_turn(text: str, pics: list[Path] | None = None) -> None:
            s.write_line(sess.req("turn/start", AS.turn_params(
                sess.thread, task, text, pics, pick.get("effort"))))

        s.write_line(sess.req("initialize", {"clientInfo": {
            "name": "magi", "title": "MAGI", "version": "1"}}))
        try:
            async for raw in s.lines(cancel, steer.wake if steer is not None else None):
                if raw is WAKE:
                    if steer is not None and steer.now.is_set() and turn_on and sess.turn:
                        steer.now.clear()
                        s.write_line(sess.req("turn/interrupt", {
                            "threadId": sess.thread, "turnId": sess.turn}))
                        await emit({"k": "note", "text": f"Interrupting {self.label}…"})
                    continue
                ev = AS.parse(raw)
                if not ev:
                    continue
                k = ev["k"]
                if k == "server":
                    s.write_line(AS.answer_server(ev["raw"]))
                elif k == "resp":
                    what = sess.what(ev["id"])
                    if ev["error"]:
                        if what == "turn/steer":
                            # Too late for that turn, or a Codex without it:
                            # the message starts the next turn instead.
                            carry += steering.pop(ev["id"], [])
                            if "method" in ev["error"].lower() or "unknown" in ev["error"].lower():
                                no_steer = True
                            continue
                        if not started:
                            s.kill()
                            if what == "thread/resume" and resume:
                                return Result(Outcome.RESUME_MISS, detail="Codex no longer "
                                              "has that session.")
                            AS.mark_broken(ver)
                            await emit({"k": "note", "text": "Codex's app server could not "
                                        f"start ({ev['error'][:120]}); using codex exec."})
                            return None
                        errors.append(ev["error"])
                        failed = failed or ev["error"]
                        s.close_stdin()
                        break
                    res = ev["result"] or {}
                    if what == "initialize":
                        s.write_line(AS.notify("initialized"))
                        params = AS.thread_params(task, pick.get("model"))
                        s.write_line(sess.req("thread/resume", {**params, "threadId": resume})
                                     if resume else sess.req("thread/start", params))
                    elif what in ("thread/start", "thread/resume"):
                        sess.thread = (res.get("thread") or {}).get("id", "") or resume
                        session = sess.thread
                        start_turn(prompt, images)
                    elif what == "turn/start":
                        sess.turn = (res.get("turn") or {}).get("id", "") or sess.turn
                        turn_on = True
                        if not started:
                            started = True
                            boot.cancel()
                            if steer is not None:
                                steer.go_live()
                            await emit({"k": "note", "text": f"Codex ({self.slot}) is " + (
                                "editing a sandbox copy of the workspace."
                                if task.mode == Mode.WRITE else "reading the workspace.")})
                    elif what == "turn/steer":
                        steering.pop(ev["id"], None)
                elif k == "init":
                    session = ev["session_id"] or session
                elif k == "turn":
                    sess.turn, turn_on = ev["id"] or sess.turn, True
                elif k == "tool":
                    tools.append(ev["name"])
                    await emit({"k": "tool", "name": ev["name"], "target": ev["target"]})
                    if ev.get("step"):
                        await deliver()
                elif k == "step":
                    await deliver()
                elif k == "text":
                    texts.append(ev["text"])
                    await emit(ev)
                elif k == "error":
                    errors.append(ev["text"])
                    info = str(ev.get("info") or "") or info
                    if _UNAUTH.search(ev["text"]) or info == "unauthorized":
                        s.kill()
                        break
                elif k == "limits":
                    for win, w in ev["windows"].items():
                        util = w["utilization"]
                        if seen_usage.get(win) != util:
                            seen_usage[win] = util
                            limits.note_usage("codex", self.slot, win, util, w["resets_at"])
                            await emit({"k": "usage", "agent": "codex", "slot": self.slot,
                                        "window": win, "utilization": util,
                                        "resets_at": w["resets_at"]})
                        cap = models.cap_crossed("codex", win, util, p)
                        if cap:
                            trip(f"Stopped at your {cap}% cap on the "
                                 f"{models.window_label(win)} limit ({round(util * 100)}% used)")
                elif k == "done":
                    turn_on = False
                    if ev["status"] == "failed":
                        failed = ev["text"] or "\n".join(errors[-3:]) or "the turn failed"
                        s.close_stdin()
                        break
                    # Completed or interrupted: anything typed meanwhile is the
                    # next turn, same thread, same process.
                    msgs = carry + (steer.deliver() if steer is not None else [])
                    carry = []
                    if msgs:
                        task.added += [m for m in msgs if m not in task.added]
                        start_turn(AS.steer_text(msgs, interrupted=ev["status"] == "interrupted"))
                        await emit({"k": "note", "text": f"{self.label} continues with your "
                                    "message."})
                        continue
                    finished = True
                    s.close_stdin()
                    break
        finally:
            watch.cancel()
            boot.cancel()
            if not cancel.is_set():
                # Its stdin is closed; give it a moment to write its rollout
                # (a follow-up resumes from it), then make sure it is gone.
                try:
                    await asyncio.wait_for(s.wait(), 10)
                except (asyncio.TimeoutError, Exception):  # noqa: BLE001
                    s.kill()

        text = "\n\n".join(t for t in texts if t).strip()
        if cancel.is_set():
            return Result(Outcome.CANCELLED, text=text, session_id=session, tools_used=tools)
        if s.stalled:
            await emit({"k": "note", "text": f"Codex {s.stalled} — stopped it."})
            return Result(Outcome.UNAVAILABLE, text=text, detail=f"Codex {s.stalled}.",
                          session_id=session, tools_used=tools)
        if capped:
            return Result(Outcome.LIMITED, text=text, detail=capped[0], session_id=session,
                          tools_used=tools)
        if not started:
            # Died before a turn began (EOF, an unanswered request): nothing
            # reached the model, so `exec` gets the run.
            AS.mark_broken(ver)
            return None
        if finished and not failed:
            limits.clear("codex", self.slot)
            if task.mode == Mode.READ and gave_up(text, tools):
                await emit({"k": "note", "text": "Codex said it could not read the workspace "
                            "without trying to — handing on."})
                return Result(Outcome.UNAVAILABLE, text=text,
                              detail="Codex answered without reading the workspace.",
                              session_id=session, tools_used=tools)
            return Result(Outcome.OK, text=text, session_id=session, tools_used=tools)
        why = failed or "\n".join(errors[-3:]) or "\n".join(s.stderr_tail)
        if info in ("usageLimitExceeded", "rateLimitExceeded"):
            outcome = Outcome.LIMITED
        elif info == "unauthorized":
            outcome = Outcome.UNAUTHED
        else:
            outcome = classify_failure(why)
        if outcome == Outcome.TASK_FAILED and not texts and not tools:
            outcome = Outcome.UNAVAILABLE
        resets = None
        if outcome == Outcome.LIMITED:
            resets = limits.mark("codex", self.slot, parse_reset(why), "codex")
        return Result(outcome, text=text, detail=why[-600:], resets_at=resets,
                      session_id=session, tools_used=tools)


def _when(ts: float) -> str:
    if ts - time.time() > 20 * 3600:
        return time.strftime("%b %d", time.localtime(ts)).replace(" 0", " ")
    return time.strftime("%H:%M", time.localtime(ts))
