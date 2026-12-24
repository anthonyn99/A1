// Alpaca market data, free plan (paper account key; it cannot touch money).
// Read-only: only data.alpaca.markets is ever called, never the trading API.
//
// Free-plan rule: SIP (the whole market) only up to 15 minutes ago; the live
// edge comes from IEX (`feed=iex`), whose volume is a fraction of the market's.
import { call, noteBad, BARS_TIMEOUT } from '../lib/net.js';
import { bar, dailyStamp, mergeBars } from '../lib/bars.js';
import { nyDate } from '../lib/time.js';

const BASE = 'https://data.alpaca.markets';
const TF = { '1m': '1Min', '5m': '5Min', '15m': '15Min', '30m': '30Min', '1h': '1Hour', '1d': '1Day' };
export const SIP_LAG = 16 * 60_000;
export const has = (env) => !!(env.ALPACA_KEY && env.ALPACA_SECRET);
const headers = (env) => ({ 'APCA-API-KEY-ID': env.ALPACA_KEY, 'APCA-API-SECRET-KEY': env.ALPACA_SECRET, accept: 'application/json' });
/** Alpaca writes class shares with a dot (BRK.B); indexes (^VIX) it does not have. */
export const canQuote = (s) => /^[A-Z][A-Z0-9.]{0,9}$/.test(s);

export async function quotes(L, env, syms, now) {
  const list = syms.filter(canQuote);
  if (!list.length) return {};
  const j = await call(L, 'alpaca', `${BASE}/v2/stocks/snapshots?symbols=${encodeURIComponent(list.join(','))}&feed=iex`, { headers: headers(env) });
  const out = {};
  for (const s of list) {
    const x = j && j[s], tr = x && x.latestTrade, q = x && x.latestQuote;
    if (!tr || !(tr.p > 0)) continue;
    out[s] = { symbol: s, price: tr.p, t: Date.parse(tr.t), heard: now, provider: 'alpaca', realtime: true, delayMs: 0,
      ...(q && q.bp > 0 ? { bid: q.bp } : {}), ...(q && q.ap > 0 ? { ask: q.ap } : {}), ...(tr.s > 0 ? { size: tr.s } : {}) };
  }
  return out;
}

/** Alpaca hands back about two weeks a page whatever the limit (Tony 2026-12-04, TSLA 4H ending on June 5: ten pages
 *  were ~155 days, and the rest was dropped as if complete). A stretch still holding a token after MAX_PAGES is marked
 *  `clipped`, so the answer says complete: false and the page asks for it in smaller pieces. */
export const MAX_PAGES = 24;
async function page(L, env, sym, tf, from, to, adj, feed) {
  const out = [];
  const provider = feed === 'boats' ? 'alpaca-boats' : 'alpaca';
  let token = '';
  for (let i = 0; i < MAX_PAGES; i++) {
    const u = `${BASE}/v2/stocks/${encodeURIComponent(sym)}/bars?timeframe=${TF[tf]}&start=${new Date(from).toISOString()}&end=${new Date(to).toISOString()}`
      + `&limit=10000&adjustment=${adj ? 'split' : 'raw'}&feed=${feed}&sort=asc${token ? '&page_token=' + encodeURIComponent(token) : ''}`;
    const j = await call(L, provider, u, { headers: headers(env), timeout: BARS_TIMEOUT });
    if (!j || (j.bars !== null && !Array.isArray(j.bars))) throw noteBad(L, provider, 'bars in an unknown shape');
    for (const b of j.bars || []) {
      const t = Date.parse(b.t);
      const x = bar(tf === '1d' ? dailyStamp(t) : t, b.o, b.h, b.l, b.c, b.v);
      if (x) out.push(x);
    }
    token = j.next_page_token;
    if (!token) break;
  }
  if (token) out.clipped = true;
  return out;
}

/** Overnight prices (the 23-hour market, 2026-12-07): IEX, the free live feed, has no overnight session, but free SIP
 *  carries the exchanges' overnight minute bars 15 minutes late (probed 2026-12-06). One multi-symbol call reads the
 *  last hour up to the free plan's edge; each symbol's newest bar's close is its price, stamped at that bar's end and
 *  marked delayed (realtime false, delayMs SIP_LAG), so the page labels it DELAYED, never LIVE. Symbols with no
 *  overnight print in that hour are left out (their last price stands). */
export const NIGHT_LOOKBACK_MS = 60 * 60_000;
export async function nightQuotes(L, env, syms, now) {
  const list = syms.filter(canQuote), out = {};
  if (!list.length || !has(env)) return out;
  const end = now - SIP_LAG, start = end - NIGHT_LOOKBACK_MS;
  let token = '';
  for (let i = 0; i < 3; i++) {
    const u = `${BASE}/v2/stocks/bars?symbols=${encodeURIComponent(list.join(','))}&timeframe=1Min&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`
      + `&limit=10000&adjustment=raw&feed=sip&sort=asc${token ? '&page_token=' + encodeURIComponent(token) : ''}`;
    const j = await call(L, 'alpaca', u, { headers: headers(env), timeout: BARS_TIMEOUT });
    if (!j || (j.bars != null && typeof j.bars !== 'object')) throw noteBad(L, 'alpaca', 'overnight bars in an unknown shape');
    for (const [s, arr] of Object.entries(j.bars || {})) {
      const b = Array.isArray(arr) ? arr[arr.length - 1] : null, t = b ? Date.parse(b.t) + 60_000 : NaN;
      if (!b || !(b.c > 0) || !Number.isFinite(t) || (out[s] && out[s].t >= t)) continue;
      out[s] = { symbol: s, price: b.c, t, heard: now, provider: 'alpaca-sip', realtime: false, delayMs: SIP_LAG, session: 'overnight' };
    }
    token = j.next_page_token;
    if (!token) break;
  }
  return out;
}

/** Delayed Blue Ocean overnight bars. This feed has its own health and budget. */
export function overnightBars(L, env, sym, tf, from, to, adj, now) {
  if (!has(env) || !TF[tf] || tf === '1d' || !canQuote(sym)) return null;
  const end = Math.min(to, now - SIP_LAG);
  return from < end ? page(L, env, sym, tf, from, end, adj, 'boats') : [];
}

/** Batch 11 E2: one multi-symbol stretch of one feed → { SYM: bars } (+ clipped symbols). Alpaca's /v2/stocks/bars takes
 *  many symbols a call and pages across them, so a top-up of 40 stocks is a page or two, not 40 calls. */
export const MANY_PAGES = 8;
async function pageMany(L, env, syms, tf, from, to, adj, feed) {
  const out = Object.fromEntries(syms.map((s) => [s, []]));
  let token = '';
  for (let i = 0; i < MANY_PAGES; i++) {
    const u = `${BASE}/v2/stocks/bars?symbols=${encodeURIComponent(syms.join(','))}&timeframe=${TF[tf]}&start=${new Date(from).toISOString()}&end=${new Date(to).toISOString()}`
      + `&limit=10000&adjustment=${adj ? 'split' : 'raw'}&feed=${feed}&sort=asc${token ? '&page_token=' + encodeURIComponent(token) : ''}`;
    const j = await call(L, 'alpaca', u, { headers: headers(env), timeout: BARS_TIMEOUT });
    if (!j || (j.bars != null && typeof j.bars !== 'object')) throw noteBad(L, 'alpaca', 'bars in an unknown shape');
    for (const [s, arr] of Object.entries(j.bars || {})) {
      if (!out[s] || !Array.isArray(arr)) continue;
      for (const b of arr) { const x = bar(Date.parse(b.t), b.o, b.h, b.l, b.c, b.v); if (x) out[s].push(x); }
    }
    token = j.next_page_token;
    if (!token) break;
  }
  return { bars: out, clipped: !!token };
}
/** Batch 11 E2: intraday bars of many stocks at once, the same way bars() reads one: SIP up to the free edge, IEX after
 *  it (marked vx 'iex', and a SIP bar running past the edge too). → { bars: { SYM: [...] }, clipped } */
export async function barsMany(L, env, syms, tf, from, to, adj, now) {
  const list = syms.filter(canQuote);
  if (!TF[tf] || tf === '1d' || !list.length) return { bars: {}, clipped: false };
  const edge = now - SIP_LAG;
  const sip = from < edge ? await pageMany(L, env, list, tf, from, Math.min(to, edge), adj, 'sip') : { bars: {}, clipped: false };
  const iex = to > edge ? await pageMany(L, env, list, tf, Math.max(from, edge), to, adj, 'iex') : { bars: {}, clipped: false };
  const len = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000 }[tf], out = {};
  for (const s of list) {
    const a = sip.bars[s] || [], b = iex.bars[s] || [];
    for (const x of b) x.vx = 'iex';
    for (const x of a) if (x.t + len > edge) x.vx = 'iex';
    out[s] = mergeBars(a, b);
  }
  return { bars: out, clipped: sip.clipped || iex.clipped };
}

/** The daily bars of many stocks at once, split-adjusted, stamped as bars() stamps one's → { SYM: [...] }. */
export async function dailyMany(L, env, syms, from, now) {
  const list = syms.filter(canQuote);
  if (!list.length || !has(env)) return {};
  const { bars: got } = await pageMany(L, env, list, '1d', from, now - SIP_LAG, true, 'sip');
  for (const s of Object.keys(got)) for (const b of got[s]) b.t = dailyStamp(b.t);
  return got;
}

/** Bars of a base timeframe (TF above) between `from` and `to` (ms). History
 *  comes from SIP; the newest 16 minutes, for intraday, from IEX. */
export async function bars(L, env, sym, tf, from, to, adj, now) {
  if (!TF[tf] || !canQuote(sym)) return null;
  const edge = now - SIP_LAG;
  const sip = from < edge ? await page(L, env, sym, tf, from, Math.min(to, edge), adj, 'sip') : [];
  const iex = tf !== '1d' && to > edge ? await page(L, env, sym, tf, Math.max(from, edge), to, adj, 'iex') : [];
  // BV: the newest 16 minutes are one exchange's volume (IEX), a few percent of the market's: marked, so the
  // page draws them as partial and re-reads them once SIP has them.
  for (const b of iex) b.vx = 'iex';
  // ...and a SIP bar that runs past the edge (15m, 30m, 1h): its volume stops at the edge, so partial too.
  const len = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000 }[tf];
  if (len) for (const b of sip) if (b.t + len > edge) b.vx = 'iex';
  return Object.assign(mergeBars(sip, iex), { clipped: !!(sip.clipped || iex.clipped) });
}

/** Today's price and the previous session's close for many stocks (the heat map, B1): SNAP_CHUNK a call.
 *  → { SYM: { price, t, prev } }: `prev` is the close before the latest trade's session (the daily bar's
 *  own close when the latest trade came after it, e.g. before the open or at a weekend). */
export const SNAP_CHUNK = 200;
export async function snapshots(L, env, syms) {
  const list = syms.filter(canQuote), out = {};
  for (let i = 0; i < list.length; i += SNAP_CHUNK) {
    const chunk = list.slice(i, i + SNAP_CHUNK);
    const j = await call(L, 'alpaca', `${BASE}/v2/stocks/snapshots?symbols=${encodeURIComponent(chunk.join(','))}&feed=iex`, { headers: headers(env) });
    for (const s of chunk) {
      const x = j && j[s], tr = x && x.latestTrade, d = x && x.dailyBar, pd = x && x.prevDailyBar;
      const price = tr && tr.p > 0 ? tr.p : d && d.c > 0 ? d.c : null;
      if (!price) continue;
      const t = tr ? Date.parse(tr.t) : d ? Date.parse(d.t) : null;
      // The latest trade inside the daily bar's session: compare with the session before; else with that bar.
      const sameDay = d && t != null && nyDate(t) === nyDate(Date.parse(d.t));   // New York dates: an after-hours trade is past midnight UTC
      const prev = sameDay ? (pd && pd.c > 0 ? pd.c : null) : (d && d.c > 0 ? d.c : null);
      out[s] = { price, t, prev };
    }
  }
  return out;
}
