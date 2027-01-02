// Market background (Batch 31 TH2, A1-Priv docs/TradeHub/tax-halts.md): what the Market tab's "Fed odds" and "Fear and
// positioning" cards are made of. Context only: no signal, score or Scanner rule uses it; Helios's Scouts read it as text.
//
//   mkt:ff    30-day fed funds futures, this month and the next 13 (Yahoo's spark, one request), closes of the last 30 sessions
//   mkt:effr  the effective fed funds rate and its target range (New York Fed), last 40 days
//   mkt:fomc  the decision days (newshub's /macro-schedule, which reads the Fed's own calendar daily)
//   mkt:vol   VIX 9-day, VIX and VIX 3-month closes (Cboe's daily files; only their last lines are parsed)
//   mkt:pc    put/call ratios (Cboe's file per day; filled back a few days a pass until KEEP_PC sessions are in)
//   mkt:auc   the Treasury's own schedule of note and bond auctions, about six months ahead (Catalysts shows them)
//   mkt:cot   S&P 500 and Nasdaq-100 futures, funds' and asset managers' longs and shorts (CFTC, weekly)
//
// Kept in D1 `macro_series` as { rows, … } (getMacro skips ids with a colon). The cron calls `tick` every minute, but it looks
// at D1 only on two minutes an hour, and each source is asked only when it can have something new (`due`). A source that
// fails keeps its last rows and is asked again on a later pass; `at` is the last good read, `try` the last attempt.
import { json } from './http.js';
import { nyClock } from './time.js';
import { isTradingDay, addDays } from './holidays.js';
import { Ledger } from './ledger.js';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const IDS = ['mkt:ff', 'mkt:effr', 'mkt:fomc', 'mkt:vol', 'mkt:pc', 'mkt:cot', 'mkt:auc'];
export const MONTHS = 14, KEEP_FF = 30, KEEP_VOL = 260, KEEP_PC = 120, PC_PER_PASS = 5, KEEP_COT = 156;
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
const num = (x) => { const n = typeof x === 'string' && !x.trim() ? NaN : Number(x); return Number.isFinite(n) ? n : null; };
const parse = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };

/** The sessions whose closing files are out by `now` (Cboe posts them in the evening), newest first. */
export function sessionsBack(now, n) {
  const c = nyClock(now), out = [];
  let d = c.minutes >= 18 * 60 + 30 ? c.date : addDays(c.date, -1);
  for (let i = 0; out.length < n && i < n * 2 + 20; i++, d = addDays(d, -1)) if (isTradingDay(d)) out.push(d);
  return out;
}

/* ── the sources ── */
const CODE = 'FGHJKMNQUVXZ';
/** This month and the next MONTHS-1 → [{ m: '2027-01', s: 'ZQF27.CBT' }]. */
export function contracts(now, n = MONTHS) {
  const [y, m] = nyClock(now).date.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => { const k = m - 1 + i, yy = y + Math.floor(k / 12), mm = k % 12; return { m: `${yy}-${String(mm + 1).padStart(2, '0')}`, s: `ZQ${CODE[mm]}${String(yy).slice(2)}.CBT` }; });
}
export const sparkUrl = (list) => `https://query1.finance.yahoo.com/v8/finance/spark?symbols=${list.map((c) => c.s).join(',')}&range=3mo&interval=1d`;
/** Yahoo's spark → { days, px: { '2027-01': [close per day, null where it did not trade] } }, or null when it is not that. */
export function parseSpark(j, list, keep = KEEP_FF) {
  const got = {}, all = new Set();
  for (const c of list) {
    const r = j && j[c.s];
    if (!r || !Array.isArray(r.timestamp) || !Array.isArray(r.close)) continue;
    const by = {};
    r.timestamp.forEach((t, i) => { const p = num(r.close[i]); if (p != null && p > 80 && p < 101) { const d = nyClock(t * 1000).date; by[d] = Math.round(p * 1e4) / 1e4; all.add(d); } });
    if (Object.keys(by).length) got[c.m] = by;
  }
  const days = [...all].sort().slice(-keep);
  if (Object.keys(got).length < 3 || !days.length) return null;
  return { days, px: Object.fromEntries(Object.entries(got).map(([m, by]) => [m, days.map((d) => by[d] ?? null)])) };
}
export const EFFR_URL = 'https://markets.newyorkfed.org/api/rates/unsecured/effr/last/40.json';
export function parseEffr(j) {
  const rows = ((j && j.refRates) || []).map((r) => [r.effectiveDate, num(r.percentRate), num(r.targetRateFrom), num(r.targetRateTo)]).filter((r) => isDay(r[0]) && r.slice(1).every((x) => x != null)).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return rows.length ? rows : null;
}
export const FOMC_URL = 'https://newshub-api.av1.workers.dev/macro-schedule?full=1';
export function parseFomc(j) {
  const ys = (j && j.years && j.years.fomc) || {}, rows = [...new Set(Object.values(ys).flatMap((y) => (y && y.dates) || []).filter(isDay))].sort();
  return rows.length >= 8 ? rows : null;
}
export const VOL_URL = (n) => `https://cdn.cboe.com/api/global/us_indices/daily_prices/${n}_History.csv`;
/** Cboe's history file, its last lines only (it goes back decades) → { 'YYYY-MM-DD': close }. */
export function parseCboe(text, keep = KEEP_VOL) {
  const t = String(text || '');
  if (!/^DATE,OPEN,HIGH,LOW,CLOSE/i.test(t.slice(0, 60).replace(/^\uFEFF/, ''))) return null;
  const out = {};
  for (const line of t.slice(-60 * (keep + 5)).split(/\r?\n/)) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4}),[^,]*,[^,]*,[^,]*,([\d.]+)\s*$/.exec(line);
    if (m && Number(m[4]) > 0) out[`${m[3]}-${m[1]}-${m[2]}`] = Number(m[4]);
  }
  return Object.keys(out).length ? out : null;
}
/** The three files → [[day, vix9d, vix, vix3m]…], the days all three have. */
export function joinVol(a, b, c, keep = KEEP_VOL) { return Object.keys(b).filter((d) => a[d] && c[d]).sort().slice(-keep).map((d) => [d, a[d], b[d], c[d]]); }
export const PC_URL = (d) => `https://cdn.cboe.com/data/us/options/market_statistics/daily/${d}_daily_options`;
/** One day's file → [total, index, equity], or null. */
export function parsePc(j) {
  const of = (n) => { const r = ((j && j.ratios) || []).find((x) => String(x.name).toUpperCase() === n + ' PUT/CALL RATIO'); const v = r ? num(r.value) : null; return v > 0 ? v : null; };
  const out = [of('TOTAL'), of('INDEX'), of('EQUITY')];
  return out[0] == null ? null : out;
}
export const COT_URL = 'https://publicreporting.cftc.gov/resource/gpe5-46if.json?' + new URLSearchParams({
  $select: 'report_date_as_yyyy_mm_dd as d,contract_market_name as n,lev_money_positions_long as ll,lev_money_positions_short as ls,asset_mgr_positions_long as al,asset_mgr_positions_short as ash,open_interest_all as oi',
  $where: "contract_market_name in('E-MINI S&P 500','NASDAQ MINI')", $order: 'report_date_as_yyyy_mm_dd DESC', $limit: String(KEEP_COT * 2),
});
/** → { sp: [[day, fundsLong, fundsShort, managersLong, managersShort, openInterest]…], nq: […] }, oldest first. */
export function parseCot(list) {
  const out = { sp: [], nq: [] };
  for (const r of Array.isArray(list) ? list : []) {
    const k = r.n === 'E-MINI S&P 500' ? 'sp' : r.n === 'NASDAQ MINI' ? 'nq' : null, row = [String(r.d || '').slice(0, 10), num(r.ll), num(r.ls), num(r.al), num(r.ash), num(r.oi)];
    if (k && isDay(row[0]) && row.slice(1).every((x) => x != null)) out[k].push(row);
  }
  for (const k of Object.keys(out)) out[k] = [...new Map(out[k].map((r) => [r[0], r])).values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return out.sp.length && out.nq.length ? out : null;
}

export const AUC_URL = 'https://home.treasury.gov/system/files/221/Tentative-Auction-Schedule.xml';
/** The Treasury's schedule → [[day, years, reopening 0 | 1]…], soonest first: 2- to 30-year notes and bonds, without bills,
 *  TIPS and floating-rate notes. */
export function parseAuctions(xml) {
  const out = new Map();
  for (const b of String(xml || '').split('<AuctionCalendarDate>').slice(1)) {
    const g = (t) => ((new RegExp(`<${t}>([^<]*)</${t}>`).exec(b) || [])[1] || '').trim();
    const term = /^(2|3|5|7|10|20|30)-Year$/.exec(g('SecurityTermWeekYear')), day = g('AuctionDate');
    if (!term || !isDay(day) || !/^(NOTE|BOND)$/.test(g('SecurityType')) || g('TIPS') === 'Y' || g('FloatingRate') === 'Y') continue;
    out.set(day + term[1], [day, Number(term[1]), g('ReOpeningIndicator') === 'Y' ? 1 : 0]);
  }
  return out.size >= 5 ? [...out.values()].sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] < b[0] ? -1 : 1)) : null;
}

/* ── when each is asked ── */
const last = (b) => { const r = b && (Array.isArray(b.rows) ? b.rows : b.rows && b.rows.sp); return r && r.length ? (Array.isArray(r[r.length - 1]) ? r[r.length - 1][0] : r[r.length - 1]) : null; };
/** The ids worth asking now. `have` = { id: { at, try, rows } } as stored. */
export function due(have, now = Date.now()) {
  const c = nyClock(now), out = [], open = isTradingDay(c.date);
  const since = (id, k = 'try') => (have[id] && have[id][k] ? now - have[id][k] : Infinity);
  const wait = (id, ms) => since(id) > ms - 5 * MIN;   // the cron's own minute may drift
  // Futures trade nearly around the clock; they are read while New York works, and once more in the evening.
  if (wait('mkt:ff', open && c.minutes >= 480 && c.minutes < 1050 ? 30 * MIN : 12 * HOUR)) out.push('mkt:ff');
  if (wait('mkt:effr', open && c.minutes >= 540 && last(have['mkt:effr']) < addDays(c.date, -1) ? 2 * HOUR : 12 * HOUR)) out.push('mkt:effr');
  if (wait('mkt:fomc', DAY)) out.push('mkt:fomc');
  if (wait('mkt:auc', DAY)) out.push('mkt:auc');
  const [newest] = sessionsBack(now, 1);
  if (!(last(have['mkt:vol']) >= newest) && wait('mkt:vol', 2 * HOUR)) out.push('mkt:vol');
  if (missingPc(have['mkt:pc'], now).length && wait('mkt:pc', (have['mkt:pc'] && !(last(have['mkt:pc']) >= newest)) ? 2 * HOUR : 25 * MIN)) out.push('mkt:pc');
  // Tuesday's positions come out on Friday at 3:30 PM, later in a holiday week.
  const cot = last(have['mkt:cot']);
  if ((!cot || now > Date.parse(cot + 'T20:30:00Z') + 10 * DAY) && wait('mkt:cot', 3 * HOUR)) out.push('mkt:cot');
  return out;
}
/** Sessions without a put/call row, newest first (`none`: days Cboe answered it has no file for). */
export function missingPc(b, now) {
  const have = new Set([...((b && b.rows) || []).map((r) => r[0]), ...((b && b.none) || [])]);
  return sessionsBack(now, KEEP_PC).filter((d) => !have.has(d));
}

/** Each part's source as Control ▸ Data & AI lists it (A1-Priv TradeHub/data/feeds.js). */
export const SOURCE = { 'mkt:ff': 'yahoo-futures', 'mkt:effr': 'nyfed', 'mkt:fomc': 'fed-calendar', 'mkt:vol': 'cboe', 'mkt:pc': 'cboe', 'mkt:cot': 'cftc', 'mkt:auc': 'treasury-auctions' };

/* ── reading ── */
async function get(url, as, fetchFn) {
  const r = await fetchFn(url, { headers: { 'user-agent': UA, accept: as === 'json' ? 'application/json' : '*/*' }, signal: AbortSignal.timeout(12_000) });
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return as === 'json' ? r.json() : r.text();
}
const need = (x, what) => { if (!x) throw new Error(what + ' sent something else'); return x; };
const READ = {
  async 'mkt:ff'(now, had, f) { const list = contracts(now), got = need(parseSpark(await get(sparkUrl(list), 'json', f), list), 'Yahoo'); return { rows: got.days, px: got.px }; },
  async 'mkt:effr'(now, had, f) { return { rows: need(parseEffr(await get(EFFR_URL, 'json', f)), 'the New York Fed') }; },
  async 'mkt:fomc'(now, had, f) { return { rows: need(parseFomc(await get(FOMC_URL, 'json', f)), 'the Fed calendar') }; },
  async 'mkt:vol'(now, had, f) {
    const [a, b, c] = await Promise.all(['VIX9D', 'VIX', 'VIX3M'].map(async (n) => need(parseCboe(await get(VOL_URL(n), 'text', f)), 'Cboe')));
    return { rows: joinVol(a, b, c) };
  },
  async 'mkt:pc'(now, had, f) {
    const rows = new Map(((had && had.rows) || []).map((r) => [r[0], r])), none = new Set((had && had.none) || []), newest = sessionsBack(now, 1)[0];
    let err = null;
    for (const d of missingPc(had, now).slice(0, PC_PER_PASS)) {
      try { const p = parsePc(await get(PC_URL(d), 'json', f)); if (p) rows.set(d, [d, ...p]); else if (d !== newest) none.add(d); }
      catch (e) { if ((e.status === 403 || e.status === 404)) { if (d !== newest && now - Date.parse(d + 'T21:00:00Z') > 3 * DAY) none.add(d); } else { err = e; break; } }   // today's may only be late
    }
    if (err && rows.size === ((had && had.rows) || []).length) throw err;
    const from = sessionsBack(now, KEEP_PC).at(-1);
    return { rows: [...rows.values()].filter((r) => r[0] >= from).sort((x, y) => (x[0] < y[0] ? -1 : 1)), none: [...none].filter((d) => d >= from).sort() };
  },
  async 'mkt:auc'(now, had, f) { return { rows: need(parseAuctions(await get(AUC_URL, 'text', f)), 'the Treasury') }; },
  async 'mkt:cot'(now, had, f) { return { rows: need(parseCot(await get(COT_URL, 'json', f)), 'the CFTC') }; },
};

export async function stored(env) {
  const rows = (await env.DB.prepare("SELECT id, at, body FROM macro_series WHERE id LIKE 'mkt:%'").all()).results || [];
  return Object.fromEntries(rows.map((r) => [r.id, { at: null, ...parse(r.body, {}), try: r.at }]));
}
/** What was asked, counted and noted like every other source's calls; a source with two parts is as good as its worse one. */
async function report(env, asked, now) {
  if (!asked.length) return;
  const L = await Ledger.load(env, now);
  for (const x of asked.sort((a, b) => b.ok - a.ok)) { if (x.n) L.spend(x.p, x.n); L.note(x.p, x.ok, x.status, x.ok ? x.ms / Math.max(1, x.n) : null, x.why); }
  await L.flush();
}
/** The cron's work. → null on the minutes it does not look, else { asked, failed }. */
export async function tick(env, now = Date.now(), { fetchFn = fetch, force = false } = {}) {
  if (!force && new Date(now).getUTCMinutes() % 30 !== 7) return null;
  const have = await stored(env), ids = due(have, now), failed = {};
  const put = [], asked = [];
  await Promise.all(ids.map(async (id) => {
    const had = have[id] || null, { try: _t, ...kept } = had || {}, t0 = Date.now();
    let body, n = 0, status = 200;
    try { body = { ...(await READ[id](now, had, (...a) => { n++; return fetchFn(...a); })), at: now }; } catch (e) { failed[id] = e.message || String(e); status = e.status || null; body = { ...kept, err: failed[id].slice(0, 120) }; }
    asked.push({ p: SOURCE[id], n, ok: !failed[id], status, ms: Date.now() - t0, why: failed[id] });
    put.push(env.DB.prepare('INSERT INTO macro_series (id, at, body) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at, body = excluded.body').bind(id, now, JSON.stringify(body)));
  }));
  if (put.length) await env.DB.batch(put);
  await report(env, asked, now).catch(() => {});
  return { asked: ids.sort(), failed };
}

/** A source that is asked once a day or a week and has not been since the health rows began: its last real read, as kept with
 *  its figures, in the shape of a health row (GET /usage). Nothing is read once each source has its own row. */
export async function lastReads(env, health) {
  const told = new Set(health.map((h) => h.provider)), out = {};
  if (Object.values(SOURCE).every((p) => told.has(p))) return [];
  for (const [id, b] of Object.entries(await stored(env))) {
    const p = SOURCE[id];
    if (p && !told.has(p) && b.at && !(out[p] && out[p].at > b.try)) out[p] = { provider: p, ok: b.err ? 0 : 1, status: null, latency_ms: null, detail: b.err || null, at: b.try, ok_at: b.at, fails: b.err ? 1 : 0, skip_until: null };
  }
  return Object.values(out);
}

/** GET /background: everything the two cards draw from, each part with when it was last read. */
export async function getBackground(env) {
  const have = await stored(env), part = (id) => { const b = have[id]; return b && b.rows ? { at: b.at, rows: b.rows, ...(b.px ? { px: b.px } : {}), ...(b.err ? { err: b.err } : {}) } : null; };
  return json({ ok: true, ff: part('mkt:ff'), effr: part('mkt:effr'), fomc: part('mkt:fomc'), vol: part('mkt:vol'), pc: part('mkt:pc'), cot: part('mkt:cot'), auc: part('mkt:auc') });
}
