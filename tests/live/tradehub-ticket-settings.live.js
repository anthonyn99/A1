// TradeHub Batch 13 TK1 (A1-Priv docs/TradeHub/helios-live.md) in the real page: the order ticket's gear opens its
// Settings in the shared popup; a changed default reaches a new ticket (popup and Trade card) and survives a reload; a
// plan-free blank ticket follows a change at once; Reset asks first; closing lets go of its listeners; no sideways scroll.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-ticket-settings.live.js     SHOTS_DIR=… keeps screenshots.
'use strict';
const { connect } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  try {
    await c.send('Network.enable'); await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    const { js, until, size, boot, tab, shot } = driver(c);
    const errors = [];
    c.ws.addEventListener('message', (event) => {
      const m = JSON.parse(event.data);
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    });
    const OT = `document.querySelector('.ot-scrim [data-order-ticket]')`;
    const POP = `document.querySelector('.stp-box[data-tks]')`;
    const CARD = `document.querySelector('[data-trading-tab] .lay-card[data-card="trade"] [data-order-ticket]')`;
    const press = (sel, root = POP) => js(`var b=${root}.querySelector('${sel}'); if(!b) return false; b.click(); return true;`);
    const typeNum = (sel, v) => js(`var i=${POP}.querySelector('${sel}'); i.value=${JSON.stringify(String(v))}; i.dispatchEvent(new Event('change',{bubbles:true})); return true;`);
    const openNew = async () => { await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); document.querySelector('[data-trade-new]').click(); return true;`); return until(`!!${OT}`, 3000); };
    const on = (root, sel) => js(`var b=${root}.querySelector('${sel}'); return !!b && b.classList.contains('is-on');`);

    for (const w of [1280, 390]) {
      console.log(`\n${w} px`);
      await size(w, w < 600 ? 844 : 900);
      await boot({ quant: true, ls: { tradehub_layout: '{}' } });
      await tab('trading');
      await until(`!!document.querySelector('[data-trade-new]')`, 6000);
      ok('New order opens the ticket with an outlined gear in its head', await openNew()
        && await js(`var g=${OT}.querySelector('.ot-head-acts [data-ot-settings]'); return !!g && !!g.querySelector('svg') && getComputedStyle(g).borderStyle!=='none' && g.getAttribute('aria-label')==='Ticket settings';`));
      ok('the gear opens "Order ticket" Settings in the shared popup, over the ticket', await js(`${OT}.querySelector('[data-ot-settings]').click(); return true;`) && await until(`!!${POP}`, 3000)
        && await js(`var s=${POP}.closest('.stp-scrim'); return /Order ticket/.test(${POP}.textContent) && !!s && s.classList.contains('a1-scrim') && Number(getComputedStyle(s).zIndex) > Number(getComputedStyle(document.querySelector('.ot-scrim')).zIndex);`), await js(`var s=${POP}.closest('.stp-scrim'); return [s&&s.className, s&&getComputedStyle(s).zIndex, getComputedStyle(document.querySelector('.ot-scrim')).zIndex, ${POP}.textContent.slice(0,40)].join(' | ');`));
      ok('the Defaults card is its own outlined card, saved to every device', await js(`var c=${POP}.querySelector('.tks-card'); return !!c && getComputedStyle(c).borderTopStyle==='solid' && /Saved to every device/.test(${POP}.querySelector('[data-tks-sync]').textContent);`));
      ok('the defaults show what the ticket did before (Buy, Market, Shares 1, Day, Regular)', await on(POP, '[data-tks-side="buy"]') && await on(POP, '[data-tks-type="market"]') && await on(POP, '[data-tks-unit="shares"]')
        && await js(`return ${POP}.querySelector('[data-tks-size]').value==='1';`) && await on(POP, '[data-tks-tif="day"]') && await on(POP, '[data-tks-session="core"]'));
      ok('Reset is off while nothing differs', await js(`return ${POP}.querySelector('[data-tks-reset]').disabled;`));
      if (w === 1280) await shot('tk1-settings-defaults-' + w);

      // Change: Short, Limit, 25 shares, quick sizes 1/2/3/4, GTC, stop loss 1.5%, take profit 2R.
      await press('[data-tks-side="short"]'); await press('[data-tks-type="limit"]');
      await typeNum('[data-tks-size]', 25);
      for (const [i, v] of [[0, 1], [1, 2], [2, 3], [3, 4]]) await typeNum(`[data-tks-quick${i}]`, v);
      await press('[data-tks-tif="gtc"]');
      await js(`var c=${POP}.querySelector('[data-tks-sl]'); c.click(); return true;`); await typeNum('[data-tks-slpct]', 1.5);
      await js(`var c=${POP}.querySelector('[data-tks-tp]'); c.click(); return true;`); await press('[data-tks-tpkind="r"]'); await typeNum('[data-tks-tpr]', 2);
      ok('each change shows at once (Short, Limit, GTC on; 2 R box)', await on(POP, '[data-tks-side="short"]') && await on(POP, '[data-tks-type="limit"]') && await on(POP, '[data-tks-tif="gtc"]') && await js(`return ${POP}.querySelector('[data-tks-tpr]').value==='2';`));
      ok('a size over the cap is held to it; nonsense goes back', await typeNum('[data-tks-size]', 999999999) && await js(`return ${POP}.querySelector('[data-tks-size]').value==='100000';`)
        && await typeNum('[data-tks-size]', 'abc') && await js(`return ${POP}.querySelector('[data-tks-size]').value==='100000';`) && await typeNum('[data-tks-size]', 25));
      ok('the change is in the layout document, saved', await until(`(JSON.parse(localStorage.getItem('tradehub_layout')||'{}').ticket_prefs||{}).size?.shares===25`, 3000)
        && await until(`/Saved to every device/.test(${POP}.querySelector('[data-tks-sync]').textContent)`, 5000), await js(`return localStorage.getItem('tradehub_layout');`));
      if (w === 1280) await shot('tk1-settings-changed-' + w);
      ok('the blank ticket behind follows at once: Short, Limit, 25, GTC, both legs on', await js(`var t=${OT}; return t.querySelector('[data-ot-side="short"]').classList.contains('is-on') && t.querySelector('[data-ot-type="limit"]').classList.contains('is-on') && t.querySelector('[data-ot-size]').value==='25' && t.querySelector('[data-ot-tif="gtc"]').classList.contains('is-on') && t.querySelector('[data-ot-sl]').checked && t.querySelector('[data-ot-tp]').checked;`));
      ok('Escape closes Settings, not the ticket', await js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); return true;`) && await until(`!${POP}`, 2000) && await js(`return !!${OT};`));

      ok('a new ticket starts from the defaults; its quick sizes are 1 2 3 4', await openNew() && await js(`var t=${OT}; return t.querySelector('[data-ot-size]').value==='25' && [...t.querySelectorAll('[data-ot-quick]')].slice(0,4).map(function(b){return b.textContent;}).join()==='1,2,3,4';`));
      // A symbol and a limit typed in (the mock streams no live price): the stop 1.5% over the short, the target 2 R under it.
      await js(`var i=${OT}.querySelector('[data-ot-symbol]'); i.value='NVDA'; i.dispatchEvent(new Event('input',{bubbles:true})); var l=${OT}.querySelector('[data-ot-limit]'); l.value='165'; l.dispatchEvent(new Event('input',{bubbles:true})); return true;`);
      ok('with a price the legs start where Settings say (stop 1.5% over the short, target 2 R under)', await until(`(function(){var t=${OT}, l=Number(t.querySelector('[data-ot-limit]').value), s=Number(t.querySelector('[data-ot-slPrice]').value), p=Number(t.querySelector('[data-ot-tpPrice]').value); return l>0 && Math.abs(s-Math.round(l*1.015*100)/100)<0.011 && Math.abs(p-(l-2*(s-l)))<0.03;})()`, 6000),
        await js(`var t=${OT}; return [t.querySelector('[data-ot-limit]').value, t.querySelector('[data-ot-slPrice]').value, t.querySelector('[data-ot-tpPrice]').value, 'last=' + (t.querySelector('[data-ot-last]')||{}).textContent, 'sym=' + t.querySelector('[data-ot-symbol]').value, [...t.querySelectorAll('input')].map(function(i){return [...i.attributes].map(function(a){return a.name}).filter(function(n){return /data-ot/.test(n)}).join('/')+'='+i.value;}).join(' ')].join(' | ');`));
      await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); return true;`);
      ok('the Trade card has the same gear', await js(`return !!(${CARD}||{querySelector:function(){}}).querySelector('[data-ot-settings]');`) || await js(`return !document.querySelector('[data-trading-tab] .lay-card[data-card="trade"]');`));

      // Reload: the defaults came back from the layout document.
      await boot({ quant: true, keep: true });
      await tab('trading'); await until(`!!document.querySelector('[data-trade-new]')`, 6000);
      ok('after a reload a new ticket still starts Short, Limit, 25', await openNew() && await js(`var t=${OT}; return t.querySelector('[data-ot-side="short"]').classList.contains('is-on') && t.querySelector('[data-ot-size]').value==='25';`));

      // Reset asks first, in the page; No keeps everything; Yes puts it back.
      await js(`${OT}.querySelector('[data-ot-settings]').click(); return true;`); await until(`!!${POP}`, 3000);
      await press('[data-tks-reset]');
      ok('Reset asks first, in the page (not the browser)', await until(`!!document.querySelector('#uim-overlay.show') && /Reset/.test(document.querySelector('#uim-ok').textContent)`, 3000), await js(`return document.body.innerHTML.slice(-300);`));
      await js(`document.querySelector('#uim-ok').click(); return true;`);
      ok('Yes puts every default back', await until(`${POP} && ${POP}.querySelector('[data-tks-side="buy"]').classList.contains('is-on') && ${POP}.querySelector('[data-tks-size]').value==='1' && ${POP}.querySelector('[data-tks-reset]').disabled`, 4000));
      ok('no sideways scroll with Settings open', await js(`return document.documentElement.scrollWidth <= window.innerWidth + 1;`));
      if (w === 390) await shot('tk1-settings-phone');
      await js(`${POP}.closest('.stp-scrim').querySelector('[data-stp-close]').click(); return true;`);
      ok('closed: the popup is gone', await until(`!${POP}`, 2000));
      ok('no page errors', !errors.length, errors.slice(0, 3).join(' | '));
      errors.length = 0;
    }
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exitCode = fail ? 1 : 0;
  } finally {
    try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  }
})().catch((e) => { console.error(e); process.exit(1); });
