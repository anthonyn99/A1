// Batch 13: Helios Live (mock) (A1-Priv docs/TradeHub/helios-live.md). A second book that runs the same order path as
// paper (lib/paper-cycle.js) on its own Alpaca account and its own D1 (LIVE_DB, quantbot_live), for the strategies Tony
// sent there. It is a mock: the account is a second Alpaca PAPER account, started at $5,000.
//
//   liveConfigured(env)          the live D1 and the live account's keys are all there
//   liveHost()                   the trading host: Alpaca's PAPER host, always (audit 2026-12-22 finding 10: the dormant
//                                real-money branch is gone; entries, exits, reads, liquidation and recovery all use it)
//   liveBroker(env, settings)    the live account (lib/alpaca.js alpacaBroker on liveHost)
//   liveEnv(env)                 env for paperCycle: DB = the live book, CONTEXT_DB = the main book (the earnings calendar)
//   liveRoster(env)              ONE D1 batch: the enrolled strategies and the live book's open rows; null when unset
//   liveInput(input, enrolled)   the paper tick's input, kept to the enrolled strategies, each with its ramp step
//   unionHeld(paper, live)      both books' open rows, one per order id (the shards' exits)
//   liveOn(roster)               the live cycle runs only while something is enrolled or held (rulebook 20)
import { alpacaBroker, ALPACA_PAPER } from './alpaca.js';
import { styleOf } from '../core/scalp.js';
import { LIMITS } from '../core/risk-book.js';

export const LIVE_LABEL = 'Live (mock)';
/** Tony 2026-12-14 (evening): every desk; whatever passes the paper stage may go. */
export const LIVE_STYLES_DEFAULT = Object.freeze(['day', 'swing', 'invest', 'scalp']);
const OPEN = "'reserved','working','held','closing'";

export const liveConfigured = (env) => !!(env && env.LIVE_DB && env.LIVE_ALPACA_KEY && env.LIVE_ALPACA_SECRET);

/** Live (mock) is a paper account: its host is pinned here, whatever the env or its settings say. */
export const liveHost = () => ALPACA_PAPER;

/** `settings` is accepted and ignored (callers pass it), so every operation builds the same broker. */
export function liveBroker(env, settings = null, fetchFn = fetch) {
  if (!liveConfigured(env)) throw new Error('The Live (mock) Alpaca account is not configured');
  // Audit finding 10: the second book must be a second account. Its keys equal to the paper book's would trade paper's
  // account twice, so it stops here, out loud, and never falls back to another account.
  if (env.BOT_ALPACA_KEY && env.LIVE_ALPACA_KEY === env.BOT_ALPACA_KEY) throw new Error('The Live (mock) keys are the paper book\'s own; Live (mock) needs its own Alpaca paper account');
  const broker = alpacaBroker({ key: env.LIVE_ALPACA_KEY, secret: env.LIVE_ALPACA_SECRET, trade: liveHost() }, fetchFn);
  // Design §2: an account whose number does not start with PA is refused (no extra call: the cycle reads the account anyway).
  return { ...broker, account: async () => {
    const a = await broker.account();
    if (a && a.account_number != null && !String(a.account_number).startsWith('PA')) throw new Error('The Live (mock) keys are not for a paper account (its number does not start with PA)');
    return a;
  } };
}

/** L2: the live book's ceilings, held in code: its settings can only be tighter (lib/state.js readSettings applies them
 *  through cappedDb). A $5,000 book, half of it deployed at most, $1,000 a position, four positions, 0.25-0.5% risk a
 *  trade, a 2% day and an 8% drawdown, a stop on every order. Every desk shares the one deployed cap (no desk has a part of its
 *  own); shorts are day trades only, as everywhere (core/risk-book.js), and at most half of what may be deployed. */
export const LIVE_CAPS = Object.freeze({ ...LIMITS, book: 5000, maxDeployed: 2500, riskMinPct: 0.25, riskMaxPct: 0.5, maxPosition: 1000,
  maxPositions: 4, dailyLossPct: 2, drawdownPct: 8, shortsAllowed: true, maxShortExposure: 1250, stopRequired: true, dailyLossAction: 'pause',
  styleShare: Object.freeze({ day: 1, swing: 1, invest: 1, scalp: 1 }) });
/** A week's loss past this % of the book demotes every Live (mock) strategy (lib/live-guard.js). */
export const LIVE_WEEKLY_LOSS_PCT = 4;

/** A D1 handle whose settings reads are held under caps (the same statements, the same batch). */
export const cappedDb = (db, caps = LIVE_CAPS) => ({ prepare: (sql) => db.prepare(sql), batch: (list) => db.batch(list), limitCap: caps });

export const liveEnv = (env) => ({ ...env, DB: cappedDb(env.LIVE_DB), CONTEXT_DB: env.DB });

export async function liveRoster(env) {
  if (!liveConfigured(env)) return null;
  const db = env.LIVE_DB;
  const [enrolled, open] = await db.batch([
    db.prepare("SELECT strategy, version, step FROM live_enroll WHERE status = 'live'"),
    db.prepare('SELECT * FROM bot_order_intents WHERE status IN (' + OPEN + ')'),
  ]);
  return { enrolled: enrolled.results || [], intents: open.results || [] };
}

/** Paper's open rows plus the live book's, each tagged with its `book`. Audit 2026-12-22 (finding 5): a pair shares one
 *  order id but not its state (a mock fill beside a working paper entry, different entry times, stops or partial exits),
 *  so both rows stay and every exit, trail and partial exit is keyed by book + order id. The shards read each symbol's bars
 *  once however many rows hold it. */
export function unionHeld(paper, live = []) {
  return paper.map((row) => ({ ...row, book: 'paper' })).concat(live.map((row) => ({ ...row, book: 'live' })));
}

export const liveOn = (roster) => !!roster && (roster.enrolled.length > 0 || roster.intents.length > 0);

/** The live book's share of one paper tick. Exits, trails and partial exits are keyed by the shared order id, so they
 *  pass whole: the live cycle acts only on its own rows. Entries are kept to enrolled versions of an allowed style, and
 *  each carries its step (lib/orders.js paperEntries sizes by it). */
export function liveInput(input, enrolled, styles = LIVE_STYLES_DEFAULT, { paused = false } = {}) {
  const step = new Map(enrolled.map((row) => [row.strategy + ':' + row.version, Number(row.step)]));
  const style = new Map((input.rows || []).map((row) => [row.id, styleOf(row.spec || {})]));
  const outcomes = (input.outcomes || []).filter((p) => p.skip == null && step.get(p.strategy + ':' + p.version) > 0 &&
    styles.includes(p.style || style.get(p.strategy))).map((p) => ({ ...p, step: step.get(p.strategy + ':' + p.version),
      // Audit 2026-12-22 (finding 6): Helios's Pause ("no new entries") covers both books, from cron, Scanner and the Live
      // Desk alike; each entry is journaled as a stated skip, and exits, trails and stops keep working.
      ...(paused ? { skip: 'Helios is paused: no new entries on either book' } : {}) }));
  return { ...input, outcomes };
}
