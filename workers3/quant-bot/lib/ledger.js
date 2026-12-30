// The one fill ledger (Helios audit 2026-12-22, finding 1). A broker position can be gone before its closing fill reaches
// Helios: syncIntents marks the row 'closed' (broker-flat), but the trade is only ACCOUNTING-FINAL once its fills balance.
// Every reader of bot_fills that grades a trade (lib/lifecycle.js tradesOf, paperDetail, getTrades; lib/live-review.js
// tradesOf) goes through settle() here, so an opening fill alone can never read as a whole-position loss (long) or gain
// (short), and a missing, split, duplicated or out-of-order exit cannot be graded until it balances.
//
//   settle(rows)    rows of { client_id, side, entry_price, stop (the opening stop), status, fside, qty, price, ts }
//                   → Map client_id → { id, side, entry, stop, opened, closedQty, cash, openCost, at, first, fills,
//                                       status, final, pending, why }
//   final           closed, opened > 0, closing shares == opening shares, every price and quantity valid
//   pending         closed (broker-flat) but not final: excluded from P&L, R, grades, readiness, ramps and reviews
// Lock in profit (lib/lock.js, 2026-12-29): a trade Tony sold and bought back is still ONE trade. Its cash and its balance
// count every fill; its size and average entry only the first position (`size`, `sizeCost`), so R is on the first risk and not
// halved by shares bought twice. Rows carry `locks` (order_body.locks) for that.
const EPS = 1e-6;
/** SQL for a row's `locks`, on the order table `o`. */
export const LOCKS_SQL = "json_extract(o.order_body, '$.locks') AS locks";
const lockList = (locks) => { if (Array.isArray(locks)) return locks; try { return locks ? JSON.parse(locks) : []; } catch (e) { return []; } };
/** Was an opening fill at `ts` a lock's buy-back, not the entry? */
export const isRebuy = (locks, ts) => { const from = Number(lockList(locks)[0]?.from); return from > 0 && Number(ts) >= from; };
/** A gap this old no longer holds a review (lib/lifecycle.js review, lib/live-review.js); it stays quarantined. */
export const LEDGER_HOLD_DAYS = 30;

export function settle(rows) {
  const by = new Map();
  for (const r of rows) {
    const t = by.get(r.client_id) || { id: r.client_id, side: r.side, entry: Number(r.entry_price), stop: Number(r.stop), status: r.status,
      opened: 0, size: 0, sizeCost: 0, closedQty: 0, cash: 0, openCost: 0, at: 0, first: Infinity, fills: 0, bad: 0 };
    const qty = Number(r.qty), price = Number(r.price);
    if (!(qty > 0) || !(price > 0) || !['buy', 'sell'].includes(r.fside)) { t.bad++; by.set(r.client_id, t); continue; }
    const opens = (r.side === 'long') === (r.fside === 'buy');
    if (opens) { t.opened += qty; t.openCost += qty * price; if (!isRebuy(r.locks, r.ts)) { t.size += qty; t.sizeCost += qty * price; } } else t.closedQty += qty;
    t.cash += (r.fside === 'sell' ? 1 : -1) * qty * price;
    t.at = Math.max(t.at, Number(r.ts) || 0);
    t.first = Math.min(t.first, Number(r.ts) || 0);
    t.fills++;
    by.set(r.client_id, t);
  }
  for (const t of by.values()) {
    const closed = t.status === 'closed';
    const balanced = t.opened > EPS && Math.abs(t.closedQty - t.opened) <= EPS && !t.bad;
    t.final = closed && balanced;
    t.pending = closed && !balanced;
    t.why = !t.pending ? null : !(t.opened > EPS) ? 'no opening fill recorded'
      : t.bad ? 'a fill with an invalid price or quantity'
      : t.closedQty < t.opened ? `${round(t.opened - t.closedQty)} of ${round(t.opened)} shares have no closing fill yet`
      : `${round(t.closedQty - t.opened)} more shares closed than opened (a duplicated fill)`;
    if (!Number.isFinite(t.first)) t.first = 0;
  }
  return by;
}

const round = (x) => Math.round(x * 1e4) / 1e4;

/** R against the opening risk, only for a final trade (null otherwise). */
export function rOf(t) {
  if (!t.final) return null;
  const risk = Math.abs(t.entry - t.stop) * t.size;
  return risk > 0 ? t.cash / risk : null;
}

/** The SQL a closed-but-unbalanced trade is found by (repairFills, books, /ledger): fills that do not net to zero shares. */
export const UNBALANCED_HAVING = "COUNT(f.id) = 0 OR ABS(COALESCE(SUM(CASE f.side WHEN 'buy' THEN f.qty ELSE -f.qty END), 0)) > 0.000001";

/** The closed trades still waiting on fills, per strategy version (the lifecycle and Live (mock) reviews hold on these). */
export async function pendingByVersion(db, from = 0) {
  const { results } = await db.prepare(
    "SELECT o.strategy, o.version, o.client_id, o.requested FROM bot_order_intents o LEFT JOIN bot_fills f ON f.client_id = o.client_id " +
    "WHERE o.status = 'closed' AND o.opened IS NOT NULL AND o.requested >= ? GROUP BY o.client_id HAVING " + UNBALANCED_HAVING).bind(Number(from) || 0).all();
  const out = new Map();
  for (const r of results || []) {
    const k = r.strategy + ':' + r.version;
    out.set(k, (out.get(k) || []).concat({ id: r.client_id, requested: r.requested }));
  }
  return out;
}
