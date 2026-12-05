'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

const journal = {
  savedAt: Date.parse('2026-11-12T18:00:00Z'),
  t_local: {
    id: 'local', ticker: 'NVDA', source: 'manual', direction: 'LONG',
    legs: [
      { action: 'BUY', qty: 10, price: 100, datetime: '2026-11-12T16:30:00Z' },
      { action: 'SELL', qty: 10, price: 102, datetime: '2026-11-12T17:45:00Z' },
    ],
  },
};
const calendar = {
  generatedAt: journal.savedAt,
  events: [
    { id: 'timed', date: '2026-11-12', kind: 'macro', category: 'inflation', name: 'Late Test Release', time: '17:15' },
    { id: 'untimed', date: '2026-11-12', kind: 'macro', category: 'inflation', name: 'Untimed Test Release', dateOnly: true },
  ],
};

(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock });
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    const { js, until, size, boot, tab } = driver(c);
    const changeZone = async (timezoneId, focus = true) => {
      await c.send('Emulation.setTimezoneOverride', { timezoneId });
      if (focus) await js("window.dispatchEvent(new Event('focus')); 1");
    };
    const zoneShown = (zone) => until(`[...document.querySelectorAll('[data-tb-local-zone]')].some(el=>el.offsetParent&&el.dataset.tbLocalZone===${JSON.stringify(zone)})`);
    await size(1280, 900);
    await changeZone('America/Denver', false);
    await boot({ quant: true, docs: { 'dashboards/tradeboard_journal': journal, 'dashboards/market_calendar': calendar } });
    assert(await zoneShown('America/Denver'), 'Portfolio has a visible device zone');

    await tab('journal');
    const rowTime = "Array.from(document.querySelectorAll('#tbj-panel tbody tr')).find(row=>row.querySelector('.sym')?.textContent==='NVDA')?.cells[0].textContent";
    assert(await until(rowTime + "==='10:45 AM MST'"), 'Journal closes carry the actual Denver clock and zone');
    await js("Array.from(document.querySelectorAll('#tbj-panel tbody tr')).find(row=>row.querySelector('.sym')?.textContent==='NVDA').click(); 1");
    const fillTime = "document.querySelector('.tb-modal-inner input[type=datetime-local]')?.value";
    assert(await until(fillTime + "==='2026-11-12T09:30'"), 'The open fill editor starts in Denver');
    await changeZone('Pacific/Auckland');
    assert(await until(fillTime + "==='2026-11-13T05:30'"), 'The open fill editor re-displays the same instant in Auckland');
    await js("document.querySelector('.tb-modal-inner button[aria-label=Close]').click(); 1");
    assert(await zoneShown('Pacific/Auckland'), 'The app refreshes its zone on focus');
    assert(await until(rowTime + "?.startsWith('6:45 AM ') && document.querySelector('#tbj-panel').textContent.includes('Fri, Nov 13')"), 'Journal date and time update together');
    await js("Array.from(document.querySelectorAll('[data-journal-view] button')).find(b=>b.textContent==='Edge').click(); 1");
    await until("window._tbOps?.edge?.get().n===1");
    await js("window._tbOps.edge.by('dow'); 1");
    assert(await until(`document.querySelector('[data-ed-row="Friday"]')`), 'Edge groups by the entry day in Auckland');
    await changeZone('America/Denver');
    assert(await until(`document.querySelector('[data-ed-row="Thursday"]')`), 'Edge regroups as soon as the device zone changes');

    await tab('catalysts');
    const timed = "Array.from(document.querySelectorAll('.cat-card')).find(e=>e.textContent.includes('Late Test Release'))";
    const untimed = "Array.from(document.querySelectorAll('.cat-card')).find(e=>e.textContent.includes('Untimed Test Release'))";
    assert(await until(timed + "?.querySelector('.cat-time')?.textContent==='3:15 PM MST'"), 'Catalysts uses the published clock in Denver: ' + await js("return [...document.querySelectorAll('.cat-card')].slice(0,5).map(e=>e.textContent).join(' | ');"));
    assert(await until(untimed + " && !(" + untimed + ").querySelector('.cat-time')"), 'Date-only releases stay date-only');
    await changeZone('Pacific/Auckland');
    assert(await until(timed + "?.querySelector('.cat-time')?.textContent.startsWith('11:15 AM ') && " + timed + "?.closest('[data-date]')?.dataset.date==='2026-11-13'"), 'A scheduled release crossing midnight moves to the next local day');

    await tab('charts');
    const chart = "document.querySelector('[data-charts]')?.__charts?.active()";
    const axis = "document.querySelector('[data-ch-main] [data-ch-zone]')";
    assert(await until(chart + "?.info().bars>0 && " + axis + "?.title==='Pacific/Auckland'", 20000), 'A fresh chart defaults to the device zone');
    const span = async () => js("const r=" + chart + ".info().view; return r.to-r.from;");
    const before = await span();
    await js("const select=document.querySelector('[data-ch-tz]'); select.value='utc'; select.dispatchEvent(new Event('change',{bubbles:true})); 1");
    assert(await until(axis + "?.title==='UTC' && " + chart + ".get().tz==='utc'"), 'Choosing UTC updates the chart');
    await changeZone('Asia/Kathmandu', false);
    assert(await until("Array.from(document.querySelectorAll('[data-tb-local-zone]')).some(x=>x.offsetParent && /Kathmandu|Katmandu/.test(x.dataset.tbLocalZone))", 35000), 'The app notices a zone change while it stays open and focused');
    assert(await js("return " + axis + ".title==='UTC' && " + chart + ".get().tz==='utc';"), 'A chart override survives travel');
    await js("const select=document.querySelector('[data-ch-tz]'); select.value='local'; select.dispatchEvent(new Event('change',{bubbles:true})); 1");
    assert(await until("/Kathmandu|Katmandu/.test(" + axis + ".title)"), 'Switching back to Local uses the current device zone');
    assert(Math.abs(await span() - before) < 1, 'Zone changes preserve the zoom');
    for (const width of [820, 390]) {
      await size(width, 844);
      assert(await until(axis + "?.offsetParent && Array.from(document.querySelectorAll('[data-tb-local-zone]')).some(x=>x.offsetParent)"), 'Both zones stay visible at ' + width + ' px');
      assert(await js('return document.documentElement.scrollWidth <= window.innerWidth + 1;'), 'The zone labels fit at ' + width + ' px');
    }
    console.log('TradeHub device time, live travel updates, market calendar and chart overrides passed.');
  } finally {
    try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  }
})().catch((e) => { console.error(e); process.exit(1); });
