// Batch 5 D1 (A1-Priv docs/TradeHub/quant-desk.md, Tony's ask A4): EVERY box that scrolls in TradeHub wears A1's
// scrollbar (Shared/scrollbar.js), the way the cards that already had it do, and the bar never covers the UI.
// On every tab at 1280, 820 (a mouse wheel) and 390 (a finger swipe) each scroller is found, scrolled, and checked:
//   1. A1's rail shows on it (a .vc-rail.on along its edge);
//   2. no browser-drawn bar takes room inside it (offsetWidth - clientWidth minus borders is 0);
//   3. the rail sits on no text inside it.
// Short sideways strips (under 120 px tall) get no bar under a finger by A1's design; with a mouse they need
// data-sb-strip (scrollbar.js canScroll), so they are checked at 1280/820 only when they carry it.
//
// Run: node tests/live/tradehub-scrollbars.live.js   (own CDP_PORT; WIDTHS=1280,820,390 TABS=market,... to narrow)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, bigJournal, KEY } = require('./quant-mock.js');

let pass = 0, fail = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; fails.push(name); console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};
const TABS = (process.env.TABS || 'portfolio,market,charts,scanner,neo,cortex,trading,journal,catalysts,playbook,prompt,news').split(',');
const WIDTHS = (process.env.WIDTHS || '1280,820,390').split(',').map(Number);
const BOT = 'https://quant-bot.anthony-account-3.workers.dev';

// Neo Cortex reads its own worker: answer every read with an empty but valid body so the tab draws.
const botStub = (req) => {
  const p = new URL(req.url).pathname;
  if (req.method === 'OPTIONS') return { status: 204, text: '' };
  const auth = req.headers.Authorization || req.headers.authorization || '';
  if (auth !== 'Bearer ' + KEY) return { status: 401, json: { error: 'unauthorized' } };
  const now = Date.now();
  if (p === '/state') return { json: { ok: true, mode: 'paper', paused: false, market: 'closed', equity: 5000, dayPnl: 0, deployed: 0, positions: [], shadowSessions: 2, halted: null, lastCheck: now - 60000 } };
  if (p === '/today') return { json: { ok: true, day: '2026-12-04', events: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, ts: now - i * 600000, kind: 'skip', sym: 'AMD', strategy: 's' + (i % 3), version: 1, why: 'Skipped: test row ' + (i + 1) + ' with a longer reason so the line wraps on a phone.' })) } };
  if (p === '/lifecycle') return { json: { ok: true, strategies: Array.from({ length: 14 }, (_, i) => ({ id: 'st' + i, version: 1, name: 'Strategy number ' + i, stage: i < 6 ? 'paper' : i < 10 ? 'shadow' : 'killed', inactive: i >= 10, canReactivate: i >= 10, style: 'day', side: 'long', timeframe: '5m', symbols: ['AMD'], trades: i, winRate: 0.5, pf: 1.2, pnl: i * 3, backtest: { trades: 40, winRate: 0.5, pf: 1.3, expectancyR: 0.2 }, replay: { signals: 0, matched: 0 }, conviction: 0.3, why: 'Why line for ' + i, setups: [] })), setups: [], review: null } };
  if (p === '/shadow') return { json: { ok: true, strategies: [] } };
  if (p === '/lab/runs') return { json: { ok: true, runs: [] } };
  if (p === '/briefs') return { json: { ok: true, briefs: [] } };
  if (p.startsWith('/brief/')) return { json: { ok: true, brief: null } };
  if (p === '/strategies') return { json: { ok: true, strategies: [] } };
  if (p === '/trades') return { json: { ok: true, trades: [] } };
  return { json: { ok: true } };
};

(async () => {
  const api = quantApi();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? botStub(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, size, boot, tab } = driver(c);
  let seen = 0;
  for (const W of WIDTHS) {
    const H = W <= 400 ? 844 : 900, touch = W <= 400;
    await size(W, H);
    await boot({ quant: true, ...(bigJournal ? { journal: bigJournal(60) } : {}) });
    for (const t of TABS) {
      const found = await js(`return !![...document.querySelectorAll('.tb-navtab[data-navid="${t}"]')].find(function(b){return b.offsetParent;});`);
      if (!found) { console.log(`  (skip ${t} at ${W}: no such tab shown)`); continue; }
      await tab(t); await sleep(2500);
      const boxes = JSON.parse(await js(`var out=[], i=0; document.querySelectorAll('[data-sbt]').forEach(function(e){ e.removeAttribute('data-sbt'); });
        document.querySelectorAll('body *').forEach(function(e){ var cs=getComputedStyle(e); if (cs.display==='none' || cs.visibility==='hidden') return;
          if (e.closest('[data-native-scroll], .vc-rail, .tb-nav, nav, .cm-scroller, .lw-chart, canvas')) return;
          var v=/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 4, h=/(auto|scroll)/.test(cs.overflowX) && e.scrollWidth > e.clientWidth + 4; if(!(v||h)) return;
          var r=e.getBoundingClientRect(); if (r.width < 60 || r.height < 40 || !e.offsetParent && cs.position!=='fixed') return;
          if (e === document.scrollingElement) return;
          var id='${t}-${W}-' + (i++); e.setAttribute('data-sbt', id);
          var card=e.closest('[data-card],[data-ncx-card],.lay-card,.sp-card'); out.push({ id: id, v: v, h: h, strip: e.hasAttribute('data-sb-strip'), hgt: Math.round(r.height), card: card && (card.getAttribute('data-card') || card.getAttribute('data-ncx-card') || card.className.slice(0,30)), cls: String(e.className).slice(0, 40) }); });
        return JSON.stringify(out);`));
      console.log(`\n${t} @ ${W}: ${boxes.length} scroller(s)`);
      for (const b of boxes) {
        const sel = `document.querySelector('[data-sbt="${b.id}"]')`;
        if (!(await js(`return !!${sel};`))) continue;
        const v = b.v;   // a box that scrolls both ways is checked on its vertical axis
        if (!v && b.hgt < 120 && (touch || !b.strip)) { console.log(`  --   ${b.card || '?'} (${b.cls}): a short sideways strip, no bar by A1's design${touch ? '' : ' (no data-sb-strip)'}`); continue; }
        await js(`${sel}.scrollIntoView({block:'center', inline:'nearest'}); 1`); await sleep(250);
        // A spot inside the box whose nearest scroller IS the box: a wheel or a swipe over an inner list (Iris's
        // chat, a journal table) scrolls that list, as it should, and says nothing about this box's bar.
        const spot = JSON.parse(await js(`var el=${sel}, r=el.getBoundingClientRect(), ax=${v ? "'v'" : "'h'"};
          function scroller(n){ for(; n && n!==document.body; n=n.parentElement){ var cs=getComputedStyle(n); if(ax==='v' ? (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight>n.clientHeight+4) : (/(auto|scroll)/.test(cs.overflowX) && n.scrollWidth>n.clientWidth+4)) return n; if(/(auto|scroll)/.test(ax==='v'?cs.overflowY:cs.overflowX) && /(contain|none)/.test(ax==='v'?cs.overscrollBehaviorY:cs.overscrollBehaviorX)) return n; } return null; }
          var t0=Math.max(r.top,0), b0=Math.min(r.bottom, innerHeight), l0=Math.max(r.left,0), r0=Math.min(r.right, innerWidth);
          for (var iy=1; iy<8; iy++) for (var ix=1; ix<6; ix++) { var x=l0+(r0-l0)*ix/6, y=t0+(b0-t0)*iy/8; var hit=document.elementFromPoint(x,y); if (hit && scroller(hit)===el && !hit.closest('input,textarea,canvas,[contenteditable="true"]')) return JSON.stringify({x:x,y:y}); }
          return JSON.stringify(null);`));
        if (!spot) { console.log(`  --   ${b.card || '?'} (${b.cls}): every spot of it is an inner scroller or a control; checked through those`); continue; }
        const x0 = spot.x, y0 = spot.y;
        // A box already at its end (a page that opened scrolled down) is put back at its start, so the gesture moves it.
        await js(`var el=${sel}; if (${v ? 'el.scrollTop >= el.scrollHeight - el.clientHeight - 2' : 'el.scrollLeft >= el.scrollWidth - el.clientWidth - 2'}) { el.scrollTop = 0; el.scrollLeft = 0; } 1`); await sleep(1300);
        if (touch) {
          const dx = v ? 0 : -60, dy = v ? -60 : 0;
          await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }] });
          for (let i = 1; i <= 6; i++) { await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + dx * i / 6, y: y0 + dy * i / 6, id: 1 }] }); await sleep(16); }
          await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
          await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: x0, y: y0, deltaX: v ? 0 : 120, deltaY: v ? 120 : 0 });
        }
        await sleep(400);
        const res = JSON.parse(await js(`var el=${sel}, er=el.getBoundingClientRect(), axis=${v ? "'v'" : "'h'"}, cs=getComputedStyle(el);
          var native = axis==='v' ? (el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth)) : (el.offsetHeight - el.clientHeight - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth));
          var rails=[...document.querySelectorAll('.vc-rail.' + axis)].filter(function(x){ return x.classList.contains('on') && getComputedStyle(x).display !== 'none'; }).map(function(x){ return x.getBoundingClientRect(); })
            .filter(function(q){ return axis==='v' ? (q.left >= er.left - 2 && q.right <= er.right + 14 && q.bottom > er.top && q.top < er.bottom) : (q.top >= er.top - 2 && q.bottom <= er.bottom + 14 && q.right > er.left && q.left < er.right); });
          if (!rails.length) return JSON.stringify({ shown:false, native: native, scrolled: el.scrollTop || el.scrollLeft });
          var q=rails[0], hits=[]; var w=document.createTreeWalker(el, NodeFilter.SHOW_TEXT); var n;
          while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; var rg=document.createRange(); rg.selectNodeContents(n); var clip=null; for (var a=n.parentElement; a && a!==el; a=a.parentElement){ var acs=getComputedStyle(a); if (acs.overflowX!=='visible' || acs.overflowY!=='visible'){ var ar=a.getBoundingClientRect(); clip = clip ? {l:Math.max(clip.l,ar.left), r:Math.min(clip.r,ar.right), t:Math.max(clip.t,ar.top), b:Math.min(clip.b,ar.bottom)} : {l:ar.left, r:ar.right, t:ar.top, b:ar.bottom}; } }
            [...rg.getClientRects()].forEach(function(t){ if (t.width < 1 || t.bottom < er.top || t.top > er.bottom) return; if (clip && (t.left >= clip.r || t.right <= clip.l || t.top >= clip.b || t.bottom <= clip.t)) return; if (clip) t = { left: Math.max(t.left, clip.l), right: Math.min(t.right, clip.r), top: Math.max(t.top, clip.t), bottom: Math.min(t.bottom, clip.b) }; var over = axis==='v' ? (t.right > q.left + 0.5 && t.left < q.right - 0.5 && t.bottom > q.top && t.top < q.bottom) : (t.bottom > q.top + 0.5 && t.top < q.bottom - 0.5 && t.right > q.left && t.left < q.right); if (over) hits.push(n.textContent.trim().slice(0, 20)); }); }
          return JSON.stringify({ shown:true, native: native, hits: hits.slice(0, 5) });`));
        seen++;
        ok(`${t} @ ${W} · ${b.card || '?'} (${v ? 'vertical' : 'sideways'}, ${b.cls || 'box'}): A1's bar shows, no browser bar, on no text`, res.shown && res.native <= 0.5 && !res.hits.length, JSON.stringify(res));
      }
    }
  }
  ok('scrollers were found and scrolled', seen > 0);
  ok('no page errors', !errs.length, [...new Set(errs)].join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fails.length) console.log('FAILED:\n' + fails.join('\n'));
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
