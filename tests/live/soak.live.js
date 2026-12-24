// Memory soak (rulebook 22): a page left open must use no more memory after a long while than after its first minute.
// Each page is opened from this working copy (A1-Priv's pages from A1-Priv, as tests/live/cdp.js serves them), left a
// minute, worked once through (so every lazy screen is built), measured after a forced garbage collection, then worked
// for a while (its tabs clicked in turn, Escape to close what they open, the tab hidden and shown again) with a reading
// halfway and one at the end. Pass = no steady growth in heap, DOM nodes, event listeners or documents: a page fails
// only when it grew past the limit AND was still climbing between the halfway and the last reading.
//
// Nothing reaches production: Firebase and Google are refused by cdp.js, and this file refuses every other worker,
// Firebase host and local engine (MAGI, Orca) too, so a page runs on its empty, signed-out state.
//
//   node tests/live/soak.live.js                    every page: 1 minute to settle, 90 s of warm-up work, 4 minutes measured
//   SOAK_PAGES=index.html,magi.html SOAK_WORK_S=600 node tests/live/soak.live.js
// Uses its own browser (CDP_PORT 9471 unless set) and closes it at the end (rulebook 27).
process.env.CDP_PORT = process.env.CDP_PORT || '9471';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { connect, evalJs, sleep } = require('./cdp.js');

const BASE = 'https://anthonyn99.github.io/A1/';
const ALL = ['index.html', 'mylist.html', 'magi.html', 'shield.html', 'shruti.html', 'lockdown.html',
  'tradehub.html', 'everwell.html', 'riftiq.html', 'insight.html', 'oneinbox.html', 'vault.html',
  'V1/studyos.html', 'V1/wellness.html', 'V1/finance.html', 'V1/tradeboard.html'];
const PAGES = process.env.SOAK_PAGES ? process.env.SOAK_PAGES.split(',').map((s) => s.trim()).filter(Boolean) : ALL;
const SETTLE_MS = Number(process.env.SOAK_SETTLE_S || 60) * 1000;
const WARM_MS = Number(process.env.SOAK_WARM_S || 90) * 1000;
const WORK_MS = Number(process.env.SOAK_WORK_S || 240) * 1000;
const STEP_MS = 3000;

// Growth allowed between the two readings: caches fill and lazy screens build once, so a little is normal; a leak
// keeps climbing with every cycle and passes these quickly.
const LIMITS = {
  JSHeapUsedSize: (a) => a * 0.25 + 3 * 1024 * 1024,
  Nodes: (a) => a * 0.25 + 800,
  JSEventListeners: (a) => a * 0.25 + 150,
  Documents: () => 2,
};

// Every off-site call a page makes is refused (null), except what cdp.js already answers.
const MOCK = {
  patterns: ['https://*.workers.dev/*', 'https://*.firebaseio.com/*', 'https://*.firebaseapp.com/*',
    'https://*.cloudfunctions.net/*', 'http://127.0.0.1:*', 'http://localhost:*', 'https://*.cloudflareaccess.com/*'],
  handle: () => null,
};

// Clicks only what switches a view; never anything that deletes, sends, signs out or trades.
const WORK = `
  window.__soakHidden = !window.__soakHidden;
  if (!window.__soakVis) {
    window.__soakVis = true;
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => !!window.__soakHidden });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__soakHidden ? 'hidden' : 'visible' });
    } catch (e) {}
  }
  document.dispatchEvent(new Event('visibilitychange'));
  if (window.__soakHidden) return 'hidden';
  const bad = /delete|remove|trash|sign ?out|log ?out|reset|kill|clear|send|buy|sell|short|place|close all|flatten|empty|wipe|forget|lock/i;
  const list = Array.from(document.querySelectorAll('[role="tab"], [data-tab], [data-nav], [data-subtab], .tab, .tabs button, nav button'))
    .filter((e) => e.offsetParent && !bad.test((e.textContent || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.title || '')));
  window.__soakI = ((window.__soakI || 0) + 1) % Math.max(1, list.length);
  const el = list[window.__soakI];
  if (el) { try { el.click(); } catch (e) {} }
  setTimeout(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 800);
  return el ? 'clicked ' + (el.textContent || '').trim().slice(0, 24) : 'no tabs';
`;

async function measure(c) {
  await c.send('HeapProfiler.collectGarbage');
  await sleep(400);
  await c.send('HeapProfiler.collectGarbage');
  const r = await c.send('Performance.getMetrics');
  const m = {};
  for (const x of (r.result && r.result.metrics) || []) m[x.name] = x.value;
  return { JSHeapUsedSize: m.JSHeapUsedSize, Nodes: m.Nodes, JSEventListeners: m.JSEventListeners, Documents: m.Documents };
}

(async () => {
  const c = await connect({ mock: MOCK });
  await c.send('Performance.enable');
  await c.send('HeapProfiler.enable');
  await c.send('Page.enable');
  const rows = [];
  let failed = 0;
  for (const page of PAGES) {
    const row = { page };
    try {
      await c.send('Page.navigate', { url: BASE + page });
      await sleep(SETTLE_MS);
      let steps = 0;
      const work = async (ms) => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          try { await evalJs(c, WORK); } catch (e) {}
          steps++;
          await sleep(STEP_MS);
        }
        // End shown, then let the screen settle before a reading.
        try { await evalJs(c, `window.__soakHidden = false; document.dispatchEvent(new Event('visibilitychange')); return 1;`); } catch (e) {}
        await sleep(5000);
      };
      await work(WARM_MS);
      row.first = await measure(c);
      await work(WORK_MS / 2);
      row.mid = await measure(c);
      await work(WORK_MS / 2);
      row.last = await measure(c);
      row.steps = steps;
      row.grew = [];
      for (const [k, lim] of Object.entries(LIMITS)) {
        const a = row.first[k] || 0, m = row.mid[k] || 0, b = row.last[k] || 0;
        if (b - a > lim(a) && b > m) row.grew.push(k);
      }
      if (row.grew.length) failed++;
    } catch (e) {
      row.error = String(e && e.message || e);
      failed++;
    }
    rows.push(row);
    const mb = (v) => (v / 1048576).toFixed(1) + ' MB';
    console.log(row.error ? `  FAIL ${page}: ${row.error}`
      : `  ${row.grew.length ? 'FAIL' : 'ok  '} ${page}: heap ${mb(row.first.JSHeapUsedSize)} -> ${mb(row.mid.JSHeapUsedSize)} -> ${mb(row.last.JSHeapUsedSize)}, `
        + `nodes ${row.first.Nodes} -> ${row.mid.Nodes} -> ${row.last.Nodes}, listeners ${row.first.JSEventListeners} -> ${row.mid.JSEventListeners} -> ${row.last.JSEventListeners}, `
        + `documents ${row.first.Documents} -> ${row.mid.Documents} -> ${row.last.Documents}${row.grew.length ? '  (grew: ' + row.grew.join(', ') + ')' : ''}`);
  }
  try { await c.send('Page.navigate', { url: 'about:blank' }); } catch (e) {}
  const out = path.join(os.tmpdir(), 'a1-soak-' + Date.now() + '.json');
  fs.writeFileSync(out, JSON.stringify({ settleS: SETTLE_MS / 1000, warmS: WARM_MS / 1000, workS: WORK_MS / 1000, rows }, null, 1));
  console.log(`\n${PAGES.length - failed} of ${PAGES.length} pages held steady (details: ${out})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
