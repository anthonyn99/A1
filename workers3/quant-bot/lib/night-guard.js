// Batch 5 D9 (A1-Priv docs/TradeHub/quant-desk.md, moved from D2/D5): the overnight mental stop. In the overnight session
// (21:00 to 04:00 New York) the broker takes no stop order, so a position of a strategy Tony allowed to trade overnight
// (strategy_approvals, his "Allow extended hours" switch) has nothing working under it. Every 5 minutes of that session
// the bot looks at those positions only; when the last price is through the position's stop it places a limit exit
// (extended hours, DAY: Alpaca's overnight order, D2's probe), marks the position closing and journals why.
// 2026-12-14: one book a call, paper's or Live (mock)'s (lib/live.js liveEnv: approvals stay in the main D1, env.CONTEXT_DB).
// It sells what the account really holds, never the size that was ordered. An exit the price has run past is priced again;
// one that has not filled by the open is closed at market by the first regular check (lib/orders.js nightDue).
// Prices: the free SIP minute bars, which run about 16 minutes late (D2 probe: the IEX quote overnight is far too wide to
// price from). A late price is the honest limit of a free feed; the guard says so in its reason.
// Cost: one D1 read a run while the session is on when nothing is approved, one more to find the positions; Alpaca is read
// only when such a position exists. Nothing runs in any other session.
import { sessionAt } from '../core/clock.js';
import { SIP_DELAY } from './alpaca.js';
import { WORKING, cancelsSettled, legs, nightDue } from './orders.js';
import { settleSplits } from './splits.js';
import { logEvent, readBotState, readSettings } from './state.js';

const r2 = (x) => Math.round(x * 100) / 100;
const SLOT = 30 * 60_000;
/** A newest bar older than this behind the check's end means the position is watched blind (audit finding 9). */
export const BLIND_MS = 20 * 60_000;
export const BUFFER = 0.005;   // the exit limit sits 0.5% through the last price, so a thin book still fills it

/** The strategies Tony allowed to trade overnight (the main D1). */
async function approvedIds(db) {
  const { results } = await db.prepare("SELECT id FROM strategy_approvals WHERE sessions LIKE '%\"overnight\"%'").all();
  return new Set((results || []).map((r) => r.id));
}

/** A book's rows that may hold shares of those strategies: an entry may have filled after the day's last check, so a
 *  working one counts (the account says whether shares are there). A closing one counts only while its exit is the guard's. */
async function nightRows(db, ids) {
  const { results } = await db.prepare("SELECT * FROM bot_order_intents WHERE status IN ('working','held','closing')").all();
  return (results || []).filter((r) => ids.has(r.strategy) && (r.status !== 'closing' || nightDue(r)));
}

/** Is `price` through the stop of `row`? (a long's stop under it, a short's above it). */
export const breached = (row, price) => Number.isFinite(price) && Number(row.stop) > 0 && (row.side === 'short' ? price >= Number(row.stop) : price <= Number(row.stop));

const nightId = (row) => row.client_id.slice(0, 100) + '-night';
/** The limit exit for `qty` shares of `row` at last price `price` (Alpaca's order body). */
export function exitOrder(row, price, qty, at) {
  const sell = row.side !== 'short';
  return { symbol: row.symbol, qty: String(qty), side: sell ? 'sell' : 'buy', type: 'limit', time_in_force: 'day', extended_hours: true,
    limit_price: r2(sell ? price * (1 - BUFFER) : price * (1 + BUFFER)).toFixed(2), client_order_id: nightId(row) + '-' + Math.floor(at / 60_000) };
}

/** The exit of one position through its stop → true when an order went in. Throws what Alpaca could not do; the row then
 *  carries its night mark, so the next run tries again and the open closes it at the latest. */
async function exitRow(db, broker, row, last, at, orders) {
  const mine = orders.filter((o) => o.symbol === row.symbol && WORKING.has(o.status));
  const h = row.order_body ? JSON.parse(row.order_body) : {};
  const night = h.night = h.night || { at, ids: [] };
  const keep = (o) => {
    if (!night.ids.includes(o.id)) night.ids.push(o.id);
    h.legs = [...(h.legs || []).filter((x) => x.id !== o.id), o];
    return db.prepare("UPDATE bot_order_intents SET status = 'closing', close_id = ?, order_body = ? WHERE client_id = ?").bind(o.id, JSON.stringify(h), row.client_id).run();
  };
  // An exit still working at a price the market has not run past is left alone (and taken as this row's, if the answer to
  // the run that sent it was lost).
  const resting = mine.find((o) => String(o.client_order_id || '').startsWith(nightId(row)) && o.status !== 'pending_cancel');
  if (resting && (row.side === 'short' ? Number(resting.limit_price) >= last : Number(resting.limit_price) <= last)) {
    if (row.close_id !== resting.id) await keep(resting);
    return false;
  }
  // Marked before anything is canceled: from here the resting stop may be gone.
  await db.prepare('UPDATE bot_order_intents SET order_body = ? WHERE client_id = ?').bind(JSON.stringify(h), row.client_id).run();
  // Everything open in the symbol goes first: the resting stop and target hold the shares, the unfilled rest of an entry
  // would buy more, and an old exit is priced behind the market.
  const open = mine.flatMap(legs).filter((o) => WORKING.has(o.status));
  for (const o of open) {
    if (o.status === 'pending_cancel') continue;
    try { await broker.cancel(o.id); } catch (e) { if (![404, 422].includes(e.status)) throw e; }   // a bracket's sibling goes with the first
  }
  if (open.length && !await cancelsSettled(broker, open)) throw new Error('Alpaca has not confirmed canceling its resting orders yet');
  const position = await broker.position(row.symbol), qty = position && position.side === row.side ? Math.abs(Number(position.qty)) : 0;
  if (!(qty > 0)) return false;   // it went while the orders were coming off; the next regular check closes the row
  const body = exitOrder(row, last, qty, at), again = night.ids.length > 0;
  let placed;
  try { placed = await broker.submit(body); }
  catch (e) {
    placed = await broker.orderByClient(body.client_order_id).catch(() => null);   // sent, but the answer was lost
    if (!placed) throw e;
  }
  if (!placed?.id) throw new Error('Alpaca did not return the exit order ID');
  await keep(placed);
  await logEvent(db, { key: 'night-stop-' + placed.id, ts: at, kind: 'exit', strategy: row.strategy, version: row.version, symbol: row.symbol, side: row.side,
    why: `Overnight mental stop: the last price $${last.toFixed(2)} (free SIP data, about 16 minutes late) is ${again ? 'past the last exit\'s limit' : breached(row, last) ? `through the stop $${Number(row.stop).toFixed(2)}` : `back from the stop $${Number(row.stop).toFixed(2)} it went through earlier tonight, which is off`}, and the broker holds no stop overnight, so a limit exit for ${qty} ${qty === 1 ? 'share' : 'shares'} went in at $${body.limit_price}` });
  return true;
}

/** One run on one book → { approved, acted, checked, error? } or null when it is not the overnight session. Never throws.
 *  `makeBroker(settings)` is called only when a position has to be looked at. */
export async function nightGuard(env, at, makeBroker) {
  if (sessionAt(at) !== 'overnight') return null;
  const db = env.DB, main = env.CONTEXT_DB || db, out = { acted: 0, checked: 0 }, failed = [];
  const note = (key, extra) => logEvent(db, { key: key + '-' + Math.floor(at / SLOT), ts: at, kind: 'guard', ...extra }).catch(() => null);
  try {
    const ids = await approvedIds(main);
    out.approved = ids.size;
    if (!ids.size) return out;
    const rows = await nightRows(db, ids);
    if (!rows.length) return out;
    // Off, or a kill still closing everything: the regular check would not follow an exit up, so none is started.
    const [{ settings }, state, over] = await Promise.all([readSettings(db), readBotState(db), main === db ? null : readSettings(main)]);
    if (settings.mode !== 'paper' || state.killPending || (over && over.settings.mode !== 'paper')) return out;
    const broker = makeBroker(settings), positions = new Map((await broker.positions()).map((p) => [p.symbol, p]));
    // A split's new prices start at 8 PM: the stop is read on the same shares as the price, or not at all (lib/splits.js).
    const { waiting } = await settleSplits(db, broker, rows, [...positions.values()], at, { refit: false });
    const held = rows.filter((r) => positions.get(r.symbol)?.side === r.side && !waiting.has(r.client_id));
    out.checked = held.length;
    if (!held.length) return out;
    const end = at - SIP_DELAY, symbols = [...new Set(held.map((r) => r.symbol))], bars = {};
    for (let i = 0; i < symbols.length; i += 40) Object.assign(bars, await broker.bars(symbols.slice(i, i + 40), '1m', end - 45 * 60_000, end, 'sip'));
    // Audit 2026-12-22 (finding 9): a held position with no usable bar (none in the window, or the newest over BLIND_MS
    // behind the check's end) is watched blind; that is said once a night per position, never left as "no action".
    const seen = held.map((row) => { const b = bars[row.symbol]?.at(-1); return { row, last: Number(b?.[4] ?? NaN), t: Number(b?.[0]) || 0 }; });
    for (const { row, t } of seen.filter((x) => !(x.last > 0) || end - x.t > BLIND_MS)) {
      out.blind = (out.blind || 0) + 1;
      await logEvent(db, { key: 'night-blind-' + row.client_id + '-' + Math.floor(at / (6 * 3_600_000)), ts: at, kind: 'guard', symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
        why: t ? `Overnight, the newest price for ${row.symbol} is ${Math.round((end - t) / 60_000)} minutes older than the check, so its mental stop at $${Number(row.stop).toFixed(2)} is watched on old data; it is closed at the open at the latest if the stop was passed`
          : `Overnight, no price came back for ${row.symbol}, so its mental stop at $${Number(row.stop).toFixed(2)} cannot be checked until a bar arrives; it is closed at the open at the latest if the stop was passed` }).catch(() => null);
    }
    const due = seen.filter(({ row, last }) => breached(row, last) || (nightDue(row) && last > 0));
    if (!due.length) return out;
    const orders = await broker.orders();
    for (const { row, last } of due) {
      try { if (await exitRow(db, broker, row, last, at, orders)) out.acted++; }
      catch (e) {
        failed.push(row.symbol + ': ' + e.message);
        await note('night-error-' + row.client_id, { symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
          why: `Through the stop $${Number(row.stop).toFixed(2)} overnight, but the exit could not go in: ${e.message}. It is tried again in 5 minutes, and closed at the open at the latest.` });
      }
    }
  } catch (e) {
    failed.push(e.message);
    await note('night-error', { why: 'The overnight stop check could not run: ' + e.message });
  }
  return failed.length ? { ...out, error: failed.join('; ') } : out;
}
