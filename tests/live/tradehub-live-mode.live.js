// TradeHub Paper | Live (A1-Priv TradeHub/ui/live-mode.js, Tony 2026-12-08): only the pills swap (Tony 2026-12-09: no wave
// at all), nothing moves. Trading in Live sends no order anywhere (the ticket, the position and order buttons, the chart's
// order menu, the store itself), but the ticket is filled in as on Paper. Live's passcode (Tony 2026-12-21): Unlock
// Trading on the ticket asks for Guardian's passcode (any length, any characters) (chosen the first time), once per page start; unlocked, the
// buttons stay greyed (no live account) and their tooltip says why. Helios in Live changes the pill only. Trading keeps
// its mode when left and opened again.
//
// Run: node tests/live/tradehub-live-mode.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps a frame)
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
  // Guardian's lock worker for Live's passcode: no lock until one is set; the right passcode is the one set.
  const LOCKS = 'https://taskhub-reminders.av1.workers.dev/auth/journal/', KEY = 'applock:tony_tradehub_live';
  const lock = { code: null, ver: 0, verifies: 0, sets: 0 }, sent = [];
  const lockReply = (req) => {
    const b = JSON.parse(req.postData || '{}'), path = req.url.slice(LOCKS.length);
    if (path.startsWith('status-many')) { const locks = {}; for (const l of b.locks || []) { const k = l.journal + ':' + l.entryId; locks[k] = k === KEY && lock.code ? { hasLock: true, ver: 'v' + lock.ver } : { hasLock: false, ver: null }; } return { json: { ok: true, locks } }; }
    if (path.startsWith('set-lock') && b.entryId === 'tony_tradehub_live') { lock.sets++; lock.code = b.password; lock.ver++; return { json: { ok: true } }; }
    if (path.startsWith('verify') && b.entryId === 'tony_tradehub_live') { lock.verifies++; return { json: lock.code ? { ok: b.password === lock.code } : { ok: false, noLock: true } }; }
    return { json: { ok: false } };
  };
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*', LOCKS + '*'], handle: (req) => {
    if (req.url.startsWith(LOCKS)) return req.method === 'OPTIONS' ? { status: 204, text: '' } : lockReply(req);
    if (req.method !== 'GET' && req.method !== 'OPTIONS' && /\/(paper|trade)\//.test(req.url) && !/\/book/.test(req.url)) sent.push(req.method + ' ' + req.url);   // an order sent, changed or cancelled
    return req.url.startsWith(BOT) ? bot.handle(req) : base(req);
  } };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const d = driver(c), { until, size, boot, tab, shot } = d;
  // The page's own copy of TradeHub's modules (wherever the page loaded them from), for checks from code.
  const js = (e) => d.js(`var UI=(performance.getEntriesByType('resource').map(function(x){return x.name;}).find(function(n){return n.indexOf('/TradeHub/ui/live-mode.js')>=0;})||'').split('live-mode.js')[0] || new URL('TradeHub/ui/', location.href).href; ` + e);   // the resource list stops at 250 entries on a busy page
  const T = '[data-trading-tab]', N = '[data-cortex-tab]';
  const cardBg = (sel) => js(`var e=document.querySelector('${sel}'); return e ? getComputedStyle(e).backgroundColor : null;`);

  try {
    console.log('\n1. Trading: only the pills swap');
    await size(1440, 900);
    await boot({ quant: true });
    await tab('trading');
    ok('Trading is up with PAPER', await until(`document.querySelector('${T} [data-mode-badge]') && document.querySelector('${T} [data-mode-badge]').textContent === 'PAPER'`, 15000));
    const posV = () => js(`return JSON.stringify([...document.querySelectorAll('${T} .lay-card')].slice(0,4).map(function(e){var r=e.getBoundingClientRect();return [r.left,r.top,r.width,r.height];}));`);
    await sleep(1500);   // the tab's cards finish coming in first
    const pv1 = await posV();
    const bgV = await cardBg(`${T} .lay-card`);
    await js(`document.querySelector('${T} [data-trade-mode="live"]').click(); return 1;`);
    await sleep(60);
    ok('no ring, no wave', await js(`return !document.querySelector('.tbx-ripple');`));
    ok('no ink, no backdrop, no sheets', await js(`return !document.querySelector('.tbx-live-bg:not(.tbv2-bg-host>*),.tbx-live-host,.tbx-sheet');`));
    ok('the pill reads LIVE at once and pops in', await js(`var b=document.querySelector('${T} [data-mode-badge]'); return b.textContent==='LIVE' && [...b.children].some(function(e){return e.getAnimations().length>0;});`));
    ok('Live is pressed', await js(`return document.querySelector('${T}').hasAttribute('data-tb-live') && document.querySelector('${T} [data-trade-mode="live"]').getAttribute('aria-pressed')==='true';`));
    ok('the cards keep their colour', (await cardBg(`${T} .lay-card`)) === bgV, bgV);
    await shot('live-on');
    const pv2 = await posV(); ok('nothing moved by a pixel', pv2 === pv1, pv1 + ' / ' + pv2);
    console.log('\n2. Trading in Live, before the passcode: the ticket fills in, nothing is sent');
    const L = await js(`return import(UI+'live-mode.js').then(function(m){ return JSON.stringify({ locked: m.LOCKED_NOTE, none: m.NO_ACCOUNT_NOTE }); });`).then(JSON.parse);
    const refused = await js(`return JSON.stringify([...document.querySelectorAll('${T} :is([data-pp-close],[data-pp-cancel],[data-pp-reprice],[data-pp-legprice],[data-pp-legx],[data-pp-kill])')].map(function(b){ return [b.classList.contains('tbx-off'), b.getAttribute('aria-disabled'), b.getAttribute('title'), getComputedStyle(b).pointerEvents, getComputedStyle(b).cursor]; }));`).then(JSON.parse);
    ok('every send / change / cancel button: greyed, aria-disabled, the locked reason as its tooltip, still hoverable', refused.length > 0 && refused.every((r) => r[0] && r[1] === 'true' && r[2] === L.locked && r[3] !== 'none' && r[4] === 'not-allowed'), JSON.stringify(refused).slice(0, 300));
    // A real mouse over the kill switch: A1's tooltip (Shared/controls.js) shows the reason.
    const kb = await js(`var r=document.querySelector('${T} [data-pp-kill]').getBoundingClientRect(); return JSON.stringify([r.left+r.width/2, r.top+r.height/2]);`).then(JSON.parse);
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: kb[0], y: kb[1] });
    ok('hovering it shows A1\'s tooltip with the reason', await until(`(function(){ var t=document.querySelector('.a1c-tip.on'); return t && t.textContent===${JSON.stringify(L.locked)}; })()`, 4000));
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await js(`document.querySelectorAll('${T} :is([data-pp-close],[data-pp-cancel],[data-pp-kill])').forEach(function(b){ b.click(); }); return 1;`);
    await sleep(300);
    ok('a click on them opens no dialog and sends nothing', await js(`return !document.querySelector('.tb-confirm,[role="alertdialog"],.ui-confirm');`) && sent.length === 0, sent.join(', '));
    ok('the store refuses Tony\'s order itself, with the locked reason', await js(`return import(UI+'../data/paper.js').then(function(m){ var P=m.createPaper({ gateway: { key: function(){ return Promise.resolve('k'); }, fetch: function(){ throw new Error('reached the network'); } } }); return P.place({ symbol:'AAPL', side:'buy', type:'market', qty:1, time_in_force:'day' }, { price: 100 }).then(function(){ return false; }, function(e){ return e.locked===true && e.message===${JSON.stringify(L.locked)}; }); });`));
    ok('the chart order menu: Unlock Trading first, order rows greyed with the reason, Open ticket and Alert here kept', await js(`return import(UI+'chart-order-menu.js').then(function(m){ var o=m.openOrderMenu({ x:200, y:200, symbol:'AAPL', price:100, last:101, broker:'alpaca', locked:true }); var el=o.el, rows=[...el.querySelectorAll('[data-com]')], off=rows.filter(function(r){return r.getAttribute('aria-disabled')==='true';}); var good = el.querySelector('[data-cho-unlock] svg') && off.length===rows.length-2 && off.every(function(r){ return r.title===${JSON.stringify(L.locked)} && !r.disabled; }) && !el.querySelector('[data-com="alert"]').getAttribute('aria-disabled') && !el.querySelector('[data-com="ticket"]').getAttribute('aria-disabled') && /^LIVE · Alpaca$/.test(el.querySelector('.pt-badge').textContent) && getComputedStyle(el.querySelector('.pt-badge')).color==='rgb(240, 112, 127)'; o.close(); return !!good; });`));
    ok('the chart lines know about the lock (tradeLocked)', await js(`return import(UI+'live-mode.js').then(function(m){ return m.tradeLocked() && !m.liveUnlocked() && m.getMode('trading')==='live' && m.getMode('cortex')==='paper'; });`));

    // The ticket (the New order popup: the Trade card is the same ticket, ui/order-ticket.js).
    const TK = '[data-ot-scrim="ticket"]';
    await js(`document.querySelector('${T} [data-pp-new]').click(); return 1;`);
    ok('New order still opens its ticket in Live', await until(`!!document.querySelector('${TK}')`, 4000));
    ok('the ticket: Unlock Trading in the send button\'s place, a padlock first, LIVE · Alpaca', await until(`(function(){ var c=document.querySelector('${TK}'); return c && c.querySelector('[data-ot-unlock] .tbx-lock-ic svg') && !c.querySelector('[data-ot-go]') && /^LIVE · Alpaca$/.test(c.querySelector('[data-ot-paper]').textContent); })()`, 8000));
    ok('...and it takes input: not inert, a quantity typed in stays', await js(`var c=document.querySelector('${TK}'), i=c.querySelector('[data-ot-size]'); if (c.inert || c.closest('[inert]') || !i) return false; i.focus(); i.value='7'; i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); return c.querySelector('[data-ot-size]').value==='7';`));
    await sleep(700); await shot('live-locked');   // after the ticket's fade-in

    console.log('\n2b. The first time: Unlock Trading sets the passcode (any length, any characters)');
    const G = (e) => js(`var R=document.querySelector('guardian-lock'); R=R&&R.shadowRoot; ` + e);
    await js(`document.querySelector('${TK} [data-ot-unlock]').click(); return 1;`);
    ok('Guardian\'s card: a new passcode in two ordinary text fields, the word is passcode', await until(`(function(){ var R=document.querySelector('guardian-lock'); R=R&&R.shadowRoot; if(!R||!R.querySelector('.card')) return false; var t=R.querySelector('.card').textContent; return R.querySelectorAll('.pw input').length===2 && !R.querySelector('[maxlength],[inputmode="numeric"]') && /passcode/.test(t) && !/password/i.test(t); })()`, 6000),
      await G(`return R ? R.querySelector('.card').textContent.slice(0,300) : 'no card';`));
    await shot('passcode-set');
    await G(`R.querySelectorAll('.pw input')[0].focus(); return 1;`);
    await c.send('Input.insertText', { text: 'Tr4de!' });
    ok('letters, digits and symbols all go in', await G(`return R.querySelectorAll('.pw input')[0].value==='Tr4de!';`));
    await G(`R.querySelectorAll('.pw input')[1].focus(); return 1;`);
    await c.send('Input.insertText', { text: 'Tr4de!' });
    await G(`[...R.querySelectorAll('button.b.pri')].pop().click(); return 1;`);
    ok('set: the card closes, Live is unlocked, the passcode reached the lock worker', await until(`!document.querySelector('guardian-lock') || !document.querySelector('guardian-lock').shadowRoot.querySelector('.card')`, 6000) && lock.code === 'Tr4de!', lock.code + ' / ' + await G(`return R && R.querySelector('.card') ? R.querySelector('.card').textContent.slice(0,300) : 'closed';`));

    console.log('\n2c. Unlocked, with no live account: everything greyed with the other reason');
    ok('the send button is back, greyed and aria-disabled, its tooltip says there is no live account', await until(`(function(){ var g=document.querySelector('${TK} [data-ot-go]'); return g && !document.querySelector('${TK} [data-ot-unlock]') && g.classList.contains('tbx-off') && g.getAttribute('aria-disabled')==='true' && g.title===${JSON.stringify(L.none)} && !g.disabled; })()`, 6000));
    ok('the refused buttons\' tooltips changed to it too', await js(`return [...document.querySelectorAll('${T} [data-pp-kill]')].every(function(b){ return b.title===${JSON.stringify(L.none)}; });`));
    await js(`document.querySelector('${TK} [data-ot-go]').click(); return 1;`);
    await sleep(300);
    ok('pressing send sends nothing and opens no confirmation', sent.length === 0 && await js(`return !document.querySelector('[data-order-confirm],.oc-dlg');`), sent.join(', '));
    ok('the chart menu: no Unlock row now, the no-account reason', await js(`return import(UI+'chart-order-menu.js').then(function(m){ var o=m.openOrderMenu({ x:200, y:200, symbol:'AAPL', price:100, last:101, broker:'alpaca', locked:true }); var el=o.el; var good=!el.querySelector('[data-cho-unlock]') && el.querySelector('[data-cho-locked]').textContent===${JSON.stringify(L.none)}; o.close(); return good; });`));
    ok('Iris reads it: Live, unlocked, no live account', await js(`return import(UI+'../iris/registry.js').then(function(R){ return import(UI+'../iris/reg/trading.js').then(function(){ var r=R.Registry.get ? R.Registry.get('trading') : null; return r ? r.readers.liveMode.read() : null; }); }).then(function(x){ return !!x && x.mode==='live' && x.unlocked===true && x.liveAccount===false; });`));
    await shot('live-unlocked');
    await js(`return import(UI+'order-ticket.js').then(function(m){ m.closeOrderTicket(); return 1; });`);

    console.log('\n2d. A fresh start asks again: a wrong passcode is refused, the right one unlocks');
    await c.send('Page.reload', {});
    await until(`document.querySelector('.tb-navtab')`, 20000); await sleep(800);
    await tab('trading');
    ok('after the reload: Live', await until(`document.querySelector('${T}[data-tb-live]') && document.querySelector('${T} [data-pp-new]')`, 15000));
    await js(`document.querySelector('${T} [data-pp-new]').click(); return 1;`);
    ok('...and the ticket has Unlock Trading again', await until(`!!document.querySelector('${TK} [data-ot-unlock]')`, 6000));
    await js(`document.querySelector('${TK} [data-ot-unlock]').click(); return 1;`);
    ok('Trading verification: one passcode field, focused', await until(`(function(){ var R=document.querySelector('guardian-lock'); R=R&&R.shadowRoot; return R && R.querySelectorAll('.pw input').length===1 && /Trading verification/.test(R.querySelector('.card').textContent) && R.activeElement===R.querySelector('.pw input'); })()`, 6000),
      await G(`return R ? R.querySelector('.card').textContent.slice(0,300) : 'no card';`));
    await shot('passcode-verify');
    const v0 = lock.verifies;
    await c.send('Input.insertText', { text: '42' });
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    ok('Enter sends it; wrong: "Wrong passcode." and the field empties', await until(`(function(){ var R=document.querySelector('guardian-lock').shadowRoot; return /Wrong passcode\\./.test(R.querySelector('.err').textContent) && R.querySelector('.pw input').value===''; })()`, 6000) && lock.verifies === v0 + 1);
    ok('still locked', await js(`return !!document.querySelector('${TK} [data-ot-unlock]');`));
    await sleep(500);
    await c.send('Input.insertText', { text: 'Tr4de!' });
    await G(`[...R.querySelectorAll('button.b.pri')].pop().click(); return 1;`);
    ok('the right passcode unlocks it', await until(`!document.querySelector('${TK} [data-ot-unlock]') && !!document.querySelector('${TK} [data-ot-go].tbx-off')`, 6000));
    await js(`return import(UI+'order-ticket.js').then(function(m){ m.closeOrderTicket(); return 1; });`);
    ok('nothing was ever sent to a broker', sent.length === 0, sent.join(', '));
    // Tony 2026-12-22: Passcode settings has no Remove lock (Live always asks), and its button sits clear of its label.
    await js(`return import(UI+'live-mode.js').then(function(m){ m.managePasscode(); return 1; });`);
    ok('Passcode settings: Change passcode, and no Remove lock', await until(`(function(){ var R=document.querySelector('guardian-lock'); R=R&&R.shadowRoot; if(!R||!R.querySelector('.card .menu')) return false; var t=R.querySelector('.card').textContent; return /Change passcode/i.test(t) && !/Remove lock/i.test(t); })()`, 6000),
      await G(`return R && R.querySelector('.card') ? R.querySelector('.card').textContent.slice(0,300) : 'closed';`));
    await G(`var b=[...R.querySelectorAll('button')].find(function(x){ return /Cancel/i.test(x.textContent); }); if (b) b.click(); return 1;`);
    await until(`!document.querySelector('guardian-lock') || !document.querySelector('guardian-lock').shadowRoot.querySelector('.card')`, 4000);

    console.log('\n3. Leaving and coming back keeps Live; then back to Paper');
    await tab('portfolio');
    await tab('trading');
    ok('back on Trading: Live at once', await until(`document.querySelector('${T}[data-tb-live]') && document.querySelector('${T} [data-mode-badge]').textContent==='LIVE'`, 8000));
    await js(`document.querySelector('${T} [data-trade-mode="paper"]').click(); return 1;`);
    await sleep(60);
    ok('back to Paper: PAPER, orders allowed, no ring', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${T} [data-mode-badge]').textContent==='PAPER' && !document.querySelector('${T}').hasAttribute('data-tb-live') && !document.querySelector('${T} [data-pp-new]').disabled;`));
    for (let i = 0; i < 6; i++) { await js(`document.querySelector('${T} [data-trade-mode="${i % 2 ? 'paper' : 'live'}"]').click(); return 1;`); await sleep(40); }
    ok('fast presses: nothing drawn, the last press wins', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${T} [data-mode-badge]').textContent==='PAPER';`));
    console.log('\n4. Helios: the pill only, and a reload');
    await tab('cortex');
    ok('Helios: Paper, no badge', await until(`document.querySelector('${N} [data-mode-badge]') && document.querySelector('${N} [data-mode-badge]').textContent===''`, 15000));
    await js(`return import(UI+'live-mode.js').then(function(m){ m.setMode('cortex','live'); return 1; });`);
    await sleep(60);
    ok('Helios Live: the LIVE pill only, no ring or backdrop', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${N} [data-mode-badge]').textContent==='LIVE' && !document.querySelector('.tbx-live-bg:not(.tbv2-bg-host>*)');`));
    ok('Helios has no Paper | Live switch, and its Live does not lock Trading', await js(`return !document.querySelector('${N} [data-cortex-mode]') && import(UI+'live-mode.js').then(function(m){ return !m.tradeLocked(); });`));
    await tab('portfolio');
    ok('leaving the tab leaves nothing behind', await until(`!document.querySelector('.tbx-ripple,.tbx-live-bg:not(.tbv2-bg-host>*),.tbx-live-host')`, 2500));

    // Tony 2026-12-10: Helios has no Paper | Live switch until Settings gets its Live button, so a reload brings it back to PAPER.
    await c.send('Page.reload', {});
    await until(`document.querySelector('.tb-navtab')`, 20000); await sleep(800);
    await tab('cortex');
    ok('a reload brings Helios back to Paper, no badge', await until(`document.querySelector('${N} [data-mode-badge]') && document.querySelector('${N} [data-mode-badge]').textContent===''`, 15000));

    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { c.ws.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
