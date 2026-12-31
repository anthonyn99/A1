// Batch 16 HR7: the Scanner agent's report from the PC's beat (lib/hosts.js scanBatch) and what Helios did with each
// Scanner signal (lib/scanner-marks.js); quant-api's slim, paged signal read.
// Run: node --test tests/quant-bot-scanner-agent.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const load = (f) => import(pathToFileURL(path.join(__dirname, '..', f)).href);

test('the scan on the beat becomes the Scanner agent\'s line and one board task per setup worth trading', async () => {
  const H = await load('workers3/quant-bot/lib/hosts.js'), D = await load('workers3/quant-bot/lib/desk.js');
  const b = H.scanBatch({ ok: true, at: 1000, info: { tickers: 35, found: 156, go: 13, watch: 74, lead: [{ id: 'sabc123', symbol: 'NVDA', dir: 'long', setup: 'vwap-reclaim', verdict: 'GO', horizon: 'day' }, { id: '<x>', symbol: 'AMD', verdict: 'GO' }] } });
  assert.equal(b.agents[0].msg, '35 stocks, 156 setups today: 13 GO, 74 WATCH'); assert.equal(b.tasks.length, 1);
  assert.equal(b.tasks[0].subject, 'GO: NVDA long, vwap reclaim'); assert.equal(b.tasks[0].role, 'day');
  assert.equal(D.checkBatch(b), null, 'the Desk takes it');
  // 2026-12-25: a setup from Helios goes by its name, and the line says what the Scanner learned about itself.
  const hx = H.scanBatch({ ok: true, at: 1000, info: { tickers: 35, found: 9, go: 0, watch: 4, helios: 14, learned: 'benched RSI divergence;  holds back day trades against today\'s session', lead: [{ id: 'sabc124', symbol: 'MU', dir: 'long', setup: 'hx-lib-rsi2-dip-10-2-5', name: 'RSI(2) dip', verdict: 'WATCH', horizon: 'swing' }] } });
  assert.equal(hx.agents[0].msg, "35 stocks, 9 setups today: 0 GO, 4 WATCH. 14 setups are Helios's strategies. It benched RSI divergence; holds back day trades against today's session");
  assert.equal(hx.tasks[0].subject, 'WATCH: MU long, RSI2 dip'); assert.equal(D.checkBatch(hx), null);
  const f = H.scanBatch({ ok: false, at: 1000, error: 'Yahoo down' }); assert.equal(f.agents[0].status, 'failed'); assert.equal(D.checkBatch(f), null);
  assert.equal(H.scanBatch(null), null); assert.equal(H.scanBatch({ ok: true, at: 1000 }), null, 'a scan outside the session says nothing');
});
test('marks: an order outranks a skip, a fill outranks an unfilled order, the skip keeps its reason', async () => {
  const { marksOf } = await load('workers3/quant-bot/lib/scanner-marks.js');
  const m = marksOf([{ symbol: 'A', bar_time: 1, status: 'closed' }, { symbol: 'A', bar_time: 1, status: 'failed' }, { symbol: 'B', bar_time: 1, status: 'held' }, { symbol: 'C', bar_time: 1, status: 'failed' }, { symbol: 'D', bar_time: 1, status: 'working' }],
    [{ symbol: 'A', bar_time: 1, why: 'x' }, { symbol: 'E', bar_time: 2, why: 'The stop is too near' }]);
  const of = (s) => m.find((x) => x.symbol === s);
  assert.deepEqual([of('A').did, of('B').did, of('C').did, of('D').did, of('E').did], ['closed', 'in', 'unfilled', 'waiting', 'skipped']);
  assert.equal(of('E').why, 'The stop is too near'); assert.equal(of('E').at, 2);
});
test('quant-api: slim rows carry what the learning reads, `before` pages back, `more` says there is another page', async () => {
  const { DatabaseSync } = require('node:sqlite'); const fs = require('node:fs');
  const { getSignals } = await load('workers2/quant-api/lib/signals.js');
  const db = new DatabaseSync(':memory:'); db.exec(fs.readFileSync(path.join(__dirname, '../workers2/quant-api/migrations/0005_signals.sql'), 'utf8'));
  const now = Date.now(), cols = db.prepare("SELECT name FROM pragma_table_info('signals')").all().map((x) => x.name);
  for (let i = 0; i < 5; i++) {
    const row = { id: 'sabcd' + i, symbol: 'NVDA', setup: 'orb', horizon: 'day', dir: 'long', at: now - i * 1000, expires: now, verdict: 'GO', score: 70, regime: null, by: 'page', created: now, status: 'stopped', done: 1, r: -1,
      body: JSON.stringify({ entry: 100, stop: 99, rr: [1.5, 3], regimeScore: 60, today: { side: 'with', tape: 'rally' }, tape: { spy3: 0.01 }, reviewed: { from: 'GO' }, why: ['long words'] }), grade: JSON.stringify({ closedAt: now, mfe: 0.4, mae: 1, mfe0: 0.4 }) };
    const k = Object.keys(row).filter((x) => cols.includes(x)); db.prepare(`INSERT INTO signals (${k}) VALUES (${k.map(() => '?')})`).run(...k.map((x) => row[x]));
  }
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({ all: async () => ({ results: db.prepare(sql).all(...a) }) }) }) } };
  const get = async (q) => (await getSignals(env, new URL('https://x.test/signals?' + q))).json();
  const a = await get('slim=1&status=done&limit=2'); assert.equal(a.signals.length, 2); assert.equal(a.more, true);
  const { id, ...s } = a.signals[0]; assert.equal(id, 'sabcd0');
  assert.deepEqual(s, { symbol: 'NVDA', setup: 'orb', horizon: 'day', dir: 'long', at: now, expires: now, taken: null, verdict: 'GO', status: 'stopped', done: true, r: -1, entry: 100, stop: 99, rr: [1.5, 3], regimeScore: 60, mfe: 0.4, mae: 1, mfe0: 0.4, today: { side: 'with', tape: 'rally' }, by: 'page', score: 70, tape: { spy3: 0.01 }, reviewed: { from: 'GO' }, closedAt: now });
  const b = await get('limit=10&before=' + (now - 1000)); assert.deepEqual(b.signals.map((x) => x.id), ['sabcd2', 'sabcd3', 'sabcd4']); assert.equal(b.more, undefined); assert.deepEqual(b.signals[0].why, ['long words']);
});
test('the book beside the marks: Tony\'s limits as stored, what is open and on its way, each lane\'s own risk; a changed limit shows at once', async () => {
  const { DatabaseSync } = require('node:sqlite'), fs = require('node:fs'), dir = path.join(__dirname, '../workers3/quant-bot/migrations');
  const { getMarks, bookOf, _dropMarks } = await load('workers3/quant-bot/lib/scanner-marks.js'), { nyClock } = await load('workers3/quant-bot/core/clock.js');
  const db = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  const save = (limits, more = {}) => db.prepare("INSERT INTO bot_settings (at, author, reason, body) VALUES (1, 'tony', 't', ?)").run(JSON.stringify({ mode: 'paper', paused: false, limits, ...more }));
  const bind = (sql, ...a) => ({ bind: (...v) => bind(sql, ...v), first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }) });
  const env = { DB: { prepare: (sql) => bind(sql), batch: async (l) => Promise.all(l.map((q) => q.all())) } };
  save({ book: 5000, maxDeployed: 5000, riskMinPct: 1 });
  const today = nyClock(Date.now()).date, snap = (o) => db.prepare('UPDATE bot_state SET snapshot = ? WHERE id = 1').run(JSON.stringify(o));
  snap({ date: today, dayPnl: -12.5, equity: 4990, peak: 5003, positions: [{ sym: 'CVX', side: 'long', qty: 4, price: 213.79, stop: 199.24, style: 'swing', strategy: 'rs', pnl: -1, order: 'secret' }], pending: [{ sym: 'NET', side: 'long', qty: 1, price: 416, stop: 378, style: 'swing', strategy: 'x' }] });
  db.prepare("UPDATE strategy_life SET size_x = 0.5, conviction = 1 WHERE id = 'scanner-go-day'").run();
  const url = new URL('https://x.test/scanner/marks?days=5'), read = async () => (await getMarks(env, url)).json();
  _dropMarks(); let b = (await read()).book;
  assert.equal(b.limits.book, 5000); assert.equal(b.limits.maxPosition, 1500); assert.equal(b.dayPnl, -12.5); assert.equal(b.mode, 'paper'); assert.equal(b.paused, false);
  assert.deepEqual(b.positions.map((p) => p.sym + p.qty), ['CVX4', 'NET1']); assert.equal('order' in b.positions[0], false);
  const go = b.lanes.find((l) => l.id === 'scanner-go-day'); assert.deepEqual([go.verdicts, go.horizon, go.riskPct, go.sizeX, go.maxPositions], [['GO'], 'day', 0.75, 0.5, 3]);
  assert.equal(b.lanes.filter((l) => l.id === 'scanner-go-day').length, 1); assert.ok(!b.lanes.some((l) => /session/.test(l.id)), 'a lane in shadow sizes nothing');
  save({ book: 20000, maxDeployed: 9000, maxPosition: 3000, riskMinPct: 1 }, { paused: true });
  b = (await read()).book; assert.equal(b.limits.book, 20000); assert.equal(b.paused, true);
  snap({ date: '2026-01-02', dayPnl: -400, positions: [] }); assert.equal((await bookOf(env.DB)).dayPnl, 0, 'an earlier day\'s loss is not today\'s');
  // A book that cannot be read never takes the marks with it.
  const broken = { DB: { ...env.DB, prepare: (sql) => { if (/bot_settings/.test(sql)) throw new Error('down'); return bind(sql); } } };
  const j = await (await getMarks(broken, url)).json(); assert.equal(j.ok, true); assert.ok(Array.isArray(j.marks)); assert.equal('book' in j, false);
  db.close();
});
