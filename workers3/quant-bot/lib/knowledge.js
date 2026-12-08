// Neo Cortex's knowledge (migration 0010): lessons from Tony's TradeHub Content (Playbook > Content), written by Claude
// with A1-Priv tools/strat/learn.mjs after watching a video, read by every research run (context/knowledge.json).
//   GET  /knowledge                     every lesson, newest first, with the strategies that name it in `sources`
//   POST /knowledge { id?, title, lesson, hypothesis?, tags?, source_url?, source_title?, status?, author }   upsert
//   GET  /content/studied               the videos already studied
//   POST /content/studied { url, title?, lessons?, note? }
// Words only: nothing here is run, and a lesson never trades by itself (a strategy built from it passes the Neo Gate).
import { json } from './lab.js';

export const KNOW_ID = /^k-[a-z0-9-]{3,40}$/, STATUSES = ['active', 'tested', 'retired'], AUTHORS = ['claude', 'tony'];
const bad = (message, status = 400) => json({ ok: false, error: message }, status);
const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const URL_RE = /^https:\/\/[^\s]{4,500}$/;

export async function getKnowledge({ DB }) {
  const { results } = await DB.prepare('SELECT * FROM bot_knowledge ORDER BY updated DESC LIMIT 200').all();
  const { results: specs } = await DB.prepare("SELECT id, version, stage, spec FROM strategies WHERE spec LIKE '%\"sources\"%' ORDER BY updated DESC LIMIT 200").all();
  const by = new Map();
  for (const s of specs) {
    let src = [];
    try { src = JSON.parse(s.spec).sources || []; } catch { /* bad row: skipped */ }
    for (const k of src) { const a = by.get(k) || []; a.push({ id: s.id, version: s.version, stage: s.stage }); by.set(k, a); }
  }
  return json({ ok: true, items: results.map((r) => ({ id: r.id, title: r.title, lesson: r.lesson, hypothesis: r.hypothesis, tags: r.tags ? r.tags.split(',') : [],
    source: r.source_url ? { url: r.source_url, title: r.source_title } : null, status: r.status, author: r.author, created: r.created, updated: r.updated, strategies: by.get(r.id) || [] })) });
}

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

export async function getStudied({ DB }) {
  const { results } = await DB.prepare('SELECT url, title, studied, lessons, note FROM bot_content_studied ORDER BY studied DESC LIMIT 500').all();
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
export const MAGI_JOBS = ['movers', 'weekly'];
export async function getMagi({ DB }) {
  const { results = [] } = await DB.prepare("SELECT k, v, at FROM bot_meta WHERE k IN ('magi:movers', 'magi:weekly')").all();
  const out = { ok: true, movers: null, weekly: null };
  for (const r of results) { try { out[r.k.slice(5)] = { at: Number(r.at), data: JSON.parse(r.v) }; } catch { /* bad row: none */ } }
  return json(out);
}
export async function postMagi({ DB }, b) {
  if (!b || !MAGI_JOBS.includes(b.job)) return bad('job is movers or weekly');
  const at = Number(b.at);
  if (!Number.isFinite(at) || at <= 0) return bad('at is when MAGI answered (ms)');
  if (!b.data || typeof b.data !== 'object') return bad('data is the compact answer');
  const v = JSON.stringify(b.data);
  if (v.length > 16384) return bad('data is over 16 KB', 413);
  await DB.prepare('INSERT INTO bot_meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind('magi:' + b.job, v, Math.round(at)).run();
  return json({ ok: true, job: b.job });
}
