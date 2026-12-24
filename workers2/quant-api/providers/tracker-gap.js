// Today's intraday bars for the futures, the dollar and the VIX while Yahoo has none (Tony 2026-12-24: "TradeHub
// sometimes says no bars in range for some charts"). Until the New York open Yahoo answers these symbols' intraday
// requests with bars that stop at midnight New York, so a 1D chart (from 4 AM) came back empty every morning. CNBC's
// chart feed (no key, the yields' source too) has the same instruments' minutes, live: its bars carry on from Yahoo's
// last one. Two days of 1-minute bars a call, kept GAP_S in the edge cache for every device together.
import { call, ProviderError, BARS_TIMEOUT } from '../lib/net.js';
import { bar, aggregate } from '../lib/bars.js';
import { nyClock } from '../lib/time.js';
import { YAHOO_TRACKERS, yahooDelay } from './trackers.js';

export const GAP_S = 60, GAP_MS = 20 * 60_000;
/** The furthest apart CNBC and Yahoo may be at the same minute and still be the same contract. */
export const SAME = 0.003;
const LEN = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000 };
// The front contract, then the next: the two feeds roll on different days (Yahoo's Brent was CNBC's second month).
export const CNBC_CHART = Object.freeze({ VIX: ['.VIX'], DXY: ['.DXY'], CLMAIN: ['@CL.1', '@CL.2'], BZMAIN: ['@BZ.1', '@BZ.2'], NQMAIN: ['@ND.1', '@ND.2'], HGMAIN: ['@HG.1', '@HG.2'] });

/** Futures and the dollar stop from Friday 5 PM to Sunday 6 PM New York: nothing is missing then. */
export function weekendShut(now) {
  const c = nyClock(now);
  return c.dow === 6 || (c.dow === 5 && c.minutes >= 17 * 60) || (c.dow === 0 && c.minutes < 18 * 60);
}
/** CNBC's chart answer → minute bars, oldest first. */
export function readCnbcChart(j) {
  const list = (j && j.barData && j.barData.priceBars) || [], out = [];
  for (const x of list) {
    const b = bar(Number(x.tradeTimeinMills), Number(x.open), Number(x.high), Number(x.low), Number(x.close), Number(x.volume) || 0);
    if (!b || !(b.c > 0) || !(b.t > 0)) continue;
    if (!(b.v > 0)) b.vx = 'none';
    out.push(b);
  }
  return out.sort((a, b) => a.t - b.t);
}
/** How far `minutes` are from Yahoo's price `ref` ({ price, t }) at that same minute, as a fraction (Infinity: cannot say). */
export function apart(minutes, ref) {
  let at = null;
  for (const b of minutes) { if (b.t > ref.t) break; at = b; }
  return at && ref.t - at.t < 30 * 60_000 ? Math.abs(at.c / ref.price - 1) : Infinity;
}
async function minutesOf(L, sym) {
  const c = (typeof caches !== 'undefined' && caches.default) || null, key = 'https://quant-api.cache/cnbc-chart/' + encodeURIComponent(sym);
  const hit = c && await c.match(key).catch(() => null);
  if (hit) return hit.json();
  const list = readCnbcChart(await call(L, 'cnbc-chart', 'https://ts-api.cnbc.com/harmony/app/charts/1D.json?symbol=' + encodeURIComponent(sym),
    { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' }, timeout: BARS_TIMEOUT }));
  if (c) await c.put(key, new Response(JSON.stringify(list), { headers: { 'cache-control': 'public, max-age=' + GAP_S } })).catch(() => {});
  return list;
}

/** The bars after Yahoo's last one, or [] when none are missing, the market is shut, or no contract matches Yahoo's price.
 *  `ref` = Yahoo's own latest price of the symbol: what says which CNBC contract is the same one. */
export async function gapBars(L, sym, tf, bars, ref, from, to, now) {
  const len = LEN[tf], names = Object.hasOwn(YAHOO_TRACKERS, sym) ? CNBC_CHART[sym] : null, last = bars.at(-1);
  if (!len || !names || weekendShut(now) || to < now - GAP_MS || !ref || !(ref.price > 0) || !(ref.t > 0)) return [];
  const start = Math.max(from, last ? last.t + len : 0);
  if (now - start < yahooDelay(sym) + GAP_MS) return [];
  let failed = null;
  for (const name of names) {
    let minutes;
    try { minutes = await minutesOf(L, name); } catch (e) { if (!(e instanceof ProviderError)) throw e; failed = e; continue; }
    if (apart(minutes, ref) > SAME) continue;
    return aggregate(minutes, (t) => Math.floor(t / len) * len).filter((b) => b.t >= start && b.t <= to);
  }
  if (failed) throw failed;
  return [];
}
