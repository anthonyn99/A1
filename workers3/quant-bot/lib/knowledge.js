// Helios's knowledge (migration 0010): lessons from Tony's TradeHub Content (Playbook > Content), written by Claude
// with A1-Priv tools/strat/learn.mjs after watching a video, read by every research run (context/knowledge.json).
//   GET  /knowledge                     every lesson, newest first, with the strategies that name it in `sources`
//   POST /knowledge { id?, title, lesson, hypothesis?, tags?, source_url?, source_title?, status?, author }   upsert
//   POST /knowledge/revive { id }        Tony's "Test again" on a lesson: confirmed now (back in the Scouts' pack) and
//                                       queued as an idea for its desk's Scout, naming the lesson so a strategy cites it
//   GET  /content/studied               the videos already studied
//   POST /content/studied { url, title?, lessons?, note? }
// Words only: nothing here is run, and a lesson never trades by itself (a strategy built from it passes the Helios Gate).
import { json } from './lab.js';
import { confirmedOf, isStale, isPrinciple } from '../core/lesson-age.js';
import { postIdea } from './tony-ideas.js';
import { IDEA_MAX } from '../core/tony-ideas.js';

export const KNOW_ID = /^k-[a-z0-9-]{3,40}$/, STATUSES = ['active', 'tested', 'retired'], AUTHORS = ['claude', 'tony'];
const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const URL_RE = /^https:\/\/[^\s]{4,500}$/;

export async function getKnowledge({ DB }, now = Date.now()) {
  const { results } = await DB.prepare('SELECT * FROM bot_knowledge ORDER BY updated DESC LIMIT 500').all();
  const { results: specs } = await DB.prepare("SELECT id, version, stage, updated, json_extract(spec, '$.sources') AS src FROM strategies WHERE spec LIKE '%\"sources\"%' ORDER BY updated DESC").all();
  const by = new Map();
  for (const s of specs) {
    let src = [];
    try { src = JSON.parse(s.src) || []; } catch { /* bad row: skipped */ }
    if (Array.isArray(src)) for (const k of src) { const a = by.get(k) || []; a.push({ id: s.id, version: s.version, stage: s.stage, updated: s.updated }); by.set(k, a); }
  }
  // AQ10: last confirmed = its own update or a living strategy built from it (core/lesson-age.js); no new write.
  return json({ ok: true, items: results.map((r) => ({ ...lessonAge(r, by.get(r.id) || [], now), id: r.id, title: r.title, lesson: r.lesson, hypothesis: r.hypothesis, tags: r.tags ? r.tags.split(',') : [],
    source: r.source_url ? { url: r.source_url, title: r.source_title } : null, status: r.status, author: r.author, created: r.created, updated: r.updated, strategies: (by.get(r.id) || []).map(({ updated, ...x }) => x) })) });   // `updated` only dates the lesson
}

const lessonAge = (r, strats, now) => { const confirmed = confirmedOf(r, strats); return { confirmed, stale: !isPrinciple(r) && isStale(confirmed, now) }; };

export async function postKnowledge({ DB }, b, now = Date.now()) {
  if (!b || typeof b !== 'object') return bad('a lesson is an object');
  const title = text(b.title, 120), lesson = text(b.lesson, 2000);
  if (!title || !lesson) return bad('a lesson needs a title (up to 120 characters) and the lesson (up to 2000)');
  if (!AUTHORS.includes(b.author)) return bad('author is claude or tony');
  const id = b.id == null ? 'k-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 38) : String(b.id);
  if (!KNOW_ID.test(id)) return bad('the id is k- and 3 to 40 lowercase letters, digits or dashes');
  const status = b.status == null ? 'active' : b.status;
  if (!STATUSES.includes(status)) return bad('status is ' + STATUSES.join(', '));
  if (b.source_url != null && !URL_RE.test(String(b.source_url))) return bad('source_url is an https link');
  const tags = Array.isArray(b.tags) ? b.tags.map((t) => String(t).toLowerCase().replace(/[^a-z0-9-]/g, '')).filter(Boolean).slice(0, 8).join(',') : null;
  await DB.prepare('INSERT INTO bot_knowledge (id, title, lesson, hypothesis, tags, source_url, source_title, status, author, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?) ' +
    'ON CONFLICT(id) DO UPDATE SET title = excluded.title, lesson = excluded.lesson, hypothesis = excluded.hypothesis, tags = excluded.tags, source_url = excluded.source_url, ' +
    'source_title = excluded.source_title, status = excluded.status, author = excluded.author, updated = excluded.updated')
    .bind(id, title, lesson, text(b.hypothesis, 1000), tags, b.source_url || null, text(b.source_title, 200), status, b.author, now, now).run();
  return json({ ok: true, id });
}

/** The idea a revived lesson becomes: the Scout tests it again and cites it (`sources`). */
export const reviveText = (r) => ('Test this lesson again and cite ' + r.id + ' in sources: ' + r.title + '. ' + (r.hypothesis || r.lesson)).slice(0, IDEA_MAX);

export async function reviveKnowledge(env, b, now = Date.now()) {
  const id = b && typeof b.id === 'string' ? b.id : '';
  if (!KNOW_ID.test(id)) return bad('the id is k- and 3 to 40 lowercase letters, digits or dashes');
  const r = await env.DB.prepare('SELECT id, title, lesson, hypothesis, tags, status FROM bot_knowledge WHERE id = ?').bind(id).first();
  if (!r) return bad('no such lesson', 404);
  await env.DB.prepare('UPDATE bot_knowledge SET updated = ? WHERE id = ?').bind(now, id).run();
  if (isPrinciple(r)) return json({ ok: true, id, confirmed: now, idea: null });   // nothing to backtest: it guides the Scouts
  const idea = await (await postIdea(env, { text: reviveText(r) }, now)).json();
  return json({ ok: true, id, confirmed: now, idea: idea.ok ? { id: idea.id, role: idea.role, already: !!idea.already } : null });
}

/** Every post ever studied: the study skips these, so a short list would have old posts watched again. */
export async function getStudied({ DB }) {
  const { results } = await DB.prepare('SELECT url, title, studied, lessons, note FROM bot_content_studied ORDER BY studied DESC LIMIT 5000').all();
  return json({ ok: true, items: results });
}

export async function postStudied({ DB }, b, now = Date.now()) {
  if (!b || !URL_RE.test(String(b.url || ''))) return bad('url is an https link');
  const lessons = Number.isInteger(b.lessons) && b.lessons >= 0 && b.lessons <= 100 ? b.lessons : 0;
  await DB.prepare('INSERT INTO bot_content_studied (url, title, studied, lessons, note) VALUES (?,?,?,?,?) ON CONFLICT(url) DO UPDATE SET title = excluded.title, studied = excluded.studied, lessons = excluded.lessons, note = excluded.note')
    .bind(b.url, text(b.title, 200), now, lessons, text(b.note, 500)).run();
  return json({ ok: true, url: b.url });
}

// MAGI's two standing answers (Batch 7 F7), mirrored here by the PC's tick when they change, so a Scout on the Oracle VM
// reads them too (the engine keeps them on the PC: A1 magi/data/tony/autoprompts-<job>.json). bot_meta `magi:<job>`,
// the compact form the knowledge pack uses (A1-Priv tools/strat/knowledge.mjs magiCompact), at most 16 KB each.
//   GET  /magi                          { ok, movers: { at, data } | null, weekly: ... }
//   POST /magi { job, at, data }        upsert one
export const MAGI_JOBS = ['movers', 'weekly', 'daily'];   // daily: the Daily Report (Batch 16 HR4)
export async function getMagi({ DB }) {
  const { results = [] } = await DB.prepare("SELECT k, v, at FROM bot_meta WHERE k IN ('magi:movers', 'magi:weekly', 'magi:daily')").all();
  const out = { ok: true, movers: null, weekly: null, daily: null };
  for (const r of results) { try { out[r.k.slice(5)] = { at: Number(r.at), data: JSON.parse(r.v) }; } catch { /* bad row: none */ } }
  return json(out);
}
export async function postMagi({ DB }, b) {
  if (!b || !MAGI_JOBS.includes(b.job)) return bad('job is movers, weekly or daily');
  const at = Number(b.at);
  if (!Number.isFinite(at) || at <= 0) return bad('at is when MAGI answered (ms)');
  if (!b.data || typeof b.data !== 'object') return bad('data is the compact answer');
  const v = JSON.stringify(b.data);
  if (v.length > 65536) return bad('data is over 64 KB', 413);   // 2026-12-28: the whole report, not only its start
  await DB.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind('magi:' + b.job, v, Math.round(at)).run();
  return json({ ok: true, job: b.job });
}

// Batch 11 E7: the internet sources (A1-Priv tools/strat/sources.mjs). The PC writes every source's numbers when they
// change; GET adds how many lessons each one has in bot_knowledge (tag web-<id>) and the strategies those inspired.
const SOURCE_ID = /^[a-z0-9][a-z0-9-]{1,30}$/, TERMS = ['open', 'personal', 'read-only'];
const int = (x) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Math.round(Number(x)) : null);
export async function postSources({ DB }, b, now = Date.now()) {
  const list = b && Array.isArray(b.sources) ? b.sources : null;
  if (!list || !list.length || list.length > 20) return bad('sources is a list of 1 to 20');
  const st = [];
  for (const s of list) {
    if (!s || !SOURCE_ID.test(String(s.id || '')) || !text(s.name, 80)) return bad('each source needs an id (letters, digits, dashes) and a name');
    if (s.url != null && !URL_RE.test(String(s.url))) return bad('a source url is an https link');
    st.push(DB.prepare('INSERT INTO bot_sources (id, name, url, terms, every_days, last_fetch, last_ok, last_status, last_new, queued, studied, lessons, error, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ' +
      'ON CONFLICT(id) DO UPDATE SET name = excluded.name, url = excluded.url, terms = excluded.terms, every_days = excluded.every_days, last_fetch = excluded.last_fetch, last_ok = excluded.last_ok, ' +
      'last_status = excluded.last_status, last_new = excluded.last_new, queued = excluded.queued, studied = excluded.studied, lessons = excluded.lessons, error = excluded.error, at = excluded.at')
      .bind(s.id, text(s.name, 80), s.url || null, TERMS.includes(s.terms) ? s.terms : null, int(s.every), int(s.lastFetch), int(s.lastOk), int(s.lastStatus), int(s.lastNew) || 0, int(s.queued) || 0, int(s.studied) || 0, int(s.lessons) || 0, text(s.error, 200), now));
  }
  // What became of each source's latest ideas (2027-01-01): one row, written only when the PC's numbers change.
  const done = Object.fromEntries(list.map((s) => [s.id, (Array.isArray(s.done) ? s.done : []).slice(0, 12).map((d) => ({ title: text(d && d.title, 140), url: d && URL_RE.test(String(d.url)) ? d.url : null, at: int(d && d.at),
    why: text(d && d.why, 300), lessons: (Array.isArray(d && d.lessons) ? d.lessons : []).slice(0, 4).map((x) => text(x, 60)).filter(Boolean) })).filter((d) => d.title)]));
  if (list.some((s) => Array.isArray(s.done))) st.push(DB.prepare("INSERT INTO bot_meta (k, v, at) VALUES ('sources:done', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at").bind(JSON.stringify(done), now));
  await DB.batch(st);
  return json({ ok: true, n: list.length });
}
export async function getSources({ DB }) {
  const { results } = await DB.prepare('SELECT * FROM bot_sources ORDER BY id LIMIT 20').all();
  const dn = await DB.prepare("SELECT v FROM bot_meta WHERE k = 'sources:done'").first();
  let done = {}; try { done = JSON.parse(dn?.v || '{}') || {}; } catch { /* none yet */ }
  const { results: kn } = await DB.prepare("SELECT id, tags FROM bot_knowledge WHERE tags LIKE '%web-%' LIMIT 500").all();
  const { results: specs } = await DB.prepare("SELECT id, version, stage, json_extract(spec, '$.sources') AS src FROM strategies WHERE spec LIKE '%\"sources\"%' ORDER BY updated DESC").all();
  // Tony's saved posts and videos, studied on the PC: the newest of each site (Control ▸ Data & AI).
  const newest = async (like) => (await DB.prepare('SELECT MAX(studied) AS at FROM bot_content_studied WHERE url LIKE ?').bind(like).first().catch(() => null))?.at || null;
  const content = { instagram: await newest('%instagram.com/%'), youtube: await newest('%youtu%') };
  const lessonsOf = new Map(), stratOf = new Map();
  for (const k of kn) for (const t of String(k.tags || '').split(',')) if (t.startsWith('web-')) { const a = lessonsOf.get(t.slice(4)) || []; a.push(k.id); lessonsOf.set(t.slice(4), a); }
  for (const s of specs) { let src = []; try { src = JSON.parse(s.src) || []; } catch { /* skipped */ } if (Array.isArray(src)) for (const k of src) { const a = stratOf.get(k) || []; a.push({ id: s.id, version: s.version, stage: s.stage }); stratOf.set(k, a); } }
  return json({ ok: true, content, sources: (results || []).map((r) => { const ls = lessonsOf.get(r.id) || [], strats = ls.flatMap((k) => stratOf.get(k) || []);
    return { id: r.id, name: r.name, url: r.url, terms: r.terms, every: r.every_days, lastFetch: r.last_fetch, lastOk: r.last_ok, lastStatus: r.last_status, lastNew: r.last_new, queued: r.queued,
      studied: r.studied, lessons: Math.max(r.lessons || 0, ls.length), strategies: strats, error: r.error, done: done[r.id] || [], at: r.at }; }) });
}
