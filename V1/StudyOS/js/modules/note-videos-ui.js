/* ============================================================================
 * StudyOS — the Videos panel beside the notes
 * ============================================================================
 * Wherever StudyOS shows a module's notes (a Notes module, a Documents
 * module's own notes), a "Videos" column sits beside them: the videos found
 * for the note that is open, one outlined card per concept with the concept
 * as its heading. A click plays the video in the panel (YouTube's own player:
 * play/pause, seek, speed, quality, captions, fullscreen).
 *
 * The videos are kept on the note (note-videos.js). A generated note gets
 * them by itself after it is written (autoFind); any other note shows
 * "Find videos". Hooks, not imports: studyos.js calls window.sosNoteVideos.
 * ------------------------------------------------------------------------- */

import * as nv from './note-videos.js';
import { toast, esc } from './sheet.js';

const _panels = new Set();        // mounted panels; a detached one is dropped on the next pass
const _running = new Map();       // pageId -> status text, while a find runs
const _errors = new Map();        // pageId -> why the last find failed (this visit only)

const notes = () => window.SOSNotes;
const NB = () => window.Notebook;
const nbKey = () => (notes() && notes().KEY) || 'stn';

const PLAY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

const CSS = `
.snv-wrap { display: flex; gap: 12px; min-height: 0; }
.snv-wrap > .sos-nb-modal-host { flex: 1 1 auto; min-width: 0; height: auto !important; }
#module-detail-modal.notes-mode #module-detail-body .snv-wrap { flex: 1; min-height: 0; display: flex; flex-direction: row; }
.snv { flex: 0 0 360px; width: 360px; min-height: 0; display: flex; flex-direction: column; border: 1px solid rgba(255,255,255,0.09); border-radius: 6px; background: #1B1C1E; overflow: hidden; }
.snv-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid rgba(255,255,255,0.07); }
.snv-title { font-size: 10.5px; font-weight: 800; letter-spacing: 1.2px; text-transform: uppercase; color: var(--text2); margin-right: auto; background: none; border: 0; padding: 0; cursor: default; font-family: inherit; }
.snv-btn { background: none; border: 1px solid var(--border2); color: var(--text2); border-radius: 7px; padding: 5px 10px; font-size: 12px; cursor: pointer; font-family: inherit; }
.snv-btn:disabled { opacity: .45; cursor: default; }
.snv-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.snv-msg { font-size: 12.5px; line-height: 1.5; color: var(--text3); }
.snv-msg.err { color: var(--rose, #F2AFAF); }
.snv-player { position: relative; border: 1px solid var(--border2); border-radius: 8px; overflow: hidden; background: #000; }
.snv-player iframe { display: block; width: 100%; aspect-ratio: 16 / 9; border: 0; }
.snv-player-bar { display: flex; align-items: center; gap: 8px; padding: 7px 9px; background: #151517; font-size: 12px; color: var(--text2); }
.snv-player-bar span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.snv-x { flex: none; width: 26px; height: 26px; padding: 4px; display: inline-flex; align-items: center; justify-content: center; background: none; border: 1px solid var(--border2); border-radius: 6px; color: var(--text2); cursor: pointer; }
.snv-x svg { width: 14px; height: 14px; }
.snv-concept { border: 1px solid var(--border); border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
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
  .snv-wrap { flex-direction: column !important; }
  .snv-wrap > .sos-nb-modal-host { flex: 1 1 auto; }
  .snv { flex: none; width: auto; max-height: 55vh; }
  .snv.folded { max-height: none; }
  .snv.folded .snv-body { display: none; }
  .snv-title { cursor: pointer; }
}
`;

function ensureStyle() {
  if (document.getElementById('sos-nv-style')) return;
  const el = document.createElement('style');
  el.id = 'sos-nv-style';
  el.textContent = CSS;
  document.head.appendChild(el);
}

/**
 * Put a Videos panel beside `nbHost` (the element SOSNotes.show filled).
 * Wraps it; a fixed height on the host moves to the wrapper.
 */
export function attach(nbHost, cls) {
  if (!nbHost || !nbHost.parentNode || !notes()) return null;
  ensureStyle();
  const wrap = document.createElement('div');
  wrap.className = 'snv-wrap';
  if (nbHost.style.height) {
    wrap.style.cssText = `flex:none;height:${nbHost.style.height};max-height:${nbHost.style.maxHeight || 'none'}`;
  }
  nbHost.parentNode.insertBefore(wrap, nbHost);
  wrap.appendChild(nbHost);

  const el = document.createElement('aside');
  el.className = 'snv' + (window.matchMedia && matchMedia('(max-width: 900px)').matches ? ' folded' : '');
  el.setAttribute('aria-label', 'Videos');
  el.innerHTML = `<div class="snv-head"><button type="button" class="snv-title">Videos</button><span data-act></span></div><div class="snv-body"></div>`;
  wrap.appendChild(el);

  const p = { el, wrap, nbHost, cls, pageId: undefined, playing: '', timer: 0 };
  el.querySelector('.snv-title').onclick = () => el.classList.toggle('folded');
  // Which note is open changes on a click or a key in the notes: look again
  // then (a local read, no network). The listeners go with the host.
  const later = () => { clearTimeout(p.timer); p.timer = setTimeout(() => refresh(p), 350); };
  nbHost.addEventListener('pointerup', later);
  nbHost.addEventListener('keyup', later);
  _panels.add(p);
  // The notes open asynchronously: look once they have had a moment.
  [300, 1500].forEach((ms) => setTimeout(() => refresh(p), ms));
  return p;
}

/** Take every Videos column inside `scope` away (the module modal closing). */
export function detach(scope) {
  [..._panels].forEach((p) => {
    if (scope && !scope.contains(p.el)) return;
    clearTimeout(p.timer);
    _panels.delete(p);
    p.el.remove();
  });
}

const alive = (p) => { if (p.el.isConnected) return true; clearTimeout(p.timer); _panels.delete(p); return false; };
function repaintAll(pageId) { [..._panels].forEach((p) => { if (alive(p) && (!pageId || p.pageId === pageId)) paint(p); }); }

async function refresh(p) {
  if (!alive(p)) return;
  let cur = null;
  try { cur = NB() ? await NB().current(nbKey()) : null; } catch (e) { cur = null; }
  const id = (cur && cur.id) || null;
  if (id === p.pageId) return;
  p.pageId = id;
  p.playing = '';
  paint(p);
}

function paint(p) {
  const body = p.el.querySelector('.snv-body');
  const act = p.el.querySelector('[data-act]');
  const host = p.pageId ? notes().pageHost(p.pageId) : null;
  const data = host && host.videos;
  const running = p.pageId && _running.get(p.pageId);
  act.innerHTML = '';
  body.innerHTML = '';

  const count = data && data.concepts ? data.concepts.reduce((n, c) => n + c.videos.length, 0) : 0;
  p.el.querySelector('.snv-title').textContent = count ? `Videos · ${count}` : 'Videos';

  if (!p.pageId || !host) {
    body.innerHTML = '<div class="snv-msg">Open a note to see videos for it.</div>';
    return;
  }
  if (!running) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'snv-btn';
    b.textContent = data ? 'Find again' : 'Find videos';
    b.title = 'Find YouTube videos for the key concepts of this note';
    b.onclick = () => run(p.pageId, p.cls, true);
    act.appendChild(b);
  }
  if (running) {
    body.insertAdjacentHTML('beforeend', `<div class="snv-msg">${esc(running)}</div>`);
  } else if (_errors.has(p.pageId)) {
    body.insertAdjacentHTML('beforeend', `<div class="snv-msg err">${esc(_errors.get(p.pageId))}</div>`);
  }
  if (!data || !Array.isArray(data.concepts)) {
    if (!running && !_errors.has(p.pageId)) body.insertAdjacentHTML('beforeend', '<div class="snv-msg">No videos for this note yet. Find videos picks its key concepts and the best YouTube lessons on each.</div>');
    return;
  }

  if (p.playing) {
    const v = data.concepts.flatMap((c) => c.videos).find((x) => x.id === p.playing);
    if (v) {
      const box = document.createElement('div');
      box.className = 'snv-player';
      const src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.id)}?autoplay=1&rel=0&playsinline=1&modestbranding=1`;
      box.innerHTML = `<iframe src="${src}" title="${esc(v.title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
        <div class="snv-player-bar"><span>${esc(v.title)}</span><button type="button" class="snv-x" aria-label="Close the player" title="Close the player">${CLOSE}</button></div>`;
      box.querySelector('.snv-x').onclick = () => { p.playing = ''; paint(p); };
      body.appendChild(box);
    }
  }

  for (const c of data.concepts) {
    const card = document.createElement('section');
    card.className = 'snv-concept';
    card.innerHTML = `<h4>${esc(c.concept)}</h4>`;
    for (const v of c.videos) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'snv-video' + (v.id === p.playing ? ' on' : '');
      b.title = 'Play here';
      b.innerHTML = `<span class="snv-thumb"><img loading="lazy" alt="" src="https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/mqdefault.jpg"><span class="snv-play">${PLAY}</span><i>${esc(nv.fmtDuration(v.seconds))}</i></span>
        <span class="snv-meta"><b>${esc(v.title)}</b><span>${esc(v.channel || '')}</span></span>`;
      b.onclick = () => { p.playing = v.id; paint(p); p.el.querySelector('.snv-body').scrollTop = 0; };
      card.appendChild(b);
    }
    body.appendChild(card);
  }
}

/**
 * Find (or find again) the videos for page `pageId` and keep them on it.
 * `asked`: she pressed the button (errors show in the panel; a toast either way).
 */
export async function run(pageId, cls, asked) {
  if (!pageId || _running.has(pageId) || !notes() || !NB()) return;
  const say = (t) => { _running.set(pageId, t); repaintAll(pageId); };
  _errors.delete(pageId);
  if (_errors.size > 50) _errors.clear();
  say('Reading the note…');
  try {
    const page = await NB().page(nbKey(), pageId);
    if (!page) throw new Error('This note could not be read.');
    if (page.locked) throw new Error('This note is locked. Open it first.');
    const res = await nv.findVideos({
      text: (page.title ? page.title + '\n\n' : '') + (page.text || ''),
      context: cls && cls.name, key: `${pageId}:${Date.now()}`, onStatus: say,
    });
    await notes().setPageHost(pageId, { videos: res });
    if (!asked) toast('check', 'Videos ready', `${res.concepts.reduce((n, c) => n + c.videos.length, 0)} videos for “${page.title || 'the note'}”.`);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    console.warn('[StudyOS] videos not found:', e);
    _errors.set(pageId, msg);
    if (!asked) toast('alert', 'Videos not found', msg);
  } finally {
    _running.delete(pageId);
    repaintAll(pageId);
  }
}

export default { attach, detach, run };
