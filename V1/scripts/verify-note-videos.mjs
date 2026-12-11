// The Videos column, driven in the real app, with ORCA and the worker's
// YouTube search stubbed at fetch:
//
//   - a Notes module shows the notes and a Videos column beside them;
//   - with a note open, Find videos runs (2 AI asks, the searches) and keeps
//     the result on that note; each concept is a card titled with it;
//   - a click plays the video in the panel (YouTube's embedded player);
//   - the close button takes the player (and its iframe) away.
//
// Notebook's page list is stubbed (a headless profile cannot sign in to its
// store); Notebook's own tests cover storing a page's host data.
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

console.log('\nseed: a class with a Notes module, one open note, ORCA and search stubbed');
t('the videos panel code loaded', await until('!!window.sosNoteVideos && !!window.SOSNotes && !!window.Notebook', 15000));
await evalJs(`(function(){
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'nv1') classes.splice(i, 1);
  var cls = { id:'nv1', name:'Computer Architecture', code:'CS 3503', color:'#9dc0ee', modules:[
    { id:'nvN', name:'Lecture notes', type:'notes', files:[], prompts:[], notes:[] } ] };
  classes.push(cls);
  localStorage.setItem('studyos_ai_v1', JSON.stringify({ provider:'orca', keys:{ orca:'orca_sk_test' },
    baseUrl:{ orca:'https://orca.test/v1' }, orcaPick:'deepseek/free',
    orcaModels:{ detectedAt: Date.now(), list:[{ backend_key:'deepseek/free', display_name:'DeepSeek', provider_model_id:'deepseek-web', routable:true, why:'', browser:true }] } }));
  // The open note and its host data, in memory.
  window.__nvHost = { pg1: { generated: true } };
  window.__nvSaves = [];
  window.SOSNotes.pageHost = function (id) { return window.__nvHost[id] || null; };
  window.SOSNotes.setPageHost = function (id, patch) { window.__nvSaves.push({ id: id, patch: patch }); window.__nvHost[id] = Object.assign({}, window.__nvHost[id], patch); return Promise.resolve({ id: id }); };
  window.Notebook.current = function () { return Promise.resolve({ id: 'pg1', title: 'Week 1 notes' }); };
  window.Notebook.page = function () { return Promise.resolve({ id: 'pg1', title: 'Week 1 notes', text: 'Instruction pipelining splits execution into stages. Data, control and structural hazards; forwarding.' }); };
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
      var body = JSON.parse(init.body); window.__nvCalls.push(body.model);
      return JSON.stringify(body.messages).indexOf('key concepts') >= 0
        ? reply({ concepts:[{ concept:'Instruction pipelining', query:'cpu pipelining explained' }, { concept:'Pipeline hazards', query:'pipeline hazards lecture' }] })
        : reply({ picks:[{ concept:'Instruction pipelining', ids:['dQw4w9WgXcQ'] }, { concept:'Pipeline hazards', ids:['aqz-KE-bpKQ'] }] });
    }
    return real.apply(this, arguments);
  };
  openModuleDetail(cls, cls.modules[0]);
  return true;
})()`);

t('the notes sit in a wrapper with the Videos column', await until('!!document.querySelector("#module-detail-body .snv-wrap > .sos-nb-modal-host") && !!document.querySelector("#module-detail-body .snv-wrap > .snv")'));
const box = await evalJs(`(function(){
  var h = document.querySelector('#module-detail-body .sos-nb-modal-host').getBoundingClientRect();
  var v = document.querySelector('#module-detail-body .snv').getBoundingClientRect();
  return { hx: h.left, hw: h.width, hh: h.height, vx: v.left, vw: v.width, vh: v.height };
})()`);
t('the Videos column is beside the notes, on the right', box.vx >= box.hx + box.hw - 1 && box.vw > 300 && box.hw > 400, box);
t('as tall as the notes', Math.abs(box.vh - box.hh) < 4 && box.hh > 200, box);
t('it offers Find videos for the open note', await until('(document.querySelector(".snv [data-act] .snv-btn")||{}).textContent === "Find videos"'));

console.log('\nfind videos');
await evalJs(`document.querySelector('.snv [data-act] .snv-btn').click(), true`);
t('the videos are found and kept on the note', await until('window.__nvSaves.length === 1 && !!window.__nvSaves[0].patch.videos', 10000));
const calls = await evalJs('JSON.stringify(window.__nvCalls)');
t('two asks to the general pick and one search per concept', JSON.parse(calls).filter((c) => c === 'deepseek/free').length === 2
  && JSON.parse(calls).filter((c) => /yt\/search/.test(c)).length === 2, calls);
t('one card per concept, titled with it', await until(`(function(){
  var h = [].map.call(document.querySelectorAll('.snv-concept > h4'), function (x) { return x.textContent; });
  return h.join('|') === 'Instruction pipelining|Pipeline hazards';
})()`));
t('each card holds its video, title and channel', await evalJs(`(function(){
  var c = document.querySelectorAll('.snv-concept')[0];
  return !!c && c.firstElementChild.tagName === 'H4' && /Pipelining in CPUs/.test(c.textContent) && /Edu/.test(c.textContent) && /10:00/.test(c.textContent);
})()`));
t('the button now says Find again', await evalJs('(document.querySelector(".snv [data-act] .snv-btn")||{}).textContent === "Find again"'));

console.log('\nplay');
await evalJs(`document.querySelector('.snv-video').click(), true`);
t('a click plays it in the panel', await until('!!document.querySelector(".snv-player iframe")'));
const src = await evalJs('document.querySelector(".snv-player iframe").src');
t('YouTube\'s embedded player, with its controls', /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?/.test(src) && !/controls=0/.test(src), src);
t('fullscreen allowed', await evalJs('document.querySelector(".snv-player iframe").hasAttribute("allowfullscreen")'));
t('the playing video is marked', await evalJs('document.querySelector(".snv-video").classList.contains("on")'));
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

console.log('\nnarrow screen');
await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 860, deviceScaleFactor: 1, mobile: true });
await evalJs(`(function(){ var c = classes.find(function(x){return x.id==='nv1';}); openModuleDetail(c, c.modules[0]); return true; })()`);
t('on a phone the column folds under its heading', await until('!!document.querySelector(".snv.folded")'));
await evalJs(`document.querySelector('.snv-title').click(), true`);
t('and opens with a tap', await until('!document.querySelector(".snv.folded") && !!document.querySelector(".snv-concept")', 4000));
await send('Emulation.clearDeviceMetricsOverride');

await evalJs(`(function(){
  try { closeModuleDetail(); } catch (e) {}
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'nv1') classes.splice(i, 1);
  localStorage.removeItem('studyos_ai_v1');
  return true;
})()`);
t('closing the module removes the panel', await until('!document.querySelector(".snv")'));

const errs = events.filter((e) => e.method === 'Runtime.exceptionThrown')
  .map((e) => (e.params.exceptionDetails && e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || '?')
  .filter((e) => !/firebase|firestore|net::|Failed to load|recaptcha|appCheck|installations|FirebaseError|gstatic|ERR_/i.test(e));
t('no uncaught exceptions', errs.length === 0, errs.slice(0, 5));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
