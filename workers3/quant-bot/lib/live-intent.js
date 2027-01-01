// The Live Desk's decisions (Batch 7 F8; A1-Priv docs/TradeHub/quant-roles.md). The Day and Scalp Traders watch every
// ticker's live bars on the Oracle VM (A1-Priv tools/strat/live-desk.mjs) and evaluate their strategies on each closed bar
// with the bot's own code (core/live-signal.js). They DECIDE there; quant-bot still PLACES: an intent comes here and goes
// through the same serial execution cycle as the cron (lib/paper-cycle.js: one risk book, one order path, one journal).
//
//   POST /trader/intent { outcomes: [candidate], exits: [{ id, why }], trails: [{ id, stop, why }] }
//
// Nothing the VM sends is trusted beyond the market facts it saw: each candidate must name a Day or Scalp strategy that is
// on paper now, at its current version, trading that symbol on its own side, with a bar that just closed; the strategy's
// own fields (caps, window, flatten time, risk) are taken from quant-bot's row, never from the request.
// Batch 13: what paper takes from here goes to the Live book too, for the strategies on it (lib/live.js liveInput),
// after paper, on its own execution object; a failure there never reaches paper's answer.
// While the Live Desk beats (bot_meta host:live under 3 minutes old), the cron stops evaluating Day and Scalp entries
// (lib/paper-tick.js) and keeps everything else (protection, flatten, exits, the kill switch); when it goes quiet, the
// cron evaluates them again by itself.
import { json } from './lab.js';
import { paperBroker } from './alpaca.js';
import { marketClock } from './market.js';
import { liveIntents } from './orders.js';
import { stagedStrategies } from './shard.js';
import { todayRegime } from './regime.js';
import { regimeAllows } from '../core/desk-regime.js';
import { usesForecast } from '../core/market-forecast.js';
import { usesEarnings } from '../core/earnings-facts.js';
import { readMarketContext, reportsFrom } from './context.js';
import { leanNow } from './forecasts.js';
import { stampEntries } from './outlook.js';
import { tapeCanLift } from '../core/desk-tape.js';
import { styleOf } from '../core/scalp.js';
import { BAR_MINUTES, DAILY_BAND, riskPctOf } from '../core/live-signal.js';
import { liveInput, liveOn, liveRoster, unionHeld } from './live.js';
import { readSettings } from './state.js';

export const LIVE_FRESH_MS = 3 * 60_000;
export const LIVE_STYLES = ['day', 'scalp'];
const MAX = 40;
const bad = (error) => json({ ok: false, error }, 400);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);

/** Is the Live Desk beating (its last beat under 3 minutes old) AND did its last minute work? An unreadable table counts as
 *  not. Audit 2026-12-22 (finding 7): a beat sent after a failed bar read, a failed intent POST or a silent stream says so
 *  (`desk.ok` false), and the cron takes Day and Scalp entries back at once; the same signal's order id is the same either
 *  way (lib/orders.js clientId), so a late VM post never doubles an entry. A beat without `desk` (an older Live Desk) counts
 *  as working, as before. */
export async function liveFresh(env, now) {
  const row = await env.DB.prepare("SELECT v, at FROM bot_meta WHERE k = 'host:live'").first().catch(() => null);
  if (!row || !(now - Number(row.at) < LIVE_FRESH_MS)) return false;
  let v = null; try { v = JSON.parse(row.v || '{}'); } catch (e) { v = null; }
  return !(v && v.desk && v.desk.ok === false);
}

/** One VM candidate → the candidate the cycle acts on, or { refuse }. `rows` = the strategies on paper now. */
export function trustedCandidate(c, rows, now) {
  if (!c || typeof c !== 'object') return { refuse: 'not an object' };
  const row = rows.find((r) => r.id === c.strategy);
  if (!row) return { refuse: `${c.strategy}: not on paper` };
  if (row.version !== c.version) return { refuse: `${c.strategy}: version ${c.version} is not the live ${row.version}` };
  const spec = row.spec, style = styleOf(spec);
  if (!LIVE_STYLES.includes(style)) return { refuse: `${c.strategy}: a ${style} strategy is the cron's (the Live Desk trades Day and Scalp)` };
  if (!spec.universe.symbols.includes(c.symbol)) return { refuse: `${c.strategy}: ${c.symbol} is not in its universe` };
  if (c.side !== spec.side) return { refuse: `${c.strategy}: side ${c.side} is not its ${spec.side}` };
  const barTime = num(c.barTime), price = num(c.price), stop = num(c.stop), target = c.target == null ? null : num(c.target);
  const width = BAR_MINUTES[spec.timeframe];
  if (!width) return { refuse: `${c.strategy}: timeframe ${spec.timeframe} is not intraday` };
  if (barTime == null || barTime > now || now - barTime > (width + 3) * 60_000) return { refuse: `${c.strategy}: the bar is not the one that just closed` };
  if (!(price > 0) || !(stop > 0) || (c.target != null && !(target > 0))) return { refuse: `${c.strategy}: prices must be positive numbers` };
  const long = spec.side !== 'short';
  if (long ? !(stop < price) : !(stop > price)) return { refuse: `${c.strategy}: the stop is on the wrong side of the price` };
  if (Math.abs(price - stop) / price > 0.2) return { refuse: `${c.strategy}: a stop over 20% away` };
  if (target != null && (long ? !(target > price) : !(target < price))) return { refuse: `${c.strategy}: the target is on the wrong side of the price` };
  // The price Helios decided at, kept so the fill is measured against it (lib/orders.js benchOf); one far from the limit is dropped.
  const signal = num(c.signal), decided = signal > 0 && Math.abs(signal - price) / price <= DAILY_BAND;
  const liquidity = c.liquidity && typeof c.liquidity === 'object' ? c.liquidity : null;
  return { symbol: c.symbol, strategy: row.id, version: row.version, stage: row.stage, side: spec.side, style,
    price, ...(decided ? { signal } : {}), stop, target, why: (text(c.why, 600) || 'Entry conditions met') + ' (Live Desk)', thesis: spec.thesis || null, barTime,
    window: spec.window, flattenBy: spec.flattenBy, maxPositions: spec.maxPositions, riskPct: riskPctOf(spec, row.conviction),
    ...(row.sizeX < 1 ? { sizeX: row.sizeX } : {}), liquidity, live: true };
}

/** POST /trader/intent. `execute` = the serial cycle (the CortexExecution Durable Object). */
export async function postIntent(env, b, { now = Date.now(), broker = paperBroker(env), cache = globalThis.caches?.default, execute = (input) => env.EXECUTION.getByName('account').cycle(input),
  executeLive = (input) => env.EXECUTION.getByName('live').liveCycle(input) } = {}) {
  if (!b || typeof b !== 'object') return bad('an intent is an object');
  const outcomes = Array.isArray(b.outcomes) ? b.outcomes : [], exits = Array.isArray(b.exits) ? b.exits : [], trails = Array.isArray(b.trails) ? b.trails : [];
  if (outcomes.length + exits.length + trails.length === 0) return bad('nothing to do');
  if (outcomes.length + exits.length + trails.length > MAX) return bad(`at most ${MAX} items`);
  const [session, rows, intents, roster] = await Promise.all([marketClock(broker, now, cache), stagedStrategies(env.DB), liveIntents(env.DB),
    liveRoster(env).catch((e) => { console.warn('Helios Live:', e.message); return null; })]);
  const live = liveOn(roster);
  if (!session.open) return json({ ok: true, skipped: 'market closed' });
  const active = rows.filter((r) => ['paper', 'active'].includes(r.stage));
  const regime = await todayRegime(env, session.date, now, { broker }).catch(() => ({ label: null }));
  // A Day or Scalp strategy the regime leaves out may still fire: the Live Desk's candidate() weighed the session so far.
  const allowed = active.filter((r) => regimeAllows(r.spec, regime.label) || tapeCanLift(r.spec));
  const refused = [], good = [];
  for (const c of outcomes) {
    const t = trustedCandidate(c, allowed, now);
    if (t.refuse) refused.push(active.some((r) => r.id === c?.strategy) && !allowed.some((r) => r.id === c?.strategy) ? `${c.strategy}: today's regime leaves it out` : t.refuse);
    else good.push(t);
  }
  // Exits and trails only for Day and Scalp positions the bot holds.
  const held = new Map(unionHeld(intents, live ? roster.intents : []).filter((r) => ['held', 'closing'].includes(r.status) && LIVE_STYLES.includes(r.style)).map((r) => [r.client_id, r]));
  const goodExits = exits.filter((x) => x && held.has(x.id)).map((x) => ({ id: x.id, exit: true, why: (text(x.why, 300) || 'Exit rule fired') + ' (Live Desk)' }));
  const goodTrails = trails.filter((x) => x && held.has(x.id) && num(x.stop) > 0).map((x) => ({ id: x.id, trail: true, stop: x.stop, why: (text(x.why, 300) || 'Trailing stop') + ' (Live Desk)' }));
  if (exits.length > goodExits.length) refused.push(`${exits.length - goodExits.length} exit(s) for positions the bot does not hold`);
  if (trails.length > goodTrails.length) refused.push(`${trails.length - goodTrails.length} trail(s) for positions the bot does not hold`);
  if (!good.length && !goodExits.length && !goodTrails.length) return json({ ok: true, acted: false, refused });
  const input = { now, session, rows: active, dataError: null, outcomes: await stampEntries(env.DB, good, now).catch(() => good), exits: goodExits, trails: goodTrails };
  const result = await execute(input);
  let mock = null;
  if (live) {
    const share = liveInput(input, roster.enrolled, undefined, { paused: (await readSettings(env.DB).catch(() => null))?.settings?.paused === true });
    if (share.outcomes.length || goodExits.length || goodTrails.length) {
      try { mock = await executeLive(share) || null; } catch (e) { mock = { skipped: 'error', reason: e.message || String(e) }; }
      if (mock?.reason) console.warn('Helios Live:', mock.reason);
    }
  }
  return json({ ok: true, acted: true, entries: good.length, exits: goodExits.length, trails: goodTrails.length, refused, result: result || null, ...(live ? { live: mock } : {}) });
}

/** GET /trader/live: what the Live Desk evaluates, the SAME rows the cron would (lib/lifecycle.js liveStrategies: newest
 *  paper/active versions, on Tony's current watchlist), kept to Day and Scalp. The regime no longer drops one here: the
 *  Live Desk passes `regime` to candidate(), which weighs it against the session so far at each bar (core/desk-tape.js).
 *  The Live Desk reads it every 15 minutes of a session. → { ok, date, regime, strategies: [{ id, version, stage, spec }] } */
export async function getLive(env, { now = Date.now(), broker = paperBroker(env) } = {}) {
  const rows = await stagedStrategies(env.DB);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(now));
  const regime = await todayRegime(env, date, now, { broker }).catch(() => ({ label: null }));
  const strategies = rows.filter((r) => ['paper', 'active'].includes(r.stage) && LIVE_STYLES.includes(styleOf(r.spec)) && (regimeAllows(r.spec, regime.label) || tapeCanLift(r.spec)))
    .map((r) => ({ id: r.id, version: r.version, stage: r.stage, spec: r.spec }));
  const er = strategies.filter((s) => usesEarnings(s.spec));   // Batch 22 HE3
  const earnings = er.length ? reportsFrom(await readMarketContext(env.CONTEXT_DB || env.DB).catch(() => ({})), [...new Set(er.flatMap((s) => s.spec.universe.symbols))], now) : null;
  return json({ ok: true, date, regime: regime.label || null, strategies, ...(earnings ? { earnings } : {}), ...(strategies.some((s) => usesForecast(s.spec)) ? { lean: await leanNow(env.DB, now) } : {}) });
}
