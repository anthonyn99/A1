// COPY of A1-Priv TradeHub/core/overlap.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Are Helios's holdings the same bet? (Batch 22 HE5, docs/TradeHub/helios-evidence.md §3). Pure; the PC builds the table once
// a session and sends it to quant-bot (/overlap); the page and Iris read it. The rule (overlapRule) failed its test on
// 2026-12-28 (docs/TradeHub/overlap-study.json), so no order reads this file: it only says how alike the holdings are.
//
//   table = { day, days, syms: [SYM], beta: [x], sd: [daily], corr: [whole hundredths, the upper triangle row by row; null = unknown] }
//   positions = [{ sym, side: 'long' | 'short', qty, price, style }]
import { dailyDate } from './earnings-facts.js';

export const DAYS = 60, MIN_SHARED = 40, MAX_SYMS = 60;
/** The rule: from HALF_AT a new swing or invest trade is half size, from REFUSE_AT it is refused. */
export const HALF_AT = 0.6, REFUSE_AT = 0.8;
/** The market move the page speaks of. */
export const DROP = 0.05;
/** A table older than this many days is not used (the longest weekend is four). */
export const TABLE_DAYS = 6;
const fin = Number.isFinite, round = (x, k) => Math.round(x * k) / k;

/** Two return lists of equal length (null = no bar) → { rho, beta (of a on b), n } over the days both have, or null. */
export function pairOf(a, b) {
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i], y = b[i]; if (x == null || y == null) continue; n++; sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y; }
  if (n < MIN_SHARED) return null;
  const va = saa - sa * sa / n, vb = sbb - sb * sb / n, c = sab - sa * sb / n;
  return va > 0 && vb > 0 ? { rho: c / Math.sqrt(va * vb), beta: c / vb, n } : null;
}

/** Aligned daily returns { SYM: [r | null] } and the market's → the table. */
export function tableFrom(rets, market, day) {
  const syms = Object.keys(rets).sort().slice(0, MAX_SYMS), beta = [], sd = [], corr = [];
  syms.forEach((s, i) => {
    const m = pairOf(rets[s], market), r = rets[s].filter(fin), mean = r.reduce((x, y) => x + y, 0) / (r.length || 1);
    beta.push(m ? round(m.beta, 100) : null);
    sd.push(r.length >= MIN_SHARED ? round(Math.sqrt(r.reduce((x, y) => x + (y - mean) ** 2, 0) / (r.length - 1)), 1e5) : null);
    for (let j = i + 1; j < syms.length; j++) { const p = pairOf(rets[s], rets[syms[j]]); corr.push(p ? Math.round(p.rho * 100) : null); }
  });
  return { day, days: market.length, syms, beta, sd, corr };
}

/** The table from daily bars: `bars` { SYM: Bar[] }, `market` SPY's, as of its last bar (or the last one up to `asOf`). */
export function overlapTable(bars, market, { asOf = null, days = DAYS } = {}) {
  const m = (market || []).filter((b) => !asOf || dailyDate(b.t) <= asOf).slice(-(days + 1));
  if (m.length < MIN_SHARED + 1) return null;
  const at = m.map((b) => dailyDate(b.t));
  const retsOf = (list) => { const c = new Map(list.slice(-(days + 400)).map((b) => [dailyDate(b.t), b.c])); return at.slice(1).map((d, i) => { const a = c.get(at[i]), b = c.get(d); return a > 0 && b > 0 ? b / a - 1 : null; }); };
  return tableFrom(Object.fromEntries(Object.entries(bars).filter(([, l]) => l && l.length).map(([s, l]) => [s, retsOf(l)])), retsOf(m), at.at(-1));
}

/** Is this a table? (The bot checks what it is sent.) → '' or why not. */
export function tableFault(t) {
  if (!t || typeof t !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(t.day || '')) return 'no day';
  const n = Array.isArray(t.syms) ? t.syms.length : -1;
  if (n < 0 || n > MAX_SYMS || !t.syms.every((s) => /^[A-Z][A-Z0-9.-]{0,9}$/.test(s)) || new Set(t.syms).size !== n) return 'bad symbols';
  const ok = (l, len, lo, hi) => Array.isArray(l) && l.length === len && l.every((x) => x === null || (fin(x) && x >= lo && x <= hi));
  if (!ok(t.beta, n, -20, 20) || !ok(t.sd, n, 0, 5) || !ok(t.corr, n * (n - 1) / 2, -100, 100)) return 'bad numbers';
  return '';
}
/** Old, missing or broken → why it cannot be used, else ''. */
export function tableStale(t, today) {
  if (!t) return 'no table';
  const age = (Date.parse(today) - Date.parse(t.day)) / 86_400_000;
  return age > TABLE_DAYS ? `the table is from ${t.day}` : '';
}

/** How closely two stocks move (-1 to 1), or null. */
export function corrOf(t, a, b) {
  let i = t.syms.indexOf(a), j = t.syms.indexOf(b);
  if (i < 0 || j < 0) return null;
  if (i === j) return 1;
  if (i > j) [i, j] = [j, i];
  const v = t.corr[i * t.syms.length - i * (i + 1) / 2 + (j - i - 1)];
  return v == null ? null : v / 100;
}
const signed = (p) => (p.side === 'short' ? -1 : 1) * Math.abs(p.qty) * p.price;
const sdOf = (t, s) => { const i = t.syms.indexOf(s); return i < 0 ? null : t.sd[i]; };
/** Positions the table can weigh → [{ sym, w (signed dollars of one day's move) }]. */
const weighed = (positions, t) => positions.map((p) => ({ sym: p.sym, w: signed(p) * (sdOf(t, p.sym) ?? NaN) })).filter((x) => fin(x.w) && x.w !== 0);
const varOf = (list, t) => { let v = 0; for (const a of list) for (const b of list) v += a.w * b.w * (a === b ? 1 : corrOf(t, a.sym, b.sym) ?? 0); return Math.max(0, v); };

/** Only what is carried overnight can be the same bet as a swing or invest trade. */
export const carried = (positions) => (positions || []).filter((p) => p.style === 'swing' || p.style === 'invest');

/** How closely a new trade moves with the carried positions as one book → { rho, most: { sym, rho } } or null (unknown). */
export function overlapOf(o, positions, t) {
  if (!t || sdOf(t, o.sym) == null) return null;
  const held = weighed(carried(positions).filter((p) => p.sym !== o.sym), t), v = varOf(held, t), side = o.side === 'short' ? -1 : 1;
  if (!(v > 0)) return null;
  let c = 0, most = null;
  for (const h of held) {
    const r = corrOf(t, o.sym, h.sym);
    if (r == null) continue;
    c += h.w * r;
    const same = r * side * Math.sign(h.w);
    if (!most || same > most.rho) most = { sym: h.sym, rho: same };
  }
  return most ? { rho: Math.max(-1, Math.min(1, side * c / Math.sqrt(v))), most } : null;
}
/** What the rule does to a new trade → { x: 1 | 0.5 | 0, why }. Only swing and invest; unknown changes nothing. */
export function overlapRule(o, positions, t) {
  if (o.style !== 'swing' && o.style !== 'invest') return { x: 1, why: '' };
  const v = overlapOf(o, positions, t);
  if (!v || v.rho < HALF_AT) return { x: 1, why: '' };
  const words = `${o.sym} moves with the positions already held (${Math.round(v.rho * 100)}% alike, most with ${v.most.sym})`;
  return v.rho >= REFUSE_AT ? { x: 0, why: words + ': the same bet twice' } : { x: 0.5, why: words + ': half size' };
}

/** What the open positions would lose or make if the market fell DROP → { usd, unknown: [SYM] } (by each one's beta). */
export function marketDrop(positions, t, drop = DROP) {
  let usd = 0; const unknown = [];
  for (const p of (positions || []).filter((x) => x.price > 0)) { const i = t ? t.syms.indexOf(p.sym) : -1, b = i < 0 ? null : t.beta[i]; if (b == null) unknown.push(p.sym); else usd -= signed(p) * b * drop; }
  return { usd: round(usd, 100), unknown };
}
/** The held pairs that are the same bet, closest first → [{ a, b, rho }] (a long and a short of a like pair cancel out). */
export function alikePairs(positions, t, min = HALF_AT) {
  const out = [], l = positions || [];
  if (t) for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) { const r = corrOf(t, l[i].sym, l[j].sym); if (r != null && l[i].sym !== l[j].sym) { const same = r * Math.sign(signed(l[i])) * Math.sign(signed(l[j])); if (same >= min) out.push({ a: l[i].sym, b: l[j].sym, rho: same }); } }
  return out.sort((x, y) => y.rho - x.rho);
}
