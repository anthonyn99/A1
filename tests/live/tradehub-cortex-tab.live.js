// Helios N7 (A1-Priv docs/TradeHub/quant/n4-07.md): the Helios tab in the real page, quant-api and quant-bot
// played here. The tab and its four cards, the move and strategy drawers, the 30 s read with its ETag only while the tab
// is open and the market is open, Lab and Scorecard in the catalog, Display Mode hiding the tab (P2-21), three widths.
//
// Run: node tests/live/tradehub-cortex-tab.live.js   (own CDP_PORT; about 2 minutes: it waits out two 30 s reads)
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
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');   // the shared profile's cache has been seen corrupt
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const card = (id) => `document.querySelector('[data-ncx-card="${id}"]')`;
  const navHas = () => js(`return !![...document.querySelectorAll('.tb-navtab[data-navid="cortex"]')].find(function(b){return b.offsetParent;});`);
  const reads = (p) => bot.calls.filter((x) => x.p === p).length;

  try {
    console.log('\n1. The tab and its cards (1280)');
    await size(1280 + 224, 900);
    await boot({ quant: true });
    ok('the sidebar has Helios', await until(`!![...document.querySelectorAll('.tb-navtab[data-navid="cortex"]')].find(function(b){return b.offsetParent;})`, 10000));
    await tab('cortex');
    // D9: sub-tabs, each a static page; only the one on screen is drawn.
    ok('a pill bar of sub-tabs (D9): Overview open by default, a tablist Iris nav can read', await until(`!!document.querySelector('[data-ncx-subs][role="tablist"]')`, 10000) && await js(`var b=[...document.querySelectorAll('[data-ncx-subs] [role="tab"]')]; return b.map(function(x){return x.dataset.neoNav;}).join() === 'Overview,Desk,Board,Funnel,Strategies,Journal,Brain,Brief' && b[0].classList.contains('is-on') && b[0].getAttribute('aria-selected') === 'true' && b[1].getAttribute('aria-selected') === 'false';`),
      await js(`return document.querySelector('[data-ncx-subs]').outerHTML.slice(0, 400);`));
    ok('Overview (D9): the strip, Equity, Today, moves, Daily brief and Lab on the 12-column grid, the other sections not drawn', await until(`${card('status')} && ${card('equity')} && ${card('kpis')} && ${card('moves')} && ${card('briefline')} && ${card('lab')} && !${card('brief')} && !${card('strategies')} && !${card('shadow')} && !${card('scorecard')} && !${card('today')}`, 10000) && await js(`return !!document.querySelector('[data-cortex-tab] .nc-grid[data-ncx-subpage="overview"]') && !document.querySelector('[data-cortex-tab] .lay-card, [data-cortex-tab] .lay-add');`));
    const sub = async (id) => {
      if (id === 'shadow') {   // a side of Overview since 2026-12-14
        await js(`var o=document.querySelector('[data-ncx-sub="overview"]'); if (!o.classList.contains('is-on')) o.click(); document.querySelector('[data-ncx-okind="shadow"]').click(); 1`);
        await until(`!!document.querySelector('[data-ncx-subpage="shadow"]:not([data-ncx-loading])')`, 4000); return;
      }
      if (id === 'overview') await js(`var o=document.querySelector('[data-ncx-sub="overview"]'); if (!o.classList.contains('is-on')) o.click(); document.querySelector('[data-ncx-okind="overview"]').click(); 1`);
      await js(`document.querySelector('[data-ncx-sub="${id}"]').click(); 1`); await until(`!!document.querySelector('[data-ncx-subpage="${id}"]:not([data-ncx-loading])')`, 4000);
    };
    // D9_SHOTS=<folder>: a full-page picture of a sub-tab for the visual pass.
    const shot = async (name) => { if (!process.env.D9_SHOTS) return; await sleep(600); const m = await c.send('Page.getLayoutMetrics'); const hgt = Math.min(4000, Math.ceil(m.result.cssContentSize.height)); const r = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: m.result.cssLayoutViewport.clientWidth, height: hgt, scale: 1 } }); require('fs').writeFileSync(require('path').join(process.env.D9_SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
    ok('Status: the pill in the strip; Today: the P&L and the deployed meter', await until(`/running · paper/i.test(${card('status')}.innerText) && /\\+\\$84\\.20/.test(${card('kpis')}.innerText) && /\\$1,940\\.00/.test(${card('kpis')}.innerText) && !!${card('kpis')}.querySelector('[data-ncx-deployed] [role="progressbar"]')`, 8000), await js(`return ${card('status')}.innerText + ' | ' + ${card('kpis')}.innerText;`));
    ok('Equity: the hero, the change over 30 days walked back from the briefs, and the line', await until(`/\\$5,084\\.20/.test(${card('equity')}.innerText) && /\\+\\$108\\.70/.test(${card('equity')}.innerText) && !!${card('equity')}.querySelector('svg polyline')`, 8000), await js(`return ${card('equity')}.innerText;`));
    await js(`document.querySelector('[data-ncx-range="7d"]').click(); 1`);
    ok('...7D draws its own range and is remembered on this device', await until(`/in 7 days/.test(${card('equity')}.innerText) && document.querySelector('[data-ncx-range="7d"]').classList.contains('is-on') && localStorage.getItem('tradehub_cortex_eqrange') === '7d'`, 3000), await js(`return ${card('equity')}.innerText;`));
    await js(`document.querySelector('[data-ncx-range="30d"]').click(); 1`);
    ok('Today\'s moves: one row per move, newest first, each opens its drawer', await js(`var r=[...${card('moves')}.querySelectorAll('[data-ncx-event]')]; return r.length === 3 && /Sell AMD · 6 sh at 167\\.70/.test(r[0].innerText);`), await js(`return ${card('moves')}.innerText;`));
    await shot('overview-1280');
    // NC3 (cortex-redesign.md): one rhythm. Equity beside Today and moves beside the brief, each pair one height; the line fills its card.
    ok('NC3 Overview: Equity | Today and Moves | Brief share their rows (same top and bottom), even 16 px gaps, the equity line fills its card with a wash',
      await until(`(function(){ var q=function(id){ return document.querySelector('[data-ncx-sec="'+id+'"]').getBoundingClientRect(); }, e=q('equity'), k=q('kpis'), m=q('moves'), b=q('briefline'), near=function(a,b){ return Math.abs(a-b) < 1.5; };
        var ch=document.querySelector('[data-ncx-sec="equity"] .nc-chart.is-fit.has-area'), sv=ch && ch.querySelector('svg');
        return near(e.top,k.top) && near(e.bottom,k.bottom) && near(m.top,b.top) && near(m.bottom,b.bottom) && near(k.left-e.right,16) && near(m.top-e.bottom,16) && !!ch.querySelector('polygon.area') && sv && Math.abs(sv.getBoundingClientRect().height - ch.clientHeight) < 2; })()`, 4000),
      await js(`return JSON.stringify(['equity','kpis','moves','briefline'].map(function(id){ var r=document.querySelector('[data-ncx-sec="'+id+'"]').getBoundingClientRect(); return [id, Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; }));`));
    ok('Status strip: On paper and In shadow counts', await js(`var t=${card('status')}.innerText; return /On paper/i.test(t) && /In shadow/i.test(t) && !/Waiting/i.test(t);`), await js(`return ${card('status')}.innerText;`));
    ok('Status strip (F10): where it runs, the Cloud VM not up yet and the PC beating (read once a visit)', await until(`!!document.querySelector('[data-ncx-host="vm"]')`, 6000) && await js(`return /Cloud VM not up yet/.test(document.querySelector('[data-ncx-host="vm"]').innerText) && /^PC, /.test(document.querySelector('[data-ncx-host="pc"]').innerText.trim()) && !/covering/.test(document.querySelector('[data-ncx-host="pc"]').innerText);`) && (bot.hostReads || 0) === 1, String(bot.hostReads));
    ok('Daily brief line: says when it is written (no brief yet), and opens the Brief sub-tab', await js(`return /written after each close/i.test(${card('briefline')}.innerText) && !!${card('briefline')}.querySelector('[data-ncx-brief-when]') && !!${card('briefline')}.querySelector('[data-ncx="read-brief"]');`));
    await sub('strategies');
    ok('Strategies sub-tab: Strategies and Inactive; Overview\'s sections gone; the choice saved on this device', await js(`return !!${card('strategies')} && !!${card('inactive')} && !${card('scorecard')} && !${card('status')} && localStorage.getItem('tradehub_cortex_sub') === 'strategies';`));
    const before = await js(`return document.querySelector('[data-ncx-subpage]').outerHTML.length;`);
    const node = await js(`window.__ncxPage = document.querySelector('[data-ncx-subpage]'); document.querySelector('[data-ncx-sub="strategies"]').click(); return window.__ncxPage === document.querySelector('[data-ncx-subpage]');`);
    ok('...clicking the sub-tab already open does nothing (the same page stays)', node === true && before > 0);
    ok('Strategies: the running one with its stage and record', await js(`var t=${card('strategies')}.textContent; return /Semis opening-range breakout/.test(t) && /active/i.test(t) && /Trades/.test(t) && /14/.test(t) && /64%/.test(t) && !/Quality leaders/.test(t) && !/Gap and go/.test(t);`), await js(`return ${card('strategies')}.textContent;`));   // 2026-12-05 evening: shadow and inactive have their own sections
    ok('...NC7: each desk its own section in its colour, with a slot meter counting the slot holders (never "6 of 3")', await js(`var d=document.querySelector('[data-ncx-strat-desk="day"]'), m=d && d.querySelector('[data-ncx-slots]'); return !!m && /^\\d+\\/\\d+$/.test(m.dataset.ncxSlots) && getComputedStyle(d).getPropertyValue('--dk').trim() === '#c0aeea' && /of \\d+ slots|slots · \\d+ over/.test(m.innerText);`), await js(`var m=document.querySelector('[data-ncx-slots]'); return m ? m.outerHTML.slice(0,300) : 'none';`));
    ok('...the line under them adds up to the Paper Journal: closed, stopped, locked in (Tony 2026-12-31)', await js(`var g=function(k){var e=document.querySelector('[data-ncx-book="'+k+'"] b'); return e ? Number(e.innerText.replace('−','-').replace(/[$+,]/g,'')) : NaN;}; return Math.abs(g('here')+g('stopped')+g('locked')-g('total')) < 0.005 && g('locked') === 27.16 && /1 open · \\+\\$27\\.16 locked in/.test(document.querySelector('[data-ncx-openn]').innerText);`), await js(`return ${card('strategies')}.innerText;`));
    await shot('strategies-rows');
    await sub('shadow');
    ok('Shadow (uncapped, 2026-12-05 night): totals over every record, the shadow one open, its twin closed below', await until(`/Quality leaders/.test(${card('shadow')}.innerText)`, 8000) && await js(`var c=${card('shadow')}, t=c.innerText, q=document.querySelector('[data-ncx-shadow-strat="quality"]'), w=document.querySelector('[data-ncx-shadow-strat="semis-orb"]'); return /In shadow\\s*1/i.test(t) && /Ready for paper\\s*0/i.test(t) && /twins of the strategies on test \\(1\\)/i.test(t) && /Open positions\\s*3/i.test(t) && /\\+\\$9\\.30/.test(t) && q && q.open && w && !w.open && w.classList.contains('is-twin') && /Uncapped twin/i.test(w.innerText) && !!document.querySelector('[data-ncx-shadow-twins]') && !/undefined|NaN/.test(t);`), await js(`return ${card('shadow')}.innerText;`));
    ok('...a record reads like a live account: summary, live stamp, progress toward paper, open positions marked now, closed trades', await js(`var q=document.querySelector('[data-ncx-shadow-strat="quality"]'), t=q.innerText, pos=q.querySelectorAll('[data-ncx-shadow-pos]'); return /2 open/.test(t) && /\\+\\$12\\.40/.test(t) && /3 closed/.test(t) && /\\+\\$7\\.50/.test(t) && /Live, as of/.test(t) && !!q.querySelector('.nc-dot.is-good') && /Shadow only: it buys at the close/.test(t) && pos.length === 2 && pos[0].getAttribute('data-ncx-shadow-pos') === 'AMD' && /\\$106\\.20/.test(pos[0].innerText) && /\\$175\\.00/.test(pos[1].innerText) && q.querySelectorAll('[data-ncx-shadow-trade]').length === 3 && /40,956 trades, PF 1\\.06/.test(q.querySelector('[data-ncx-shadow-about] [data-help]').dataset.help) && !!q.querySelector('[data-ncx="shadow-rules"]');`), await js(`return document.querySelector('[data-ncx-shadow-strat="quality"]').innerText;`));
    ok('...NC6: the totals on one line, the rules behind its "?", each heading in its desk colour with its readiness meter, desk chips', await js(`var c=${card('shadow')}, r=document.querySelector('[data-ncx-shadow-rules] [data-help]'), q=document.querySelector('[data-ncx-shadow-strat="quality"] summary'); return !!r && /no orders/i.test(r.dataset.help) && !/no orders/i.test(c.innerText) && getComputedStyle(q.parentNode).getPropertyValue('--dk').trim() === '#8fa6d8' && !/playground/i.test(c.innerText) && !!q.querySelector('.nc-fold-prog[aria-valuenow="15"]') && /1d/.test(q.innerText) && /Swing/.test(q.innerText);`));
    ok('...one table of the open shadow positions: ticker, strategy, in, now, P&L, stop', await js(`var t=document.querySelector('[data-ncx-shadow-allpos]'); return !!t && t.querySelectorAll('tr').length === 3 && /AMD/.test(t.innerText) && /Quality leaders/.test(t.innerText) && /\\$175\\.00/.test(t.innerText);`));
    await js(`document.querySelector('[data-ncx-shadow] [data-ncx-deskpick="day"]').click(); 1`);
    ok('...the Day pill keeps the Day twin only, the totals unchanged; the choice shared with Strategies', await until(`!document.querySelector('[data-ncx-shadow-strat="quality"]') && !!document.querySelector('[data-ncx-shadow-strat="semis-orb"]')`, 3000) && await js(`return /In shadow\\s*1/i.test(${card('shadow')}.innerText) && localStorage.getItem('tradehub_cortex_desk') === 'day';`));
    await js(`document.querySelector('[data-ncx-shadow] [data-ncx-deskpick="all"]').click(); 1`);
    await until(`!!document.querySelector('[data-ncx-shadow-strat="quality"]')`, 3000);
    await js(`var w=document.querySelector('[data-ncx-shadow-strat="semis-orb"]'); w.open=true; w.dispatchEvent(new Event('toggle')); 1`);
    await shot('shadow-1280');
    ok('...the twin opens to its own open position (and stays open across redraws)', await until(`(function(){ var w=document.querySelector('[data-ncx-shadow-strat="semis-orb"]'); return w && w.open && !!w.querySelector('[data-ncx-shadow-pos="SMH"]') && /on paper trial/i.test(w.innerText); })()`, 3000));
    await js(`var q=document.querySelector('[data-ncx-shadow-strat="quality"] details.nc-more'); q.open=true; 1`);
    ok('...By day: one row a day, newest first, the running closed total', await js(`var rows=document.querySelectorAll('[data-ncx-shadow-strat="quality"] [data-ncx-shadow-row]'); return rows.length === 2 && /−\\$5\\.00/.test(rows[0].innerText) && /\\$7\\.50/.test(rows[0].innerText);`), await js(`return [...document.querySelectorAll('[data-ncx-shadow-row]')].map(function(r){return r.innerText;}).join(' | ');`));
    await js(`document.querySelector('[data-ncx-shadow-row="2026-11-27"]').click(); 1`);
    ok('...a day opens its trades (no orders placed)', await until(`(function(){ var d=document.querySelector('[data-ncx-shadow-day="2026-11-27"]'); return d && /AMD/.test(d.innerText) && /NVDA/.test(d.innerText) && /no order was placed/i.test(d.innerText); })()`, 5000), await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? d.innerText : 'none';`));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
    await sub('strategies');
    await js(`var p=document.querySelector('[data-ncx-sub="strategies"]'); p.focus(); p.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true})); 1`);
    ok('...the arrow keys move along the pills', await until(`!!document.querySelector('[data-ncx-subpage="funnel"]') && document.activeElement === document.querySelector('[data-ncx-sub="funnel"]')`, 3000));
    await sub('strategies');
    ok('Inactive (F10): folded under one line until opened', await js(`var f=document.querySelector('[data-ncx-inactive-fold]'); return !!f && !f.open && /Show 1 stopped strategy/.test(f.innerText);`));
    await js(`var f=document.querySelector('[data-ncx-inactive-fold]'); f.open=true; f.dispatchEvent(new Event('toggle')); 1`);
    ok('Inactive: the stopped strategy, why it stopped, its record, Details and Reactivate', await js(`var t=${card('inactive')}.innerText; return /Gap and go/.test(t) && /Stopped: win rate 6\\.7%/.test(t) && /15 trades/.test(t) && /61 trades/.test(t) && !!document.querySelector('[data-ncx-inactive-strat="gap-go"] [data-ncx="reactivate"]');`), await js(`return ${card('inactive')}.innerText;`));
    await js(`document.querySelector('[data-ncx-inactive-strat="gap-go"] [data-ncx="reactivate"]').click(); 1`);
    ok('...Reactivate sends it back as Tony for a fresh trial', await (async () => { for (let i = 0; i < 25 && !(bot.stages || []).length; i++) await sleep(200); return true; })() && (bot.stages || []).some((b) => b.id === 'gap-go' && b.stage === 'reactivate' && b.author === 'tony'), JSON.stringify(bot.stages));
    await shot('strategies-1280');
    await sub('overview'); await until(`!!${card('briefline')}`, 4000);
    await js(`document.querySelector('[data-ncx="read-brief"]').click(); 1`);
    ok('Brief sub-tab (D9): Read the brief opens it, with the brief and the Scorecard', await until(`!!document.querySelector('[data-ncx-subpage="brief"]') && !!${card('brief')} && !!${card('scorecard')} && /written after the close/i.test(${card('brief')}.innerText)`, 4000));
    ok('Scorecard: against the backtest only, no row comparing the Webull journal (Tony 2026-12-05)', await until(`!!document.querySelector('[data-ncx-vs]')`, 8000) && await js(`var t=${card('scorecard')}.innerText; return !/Webull journal/.test(t) && !/and you/i.test(t) && !document.querySelector('.ncx-you');`), await js(`return ${card('scorecard')}.innerText;`));
    ok('NC10: the Scorecard is section cards, each with a heading and its row count (Against the backtest, then By setup, By ticker, By hour of entry)',
      await until(`(function(){ var v=document.querySelector('[data-ncx-vs]'); return !!v && v.classList.contains('nc-scsec') && !!v.querySelector('.nc-scsec-h .nc-col-n') && document.querySelectorAll('.nc-scgrid > .nc-scsec').length === 3; })()`, 8000),
      await js(`var v=document.querySelector('[data-ncx-vs]'); return v ? v.parentNode.innerText.slice(0, 300) : 'none';`));
    // HR6: the Daily outlook, under the brief and the scorecard (Tony 2026-12-17).
    ok('HR6: the Daily outlook says what points where with its source, the releases and the stocks in the news', await until(`(function(){ var o=document.querySelector('[data-ncx-outlook]'); return !!o && o.querySelectorAll('[data-ncx-outlook-input]').length===4 && /1 input points up, 1 down, 1 neither/.test(o.innerText) && /old, not counted/.test(o.innerText) && /ISM Manufacturing/.test(o.innerText) && o.querySelectorAll('[data-ncx-outlook-stock]').length===2; })()`, 8000), await js(`var o=${card('outlook')}; return o ? o.innerText.slice(0, 400) : 'none';`));
    await shot('outlook-1280');
    await js(`document.querySelector('[data-ncx-outlook-pick="2"]').click(); 1`);
    ok('HR6: an earlier one shows what SPY did after it', await until(`/SPY then moved \\+0\\.42%/.test(${card('outlook')}.innerText)`, 3000), await js(`return ${card('outlook')}.innerText.slice(0, 300);`));
    await shot('brief-1280');
    // The tab still loads paper.css itself (its LIVE pill wears it); on Paper the badge is empty (Tony 2026-12-11).
    ok('the tab loads paper.css itself; on Paper no badge shows', await js(`return !!document.getElementById('tbq-paper-css') && !document.querySelector('[data-cortex-tab] .pt-badge');`));
    ok('no Paper | Live switch in the header (Tony 2026-12-10); no PAPER tag beside the title (2026-12-11), Settings beside the title row', await js(`return !document.querySelector('[data-cortex-tab] [data-cortex-mode]') && !/PAPER/.test(document.querySelector('[data-cortex-tab] .tbx-title').textContent) && !!document.querySelector('[data-ncx-settings-btn]');`));

    console.log('\n1b. Desk, Board, Funnel, Brain (D9)');
    const r0 = bot.calls.length;
    const atOnce = await js(`document.querySelector('[data-ncx-sub="desk"]').click(); var l=document.querySelector('[data-ncx-subpage="desk"][data-ncx-loading]'); return !!l && !l.classList.contains('nc-staged') && !!l.querySelector('.tb-loading');`);
    ok('Desk switches at once to a loading card with the ring (Tony: it took a split second), then builds behind it', atOnce);
    await until(`!!document.querySelector('[data-ncx-subpage="desk"]:not([data-ncx-loading]):not(.nc-staged)') && !document.querySelector('[data-ncx-loading]')`, 8000);
    ok('Desk (F9/F10): four desk rows, each its Scout then its Trader with host chips, the numbers; the shared tiles; where it runs (ten processes, the overnight stop check since 2026-12-15) with the PC line', await until(`document.querySelectorAll('[data-ncx-desk-row]').length === 4`, 6000) && await js(`var r=document.querySelector('[data-ncx-desk-row="scalp"]'), t=r.textContent; return /Scalp/.test(t) && !!r.querySelector('[data-ncx-agent="scout-scalp"] [data-ncx-host="pc"]') && !!r.querySelector('[data-ncx-agent="trader-scalp"] [data-ncx-host="live"]') && /Waiting/.test(t) && /SOXX lead/.test(t) && /2 of 3/.test(t) && /\\+\\$18\\.40/.test(t) && /No trades/.test(document.querySelector('[data-ncx-desk-row="invest"]').textContent) && !!document.querySelector('[data-ncx-group="shared"] [data-ncx-agent="critic"]') && document.querySelectorAll('[data-ncx-proc]').length === 10 && !!document.querySelector('[data-ncx-proc="live"] [data-ncx-host="live"]') && /until the Oracle VM takes them over/.test(document.querySelector('[data-ncx-pcline]').textContent);`), await js(`var a=document.querySelector('[data-ncx-desk-row="scalp"]'); return 'deskHTML:' + (a && a.outerHTML.slice(0,900));`));
    await shot('desk-1280');
    ok('...and while the Desk is open the tab\'s own store does not read (only /desk)', bot.calls.slice(r0).every((x) => x.p === '/desk'), JSON.stringify(bot.calls.slice(r0).map((x) => x.p)));
    // CR4: Your Idea is a popup from the Idea button beside Settings, on every sub-tab.
    ok('the Idea button sits beside Settings, outlined, with its word', await js(`var b=document.querySelector('[data-ncx-idea-btn]'), g=document.querySelector('[data-ncx-settings-btn]'); return !!b && !!g && b.parentElement===g.parentElement && b.nextElementSibling===g && /Idea/.test(b.textContent) && getComputedStyle(b).borderTopStyle!=='none';`));
    await js(`document.querySelector('[data-ncx-idea-btn]').click(); 1`);
    ok('...it opens the popup in Settings\' frame: which Scout (5), the box with A1\'s grip, the count, Send off until 8 characters, your recent ideas', await until(`!!document.querySelector('[data-ncx-idea-pop] [data-ncx-idea]')`, 3000) && await js(`var p=document.querySelector('[data-ncx-idea-pop]'); return p.closest('.a1-scrim')!==null && p.querySelectorAll('[data-ncx-idea-desk]').length===5 && !!p.querySelector('.a1-grip-wrap') && /0 \\/ 1,500/.test(p.textContent) && p.querySelector('[data-ncx="idea"]').disabled===true;`)
      && await until(`/Fade the CPI spike in TLT/.test(document.querySelector('[data-ncx-idea-list]').textContent)`, 4000));
    await shot('idea-empty');
    // Batch 16 HR3: each idea shows its whole path; the newest opens by itself.
    ok('...each idea is a card: the newest open with its steps (sent, the last try, the next run), the others closed', await js(`var a=[...document.querySelectorAll('[data-ncx-idea-item]')]; return a.length===3 && a[0].classList.contains('is-open') && /Next/.test(a[0].innerText) && /tests it first in its next run/.test(a[0].innerText) && /the PC slept/.test(a[0].innerText) && a[1].querySelector('.nci-path').hidden && /Passed the Gate: Chip dip/.test(a[1].innerText) && /Cannot be tested/.test(a[2].innerText);`));
    await js(`document.querySelector('[data-ncx-idea-item="13"] .nci-head').click(); 1`);
    ok('...opened, a tested one shows how it was read, the move, the numbers, the named tickers alone, the stage now and the verdict', await js(`var t=document.querySelector('[data-ncx-idea-item="13"] .nci-path').innerText; return /pullback of two ATRs/.test(t) && /From the Day desk to Swing/.test(t) && /212 trades, PF 1\\.42, 56% won/.test(t) && /On AMD, INTC alone: 18 trades/.test(t) && /4 shadow trades, \\+\\$6\\.50/.test(t) && /Profit factor 0\\.91 is under 1\\.15/.test(t) && /mostly in the last two years/.test(t);`));
    await shot('idea-path');
    await js(`document.querySelector('[data-ncx-idea-withdraw="14"]').click(); 1`);
    ok('...Withdraw asks first, in the card', await js(`return !!document.querySelector('[data-ncx-idea-withdraw-yes="14"]');`) && !(bot.ideaSet || []).length);
    await js(`document.querySelector('[data-ncx-idea-withdraw-yes="14"]').click(); 1`);
    ok('...then takes it back, and offers Send again', await until(`!!document.querySelector('[data-ncx-idea-again="14"]') && /Send again/.test(document.querySelector('[data-ncx-idea-again="14"]').textContent)`, 4000) && bot.ideaSet[0].action === 'withdraw');
    // Tony 2026-12-11: Send's label sits centred in the button, and the cursor gives it a real highlight (hoverfx, magi mode).
    await js(`var i=document.querySelector('[data-ncx-idea]'); i.value='Fade the open gap on SMH'; i.dispatchEvent(new Event('input',{bubbles:true})); 1`);
    ok('...Send\'s label is centred in its button (both ways, within 1.5 px)', await js(`var b=document.querySelector('[data-ncx="idea"]'), r=b.getBoundingClientRect(), k=document.createRange(); k.selectNodeContents(b); var t=k.getBoundingClientRect(); return !b.disabled && Math.abs((t.left+t.right)/2-(r.left+r.right)/2)<=1.5 && Math.abs((t.top+t.bottom)/2-(r.top+r.bottom)/2)<=1.5;`));
    const sendAt = await js(`var r=document.querySelector('[data-ncx="idea"]').getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,f:getComputedStyle(document.querySelector('[data-ncx="idea"]')).filter};`);
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sendAt.x, y: sendAt.y }); await sleep(350);
    ok('...hovering Send highlights it', await js(`var b=document.querySelector('[data-ncx="idea"]'), f=b.style.filter||getComputedStyle(b).filter; return !!f && f!=='none' && f!==${JSON.stringify(sendAt.f)};`));
    await shot('idea-hover');
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }); await sleep(200);
    await js(`document.querySelector('[data-ncx="idea"]').click(); 1`);
    ok('...an idea on Auto sends no desk and names the Scout that got it', await until(`/Queued for the Day Scout/.test(document.querySelector('[data-ncx-idea-note]').textContent)`, 4000) && (bot.ideas || []).some((x) => x.text === 'Fade the open gap on SMH' && !x.role));
    await js(`document.querySelector('[data-ncx-idea-desk="invest"]').click(); var i=document.querySelector('[data-ncx-idea]'); i.value='Buy quality on 10% dips'; i.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-ncx="idea"]').click(); 1`);
    ok('...picking a desk sends it to that desk\'s Scout', await until(`/Queued for the Invest Scout/.test(document.querySelector('[data-ncx-idea-note]').textContent)`, 4000) && (bot.ideas || []).some((x) => x.role === 'invest') && await js(`return document.querySelector('[data-ncx-idea-desk="invest"]').getAttribute('aria-checked') === 'true';`));
    await js(`document.querySelector('[data-ncx-idea-pop] [data-stp-close]').click(); 1`);
    ok('...the popup closes, leaving nothing behind', await until(`!document.querySelector('[data-ncx-idea-pop]')`, 2000));
    await sub('board');
    ok('Board: four columns with the tasks in each, your idea marked from you', await until(`document.querySelectorAll('[data-ncx-col]').length === 4 && document.querySelectorAll('[data-ncx-task]').length === 4`, 6000) && await js(`var c=function(id){return document.querySelector('[data-ncx-col="'+id+'"]').innerText;}; return /CPI spike/.test(c('queued')) && /From you/.test(c('queued')) && /SOXX lead v3/.test(c('running')) && /Running/.test(c('running')) && /kept version 2/.test(c('done')) && /SEC answered 429/.test(c('failed'));`));
    await shot('board-1280');
    await js(`document.querySelector('[data-ncx-board-desk="shared"]').click(); 1`);
    ok('...a desk filter (NC4): Shared keeps the tasks of the shared agents; the four columns stay, an empty one says so', await until(`document.querySelectorAll('[data-ncx-col]').length === 4 && document.querySelectorAll('[data-ncx-col="running"] [data-ncx-task], [data-ncx-col="failed"] [data-ncx-task]').length === 2 && !!document.querySelector('[data-ncx-col="queued"] [data-ncx-col-empty="queued"]') && !!document.querySelector('[data-ncx-col="done"] [data-ncx-col-empty="done"]')`, 3000));
    await js(`document.querySelector('[data-ncx-board-desk="scalp"]').click(); 1`);
    ok('...Scalp keeps the tasks of the Scalp Scout', await until(`[...document.querySelectorAll('[data-ncx-task]')].map(function(x){return x.dataset.ncxTask;}).sort().join() === 't1,t3'`, 3000));
    await js(`document.querySelector('[data-ncx-task="t3"]').click(); 1`);
    ok('...a card opens its full text in a drawer', await until(`!!document.querySelector('[data-ncx-taskfull="t3"]') && /kept version 2/i.test(document.querySelector('[data-ncx-taskfull="t3"]').textContent)`, 3000));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    await js(`document.querySelector('[data-ncx-board-desk="tony"]').click(); 1`);
    ok('...the Yours filter keeps only your tasks', await until(`document.querySelectorAll('[data-ncx-task]').length === 1 && !!document.querySelector('[data-ncx-task="t1"]')`, 3000));
    await js(`document.querySelector('[data-ncx-board-desk="all"]').click(); var q=document.querySelector('[data-ncx-board-q]'); q.focus(); q.value='8-K'; q.dispatchEvent(new Event('input',{bubbles:true})); 1`);
    ok('...search narrows the board and keeps the focus in the box', await until(`document.querySelectorAll('[data-ncx-task]').length === 1 && !!document.querySelector('[data-ncx-task="t4"]') && document.activeElement === document.querySelector('[data-ncx-board-q]')`, 3000));
    ok('...NC4: typing never rebuilds the box (the same element, its clear X held still) and the desk pill slides on its own layer', await js(`var q=document.querySelector('[data-ncx-board-q]'); q.__mark=1; q.value='8-K f'; q.dispatchEvent(new Event('input',{bubbles:true})); var same=document.querySelector('[data-ncx-board-q]').__mark === 1; q.value='8-K'; q.dispatchEvent(new Event('input',{bubbles:true})); return same && !!document.querySelector('.nc-bfilt.has-ind > i.nc-ind');`));
    await sub('funnel');
    ok('Funnel: the big number, one labelled bar per stage with today\'s change, Dead in grey', await until(`document.querySelectorAll('[data-ncx-stage]').length === 5`, 6000) && await js(`var t=document.querySelector('[data-ncx-funnel-card]').innerText; return /1,989/.test(t) && /\\+12 today/.test(t) && /Passed the Gate/.test(t) && document.querySelector('[data-ncx-stage="dead"]').classList.contains('is-dead') && /1,862/.test(document.querySelector('[data-ncx-stage="dead"]').innerText);`));
    ok('...the graveyard lists why ideas died', await until(`document.querySelectorAll('[data-ncx-grave] [data-ncx-brain-item]').length === 2`, 5000) && await js(`return /edge gone after costs/.test(document.querySelector('[data-ncx-grave]').innerText) && /×2/.test(document.querySelector('[data-ncx-grave]').innerText);`));
    ok('...F10: each bar split into the four desks, with a legend; a stage without desks stays plain', await js(`var t=document.querySelector('[data-ncx-stage="tested"]'); return t.querySelectorAll('.nc-fseg').length === 4 && !!t.querySelector('.nc-fseg.is-scalp') && document.querySelector('[data-ncx-stage="paper"]').querySelectorAll('.nc-fseg').length === 3 && /Day/.test(document.querySelector('[data-ncx-funnel-legend]').innerText) && /Scalp 300/.test(t.querySelector('[role="img"]').getAttribute('aria-label'));`));
    ok('...where the graveyard ideas died, by who ended them', await js(`var d=document.querySelector('[data-ncx-died]'); return !!d && /Failed the Gate\\s*1,700/.test(d.innerText) && /Lost in shadow\\s*140/.test(d.innerText);`));
    await shot('funnel-1280');
    await js(`var q=document.querySelector('[data-ncx-brain-q="graveyard"]'); q.value='gap'; q.dispatchEvent(new Event('input',{bubbles:true})); 1`);
    ok('...its search asks the brain once, after typing stops', await until(`document.querySelectorAll('[data-ncx-grave] [data-ncx-brain-item]').length === 1`, 4000) && (bot.brainQ || []).filter((x) => x === 'graveyard:gap').length === 1, JSON.stringify(bot.brainQ));
    await sub('brain');
    ok('Brain: counts by kind, the lessons over time line, the lessons list', await until(`!!document.querySelector('[data-ncx-brain-count="lesson"]') && document.querySelectorAll('[data-ncx-brain-list="lesson"] [data-ncx-brain-item]').length === 2 && !!document.querySelector('[data-ncx-growth] svg polyline.line')`, 6000) && await js(`return /12/.test(document.querySelector('[data-ncx-brain-count="lesson"]').innerText) && /40/.test(document.querySelector('[data-ncx-brain-count="graveyard"]').innerText) && /stop too tight/.test(document.querySelector('[data-ncx-brainpage]').innerText);`), await js(`return (document.querySelector('[data-ncx-brainpage]')||{}).innerText;`));
    ok('...F10: the counts ride on the pills; each entry a two-line card', await js(`return !!document.querySelector('[data-ncx-brain-kind="lesson"] [data-ncx-brain-count="lesson"]') && !!document.querySelector('[data-ncx-brain-list="lesson"] .nc-bcard .nc-bcard-t');`));
    await js(`document.querySelector('[data-ncx-brain-list="lesson"] [data-ncx-brain-item]').click(); 1`);
    ok('...a card opens its full text in a drawer', await until(`!!document.querySelector('[data-ncx-drawer][data-ncx-brainfull]')`, 4000), await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? d.innerText : 'none';`));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
    await shot('brain-1280');
    // 2026-12-11 (Tony: the Brain's "Lessons" fill snapped and glitched as it opened): the shared slider, not the CSS
    // anchor pill, sits exactly under the chosen kind, and nothing slides it while the counts arrive.
    ok('...the Brain\'s pill is the shared slider, under Lessons, still once the counts are in', await js(`var bar=document.querySelector('[data-ncx-brainpage] .nc-filters'), ind=bar && bar.querySelector(':scope > .nc-ind'), on=bar && bar.querySelector('.is-on'); if (!ind || !on) return false; var a=ind.getBoundingClientRect(), b=on.getBoundingClientRect(); return bar.classList.contains('has-ind') && getComputedStyle(bar,'::before').display==='none' && Math.abs(a.left-b.left)<1.5 && Math.abs(a.width-b.width)<1.5 && ind.getAnimations().length===0;`));
    await js(`document.querySelector('[data-ncx-brain-kind="graveyard"]').click(); 1`);
    ok('...the Graveyard pill switches the list', await until(`document.querySelectorAll('[data-ncx-brain-list="graveyard"] [data-ncx-brain-item]').length === 2`, 4000));
    // Batch 11 E6: each brain card names its desk; the Content pill lists the lessons from Tony's Content, one read a visit.
    ok('...E6: each graveyard card names its desk', await js(`var c=[...document.querySelectorAll('[data-ncx-brain-list="graveyard"] [data-ncx-brain-desk]')].map(function(x){return x.getAttribute('data-ncx-brain-desk')+':'+x.innerText.trim();}); return c.join(',') === 'day:Day,scalp:Scalp';`), await js(`return [...document.querySelectorAll('[data-ncx-brain-desk]')].map(function(x){return x.outerHTML.slice(0,120);}).join(' | ');`));
    ok('...E6: the Content pill carries its count from one read', await until(`/3/.test((document.querySelector('[data-ncx-brain-kind="content"]')||{}).innerText||'')`, 4000) && bot.knowReads === 1, 'reads ' + bot.knowReads);
    await js(`document.querySelector('[data-ncx-brain-kind="content"]').click(); 1`);
    ok('...E6: Content lists each lesson as its own outlined card, no second read', await until(`document.querySelectorAll('[data-ncx-content-list] [data-ncx-content-item]').length === 3`, 4000) && bot.knowReads === 1
      && await js(`var c=document.querySelector('[data-ncx-content-item="3"]'), cs=getComputedStyle(c); return parseFloat(cs.borderTopWidth) > 0 && /Gap and hold drifts/.test(c.innerText) && /first 15 minutes/.test(c.innerText) && /1 trading/.test(c.innerText) && /example\\.com/.test(c.innerText) && /No strategy|Content/.test(document.querySelector('[data-ncx-content-item="4"]').innerText);`), await js(`var l=document.querySelector('[data-ncx-content-list]'); return l ? l.innerText.slice(0,300) : 'none';`) + ' reads ' + bot.knowReads);
    await js(`document.querySelector('[data-ncx-content-item="5"]').click(); 1`);
    ok('...a principle (2026-12-16) says so on its card, and its popup says how Helios uses it', await until(`(()=>{var d=document.querySelector('[data-ncx-contentfull="5"]'); return !!d && /how helios uses it/i.test(d.innerText) && /Guides the Scouts/i.test(d.innerText) && !/No strategy yet|hypothesis/i.test(d.innerText) && !!document.querySelector('[data-ncx-content-item="5"] [data-ncx-principle]')})()`, 4000));
    await js(`var x=document.querySelector('[data-ncx-drawer] [data-ncx="close"]'); if (x) x.click(); else document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
    await js(`document.querySelector('[data-ncx-content-item="3"]').click(); 1`);
    ok('...E6: a lesson opens with its hypothesis, the strategies it inspired and where it came from', await until(`!!document.querySelector('[data-ncx-drawer]') && /gap-hold v2/.test(document.querySelector('[data-ncx-drawer]').innerText)`, 4000)
      && await js(`var d=document.querySelector('[data-ncx-drawer]'), a=d.querySelector('a[href="https://example.com/post/gap"]'); return /drifts the gap/.test(d.innerText) && !!a && a.target === '_blank' && /noopener/.test(a.rel);`), await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? d.innerText.slice(0,400) : 'none';`));
    await js(`var x=document.querySelector('[data-ncx-drawer] [data-ncx="close"]'); if (x) x.click(); else document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
    // Tony 2026-12-12: a stale lesson is revivable. A fresh one's popup has no Test again; the stale one's sends one POST,
    // says which Scout has it, and its card loses the Stale pill with no second read.
    ok('...a stale lesson shows Stale on its card', await js(`return !!document.querySelector('[data-ncx-content-item="4"] [data-ncx-stale]') && !document.querySelector('[data-ncx-content-item="3"] [data-ncx-stale]');`));
    await js(`document.querySelector('[data-ncx-content-item="4"]').click(); 1`);
    ok('...its popup has an outlined Test again', await until(`!!document.querySelector('[data-ncx-drawer] [data-ncx="lesson-revive"]')`, 4000) && await js(`var b=document.querySelector('[data-ncx="lesson-revive"]'); return parseFloat(getComputedStyle(b).borderTopWidth) > 0 && /Test again/.test(b.innerText);`));
    await js(`document.querySelector('[data-ncx="lesson-revive"]').click(); 1`);
    ok('...Test again sends one revive and says the Day Scout has it', await until(`/Queued for the Day Scout/.test((document.querySelector('[data-ncx-revive-note]')||{}).innerText||'')`, 4000) && JSON.stringify(bot.revived) === '[4]' && await js(`return !document.querySelector('[data-ncx="lesson-revive"]');`), JSON.stringify(bot.revived));
    await js(`var x=document.querySelector('[data-ncx-drawer] [data-ncx="close"]'); if (x) x.click(); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
    ok('...the card loses its Stale pill, with no second read', await js(`return !document.querySelector('[data-ncx-content-item="4"] [data-ncx-stale]');`) && bot.knowReads === 1, 'reads ' + bot.knowReads);
    // Batch 16 HR5: the Forecasts pill: each forecast's test and live record beside the usual direction, and its weight.
    ok('...HR5: the Forecasts pill counts them from one read', await until(`/5/.test((document.querySelector('[data-ncx-brain-kind="forecasts"]')||{}).innerText||'')`, 4000) && bot.forecastReads === 1, 'reads ' + bot.forecastReads);
    await js(`document.querySelector('[data-ncx-brain-kind="forecasts"]').click(); 1`);
    ok('...HR5: each says how often it was right, the usual direction, and that it has no weight', await until(`document.querySelectorAll('[data-ncx-forecast-list] [data-ncx-forecast]').length === 5`, 4000) && bot.forecastReads === 1
      && await js(`var c=document.querySelector('[data-ncx-forecast="days-sp100"]'); return /51%/.test(c.innerText) && /usual 54%/.test(c.innerText) && /1 of 2/.test(c.innerText) && !/No weight|plain average/.test(c.innerText) && /None beat the usual direction over 7 years.*no weight/.test(document.querySelector('[data-ncx-forecast-worth]').innerText) && document.querySelectorAll('[data-ncx-forecast-worth]').length === 1 && c.scrollWidth <= c.clientWidth + 1;`),
      await js(`var c=document.querySelector('[data-ncx-forecast-list]'); return c ? c.innerText.slice(0,500) : 'none';`));
    await shot('brain-forecasts');
    // Tony 2026-12-31: a fact's sources are small links, never raw addresses.
    await js(`document.querySelector('[data-ncx-brain-kind="fact"]').click(); 1`);
    ok('...a fact shows its sources by name, each a link to its article in a new tab, no address printed', await until(`document.querySelectorAll('[data-ncx-brain-item="f1"] [data-ncx-src]').length === 3`, 4000)
      && await js(`var c=document.querySelector('[data-ncx-brain-item="f1"]'), a=[...c.querySelectorAll('a[data-ncx-src]')]; return !/http|news\\.google/.test(c.innerText) && /ABC News/.test(c.innerText) && !/Breaking News/.test(c.innerText) && a.length === 2 && a.every(function(x){ return x.target === '_blank' && /noopener/.test(x.rel) && /^https:/.test(x.href); });`), await js(`var c=document.querySelector('[data-ncx-brain-list="fact"]'); return c ? c.innerText : 'none';`));
    await shot('brain-facts');
    await js(`document.querySelector('[data-ncx-brain-item="f1"] .nc-bcard-open').click(); 1`);
    ok('...its popup lists each headline under its publisher', await until(`document.querySelectorAll('[data-ncx-brainfull] [data-ncx-src]').length === 3`, 4000) && await js(`var t=document.querySelector('[data-ncx-brainfull]').innerText; return /Oil slides after stockpile build/.test(t) && !/https?:/.test(t);`));
    await shot('fact-popup');
    await js(`var x=document.querySelector('[data-ncx-drawer] [data-ncx="close"]'); if (x) x.click(); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
    // Batch 11 E7: the Sources pill, one read a visit; each source its own outlined card with its state.
    ok('...E7: the Sources pill carries its count from one read', await until(`/3/.test((document.querySelector('[data-ncx-brain-kind="sources"]')||{}).innerText||'')`, 4000) && bot.sourceReads === 1, 'reads ' + bot.sourceReads);
    await js(`document.querySelector('[data-ncx-brain-kind="sources"]').click(); 1`);
    ok('...E7: each source is its own outlined card: cadence, state, what waits and what it gave', await until(`document.querySelectorAll('[data-ncx-source-list] [data-ncx-source-item]').length === 3`, 4000) && bot.sourceReads === 1
      && await js(`var q=document.querySelector('[data-ncx-source-item="quantocracy"]'), r=document.querySelector('[data-ncx-source-item="robotwealth"]'), p=document.querySelector('[data-ncx-source-item="pwb"]');
        return parseFloat(getComputedStyle(q).borderTopWidth) > 0 && /Daily/.test(q.innerText) && /To study next/.test(q.innerText) && /4 ideas waiting/.test(q.innerText) && /2 lessons/.test(q.innerText) && /ago|just now/.test(q.innerText)
          && /Failed: timed out/.test(r.innerText) && r.querySelector('[data-ncx-source-state]').classList.contains('is-bad') && /Monthly/.test(p.innerText) && /Not read yet/.test(p.innerText);`),
      await js(`var l=document.querySelector('[data-ncx-source-list]'); return l ? l.innerText.slice(0,400) : 'none';`));
    await js(`document.querySelector('[data-ncx-source-item="quantocracy"]').click(); 1`);
    ok('...E7: a source opens with its terms, the strategies its lessons gave and when it was last read', await until(`!!document.querySelector('[data-ncx-drawer][data-ncx-sourcefull="quantocracy"]')`, 4000)
      && await js(`var d=document.querySelector('[data-ncx-drawer]'), a=d.querySelector('a[href="https://quantocracy.com/"]'); return /earn-season v1/.test(d.innerText) && /own words/.test(d.innerText) && /Last read/.test(d.innerText) && /(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \\d+/.test(d.innerText) && !!a && /noopener/.test(a.rel);`),
      await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? d.innerText.slice(0,400) : 'none';`));
    ok('...2027-01-01: and what became of its latest ideas, a lesson or why not, each linked when it has a page', await js(`var d=document.querySelector('[data-ncx-source-done]'), r=d?[...d.children]:[];
      return r.length===2 && /Lesson/.test(r[0].innerText) && /earnings weeks/.test(r[0].innerText) && !!r[0].querySelector('a[rel~="noopener"]') && /No rule to test/.test(r[1].innerText) && !r[1].querySelector('a');`),
      await js(`var d=document.querySelector('[data-ncx-source-done]'); return d ? d.innerText.slice(0,300) : 'none';`));
    if (process.env.SHOTS_DIR) await c.send('Page.captureScreenshot', { format: 'png' }).then((s) => require('fs').writeFileSync(process.env.SHOTS_DIR + '/source-open.png', Buffer.from((s.result || s).data, 'base64')));
    await js(`var x=document.querySelector('[data-ncx-drawer] [data-ncx="close"]'); if (x) x.click(); 1`);
    await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
    await js(`document.querySelector('[data-ncx-brain-kind="graveyard"]').click(); 1`);
    await until(`document.querySelectorAll('[data-ncx-brain-list="graveyard"] [data-ncx-brain-item]').length === 2`, 4000);
    ok('NC9: the Memory card holds its list in sections (Today, This week, Earlier) that scroll inside the card, and every card\'s text is behind a "?"',
      await js(`var p=document.querySelector('[data-ncx-brainpage]'), l=p.querySelector('.nc-bsecs'), c=p.querySelector('.nc-brain-card');
        return !!l && l.querySelectorAll('.nc-bsec .nc-bsec-h').length >= 1 && getComputedStyle(l).overflowY === 'auto' && c.getBoundingClientRect().height <= Math.max(420, innerHeight - 200)
          && p.querySelectorAll('[data-ncx-brain-about] .tbh-btn, [data-ncx-brain-about] button').length === 3 && !/Each one learned from its own trades/.test(p.innerText);`),
      await js(`var p=document.querySelector('[data-ncx-brainpage]'); return p ? p.innerHTML.slice(0, 300) : 'none';`));
    await sub('strategies');

    console.log('\n2. Drawers');
    const jview = (id) => js(`document.querySelector('[data-ncx-journal] [data-journal-view] [data-seg="${id}"]').click(); 1`);
    const journal = async (kind = 'paper') => {
      await tab('cortex'); await sub('journal');
      await js(`document.querySelector('[data-ncx-jkind="${kind}"]').click(); 1`);
      await until(`document.querySelector('[data-ncx-jkind="${kind}"]').classList.contains('is-on') && !!document.querySelector('[data-ncx-journal] [data-journal-view]')`, 8000);
    };
    await tab('journal');
    ok('Journal (D9 box 7): Live Trades and Paper Trading only, Helios moved to its own tab', await until(`!!document.querySelector('#tbj-tab-paper')`, 6000) && await js(`return !document.querySelector('#tbj-tab-cortex');`));
    await js("window.tbJournalShow('cortex'); 1");
    ok('...an old Journal ▸ Helios link lands on Helios ▸ Journal', await until(`!!document.querySelector('[data-cortex-tab] [data-ncx-subpage="journal"]') && document.querySelector('[data-ncx-sub="journal"]').classList.contains('is-on')`, 8000));
    await journal('paper');
    ok('Helios ▸ Journal ▸ Paper: TradeHub\'s journal table, read only, the AMD trade', await until(`(function(){ var j=document.querySelector('[data-ncx-journal]'); return j && j.querySelectorAll('tbody tr:not(.tbj-day)').length === 1 && /AMD/.test(j.querySelector('tbody').innerText) && !/Manual Trade/.test(j.innerText); })()`, 8000),
      await js(`var j=document.querySelector('[data-ncx-journal]'); return j ? j.innerText.slice(0, 400) : 'none';`));
    ok('NC8: Paper | Shadow is the Journal tab\'s switch, the desk pills beside it on the left (Tony 2026-12-10), both above the title, no "read only" note, the new-look table',
      await js(`var p=document.querySelector('[data-ncx-subpage="journal"]'), s=p.querySelector('.nc-jseg'), d=p.querySelector('.nc-journal-desks'), t=p.querySelector('.tbp-head h2'), v=p.querySelector('[data-journal-view], .tbj-view');
        if(!s||!d||!t||!v) return false; var S=s.getBoundingClientRect(), D=d.getBoundingClientRect(), T=t.getBoundingClientRect(), V=v.getBoundingClientRect(), pill=s.querySelector('.tbv2-seg-pill'), on=s.querySelector('button.is-on');
        return s.classList.contains('tbv2-seg') && S.bottom <= T.top && D.bottom <= T.top && Math.abs(D.top - S.top) < 8 && S.right < D.left && D.left - S.right < 24 && !/Read only/.test(p.innerText)
          && !!p.querySelector('.tbj-cortex.tbv2-j') && pill.offsetWidth === on.offsetWidth && T.top - S.bottom < 32;`),
      await js(`var p=document.querySelector('[data-ncx-subpage="journal"]'); return p ? p.innerText.slice(0, 200) : 'none';`));
    await js(`document.querySelector('[data-ncx-subpage="journal"] [data-ncx-deskpick="scalp"]').click(); 1`);
    ok('Journal (F10): the Scalp pill hides the Day trade (semis-orb is a Day strategy)', await until(`(function(){ var j=document.querySelector('[data-ncx-journal]'); return j && j.querySelectorAll('tbody tr:not(.tbj-day)').length === 0; })()`, 6000));
    await js(`document.querySelector('[data-ncx-subpage="journal"] [data-ncx-deskpick="day"]').click(); 1`);
    ok('...the Day pill shows it again', await until(`(function(){ var j=document.querySelector('[data-ncx-journal]'); return j && j.querySelectorAll('tbody tr:not(.tbj-day)').length === 1; })()`, 6000));
    await js(`document.querySelector('[data-ncx-subpage="journal"] [data-ncx-deskpick="all"]').click(); 1`);
    await until(`(function(){ var j=document.querySelector('[data-ncx-journal]'); return j && j.querySelectorAll('tbody tr:not(.tbj-day)').length === 1; })()`, 6000);
    await js(`document.querySelector('[data-ncx-journal] tbody tr:not(.tbj-day)').click(); 1`);
    ok('...the trade window carries what the bot knew: why in, the target, the stop move, why out, R', await until(`(function(){ var t=[...document.querySelectorAll('textarea')].map(function(x){return x.value;}).join(' ') + ' ' + document.body.innerText; return /Why: Broke the opening range high/.test(t) && /Target 170\\.00/.test(t) && /Stop moved .*Trailed under the 5-minute low/.test(t) && /Exit: Trailing stop hit/.test(t) && /R 2\\.00/.test(t); })()`, 6000));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`); await sleep(300);
    await js(`var b=[...document.querySelectorAll('button')].find(function(x){return x.offsetParent && /^(Close|Cancel)$/.test(x.textContent.trim());}); if(b) b.click(); 1`); await sleep(300);
    ok('Trades | Edge | Activity (Tony 2026-12-14): no activity under the trades any more', await js(`return [...document.querySelectorAll('[data-ncx-journal] [data-seg]')].map(function(b){return b.textContent;}).join() === 'Trades,Edge,Activity' && !document.querySelector('[data-ncx-journal] [data-ncx-event]');`));
    await jview('activity');
    ok('Journal activity (Paper): the bot\'s moves without the shadow, newest first, Sell / Buy', await until(`document.querySelectorAll('[data-ncx-event]').length === 2`, 8000) &&
      await js(`var r=[...document.querySelectorAll('[data-ncx-event]')]; return r.map(function(e){return e.dataset.ncxChip;}).join() === 'Sell,Buy';`),
      await js(`return [...document.querySelectorAll('[data-ncx-event]')].map(function(e){return e.innerText.split('\\n').join(' ');}).join(' | ');`));
    ok('HR8: ...and says the records were checked against Alpaca, read once', await until(`/Checked against Alpaca .*all 12 fills/.test((document.querySelector('[data-ncx-journal] [data-ncx-books="ok"]')||{}).innerText || '')`, 5000) && bot.booksReads === 1, 'reads ' + bot.booksReads);
    await shot('journal-activity-1280');
    await jview('trades');
    await journal('shadow');
    ok('Journal ▸ Shadow: every shadow trade, page after page (two pages read once), the open one too', await until(`(function(){ var j=document.querySelector('[data-ncx-journal]'); return j && j.querySelectorAll('tbody tr:not(.tbj-day)').length === 4 && /WMT/.test(j.innerText) && /MSFT/.test(j.innerText); })()`, 8000) && JSON.stringify(bot.shadowPages) === '["first","2026-11-12"]',
      JSON.stringify(bot.shadowPages) + ' ' + await js(`var j=document.querySelector('[data-ncx-journal]'); return j ? j.innerText.slice(0, 300) : 'none';`));
    await shot('journal-1280');
    await jview('activity');
    ok('...its Activity: each shadow trade that day in and out, the P&L on the exit, no order', await until(`document.querySelectorAll('[data-ncx-journal] [data-ncx-event]').length >= 2`, 6000) && await js(`var r=[...document.querySelectorAll('[data-ncx-journal] [data-ncx-event]')].map(function(e){return e.innerText.split('\\n').join(' ');}).join(' | '); return /Cover TSM/.test(r) && /\\+\\$2\\.40/.test(r) && /no order was placed/.test(document.querySelector('[data-ncx-journal]').innerText);`),
      await js(`return document.querySelector('[data-ncx-journal]').innerText.slice(0, 500);`));
    await shot('journal-shadow-activity-1280');
    await jview('trades');
    await journal('live');
    ok('Journal ▸ Live (Tony 2026-12-14): the same table, its own two trades (one open), its title, read only', await until(`(function(){ var j=document.querySelector('[data-ncx-journal]'); return j && j.querySelectorAll('tbody tr:not(.tbj-day)').length === 2 && /Live trades/.test(j.innerText) && /NVDA/.test(j.innerText) && !/AMD|Manual Trade/.test(j.querySelector('tbody').innerText); })()`, 8000),
      await js(`var j=document.querySelector('[data-ncx-journal]'); return j ? j.innerText.slice(0, 400) : 'none';`));
    await shot('journal-live-1280');
    await jview('activity');
    ok('...its Activity holds only its own moves', await until(`(function(){ var e=document.querySelectorAll('[data-ncx-journal] [data-ncx-event]'); return e.length === 1 && /NVDA/.test(e[0].innerText); })()`, 6000));
    await journal('paper');
    await journal('shadow');
    ok('...coming back within a minute draws at once without reading again', JSON.stringify(bot.shadowPages) === '["first","2026-11-12"]', JSON.stringify(bot.shadowPages));
    await journal('paper');
    ok('...the view stays Activity from one book to the next', await until(`!!document.querySelector('[data-ncx-journal] [data-ncx-event="1"]')`, 6000));
    await js(`document.querySelector('[data-ncx-event="1"]').click(); 1`);
    ok('a move opens its drawer: the reason, the thesis, the strategy', await until(`(function(){ var d=document.querySelector('[data-ncx-drawer]'); return d && /opening range high 162\\.10/i.test(d.innerText) && /Semis lead in risk-on/.test(d.innerText) && /Semis opening-range breakout/.test(d.innerText) && /Active · Day desk/.test(d.innerText) && /Buy AMD/.test(d.querySelector('.ncx-dtitle').textContent); })()`, 5000));
    ok('...with a small chart of the day (entry, stop and target lines)', await until(`!!document.querySelector('[data-ncx-drawer] .ncx-mc .ncx-mc-stop') && !!document.querySelector('[data-ncx-drawer] .ncx-mc .ncx-mc-target')`, 8000), await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? [...d.querySelectorAll('.ncx-mc *')].map(function(e){return e.tagName+'.'+(e.getAttribute('class')||'-');}).slice(0,12).join(' ') : 'none';`));
    ok('...A1\'s dim and blur behind it', await js(`var s=document.querySelector('[data-ncx-scrim]'); var cs=getComputedStyle(s); return /blur/.test(cs.backdropFilter || cs.webkitBackdropFilter || '');`));
    await js(`document.querySelector('[data-ncx-open-strat="semis-orb"]').click(); 1`);
    ok('...its strategy opens from there', await until(`document.querySelectorAll('[data-ncx-drawer]').length === 1 && !!document.querySelector('[data-ncx-strat-pop="semis-orb"]')`, 3000));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    ok('...Escape closes it', await until(`!document.querySelector('[data-ncx-drawer]')`, 3000));
    await tab('portfolio'); await tab('cortex');
    ok('back on the tab, the sub-tab last open comes back (saved per device)', await until(`!!document.querySelector('[data-ncx-subpage="journal"]') && document.querySelector('[data-ncx-sub="journal"]').classList.contains('is-on')`, 6000));
    await sub('strategies');
    ok('Strategies (F10): grouped by desk, each with its slots used', await until(`!!document.querySelector('[data-ncx-strat-desk="day"]') && !!document.querySelector('[data-ncx-strat-desk="scalp"]') && !document.querySelector('[data-ncx-strat-desk="swing"]')`, 6000)
      && await js(`return /1 of 4 slots/.test(document.querySelector('[data-ncx-strat-desk="day"]').innerText) && /1 of 3 slots/.test(document.querySelector('[data-ncx-strat-desk="scalp"]').innerText);`),
      await js(`var b=document.querySelector('[data-ncx-subpage="strategies"]'); return b ? b.innerText.slice(0, 400) : 'none';`));
    ok('...a dense row: name, bars and side chips, trades, win, P&L; no trades said once', await js(`var a=document.querySelector('[data-ncx-strat="semis-orb"]').innerText, z=document.querySelector('[data-ncx-strat="vwap-scalp"]').innerText; return /5m/.test(a) && /Long/.test(a) && /\\+\\$212\\.40/.test(a) && /64%/.test(a) && /No trades yet/.test(z) && !/\\$0\\.00/.test(z) && /2m/.test(z);`));
    ok('...shadow and inactive strategies stay out of the list', await js(`return !document.querySelector('[data-ncx-strats] [data-ncx-strat="quality"]') && !document.querySelector('[data-ncx-strats] [data-ncx-strat="gap-go"]');`));
    await js(`document.querySelector('[data-ncx-deskpick="scalp"]').click(); 1`);
    ok('...the Scalp pill shows only the Scalp desk, saved per device', await until(`!document.querySelector('[data-ncx-strat-desk="day"]') && !!document.querySelector('[data-ncx-strat-desk="scalp"]')`, 3000) && await js(`return localStorage.getItem('tradehub_cortex_desk') === 'scalp';`));
    await shot('strategies-1280');
    await js(`document.querySelector('[data-ncx-deskpick="all"]').click(); 1`);
    await until(`!!document.querySelector('[data-ncx-strat="semis-orb"]')`, 3000);
    await js(`document.querySelector('[data-ncx-strat="semis-orb"]').click(); 1`);
    ok('a strategy opens its drawer: rules in words, paper against backtest, the replay match', await until(`(function(){ var d=document.querySelector('[data-ncx-drawer]'); return d && /orb setup fires/.test((d.querySelector('[data-ncx-rules]')||d).innerText) && !/undefined|NaN/.test(d.innerText) && /87/.test(d.innerText) && /19 of 20 signals/.test(d.innerText); })()`, 6000),
      await js(`var d=document.querySelector('[data-ncx-drawer]'); return d ? d.innerText : 'none';`));
    ok('...Extended hours (D9): the switch is off, saying it trades regular hours only until allowed', await js(`var c=document.querySelector('[data-ncx-sessions="semis-orb"]'); return !!c && !c.checked && /regular hours only/i.test(document.querySelector('[data-ncx-sessions-sec]').innerText) && /overnight/i.test(document.querySelector('[data-ncx-sessions-sec]').innerText);`));
    await js(`document.querySelector('[data-ncx-sessions="semis-orb"]').click(); 1`);
    const dlg = `[...document.querySelectorAll('body *')].find(function(e){ return e.children.length < 3 && e.offsetParent && /^Allow extended hours$/.test(e.textContent.trim()); })`;
    ok('...turning it on asks first, in the page; Allow sends overnight as the approval', await until(`!!(${dlg}) && (${JSON.stringify((bot.sessions || []).length)}) === 0`, 3000) && await (async () => { await js(`var b=[...document.querySelectorAll('button')].find(function(x){ return x.offsetParent && x.textContent.trim() === 'Allow'; }); b.click(); 1`); for (let i = 0; i < 20 && !(bot.sessions || []).length; i++) await sleep(150); return (bot.sessions || []).some((b) => b.id === 'semis-orb' && b.sessions.join() === 'overnight'); })(), JSON.stringify(bot.sessions));
    await js(`document.querySelector('[data-ncx="stage-paused"]').click(); 1`);
    ok('...Pause sends the stage change as Tony and closes', await until(`!document.querySelector('[data-ncx-drawer]')`, 5000) && bot.calls.some((x) => x.p === '/strategies/stage'));

    console.log('\n3. Reads: every 30 s with the ETag while open, none after leaving');
    await journal();
    const t0 = reads('/today');
    await sleep(32000);
    ok('a second read came 30 s later, sending the ETag (answered 304)', reads('/today') > t0 && bot.calls.filter((x) => x.p === '/today').slice(-1)[0].inm === bot.calls.filter((x) => x.p === '/today')[0].inm || bot.calls.filter((x) => x.p === '/today').some((x) => x.inm), JSON.stringify(bot.calls.filter((x) => x.p === '/today')));
    ok('...and the moves stayed', await js(`return document.querySelectorAll('[data-ncx-event]').length === 2;`));
    await tab('portfolio');
    const t1 = bot.calls.length;
    await sleep(33000);
    ok('after leaving the tab nothing more is read', bot.calls.length === t1, JSON.stringify(bot.calls.slice(t1)));

    console.log('\n4. Lab and Scorecard (on the page), Display Mode');
    const cat = await js(`var C=await import('/A1/TradeHub/ui/card-catalog.js'); return !C.TABS.some(function(t){return t.tab==='cortex'||t.tab==='neo';});`);
    ok('Add card offers no Helios or Iris card (2026-12-04)', cat === true);
    const labHtml = await js(`var L=await import('/A1/TradeHub/ui/cortex-lab.js'); var el=document.createElement('div'); L.labCard(el, { runs: ${JSON.stringify((await (async () => [])()) || [])}.concat([{ id: 'r', session: 'premarket', model: 'm', started: Date.now(), outcome: 'ok', results: [{ id: 'x', name: 'Gap fade', pass: false, reasons: ['under the 30 trades'] }] }]) }); return el.innerText;`);
    ok('...Lab lists a run, the refused folded into one line, their reasons a click away', /Before the open/.test(labHtml) && /1 refused/.test(labHtml), labHtml);
    // Tony 2026-12-07: a failed try made up by a later run of the same session that day is folded into it, said plainly.
    const tries = JSON.parse(await js(`var L=await import('/A1/TradeHub/ui/cortex-lab.js'); var el=document.createElement('div'); var t=Date.now();
      L.labCard(el, { runs: [{ id: 'run-2026-12-07-postclose-b', session: 'postclose', model: 'claude_code/opus', started: t - 1500000, outcome: 'no-edge', results: [] },
        { id: 'run-2026-12-07-postclose-a', session: 'postclose', model: 'claude_code/opus', started: t - 3000000, outcome: 'failed', summary: 'Strategist did not run: the strategist did not answer with the JSON proposal It tries again within 5 minutes (try 1 of 3).', results: [] },
        { id: 'run-2026-12-07-premarket-a', session: 'premarket', model: 'claude_code/opus', started: t - 9000000, outcome: 'failed', summary: 'Strategist did not run: ORCA is not answering', results: [] }] });
      return JSON.stringify({ runs: el.querySelectorAll('[data-ncx-run]').length, failedPills: [...el.querySelectorAll('.nc-pill.is-bad')].length, tries: (el.querySelector('[data-ncx-tries]')||{}).innerText || '' });`));
    ok('...a failed try followed by one that worked: one card, "Worked on try 2", why try 1 failed; an unretried failure stays red', tries.runs === 2 && tries.failedPills === 1 && /Worked on try 2/.test(tries.tries) && /Try 1 failed at .+\(the strategist did not answer with the JSON proposal\); this run worked/.test(tries.tries), JSON.stringify(tries));
    await tab('cortex');
    ok('a deep link names a sub-tab (cortex:shadow) and opens it', await js(`var m=await import('/A1/TradeHub/ui/cortex.js'); return await m.openRoute('shadow');`) === true && await js(`return !!document.querySelector('[data-ncx-subpage="shadow"]');`));
    ok('...and a card link (cortex:status) opens the sub-tab that holds it', await js(`var m=await import('/A1/TradeHub/ui/cortex.js'); return await m.openRoute('status');`) === true && await js(`return !!document.querySelector('[data-ncx-subpage="overview"]');`));
    await until(`!!${card('status')}`, 6000);
    await js(`[...document.querySelectorAll('[aria-label="Display mode"]')].find(function(x){return x.offsetParent;}).click(); 1`);
    ok('P2-21: in Display Mode the tab leaves the sidebar and the page goes to Portfolio', await until(`!document.querySelector('[data-cortex-tab]')`, 5000) && !(await navHas()));
    await js(`[...document.querySelectorAll('[aria-label="Display mode"]')].find(function(x){return x.offsetParent;}).click(); 1`);
    ok('...and comes back when Display Mode is off', await until(`!![...document.querySelectorAll('.tb-navtab[data-navid="cortex"]')].find(function(b){return b.offsetParent;})`, 5000));

    console.log('\n5. Tablet and phone');
    await tab('cortex');
    // D9 / A22: every sub-tab on a tablet and a phone: nothing past the screen's edge (the pill bar and a wide table
    // scroll sideways inside their own box, by design; NC4: so do the Board's filters and, on a phone, its columns; NC9: the Brain's kind pills on a phone; ND: the office clips its own hovering cards), the pill bar itself inside the screen.
    const SUBS_ALL = ['overview', 'desk', 'board', 'funnel', 'shadow', 'strategies', 'brain', 'brief'];
    for (const [w, label] of [[820, 'tablet'], [390, 'phone']]) {
      await size(w, 900); await sleep(700);
      const bad = [];
      for (const id of SUBS_ALL) {
        await sub(id); await sleep(500);
        const wide = await js(`var bar=document.querySelector('[data-ncx-subs]').getBoundingClientRect(); var w=[...document.querySelectorAll('[data-cortex-tab] *')].filter(function(e){ var r=e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('[data-ncx-subs], .nc-tscroll, .nc-bfilt, .nc-boardpage .nc-board, .nc-brain-card > .nc-filters, .nco-labels'); }); return (bar.right > innerWidth + 1 ? ['pill bar'] : []).concat(w.slice(0,3).map(function(e){return e.className+':'+Math.round(e.getBoundingClientRect().right);})).join(' ');`);
        if (wide) bad.push(id + ': ' + wide);
        if (!(await js(`var p=document.querySelector('[data-ncx-subs]').getBoundingClientRect(), r=document.querySelector('[data-ncx-sub].is-on').getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1;`))) bad.push(id + ': its pill is scrolled out of view');
        await shot(id + '-' + label);
      }
      ok(`${label}: every sub-tab fits the screen (${SUBS_ALL.length} checked)`, bad.length === 0, bad.join(' | '));
      await js(`document.querySelector('[data-ncx-idea-btn]').click(); 1`);
      await until(`!!document.querySelector('[data-ncx-idea-item="13"]')`, 5000);
      await js(`document.querySelector('[data-ncx-idea-item="13"] .nci-head').click(); document.querySelector('[data-ncx-idea-item="13"]').scrollIntoView(); 1`); await sleep(300);
      ok(`${label}: Your idea fits too, with an idea opened, and its buttons are tall enough to tap`, await js(`var p=document.querySelector('[data-ncx-idea-pop]'), w=[...p.querySelectorAll('*')].filter(function(e){var r=e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1);}); return w.length===0 && document.querySelector('[data-ncx-idea-again="13"]').getBoundingClientRect().height>=40;`));
      await shot('idea-' + label);
      await js(`document.querySelector('[data-ncx-idea-pop] [data-stp-close]').click(); 1`); await sleep(200);
    }

    console.log('\n6. Stillness, no shift, switch timing (desktop, tablet, phone)');
    // A sub-tab appears at once, the header and the pill bar do not move by a pixel, and the pill already open does
    // nothing. Since 2026-12-10 the content animates in (Tony removed Helios's old "no motion" rule); the header and the
    // bar themselves never animate (the pill's own slide, .nc-ind since NC1, is the bar's).
    const ORDER = ['desk', 'board', 'funnel', 'strategies', 'journal', 'brain', 'brief', 'overview'];
    const fixed = `JSON.stringify(['[data-ncx-subs]', '[data-cortex-tab] > .tbx-head'].map(function(q){ var r=document.querySelector(q).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }))`;
    const running = `document.getAnimations().filter(function(x){ var t=x.effect && x.effect.target; return x.playState === 'running' && !x.effect.pseudoElement && t && t.matches && !t.matches('.nc-ind') && t.matches && t.matches('[data-ncx-subs], [data-ncx-subs] *, [data-cortex-tab] > .tbx-head, [data-cortex-tab] > .tbx-head *'); }).map(function(x){ var t=x.effect.target; return (x.animationName || x.transitionProperty || 'anim') + '@' + t.tagName.toLowerCase() + '.' + String(t.className).split(' ')[0]; })`;
    for (const [w, label] of [[1280 + 224, 'desktop'], [820, 'tablet'], [390, 'phone']]) {
      await size(w, 900); await sleep(700);
      await sub('overview'); await js(`var s=document.querySelector('[data-cortex-tab]').closest('.tb-scroll-visible') || document.scrollingElement; s.scrollTop = 0; 1`); await sleep(600);
      const at0 = await js(`return ${fixed};`);
      const moved = [], anim = [], slow = [], still = [], blank = [];
      // CR7: every sub-tab's content waves in (each Element.animate call inside the new page is logged, capped at 400).
      await js(`if (!window.__ncxAnims) { window.__ncxAnims = []; var A = Element.prototype.animate; Element.prototype.animate = function () { var l = window.__ncxAnims; l.push(this); if (l.length > 400) l.shift(); return A.apply(this, arguments); }; } 1`);
      for (const id of ORDER) {
        // 2026-12-11 (Tony: Board "glitches and flashes"): every frame of the switch shows a view, never a blank one or
        // a skeleton; the next view builds hidden (.nc-staged) and swaps in when it is filled.
        await js(`window.__ncxBad = []; var g = document.querySelector('[data-cortex-tab] > .nc-view'), t0 = performance.now(); (function f(){ var shown = [].filter.call(g.children, function(n){ return !n.classList.contains('nc-staged') && n.offsetHeight > 0; }); var sk = [].some.call(g.querySelectorAll('.nc-skel'), function(n){ return !n.closest('.nc-staged') && n.offsetHeight; }); if (!shown.length) window.__ncxBad.push(Math.round(performance.now()-t0) + 'ms blank'); else if (sk) window.__ncxBad.push(Math.round(performance.now()-t0) + 'ms skeleton'); if (performance.now() - t0 < 600) requestAnimationFrame(f); })(); 1`);
        const r = JSON.parse(await js(`window.__ncxAnims.length = 0; var t0=performance.now(); document.querySelector('[data-ncx-sub="${id}"]').click(); var ms=performance.now()-t0; return JSON.stringify({ ms: Math.round(ms), now: !!document.querySelector('[data-ncx-subpage="${id}"]:not([data-ncx-loading])'), loading: !!document.querySelector('[data-ncx-subpage="${id}"][data-ncx-loading]'), anim: ${running} });`));
        const t1 = Date.now();
        const shown = r.now || await until(`!!document.querySelector('[data-ncx-subpage="${id}"]:not([data-ncx-loading])')`, 3000);
        const wait = r.now ? 0 : Date.now() - t1;
        if (!shown || r.ms > 120 || wait > 1200) slow.push(id + ' ' + r.ms + ' ms' + (r.now ? '' : ' + ' + wait + ' ms to draw'));
        if (!r.loading && !r.now) slow.push(id + ': no loading screen in the click\'s frame');   // Tony 2026-12-11: every switch is instant, to the loading screen
        if (shown && !(await until(`window.__ncxAnims.some(function(n){ return n.isConnected && !!n.closest('[data-ncx-subpage="${id}"]'); })`, 2500))) still.push(id);
        await sleep(80);
        await until(`!document.querySelector('[data-cortex-tab] .nc-staged')`, 1500); await sleep(450);
        const bad = JSON.parse(await js(`return JSON.stringify(window.__ncxBad);`)); if (bad.length) blank.push(id + ': ' + bad.slice(0, 3).join(','));
        const later = await js(`return JSON.stringify(${running});`);
        if (r.anim.length || JSON.parse(later).length) anim.push(id + ': ' + r.anim.concat(JSON.parse(later)).join(','));
        const at = await js(`return ${fixed};`);
        if (at !== at0) moved.push(id + ' ' + at);
      }
      ok(`${label}: each sub-tab is on screen at once (the click under 120 ms; a view that reads its module within 1.2 s)`, !slow.length, slow.join(' | '));
      ok(`${label}: CR7, every sub-tab's content animates in`, !still.length, 'no entrance: ' + still.join(', '));
      ok(`${label}: the clean swap, no frame is blank or shows a skeleton while a sub-tab opens`, !blank.length, blank.join(' | '));
      ok(`${label}: the header and the sub-tab bar never animate when a sub-tab appears`, !anim.length, anim.join(' | '));
      ok(`${label}: the header and the pill bar never move (${at0})`, !moved.length, moved.join(' | '));
      await js(`document.querySelector('[data-ncx-subpage="overview"]').__mark = 1; document.querySelector('[data-ncx-sub="overview"]').click(); 1`); await sleep(150);
      ok(`${label}: the pill already open does nothing (the same page, not drawn again)`, await js(`return document.querySelector('[data-ncx-subpage="overview"]').__mark === 1;`));
    }
    await tab('portfolio');
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e) + '\n  page errors: ' + errs.slice(0, 5).join(' | ')); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(fail ? 1 : 0);
})();
