// Batch 5 D8b (A1-Priv docs/TradeHub/quant-desk.md): the weekly "what I learned" review on the week's last brief,
// against the real quant-bot schema in SQLite; and the size step's alert.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const brief = import('../workers3/quant-bot/lib/brief.js');
const learned = import('../workers3/quant-bot/lib/learned.js');
const outbox = import('../workers3/quant-bot/lib/outbox.js');
const MON = '2026-11-30', WED = '2026-12-02', FRI = '2026-12-04';
const ny = (day, hhmm) => Date.parse(`${day}T${hhmm}:00-05:00`);

function fixture(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  function bind(sql, ...args) {
    const query = conn.prepare(sql);
    return { bind: (...values) => bind(sql, ...values), first: async () => query.get(...args), all: async () => ({ results: query.all(...args) }), run: async () => ({ meta: query.run(...args) }) };
  }
  return { conn, DB: { prepare: bind } };
}
function addTrade(conn, id, sym, pnl, at) {
  const cid = `nc-${id}-1-${sym}-${at}`;
  conn.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, sym, id, 1, 'long', 'day', 1, 100, 90, 120, at, at, 'closed', 'fixture', '{}');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('o' + cid, cid, at, 1, 100, 'buy');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('c' + cid, cid, at + 60000, 1, 100 + pnl, 'sell');
}
const lesson = (conn, hash, title, metrics, at, body = '') => conn.prepare("INSERT INTO brain (id, kind, family, hash, title, body, metrics, source, count, first_at, at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
  .run('lesson:' + hash, 'lesson', null, hash, title, body, JSON.stringify(metrics), 'self', 1, at, at);

test('the review lists the week\'s mistakes, fixes kept and dropped, size steps, and how the hit rate moved', async (t) => {
  const { learnedWeek } = await learned;
  const { conn, DB } = fixture(t);
  lesson(conn, 'mistake:orb:stop', 'ORB: stop too tight', { affected: 14, n: 22, costR: 3.1 }, ny(WED, '17:40'));
  lesson(conn, 'mistake:vwap:time:open', 'VWAP: first hour', { affected: 11, costR: 5.2 }, ny(WED, '17:41'));
  lesson(conn, 'tune:orb:v2:stop', 'ORB: wider stop kept', { tune: 1, kept: true }, ny(WED, '17:42'), 'kept as version 2');
  lesson(conn, 'tune:vwap:time:open', 'VWAP: skip first hour dropped', { tune: 1, kept: false }, ny(WED, '17:43'));
  lesson(conn, 'mistake:old:stop', 'Old: last month', { affected: 30, costR: 9 }, ny('2026-11-02', '17:40'));   // not this week
  lesson(conn, 'study:x', 'A study lesson', {}, ny(WED, '12:00'));                                              // not a learning lesson
  conn.prepare("INSERT INTO bot_events (event_key, ts, day, kind, strategy, version, why) VALUES (?,?,?,?,?,?,?)").run('size-orb-1-' + WED, ny(WED, '16:05'), WED, 'stage', 'orb', 1, 'Trading smaller from tomorrow: 3 losses in a row');
  addTrade(conn, 'orb', 'AMD', 10, ny(MON, '10:00'));
  addTrade(conn, 'orb', 'NVDA', -10, ny(WED, '10:00'));
  addTrade(conn, 'orb', 'MU', 20, ny(FRI, '10:00'));
  addTrade(conn, 'orb', 'AMD', -10, ny('2026-11-17', '10:00'));   // the four weeks before
  addTrade(conn, 'orb', 'AMD', -10, ny('2026-11-18', '10:00'));
  const w = await learnedWeek(DB, MON, FRI);
  assert.deepEqual(w.mistakes.map((m) => m.title), ['VWAP: first hour', 'ORB: stop too tight'], 'costliest first, only this week\'s');
  assert.equal(w.mistakes[1].n, 14);
  assert.deepEqual(w.kept.map((x) => x.title), ['ORB: wider stop kept']);
  assert.deepEqual(w.dropped.map((x) => x.title), ['VWAP: skip first hour dropped']);
  assert.deepEqual(w.size, [{ id: 'orb', why: 'Trading smaller from tomorrow: 3 losses in a row' }]);
  assert.equal(w.lessons, 6);
  assert.deepEqual(w.now, { trades: 3, winRate: 0.67, avgR: 0.67 });
  assert.deepEqual(w.before, { trades: 2, winRate: 0, avgR: -1 });
  assert.equal(w.summary, 'Found 2 repeated mistakes; tried 2 fixes: 1 kept for shadow, 1 dropped; 1 size step. Won 67% of 3 trades (0% the four weeks before), +0.67 R a trade (was -1.00 R).');
});

test('a quiet week says so; the Friday brief carries the review', async (t) => {
  const { reviewOf, rateOf } = await learned;
  const quiet = reviewOf([], [], rateOf([]), rateOf([]), 0);
  assert.equal(quiet.summary, 'Found no mistake that repeats more than chance.');
  const { briefTick } = await brief;
  const { conn, DB } = fixture(t);
  conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (?,?,?,?,?)').run(1, 1, 'tony', 'fixture', JSON.stringify({ mode: 'paper' }));
  lesson(conn, 'mistake:orb:stop', 'ORB: stop too tight', { affected: 14, costR: 3.1 }, ny(WED, '17:40'));
  addTrade(conn, 'orb', 'AMD', 10, ny(FRI, '10:00'));
  const broker = { bars: async () => ({ SPY: [] }) };
  await briefTick({ DB }, ny(FRI, '17:15'), { broker });
  const b = JSON.parse(conn.prepare('SELECT body FROM bot_briefs WHERE day = ?').get(FRI).body);
  assert.equal(b.week.learned.mistakes.length, 1);
  assert.match(b.week.learned.summary, /^Found 1 repeated mistake. Won 100% of 1 trades/);
  await briefTick({ DB }, ny(WED, '17:15'), { broker });
  assert.equal(JSON.parse(conn.prepare('SELECT body FROM bot_briefs WHERE day = ?').get(WED).body).week, undefined, 'only the week\'s last day');
});

test('a size step alerts as "trading smaller" / "size back up" and reads as a size change in the brief', async () => {
  const { eventItem, stageOf } = await outbox;
  const ev = (why) => eventItem({ id: 7, kind: 'stage', event_key: 'size-orb-1-' + WED, strategy: 'orb', ts: 1, why });
  assert.equal(ev('Trading smaller from tomorrow: 3 losses').title, 'Neo Cortex: orb trading smaller');
  assert.equal(ev('Size back up: recovering').title, 'Neo Cortex: orb size back up');
  assert.equal(stageOf('size-orb-1-' + WED), 'size');
  assert.equal(stageOf('stage-orb-1-paused-' + WED), 'paused');
});
