// A card's size survives a reload, and a tab opened for the first time shows its contents (Tony, 2027-01-02: the Positions
// card came back longer after every refresh; Activity stayed empty until the broker was switched).
// Run: CDP_PORT=9483 node tests/live/tradehub-card-sizes.live.js   (SHOTS_DIR=... keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) fail++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra).slice(0, 700))); };
// What the cloud held: the card's size, and a `tall` left from before 2026-11-23 that a merge could never remove.
const ids = ['account', 'positions', 'working', 'filled', 'trade', 'log'];
const paper = { desktop: {
  order: ids, hidden: ['trade'], collapsed: [], tall: { positions: 12 },
  span: { account: { w: 6, h: 7 }, positions: { w: 6, h: 9 }, working: { w: 6, h: 8 }, filled: { w: 6, h: 8 }, trade: { w: 4, h: 14 }, log: { w: 12, h: 8 } },
  pos: { account: { c: 0, r: 0 }, positions: { c: 6, r: 0 } }, tabs: [{ ids: ['positions', 'working', 'filled', 'log'], on: 'positions' }] } };
(async () => {
  const api = quantApi(), errs = [];
  const c = await connect({ mock: api.mock });
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
    const { js, until, size, boot, tab, shot } = driver(c);
    const card = `document.querySelector('.lay-card[data-card=positions]')`;
    const height = () => js(`var e=${card}; return e ? Number(e.dataset.h) : 0;`);
    const cloud = () => js(`return JSON.parse(sessionStorage.getItem('__fakefs_docs'))['dashboards/tradehub_layout'];`);
    api.state.paper.log = [{ id: 'l1', who: 'tony', at: CLOCK - 3600e3, symbol: 'INTC', status: 'canceled', reason: 'A test order', body: null }];
    await size(1600, 1100);
    await boot({ docs: { 'dashboards/tradehub_layout': { paper, market_prefs: { universe: { keep: 1 }, sort: 'x' }, savedAt: 1 } } });
    await tab('trading');
    ok('an old leftover height no longer stretches the card', await until(`${card} && ${card}.dataset.h === '9'`, 10000), await height());

    await sleep(1500);
    await js(`document.querySelector('[data-lay-tab=log]').click(); 1`);
    ok('Activity shows its orders the first time it is opened', await until(`/INTC/.test((document.querySelector('[data-pp-log]')||{}).textContent||'')`, 1500), await js(`return ${card}.textContent.slice(0,200);`));
    await shot('sizes-activity');
    await js(`document.querySelector('[data-lay-tab=filled]').click(); 1`); await sleep(150);
    ok('...and Filled orders is never blank', await js(`return document.querySelector('[data-pp-filled]').textContent.trim().length > 5;`));
    await js(`document.querySelector('[data-lay-tab=positions]').click(); 1`); await sleep(200);

    // Drag the bottom edge up by two rows, as he does.
    await js(`${card}.scrollIntoView({block:'end'}); 1`); await sleep(400);
    const p = await js(`var r=${card}.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.bottom-2};`);
    const mouse = (type, y, buttons) => c.send('Input.dispatchMouseEvent', { type, x: p.x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
    await mouse('mouseMoved', p.y, 0); await mouse('mousePressed', p.y, 1); await sleep(450);
    for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', p.y - i * 9.7, 1); await sleep(25); }
    await mouse('mouseReleased', p.y - 116, 0); await sleep(400);
    ok('the drag makes the card two rows shorter', await height() === 7, await height());
    await sleep(2300);
    const saved = await cloud();
    ok('the cloud has the new size, and nothing left over', saved.paper.desktop.span.positions.h === 7 && !('tall' in saved.paper.desktop), saved.paper.desktop);
    ok('...and the other settings are untouched', saved.market_prefs.universe.keep === 1 && saved.market_prefs.sort === 'x', saved.market_prefs);

    await boot({ keep: true }); await tab('trading');
    await until(`!!${card}`, 10000); await sleep(1500);
    ok('after a reload the card is as he left it', await height() === 7, await height());
    await js(`localStorage.removeItem('tradehub_layout'); 1`); await boot({ keep: true }); await tab('trading');
    await until(`!!${card}`, 10000); await sleep(1500);
    ok('...and on a device that never saw it', await height() === 7, await height());

    // Reloaded inside the 1.5 s before a save.
    await js(`return import('./TradeHub/ui/layout.js').then(function(m){ m.liveLayouts.get('paper').dispatch({type:'resize',id:'positions',w:6,h:6}); return 1; });`);
    await boot({ keep: true }); await tab('trading'); await until(`!!${card}`, 10000); await sleep(1500);
    ok('a reload right after a drag keeps it too', await height() === 6, await height());

    // Every card ungrouped: the group must not come back either.
    await js(`return import('./TradeHub/ui/layout.js').then(function(m){ var L=m.liveLayouts.get('paper'); ['working','filled','log'].forEach(function(id){ L.dispatch({type:'ungroup',id:id}); }); return 1; });`);
    await sleep(2300); await boot({ keep: true }); await tab('trading'); await until(`!!${card}`, 10000); await sleep(1500);
    ok('cards taken out of a group stay out after a reload', await js(`return !document.querySelector('[data-trading-tab] .lay-tabs') && !!document.querySelector('.lay-card[data-card=log]');`));
    ok('no page errors', errs.length === 0, errs.slice(0, 3));
  } finally { await c.close?.(); }
  console.log(fail ? `\n${fail} failed` : '\nall passed'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
