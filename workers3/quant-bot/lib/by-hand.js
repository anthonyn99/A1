// Tony's own hand on one of Helios's open positions (2026-12-28; A1-Priv docs/TradeHub/open-positions.md). All take
// { id, book: 'paper' | 'live', confirm: true, by: 'tony' }:
//
//   POST /trades/close    close it, with { note } (why, in his words; optional); { undo: true } withdraws a request not sent yet
//     → { ok, state }     closed (filled and recorded) | sent (Alpaca has the order) | soon (the minute check finishes it)
//                         | queued (the market is closed: it goes at the next open) | open (withdrawn)
//   POST /trades/note     { note }: write or change why he closed it, before or after it fills (empty clears it)
//     → { ok, note }        A1-Priv tools/strat/tony-hand.mjs reads it: Helios remembers it as context
//   POST /trades/levels   { stop?, target? }: move its stop loss and take profit
//     → { ok, stop, target, soon? }   the levels now; `error` says what did not move (the other may have)
//   POST /trades/lock     sell it to bank the profit and buy it back with the same levels (lib/lock.js)
//
// Only the position window's buttons send them: Iris cannot press those, and nothing in Helios calls this. A close asked
// for is kept on the order's row (order_body.manual: { at, note }), so an exit Alpaca does not take at once is tried again by the minute
// check (lib/paper-cycle.js), and the stop stays on until the exit goes. The levels are kept there too (order_body.hand):
// a stop set by hand stays where he put it (no trailing, no breakeven move), looser than the plan's if he chose so, and a
// target with no order at Alpaca (`watch`) is watched by the minute check. The orders are the bot's own (lib/orders.js),
// changed in the book's own queue (service.js), so nothing here competes with the cycle.
import { json } from './lab.js';
import { sessionAt } from '../core/clock.js';
import { closeIntent, handOf, isStop, isTarget, liveIntents, lockBusy, moveExit, priceText, restoreProtection, splitsOf, syncIntents, tick, withConfirm, withLeg } from './orders.js';
import { settleSplits } from './splits.js';
import { manualLock } from './lock.js';
import { logEvent, readBotState, readSettings } from './state.js';
import { LIVE_LABEL, liveBroker, liveConfigured, liveEnv } from './live.js';
import { paperBroker } from './alpaca.js';

/** The exit's reason, on its Activity line, its alert and the trade: how a trade is known as closed by Tony. */
export const MANUAL_WHY = 'Closed manually by Tony';
/** When Tony asked to close this row's position (ms), or null. */
export function manualAsk(row) {
  try { return Number(JSON.parse(row.order_body || '{}').manual?.at) || null; } catch (e) { return null; }
}

/** Why he closed it, as kept: up to NOTE_MAX characters, line breaks his own; null for none. */
export const NOTE_MAX = 1000;
export const noteText = (x) => (typeof x === 'string' && x.replace(/\r\n?/g, '\n').trim().slice(0, NOTE_MAX).trim()) || null;

const TRIES = 5, PAUSE = 600;
const splitting = (row) => `${row.symbol} just split and Alpaca has not changed the shares yet. Try again later`;
const no = (error, status = 409) => ({ ok: false, error, status });

/** The closing order's fills, once they cover the position; null when they have not all come within a few seconds. */
async function filled(broker, orderId, qty, at, pause) {
  for (let i = 0; i < TRIES; i++) {
    if (i) await new Promise((done) => setTimeout(done, pause));
    const all = broker.fillsAll ? (await broker.fillsAll(at - 60_000, 2)).fills : await broker.fills(at - 60_000);
    const own = all.filter((f) => f.order_id === orderId), sum = own.reduce((a, f) => a + Number(f.qty), 0);
    if (sum >= qty - 1e-6) return { qty: sum, price: own.reduce((a, f) => a + Number(f.qty) * Number(f.price), 0) / sum };
  }
  return null;
}

/** One request on one book, inside its queue → the answer above. */
export async function manualClose(env, { id, undo = false, note = null }, broker, now = Date.now(), { pause = PAUSE } = {}) {
  const db = env.DB;
  const row = await db.prepare('SELECT * FROM bot_order_intents WHERE client_id = ?').bind(id).first();
  if (!row) return no('Helios has no such trade', 404);
  if (row.status === 'closing') return no(`${row.symbol} is already closing`);
  if (!['held', 'working'].includes(row.status)) return no(`${row.symbol} is already closed`);
  if (lockBusy(row)) return no(`${row.symbol}'s profit is being locked in now. Try again in a moment`);
  if (undo) {
    await db.prepare("UPDATE bot_order_intents SET order_body = json_remove(order_body, '$.manual') WHERE client_id = ? AND order_body IS NOT NULL").bind(id).run();
    return { ok: true, state: 'open', symbol: row.symbol };
  }
  const [{ settings }, state] = await Promise.all([readSettings(db), readBotState(db)]);
  if (settings.mode !== 'paper') return no('Helios is off, so it cannot see a close through. Turn it on first');
  if (state.killPending) return no('The kill switch is already closing every position');
  let positions, orders;
  try { [positions, orders] = await Promise.all([broker.positions(), broker.orders()]); }
  catch (e) { return no('Alpaca could not be read, so nothing was sent: ' + e.message, 502); }
  const position = positions.find((p) => p.symbol === row.symbol && p.side === row.side);
  if (!position) return no(`Alpaca no longer holds ${row.symbol}. The journal catches up within a minute`);
  if ((await settleSplits(db, broker, [row], [position], now, { refit: false })).waiting.size) return no(splitting(row));

  await db.prepare("UPDATE bot_order_intents SET order_body = json_set(json_remove(COALESCE(order_body, '{}'), '$.lock'), '$.manual', json(?)) WHERE client_id = ?").bind(JSON.stringify({ at: now, ...(note ? { note } : {}) }), id).run();
  const done = (state, extra) => ({ ok: true, state, symbol: row.symbol, ...extra });
  if (sessionAt(now) !== 'regular') return done('queued');
  // An entry still filling: the minute check cancels the rest of it first, then closes what was bought.
  if (orders.some((o) => o.client_order_id === id && Number(o.qty) > Number(o.filled_qty || 0))) return done('soon');
  const asked = await db.prepare('SELECT * FROM bot_order_intents WHERE client_id = ?').bind(id).first();
  if (!(await closeIntent(db, broker, asked, MANUAL_WHY, now, orders))) return done('soon');

  // Alpaca has it. A market order fills in a moment, so the journal can have the result now, not at the next check.
  try {
    const { close_id: orderId } = await db.prepare('SELECT close_id FROM bot_order_intents WHERE client_id = ?').bind(id).first();
    const fill = orderId ? await filled(broker, orderId, Math.abs(Number(position.qty)), now, pause) : null;
    if (!fill) return done('sent');
    const [rows, held, open] = await Promise.all([liveIntents(db), broker.positions(), broker.orders()]);
    await syncIntents(db, broker, rows, held, open, Date.now());
    // The Helios tab shows the last check's positions: this one leaves now, and the next check counts the book again.
    const left = (state.positions || []).filter((p) => p.order !== id);
    await db.prepare("UPDATE bot_state SET snapshot = json_set(COALESCE(snapshot, '{}'), '$.positions', json(?), '$.recount', 1) WHERE id = 1").bind(JSON.stringify(left)).run();
    return done('closed', fill);
  } catch (e) {
    console.warn('Helios manual close, recording the fill:', e.message);   // the minute check records it
    return done('sent');
  }
}

/** Why he closed it, written or changed on its own: only a trade he closed, or asked to. */
export async function manualNote(env, { id, note }) {
  const r = await env.DB.prepare("UPDATE bot_order_intents SET order_body = CASE WHEN ?1 IS NULL THEN json_remove(order_body, '$.manual.note') ELSE json_set(order_body, '$.manual.note', ?1) END WHERE client_id = ?2 AND json_extract(order_body, '$.manual.at') IS NOT NULL").bind(note, id).run();
  if (r.meta.changes) return { ok: true, note };
  // One that ended because its shares were not bought back (lib/lock.js): the reason is the lock's.
  const l = await env.DB.prepare("UPDATE bot_order_intents SET order_body = json_set(order_body, '$.locks[#-1].note', ?1) WHERE client_id = ?2 AND status = 'closed' AND json_extract(order_body, '$.locks[#-1].result') = 'sold'").bind(note, id).run();
  return l.meta.changes ? { ok: true, note } : no('Only a trade you closed by hand has a reason', 404);
}

const usd = (p) => '$' + priceText(p);

const withHand = (body, hand) => { const h = JSON.parse(body || '{}'); return JSON.stringify({ ...h, hand: { ...(h.hand || {}), ...hand } }); };

/** Move the stop and the target of one position, inside its book's queue. */
export async function manualLevels(env, { id, stop = null, target = null }, broker, now = Date.now(), { pause = PAUSE } = {}) {
  const db = env.DB, read = () => db.prepare('SELECT * FROM bot_order_intents WHERE client_id = ?').bind(id).first();
  let row = await read();
  if (!row) return no('Helios has no such trade', 404);
  if (lockBusy(row)) return no(`${row.symbol}'s profit is being locked in now. Try again in a moment`);
  if (row.status !== 'held') return no(row.status === 'closing' ? `${row.symbol} is already closing` : row.status === 'working' ? `${row.symbol}'s entry is still filling. Try again once it has` : `${row.symbol} is already closed`);
  const [{ settings }, state] = await Promise.all([readSettings(db), readBotState(db)]);
  if (settings.mode !== 'paper') return no('Helios is off, so it cannot look after new levels. Turn it on first');
  if (state.killPending) return no('The kill switch is already closing every position');
  let position;
  try { position = await broker.position(row.symbol); } catch (e) { return no('Alpaca could not be read, so nothing was changed: ' + e.message, 502); }
  if (!position || position.side !== row.side) return no(`Alpaca no longer holds ${row.symbol}. The journal catches up within a minute`);
  const split = await settleSplits(db, broker, [row], [position], now);   // his levels are typed on today's shares, so the trade is first
  if (split.waiting.size) return no(splitting(row));
  if (split.unfit.size) return no(`${row.symbol} just split and its orders are still being moved to the new shares. Try again in a minute`);

  const long = row.side !== 'short', px = Number(position.current_price), wasStop = Number(row.stop), wasTarget = row.target == null ? null : Number(row.target);
  const s = stop == null ? null : tick(stop), t = target == null ? null : tick(target);
  if (!(px > 0)) return no(`There is no price for ${row.symbol} right now, so the new levels cannot be checked`, 502);
  if (s != null && !(s > 0 && (long ? s < px : s > px))) return no(`The stop has to be ${long ? 'below' : 'above'} the price now, ${usd(px)}. To get out at once, close the position`, 400);
  if (t != null && !(t > 0 && (long ? t > px : t < px))) return no(`The target has to be ${long ? 'above' : 'below'} the price now, ${usd(px)}. To get out at once, close the position`, 400);

  const problems = [];
  let soon = false, moved = false;
  const save = async (sets, hand, order, unsure) => {
    const body = (unsure ? (x) => withConfirm(x, sets[0]) : (x) => x)(withHand(order ? withLeg(row, order) : row.order_body, { ...hand, ...(order ? { ids: { ...handOf(row)?.ids, [sets[0]]: order.id } } : {}), at: now }));
    await db.prepare(`UPDATE bot_order_intents SET stop0 = COALESCE(stop0, stop), ${sets[0]} = ?, order_body = ? WHERE client_id = ?`).bind(sets[1], body, id).run();
    row = await read();
    moved = true;
  };
  const note = (what, why, price) => logEvent(db, { key: `hand-${what}-${id}-${now}`, ts: now, kind: 'stop-move', symbol: row.symbol, side: row.side, qty: Math.abs(Number(position.qty)), price, strategy: row.strategy, version: row.version, why });
  try {
    if (s != null && s !== wasStop) {
      const r = await moveExit(broker, row, isStop, 'stop_price', s, pause);
      if (r.error) problems.push(`The stop stays at ${usd(wasStop)}. ${r.error}`);
      else {
        await save(['stop', s], { stop: s }, r.order, r.soon);
        // No stop is resting (a fraction's ends with each day): the new one goes on now, or at the next open's first check.
        if (r.none) soon = !(sessionAt(now) === 'regular' && await restoreProtection(db, broker, row, now, position, await broker.orders()).catch(() => false)) || soon;
        if (r.none) row = await read();
        soon = soon || !!r.soon;
        await note('stop', `Stop moved by Tony to ${usd(s)}, from ${usd(wasStop)}`, s);
      }
    }
    if (t != null && t !== wasTarget) {
      const r = await moveExit(broker, row, isTarget, 'limit_price', t, pause);
      if (r.error) problems.push(`The target stays ${wasTarget == null ? 'off' : 'at ' + usd(wasTarget)}. ${r.error}`);
      else {
        await save(['target', t], { target: t, watch: !!r.none }, r.order, r.soon);
        soon = soon || !!r.soon;
        await note('target', wasTarget == null ? `Target set by Tony at ${usd(t)}` : `Target moved by Tony to ${usd(t)}, from ${usd(wasTarget)}`, t);
      }
    }
  } catch (e) { problems.push(e.message); }
  if (moved) await db.prepare("UPDATE bot_state SET snapshot = json_set(COALESCE(snapshot, '{}'), '$.recount', 1) WHERE id = 1").run();   // the Helios tab's positions follow at the next check
  const out = { symbol: row.symbol, stop: Number(row.stop), target: row.target == null ? null : Number(row.target), ...(soon ? { soon } : {}) };
  return problems.length ? { ok: false, ...out, error: problems.join(' '), status: 502 } : { ok: true, ...out };
}

/** A target only the bot watches (no order at Alpaca for it): why this position closes now, or null. */
export function handTarget(row, position) {
  const h = handOf(row), t = Number(row.target), px = Number(position?.current_price);
  let alone = false; try { alone = JSON.parse(row.order_body || '{}').watch === true; } catch (e) { alone = false; }   // its order went with the old stop (lib/orders.js restoreProtection)
  if (!(h?.watch || alone || splitsOf(row).at(-1)?.watch) || !(t > 0) || !(px > 0) || !(row.side === 'short' ? px <= t : px >= t)) return null;
  return `TP hit: the target${Number(h?.target) > 0 ? ' Tony set' : ''}, ${usd(t)}, was reached; closed`;
}

/** Every route: checked here, run in the book's own queue. */
async function send(env, body, ask, live, method, run, { broker = null, now = Date.now(), pause } = {}) {
  if (body?.confirm !== true || body?.by !== 'tony') return json({ ok: false, error: 'Only Tony changes a position by hand, and confirms it first' }, 400);
  if (typeof body.id !== 'string' || !body.id || body.id.length > 200 || !['paper', 'live'].includes(body.book)) return json({ ok: false, error: 'Which trade, and in which book?' }, 400);
  if (live && !liveConfigured(env)) return json({ ok: false, error: LIVE_LABEL + ' is not set up' }, 409);
  const out = !broker && env.EXECUTION ? await env.EXECUTION.getByName(live ? 'live' : 'account')[method](ask, live)
    : await run(live ? liveEnv(env) : env, ask, broker || (live ? liveBroker(env) : paperBroker(env)), now, { pause });
  const { status = 200, ...answer } = out;
  return json(answer, status);
}
export const postCloseTrade = (env, body, opts) => send(env, body, { id: body?.id, undo: body?.undo === true, note: noteText(body?.note) }, body?.book === 'live', 'closeTrade', manualClose, opts);
export const postLock = (env, body, opts) => send(env, body, { id: body?.id, undo: body?.undo === true, note: noteText(body?.note) }, body?.book === 'live', 'lockTrade', manualLock, opts);   // lib/lock.js
export const postNote = (env, body, opts) => send(env, body, { id: body?.id, note: noteText(body?.note) }, body?.book === 'live', 'tradeNote', manualNote, opts);
export function postLevels(env, body, opts) {
  const num = (x) => (x == null ? null : typeof x === 'number' && Number.isFinite(x) && x > 0 && x < 1e6 ? x : NaN);
  const ask = { id: body?.id, stop: num(body?.stop), target: num(body?.target) };
  if (Number.isNaN(ask.stop) || Number.isNaN(ask.target) || (ask.stop == null && ask.target == null)) return json({ ok: false, error: 'Give a stop or a target price' }, 400);
  return send(env, body, ask, body?.book === 'live', 'tradeLevels', manualLevels, opts);
}
