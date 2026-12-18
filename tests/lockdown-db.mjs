// The real taskhub-reminders worker on an in-memory D1 (node:sqlite) and KV, for
// the Lockdown suites. No network: the mailer and Google are stubbed out.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';

export const SECRET = 'lockdown-test-secret';
export function pass(owner = 'tony', kind) {
  const p = { o: owner, v: 't', iat: 1, exp: 4e9 };
  if (kind) p.k = kind;
  const body = Buffer.from(JSON.stringify(p)).toString('base64url');
  return 'a1p.' + body + '.' + crypto.createHmac('sha256', SECRET).update('a1p.' + body).digest('base64url');
}

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../workers/taskhub-reminders/migrations/0001_lockdown.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run() {
      // D1 numbers ?1 ?2 by position; sqlite wants them by name.
      const s = db.prepare(sql);
      const named = /\?\d/.test(sql);
      const params = named ? [Object.fromEntries(args.map((v, i) => ['?' + (i + 1), v]).filter(([k]) => sql.includes(k)))] : args;
      if (/^\s*SELECT/i.test(sql)) return { results: s.all(...params).map((r) => ({ ...r })), meta: {} };
      const r = s.run(...params);
      return { results: [], meta: { changes: Number(r.changes) } };
    },
    first() { return this.run().results[0] || null; },
  });
  return {
    prepare: (sql) => { const s = stmt(sql); return s; },
    batch: async (list) => list.map((s) => s.run()),
  };
}

export async function makeWorker() {
  const store = new Map();
  const KV = {
    get: async (k, t) => { const v = store.get(k); return v == null ? null : (t === 'json' ? JSON.parse(v) : v); },
    put: async (k, v) => { store.set(k, v); },
    delete: async (k) => { store.delete(k); },
  };
  const env = { TOKEN_CACHE: KV, LOCKDOWN_DB: d1(), PASS_SECRET: SECRET, BREVO_API_KEY: 'stub' };
  const worker = (await import('../workers/taskhub-reminders/worker.js')).default;
  const raw = (path, init = {}) => worker.fetch(new Request('https://taskhub-reminders.av1.workers.dev' + path, { redirect: 'manual', ...init }), env, {});
  const call = async (path, body, p = pass(), method = 'POST') => {
    const r = await raw(path, { method, headers: { 'Content-Type': 'application/json', ...(p ? { 'X-A1-Pass': p } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    return { status: r.status, body: await r.json() };
  };
  return { env, store, raw, call, worker };
}

export function tally() {
  let ok = 0, bad = 0;
  const t = (name, cond, extra) => {
    if (cond) { ok++; console.log('  ok   ' + name); }
    else { bad++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
  };
  t.done = () => { console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0); };
  return t;
}
