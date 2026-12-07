// One shard of the trading tick (a named Worker entrypoint, at most ten symbols, no broker writes): which strategies are
// due on this minute's bars, their entry candidates and the exits of held positions. lib/paper-tick.js fans out to it.
// (Was lib/shadow.js; the shadow tick it also held was retired 2026-12-03.)
import { liveStrategies } from './lifecycle.js';
import { paperBroker } from './alpaca.js';
import { candidate, exitReason, trailFor, usesDaySetup, htfOf } from './evaluate.js';
import { timeframesOf } from '../core/strategy.js';
import { leaderOf } from '../core/leader.js';
import { loadBars, loadVolume, objects, BAR_MINUTES } from './market.js';
import { addDays, isTradingDay } from '../core/holidays.js';
import { nyMidnight } from '../core/clock.js';
import { mondayOf } from '../core/weekly.js';

/** What the bot evaluates: the newest paper or active version of each strategy (lib/lifecycle.js). */
export const stagedStrategies = (db) => liveStrategies(db);

/** Is a strategy on `tf` due this minute: the minute after one of its bars closes (D6: every timeframe). 1h stays on the
 *  clock hour (Alpaca's hourly bars); the built ones (2m, 30m, 2h, 4h) are anchored at the open; 1w runs on the first
 *  trading day of the week. */
export const due = (session, tf) => {
  if (tf === '1d') return session.minutes === session.openMin + 1;
  if (tf === '1w') return session.minutes === session.openMin + 1 && firstDayOfWeek(session.date);
  if (tf === '1h') return session.minutes % 60 === 1;
  const width = BAR_MINUTES[tf] || 5, k = session.minutes - session.openMin;
  return k > width && (width === 1 || k % width === 1);
};
function firstDayOfWeek(date) {
  for (let d = addDays(date, -1); mondayOf(nyMidnight(d)) === mondayOf(nyMidnight(date)); d = addDays(d, -1)) if (isTradingDay(d)) return false;
  return true;
}

/** Called as a named Worker entrypoint, with at most ten symbols and no broker writes. */
export async function inspectShard(env, symbols, rows, now, session, { cache = globalThis.caches?.default, broker = paperBroker(env), volumeOf, managed = [] } = {}) {
  if (!symbols.length || symbols.length > 10) throw new Error('A shard needs one to ten symbols');
  const work = rows.filter(({ spec }) => due(session, spec.timeframe) && spec.universe.symbols.some((s) => symbols.includes(s)));
  const exits = managed.filter((row) => symbols.includes(row.sym) && due(session, row.spec.timeframe));
  const all = [...work, ...exits];
  if (!all.length) return [];
  const tf = new Set(all.map(({ spec }) => spec.timeframe));
  if (all.some(({ spec }) => usesDaySetup(spec) || spec.timeframe === '1w')) tf.add('1d');   // a weekly strategy's liquidity reads daily bars
  for (const { spec } of all) for (const x of timeframesOf(spec)) tf.add(x);   // D6: the higher timeframes the rules read
  // D6: a strategy's leader is read on its own timeframe, so its bars join that timeframe's group (one read per tick).
  const leaders = (frame) => all.filter(({ spec }) => spec.timeframe === frame && leaderOf(spec)).map(({ spec }) => leaderOf(spec));
  const groups = await Promise.all([...tf].map(async (frame) => {
    const bars = await loadBars(broker, [...symbols, 'SPY', ...leaders(frame)], frame, now, session, cache);
    return [frame, Object.fromEntries(Object.entries(bars).map(([symbol, values]) => [symbol, objects(values)]))];
  }));
  const volumeSymbols = symbols.filter((symbol) => all.some(({ spec }) => spec.universe.symbols.includes(symbol) && usesDaySetup(spec)));
  const volume = volumeOf ? Object.assign({}, ...(await Promise.all(volumeSymbols.map((symbol) => volumeOf(symbol, session.date))))) : await loadVolume(broker, volumeSymbols, session.date, cache);
  const data = { bars: Object.fromEntries(groups), volume };
  const outcomes = [];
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
      now, session, daily: data.bars['1d']?.[symbol], bench: data.bars[frame]?.SPY, volume: volume[symbol], htf: htfOf(row.spec, symbol, data), lead: leaderOf(row.spec) ? data.bars[frame]?.[leaderOf(row.spec)] || [] : null,
    });
    if (why) outcomes.push({ exit: true, id: row.id, why });
    else {
      // D5: the trailing stop, once a bar (this shard runs once per bar of the strategy's timeframe).
      const t = trailFor(row, row.spec, data.bars[frame]?.[symbol], { now, session });
      if (t) outcomes.push({ trail: true, id: row.id, stop: t.stop, why: t.why });
    }
  }
  return outcomes;
}
