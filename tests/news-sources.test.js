/* News: one story is one card, and every watchlist ticker gets every source.

   2026-12-17: TradeHub's morning feed had no card for Micron's $8.5B Apple deal.
   The articles were fetched; the merge step had folded them into a 129-story card
   titled "Is Nvidia Stock Worth Buying Right Now?". Company names counted as proof
   that two headlines were the same story, and one matching pair joined two whole
   groups. The same code runs in Veda's worker, so both are checked.

   The same morning showed only the first 27 of 35 tickers got per-ticker news. */
'use strict';
const fs = require('fs');
const path = require('path');
const load = (file, names) => new Function(
  fs.readFileSync(path.join(__dirname, '..', ...file), 'utf8').replace(/export default \{[\s\S]*$/, '') +
  `\nreturn { ${names.join(', ')} };`)();

let failed = 0, n = 0;
const check = (name, ok, d) => { n++; if (!ok) failed++; console.log('  ' + (ok ? 'PASS  ' : 'FAIL  ') + name + (d ? '  [' + d + ']' : '')); };

const now = Date.now();
const art = (ticker, headline, i) => ({ feed: 'fh', ticker, headline, summary: '', url: 'https://example.com/story-number-' + i, source: 'Yahoo', ts: now - i * 60000 });
const DEAL = [
  'Chipmakers Pull Wall Street Off the Mat as Micron Lands an $8.5 Billion Apple Deal',
  'Apple and Micron agree $8.5bn deal for US-made memory chips',
  'Micron Lands $8.5 Billion Deal With Apple a Day Before Earnings. Is the Stock a Buy?',
];
const PILE = [
  'Is Nvidia Stock Worth Buying Right Now?',
  'Better Stock to Buy Right Now: Nvidia or Micron',
  'Nvidia vs. Apple: Which Stock Is the Better Buy Right Now?',
  'Should You Buy Micron Stock Right Now Before Earnings?',
  'Is Apple Stock a Buy Right Now After Earnings?',
  'Nvidia Stock: Buy, Sell, or Hold Right Now in 2027?',
  'Where Will Nvidia Stock Be in 2027?',
];

const WORKERS = [['newshub-api', ['workers', 'newshub-api', 'worker.js']], ['tradeboard-news', ['V1', 'workers', 'tradeboard-news', 'worker.js']]];
const srcOf = {};
for (const [name, file] of WORKERS) {
  console.log('\n' + name);
  const W = load(file, ['clusterArticles', 'scoreImportance', 'mergeSimilarEvents', 'mergeNameOwners', 'isStrongTok', 'EVERGREEN']);
  srcOf[name] = ['mergeSimilarEvents', 'mergeNameOwners', 'isStrongTok', 'EVERGREEN'].map(k => String(W[k]).replace(/\r/g, '')).join('\n');
  const tick = h => /micron/i.test(h) ? 'MU' : /nvidia/i.test(h) ? 'NVDA' : 'AAPL';
  const evs = W.clusterArticles([...PILE, ...DEAL].map((h, i) => art(tick(h), h, i)), ['MU', 'NVDA', 'AAPL']);
  const cards = evs.filter(e => e.sources.some(s => DEAL.includes(s.headline)));
  check('the three deal stories are one card', cards.length === 1 && cards[0].sourceCount === 3, cards.map(c => c.sourceCount).join(','));
  check('with none of the evergreen pile in it', cards.every(c => c.sources.every(s => DEAL.includes(s.headline))));
  check('the pile does not chain into one card', Math.max(...evs.map(e => e.sourceCount)) <= 3, 'biggest ' + Math.max(...evs.map(e => e.sourceCount)));
  const best = [...evs].sort((a, b) => W.scoreImportance(b) - W.scoreImportance(a))[0];
  check('the deal ranks first', best === cards[0], best.sources[0].headline.slice(0, 50));

  const same = W.clusterArticles([art('SPCX', 'Elon Musk denies SpaceX Broadcom AI chip report', 1), art('SPCX', "Musk calls report of SpaceX-Broadcom AI chip 'not true'", 2)], ['SPCX']);
  check('two wordings of one story still merge', same.length === 1);
  const pile = { ts: now, sourceCount: 129, sources: PILE.map(headline => ({ headline })) };
  const real = { ts: now, sourceCount: 3, sources: DEAL.map(headline => ({ headline })) };
  check('a 129-story evergreen pile never outranks a 3-source deal', W.scoreImportance(real) > W.scoreImportance(pile));
}
check('both workers carry the same merge rule', srcOf['newshub-api'] === srcOf['tradeboard-news']);

(async () => {
  console.log('\nSources follow the watchlist');
  const W = load(WORKERS[0][1], ['fetchPerTicker', 'fetchTickerGroup', 'fetchMarketFeeds', 'bingUrl', 'HELPER_TICKERS', 'TICKER_FEEDS', 'MARKET_FEEDS', 'FINNHUB_PER_TICKER_CAP', 'FETCH_WIRE_SUBREQUESTS', 'aiSubBudgetFor']);
  const wl = Array.from({ length: 35 }, (_, i) => 'TK' + String.fromCharCode(65 + (i / 26 | 0), 65 + i % 26));
  const cutoff = now - 48 * 3600000;
  const helperCalls = [];
  let fail = false;
  const env = { STAGE_SECRET: 's', FINNHUB_KEY: 'k', SELF: { fetch: async (u, init) => {
    const b = JSON.parse(init.body); helperCalls.push(b.tickers);
    if (fail) return new Response('no', { status: 500 });
    return new Response(JSON.stringify({ articles: b.tickers.map(t => ({ ticker: t, headline: t, ts: now })), http: { 'x.com': { 200: b.tickers.length } } }));
  } } };
  const realFetch = globalThis.fetch;
  let urls = [];
  const item = (title, link, extra) => `<item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>${new Date(now - 3600000).toUTCString()}</pubDate>${extra || ''}</item>`;
  globalThis.fetch = async u => {
    u = String(u); urls.push(u);
    if (u.includes('finnhub')) return new Response('[]');
    if (u.includes('bing')) return new Response(item('Micron wins order', 'http://www.bing.com/news/apiclick.aspx?x=1&amp;url=https%3a%2f%2fwww.reuters.com%2fa&amp;c=2', '<News:Source>Reuters</News:Source>') +
      item('Micron rumor', 'https://blog.example/b', '<News:Source>Some Blog</News:Source>'));
    if (u.includes('seekingalpha')) return new Response(item('Memory stocks slip', 'https://seekingalpha.com/n/1', '<sa:symbol>MU</sa:symbol><sa:symbol>WDC</sa:symbol>') +
      item('Fifty stocks to watch', 'https://seekingalpha.com/n/2', '<sa:symbol>A</sa:symbol>'.repeat(20)));
    return new Response(item('Micron and Apple sign deal', u + '/1') + item('Weather today', u + '/2'));
  };
  try {
    let r = await W.fetchPerTicker(env, wl, 'a', 'b', cutoff);
    check('all 35 tickers are covered, not the first 27', new Set(r.articles.map(a => a.ticker)).size === 35, r.helpers);
    check('without spending the build\'s own requests on them', urls.length === 0 && r.spent === 4, 'spent ' + r.spent);
    check('one helper stays under 50 requests', W.HELPER_TICKERS * (1 + W.TICKER_FEEDS.length) < 50);

    fail = true; urls = [];
    r = await W.fetchPerTicker(env, wl, 'a', 'b', cutoff);
    const total = W.FETCH_WIRE_SUBREQUESTS + W.MARKET_FEEDS.length + r.spent;
    check('if the helpers fail, Finnhub still runs', urls.length > 0 && urls.every(u => u.includes('finnhub')), urls.length + ' calls');
    check('and fetch plus AI still fits in 50', total + W.aiSubBudgetFor(wl, total) <= 46, total + ' + ' + W.aiSubBudgetFor(wl, total));

    urls = [];
    const g = await W.fetchTickerGroup(env, ['MU'], 'a', 'b', cutoff);
    const heads = g.articles.map(a => a.headline);
    check('a helper asks five sources per ticker', urls.length === 5, urls.length + ' requests');
    check('an unrelated story in a feed is dropped', !heads.includes('Weather today'));
    check('a Seeking Alpha story about a few tickers counts', heads.includes('Memory stocks slip'));
    check('a fifty-stock roundup does not', !heads.includes('Fifty stocks to watch'));
    check('Bing keeps known publishers only, with the real address',
      g.articles.some(a => a.source === 'Reuters' && a.url === 'https://www.reuters.com/a') && !heads.includes('Micron rumor'));
    const mk = await W.fetchMarketFeeds(['MU', 'AAPL', 'XOM'], cutoff);
    check('a market-wide story goes to each company it names', mk.some(a => a.ticker === 'MU') && mk.some(a => a.ticker === 'AAPL') && !mk.some(a => a.ticker === 'XOM'));
  } finally { globalThis.fetch = realFetch; }
  console.log('\n' + (failed ? failed + ' of ' + n + ' FAILED' : 'all ' + n + ' passed'));
  process.exit(failed ? 1 : 0);
})();
