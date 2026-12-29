// quant-api /signal-days (lib/signal-days.js): the Scanner's record per session and verdict, on a real SQLite with every
// migration applied. Run: node tests/quant-signal-days.test.js
'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { pathToFileURL } = require('url'), { DatabaseSync } = require('node:sqlite');
const QA = path.join(__dirname, '..', 'workers2', 'quant-api'), MIG = path.join(QA, 'migrations');

function d1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
  const stmt = (q, a = []) => ({ bind: (...b) => stmt(q, b), q, a });
  return { prepare: (q) => stmt(q), batch: async (l) => l.map(({ q, a }) => {
    const p = sql.prepare(q); if (/^SELECT/.test(q)) return { results: p.all(...a).map((x) => ({ ...x })) };
    return { results: [], meta: { changes: Number(p.run(...a).changes) } }; }) };
}
const row = (o = {}) => ({ day: '2026-12-28', horizon: 'day', verdict: 'GO', n: 4, entered: 2, won: 1, net: 0.42, gross: 0.5, missed: 1, open: 1, bad: 0, ...o });
const put = (body) => new Request('https://x/signal-days', { method: 'PUT', body: JSON.stringify(body) });
const get = (q = '') => new URL('https://x/signal-days' + q);

test('/signal-days', async (t) => {
  const M = await import(pathToFileURL(path.join(QA, 'lib', 'signal-days.js')).href), env = { DB: d1() };
  const send = async (b) => (await M.putSignalDays(env, put(b))).json(), read = async (q) => (await M.getSignalDays(env, get(q))).json();
  await t.test('rows and notes come back as sent, oldest first', async () => {
    const j = await send({ days: [row(), row({ day: '2026-12-24', verdict: 'NO-GO' })], notes: { '2026-12-28': { movers: 3, caught: 1, missed: [], changes: [] } } });
    assert.equal(j.changed, 3);
    const g = await read('?since=2026-12-01');
    assert.deepEqual(g.days, [row({ day: '2026-12-24', verdict: 'NO-GO' }), row()]); assert.equal(g.notes['2026-12-28'].movers, 3);
  });
  await t.test('the same rows again write nothing; a late grade changes only its row', async () => {
    assert.equal((await send({ days: [row(), row({ day: '2026-12-24', verdict: 'NO-GO' })], notes: { '2026-12-28': { movers: 3, caught: 1, missed: [], changes: [] } } })).changed, 0);
    assert.equal((await send({ days: [row({ open: 0, entered: 3, net: 1.2 }), row({ day: '2026-12-24', verdict: 'NO-GO' })] })).changed, 1);
    assert.equal((await read('?since=2026-12-28')).days[0].net, 1.2);
  });
  await t.test('bad rows are refused whole', async () => {
    for (const b of [{ days: [row({ verdict: 'MAYBE' })] }, { days: [row({ n: -1 })] }, { days: [row({ net: null })] }, { days: [row({ day: 'x' })] }, { notes: { x: {} } }]) await assert.rejects(M.putSignalDays(env, put(b)), (e) => e.status === 400);
    await assert.rejects(M.getSignalDays(env, get('?since=soon')), (e) => e.status === 400);
  });
});
