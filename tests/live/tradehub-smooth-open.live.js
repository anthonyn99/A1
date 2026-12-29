// Every TradeHub tab opens as one move (Tony 2026-12-29: Market "just shows the cards showing up one by one ... ensure they
// ALL have smooth elegant fast transitions. Even ones that take a bit to load"). In the real page, on a slow and uneven
// connection, each tab opened cold and again:
//   1. what is under the title comes in together, never card by card;
//   2. the loading ring never blinks out or jumps while the tab waits (its module, its sheets, its first read);
//   3. whatever takes a loading ring's place rises in, however late.
// The code: A1-Priv tradehub.html (tbMotion.ring, tbHold, tbRingOut), TradeHub/ui/look-v2-base.css "ONE move".
//
// Run: node tests/live/tradehub-smooth-open.live.js   (own CDP_PORT; TABS=market,news and W=390 H=844 narrow it; ~70 s)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, bigJournal, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); } };
const now = +new Date(CLOCK), day = (n) => new Date(now + n * 864e5).toISOString().slice(0, 10), T = ['NVDA', 'AMD', 'MU'];
const DOCS = {
  'dashboards/tradeboard_journal': bigJournal(40),
  'dashboards/tradeboard_news': { generatedAt: now - 6e5, savedAt: now - 6e5, events: Array.from({ length: 12 }, (_, i) => ({ id: 'e' + i, primaryTicker: T[i % 3], sectors: ['Semiconductors'], impact: { tier: 'major', score: 90 - i },
    sentiment: { label: 'bull', score: 0.5 }, eventType: 'analyst', aiAnalyzed: true, ts: now - i * 6e5, summary: 'What happened.', sources: [{ headline: 'Story ' + i, url: 'https://example.com/' + i, name: 'Reuters', ts: now - i * 6e5 }] })) },
  'dashboards/market_calendar': { generatedAt: now - 6e5, savedAt: now - 6e5, events: Array.from({ length: 12 }, (_, i) => (i % 2 ? { id: 'mc_earnings_' + i, date: day(i >> 1), kind: 'earnings', category: 'earnings', name: 'NVDA Earnings', ticker: T[i % 3], when: 'amc', confirmed: true }
    : { id: 'mc_macro_' + i, date: day(i >> 1), kind: 'macro', category: 'inflation', name: 'CPI Report', importance: 'high' })) },
};
const PIECE = '.lay-card,.nc-card,.tb-card,.tbt-card,.tbj-top,.tbmk,.nh-feed>*,.cat-wkbox,.tbv2-bar,.tbv2-panel';
const PROBE = `(() => {
  const pane = () => document.querySelector('#tradeboard-root .tbq-pane');
  const op = (e, p) => { let o = 1; for (; e && e !== p.parentElement; e = e.parentElement) { const c = getComputedStyle(e); if (c.visibility === 'hidden') return 0; o *= +c.opacity; } return o; };
  const ringAt = (p) => {
    const at = (el, box) => { const c = getComputedStyle(el, '::after'); return +c.opacity > .05 ? Math.round(box.getBoundingClientRect().top + parseFloat(c.top)) : null; };
    if (document.documentElement.classList.contains('tb-css-wait')) return at(p, p);
    const h = p.querySelector('.tb-hold'); if (h) return op(h, p) > .05 ? at(h, h) : null;
    const n = p.querySelector('.tb-mk-host>.tb-loading'); if (!n || op(n, p) <= .05) return null;
    return Math.round(n.getBoundingClientRect().top + parseFloat(getComputedStyle(n, '::before').top));
  };
  let F = null;
  window.__open = () => { F = { t0: performance.now(), seen: new Map(), waits: new Map(), ring: [], last: undefined };
    const step = () => { if (!F) return; const t = Math.round(performance.now() - F.t0), p = pane();
      if (p) { const r = ringAt(p); if (r !== F.last) { F.last = r; F.ring.push([t, r]); }
        for (const e of p.querySelectorAll('${PIECE}')) { if (!F.waits.has(e) && e.getAnimations) F.waits.set(e, Math.max(0, ...e.getAnimations().map((a) => (a.effect && a.effect.getTiming().delay) || 0))); if (F.seen.has(e)) continue; const b = e.getBoundingClientRect(); if (b.width > 120 && b.height > 20 && b.top < innerHeight && b.bottom > 0 && op(e, p) > .04) F.seen.set(e, t); } }
      requestAnimationFrame(step); }; requestAnimationFrame(step); };
  window.__shut = () => { const r = { pieces: [...F.seen.values()], waits: [...F.seen.keys()].map((e) => F.waits.get(e) || 0), ring: F.ring }; F = null; return JSON.stringify(r); };
})();`;

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  let slow = 0, n = 0;
  const handle = (req) => { const r = req.url.startsWith(BOT) ? bot.handle(req) : base(req); if (!slow || req.method === 'OPTIONS') return r;
    const d = 150 + (n++ * 577) % slow; return Promise.resolve(r).then((v) => new Promise((go) => setTimeout(() => go(v), d))); };
  const c = await connect({ mock: { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle } });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
  const { js, size, boot, tab, until } = driver(c);
  const tabs = (process.env.TABS || 'market,trading,charts,cortex,portfolio,journal,news,catalysts,analysis,prompt').split(',');
  try {
    await size(+process.env.W || 1500, +process.env.H || 950);
    await boot({ quant: true, docs: DOCS }); await sleep(600);
    for (const mode of ['first time', 'again']) {
      console.log('\n' + mode);
      for (const id of tabs) {
        await tab(id === 'portfolio' ? 'prompt' : 'portfolio'); await sleep(250); slow = mode === 'again' ? 500 : 1700; n = 0;
        await js(`window.__open(); var t=[...document.querySelectorAll('[data-navid="${id}"]')].find(b=>b.offsetParent); if (t) t.click(); else window.dispatchEvent(new CustomEvent('tb-nav',{detail:{page:'${id}'}})); return 1;`);
        await until(`(() => { const p=document.querySelector('#tradeboard-root .tbq-pane'); return !document.documentElement.classList.contains('tb-css-wait') && !p.querySelector('.tb-hold,.tb-mk-host>.tb-loading,[data-ncx-loading]') && [...p.querySelectorAll('${PIECE}')].some(e=>e.offsetHeight>20); })()`, 9000);
        await sleep(650); slow = 0;
        const r = JSON.parse(await js('return window.__shut();')), at = r.pieces.sort((a, b) => a - b), spread = at.length ? at[at.length - 1] - at[0] : -1;
        // The delay each piece was given (one beat, 40 ms, at most), and what a busy test machine made of it.
        ok(`${id}: ${at.length} piece(s) come in together`, at.length > 0 && spread <= 120 && Math.max(...r.waits) <= 40, `each one's delay ${r.waits.join()}; on screen at ${at.join()}`);
        const on = r.ring.findIndex((x) => x[1] != null);
        if (on >= 0) {
          const ys = r.ring.filter((x) => x[1] != null).map((x) => x[1]), first = at[0] || 1e9;
          const gaps = r.ring.slice(on).map((x, i, a) => (x[1] == null ? (a[i + 1] ? a[i + 1][0] : x[0]) - x[0] : 0));
          ok(`${id}: one ring, never out or moved while it waits`, Math.max(...gaps, 0) <= 40 && Math.max(...ys) - Math.min(...ys) <= 3, JSON.stringify(r.ring) + ' first piece ' + first);
        }
      }
    }
    console.log('\nLate data');
    const late = JSON.parse(await js(`var h=document.querySelector('#tradeboard-root .tbq-pane .tbx-page, #tradeboard-root .tbq-pane > *'), box=document.createElement('div'); h.append(box); h.scrollIntoView();
      h.prepend(box); box.innerHTML='<div class="mk-empty tb-loading is-sm" role="status">Reading\u2026</div>'; await new Promise(r=>setTimeout(r,700));
      box.innerHTML='<div class="x1" style="height:60px;width:400px">a</div><div class="x2" style="height:60px;width:400px">b</div>'; await new Promise(r=>setTimeout(r,30));
      var a=[...box.children].map(e=>e.getAnimations().filter(x=>x.playState==='running').length); await new Promise(r=>setTimeout(r,500));
      box.children[0].textContent='tick'; box.append(Object.assign(document.createElement('div'),{style:'height:60px;width:400px'})); await new Promise(r=>setTimeout(r,30));
      var later=box.lastElementChild.getAnimations().length; box.remove(); return JSON.stringify({ a, later });`));
    ok('what takes a ring\'s place rises in', late.a.every((x) => x === 1), JSON.stringify(late));
    ok('...once: a later redraw stays still', late.later === 0, JSON.stringify(late));
    console.log('\nPortfolio: Activity, a slow read');
    await tab('portfolio'); await until(`document.querySelector('.tbv2-bar')`, 8000);
    const act = JSON.parse(await js(`var real=window.fetch, wait=700, w=[], on=true;
      window.fetch=function(u){ return /portfolio\\/activities/.test(String(u&&u.url||u)) ? new Promise(r=>setTimeout(()=>r(new Response(JSON.stringify({ok:true,items:[{id:'1',type:'DIVIDENDS',symbol:'NVDA',amount:4.1,date:'${day(-3)}'}]}),{headers:{'Content-Type':'application/json'}})),wait)) : real.apply(this,arguments); };
      var see=()=>{ if(!on) return; var p=document.querySelector('.tbv2'), e=p&&p.querySelector(':scope>.tb-act,:scope>.tb-act-empty'); if(e){ var b=e.getBoundingClientRect(), k=[!!p.querySelector('.tb-act-empty'),Math.round(b.left),Math.round(b.width)].join(); if(w[w.length-1]!==k) w.push(k); } requestAnimationFrame(see); };
      requestAnimationFrame(see); [...document.querySelectorAll('.tbv2-bar button')].find(b=>/^Activity/.test(b.textContent.trim())).click();
      await new Promise(r=>setTimeout(r,1700)); on=false; window.fetch=real; return JSON.stringify(w);`));
    const [reading, loaded] = [act.filter((x) => x.startsWith('true')), act.filter((x) => x.startsWith('false'))];
    ok('the card is as wide while it reads as when it is loaded', reading.length === 1 && loaded.length === 1 && reading[0].slice(5) === loaded[0].slice(6), act.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack || e); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
