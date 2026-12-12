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
 *
 * Ink, bookmarks, laser, full screen (the toolbar above the pages):
 *   - Ink: pen and highlighter strokes over the pages (model: note-ink.js).
 *     The PDF never changes. The strokes are their own blob, id
 *     `<fileId>_ink`, in IndexedDB and studyos-files; the file's metadata
 *     only carries ink: { id, url, at }. Saved here 1.5s after the last
 *     change, uploaded 30s after it (and on close or when the tab hides),
 *     only when the strokes changed. Last write wins; another device's ink
 *     shows the next time the viewer opens.
 *   - Pencil vs finger (Apple Notes' "Only Draws with Apple Pencil"): only a
 *     pen or a mouse draws; a finger always scrolls. A stylus touch never
 *     scrolls while a drawing tool is on, and a palm that lands mid-stroke
 *     does not scroll.
 *   - Zoom: two fingers pinch (1x to 4x, any tool; a Pencil touch never zooms;
 *     ctrl+wheel on a trackpad). Pinch/ctrl+wheel scale the pages live with a
 *     transform; the real width (--z) and scroll are set once when the gesture
 *     ends. Pages near the
 *     view are re-drawn sharper (at most 4, 3072px) and the rest go back to the
 *     base size, so memory stays capped.
 *   - Double-tap: two quick taps of the Apple Pencil tip switch pen/highlighter
 *     <-> eraser (back to the drawing tool used last); the taps leave no ink. A
 *     finger double-tap does nothing (Safari never sees the Pencil's barrel
 *     double-tap or squeeze).
 *   - Eraser: Object removes whole strokes; Area rubs a circle (5 radii, 4 to
 *     32 px, set in the eraser options) out of strokes, cutting them in two.
 *     Mode, radius and the last drawing tool are saved per device.
 *   - Bookmarks: page numbers on the file's metadata (bookmarks: [n], max 200).
 *   - Laser: a fading trail, never saved; its frame loop runs only while
 *     there is a trail.
 *   - Full screen: CSS (.snv-full) plus the Fullscreen API where there is one.
 * ------------------------------------------------------------------------- */

import * as nv from './note-videos.js';
import * as ai from './ai.js';
import * as ink from './note-ink.js';
import { sheet, toast, esc } from './sheet.js';

const _views = new Set();         // open viewers
const _running = new Map();       // fileId -> status text, while a find runs
const _errors = new Map();        // fileId -> why the last find failed (this visit only)

const B = () => window._sosBridge || {};
const MAX_PAGES = 120;

const PLAY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
const I = {
  read: svg('<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5v-7a1.5 1.5 0 0 1 3 0V11M14 10.5V5.5a1.5 1.5 0 0 1 3 0V12M17 9.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.9-2.6L4.3 14.2a1.6 1.6 0 0 1 2.6-1.9L8 14"/>'),
  pen: svg('<path d="M4 20l1-4L16 5a2.1 2.1 0 0 1 3 3L8 19zM14 7l3 3"/>'),
  hl: svg('<path d="M14.5 4.5l5 5-7 7H8v-4.5zM8 12l4.5 4.5M4 20h7"/>'),
  erase: svg('<path d="M9 20h11M5.6 14.4l8.8-8.8a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L11 19H8.4zM10 10l4 4"/>'),
  laser: svg('<circle cx="12" cy="12" r="2.6"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2 2M16.4 16.4l2 2M5.6 18.4l2-2M16.4 7.6l2-2"/>'),
  undo: svg('<path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
  redo: svg('<path d="M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>'),
  eobj: svg('<path d="M3 14c2-6 4-6 6-1s4 5 6-1 4-4 6 0M5 20L19 4"/>'),
  mark: svg('<path d="M6.5 4h11v16.5L12 16.8l-5.5 3.7z"/>'),
  marks: svg('<path d="M9 7h10v14l-5-3.4L9 21zM6 17V3h9"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  unfull: svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
};
const TOOLS = [['read', 'Read: a finger or the mouse scrolls'], ['pen', 'Pen'], ['hl', 'Highlighter'], ['erase', 'Eraser'], ['laser', 'Laser pointer']];
const TOOLBAR = `<div class="snv-tools" role="toolbar" aria-label="Notes tools">
  ${TOOLS.map(([k, t]) => `<button type="button" class="snv-tb" data-tool="${k}" title="${t}" aria-label="${t}">${I[k]}</button>`).join('')}
  <button type="button" class="snv-tb snv-dot" data-color title="Pen colour" aria-label="Pen colour"><i></i></button>
  <button type="button" class="snv-tb" data-eopts title="Eraser options" aria-label="Eraser options" hidden></button>
  <span class="snv-sep"></span>
  <button type="button" class="snv-tb" data-undo title="Undo" aria-label="Undo" disabled>${I.undo}</button>
  <button type="button" class="snv-tb" data-redo title="Redo" aria-label="Redo" disabled>${I.redo}</button>
  <span class="snv-sep"></span>
  <button type="button" class="snv-tb" data-mark title="Bookmark this page" aria-label="Bookmark this page">${I.mark}</button>
  <button type="button" class="snv-tb" data-marks title="Bookmarks" aria-label="Bookmarks">${I.marks}</button>
  <span class="snv-gap"></span>
  <button type="button" class="snv-tb" data-full title="Full screen" aria-label="Full screen">${I.full}</button>
</div>`;
const RIBBON = '<svg class="snv-rib" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-label="Bookmarked"><path d="M6.5 2h11v19.5L12 17.8l-5.5 3.7z"/></svg>';

const CSS = `
.sos-ai-sheet.snv-sheet .modal { width: min(1500px, 96vw) !important; max-width: 96vw !important; height: 92vh; height: 92dvh; display: flex; flex-direction: column; }
.sos-ai-sheet.snv-sheet .modal-scroll-body { flex: 1; min-height: 0; overflow: hidden; display: flex; }
.snv-view { flex: 1; min-height: 0; display: flex; gap: 12px; }
.snv-doc { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 8px; position: relative; }
.snv-stage { flex: 1; min-height: 0; position: relative; display: flex; }
.snv-pdf { flex: 1 1 auto; min-width: 0; overflow: auto; touch-action: pan-x pan-y; background: #141416; border: 1px solid rgba(255,255,255,0.09); border-radius: 6px; padding: 14px; }
.snv-pages { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; transform-origin: 0 0; }
.snv-pdf.snv-zooming .snv-pages { will-change: transform; }
.snv-page { position: relative; flex: none; width: calc(min(100%, 900px) * var(--z, 1)); margin: 0 auto; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.snv-pdf canvas { display: block; width: 100%; height: auto; background: #fff; border-radius: 2px; box-shadow: 0 2px 10px rgba(0,0,0,.4); }
.snv-pdf canvas.snv-ink { position: absolute; inset: 0; width: 100%; height: 100%; max-width: none; background: transparent; box-shadow: none; pointer-events: none; }
.snv-pdf:not([data-tool="read"]) .snv-page { cursor: crosshair; }
.snv-pdf[data-tool="laser"] .snv-page { cursor: none; }
.snv-rib { position: absolute; top: -2px; right: 14px; width: 18px; height: 22px; color: #E5484D; pointer-events: none; }
.snv-rib path { fill: currentColor; }
.snv-ring { position: absolute; left: 0; top: 0; border: 1.5px solid var(--accent); border-radius: 50%; pointer-events: none; display: none; }
.snv-laser { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.snv-tools { flex: none; display: flex; align-items: center; gap: 4px; overflow-x: auto; scrollbar-width: none; }
.snv-tools::-webkit-scrollbar { display: none; }
.snv-tb { flex: none; width: 28px; height: 28px; padding: 5px; display: inline-flex; align-items: center; justify-content: center; background: none; border: 1px solid var(--border2); border-radius: 7px; color: var(--text2); cursor: pointer; }
.snv-tb svg { width: 16px; height: 16px; }
.snv-tb.on { border-color: var(--accent); color: var(--text); }
.snv-tb.filled svg { fill: currentColor; }
.snv-tb[data-mark].filled { color: #E5484D; border-color: #E5484D; }
.snv-tb:disabled { opacity: .35; cursor: default; }
.snv-tb[hidden] { display: none; }
.snv-dot i { width: 12px; height: 12px; border-radius: 50%; display: block; }
.snv-sep { flex: none; width: 1px; height: 18px; background: var(--border2); margin: 0 4px; }
.snv-gap { flex: 1; min-width: 8px; }
.snv-pop { position: absolute; z-index: 5; min-width: 130px; max-height: 50%; overflow-y: auto; background: #1B1C1E; border: 1px solid var(--border2); border-radius: 8px; padding: 6px; display: flex; flex-direction: column; gap: 4px; box-shadow: 0 8px 24px rgba(0,0,0,.45); }
.snv-pop.row { flex-direction: row; min-width: 0; }
.snv-pop .snv-row.on { border-color: var(--accent); }
.snv-pop .snv-prow { display: flex; gap: 4px; }
.snv-swatch[data-r] { padding: 0; }
.snv-swatch svg { display: block; margin: auto; }
.snv-pop .snv-row { text-align: left; background: none; border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 12.5px; color: var(--text); cursor: pointer; font-family: inherit; }
.snv-swatch { width: 28px; height: 28px; border-radius: 50%; border: 1px solid var(--border2); background: none; padding: 5px; cursor: pointer; }
.snv-swatch i { display: block; width: 100%; height: 100%; border-radius: 50%; }
.snv-swatch.on { border-color: var(--accent); }
.sos-ai-sheet.snv-sheet.snv-full .modal { position: fixed; inset: 0; width: 100vw !important; max-width: 100vw !important; height: 100vh; height: 100dvh; max-height: none; border-radius: 0 !important; margin: 0; }
.snv-full .modal-title, .snv-full .modal-footer { display: none !important; }
.snv-full .snv.folded { flex: 0 0 auto; width: auto; align-self: flex-start; max-height: none; }
.snv-full .snv.folded .snv-body { display: none; }
.snv-full .snv-title { cursor: pointer; }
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
  const v = { t: { classId: cls.id, modId: mod.id, fileId: f.id }, cls, playing: '', task: null, closed: false,
    pages: [], tool: 'read', color: 0, full: false, drag: null, pop: null, raf: {}, off: [],
    emode: 'object', eraseR: 14, lastDraw: 'pen', zoom: 1, pdfDoc: null, zt: 0, tap: null, pinch: null, baseW: 0,
    ink: { state: ink.empty(), hist: new ink.History(100), loaded: false, id: '', localKey: '', cloudKey: '', timers: {} },
    laser: { canvas: null, trail: [] } };
  const s = sheet(String(f.name || 'Notes').replace(/\.pdf$/i, ''), `
    <div class="snv-view">
      <div class="snv-doc">
        ${TOOLBAR}
        <div class="snv-stage">
          <div class="snv-pdf" aria-label="The notes PDF"><div class="snv-msg">Opening the PDF…</div></div>
          <canvas class="snv-laser" aria-hidden="true"></canvas>
        </div>
      </div>
      <aside class="snv${window.matchMedia && matchMedia('(max-width: 900px)').matches ? ' folded' : ''}" aria-label="Videos">
        <div class="snv-head"><button type="button" class="snv-title">Videos</button><span data-act></span></div>
        <div class="snv-body"></div>
      </aside>
    </div>`, { onClose: () => close(v) });
  s.overlay.classList.add('snv-sheet');
  s.footer.innerHTML = '<button class="btn" data-tab type="button">Open in a new tab</button><button class="btn" data-close type="button">Close</button>';
  s.footer.querySelector('[data-close]').onclick = () => s.close();
  s.footer.querySelector('[data-tab]').onclick = () => { if (typeof window.sosOpenFile === 'function') window.sosOpenFile(meta(v.t) || f); };
  v.overlay = s.overlay;
  v.el = s.body.querySelector('.snv');
  v.doc = s.body.querySelector('.snv-doc');
  v.tools = s.body.querySelector('.snv-tools');
  v.pdf = s.body.querySelector('.snv-pdf');
  v.laser.canvas = s.body.querySelector('.snv-laser');
  v.el.querySelector('.snv-title').onclick = () => v.el.classList.toggle('folded');
  const file = meta(v.t) || f;
  v.ink.id = B().inkId ? B().inkId(file) : String(file.fileId || file.id) + '_ink';
  v.inkLoad = B().getInk ? Promise.resolve(B().getInk(file)).catch(() => null) : Promise.resolve(null);
  _views.add(v);
  paint(v);
  wireInk(v);
  drawPdf(v, file);
  return v;
}

function close(v) {
  if (v.closed) return;
  setFull(v, false);
  closePop(v);
  v.closed = true;
  _views.delete(v);
  if (v.task) { try { v.task.destroy(); } catch (e) {} v.task = null; }
  // The ink goes to this device and the cloud now (it was encoded before this returns).
  if (v.ink.loaded) saveCloud(v);
  Object.values(v.ink.timers).forEach(clearTimeout);
  Object.values(v.raf).forEach((id) => id && cancelAnimationFrame(id));
  v.off.forEach((fn) => fn());
  v.off = [];
  v.ink.hist.clear();
  v.laser.trail.length = 0;
  v.drag = null;
  clearTimeout(v.zt);
  clearTimeout(v.zw);
  v.zg = v.box = null;
  v.pinch = v.tap = null;
  v.pdfDoc = null;
  v.pages.forEach((pg) => { pg.tok++; if (pg.rt) { try { pg.rt.cancel(); } catch (e) {} pg.rt = null; } });
  // Free the pages' and the ink's pixels and stop a playing video now, not when the node goes.
  v.pdf.querySelectorAll('canvas').forEach((c) => { c.width = 0; c.height = 0; });
  v.laser.canvas.width = v.laser.canvas.height = 0;
  v.pages = [];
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
    v.pdfDoc = doc;
    // The ink was asked for before the PDF; it is a local read, so it is here by now.
    v.ink.state = ink.decode(await v.inkLoad);
    v.ink.localKey = v.ink.cloudKey = keyOf(v.ink.state);
    const m = meta(v.t);
    // Saved here but never reached the cloud (or newer than the cloud's): upload on the next save.
    if (Object.keys(v.ink.state.pages).length && !(m && m.ink && +m.ink.at >= v.ink.state.at)) v.ink.cloudKey = null;
    if (v.closed) return;
    v.ink.loaded = true;
    v.pdf.innerHTML = '';
    v.box = document.createElement('div');
    v.box.className = 'snv-pages';
    v.pdf.appendChild(v.box);
    const width = Math.min(900, Math.max(320, v.pdf.clientWidth - 28));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    v.baseW = Math.round(width * dpr);
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES) && !v.closed; n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: (width * dpr) / page.getViewport({ scale: 1 }).width });
      const wrap = document.createElement('div');
      wrap.className = 'snv-page';
      wrap.dataset.page = String(n);
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      c.setAttribute('aria-label', `Page ${n}`);
      wrap.appendChild(c);
      v.box.appendChild(wrap);
      const pg = { n, wrap, canvas: c, ink: null, tok: 0, rt: null };
      v.pages.push(pg);
      paintMark(v, pg);
      if (v.ink.state.pages[n]) redrawInk(v, n);
      page.cleanup();
      await renderPage(v, pg, v.baseW);   // c is a blank placeholder that holds the layout until then
      if (n === 1) paintTools(v);
    }
  } catch (e) {
    if (!v.closed) say((e && e.message) || 'The PDF could not be shown. Use Open in a new tab.');
  }
}

/** Draw page pg at pxW canvas pixels across, swapping the new canvas in. A newer call cancels this one. */
async function renderPage(v, pg, pxW) {
  const tok = ++pg.tok;
  if (pg.rt) { try { pg.rt.cancel(); } catch (e) {} pg.rt = null; }
  if (!v.pdfDoc) return;
  const page = await v.pdfDoc.getPage(pg.n);
  if (v.closed || tok !== pg.tok) { page.cleanup(); return; }
  const vp = page.getViewport({ scale: pxW / page.getViewport({ scale: 1 }).width });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width);
  c.height = Math.floor(vp.height);
  c.setAttribute('aria-label', `Page ${pg.n}`);
  const task = page.render({ canvasContext: c.getContext('2d'), viewport: vp });
  pg.rt = task;
  try { await task.promise; } catch (e) { c.width = c.height = 0; page.cleanup(); return; }   // cancelled
  page.cleanup();
  if (v.closed || tok !== pg.tok) { c.width = c.height = 0; return; }
  pg.rt = null;
  const old = pg.canvas;
  if (old && old.parentNode === pg.wrap) pg.wrap.replaceChild(c, old); else pg.wrap.insertBefore(c, pg.wrap.firstChild);
  if (old) old.width = old.height = 0;
  pg.canvas = c;
  if (pg.ink) {
    pg.ink.width = c.width;
    pg.ink.height = c.height;
    redrawInk(v, pg.n);
  }
}

/** After a zoom: sharp pages near the view (at most 4, 3072px), the rest back to the base size. */
async function sharpen(v) {
  if (v.closed || !v.pdfDoc || !v.baseW) return;
  const run = v.sharpRun = (v.sharpRun || 0) + 1;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vr = v.pdf.getBoundingClientRect();
  const mid = (vr.top + vr.bottom) / 2;
  const hi = v.pages
    .map((pg) => ({ pg, b: pg.wrap.getBoundingClientRect() }))
    .filter(({ b }) => b.bottom > vr.top - vr.height && b.top < vr.bottom + vr.height)
    .sort((a, b) => Math.abs((a.b.top + a.b.bottom) / 2 - mid) - Math.abs((b.b.top + b.b.bottom) / 2 - mid))
    .slice(0, 4).map((x) => x.pg);
  for (const pg of v.pages) {
    if (v.closed || run !== v.sharpRun) return;
    const cur = pg.canvas ? pg.canvas.width : 0;
    const target = hi.includes(pg) ? Math.min(3072, Math.round(pg.wrap.clientWidth * dpr)) : (cur > v.baseW ? v.baseW : cur);
    if (!cur || Math.abs(cur - target) <= cur * 0.15 && Math.abs(cur - target) <= target * 0.15) continue;
    await renderPage(v, pg, target);
  }
}

// ── Ink, laser, bookmarks, full screen ───────────────────────────────────
const TOOL_KEY = 'sos_ink_tool';
const ERASE_PX = 10;
const ERASE_SIZES = [4, 8, 14, 22, 32];   // area eraser radius, CSS px
let _warned = false;
const warnOnce = (msg, e) => { if (!_warned) { _warned = true; console.warn('[StudyOS] ' + msg, e); } };
const keyOf = (state) => JSON.stringify(state.pages);   // what counts as a change (not the time)

function wireInk(v) {
  try {
    const [tool, c, em, er, ld] = String(localStorage.getItem(TOOL_KEY) || '').split(':');
    if (TOOLS.some(([k]) => k === tool)) v.tool = tool;
    if (ink.COLORS[+c]) v.color = +c;
    if (em === 'object' || em === 'area') v.emode = em;
    if (ERASE_SIZES.includes(+er)) v.eraseR = +er;
    if (ld === 'pen' || ld === 'hl') v.lastDraw = ld;
  } catch (e) {}
  v.ring = document.createElement('div');
  v.ring.className = 'snv-ring';

  v.tools.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tool === 'erase' && v.tool === 'erase') openPop(v, b, 'eraser');
    else if (b.dataset.tool) setTool(v, b.dataset.tool);
    else if (b.hasAttribute('data-eopts')) openPop(v, b, 'eraser');
    else if (b.hasAttribute('data-color')) openPop(v, b, 'color');
    else if (b.hasAttribute('data-undo')) undoRedo(v, 'undo');
    else if (b.hasAttribute('data-redo')) undoRedo(v, 'redo');
    else if (b.hasAttribute('data-mark')) toggleMark(v);
    else if (b.hasAttribute('data-marks')) openPop(v, b, 'marks');
    else if (b.hasAttribute('data-full')) setFull(v, !v.full);
  });

  const p = v.pdf;
  p.addEventListener('pointerdown', (e) => onDown(v, e));
  p.addEventListener('pointermove', (e) => onMove(v, e));
  p.addEventListener('pointerup', (e) => onUp(v, e));
  p.addEventListener('pointercancel', (e) => onUp(v, e));
  p.addEventListener('pointerleave', () => { v.ring.style.display = 'none'; });
  // A finger always scrolls; the Pencil must not, or a stroke drags the page.
  p.addEventListener('touchstart', (e) => {
    const ts = e.touches;
    const stylus = [...ts].some((t) => t.touchType === 'stylus');
    // Two fingers pinch to zoom, in every tool; a Pencil touch never zooms.
    if (ts.length === 2 && !stylus && !v.drag) {
      e.preventDefault();
      const m = mid2(ts);
      zoomBegin(v, m.x, m.y);
      v.pinch = { d0: Math.max(1, m.d), z0: v.zoom };
      return;
    }
    if (v.tool === 'read') return;
    if (v.drag) { e.preventDefault(); return; } // a palm while the Pencil draws
    if (stylus) e.preventDefault();
  }, { passive: false });
  p.addEventListener('touchmove', (e) => {
    const pn = v.pinch;
    if (!pn) return;
    e.preventDefault();
    if (e.touches.length < 2) return;
    const m = mid2(e.touches);
    zoomTo(v, pn.z0 * m.d / pn.d0, m.x, m.y);
  }, { passive: false });
  const touchEnd = (e) => {
    if (e.touches.length >= 2) return;
    v.pinch = null;
    if (v.zg) zoomCommit(v);
  };
  p.addEventListener('touchend', touchEnd, { passive: false });
  p.addEventListener('touchcancel', touchEnd, { passive: false });
  // iOS Safari's own pinch events, which would zoom the whole page.
  p.addEventListener('gesturestart', (e) => e.preventDefault());
  p.addEventListener('gesturechange', (e) => e.preventDefault());
  p.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    if (!v.zg) zoomBegin(v, e.clientX, e.clientY);
    zoomTo(v, v.zg.z * Math.exp(-e.deltaY / 200), v.zg.cx0, v.zg.cy0);
    clearTimeout(v.zw);
    v.zw = setTimeout(() => zoomCommit(v), 140);
  }, { passive: false });
  p.addEventListener('scroll', () => {
    if (v.raf.scroll) return;
    v.raf.scroll = requestAnimationFrame(() => {
      v.raf.scroll = 0;
      paintTools(v);
      if (v.zoom > 1 && !v.zg) { clearTimeout(v.zt); v.zt = setTimeout(() => sharpen(v), 350); }
    });
  }, { passive: true });

  // Outside the viewer's own tree: removed in close().
  const on = (target, type, fn, opt) => { target.addEventListener(type, fn, opt); v.off.push(() => target.removeEventListener(type, fn, opt)); };
  on(window, 'keydown', (e) => onKey(v, e), true);
  const fsGone = () => {
    const el = document.fullscreenElement || document.webkitFullscreenElement;
    if (el === v.overlay) v.fsApi = true;
    else if (!el && v.full && v.fsApi) setFull(v, false);
  };
  on(document, 'fullscreenchange', fsGone);
  on(document, 'webkitfullscreenchange', fsGone);
  on(document, 'visibilitychange', () => { if (document.visibilityState === 'hidden' && v.ink.loaded) saveCloud(v); });
  paintTools(v);
}

const ZOOM_MAX = 4;

/** Start a zoom gesture: pages are scaled with a transform until zoomCommit sets the real width. */
function zoomBegin(v, cx, cy) {
  if (v.zg || !v.box) return;
  const p = v.pdf, r = p.getBoundingClientRect(), cs = getComputedStyle(p);
  const px = p.scrollLeft + cx - r.left, py = p.scrollTop + cy - r.top;
  v.zg = {
    z0: v.zoom, z: v.zoom, cx0: cx, cy0: cy, cx, cy,
    ax: px / v.zoom, ay: py / v.zoom,
    ox: px - (parseFloat(cs.paddingLeft) || 0), oy: py - (parseFloat(cs.paddingTop) || 0),
  };
  p.classList.add('snv-zooming');
  v.sharpRun = (v.sharpRun || 0) + 1;   // cancels a running sharpen
  clearTimeout(v.zt);
  v.ring.style.display = 'none';
}

/** Move the gesture to scale z (1..4) with its midpoint at (cx, cy); one transform write per frame. */
function zoomTo(v, z, cx, cy) {
  const g = v.zg;
  if (!g) return;
  g.z = Math.max(1, Math.min(ZOOM_MAX, z));
  g.cx = cx; g.cy = cy;
  if (v.raf.zoom) return;
  v.raf.zoom = requestAnimationFrame(() => {
    v.raf.zoom = 0;
    zoomPaint(v);
  });
}

function zoomPaint(v) {
  const g = v.zg;
  if (!g || !v.box) return;
  v.box.style.transformOrigin = g.ox + 'px ' + g.oy + 'px';
  v.box.style.transform = `translate(${g.cx - g.cx0}px, ${g.cy - g.cy0}px) scale(${g.z / g.z0})`;
}

/** End the gesture: the real width and the scroll are set once. */
function zoomCommit(v) {
  const g = v.zg;
  if (!g) return;
  if (v.raf.zoom) { cancelAnimationFrame(v.raf.zoom); v.raf.zoom = 0; }
  clearTimeout(v.zw);
  const p = v.pdf, r = p.getBoundingClientRect();
  v.box.style.transform = '';
  v.box.style.transformOrigin = '';
  p.style.setProperty('--z', String(g.z));
  v.zoom = g.z;
  p.scrollLeft = g.ax * g.z - (g.cx - r.left);
  p.scrollTop = g.ay * g.z - (g.cy - r.top);
  p.classList.remove('snv-zooming');
  v.zg = null;
  clearTimeout(v.zt);
  v.zt = setTimeout(() => sharpen(v), 350);
}

// Distance and midpoint of the first two touches.
function mid2(ts) {
  const a = ts[0], b = ts[1];
  return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}

/** Double-tap: pen or highlighter -> eraser, eraser -> the drawing tool used last. True if it switched. */
function toggleEraser(v) {
  if (!['pen', 'hl', 'erase'].includes(v.tool)) return false;
  setTool(v, v.tool === 'erase' ? v.lastDraw : 'erase');
  return true;
}

function saveTool(v) {
  try { localStorage.setItem(TOOL_KEY, [v.tool, v.color, v.emode, v.eraseR, v.lastDraw].join(':')); } catch (e) {}
}

function setTool(v, tool) {
  v.tool = tool;
  if (tool === 'pen' || tool === 'hl') v.lastDraw = tool;
  closePop(v);
  v.ring.style.display = 'none';
  saveTool(v);
  paintTools(v);
}

function paintTools(v) {
  if (v.closed) return;
  v.pdf.dataset.tool = v.tool;
  v.tools.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === v.tool));
  const dot = v.tools.querySelector('[data-color]');
  dot.hidden = v.tool !== 'pen';
  dot.querySelector('i').style.background = ink.COLORS[v.color];
  const eo = v.tools.querySelector('[data-eopts]');
  eo.hidden = v.tool !== 'erase';
  eo.innerHTML = v.emode === 'area' ? eraserCircle(v.eraseR, 16) : I.eobj;
  v.tools.querySelector('[data-undo]').disabled = !v.ink.hist.canUndo;
  v.tools.querySelector('[data-redo]').disabled = !v.ink.hist.canRedo;
  const cur = currentPage(v);
  const marked = !!cur && marks(v).includes(cur);
  const mb = v.tools.querySelector('[data-mark]');
  mb.classList.toggle('filled', marked);
  mb.title = marked ? `Remove the bookmark on page ${cur}` : 'Bookmark this page';
  const fb = v.tools.querySelector('[data-full]');
  fb.innerHTML = v.full ? I.unfull : I.full;
  fb.title = v.full ? 'Leave full screen' : 'Full screen';
  fb.classList.toggle('on', v.full);
}

// An outline circle for an area-eraser radius (CSS px), scaled to fit `max` px.
function eraserCircle(r, max) {
  const d = Math.max(4, Math.min(max, r * 2 * max / 64 + 4));
  return `<svg viewBox="0 0 ${max} ${max}" width="${max}" height="${max}" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="${max / 2}" cy="${max / 2}" r="${(d / 2 - 0.8).toFixed(1)}"/></svg>`;
}

function onKey(v, e) {
  if (v.closed) return;
  const tag = (e.target && e.target.tagName) || '';
  if (e.key === 'Escape' && (v.pop || v.full)) {
    // Before the sheet's own Esc (which would close the viewer).
    e.stopPropagation();
    e.preventDefault();
    if (v.pop) closePop(v); else setFull(v, false);
  } else if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z') && !/INPUT|TEXTAREA/.test(tag)) {
    e.preventDefault();
    undoRedo(v, e.shiftKey ? 'redo' : 'undo');
  }
}

// Where a pointer is on a page, as fractions of the page width.
function pagePoint(pg, e) {
  const r = pg.wrap.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.width, w: r.width };
}
function pageAt(v, x, y) {
  const el = document.elementFromPoint(x, y);
  const w = el && el.closest && el.closest('.snv-page');
  return w ? v.pages[+w.dataset.page - 1] || null : null;
}
const pressureOf = (e) => (e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5);
const evsOf = (e) => { const l = e.getCoalescedEvents ? e.getCoalescedEvents() : null; return l && l.length ? l : [e]; };

function onDown(v, e) {
  if (v.closed || v.tool === 'read' || !v.ink.loaded) return;
  if (e.pointerType === 'touch') return;                 // a finger scrolls
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  closePop(v);
  if (v.tool === 'laser') {
    e.preventDefault();
    try { v.pdf.setPointerCapture(e.pointerId); } catch (err) {}
    v.drag = { id: e.pointerId, laser: true };
    laserAdd(v, e.clientX, e.clientY);
    return;
  }
  const pg = pageAt(v, e.clientX, e.clientY);
  if (!pg) return;
  e.preventDefault();
  try { v.pdf.setPointerCapture(e.pointerId); } catch (err) {}
  v.ring.style.display = 'none';
  if (v.tool === 'erase') {
    v.drag = { id: e.pointerId, erased: new Map(), ...tapInfo(e) };   // page -> { removed, added }
    eraseAt(v, e);
    return;
  }
  const s = ink.newStroke(v.tool === 'hl' ? 'hl' : 'pen', v.color);
  const pt = pagePoint(pg, e);
  ink.addPoint(s, pt.x, pt.y, pressureOf(e));
  (v.ink.state.pages[pg.n] || (v.ink.state.pages[pg.n] = [])).push(s);
  v.drag = { id: e.pointerId, pg, stroke: s, ...tapInfo(e) };
  redrawInk(v, pg.n);
}

function onMove(v, e) {
  if (v.closed || e.pointerType === 'touch') return;
  const d = v.drag;
  if (v.tool === 'laser') { for (const c of evsOf(e)) laserAdd(v, c.clientX, c.clientY); return; }
  if (!d) { if (e.pointerType === 'pen' && e.buttons === 0) hoverRing(v, e); return; }
  if (d.id !== e.pointerId) return;
  if (d.erased) { for (const c of evsOf(e)) eraseAt(v, c); return; }
  if (!d.stroke) return;
  let added = false;
  for (const c of evsOf(e)) {
    const pt = pagePoint(d.pg, c);
    added = ink.addPoint(d.stroke, pt.x, pt.y, pressureOf(c)) || added;
  }
  if (added && !v.raf.draw) v.raf.draw = requestAnimationFrame(() => { v.raf.draw = 0; if (!v.closed) redrawInk(v, d.pg.n); });
}

function onUp(v, e) {
  const d = v.drag;
  if (!d || d.id !== e.pointerId) return;
  v.drag = null;
  try { v.pdf.releasePointerCapture(e.pointerId); } catch (err) {}
  if (v.closed || d.laser) return;
  if (d.erased) {
    v.ring.style.display = 'none';
    let any = 0, entry = null;
    for (const [n, rec] of d.erased) {
      if (!rec.removed.length && !rec.added.length) continue;
      entry = { op: 'erase', page: n, strokes: rec.removed, added: rec.added };
      v.ink.hist.push(entry);
      any++;
    }
    if (any) changed(v);
    penTap(v, d, e, any === 1 ? entry : null);
    return;
  }
  if (v.raf.draw) { cancelAnimationFrame(v.raf.draw); v.raf.draw = 0; }
  redrawInk(v, d.pg.n);
  const entry = { op: 'add', page: d.pg.n, strokes: [d.stroke] };
  v.ink.hist.push(entry);
  changed(v);
  penTap(v, d, e, entry);
}

const tapInfo = (e) => ({ pen: e.pointerType === 'pen', t0: performance.now(), x0: e.clientX, y0: e.clientY });

/** Two quick Pencil-tip taps switch pen/highlighter <-> eraser; the ink the taps left is taken back. */
function penTap(v, d, e, entry) {
  if (!d.pen) return;
  const now = performance.now();
  if (now - d.t0 > 250 || Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 8) { v.tap = null; return; }
  const prev = v.tap;
  if (prev && now - prev.t <= 350 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= 30) {
    v.tap = null;
    let any = false;
    for (const en of [entry, prev.entry]) {
      const n = en && v.ink.hist.retract(v.ink.state, en);
      if (n) { redrawInk(v, n); any = true; }
    }
    if (any) changed(v);
    toggleEraser(v);
  } else v.tap = { x: e.clientX, y: e.clientY, t: now, entry };
}

function eraseAt(v, e) {
  const pg = pageAt(v, e.clientX, e.clientY);
  const list = pg && v.ink.state.pages[pg.n];
  if (!list) return;
  const pt = pagePoint(pg, e);
  const area = v.emode === 'area';
  const r = (area ? v.eraseR : ERASE_PX) / pt.w;
  if (area) placeRing(v, pg, pt, v.eraseR * 2);
  const gone = [], pieces = [];
  const keep = [];
  for (const s of list) {
    if (area) {
      const cut = ink.eraseArea(s, pt.x, pt.y, r);
      if (cut) { gone.push(s); pieces.push(...cut); continue; }
    } else if (ink.hitStroke(s, pt.x, pt.y, r)) { gone.push(s); continue; }
    keep.push(s);
  }
  if (!gone.length) return;
  const next = keep.concat(pieces);
  if (next.length) v.ink.state.pages[pg.n] = next; else delete v.ink.state.pages[pg.n];
  const m = v.drag.erased;
  const rec = m.get(pg.n) || { removed: [], added: [] };
  m.set(pg.n, rec);
  for (const s of gone) {
    const k = rec.added.indexOf(s);
    if (k >= 0) rec.added.splice(k, 1); else rec.removed.push(s);
  }
  rec.added.push(...pieces);
  redrawInk(v, pg.n);
}

function placeRing(v, pg, pt, size) {
  if (v.ring.parentNode !== pg.wrap) pg.wrap.appendChild(v.ring);
  v.ring.style.width = v.ring.style.height = size + 'px';
  v.ring.style.transform = `translate(${pt.x * pt.w - size / 2}px, ${pt.y * pt.w - size / 2}px)`;
  v.ring.style.display = 'block';
}

function hoverRing(v, e) {
  if (!['pen', 'hl', 'erase'].includes(v.tool)) return;
  const pg = pageAt(v, e.clientX, e.clientY);
  if (!pg) { v.ring.style.display = 'none'; return; }
  const pt = pagePoint(pg, e);
  const size = v.tool === 'erase' ? (v.emode === 'area' ? v.eraseR : ERASE_PX) * 2 : v.tool === 'hl' ? Math.max(8, ink.HL_W / 1000 * pt.w) : 8;
  placeRing(v, pg, pt, size);
}

/** Repaint one page's strokes; its overlay is made on first use. */
function redrawInk(v, n) {
  const pg = v.pages[n - 1];
  if (!pg) return;
  const list = v.ink.state.pages[n] || [];
  if (!pg.ink) {
    if (!list.length) return;
    pg.ink = document.createElement('canvas');
    pg.ink.className = 'snv-ink';
    pg.ink.width = pg.canvas.width;
    pg.ink.height = pg.canvas.height;
    pg.wrap.appendChild(pg.ink);
  }
  const ctx = pg.ink.getContext('2d');
  ctx.clearRect(0, 0, pg.ink.width, pg.ink.height);
  for (const s of list) ink.drawStroke(ctx, s, pg.ink.width);
}

function undoRedo(v, which) {
  if (!v.ink.loaded || v.drag) return;
  const n = v.ink.hist[which](v.ink.state);
  if (!n) return;
  redrawInk(v, n);
  changed(v);
}

// ── Saving the ink (rule 20: debounced, unchanged skipped) ──
function changed(v) {
  v.ink.state.at = Date.now();
  const T = v.ink.timers;
  clearTimeout(T.local); T.local = setTimeout(() => saveLocal(v), 1500);
  clearTimeout(T.cloud); T.cloud = setTimeout(() => saveCloud(v), 30000);
  paintTools(v);
}

/** Save to this device; resolves once written (or skipped). Encodes before its first await. */
function saveLocal(v) {
  clearTimeout(v.ink.timers.local);
  const key = keyOf(v.ink.state);
  if (key === v.ink.localKey || !B().putInkLocal) return Promise.resolve();
  const json = ink.encode(v.ink.state);
  v.ink.localKey = key;
  return Promise.resolve(B().putInkLocal(v.ink.id, json)).catch((e) => { v.ink.localKey = ''; warnOnce('ink not saved on this device:', e); });
}

function saveCloud(v) {
  clearTimeout(v.ink.timers.cloud);
  const key = keyOf(v.ink.state), at = v.ink.state.at || Date.now();
  const local = saveLocal(v);
  if (key === v.ink.cloudKey || !B().putInkCloud) return local;
  const json = ink.encode(v.ink.state);
  const prev = v.ink.cloudKey;
  v.ink.cloudKey = key;
  return local.then(() => B().putInkCloud(v.ink.id, json)).then((url) => {
    if (url && B().setFileMeta) B().setFileMeta(v.t.classId, v.t.modId, v.t.fileId, { ink: { id: v.ink.id, url, at } });
  }).catch((e) => {
    if (v.ink.cloudKey === key) v.ink.cloudKey = prev;
    warnOnce(e && e.notConfigured ? 'ink kept on this device only (no cloud set up).' : 'ink not uploaded; kept on this device:', e);
  });
}

// ── Laser: a fading trail, drawn only while there is one ──
function laserAdd(v, x, y) {
  const r = v.laser.canvas.getBoundingClientRect();
  const tr = v.laser.trail;
  tr.push({ x: x - r.left, y: y - r.top, t: performance.now() });
  if (tr.length > 64) tr.splice(0, tr.length - 64);
  if (!v.raf.laser && !document.hidden) {
    v.laser.canvas.dataset.live = '1';
    v.raf.laser = requestAnimationFrame(() => laserFrame(v));
  }
}

function laserFrame(v) {
  v.raf.laser = 0;
  const c = v.laser.canvas, tr = v.laser.trail;
  if (v.closed) return;
  const now = performance.now();
  while (tr.length && now - tr[0].t > 700) tr.shift();
  if (document.hidden) tr.length = 0;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  if (!tr.length) { delete c.dataset.live; c.width = c.height = 0; return; }
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(255,45,45,.9)';
  ctx.shadowBlur = 12;
  for (let i = 1; i < tr.length; i++) {
    const a = 1 - (now - tr[i].t) / 700;
    ctx.strokeStyle = `rgba(255,59,48,${(a * 0.85).toFixed(3)})`;
    ctx.lineWidth = 2 + 4 * a;
    ctx.beginPath();
    ctx.moveTo(tr[i - 1].x, tr[i - 1].y);
    ctx.lineTo(tr[i].x, tr[i].y);
    ctx.stroke();
  }
  const head = tr[tr.length - 1], ha = 1 - (now - head.t) / 700;
  ctx.fillStyle = `rgba(255,70,60,${ha.toFixed(3)})`;
  ctx.beginPath(); ctx.arc(head.x, head.y, 5, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = `rgba(255,235,230,${ha.toFixed(3)})`;
  ctx.beginPath(); ctx.arc(head.x, head.y, 2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  v.raf.laser = requestAnimationFrame(() => laserFrame(v));
}

// ── Full screen ──
function setFull(v, on) {
  if (v.full === on || v.closed) return;
  v.full = on;
  v.overlay.classList.toggle('snv-full', on);
  // studyos.css caps every modal's height with an ID rule and !important; only inline beats it.
  const m = v.overlay.querySelector('.modal');
  if (on) m.style.setProperty('max-height', 'none', 'important'); else m.style.removeProperty('max-height');
  if (on) {
    v.wasFolded = v.el.classList.contains('folded');
    v.el.classList.add('folded');
    const req = v.overlay.requestFullscreen || v.overlay.webkitRequestFullscreen;
    if (req) { try { const p = req.call(v.overlay); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
  } else {
    v.el.classList.toggle('folded', !!v.wasFolded);
    const el = document.fullscreenElement || document.webkitFullscreenElement;
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (el && exit) { try { const p = exit.call(document); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
    v.fsApi = false;
  }
  paintTools(v);
}

// ── Bookmarks: page numbers on the file's metadata ──
const marks = (v) => { const f = meta(v.t); return (f && Array.isArray(f.bookmarks)) ? f.bookmarks : []; };

/** The page under the middle of the PDF's view. */
function currentPage(v) {
  if (!v.pages.length) return 0;
  const r = v.pdf.getBoundingClientRect();
  const mid = r.top + r.height / 2;
  let best = v.pages[0].n, dist = Infinity;
  for (const pg of v.pages) {
    const b = pg.wrap.getBoundingClientRect();
    if (b.top <= mid && b.bottom >= mid) return pg.n;
    const dd = Math.min(Math.abs(b.top - mid), Math.abs(b.bottom - mid));
    if (dd < dist) { dist = dd; best = pg.n; }
  }
  return best;
}

function toggleMark(v) {
  const n = currentPage(v);
  if (!n || !B().setFileMeta) return;
  const list = marks(v);
  const next = list.includes(n) ? list.filter((x) => x !== n) : list.concat(n).sort((a, b) => a - b).slice(0, 200);
  B().setFileMeta(v.t.classId, v.t.modId, v.t.fileId, { bookmarks: next });
  v.pages.forEach((pg) => paintMark(v, pg));
  paintTools(v);
}

function paintMark(v, pg) {
  const on = marks(v).includes(pg.n);
  const rib = pg.wrap.querySelector('.snv-rib');
  if (on && !rib) pg.wrap.insertAdjacentHTML('beforeend', RIBBON);
  else if (!on && rib) rib.remove();
}

// ── The two small popovers: pen colour and the bookmarks list ──
function openPop(v, btn, kind) {
  const again = v.pop && v.pop.kind === kind;
  closePop(v);
  if (again) return;
  const box = document.createElement('div');
  box.className = 'snv-pop';
  if (kind === 'color') {
    box.classList.add('row');
    box.innerHTML = ink.COLORS.map((c, i) => `<button type="button" class="snv-swatch${i === v.color ? ' on' : ''}" data-i="${i}" aria-label="Colour ${i + 1}"><i style="background:${c}"></i></button>`).join('');
    box.onclick = (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      v.color = +b.dataset.i;
      setTool(v, 'pen');
    };
  } else if (kind === 'eraser') {
    const draw = () => {
      box.innerHTML = `<div class="snv-prow">${[['object', 'Object'], ['area', 'Area']].map(([m, t]) => `<button type="button" class="snv-row${v.emode === m ? ' on' : ''}" data-em="${m}">${t}</button>`).join('')}</div>`
        + (v.emode === 'area' ? `<div class="snv-prow">${ERASE_SIZES.map((r) => `<button type="button" class="snv-swatch${r === v.eraseR ? ' on' : ''}" data-r="${r}" aria-label="Radius ${r}" title="Radius ${r}">${eraserCircle(r, 26)}</button>`).join('')}</div>` : '');
    };
    draw();
    box.onclick = (e) => {
      const b = e.target.closest('[data-em],[data-r]');
      if (!b) return;
      if (b.dataset.em) v.emode = b.dataset.em; else v.eraseR = +b.dataset.r;
      saveTool(v);
      draw();
      paintTools(v);
    };
  } else {
    const list = marks(v);
    box.innerHTML = list.length
      ? list.map((n) => `<button type="button" class="snv-row" data-n="${n}">Page ${n}</button>`).join('')
      : '<div class="snv-msg">No bookmarks yet.</div>';
    box.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      const pg = b && v.pages[+b.dataset.n - 1];
      closePop(v);
      if (pg) pg.wrap.scrollIntoView({ block: 'start' });
    };
  }
  v.doc.appendChild(box);
  const d = v.doc.getBoundingClientRect(), r = btn.getBoundingClientRect();
  box.style.top = (r.bottom - d.top + 4) + 'px';
  box.style.left = Math.max(0, Math.min(r.left - d.left, d.width - box.offsetWidth)) + 'px';
  // A press anywhere else closes it (listener lives only while it is open).
  const away = (e) => { if (!box.contains(e.target) && e.target !== btn && !btn.contains(e.target)) closePop(v); };
  document.addEventListener('pointerdown', away, true);
  v.pop = { kind, box, off: () => document.removeEventListener('pointerdown', away, true) };
}

function closePop(v) {
  if (!v.pop) return;
  v.pop.off();
  v.pop.box.remove();
  v.pop = null;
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
