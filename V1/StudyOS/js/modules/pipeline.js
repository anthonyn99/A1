/* ============================================================================
 * StudyOS — bridge client
 * ============================================================================
 * The browser half of the local bridge (tools/sos-browser): a file's bytes,
 * Office files as PDF, and the bridge's `ask` jobs (the "Claude Paid" AI
 * provider in ai.js), watched until they finish.
 *
 * It never sees an API key: those stay in this device's AI settings (ai.js).
 * ------------------------------------------------------------------------- */

const CFG = () => (window.STUDYOS_CONFIG && window.STUDYOS_CONFIG.cloudflare
  && window.STUDYOS_CONFIG.cloudflare.ai) || {};

/** True when the pipeline is configured and switched on. */
export function enabled() {
  const c = CFG();
  return !!(c.enabled && c.baseUrl);
}

/**
 * Call the Worker with an App Check token attached.
 *
 * Every /api/ai/* route is App Check gated because the Worker sits on a public
 * URL. A missing token is not treated as an error here — the Worker answers
 * 401 and `request` surfaces that like any other failure, which keeps one
 * failure path instead of two.
 */
async function request(path, init = {}) {
  const c = CFG();
  if (!c.baseUrl) throw new Error('pipeline not configured');

  const headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
  try {
    const tok = window._fbAppCheckToken ? await window._fbAppCheckToken() : null;
    if (tok) headers['X-Firebase-AppCheck'] = tok;
  } catch (e) { /* fall through — the Worker will answer 401 */ }

  const res = await fetch(c.baseUrl.replace(/\/$/, '') + path, { ...init, headers });
  let body = null;
  try { body = await res.json(); } catch (e) { /* non-JSON error page */ }

  if (!res.ok || (body && body.ok === false)) {
    const err = new Error((body && body.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

/** True when baseUrl points at the local browser bridge rather than the Worker. */
export function isLocalBridge() {
  const u = CFG().baseUrl || '';
  return /^https?:\/\/(127\.0\.0\.1|localhost)\b/i.test(u);
}

/**
 * The file's bytes as base64, read from the same IndexedDB store the app uses.
 *
 * Falls back to the cloud copy when the blob isn't local — a file uploaded on
 * her phone and synced here has metadata but no local bytes, and that case is
 * common enough that failing on it would make the feature look broken.
 */
async function readFileB64(file) {
  // Reuses studyos.js's own sosResolveBlob via the bridge rather than
  // reimplementing it: that function already tries local IndexedDB, falls back
  // to the cloud copy, and caches the result back for offline use. A second
  // copy here would drift from it and miss the caching.
  const B = window._sosBridge;
  if (!B || typeof B.resolveBlob !== 'function') return null;

  let blob = null;
  try { blob = await B.resolveBlob(file); } catch (e) { return null; }
  if (!blob) return null;

  return await new Promise((resolve) => {
    const fr = new FileReader();
    // readAsDataURL gives "data:<mime>;base64,<payload>" — the bridge wants
    // only the payload.
    fr.onload = () => resolve(String(fr.result).split(',')[1] || null);
    fr.onerror = () => resolve(null);
    fr.readAsDataURL(blob);
  });
}

/** A file's bytes as base64 — shared with ai.js, which sends them to every
 *  provider, not just the bridge. */
export const fileB64Of = (file) => readFileB64(file);

/** A file the AI can read: a PDF, a PowerPoint deck or a Word document
 *  (those two as the PDF their Office app exports). */
export const isPdfFile = (f) => /pdf/i.test((f && f.mime) || '') || /\.pdf$/i.test((f && f.name) || '');
export const isSlidesFile = (f) => !isPdfFile(f) && (
  /presentationml|powerpoint/i.test((f && f.mime) || '') || /\.(pptx?|ppsx?)$/i.test((f && f.name) || ''));
export const isWordFile = (f) => !isPdfFile(f) && (
  /wordprocessingml|msword|ms-word|rtf|opendocument\.text/i.test((f && f.mime) || '') || /\.(docx?|docm|rtf|odt)$/i.test((f && f.name) || ''));
export const isOfficeFile = (f) => isSlidesFile(f) || isWordFile(f);
export const isBreakable = (f) => isPdfFile(f) || isOfficeFile(f);

const _converted = new Map();     // file.id → Promise<base64 PDF>

/**
 * A breakable file as a base64 PDF. A PDF is its own bytes; a deck or a Word
 * document is the PDF PowerPoint / Word exports on this PC, via the bridge
 * (content-addressed there, so the same file converts once). Rejects with a
 * plain-language message.
 */
export function pdfOf(file) {
  if (!isOfficeFile(file)) return readFileB64(file);
  const key = file.id || file.fileId || file.name;
  if (_converted.has(key)) return _converted.get(key);
  const word = isWordFile(file);
  const what = word ? 'Word documents' : 'Slides';
  const needBridge = `${what} are turned into a PDF by the StudyOS bridge on this PC — start it and try again.`;
  const p = (async () => {
    const base = (CFG().baseUrl || '').replace(/\/$/, '');
    if (!isLocalBridge()) throw new Error(needBridge);
    const fileB64 = await readFileB64(file);
    if (!fileB64) throw new Error('Could not read this file on this device.');
    let res;
    try {
      res = await fetch(base + '/api/convert/pdf', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileB64, sourceName: file.name || (word ? 'document.docx' : 'slides.pptx') }),
      });
    } catch (e) { throw new Error(needBridge); }
    if (res.status === 404) throw new Error(`The StudyOS bridge is out of date — restart it to load ${word ? 'Word' : 'slide'} support.`);
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error((body && body.error) || `The bridge could not convert the ${word ? 'document' : 'slides'} (HTTP ${res.status}).`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(bin);
  })();
  _converted.set(key, p);
  p.catch(() => _converted.delete(key));    // a failure is retried next time
  return p;
}

/**
 * One bridge `ask`: the prompt (and the source, when given) to a FRESH Claude
 * chat, the raw answer text back as the job's result. The bridge provider —
 * see ai.js. Returns `{ job, cached }`.
 *
 * promptVersion must identify the prompt TEXT: the bridge's cache answers a
 * repeat of fileId|promptId|promptVersion|mode with the old job.
 */
export async function ask({ fileId, sourceName, promptId, promptVersion, prompt, fileB64, classId }) {
  if (!enabled()) throw new Error('pipeline disabled');
  if (!isLocalBridge()) throw new Error('the Claude Paid provider needs the local bridge');
  const out = await request('/api/ai/jobs', {
    method: 'POST',
    body: JSON.stringify({
      mode: 'ask', site: 'claude',
      fileId: fileId || '', sourceName: sourceName || '',
      promptId: promptId || 'inline', promptVersion: promptVersion || 1,
      prompt: String(prompt), classId: classId || '',
      ...(fileB64 ? { fileB64 } : {}),
    }),
  });
  return { job: out.job, cached: !!out.cached };
}

/** Bridge liveness, for the AI settings' Test button. */
export const health = async () => {
  const c = CFG();
  if (!c.baseUrl) throw new Error('pipeline not configured');
  const res = await fetch(c.baseUrl.replace(/\/$/, '') + '/health');
  return res.json();
};

export const getJob = (id) => request('/api/ai/jobs/' + encodeURIComponent(id)).then(r => r.job);
/**
 * Watch a job until it finishes.
 *
 * Backs off from 2s to 30s: an answer takes minutes, and a fixed 2s poll would
 * make hundreds of pointless requests while she is not even looking. Returns
 * a cancel function — call it when the panel closes, or the timer outlives
 * the view that wanted it.
 */
export function watchJob(id, onUpdate) {
  let delay = 2000, stopped = false, timer = null;

  const tick = async () => {
    if (stopped) return;
    try {
      const job = await getJob(id);
      if (stopped) return;
      // Awaited: onUpdate may be async. Without the await a rejection there would surface as an unhandled promise
      // rejection instead of this warning, and the poll below would race it.
      try { if (onUpdate) await onUpdate(job); }
      catch (e) { console.warn('[pipeline] onUpdate threw:', e); }
      if (job.status === 'done' || job.status === 'error' || job.status === 'canceled') return;
      delay = Math.min(Math.round(delay * 1.5), 30000);
    } catch (e) {
      // A transient failure must not kill the watch; slow down and retry.
      delay = Math.min(Math.round(delay * 2), 30000);
    }
    timer = setTimeout(tick, delay);
  };

  timer = setTimeout(tick, 0);
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}

export default { enabled, getJob, watchJob, ask, health, fileB64Of, pdfOf, isBreakable, isSlidesFile, isWordFile, isOfficeFile, isPdfFile };
