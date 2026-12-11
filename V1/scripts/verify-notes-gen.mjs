// "Generate notes" driven in the real app, with ORCA stubbed at fetch.
//
//   - a Documents module shows the bar, and no Slides / Break down buttons;
//   - ticking two PDFs and generating sends ONE ask with both as files;
//   - the note is handed to Notebook for the module it came from (the
//     default, even with a Notes module in the class), table intact;
//   - the prompt typed the first time is saved in the class's prompts.
//
// Run with:  npm run verify:notes-gen     (after npm run build)
import { launch, connect } from './cdp.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { existsSync } from 'node:fs';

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

const NM = 'ngN' + Date.now();
console.log('\nseed: a class with two PDFs, a Notes module, ORCA stubbed');
await evalJs(`(function(){
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'ng1') classes.splice(i, 1);
  var cls = { id:'ng1', name:'Computer Architecture', code:'CS 3503', color:'#9dc0ee', modules:[
    { id:'ngD', name:'Lectures', type:'documents', files:[
      { id:'ngf1', fileId:'ngf1', name:'Ch1.pdf', size:10, mime:'application/pdf' },
      { id:'ngf2', fileId:'ngf2', name:'Ch2.pdf', size:10, mime:'application/pdf' },
      { id:'ngf3', fileId:'ngf3', name:'photo.png', size:10, mime:'image/png' } ], prompts:[], notes:[] },
    { id:'${NM}', name:'Lecture notes', type:'notes', files:[], prompts:[], notes:[] } ] };
  classes.push(cls);
  window._sosBridge.resolveBlob = async function () { return new Blob(['%PDF-1.4 test'], { type:'application/pdf' }); };
  localStorage.setItem('studyos_ai_v1', JSON.stringify({ provider:'orca', keys:{ orca:'orca_sk_test' },
    baseUrl:{ orca:'https://orca.test/v1' }, orcaPick:'auto',
    orcaModels:{ detectedAt: Date.now(), list:[{ backend_key:'claude/free', display_name:'Claude (browser)', provider_model_id:'claude-web', routable:true, why:'', browser:true }] } }));
  window.__ngCalls = [];
  var real = window.fetch;
  window.fetch = function (url, init) {
    if (String(url).indexOf('https://orca.test/v1/chat/completions') === 0) {
      window.__ngCalls.push(JSON.parse(init.body));
      var md = '\`\`\`\`markdown\\n# Week 1 notes\\n\\n| Term | Meaning |\\n|---|---|\\n| ALU | does the maths |\\n\`\`\`\`';
      return Promise.resolve(new Response(JSON.stringify({ model:'claude/free', choices:[{ message:{ content: md }, finish_reason:'stop' }] }), { status:200, headers:{ 'Content-Type':'application/json' } }));
    }
    return real.apply(this, arguments);
  };
  openModuleDetail(cls, cls.modules[0]);
  return true;
})()`);
t('the notes generator loaded', await until('!!(window.SOS && window.SOS.notesGen) && !!window.SOSNotes'));
// Notebook saves through Firestore, which a headless profile cannot sign in
// to (the save would never settle). Capture the page it is handed instead:
// Notebook's own tests cover storing it.
await evalJs(`(function(){
  window.__ngPut = [];
  window.__ngRealPut = window.SOSNotes.putGenerated;
  window.SOSNotes.putGenerated = function (folder, spec) { window.__ngPut.push({ folder: folder, spec: spec }); return Promise.resolve({ id: 'p1' }); };
  return true;
})()`);
// Re-open now that the module scripts are up (the first open may have raced them).
await evalJs(`(function(){ var c = classes.find(function(x){return x.id==='ng1';}); openModuleDetail(c, c.modules[0]); return true; })()`);
t('the bar is shown', await until('!!document.getElementById("sng-bar-ngD")'));

const rows = await evalJs(`(function(){
  return Array.from(document.querySelectorAll('#doc-list-ngD .doc-item')).map(function(r){
    return { checks: r.querySelectorAll('.sng-check').length, text: r.textContent };
  });
})()`);
t('no Slides or Break down button on any row', rows.length === 3 && rows.every((r) => !/Slides|Break down/.test(r.text)), rows);
t('PDFs get a checkbox, the image does not', rows[0].checks === 1 && rows[1].checks === 1 && rows[2].checks === 0, rows);
t('checkboxes stay hidden until ticking starts',
  await evalJs(`getComputedStyle(document.querySelector('#doc-list-ngD .sng-check')).display === 'none'`));

console.log('\npick two PDFs and generate');
await evalJs(`Array.from(document.querySelectorAll('#sng-bar-ngD button')).find(function(b){return b.textContent==='Generate notes';}).click()`);
t('ticking starts', await until(`document.getElementById('doc-list-ngD').classList.contains('sng-selecting')`));
await evalJs(`(function(){ var r = document.querySelectorAll('#doc-list-ngD .doc-item'); r[0].click(); r[1].click(); return true; })()`);
t('the bar counts two', await until(`/2 selected/.test(document.getElementById('sng-bar-ngD').textContent)`));
await evalJs(`document.querySelector('#sng-bar-ngD .sng-go').click()`);
t('the popup opens', await until('!!document.querySelector(".sos-ai-sheet #sng-text")'));
const sheet = await evalJs(`(function(){
  var s = document.querySelector('.sos-ai-sheet');
  return { files: s.querySelectorAll('.sng-file').length, prompt: s.querySelector('#sng-prompt').value,
    target: s.querySelector('#sng-target').value, title: s.querySelector('#sng-title').value,
    who: s.querySelector('.sng-who').textContent, save: !s.querySelector('[data-save]').hidden };
})()`);
t('it lists both files', sheet.files === 2, sheet);
t('no saved prompt yet: a new one, saved by default', sheet.prompt === '__new__' && sheet.save, sheet);
t('the note goes to the module it came from, not the class\'s Notes module', sheet.target === 'ngD', sheet);
t('a title is suggested', sheet.title === 'Notes: Ch1 (+1)', sheet);
t('it says Claude in the browser writes it', /Claude \(browser\) through ORCA/.test(sheet.who), sheet.who);

await evalJs(`(function(){
  var ta = document.querySelector('.sos-ai-sheet #sng-text');
  ta.value = 'Make detailed study notes for {{class}}.';
  ta.dispatchEvent(new Event('input', { bubbles:true }));
  document.querySelector('.sos-ai-sheet [data-go]').click();
  return true;
})()`);
t('ORCA was asked once', await until('window.__ngCalls.length === 1', 10000), await evalJs('window.__ngCalls.length'));
const call = await evalJs(`(function(){
  var b = window.__ngCalls[0]; var u = b.messages.find(function(m){return m.role==='user';}).content;
  return { model: b.model, files: u.filter(function(p){return p.type==='file';}).map(function(p){return p.file.filename;}),
    text: u[0].text.slice(0, 80) };
})()`);
t('both PDFs went as files, to Claude in the browser', call.model === 'claude/free' && call.files.join() === 'Ch1.pdf,Ch2.pdf', call);
t('the prompt was filled in for the class', call.text.startsWith('Make detailed study notes for Computer Architecture.'), call.text);

t('the popup closes when the note is saved', await until('!document.querySelector(".sos-ai-sheet")', 10000));
const put = await evalJs(`JSON.stringify(window.__ngPut || [])`).then(JSON.parse);
t('one page handed to Notebook, in the originating module', put.length === 1 && put[0].folder === 'ngD', put.map((p) => p.folder));
const spec = put[0] ? put[0].spec : {};
t('titled, with its heading and table', spec.title === 'Notes: Ch1 (+1)' && /<h1>Week 1 notes<\/h1>/.test(spec.html) && /<table>/.test(spec.html), spec);
t('its source is the set of files and the prompt', /^notes_/.test(spec.sourceId || '') && spec.meta && spec.meta.sourceFiles.join() === 'Ch1.pdf,Ch2.pdf', spec.meta);
const saved = await evalJs(`(function(){
  var c = classes.find(function(x){return x.id==='ng1';});
  var pm = c.modules.find(function(m){return m.type==='prompts';});
  var d = c.modules.find(function(m){return m.id==='ngD';});
  return { prompt: pm && pm.prompts[0] && pm.prompts[0].text, prefs: d.notesGen };
})()`);
t('the prompt was saved in the class', saved.prompt === 'Make detailed study notes for {{class}}.', saved);
t('the module remembers its prompt, not a destination', saved.prefs && !saved.prefs.targetId && !!saved.prefs.promptId, saved.prefs);

// Clean up what this run added.
await evalJs(`(function(){
  try { closeModuleDetail(); } catch (e) {}
  if (window.__ngRealPut) window.SOSNotes.putGenerated = window.__ngRealPut;
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'ng1') classes.splice(i, 1);
  localStorage.removeItem('studyos_ai_v1'); localStorage.removeItem('studyos_notes_prefs_v1');
  return true;
})()`);

const errs = events.filter((e) => e.method === 'Runtime.exceptionThrown')
  .map((e) => (e.params.exceptionDetails && e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || '?')
  .filter((e) => !/firebase|firestore|net::|Failed to load|recaptcha|appCheck|installations|FirebaseError|gstatic|ERR_/i.test(e));
t('no uncaught exceptions', errs.length === 0, errs.slice(0, 5));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
