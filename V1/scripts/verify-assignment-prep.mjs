// Assignment prep in the real app, with Firestore, the bridge and ORCA stubbed.
//
//   - a D2L task's popup shows "Prep ready" with its date and an Open prep button;
//   - the Prep popup shows the brief, and outlined Open folder, Check my draft,
//     Rebuild, Open in D2L and Close;
//   - Check my draft asks once and shows the check, with long code removed;
//   - closing the popup removes it and its listener;
//   - a new task's popup has no Prep line; off the PC a task without a prep
//     says it is made on the PC, with no button.
//
// Run with:  npm run verify:assignment-prep     (after npm run build)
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

console.log('\nseed: a class, a D2L task with a prep, everything outside the page stubbed');
t('the prep module loaded', await until('typeof window.sosDecorateTaskModal === "function" && !!window.sosAssignPrep'));
await evalJs(`(function(){
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'apc1') classes.splice(i, 1);
  for (var j = tasks.length - 1; j >= 0; j--) if (/^apt/.test(tasks[j].id)) tasks.splice(j, 1);
  classes.push({ id:'apc1', name:'Data Structures', code:'CS 3305', color:'#9dc0ee', modules:[] });
  var due = new Date(Date.now() + 3 * 864e5);
  var pad = function(n){ return String(n).padStart(2,'0'); };
  var ymd = due.getFullYear() + '-' + pad(due.getMonth()+1) + '-' + pad(due.getDate());
  tasks.push({ id:'apt1', name:'Lab 3: BST', classId:'apc1', dueDate: ymd, done:false, priority:'medium', type:'hw',
    _d2l:{ k:'k1', at: Date.now(), o:'db100', ou:'4034534' } });
  tasks.push({ id:'apt2', name:'Lab 4: Heaps', classId:'apc1', dueDate: ymd, done:false, priority:'medium', type:'hw',
    _d2l:{ k:'k2', at: Date.now(), o:'db101', ou:'4034534' } });
  var brief = '## What is asked\\nBuild a binary search tree.\\n## Hand in\\n- BST.java\\n## Checklist\\n- [ ] insert works\\n- [ ] delete works\\n' +
    '## Read first\\n- Lecture 9 Trees.pdf\\n## Plan\\nEstimate: 6 hours\\n## Ask the professor\\n- Is recursion required?';
  window.__apDoc = { v:1, seen:{}, at: Date.now(), items: { '4034534_db100': {
    key:'4034534_db100', ou:'4034534', id:'db100', tool:'assignment', title:'Lab 3: BST', classId:'apc1', taskId:'apt1',
    due: due.toISOString(), points: 20, hash:'h1', submitted:false, sources:[],
    url:'https://kennesaw.view.usg.edu/d2l/lms/dropbox/user/folder_submit_files.d2l?db=100&ou=4034534',
    folder:'C:\\\\Users\\\\x\\\\Documents\\\\StudyOS\\\\Data Structures\\\\Lab 3 BST',
    prep:{ hash:'h1', at: Date.now() - 2 * 3600e3, md: brief, checklist:['insert works','delete works'], stale:'', files:['Lab 3 directions.pdf'], servedBy:'Claude' } } } };
  window.__apWrites = 0;
  window._fbLoadAssignPrep = async function(){ return JSON.parse(JSON.stringify(window.__apDoc)); };
  window._fbSaveAssignPrep = async function(d){ window.__apWrites++; window.__apDoc = JSON.parse(JSON.stringify(d)); return true; };
  window.__apCalls = [];
  window.__apOn = true;
  window.sosD2LBridge = { on: function(){ return window.__apOn; }, host: function(){ return 'kennesaw.view.usg.edu'; },
    mappedOus: function(){ return []; }, titleKey: function(s){ return String(s||'').toLowerCase(); },
    map: function(){ return { courses:{ ou4034534:{ enabled:true, classId:'apc1' } }, files:{} }; },
    take: async function(){ return null; },
    call: async function(path, body){ window.__apCalls.push(path);
      if (path === '/api/assign/draft') return { ok:true, files:[{ name:'BST.java', text:'class BST { void insert(int k) {} }' }] };
      if (path === '/api/assign/open') return { ok:true };
      return { ok:false, error:'stubbed' }; } };
  localStorage.setItem('studyos_ai_v1', JSON.stringify({ provider:'orca', keys:{ orca:'orca_sk_test' },
    baseUrl:{ orca:'https://orca.test/v1' }, orcaPick:'auto',
    orcaModels:{ detectedAt: Date.now(), list:[{ backend_key:'claude/free', display_name:'Claude (browser)', provider_model_id:'claude-web', routable:true, why:'', browser:true }] } }));
  window.__apAsks = 0;
  var real = window.fetch;
  window.fetch = function (url, init) {
    if (String(url).indexOf('https://orca.test/v1/chat/completions') === 0) {
      window.__apAsks++;
      var md = '\`\`\`\`markdown\\n## Checklist\\n- **Met** insert works\\n- **Missing** delete works: no delete method yet\\n' +
        '\`\`\`java\\nvoid delete(int k) {\\n  // all of it\\n  return;\\n}\\n\`\`\`\\n## Before you submit\\n- Write delete.\\n\`\`\`\`';
      return Promise.resolve(new Response(JSON.stringify({ model:'claude/free', choices:[{ message:{ content: md }, finish_reason:'stop' }] }), { status:200, headers:{ 'Content-Type':'application/json' } }));
    }
    return real.apply(this, arguments);
  };
  // Count the popup's listener, to see it go on close.
  window.__apL = 0;
  var add = window.addEventListener, rem = window.removeEventListener;
  window.addEventListener = function(ty){ if (ty === 'sos-aprep-updated') window.__apL++; return add.apply(this, arguments); };
  window.removeEventListener = function(ty){ if (ty === 'sos-aprep-updated') window.__apL--; return rem.apply(this, arguments); };
  return true;
})()`);

console.log('\nthe line in the task popup');
await evalJs('openEditTask("apt1"), true');
t('shows Prep ready with when it was written', await until('/Prep ready/.test((document.getElementById("aprep-row")||{}).textContent||"") && /2h ago/.test(document.getElementById("aprep-row").textContent)'),
  await evalJs('(document.getElementById("aprep-row")||{}).textContent'));
t('it sits at the top of the popup', await evalJs('document.querySelector("#modal-add-task .modal-scroll-body").firstElementChild.id === "aprep-row"'));
t('with an outlined Open prep button', await evalJs(`(function(){ var b = document.querySelector('#aprep-row button');
  return !!b && /Open prep/.test(b.textContent) && b.classList.contains('btn') && getComputedStyle(b).borderStyle !== 'none'; })()`));

console.log('\nthe Prep popup');
await evalJs(`document.querySelector('#aprep-row button').click(), true`);
t('opens with the brief', await until('!!document.querySelector(".sos-ai-sheet .aprep-card") && /binary search tree/.test(document.querySelector(".sos-ai-sheet .aprep-card").textContent)'));
const pop = await evalJs(`(function(){ var s = document.querySelector('.sos-ai-sheet');
  return { title: s.querySelector('.modal-title').textContent, meta: s.querySelector('.aprep-meta').textContent,
    btns: Array.from(s.querySelectorAll('.aprep-foot button')).map(function(b){ return b.textContent + (b.disabled ? ' (off)' : ''); }),
    outlined: Array.from(s.querySelectorAll('.aprep-foot button')).every(function(b){ return b.classList.contains('btn') && getComputedStyle(b).borderStyle !== 'none'; }),
    boxes: /\\[ \\]/.test(s.querySelector('.aprep-card').textContent), heads: s.querySelectorAll('.aprep-card h3, .aprep-card h4').length }; })()`);
t('titled with the task', pop.title === 'Lab 3: BST', pop.title);
t('the due date reads like a sentence', /Due \w+day, \w+ \d+, \d+:\d\d [AP]M, in \d+d/.test(pop.meta) && /20 points/.test(pop.meta) && /Not submitted/.test(pop.meta), pop.meta);
t('its buttons', JSON.stringify(pop.btns) === JSON.stringify(['Open folder', 'Check my draft', 'Rebuild', 'Open in D2L', 'Close']), pop.btns);
t('all outlined', pop.outlined);
t('the checklist has no [ ] boxes, the sections are headings', !pop.boxes && pop.heads >= 5, pop);
t('one listener while open', await evalJs('window.__apL') === 1);

console.log('\ncheck my draft');
await evalJs(`Array.from(document.querySelectorAll('.sos-ai-sheet .aprep-foot button')).find(function(b){ return b.textContent === 'Check my draft'; }).click(), true`);
t('the check shows', await until('/Draft check/.test(document.querySelector(".sos-ai-sheet").textContent) && document.querySelectorAll(".sos-ai-sheet .aprep-card").length === 2', 15000),
  await evalJs('document.querySelector(".sos-ai-sheet .aprep").textContent.slice(0, 400)'));
const chk = await evalJs(`(function(){ var c = document.querySelectorAll('.sos-ai-sheet .aprep-card')[1]; return { text: c.textContent }; })()`);
t('one ask', await evalJs('window.__apAsks') === 1);
t('it read the folder through the bridge', (await evalJs('window.__apCalls')).includes('/api/assign/draft'));
t('the long code block was removed', !/all of it/.test(chk.text) && /Code removed/.test(chk.text), chk.text);
t('Met and Missing are there', /Met/.test(chk.text) && /Missing/.test(chk.text));
t('it was saved', await evalJs('window.__apWrites') >= 1 && await evalJs('!!window.__apDoc.items["4034534_db100"].check'));

console.log('\nclosing');
await evalJs(`Array.from(document.querySelectorAll('.sos-ai-sheet .aprep-foot button')).find(function(b){ return b.textContent === 'Close'; }).click(), true`);
t('the popup goes', await until('!document.querySelector(".sos-ai-sheet")'));
t('and its listener', await evalJs('window.__apL') === 0, await evalJs('window.__apL'));

console.log('\nother tasks');
await evalJs('openAddTaskGlobal(), true');
t('a new task has no Prep line', await until('!document.getElementById("aprep-row")'));
await evalJs('window.__apOn = false; openEditTask("apt2"), true');
t('off the PC, no prep: it says it is made on the PC', await until('/made by itself on your PC/.test((document.getElementById("aprep-row")||{}).textContent||"")'));
t('with no button', await evalJs('!document.querySelector("#aprep-row button")'));
await evalJs('window.__apOn = true; openEditTask("apt2"), true');
t('on the PC: a Make prep now button', await until('/Make prep now/.test((document.querySelector("#aprep-row button")||{}).textContent||"")'));

// Clean up what this run added.
await evalJs(`(function(){
  try { _sosClose('modal-add-task'); } catch (e) {}
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'apc1') classes.splice(i, 1);
  for (var j = tasks.length - 1; j >= 0; j--) if (/^apt/.test(tasks[j].id)) tasks.splice(j, 1);
  localStorage.removeItem('studyos_ai_v1');
  return true;
})()`);

const errs = events.filter((e) => e.method === 'Runtime.exceptionThrown')
  .map((e) => (e.params.exceptionDetails && e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || '?')
  .filter((e) => !/firebase|firestore|net::|Failed to load|recaptcha|appCheck|installations|FirebaseError|gstatic|ERR_/i.test(e));
t('no uncaught exceptions', errs.length === 0, errs.slice(0, 5));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
