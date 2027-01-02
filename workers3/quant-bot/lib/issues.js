// Batch 11 E3 (A1-Priv docs/TradeHub/cortex-evolve.md): Helios's issues history (migration 0023). An issue is a job
// that failed; it is resolved, with a line saying so, when the same job next runs fine. Fed only by results that exist
// already, so nothing polls:
//   - the PC's beat (POST /host/beat, every 5 minutes) carries each PC job's last result (`health`), read here;
//   - a Scout run's outcome (POST /lab/runs);
//   - this worker's own cron steps (service.js: watchlist, lifecycle, the trading tick, the brief, the outbox, the Desk
//     feed, the overnight guard);
//   - every STALE_EVERY minutes of the cron: whether the PC's beat has gone quiet.
// No duplicates: one open row per job (partial unique index). An issue is CONFIRMED once it failed CONFIRM_HITS times in
// a row; only confirmed issues are alerted (outbox type 'issues'), and a resolution is alerted only when its opening
// was, so a one-off blip that fixes itself on the next run is kept in the history and never pushed.
// Usage (rulebook 20): the beat reads the open rows once (a handful); the cron keeps the open keys in isolate memory
// for OPEN_TTL_MS and writes only when something changed; a repeating failure rewrites its row at most every SEEN_EVERY_MS.
import { nyClock, nyMidnight } from '../core/clock.js';
import { isTradingDay } from '../core/holidays.js';

export const CONFIRM_HITS = 2, SEEN_EVERY_MS = 5 * 60_000, OPEN_TTL_MS = 10 * 60_000;
export const STALE_EVERY = 15, STALE_MS = 40 * 60_000, STALE_FROM = 8 * 60, KEEP_MS = 90 * 86_400_000, KEEP_ROWS = 500, LIST_MAX = 200;

// Every job that can raise an issue: which Desk agent it belongs to (lib/desk.js AGENTS; null = a process of its own),
// its words, and how bad a failure is. Scout runs are 'scout-<desk>'.
export const JOBS = {
  'pc-beat': { agent: null, label: 'Tony\'s PC', severity: 'error', what: 'stopped reporting, so its jobs (shadow, scans, Scout runs) are not running' },
  scan: { agent: 'scanner', label: 'Live scan', severity: 'warn', what: 'the Scanner lanes got no signals' },
  replay: { agent: 'quant', label: 'Decision check', severity: 'warn', what: 'the day\'s decisions were not checked against the backtest' },
  shadow: { agent: 'shadow', label: 'Shadow', severity: 'error', what: 'shadow records were not brought up to date' },
  retest: { agent: 'quant', label: 'Weekly re-test', severity: 'warn', what: 'inactive strategies were not re-tested' },
  calibration: { agent: 'quant', label: 'Forecast honesty', severity: 'warn', what: 'the weekly forecast check on shadow trades did not run' },
  tune: { agent: 'quant', label: 'Tune', severity: 'warn', what: 'repeated mistakes were not tuned' },
  web: { agent: 'researcher', label: 'Web research', severity: 'warn', what: 'the news sweep did not finish' },
  knowledge: { agent: 'researcher', label: 'Knowledge pack', severity: 'warn', what: 'the Scouts\' facts pack was not rebuilt' },
  mirror: { agent: 'researcher', label: 'Report mirror', severity: 'warn', what: 'Analysis reports were not copied for the Scouts' },
  refresh: { agent: 'researcher', label: 'Refreshes', severity: 'warn', what: 'A source Helios asked to refresh could not be refreshed; it works from the older copy' },
  stats: { agent: 'researcher', label: 'Key stats', severity: 'info', what: 'Yahoo\'s key stats and analyst targets were not read by the PC; the cards keep the last copy' },   // 2026-12-31, A1-Priv tools/stats-feed.mjs
  forecasts: { agent: 'quant', label: 'Market forecasts', severity: 'warn', what: 'the day\'s forecasts (Days like today, Streaks) were not written or graded' },   // Batch 16 HR5
  outlook: { agent: 'quant', label: 'Daily outlook', severity: 'warn', what: 'the day\'s outlook was not written or graded' },   // HR6
  macro: { agent: 'researcher', label: 'Macro figures', severity: 'warn', what: 'FRED\'s yields, credit and release figures were not read; Helios works from the last ones' },   // HR11 (A1-Priv tools/macro-feed.mjs)
  open: { agent: 'quant', label: 'Morning scalps record', severity: 'warn', what: 'the morning\'s opening scalps were not recorded or reviewed (shadow only)' },   // Batch 23 (A1-Priv tools/strat/open-daily.mjs)
  books: { agent: 'guardian', label: 'Trade records', severity: 'error', what: 'Helios\'s stored trades and Alpaca\'s do not agree' },   // HR8 (lib/books.js)
  'books-live': { agent: 'guardian', label: 'Live trade records', severity: 'error', what: 'Live\'s stored trades and its Alpaca account do not agree' },   // audit 2026-12-22 finding 8
  study: { agent: 'librarian', label: 'Content study', severity: 'warn', what: 'new posts were not studied' },
  sources: { agent: 'researcher', label: 'Internet sources', severity: 'warn', what: 'the strategy sources (Quantocracy, arXiv, ...) could not be read' },   // Batch 11 E7
  watchlist: { agent: null, label: 'Watchlist', severity: 'warn', what: 'Tony\'s watchlist was not read; the last one is used' },
  lifecycle: { agent: 'guardian', label: 'Promotions and reviews', severity: 'error', what: 'strategies were not admitted or reviewed' },
  trading: { agent: null, label: 'Trading tick', severity: 'error', what: 'the paper trading tick did not run' },
  'live-review': { agent: 'guardian', label: 'Live review', severity: 'error', what: 'Live was not held against paper after the close (no ramp, no drift check)' },
  positions: { agent: 'guardian', label: 'Position check', severity: 'error', what: 'a held position could not be fully checked, so new entries wait' },   // 2027-01-02 (lib/paper-cycle.js)
  lanes: { agent: 'scanner', label: 'Scanner signals', severity: 'error', what: 'the Scanner\'s signals could not be read, so its paper trades are not opened' },   // 2027-01-02 (lib/paper-tick.js)
  live: { agent: null, label: 'Live tick', severity: 'error', what: 'the Live book was not checked this minute' },   // Batch 13 (lib/live.js)
  brief: { agent: 'reporter', label: 'Daily brief', severity: 'warn', what: 'the brief was not written' },
  outbox: { agent: 'reporter', label: 'Alerts', severity: 'error', what: 'Helios\'s alerts could not be handed to TradeHub' },
  desk: { agent: 'reporter', label: 'Desk feed', severity: 'warn', what: 'the Desk board did not get the tick\'s events' },
  'night-guard': { agent: 'guardian', label: 'Overnight guard', severity: 'error', what: 'the overnight mental stop did not run' },
  'night-guard-live': { agent: 'guardian', label: 'Live overnight guard', severity: 'error', what: 'the overnight mental stop did not run on Live' },
};
export const PC_JOBS = ['scan', 'replay', 'shadow', 'retest', 'tune', 'web', 'knowledge', 'mirror', 'study', 'sources', 'calibration', 'refresh', 'forecasts', 'outlook', 'macro', 'stats', 'open'];
const DESKS = ['day', 'swing', 'invest', 'scalp'];
const DESK_NAME = { day: 'Day', swing: 'Swing', invest: 'Invest', scalp: 'Scalp' };

/** A job key → { agent, desk, label, severity, what }; null for an unknown job. */
export function jobOf(k) {
  const m = /^scout-(day|swing|invest|scalp|run)$/.exec(k || '');
  if (m) return m[1] === 'run' ? { agent: null, desk: null, label: 'Research run', severity: 'error', what: 'the strategist did not run' }
    : { agent: 'scout-' + m[1], desk: m[1], label: DESK_NAME[m[1]] + ' Scout', severity: 'error', what: 'its research run did not run' };
  const j = JOBS[k];
  return j ? { desk: null, ...j } : null;
}
// Its own copy of lab.js json(): lab.js imports this file (Scout runs), so no import back.
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// The open issues' keys, held per isolate so the every-minute cron writes only when something changed.
let openCache = null;
/** Tests: forget the cached open keys. */
export const _forgetOpen = () => { openCache = null; };
async function openRows(db, now, fresh = false) {
  if (!fresh && openCache && now - openCache.at < OPEN_TTL_MS) return openCache.rows;
  const { results = [] } = await db.prepare('SELECT id, k, hits, seen, sent FROM issues WHERE resolved IS NULL').all();
  openCache = { at: now, rows: new Map(results.map((r) => [r.k, r])) };
  return openCache.rows;
}

/** Record that job `k` failed at `at` (`hits`: the failures in a row when the reporter counts them, else +1). → 'opened' |
 *  'seen' | 'same'. A new issue also prunes the history (90 days, KEEP_ROWS). */
export async function noteFailure(db, k, { error = '', at = Date.now(), hits = null, now = at } = {}, open = null) {
  const job = jobOf(k);
  if (!job) return 'same';
  open = open || await openRows(db, now);
  const row = open.get(k), detail = clip(error, 400) || job.what;
  if (row) {
    // A report of the same failure (the PC repeats its last result each beat until the job runs again) is not a new hit.
    const nextHits = hits != null ? Math.max(row.hits, hits) : row.hits + 1;
    if (at <= row.seen || (hits == null && at - row.seen < SEEN_EVERY_MS && row.hits >= CONFIRM_HITS)) return 'same';
    await db.prepare('UPDATE issues SET seen = ?, hits = ?, detail = ? WHERE id = ?').bind(at, nextHits, detail, row.id).run();
    open.set(k, { ...row, seen: at, hits: nextHits });
    return 'seen';
  }
  const title = `${job.label}: ${job.what}`;
  const r = await db.prepare(`INSERT INTO issues (k, agent, desk, severity, title, detail, opened, seen, hits) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(k) WHERE resolved IS NULL DO UPDATE SET seen = excluded.seen, hits = issues.hits + 1, detail = excluded.detail RETURNING id, hits`)
    .bind(k, job.agent, job.desk, job.severity, title, detail, at, at, Math.max(1, hits || 1)).first();
  open.set(k, { id: r && r.id, k, hits: (r && r.hits) || 1, seen: at, sent: 0 });
  if (r && r.hits > Math.max(1, hits || 1)) return 'seen';   // it was open already (another isolate opened it)
  await db.prepare('DELETE FROM issues WHERE resolved IS NOT NULL AND (resolved < ? OR id <= (SELECT id FROM issues ORDER BY id DESC LIMIT 1 OFFSET ?))').bind(now - KEEP_MS, KEEP_ROWS).run();
  return 'opened';
}

/** Job `k` ran fine at `at`: resolve its open issue with `resolution` → true when one was open. */
export async function noteOk(db, k, { at = Date.now(), resolution = null, now = at } = {}, open = null) {
  open = open || await openRows(db, now);
  const row = open.get(k);
  if (!row || at < row.seen) return false;
  const job = jobOf(k) || { label: k };
  await db.prepare('UPDATE issues SET resolved = ?, resolution = ?, sent = CASE sent WHEN 0 THEN 3 ELSE sent END WHERE id = ? AND resolved IS NULL')
    .bind(at, clip(resolution || `${job.label} ran fine again.`, 300), row.id).run();
  open.delete(k);
  return true;
}

/** The cron's steps, one result each ({ k: null when it ran fine | the error }) → { opened, resolved }. Writes nothing when
 *  every step ran fine and nothing was open. */
export async function noteSteps(env, results, now = Date.now()) {
  const out = { opened: [], resolved: [] };
  const fails = Object.entries(results).filter(([, e]) => e);
  let open = openCache && now - openCache.at < OPEN_TTL_MS ? openCache.rows : null;
  if (!fails.length && open && ![...open.keys()].some((k) => k in results)) return out;
  open = await openRows(env.DB, now);
  for (const [k, e] of Object.entries(results)) {
    if (e) { if ((await noteFailure(env.DB, k, { error: e, at: now }, open)) === 'opened') out.opened.push(k); }
    else if (await noteOk(env.DB, k, { at: now }, open)) out.resolved.push(k);
  }
  return out;
}

/** The PC's beat: `health` = { job: { ok, at, error?, fails } } (A1-Priv tools/strat/health.mjs), its last result of each
 *  job. A beat also resolves "the PC stopped reporting". One read of the open rows a beat; writes only on a change. */
export async function noteBeat(env, host, health, now = Date.now()) {
  if (host !== 'pc') return { opened: [], resolved: [] };
  const open = await openRows(env.DB, now, true), out = { opened: [], resolved: [] };
  if (await noteOk(env.DB, 'pc-beat', { at: now, resolution: 'Tony\'s PC is reporting again.' }, open)) out.resolved.push('pc-beat');
  for (const [k, h] of Object.entries(health && typeof health === 'object' ? health : {})) {
    if (!PC_JOBS.includes(k) || !h || !Number.isFinite(h.at) || h.at > now + 60_000) continue;
    if (h.ok === false) { if ((await noteFailure(env.DB, k, { error: h.error, at: h.at, hits: Math.max(1, Math.min(999, Number(h.fails) || 1)), now }, open)) === 'opened') out.opened.push(k); }
    else if (h.ok === true && await noteOk(env.DB, k, { at: h.at, now }, open)) out.resolved.push(k);
  }
  return out;
}

/** A Scout run ended (POST /lab/runs). A run held on Claude's limit is waiting, not failing; 'running' says nothing yet. */
export async function noteRun(env, run, now = Date.now()) {
  if (!run || run.outcome === 'running' || ['sweep', 'study'].includes(run.session)) return null;
  const k = DESKS.includes(run.role) ? 'scout-' + run.role : 'scout-run';
  if (run.outcome === 'failed') {
    if (run.usage && run.usage.limited) return null;
    return noteFailure(env.DB, k, { error: String(run.summary || '').replace(/^Strategist did not run: /, ''), at: Number(run.ended) || now, now });
  }
  const fine = { at: Number(run.ended) || now, resolution: 'Its next research run finished.', now }, ok = await noteOk(env.DB, k, fine);
  // A failure reported without its desk sits under 'scout-run'; any finished run shows the research works again.
  return (k !== 'scout-run' && await noteOk(env.DB, 'scout-run', fine)) || ok;
}

/** Every STALE_EVERY minutes of a trading day's cron: has the PC's beat gone quiet for STALE_MS? → the step's result.
 *  2027-01-02: 40 minutes, as the healer and the host table count it (it was 20), and only minutes since STALE_FROM (8 AM New
 *  York) count: a PC asleep overnight that wakes for the morning raised an alert at 6:15 AM Denver every time. One still
 *  quiet at 9 AM is told before the open. */
export async function staleBeat(env, at) {
  const { date, minutes } = nyClock(at);
  if (minutes % STALE_EVERY !== 0 || !isTradingDay(date)) return undefined;
  const row = await env.DB.prepare("SELECT at FROM bot_meta WHERE k = 'host:pc'").first();
  if (!row) return undefined;   // no PC has ever beaten: nothing to miss
  const quiet = at - Number(row.at), watched = at - Math.max(Number(row.at), nyMidnight(date) + STALE_FROM * 60_000);
  return watched >= STALE_MS ? `Its last report was ${ago(quiet)} ago.` : null;
}

/** A wait in words: "40 minutes", "1 hour", "about 9 hours", "2 days". */
export function ago(ms) {
  const min = Math.round(ms / 60_000), h = Math.round(min / 60), d = Math.round(h / 24);
  return min < 60 ? `${min} minute${min === 1 ? '' : 's'}` : min < 90 ? 'about an hour' : h < 36 ? `about ${h} hours` : `about ${d} days`;
}

/** The outbox's items: confirmed issues not alerted yet, and resolutions of ones that were. → { items, ids }. */
export async function issueItems(db) {
  const { results = [] } = await db.prepare(`SELECT id, k, agent, desk, severity, title, detail, opened, seen, hits, resolved, resolution, sent FROM issues
    WHERE sent < 2 AND ((sent = 0 AND resolved IS NULL AND hits >= ?) OR (sent = 1 AND resolved IS NOT NULL)) ORDER BY id LIMIT 30`).bind(CONFIRM_HITS).all();
  const items = results.map((r) => r.resolved == null
    ? { key: 'iss:' + r.id + ':open', type: 'issues', ts: r.seen, title: clip(`Helios issue: ${r.title}`, 140), body: clip(r.k === 'pc-beat' ? r.detail : `${r.detail || ''} (failed ${r.hits} times in a row)`, 400), route: 'cortex:issues:' + r.id }
    : { key: 'iss:' + r.id + ':fixed', type: 'issues', ts: r.resolved, title: clip(`Helios issue resolved: ${(jobOf(r.k) || { label: r.k }).label}`, 140), body: clip(r.resolution, 400), route: 'cortex:issues:' + r.id });
  return { items, rows: results };
}
/** After quant-api took the batch: mark what went out. */
export async function markSent(db, rows) {
  const open = rows.filter((r) => r.resolved == null).map((r) => r.id), fixed = rows.filter((r) => r.resolved != null).map((r) => r.id);
  if (open.length) await db.prepare(`UPDATE issues SET sent = 1 WHERE sent = 0 AND id IN (${open.map(() => '?').join(',')})`).bind(...open).run();
  if (fixed.length) await db.prepare(`UPDATE issues SET sent = 2 WHERE id IN (${fixed.map(() => '?').join(',')})`).bind(...fixed).run();
}

const rowOut = (r, pos = 0) => ({ id: r.id, job: r.k, agent: r.agent, desk: r.desk, severity: r.severity, title: r.title, detail: r.detail, opened: r.opened, seen: r.seen,
  hits: r.hits, resolved: r.resolved, resolution: r.resolution, confirmed: r.hits >= CONFIRM_HITS, alerted: r.sent === 1 || r.sent === 2,
  heal: r.heal ? { state: r.heal, at: r.heal_at, note: r.heal_note || '', until: r.heal_until || null, ref: r.heal_ref || '', pos } : null });

/* ── Self-healing (2026-12-11, A1-Priv docs/TradeHub/self-heal.md) ──
   Orca's healer on Tony's PC (ORCA app/fixer/tradehub.py) works the confirmed open issues one at a time with Claude Code
   and reports each one's place here. This file is the queue's one source of truth: its ORDER (errors first, then the
   oldest) is the order the healer takes them in, and `pos` is each waiting issue's place in that line (1 = next). */
export const HEAL_STATES = ['queued', 'waiting', 'fixing', 'applied', 'failed', 'skipped'];
const IN_LINE = new Set(['queued', 'waiting']);
/** Open rows in the healer's order → Map(id → place in line, 1-based) for the queued and waiting ones. */
export function healLine(open) {
  const line = open.filter((r) => IN_LINE.has(r.heal))
    .sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1) || a.opened - b.opened || a.id - b.id);
  return new Map(line.map((r, i) => [r.id, i + 1]));
}
/** POST /issues/heal { items: [{ id, state, note?, until?, ref? }] } → { ok, changed }. A batch (the healer sends every
 *  change of one look in one call); an item whose state, note and until are unchanged is not rewritten. */
export async function postHeal(env, body, now = Date.now()) {
  const items = Array.isArray(body && body.items) ? body.items.slice(0, 50) : [];
  if (!items.length) return json({ ok: false, error: 'items: [{ id, state }] is required' }, 400);
  for (const x of items) {
    if (!Number.isInteger(x && x.id) || !HEAL_STATES.includes(x.state)) return json({ ok: false, error: 'each item needs an id and a state (' + HEAL_STATES.join(', ') + ')' }, 400);
    if (x.until != null && !Number.isFinite(x.until)) return json({ ok: false, error: 'until must be a time (ms)' }, 400);
  }
  const stmts = items.map((x) => env.DB.prepare(`UPDATE issues SET heal = ?, heal_at = ?, heal_note = ?, heal_until = ?, heal_ref = COALESCE(?, heal_ref)
    WHERE id = ? AND NOT (heal IS ? AND IFNULL(heal_note, '') = ? AND heal_until IS ?)`)
    .bind(x.state, now, clip(x.note, 400), x.until ?? null, x.ref ? clip(x.ref, 80) : null, x.id, x.state, clip(x.note, 400), x.until ?? null));
  const res = await env.DB.batch(stmts);
  return json({ ok: true, changed: res.reduce((n, r) => n + Number((r && r.meta && r.meta.changes) || 0), 0) });
}

/** GET /issues?limit= → { ok, open, recent, byAgent: { agent|'other': { open, resolved } }, healer: { fixing, inLine } } (resolved = last 30 days;
 *  each row's `heal` is where the self-healer has it, `pos` its place in line). */
export async function getIssues(env, url, now = Date.now()) {
  const limit = Math.min(LIST_MAX, Math.max(1, Number(url && url.searchParams.get('limit')) || 100));
  const [{ results: open = [] }, { results: recent = [] }] = await Promise.all([
    env.DB.prepare('SELECT * FROM issues WHERE resolved IS NULL ORDER BY opened DESC').all(),
    env.DB.prepare('SELECT * FROM issues WHERE resolved IS NOT NULL ORDER BY resolved DESC LIMIT ?').bind(limit).all(),
  ]);
  const byAgent = {};
  const bump = (r, f) => { const a = r.agent || 'other'; (byAgent[a] = byAgent[a] || { open: 0, resolved: 0 })[f]++; };
  open.forEach((r) => bump(r, 'open'));
  recent.filter((r) => r.resolved >= now - 30 * 86_400_000).forEach((r) => bump(r, 'resolved'));
  const line = healLine(open), fixing = open.find((r) => r.heal === 'fixing');
  return json({ ok: true, open: open.map((r) => rowOut(r, line.get(r.id) || 0)), recent: recent.map((r) => rowOut(r)), byAgent, confirmHits: CONFIRM_HITS,
    healer: { fixing: fixing ? fixing.id : null, inLine: line.size } });
}
