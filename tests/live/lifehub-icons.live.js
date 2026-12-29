// LifeHub re-reads each web app's logo every time the panel opens, so a logo a
// program changes (Orca's went lighter purple, 2026-10-02) shows up on the
// next open instead of sticking to the copy found the first time.
//
// A stand-in page hosts the panel; Firebase is refused (cdp.js) and LifeHub's icon
// worker is faked. A custom "Orca" tile has an OLD logo cached in lh_pageicons; the
// icon worker now declares a NEW one. Opening the panel must paint the new
// one, cache it, and a later change must show on the NEXT open too.
//
// Run: node tests/live/lifehub-icons.live.js
'use strict';
const { connect, evalJs, sleep } = require('./cdp.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};
const ORIGIN = 'https://lhicons.example';
const ORCA = 'https://orca.example/';
const svg = (c) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="${c}"/></svg>`);
const OLD = svg('#5a3f8a'), NEW1 = svg('#c0aeea'), NEW2 = svg('#dbd0f5');
let declared = NEW1, workerHits = 0;

// A stand-in host, as in lifehub-profiles.live.js: LifeHub's real file, no program
// around it (this used OneInbox, whose page left A1 on 2026-10-28).
const HOST = `<!doctype html><html><head><meta charset="utf-8"></head><body><header><a1-lifehub></a1-lifehub></header>
<script src="https://anthonyn99.github.io/A1/LifeHub/lifehub.js" data-lock="#no-lock" data-profile="tony" defer></script></body></html>`;
const mock = {
  patterns: [ORIGIN + '/*', 'https://lifehub-icon.av1.workers.dev/*'],
  handle(req) {
    if (req.url.startsWith(ORIGIN + '/host.html')) return { text: HOST, type: 'text/html' };
    if (req.url.startsWith('https://lifehub-icon.av1.workers.dev/')) { workerHits++; return { json: { icons: [declared] } }; }
    return null;
  },
};

const orcaSrc = (c) => evalJs(c, "var l=document.querySelector('a1-lifehub'); var r=l&&(l.shadowRoot||l); var h=document.querySelectorAll('*'); var t=null; [document].concat([...h].map(e=>e.shadowRoot).filter(Boolean)).forEach(function(d){ var x=d.querySelector('.t[data-id=\"orca\"] img'); if(x) t=x; }); return t?t.src:'';");
const toggle = async (c) => { await evalJs(c, "var l=document.querySelector('a1-lifehub'); var b=(l.shadowRoot||l).querySelector('button'); b.click(); 1"); await sleep(1500); };

(async () => {
  const c = await connect({ mock });
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable');
  await c.send('Network.setBypassServiceWorker', { bypass: true });
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  // Local tiles only show where Shield can launch them (Windows): pin the UA so
  // the Shield checks below mean the same on any machine that runs this.
  await c.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' });
  await c.send('Page.navigate', { url: ORIGIN + '/host.html?blank' }); await sleep(800);
  const app = { id: 'orca', name: 'Orca', url: ORCA, icon: 'auto', tab: 'lh_orca', hidden: false };
  // Local Shield tiles (2026-10-13: one showed an "S"): the agent with no icon, a shortcut
  // whose built-in icon no longer exists. Both must draw Shield's own mark.
  const sh1 = { id: 'sh1', name: 'Shield', url: String.raw`C:\Users\antho\AppData\Local\Shield\shield-agent.exe`, icon: '', tab: 'lh_sh1', hidden: false };
  const sh2 = { id: 'sh2', name: 'Shield', url: String.raw`C:\Users\antho\Desktop\Shield.lnk`, icon: 'a1:shield-old', tab: 'lh_sh2', hidden: false };
  const apps = JSON.stringify(JSON.stringify([app, sh1, sh2]));
  await evalJs(c, `localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('lifehub:v1', JSON.stringify({ base: JSON.parse(${apps}), apps: JSON.parse(${apps}), pending: false }));
    localStorage.setItem('lh_pageicons', JSON.stringify({ ${JSON.stringify(ORCA)}: [${JSON.stringify(OLD)}] })); 1`);
  await c.send('Page.navigate', { url: ORIGIN + '/host.html' }); await sleep(3000);

  await toggle(c);
  ok('the Orca tile is drawn', !!(await orcaSrc(c)));
  ok('opening the panel paints the NEW logo, not the cached one', (await orcaSrc(c)) === NEW1, await orcaSrc(c));
  ok('the new logo is cached', (await evalJs(c, "return localStorage.getItem('lh_pageicons');")).includes(encodeURIComponent('#c0aeea').slice(0, 9)));
  const shield = (id) => evalJs(c, `var t = null; [document].concat([...document.querySelectorAll('*')].map(e => e.shadowRoot).filter(Boolean)).forEach(function(d){ var x = d.querySelector('.t[data-id="${id}"] .ic'); if (x) t = x; });
    return t ? (t.querySelector('svg circle[cx="48"][cy="42"]') ? 'shield' : t.textContent || t.innerHTML.slice(0, 80)) : 'missing';`);
  ok('a local Shield tile with no icon draws Shield\'s mark, not an "S"', (await shield('sh1')) === 'shield', await shield('sh1'));
  ok('…and one whose built-in icon no longer exists', (await shield('sh2')) === 'shield', await shield('sh2'));
  const hits = workerHits;
  await toggle(c);   // close
  declared = NEW2;
  await toggle(c);   // open again
  ok('every open asks again', workerHits > hits, hits + ' -> ' + workerHits);
  ok('a logo changed since the last open shows on this one', (await orcaSrc(c)) === NEW2, await orcaSrc(c));

  console.log(`
${pass}/${pass + fail} checks passed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
