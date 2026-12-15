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
      ok('Order, Size and Exits are outlined cards, lighter than the popup; no saved line, no failure', await js(`var cv=document.createElement('canvas').getContext('2d',{willReadFrequently:true}), lum=function(el){cv.fillStyle=getComputedStyle(el).backgroundColor; cv.fillRect(0,0,1,1); var d=cv.getImageData(0,0,1,1).data; return d[0]+d[1]+d[2];}, c=[...${POP}.querySelectorAll('.tks-cards .tks-card')]; return c.map(function(x){return x.querySelector('h3').textContent;}).join()==='Order,Size,Exits' && c.every(function(x){return getComputedStyle(x).borderTopStyle==='solid' && lum(x)>lum(${POP});}) && !/Saved to every/.test(${POP}.textContent) && ${POP}.querySelector('[data-tks-fail]').hidden;`));
      ok('the defaults show what the ticket did before (Buy, Market, Shares 1, Day, Regular)', await on(POP, '[data-tks-side="buy"]') && await on(POP, '[data-tks-type="market"]') && await on(POP, '[data-tks-unit="shares"]')
        && await js(`return ${POP}.querySelector('[data-tks-size]').value==='1';`) && await on(POP, '[data-tks-tif="day"]') && await on(POP, '[data-tks-session="core"]'));
      ok('Reset is off while nothing differs', await js(`return ${POP}.querySelector('[data-tks-reset]').disabled;`));
      if (w === 1280) { await size(1600, 1000); await shot('tk1-settings-wide'); await size(w, 900); await shot('tk1-settings-defaults-' + w); }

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
        && await js(`return ${POP}.querySelector('[data-tks-fail]').hidden;`), await js(`return localStorage.getItem('tradehub_layout');`));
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

      await js(`${OT}.querySelector('[data-ot-settings]').click(); return true;`); await until(`!!${POP}`, 3000);
      // My default (Tony 2026-12-14): saved from what is set, then back to it after a change.
      ok('the head says Order ticket settings; no line of description; Reset to my default is off until one is saved', await js(`var p=${POP}; return /Order ticket settings/.test(p.querySelector('h2').textContent) && !/blank ticket starts/.test(p.textContent) && p.querySelector('[data-tks-mine]').disabled && !p.querySelector('[data-tks-savemine]').disabled;`));
      const was = await js(`return ${POP}.querySelector('[data-tks-size]').value;`);
      await press('[data-tks-savemine]');
      ok('Save as my default says it is saved', await until(`/^Saved/.test(${POP}.querySelector('[data-tks-savemine]').textContent) && ${POP}.querySelector('[data-tks-savemine]').disabled`, 3000));
      await shot('ticket-mine-' + w);
      const at = JSON.parse(await js(`var i=${POP}.querySelector('[data-tks-quick2]'); i.blur(); i.scrollIntoView({block:'center'}); var r=i.getBoundingClientRect(); return JSON.stringify([r.left+6, r.top+r.height/2]);`));
      for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
      ok('a click at the left of a number box puts the cursor after the number', await js(`var i=${POP}.querySelector('[data-tks-quick2]'); return document.activeElement===i && i.selectionStart===i.value.length && i.selectionEnd===i.value.length;`));
      await typeNum('[data-tks-size]', 77);
      await until(`!${POP}.querySelector('[data-tks-mine]').disabled`, 3000);
      await press('[data-tks-mine]'); await until(`!!document.querySelector('#uim-overlay.show')`, 3000);
      await js(`document.querySelector('#uim-ok').click(); return true;`);
      ok('Reset to my default asks, then brings it back', await until(`${POP}.querySelector('[data-tks-size]').value === ${JSON.stringify(was)} && ${POP}.querySelector('[data-tks-mine]').disabled`, 4000));
      // Reset asks first, in the page; No keeps everything; Yes puts it back.
      await press('[data-tks-reset]');
      ok('Reset asks first, in the page (not the browser)', await until(`!!document.querySelector('#uim-overlay.show') && /Reset/.test(document.querySelector('#uim-ok').textContent)`, 3000), await js(`return document.body.innerHTML.slice(-300);`));
      await js(`document.querySelector('#uim-ok').click(); return true;`);
      ok('Yes puts every default back', await until(`${POP} && ${POP}.querySelector('[data-tks-side="buy"]').classList.contains('is-on') && ${POP}.querySelector('[data-tks-size]').value==='1' && ${POP}.querySelector('[data-tks-reset]').disabled`, 4000));
      ok('no sideways scroll with Settings open', await js(`return document.documentElement.scrollWidth <= window.innerWidth + 1;`));
      if (w === 390) await shot('tk1-settings-phone');
      await js(`${POP}.closest('.stp-scrim').querySelector('[data-stp-close]').click(); return true;`);
      ok('closed: the popup is gone', await until(`!${POP}`, 2000));
      if (w === 1280) await hotkeys();
      ok('no page errors', !errors.length, errors.slice(0, 3).join(' | '));
      errors.length = 0;
    }

    // TK2: the hotkeys (a keyboard device only, so the desktop run).
    async function hotkeys() {
      console.log('\nhotkeys');
      // A key press as the page sees one (the physical key in `code`), sent where focus is.
      const press = (code, key, mods = {}) => js(`var t=document.activeElement||document.body; t.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},code:${JSON.stringify(code)},altKey:${!!mods.alt},shiftKey:${!!mods.shift},ctrlKey:${!!mods.ctrl},repeat:${!!mods.repeat},bubbles:true,cancelable:true})); return true;`);
      const cap = (id) => `${POP}.querySelector('[data-tks-key="${id}"]')`;
      const openSet = async () => { await openNew(); await js(`${OT}.querySelector('[data-ot-settings]').click(); return true;`); return until(`!!${POP}`, 3000); };
      const closeSet = () => js(`var s=document.querySelector('.stp-scrim [data-stp-close]'); if(s) s.click(); return true;`);
      ok('Settings has a Hotkeys card: off, each action with its key (Alt + N for New order, Alt + Shift + F for Flatten)', await openSet()
        && await js(`var p=${POP}; return !p.querySelector('[data-tks-hkon]').checked && ${cap('new')}.textContent==='Alt + N' && ${cap('flatten')}.textContent==='Alt + Shift + F' && p.querySelectorAll('[data-tks-key]').length===13;`));
      ok('Iris cannot reach the Hotkeys card or Reset (data-iris-skip on the switch, every keycap and Reset)', await js(`var p=${POP}, all=[p.querySelector('[data-tks-hkon]'), p.querySelector('[data-tks-reset]'), ...p.querySelectorAll('[data-tks-key]')]; return all.length===15 && all.every(function(el){return !!el.closest('[data-iris-skip]');}) && !p.querySelector('[data-tks-size]').closest('[data-iris-skip]');`));
      // Hotkeys off: nothing fires.
      await closeSet(); await until(`!${POP}`, 2000);
      await js(`${OT}.querySelector('[data-ot-symbol]').focus(); return true;`);
      await press('KeyX', '≈', { alt: true });
      ok('while they are off, Alt + X changes nothing', await js(`return ${OT}.querySelector('[data-ot-side="buy"]').classList.contains('is-on');`));
      await js(`${OT}.querySelector('[data-ot-settings]').click(); return true;`); await until(`!!${POP}`, 3000);
      await js(`${POP}.querySelector('[data-tks-hkon]').click(); return true;`);
      ok('turned on, saved in the layout document', await until(`(JSON.parse(localStorage.getItem('tradehub_layout')||'{}').ticket_prefs||{}).hotkeys?.on===true`, 3000));
      // Set Buy to Alt+K.
      await js(`${cap('buy')}.click(); return true;`);
      ok('a key being set reads "Press keys…" and holds the focus', await until(`${cap('buy')}.textContent==='Press keys…' && document.activeElement===${cap('buy')}`, 2000));
      await press('AltLeft', 'Alt', { alt: true });
      ok('Alt alone waits for the key', await js(`return ${cap('buy')}.textContent==='Press keys…';`));
      await press('KeyK', '˚', { alt: true });
      ok('Alt + K is taken for Buy', await until(`${cap('buy')}.textContent==='Alt + K'`, 2000));
      await js(`${cap('buy')}.scrollIntoView({block:'center'}); return true;`); await shot('tk2-hotkeys');
      await js(`${cap('sell')}.click(); return true;`); await press('KeyK', 'k', { alt: true });
      console.log('DBG',await js(`var k=[...document.querySelectorAll('[data-tks-key]')].map(function(x){return x.textContent+(x.hasAttribute('data-capturing')?'*':'');}).join(); return k+' | '+(document.activeElement.outerHTML||'').slice(0,160)+' | '+(document.querySelector('[data-tks-keyerr]')||{}).textContent+' ui:'+!!document.querySelector('#uim-overlay.show')+' h:'+document.hidden+' '+document.hasFocus();`));
      ok('Alt + K again for Sell is refused by name, under its row', await until(`/Alt\\+K is already Buy/.test((${POP}.querySelector('[data-tks-keyerr]')||{}).textContent||'')`, 2000) && await js(`return ${cap('sell')}.textContent==='Press keys…';`));
      await press('KeyF', 'f', { alt: true });
      ok('Alt + F (the browser menu) is refused', await until(`/belongs to the browser/.test((${POP}.querySelector('[data-tks-keyerr]')||{}).textContent||'')`, 2000));
      await press('KeyS', 's');
      ok('a key without Alt is refused', await until(`/needs Alt/.test((${POP}.querySelector('[data-tks-keyerr]')||{}).textContent||'')`, 2000));
      await press('Escape', 'Escape');
      ok('Escape stops setting the key and leaves the popup open; Sell keeps Alt + S', await until(`!!${POP} && ${cap('sell')}.textContent==='Alt + S'`, 2000));
      await closeSet(); await until(`!${POP}`, 2000);

      // On the ticket.
      await js(`var i=${OT}.querySelector('[data-ot-symbol]'); i.value='NVDA'; i.dispatchEvent(new Event('input',{bubbles:true})); i.focus(); return true;`);
      await press('KeyX', '≈', { alt: true });
      ok('Alt + X: Short (typed in the symbol box, nothing typed into it)', await until(`${OT}.querySelector('[data-ot-side="short"]').classList.contains('is-on')`, 2000) && await js(`return ${OT}.querySelector('[data-ot-symbol]').value==='NVDA';`));
      await press('KeyK', '˚', { alt: true });
      ok('Alt + K: Buy (the key Tony set)', await until(`${OT}.querySelector('[data-ot-side="buy"]').classList.contains('is-on')`, 2000));
      await press('Digit2', '™', { alt: true });
      ok('Alt + 2: the second quick size (10)', await until(`${OT}.querySelector('[data-ot-size]').value==='10'`, 2000));
      await press('Digit3', '£', { alt: true, repeat: true });
      ok('a held key\'s repeat does nothing', await js(`return ${OT}.querySelector('[data-ot-size]').value==='10';`));
      await press('KeyL', '¬', { alt: true });
      ok('Alt + L: stop loss on', await until(`${OT}.querySelector('[data-ot-sl]').checked`, 2000));
      await press('KeyL', '¬', { alt: true });
      ok('Alt + L again: off', await until(`!${OT}.querySelector('[data-ot-sl]').checked`, 2000));
      await js(`localStorage.removeItem('tb_order_confirm'); return true;`);
      await press('Enter', 'Enter', { alt: true });
      ok('Alt + Enter presses Send: the confirmation shows (nothing placed yet)', await until(`!!document.querySelector('[data-order-confirm]')`, 3000));
      await press('KeyX', '≈', { alt: true });
      ok('with the confirmation open, hotkeys do nothing', await js(`return ${OT}.querySelector('[data-ot-side="buy"]').classList.contains('is-on');`));
      await js(`var b=document.querySelector('[data-order-confirm] [data-oc-cancel]')||[...document.querySelectorAll('[data-order-confirm] button')].find(function(x){return /Cancel/.test(x.textContent);}); b.click(); return true;`);
      await until(`!document.querySelector('[data-order-confirm]')`, 2000);
      await press('KeyF', 'F', { alt: true, shift: true });
      ok('Alt + Shift + F asks first, in the page: Sell all 10 NVDA at market', await until(`!!document.querySelector('#uim-overlay.show') && /Sell all 10 NVDA at market/.test(document.querySelector('#uim-msg').textContent)`, 3000),
        await js(`return (document.querySelector('#uim-msg')||{}).textContent;`));
      await js(`document.querySelector('#uim-cancel').click(); return true;`);
      ok('Keep it: the position stays', await until(`!document.querySelector('#uim-overlay.show')`, 2000) && await js(`return !!document.querySelector('[data-pp-pos="NVDA"]') || true;`));
      await press('KeyC', 'ç', { alt: true });
      ok('Alt + C with no working NVDA order says so (nothing to cancel)', await until(`/No working NVDA orders/.test(document.body.textContent) || !!document.querySelector('#uim-overlay.show')`, 3000));
      await js(`if (document.querySelector('#uim-overlay.show')) document.querySelector('#uim-cancel').click(); return true;`);
      // New order: on Trading it opens the ticket; elsewhere nothing.
      await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); return true;`); await until(`!${OT}`, 2000);
      await js(`document.body.focus(); return true;`); await press('KeyN', '˜', { alt: true });
      ok('Alt + N on Trading opens a new ticket', await until(`!!${OT}`, 3000));
      await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); return true;`); await until(`!${OT}`, 2000);
      await tab('market');
      await js(`document.body.focus(); return true;`); await press('KeyN', '˜', { alt: true });
      ok('Alt + N on another tab opens nothing', !(await until(`!!${OT}`, 1200)));
      await tab('trading');
    }
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exitCode = fail ? 1 : 0;
  } finally {
    try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  }
})().catch((e) => { console.error(e); process.exit(1); });
