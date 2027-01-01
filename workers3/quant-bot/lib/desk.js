// The Desk (Batch 5 D3, A1-Priv docs/TradeHub/quant-desk.md; migration 0015; four desks since Batch 7 F2, migration
// 0019): Helios as a team of seventeen agents, each with one job, all reporting to one board and sharing one brain.
//   POST /desk/batch { agents?: [{ id, status, msg? }], tasks?: [{ id, agent, kind, subject, source?, status, result?, link?, role? }],
//                      brain?: [{ kind, hash, title, family?, body?, metrics?, source? }] }   one call per job run
//   GET  /desk                         the agents (with done today / open, where each runs, their issues), the four desks'
//                                      numbers, the hosts' beats, the last 150 tasks, the funnel, brain counts, the issues
//   GET  /brain?kind=&q=&limit=        the brain, newest first (the Funnel's searchable graveyard; Scout's digest)
//   (Tony's ideas: lib/tony-ideas.js)
// Writes skip what did not change (an agent row whose status and message are the same is not rewritten; rulebook 22).
// GET /desk is held 30 s per isolate (its whole-table counts 5 min) and answers 304 to a matching If-None-Match, so an open tab costs little.
import { json } from './lab.js';
import { nyClock, nyMidnight } from '../core/clock.js';
import { ROLES, roleOf, scoutName, traderName } from '../core/roles.js';
import { readSettings } from './state.js';
import { lifeSettings } from './life-rules.js';
import { dayTrades, dayLocks } from './brief.js';

// Batch 7 F2 (A1-Priv docs/TradeHub/quant-roles.md): four desks (Day, Swing, Invest, Scalp), each a Scout that hunts only
// its kind of strategy and a Trader that trades only that kind (core/roles.js), plus nine agents that serve every desk (the Scanner since Batch 16 HR7).
// `desk` is the agent's desk (null for the shared ones); `job` is its one line.
const SCOUT_JOB = { day: 'Hunts intraday longs and shorts, flat by the close', swing: 'Hunts multi-day long setups', invest: 'Hunts long-horizon positions that beat SPY', scalp: 'Hunts scalps of an hour or less, both sides' };
const TRADER_JOB = { day: 'Trades the day strategies: enters, trails, flattens by the close', swing: 'Trades the swing strategies: holds for days, trails, exits on time', invest: 'Trades the invest strategies and the Scanner\'s Invest picks', scalp: 'Trades the scalps all session, both sides' };
// Batch 11 E1h: each desk its own letters (Swing and Scalp both read S before).
export const DESK_LETTER = { day: 'D', swing: 'S', invest: 'I', scalp: 'SC' };
export const AGENTS = [
  ...ROLES.map((r) => ({ id: 'scout-' + r, name: scoutName(r), letter: DESK_LETTER[r] || r[0].toUpperCase(), group: 'scouts', desk: r, role: SCOUT_JOB[r] })),
  ...ROLES.map((r) => ({ id: 'trader-' + r, name: traderName(r), letter: DESK_LETTER[r] || r[0].toUpperCase(), group: 'traders', desk: r, role: TRADER_JOB[r] })),
  { id: 'researcher', name: 'Researcher', letter: 'R', group: 'shared', desk: null, role: 'Searches the web news four times a day; confirms each fact with two outlets' },
  // Batch 11 E8 (the audit's option B: "the Desk shows a shared agent only where a process runs"): Quant, Critic and
  // Regime are names for steps inside other processes, not processes; `part` says where their work really happens.
  { id: 'quant', name: 'Quant', letter: 'Q', group: 'shared', desk: null, role: 'Turns an idea into a strategy and backtests it', part: 'Not a process of its own: the Helios Gate\'s backtests inside each Scout run, and the nightly replay, re-test and tune on your PC' },
  { id: 'critic', name: 'Critic', letter: 'C', group: 'shared', desk: null, role: 'Tries to kill every strategy that passes the Gate', part: 'Not a process of its own: the Gate\'s skeptic checks (costs, luck, look-alikes) inside each Scout run\'s backtest' },
  { id: 'regime', name: 'Regime', letter: 'M', group: 'shared', desk: null, role: 'Tags the day at the open (regime), then reads the session as it goes', part: 'Not a process of its own: a step of quant-bot\'s market tick, every few minutes in the session' },
  { id: 'shadow', name: 'Shadow', letter: 'SW', group: 'shared', desk: null, role: 'Forward-tests everything, without limits' },
  { id: 'scanner', name: 'Scanner', letter: 'SN', group: 'shared', desk: null, role: 'Scans every stock you follow every 5 minutes and hands its setups to the Traders' },
  { id: 'guardian', name: 'Guardian', letter: 'G', group: 'shared', desk: null, role: 'Guards the money: risk book, budget, kill switch' },
  { id: 'librarian', name: 'Librarian', letter: 'L', group: 'shared', desk: null, role: 'Keeps the brain: lessons and the graveyard' },
  { id: 'reporter', name: 'Reporter', letter: 'RP', group: 'shared', desk: null, role: 'Writes the brief and sends the alerts' },
];
export const GROUPS = [['scouts', 'Scouts'], ['traders', 'Traders'], ['shared', 'Shared']];
/** Brain rows by kind and source → { kind: { n, last } } (the Desk's brain totals). */
export function brainTotals(rows) {
  const out = {};
  for (const r of rows) { const o = out[r.kind] || (out[r.kind] = { n: 0, last: null }); o.n += Number(r.n) || 0; o.last = Math.max(o.last || 0, Number(r.last) || 0) || null; }
  return out;
}
/** Batch 11 E9: every channel ideas reach Helios by, grouped as acquired (from outside), generated (its own agents)
 *  and refined (learned from its own results), each with its live count: { acquired, generated, refined }, each a list
 *  of { id, name, n, note }. From the brain rows (kind, source), the funnel and one count statement (getDesk). */
export function channelsOf(brainRows, fun, c = {}) {
  const b = (kind, source = null) => brainRows.filter((r) => r.kind === kind && (source == null || (Array.isArray(source) ? source.includes(r.source) : r.source === source))).reduce((n, r) => n + (Number(r.n) || 0), 0);
  const st = (id) => (((fun && fun.stages) || []).find((x) => x.id === id) || {});
  const num = (x) => Number(x) || 0, know = num(c.know), web = num(c.web);
  const own = b('lesson', ['self', 'quant']), lessons = b('lesson');
  return {
    acquired: [
      { id: 'content', name: 'Your Content', n: Math.max(0, know - web), note: num(c.studied) + ' posts and videos studied' },
      { id: 'internet', name: 'Internet sources', n: web, note: num(c.sources) + ' sources read, ' + num(c.waiting) + ' ideas waiting for the next study' },
      { id: 'ideas', name: 'Your ideas', n: num(c.ideas), note: 'from the Desk\'s idea box' },
      { id: 'news', name: 'Web news', n: b('fact'), note: 'facts the Researcher confirmed in two outlets' },
    ],
    generated: [
      { id: 'scouts', name: 'Scout research', n: num(st('tested').n), note: num(st('tested').today) + ' ideas backtested today' },
      { id: 'handoffs', name: 'Desk hand-offs', n: num(c.handoffs), note: 'one desk\'s idea for another (last 60 days)' },
      { id: 'regime', name: 'Market readings', n: b('regime'), note: 'the Regime step\'s notes on each session' },
    ],
    refined: [
      { id: 'lessons', name: 'Lessons from its own trades', n: own, note: (lessons - own) + ' more from the Scouts\' research' },
      { id: 'graveyard', name: 'Graveyard', n: b('graveyard'), note: 'ideas that died and why, refused if tried again' },
      { id: 'shadow', name: 'Shadow records', n: num(st('shadow').n), note: 'every runnable idea forward-tested' },
      { id: 'paper', name: 'Paper trials', n: num(st('paper').n), note: 'earned by their shadow record' },
    ],
  };
}
/** The desk's Scout / Trader agent id ('scout-day', 'trader-scalp'); an unknown desk → the Day desk's. */
export const scoutOf = (role) => 'scout-' + (ROLES.includes(role) ? role : 'day');
export const traderOf = (role) => 'trader-' + (ROLES.includes(role) ? role : 'day');
const AGENT_IDS = new Set(AGENTS.map((a) => a.id));
export const AGENT_STATUS = ['idle', 'running', 'ok', 'waiting', 'failed', 'off'];
export const TASK_STATUS = ['queued', 'running', 'done', 'failed', 'blocked'];
export const TASK_KINDS = ['idea', 'backtest', 'critic', 'shadow', 'order', 'sweep', 'question', 'brief', 'study', 'retest', 'scan', 'review', 'regime', 'lesson', 'alert'];
export const SOURCES = ['self', 'tony', 'content', 'library', 'web', 'worker'];
export const BRAIN_KINDS = ['lesson', 'graveyard', 'regime', 'fact'];
/** Batch 11 E6 caps audit: the most brain rows a kind keeps (newest by last seen). Lessons and facts are the bot's memory
 *  and are never dropped; the graveyard and the market readings only grow, so they are trimmed once a day after the close
 *  (pruneBrain, from the lifecycle review), never on the 5-minute writes. A refusal (research.mjs) only needs recent deaths. */
export const BRAIN_CAP = Object.freeze({ graveyard: 3000, regime: 400 });
export async function pruneBrain(db) {
  const st = Object.entries(BRAIN_CAP).map(([kind, keep]) => db.prepare('DELETE FROM brain WHERE kind = ? AND id IN (SELECT id FROM brain WHERE kind = ? ORDER BY at DESC LIMIT -1 OFFSET ?)').bind(kind, kind, keep));
  const res = await db.batch(st);
  return res.reduce((n, r) => n + (Number(r.meta?.changes) || 0), 0);
}
const TASK_ID = /^[\w:.\-]{1,96}$/, HASH = /^[\w:.\-]{4,96}$/;
const MAX = { agents: AGENTS.length, tasks: 60, brain: 60 };
export const KEEP_TASK_MS = 60 * 86_400_000, DESK_TTL_MS = 30_000, TASKS_SHOWN = 150, ISSUE_DAYS = 30, ISSUES_SHOWN = 60;
// An issue as the Desk shows it (lib/issues.js rows): confirmed = failed at least twice in a row.
const issueOut = (r) => ({ id: r.id, job: r.k, agent: r.agent, desk: r.desk, severity: r.severity, title: r.title, detail: r.detail, opened: r.opened, seen: r.seen, hits: r.hits,
  resolved: r.resolved, resolution: r.resolution, confirmed: r.hits >= 2 });

const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const parse = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };

let held = null;   // { at, etag, body }: this isolate's last GET /desk
let counted = null;   // { at, day, brain, fun, chan }: the counts that read whole tables (funnel, brain, channels), kept 5 min
export const COUNTS_TTL_MS = 5 * 60_000;
export const dropDeskCache = () => { held = null; counted = null; };

/** Every reason a batch is refused, in words, or null. */
export function checkBatch(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'a batch is an object';
  for (const k of ['agents', 'tasks', 'brain']) {
    if (b[k] != null && !Array.isArray(b[k])) return `${k} is a list`;
    if ((b[k] || []).length > MAX[k]) return `at most ${MAX[k]} ${k} in one batch`;
  }
  for (const a of b.agents || []) {
    if (!a || !AGENT_IDS.has(a.id)) return `an agent is one of ${[...AGENT_IDS].join(', ')}`;
    if (!AGENT_STATUS.includes(a.status)) return `an agent's status is ${AGENT_STATUS.join(', ')}`;
  }
  for (const t of b.tasks || []) {
    if (!t || !TASK_ID.test(String(t.id || ''))) return 'a task needs an id (letters, digits, : . - _; up to 96)';
    if (!AGENT_IDS.has(t.agent)) return `task ${t.id}: the agent is one of ${[...AGENT_IDS].join(', ')}`;
    if (!TASK_KINDS.includes(t.kind)) return `task ${t.id}: the kind is ${TASK_KINDS.join(', ')}`;
    if (!TASK_STATUS.includes(t.status)) return `task ${t.id}: the status is ${TASK_STATUS.join(', ')}`;
    if (!text(t.subject, 200)) return `task ${t.id}: a subject is needed`;
    if (t.source != null && !SOURCES.includes(t.source)) return `task ${t.id}: the source is ${SOURCES.join(', ')}`;
    if (t.role != null && !ROLES.includes(t.role)) return `task ${t.id}: the desk is ${ROLES.join(', ')}`;
  }
  for (const x of b.brain || []) {
    if (!x || !BRAIN_KINDS.includes(x.kind)) return `a brain entry's kind is ${BRAIN_KINDS.join(', ')}`;
    if (!HASH.test(String(x.hash || ''))) return 'a brain entry needs a hash (4 to 96 letters, digits, : . - _)';
    if (!text(x.title, 200)) return 'a brain entry needs a title';
    if (x.desk != null && !ROLES.includes(x.desk)) return `a brain entry's desk is ${ROLES.join(', ')}`;   // Batch 11 E6
  }
  return null;
}

/** An agent's row. Only a changed status, or a changed message once `gapMs` has passed since the last write, is written
 *  (a job that reports "ok, nothing new" again costs no row); last_run alone refreshes every 30 minutes. */
export function agentStmt(db, a, now, gapMs = 0) {
  return db.prepare('INSERT INTO desk_agents (id, status, last_run, last_msg, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET ' +
    'status = excluded.status, last_run = excluded.last_run, last_msg = excluded.last_msg, updated = excluded.updated ' +
    'WHERE desk_agents.status IS NOT excluded.status OR (desk_agents.last_msg IS NOT excluded.last_msg AND excluded.updated - desk_agents.updated >= ?) ' +
    'OR excluded.last_run - desk_agents.last_run > 1800000')
    .bind(a.id, a.status, now, text(a.msg, 300), now, gapMs);
}
/** A board task: running → done updates the one row (created kept, finished stamped once). */
export function taskStmt(db, t, now) {
  const fin = t.status === 'done' || t.status === 'failed' ? now : null;
  return db.prepare('INSERT INTO desk_tasks (id, agent, kind, subject, source, status, created, finished, result, link, role) VALUES (?,?,?,?,?,?,?,?,?,?,?) ' +
    'ON CONFLICT(id) DO UPDATE SET status = excluded.status, subject = excluded.subject, finished = COALESCE(desk_tasks.finished, excluded.finished), ' +
    'result = COALESCE(excluded.result, desk_tasks.result), link = COALESCE(excluded.link, desk_tasks.link), role = COALESCE(excluded.role, desk_tasks.role) ' +
    'WHERE desk_tasks.status IS NOT excluded.status OR desk_tasks.result IS NOT COALESCE(excluded.result, desk_tasks.result)')
    .bind(t.id, t.agent, t.kind, text(t.subject, 200), t.source || null, t.status, t.created || now, fin, text(t.result, 600), text(t.link, 300), ROLES.includes(t.role) ? t.role : null);
}
/** A brain entry: a repeat (the same kind and hash) bumps the count and takes the newest words and numbers. */
export function brainStmt(db, x, now) {
  // Batch 11 E6: the desk it belongs to (migration 0024; null = every desk).
  return db.prepare('INSERT INTO brain (id, kind, family, hash, title, body, metrics, source, desk, count, first_at, at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?) ' +
    'ON CONFLICT(id) DO UPDATE SET count = brain.count + 1, title = excluded.title, body = COALESCE(excluded.body, brain.body), ' +
    'metrics = COALESCE(excluded.metrics, brain.metrics), source = COALESCE(excluded.source, brain.source), family = COALESCE(excluded.family, brain.family), desk = COALESCE(excluded.desk, brain.desk), at = excluded.at')
    .bind(`${x.kind}:${x.hash}`, x.kind, text(x.family, 40), x.hash, text(x.title, 200), text(x.body, 2000),
      x.metrics && typeof x.metrics === 'object' ? JSON.stringify(x.metrics).slice(0, 2000) : null, text(x.source, 40), ROLES.includes(x.desk) ? x.desk : null, now, now);
}
/** A checked batch → its statements (with the old-task prune when tasks are written). */
export function batchStatements(db, b, now) {
  const st = [...(b.agents || []).map((a) => agentStmt(db, a, now, a.gapMs || 0)), ...(b.tasks || []).map((t) => taskStmt(db, t, now)), ...(b.brain || []).map((x) => brainStmt(db, x, now))];
  if ((b.tasks || []).length) st.push(db.prepare('DELETE FROM desk_tasks WHERE created < ?').bind(now - KEEP_TASK_MS));
  return st;
}
/** Written by the feed (lib/desk-feed.js): the next GET /desk reads fresh. */
export const deskChanged = (counts = true) => { held = null; if (counts) counted = null; };   // counts false: only an agent's line or an order moved

/** One job run's report: agents, tasks and brain entries in one D1 batch. Nothing to write → no write. */
export async function postBatch(env, b, now = Date.now()) {
  const why = checkBatch(b);
  if (why) return bad(why);
  const st = batchStatements(env.DB, b, now);
  if (!st.length) return json({ ok: true, wrote: 0 });
  await env.DB.batch(st);
  deskChanged((b.brain || []).length > 0);
  return json({ ok: true, wrote: st.length });
}

/** The research funnel (the Scanner's paper lanes are not research and are left out): tested (backtests run), passed (strategies whose stored Gate
 *  passed; one that failed it may still run in shadow), flagged (by the Critic), shadow, paper, active, dead (killed or retired, plus the
 *  graveyard's ideas that never became a strategy: a stopped one has a graveyard row too, counted once), each with today's change (New York date). Batch 7 F10: each
 *  stage also carries `by` {day, swing, invest, scalp} (a strategy's desk is roleOf its spec, a run's its `role`; a run
 *  from before the desks, and a graveyard row, has none), and `died` says who ended the graveyard's ideas, by source. */
export async function funnel(db, now = Date.now()) {
  const day = nyClock(now).date, start = nyMidnight(day);
  const [tested, stages, dead] = await Promise.all([
    db.prepare('SELECT role, COALESCE(SUM(trials), 0) AS n, COALESCE(SUM(CASE WHEN day = ? THEN trials ELSE 0 END), 0) AS today FROM lab_runs GROUP BY role').bind(day).all(),
    db.prepare("SELECT stage, json_extract(spec, '$.style') AS style, json_extract(spec, '$.horizon') AS horizon, COUNT(*) AS n, SUM(CASE WHEN updated >= ? THEN 1 ELSE 0 END) AS moved, SUM(CASE WHEN json_extract(gate, '$.pass') = 1 THEN 1 ELSE 0 END) AS passed, SUM(CASE WHEN json_extract(gate, '$.pass') = 1 AND created >= ? THEN 1 ELSE 0 END) AS made, SUM(CASE WHEN gate LIKE '%\"critic\":{\"pass\":false%' THEN 1 ELSE 0 END) AS flagged, SUM(CASE WHEN gate LIKE '%\"critic\":{\"pass\":false%' AND updated >= ? THEN 1 ELSE 0 END) AS flaggedToday FROM strategies WHERE COALESCE(json_extract(spec, '$.source'), '') <> 'scanner' GROUP BY stage, style, horizon").bind(start, start, start).all(),
    db.prepare("SELECT source, COUNT(*) AS n, SUM(at >= ?) AS today, SUM(NOT own) AS idea, SUM(at >= ? AND NOT own) AS ideaToday FROM " +
      "(SELECT b.source, b.at, EXISTS (SELECT 1 FROM strategies s WHERE s.id = CASE WHEN json_valid(b.metrics) THEN json_extract(b.metrics, '$.id') END) AS own FROM brain b WHERE b.kind = 'graveyard') GROUP BY source").bind(start, start).all(),
  ]);
  const zero = () => Object.fromEntries(ROLES.map((r) => [r, 0]));
  const stage = () => ({ n: 0, today: 0, by: zero() });
  const add = (x, role, n, today) => { x.n += n; x.today += today; if (role && x.by[role] != null) x.by[role] += n; };
  const t = stage(), passed = stage(), fl = stage(), sh = stage(), pa = stage(), ac = stage(), de = stage();
  for (const r of tested.results || []) add(t, r.role, Number(r.n || 0), Number(r.today || 0));
  for (const r of stages.results || []) {
    const role = roleOf({ style: r.style, horizon: r.horizon }), n = Number(r.n || 0), moved = Number(r.moved || 0);
    add(passed, role, Number(r.passed || 0), Number(r.made || 0));
    add(fl, role, Number(r.flagged || 0), Number(r.flaggedToday || 0));
    const into = r.stage === 'shadow' || r.stage === 'gated' ? sh : r.stage === 'paper' ? pa : r.stage === 'active' ? ac : r.stage === 'killed' || r.stage === 'retired' ? de : null;
    if (into) add(into, role, n, moved);
  }
  const died = (dead.results || []).map((r) => ({ source: r.source || 'other', n: Number(r.n || 0), today: Number(r.today || 0) })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  for (const r of dead.results || []) add(de, null, Number(r.idea || 0), Number(r.ideaToday || 0));
  const row = (id, label, x) => ({ id, label, ...x });
  return {
    day,
    stages: [row('tested', 'Tested', t), row('passed', 'Passed the Gate', passed), row('flagged', 'Flagged by Critic', fl), row('shadow', 'In shadow', sh),
      row('paper', 'On paper', pa), row('active', 'Active', ac), row('dead', 'Dead', de)],
    died,
  };
}

// Batch 7 F9: where each agent runs. A Scout (and the Quant, Critic and Librarian, which work inside its runs) runs on the
// Oracle VM once the `scout` job is cut over and the VM beats; the Researcher follows `web`, Shadow `shadow`, the Scanner `scan`; the Day and
// Scalp Traders run on the Live Desk while it beats (else quant-bot's cron); the rest are quant-bot's own crons.
export const VM_FRESH_MS = 20 * 60_000, LIVE_FRESH_MS = 3 * 60_000;
const JOB_OF = { researcher: 'web', quant: 'scout', critic: 'scout', librarian: 'scout', shadow: 'shadow', scanner: 'scan' };
/** An agent → 'vm' | 'pc' | 'live' | 'bot', from the cut-over list and the hosts' last beats. */
export function hostOfAgent(a, { cutover = [], beats = {} } = {}, now = Date.now()) {
  const vm = beats.vm && now - beats.vm.at <= VM_FRESH_MS, live = beats.live && now - beats.live.at <= LIVE_FRESH_MS;
  const job = a.group === 'scouts' ? 'scout' : JOB_OF[a.id];
  if (job) return vm && cutover.includes(job) ? 'vm' : 'pc';
  if (a.group === 'traders' && (a.desk === 'day' || a.desk === 'scalp') && live) return 'live';
  return 'bot';
}
/** The four desks' numbers: strategies holding a slot (paper, active or paused, each id once however many versions it has,
 *  as lib/lifecycle.js counts them), the slots, how many shadow, today's closed P&L. `over`: slots already taken past the
 *  cap (strategies on paper before Tony lowered it, or before desks had slots); none of them is cut, but no new one joins
 *  that desk until it is back under its slots. Scanner lanes hold no slot. (Batch 10, Tony 2026-12-10: "Live 6 of 3".) */
const HOLDS_SLOT = ['paper', 'active', 'paused'];
export function deskNumbers(strategies, slots, trades, { locked = [], closed = [] } = {}) {
  const role = new Map(), out = Object.fromEntries(ROLES.map((r) => [r, { id: r, live: 0, slots: Number(slots[r]) || 0, shadow: 0, pnl: 0, trades: 0, over: 0 }]));
  const holding = Object.fromEntries(ROLES.map((r) => [r, new Set()])), shadowing = Object.fromEntries(ROLES.map((r) => [r, new Set()]));
  for (const s of strategies) {
    let spec = null; try { spec = JSON.parse(s.spec); } catch { continue; }
    const r = roleOf(spec);
    role.set(s.id, r);
    if (!r || !out[r] || spec.source === 'scanner') continue;
    if (HOLDS_SLOT.includes(s.stage)) holding[r].add(s.id);
    else if (s.stage === 'shadow' || s.stage === 'gated') shadowing[r].add(s.id);
  }
  for (const r of ROLES) { out[r].live = holding[r].size; out[r].shadow = [...shadowing[r]].filter((id) => !holding[r].has(id)).length; out[r].over = Math.max(0, out[r].live - out[r].slots); }
  for (const t of trades) { const r = role.get(t.strategy); if (r && out[r]) { out[r].pnl = Math.round((out[r].pnl + t.pnl) * 100) / 100; out[r].trades++; } }
  // A profit Tony locked in today is today's; a trade that closed today adds only what came after its locks (lib/brief.js).
  const bank = (l, sgn) => { const r = role.get(l.strategy); if (r && out[r]) { out[r].pnl = Math.round((out[r].pnl + sgn * l.banked) * 100) / 100; if (sgn > 0) out[r].locked = (out[r].locked || 0) + 1; } };
  for (const l of locked) bank(l, 1);
  for (const l of closed) bank(l, -1);
  return ROLES.map((r) => out[r]);
}

async function etagOf(s) {
  const b = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
  return '"' + [...new Uint8Array(b)].slice(0, 10).map((x) => x.toString(16).padStart(2, '0')).join('') + '"';
}

/** The counts that read whole tables (the brain by kind and source, the funnel, the idea channels), at most every 5 minutes: they move a few times a day. */
async function deskCounts(db, now) {
  const day = nyClock(now).date;
  if (counted && counted.day === day && now >= counted.at && now - counted.at < COUNTS_TTL_MS) return counted;
  const [brain, fun, chan] = await Promise.all([
    db.prepare('SELECT kind, source, COUNT(*) AS n, MAX(at) AS last FROM brain GROUP BY kind, source').all(),   // E9: by source too (the channels)
    funnel(db, now),
    // Batch 11 E9: the idea channels' other counts, one statement (lib/desk.js channelsOf).
    db.prepare("SELECT (SELECT COUNT(*) FROM bot_knowledge) AS know, (SELECT COUNT(*) FROM bot_knowledge WHERE tags LIKE '%web%') AS web, (SELECT COUNT(*) FROM bot_content_studied) AS studied, " +
      "(SELECT COUNT(*) FROM bot_sources) AS sources, (SELECT COALESCE(SUM(queued), 0) FROM bot_sources) AS waiting, (SELECT COUNT(*) FROM research_requests WHERE kind = 'idea') AS ideas, " +
      "(SELECT COUNT(*) FROM desk_tasks WHERE kind = 'handoff') AS handoffs").first().catch(() => null),
  ]);
  return (counted = { at: now, day, brain, fun, chan });
}

export async function getDesk(req, env, now = Date.now()) {
  if (!held || now - held.at > DESK_TTL_MS) {
    const db = env.DB, start = nyMidnight(nyClock(now).date);
    const [agents, tasks, counts, { brain, fun, chan }, strats, meta, settings, trades, locks, iss] = await Promise.all([
      db.prepare('SELECT id, status, last_run, last_msg FROM desk_agents').all(),
      db.prepare('SELECT id, agent, kind, subject, source, status, created, finished, result, link, role FROM desk_tasks ORDER BY created DESC LIMIT ?').bind(TASKS_SHOWN).all(),
      db.prepare("SELECT agent, SUM(CASE WHEN status = 'done' AND finished >= ? THEN 1 ELSE 0 END) AS done, SUM(CASE WHEN status IN ('queued','running') THEN 1 ELSE 0 END) AS open FROM desk_tasks WHERE created >= ? OR status IN ('queued','running') GROUP BY agent").bind(start, start - 7 * 86_400_000).all(),
      deskCounts(db, now),
      db.prepare("SELECT id, stage, spec FROM strategies WHERE stage IN ('shadow','gated','paper','active','paused')").all(),
      db.prepare("SELECT k, v, at FROM bot_meta WHERE k >= 'host' AND k < 'hosu'").all(),
      readSettings(db),
      dayTrades(db, start, start + 86_400_000),
      dayLocks(db, start, start + 86_400_000),
      // Batch 11 E3/E4: the issues open now and those resolved in the last 30 days (lib/issues.js), for the rooms and agents.
      db.prepare('SELECT id, k, agent, desk, severity, title, detail, opened, seen, hits, resolved, resolution FROM issues WHERE resolved IS NULL OR resolved >= ? ORDER BY COALESCE(resolved, seen) DESC LIMIT ?')
        .bind(now - ISSUE_DAYS * 86_400_000, ISSUES_SHOWN).all().catch(() => ({ results: [] })),
    ]);
    // A strategy stopped today still traded today: its desk's P&L needs its spec too (deskNumbers counts it in no slot).
    const known = new Set((strats.results || []).map((x) => x.id)), gone = [...new Set([...trades, ...((locks && locks.locked) || []), ...((locks && locks.closed) || [])].map((t) => t.strategy))].filter((id) => id && !known.has(id)).slice(0, 50);
    const stopped = gone.length ? (await db.prepare(`SELECT id, stage, spec FROM strategies WHERE id IN (${gone.map(() => '?').join(',')})`).bind(...gone).all()).results || [] : [];
    const beats = {};
    let cutover = [];
    for (const r of meta.results || []) {
      if (r.k === 'hosts:cutover') cutover = parse(r.v) || [];
      else if (r.k.startsWith('host:')) beats[r.k.slice(5)] = { at: Number(r.at), ...(parse(r.v) || {}) };
    }
    const hosts = { cutover: Array.isArray(cutover) ? cutover : [], beats };
    const row = new Map((agents.results || []).map((r) => [r.id, r])), cnt = new Map((counts.results || []).map((r) => [r.agent, r]));
    const issues = (iss.results || []).map(issueOut), byAgent = new Map();
    for (const x of issues) { const c = byAgent.get(x.agent) || { open: 0, resolved: 0 }; c[x.resolved == null ? 'open' : 'resolved']++; byAgent.set(x.agent, c); }
    const made = {
      ok: true, groups: GROUPS.map(([id, label]) => ({ id, label })),
      agents: AGENTS.map((a) => {
        const r = row.get(a.id) || {}, c = cnt.get(a.id) || {};
        return { ...a, status: r.status || 'idle', lastRun: r.last_run || null, lastMsg: r.last_msg || null, done: Number(c.done || 0), open: Number(c.open || 0), host: hostOfAgent(a, hosts, now),
          issues: byAgent.get(a.id) || { open: 0, resolved: 0 } };
      }),
      desks: deskNumbers([...stopped, ...(strats.results || [])], lifeSettings(settings.settings.lifecycle).slots, trades, locks),
      hosts,
      tasks: (tasks.results || []).map((t) => ({ ...t })),
      funnel: fun,
      brain: brainTotals(brain.results || []),
      channels: channelsOf(brain.results || [], fun, chan || {}),
      issues: { open: issues.filter((x) => x.resolved == null), recent: issues.filter((x) => x.resolved != null), days: ISSUE_DAYS },
    };
    // The tag is of the facts alone: with the clock in it no two polls matched, and every one sent the whole desk again.
    held = { at: now, body: JSON.stringify({ ...made, at: now }), etag: await etagOf(JSON.stringify(made)) };
  }
  const hdr = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', etag: held.etag };
  if (req && req.headers && req.headers.get('if-none-match') === held.etag) return new Response(null, { status: 304, headers: hdr });
  return new Response(held.body, { status: 200, headers: hdr });
}

/** The brain, newest first: ?kind=graveyard&q=breakout&limit=50 (the Funnel's searchable graveyard, Scout's digest). */
export async function getBrain(env, url) {
  const kind = url.searchParams.get('kind'), q = text(url.searchParams.get('q'), 60), limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  if (kind != null && !BRAIN_KINDS.includes(kind)) return bad(`kind is ${BRAIN_KINDS.join(', ')}`);
  const where = [], args = [];
  if (kind) { where.push('kind = ?'); args.push(kind); }
  if (q) { where.push('(title LIKE ? OR body LIKE ? OR family LIKE ?)'); const like = `%${q.replace(/[%_]/g, '')}%`; args.push(like, like, like); }
  const { results } = await env.DB.prepare(`SELECT * FROM brain ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC LIMIT ?`).bind(...args, limit).all();
  return json({ ok: true, items: (results || []).map((r) => ({ id: r.id, kind: r.kind, family: r.family, hash: r.hash, title: r.title, body: r.body, metrics: parse(r.metrics), source: r.source, desk: r.desk || null, count: r.count, firstAt: r.first_at, at: r.at })) });
}

/** Batch 7 F3 (B9, teamwork): a Scout's idea for another desk, a Board task for that desk's Scout, read in its next run
 *  (no research request, so it never spends a Claude run of its own). { from, role, text, run } → { ok, id }. */
export async function postHandoff(env, b, now = Date.now()) {
  const note = text(b && b.text, 300);
  if (!note || note.length < 8) return bad('a hand-off is 8 to 300 characters');
  if (!ROLES.includes(b.role) || !ROLES.includes(b.from) || b.role === b.from) return bad(`from and role are two different desks: ${ROLES.join(', ')}`);
  const run = String(b.run || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64), id = 'ho:' + (run || now) + ':' + String(Number(b.i) || 0);
  await env.DB.prepare("INSERT INTO desk_tasks (id, agent, kind, subject, source, status, created, role) VALUES (?, ?, 'handoff', ?, ?, 'queued', ?, ?) ON CONFLICT(id) DO NOTHING")
    .bind(id, scoutOf(b.role), note, scoutOf(b.from), now, b.role).run();
  deskChanged();
  return json({ ok: true, id });
}
