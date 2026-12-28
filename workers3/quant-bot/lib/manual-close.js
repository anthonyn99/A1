// Tony closes one of Helios's open positions himself (2026-12-28; A1-Priv docs/TradeHub/open-positions.md):
//
//   POST /trades/close   { id, book: 'paper' | 'live', confirm: true, by: 'tony' }   close it
//                        { ..., undo: true }                                         withdraw a request not sent yet
//     → { ok, state }    closed (filled and recorded) | sent (Alpaca has the order) | soon (the minute check finishes it)
//                        | queued (the market is closed: it goes at the next open) | open (withdrawn)
//
// Only the Journal's button sends it: Iris cannot press it, and nothing in Helios calls it. The request is kept on the
// order's row (order_body.manual), so an exit Alpaca does not take at once is tried again by the minute check
// (lib/paper-cycle.js), and the stop stays on until the exit goes. The exit itself is every exit's (lib/orders.js
// closeIntent), run in the book's own queue (service.js), so it never competes with the bot's.
import { json } from './lab.js';
import { sessionAt } from '../core/clock.js';
import { closeIntent, liveIntents, syncIntents } from './orders.js';
import { readBotState, readSettings } from './state.js';
import { LIVE_LABEL, liveBroker, liveConfigured, liveEnv } from './live.js';
import { paperBroker } from './alpaca.js';

/** The exit's reason, on its Activity line, its alert and the trade: how a trade is known as closed by Tony. */
export const MANUAL_WHY = 'Closed manually by Tony';
/** When Tony asked to close this row's position (ms), or null. */
export function manualAsk(row) {
  try { return Number(JSON.parse(row.order_body || '{}').manual?.at) || null; } catch (e) { return null; }
}

const TRIES = 5, PAUSE = 600;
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
export async function manualClose(env, { id, undo = false }, broker, now = Date.now(), { pause = PAUSE } = {}) {
  const db = env.DB;
  const row = await db.prepare('SELECT * FROM bot_order_intents WHERE client_id = ?').bind(id).first();
  if (!row) return no('Helios has no such trade', 404);
  if (row.status === 'closing') return no(`${row.symbol} is already closing`);
  if (!['held', 'working'].includes(row.status)) return no(`${row.symbol} is already closed`);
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

  await db.prepare("UPDATE bot_order_intents SET order_body = json_set(COALESCE(order_body, '{}'), '$.manual', json(?)) WHERE client_id = ?").bind(JSON.stringify({ at: now }), id).run();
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

export async function postCloseTrade(env, body, { broker = null, now = Date.now(), pause } = {}) {
  if (body?.confirm !== true || body?.by !== 'tony') return json({ ok: false, error: 'Only Tony closes a position by hand, and confirms it first' }, 400);
  if (typeof body.id !== 'string' || !body.id || body.id.length > 200 || !['paper', 'live'].includes(body.book)) return json({ ok: false, error: 'Which trade, and in which book?' }, 400);
  const live = body.book === 'live', ask = { id: body.id, undo: body.undo === true };
  if (live && !liveConfigured(env)) return json({ ok: false, error: LIVE_LABEL + ' is not set up' }, 409);
  const out = !broker && env.EXECUTION ? await env.EXECUTION.getByName(live ? 'live' : 'account')[live ? 'liveCloseTrade' : 'closeTrade'](ask)
    : await manualClose(live ? liveEnv(env) : env, ask, broker || (live ? liveBroker(env) : paperBroker(env)), now, { pause });
  const { status = 200, ...answer } = out;
  return json(answer, status);
}
