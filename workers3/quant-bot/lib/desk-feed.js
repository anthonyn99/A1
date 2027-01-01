// The Desk's feed (Batch 5 D3, A1-Priv docs/TradeHub/quant-desk.md): every agent reports to the board from what its job
// already sends quant-bot, so the Desk costs no extra request from the PC (rulebook 22).
//   feedRun(env, rec)      a lab run (POST /lab/runs): Scout's run (Quant's for the code-only library sweep), one board
//                          task per proposal backtested, and every Gate death into the graveyard (by family hash)
//   feedEvents(env, now)   the cron tick: bot_events since the last one read (one indexed read, nothing when idle) →
//                          Trader (entries, exits, orders), Guardian (guards, kills, promotions), Shadow (into shadow),
//                          Librarian (retired / killed → the graveyard), Reporter (the brief)
//   feedAgent(env, a)      one agent's line (Shadow after a shadow post, Trader after the decision check), at most one
//                          changed message every 15 minutes
// A feed failure is logged by the caller and never fails the request or the tick that carried it.
import { agentStmt, taskStmt, brainStmt, deskChanged, scoutOf, traderOf } from './desk.js';
import { familyHash, familyOf } from '../core/strategy.js';
import { ROLES, roleOf } from '../core/roles.js';
import { leftPaper } from './life-rules.js';

export const LABEL = { premarket: 'Pre-market', midday: 'Midday', postclose: 'Post-close', now: 'On-demand', study: 'Content study', sweep: 'Library sweep' };
export const EVENTS_KEY = 'desk:events', EVENTS_MAX = 200, FEED_GAP_MS = 15 * 60_000;
const firstLine = (s, n = 200) => String(s || '').split('\n').map((x) => x.trim()).find(Boolean)?.slice(0, n) || null;
const pf = (x) => (x == null ? 'n/a' : x === Infinity || x > 99 ? 'no losses' : Number(x).toFixed(2));

/** Batch 7: the desk each scheduled session belongs to (Day before the open, Swing at midday and after the close since
 *  2026-12-23, Invest on Saturday and Wednesday after the close, Scalp on Saturday afternoon). A run's own `role` comes
 *  first, so the midday runs from before 2026-12-23 stay Scalp's. */
export const SESSION_DESK = { premarket: 'day', midday: 'swing', postclose: 'swing', invest: 'invest', scalp: 'scalp' };
/** A result row's desk: its own, its report's, or its spec's. */
export const rowDesk = (r) => { const d = r && (r.role || (r.report && r.report.role) || (r.spec && roleOf(r.spec))); return ROLES.includes(d) ? d : null; };
/** A run's desk: the run's own `role`, else its session's, else the desk most of its proposals belong to, else Day. */
export function runDesk(rec) {
  if (ROLES.includes(rec.role)) return rec.role;
  if (SESSION_DESK[rec.session]) return SESSION_DESK[rec.session];
  const n = {};
  for (const r of Array.isArray(rec.results) ? rec.results : []) { const d = rowDesk(r); if (d) n[d] = (n[d] || 0) + 1; }
  return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || 'day';
}

/** A lab run record → the Desk batch (pure). Tony's ideas it tested have their own tasks (lib/tony-ideas.js settleRun); the
 *  backtests run for them carry his tag. */
export function runReport(rec) {
  const label = LABEL[rec.session] || rec.session, sweep = rec.session === 'sweep', desk = sweep ? null : runDesk(rec), took = sweep ? 0 : (Array.isArray(rec.ideas) ? rec.ideas : []).length;
  const agent = sweep ? 'quant' : scoutOf(desk), source = sweep ? 'library' : rec.session === 'study' ? 'content' : 'self';
  const running = rec.outcome === 'running', waiting = !running && rec.outcome === 'failed' && !!(rec.usage && (rec.usage.limited || rec.usage.resume_at));
  const status = running ? 'running' : waiting ? 'waiting' : rec.outcome === 'failed' ? 'failed' : 'ok';
  const summary = firstLine(rec.summary, 300);
  const out = { agents: [{ id: agent, status, msg: running ? `${label} run started` : summary || `${label} run: ${rec.outcome}` }], tasks: [], brain: [] };
  const taskStatus = running ? 'running' : status === 'failed' ? 'failed' : status === 'waiting' ? 'blocked' : 'done';
  out.tasks.push({ id: 'run:' + rec.id, agent, kind: sweep ? 'sweep' : rec.session === 'study' ? 'study' : 'idea', source, status: taskStatus, role: desk,
    subject: `${label} run` + (took ? `, with ${took} of your ideas` : ''), result: running ? null : summary, link: rec.id });
  // A study starts before its ideas have a desk, so its start was marked on the Day Scout (runDesk). When it ends with another
  // desk's Scout, the Day Scout is told too, or it would read "running" until its own next run (2026-12-30).
  const starter = scoutOf(runDesk({ session: rec.session, role: rec.role }));
  if (!running && !sweep && agent !== starter) out.agents.push({ id: starter, status: 'ok', msg: `${label} run finished; its ideas are the ${desk[0].toUpperCase() + desk.slice(1)} desk's` });
  if (running || sweep) return out;   // the sweep tests hundreds of library variants daily: one summary task, no graveyard
  const rows = (Array.isArray(rec.results) ? rec.results : []).filter((r) => r && 'pass' in r).slice(0, 20);
  for (const r of rows) {
    const rep = r.report || {}, nums = rep.trades != null ? `${rep.trades} trades, PF ${pf(rep.profitFactor)}` : 'no trades';
    out.tasks.push({ id: `bt:${rec.id}:${r.id}:${r.version}`.slice(0, 96), agent: 'quant', kind: 'backtest', source: r.idea ? 'tony' : source, status: r.pass ? 'done' : 'failed', role: rowDesk(r),
      subject: String(r.name || r.id).slice(0, 200), link: r.id,
      result: r.pass ? `Passed the Gate: ${nums}${r.published ? ', into shadow' : r.unchanged ? ' (already stored)' : ''}` : `Failed the Gate: ${(r.reasons || [])[0] || 'no reason given'} (${nums})` });
    if (!r.pass && /^f[0-9a-f]{8}$/.test(String(r.fhash || ''))) {
      out.brain.push({ kind: 'graveyard', hash: r.fhash, family: r.family || null, title: String(r.name || r.id), source: 'gate', desk: rowDesk(r),
        body: 'Gate: ' + (r.reasons || []).slice(0, 3).join('; '), metrics: { trades: rep.trades ?? null, pf: Number.isFinite(rep.profitFactor) ? rep.profitFactor : null,
          expectancyR: Number.isFinite(rep.expectancyR) ? rep.expectancyR : null, day: rec.day, regime: r.regime || null, id: r.id } });
    }
  }
  // D4: the Critic's verdict on each Gate pass (the run's rows carry { pass, cause }).
  const judged = rows.filter((r) => r.pass && r.critic);
  for (const r of judged) out.tasks.push({ id: `cr:${rec.id}:${r.id}:${r.version}`.slice(0, 96), agent: 'critic', kind: 'critic', source, status: 'done', link: r.id, role: rowDesk(r),
    subject: String(r.name || r.id).slice(0, 200), result: r.critic.pass ? 'Clean: every test with enough data passed' : `Flagged: ${String(r.critic.cause || '').slice(0, 300)} (still shadows; paper needs a stronger record)` });
  if (judged.length) { const fl = judged.filter((r) => !r.critic.pass).length; out.agents.push({ id: 'critic', status: 'ok', msg: `${judged.length} Gate pass${judged.length === 1 ? '' : 'es'} checked from the ${label.toLowerCase()} run: ${judged.length - fl} clean, ${fl} flagged` }); }
  if (out.brain.length) out.agents.push({ id: 'librarian', status: 'ok', msg: `Graveyard: ${out.brain.length} more from the ${label.toLowerCase()} run, so they are never tried again` });
  return out;
}

const statements = (db, b, now) => [...b.agents.map((a) => agentStmt(db, a, now, a.gapMs || 0)), ...b.tasks.map((t) => taskStmt(db, t, now)), ...b.brain.map((x) => brainStmt(db, x, now))];

export async function feedRun(env, rec, now = Date.now()) {
  const b = runReport(rec);
  const stmts = statements(env.DB, b, now);
  // Batch 7 F3: a finished run of a desk's Scout has read the hand-offs other Scouts left it (context/desk-notes.json).
  const desk = rec.outcome !== 'running' && rec.outcome !== 'failed' && ROLES.includes(rec.role) ? rec.role : null;
  if (desk) stmts.push(env.DB.prepare("UPDATE desk_tasks SET status = 'done', finished = ?, result = ? WHERE kind = 'handoff' AND status = 'queued' AND role = ? AND created < ?").bind(now, 'read by ' + rec.id, desk, Number(rec.started) || now));
  await env.DB.batch(stmts);
  deskChanged();
  return b;
}

/** The new stage of a stage event: its key is stage-<id>-<version>-<stage>-<at>. */
export const stageOfKey = (key) => { const p = String(key || '').split('-'); return p.length >= 5 ? p[p.length - 2] : null; };

/** bot_events rows → the Desk batch (pure). `specs`: Map 'id:version' → { spec, name } for every strategy the events name
 *  (the deaths' graveyard, and Batch 7: the desk whose Trader an order belongs to). */
export function eventsReport(events, { specs = new Map() } = {}) {
  const out = { agents: [], tasks: [], brain: [] }, last = new Map();
  for (const e of events) {
    const who = e.strategy ? ` (${e.strategy})` : '', size = e.qty != null ? ` ${e.qty}` : '', px = e.price != null ? ` at $${Number(e.price).toFixed(2)}` : '';
    const sp = e.strategy ? (specs.get(e.strategy + ':' + e.version) || {}).spec : null, desk = sp ? roleOf(sp) : null;
    let t = null;
    if (e.kind === 'entry' || e.kind === 'exit' || e.kind === 'order' || e.kind === 'refused') {
      t = { agent: traderOf(desk), kind: 'order', status: e.kind === 'refused' ? 'failed' : 'done',
        subject: `${e.kind === 'entry' ? 'Entered' : e.kind === 'exit' ? 'Exited' : e.kind === 'refused' ? 'Refused' : 'Order'} ${e.side || ''}${size} ${e.symbol || ''}${px}${who}`.replace(/\s+/g, ' ').trim() };
    } else if (e.kind === 'guard' || e.kind === 'kill') {
      t = { agent: 'guardian', kind: 'review', status: e.kind === 'kill' ? 'failed' : 'done', subject: e.kind === 'kill' ? 'Kill switch' : `${/^(hand-)?lock-/.test(e.event_key || '') ? 'Lock in profit' : 'Guard'}${e.symbol ? ' ' + e.symbol : ''}${who}` };
    } else if (e.kind === 'brief') {
      t = { agent: 'reporter', kind: 'brief', status: 'done', subject: `Daily brief for ${e.day}` };
    } else if (e.kind === 'stage') {
      const stage = stageOfKey(e.event_key), name = (specs.get(e.strategy + ':' + e.version) || {}).name || e.strategy;
      if (stage === 'shadow') t = { agent: 'shadow', kind: 'shadow', status: 'done', subject: leftPaper(stage, e.why) ? `${name} off paper, back in shadow` : `${name} into shadow` };
      else if (stage === 'paper' || stage === 'active') t = { agent: 'guardian', kind: 'review', status: 'done', subject: `${name} promoted to ${stage}` };
      else if (stage === 'paused') t = { agent: 'guardian', kind: 'review', status: 'blocked', subject: `${name} paused` };
      else if (stage === 'killed' || stage === 'retired') {
        t = { agent: 'librarian', kind: 'lesson', status: 'done', subject: `${name} ${stage}` };
        const s = specs.get(e.strategy + ':' + e.version);
        // A newer version taking over is not a death (lib/lifecycle.js words it both ways), so its family may still be tried.
        if (s && s.spec && !/^(Superseded|Replaced) by version/i.test(String(e.why || ''))) {
          out.brain.push({ kind: 'graveyard', hash: familyHash(s.spec), family: familyOf(s.spec), title: name, source: /shadow/i.test(e.why || '') ? 'shadow' : 'paper', desk: roleOf(s.spec),
            body: `${stage === 'killed' ? 'Killed' : 'Retired'}: ${String(e.why || '').slice(0, 400)}`, metrics: { day: e.day, id: e.strategy, version: e.version } });
        }
      }
    }
    if (!t) continue;
    t = { id: 'ev:' + e.id, created: e.ts, result: String(e.why || '').slice(0, 600) || null, role: desk, ...t };
    out.tasks.push(t);
    last.set(t.agent, t);
  }
  for (const [agent, t] of last) out.agents.push({ id: agent, status: t.status === 'failed' && agent === 'guardian' ? 'failed' : 'ok', msg: t.subject });
  return out;
}

export async function feedEvents(env, now = Date.now()) {
  const db = env.DB;
  const cur = await db.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(EVENTS_KEY).first();
  let from = cur ? Number(cur.v) : null;
  if (from == null) { const m = await db.prepare('SELECT MAX(id) AS m FROM bot_events').first(); from = Math.max(0, Number((m && m.m) || 0) - 50); }   // first run: the last 50
  const { results } = await db.prepare('SELECT id, event_key, ts, day, kind, symbol, side, qty, price, strategy, version, why FROM bot_events WHERE id > ? ORDER BY id LIMIT ?').bind(from, EVENTS_MAX).all();
  if (!results.length) { if (!cur) await db.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(EVENTS_KEY, String(from), now).run(); return { events: 0 }; }
  // Every strategy the events name, once each (the deaths' graveyard; Batch 7: which desk's Trader an order belongs to).
  const named = [...new Map(results.filter((e) => e.strategy).map((e) => [e.strategy + ':' + e.version, e])).values()];
  const specs = new Map();
  const keys = named.map((e) => [e.strategy, Number(e.version)]);
  if (keys.length) {
    const { results: rows } = await db.prepare("SELECT s.id, s.version, s.spec, s.name FROM json_each(?) j CROSS JOIN strategies s ON s.id = json_extract(j.value, '$[0]') AND s.version = json_extract(j.value, '$[1]')").bind(JSON.stringify(keys)).all().catch(() => ({ results: [] }));
    for (const r of rows || []) { let spec = null; try { spec = JSON.parse(r.spec); } catch { /* bad row */ } specs.set(r.id + ':' + r.version, { spec, name: r.name }); }
  }
  const b = eventsReport(results, { specs });
  const st = statements(db, b, now);
  st.push(db.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(EVENTS_KEY, String(results[results.length - 1].id), now));
  await db.batch(st);
  deskChanged(b.brain.length > 0);
  return { events: results.length, tasks: b.tasks.length, graveyard: b.brain.length };
}

/** One agent's line, at most one changed message every 15 minutes (a changed status is written at once). */
export async function feedAgent(env, a, now = Date.now()) {
  await agentStmt(env.DB, a, now, FEED_GAP_MS).run();
  deskChanged(false);
}
