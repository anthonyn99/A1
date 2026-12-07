// Batch 5 D9 (A1-Priv docs/TradeHub/quant-desk.md, moved from D2/D5): the overnight mental stop. In the overnight session
// (20:00 to 04:00 New York) the broker takes no stop order, so a position of a strategy Tony allowed to trade overnight
// (strategy_approvals, his "Allow extended hours" switch) has nothing resting under it. Every 5 minutes of that session
// the bot looks at those positions only; when the last price is through the position's stop it places a limit exit
// (extended hours, DAY: Alpaca's overnight order, D2's probe), marks the position closing and journals why.
// Prices: the free SIP minute bars, which run about 16 minutes late (D2 probe: the IEX quote overnight is far too wide to
// price from). A late price is the honest limit of a free feed; the guard says so in its reason.
// Cost: one D1 read a run while the session is on (none when no approved position is open: the read is the check), one
// Alpaca bars read only when such a position exists. Nothing runs in any other session.
import { sessionAt } from '../core/clock.js';
import { SIP_DELAY } from './alpaca.js';
import { logEvent } from './state.js';

const r2 = (x) => Math.round(x * 100) / 100;
export const BUFFER = 0.005;   // the exit limit sits 0.5% through the last price, so a thin book still fills it

/** Open positions of strategies approved for overnight (whole rows of bot_order_intents). */
export async function nightRows(db) {
  const { results } = await db.prepare("SELECT o.* FROM bot_order_intents o JOIN strategy_approvals a ON a.id = o.strategy WHERE o.status IN ('working','held') AND o.qty > 0 AND a.sessions LIKE '%\"overnight\"%'").all();
  return results || [];
}

/** Is `price` through the stop of `row`? (a long's stop under it, a short's above it). */
export const breached = (row, price) => Number.isFinite(price) && Number.isFinite(Number(row.stop)) && (row.side === 'short' ? price >= Number(row.stop) : price <= Number(row.stop));

/** The limit exit for `row` at last price `price` (Alpaca's order body). */
export function exitOrder(row, price) {
  const sell = row.side !== 'short';
  return { symbol: row.symbol, qty: String(row.qty), side: sell ? 'sell' : 'buy', type: 'limit', time_in_force: 'day', extended_hours: true,
    limit_price: r2(sell ? price * (1 - BUFFER) : price * (1 + BUFFER)).toFixed(2), client_order_id: (row.client_id + '-night').slice(0, 128) };
}

/** One run → { acted, checked } or null when it is not the overnight session. Never throws. */
export async function nightGuard(env, at, broker) {
  if (sessionAt(at) !== 'overnight') return null;
  const db = env.DB;
  try {
    const rows = await nightRows(db);
    if (!rows.length) return { acted: 0, checked: 0 };
    const symbols = [...new Set(rows.map((r) => r.symbol))].slice(0, 40), end = at - SIP_DELAY;
    const bars = await broker.bars(symbols, '1m', end - 45 * 60_000, end, 'sip');
    let acted = 0;
    for (const row of rows) {
      const list = bars[row.symbol] || [], last = list.length ? Number(list[list.length - 1][4]) : NaN;
      if (!breached(row, last)) continue;
      const body = exitOrder(row, last);
      let placed;
      try { placed = await broker.submit(body); }
      catch (e) {
        // The resting stop holds the shares: take it off, then send the exit (the regular session's stop is what we replace).
        if (e.status !== 403 || !/available|held|qty|quantity/i.test(e.message)) throw e;
        const open = await broker.orders();
        const legs = open.flatMap((o) => [o, ...(o.legs || [])]).filter((o) => o.symbol === row.symbol && o.side === body.side && ['new', 'accepted', 'held', 'pending_new'].includes(o.status));
        for (const o of legs) await broker.cancel(o.id).catch(() => null);
        placed = await broker.submit(body);
      }
      if (!placed || !placed.id) continue;
      await db.prepare("UPDATE bot_order_intents SET status = 'closing', close_id = ? WHERE client_id = ?").bind(placed.id, row.client_id).run();
      await logEvent(db, { key: 'night-stop-' + row.client_id, ts: at, kind: 'exit', strategy: row.strategy, version: row.version, symbol: row.symbol, side: row.side, qty: row.qty, price: Number(body.limit_price),
        why: `Overnight mental stop: the last price $${last.toFixed(2)} (free SIP data, about 16 minutes late) is through the stop $${Number(row.stop).toFixed(2)}, and the broker holds no stop overnight, so a limit exit went in at $${body.limit_price}` });
      acted++;
    }
    return { acted, checked: rows.length };
  } catch (e) {
    await logEvent(db, { key: 'night-error-' + Math.floor(at / (30 * 60_000)), ts: at, kind: 'guard', why: 'The overnight stop check could not run: ' + e.message }).catch(() => null);
    return { acted: 0, checked: 0, error: e.message };
  }
}
