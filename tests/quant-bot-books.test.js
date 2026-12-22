// Batch 16 HR8: Helios's stored trades against Alpaca's fills (lib/books.js), and which exit reason a trade shows.
// Run: node --test tests/quant-bot-books.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const load = (f) => import(pathToFileURL(path.join(__dirname, '..', f)).href);
const AT = Date.parse('2026-12-16T15:00:00Z'), NOW = Date.parse('2026-12-16T21:20:00Z');   // 10:00 AM and 4:20 PM New York

function book() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bot_order_intents (client_id TEXT PRIMARY KEY, symbol TEXT, status TEXT, requested INTEGER, opened INTEGER, broker_id TEXT, close_id TEXT, order_body TEXT);
    CREATE TABLE bot_fills (id TEXT PRIMARY KEY, client_id TEXT, ts INTEGER, qty REAL, price REAL, side TEXT);
    CREATE TABLE bot_events (id INTEGER PRIMARY KEY, event_key TEXT UNIQUE);
    CREATE TABLE bot_state (id INTEGER PRIMARY KEY, snapshot TEXT);
    CREATE TABLE bot_meta (k TEXT PRIMARY KEY, v TEXT, at INTEGER);
    INSERT INTO bot_state VALUES (1, '{"startingEquity":1000}');
    INSERT INTO bot_order_intents VALUES ('a','NVDA','closed',${AT},${AT},'o-in','o-out',NULL);
    INSERT INTO bot_fills VALUES ('f1','a',${AT},3,100,'sell'),('f2','a',${AT + 60000},2,99,'buy'),('f3','a',${AT + 61000},1,99,'buy');
    INSERT INTO bot_events (event_key) VALUES ('fill-f1'),('fill-f2'),('fill-f3');`);
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), all: async () => ({ results: db.prepare(sql).all(...args) }), first: async () => db.prepare(sql).get(...args) || null, run: async () => db.prepare(sql).run(...args) });
  return { raw: db, DB: { prepare: (sql) => stmt(sql), batch: (list) => Promise.all(list.map((s) => s.all())) } };
}
const fill = (id, side, qty, price, ms = 0) => ({ id, symbol: 'NVDA', side, qty: String(qty), price: String(price), transaction_time: new Date(AT + ms).toISOString() });
const broker = (fills, o = {}) => ({ fillsAll: async () => ({ fills, complete: true, ...o }), account: async () => ({ equity: '1002.5' }), positions: async () => [] });
const ALL = [fill('f1', 'sell_short', 3, 100), fill('f2', 'buy', 2, 99, 60000), fill('f3', 'buy', 1, 99, 61000)];

test('the books agree: a short sale counts as a sale, partial fills add up, the account\'s fees are left over', async () => {
  const { checkBooks } = await load('workers3/quant-bot/lib/books.js'), env = book();
  const r = await checkBooks(env, broker(ALL), NOW);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.deepEqual(r.money, { account: 2.5, record: 3, other: -0.5 }); assert.deepEqual(r.fills, { broker: 3, stored: 3 });
});
test('a fill the record lacks, a trade that does not balance and a fill missing from Activity are each named', async () => {
  const { checkBooks } = await load('workers3/quant-bot/lib/books.js'), env = book();
  env.raw.exec("DELETE FROM bot_fills WHERE id = 'f3'; DELETE FROM bot_events WHERE event_key = 'fill-f2';");
  const r = await checkBooks(env, broker(ALL), NOW);
  assert.equal(r.ok, false); assert.equal(r.differs.length, 1); assert.equal(r.differs[0].key, 'NVDA buy 2026-12-16'); assert.deepEqual(r.unbalanced, ['a']); assert.deepEqual(r.unlisted, ['f2']);
  assert.match(r.words, /Alpaca 3, stored 2/); assert.match(r.words, /do not balance/); assert.match(r.words, /no line in Activity/);
});
test('audit 2026-12-22 finding 8: an unexplained cash residual and a fill stored under the wrong trade are each named', async () => {
  const { checkBooks, booksWords, MONEY_TOL } = await load('workers3/quant-bot/lib/books.js'), env = book();
  assert.equal(booksWords({ differs: [], unbalanced: [], unlisted: [], money: { other: -1.48 } }), null, 'fees alone are not a difference');
  assert.match(booksWords({ differs: [], unbalanced: [], unlisted: [], money: { other: 1000 } }), /differs from the record by \$1000\.00/);
  assert.ok(MONEY_TOL >= 1 && MONEY_TOL <= 10);
  const own = ALL.map((f, i) => ({ ...f, order_id: i ? 'o-out' : 'o-in' }));
  assert.equal((await checkBooks(env, broker(own), NOW)).ok, true, 'each fill is its own trade\'s order');
  const swapped = own.map((f, i) => (i === 2 ? { ...f, order_id: 'someone-else' } : f));
  const r = await checkBooks(env, broker(swapped), NOW);
  assert.equal(r.ok, false); assert.deepEqual(r.misattributed, ['a']); assert.match(r.words, /belong to a different order/);
});
test('the nightly step runs once, after 4:15 PM on a trading day, and never calls an unfinished read a match', async () => {
  const { booksTick } = await load('workers3/quant-bot/lib/books.js'), env = book(); let reads = 0;
  const b = () => { reads++; return broker(ALL); };
  assert.equal(await booksTick(env, AT, b), undefined, 'before the close');
  assert.equal(await booksTick(env, Date.parse('2026-12-19T21:20:00Z'), b), undefined, 'a Saturday');
  assert.equal(await booksTick(env, NOW, () => broker(ALL, { complete: false })), 'Alpaca\'s fills could not be read to the end');
  assert.equal(await booksTick(env, NOW, b), null); assert.equal(await booksTick(env, NOW + 60000, b), undefined); assert.equal(reads, 1);
  const { jobOf } = await load('workers3/quant-bot/lib/issues.js'); assert.equal(jobOf('books').agent, 'guardian'); assert.equal(jobOf('outlook').label, 'Daily outlook');
});
test('Alpaca\'s fills are read page by page', async () => {
  const { alpacaBroker } = await load('workers3/quant-bot/lib/alpaca.js'), asked = [];
  const rows = Array.from({ length: 130 }, (_, i) => ({ id: 'x' + i }));
  const b = alpacaBroker({ key: 'k', secret: 's', trade: 'https://t.test' }, async (u) => { const q = new URL(u).searchParams, t = q.get('page_token'); asked.push(t); const i = t ? rows.findIndex((r) => r.id === t) + 1 : 0; return { ok: true, status: 200, json: async () => rows.slice(i, i + 100) }; });
  const r = await b.fillsAll(0); assert.equal(r.fills.length, 130); assert.equal(r.complete, true); assert.deepEqual(asked, [null, 'x99']);
  assert.equal((await b.fillsAll(0, 1)).complete, false);
});
test('a trade shows its own exit, not the next trade\'s in the same stock', async () => {
  const { exitOf } = await load('workers3/quant-bot/lib/lifecycle.js');
  const ev = [{ kind: 'exit', event_key: 'fill-f2', ts: 100, why: 'mine' }, { kind: 'exit', event_key: 'fill-z', ts: 90000, why: 'the next one' }];
  const t = { status: 'closed', closed: 100, fills: [{ id: 'f1' }, { id: 'f2' }] };
  assert.equal(exitOf(ev, t).why, 'mine'); assert.equal(exitOf(ev, { ...t, fills: [{ id: 'old' }] }).why, 'mine', 'an older fill with no key: the last line before it closed');
  assert.equal(exitOf([], t), undefined);
});
