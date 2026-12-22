"""Shared test setup: nothing a test does may land in the engine's own data."""

import os

import pytest

# ...nor in ORCA's: MAGI's usage client (code/agents/orca_usage.py) never asks this PC's real ORCA in a test.
os.environ["ORCA_USAGE_TAKEOVER"] = "0"
# ...and never reads or writes this PC's real handover files (engine/handover.py).
import tempfile as _tempfile

os.environ["ORCA_HANDOVER_DIR"] = _tempfile.mkdtemp(prefix="magi-handover-test-")


@pytest.fixture(autouse=True)
def _map_cache_in_tmp(tmp_path_factory, monkeypatch):
    # Track V7: context.plan() caches each folder's project map in the
    # engine's data folder; a test's scratch folders must not end up there.
    from magi.code.agents import symbols
    d = tmp_path_factory.mktemp("maps")
    monkeypatch.setattr(symbols, "_cache_file", lambda root: d / "map.json")


@pytest.fixture(autouse=True)
def _no_sandbox_links_from_scratch_homes(monkeypatch):
    # slots.share_sandbox junctions a Codex home's sandbox folders to the real
    # ~/.codex. A test's scratch slot must not get one; a real slot (the live
    # sandbox tests) keeps the real behaviour.
    import tempfile
    from pathlib import Path
    from magi.code.agents import slots
    real = slots.share_sandbox
    tmp = Path(tempfile.gettempdir()).resolve()

    def guarded(home):
        try:
            if home is not None and Path(home).resolve().is_relative_to(tmp):
                return None
        except OSError:
            return None
        return real(home)

    guarded.real = real   # for the tests of share_sandbox itself
    monkeypatch.setattr(slots, "share_sandbox", guarded)
