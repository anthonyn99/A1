// TradeHub ▸ Playbook ▸ Content (everwell.html?embed=content), every control, in the real page against the fake
// Firebase. Nothing reaches the network: personal-ai and YouTube are faked. Written 2027-01-01 with the TradingLab study.
//
//   - a playlist saved from a video inside it is a playlist (its name, its Expand, its words when removed), a Mix is a video
//   - a list of more than 100 videos shows every one; the same playlist under another link is refused
//   - add (video, Short, bad link, duplicate), expand, collapse, play, next in the list, refresh, rename, open, order
//     after a reload, remove (asks first, both answers), a phone's width, and the saved document's size
//
// Run: node tests/live/tradehub-content.live.js   (own CDP_PORT)
'use strict';
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); } };
const BASE = 'https://anthonyn99.github.io/A1/', PAGE = BASE + 'everwell.html?embed=content&look=lumen';
const vid = (i) => 'vid' + String(i).padStart(8, '0');
const LIST = 'PLbiglist000001', videos = Array.from({ length: 163 }, (_, i) => ({ id: vid(i), title: 'Strategy number ' + i + ' with a title of an ordinary length' }));
let served = videos, asks = [];
const mock = {
  patterns: ['https://taskhub-reminders.av1.workers.dev/*', 'https://www.youtube-nocookie.com/*', 'https://i.ytimg.com/*', 'https://www.instagram.com/*', 'https://personal-ai.av1.workers.dev/*'],
  handle(req) {
    const u = new URL(req.url);
    if (req.method === 'OPTIONS') return { status: 204, text: '' };
    if (u.pathname === '/yt/playlist') { const id = u.searchParams.get('list'); asks.push(id + (u.searchParams.get('fresh') ? ' fresh' : '')); return { json: id === LIST && served ? { ok: true, list: id, title: 'Big', videos: served, more: false } : { ok: false, error: 'unavailable' } }; }
    if (u.hostname === 'www.youtube-nocookie.com') return { text: '<script>addEventListener("message",function(e){var d={};try{d=JSON.parse(e.data)}catch(x){}if(d.event==="listening")parent.postMessage(JSON.stringify({event:"infoDelivery",info:{playerState:1,currentTime:1,duration:60}}),"*")})</script>', type: 'text/html' };
    if (/ytimg|instagram/.test(u.hostname)) return null;
    return { json: { ok: true } };
  },
};
(async () => {
  const c = await connect({ mock: firebaseMock(mock) });
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable');
  const errs = [];
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text || '').slice(0, 300)); });
  const js = (e) => evalJs(c, e);
  const until = async (e, ms = 6000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(120)) if (await js('return !!(' + e + ');')) return true; return false; };
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Page.navigate', { url: BASE + 'LifeHub/lifehub.js' }); await sleep(300);
  await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gd.pass', 'x.' + btoa(JSON.stringify({ o: 'tony' })).split('=').join('').split('+').join('-').split('/').join('_') + '.test'); return 1;`);
  const open = async () => { await c.send('Page.navigate', { url: PAGE }); return until(`document.querySelector('form.media-add') && window.EWMedia && EWMedia.content`, 9000); };
  ok('Content opens with its add box, and nothing of Everwell around it', await open() && await js(`return getComputedStyle(document.getElementById('ew-head')).display === 'none';`));
  const P = await js(`return document.querySelector('form.media-add').id.replace(/-add$/, '');`), G = `document.getElementById('${P}-grid')`;
  const add = async (url, title) => { await js(`document.getElementById('${P}-url').value = ${JSON.stringify(url)}; document.getElementById('${P}-title').value = ${JSON.stringify(title || '')}; document.getElementById('${P}-add').requestSubmit(); return 1;`); await sleep(250); };
  const err = () => js(`return document.getElementById('${P}-err').textContent;`), list = () => js(`return EWMedia.content.list();`);
  const item = async (name) => (await list()).find((x) => x.name === name);
  const press = (id, attr) => js(`const b = ${G}.querySelector('[${attr}="${id}"]'); if (b) b.click(); return !!b;`);

  console.log('\nAdding');
  await add('https://www.youtube.com/watch?v=' + vid(3) + '&list=' + LIST + '&index=4', 'TradingLab Strats');
  let big = await item('TradingLab Strats');
  ok('a playlist linked from a video inside it is a playlist', big && big.kind === 'playlist' && big.canExpand, JSON.stringify(big));
  ok('...and says so on its card', await js(`return /YouTube playlist/i.test(${G}.textContent);`), await js(`return ${G}.textContent.slice(0, 200);`));
  await add('https://www.youtube.com/playlist?list=' + LIST);
  ok('the same playlist under its own link is refused', /already here/.test(await err()) && (await list()).length === 1, await err());
  await add('https://www.youtube.com/watch?v=abcdefghijk&list=RDabcdefghijk', 'A mix');
  const mix = await item('A mix');
  ok('a Mix stays the one video it was pasted from', mix && mix.kind === 'video' && !mix.canExpand, JSON.stringify(mix));
  await add('https://www.youtube.com/shorts/ABCDEFGHIJK', 'A short'); await add('https://youtu.be/plainvideo1', 'Plain');
  await add('https://youtu.be/plainvideo1'); ok('a video twice is refused', /already here/.test(await err()));
  await add('https://example.com/x'); ok('a link that is no video is refused, in words', (await err()).length > 10 && (await list()).length === 4, await err());
  await add('', ''); ok('Add on empty boxes does nothing', (await err()) === '' && (await list()).length === 4);

  console.log('\nA playlist of 163');
  ok('Expand is on its card', await press(big.id, 'data-expand'));
  ok('every video shows, not the first 100', await until(`(EWMedia.content.list().find(x => x.id === '${big.id}') || {}).count === 163`) && await js(`return ${G}.querySelectorAll('.media-group .media-tile').length === 163;`), await js(`return ${G}.querySelectorAll('.media-group .media-tile').length;`));
  const first = await js(`const p = ${G}.querySelector('.media-group .media-tile [data-play]'); return p ? p.getAttribute('data-play') : '';`);
  await js(`${G}.querySelector('.media-group .media-tile [data-play]').click(); return 1;`);
  ok('a video in it plays in place', await until(`${G}.querySelector('.media-group iframe')`), first);
  ok('...and Stop ends it', await js(`const s = ${G}.querySelector('[data-stop]'); if (s) s.click(); return !!s;`) && await until(`!${G}.querySelector('iframe') && !EWMedia.content.playing()`));
  served = [{ id: 'newestvideo', title: 'Brand new' }].concat(videos.slice(0, 162)); asks = [];
  ok('Refresh asks YouTube past the cache', await press(big.id, 'data-ytsync') && await until(`/Brand new/.test(${G}.textContent)`) && asks.some((a) => / fresh$/.test(a)), asks.join());
  ok('...a new video joins and one removed there leaves', (await item('TradingLab Strats')).count === 163 && !(await js(`return ${G}.textContent.includes('Strategy number 162 ');`)));
  served = null;
  await press(big.id, 'data-ytsync'); await sleep(500);
  ok('YouTube not answering leaves the list as it is', (await item('TradingLab Strats')).count === 163);
  served = videos;

  console.log('\nRename, order, reload, size');
  await js(`return EWMedia.content.rename('${big.id}', 'TradingLab');`); await sleep(1500);
  const before = (await list()).map((x) => x.name + ':' + x.count).join('|');
  const bytes = await js(`return Math.max(...Object.values(__fakeFs.docs).map(d => JSON.stringify(d).length));`);
  ok('the saved document is far under the 1 MB a document may hold', bytes > 8000 && bytes < 200000, bytes);
  ok('a reload keeps names, order and the open playlist', await open() && await until(`EWMedia.content.list().length === 4`) && (await list()).map((x) => x.name + ':' + x.count).join('|') === before, before);
  ok('Collapse closes it', await press(big.id, 'data-collapse') && await until(`!(EWMedia.content.list().find(x => x.id === '${big.id}') || {}).expanded`));

  console.log('\nRemoving');
  await press(big.id, 'data-rm'); await sleep(400);
  const words = await js(`return document.body.innerText;`);
  ok('a collapsed playlist is removed as a playlist, by name', /Remove playlist\?/.test(words) && /TradingLab/.test(words), (words.match(/Remove [^\n]*/) || [''])[0]);
  const btn = (re) => js(`const b = [...document.querySelectorAll('button')].filter(x => x.offsetParent && ${re}.test(x.textContent.trim())).pop(); if (b) b.click(); return !!b;`);
  ok('Cancel keeps it', await btn('/^(Cancel|Keep( it)?)$/') && (await sleep(300), (await list()).length === 4));
  await press(mix.id, 'data-rm'); await sleep(400); await btn('/^Remove$/');
  ok('Remove takes only that one', await until(`EWMedia.content.list().length === 3`) && !(await item('A mix')));

  console.log('\nA phone');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await open(); await press(big.id, 'data-expand'); await until(`${G}.querySelectorAll('.media-group .media-tile').length === 163`);
  ok('163 videos fit the width', await js(`return document.documentElement.scrollWidth <= 391;`), await js(`return document.documentElement.scrollWidth;`));
  ok('no script error anywhere', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('  FAIL crashed: ' + (e.stack || e)); process.exit(1); });
