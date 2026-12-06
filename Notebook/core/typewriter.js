/* Notebook — Typewriter mode (Tony's side of the Page editor).

   A second way to write in a Page, switched from the View menu or the ribbon's
   typewriter button. The page becomes a sheet of warm paper with a dark
   rule across it (the paper bail). The line being typed always sits on that
   rule, and the paper feeds up as lines are added. A small T type bar stands at
   the caret, a white carriage pill rides along the rule under it, and a warm
   cone of lamp light rises from the pill and follows it. Each typed character
   strikes in dark, fresh ink and settles to the page's grey. There are no
   sounds.

   Only Tony's side (an app registered with side: 'tony': MyJournal and every
   Tony instance), and only the Page editor (not Journal Entries).

   Typing cost (docs/Notebook/README.md "Typing cost on long pages"): the
   editor's markup is never touched. The light, rule, pill, T and the fresh ink
   are drawn on two canvases, so a keystroke writes no class, style or node
   that would wake a page-wide observer. Styles are written only when the mode
   switches or the box resizes. The animation loop runs only while something
   moves, then stops.

   docx.js calls Notebook.typewriter.attach(ctx) for each editor it builds and
   onLoad(ctx) when a page loads; this file attaches to editors built before it
   loaded through window._docxCtxs. */
(function () {
'use strict';
if (!window.Notebook) return;
if (window.Notebook.typewriter) return;

var FONT_URL = 'https://fonts.googleapis.com/css2?family=Courier+Prime:ital,wght@0,400;0,700;1,400;1,700&display=swap';
var FONT = "'Courier Prime', 'Courier New', Courier, monospace";
var INK = '#51483f';        // settled ink
var FRESH = '#241d18';      // a character the moment it strikes
var INK_LIFE = 850;         // ms for fresh ink to settle
var STRIKE = 80;            // ms for the strike itself
var RULE_GAP = 20;          // keep the active text fully above the paper bail

var APPS = window.Notebook.docxApps;
var STATES = [];

function lsGet(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function key(app) { return 'docx_tw_' + app; }
function isOn(app) { return lsGet(key(app)) === true; }
function eligible(ctx) {
  var cfg = APPS[ctx.app];
  return !!(cfg && cfg.side === 'tony' && ctx.edEl && ctx.edEl.id === ctx.app + '-page-editor');
}
function stateOf(app) { for (var i = 0; i < STATES.length; i++) if (STATES[i].ctx.app === app) return STATES[i]; return null; }
function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

var fontLinked = false;
function linkFont() {
  if (fontLinked) return; fontLinked = true;
  if (document.querySelector('link[href*="family=Courier+Prime"]')) return;
  var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = FONT_URL;
  document.head.appendChild(l);
}

/* ── Styles: one block per app, scoped by ids so it outranks the editor's own
   (its reflow and phone rules use ids too). ── */
function injectCss(ctx) {
  var cfg = APPS[ctx.app];
  var id = 'nbtw-css-' + ctx.app;
  if (document.getElementById(id)) return;
  var A = '#' + cfg.root + ' #' + ctx.area + '.nbtw-on';
  var W = A + ' #' + ctx.wrapEl.id;
  var E = W + ' #' + ctx.edEl.id;
  var css = [
    A + ' { position: relative; isolation: isolate; overflow: hidden;',
    '  background: #c8c0b5 !important; }',
    // Faint paper tooth.
    A + '::before { content: ""; position: absolute; inset: 0; z-index: 0; pointer-events: none; opacity: .05;',
    "  background-image: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E\"); }",
    A + ' > .docx-toolbar, ' + A + ' .docx-ruler, ' + A + ' .docx-vruler, ' + A + ' .docx-scrollbar, ' + A + ' .docx-scrollbar-holder, ' + A + ' .tj-drop-zone:not(.active) { display: none !important; }',
    W + ' { position: relative; z-index: 1; background: transparent !important; padding: 0 !important;',
    '  overflow-x: hidden !important; overflow-y: auto !important; scrollbar-width: none;',
    '  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(var(--nbtw-rule, 70%) - 2px), rgba(0,0,0,.38) calc(var(--nbtw-rule, 70%) + 42px), rgba(0,0,0,.38) 100%);',
    '  mask-image: linear-gradient(to bottom, #000 0, #000 calc(var(--nbtw-rule, 70%) - 2px), rgba(0,0,0,.38) calc(var(--nbtw-rule, 70%) + 42px), rgba(0,0,0,.38) 100%); }',
    W + '::-webkit-scrollbar { display: none; }',
    E + ' { zoom: 1 !important; width: min(64ch, calc(100% - 56px)) !important; max-width: none !important; min-height: 0 !important;',
    '  margin: 0 auto !important; padding: var(--nbtw-pt, 300px) 0 var(--nbtw-pb, 200px) !important;',
    '  background: transparent !important; box-shadow: none !important; border: 0 !important; border-radius: 0 !important;',
    '  font-family: ' + FONT + ' !important; font-size: 17px !important; line-height: 1.8 !important; letter-spacing: .015em;',
    '  color: ' + INK + ' !important; caret-color: transparent !important; outline: none !important;',
    '  -webkit-font-smoothing: antialiased; text-rendering: geometricPrecision; }',
    E + ' * { font-family: inherit !important; color: inherit !important; letter-spacing: inherit; }',
    E + ' h1 { font-size: 1.55em !important; font-weight: 700 !important; line-height: 1.35 !important; margin: .9em 0 .4em !important; }',
    E + ' h2 { font-size: 1.3em !important; font-weight: 700 !important; line-height: 1.4 !important; margin: .8em 0 .35em !important; }',
    E + ' h3 { font-size: 1.1em !important; font-weight: 700 !important; margin: .7em 0 .3em !important; }',
    E + ' p { margin: 0 0 .15em !important; }',
    E + ' a { text-decoration: underline; text-decoration-color: rgba(85,88,94,.45); text-underline-offset: 3px; }',
    E + ' hr { background: none !important; height: 0 !important; border: 0 !important; border-top: 1px dashed rgba(60,62,68,.35) !important; margin: 1.2em 0 !important; }',
    E + ' blockquote { background: none !important; border-left: 2px solid rgba(60,62,68,.3) !important; padding-left: 1em !important; font-style: italic; }',
    E + ' pre, ' + E + ' code { background: rgba(40,42,48,.05) !important; border-color: rgba(40,42,48,.12) !important; }',
    E + ' th, ' + E + ' td, ' + E + ' table { border-color: rgba(60,62,68,.3) !important; }',
    E + ' th { background: rgba(40,42,48,.05) !important; }',
    E + ' img { border-radius: 2px; }',
    E + ' ::selection, ' + E + '::selection { background: rgba(240,196,120,.42) !important; color: #2a2b2e !important; }',
    E + ':empty::before { content: "Begin typing." !important; color: rgba(85,88,94,.45) !important; font-family: ' + FONT + ' !important; }',
    '#' + ctx.area + ' .nbtw-cv { position: absolute; pointer-events: none; display: none; }',
    A + ' .nbtw-cv { display: block; }',
    A + ' .nbtw-cv.nbtw-back { z-index: 0; }',
    A + ' .nbtw-cv.nbtw-front { z-index: 2; }',
    '#' + ctx.area + ' .nbtw-hud { display: none; }',
    A + ' .nbtw-hud { display: flex; position: absolute; top: 14px; right: 18px; z-index: 3; align-items: center; gap: 8px;',
    "  font: 500 11.5px/1 'Courier Prime', 'Courier New', monospace; letter-spacing: .04em; color: #43382f; user-select: none; }",
    A + ' .nbtw-wc { margin-right: 4px; }',
    A + ' .nbtw-exit, ' + A + ' .nbtw-full, ' + A + ' .nbtw-edit { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border-radius: 8px;',
    '  background: rgba(255,255,255,.3); border: 1px solid rgba(62,48,34,.28); color: #40342a; cursor: pointer;',
    "  font: 500 11.5px/1 'Courier Prime', 'Courier New', monospace; letter-spacing: .04em; }",
    A + ' .nbtw-exit:hover, ' + A + ' .nbtw-full:hover, ' + A + ' .nbtw-edit:hover { background: rgba(255,255,255,.62); border-color: #6b5b4b; }',
    A + ' .nbtw-exit:focus, ' + A + ' .nbtw-full:focus, ' + A + ' .nbtw-edit:focus { outline: none !important; box-shadow: none !important; }',
    A + ' .nbtw-exit:focus-visible, ' + A + ' .nbtw-full:focus-visible, ' + A + ' .nbtw-edit:focus-visible { outline: 2px solid #6b5b4b !important; outline-offset: 2px !important; }',
    A + ' .nbtw-exit svg, ' + A + ' .nbtw-full svg, ' + A + ' .nbtw-edit svg { width: 17px; height: 17px; }',
    A + ' .nbtw-edit { display: none; }',
    A + '.nbtw-window .nbtw-edit { display: inline-flex; }',
    A + '.nbtw-window { width: 100vw !important; height: 100dvh !important; max-height: none !important; }',
    A + '.nbtw-window { position: fixed !important; inset: 0 !important; z-index: 2147483646 !important; }',
    A + '.nbtw-window ' + '#' + ctx.wrapEl.id + ' { height: 100% !important; max-height: none !important; }'
  ].join('\n');
  var st = document.createElement('style');
  st.id = id; st.textContent = css;
  document.head.appendChild(st);
}

/* ── The lamp light, drawn once per size and moved with the carriage: a wide,
   feathered beam rising from the pill with a narrower core inside it, closed
   at the top by a round arch. White at the pill, it turns cream and then a
   warm yellow as it rises, dimming gently so the arch still reads. ── */
function buildGlow(L, dpr) {
  var w = Math.ceil(L * 2.7), h = Math.ceil(L * 1.75);
  var c = document.createElement('canvas');
  c.width = Math.ceil(w * dpr); c.height = Math.ceil(h * dpr);
  var g = c.getContext('2d');
  g.scale(dpr, dpr);
  var sx = w / 2, sy = L * 1.68, top = sy - L * 1.42;
  // The beam: straight sides opening from the pill, round shoulders, round arch.
  g.save();
  g.filter = 'blur(26px)';
  var beam = g.createLinearGradient(0, top, 0, sy);
  beam.addColorStop(0, 'rgba(252,226,172,.3)');
  beam.addColorStop(.2, 'rgba(253,231,182,.36)');
  beam.addColorStop(.45, 'rgba(255,238,200,.46)');
  beam.addColorStop(.7, 'rgba(255,245,222,.62)');
  beam.addColorStop(.88, 'rgba(255,251,240,.8)');
  beam.addColorStop(1, 'rgba(255,255,252,1)');
  g.fillStyle = beam;
  g.beginPath();
  g.moveTo(sx - 20, sy);
  g.lineTo(sx - L * 1.16, sy - L * .72);
  g.bezierCurveTo(sx - L * 1.27, sy - L * 1.12, sx - L * .72, sy - L * 1.42, sx, top);
  g.bezierCurveTo(sx + L * .72, sy - L * 1.42, sx + L * 1.27, sy - L * 1.12, sx + L * 1.16, sy - L * .72);
  g.lineTo(sx + 20, sy);
  g.closePath(); g.fill(); g.restore();
  // A narrower core makes the direction of the light readable without a hard edge.
  g.save();
  g.filter = 'blur(18px)';
  var coreTop = sy - L * .86;
  var coreBeam = g.createLinearGradient(0, coreTop, 0, sy);
  coreBeam.addColorStop(0, 'rgba(255,240,205,0)');
  coreBeam.addColorStop(.4, 'rgba(255,244,218,.25)');
  coreBeam.addColorStop(.75, 'rgba(255,250,236,.6)');
  coreBeam.addColorStop(1, 'rgba(255,255,252,.9)');
  g.fillStyle = coreBeam;
  g.beginPath();
  g.moveTo(sx - 9, sy);
  g.lineTo(sx - L * .68, sy - L * .58);
  g.bezierCurveTo(sx - L * .74, sy - L * .76, sx - L * .42, sy - L * .86, sx, coreTop);
  g.bezierCurveTo(sx + L * .42, sy - L * .86, sx + L * .74, sy - L * .76, sx + L * .68, sy - L * .58);
  g.lineTo(sx + 9, sy);
  g.closePath(); g.fill(); g.restore();
  // The hot spot just above the bulb, kept inside the light.
  g.save();
  g.globalCompositeOperation = 'source-atop';
  g.translate(sx, sy); g.scale(1.45, 1);
  var hot = g.createRadialGradient(0, 0, 0, 0, 0, L * .3);
  hot.addColorStop(0, 'rgba(255,255,255,.95)');
  hot.addColorStop(.45, 'rgba(255,255,252,.55)');
  hot.addColorStop(1, 'rgba(255,253,245,0)');
  g.fillStyle = hot; g.fillRect(-L, -L, L * 2, L * 2);
  g.restore();
  // A gentle radial falloff: the far reaches dim a little, the arch stays.
  g.save();
  g.globalCompositeOperation = 'destination-in';
  g.translate(sx, sy); g.scale(.85, 1);
  var arc = g.createRadialGradient(0, 0, 0, 0, 0, L * 1.6);
  arc.addColorStop(0, 'rgba(0,0,0,1)');
  arc.addColorStop(.55, 'rgba(0,0,0,1)');
  arc.addColorStop(.85, 'rgba(0,0,0,.85)');
  arc.addColorStop(1, 'rgba(0,0,0,.7)');
  g.fillStyle = arc; g.fillRect(-w, -h, w * 2, h * 2);
  g.restore();
  return { c: c, w: w, h: h, sx: sx, sy: sy, R: L * 1.42 };
}

/* ── Caret geometry ── */
function caretRect(ed) {
  var sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  var node = sel.focusNode, off = sel.focusOffset;
  if (!node || !ed.contains(node)) return null;
  var r = document.createRange(), rects;
  try { r.setStart(node, off); r.collapse(true); rects = r.getClientRects(); } catch (e) { rects = []; }
  if (rects && rects.length) { var q = rects[rects.length - 1]; if (q.height) return { left: q.left, top: q.top, bottom: q.bottom, h: q.height }; }
  // Chromium can return no rectangle for a collapsed range at a text boundary.
  // Measure the adjacent character, not the entire node (which put the bar at
  // the end of the paragraph even when the caret was in its middle).
  if (node.nodeType === 3 && node.data.length) {
    try {
      var pos = Math.max(0, Math.min(off - (off > 0 ? 1 : 0), node.data.length - 1));
      r.setStart(node, pos); r.setEnd(node, pos + 1);
      var adjacent = r.getBoundingClientRect();
      if (adjacent.height) return { left: off > 0 ? adjacent.right : adjacent.left,
        top: adjacent.top, bottom: adjacent.bottom, h: adjacent.height };
    } catch (e) {}
  }
  // An empty line (<p><br></p>), or the caret between blocks.
  var el = node.nodeType === 1 ? (node.childNodes[off] || node.childNodes[off - 1] || node) : node.parentNode;
  if (el && el.nodeType === 3) {
    try { r.selectNodeContents(el); var tr = r.getClientRects(); if (tr.length) { var t0 = tr[tr.length - 1]; return { left: t0.right, top: t0.top, bottom: t0.bottom, h: t0.height }; } } catch (e) {}
    el = el.parentNode;
  }
  if (!el || el.nodeType !== 1) return null;
  var br = el.getBoundingClientRect();
  var host = el.tagName === 'BR' ? el.parentNode : el;
  var cs = getComputedStyle(host);
  var lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) * 1.8) || 30;
  var hb = host.getBoundingClientRect();
  var left = el.tagName === 'BR' ? br.left : hb.left + (parseFloat(cs.paddingLeft) || 0);
  var top = el.tagName === 'BR' ? br.top : hb.top + (parseFloat(cs.paddingTop) || 0);
  if (el.tagName === 'BR' && !br.height) top = hb.top + (parseFloat(cs.paddingTop) || 0);
  return { left: left, top: top, bottom: top + lh * 0.8, h: lh * 0.8 };
}
function fontOf(el) {
  var cs = getComputedStyle(el.nodeType === 1 ? el : el.parentNode);
  return { font: cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily, size: parseFloat(cs.fontSize) || 17 };
}

/* ── One editor's typewriter ── */
function attach(ctx) {
  if (!ctx || ctx._tw || !eligible(ctx)) return;
  var area = document.getElementById(ctx.area);
  if (!area) return;
  injectCss(ctx);
  var S = {
    ctx: ctx, area: area, ed: ctx.edEl, wrap: ctx.wrapEl, on: false,
    W: 0, H: 0, dpr: 1, ox: 0, oy: 0, rule: 0, lh: 30, fs: 17,
    px: null, pxT: 0, caret: null, atRule: true,
    feed: null, dip: 0, ghosts: [], glow: null, raf: 0, last: 0,
    pointer: false, wcT: 0, full: null, edit: null, fullState: null
  };
  ctx._tw = S;
  STATES.push(S);

  var back = document.createElement('canvas'); back.className = 'nbtw-cv nbtw-back';
  var front = document.createElement('canvas'); front.className = 'nbtw-cv nbtw-front';
  back.setAttribute('aria-hidden', 'true'); front.setAttribute('aria-hidden', 'true');
  area.insertBefore(back, area.firstChild);
  area.appendChild(front);
  S.back = back; S.front = front; S.bx = back.getContext('2d'); S.fx = front.getContext('2d');

  var hud = document.createElement('div'); hud.className = 'nbtw-hud';
  hud.innerHTML = '<span class="nbtw-wc"></span>' +
    '<button type="button" class="nbtw-edit" data-no-hoverfx aria-label="View page"></button>' +
    '<button type="button" class="nbtw-full" data-no-hoverfx aria-label="Fill browser window" aria-pressed="false">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/></svg></button>' +
    '<button type="button" class="nbtw-exit" data-no-hoverfx aria-label="Standard view">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M12 9h6M12 13h6"/></svg></button>';
  area.appendChild(hud);
  S.wc = hud.querySelector('.nbtw-wc');
  hud.querySelector('.nbtw-exit').addEventListener('click', function () { set(ctx.app, false); });
  S.edit = hud.querySelector('.nbtw-edit');
  var editToggle = document.getElementById(ctx.app + '-btn-edit');
  function editState() {
    var editing = S.ed.getAttribute('contenteditable') === 'true';
    var label = editing ? 'View page' : 'Edit page';
    if (S.edit.getAttribute('aria-label') === label && S.edit.firstChild) return;
    S.edit.setAttribute('aria-label', label);
    S.edit.innerHTML = editing
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 20 4.5-1 11-11a2.1 2.1 0 0 0-3-3l-11 11L4 20Z"/><path d="m14.5 7.5 3 3"/></svg>';
  }
  S.edit.addEventListener('click', function () {
    if (!editToggle) return;
    editToggle.checked = !editToggle.checked;
    editToggle.dispatchEvent(new Event('change', { bubbles: true }));
    editState();
    if (editToggle.checked) { try { S.ed.focus({ preventScroll: true }); } catch (e) { S.ed.focus(); } track(S, true); }
    else kick(S);
  });
  if (window.MutationObserver) new MutationObserver(editState).observe(S.ed, { attributes: true, attributeFilter: ['contenteditable'] });
  editState();
  S.full = hud.querySelector('.nbtw-full');
  function fullState() {
    var full = S.area.classList.contains('nbtw-window');
    S.full.setAttribute('aria-pressed', String(full));
    S.full.setAttribute('aria-label', full ? 'Restore editor size' : 'Fill browser window');
    if (S.on) requestAnimationFrame(function () { layout(S); track(S, false); });
  }
  S.fullState = fullState;
  S.full.addEventListener('click', function () {
    S.area.classList.toggle('nbtw-window');
    fullState();
  });
  hud.addEventListener('mousedown', function (e) { e.preventDefault(); });

  // Events. Each only schedules work; nothing here writes to the DOM.
  document.addEventListener('selectionchange', function () {
    if (!S.on) return;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !S.ed.contains(sel.focusNode)) return;
    track(S, !S.pointer);
  });
  S.ed.addEventListener('input', function (e) {
    if (!S.on) return;
    var it = e.inputType || '';
    if (/^insert(Text|ReplacementText|CompositionText|FromComposition)$/.test(it) && e.data) strike(S, e.data.length);
    else if (/^delete/.test(it)) S.ghosts = S.ghosts.filter(function (g) { return ghostAt(g); });
    else if (it === 'insertParagraph' || it === 'insertLineBreak') S.dip = performance.now();
    refreshGhosts(S);
    track(S, true);
    clearTimeout(S.wcT); S.wcT = setTimeout(function () { wordCount(S); }, 700);
  });
  document.addEventListener('keydown', function (e) {
    if (!S.on || e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.querySelector('.docx-pop, .docx-modal, .ui-modal')) return;
    if (S.area.classList.contains('nbtw-window')) {
      e.preventDefault(); e.stopPropagation();
      S.area.classList.remove('nbtw-window'); S.fullState();
      return;
    }
    if (!S.ed.contains(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    set(ctx.app, false);
  }, true);
  S.wrap.addEventListener('pointerdown', function (e) {
    S.pointer = true;
    if (!S.on || e.button !== 0 || S.ed.getAttribute('contenteditable') !== 'true' || S.ed.contains(e.target)) return;
    var box = S.ed.getBoundingClientRect();
    if (e.clientX >= box.left && e.clientX <= box.right) return;
    // Hit-test on the nearest edge of the editor, keeping the clicked row.
    // The editor is deliberately narrow, but the paper beside it should still
    // let a writer choose the beginning or end of that visual line.
    var x = e.clientX < box.left ? box.left + 2 : box.right - 2;
    var hit = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, e.clientY) : null;
    if (!hit && document.caretPositionFromPoint) {
      var pos = document.caretPositionFromPoint(x, e.clientY);
      if (pos) { hit = document.createRange(); hit.setStart(pos.offsetNode, pos.offset); hit.collapse(true); }
    }
    if (!hit || !S.ed.contains(hit.startContainer)) return;
    e.preventDefault();
    try { S.ed.focus({ preventScroll: true }); } catch (err) { S.ed.focus(); }
    var sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(hit);
    track(S, false);
  }, true);
  window.addEventListener('pointerup', function () { if (S.pointer) { S.pointer = false; if (S.on) track(S, true); } }, true);
  S.wrap.addEventListener('scroll', function () { if (S.on) { readCaret(S); kick(S); } }, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(function () { if (S.on) { layout(S); track(S, false); } }).observe(S.wrap);

  if (isOn(ctx.app)) apply(S, true, true);
}

function apply(S, on, quiet) {
  S.on = on;
  S.area.classList.toggle('nbtw-on', on);
  if (!on) {
    S.area.classList.remove('nbtw-window');
    if (S.fullState) S.fullState();
    cancelAnimationFrame(S.raf); S.raf = 0;
    S.ghosts = []; S.feed = null;
    S.wrap.style.removeProperty('--nbtw-rule');
    S.wrap.style.removeProperty('--nbtw-pt');
    S.wrap.style.removeProperty('--nbtw-pb');
    return;
  }
  linkFont();
  layout(S);
  if (document.fonts && document.fonts.load) document.fonts.load('17px "Courier Prime"').then(function () { if (S.on) { layout(S); track(S, false); } }, function () {});
  wordCount(S);
  if (!quiet) {
    // Typewriter mode writes: switch the page to edit if it is in view mode.
    if (S.ed.getAttribute('contenteditable') !== 'true') {
      var cb = document.getElementById(S.ctx.app + '-btn-edit');
      if (cb) { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    try { S.ed.focus({ preventScroll: true }); } catch (e) { S.ed.focus(); }
    // Load the paper at the last line, unless a place in the text was chosen.
    var sel = window.getSelection(), atStart = false;
    if (sel && sel.rangeCount && sel.isCollapsed && S.ed.contains(sel.focusNode)) {
      var pre = document.createRange(); pre.selectNodeContents(S.ed); pre.setEnd(sel.focusNode, sel.focusOffset);
      atStart = !pre.toString().length;
    }
    if (sel && (!sel.rangeCount || !S.ed.contains(sel.focusNode) || atStart)) {
      var r = document.createRange(); r.selectNodeContents(S.ed); r.collapse(false);
      sel.removeAllRanges(); sel.addRange(r);
    }
  }
  S.px = null;
  track(S, false, true);
}

// Measures the box. Writes styles only when a measure changed.
function layout(S) {
  var ar = S.area.getBoundingClientRect(), wr = S.wrap.getBoundingClientRect();
  var W = Math.round(wr.width), H = Math.round(wr.height);
  if (!W || !H) return false;
  var dpr = Math.min(2, window.devicePixelRatio || 1);
  var ox = Math.round(wr.left - ar.left), oy = Math.round(wr.top - ar.top);
  var cs = getComputedStyle(S.ed);
  S.fs = parseFloat(cs.fontSize) || 17;
  S.lh = parseFloat(cs.lineHeight) || S.fs * 1.8;
  var rule = Math.round(Math.max(Math.min(H * 0.82, H - 72), H * 0.55));
  var sized = W !== S.W || H !== S.H || dpr !== S.dpr || ox !== S.ox || oy !== S.oy;
  if (sized) {
    S.W = W; S.H = H; S.dpr = dpr; S.ox = ox; S.oy = oy;
    [S.back, S.front].forEach(function (c) {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
      c.style.left = ox + 'px'; c.style.top = oy + 'px'; c.style.width = W + 'px'; c.style.height = H + 'px';
    });
    // As tall as the page allows, with the arch just below its top edge.
    S.glow = buildGlow(Math.round(Math.min(rule * .66, 650)), dpr);
  }
  if (rule !== S.rule || sized) {
    S.rule = rule;
    var pt = Math.max(0, Math.round(rule - RULE_GAP - S.lh + S.fs * .42)), pb = Math.max(80, H - rule + RULE_GAP + 64);
    S.wrap.style.setProperty('--nbtw-rule', rule + 'px');
    S.wrap.style.setProperty('--nbtw-pt', pt + 'px');
    S.wrap.style.setProperty('--nbtw-pb', pb + 'px');
  }
  return true;
}

function readCaret(S) {
  var c = caretRect(S.ed);
  if (!c) { S.caret = null; return null; }
  var wr = S.wrap.getBoundingClientRect();
  var sel = window.getSelection();
  var fs = sel && sel.focusNode ? fontOf(sel.focusNode).size : S.fs;
  S.caret = { x: c.left - wr.left, top: c.top - wr.top, bottom: c.bottom - wr.top, h: c.h, fs: fs };
  S.atRule = Math.abs(S.caret.bottom - (S.rule - RULE_GAP)) < 4;
  return S.caret;
}

// Follow the caret: slide the carriage to it and feed its line to the rule.
function track(S, feed, instant) {
  if (!S.W && !layout(S)) return;
  var c = readCaret(S);
  if (c) {
    S.pxT = Math.max(0, Math.min(S.W, c.x));
    if (S.px == null || instant) S.px = S.pxT;
    if (feed !== false) {
      var delta = c.bottom - (S.rule - RULE_GAP);
      if (Math.abs(delta) > 0.5) {
        var from = S.wrap.scrollTop, to = Math.max(0, Math.min(S.wrap.scrollHeight - S.wrap.clientHeight, from + delta));
        if (instant) { S.wrap.scrollTop = to; readCaret(S); }
        else if (Math.abs(to - from) > 0.5) S.feed = { from: from, to: to, t0: performance.now(), dur: Math.abs(delta) > S.lh * 3 ? 320 : 210 };
      }
    }
  } else if (S.px == null) { S.px = S.pxT = Math.round(S.W * 0.3); }
  kick(S);
}

// Fresh ink for the n characters just typed before the caret.
function strike(S, n) {
  var now = performance.now();
  S.dip = now;
  var sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  var node = sel.focusNode, off = sel.focusOffset;
  if (!node || node.nodeType !== 3) return;
  for (var i = Math.max(0, off - Math.min(n, 12)); i < off; i++) {
    var ch = node.data.charAt(i);
    if (!ch || /\s/.test(ch)) continue;
    var f = fontOf(node);
    S.ghosts.push({ node: node, off: i, ch: ch, font: f.font, size: f.size, t0: now, x: 0, y: 0, asc: 0, ok: false });
  }
  if (S.ghosts.length > 160) S.ghosts.splice(0, S.ghosts.length - 160);
}
function ghostAt(g) {
  return !!(g.node && g.node.isConnected && g.node.data && g.node.data.charAt(g.off) === g.ch);
}
// Where each fresh character sits now (a word that wrapped took its letters along).
function refreshGhosts(S) {
  if (!S.ghosts.length) return;
  var wr = S.wrap.getBoundingClientRect(), r = document.createRange(), st = S.wrap.scrollTop;
  S.ghosts = S.ghosts.filter(function (g) {
    if (!ghostAt(g)) return false;
    try { r.setStart(g.node, g.off); r.setEnd(g.node, g.off + 1); } catch (e) { return false; }
    var q = r.getBoundingClientRect();
    if (!q.width && !q.height) return false;
    if (!g.asc) { S.fx.font = g.font; var m = S.fx.measureText('Hg'); g.asc = m.fontBoundingBoxAscent || g.size * 0.8; g.desc = m.fontBoundingBoxDescent || g.size * 0.2; }
    // Content coordinates, so the paper can feed under it.
    g.x = q.left - wr.left;
    g.y = (q.top - wr.top) + st + ((q.height - (g.asc + g.desc)) / 2) + g.asc;
    g.ok = true;
    return true;
  });
}

function kick(S) {
  if (S.raf || !S.on) return;
  S.last = performance.now();
  S.raf = requestAnimationFrame(function step(now) {
    S.raf = 0;
    if (!S.on) return;
    var dt = Math.min(64, now - S.last); S.last = now;
    var moving = false;
    if (S.feed) {
      var t = Math.min(1, (now - S.feed.t0) / S.feed.dur);
      S.wrap.scrollTop = S.feed.from + (S.feed.to - S.feed.from) * easeInOut(t);
      if (t >= 1) S.feed = null; else moving = true;
      readCaret(S);
    }
    if (S.px != null && Math.abs(S.pxT - S.px) > 0.25) {
      S.px += (S.pxT - S.px) * (1 - Math.exp(-dt / 58));
      moving = true;
    } else if (S.px != null) S.px = S.pxT;
    if (now - S.dip < 140) moving = true;
    S.ghosts = S.ghosts.filter(function (g) { return now - g.t0 < INK_LIFE; });
    if (S.ghosts.length) moving = true;
    draw(S, now);
    if (moving) S.raf = requestAnimationFrame(step);
  });
}

function draw(S, now) {
  var W = S.W, H = S.H, d = S.dpr, rule = S.rule;
  if (!W) return;
  var px = S.px == null ? W * 0.3 : S.px, fs = S.fs;

  // Back: the lamp light, under the text. It leans in toward the middle of
  // the page, and nothing of it shows below the rule.
  var b = S.bx;
  b.setTransform(d, 0, 0, d, 0, 0);
  b.clearRect(0, 0, W, H);
  if (S.glow) {
    var gl = S.glow, frac = px / W;
    b.save();
    b.beginPath(); b.rect(0, 0, W, rule); b.clip();
    b.translate(px, rule);
    b.rotate((0.5 - frac) * 26 * Math.PI / 180);
    b.drawImage(gl.c, -gl.sx, -gl.sy, gl.w, gl.h);
    b.restore();
  }

  // Front: fresh ink, the rule, the type bar, the carriage.
  var f = S.fx;
  f.setTransform(d, 0, 0, d, 0, 0);
  f.clearRect(0, 0, W, H);
  var st = S.wrap.scrollTop;
  for (var i = 0; i < S.ghosts.length; i++) {
    var g = S.ghosts[i];
    if (!g.ok) continue;
    var age = now - g.t0;
    var y = g.y - st;
    if (y < -40 || y > H + 40) continue;
    var a = age < 100 ? 1 : 1 - easeInOut(Math.min(1, (age - 100) / (INK_LIFE - 100)));
    var s = age < STRIKE ? 1.12 - 0.12 * easeOut(age / STRIKE) : 1;
    var dy = age < STRIKE ? -1.2 * (1 - easeOut(age / STRIKE)) : 0;
    f.globalAlpha = a;
    f.fillStyle = FRESH;
    f.font = g.font;
    f.textBaseline = 'alphabetic';
    if (s !== 1) {
      var cw = f.measureText(g.ch).width;
      f.save();
      f.translate(g.x + cw / 2, y + dy);
      f.scale(s, s);
      f.fillText(g.ch, -cw / 2, 0);
      f.restore();
    } else f.fillText(g.ch, g.x, y);
  }
  f.globalAlpha = 1;

  // The rule: a thin dark rod with a highlight under it.
  var rg = f.createLinearGradient(0, rule - 2.5, 0, rule + 2.5);
  rg.addColorStop(0, '#5a5c62');
  rg.addColorStop(0.45, '#25262a');
  rg.addColorStop(1, '#3d3f44');
  f.fillStyle = 'rgba(0,0,0,.07)';
  f.fillRect(0, rule - 4, W, 1.5);
  f.fillStyle = rg;
  f.fillRect(0, rule - 2, W, 4);
  f.fillStyle = 'rgba(255,255,255,.55)';
  f.fillRect(0, rule + 2, W, 1);

  var pw = Math.max(44, fs * 2.8), ph = Math.max(16, fs * .98);
  var cx = px, x0 = cx - pw / 2, y0 = rule - ph / 2 + 0.5, r = ph / 2;

  // The type bar starts under the glyphs and meets the lamp carriage.
  var c = S.caret;
  if (c && S.ed.getAttribute('contenteditable') === 'true' && document.activeElement === S.ed) {
    var lift = now - S.dip < 140 ? Math.sin(Math.min(1, (now - S.dip) / 140) * Math.PI) * 3.2 : 0;
    var tx = Math.round(cx) + 0.5;
    var glyphPad = Math.max(2, (c.h - c.fs) / 2);
    var ty = c.bottom - glyphPad + 2 - lift, tb = y0 - 1;
    if (ty < H && tb > ty && Math.abs(c.bottom - (rule - RULE_GAP)) < 12) {
      f.strokeStyle = '#40332a'; f.lineWidth = 1.35; f.lineCap = 'round';
      f.beginPath(); f.moveTo(tx - 3.5, ty); f.lineTo(tx + 3.5, ty); f.stroke();
      f.beginPath(); f.moveTo(tx, ty + 1); f.lineTo(tx, tb); f.stroke();
    }
  }

  // The lamp carriage: a light tan capsule with a fine metal edge.
  f.save();
  f.shadowColor = 'rgba(47,36,26,.24)'; f.shadowBlur = 8; f.shadowOffsetY = 2;
  var pg = f.createLinearGradient(0, y0, 0, y0 + ph);
  pg.addColorStop(0, '#f4e9da');
  pg.addColorStop(.55, '#e8d5bb');
  pg.addColorStop(1, '#d5b994');
  f.fillStyle = pg;
  roundRect(f, x0, y0, pw, ph, r); f.fill();
  f.restore();
  f.strokeStyle = 'rgba(86,61,40,.32)'; f.lineWidth = 0.75;
  roundRect(f, x0 + 0.4, y0 + 0.4, pw - 0.8, ph - 0.8, r - 0.4); f.stroke();
  f.strokeStyle = 'rgba(255,246,231,.75)'; f.lineWidth = .8;
  f.beginPath(); f.moveTo(x0 + r, y0 + 2); f.lineTo(x0 + pw - r, y0 + 2); f.stroke();
  var dr = 1.5, gap = 6.5, dyc = y0 + ph / 2;
  ['#f5e5cd', '#8f7152', '#584332'].forEach(function (colour, k) {
    f.beginPath(); f.arc(cx + (k - 1) * gap, dyc, dr, 0, 2 * Math.PI);
    f.fillStyle = colour; f.fill();
  });
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  g.lineTo(x + r, y + h); g.arc(x + r, y + r, r, Math.PI / 2, 1.5 * Math.PI); g.closePath();
}

function wordCount(S) {
  if (!S.on || !S.wc) return;
  var t = (S.ed.innerText || '').trim();
  var n = t ? t.split(/\s+/).length : 0;
  var s = n + (n === 1 ? ' word' : ' words');
  if (S.wc.textContent !== s) S.wc.textContent = s;
}

function set(app, on) {
  lsSet(key(app), !!on);
  var S = stateOf(app);
  if (!S) return;
  if (!!on === S.on) return;
  var keepCaret = !on && caretRect(S.ed);
  apply(S, !!on, false);
  if (!on) {
    // Back in the standard editor, keep the caret's line in view.
    var c = caretRect(S.ed);
    if (c && keepCaret) {
      var wr = S.wrap.getBoundingClientRect();
      if (c.top < wr.top + 40 || c.bottom > wr.bottom - 40) S.wrap.scrollTop += (c.top - wr.top) - wr.height * 0.4;
    }
    try { S.ed.focus({ preventScroll: true }); } catch (e) {}
  }
}

window.Notebook.typewriter = {
  eligible: eligible,
  attach: attach,
  isOn: function (app) { var S = stateOf(app); return S ? S.on : isOn(app); },
  set: set,
  toggle: function (app) { set(app, !(stateOf(app) || {}).on); },
  // A page was loaded into the editor: feed its last line (or the caret's) to the rule.
  onLoad: function (ctx) {
    var S = ctx && ctx._tw;
    if (!S || !S.on) return;
    S.ghosts = []; S.feed = null; S.caret = null; S.px = null;
    // Replacing innerHTML detaches the old selection's text node. Start the
    // newly opened page with a real caret so its line can feed to the bail.
    if (S.ed.getAttribute('contenteditable') === 'true') {
      var sel = window.getSelection(), r = document.createRange();
      var end = S.ed;
      while (end.lastChild) end = end.lastChild;
      if (end.nodeType === 3) r.setStart(end, end.length);
      else if (end.tagName === 'BR') r.setStartBefore(end);
      else { r.selectNodeContents(S.ed); r.collapse(false); }
      sel.removeAllRanges(); sel.addRange(r);
      try { S.ed.focus({ preventScroll: true }); } catch (e) { S.ed.focus(); }
    }
    var go = function () { if (!S.on) return; layout(S); wordCount(S); track(S, true, true); };
    requestAnimationFrame(function () { requestAnimationFrame(go); });
    setTimeout(go, 300);
  }
};
(window._docxCtxs || []).forEach(attach);
})();
