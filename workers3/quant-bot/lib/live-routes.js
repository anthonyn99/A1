// Batch 13 L3: Helios Live (mock)'s routes (A1-Priv docs/TradeHub/helios-live.md). Tony's key, like every quant-bot route.
//
//   GET  /live            the live book for the Helios tab: set up or not, its caps, its state, the week, the enrolled
//                         strategies, and the Ready list (read when the tab opens; nothing polls it)
//   GET  /live/trades     the live book's trades, as GET /trades (Helios ▸ Journal ▸ Live (mock)), with what it holds now
//   GET  /live/today      the live book's journal of one day, as GET /today
//   POST /live/enroll     Go live (mock): { strategy, version, confirm: true, by: 'tony' }. Only an ACTIVE strategy
//                         (its paper trial passed), from any desk, whose readiness checklist passes; a Scanner lane has
//                         no checklist (no backtest or shadow twin), so its trial is its pass. Starts at a quarter size.
//                         Only Tony's button sends it: Iris cannot press it (data-iris-skip, iris/screen.js), and nothing
//                         in Helios, the bot or the healer calls it.
//   POST /live/demote     back to paper: { strategy, version, confirm: true }; its open positions keep their stops and exits
//   POST /live/resume     after the live kill switch or a drawdown halt, once the book is flat: { confirm: true }
import { json } from './lab.js';
import { DEFAULTS, getToday, logEvent, readBotState, readSettings } from './state.js';
import { getLifecycle, getTrades } from './lifecycle.js';
import { weekOf } from './live-guard.js';
import { LIVE_CAPS, LIVE_LABEL, LIVE_STYLES_DEFAULT, LIVE_WEEKLY_LOSS_PCT, cappedDb, liveConfigured, liveHost } from './live.js';
import { ALPACA_PAPER } from './alpaca.js';

export const FIRST_STEP = 0.25;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** May this strategy go to Live (mock)? → null (yes) or the reason, in words. */
export function notReady(s, styles = LIVE_STYLES_DEFAULT) {
  if (!s) return 'There is no such strategy';
  if (s.stage !== 'active') return `${s.name || s.id} is on ${s.stage}: only an active strategy can go to ${LIVE_LABEL}`;
  if (!styles.includes(s.style)) return `${s.name || s.id} is a ${s.style || 'unknown'} strategy: ${LIVE_LABEL} takes ${styles.join(', ')} only`;
  if (s.source === 'scanner' && !s.readiness) return null;   // a Scanner lane: judged by its paper trial alone (lib/lifecycle.js isLane)
  if (!s.readiness || s.readiness.ready !== true) return `${s.name || s.id} has not passed its readiness checklist`;
  return null;
}

async function strategiesOf(env) {
  const body = await (await getLifecycle({ DB: env.DB })).json();
  return body.strategies || [];
}

/** Audit 2026-12-22 (finding 15): ONE status for the Live (mock) book, the same words for the tab, the alerts and Iris:
 *  whether it may open trades now and, when not, the first reason, each fact with its source and age. Pure. */
export function liveStatus({ configured, settings, state, week, enrolledLive, now }) {
  if (!configured) return { canTrade: false, blocking: LIVE_LABEL + ' is not set up', facts: [] };
  const age = (at) => (Number.isFinite(at) && at > 0 ? Math.round((now - at) / 1000) : null);
  const snap = state || {};
  const facts = [
    { k: 'mode', v: settings.mode, src: 'Live (mock) settings' },
    { k: 'paused', v: !!settings.paused, src: 'Live (mock) settings' },
    { k: 'halted', v: snap.halted || null, src: 'book state' },
    { k: 'killPending', v: !!snap.killPending, src: 'book state', ...(snap.killReport ? { checkedAt: snap.killReport.checkedAt || snap.killReport.at || null } : {}) },
    { k: 'weekHit', v: !!week?.hit, src: 'live_week', since: week?.at ?? null },
    { k: 'enrolled', v: enrolledLive, src: 'live_enroll (active set)' },
    { k: 'lastCheck', v: snap.lastCheck || null, src: 'last broker reconciliation', ageS: age(snap.lastCheck) },
  ];
  const blocking = settings.mode !== 'paper' ? `${LIVE_LABEL} is off` : snap.killPending ? 'The kill switch has not finished closing everything (recheck it)'
    : snap.halted ? `${LIVE_LABEL} is stopped: ${snap.halted}` : week?.hit ? "This week's loss passed the weekly limit" : settings.paused ? `${LIVE_LABEL} is paused`
    : !enrolledLive ? 'No strategy is enrolled' : null;
  return { canTrade: !blocking, blocking, facts };
}

export async function getLiveBook(env, { now = Date.now(), strategies: given = null } = {}) {
  const strategies = given || await strategiesOf(env);
  // Finding 16: a Scanner lane goes on its paper trial alone; that is said, not shown as a passed checklist.
  const ready = strategies.filter((s) => !notReady(s)).map((s) => ({ id: s.id, version: s.version, name: s.name, style: s.style, score: s.readiness ? s.readiness.score : null,
    basis: s.readiness ? 'readiness checklist' : 'Scanner paper trial (no readiness checklist: no backtest or shadow twin)' }));
  const base = { ok: true, label: LIVE_LABEL, configured: liveConfigured(env), caps: LIVE_CAPS, weeklyLossPct: LIVE_WEEKLY_LOSS_PCT, styles: LIVE_STYLES_DEFAULT, firstStep: FIRST_STEP };
  if (!base.configured) return json({ ...base, ready, enrolled: [], state: null, week: null, events: [], review: null, host: 'paper', status: liveStatus({ configured: false }) });
  const db = env.LIVE_DB, week = weekOf(now);
  const [settings, state, rows] = await Promise.all([
    readSettings(cappedDb(db)), readBotState(db),
    db.batch([
      // Finding 15: the whole active set, then the newest history (demotions could push an active row out of one list of 40).
      db.prepare("SELECT strategy, version, status, step, enrolled, stepped, why, updated FROM live_enroll WHERE status = 'live' UNION " +
        'SELECT * FROM (SELECT strategy, version, status, step, enrolled, stepped, why, updated FROM live_enroll ORDER BY updated DESC LIMIT 40) ORDER BY updated DESC'),
      db.prepare('SELECT week, equity, hit, at FROM live_week WHERE week = ?').bind(week),
      db.prepare('SELECT ts, kind, symbol, side, qty, price, strategy, version, why FROM bot_events ORDER BY ts DESC LIMIT 30'),
      db.prepare('SELECT day, at, body FROM live_review ORDER BY day DESC LIMIT 1'),   // L4/L5: the last review (each strategy against its paper twin)
    ]),
  ]);
  const [enrolled, weeks, events, reviews] = rows.map((r) => r.results || []);
  let review = null;
  try { review = reviews[0] ? { day: reviews[0].day, at: reviews[0].at, ...JSON.parse(reviews[0].body) } : null; } catch (e) { review = null; }
  const live = new Set(enrolled.filter((r) => r.status === 'live').map((r) => r.strategy + ':' + r.version));
  const status = liveStatus({ configured: true, settings: settings.settings, state, week: weeks[0] || null, enrolledLive: live.size, now });
  return json({ ...base, host: liveHost() === ALPACA_PAPER ? 'paper' : 'real', mode: settings.settings.mode, status,
    limits: settings.settings.limits, state, week: weeks[0] || null, enrolled, review,
    ready: ready.filter((s) => !live.has(s.id + ':' + s.version)), events });
}

/** The live book's trades in GET /trades' own shape; `status` carries the last prices of what it holds. */
export async function getLiveTrades(env, url) {
  if (!liveConfigured(env)) return json({ ok: true, configured: false, trades: [], status: null });
  const db = env.LIVE_DB;
  const [r, st] = await Promise.all([getTrades({ DB: db }, url), readBotState(db)]);
  return json({ ...(await r.json()), configured: true, status: { positions: st.positions || [], lastCheck: st.lastCheck } });
}

/** The live book's events of one day in GET /today's own shape (its ETag too); no read at all until the book is set up. */
export async function getLiveToday(req, env, url) {
  if (!liveConfigured(env)) return json({ ok: true, configured: false, events: [] });
  return getToday(req, { DB: env.LIVE_DB }, url);
}

const bad = (error, status = 400) => json({ ok: false, error }, status);
function target(body) {
  if (!body || body.confirm !== true) return { error: 'Confirm first' };
  if (!ID.test(String(body.strategy || '')) || !Number.isInteger(body.version) || body.version < 1) return { error: 'Name the strategy and its version' };
  return { id: body.strategy, version: body.version };
}

export async function postEnroll(env, body, { now = Date.now(), strategies = null } = {}) {
  const t = target(body);
  if (t.error) return bad(t.error);
  if (body.by !== 'tony') return bad('Only Tony sends a strategy to ' + LIVE_LABEL, 403);
  if (!liveConfigured(env)) return bad(LIVE_LABEL + ' is not set up yet (its Alpaca account)', 409);
  const db = env.LIVE_DB, state = await readBotState(db);
  if (state.halted || state.killPending) return bad(LIVE_LABEL + ' is stopped by its kill switch; resume it first', 409);
  // Audit 2026-12-22 (finding 2): an unreadable week record refuses the enrollment (it read as "no breach" before).
  let week;
  try { week = await db.prepare('SELECT hit FROM live_week WHERE week = ?').bind(weekOf(now)).first(); }
  catch (e) { return bad(`${LIVE_LABEL}'s weekly loss record could not be read, so nothing can go live right now: ${e.message}`, 503); }
  if (week?.hit) return bad(`This week's loss passed the ${LIVE_LABEL} weekly limit; a strategy can go live again next week`, 409);
  const s = (strategies || await strategiesOf(env)).find((x) => x.id === t.id && x.version === t.version);
  const why = notReady(s);
  if (why) return bad(why, 409);
  const has = await db.prepare("SELECT status FROM live_enroll WHERE strategy = ? AND version = ?").bind(t.id, t.version).first();
  if (has?.status === 'live') return bad(`${s.name || s.id} is already on ${LIVE_LABEL}`, 409);
  const said = `Tony sent ${s.name || s.id} v${t.version} to ${LIVE_LABEL} at a quarter of its size`;
  const steps = [
    db.prepare("INSERT INTO live_enroll (strategy, version, status, step, enrolled, author, stepped, why, updated) VALUES (?, ?, 'live', ?, ?, 'tony', ?, ?, ?) " +
      "ON CONFLICT (strategy, version) DO UPDATE SET status = 'live', step = excluded.step, enrolled = excluded.enrolled, stepped = excluded.stepped, why = excluded.why, updated = excluded.updated")
      .bind(t.id, t.version, FIRST_STEP, now, now, said, now),
  ];
  // The book's own settings, once: paper mode on the live account, its limits at the ceilings.
  if (!(await db.prepare('SELECT 1 AS x FROM bot_settings LIMIT 1').first())) {
    steps.push(db.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (1, ?, ?, ?, ?)')
      .bind(now, 'tony', 'The first Go live (mock)', JSON.stringify({ ...DEFAULTS, mode: 'paper', paused: false, limits: LIVE_CAPS })));
  }
  await db.batch(steps);
  await logEvent(db, { key: 'live-enroll-' + t.id + '-' + t.version + '-' + now, ts: now, kind: 'stage', strategy: t.id, version: t.version, why: said });
  return json({ ok: true, strategy: t.id, version: t.version, step: FIRST_STEP, said });
}

export async function postDemote(env, body, { now = Date.now() } = {}) {
  const t = target(body);
  if (t.error) return bad(t.error);
  if (!liveConfigured(env)) return bad(LIVE_LABEL + ' is not set up yet', 409);
  const db = env.LIVE_DB, said = `Tony sent ${t.id} v${t.version} back to paper; its open ${LIVE_LABEL} positions keep their stops and exits`;
  const r = await db.prepare("UPDATE live_enroll SET status = 'demoted', why = ?, updated = ? WHERE strategy = ? AND version = ? AND status = 'live'").bind(said, now, t.id, t.version).run();
  if (!r.meta.changes) return bad(`${t.id} v${t.version} is not on ${LIVE_LABEL}`, 404);
  await logEvent(db, { key: 'live-demote-' + t.id + '-' + t.version + '-' + now, ts: now, kind: 'stage', strategy: t.id, version: t.version, why: said });
  return json({ ok: true, said });
}

export async function postResume(env, body, { now = Date.now() } = {}) {
  if (body?.confirm !== true) return bad('Confirm first');
  if (!liveConfigured(env)) return bad(LIVE_LABEL + ' is not set up yet', 409);
  const db = env.LIVE_DB, st = await readBotState(db);
  if (!st.halted) return bad(LIVE_LABEL + ' is not stopped', 409);
  if (st.killPending) return bad('The kill switch has not finished closing everything; try again once the book is flat', 409);
  // Any stop clears (the kill switch, or a drawdown halt: markRisk sets that again at once if the drawdown is still there).
  await db.prepare('UPDATE bot_state SET halted = NULL WHERE id = 1 AND kill_pending = 0').run();
  const said = LIVE_LABEL + ' resumed by Tony (it was stopped: ' + st.halted + ')';
  await logEvent(db, { key: 'live-resume-' + now, ts: now, kind: 'guard', why: said });
  return json({ ok: true, said });
}
