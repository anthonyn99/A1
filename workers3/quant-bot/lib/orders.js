import { nyClock } from '../core/clock.js';
import { expectAt } from '../core/forecast.js';
import { scaleShares } from '../core/trail.js';
import { scaleShares as stepShares } from '../core/size-learn.js';
import { checkCandidate } from './evaluate.js';
import { fractionalOK, floorFraction, MIN_NOTIONAL } from '../core/risk-book.js';
import { logEvent, logEvents, readBotState, readSettings } from './state.js';
import { earningsGuard } from './context.js';
import { weekOf } from './live-guard.js';

const OPEN = "'reserved','working','held','closing'";
const ENDED = new Set(['canceled', 'expired', 'rejected', 'suspended', 'done_for_day']);
const CANCEL_FINAL = new Set(['canceled', 'expired', 'rejected', 'filled']);
export const WORKING = new Set(['accepted', 'new', 'partially_filled', 'pending_new', 'held', 'pending_cancel', 'pending_replace']);
const ACTIVE = new Set(['accepted', 'new', 'partially_filled', 'pending_new', 'pending_replace']);
const OPEN_ACTION = { long: 'buy', short: 'sell' };
const CLOSE_ACTION = { long: 'sell', short: 'buy' };
const MIN = 60000;
export const FILL_PAGES = 3, FILL_OVERLAP = 5 * MIN;

/** The regular session only: Alpaca takes a fraction outside it only as a limit, and a fraction's stop is a DAY order. */
const regularSession = (s) => !!s && s.open === true && s.minutes >= s.openMin && s.minutes < s.closeMin;

export const clientId = (p) => ['nc', p.strategy, p.version, p.symbol, p.barTime].join('-');

function limitOrder(p, qty, id) {
  const frac = Number.isFinite(qty) && !Number.isInteger(qty);
  if (frac && p.side !== 'long') throw new Error('Alpaca does not sell a fraction of a share short');
  if (!(p.price >= 1) || !(frac ? qty > 0 : Number.isInteger(qty) && qty >= 1) || !(p.stop > 0) ||
      (p.side === 'long' ? p.stop > p.price - 0.0099 || (p.target != null && p.target < p.price + 0.0099)
        : p.stop < p.price + 0.0099 || (p.target != null && p.target > p.price - 0.0099))) {
    throw new Error('The limit entry and protective orders need valid prices at least one cent apart');
  }
  // 2026-12-22: a fraction is a plain DAY limit (Alpaca puts no bracket on one); its stop goes on right after the fill
  // (restoreProtection, as a DAY stop) and its target is the bot's (core/live-signal.js exitReason `legless`).
  if (frac) return { symbol: p.symbol, qty: String(qty), side: OPEN_ACTION[p.side], position_intent: OPEN_ACTION[p.side] + '_to_open',
    type: 'limit', time_in_force: 'day', client_order_id: id, limit_price: p.price.toFixed(2) };
  return { symbol: p.symbol, qty: String(qty), side: OPEN_ACTION[p.side], position_intent: OPEN_ACTION[p.side] + '_to_open',
    type: 'limit', time_in_force: p.side === 'short' ? 'day' : 'gtc', client_order_id: id, limit_price: p.price.toFixed(2),
    order_class: p.target == null ? 'oto' : 'bracket', stop_loss: { stop_price: p.stop.toFixed(2) },
    ...(p.target == null ? {} : { take_profit: { limit_price: p.target.toFixed(2) } }) };
}

export async function liveIntents(db) {
  return (await db.prepare('SELECT * FROM bot_order_intents WHERE status IN (' + OPEN + ')').all()).results;
}

/** What Helios keeps on a trade's order_body beside Alpaca's own order: whatever rebuilds the body from an order carries all
 *  of it. (exitDue and scaleTries were missing until 2026-12-29, so an exit waiting on its stop's cancel could be forgotten.) */
export const KEPT = ['scaled', 'scaleTries', 'closeWhy', 'manual', 'hand', 'night', 'check', 'bench', 'splits', 'moved', 'confirm', 'exitDue', 'watch', 'lock', 'locks'];
export const keptOf = (body) => Object.fromEntries(KEPT.filter((k) => body?.[k]).map((k) => [k, body[k]]));

async function updateOrder(db, row, order) {
  const held = Number(order.filled_qty) > 0;
  const status = row.close_id ? 'closing' : held ? 'held' : ENDED.has(order.status) ? 'failed' : 'working';
  const prev = row.order_body ? JSON.parse(row.order_body) : {}, preceding = prev.legs || [];
  const legs = [...new Map([...preceding, ...(order.legs || [])].map((leg) => [leg.id, leg])).values()];
  await db.prepare("UPDATE bot_order_intents SET broker_id = ?, opened = COALESCE(opened, ?), order_body = ?, status = ? WHERE client_id = ?")
    .bind(order.id, held ? Date.parse(order.filled_at || order.updated_at) || row.requested : null, JSON.stringify({ ...order, legs, ...keptOf(prev) }), status, row.client_id).run();
}

/** Batch 12 AQ4: the entry's forecast record (core/forecast.js expectAt) as JSON, or null for a row without one.
 *  2026-12-13: `check` (checkNote below) is what the pre-order check saw, kept beside the forecast, so a passed check can be
 *  told from one that could not run. No extra write: it rides in the same insert. */
export function expectJson(row, p, check = null) {
  const e = expectAt(row?.forecast || null, p, row?.spec?.timeframe || null);
  return e ? JSON.stringify({ ...e, ...(check ? { check } : {}), ...(p.today ? { today: p.today } : {}), ...(p.ctx ? { ctx: p.ctx } : {}), ...(p.known ? { known: p.known } : {}) }) : null;
}

/** Audit 2026-12-22 (findings 2 and 6): the reservation itself rechecks what may have changed since the cycle read it, in
 *  the same insert: the kill latch, mode and pause (as before); on a Live entry (it carries its ramp `step`) that the
 *  strategy is still enrolled at THIS step and the week's loss limit is not latched; on a paper entry that the strategy
 *  version has not left paper or active (paused, retired, killed). A demotion, a pause or a breach that lands while a cycle is queued stops the order. */
function reserveGuards(p, now) {
  if (p.step != null) return { sql: " AND EXISTS (SELECT 1 FROM live_enroll WHERE strategy = ? AND version = ? AND status = 'live' AND step = ?) AND NOT EXISTS (SELECT 1 FROM live_week WHERE week = ? AND hit IS NOT NULL)",
    args: [p.strategy, p.version, p.step, weekOf(now)] };
  return { sql: " AND NOT EXISTS (SELECT 1 FROM strategies WHERE id = ? AND version = ? AND stage NOT IN ('paper','active'))", args: [p.strategy, p.version] };
}

/** Audit 2026-12-22 (finding 17): the price Helios decided at (the signal bar's close, core/live-signal.js `signal`), kept
 *  on the order so a fill is measured against it (implementation shortfall), never only against its own limit. An older
 *  candidate without `signal` stores none: its fills count as unknown, not as perfect. */
export const benchOf = (p, now) => (Number(p.signal) > 0 ? { price: Number(p.signal), src: 'signal close', at: now } : null);
const firstBody = (check, bench) => (check || bench ? JSON.stringify({ ...(check ? { check } : {}), ...(bench ? { bench } : {}) }) : null);

export async function submitEntry(db, broker, p, row, qty, now, check = null) {
  const id = clientId(p), order = limitOrder(p, qty, id), guard = reserveGuards(p, now), bench = benchOf(p, now);
  const add = await db.prepare(
    "INSERT OR IGNORE INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,thesis,spec,stop0,expect,order_body) " +
    "SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'reserved',?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM bot_state WHERE id = 1 AND halted IS NULL AND kill_pending = 0) AND EXISTS (SELECT 1 FROM (SELECT body FROM bot_settings ORDER BY version DESC LIMIT 1) WHERE json_extract(body, '$.mode') = 'paper' AND json_extract(body, '$.paused') = 0)" + guard.sql
  ).bind(id, p.symbol, p.strategy, p.version, p.side, p.style, qty, p.price, p.stop, p.target, p.barTime, now, p.why, p.thesis ?? null, JSON.stringify(row.spec), p.stop, expectJson(row, p, check),
    firstBody(check, bench), ...guard.args).run();
  if (!add.meta.changes) return { ok: false, why: 'The signal already has an order, the symbol is reserved, the bot is halted or paused, or the strategy is no longer cleared to trade' };
  // Finding 9: the pre-order check's note is kept on the order (order_body.check) even when there is no forecast record.
  const saved = { client_id: id, requested: now, order_body: firstBody(check, bench) };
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
/** Lock in profit (lib/lock.js): the one under way on this trade ({ n, step, ... }), or null; and the finished ones, oldest first. */
export const lockOf = (row) => { try { return (row.order_body && JSON.parse(row.order_body).lock) || null; } catch (e) { return null; } };
export const locksOf = (row) => { try { return (row.order_body && JSON.parse(row.order_body).locks) || []; } catch (e) { return []; } };
/** Its orders are at Alpaca now: nothing else touches the trade until they are done. */
export const lockBusy = (row) => ['selling', 'buying'].includes(lockOf(row)?.step);
const lockIds = (row) => [lockOf(row), ...locksOf(row)].filter(Boolean).flatMap((l) => [l.sellId, l.buyId]);
/** Every order id that is this trade's own. */
export const idsFor = (row) => new Set([row.broker_id, row.close_id, ...lockIds(row), ...legs(row.order_body ? JSON.parse(row.order_body) : null).map((o) => o.id)].filter(Boolean));
/** What Tony set by hand on this trade (lib/by-hand.js): { stop, target, watch, at }, or null. */
export const handOf = (row) => { try { return (row.order_body && JSON.parse(row.order_body).hand) || null; } catch (e) { return null; } };
/** This trade's own working exits among `orders` (their legs too), one per order, whatever replaced them included. */
export function ownExits(row, orders) {
  const known = idsFor(row), all = [...new Map(orders.flatMap(legs).map((o) => [o.id, o])).values()];
  for (const o of legs(orders.find((x) => x.id === row.broker_id))) known.add(o.id);
  return all.filter((o) => isClose(o, row) && WORKING.has(o.status) && (known.has(o.id) || known.has(o.replaces) || String(o.client_order_id || '').startsWith('stop-' + row.client_id + '-')));
}
/** The exits that were moved, by Tony (hand.ids) or by the trail (moved): Alpaca gives each a new id, which its lists can leave out. */
const movedIds = (row) => { try { const h = JSON.parse(row.order_body || '{}'); return [...Object.values(h.hand?.ids || {}), ...Object.values(h.moved || {})]; } catch (e) { return []; } };
/** This trade's exits working at Alpaca now, the held half of a bracket included (the open list can leave it out). */
export async function exitsOf(broker, row) {
  const [open, own] = await Promise.all([broker.orders(), row.broker_id ? broker.orderWithLegs(row.broker_id) : null]);
  const seen = [...open, ...(own ? [own] : [])], ids = movedIds(row).filter((id) => !seen.some((o) => o.id === id || (o.legs || []).some((l) => l.id === id)));
  return ownExits(row, [...seen, ...(await Promise.all(ids.map((id) => broker.orderWithLegs(id)))).filter(Boolean)]);
}
/** The stock splits this trade went through (lib/splits.js), oldest first: { at, from, day, ratio, fit?, watch? }. */
export const splitsOf = (row) => { try { return (row.order_body && JSON.parse(row.order_body).splits) || []; } catch (e) { return []; } };
/** New shares per share as Alpaca reported a fill at `ts`: what the stored fills were put on. */
export const splitFactor = (row, ts) => splitsOf(row).reduce((f, s) => (ts < s.from ? f * s.ratio : f), 1);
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
  // Audit 2026-12-22 (finding 8): the read pages on (at most FILL_PAGES of 100), so a burst of 100+ fills in the overlap
  // can no longer repeat the first page forever, and it looks FILL_OVERLAP back past the newest stored fill for one
  // reported late. Inserts are idempotent (the fill's own id), so the overlap never counts a fill twice.
  const after = Math.max(cursor ? cursor - FILL_OVERLAP : 0, now - 86400000);
  const fills = !rows.length ? [] : broker.fillsAll ? (await broker.fillsAll(after, FILL_PAGES)).fills : await broker.fills(after);
  for (const row of rows) {
    // After a lock its first order is history: the one that bought it back is the trade's order now.
    const current = lockBusy(row) || locksOf(row).length ? undefined : openByClient.get(row.client_id);
    if (row.status === 'reserved' || (row.status === 'working' && !current)) {
      const found = current || await broker.orderByClient(row.client_id);
      if (found) await updateOrder(db, row, found);
      else if (now - row.requested >= MIN) await db.prepare("UPDATE bot_order_intents SET status = 'failed' WHERE client_id = ?").bind(row.client_id).run();
    }
    if (row.status === 'held' && current && current.legs?.length !== (row.order_body ? JSON.parse(row.order_body).legs?.length : null)) await updateOrder(db, row, current);
    if ((row.status === 'held' || row.status === 'closing') && !heldBySymbol.has(row.symbol) && !current && !(row.status === 'held' && lockBusy(row))) {   // sold by a lock, not bought back yet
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
      const why = openSide ? entryWhy(row, fill.order_id, price) : exitWhy(row, fill.order_id, price);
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

/** 2027-01-02: the orders that closed this trade although their answer never came back (a timeout on the close, or on a stop put
 *  back): nothing of theirs was kept, so the trade stayed out of every result. Asked only when the orders it knows do not
 *  add up. One counts when it closed this symbol after this trade opened and before the next one on it, sells no more than
 *  is missing, and is either a stop under this trade's own name or a market order. */
async function lostExits(db, broker, row, known) {
  if (!broker.ended || splitsOf(row).length) return [];
  const of = (side) => [...known.values()].filter((o) => FILL_SIDE[o.side] === side).reduce((s, o) => s + (Number(o.filled_qty) || 0), 0);
  const out = OPEN_ACTION[row.side] === 'buy' ? 'sell' : 'buy', from = row.opened || row.requested;
  let gap = of(out === 'sell' ? 'buy' : 'sell') - of(out);
  if (!(gap > 0.000001)) return [];
  const next = (await db.prepare('SELECT MIN(requested) AS at FROM bot_order_intents WHERE symbol = ? AND client_id <> ? AND requested > ?').bind(row.symbol, row.client_id, row.requested).first())?.at || Infinity;
  const found = [];
  for (const o of (await broker.ended(row.symbol, from - MIN)).sort((a, b) => Date.parse(a.filled_at) - Date.parse(b.filled_at))) {
    const at = Date.parse(o.filled_at), qty = Number(o.filled_qty), name = String(o.client_order_id || '');
    if (known.has(o.id) || !isClose(o, row) || !(qty > 0) || !(at >= from) || at >= next || qty > gap + 0.000001) continue;
    if (o.type !== 'market' && !name.startsWith('stop-' + row.client_id + '-')) continue;
    gap -= qty;
    found.push(o);
  }
  if (found.length) {   // kept with the trade, so the reason of its exit reads as any other's
    const h = JSON.parse(row.order_body || '{}');
    row.order_body = JSON.stringify({ ...h, legs: [...(h.legs || []), ...found] });
    await db.prepare('UPDATE bot_order_intents SET order_body = ? WHERE client_id = ?').bind(row.order_body, row.client_id).run();
  }
  return found;
}
/** Closed trades whose buys and sells do not match (2026-12-14): a fill Alpaca reported after its trade was marked closed
 *  was never read again, so the trade fell out of every result (AAPL short, Dec 7). Its own orders say what filled; what
 *  bot_fills lacks on a side is added once, as one fill. At most REPAIR_PER_CALL trades a call, none when every trade matches.
 *  Audit 2026-12-22 (finding 8): a queue, not the two newest. Every unbalanced trade of the last REPAIR_DAYS is a candidate;
 *  each try that does not balance it backs off (15 minutes, doubling, at most a day), so two unrepairable rows can no
 *  longer take both slots forever, and after REPAIR_ESCALATE tries it is raised once as a guard (an incident). The queue
 *  lives in bot_meta 'ledger:repair' (written only when it changes). */
export const REPAIR_DAYS = 30, REPAIR_PER_CALL = 2, REPAIR_ESCALATE = 6;
export async function repairFills(db, broker, now) {
  const { results } = await db.prepare("SELECT o.*, COALESCE(SUM(CASE f.side WHEN 'buy' THEN f.qty END), 0) AS buy_qty, COALESCE(SUM(CASE f.side WHEN 'buy' THEN f.qty * f.price END), 0) AS buy_cash, " +
    "COALESCE(SUM(CASE f.side WHEN 'sell' THEN f.qty END), 0) AS sell_qty, COALESCE(SUM(CASE f.side WHEN 'sell' THEN f.qty * f.price END), 0) AS sell_cash " +
    "FROM bot_order_intents o LEFT JOIN bot_fills f ON f.client_id = o.client_id WHERE o.status = 'closed' AND o.opened IS NOT NULL AND o.requested >= ? " +
    'GROUP BY o.client_id HAVING COUNT(f.id) = 0 OR ABS(buy_qty - sell_qty) > 0.000001 ORDER BY o.requested DESC LIMIT 40').bind(now - REPAIR_DAYS * 86400000).all();
  if (!results.length) return 0;
  const metaRow = await Promise.resolve().then(() => db.prepare("SELECT v FROM bot_meta WHERE k = 'ledger:repair'").first()).catch(() => null);
  let queue = {}; try { queue = metaRow ? JSON.parse(metaRow.v) || {} : {}; } catch (e) { queue = {}; }
  const live = new Set(results.map((r) => r.client_id));
  const before = JSON.stringify(queue);
  for (const id of Object.keys(queue)) if (!live.has(id)) delete queue[id];   // balanced (or aged out): off the queue
  const due = results.filter((r) => !(queue[r.client_id]?.next > now))
    .sort((a, b) => (queue[a.client_id]?.last || 0) - (queue[b.client_id]?.last || 0) || b.requested - a.requested).slice(0, REPAIR_PER_CALL);
  let added = 0;
  for (const row of due) {
    let changed = 0;
    try {
      const orders = new Map();
      // The part of a share a split paid out in cash is no order's fill: it does not count toward what the orders filled.
      const paid = splitsOf(row).length ? await db.prepare("SELECT side, SUM(qty) AS qty, SUM(qty * price) AS cash FROM bot_fills WHERE client_id = ? AND id LIKE 'split-%'").bind(row.client_id).first() : null;
      if (paid?.side) { row[paid.side + '_qty'] -= paid.qty; row[paid.side + '_cash'] -= paid.cash; }
      for (const id of idsFor(row)) {
        if (orders.has(id)) continue;
        for (const o of legs(await broker.orderWithLegs(id))) {
          const f = splitFactor(row, Date.parse(o.filled_at || o.updated_at));   // Alpaca keeps a filled order in the shares of its day
          orders.set(o.id, f === 1 ? o : { ...o, filled_qty: Number(o.filled_qty) * f, filled_avg_price: Number(o.filled_avg_price) / f });
        }
      }
      for (const o of await lostExits(db, broker, row, orders)) orders.set(o.id, o);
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
            .bind('fill-' + id, ts, nyClock(ts).date, opens ? 'entry' : 'exit', row.symbol, row.side, qty, price, row.strategy, row.version, opens ? entryWhy(row, last.id, price) : exitWhy(row, last.id, price), row.thesis),
        ]);
        changed += done[0].meta.changes;
      }
    } catch (e) { console.warn('Helios fill repair ' + row.client_id + ':', e.message); }
    added += changed;
    const q = queue[row.client_id] || { tries: 0, first: now };
    q.tries++; q.last = now; q.next = now + Math.min(15 * MIN * 2 ** (q.tries - 1), 86400000);
    queue[row.client_id] = q;
    if (q.tries === REPAIR_ESCALATE && !changed) {
      await logEvent(db, { key: 'ledger-stuck-' + row.client_id, ts: now, kind: 'guard', symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
        why: `The record of this trade does not balance and ${REPAIR_ESCALATE} repairs from Alpaca's orders could not fix it; it stays out of every result until it is reconciled by hand` });
    }
  }
  // Cap: the 40 newest gaps are all the queue ever holds.
  const keys = Object.keys(queue);
  if (keys.length > 40) for (const k of keys.sort((a, b) => queue[a].last - queue[b].last).slice(0, keys.length - 40)) delete queue[k];
  const after = JSON.stringify(queue);
  if (after !== before) await Promise.resolve().then(() => db.prepare("INSERT INTO bot_meta (k, v, at) VALUES ('ledger:repair', ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at").bind(after, now).run())
    .catch((e) => console.warn('Helios fill repair queue:', e.message));   // the repair itself already landed
  return added;
}

const usd = (n) => '$' + Number(n).toFixed(2);
/** What closed a trade, from the Alpaca order that filled (Tony 2026-12-12: "tell me specifically if it was TP, SL, or
 *  whatever"): the take-profit (limit leg), the stop loss, the stop once moved to breakeven or trailed, an Alpaca
 *  trailing stop, the part taken at T1, or a close the bot sent (its own reason, saved when it was sent). */
export const LOCK_WHY = 'Profit locked in by Tony';
/** Why these shares were bought (or sold short): the entry's own reason, or a lock that bought them back. */
export function entryWhy(row, orderId, price) {
  if (!orderId || ![lockOf(row), ...locksOf(row)].some((l) => l && l.buyId === orderId)) return row.why;
  return `${row.side === 'short' ? 'Sold short again' : 'Bought back'} at ${usd(price)} after Tony locked in the profit. Same trade: stop ${usd(row.stop)}${row.target == null ? '' : ', target ' + usd(row.target)}, same expiry.`;
}
export function exitWhy(row, orderId, price) {
  const h = row.order_body ? JSON.parse(row.order_body) : {};
  const at = price > 0 ? ' at ' + usd(price) : '';
  if (orderId && (h.night?.ids || []).includes(orderId)) return 'SL hit overnight' + at + ' (stop ' + usd(row.stop) + ', checked by the bot: the broker holds no stop overnight).';
  if (orderId && [lockOf(row), ...locksOf(row)].some((l) => l && l.sellId === orderId)) return LOCK_WHY + at + '.';
  if (orderId === partOf(row)) return 'Part taken at T1' + at + ' (the partial exit).';
  if (orderId && orderId === row.close_id) return (h.closeWhy ? h.closeWhy : 'Closed by the strategy\'s exit rule') + at + '.';
  const o = legs(h).find((x) => x.id === orderId);
  const type = o && o.type;
  const entry = Number(row.entry_price), s0 = Number(row.stop0 || row.stop), sNow = Number(o && o.stop_price) || Number(row.stop);
  const byHand = (level, px) => Number(h.hand?.[level]) > 0 && Math.abs(h.hand[level] - px) < 0.005;
  if (type === 'limit') return 'TP hit' + at + (Number(o.limit_price) > 0 ? ' (target ' + usd(o.limit_price) + (byHand('target', Number(o.limit_price)) ? ', set by Tony' : '') + ')' : '') + '.';
  if (type === 'trailing_stop') return 'Trail stop hit' + at + '.';
  if ((type === 'stop' || type === 'stop_limit') && byHand('stop', sNow)) return 'SL hit' + at + ' (stop ' + usd(sNow) + ', set by Tony).';
  if (type === 'stop' || type === 'stop_limit') {
    const long = row.side !== 'short', moved = sNow > 0 && s0 > 0 && Math.abs(sNow - s0) > 0.005;
    if (moved && entry > 0 && Math.abs(sNow - entry) <= Math.max(0.01, entry * 0.0005)) return 'Breakeven stop hit' + at + ' (the stop was moved to the entry, ' + usd(sNow) + ').';
    if (moved && (long ? sNow > s0 : sNow < s0)) return 'Trail stop hit' + at + ' (the stop was ' + (long ? 'raised' : 'lowered') + ' from ' + usd(s0) + ' to ' + usd(sNow) + ').';
    return 'SL hit' + at + (sNow > 0 ? ' (stop ' + usd(sNow) + ')' : '') + '.';
  }
  if (type === 'market') return 'Closed at market' + at + '.';
  return 'Exit filled' + at + ' (Alpaca did not say which order).';
}

/** Audit 2026-12-22 (finding 3): what protects a held position, from the broker's open orders:
 *    'stop'     a working stop owned by this trade (its own bracket leg, a replacement it placed, a trail it moved) for
 *               every share, triggering at least as protectively as the plan it opened with (stop0)
 *    'exiting'  this trade's own market exit is working for every share (a close in flight, not a stop)
 *    null       nothing verified: an unrelated order, a stop at a looser price, a partial quantity or a pending replace
 *               never counts, so the caller restores protection or holds new entries. */
export function protectionState(row, orders, position) {
  if (position.side !== row.side) return null;
  const qty = Math.abs(Number(position.qty));
  if (!(qty > 0)) return null;
  const known = idsFor(row);
  const parent = orders.find((o) => o.id === row.broker_id && o.status === 'filled');
  for (const leg of parent?.legs || []) known.add(leg.id);
  const owned = (o) => known.has(o.id) || String(o.client_order_id || '').startsWith('stop-' + row.client_id + '-');
  const closing = orders.flatMap(legs).filter((o) => isClose(o, row) && owned(o));
  const stop = (o) => o.type === 'stop' || o.type === 'stop_limit';
  // A stop Tony set by hand may sit looser than the plan's: then his is the one to hold it to.
  const long = row.side !== 'short', plan = Number(row.stop0 ?? row.stop), his = Number(handOf(row)?.stop);
  const floor = his > 0 ? (long ? Math.min(plan, his) : Math.max(plan, his)) : plan;
  const tightEnough = (o) => { const px = Number(o.stop_price); return px > 0 && floor > 0 && (long ? px >= floor - 0.005 : px <= floor + 0.005); };
  if (closing.some((o) => stop(o) && ACTIVE.has(o.status) && o.status !== 'pending_replace' && orderRemaining(o) >= qty && tightEnough(o))) return 'stop';
  if (closing.some((o) => o.type === 'market' && o.id === row.close_id && ACTIVE.has(o.status) && orderRemaining(o) >= qty)) return 'exiting';
  // Alpaca routes the take-profit first on a filled bracket and monitors the
  // linked stop in "held" status until triggered. A held stop on an unfilled
  // parent, or without a working take-profit in its group, is insufficient.
  if (orders.some((o) => o.client_order_id === row.client_id && o.status !== 'filled' && orderRemaining(o) > 0)) return null;
  // An exit Tony moved is a new order of the same group; when Alpaca does not repeat the group, the one saved with it says so.
  const saved = new Map((row.order_body ? legs(JSON.parse(row.order_body)) : []).map((x) => [x.id, x.group_id])), group = (o) => o.group_id || saved.get(o.id);
  return closing.some((o) => stop(o) && o.status === 'held' && group(o) && tightEnough(o) &&
    orderRemaining(o) >= qty && closing.some((target) => group(target) === group(o) &&
      target.type === 'limit' && ACTIVE.has(target.status) && orderRemaining(target) >= qty)) ? 'stop' : null;
}

export const activeProtection = (row, orders, position) => !!protectionState(row, orders, position);

export async function restoreProtection(db, broker, row, at, position, orders, said = 'Replaced a missing broker stop at the original risk price.') {
  if (activeProtection(row, orders, position)) return true;
  const parent = orders.find((order) => order.client_order_id === row.client_id && Number(order.qty) > Number(order.filled_qty || 0));
  let partial = null;
  if (parent) {
    if (parent.status !== 'pending_cancel') try { await broker.cancel(parent.id); } catch (e) { if (![404, 422].includes(e.status)) throw e; }   // it ended a moment ago: read it back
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
  const moved = movedIds(row).filter((id) => !orders.flatMap(legs).some((o) => o.id === id));
  if (moved.length) {   // a moved exit that neither list shows is asked for by its own id
    orders = [...orders, ...(await Promise.all(moved.map((id) => broker.orderWithLegs(id)))).filter(Boolean)];
    if (activeProtection(row, orders, position)) return true;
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
      type: 'stop', time_in_force: Number.isInteger(qty) ? 'gtc' : 'day', stop_price: Number(row.stop).toFixed(2), client_order_id: cid });   // a fraction's stop can only be DAY
  } catch (error) {
    if (quantityHeld(error)) return false;
    // 2027-01-02: a lost answer can still have placed it, and a stop whose id is not kept fills without a record.
    placed = error.status >= 400 && error.status < 500 ? null : await broker.orderByClient(cid).catch(() => null);
    if (!placed) throw error;
  }
  if (!placed.id) throw new Error('Alpaca did not confirm the replacement stop');
  history.legs = [...(history.legs || []), placed];
  // 2026-12-29: the stop stands alone, so a take profit that went with the old orders rests nowhere: the minute check watches it
  // (lib/by-hand.js handTarget). A part already taken and a fraction have their own rule (core/live-signal.js exitReason).
  if (row.target != null && !history.scaled && Number.isInteger(Number(row.qty)) && Number.isInteger(qty)) history.watch = true;
  row.order_body = JSON.stringify(history);
  await db.prepare('UPDATE bot_order_intents SET order_body = ? WHERE client_id = ?').bind(row.order_body, row.client_id).run();
  const sh = (n) => n + (n === 1 ? ' share' : ' shares');
  await logEvent(db, { key: (partial ? 'partial-' : 'protect-') + placed.id, ts: at, kind: 'stop-move', symbol: row.symbol,
    side: row.side, qty, price: row.stop, strategy: row.strategy, version: row.version,
    why: partial ? `The entry filled ${partial.filled} of ${partial.of} shares, so the rest was canceled and a stop at $${Number(row.stop).toFixed(2)} now protects the ${sh(qty)} held.`
      : said });
  return true;
}

export const isStop = (o) => o.type === 'stop' || o.type === 'stop_limit', isTarget = (o) => o.type === 'limit';
/** A price as Alpaca takes it: cents, or hundredths of a cent under a dollar. */
export const tick = (p) => (p < 1 ? Math.round(p * 1e4) / 1e4 : Math.round(p * 100) / 100), priceText = (p) => p.toFixed(p < 1 ? 4 : 2);
const BUSY = new Set(['pending_new', 'pending_replace', 'pending_cancel']);   // Alpaca has not settled it: neither done nor changeable
const DEAD = new Set([...ENDED, 'filled']), MOVE_TRIES = 5;
const withMoved = (body, id) => { const h = JSON.parse(body || '{}'); return JSON.stringify({ ...h, moved: { ...(h.moved || {}), stop: id } }); };
/** Move one resting exit to `price` and read it back → { order } confirmed | { order, soon } taken, not confirmed yet |
 *  { none } there is no such order | { error }. */
export async function moveExit(broker, row, is, field, price, pause = 600) {
  const leg = (await exitsOf(broker, row)).filter(is).sort((a, b) => Number(a.status === 'pending_replace') - Number(b.status === 'pending_replace'))[0];
  if (!leg) return { none: true };
  if (!BUSY.has(leg.status) && Math.abs(Number(leg[field]) - price) < 1e-6) return { order: leg };   // it is there already
  if (BUSY.has(leg.status)) return { busy: true, error: 'Alpaca is still working on the last change. Try again in a moment' };
  let placed = null, failed = null;
  try { placed = await broker.replace(leg.id, { [field]: priceText(price) }); } catch (e) { failed = e; }
  if (placed && (!placed.id || DEAD.has(placed.status))) failed = new Error('it answered ' + (placed.status || 'without an order'));
  // A lost answer can still have moved it, and a taken one can still be refused: only the order itself says so.
  const known = placed?.id ? { ...row, order_body: withMoved(withLeg(row, placed), placed.id) } : row;
  for (let i = 0; i < MOVE_TRIES; i++) {
    if (i) await new Promise((done) => setTimeout(done, pause));
    const now = await exitsOf(broker, known).catch(() => []);
    const there = now.find((o) => is(o) && Math.abs(Number(o[field]) - price) < 1e-6 && WORKING.has(o.status) && !BUSY.has(o.status));
    if (there) return { order: { ...there, group_id: there.group_id || leg.group_id } };
    if (failed) break;
  }
  return failed ? { error: 'Alpaca said: ' + failed.message, cause: failed.message } : { order: { ...placed, group_id: placed.group_id || leg.group_id }, soon: true };
}
/** The order kept in the trade's leg history → its order_body. */
export const withLeg = (row, order) => { const h = JSON.parse(row.order_body || '{}'); return JSON.stringify({ ...h, legs: [...(h.legs || []).filter((o) => o.id !== order.id), order] }); };

/** A move Alpaca took and had not confirmed (order_body.confirm) is looked at again until its order says so: put again when
 *  it was turned down after all, and after three tries the trade shows the level Alpaca really holds. */
export async function confirmMoves(db, broker, row, at) {
  const h = JSON.parse(row.order_body || '{}');
  if (!h.confirm) return;
  const left = {};
  for (const [level, tries] of Object.entries(h.confirm)) {
    const stop = level === 'stop', is = stop ? isStop : isTarget, field = stop ? 'stop_price' : 'limit_price', want = Number(row[level]);
    if (!(want > 0)) continue;
    let r; try { r = await moveExit(broker, row, is, field, want); } catch (e) { r = { error: e.message }; }
    if (r.none || (r.order && !r.soon)) { if (r.order) h.legs = JSON.parse(withLeg(row, r.order)).legs; continue; }
    if (r.busy || tries < 3) { left[level] = r.busy ? tries : tries + 1; if (r.order) { h.legs = JSON.parse(withLeg(row, r.order)).legs; h.moved = { ...(h.moved || {}), [level]: r.order.id }; } continue; }
    const real = (await exitsOf(broker, row)).find(is), px = Number(real?.[field]);
    if (!(px > 0)) continue;
    if (h.hand?.[level]) h.hand[level] = px;
    await db.prepare(`UPDATE bot_order_intents SET ${stop ? 'stop' : 'target'} = ? WHERE client_id = ?`).bind(px, row.client_id).run();
    row[level] = px;
    await logEvent(db, { key: `move-refused-${level}-${row.client_id}-${at}`, ts: at, kind: 'guard', symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
      why: `Alpaca did not keep the ${level} at $${priceText(want)}; it is at $${priceText(px)}` });
  }
  if (Object.keys(left).length) h.confirm = left; else delete h.confirm;
  row.order_body = JSON.stringify(h);
  await db.prepare('UPDATE bot_order_intents SET order_body = ? WHERE client_id = ?').bind(row.order_body, row.client_id).run();
}
/** `level` still has to be confirmed by Alpaca → its order_body. */
export const withConfirm = (body, level) => { const h = JSON.parse(body || '{}'); return JSON.stringify({ ...h, confirm: { ...(h.confirm || {}), [level]: 1 } }); };

/** D5: move the resting stop to `t.stop` (a trailing stop or breakeven, worked out by the shard: lib/evaluate.js trailFor).
 *  Only toward profit and only when the protection check passed this tick. Alpaca replaces the stop leg (a new order id,
 *  kept in the leg history so the protection check still knows it); a failure keeps the old stop and is journaled. */
export async function trailIntent(db, broker, row, t, at) {
  const long = row.side === 'long', cur = Number(row.stop), to = tick(Number(t.stop) || 0);
  if (!(to > 0) || !(long ? to > cur : to < cur)) return false;
  const word = t.why === 'breakeven' ? 'breakeven' : t.why === 'lock' ? 'a locked-in profit' : 'the trailing stop';
  const stays = async (key, why) => { await logEvent(db, { key: key + '-' + row.client_id + '-' + Math.floor(at / (15 * MIN)), ts: at, kind: 'guard', symbol: row.symbol, side: row.side,
    strategy: row.strategy, version: row.version, why: why + `; it stays at $${cur.toFixed(2)}` }); return false; };
  // 2026-12-28: a bracket's stop is held behind its take profit and missing from the open orders, so it was never found and
  // a trade with a target never trailed. moveExit reads the bracket itself, as Tony's own levels do.
  let r;
  try { r = await moveExit(broker, row, isStop, 'stop_price', to); } catch (e) { r = { error: e.message, cause: e.message }; }
  if (r.busy) return false;   // the last move is settling: the next check
  if (r.none) return stays('trail-wait', `Could not move the stop to $${to.toFixed(2)} (${word}): no working stop order found yet`);
  // Audit finding 3: a replacement Alpaca did not take (no id, or ended at once) is not a moved stop.
  if (r.error) return stays('trail-error', `Alpaca could not move the stop to $${to.toFixed(2)} (${word}): ${r.cause || r.error}`);
  row.order_body = withMoved(withLeg(row, r.order), r.order.id);
  if (r.soon) row.order_body = withConfirm(row.order_body, 'stop');
  await db.prepare('UPDATE bot_order_intents SET stop = ?, stop0 = COALESCE(stop0, ?), order_body = ? WHERE client_id = ?').bind(to, cur, row.order_body, row.client_id).run();
  await logEvent(db, { key: 'trail-' + row.client_id + '-' + to.toFixed(2), ts: at, kind: 'stop-move', symbol: row.symbol, side: row.side, qty: row.qty,
    price: to, strategy: row.strategy, version: row.version, why: `Stop trailed to $${to.toFixed(2)} (${word}), from $${cur.toFixed(2)}` });
  row.stop = to;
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
export async function scaleOutIntent(db, broker, row, s, at, orders, position, out = {}) {
  out.protected = null;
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
    // Audit finding 3: a skip still checks the position's protection this cycle (it skipped the ordinary check before).
    out.protected = await restoreProtection(db, broker, row, at, position, orders);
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
    // Audit finding 3: an accepted market order is not a sale. Wait briefly for Alpaca's fill and record only the shares
    // it says filled; the stop moves to breakeven only once the whole part is out. An unfilled or partial part stays in the
    // leg history, so its later fills still count to this trade, and the rest keeps its stop.
    const done = await partFilled(broker, sold);
    const filled = Math.min(k, Math.max(0, Number(done.filled_qty) || 0));
    const cur = Number(row.stop), entry = Number(position.avg_entry_price) || Number(row.entry_price);
    const whole = filled >= k;
    const stop = whole && (s.then || 'breakeven') === 'breakeven' && entry > 0 && (long ? entry > cur : entry < cur) ? entry : cur;
    history.legs = [...(history.legs || []), { ...sold, ...done }];
    history.scaled = { id: sold.id, at, qty: filled, asked: k, of: qty, then: s.then || 'breakeven', ...(whole ? {} : { pending: true }) };
    await save(stop);
    await note('part', 'stop-move', (filled ? `Part taken at T1: ${filled} of ${qty} shares sold at market at ${s.atR} R` : `Part sent at T1: ${k} of ${qty} shares at market at ${s.atR} R; Alpaca has filled none yet`) +
      (!whole && filled ? ` (${k - filled} of the part still working)` : '') +
      (stop !== cur ? `; the rest's stop moves to breakeven at $${stop.toFixed(2)}, from $${cur.toFixed(2)}` : '; the rest keeps its stop'), { qty: filled, price: stop });
  }
  // Protect what is left now (the next minute's check would too): a fresh look at the position and the open orders.
  const [left, open] = await Promise.all([broker.position(row.symbol), broker.orders()]);
  out.protected = left ? await restoreProtection(db, broker, row, at, left, open) : true;
  return !!sold;
}

/** 2027-01-02: a part that was still selling when it was recorded (scaled.pending) is read again each minute until its order
 *  ends; once the whole part is out, the rest's stop moves to breakeven, as it does at once when the sale is quick. */
export async function settlePart(db, broker, row, position, at) {
  const s = scaledInfo(row);
  if (!s?.pending || !s.id) return;
  const o = await broker.orderWithLegs(s.id);
  if (!o || !(o.status === 'filled' || ENDED.has(o.status))) return;
  const h = JSON.parse(row.order_body), qty = Math.min(s.asked, Number(o.filled_qty) || 0), entry = Number(position?.avg_entry_price) || Number(row.entry_price), whole = qty >= s.asked;
  h.scaled = { ...s, qty }; delete h.scaled.pending;
  h.legs = [...(h.legs || []).filter((x) => x.id !== o.id), o];
  row.order_body = JSON.stringify(h);
  await db.prepare('UPDATE bot_order_intents SET order_body = ? WHERE client_id = ?').bind(row.order_body, row.client_id).run();
  if (whole && s.then === 'breakeven' && !handOf(row)?.stop) await trailIntent(db, broker, row, { stop: entry, why: 'breakeven' }, at);
}

/** The part's market order as Alpaca reports it once it settles (about 1 s at most): filled, or what has filled so far. */
async function partFilled(broker, sold, tries = 4, pause = 300) {
  if (sold.status === 'filled' || !broker.orderWithLegs) return sold;
  let last = sold;
  for (let i = 0; i < tries; i++) {
    await new Promise((done) => setTimeout(done, pause));
    try { last = (await broker.orderWithLegs(sold.id)) || last; } catch (e) { break; }
    if (last.status === 'filled' || ENDED.has(last.status)) break;
  }
  return last;
}

/** Waits (about 2 s at most, only on the rare exit-blocked path) until Alpaca reports every canceled order ended. */
export async function cancelsSettled(broker, orders, tries = 6, pause = 350) {
  if (!broker.orderWithLegs) return true;
  for (let i = 0; i < tries; i++) {
    const now = await Promise.all(orders.map((o) => broker.orderWithLegs(o.id).catch(() => ({ status: 'unknown' }))));
    // Audit finding 3: done_for_day is not final (Alpaca can still update it the next session), so it never counts as gone.
    if (now.every((o) => !o || CANCEL_FINAL.has(o.status))) return true;
    if (i < tries - 1) await new Promise((done) => setTimeout(done, pause));
  }
  return false;
}

/** 2026-12-29: an exit that waits on its stop's cancel is kept on the row (order_body.exitDue: { at, why }), so the minute
 *  check sends it once the shares are free instead of putting the stop back (lib/paper-cycle.js). A daily strategy works
 *  its exit out at 9:31 ET only, so before this AAPL (bb-fade-swing) stayed held past its 10-bar limit on Dec 28 and 29.
 *  It is tried for EXIT_RETRY_MIN minutes at most; any other refusal ends it and the stop goes back on. */
export const EXIT_RETRY_MIN = 15;
/** The exit still due on this row at `at` (its reason), or null. */
export function exitDueOf(row, at) {
  let due = null;
  try { due = JSON.parse(row.order_body || '{}').exitDue || null; } catch (e) { return null; }
  return due && typeof due.why === 'string' && Number(due.at) > 0 && at - Number(due.at) <= EXIT_RETRY_MIN * MIN ? due.why : null;
}
const clearExitDue = (db, row) => db.prepare("UPDATE bot_order_intents SET order_body = json_remove(order_body, '$.exitDue') WHERE client_id = ? AND json_extract(order_body, '$.exitDue') IS NOT NULL").bind(row.client_id).run();

/** An exit that falls due while something else has the trade (a lock being sold and bought back) is kept the same way. */
export async function keepExitDue(db, row, why, at) {
  if (exitDueOf(row, at)) return;
  const h = JSON.parse(row.order_body || '{}');
  h.exitDue = { at, why: String(why).slice(0, 200) };
  row.order_body = JSON.stringify(h);
  await db.prepare('UPDATE bot_order_intents SET order_body = ? WHERE client_id = ?').bind(row.order_body, row.client_id).run();
}
/** Alpaca took this trade's exit: its order and its reason are kept. */
async function tookClose(db, row, id, reason) {
  const h = row.order_body ? JSON.parse(row.order_body) : {};
  h.closeWhy = String(reason).slice(0, 200);   // the fill says why it closed (exitWhy), not just that Alpaca filled it
  if (h.night) h.night.done = true;
  await db.prepare("UPDATE bot_order_intents SET status = 'closing', close_id = ?, order_body = ? WHERE client_id = ?").bind(id, JSON.stringify(h), row.client_id).run();
}

/** -> true when this trade's exit is accepted or already working; false when it is not (the caller holds new entries). */
export async function closeIntent(db, broker, row, reason, at, orders) {
  const live = orders.flatMap(legs);
  const workingClose = live.find((o) => isClose(o, row) && ((o.id === row.close_id && !nightDue(row)) || o.type === 'market'));
  if (workingClose) {   // an exit is already working: never a second competing close
    // 2027-01-02: one whose answer was lost is taken on as this trade's own, or its fill would never be recorded.
    if (workingClose.type === 'market' && !idsFor(row).has(workingClose.id)) await tookClose(db, row, workingClose.id, reason);
    return true;
  }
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
        // Cancels issued this tick and not yet confirmed: the next minute's check closes it (exitDue), no alarm.
        if (fresh && !released && quantityHeld(retry)) {
          // No journal line or alert while it waits (CRDO, 2026-12-08): the exit's own line follows when Alpaca takes it.
          const since = exitDueOf(row, at) ? JSON.parse(row.order_body).exitDue.at : at;
          await db.prepare("UPDATE bot_order_intents SET order_body = json_set(COALESCE(order_body, '{}'), '$.exitDue', json(?)) WHERE client_id = ?")
            .bind(JSON.stringify({ at: since, why: String(reason).slice(0, 200) }), row.client_id).run();
          return false;
        }
        try {
          const [position, open] = await Promise.all([broker.position(row.symbol), broker.orders()]);
          if (position) await restoreProtection(db, broker, row, at, position, open);
        }
        catch (protect) { throw new Error(retry.message + '. Could not restore the stop: ' + protect.message); }
        throw retry;
      }
    }
    if (!result.id) throw new Error('Alpaca did not return the exit order ID');
    await tookClose(db, row, result.id, reason);
    await logEvent(db, { key: 'close-' + result.id, ts: at, kind: 'exit', strategy: row.strategy, version: row.version,
      symbol: row.symbol, side: row.side, why: reason + '. Alpaca accepted the exit.' });
    return true;
  } catch (e) {
    // No answer (a timeout, a 5xx) is not a no: the next minute takes up the order if Alpaca got it, or asks again.
    await (e.status >= 400 && e.status < 500 ? clearExitDue(db, row) : keepExitDue(db, row, reason, at)).catch(() => {});
    await logEvent(db, { key: 'close-error-' + row.client_id + '-' + Math.floor(at / (15 * MIN)), ts: at, kind: 'guard',
      symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version,
      why: reason + '. Alpaca could not accept the exit: ' + e.message });
    return false;
  }
}

/** Batch 12 AQ6 (A1-Priv docs/TradeHub/helios-alle-quant.md §4c): the last check before an entry goes, from the latest
 *  trade. Alle-Quant checks the exchange before each order; here, deterministically: an entry whose price has already
 *  reached its stop, or come within ROOM_MIN of the trade's risk from it, would fill at once next to the stop, a trade the
 *  backtest never took. A missing or stale reading (over QUOTE_MAX_AGE; free data is IEX only) never blocks: the order goes
 *  as before. → null (go) or the skip reason. */
export const QUOTE_MAX_AGE = 2 * MIN, ROOM_MIN = 0.25, QUOTE_FUTURE = 5000;
/** Audit 2026-12-22 (finding 9): a reading time-stamped after the check (past QUOTE_FUTURE of clock skew) is not a reading. */
const usable = (quote, now) => !!quote && quote.price > 0 && Number.isFinite(quote.at) && now - quote.at <= QUOTE_MAX_AGE && quote.at - now <= QUOTE_FUTURE;
export function preOrderCheck(p, quote, now) {
  if (!usable(quote, now)) return null;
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
  if (quote.at - now > QUOTE_FUTURE) return { ran: false, why: 'future', price: quote.price, ageS };
  if (now - quote.at > QUOTE_MAX_AGE) return { ran: false, why: 'stale', price: quote.price, ageS };
  return { ran: true, price: quote.price, ageS };
}

/** `clock`: the real time. 2027-01-02: `now` is the minute the cron was due, and the quotes are read several seconds into it, so a
 *  trade printed 6 seconds into the minute read as one from the future and the check was skipped (NET and PLTR, Dec 31). */
export async function paperEntries(db, broker, outcomes, rows, exposure, calendar, session, now, clock = () => now) {
  const byId = new Map(rows.filter((row) => ['paper', 'active'].includes(row.stage)).map((row) => [row.id, row]));
  let quotes = null, quotedAt = now, readFailed = false, now0 = null;
  // Skips are kept and written in one query at the end, and the settings are read again only when an entry passes every check
  // (a pause or the kill switch still stops it), so a minute with many refused signals costs a few queries, not three each.
  const skips = [], stopped = (c, s) => c.mode !== 'paper' || c.paused || s.halted || s.killPending || s.errors >= 3;
  const controlsNow = async () => { const [a, b] = await Promise.all([readSettings(db), readBotState(db)]); return { controls: a.settings, status: b }; };
  try { for (const p of outcomes) {
    const row = byId.get(p.strategy);
    if (!row || p.version !== row.version) continue;
    if (p.skip) {
      const bar = p.barTime || Math.floor(now / (15 * MIN));
      skips.push({ key: 'skip-' + clientId({ ...p, barTime: bar }), ts: now, kind: 'skip', symbol: p.symbol,
        strategy: p.strategy, version: p.version, why: p.skip, barTime: p.barTime, fired: !!p.fired });
      continue;
    }
    now0 = now0 || await controlsNow();
    const { controls } = now0;
    if (stopped(controls, now0.status)) return;
    const earnings = earningsGuard(calendar, p.symbol, session.date, now);
    let verdict = checkCandidate(p, exposure, controls.limits, { session, earningsSoon: earnings.soon });
    // 2026-12-22 (Tony: "Helios can trade under 1 share"): where whole shares fall under one share (the risk, or a Live step), a Day or Scalp long on a fractionable stock in the regular session takes a fraction instead. One
    // asset read, only then. Everything else keeps whole shares and its bracket.
    const stepped = verdict.ok && p.step != null ? verdict.qty * p.step : null;
    let frac = false;
    if ((verdict.underOne || (stepped != null && stepped < 1)) && fractionalOK(p) && regularSession(session)) {
      const asset = await broker.asset(p.symbol).catch(() => null);
      if (asset && asset.fractionable === true && asset.tradable === true) {
        frac = true;
        if (verdict.underOne) verdict = checkCandidate(p, exposure, controls.limits, { session, earningsSoon: earnings.soon, fractional: true });
      }
    }
    let skip = !earnings.known ? 'Earnings coverage is unavailable' : verdict.ok ? null : verdict.why;
    if (!skip && p.side === 'short') {
      const asset = await broker.asset(p.symbol);
      if (asset.shortable !== true || asset.easy_to_borrow !== true || asset.tradable !== true) skip = 'Alpaca borrow eligibility is unavailable';
    }
    // Batch 13 (lib/live.js): a Live entry carries its ramp step (0.25, 0.5, 1) of the size its book's limits allow,
    // never under one whole share when a fraction cannot be used (Tony 2026-12-14: one share already fits every limit, or
    // verdict would refuse it); where it can, a step under one share is that fraction (Tony 2026-12-22, above).
    const qty = !frac ? stepShares(verdict.qty, p.step) : p.step != null ? +floorFraction(verdict.qty * p.step).toFixed(3) : verdict.qty;
    if (!skip && frac && !(qty * p.price >= MIN_NOTIONAL)) skip = 'Under $' + MIN_NOTIONAL + ' at this step (Alpaca\'s smallest fractional order)';
    const needed = p.price * qty * (p.side === 'short' ? 1.03 : 1);
    if (!skip && needed > exposure.buyingPower) skip = 'Insufficient Alpaca buying power';
    if (!skip && broker.latestTrades) {
      // AQ6: ONE latest-trade read a tick, made only when an entry is about to go, for every symbol still to enter.
      if (!quotes) {
        const syms = [...new Set(outcomes.filter((o) => !o.skip && byId.get(o.strategy)?.version === o.version).map((o) => o.symbol))].slice(0, 40);
        try { quotes = await broker.latestTrades(syms); } catch (e) { quotes = {}; readFailed = true; }
        quotedAt = Math.max(now, clock());
      }
      skip = preOrderCheck(p, quotes[p.symbol], quotedAt);
    }
    if (!skip) {
      const fresh = await controlsNow(), same = JSON.stringify(fresh.controls.limits) === JSON.stringify(controls.limits);
      now0 = fresh;
      if (stopped(fresh.controls, fresh.status)) return;
      // Tony changed a limit in this very minute: nothing goes out on the old one; the next signal reads the new.
      if (!same) skip = 'The limits changed while this entry was being checked';
    }
    if (!skip) {
      const check = quotes ? checkNote(quotes[p.symbol], quotedAt, readFailed) : null;
      const placed = await submitEntry(db, broker, p, row, qty, now, check);
      if (placed.ok || placed.uncertain) {
        exposure.buyingPower -= needed;
        exposure.positions.push({ sym: p.symbol, side: p.side, style: p.style, strategy: p.strategy, price: p.price, stop: p.stop, qty });
      }
      if (!placed.ok) skip = placed.why;
    }
    if (skip) skips.push({ key: 'skip-' + clientId(p), ts: now, kind: 'skip', symbol: p.symbol, side: p.side,
      strategy: p.strategy, version: p.version, why: skip, barTime: p.barTime, fired: true });
  } } finally { await logEvents(db, skips); }
}
