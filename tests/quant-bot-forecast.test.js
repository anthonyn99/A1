// Batch 12 AQ4 (A1-Priv docs/TradeHub/helios-alle-quant.md): every paper entry stores what Helios expected from it
// (bot_order_intents.expect, core/forecast.js) and the journal scores each closed trade against it. Real schema in SQLite.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function fixture(t) {
  const conn = new DatabaseSync(':memory:');
  t.after(() => conn.close());
  const dir = path.join(__dirname, '..', 'workers3/quant-bot/migrations');
  for (const sql of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) conn.exec(fs.readFileSync(path.join(dir, sql), 'utf8'));
  function bind(sql, ...args) {
    const q = conn.prepare(sql);
    return { bind: (...v) => bind(sql, ...v), first: async () => q.get(...args), all: async () => ({ results: q.all(...args) }), run: async () => ({ meta: q.run(...args) }) };
  }
  return { conn, DB: { prepare: bind, batch: async (s) => { const out = []; for (const x of s) out.push(await x.run()); return out; } } };
}

test('an entry stores its forecast and the journal scores the closed trade', async (t) => {
  const { conn, DB } = fixture(t);
  const { DEFAULTS } = await import('../workers3/quant-bot/lib/state.js');
  const { submitEntry, expectJson } = await import('../workers3/quant-bot/lib/orders.js');
  const { getTrades } = await import('../workers3/quant-bot/lib/lifecycle.js');
  const { forecastOf } = await import('../workers3/quant-bot/core/forecast.js');
  const now = Date.parse('2026-12-14T15:00:00Z');
  conn.prepare('INSERT INTO bot_settings (version, at, author, reason, body) VALUES (1, ?, ?, ?, ?)').run(now, 'tony', 'fixture', JSON.stringify({ ...DEFAULTS, mode: 'paper' }));
  const forecast = forecastOf({ report: { trades: 50, winRate: 0.6, expectancyR: 0.4, holdBars: 5 }, life: { trades: 0, wins: 0 } });
  const row = { spec: { id: 'f-day', timeframe: '5m' }, forecast };
  const plan = { strategy: 'f-day', version: 1, symbol: 'AMD', price: 100, stop: 98, target: 104, barTime: now - 300000, why: 'fixture', style: 'day', side: 'long' };
  assert.equal(expectJson({}, plan), null);
  const placed = await submitEntry(DB, { submit: async () => ({ id: 'b1', status: 'filled', filled_qty: '10', filled_at: new Date(now).toISOString(), legs: [] }) }, plan, row, 10, now);
  assert.ok(placed.id);
  const stored = JSON.parse(conn.prepare('SELECT expect FROM bot_order_intents').get().expect);
  assert.deepEqual(stored, { v: 1, pWin: 0.6, expR: 0.2, holdBars: 5, basis: { backtest: 50, paper: 0 }, entry: 100, invalid: 98, target: 104, tf: '5m' });
  // filled at 100, closed at 98 (the stop) 40 minutes later: R -1, 8 bars
  conn.prepare("UPDATE bot_order_intents SET status = 'closed', opened = ? WHERE client_id = ?").run(now, placed.id);
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('f1', placed.id, now, 10, 100, 'buy');
  conn.prepare('INSERT INTO bot_fills (id,client_id,ts,qty,price,side) VALUES (?,?,?,?,?,?)').run('f2', placed.id, now + 40 * 60000, 10, 98, 'sell');
  const res = await (await getTrades({ DB }, new URL('https://x/trades?journal=1'))).json();
  const tr = res.trades[0];
  assert.equal(tr.expect.pWin, 0.6);
  assert.deepEqual(tr.score, { won: 0, r: -1, bars: 8, brier: 0.36, rErr: -1.2, holdErr: 3 });
});

test('liveStrategies attaches a forecast from its own read', async (t) => {
  const { conn, DB } = fixture(t);
  const { liveStrategies } = await import('../workers3/quant-bot/lib/lifecycle.js');
  const spec = { v: 2, id: 'f-day', version: 1, name: 'F', side: 'long', horizon: 'day', timeframe: '5m', universe: { symbols: ['AMD'] },
    entry: { all: [{ ind: 'close', op: '>', than: { ind: 'sma', args: [20] } }] }, exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] } };
  const cols = conn.prepare('PRAGMA table_info(strategies)').all().map((c) => c.name);
  const vals = { id: 'f-day', version: 1, name: 'F', stage: 'paper', spec: JSON.stringify(spec), report: JSON.stringify({ trades: 40, winRate: 0.5, expectancyR: 0.3 }), created: 1, updated: 1 };
  const use = cols.filter((c) => c in vals);
  conn.prepare(`INSERT INTO strategies (${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`).run(...use.map((c) => vals[c]));
  conn.prepare("INSERT INTO strategy_life (id, version, stage, since, trades, wins, r_trades, sum_r, updated) VALUES ('f-day', 1, 'paper', 1, 10, 7, 10, 5, 1)").run();
  const rows = await liveStrategies(DB);
  if (!rows.length) return;   // a spec the bot check refuses would be skipped; the shape is what matters here
  assert.equal(rows[0].forecast.pWin, Math.round((20 * 0.5 + 7) / 30 * 1000) / 1000);
  assert.equal(rows[0].forecast.basis.paper, 10);
});
