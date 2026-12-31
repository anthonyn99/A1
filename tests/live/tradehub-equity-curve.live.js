// The Journal's Equity Curve is drawn over time, not by trade number (2026-12-31): five trades spread over 300 days, then
// forty in the last 30, must leave the last 30 days a tenth of the width. Also: the line holds level between trades, the
// dates under it are evenly spaced in time, hover finds the nearest trade by date, and a one-moment range still draws.
// Run: node tests/live/tradehub-equity-curve.live.js
'use strict';
const fs = require('fs');
process.env.CDP_PORT = process.env.CDP_PORT || '9391';
const { connect, sleep, shotPath } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const DAY = 86400000, NOW = Date.now(), END = NOW - 3600000;
const ages = [300, 240, 180, 120, 60, ...Array.from({ length: 40 }, (_, i) => 30 - i * 30 / 39)];
const doc = { savedAt: NOW - 3600000 };
ages.forEach((a, i) => {
  const t = END - a * DAY;
  doc['t_e' + i] = { id: 'e' + i, source: 'manual', ticker: i < 5 ? 'OLD' + 'ABCDE'[i] : 'NEW', createdAt: t, status: 'CLOSED', notes: '',
    legs: [{ id: 'a' + i, action: 'BUY', datetime: new Date(t - 1800000).toISOString(), qty: 1, price: 100, fee: 0 },
      { id: 'b' + i, action: 'SELL', datetime: new Date(t).toISOString(), qty: 1, price: 110, fee: 0 }] };
});

(async () => {
  const c = await connect({ mock: quantApi().mock });
  const errs = [];
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  await size(1500, 1000);
  await boot({ quant: true, docs: { 'dashboards/tradeboard_journal': doc } }); await sleep(1500);
  await tab('journal');
  ok('the curve draws every trade', await until(`/45 closed trades/.test((document.querySelector('.tb-eq')||{}).textContent||'')`, 10000));
  await sleep(1200);
  const read = () => js(`var e=document.querySelector('.tb-eq'), svg=e.querySelector('svg[role="img"][aria-label^="Equity curve"]'), p=svg.querySelector('path[fill="none"]').getAttribute('d');
    var m=/^M([\\d.]+)/.exec(p), xs=[+m[1]].concat([...p.matchAll(/H([\\d.]+)/g)].map(x=>+x[1]));
    return JSON.stringify({ d:p, xs, ticks:[...svg.querySelectorAll('.tb-eq-x')].map(t=>({x:+t.getAttribute('x'),s:t.textContent})) });`).then(JSON.parse);
  const r = await read(), x0 = r.xs[0], W = r.xs[r.xs.length - 1] - x0;
  const off = r.xs.map((x, i) => Math.abs((x - x0) / W - (300 - ages[i]) / 300));
  ok('45 points, each at its own date (within 0.5% of the width)', r.xs.length === 45 && Math.max(...off) < 0.005, Math.max(...off) + ' ' + JSON.stringify(r.xs));
  ok('the last 30 days take a tenth of the width, not nine tenths', Math.abs((r.xs[44] - r.xs[5]) / W - 0.1) < 0.005);
  ok('the line holds level between trades (steps, no slopes)', !/L/.test(r.d));
  const gaps = r.ticks.slice(1).map((t, i) => t.x - r.ticks[i].x);
  ok('the dates are evenly spaced and never repeat', r.ticks.length > 2 && Math.max(...gaps) - Math.min(...gaps) < 1 && new Set(r.ticks.map((t) => t.s)).size === r.ticks.length, JSON.stringify(r.ticks));
  const hover = (f) => js(`var s=document.querySelector('.tb-eq svg[aria-label^="Equity curve"]'), b=s.getBoundingClientRect(); s.dispatchEvent(new MouseEvent('mousemove',{clientX:b.left+${x0}+${W}*${f},clientY:b.top+30,bubbles:true})); await new Promise(r=>setTimeout(r,120)); return document.querySelector('.tb-eq').textContent;`);
  ok('hover at 41% finds the trade 180 days back', /OLDC/.test(await hover(0.41)));
  ok('hover at the right edge finds the last trade', /\+\$450\.00.*NEW/.test((await hover(1)).split('closed trades')[1] || ''));
  const shot = async (n) => { const s = await c.send('Page.captureScreenshot', { format: 'png' }); if (s.result && s.result.data) { fs.writeFileSync(shotPath('tbeq-' + n), Buffer.from(s.result.data, 'base64')); console.log('  ' + shotPath('tbeq-' + n)); } };
  await shot('wide');
  await js(`[...document.querySelectorAll('.tb-eq-rng')].find(b=>b.textContent==='1M').click(); 1`); await sleep(400);
  const m = await read();
  ok('1M: its own dates, evenly spaced trades stay evenly spaced', m.xs.length >= 39 && m.xs.every((x) => x >= x0 - 1 && x <= x0 + W + 40), JSON.stringify(m.xs));
  await js(`[...document.querySelectorAll('.tb-eq-rng')].find(b=>b.textContent==='All').click(); 1`);
  await size(390, 844); await sleep(1200);
  const n = await read();
  ok('phone: two dates, the same proportions', n.ticks.length === 2 && Math.abs((n.xs[44] - n.xs[5]) / (n.xs[44] - n.xs[0]) - 0.1) < 0.01, JSON.stringify(n.ticks));
  await shot('phone');
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
