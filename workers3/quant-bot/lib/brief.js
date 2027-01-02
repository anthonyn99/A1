// N8: the daily brief (A1-Priv docs/TradeHub/quant/n4-08.md). Numbers by code at the close + 20 (16:20, 13:20 on a
// half day); Claude's review merged from the post-close strategist run (lab_runs) as soon as it lands; a plain template
// at the close + 75 (17:15) if it never does. The week's last trading day also carries the week's roll-up and the
// weekly "what I learned" review (lib/learned.js, D8b).
// Cost: one D1 read a tick from the close + 20 until the brief is ready, two writes and one Alpaca read a day.
import { nyClock, nyMidnight } from '../core/clock.js';
import { isTradingDay, addDays } from '../core/holidays.js';
import { closeOf } from './lifecycle.js';
import { readSettings, readBotState } from './state.js';
import { paperBroker } from './alpaca.js';
import { json } from './lab.js';
import { stageOf } from './outbox.js';
import { learnedWeek } from './learned.js';
import { settle, rOf, LOCKS_SQL } from './ledger.js';

export const NUMBERS_AFTER = 20, CLAUDE_DEADLINE = 75;
const r2 = (x) => Math.round(x * 100) / 100;
const money = (x) => (x < 0 ? '-$' : '$') + Math.abs(x).toFixed(2);
const pct = (x) => (x > 0 ? '+' : '') + x.toFixed(2) + '%';

/** Closed paper trades whose last fill landed in [from, to): { id, symbol, strategy, version, side, pnl, r, at }. */
export async function dayTrades(db, from, to) {
  const { results } = await db.prepare(
    "SELECT o.client_id, o.symbol, o.strategy, o.version, o.side, o.entry_price, COALESCE(o.stop0, o.stop) AS stop, " + LOCKS_SQL + ", f.side AS fside, f.qty, f.price, f.ts FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id " +
    "WHERE o.status = 'closed' AND o.client_id IN (SELECT client_id FROM bot_fills WHERE ts >= ? AND ts < ?) ORDER BY f.ts").bind(from, to).all();
  // The one ledger (lib/ledger.js): a closed trade still waiting on a closing fill is left out until its shares balance. Before
  // 2026-12-29 this counted it at once, and its opening fill alone read as the whole position lost.
  const info = new Map(results.map((r) => [r.client_id, r]));
  return [...settle(results.map((r) => ({ ...r, status: 'closed' }))).values()].filter((t) => t.final && t.at >= from && t.at < to).map((t) => {
    const r = info.get(t.id), R = rOf(t);
    return { id: t.id, symbol: r.symbol, strategy: r.strategy, version: r.version, side: t.side, pnl: r2(t.cash), r: R == null ? null : r2(R), at: t.at };
  });
}

// Lock in profit (lib/lock.js; Tony 2026-12-31: "if I locked profit in for a day, it should count that as part of that day's total
// profit"). A lock counts on the day it was made, and the day its trade closes counts only what came after, so no dollar is
// counted twice. Win rate, profit factor, best and worst stay about whole closed trades, as Helios judges them.
const LOCKS_FROM = '2026-12-29', sumOf = (xs) => r2(xs.reduce((s, x) => s + x.banked, 0));

/** The locks of [from, to) and of the trades that closed in it → { locked: [{ symbol, strategy, side, qty, sold, banked, at }],
 *  closed: [{ symbol, strategy, banked, before }] }; `before`: that lock was made on an earlier day. */
export async function dayLocks(db, from, to) {
  const { results } = await db.prepare(
    "SELECT o.client_id, o.symbol, o.strategy, o.side, o.status, o.entry_price, COALESCE(o.stop0, o.stop) AS stop, " + LOCKS_SQL + ", f.side AS fside, f.qty, f.price, f.ts FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id " +
    "WHERE json_extract(o.order_body, '$.locks') IS NOT NULL AND o.client_id IN (SELECT client_id FROM bot_fills WHERE ts >= ? AND ts < ?) ORDER BY f.ts").bind(from, to).all();
  const info = new Map(results.map((r) => [r.client_id, r])), out = { locked: [], closed: [] };
  for (const t of settle(results).values()) {
    const { symbol, strategy, side, locks } = info.get(t.id), ended = t.final && t.at >= from && t.at < to;
    for (const l of JSON.parse(locks)) {
      const at = l.soldAt ?? l.at;
      if (!Number.isFinite(l.banked)) continue;
      if (at >= from && at < to) out.locked.push({ symbol, strategy, side, qty: l.qty, sold: l.sold, banked: l.banked, at });
      if (ended) out.closed.push({ symbol, strategy, banked: l.banked, before: at < from });
    }
  }
  return out;
}

/** A brief's numbers with the day's locks counted: `locked`, `lockedPnl`, `closedLocked` (what the trades closed that day had
 *  locked in, any day), `lockedBefore` (the part from earlier days), and each strategy's money that day. */
export function countLocks(b, { locked, closed }) {
  const per = new Map((b.perStrategy || []).map((s) => [s.id, { ...s }]));
  const add = (id, x, n = 0) => { const s = per.get(id) || { id, trades: 0, wins: 0, pnl: 0 }; s.pnl = r2(s.pnl + x); if (n) s.locked = (s.locked || 0) + n; per.set(id, s); };
  for (const l of locked) add(l.strategy, l.banked, 1);
  for (const l of closed) add(l.strategy, -l.banked);
  const before = closed.filter((l) => l.before);
  return { ...b, perStrategy: [...per.values()], locked, lockedPnl: sumOf(locked), closedLocked: sumOf(closed), ...(before.length ? { lockedBefore: before.map(({ symbol, strategy, banked }) => ({ symbol, strategy, banked })) } : {}) };
}

/** A brief stored before briefs counted locks (2026-12-31), with that day's counted when it is read. The stored one is not changed. */
export async function withLocks(db, body) {
  if (!body || body.mode !== 'paper' || body.locked || body.day < LOCKS_FROM) return body;
  const from = nyMidnight(body.day), L = await dayLocks(db, from, from + 86_400_000);
  if (!L.locked.length && !L.closed.length) return body;
  const next = countLocks(body, L);
  Object.assign(next, splitPnl(next)); next.headline = headline(next);
  if (!body.claude && body.commentary) next.commentary = body.commentary.replace(body.headline, () => next.headline);
  return next;
}

/** Trades → { trades, wins, winRate, pf, grossWin, grossLoss, best, worst }. */
export function tally(trades) {
  let wins = 0, gw = 0, gl = 0, best = null, worst = null;
  for (const t of trades) {
    if (t.pnl > 0) { wins++; gw += t.pnl; } else gl += -t.pnl;
    if (!best || t.pnl > best.pnl) best = t;
    if (!worst || t.pnl < worst.pnl) worst = t;
  }
  const n = trades.length, pick = (t) => t && { symbol: t.symbol, strategy: t.strategy, side: t.side, pnl: t.pnl, r: t.r };
  return { trades: n, wins, winRate: n ? wins / n : null, pf: gl > 0 ? r2(gw / gl) : null, grossWin: r2(gw), grossLoss: r2(gl),
    best: n ? pick(best) : null, worst: n > 1 ? pick(worst) : null };
}

/** The day's stage moves (not conviction updates) and Gate edits, as { id, stage, why }. */
export async function dayChanges(db, day) {
  // Not conviction updates, not Tony's own settings saves (edit events keyed settings-<version>).
  const { results } = await db.prepare("SELECT event_key, kind, strategy, why FROM bot_events WHERE day = ? AND kind IN ('stage', 'edit') AND event_key NOT LIKE 'conviction-%' AND event_key NOT LIKE 'settings-%' ORDER BY ts, id").bind(day).all();
  return results.map((e) => ({ id: e.strategy, stage: e.kind === 'edit' ? 'edited' : stageOf(e.event_key), why: e.why }));
}

/** How many strategies stand at each running stage → { paper, active, shadow, paused }, for the brief's "Lineup" line. */
export async function stageCounts(db) {
  const { results } = await db.prepare("SELECT stage, COUNT(DISTINCT id) AS n FROM strategies WHERE stage IN ('paper', 'active', 'shadow', 'paused') GROUP BY stage").all();
  return Object.fromEntries(results.map((r) => [r.stage, Number(r.n)]));
}

/** SPY's change on `day` from Alpaca's daily bars (null when the bar is not there). */
export async function spyChange(broker, day, at) {
  try {
    const bars = (await broker.bars(['SPY'], '1d', at - 10 * 86_400_000, at)).SPY || [];
    const i = bars.findIndex((b) => nyClock(b[0]).date === day);
    if (i < 1) return null;
    return r2((bars[i][4] / bars[i - 1][4] - 1) * 100);
  } catch (e) { return null; }
}

/** The day's P&L split the way the Journal counts it: what today's closed trades made, what Tony locked in, and the rest, which is
 *  the day's move on positions still held. `pnl` is the whole account's day, so the three always add up to it; `realizedPnl` is
 *  the first two, the Journal's total for the day. (Tony 2026-12-17: the Journal said -$1.24 and the brief +$3.96, with nothing to say why.) */
export function splitPnl(b) {
  if (b.pnl == null || !Number.isFinite(b.grossWin) || !Number.isFinite(b.grossLoss)) return { closedPnl: null, heldPnl: null, realizedPnl: null };
  const closedPnl = r2(b.grossWin - b.grossLoss - (b.closedLocked || 0)), realizedPnl = r2(closedPnl + (b.lockedPnl || 0));
  return { closedPnl, heldPnl: r2(b.pnl - realizedPnl), realizedPnl };
}
const signed = (x) => (x >= 0 ? '+' : '-') + money(Math.abs(x));

/** The code-written headline. */
export function headline(b) {
  if (b.mode === 'off') return 'Helios was off today.';
  const parts = [];
  if (b.pnl != null) parts.push(`${b.pnl >= 0 ? 'Up' : 'Down'} ${money(Math.abs(b.pnl))} (${pct(b.pnlPct)})` + (b.spyPct != null ? ` vs SPY ${pct(b.spyPct)}` : ''));
  const { closedPnl, heldPnl } = splitPnl(b), held = heldPnl != null && Math.abs(heldPnl) >= 0.01;
  const before = sumOf(b.lockedBefore || []), locks = b.locked || [];
  parts.push(b.trades ? `${b.trades} trade${b.trades === 1 ? '' : 's'} closed, ${b.wins} won` + (before ? ` (${signed(closedPnl)} today, ${signed(before)} locked in before)` : held || locks.length ? ` (${signed(closedPnl)})` : '') : 'no trades closed');
  if (locks.length) parts.push(`${signed(b.lockedPnl)} locked in on ${[...new Set(locks.map((l) => l.symbol))].join(', ')}`);
  if (held) parts.push(`held positions ${signed(heldPnl)}`);
  return parts.join(' · ') + '.';
}

/** The brief's numbers for `day` (code only). */
export async function buildNumbers(env, day, at, { broker = paperBroker(env) } = {}) {
  const db = env.DB, from = nyMidnight(day), to = from + 86_400_000;
  const [{ settings }, state, trades, locks, changes, review, eq] = await Promise.all([
    readSettings(db), readBotState(db), dayTrades(db, from, to), dayLocks(db, from, to), dayChanges(db, day),
    db.prepare('SELECT body FROM bot_reviews WHERE day = ?').bind(day).first(),
    db.prepare('SELECT slot, SUM(equity) AS pnl FROM bot_equity WHERE slot >= ? AND slot < ? GROUP BY slot ORDER BY slot').bind(from, to).all(),
  ]);
  const L = settings.limits, t = tally(trades), mode = settings.mode;
  const pnl = mode === 'paper' && state.date === day && Number.isFinite(state.dayPnl) ? r2(state.dayPnl) : mode === 'paper' ? r2(trades.reduce((s, x) => s + x.pnl, 0) - sumOf(locks.closed) + sumOf(locks.locked)) : null;
  const spyPct = mode === 'paper' ? await spyChange(broker, day, at) : null;
  const pnlPct = pnl != null ? r2(pnl / L.book * 100) : null;
  const reviewed = review ? JSON.parse(review.body).strategies || [] : [];
  const per = new Map();
  for (const x of trades) {
    const k = x.strategy, s = per.get(k) || { id: k, trades: 0, wins: 0, pnl: 0 };
    s.trades++; if (x.pnl > 0) s.wins++; s.pnl = r2(s.pnl + x.pnl); per.set(k, s);
  }
  for (const s of reviewed) {
    const cur = per.get(s.id) || { id: s.id, trades: 0, wins: 0, pnl: 0 };
    per.set(s.id, { ...cur, stage: s.stage, total: { trades: s.trades, winRate: s.winRate, pf: s.pf, pnl: s.pnl }, conviction: s.conviction });
  }
  const deployedPeak = state.date === day ? Number(state.deployedPeak ?? state.deployed) || 0 : 0;
  const body = countLocks({
    day, at, mode, book: L.book, maxDeployed: L.maxDeployed, equity: state.date === day && Number.isFinite(state.equity) ? r2(state.equity) : null,
    pnl, pnlPct, spyPct, vsSpy: pnlPct != null && spyPct != null ? r2(pnlPct - spyPct) : null,
    ...t, perStrategy: [...per.values()], changes,
    deployedPeak: r2(deployedPeak), riskUsedPct: L.maxDeployed ? r2(deployedPeak / L.maxDeployed * 100) : null,
    equityLine: (eq.results || []).map((r) => [r.slot, r2(L.book + r.pnl)]),
    commentary: null, lineup: [], retired: [], claude: null, ready: false, readyAt: null,
  }, locks);
  Object.assign(body, splitPnl(body));
  body.headline = headline(body);
  return body;
}

/** The day's failed post-close tries before `until` (the run the brief uses; null = all) → { failed, at, why } or null.
 *  Tony 2026-12-07: a blocked try followed by one that worked must say so plainly in the Brief. */
export async function failedTries(db, day, until = null) {
  const { results } = await db.prepare("SELECT started, summary FROM lab_runs WHERE day = ? AND session = 'postclose' AND outcome = 'failed' AND ended IS NOT NULL" + (until ? ' AND ended <= ?' : '') + ' ORDER BY started')
    .bind(...(until ? [day, until] : [day])).all();
  if (!results || !results.length) return null;
  const last = results[results.length - 1];
  return { failed: results.length, at: results[0].started, why: String(last.summary || '').replace(/^Strategist did not run:?\s*/i, '').replace(/\s*It tries again within.*$/, '').slice(0, 200) };
}

/** When the brief stops waiting for Claude's run: 5:15 PM New York, 2:15 PM on a half day. */
const deadlineWords = (day) => { const m = (DAY_RE.test(day || '') ? closeOf(day) : 960) + CLAUDE_DEADLINE, h = Math.floor(m / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} New York time`; };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Claude's post-close run → { commentary, lineup, retired, claude }, or the template's when it failed or never came.
 *  `fails` (failedTries): the tries that failed first; with a good run the brief says it came on a later try. */
export function mergeRun(body, run, fails = null) {
  if (run && run.outcome !== 'failed' && run.summary) {
    const res = (() => { try { return JSON.parse(run.results || '[]'); } catch (e) { return []; } })();
    return { ...body, commentary: run.summary, claude: true, model: run.model || null, tries: fails ? { ...fails, okAt: run.ended || null } : null,
      lineup: res.filter((x) => x.pass).map((x) => ({ id: x.id, name: x.name || x.id })).slice(0, 12),
      retired: res.filter((x) => x.retire).map((x) => ({ id: x.retire, why: x.why })).slice(0, 6) };
  }
  const why = run && run.outcome === 'failed' ? String(run.summary || 'Strategist did not run.').replace(/^Strategist did not run:?\s*/i, '') : `no post-close run reached the bot by ${deadlineWords(body.day)} (the PC was off or Claude's limit was reached)`;
  return { ...body, claude: false, tries: fails, commentary: `Strategist did not run (${why}). ${body.headline} Approved strategies keep their current settings tomorrow.` };
}

/** A brief made from the template at 17:15 (no post-close run yet) takes in a run that finished later (the PC opened
 *  late: Tony 2026-11-30), once, when it is read. The "Brief ready" push already went out and is not sent again. */
export async function withLateRun(db, day, body) {
  if (!body || !body.ready || body.claude) return body;
  const run = await db.prepare("SELECT model, outcome, summary, results, ended FROM lab_runs WHERE day = ? AND session = 'postclose' AND ended IS NOT NULL AND outcome NOT IN ('running', 'failed') ORDER BY ended DESC LIMIT 1").bind(day).first();
  if (!run || !run.summary) return body;
  const next = { ...mergeRun(body, run, await failedTries(db, day, run.ended).catch(() => null)), late: true };
  await db.prepare('UPDATE bot_briefs SET body = ? WHERE day = ?').bind(JSON.stringify(next), day).run();
  return next;
}

/** Is `day` the last trading day of its week? */
export function lastOfWeek(day) {
  const [y, m, d] = day.split('-').map(Number), wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  for (let k = 1; wd + k <= 5; k++) if (isTradingDay(addDays(day, k))) return false;
  return true;
}

/** The week's roll-up from that week's earlier briefs and today's. */
export function rollup(bodies) {
  const w = { days: bodies.length, pnl: null, trades: 0, wins: 0, locks: 0, lockedPnl: 0, grossWin: 0, grossLoss: 0, best: null, worst: null, perStrategy: [] };
  const per = new Map();
  for (const b of bodies) {
    if (b.pnl != null) w.pnl = r2((w.pnl || 0) + b.pnl);
    w.locks += (b.locked || []).length; w.lockedPnl = r2(w.lockedPnl + (b.lockedPnl || 0));
    w.trades += b.trades || 0; w.wins += b.wins || 0; w.grossWin = r2(w.grossWin + (b.grossWin || 0)); w.grossLoss = r2(w.grossLoss + (b.grossLoss || 0));
    for (const t of [b.best, b.worst]) {
      if (!t) continue;
      if (!w.best || t.pnl > w.best.pnl) w.best = { ...t, day: b.day };
      if (!w.worst || t.pnl < w.worst.pnl) w.worst = { ...t, day: b.day };
    }
    for (const s of b.perStrategy || []) {
      const c = per.get(s.id) || { id: s.id, trades: 0, wins: 0, pnl: 0 };
      c.trades += s.trades || 0; c.wins += s.wins || 0; c.pnl = r2(c.pnl + (s.pnl || 0)); if (s.locked) c.locked = (c.locked || 0) + s.locked; per.set(s.id, c);
    }
  }
  if (w.best && w.worst && w.best === w.worst) w.worst = null;
  w.winRate = w.trades ? w.wins / w.trades : null;
  w.pf = w.grossLoss > 0 ? r2(w.grossWin / w.grossLoss) : null;
  w.perStrategy = [...per.values()].filter((s) => s.trades || s.locked);
  return w;
}

/** The cron's brief step. → 'numbers' | 'ready' | null (nothing to do). Never throws into the trading tick. */
export async function briefTick(env, at, opts = {}) {
  const db = env.DB, { date: day, minutes } = nyClock(at);
  if (!isTradingDay(day)) return null;
  const close = closeOf(day);
  if (minutes < close + NUMBERS_AFTER) return null;
  const row = await db.prepare('SELECT body FROM bot_briefs WHERE day = ?').bind(day).first();
  let body = row ? JSON.parse(row.body) : null, made = false;
  if (body && body.ready) return null;
  if (!body) { body = await buildNumbers(env, day, at, opts); made = true; }
  const run = await db.prepare("SELECT model, outcome, summary, results, ended FROM lab_runs WHERE day = ? AND session = 'postclose' AND ended IS NOT NULL AND outcome != 'running' ORDER BY ended DESC LIMIT 1").bind(day).first();
  let done = null;
  if (run && run.outcome !== 'failed') done = mergeRun(body, run, await failedTries(db, day, run.ended).catch(() => null));
  else if (minutes >= close + CLAUDE_DEADLINE) done = mergeRun(body, run, await failedTries(db, day).catch(() => null));
  if (done) {
    body = { ...done, stages: await stageCounts(db).catch(() => null), ready: true, readyAt: at };
    if (lastOfWeek(day)) {
      const monday = addDays(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));
      const { results } = await db.prepare('SELECT body FROM bot_briefs WHERE day >= ? AND day < ? ORDER BY day').bind(monday, day).all();
      body.week = { from: monday, to: day, ...rollup([...await Promise.all(results.map((r) => { const b = JSON.parse(r.body); return withLocks(db, b).catch(() => b); })), body]) };
      body.week.learned = await learnedWeek(db, monday, day).catch(() => null);
    }
  } else if (!made) return null;
  await db.prepare('INSERT INTO bot_briefs (day, at, body) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET at = excluded.at, body = excluded.body').bind(day, at, JSON.stringify(body)).run();
  return body.ready ? 'ready' : 'numbers';
}

/** GET /briefs?limit=: the history list for the card's date picker (newest first). */
export async function getBriefs({ DB }, url) {
  const limit = Math.min(60, Math.max(1, Number(url.searchParams.get('limit')) || 20));
  const { results } = await DB.prepare('SELECT day, at, body FROM bot_briefs ORDER BY day DESC LIMIT ?').bind(limit).all();
  return json({ ok: true, briefs: results.map((r) => { const b = JSON.parse(r.body); return { day: r.day, at: r.at, headline: b.headline, pnl: b.pnl, equity: b.equity ?? null, book: b.book ?? null, mode: b.mode, ready: !!b.ready, week: !!b.week }; }) });
}
