// TradeHub Batch 6 M4 (A1-Priv docs/TradeHub/mobile-overhaul.md): the card system on each device.
//   phone (390): one column; each card's collapse / group / remove fold into one outlined "..." menu of finger-sized
//                rows (Collapse <-> Expand, Group opens the group menu, Remove asks first in the page); the card tools
//                are 40 px; a held finger on a card's head drags it up the stack
//   tablet (820): two columns; 36 px tools; no "..." menu
//   desktop (1280): the tools as they were, no "..." menu
// Run: node tests/live/tradehub-cards-m4.live.js   (own CDP_PORT)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, boot, tab } = driver(c);
  const set = async (w, h, touch) => {
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: touch });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 });
  };
  const VIS = `function vis(e){ if(!e) return false; var r=e.getBoundingClientRect(), s=getComputedStyle(e); return r.width>0 && r.height>0 && s.display!=='none' && s.visibility!=='hidden'; }`;
  const tools = (sel) => js(`${VIS} var card=document.querySelector(${JSON.stringify(sel)}); var t=card.querySelector('.lay-tools');
    var a=function(k){ return vis(t.querySelector('[data-act="'+k+'"]')); };
    var m=t.querySelector('[data-act="more"]'), f=t.querySelector('[data-act="collapse"]');
    return JSON.stringify({ more:a('more'), fold:a('collapse'), group:a('group'), hide:a('hide'), size: Math.round((vis(m)?m:f).getBoundingClientRect().height) });`).then(JSON.parse);

  console.log('\n1. Phone (390)');
  await set(390, 844, true);
  await boot({ quant: true }); await tab('market'); await until(`document.querySelectorAll('[data-mk] .lay-card').length > 3`, 10000); await sleep(1200);
  const first = await js(`return document.querySelector('[data-mk] .lay-card').getAttribute('data-card');`);
  const CARD = `[data-mk] .lay-card[data-card="${first}"]`;
  const t1 = await tools(CARD);
  ok('the "..." menu replaces collapse, group and remove', t1.more && !t1.fold && !t1.group && !t1.hide, JSON.stringify(t1));
  // Since 2026-12-10 (A1-Priv TradeHub/ui/look-v2-refine.css section 8) a card's head buttons size to the CARD: under
  // 380 px wide they are 26 px so their outlines stay inside the head (a phone card is ~360 px).
  ok('the card tools fit the head (26 px or more)', t1.size >= 26, t1.size);
  ok('one column: every card is full width', await js(`var cs=[...document.querySelectorAll('[data-mk] .lay-card')].filter(function(e){return e.offsetParent;}); var g=document.querySelector('[data-mk] .lay-grid').getBoundingClientRect(); return cs.every(function(e){ var r=e.getBoundingClientRect(); return Math.abs(r.width - g.width) < 2; });`));
  const openMenu = async () => { await js(`document.querySelector('${CARD} .lay-tools [data-act="more"]').click(); return 1;`); await sleep(300); };
  await openMenu();
  const menu = JSON.parse(await js(`var m=document.querySelector('[data-lay-cmenu]'); if(!m) return 'null'; var r=m.getBoundingClientRect(); return JSON.stringify({ items:[...m.querySelectorAll('[data-lay-cact]')].map(function(b){ return b.dataset.layCact+':'+b.textContent+':'+Math.round(b.getBoundingClientRect().height); }), inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, outlined: getComputedStyle(m).borderTopStyle !== 'none' });`));
  ok('the menu opens on screen, outlined, with Collapse, Group and Remove', menu && menu.inside && menu.outlined && menu.items.length === 3 && /^collapse:Collapse/.test(menu.items[0]), JSON.stringify(menu));
  ok('...each row at least 44 px tall', menu && menu.items.every((x) => +x.split(':').pop() >= 44), JSON.stringify(menu && menu.items));
  await js(`document.querySelector('[data-lay-cact="collapse"]').click(); return 1;`); await sleep(400);
  ok('Collapse folds the card and shuts the menu', await js(`return document.querySelector('${CARD}').classList.contains('is-collapsed') && !document.querySelector('[data-lay-cmenu]');`));
  await openMenu();
  ok('...and the menu then says Expand', await js(`return document.querySelector('[data-lay-cact="collapse"]').textContent === 'Expand';`));
  await js(`document.querySelector('[data-lay-cact="collapse"]').click(); return 1;`); await sleep(400);
  ok('Expand opens it again', await js(`return !document.querySelector('${CARD}').classList.contains('is-collapsed');`));
  await openMenu();
  await js(`document.querySelector('[data-lay-cact="group"]').click(); return 1;`); await sleep(400);
  ok('Group opens the group menu', await js(`return !!document.querySelector('[data-lay-gmenu]');`));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`); await sleep(200);
  ok('Escape shuts it', await js(`return !document.querySelector('[data-lay-gmenu]');`));
  // Remove asks first, in the page: answer No and the card stays.
  await js(`window.__asked=null; Object.defineProperty(window,'uiConfirm',{configurable:true,writable:true,value:function(t){ window.__asked=t; return Promise.resolve(false); }}); return 1;`);
  await openMenu();
  await js(`document.querySelector('[data-lay-cact="hide"]').click(); return 1;`); await sleep(400);
  ok('Remove asks first (in the page), and No keeps the card', await js(`return /Remove/.test(window.__asked||'') && !!document.querySelector('${CARD}');`), await js(`return window.__asked;`));
  await openMenu();
  await js(`document.querySelector('[data-lay-cmenu]') && document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); return 1;`); await sleep(250);
  ok('a tap outside shuts the menu', await js(`return !document.querySelector('[data-lay-cmenu]');`));
  await openMenu(); await openMenu();
  ok('"..." tapped again shuts its menu, never a second one (M9 review)', await js(`return document.querySelectorAll('[data-lay-cmenu]').length === 0;`), await js(`return document.querySelectorAll('[data-lay-cmenu]').length;`));
  await openMenu();
  ok('...and a third tap opens it again', await js(`return document.querySelectorAll('[data-lay-cmenu]').length === 1;`));
  await js(`document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); return 1;`); await sleep(250);
  // A held finger on the second card's head drags it above the first.
  const order0 = await js(`return [...document.querySelectorAll('[data-mk] .lay-card')].filter(function(e){return e.offsetParent;}).map(function(e){return e.dataset.card;}).join(',');`);
  const pts = JSON.parse(await js(`var cs=[...document.querySelectorAll('[data-mk] .lay-card')].filter(function(e){return e.offsetParent;}); cs[0].scrollIntoView({block:'start'}); var a=cs[1].querySelector('.lay-title').getBoundingClientRect(), b=cs[0].getBoundingClientRect(); return JSON.stringify({x:a.left+20,y:a.top+a.height/2,ty:b.top+8});`));
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pts.x, y: pts.y, id: 1 }] }); await sleep(450);
  for (let i = 1; i <= 14; i++) { await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pts.x, y: pts.y + (pts.ty - pts.y) * i / 14, id: 1 }] }); await sleep(30); }
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(800);
  const order1 = await js(`return [...document.querySelectorAll('[data-mk] .lay-card')].filter(function(e){return e.offsetParent;}).map(function(e){return e.dataset.card;}).join(',');`);
  const o0 = order0.split(','), o1 = order1.split(',');
  ok('a held finger drags a card up the stack', o1[0] === o0[1] && o1[1] === o0[0], order0 + ' -> ' + order1);

  console.log('\n2. Tablet (820)');
  await set(820, 1180, true);
  await boot({ quant: true }); await tab('market'); await until(`document.querySelectorAll('[data-mk] .lay-card').length > 3`, 10000); await sleep(1200);
  // look-v2-refine.css section 8: a card narrower than 560 px shows the "..." menu at any width, so a full-width card
  // (Sectors, 8 of 8 columns) is the one that keeps its three tools, 32 px on a tablet.
  const t2 = await tools('[data-mk] .lay-card[data-card="sectors"]');
  ok('a wide card keeps its tools (no "..." menu), 32 px', !t2.more && t2.fold && t2.hide && t2.size >= 32, JSON.stringify(t2));
  ok('two columns: two cards side by side', await js(`var cs=[...document.querySelectorAll('[data-mk] .lay-card')].filter(function(e){return e.offsetParent;}).map(function(e){return e.getBoundingClientRect();}); return cs.some(function(a){ return cs.some(function(b){ return a!==b && Math.abs(a.top-b.top)<2 && b.left > a.right; }); });`));
  ok('the layout is the tablet one (8 columns)', await js(`return document.querySelector('[data-mk] .lay').dataset.cls === 'tablet' && getComputedStyle(document.querySelector('[data-mk] .lay-grid')).gridTemplateColumns.split(' ').length === 8;`), await js(`return document.querySelector('[data-mk] .lay').dataset.cls;`));

  console.log('\n3. Desktop (1280)');
  await set(1280, 800, false);
  await boot({ quant: true }); await tab('market'); await until(`document.querySelectorAll('[data-mk] .lay-card').length > 3`, 10000); await sleep(1200);
  const t3 = await tools('[data-mk] .lay-card[data-card="macro"]');   // a wide card (12 of 12): a narrow one shows "..." (section 8)
  const coarse = await js(`return matchMedia('(pointer: coarse)').matches;`);   // the emulator's finger can linger after the touch screens
  ok('no "..." menu; collapse, group and remove as they were (26 px, 34 with a finger)', !t3.more && t3.fold && t3.group && t3.hide && t3.size === (coarse ? 34 : 26), JSON.stringify(t3) + ' coarse ' + coarse);

  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
