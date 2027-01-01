import { nyClock, nyMidnight } from '../core/clock.js';
import { isTradingDay, nyseHalfDays } from '../core/holidays.js';
import { BASE_OF, aggregate } from '../core/timeframes.js';
import { mondayOf } from '../core/weekly.js';

const MIN = 60000, DAY = 1440 * MIN;
// Batch 5 D6: every timeframe. 1m, 5m, 15m, 30m, 1h and 1d come from Alpaca; 2m is BUILT from 1m, 2h and 4h from 30m
// (95 days of 30m bars is one page; of 5m it would be six and blow the 10 ms CPU), 1w from the daily ones, all with
// core/timeframes.js aggregate (anchored at 09:30), as the backtest builds them.
export const KEEP = { '1m': 120, '2m': 120, '5m': 120, '15m': 120, '30m': 120, '1h': 120, '2h': 120, '4h': 120, '1d': 300, '1w': 60 };
// BAR_MINUTES, isFresh, minuteVolume and withVolume live in core/live-signal.js (Batch 7 F8), shared with the Live Desk.
import { BAR_MINUTES, minuteVolume } from '../core/live-signal.js';
export { BAR_MINUTES, isFresh, minuteVolume, withVolume } from '../core/live-signal.js';
const START = 9 * 60 + 30;
const CLOSE = 16 * 60, HALF = 13 * 60;
const halfByYear = new Map(), tradingDays = new Map();
function tradingOn(date) {
  if (!tradingDays.has(date)) {
    if (tradingDays.size >= 2048) tradingDays.clear();
    tradingDays.set(date, isTradingDay(date));
  }
  return tradingDays.get(date);
}

function closeOn(date) {
  const year = Number(date.slice(0, 4));
  if (!halfByYear.has(year)) halfByYear.set(year, nyseHalfDays(year));
  return halfByYear.get(year).has(date) ? HALF : CLOSE;
}

function cacheKey(path) {
  return new Request('https://quant-bot.anthony-account-3.workers.dev/.bot-cache/v1/' + path);
}

async function read(cache, key) {
  if (!cache) return null;
  try { return await (await cache.match(key))?.json() ?? null; } catch { return null; }
}

async function put(cache, key, value, seconds) {
  if (!cache) return;
  await cache.put(key, new Response(JSON.stringify(value), { headers: { 'Cache-Control': 'public, max-age=' + seconds } })).catch(() => {});
}

const mins = (time) => {
  const [hours, minutes] = String(time || '').split(':').map(Number);
  return hours * 60 + minutes;
};

export async function marketClock(broker, now, cache) {
  const date = nyClock(now).date;
  if (!tradingOn(date)) return { date, open: false, closedForDay: true };
  const key = cacheKey('calendar/' + date);
  const [clock, saved] = await Promise.all([broker.clock(), read(cache, key)]);
  const session = saved || (await broker.calendar(date)).find((row) => row.date === date);
  if (!session) return { date, open: false, closedForDay: true };
  if (!saved) await put(cache, key, session, 24 * 3600);
  const openMin = mins(session.open), closeMin = mins(session.close);
  const check = Date.parse(clock.timestamp);
  if (!(closeMin > openMin) || !Number.isFinite(check) || Math.abs(check - now) > 2 * MIN) throw new Error('Broker clock or calendar is stale');
  const minutes = nyClock(check).minutes;
  return { date, minutes, open: clock.is_open === true && minutes >= openMin && minutes < closeMin,
    closedForDay: minutes >= closeMin, openMin, closeMin, half: closeMin < CLOSE };
}

function validBar(t, tf, now, session) {
  const c = nyClock(t);
  if (tf === '1d') return c.date < session.date && tradingOn(c.date);
  const close = c.date === session.date ? session.closeMin : closeOn(c.date);
  const duration = Math.min(BAR_MINUTES[tf], close - c.minutes);
  return tradingOn(c.date) && c.minutes >= START && duration > 0 && t + duration * MIN <= now - 10_000;
}

const firstAt = {
  '5m': 8 * DAY, '15m': 12 * DAY, '30m': 20 * DAY, '1h': 40 * DAY, '2h': 50 * DAY, '4h': 95 * DAY, '1d': 600 * DAY,
};
/** The first bar to fetch with no cache: 1m, 2m and 5m start at the open two sessions back; the rest a fixed span. */
function initialOf(tf, now, session) {
  if (!['1m', '2m', '5m'].includes(tf)) return now - firstAt[tf];
  let morning = nyMidnight(session.date);
  for (let count = 0; count < 2;) {
    morning = nyMidnight(nyClock(morning - MIN).date);
    if (tradingOn(nyClock(morning).date)) count++;
  }
  return morning + START * MIN;
}

/** Did a split go by since these bars were kept? A bar read again comes back at another price, or the next one opens a third
 *  away: the kept bars may be in the old shares, so everything is read once more, split-adjusted by Alpaca (2026-12-28). */
function restated(kept, fresh) {
  if (!kept?.length || !fresh?.length) return false;
  const was = new Map(kept.map((b) => [b[0], b[4]])), far = (a, b, by) => a > 0 && b > 0 && Math.abs(Math.log(a / b)) > by;
  if (fresh.some((b) => was.has(b[0]) && far(was.get(b[0]), b[4], 0.04))) return true;
  const last = kept[kept.length - 1], next = fresh.find((b) => b[0] > last[0]);
  return !!next && far(last[4], next[1], 0.33);
}
/** A cache entry is a compact range for one fixed symbol group and timeframe. `seam`: the day such a jump was read again and
 *  was still there (a real crash, or Alpaca's history not adjusted yet): it is read whole once more the next day. */
export async function loadBars(broker, symbols, tf, now, session, cache) {
  const group = [...new Set(symbols)].sort();
  if (!group.length) return {};
  if (tf === '1w') return weekly(await loadBars(broker, group, '1d', now, session, cache), session);
  if (BASE_OF[tf] !== tf) return loadBuilt(broker, group, tf, now, session, cache);
  // Daily bars moved from IEX to SIP on 3 Dec 2026; their own key keeps an IEX history from mixing in.
  const key = cacheKey('bars/' + (tf === '1d' ? '1d-sip' : tf) + '/' + encodeURIComponent(group.join(',')));
  const kept = await read(cache, key);
  let cached = kept?.seam && kept.seam !== session.date ? null : kept, seam = cached?.seam || null;
  // Read the newest completed bar once. The overlap includes a bar that arrived late.
  const interval = (BAR_MINUTES[tf] || 1440) * MIN;
  const end = Math.floor((now - 10000) / interval) * interval;
  if (cached?.end === end) return cached.bars;
  const start = cached ? cached.end - interval : initialOf(tf, now, session);
  let fresh = await broker.bars(group, tf, start, Math.max(start + 1, now));
  if (cached && !seam && group.some((symbol) => restated(cached.bars?.[symbol], fresh[symbol]))) {
    cached = null; seam = session.date;
    fresh = await broker.bars(group, tf, initialOf(tf, now, session), now);
  }
  const result = {};
  for (const symbol of group) {
    const byTime = new Map((cached?.bars?.[symbol] || []).map((b) => [b[0], b]));
    for (const bar of fresh[symbol] || []) if (validBar(bar[0], tf, now, session)) byTime.set(bar[0], bar);
    result[symbol] = [...byTime.values()].sort((a, b) => a[0] - b[0]).slice(-KEEP[tf]);
  }
  await put(cache, key, { end, bars: result, ...(seam ? { seam } : {}) }, 3 * 24 * 3600);
  return result;
}

/** Weekly bars for a rule that looks back further than KEEP['1w'] (a 200-week average): Alpaca's own weeks, LONG_WEEKS of them,
 *  read once a week. Until 2027-01-01 such a rule had 60 weeks here and could never have fired. */
export const LONG_WEEKS = 260;
export async function loadLongWeeks(broker, symbols, now, session, cache) {
  const group = [...new Set(symbols)].sort(), thisWeek = mondayOf(nyMidnight(session.date));
  const key = cacheKey('bars/1w-long/' + encodeURIComponent(group.join(','))), kept = await read(cache, key);
  if (kept?.week === thisWeek) return kept.bars;
  const rows = await broker.bars(group, '1w', nyMidnight(thisWeek) - (LONG_WEEKS + 2) * 7 * DAY, nyMidnight(thisWeek)), bars = {};   // mondayOf is a date
  for (const symbol of group) bars[symbol] = (rows[symbol] || []).filter((b) => mondayOf(b[0]) < thisWeek).slice(-LONG_WEEKS);
  if (Object.values(bars).some((b) => b.length)) await put(cache, key, { week: thisWeek, bars }, 8 * 24 * 3600);
  return bars;
}

/** Weekly bars from the cached daily ones: only weeks before this one (a week is complete once it is over). */
function weekly(daily, session) {
  const thisWeek = mondayOf(nyMidnight(session.date)), out = {};
  for (const [symbol, rows] of Object.entries(daily)) {
    const built = aggregate(objects(rows), '1w').filter((b) => mondayOf(b.t) < thisWeek);
    out[symbol] = built.slice(-KEEP['1w']).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]);
  }
  return out;
}

/** A built intraday timeframe (2m, 2h, 4h): its own cache holds CLOSED buckets only; each read fetches the base
 *  bars from the end of the newest closed bucket (the forming one is rebuilt whole), at most once per base bar. */
async function loadBuilt(broker, group, tf, now, session, cache) {
  const base = BASE_OF[tf], w = BAR_MINUTES[tf] * MIN, key = cacheKey('bars/' + tf + '/' + encodeURIComponent(group.join(',')));
  const kept = await read(cache, key);
  let cached = kept?.seam && kept.seam !== session.date ? null : kept, seam = cached?.seam || null;
  const interval = BAR_MINUTES[base] * MIN, end = Math.floor((now - 10000) / interval) * interval;
  if (cached?.end === end) return cached.bars;
  let start = cached?.next ?? initialOf(tf, now, session), fresh = await broker.bars(group, base, start, Math.max(start + 1, now));
  if (cached && !seam && group.some((symbol) => restated(cached.bars?.[symbol], fresh[symbol]))) {
    cached = null; seam = session.date; start = initialOf(tf, now, session);
    fresh = await broker.bars(group, base, start, now);
  }
  const result = {};
  let next = Infinity;
  for (const symbol of group) {
    const byTime = new Map((cached?.bars?.[symbol] || []).map((b) => [b[0], b]));
    const baseBars = (fresh[symbol] || []).filter((b) => nyClock(b[0]).minutes >= START);
    for (const b of aggregate(objects(baseBars), tf)) if (validBar(b.t, tf, now, session)) byTime.set(b.t, [b.t, b.o, b.h, b.l, b.c, b.v]);
    result[symbol] = [...byTime.values()].sort((a, b) => a[0] - b[0]).slice(-KEEP[tf]);
    const last = result[symbol][result[symbol].length - 1];
    if (last) next = Math.min(next, last[0] + w);
  }
  // A stale symbol never drags the window back more than five days.
  await put(cache, key, { end, next: Number.isFinite(next) ? Math.max(next, start, now - 5 * DAY) : start, bars: result, ...(seam ? { seam } : {}) }, 3 * 24 * 3600);
  return result;
}

export const objects = (bars) => (bars || []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));

export async function loadVolume(broker, symbols, date, cache) {
  const group = [...new Set(symbols)].sort();
  if (!group.length) return {};
  const key = cacheKey('volume/' + date + '/' + encodeURIComponent(group.join(',')));
  const stored = await read(cache, key);
  if (stored) return stored;
  const before = nyMidnight(date);
  let first = before;
  for (let days = 0; days < 25;) {
    first = nyMidnight(nyClock(first - MIN).date);
    if (tradingOn(nyClock(first).date)) days++;
  }
  const history = await broker.bars(group, '5m', first + START * MIN, before);
  const result = Object.fromEntries(group.map((symbol) => [symbol, minuteVolume(history[symbol] || [], date)]));
  await put(cache, key, result, 24 * 3600);
  return result;
}

