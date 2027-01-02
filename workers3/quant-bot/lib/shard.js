// One shard of the trading tick (a named Worker entrypoint, at most ten symbols, no broker writes): which strategies are
// due on this minute's bars, their entry candidates and the exits of held positions. lib/paper-tick.js fans out to it.
// (Was lib/shadow.js; the shadow tick it also held was retired 2026-12-03.)
import { liveStrategies } from './lifecycle.js';
import { paperBroker } from './alpaca.js';
import { candidate, exitReason, trailFor, scaleFor, usesDaySetup, htfOf } from './evaluate.js';
import { timeframesOf } from '../core/strategy.js';
import { leaderOf } from '../core/leader.js';
import { loadBars, loadLongWeeks, loadVolume, objects, KEEP } from './market.js';
import { longestDays } from '../core/timeframes.js';
import { usesForecast } from '../core/market-forecast.js';
import { leanNow } from './forecasts.js';
import { usesEarnings } from '../core/earnings-facts.js';
import { readMarketContext, reportsFrom } from './context.js';

// `due` (is a strategy's bar just closed) lives in core/live-signal.js (Batch 7 F8), shared with the Live Desk.
export { due } from '../core/live-signal.js';
import { due, exitDue } from '../core/live-signal.js';
import { holdOver, holdWhy } from '../core/hold-clock.js';

/** What the bot evaluates: the newest paper or active version of each strategy (lib/lifecycle.js). */
export const stagedStrategies = (db) => liveStrategies(db);

/** Called as a named Worker entrypoint, with at most ten symbols and no broker writes. `session.daily` (2027-01-02): this
 *  morning's 9:31 look at the daily and weekly strategies did not finish, so it is taken now (lib/paper-tick.js). */
export const entryDue = (session, tf) => due(session, tf) || (!!session.daily && (tf === '1d' || tf === '1w') && exitDue(session, tf));
export async function inspectShard(env, symbols, rows, now, session, { cache = globalThis.caches?.default, broker = paperBroker(env), volumeOf, managed = [] } = {}) {
  if (!symbols.length || symbols.length > 10) throw new Error('A shard needs one to ten symbols');
  const work = rows.filter(({ spec }) => entryDue(session, spec.timeframe) && spec.universe.symbols.some((s) => symbols.includes(s)));
  const exits = managed.filter((row) => symbols.includes(row.sym) && exitDue(session, row.spec.timeframe));
  // 2027-01-02: an intraday time limit is kept by the clock (core/hold-clock.js), so a position whose limit is up is sold the
  // next minute, not at its timeframe's next bar, and without reading a bar (a quiet or halted stock has none).
  const timedOut = session.open === false ? [] : managed.filter((row) => symbols.includes(row.sym) && !exits.includes(row) && holdOver(row, row.spec, now))
    .map((row) => ({ exit: true, id: row.id, book: row.book, why: holdWhy(row.spec) }));
  const all = [...work, ...exits];
  if (!all.length) return timedOut;
  const tf = new Set(all.map(({ spec }) => spec.timeframe));
  const er = all.some(({ spec }) => usesEarnings(spec));   // Batch 22 HE3: the reports, and the daily bars that show the gap
  if (all.some(({ spec }) => usesDaySetup(spec) || spec.timeframe === '1w') || er) tf.add('1d');   // a weekly strategy's liquidity reads daily bars
  for (const { spec } of all) for (const x of timeframesOf(spec)) tf.add(x);   // D6: the higher timeframes the rules read
  // D6: a strategy's leader is read on its own timeframe, so its bars join that timeframe's group (one read per tick).
  const leaders = (frame) => all.filter(({ spec }) => spec.timeframe === frame && leaderOf(spec)).map(({ spec }) => leaderOf(spec));
  const groups = await Promise.all([...tf].map(async (frame) => {
    const group = [...symbols, 'SPY', ...leaders(frame)], long = frame === '1w' && all.some(({ spec }) => longestDays(spec) > 5 * (KEEP['1w'] - 5));
    const bars = long ? await loadLongWeeks(broker, group, now, session, cache) : await loadBars(broker, group, frame, now, session, cache);
    return [frame, Object.fromEntries(Object.entries(bars).map(([symbol, values]) => [symbol, objects(values)]))];
  }));
  const volumeSymbols = symbols.filter((symbol) => all.some(({ spec }) => spec.universe.symbols.includes(symbol) && usesDaySetup(spec)));
  const volume = volumeOf ? Object.assign({}, ...(await Promise.all(volumeSymbols.map((symbol) => volumeOf(symbol, session.date))))) : await loadVolume(broker, volumeSymbols, session.date, cache);
  // HR5: SPY's forecast lean, only when a rule here reads it (`forecast.market`).
  const data = { bars: Object.fromEntries(groups), volume, lean: all.some(({ spec }) => usesForecast(spec)) ? await leanNow(env.DB, now) : null,
    earnings: er ? reportsFrom(await readMarketContext(env.CONTEXT_DB || env.DB).catch(() => ({})), symbols, now) : null };
  const outcomes = timedOut;
  for (const row of work) {
    for (const symbol of symbols) {
      if (!row.spec.universe.symbols.includes(symbol)) continue;
      const signal = candidate(row, symbol, data, { now, session });
      if (signal) outcomes.push({ symbol, strategy: row.id, version: row.version, ...signal });
    }
  }
  for (const row of exits) {
    const symbol = row.sym, frame = row.spec.timeframe;
    const why = exitReason(row, row.spec, data.bars[frame]?.[symbol], {
      now, session, daily: data.bars['1d']?.[symbol], bench: data.bars[frame]?.SPY, volume: volume[symbol], htf: htfOf(row.spec, symbol, data), lead: leaderOf(row.spec) ? data.bars[frame]?.[leaderOf(row.spec)] || [] : null, lean: data.lean, earnings: data.earnings?.[symbol] || null,
    });
    if (why) outcomes.push({ exit: true, id: row.id, book: row.book, why });
    else {
      // D5: the trailing stop, once a bar (this shard runs once per bar of the strategy's timeframe).
      const t = trailFor(row, row.spec, data.bars[frame]?.[symbol], { now, session });
      if (t) outcomes.push({ trail: true, id: row.id, book: row.book, stop: t.stop, why: t.why });
      // AQ7: a partial exit due (exit.scaleOut), once a bar, like the trail.
      const s = scaleFor(row, row.spec, data.bars[frame]?.[symbol], { now, session });
      if (s) outcomes.push({ scale: true, id: row.id, book: row.book, ...s });
    }
  }
  return outcomes;
}
