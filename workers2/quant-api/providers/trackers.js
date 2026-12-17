// Free feeds for the non-equity instruments in Webull's Trackers list.
// The 2- and 10-year yields (Tony 2026-12-03: "the Yield charts do not update in real time"): CNBC's quote service
// first (Tradeweb's live yields, no key), kept LIVE_S in the edge cache so every device together makes about one call a
// minute; when it does not answer, FRED's daily values as stored in D1 (FRED refuses this worker, so the PC reads it:
// lib/macro.js) and Treasury's official file (kept TREASURY_S). The daily chart ends on today's live yield until then.
import { call, noteBad, BARS_TIMEOUT } from '../lib/net.js';
import { nyClock, nyDate, nyMidnight } from '../lib/time.js';

export const LIVE_S = 60, DAILY_S = 900, TREASURY_S = 1800, LIVE_MAX_AGE = 4 * 86_400_000;
const CNBC = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=US2Y%7CUS10Y&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1';
const edge = () => (typeof caches !== 'undefined' && caches.default) || null;
const cacheGet = async (key) => { const c = edge(); if (!c) return null; const r = await c.match(key).catch(() => null); return r ? r.json() : null; };
const cachePut = async (key, v, ttlS) => { const c = edge(); if (c) await c.put(key, new Response(JSON.stringify(v), { headers: { 'cache-control': 'public, max-age=' + ttlS } })).catch(() => {}); };
const pctNum = (x) => { const v = Number(String(x == null ? '' : x).replace(/[%,\s]/g, '')); return String(x || '').trim() && Number.isFinite(v) && v > 0 ? v : null; };

/** CNBC's quote answer → { US2Y, US10Y } live quotes (pure: the tests feed it). A quote older than LIVE_MAX_AGE is left out. */
export function readCnbc(j, now) {
  const list = (j && j.FormattedQuoteResult && j.FormattedQuoteResult.FormattedQuote) || [];
  const out = {};
  for (const q of list) {
    if (!q || !isYield(q.symbol)) continue;
    const price = pctNum(q.last), t = Date.parse(q.last_time || '');
    if (!price || !Number.isFinite(t) || now - t > LIVE_MAX_AGE) continue;
    out[q.symbol] = { symbol: q.symbol, price, prevClose: pctNum(q.previous_day_closing), open: pctNum(q.open), high: pctNum(q.high), low: pctNum(q.low),
      t: Math.min(t, now), heard: now, provider: 'cnbc', realtime: q.realTime === 'true' || q.realTime === true, delayMs: 0, daily: false };
  }
  return out;
}
/** Both live yields, from the edge cache when under LIVE_S old, else one CNBC call → { US2Y?, US10Y? } (may be empty). */
export async function liveYields(L, now) {
  const key = 'https://quant-api.cache/yields-live';
  const hit = await cacheGet(key);
  if (hit && now - hit.at < LIVE_S * 1000) return hit.quotes || {};
  let quotes = {};
  try { quotes = readCnbc(await call(L, 'cnbc', CNBC, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } }), now); } catch (e) { /* FRED and Treasury below */ }
  await cachePut(key, { at: now, quotes }, LIVE_S);
  return quotes;
}

export const YAHOO_TRACKERS = Object.freeze({
  VIX: '^VIX', DXY: 'DX-Y.NYB', CLMAIN: 'CL=F', BZMAIN: 'BZ=F', NQMAIN: 'NQ=F', HGMAIN: 'HG=F',
});
const DELAY_MINUTES = { VIX: 15, DXY: 30, CLMAIN: 30, BZMAIN: 30, NQMAIN: 10, HGMAIN: 30 };
const SERIES = { US2Y: 'DGS2', US10Y: 'DGS10' };
const TREASURY_COLUMN = { US2Y: '2 Yr', US10Y: '10 Yr' };
const DAY = 86_400_000;
export const yahooDelay = (s) => (DELAY_MINUTES[s] || 0) * 60_000;
export const isYield = (s) => Object.hasOwn(SERIES, s);
export const isTracker = (s) => isYield(s) || Object.hasOwn(YAHOO_TRACKERS, s);

const daily = (t, c) => ({ t, o: c, h: c, l: c, c, v: 0, vx: 'none' });
/** FRED's stored daily yields of `sym` between two times: the 400-day series, or the whole history when asked further back. */
export async function storedYields(env, sym, from, to) {
  if (!env || !env.DB) return [];
  const read = async (id) => {
    const r = await env.DB.prepare('SELECT body FROM macro_series WHERE id = ?').bind(id).first().catch(() => null);
    try { return r ? JSON.parse(r.body) : []; } catch (e) { return []; }
  };
  const a = nyDate(from), b = nyDate(to);
  let rows = await read(SERIES[sym]);
  if (!rows.length || a < rows[0][0]) {
    const all = await read('hist:' + SERIES[sym]), start = rows.length ? rows[0][0] : '9999';
    rows = [...all.filter((x) => x[0] < start), ...rows];
  }
  return rows.filter(([d, c]) => d >= a && d <= b && c > 0).map(([d, c]) => daily(nyMidnight(d), c));
}

/** Read Treasury's official daily yield CSV, which arrives independently of FRED. */
export function readTreasuryCsv(csv, symbol) {
  const [head, ...rows] = String(csv || '').trim().split(/\r?\n/);
  const columns = (head || '').replace(/^\uFEFF/, '').split(',').map((x) => x.replace(/^"|"$/g, '').trim().toLowerCase());
  const col = columns.indexOf(TREASURY_COLUMN[symbol]?.toLowerCase());
  if (col < 1 || columns[0] !== 'date') return [];
  return rows.flatMap((row) => {
    const cells = row.split(','), m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(cells[0]?.replace(/"/g, '').trim() || '');
    const c = Number(cells[col]);
    return m && c > 0 && Number.isFinite(c) ? [daily(nyMidnight(`${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`), c)] : [];
  }).sort((a, b) => a.t - b.t);
}
const latest = (bars) => bars.at(-1)?.t || 0;
/** The weekday before 'YYYY-MM-DD' (Friday before a Monday). */
const prevWeekday = (day) => { const d = new Date(day + 'T12:00:00Z'); do d.setUTCDate(d.getUTCDate() - 1); while (d.getUTCDay() === 0 || d.getUTCDay() === 6); return d.toISOString().slice(0, 10); };
const stale = (bars, now) => {
  const last = latest(bars), clock = nyClock(now);
  return !last || now - last > 2 * DAY ||
    (clock.dow >= 1 && clock.dow <= 5 && clock.minutes >= 16 * 60 && nyDate(last) < clock.date);
};
const merge = (a, b) => [...new Map([...a, ...b].map((x) => [x.t, x])).values()].sort((x, y) => x.t - y.t);
/** Treasury's yearly file, kept TREASURY_S for everyone (it changes once a day). */
async function treasury(L, year) {
  const key = 'https://quant-api.cache/treasury/' + year, hit = await cacheGet(key);
  if (hit) return hit.csv;
  const csv = await treasuryFile(L, year);
  await cachePut(key, { csv }, TREASURY_S);
  return csv;
}
async function treasuryFile(L, year) {
  const url = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rate-archives/par-yield-curve-rates-${year}.csv`;
  try {
    const csv = await call(L, 'treasury', url, { text: true, timeout: BARS_TIMEOUT });
    if (!readTreasuryCsv(csv, 'US2Y').length) throw noteBad(L, 'treasury', 'CSV has no 2-year rates');
    return csv;
  }
  catch (e) {
    // Treasury's current-month file is published separately from the annual archive.
    const month = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/current-month/par-yield-curve/csv/current-month.csv';
    return call(L, 'treasury-month', month, { text: true, timeout: BARS_TIMEOUT });
  }
}

/** The yields' quotes: live from CNBC, else the latest daily close (FRED's stored values, Treasury; kept DAILY_S). */
export async function yieldQuotes(L, env, syms, now) {
  const live = await liveYields(L, now);
  const quotes = {};
  for (const s of syms) if (live[s]) quotes[s] = live[s];
  const left = syms.filter((s) => !quotes[s]);
  if (!left.length) return quotes;
  const key = 'https://quant-api.cache/yields-daily/' + left.slice().sort().join(',');
  const hit = await cacheGet(key);
  if (hit && now - hit.at < DAILY_S * 1000) return { ...hit.quotes, ...quotes };
  const closes = await dailyYieldQuotes(L, env, left, now);
  await cachePut(key, { at: now, quotes: closes }, DAILY_S);
  return { ...closes, ...quotes };
}

async function dailyYieldQuotes(L, env, syms, now) {
  const fred = {};
  for (const s of syms) fred[s] = await storedYields(env, s, now - 12 * DAY, now);
  let official = null;
  if (syms.some((s) => stale(fred[s], now))) try { official = await treasury(L, nyDate(now).slice(0, 4)); } catch (e) { /* Keep the dated stored values. */ }
  const quotes = {};
  for (const symbol of syms) {
    const fresh = official ? readTreasuryCsv(official, symbol).filter((b) => b.t >= now - 12 * DAY && b.t <= now) : [];
    const bars = merge(fred[symbol], fresh), last = bars.at(-1);
    if (last) quotes[symbol] = { symbol, price: last.c, prevClose: bars.at(-2)?.c ?? null,
      t: last.t, heard: now, provider: fresh.length && latest(fresh) >= latest(fred[symbol]) ? 'treasury' : 'fred', realtime: false, delayMs: 0, daily: true };
  }
  return quotes;
}

export async function yieldBars(L, env, sym, tf, from, to, _adj, now = Date.now()) {
  if (tf !== '1d') return null;
  let bars = await storedYields(env, sym, from, to);
  if (to >= now - 7 * DAY && stale(bars, Math.min(now, to))) try {
    const official = readTreasuryCsv(await treasury(L, nyDate(now).slice(0, 4)), sym).filter((b) => b.t >= from && b.t <= to);
    if (official.length) { bars = merge(bars, official); bars.provider = 'fred+treasury'; }
  } catch (e) { /* The stored bars are still useful, and their dates stay visible. */ }
  // Today's live yield as today's bar until FRED or Treasury publish the day (the chart's line ends where the yield is now).
  if (to >= now - DAY) {
    const q = (await liveYields(L, now))[sym], day = q && nyDate(q.t);
    if (q && day && !bars.some((b) => nyDate(b.t) === day) && nyMidnight(day) >= from && nyMidnight(day) <= to) {
      const provider = bars.provider, add = [{ t: nyMidnight(day), o: q.open || q.price, h: Math.max(q.high || q.price, q.price), l: Math.min(q.low || q.price, q.price), c: q.price, v: 0, vx: 'none', live: true }];
      // The session before, when neither file has it yet (FRED publishes a day late): CNBC's previous close.
      const prev = prevWeekday(day);
      if (q.prevClose && nyMidnight(prev) >= from && !bars.some((b) => nyDate(b.t) === prev) && (!bars.length || nyDate(bars.at(-1).t) < prev)) {
        add.unshift({ t: nyMidnight(prev), o: q.prevClose, h: q.prevClose, l: q.prevClose, c: q.prevClose, v: 0, vx: 'none', live: true });
      }
      bars = merge(bars, add);
      bars.provider = (provider || 'fred') + '+cnbc';
    }
  }
  return bars;
}
