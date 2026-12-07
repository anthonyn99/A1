"""FastAPI app: REST for commands, SSE for progress.

SSE rather than WebSocket because the traffic is strictly server->client
progress; SSE reconnects on its own and can be debugged with curl.

A council run takes minutes, far longer than a sane HTTP timeout, so POST /runs
starts a background task and returns immediately. Progress arrives on
GET /runs/{id}/stream, and everything lands in SQLite so a browser reload can
recover a run that is already in flight.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from . import accounts as accounts_mod
from . import ident
from .power import KEEP_AWAKE
from .db import Database
from .engine import brainstorm as brainstorm_engine
from .engine import refine as refine_engine
from .engine import session as session_mod
from .engine import studio as studio_engine
from .engine import units
from .engine import usage
from . import agent_guard
from .engine.orchestrator import Orchestrator, required_members
from .errors import explain
from .providers import gemini_api
from .providers.base import ProviderEvent, RunContext
from . import proc
from . import selfupdate
from .fanout import Broadcast
from .providers.registry import build_provider, build_providers
from .settings import (
    ROOT,
    active_profile,
    api_token,
    data_dir,
    load_settings,
)

settings = load_settings()
db = Database(settings.db_path)

# run_id -> live state for streaming clients
_runs: dict[str, dict] = {}

# job_id -> live state for a Studio artifact generation. Keyed separately from
# _runs (by job_id, not run_id) because one run can have several Studio
# artifacts generating at once.
_studio_jobs: dict[str, dict] = {}
# The engine code this process was started from (selfupdate.code_rev). The
# watchdog compares it with the checkout and restarts a stale engine.
CODE_REV = selfupdate.code_rev()

# job_id -> live state for one brainstorm round or finalise. Keyed by job
# rather than session for the same reason as Studio: the stream belongs to the
# work, not to the thing the work is about.
_brainstorm_jobs: dict[str, dict] = {}

# Uploads are staged to disk per run and handed to each provider as a real
# file path -- Playwright's set_input_files needs one, and streaming an
# UploadFile straight into the browser call would mean re-reading it once per
# provider (the same file goes to every council member).
# Looked up when used, never at import: the module is imported before
# --profile is applied, so an import-time path was TONY's for every engine
# -- a veda engine wrote its tunnel record over his (found 2026-09-24).
def _uploads() -> Path:
    return data_dir() / "uploads"

# Keeps the on-disk name predictable and shell/path safe without touching the
# user-visible name shown in the composer, which is stored separately.
_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


def _stage_upload_name(original: str) -> str:
    stem = _SAFE_NAME.sub("_", original)[:120] or "file"
    return f"{uuid.uuid4().hex[:8]}-{stem}"


@asynccontextmanager
async def lifespan(app: FastAPI):
    await db.init()
    # Auto commit + push on for every existing project, once (db.py).
    try:
        await db.auto_commit_everywhere_once()
    except Exception:
        pass
    # A Studio job lives in this process's memory. One still "pending" in the
    # database at startup belonged to a previous process and will never finish;
    # left alone, its card spun for ever (one from 2026-09-10 still was).
    await db.fail_orphaned_studio_artifacts()
    # Same for Code Mode's write sandboxes: a worktree in %TEMP% left by a
    # task that died with the previous process. Nothing can be using it --
    # tasks live in memory -- so it is removed, and its repository forgets it.
    try:
        from .code import sandbox as _sandbox
        await asyncio.get_running_loop().run_in_executor(
            None, _sandbox.sweep, active_profile())
        # Track W2: the agents' shell scratch folders, the same way.
        from .code import shell as _shell
        await asyncio.get_running_loop().run_in_executor(None, _shell.sweep)
    except Exception:
        pass
    # The A1 self-cleanup's disk items (cleanup-rules.json): old failure
    # screenshots, dead logs, half-written files. The watchdog repeats it daily.
    if not os.environ.get("PYTEST_CURRENT_TEST"):
        try:
            from . import sweep as _sweep
            await asyncio.get_running_loop().run_in_executor(None, lambda: _sweep.run(force=True))
        except Exception:
            pass
    # Holds the machine awake while MAGI runs, but only on mains power -- see
    # power.py. Started here so it covers `magi serve` and `magi cloud` alike.
    KEEP_AWAKE.start()
    # Measure the unit profiles now, in a thread, so the first page load after
    # a restart finds the sizes cached (accounts.SIZE_TTL_S) instead of
    # waiting ~6 s for them.
    if not os.environ.get("PYTEST_CURRENT_TEST"):
        asyncio.create_task(asyncio.to_thread(accounts_mod.listing, settings))
    # Keeps Claude Code and Codex current, only while nothing is running
    # (magi/code/agents/updates.py; on unless turned off in the model sheet).
    auto_update = None
    if not os.environ.get("PYTEST_CURRENT_TEST") and not os.environ.get("MAGI_NO_AUTO_UPDATE"):
        from .code.agents import updates as _updates
        auto_update = asyncio.create_task(_updates.auto_loop())
    # Daily kickstarts on each profile's signed-in Code Mode accounts.
    kicks = []
    if not os.environ.get("PYTEST_CURRENT_TEST") and not os.environ.get("MAGI_NO_KICKSTART"):
        from .engine import kickstart as _kickstart
        kicks = [asyncio.create_task(_kickstart.auto_loop(agent)) for agent in _kickstart.AGENTS]
    # Claude and Codex reset times -> this profile's TaskHub.
    resets = []
    if not os.environ.get("PYTEST_CURRENT_TEST") and not os.environ.get("MAGI_NO_RESETS_PUSH"):
        from .engine import claude_resets as _resets
        resets = [asyncio.create_task(_resets.auto_loop(agent)) for agent in _resets.AGENTS]
    # TradeHub's standing prompts -- today's market movers after the close and
    # next week's catalysts on Saturday -- run on schedule and posted to
    # TradeHub's Debrief (engine/autoprompts.py). Tony's engine only.
    autop = None
    if not os.environ.get("PYTEST_CURRENT_TEST") and not os.environ.get("MAGI_NO_AUTOPROMPTS"):
        from .engine import autoprompts as _autop
        autop = asyncio.create_task(_autop.auto_loop(**_autoprompt_engine()))
    # Claude (free)'s message cap, watched without a tap (engine/limit_watch.py).
    capwatch = None
    if not os.environ.get("PYTEST_CURRENT_TEST") and not os.environ.get("MAGI_NO_LIMIT_WATCH"):
        from .engine import limit_watch as _limit_watch
        capwatch = asyncio.create_task(_limit_watch.auto_loop(settings, build_providers))
    # Every unit's model list (and Code Mode's Claude and Codex catalogs),
    # re-read Monday 4 AM local, or at the first moment after (engine/model_refresh.py).
    modelref = None
    if not os.environ.get("PYTEST_CURRENT_TEST") and not os.environ.get("MAGI_NO_MODEL_REFRESH"):
        from .engine import model_refresh as _model_refresh
        modelref = asyncio.create_task(_model_refresh.auto_loop(settings, build_providers))
    try:
        yield
    finally:
        if modelref:
            modelref.cancel()
        if capwatch:
            capwatch.cancel()
        if auto_update:
            auto_update.cancel()
        for task in kicks:
            task.cancel()
        for task in resets:
            task.cancel()
        if autop:
            autop.cancel()
        KEEP_AWAKE.stop()


# No /docs, /redoc or /openapi.json. They live outside /api/, so the token
# gate never covered them: over the tunnel they handed anyone a map of every
# endpoint that drives the signed-in accounts (found in the Phase 14 sweep).
app = FastAPI(title="MAGI", lifespan=lifespan,
              docs_url=None, redoc_url=None, openapi_url=None)


# Where magi.html is served from. A1 is a GitHub Pages repo, so this is the
# one hosted origin that exists -- unlike the Firebase project this replaced,
# it never changes, which is why it can be a constant instead of a build-time
# variable.
#
# "null" (a file:// page) used to be allowed too. It is NOT a file-only origin:
# any website can make one with a sandboxed iframe, and with loopback needing
# no token that page could drive the whole engine from Tony's browser (Phase 14
# sweep). Open http://127.0.0.1:8000/ instead -- the engine serves the working
# copy of magi.html there -- or set MAGI_ALLOWED_ORIGINS=null on purpose.
PAGES_ORIGIN = "https://anthonyn99.github.io"


def _allowed_origins() -> list[str]:
    """Origins permitted to call this API.

    Deliberately NOT "*": these endpoints launch browsers holding live logins,
    and a wildcard with credentials is rejected by browsers anyway. Extra
    origins can be added through MAGI_ALLOWED_ORIGINS (comma separated) without
    editing code.
    """
    origins = [PAGES_ORIGIN]
    extra = os.environ.get("MAGI_ALLOWED_ORIGINS", "")
    origins += [o.strip().rstrip("/") for o in extra.split(",") if o.strip()]
    return origins


def _required_token() -> str:
    """Shared secret required on every API call, or "" to disable the gate.

    This exists because a quick tunnel (trycloudflare.com) CANNOT sit behind
    Cloudflare Access -- Access binds to a hostname on a zone you own, and a
    quick tunnel's hostname belongs to Cloudflare. Without this the tunnel URL
    is the only secret protecting endpoints that drive live logged-in accounts,
    and URLs leak: proxies, extensions, history, screenshots.

    Unset (the default) the gate is OFF, so local use over 127.0.0.1 is
    unchanged. Set MAGI_API_TOKEN on any machine exposing a tunnel.
    """
    return api_token()


def _arrived_over_the_tunnel(request: Request) -> bool:
    """Did this request come in from the internet, or from this machine?

    The token exists to protect the TUNNEL. uvicorn binds 127.0.0.1, so a
    request that did not come through cloudflared came from a process already
    on this PC -- and demanding a shared secret to talk to a server running on
    your own machine, from a page that same server just handed you, is friction
    with nothing behind it. That is exactly what happened once MAGI_API_TOKEN
    was set: `GET /` returned the console and every `GET /api/*` it made came
    back 401.

    Client IP cannot answer this. cloudflared proxies to 127.0.0.1, so tunnel
    traffic arrives from the same address local traffic does.

    So two independent signals, and EITHER one means "treat it as remote":

      · Cloudflare's own proxy headers (CF-Ray, CF-Connecting-IP), which
        cloudflared attaches to everything it forwards;
      · a Host header that is not a loopback literal -- a browser sends the
        hostname it dialled, so a tunnel request carries
        <name>.trycloudflare.com.

    Failing CLOSED is the point of using both: the gate drops only when the
    request looks local by both measures at once, so one of them changing
    behaviour cannot silently open the API.
    """
    if request.headers.get("cf-ray") or request.headers.get("cf-connecting-ip"):
        return True
    raw = (request.headers.get("host") or "").strip().lower()
    # IPv6 literals are bracketed -- "[::1]:8000" -- so the port cannot just be
    # split off at the first colon. Chrome really does dial ::1 for localhost,
    # so getting this wrong locks the console out of its own backend on exactly
    # the machine it is running on.
    if raw.startswith("["):
        host = raw[1 : raw.index("]")] if "]" in raw else raw[1:]
    else:
        host = raw.split(":")[0]
    return host not in ("127.0.0.1", "localhost", "::1")


_ORIGINS = set(_allowed_origins())


def _foreign_origin(request: Request) -> bool:
    """A browser page from somewhere else is asking. Browsers always attach
    Origin to a cross-origin fetch and to any POST, and a page cannot forge it,
    so this stops cross-site requests the CORS headers alone never did: a
    "simple" POST is SENT before CORS has a say -- only its answer is hidden.

    Same-origin is fine (the console the engine serves itself, locally or
    over the tunnel). DNS rebinding does not slip through that: the rebound
    Host is not loopback, so the token gate below still applies."""
    origin = (request.headers.get("origin") or "").rstrip("/")
    if not origin or origin in _ORIGINS:
        return False
    host = (request.headers.get("host") or "").lower()
    return origin.lower() not in (f"http://{host}", f"https://{host}")


@app.middleware("http")
async def _require_token(request: Request, call_next):
    if request.url.path.startswith("/api/") and request.method != "OPTIONS":
        if _foreign_origin(request):
            return JSONResponse({"detail": "origin not allowed"}, status_code=403)
        if not _arrived_over_the_tunnel(request):
            client = request.client
            server = request.scope.get("server") or (None, None)
            refused, why = agent_guard.decide(request.method, request.url.path,
                                              client.port if client else None, server[1])
            if refused:
                # A refusal is a security event: on record, never silent.
                print(f"[agent_guard] 403 {request.method} {request.url.path}: {why}",
                      file=sys.stderr, flush=True)
                return JSONResponse({"detail": "not from a coding agent's process"},
                                    status_code=403)
    token = _required_token()
    if _arrived_over_the_tunnel(request):
        # CORS preflight carries no custom headers by design -- rejecting it
        # would break every cross-origin call before the real request is sent.
        if request.method != "OPTIONS" and request.url.path.startswith("/api/"):
            # Fail CLOSED (security pass 2026-12-07): a tunnel with no token set
            # used to leave the whole API -- live accounts, coding agents with a
            # shell -- open to anyone holding the URL. Local use is unaffected.
            if not token:
                return JSONResponse({"detail": "the tunnel is closed until MAGI_API_TOKEN is set"},
                                    status_code=503)
            sent = request.headers.get("X-MAGI-Token") or request.query_params.get("token", "")
            # compare_digest avoids leaking the token's length/prefix through
            # response timing.
            if not secrets.compare_digest(sent, token):
                return JSONResponse({"detail": "unauthorized"}, status_code=401)
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    # Cloudflare Access authenticates via a cookie, which the browser only
    # sends cross-origin when credentials are allowed on both ends.
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # Private Network Access. magi.html on GitHub Pages is a PUBLIC origin
    # reaching a PRIVATE one (127.0.0.1), and Chrome sends a preflight carrying
    # Access-Control-Request-Private-Network for that. Starlette REJECTS such a
    # preflight with 400 unless this is on -- verified: the same preflight
    # returns 200 without that header and 400 with it -- so the hosted page
    # could never reach the engine even sitting at the PC.
    #
    # This is the real mechanism; the hand-rolled response header that used to
    # live in _require_token never ran, because CORSMiddleware is the outermost
    # layer and answers OPTIONS itself without calling anything inside it.
    allow_private_network=True,
)


# Code Mode. Mounted after the middleware above, so its routes are gated by
# the same token and the same CORS allow-list as everything else -- a router
# added before them would be reachable without either.
#
# Imported here rather than at the top of the file: routes.py reads app.py's
# `db`, so a top-level import would be circular.
from .code.routes import router as code_router  # noqa: E402

app.include_router(code_router)


@app.get("/api/health")
async def health():
    # Reports the live pacing settings so "is it actually running in parallel?"
    # can be answered without reading logs or guessing.
    return {
        "ok": True,
        # Which engine process this is. A tunnel is adopted across restarts
        # only when this proves the hostname reaches THIS process (tunnel.py).
        "instance": ident.INSTANCE,
        "started_at": ident.STARTED_AT,
        # Whose engine this is. The console refuses to talk to an engine
        # belonging to a profile other than the one it is showing -- without
        # this it would happily list the other person's signed-in accounts.
        "profile": active_profile(),
        # Stable across restarts, unlike `instance`, so a console can name
        # this engine in a list and mean the same machine tomorrow.
        "engine": ident.engine_identity(),
        "code_rev": CODE_REV,
        # What this engine can do that an older one cannot, so the console
        # can offer it or say "update the engine". Track F: follow-ups carry
        # the conversation; notes can be added to a run in flight.
        # `note_edit`: a note can be edited or removed until synthesis;
        # `note_interrupt`: POST /api/runs/{id}/interrupt re-asks the members
        # still answering with the notes.
        "features": ["followup", "steer", "note_edit", "note_interrupt"],
        "power": KEEP_AWAKE.state(),
        "providers": settings.enabled_site_ids(),
        "pacing": {
            "mode": settings.pacing.mode,
            "max_concurrency": settings.pacing.max_concurrency,
            "paste_threshold": settings.pacing.paste_threshold,
        },
    }


@app.get("/api/token")
async def link_token(request: Request):
    """Hand the API token to a caller that is already on this machine.

    This closes the last manual step in MAGI. The token gates the tunnel, and
    magi-link keys its records by the token's HASH -- so a phone without the
    secret cannot even ask where the engine is. It showed "Engine offline -- no
    API token set" while everything else about it worked, and the cure was
    typing a long random string on a phone keyboard.

    The console at the desk can now learn the token from the engine itself and
    publish it to Firestore, where the phone reads it. Nobody types anything.

    THIS ADDS NO EXPOSURE, and that is the only reason it exists:

      · It refuses anything that arrived through cloudflared, by the same
        two-signal test that gates every other endpoint -- so the token is
        never served over the very tunnel it protects.
      · What remains is loopback, from a browser, on an origin in the CORS
        allowlist. Anything that can reach here can already POST /api/runs and
        drive four logged-in paid accounts, which is strictly worse than
        reading a string that authorises exactly that.

    Returns 404, not 403, over the tunnel: an endpoint that answers
    "unauthorised" advertises that it is worth attacking.
    """
    if _arrived_over_the_tunnel(request):
        raise HTTPException(404, "not found")
    return {"token": _required_token()}


@app.post("/api/power")
async def set_power(request: Request, keep_awake: bool = True):
    """Turn the keep-awake hold on or off, from the machine it applies to.

    Local only, by the same test as /api/restart: whether someone else's PC
    stays awake is not the internet's business.
    """
    if _arrived_over_the_tunnel(request):
        raise HTTPException(404, "not found")
    KEEP_AWAKE.set_enabled(keep_awake)
    return KEEP_AWAKE.state()


@app.post("/api/restart")
async def restart_engine(request: Request, force: bool = False):
    """Restart the engine from the console, on the machine it runs on.

    The engine loads its Python at import, so every fix under magi/ is inert
    until it restarts -- and the restart was a thing to be done by hand, at the
    PC, with Task Manager. This is the same act, from the panel that already
    tells you whether MAGI is running on this device.

    Local only, by the same two-signal test as /api/token, and 404 rather than
    403 over the tunnel: a button that restarts the machine's engine is not
    something to expose to the internet, and an endpoint that answers
    "unauthorised" advertises that it is worth attacking.

    Refuses while work is in flight unless forced -- a restart mid-run loses
    the run and leaves its browsers orphaned.

    Nothing is killed: a detached restarter waits for this process to exit and
    for the port to come free, then starts the engine again (see restarter.py).
    """
    if _arrived_over_the_tunnel(request):
        raise HTTPException(404, "not found")

    runs_live = [r for r, st in _runs.items() if not st.get("done")]
    cards_live = [j for j, st in _studio_jobs.items() if not st.get("done")]
    # A Code Mode task is a CLI agent mid-run: a restart kills it with no
    # way to resume, and the task is in memory like a council run is.
    from .code import tasks as _code_tasks
    code_live = _code_tasks.running()
    # A brainstorm round and a sign-in are just as live, and the automatic
    # updater asks here too -- it must never cut one off.
    bs_live = [j for j, st in _brainstorm_jobs.items() if not st.get("done")]
    login_live = [s for s, j in _logins.items() if j.state in ("opening", "waiting")]
    if (runs_live or cards_live or code_live or bs_live or login_live) and not force:
        what = []
        if runs_live:
            what.append(f"{len(runs_live)} deliberation{'s' if len(runs_live) > 1 else ''}")
        if cards_live:
            what.append(f"{len(cards_live)} Studio card{'s' if len(cards_live) > 1 else ''}")
        if code_live:
            what.append(f"{len(code_live)} Code Mode task{'s' if len(code_live) > 1 else ''}")
        if bs_live:
            what.append("a brainstorm round")
        if login_live:
            what.append("a sign-in")
        raise HTTPException(409, f"{' and '.join(what)} still running.")

    # Detached AND in its own process group, so it is not a child this process
    # can take down with it, and NO_WINDOW so nothing flashes (see magi.proc).
    proc.popen(
        [sys.executable, "-m", "magi.restarter", str(os.getpid()),
         str(ident.engine_identity().get("port") or 8000), str(ROOT.parent), active_profile()],
        cwd=str(ROOT.parent),
        creationflags=getattr(subprocess, "DETACHED_PROCESS", 0)
        | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        | proc.NO_WINDOW,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )

    async def bye() -> None:
        # Long enough for this response to reach the browser; the console is
        # already polling for the engine to come back.
        await asyncio.sleep(0.4)
        os._exit(0)

    asyncio.create_task(bye())
    return {"ok": True, "restarting": True, "pid": os.getpid()}


@app.get("/api/providers")
async def list_providers():
    return [
        {
            "id": s.id,
            "display_name": s.display_name,
            "accent": s.accent,
            "enabled": settings.enabled.get(s.id, True),
            "url": s.url,
        }
        for s in settings.sites.values()
    ]


# Kept small: these are typed/pasted into a chat composer's own upload
# control, which is itself sized for a few reference files, not bulk transfer.
MAX_ATTACHMENTS = 8
MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024


async def _stage_uploads(files, into: Path) -> list[Path]:
    """Write uploads to disk and hand back the paths, in order.

    Extracted so a brainstorm session stages files exactly as a council run
    does -- same size cap, same name sanitising. Two copies of this would be
    two places for the cap to drift out of agreement with the error message
    that quotes it.
    """
    out: list[Path] = []
    if not files:
        return out
    into.mkdir(parents=True, exist_ok=True)
    for f in files:
        data = await f.read()
        if len(data) > MAX_ATTACHMENT_BYTES:
            raise HTTPException(
                400,
                f"{f.filename} exceeds the {MAX_ATTACHMENT_BYTES // (1024*1024)}MB limit",
            )
        dest = into / _stage_upload_name(f.filename or "file")
        dest.write_bytes(data)
        out.append(dest)
    return out


def _live_twin(
    question: str, provider_ids: list[str], session: str = ""
) -> str | None:
    """A run still going with this exact question, units and session.

    The session is part of the key (Track F): "why?" asked as a follow-up in
    two different conversations is two runs, not a double-send. A first turn
    carries no session, so a doubled first turn still matches.
    """
    want = set(provider_ids)
    for rid, st in _runs.items():
        if st.get("done") or st["cancel"].is_set():
            continue
        if (
            st.get("question") == question
            and set(st["providers"]) == want
            and st.get("session_in", "") == session
        ):
            return rid
    return None


@app.post("/api/runs")
async def create_run(
    question: str = Form(...),
    providers: str = Form(""),
    files: list[UploadFile] = File(default=[]),
    session: str = Form(""),
    turn: int = Form(0),
    context: str = Form(""),
):
    q = question.strip()
    if not q:
        raise HTTPException(400, "question is required")
    provider_ids = [p for p in providers.split(",") if p] or None

    # Track F: a follow-up names its session and carries the turns before it
    # (the console holds the thread; engine/session.py builds the block).
    session = session.strip()
    if session and not session_mod.valid_session_id(session):
        raise HTTPException(400, "session must be 1-64 letters, digits, _ or -")
    try:
        context_turns = session_mod.parse_context(context)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None

    if len(files) > MAX_ATTACHMENTS:
        raise HTTPException(400, f"at most {MAX_ATTACHMENTS} attachments per question")

    # Re-read config on every run. Without this, a server started before a
    # config edit keeps serving the old settings until it is restarted -- which
    # looks exactly like the change not working (e.g. "it's still sequential"
    # when parallel is already configured). Selector fixes benefit too: edit
    # selectors.yaml and the next run picks it up.
    global settings
    try:
        st = load_settings()
        _apply_chairman_override(st)
        settings = st
    except Exception:
        pass  # keep the last good config rather than failing the run

    providers = build_providers(settings, provider_ids)

    # The same question to the same units while that run is still going is a
    # double-send, never a second council: on 2026-09-22 one morning launch
    # produced two runs 50s apart. The second queued behind the first on every
    # profile (ChatGPT took six minutes), spent Grok's free allowance so it
    # came back rate-limited for 7h30m, and split the console between two
    # runs. Whatever sent it -- a second tab, a re-press after a dropped
    # stream -- it is handed the run already in flight instead.
    same = _live_twin(q, [p.id for p in providers], session) if not files else None
    if same:
        return {"run_id": same, "joined": True, **_session_of(_runs[same])}

    run_id = uuid.uuid4().hex[:12]
    # Turn 1 of a session is its first run: the session id IS that run id,
    # so every existing mark keyed by run id keeps meaning the same thing.
    session_id = session or run_id
    turn_no = turn if turn > 0 else len(context_turns) + 1

    # Resolved HERE, once, rather than per provider: every member of one
    # deliberation should be asked under the same conditions, and the console
    # needs to be told which model the run is going out under before the first
    # answer comes back.
    # Stage attachments under this run's own directory so concurrent runs
    # never share a name, and so the whole set can be discarded together once
    # every provider has read them.
    staged_paths = await _stage_uploads(files, _uploads() / run_id)

    state = {
        "queue": Broadcast(),
        "cancel": asyncio.Event(),
        "done": False,
        "question": q,
        "session_in": session,
        "session": session_id,
        "turn": turn_no,
        "steer": session_mod.Steer(),
        # Every note in arrival order, for a stream that attaches late.
        "notes": [],
        "providers": {
            p.id: {
                "id": p.id,
                "display_name": p.display_name,
                "accent": p.accent,
                "state": "queued",
                "text": "",
                "chars": 0,
            }
            for p in providers
        },
        "result": None,
    }
    _runs[run_id] = state

    async def on_event(ev: ProviderEvent) -> None:
        prov = state["providers"].get(ev.provider_id)
        if ev.synthesis and active_profile() == "tony":
            state["chair"] = prov["display_name"] if prov else ev.provider_id
            await state["queue"].put({"type": "synthesis", "provider_id": ev.provider_id})
            return
        if prov is not None:
            prov["state"] = str(ev.state)
            if ev.partial_text:
                prov["text"] = ev.partial_text
                prov["chars"] = ev.chars
            # Phase U2: kept on the provider so a reload's `init` replays it.
            if ev.model:
                prov["model"] = ev.model
                prov["model_fallback"] = ev.model_fallback
        await state["queue"].put(
            {
                "type": "state",
                "provider_id": ev.provider_id,
                "state": str(ev.state),
                "chars": ev.chars,
                "text": ev.partial_text,
                "message": ev.message,
                "model": ev.model,
                "model_fallback": ev.model_fallback,
            }
        )

    async def work() -> None:
        try:
            result = await Orchestrator(settings, db).run(
                q, providers, run_id=run_id,
                on_event=on_event, cancel=state["cancel"],
                attachments=staged_paths,
                context=context_turns, session_id=session_id, turn=turn_no,
                steer=state["steer"],
            )
            payload = {
                "type": "done",
                "run_id": run_id,
                "responded": result["responded"],
                "total": result["total"],
                "chairman": result["chairman"],
                "chairman_model": result.get("chairman_model", ""),
                "chairman_model_fallback": result.get("chairman_model_fallback", ""),
                "verdict": result["verdict"],
                "synthesis_ok": result["synthesis_ok"],
                "synthesis_error": result["synthesis_error"],
                "status": result["status"],
                "total_ms": result["total_ms"],
                "degraded": result["degraded"],
                "session_id": result["session_id"],
                "turn": result["turn"],
                "notes": result["notes"],
                "followup_notes": result["followup_notes"],
                "unapplied_notes": result["unapplied_notes"],
                "answers": [
                    {
                        "provider_id": a.provider_id,
                        "display_name": a.display_name,
                        "ok": a.ok,
                        "text": a.text,
                        "failure": str(a.failure) if a.failure else None,
                        "failure_cause": explain(a.failure)[0] if a.failure else None,
                        "failure_remedy": explain(a.failure)[1] if a.failure else None,
                        "error_detail": a.error_detail,
                        "degraded": a.degraded,
                        "degraded_reason": a.degraded_reason,
                        "low_confidence": a.low_confidence,
                        "latency_ms": a.latency_ms,
                        "chars": a.chars,
                        "completion_reason": a.completion_reason,
                        "model": a.model,
                        "model_fallback": a.model_fallback,
                    }
                    for a in result["answers"]
                ],
            }
            state["result"] = payload
            await state["queue"].put(payload)
        except Exception as e:  # noqa: BLE001
            await state["queue"].put(
                {"type": "error", "message": f"{type(e).__name__}: {e}"}
            )
        finally:
            state["steer"].finish()
            state["done"] = True
            await state["queue"].put({"type": "__eof__"})
            # Every provider has either read these or failed trying; nothing
            # downstream needs the staged copies past this point.
            if staged_paths:
                shutil.rmtree(_uploads() / run_id, ignore_errors=True)

    asyncio.create_task(work())
    # The pick travels with the run id so the console can name the model
    # before the first answer lands -- and can show WHY, which is the only
    # thing that makes an automatic choice arguable rather than mysterious.
    return {"run_id": run_id, **_session_of(state)}


def _session_of(state: dict) -> dict:
    return {"session_id": state.get("session"), "turn": state.get("turn")}


@app.post("/api/runs/{run_id}/note")
async def add_run_note(run_id: str, request: Request):
    """A message typed while the run is going (Track F).

    Before synthesis starts it goes to the chairman, who applies it to the
    verdict; after, it is held and comes back in `done.followup_notes` for
    the console to send as the next follow-up. A note to a run that has
    already ended answers "followup" too -- the sending console keeps it.
    Every viewer hears about it over the stream.
    """
    state = _runs.get(run_id)
    if state is None:
        raise HTTPException(404, "unknown run")
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "body must be JSON {text}") from None
    text = body.get("text") if isinstance(body, dict) else None
    if not isinstance(text, str):
        raise HTTPException(400, "text is required")
    if state.get("done") or state["cancel"].is_set():
        return {"applied": "followup", "text": text.strip()}
    steer = state["steer"]
    if steer.on_close is None:
        # Every viewer hears when the notes stop being editable.
        def closed() -> None:
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                return
            loop.create_task(state["queue"].put({"type": "notes_closed"}))
        steer.on_close = closed
    try:
        applied = steer.add(text)
    except OverflowError as e:
        raise HTTPException(429, str(e)) from None
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    note = {"text": text.strip(), "applied": applied}
    if applied == "verdict":
        note["id"] = steer.last_id
    state["notes"].append(note)
    await state["queue"].put({"type": "note", **note})
    return note


def _run_note(run_id: str) -> dict:
    state = _runs.get(run_id)
    if state is None:
        raise HTTPException(404, "unknown run")
    return state


@app.post("/api/runs/{run_id}/note/{nid}/edit")
async def edit_run_note(run_id: str, nid: str, request: Request):
    """Change a note the verdict has not taken yet: `{text}`. 409 once
    synthesis has started (the chairman has it)."""
    state = _run_note(run_id)
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "body must be JSON {text}") from None
    text = body.get("text") if isinstance(body, dict) else None
    if not isinstance(text, str):
        raise HTTPException(400, "text is required")
    try:
        ok = state["steer"].edit(nid, text)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    if not ok:
        raise HTTPException(409, "That note has already gone to the chairman.")
    text = text.strip()
    for n in state["notes"]:
        if n.get("id") == nid:
            n["text"] = text
    await state["queue"].put({"type": "note_edit", "id": nid, "text": text})
    return {"id": nid, "text": text}


@app.post("/api/runs/{run_id}/note/{nid}/remove")
async def remove_run_note(run_id: str, nid: str):
    state = _run_note(run_id)
    if not state["steer"].remove(nid):
        raise HTTPException(409, "That note has already gone to the chairman.")
    state["notes"] = [n for n in state["notes"] if n.get("id") != nid]
    await state["queue"].put({"type": "note_drop", "id": nid})
    return {"id": nid, "removed": True}


@app.post("/api/runs/{run_id}/interrupt")
async def interrupt_run(run_id: str):
    """Interrupt now: the members still answering stop (each site's Stop
    button) and are asked once more with the notes. Once per run."""
    state = _run_note(run_id)
    if state.get("done") or not state["steer"].interrupt_now():
        raise HTTPException(409, "Nothing to interrupt now: add a note while units "
                                 "are still answering (once per run).")
    await state["queue"].put({"type": "interrupt"})
    return {"interrupted": True}


@app.get("/api/runs/{run_id}/stream")
async def stream_run(run_id: str):
    state = _runs.get(run_id)
    if state is None:
        raise HTTPException(404, "unknown run")

    async def gen():
        # Subscribed before the snapshot below, with no await between: see
        # magi/fanout.py for why every stream needs its own copy.
        sub = state["queue"].subscribe()
        try:
            # Replay current provider state so a late or reconnecting client
            # is not stuck with a blank grid.
            yield _sse({
                "type": "init",
                "providers": list(state["providers"].values()),
                "chair": state.get("chair"),
                **_session_of(state),
                "notes": list(state.get("notes", [])),
                # Whether those notes can still be edited, and whether
                # Interrupt now was used (session.Steer).
                "notes_open": state["steer"].phase == "gather",
                "interrupted": state["steer"].interrupt.is_set(),
            })
            if state["result"]:
                yield _sse(state["result"])
                return
            # Ended in an exception whose one error frame went to whoever was
            # listening then; a stream opened afterwards would wait for ever.
            if state["done"]:
                yield _sse({"type": "error", "message": "This run ended with an engine error."})
                return
            while True:
                item = await sub.get()
                if item.get("type") == "__eof__":
                    break
                yield _sse(item)
        finally:
            state["queue"].unsubscribe(sub)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _sse(obj: dict) -> str:
    return f"data: {json.dumps(obj)}\n\n"


@app.post("/api/runs/{run_id}/cancel")
async def cancel_run(run_id: str):
    state = _runs.get(run_id)
    if state is None:
        raise HTTPException(404, "unknown run")
    state["cancel"].set()
    return {"ok": True}


@app.get("/api/runs/{run_id}")
async def get_run(run_id: str):
    row = await db.get_run(run_id)
    if row is None:
        raise HTTPException(404, "unknown run")
    return row


@app.get("/api/runs")
async def list_runs(limit: int = 50, offset: int = 0):
    return await db.list_runs(limit, offset)


def _studio_payload(row: dict) -> dict:
    """DB row -> API shape: parsed_json decoded, raw_text/status passed through."""
    out = dict(row)
    if out.get("parsed_json"):
        try:
            out["parsed_json"] = json.loads(out["parsed_json"])
        except (TypeError, ValueError):
            out["parsed_json"] = None
    return out


@app.delete("/api/runs/{run_id}")
async def delete_run(run_id: str):
    """Forget a deliberation on this machine.

    The engine's copy only. The console removes the cloud copy itself, from
    the browser that has the Firestore session -- the engine has no Firebase
    credentials and should not grow any, because that would mean the machine
    holding four logged-in accounts also holding the keys to the sync store.

    Refuses while the run is in flight: deleting the rows a live SSE stream is
    still writing to would leave half a run behind and a stream reporting
    progress on something that no longer exists.
    """
    state = _runs.get(run_id)
    if state and not state.get("done"):
        raise HTTPException(409, "That deliberation is still running.")
    removed = await db.delete_run(run_id)
    _runs.pop(run_id, None)
    # Attachments were staged per run, so they go with it.
    shutil.rmtree(_uploads() / run_id, ignore_errors=True)
    return {"id": run_id, "removed": removed}


@app.post("/api/runs/{run_id}/studio/{kind}")
async def create_studio_artifact(run_id: str, kind: str, providers: str = Form("")):
    try:
        studio_kind = studio_engine.StudioKind(kind)
    except ValueError:
        raise HTTPException(
            400,
            f"Unknown studio kind {kind!r}. Known: "
            f"{[k.value for k in studio_engine.StudioKind]}.",
        )

    run = await db.get_run(run_id)
    if run is None:
        raise HTTPException(404, "unknown run")
    synthesis = run.get("synthesis")
    if not synthesis or not synthesis.get("ok"):
        raise HTTPException(
            400, "This run has no verdict yet -- Studio needs a completed run."
        )

    global settings
    try:
        settings = load_settings()
    except Exception:
        pass

    # The units the person has selected RIGHT NOW, not the ones that ran the
    # original council. Unticking a member has to stop it being driven at all.
    allowed = [p for p in providers.split(",") if p] or None
    if studio_kind is studio_engine.StudioKind.VIDEO:
        # The best SELECTED writer first, the next one if it fails. Strictly
        # the selection: no "whatever is enabled" fallback for this kind.
        try:
            chain = studio_engine.video_writer_chain(settings, allowed)[:3]
        except ValueError as e:
            raise HTTPException(400, str(e))
    else:
        chain = [studio_engine.pick_generator_id(
            settings, run["run"].get("chairman_provider"), allowed
        )]
    provider_id = chain[0]

    job_id = uuid.uuid4().hex[:12]
    await db.create_studio_artifact(job_id, run_id, studio_kind.value, provider_id)

    state = {
        "queue": Broadcast(),
        "cancel": asyncio.Event(),
        "done": False,
        "result": None,
    }
    _studio_jobs[job_id] = state

    async def on_event(ev: ProviderEvent) -> None:
        await state["queue"].put(
            {"type": "state", "state": str(ev.state), "message": ev.message}
        )

    async def work() -> None:
        try:
            ctx = RunContext(run_id=run_id, question=run["run"]["question"])
            used = chain[0]
            failures: list[str] = []
            for used in chain:
                raw_text, parsed, ok, error_detail, latency_ms = await studio_engine.generate(
                    build_provider(settings, used),
                    studio_kind,
                    question=run["run"]["question"],
                    answers=run["answers"],
                    verdict=synthesis.get("verdict_text") or "",
                    ctx=ctx,
                    cancel=state["cancel"],
                    on_event=on_event,
                )
                # A video with no parseable scenes cannot be played, so it
                # counts as a miss and the next writer gets the turn.
                if ok and studio_kind is studio_engine.StudioKind.VIDEO and not parsed:
                    ok, error_detail = False, f"{used} returned no usable scenes"
                if ok or state["cancel"].is_set():
                    break
                failures.append(error_detail or used)
            if not ok and len(failures) > 1:
                error_detail = " / ".join(failures)
            status = "complete" if ok else "failed"
            await db.finish_studio_artifact(
                job_id,
                status,
                raw_text=raw_text,
                parsed_json=json.dumps(parsed) if parsed is not None else None,
                error_detail=error_detail,
                latency_ms=latency_ms,
                provider_id=used,
            )
            payload = {
                "type": "done",
                "job_id": job_id,
                "kind": studio_kind.value,
                "status": status,
                "provider_id": used,
                "raw_text": raw_text,
                "parsed_json": parsed,
                "error_detail": error_detail,
                "latency_ms": latency_ms,
            }
            state["result"] = payload
            await state["queue"].put(payload)
        except Exception as e:  # noqa: BLE001
            await db.finish_studio_artifact(
                job_id, "failed", error_detail=f"{type(e).__name__}: {e}"
            )
            await state["queue"].put(
                {"type": "error", "message": f"{type(e).__name__}: {e}"}
            )
        finally:
            state["done"] = True
            await state["queue"].put({"type": "__eof__"})

    asyncio.create_task(work())
    return {"job_id": job_id}


@app.get("/api/runs/{run_id}/studio/{job_id}/stream")
async def stream_studio_artifact(run_id: str, job_id: str):
    state = _studio_jobs.get(job_id)
    if state is None:
        raise HTTPException(404, "unknown studio job")

    async def gen():
        # Subscribed before the snapshot below, with no await between: see
        # magi/fanout.py for why every stream needs its own copy.
        sub = state["queue"].subscribe()
        try:
            if state["result"]:
                yield _sse(state["result"])
                return
            # Ended in an exception, and its one error message already went to
            # whoever was listening then. A stream opened afterwards would wait
            # on an empty queue for ever; say what happened instead.
            if state["done"]:
                yield _sse({"type": "error", "message": "This card failed to generate. Try again."})
                return
            while True:
                item = await sub.get()
                if item.get("type") == "__eof__":
                    break
                yield _sse(item)
        finally:
            state["queue"].unsubscribe(sub)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/runs/{run_id}/studio/{job_id}/cancel")
async def cancel_studio_artifact(run_id: str, job_id: str):
    """Stop a card that is still generating.

    A Studio card drives a real browser against a paid account for the better
    part of a minute, exactly like a council member -- so it needs the same way
    out that a run and a brainstorm round already have. The job's cancel Event
    was already created and already passed into studio_engine.generate; there
    was simply nothing that could set it, so "Generating…" was a state with no
    exit but waiting.
    """
    state = _studio_jobs.get(job_id)
    if state is None:
        raise HTTPException(404, "unknown studio job")
    state["cancel"].set()
    return {"ok": True}


# Neural narration for Studio's Video. Microsoft's Edge read-aloud voices:
# free, no key, and far more human than anything a phone's speech engine
# offers -- and, unlike speechSynthesis, real audio the console can mix into
# a recorded video file. The whitelist keeps the voice a closed choice.
#
# Never the "Multilingual" voices: they re-detect the language sentence by
# sentence, so "Meet Gala, born Chen Wei" came out in a different accent from
# the line before it. The single-language voices read everything in one
# voice, and a touch slower than default reads as narration, not a notice.
TTS_VOICES = {
    "ava": "en-US-AvaNeural",
    "andrew": "en-US-AndrewNeural",
    "emma": "en-US-EmmaNeural",
    "brian": "en-US-BrianNeural",
    "sonia": "en-GB-SoniaNeural",
    "ryan": "en-GB-RyanNeural",
    "aria": "en-US-AriaNeural",
    "christopher": "en-US-ChristopherNeural",
}
TTS_RATE = "-6%"


async def _synthesize(text: str, vid: str) -> tuple[bytes, list]:
    """(mp3, words) -- words are [start_s, dur_s, text] as spoken, which is
    what lets captions follow the voice exactly. Retried: the service drops
    the odd connection, and one dropped clip used to push a whole video onto
    the device's robotic fallback voice."""
    import edge_tts

    last: Exception | None = None
    for attempt in range(3):
        audio = bytearray()
        words: list = []
        try:
            comm = edge_tts.Communicate(text, vid, rate=TTS_RATE, boundary="WordBoundary")
            async for chunk in comm.stream():
                if chunk.get("type") == "audio":
                    audio.extend(chunk["data"])
                elif chunk.get("type") == "WordBoundary":
                    words.append([round(chunk["offset"] / 1e7, 3),
                                  round(chunk["duration"] / 1e7, 3), chunk["text"]])
            if audio:
                return bytes(audio), words
            last = RuntimeError("no audio returned")
        except Exception as e:  # noqa: BLE001
            last = e
        await asyncio.sleep(0.6 * (attempt + 1))
    raise last or RuntimeError("narration failed")


@app.post("/api/tts")
async def tts(text: str = Form(...), voice: str = Form("ava"), cues: str = Form("")):
    """One narration clip, cached on disk by (voice, rate, text) so a video
    replayed or exported again costs nothing.

    Plain MP3 by default. With cues=1, JSON: the MP3 as base64 plus the word
    timings, so the console can caption exactly what is being said."""
    import base64
    import hashlib

    text = re.sub(r"\s+", " ", text or "").strip()
    if not text or len(text) > 2000:
        raise HTTPException(400, "Narration must be 1 to 2000 characters.")
    vid = TTS_VOICES.get(voice, TTS_VOICES["ava"])
    cache = data_dir() / "tts"
    cache.mkdir(parents=True, exist_ok=True)
    stem = hashlib.sha1(f"{vid}\n{TTS_RATE}\n{text}".encode()).hexdigest()
    path, wpath = cache / f"{stem}.mp3", cache / f"{stem}.words.json"
    if not path.exists() or path.stat().st_size == 0 or not wpath.exists():
        try:
            import edge_tts  # noqa: F401
        except ImportError:
            raise HTTPException(503, "edge-tts is not installed on the engine.")
        try:
            audio, words = await _synthesize(text, vid)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(502, f"Narration service failed: {type(e).__name__}: {e}")
        for p, data in ((path, audio), (wpath, json.dumps(words).encode())):
            tmp = p.with_suffix(".part")
            tmp.write_bytes(data)
            tmp.replace(p)
    if cues:
        return {
            "audio": base64.b64encode(path.read_bytes()).decode(),
            "words": json.loads(wpath.read_text(encoding="utf-8")),
            "voice": vid,
        }
    return FileResponse(path, media_type="audio/mpeg")


@app.get("/api/runs/{run_id}/studio")
async def list_studio_artifacts(run_id: str):
    rows = await db.get_studio_artifacts(run_id)
    return [_studio_payload(r) for r in rows]


@app.get("/api/runs/{run_id}/studio/{job_id}")
async def get_studio_artifact(run_id: str, job_id: str):
    row = await db.get_studio_artifact(job_id)
    if row is None:
        raise HTTPException(404, "unknown studio job")
    return _studio_payload(row)


# ── brainstorm ──────────────────────────────────────────────────────────────


def _apply_chairman_override(st) -> None:
    """Let the console's choice of chairman win over the config file.

    Applied on every settings load rather than once at startup, so choosing a
    chairman takes effect on the next run without restarting the engine --
    which is the same reason settings are reloaded per request at all.
    """
    pick = accounts_mod.chairman_override()
    if pick and pick in st.sites:
        st.chairman.provider_id = pick
        # ...and it must not also sit in the fallback list, or a failure would
        # "fall back" to the member that just failed.
        st.chairman.fallback_order = [
            p for p in st.chairback_order_source() if p != pick
        ] if hasattr(st, "chairback_order_source") else [
            p for p in st.chairman.fallback_order if p != pick
        ]


# Applied to the settings loaded at import, now that the helper exists: the
# first run must chair with the console's choice, not the config's.
_apply_chairman_override(settings)


def _reload_settings() -> None:
    """Pick up config edits without a restart. Same rationale as create_run."""
    global settings
    try:
        st = load_settings()
        _apply_chairman_override(st)
        settings = st
    except Exception:
        pass  # keep the last good config rather than failing the request


def _next_round_no(turns: list[dict]) -> int:
    """The round this request belongs to.

    A round only counts as finished once the chairman merged it. If the last
    round failed before that -- quorum shortfall, a cancelled fan-out -- the
    retry belongs to the SAME round number as a second attempt, not to a new
    round. Advancing regardless is what made three tries at round one look
    like rounds one, two and three, none of which had answers to the ones
    before.
    """
    if not turns:
        return 1
    highest = max(t["round_no"] for t in turns)
    merged = any(
        t["round_no"] == highest
        and t.get("role") == "chairman"
        and (t.get("phase") or "round") == "round"
        for t in turns
    )
    return highest + 1 if merged else highest


def _last_questions(turns: list[dict]) -> list:
    """The questions the person is answering: those of the newest chairman turn."""
    for t in sorted(
        turns,
        key=lambda r: (r["round_no"], r.get("attempt") or 1, r["id"]),
        reverse=True,
    ):
        if t.get("role") == "chairman" and t.get("parsed_json"):
            try:
                parsed = json.loads(t["parsed_json"])
            except (TypeError, ValueError):
                return []
            # The finalise turn stores the plan, not a round merge; it has no
            # questions and must not be mistaken for the last round's.
            if parsed.get("kind") == "plan":
                continue
            return parsed.get("questions") or []
    return []


async def _bs_phase(state: dict, phase: str, message: str) -> None:
    """Move a brainstorm job to its next step: council → critique → merging
    (a round) or → writing → reviewing (finalise).

    Kept on the job as well as sent, because the stream's `init` replays it:
    a console that reloads mid-job shows the step the job is really on rather
    than guessing from the kind of job.
    """
    state["phase"] = phase
    await state["queue"].put({"type": "phase", "phase": phase, "message": message})


async def _save_council_answers(
    session_id: str, round_no: int, attempt: int, answers: list, phase: str
) -> None:
    """Record every member answer, including the ones that failed.

    A failed member is stored as a real row with its FailureKind rather than
    dropped, for the same reason the council runs keep theirs: history that
    quietly omits what went wrong cannot be trusted to say what went right.
    Degraded answers keep their text too -- it is what the reader needs to see
    to understand why it was excluded.
    """
    for a in answers:
        await db.add_turn(
            session_id, round_no, "council",
            attempt=attempt,
            provider_id=a.provider_id,
            content=a.text or "",
            ok=a.ok,
            failure_kind=str(a.failure) if a.failure else None,
            error_detail=a.error_detail,
            degraded=bool(a.degraded),
            degraded_reason=a.degraded_reason or None,
            latency_ms=a.latency_ms,
            char_count=a.chars,
            phase=phase,
            model=a.model,
            model_fallback=a.model_fallback,
        )


def _compose_reply(turns: list[dict], answers_json: str, notes: str) -> str:
    """Structured card answers + notes -> the prose stored as the user turn.

    A request with no `answers` field falls straight through to the notes,
    which is exactly the old free-text behaviour.
    """
    parsed: list = []
    if answers_json:
        try:
            loaded = json.loads(answers_json)
            if isinstance(loaded, list):
                parsed = loaded
        except (TypeError, ValueError):
            parsed = []
    if not parsed:
        return (notes or "").strip()
    return brainstorm_engine.format_reply(_last_questions(turns), parsed, notes)


def _session_payload(data: dict) -> dict:
    """DB session+turns -> API shape, with chairman parsed_json decoded."""
    turns = []
    for t in data["turns"]:
        row = dict(t)
        if row.get("parsed_json"):
            try:
                row["parsed_json"] = json.loads(row["parsed_json"])
            except (TypeError, ValueError):
                row["parsed_json"] = None
        turns.append(row)
    return {"session": data["session"], "turns": turns}


@app.post("/api/brainstorm")
async def create_brainstorm(
    topic: str = Form(...),
    providers: str = Form(""),
    files: list[UploadFile] = File(default=[]),
):
    t = topic.strip()
    if not t:
        raise HTTPException(400, "topic is required")

    _reload_settings()
    provider_ids = [p for p in providers.split(",") if p] or settings.enabled_site_ids()
    if not provider_ids:
        raise HTTPException(400, "no providers available")

    if len(files) > MAX_ATTACHMENTS:
        raise HTTPException(400, f"at most {MAX_ATTACHMENTS} attachments per session")

    session_id = uuid.uuid4().hex[:12]
    await db.create_session(session_id, t, provider_ids)

    # Staged under the SESSION's own directory and re-read from disk on every
    # round, rather than recorded in the database. A brainstorm is many rounds
    # over a long time, possibly across an engine restart, and a list of paths
    # in a row would then point at files a cleanup had every right to remove.
    # The directory is the record.
    await _stage_uploads(files, _uploads() / session_id)
    return {"session_id": session_id, "attachments": len(files)}


def _session_attachments(session_id: str) -> list[Path]:
    """Whatever was attached when the session was created.

    Sorted, so every round hands the members the same files in the same order
    -- an unordered directory listing would silently reorder attachments
    between rounds.
    """
    d = _uploads() / session_id
    if not d.is_dir():
        return []
    return sorted((f for f in d.iterdir() if f.is_file()), key=lambda f: f.name)


@app.get("/api/brainstorm")
async def list_brainstorms(limit: int = 30, offset: int = 0):
    return await db.list_sessions(limit, offset)


@app.get("/api/brainstorm/{session_id}")
async def get_brainstorm(session_id: str):
    data = await db.get_session(session_id)
    if data is None:
        raise HTTPException(404, "unknown session")
    return _session_payload(data)


@app.delete("/api/brainstorm/{session_id}")
async def delete_brainstorm(session_id: str):
    """Forget a planning session, its rounds and the files it carried.

    Refuses while a round is in flight, for the same reason a run does:
    deleting the rows a live stream is still writing to leaves half a session
    behind and a stream reporting progress on something that no longer exists.
    """
    job = _brainstorm_jobs.get(session_id)
    if job and not job.get("done"):
        raise HTTPException(409, "That session is in the middle of a round.")
    removed = await db.delete_session(session_id)
    _brainstorm_jobs.pop(session_id, None)
    # Attachments were staged under the session's own directory.
    shutil.rmtree(_uploads() / session_id, ignore_errors=True)
    return {"id": session_id, "removed": removed}


@app.post("/api/brainstorm/{session_id}/round")
async def create_brainstorm_round(
    session_id: str,
    reply: str = Form(""),
    answers: str = Form(""),
):
    """One round: fan out to the council, then have the chairman merge.

    The fan-out goes through Orchestrator so a round inherits pacing, start
    stagger, per-member SSE progress and graceful degradation unchanged -- and
    so the frontend's existing council grid renders it with no new code. Only
    the synthesis step differs, which is why the chairman is driven here rather
    than left to Orchestrator's own verdict path.
    """
    data = await db.get_session(session_id)
    if data is None:
        raise HTTPException(404, "unknown session")
    session = data["session"]
    if session["status"] != "active":
        raise HTTPException(
            400, f"This session is {session['status']}, so it cannot take another round."
        )

    _reload_settings()
    topic = session["topic"]
    turns = data["turns"]
    round_no = _next_round_no(turns)

    provider_ids = session.get("provider_ids") or None
    try:
        members = build_providers(settings, provider_ids)
    except KeyError as e:
        raise HTTPException(400, str(e))

    # A retried round reuses its number, so both tries are kept side by side
    # rather than the second silently replacing the first.
    attempt = await db.next_attempt(session_id, round_no)

    user_reply = _compose_reply(turns, answers, reply)
    if user_reply:
        await db.add_turn(
            session_id, round_no, "user", attempt=attempt, content=user_reply
        )
        # Re-read so the transcript this round builds includes the reply just
        # saved, rather than the state from before it.
        data = await db.get_session(session_id)
        turns = data["turns"]

    job_id = uuid.uuid4().hex[:12]
    state = {
        "queue": Broadcast(),
        "cancel": asyncio.Event(),
        "done": False,
        "result": None,
        # The members go first in a round AND in finalise; _bs_phase moves it.
        "phase": "council",
        "providers": {
            p.id: {
                "id": p.id,
                "display_name": p.display_name,
                "accent": p.accent,
                "state": "queued",
                "text": "",
                "chars": 0,
            }
            for p in members
        },
    }
    _brainstorm_jobs[job_id] = state

    async def on_event(ev: ProviderEvent) -> None:
        prov = state["providers"].get(ev.provider_id)
        if prov is not None:
            prov["state"] = str(ev.state)
            if ev.partial_text:
                prov["text"] = ev.partial_text
                prov["chars"] = ev.chars
            # Phase U2: kept on the provider so a reload's `init` replays it.
            if ev.model:
                prov["model"] = ev.model
                prov["model_fallback"] = ev.model_fallback
        await state["queue"].put(
            {
                "type": "state",
                "provider_id": ev.provider_id,
                "state": str(ev.state),
                "chars": ev.chars,
                "text": ev.partial_text,
                "message": ev.message,
                "model": ev.model,
                "model_fallback": ev.model_fallback,
            }
        )

    async def work() -> None:
        try:
            orch = Orchestrator(settings, None)
            # Each member gets its own prompt: identical except for the
            # corrections block, which replays that member's OWN previously
            # refuted claims back to it. That is what stops a bad claim
            # recurring round after round.
            member_prompts = {
                m.id: brainstorm_engine.build_member_prompt(
                    topic, turns, round_no, provider_id=m.id
                )
                for m in members
            }
            ctx = RunContext(
                run_id=f"{session_id}-r{round_no}",
                question=next(iter(member_prompts.values()), topic),
                attachments=_session_attachments(session_id),
            )

            answers = await orch.gather(
                members, member_prompts, ctx, on_event, state["cancel"]
            )
            await _save_council_answers(
                session_id, round_no, attempt, answers, "round"
            )

            responded = [a for a in answers if a.ok and a.text.strip()]
            # The merge itself still runs on the single-unit path, unlike the
            # council's verdict: it is not a summary of several voices, it is
            # what produces the plan and the questions, and one answer is
            # enough material for that.
            need = required_members(settings.chairman.min_members, len(answers))
            if len(responded) < need:
                raise RuntimeError(
                    f"Only {len(responded)} of {len(answers)} members responded; "
                    f"a round needs at least {need}."
                )
            if state["cancel"].is_set():
                raise RuntimeError("Round cancelled before the merge.")

            await _bs_phase(
                state, "critique", "The members are reviewing each other's proposals"
            )
            critiques = await _run_critique(
                orch, members, answers, topic, turns, ctx, on_event,
                state["cancel"], session_id, round_no, attempt, "round",
            )

            if state["cancel"].is_set():
                raise RuntimeError("Round cancelled before the merge.")

            chairs = orch.chair_candidates(members, answers)
            if not chairs:
                raise RuntimeError("No member available to act as chairman.")
            await _bs_phase(
                state, "merging", "Merging the round into one plan and one set of questions"
            )

            # A chair that fails or returns a stock refusal hands the merge to
            # the next member that answered, as the council verdict does.
            errs: list[str] = []
            for chair in chairs:
                if state["cancel"].is_set():
                    raise RuntimeError("Round cancelled before the merge.")
                # The chairman drives the same browser profile as the member of
                # the same name, and Chrome's profile lock outlives the
                # Playwright context. A session hits these profiles once per
                # round, so this race gets many more chances to bite than in a
                # one-shot run.
                await orch._await_profile_release(chair)
                await state["queue"].put(
                    {
                        "type": "state",
                        "provider_id": chair.id,
                        "state": "waiting",
                        "chars": 0,
                        "text": "",
                        "message": f"{chair.display_name} is merging the round",
                    }
                )

                merged = await brainstorm_engine.merge_round(
                    chair, topic, turns, answers, ctx,
                    critiques=critiques, cancel=state["cancel"],
                )
                raw, parsed, ok, err, ms = merged
                if ok:
                    break
                errs.append(err or f"{chair.display_name} failed to merge the round.")
            if not ok:
                raise RuntimeError(" | ".join(errs) or "The chairman failed to merge the round.")

            # Enforce the answered-facts ledger on the way out. The chairman is
            # told not to re-ask a settled question and was observed doing it
            # anyway, three rounds running, so the filter is applied to the
            # parsed result rather than trusted to the prompt.
            kept, dropped = brainstorm_engine.drop_answered_questions(
                parsed.get("questions") or [], turns
            )
            if dropped:
                parsed["questions"] = kept
                parsed["dropped_questions"] = dropped
                parsed["blocking"] = [
                    q for q in (parsed.get("blocking") or [])
                    if not any(q == d for d in dropped)
                ]

            await db.add_turn(
                session_id, round_no, "chairman",
                attempt=attempt,
                provider_id=chair.id,
                content=raw,
                parsed_json=json.dumps(parsed),
                ok=True,
                latency_ms=ms,
                char_count=len(raw or ""),
                phase="round",
                model=getattr(merged, "model", "") or None,
                model_fallback=getattr(merged, "model_fallback", "") or None,
            )

            payload = {
                "type": "done",
                "job_id": job_id,
                "session_id": session_id,
                "round_no": round_no,
                "chairman": chair.display_name,
                "chairman_model": getattr(merged, "model", ""),
                "chairman_model_fallback": getattr(merged, "model_fallback", ""),
                "raw_text": raw,
                "latency_ms": ms,
                "responded": len(responded),
                "total": len(answers),
                **parsed,
            }
            state["result"] = payload
            await state["queue"].put(payload)
        except Exception as e:  # noqa: BLE001
            await state["queue"].put(
                {"type": "error", "message": f"{type(e).__name__}: {e}"}
            )
        finally:
            state["done"] = True
            await state["queue"].put({"type": "__eof__"})

    asyncio.create_task(work())
    return {"job_id": job_id, "round_no": round_no}


async def _run_critique(
    orch, members, answers, topic, turns, ctx, on_event, cancel, session_id,
    round_no, attempt, phase,
):
    """The rebuttal step: every member reads the others and attacks them.

    This is where a council earns its cost over a single model. Without it the
    members never actually meet -- four parallel opinions and a summariser is a
    poll, not a debate, and a wrong claim from one member is never challenged
    by the three that could have caught it.

    Failure here is deliberately NOT fatal. The critiques improve the merge but
    the merge works without them, and a round that already spent four browser
    sessions on proposals must not be thrown away because a fifth call failed.
    """
    responded = [a for a in answers if a.ok and a.text.strip()]
    if len(responded) < 2:
        # Nothing to rebut: one proposal cannot be cross-examined.
        return []

    by_id = {a.provider_id: a for a in answers}
    critics = [m for m in members if m.id in {a.provider_id for a in responded}]
    prompts = {
        m.id: brainstorm_engine.build_critique_prompt(
            topic, turns, answers, by_id[m.id].display_name
        )
        for m in critics
    }

    try:
        results = await orch.gather(
            critics, prompts, ctx, on_event, cancel
        )
    except Exception:
        return []

    critiques: list[dict] = []
    for a in results:
        if not (a.ok and a.text.strip()):
            continue
        critiques.append(
            {
                "provider_id": a.provider_id,
                "display_name": a.display_name,
                "raw": a.text,
                "parsed": brainstorm_engine.parse_critique(a.text),
            }
        )

    # Stored as real turns so the transcript can show who challenged what --
    # a correction that only ever existed inside a prompt is invisible to the
    # person afterwards, which is the gap this whole change set is closing.
    for a in results:
        await db.add_turn(
            session_id, round_no, "critique",
            attempt=attempt,
            provider_id=a.provider_id,
            content=a.text or "",
            ok=a.ok,
            failure_kind=str(a.failure) if a.failure else None,
            error_detail=a.error_detail,
            latency_ms=a.latency_ms,
            char_count=a.chars,
            phase=phase,
            model=a.model,
            model_fallback=a.model_fallback,
        )

    return critiques


@app.post("/api/brainstorm/{session_id}/finalize")
async def finalize_brainstorm(
    session_id: str,
    reply: str = Form(""),
    answers: str = Form(""),
):
    """Last council pass, then the chairman writes the plan file."""
    data = await db.get_session(session_id)
    if data is None:
        raise HTTPException(404, "unknown session")
    session = data["session"]
    if session["status"] != "active":
        raise HTTPException(
            400, f"This session is {session['status']}, so it cannot be finalised again."
        )
    if not any(t["role"] == "chairman" for t in data["turns"]):
        raise HTTPException(
            400, "Run at least one round before finalising -- there is no plan yet."
        )

    _reload_settings()
    topic = session["topic"]
    round_no = _next_round_no(data["turns"])

    provider_ids = session.get("provider_ids") or None
    try:
        members = build_providers(settings, provider_ids)
    except KeyError as e:
        raise HTTPException(400, str(e))

    attempt = await db.next_attempt(session_id, round_no)

    user_reply = _compose_reply(data["turns"], answers, reply)
    if user_reply:
        await db.add_turn(
            session_id, round_no, "user", attempt=attempt,
            content=user_reply, phase="finalize",
        )
        data = await db.get_session(session_id)
    turns = data["turns"]

    await db.set_session_status(session_id, "finalizing")

    job_id = uuid.uuid4().hex[:12]
    state = {
        "queue": Broadcast(),
        "cancel": asyncio.Event(),
        "done": False,
        "result": None,
        # The members go first in a round AND in finalise; _bs_phase moves it.
        "phase": "council",
        "providers": {
            p.id: {
                "id": p.id,
                "display_name": p.display_name,
                "accent": p.accent,
                "state": "queued",
                "text": "",
                "chars": 0,
            }
            for p in members
        },
    }
    _brainstorm_jobs[job_id] = state

    async def on_event(ev: ProviderEvent) -> None:
        prov = state["providers"].get(ev.provider_id)
        if prov is not None:
            prov["state"] = str(ev.state)
            if ev.partial_text:
                prov["text"] = ev.partial_text
                prov["chars"] = ev.chars
            # Phase U2: kept on the provider so a reload's `init` replays it.
            if ev.model:
                prov["model"] = ev.model
                prov["model_fallback"] = ev.model_fallback
        await state["queue"].put(
            {
                "type": "state",
                "provider_id": ev.provider_id,
                "state": str(ev.state),
                "chars": ev.chars,
                "text": ev.partial_text,
                "message": ev.message,
                "model": ev.model,
                "model_fallback": ev.model_fallback,
            }
        )

    async def work() -> None:
        try:
            orch = Orchestrator(settings, None)
            member_prompts = {
                m.id: brainstorm_engine.build_member_prompt(
                    topic, turns, round_no, provider_id=m.id
                )
                for m in members
            }
            ctx = RunContext(
                run_id=f"{session_id}-final",
                question=next(iter(member_prompts.values()), topic),
                attachments=_session_attachments(session_id),
            )
            answers = await orch.gather(
                members, member_prompts, ctx, on_event, state["cancel"]
            )
            await _save_council_answers(
                session_id, round_no, attempt, answers, "finalize"
            )

            await _bs_phase(
                state, "critique", "The members are reviewing each other's proposals"
            )
            critiques = await _run_critique(
                orch, members, answers, topic, turns, ctx, on_event,
                state["cancel"], session_id, round_no, attempt, "finalize",
            )

            chairs = orch.chair_candidates(members, answers)
            if not chairs:
                # The critique round is a bonus, not a requirement -- the plan
                # can still be written from the transcript alone, and losing a
                # finished session to a browser hiccup would be the worst
                # possible moment to fail.
                chairs = [build_provider(
                    settings,
                    # `provider_ids` is this session's selection, and the
                    # fallback has to stay inside it: an emergency is not a
                    # licence to drive a unit that was unticked.
                    studio_engine.pick_generator_id(settings, None, provider_ids),
                )]

            # A chair that fails or returns a stock refusal hands the plan to
            # the next member that answered, as the council verdict does.
            await _bs_phase(state, "writing", "Writing the plan")
            errs: list[str] = []
            for chair in chairs:
                if state["cancel"].is_set():
                    raise RuntimeError("Session cancelled before the plan was written.")
                await orch._await_profile_release(chair)
                await state["queue"].put(
                    {
                        "type": "state",
                        "provider_id": chair.id,
                        "state": "waiting",
                        "chars": 0,
                        "text": "",
                        "message": f"{chair.display_name} is writing the plan",
                    }
                )

                wrote = await brainstorm_engine.write_plan(
                    chair, topic, turns, answers, ctx,
                    critiques=critiques, cancel=state["cancel"],
                )
                body, ok, err, ms = wrote
                if ok:
                    break
                errs.append(err or f"{chair.display_name} failed to write the plan.")
            if not ok:
                raise RuntimeError(" | ".join(errs) or "The chairman failed to write the plan.")

            # The review pass: contradictions, dropped material, unsupported
            # claims and readability, checked over the finished document. It
            # runs last because every one of those checks needs the whole thing
            # to exist first, and it can only ever improve or no-op -- a failed
            # review returns the document unchanged rather than losing it.
            await _bs_phase(state, "reviewing", "Checking the finished document")
            await state["queue"].put(
                {
                    "type": "state",
                    "provider_id": chair.id,
                    "state": "waiting",
                    "chars": 0,
                    "text": "",
                    "message": f"{chair.display_name} is checking the document",
                }
            )
            body, reviewed, review_note, review_ms = await brainstorm_engine.review_plan(
                chair, body, turns, answers, ctx, cancel=state["cancel"]
            )
            ms += review_ms

            # No file is written here. The plan is kept in the database and
            # handed to the client, which offers Save As -- the person chooses
            # where it lands, rather than finding it somewhere they never
            # picked. `filename` is only a suggestion for that dialog.
            markdown = brainstorm_engine.build_plan_markdown(body, turns)
            filename = brainstorm_engine.plan_filename(topic)

            # The plan is also a turn -- the last thing the chairman said. It
            # lives on the session row too, but recording it here keeps the
            # turn log a complete account of the session rather than one that
            # stops just before its most important output.
            await db.add_turn(
                session_id, round_no, "chairman",
                attempt=attempt,
                provider_id=chair.id,
                content=markdown,
                parsed_json=json.dumps(
                    {"kind": "plan", "filename": filename, "body": body}
                ),
                ok=True,
                latency_ms=ms,
                char_count=len(markdown),
                phase="finalize",
                model=getattr(wrote, "model", "") or None,
                model_fallback=getattr(wrote, "model_fallback", "") or None,
            )
            await db.finish_session(
                session_id, "complete", plan_path=None, plan_md=markdown,
            )

            payload = {
                "type": "done",
                "job_id": job_id,
                "session_id": session_id,
                "status": "complete",
                "chairman": chair.display_name,
                "chairman_model": getattr(wrote, "model", ""),
                "chairman_model_fallback": getattr(wrote, "model_fallback", ""),
                "plan_filename": filename,
                "plan_md": markdown,
                "latency_ms": ms,
                "reviewed": reviewed,
                "review_note": review_note,
            }
            state["result"] = payload
            await state["queue"].put(payload)
        except Exception as e:  # noqa: BLE001
            # Back to active, not failed: the session's rounds are all still
            # there and finalising again is exactly the right thing to try.
            await db.set_session_status(session_id, "active")
            await state["queue"].put(
                {"type": "error", "message": f"{type(e).__name__}: {e}"}
            )
        finally:
            state["done"] = True
            await state["queue"].put({"type": "__eof__"})

    asyncio.create_task(work())
    return {"job_id": job_id}


@app.get("/api/brainstorm/{session_id}/job/{job_id}/stream")
async def stream_brainstorm_job(session_id: str, job_id: str):
    state = _brainstorm_jobs.get(job_id)
    if state is None:
        raise HTTPException(404, "unknown brainstorm job")

    async def gen():
        # Subscribed before the snapshot below, with no await between: see
        # magi/fanout.py for why every stream needs its own copy.
        sub = state["queue"].subscribe()
        try:
            yield _sse({
                "type": "init",
                "providers": list(state["providers"].values()),
                "phase": state.get("phase", "council"),
            })
            if state["result"]:
                yield _sse(state["result"])
                return
            # Its one error frame went to whoever was listening then.
            if state["done"]:
                yield _sse({"type": "error", "message": "This round ended with an engine error."})
                return
            while True:
                item = await sub.get()
                if item.get("type") == "__eof__":
                    break
                yield _sse(item)
        finally:
            state["queue"].unsubscribe(sub)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/brainstorm/{session_id}/job/{job_id}/cancel")
async def cancel_brainstorm_job(session_id: str, job_id: str):
    state = _brainstorm_jobs.get(job_id)
    if state is None:
        raise HTTPException(404, "unknown brainstorm job")
    state["cancel"].set()
    return {"ok": True}


# Refinement runs on the Gemini API rather than a browser member. A refine is
# one short turn on text the person has not sent anywhere yet, so the seconds
# spent launching Chrome and polling a page for a stable answer were the whole
# cost of the feature. The API path answers in about a second.
REFINER_PROVIDER_ID = "gemini-api"

# Which UNIT an API-backed provider is reached instead of. The GEMINI tick
# box is about the Gemini BROWSER unit only (Tony, 2026-10-28): the API key
# refines whether or not it is ticked. Kept so skip_api can tell an API
# refiner from a browser one.
API_PROVIDER_UNIT = {"gemini-api": "gemini"}


def _refiner_id(allowed: list[str] | None = None) -> str:
    """The provider the refiner should use.

    The Gemini API whenever its key is set, ticked or not: the GEMINI box is
    the browser unit, and the key is not a unit (Tony, 2026-10-28). It answers
    in a second where the browser path spends several launching Chrome to
    rewrite one sentence. Without a key it falls back to a SELECTED browser
    member -- browser units still obey the tick boxes.
    """
    if gemini_api.load_api_key():
        return REFINER_PROVIDER_ID
    return studio_engine.pick_generator_id(settings, None, allowed)


def _resolve_refiner(requested: str, allowed: list[str] | None) -> str:
    """Which provider refines, honouring a request only if it is selected.

    An explicit provider_id is a convenience for scripts, not a way around the
    tick boxes -- so a request for a unit that is not selected is dropped and
    the normal choice is made instead.
    """
    requested = (requested or "").strip()
    if (
        requested
        and allowed
        and requested not in allowed
        and requested not in API_PROVIDER_UNIT
    ):
        requested = ""
    return requested or _refiner_id(allowed)


# The council's browser profiles are single-occupancy, so a refine that ran
# while a run or a brainstorm round was in flight would fight the same profile
# lock. Cheap to check here, and a clear 409 beats an opaque Playwright error.
def _profiles_busy() -> bool:
    return any(
        not s.get("done") for s in (*_runs.values(), *_brainstorm_jobs.values())
    )


@app.post("/api/refine")
async def refine_prompt(
    question: str = Form(...),
    provider_id: str = Form(""),
    providers: str = Form(""),
    kind: str = Form(""),
    skip_api: str = Form(""),
):
    """Rewrite the composer's text into a sharper prompt, via one model.

    Synchronous rather than the POST-then-SSE shape the council uses: this is
    ONE provider doing ONE short turn, so it lands in the same order of time as
    a single chat message. A job id and a stream would be machinery around a
    request that finishes before the stream could be opened.

    Runs on the Gemini API by default (see REFINER_PROVIDER_ID) rather than a
    browser member, because the browser path spent seconds launching Chrome and
    polling for a stable answer to rewrite one sentence. `providers` is the
    units currently selected and constrains every choice here, the API refiner
    included -- see _refiner_id. Pass provider_id to force a specific member,
    which is honoured only if that member is selected too.

    skip_api=1 is what magi.html sends since 2026-10-28: it refines on the
    personal-ai worker first (the person's Notebook Gemini key, Workers AI
    behind it) and comes here only when that failed or Gemini is unticked --
    so this engine's .env key is not used, and a browser unit refines.
    """
    q = question.strip()
    if not q:
        raise HTTPException(400, "question is required")

    _reload_settings()

    allowed = [p for p in providers.split(",") if p] or None
    try:
        pid = _resolve_refiner(provider_id, allowed)
        if skip_api and pid in API_PROVIDER_UNIT:
            pid = studio_engine.pick_generator_id(settings, None, allowed)
        provider = build_provider(settings, pid)
    except (KeyError, ValueError) as e:
        raise HTTPException(400, str(e))

    # Only browser members contend for a single-occupancy profile. An API
    # refiner holds no profile, so it can run while the council works -- which
    # is the point: you can sharpen your next question without waiting.
    if provider.kind != "api" and _profiles_busy():
        raise HTTPException(
            409,
            "The council is working right now -- wait for it to finish, then refine.",
        )

    ctx = RunContext(run_id=f"refine-{uuid.uuid4().hex[:8]}", question=q)
    # kind="code": Code Mode's composer -- the rewrite is for a coding agent.
    text, ok, error, ms = await refine_engine.refine(
        provider, q, ctx, kind="code" if kind == "code" else "")

    if not ok:
        raise HTTPException(502, error or "The refiner did not return a rewrite.")

    return {
        "refined": text,
        "original": q,
        "provider_id": provider.id,
        "display_name": provider.display_name,
        "latency_ms": ms,
    }


# ── accounts ────────────────────────────────────────────────────────────────
# Which account each unit is signed in as, and how to change it. See
# magi/accounts.py for why none of this scrapes an email address.
#
# Everything here drives a browser ON THE ENGINE DEVICE. A phone can start a
# sign-in, but the window opens where the profiles live, which is the only
# place it could possibly open -- so the console says so rather than leaving
# someone watching a phone for a window that is never coming.

_logins: dict[str, accounts_mod.LoginJob] = {}


@app.get("/api/chairman")
async def get_chairman():
    """Who chairs, and who could.

    `order` is the fallback chain as configured, so the console can say what
    happens if the chairman is not among the units you have selected.
    """
    _reload_settings()
    return {
        "chairman": settings.chairman.provider_id,
        "override": accounts_mod.chairman_override(),
        "fallback_order": settings.chairman.fallback_order,
        "min_members": settings.chairman.min_members,
    }


@app.post("/api/chairman")
async def put_chairman(provider_id: str = Form("")):
    """Choose the chairman, or send an empty id to go back to the config's."""
    _reload_settings()
    pick = provider_id.strip()
    if pick and pick not in settings.sites:
        raise HTTPException(404, f"Unknown unit {pick!r}")
    accounts_mod.set_chairman(pick)
    _reload_settings()
    return {"chairman": settings.chairman.provider_id,
            "override": accounts_mod.chairman_override()}


@app.get("/api/accounts")
async def list_accounts():
    _reload_settings()
    # Off the event loop: measuring a profile reads its whole folder, and on
    # the loop that froze every other request (accounts.SIZE_TTL_S).
    return await asyncio.to_thread(accounts_mod.listing, settings)


@app.post("/api/accounts/{site_id}/label")
async def label_account(site_id: str, label: str = Form("")):
    if site_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {site_id!r}")
    return accounts_mod.set_label(site_id, label)


@app.post("/api/accounts/{site_id}/check")
async def check_account(site_id: str):
    """One browser, one unit, on request.

    Opening seven to render a settings tab would be absurd, so the listing
    reads the filesystem and this is the live answer for a single unit.
    """
    _reload_settings()
    if site_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {site_id!r}")
    if _profiles_busy():
        raise HTTPException(
            409, "The council is working right now — wait for it to finish."
        )
    return await accounts_mod.check(settings, site_id)


@app.post("/api/accounts/{site_id}/signout")
async def signout_account(site_id: str):
    if site_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {site_id!r}")
    if _profiles_busy():
        raise HTTPException(
            409, "The council is working right now — wait for it to finish."
        )
    return accounts_mod.sign_out(site_id)


@app.post("/api/accounts/{site_id}/login")
async def start_login(site_id: str):
    """Open a sign-in window on the engine device.

    One at a time per unit: two windows onto the same profile directory means
    Chrome refuses the second with a profile lock, and the first one's session
    is what you were half-way through typing into.
    """
    _reload_settings()
    if site_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {site_id!r}")
    if _profiles_busy():
        raise HTTPException(
            409, "The council is working right now — wait for it to finish, then sign in."
        )
    live = _logins.get(site_id)
    if live and live.state in ("opening", "waiting"):
        return live.snapshot()

    job = accounts_mod.LoginJob(site_id=site_id)
    _logins[site_id] = job
    asyncio.create_task(accounts_mod.run_login(settings, job))
    return job.snapshot()


@app.get("/api/accounts/{site_id}/login")
async def login_status(site_id: str):
    job = _logins.get(site_id)
    if not job:
        raise HTTPException(404, "No sign-in is running for that unit.")
    return job.snapshot()


@app.post("/api/accounts/{site_id}/login/cancel")
async def cancel_login(site_id: str):
    job = _logins.get(site_id)
    if not job:
        raise HTTPException(404, "No sign-in is running for that unit.")
    job.cancel.set()
    return job.snapshot()


@app.post("/api/doctor")
async def doctor(
    request: Request,
    provider_ids: list[str] | None = None,
    providers: str = Form(""),
):
    """Check the selectors still match, for the units that are SELECTED.

    A doctor pass opens a real Chrome against each site it checks, signed in as
    you. Running it across every configured site meant unticking a unit did not
    stop MAGI driving it -- the one place in the console that still did. A unit
    you are not using is also a unit whose selectors you do not need to know
    about, so scoping this loses nothing and honours the tick box.

    `providers` (form) is what the console sends; `provider_ids` (json) is kept
    so scripts and the older shape keep working.
    """
    picked = provider_ids or [p for p in providers.split(",") if p] or None
    providers = build_providers(settings, picked)

    # Checked in PARALLEL, for the same reason the council fans out in
    # parallel: each unit drives its own browser profile against a DIFFERENT
    # service, so nothing is being hammered. Sequentially this was one real
    # Chrome launch after another -- roughly half a minute each, so four units
    # meant two minutes of staring at a spinner. That is long enough that the
    # doctor stopped being something you just run.
    async def _one(p):
        t0 = time.monotonic()
        r = await p.health_check()
        return r, int((time.monotonic() - t0) * 1000)

    checks = [asyncio.create_task(_one(p)) for p in providers]
    gathered = asyncio.gather(*checks, return_exceptions=True)

    async def _cancel_when_client_leaves() -> None:
        """Kill every in-flight check the moment the browser aborts the fetch.

        Checking is_disconnected only BETWEEN providers -- which is what this
        did before -- meant Stop waited for the current unit to finish, and a
        single health check runs for tens of seconds. Pressing Stop and
        watching nothing happen is indistinguishable from a Stop button that
        does not work, which is exactly how it was reported.

        Cancelling unwinds launcher.launch's context manager, so the browsers
        it opened are closed rather than left orphaned holding profile locks.
        """
        while not gathered.done():
            if await request.is_disconnected():
                for c in checks:
                    c.cancel()
                return
            await asyncio.sleep(0.35)

    watcher = asyncio.create_task(_cancel_when_client_leaves())
    try:
        results = await gathered
    except asyncio.CancelledError:
        return []
    finally:
        watcher.cancel()

    out = []
    for p, res in zip(providers, results):
        if isinstance(res, asyncio.CancelledError):
            continue
        # What runs have hit lately -- usage limits above all, which an idle
        # page almost never shows.
        recent = await usage.recent(settings.db_path, p.id, p.site.rate_limit_selectors)
        # A doctor pass IS a check: the units panel shows what it saw, and the
        # card's limit section reads the same verdict the panel does (U3).
        if not isinstance(res, BaseException):
            units.save_check(settings.db_path, p.id, res[0])
        unit = await units.unit(settings.db_path, p)
        if isinstance(res, BaseException):
            out.append({
                "provider_id": p.id, "display_name": p.display_name,
                "reachable": False, "logged_in": False, "challenged": False,
                "usable": False, "error": str(res)[:300], "notes": [],
                "selectors": [], "duration_ms": 0, "limit": "", "recent": recent,
                "unit": unit,
            })
            continue
        r, ms = res
        out.append(
            {
                "provider_id": r.provider_id,
                "display_name": r.display_name,
                "reachable": r.reachable,
                "logged_in": r.logged_in,
                "challenged": r.challenged,
                "usable": r.usable,
                "error": r.error,
                "notes": r.notes,
                # How long this unit took to open and probe. A unit that is
                # "fine" but took 50 seconds is on its way to timing out mid
                # run, and nothing else in the console would tell you.
                "duration_ms": ms,
                "limit": r.limit,
                "model": r.model,
                "recent": recent,
                "unit": unit,
                "selectors": [
                    {
                        "field": s.field,
                        "matched": s.matched,
                        "count": s.count,
                        "ok": s.ok,
                        # `status` is what the UI should colour on: a bare
                        # ok=False conflates a broken selector with one that
                        # simply cannot match on an idle page.
                        "status": s.status,
                        "note": s.note,
                        "stale": bool(s.ok and s.tried and s.matched != s.tried[0]),
                        "tried": len(s.tried),
                        # The preferred candidate, so the UI can say exactly
                        # what to put where: a stale field's fix is "move the
                        # matched selector above this one in selectors.yaml".
                        "preferred": s.tried[0] if s.tried else "",
                    }
                    for s in r.selectors
                ],
            }
        )
    return out


# ── units: limits and model (Phase U3) ──────────────────────────────────────
@app.get("/api/units/usage")
async def units_usage():
    """Every unit's limit state and model, from what this engine has already
    seen -- runs, Brainstorm turns, the last check, and for Claude (Pro) Code
    Mode's usage numbers for the same account. Opens no browser; see
    engine/units.py. Per profile: the database and the checks file live in
    the profile's own data folder."""
    providers = build_providers(settings)
    return {"ok": True, "units": await units.all_units(settings.db_path, providers)}


@app.post("/api/units/{provider_id}/check")
async def units_check(provider_id: str):
    """Look at ONE unit now: opens its site in a browser (the doctor's probe,
    signed in as you, nothing sent) and keeps what it saw. Only ever on a
    tap -- nothing runs this on a timer."""
    from .browser import launcher

    if provider_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {provider_id!r}.")
    if launcher.in_use(provider_id):
        # Waiting for the lock would hang the tap until the run ends, and the
        # run is about to report on this unit anyway.
        return {"ok": False, "error": "busy",
                "message": "This unit is busy in a run. Its result will show here when it finishes."}
    p = build_providers(settings, [provider_id])[0]
    try:
        r = await p.health_check()
    except Exception as e:  # noqa: BLE001 -- say what happened, keep the old reading
        return {"ok": False, "error": "check_failed", "message": str(e)[:300],
                "unit": await units.unit(settings.db_path, p)}
    rec = units.save_check(settings.db_path, provider_id, r)
    return {"ok": rec["reachable"], "error": "" if rec["reachable"] else "unreachable",
            "message": rec["error"], "unit": await units.unit(settings.db_path, p)}


# ── units: daily Claude and Codex kickstarts ──────────────────────────────────
def _kickstart_or_404(unit: str):
    from .engine import kickstart
    agent = {"claude-pro": "claude", "chatgpt": "codex"}.get(unit)
    if not agent or not kickstart.available(agent):
        raise HTTPException(404, "The daily kickstart needs an eligible account "
                                 "signed in to this profile's Code Mode.")
    return kickstart, agent


@app.post("/api/units/{unit}/kickstart")
async def units_kickstart_save(unit: str, request: Request):
    """Save the settings and re-evaluate the schedule."""
    ks, agent = _kickstart_or_404(unit)
    try:
        body = await request.json()
    except Exception:
        body = {}
    body = body if isinstance(body, dict) else {}
    try:
        ks.save_config({k: body[k] for k in ("enabled", "message", "not_before", "week_cap")
                        if k in body}, agent)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    # Re-decide at once, so the status line matches the new settings.
    return {"ok": True, "kickstart": await ks.tick(agent=agent)}


@app.post("/api/units/{unit}/kickstart/run")
async def units_kickstart_run(unit: str):
    """Send the kickstart now, subject to usage caps and limits."""
    ks, agent = _kickstart_or_404(unit)
    return {"ok": True, "kickstart": await ks.tick(force=True, agent=agent)}


# ── units: Claude and Codex reset times -> TaskHub ──────────────────────────
@app.post("/api/units/{agent}/resets")
async def units_resets_save(agent: str, request: Request):
    """Save any of enabled, notify, weekly, then push at once so TaskHub
    matches the new settings (turning it off removes the events and the
    reminders)."""
    from .engine import claude_resets
    if agent not in claude_resets.AGENTS or not claude_resets.available():
        raise HTTPException(404, "Reset times are available for Claude and Codex on Tony's or Veda's TaskHub.")
    try:
        body = await request.json()
    except Exception:
        body = {}
    claude_resets.save_config(body if isinstance(body, dict) else {}, agent)
    return {"ok": True, "resets_push": await claude_resets.tick(force=True, agent=agent)}


# ── TradeHub's standing prompts (engine/autoprompts.py) ─────────────────────
def _autoprompt_engine() -> dict:
    """The engine's own functions, handed to autoprompts so it never imports
    this module: a council is started exactly as POST /api/runs starts one."""
    async def start_run(question: str, units: list[str]) -> str:
        res = await create_run(question=question, providers=",".join(units), files=[],
                               session="", turn=0, context="")
        return res["run_id"]

    def is_done(run_id: str) -> bool:
        st = _runs.get(run_id)
        return st is None or bool(st.get("done"))

    async def get_run_rec(run_id: str):
        return await db.get_run(run_id)

    def busy() -> bool:
        return any(not st.get("done") and not st["cancel"].is_set() for st in _runs.values())

    return dict(start_run=start_run, get_run=get_run_rec, is_done=is_done,
                available=lambda: list(settings.enabled_site_ids()), busy=busy)


@app.get("/api/autoprompts")
async def autoprompts_status():
    """When each standing prompt runs next and how the last one went."""
    from .engine import autoprompts
    return autoprompts.status()


@app.post("/api/autoprompts/run")
async def autoprompts_run(job: str = ""):
    """Run one now (job=movers|weekly), whatever the clock says."""
    from .engine import autoprompts
    if job not in autoprompts.JOBS:
        raise HTTPException(400, "job must be movers or weekly")
    if autoprompts.active_profile() != autoprompts.PROFILE:
        raise HTTPException(404, "TradeHub's prompts run on Tony's engine only.")
    asyncio.create_task(autoprompts.tick(force=job, **_autoprompt_engine()))
    return {"ok": True, "started": job}


# ── units: choose the model (Phase U4) ──────────────────────────────────────
def _unit_menu(provider_id: str) -> dict:
    p = build_providers(settings, [provider_id])[0]
    return {"ok": True, "id": provider_id, **units.menu(p)}


@app.get("/api/units/{provider_id}/models")
async def units_models(provider_id: str):
    """What this unit's picker offers and what you chose. No browser."""
    if provider_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {provider_id!r}.")
    return _unit_menu(provider_id)


@app.post("/api/units/{provider_id}/model")
async def units_set_model(provider_id: str, request: Request):
    """Choose the model this unit is asked for, per person (accounts.json is
    in the profile's data folder). An empty pick is "Site default". Takes
    effect on the unit's next turn; nothing opens now."""
    from . import accounts
    from .browser import picker

    if provider_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {provider_id!r}.")
    try:
        body = await request.json()
    except Exception:
        body = {}
    body = body if isinstance(body, dict) else {}
    want = {"id": str(body.get("id") or ""), "name": str(body.get("name") or "")}
    if (want["id"] or want["name"]) and not picker.has_picker(settings.sites[provider_id]):
        raise HTTPException(400, "This site has no model picker; it answers on its default.")
    accounts.set_model(provider_id, want)
    picker.forget(provider_id)
    return _unit_menu(provider_id)


@app.post("/api/units/{provider_id}/effort")
async def units_set_effort(provider_id: str, request: Request):
    """Choose this unit's effort / thinking, per person: a level (Claude),
    "on"/"off" (Gemini, ChatGPT, DeepSeek), or "" for Site default. Takes
    effect on the unit's next turn; nothing opens now."""
    from . import accounts
    from .browser import picker

    if provider_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {provider_id!r}.")
    try:
        body = await request.json()
    except Exception:
        body = {}
    value = str((body if isinstance(body, dict) else {}).get("value") or "").strip()
    site = settings.sites[provider_id]
    allowed = picker.effort_options(site)
    if value and value not in allowed:
        raise HTTPException(400, "This unit offers no such choice." if allowed
                            else "This site has no effort or thinking control.")
    accounts.set_effort(provider_id, value)
    picker.forget(provider_id)
    return _unit_menu(provider_id)


@app.post("/api/units/{provider_id}/models/refresh")
async def units_refresh_models(provider_id: str):
    """Open the site once and read its picker, so the list is what THIS
    account offers (locked ones marked). Only ever on a tap."""
    from . import accounts
    from .browser import launcher

    if provider_id not in settings.sites:
        raise HTTPException(404, f"Unknown unit {provider_id!r}.")
    if launcher.in_use(provider_id):
        return {**_unit_menu(provider_id), "ok": False, "error": "busy",
                "message": "This unit is busy in a run. Refresh when it finishes."}
    p = build_providers(settings, [provider_id])[0]
    try:
        opts = await p.read_models()
    except Exception as e:  # noqa: BLE001 -- keep the old list, say why
        return {**_unit_menu(provider_id), "ok": False, "error": "refresh_failed",
                "message": str(e)[:300]}
    accounts.save_models(provider_id, opts)
    out = _unit_menu(provider_id)
    if not opts:
        out.update(ok=False, error="no_menu",
                   message="Its model menu did not open (signed out, or the site changed). The old list is kept.")
    return out


# ── the UI ───────────────────────────────────────────────────────────────────
# magi.html is a single self-contained file at the A1 repo root, exactly like
# every other program in the suite -- there is no build step and no bundle, so
# there is nothing to mount under /assets and nothing to rebuild when the UI
# changes. Serving it here gives the local case a SAME-ORIGIN page, which skips
# CORS and Private Network Access entirely: open http://127.0.0.1:8000 and it
# just works. The same file served from GitHub Pages is the remote case.
_UI = ROOT.parent / "magi.html"


@app.get("/")
async def index():
    if not _UI.is_file():
        return JSONResponse(
            {"detail": f"magi.html not found at {_UI}"}, status_code=404
        )
    # Never cache. The file is edited in place and keeps one URL forever, so a
    # cached copy pins the browser to an old UI against a new backend with no
    # error anywhere to explain it -- editing then appears to do nothing.
    return FileResponse(
        _UI,
        media_type="text/html",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )
