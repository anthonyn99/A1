/* quant-api Batch 11 E2: /bars/many, the PC's batched top-ups. providers/alpaca.js barsMany reads many stocks in one
   multi-symbol call per feed (SIP up to the free edge, IEX after it), marks the edge's volume as partial exactly as
   bars() does, and counts every call in the ledger; worker.js keeps a Neo Cortex lane (CORTEX_SHARE of Alpaca's day)
   so the charts always have the rest. */
'use strict';
const path = require('path');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -> ' + d : '')); } };

(async () => {
  const root = path.join(__dirname, '..', 'workers2', 'quant-api');
  const A = await import(pathToFileURL(path.join(root, 'providers', 'alpaca.js')).href);
  const { Ledger, CAPS } = await import(pathToFileURL(path.join(root, 'lib', 'ledger.js')).href);
  const M5 = 300000, now = Date.UTC(2026, 11, 1, 16, 0), edge = now - A.SIP_LAG;
  const calls = [];
  const iso = (t) => new Date(t).toISOString();
  globalThis.fetch = async (url) => {
    const u = String(url); calls.push(u);
    const feed = /feed=(\w+)/.exec(u)[1], syms = decodeURIComponent(/symbols=([^&]+)/.exec(u)[1]).split(',');
    const start = Date.parse(decodeURIComponent(/start=([^&]+)/.exec(u)[1])), end = Date.parse(decodeURIComponent(/end=([^&]+)/.exec(u)[1]));
    const bars = {};
    for (const s of syms) {
      if (s === 'ZZZ') continue;   // a stock Alpaca has nothing for
      bars[s] = [];
      for (let t = Math.ceil(start / M5) * M5; t < end; t += M5) bars[s].push({ t: iso(t), o: 10, h: 11, l: 9, c: 10.5, v: feed === 'iex' ? 50 : 5000 });
    }
    return new Response(JSON.stringify({ bars, next_page_token: null }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const L = new Ledger({ DB: null }, now);
  const env = { ALPACA_KEY: 'k', ALPACA_SECRET: 's' };
  const r = await A.barsMany(L, env, ['AAPL', 'MSFT', 'ZZZ', '^VIX'], '5m', now - 2 * 3600_000, now, true, now);
  ok('two calls for every stock at once: one SIP, one IEX', calls.length === 2 && calls[0].includes('feed=sip') && calls[1].includes('feed=iex'), calls.length);
  ok('an index Alpaca does not carry is never asked', !calls.some((u) => u.includes('VIX')));
  ok('each stock gets its bars, oldest first', r.bars.AAPL.length === 24 && r.bars.MSFT.length === 24 && r.bars.AAPL.every((b, i, a) => !i || a[i - 1].t < b.t), r.bars.AAPL.length);
  ok('the edge\'s bars are IEX volume and marked partial, the SIP bars before it are not',
    r.bars.AAPL.filter((b) => b.t >= edge).every((b) => b.vx === 'iex') && r.bars.AAPL.filter((b) => b.t + M5 <= edge).every((b) => !b.vx && b.v === 5000));
  ok('a SIP bar running past the edge is marked partial too', r.bars.AAPL.filter((b) => b.t < edge && b.t + M5 > edge).every((b) => b.vx === 'iex'));
  ok('a stock with no bars comes back empty, not missing', Array.isArray(r.bars.ZZZ) && r.bars.ZZZ.length === 0);
  ok('the ledger counted both calls', L.spent.alpaca === 2, L.spent.alpaca);
  ok('split-adjusted when asked', calls.every((u) => u.includes('adjustment=split')));
  calls.length = 0;
  const d = await A.barsMany(L, env, ['AAPL'], '1d', now - 86400000, now, true, now);
  ok('daily bars are not this route\'s job (no call)', calls.length === 0 && !Object.keys(d.bars).length);
  const hist = await A.barsMany(L, env, ['AAPL'], '5m', now - 3 * 3600_000, now - 2 * 3600_000, true, now);
  ok('a stretch wholly before the edge reads SIP only', calls.length === 1 && calls[0].includes('feed=sip') && hist.bars.AAPL.every((b) => !b.vx));

  // The worker's lane check.
  const W = await import(pathToFileURL(path.join(root, 'worker.js')).href);
  const lane = new Ledger({ DB: null }, now);
  lane.used.alpaca = Math.floor(CAPS.alpaca * W.CORTEX_SHARE) - 1;
  ok('the Neo Cortex lane is open under its share', !W.cortexLaneFull(lane));
  lane.used.alpaca += 1;
  ok('...and full at it, with the rest of the day kept for the charts', W.cortexLaneFull(lane) && W.CORTEX_SHARE < 1 && W.CORTEX_SHARE >= 0.5);
  ok('the batch limits are sane', W.MANY_MAX === 40 && W.MANY_DAYS === 7);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
