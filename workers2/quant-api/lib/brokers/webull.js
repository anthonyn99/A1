// Webull PAPER trading (Batch 4 T1, A1-Priv docs/TradeHub/quant-trading.md): the Webull SANDBOX only.
// It reaches one host, pinned in WEBULL_HOST (never built from input); Webull production is never
// called (tests/quant-api.test.js). Every route answers in the SAME shapes as lib/paper.js (Alpaca),
// so the page reads either broker with one code path. Every order passes paper.js's checkOrder and
// this broker's kill switch, and is logged in paper_orders (broker = 'webull') BEFORE it is sent.
//
//   GET    /trade/webull/account[?account=]   { account, accounts, kill }   (default: Individual Margin)
//   GET    /trade/webull/positions             { positions }
//   GET    /trade/webull/orders?status=open|closed|all
//   GET    /trade/webull/activities[?start=&cursor=]  { fills, next }  (default: last 7 days)
//   POST   /trade/webull/orders                { order, who, reason? }   (Alpaca-shaped order in, Webull body out)
//   PATCH  /trade/webull/orders/:id            { qty?, limit_price?, stop_price?, trail?, who }
//   DELETE /trade/webull/orders/:id            cancel one (id = the client order id)
//   POST   /trade/webull/orders/:id/drop       { parent, who } take one take profit or stop loss off, keep the rest (TR1)
//   DELETE /trade/webull/positions/:symbol     close one at market
//   POST   /trade/webull/kill                  { on } true: cancel every open order; only closing orders until off
//   (T5) the account and the order checks follow the book (lib/books.js); rawAccount + flatten serve its reset
//
// Found on the sandbox (2026-11-21, quant/t4-01.md): place/replace/cancel answer only in market hours for
// DAY orders and for combos (brackets); a GTC single order can be placed, changed and cancelled any time;
// replace must keep the order's time in force; reads (balance, positions, orders) allow 2 requests per 2 s,
// so they are cached here for READ_TTL and shared by concurrent callers.
import { fail, json } from '../http.js';
import { bodyOf } from '../charts.js';
import { checkOrder } from '../paper.js';
import { armNight } from '../night-watch.js';
import { applyBook, overBook, orderValue } from '../books.js';
import { signedHeaders } from './webull-sign.js';
import { attributePaperFills, isTestTrade } from '../paper-authors.js';

export const WEBULL_HOST = 'https://api.sandbox.webull.com';
export const READ_TTL = 3000;
const HOSTNAME = 'api.sandbox.webull.com';
const SYM_RE = /^[A-Z][A-Z0-9.]{0,9}$/, CID_RE = /^[A-Za-z0-9]{1,32}$/;
const num = (x) => (x == null || x === '' ? null : Number(x));
const pos = (x) => Number.isFinite(x) && x > 0;
const NY_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayNY = (t) => NY_DAY.format(new Date(t));

const TYPE_OUT = { market: 'MARKET', limit: 'LIMIT', stop: 'STOP_LOSS', stop_limit: 'STOP_LOSS_LIMIT', trailing_stop: 'TRAILING_STOP_LOSS' };
const TYPE_IN = Object.fromEntries(Object.entries(TYPE_OUT).map(([k, v]) => [v, k]));
const STATUS_IN = { PENDING: 'pending_new', SUBMITTED: 'new', PARTIAL_FILLED: 'partially_filled', FILLED: 'filled', CANCELLED: 'canceled', FAILED: 'rejected' };
const OPEN = new Set(['pending_new', 'new', 'partially_filled']);

/* ── the host ─────────────────────────────────────────────────────────────── */
async function wb(env, method, path, { query = {}, body = null, version = 'v3', category = false } = {}, fetchFn = fetch) {
  if (!env.WEBULL_PAPER_KEY || !env.WEBULL_PAPER_SECRET) throw fail(503, 'no Webull paper key is set (WEBULL_PAPER_KEY / WEBULL_PAPER_SECRET)');
  if (!/^\/(trading|openapi)\/[\w/-]+$/.test(path)) throw fail(400, 'not a Webull API path');
  const h = await signedHeaders({ host: HOSTNAME, path, query, body, key: env.WEBULL_PAPER_KEY, secret: env.WEBULL_PAPER_SECRET, version });
  if (category) h.category = 'US_EQUITY';   // the official SDK sends it on place
  const qs = new URLSearchParams(query).toString();
  let r, text = '';
  try {
    r = await fetchFn(WEBULL_HOST + path + (qs ? '?' + qs : ''), { method, headers: h, body: body == null ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    text = await r.text();
  } catch (e) { return { ok: false, status: 0, body: { message: String(e.message || e) } }; }
  let j = null; try { j = text ? JSON.parse(text) : null; } catch (e) { j = { message: text.slice(0, 200) }; }
  return { ok: r.ok, status: r.status, body: j };
}
const must = (r, what) => {
  if (!r.ok) throw fail(r.status === 429 ? 429 : r.status >= 500 || r.status === 0 ? 502 : r.status === 404 ? 404 : 422,
    `Webull paper refused ${what}: ${(r.body && (r.body.message || r.body.error_code)) || 'HTTP ' + r.status}`, { webull: r.status, code: r.body && r.body.error_code });
  return r.body;
};

// Reads are cached for READ_TTL and shared while in flight (Webull: 2 requests per 2 s). Writes clear the cache.
const cache = new Map();
// The account list is kept ACCT_TTL across writes (TR1: three quick cancels re-read it each time and met Webull's
// "Too many requests"); its ids change only after a sandbox Reset. clearCache(true) drops it too.
export const ACCT_TTL = 300_000;
export function clearCache(all = false) { const a = cache.get('accounts'); cache.clear(); if (a && !all) cache.set('accounts', a); }
function cached(key, load, now = Date.now()) {
  const hit = cache.get(key);
  if (hit && now - hit.at < (key === 'accounts' ? ACCT_TTL : READ_TTL)) return hit.p;
  const p = load().catch((e) => { cache.delete(key); throw e; });
  cache.set(key, { at: now, p });
  return p;
}

/* ── accounts ─────────────────────────────────────────────────────────────── */
const listOf = (b) => (Array.isArray(b) ? b : b && (b.data || b.list)) || [];
async function accounts(env, fetchFn) {
  return cached('accounts', async () => listOf(must(await wb(env, 'GET', '/openapi/account/list', { version: 'v2' }, fetchFn), 'the account list')));
}
/** The account to trade in: ?account= (one of the list), else Individual Margin, else the first stock account. Ids change after a sandbox Reset, so never stored. */
async function pick(env, url, fetchFn) {
  const list = await accounts(env, fetchFn), want = url && url.searchParams.get('account');
  const stock = list.filter((a) => /^INDIVIDUAL_/.test(a.account_class || ''));
  const a = (want && list.find((x) => x.account_id === want)) || stock.find((x) => x.account_class === 'INDIVIDUAL_MARGIN') || stock[0] || list[0];
  if (!a) throw fail(502, 'Webull paper has no account');
  return a;
}
async function killOn(env) { try { const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'webull_kill'").first(); return !!(r && r.v === '1'); } catch (e) { return false; } }

const balance = (env, a, fetchFn) => cached('bal:' + a.account_id, async () => must(await wb(env, 'GET', '/openapi/assets/balance', { query: { account_id: a.account_id }, version: 'v2' }, fetchFn), 'the balance'));
function acctOut(a, bal) {
  const c = (bal.account_currency_assets || [])[0] || {};
  return { id: a.account_id, label: a.account_label, class: a.account_class, equity: num(bal.total_net_liquidation_value), last_equity: null, cash: num(bal.total_cash_balance),
    buying_power: num(c.buying_power != null ? c.buying_power : c.day_buying_power), day_buying_power: num(c.day_buying_power), overnight_buying_power: num(c.overnight_buying_power),
    long_value: num(bal.total_market_value), short_value: null, day_pnl: num(bal.total_day_profit_loss), status: 'ACTIVE' };
}
/** The account; with a T5 `book` (lib/books.js) its numbers are the book's, and `book` rides along. */
export async function account(env, url, fetchFn = fetch, book = null) {
  const a = await pick(env, url, fetchFn);
  const [bal, kill] = await Promise.all([balance(env, a, fetchFn), killOn(env)]);
  const list = await accounts(env, fetchFn);
  return json({ ok: true, paper: true, broker: 'webull', kill, clock: null, account: applyBook(book, acctOut(a, bal)), book,
    accounts: list.map((x) => ({ id: x.account_id, label: x.account_label, class: x.account_class })) });
}
/** The broker's own account numbers (no book), fresh: the book's baseline (T5). */
export async function rawAccount(env, url, fetchFn = fetch) { clearCache(true); const a = await pick(env, url, fetchFn); return acctOut(a, await balance(env, a, fetchFn)); }

/* ── positions and orders, in lib/paper.js's shapes ───────────────────────── */
export function positionOut(p) {
  const qty = num(p.quantity != null ? p.quantity : p.qty), price = num(p.last_price != null ? p.last_price : p.price);
  return { symbol: p.symbol, qty: qty == null ? null : Math.abs(qty), side: qty != null && qty < 0 ? 'short' : 'long', avg: num(p.cost_price != null ? p.cost_price : p.avg_cost), price,
    value: num(p.market_value), pnl: num(p.unrealized_profit_loss), pnlPct: num(p.unrealized_profit_loss_rate), dayPnl: num(p.day_profit_loss) };
}
async function rawPositions(env, a, fetchFn) {
  return cached('pos:' + a.account_id, async () => listOf(must(await wb(env, 'GET', '/openapi/assets/positions', { query: { account_id: a.account_id }, version: 'v2' }, fetchFn), 'the positions')));
}
export async function positions(env, url, fetchFn = fetch) {
  const a = await pick(env, url, fetchFn);
  return json({ ok: true, paper: true, broker: 'webull', positions: (await rawPositions(env, a, fetchFn)).map(positionOut) });
}
/** One Webull order group → Alpaca-shaped orders (a combo's first leg carries the others in `legs`). */
export function ordersOut(groups) {
  const out = [];
  for (const g of groups || []) {
    const legs = (g.orders || []).map((o) => ({
      id: o.client_order_id || g.client_order_id, broker_id: o.order_id, symbol: o.symbol, side: String(o.side || '').toLowerCase(), type: TYPE_IN[o.order_type] || String(o.order_type || '').toLowerCase(),
      qty: num(o.total_quantity), filled_qty: num(o.filled_quantity), filled_avg_price: num(o.filled_price), limit_price: num(o.limit_price), stop_price: num(o.stop_price),
      trail_price: o.trailing_type === 'AMOUNT' ? num(o.trailing_stop_step) : null, trail_percent: o.trailing_type === 'PERCENTAGE' ? num(o.trailing_stop_step) * 100 : null,
      status: STATUS_IN[o.status] || String(o.status || '').toLowerCase(), time_in_force: String(o.time_in_force || '').toLowerCase(), ...sessionIn(o.support_trading_session),
      created_at: o.place_time_at || (Number(o.place_time) > 0 ? new Date(Number(o.place_time)).toISOString() : null),
      filled_at: o.filled_time_at || (Number(o.filled_time) > 0 ? new Date(Number(o.filled_time)).toISOString() : null), combo: o.combo_type || g.combo_type || 'NORMAL' }));
    if (!legs.length) continue;
    const master = legs.find((l) => l.combo === 'MASTER') || legs[0];
    out.push({ ...master, order_class: g.combo_type && g.combo_type !== 'NORMAL' ? (legs.length === 3 ? 'bracket' : String(g.combo_type).toLowerCase()) : 'simple', combo_id: g.combo_order_id || null,
      legs: legs.filter((l) => l !== master) });
  }
  return groupCombos(out);
}
const PART = new Set(['MASTER', 'STOP_PROFIT', 'STOP_LOSS', 'OTO', 'OCO']);
/** TR1 (measured on the sandbox 2026-11-23): the open-order list gives each part of a bracket as its own group (MASTER,
 *  STOP_PROFIT, STOP_LOSS sharing one combo id), so the page saw a take profit as a lone "Sell LMT". Parts with one combo
 *  id become one order: the MASTER with the others as its legs (class bracket, oto or oco, as Alpaca's), each leg "held"
 *  while the entry waits, as Alpaca says it. Without a MASTER (filled, so gone from the open list) an OCO pair stays one
 *  order with the take profit first; anything else is left as it came. */
export function groupCombos(list) {
  const by = new Map(), out = [];
  for (const o of list) {
    const parts = [o, ...(o.legs || [])];
    if (!o.combo_id || !parts.some((x) => PART.has(x.combo))) { out.push(o); continue; }
    if (!by.has(o.combo_id)) { by.set(o.combo_id, []); out.push({ combo: o.combo_id }); }
    by.get(o.combo_id).push(...parts.map((x) => { const { legs, ...rest } = x; return rest; }));
  }
  return out.map((o) => {
    if (!o.combo || o.id) return o;
    const parts = [...new Map(by.get(o.combo).map((x) => [x.id, x])).values()];
    const master = parts.find((x) => x.combo === 'MASTER');
    if (!master) {
      if (parts.length === 1) return { ...parts[0], order_class: 'simple', combo_id: o.combo, legs: [] };
      const tp = parts.find((x) => x.combo === 'STOP_PROFIT' || x.type === 'limit') || parts[0];
      return { ...tp, order_class: 'oco', combo_id: o.combo, legs: parts.filter((x) => x !== tp) };
    }
    const legs = parts.filter((x) => x !== master);
    const waits = OPEN.has(master.status) && !(master.filled_qty > 0);
    const cls = legs.length >= 2 ? 'bracket' : legs.length === 1 ? 'oto' : 'simple';
    return { ...master, order_class: cls, combo_id: o.combo, legs: legs.map((l) => (waits && OPEN.has(l.status) ? { ...l, status: 'held' } : l)) };
  });
}
async function openGroups(env, a, fetchFn) {
  return cached('open:' + a.account_id, async () => {
    const all = []; let key = null;
    for (let i = 0; i < 5; i++) {   // at most 5 pages (the endpoint allows 2 reads per 2 s)
      const r = must(await wb(env, 'GET', '/trading/orders/open-orders/list', { query: { account_id: a.account_id, ...(key ? { pagination_key: key } : {}) } }, fetchFn), 'the open orders');
      all.push(...listOf(r)); key = r && r.pagination_key; if (!key) break;
    }
    return all;
  });
}
async function historyGroups(env, a, fetchFn) {
  return cached('hist:' + a.account_id, async () => listOf(must(await wb(env, 'GET', '/trading/orders/historical-orders/list', { query: { account_id: a.account_id } }, fetchFn), 'the order history')));
}
/** T7: the account's order history, Alpaca-shaped (lib/order-watch.js). */
export async function recentOrders(env, fetchFn = fetch) {
  const a = await pick(env, null, fetchFn);
  return ordersOut(await historyGroups(env, a, fetchFn));
}
export async function orders(env, url, fetchFn = fetch) {
  const status = ['open', 'closed', 'all'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'open';
  const a = await pick(env, url, fetchFn);
  let list;
  if (status === 'open') list = ordersOut(await openGroups(env, a, fetchFn));
  else {
    const hist = ordersOut(await historyGroups(env, a, fetchFn));
    list = (status === 'closed' ? hist.filter((o) => !OPEN.has(o.status)) : hist).filter((o) => !isTestTrade(o.symbol, o.created_at));
  }
  return json({ ok: true, paper: true, broker: 'webull', orders: list });
}
export async function activities(env, url, fetchFn = fetch) {
  const cursor = url.searchParams.get('cursor') || '';
  const start = url.searchParams.get('start') || '';
  if (cursor.length > 4096) throw fail(400, 'Invalid history cursor');
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  const now = Date.now();
  let end = new Date(now).toISOString(), page = cursor;
  // Webull requires both bounds when a date range is specified. Keep the
  // end bound in the continuation so a page uses exactly the original range.
  if (cursor.startsWith('[')) {
    try { [end, page] = JSON.parse(cursor); }
    catch { throw fail(400, 'Invalid history cursor'); }
    if (!start || typeof end !== 'string' || !iso.test(end) || !(Date.parse(end) <= now) ||
        typeof page !== 'string' || !page) throw fail(400, 'Invalid history cursor');
  }
  if (page.length > 2048 || (start && (!iso.test(start) || !(Date.parse(start) < Date.parse(end))))) {
    throw fail(400, 'Invalid history parameters');
  }
  const a = await pick(env, url, fetchFn);
  let groups, next = null;
  if (start || page) {
    const history = await cached('journal:' + JSON.stringify([a.account_id, start, cursor]), async () => {
      const query = { account_id: a.account_id, ...(start ? { start_time: start, end_time: end } : {}),
        ...(page ? { pagination_key: page } : {}) };
      const result = must(await wb(env, 'GET', '/trading/orders/historical-orders/list', { query }, fetchFn), 'the order history');
      return { groups: listOf(result), next: result?.pagination_key
        ? (start ? JSON.stringify([end, result.pagination_key]) : result.pagination_key) : null };
    });
    ({ groups, next } = history);
  } else groups = await historyGroups(env, a, fetchFn);
  const journal = url.searchParams.get('journal') === '1';
  const fills = [];
  for (const o of ordersOut(groups)) for (const x of [o, ...o.legs]) {
    if (!(x.filled_qty > 0) || !x.broker_id || isTestTrade(x.symbol, x.filled_at || x.created_at)) continue;
    fills.push({ id: 'wb:' + x.broker_id, at: Date.parse(x.filled_at || x.created_at) || null, order: journal ? x.broker_id : x.id,
      ...(journal ? { client: x.id, combo: o.combo_id } : {}), symbol: x.symbol, side: x.side, qty: x.filled_qty, price: x.filled_avg_price, type: x.status === 'filled' ? 'fill' : 'partial_fill' });
  }
  fills.sort((p, q) => (q.at || 0) - (p.at || 0));
  return json({ ok: true, paper: true, broker: 'webull', next, ...(journal ? { attributed: true } : {}),
    fills: journal ? await attributePaperFills(env.DB, 'webull', fills) : fills });
}

/** Webull's support_trading_session in the shared order shape (Batch 5 D2): ALL = extended hours; NIGHT / ALL_DAY are named too. */
export function sessionIn(s) {
  const v = String(s || 'CORE').toUpperCase();
  return v === 'NIGHT' ? { extended_hours: true, session: 'night' } : v === 'ALL_DAY' ? { extended_hours: true, session: 'all_day' } : v === 'ALL' ? { extended_hours: true } : {};
}

/* ── writes ───────────────────────────────────────────────────────────────── */
/** An Alpaca-shaped order (core/venue.js) → Webull's new_orders. Pure; exported for the tests. */
export function webullBody(o, accountId, cid) {
  // support_trading_session: CORE (regular), ALL (pre + after hours), NIGHT (8 PM-4 AM New York), ALL_DAY (8 PM-8 PM, since 2026-11-28).
  const tif = String(o.time_in_force || 'day').toUpperCase(), session = o.session === 'all_day' ? 'ALL_DAY' : o.session === 'night' ? 'NIGHT' : o.extended_hours ? 'ALL' : 'CORE';
  const leg = (x, combo, id) => {
    const l = { client_order_id: id, combo_type: combo, symbol: o.symbol, instrument_type: 'EQUITY', market: 'US', side: String(x.side).toUpperCase(), order_type: TYPE_OUT[x.type],
      time_in_force: tif, support_trading_session: session, entrust_type: 'QTY', quantity: String(num(x.qty)) };
    if (x.limit_price != null) l.limit_price = String(num(x.limit_price));
    if (x.stop_price != null) l.stop_price = String(num(x.stop_price));
    if (x.type === 'trailing_stop') {
      if (x.trail_percent != null) { l.trailing_type = 'PERCENTAGE'; l.trailing_stop_step = String(num(x.trail_percent) / 100); }
      else { l.trailing_type = 'AMOUNT'; l.trailing_stop_step = String(num(x.trail_price)); }
    }
    return l;
  };
  const cls = o.order_class || 'simple', exit = o.side === 'buy' ? 'sell' : 'buy';
  if (cls === 'simple') return { account_id: accountId, new_orders: [leg(o, 'NORMAL', cid)] };
  if (cls === 'bracket') {
    const tp = o.take_profit, sl = o.stop_loss;
    return { account_id: accountId, client_combo_order_id: cid, new_orders: [leg(o, 'MASTER', cid + 'm'),
      leg({ side: exit, type: 'limit', qty: o.qty, limit_price: tp.limit_price }, 'STOP_PROFIT', cid + 'p'),
      leg({ side: exit, type: sl.limit_price ? 'stop_limit' : 'stop', qty: o.qty, stop_price: sl.stop_price, limit_price: sl.limit_price }, 'STOP_LOSS', cid + 's')] };
  }
  if (cls === 'oto') {
    const sl = o.stop_loss, tp = o.take_profit, then = sl ? { side: exit, type: sl.limit_price ? 'stop_limit' : 'stop', qty: o.qty, stop_price: sl.stop_price, limit_price: sl.limit_price } : { side: exit, type: 'limit', qty: o.qty, limit_price: tp.limit_price };
    return { account_id: accountId, client_combo_order_id: cid, new_orders: [leg(o, 'MASTER', cid + 'm'), leg(then, 'OTO', cid + 'o')] };
  }
  if (cls === 'oco') {   // two exits on a held position: a limit (take profit) and a stop
    return { account_id: accountId, client_combo_order_id: cid, new_orders: [leg({ side: o.side, type: 'limit', qty: o.qty, limit_price: o.take_profit ? o.take_profit.limit_price : o.limit_price }, 'OCO', cid + 'p'),
      leg({ side: o.side, type: o.stop_loss.limit_price ? 'stop_limit' : 'stop', qty: o.qty, stop_price: o.stop_loss.stop_price, limit_price: o.stop_loss.limit_price }, 'OCO', cid + 's')] };
  }
  throw fail(400, 'order class is simple, bracket, oco or oto');
}
const WHO = ['tony', 'run', 'neo'];
function whoOf(b) { if (!b || !WHO.includes(b.who)) throw fail(400, 'who is tony, run or neo'); return b.who; }
async function logRow(env, row) {
  try {
    await env.DB.prepare('INSERT OR IGNORE INTO paper_orders (id, at, day, run, who, reason, symbol, side, type, qty, body, status, broker) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(row.id, row.at, dayNY(row.at), null, row.who, row.reason || null, row.symbol, row.side, row.type, row.qty, JSON.stringify(row.body), row.status, 'webull').run();
  } catch (e) {
    // Fails closed: an order that cannot be logged is not sent.
    if (/no such (table|column)|has no column named/i.test(String(e && e.message))) throw fail(503, 'the order log has no broker column yet (D1 migration 0014_broker.sql): Webull orders wait for it');
    throw e;
  }
}
async function closes(env, a, o, fetchFn) {
  if (!o || (o.order_class && o.order_class !== 'simple' && o.order_class !== 'oco')) return false;   // T6: an OCO exit only closes too
  const p = (await rawPositions(env, a, fetchFn)).map(positionOut).find((x) => x.symbol === o.symbol);
  return !!p && pos(num(o.qty)) && num(o.qty) <= p.qty && (p.side === 'long' ? o.side === 'sell' : o.side === 'buy');
}

export async function place(env, req, url, { fetchFn = fetch, now = Date.now(), priceOf = null, book = null } = {}) {
  const b = await bodyOf(req, 8000), o = b && b.order, who = whoOf(b);
  const reason = String((b && b.reason) || '').trim().slice(0, 400);
  if (who !== 'tony' && !reason) throw fail(400, 'an order from a strategy or Iris carries its reason');
  if (o && o.notional != null) throw fail(422, 'Webull paper takes share quantities here, not a dollar amount');
  const a = await pick(env, url, fetchFn);
  const closing = !!(b && b.closing) && o && SYM_RE.test(String(o.symbol || '')) && await closes(env, a, o, fetchFn);
  if (b && b.closing && !closing) throw fail(422, 'that order does not only close a position (the side, the size or the position is not there)');
  const [kill, acct] = await Promise.all([killOn(env), cached('bal:' + a.account_id, async () => must(await wb(env, 'GET', '/openapi/assets/balance', { query: { account_id: a.account_id }, version: 'v2' }, fetchFn), 'the balance')).catch(() => null)]);
  // T5: with a book, its equity sizes the order and its buying power caps it.
  const shown = acct && book ? applyBook(book, acctOut(a, acct)) : null;
  const equity = shown ? shown.equity : acct ? num(acct.total_net_liquidation_value) : null, price = priceOf ? await priceOf(o && o.symbol) : null;
  const chk = checkOrder(o, { price, equity, kill, closing, stale: !!(b && b.stale) });
  if (!chk.ok) throw fail(422, chk.errors.join('; '), { errors: chk.errors });
  const over = overBook(shown, o, price, closing);
  if (over) throw fail(422, over, { errors: [over] });
  if (!closing && !pos(equity)) throw fail(503, 'the Webull paper account could not be read, so the order cannot be sized against it: try again');
  if (!closing && !pos(num(o.limit_price) || num(o.stop_price) || price)) throw fail(503, 'no current price to size this order against the limits: try again, or give a limit price');
  if (o.type === 'trailing_stop' && String(o.time_in_force || 'day') !== 'day') throw fail(422, 'Webull takes trailing stops as day orders only');
  const cid = CID_RE.test(String(o.client_order_id || '')) ? String(o.client_order_id) : ('w' + now.toString(36) + Math.random().toString(36).slice(2, 8));
  const body = webullBody(o, a.account_id, cid);
  await logRow(env, { id: cid, at: now, who, reason, symbol: o.symbol, side: o.side, type: o.type, qty: num(o.qty), body, status: 'sent' });
  const r = await wb(env, 'POST', '/trading/orders/place', { body, category: true }, fetchFn);
  clearCache();
  await env.DB.prepare('UPDATE paper_orders SET alpaca_id = ?, status = ?, error = ? WHERE id = ?')
    .bind(r.ok ? (r.body.order_id || r.body.combo_order_id || null) : null, r.ok ? 'new' : 'refused', r.ok ? null : String((r.body && r.body.message) || r.status).slice(0, 300), cid).run().catch(() => {});
  const ok = must(r, 'the order');
  await armNight(env, o, now);   // Batch 5 D2: an Overnight / 24 hours order keeps the order watch on overnight
  // A combo's entry is listed under its own id (cid + 'm'), so that is the id handed back (TR1: one id for one order).
  return json({ ok: true, paper: true, broker: 'webull', order: { id: !body.client_combo_order_id ? cid : o.order_class === 'oco' ? cid + 'p' : cid + 'm', broker_id: ok.order_id || null, combo_id: ok.combo_order_id || null, symbol: o.symbol, side: o.side, type: o.type, qty: num(o.qty), status: 'new' } });
}
async function detail(env, a, cid, fetchFn) {
  const r = must(await wb(env, 'GET', '/trading/orders/get', { query: { account_id: a.account_id, client_order_id: cid } }, fetchFn), 'the order');
  const o = ordersOut([r])[0];
  if (!o) throw fail(404, 'no such order');
  return [o, ...o.legs].find((x) => x.id === cid) || o;
}
export async function replace(env, req, url, id, { fetchFn = fetch, priceOf = null, now = Date.now(), book = null } = {}) {
  if (!CID_RE.test(id)) throw fail(400, 'not an order id');
  const b = await bodyOf(req, 2000), who = whoOf(b), patch = {};
  for (const k of ['qty', 'limit_price', 'stop_price', 'trail']) if (b && b[k] != null) { const v = num(b[k]); if (!pos(v)) throw fail(400, k + ' must be above zero'); patch[k] = v; }
  if (!Object.keys(patch).length) throw fail(400, 'nothing to change');
  const a = await pick(env, url, fetchFn);
  const [was, kill, acct] = await Promise.all([detail(env, a, id, fetchFn), killOn(env), cached('bal:' + a.account_id, async () => must(await wb(env, 'GET', '/openapi/assets/balance', { query: { account_id: a.account_id }, version: 'v2' }, fetchFn), 'the balance')).catch(() => null)]);
  if (!OPEN.has(was.status) && was.status !== 'held') throw fail(409, `the order is ${was.status}: only an open order can change`);
  const next = { symbol: was.symbol, side: was.side, type: was.type, time_in_force: was.time_in_force, qty: patch.qty || was.qty, limit_price: patch.limit_price || was.limit_price, stop_price: patch.stop_price || was.stop_price,
    ...(was.type === 'trailing_stop' ? (was.trail_percent != null ? { trail_percent: patch.trail || was.trail_percent } : { trail_price: patch.trail || was.trail_price }) : {}) };
  const shown = acct && book ? applyBook(book, acctOut(a, acct)) : null;
  const equity = shown ? shown.equity : acct ? num(acct.total_net_liquidation_value) : null, price = priceOf ? await priceOf(was.symbol) : null;
  if (!pos(equity)) throw fail(503, 'the Webull paper account could not be read, so the change cannot be checked: try again');
  const chk = checkOrder(next, { price, equity, kill });
  if (!chk.ok) throw fail(422, chk.errors.join('; '), { errors: chk.errors });
  // T5: a change may not raise the order past the book's buying power (only the increase counts).
  const over = overBook(shown, next, price, false, orderValue(was, price));
  if (over) throw fail(422, over, { errors: [over] });
  // Webull refuses a replace that changes the time in force (found on the sandbox): it is always sent unchanged.
  const m = { client_order_id: id, quantity: String(next.qty), time_in_force: String(was.time_in_force).toUpperCase(), order_type: TYPE_OUT[was.type] };
  if (next.limit_price != null) m.limit_price = String(next.limit_price);
  if (next.stop_price != null) m.stop_price = String(next.stop_price);
  if (was.type === 'trailing_stop') { m.trailing_type = was.trail_percent != null ? 'PERCENTAGE' : 'AMOUNT'; m.trailing_stop_step = String(was.trail_percent != null ? next.trail_percent / 100 : next.trail_price); }
  await logRow(env, { id: 'x' + now.toString(36) + Math.random().toString(36).slice(2, 6), at: now, who, reason: 'replaced ' + id, symbol: was.symbol, side: was.side, type: was.type, qty: next.qty, body: m, status: 'replaced' });
  const r = await wb(env, 'POST', '/trading/orders/replace', { body: { account_id: a.account_id, modify_orders: [m] } }, fetchFn);
  clearCache();
  must(r, 'the change');
  return json({ ok: true, paper: true, broker: 'webull', order: { ...was, qty: next.qty, limit_price: next.limit_price, stop_price: next.stop_price } });
}
export async function cancel(env, url, id, fetchFn = fetch) {
  if (!CID_RE.test(id)) throw fail(400, 'not an order id');
  const a = await pick(env, url, fetchFn);
  const r = await wb(env, 'POST', '/trading/orders/cancel', { body: { account_id: a.account_id, client_order_id: id } }, fetchFn);
  clearCache();
  if (!r.ok && !(r.status === 417 && /not present/i.test(JSON.stringify(r.body || '')))) must(r, 'the cancel');
  await env.DB.prepare("UPDATE paper_orders SET status = 'canceled' WHERE id = ? AND broker = 'webull'").bind(id).run().catch(() => {});
  return json({ ok: true, paper: true, broker: 'webull', canceled: id });
}
/**
 * Take one take profit or stop loss off an order and keep the rest (TR1, Tony's #37). On the sandbox (2026-11-23) a
 * bracket's leg cancels alone: the entry and the other leg stay. So the leg is cancelled; if Webull took the other exit
 * with it all the same (an OCO pair on a position), that exit is placed again as a closing order of its own.
 */
export async function dropLeg(env, req, url, id, { fetchFn = fetch, now = Date.now(), wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!CID_RE.test(id)) throw fail(400, 'not an order id');
  const b = await bodyOf(req, 1000), who = whoOf(b), pid = String((b && b.parent) || '');
  if (!CID_RE.test(pid)) throw fail(400, 'the order the leg belongs to is needed (parent)');
  const a = await pick(env, url, fetchFn);
  clearCache();
  const group = ordersOut(await openGroups(env, a, fetchFn)).find((o) => o.id === pid || (o.legs || []).some((l) => l.id === pid) || (o.legs || []).some((l) => l.id === id));
  const parts = group ? [group, ...group.legs] : [];
  const drop = parts.find((x) => x.id === id);
  if (!drop || !group || group.order_class === 'simple') throw fail(404, 'that take profit or stop loss is not part of this order');
  const exits = group.order_class === 'oco' ? parts : group.legs;
  const kept = exits.filter((x) => x.id !== id && (OPEN.has(x.status) || x.status === 'held'));
  const name = (x) => (x.type === 'stop' || x.type === 'stop_limit' || x.type === 'trailing_stop' ? 'stop loss' : 'take profit');
  const r = await wb(env, 'POST', '/trading/orders/cancel', { body: { account_id: a.account_id, client_order_id: id } }, fetchFn);
  clearCache();
  if (!r.ok && !(r.status === 417 && /not present/i.test(JSON.stringify(r.body || '')))) must(r, 'the cancel');
  await env.DB.prepare("UPDATE paper_orders SET status = 'canceled' WHERE id = ? AND broker = 'webull'").bind(id).run().catch(() => {});
  const steps = ['the ' + name(drop) + ' was cancelled'];
  let order = null;
  // While the entry waits, the sandbox keeps the other leg (measured): nothing to wait for or put back.
  const waiting = group.order_class !== 'oco' && OPEN.has(group.status) && !(group.filled_qty > 0);
  for (const k of waiting ? [] : kept) {
    let st = null;
    for (let t = 0; t < 4; t++) { await wait(t ? 700 : 400); clearCache(); try { st = (await detail(env, a, k.id, fetchFn)).status; } catch (e) { st = null; } if (st === 'canceled') break; }
    if (st !== 'canceled') continue;
    const o = { symbol: k.symbol, side: k.side, type: k.type, qty: k.qty, time_in_force: k.time_in_force === 'gtc' ? 'gtc' : 'day', limit_price: k.limit_price, stop_price: k.stop_price, trail_percent: k.trail_percent, trail_price: k.trail_price };
    if (!(await closes(env, a, o, fetchFn))) throw fail(409, `${steps.join('; ')}; the ${name(k)} went with it and no longer matches the position, so it was not placed again`);
    const cid = 'k' + now.toString(36) + Math.random().toString(36).slice(2, 6), body = webullBody(o, a.account_id, cid);
    await logRow(env, { id: cid, at: now, who, reason: `kept the ${name(k)} of ${pid}`, symbol: o.symbol, side: o.side, type: o.type, qty: num(o.qty), body, status: 'sent' });
    const p = await wb(env, 'POST', '/trading/orders/place', { body, category: true }, fetchFn);
    clearCache();
    await env.DB.prepare('UPDATE paper_orders SET alpaca_id = ?, status = ?, error = ? WHERE id = ?')
      .bind(p.ok ? (p.body.order_id || null) : null, p.ok ? 'new' : 'refused', p.ok ? null : String((p.body && p.body.message) || p.status).slice(0, 300), cid).run().catch(() => {});
    if (!p.ok) throw fail(502, `${steps.join('; ')}; but Webull refused placing the ${name(k)} again (${(p.body && p.body.message) || 'HTTP ' + p.status}): the position has no ${name(k)} now`, { webull: p.status });
    order = { id: cid, symbol: o.symbol, side: o.side, type: o.type, qty: num(o.qty), status: 'new' };
    steps.push('the ' + name(k) + ' was placed again on its own');
  }
  return json({ ok: true, paper: true, broker: 'webull', order, kept: kept.length ? (name(kept[0]) === 'stop loss' ? 'sl' : 'tp') : null, steps });
}
export async function closePosition(env, url, sym, { fetchFn = fetch, now = Date.now() } = {}) {
  if (!SYM_RE.test(sym)) throw fail(400, 'not a ticker');
  const a = await pick(env, url, fetchFn);
  const p = (await rawPositions(env, a, fetchFn)).map(positionOut).find((x) => x.symbol === sym);
  if (!p || !pos(p.qty)) throw fail(404, 'no ' + sym + ' position');
  const o = { symbol: sym, side: p.side === 'long' ? 'sell' : 'buy', type: 'market', qty: p.qty, time_in_force: 'day' };
  const cid = 'c' + now.toString(36) + Math.random().toString(36).slice(2, 6), body = webullBody(o, a.account_id, cid);
  await logRow(env, { id: cid, at: now, who: 'tony', reason: 'close position', symbol: sym, side: o.side, type: 'market', qty: p.qty, body, status: 'sent' });
  const r = await wb(env, 'POST', '/trading/orders/place', { body, category: true }, fetchFn);
  clearCache();
  const ok = must(r, 'closing ' + sym);
  return json({ ok: true, paper: true, broker: 'webull', order: { id: cid, broker_id: ok.order_id || null, symbol: sym, side: o.side, type: 'market', qty: p.qty } });
}
/** Cancel every open order, one by one (Webull has no cancel-all) → { canceled, failed: [ids] }. */
async function cancelAll(env, a, fetchFn) {
  clearCache();
  const open = ordersOut(await openGroups(env, a, fetchFn));
  let canceled = 0; const failed = [];
  for (const o of open) for (const x of [o, ...o.legs]) {
    if (!OPEN.has(x.status) && x.status !== 'held') continue;   // a waiting bracket's legs are 'held' (groupCombos)
    const r = await wb(env, 'POST', '/trading/orders/cancel', { body: { account_id: a.account_id, client_order_id: x.id } }, fetchFn);
    if (r.ok || (r.status === 417 && /not present/i.test(JSON.stringify(r.body || '')))) canceled++; else failed.push(x.id);   // a combo's legs go with its master
  }
  clearCache();
  return { canceled, failed };
}
/** A book reset (T5): cancel every open order, then close every position at market (logged as Tony's "book reset").
 *  The sandbox takes market orders only in market hours: a close it refuses is in `failed`, never hidden. */
export async function flatten(env, url, { fetchFn = fetch, now = Date.now() } = {}) {
  const a = await pick(env, url, fetchFn);
  const { canceled, failed: notCanceled } = await cancelAll(env, a, fetchFn);
  if (notCanceled.length) throw fail(502, `${canceled} open Webull order(s) were cancelled but ${notCanceled.length} were not: the book was not reset; press Reset again`, { canceled, failed: notCanceled });
  const closing = [], failed = [];
  for (const p of (await rawPositions(env, a, fetchFn)).map(positionOut)) {
    if (!pos(p.qty)) continue;
    const o = { symbol: p.symbol, side: p.side === 'long' ? 'sell' : 'buy', type: 'market', qty: p.qty, time_in_force: 'day' };
    const cid = 'r' + now.toString(36) + Math.random().toString(36).slice(2, 6), body = webullBody(o, a.account_id, cid);
    await logRow(env, { id: cid, at: now, who: 'tony', reason: 'book reset', symbol: p.symbol, side: o.side, type: 'market', qty: p.qty, body, status: 'sent' });
    const r = await wb(env, 'POST', '/trading/orders/place', { body, category: true }, fetchFn);
    if (r.ok) closing.push(p.symbol);
    else { failed.push(p.symbol); await env.DB.prepare('UPDATE paper_orders SET status = ?, error = ? WHERE id = ?').bind('refused', String((r.body && r.body.message) || r.status).slice(0, 300), cid).run().catch(() => {}); }
  }
  clearCache();
  return { canceled, closing, failed };
}

/** This broker's kill switch: on cancels every open order (each one: Webull has no cancel-all); only closing orders go out until it is off. */
export async function kill(env, req, url, fetchFn = fetch) {
  const b = await bodyOf(req, 500), on = !(b && b.on === false), now = Date.now();
  await env.DB.prepare('INSERT INTO meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at').bind('webull_kill', on ? '1' : '0', now).run();
  if (!on) return json({ ok: true, broker: 'webull', kill: false });
  const a = await pick(env, url, fetchFn);
  const { canceled, failed } = await cancelAll(env, a, fetchFn);
  if (failed.length) throw fail(502, `the Webull kill switch is on, but ${failed.length} open order(s) were not cancelled: press it again`, { kill: true, failed });
  const held = (await rawPositions(env, a, fetchFn)).length;
  return json({ ok: true, broker: 'webull', kill: true, canceled, unprotected: held });
}
