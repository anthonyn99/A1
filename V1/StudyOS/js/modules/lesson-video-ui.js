/* ============================================================================
 * StudyOS — the explainer player  (one MP3 + a timeline + the stage)
 * ============================================================================
 * lesson-ui.js owns the page and mounts this. The video is a timeline
 * (lesson-video.js timelineOf): speech segments are spans of the MP3, think
 * segments are silences before a question's answer. One clock drives it:
 * the audio's own time while it speaks, the wall clock (× speed) while it
 * thinks — so the picture can never drift from the voice. Seeking is exact
 * either way.
 *
 * No audio (made on the PC, the phone has not got it yet; or no voice at
 * all): the same timeline runs on the wall clock with captions.
 *
 * Prefs (speed, captions, voice) live in localStorage.studyos_video_v1 when
 * the origin has room (it is often full), else for this visit only.
 * ------------------------------------------------------------------------- */

import { timelineOf, at, sceneStart, fmt } from './lesson-video.js';
import { createStage } from './explainer-stage.js';
import { escapeHtml as esc } from './md.js';
import { ic } from './icons.js';

const RATES = [0.75, 1, 1.25, 1.5, 2];
const PREF_KEY = 'studyos_video_v1';
let _prefs = null;

export function prefs() {
  if (_prefs) return _prefs;
  _prefs = { rate: 1, cc: true, voice: '' };
  try { Object.assign(_prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch (e) {}
  if (!RATES.includes(_prefs.rate)) _prefs.rate = 1;
  return _prefs;
}
export function savePrefs() { try { localStorage.setItem(PREF_KEY, JSON.stringify(_prefs)); } catch (e) {} }

const speedup = () => (typeof window !== 'undefined' && window.__sosVideoSpeedup) || 1;   // tests run the clock fast

/** Lines with no recording: durations from reading speed, words spread evenly. */
function silentVoice(script) {
  return script.scenes.flatMap((s) => s.lines.map((l) => {
    const ws = l.say.split(/\s+/).filter(Boolean);
    const per = 380;
    return { start: 0, dur: Math.max(1400, ws.length * per), words: ws.map((w, k) => ({ t: k * per, d: per - 40, text: w })) };
  }));
}

/**
 * Mount the player into `host`.
 * opts: { script, lesson, lines (the voice's [{start,dur,words}] or null), audio (Blob|null),
 *         title, startScene, figureUrl(page), onScene(i), onEnd(), onExit(),
 *         endActions: [{label, primary, run}], voices: [{id, name, locale}], voice, onVoice(id),
 *         notice: '' }
 * Returns { onKey(e), destroy(), host, state() }.
 */
export function mount(host, opts) {
  const { script } = opts;
  const P = prefs();
  const voiced = !!(opts.audio && opts.lines);
  const tl = timelineOf(script, voiced ? opts.lines : silentVoice(script));
  // clock: the wall clock drives the video (no audio, or the audio failed);
  // lastA / movedAt: the audio's last time and when it last moved (a stall watchdog).
  const st = { t: sceneStart(tl, opts.startScene || 0), playing: false, ended: false, scene: -1, capKey: '', last: 0, raf: 0,
    clock: !voiced, lastA: -1, movedAt: 0 };
  let dead = false;
  const audio = voiced ? new Audio() : null;
  let url = '';
  if (audio) {
    url = URL.createObjectURL(opts.audio);
    audio.src = url;
    audio.preload = 'auto';
    audio.playbackRate = P.rate;
  }

  const ticks = script.scenes.map((_, k) => sceneStart(tl, k) / Math.max(1, tl.total));
  const voices = opts.voices || [];
  host.innerHTML = `
    <div class="vx">
      <div class="vx-frame">
        <div data-vx-stage></div>
        <div class="vx-cap" data-vx-cap aria-live="off"></div>
        <div class="vx-endcard" data-vx-end hidden></div>
      </div>
      ${opts.notice ? `<div class="vx-notice">${esc(opts.notice)}</div>` : ''}
      <div class="vx-track" data-vx-seek role="slider" aria-label="Seek" tabindex="0" aria-valuemin="0" aria-valuemax="${Math.round(tl.total / 1000)}">
        <div class="vx-fill"></div>${ticks.slice(1).map((x) => `<i style="left:${(x * 100).toFixed(2)}%"></i>`).join('')}
      </div>
      <div class="vx-ctl">
        <button class="vx-play" data-vx-play aria-label="Play" title="Play / pause (Space)"></button>
        <button data-vx-back aria-label="Back 10 seconds" title="Back 10 s (←)">−10</button>
        <button data-vx-fwd aria-label="Forward 10 seconds" title="Forward 10 s (→)">+10</button>
        <span class="vx-time" data-vx-time></span>
        <span class="vx-sp"></span>
        ${voices.length ? `<select data-vx-voice aria-label="Voice" title="Voice" style="width:auto;max-width:170px;flex:none">${voices.map((v) => `<option value="${esc(v.id)}"${v.id === opts.voice ? ' selected' : ''}>${esc(v.name)} · ${esc(v.locale.replace('en-', ''))}</option>`).join('')}</select>` : ''}
        <button class="vx-txt" data-vx-rate title="Speed"></button>
        <button class="vx-txt" data-vx-cc title="Captions">CC</button>
        <button class="vx-txt" data-vx-exit title="Back to reading (Esc)">Exit</button>
      </div>
    </div>`;
  const $ = (s) => host.querySelector(s);
  const stage = createStage($('[data-vx-stage]'), { script, lesson: opts.lesson, tl, title: opts.title, figureUrl: opts.figureUrl });

  // ── The clock ──
  function seg() { return at(tl, st.t); }
  function syncAudio(play) {
    if (!audio || st.clock) return;
    st.movedAt = performance.now();
    const p = seg();
    if (!p) return;
    if (p.seg.kind === 'speech') {
      const want = (p.seg.aStart + p.into) / 1000;
      if (Math.abs(audio.currentTime - want) > 0.08) { try { audio.currentTime = want; } catch (e) {} }
      if (play) audio.play().catch(() => blocked());
    } else {
      audio.pause();
      const next = tl.segs[p.i + 1];
      if (next && next.kind === 'speech') { try { audio.currentTime = next.aStart / 1000; } catch (e) {} }
    }
  }
  /** The audio failed or stalled: the same timeline carries on, on the wall clock, with captions. */
  function fallback(why) {
    if (st.clock) return;
    st.clock = true;
    try { audio.pause(); } catch (e) {}
    P.cc = true;
    let n = $('.vx-notice');
    if (!n) { n = document.createElement('div'); n.className = 'vx-notice'; $('.vx-frame').after(n); }
    n.textContent = why;
    paint();
  }
  /** The browser refused to start the audio without a click: show it paused. */
  function blocked() { if (st.playing) { st.playing = false; paint(); } }

  function tick(now) {
    if (dead) return;
    const dt = Math.min(250, now - (st.last || now));
    st.last = now;
    if (st.playing) {
      const p = seg();
      if (!st.clock && p && p.seg.kind === 'speech') {
        // The audio's own clock — unless it never starts or stops moving (4 s).
        const a = audio.currentTime;
        if (!audio.paused && a !== st.lastA) { st.lastA = a; st.movedAt = now; }
        else if (now - st.movedAt > 4000) fallback('The audio didn’t play, so the video carries on with captions.');
        if (!audio.paused && !st.clock) st.t = p.seg.at + Math.max(0, a * 1000 - p.seg.aStart);
      } else if (st.clock || (p && p.seg.kind === 'think')) {
        st.t += dt * P.rate * speedup();
      }
      const np = seg();
      if (!st.clock && p && np && np.seg !== p.seg) {
        if (np.seg.kind === 'think') audio.pause();
        else if (p.seg.kind === 'think') syncAudio(true);
      }
      if (st.t >= tl.total - 5) return end();
    }
    draw();
    st.raf = requestAnimationFrame(tick);
  }

  function draw() {
    const p = seg();
    if (!p || st.ended) return;
    const sc = p.seg.scene;
    if (sc !== st.scene) {
      st.scene = sc;
      try { opts.onScene && opts.onScene(sc); } catch (e) {}
    }
    const think = p.seg.kind === 'think' ? { left: p.seg.dur - p.into, dur: p.seg.dur } : null;
    try { stage.show(sc, p.seg.line, st.t, think); } catch (e) { console.warn('[explainer] scene failed:', e && e.message); }
    // Captions: the line, the spoken word marked.
    const line = script.scenes[sc].lines[p.seg.line];
    let wi = -1;
    if (p.seg.kind === 'speech') (p.seg.words || []).forEach((w, k) => { if (w.t <= p.into) wi = k; });
    const key = `${sc}:${p.seg.line}:${wi}:${think ? 1 : 0}`;
    if (key !== st.capKey) {
      st.capKey = key;
      const cap = $('[data-vx-cap]');
      if (think) cap.innerHTML = '<span class="vx-muted">Think about it…</span>';
      else cap.innerHTML = markWord(line.say, p.seg.words || [], wi);
    }
    $('[data-vx-cap]').hidden = !P.cc;
    $('.vx-fill').style.width = `${(st.t / Math.max(1, tl.total)) * 100}%`;
    $('[data-vx-time]').textContent = `${fmt(st.t)} / ${fmt(tl.total)}`;
  }

  /** The caption with word `wi` (by the voice's word list) in bold. */
  function markWord(text, ws, wi) {
    if (wi < 0 || !ws[wi]) return esc(text);
    const target = ws[wi].text;
    // The voice's words follow the text in order: find the wi-th one.
    let from = 0;
    for (let k = 0; k <= wi; k++) {
      const j = text.indexOf(ws[k].text, from);
      if (j < 0) return esc(text);
      if (k === wi) return `${esc(text.slice(0, j))}<b>${esc(target)}</b>${esc(text.slice(j + target.length))}`;
      from = j + ws[k].text.length;
    }
    return esc(text);
  }

  function paint() {
    const play = $('[data-vx-play]');
    play.innerHTML = st.playing ? ic('pause') : ic('play');
    play.setAttribute('aria-label', st.playing ? 'Pause' : st.ended ? 'Replay' : 'Play');
    $('[data-vx-rate]').textContent = `${P.rate}×`;
    const cc = $('[data-vx-cc]');
    cc.classList.toggle('on', !!P.cc);
    cc.setAttribute('aria-pressed', String(!!P.cc));
    $('[data-vx-cap]').hidden = !P.cc || st.ended;
  }

  function play() {
    if (st.ended) { st.ended = false; $('[data-vx-end]').hidden = true; st.t = 0; st.scene = -1; }
    st.playing = true;
    st.last = 0;
    syncAudio(true);
    paint();
  }
  function pause() { st.playing = false; if (audio) audio.pause(); paint(); }
  function toggle() { if (st.playing) pause(); else play(); }
  function seek(t) {
    if (st.ended) { st.ended = false; $('[data-vx-end]').hidden = true; }
    st.t = Math.max(0, Math.min(tl.total - 10, t));
    syncAudio(st.playing);
    draw();
    paint();
  }
  function end() {
    st.playing = false;
    st.ended = true;
    st.t = tl.total;
    if (audio) audio.pause();
    const acts = opts.endActions || [];
    const box = $('[data-vx-end]');
    box.innerHTML = `<h2>That’s the lesson</h2><div class="vx-endrow">${acts.map((a, k) =>
      `<button class="sl-inline-btn${a.primary ? ' primary' : ''}" data-vx-act="${k}">${esc(a.label)}</button>`).join('')}
      <button class="sl-inline-btn" data-vx-replay>Watch again</button></div>`;
    box.hidden = false;
    box.querySelectorAll('[data-vx-act]').forEach((b) => b.addEventListener('click', () => acts[+b.dataset.vxAct].run()));
    box.querySelector('[data-vx-replay]').addEventListener('click', play);
    $('.vx-fill').style.width = '100%';
    $('[data-vx-time]').textContent = `${fmt(tl.total)} / ${fmt(tl.total)}`;
    paint();
    try { opts.onEnd && opts.onEnd(); } catch (e) {}
    st.raf = requestAnimationFrame(tick);
  }

  // ── Controls ──
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };
  on('[data-vx-play]', 'click', toggle);
  on('[data-vx-back]', 'click', () => seek(st.t - 10000));
  on('[data-vx-fwd]', 'click', () => seek(st.t + 10000));
  on('[data-vx-rate]', 'click', () => {
    P.rate = RATES[(RATES.indexOf(P.rate) + 1) % RATES.length];
    savePrefs();
    if (audio) audio.playbackRate = P.rate;
    paint();
  });
  on('[data-vx-cc]', 'click', () => { P.cc = !P.cc; savePrefs(); paint(); });
  on('[data-vx-exit]', 'click', () => { destroy(); opts.onExit && opts.onExit(); });
  on('[data-vx-voice]', 'change', (e) => { P.voice = e.target.value; savePrefs(); pause(); opts.onVoice && opts.onVoice(e.target.value); });
  const track = $('[data-vx-seek]');
  const seekAt = (e) => { const r = track.getBoundingClientRect(); seek(((e.clientX - r.left) / Math.max(1, r.width)) * tl.total); };
  track.addEventListener('pointerdown', (e) => {
    seekAt(e);
    track.setPointerCapture && track.setPointerCapture(e.pointerId);
    const move = (ev) => seekAt(ev);
    const up = () => { track.removeEventListener('pointermove', move); track.removeEventListener('pointerup', up); };
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', up);
  });
  if (audio) {
    audio.addEventListener('ended', () => { if (st.playing && !st.clock && tl.segs[tl.segs.length - 1].kind === 'speech') end(); });
    audio.addEventListener('error', () => fallback('The audio could not be played here, so the video plays with captions.'));
  }

  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.target && /select/i.test(e.target.tagName || '')) return false;
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') { e.preventDefault(); toggle(); return true; }
    if (e.key === 'ArrowRight' || e.key === 'l') { e.preventDefault(); seek(st.t + (e.key === 'l' ? 10000 : 5000)); return true; }
    if (e.key === 'ArrowLeft' || e.key === 'j') { e.preventDefault(); seek(st.t - (e.key === 'j' ? 10000 : 5000)); return true; }
    if (e.key === 'Escape') { e.preventDefault(); destroy(); opts.onExit && opts.onExit(); return true; }
    return false;
  }
  function destroy() {
    if (dead) return;
    dead = true;
    cancelAnimationFrame(st.raf);
    if (audio) { audio.pause(); audio.removeAttribute('src'); try { audio.load(); } catch (e) {} }
    if (url) URL.revokeObjectURL(url);
  }

  draw();
  paint();
  play();
  st.raf = requestAnimationFrame(tick);
  return {
    onKey, destroy, host, seek,
    state: () => ({ t: st.t, total: tl.total, scene: st.scene, playing: st.playing, ended: st.ended, voiced, clock: st.clock }),
  };
}

export default { mount, prefs };
