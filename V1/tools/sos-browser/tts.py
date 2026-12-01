"""
StudyOS bridge: natural voices for the lesson explainer (Watch).

Microsoft's neural voices (the ones behind Edge's Read Aloud) through the
`edge-tts` package: free, no key, natural, and each word comes back with its
timing, so the explainer's visuals can move on the word being spoken.

    synth(lines, voice) -> {"voice", "mp3": bytes, "lines": [{"start", "dur", "words": [{"t", "d", "text"}]}]}

One MP3 for the whole explainer: the lines' MP3s joined end to end. The
output format is CBR 48 kbps at 24 kHz, every frame 144 bytes / 24 ms, so a
line's duration is exactly bytes / 6 ms and the starts add up with no drift.
Times are in ms; a word's `t` is from the start of its line.

Each line is cached on disk by sha256(voice|text), so remaking an explainer
only pays for the lines that changed, and a retry after a network blip is
free for the lines already made.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import socket
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

DEFAULT_VOICE = "en-US-AvaMultilingualNeural"
CACHE = Path(__file__).resolve().parent / "outputs" / "tts"
BYTES_PER_MS = 6                       # 48 kbps CBR
MAX_LINES = 240
MAX_CHARS = 700
VOICE_RE = re.compile(r"^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+Neural$")

_voices_cache: list | None = None


class TTSError(Exception):
    def __init__(self, message: str, kind: str = "tts_unavailable"):
        super().__init__(message)
        self.kind = kind


def available() -> bool:
    try:
        import edge_tts  # noqa: F401
        return True
    except Exception:
        return False


def _ipv4():
    """An IPv4-only connection. MEASURED 2026-12-01 on Veda's network: every
    IPv6 connect to speech.platform.bing.com is reset (WinError 10054/64) while
    IPv4 always works, and aiohttp picked IPv6 about 1 call in 3."""
    import aiohttp
    return aiohttp.TCPConnector(family=socket.AF_INET)


async def _speak(text: str, voice: str):
    import edge_tts
    com = edge_tts.Communicate(text, voice, boundary="WordBoundary", connector=_ipv4())
    audio = bytearray()
    words = []
    async for ch in com.stream():
        if ch["type"] == "audio":
            audio += ch["data"]
        elif ch["type"] == "WordBoundary":
            words.append({"t": ch["offset"] // 10000, "d": ch["duration"] // 10000, "text": ch["text"]})
    return bytes(audio), words


def line(text: str, voice: str, attempts: int = 3):
    """One line's (mp3 bytes, words), from the cache or the voice service."""
    key = hashlib.sha256(f"{voice}|{text}".encode("utf-8")).hexdigest()
    mp3, meta = CACHE / f"{key}.mp3", CACHE / f"{key}.json"
    if mp3.exists() and meta.exists():
        try:
            return mp3.read_bytes(), json.loads(meta.read_text("utf-8"))
        except (OSError, ValueError):
            pass
    err = None
    for k in range(attempts):
        if k:
            time.sleep(1.5 * k)          # a network blip: give it a moment
        try:
            data, words = asyncio.run(_speak(text, voice))
            if not data:
                raise TTSError("the voice service returned no audio")
            CACHE.mkdir(parents=True, exist_ok=True)
            mp3.write_bytes(data)
            meta.write_text(json.dumps(words), "utf-8")
            return data, words
        except Exception as e:  # network, service hiccup
            err = e
    raise TTSError(f"the voice service failed: {err}")


def synth(lines: list, voice: str = DEFAULT_VOICE, workers: int = 4) -> dict:
    if not available():
        raise TTSError("edge-tts is not installed on this PC (pip install edge-tts)", "tts_missing")
    voice = voice or DEFAULT_VOICE
    if not VOICE_RE.match(voice):
        raise TTSError(f"unknown voice {voice!r}", "bad_request")
    texts = [str(x or "").strip() for x in (lines or [])]
    if not texts or len(texts) > MAX_LINES:
        raise TTSError(f"send 1-{MAX_LINES} lines", "bad_request")
    if any(not t or len(t) > MAX_CHARS for t in texts):
        raise TTSError(f"every line must be 1-{MAX_CHARS} characters", "bad_request")
    with ThreadPoolExecutor(max_workers=workers) as pool:
        made = list(pool.map(lambda t: line(t, voice), texts))
    out, meta, start = bytearray(), [], 0
    for data, words in made:
        dur = len(data) // BYTES_PER_MS
        meta.append({"start": start, "dur": dur, "words": words})
        out += data
        start += dur
    return {"voice": voice, "mp3": bytes(out), "lines": meta}


def voices() -> list:
    """The English neural voices, most natural (Multilingual) first."""
    global _voices_cache
    if _voices_cache is not None:
        return _voices_cache
    if not available():
        raise TTSError("edge-tts is not installed on this PC (pip install edge-tts)", "tts_missing")
    import edge_tts
    try:
        async def _list():
            conn = _ipv4()
            try:
                return await edge_tts.list_voices(connector=conn)
            finally:
                await conn.close()
        allv = asyncio.run(_list())
    except Exception as e:
        raise TTSError(f"could not list voices: {e}")
    def label(short):
        base = short.split("-")[-1]
        return base.replace("MultilingualNeural", " (expressive)") if "Multilingual" in base else base.replace("Neural", "")
    en = [{"id": v["ShortName"], "name": label(v["ShortName"]),
           "locale": v["Locale"], "gender": v.get("Gender", "")}
          for v in allv if v.get("Locale", "").startswith("en-") and VOICE_RE.match(v.get("ShortName", ""))]
    en.sort(key=lambda v: ("Multilingual" not in v["id"], v["locale"] != "en-US", v["id"]))
    _voices_cache = en
    return en
