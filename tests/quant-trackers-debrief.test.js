// Worker integration for the Trackers feeds and the shared Debrief refresh claim.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const WORKER = '../workers2/quant-api/';
const load = (file) => import(WORKER + file);
const now = Date.parse('2026-11-24T18:00:00Z');
const ledger = () => ({ blocked: () => '', spend: () => true, note() {} });
const csv = 'observation_date,DGS2,DGS10\n2026-11-20,4.50,4.80\n2026-11-23,.,4.90\n2026-11-24,4.65,4.88';
// FRED's values come from D1 (the PC reads FRED; it refuses this worker): a DB stub built from a FRED-shaped CSV.
const stored = (text) => {
  const [head, ...rows] = text.split('\n').map((l) => l.split(',')), by = {};
  head.slice(1).forEach((id, i) => { by[id] = rows.filter((r) => Number.isFinite(parseFloat(r[i + 1]))).map((r) => [r[0], parseFloat(r[i + 1])]); });
  return { DB: { prepare: () => ({ bind: (id) => ({ first: async () => (by[id] ? { body: JSON.stringify(by[id]) } : null) }) }) } };
};
const article = (title, url, date) => '<item><title>' + title + '</title><link>' + url + '</link><source>Wire</source><pubDate>' + date + '</pubDate></item>';

test('Trackers bypass stock feeds and preserve original symbol, delay and source', async (t) => {
  const { getQuotes, getBars } = await load('lib/data.js');
  const { YAHOO_TRACKERS } = await load('providers/trackers.js');
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const u = new URL(raw);
    if (u.hostname === 'quote.cnbc.com') return new Response('down', { status: 503 });   // the live source down: the daily files answer
    if (u.hostname === 'home.treasury.gov') return new Response('down', { status: 503 });
    assert.equal(u.hostname, 'query1.finance.yahoo.com');
    if (u.pathname.includes('/chart/')) {
      assert.equal(decodeURIComponent(u.pathname.split('/').at(-1)), 'DX-Y.NYB');
      return Response.json({ chart: { result: [{ timestamp: [now / 1000], indicators: { quote: [{ open: [104], high: [105], low: [103], close: [104], volume: [0] }] } }] } });
    }
    assert.deepEqual(u.searchParams.get('symbols').split(','), Object.values(YAHOO_TRACKERS));
    const result = Object.values(YAHOO_TRACKERS).map((symbol) => ({ symbol, response: [{ meta: { regularMarketPrice: 42, chartPreviousClose: 41, regularMarketTime: (now - 600_000) / 1000 } }] }));
    return Response.json({ spark: { result } });
  });
  const requested = [...Object.keys(YAHOO_TRACKERS), 'US2Y', 'US10Y'];
  const result = await getQuotes(ledger(), { ALPACA_KEY: 'fixture', ...stored(csv) }, requested, now);
  assert.deepEqual(Object.keys(result.quotes).sort(), requested.sort());
  assert.ok(Object.values(result.quotes).every((q) => !q.realtime));
  assert.equal(result.quotes.VIX.delayMs, 900_000);
  assert.equal(result.quotes.DXY.prevClose, 41);
  assert.equal(result.quotes.US2Y.price, 4.65);
  assert.equal(result.quotes.US2Y.prevClose, 4.50);
  assert.equal(result.quotes.US10Y.provider, 'fred');
  assert.equal(result.quotes.US10Y.daily, true);
  assert.equal((await getBars(ledger(), stored(csv), 'US2Y', '1d', now - 5 * 86_400_000, now, true, now)).bars.length, 2);
  assert.equal(await getBars(ledger(), stored(csv), 'US2Y', '5m', now - 86_400_000, now, true, now), null);
  assert.equal((await getBars(ledger(), {}, 'DXY', '5m', now - 86_400_000, now, true, now)).bars[0].vx, 'none');
});

test('Treasury fills a FRED yield chart and quote that stopped on Nov 27', async (t) => {
  const { getQuotes, getBars } = await load('lib/data.js');
  const at = Date.parse('2026-12-02T15:00:00Z');
  const old = 'observation_date,DGS2,DGS10\n2026-11-25,4.61,4.91\n2026-11-27,4.69,4.93';
  const official = 'Date,"1 Mo","2 Yr","10 Yr"\n12/01/2026,4.30,4.84,5.06\n11/30/2026,4.31,4.74,4.98\n11/27/2026,4.30,4.69,4.93';
  const called = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const u = new URL(raw);
    if (u.hostname === 'quote.cnbc.com') return new Response('down', { status: 503 });   // the live source down: the daily files answer
    called.push(u.hostname);
    if (u.hostname === 'home.treasury.gov') assert.equal(u.pathname, '/resource-center/data-chart-center/interest-rates/daily-treasury-rate-archives/par-yield-curve-rates-2026.csv');
    return new Response(official);
  });
  const q = await getQuotes(ledger(), stored(old), ['US2Y', 'US10Y'], at);
  assert.equal(q.quotes.US2Y.price, 4.84);
  assert.equal(q.quotes.US10Y.price, 5.06);
  assert.equal(q.quotes.US2Y.provider, 'treasury');
  const bars = await getBars(ledger(), stored(old), 'US10Y', '1d', at - 12 * 86_400_000, at, true, at);
  assert.equal(bars.bars.at(-1).c, 5.06);
  assert.equal(bars.provider, 'fred+treasury');
  assert.ok(called.every((h) => h === 'home.treasury.gov'), 'FRED is never asked by the worker');
});

test('current-month Treasury feed keeps yields current when the annual archive disappears', async (t) => {
  const { getQuotes } = await load('lib/data.js');
  const at = Date.parse('2026-12-02T15:00:00Z');
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const u = new URL(raw);
    if (u.hostname === 'quote.cnbc.com') return new Response('down', { status: 503 });   // the live source down: the daily files answer
    paths.push(u.pathname);
    if (u.pathname.includes('daily-treasury-rate-archives')) return new Response('gone', { status: 404 });
    return new Response('Date,"2 Yr","10 Yr"\n12/01/2026,4.84,5.06');
  });
  const q = await getQuotes(ledger(), stored('observation_date,DGS2,DGS10\n2026-11-27,4.69,4.93'), ['US2Y', 'US10Y'], at);
  assert.equal(q.quotes.US2Y.price, 4.84);
  assert.equal(q.quotes.US10Y.price, 5.06);
  assert.ok(paths.some((p) => p.endsWith('/current-month.csv')));
});

test('Treasury can supply today after the close while FRED still has yesterday', async (t) => {
  const { getQuotes } = await load('lib/data.js');
  const at = Date.parse('2026-12-02T21:30:00Z');
  const called = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const u = new URL(raw);
    if (u.hostname === 'quote.cnbc.com') return new Response('down', { status: 503 });   // the live source down: the daily files answer
    called.push(u.hostname);
    return new Response('Date,"2 Yr","10 Yr"\n12/02/2026,4.86,5.08\n12/01/2026,4.84,5.06');
  });
  const q = await getQuotes(ledger(), stored('observation_date,DGS2,DGS10\n2026-12-01,4.84,5.06'), ['US2Y', 'US10Y'], at);
  assert.equal(q.quotes.US2Y.price, 4.86);
  assert.equal(q.quotes.US10Y.provider, 'treasury');
  assert.ok(called.includes('home.treasury.gov'));
});

test('news rejects stale and invalid sources, deduplicates and checks numbers against cited headlines', async () => {
  const { readNewsRss, parseUpdates } = await load('lib/debrief-search.js');
  const date = new Date(now).toUTCString();
  const sources = readNewsRss('<rss>' + article('Two ships &amp; 3 sailors - Wire', 'https://example.com/1', date) +
    article('Two ships &amp; 3 sailors - Wire', 'https://example.com/2', date) +
    article('Old story', 'https://example.com/3', '2020-01-01') + article('Bad article', 'javascript:alert(1)', date) + '</rss>', now);
  assert.deepEqual(sources.map((x) => x.title), ['Two ships & 3 sailors']);
  const update = (text, refs) => JSON.stringify({ updates: [{ text, refs }] });
  assert.equal(parseUpdates(update('Wire reports 3 sailors.', [1]), sources).length, 1);
  assert.deepEqual(parseUpdates(update('Wire reports 60 sailors.', [1]), sources), []);
  assert.deepEqual(parseUpdates(update('Wire reports 3 sailors.', [2]), sources), []);
  // A title that says whether someone still holds a post must come from a cited headline (2026-12-13).
  const titled = readNewsRss('<rss>' + article('Trump weighs more Iran strikes - Press', 'https://example.com/4', date) +
    article('Former Fed chair Yellen warns on debt - Wire', 'https://example.com/5', date) + '</rss>', now);
  assert.deepEqual(parseUpdates(update('Former President Trump weighs more strikes on Iran.', [1]), titled), []);
  assert.equal(parseUpdates(update('President Trump weighs more strikes on Iran.', [1]), titled).length, 1);
  assert.equal(parseUpdates(update('Former Fed chair Yellen warns on debt.', [2]), titled).length, 1);
  assert.deepEqual(parseUpdates(update('Ex-president Trump weighs more strikes.', [1]), titled), []);
});

test('Bing items name their real outlet and address, not bing.com', async () => {
  const { readNewsRss } = await load('lib/debrief-search.js');
  const date = new Date(now).toUTCString();
  const wrapped = 'http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fwww.reuters.com%2fmarkets%2fmu-1&amp;c=1';
  const [s] = readNewsRss(`<rss><item><title>Micron falls</title><link>${wrapped}</link><pubDate>${date}</pubDate><News:Source>Reuters</News:Source></item></rss>`, now);
  assert.equal(s.publisher, 'Reuters');
  assert.equal(s.url, 'https://www.reuters.com/markets/mu-1');
});

test('a failed Bing read falls back to Google News, and nothing after it', async (t) => {
  const { fetchSources } = await load('lib/debrief-search.js');
  const called = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const host = new URL(raw).hostname;
    called.push(host);
    if (host === 'www.bing.com') throw new Error('timeout');
    assert.equal(host, 'news.google.com');
    return new Response('<rss>' + article('Morning shipping report - Wire', 'https://example.com/morning', new Date().toUTCString()) + '</rss>');
  });
  const rows = await fetchSources(ledger(), 'Morning shipping', Date.now());
  assert.equal(rows.length, 1);
  assert.deepEqual(called, ['www.bing.com', 'news.google.com']);
});

test('overlapping Debrief requests share one refresh and subsequent reads use the cache', async (t) => {
  const { debriefSearch } = await load('lib/debrief-search.js');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT,at INTEGER); CREATE TABLE usage(day TEXT,service TEXT,n INTEGER); CREATE TABLE provider_health(provider TEXT)');
  const DB = { prepare(sql) { return { bind(...args) { return statement(sql, args); }, ...statement(sql, []) }; } };
  function statement(sql, args) {
    return { async run() { return { meta: db.prepare(sql).run(...args) }; },
      async first() { return db.prepare(sql).get(...args); },
      async all() { return { results: db.prepare(sql).all(...args) }; } };
  }
  let calls = 0, respond, started;
  const gate = new Promise((resolve) => { started = resolve; });
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.match(url, /^https:\/\/www\.bing\.com\/news\/search\?/);
    calls++;
    started();
    return new Promise((resolve) => { respond = resolve; });
  });
  const req = (q) => new Request('https://worker.example/debrief/search', { method: 'POST', body: JSON.stringify({ query: q }) });
  const pending = debriefSearch({ DB }, req('Hormuz'));
  await gate;
  const second = await (await debriefSearch({ DB }, req('hormuz'))).json();
  assert.equal(second.pending, true);
  respond(new Response('<rss>' + article('Shipping update - Wire', 'https://example.com/1', new Date().toUTCString()) + '</rss>'));
  const first = await (await pending).json();
  assert.equal(first.result.sources.length, 1);
  const cached = await (await debriefSearch({ DB }, req('Hormuz'))).json();
  assert.deepEqual(cached.result, first.result);
  assert.equal(calls, 1);
});

test('live yields: CNBC first (Tradeweb, no key), today\'s live bar on the daily chart, the daily files only when it fails', async (t) => {
  const { getQuotes, getBars } = await load('lib/data.js');
  const { readCnbc } = await load('providers/trackers.js');
  const at = Date.parse('2026-12-03T15:00:00Z');
  const cnbc = { FormattedQuoteResult: { FormattedQuote: [
    { symbol: 'US10Y', last: '5.06%', previous_day_closing: '5.076%', open: '5.048%', high: '5.087%', low: '5.008%', last_time: '2026-12-03T09:48:47.000-0500', realTime: 'true' },
    { symbol: 'US2Y', last: '4.841%', previous_day_closing: '4.86%', open: '4.85%', high: '4.87%', low: '4.83%', last_time: '2026-12-03T09:48:49.000-0500', realTime: 'true' }] } };
  const hosts = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const u = new URL(raw); hosts.push(u.hostname);
    if (u.hostname === 'quote.cnbc.com') return Response.json(cnbc);
    return new Response('gone', { status: 404 });
  });
  const q = await getQuotes(ledger(), stored('observation_date,DGS2,DGS10\n2026-12-01,4.84,5.06\n2026-12-02,4.86,5.076'), ['US2Y', 'US10Y'], at);
  assert.equal(q.quotes.US10Y.price, 5.06); assert.equal(q.quotes.US10Y.prevClose, 5.076);
  assert.equal(q.quotes.US2Y.price, 4.841);
  assert.equal(q.quotes.US10Y.provider, 'cnbc'); assert.equal(q.quotes.US10Y.realtime, true); assert.equal(q.quotes.US10Y.daily, false);
  assert.ok(!hosts.includes('fred.stlouisfed.org'), 'no FRED call when the live source answered');
  const bars = await getBars(ledger(), stored('observation_date,DGS2,DGS10\n2026-12-01,4.84,5.06\n2026-12-02,4.86,5.076'), 'US10Y', '1d', at - 10 * 86_400_000, at, true, at);
  assert.equal(bars.bars.at(-1).c, 5.06, 'the daily line ends on the live yield');
  assert.equal(bars.bars.at(-2).c, 5.076);
  assert.match(bars.provider, /fred\+cnbc/);
  // A quote days old is not "live".
  assert.deepEqual(readCnbc(cnbc, at + 10 * 86_400_000), {});
  assert.deepEqual(readCnbc({ bad: true }, at), {});
});

test('live yields: the session FRED has not published yet comes from CNBC\'s previous close', async (t) => {
  const { getBars } = await load('lib/data.js');
  const at = Date.parse('2026-12-03T15:00:00Z');
  const cnbc = { FormattedQuoteResult: { FormattedQuote: [{ symbol: 'US10Y', last: '5.06%', previous_day_closing: '5.076%', last_time: '2026-12-03T09:48:47.000-0500', realTime: 'true' }] } };
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const u = new URL(raw);
    if (u.hostname === 'quote.cnbc.com') return Response.json(cnbc);
    return new Response('gone', { status: 404 });
  });
  const b = (await getBars(ledger(), stored('observation_date,DGS10\n2026-11-30,4.98\n2026-12-01,5.06'), 'US10Y', '1d', at - 10 * 86_400_000, at, true, at)).bars;
  assert.deepEqual(b.slice(-3).map((x) => x.c), [5.06, 5.076, 5.06]);
});

test('a yield chart reaching past the 400-day series takes the whole stored history before it', async () => {
  const { storedYields } = await load('providers/trackers.js');
  const env = stored('observation_date,DGS10,hist:DGS10\n2020-01-02,.,1.88\n2025-12-01,4.10,4.10\n2026-12-01,5.06,.');
  const b = await storedYields(env, 'US10Y', Date.parse('2019-01-01T00:00:00Z'), now + 30 * 86_400_000);
  assert.deepEqual(b.map((x) => x.c), [1.88, 4.10, 5.06]);
  assert.equal((await storedYields(env, 'US10Y', Date.parse('2026-01-01T00:00:00Z'), now + 30 * 86_400_000)).length, 1);
});
