// COPY of A1-Priv TradeHub/core/desk-tape.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: the Desk's session read, "the tape" (Tony 2026-12-09). Pure.
//
// The Desk regime (core/desk-regime.js) is set by the PREVIOUS close, so it can say "a choppy market" or "risk-off" on a
// day the session is plainly advancing. Day and Scalp trade the session in front of them, so every agent reads both: the
// regime for the backdrop, the tape for today. One of five words for today's session so far, from SPY's regular-hours
// bars ONLY (no breadth: the backtest has no past breadth), so the backtest, the shadow, the bot and the Live Desk agree:
//   rally      SPY up 0.75% or more (vs the previous close), not fading
//   advancing  up more than 0.15%, not fading
//   mixed      flat, or a reversal against the day (up on the day but 0.25% or more under today's open, or the mirror)
//   declining  down more than 0.15%, not bouncing
//   selloff    down 0.75% or more, not bouncing
// When SPY is within 0.15% of the previous close, the move since today's open decides (a gap down bought back up is an
// advancing session). The label at time t reads only SPY bars that CLOSED by t, on t's own New York date (no peeking);
// before the first bar of the day closes there is no tape (null) and the regime alone decides.
//
// The entry rule (entryCheck), used by core/simulate.js, core/live-signal.js and quant-bot:
//   1. a spec with `tapes: [...]` opens only in a listed tape (an unknown tape never blocks);
//   2. a spec whose `regimes` allow today opens as before;
//   3. otherwise a Day or Scalp strategy still opens when the tape backs its side (long: rally or advancing; short:
//      selloff or declining): the regime is the backdrop, the session is what an intraday trade lives in. Swing and Invest
//      hold for days, so the previous close's regime still decides for them. Exits are never blocked.
import { nyClock, OPEN, CLOSE } from './clock.js';
import { roleOf } from './roles.js';
import { regimeAllows, REGIME_TEXT } from './desk-regime.js';

export const DESK_TAPES = ['rally', 'advancing', 'mixed', 'declining', 'selloff'];
export const TAPE_TEXT = { rally: 'a rally', advancing: 'an advancing session', mixed: 'a mixed session', declining: 'a declining session', selloff: 'a selloff' };
export const FLAT = 0.0015, STRONG = 0.0075, FADE = 0.0025;
/** The desks whose entries the tape can open on a day the regime leaves them out. */
export const TAPE_ROLES = ['day', 'scalp'];
/** The tapes that back each side. */
export const BACKS = { long: ['rally', 'advancing'], short: ['selloff', 'declining'] };
const MIN = 60_000;

/** SPY's move vs the previous close and since today's open → one of DESK_TAPES (null when either is unknown). */
export function tapeLabel(move, intraday) {
  if (!Number.isFinite(move) || !Number.isFinite(intraday)) return null;
  if ((move > FLAT && intraday <= -FADE) || (move < -FLAT && intraday >= FADE)) return 'mixed';
  const m = Math.abs(move) > FLAT ? move : intraday;
  return m >= STRONG ? 'rally' : m > FLAT ? 'advancing' : m <= -STRONG ? 'selloff' : m < -FLAT ? 'declining' : 'mixed';
}

/**
 * SPY intraday bars (oldest first, { t, o, c }) on a `tfMin`-minute frame → the tape after each regular-hours bar:
 * { closeT, date, label, move, intraday } arrays (closeT = when the bar closed). A day's first entries need the previous
 * date's last regular close; a day without one carries no tape.
 */
export function deskTapeSeries(bars, tfMin) {
  const out = { closeT: [], date: [], label: [], move: [], intraday: [] };
  if (!Array.isArray(bars) || !(tfMin > 0) || tfMin >= 1440) return out;
  let day = null, prevClose = null, lastClose = null, open = null;
  for (const b of bars) {
    if (!b || !(b.c > 0)) continue;
    const k = nyClock(b.t);
    if (k.minutes < OPEN || k.minutes >= CLOSE) continue;
    if (k.date !== day) { if (lastClose != null) prevClose = lastClose; day = k.date; open = b.o > 0 ? b.o : b.c; }
    lastClose = b.c;
    if (!(prevClose > 0)) continue;
    const move = b.c / prevClose - 1, intraday = b.c / open - 1;
    out.closeT.push(b.t + tfMin * MIN); out.date.push(k.date); out.label.push(tapeLabel(move, intraday));
    out.move.push(move); out.intraday.push(intraday);
  }
  return out;
}

/** The tape at time `t` → { label, move, intraday, asOf } from the newest bar closed by t on t's date, or null. */
export function tapeAt(series, t) {
  if (!series || !series.closeT.length) return null;
  let lo = 0, hi = series.closeT.length - 1, at = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (series.closeT[m] <= t) { at = m; lo = m + 1; } else hi = m - 1; }
  if (at < 0 || series.date[at] !== nyClock(t).date || !series.label[at]) return null;
  return { label: series.label[at], move: series.move[at], intraday: series.intraday[at], asOf: series.closeT[at] };
}

/** The tape now from the tail of SPY's bars (the bot's and the Live Desk's case: only today and the day before matter). */
export function tapeNow(bars, tfMin, t) {
  if (!Array.isArray(bars) || !bars.length) return null;
  const today = nyClock(t).date;
  let i = bars.length - 1, dates = 0, last = null;
  for (; i >= 0; i--) { const d = nyClock(bars[i].t).date; if (d !== last) { if (d < today && ++dates > 1) break; last = d; } }
  return tapeAt(deskTapeSeries(bars.slice(i + 1), tfMin), t);
}

/** Does a strategy open a `side` trade now? → { ok, lifted, why }. `lifted`: the regime left it out, the tape opened it. */
export function entryCheck(spec, side, regime, tape) {
  const tl = tape && typeof tape === 'object' ? tape.label : tape || null;
  if (spec && Array.isArray(spec.tapes) && spec.tapes.length && tl && !spec.tapes.includes(tl)) return { ok: false, lifted: false, why: `today's tape is ${TAPE_TEXT[tl] || tl}; it trades only in ${spec.tapes.map((x) => TAPE_TEXT[x] || x).join(' or ')}` };
  if (regimeAllows(spec, regime)) return { ok: true, lifted: false, why: null };
  const s = side === 'short' ? 'short' : 'long';
  if (tl && TAPE_ROLES.includes(roleOf(spec)) && BACKS[s].includes(tl)) return { ok: true, lifted: true, why: `the regime is ${REGIME_TEXT[regime] || regime}, but today is ${TAPE_TEXT[tl]}, which backs a ${s}` };
  return { ok: false, lifted: false, why: `today's regime (${REGIME_TEXT[regime] || regime}) leaves it out${tl ? ` and ${TAPE_TEXT[tl] || tl} does not back a ${s}` : ''}` };
}

/** Could the tape ever open this strategy on a day its regime leaves it out? (A Day or Scalp spec.) The bot keeps such a
 *  strategy in the morning's list and decides at the bar, with the tape. */
export const tapeCanLift = (spec) => TAPE_ROLES.includes(roleOf(spec));

/** One line for the agents: "an advancing session (SPY +0.65% on the day, +0.30% since the open)". */
export function tapeText(tape) {
  if (!tape || !tape.label) return 'no session read yet (before the first bar closes)';
  const p = (x) => (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%';
  return `${TAPE_TEXT[tape.label] || tape.label} (SPY ${p(tape.move)} on the day, ${p(tape.intraday)} since the open)`;
}
