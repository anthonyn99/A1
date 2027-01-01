// Helios N3 (A1-Priv docs/TradeHub/quant/n4-03.md): the strategist's lab runs, the strategies it
// proposed that passed the Helios Gate, and "Research now" requests. D1 `quantbot`, migration 0001_lab.
//
//   GET  /lab/runs?day&session&limit    newest first (results left out unless &full=1)
//   POST /lab/runs                      one run (insert, or complete the same id)
//   GET  /strategies?stage|id           the newest version of each strategy (all stages unless asked), or of one
//   POST /strategies                    a gated spec: the Gate runs AGAIN here (clamp must change nothing, the bot
//                                       check must pass, its gate must say pass); a stored version never changes
//   POST /research/request { note, role? } ask for a run now (Control's "Research now", N6); role = which desk's Scout
//                                       (Batch 7 F3; none = the desk with the fewest live strategies, research.mjs)
//   (GET /research/request and POST /research/claim: lib/tony-ideas.js, with Tony's ideas)
import { clampSpec } from '../core/gate.js';
import { checkStrategy, specHash } from '../core/strategy.js';
import { LIMITS } from '../core/risk-book.js';
import { feedRun } from './desk-feed.js';
import { ROLES } from '../core/roles.js';
import { noteRun } from './issues.js';
import { settleRun } from './tony-ideas.js';

/** True when the reader already holds the answer `tag` names. Cloudflare compresses what it sends a browser and turns the
 *  tag into a weak one (W/"…"), so an exact match never came true there and every 304 was sent whole until 2027-01-01. */
export const sameTag = (req, tag) => String((req && req.headers && req.headers.get('if-none-match')) || '').split(',').some((x) => x.trim().replace(/^W\//, '') === tag);
export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const parse = (s, d = null) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };
const ID_RE = /^[a-z0-9][a-z0-9-]{2,39}$/, RUN_RE = /^[A-Za-z0-9_-]{6,64}$/, DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const SESSIONS = ['premarket', 'midday', 'postclose', 'invest', 'scalp', 'now', 'sweep', 'study'], OUTCOMES = ['ok', 'no-edge', 'refused', 'failed', 'running'];

function runRow(r, full) {
  return { id: r.id, session: r.session, role: r.role || null, day: r.day, model: r.model, started: r.started, ended: r.ended, outcome: r.outcome, summary: r.summary,
    trials: r.trials, usage: parse(r.usage), ...(full ? { results: parse(r.results, []) } : { count: (parse(r.results, []) || []).length }) };
}
function stratRow(r) {
  return { id: r.id, version: r.version, hash: r.hash, name: r.name, stage: r.stage, spec: parse(r.spec), gate: parse(r.gate), edits: parse(r.edits, []), report: parse(r.report), run_id: r.run_id, created: r.created, updated: r.updated };
}

export async function getRuns(env, url) {
  const day = url.searchParams.get('day'), session = url.searchParams.get('session'), full = url.searchParams.get('full') === '1';
  const limit = Math.min(Number(url.searchParams.get('limit')) || 20, 100);
  const where = [], args = [];
  if (day) { if (!DAY_RE.test(day)) return bad('day is YYYY-MM-DD'); where.push('day = ?'); args.push(day); }
  if (session) { if (!SESSIONS.includes(session)) return bad('session is ' + SESSIONS.join(', ')); where.push('session = ?'); args.push(session); }
  const q = `SELECT * FROM lab_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY started DESC LIMIT ?`;
  const { results } = await env.DB.prepare(q).bind(...args, limit).all();
  return json({ ok: true, runs: results.map((r) => runRow(r, full)) });
}

export async function postRun(env, b) {
  if (!b || !RUN_RE.test(String(b.id || ''))) return bad('a run needs an id');
  if (!SESSIONS.includes(b.session)) return bad('session is ' + SESSIONS.join(', '));
  if (!DAY_RE.test(String(b.day || ''))) return bad('day is YYYY-MM-DD');
  if (!OUTCOMES.includes(b.outcome)) return bad('outcome is ' + OUTCOMES.join(', '));
  if (b.role != null && !ROLES.includes(b.role)) return bad('role is ' + ROLES.join(', '));
  const results = JSON.stringify(Array.isArray(b.results) ? b.results.slice(0, 40) : []);
  if (results.length > 400_000) return bad('results are over 400 KB');
  await env.DB.prepare(`INSERT INTO lab_runs (id, session, day, model, started, ended, outcome, summary, results, trials, usage, role) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET role = COALESCE(excluded.role, role), ended = excluded.ended, outcome = excluded.outcome, summary = excluded.summary, results = excluded.results, trials = excluded.trials, usage = excluded.usage, model = excluded.model`)
    .bind(b.id, b.session, b.day, b.model || null, Number(b.started) || Date.now(), b.ended || null, b.outcome, String(b.summary || '').slice(0, 4000), results,
      Number.isFinite(b.trials) ? b.trials : null, b.usage ? JSON.stringify(b.usage) : null, b.role || null).run();
  // Batch 16 HR3: what the run took (Tony's ideas, a "Research now") is settled first: tested, or back in the queue.
  await settleRun(env, b).catch((e) => console.warn('Tony\'s ideas (run):', e.message));
  // Batch 5 D3: the run reports to the Desk from this same request (Scout / Quant tasks, Gate deaths to the graveyard).
  await feedRun(env, b).catch((e) => console.warn('desk feed (run):', e.message));
  // Batch 11 E3: a failed Scout run opens its desk's issue; its next finished run resolves it (lib/issues.js).
  await noteRun(env, b).catch((e) => console.warn('Helios issues (run):', e.message));
  return json({ ok: true, id: b.id });
}

export const STOPPED_FULL = 100;
export async function getStrategies(env, url) {
  const stage = url.searchParams.get('stage');
  // One strategy (2027-01-01): its window on the page used to download all of them (2 MB) for one set of rules.
  const id = url.searchParams.get('id');
  if (id) { const r = await env.DB.prepare('SELECT * FROM strategies WHERE id = ? ORDER BY version DESC LIMIT 1').bind(id).first(); return json({ ok: true, strategies: r ? [stratRow(r)] : [] }); }
  // Each strategy's newest version, none left out: a hidden page size once dropped shadow strategies (2026-12-08), and the cap of
  // 200 stopped ones would have let a run publish version 1 of an old id again, which is refused. Stopped ones past the newest
  // STOPPED_FULL come without their report, gate and edits (their id, version, hash and rules stay), so the answer stays small.
  const q = `SELECT s.* FROM strategies s JOIN (SELECT id, MAX(version) v FROM strategies GROUP BY id) m ON m.id = s.id AND m.v = s.version ${stage ? 'WHERE s.stage = ?' : ''} ORDER BY s.updated DESC`;
  const { results } = await (stage ? env.DB.prepare(q).bind(stage) : env.DB.prepare(q)).all();
  let stopped = 0;
  const rows = results.map((r) => (!['killed', 'retired'].includes(r.stage) || ++stopped <= STOPPED_FULL ? r : { ...r, report: null, gate: '{}', edits: '[]' }));
  return json({ ok: true, strategies: rows.map(stratRow) });
}

/** The Gate's second run, on receipt: the stored spec must already be inside the limits and pass the bot check. */
export function regate(spec, gate, limits = LIMITS) {
  const why = [];
  const chk = checkStrategy(spec, { bot: true });
  if (!chk.ok) why.push(...chk.errors);
  if (spec.side === 'short' && limits.shortsAllowed === false) why.push('shorts are switched off for paper trading');
  const c = clampSpec(spec, limits, {});
  const real = c.edits.filter((e) => e.field !== 'v');
  if (real.length) why.push('not inside the limits: ' + real.map((e) => `${e.field} (${e.why})`).join('; '));
  if (!gate || gate.pass !== true) why.push('its gate did not pass');
  return why;
}

export async function postStrategy(env, b, now = Date.now()) {
  if (!b || !ID_RE.test(String(b.id || '')) || !(Number.isInteger(b.version) && b.version >= 1)) return bad('a strategy needs an id and a whole version from 1');
  if (!b.spec || typeof b.spec !== 'object') return bad('a strategy needs its spec');
  if (b.spec.id !== b.id || b.spec.version !== b.version) return bad('the spec\'s id and version must match');
  const hash = specHash(b.spec);
  if (b.hash && b.hash !== hash) return bad('the hash does not match the spec');
  const { readSettings } = await import('./state.js');
  // Every new strategy starts in shadow (2026-12-05 night, Tony: "ensure all new strats are tried on shadow first before
  // moving to paper ... test anything and everything in shadow, it's Helios's playground"): no order, no slot, every
  // signal (A1-Priv tools/strat/shadow.mjs). One that failed the Helios Gate or sits outside the limits is shadowed too, so it
  // proves itself forward; paper later needs its shadow record AND the bot check inside the limits (lifecycle paperBlock).
  // Refused only when it cannot run at all.
  const runs = checkStrategy(b.spec, { bot: true, shadow: true }).errors || [];
  if (runs.length) return json({ ok: false, error: 'not a strategy Helios can run', reasons: runs }, 422);
  const gateWhy = regate(b.spec, b.gate, (await readSettings(env.DB)).settings.limits);
  const have = await env.DB.prepare('SELECT hash FROM strategies WHERE id = ? AND version = ?').bind(b.id, b.version).first();
  if (have) return have.hash === hash ? json({ ok: true, id: b.id, version: b.version, same: true }) : bad(`version ${b.version} of ${b.id} is already stored with other rules: publish version ${b.version + 1}`, 409);
  await env.DB.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, run_id, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(b.id, b.version, hash, String(b.spec.name || b.id).slice(0, 80), 'shadow', JSON.stringify(b.spec), JSON.stringify(b.gate || { pass: false, reasons: ['not gated'] }), JSON.stringify(b.edits || []),
      b.report ? JSON.stringify(b.report) : null, b.run_id || null, now, now).run();
  const why = b.why || (gateWhy.length ? `Into shadow: ${gateWhy[0]}; it can still prove itself forward` : 'Into shadow: it passed the Helios Gate; it moves to paper when its shadow record earns it');
  await env.DB.prepare('INSERT INTO strategy_life (id, version, stage, since, why, updated) VALUES (?,?,?,?,?,?) ON CONFLICT(id, version) DO NOTHING')
    .bind(b.id, b.version, 'shadow', now, String(why).slice(0, 300), now).run();
  return json({ ok: true, id: b.id, version: b.version, hash, stage: 'shadow', gate: gateWhy.length ? { pass: false, reasons: gateWhy } : { pass: true } });
}

export async function postRequest(env, b, now = Date.now()) {
  const open = await env.DB.prepare("SELECT id FROM research_requests WHERE claimed_at IS NULL AND kind = 'run' LIMIT 1").first();   // ideas queue apart (D3)
  if (open) return json({ ok: true, id: open.id, already: true });
  const role = b && b.role != null ? b.role : null;
  if (role != null && !ROLES.includes(role)) return bad('role is ' + ROLES.join(', '));
  await env.DB.prepare('INSERT INTO research_requests (at, note, role) VALUES (?, ?, ?)').bind(now, String((b && b.note) || '').slice(0, 500), role).run();
  const r = await env.DB.prepare("SELECT id FROM research_requests WHERE claimed_at IS NULL AND kind = 'run' ORDER BY id DESC LIMIT 1").first();
  return json({ ok: true, id: r.id });
}
