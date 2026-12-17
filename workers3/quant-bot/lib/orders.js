import { nyClock } from '../core/clock.js';
import { expectAt } from '../core/forecast.js';
import { scaleShares } from '../core/trail.js';
import { scaleShares as stepShares } from '../core/size-learn.js';
import { checkCandidate } from './evaluate.js';
import { logEvent, readBotState, readSettings } from './state.js';
import { earningsGuard } from './context.js';

const OPEN = "'reserved','working','held','closing'";
const ENDED = new Set(['canceled', 'expired', 'rejected', 'suspended', 'done_for_day']);
export const WORKING = new Set(['accepted', 'new', 'partially_filled', 'pending_new', 'held', 'pending_cancel', 'pending_replace']);
const ACTIVE = new Set(['accepted', 'new', 'partially_filled', 'pending_new', 'pending_replace']);
const OPEN_ACTION = { long: 'buy', short: 'sell' };
const CLOSE_ACTION = { long: 'sell', short: 'buy' };
const MIN = 60000;

export const clientId = (p) => ['nc', p.strategy, p.version, p.symbol, p.barTime].join('-');

function limitOrder(p, qty, id) {
  if (!(p.price >= 1) || !Number.isInteger(qty) || qty < 1 || !(p.stop > 0) ||
      (p.side === 'long' ? p.stop > p.price - 0.0099 || (p.target != null && p.target < p.price + 0.0099)
        : p.stop < p.price + 0.0099 || (p.target != null && p.target > p.price - 0.0099))) {
    throw new Error('The limit entry and protective orders need valid prices at least one cent apart');
  }
  return { symbol: p.symbol, qty: String(qty), side: OPEN_ACTION[p.side], position_intent: OPEN_ACTION[p.side] + '_to_open',
    type: 'limit', time_in_force: p.side === 'short' ? 'day' : 'gtc', client_order_id: id, limit_price: p.price.toFixed(2),
    order_class: p.target == null ? 'oto' : 'bracket', stop_loss: { stop_price: p.stop.toFixed(2) },
    ...(p.target == null ? {} : { take_profit: { limit_price: p.target.toFixed(2) } }) };
}

export async function liveIntents(db) {
  return (await db.prepare('SELECT * FROM bot_order_intents WHERE status IN (' + OPEN + ')').all()).results;
}

async function updateOrder(db, row, order) {
  const held = Number(order.filled_qty) > 0;
  const status = row.close_id ? 'closing' : held ? 'held' : ENDED.has(order.status) ? 'failed' : 'working';
  const prev = row.order_body ? JSON.parse(row.order_body) : {}, preceding = prev.legs || [];
  const legs = [...new Map([...preceding, ...(order.legs || [])].map((leg) => [leg.id, leg])).values()];
  await db.prepare("UPDATE bot_order_intents SET broker_id = ?, opened = COALESCE(opened, ?), order_body = ?, status = ? WHERE client_id = ?")
    .bind(order.id, held ? Date.parse(order.filled_at || order.updated_at) || row.requested : null, JSON.stringify({ ...order, legs, ...(prev.scaled ? { scaled: prev.scaled } : {}), ...(prev.closeWhy ? { closeWhy: prev.closeWhy } : {}), ...(prev.night ? { night: prev.night } : {}) }), status, row.client_id).run();
}

/** Batch 12 AQ4: the entry's forecast record (core/forecast.js expectAt) as JSON, or null for a row without one.
 *  2026-12-13: `check` (checkNote below) is what the pre-order check saw, kept beside the forecast, so a passed check can be
 *  told from one that could not run. No extra write: it rides in the same insert. */
export function expectJson(row, p, check = null) {
  const e = expectAt(row?.forecast || null, p, row?.spec?.timeframe || null);
  return e ? JSON.stringify({ ...e, ...(check ? { check } : {}), ...(p.today ? { today: p.today } : {}), ...(p.ctx ? { ctx: p.ctx } : {}) }) : null;
}

export async function submitEntry(db, broker, p, row, qty, now, check = null) {
  const id = clientId(p), order = limitOrder(p, qty, id);
  const add = await db.prepare(
    "INSERT OR IGNORE INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,thesis,spec,stop0,expect) " +
    "SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'reserved',?,?,?,?,? WHERE EXISTS (SELECT 1 FROM bot_state WHERE id = 1 AND halted IS NULL AND kill_pending = 0) AND EXISTS (SELECT 1 FROM (SELECT body FROM bot_settings ORDER BY version DESC LIMIT 1) WHERE json_extract(body, '$.mode') = 'paper' AND json_extract(body, '$.paused') = 0)"
  ).bind(id, p.symbol, p.strategy, p.version, p.side, p.style, qty, p.price, p.stop, p.target, p.barTime, now, p.why, p.thesis ?? null, JSON.stringify(row.spec), p.stop, expectJson(row, p, check)).run();
  if (!add.meta.changes) return { ok: false, why: 'The signal already has an order, the symbol is reserved, or the bot is halted' };
  const saved = { client_id: id, requested: now };
  let accepted;
  try {
    accepted = await broker.submit(order);
  } catch (error) {
    try { accepted = await broker.orderByClient(id); } catch { /* reconcile a transport-uncertain order later */ }
    if (!accepted) {
      if ([400, 401, 403, 404, 422].includes(error.status)) {
        await db.prepare("UPDATE bot_order_intents SET status = 'failed' WHERE client_id = ?").bind(id).run();
        return { ok: false, why: error.message };
      }
      return { ok: false, why: 'The broker did not confirm the order. It will be reconciled before any new entry in this symbol.', uncertain: true };
    }
  }
  if (!accepted.id) return { ok: false, why: 'The broker did not return an order ID', uncertain: true };
  await updateOrder(db, saved, accepted);
  return { ok: !ENDED.has(accepted.status), why: ENDED.has(accepted.status) ? 'Alpaca ' + accepted.status : null, id };
}

export const legs = (order) => [order, ...(order?.legs || [])].filter(Boolean);
const isClose = (o, row) => o.symbol === row.symbol && o.side === CLOSE_ACTION[row.side];
const idsFor = (row) => new Set([row.broker_id, row.close_id, ...legs(row.order_body ? JSON.parse(row.order_body) : null).map((o) => o.id)].filter(Boolean));
const orderRemaining = (order) => Number(order.qty) - Number(order.filled_qty || 0);
const quantityHeld = (error) => error.status === 403 && /insufficient qty available/i.test(error.message);
/** A fill's side as bot_fills stores it. Alpaca reports a short sale's opening fill as 'sell_short' (its docs list only
 *  buy and sell), and dropping it left every short with only its cover recorded, so shorts fell out of the paper results
 *  and the forecast scoring (Monday review, 2026-12-14). Every reader of bot_fills counts 'sell' as cash in. */
const FILL_SIDE = { buy: 'buy', sell: 'sell', sell_short: 'sell' };

export async function syncIntents(db, broker, rows, held, open, now) {
  const openByClient = new Map(open.map((o) => [o.client_order_id, o]));
  const heldBySymbol = new Set(held.map((p) => p.symbol));
  const cursor = (await db.prepare('SELECT MAX(ts) AS at FROM bot_fills').first()).at;
  const fills = rows.length ? await broker.fills(Math.max(cursor ? cursor - MIN : 0, now - 86400000)) : [];
  for (const row of rows) {
    const current = openByClient.get(row.client_id);
    if (row.status === 'reserved' || (row.status === 'working' && !current)) {
      const found = current || await broker.orderByClient(row.client_id);
      if (found) await updateOrder(db, row, found);
      else if (now - row.requested >= MIN) await db.prepare("UPDATE bot_order_intents SET status = 'failed' WHERE client_id = ?").bind(row.client_id).run();
    }
    if (row.status === 'held' && current && current.legs?.length !== (row.order_body ? JSON.parse(row.order_body).legs?.length : null)) await updateOrder(db, row, current);
    if ((row.status === 'held' || row.status === 'closing') && !heldBySymbol.has(row.symbol) && !current) {
      await db.prepare("UPDATE bot_order_intents SET status = 'closed' WHERE client_id = ?").bind(row.client_id).run();
    }
  }
  const active = await liveIntents(db);
  const updated = [...rows, ...active];
  const unique = [...new Map(updated.map((row) => [row.client_id, row])).values()];
  for (const row of unique) {
    const exact = idsFor(row);
    for (const fill of fills) {
      if (fill.symbol !== row.symbol || !exact.has(fill.order_id) || !fill.id) continue;
      const ts = Date.parse(fill.transaction_time);
      const qty = Number(fill.qty), price = Number(fill.price);
      const side = FILL_SIDE[fill.side];
      if (!(ts >= row.requested) || !(qty > 0) || !(price > 0) || !side) continue;
      const openSide = side === OPEN_ACTION[row.side];
      const why = openSide ? row.why : exitWhy(row, fill.order_id, price);
      await db.batch([
        db.prepare('INSERT OR IGNORE INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').bind(fill.id, row.client_id, ts, qty, price, side),
        db.prepare("INSERT OR IGNORE INTO bot_events (event_key,ts,day,kind,symbol,side,qty,price,strategy,version,why,thesis) " +
          "SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE changes() = 1")
          .bind('fill-' + fill.id, ts, nyClock(ts).date, openSide ? 'entry' : 'exit', row.symbol, row.side, qty, price, row.strategy, row.version, why, row.thesis),
      ]);
    }
  }
  return active;
}

/** Closed trades whose buys and sells do not match (2026-12-14): a fill Alpaca reported after its trade was marked closed
 *  was never read again, so the trade fell out of every result (AAPL short, Dec 7). Its own orders say what filled; what
 *  bot_fills lacks on a side is added once, as one fill. At most two trades a call, none when every trade matches. */
export async function repairFills(db, broker, now) {
  const { results } = await db.prepare("SELECT o.*, COALESCE(SUM(CASE f.side WHEN 'buy' THEN f.qty END), 0) AS buy_qty, COALESCE(SUM(CASE f.side WHEN 'buy' THEN f.qty * f.price END), 0) AS buy_cash, " +
    "COALESCE(SUM(CASE f.side WHEN 'sell' THEN f.qty END), 0) AS sell_qty, COALESCE(SUM(CASE f.side WHEN 'sell' THEN f.qty * f.price END), 0) AS sell_cash " +
    "FROM bot_order_intents o LEFT JOIN bot_fills f ON f.client_id = o.client_id WHERE o.status = 'closed' AND o.opened IS NOT NULL AND o.requested >= ? " +
    'GROUP BY o.client_id HAVING COUNT(f.id) = 0 OR ABS(buy_qty - sell_qty) > 0.000001 ORDER BY o.requested DESC LIMIT 2').bind(now - 10 * 86400000).all();
  let added = 0;
  for (const row of results) {
    const orders = new Map();
    for (const id of idsFor(row)) {
      if (orders.has(id)) continue;
      for (const o of legs(await broker.orderWithLegs(id))) orders.set(o.id, o);
    }
    for (const side of ['buy', 'sell']) {
      const filled = [...orders.values()].filter((o) => FILL_SIDE[o.side] === side && Number(o.filled_qty) > 0 && Number(o.filled_avg_price) > 0);
      const qty = filled.reduce((s, o) => s + Number(o.filled_qty), 0) - row[side + '_qty'];
      if (!(qty > 0.000001)) continue;
      const last = filled.sort((a, b) => Date.parse(a.filled_at || a.updated_at) - Date.parse(b.filled_at || b.updated_at)).pop();
      const cash = [...filled, last].reduce((s, o) => s + Number(o.filled_qty) * Number(o.filled_avg_price), 0);
      const price = Math.round((cash - row[side + '_cash']) / qty * 1e6) / 1e6, ts = Date.parse(last.filled_at || last.updated_at), id = 'repair-' + last.id;
      if (!(price > 0) || !(ts > 0)) continue;
      const opens = side === OPEN_ACTION[row.side];
      const done = await db.batch([
        db.prepare('INSERT OR IGNORE INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').bind(id, row.client_id, ts, qty, price, side),
        db.prepare("INSERT OR IGNORE INTO bot_events (event_key,ts,day,kind,symbol,side,qty,price,strategy,version,why,thesis) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE changes() = 1")
          .bind('fill-' + id, ts, nyClock(ts).date, opens ? 'entry' : 'exit', row.symbol, row.side, qty, price, row.strategy, row.version, opens ? row.why : exitWhy(row, last.id, price), row.thesis),
      ]);
      added += done[0].meta.changes;
    }
  }
  return added;
}

const usd = (n) => '$' + Number(n).toFixed(2);
/** What closed a trade, from the Alpaca order that filled (Tony 2026-12-12: "tell me specifically if it was TP, SL, or
 *  whatever"): the take-profit (limit leg), the stop loss, the stop once moved to breakeven or trailed, an Alpaca
 *  trailing stop, the part taken at T1, or a close the bot sent (its own reason, saved when it was sent). */
export function exitWhy(row, orderId, price) {
  const h = row.order_body ? JSON.parse(row.order_body) : {};
  const at = price > 0 ? ' at ' + usd(price) : '';
  if (orderId && (h.night?.ids || []).includes(orderId)) return 'SL hit overnight' + at + ' (stop ' + usd(row.stop) + ', checked by the bot: the broker holds no stop overnight).';
  if (orderId === partOf(row)) return 'Part taken at T1' + at + ' (the partial exit).';
  if (orderId && orderId === row.close_id) return (h.closeWhy ? h.closeWhy : 'Closed by the strategy\'s exit rule') + at + '.';
  const o = legs(h).find((x) => x.id === orderId);
  const type = o && o.type;
  const entry = Number(row.entry_price), s0 = Number(row.stop0 || row.stop), sNow = Number(o && o.stop_price) || Number(row.stop);
  if (type === 'limit') return 'TP hit' + at + (Number(o.limit_price) > 0 ? ' (target ' + usd(o.limit_price) + ')' : '') + '.';
  if (type === 'trailing_stop') return 'Trail stop hit' + at + '.';
  if (type === 'stop' || type === 'stop_limit') {
    const long = row.side !== 'short', moved = sNow > 0 && s0 > 0 && Math.abs(sNow - s0) > 0.005;
    if (moved && entry > 0 && Math.abs(sNow - entry) <= Math.max(0.01, entry * 0.0005)) return 'Breakeven stop hit' + at + ' (the stop was moved to the entry, ' + usd(sNow) + ').';
    if (moved && (long ? sNow > s0 : sNow < s0)) return 'Trail stop hit' + at + ' (the stop was ' + (long ? 'raised' : 'lowered') + ' from ' + usd(s0) + ' to ' + usd(sNow) + ').';
    return 'SL hit' + at + (sNow > 0 ? ' (stop ' + usd(sNow) + ')' : '') + '.';
  }
  if (type === 'market') return 'Closed at market' + at + '.';
  return 'Exit filled' + at + ' (Alpaca did not say which order).';
}

export function activeProtection(row, orders, position) {
  if (position.side !== row.side) return false;
  const closing = orders.flatMap(legs).filter((o) => isClose(o, row));
  const stop = (o) => o.type === 'stop' || o.type === 'stop_limit';
  const qty = Math.abs(Number(position.qty));
  if (!(qty > 0)) return false;
  if (closing.some((o) => (stop(o) || o.type === 'market') && ACTIVE.has(o.status) && orderRemaining(o) >= qty)) return true;
  // Alpaca routes the take-profit first on a filled bracket and monitors the
  // linked stop in "held" status until triggered. A held stop on an unfilled
  // parent, or without a working take-profit in its group, is insufficient.
  if (orders.some((o) => o.client_order_id === row.client_id && o.status !== 'filled' && orderRemaining(o) > 0)) return false;
  const known = idsFor(row);
  const parent = orders.find((o) => o.id === row.broker_id && o.status === 'filled');
  for (const leg of parent?.legs || []) known.add(leg.id);
  return closing.some((o) => stop(o) && o.status === 'held' && o.group_id && known.has(o.id) &&
    orderRemaining(o) >= qty && closing.some((target) => target.group_id === o.group_id &&
      target.type === 'limit' && ACTIVE.has(target.status) && orderRemaining(target) >= qty));
}

export async function restoreProtection(db, broker, row, at, position, orders) {
  if (activeProtection(row, orders, position)) return true;
  const parent = orders.find((order) => order.client_order_id === row.client_id && Number(order.qty) > Number(order.filled_qty || 0));
  let partial = null;
  if (parent) {
    if (parent.status !== 'pending_cancel') await broker.cancel(parent.id);
    // A partly filled entry (2026-12-14, TSLA 1 of 3): Alpaca holds the bracket's stop until the whole entry fills, so
    // the filled shares had no stop until the NEXT minute's check. Read the entry back once: when the cancel has
    // landed, its legs are gone and the stop goes on the shares held in this same check.
    if (!(Number(parent.filled_qty) > 0)) return false;
    const back = await broker.orderWithLegs(parent.id);
    if (!back || back.status !== 'canceled') return false;
    partial = { filled: Number(back.filled_qty), of: Number(back.qty) };
    orders = orders.filter((o) => o.id !== parent.id).concat([back]);
  }
  const history = row.order_body ? JSON.parse(row.order_body) : {};
  if (!partial && row.target != null && row.broker_id) {
    // The open-order list can omit the held stop or its filled parent. Read
    // the original bracket before attempting to place any replacement.
    const bracket = await broker.orderWithLegs(row.broker_id);
    if (bracket?.status === 'filled' && activeProtection(row, [bracket], position)) return true;
    if (bracket) orders = [bracket, ...orders];
  }
  if (orders.flatMap(legs).some((o) => isClose(o, row) && ['held','pending_cancel'].includes(o.status))) return false;
  // Recheck the position before placing an order. Only request a stop when
  // the full position is available, and let in-flight orders settle naturally.
  const current = await broker.position(row.symbol);
  if (!current) return true;
  const qty = Math.abs(Number(current.qty));
  if (!(qty > 0)) return true;
  if (current.side !== row.side) return false;
  if (current.qty_available != null && Math.abs(Number(current.qty_available)) < qty) return false;
  const side = CLOSE_ACTION[row.side];
  const cid = 'stop-' + row.client_id + '-' + Math.floor(at / MIN);
  let placed;
  try {
    placed = await broker.submit({ symbol: row.symbol, qty: String(qty), side, position_intent: side + '_to_close',
      type: 'stop', time_in_force: 'gtc', stop_price: Number(row.stop).toFixed(2), client_order_id: cid });
  } catch (error) {
    if (quantityHeld(error)) return false;
    throw error;
  }
  if (!placed.id) throw new Error('Alpaca did not confirm the replacement stop');
  history.legs = [...(history.legs || []), placed];
  await db.prepare('UPDATE bot_order_intents SET order_body = ? WHERE client_id = ?').bind(JSON.stringify(history), row.client_id).run();
  const sh = (n) => n + (n === 1 ? ' share' : ' shares');
  await logEvent(db, { key: (partial ? 'partial-' : 'protect-') + placed.id, ts: at, kind: 'stop-move', symbol: row.symbol,
    side: row.side, qty, price: row.stop, strategy: row.strategy, version: row.version,
    why: partial ? `The entry filled ${partial.filled} of ${partial.of} shares, so the rest was canceled and a stop at $${Number(row.stop).toFixed(2)} now protects the ${sh(qty)} held.`
      : 'Replaced a missing broker stop at the original risk price.' });
  return true;
}

/** D5: move the resting stop to `t.stop` (a trailing stop or breakeven, worked out by the shard: lib/evaluate.js trailFor).
 *  Only toward profit and only when the protection check passed this tick. Alpaca replaces the stop leg (a new order id,
 *  kept in the leg history so the protection check still knows it); a failure keeps the old stop and is journaled. */
export async function trailIntent(db, broker, row, t, at, orders) {
  const long = row.side === 'long', cur = Number(row.stop);
  if (!(t.stop > 0) || !(long ? t.stop > cur : t.stop < cur)) return false;
  const known = idsFor(row);
  const leg = orders.flatMap(legs).find((o) => isClose(o, row) && (o.type === 'stop' || o.type === 'stop_limit') && known.has(o.id) && WORKING.has(o.status) && o.status !== 'pending_replace');
  const word = t.why === 'breakeven' ? 'breakeven' : t.why === 'lock' ? 'a locked-in profit' : 'the trailing stop';
  if (!leg) {
    await logEvent(db, { key: 'trail-wait-' + row.client_id + '-' + Math.floor(at / (15 * MIN)), ts: at, kind: 'guard', symbol: row.symbol, side: row.side,
      strategy: row.strategy, version: row.version, why: `Could not move the stop to $${t.stop.toFixed(2)} (${word}): no working stop order found yet; it stays at $${cur.toFixed(2)}` });
    return false;
  }
  let placed;
  try { placed = await broker.replace(leg.id, { stop_price: t.stop.toFixed(2) }); }
  catch (e) {
    await logEvent(db, { key: 'trail-error-' + row.client_id + '-' + Math.floor(at / (15 * MIN)), ts: at, kind: 'guard', symbol: row.symbol, side: row.side,
      strategy: row.strategy, version: row.version, why: `Alpaca could not move the stop to $${t.stop.toFixed(2)} (${word}): ${e.message}; it stays at $${cur.toFixed(2)}` });
    return false;
  }
  const history = row.order_body ? JSON.parse(row.order_body) : {};
  if (placed && placed.id) history.legs = [...(history.legs || []), placed];
  await db.prepare('UPDATE bot_order_intents SET stop = ?, stop0 = COALESCE(stop0, ?), order_body = ? WHERE client_id = ?').bind(t.stop, cur, JSON.stringify(history), row.client_id).run();
  await logEvent(db, { key: 'trail-' + row.client_id + '-' + t.stop.toFixed(2), ts: at, kind: 'stop-move', symbol: row.symbol, side: row.side, qty: row.qty,
    price: t.stop, strategy: row.strategy, version: row.version, why: `Stop trailed to $${t.stop.toFixed(2)} (${word}), from $${cur.toFixed(2)}` });
  return true;
}

/** AQ7: the part taken at T1, from the intent's order history ({ id, qty, of, at, then }, or { qty: 0 } when it could not split). */
const scaledInfo = (row) => { try { return (row.order_body && JSON.parse(row.order_body).scaled) || null; } catch (e) { return null; } };
/** Has this intent taken (or given up on) its partial exit? lib/paper-tick.js passes it to the shard's scaleFor. */
export const scaledOf = (row) => !!scaledInfo(row);
const partOf = (row) => scaledInfo(row)?.id || null;

/** The overnight stop (lib/night-guard.js) gave this position up and no regular-hours close has replaced its limit exit
 *  yet. That limit rests until 8 PM and holds the shares, so no stop can sit under what it did not sell: the first check
 *  of the regular session closes the rest at market (lib/paper-cycle.js). */
export const nightDue = (row) => { try { const n = row.order_body && JSON.parse(row.order_body).night; return !!n && !n.done; } catch (e) { return false; } };

/** Batch 12 AQ7 (A1-Priv docs/TradeHub/helios-alle-quant.md): the partial exit (exit.scaleOut, core/trail.js), once a trade.
 *  One intent per symbol (the active-symbol index), and Alpaca documents no change to a bracket leg's qty, so the part
 *  leaves inside the one intent: cancel the resting stop / take-profit and wait for Alpaca to confirm, sell the part at
 *  market (its order kept in the leg history, so the fill counts to this intent), move the rest's stop to breakeven (with
 *  then 'breakeven', never against a better stop), then put a stop on the rest at once. The rest's target is the bot's from
 *  then (core/live-signal.js exitReason). A position that cannot split (one share) or two failed tries keeps its bracket
 *  (or the stop restoreProtection puts back) and is never retried. → true when the part went. */
export async function scaleOutIntent(db, broker, row, s, at, orders, position) {
  const history = row.order_body ? JSON.parse(row.order_body) : {};
  if (history.scaled || row.status !== 'held' || !position || position.side !== row.side) return false;
  const qty = Math.abs(Number(position.qty)), k = scaleShares(qty, s.part), side = CLOSE_ACTION[row.side], long = row.side === 'long';
  const stop0 = Number(row.stop);
  const save = (stop) => { row = { ...row, stop, order_body: JSON.stringify(history) };   // restoreProtection below reads this row
    return db.prepare('UPDATE bot_order_intents SET stop = ?, stop0 = COALESCE(stop0, ?), order_body = ? WHERE client_id = ?').bind(stop, stop0, row.order_body, row.client_id).run(); };
  const note = (key, kind, why, extra = {}) => logEvent(db, { key: key + '-' + row.client_id, ts: at, kind, symbol: row.symbol, side: row.side,
    strategy: row.strategy, version: row.version, why, ...extra });
  const tries = history.scaleTries || 0;
  if (!k || tries >= 2) {
    history.scaled = { at, qty: 0, of: qty, failed: tries >= 2 };
    await save(Number(row.stop));
    await note('part-skip', k ? 'guard' : 'skip', k ? 'Part not taken at T1 after two tries; the whole position keeps its stop and exits.'
      : `Part not taken at T1: ${qty} share${qty === 1 ? '' : 's'} cannot split into whole parts; the whole position keeps its stop and target.`);
    return false;
  }
  const protection = orders.flatMap(legs).filter((o) => isClose(o, row) && idsFor(row).has(o.id) && WORKING.has(o.status));
  let sold = null;
  try {
    for (const o of protection) {
      if (o.status === 'pending_cancel') continue;
      try { await broker.cancel(o.id); } catch (e) { if (![404, 422].includes(e.status)) throw e; }   // a bracket's sibling goes with the first
    }
    if (!protection.length || await cancelsSettled(broker, protection)) {
      sold = await broker.submit({ symbol: row.symbol, qty: String(k), side, position_intent: side + '_to_close', type: 'market',
        time_in_force: 'day', client_order_id: 'part-' + row.client_id });
      if (!sold || !sold.id) throw new Error('Alpaca did not confirm the partial exit');
    }
  } catch (e) {
    sold = null;
    history.scaleTries = tries + 1;
    await save(Number(row.stop));
    await note('part-error-' + tries, 'guard', `Alpaca could not take the part at T1: ${e.message}; the stop is put back now.`);
  }
  if (sold) {
    const cur = Number(row.stop), entry = Number(position.avg_entry_price) || Number(row.entry_price);
    const stop = (s.then || 'breakeven') === 'breakeven' && entry > 0 && (long ? entry > cur : entry < cur) ? entry : cur;
    history.legs = [...(history.legs || []), sold];
    history.scaled = { id: sold.id, at, qty: k, of: qty, then: s.then || 'breakeven' };
    await save(stop);
    await note('part', 'stop-move', `Part taken at T1: ${k} of ${qty} shares sold at market at ${s.atR} R` +
      (stop !== cur ? `; the rest's stop moves to breakeven at $${stop.toFixed(2)}, from $${cur.toFixed(2)}` : '; the rest keeps its stop'), { qty: k, price: stop });
  }
  // Protect what is left now (the next minute's check would too): a fresh look at the position and the open orders.
  const [left, open] = await Promise.all([broker.position(row.symbol), broker.orders()]);
  if (left) await restoreProtection(db, broker, row, at, left, open);
  return !!sold;
}

/** Waits (about 2 s at most, only on the rare exit-blocked path) until Alpaca reports every cancelled order ended. */
export async function cancelsSettled(broker, orders, tries = 6, pause = 350) {
  if (!broker.orderWithLegs) return true;
  for (let i = 0; i < tries; i++) {
    const now = await Promise.all(orders.map((o) => broker.orderWithLegs(o.id).catch(() => ({ status: 'unknown' }))));
    if (now.every((o) => !o || ENDED.has(o.status) || o.status === 'filled')) return true;
    if (i < tries - 1) await new Promise((done) => setTimeout(done, pause));
  }
  return false;
}

export async function closeIntent(db, broker, row, reason, at, orders) {
  const live = orders.flatMap(legs);
  const workingClose = live.find((o) => isClose(o, row) && ((o.id === row.close_id && !nightDue(row)) || o.type === 'market'));
  if (workingClose) return;
  try {
    let result;
    try { result = await broker.close(row.symbol); }
    catch (error) {
      if (error.status !== 403 || !/available|held|qty|quantity/i.test(error.message)) throw error;
      const protection = live.filter((order) => isClose(order, row) && idsFor(row).has(order.id) && WORKING.has(order.status));
      if (!protection.length) throw error;
      // The resting stop / take-profit holds the shares. Cancel every leg, then wait for Alpaca to confirm: a cancel
      // is asynchronous, and closing straight after it failed with "available: 0" (CRDO, 2026-12-08, closed a minute later).
      const fresh = protection.some((order) => order.status !== 'pending_cancel');
      for (const order of protection) {
        if (order.status === 'pending_cancel') continue;
        try { await broker.cancel(order.id); }
        catch (e) { if (![404, 422].includes(e.status)) throw e; } // a bracket's sibling leg goes with the first
      }
      const released = await cancelsSettled(broker, protection);
      try { result = await broker.close(row.symbol); }
      catch (retry) {
        // Cancels issued this tick and not yet confirmed: the next minute's check closes it, no alarm.
        if (fresh && !released && quantityHeld(retry)) return;
        try {
          const [position, open] = await Promise.all([broker.position(row.symbol), broker.orders()]);
          if (position) await restoreProtection(db, broker, row, at, position, open);
        }
        catch (protect) { throw new Error(retry.message + '. Could not restore the stop: ' + protect.message); }
        throw retry;
      }
    }
    if (!result.id) throw new Error('Alpaca did not return the exit order ID');
    const h = row.order_body ? JSON.parse(row.order_body) : {};
    h.closeWhy = String(reason).slice(0, 200);   // the fill says why it closed (exitWhy), not just that Alpaca filled it
    if (h.night) h.night.done = true;
    await db.prepare("UPDATE bot_order_intents SET status = 'closing', close_id = ?, order_body = ? WHERE client_id = ?").bind(result.id, JSON.stringify(h), row.client_id).run();
    await logEvent(db, { key: 'close-' + result.id, ts: at, kind: 'exit', strategy: row.strategy, version: row.version,
      symbol: row.symbol, side: row.side, why: reason + '. Alpaca accepted the exit.' });
  } catch (e) {
    await logEvent(db, { key: 'close-error-' + row.client_id + '-' + Math.floor(at / (15 * MIN)), ts: at, kind: 'guard',
      symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
      why: reason + '. Alpaca could not accept the exit: ' + e.message });
  }
}

/** Batch 12 AQ6 (A1-Priv docs/TradeHub/helios-alle-quant.md §4c): the last check before an entry goes, from the latest
 *  trade. Alle-Quant checks the exchange before each order; here, deterministically: an entry whose price has already
 *  reached its stop, or come within ROOM_MIN of the trade's risk from it, would fill at once next to the stop, a trade the
 *  backtest never took. A missing or stale reading (over QUOTE_MAX_AGE; free data is IEX only) never blocks: the order goes
 *  as before. → null (go) or the skip reason. */
export const QUOTE_MAX_AGE = 2 * MIN, ROOM_MIN = 0.25;
export function preOrderCheck(p, quote, now) {
  if (!quote || !(quote.price > 0) || !Number.isFinite(quote.at) || now - quote.at > QUOTE_MAX_AGE) return null;
  const long = p.side !== 'short', risk = Math.abs(p.price - p.stop), px = quote.price;
  if (!(risk > 0)) return null;
  const room = long ? px - p.stop : p.stop - px;
  if (room <= 0) return `The price ($${px.toFixed(2)}) had already reached the stop ($${Number(p.stop).toFixed(2)}) when the order was ready, so it was not sent`;
  if (room < ROOM_MIN * risk) return `The price ($${px.toFixed(2)}) was within ${(room / risk).toFixed(2)} R of the stop when the order was ready (it needs ${ROOM_MIN} R of room), so it was not sent`;
  return null;
}

/** 2026-12-13 (AQ6 follow-up): what the pre-order check had to go on for an entry that went. ran = a fresh reading was
 *  checked (and passed); otherwise why it could not run: the read failed, no reading came back, or it was older than
 *  QUOTE_MAX_AGE. Prices in dollars, age in seconds. */
export function checkNote(quote, now, readFailed = false) {
  if (readFailed) return { ran: false, why: 'read failed' };
  if (!quote || !(quote.price > 0) || !Number.isFinite(quote.at)) return { ran: false, why: 'no reading' };
  const ageS = Math.round((now - quote.at) / 1000);
  if (now - quote.at > QUOTE_MAX_AGE) return { ran: false, why: 'stale', price: quote.price, ageS };
  return { ran: true, price: quote.price, ageS };
}

export async function paperEntries(db, broker, outcomes, rows, exposure, calendar, session, now) {
  const byId = new Map(rows.filter((row) => ['paper', 'active'].includes(row.stage)).map((row) => [row.id, row]));
  let quotes = null, readFailed = false;
  for (const p of outcomes) {
    const row = byId.get(p.strategy);
    if (!row || p.version !== row.version) continue;
    if (p.skip) {
      const bar = p.barTime || Math.floor(now / (15 * MIN));
      await logEvent(db, { key: 'skip-' + clientId({ ...p, barTime: bar }), ts: now, kind: 'skip', symbol: p.symbol,
        strategy: p.strategy, version: p.version, why: p.skip, barTime: p.barTime, fired: !!p.fired });
      continue;
    }
    const [settings, status] = await Promise.all([readSettings(db), readBotState(db)]);
    const controls = settings.settings;
    if (controls.mode !== 'paper' || controls.paused || status.halted || status.killPending || status.errors >= 3) return;
    const earnings = earningsGuard(calendar, p.symbol, session.date, now);
    const verdict = checkCandidate(p, exposure, controls.limits, { session, earningsSoon: earnings.soon });
    let skip = !earnings.known ? 'Earnings coverage is unavailable' : verdict.ok ? null : verdict.why;
    if (!skip && p.side === 'short') {
      const asset = await broker.asset(p.symbol);
      if (asset.shortable !== true || asset.easy_to_borrow !== true || asset.tradable !== true) skip = 'Alpaca borrow eligibility is unavailable';
    }
    // Batch 13 (lib/live.js): a Live (mock) entry carries its ramp step (0.25, 0.5, 1) of the size its book's limits allow,
    // never under one share (Tony 2026-12-14: one share already fits every limit, or verdict would refuse it).
    const qty = stepShares(verdict.qty, p.step);
    const needed = p.price * qty * (p.side === 'short' ? 1.03 : 1);
    if (!skip && needed > exposure.buyingPower) skip = 'Insufficient Alpaca buying power';
    if (!skip && broker.latestTrades) {
      // AQ6: ONE latest-trade read a tick, made only when an entry is about to go, for every symbol still to enter.
      if (!quotes) {
        const syms = [...new Set(outcomes.filter((o) => !o.skip && byId.get(o.strategy)?.version === o.version).map((o) => o.symbol))].slice(0, 40);
        try { quotes = await broker.latestTrades(syms); } catch (e) { quotes = {}; readFailed = true; }
      }
      skip = preOrderCheck(p, quotes[p.symbol], now);
    }
    if (!skip) {
      const check = quotes ? checkNote(quotes[p.symbol], now, readFailed) : null;
      const placed = await submitEntry(db, broker, p, row, qty, now, check);
      if (placed.ok || placed.uncertain) {
        exposure.buyingPower -= needed;
        exposure.positions.push({ sym: p.symbol, side: p.side, style: p.style, strategy: p.strategy, price: p.price, stop: p.stop, qty });
      }
      if (!placed.ok) skip = placed.why;
    }
    if (skip) await logEvent(db, { key: 'skip-' + clientId(p), ts: now, kind: 'skip', symbol: p.symbol, side: p.side,
      strategy: p.strategy, version: p.version, why: skip, barTime: p.barTime, fired: true });
  }
}
