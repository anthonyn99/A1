// Batch 16 HR8: every trade logged, checked each night (A1-Priv docs/TradeHub/helios-refine-6.md §9).
// What Alpaca says it filled is held against what Helios stored (bot_fills), and what Helios stored against itself:
//   - per stock, side and day: the same shares and the same money at the broker and in the record;
//   - every closed trade bought as many shares as it sold;
//   - every stored fill has its line in Helios ▸ Journal ▸ Activity;
//   - the account's gain since the start equals closed trades + open ones + Alpaca's fees.
// One cron step after the close (the newest week), its answer kept in bot_meta 'books'; a difference opens the 'books'
// issue, which closes by itself when a later night agrees. GET /books?days=N runs it by hand for any stretch (N ≤ 120).
// Usage: one Alpaca page a 100 fills and three small reads, once a day. Nothing here writes a trade; lib/orders.js
// repairFills adds a fill the record lacks.
import { json } from './lab.js';
import { splitFactor } from './orders.js';
import { nyClock } from '../core/clock.js';
import { isTradingDay } from '../core/holidays.js';

const DAY_MS = 86_400_000, round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
export const BOOKS_FROM = 16 * 60 + 15, BOOKS_DAYS = 7, CASH_TOL = 0.02;
/** Audit 2026-12-22 (finding 8): the account's gain left unexplained by the record past this many dollars is a difference
 *  (Alpaca's regulatory fees on these books run about a dollar a week; 2026-12-21's night: $1.48). */
export const MONEY_TOL = 5;

const keyOf = (symbol, side, ts) => symbol + ' ' + (side === 'buy' ? 'buy' : 'sell') + ' ' + nyClock(ts).date;
function totals(list) {
  const m = new Map();
  for (const f of list) { const k = keyOf(f.symbol, f.side, f.ts), t = m.get(k) || { qty: 0, cash: 0 }; t.qty += f.qty; t.cash += f.qty * f.price; m.set(k, t); }
  return m;
}
/** The broker's fills against the stored ones → [{ key, broker, stored }] where they differ (shares, or cash past CASH_TOL). */
export function compareFills(broker, stored) {
  const a = totals(broker), b = totals(stored), out = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k) || { qty: 0, cash: 0 }, y = b.get(k) || { qty: 0, cash: 0 };
    if (Math.abs(x.qty - y.qty) > 1e-6 || Math.abs(x.cash - y.cash) > CASH_TOL) out.push({ key: k, broker: { qty: x.qty, cash: round(x.cash) }, stored: { qty: y.qty, cash: round(y.cash) } });
  }
  return out.sort((p, q) => p.key.localeCompare(q.key));
}

/** What to say about one check, or null when the books agree. */
export function booksWords(r) {
  const xs = [];
  if (r.differs.length) xs.push(`${r.differs.length} stock-days differ from Alpaca (${r.differs.slice(0, 3).map((d) => `${d.key}: Alpaca ${d.broker.qty}, stored ${d.stored.qty}`).join('; ')})`);
  if (r.unbalanced.length) xs.push(`${r.unbalanced.length} closed trades do not balance (${r.unbalanced.slice(0, 3).join(', ')})`);
  if (r.unlisted.length) xs.push(`${r.unlisted.length} fills have no line in Activity`);
  if (r.misattributed?.length) xs.push(`${r.misattributed.length} stored fills belong to a different order than their trade's (${r.misattributed.slice(0, 3).join(', ')})`);
  if (r.money && Math.abs(r.money.other) > MONEY_TOL) xs.push(`the account's gain differs from the record by $${Math.abs(r.money.other).toFixed(2)} (more than fees: cash activity or a missing trade, to explain before any result is trusted)`);
  return xs.length ? xs.join('; ') : null;
}

/** Run the check over the newest `days` days. */
export async function checkBooks({ DB: db }, broker, now, days = BOOKS_DAYS) {
  // Whole New York days: from the midnight that starts the first one, so a day is never compared half.
  const first = nyClock(now - days * DAY_MS).date, since = now - (days + 1) * DAY_MS;
  const [stored, closed, unlisted, flow, meta] = await db.batch([
    db.prepare('SELECT f.id, f.ts, f.qty, f.price, f.side, f.client_id, o.symbol, o.broker_id, o.close_id, o.order_body FROM bot_fills f JOIN bot_order_intents o ON o.client_id = f.client_id WHERE f.ts >= ?').bind(since),
    db.prepare("SELECT o.client_id FROM bot_order_intents o LEFT JOIN bot_fills f ON f.client_id = o.client_id WHERE o.status = 'closed' AND o.opened IS NOT NULL AND o.requested >= ? " +
      "GROUP BY o.client_id HAVING COUNT(f.id) = 0 OR ABS(SUM(CASE f.side WHEN 'buy' THEN f.qty ELSE -f.qty END)) > 0.000001").bind(since),
    db.prepare("SELECT f.id FROM bot_fills f LEFT JOIN bot_events e ON e.event_key = 'fill-' || f.id WHERE f.ts >= ? AND e.id IS NULL").bind(since),
    db.prepare("SELECT SUM(CASE f.side WHEN 'sell' THEN f.qty * f.price ELSE -f.qty * f.price END) AS cash, COUNT(*) AS n FROM bot_fills f"),
    db.prepare('SELECT snapshot FROM bot_state WHERE id = 1'),
  ]);
  const inside = (f) => nyClock(f.ts).date >= first;
  const raw = await broker.fillsAll(since);
  const there = raw.fills.map((f) => ({ symbol: f.symbol, side: f.side, ts: Date.parse(f.transaction_time), qty: Number(f.qty), price: Number(f.price) })).filter(inside);
  // A trade a split touched keeps its fills on the new shares (lib/splits.js); Alpaca lists them as they filled.
  const mine = (stored.results || []).filter((f) => inside(f) && !String(f.id).startsWith('split-')).map((f) => { const x = splitFactor(f, f.ts); return x === 1 ? f : { ...f, qty: f.qty / x, price: f.price * x }; });
  // Audit finding 8: equal totals per stock and day can hide a fill stored under the wrong trade. Each stored fill keeps
  // Alpaca's own fill id, so the broker's fill says which order it was; that order must be one of the trade's own.
  const brokerById = new Map(raw.fills.map((f) => [String(f.id), f]));
  const misattributed = [];
  for (const f of mine) {
    const b = brokerById.get(String(f.id));
    if (!b || !b.order_id) continue;   // a repair- fill, or outside the broker's page
    let legs = [];
    try { const h = f.order_body ? JSON.parse(f.order_body) : null; legs = h ? [h, ...(h.legs || [])] : []; } catch (e) { legs = []; }
    const own = new Set([f.broker_id, f.close_id, ...legs.map((o) => o && o.id)].filter(Boolean));
    if (!own.has(b.order_id)) misattributed.push(f.client_id);
  }
  // The account's whole gain against the record's: closed and open trades in cash, plus what is still held. What is left is fees.
  const [account, held] = [await broker.account(), await broker.positions()];
  let snap = null; try { snap = JSON.parse(meta.results[0].snapshot); } catch (e) { /* no snapshot yet */ }
  const start = Number(snap && snap.startingEquity), equity = Number(account.equity);
  const heldValue = held.reduce((a, p) => a + Number(p.market_value || 0), 0), record = Number(flow.results[0].cash || 0) + heldValue;
  const r = { at: now, days, from: first, fills: { broker: there.length, stored: mine.length }, complete: raw.complete, differs: compareFills(there, mine),
    unbalanced: (closed.results || []).map((x) => x.client_id), unlisted: (unlisted.results || []).map((x) => x.id), misattributed: [...new Set(misattributed)],
    money: start > 0 && equity > 0 ? { account: round(equity - start), record: round(record), other: round(equity - start - record) } : null };
  return { ...r, ok: raw.complete && !booksWords(r), words: booksWords(r) };
}

/** GET /books → the last nightly check; ?days=N runs one now. */
export async function getBooks(env, url, broker, now = Date.now()) {
  const days = Number(url.searchParams.get('days'));
  if (days > 0) return json({ ok: true, books: await checkBooks(env, broker(), now, Math.min(120, Math.floor(days))) });
  const row = await env.DB.prepare("SELECT v FROM bot_meta WHERE k = 'books'").first();
  return json({ ok: true, books: row ? JSON.parse(row.v) : null });
}

/** The cron step → undefined (not due), null (the books agree), or what differs. Once a trading day, from 4:15 PM New York. */
export async function booksTick(env, at, broker) {
  const { date, minutes } = nyClock(at);
  if (!isTradingDay(date) || minutes < BOOKS_FROM) return undefined;
  if (!env.DB) return undefined;
  const row = await env.DB.prepare("SELECT at FROM bot_meta WHERE k = 'books'").first();
  if (row && nyClock(row.at).date === date && nyClock(row.at).minutes >= BOOKS_FROM) return undefined;
  const r = await checkBooks(env, broker(), at);
  if (!r.complete) return 'Alpaca\'s fills could not be read to the end';
  await env.DB.prepare("INSERT INTO bot_meta (k, v, at) VALUES ('books', ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at").bind(JSON.stringify(r), at).run();
  return r.words;
}
