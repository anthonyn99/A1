"""
Tests for tts.py (the explainer's voice). No network: the voice service is
stubbed, and the cache points at a temp folder.

    python test_tts.py
"""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tts  # noqa: E402

passed = failed = 0


def t(name, cond, extra=None):
    global passed, failed
    if cond:
        passed += 1
        print("  ok   " + name)
    else:
        failed += 1
        print("  FAIL " + name + ("" if extra is None else "\n       " + repr(extra)[:300]))


tts.CACHE = Path(tempfile.mkdtemp(prefix="sos-test-tts-"))
calls = []


async def fake_speak(text, voice):
    calls.append(text)
    n = len(text.split())
    # 144-byte frames, like the real 48 kbps stream: 10 frames a word.
    return b"\xff" * (144 * 10 * n), [{"t": k * 240, "d": 200, "text": w} for k, w in enumerate(text.split())]

tts._speak = fake_speak
tts.available = lambda: True

print("\nsynth")
out = tts.synth(["Hello there.", "Smaller keys go left."], "en-US-AvaMultilingualNeural")
L = out["lines"]
t("one MP3 for all lines", len(out["mp3"]) == 144 * 10 * (2 + 4), len(out["mp3"]))
t("durations from the CBR bytes (6 bytes a ms)", L[0]["dur"] == 480 and L[1]["dur"] == 960, L)
t("line starts add up", L[0]["start"] == 0 and L[1]["start"] == 480, L)
t("word timings come back per line", [w["text"] for w in L[1]["words"]] == ["Smaller", "keys", "go", "left."], L[1])

calls.clear()
tts.synth(["Hello there.", "A new line."], "en-US-AvaMultilingualNeural")
t("a line already made comes from the cache", calls == ["A new line."], calls)

print("\nbad input")
for name, args in [("no lines", ([],)), ("a bad voice", (["x"], "evil; rm -rf")), ("an empty line", (["ok", " "],)),
                   ("a line too long", (["w " * 400],))]:
    try:
        tts.synth(*args)
        t(f"{name} is refused", False)
    except tts.TTSError as e:
        t(f"{name} is refused", e.kind == "bad_request", e.kind)


async def broken(text, voice):
    raise OSError("network down")

tts._speak = broken
try:
    tts.synth(["Never said before."])
    t("a service failure is reported", False)
except tts.TTSError as e:
    t("a service failure is reported as tts_unavailable", e.kind == "tts_unavailable", str(e))

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
