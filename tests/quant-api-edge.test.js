/* quant-api: the live edge's prices from the whole market (2026-12-01).
   INTC's 9:25 ET bar drew as a flat line in TradeHub while Webull showed wicks both ways: Alpaca's free edge (the
   newest 16 minutes) is IEX's trades alone, one or two trades before the open. lib/data.js edgeFromYahoo gives each
   edge bar Yahoo's open, high, low and close for the same bar start, any ticker. */
'use strict';
const path = require('path');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -> ' + d : '')); } };

(async () => {
  const D = await import(pathToFileURL(path.join(__dirname, '..', 'workers2', 'quant-api', 'lib', 'data.js')).href);
  const M5 = 300000, t0 = Date.UTC(2026, 11, 1, 14, 25), now = t0 + 2 * M5 + 60000;   // 9:25, 9:30 closed; 9:35 forming
  const iex = [
    { t: t0 - M5, o: 60, h: 60.1, l: 59.9, c: 60, v: 9000 },                              // SIP, whole market: untouched
    { t: t0, o: 60.0, h: 60.0, l: 60.0, c: 60.0, v: 120, vx: 'iex' },                    // the flat pre-open bar
    { t: t0 + M5, o: 60.0, h: 60.3, l: 59.7, c: 59.9, v: 900, vx: 'iex' },
    { t: t0 + 2 * M5, o: 59.9, h: 60.1, l: 59.9, c: 60.09, v: 300, vx: 'iex' },          // forming
  ];
  const yahoo = [
    { t: t0, o: 59.93, h: 60.2, l: 59.88, c: 60.13, v: 0 },
    { t: t0 + M5, o: 60.13, h: 60.52, l: 59.64, c: 59.95, v: 250000 },
    { t: t0 + 2 * M5, o: 59.95, h: 60.15, l: 59.91, c: 60.05, v: 90000 },
  ];
  const n = D.edgeFromYahoo(iex, yahoo, now, M5);
  ok('the flat IEX bar gets the whole market\'s wicks (Yahoo\'s open, high, low, close)', iex[1].o === 59.93 && iex[1].h === 60.2 && iex[1].l === 59.88 && iex[1].c === 60.13, JSON.stringify(iex[1]));
  ok('...high and low the wider of the two', iex[2].h === 60.52 && iex[2].l === 59.64);
  ok('...the forming bar keeps IEX\'s live price as its close, with the market\'s range', iex[3].c === 60.09 && iex[3].o === 59.95 && iex[3].h === 60.15 && !iex[3].ye, JSON.stringify(iex[3]));
  ok('...closed edge bars are marked ye (the healer stops re-reading them), volume stays IEX\'s and marked', iex[1].ye === 1 && iex[2].ye === 1 && iex[1].v === 120 && iex[1].vx === 'iex');
  ok('...the whole-market bar before the edge is untouched', iex[0].o === 60 && iex[0].h === 60.1 && !iex[0].ye);
  ok('...and the count says how many changed', n === 3, n);
  const lone = [{ t: t0, o: 1, h: 1, l: 1, c: 1, v: 1, vx: 'iex' }];
  ok('no Yahoo bar for that start: left as it was (nothing is guessed)', D.edgeFromYahoo(lone, [], now, M5) === 0 && lone[0].h === 1 && !lone[0].ye);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
