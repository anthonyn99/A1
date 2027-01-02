// GET /widget/rows?symbols=XOM,CVX (at most WIDGET_MAX), no key: the phone widget's Watchlist rows (Tony 2026-12-24: "the
// same detailed lines as the Watchlist in TradeHub"). The widget cannot hold a key, so this one route is open; it gives
// only prices, never anything of Tony's, answers from the edge cache for WIDGET_TTL seconds and builds at most the
// ledger's `widget-rows` cap a day. newshub's /watchlist/rows passes it on (the widget may only call that host).
//   → { ok, asOf, rows: [{ s, c, ref, dp, up, y, yield?, coin?, halt? }] }   halt = why it is halted now (Batch 31)
// c = the live price (pre-market, after hours and overnight too), ref = the close its change is measured from, dp the
// change in percent, up = the line's own direction (its color), y = the line itself, one character a point: its height
// from 0 (lowest) to LEVELS - 1 (highest), written by packLine. The points are TradeHub's own (lib/day-line.js).
import * as alpaca from '../providers/alpaca.js';
import { getBars, getQuotes, parseSymbols } from './data.js';
import { dailyRow, sparkLine, tradeDate } from './day-line.js';
import { addDays, isTradingDay } from './holidays.js';
import { isCrypto } from './crypto.js';
import { isTracker, isYield } from '../providers/trackers.js';
import { ProviderError } from './net.js';
import { nyClock, nyMidnight } from './time.js';
import { currentHalts } from './halts.js';

export const WIDGET_MAX = 40, WIDGET_TTL = 60, LEVELS = 91, DAILY_MS = 50 * 86_400_000;
const CHARS = Array.from({ length: 92 }, (_, i) => String.fromCharCode(35 + i)).filter((c) => c !== '\\').join('');   // '#' to '~', no backslash
/** A line's points → one character each (its shape is all the widget draws). */
export function packLine(v) {
  if (!v || v.length < 2) return '';
  const lo = Math.min(...v), span = Math.max(...v) - lo;
  return v.map((x) => CHARS[span > 0 ? Math.round((x - lo) / span * (LEVELS - 1)) : 0]).join('');
}
/** Where the 15-minute bars start: 4 AM of the last trading day whose first 45 minutes are over, so the latest session is
 *  there for a stock that has not traded yet today. */
export function barsFrom(now) {
  const c = nyClock(now);
  let d = c.minutes >= 615 ? c.date : addDays(c.date, -1);
  for (let i = 0; i < 10 && !isTradingDay(d); i++) d = addDays(d, -1);
  return nyMidnight(d) + 4 * 3_600_000;
}
const quiet = async (p) => { try { return await p; } catch (e) { if (e instanceof ProviderError) return null; throw e; } };
const sixDigits = (x) => Number(x.toPrecision(7));

export async function widgetRows(L, env, symbols, now) {
  const syms = parseSymbols(symbols).slice(0, WIDGET_MAX);
  const stocks = syms.filter((s) => !isCrypto(s) && !isTracker(s) && alpaca.canQuote(s)), others = syms.filter((s) => isCrypto(s) || isTracker(s));
  const got = {};
  const [halted, q, daily, intra] = await Promise.all([
    currentHalts(env, now),
    getQuotes(L, env, [...stocks, ...others], now),
    stocks.length ? quiet(alpaca.dailyMany(L, env, stocks, now - DAILY_MS, now)) : null,
    stocks.length ? quiet(alpaca.barsMany(L, env, stocks, '15m', barsFrom(now), now, true, now)) : null,
    ...others.map(async (s) => { got[s] = await quiet(isCrypto(s) ? getBars(L, env, s, '15m', now - 86_400_000, now, true, now) : getBars(L, env, s, '1d', now - DAILY_MS, now, true, now)); }),
  ]);
  const today = tradeDate(now), rows = [];
  for (const s of syms) {
    const quote = q.quotes[s], own = (got[s] && got[s].bars) || [], coin = isCrypto(s);
    const r = { sym: s, ...dailyRow(coin ? [] : isTracker(s) ? own : (daily && daily[s]) || [], today), intraday: coin ? own : isTracker(s) ? null : (intra && intra.bars[s]) || null };
    const c = quote ? quote.price : r.closes.length ? r.closes[r.closes.length - 1] : null;
    if (!(c > 0)) continue;
    const ref = (quote && (quote.open24 || quote.prevClose)) || r.prevClose, line = sparkLine(r, c, ref, now);
    rows.push({ s, c: sixDigits(c), ref: ref > 0 ? sixDigits(ref) : null, dp: ref > 0 ? Number(((c / ref - 1) * 100).toFixed(3)) : null,
      up: line.length > 1 ? line[line.length - 1] >= line[0] : true, y: packLine(line), ...(isYield(s) ? { yield: true } : {}), ...(coin ? { coin: true } : {}), ...(halted[s] ? { halt: halted[s].why } : {}) });
  }
  return { ok: true, asOf: now, rows };
}
