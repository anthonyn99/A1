// Iris's hearing (A1-Priv docs/TradeHub/quant/phase-10.md).
//
//   POST /ai/hear { audio: base64, mime: 'audio/wav', watchlist?: ['NVDA', …], speechMs?: 1840, tab?: 'catalysts', prefer?: 'accurate' | 'fast' }
//        → { ok, text, provider, model, ms, tried }   (text '' = nobody spoke)
//
// Brave has no speech recognition of its own, so the page records Tony and
// sends the clip here. Each rung goes through the ledger (spend()):
//   gemini     Gemini audio (lib/gemini.js, job `hear`: Phase 9's ladder)
//   groq       Groq Whisper (whisper-large-v3, the full model, since 2026-12-23: turbo heard "show me held catalysts"
//              as "show me hell to come"; both are free on Groq at the same limits; GROQ_KEY; its own allowance)
//   workersai  Workers AI Whisper on Cloudflare account 3 (A1 workers3/quant-hear; HEAR_URL + HEAR_SECRET)
// Since 2026-12-22 a WAV clip (what the page records now, MyList's way) is
// heard by Gemini FIRST, told who is talking and what he may say, the way
// MyList hears (Tony: MyList hears well, Iris heard junk). Whisper is the
// fallback, and first only for webm, which Gemini does not read well.
// Whisper invents words over noise: it wrote back its own prompt ("ATR, RSI,
// BRK, FB") and subtitle credits ("Tamara Keith, M.D."). So its prompt is
// one plain sentence with no list in it, unsure segments are dropped
// (whisperText), and an answer that is mostly the prompt's terms, a credit,
// or a lone letter is taken as nobody speaking (invented()). Since 2026-12-23
// the prompt starts with the tab Tony is on, as a sentence ("I am on the
// Catalysts tab."), and names a few of TradeHub's words in a sentence of his;
// a transcript that is that prompt written back is noise too. A clip the page
// measured under MIN_SPEECH_MS of voice is not sent to anyone. The page's
// fixTerms snaps the tickers. Voice the first engine made nothing of is heard
// by the next one before "nobody spoke" is believed (2026-12-24, Tony: "it
// will say didnt catch what i spoke"): one second opinion, no more. Every rung failing is said so, with what was tried.
import { fail, json } from './http.js';
import { bodyOf } from './charts.js';
import { Ledger } from './ledger.js';
import { askWhole } from './gemini.js';

export const AUDIO_MAX = 2_000_000;   // base64 characters: 45 s of 16 kHz WAV is about 1.9 M (the page trims the quiet off)
export const BURST_MS = 800, SECOND_MS = 400;   // SECOND_MS of voice or more that came back as nothing is asked of a second engine
export const MIN_SPEECH_MS = 200;     // the page's measure of voice in the clip; under this nobody is asked
// Accurate hearing waits this long for Gemini before Whisper takes the clip (Gemini took 10 to 40 s live, 2026-12-22).
export const GEMINI_WAIT_MS = 12_000;
export const GROQ_STT = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const GROQ_MODEL = 'whisper-large-v3', WAI_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const TIMEOUT_MS = 15_000;
// A Whisper segment this sure that nobody spoke is dropped (Whisper writes "Thank you." over silence), and so is one it
// is unsure of (OpenAI's own rules: a low average log-probability, or text repeating itself).
export const NO_SPEECH = 0.8, NO_SPEECH_UNSURE = 0.5, LOGPROB_UNSURE = -0.6, LOGPROB_MIN = -1.0, COMPRESSION_MAX = 2.4;
export const TERMS = ['VWAP', 'ATR', 'RSI', 'MACD', 'EMA', 'SMA', 'GO', 'NO-GO', 'WATCH', 'R1', 'S1', 'stop', 'target', 'breakout', 'pullback', 'premarket', 'Iris'];
const TYPES = { webm: 'webm', ogg: 'ogg', mp4: 'm4a', m4a: 'm4a', mpeg: 'mp3', mp3: 'mp3', wav: 'wav', 'x-wav': 'wav', flac: 'flac' };
const SYM = /^[A-Z][A-Z.]{0,5}$/;

const symsOf = (watchlist) => [...new Set((Array.isArray(watchlist) ? watchlist : []).map((s) => String(s).toUpperCase()).filter((s) => SYM.test(s)))].slice(0, 40);
/** Gemini's context: the words Tony may say, which it hears in sense (it is told never to write one it did not hear). */
export function hint(watchlist = []) {
  const syms = symsOf(watchlist);
  return ('A trader talking to Iris about stocks. Terms: ' + TERMS.join(', ') + '.' + (syms.length ? ' Tickers: ' + syms.join(', ') + '.' : '')).slice(0, 700);
}
/** Whisper's prompt: one plain sentence in Tony's style, never a list (Whisper writes a list back over noise). */
export const WHISPER_PROMPT = 'Iris, show me the held catalysts and the news, then put NVDA on the five minute chart with VWAP.';
/** The prompt for one clip: the tab Tony is on as a sentence first (a tab id, cleaned), then WHISPER_PROMPT. */
export function whisperPrompt(tab) {
  const t = String(tab || '').replace(/[^a-z ]+/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
  return (t ? 'I am on the ' + t.replace(/\b\w/g, (c) => c.toUpperCase()) + ' tab. ' : '') + WHISPER_PROMPT;
}
const wordsOf = (s) => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];
/** The prompt written back over noise: ten words or more, nearly all of them the prompt's, and most of the prompt
 *  in them (a real ask in a few of its words, "put NVDA on the five minute chart with the RSI", is kept). */
export function echoesPrompt(text, prompt = WHISPER_PROMPT) {
  const w = wordsOf(text), p = new Set(wordsOf(prompt));
  if (w.length < 10) return false;
  const inP = w.filter((x) => p.has(x));
  return inP.length / w.length >= 0.85 && new Set(inP).size / p.size >= 0.65;
}
// Subtitle credits and sign-offs Whisper writes over noise (its training was subtitled video).
const CREDITS = /\b(tamara keith|m\.? ?d\.|subtitles? (by|from)|captions? by|transcri(bed|ption) by|amara\.org|thanks? (you )?for watching|please subscribe|like and subscribe|see you (in the )?next (time|video)|copyright|all rights reserved)\b|©/i;
/**
 * A transcript that is noise made into words → true. A lone letter or sound ("A.", "Hmm."), a subtitle credit, a bare
 * "you" / "thank you" under 700 ms of voice, a short answer made mostly of the terms and tickers the hearing was
 * told to expect ("ATR, RSI, BRK, FB, WINTS."), or, over a burst of sound (under BURST_MS), more words than it could hold
 * (nobody says seven words in 0.4 s: an older Gemini wrote "Iris, show me today's VWAP for TSLA." over hiss, 2026-12-22).
 * Never over a longer turn: the page's measure leaves soft words out, and real requests were thrown away (2026-12-24).
 */
export function invented(text, { watchlist = [], speechMs = null, prompt = WHISPER_PROMPT } = {}) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (echoesPrompt(t, prompt)) return true;
  if (!/[a-z0-9]{2,}/i.test(t) || /^(a|ah|oh|uh|um|hmm+|mm+|huh|the|so|i)[.!?]*$/i.test(t)) return true;
  if (CREDITS.test(t)) return true;
  if (speechMs != null && speechMs < 700 && /^(you|thank you|thanks|bye)[.!]*$/i.test(t)) return true;
  const words = t.match(/[A-Za-z0-9.-]+/g) || [], vocab = new Set([...TERMS.map((x) => x.toUpperCase()), ...symsOf(watchlist)]);
  if (speechMs != null && speechMs < BURST_MS && words.length > 3 + speechMs / 120) return true;
  if (words.length < 2 || words.length > 10) return false;
  const known = words.filter((w) => vocab.has(w.replace(/\.$/, '').toUpperCase())).length / words.length;
  return known >= 0.75 || (known >= 0.6 && (t.match(/,/g) || []).length >= 2);
}
/** The clip's type → the file extension Groq reads the format from, or null when it is not audio we take. */
export function extOf(mime) {
  const m = /^audio\/([\w.+-]+)(?:;.*)?$/i.exec(String(mime || '').trim());
  return m ? TYPES[m[1].toLowerCase()] || null : null;
}
/** Whisper's verbose answer → the words said, the segments it is sure were silence left out. */
export function whisperText(j) {
  if (!j || typeof j !== 'object') return '';
  if (Array.isArray(j.segments) && j.segments.length) return j.segments.filter((s) => !unsure(s)).map((s) => String(s.text || '').trim()).filter(Boolean).join(' ').trim();
  return String(j.text || '').trim();
}
function unsure(s) {
  const ns = Number(s.no_speech_prob), lp = Number(s.avg_logprob), cr = Number(s.compression_ratio);
  return ns > NO_SPEECH || (ns > NO_SPEECH_UNSURE && lp < LOGPROB_UNSURE) || lp < LOGPROB_MIN || cr > COMPRESSION_MAX;
}
const b64bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/* ── the rungs ───────────────────────────────────────────────────────────── */
async function groq(env, L, clip) {
  const svc = 'whisper-groq';
  if (!env.GROQ_KEY) return { skip: true, why: 'no GROQ_KEY' };
  const blocked = L.blocked(svc);
  if (blocked) return { why: blocked };
  if (!L.spend(svc)) return { why: 'at its daily cap' };
  const t0 = Date.now();
  let status = null;
  try {
    const fd = new FormData();
    fd.append('file', new Blob([clip.bytes], { type: clip.mime }), 'speech.' + clip.ext);
    fd.append('model', GROQ_MODEL);
    fd.append('language', 'en');
    fd.append('temperature', '0');
    fd.append('response_format', 'verbose_json');
    fd.append('prompt', clip.prompt || WHISPER_PROMPT);
    const r = await fetch(GROQ_STT, { method: 'POST', headers: { authorization: 'Bearer ' + env.GROQ_KEY }, body: fd, signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = r.status;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = whisperText(await r.json());
    L.note(svc, true, status, Date.now() - t0);
    return { ok: true, text, provider: 'groq', model: GROQ_MODEL };
  } catch (e) {
    const why = e && e.name === 'TimeoutError' ? 'timed out after ' + TIMEOUT_MS / 1000 + ' s' : (e && e.message) || String(e);
    L.note(svc, false, status, null, why);
    return { why };
  }
}
// Workers AI Whisper. Normally through A1 workers3/quant-hear on Cloudflare account 3 (HEAR_URL +
// HEAR_SECRET; its own allowance), so quant-api needs no `AI` binding: that binding would also turn on
// Workers AI's chat model in Iris's answer chain (lib/ai.js PROVIDERS) and meter account 2.
async function workersAi(env, L, clip) {
  const svc = 'whisper-workersai';
  const remote = !!(env.HEAR_URL && env.HEAR_SECRET);
  if (!remote && !env.AI) return { skip: true, why: 'Workers AI hearing is not set up (HEAR_URL / HEAR_SECRET)' };
  const blocked = L.blocked(svc);
  if (blocked) return { why: blocked };
  if (!L.spend(svc)) return { why: 'at its daily cap' };
  const t0 = Date.now();
  let status = null;
  try {
    let out;
    if (remote) {
      const r = await fetch(String(env.HEAR_URL).replace(/\/+$/, '') + '/whisper', { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'content-type': 'application/json', 'x-hear-key': env.HEAR_SECRET }, body: JSON.stringify({ audio: clip.b64, language: 'en', initial_prompt: clip.prompt || WHISPER_PROMPT }) });
      status = r.status;
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || !j.ok) throw new Error((j && j.error ? String(j.error).slice(0, 120) + ' ' : '') + '(HTTP ' + r.status + ')');
      out = j;
    } else {
      out = await Promise.race([
        env.AI.run(WAI_MODEL, { audio: clip.b64, language: 'en', initial_prompt: clip.prompt || WHISPER_PROMPT, vad_filter: true }),
        new Promise((_, no) => setTimeout(() => no(new Error('timed out after ' + TIMEOUT_MS / 1000 + ' s')), TIMEOUT_MS)),
      ]);
    }
    const text = whisperText(out);
    L.note(svc, true, status || 200, Date.now() - t0);
    return { ok: true, text, provider: 'workersai', model: WAI_MODEL };
  } catch (e) {
    const why = e && e.name === 'TimeoutError' ? 'timed out after ' + TIMEOUT_MS / 1000 + ' s' : (e && e.message) || String(e);
    L.note(svc, false, status, null, why);
    return { why };
  }
}
async function gemini(env, L, clip) {
  if (!env.GEMINI_KEY) return { skip: true, why: 'no GEMINI_KEY' };
  let r;
  // Google's model list or the models table failing must not lose what the other rungs tried.
  try { r = await askWhole(env, L, {
    system: [
      'Transcribe this clip of Tony speaking (US English) to Iris, the assistant in his stock trading app. Listen carefully and write exactly the words he says, in plain sentences: no notes, no quotes, no timestamps, no labels.',
      'Context, only to spell right what he actually says (trading terms, tickers on his watchlist, company names): ' + clip.hint + ' Never write a term or ticker from this context unless you clearly hear him say it, and never list them.',
      'If the clip holds no clear speech to the assistant (silence, hiss, breathing, a cough, clicks, music, a TV or other people in the background), write nothing at all.',
    ].join('\n'),
    messages: [{ role: 'user', content: 'Transcribe this clip.' }],
    images: [{ mime: clip.mime, data: clip.b64 }],
    max_tokens: 400, temperature: 0,
  }, 'hear'); } catch (e) { return { why: (e && e.message) || String(e) }; }
  if (r.ok) return { ok: true, text: String(r.text || '').trim(), provider: 'gemini', model: r.model, tried: r.tried };
  return { why: (r.tried && r.tried.length ? r.tried.map((t) => (t.model || 'gemini') + ': ' + t.why).join('; ') : 'no model could take it').slice(0, 300), tried: r.tried };
}
export const RUNGS = [['groq', groq], ['workersai', workersAi], ['gemini', gemini]];
/** The order for a clip: Gemini first for WAV (and the other formats it reads), unless Tony chose Fast hearing
 *  (Iris settings ▸ Voice ▸ Hearing: Whisper in about 1 s, Gemini in a few); Whisper first for webm. */
export function rungsFor(ext, prefer = 'accurate') {
  const by = Object.fromEntries(RUNGS);
  return (ext === 'webm' || prefer === 'fast' ? ['groq', 'workersai', 'gemini'] : ['gemini', 'groq', 'workersai']).map((id) => [id, by[id]]);
}

/* ── the route ───────────────────────────────────────────────────────────── */
export async function hear(env, req) {
  const b = await bodyOf(req, AUDIO_MAX + 4000);
  const audio = b && typeof b.audio === 'string' ? b.audio : '';
  if (!audio || !/^[A-Za-z0-9+/=]+$/.test(audio)) throw fail(400, 'audio (base64) is needed');
  if (audio.length > AUDIO_MAX) throw fail(413, 'a clip is at most ' + AUDIO_MAX + ' base64 characters (about 45 s)');
  const ext = extOf(b.mime);
  if (!ext) throw fail(400, 'mime must be an audio type (webm, ogg, mp4, mpeg, wav, flac)');
  const mime = String(b.mime).split(';')[0].trim().toLowerCase();
  const speechMs = Number.isFinite(Number(b.speechMs)) && b.speechMs !== null && b.speechMs !== '' ? Number(b.speechMs) : null;
  // Under MIN_SPEECH_MS of voice there is nothing to hear: no rung is spent inventing words for it.
  if (speechMs != null && speechMs < MIN_SPEECH_MS) return json({ ok: true, text: '', provider: 'none', model: null, ms: 0, tried: [], dropped: 'too little voice' });
  const clip = { b64: audio, bytes: b64bytes(audio), mime, ext, hint: hint(b.watchlist), prompt: whisperPrompt(b.tab) };
  const L = await Ledger.load(env), t0 = Date.now(), tried = [];
  let nothing = null;   // the first engine's answer when it heard no words
  try {
    const order = rungsFor(ext, b.prefer === 'fast' ? 'fast' : 'accurate'), wait = Number(env.HEAR_GEMINI_MS) || GEMINI_WAIT_MS;
    for (const [i, [id, rung]] of order.entries()) {
      // Gemini with Whisper still to come: only so long, then the clip moves on (its late answer is left unread).
      const r = id === 'gemini' && i < order.length - 1
        ? await Promise.race([rung(env, L, clip), new Promise((ok) => setTimeout(() => ok({ why: 'no answer in ' + wait / 1000 + ' s' }), wait))])
        : await rung(env, L, clip);
      if (r.ok) {
        const junk = invented(r.text, { watchlist: b.watchlist, speechMs, prompt: clip.prompt });
        const out = { ok: true, text: junk ? '' : r.text, provider: r.provider, model: r.model, ms: Date.now() - t0, tried: tried.concat(r.tried || []), ...(junk ? { dropped: r.text.slice(0, 120) } : {}) };
        if (out.text || nothing || speechMs == null || speechMs < SECOND_MS || i === order.length - 1) return json(out.text || !nothing ? out : nothing);
        nothing = out;
        tried.push({ provider: id, why: 'heard no words' });
        continue;
      }
      tried.push({ provider: id, why: r.why });
    }
  } finally { await L.flush(); }
  if (nothing) return json(nothing);   // no second engine could be reached
  throw fail(503, 'nothing could transcribe that', { tried });
}
