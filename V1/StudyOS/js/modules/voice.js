/* ============================================================================
 * StudyOS — the explainer's voice  (bridge TTS → one MP3, local + cloud)
 * ============================================================================
 * The bridge on her PC speaks the script's lines with Microsoft's neural
 * voices (tools/sos-browser/tts.py, free, no key) and answers with one MP3
 * and each line's timing. The MP3 is kept:
 *   - in this device's file store (SosFileStore, IndexedDB) — plays offline;
 *   - in her cloud file store (studyos-files, one KV write) — so the phone,
 *     which has no bridge, can play an explainer made on the PC.
 * ------------------------------------------------------------------------- */

const DEFAULT_BRIDGE = 'http://127.0.0.1:8781';
export const DEFAULT_VOICE = 'en-US-AvaMultilingualNeural';

const cfg = () => (typeof window !== 'undefined' && window.STUDYOS_CONFIG && window.STUDYOS_CONFIG.cloudflare) || {};
/** The bridge on this PC: the pipeline's when that points at it, else its usual address. */
function bridge() {
  const u = String((cfg().ai && cfg().ai.baseUrl) || '');
  return /^https?:\/\/(127\.0\.0\.1|localhost)\b/i.test(u) ? u.replace(/\/+$/, '') : DEFAULT_BRIDGE;
}
function cloud() {
  const f = cfg().filesWorker || {};
  return f.enabled === false || !f.baseUrl ? '' : String(f.baseUrl).replace(/\/+$/, '');
}
// studyos.js's file store: a global of the classic script (not on window).
// eslint-disable-next-line no-undef
const files = () => (typeof SosFileStore !== 'undefined' ? SosFileStore : null);

/** Can this device record a voice now? (the bridge is up and has edge-tts) */
export async function canRecord() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch(bridge() + '/health', { signal: ctl.signal });
    clearTimeout(t);
    const j = await r.json();
    return !!(j && j.ok && j.tts);
  } catch (e) { return false; }
}

/** The bridge's English neural voices: [{id, name, locale, gender}]. */
export async function voices() {
  try {
    const r = await fetch(bridge() + '/api/tts/voices');
    const j = await r.json();
    return j && j.ok ? j.voices : [];
  } catch (e) { return []; }
}

function b64ToBlob(b64, type) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return new Blob([out], { type });
}

/**
 * Speak `lines` with `voice` on the bridge. Returns { blob, lines: [{start, dur, words}], voice }.
 * Throws an Error with .kind ('no_bridge' | 'tts_missing' | 'tts_unavailable' | …).
 */
export async function record(lines, voice = DEFAULT_VOICE) {
  let r;
  try {
    r = await fetch(bridge() + '/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines, voice }) });
  } catch (e) {
    const err = new Error('The StudyOS bridge isn’t running on this PC.');
    err.kind = 'no_bridge';
    throw err;
  }
  let j = null;
  try { j = await r.json(); } catch (e) {}
  if (!r.ok || !j || !j.ok) {
    const err = new Error((j && j.error) || `The voice could not be recorded (HTTP ${r.status}).`);
    err.kind = (j && j.kind) || 'tts_unavailable';
    throw err;
  }
  return { blob: b64ToBlob(j.mp3B64, 'audio/mpeg'), lines: j.lines, voice: j.voice };
}

/** The key an explainer's audio is stored under (changes with every recording). */
export const audioKeyFor = (fileId, topicId) =>
  `exp_${String(fileId).replace(/[^A-Za-z0-9._-]/g, '')}_${String(topicId).replace(/[^A-Za-z0-9._-]/g, '')}_${Date.now().toString(36)}`;

/** Keep the MP3 on this device and in the cloud. Returns { cloudKey } ('' when the cloud is off or failed). */
export async function store(key, blob) {
  const fs = files();
  if (fs) { try { await fs.putById(key, blob, key + '.mp3'); } catch (e) { console.warn('[voice] local save failed:', e && e.message); } }
  const base = cloud();
  if (!base) return { cloudKey: '' };
  try {
    const r = await fetch(`${base}/f/${encodeURIComponent(key)}`, { method: 'PUT', headers: { 'Content-Type': 'audio/mpeg' }, body: blob });
    return { cloudKey: r.ok ? key : '' };
  } catch (e) {
    console.warn('[voice] cloud save failed:', e && e.message);
    return { cloudKey: '' };
  }
}

/** The MP3: from this device, else from the cloud (then kept here). null when neither has it. */
export async function load(key, cloudKey) {
  const fs = files();
  if (fs && key) { try { const b = await fs.get(key); if (b && b.size) return b.type ? b : new Blob([b], { type: 'audio/mpeg' }); } catch (e) {} }
  const base = cloud();
  if (!base || !cloudKey) return null;
  try {
    const r = await fetch(`${base}/f/${encodeURIComponent(cloudKey)}`);
    if (!r.ok) return null;
    const blob = new Blob([await r.blob()], { type: 'audio/mpeg' });
    if (fs) fs.putById(key || cloudKey, blob, (key || cloudKey) + '.mp3').catch(() => {});
    return blob;
  } catch (e) { return null; }
}

/** Remove an old recording (after a new one replaces it). */
export async function drop(key, cloudKey) {
  const fs = files();
  if (fs && key) { try { await fs.delete(key); } catch (e) {} }
  const base = cloud();
  if (base && cloudKey) { try { await fetch(`${base}/f/${encodeURIComponent(cloudKey)}`, { method: 'DELETE', headers: await (async () => { try { const t = window._fbAppCheckToken && await window._fbAppCheckToken(); return t ? { 'X-Firebase-AppCheck': t } : {}; } catch (_) { return {}; } })() }); } catch (e) {} }
}

export default { canRecord, voices, record, store, load, drop, audioKeyFor, DEFAULT_VOICE };
