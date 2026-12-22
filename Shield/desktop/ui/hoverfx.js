/**
 * hoverfx — one hover language for every A1 program.
 *
 * WHAT IT DOES
 * Every clickable control answers the cursor the same way: a dim control lifts a
 * step, a bright one settles a step. That is StudyOS's behaviour, ported out —
 * see V1/StudyOS/css/studyos.css, where `.btn` goes bg3 (#26272A) -> bg4 (#2e2f33) on
 * hover and `.btn.primary` goes to `opacity: .88`. Roughly +20% and -12%.
 *
 * WHY IT MEASURES INSTEAD OF DECLARING
 * StudyOS can spell those two rules out in CSS because its controls carry
 * classes. Nothing else here does. The TaskHubs are inline-styled React, the
 * journals and dialogs are hand-built DOM, and across the suite there are
 * thousands of controls — no class to hang a rule on, and no version of
 * "hand-write a hover onto each" that anyone could keep correct.
 *
 * So on hover this composites the control's own painted colour and picks the
 * direction from its luminance. One delegated listener therefore covers controls
 * that do not exist yet: a dialog's buttons, a row rendered three renders from
 * now, a chip on a panel someone adds next year. It also means the layer is
 * theme-agnostic by construction — a white card's chip darkens, a dark chip
 * lifts, with nothing to configure.
 *
 * WHY `filter` AND NOTHING ELSE
 * `filter` is the only property written, and it is written inline. React owns
 * background / border / box-shadow inline on the TaskHub nodes (the mic's glow,
 * the Timer chip's fill, a selected day's outline); clearing one of those on
 * mouseout would wipe whatever React last put there. Nothing in the suite sets
 * an inline filter, so this can never be in a fight over the property.
 *
 * USAGE
 *   <script src="hoverfx.js"></script>                      whole document
 *   <script src="hoverfx.js" data-roots="#a,#b"></script>   only inside #a / #b
 *
 * index.html needs the scoped form: its program nav already answers the cursor
 * with its own outline and lift (in CSS), and stacking a second signal on a designed one
 * is how a hover language stops reading as one language.
 *
 * Opt a subtree out at any time with data-no-hoverfx.
 *
 * MAGI MODE — data-hoverfx="magi" on any ancestor
 * Inside such a subtree the control speaks MAGI's hover language instead (see
 * magi.html's "global hover layer"): the hover is the same measured highlight
 * as everywhere (since 2026-11-03; it was a flat brightness(1.15) lift), an
 * outline button's border turns full accent (see ring()), and a press sinks it
 * (brightness(.94) + 1px down) until the pointer lets go. Keyboard focus gets
 * MAGI's 2px accent ring. The accent is read from --fx-ac on the subtree
 * (default MAGI purple #c0aeea). This is how the theme overhaul
 * (docs/Theme/theme-overhaul-plan.md) carries MAGI's mechanics into inline-styled
 * React and hand-built DOM that have no classes to hang CSS on; removing the
 * attribute puts a subtree straight back on the measured behaviour above.
 * The press writes the `translate` property, never `transform`, for the same
 * reason only `filter` is written: React owns inline transform on some nodes.
 * The NEAREST data-hoverfx declaration wins, so a subtree can step back out:
 * data-hoverfx="classic" inside a magi subtree keeps the measured behaviour
 * (index.html marks <body> magi while Tony's profile is open, and his journal,
 * not themed yet, says classic).
 *
 * STUDYOS MODE — data-hoverfx="studyos" on any ancestor (Veda's side)
 * The measured highlight as everywhere, and an outline button answers like
 * StudyOS's header buttons (V1/StudyOS/css/studyos.css .sos-hbtn:hover): its
 * border turns her accent with a soft 3px ring and a 12px glow around it
 * (Tony, 2026-11-04: "Apply the A1 button style hovers to Veda's side ... do it
 * like StudyOS"). Keyboard focus gets a 2px ring in her accent. No press sink.
 * The accent is --fx-ac on the subtree (default her mauve #8D769A).
 *
 * FILL — data-hoverfx-fill on any ancestor (TradeHub, Tony 2026-12-22: "fill
 * highlights ... not outline highlights")
 * An outline button answers with a fill instead of the accent ring: its own
 * text colour at 11% behind it (so a red Kill switch fills red, a gray one
 * gray), or --fx-fill when the subtree sets one. The press and focus ring of
 * the mode stay.
 *
 * The extensions (Vault/, V1/Launcher/) cannot reach outside their
 * own folder, so each carries a byte-identical copy. tests/hoverfx-wiring.test.js
 * fails if a copy drifts.
 */
(function () {
  'use strict';
  if (window.__hoverfx) return;          // a page may pull in more than one copy
  window.__hoverfx = true;

  /* Kept below the point where gold (#e0b874) clips its red channel: past ~1.2
     the lift stops reading as "brighter" and starts reading as a hue shift into
     neon yellow, which is loud next to the glow several controls already grow. */
  var LIFT_GHOST   = 'brightness(1.18)',  /* no fill, dark ground: lift the outline + label */
      LIFT_FILL    = 'brightness(1.22)',  /* dark fill: one step lighter, StudyOS's bg3 -> bg4 */
      SETTLE_GHOST = 'brightness(0.88)',  /* no fill, light ground: deepen the ink instead */
      SETTLE       = 'brightness(0.86)';  /* bright fill: StudyOS's .primary opacity .88 */

  /* MAGI mode: the same measured highlight, plus a press and outline buttons. */
  var MAGI_PRESS = 'brightness(0.94)',
      MAGI       = '[data-hoverfx="magi"]',
      STUDY      = '[data-hoverfx="studyos"]';

  var CONTROLS = 'button,select,summary,a[href],[role="button"]';
  var OPT_OUT  = '[data-no-hoverfx]';

  var self  = document.currentScript;
  var ROOTS = (self && self.getAttribute('data-roots')) || null;

  // ── style ────────────────────────────────────────────────────────────────
  // Makes the filter fade instead of snapping, in BOTH directions.
  // Only `transition-property` is overridden — never duration or easing — so a
  // control keeps the timing it was designed with and merely gains `filter` in
  // the set. That matters because these controls disagree: some carry an inline
  // `all .15s`, some a narrow `background .15s, border-color .15s`, some a
  // `width .35s cubic-bezier(...)` that would look wrong at any other speed, and
  // inline beats any stylesheet rule that is not !important. Listing properties
  // rather than saying `all` keeps a state change that was never animated from
  // suddenly sliding.
  // The class is added once and never removed: toggling it with the hover would
  // leave the mouse-out unanimated, since a transition needs the property
  // already declared in the after-change style.
  var css = document.createElement('style');
  css.textContent =
    '.hoverfx{transition-property:filter,background,background-color,border-color,' +
    'border-top-color,border-right-color,border-bottom-color,border-left-color,' +
    'box-shadow,color,opacity,transform,width,height,left,right,visibility,' +
    'border-radius,outline-color,fill,stroke,stroke-dashoffset,text-shadow,translate!important}' +
    /* For controls whose FIRST transition-duration is 0s — either they declare
       no transition at all, or their list starts at 0s (`0s, 0.5s`) and
       `filter`, being first above, would pair with that zero and snap. */
    '.hoverfx-t{transition-duration:.15s!important;transition-timing-function:ease!important}' +
    /* MAGI mode's focus ring (magi.html: button:focus-visible). Keyboard only. */
    MAGI + ' :is(button,select,summary,a[href],[role="button"]):focus-visible' +
    ':not([data-hoverfx]:not(' + MAGI + ') *),' +
    MAGI + ':is(button,select,summary,a[href],[role="button"]):focus-visible' +
    '{outline:2px solid var(--fx-ac,#c0aeea)!important;outline-offset:1px!important}' +
    /* MAGI mode's one hover outline (see ring() below): no other ring or bloom
       on top of it — unless the control's shadow is an inset fill, which is
       part of how it looks, not a glow. */
    '.hoverfx-ol:not(.hoverfx-inset){box-shadow:none!important}' +
    /* StudyOS mode: her focus ring, and the outline button's ring + glow. */
    STUDY + ' :is(button,select,summary,a[href],[role="button"]):focus-visible' +
    ':not([data-hoverfx]:not(' + STUDY + ') *),' +
    STUDY + ':is(button,select,summary,a[href],[role="button"]):focus-visible' +
    '{outline:2px solid var(--fx-ac,#8D769A)!important;outline-offset:1px!important}' +
    '.hoverfx-ol.hoverfx-glow{box-shadow:0 0 0 3px var(--fx-ring),0 0 12px var(--fx-glow)!important}' +
    /* FILL: the outline button fills with its own colour instead of a ring. */
    '.hoverfx-ol.hoverfx-fill{background-color:var(--fx-fill,color-mix(in srgb,currentColor 11%,transparent))!important}';
  (document.head || document.documentElement).appendChild(css);

  // ── colour ───────────────────────────────────────────────────────────────
  function hexRgb(str) {
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((str || '').trim());
    if (!m) return null;
    var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
  }
  function rgba(str) {
    var m = /rgba?\(([^)]+)\)/.exec(str || '');
    if (!m) return null;
    var p = m[1].split(',').map(parseFloat);
    if (p.length < 3 || p.slice(0, 3).some(isNaN)) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }

  // The ground everything is painted on, for the rare control whose whole
  // ancestor chain is transparent. Read from the page rather than hard-coded, so
  // this file does not need to know each program's palette.
  var ground = null;
  function pageGround() {
    if (ground) return ground;
    var els = [document.body, document.documentElement];
    for (var i = 0; i < els.length; i++) {
      var c = els[i] && rgba(getComputedStyle(els[i]).backgroundColor);
      if (c && c.a > 0.9) return (ground = c);
    }
    return (ground = { r: 26, g: 26, b: 29 });   // #1a1a1d, the suite's dark
  }

  // What the control actually looks like on screen: its own background layered
  // over whatever shows through it. Without this a 12%-alpha gold chip measures
  // as gold and would get dimmed, when on screen it is a dark thing that lifts.
  function painted(el) {
    var stack = [], n = el, c;
    while (n && n.nodeType === 1) {
      c = rgba(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a > 0.99) break; }
      n = n.parentElement;
    }
    var out = pageGround();
    for (var i = stack.length - 1; i >= 0; i--) {
      c = stack[i];
      out = { r: c.r * c.a + out.r * (1 - c.a),
              g: c.g * c.a + out.g * (1 - c.a),
              b: c.b * c.a + out.b * (1 - c.a) };
    }
    return out;
  }

  // Direction always follows what the eye sees. A control with no fill of its
  // own is judged by the ground it sits on, so a chip on a white card deepens
  // instead of washing out — which is what makes this work on a light surface
  // without a theme flag to read.
  function effect(el) {
    var own   = rgba(getComputedStyle(el).backgroundColor);
    var ghost = !own || own.a < 0.06;
    var c     = painted(el);
    var bright = (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255 > 0.42;
    return bright ? (ghost ? SETTLE_GHOST : SETTLE)
                  : (ghost ? LIFT_GHOST   : LIFT_FILL);
  }

  // ── target ───────────────────────────────────────────────────────────────
  // A cursor:pointer surface only counts as a control if it is control-SIZED.
  // Excalidraw sets cursor:pointer on its whole board (that is how it shows the
  // active tool), and without this the drawing area lit up like a button the
  // moment the mouse entered it.
  // getBoundingClientRect, not offsetWidth/offsetHeight: the walk starts at the
  // deepest descendant, which on an icon button is an <svg>, and SVG elements
  // have no offset* at all — reading them returns undefined and rejects every
  // icon button in the app as "too big".
  function sized(el) {
    var r = el.getBoundingClientRect();
    return r.height <= 180 && r.width * r.height <= 0.2 * innerWidth * innerHeight;
  }

  // cursor:pointer is inherited, so a <span> inside a clickable <div> reports it
  // too — climb to the top of the run to find the element that actually owns the
  // click. A real control (<button>, <select>, ...) ends the walk outright, which
  // is what stops a button from lighting up the whole row it sits in. Too-large
  // means stop climbing, not skip: the answer is the last control-sized element
  // found on the way out, never something bigger further up.
  // Never inside a document being edited (a journal page, a note): a link or
  // checklist box there got the class and inline filter, and the editor saved
  // them into the document (Notebook audit, 2026-11-04).
  var EDITABLE = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  function control(from, root) {
    if (from && from.closest && from.closest(EDITABLE)) return null;
    var best = null, n = from;
    while (n && n !== root && n.nodeType === 1) {
      if (n.matches(OPT_OUT)) return null;
      if (n.matches(CONTROLS)) return n;
      if (getComputedStyle(n).cursor === 'pointer') {
        if (!sized(n)) return best;
        best = n;
      } else if (best) return best;
      n = n.parentElement;
    }
    return best;
  }

  // ── wire ─────────────────────────────────────────────────────────────────
  // The nearest declaration decides: magi inside magi, classic inside classic.
  function mode(el) {
    var d = el.closest('[data-hoverfx]');
    return d ? d.getAttribute('data-hoverfx') : '';
  }
  function magi(el) { return mode(el) === 'magi'; }

  // Two hover looks (Tony, 2026-11-03). MOST controls — tabs, list rows,
  // icon buttons, filled buttons — only get the measured highlight below
  // (StudyOS's: a dark one lifts a step, a bright one settles a step), on
  // both sides. Only an OUTLINE button on Tony's side (MAGI mode) — a ghost
  // button whose border is drawn all the way round, like the journals' New
  // Entry or the OurJournal / MyJournal tabs — also turns that border full
  // accent, at New Entry's one strength: a 1px outline laid exactly over its
  // own border (so it can never spill past the box), with any softer ring or
  // stronger bloom it had switched off. `outline` is written inline because,
  // like `filter`, nothing in the suite owns it inline; the previous value is
  // put back on the way out. data-noglow opts out.
  var RINGED = 'button,select,summary,[role="button"]';
  var ringSaved = null;
  function ring(el, cs, study) {
    if (!el.matches(RINGED) || el.matches('[data-noglow]')) return;
    var bw = ['Top', 'Right', 'Bottom', 'Left'].map(function (s) {
      return cs['border' + s + 'Style'] !== 'none' ? parseFloat(cs['border' + s + 'Width']) || 0 : 0;
    });
    if (!bw.every(function (w) { return w > 0; })) return;            // not drawn all round
    var bc = rgba(cs.borderTopColor), bg = rgba(cs.backgroundColor);
    if (!bc || bc.a < 0.25) return;                                     // a clear border: a row, not an outline button
    if (bg && bg.a > 0.3) return;                                       // a filled button: highlight only
    var r = el.getBoundingClientRect();
    if (r.height > 48 || r.width > 520) return;                         // a card, not a button
    ringSaved = { el: el, o: el.style.outline, off: el.style.outlineOffset };
    if (el.closest('[data-hoverfx-fill]')) { el.classList.add('hoverfx-ol', 'hoverfx-fill'); return; }   // FILL: no ring
    var ac = cs.getPropertyValue('--fx-ac').trim() || (study ? '#8D769A' : '#c0aeea');
    if (/inset/.test(cs.boxShadow)) el.classList.add('hoverfx-inset');
    el.classList.add('hoverfx-ol');
    if (study) {
      // StudyOS's .sos-hbtn: the accent at 16% for the ring, 38% for the glow.
      var c = rgba(ac) || hexRgb(ac) || { r: 141, g: 118, b: 154 };
      var rgb = Math.round(c.r) + ',' + Math.round(c.g) + ',' + Math.round(c.b);
      el.style.setProperty('--fx-ring', 'rgba(' + rgb + ',.16)');
      el.style.setProperty('--fx-glow', 'rgba(' + rgb + ',.38)');
      el.classList.add('hoverfx-glow');
    }
    el.style.outline = '1px solid ' + ac;
    el.style.outlineOffset = '-' + Math.min.apply(null, bw) + 'px';
  }
  function unring() {
    if (!ringSaved) return;
    var s = ringSaved; ringSaved = null;
    s.el.classList.remove('hoverfx-ol', 'hoverfx-inset', 'hoverfx-glow', 'hoverfx-fill');
    s.el.style.removeProperty('--fx-ring');
    s.el.style.removeProperty('--fx-glow');
    s.el.style.outline = s.o;
    s.el.style.outlineOffset = s.off;
  }

  var cur = null, pressed = null, curFx = '';
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)');
  function unpress() {
    if (!pressed) return;
    pressed.style.translate = '';
    if (pressed === cur) cur.style.filter = curFx;
    else pressed.style.filter = '';
    pressed = null;
  }
  function clear() { unpress(); unring(); if (cur) { cur.style.filter = ''; cur = null; } }

  document.addEventListener('pointerover', function (e) {
    // A tap fires a synthetic hover that never gets a matching pointerout, which
    // would leave the control stuck lit until something else repaints it.
    if (e.pointerType && e.pointerType !== 'mouse') { clear(); return; }
    if (cur && cur.contains(e.target)) return;      // still inside the same control
    var t = e.target;
    if (!t || !t.closest) { clear(); return; }
    var root = ROOTS ? t.closest(ROOTS) : document;
    if (!root) { clear(); return; }
    var el = control(t, root);
    if (el === cur) return;
    clear();
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    // A control that already answers the cursor with a filter of its own keeps
    // that answer — an inline filter here would silently replace it.
    // Not when that filter is this file's own, still fading out from the last
    // hover: a control re-entered inside those .15s read as "has its own" and
    // got no hover at all (Notebook's Trash buttons, 2026-11-15).
    var cs = getComputedStyle(el);
    if (cs.filter && cs.filter !== 'none' && !el.classList.contains('hoverfx')) return;
    cur = el;
    el.classList.add('hoverfx');
    // `filter` is first in the property list, so it pairs with the FIRST
    // duration in the element's list.
    if (!(parseFloat(cs.transitionDuration) > 0)) el.classList.add('hoverfx-t');
    // The highlight is measured on both sides now (StudyOS's), MAGI mode too;
    // MAGI mode keeps its press and its outline buttons.
    curFx = effect(el);
    el.style.filter = curFx;
    var m = mode(el);
    if (m === 'magi') ring(el, cs);
    else if (m === 'studyos') ring(el, cs, true);
  }, true);

  document.addEventListener('pointerout', function (e) {
    if (cur && !cur.contains(e.relatedTarget)) clear();
  }, true);

  // MAGI mode's press: the hovered control sinks while the button is held.
  // Mouse only, like the hover — a tap has its own native feedback.
  document.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || !cur || !cur.contains(e.target) || !magi(cur)) return;
    pressed = cur;
    cur.style.filter = MAGI_PRESS;
    if (!(still && still.matches)) cur.style.translate = '0 1px';
  }, true);
  document.addEventListener('pointerup', unpress, true);
  document.addEventListener('pointercancel', unpress, true);

  // Alt-tabbing away mid-hover never delivers a pointerout.
  window.addEventListener('blur', clear);
  // A row lifted by dragsort.js: drop the hover and press before it copies the
  // row, or the copy carries them.
  document.addEventListener('a1drag:lift', clear);
})();
