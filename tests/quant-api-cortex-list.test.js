// quant-api's watchlist pick for Neo Cortex (workers2/quant-api/lib/cortex-list.js, Tony 2026-12-09): the page stores the
// list picked in Neo Cortex settings; a Webull pick is read again from tradeboard-api at most every 15 minutes per isolate
// (so a ticker added in Webull's app reaches Neo Cortex with TradeHub closed), written only when its stocks changed, and
// a tradeboard-api failure or a deleted list keeps the last one. /cortex/watchlist and /snapshot answer with the pick.
//
// Run: node tests/quant-api-cortex-list.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const LIB = path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'cortex-list.js');

function fakeDb() {
  const meta = new Map();
  let writes = 0;
  return {
    meta, writes: () => writes,
    prepare(sql) {
      let args = [];
      const st = {
        bind(...a) { args = a; return st; },
        async first() { const r = meta.get('cortex-list'); return /cortex-list/.test(sql) && r ? { v: r.v, at: r.at } : null; },
        async run() {
          if (/^DELETE/.test(sql)) meta.delete('cortex-list');
          else { meta.set(args[0], { v: args[1], at: args[2] }); writes++; }
          return {};
        },
      };
      return st;
    },
  };
}
const req = (body) => ({ json: async () => body });
const body = async (res) => JSON.parse(await res.text());

(async () => {
  const L = await import(pathToFileURL(LIB).href);
  const db = fakeDb(), env = { DB: db };

  ok('cleanSymbols: stocks only, upper case, no repeats', L.cleanSymbols(['nvda', 'NVDA', 'BTCUSD', '^VIX', 'BRK.B', '']).join() === 'NVDA,BRK.B');
  ok('cleanSymbols: at most CORTEX_MAX', L.cleanSymbols(Array.from({ length: 90 }, (_, i) => 'S' + i)).length === L.CORTEX_MAX);

  let threw = '';
  try { await L.putCortexList(env, req({ id: 'evil; drop', symbols: ['NVDA'] })); } catch (e) { threw = e.status; }
  ok('a bad id is refused (400)', threw === 400);
  threw = '';
  try { await L.putCortexList(env, req({ id: 'wb:7', symbols: ['BTCUSD'] })); } catch (e) { threw = e.status; }
  ok('a list with no stock is refused (400)', threw === 400);

  const T0 = 1_800_000_000_000;
  let j = await body(await L.putCortexList(env, req({ id: 'wb:7', name: 'Main', symbols: ['NVDA', 'AMD'] }), T0));
  ok('a pick is stored', j.pick.id === 'wb:7' && j.pick.symbols.join() === 'NVDA,AMD' && db.writes() === 1);
  await L.putCortexList(env, req({ id: 'wb:7', name: 'Main', symbols: ['NVDA', 'AMD'] }), T0 + 1000);
  ok('the same pick again writes nothing', db.writes() === 1);

  let calls = 0;
  const wb = (lists, status = 200) => async () => { calls++; return { ok: status === 200, status, json: async () => ({ ok: status === 200, lists }) }; };
  // The page just sent it: no Webull read for 15 minutes.
  let p = await L.freshPick(env, T0 + 5 * 60_000, { fetchFn: wb([]) });
  ok('within 15 minutes of the page\'s send, no tradeboard-api read', calls === 0 && p.symbols.join() === 'NVDA,AMD');
  p = await L.freshPick(env, T0 + 16 * 60_000, { fetchFn: wb([{ id: 7, name: 'Main', tickers: [{ symbol: 'NVDA' }, { symbol: 'AMD' }, { symbol: 'MU' }, { symbol: 'BTCUSD', exchange: 'CCC' }] }]) });
  ok('a ticker added in Webull\'s app is picked up (stocks only) and stored', calls === 1 && p.symbols.join() === 'NVDA,AMD,MU' && db.writes() === 2, JSON.stringify(p));
  p = await L.freshPick(env, T0 + 20 * 60_000, { fetchFn: wb([]) });
  ok('read at most every 15 minutes per isolate', calls === 1 && p.symbols.join() === 'NVDA,AMD,MU');
  p = await L.freshPick(env, T0 + 32 * 60_000, { fetchFn: wb([{ id: 7, name: 'Main', tickers: [{ symbol: 'NVDA' }, { symbol: 'AMD' }, { symbol: 'MU' }] }]) });
  ok('an unchanged list writes nothing', calls === 2 && db.writes() === 2);
  p = await L.freshPick(env, T0 + 48 * 60_000, { fetchFn: wb([{ id: 9, name: 'Other', tickers: [{ symbol: 'F' }] }]) });
  ok('a list deleted in Webull keeps the last one', calls === 3 && p.symbols.join() === 'NVDA,AMD,MU' && db.writes() === 2);
  p = await L.freshPick(env, T0 + 64 * 60_000, { fetchFn: wb(null, 502) });
  ok('a tradeboard-api failure keeps the last one', calls === 4 && p.symbols.join() === 'NVDA,AMD,MU');

  await L.putCortexList(env, req({ id: 'tradehub', name: 'TradeHub', symbols: ['TSLA'] }), T0 + 70 * 60_000);
  calls = 0;
  p = await L.freshPick(env, T0 + 200 * 60_000, { fetchFn: wb([]) });
  ok('a TradeHub or own list is never read from Webull (the page sends its edits)', calls === 0 && p.id === 'tradehub');
  j = await body(await L.putCortexList(env, req({ id: null })));
  ok('id null clears the pick (back to the followed lists)', j.pick === null && (await L.readPick(env)) === null);

  // The worker answers with the pick.
  const W = fs.readFileSync(path.join(__dirname, '..', 'workers2', 'quant-api', 'worker.js'), 'utf8');
  ok('/cortex/watchlist answers with the fresh pick, else the followed lists', /const pick = await freshPick\(env, Date\.now\(\)\);\s*if \(pick\) return json\(\{ ok: true, symbols: pick\.symbols/.test(W));
  ok('/snapshot carries cortexWatchlist in the same meta read', /WHERE k IN \('watchlist', 'cortex-list'\)/.test(W) && /cortexWatchlist: pick \? pick\.symbols : null/.test(W));
  ok('GET and POST /cortex/list sit behind Tony\'s key', W.indexOf("p === '/cortex/list') return getCortexList") > W.indexOf('await auth(req, env);'));

  console.log(`\nquant-api-cortex-list: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
