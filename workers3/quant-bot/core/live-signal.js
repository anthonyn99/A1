// COPY of A1-Priv TradeHub/core/live-signal.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The bot's live signal, pure (Batch 7 F8): which strategy is due on a bar, its entry candidate, a held position's exit
// and its trailing stop. Moved out of quant-bot lib/evaluate.js, lib/market.js and lib/shard.js so quant-bot's cron and
// the Live Desk on the Oracle VM (tools/strat/live-desk.mjs) run the SAME code on the same bars (synced to quant-bot by
// tools/sync-core.mjs). No I/O here: callers bring the bars.
import { nyClock, nyMidnight } from './clock.js';
import { isTradingDay, nyseHalfDays, addDays } from './holidays.js';
import { mondayOf } from './weekly.js';
import { RULE_DAY_SETUPS as DAY_SETUPS } from './detect-day.js';
import { evalLast, warmupOf, fitSpec, SHORT_FLOOR } from './live-eval.js';
import { entryPrices } from './pilot.js';
import { liquidityOf } from './costs.js';
import { flattenDue } from './risk-book.js';
import { isStop, isTarget, isTime, riskValueOf, ruleText, rulesOf, timeframesOf } from './strategy.js';
import { isIntraday } from './timeframes.js';
import { holdOver, holdWhy, clockHeld } from './hold-clock.js';
import { styleOf } from './scalp.js';
import { leaderOf } from './leader.js';
import { evalRule, series } from './strategy-rules.js';
import { atr } from './indicators.js';
import { replayTrail, extremes, minMove, scaleLevel, afterFill, firstAfterFill } from './trail.js';
import { liveTape, entryCheck } from './desk-tape.js';
import { chartTarget, chartTargetOn, wallSetOf, levelsOfDaily, chartTargetText, CT_YEAR } from './chart-target.js';

export const BAR_MINUTES = { '1m': 1, '2m': 2, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240 };

const MIN = 60000, DAY = 1440 * MIN;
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

/** Is `bar` the newest closed bar of `tf` the strategy may act on now (today, within its width + 3 minutes; daily = the last session; weekly = last week). */
export function isFresh(bar, tf, now, session) {
  if (!bar) return false;
  const date = nyClock(bar.t).date;
  if (tf === '1w') return mondayOf(bar.t) < mondayOf(nyMidnight(session.date)) && mondayOf(bar.t) >= mondayOf(nyMidnight(session.date) - 7 * DAY);
  if (tf === '1d') {
    let yesterday = nyMidnight(session.date) - MIN;
    while (!tradingOn(nyClock(yesterday).date)) yesterday -= DAY;
    return date === nyClock(yesterday).date;
  }
  return date === session.date && now - bar.t <= (BAR_MINUTES[tf] + 3) * MIN;
}

// Tony 2026-12-21: a new listing or a thin IEX name has fewer than 19 earlier sessions at some minute (ANT, LMND, ERO
// skipped "No same-minute volume baseline" on Dec 10). From MIN_VOLUME_SESSIONS on, the sum is scaled up to 19 sessions
// from the ones there are, so withVolume reads the same kind of ratio; with all 19 it is the exact sum, as before.
export const MIN_VOLUME_SESSIONS = 5;
/** Same-minute data for the nineteen previous closed bars that make a 20-session relative-volume ratio. */
export function minuteVolume(history, before) {
  const samples = new Map();
  for (const [t, , , , , volume] of history) {
    const { date, minutes } = nyClock(t);
    if (date >= before || !tradingOn(date) || minutes < START || minutes + 5 > closeOn(date)) continue;
    let values = samples.get(minutes);
    if (!values) samples.set(minutes, values = []);
    values.push(volume);
    if (values.length > 19) values.shift();
  }
  return Object.fromEntries([...samples].filter(([, values]) => values.length >= MIN_VOLUME_SESSIONS)
    .map(([minute, values]) => [minute, values.reduce((sum, value) => sum + value, 0) * (values.length === 19 ? 1 : 19 / values.length)]));
}

/** Today's bars with closedRvol: the bar's volume against the same minute of the 19 sessions before (minuteVolume). */
export function withVolume(bars, date, minuteSums) {
  return bars.map((bar) => {
    const t = nyClock(bar.t);
    if (t.date !== date) return bar;
    const past = minuteSums[t.minutes];
    return { ...bar, closedRvol: Number.isFinite(past) && past + bar.v > 0 ? bar.v * 20 / (past + bar.v) : null };
  });
}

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

/** 2027-01-02: a daily or weekly strategy looks at its bars once, at 9:31 ET. When Alpaca or the data failed in that one
 *  minute, an exit that was due then was dropped without a word. So a HELD position's daily check stays due for
 *  EXIT_LATE_MIN minutes: once its exit went, closeIntent sends no second one. */
export const EXIT_LATE_MIN = 10;
/** Is this held position's exit check due now? */
export const exitDue = (session, tf) => due(session, tf) ||
  ((tf === '1d' || tf === '1w') && session.minutes > session.openMin + 1 && session.minutes <= session.openMin + EXIT_LATE_MIN && (tf === '1d' || firstDayOfWeek(session.date)));

function firstDayOfWeek(date) {
  for (let d = addDays(date, -1); mondayOf(nyMidnight(d)) === mondayOf(nyMidnight(date)); d = addDays(d, -1)) if (isTradingDay(d)) return false;
  return true;
}

/** How far past the signal close a daily entry's limit may fill (1%: matches the backtest's next-open fill on most gaps). */
export const DAILY_BAND = 0.01;
const r2 = (value) => Math.round(value * 100) / 100;
const leaves = (block) => (block?.all || block?.any) ? [...(block.all || []), ...(block.any || [])].flatMap(leaves) : block ? [block] : [];

/** A 5-minute strategy whose rules use a day setup (opening range and the like): it reads relative volume. */
export const usesDaySetup = (spec) => spec.timeframe === '5m' && rulesOf(spec).some((r) => DAY_SETUPS.includes(r.setup));

function explain(context, spec, bar, session) {
  const i = context.bars.length - 1;
  const trueRules = leaves(spec.entry).filter((r) => evalRule(context, r, spec.side)[i]).map((r) => {
    if (r.setup === 'orb') {
      const range = context.bars.filter((b) => {
        const { date, minutes } = nyClock(b.t);
        return date === session.date && minutes < session.openMin + 15;
      });
      if (range.length) {
        const short = spec.side === 'short';
        const edge = (short ? Math.min(...range.map((b) => b.l)) : Math.max(...range.map((b) => b.h))).toFixed(2);
        return 'opening range ' + (short ? 'low ' : 'high ') + edge + (bar.closedRvol == null ? '' : ' on ' + bar.closedRvol.toFixed(2) + '× volume');
      }
    }
    const value = r.ind && series(context, r.ind, r.args)[i];
    return ruleText(r) + (Number.isFinite(value) ? ' (observed ' + r2(value) + ')' : '');
  });
  return (trueRules.length ? trueRules.join(', ') + ' at ' : 'Entry conditions met at ') + '$' + bar.c.toFixed(2);
}

/** The higher timeframes a spec's rules read, from the shard's bars (Batch 5 D6): { tf: Bar[] }, null when none. */
export function htfOf(spec, sym, data) {
  const tfs = timeframesOf(spec);
  return tfs.length ? Object.fromEntries(tfs.map((x) => [x, data.bars?.[x]?.[sym] || []])) : null;
}

/** Evaluation is pure. The coordinator owns broker access and reconciles caps before acting. When `session.regime` is
 *  given (the Desk regime label, or null when unknown), the entry also passes core/desk-tape.js entryCheck on the session
 *  so far of THIS ticker (its funds: SPY, QQQ for a Nasdaq 100 stock, its sector fund; desk-tape.js liveTape), read
 *  from the funds' bars on the same timeframe (else `session.fundTapes` / `session.tape`, the caller's read: the bot's
 *  1-minute bars do not reach yesterday's close): `tapes` hold, and a Day or Scalp strategy the regime leaves out
 *  still fires when the session backs its side. Without `session.regime` the caller has filtered by regime itself. */
export function candidate(row, sym, data, { now, session }) {
  const { spec } = row;
  const tf = spec.timeframe;
  const raw = data.bars?.[tf]?.[sym] || [];
  const last = raw.at(-1);
  if (!isFresh(last, tf, now, session)) return { skip: 'No fresh closed ' + tf + ' bar', barTime: last?.t ?? null };
  const dayVolume = usesDaySetup(spec);
  const previous = data.volume?.[sym];
  const bars = dayVolume && previous ? withVolume(raw, session.date, previous) : raw;
  const bar = bars.at(-1);
  if (dayVolume && bar.closedRvol == null) return { skip: 'No same-minute volume baseline', barTime: bar.t };
  const need = warmupOf(spec, { dayVolume });
  // Tony 2026-12-21: short history no longer skips; the rules are read on the bars there are (live-eval.js fitSpec).
  if (bars.length < need && bars.length < SHORT_FLOOR) return { skip: 'Needs at least ' + SHORT_FLOOR + ' bars (has ' + bars.length + ')', barTime: bar.t };
  const short = bars.length < need ? fitSpec(spec, bars.length) : null, read = short ? short.spec : spec;
  const daily = data.bars?.['1d']?.[sym];
  const bench = data.bars?.[tf]?.SPY;
  const lead = leaderOf(spec) ? data.bars?.[tf]?.[leaderOf(spec)] || [] : null;   // D6: the leader, same timeframe
  const result = evalLast(read, bars, { dayVolume, side: spec.side, daily, bench, htf: htfOf(spec, sym, data), lead, lean: data.lean || null, earnings: data.earnings?.[sym] || null, withContext: true });
  if (!result.fire) return null;
  let lifted = null;
  if (session && 'regime' in session) {
    const tape = isIntraday(tf) ? liveTape(sym, data.bars?.[tf], BAR_MINUTES[tf], now, session) : null;
    const chk = entryCheck(spec, spec.side, session.regime, tape);
    if (!chk.ok) return { skip: 'Not today: ' + chk.why, barTime: bar.t, fired: true };   // fired: the rule did, so the decision check counts it as seen
    if (chk.lifted) lifted = chk.why;
  }
  const context = result.context, exits = spec.exit.any;
  const stopX = exits.find(isStop), targetX = exits.find(isTarget);
  const plan = entryPrices(context, context.bars.length - 1, spec.side, { stopX, targetX, entry: spec.entry });
  if (!(plan.stop > 0)) return { skip: 'The rule fired, but the stop price is unavailable', barTime: bar.t, fired: true };
  // 2026-12-14 (opt-in exit.chartTarget, core/chart-target.js): a daily target comes in to the first wall the chart shows,
  // from the levels as of the signal bar, exactly as core/simulate.js does at the entry.
  let ct = null;
  if (tf === '1d' && plan.target != null && chartTargetOn(spec)) {
    const cb = context.bars;
    ct = chartTarget({ side: spec.side, entry: plan.price, stop: plan.stop, target: plan.target, atr: atr(cb, 14).at(-1) }, levelsOfDaily(cb), cb.slice(-CT_YEAR), { walls: wallSetOf(spec) });
    if (ct) plan.target = ct.target;
  }
  const stop = r2(plan.stop), target = plan.target == null ? null : r2(plan.target);
  // Tony 2026-12-04: the backtest fills a daily signal at the next OPEN, but a limit at the signal close never fills on a
  // gap up (NET). A daily entry's limit sits DAILY_BAND past the close; size and R read this price, so the risk stays
  // inside the budget at the worst fill. Not when the band would reach a target.
  const sgn = spec.side === 'short' ? -1 : 1, banded = r2(plan.price * (1 + sgn * (isIntraday(tf) ? 0 : DAILY_BAND)));
  const price = target != null && sgn * (target - banded) < 0.01 ? r2(plan.price) : banded;
  const shortNote = short ? ' Read on ' + bars.length + ' bars of history' + (short.cuts.length ? ' (' + short.cuts.join(', ') + ')' : '') + '.' : '';
  const why = explain(context, read, bar, session) + ', stop $' + stop.toFixed(2) +
    (target == null ? '' : ct ? ', ' + chartTargetText(ct) : ', target $' + target.toFixed(2)) + '.' + (lifted ? ` Opened on the session: ${lifted}.` : '') + (row.sizeX < 1 ? ` Size x${row.sizeX} after a losing streak.` : '') + shortNote;
  return { symbol: sym, strategy: row.id, version: row.version, stage: row.stage, side: spec.side, style: styleOf(spec),
    // Audit 2026-12-22 (finding 17): `signal` is the price Helios decided at (the bar's close), kept beside the limit `price`.
    price, signal: r2(plan.price), stop, target, why, thesis: spec.thesis || null, barTime: bar.t, window: spec.window, flattenBy: spec.flattenBy,
    maxPositions: spec.maxPositions, riskPct: riskPctOf(spec, row.conviction), ...(row.sizeX < 1 ? { sizeX: row.sizeX } : {}),
    // Skills Q7: the stock's liquidity from its daily bars, so risk-book refuses a stop inside the estimated spread.
    liquidity: liquidityOf(daily) };
}

/** The % of the book this trade risks (N5): a conviction sizing reads the strategy's measured conviction inside the
 *  spec's own band; risk-book.size then keeps it inside Tony's band and every cap. */
export function riskPctOf(spec, conviction) {
  const sizing = spec.sizing || {};
  if (sizing.kind !== 'conviction' && sizing.kind !== 'fixedRisk') return null;
  const value = riskValueOf({ ...sizing, conviction: Number.isFinite(conviction) ? conviction : 0 });
  return Number.isFinite(value) ? value : null;
}

/** D5: where a held position's stop should be now → { stop, why } or null. The trail is replayed over the bars the
 *  position may read (core/trail.js afterFill: those starting at or after the fill, never the bar the order filled
 *  inside) exactly as the backtest moves it, from the stop the order opened with (stop0); a move under max(a cent,
 *  0.1 ATR) is not worth a broker replace. position = { side, entry, stop, stop0, opened }. */
export function trailFor(position, spec, bars, { now, session } = {}) {
  const trail = spec && spec.exit && spec.exit.trail;
  if (!Array.isArray(trail) || !trail.length || !(position.entry > 0) || !(position.stop > 0)) return null;
  const raw = bars || [], last = raw.at(-1);
  if (!isFresh(last, spec.timeframe, now, session)) return null;
  const i0 = firstAfterFill(raw, position.opened);
  if (i0 < 0) return null;
  const A = atr(raw, 14), ch = trail.find((t) => t.kind === 'chandelier'), x = ch ? extremes(raw, ch.length || 22) : null;
  const r = replayTrail(raw.slice(i0), { side: position.side, entry: position.entry, stop: position.stop0 > 0 ? position.stop0 : position.stop }, trail,
    { atrs: A.slice(i0), hiN: x ? x.hi.slice(i0) : [], loN: x ? x.lo.slice(i0) : [], held: true });
  const long = position.side !== 'short';
  if (!r.why || (long ? last.c <= r.stop : last.c >= r.stop)) return null;   // nothing to move, or the price is through the stop: the broker's own handles it, and none can rest there
  const better = long ? r.stop - position.stop : position.stop - r.stop;
  return better >= minMove(A.at(-1)) - 1e-9 ? { stop: r.stop, why: r.why } : null;
}

/** Why a held position should close on this bar (flatten, time exit, its exit signal), or null. Only a bar starting at
 *  or after the fill is read (core/trail.js afterFill), as the trail and the scale-out read them. 2027-01-02: an intraday
 *  time limit is kept by the clock (core/hold-clock.js), so it needs no fresh bar: a quiet stock is sold on time too. */
export function exitReason(position, spec, bars, { now, session, daily, bench, volume, htf = null, lead = null, lean = null, earnings = null } = {}) {
  if (flattenDue(position, session.minutes, { half: session.half, flattenBy: spec.flattenBy })) return 'Session flatten due';
  const raw = bars || [], last = raw.at(-1);
  const fresh = isFresh(last, spec.timeframe, now, session) && afterFill(last, position.opened);
  // AQ7: once part is taken at T1 the rest's take-profit order is gone (only a stop protects it), so the target is the bot's.
  // 2026-12-22: a fractional position has no take-profit order either (Alpaca puts no bracket on a fraction): same rule.
  if (fresh && (position.scaled || position.legless) && position.target > 0 && (position.side === 'short' ? last.l <= position.target : last.h >= position.target)) return (position.scaled ? 'TP hit on the rest at $' : 'TP hit at $') + Number(position.target).toFixed(2);
  if (holdOver(position, spec, now)) return holdWhy(spec);
  if (!fresh) return null;
  const maxBars = clockHeld(spec) ? 0 : spec.exit.any.find(isTime)?.bars;
  if (maxBars && raw.filter((bar) => afterFill(bar, position.opened)).length >= maxBars) return 'Maximum hold of ' + maxBars + ' bars reached';
  const dayVolume = usesDaySetup(spec), input = dayVolume && volume ? withVolume(raw, session.date, volume) : raw;
  if ((dayVolume && input.at(-1).closedRvol == null) || input.length < SHORT_FLOOR) return null;
  const read = input.length < warmupOf(spec, { dayVolume }) ? fitSpec(spec, input.length).spec : spec;   // 2026-12-21, as candidate()
  const result = evalLast(read, input, { side: position.side, daily, bench, htf, lead, lean, earnings, dayVolume, rules: 'exit' });
  return result.fire ? 'Signal exit at $' + last.c.toFixed(2) : null;   // CR2: was "Exit rule fired"
}

/** Batch 12 AQ7: is a partial exit due (exit.scaleOut, core/trail.js)? Once any closed bar the position may read
 *  (core/trail.js afterFill: starting at or after the fill, the trail's rule) reached atR R in
 *  the trade's favor, and not yet taken (position.scaled) → { atR, part, then, level }, else null. The backtest sells
 *  inside the bar at the level; the bot sells at market once the bar has closed (the gap is the bot's slippage). */
export function scaleFor(position, spec, bars, { now, session } = {}) {
  const so = spec && spec.exit && spec.exit.scaleOut;
  if (!so || position.scaled || !(position.entry > 0)) return null;
  const raw = bars || [], last = raw.at(-1);
  if (!isFresh(last, spec.timeframe, now, session)) return null;
  const level = scaleLevel(position, so);
  if (level == null) return null;
  const long = position.side !== 'short';
  return raw.some((b) => afterFill(b, position.opened) && (long ? b.h >= level : b.l <= level)) ? { atR: so.atR, part: so.part, then: so.then || 'breakeven', level } : null;
}
