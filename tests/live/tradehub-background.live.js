// Fed odds, Fear and positioning, and the Treasury auctions (Batch 31 TH3) in the real page on a desktop, a tablet and a phone.
// Run: CDP_PORT=9482 [W=390] node tests/live/tradehub-background.live.js   (SHOTS_DIR=... keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) fail++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra).slice(0, 700))); };
const iso = (n) => new Date(CLOCK + n * 86400000).toISOString().slice(0, 10);
const cal = { generatedAt: CLOCK, events: [{ id: 'e1', kind: 'macro', category: 'inflation', name: 'CPI', date: iso(1), time: '08:30', importance: 'high' }, { id: 'e2', kind: 'macro', category: 'fed', name: 'FOMC minutes', date: iso(1), time: '14:00', importance: 'medium' }, { id: 'e3', kind: 'earnings', ticker: 'NVDA', name: 'NVDA earnings', date: iso(1), when: 'amc' }] };
(async () => {
  const api = quantApi(), base = api.mock.handle.bind(api.mock); let asked = 0, down = false;
  const mock = { ...api.mock, handle: (req) => { if (new URL(req.url).pathname === '/background' && req.method === 'GET') { asked++; if (down) return { status: 500, json: { ok: false, error: 'down' } }; } return base(req); } };
  const c = await connect({ mock }), errs = [];
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
    const { js, until, size, boot, tab, shot } = driver(c);
    const fits = (sel) => js(`return [...document.querySelectorAll('${sel}')].map(function(e){ return { page: document.documentElement.scrollWidth <= innerWidth + 1, cut: [...e.querySelectorAll('b,span,small,p')].filter(function(x){ return x.offsetParent && x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).display !== 'inline'; }).map(function(x){return x.textContent;}).slice(0,4), over: (function(){ var b=e.closest('.lay-body')||e.parentElement; return b.scrollHeight - b.clientHeight; })() }; });`);
    for (const w of process.env.W ? [Number(process.env.W)] : [1600, 820, 390]) {
      console.log('\n' + w + ' px'); asked = 0;
      await size(w, w < 600 ? 844 : 1000);
      await boot({ docs: { 'dashboards/market_calendar': cal, 'dashboards/tradeboard_marketcal': cal } });
      await tab('market');
      ok('Fed odds are drawn', await until(`!!document.querySelector('[data-mb=fed] [data-mb-move=hike]')`, 15000), await js(`return [...document.querySelectorAll('.lay-card')].map(function(e){return e.textContent.slice(0,60);});`));
      ok('Fear and positioning is drawn', await until(`document.querySelectorAll('[data-mb=mood] [data-mb-cot]').length === 4`, 8000));
      ok('one request for both cards', asked === 1, asked);
      const sum = await js(`return [...document.querySelectorAll('[data-mb-move] b')].reduce(function(s,e){return s+(parseFloat(e.textContent)||0);},0);`);
      ok('raise, hold and cut add to 100%', Math.abs(sum - 100) <= 1, sum);
      ok('both say Background only', await js(`return [...document.querySelectorAll('.mb-foot')].every(function(e){return /Background only\\./.test(e.textContent);});`));
      const f = await fits('[data-mb]'); ok('nothing cut, hidden or sideways', f.length === 2 && f.every((x) => x.page && !x.cut.length && x.over <= 1), f);
      await js(`document.querySelector('[data-mb=fed]').scrollIntoView({block:'center'}); 1`); await sleep(700); await shot('bg-market-' + w);
      if (w < 600) { await js(`document.querySelector('[data-mb=mood]').scrollIntoView({block:'center'}); 1`); await sleep(500); await shot('bg-mood-' + w); }
      await tab('catalysts');
      ok('the auctions are on Catalysts', await until(`/3-year and 10-year Treasury auctions/.test(document.querySelector('.cat-page')?.textContent||'')`, 10000), await js(`return document.querySelector('.cat-page')?.textContent.slice(0,500);`));
      const day = await js(`var d=document.querySelector('.cat-col[data-date="${iso(1)}"]'); return [...d.querySelectorAll('.cat-card')].map(function(e){return e.textContent;});`);
      ok('...between the morning and the afternoon releases, with no debrief button', day.length === 4 && /Earnings/.test(day[0]) && /CPI/.test(day[1]) && /Treasury auctions/.test(day[2]) && /minutes/.test(day[3]), day);
      ok('...no second request', asked === 1, asked);
      await js(`[...document.querySelectorAll('.cat-bar button')].find(function(b){return /^Events/.test(b.textContent);}).click(); 1`); await sleep(300);
      ok('...not among Events', !(await js(`return /Treasury/.test(document.querySelector('.cat-page').textContent);`)));
      await js(`[...document.querySelectorAll('.cat-bar button')].find(function(b){return /^All/.test(b.textContent);}).click(); 1`); await sleep(500);
      ok('...page not sideways', await js(`return document.documentElement.scrollWidth <= innerWidth + 1;`)); await shot('bg-catalysts-' + w);
      if (w > 1000) {
        const iris = await js(`return Promise.all([import('./TradeHub/iris/registry.js'),import('./TradeHub/iris/reg/market.js'),import('./TradeHub/iris/reg/catalysts.js')]).then(async function(m){ var R=m[0].Registry, g=R.get?R.get('market'):null, k=R.get?R.get('catalysts'):null; return { odds: await g.readers.fedOdds.read(), mood: await g.readers.mood.read(), week: await k.readers.period.read({period:'week',kind:'macro'}) }; });`);
        ok('Iris reads the odds, the mood and the auctions', iris && iris.odds.meetings.length >= 1 && iris.mood.futures.rows.length === 4 && /Treasury/.test(JSON.stringify(iris.week)), iris);
        down = true; await boot({ docs: { 'dashboards/market_calendar': cal, 'dashboards/tradeboard_marketcal': cal } }); await tab('market');
        ok('the source down: both cards say so', await until(`[...document.querySelectorAll('.mk-empty')].filter(function(e){return /could not load/.test(e.textContent);}).length >= 2`, 12000), await js(`return [...document.querySelectorAll('.mk-empty')].map(function(e){return e.textContent;});`));
        down = false;
      }
    }
    ok('no page errors', errs.length === 0, errs.slice(0, 3));
  } finally { await c.close?.(); }
  console.log(fail ? `\n${fail} failed` : '\nall passed'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
