// N8: Helios's alerts (A1-Priv docs/TradeHub/quant/n4-08.md). After each cron tick the outbox reads what is new
// since its cursor (bot_outbox): journal moves (paper entries and exits, overnight ones apart), trailed stops, promotions,
// strategies stopped, other strategy changes, guards and the kill switch, Tony's finished Desk ideas (D9b), ended
// strategist runs, a ready brief and confirmed issues opened or resolved (Batch 11 E3, lib/issues.js), and hands them to quant-api in ONE request (POST /alerts/cortex, secret
// CORTEX_SECRET on both workers). quant-api owns the switches (Control ▸ Alerts ▸ Helios), quiet hours, the bell and
// the push to Tony's devices. Nothing new = reads only; the cursor moves only after quant-api answered.
import { nyClock } from '../core/clock.js';
import { isTradingDay, nyseHalfDays } from '../core/holidays.js';
import { issueItems, markSent } from './issues.js';
import { liveConfigured } from './live.js';
import { leftPaper } from './life-rules.js';

export const QUANT_API = 'https://quant-api.av1-2.workers.dev';
export const READ_MAX = 200, RUN_LOOKBACK = 6 * 3_600_000;
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const px = (x) => (Number(x) >= 100 ? Number(x).toFixed(2) : String(Math.round(Number(x) * 10000) / 10000));

/** A stage event's key → its stage: `stage-<id>-<ver>-<stage>-<ms>` (moves) or `…-<YYYY-MM-DD>` (day verdicts of the retired shadow stage). */
export function stageOf(key) {
  if (String(key || '').startsWith('size-')) return 'size';   // D8b: a size step (lifecycle review), not a stage move
  const m = /^stage-.+-\d+-([a-z]+)-(?:\d{4}-\d{2}-\d{2}|\d+)$/.exec(key || '');
  return m ? m[1] : 'changed';
}

/** A time outside the regular session (9:30 AM to 4 PM New York, 1 PM on a half day, never on a weekend or a market
 *  holiday): pre-market, after hours, overnight. */
export function offHours(ms) {
  const c = nyClock(ms);
  return !isTradingDay(c.date) || c.minutes < 570 || c.minutes >= (nyseHalfDays(Number(c.date.slice(0, 4))).has(c.date) ? 780 : 960);
}
const PROMOTED = new Set(['paper', 'active']), STOPPED = new Set(['killed', 'retired']);

/** Lock in profit (lib/lock.js): what did not go as asked, in a title; null for any other row. It is a guard, not a trade
 *  (2027-01-02): with the Trades alerts off, a position sold and not bought back said nothing. */
const LOCK_TITLES = { sold: ['sold, not bought back', 'covered, not sold short again'], kept: ['profit not locked in'], not: ['profit not locked in'], part: ['only partly sold', 'only partly covered'], done: ['only partly bought back', 'only partly sold short again'] };
function lockTitle(e) {
  const m = /^lock-(sold|kept|not|part|done)-/.exec(String(e.event_key || '')), t = m && LOCK_TITLES[m[1]];
  return t ? `${e.symbol || ''} ${(e.side === 'short' && t[1]) || t[0]}`.trim() : null;
}

/** A journal row → an alert item, or null when it is not one Tony hears about. Each item's type is one of the
 *  switches in Control ▸ Alerts ▸ Helios (quant-api lib/cortex-alerts.js TYPES). */
export function eventItem(e) {
  if (e.kind === 'entry' || e.kind === 'exit') {
    const verb = e.kind === 'entry' ? (e.side === 'short' ? 'Short' : 'Buy') : (e.side === 'short' ? 'Cover' : 'Sell');
    const night = offHours(e.ts);   // D9b: trades outside regular hours have their own switch
    return { key: 'ev:' + e.id, type: night ? 'overnight' : 'trades', ts: e.ts, symbol: e.symbol || null,
      title: clip(`Helios${night ? ' (outside hours)' : ''}: ${verb} ${e.qty ?? ''} ${e.symbol || ''}${e.price ? ' at ' + px(e.price) : ''}`.replace(/\s+/g, ' '), 140), body: clip(e.why, 400), route: 'cortex:today:' + nyClock(e.ts).date + ':' + e.id };
  }
  if (String(e.event_key || '').startsWith('hand-')) return null;   // a stop or target Tony moved himself is his doing: no alert
  if (e.kind === 'stop-move') {   // D9b: a trailed stop (orders.js trailIntent, key trail-…); a replaced missing stop is a guard
    // A partly filled entry's stop (orders.js restoreProtection, key partial-...) is routine, and its title says so.
    const partial = String(e.event_key || '').startsWith('partial-');
    if (/^split-/.test(e.event_key || '')) return { key: 'ev:' + e.id, type: 'guards', ts: e.ts, symbol: e.symbol || null, title: clip(`Helios: ${e.symbol || ''} split, levels moved with it`, 140), body: clip(e.why, 400), route: 'cortex:today:' + nyClock(e.ts).date + ':' + e.id };
    if (!String(e.event_key || '').startsWith('trail-')) return { key: 'ev:' + e.id, type: 'guards', ts: e.ts, symbol: e.symbol || null, title: clip(`Helios: ${e.symbol || ''} ${partial ? 'partly filled, stop placed' : 'stop replaced'}`, 140), body: clip(e.why, 400), route: 'cortex:today:' + nyClock(e.ts).date + ':' + e.id };
    return { key: 'ev:' + e.id, type: 'trail', ts: e.ts, symbol: e.symbol || null,
      title: clip(`Helios: ${e.symbol || ''} stop ${e.side === 'short' ? 'lowered' : 'raised'}${e.price ? ' to ' + px(e.price) : ''}`, 140), body: clip(e.why, 400), route: 'cortex:today:' + nyClock(e.ts).date + ':' + e.id };
  }
  if (e.kind === 'stage' && String(e.event_key).startsWith('size-')) {
    return { key: 'ev:' + e.id, type: 'changes', ts: e.ts, title: clip(`Helios: ${e.strategy || 'a strategy'} ${/^Size back up/.test(e.why || '') ? 'size back up' : 'trading smaller'}`, 140), body: clip(e.why, 400), route: 'cortex:strategies' };
  }
  // Tony's own settings saves (key settings-<version>) are his doing, not a strategy change: no alert.
  if ((e.kind === 'stage' && !String(e.event_key).startsWith('conviction-')) || (e.kind === 'edit' && !String(e.event_key).startsWith('settings-'))) {
    const stage = e.kind === 'edit' ? 'edited' : stageOf(e.event_key);
    // D9b: a promotion (earned paper, kept after its trial) and a strategy stopped (retired, killed) have their own switches.
    if (PROMOTED.has(stage)) return { key: 'ev:' + e.id, type: 'promote', ts: e.ts, title: clip(`Helios: ${e.strategy || 'a strategy'} ${stage === 'paper' ? 'promoted to paper' : 'kept after its trial'}`, 140), body: clip(e.why, 400), route: 'cortex:strategies' };
    if (leftPaper(stage, e.why)) return { key: 'ev:' + e.id, type: 'stopped', ts: e.ts, title: clip(`Helios: ${e.strategy || 'a strategy'} off paper, back in shadow`, 140), body: clip(e.why, 400), route: 'cortex:strategies' };
    if (STOPPED.has(stage)) return { key: 'ev:' + e.id, type: 'stopped', ts: e.ts, title: clip(`Helios: ${e.strategy || 'a strategy'} stopped (${stage})`, 140), body: clip(e.why, 400), route: 'cortex:strategies' };
    return { key: 'ev:' + e.id, type: 'changes', ts: e.ts, title: clip(`Helios: ${e.strategy || 'a strategy'} ${stage === 'edited' ? 'edited' : '→ ' + stage}`, 140), body: clip(e.why, 400), route: 'cortex:strategies' };
  }
  if (e.kind === 'guard') {
    const lock = lockTitle(e);
    if (lock) return { key: 'ev:' + e.id, type: 'guards', ts: e.ts, symbol: e.symbol || null, title: clip('Helios: ' + lock, 140), body: clip(e.why, 400), route: 'cortex:today:' + nyClock(e.ts).date + ':' + e.id };
    const kill = String(e.event_key || '').startsWith('kill-');
    return { key: 'ev:' + e.id, type: 'guards', ts: e.ts, symbol: e.symbol || null, title: kill ? 'Helios: kill switch pressed' : clip(`Helios: ${e.symbol ? e.symbol + ' ' : ''}guard`, 140), body: clip(e.why, 400), route: 'cortex:status' };
  }
  return null;
}

/** Batch 13: a Live journal row (the live book's own D1) → an alert item. Its trades and stops read as paper's do,
 *  under "Helios Live"; Go live, back to paper and size steps are changes; a demotion by Helios itself and every
 *  guard are guards. Its own keys ('live:<id>') never meet paper's ('ev:<id>'). */
export function liveItem(e) {
  const route = 'cortex:live', key = 'live:' + e.id, k = String(e.event_key || '');
  if (e.kind === 'stage') {
    const what = k.startsWith('live-enroll-') ? 'went to Live' : k.startsWith('live-demote-') ? 'back to paper' : k.startsWith('live-auto-') ? 'back to paper (drift)' : k.startsWith('live-step-') ? 'size stepped up' : 'changed';
    return { key, type: k.startsWith('live-auto-') ? 'guards' : 'changes', ts: e.ts, title: clip('Helios Live: ' + (e.strategy || 'a strategy') + ' ' + what, 140), body: clip(e.why, 400), route };
  }
  if (e.kind === 'guard' && k.startsWith('hand-')) return null;   // his own doing (lib/lock.js)
  if (e.kind === 'guard' && lockTitle(e)) return { key, type: 'guards', ts: e.ts, symbol: e.symbol || null, title: clip('Helios Live: ' + lockTitle(e), 140), body: clip(e.why, 400), route };
  if (e.kind === 'guard') return { key, type: 'guards', ts: e.ts, symbol: e.symbol || null, title: k.startsWith('kill-') ? 'Helios Live: kill switch pressed' : clip(`Helios Live: ${e.symbol ? e.symbol + ' ' : ''}guard`, 140), body: clip(e.why, 400), route };
  const item = eventItem(e);
  return item ? { ...item, key, title: item.title.replace(/^Helios/, 'Helios Live'), route } : null;
}

/** The live book's new journal rows since its own cursor (bot_outbox in LIVE_DB); null without a live book. */
async function liveRows(env, at) {
  const ldb = env.LIVE_DB;
  if (!ldb || !liveConfigured(env)) return null;   // inert until the live account's keys are set (rulebook 20)
  const cur = await ldb.prepare('SELECT event_id, at FROM bot_outbox WHERE id = 1').first().catch(() => null);
  if (!cur) return null;
  const save = (id) => ldb.prepare('UPDATE bot_outbox SET event_id = ?, at = ? WHERE id = 1').bind(id, at).run();
  if (cur.at == null) {   // first run: learn where it is, send nothing
    const top = await ldb.prepare('SELECT MAX(id) AS id FROM bot_events').first();
    await save(top?.id || 0);
    return { rows: [], moved: false, save: async () => {} };
  }
  const { results } = await ldb.prepare('SELECT id, event_key, ts, kind, symbol, side, qty, price, strategy, why FROM bot_events WHERE id > ? ORDER BY id LIMIT ?').bind(cur.event_id, READ_MAX).all();
  const rows = results || [];
  return { rows, moved: rows.length > 0, save: () => (rows.length ? save(rows[rows.length - 1].id) : Promise.resolve()) };
}

/** Each lab run session in words (tools/strat research.mjs dueSession, sweep, study). */
export const RUN_LABEL = { premarket: 'Before the open', midday: 'Midday', postclose: 'After the close', invest: 'Invest run', scalp: 'Weekly Scalp run', now: 'Research now', sweep: 'Library sweep', study: 'Content study' };

/** An ended lab run → "research ready" (or "did not run"). */
export function runItem(r, today = null) {
  // A failed run closed late (a dead run from an earlier day, found the next time the PC ticks) is history, not news.
  if (r.outcome === 'failed' && today && r.day && r.day < today) return null;
  let res = [];
  try { res = JSON.parse(r.results || '[]'); } catch (e) {}
  const passed = res.filter((x) => x.pass).length, refused = res.filter((x) => x.pass === false).length, retired = res.filter((x) => x.retire).length;
  // 2026-12-23: a refusal whose only reason is the deflated Sharpe passed every other test (a near miss), said apart.
  const near = res.filter((x) => x.pass === false && Array.isArray(x.reasons) && x.reasons.length === 1 && /^deflated Sharpe/.test(x.reasons[0])).length;
  const when = RUN_LABEL[r.session] || 'Research run';   // Batch 11 E1h: was "Research now" for every other session
  const failed = r.outcome === 'failed';
  return { key: 'run:' + r.id, type: 'research', ts: r.ended,
    title: failed ? 'Helios: strategist did not run' : 'Helios research ready',
    body: clip(failed ? r.summary : `${when}: ${passed} passed, ${refused} refused${near ? ` (${near === refused ? (near === 1 ? 'a near miss' : 'all near misses') : near + ' near ' + (near === 1 ? 'miss' : 'misses')}: only the luck test failed)` : ''}${retired ? ', ' + retired + ' retired' : ''}${r.outcome === 'no-edge' ? ' (no edge today)' : ''}.`, 400),
    route: 'cortex:lab' };
}

/** D9b: an idea Tony gave Scout on the Desk, finished (desk_tasks kind 'idea', source 'tony'). */
export const ideaItem = (t) => ({ key: 'idea:' + t.id, type: 'idea', ts: t.finished,
  title: t.status === 'done' ? 'Helios: your idea was tested' : 'Helios: your idea could not be tested',
  body: clip(t.subject + (t.result ? ': ' + t.result : ''), 400), route: 'cortex:board' });

export const briefItem = (b) => ({ key: 'brief:' + b.day, type: 'brief', ts: b.readyAt || b.at, title: 'Helios brief ready', body: clip(b.headline, 400), route: 'cortex:brief:' + b.day });

/** GET /alerts/probe (Tony's key): a dry batch through the real path to quant-api; nothing is pushed or kept. */
export async function probeAlerts(env, { fetchFn = fetch } = {}) {
  if (!env.CORTEX_SECRET) return new Response(JSON.stringify({ ok: false, error: 'CORTEX_SECRET is not set on quant-bot' }), { status: 503, headers: { 'content-type': 'application/json' } });
  const items = [{ key: 'probe:' + Date.now(), type: 'brief', ts: Date.now(), title: 'Helios brief ready', body: 'probe', route: 'cortex:status' }];
  const r = await fetchFn((env.QUANT_API_URL || QUANT_API) + '/alerts/cortex', { method: 'POST', headers: { 'content-type': 'application/json', 'x-cortex-secret': env.CORTEX_SECRET }, body: JSON.stringify({ items, dry: true }) });
  const text = await r.text();
  return new Response(JSON.stringify({ ok: r.ok, status: r.status, quantApi: (() => { try { return JSON.parse(text); } catch (e) { return text.slice(0, 200); } })() }), { status: r.ok ? 200 : 502, headers: { 'content-type': 'application/json' } });
}

const metaOf = async (db, k) => {
  try { const r = await db.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(k).first(); return r && r.v ? JSON.parse(r.v) : null; } catch (e) { return null; }
};
const putMeta = (db, k, v, at) => Promise.resolve().then(() => (v == null ? db.prepare('DELETE FROM bot_meta WHERE k = ?').bind(k).run()
  : db.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(k, JSON.stringify(v), at).run())).catch(() => null);

/** The cron's outbox step. → { learned } | { sent, items } | { skipped } | { error }. */
export async function flushOutbox(env, at, { fetchFn = fetch } = {}) {
  const db = env.DB;
  const cur = await db.prepare('SELECT event_id, run_end, brief_day, runs_sent, at FROM bot_outbox WHERE id = 1').first();
  if (!cur) return { skipped: 'no outbox (migrations 0008, 0009)' };
  const save = (c) => db.prepare('UPDATE bot_outbox SET event_id = ?, run_end = ?, brief_day = ?, runs_sent = ?, at = ? WHERE id = 1').bind(c.event_id, c.run_end, c.brief_day, JSON.stringify(c.runs_sent), at).run();
  // Audit 2026-12-22 (finding 18): without the secret nothing can be delivered, so nothing is read and no cursor moves:
  // the alerts wait (they went past before, lost). A rate limit's Retry-After is honored the same way, with no reads.
  if (cur.at != null && !env.CORTEX_SECRET) return { skipped: 'CORTEX_SECRET is not set on quant-bot', items: 1 };
  const wait = await metaOf(db, 'outbox:retry');
  if (cur.at != null && wait && Number(wait.until) > at) return { skipped: 'quant-api asked to wait (rate limited)', items: 1, retryAt: Number(wait.until) };
  if (cur.at == null) {   // first run: learn where things are, send nothing
    const [ev, run, br] = await Promise.all([
      db.prepare('SELECT MAX(id) AS id FROM bot_events').first(), db.prepare('SELECT MAX(ended) AS e FROM lab_runs').first(), db.prepare('SELECT MAX(day) AS d FROM bot_briefs').first()]);
    await save({ event_id: ev?.id || 0, run_end: run?.e || 0, brief_day: br?.d || '', runs_sent: [] });
    return { learned: true };
  }
  let sentRuns = [];
  try { sentRuns = JSON.parse(cur.runs_sent || '[]'); } catch (e) {}
  // A run's `ended` comes from the PC, not from insert order: look back RUN_LOOKBACK past the newest one sent and skip the
  // ids already sent, so a late or retried post is still announced once.
  const [evs, runs, briefs, ideas, iss] = await Promise.all([
    db.prepare('SELECT id, event_key, ts, kind, symbol, side, qty, price, strategy, why FROM bot_events WHERE id > ? ORDER BY id LIMIT ?').bind(cur.event_id, READ_MAX).all(),
    db.prepare("SELECT id, session, day, outcome, summary, results, ended FROM lab_runs WHERE ended > ? AND outcome != 'running' ORDER BY ended LIMIT 30").bind(cur.run_end - RUN_LOOKBACK).all(),
    db.prepare('SELECT day, body FROM bot_briefs WHERE day > ? ORDER BY day LIMIT 5').bind(cur.brief_day).all(),
    // Tony's ideas finished since the last batch went out (bot_outbox.at); quant-api fires each key once anyway.
    db.prepare("SELECT id, subject, status, result, finished FROM desk_tasks WHERE kind = 'idea' AND source = 'tony' AND status IN ('done','failed') AND finished > ? ORDER BY finished LIMIT 10").bind(cur.at).all(),
    // Batch 11 E3: issues confirmed and not alerted yet, and resolutions of ones that were (a few rows at most).
    issueItems(db).catch(() => ({ items: [], rows: [] })),
  ]);
  const live = await liveRows(env, at).catch((e) => { console.warn('Helios Live alerts:', e.message); return null; });
  const liveIt = live ? live.rows.map(liveItem).filter(Boolean) : [];
  // An unreadable brief row is skipped (and passed), never left to stop every later alert.
  const briefRows = (briefs.results || []).map((r) => { try { return JSON.parse(r.body); } catch (e) { return { day: r.day, broken: true }; } });
  const ready = briefRows.filter((b) => b.ready && !b.broken), passed = briefRows.filter((b) => b.ready || b.broken);
  // Every new journal row moves the cursor, also those that make no alert (skip); at most READ_MAX a tick.
  const evRows = evs.results || [], runRows = (runs.results || []).filter((r) => !sentRuns.includes(r.id));
  const next = {
    event_id: evRows.length ? evRows[evRows.length - 1].id : cur.event_id,
    run_end: Math.max(cur.run_end, ...runRows.map((r) => r.ended)),
    brief_day: passed.length ? passed[passed.length - 1].day : cur.brief_day,
    runs_sent: [...runRows.map((r) => r.id), ...sentRuns].slice(0, 40),
  };
  // Never cut: at most READ_MAX events + 30 runs + 5 briefs (quant-api takes ITEMS_MAX 250 and folds a burst of trades).
  const ideaRows = ideas.results || [];
  // A fill recorded late (repairFills, or one added by hand) belongs in the journal; over a day old it is not news.
  const late = (e) => (e.kind === 'entry' || e.kind === 'exit') && at - e.ts > 86_400_000;
  const items = [...evRows.filter((e) => !late(e)).map(eventItem), ...runRows.map((r) => runItem(r, nyClock(at).date)), ...ideaRows.map(ideaItem), ...ready.map(briefItem), ...iss.items, ...liveIt].filter(Boolean);
  if (next.event_id === cur.event_id && !runRows.length && !ideaRows.length && next.brief_day === cur.brief_day && !iss.items.length && !live?.moved) return { sent: 0, items: 0 };
  if (!items.length) { await save(next); await live?.save(); return { sent: 0, items: 0 }; }
  if (!env.CORTEX_SECRET) return { skipped: 'CORTEX_SECRET is not set on quant-bot', items: items.length };   // the cursor stays
  let res;
  try {
    res = await fetchFn((env.QUANT_API_URL || QUANT_API) + '/alerts/cortex', { method: 'POST', headers: { 'content-type': 'application/json', 'x-cortex-secret': env.CORTEX_SECRET }, body: JSON.stringify({ items, day: nyClock(at).date }) });
  } catch (e) { return { error: e.message || String(e), items: items.length }; }   // the cursor stays: next tick tries again
  // A 5xx, or 401/403 (the two secrets differ: fixed by setting them, then these go out), keep the cursor and try next
  // tick; quant-api dedupes by key, so nothing pushes twice. Only a 400 (a malformed batch) moves on.
  if (res.status >= 500 || res.status === 401 || res.status === 403) return { error: 'quant-api ' + res.status, items: items.length };
  // Finding 18: a 429 is "not now", never "drop it": the cursor stays, and its Retry-After (capped at 15 minutes, at least a
  // minute) is kept so the next ticks do not ask again before it. quant-api dedupes by key, so the retry pushes once.
  if (res.status === 429) {
    const ra = Number(res.headers?.get?.('retry-after')), until = at + Math.min(15, Math.max(1, Number.isFinite(ra) ? Math.ceil(ra / 60) : 1)) * 60_000 - 1000;
    await putMeta(db, 'outbox:retry', { until, status: 429 }, at);
    return { error: 'quant-api 429', items: items.length, retryAt: until };
  }
  if (wait) await putMeta(db, 'outbox:retry', null, at);
  // A permanent refusal (a malformed batch, 400/404/413/422) moves on, so one bad item cannot stop every later alert, and
  // is kept in a short list Tony sees (GET /issues shows bot_meta outbox:failed; at most 10).
  if (!res.ok) {
    const failed = (await metaOf(db, 'outbox:failed')) || [];
    await putMeta(db, 'outbox:failed', [{ at, status: res.status, items: items.length, keys: items.slice(0, 5).map((x) => x.key) }, ...failed].slice(0, 10), at);
  }
  await save(next);
  await live?.save();
  if (iss.rows.length) await markSent(db, iss.rows);   // taken (or a malformed batch, which is never retried either)
  let j = {}; try { j = await res.json(); } catch (e) {}
  return res.ok ? { sent: (j.fired || []).length, items: items.length } : { error: 'quant-api ' + res.status + (j.error ? ': ' + j.error : ''), items: items.length };
}
