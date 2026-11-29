// TradeHub's file archive (A1-Priv docs/TradeHub/quant/phase-08.md): nightly
// backups, the ledger by month, conversations after 30 days, calibration
// tables, saved backtests, briefs and Playbook snapshots. It replaced Google
// Drive on 2026-11-29 and lives in its OWN D1 database (binding ARCHIVE,
// database `quant-archive`), so losing or restoring the main one never takes
// its backups with it. Free plan, no KV, no R2 (not enabled on account 2).
//
// Storage: a file is split into chunks of CHUNK bytes (D1 keeps a row to 2 MB)
// keyed by the SHA-256 of what is stored, so identical content is kept once
// however many paths name it, and a chunk no file names any more is removed at
// once. Text arrives gzipped from the runner (`content-encoding: gzip`): the
// worker stores the bytes as they come (no compression here: 10 ms of CPU) and
// says so on the way out (`x-encoding: gzip`), so readers gunzip.
//
//   GET    /files/health            { configured, files, bytes, stored, last }
//   PUT    /files/f?path=a/b.json   store it; identical content → skipped: true
//   GET    /files/f/<id>            the stored bytes (x-path, x-encoding)
//   DELETE /files/f/<id>            removes it
//   GET    /files/list?prefix=      what is there, newest path first
import { fail, json } from './http.js';

export const FILE_MAX = 20_000_000, CHUNK = 1_000_000;
const noTable = (e) => /no such table/i.test(String((e && e.message) || e));
function db(env) {
  if (!env.ARCHIVE) throw fail(503, 'the archive database is not bound (ARCHIVE in wrangler.toml)');
  return env.ARCHIVE;
}
async function guarded(p) {
  try { return await p; } catch (e) { if (noTable(e)) throw fail(503, 'the archive tables are not there yet (migrations-archive/0001_files.sql)'); throw e; }
}
export async function sha256(buf) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((x) => x.toString(16).padStart(2, '0')).join(''); }
const newId = () => 'f' + [...crypto.getRandomValues(new Uint8Array(10))].map((x) => x.toString(16).padStart(2, '0')).join('');
const batch = (d, stmts) => (d.batch ? d.batch(stmts) : (async () => { for (const s of stmts) await s.run(); })());

/** A path made safe → 'ledger/2026-11.jsonl' (refused when empty or climbing). An old `TradeHub/` prefix is dropped. */
export function cleanPath(p) {
  const parts = String(p || '').replace(/^\/+/, '').replace(/^TradeHub\//, '').split('/').map((s) => s.trim());
  if (!parts.length || parts.some((s) => !s || s === '.' || s === '..' || s.length > 120 || !/^[\w .()+-]+$/.test(s)) || parts.length > 6) throw fail(400, 'path must be like ledger/2026-11.jsonl (letters, digits, . _ - ( ) + and spaces)');
  return parts.join('/');
}
const MIME = { json: 'application/json', jsonl: 'application/x-ndjson', md: 'text/markdown', gz: 'application/gzip', txt: 'text/plain' };

/** Drop the chunks of `sha` when no file names it any more. */
async function dropOrphan(d, sha) {
  if (!sha) return;
  const used = await d.prepare('SELECT 1 AS x FROM files WHERE sha = ? LIMIT 1').bind(sha).first();
  if (!used) await d.prepare('DELETE FROM chunks WHERE sha = ?').bind(sha).run();
}

/** Store `body` (ArrayBuffer) at `path` → { id, path, sha, size, skipped }. `enc` = 'gzip' when the bytes are gzipped text. */
export async function putFile(env, path, body, mimeIn, enc = null) {
  const d = db(env), p = cleanPath(path), name = p.split('/').pop();
  if (body.byteLength > FILE_MAX) throw fail(413, 'a file may be at most ' + FILE_MAX + ' bytes');
  const bytes = new Uint8Array(body), sha = await sha256(bytes), mime = mimeIn || MIME[name.split('.').pop()] || 'application/octet-stream';
  const have = await guarded(d.prepare('SELECT id, sha FROM files WHERE path = ?').bind(p).first());
  if (have && have.sha === sha) return { ok: true, id: have.id, path: p, sha, size: bytes.byteLength, skipped: true };
  const stmts = [];
  // The chunks, unless this content is already kept under another path.
  const kept = await d.prepare('SELECT COUNT(*) AS n FROM chunks WHERE sha = ?').bind(sha).first();
  const n = Math.max(1, Math.ceil(bytes.byteLength / CHUNK));
  if (!kept || kept.n !== n) {
    stmts.push(d.prepare('DELETE FROM chunks WHERE sha = ?').bind(sha));
    for (let i = 0; i < n; i++) stmts.push(d.prepare('INSERT INTO chunks (sha, n, data) VALUES (?, ?, ?)').bind(sha, i, bytes.subarray(i * CHUNK, (i + 1) * CHUNK)));
  }
  const id = (have && have.id) || newId();
  stmts.push(d.prepare('INSERT INTO files (id, path, sha, size, mime, enc, chunks, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) '
    + 'ON CONFLICT (path) DO UPDATE SET sha = excluded.sha, size = excluded.size, mime = excluded.mime, enc = excluded.enc, chunks = excluded.chunks, at = excluded.at')
    .bind(id, p, sha, bytes.byteLength, mime, enc, n, Date.now()));
  await batch(d, stmts);
  if (have) await dropOrphan(d, have.sha);
  return { ok: true, id, path: p, sha, size: bytes.byteLength, skipped: false };
}

/** PUT /files/f?path= */
export async function putRoute(env, req, url) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > FILE_MAX) throw fail(413, 'a file may be at most ' + FILE_MAX + ' bytes');
  const body = await req.arrayBuffer();
  const enc = /gzip/i.test(req.headers.get('content-encoding') || req.headers.get('x-encoding') || '') ? 'gzip' : null;
  return json(await putFile(env, url.searchParams.get('path'), body, (req.headers.get('content-type') || '').split(';')[0] || null, enc));
}

/** The stored bytes of file `id` → { row, bytes } or null. */
export async function readFile(env, id) {
  const d = db(env);
  const row = await guarded(d.prepare('SELECT * FROM files WHERE id = ?').bind(id).first());
  if (!row) return null;
  const parts = (await d.prepare('SELECT data FROM chunks WHERE sha = ? ORDER BY n').bind(row.sha).all()).results || [];
  const out = new Uint8Array(row.size);
  let at = 0;
  for (const c of parts) { const b = c.data instanceof Uint8Array ? c.data : new Uint8Array(c.data); out.set(b, at); at += b.byteLength; }
  if (at !== row.size || parts.length !== row.chunks) throw fail(500, 'the archive copy of ' + row.path + ' is incomplete');
  return { row, bytes: out };
}
/** GET /files/f/<id> */
export async function getFile(env, id) {
  const f = await readFile(env, id);
  if (!f) throw fail(404, 'no such file');
  const headers = { 'content-type': f.row.mime || 'application/octet-stream', 'cache-control': 'no-store', 'x-path': f.row.path, 'x-sha': f.row.sha };
  if (f.row.enc) headers['x-encoding'] = f.row.enc;
  return new Response(f.bytes, { status: 200, headers });
}
/** DELETE /files/f/<id> */
export async function deleteFile(env, id) {
  const d = db(env);
  const row = await guarded(d.prepare('SELECT path, sha FROM files WHERE id = ?').bind(id).first());
  if (!row) throw fail(404, 'no such file');
  await d.prepare('DELETE FROM files WHERE id = ?').bind(id).run();
  await dropOrphan(d, row.sha);
  return json({ ok: true, path: row.path });
}
/** GET /files/list?prefix=backup/ → files under it, newest path first. */
export async function list(env, url) {
  const prefix = String(url.searchParams.get('prefix') || '').replace(/^\/+/, '').replace(/^TradeHub\//, '');
  const rows = (await guarded(db(env).prepare('SELECT path, id, sha, size, mime, enc, at FROM files WHERE substr(path, 1, ?) = ? ORDER BY path DESC LIMIT 1000').bind(prefix.length, prefix).all())).results || [];
  return json({ ok: true, files: rows });
}
/** GET /files/health */
export async function health(env) {
  if (!env.ARCHIVE) return json({ ok: true, configured: false, files: 0, bytes: 0, stored: 0, last: null });
  const d = env.ARCHIVE;
  try {
    const f = await d.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM files').first();
    const c = await d.prepare('SELECT COALESCE(SUM(length(data)), 0) AS stored FROM chunks').first();
    const last = await d.prepare("SELECT path, size, at FROM files WHERE path LIKE 'backup/%' ORDER BY path DESC LIMIT 1").first();
    return json({ ok: true, configured: true, files: f.n, bytes: f.bytes, stored: c.stored, last: last || null });
  } catch (e) {
    if (noTable(e)) return json({ ok: true, configured: false, files: 0, bytes: 0, stored: 0, last: null, error: 'the archive tables are not there yet' });
    throw e;
  }
}
