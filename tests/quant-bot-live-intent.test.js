// The Live Desk's decisions (Batch 7 F8; A1-Priv docs/TradeHub/quant-roles.md): quant-bot POST /trader/intent
// (workers3/quant-bot/lib/live-intent.js) trusts only the market facts, takes every strategy field from its own row, and
// hands the rest to the same serial cycle; the cron steps back from Day/Scalp entries while the Live Desk beats.
// REAL SQLite D1 with every migration; a fake broker clock; the cycle is a spy.
//
// Run: node tests/quant-bot-live-intent.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('crypto');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map((s) => s.run())) };
}
const DAY = '2026-11-25', NOW = Date.parse(DAY + 'T15:00:00Z');   // 10:00 New York, a Wednesday
const spec = (id, extra = {}) => ({ v: 2, id, version: 1, name: id, thesis: 'fixture', horizon: 'day', timeframe: '5m', side: 'long', maxPositions: 2,
  universe: { symbols: ['AMD'] }, entry: { all: [{ ind: 'close', op: '>', than: { ind: 'vwap' } }] },
  exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] }, sizing: { kind: 'conviction', min: 0.25, max: 1 },
  window: { start: '09:35', end: '15:30' }, flattenBy: null, earningsBlackout: true, from: 'max', to: DAY, rebalance: 'none',
  costs: { slippageCents: 1, fees: 'webull' }, benchmark: 'SPY', ...extra });
const broker = (open = true) => ({
  clock: async () => ({ timestamp: new Date(NOW).toISOString(), is_open: open }),
  calendar: async () => [{ date: DAY, open: '09:30', close: '16:00' }],
});
const KEY = 'orca_sk_test_tony_key_live_1';

(async () => {
  const L = await import(pathToFileURL(path.join(WDIR, 'lib', 'live-intent.js')).href);
  const W = await import(pathToFileURL(path.join(WDIR, 'worker.js')).href);
  const db = realD1();
  db.sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('day-a', 2, 'h-a', 'day-a', 'paper', JSON.stringify(spec('day-a', { version: 2 })), '{"pass":true}', '[]', '{}', 1, 1);
  const env = { DB: db, ALLOWED_KEYS: createHash('sha256').update(KEY).digest('hex') };
  const bar = NOW - 5 * 60_000;   // the 9:55 bar, closed at 10:00
  const good = { symbol: 'AMD', strategy: 'day-a', version: 2, side: 'long', price: 100, stop: 98, target: 104, barTime: bar, why: 'close above VWAP at $100.00',
    maxPositions: 99, riskPct: 9, window: { start: '00:00', end: '23:59' } };

  console.log('\nOne candidate');
  const rows = [{ id: 'day-a', version: 2, stage: 'paper', spec: spec('day-a', { version: 2 }), conviction: 0.5, sizeX: 1 }];
  let t = L.trustedCandidate(good, rows, NOW);
  ok('a fresh Day candidate is taken', !t.refuse && t.strategy === 'day-a' && t.price === 100 && t.live === true, JSON.stringify(t));
  ok('the strategy\'s own caps, window and risk come from quant-bot, never the request', t.maxPositions === 2 && t.window.start === '09:35' && t.riskPct !== 9);
  ok('the journal says it was the Live Desk', /\(Live Desk\)$/.test(t.why));
  const refuse = (patch, re, name) => { const r = L.trustedCandidate({ ...good, ...patch }, rows, NOW); ok(name, r.refuse && re.test(r.refuse), r.refuse); };
  refuse({ strategy: 'nope' }, /not on paper/, 'an unknown strategy is refused');
  refuse({ version: 1 }, /not the live 2/, 'an old version is refused');
  refuse({ symbol: 'TSLA' }, /not in its universe/, 'a symbol outside its universe is refused');
  refuse({ side: 'short' }, /side short/, 'the wrong side is refused');
  refuse({ barTime: NOW - 20 * 60_000 }, /just closed/, 'an old bar is refused');
  refuse({ barTime: NOW + 60_000 }, /just closed/, 'a bar from the future is refused');
  refuse({ stop: 101 }, /wrong side/, 'a stop above a long entry is refused');
  refuse({ stop: 50 }, /over 20%/, 'a stop over 20% away is refused');
  refuse({ target: 99 }, /target is on the wrong side/, 'a target below a long entry is refused');
  refuse({ price: 'x' }, /positive numbers/, 'a price that is not a number is refused');
  const swing = [{ ...rows[0], spec: spec('day-a', { version: 2, horizon: 'swing', timeframe: '1d', window: null }) }];
  const s = L.trustedCandidate(good, swing, NOW);
  ok('a swing strategy stays the cron\'s', s.refuse && /cron's/.test(s.refuse), s.refuse);

  console.log('\nThe route');
  const calls = [];
  const execute = async (input) => { calls.push(input); return { checked: true }; };
  const post = async (b, opts = {}) => (await L.postIntent(env, b, { now: NOW, broker: broker(), cache: null, execute, ...opts })).json();
  ok('nothing to do → 400', (await L.postIntent(env, { outcomes: [] }, { now: NOW, broker: broker(), cache: null, execute })).status === 400);
  let r = await post({ outcomes: [good, { ...good, symbol: 'TSLA' }] });
  ok('a good candidate goes to the serial cycle; the bad one is listed', r.ok && r.acted && r.entries === 1 && r.refused.length === 1 && calls.length === 1, JSON.stringify(r));
  ok('the cycle gets the trusted candidate and the market session', calls[0].outcomes[0].maxPositions === 2 && calls[0].session.open === true && calls[0].exits.length === 0);
  r = await post({ outcomes: [{ ...good, symbol: 'TSLA' }] });
  ok('nothing good: no cycle at all (no broker calls)', r.ok && r.acted === false && calls.length === 1);
  r = await post({ outcomes: [good] }, { broker: broker(false) });
  ok('market closed: skipped, no cycle', r.skipped === 'market closed' && calls.length === 1);
  db.sql.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run('nc-day-a-2-AMD-1', 'AMD', 'day-a', 2, 'long', 'day', 1, 100, 98, 104, bar - 3600_000, bar - 3600_000, 'held', 'fixture', '{}');
  r = await post({ exits: [{ id: 'nc-day-a-2-AMD-1', why: 'Signal exit at $1.00' }, { id: 'nc-unknown', why: 'x' }], trails: [{ id: 'nc-day-a-2-AMD-1', stop: 99, why: 'breakeven' }] });
  ok('exits and trails only for held Day/Scalp positions', r.exits === 1 && r.trails === 1 && r.refused.length === 1 && calls.at(-1).exits[0].exit === true && calls.at(-1).trails[0].stop === 99, JSON.stringify(r));
  ok('the route needs the key', (await W.default.fetch(new Request('https://quant-bot.test/trader/intent', { method: 'POST', body: '{}' }), env)).status === 401);

  console.log('\nLive gets its share of what paper takes');
  const mock = realD1();
  const lenv = { ...env, LIVE_DB: mock, LIVE_ALPACA_KEY: 'k', LIVE_ALPACA_SECRET: 's' }, lcalls = [];
  const both = async (b, executeLive = async (i) => { lcalls.push(i); return { checked: true }; }) => (await L.postIntent(lenv, b, { now: NOW, broker: broker(), cache: null, execute, executeLive })).json();
  mock.batch = async (l) => Promise.all(l.map((s) => s.all()));
  r = await both({ outcomes: [good] });
  ok('nothing on it: the live book is never called', r.acted && !lcalls.length && !('live' in r));
  mock.sql.prepare("INSERT INTO live_enroll (strategy,version,status,step,enrolled,author,updated) VALUES ('day-a',2,'live',0.5,1,'tony',1)").run();
  r = await both({ outcomes: [good] });
  ok('an enrolled Day strategy: the same trusted entry, at its step; paper\'s own carries none', lcalls.length === 1 && lcalls[0].outcomes[0].step === 0.5 && lcalls[0].outcomes[0].maxPositions === 2 && calls.at(-1).outcomes[0].step === undefined && r.live.checked === true, JSON.stringify(r));
  mock.sql.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES ('nc-only-live','AMD','day-a',2,'long','day',1,100,98,104,1,1,'held','fixture','{}')").run();
  r = await both({ exits: [{ id: 'nc-only-live', why: 'Signal exit' }] });
  ok('an exit for a position only the live book still holds reaches it', r.exits === 1 && lcalls.length === 2 && lcalls[1].exits[0].id === 'nc-only-live');
  r = await both({ outcomes: [good] }, async () => { throw new Error('down'); });
  ok('a failing live book never fails paper\'s answer', r.ok && r.acted && r.result.checked === true && r.live.reason === 'down', JSON.stringify(r));

  console.log('\nThe cron steps back while the Live Desk beats');
  ok('no beat: not fresh', !(await L.liveFresh(env, NOW)));
  db.sql.prepare("INSERT INTO bot_meta (k, v, at) VALUES ('host:live', '{}', ?)").run(NOW - 60_000);
  ok('a beat a minute old: fresh', await L.liveFresh(env, NOW));
  ok('a beat four minutes old: quiet (the cron takes Day/Scalp back)', !(await L.liveFresh(env, NOW + 3 * 60_000)));
  const tick = fs.readFileSync(path.join(WDIR, 'lib', 'paper-tick.js'), 'utf8');
  ok('the tick filters only Day/Scalp ENTRIES, never the held positions\' exits',
    /entryRows = active\.filter\(\(row\) => \(regimeAllows\(row\.spec, regime\.label\) \|\| tapeCanLift\(row\.spec\)\) && !\(live && LIVE_STYLES\.includes\(styleOf\(row\.spec\)\)\)\)/.test(tick)
    && /packsOf\(groups, entryRows, held, entrySession\)\.map\(\(\[group, pack, own\]\) => inspect\(group, pack, now, entrySession, own\)\)/.test(tick));

  console.log('What the Live Desk reads');
  db.sql.prepare('INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('gated-c', 1, 'h-c', 'gated-c', 'gated', JSON.stringify(spec('gated-c')), '{"pass":true}', '[]', '{}', 1, 1);
  const lv = await (await L.getLive(env, { now: NOW, broker: broker() })).json();
  ok('GET /trader/live: the paper Day/Scalp rows the cron trades, nothing gated', lv.ok && lv.strategies.length === 1 && lv.strategies[0].id === 'day-a' && lv.strategies[0].version === 2 && lv.date === DAY, JSON.stringify(lv).slice(0, 200));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
