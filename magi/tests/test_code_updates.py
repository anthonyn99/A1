"""Keeping Claude Code and Codex current (updates.py).

No real update runs here: `proc.run` is scripted, and the CLI's version is
whatever the script says it is before and after.
"""

from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

import pytest

from magi.code.agents import claude_cli as CC
from magi.code.agents import codex_cli as CX
from magi.code.agents import login, models as M, slots, updates as U


@pytest.fixture
def world(tmp_path, monkeypatch):
    """Both CLIs installed at old versions, npm at hand, nothing running."""
    monkeypatch.setattr(M, "data_dir", lambda: tmp_path)
    monkeypatch.setattr(slots, "cli_path", lambda a: f"C:/npm/{a}.cmd")
    monkeypatch.setattr(U, "_npm", lambda: "C:/node/npm.cmd")
    monkeypatch.setattr(U, "JOBS", {})
    monkeypatch.setattr(U, "_latest", {})
    monkeypatch.setattr(U, "_last_auto", {})
    monkeypatch.setattr(M, "_cli_ver", {})
    monkeypatch.setattr(login, "JOBS", {})
    from magi.code import tasks
    monkeypatch.setattr(tasks, "running", lambda: [])
    w = SimpleNamespace(installed={"claude": "2.1.278", "codex": "0.155.1"},
                        published={"claude": "2.1.281", "codex": "0.156.1"},
                        calls=[], envs=[], fail=False)

    def run(argv, **kw):
        w.calls.append(list(argv))
        exe = argv[0]
        if argv[1:] == ["--version"]:
            agent = "claude" if "claude" in exe else "codex"
            return SimpleNamespace(returncode=0, stdout=f"{w.installed[agent]} (x)\n", stderr="")
        if argv[1:2] == ["view"]:
            agent = "claude" if "claude-code" in argv[2] else "codex"
            return SimpleNamespace(returncode=0, stdout=w.published[agent] + "\n", stderr="")
        # the update itself
        w.envs.append(kw.get("env") or {})
        agent = "claude" if "claude" in exe else "codex"
        if w.fail:
            return SimpleNamespace(returncode=1, stdout="", stderr="EBUSY: resource busy or locked")
        w.installed[agent] = w.published[agent]
        return SimpleNamespace(returncode=0, stdout="Successfully updated", stderr="")
    monkeypatch.setattr(U.proc, "run", run)
    monkeypatch.setattr(M, "proc", U.proc, raising=False)
    import magi.proc as P
    monkeypatch.setattr(P, "run", run)
    return w


def test_status_says_how_far_behind(world):
    st = U.status("claude", check=True)
    assert (st["installed"], st["latest"], st["outdated"]) == ("2.1.278", "2.1.281", True)
    world.installed["claude"] = "2.1.281"
    M.cli_version("claude", fresh=True)
    assert U.status("claude")["outdated"] is False


def test_the_latest_version_is_asked_of_npm_at_most_every_few_hours(world):
    U.latest("codex")
    U.latest("codex")
    asks = lambda: sum(1 for c in world.calls if c[1:3] == ["view", "@openai/codex"])  # noqa: E731
    assert asks() == 1
    U.latest("codex", force=True)
    assert asks() == 2


def test_a_model_waiting_on_the_cli_is_named(world):
    M.note_cli_min("claude-opus-5-5", "2.1.280")
    assert [w["id"] for w in U.status("claude")["waiting"]] == ["claude-opus-5-5"]
    world.installed["claude"] = "2.1.281"
    M.cli_version("claude", fresh=True)
    assert U.status("claude")["waiting"] == []


def test_update_claude_with_its_own_updater(world, monkeypatch):
    monkeypatch.setenv("DISABLE_AUTOUPDATER", "1")          # as a MAGI task run has it
    job = U.start("claude", wait=True)
    assert job.state == "done" and (job.before, job.after) == ("2.1.278", "2.1.281")
    assert "Updated Claude Code from 2.1.278 to 2.1.281" in job.text
    assert ["C:/npm/claude.cmd", "update"] in world.calls
    assert "DISABLE_AUTOUPDATER" not in world.envs[-1], "MAGI's runs switch it off; the update must not"
    assert M.cli_version("claude") == "2.1.281", "the new version is read at once, not in 10 minutes"


def test_update_codex_through_npm(world):
    job = U.start("codex", wait=True)
    assert job.state == "done" and job.after == "0.156.1"
    # The exact version that has a build for this PC -- never "@latest".
    assert ["C:/node/npm.cmd", "install", "-g", "@openai/codex@0.156.1"] in world.calls


def test_a_failed_update_says_why(world):
    world.fail = True
    job = U.start("claude", wait=True)
    assert job.state == "failed" and "EBUSY" in job.text


def test_never_while_a_task_runs(world, monkeypatch):
    from magi.code import tasks
    monkeypatch.setattr(tasks, "running", lambda: ["t"])
    with pytest.raises(ValueError, match="task is running"):
        U.start("claude")
    assert not any(c[1:] == ["update"] for c in world.calls)


def test_never_during_a_sign_in(world):
    login.JOBS["j"] = SimpleNamespace(state="waiting")
    with pytest.raises(ValueError, match="sign-in"):
        U.start("codex")


def test_an_agent_sits_out_while_its_cli_is_replaced(world):
    U.JOBS["claude"] = U.Job(agent="claude")                  # running
    ok, why = asyncio.run(CC.ClaudeCLIAgent("system").available())
    assert not ok and "being updated" in why
    U.JOBS["codex"] = U.Job(agent="codex")
    ok, why = asyncio.run(CX.CodexCLIAgent("c1").available())
    assert not ok and "being updated" in why


def test_auto_updates_when_idle_and_behind(world):
    started = U.auto_tick()
    assert sorted(started) == ["claude", "codex"]
    for j in list(U.JOBS.values()):
        for _ in range(100):
            if j.state != "running":
                break
            time.sleep(0.02)
    assert world.installed == world.published


def test_auto_update_can_be_turned_off(world):
    M.set_auto_update(False)
    assert U.auto_tick() == []
    assert not any(c[1:2] == ["view"] for c in world.calls), "off means not even a check"


def test_auto_update_waits_for_idle(world, monkeypatch):
    from magi.code import tasks
    monkeypatch.setattr(tasks, "running", lambda: ["t"])
    assert U.auto_tick() == []


def test_auto_checks_every_few_hours_unless_a_model_is_waiting(world):
    world.published = dict(world.installed)          # nothing newer
    now = time.time()
    assert U.auto_tick(now) == []
    views = sum(1 for c in world.calls if c[1:2] == ["view"])
    assert U.auto_tick(now + 600) == [] and sum(1 for c in world.calls if c[1:2] == ["view"]) == views
    M.note_cli_min("claude-opus-5-5", "2.1.280")      # a model is now waiting
    world.published["claude"] = "2.1.281"
    U._latest.clear()
    assert U.auto_tick(now + 700) == ["claude"]


def test_the_switch_is_validated(world):
    with pytest.raises(ValueError):
        M.set_auto_update("yes")
    assert M.prefs()["auto_update"] is True



def test_a_codex_version_with_no_build_for_this_pc_is_never_installed(world, monkeypatch):
    """Found 2026-10-08: Codex 0.162.0 shipped with no Windows build; npm
    installed it without complaint and Codex crashed on every start."""
    run = U.proc.run

    def no_build(argv, **kw):
        if argv[1:2] == ["view"] and argv[2].endswith("-" + U._platform_tag()):
            return SimpleNamespace(returncode=1, stdout="", stderr="npm error 404")
        return run(argv, **kw)
    monkeypatch.setattr(U.proc, "run", no_build)
    import magi.proc as P
    monkeypatch.setattr(P, "run", no_build)
    st = U.status("codex", check=True)
    assert st["latest"] == "" and st["outdated"] is False, "not offered at all"
    U.start("codex", wait=True)
    assert not any(c[1:3] == ["install", "-g"] and "latest" in c[3] for c in world.calls)


def test_an_update_that_leaves_codex_unable_to_start_is_undone(world, monkeypatch):
    run = U.proc.run

    def broken(argv, **kw):
        if argv[1:] == ["--version"] and "codex" in argv[0] and world.installed["codex"] == "0.156.1":
            return SimpleNamespace(returncode=1, stdout="", stderr="Error: Missing optional dependency. Node.js v24.15.0")
        if argv[1:3] == ["install", "-g"] and argv[3] == "@openai/codex@0.155.1":
            world.calls.append(list(argv))
            world.installed["codex"] = "0.155.1"
            return SimpleNamespace(returncode=0, stdout="", stderr="")
        return run(argv, **kw)
    monkeypatch.setattr(U.proc, "run", broken)
    import magi.proc as P
    monkeypatch.setattr(P, "run", broken)
    job = U.start("codex", wait=True)
    assert job.state == "failed" and "Codex 0.155.1 was put back" in job.text
    assert ["C:/node/npm.cmd", "install", "-g", "@openai/codex@0.155.1"] in world.calls
    assert M.cli_version("codex", fresh=True) == "0.155.1"


def test_a_crashing_cli_has_no_version(world, monkeypatch):
    import magi.proc as P
    monkeypatch.setattr(P, "run", lambda argv, **kw: SimpleNamespace(
        returncode=1, stdout="Node.js v24.15.0", stderr=""))
    assert M.cli_version("codex", fresh=True) == ""


def test_a_codex_that_no_longer_starts_is_repaired(world, monkeypatch):
    """A broken install has no version, so it never looks behind: repaired
    by reinstalling the newest version that has a build for this PC."""
    monkeypatch.setattr(U, "_last_repair", {})
    run = U.proc.run
    state = {"broken": True}

    def r(argv, **kw):
        if argv[1:] == ["--version"] and "codex" in argv[0] and state["broken"]:
            return SimpleNamespace(returncode=1, stdout="", stderr="Missing optional dependency")
        if argv[1:3] == ["install", "-g"] and "codex" in argv[3]:
            state["broken"] = False
        return run(argv, **kw)
    monkeypatch.setattr(U.proc, "run", r)
    import magi.proc as P
    monkeypatch.setattr(P, "run", r)
    started = U.auto_tick(now=1_000_000)
    assert "codex" in started
    U.JOBS["codex"]._thread_join = None
    for _ in range(50):
        if U.JOBS["codex"].state != "running":
            break
        import time as _t
        _t.sleep(0.05)
    assert ["C:/node/npm.cmd", "install", "-g", "@openai/codex@0.156.1"] in world.calls
    assert U.auto_tick(now=1_000_100) == [], "not again within 30 minutes"


def test_a_half_installed_codex_with_no_command_is_still_repaired(world, monkeypatch, tmp_path):
    """2026-12-22: an install stopped half way left @openai/codex on disk with no `codex` command. MAGI took that
    for "not installed", so neither the rollback nor the repair ever ran. Now it is repaired, and the npm leftover
    folder that makes the next install fail is removed first."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    pkg = tmp_path / "AppData" / "npm" / "node_modules" / "@openai"
    (pkg / "codex").mkdir(parents=True)
    (pkg / ".codex-UYrlZWRT" / "bin").mkdir(parents=True)
    (pkg / "codex-other").mkdir()
    gone = {"cmd": True}
    monkeypatch.setattr(slots, "cli_path", lambda a: None if a == "codex" and gone["cmd"] else f"C:/npm/{a}.cmd")
    monkeypatch.setattr(U, "_last_repair", {})
    run = U.proc.run

    def r(argv, **kw):
        if argv[1:3] == ["install", "-g"] and "codex" in argv[3]:
            gone["cmd"] = False
        return run(argv, **kw)
    monkeypatch.setattr(U.proc, "run", r)
    import magi.proc as P
    monkeypatch.setattr(P, "run", r)
    assert U._codex_left_behind()
    assert "codex" in U.auto_tick(now=2_000_000)
    for _ in range(100):
        if U.JOBS["codex"].state != "running":
            break
        time.sleep(0.05)
    assert any(c[1:3] == ["install", "-g"] for c in world.calls)
    assert not (pkg / ".codex-UYrlZWRT").exists() and (pkg / "codex-other").exists()
    assert "codex:" in (tmp_path / "cli_updates.log").read_text(encoding="utf-8")


def test_codex_never_installed_is_not_repaired(world, monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    monkeypatch.setattr(slots, "cli_path", lambda a: None if a == "codex" else f"C:/npm/{a}.cmd")
    assert not U._codex_left_behind()
    with pytest.raises(ValueError):
        U.start("codex")
