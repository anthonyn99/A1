// TradeHub Helios ▸ Live (mock) in the real page (Batch 13 L6 + L7, A1-Priv docs/TradeHub/helios-live.md;
// A1-Priv TradeHub/ui/cortex-live.js). The sub-tab says Live (mock), shows the book, its fixed limits, how a strategy
// graduates, the strategies on it with their step and drift, the Ready list and its journal; Go live (mock), Back to
// paper, the kill switch and Resume each ask first in the page and send exactly what quant-bot needs; Iris can read the
// book and never press those four; an alert's cortex:live link opens it; leaving it leaves nothing behind. Desktop and phone.
//
// Run: node tests/live/tradehub-cortex-live.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const P = `document.querySelector('[data-ncx-livepage]')`;
  const openLive = async () => { await js(`var o=document.querySelector('[data-ncx-sub="overview"]'); if(!o.classList.contains('is-on')) o.click(); var b=document.querySelector('[data-ncx-okind="live"]'); b && b.click(); return 1;`); return until(`${P} && ${P}.querySelector('[data-ncx-live-status="Running"], [data-ncx-live-status="Stopped"], [data-ncx-live-status="Not set up"]')`, 10000); };
  const yes = async () => { const shown = await until(`document.querySelector('#uim-overlay.show')`, 3000); await js(`document.querySelector('#uim-ok').click(); return 1;`); return shown; };
  const posts = () => (bot.live ? bot.live.posts : []);
  try {
    console.log('\n1. The sub-tab (1600)');
    await size(1600, 1000);
    await boot({ quant: true });
    await tab('cortex');
    await until(`document.querySelector('[data-ncx-sub]')`, 15000);
    ok('Overview has a Live (mock) | Paper | Shadow switch; neither side has a pill of its own (Tony 2026-12-14)', await js(`document.querySelector('[data-ncx-sub="overview"]').click(); var b=[...document.querySelectorAll('[data-ncx-okind]')]; return b.map(function(x){return x.textContent;}).join('|')==='Live (mock)|Paper|Shadow' && !document.querySelector('[data-ncx-sub="shadow"]') && b[0].offsetWidth>0 && !document.querySelector('[data-ncx-sub="live"]');`));
    // Tony 2026-12-14: a first click never hides the whole tab for a stylesheet (it read as the page refreshing).
    await js(`window.__waits=[]; var was=document.documentElement.classList.contains('tb-css-wait'); new MutationObserver(function(){ var now=document.documentElement.classList.contains('tb-css-wait'), came=now&&!was; was=now; if(came) window.__waits.push([...document.querySelectorAll('link[data-loading]')].map(function(l){return l.id;}).join('+')+' at '+(document.querySelector('[data-ncx-sub].is-on')||{}).textContent); }).observe(document.documentElement,{attributes:true,attributeFilter:['class']}); return 1;`);
    ok('it opens on one GET /live and says Running; the switch and the Overview pill stay on', await openLive() && (bot.liveReads || 0) === 1
      && await js(`return document.querySelector('[data-ncx-okind="live"]').classList.contains('is-on') && document.querySelector('[data-ncx-sub="overview"]').classList.contains('is-on');`));
    ok('...and that no real money can move', await js(`return /A paper account: no real money can move/.test(${P}.innerText);`));
    ok('the book: equity, today, this week, deployed, each over its limit', await js(`var t=${P}.querySelector('[data-ncx-live-book]').innerText; return /\\$5,031\\.40/.test(t) && /\\+\\$12\\.60/.test(t) && /\\+\\$21\\.30\\s+Back to paper at −\\$200/.test(t) && /\\$640\\.00\\s+Of \\$2,500 · 1 of 4 positions/.test(t);`),
      await js(`return ${P}.querySelector('[data-ncx-live-book]').innerText;`));
    ok('its limits (shorts, every desk, the daily and weekly loss)', await js(`var t=${P}.querySelector('[data-ncx-live-limits]').innerText; return /Up to \\$1,000/.test(t) && /0\\.25% to 0\\.5%/.test(t) && /2% \\(\\$100\\)/.test(t) && /4% \\(\\$200\\)/.test(t) && /Shorts\\s*Up to \\$1,250/.test(t) && /Day, Swing, Invest, Scalp/.test(t);`),
      await js(`return ${P}.querySelector('[data-ncx-live-limits]').innerText;`));
    ok('how a strategy graduates: 25%, 50%, 100%, then back to paper', await js(`return [...${P}.querySelectorAll('[data-ncx-live-ramp] li b')].map(function(b){return b.textContent;}).join()==='25%,50%,100%,Paper';`));
    ok('the strategy on it: its step (2 of 3 marks lit), its review against paper, since when (rulebook 18)', await js(`var r=${P}.querySelector('[data-ncx-live-row="trend-ma-pullback"]'), t=r.innerText; return r.querySelectorAll('.ncl-steps i.is-on').length===2 && /50% of its size/.test(t) && /over 3 shared trades: \\+0\\.02 R a trade; 0 of 3 entries missed/.test(t) && /(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \\d{1,2}, \\d{1,2}:\\d{2} (AM|PM)/.test(t) && / · (just now|\\d+[mhd] ago)/.test(t);`),
      await js(`return ${P}.querySelector('[data-ncx-live-row]').innerText;`));
    ok('the Ready list offers Go live (mock), outlined', await js(`var b=${P}.querySelector('[data-ncx-live-readyrow="rs-momentum-swing"] [data-ncx="live-go"]'); return !!b && b.textContent==='Go live (mock)' && getComputedStyle(b).borderTopStyle==='solid' && !b.disabled;`));
    ok('the journal: each row its own outlined card', await js(`var r=[...${P}.querySelectorAll('[data-ncx-live-ev]')]; return r.length===2 && r.every(function(x){return getComputedStyle(x).borderTopStyle==='solid';});`));
    ok('the pink: the lit step marks', await js(`return getComputedStyle(${P}.querySelector('.ncl-steps i.is-on')).backgroundColor==='rgb(240, 179, 203)';`));
    ok('Refresh is the circular arrow; every card\'s "?" sits beside its name', await js(`var r=${P}.querySelector('[data-ncx="live-refresh"]'); return !!r.querySelector('svg') && !r.textContent.trim() && [...${P}.querySelectorAll('.nc-card-t')].length===6 && [...${P}.querySelectorAll('.nc-card-t')].every(function(t){ var a=t.querySelector('.nc-label').getBoundingClientRect(), q=t.querySelector('.nc-about').getBoundingClientRect(); return q.width>0 && q.left-a.right<14; });`));
    await sleep(900);   // the entrance has ended
    ok('cards in a row share its height; 16 px between them', await js(`var c=[...${P}.querySelectorAll('.nc-card')].map(function(x){return x.getBoundingClientRect();}); return Math.abs(c[2].height-c[3].height)<1 && Math.abs(c[3].height-c[4].height)<1 && Math.abs(c[5].height-c[6].height)<1 && Math.abs(c[3].left-c[2].right-16)<1 && Math.abs(c[1].top-c[0].bottom-16)<1;`));
    await sleep(900); await shot('live-1600'); await js(`document.querySelector('[data-ncx-okind="overview"]').click(); return 1;`); await sleep(1500); await shot('paper-1600'); bot.liveReads = 0; await openLive(); await sleep(400);

    console.log('\n2. Out of Iris\'s reach; Iris reads it');
    ok('Go live (mock), Back to paper, the kill switch sit inside [data-iris-skip]', await js(`return ['live-go','live-demote','live-kill'].every(function(k){ var b=${P}.querySelector('[data-ncx="'+k+'"]'); return b && !!b.closest('[data-iris-skip]'); });`));
    ok('Iris\'s screen control does not list them', await js(`var S=await import('/A1/TradeHub/iris/screen.js'); var list=(S.controls ? S.controls() : (S.census ? S.census() : [])); var names=list.map(function(x){return x.label;}).join("|"); return !/Go live \\(mock\\)|Back to paper|Kill switch/.test(names);`),
      await js(`var S=await import('/A1/TradeHub/iris/screen.js'); return Object.keys(S).join();`));
    ok('Iris reads the book (status, step, Ready) and has no Go live', await js(`var R=(await import('/A1/TradeHub/iris/reg/index.js')).Registry; var e=R.list().find(function(x){return x.id==='helios-live';}); var r=await e.readers.book.read(); return r.status==='running' && r.strategies[0].step===0.5 && r.ready[0].id==='rs-momentum-swing' && !Object.keys(e.actions).some(function(k){return /go|enroll|resume/i.test(k);});`));

    console.log('\n3. Each decision asks first, in the page');
    await js(`${P}.querySelector('[data-ncx="live-go"]').click(); return 1;`);
    ok('Go live (mock) asks first (not the browser) and names what happens', await until(`document.querySelector('#uim-overlay.show') && /Send RS momentum swing to Live \\(mock\\)\\? It starts at a quarter of its size/.test(document.querySelector('#uim-msg').textContent)`, 3000));
    await js(`document.querySelector('#uim-cancel').click(); return 1;`);
    ok('No sends nothing', await until(`!document.querySelector('#uim-overlay.show')`, 2000) && posts().length === 0);
    await js(`${P}.querySelector('[data-ncx="live-go"]').click(); return 1;`);
    ok('Yes sends Go live with your name and a confirm, then reads again', await yes() && await until(`${P}.querySelector('[data-ncx-live-row="rs-momentum-swing"]')`, 4000)
      && JSON.stringify(posts()[0]) === JSON.stringify(['/live/enroll', { strategy: 'rs-momentum-swing', version: 1, confirm: true, by: 'tony' }]) && bot.liveReads === 3,
      JSON.stringify(posts()));
    ok('...it is on the book at 25% (one mark lit) and gone from Ready', await js(`var r=${P}.querySelector('[data-ncx-live-row="rs-momentum-swing"]'); return r.querySelectorAll('.ncl-steps i.is-on').length===1 && !${P}.querySelector('[data-ncx-live-readyrow]') && /Nothing is ready yet/.test(${P}.innerText);`));
    await js(`${P}.querySelector('[data-ncx-live-row="trend-ma-pullback"] [data-ncx="live-demote"]').click(); return 1;`);
    ok('Back to paper asks first, then sends that strategy only', await yes() && await until(`/Back on paper/.test(${P}.querySelector('[data-ncx-live-row="trend-ma-pullback"]').innerText)`, 4000)
      && JSON.stringify(posts()[1]) === JSON.stringify(['/live/demote', { strategy: 'trend-ma-pullback', version: 1, confirm: true }]));
    await js(`${P}.querySelector('[data-ncx="live-kill"]').click(); return 1;`);
    ok('the kill switch asks first (danger), says paper keeps trading', await until(`document.querySelector('#uim-overlay.show') && /Paper keeps trading/.test(document.querySelector('#uim-msg').textContent)`, 3000));
    await yes();
    ok('...then the book says Stopped, and offers Resume instead', await until(`${P}.querySelector('[data-ncx-live-status="Stopped"]') && ${P}.querySelector('[data-ncx="live-resume"]') && !${P}.querySelector('[data-ncx="live-kill"]')`, 4000));
    await js(`${P}.querySelector('[data-ncx="live-resume"]').click(); return 1;`);
    ok('Resume asks first, then it runs again', await yes() && await until(`${P}.querySelector('[data-ncx-live-status="Running"]')`, 4000) && posts().map((x) => x[0]).join() === '/live/enroll,/live/demote,/live/kill,/live/resume');
    ok('nothing polls: one read on open, one for the Iris reader, one after each of the four actions', bot.liveReads === 6, bot.liveReads);
    // Audit 2026-12-22 (finding 4): a kill that leaves something open: Stopping, the report, Recheck (asks first) and no
    // Resume until a recheck finds the book flat. Recheck never resumes.
    bot.killLeaves = true;
    await js(`${P}.querySelector('[data-ncx="live-kill"]').click(); return 1;`); await yes();
    ok('a kill that leaves AMD open says Stopping, names it and what could not be read, and offers Recheck, not Resume',
      await until(`${P}.querySelector('[data-ncx-live-status="Stopping"]') && ${P}.querySelector('[data-ncx="live-recheck"]') && !${P}.querySelector('[data-ncx="live-resume"]')`, 4000)
      && await js(`var t=${P}.querySelector('[data-ncx-live-note]').textContent; return /still open: AMD 3/.test(t) && /orders could not be read/.test(t) && /stops were canceled/.test(${P}.innerText);`),
      await js(`return ${P}.querySelector('[data-ncx-live-note]').textContent + ' | ' + ${P}.querySelector('.ncl-lead').textContent;`));
    ok('Recheck sits out of Iris\'s reach', await js(`return !!${P}.querySelector('[data-ncx="live-recheck"]').closest('[data-iris-skip]');`));
    await js(`${P}.querySelector('[data-ncx="live-recheck"]').click(); return 1;`);
    ok('Recheck asks first; once flat the book says Stopped and offers Resume; nothing resumed by itself', await yes()
      && await until(`${P}.querySelector('[data-ncx-live-status="Stopped"]') && ${P}.querySelector('[data-ncx="live-resume"]')`, 4000)
      && posts().slice(-2).map((x) => x[0]).join() === '/live/kill,/live/recheck');
    bot.killLeaves = false;
    await js(`${P}.querySelector('[data-ncx="live-resume"]').click(); return 1;`); await yes();
    await until(`${P}.querySelector('[data-ncx-live-status="Running"]')`, 4000);

    console.log('\n4. Leaving, the alert link, the phone');
    await js(`document.querySelector('[data-ncx-okind="overview"]').click(); return 1;`);
    ok('Paper swaps back to its Overview and unmounts it: no Iris hook left', await until(`!document.querySelector('[data-ncx-livepage]')`, 4000) && await js(`return !(globalThis._tbOps && globalThis._tbOps.cortexLive);`));
    await js(`var A=await import('/A1/TradeHub/ui/alerts.js'); A.routeAlert('cortex:live'); return 1;`);
    ok('an alert\'s cortex:live link opens Live (mock)', await until(`document.querySelector('[data-ncx-livepage]')`, 8000));
    for (const s of await js(`return [...document.querySelectorAll('[data-ncx-sub]')].map(function(x){return x.dataset.ncxSub;});`)) { await js(`document.querySelector('[data-ncx-sub="${s}"]').click(); return 1;`); await sleep(1500); }
    ok('no Helios sub-tab\'s first click hides the tab again (no stylesheet arrives late)', await js(`return window.__waits.length===0;`), await js(`return window.__waits.join();`));
    // The fill slides by a transform (the compositor's), so a side that builds on the click cannot freeze it halfway; and
    // Shadow's records scroll inside their card, which ends on the screen (Tony 2026-12-14).
    for (const [W, H] of [[1600, 1000], [1280, 760], [820, 1100], [390, 844]]) {
      await size(W, H); await sleep(500); await openLive(); await sleep(400);
      const slid = JSON.parse(await js(`window.__seg=null; document.querySelector('[data-ncx-okind="shadow"]').click(); return new Promise(function(ok){ requestAnimationFrame(function(){ requestAnimationFrame(function(){ var p=document.querySelector('.nc-ov-h .tbv2-seg-pill'), a=p.getAnimations(); ok(JSON.stringify(a.map(function(x){ return [x.id, x.constructor.name, Object.keys(x.effect.getKeyframes()[0]).filter(function(k){return /left|right|width|transform$/.test(k);}).join()]; }))); }); }); });`));
      ok(W + ': the switch\'s fill slides by transform alone', slid.length === 1 && slid[0][0] === 'tb-seg' && slid[0][2] === 'transform', JSON.stringify(slid));
      await until(`!!document.querySelector('[data-ncx-subpage="shadow"]:not([data-ncx-loading]):not(.nc-staged) .nc-shadow-list')`, 6000);
      await js(`document.querySelectorAll('.nc-shadow-list details').forEach(function(d){ d.open=true; }); return 1;`); await sleep(700);
      const f = JSON.parse(await js(`var l=document.querySelector('.nc-shadow-list'), s=l.closest('.tb-scroll-visible'), c=l.closest('.nc-card').getBoundingClientRect(), v=s.getBoundingClientRect(); return JSON.stringify({ page: s.scrollHeight - s.clientHeight, list: l.scrollHeight - l.clientHeight, h: l.clientHeight, gap: Math.round(v.bottom - c.bottom), over: getComputedStyle(l).overflowY });`));
      ok(W + 'x' + H + ': Shadow scrolls inside its card and the page does not', f.over === 'auto' && f.list > 0 && (W === 390 ? f.h >= 260 && f.h < H : f.page <= 1 && f.gap >= 8 && f.gap <= 40 && f.h >= 180), JSON.stringify(f));
      await shot('shadow-' + W);
    }
    await size(1600, 1000); await openLive();
    await size(390, 844);
    await sleep(500);
    ok('phone: no sideways scroll; the cards stack', await until(`${P} && document.documentElement.scrollWidth <= window.innerWidth + 1`, 4000) && await js(`var cs=[...${P}.querySelectorAll('.nc-card')]; return cs.length>=6 && cs.every(function(x){ return x.getBoundingClientRect().right <= window.innerWidth + 1; });`),
      await js(`return document.documentElement.scrollWidth + ' ' + window.innerWidth;`));
    await shot('live-390'); await js(`${P}.querySelector('[data-ncx-live-journal]').scrollIntoView(); return 1;`); await sleep(300); await shot('live-390-b');
    bot.liveConfigured = false;
    await js(`globalThis._tbOps.cortexLive.refresh(); return 1;`);
    ok('not set up: it says so, and Go live (mock) waits for the account', await until(`${P}.querySelector('[data-ncx-live-status="Not set up"]') && /Waiting for its Alpaca paper account/.test(${P}.innerText)`, 4000));
    await shot('live-390-unset'); await size(1600, 1000); await sleep(700); await shot('live-1600-unset');
    ok('no page errors', !errs.length, errs.slice(0, 3).join(' | '));
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e.stack || e)); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  try { await c.close(); } catch (e) { /* closed */ }
  process.exit(fail ? 1 : 0);
})();
