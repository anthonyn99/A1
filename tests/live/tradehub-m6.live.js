// TradeHub Batch 6 M6 (A1-Priv docs/TradeHub/mobile-overhaul.md): Iris, Trading and Alerts on each device.
//   phone (390):    Iris's composer buttons on one row; typing (the keyboard up: focus + a shorter window, device.js data-kb) puts the bottom
//                   bar and the launchers aside and the question box stays on screen, and they come back after; Trading's
//                   Account shows all it holds without an empty band; New order opens as a bottom sheet; the bell opens
//                   the alerts full screen with finger-sized buttons
//   tablet (820):   Trading's Account and Positions without empty bands; New order and the card picker stay centred (only
//                   the ticker panel sits at the side); the Iris dock is a slide-over at the right
//   desktop (1280): Trading's header on one row; New order centred; the dock beside the tab
// Run: node tests/live/tradehub-m6.live.js   (own CDP_PORT)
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
  await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });   // focus() fires focusin as on a real phone
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, boot, tab } = driver(c);
  const set = async (w, h, touch) => {
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: touch });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 });
  };
  const VIS = `function vis(e){ if(!e) return false; var r=e.getBoundingClientRect(), s=getComputedStyle(e); return r.width>0 && r.height>0 && s.display!=='none' && s.visibility!=='hidden'; }`;
  const trading = async () => { await tab('trading'); await until(`!!document.querySelector('[data-pp-new]') && document.querySelectorAll('.pp-tab .lay-card').length > 2`, 15000); await sleep(1200); };
  const fit = (ids) => js(`var o={}; ${JSON.stringify(ids)}.forEach(function(id){ var card=document.querySelector('.pp-tab .lay-card[data-card="'+id+'"]'); if(!card) return; var b=card.querySelector('.lay-body'), last=[...b.querySelectorAll('*')].filter(function(e){ return e.offsetParent && e.children.length===0; }).pop();
      var br=b.getBoundingClientRect(); o[id]={ clip: b.scrollHeight - b.clientHeight, band: last ? Math.round(br.bottom - last.getBoundingClientRect().bottom) : -1 }; }); return JSON.stringify(o);`).then(JSON.parse);
  const ticket = async () => { await js(`document.querySelector('[data-pp-new]').click(); return 1;`); await until(`!!document.querySelector('[data-ot-scrim] .ot')`, 8000); await sleep(400);
    const r = JSON.parse(await js(`var b=document.querySelector('[data-ot-scrim] .ot').getBoundingClientRect(); return JSON.stringify({ l: Math.round(b.left), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), iw: innerWidth, ih: innerHeight });`));
    await js(`var s=document.querySelector('[data-ot-scrim]'); s.dispatchEvent(new MouseEvent('click',{bubbles:true})); return 1;`); await sleep(300);
    await js(`var s=document.querySelector('[data-ot-scrim]'); if (s) { var x=s.querySelector('[data-ot-close],.ot-x,[aria-label="Close"]'); if (x) x.click(); } return 1;`); await sleep(300);
    return r; };

  /* ── phone ── */
  console.log('\n1. Phone (390)');
  await set(390, 844, true);
  await boot({ quant: true });
  // Iris is the dock since 2026-12-08 (no Iris tab): open it from its launcher.
  await until(`[...document.querySelectorAll('[data-nq-launch]')].some(function(x){ return x.getClientRects().length; })`, 15000);
  await js(`var d=document.querySelector('[data-nq-dock]'); if (!d || d.hidden) { var l=[...document.querySelectorAll('[data-nq-launch]')].find(function(x){ return x.getClientRects().length; }); if (l) l.click(); } return 1;`);
  await until(`[...document.querySelectorAll('.nq-input')].some(function(x){ return x.getClientRects().length; })`, 15000); await sleep(800);
  const acts = JSON.parse(await js(`${VIS} var a=[...document.querySelectorAll('.nq-compose-acts')].find(vis); var kids=[...a.children].filter(vis);
    return JSON.stringify({ n: kids.length, rows: new Set(kids.map(function(e){ var r=e.getBoundingClientRect(); return Math.round((r.top + r.height / 2) / 8); })).size, right: Math.round(Math.max.apply(null, kids.map(function(e){ return e.getBoundingClientRect().right; }))), aw: Math.round(a.getBoundingClientRect().right) });`));
  ok('Iris: the composer\'s buttons on ONE row (Send no longer on a row of its own)', acts.rows === 1 && acts.n >= 4 && acts.right <= acts.aw + 1, JSON.stringify(acts));
  await js(`${VIS} var i=[...document.querySelectorAll('.nq-input')].find(vis); i.focus(); return 1;`); await sleep(400);
  await set(390, 500, true); await sleep(500);   // the keyboard comes up: the window shrinks (resizes-content)
  const kb = JSON.parse(await js(`${VIS} var i=[...document.querySelectorAll('.nq-input')].find(vis), r=i.getBoundingClientRect(); return JSON.stringify({ kb: document.documentElement.hasAttribute('data-kb'), bar: vis(document.querySelector('.tb-bbar')), launch: [...document.querySelectorAll('.nq-launch')].some(vis), bottom: Math.round(r.bottom), ih: innerHeight });`));
  ok('typing: data-kb on <html>, the bottom bar and the launchers step aside, the question box stays on screen', kb.kb && !kb.bar && !kb.launch && kb.bottom <= kb.ih, JSON.stringify(kb));
  await set(390, 844, true); await sleep(500);   // Android's back / iOS's Done: the keyboard goes, the field keeps the focus
  const kbBack = JSON.parse(await js(`${VIS} return JSON.stringify({ kb: document.documentElement.hasAttribute('data-kb'), bar: vis(document.querySelector('.tb-bbar')), focused: document.activeElement && document.activeElement.classList.contains('nq-input') });`));
  ok('...the keyboard closed with the box still focused: the bar comes back (M9 review)', !kbBack.kb && kbBack.bar && kbBack.focused, JSON.stringify(kbBack));
  await js(`document.activeElement.blur(); return 1;`); await sleep(400);
  const kb2 = JSON.parse(await js(`${VIS} return JSON.stringify({ kb: document.documentElement.hasAttribute('data-kb'), bar: vis(document.querySelector('.tb-bbar')) });`));
  ok('...and when typing ends the bar comes back', !kb2.kb && kb2.bar, JSON.stringify(kb2));
  const bar = JSON.parse(await js(`var b=document.querySelector('.tb-bbar'), s=getComputedStyle(b); return JSON.stringify({ h: Math.round(b.getBoundingClientRect().height), bg: s.backgroundColor, bt: s.borderTopStyle, bottom: Math.round(b.getBoundingClientRect().bottom), ih: innerHeight });`));
  ok('...whole: 58 px tall, its own surface and top line, on the bottom edge', bar.h >= 58 && bar.bg !== 'rgba(0, 0, 0, 0)' && bar.bt === 'solid' && bar.bottom === bar.ih, JSON.stringify(bar));
  await trading();
  const pf = await fit(['account']);
  ok('Trading: the Account card shows all it holds, no big empty band under it', pf.account && pf.account.clip <= 2 && pf.account.band < 140, JSON.stringify(pf));
  const pt = await ticket();
  ok('New order opens as a bottom sheet (full width, on the bottom edge)', pt.l === 0 && pt.w === pt.iw && pt.b === pt.ih, JSON.stringify(pt));
  await js(`${VIS} var b=[...document.querySelectorAll('[data-tal-bell]')].find(vis); b.click(); return 1;`); await until(`!!document.querySelector('.tal-box.tac')`, 8000); await sleep(400);
  const al = JSON.parse(await js(`${VIS} var b=document.querySelector('.tal-box.tac').getBoundingClientRect(); var small=[...document.querySelectorAll('.tal-box.tac button')].filter(vis).filter(function(e){ var r=e.getBoundingClientRect(); return r.height < 38; }).map(function(e){ return (e.className||'').split(' ')[0] + ':' + Math.round(e.getBoundingClientRect().height); });
    return JSON.stringify({ w: Math.round(b.width), h: Math.round(b.height), iw: innerWidth, ih: innerHeight, small: small });`));
  ok('the bell opens the alerts full screen, every button at least 38 px', al.w === al.iw && al.h === al.ih && al.small.length === 0, JSON.stringify(al));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); var x=document.querySelector('.tal-box.tac [aria-label="Close"], .tal-box.tac .tac-x'); if (x) x.click(); return 1;`); await sleep(400);

  /* ── tablet ── */
  console.log('\n2. Tablet (820)');
  await set(820, 1180, true); await sleep(900);
  await trading();
  const tf = await fit(['account', 'positions']);
  ok('Trading: Account and Positions show all they hold without a big empty band', tf.account && tf.account.clip <= 2 && tf.account.band < 120 && tf.positions && tf.positions.band < 240, JSON.stringify(tf));
  const tt = await ticket();
  ok('New order stays centred (only the ticker panel sits at the side)', Math.abs((tt.l + tt.r) / 2 - tt.iw / 2) < 4 && tt.b < tt.ih, JSON.stringify(tt));
  await tab('market'); await until(`document.querySelectorAll('[data-mk] .lay-card').length > 3`, 10000); await sleep(600);
  // Open it unless it is open already (the phone part left it open; a press would close it).
  await js(`var d=document.querySelector('.nq-dock'); if (!d || d.hidden || !d.getBoundingClientRect().width) { var l=[...document.querySelectorAll('[data-nq-launch]')].find(function(x){ return x.getClientRects().length; }); if (l) l.click(); } return 1;`); await sleep(900);
  const dk = JSON.parse(await js(`var d=document.querySelector('.nq-dock'), r=d.getBoundingClientRect(); return JSON.stringify({ size: d.dataset.size, r: Math.round(r.right), w: Math.round(r.width), iw: innerWidth, scrim: !document.querySelector('.nq-scrim').hidden });`));
  // The new look (L13, 2026-12-09) floats the dock 16 px off the edge, up to 460 px wide.
  ok('the Iris dock is a slide-over at the right, over a scrim', dk.size === 'tablet' && dk.r >= dk.iw - 20 && dk.w <= 480 && dk.scrim, JSON.stringify(dk));
  await js(`document.querySelector('[data-nq-launch]').click(); return 1;`); await sleep(700);

  /* ── desktop ── */
  console.log('\n3. Desktop (1280)');
  await set(1280, 800, false); await sleep(900);
  await trading();
  ok('Trading: the header\'s controls on one row', await js(`${VIS} var a=document.querySelector('.pp-tab .tbx-head .tbx-actions'); var tops=[...a.children].filter(vis).map(function(e){ var r=e.getBoundingClientRect(); return Math.round((r.top + r.height / 2) / 8); }); return new Set(tops).size === 1;`));
  const dt = await ticket();
  ok('New order centred', Math.abs((dt.l + dt.r) / 2 - dt.iw / 2) < 4, JSON.stringify(dt));

  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
