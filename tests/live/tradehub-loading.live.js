// TradeHub while its data is on the way, in the real page (Tony 2026-12-14): a tab or a Helios sub-tab whose first read is
// still out shows the loading ring alone, never cards half empty under it; then it comes in, and opening it again never
// hides it. Also that day's layout fixes: the Journal's two switches on one line and one height, Activity's moves scrolling
// inside their card on lighter rows, Control's Trash ending where the cards end, Playbook's switch beside its title.
//
// Run: node tests/live/tradehub-loading.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); } };

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  let slow = 0;
  const handle = (req) => {
    const r = req.url.startsWith(BOT) ? bot.handle(req) : base(req);
    return !slow || req.method === 'OPTIONS' ? r : Promise.resolve(r).then((v) => new Promise((go) => setTimeout(() => go(v), slow)));
  };
  const c = await connect({ mock: { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle } });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab, shot } = driver(c);
  const VIS = `var v=function(e){ var r=e.getBoundingClientRect(), o=e; if(!r.width||!r.height||getComputedStyle(e).visibility==='hidden') return false; for(;o&&o!==document.body;o=o.parentElement) if(getComputedStyle(o).opacity==='0') return false; return true; };`;
  try {
    console.log('\n1. TradeHub tabs');
    await size(1440, 900); await boot({ quant: true });
    for (const t of ['market', 'trading', 'charts']) {
      slow = 1500; await tab(t);
      const held = await until(`document.querySelector('.tb-hold')`, 4000);
      ok(t + ': the ring alone, no card showing', held && await js(`${VIS} return ![...document.querySelectorAll('.tb-hold *')].some(v);`));
      ok('...then it comes in', await until(`!document.querySelector('.tb-hold')`, 9500)); slow = 0;
      await sleep(1800); await tab('portfolio'); await sleep(300); await tab(t);
      ok('...and opening it again never hides it', await js(`var held=document.querySelector('.tb-hold'); return !held;`));
    }

    console.log('\n2. Helios sub-tabs');
    for (const s of ['overview', 'board', 'funnel', 'strategies', 'journal']) {
      slow = 0; await boot({ quant: true }); await js(`localStorage.setItem('tradehub_cortex_sub','${s}'); localStorage.setItem('tradehub_cortex_okind','overview'); return 1;`);
      slow = 4000; await tab('cortex'); await until(`document.querySelector('[data-ncx-loading]')`, 8000); await sleep(3000);
      const st = JSON.parse(await js(`${VIS} var p=document.querySelector('.nc-view'); return JSON.stringify({ rings:[...p.querySelectorAll('.tb-loading,.nc-skel')].filter(v).length, cards:[...p.querySelectorAll('.nc-card,.nc-col,.tbt-card,.tbj-top,.nc-row')].filter(v).length });`));
      ok(s + ': three seconds in, one ring and no card under it', st.rings === 1 && st.cards === 0, JSON.stringify(st));
    }
    slow = 0;

    console.log('\n3. Journal, Control, Playbook');
    for (const [W, H] of [[1440, 900], [390, 844]]) {
      await size(W, H); await boot({ quant: true }); await js(`localStorage.setItem('tradehub_cortex_sub','journal'); localStorage.setItem('tradehub_cortex_jkind','paper'); return 1;`);
      await tab('cortex'); await until(`document.querySelector('.nc-journal:not(.nc-staged) [data-journal-view]')`, 12000);
      const h = JSON.parse(await js(`var a=document.querySelector('.nc-journal .nc-jseg').getBoundingClientRect(), b=document.querySelector('.nc-journal .nc-deskpills').getBoundingClientRect(); return JSON.stringify([a.top,a.height,b.top,b.height]);`));
      if (W > 600) ok('Live (mock) | Shadow | Paper and the desks: one line, one height', Math.abs(h[0] - h[2]) < 1 && Math.abs(h[1] - h[3]) < 1, h.join());
      await js(`var b=[...document.querySelectorAll('.nc-journal [data-journal-view] button')].find(function(x){return /Activity/.test(x.textContent);}); b.click(); return 1;`);
      await until(`document.querySelector('[data-ncx-journal-events] .nc-fitlist')`, 6000); await sleep(600);
      const m = JSON.parse(await js(`var l=document.querySelector('[data-ncx-journal-events] .nc-fitlist'), bg=getComputedStyle(l.firstElementChild).backgroundColor; for(var i=0;i<30;i++) l.append(l.firstElementChild.cloneNode(true)); var s=l.closest('.tb-scroll-visible'); return JSON.stringify({ bg:bg, h:l.clientHeight, all:l.scrollHeight, page:s.scrollHeight-s.clientHeight });`));
      ok(W + ': the moves scroll inside their card, on the lighter inner card', m.all > m.h && m.h >= 180 && (W < 600 || m.page <= 1) && m.bg === 'rgba(62, 61, 70, 0.62)', JSON.stringify(m));
      await shot('moves-' + W);
    }
    for (const W of [1440, 1920]) {
      await size(W, 900); await tab('prompt'); await sleep(900);
      const x = JSON.parse(await js(`var r=function(q){ return document.querySelector(q).getBoundingClientRect().right; }; return JSON.stringify([r('.tbv2-ctl .tbx-actions'), r('.tbv2-ctl .ctl-pane:not([hidden])>*')]);`));
      ok(W + ': Control\'s Trash ends where the card ends', Math.abs(x[0] - x[1]) < 1, x.join());
    }
    await tab('playbook'); await sleep(900);
    const gap = await js(`var t=document.querySelector('.tb-pb-titlebar .tbx-title').getBoundingClientRect(), s=document.querySelector('.tb-pb-titlebar .tb-pb-subtabs').getBoundingClientRect(); return s.left - t.right;`);
    ok('Notebook | Content sits beside Playbook', gap >= 8 && gap <= 40, gap);
  } catch (e) { ok('the run finished', false, e.stack || e); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
