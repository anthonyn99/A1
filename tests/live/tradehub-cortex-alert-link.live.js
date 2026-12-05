// Neo Cortex alert links (A1-Priv docs/TradeHub/quant/n4-08.md): a tapped push opens TradeHub at `#alert=cortex:<path>`
// and lands on the Neo Cortex tab, on the card it is about. Tony 2026-11-30: "Research ready" opened Portfolio. Covers a
// fresh open (the link in the address) and an already-open page (the service worker posts the link), at 390 and 1280.
//
// Run: node tests/live/tradehub-cortex-alert-link.live.js   (own CDP_PORT)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, KEY, URL: PAGE } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const BOT = 'https://quant-bot.anthony-account-3.workers.dev';

function fakeBot() {
  const now = Date.now(), day = new Date(now - 5 * 3600000).toISOString().slice(0, 10);
  return (req) => {
    const p = new URL(req.url).pathname, auth = req.headers.Authorization || req.headers.authorization || '';
    if (req.method === 'OPTIONS') return { status: 204, text: '' };
    if (auth !== 'Bearer ' + KEY) return { status: 401, json: { error: 'unauthorized' } };
    if (p === '/state') return { json: { ok: true, mode: 'shadow', paused: false, market: 'open', equity: 5000, dayPnl: 0, deployed: 0, positions: [], shadowSessions: 0, halted: null, lastCheck: now - 60000 } };
    if (p === '/today') return { json: { ok: true, day, events: [] } };
    if (p === '/lifecycle') return { json: { ok: true, strategies: [{ id: 'rs-momentum-swing', version: 1, name: 'RS momentum swing', stage: 'gated', style: 'swing', side: 'long', timeframe: '1d', symbols: ['AAPL'], trades: 0, winRate: null, pf: null, pnl: 0, expectancyR: null, backtest: { trades: 126, winRate: 0.53, pf: 1.58, expectancyR: 0.26 }, replay: { signals: 0, matched: 0 }, conviction: 0, why: 'Passed the gate', setups: [] }], setups: [], review: null } };
    if (p === '/lab/runs') return { json: { ok: true, runs: [{ id: 'run-1', session: 'premarket', model: 'claude_code/opus', started: now - 600000, outcome: 'ok', trials: 9, summary: 'Choppy; one swing passed.', results: [{ id: 'rs-momentum-swing', name: 'RS momentum swing', pass: true, version: 1, published: true, edits: [] }] }] } };
    if (p.startsWith('/brief')) return { json: { ok: true, brief: null, briefs: [] } };
    if (p === '/strategies') return { json: { ok: true, strategies: [] } };
    if (p === '/trades') return { json: { ok: true, trades: [] } };
    return { status: 404, json: { ok: false, error: 'no route ' + p } };
  };
}

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot } = driver(c);
  const where = () => js(`var a=[...document.querySelectorAll('.tb-navtab.active')].find(function(b){return b.offsetParent;}); var t=document.querySelector('[data-cortex-tab]'); return (a ? a.getAttribute('data-navid') : '?') + ' | cortex tab shown: ' + !!(t && t.offsetParent) + ' | hash: ' + location.hash;`);
  const onCortex = `!!document.querySelector('[data-cortex-tab]') && !!document.querySelector('[data-cortex-tab]').offsetParent`;
  const flashed = (id) => id === 'lab'
    ? `!!document.querySelector('[data-cortex-tab] [data-ncx-card="lab"] [data-ncx-run]') && /RS momentum swing/.test(document.querySelector('[data-cortex-tab] [data-ncx-card="lab"]').innerText)`   // the Lab is on the page since 2026-12-04
    : `!!document.querySelector('[data-cortex-tab] [data-ncx-card="${id}"]')`;
  const closeDrawer = () => js(`var b=document.querySelector('[data-ncx-drawer] [data-ncx="close"]'); if(b) b.click(); return 1;`);

  try {
    for (const w of [390, 1280]) {
      console.log(`\n${w}: a fresh open from the push (the link in the address)`);
      await size(w < 600 ? w : w + 224, 860);
      await boot({ quant: true });
      for (const [route, card] of [['lab', 'lab'], ['brief:2026-11-30', 'brief'], ['strategies', 'strategies']]) {
        await c.send('Page.navigate', { url: 'about:blank' }); await sleep(200);
        await c.send('Page.navigate', { url: PAGE + '#alert=cortex:' + route });
        await until("document.querySelector('.tb-navtab')", 20000);
        ok(`#alert=cortex:${route} lands on Neo Cortex`, await until(onCortex, 12000), await where());
        ok(card === 'lab' ? '...and the research opens (the Lab section on the page)' : `...on its card (${card})`, await until(flashed(card), 6000), await where());
        await closeDrawer();
      }
      console.log(`${w}: TradeHub already open on Portfolio (the service worker posts the link)`);
      await c.send('Page.navigate', { url: PAGE }); await until("document.querySelector('.tb-navtab')", 20000); await sleep(800);
      await js(`var t=[...document.querySelectorAll('.tb-navtab[data-navid="portfolio"]')].find(function(b){return b.offsetParent;}); if(t) t.click(); return 1;`); await sleep(400);
      await js(`location.hash='alert=cortex:lab'; return 1;`);
      ok('an open page goes to Neo Cortex and opens the research', await until(onCortex + ' && ' + flashed('lab'), 12000), await where());
      await closeDrawer();
    }
    console.log('\n390: Display Mode on (it hides Neo Cortex): the tap asks first');
    await size(390, 860);
    await boot({ quant: true, ls: { tradehub_display_mode: '1' } });
    await c.send('Page.navigate', { url: PAGE + '#alert=cortex:lab' });
    await until("document.querySelector('.tb-navtab')", 20000);
    ok('an in-page question, not a silent jump to Portfolio', await until(`!!document.getElementById('uim-overlay') && getComputedStyle(document.getElementById('uim-overlay')).display !== 'none' && document.getElementById('uim-overlay').getBoundingClientRect().width > 0 && /Display Mode/.test(document.getElementById('uim-overlay').innerText) && /Show Neo Cortex/i.test(document.getElementById('uim-ok').innerText)`, 12000), await where());
    await js(`document.getElementById('uim-cancel').click(); return 1;`); await sleep(600);
    ok('Cancel keeps Display Mode on and stays off Neo Cortex', await js(`return document.documentElement.classList.contains('tb-privacy') && !(${onCortex});`), await where());
    await c.send('Page.navigate', { url: 'about:blank' }); await sleep(200);
    await c.send('Page.navigate', { url: PAGE + '#alert=cortex:lab' });
    await until("document.getElementById('uim-ok') && getComputedStyle(document.getElementById('uim-overlay')).display !== 'none' && document.getElementById('uim-overlay').getBoundingClientRect().width > 0", 15000);
    await js(`document.getElementById('uim-ok').click(); return 1;`);
    ok('Show Neo Cortex turns Display Mode off and opens the research', await until(`!document.documentElement.classList.contains('tb-privacy') && localStorage.getItem('tradehub_display_mode') === '0' && ${onCortex} && ${flashed('lab')}`, 12000), await where());
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { fail++; console.log('  FAIL threw: ' + (e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { c.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
