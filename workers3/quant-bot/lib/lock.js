// Lock in profit (Tony 2026-12-29; A1-Priv docs/TradeHub/lock-profit.md): sell one open position to bank its profit, then buy the
// same shares back at once with the same strategy, stop, target and expiry. It stays ONE trade (lib/ledger.js).
//
//   POST /trades/lock   { id, book: 'paper' | 'live', confirm: true, by: 'tony', note? }; { undo: true } withdraws a waiting one
//     → { ok, state }   locked (sold and bought back) | sold (sold, not bought back: `why`) | part (only some were sold,
//                       the rest is `held` with its stop: `why`) | soon (the minute check finishes it)
//                       | queued (the market is closed: it goes at the next open) | open (withdrawn) | kept (nothing was sold: `why`)
//
// Only the position window's button sends it: Iris cannot press it, and nothing in Helios calls it.
//
// The record, on the order's row:
//   order_body.lock    the one under way { n, step: 'asked' | 'selling' | 'buying', at, from, qty, avg, sellId, sold, soldAt, buyId, note }
//   order_body.locks   the finished ones { n, from, at, qty, avg, sold, soldAt, bought, back, banked, cost, sellId, buyId, note, result, why }
//                      result: 'locked' | 'part' (only some shares came back) | 'sold' (none did)
//                      banked = what the sale made on those shares; cost = what the way back in cost, (bought - sold) x shares
// Each step is saved BEFORE its order goes, and each order has a fixed client id, so a lost answer or a crash is looked up at
// Alpaca and never sent twice. The minute check (lib/paper-cycle.js) carries on whatever is unfinished, before anything else on
// that trade. An exit, a loss limit, a halt or a kill that comes in between wins: the shares are not bought back.
import { nyClock, sessionAt, CLOSE, HALF_CLOSE } from '../core/clock.js';
import { nyseHalfDays } from '../core/holidays.js';
import { roundTripPerShare } from '../core/costs.js';
import { flattenMinute } from '../core/risk-book.js';
import { dayStyle } from '../core/scalp.js';
import { cancelsSettled, exitsOf, handOf, keptOf, legs, lockOf, locksOf, liveIntents, priceText, QUOTE_MAX_AGE, restoreProtection, syncIntents, tick } from './orders.js';
import { weekOf } from './live-guard.js';
import { settleSplits } from './splits.js';
import { logEvent, readBotState, readSettings } from './state.js';

const MIN = 60_000, ENDED = new Set(['canceled', 'expired', 'rejected', 'done_for_day', 'filled', 'replaced']);
/** How long the sale is tried, how long the way back in is, and how near a forced close (minutes) no lock starts. */
export const SELL_MS = 3 * MIN, BUY_MS = 5 * MIN, NEAR_CLOSE = 5;
const TRIES = 5, PAUSE = 500;
const usd = (p) => '$' + priceText(Number(p)), r2 = (x) => Math.round(x * 100) / 100, sh = (n) => `${+Number(n).toFixed(4)} ${Number(n) === 1 ? 'share' : 'shares'}`;
const signed = (x) => (x < 0 ? '-$' : '+$') + Math.abs(x).toFixed(2);
/** The words for the way out and the way back in. */
const said = (row) => (row.side === 'short' ? { out: 'covered', back: 'sold short again', sell: 'cover', again: 'sell them short again' } : { out: 'sold', back: 'bought back', sell: 'sell', again: 'buy them back' });
const no = (error, status = 409) => ({ ok: false, error, status });
/** Alpaca said no (it did not merely fail to answer). */
const refused = (e) => [400, 401, 403, 404, 422].includes(e.status);
const outId = (row, n) => `lockout-${n}-${row.client_id.slice(-100)}`, backId = (row, n) => `lockin-${n}-${row.client_id.slice(-100)}`;

/** Change the row's record, here and in the database. */
async function save(db, row, change, cols = {}) {
  const h = JSON.parse(row.order_body || '{}');
  const body = change(h) || h;
  Object.assign(row, cols, { order_body: JSON.stringify(body) });
  const names = Object.keys(cols);
  await db.prepare(`UPDATE bot_order_intents SET order_body = ?${names.map((k) => `, ${k} = ?`).join('')} WHERE client_id = ?`).bind(row.order_body, ...names.map((k) => cols[k]), row.client_id).run();
}
const step = (db, row, more) => save(db, row, (h) => { h.lock = { ...h.lock, ...more }; });
const drop = (db, row) => save(db, row, (h) => { delete h.lock; });
/** A line in Activity. `quiet`: his own doing (key hand-...), no alert. */
const say = (db, row, at, key, why, { quiet = false, qty = null, price = null } = {}) =>
  logEvent(db, { key: `${quiet ? 'hand-' : ''}lock-${key}-${row.client_id}-${at}`, ts: at, kind: 'guard', symbol: row.symbol, side: row.side, qty, price, strategy: row.strategy, version: row.version, why });

/** The order by its id, else by the client id it was sent under; null when Alpaca never got it. */
async function find(broker, id, client) {
  return (id && await broker.orderWithLegs(id)) || await broker.orderByClient(client);
}
/** Send it once: a refusal throws; an answer that was lost is looked up. → the order, or null (not known yet: the next check). */
async function send(broker, body) {
  try {
    const o = await broker.submit(body);
    if (o?.id) return o;
  } catch (e) {
    const there = await broker.orderByClient(body.client_order_id).catch(() => null);
    if (there) return there;
    if (refused(e)) throw e;
    return null;
  }
  return broker.orderByClient(body.client_order_id).catch(() => null);
}
const doneQty = (o) => Number(o?.filled_qty) || 0, donePrice = (o) => Number(o?.filled_avg_price) || 0;
async function settled(broker, o, pause) {
  for (let i = 0; o && !ENDED.has(o.status) && i < TRIES; i++) {
    if (pause) await new Promise((ok) => setTimeout(ok, pause));
    o = (await broker.orderWithLegs(o.id).catch(() => null)) || o;
  }
  return o;
}
async function cancel(broker, o, pause) {
  try { await broker.cancel(o.id); } catch (e) { if (![404, 422].includes(e.status)) throw e; }
  return settled(broker, o, pause);
}
async function priceNow(broker, row, at, fallback) {
  const q = broker.latestTrades ? (await broker.latestTrades([row.symbol]).catch(() => ({})))[row.symbol] : null;
  return q && q.price > 0 && Math.abs(at - q.at) <= QUOTE_MAX_AGE ? q.price : Number(fallback) || null;
}

/** Why the book opens nothing now (a buy-back is an entry as far as money goes), or null. */
async function bookStops(db, broker, at) {
  const [{ settings }, state] = await Promise.all([readSettings(db), readBotState(db)]), L = settings.limits;
  if (settings.mode !== 'paper') return 'Helios is off';
  if (state.killPending) return 'the kill switch is closing every position';
  if (state.halted) return 'Helios is stopped (' + state.halted + ')';
  if (settings.paused) return 'Helios is paused';
  const day = nyClock(at).date;
  if (state.pauseDay === day) return "today's loss limit was hit";
  const a = await broker.account(), pnl = Number(a.equity) - Number(a.last_equity);
  if (a.trading_blocked === true) return 'Alpaca has blocked trading on the account';
  if (pnl <= -L.book * L.dailyLossPct / 100) return "today's loss limit was hit";
  if (db.limitCap && await db.prepare('SELECT 1 AS hit FROM live_week WHERE week = ? AND hit IS NOT NULL').bind(weekOf(at)).first()) return "the week's loss limit was hit";
  return null;
}
/** Minutes until this position must be flat, or the market closes. */
function minutesLeft(row, at) {
  const { date, minutes } = nyClock(at), half = nyseHalfDays(Number(date.slice(0, 4))).has(date);
  let by = null; try { by = JSON.parse(row.spec || '{}').flattenBy || null; } catch (e) { by = null; }
  return Math.min(half ? HALF_CLOSE : CLOSE, dayStyle(row.style) || row.side === 'short' ? flattenMinute(row.side, { half, flattenBy: by }) : Infinity) - minutes;
}
/** Why a lock cannot start on this position now, or null. */
async function cannot(db, broker, row, position, at) {
  const stop = await bookStops(db, broker, at);
  if (stop) return stop;
  if (minutesLeft(row, at) <= NEAR_CLOSE) return 'it is too close to the time this position must be closed';
  const px = Number(position.current_price), avg = Math.abs(Number(position.avg_entry_price)), gain = (row.side === 'short' ? avg - px : px - avg);
  if (!(px > 0) || !(avg > 0)) return 'there is no price for it right now';
  if (!(gain > roundTripPerShare(px))) return `it is not in profit after costs (${usd(px)} now, ${usd(avg)} paid)`;
  return row.side === 'short' ? borrow(broker, row) : null;
}
async function borrow(broker, row) {
  const a = await broker.asset(row.symbol).catch(() => null);
  return a && a.shortable === true && a.easy_to_borrow === true && a.tradable === true ? null : 'Alpaca does not lend it right now, so it could not be sold short again';
}

/** The order that buys the shares back: at the market, with the trade's stop and target on it, as its first order had them. A
 *  fraction takes no bracket; a target the bot watches (a part already taken, or one Tony added) stays with the bot. */
export function backOrder(row, qty, id) {
  const h = JSON.parse(row.order_body || '{}'), side = row.side === 'short' ? 'sell' : 'buy', whole = Number.isInteger(qty);
  const base = { symbol: row.symbol, qty: String(qty), side, position_intent: side + '_to_open', type: 'market', client_order_id: id };
  if (!whole) return { ...base, time_in_force: 'day' };
  const target = row.target != null && !h.scaled && !h.hand?.watch;
  return { ...base, time_in_force: row.side === 'short' ? 'day' : 'gtc', order_class: target ? 'bracket' : 'oto', stop_loss: { stop_price: priceText(Number(row.stop)) },
    ...(target ? { take_profit: { limit_price: priceText(Number(row.target)) } } : {}) };
}

/** Nothing was sold: the lock goes, the stop goes back on. */
async function giveUp(db, broker, row, at, why) {
  await drop(db, row);
  const position = await broker.position(row.symbol);
  const safe = position ? await restoreProtection(db, broker, row, at, position, await broker.orders(), 'The stop went back on: the profit could not be locked in.') : true;
  await say(db, row, at, 'kept', `The profit on ${row.symbol} was not locked in: ${why}. Nothing was sold; the position keeps its stop${row.target == null ? '' : ' and target'}.`);
  return { state: 'kept', why, protected: safe };
}

/** The finished lock joins the record. `buy` null: the shares were not bought back, and the trade ends as sold. */
async function finish(db, broker, row, at, buy, why = null) {
  const lk = lockOf(row), back = doneQty(buy), all = back >= lk.qty - 1e-6, sgn = row.side === 'short' ? -1 : 1, bought = back ? donePrice(buy) : null;
  const banked = r2((lk.sold - lk.avg) * sgn * lk.qty);
  const done = { n: lk.n, from: lk.from, at, qty: lk.qty, avg: lk.avg, sold: lk.sold, soldAt: lk.soldAt, bought, back, banked, cost: back ? r2((bought - lk.sold) * sgn * back) : null,
    sellId: lk.sellId, buyId: buy?.id || lk.buyId || null, note: lk.note || null, result: all ? 'locked' : back ? 'part' : 'sold', ...(why ? { why } : {}) };
  if (!back) {
    await save(db, row, (h) => { delete h.lock; h.locks = [...(h.locks || []), done]; }, { status: 'closed' });
    await say(db, row, at, 'sold', `${row.symbol}'s profit was locked in (${signed(banked)}, ${said(row).out} at ${usd(lk.sold)}) but the shares were not ${said(row).back}: ${why}. The trade ends there.`, { qty: lk.qty, price: lk.sold });
    return { state: 'sold', ...done, protected: true };
  }
  if (!buy.legs?.length) buy = (await broker.orderWithLegs(buy.id).catch(() => null)) || buy;   // an answer without its stop and target: their ids are how their fills are known
  // The buy-back is the trade's order from here on: its stop and target are the ones at work. The old orders stay in the history.
  await save(db, row, (h) => {
    const kept = keptOf(h), history = [...(h.legs || []), ...(h.id ? [{ ...h, legs: undefined, ...Object.fromEntries(Object.keys(kept).map((k) => [k, undefined])) }] : []), ...(buy.legs || [])];
    for (const k of ['lock', 'moved', 'confirm', 'exitDue', 'watch', 'night']) delete kept[k];
    if (kept.hand) { kept.hand = { ...kept.hand }; delete kept.hand.ids; }
    return { ...buy, ...kept, legs: [...new Map(history.map((o) => [o.id, o])).values()], locks: [...(h.locks || []), done] };
  }, { broker_id: buy.id, ...(all ? {} : { qty: back }) });
  const position = await broker.position(row.symbol);
  const safe = position ? await restoreProtection(db, broker, row, at, position, [buy, ...await broker.orders()], `A stop at ${usd(row.stop)} went on the shares ${said(row).back}.`) : true;
  await say(db, row, at, 'done', `Tony locked in ${signed(banked)} on ${row.symbol}: ${sh(lk.qty)} ${said(row).out} at ${usd(lk.sold)}, ${all ? '' : sh(back) + ' '}${said(row).back} at ${usd(bought)}. Stop ${usd(row.stop)}${row.target == null ? '' : `, target ${usd(row.target)}`} and expiry are unchanged.${all ? '' : ` The rest was not ${said(row).back}: ${why}.`}`, { quiet: all, qty: back, price: bought });
  return { state: 'locked', ...done, protected: safe };
}

/** Carry this trade's lock as far as Alpaca lets it. `stop`: why the shares must not be bought back (an exit due, a loss limit).
 *  → { state: 'locked' | 'sold' | 'part' | 'kept' | 'soon' | 'gone', protected } */
export async function runLock(db, broker, row, at, { stop = null, pause = PAUSE, again = false } = {}) {
  const soon = { state: 'soon', protected: false };
  let lk = lockOf(row);
  if (lk.step === 'selling') {
    let sell = await find(broker, lk.sellId, outId(row, lk.n));
    if (!sell) {
      if (stop) return giveUp(db, broker, row, at, stop);
      if (at - lk.from >= SELL_MS) return giveUp(db, broker, row, at, 'Alpaca did not free the shares in time');
      const exits = await exitsOf(broker, row);
      for (const o of exits) {
        if (o.status === 'pending_cancel') continue;
        try { await broker.cancel(o.id); } catch (e) { if (![404, 422].includes(e.status)) throw e; }   // a bracket's sibling goes with the first
      }
      if (exits.length && !await cancelsSettled(broker, exits, TRIES, pause)) return soon;
      const position = await broker.position(row.symbol), qty = position && position.side === row.side ? Math.abs(Number(position.qty)) : 0;
      if (!(qty > 0)) { await drop(db, row); return { state: 'gone', protected: true }; }   // its stop or target filled first
      await step(db, row, { qty, avg: Math.abs(Number(position.avg_entry_price)) });
      const side = row.side === 'short' ? 'buy' : 'sell';
      try { sell = await send(broker, { symbol: row.symbol, qty: String(qty), side, position_intent: side + '_to_close', type: 'market', time_in_force: 'day', client_order_id: outId(row, lk.n) }); }
      catch (e) {
        if (e.status === 403 && /insufficient qty available/i.test(e.message)) return soon;   // a cancel still landing
        return giveUp(db, broker, row, at, 'Alpaca said: ' + e.message);
      }
      if (!sell) return soon;
    }
    if (lk.sellId !== sell.id) await step(db, row, { sellId: sell.id });
    lk = lockOf(row);
    sell = await settled(broker, sell, pause);
    if (!ENDED.has(sell.status) && at - lk.from >= SELL_MS) sell = await cancel(broker, sell, pause);
    if (!ENDED.has(sell.status)) return soon;
    const sold = doneQty(sell);
    if (!(sold > 0)) return giveUp(db, broker, row, at, 'Alpaca ended the sale without a fill (' + sell.status + ')');
    await step(db, row, { sold: donePrice(sell), soldAt: at });
    if (sold < lk.qty - 1e-6) {   // Alpaca ended the sale part way: what was sold stays sold, the rest is held as before
      const held = +(lk.qty - sold).toFixed(6), sgn = row.side === 'short' ? -1 : 1, banked = r2((donePrice(sell) - lk.avg) * sgn * sold), why = `Alpaca ${said(row).out} only ${sh(sold)} of ${lk.qty}`;
      await save(db, row, (h) => { h.locks = [...(h.locks || []), { n: lk.n, from: lk.from, at, qty: sold, avg: lk.avg, sold: donePrice(sell), soldAt: at, bought: null, back: 0, banked, cost: null, sellId: sell.id, buyId: null, note: lk.note || null, result: 'part', why }]; delete h.lock; }, { qty: held });
      const position = await broker.position(row.symbol), safe = position ? await restoreProtection(db, broker, row, at, position, await broker.orders(), `The stop went back under the ${sh(held)} still held.`) : true;
      await say(db, row, at, 'part', `Locking in the profit on ${row.symbol}: ${why}, at ${usd(donePrice(sell))} (${signed(banked)}). The rest is held with its stop.`, { qty: sold, price: donePrice(sell) });
      return { state: 'part', banked, sold: donePrice(sell), qty: sold, held, why, protected: safe };
    }
    await step(db, row, { step: 'buying' });
    lk = lockOf(row);
  }

  let buy = await find(broker, lk.buyId, backId(row, lk.n));
  if (!buy) {
    let why = stop || await bookStops(db, broker, at);
    if (!why && at - lk.soldAt >= BUY_MS) why = `it could not be ${said(row).back} within 5 minutes`;
    if (!why && sessionAt(at) !== 'regular') why = 'the market closed first';
    if (!why && row.side === 'short') why = await borrow(broker, row);
    if (!why) {
      const px = await priceNow(broker, row, at, lk.sold), long = row.side !== 'short', s = Number(row.stop), t = row.target == null ? null : Number(row.target);
      if (long ? px <= s + 0.01 : px >= s - 0.01) why = `the price (${usd(px)}) had already reached the stop, ${usd(s)}`;
      else if (t != null && (long ? px >= t - 0.01 : px <= t + 0.01)) why = `the price (${usd(px)}) had already reached the target, ${usd(t)}`;
    }
    if (why) return finish(db, broker, row, at, null, why);
    try { buy = await send(broker, backOrder(row, lk.qty, backId(row, lk.n))); }
    catch (e) { return finish(db, broker, row, at, null, 'Alpaca said: ' + e.message); }
    if (!buy) return soon;
    again = false;
  }
  if (lk.buyId !== buy.id) await step(db, row, { buyId: buy.id });
  buy = await settled(broker, buy, pause);
  // Shares without a stop, or an exit due, never wait for the rest of the order.
  const late = !ENDED.has(buy.status) && (stop || at - lk.soldAt >= BUY_MS || (again && doneQty(buy) > 0));
  if (late) buy = await cancel(broker, buy, pause);
  if (!ENDED.has(buy.status)) return soon;
  const full = doneQty(buy) >= lk.qty - 1e-6;
  return finish(db, broker, row, at, doneQty(buy) > 0 ? buy : null, full ? null : stop || (late ? 'the rest of the order took too long' : 'Alpaca ended the order (' + buy.status + ')'));
}

/** The minute check's part: carry on a lock under way, or start one that waited for the open. → { protected } or null (nothing to do). */
export async function lockTick(db, broker, row, at, { why = null, position = null, open = false, pause = PAUSE } = {}) {
  const lk = lockOf(row);
  if (!lk) return null;
  if (lk.step === 'asked') {
    if (!open) return null;
    const stop = why || (row.status !== 'held' || !position ? 'the position is not open' : await cannot(db, broker, row, position, at));
    if (stop) {
      await drop(db, row);
      await say(db, row, at, 'not', `The profit on ${row.symbol} was not locked in at the open: ${stop}. Nothing was sold.`);
      return null;   // the check goes on with this trade as usual
    }
    await step(db, row, { step: 'selling', from: at });
  }
  const out = await runLock(db, broker, row, at, { stop: lk.step === 'asked' ? null : why, pause, again: lk.step !== 'asked' });
  // A trade that ended as sold is not read again by the next check, so its fills go in the record now.
  if (out.state !== 'soon') await record(db, broker, row, at).catch((e) => console.warn('Helios lock in profit, recording the fills:', e.message));
  return out;
}

/** After a lock's last step: its fills in the record now, not a minute later, and the Helios tab counts the book again. */
async function record(db, broker, row, at) {
  const [rows, held, open] = await Promise.all([liveIntents(db), broker.positions(), broker.orders()]);
  await syncIntents(db, broker, [...rows.filter((r) => r.client_id !== row.client_id), row], held, open, at);
  await db.prepare("UPDATE bot_state SET snapshot = json_set(COALESCE(snapshot, '{}'), '$.recount', 1) WHERE id = 1").run();
}

/** One request on one book, inside its queue (service.js) → the answer at the top. */
export async function manualLock(env, { id, undo = false, note = null }, broker, now = Date.now(), { pause = PAUSE } = {}) {
  const db = env.DB, row = await db.prepare('SELECT * FROM bot_order_intents WHERE client_id = ?').bind(id).first();
  if (!row) return no('Helios has no such trade', 404);
  const lk = lockOf(row);
  if (undo) {
    if (!lk) return no(`${row.symbol} has no profit waiting to be locked in`);
    if (lk.step !== 'asked') return no(`${row.symbol} is being sold and bought back now`);
    await drop(db, row);
    await say(db, row, now, 'undo', `Tony withdrew locking in the profit on ${row.symbol}.`, { quiet: true });
    return { ok: true, state: 'open', symbol: row.symbol };
  }
  if (row.status !== 'held') return no(row.status === 'closing' ? `${row.symbol} is already closing` : row.status === 'working' ? `${row.symbol}'s entry is still filling. Try again once it has` : `${row.symbol} is already closed`);
  if (lk) return no(lk.step === 'asked' ? `${row.symbol}'s profit is already set to be locked in at the open` : `${row.symbol} is being sold and bought back now`);
  if (JSON.parse(row.order_body || '{}').manual?.at) return no(`You asked to close ${row.symbol}. Keep it open first`);
  let position, orders;
  try { [position, orders] = await Promise.all([broker.position(row.symbol), broker.orders()]); }
  catch (e) { return no('Alpaca could not be read, so nothing was sent: ' + e.message, 502); }
  if (!position || position.side !== row.side) return no(`Alpaca no longer holds ${row.symbol}. The journal catches up within a minute`);
  if (orders.some((o) => o.client_order_id === id && Number(o.qty) > doneQty(o))) return no(`${row.symbol}'s entry is still filling. Try again once it has`);
  const split = await settleSplits(db, broker, [row], [position], now, { refit: false });
  if (split.waiting.size || split.unfit.size) return no(`${row.symbol} just split and its orders are still being moved to the new shares. Try again later`);

  const open = sessionAt(now) === 'regular', n = (locksOf(row).at(-1)?.n || 0) + 1, qty = Math.abs(Number(position.qty)), base = { n, at: now, qty, ...(note ? { note } : {}) };
  let stop;
  try { stop = open ? await cannot(db, broker, row, position, now) : await queueStops(db, row, position); }
  catch (e) { return no('Alpaca could not be read, so nothing was sent: ' + e.message, 502); }
  if (stop) return no(`${row.symbol} cannot be locked in: ${stop}`);
  if (!open) {
    await save(db, row, (h) => { h.lock = { ...base, step: 'asked' }; });
    await say(db, row, now, 'asked', `Tony asked to lock in the profit on ${row.symbol}. It goes at the next open, if the position is still in profit then; its stop stays on until then.`, { quiet: true, qty });
    return { ok: true, state: 'queued', symbol: row.symbol };
  }
  await save(db, row, (h) => { h.lock = { ...base, step: 'selling', from: now }; });
  await say(db, row, now, 'asked', `Tony asked to lock in the profit on ${row.symbol}: ${said(row).sell} ${sh(qty)} at the market and ${said(row).again}.`, { quiet: true, qty });
  let out;
  try { out = await runLock(db, broker, row, now, { pause }); }
  catch (e) { console.warn('Helios lock in profit:', e.message); out = { state: 'soon' }; }   // saved: the minute check carries on
  try { await record(db, broker, row, now); }
  catch (e) { console.warn('Helios lock in profit, recording the fills:', e.message); }   // the minute check records them
  if (out.state === 'gone') return no(`${row.symbol}'s stop or target filled first. The journal catches up within a minute`);
  const { state, sold, bought, banked, back, why } = out;
  return { ok: true, state, symbol: row.symbol, ...(state === 'locked' || state === 'sold' ? { sold, bought: bought ?? null, banked, qty: back || qty } : state === 'part' ? { sold, bought: null, banked, qty: out.qty, held: out.held } : {}), ...(why ? { why } : {}) };
}
/** Outside market hours only the switches are checked; money, price and time are checked at the open. */
async function queueStops(db, row, position) {
  const [{ settings }, state] = await Promise.all([readSettings(db), readBotState(db)]);
  if (settings.mode !== 'paper') return 'Helios is off';
  if (state.killPending) return 'the kill switch is closing every position';
  if (state.halted) return 'Helios is stopped (' + state.halted + ')';
  if (settings.paused) return 'Helios is paused';
  const px = Number(position.current_price), avg = Math.abs(Number(position.avg_entry_price));
  return (row.side === 'short' ? avg - px : px - avg) > 0 ? null : `it is not in profit (${usd(px)} now, ${usd(avg)} paid)`;
}
