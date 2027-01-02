/* dragsort.js — MAGI's drag to reorder, for every A1 program (window.A1Drag).
 *
 * Began as a port of magi.html's own drag code and CSS (theme overhaul,
 * docs/Theme/theme-overhaul-plan.md §2 "Drag and drop"); since phase 11 MAGI loads
 * this file too, so it is the one copy. On top of MAGI's original it does
 * what A1 needs: a horizontal or wrapping-grid axis, a
 * touch hold for rows without a grip (chip rows), and moves between lists that
 * share a `group`.
 *
 * Pointer events, so mouse, touch and pen are one code path. The lifted row
 * follows the pointer with a transform only -- nothing is laid out while you
 * drag, which is what keeps it smooth -- and the rows it passes slide out of
 * its way; on release it glides into its slot and onDrop runs once, for the
 * caller to redraw. On touch only the grip starts a drag (or, with `hold`, a
 * press held still that long), so the list still scrolls under a finger; a
 * mouse can also take the row by any part that is not a control inside it.
 * The grip is a real button: focus it and the arrow keys move the row.
 *
 *   A1Drag.sort(list, {
 *     row,                 selector for the rows: DIRECT children of `list`
 *     grow,                false = a lifted row keeps its own size (no 1.06)
 *     grip,                selector for the grips (default ".dsort-grip")
 *     axis,                "y" (default), "x", or "grid" (wrapping rows)
 *     hold,                ms a touch must stay still on a row with no grip
 *                          to pick it up (0 = grip only; chip rows use 300)
 *     group,               lists with the same group take each other's rows
 *     canDrag(row),        false leaves a row where it is
 *     canMoveTo(row, fromList, toList),
 *                          false: that list of the group never takes this
 *                          row -- it is ignored while dragging (no gap opens)
 *     segment(row, list),  a rank for a row in `list`; rows are drawn in rank
 *                          order, and a row only lands among rows of its own
 *                          rank (open tasks stay above done ones). For another
 *                          list it is the rank the row WOULD have there
 *     free,                true: the lifted row follows the pointer on both
 *                          axes everywhere, not only over another list (lists
 *                          side by side); the slot still goes by the axis.
 *                          What follows the pointer is a copy floating over the
 *                          whole page (a list inside a scroll box would clip
 *                          the row itself) while the row, hidden, holds its
 *                          slot. Away from its own list and over no list that
 *                          takes it, it is nowhere: the list closes up and a
 *                          release there puts it back
 *     copy,                true: the row stays put and a floating copy is what
 *                          is carried (a palette of things to add to another
 *                          list of the group); it never reorders its own list,
 *                          and a drop on it changes nothing
 *     ignore,              selector for parts of a row a press never drags
 *                          (an open row's body, so its text stays selectable)
 *     onDrop(from, to, fromList, toList),
 *                          indexes in the rows as drawn; called only when
 *                          something moved (a same-list drop has to != from)
 *     onOutsideDrop(row, x, y),
 *                          a free row released away from all lists
 *     onKey(row, dir),     a focused grip's arrow key, dir -1 / +1
 *     give,                grid axis: 0 to 1, how much of the way back the row
 *                          must be before its neighbors return (default: 6px).
 *                          For a short bar dragged by a restless hand; .7 in
 *                          Vault Launcher's tabs
 *     slots(from, to),     grid axis: where every row WOULD sit if row `from`
 *                          moved to slot `to` -- an array, by row index as
 *                          drawn, of { x, y } relative to the list's content.
 *                          Given, it decides the preview: the slot is the one
 *                          whose landing spot is nearest the dragged row, the
 *                          others slide to their spots, and the row glides to
 *                          its own. A caller that lays rows out itself (cards
 *                          of different spans) answers from that same layout,
 *                          so the preview is always where the drop lands.
 *                          Not given, a grid of cards that differ in size is
 *                          measured by the browser itself (a hidden copy of
 *                          the list in the would-be order), so the drop lands
 *                          where the redraw keeps it; a grid of equal cards
 *                          keeps the plain model
 *   })
 *   A1Drag.grip(label)     a grip button (⋮⋮) with that aria-label
 *   A1Drag.order(orders, from, to, step)
 *                          a moved row's new order number: the midpoint of its
 *                          new neighbours, so only that row changes (synced lists)
 *   A1Drag.refocus(list, key)
 *                          focus the grip of the row with data-dkey=key again
 *                          after a redraw (keyboard moves)
 *   A1Drag.active          true while a row is lifted or gliding
 *   A1Drag.later(fn)       run fn when the current drag has finished (or now):
 *                          a redraw must never land under a drag
 *
 * A row lifted inside an ancestor that would clip it (a tab strip that
 * scrolls, a box with overflow hidden) goes flat (.dsort-flat): no 1.06, its
 * ring drawn inside its own box, no shadow, so no outline is cut off.
 *
 * Colors come from --ds-ac / --ds-s2 / --ds-tx / --ds-txm / --ds-shadow, with
 * MAGI's values as the fallbacks, so a program can tint it.
 */
(function () {
  'use strict';
  if (window.A1Drag) return;

  var HOLD_PX = 4;          // movement before a mouse press becomes a drag
  var TOUCH_SLOP = 8;       // movement that turns a touch hold into a scroll
  var SETTLE_MS = 170;      // the glide into place; matches the CSS
  var EDGE = 48;            // auto-scroll zone at a scroller's edges
  var CONTROLS = 'button, a, input, select, textarea, [contenteditable]';

  var state = { active: false, pending: [] };
  var groups = {};          // group name -> [{ list, o }]

  var CSS = [
    '.dsort > * { transition: transform .17s cubic-bezier(.2, .8, .2, 1); }',
    // !important: themed rows carry their own `transition: all` and inline
    // backgrounds, and a lifted row that eases after the pointer lags behind it.
    '.dsort-drag {',
    '  transition: none !important; position: relative; z-index: 5 !important; cursor: grabbing !important;',
    '  box-shadow: 0 10px 28px -8px var(--ds-shadow, rgba(0,0,0,.55)), 0 0 0 1px color-mix(in srgb, var(--ds-ac, #c0aeea) 55%, transparent) !important;',
    '  background: var(--ds-s2, #2c2c31) !important;',
    // The lifted row is always on s2, so its label must be light: a selected
    // chip's dark-on-accent label would otherwise go black on charcoal.
    '  color: var(--ds-tx, #f4f3f0) !important;',
    '}',
    // A lifted chip's 1.06 is part of its transform (lift() in begin), never
    // the `scale` property: that multiplies the translate too, so the chip
    // trailed the pointer by 6% of the distance dragged.
    '.dsort-settle { transition: transform .17s cubic-bezier(.2, .8, .2, 1), box-shadow .17s !important; }',
    // The same two, one notch more specific: hoverfx's `.hoverfx { transition-
    // property: ... !important }` ties with them, and on a page whose styles
    // load in the other order (Vault) it won -- the lifted chip kept fading its
    // filter, color, outline and hover lift through the drag, repainting a
    // scaled, shadowed row every frame, so it trailed a fast cursor. Lifted, a
    // row animates NOTHING and rides its own GPU layer (will-change), so each
    // frame only moves it.
    'html .dsort-drag:not(.dsort-settle) { transition: none !important; will-change: transform; }',
    'html .dsort-settle { transition: transform .17s cubic-bezier(.2, .8, .2, 1), box-shadow .17s !important; will-change: transform; }',
    // A row lifted inside something that clips it (a tab strip that scrolls,
    // a card with overflow hidden): its 1.06, outer ring and shadow were cut
    // off by the clip -- a broken outline over the UI. Flat: no scale, the
    // ring drawn inside its own box, no shadow, so nothing leaves the row.
    '.dsort-drag.dsort-flat { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ds-ac, #c0aeea) 55%, transparent) !important; }',
    '.dsort-on > :not(.dsort-drag) { pointer-events: none; }',
    // Held for the instant the transforms are cleared and the caller redraws the
    // new order: without it each row EASED from its settled offset back to 0 and
    // visibly bounced after it had landed.
    '.dsort.dsort-nt > *, .dsort.dsort-nt > .dsort-settle { transition: none !important; }',
    '.dsort-src { opacity: .4; }',
    // The row left behind as the gap goes at once, all of it: a part with its
    // own `transition: all` (a checkbox) faded its visibility out after the
    // rest and hung there for a moment.
    '.dsort-hole, .dsort-hole * { visibility: hidden !important; transition: none !important; }',
    'html.dsort-grabbing, html.dsort-grabbing * { cursor: grabbing !important; -webkit-user-select: none !important; user-select: none !important; }',
    '.dsort-grip {',
    '  flex: 0 0 auto; width: 28px; height: 36px; margin: -4px 0 -4px -4px; padding: 0;',
    '  display: inline-flex; align-items: center; justify-content: center;',
    '  background: none; border: 0; border-radius: 7px; color: var(--ds-txm, #8d8d94); fill: currentColor;',
    '  cursor: grab; touch-action: none;',
    '}',
    '.dsort-grip:hover, .dsort-grip:focus-visible { color: var(--ds-tx, #f4f3f0); background: var(--ds-s2, #2c2c31); outline: none; }',
    '.dsort-grip:focus-visible { box-shadow: 0 0 0 2px color-mix(in srgb, var(--ds-ac, #c0aeea) 60%, transparent); }',
    '.dsort-grip[hidden] { display: inline-flex; visibility: hidden; }',
    '@media (prefers-reduced-motion: reduce) {',
    '  .dsort > *, .dsort-settle { transition: none !important; }',
    '}'
  ].join('\n');

  // A floating copy lives on <body>, so what its parts inherited in the list is
  // gone -- and the copy's own line-height, copied as px, is inherited instead
  // of the list's ratio: a 9px pill took a 22.5px line and grew, and the text
  // beside it moved, the moment a row was lifted. Each part keeps exactly the
  // type it had (color excepted: a lifted row is always light on s2).
  var TYPE = ['line-height', 'letter-spacing', 'word-spacing', 'font-family', 'font-size', 'font-weight',
    'font-style', 'font-stretch', 'font-variant-numeric', 'font-feature-settings', 'text-transform',
    'text-align', 'white-space'];
  function pinType(src, dst) {
    var a = src.querySelectorAll('*'), b = dst.querySelectorAll('*');
    if (a.length !== b.length) return;
    var want = [], fix = [], i, k, ca, cb;
    for (i = 0; i < a.length; i++) {
      ca = getComputedStyle(a[i]); want.push(TYPE.map(function (p) { return ca.getPropertyValue(p); }));
    }
    for (i = 0; i < b.length; i++) {
      cb = getComputedStyle(b[i]);
      for (k = 0; k < TYPE.length; k++) if (cb.getPropertyValue(TYPE[k]) !== want[i][k]) fix.push([i, k]);
    }
    fix.forEach(function (f) { b[f[0]].style.setProperty(TYPE[f[1]], want[f[0]][f[1]]); });
  }

  function injectCss() {
    if (document.getElementById('a1-dragsort-css')) return;
    var st = document.createElement('style');
    st.id = 'a1-dragsort-css';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  /** The new order number for a row moved from `from` to `to` among rows whose
   *  order numbers are `orders` (sorted): the midpoint of its new neighbours,
   *  so only the moved row changes -- what keeps a synced list's merge simple. */
  function order(orders, from, to, step) {
    if (step === undefined) step = 1000;
    var rest = orders.filter(function (_, i) { return i !== from; });
    var prev = rest[to - 1], next = rest[to];
    if (prev !== undefined && next !== undefined) return (prev + next) / 2;
    if (prev !== undefined) return prev + step;
    if (next !== undefined) return next - step;
    return orders[from];
  }

  /** A grip: the handle a finger can drag, and the focus stop the arrows act on. */
  function grip(label) {
    var g = document.createElement('button');
    g.className = 'dsort-grip';
    g.type = 'button';
    g.setAttribute('aria-label', label);
    g.title = 'Drag to reorder (or focus and press the arrow keys)';
    g.innerHTML = '<svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">'
      + '<circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/>'
      + '<circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/>'
      + '<circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>';
    return g;
  }

  /** Focus a row's grip again after the list was redrawn (keyboard moves). */
  function refocus(list, key) {
    requestAnimationFrame(function () {
      var r = list.querySelector('[data-dkey="' + (window.CSS && CSS.escape ? CSS.escape(key) : key) + '"]');
      var g = r && r.querySelector('.dsort-grip');
      if (g) g.focus();
    });
  }

  function later(fn) {
    if (state.active) state.pending.push(fn); else fn();
  }

  function rowsOf(list, sel) {
    return Array.prototype.filter.call(list.children, function (n) { return n.matches(sel); });
  }

  function sort(list, o) {
    o = Object.assign({ grip: '.dsort-grip', axis: 'y', hold: 0, canDrag: function () { return true; } }, o || {});
    if (list._a1drag) { list._a1drag.o = o; return; }   // re-wired: new options, same listeners
    var me = { list: list, o: o };
    list._a1drag = me;
    injectCss();
    list.classList.add('dsort');
    // A page that redraws its lists registers new ones every render; the old
    // ones leave the group as they leave the page.
    if (o.group) {
      groups[o.group] = (groups[o.group] || []).filter(function (g) { return g.list.isConnected; });
      groups[o.group].push(me);
    }

    var keys = me.o.axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    list.addEventListener('keydown', function (e) {
      var ko = me.o;
      var dir = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
      if (!ko.onKey || !dir || (ko.axis !== 'grid' && keys.indexOf(e.key) < 0)) return;
      var g = e.target.closest(ko.grip);
      var r = g && g.closest(ko.row);
      if (!r || !list.contains(r) || !ko.canDrag(r)) return;
      e.preventDefault();
      ko.onKey(r, dir);
    });

    // Only while actually dragging, so a plain swipe still scrolls.
    list.addEventListener('touchmove', function (e) {
      if (state.active && e.cancelable) e.preventDefault();
    }, { passive: false });

    list.addEventListener('pointerdown', function (e) {
      var po = me.o;
      if (state.active || e.a1DragClaimed || (e.pointerType === 'mouse' && e.button !== 0)) return;
      var r = e.target.closest(po.row);
      if (!r || r.parentElement !== list || !po.canDrag(r)) return;
      // A list inside a row of another list (links inside a card): the
      // innermost list that takes the press keeps it.
      e.a1DragClaimed = true;
      var ig = po.ignore && e.target.closest(po.ignore);
      if (ig && r.contains(ig)) return;
      if (!e.target.closest(po.grip)) {
        // A press on a control inside the row is that control's (the row
        // itself may be a button: a nav button is its own handle).
        var c = e.target.closest(CONTROLS);
        if (c && c !== r && r.contains(c)) return;
        if (e.pointerType !== 'mouse') {
          // A finger anywhere but the grip is scrolling -- unless the row has
          // no grip and opted into a hold.
          if (!po.hold || r.querySelector(po.grip)) return;
          return holdThenBegin(e, r);
        }
        // Or the first pixels of a drag start selecting the row's text.
        e.preventDefault();
      }
      begin(e, r, false);
    });

    function holdThenBegin(e, r) {
      var x0 = e.clientX, y0 = e.clientY, pid = e.pointerId;
      var t = setTimeout(function () { done(); begin(e, r, true); }, me.o.hold);
      function mv(ev) {
        if (ev.pointerId !== pid) return;
        if (Math.abs(ev.clientX - x0) > TOUCH_SLOP || Math.abs(ev.clientY - y0) > TOUCH_SLOP) { clearTimeout(t); done(); }
      }
      function end(ev) { if (ev.pointerId === pid) { clearTimeout(t); done(); } }
      function done() {
        window.removeEventListener('pointermove', mv);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
      }
      window.addEventListener('pointermove', mv);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    }

    // What scrolls under a drag: the list itself when it is the scroller (a
    // tab strip), else the nearest scrolling ancestor, else the page.
    function scroller(n, axis) {
      for (var p = n; p; p = p.parentElement) {
        var cs = getComputedStyle(p);
        var s = axis === 'x' ? cs.overflowX : cs.overflowY;
        var big = axis === 'x' ? p.scrollWidth > p.clientWidth : p.scrollHeight > p.clientHeight;
        if ((s === 'auto' || s === 'scroll') && big) return p;
      }
      return document.scrollingElement || document.documentElement;
    }

    // Boxes relative to the list's CONTENT (its own scroll added back), so
    // scrolling mid-drag -- the page's or the list's own -- cannot skew them.
    function measure(l, sel) {
      var rs = rowsOf(l, sel);
      var lb = l.getBoundingClientRect();
      var bx = rs.map(function (r) {
        var b = r.getBoundingClientRect();
        return { x: b.left - lb.left + l.scrollLeft, y: b.top - lb.top + l.scrollTop, w: b.width, h: b.height };
      });
      return { list: l, rows: rs, boxes: bx };
    }

    function begin(e, row, held) {
      var ax = me.o.axis, grid = ax === 'grid', X = ax === 'x';
      var P = X ? 'x' : 'y', S = X ? 'w' : 'h';
      var src = measure(list, me.o.row);
      var rows = src.rows, boxes = src.boxes;
      var from = rows.indexOf(row);
      var n = rows.length;
      var gap = function (bx) {
        return bx.length > 1 ? Math.max(0, bx[1][P] - (bx[0][P] + bx[0][S])) : 0;
      };
      var shift = boxes[from][S] + gap(boxes);
      // The slots this row may take at home: those of its own segment rank.
      var segOf = me.o.segment, sLo = 0, sHi = n - 1;
      if (segOf) {
        var rk = rows.map(function (r) { return segOf(r, list); }), r0k = rk[from];
        sLo = rk.filter(function (k) { return k < r0k; }).length;
        sHi = rk.filter(function (k) { return k <= r0k; }).length - 1;
      }
      var free = !!me.o.free;
      // The caller's own layout (cards of different spans), one answer per slot for this drag.
      // No caller layout, and cards that are not all one size (a wide video
      // beside tall reels, a dense grid that backfills): once a card moves, the
      // others reflow to spots the old boxes never held, so gliding to boxes[to]
      // landed the card in one place and the redraw then jumped it to another.
      // The browser lays it out instead: a hidden stand-in of the list, its
      // rows copied in the would-be order, measured once per slot (cached) and
      // removed when the drag ends. Ids stay,
      // so rules written against them still apply; the stand-in sits after the
      // list, so a lookup by id still finds the real one first.
      var probe = null, probeKids = null, probeRows = null;
      var mixed = grid && !me.o.slots && n > 1 && n <= 200 && boxes.some(function (b) {
        return Math.abs(b.w - boxes[0].w) > 0.5 || Math.abs(b.h - boxes[0].h) > 0.5;
      });
      var probeSlots = function (f, k) {
        if (!probe) {
          probe = list.cloneNode(false);
          probe.classList.remove('dsort-on', 'dsort-nt');
          probe.setAttribute('aria-hidden', 'true');
          var lb = list.getBoundingClientRect(), ps = probe.style;
          ps.setProperty('position', 'absolute', 'important');
          ps.setProperty('visibility', 'hidden', 'important');
          ps.setProperty('pointer-events', 'none', 'important');
          ps.left = '0'; ps.top = '0'; ps.margin = '0'; ps.transform = 'none';
          ps.boxSizing = 'border-box'; ps.width = lb.width + 'px';
          ps.height = 'auto'; ps.maxHeight = 'none'; ps.overflow = 'visible';
          probeKids = []; probeRows = [];
          // A row is copied whole, so text and stretch lay it out as they do
          // the real one; what would load or play in a copy (frames, videos,
          // images) is a plain box of its size, and form fields lose their
          // names (a copied checked radio would uncheck the real one). Sizes are
          // layout sizes, not the lifted row's scaled box.
          var MEDIA = 'iframe, video, audio, img, canvas, object, embed';
          var box = function (src, cls) {
            var d = document.createElement('div'), cs = getComputedStyle(src), ds = d.style;
            if (cls) d.className = src.getAttribute('class') || '';
            ds.display = cs.display === 'inline' ? 'inline-block' : cs.display;
            ds.boxSizing = 'border-box';
            ds.width = (src.offsetWidth || src.getBoundingClientRect().width) + 'px';
            ds.height = (src.offsetHeight || src.getBoundingClientRect().height) + 'px';
            return d;
          };
          Array.prototype.forEach.call(list.children, function (c) {
            var ri = rows.indexOf(c), d;
            if (c.matches(MEDIA)) d = box(c, true);
            else if (ri < 0) { d = c.cloneNode(false); var ds0 = d.style; ds0.boxSizing = 'border-box'; ds0.width = c.offsetWidth + 'px'; ds0.height = c.offsetHeight + 'px'; }
            else {
              d = c.cloneNode(true);
              var om = c.querySelectorAll(MEDIA), cm = d.querySelectorAll(MEDIA);
              for (var mi = 0; mi < cm.length; mi++) { var st = box(om[mi], true); cm[mi].parentNode.replaceChild(st, cm[mi]); }
              Array.prototype.forEach.call(d.querySelectorAll('[name]'), function (f) { f.removeAttribute('name'); });
              d.style.width = boxes[ri].w + 'px';
            }
            d.classList.remove('dsort-drag', 'dsort-settle', 'dsort-chip', 'dsort-src', 'dsort-hole', 'dsort-flat');
            d.style.transform = 'none'; d.style.transition = 'none'; d.style.left = ''; d.style.top = '';
            probeKids.push({ el: d, row: ri });
            if (ri >= 0) probeRows[ri] = d;
            probe.appendChild(d);
          });
          list.parentNode.insertBefore(probe, list.nextSibling);
        }
        // The rows in their would-be order fill the rows' places; anything else stays put.
        var ord = rows.map(function (r, i) { return i; });
        ord.splice(k, 0, ord.splice(f, 1)[0]);
        var q = 0;
        probeKids.forEach(function (pk) { probe.appendChild(pk.row >= 0 ? probeRows[ord[q++]] : pk.el); });
        var pb = probe.getBoundingClientRect();
        return rows.map(function (r, i) {
          var b = probeRows[i].getBoundingClientRect();
          return { x: b.left - pb.left, y: b.top - pb.top };
        });
      };
      var dropProbe = function () { if (probe && probe.parentNode) probe.parentNode.removeChild(probe); probe = probeKids = probeRows = null; };
      var slotFn = me.o.slots || (mixed ? probeSlots : null);
      var slotCache = {}, slotsAt = grid && slotFn ? function (k) {
        if (!slotCache[k]) { var a = null; try { a = slotFn(from, k); } catch (err) { console.error(err); } slotCache[k] = a || []; }
        return slotCache[k];
      } : null;
      var lb0 = list.getBoundingClientRect();
      var px0 = e.clientX - lb0.left + list.scrollLeft, py0 = e.clientY - lb0.top + list.scrollTop;   // pointer, in list content
      var pid = e.pointerId, touch = e.pointerType !== 'mouse';
      var sc = scroller(list, X ? 'x' : 'y');
      var live = false, to = from, lastX = e.clientX, lastY = e.clientY, raf = 0, cancelled = false;
      var tgt = null, tTo = 0;     // cross-list: the list hovered and the slot in it
      var copy = !!me.o.copy, ghost = null, r0 = null;   // copy: the floating copy and where the row sat
      // free: a floating copy follows the pointer too, over everything, while
      // the row itself stays in its list, hidden, as the gap it will land in.
      var fly = free && !copy && !grid;
      var float = function () { ghost.style.transform = lift(pos2(lastX - e.clientX, lastY - e.clientY)); };

      var coord = function (b) { return { x: b.x, y: b.y }; };
      // The row under the pointer (or its copy) follows it with a transform. The
      // rows it pushes aside, and its glide into the slot, move by a relative
      // offset instead: left / top is layout, so the page draws it on exactly the
      // pixels the reordered list will use. A transform is drawn at its offset as
      // given, so a row slid a fractional distance (rows of unequal height:
      // 33.5px) showed its text and box a pixel off, and hopped on release.
      var pos2 = function (dx, dy) { return 'translate(' + dx + 'px, ' + dy + 'px)'; };
      var pos1 = function (r, v) { return X ? pos2(v, 0) : pos2(0, v); };
      //
      // And smooth: animating left / top would lay the page out again every
      // frame. So a row JUMPS to its new offset and a transform (composited,
      // off the main thread) eases it from where it was drawn down to none --
      // FLIP. It moves on the GPU and rests on layout pixels.
      var SLIDE = 'transform .17s cubic-bezier(.2, .8, .2, 1)';
      var shown = function (r) {   // the transform drawn right now, a slide in flight included
        var t = getComputedStyle(r).transform;
        return t && t !== 'none' && window.DOMMatrixReadOnly ? new DOMMatrixReadOnly(t) : null;
      };
      var nudge = function (r, dx, dy) {
        dx = dx || 0; dy = dy || 0;
        var o = r._dsRel;
        if (!o) {
          var cs = getComputedStyle(r);
          o = r._dsRel = { pos: r.style.position, l: r.style.left, t: r.style.top, tr: r.style.transition, x: 0, y: 0,
            bl: cs.position === 'static' ? 0 : parseFloat(cs.left) || 0, bt: cs.position === 'static' ? 0 : parseFloat(cs.top) || 0 };
          if (cs.position === 'static') r.style.position = 'relative';
        }
        if (o.x === dx && o.y === dy && r.style.left) return;
        var m = shown(r), fx = o.x + (m ? m.e : 0) - dx, fy = o.y + (m ? m.f : 0) - dy;
        // Inline AND !important: the released row carries .dsort-drag /
        // .dsort-settle, whose `transition … !important` beat a plain inline
        // `none`. The row then jumped to its new top while its old drag offset
        // eased away on top of it: down by the whole offset, then back up, a
        // bounce on every drop of a row that is not flown as a copy (Vault's
        // cards, 2026-11-02). Only an inline !important outranks them.
        r.style.setProperty('transition', 'none', 'important');
        r.style.left = (o.bl + dx) + 'px'; r.style.top = (o.bt + dy) + 'px';
        r.style.transform = fx || fy ? pos2(fx, fy) : '';
        void r.offsetWidth;   // that start, drawn, before the slide begins
        r.style.setProperty('transition', SLIDE, 'important');
        r.style.transform = '';
        o.x = dx; o.y = dy;
      };
      var unnudge = function (r) {
        var o = r._dsRel; if (!o) return;
        r.style.position = o.pos; r.style.left = o.l; r.style.top = o.t; r.style.transition = o.tr; r._dsRel = null;
      };
      var still = function (r) { nudge(r, 0, 0); };
      var flat = false;   // lifted inside a clip: see .dsort-flat
      var lift = function (t) { return ax !== 'y' && !flat && me.o.grow !== false ? t + ' scale(1.06)' : t; };   // the lifted row only

      // Where the dragged row would sit, list-relative, unclamped.
      var drag = function () {
        if (copy) return { dx: lastX - e.clientX, dy: lastY - e.clientY };
        var lb = list.getBoundingClientRect();
        return { dx: (lastX - lb.left + list.scrollLeft) - px0, dy: (lastY - lb.top + list.scrollTop) - py0 };
      };

      var groupLists = function () {
        return me.o.group ? (groups[me.o.group] || []).filter(function (g) {
          return g.list !== list && g.list.isConnected && !g.o.copy && (!me.o.canMoveTo || me.o.canMoveTo(row, list, g.list));
        }) : [];
      };
      var over = function () {
        var gl = groupLists();
        for (var i = 0; i < gl.length; i++) {
          var b = gl[i].list.getBoundingClientRect();
          if (lastX >= b.left && lastX <= b.right && lastY >= b.top && lastY <= b.bottom) return gl[i];
        }
        return null;
      };

      // Give at every tipping point: rows that moved aside stay there until the
      // pointer is STICK px clearly back past it (in a grid, past it either way). Switching at one exact pixel, a
      // hand's own wobble sent them back and forth (2026-12-29).
      var STICK = 6;
      // In a grid: slot t only if it is clearly nearer than the slot held now.
      // dist(i): how far the dragged row is from slot i.
      var stick = function (t, dist, at) {
        if (t === to || to < sLo || to > sHi) return t;
        var a = at(t), b = at(to);
        if (!a || !b) return t;
        var apart = Math.sqrt(Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2));
        // give (0 to 1, an option): going back needs the row to be that much of the
        // way back, so even a shaken pointer cannot send its neighbors to and fro
        // (Vault Launcher's tabs).
        var need = Math.min(STICK * 2, apart / 2);
        if (me.o.give && Math.abs(t - from) <= Math.abs(to - from)) need = Math.max(need, me.o.give * apart);
        return dist(to) - dist(t) > need ? t : to;
      };

      // Same-list placement: MAGI's, along the axis; nearest slot in a grid.
      var placeHome = function () {
        var d = drag(), t = from;
        if (copy) {
          ghost.style.transform = lift(pos2(d.dx, d.dy));
          if (to !== from || tgt) { to = from; rows.forEach(still); }
          return;
        }
        if (grid && slotsAt) {
          row.style.transform = lift(pos2(d.dx, d.dy));
          var sx = boxes[from].x + d.dx, sy = boxes[from].y + d.dy, sb = Infinity;
          for (var si = sLo; si <= sHi; si++) {
            var sp0 = slotsAt(si)[from];
            if (!sp0) continue;
            var sd = Math.pow(sp0.x - sx, 2) + Math.pow(sp0.y - sy, 2);
            if (sd < sb) { sb = sd; t = si; }
          }
          var spot = function (i) { return slotsAt(i)[from]; };
          t = stick(t, function (i) { return Math.sqrt(Math.pow(spot(i).x - sx, 2) + Math.pow(spot(i).y - sy, 2)); }, spot);
        } else if (grid) {
          row.style.transform = lift(pos2(d.dx, d.dy));
          var cx = boxes[from].x + boxes[from].w / 2 + d.dx, cy = boxes[from].y + boxes[from].h / 2 + d.dy, best = Infinity;
          boxes.forEach(function (b, i) {
            if (i < sLo || i > sHi) return;
            var dd = Math.pow(b.x + b.w / 2 - cx, 2) + Math.pow(b.y + b.h / 2 - cy, 2);
            if (dd < best) { best = dd; t = i; }
          });
          var mid = function (i) { return { x: boxes[i].x + boxes[i].w / 2, y: boxes[i].y + boxes[i].h / 2 }; };
          t = stick(t, function (i) { return Math.sqrt(Math.pow(mid(i).x - cx, 2) + Math.pow(mid(i).y - cy, 2)); }, mid);
        } else {
          var lo = boxes[sLo][P] - boxes[from][P];
          var hi = boxes[sHi][P] + boxes[sHi][S] - (boxes[from][P] + boxes[from][S]);
          var v = Math.max(lo, Math.min(hi, X ? d.dx : d.dy));
          // Free: the row itself goes wherever the pointer does; v (clamped to
          // its segment) only picks the slot.
          if (fly) float(); else row.style.transform = lift(pos1(row, v));
          // A neighbour gives way once the dragged row's LEADING edge passes
          // its middle -- by the dragged row's own middle, the first and last
          // slots were out of reach at the list's clamped ends.
          var slotAt = function (v) {
            var lead = boxes[from][P] + v, trail = lead + boxes[from][S];
            for (var i = sLo; i < from; i++) if (lead < boxes[i][P] + boxes[i][S] / 2) return i;
            for (var j = sHi; j > from; j--) if (trail > boxes[j][P] + boxes[j][S] / 2) return j;
            return from;
          };
          t = slotAt(v);
          // Moving on switches at once; only going back toward the start needs the give.
          if (to >= sLo && to <= sHi && (to > from ? t < to : to < from && t > to)) {
            var st = Math.min(STICK, boxes[t][S] / 4, boxes[to][S] / 4);
            t = to > from ? Math.min(to, slotAt(v + st)) : Math.max(to, slotAt(v - st));
          }
        }
        if (t !== to || tgt) {
          to = t;
          var sl = grid && slotsAt ? slotsAt(to) : null;
          rows.forEach(function (r, i) {
            if (r === row) return;
            if (sl) {
              if (sl[i]) nudge(r, sl[i].x - boxes[i].x, sl[i].y - boxes[i].y);
            } else if (grid) {
              var k = from < to && i > from && i <= to ? i - 1 : from > to && i >= to && i < from ? i + 1 : i;
              nudge(r, boxes[k].x - boxes[i].x, boxes[k].y - boxes[i].y);
            } else {
              var s = from < to && i > from && i <= to ? -shift : from > to && i >= to && i < from ? shift : 0;
              nudge(r, X ? s : 0, X ? 0 : s);
            }
          });
        }
      };

      // The slot a row would take in another list, and where it is (list-relative).
      var slotIn = function (m, cx, cy) {
        var bx = m.boxes, k = bx.length;
        if (grid) {
          var best = Infinity;
          bx.forEach(function (b, i) {
            var dd = Math.pow(b.x + b.w / 2 - cx, 2) + Math.pow(b.y + b.h / 2 - cy, 2);
            if (dd < best) { best = dd; k = (X ? cx : cx) > b.x + b.w / 2 && i === bx.length - 1 ? i + 1 : i; }
          });
          return k;
        }
        for (var i = 0; i < bx.length; i++) if ((X ? cx : cy) < bx[i][P] + bx[i][S] / 2) return i;
        return bx.length;
      };
      var slotPos = function (m, k) {
        var bx = m.boxes;
        if (k < bx.length) return coord(bx[k]);
        if (!bx.length) {
          // An empty list: under whatever it already holds (a group's header).
          var kids = m.list.children, lastKid = kids[kids.length - 1];
          if (lastKid) {
            var kb = lastKid.getBoundingClientRect(), mb = m.list.getBoundingClientRect();
            return X ? { x: kb.right - mb.left + m.list.scrollLeft + (parseFloat(getComputedStyle(lastKid).marginRight) || 0), y: kb.top - mb.top + m.list.scrollTop }
              : { x: kb.left - mb.left + m.list.scrollLeft, y: kb.bottom - mb.top + m.list.scrollTop + (parseFloat(getComputedStyle(lastKid).marginBottom) || 0) };
          }
          var cs = getComputedStyle(m.list);
          return { x: parseFloat(cs.paddingLeft) || 0, y: parseFloat(cs.paddingTop) || 0 };
        }
        var last = bx[bx.length - 1], g = gap(bx) || 0;
        return X || grid ? { x: last.x + last.w + g, y: last.y } : { x: last.x, y: last.y + last.h + g };
      };

      var placeAway = function (g) {
        if (!tgt || tgt.list !== g.list) {
          clearTarget();
          tgt = measure(g.list, g.o.row);
          tgt.o = g.o;
          tgt.list.classList.add('dsort-on');
          // The source closes the gap the row left.
          if (!copy) rows.forEach(function (r, i) {
            if (r === row) return;
            if (grid) { if (i > from) nudge(r, boxes[i - 1].x - boxes[i].x, boxes[i - 1].y - boxes[i].y); else still(r); }
            else nudge(r, X && i > from ? -shift : 0, !X && i > from ? -shift : 0);
          });
          to = -1;
        }
        var d = drag();
        if (fly) float(); else (copy ? ghost : row).style.transform = lift(pos2(d.dx, d.dy));
        var tb = tgt.list.getBoundingClientRect();
        var cx = lastX - tb.left + tgt.list.scrollLeft, cy = lastY - tb.top + tgt.list.scrollTop;
        var k = slotIn(tgt, cx, cy);
        if (segOf) {
          if (!tgt.rk) tgt.rk = tgt.rows.map(function (r) { return segOf(r, tgt.list); });
          var mk = segOf(row, tgt.list);
          var kLo = tgt.rk.filter(function (x) { return x < mk; }).length, kHi = tgt.rk.filter(function (x) { return x <= mk; }).length;
          k = Math.max(kLo, Math.min(kHi, k));
        }
        if (k === tTo && tgt._placed) return;
        tTo = k; tgt._placed = true;
        var ts = boxes[from][S] + (gap(tgt.boxes) || gap(boxes));
        tgt.rows.forEach(function (r, i) {
          if (i < k) { still(r); return; }
          if (grid) {
            var nx = i + 1 < tgt.boxes.length ? tgt.boxes[i + 1] : slotPos(tgt, tgt.boxes.length);
            nudge(r, nx.x - tgt.boxes[i].x, nx.y - tgt.boxes[i].y);
          } else nudge(r, X ? ts : 0, X ? 0 : ts);
        });
      };
      var clearTarget = function () {
        if (!tgt) return;
        // They slide home, then let go of their offset once there.
        var left = tgt.rows;
        left.forEach(still);
        setTimeout(function () { left.forEach(function (r) { if (!tgt || tgt.rows.indexOf(r) < 0) unnudge(r); }); }, SETTLE_MS + 30);
        tgt.list.classList.remove('dsort-on');
        tgt = null; tTo = 0;
      };

      // Would the lifted row -- anywhere along the slots it can take, scaled,
      // ringed and shadowed -- reach past an ancestor that clips? Rows floated
      // as a copy live on <body> and never are.
      var clipsLift = function () {
        var lb = list.getBoundingClientRect();
        var ox = lb.left - list.scrollLeft, oy = lb.top - list.scrollTop;
        var b = boxes[from], ends = grid ? boxes : [boxes[sLo], boxes[sHi]];
        var L = Infinity, T = Infinity, R = -Infinity, B = -Infinity;
        ends.concat([b]).forEach(function (e) {
          var x = X || grid ? e.x : b.x, y = X || grid ? b.y : e.y;
          L = Math.min(L, ox + x); T = Math.min(T, oy + y);
          R = Math.max(R, ox + x + b.w); B = Math.max(B, oy + y + b.h);
        });
        // .dsort-drag's shadow (0 10px 28px -8px) and ring, and a chip's 1.06.
        var sx = ax !== 'y' ? b.w * 0.03 : 0, sy = ax !== 'y' ? b.h * 0.03 : 0;
        L -= 20 + sx; R += 20 + sx; T -= 10 + sy; B += 30 + sy;
        for (var p = row.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
          var cs = getComputedStyle(p);
          var cx = cs.overflowX !== 'visible', cy = cs.overflowY !== 'visible';
          if (!cx && !cy && cs.contain.indexOf('paint') < 0) continue;
          var pb = p.getBoundingClientRect();
          var il = pb.left + p.clientLeft, it = pb.top + p.clientTop;
          var ir = il + p.clientWidth, ib = it + p.clientHeight;
          if (cs.contain.indexOf('paint') >= 0) cx = cy = true;
          if ((cx && (L < il || R > ir)) || (cy && (T < it || B > ib))) return true;
        }
        return false;
      };

      // Free rows only: near enough the home list to mean a slot in it.
      var nearHome = function () {
        var b = list.getBoundingClientRect();
        return lastX >= b.left - 16 && lastX <= b.right + 16 && lastY >= b.top - 40 && lastY <= b.bottom + 40;
      };
      var placeNowhere = function () {
        if (fly) float(); else { var d = drag(); row.style.transform = lift(pos2(d.dx, d.dy)); }
        if (to !== from) { to = from; rows.forEach(function (r) { if (r !== row) still(r); }); }
      };
      var place = function () {
        var g = over();
        if (g) return placeAway(g);
        if (tgt) { clearTarget(); to = -1; }
        if (free && !copy && !grid && !nearHome()) return placeNowhere();
        placeHome();
      };

      // Near the edges of what scrolls, scroll -- a long list on a phone is
      // taller than the screen.
      var edge = function () {
        raf = 0;
        if (!live) return;
        var root = sc === document.scrollingElement || sc === document.documentElement;
        var b = root ? { top: 0, bottom: innerHeight, left: 0, right: innerWidth } : sc.getBoundingClientRect();
        var p = X ? lastX : lastY, lo = X ? b.left : b.top, hi = X ? b.right : b.bottom;
        var v = p < lo + EDGE ? -(lo + EDGE - p) : p > hi - EDGE ? p - (hi - EDGE) : 0;
        if (v) {
          var step = Math.max(-16, Math.min(16, v / 3));
          if (X) sc.scrollLeft += step; else sc.scrollTop += step;
          place();
          raf = requestAnimationFrame(edge);
        }
      };
      var start = function () {
        live = true;
        state.active = true;
        // hoverfx.js lets go of its hover lift and 1px press first: a copy
        // taken with them on kept them, so the part under the pointer sat 1px
        // low and dimmed for the whole drag.
        document.dispatchEvent(new CustomEvent('a1drag:lift'));
        if (copy || fly) {
          r0 = row.getBoundingClientRect();
          ghost = row.cloneNode(true);
          ghost.removeAttribute('id');
          if (fly) {
            // Off its list the copy loses what it inherited there: the list's
            // drag tint and the row's type. A table row floats in a one-row
            // table of its own, each cell at the width it had.
            var rcs = getComputedStyle(row), lcs = getComputedStyle(list);
            if (row.tagName === 'TR') {
              for (var c = 0; c < row.children.length; c++) {
                ghost.children[c].style.width = row.children[c].getBoundingClientRect().width + 'px';
                ghost.children[c].style.boxSizing = 'border-box';
              }
              var tbl = document.createElement('table'), tbd = document.createElement('tbody');
              var otb = row.closest('table');
              tbl.style.borderCollapse = otb ? getComputedStyle(otb).borderCollapse : 'collapse';
              tbl.style.tableLayout = 'fixed';
              tbd.appendChild(ghost); tbl.appendChild(tbd);
              ghost = tbl;
            }
            ['--ds-ac', '--ds-s2', '--ds-tx', '--ds-txm', '--ds-shadow'].forEach(function (v) {
              var x = lcs.getPropertyValue(v); if (x) ghost.style.setProperty(v, x);
            });
            ghost.style.fontFamily = rcs.fontFamily; ghost.style.fontSize = rcs.fontSize;
            ghost.style.lineHeight = rcs.lineHeight; ghost.style.fontWeight = rcs.fontWeight;
            if (row.dataset.kind) ghost.dataset.kind = row.dataset.kind;
          }
          ghost.classList.add('dsort-ghost');
          var gs = ghost.style;
          gs.setProperty('position', 'fixed', 'important');
          gs.setProperty('z-index', '2147483000', 'important');
          gs.setProperty('margin', '0', 'important');
          gs.setProperty('pointer-events', 'none', 'important');
          gs.left = r0.left + 'px'; gs.top = r0.top + 'px';
          gs.width = r0.width + 'px'; gs.height = r0.height + 'px';
          gs.boxSizing = 'border-box';
          document.body.appendChild(ghost);
          pinType(row, row.tagName === 'TR' && ghost.tagName === 'TABLE' ? ghost.querySelector('tr') : ghost);
          row.classList.add(fly ? 'dsort-hole' : 'dsort-src');
        }
        if (!copy && !fly && clipsLift()) { flat = true; row.classList.add('dsort-flat'); }
        (copy || fly ? ghost : row).classList.add('dsort-drag');
        if (me.o.axis !== 'y') (copy || fly ? ghost : row).classList.add('dsort-chip');
        list.classList.add('dsort-on');
        document.documentElement.classList.add('dsort-grabbing');
        try { row.setPointerCapture(pid); } catch (err) {}
        if (touch && navigator.vibrate) { try { navigator.vibrate(held ? 12 : 8); } catch (err) {} }
      };
      var move = function (ev) {
        if (ev.pointerId !== pid) return;
        lastX = ev.clientX; lastY = ev.clientY;
        if (!live) {
          var lb = list.getBoundingClientRect();
          var dd = Math.max(Math.abs(ev.clientX - (px0 - list.scrollLeft + lb.left)), Math.abs(ev.clientY - (py0 - list.scrollTop + lb.top)));
          if (dd < HOLD_PX) return;
          start();
        }
        ev.preventDefault();
        place();
        if (!raf) raf = requestAnimationFrame(edge);
      };
      // Escape puts the row back -- and is used up doing it, or the sheet the
      // list sits in would close too.
      var key = function (ev) {
        if (ev.key !== 'Escape' || !live) return;
        ev.stopPropagation();
        ev.preventDefault();
        cancelled = true;
        up(ev);
      };
      var up = function (ev) {
        if (ev.pointerId !== undefined && ev.pointerId !== pid) return;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        window.removeEventListener('keydown', key, true);
        if (raf) cancelAnimationFrame(raf);
        if (!live) { dropProbe(); return; }                 // a click, not a drag
        if (ev.type === 'pointercancel') cancelled = true;
        if (!cancelled && me.o.onOutsideDrop) {
          lastX = ev.clientX; lastY = ev.clientY;
          place();
        }
        if (cancelled) { clearTarget(); to = from; }
        var outside = !cancelled && free && !tgt && !nearHome() && me.o.onOutsideDrop;
        // The click a drag's release may fire is not a click on the row. Only
        // that one: released on the next tick, or a drag ending off the row
        // (no click at all) would eat your next real click.
        var swallow = function (c) { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener('click', swallow, true);
        setTimeout(function () { window.removeEventListener('click', swallow, true); }, 0);
        // Into its slot: relative to its own place in the list, which moves
        // with the list if it scrolled meanwhile.
        var cross = !!tgt, land;
        if (cross) {
          var sp = slotPos(tgt, tTo);
          var tb = tgt.list.getBoundingClientRect(), lb = list.getBoundingClientRect();
          land = copy || fly
            ? { dx: sp.x - tgt.list.scrollLeft + tb.left - r0.left, dy: sp.y - tgt.list.scrollTop + tb.top - r0.top }
            : { dx: sp.x - tgt.list.scrollLeft + tb.left - (boxes[from].x - list.scrollLeft + lb.left),
              dy: sp.y - tgt.list.scrollTop + tb.top - (boxes[from].y - list.scrollTop + lb.top) };
        } else if (outside && fly) {
          land = { dx: lastX - e.clientX, dy: lastY - e.clientY };
        } else if (copy) {
          land = null;
        } else if (grid && slotsAt) {
          var ls = to === from || to < 0 ? null : slotsAt(to)[from];
          land = ls ? { dx: ls.x - boxes[from].x, dy: ls.y - boxes[from].y } : null;
        } else if (grid) {
          land = to === from || to < 0 ? null : { dx: boxes[to].x - boxes[from].x, dy: boxes[to].y - boxes[from].y };
        } else {
          var v = to === from || to < 0 ? 0 : to > from
            ? (boxes[to][P] + boxes[to][S]) - (boxes[from][P] + boxes[from][S])
            : boxes[to][P] - boxes[from][P];
          if (fly) {
            // The copy glides to where the row's slot is now on screen.
            var lbn = list.getBoundingClientRect();
            land = { dx: lbn.left - list.scrollLeft + boxes[from].x + (X ? v : 0) - r0.left,
              dy: lbn.top - list.scrollTop + boxes[from].y + (X ? 0 : v) - r0.top };
          } else land = X ? { dx: v, dy: 0 } : { dx: 0, dy: v };
        }
        dropProbe();
        if (to < 0 && !cross) to = from;
        var mover = copy || fly ? ghost : row;
        mover.classList.add('dsort-settle');
        mover.classList.remove('dsort-chip');
        // One glide, on the GPU, ending on layout pixels (see nudge): the copy
        // jumps to its slot and a transform eases it there from where it is.
        if (mover === ghost) {
          var gm = shown(ghost), lx = land ? land.dx : 0, ly = land ? land.dy : 0;
          ghost.classList.remove('dsort-settle');
          ghost.style.left = (r0.left + lx) + 'px'; ghost.style.top = (r0.top + ly) + 'px';
          ghost.style.transform = gm ? 'matrix(' + [gm.a, gm.b, gm.c, gm.d, gm.e - lx, gm.f - ly].join(',') + ')' : '';
          void ghost.offsetWidth;
          ghost.classList.add('dsort-settle');
          ghost.style.transform = '';
        } else {
          nudge(mover, land ? land.dx : 0, land ? land.dy : 0);
          mover.style.transform = '';
        }
        if (!cross && to === from) rows.forEach(function (r) { if (r !== row) still(r); });
        var tl = cross ? tgt : null, tk = tTo, onDrop = me.o.onDrop;
        setTimeout(function () {
          var nt = [list]; if (tl) nt.push(tl.list);
          var moved = !!tl || to !== from;
          nt.forEach(function (l) { l.classList.add('dsort-nt'); });
          // A flying copy stays where it landed until the redraw shows the row.
          if (!fly && ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
          if (tl) tl.list.classList.remove('dsort-on');
          list.classList.remove('dsort-on');
          document.documentElement.classList.remove('dsort-grabbing');
          state.active = false;
          // The rows keep their settled offsets until the caller's redraw has
          // actually reordered the DOM (a framework may render a task later,
          // slower on a phone). Clearing them first showed the OLD order for a
          // frame or two, then jumped: the bounce. A mutation of the list is
          // that redraw; the timer is only for callers that never reorder.
          var done = false, obs = [], cleanup = function () {
            if (done) return;
            done = true;
            obs.forEach(function (o) { o.disconnect(); });
            rows.forEach(function (r) { r.style.transform = ''; unnudge(r); r.classList.remove('dsort-drag', 'dsort-settle', 'dsort-chip', 'dsort-src', 'dsort-hole', 'dsort-flat'); });
            if (fly && ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
            if (tl) tl.rows.forEach(function (r) { r.style.transform = ''; unnudge(r); });
            // onDrop ran while the rows still sat at their nudged offsets, so a bar that measured its pill then
            // measured the wrong place: 'dsort-settled' says the rows are back in plain layout, measure again now.
            nt.forEach(function (l) { try { l.dispatchEvent(new CustomEvent('dsort-settled')); } catch (err) { /* old browser: no event */ } });
            // Transitions come back only after the new order has painted.
            requestAnimationFrame(function () { requestAnimationFrame(function () { nt.forEach(function (l) { l.classList.remove('dsort-nt'); }); }); });
          };
          if (moved && window.MutationObserver) {
            nt.forEach(function (l) { var o = new MutationObserver(cleanup); o.observe(l, { childList: true }); obs.push(o); });
            setTimeout(cleanup, 600);
          }
          try {
            if (outside) outside(row, lastX, lastY);
            else if (tl) { if (onDrop) onDrop(from, tk, list, tl.list); }
            else if (to !== from && onDrop) onDrop(from, to, list, list);
          } finally {
            if (!moved || !obs.length) cleanup();
            var q = state.pending.splice(0);
            q.forEach(function (fn) { try { fn(); } catch (err) { console.error(err); } });
          }
        }, SETTLE_MS);
      };
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      window.addEventListener('keydown', key, true);
      // A hold has already waited out its threshold: it is a drag now.
      if (held) start();
    }
  }

  window.A1Drag = {
    sort: sort, grip: grip, order: order, refocus: refocus, later: later,
    get active() { return state.active; }
  };
})();
