import { nyClock } from '../core/clock.js';
import { isTradingDay } from '../core/holidays.js';
import { paperBroker } from './alpaca.js';
import { shardsFor, usesDaySetup } from './evaluate.js';
import { marketClock } from './market.js';
import { liveIntents, scaledOf } from './orders.js';
import { stagedStrategies, entryDue } from './shard.js';
import { EXIT_LATE_MIN } from '../core/live-signal.js';
import { notePaperFailure } from './paper-cycle.js';
import { scannerLanes, scannerOutcomes } from './scanner.js';
import { todayRegime } from './regime.js';
import { todayTape } from './tape.js';
import { regimeAllows } from '../core/desk-regime.js';
import { tapeCanLift } from '../core/desk-tape.js';
import { styleOf } from '../core/scalp.js';
import { liveFresh, LIVE_STYLES } from './live-intent.js';
import { unionHeld } from './live.js';
import { stampEntries } from './outlook.js';

/** Strategies one shard call may evaluate: about what the 12-strategy cap asked of it, so 32 stay as light a call (CPU is
 *  counted per call). At most 4 symbol groups x 4 packs = 16 calls a minute, half of what one run may make. */
export const PACK = 8;
/** This minute's calls: [group, strategies, held]. Up to PACK due strategies go as one call a group, as before; more go out in
 *  packs of one timeframe beside the other (each timeframe's bars are then read by as few calls as possible). Held
 *  positions go with the first pack only, so an exit is looked at once. */
export function packsOf(groups, rows, held, session) {
  const on = rows.filter((row) => entryDue(session, row.spec.timeframe));
  if (on.length <= PACK) return groups.map((group) => [group, rows, held]);
  // The ones that read a volume baseline side by side: it is one Alpaca read a symbol, once a day (200 requests a minute allowed).
  const keyOf = ({ spec }) => spec.timeframe + (usesDaySetup(spec) ? '0' : '1');
  const sorted = [...on].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0)), packs = [];
  for (let i = 0; i < sorted.length; i += PACK) packs.push(sorted.slice(i, i + PACK));
  return groups.flatMap((group) => packs.map((pack, i) => [group, pack, i ? [] : held]));
}
const PREOPEN = new Set([562, 567]);   // 9:22 and 9:27

/** 2027-01-02: the daily and weekly strategies look for entries in one minute, 9:31 ET. When that minute's cycle failed (Alpaca
 *  or the data did not answer, or a stop was still being confirmed), the day's daily entries were lost. The cycle notes the
 *  session's first checkpoint once its entries went through (lib/paper-cycle.js); until it is there, they are looked at
 *  again, for EXIT_LATE_MIN minutes. One read a minute, only then. */
export async function dailyMissed(db, session, rows) {
  const m = session.minutes - session.openMin;
  if (!session.open || m < 2 || m > EXIT_LATE_MIN || !rows.some((row) => ['1d', '1w'].includes(row.spec.timeframe))) return false;
  return !(await db.prepare('SELECT 1 AS done FROM bot_session_slots WHERE day = ? AND slot = 0').bind(session.date).first());
}

export async function runPaper(env, now, inspect, execute, { broker = paperBroker(env), cache = globalThis.caches?.default, fetchFn = fetch, liveHeld = [] } = {}) {
  const clock = nyClock(now);
  // A split's new shares before the first trade (lib/splits.js): two looks, only for what was held overnight.
  if (PREOPEN.has(clock.minutes) && isTradingDay(clock.date)) {
    const rows = unionHeld(await liveIntents(env.DB).catch(() => []), liveHeld);
    return rows.some((row) => row.status === 'held') ? execute({ now, preopen: true, session: { date: clock.date, open: false } }) : { skipped: 'outside-session' };
  }
  if (!isTradingDay(clock.date) || clock.minutes < 570 || clock.minutes > 970) return { skipped: 'outside-session' };
  let session, rows, intents;
  try {
    [session, rows, intents] = await Promise.all([marketClock(broker, now, cache), stagedStrategies(env.DB), liveIntents(env.DB)]);
  } catch (error) {
    await notePaperFailure(env, now, error.message);
    return { skipped: 'market-unavailable', reason: error.message };
  }
  if (session.openMin == null || (!session.open && !session.closedForDay)) return { skipped: 'market-unavailable' };
  intents = unionHeld(intents, liveHeld);   // Batch 13: Live's open rows get their exits too (lib/live.js)
  const held = intents.filter((row) => ['held', 'closing'].includes(row.status)).map((row) => ({
    id: row.client_id, book: row.book || 'paper', sym: row.symbol, side: row.side, style: row.style, opened: row.opened || row.requested, spec: JSON.parse(row.spec),
    entry: Number(row.entry_price), stop: Number(row.stop), stop0: row.stop0 == null ? Number(row.stop) : Number(row.stop0),
    target: row.target == null ? null : Number(row.target), scaled: scaledOf(row),   // AQ7: a part taken at T1 (lib/orders.js)
    legless: !Number.isInteger(Number(row.qty)),   // 2026-12-22: a fraction has no take-profit order; its target is the bot's
  }));
  const active = rows.filter((row) => ['paper', 'active'].includes(row.stage));
  const groups = shardsFor(active, held).slice(0, 4);
  // D4: today's Desk regime (worked out once a date, lib/regime.js). A strategy whose `regimes` leave it out opens nothing
  // today; its held positions still get their exits (the shards read `held` for those). An unknown regime blocks nothing.
  const regime = await todayRegime(env, clock.date, now, { broker }).catch(() => ({ label: null }));
  // Batch 7 F8: while the Live Desk beats, it decides Day and Scalp entries on live bars (POST /trader/intent); the cron
  // keeps their exits, trails, protection and flatten, and takes their entries back the minute the Live Desk goes quiet.
  const live = await liveFresh(env, now);
  // 2026-12-09: a Day or Scalp strategy the regime leaves out stays in, and candidate() (core/live-signal.js) opens it only
  // when the session so far backs its side (core/desk-tape.js); every entry also passes its `tapes` there.
  const entryRows = active.filter((row) => (regimeAllows(row.spec, regime.label) || tapeCanLift(row.spec)) && !(live && LIVE_STYLES.includes(styleOf(row.spec))));
  // Each ticker's session is read on its own funds (SPY, QQQ, its sector fund): every fund the entry rows' tickers need, one read.
  const read = session.open ? await todayTape(env, now, session, { broker, cache, regime: regime.label, symbols: [...new Set(entryRows.flatMap((row) => row.spec.universe?.symbols || []))] }).catch(() => null) : null;
  const late = await dailyMissed(env.DB, session, active).catch(() => false);
  const entrySession = { ...session, regime: regime.label || null, tape: read ? read.tape : null, fundTapes: read ? read.fundTapes : {} };
  if (late) entrySession.daily = true;
  // The Scanner lanes (lib/scanner.js): candidates from the signal ledger, beside the shards. A failed ledger read only
  // means no lane entry this minute; it is never a data error for the rule strategies.
  let laneError = null;
  const lanes = session.open ? await scannerLanes(env.DB).catch((e) => { laneError = e.message || String(e); return []; }) : [];
  const [inspected, scanned] = await Promise.all([
    session.open ? Promise.allSettled(packsOf(groups, entryRows, held, entrySession).map(([group, pack, own]) => inspect(group, pack, now, entrySession, own))) : [],
    scannerOutcomes(env, lanes, now, entrySession, { broker, fetchFn }),
  ]);
  // 2027-01-02: a failed read is an issue (service.js step 'lanes'), not only a console line: it could last a whole morning unseen.
  laneError = scanned.error || laneError;
  if (laneError) console.warn('Helios Scanner lanes:', laneError);
  const lanesRead = laneError || (scanned.read ? null : undefined);   // null = read fine, undefined = nothing to read this minute
  const outcomes = inspected.flatMap((part) => part.status === 'fulfilled' ? part.value : []);
  const failed = inspected.find((part) => part.status === 'rejected');
  // HR6: each entry carries the fresh news on its stock and a release close ahead, so the record can say whether they matter.
  const fresh = failed ? [] : outcomes.filter((result) => !result.exit && !result.trail && !result.scale).concat(scanned.outcomes);
  const entries = await stampEntries(env.DB, fresh, now).catch(() => fresh);
  const done = await execute({ now, session: late ? { ...session, daily: true } : session, rows: [...active, ...lanes], dataError: failed ? String(failed.reason?.message || failed.reason) : null,
    outcomes: entries, exits: outcomes.filter((result) => result.exit),
    trails: failed ? [] : outcomes.filter((result) => result.trail), scales: failed ? [] : outcomes.filter((result) => result.scale) });
  return lanesRead === undefined ? done : { ...done, lanes: lanesRead };
}
