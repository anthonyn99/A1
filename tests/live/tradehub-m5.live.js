// TradeHub Batch 6 M5 (A1-Priv docs/TradeHub/mobile-overhaul.md): Market, Charts and Scanner on each device.
//   phone (390):    Scanner's refresh sits beside its title; the view on one row and the other filters on ONE row that
//                   scrolls sideways; the board's lanes are tabs; the Ledger is two-line rows with no sideways table;
//                   the Scorecard's verdict heads never overlap; a signal opens full screen
//                   Market's Regime, Breadth and Sectors show all they hold
//   tablet (820):   the board shows ONE lane (its tabs above), the lane's signals in a grid; the Ledger is two lines
//                   with every field; a signal opens in the center with even margins (Tony 2026-12-18); Market's cards show all they hold
//   desktop (1280): the three lanes side by side, no lane tabs; the Ledger is the table (44 px rows, its head)
// Run: node tests/live/tradehub-m5.live.js   (own CDP_PORT)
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
  const view = async (v) => { await js(`document.querySelector('[data-sc-view="${v}"]').click(); return 1;`); await sleep(500); };
  const scanner = async () => { await tab('scanner'); await until(`!!document.querySelector('[data-scanner] [data-sc-view]')`, 10000); await view('board'); await until(`document.querySelectorAll('[data-scanner] .sc-sig').length > 0`, 15000); await sleep(400); };
  const ledger = async () => { await view('ledger'); await until(`document.querySelectorAll('[data-sc-lrow]').length > 3`, 10000); await sleep(300); };
  const LEDGER = `${VIS} var box=document.querySelector('[data-sc-ledger]'), sc=box.querySelector('.sc-lscroll'), head=box.querySelector('.sc-lhead'), row=box.querySelector('[data-sc-lrow]');
    var kids=[...row.children], br=box.getBoundingClientRect();
    return JSON.stringify({ sideways: sc.scrollWidth - sc.clientWidth, head: vis(head), h: Math.round(row.getBoundingClientRect().height),
      shown: kids.map(function(k,i){ return vis(k) ? i+1 : 0; }).filter(Boolean).join(','),
      inside: kids.filter(vis).every(function(k){ var r=k.getBoundingClientRect(); return r.left >= br.left - 1 && r.right <= br.right + 1; }) });`;
  const openSig = async () => { await view('board'); await until(`document.querySelectorAll('[data-scanner] .sc-sig').length > 0`, 10000);
    await js(`${VIS} var s=[...document.querySelectorAll('[data-scanner] .sc-sig')].find(vis);
      if (!s) { s=document.querySelector('[data-scanner] .sc-sig'); var tab=document.querySelector('[data-sc-lanetab="'+s.closest('[data-sc-lane]').dataset.scLane+'"]'); if (tab) tab.click(); }   // the lane shown can be empty
      s.click(); return 1;`); await until(`!!document.querySelector('.tkp-box')`, 8000); await sleep(400); };
  const BOX = `var b=document.querySelector('.tkp-box').getBoundingClientRect(); return JSON.stringify({ l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), iw: innerWidth, ih: innerHeight });`;
  const shut = async () => { await js(`var x=document.querySelector('.tkp-x'); if (x) x.click(); return 1;`); await until(`!document.querySelector('.tkp-box')`, 5000); };

  /* ── phone ── */
  console.log('\n1. Phone (390)');
  await set(390, 844, true);
  await boot({ quant: true }); await scanner();
  const head = JSON.parse(await js(`var t=document.querySelector('[data-scanner] .tbx-title').getBoundingClientRect(), r=document.querySelector('[data-scanner] [data-sc-refresh]').getBoundingClientRect(); return JSON.stringify({ tt: Math.round(t.top), tb: Math.round(t.bottom), rt: Math.round(r.top), rr: Math.round(r.right), iw: innerWidth });`));
  ok('Scanner: the refresh sits beside the title, at the right, not on a row of its own', head.rt < head.tb && head.rr > head.iw - 40, JSON.stringify(head));
  const filt = JSON.parse(await js(`${VIS} var f=document.querySelector('[data-sc-filters]'), s=f.querySelector('.sc-subf'), kids=[...s.children].filter(vis);
    return JSON.stringify({ rows: new Set([...f.children].filter(vis).map(function(e){ return Math.round(e.getBoundingClientRect().top); })).size, one: new Set(kids.map(function(e){ var r=e.getBoundingClientRect(); return Math.round((r.top + r.height / 2) / 6); })).size, n: kids.length, page: document.documentElement.scrollWidth - innerWidth, scrolls: getComputedStyle(s).overflowX });`));
  ok('...the view on one row, horizon, side and setup together on ONE row that scrolls sideways', filt.rows === 2 && filt.one === 1 && filt.n === 3 && filt.scrolls === 'auto' && filt.page <= 0, JSON.stringify(filt));
  ok('...the board\'s lanes are tabs (one lane shown)', await js(`${VIS} return vis(document.querySelector('[data-sc-lanetabs]')) && [...document.querySelectorAll('[data-scanner] .sp-card')].filter(vis).length === 1;`));
  await ledger();
  const lp = JSON.parse(await js(LEDGER));
  ok('Ledger: no sideways table, no head; each signal two lines (62 px), ticker, setup, side, verdict, when, outcome, result', lp.sideways <= 0 && !lp.head && lp.h === 62 && lp.shown === '1,2,3,4,5,7,8' && lp.inside, JSON.stringify(lp));
  await view('score'); await until(`!!document.querySelector('.sc2-vrow.sc2-rhead')`, 10000); await sleep(300);
  const vh = JSON.parse(await js(`var cs=[...document.querySelector('.sc2-vrow.sc2-rhead').children].map(function(e){ var r=document.createRange(); r.selectNodeContents(e); var b=r.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)]; });
    return JSON.stringify({ cs: cs, overlap: cs.some(function(c,i){ return i && c[0] < cs[i-1][1] - 1; }) });`));
  ok('Scorecard: the verdict table\'s heads never overlap', !vh.overlap, JSON.stringify(vh));
  await openSig();
  const pb = JSON.parse(await js(BOX));
  ok('a signal opens full screen', pb.l === 0 && pb.w === pb.iw && pb.t <= 0, JSON.stringify(pb));
  await shut();
  await tab('market'); await until(`document.querySelectorAll('[data-mk] .lay-card').length > 3`, 10000); await sleep(1500);
  const pclip = JSON.parse(await js(`var o={}; ['regime','breadth','sectors'].forEach(function(id){ var b=document.querySelector('[data-mk] .lay-card[data-card="'+id+'"] .lay-body'); if (b) o[id]=b.scrollHeight - b.clientHeight; }); return JSON.stringify(o);`));
  ok('Market (phone): Regime, Breadth and Sectors show all they hold', Object.keys(pclip).length === 3 && Object.values(pclip).every((v) => v <= 2), JSON.stringify(pclip));

  /* ── tablet ── */
  console.log('\n2. Tablet (820)');
  await set(820, 1180, true); await sleep(900);
  await scanner();
  const lanes = async () => JSON.parse(await js(`${VIS} var on=[...document.querySelectorAll('[data-scanner] .sp-card')].filter(vis); var l=on[0] && on[0].querySelector('.sc-lane');
    return JSON.stringify({ tabs: vis(document.querySelector('[data-sc-lanetabs]')), n: on.length, id: on[0] && on[0].dataset.card, grid: l ? getComputedStyle(l).display : '' });`));
  const t1 = await lanes();
  ok('Scanner board: ONE lane with its tabs above, its signals in a grid', t1.tabs && t1.n === 1 && t1.grid === 'grid', JSON.stringify(t1));
  await js(`document.querySelector('[data-sc-lanetab="watch"]').click(); return 1;`); await sleep(400);
  const t2 = await lanes();
  ok('...a lane tab shows that lane', t2.n === 1 && t2.id === 'watch', JSON.stringify(t2));
  await js(`document.querySelector('[data-sc-lanetab="go"]').click(); return 1;`); await sleep(300);
  await ledger();
  const lt = JSON.parse(await js(LEDGER));
  ok('Ledger: two lines with every field (score and taken too), no sideways table', lt.sideways <= 0 && !lt.head && lt.h === 62 && lt.shown === '1,2,3,4,5,6,7,8,9' && lt.inside, JSON.stringify(lt));
  ok('...scrolling it paints the rows below (the 62 px rows line up with the list)', await js(`var b=document.querySelector('[data-sc-ledger] .sc-lbody'); b.scrollTop = 62*20; return new Promise(function(res){ setTimeout(function(){ var top=b.getBoundingClientRect().top; var r=[...b.querySelectorAll('[data-sc-lrow]')].map(function(e){ return e.getBoundingClientRect(); }); res(r.some(function(x){ return x.top >= top - 1 && x.top < top + 62; })); }, 250); });`));
  await openSig();
  const tb = JSON.parse(await js(BOX));
  ok('a signal opens in the center (even margins left and right, inside the screen top to bottom), not down the right side', Math.abs(tb.l - (tb.iw - tb.r)) <= 1 && tb.l >= 8 && tb.t >= 8 && tb.b <= tb.ih - 8, JSON.stringify(tb));
  await shut();
  await tab('market'); await until(`document.querySelectorAll('[data-mk] .lay-card').length > 3`, 10000); await sleep(1500);
  const clip = JSON.parse(await js(`var o={}; ['regime','breadth','sectors'].forEach(function(id){ var b=document.querySelector('[data-mk] .lay-card[data-card="'+id+'"] .lay-body'); if (b) o[id]=b.scrollHeight - b.clientHeight; }); return JSON.stringify(o);`));
  ok('Market (tablet): Regime, Breadth and Sectors show all they hold', Object.keys(clip).length === 3 && Object.values(clip).every((v) => v <= 2), JSON.stringify(clip));

  /* ── desktop ── */
  console.log('\n3. Desktop (1280)');
  await set(1280, 800, false); await sleep(900);
  await scanner();
  const d1 = await lanes();
  ok('Scanner board: the three lanes side by side, no lane tabs', !d1.tabs && d1.n === 3, JSON.stringify(d1));
  ok('...the filters as before: one row of view, horizon, side', await js(`${VIS} var f=document.querySelector('[data-sc-filters]'); var tops=[...f.querySelectorAll('.sc-seg')].filter(vis).map(function(e){ return Math.round(e.getBoundingClientRect().top); }); return tops.length === 3 && new Set(tops).size === 1;`));
  await ledger();
  const ld = JSON.parse(await js(LEDGER));
  ok('Ledger: the table, its head, 44 px rows', ld.head && ld.h === 44 && ld.shown === '1,2,3,4,5,6,7,8,9', JSON.stringify(ld));
  await openSig();
  const db = JSON.parse(await js(BOX));
  ok('a signal opens centred, as before', Math.abs((db.l + db.r) / 2 - db.iw / 2) < 4 && db.t > 0, JSON.stringify(db));
  await shut();

  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
