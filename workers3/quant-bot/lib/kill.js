import { paperBroker } from './alpaca.js';
import { nyClock } from '../core/clock.js';
import { json } from './lab.js';

export const HALTED = 'Tony pressed the kill switch';

/** The kill latch on one book: halted and kill_pending, journaled. No broker call (audit 2026-12-22 finding 4: worker.js
 *  killBoth latches BOTH books with this before it waits on either broker). */
export async function latchKill(db, now, label = null) {
  await db.batch([
    db.prepare('UPDATE bot_state SET halted = ?, kill_pending = 1 WHERE id = 1').bind(HALTED),
    db.prepare('INSERT INTO bot_events (event_key, ts, day, kind, why) VALUES (?, ?, ?, ?, ?)')
      .bind('kill-' + crypto.randomUUID(), now, nyClock(now).date, 'guard', HALTED + (label ? ' (' + label + ')' : '')),
  ]);
}

export async function killBot(env, body, { now = Date.now(), broker: client, latched = false } = {}) {
  if (body?.confirm !== true) return json({ ok: false, error: 'Confirm the Helios kill switch first' }, 400);
  if (!latched) await latchKill(env.DB, now);
  if (!client && env.EXECUTION) return env.EXECUTION.getByName('account').liquidate();
  return flattenPaper(env, { broker: client, now });
}

/** Audit finding 4: Alpaca's bulk close answers each symbol with its closing order; that order id goes on the trade (its
 *  close_id), so the closing fill is matched to the trade like any exit (lib/orders.js syncIntents) and never left as a gap. */
async function attachCloses(db, rows, now) {
  const ok = (rows || []).filter((r) => r && r.status < 300 && r.symbol && r.body && r.body.id);
  if (!ok.length) return;
  await db.batch(ok.map((r) => db.prepare("UPDATE bot_order_intents SET status = 'closing', close_id = ?, order_body = json_set(COALESCE(order_body, '{}'), '$.closeWhy', ?) " +
    "WHERE symbol = ? AND status IN ('held','closing')").bind(r.body.id, 'Closed by the kill switch', r.symbol)));
}

/** Audit finding 4: the kill switch's bounded, restartable recheck on one book. Reads positions and open orders; when both
 *  are empty it clears kill_pending ONLY (the book stays halted until Tony resumes it). When positions remain, a symbol with
 *  no working closing order is closed again at most once every RECLOSE_MS (so a recheck can never stack competing closes);
 *  a symbol whose close is still working is left to fill. Never resumes trading. → the report (also kept as killReport). */
export const RECLOSE_MS = 5 * 60_000;
export async function recheckKill(env, broker, now = Date.now()) {
  const db = env.DB;
  const state = await db.prepare('SELECT halted, kill_pending, snapshot FROM bot_state WHERE id = 1').first();
  if (!state || !state.kill_pending) return { ok: true, pending: false, halted: !!state?.halted };
  let prior = {}; try { prior = JSON.parse(state.snapshot || '{}').killReport || {}; } catch (e) { prior = {}; }
  const problems = [];
  let positions = null, orders = null, reclosed = [];
  try { positions = await broker.positions(); } catch (e) { problems.push('Read remaining positions: ' + e.message); }
  try { orders = await broker.orders(); } catch (e) { problems.push('Read remaining orders: ' + e.message); }
  if (Array.isArray(positions) && Array.isArray(orders) && positions.length && now - (Number(prior.reclosedAt) || 0) >= RECLOSE_MS) {
    const closing = new Set(orders.filter((o) => ['buy_to_close', 'sell_to_close'].includes(o.position_intent) || o.type === 'market').map((o) => o.symbol));
    for (const p of positions.filter((x) => !closing.has(x.symbol)).slice(0, 10)) {
      try { const r = await broker.close(p.symbol); if (r && r.id) { reclosed.push(p.symbol); await attachCloses(db, [{ symbol: p.symbol, status: 200, body: r }], now); } }
      catch (e) { problems.push('Closing ' + p.symbol + ': ' + e.message); }
    }
  }
  const flat = positions?.length === 0 && orders?.length === 0;
  const report = { ...prior, ok: flat, halted: true, checkedAt: now, ...(flat ? { flatAt: now } : {}),
    positions: Array.isArray(positions) ? positions.map((p) => ({ symbol: p.symbol, qty: p.qty, side: p.side })) : null,
    orders: Array.isArray(orders) ? orders.map((o) => ({ id: o.id, symbol: o.symbol, status: o.status })) : null,
    problems, ...(reclosed.length ? { reclosed, reclosedAt: now } : {}) };
  await db.prepare("UPDATE bot_state SET kill_pending = ?, snapshot = json_patch(COALESCE(snapshot,'{}'), ?) WHERE id = 1 AND kill_pending = 1")
    .bind(flat ? 0 : 1, JSON.stringify({ killReport: report })).run();
  return { ...report, pending: !flat };
}

export async function flattenPaper(env, { broker: client, now = Date.now() } = {}) {
  const db = env.DB;
  let canceled = null, closing = null, positions = null, orders = null;
  const problems = [];
  try {
    const broker = client || paperBroker(env);
    async function step(label, action) {
      try { return await action(); } catch (error) { problems.push(label + ': ' + error.message); return null; }
    }
    const cancel = await step('Cancel open orders', () => broker.cancelAll());
    const liquidation = await step('Close positions', () => broker.closeAll());
    canceled = Array.isArray(cancel) ? cancel.filter((row) => row.status < 300).length : null;
    closing = Array.isArray(liquidation) ? liquidation.filter((row) => row.status < 300).map((row) => row.symbol) : null;
    if (Array.isArray(cancel)) for (const row of cancel) if (row.status >= 300) problems.push('Order ' + row.id + ' returned ' + row.status);
    if (Array.isArray(liquidation)) for (const row of liquidation) if (row.status >= 300) problems.push('Closing ' + row.symbol + ' returned ' + row.status);
    if (Array.isArray(liquidation)) await attachCloses(db, liquidation, now).catch((e) => problems.push('Record the closing orders: ' + e.message));
    const [leftPositions, leftOrders] = await Promise.all([
      step('Read remaining positions', () => broker.positions()), step('Read remaining orders', () => broker.orders()),
    ]);
    positions = Array.isArray(leftPositions) ? leftPositions.map((p) => ({ symbol: p.symbol, qty: p.qty, side: p.side })) : null;
    orders = Array.isArray(leftOrders) ? leftOrders.map((o) => ({ id: o.id, symbol: o.symbol, status: o.status })) : null;
  } catch (error) {
    problems.push(error.message);
  }
  const flat = positions?.length === 0 && orders?.length === 0;
  const result = { ok: flat, halted: true, at: now, checkedAt: now, ...(flat ? { flatAt: now } : {}), canceled, closing, positions, orders, problems };
  await db.prepare("UPDATE bot_state SET kill_pending = ?, snapshot = json_patch(COALESCE(snapshot,'{}'), ?) WHERE id = 1 AND halted = ?")
    .bind(flat ? 0 : 1, JSON.stringify({ killReport: result }), HALTED).run();
  return json(result, flat ? 200 : 502);
}
