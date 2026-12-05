// Neo Cortex trades Tony's CURRENT watchlist (2026-12-05): lib/watchlist.js + core/strategy.js followWatchlist.
// Run: node tests/quant-bot-watchlist.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { followWatchlist, BOT_MAX_SYMBOLS, checkStrategy } from '../workers3/quant-bot/core/strategy.js';
import { readWatchlist, following, refreshWatchlist, REFRESH_MS } from '../workers3/quant-bot/lib/watchlist.js';

/** bot_meta only: the two statements lib/watchlist.js runs. */
function metaDb(row = null) {
  let stored = row, writes = 0;
  return {
    get writes() { return writes; }, get row() { return stored; },
    prepare(sql) {
      return {
        bind(...a) { this.a = a; return this; },
        async first() { if (/FROM bot_meta/.test(sql)) return stored; throw new Error('unexpected ' + sql); },
        async run() { writes++; stored = { v: this.a[1], at: this.a[2] }; return { meta: { changes: 1 } }; },
      };
    },
  };
}
const spec = { v: 2, id: 'semis-orb', version: 1, universe: { symbols: ['SOXX', 'NVDA'] }, timeframe: '5m' };
// 2026-12-07 is a Monday; 15:00 UTC = 10:00 New York.
const MON_10 = Date.parse('2026-12-07T15:00:00Z');

test('a spec trades the watchlist plus SPY and QQQ, in the watchlist order, capped at 40', () => {
  const out = followWatchlist(spec, ['nvda', 'AAPL', 'bad sym', '^VIX', 'NVDA']);
  assert.deepEqual(out.universe.symbols, ['NVDA', 'AAPL', 'SPY', 'QQQ']);
  assert.deepEqual(spec.universe.symbols, ['SOXX', 'NVDA'], 'the stored spec is not changed');
  const big = followWatchlist(spec, Array.from({ length: 50 }, (_, i) => 'T' + i));
  assert.equal(big.universe.symbols.length, BOT_MAX_SYMBOLS);
  assert.equal(followWatchlist(spec, []), spec, 'no watchlist known: the spec keeps its own symbols');
  assert.equal(followWatchlist(spec, null), spec);
});

test('the followed spec still passes the bot check (symbols, cap)', () => {
  const full = { v: 2, id: 'x-orb', version: 1, name: 'x', horizon: 'day', timeframe: '5m', side: 'long', universe: { symbols: ['NVDA'] },
    entry: { all: [{ setup: 'orb' }] }, exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 2 }] }, sizing: { kind: 'conviction', min: 0.25, max: 1.25 },
    maxPositions: 3, thesis: 't', invalidation: 'i', edge: 'e' };
  const out = followWatchlist(full, Array.from({ length: 45 }, (_, i) => 'S' + i));
  const errs = checkStrategy(out, { bot: true }).errors || [];
  assert.deepEqual(errs.filter((e) => /symbol/.test(e)), [], 'no symbol rule broken');
});

test('following() swaps every row; no stored watchlist leaves rows as they are', async () => {
  const rows = [{ id: 'a', spec }, { id: 'b', spec: { ...spec, universe: { symbols: ['XLE'] } } }];
  assert.equal(await following(metaDb(null), rows), rows);
  const got = await following(metaDb({ v: '["AMD","TSLA"]', at: 1 }), rows);
  assert.deepEqual(got.map((r) => r.spec.universe.symbols), [['AMD', 'TSLA', 'SPY', 'QQQ'], ['AMD', 'TSLA', 'SPY', 'QQQ']]);
  assert.equal(await readWatchlist({ prepare() { throw new Error('no such table: bot_meta'); } }), null, 'before the migration: null, never a throw');
});

test('refresh: every 30 minutes of a trading session, with the cortex secret; same list, a changed list, failures', async () => {
  const env = (db) => ({ DB: db, CORTEX_SECRET: 's' });
  const calls = [];
  const fetchFn = (list, status = 200) => async (u, o) => { calls.push({ u, h: o.headers }); return new Response(JSON.stringify({ ok: status === 200, symbols: list }), { status }); };
  let db = metaDb(null);
  assert.equal(await refreshWatchlist(env(db), MON_10, { fetchFn: fetchFn(['nvda', 'AMD']) }), 'changed');
  assert.deepEqual(JSON.parse(db.row.v), ['NVDA', 'AMD']);
  assert.ok(calls[0].u.endsWith('/cortex/watchlist') && calls[0].h['x-cortex-secret'] === 's');
  assert.equal(await refreshWatchlist(env(db), MON_10 + 60_000, { fetchFn: fetchFn(['X']) }), 'skipped', 'fresh: no read');
  assert.equal(calls.length, 1);
  assert.equal(await refreshWatchlist(env(db), MON_10 + REFRESH_MS, { fetchFn: fetchFn(['NVDA', 'AMD']) }), 'same');
  assert.equal(db.row.at, MON_10 + REFRESH_MS, 'a same read still moves the clock (no read for 30 more minutes)');
  assert.equal(await refreshWatchlist(env(db), MON_10 + 2 * REFRESH_MS, { fetchFn: fetchFn(['NVDA', 'AMD', 'TSLA']) }), 'changed');
  assert.equal(await refreshWatchlist(env(db), MON_10 + 3 * REFRESH_MS, { fetchFn: fetchFn([], 500) }), 'error: quant-api 500');
  assert.deepEqual(JSON.parse(db.row.v), ['NVDA', 'AMD', 'TSLA'], 'a failed read keeps the last list');
  assert.equal(await refreshWatchlist(env(db), MON_10 + 4 * REFRESH_MS, { fetchFn: fetchFn([]) }), 'skipped', 'an empty list never wipes it');
  db = metaDb(null);
  assert.equal(await refreshWatchlist(env(db), Date.parse('2026-12-06T15:00:00Z'), { fetchFn: fetchFn(['A']) }), 'skipped', 'Sunday');
  assert.equal(await refreshWatchlist(env(db), Date.parse('2026-12-07T12:00:00Z'), { fetchFn: fetchFn(['A']) }), 'skipped', '07:00 New York');
  assert.equal(await refreshWatchlist({ DB: db }, MON_10, { fetchFn: fetchFn(['A']) }), 'skipped', 'no secret');
  assert.equal(await refreshWatchlist(env(db), MON_10, { fetchFn: async () => { throw new Error('down'); } }), 'error: down');
});
