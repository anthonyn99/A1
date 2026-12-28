// COPY of A1-Priv TradeHub/core/desk-tape.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: the Desk's session read, "the tape" (Tony 2026-12-09). Pure.
//
// The Desk regime (core/desk-regime.js) is set by the PREVIOUS close, so it can say "a choppy market" or "risk-off" on a
// day the session is plainly advancing. Day and Scalp trade the session in front of them, so every agent reads both: the
// regime for the backdrop, the tape for today. One of five words for today's session so far, from the funds' regular-hours
// bars ONLY (no breadth: the backtest has no past breadth), so the backtest, the shadow, the bot and the Live Desk agree:
//   rally      SPY up 0.75% or more (vs the previous close), not fading
//   advancing  up more than 0.15%, not fading
//   mixed      flat, or a reversal against the day (up on the day but 0.25% or more under today's open, or the mirror)
//   declining  down more than 0.15%, not bouncing
//   selloff    down 0.75% or more, not bouncing
// Each ticker reads ITS OWN market (Tony 2026-12-09, later): SPY always, the Nasdaq 100 (QQQ) when it is a Nasdaq 100
// stock, and its own sector fund (SOXX for chips, XLF for banks, ...), never a sector it is not in. The funds' moves are
// averaged (equal weights) and labeled as above: NVDA reads SPY + QQQ + SOXX, JPM reads SPY + XLF, a fund reads SPY and
// itself, a ticker with no known sector reads SPY alone. tapeFunds() names them; tickerTape() blends one moment's reads;
// tapeBook() does it at any past time for the backtest and the shadow.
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
import { SECTORS } from './universe.js';
import { NDX } from './universe-members.js';
import { sectorOf } from './universes.js';

export const DESK_TAPES = ['rally', 'advancing', 'mixed', 'declining', 'selloff'];
export const TAPE_TEXT = { rally: 'a rally', advancing: 'an advancing session', mixed: 'a mixed session', declining: 'a declining session', selloff: 'a selloff' };
export const FLAT = 0.0015, STRONG = 0.0075, FADE = 0.0025;
/** The desks whose entries the tape can open on a day the regime leaves them out. */
export const TAPE_ROLES = ['day', 'scalp'];
/** The tapes that back each side. */
export const BACKS = { long: ['rally', 'advancing'], short: ['selloff', 'declining'] };
const MIN = 60_000;
/** How the session so far stands to a trade's side: { side: 'with' | 'mixed' | 'against', tape } or null when it is unread. It
 *  refuses nothing: skipping trades against the session narrowly missed its pass mark (helios-refine-6.md §5). */
export function sessionSide(dir, tape) {
  if (!tape || !tape.label) return null;
  return { side: BACKS[dir]?.includes(tape.label) ? 'with' : BACKS[dir === 'long' ? 'short' : 'long'].includes(tape.label) ? 'against' : 'mixed', tape: tape.label };
}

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
  // Only a date with regular hours counts: on a Monday the date before is Sunday, all overnight bars, and stopping there lost
  // Friday's close, so every fund with overnight bars had no tape (fixed 2026-12-28).
  for (; i >= 0; i--) {
    const k = nyClock(bars[i].t);
    if (k.minutes < OPEN || k.minutes >= CLOSE || k.date === last) continue;
    if (k.date < today && ++dates > 1) break;
    last = k.date;
  }
  return tapeAt(deskTapeSeries(bars.slice(i + 1), tfMin), t);
}

/** The funds a session is read on. */
export const MARKET_FUND = 'SPY', NASDAQ_FUND = 'QQQ';
export const TAPE_FUNDS = [MARKET_FUND, NASDAQ_FUND, ...SECTORS.map((x) => x.sym)];
const FUND_SET = new Set(TAPE_FUNDS), NDX_SET = new Set(NDX);
export const FUND_NAME = { SPY: 'S&P 500', QQQ: 'Nasdaq 100', ...Object.fromEntries(SECTORS.map((x) => [x.sym, x.name])) };

/** The funds `sym`'s session is read on: ['SPY', 'QQQ'?, its sector fund?] (a fund: SPY and itself). */
export function tapeFunds(sym) {
  const s = String(sym || '').toUpperCase(), out = [MARKET_FUND];
  if (FUND_SET.has(s)) { if (s !== MARKET_FUND) out.push(s); return out; }
  if (NDX_SET.has(s)) out.push(NASDAQ_FUND);
  const sec = sectorOf(s);
  if (sec && !out.includes(sec)) out.push(sec);
  return out;
}
/** Every fund a list of tickers needs (SPY first, then sorted). */
export function fundsFor(symbols = []) {
  const set = new Set([MARKET_FUND]);
  for (const x of symbols || []) for (const f of tapeFunds(x)) set.add(f);
  return [MARKET_FUND, ...[...set].filter((x) => x !== MARKET_FUND).sort()];
}

/** `sym`'s tape from one moment's fund reads ({ SPY: tape, QQQ: tape, ... }) → { label, move, intraday, asOf, funds }
 *  (funds: the reads blended, by fund), or null when SPY is unread. A fund with no read is left out of the average. */
export function tickerTape(sym, reads) {
  if (!reads) return null;
  const used = tapeFunds(sym).filter((f) => reads[f] && Number.isFinite(reads[f].move) && Number.isFinite(reads[f].intraday));
  if (!used.includes(MARKET_FUND)) return null;
  let move = 0, intraday = 0, asOf = 0;
  const funds = {};
  for (const f of used) { const r = reads[f]; move += r.move; intraday += r.intraday; asOf = Math.max(asOf, r.asOf || 0); funds[f] = { label: r.label, move: r.move, intraday: r.intraday }; }
  move /= used.length; intraday /= used.length;
  return { label: tapeLabel(move, intraday), move, intraday, asOf: asOf || null, funds };
}

/** The funds' bars ({ SPY: bars, QQQ: bars, ... }, one intraday frame) → each fund's tape now. */
export function fundTapesNow(barsByFund, tfMin, t) {
  const out = {};
  for (const [f, bars] of Object.entries(barsByFund || {})) { const r = tapeNow(bars, tfMin, t); if (r) out[f] = r; }
  return out;
}

/** Past tapes per ticker for the backtest and the shadow: the funds' bars → { at(sym, t), funds }. */
export function tapeBook(barsByFund, tfMin) {
  const series = {};
  for (const [f, bars] of Object.entries(barsByFund || {})) if (Array.isArray(bars) && bars.length) series[f] = deskTapeSeries(bars, tfMin);
  return {
    funds: Object.keys(series),
    at(sym, t) {
      const reads = {};
      for (const f of tapeFunds(sym)) { const r = series[f] ? tapeAt(series[f], t) : null; if (r) reads[f] = r; }
      return tickerTape(sym, reads);
    },
  };
}
/** A trade's tape at `t` from what the caller holds: a tapeBook (per ticker), or one SPY series (the old form). */
export const tapeOf = (deskTape, sym, t) => !deskTape ? null : typeof deskTape.at === 'function' ? deskTape.at(sym, t) : tapeAt(deskTape, t);

/** `sym`'s tape now for the bot and the Live Desk: each of its funds read from the frame's bars the caller holds
 *  (`barsTf` = { SPY: bars, QQQ: bars, ... }), else from `session.fundTapes` (the caller's own read, e.g. the bot's 5m
 *  read of every fund the watchlist needs), else SPY from `session.tape`. */
export function liveTape(sym, barsTf, tfMin, t, session = null) {
  const reads = {};
  for (const f of tapeFunds(sym)) {
    const r = (barsTf && barsTf[f] ? tapeNow(barsTf[f], tfMin, t) : null) || (session && session.fundTapes && session.fundTapes[f]) || (f === MARKET_FUND && session && session.tape) || null;
    if (r) reads[f] = r;
  }
  return tickerTape(sym, reads);
}

/** Does a strategy open a `side` trade now? → { ok, lifted, why }. `lifted`: the regime left it out, the tape opened it. */
export function entryCheck(spec, side, regime, tape) {
  const tl = tape && typeof tape === 'object' ? tape.label : tape || null;
  if (spec && Array.isArray(spec.tapes) && spec.tapes.length && tl && !spec.tapes.includes(tl)) return { ok: false, lifted: false, why: `today's tape is ${TAPE_TEXT[tl] || tl}; it trades only in ${spec.tapes.map((x) => TAPE_TEXT[x] || x).join(' or ')}` };
  if (regimeAllows(spec, regime)) return { ok: true, lifted: false, why: null };
  const s = side === 'short' ? 'short' : 'long';
  const on = tape && tape.funds && Object.keys(tape.funds).length > 1 ? ` on ${Object.keys(tape.funds).map((f) => FUND_NAME[f] || f).join(' + ')}` : '';
  if (tl && TAPE_ROLES.includes(roleOf(spec)) && BACKS[s].includes(tl)) return { ok: true, lifted: true, why: `the regime is ${REGIME_TEXT[regime] || regime}, but today is ${TAPE_TEXT[tl]}${on}, which backs a ${s}` };
  return { ok: false, lifted: false, why: `today's regime (${REGIME_TEXT[regime] || regime}) leaves it out${tl ? ` and ${TAPE_TEXT[tl] || tl} does not back a ${s}` : ''}` };
}

/** Could the tape ever open this strategy on a day its regime leaves it out? (A Day or Scalp spec.) The bot keeps such a
 *  strategy in the morning's list and decides at the bar, with the tape. */
export const tapeCanLift = (spec) => TAPE_ROLES.includes(roleOf(spec));

/** One line for the agents: "an advancing session (SPY +0.65% on the day, +0.30% since the open)", or for a ticker's
 *  blended tape "an advancing session (S&P 500 +0.10%, Nasdaq 100 +0.40%, Semiconductors +1.20% on the day)". */
export function tapeText(tape) {
  if (!tape || !tape.label) return 'no session read yet (before the first bar closes)';
  const p = (x) => (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%';
  const fs = tape.funds ? Object.keys(tape.funds) : [];
  if (fs.length > 1) return `${TAPE_TEXT[tape.label] || tape.label} (${fs.map((f) => `${FUND_NAME[f] || f} ${p(tape.funds[f].move)}`).join(', ')} on the day)`;
  return `${TAPE_TEXT[tape.label] || tape.label} (SPY ${p(tape.move)} on the day, ${p(tape.intraday)} since the open)`;
}
