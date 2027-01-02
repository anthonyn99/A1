import { LIMITS, tighten, checkLimits, DAILY_ACTIONS } from '../core/risk-book.js';
import { nyClock } from '../core/clock.js';
import { json, sameTag } from './lab.js';
import { LIFE_DEFAULTS, lifeSettings, patchLife } from './life-rules.js';

const FAMILIES = ['haiku', 'sonnet', 'opus', 'fable'];
const MODELS = new Set(FAMILIES.map((model) => 'claude_code/' + model));
// The Claude Free fallback's picks (Tony 2026-12-05): a family claude.ai's own model menu is set to (ORCA's
// orca.web_model). Whether the Free plan offers it is ORCA's to say at run time; the strategist then asks on the default.
const FREE_MODELS = new Set(FAMILIES);
// 'shadow' was retired 2026-12-03 (Tony): a stored shadow mode reads as off, so nothing starts ordering by itself.
const MODES = ['off', 'paper'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = new Set(['entry', 'exit', 'stop-move', 'skip', 'shadow', 'guard', 'edit', 'stage']);   // 'shadow': journal rows of days before 2026-12-03
export const DEFAULTS = {
  mode: 'off',
  paused: false,
  limits: LIMITS,
  strategist: { premarket: 'claude_code/opus', postclose: 'claude_code/sonnet', free_premarket: 'sonnet', free_postclose: 'sonnet', instructions: '' },
  lifecycle: LIFE_DEFAULTS,
  refresh: { on: true },   // Batch 16 HR4: may Helios refresh TradeHub's sources by itself (lib/fresh.js)
};
const error = (message, status = 400) => json({ ok: false, error: message }, status);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

export async function readSettings(db) {
  const row = await db.prepare('SELECT version, at, author, reason, body FROM bot_settings ORDER BY version DESC LIMIT 1').first();
  if (!row) return { version: 0, at: null, author: null, reason: null, settings: db.limitCap ? { ...DEFAULTS, limits: db.limitCap } : DEFAULTS };
  const body = JSON.parse(row.body);
  const mode = MODES.includes(body.mode) ? body.mode : 'off';
  // Batch 13 L2: a book with a ceiling (the Live book, lib/live.js cappedDb) never reads limits looser than it.
  const stored = { ...LIMITS, ...(object(body.limits) ? body.limits : {}) }, limits = db.limitCap ? tighten(db.limitCap, stored).limits : stored;
  return { version: row.version, at: row.at, author: row.author, reason: row.reason, settings: { ...DEFAULTS, ...body, mode, limits, strategist: { ...DEFAULTS.strategist, ...(object(body.strategist) ? body.strategist : {}) }, lifecycle: lifeSettings(body.lifecycle) } };
}

export async function getSettings({ DB }, url) {
  const current = await readSettings(DB);
  if (url.searchParams.get('history') !== '1') return json({ ok: true, ...current });
  const { results } = await DB.prepare('SELECT version, at, author, reason, body FROM bot_settings ORDER BY version DESC LIMIT 20').all();
  return json({ ok: true, ...current, history: results.map(({ body, ...row }) => ({ ...row, settings: JSON.parse(body) })) });
}

function updatedSettings(current, patch) {
  if (Object.keys(patch).some((key) => !Object.hasOwn(DEFAULTS, key))) throw new Error('unknown setting');
  const next = { ...current, ...patch };
  if (!MODES.includes(next.mode) || typeof next.paused !== 'boolean') throw new Error('mode must be off or paper and paused must be boolean');
  if ('limits' in patch) {
    if (!object(patch.limits) || Object.keys(patch.limits).some((key) => !Object.hasOwn(LIMITS, key))) throw new Error('unknown risk limit');
    const risk = patch.limits;
    const flags = new Set(['shortsAllowed', 'stopRequired']);
    const safeValue = (key, value) => flags.has(key) ? typeof value === 'boolean' : key === 'dailyLossAction' ? DAILY_ACTIONS.includes(value) : typeof value === 'number' && Number.isFinite(value);
    for (const [key, value] of Object.entries(risk)) {
      if (key === 'styleShare') {
        if (!object(value) || Object.entries(value).some(([style, share]) => !Object.hasOwn(LIMITS.styleShare, style) || !safeValue(style, share))) throw new Error('invalid style share');
      } else if (!safeValue(key, value)) throw new Error('invalid risk limit: ' + key);
    }
    // Tony 2026-11-26: any book and caps, raised or lowered; LIMITS are only the defaults. They must stay coherent
    // (core/risk-book.js checkLimits: no leverage past the book, a position inside the deployed cap, ranges). Claude may
    // only tighten the CURRENT limits (checked in putSettings).
    next.limits = { ...current.limits, ...patch.limits, styleShare: { ...current.limits.styleShare, ...(patch.limits.styleShare || {}) } };
    const why = checkLimits(next.limits);
    if (why.length) throw new Error('invalid risk limits: ' + why.join('; '));
  }
  if ('refresh' in patch) {
    if (!object(patch.refresh) || Object.keys(patch.refresh).some((k) => k !== 'on') || typeof patch.refresh.on !== 'boolean') throw new Error('refresh is { on: true or false }');
    next.refresh = { on: patch.refresh.on };
  }
  if ('lifecycle' in patch) next.lifecycle = patchLife(current.lifecycle, patch.lifecycle);
  if ('strategist' in patch) {
    if (!object(patch.strategist) || Object.keys(patch.strategist).some((key) => !Object.hasOwn(DEFAULTS.strategist, key))) throw new Error('unknown strategist setting');
    next.strategist = { ...current.strategist, ...patch.strategist };
    next.strategist = { ...DEFAULTS.strategist, ...next.strategist };
    if (!MODELS.has(next.strategist.premarket) || !MODELS.has(next.strategist.postclose) ||
        !FREE_MODELS.has(next.strategist.free_premarket) || !FREE_MODELS.has(next.strategist.free_postclose) ||
        typeof next.strategist.instructions !== 'string' || next.strategist.instructions.length > 4000) {
      throw new Error('choose a Claude Code model, a Claude Free model, and use up to 4,000 characters of instructions');
    }
  }
  return next;
}

export async function putSettings({ DB }, body, now = Date.now()) {
  if (!object(body?.settings) || !Number.isInteger(body.version) || !['tony', 'claude'].includes(body.author) ||
      typeof body.reason !== 'string' || !body.reason.trim()) return error('settings, version, author and reason are needed');
  const current = await readSettings(DB);
  if (body.resume === true && (await readBotState(DB)).killPending) return error('the account still has unresolved orders or positions after the kill', 409);
  if (body.version !== current.version) return error('the settings changed, reload and retry', 409);
  let next;
  try { next = updatedSettings(current.settings, body.settings); } catch (e) { return error(e.message); }
  if (body.author === 'claude') {
    if (next.mode !== current.settings.mode || next.paused !== current.settings.paused || body.resume) return error('only Tony can change the bot mode, pause or resume', 403);
    if (tighten(current.settings.limits, next.limits).loosened.length) return error('only Tony can loosen limits', 403);
    if (JSON.stringify(next.lifecycle) !== JSON.stringify(current.settings.lifecycle)) return error('only Tony can change the lifecycle rules', 403);
    if (next.refresh.on && !current.settings.refresh.on) return error('only Tony can switch refreshing back on', 403);
  }
  if (next.mode === 'paper' && current.settings.mode !== 'paper' && body.confirmPaper !== true) return error('paper needs Tony’s confirmation', 409);
  const version = current.version + 1;
  const author = body.author, reason = body.reason.trim().slice(0, 500), stamp = JSON.stringify(next);
  const allowed = body.resume === true ? ' WHERE (SELECT kill_pending FROM bot_state WHERE id = 1) = 0' : '';
  const insert = DB.prepare('INSERT OR IGNORE INTO bot_settings (version, at, author, reason, body) SELECT ?, ?, ?, ?, ?' + allowed).bind(version, now, author, reason, stamp);
  const audit = DB.prepare('INSERT OR IGNORE INTO bot_events (event_key, ts, day, kind, why) SELECT ?, ?, ?, ?, ? WHERE changes() = 1')
    .bind('settings-' + version, now, nyClock(now).date, 'edit', reason);
  const resume = DB.prepare('UPDATE bot_state SET halted = NULL, errors = 0 WHERE id = 1 AND changes() = 1');
  const changes = await DB.batch(body.resume === true ? [insert, audit, resume] : [insert, audit]);
  if (changes[0].meta.changes !== 1) return error('the settings changed, reload and retry', 409);
  return json({ ok: true, version, at: now, author, reason, settings: next });
}

/** Many events in one statement (json_each), so a busy minute or review costs one query however many strategies run. */
export async function logEvents(db, list) {
  if (!list.length) return null;
  const rows = list.map((e) => {
    if (!e?.key || !KINDS.has(e.kind) || !e.why || !Number.isFinite(e.ts)) throw new Error('invalid bot event');
    return [e.key, e.ts, nyClock(e.ts).date, e.kind, e.symbol ?? null, e.side ?? null, e.qty ?? null, e.price ?? null, e.strategy ?? null, e.version ?? null, e.why, e.thesis ?? null,
      Number.isFinite(e.barTime) ? e.barTime : null, e.fired == null ? null : e.fired ? 1 : 0];
  });
  return db.prepare('INSERT OR IGNORE INTO bot_events (event_key, ts, day, kind, symbol, side, qty, price, strategy, version, why, thesis, bar_time, fired) SELECT ' +
    rows[0].map((_, i) => `json_extract(j.value, '$[${i}]')`).join(', ') + ' FROM json_each(?) j ORDER BY j.key').bind(JSON.stringify(rows)).run();
}
export async function logEvent(db, e) {
  if (!e?.key || !KINDS.has(e.kind) || !e.why || !Number.isFinite(e.ts)) throw new Error('invalid bot event');
  return db.prepare('INSERT OR IGNORE INTO bot_events (event_key, ts, day, kind, symbol, side, qty, price, strategy, version, why, thesis, bar_time, fired) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(e.key, e.ts, nyClock(e.ts).date, e.kind, e.symbol ?? null, e.side ?? null, e.qty ?? null, e.price ?? null, e.strategy ?? null, e.version ?? null, e.why, e.thesis ?? null,
      Number.isFinite(e.barTime) ? e.barTime : null, e.fired == null ? null : e.fired ? 1 : 0).run();
}

export async function readBotState(db) {
  const row = await db.prepare('SELECT halted, last_check, snapshot, errors, kill_pending FROM bot_state WHERE id = 1').first();
  return { ...(row.snapshot ? JSON.parse(row.snapshot) : {}), halted: row.halted, lastCheck: row.last_check, errors: row.errors, killPending: row.kill_pending === 1 };
}

export async function getState({ DB }) {
  const [status, settings] = await Promise.all([readBotState(DB), readSettings(DB)]);
  return json({ ok: true, ...status, mode: settings.settings.mode, paused: settings.settings.paused, settingsVersion: settings.version,
    limits: { book: settings.settings.limits.book, maxDeployed: settings.settings.limits.maxDeployed } });
}

// The day's journal, newest first: every trade, stop and strategy line (to TODAY_MAX) and the newest SKIPS_MAX skips, so a
// day of skips never pushes the morning's trades out (Batch 16 HR8). Options (N9, Iris's reader): kinds=entry,exit,… keeps only
// those kinds (so a busy shadow day cannot push the trades out); counts=1 adds the whole day's count by kind. A row's
// tag marks bookkeeping that is not a strategy change: 'conviction' (the nightly update) or 'settings' (a settings save).
export const SKIPS_MAX = 200, TODAY_MAX = 700;
const SENT = "(kind = 'exit' AND (event_key LIKE 'close-%' OR event_key LIKE 'night-stop-%'))";
export async function getToday(req, { DB }, url, now = Date.now()) {
  const day = url.searchParams.get('day') || nyClock(now).date;
  const since = Number(url.searchParams.get('since') || 0);
  const kinds = (url.searchParams.get('kinds') || '').split(',').filter(Boolean);
  const counts = url.searchParams.get('counts') === '1';
  if (!DAY.test(day) || !Number.isSafeInteger(since) || since < 0) return error('day must be YYYY-MM-DD and since must be a timestamp');
  if (kinds.length > KINDS.size || kinds.some((k) => !KINDS.has(k))) return error('kinds are ' + [...KINDS].join(', '));
  const newest = await DB.prepare('SELECT MAX(id) AS id FROM bot_events WHERE day = ? AND ts >= ?').bind(day, since).first();
  const etag = '"neo-' + day + '-' + since + '-' + (newest.id || 0) + (kinds.length ? '-' + kinds.join('.') : '') + (counts ? '-c' : '') + '"';
  const headers = { 'cache-control': 'no-cache', 'content-type': 'application/json; charset=utf-8', etag };
  if (sameTag(req, etag)) return new Response(null, { status: 304, headers });
  const only = kinds.length ? ' AND kind IN (' + kinds.map(() => '?').join(', ') + ')' : '';
  const { results } = await DB.prepare("SELECT id, ts, kind, symbol AS sym, side, qty, price, strategy, version, why, thesis, " +
    // 'sent': an exit order Alpaca took. The sale itself is its fill's own row, so this one is never counted as an exit.
    "CASE WHEN event_key LIKE 'conviction-%' THEN 'conviction' WHEN event_key LIKE 'settings-%' THEN 'settings' WHEN " + SENT + " THEN 'sent' ELSE NULL END AS tag " +
    'FROM bot_events WHERE day = ? AND ts >= ? AND id <= ?' + only + " AND (kind NOT IN ('skip','shadow') OR id IN (SELECT id FROM bot_events WHERE day = ? AND kind IN ('skip','shadow') ORDER BY id DESC LIMIT " + SKIPS_MAX + '))' +
    ' ORDER BY ts DESC, id DESC LIMIT ' + TODAY_MAX).bind(day, since, newest.id || 0, ...kinds, day).all();
  const body = { ok: true, day, events: results };
  if (counts) {
    const c = await DB.prepare('SELECT kind, COUNT(*) AS n FROM bot_events WHERE day = ? AND ts >= ? AND id <= ? AND NOT ' + SENT + ' GROUP BY kind').bind(day, since, newest.id || 0).all();
    body.counts = Object.fromEntries(c.results.map((r) => [r.kind, r.n]));
  }
  return new Response(JSON.stringify(body), { headers });
}

export async function getBrief({ DB }, day) {
  if (!DAY.test(day)) return error('day must be YYYY-MM-DD');
  const row = await DB.prepare('SELECT at, body FROM bot_briefs WHERE day = ?').bind(day).first();
  const { withLateRun, withLocks } = await import('./brief.js');   // brief.js imports this file: loaded on use, not at start
  const body = row ? await withLateRun(DB, day, JSON.parse(row.body)) : null;
  return json({ ok: true, day, at: row?.at ?? null, brief: await withLocks(DB, body).catch(() => body) });
}
