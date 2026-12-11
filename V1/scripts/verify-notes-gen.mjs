// "Generate notes" driven in the real app, with ORCA stubbed at fetch.
//
//   - a Documents module shows the bar, and no Slides / Break down buttons;
//   - ticking two PDFs and generating sends ONE ask with both as files;
//   - the notes become a real PDF in the module the files came from (the
//     default, even with a Notes module in the class), heading and table
//     intact, and it opens in StudyOS's viewer;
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
  // The seeded lecture PDFs have no bytes: stand in for them. The generated
  // PDF goes through the real file store.
  var realBlob = window._sosBridge.resolveBlob;
  window._sosBridge.resolveBlob = async function (f) { return /^ngf/.test(f && f.id) ? new Blob(['%PDF-1.4 test'], { type:'application/pdf' }) : realBlob(f); };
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
t('ORCA was asked', await until('window.__ngCalls.length >= 1', 10000), await evalJs('window.__ngCalls.length'));
const call = await evalJs(`(function(){
  var b = window.__ngCalls[0]; var u = b.messages.find(function(m){return m.role==='user';}).content;
  return { model: b.model, files: u.filter(function(p){return p.type==='file';}).map(function(p){return p.file.filename;}),
    text: u[0].text.slice(0, 80) };
})()`);
t('both PDFs went as files, to Claude in the browser', call.model === 'claude/free' && call.files.join() === 'Ch1.pdf,Ch2.pdf', call);
t('the prompt was filled in for the class', call.text.startsWith('Make detailed study notes for Computer Architecture.'), call.text);

t('the popup closes when the PDF is saved', await until('!document.querySelector(".sos-ai-sheet")', 20000));
const gen = await evalJs(`(function(){
  var d = classes.find(function(x){return x.id==='ng1';}).modules.find(function(m){return m.id==='ngD';});
  var f = d.files.filter(function(x){ return x.generated; });
  return f.map(function(x){ return { id: x.id, name: x.name, mime: x.mime, size: x.size, g: x.generated }; });
})()`);
t('one generated PDF, in the module the files came from', gen.length === 1 && gen[0].name === 'Notes Ch1 (+1).pdf' && gen[0].mime === 'application/pdf', gen);
t('it knows its sources and the prompt', gen[0] && /^notes_/.test(gen[0].g.key) && gen[0].g.sourceFiles.join() === 'Ch1.pdf,Ch2.pdf', gen[0] && gen[0].g);
t('it is listed with the other files', await until(`/Notes Ch1/.test(document.getElementById('doc-list-ngD').textContent)`));
const text = await evalJs(`(async function(){
  var d = classes.find(function(x){return x.id==='ng1';}).modules.find(function(m){return m.id==='ngD';});
  var f = d.files.find(function(x){ return x.generated; });
  var blob = await window._sosBridge.resolveBlob(f);
  var b64 = await new Promise(function(r){ var fr = new FileReader(); fr.onload = function(){ r(String(fr.result).split(',')[1]); }; fr.readAsDataURL(blob); });
  var head = new TextDecoder().decode(new Uint8Array(await blob.slice(0, 5).arrayBuffer()));
  return { head: head, text: await window.SOS.ai.pdfText(b64) };
})()`);
t('it is a real PDF', text.head === '%PDF-', text.head);
t('with the heading and the table as text', /Week 1 notes/.test(text.text) && /ALU/.test(text.text) && /does the maths/.test(text.text), text.text.slice(0, 300));
await evalJs(`Array.from(document.querySelectorAll('#doc-list-ngD .doc-item')).find(function(r){ return /Notes Ch1/.test(r.textContent); }).click(), true`);
t('a click opens it in StudyOS, with a Videos column', await until('!!document.querySelector(".snv-sheet .snv-pdf canvas") && !!document.querySelector(".snv-sheet .snv")', 15000));
await evalJs(`document.querySelector('.snv-sheet [data-close]').click(), true`);
t('and closes', await until('!document.querySelector(".snv-sheet")'));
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
