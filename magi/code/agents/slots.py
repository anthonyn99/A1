"""Account slots for the CLI agents: any account, per agent.

Each CLI keeps its login in a directory, and both CLIs let that directory be
chosen:

    Claude Code   CLAUDE_CONFIG_DIR  -> <dir>/.credentials.json
    Codex         CODEX_HOME         -> <dir>/auth.json

So a slot is just a directory, the same way a browser unit's account is its
Chrome profile directory. Codex is therefore NOT tied to the ChatGPT account
the council's ChatGPT unit uses -- its slot is signed in on its own, to any
ChatGPT account -- and an agent can have several slots, which is what lets the
chain rotate through ACCOUNTS before it moves on to a different model.

One special slot: Claude's `system`, which points at this PC's existing Claude
Code login (~/.claude). It exists so Code Mode works on day one without
anyone having to sign anything in. It is never deleted by MAGI.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

from ... import proc
from ...settings import profiles_dir

AGENTS = ("claude", "codex")
SYSTEM_SLOT = "system"
_SLOT_OK = re.compile(r"^[a-z0-9][a-z0-9_-]{0,23}$")


def _magi_root() -> Path:
    return profiles_dir() / "cli"


def orca_root() -> Path:
    """Where the logins live since 2026-12-22: ORCA's folder, outside every repository
    (%LOCALAPPDATA%\\orch\\logins\\<profile>, ORCA app/usage/logins.py; ORCA docs/usage-move.md Phase 3)."""
    from ...settings import active_profile

    base = os.environ.get("ORCA_LOGINS_ROOT") or str(
        Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "orch" / "logins")
    return Path(base) / active_profile()


def _has_logins(d: Path) -> bool:
    try:
        return d.is_dir() and any(c.is_dir() and "-" in c.name for c in d.iterdir())
    except OSError:
        return False


def cli_root() -> Path:
    """ORCA's folder once the logins moved there (`move_logins`); MAGI's own only until then (a login in use at the
    engine's start kept them all where they were)."""
    old = _magi_root()
    d = old if _has_logins(old) else orca_root()
    d.mkdir(parents=True, exist_ok=True)
    return d


def tell_orca_where_magi_is() -> None:
    """%LOCALAPPDATA%\\orch\\magi.json: this MAGI's folder, so ORCA finds its data wherever A1 was cloned
    (ORCA app/usage/logins.py magi_root). A path, nothing secret."""
    from ...settings import ROOT

    p = orca_root().parent.parent / "magi.json"
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        want = json.dumps({"root": str(ROOT)})
        if not p.is_file() or p.read_text(encoding="utf-8") != want:
            p.write_text(want, encoding="utf-8")
    except OSError:
        pass


def move_logins() -> list[str]:
    """Move this profile's logins from MAGI's folder into ORCA's. By rename on the same drive (the sandbox junctions
    inside move with them), never a copy; all or nothing: a folder in use (a CLI running in it) keeps them all where
    they are until the next start. Run at engine start, before any run. MAGI's emptied folder goes too.
    Returns what moved."""
    src, dst = _magi_root(), orca_root()
    moved: list[str] = []
    if not src.is_dir():
        return moved
    try:
        dst.mkdir(parents=True, exist_ok=True)
        children = sorted(src.iterdir())
    except OSError:
        return moved
    children = [c for c in children if (c.is_dir() and "-" in c.name) or c.name == "labels.json"]
    if not children:
        _drop_if_empty(src)
        return moved
    if any((dst / c.name).exists() for c in children):
        return moved   # both folders hold one: never overwrite a login, never split them (left for a person)
    for c in children:
        target = dst / c.name
        try:
            os.rename(c, target)
            moved.append(c.name)
        except OSError:
            # One in use: all of them stay where they were (half moved would hide the moved ones: cli_root reads
            # one folder), and the next start tries again.
            for name in reversed(moved):
                try:
                    os.rename(dst / name, src / name)
                except OSError:
                    pass
            return []
    _drop_if_empty(src)
    return moved


def _drop_if_empty(d: Path) -> None:
    """MAGI's old login folder, once nothing is left in it (rmdir refuses a folder that is not empty)."""
    try:
        d.rmdir()
    except OSError:
        pass


def slot_dir(agent: str, slot: str) -> Path | None:
    """Where this slot's login lives. None means "the CLI's own default"."""
    if agent == "claude" and slot == SYSTEM_SLOT:
        return None
    return cli_root() / f"{agent}-{slot}"


def check_slot_name(slot: str) -> str:
    s = (slot or "").strip().lower()
    if not _SLOT_OK.match(s):
        raise ValueError("Use letters, digits, '-' or '_' (up to 24).")
    return s


def env_for(agent: str, slot: str) -> dict[str, str]:
    """The environment a CLI runs under for this slot.

    Starts from this process's environment and then removes what must not
    leak in: an API key in the environment would outrank the slot's login in
    both CLIs, silently billing an account nobody chose -- and the whole point
    of this is that nothing is billed per token.
    """
    env = dict(os.environ)
    for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
              "OPENAI_API_KEY", "CODEX_API_KEY"):
        env.pop(k, None)
    d = slot_dir(agent, slot)
    if agent == "claude":
        if d is not None:
            env["CLAUDE_CONFIG_DIR"] = str(d)
        # The agent's own shell commands cannot read the credentials it runs
        # on, so a prompt-injected "cat the token" has nothing to find.
        env["CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"] = "1"
        env["DISABLE_AUTOUPDATER"] = "1"
    elif agent == "codex":
        env["CODEX_HOME"] = str(d)
        share_sandbox(d)
        # Codex's unelevated sandbox cannot start anything under a WindowsApps
        # folder (Store apps and their aliases): "CreateProcessAsUserW failed:
        # 5 (Access is denied.)". With the Store PowerShell 7 on PATH, every
        # PowerShell command Codex ran failed, and tasks lived on Codex
        # falling back to cmd.exe (Veda's PC, 2026-10-02). Without those
        # entries it finds Windows PowerShell 5.1 in System32, verified live.
        for k in [k for k in env if k.upper() == "PATH"]:
            env[k] = os.pathsep.join(p for p in env[k].split(os.pathsep)
                                     if "windowsapps" not in re.split(r"[\\/]", p.lower()))
    return env


# ── one Codex sandbox for every CODEX_HOME ─────────────────────────────────
# Codex keeps its elevated sandbox's state in CODEX_HOME: the setup marker
# (.sandbox), the two sandbox accounts' passwords (.sandbox-secrets) and its
# helper copies (.sandbox-bin). The ACCOUNTS, CodexSandboxOffline/Online, are
# one pair per PC. So every home that ran setup set new passwords and left
# every other home's stored ones stale, and that home's next sandboxed
# command found "sandbox users missing or incompatible" and ran the setup
# again -- behind a Windows admin prompt. The shell (~/.codex) and each slot
# took turns: ~125 prompts on Tony's PC, 2026-09-24..10-14. Every slot's three
# folders are junctions to ~/.codex's instead, so one setup serves them all.
SANDBOX_DIRS = (".sandbox", ".sandbox-secrets", ".sandbox-bin")


def shared_codex_home() -> Path:
    """The home the agents' shell (code/shell.py) runs Codex's sandbox under:
    Codex's default, as it sets no CODEX_HOME."""
    return Path.home() / ".codex"


def share_sandbox(home: Path | None) -> None:
    """Point `home`'s sandbox folders at the shared ones. Never raises: a
    folder that cannot be replaced yet (a helper in it still running) is
    tried again on the next run."""
    # Only a slot that exists: a made folder would list as a slot.
    if os.name != "nt" or home is None or not home.is_dir():
        return
    shared = shared_codex_home()
    try:
        if home.resolve() == shared.resolve():
            return
    except OSError:
        return
    _adopt_newer_setup(home, shared)
    for name in SANDBOX_DIRS:
        link, target = home / name, shared / name
        try:
            if link.is_junction():
                continue
            target.mkdir(parents=True, exist_ok=True)
            if link.exists() or os.path.lexists(link):
                # This home's own copy: stale passwords, its own marker and
                # log. Nothing in it is needed once the shared one is used.
                shutil.rmtree(link) if link.is_dir() else link.unlink()
            proc.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(link), str(target)],
                     capture_output=True, timeout=20)
        except (OSError, subprocess.SubprocessError):
            continue


_MARKER = (".sandbox", "setup_marker.json")
_USERS = (".sandbox-secrets", "sandbox_users.json")


def _adopt_newer_setup(home: Path, shared: Path) -> None:
    """Before `home`'s own copy goes: when its setup is the newer one, its
    passwords are the ones Windows has now, so they become the shared copy --
    otherwise the switch itself would cost one more admin prompt. The marker
    and the passwords move together; they are one setup."""
    mine, theirs = home.joinpath(*_MARKER), shared.joinpath(*_MARKER)
    try:
        if home.joinpath(_MARKER[0]).is_junction() or not mine.is_file() \
                or not home.joinpath(*_USERS).is_file():
            return
        if theirs.is_file() and theirs.stat().st_mtime >= mine.stat().st_mtime:
            return
        for parts in (_USERS, _MARKER):
            shared.joinpath(parts[0]).mkdir(parents=True, exist_ok=True)
            shutil.copy2(home.joinpath(*parts), shared.joinpath(*parts))
    except OSError:
        pass


def cli_path(agent: str) -> str | None:
    """The executable, or None if it is not installed."""
    for name in (agent + ".cmd", agent + ".exe", agent):
        p = shutil.which(name)
        if p:
            return p
    return None


@dataclass
class SlotStatus:
    agent: str
    slot: str
    installed: bool
    signed_in: bool
    account: str = ""     # email where the CLI reports it
    plan: str = ""        # e.g. "pro"
    detail: str = ""
    label: str = ""       # what YOU call this account

    def to_dict(self) -> dict:
        return self.__dict__.copy()


# ── what you call an account ───────────────────────────────────────────────
# The slot name is a folder name: lowercase, no spaces, and fixed once the
# login is in it. The label is the name you actually read -- "Tony personal",
# "spare free account" -- and it is editable without touching the login, the
# same way a browser unit's account label is.

def _labels_path() -> Path:
    return cli_root() / "labels.json"


def labels() -> dict[str, str]:
    try:
        d = json.loads(_labels_path().read_text(encoding="utf-8"))
        return {str(k): str(v) for k, v in d.items()} if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def label_of(agent: str, slot: str) -> str:
    return labels().get(f"{agent}:{slot}", "")


def set_label(agent: str, slot: str, text: str) -> str:
    if agent not in AGENTS:
        raise ValueError(f"Unknown agent {agent!r}.")
    text = " ".join((text or "").split())[:40]
    d = labels()
    k = f"{agent}:{check_slot_name(slot)}"
    if text:
        d[k] = text
    else:
        d.pop(k, None)
    p = _labels_path()
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(d, indent=1), encoding="utf-8")
    tmp.replace(p)
    return text


def list_slots(agent: str) -> list[str]:
    out = [SYSTEM_SLOT] if agent == "claude" else []
    root = cli_root()
    for d in sorted(root.glob(f"{agent}-*")):
        if d.is_dir():
            name = d.name[len(agent) + 1:]
            if name and name != SYSTEM_SLOT:
                out.append(name)
    return out


def status(agent: str, slot: str, timeout: int = 20) -> SlotStatus:
    """Is this slot signed in, and as whom? No model call -- both CLIs answer
    this from their stored login."""
    st = _status(agent, slot, timeout)
    st.label = label_of(agent, slot)
    return st


def _status(agent: str, slot: str, timeout: int) -> SlotStatus:
    exe = cli_path(agent)
    if not exe:
        return SlotStatus(agent, slot, False, False,
                          detail=f"The {agent} CLI is not installed.")
    d = slot_dir(agent, slot)
    if d is not None and not d.exists():
        return SlotStatus(agent, slot, True, False, detail="Not signed in yet.")
    try:
        if agent == "claude":
            r = proc.run([exe, "auth", "status"], env=env_for(agent, slot),
                         capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                         stdin=subprocess.DEVNULL)
            try:
                data = json.loads(r.stdout or "{}")
            except ValueError:
                data = {}
            if data.get("loggedIn"):
                return SlotStatus(agent, slot, True, True,
                                  account=str(data.get("email") or ""),
                                  plan=str(data.get("subscriptionType") or ""))
            return SlotStatus(agent, slot, True, False, detail="Not signed in.")
        r = proc.run([exe, "login", "status"], env=env_for(agent, slot),
                     capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                     stdin=subprocess.DEVNULL)
        text = ((r.stdout or "") + (r.stderr or "")).strip()
        low = text.lower()
        if r.returncode == 0 and "not logged in" not in low:
            m = re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", text)
            return SlotStatus(agent, slot, True, True,
                              account=m.group(0) if m else "",
                              detail=text.splitlines()[0] if text else "")
        return SlotStatus(agent, slot, True, False, detail="Not signed in.")
    except subprocess.TimeoutExpired:
        return SlotStatus(agent, slot, True, False, detail="The status check timed out.")
    except Exception as exc:  # noqa: BLE001 -- the cause is what the UI shows
        return SlotStatus(agent, slot, True, False, detail=str(exc))


def create(agent: str, slot: str) -> Path:
    if agent not in AGENTS:
        raise ValueError(f"Unknown agent {agent!r}.")
    slot = check_slot_name(slot)
    if agent == "claude" and slot == SYSTEM_SLOT:
        raise ValueError("'system' is this PC's own Claude login and always exists.")
    d = slot_dir(agent, slot)
    d.mkdir(parents=True, exist_ok=True)
    return d


def remove(agent: str, slot: str) -> None:
    """Forget MAGI's copy of this login. Never touches the system slot."""
    if agent == "claude" and slot == SYSTEM_SLOT:
        raise ValueError("The system slot is this PC's own login; sign out of it in Claude Code.")
    d = slot_dir(agent, check_slot_name(slot))
    if d and d.exists() and d.parent == cli_root():
        shutil.rmtree(d, ignore_errors=True)
    set_label(agent, slot, "")


def login_argv(agent: str) -> list[str]:
    """What to run for a sign-in.

    Codex uses its device-code flow: it prints a code and a URL, and the sign
    in happens on ANY device -- including the phone you are holding, which is
    the only way signing in can work when you are not at the PC.
    """
    exe = cli_path(agent) or agent
    if agent == "codex":
        return [exe, "login", "--device-auth"]
    # --claudeai stated, not left to the default: the alternative, --console,
    # is Anthropic Console sign-in with API usage billing, and nothing in Code
    # Mode is billed per token. Claude has no device-code flow, so this opens
    # the sign-in page on the engine PC, like a browser unit's Sign in does.
    return [exe, "auth", "login", "--claudeai"]
