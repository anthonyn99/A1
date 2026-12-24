"""Claude, through the Claude Code CLI, on a signed-in account.

    claude -p --output-format stream-json --verbose --restricted
           --strict-mcp-config --tools <exact list> --permission-mode plan

Every flag is load-bearing:

  --restricted          ignores user, project and local settings files. In A1
                        that is what stops the agent loading .claude/ and
                        firing the repo's own Stop hook -- which runs
                        `git add -A && git commit && git push` -- at the end of
                        every Code Mode task.
  --tools <list>        the EXACT tool set, not "restricted minus some". A
                        restricted session still offered Artifact (publishes a
                        page to a URL), PushNotification and SendMessage, and a
                        prompt-injected agent with those could send project
                        content off this machine. Read, Glob, Grep; nothing else
                        in read mode.
  --strict-mcp-config   no MCP servers from anywhere but the command line.
  --permission-mode plan  belt to the tool list's braces: writes never
                        auto-approve even if a tool slipped through.

Write mode (Phase 8) swaps the last two for `--tools Read,Glob,Grep,Edit,Write`
and `--permission-mode acceptEdits`, and runs with cwd set to a throwaway
worktree (sandbox.py), never the real folder. Still no Bash. `--restricted`
confines the file tools to the working directory -- verified live: a Write to
C:\\Users\\<you>\\x.txt comes back as a `permission_denied` event -- and even an
edit that stayed inside only reaches your folder as a diff you approved.

Track V adds, in write mode only, MAGI's workspace tools (code/ws_mcp.py,
allowed by name beside the GitHub ones): move, copy, delete, make a folder --
what Edit/Write cannot do -- confined to the copy by the server itself, and
run_check, the project's own check command, when you let agents run it.
Still no Bash: on Windows a shell has no boundary that keeps it in the copy.

The prompt goes in on stdin, not argv: the CLI is a .cmd shim on Windows, and
passing arbitrary prose through cmd.exe's quoting is how a prompt containing
`&` or `%` turns into a different command.

Stdin is `--input-format stream-json` and stays OPEN while the agent works:
the prompt is the first user message (its content the text, then an image
block per attached picture), and a message you type mid-run is one more,
written at the agent's next tool call. The CLI folds it into the running turn
("The user sent a new message while you were working"), exactly as Claude
Code in VS Code does; nothing is stopped. `--replay-user-messages` echoes each
one back (isReplay) the moment it is taken. "Interrupt now" is the SDK's own
`control_request` interrupt: the turn ends (`error_during_execution`) and the
message starts the next turn in the same process. The run ends when MAGI
closes stdin, after a result with nothing queued or untaken. Verified offline
on 2.1.295 (tests/test_claude_cli_offline.py); images on 2.1.286.
"""

from __future__ import annotations

import asyncio
import base64
import json
import re
import time
from typing import Any

from .base import SUGGEST_LINES, CodingAgent, EventFn, Image, Mode, Outcome, Result, Task
from . import limits, models, slots
from ._proc import WAKE, Stream, reap

READ_TOOLS = "Read,Glob,Grep"
WRITE_TOOLS = "Read,Glob,Grep,Edit,Write"
MCP_SERVER = "magi_github"
MCP_ALLOW = f"mcp__{MCP_SERVER}"
# Track V: move/copy/delete/make folder (and run_check, if you allow it) in
# the task's private copy -- code/ws_mcp.py. Write mode only.
WS_SERVER = "magi_workspace"
_WS_NAMES = {"move_path": "Move", "copy_path": "Copy", "delete_path": "Delete", "run_command": "Run",
             "shell": "Shell", "start_process": "Start", "process_output": "Output",
             "stop_process": "Stop", "list_processes": "Processes",
             "make_dir": "Make folder", "run_check": "Run check"}

_UNAUTH = re.compile(r"please run /login|not logged in|invalid api key|"
                     r"authentication_error|oauth token (has )?expired|401", re.I)
# The provider's refusal of a MODEL for credits, as opposed to the account
# being out of usage: "Fable 5.1 requires usage credits. Switch to another
# model, or manage usage credits at ..." (verified live, credits off).
_CREDITS = re.compile(r"requires usage credits|usage credits (are )?(required|off)", re.I)
# A model the ACCOUNT lists but this Claude Code build cannot run yet (found
# live, 2026-09-24: Opus 5.5 on 2.1.278 -> "API Error: 400 Claude Code
# 2.1.278 does not support this model; version 2.1.280 or newer is
# required"). Not the task's failure and not the account's: the model's.
_TOO_OLD = re.compile(r"does not support this model; version (\d+(?:\.\d+)+) or newer", re.I)
# A message written mid-run is echoed when the CLI takes it. After a result,
# one still unechoed gets this long to start its turn before stdin closes.
ECHO_GRACE_S = 20.0

_LIMIT = re.compile(r"usage limit|limit reached|hit your limit|rate.?limit|"
                    r"limits? will reset|out of (extra )?usage|429", re.I)


def build_argv(exe: str, task: Task, model: str | None = None,
               effort: str | None = None, resume: str = "") -> list[str]:
    """`resume`: a Claude session id to continue (Track F). Verified live on
    this exact argv: a different cwd needs nothing extra -- the CLI finds the
    session wherever it was saved, even after that folder is gone -- and the
    file tools work on the NEW cwd."""
    write = task.mode == Mode.WRITE
    argv = [exe, "-p", "--output-format", "stream-json", "--verbose",
            "--restricted", "--strict-mcp-config",
            # Track W2: plan mode refuses every MCP tool ("Cannot call ... while
            # in plan mode", found offline 2026-10-08), the read-only shell
            # included. With a shell, Read mode runs in default mode instead:
            # still only Read/Glob/Grep (--tools) and the allowed MAGI tools,
            # so nothing can edit -- the shell itself is read-only there.
            "--permission-mode", "acceptEdits" if write else ("default" if task.shell else "plan"),
            "--tools", WRITE_TOOLS if write else READ_TOOLS,
            # Always: stdin stays open for the messages you type mid-run.
            "--input-format", "stream-json", "--replay-user-messages"]
    if not write:
        # Track V: reference folders, readable by Read/Glob/Grep. Read mode
        # only: there the tools cannot write anything anywhere. In write
        # mode acceptEdits would approve edits inside an added directory,
        # so references are read through ws_mcp's ref_* tools instead.
        for _, folder in task.refs:
            argv += ["--add-dir", str(folder)]
    else:
        # Track V3: the PRIVATE COPIES of the other workspaces this task
        # changes. acceptEdits approving edits inside them is the point --
        # they are copies, diffed and approved like the project's own. Never
        # a reference folder here (above), and never a real folder.
        for _, copy in task.writes:
            argv += ["--add-dir", str(copy)]
    if task.mcp_config is not None:
        # MAGI's own MCP servers, from a config file MAGI wrote (never JSON
        # through a .cmd shim's argv), each allowed by server name: the
        # GitHub one only reads, through the engine; the workspace one only
        # touches the task's private copy (write mode).
        names = task.mcp_servers or (MCP_SERVER,)
        argv += ["--mcp-config", str(task.mcp_config),
                 "--allowedTools", ",".join(f"mcp__{n}" for n in names)]
    if model:
        argv += ["--model", model]
    if effort:
        argv += ["--effort", effort]
    if resume:
        argv += ["--resume", resume]
    return argv


def shell_how(task: Task) -> str:
    """Track W2: what Claude is told about its shell, in either mode."""
    sp = task.shell
    if not sp:
        return ""
    where = ("the private copy" if task.mode == Mode.WRITE
             else "the project folder, read-only (nothing can be changed in Read mode)")
    net = ("Internet is ON in it: install what you need locally (npm install, a .venv + pip)."
           if sp.get("internet") else
           "Internet is OFF in it: installs from the internet will fail -- say so if the task needs one.")
    return ("You have a shell: the magi_workspace `shell` tool runs bash commands (Git Bash) in "
            + where + ", inside a Windows sandbox that can write nowhere else on this PC. "
            + net + " Use it to run tests, builds, scripts and git commands, and to try "
            "things. For a dev server or a watcher use start_process, then check it with "
            "`curl http://127.0.0.1:<port>` through `shell` and process_output; stop it when "
            "done (everything is stopped when the task ends). Report what commands actually "
            "printed. ")


def write_frame(task: Task) -> str | None:
    """Claude's write-mode framing when it has the workspace tools -- the
    plain WRITE_FRAME tells an agent it cannot move, delete or run anything,
    which stops being true here. None = use the plain one."""
    if task.mode != Mode.WRITE or WS_SERVER not in task.mcp_servers:
        return None
    run = (f"You can run the project's check command (`{task.agent_check}`) with the "
           "run_check tool and read its real exit code and output: use it to verify your "
           "change, and fix what it reports. It is the only command you can run; report "
           "what it said, and do not claim to have run anything else. "
           if task.agent_check else
           "Running the project's commands or tests is not part of this mode; do not claim "
           "to have run any. ")
    if task.shell:
        # Track W2: a real shell -- the check and the named commands become
        # shortcuts, not the only things it can run.
        run = shell_how(task) + (
            f"The project's check is `{task.agent_check}` (run_check runs it). "
            if task.agent_check else "")
    elif task.agent_commands:
        # Track V6: the project's named commands, through run_command.
        run = (run if task.agent_check else "") + (
                "You can run these named project commands with the run_command tool -- "
                "the only other commands you can run: "
                + ", ".join(c["name"] + (" <path>" if c.get("arg") else "")
                            for c in task.agent_commands) + ". ")
    return ("You are working in a private copy of the project. Edit files directly to "
            "carry out the task. Besides your file tools, the magi_workspace tools move or "
            "rename (move_path), copy (copy_path) and delete (delete_path) files and "
            "folders, and make folders (make_dir) -- use them rather than asking the person "
            "to. When you finish, your changes are shown to the user as a diff, and nothing "
            "reaches the real project unless they approve it. Keep the change focused on the "
            "task. " + run + "Finish with a short summary of what you changed and why. "
            + SUGGEST_LINES)


def refs_how(task: Task) -> str:
    """How Claude reads the reference folders in this mode."""
    if task.mode == Mode.WRITE:
        return ("Read them with the magi_workspace tools ref_list, ref_read and ref_find, "
                "naming paths like @" + (task.refs[0][0] if task.refs else "name")
                + "/src/app.py. Your file tools and edits reach only the project folder.")
    return "Read, Glob and Grep work on those paths."


def writes_how(task: Task) -> str:
    """How Claude changes the other workspaces this task writes to (V3).
    "" when there are none -- it is asked for on every Write task."""
    if not task.writes:
        return ""
    ws = (" The magi_workspace tools take @" + task.writes[0][0] + "/... paths there for "
          "moving, copying, deleting and making folders." if WS_SERVER in task.mcp_servers
          else "")
    return "Read and edit them with your file tools at those paths." + ws


def stdin_for(prompt: str, images: list[Image] | None = None) -> str:
    """One stream-json user message: the text, then an image block per
    picture. The first one is the prompt; each later one is a message you
    typed while the agent worked."""
    content: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
    content += [{"type": "image", "source": {"type": "base64", "media_type": im.media_type,
                                             "data": base64.b64encode(im.data).decode()}}
                for im in images or []]
    return json.dumps({"type": "user",
                       "message": {"role": "user", "content": content}}) + "\n"


def interrupt_line(n: int) -> str:
    """The SDK's interrupt, on stdin: the current turn ends at once."""
    return json.dumps({"type": "control_request", "request_id": f"magi-int-{n}",
                       "request": {"subtype": "interrupt"}}) + "\n"


def steer_text(msgs: list[str]) -> str:
    """Messages typed mid-run, as one user message."""
    return "\n\n".join(msgs)


# A resume of a session this CLI no longer has: `result` subtype
# error_during_execution, errors ["No conversation found with session ID: …"].
_MISS = re.compile(r"no conversation found with session id", re.I)


def env_for_task(slot: str, task: Task) -> dict[str, str]:
    """The slot's environment, adjusted for the mode.

    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB keeps credentials out of the agent's
    SHELL commands -- and, found live, it also stops acceptEdits from
    auto-approving any edit, even one inside the working directory ("Claude
    requested permissions to write to ..., but you haven't granted it yet").
    Write mode offers no shell tool at all, so the scrub has nothing to guard
    there; it stays on in read mode, and when a later phase gives write mode a
    shell, that phase has to solve this another way.
    """
    env = slots.env_for("claude", slot)
    if task.mode == Mode.WRITE:
        env.pop("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB", None)
    return env


def _target(inp: dict[str, Any]) -> str:
    if inp.get("from") and inp.get("to"):
        return f"{inp['from']} → {inp['to']}"
    if inp.get("name") and set(inp) <= {"name", "arg"}:
        # run_command (Track V6): "build", "test tests/test_x.py".
        return f"{inp['name']} {inp.get('arg') or ''}".strip()
    for k in ("file_path", "path", "pattern", "glob", "query", "command", "id"):
        v = inp.get(k)
        if v:
            return str(v)
    return ""


def parse_line(line: str) -> dict[str, Any] | None:
    """One stream-json line -> a normalized event, or None to ignore it.

    Pure, so it can be tested against a recorded run without a CLI.
    """
    line = line.strip()
    if not line.startswith("{"):
        return None
    try:
        d = json.loads(line)
    except ValueError:
        return None
    t = d.get("type")
    if t == "user" and d.get("isReplay"):
        # A message of ours taken by the CLI (--replay-user-messages): the
        # prompt, or one typed mid-run. Tool results are user events too,
        # never replays.
        return {"k": "echo"}
    if t == "system" and d.get("subtype") == "init":
        return {"k": "init", "model": d.get("model", ""),
                "session_id": d.get("session_id", ""), "tools": d.get("tools") or []}
    if t == "system" and d.get("subtype") == "permission_denied":
        # The containment working: a tool call the CLI refused. Shown, so a
        # task that went quiet on a refused write does not look like a bug.
        return {"k": "denied", "name": d.get("tool_name", ""),
                "text": d.get("message") or d.get("decision_reason") or ""}
    if t == "rate_limit_event":
        info = d.get("rate_limit_info") or {}
        return {"k": "ratelimit", "status": info.get("status", ""),
                "resets_at": info.get("resetsAt"),
                "error_code": info.get("errorCode") or "",
                "overage": bool(info.get("isUsingOverage")),
                "type": info.get("rateLimitType", ""),
                "windows": info.get("unifiedWindows") or {}}
    if t == "assistant":
        out = []
        for b in (d.get("message") or {}).get("content") or []:
            if b.get("type") == "text" and b.get("text"):
                out.append({"k": "text", "text": b["text"]})
            elif b.get("type") == "tool_use":
                name = b.get("name", "")
                ws = name.removeprefix(f"mcp__{WS_SERVER}__")
                out.append({"k": "tool", "name": _WS_NAMES.get(ws, name) if ws != name else name,
                            "target": _target(b.get("input") or {})})
        return {"k": "batch", "events": out} if out else None
    if t == "result":
        return {"k": "result", "ok": not d.get("is_error"),
                "subtype": d.get("subtype", ""), "text": d.get("result") or "",
                "turns": d.get("num_turns") or 0,
                "api_status": d.get("api_error_status"),
                "session_id": d.get("session_id", ""),
                "errors": [str(e) for e in d.get("errors") or []]}
    return None


def classify_failure(text: str, api_status: Any) -> Outcome:
    """A failed result -> whether another agent should take over."""
    if api_status in (429, "429"):
        return Outcome.LIMITED
    if api_status in (401, 403, "401", "403"):
        return Outcome.UNAUTHED
    if _UNAUTH.search(text or ""):
        return Outcome.UNAUTHED
    if _LIMIT.search(text or ""):
        return Outcome.LIMITED
    return Outcome.TASK_FAILED


class ClaudeCLIAgent(CodingAgent):
    kind = "cli"

    def __init__(self, slot: str = slots.SYSTEM_SLOT, model: str | None = None):
        self.slot = slot
        # A fixed model (tests, or a caller that knows): skips the choice.
        self.model = model
        self.id = f"claude:{slot}"
        # Your own name for the account if you gave it one -- the transcript
        # says who did the work, and "Claude (codex1-spare)" says less than
        # "Claude (work account)".
        named = slots.label_of("claude", slot)
        self.label = ("Claude" if slot == slots.SYSTEM_SLOT and not named
                      else f"Claude ({named or slot})")

    async def available(self) -> tuple[bool, str]:
        if not slots.cli_path("claude"):
            return False, "Claude Code CLI is not installed."
        from . import updates
        if updates.updating("claude"):
            return False, "Claude Code is being updated — back in a minute"
        # Your cap first: it is the one reason that is yours, and the
        # sentence says which cap and until when.
        until, why = models.cap_block("claude", self.slot)
        if until:
            return False, f"{why} — until {models_when(until)}"
        until = limits.blocked_until("claude", self.slot)
        if until:
            return False, "Limited until " + time.strftime("%H:%M", time.localtime(until))
        used_up = models.plan_used_up("claude", self.slot)
        cr = models.credits("claude", self.slot)
        if used_up and not (cr.get("enabled") and not cr.get("exhausted")):
            return False, (f"Plan limit reached until {models_when(used_up)}; "
                           "usage credits are off")
        st = await asyncio.get_running_loop().run_in_executor(
            None, slots.status, "claude", self.slot)
        return (st.signed_in, st.detail or ("" if st.signed_in else "Not signed in."))

    def _pick(self, task: Task) -> dict:
        if self.model:
            return {"model": self.model, "effort": None, "auto": False, "label": self.model,
                    "why": "fixed", "note": ""}
        return models.choose("claude", self.slot, task.prompt, str(task.mode))

    async def run(self, task: Task, *, emit: EventFn, cancel: asyncio.Event) -> Result:
        exe = slots.cli_path("claude")
        if not exe:
            return Result(Outcome.UNAVAILABLE, detail="Claude Code CLI is not installed.")
        # At most two tries on this account. A model can turn out to be
        # unusable only when it is tried: it needs usage credits (a plan MAGI
        # has not seen before), or this Claude Code build is too old for it.
        # Either is remembered, and the task goes again once on the best model
        # the account CAN run -- not handed to the next agent, and not counted
        # as the account being out of usage.
        res = Result(Outcome.UNAVAILABLE)
        refused = ""
        for attempt in range(2):
            pick = self._pick(task)
            if pick.get("note"):
                await emit({"k": "note", "text": pick["note"]})
            await emit({"k": "model", "agent": "claude", "slot": self.slot,
                        **{k: pick.get(k) for k in ("model", "label", "effort", "auto", "why")}})
            res, refused = await self._run_once(exe, task, pick, emit=emit, cancel=cancel)
            if not refused:
                return res
            label = pick.get("label") or "That model"
            if refused == "credits":
                if pick.get("model"):
                    models.note_credit_refusal("claude", self.slot, pick["model"])
                why = (f"{label} runs on usage credits for this account, and they are off.")
            else:
                need = refused.split(":", 1)[1]
                if pick.get("model"):
                    models.note_cli_min(pick["model"], need)
                why = (f"{label} needs Claude Code {need} or newer; this PC has "
                       f"{models.claude_cli_version() or 'an older one'}. Update it from the "
                       "Claude sheet (MAGI also does it by itself when idle).")
            if self.model or attempt:
                break
            await emit({"k": "note", "text": why + " Trying again with the best model it can run."})
        return Result(Outcome.UNAVAILABLE, text=res.text, detail=why,
                      session_id=res.session_id, tools_used=res.tools_used)

    async def _run_once(self, exe: str, task: Task, pick: dict, *, emit: EventFn,
                        cancel: asyncio.Event) -> tuple[Result, str]:
        """One CLI run. The second value is "" normally, "credits" when the
        model needs usage credits, "cli:<version>" when this Claude Code is
        too old for it -- the two refusals run() retries once."""
        resume = task.resume_for(self.id)
        prompt = task.prompt_for(self.id, frame=write_frame(task), refs_how=refs_how(task),
                                 writes_how=writes_how(task))
        if task.mode != Mode.WRITE and task.shell and not task.resume_for(self.id):
            # Track W2: Read mode has no write frame to carry it.
            prompt = shell_how(task).strip() + "\n\n---\n\n" + prompt
        images = task.images_for(self.id)
        try:
            s = Stream(build_argv(exe, task, pick.get("model"), pick.get("effort"), resume),
                       cwd=task.root, env=env_for_task(self.slot, task),
                       stdin_text=stdin_for(prompt, images), keep_stdin=True)
        except OSError as exc:
            return Result(Outcome.UNAVAILABLE, detail=f"Could not start Claude Code: {exc}"), ""

        result: dict[str, Any] | None = None
        session = ""
        tools: list[str] = []
        texts: list[str] = []
        limited_at: float | None = None
        credits_required = False
        capped: list[str] = []          # the sentence, once a cap trips
        p = models.prefs()
        steer = task.steer
        if steer is not None:
            steer.go_live()
        # User messages written (the prompt is the first) and taken (echoed).
        written, taken = 1, 0
        interrupts = 0
        turns = 0
        grace: asyncio.TimerHandle | None = None

        def trip(why: str) -> None:
            if not capped:
                capped.append(why)
                s.kill()
        watch = asyncio.ensure_future(models.cap_watch("claude", self.slot, trip))

        async def send_queued() -> bool:
            """Write what you typed as the next user message. True if any."""
            nonlocal written
            msgs = steer.deliver() if steer is not None else []
            if not msgs:
                return False
            s.write_line(stdin_for(steer_text(msgs)))
            written += 1
            task.added += [m for m in msgs if m not in task.added]
            await emit({"k": "note", "text": f"{self.label} takes your message "
                        + ("at its next step." if len(msgs) == 1 else
                           f"s ({len(msgs)}) at its next step.")})
            return True

        try:
            async for raw in s.lines(cancel, steer.wake if steer is not None else None):
                if raw is WAKE:
                    if steer is not None and steer.now.is_set() and result is None:
                        # Interrupt now: the turn ends at once, and the
                        # queued message starts the next one (at `result`).
                        steer.now.clear()
                        interrupts += 1
                        s.write_line(interrupt_line(interrupts))
                        await emit({"k": "note", "text": f"Interrupting {self.label}…"})
                    continue
                ev = parse_line(raw)
                if not ev:
                    continue
                k = ev["k"]
                if k == "echo":
                    taken += 1
                    if taken >= written and grace is not None:
                        grace.cancel()
                        grace = None
                    continue
                if k == "init":
                    session = ev["session_id"]
                    await emit({"k": "note", "text": f"Claude ({ev['model']}) is "
                                + ("editing a sandbox copy of the workspace."
                                   if task.mode == Mode.WRITE else "reading the workspace.")})
                elif k == "denied":
                    await emit(ev)
                elif k == "ratelimit":
                    for win, w in (ev["windows"] or {}).items():
                        util = float(w.get("utilization") or 0)
                        limits.note_usage("claude", self.slot, win, util, w.get("resetsAt"))
                        await emit({"k": "usage", "agent": "claude", "slot": self.slot,
                                    "window": win, "utilization": w.get("utilization"),
                                    "resets_at": w.get("resetsAt")})
                        cap = models.cap_crossed("claude", win, util, p)
                        if cap:
                            trip(f"Stopped at your {cap}% cap on the "
                                 f"{models.window_label(win)} limit ({round(util * 100)}% used)")
                    if ev.get("error_code") == "credits_required":
                        # THIS model needs credits -- the account is fine.
                        credits_required = True
                    elif ev["status"] and not str(ev["status"]).startswith("allowed"):
                        # "allowed" and "allowed_warning" keep going; anything
                        # else is the wall, remembered with the CLI's reset time.
                        limited_at = ev["resets_at"]
                elif k == "batch":
                    result = None
                    for e in ev["events"]:
                        if e["k"] == "tool":
                            tools.append(e["name"])
                        elif e["k"] == "text":
                            texts.append(e["text"])
                        await emit(e)
                    if any(e["k"] == "tool" for e in ev["events"]):
                        # A tool is about to run: the CLI folds a message
                        # written now into this same turn, after the tool.
                        await send_queued()
                elif k == "result":
                    result = ev
                    turns += ev.get("turns") or 0
                    # A turn ended. Typed meanwhile, or interrupted for: the
                    # next turn, same process. Written but not yet taken: the
                    # CLI runs it itself. Otherwise the run is over. A turn
                    # that FAILED (a limit, an error) takes nothing more: what
                    # is queued stays queued for whoever the chain asks next.
                    goes_on = ev["ok"] or (interrupts and ev["subtype"] == "error_during_execution")
                    if not (goes_on and await send_queued()):
                        if taken >= written or not goes_on:
                            s.close_stdin()
                        elif grace is None:
                            # Written, never echoed: do not wait forever for
                            # a turn the CLI may never start.
                            grace = asyncio.get_running_loop().call_later(
                                ECHO_GRACE_S, s.close_stdin)
        finally:
            watch.cancel()
            if grace is not None:
                grace.cancel()
        if result is not None:
            result = {**result, "turns": turns or result["turns"]}
            if interrupts and not result["ok"] and not result["text"] \
                    and result.get("subtype") == "error_during_execution":
                # Interrupted, and the message was removed before it went
                # in: what it had said is the answer, not an error.
                result = {**result, "ok": True, "text": texts[-1] if texts else ""}

        if cancel.is_set():
            # Halt -- or an interrupt for a message (the chain tells them
            # apart). What it had said is kept for the continuation.
            await reap(s)
            return Result(Outcome.CANCELLED, text="\n".join(texts).strip(),
                          session_id=session, tools_used=tools), ""

        code = await s.wait()
        tail = "\n".join(s.stderr_tail)

        if resume and _MISS.search("\n".join((result or {}).get("errors") or []) + "\n" + tail):
            return Result(Outcome.RESUME_MISS, detail="Claude Code no longer has that "
                          "session.", tools_used=tools), ""

        if s.stalled:
            # The watchdog ended it (_proc.STALL_S). Not the task's fault and
            # not the account's: handed on, with what it had said so far.
            await emit({"k": "note", "text": f"Claude {s.stalled} — stopped it."})
            return Result(Outcome.UNAVAILABLE, text="\n".join(texts).strip(),
                          detail=f"Claude Code {s.stalled}.",
                          session_id=session, tools_used=tools), ""

        if capped:
            # Handed on like a limit, but nothing is remembered as one: the
            # cap is yours, and changing it takes effect on the next task.
            return Result(Outcome.LIMITED, detail=capped[0], session_id=session,
                          tools_used=tools, text=(result or {}).get("text", "")), ""
        said = (result or {}).get("text", "") + "\n" + "\n".join(texts) + "\n" + tail
        old = _TOO_OLD.search(said)
        if old:
            return Result(Outcome.UNAVAILABLE, text=(result or {}).get("text", ""),
                          session_id=session, tools_used=tools), "cli:" + old.group(1)
        if credits_required or _CREDITS.search((result or {}).get("text", "")):
            return Result(Outcome.UNAVAILABLE, text=(result or {}).get("text", ""),
                          session_id=session, tools_used=tools), "credits"
        if limited_at is not None:
            until = limits.mark("claude", self.slot, limited_at, "rate_limit_event")
            return Result(Outcome.LIMITED, detail="Claude's usage limit was reached.",
                          resets_at=until, session_id=session, tools_used=tools), ""
        if result is None:
            outcome = classify_failure(tail, None)
            if outcome == Outcome.TASK_FAILED:
                outcome = Outcome.UNAVAILABLE   # died before producing anything
            if outcome == Outcome.LIMITED:
                limits.mark("claude", self.slot, None, "stderr")
            return Result(outcome, detail=(tail[-600:] or f"exited {code} with no result"),
                          session_id=session, tools_used=tools), ""
        if result["ok"]:
            limits.clear("claude", self.slot)
            cr = models.credits("claude", self.slot)
            if pick.get("model") and not cr.get("enabled"):
                # It ran with credits off, so it does not need them here.
                models.note_gated("claude", self.slot, pick["model"], False)
            return Result(Outcome.OK, text=result["text"], session_id=session,
                          turns=result["turns"], tools_used=tools), ""
        outcome = classify_failure(result["text"] + "\n" + tail, result.get("api_status"))
        if outcome == Outcome.LIMITED:
            limits.mark("claude", self.slot, None, "result")
        return Result(outcome, text=result["text"], detail=result["text"][:600],
                      session_id=session, turns=result["turns"], tools_used=tools), ""


def models_when(ts: float) -> str:
    """"15:40" today, "Oct 1" further out."""
    if ts - time.time() > 20 * 3600:
        return time.strftime("%b %d", time.localtime(ts)).replace(" 0", " ")
    return time.strftime("%H:%M", time.localtime(ts))
