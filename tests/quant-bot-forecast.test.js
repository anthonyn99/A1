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
  const { withDefaults } = await import('../workers3/quant-bot/core/strategy.js');
  const spec = withDefaults({ maxPositions: 2, v: 2, id: 'f-day', version: 1, name: 'F', side: 'long', horizon: 'day', timeframe: '5m', universe: { symbols: ['AMD'] },
    entry: { all: [{ ind: 'close', op: '>', than: { ind: 'sma', args: [20] } }] }, exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] } }).spec;
  conn.prepare("INSERT INTO strategies (id, version, hash, name, stage, spec, gate, edits, report, created, updated) VALUES ('f-day', 1, 'hf', 'F', 'paper', ?, '{}', '[]', ?, 1, 1)")
    .run(JSON.stringify(spec), JSON.stringify({ trades: 40, winRate: 0.5, expectancyR: 0.3 }));
  conn.prepare("INSERT INTO strategy_life (id, version, stage, since, trades, wins, r_trades, sum_r, updated) VALUES ('f-day', 1, 'paper', 1, 10, 7, 10, 5, 1)").run();
  const rows = await liveStrategies(DB);
  assert.equal(rows.length, 1, 'the fixture spec must pass the bot check');
  assert.equal(rows[0].forecast.pWin, Math.round((20 * 0.5 + 7) / 30 * 1000) / 1000);
  assert.equal(rows[0].forecast.basis.paper, 10);
});

test('AQ5: the weekly review scores forecasts by desk and names one thing to try, never "trade more"', async () => {
  const { forecastRows, forecastReview } = await import('../workers3/quant-bot/lib/learned.js');
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const id = 'c' + i, win = i < 12;   // forecast 70%, won 30%
    const e = JSON.stringify({ pWin: 0.7, expR: 0.3 });
    rows.push({ client_id: id, style: 'day', side: 'long', entry_price: 100, stop: 99, expect: e, fside: 'buy', qty: 1, price: 100 });
    rows.push({ client_id: id, style: 'day', side: 'long', entry_price: 100, stop: 99, expect: e, fside: 'sell', qty: 1, price: win ? 102 : 99 });
  }
  const fr = forecastRows(rows);
  assert.equal(fr.length, 40);
  assert.deepEqual(fr[0], { style: 'day', pWin: 0.7, expR: 0.3, won: 1, r: 2 });
  const rv = forecastReview(fr, []);
  assert.equal(rv.desks.day.verdict, 'over-confident');
  assert.match(rv.tryNext, /^Day forecast 70% wins and won 30%: trust its backtests less/);
  for (const text of [rv.tryNext, forecastReview([], []).tryNext, forecastReview([], [{ title: 'Entering into the close' }]).tryNext]) {
    assert.doesNotMatch(text, /trade more|more trades|loosen|raise the|real money|go live/i);
  }
  assert.equal(forecastReview([], [{ title: 'Entering into the close' }]).tryNext, 'Fix the costliest repeated mistake: Entering into the close.');
});

test('AQ5: calibrated conviction needs a payoff and ramps in; the old rule is one setting away', async () => {
  const { calibratedOf } = await import('../workers3/quant-bot/lib/lifecycle.js');
  const { LIFE_DEFAULTS, LIFE_RANGES } = await import('../workers3/quant-bot/lib/life-rules.js');
  assert.equal(LIFE_DEFAULTS.calibratedSizing, 1);
  assert.deepEqual(LIFE_RANGES.calibratedSizing, [0, 1, true]);
  assert.equal(calibratedOf([{ r: 1 }, { r: 2 }], null).conviction, 0);   // no loss yet: no payoff, no conviction
  const t = Array.from({ length: 30 }, (_, i) => ({ r: i % 2 ? 2 : -1 }));    // 50% at 2:1
  const c = calibratedOf(t, { trades: 40, winRate: 0.5 });
  assert.equal(c.payoff, 2); assert.equal(c.n, 30); assert.equal(c.pWin, 0.5);
  assert.equal(c.conviction, 1);   // Kelly 0.25 = a full quarter-Kelly
  assert.ok(calibratedOf(t.slice(0, 6), { trades: 40, winRate: 0.5 }).conviction < 0.5);   // 6 of 15 trades ramped
});
