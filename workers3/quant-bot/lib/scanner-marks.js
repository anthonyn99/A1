// Batch 16 HR7: what Helios did with each Scanner signal, so a signal on the Scanner shows it and why (A1-Priv
// docs/TradeHub/helios-refine-6.md §8). Read from what is already stored: the lanes' orders and their skip lines.
//   GET /scanner/marks?days=5 → { marks: [{ symbol, at, did, why }], book }   at = the signal's bar, as its `at`
//     did: 'in' (holding), 'closed' (traded and finished), 'waiting' (order working), 'unfilled', 'skipped'
//     book (2026-12-31): Helios's risk book, for the size on the Scanner's cards (A1-Priv TradeHub/core/scan-size.js).
// The marks are held a minute per isolate; the book is read each time (a few rows), so a changed limit shows at once.
import { json } from './lab.js';
import { nyClock } from '../core/clock.js';
import { readBotState, readSettings } from './state.js';
import { riskPctOf } from '../core/live-signal.js';

const DAY_MS = 86_400_000, TTL = 60_000;
const DID = { reserved: 'waiting', working: 'waiting', held: 'in', closing: 'in', closed: 'closed' };
let held = null;
/** Tests: forget the held answer. */
export const _dropMarks = () => { held = null; };

/** Orders and skip lines → one mark per signal; an order outranks a skip, a later line an earlier one. */
export function marksOf(orders = [], skips = []) {
  const out = new Map(), key = (symbol, at) => symbol + '|' + at;
  for (const e of skips) if (e.symbol && e.bar_time) out.set(key(e.symbol, e.bar_time), { symbol: e.symbol, at: e.bar_time, did: 'skipped', why: e.why });
  for (const o of orders) {
    const did = DID[o.status] || 'unfilled', was = out.get(key(o.symbol, o.bar_time));
    if (was && was.did !== 'skipped' && did === 'unfilled') continue;   // another lane's order did fill
    out.set(key(o.symbol, o.bar_time), { symbol: o.symbol, at: o.bar_time, did, why: did === 'unfilled' && was ? was.why : null });
  }
  return [...out.values()];
}

/** Tony's limits as stored, what is open or on its way, today's result, and each Scanner lane's own risk. */
export async function bookOf(db) {
  const [{ settings }, status, lanes] = await Promise.all([readSettings(db), readBotState(db), db.prepare(
    "SELECT s.id, s.stage, s.spec, l.conviction, l.size_x FROM strategies s LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version WHERE s.id LIKE 'scanner-%' AND s.stage IN ('paper','active','paused') ORDER BY s.id, s.version DESC").all()]);
  const slim = ({ sym, side, qty, price, stop, style, strategy }) => ({ sym, side, qty, price, stop, style, strategy }), seen = new Set();
  return { limits: settings.limits, mode: settings.mode, paused: !!settings.paused || (!!status.pauseDay && status.pauseDay === nyClock(Date.now()).date), halted: status.halted || null, dayPnl: status.date === nyClock(Date.now()).date ? Number(status.dayPnl) || 0 : 0,
    equity: status.equity ?? null, peak: status.peak ?? null, positions: [...(status.positions || []), ...(status.pending || [])].map(slim),
    lanes: lanes.results.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => {
      const spec = JSON.parse(r.spec), want = spec.scanner || {};
      return { id: r.id, stage: r.stage, verdicts: want.verdicts || [], horizon: want.horizon, riskPct: riskPctOf(spec, Number(r.conviction) || 0),
        sizeX: Number(r.size_x) > 0 && Number(r.size_x) < 1 ? Number(r.size_x) : 1, maxPositions: spec.maxPositions };
    }) };
}

export async function getMarks({ DB: db }, url, now = Date.now()) {
  const days = Math.max(1, Math.min(10, Number(url.searchParams.get('days')) || 5));
  if (!held || held.days !== days || now - held.at > TTL) {
    const since = now - days * DAY_MS;
    const [orders, skips] = await db.batch([
      db.prepare("SELECT symbol, bar_time, status FROM bot_order_intents WHERE requested >= ? AND strategy LIKE 'scanner-%' ORDER BY requested").bind(since),
      db.prepare("SELECT symbol, bar_time, why FROM bot_events WHERE day >= ? AND kind = 'skip' AND strategy LIKE 'scanner-%' AND bar_time IS NOT NULL ORDER BY id").bind(nyClock(since).date),
    ]);
    held = { at: now, days, marks: marksOf(orders.results, skips.results) };
  }
  const book = await bookOf(db).catch((e) => { console.warn('Helios book for the Scanner:', e.message); return null; });
  return json({ ok: true, at: held.at, marks: held.marks, ...(book ? { book } : {}) });
}
