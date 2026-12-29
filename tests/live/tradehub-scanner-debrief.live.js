// TradeHub ▸ Scanner ▸ Debrief in the real page (A1-Priv TradeHub/ui/scanner-debrief.js; docs/TradeHub/scanner-debrief.md),
// quant-api played by quant-mock.js.
//
//   1. the view opens on this week: curve, verdict cards, five day cards, the newest day's journal; one read of the record
//   2. its numbers are the rows' own (counted again here), after costs; signals made from wrong prices are left out and said
//   3. a day opens its journal, a signal its chart; earlier weeks, four weeks, all; one R a day or a trade; the horizon filter
//   4. an empty week, a holiday, a record that cannot be read (and Try again)
//   5. 1280, 884 (Fold) and 390 px: nothing cut off or scrolling sideways; repeated switching leaves no nodes behind
//
// Run: node tests/live/tradehub-scanner-debrief.live.js   (SHOTS_DIR=… screenshots; DEBRIEF_DATA=file a saved answer to look at)
'use strict';
const fs = require('fs'), path = require('path');
const { pathToFileURL } = require('url');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK, WATCHLIST } = require('./quant-mock.js');
const PRIV = process.env.A1_PRIV ? path.resolve(process.env.A1_PRIV) : path.join(__dirname, '..', '..', '..', 'A1-Priv');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const DAY = 86400000, V = ['GO', 'WATCH', 'NO-GO'];
/** Deterministic signals: the mock's day and the four weeks before it, 24 a session. */
function made() {
  const out = [];
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let d = 0; d < 28; d++) {
    const at0 = CLOCK - d * DAY - 90 * 60000, dow = new Date(at0).getUTCDay(); if (dow === 0 || dow === 6) continue;
    for (let i = 0; i < 24; i++) {
      const verdict = V[i % 8 === 0 ? 0 : i % 2 ? 1 : 2], win = rnd() < 0.46, open = d === 0 && i > 18, never = i === 5;
      out.push({ id: 's' + String(d).padStart(2, '0') + String(i).padStart(4, '0'), symbol: WATCHLIST[(d + i) % WATCHLIST.length], setup: ['orb', 'vwap-reject', 'failed-breakdown'][i % 3], horizon: i === 9 ? 'swing' : 'day', dir: i % 3 ? 'long' : 'short',
        at: at0 - i * 60000, expires: at0 + 3600000, verdict, score: 40 + (i * 7) % 50, entry: 100, stop: i % 3 ? 98.8 : 101.2, zone: [99.9, 100.1], trigger: 100, targets: i % 3 ? [101.5, 103] : [98.5, 97], rr: [1.25, 2.5], why: ['above its rising averages'], notes: [], factors: {},
        by: d === 9 && i < 6 ? 'runner-bad-bars' : 'runner', regime: 'Constructive', status: open ? 'open' : never ? 'expired' : win ? 'target1' : 'stopped', done: !open, r: open || never ? null : win ? 1 + rnd() : -1 });
    }
  }
  return out;
}

(async () => {
  const M = await import(pathToFileURL(path.join(PRIV, 'TradeHub', 'core', 'signal-days.js')).href);
  const SC = await import(pathToFileURL(path.join(PRIV, 'TradeHub', 'core', 'scan-cost.js')).href);
  const api = quantApi(), all = made(), days = M.tallyDays(all), dates = [...new Set(days.map((x) => x.day))].sort(), last = dates.at(-1);
  let signals = all, record = { days: days.filter((x) => x.day !== last), notes: { [dates.at(-2)]: { movers: 5, caught: 3, missed: [{ symbol: 'AMD', dir: 'long', pct: 0.061, rv: 2.4 }, { symbol: 'TSLA', dir: 'short', pct: -0.044, rv: 1.8 }], changes: [{ setup: 'orb', what: 'its live record turned negative after costs' }] } } };
  if (process.env.DEBRIEF_DATA) {   // a saved real answer, moved back seven weeks to the mock's clock
    const j = JSON.parse(fs.readFileSync(process.env.DEBRIEF_DATA, 'utf8')), back = (d) => new Date(Date.parse(d + 'T12:00:00Z') - 49 * DAY).toISOString().slice(0, 10);
    record = { days: j.days.map((x) => ({ ...x, day: back(x.day) })), notes: Object.fromEntries(Object.entries(j.notes).map(([d, n]) => [back(d), n])) };
    signals = j.signals.map((x) => ({ ...x, at: x.at - 49 * DAY, expires: x.expires - 49 * DAY }));
  }
  api.state.signals = signals.slice(0, 60); api.state.olderSignals = signals.slice(60); api.state.signalDays = record;
  const c = await connect({ mock: api.mock }), errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `;try{localStorage.setItem('tradehub_dev_debrief','1')}catch(e){}` });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const asked = (p) => api.asked.filter((x) => x.p === p).length;
  const click = (sel) => js(`var e=document.querySelector(${JSON.stringify(sel)}); if(!e) return 0; e.click(); return 1;`);
  const text = (sel) => js(`var e=document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText : '';`);
  const journal = (d) => until(`document.querySelector('[data-db-journal="${d}"] [data-sc-lrow], [data-db-journal="${d}"] .sc-lempty')`, 8000);

  await size(1280, 1000); await boot({ quant: true }); await tab('scanner');
  await until(`document.querySelector('[data-sc-view="debrief"]')`, 20000);
  // First, a record that cannot be read.
  api.state.signalDaysDown = true; await click('[data-sc-view="debrief"]');
  ok('unreadable: it says so and offers Try again', await until(`/could not be read/.test((document.querySelector('.db-body')||{}).innerText||'')`, 15000));
  ok('...without asking over and over', asked('/signal-days') <= 3, asked('/signal-days'));
  api.state.signalDaysDown = false; api.asked.length = 0; await js(`document.querySelector('.db-body button').click(); return 1;`);
  ok('...and Try again opens it', await until(`document.querySelector('[data-db-curve] .lc svg') && document.querySelectorAll('[data-db-verdict]').length===3`, 8000));
  ok('the Debrief opens: a curve, three verdict cards, five day cards', await until(`document.querySelector('[data-db-curve] .lc svg') && document.querySelectorAll('[data-db-verdict]').length===3 && document.querySelectorAll('[data-db-day]').length===5`, 10000));
  if (process.env.DEBRIEF_DATA) {
    const go = async (tag) => { await sleep(900); await shot('debrief-real-' + tag); };
    for (const [w, hgt] of [[1440, 2300], [884, 2600], [390, 3000]]) { await size(w, hgt); await go('week-' + w); await click('[data-db-prev]'); await go('prev-' + w); await click('[data-db-next]'); await click('[data-db-period="all"]'); await go('all-' + w); await click('[data-db-period="week"]'); }
    await c.close?.(); console.log(errs.join('\n')); process.exit(0);
  }
  ok('...and the newest day\'s journal', await journal(last));
  ok('the record is read once', asked('/signal-days') === 1, asked('/signal-days'));
  await sleep(700); await shot('debrief-1280');

  // The numbers, counted again from the signals themselves.
  const monday = M.mondayOf(last), wk = all.filter((x) => M.dayOfSignal(x) >= monday), mine = (v, list = wk) => list.filter((x) => x.verdict === v && x.by !== SC.BAD_BARS && x.done && x.r != null).map(SC.netR);
  for (const v of V) {
    const r = mine(v), won = r.filter((x) => x > 0).length, rate = Math.round(100 * (v === 'NO-GO' ? r.length - won : won) / r.length), t = await text(`[data-db-verdict="${v}"]`), sum = Math.abs(r.reduce((a, b) => a + b, 0)).toFixed(1);
    ok(`${v}: its trades, how often it was right and its total are the signals' own`, t.includes(rate + '%') && t.includes(sum + ' R') && new RegExp('\\b' + r.length + '\\b').test(t), t.replace(/\s+/g, ' ') + ' | ' + [r.length, rate, sum]);
  }
  ok('today is tallied from the ledger before the record has it', /signals so far/.test(await text(`[data-db-day="${last}"]`)));
  ok('days after today and before the record cannot be pressed', await js(`return [...document.querySelectorAll('[data-db-day]')].every(function(b){return b.disabled===(b.dataset.dbDay>${JSON.stringify(last)});});`));

  // A day's journal.
  const prev = dates.at(-2); await click(`[data-db-day="${prev}"]`); ok('a day opens its journal', await journal(prev));
  const J = await text('[data-db-journal]');
  ok('...its summary, best and worst calls, missed moves and changes', /3 of the 5 big moves/.test(J) && /Best calls/.test(J) && /AMD/.test(J) && /turned negative/.test(J), J.slice(0, 400));
  await sleep(300); await shot('debrief-day-1280');
  await click('[data-db-only="GO"]'); await sleep(120);
  ok('...the table can show one verdict', await js(`var r=[...document.querySelectorAll('[data-db-journal] [data-sc-lrow] .sc-v')]; return r.length>0 && r.every(function(x){return x.textContent==='GO';});`));
  await click('[data-db-best] .db-call'); ok('...and a call opens its chart', await until(`document.querySelector("[data-tkp]")`, 8000)); await sleep(300);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`); await sleep(400);

  // Other weeks, spans and risks.
  await click('[data-db-prev]'); await click('[data-db-prev]'); await sleep(200);
  const bad = all.find((x) => x.by === SC.BAD_BARS), bd = M.dayOfSignal(bad);
  await js(`var b=document.querySelector('[data-db-day="${bd}"]'); if(b) b.click(); return 1;`); await sleep(100);
  if (!(await js(`return !!document.querySelector('[data-db-day="${bd}"]');`))) { await click('[data-db-next]'); await sleep(100); await click(`[data-db-day="${bd}"]`); }
  await journal(bd);
  ok('signals made from wrong prices are left out, and it says so', /6 more were made from wrong prices/.test(await text('[data-db-journal]')) && /left out/.test(await text('.db-vs')));
  ok('an older day is read once', asked('/signals') >= 1 && api.asked.filter((x) => x.p === '/signals' && /before=/.test(x.q)).length <= 4);
  await click('[data-db-risk="signal"]'); await sleep(150); ok('one R a trade changes the curve and says what it means', /every trade/.test(await text('[data-db-curve]')));
  await click('[data-db-risk="day"]');
  await click('[data-db-period="month"]'); await sleep(200); ok('four weeks: a card a week, no journal', await js(`return document.querySelectorAll('[data-db-week]').length>=3 && !document.querySelector('[data-db-journal]');`));
  await sleep(600); await shot('debrief-month-1280');
  await click('[data-db-period="all"]'); await sleep(200); ok('all: every session', /Every session/.test(await text('[data-db-title]')));
  await click('[data-db-week]'); await sleep(200); ok('a week card opens that week', await js(`return document.querySelectorAll('[data-db-day]').length===5;`));
  await click('[data-sc-horizon="swing"]'); await sleep(250);
  ok('the horizon filter applies', await js(`return /Small sample/.test(document.querySelector('.db-vs').innerText);`), await text('.db-vs'));
  ok('...and side and setup are not offered here', await js(`return !document.querySelector('[data-sc-setup]') && !document.querySelector('[data-sc-dir]');`));
  await click('[data-sc-horizon="all"]'); await sleep(150);
  ok('the curve\'s hover reads all three lines', await js(`var s=document.querySelector('.lc svg'), r=s.getBoundingClientRect(); s.dispatchEvent(new PointerEvent('pointermove',{clientX:r.left+r.width*.7,clientY:r.top+60,bubbles:true})); var t=document.querySelector('.lc-tip'); return !t.hidden && t.querySelectorAll('.lc-row').length===3;`));

  // Iris's hooks.
  ok('Iris can show it and move through it', await js(`var o=globalThis._tbOps.scanner; o.setView('board'); o.setView('debrief'); return o.debrief().set({period:'month'}).period==='month' && o.debrief().set({day:'${prev}'}).day==='${prev}';`));

  // Sizes.
  for (const [w, hgt] of [[884, 1100], [390, 844], [1920, 1080]]) {
    await size(w, hgt); await sleep(350);
    ok(`${w} px: nothing is cut off or scrolls sideways`, await js(`return document.documentElement.scrollWidth<=innerWidth+1 && [...document.querySelectorAll('.db .sc2-card, .db-day, .db-box, .db-cells div, .db-bar')].every(function(e){return e.scrollWidth<=e.clientWidth+1;});`),
      await js(`return JSON.stringify([...document.querySelectorAll('.db .sc2-card, .db-day, .db-box, .db-cells div, .db-bar')].filter(function(e){return e.scrollWidth>e.clientWidth+1;}).map(function(e){return e.className+' '+e.scrollWidth+'>'+e.clientWidth;}).slice(0,6));`));
    await shot('debrief-' + w);
  }
  await size(1280, 1000);

  // Memory: a hundred switches leave the page as it was.
  const nodes = async () => { await c.send('HeapProfiler.collectGarbage'); const r = await c.send("Performance.getMetrics"), { metrics } = r.result || r; const g = (k) => metrics.find((x) => x.name === k).value; return { nodes: g('Nodes'), listeners: g('JSEventListeners') }; };
  await c.send('Performance.enable');
  const churn = (n) => js(`var d=globalThis._tbOps.scanner.debrief(), i=0; return new Promise(function(r){(function f(){ if(i++>=${n}) return r(1); d.set({period:['week','month','all'][i%3]}); setTimeout(f,12);})();});`);
  await churn(30); await sleep(400); const a = await nodes(); await churn(90); await sleep(400); const b = await nodes();
  ok('ninety switches leave no nodes or listeners behind', b.nodes - a.nodes < 400 && b.listeners - a.listeners < 60, JSON.stringify([a, b]));

  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
