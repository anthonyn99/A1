// A generated notes PDF and its Videos, driven in the real app, with ORCA and
// the worker's YouTube search stubbed at fetch:
//
//   - a click on a generated notes PDF opens it in StudyOS, pages drawn, with
//     a Videos column beside it (on the right);
//   - Find videos runs (2 AI asks on the PDF's text, the searches) and keeps
//     the result on the file; each concept is a card titled with it;
//   - a click plays the video in the column (YouTube's embedded player);
//   - closing the viewer takes the player (and its iframe) away.
//
// Run with:  npm run verify:note-videos     (after npm run build)
import { launch, connect } from './cdp.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist/studyos/index.html');
if (!existsSync(dist)) { console.error('Build first:  npm run build'); process.exit(2); }
const PAGE = 'file:///' + dist.split(String.fromCharCode(92)).join('/');

try {
  await launch();
} catch (e) {
  if (e.code === 'NO_BROWSER') { console.log('SKIP: ' + e.message); process.exit(0); }
  throw e;
}
const { send, evalJs, events } = await connect();
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.clearDeviceMetricsOverride');   // a crashed earlier run may have left a phone size
await send('Page.navigate', { url: PAGE });
await new Promise((r) => setTimeout(r, 5000));

let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log('  ok   ' + n); }
  else { fail++; console.log('  FAIL ' + n, x == null ? '' : '\n       ' + JSON.stringify(x).slice(0, 500)); } };
const W = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (expr, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await evalJs(expr)) return true; await W(150); }
  return false;
};

console.log('\nseed: a Documents module holding a generated notes PDF; ORCA and search stubbed');
t('the viewer code loaded', await until('!!window.sosNoteVideos && !!(window.SOS && window.SOS.notesGen)', 15000));
const added = await evalJs(`(async function(){
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'nv1') classes.splice(i, 1);
  var cls = { id:'nv1', name:'Computer Architecture', code:'CS 3503', color:'#9dc0ee', modules:[
    { id:'nvD', name:'Lectures', type:'documents', files:[], prompts:[], notes:[] } ] };
  classes.push(cls);
  var pdf = await import(new URL('StudyOS/js/modules/notes-pdf.js', location.href).href);
  var file = await pdf.makePdf({ title: 'Notes: Week 1', sources: ['Ch1.pdf'], className: 'Computer Architecture',
    markdown: '# Pipelining\\n\\nInstruction pipelining splits execution into stages so several instructions overlap.\\n\\n## Hazards\\n\\n- Data hazards\\n- Control hazards\\n- Structural hazards\\n\\nForwarding fixes many data hazards.' });
  var n = await window._sosBridge.addFiles('nv1', 'nvD', [file], { quiet: true, extra: function () { return { generated: { runId: 'r1', key: 'k', sourceFiles: ['Ch1.pdf'], at: Date.now() } }; } });
  localStorage.setItem('studyos_ai_v1', JSON.stringify({ provider:'orca', keys:{ orca:'orca_sk_test' },
    baseUrl:{ orca:'https://orca.test/v1' }, orcaPick:'deepseek/free',
    orcaModels:{ detectedAt: Date.now(), list:[{ backend_key:'deepseek/free', display_name:'DeepSeek', provider_model_id:'deepseek-web', routable:true, why:'', browser:true }] } }));
  window.__nvCalls = [];
  var real = window.fetch;
  var ok = function (o) { return Promise.resolve(new Response(JSON.stringify(o), { status:200, headers:{ 'Content-Type':'application/json' } })); };
  var reply = function (o) { return ok({ model:'deepseek/free', choices:[{ message:{ content: '\`\`\`json\\n' + JSON.stringify(o) + '\\n\`\`\`' }, finish_reason:'stop' }] }); };
  window.fetch = function (url, init) {
    url = String(url);
    if (url.indexOf('/yt/search?') > 0) {
      window.__nvCalls.push(url);
      var q = new URL(url).searchParams.get('q');
      return ok({ ok:true, videos: q === 'cpu pipelining explained'
        ? [{ id:'dQw4w9WgXcQ', title:'Pipelining in CPUs', channel:'Edu', seconds:600, views:1000000 }]
        : [{ id:'aqz-KE-bpKQ', title:'Pipeline hazards lecture', channel:'Uni', seconds:3000, views:200000 }] });
    }
    if (url.indexOf('https://orca.test/v1/chat/completions') === 0) {
      var body = JSON.parse(init.body); window.__nvCalls.push({ model: body.model, text: JSON.stringify(body.messages) });
      return JSON.stringify(body.messages).indexOf('key concepts') >= 0
        ? reply({ concepts:[{ concept:'Instruction pipelining', query:'cpu pipelining explained' }, { concept:'Pipeline hazards', query:'pipeline hazards lecture' }] })
        : reply({ picks:[{ concept:'Instruction pipelining', ids:['dQw4w9WgXcQ'] }, { concept:'Pipeline hazards', ids:['aqz-KE-bpKQ'] }] });
    }
    return real.apply(this, arguments);
  };
  openModuleDetail(cls, cls.modules[0]);
  return n;
})()`);
t('the PDF is in the module', added === 1, added);
t('it is listed', await until(`/Notes Week 1/.test((document.getElementById('doc-list-nvD') || {}).textContent || '')`));

console.log('\nopen it');
await evalJs(`Array.from(document.querySelectorAll('#doc-list-nvD .doc-item')).find(function(r){ return /Notes Week 1/.test(r.textContent); }).click(), true`);
t('it opens in StudyOS, its pages drawn', await until('!!document.querySelector(".snv-sheet .snv-pdf canvas")', 15000));
const box = await evalJs(`(function(){
  var p = document.querySelector('.snv-sheet .snv-pdf').getBoundingClientRect();
  var d = document.querySelector('.snv-sheet .snv-doc').getBoundingClientRect();
  var v = document.querySelector('.snv-sheet .snv').getBoundingClientRect();
  return { px: p.left, pw: p.width, ph: d.height, vx: v.left, vw: v.width, vh: v.height };
})()`);
t('the Videos column is beside the PDF, on the right', box.vx >= box.px + box.pw - 1 && box.vw > 300 && box.pw > 500, box);
t('as tall as the PDF', Math.abs(box.vh - box.ph) < 4 && box.ph > 300, box);
t('it offers Find videos', await until('(document.querySelector(".snv [data-act] .snv-btn")||{}).textContent === "Find videos"'));

console.log('\nfind videos');
await evalJs(`document.querySelector('.snv [data-act] .snv-btn').click(), true`);
t('the videos are found and kept on the file', await until(`(function(){
  var f = classes.find(function(x){return x.id==='nv1';}).modules[0].files[0];
  return !!(f.videos && f.videos.concepts && f.videos.concepts.length === 2);
})()`, 15000));
const calls = JSON.parse(await evalJs('JSON.stringify(window.__nvCalls)'));
const asks = calls.filter((c) => typeof c === 'object');
t('two asks to the general pick, on the PDF\'s text', asks.length === 2 && asks.every((c) => c.model === 'deepseek/free') && /Forwarding fixes many data hazards/.test(asks[0].text), asks.map((c) => c.model));
t('one search per concept', calls.filter((c) => typeof c === 'string').length === 2, calls);
t('one card per concept, titled with it', await until(`(function(){
  var h = [].map.call(document.querySelectorAll('.snv-concept > h4'), function (x) { return x.textContent; });
  return h.join('|') === 'Instruction pipelining|Pipeline hazards';
})()`));
t('each card holds its video, title, channel and length', await evalJs(`(function(){
  var c = document.querySelectorAll('.snv-concept')[0];
  return !!c && c.firstElementChild.tagName === 'H4' && /Pipelining in CPUs/.test(c.textContent) && /Edu/.test(c.textContent) && /10:00/.test(c.textContent);
})()`));
t('the button now says Find again', await evalJs('(document.querySelector(".snv [data-act] .snv-btn")||{}).textContent === "Find again"'));

console.log('\nplay');
await evalJs(`document.querySelector('.snv-video').click(), true`);
t('a click plays it in the column', await until('!!document.querySelector(".snv-player iframe")'));
const src = await evalJs('document.querySelector(".snv-player iframe").src');
t('YouTube\'s embedded player, with its controls', /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?/.test(src) && !/controls=0/.test(src), src);
t('fullscreen allowed', await evalJs('document.querySelector(".snv-player iframe").hasAttribute("allowfullscreen")'));
// The screenshot shows the app, not the device sign-in a headless profile gets.
await evalJs(`(function(){
  var pre = document.getElementById('guardian-prepaint'); if (pre) pre.remove();
  document.body.classList.remove('sos-guardian-open');
  var intro = document.getElementById('sos-intro'); if (intro) intro.style.display = 'none';
  document.getElementById('study-root').style.filter = 'none';
  [].forEach.call(document.body.children, function (el) { if (el.shadowRoot || +getComputedStyle(el).zIndex >= 2147480000) el.style.display = 'none'; });
  return true;
})()`);
const shot = await send('Page.captureScreenshot', { format: 'png' });
const shotPath = resolve(process.env.TEMP || process.env.TMPDIR || '.', 'sos-note-videos.png');
writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
console.log('       screenshot: ' + shotPath);
await evalJs(`document.querySelector('.snv-player .snv-x').click(), true`);
t('close takes the player away', await until('!document.querySelector(".snv-player")'));

console.log('\nink, bookmarks, laser, full screen');
// Count the ink saves; the cloud upload is stubbed (no real Worker in a test).
await evalJs(`(function(){
  var B = window._sosBridge; window.__ink = { local: 0, cloud: 0, json: '' };
  var realLocal = B.putInkLocal;
  B.putInkLocal = function (id, json) { window.__ink.local++; window.__ink.json = json; return realLocal(id, json); };
  B.putInkCloud = function (id) { window.__ink.cloud++; return Promise.resolve('https://files.test/f/' + id); };
  document.querySelector('.snv-pdf').scrollTop = 0;
  window.__pen = function (type, pts) {
    var c = document.querySelector('.snv-page[data-page="1"] canvas'), r = c.getBoundingClientRect();
    var fire = function (name, x, y) { c.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, pointerId: 7, pointerType: type, isPrimary: true,
      button: 0, buttons: name === 'pointerup' ? 0 : 1, pressure: name === 'pointerup' ? 0 : 0.5, clientX: r.left + x * r.width, clientY: r.top + y * r.width })); };
    fire('pointerdown', pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) fire('pointermove', pts[i][0], pts[i][1]);
    fire('pointerup', pts[pts.length - 1][0], pts[pts.length - 1][1]);
  };
  window.__inked = function () {
    var c = document.querySelector('.snv-page[data-page="1"] .snv-ink'); if (!c || !c.width) return 0;
    var d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, n = 0;
    for (var i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  };
  return true;
})()`);
t('the toolbar is there, Read on', await evalJs(`!!document.querySelector('.snv-tools [data-tool="read"].on') && document.querySelectorAll('.snv-tools .snv-tb').length >= 11`));
await evalJs(`document.querySelector('.snv-tools [data-tool="pen"]').click(), true`);
await evalJs(`window.__pen('pen', [[0.2,0.2],[0.3,0.22],[0.4,0.25],[0.5,0.3]]), true`);
t('a pen stroke draws on page 1', await until('window.__inked() > 50'), await evalJs('window.__inked()'));
await evalJs(`document.querySelector('.snv-tools [data-undo]').click(), true`);
t('Undo takes it away', await evalJs('window.__inked() === 0'));
await evalJs(`window.__pen('touch', [[0.2,0.3],[0.4,0.32],[0.6,0.34]]), true`);
t('a finger does not draw', await evalJs('window.__inked() === 0'));
await evalJs(`window.__pen('mouse', [[0.1,0.3],[0.3,0.32],[0.5,0.34]]), true`);
t('a mouse draws', await until('window.__inked() > 50'));

console.log('\neraser: area and object');
await evalJs(`(function(){
  window.__inkedIn = function (x0, x1) {
    var c = document.querySelector('.snv-page[data-page="1"] .snv-ink'); if (!c || !c.width) return 0;
    var a = Math.floor(x0 * c.width), b = Math.ceil(x1 * c.width);
    var d = c.getContext('2d').getImageData(a, 0, b - a, c.height).data, n = 0;
    for (var i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  };
  return true;
})()`);
const full = await evalJs('window.__inked()');
await evalJs(`document.querySelector('.snv-tools [data-tool="erase"]').click(), true`);
await evalJs(`document.querySelector('.snv-tools [data-eopts]').click(), true`);
t('the eraser options show Object and Area', await evalJs(`(function(){ var p = document.querySelector('.snv-pop'); return !!p && !!p.querySelector('[data-em="object"]') && !!p.querySelector('[data-em="area"]'); })()`));
await evalJs(`document.querySelector('.snv-pop [data-em="area"]').click(), true`);
t('Area offers five radii', await evalJs(`document.querySelectorAll('.snv-pop [data-r]').length === 5`));
await evalJs(`document.querySelector('.snv-pop [data-r="32"]').click(), true`);
t('the choice is kept on this device', await evalJs(`/^erase:\\d+:area:32:/.test(localStorage.getItem('sos_ink_tool') || '')`), await evalJs(`localStorage.getItem('sos_ink_tool')`));
await evalJs(`window.__pen('mouse', [[0.3,0.31],[0.3,0.33]]), true`);
const part = await evalJs('window.__inked()');
t('an area erase takes a bite out, the rest stays', part > 0 && part < full, [part, full]);
t('both sides of the bite are still inked', await evalJs('window.__inkedIn(0.12, 0.24) > 0 && window.__inkedIn(0.36, 0.48) > 0'));
t('and the middle is clear', await evalJs('window.__inkedIn(0.29, 0.31) === 0'));
await evalJs(`document.querySelector('.snv-tools [data-undo]').click(), true`);
t('Undo restores the whole stroke', await evalJs(`window.__inked() === ${full}`), await evalJs('window.__inked()'));
await evalJs(`document.querySelector('.snv-tools [data-eopts]').click(), true`);
await evalJs(`document.querySelector('.snv-pop [data-em="object"]').click(), true`);
await evalJs(`window.__pen('mouse', [[0.3,0.31],[0.3,0.33]]), true`);
t('the object eraser clears the whole stroke', await evalJs('window.__inked() === 0'));
await evalJs(`document.querySelector('.snv-tools [data-undo]').click(), true`);
t('Undo brings it back', await evalJs(`window.__inked() === ${full}`));

await evalJs(`document.querySelector('.snv-tools [data-mark]').click(), true`);
t('Bookmark page keeps page 1 on the file', await evalJs(`JSON.stringify(classes.find(function(x){return x.id==='nv1';}).modules[0].files[0].bookmarks) === '[1]'`));
t('the ribbon shows on page 1', await evalJs(`!!document.querySelector('.snv-page[data-page="1"] .snv-rib')`));
t('the button is filled', await evalJs(`document.querySelector('.snv-tools [data-mark]').classList.contains('filled')`));
t('the ribbon is red', await evalJs(`getComputedStyle(document.querySelector('.snv-page[data-page="1"] .snv-rib')).color === 'rgb(229, 72, 77)'`));

console.log('\npinch and double-tap');
const z0 = await evalJs(`(function(){ var w = document.querySelector('.snv-page[data-page="1"]'); return { w: w.getBoundingClientRect().width, c: w.querySelector('canvas').width }; })()`);
await evalJs(`(function(){
  var p = document.querySelector('.snv-pdf'), r = p.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + 200;
  window.__touch = function (type, pts) {
    var list = pts.map(function (q, i) { return new Touch({ identifier: i + 1, target: p, clientX: q[0], clientY: q[1] }); });
    p.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : list, targetTouches: [], changedTouches: list }));
  };
  window.__touch('touchstart', [[cx - 50, cy], [cx + 50, cy]]);
  window.__touch('touchmove', [[cx - 100, cy], [cx + 100, cy]]);
  return true;
})()`);
await W(80);
t('mid-pinch the pages scale with a transform, no reflow', await until(`(function(){ var p = document.querySelector('.snv-pdf'), b = p.querySelector('.snv-pages'); return b.style.transform !== '' && b.style.transform !== 'none' && !p.style.getPropertyValue('--z'); })()`));
await evalJs(`(function(){ var p = document.querySelector('.snv-pdf'), r = p.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + 200;
  window.__touch('touchend', [[cx - 100, cy], [cx + 100, cy]]); return true; })()`);
const z1 = await evalJs(`(function(){ var p = document.querySelector('.snv-pdf'); return { z: parseFloat(p.style.getPropertyValue('--z')), w: document.querySelector('.snv-page[data-page="1"]').getBoundingClientRect().width }; })()`);
t('a pinch from 100 to 200 zooms about 2x', Math.abs(z1.z - 2) < 0.05 && Math.abs(z1.w / z0.w - 2) < 0.1, [z0, z1]);
await W(600);
t('the page is drawn sharper, within the cap', await until(`(function(){ var c = document.querySelector('.snv-page[data-page="1"] canvas').width; return c > ${z0.c} && c <= 3072; })()`), await evalJs(`document.querySelector('.snv-page[data-page="1"] canvas').width`));
const zw0 = z1.z;
await evalJs(`(function(){ var p = document.querySelector('.snv-pdf'), r = p.getBoundingClientRect();
  p.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: r.left + r.width / 2, clientY: r.top + 200, bubbles: true, cancelable: true })); return true; })()`);
await W(300);
const zw1 = await evalJs(`(function(){ var p = document.querySelector('.snv-pdf'); return { z: parseFloat(p.style.getPropertyValue('--z')), tr: p.querySelector('.snv-pages').style.transform }; })()`);
t('ctrl+wheel zooms by e^0.5 and clears the transform', Math.abs(zw1.z - Math.min(4, zw0 * Math.exp(0.5))) < 0.05 && zw1.tr === '', [zw0, zw1]);
await evalJs(`document.querySelector('.snv-tools [data-tool="pen"]').click(), true`);
const tap = `(function(){ window.__touch('touchstart', [[300, 300]]); window.__touch('touchend', [[300, 300]]); return true; })()`;
await evalJs(tap); await evalJs(tap);
t('a finger double-tap leaves the pen on', await evalJs(`!!document.querySelector('[data-tool="pen"].on')`));
await evalJs(`(function(){ var p = document.querySelector('.snv-pdf'); p.scrollLeft = 0; p.scrollTop = 0; return true; })()`);
const n0 = await evalJs('window.__inked()');
const ptap = `(function(){ window.__pen('pen', [[0.1,0.05]]); window.__pen('pen', [[0.1,0.05]]); return true; })()`;
await evalJs(ptap);
t('two Pencil taps switch to the eraser and leave no ink', await evalJs(`!!document.querySelector('[data-tool="erase"].on') && window.__inked() === ${n0}`));
await evalJs(ptap);
t('and two more switch back to the pen', await evalJs(`!!document.querySelector('[data-tool="pen"].on') && window.__inked() === ${n0}`));
await evalJs(`document.querySelector('.snv-tools [data-marks]').click(), true`);
t('Bookmarks lists one row', await evalJs(`document.querySelectorAll('.snv-pop .snv-row').length === 1 && /Page 1/.test(document.querySelector('.snv-pop').textContent)`));
await evalJs(`document.querySelector('.snv-pop .snv-row').click(), true`);
t('a click closes the list', await evalJs(`!document.querySelector('.snv-pop')`));

await evalJs(`document.querySelector('.snv-tools [data-full]').click(), true`);
t('Full screen covers the window', await until(`(function(){
  var o = document.querySelector('.snv-sheet'), r = o.querySelector('.modal').getBoundingClientRect();
  return o.classList.contains('snv-full') && r.left <= 1 && r.top <= 1 && r.width >= innerWidth - 2 && r.height >= innerHeight - 2;
})()`), await evalJs(`(function(){ var m = document.querySelector('.snv-sheet .modal'), r = m.getBoundingClientRect(), cs = getComputedStyle(m);
  return [r.left, r.top, r.width, r.height, innerWidth, innerHeight, cs.transform, cs.position, cs.maxHeight, cs.height]; })()`));
t('the Videos fold in full screen', await evalJs(`!!document.querySelector('.snv-full .snv.folded')`));
await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true`);
t('Esc leaves full screen, the viewer stays', await until(`!document.querySelector('.snv-full') && !!document.querySelector('.snv-sheet .snv-pdf')`));
await evalJs(`document.querySelector('.snv-tools [data-full]').click(), true`);
await evalJs(`document.querySelector('.snv-tools [data-full]').click(), true`);
t('the button toggles it back', await evalJs(`!document.querySelector('.snv-full')`));

await evalJs(`document.querySelector('.snv-tools [data-tool="laser"]').click(), true`);
await evalJs(`(function(){
  var p = document.querySelector('.snv-pdf'), r = p.getBoundingClientRect();
  for (var i = 0; i < 6; i++) p.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, pointerType: 'mouse', clientX: r.left + 100 + i * 20, clientY: r.top + 100 }));
  return true;
})()`);
t('the laser runs while it moves', await evalJs(`document.querySelector('.snv-laser').dataset.live === '1'`));
await W(1200);
t('and stops by itself when it rests', await evalJs(`!document.querySelector('.snv-laser').dataset.live && document.querySelector('.snv-laser').width === 0`));
await evalJs(`document.querySelector('.snv-tools [data-tool="read"]').click(), true`);

await evalJs(`document.querySelector('.snv-sheet [data-close]').click(), true`);
t('closing frees the ink and laser canvases', await evalJs(`[].every.call(document.querySelectorAll('.snv-ink, .snv-laser'), function (c) { return c.width === 0; })`));
t('the ink was saved on this device once', await until('window.__ink.local === 1', 3000), await evalJs('JSON.stringify(window.__ink)'));
t('the saved ink is the mouse stroke', await evalJs(`(function(){ if (!window.__ink.json) return false; var o = JSON.parse(window.__ink.json); return o.v === 1 && o.pages['1'].length === 1 && o.pages['1'][0].t === 'pen'; })()`));
t('uploaded once on close, its pointer kept on the file', await until(`window.__ink.cloud === 1 && /_ink$/.test((classes.find(function(x){return x.id==='nv1';}).modules[0].files[0].ink || {}).id || '')`, 3000));
t('the ink comes back on the next open', await (async () => {
  await evalJs(`Array.from(document.querySelectorAll('#doc-list-nvD .doc-item')).find(function(r){ return /Notes Week 1/.test(r.textContent); }).click(), true`);
  return until('window.__inked && window.__inked() > 50', 15000);
})());

console.log('\nnarrow screen');
await evalJs(`document.querySelector('.snv-sheet [data-close]').click(), true`);
t('the viewer closes', await until('!document.querySelector(".snv-sheet")'));
await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 860, deviceScaleFactor: 1, mobile: true });
await evalJs(`Array.from(document.querySelectorAll('#doc-list-nvD .doc-item')).find(function(r){ return /Notes Week 1/.test(r.textContent); }).click(), true`);
t('on a phone the Videos fold above the PDF', await until('!!document.querySelector(".snv-sheet .snv.folded") && !!document.querySelector(".snv-sheet .snv-pdf canvas")', 15000));
await evalJs(`document.querySelector('.snv-title').click(), true`);
t('and open with a tap', await until('!document.querySelector(".snv.folded") && !!document.querySelector(".snv-concept")', 4000));
await evalJs(`document.querySelector('.snv-video').click(), true`);
t('playing on a phone', await until('!!document.querySelector(".snv-player iframe")'));
await evalJs(`document.querySelector('.snv-sheet [data-close]').click(), true`);
t('closing stops the video at once', await evalJs('!document.querySelector(".snv-player iframe")'));
await send('Emulation.clearDeviceMetricsOverride');

await evalJs(`(function(){
  try { closeModuleDetail(); } catch (e) {}
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'nv1') classes.splice(i, 1);
  localStorage.removeItem('studyos_ai_v1');
  return true;
})()`);

const errs = events.filter((e) => e.method === 'Runtime.exceptionThrown')
  .map((e) => (e.params.exceptionDetails && e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || '?')
  .filter((e) => !/firebase|firestore|net::|Failed to load|recaptcha|appCheck|installations|FirebaseError|gstatic|ERR_/i.test(e));
t('no uncaught exceptions', errs.length === 0, errs.slice(0, 5));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
