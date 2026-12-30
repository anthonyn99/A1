// The Scanner lanes (Tony 2026-12-05 evening: "see the stuff in Scanner: Go and Watch? Helios should enter those
// positions too ... some of them hit T1 before. So, Helios should also trade those on paper").
// Four lanes, each a strategy row with spec.source 'scanner' (migration 0012): GO and WATCH, day and swing. They take no
// rule-strategy slot and never go through the shards: each minute of a session the bot reads quant-api's signal ledger
// (GET /cortex/signals, the shared CORTEX_SECRET; the page, Tony's PC every 5 minutes and the runner's close job fill it)
// and turns each fresh signal of a lane's verdict into an entry candidate with the Scanner's own prices: a limit at its
// entry, a stop resting at the broker at its stop, target 1 as the take-profit. Day trades are flat by the session
// flatten; swing trades leave at their time exit. Everything after the candidate is the rule strategies' path: the
// risk book, the earnings guard, the caps, the journal, and the same keep / stop rules judge each lane's record.
// Batch 7 F4 (migration 0021): a fifth lane, scanner-invest, takes the Scanner's Invest accumulate tranches (horizon
// 'invest', from the nightly ideas job) for the Invest Trader, on the swing rules below (the session after the close, its
// first two hours, long only). Each lane's orders reach its desk's Trader on the Desk by the lane spec's horizon.
import { nyClock } from '../core/clock.js';
import { readWatchlist } from './watchlist.js';
import { DAY_WINDOW } from '../core/strategy.js';
import { riskPctOf } from './evaluate.js';
import { QUANT_API } from './outbox.js';
import { forecastOf } from '../core/forecast.js';
import { liveTape, sessionSide, TAPE_TEXT } from '../core/desk-tape.js';
import { MIN_STOP_PCT, stopPctOf } from '../core/scan-cost.js';
export { MIN_STOP_PCT, sessionSide };

/** A day signal is taken within this long after its bar closed; a swing or invest signal in its first session's first two hours. */
export const DAY_FRESH_MS = 20 * 60_000, SWING_FIRST_MIN = 120, BAR_MS = 5 * 60_000;
/** A daily signal is stamped at its day's midnight, so after a long weekend (Thursday to Monday, Friday to Tuesday) it is 4 days
 *  and up to 11.5 hours old in its first two hours. Four days flat dropped every one of those (found 2026-12-30). */
export const DAILY_FRESH_MS = 4.5 * 86_400_000;
// Batch 16 HR1 (A1-Priv docs/TradeHub/helios-refine-6.md §5: a year of the Scanner's day signals replayed, the last 77
// sessions held back). Before costs they are a coin flip, so a tight stop loses its trading cost: a day signal needs a stop
// at least MIN_STOP_PCT from its entry (core/scan-cost.js). The old lanes lost 0.06 to 0.07 R a trade; with this, 0.00 and +0.08 R.
/** One day trade used to take the whole day share, and the rest of the day was skipped. Each takes at most a third (one share
 *  always allowed): the same replay's drawdown fell from $511 to $249 and, held back, from $292 to $111. */
export const DAY_SPLIT = 3;
const r2 = (x) => Math.round(x * 100) / 100;

/** Why a day signal's stop is too tight to pay for the trade, or null. Swing and invest signals are not limited here. */
export function tightStop(s) {
  if (s.horizon !== 'day') return null;
  const pct = stopPctOf(s);
  return pct >= MIN_STOP_PCT - 1e-9 ? null : `The stop is only ${pct.toFixed(2)}% away. Scanner day trades need ${MIN_STOP_PCT}% or more, because trading costs eat a tighter one`;
}

/** The session trial (Tony 2026-12-17: "do both on and off in shadow, whichever makes it to paper does"): a lane whose spec says
 *  scanner.session 'with' takes no day trade against today's session; one that says 'any' takes every side. → words or null. */
export function againstSession(lane, c) {
  if ((lane.spec.scanner || {}).session !== 'with' || !c.today || c.today.side !== 'against') return null;
  return `Today is ${TAPE_TEXT[c.today.tape] || c.today.tape}, against this ${c.side}, and this lane only trades with the day`;
}

/** The lanes that trade now: paper or active, newest version of each. 2026-12-13 (Batch 12 AQ4 follow-up): each lane carries
 *  its forecast like a rule strategy (lib/lifecycle.js liveStrategies), from the same read, so its entries store one too
 *  (lib/orders.js submitEntry). A lane has no backtest, so its win chance starts neutral and follows its own paper record. */
export async function scannerLanes(db) {
  const { results } = await db.prepare(
    "SELECT s.id, s.version, s.stage, s.spec, s.report, l.conviction, l.size_x, l.trades, l.wins, l.r_trades, l.sum_r FROM strategies s LEFT JOIN strategy_life l ON l.id = s.id AND l.version = s.version " +
    "WHERE s.stage IN ('paper','active') AND s.id LIKE 'scanner-%' ORDER BY s.id").all();
  return results.map((r) => {
    const spec = JSON.parse(r.spec);
    const forecast = forecastOf({ report: parseReport(r.report), life: { trades: r.trades, wins: r.wins, rTrades: r.r_trades, sumR: r.sum_r }, spec });
    // Audit 2026-12-22 (finding 16): the review's size factor after a losing streak (lib/lifecycle.js size_x), as rule
    // strategies carry it, so a lane announced as "trading smaller" really does.
    const sizeX = Number(r.size_x) > 0 && Number(r.size_x) < 1 ? Number(r.size_x) : 1;
    return { id: r.id, version: r.version, stage: r.stage, spec, conviction: Number(r.conviction) || 0, sizeX, forecast };
  }).filter((r) => r.spec.source === 'scanner');
}
const parseReport = (json) => { try { return json ? JSON.parse(json) : null; } catch (e) { return null; } };

/** Is signal `s` one `lane` takes at `now`? → null (yes) or the reason it is not. */
export function laneSkip(lane, s, { now, session }) {
  if (/^hx-/.test(String(s.setup || ''))) return 'one of Helios\'s own strategies';   // it trades or tests it itself (A1-Priv scanner-helios.md)
  const want = lane.spec.scanner || {};
  if (!(want.verdicts || []).includes(s.verdict) || s.horizon !== want.horizon) return 'other lane';
  if (s.done || !['open', undefined, null].includes(s.status)) return 'already graded';
  if (!(s.entry > 0) || !(s.stop > 0) || !Array.isArray(s.targets) || !(s.targets[0] > 0)) return 'no prices';
  if (now >= s.expires) return 'expired';
  if (s.horizon === 'day') {
    if (nyClock(s.at).date !== session.date) return 'not today';
    if (now - (s.at + BAR_MS) > DAY_FRESH_MS) return 'stale';
  } else {
    if (s.dir === 'short') return 'a short is a day trade only';   // swing and invest lanes are long only
    if (nyClock(s.at + 12 * 3_600_000).date >= session.date) return 'not closed yet';
    if (session.minutes - session.openMin > SWING_FIRST_MIN) return 'past its first two hours';
    if (now - s.at > DAILY_FRESH_MS) return 'stale';
  }
  return null;
}

/** A taken signal → the entry candidate paperEntries reads (the rule strategies' shape). */
export function laneCandidate(lane, s, tape = null) {
  const target = r2(s.targets[0]), stop = r2(s.stop), price = r2(s.entry);
  const day = lane.spec.horizon === 'day', today = day ? sessionSide(s.dir, tape) : null;
  return {
    symbol: s.symbol, strategy: lane.id, version: lane.version, stage: lane.stage, side: s.dir, style: lane.spec.horizon,
    price, stop, target, barTime: s.at, window: day ? { ...DAY_WINDOW } : undefined, flattenBy: undefined,
    maxPositions: lane.spec.maxPositions, riskPct: riskPctOf(lane.spec, lane.conviction), thesis: lane.spec.thesis || null,
    ...(lane.sizeX > 0 && lane.sizeX < 1 ? { sizeX: lane.sizeX } : {}),
    ...(lane.spec.horizon === 'invest' ? { oneShare: true } : {}),   // core/risk-book.js ONE_SHARE_RISK_PCT
    ...(day ? { split: DAY_SPLIT } : {}), ...(today ? { today } : {}),
    why: `Scanner ${s.verdict}: ${s.setup} ${s.dir} on ${s.symbol} (score ${Math.round(Number(s.score) || 0)}), entry $${price.toFixed(2)}, stop $${stop.toFixed(2)}, target 1 $${target.toFixed(2)}.`
      + (today ? ` Today is ${TAPE_TEXT[today.tape] || today.tape}, ${today.side === 'mixed' ? 'which backs neither side' : `${today.side} this ${s.dir}`}.` : ''),
  };
}

/** This minute's ledger read → { since, horizons } or null for no read (2026-12-11, D1 rows read on account 2). Day signals
 *  are taken only within DAY_FRESH_MS of their bar's close, so a day lane reads the last 30 minutes, every minute. Swing and
 *  invest signals are taken only in the session's first two hours, so those lanes read 5 days back every 5th minute there
 *  and not at all after (a swing or invest entry is a resting limit that works for hours: 5 minutes changes nothing). A
 *  5-day read scans every signal of those days in quant-api's D1: once a minute all session it was ~3,000 rows a minute.
 *  `horizons` = the lanes' own horizons only, so quant-api returns nothing a lane would drop. */
export function readPlan(now, session, lanes) {
  const have = new Set(lanes.map((l) => (l.spec.scanner || {}).horizon).filter(Boolean));
  const into = session.minutes - session.openMin;
  const wide = Number.isFinite(into) && into <= SWING_FIRST_MIN + 5 && into % 5 === 0;
  const horizons = [...have].filter((h) => h === 'day' || wide).sort();
  if (!horizons.length) return null;
  return { since: wide && horizons.some((h) => h !== 'day') ? now - 5 * 86_400_000 : now - (DAY_FRESH_MS + BAR_MS + 5 * 60_000), horizons };
}

/** Fresh GO / WATCH signals from quant-api → the lanes' candidates (and skips worth a journal line). Never throws: a failed
 *  read is { error } and the rule strategies trade on. */
export async function scannerOutcomes(env, lanes, now, session, { broker, fetchFn = fetch } = {}) {
  if (!lanes.length || !session.open || !env.CORTEX_SECRET) return { outcomes: [] };
  let signals;
  try {
    const plan = readPlan(now, session, lanes);
    if (!plan) return { outcomes: [] };
    const r = await fetchFn((env.QUANT_API_URL || QUANT_API) + '/cortex/signals?since=' + plan.since + '&horizons=' + plan.horizons.join(','), { headers: { 'x-cortex-secret': env.CORTEX_SECRET } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) return { outcomes: [], error: 'quant-api /cortex/signals ' + r.status };
    signals = Array.isArray(j.signals) ? j.signals : [];
  } catch (e) { return { outcomes: [], error: String(e && e.message || e) }; }
  // Only the list Helios watches (Helios settings, 2026-12-09; lib/watchlist.js): the Scanner also scans the lists
  // TradeHub follows, and a signal on a ticker outside the picked list is not Helios's to trade. Invest tranches are the
  // exception: they are the accumulation plan for the indexes themselves (SPY, QQQ), not a watchlist pick, and before
  // 2026-12-11 this filter (with quant-api leaving 'invest' out) kept them from the Invest lane.
  const wl = await readWatchlist(env.DB).catch(() => null), mine = wl ? new Set(wl.symbols) : null;
  if (mine) signals = signals.filter((s) => s.horizon === 'invest' || mine.has(String(s.symbol || '').toUpperCase()));
  const picks = [], refused = [];
  for (const s of signals) for (const lane of lanes) if (!laneSkip(lane, s, { now, session })) {
    const c = laneCandidate(lane, s, s.horizon === 'day' ? liveTape(s.symbol, null, 5, now, session) : null), tight = tightStop(s);
    const why = tight || againstSession(lane, c);
    (why ? refused : picks).push(why ? { ...c, skip: why } : c);
  }
  if (!picks.length) return { outcomes: refused };
  // Already past its stop or target 1 (the signal waited for a ledger write): no chase, one journal line.
  let last = {};
  try { last = broker && broker.latest ? await broker.latest([...new Set(picks.map((p) => p.symbol))].slice(0, 40)) : {}; } catch { last = {}; }
  const outcomes = picks.map((p) => {
    const px = last[p.symbol], long = p.side === 'long';
    if (px > 0 && (long ? px <= p.stop || px >= p.target : px >= p.stop || px <= p.target)) {
      return { ...p, skip: `Already past the Scanner's ${(long ? px <= p.stop : px >= p.stop) ? 'stop' : 'target 1'} ($${px.toFixed(2)}) when the signal reached Helios` };
    }
    return p;
  });
  return { outcomes: outcomes.concat(refused) };
}
