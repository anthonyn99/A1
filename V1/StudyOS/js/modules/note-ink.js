/* ============================================================================
 * StudyOS — ink on a notes PDF (the model, no DOM)
 * ============================================================================
 * Pen and highlighter strokes drawn over a notes PDF's pages. The PDF itself
 * never changes; the strokes are kept in their own blob (see note-videos-ui.js).
 *
 *   state  = { v:1, at, pages: { [pageNumber]: Stroke[] } }
 *   Stroke = { t:'pen'|'hl', c:colourIndex, w:baseWidth, pts:[x,y,p, x,y,p, …] }
 *
 * x and y are fractions of the page WIDTH (so y can pass 1 on a tall page),
 * stored as ints of 1/4096. p is the pressure, 0..255. w is in thousandths of
 * the page width, so a stroke looks the same at any zoom.
 * hitStroke finds a stroke under an eraser circle (object eraser); eraseArea cuts
 * the circle out of it and returns what is left (area eraser).
 * ------------------------------------------------------------------------- */

export const Q = 4096;
export const COLORS = ['#1d1d1f', '#2f6fdf', '#d6455d', '#8D769A'];
export const HL_COLOR = '#f5d74a';
export const PEN_W = 2.6;
export const HL_W = 16;
const MIN_D = 2;            // ~0.5px on a 900px page, in 1/4096 units
const MAX_PTS = 6000;       // per stroke (x,y,p triples), so one scribble cannot grow without end

export const empty = () => ({ v: 1, at: 0, pages: {} });

export function newStroke(t, c) {
  return t === 'hl' ? { t: 'hl', c: 0, w: HL_W, pts: [] } : { t: 'pen', c: c | 0, w: PEN_W, pts: [] };
}

/** Add a point (x, y as fractions of the page width, p 0..1). False if it was too close to the last one. */
export function addPoint(s, x, y, p) {
  const qx = Math.round(x * Q), qy = Math.round(y * Q);
  const qp = Math.max(0, Math.min(255, Math.round((p == null ? 0.5 : p) * 255)));
  const n = s.pts.length;
  if (n >= 3) {
    const dx = qx - s.pts[n - 3], dy = qy - s.pts[n - 2];
    if (dx * dx + dy * dy < MIN_D * MIN_D) return false;
  }
  if (n >= MAX_PTS * 3) return false;
  s.pts.push(qx, qy, qp);
  return true;
}

/** Stroke width at pressure p (0..1), in thousandths of the page width. */
export function widthAt(s, p) {
  return s.t === 'hl' ? s.w : s.w * (0.35 + 0.9 * p);
}

function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l = dx * dx + dy * dy;
  let k = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
  k = Math.max(0, Math.min(1, k));
  const ex = ax + k * dx - px, ey = ay + k * dy - py;
  return ex * ex + ey * ey;
}

/** Does a circle at (x, y) of radius r (fractions of the page width) touch the stroke? */
export function hitStroke(s, x, y, r) {
  const px = x * Q, py = y * Q;
  const rr = r * Q + (s.w / 1000) * Q / 2;
  const r2 = rr * rr;
  const a = s.pts;
  if (a.length < 3) return false;
  if (a.length === 3) return (a[0] - px) ** 2 + (a[1] - py) ** 2 <= r2;
  for (let i = 3; i < a.length; i += 3) {
    if (segDist2(px, py, a[i - 3], a[i - 2], a[i], a[i + 1]) <= r2) return true;
  }
  return false;
}

/**
 * Rub a circle at (x, y), radius r (fractions of the page width), over a stroke.
 * null: nothing touched. Otherwise the pieces left (maybe none), each a new stroke.
 */
export function eraseArea(s, x, y, r) {
  const a = s.pts;
  if (a.length < 3) return null;
  const cx = x * Q, cy = y * Q;
  const R = r * Q + (s.w / 1000) * Q / 2;
  const R2 = R * R;
  const inside = (i) => (a[i] - cx) ** 2 + (a[i + 1] - cy) ** 2 <= R2;
  if (a.length === 3) return inside(0) ? [] : null;
  const pieces = [];
  let cur = null;
  let touched = false;
  const piece = (arr) => { if (arr && arr.length >= 6) pieces.push({ t: s.t, c: s.c, w: s.w, pts: arr }); };
  const push = (arr, px, py, pp) => {
    const n = arr.length;
    if (n >= 3 && arr[n - 3] === px && arr[n - 2] === py) return;
    arr.push(px, py, pp);
  };
  const lerp = (i, t) => [
    Math.round(a[i - 3] + t * (a[i] - a[i - 3])),
    Math.round(a[i - 2] + t * (a[i + 1] - a[i - 2])),
    Math.round(a[i - 1] + t * (a[i + 2] - a[i - 1])),
  ];
  if (inside(0)) touched = true; else cur = [a[0], a[1], a[2]];
  for (let i = 3; i < a.length; i += 3) {
    const inA = inside(i - 3), inB = inside(i);
    if (inA || inB) touched = true;
    const dx = a[i] - a[i - 3], dy = a[i + 1] - a[i - 2];
    const ex = a[i - 3] - cx, ey = a[i - 2] - cy;
    const qa = dx * dx + dy * dy, qb = 2 * (dx * ex + dy * ey), qc = ex * ex + ey * ey - R2;
    const disc = qb * qb - 4 * qa * qc;
    let t1 = 0, t2 = 1;
    if (qa > 0 && disc >= 0) {
      const sq = Math.sqrt(disc);
      t1 = (-qb - sq) / (2 * qa);
      t2 = (-qb + sq) / (2 * qa);
    }
    const clamp = (t) => Math.max(0, Math.min(1, t));
    if (!inA && !inB) {
      if (qa > 0 && disc >= 0 && t1 > 0 && t1 < 1 && t2 > 0 && t2 < 1) {
        touched = true;
        if (cur) { push(cur, ...lerp(i, t1)); piece(cur); }
        cur = [];
        push(cur, ...lerp(i, t2));
      }
      if (cur) push(cur, a[i], a[i + 1], a[i + 2]);
    } else if (!inA && inB) {
      if (cur) { push(cur, ...lerp(i, clamp(t1))); piece(cur); }
      cur = null;
    } else if (inA && !inB) {
      cur = [];
      push(cur, ...lerp(i, clamp(t2)));
      push(cur, a[i], a[i + 1], a[i + 2]);
    }
  }
  piece(cur);
  return touched ? pieces : null;
}

/** Draw one stroke. scalePx: the canvas's pixels across the page width. */
export function drawStroke(ctx, s, scalePx) {
  const a = s.pts;
  if (a.length < 3) return;
  const k = scalePx / Q;
  const wpx = (p) => Math.max(0.6, (widthAt(s, p / 255) / 1000) * scalePx);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (s.t === 'hl') {
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = HL_COLOR;
    ctx.lineWidth = wpx(128);
    ctx.beginPath();
    ctx.moveTo(a[0] * k, a[1] * k);
    if (a.length === 3) ctx.lineTo(a[0] * k + 0.01, a[1] * k);
    for (let i = 3; i < a.length; i += 3) ctx.lineTo(a[i] * k, a[i + 1] * k);
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.strokeStyle = ctx.fillStyle = COLORS[s.c] || COLORS[0];
  if (a.length === 3) {
    ctx.beginPath();
    ctx.arc(a[0] * k, a[1] * k, wpx(a[2]) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  // Quadratic midpoint smoothing: each piece runs from one midpoint to the
  // next, bent through the point between them, at that point's pressure.
  let mx = a[0] * k, my = a[1] * k;
  for (let i = 3; i < a.length; i += 3) {
    const cx = a[i - 3] * k, cy = a[i - 2] * k;
    const last = i + 3 >= a.length;
    const nx = last ? a[i] * k : (a[i - 3] + a[i]) / 2 * k;
    const ny = last ? a[i + 1] * k : (a[i - 2] + a[i + 1]) / 2 * k;
    ctx.lineWidth = wpx((a[i - 1] + a[i + 2]) / 2);
    ctx.beginPath();
    ctx.moveTo(mx, my);
    if (i === 3) ctx.lineTo(nx, ny); else ctx.quadraticCurveTo(cx, cy, nx, ny);
    ctx.stroke();
    mx = nx; my = ny;
  }
  if (a.length > 6) {   // the tail past the last midpoint
    const n = a.length;
    ctx.lineWidth = wpx(a[n - 1]);
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(a[n - 3] * k, a[n - 2] * k);
    ctx.stroke();
  }
  ctx.restore();
}

const okStroke = (s) => s && (s.t === 'pen' || s.t === 'hl') && Array.isArray(s.pts) && s.pts.length >= 3 && s.pts.length % 3 === 0
  && s.pts.every((n) => Number.isInteger(n));

export function encode(state) {
  const pages = {};
  for (const [n, list] of Object.entries((state && state.pages) || {})) {
    const keep = (list || []).filter(okStroke).map((s) => ({ t: s.t, c: s.c | 0, w: +s.w || (s.t === 'hl' ? HL_W : PEN_W), pts: s.pts }));
    if (keep.length) pages[n] = keep;
  }
  return JSON.stringify({ v: 1, at: (state && state.at) || 0, pages });
}

/** Parse saved ink; anything broken is dropped, never thrown. */
export function decode(json) {
  let o = json;
  if (typeof json === 'string') { try { o = JSON.parse(json); } catch (e) { return empty(); } }
  if (!o || typeof o !== 'object' || o.v !== 1) return empty();
  const out = empty();
  out.at = +o.at || 0;
  for (const [n, list] of Object.entries(o.pages || {})) {
    if (!/^\d+$/.test(n) || !Array.isArray(list)) continue;
    const keep = list.filter(okStroke).map((s) => ({ t: s.t, c: s.c | 0, w: +s.w || (s.t === 'hl' ? HL_W : PEN_W), pts: s.pts.slice() }));
    if (keep.length) out.pages[n] = keep;
  }
  return out;
}

/** Undo and redo of { op:'add'|'erase', page, strokes, added? } (added: the pieces an area erase left), at most `cap` steps back. */
export class History {
  constructor(cap = 100) { this.cap = cap; this.done = []; this.undone = []; }
  push(entry) {
    this.done.push(entry);
    if (this.done.length > this.cap) this.done.shift();
    this.undone.length = 0;
  }
  get canUndo() { return this.done.length > 0; }
  get canRedo() { return this.undone.length > 0; }
  /** Reverse the last step on `state`; returns its page, or 0. */
  undo(state) {
    const e = this.done.pop();
    if (!e) return 0;
    apply(state, e, true);
    this.undone.push(e);
    return e.page;
  }
  redo(state) {
    const e = this.undone.pop();
    if (!e) return 0;
    apply(state, e, false);
    this.done.push(e);
    return e.page;
  }
  /** Undo `entry` if it is the last step, without offering a redo; returns its page, or 0. */
  retract(state, entry) {
    if (!entry || this.done[this.done.length - 1] !== entry) return 0;
    this.done.pop();
    apply(state, entry, true);
    return entry.page;
  }
  clear() { this.done.length = 0; this.undone.length = 0; }
}

function apply(state, e, reverse) {
  const add = (e.op === 'add') !== reverse;
  const list = state.pages[e.page] || (state.pages[e.page] = []);
  if (e.op === 'erase' && e.added) {
    // An area erase: the strokes it cut go out and their pieces come in (and back).
    const out = reverse ? e.added : e.strokes, inn = reverse ? e.strokes : e.added;
    state.pages[e.page] = list.filter((s) => !out.includes(s)).concat(inn);
  } else if (add) list.push(...e.strokes);
  else state.pages[e.page] = list.filter((s) => !e.strokes.includes(s));
  if (!state.pages[e.page].length) delete state.pages[e.page];
}

export default { Q, COLORS, HL_COLOR, empty, newStroke, addPoint, widthAt, hitStroke, eraseArea, drawStroke, encode, decode, History };
