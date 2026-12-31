// On a phone and a tablet every TradeHub popup fits the screen and scrolls inside itself (A1-Priv TradeHub/ui/popup-fit.css,
// Tony 2026-12-31: "The popup should fit optimally per screen size and be scrollable WITHIN the popup, dont scroll whole
// popup"). Each popup is opened in the real page on an unfolded Fold, a folded one and a phone on its side, given more
// content than fits, and scrolled to both ends: its frame may not move, nothing around it may scroll, and its close button
// stays on screen.
//
// Run: CDP_PORT=93xx [SIZE=750x690] node tests/live/tradehub-popup-fit.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); } };
const mod = (file, call) => `import('/A1/TradeHub/ui/${file}').then(function(m){ ${call} }); return 1;`;
const LONG = "Array.from({length:14},function(_,i){return 'Point '+(i+1)+': a sentence long enough to wrap on a phone.';})";
// [name, tab, open, backdrop, card]
const POPUPS = [
  ['Helios settings', 'cortex', "document.querySelector('[data-ncx-settings-btn]').click(); return 1;", '.stp-scrim', '.stp-box'],
  ['Your idea', 'cortex', "document.querySelector('[data-ncx-idea-btn]').click(); return 1;", '.stp-scrim', '.stp-box'],
  ['A Helios card', 'cortex', mod('cortex-drawer.js', `m.openCard({title:'A card',lead:'A lead line.',sections:[['Why',${LONG}],['Then',${LONG}]]});`), '.ncx-scrim', '.ncx-drawer'],
  ['Order ticket settings', 'trading', mod('ticket-settings.js', 'm.openTicketSettings();'), '.stp-scrim', '.stp-box'],
  ['Add card', 'trading', mod('card-picker.js', "m.openCardPicker({layoutId:'trading'});"), '.cpk-scrim', '.cpk'],
  ['A ticker', 'trading', mod('ticker.js', "m.openTicker('NVDA');"), '.tkp-scrim', '.tkp-box'],
  ['New order', 'trading', "document.querySelector('[data-trade-new]').click(); return 1;", '.ot-scrim', '.ot-scrim>.ot'],
  ['Order confirmation', 'trading', mod('order-confirm.js', "m.openOrderConfirm({broker:'alpaca',order:{symbol:'NVDA',side:'buy',type:'limit',qty:5,limit_price:180,time_in_force:'day'},onPlace:function(){}});"), '.ot-scrim', '.ot-scrim>.ot'],
  ['Alerts', 'trading', mod('alerts.js', 'm.openList();'), '.tal-scrim', '.tal-box'],
  ['New trade', 'journal', 'window._tbOps.journal.manual(); return 1;', '.tb-modal-overlay', '.tbmd'],
  ['Journal backups', 'journal', "document.querySelector('#tradeboard-root button[aria-label=\"Backups\"]').click(); return 1;", '.tb-modal-overlay', '.tb-bk-card'],
  ['Market Summary', 'news', 'window._tbOps.news.summary(); return 1;', '.nhs-overlay', '.nh-sum-card'],
  ['Debrief settings', 'catalysts', "document.querySelector('.cat-dgear').click(); return 1;", '.dbf-overlay', '.dbf-modal'],
  ['A long question', null, `window.uiConfirm(${LONG}.concat(${LONG}).join(' '),{title:'A question'}); return 1;`, '#uim-overlay', '#uim-box'],
];

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  const c = await connect({ mock: { patterns: [...api.mock.patterns, BOT + '/*'], handle: (r) => (r.url.startsWith(BOT) ? bot.handle(r) : base(r)) } });
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const { js, until, boot, tab, shot } = driver(c);
    for (const size of process.env.SIZE ? [process.env.SIZE] : ['750x690', '360x780', '860x380']) {
      const [w, h] = size.split('x').map(Number);
      console.log('\n' + size);
      await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, screenWidth: w, screenHeight: h, deviceScaleFactor: 1, mobile: true });
      await boot({ quant: true });
      let on = null;
      for (const [name, t, open, scrim, card] of POPUPS) {
        if (t && t !== on) { await tab(t); await sleep(t === 'cortex' ? 2200 : 1300); on = t; }
        await js(open);
        if (!(await until(`document.querySelector('${card}') && document.querySelector('${card}').getClientRects().length`, 8000))) { ok(name + ' opens', false); continue; }
        await sleep(1100);
        const r = JSON.parse(await js(`
          var B=[...document.querySelectorAll('${card}')].pop(), seen=function(e){var q=e.getBoundingClientRect();return q.width>0&&q.height>0;};
          var S=[B,...B.querySelectorAll('*')].filter(function(e){return /auto|scroll/.test(getComputedStyle(e).overflowY)&&seen(e)&&e.clientHeight>40&&e.tagName!=='TEXTAREA';}).sort(function(a,b){return b.clientHeight*b.clientWidth-a.clientHeight*a.clientWidth;})[0]||B;
          var f=document.createElement('div'); f.style.cssText='flex:none;height:1600px;grid-column:1/-1'; f.setAttribute('data-fill','');
          if(B.matches('.ot,#uim-box')) B.insertBefore(f,B.lastElementChild); else (B.querySelector('.dbf')||S).append(f);
          var a=B.getBoundingClientRect(), around=[], inside=0;
          for(var e=B.parentElement;e&&e.id!=='tradeboard-root';e=e.parentElement){ var t0=e.scrollTop; e.scrollTop=1e6; if(e.scrollTop>t0+0.5) around.push(e.className+' '+Math.round(e.scrollTop-t0)); }
          [B,...B.querySelectorAll('*')].forEach(function(e){ if(!/auto|scroll/.test(getComputedStyle(e).overflowY)) return; e.scrollTop=1e6; inside=Math.max(inside,e.scrollTop); });
          var b=B.getBoundingClientRect(), x=[...B.querySelectorAll('button')].filter(seen).find(function(k){return /^(close|cancel)/i.test((k.getAttribute('aria-label')||k.textContent).trim());}), q=x&&x.getBoundingClientRect(), at=x&&document.elementFromPoint(q.left+q.width/2,q.top+q.height/2);
          return JSON.stringify({ card:[a.left,a.top,a.right,a.bottom].map(Math.round), still:Math.abs(a.top-b.top)<1&&Math.abs(a.bottom-b.bottom)<1, around:around, inside:Math.round(inside), fits:a.top>=-0.5&&a.left>=-0.5&&a.right<=innerWidth+0.5&&a.bottom<=innerHeight+0.5, close:!!at&&(at===x||x.contains(at)) });`));
        await shot('popup-fit-' + size + '-' + name.replace(/\W+/g, '-').toLowerCase());
        ok(name + ' fits the screen, its frame and close button stay, its content scrolls inside', r.fits && r.still && !r.around.length && r.inside > 200 && r.close, JSON.stringify(r));
        await js("document.querySelectorAll('[data-fill]').forEach(function(e){e.remove();}); return 1;");
        await js(`var B=[...document.querySelectorAll('${card}')].pop(), x=[...B.querySelectorAll('button')].find(function(k){return /^(close|cancel)/i.test((k.getAttribute('aria-label')||k.textContent).trim());}); x&&x.click(); return 1;`);
        ok('...and closes', await until(`!document.querySelector('${card}') || !document.querySelector('${card}').getClientRects().length`, 2500));
      }
    }
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(fail ? 1 : 0);
})();
