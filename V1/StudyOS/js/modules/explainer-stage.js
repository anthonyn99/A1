/* ============================================================================
 * StudyOS — the explainer's picture  (one 16:9 scene at a time)
 * ============================================================================
 * The player (lesson-video-ui.js) tells the stage where the video is:
 * show(scene, line, t) — and the stage draws that scene's visual from the
 * LESSON's own data (its diagrams, code, figures, checks), moving with the
 * narration: terms and points appear as they are said, walkthrough frames
 * and highlights follow the line's cues, code lines light up, a question
 * counts down and then shows its answer.
 *
 * Everything is escaped or drawn by diagram.js / codeHtml; the script only
 * picks what to show (lesson-video.js validated it against the lesson).
 * ------------------------------------------------------------------------- */

import { renderDiagram } from './diagram.js';
import { codeHtml, linkedDiagram } from './lesson-v2-ui.js';
import { escapeHtml as esc, inline } from './md.js';
import { revealTimes } from './lesson-video.js';

const short = (t) => inline(esc(String(t == null ? '' : t)));
const diagramOf = (s) => (s && (s.diagram || (s.check && s.check.diagram))) || null;

function stepsOf(lesson) {
  return lesson && lesson.version === 2 ? (lesson.steps || []) : (lesson && lesson.blocks) || [];
}

/** The step's check as {prompt, options, answer, explanation, format}, v1 or v2. */
function questionOf(st) {
  if (!st) return null;
  if (st.check) {
    const c = st.check;
    const ans = Array.isArray(c.answer) ? (c.format === 'order' ? c.answer.join(' → ') : c.answer[0]) : c.answer;
    return { prompt: c.prompt, options: c.format === 'mcq' || c.format === 'order' ? (c.options || []) : [], answer: ans,
      right: c.format === 'mcq' ? c.answer : null, order: c.format === 'order' ? c.answer : null, explanation: c.explanation || '' };
  }
  const q = (st.questions || [])[0];
  return q ? { prompt: q.q, options: q.choices || [], answer: q.answer, right: q.answer, order: null, explanation: q.explanation || '' } : null;
}

/**
 * Mount a stage into `el`. ctx: { script, lesson, tl, title, figureUrl(page) -> Promise<url> }.
 * Returns { show(scene, line, t, { thinkLeft, thinkDur }), destroy() }.
 */
export function createStage(el, ctx) {
  const { script, lesson, tl } = ctx;
  const steps = stepsOf(lesson);
  el.classList.add('vx-stage');
  el.innerHTML = '<div class="vx-scene"></div>';
  const host = el.firstChild;
  let cur = -1;          // scene on screen
  let last = '';         // the cue state drawn, so a frame only redraws on change
  let times = [];        // reveal times of the scene's terms / items
  const shown = new Set();

  function kickerOf(sc) {
    const st = sc.step >= 0 ? steps[sc.step] : null;
    const h = st ? (st.heading || st.title || '') : '';
    return h ? `<div class="vx-kicker">${short(h)}</div>` : '';
  }

  /** The cue state at line `li`: the last frame / code line cued so far, this line's highlight. */
  function cueAt(sc, li) {
    let frame = -1, line = 0;
    for (let k = 0; k <= li && k < sc.lines.length; k++) {
      if (sc.lines[k].frame != null) frame = sc.lines[k].frame;
      if (sc.lines[k].line) line = sc.lines[k].line;
    }
    const revealAt = sc.lines.findIndex((l) => l.reveal);
    return { frame, line, highlight: (sc.lines[li] && sc.lines[li].highlight) || [], revealed: revealAt >= 0 && li >= revealAt };
  }

  function build(si) {
    const sc = script.scenes[si];
    const st = sc.step >= 0 ? steps[sc.step] : null;
    let html = '';
    switch (sc.kind) {
      case 'title':
        html = `<div class="vx-title"><h1>${short(sc.terms[0] || script.title || ctx.title || '')}</h1>${
          sc.terms[1] ? `<p>${short(sc.terms[1])}</p>` : ''}</div>`;
        break;
      case 'keyterms':
        html = `${kickerOf(sc)}<div class="vx-terms">${sc.terms.map((x, k) => `<span class="vx-term" data-k="${k}">${short(x)}</span>`).join('')}</div>`;
        break;
      case 'bullets':
        html = `${kickerOf(sc)}<ul class="vx-bullets">${sc.items.map((x, k) => `<li data-k="${k}">${short(x)}</li>`).join('')}</ul>`;
        break;
      case 'diagram':
        html = `${kickerOf(sc)}<div class="vx-dia"></div><div class="vx-note"></div>`;
        break;
      case 'code':
        html = `${kickerOf(sc)}<div class="vx-code"><div class="vx-code-src"></div><div class="vx-code-dia"></div></div><div class="vx-note"></div>`;
        break;
      case 'compare': {
        const p = (st && st.compare) || { left: {}, right: {} };
        const panel = (x, k) => `<div class="vx-panel" data-k="${k}"><div class="vx-plabel">${short(x.label)}</div>${
          x.diagram ? renderDiagram(x.diagram) : ''}${x.code ? codeHtml(x.code, { interactive: false }) : ''}${x.body ? `<div class="vx-pbody">${short(x.body)}</div>` : ''}</div>`;
        html = `${kickerOf(sc)}<div class="vx-compare">${panel(p.left || {}, 0)}${panel(p.right || {}, 1)}</div>`;
        break;
      }
      case 'figure':
        html = `${kickerOf(sc)}<div class="vx-fig"><div class="vx-muted">Loading the page…</div></div>`;
        break;
      case 'question': {
        const q = questionOf(st) || { prompt: '', options: [] };
        html = `<div class="vx-kicker">Quick check</div><div class="vx-q">${short(q.prompt)}</div>
          ${q.options.length ? `<div class="vx-opts">${q.options.map((o, k) => `<div class="vx-opt" data-k="${k}"><span>${String.fromCharCode(65 + k)}</span>${short(o)}</div>`).join('')}</div>` : ''}
          <div class="vx-think" hidden><svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.5"/></svg><b></b></div>
          <div class="vx-answer" hidden><div class="vx-ans">${short(q.answer)}</div>${q.explanation ? `<div class="vx-expl">${short(q.explanation)}</div>` : ''}</div>`;
        break;
      }
    }
    host.className = `vx-scene vk-${sc.kind} vx-enter`;
    host.innerHTML = html;
    void host.offsetWidth;                         // restart the entrance
    times = sc.kind === 'keyterms' ? revealTimes(tl, si, sc.terms)
      : sc.kind === 'bullets' ? revealTimes(tl, si, sc.items)
      : sc.kind === 'compare' ? (() => { const p = (st && st.compare) || {}; return revealTimes(tl, si, [(p.left || {}).label || '', (p.right || {}).label || '']); })()
      : [];
    shown.clear();
    last = '';
    if (sc.kind === 'figure' && st && st.page && ctx.figureUrl) {
      const box = host.querySelector('.vx-fig');
      Promise.resolve(ctx.figureUrl(st.page)).then((url) => {
        if (!url || cur !== si || !box.isConnected) throw new Error('none');
        const img = document.createElement('img');
        img.alt = `Page ${st.page}`;
        img.src = url;
        box.replaceChildren(img);
      }).catch(() => { if (box.isConnected && cur === si) box.innerHTML = `<div class="vx-muted">Page ${Number(st.page) || ''} of the document isn’t on this device.</div>`; });
    }
  }

  function paint(si, li, t, think) {
    const sc = script.scenes[si];
    const st = sc.step >= 0 ? steps[sc.step] : null;
    // Terms, points, panels: appear when they are said.
    if (times.length) {
      host.querySelectorAll('[data-k]').forEach((n) => {
        const k = Number(n.dataset.k);
        const on = t >= (times[k] || 0) - 80;
        n.classList.toggle('on', on);
      });
    }
    const cue = cueAt(sc, li);
    const key = JSON.stringify(cue);
    if (sc.kind === 'diagram' && key !== last) {
      const d = st ? diagramOf(st) : lesson.runningExample;
      const box = host.querySelector('.vx-dia');
      const first = !last;
      box.innerHTML = renderDiagram(d, { frame: cue.frame, extraHighlight: cue.highlight, className: 'v2-big' });
      if (first) box.querySelectorAll('.dg-node, .dg-edge, .dg-box, .dg-field, td').forEach((n, k) => { n.classList.add('vx-in'); n.style.animationDelay = `${Math.min(k, 30) * 60}ms`; });
      const note = d && cue.frame >= 0 && d.frames && d.frames[cue.frame] ? d.frames[cue.frame].note : '';
      host.querySelector('.vx-note').innerHTML = note ? short(note) : '';
    }
    if (sc.kind === 'code' && key !== last) {
      const src = host.querySelector('.vx-code-src');
      src.innerHTML = codeHtml(st.code, { selected: cue.line, interactive: false });
      const lit = src.querySelector('.v2-line.sel');
      if (lit && lit.scrollIntoView) lit.scrollIntoView({ block: 'nearest' });
      const a = (st.code.annotations || []).find((x) => x.line === cue.line);
      const d = linkedDiagram(lesson, st);
      host.querySelector('.vx-code-dia').innerHTML = d ? renderDiagram(d, { extraHighlight: [...cue.highlight, ...((a && a.highlight) || [])], className: 'v2-linked' }) : '';
      host.querySelector('.vx-code').classList.toggle('solo', !d);
      host.querySelector('.vx-note').innerHTML = a ? `<b>Line ${a.line}</b> ${short(a.note)}` : '';
    }
    if (sc.kind === 'question') {
      const ring = host.querySelector('.vx-think');
      ring.hidden = !think;
      if (think) {
        ring.style.setProperty('--p', String(Math.max(0, Math.min(1, think.left / think.dur))));
        ring.querySelector('b').textContent = String(Math.ceil(think.left / 1000));
      }
      // The think gap sits on the answer's line: the answer waits for it to end.
      const shown = cue.revealed && !think;
      host.querySelector('.vx-answer').hidden = !shown;
      const q = questionOf(st);
      if (q) host.querySelectorAll('.vx-opt').forEach((n) => {
        const o = q.options[Number(n.dataset.k)];
        n.classList.toggle('right', shown && (q.right != null ? o === q.right : false));
        n.classList.toggle('dim', shown && q.right != null && o !== q.right);
      });
    }
    last = key;
  }

  return {
    show(si, li, t, think) {
      if (si !== cur) { cur = si; build(si); }
      paint(si, li, t, think);
    },
    destroy() { el.innerHTML = ''; el.classList.remove('vx-stage'); },
  };
}

export default { createStage };
