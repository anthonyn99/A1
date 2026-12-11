/* ============================================================================
 * StudyOS — a generated notes PDF, with its Videos beside it
 * ============================================================================
 * A notes PDF made by "Generate notes" opens here instead of in a new tab:
 * the PDF on the left (drawn by pdf.js, so it works on phones too), and a
 * "Videos" column on the right: one outlined card per key concept, titled
 * with it, holding the videos chosen for it. A click plays the video in the
 * column (YouTube's own player: play/pause, seek, speed, quality, captions,
 * fullscreen).
 *
 * The videos are kept on the file (file.videos, synced with the class) by
 * note-videos.js. They are found by themselves right after the PDF is made
 * (run, from notes-gen-ui.js); Find again asks once more.
 * Hooks, not imports: notes-gen-ui.js calls window.sosNoteVideos.
 * ------------------------------------------------------------------------- */

import * as nv from './note-videos.js';
import * as ai from './ai.js';
import { sheet, toast, esc } from './sheet.js';

const _views = new Set();         // open viewers
const _running = new Map();       // fileId -> status text, while a find runs
const _errors = new Map();        // fileId -> why the last find failed (this visit only)

const B = () => window._sosBridge || {};
const MAX_PAGES = 120;

const PLAY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

const CSS = `
.sos-ai-sheet.snv-sheet .modal { width: min(1500px, 96vw) !important; max-width: 96vw !important; height: 92vh; height: 92dvh; display: flex; flex-direction: column; }
.sos-ai-sheet.snv-sheet .modal-scroll-body { flex: 1; min-height: 0; overflow: hidden; display: flex; }
.snv-view { flex: 1; min-height: 0; display: flex; gap: 12px; }
.snv-pdf { flex: 1 1 auto; min-width: 0; overflow-y: auto; background: #141416; border: 1px solid rgba(255,255,255,0.09); border-radius: 6px; padding: 14px; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.snv-pdf canvas { display: block; width: 100%; max-width: 900px; height: auto; background: #fff; border-radius: 2px; box-shadow: 0 2px 10px rgba(0,0,0,.4); }
.snv { flex: 0 0 380px; width: 380px; min-height: 0; display: flex; flex-direction: column; border: 1px solid rgba(255,255,255,0.09); border-radius: 6px; background: #1B1C1E; overflow: hidden; }
.snv-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid rgba(255,255,255,0.07); }
.snv-title { font-size: 10.5px; font-weight: 800; letter-spacing: 1.2px; text-transform: uppercase; color: var(--text2); margin-right: auto; background: none; border: 0; padding: 0; cursor: default; font-family: inherit; }
.snv-btn { background: none; border: 1px solid var(--border2); color: var(--text2); border-radius: 7px; padding: 5px 10px; font-size: 12px; cursor: pointer; font-family: inherit; }
.snv-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.snv-msg { font-size: 12.5px; line-height: 1.5; color: var(--text3); }
.snv-msg.err { color: var(--rose, #F2AFAF); }
.snv-player { border: 1px solid var(--border2); border-radius: 8px; overflow: hidden; background: #000; flex: none; }
.snv-player iframe { display: block; width: 100%; aspect-ratio: 16 / 9; border: 0; }
.snv-player-bar { display: flex; align-items: center; gap: 8px; padding: 7px 9px; background: #151517; font-size: 12px; color: var(--text2); }
.snv-player-bar span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.snv-x { flex: none; width: 26px; height: 26px; padding: 4px; display: inline-flex; align-items: center; justify-content: center; background: none; border: 1px solid var(--border2); border-radius: 6px; color: var(--text2); cursor: pointer; }
.snv-x svg { width: 14px; height: 14px; }
.snv-concept { border: 1px solid var(--border); border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 8px; flex: none; }
.snv-concept h4 { margin: 0; font-size: 13px; font-weight: 700; color: var(--text); line-height: 1.35; }
.snv-video { display: flex; gap: 10px; align-items: flex-start; text-align: left; width: 100%; background: none; border: 1px solid var(--border); border-radius: 7px; padding: 6px; cursor: pointer; color: inherit; font-family: inherit; }
.snv-video.on { border-color: var(--accent); }
.snv-thumb { position: relative; flex: 0 0 120px; width: 120px; aspect-ratio: 16 / 9; border-radius: 5px; overflow: hidden; background: #111; }
.snv-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.snv-thumb i { position: absolute; right: 4px; bottom: 4px; font: 600 10.5px var(--mono, monospace); font-style: normal; background: rgba(0,0,0,.78); color: #fff; padding: 1px 4px; border-radius: 3px; }
.snv-thumb .snv-play { position: absolute; inset: 0; margin: auto; width: 26px; height: 26px; color: #fff; opacity: .9; }
.snv-meta { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.snv-meta b { font-size: 12.5px; font-weight: 600; color: var(--text); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.snv-meta span { font-size: 11.5px; color: var(--text3); }
@media (max-width: 900px) {
  .sos-ai-sheet.snv-sheet .modal { width: 100vw !important; max-width: 100vw !important; height: 100dvh; border-radius: 0 !important; }
  .snv-view { flex-direction: column; }
  .snv { flex: none; width: auto; max-height: 50%; order: -1; }
  .snv.folded { max-height: none; }
  .snv.folded .snv-body { display: none; }
  .snv-title { cursor: pointer; }
  .snv-pdf { padding: 8px; }
}
`;

function ensureStyle() {
  if (document.getElementById('sos-nv-style')) return;
  const el = document.createElement('style');
  el.id = 'sos-nv-style';
  el.textContent = CSS;
  document.head.appendChild(el);
}

const meta = (t) => (B().fileMeta ? B().fileMeta(t.classId, t.modId, t.fileId) : null);

// ── The viewer ────────────────────────────────────────────────────────────
/** Open a generated notes PDF with its Videos column. */
export function openViewer(cls, mod, f) {
  ensureStyle();
  const v = { t: { classId: cls.id, modId: mod.id, fileId: f.id }, cls, playing: '', task: null, closed: false };
  const s = sheet(String(f.name || 'Notes').replace(/\.pdf$/i, ''), `
    <div class="snv-view">
      <div class="snv-pdf" aria-label="The notes PDF"><div class="snv-msg">Opening the PDF…</div></div>
      <aside class="snv${window.matchMedia && matchMedia('(max-width: 900px)').matches ? ' folded' : ''}" aria-label="Videos">
        <div class="snv-head"><button type="button" class="snv-title">Videos</button><span data-act></span></div>
        <div class="snv-body"></div>
      </aside>
    </div>`, { onClose: () => close(v) });
  s.overlay.classList.add('snv-sheet');
  s.footer.innerHTML = '<button class="btn" data-tab type="button">Open in a new tab</button><button class="btn" data-close type="button">Close</button>';
  s.footer.querySelector('[data-close]').onclick = () => s.close();
  s.footer.querySelector('[data-tab]').onclick = () => { if (typeof window.sosOpenFile === 'function') window.sosOpenFile(meta(v.t) || f); };
  v.el = s.body.querySelector('.snv');
  v.pdf = s.body.querySelector('.snv-pdf');
  v.el.querySelector('.snv-title').onclick = () => v.el.classList.toggle('folded');
  _views.add(v);
  paint(v);
  drawPdf(v, meta(v.t) || f);
  return v;
}

function close(v) {
  v.closed = true;
  _views.delete(v);
  if (v.task) { try { v.task.destroy(); } catch (e) {} v.task = null; }
  // Free the pages' pixels and stop a playing video now, not when the node goes.
  v.pdf.querySelectorAll('canvas').forEach((c) => { c.width = 0; c.height = 0; });
  v.el.querySelectorAll('iframe').forEach((i) => i.remove());
}

let _pdfjs = null;
function pdfjs() {
  if (!_pdfjs) {
    _pdfjs = import('../../vendor/pdfjs-6.3.289/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdfjs-6.3.289/pdf.worker.min.mjs', import.meta.url).href;
      return m;
    }).catch((e) => { _pdfjs = null; throw e; });
  }
  return _pdfjs;
}

async function drawPdf(v, f) {
  const say = (t) => { if (!v.closed) v.pdf.innerHTML = `<div class="snv-msg">${esc(t)}</div>`; };
  try {
    const blob = B().resolveBlob ? await B().resolveBlob(f) : null;
    if (!blob) throw new Error('This PDF is not on this device yet and its cloud copy could not be reached.');
    const lib = await pdfjs();
    if (v.closed) return;
    v.task = lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
    const doc = await v.task.promise;
    if (v.closed) return;
    v.pdf.innerHTML = '';
    const width = Math.min(900, Math.max(320, v.pdf.clientWidth - 28));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES) && !v.closed; n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: (width * dpr) / page.getViewport({ scale: 1 }).width });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      c.setAttribute('aria-label', `Page ${n}`);
      v.pdf.appendChild(c);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      page.cleanup();
    }
  } catch (e) {
    if (!v.closed) say((e && e.message) || 'The PDF could not be shown. Use Open in a new tab.');
  }
}

// ── The Videos column ─────────────────────────────────────────────────────
function repaintAll(fileId) { [..._views].forEach((v) => { if (!fileId || v.t.fileId === fileId) paint(v); }); }

function paint(v) {
  if (v.closed) return;
  const body = v.el.querySelector('.snv-body');
  const act = v.el.querySelector('[data-act]');
  const f = meta(v.t);
  const data = f && f.videos;
  const id = v.t.fileId;
  const running = _running.get(id);
  act.innerHTML = '';
  body.innerHTML = '';
  const count = data && Array.isArray(data.concepts) ? data.concepts.reduce((n, c) => n + c.videos.length, 0) : 0;
  v.el.querySelector('.snv-title').textContent = count ? `Videos · ${count}` : 'Videos';

  if (!running && f) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'snv-btn';
    b.textContent = data ? 'Find again' : 'Find videos';
    b.title = 'Find YouTube videos for the key concepts of these notes';
    b.onclick = () => run({ ...v.t, context: v.cls && v.cls.name }, true);
    act.appendChild(b);
  }
  if (running) body.insertAdjacentHTML('beforeend', `<div class="snv-msg">${esc(running)}</div>`);
  else if (_errors.has(id)) body.insertAdjacentHTML('beforeend', `<div class="snv-msg err">${esc(_errors.get(id))}</div>`);
  if (!data || !Array.isArray(data.concepts)) {
    if (!running && !_errors.has(id)) body.insertAdjacentHTML('beforeend', '<div class="snv-msg">No videos for these notes yet. Find videos picks their key concepts and the best YouTube lessons on each.</div>');
    return;
  }

  const vid = v.playing && data.concepts.flatMap((c) => c.videos).find((x) => x.id === v.playing);
  if (vid) {
    const box = document.createElement('div');
    box.className = 'snv-player';
    const src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid.id)}?autoplay=1&rel=0&playsinline=1&modestbranding=1`;
    box.innerHTML = `<iframe src="${src}" title="${esc(vid.title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
      <div class="snv-player-bar"><span>${esc(vid.title)}</span><button type="button" class="snv-x" aria-label="Close the player" title="Close the player">${CLOSE}</button></div>`;
    box.querySelector('.snv-x').onclick = () => { v.playing = ''; paint(v); };
    body.appendChild(box);
  }
  for (const c of data.concepts) {
    const card = document.createElement('section');
    card.className = 'snv-concept';
    card.innerHTML = `<h4>${esc(c.concept)}</h4>`;
    for (const x of c.videos) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'snv-video' + (x.id === v.playing ? ' on' : '');
      b.title = 'Play here';
      b.innerHTML = `<span class="snv-thumb"><img loading="lazy" alt="" src="https://i.ytimg.com/vi/${encodeURIComponent(x.id)}/mqdefault.jpg"><span class="snv-play">${PLAY}</span><i>${esc(nv.fmtDuration(x.seconds))}</i></span>
        <span class="snv-meta"><b>${esc(x.title)}</b><span>${esc(x.channel || '')}</span></span>`;
      b.onclick = () => { v.playing = x.id; paint(v); body.scrollTop = 0; };
      card.appendChild(b);
    }
    body.appendChild(card);
  }
}

const b64Of = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/**
 * Find (or find again) the videos for a notes PDF and keep them on the file.
 * @param {object} t  { classId, modId, fileId, text?, context? }  text: the notes'
 *   Markdown when it is at hand (right after generating); else the PDF is read.
 * @param {boolean} asked  she pressed the button (no toast; errors show in the column)
 */
export async function run(t, asked) {
  const id = t && t.fileId;
  if (!id || _running.has(id)) return;
  const say = (s) => { _running.set(id, s); repaintAll(id); };
  _errors.delete(id);
  if (_errors.size > 50) _errors.clear();
  say('Reading the notes…');
  try {
    const f = meta(t);
    if (!f) throw new Error('The notes PDF is gone.');
    let text = String(t.text || '');
    if (!text.trim()) {
      const blob = B().resolveBlob ? await B().resolveBlob(f) : null;
      if (!blob) throw new Error('The PDF could not be read on this device.');
      text = await ai.pdfText(await b64Of(blob));
    }
    const res = await nv.findVideos({ text, context: t.context, key: `${id}:${Date.now()}`, onStatus: say });
    if (!B().setFileMeta || !B().setFileMeta(t.classId, t.modId, id, { videos: res })) throw new Error('The notes PDF is gone.');
    if (!asked) toast('check', 'Videos ready', `${res.concepts.reduce((n, c) => n + c.videos.length, 0)} videos for “${String(f.name || 'the notes').replace(/\.pdf$/i, '')}”. Open the PDF to watch them.`);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    console.warn('[StudyOS] videos not found:', e);
    _errors.set(id, msg);
    if (!asked) toast('alert', 'Videos not found', msg);
  } finally {
    _running.delete(id);
    repaintAll(id);
  }
}

export default { openViewer, run };
