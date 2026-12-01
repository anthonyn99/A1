/* ============================================================================
 * StudyOS — Watch mode player  (lesson-video.js scenes → stage + voice)
 * ============================================================================
 * lesson-ui.js owns the page (title, back, full screen, saving) and mounts
 * this into it. The player plays the scenes beat by beat: it draws the stage
 * (lesson-ui's own step rendering, given the beats' `show` so far), speaks
 * each sentence with the browser's voice, shows it as a caption, then waits
 * the beat's pause.
 *
 * Voice: the Web Speech API, one utterance per sentence (Chrome cuts long
 * ones off). Pause is cancel + resume from the start of that sentence —
 * speechSynthesis.pause() is unreliable in Chrome. No voice at all → captions
 * only, timed at reading speed.
 *
 * Prefs (speed, captions) live in localStorage.studyos_video_v1 when the
 * origin has room (it is often full), else for this visit only.
 * ------------------------------------------------------------------------- */

import { sentences, estimateSeconds } from './lesson-video.js';
import { escapeHtml as esc } from './md.js';
import { ic } from './icons.js';

const RATES = [0.75, 1, 1.25, 1.5, 2];
const PREF_KEY = 'studyos_video_v1';
let _prefs = null;

function prefs() {
  if (_prefs) return _prefs;
  _prefs = { rate: 1, cc: true };
  try { Object.assign(_prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch (e) {}
  if (!RATES.includes(_prefs.rate)) _prefs.rate = 1;
  return _prefs;
}
function savePrefs() { try { localStorage.setItem(PREF_KEY, JSON.stringify(_prefs)); } catch (e) {} }

// ── Voice ─────────────────────────────────────────────────────────────────
const synth = () => (typeof window !== 'undefined' && window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function' ? window.speechSynthesis : null);

/** The most natural English voice the browser has. */
export function pickVoice(voices, lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US') {
  const en = (voices || []).filter((v) => /^en\b|^en[-_]/i.test(v.lang || ''));
  const pool = en.length ? en : (voices || []);
  let best = null, top = -1;
  for (const v of pool) {
    const n = v.name || '';
    const score = (/natural|neural/i.test(n) ? 4 : 0) + (/online/i.test(n) ? 2 : 0) + (/google/i.test(n) ? 2 : 0) +
      ((v.lang || '').toLowerCase() === lang.toLowerCase() ? 1 : 0) + (v.default ? 0.5 : 0);
    if (score > top) { top = score; best = v; }
  }
  return best;
}

let _voices = null;
/** The voices, once the browser has loaded them (they arrive async). */
function voicesReady() {
  const s = synth();
  if (!s) return Promise.resolve([]);
  const now = s.getVoices() || [];
  if (now.length) return Promise.resolve(now);
  if (_voices) return _voices;
  _voices = new Promise((res) => {
    const done = () => { clearTimeout(t); s.removeEventListener && s.removeEventListener('voiceschanged', done); res(s.getVoices() || []); };
    const t = setTimeout(done, 1500);
    s.addEventListener && s.addEventListener('voiceschanged', done);
  });
  _voices.then((v) => { if (!v.length) _voices = null; });
  return _voices;
}

const timeScale = () => (typeof window !== 'undefined' && window.__sosVideoTimeScale) || 1;   // tests run fast

/**
 * Mount the player into `host`.
 * opts: { scenes, startAt, labelOf(scene) -> string,
 *         stage(scene, show) -> { html, cls }, after(stageEl, scene),
 *         onScene(scene, i), onEnd(), onExit(),
 *         endActions: [{ label, primary, run }] }
 * Returns { onKey(e) -> handled, destroy(), host, state() }.
 */
export function mount(host, opts) {
  const scenes = opts.scenes || [];
  const P = prefs();
  const st = { i: Math.max(0, Math.min(scenes.length - 1, opts.startAt || 0)), b: 0, s: 0, playing: false, ended: false,
    token: 0, voice: null, silent: false, drawn: '', caption: '', sceneAt: Date.now() };
  let utter = null;          // kept referenced: Chrome drops onend of a collected utterance
  let dead = false;

  host.innerHTML = `
    <div class="vid">
      <div class="sl-count vid-count"><span data-vid-pos></span><span class="v2-type" data-vid-kind></span></div>
      <div class="sl-card vid-stage" data-vid-stage inert></div>
      <div class="vid-cap" data-vid-cap aria-live="polite"></div>
      <div class="vid-seek" data-vid-seek>${scenes.map((s, k) => `<button data-vid-go="${k}" aria-label="Go to part ${k + 1}"><i></i></button>`).join('')}</div>
      <div class="vid-ctl">
        <button data-vid-prev aria-label="Previous part" title="Previous (←)">${ic('chevL')}</button>
        <button class="vid-play" data-vid-play aria-label="Play" title="Play / pause (Space)"></button>
        <button data-vid-next aria-label="Next part" title="Next (→)">${ic('chevR')}</button>
        <span class="vid-sp"></span>
        <button class="vid-txt" data-vid-rate title="Speed"></button>
        <button class="vid-txt" data-vid-cc title="Captions"></button>
        <button class="vid-txt" data-vid-exit title="Back to reading (Esc)">Exit</button>
      </div>
    </div>`;
  const $ = (sel) => host.querySelector(sel);
  const stageEl = $('[data-vid-stage]');

  // ── Drawing ──
  function showSoFar() {
    const sc = scenes[st.i];
    return Object.assign({}, ...sc.beats.slice(0, Math.min(st.b, sc.beats.length - 1) + 1).map((x) => x.show || {}));
  }
  function draw(force) {
    if (st.ended) return;
    const sc = scenes[st.i];
    const show = showSoFar();
    const key = st.i + '|' + JSON.stringify(show);
    if (!force && key === st.drawn) return;
    const newScene = !st.drawn.startsWith(st.i + '|');
    st.drawn = key;
    let out;
    try { out = opts.stage(sc, show) || {}; } catch (e) { out = { html: '<div class="sl-muted">This part couldn’t be displayed.</div>' }; }
    stageEl.className = `sl-card vid-stage ${out.cls || ''}${newScene ? ' sl-enter' : ''}`;
    stageEl.innerHTML = out.html || '';
    try { opts.after && opts.after(stageEl, sc); } catch (e) {}
    const sel = stageEl.querySelector('.v2-line.sel, .vid-flash');
    if (sel && sel.scrollIntoView && !newScene) sel.scrollIntoView({ block: 'nearest' });
    paint();
  }
  function paint() {
    const sc = scenes[st.i];
    $('[data-vid-pos]').textContent = st.ended ? 'The end' : `Part ${st.i + 1} of ${scenes.length}`;
    $('[data-vid-kind]').textContent = st.ended ? '' : (opts.labelOf ? opts.labelOf(sc) : '');
    const play = $('[data-vid-play]');
    play.innerHTML = st.playing ? ic('pause') : ic('play');
    play.setAttribute('aria-label', st.playing ? 'Pause' : st.ended ? 'Replay' : 'Play');
    $('[data-vid-rate]').textContent = `${P.rate}×`;
    const cc = $('[data-vid-cc]');
    cc.textContent = 'CC';
    cc.setAttribute('aria-pressed', String(!!P.cc));
    cc.classList.toggle('on', !!P.cc);
    const cap = $('[data-vid-cap]');
    cap.hidden = !P.cc || st.ended;
    cap.textContent = st.caption;
    host.querySelectorAll('[data-vid-go]').forEach((b, k) => {
      const frac = k < st.i || st.ended ? 1 : k > st.i ? 0 : Math.min(1, st.b / Math.max(1, sc.beats.length));
      b.classList.toggle('cur', k === st.i && !st.ended);
      b.firstChild.style.width = `${Math.round(frac * 100)}%`;
    });
    $('[data-vid-prev]').disabled = st.i === 0 && !st.ended;
    $('[data-vid-next]').disabled = st.ended;
  }
  function setCaption(text) { st.caption = text || ''; const cap = $('[data-vid-cap]'); if (cap) cap.textContent = st.caption; }

  // ── Timing ──
  const wait = (ms) => new Promise((res) => setTimeout(res, ms * timeScale()));

  function speak(text) {
    return new Promise((res) => {
      let t = null;
      const done = () => { clearTimeout(t); res(); };
      const ms = estimateSeconds(text, P.rate) * 1000;
      const s = synth();
      if (!s || st.silent) { t = setTimeout(done, ms * timeScale()); return; }
      const u = new window.SpeechSynthesisUtterance(text);
      u.rate = P.rate;
      if (st.voice) { u.voice = st.voice; u.lang = st.voice.lang; }
      u.onend = done; u.onerror = done;
      utter = u;
      t = setTimeout(done, (ms * 2 + 4000) * timeScale());     // onend can go missing (Chrome)
      s.speak(u);
    });
  }
  function hush() { const s = synth(); if (s) { try { s.cancel(); } catch (e) {} } }

  let _voiced = false;
  async function ensureVoice() {
    if (_voiced) return;
    _voiced = true;
    const voices = await voicesReady();
    st.voice = pickVoice(voices);
    st.silent = !synth() || !voices.length;
    if (st.silent && window.showNotif) window.showNotif('info', 'Captions only', 'This browser has no voice to read the lesson, so it plays with captions.');
  }

  async function run() {
    const tok = ++st.token;
    st.playing = true; st.ended = false;
    paint();
    await ensureVoice();
    if (tok !== st.token || dead) return;
    while (tok === st.token && !dead) {
      const sc = scenes[st.i];
      const bt = sc && sc.beats[st.b];
      if (!bt) {
        if (st.i + 1 >= scenes.length) return end();
        enter(st.i + 1);
        continue;
      }
      draw();
      const said = sentences(bt.say);
      if (!said.length) setCaption('');
      while (st.s < said.length) {
        setCaption(said[st.s]);
        await speak(said[st.s]);
        if (tok !== st.token || dead) return;
        st.s++;
      }
      if (bt.pauseMs) { await wait(bt.pauseMs / P.rate); if (tok !== st.token || dead) return; }
      st.b++; st.s = 0;
      paint();
    }
  }

  function enter(i) {
    st.i = Math.max(0, Math.min(scenes.length - 1, i));
    st.b = 0; st.s = 0; st.sceneAt = Date.now();
    try { opts.onScene && opts.onScene(scenes[st.i], st.i); } catch (e) {}
  }
  function stop() { st.token++; hush(); st.playing = false; }
  function pause() { stop(); paint(); }
  function play() {
    if (st.ended) { st.ended = false; st.drawn = ''; stageEl.setAttribute('inert', ''); enter(0); }
    hush();
    const tok = st.token;
    setTimeout(() => { if (!dead && tok === st.token) run(); }, 60);     // Chrome drops a speak() right after cancel()
    st.playing = true; paint();
  }
  function jump(i) {
    const was = st.playing || st.ended;
    stop();
    st.ended = false;
    enter(i);
    const first = sentences((scenes[st.i].beats[0] || {}).say)[0] || '';
    setCaption(first);
    draw();
    if (was) play(); else paint();
  }
  function end() {
    stop();
    st.ended = true;
    st.caption = '';
    stageEl.className = 'sl-card vid-stage vid-end sl-enter';
    stageEl.removeAttribute('inert');
    const acts = opts.endActions || [];
    stageEl.innerHTML = `<h2>That’s the lesson</h2>
      <div class="sl-row">${acts.map((a, k) => `<button class="sl-inline-btn${a.primary ? ' primary' : ''}" data-vid-end="${k}">${esc(a.label)}</button>`).join('')}
        <button class="sl-inline-btn" data-vid-replay>Watch again</button></div>`;
    stageEl.querySelectorAll('[data-vid-end]').forEach((b) => b.addEventListener('click', () => acts[+b.dataset.vidEnd].run()));
    stageEl.querySelector('[data-vid-replay]').addEventListener('click', play);
    paint();
    try { opts.onEnd && opts.onEnd(); } catch (e) {}
  }
  function prev() {
    // Into a part: back to its start; at its start: the part before.
    if (st.ended) return jump(scenes.length - 1);
    jump(Date.now() - st.sceneAt > 2500 || st.b > 0 ? st.i : st.i - 1);
  }
  function next() { if (st.i + 1 >= scenes.length) { stop(); end(); } else jump(st.i + 1); }
  function toggle() { if (st.playing) pause(); else play(); }

  // ── Controls ──
  const on = (sel, fn) => host.querySelectorAll(sel).forEach((el) => el.addEventListener('click', fn));
  on('[data-vid-play]', toggle);
  on('[data-vid-prev]', prev);
  on('[data-vid-next]', next);
  on('[data-vid-go]', (e) => jump(Number(e.currentTarget.dataset.vidGo)));
  on('[data-vid-rate]', () => {
    P.rate = RATES[(RATES.indexOf(P.rate) + 1) % RATES.length];
    savePrefs();
    // The sentence being read restarts at the new speed.
    if (st.playing) { stop(); play(); } else paint();
  });
  on('[data-vid-cc]', () => { P.cc = !P.cc; savePrefs(); paint(); });
  on('[data-vid-exit]', () => { destroy(); opts.onExit && opts.onExit(); });

  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') { e.preventDefault(); toggle(); return true; }
    if (e.key === 'ArrowRight') { e.preventDefault(); next(); return true; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); return true; }
    if (e.key === 'Escape') { e.preventDefault(); destroy(); opts.onExit && opts.onExit(); return true; }
    return false;
  }
  function destroy() { if (dead) return; stop(); dead = true; utter = null; }

  // Start: the first part on screen, then play. Priming the voice inside
  // the click that opened the player unlocks speech on mobile browsers.
  if (!scenes.length) { stageEl.innerHTML = '<div class="sl-muted">This lesson has nothing to play.</div>'; return { onKey: () => false, destroy, host, state: () => st }; }
  try { const s = synth(); if (s) { const u = new window.SpeechSynthesisUtterance(''); u.volume = 0; s.speak(u); } } catch (e) {}
  enter(st.i);
  draw(true);
  play();
  return { onKey, destroy, host, state: () => ({ i: st.i, b: st.b, playing: st.playing, ended: st.ended, caption: st.caption, scenes: scenes.length }) };
}

export default { mount, pickVoice };
