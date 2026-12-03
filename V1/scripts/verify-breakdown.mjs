// Drives the topic breakdown in a real browser: the document row, the start
// sheet, the topics under the document, the lesson reader, its flashcards,
// and the AI settings view.
//
// The cases that earn their place:
//
//   "a lesson can never run script"
//       Lessons are model output. The unit test proves md.js escapes; this
//       proves the READER never bypasses it — an onerror payload in a lesson
//       must not fire in the real DOM.
//
//   "the flashcards reach the review"
//       The whole point of the last screen. "Review these now" must open a
//       review of THIS topic's cards, not every card in the class.
//
//   "nothing leaves the test"
//       The AI provider is stubbed in-page, the bridge is blocked by cdp.mjs,
//       and every Firestore save is stubbed before the fixture exists — an
//       earlier suite wrote its fixture to the live database, where it piled
//       up across runs (see verify-pipeline.mjs).
//
// Run:  node scripts/verify-breakdown.mjs      (after npm run build)
import { launch, connect } from './cdp.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { existsSync } from 'node:fs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist/studyos/index.html');
if (!existsSync(dist)) { console.error('Build first:  npm run build'); process.exit(2); }
const PAGE = 'file:///' + dist.split(String.fromCharCode(92)).join('/');

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 400))); }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await launch();
} catch (e) {
  if (e.code === 'NO_BROWSER') { console.log('SKIP: ' + e.message); process.exit(0); }
  throw e;
}
const { send, evalJs, events } = await connect();
await send('Runtime.enable');
await send('Page.enable');

// The provider, stubbed before any app script runs. Answers by what the
// prompt asks for; records every request.
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `
    try {
      Object.keys(localStorage).filter(k => k.indexOf('studyos_cards_') === 0 || k === 'studyos_ai_v1')
        .forEach(k => localStorage.removeItem(k));
      localStorage.setItem('studyos_ai_v1', JSON.stringify({
        provider: 'openai', keys: { openai: 'sk-test' }, models: { openai: 'test-model' },
        baseUrl: { openai: 'https://ai.test/v1' } }));
    } catch (e) {}
    window.__sosNoExplainers = true;      // the explainer maker is started by its own test, below
    window.__aiCalls = [];
    const TOPICS = { topics: [
      { title: 'Candidate keys', summary: 'What makes a key minimal.', style: 'definitions', key_points: ['superkey', 'candidate key'], pages: '1-3' },
      { title: 'Inner joins', summary: 'Matching rows across tables.', style: 'procedure', key_points: ['join condition'], pages: '4-6' },
    ] };
    const LESSON1 = {
      blocks: [
        { kind: 'read', title: 'Keys', markdown: 'A **superkey** identifies a row. <img src=x onerror="window.__pwned=1"> <script>window.__pwned=2</script>', steps: [], questions: [], points: [] },
        { kind: 'steps', title: 'Finding a candidate key', markdown: '', questions: [], points: [],
          steps: [{ title: 'List the attributes', body: 'Write every column.' }, { title: 'Remove extras', body: 'Drop any attribute not needed.' }] },
        { kind: 'check', title: 'Check yourself', markdown: '', steps: [], points: [], questions: [
          { q: 'A minimal superkey is a…', choices: ['Foreign key', 'Candidate key', 'Composite key'], answer: 'Candidate key', explanation: 'Minimal by definition.' },
          { q: 'Can a superkey have extra attributes?', choices: ['Yes', 'No'], answer: 'Yes', explanation: 'Only candidate keys are minimal.' } ] },
        { kind: 'recap', title: 'Recap', markdown: '', steps: [], questions: [], points: ['Candidate keys are minimal superkeys.'] },
      ],
      flashcards: [
        { front: 'What is a superkey?', back: 'Any set of attributes that identifies a row.' },
        { front: 'What is a candidate key?', back: 'A minimal superkey.' },
        { front: 'Is every candidate key a superkey?', back: 'Yes.' },
      ] };
    const LESSON2 = {
      blocks: [{ kind: 'read', title: 'Joins', markdown: 'An inner join keeps matching rows.', steps: [], questions: [], points: [] }],
      flashcards: [{ front: 'What does an inner join keep?', back: 'Only rows that match.' }] };
    const realFetch = window.fetch;
    window.fetch = async (url, init) => {
      const u = String(url);
      if (u.indexOf('https://ai.test/') === 0) {
        const body = JSON.parse((init && init.body) || '{}');
        window.__aiCalls.push(body);
        const text = body.messages.find(m => m.role === 'user').content.map(p => p.text || '').join('');
        const out = /Break it into the TOPICS/.test(text) ? TOPICS : /title: Candidate keys/.test(text) ? LESSON1 : LESSON2;
        await new Promise(r => setTimeout(r, 150));
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }] }), { status: 200 });
      }
      return realFetch(url, init);
    };
  `,
});

await send('Page.navigate', { url: PAGE });
await wait(5000);

console.log('\nmodules loaded');
t('breakdown module', await evalJs('typeof (window.SOS && window.SOS.breakdown) === "object"'));
t('lesson reader', await evalJs('typeof (window.SOS && window.SOS.lessonUi) === "object"'));
t('row hook', await evalJs('typeof window.sosDecorateDocRow === "function"'));
t('AI nav entry', await evalJs('!!document.getElementById("nav-ai") && !!document.getElementById("sos-bn-ai")'));
t('the engagement upgrade is gone', await evalJs('!document.getElementById("nav-practice") && !document.getElementById("view-practice") && !window.sosStartNow'));

// ── Isolate, then seed ─────────────────────────────────────────────────────
const FID = 'bdf' + Date.now();
const seeded = await evalJs(`(function(){
  window._fbSaveStudyOs = function(){};
  window._fbSaveDoc = function(path, payload){ (window.__docSaves = window.__docSaves || []).push({ path: path, json: JSON.stringify(payload) }); };
  window._fbLoadDoc = async function(){ return {}; };
  window._fbSaveCards = function(){};
  // The stubbed provider answers v1 lessons: these cases pin the v1 writer. v2 is seeded below.
  window.SOS.breakdown.setLessonFormat('v1');
  window._sosBridge.resolveBlob = async function(){ return new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }); };
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'bd1') classes.splice(i, 1);
  var cls = { id:'bd1', name:'Database Processing', code:'CS 3410', color:'#9dc0ee', modules:[] };
  cls.modules.push({ id:'bdm1', name:'Lectures', type:'documents', prompts:[], notes:[], files:[
    { id:'${FID}', name:'Ch 2 Keys.pdf', size: 12, mime:'application/pdf', fileId:'${FID}' },
    { id:'${FID}x', name:'Ch 2.pptx', size: 12, mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation', fileId:'${FID}x' },
    { id:'${FID}w', name:'Week 3 notes.docx', size: 12, mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fileId:'${FID}w' },
  ]});
  cls.modules.push({ id:'bdp1', name:'Breakdown prompts', type:'prompts', files:[], notes:[],
    prompts:[{ id:'pp1', text:'Explain it like I am new to {{course_code}}.' }] });
  classes.push(cls);
  return window._sosBridge.revealModule('bd1', 'bdm1');
})()`);
t('seeded a class and opened its module', seeded === true, seeded);
await wait(700);

console.log('\nthe document row');
const rows = await evalJs(`(function(){
  var btns = Array.from(document.querySelectorAll('[data-act="breakdown"]'));
  return { n: btns.length, label: btns[0] && btns[0].textContent, file: btns[0] && btns[0].dataset.bdFile,
           file2: btns[1] && btns[1].dataset.bdFile, label2: btns[1] && btns[1].textContent,
           slides: document.querySelectorAll('[data-act="slides"]').length };
})()`);
t('a Break down button on the PDF', rows.n === 3 && rows.label === 'Break down' && rows.file === FID, rows);
t('...and on the .pptx', rows.file2 === FID + 'x' && rows.label2 === 'Break down', rows);
t('...and on the .docx', await evalJs(`(document.querySelector('[data-bd-file="${FID}w"]')||{}).textContent === 'Break down'`));

await evalJs(`document.querySelector('[data-bd-file="${FID}w"]').click(); true;`);
await wait(500);
const wordSheet = await evalJs(`(function(){
  var el = document.querySelector('.sos-ai-sheet.open');
  var txt = el ? el.textContent : '';
  var c = el && Array.from(el.querySelectorAll('button')).find(b => b.textContent === 'Cancel');
  if (c) c.click();
  return txt;
})()`);
t('the .docx start sheet says Word converts it first', /Word on this PC/.test(wordSheet || '') && !/PowerPoint on this PC/.test(wordSheet || ''), (wordSheet || '').slice(0, 300));
await wait(400);

await evalJs(`document.querySelector('[data-bd-file="${FID}x"]').click(); true;`);
await wait(500);
const slidesSheet = await evalJs(`(function(){
  var el = document.querySelector('.sos-ai-sheet.open');
  var txt = el ? el.textContent : '';
  var c = el && Array.from(el.querySelectorAll('button')).find(b => b.textContent === 'Cancel');
  if (c) c.click();
  return txt;
})()`);
t('the .pptx start sheet says PowerPoint converts it first', /PowerPoint on this PC/.test(slidesSheet || ''), (slidesSheet || '').slice(0, 300));
await wait(400);

await evalJs(`document.querySelector('[data-act="breakdown"]').click(); true;`);
await wait(500);
const sheet = await evalJs(`(function(){
  var el = document.querySelector('.sos-ai-sheet.open');
  return el ? { text: el.textContent, go: !!el.querySelector('#sos-bd-go') } : null;
})()`);
t('the start sheet names the provider and model', sheet && /OpenAI-compatible/.test(sheet.text) && /test-model/.test(sheet.text), sheet && sheet.text.slice(0, 300));
t('...and what it will cost', sheet && /1 \+ one per topic/.test(sheet.text));

console.log('\nher prompt');
const picked = await evalJs(`(function(){
  var el = document.querySelector('.sos-ai-sheet.open');
  var mod = el.querySelector('#sos-bd-pmod'), ta = el.querySelector('#sos-bd-text');
  var opts = Array.from(mod.options).map(o => o.textContent);
  mod.value = 'bdp1'; mod.dispatchEvent(new Event('change'));
  var pre = ta.value;
  ta.value = pre + ' Focus on keys.'; ta.dispatchEvent(new Event('input'));
  var edited = el.querySelector('#sos-bd-edited').textContent;
  var vars = el.querySelector('#sos-bd-vars').textContent;
  el.querySelector('#sos-bd-save').click();
  var after = classes.find(c => c.id === 'bd1').modules.find(m => m.id === 'bdp1').prompts;
  return { opts, pre, edited, vars, saved: after.length, last: after[after.length - 1].text,
           selected: el.querySelector('#sos-bd-prompt').value === after[after.length - 1].id };
})()`);
t('the picker lists the class\'s prompts modules', picked.opts.some((o) => /Breakdown prompts \(1\)/.test(o)) && /None/.test(picked.opts[0]), picked.opts);
t('choosing a prompt fills the editable box', picked.pre === 'Explain it like I am new to {{course_code}}.', picked.pre);
t('editing it marks it edited for this document', /edited/.test(picked.edited), picked);
t('its variables are shown, resolved', /course_code/.test(picked.vars) && !/no value/.test(picked.vars), picked.vars);
t('"Save as a new prompt" adds it to the module and selects it',
  picked.saved === 2 && picked.last === 'Explain it like I am new to {{course_code}}. Focus on keys.' && picked.selected, picked);
await evalJs(`document.querySelector('#sos-bd-go').click(); true;`);
await wait(3000);
const mine = await evalJs(`window.__aiCalls.map(b => b.messages.find(m=>m.role==='user').content.map(p=>p.text||'').join('').includes('Explain it like I am new to CS 3410. Focus on keys.'))`);
t('every ask carried her prompt, variables filled', mine.length === 3 && mine.every(Boolean), mine);

console.log('\nthe breakdown');
const calls = await evalJs('window.__aiCalls.map(b => ({ file: b.messages.find(m=>m.role==="user").content.some(p=>p.type==="file"), fmt: b.response_format && b.response_format.type }))');
t('1 topics call + 1 lesson per topic', calls.length === 3, calls);
t('every call carries the PDF', calls.every((c) => c.file), calls);
t('every call asks for the JSON schema', calls.every((c) => c.fmt === 'json_schema'), calls);
const panel = await evalJs(`(function(){
  var p = document.querySelector('[data-bd-panel="${FID}"]');
  var b = document.querySelector('[data-act="breakdown"]');
  return { hidden: p && p.hidden, rows: p ? p.querySelectorAll('.bd-row').length : 0,
           titles: p ? Array.from(p.querySelectorAll('.bd-title')).map(e => e.textContent) : [],
           boxes: p ? Array.from(p.querySelectorAll('.bd-row')).map(r => Array.from(r.querySelectorAll('.bd-box:not(.bd-sugg)')).map(e => e.textContent.trim()).join('+')) : [],
           counts: p ? /\\d+ cards?/.test(p.textContent) : null,
           label: b && b.textContent, status: p && (p.querySelector('.bd-status')||{}).textContent };
})()`);
t('the topics appear under the document', panel.hidden === false && panel.rows === 2, panel);
t('in the document\'s order', panel.titles.join('|') === 'Candidate keys|Inner joins', panel.titles);
t('each topic shows Lesson, Watch and Flashcards boxes', panel.boxes.join('|') === 'Lesson+Watch+Flashcards|Lesson+Watch+Flashcards', panel.boxes);
t('...and no card counts', panel.counts === false, panel);
const topicStudy = await evalJs(`(async () => {
  const w = (ms) => new Promise(r => setTimeout(r, ms));
  const D = window.SOS.deck;
  const scheds = () => JSON.stringify(D.byNotePrefix('bd1', 'topic_${FID}_').map(c => c.sched || null));
  const open = async () => {
    document.querySelector('[data-bd-panel="${FID}"] [data-cards]').click();
    await w(300);
    const n = document.querySelector('.sos-review [data-count]');
    const out = { open: !!document.querySelector('.sos-review'), count: n && n.textContent,
                  mode: (document.querySelector('.sos-review-mode') || {}).textContent || '' };
    window.SOS.review.closeReview();
    await w(100);
    return out;
  };
  const first = await open();
  // Nothing left for today (the new-card cap is spent): it still opens, as cram.
  localStorage.setItem('studyos_cards_settings_v1', JSON.stringify({ newPerDay: 0 }));
  const before = scheds();
  const again = await open();
  const after = scheds();
  localStorage.removeItem('studyos_cards_settings_v1');
  return { first, again, schedKept: before === after };
})()`);
t('the Flashcards box opens the topic\'s cards even before the lesson is read', topicStudy.first.open && /\/ 2$/.test(topicStudy.first.count || ''), topicStudy.first);
t('...and with nothing to study today it still opens them, as cram', topicStudy.again.open && /Cram/.test(topicStudy.again.mode) && /\/ 2$/.test(topicStudy.again.count || ''), topicStudy.again);
t('...which leaves the schedule alone', topicStudy.schedKept, topicStudy);

console.log('\nthe Important pile');
const imp = await evalJs(`(async () => {
  const w = (ms) => new Promise(r => setTimeout(r, ms));
  const D = window.SOS.deck;
  const panel = () => document.querySelector('[data-bd-panel="${FID}"]');
  const q = (s) => document.querySelector('.sos-review ' + s);
  const flagged = () => D.byNotePrefix('bd1', 'topic_${FID}_').filter(c => c.important).map(c => c.id);
  const saved = JSON.parse(JSON.stringify(D.byNotePrefix('bd1', 'topic_${FID}_')));
  const out = { before: !!panel().querySelector('[data-important]') };
  // Nothing left today, so the topic box opens as cram: Forgot the first card.
  localStorage.setItem('studyos_cards_settings_v1', JSON.stringify({ newPerDay: 0 }));
  panel().querySelector('[data-cards]').click();
  await w(250);
  q('[data-face]').click(); await w(50);
  q('[data-a="forgot"]').click(); await w(50);
  out.afterForgot = flagged().length;
  q('[data-act="undo"]').click(); await w(50);
  out.afterUndo = flagged().length;
  q('[data-face]').click(); await w(50);
  q('[data-a="forgot"]').click(); await w(50);
  window.SOS.review.closeReview();
  localStorage.removeItem('studyos_cards_settings_v1');
  await w(600);
  const btn = panel().querySelector('[data-important]');
  out.button = btn && btn.textContent.trim();
  out.title = btn && btn.title;
  const id = flagged()[0];
  const sched = JSON.stringify(D.get(id).sched || null);
  btn.click();
  await w(250);
  out.mode = (q('.sos-review-mode') || {}).textContent;
  out.count = (q('[data-count]') || {}).textContent;
  q('[data-face]').click(); await w(50);
  q('[data-a="remembered"]').click(); await w(100);
  out.recap = (q('h2') || {}).textContent;
  out.left = flagged().length;
  out.graded = JSON.stringify(D.get(id).sched || null) !== sched;
  window.SOS.review.closeReview();
  await w(600);
  out.after = !!panel().querySelector('[data-important]');
  // The lesson checks below expect these cards never reviewed.
  saved.forEach((c) => D.restoreCard(c));
  return out;
})()`);
t('no Important button until a card is forgotten', imp.before === false, imp);
t('Forgot puts the card in the pile', imp.afterForgot === 1, imp);
t('...and undo takes it out again', imp.afterUndo === 0, imp);
t('the document then shows ★ Important', imp.button === '★ Important' && /1 card you forgot/.test(imp.title || ''), imp);
t('it reviews the pile, labelled Important', imp.mode === 'Important' && imp.count === '1 / 1', imp);
t('Remembered there takes the card out of the pile', imp.left === 0 && imp.recap === 'Important — done', imp);
t('...and is graded for real, like any review', imp.graded, imp);
t('with the pile empty the button goes away', imp.after === false, imp);
t('the row button now reads Topics · 2', panel.label === 'Topics · 2', panel.label);
t('the status line names the prompt used', /prompt: Explain it like I am new/.test(panel.status || ''), panel.status);
t('...and offers a redo with another one', await evalJs(`!!document.querySelector('[data-bd-panel="${FID}"] [data-redo]')`));
t('the cards joined the review deck', (await evalJs(`window.SOS.deck.byNotePrefix('bd1','topic_${FID}_').length`)) === 3);
t('the breakdown synced to its own doc', await evalJs(`(window.__docSaves||[]).some(s => s.path === 'studyos_topics/${FID}')`));
t('the file carries its summary', await evalJs(`(function(){
  var f = classes.find(c=>c.id==='bd1').modules[0].files.find(x=>x.id==='${FID}');
  return !!(f.study && f.study.total === 2 && f.study.done === 2 && f.study.status === 'ready');
})()`));

console.log('\nthe lesson reader');
await evalJs(`document.querySelector('[data-bd-panel="${FID}"] .bd-row').click(); true;`);
await wait(600);
const warm = await evalJs(`(function(){
  var r = document.getElementById('sos-lesson-root');
  return { count: (r.querySelector('.sl-count span')||{}).textContent, label: (r.querySelectorAll('.sl-count span')[1]||{}).textContent,
           qs: r.querySelectorAll('.sl-q').length, next: (r.querySelector('[data-next]')||{}).textContent };
})()`);
t('a first open starts with a warm-up: two of the lesson\'s questions, before it', warm.count === '1 of 6' && /Warm up/.test(warm.label) && warm.qs === 2, warm);
t('...which can be skipped', /Skip/.test(warm.next), warm.next);
await evalJs(`document.querySelector('#sos-lesson-root [data-next]').click(); true;`);
await wait(200);
const l1 = await evalJs(`(function(){
  var v = document.getElementById('view-lesson');
  var r = document.getElementById('sos-lesson-root');
  return { active: v.classList.contains('active'), title: (r.querySelector('.sl-title')||{}).textContent,
           count: (r.querySelector('.sl-count span')||{}).textContent, strong: !!r.querySelector('.sl-prose strong'),
           img: r.querySelectorAll('.sl-prose img').length, script: r.querySelectorAll('.sl-prose script').length,
           crumb: (r.querySelector('.sl-crumb')||{}).textContent };
})()`);
t('opens in the full-page reader', l1.active && l1.title === 'Candidate keys', l1);
t('then the lesson: six screens (warm-up + 4 blocks + key cards)', l1.count === '2 of 6', l1.count);
t('says where it is: class and topic N of M', /CS 3410/.test(l1.crumb) && /Topic 1 of 2/.test(l1.crumb), l1.crumb);
t('markdown renders', l1.strong, l1);
await wait(300);
t('an onerror payload in a lesson never runs', (await evalJs('window.__pwned === undefined')) && l1.img === 0 && l1.script === 0, l1);

// Full screen: the button hides the shell; F toggles it back.
const fullState = `(function(){ var s = document.getElementById('study-root');
  return { on: s.classList.contains('sl-full'), sidebar: getComputedStyle(s.querySelector('.sidebar')).display,
           topbar: getComputedStyle(s.querySelector('.topbar')).display,
           title: (document.querySelector('#sos-lesson-root [data-full]')||{}).title }; })()`;
await evalJs(`document.querySelector('#sos-lesson-root [data-full]').click(); true;`);
await wait(150);
let fs1 = await evalJs(fullState);
t('full screen hides the sidebar and topbar', fs1.on && fs1.sidebar === 'none' && fs1.topbar === 'none' && /Exit/.test(fs1.title), fs1);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70 });
await wait(150);
fs1 = await evalJs(fullState);
t('...and F brings them back', !fs1.on && fs1.sidebar !== 'none' && /^Full/.test(fs1.title), fs1);

await evalJs(`document.querySelector('#sos-lesson-root [data-next]').click(); true;`);
await wait(200);
let steps = await evalJs(`document.querySelectorAll('#sos-lesson-root .sl-step').length`);
t('a step-through shows one step at a time', steps === 1, steps);
await evalJs(`document.querySelector('#sos-lesson-root [data-step]').click(); true;`);
await wait(150);
steps = await evalJs(`document.querySelectorAll('#sos-lesson-root .sl-step').length`);
t('...and reveals the next on request', steps === 2, steps);

// Keyboard: → moves on.
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
await wait(200);
const onCheck = await evalJs(`(function(){
  var b = document.querySelector('#sos-lesson-root [data-check]');
  return { count: document.querySelector('#sos-lesson-root .sl-count span').textContent, disabled: b && b.disabled,
           choices: document.querySelectorAll('#sos-lesson-root .sl-choice').length };
})()`);
t('the arrow key moved to the check', onCheck.count === '4 of 6', onCheck);
t('Check waits until every question is answered', onCheck.disabled === true, onCheck);
await evalJs(`(function(){
  var cs = Array.from(document.querySelectorAll('#sos-lesson-root .sl-choice'));
  cs.find(b => b.dataset.q === '0' && b.dataset.choice === 'Foreign key').click();
})(); true;`);
await wait(100);
await evalJs(`(function(){
  var cs = Array.from(document.querySelectorAll('#sos-lesson-root .sl-choice'));
  cs.find(b => b.dataset.q === '1' && b.dataset.choice === 'Yes').click();
  document.querySelector('#sos-lesson-root [data-check]').click();
})(); true;`);
await wait(150);
const checked = await evalJs(`(function(){
  var r = document.getElementById('sos-lesson-root');
  return { wrong: r.querySelectorAll('.sl-choice.wrong').length, right: r.querySelectorAll('.sl-choice.right').length,
           expl: r.querySelectorAll('.sl-expl').length, verdict: (r.querySelector('.sl-verdict')||{}).textContent || '',
           nextOk: !r.querySelector('[data-next]').disabled };
})()`);
t('a wrong pick is marked, the right answer shown', checked.wrong === 1 && checked.right === 2, checked);
t('every question explains itself', checked.expl === 2, checked);
t('the score is shown', /1 of 2 right/.test(checked.verdict), checked.verdict);
t('a check never blocks moving on', checked.nextOk, checked);

await evalJs(`document.querySelector('#sos-lesson-root [data-next]').click(); true;`);
await wait(100);
await evalJs(`document.querySelector('#sos-lesson-root [data-next]').click(); true;`);
await wait(200);
const cards = await evalJs(`(function(){
  var r = document.getElementById('sos-lesson-root');
  return { count: r.querySelector('.sl-count span').textContent, h: (r.querySelector('.sl-card h2')||{}).textContent,
           learn: !!r.querySelector('[data-learn]'), add: r.querySelectorAll('.sl-add').length,
           nextTopic: !!r.querySelector('.sl-nav [data-topic]') };
})()`);
t('the last screen is "Learn the key cards" — not a flip-through of every card', cards.count === '6 of 6' && /Learn the key cards \(2\)/.test(cards.h) && cards.learn, cards);
t('and offers the next topic', cards.nextTopic);
t('the missed check question is kept for a retry (no card made)', await evalJs(`(function(){
  var p = window.SOS.breakdown.peek('${FID}').topics[0].progress;
  return !!(p && p.wrong && p.wrong.length === 1 && p.wrong[0].q === 0);
})()`));

await evalJs(`document.querySelector('#sos-lesson-root [data-learn]').click(); true;`);
await wait(500);
const rv = await evalJs(`(function(){
  var o = document.querySelector('.sos-review');
  return o ? { count: (o.querySelector('[data-count]')||{}).textContent, mode: (o.querySelector('.sos-review-mode')||{}).textContent } : null;
})()`);
t('"Learn" opens the learn flow', !!rv && /New card/i.test(rv.mode || ''), rv);
t('...of this topic\'s 2 key cards only', rv && /\/ ?2\b/.test(rv.count), rv);
await evalJs(`window.SOS.review.closeReview && window.SOS.review.closeReview(); true;`);
await wait(2200);

t('finishing the lesson is remembered', await evalJs(`(function(){
  var d = window.SOS.breakdown.peek('${FID}');
  return !!(d && d.topics[0].progress && d.topics[0].progress.done);
})()`));

console.log('\nthe next day: missed checks come back; a card from a selection');
const retry = await evalJs(`(async function(){
  var bd = window.SOS.breakdown;
  var p = bd.peek('${FID}').topics[0].progress;
  bd.setProgress('${FID}', bd.peek('${FID}').topics[0].id, { wrongAt: Date.now() - 2 * 86400000 });
  await window.SOS.lessonUi.open('${FID}', bd.peek('${FID}').topics[0].id);
  await new Promise(r => setTimeout(r, 300));
  var r = document.getElementById('sos-lesson-root');
  var out = { label: (r.querySelectorAll('.sl-count span')[1]||{}).textContent, qs: r.querySelectorAll('.sl-q').length };
  // Answer it right this time: the retry clears it.
  var right = Array.from(r.querySelectorAll('.sl-choice')).find(b => b.dataset.choice === 'Candidate key');
  right.click();
  await new Promise(r => setTimeout(r, 100));
  document.querySelector('#sos-lesson-root [data-check]').click();
  await new Promise(r => setTimeout(r, 200));
  out.cleared = (bd.peek('${FID}').topics[0].progress.wrong || []).length === 0;
  return out;
})()`);
t('a lesson opened the day after starts with the question she missed', /Retry/.test(retry.label || '') && retry.qs === 1, retry);
t('answering it right clears it', retry.cleared === true, retry);

const sel = await evalJs(`(async function(){
  var r = document.getElementById('sos-lesson-root');
  document.querySelector('#sos-lesson-root [data-next]').click();          // to the first lesson block
  await new Promise(x => setTimeout(x, 200));
  var strong = document.querySelector('#sos-lesson-root .sl-prose strong');
  var range = document.createRange();
  range.selectNodeContents(strong);
  var s = window.getSelection(); s.removeAllRanges(); s.addRange(range);
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  await new Promise(x => setTimeout(x, 100));
  var bar = document.querySelector('.sl-selbar');
  if (!bar) return { bar: false };
  bar.querySelector('[data-sel="cloze"]').click();
  await new Promise(x => setTimeout(x, 200));
  var ta = document.querySelector('.sc-ed textarea');
  var prefill = ta && ta.value;
  document.querySelector('.sc-ed [data-save]').click();
  await new Promise(x => setTimeout(x, 200));
  var noteId = window.SOS.breakdown.noteIdFor('${FID}', window.SOS.breakdown.peek('${FID}').topics[0].id);
  var made = window.SOS.deck.forClass('bd1').find(c => c.sourceNoteId === noteId && /\\{\\{1::superkey\\}\\}/.test(c.q));
  return { bar: true, prefill: prefill, made: !!made, kind: made && made.kind };
})()`);
t('selecting text offers ＋ Card / ＋ Cloze', sel.bar === true, sel);
t('＋ Cloze pre-fills the sentence with the selection as the blank', /\{\{1::superkey\}\}/.test(sel.prefill || ''), sel);
t('the card is filed under this topic, as a cloze', sel.made && sel.kind === 'cloze', sel);

console.log('\nback to the document');
await evalJs(`document.querySelector('#sos-lesson-root .sl-back').click(); true;`);
await wait(700);
const back = await evalJs(`(function(){
  var p = document.querySelector('[data-bd-panel="${FID}"]');
  return { modal: !!document.querySelector('#modal-module-detail.open'),
           done: p ? p.querySelectorAll('.bd-num.done').length : -1 };
})()`);
t('lands back on the module', back.modal, back);
t('the finished topic is ticked', back.done === 1, back);

// ── The document's text, through the real pdf.js ───────────────────────────
/* The unit tests stub the page reader (pdf.js is a browser build); this runs
 * the built app's own extraction on a PDF made here: a slide whose exponents
 * are smaller, raised text — the shape PowerPoint exports — plus a repeated
 * agenda page. Then the checks on what came out. */
console.log('\nthe document text (real pdf.js)');
const pdfText = await evalJs(`(async function(){
  var pages = [
    ['BT /F1 32 Tf 60 520 Td (Chapter 1 Objectives) Tj ET',
     'BT /F1 20 Tf 60 470 Td (Understand units of measure common to computer systems) Tj ET',
     'BT /F1 20 Tf 60 440 Td (Explain the von Neumann architecture and its components) Tj ET'],
    ['BT /F1 32 Tf 60 520 Td (The Measures of Capacity) Tj ET',
     'BT /F1 22 Tf 60 470 Td (Kilo = 1 thousand = 10) Tj ET', 'BT /F1 14 Tf 300 477 Td (3) Tj ET',
     'BT /F1 22 Tf 312 470 Td (and 2) Tj ET', 'BT /F1 14 Tf 372 477 Td (10) Tj ET',
     'BT /F1 22 Tf 60 430 Td (1KB = 1024 Bytes, not 1000 Bytes) Tj ET'],
    ['BT /F1 32 Tf 60 520 Td (Chapter 1 Objectives) Tj ET',
     'BT /F1 20 Tf 60 470 Td (Understand units of measure common to computer systems) Tj ET',
     'BT /F1 20 Tf 60 440 Td (Explain the von Neumann architecture and its components) Tj ET'],
    // A slide with a figure: a 200x200 raster image (drawn as an inline image).
    ['BT /F1 32 Tf 60 520 Td (The von Neumann Model) Tj ET',
     'q 300 0 0 300 60 60 cm BI /W 200 /H 200 /BPC 8 /CS /G /F /AHx ID ' + '80'.repeat(40000) + '> EI Q'],
  ];
  // A minimal PDF, offsets computed so no repair pass is needed.
  var objs = [], kids = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach(function (ops, i) {
    var stream = ops.join(String.fromCharCode(10));
    var pid = 4 + i * 2, cid = 5 + i * 2;
    objs[cid] = '<< /Length ' + stream.length + ' >>' + String.fromCharCode(10) + 'stream' + String.fromCharCode(10) + stream + String.fromCharCode(10) + 'endstream';
    objs[pid] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 540] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + cid + ' 0 R >>';
    kids.push(pid + ' 0 R');
  });
  objs[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + pages.length + ' >>';
  var nl = String.fromCharCode(10), out = '%PDF-1.4' + nl, offs = [];
  for (var n = 1; n < objs.length; n++) { offs[n] = out.length; out += n + ' 0 obj' + nl + objs[n] + nl + 'endobj' + nl; }
  var xref = out.length;
  out += 'xref' + nl + '0 ' + objs.length + nl + '0000000000 65535 f ' + nl;
  for (n = 1; n < objs.length; n++) out += String(offs[n]).padStart(10, '0') + ' 00000 n ' + nl;
  out += 'trailer' + nl + '<< /Size ' + objs.length + ' /Root 1 0 R >>' + nl + 'startxref' + nl + xref + nl + '%%EOF';
  window.__testPdf = btoa(out);            // the figures section below reuses it
  var pp = await window.SOS.ai.pdfPages(btoa(out));
  var bd = window.SOS.breakdown, m = bd.sourceModel(pp);
  var econ = bd.groundTopics([{ title: 'Introduction to Demand and Supply', key_points: ['Market equilibrium where buyers and sellers meet', 'The demand curve and price elasticity'], pages: '1-3' }], m);
  var shots = await window.SOS.ai.pdfPageImages(btoa(out), [4]);
  return { lines: pp.map(function (p) { return p.lines.map(function (l) { return l.text; }); }), content: m.content,
           invented: econ.invented.length, figures: pp.map(function (p) { return !!p.figure; }),
           shot: shots.length === 1 && shots[0].n === 4 ? shots[0].url.slice(0, 23) + '…' + shots[0].url.length : null };
})()`);
t('pdf.js runs in the built app', !!pdfText && pdfText.lines.length === 4, pdfText);
t('exponents come out marked: 10^3 and 2^10', pdfText.lines[1].includes('Kilo = 1 thousand = 10^3 and 2^10'), pdfText.lines[1]);
t('the repeated agenda page is not material; the units page and the picture slide are', pdfText.content.join() === '2,4', pdfText.content);
t('an invented topic is caught against real extracted text', pdfText.invented === 1, pdfText);
t('only the slide with a picture is a figure page', pdfText.figures.join() === 'false,false,false,true', pdfText.figures);
t('a figure page renders to a JPEG for a text-only model', !!pdfText.shot && pdfText.shot.startsWith('data:image/jpeg;base64,'), pdfText.shot);

// ── Figures in the reader ──────────────────────────────────────────────────
/* A lesson stores only {page} for a document figure; the reader draws that
 * page from the PDF on the device. A drawn figure is model-written SVG, shown
 * as an <img> so nothing in it can run — proven here with a payload the
 * validator would have refused, injected straight into the stored lesson. */
console.log('\nfigures in the reader');
const until = async (expr, ms = 8000) => {
  for (let i = 0; i < ms / 100; i++) { if (await evalJs(expr)) return true; await wait(100); }
  return false;
};
const FIG = 'bdfig' + Date.now();
const figOpened = await evalJs(`(async function(){
  var cls = classes.find(function (c) { return c.id === 'bd1'; });
  cls.modules[0].files.push({ id:'${FIG}', name:'Ch 1 Intro.pdf', size: 12, mime:'application/pdf', fileId:'${FIG}' },
    { id:'${FIG}n', name:'Missing.pdf', size: 12, mime:'application/pdf', fileId:'${FIG}n' });
  var bin = atob(window.__testPdf), bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  var prevBlob = window._sosBridge.resolveBlob;
  window._sosBridge.resolveBlob = async function (f) {
    if (f && f.id === '${FIG}') return new Blob([bytes], { type: 'application/pdf' });
    if (f && f.id === '${FIG}n') return null;
    return prevBlob(f);
  };
  var SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" onload="window.__pwned=4">' +
    '<rect x="5" y="5" width="40" height="40" fill="#000"/><text x="55" y="30">CPU</text></svg>';
  var none = { steps: [], questions: [], points: [] };
  var doc = function (id) { return { fileId: id, classId: 'bd1', moduleId: 'bdm1', sourceName: 'Ch 1 Intro.pdf',
    status: 'ready', listedAt: 1, updatedAt: 1, topics: [{ id: 'tf', title: 'The von Neumann model', status: 'ready', updatedAt: 1,
      lesson: { blocks: [
        Object.assign({ kind: 'read', title: 'The model', markdown: 'A CPU, memory and I/O.' }, none),
        Object.assign({ kind: 'figure', title: '<img src=x onerror="window.__pwned=3">Model', markdown: 'Note the **bus**.', page: 4, svg: '' }, none),
        Object.assign({ kind: 'figure', title: 'The parts', markdown: '', page: 4, svg: SVG }, none),
        Object.assign({ kind: 'recap', title: 'Recap', markdown: '' }, none, { points: ['Three parts.'] }) ] } }] }; };
  var prevLoad = window._fbLoadDoc;
  window._fbLoadDoc = async function (path) {
    if (path === 'studyos_topics/${FIG}') return doc('${FIG}');
    if (path === 'studyos_topics/${FIG}n') return doc('${FIG}n');
    return prevLoad(path);
  };
  return await window.SOS.lessonUi.open('${FIG}', 'tf');
})()`);
t('a lesson with figures opens', figOpened === true, figOpened);
await evalJs(`document.querySelector('#sos-lesson-root [data-next]').click(); true;`);
const figLoaded = await until(`(function(){ var i = document.querySelector('#sos-lesson-root .sl-fig img'); return !!(i && i.complete && i.naturalWidth > 0); })()`);
const fig1 = await evalJs(`(function(){
  var r = document.getElementById('sos-lesson-root'), img = r.querySelector('.sl-fig img');
  var out = { label: r.querySelectorAll('.sl-count span')[1].textContent, h2: (r.querySelector('.sl-card h2')||{}).textContent,
    cap: (r.querySelector('.sl-fig figcaption')||{}).textContent, bold: !!r.querySelector('.sl-prose strong'),
    src: img ? img.src.slice(0, 23) : null, alt: img && img.alt };
  if (img && img.naturalWidth) {
    // Page 4 draws a mid-gray square at (60,60)-(360,360) of a 720x540 page.
    var c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    var g = c.getContext('2d'); g.drawImage(img, 0, 0);
    var px = g.getImageData(Math.round(c.width * 210 / 720), Math.round(c.height * 330 / 540), 1, 1).data;
    var white = g.getImageData(Math.round(c.width * 600 / 720), Math.round(c.height * 100 / 540), 1, 1).data;
    out.px = [px[0], px[1], px[2]]; out.white = [white[0], white[1], white[2]];
  }
  return out;
})()`);
t('the document figure loads, rendered from the PDF', figLoaded && fig1.src === 'data:image/jpeg;base64,', fig1);
t('...and it is page 4: mid-gray where its picture is, white elsewhere',
  !!fig1.px && fig1.px.every((v) => v >= 100 && v <= 160) && fig1.white.every((v) => v > 230), fig1);
t('it is labelled a figure, captioned with its page', fig1.label === 'Figure' && /From page 4 of Ch 1 Intro\.pdf/.test(fig1.cap), fig1);
t('the note under it renders as markdown', fig1.bold, fig1);
t('a hostile title shows as text', /<img src=x/.test(fig1.h2) && /<img src=x/.test(fig1.alt), fig1);

await evalJs(`document.querySelector('#sos-lesson-root [data-next]').click(); true;`);
const drawnLoaded = await until(`(function(){ var i = document.querySelector('#sos-lesson-root .sl-fig img'); return !!(i && i.complete && i.naturalWidth > 0); })()`);
const fig2 = await evalJs(`(function(){
  var r = document.getElementById('sos-lesson-root'), img = r.querySelector('.sl-fig img');
  return { src: img ? img.src.slice(0, 18) : null, drawn: !!(img && img.classList.contains('drawn')),
    cap: (r.querySelector('.sl-fig figcaption')||{}).textContent, svgInDom: !!r.querySelector('svg') };
})()`);
t('a drawn figure shows as an image of its SVG', drawnLoaded && fig2.src === 'data:image/svg+xml' && fig2.drawn && !fig2.svgInDom, fig2);
t('...captioned as drawn, naming the page it redraws', /Drawn for this lesson · redraws the figure on page 4/.test(fig2.cap), fig2.cap);
await wait(300);
t('nothing in a figure ever runs', await evalJs('window.__pwned === undefined'));
await evalJs(`document.querySelector('#sos-lesson-root [data-fig-orig]').click(); true;`);
const origShown = await until(`(function(){ var i = document.querySelector('#sos-lesson-root .sl-fig img'); return !!(i && i.src.indexOf('data:image/jpeg') === 0 && i.naturalWidth > 0); })()`);
t('"show the original" swaps in the document page', origShown,
  await evalJs(`(document.querySelector('#sos-lesson-root .sl-fig')||{}).outerHTML || null`));

await evalJs(`window.SOS.lessonUi.open('${FIG}n', 'tf').then(function(){ document.querySelector('#sos-lesson-root [data-next]').click(); }); true;`);
const missing = await until(`/couldn.t be loaded/.test((document.querySelector('#sos-lesson-root .sl-fig')||{}).textContent || '')`);
t('without the PDF on this device, the figure says so instead of breaking', missing
  && (await evalJs(`document.querySelectorAll('#sos-lesson-root .sl-fig img').length`)) === 0,
  await evalJs(`(document.querySelector('#sos-lesson-root .sl-fig')||{}).textContent || null`));

console.log('\nAI settings');
await evalJs(`document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open')); switchView('ai'); true;`);
await wait(300);
const set1 = await evalJs(`(function(){
  var r = document.getElementById('sos-ai-root');
  return { provs: r.querySelectorAll('[data-prov]').length, on: (r.querySelector('[data-prov].on')||{}).dataset.prov,
           note: r.textContent };
})()`);
t('five providers offered (ORCA included)', set1.provs === 5, set1);
t('the stored choice is selected', set1.on === 'openai', set1.on);
t('says keys stay in this browser', /in this browser only/.test(set1.note));
await evalJs(`document.querySelector('#sos-ai-root [data-prov="anthropic"]').click(); true;`);
await wait(150);
const set2 = await evalJs(`(function(){
  var k = document.getElementById('ais-key'), m = document.getElementById('ais-model');
  return { type: k && k.type, model: m && m.value };
})()`);
t('the key field is masked', set2.type === 'password', set2);
t('Anthropic defaults to the current Opus', set2.model === 'claude-opus-5-5', set2);
await evalJs(`document.getElementById('ais-key').value = 'sk-ant-verify'; document.querySelector('#sos-ai-root [data-save]').click(); true;`);
await wait(200);
const saved = await evalJs(`(function(){
  var s = JSON.parse(localStorage.getItem('studyos_ai_v1'));
  var synced = JSON.stringify(classes) + (window.__docSaves||[]).map(x => x.json).join('');
  return { provider: s.provider, key: s.keys.anthropic, kept: s.keys.openai,
           msg: document.getElementById('ais-msg').textContent, leaked: synced.indexOf('sk-ant-verify') >= 0 };
})()`);
t('saved on this device', saved.provider === 'anthropic' && saved.key === 'sk-ant-verify', saved);
t('the other provider\'s key is kept', saved.kept === 'sk-test', saved);
t('the save is confirmed on screen', /Saved/.test(saved.msg), saved.msg);
t('the key is in no synced data', saved.leaked === false);

// ORCA: one key; its models come from ORCA's own list (/v1/models), stubbed
// here so nothing reaches the real ORCA.
await evalJs(`(function(){
  var real = window.fetch;
  window.__orcaAsked = [];
  window.fetch = function(url, init){
    if (String(url).indexOf('/v1/models') >= 0) {
      window.__orcaAsked.push({ url: String(url), auth: init && init.headers && init.headers.Authorization });
      return Promise.resolve(new Response(JSON.stringify({ object: 'list', data: [
        { backend_key: 'claude/free', backend_type: 'browser', enabled: true, routable: true, provider_model_id: 'claude-web', display_name: 'Claude free (browser)' },
        { backend_key: 'deepseek/free', backend_type: 'browser', enabled: true, routable: true, provider_model_id: 'deepseek-web', display_name: 'DeepSeek (browser)' },
        { backend_key: 'perplexity/free', backend_type: 'browser', enabled: true, routable: false, provider_model_id: 'perplexity-web', display_name: 'Perplexity (browser)' },
      ] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return real.apply(this, arguments);
  };
  document.querySelector('#sos-ai-root [data-prov="orca"]').click();
})(); true;`);
await wait(150);
const o1 = await evalJs(`(function(){
  var s = document.getElementById('ais-pick');
  return { opts: s ? [...s.options].map(o => o.value) : null, model: !!document.getElementById('ais-model'),
           detect: !!document.querySelector('#sos-ai-root [data-detect]') };
})()`);
t('ORCA: one key, Auto, and a Detect models button', o1.opts && o1.opts.join() === 'auto' && o1.detect, o1);
t('...no free-text model field', o1.model === false, o1);
await evalJs(`(function(){ document.getElementById('ais-key').value = 'orca_sk_v'; document.querySelector('#sos-ai-root [data-detect]').click(); })(); true;`);
await wait(400);
const o2 = await evalJs(`(function(){
  var s = document.getElementById('ais-pick');
  return { opts: [...s.options].map(o => [o.value, o.disabled, o.textContent.trim()]), asked: window.__orcaAsked,
           note: (document.getElementById('ais-detected')||{}).textContent };
})()`);
t('Detect asks ORCA with the key', o2.asked.length === 1 && /\/v1\/models$/.test(o2.asked[0].url) && o2.asked[0].auth === 'Bearer orca_sk_v', o2.asked);
t('...and lists its models, usable first', o2.opts.map((o) => o[0]).join() === 'auto,claude/free,deepseek/free,perplexity/free', o2.opts);
t('...an unusable one greyed, saying why', o2.opts[3][1] === true && /not signed in/.test(o2.opts[3][2]), o2.opts[3]);
t('...and how many are usable', /2 of 3 models usable/.test(o2.note), o2.note);
await evalJs(`(function(){ var s = document.getElementById('ais-pick'); s.value = 'deepseek/free'; s.dispatchEvent(new Event('change')); })(); true;`);
await wait(150);
t('picking one offers what to do when it is busy', await evalJs(`!!document.getElementById('ais-busy')`));
await evalJs(`document.querySelector('#sos-ai-root [data-save]').click(); true;`);
await wait(200);
const o3 = await evalJs(`(function(){
  var s = JSON.parse(localStorage.getItem('studyos_ai_v1'));
  var synced = JSON.stringify(classes) + (window.__docSaves||[]).map(x => x.json).join('');
  return { pick: s.orcaPick, key: s.keys.orca, old: 'orcaKeys' in s,
           msg: document.getElementById('ais-msg').textContent, leaked: /orca_sk_v/.test(synced) };
})()`);
t('saved: one key, DeepSeek picked', o3.pick === 'deepseek/free' && o3.key === 'orca_sk_v' && !o3.old, o3);
t('the save names ORCA · DeepSeek (browser)', /ORCA · DeepSeek \(browser\)/.test(o3.msg), o3.msg);
t('no ORCA key in synced data', o3.leaked === false);

// ── v2 lessons in the reader ───────────────────────────────────────────────
console.log('\nv2 lessons');
{
  const { TREENODE, BST_SEARCH } = await import('./fixtures/lesson-v2.mjs');
  const v2m = await import('../StudyOS/js/modules/lesson-v2.js');
  const L2 = v2m.validateLessonV2(JSON.parse(JSON.stringify(TREENODE))).value.lesson;
  const L3 = v2m.validateLessonV2(JSON.parse(JSON.stringify(BST_SEARCH))).value.lesson;
  // A lesson whose diagrams are broken in ways the validator would have caught:
  // the reader must still never crash.
  const BAD = JSON.parse(JSON.stringify(L2));
  BAD.steps[1].diagram = { id: 'x', kind: 'flow', boxes: 'nope', caption: 'Broken on purpose' };
  BAD.steps[2].diagram = { id: 'y', kind: 'mystery' };
  BAD.steps[3].code.annotations = [{ line: 2, note: 'n', highlight: ['ghost'] }];
  const V = FID + 'v';
  const seeded2 = await evalJs(`(function(){
    var cls = classes.find(function(c){ return c.id === 'bd1'; });
    cls.modules[0].files.push({ id:'${V}', name:'25slide.pdf', size: 12, mime:'application/pdf', fileId:'${V}' });
    window.SOS.breakdown.saveDoc({ fileId:'${V}', classId:'bd1', moduleId:'bdm1', sourceName:'25slide.pdf', status:'ready', error:'', listedAt: 1, rev: 1,
      topics: [
        { id:'t1', title:'Binary tree terminology', summary:'', status:'ready', updatedAt: 1, lesson: { blocks: [{ kind:'read', title:'Terms', markdown:'A **root** has no parent.' }, { kind:'recap', title:'Recap', points:['Root has no parent.'] }] } },
        { id:'t2', title:'Representing binary trees with linked TreeNode objects', summary:'', status:'ready', updatedAt: 1, lesson: ${JSON.stringify(L2)} },
        { id:'t3', title:'Searching a binary search tree', summary:'', status:'ready', updatedAt: 1, lesson: ${JSON.stringify(L3)} },
        { id:'t4', title:'Broken diagrams', summary:'', status:'ready', updatedAt: 1, lesson: ${JSON.stringify(BAD)} },
      ] });
    return window.SOS.lessonUi.open('${V}', 't2');
  })()`);
  t('a v2 lesson opens', seeded2 === true, seeded2);
  await wait(400);
  const read = () => evalJs(`(function(){
    var r = document.getElementById('sos-lesson-root');
    var card = r.querySelector('.sl-card');
    return { count: r.querySelector('.sl-count').textContent.replace(/\\s+/g,' ').trim(), type: (r.querySelector('.v2-type')||{}).textContent,
      cls: card.className, svg: card.querySelectorAll('svg.dg-svg').length, h2: (card.querySelector('h2')||{}).textContent,
      accent: r.style.getPropertyValue('--accent'), text: card.textContent.replace(/\\s+/g,' ').slice(0, 900),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1, unavailable: card.querySelectorAll('.dg-unavail').length };
  })()`);
  const next = async () => { await evalJs(`document.querySelector('#sos-lesson-root [data-next]').click(); true;`); await wait(200); };
  const shots = [];
  await evalJs(`(function(){ var i = document.getElementById('sos-intro'); if (i) i.remove(); })(); true;`);
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    shots.push({ name, data: r.data });
  };
  let s = await read();
  t('step 1 is labelled by its type (not "Read")', s.type === 'Why it matters' && /1 of 10/.test(s.count), s);
  t('the header shows ~N min and the checks score', /~6 min/.test(s.count) && /0\/2 checks right/.test(s.count), s.count);
  t('the class colour is the accent', s.accent === '#9dc0ee', s.accent);
  t('the hook shows why it matters and an analogy callout', /Why it matters/.test(s.text) && /folders on your laptop/.test(s.text), s.text);
  t('a prerequisite links to the topic that teaches it', await evalJs(`!!document.querySelector('#sos-lesson-root .v2-chip[data-topic="t1"]')`));
  await shot('1-hook');
  await next(); s = await read();
  t('the nodebox diagram is drawn', s.type === 'Diagram' && s.svg === 1 && /element/.test(s.text), s);
  await shot('2-nodebox');
  await next(); s = await read();
  t('an empty tree is drawn as the running example', s.svg === 1 && /57/.test(s.text) && /107/.test(s.text), s);
  await shot('3-tree');
  await next(); s = await read();
  t('the code step is highlighted with line numbers and dots', s.type === 'Code' && await evalJs(`document.querySelectorAll('#sos-lesson-root .v2-line.ann').length === 3 && !!document.querySelector('#sos-lesson-root .hl-kw')`), s);
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2line="2"]').click(); true;`);
  await wait(100);
  const ann = await evalJs(`({ note: document.querySelector('#sos-lesson-root .v2-annote').textContent, lit: !!document.querySelector('#sos-lesson-root .v2-linked .dg-hl[data-dg="element"]') })`);
  t('tapping an annotated line shows its note and lights the linked diagram', /Line 2/.test(ann.note) && ann.lit, ann);
  await shot('4-code');
  await next(); s = await read();
  const deckBefore = await evalJs(`window.SOS.deck.byNotePrefix('bd1','topic_${V}_').length`);
  t('a short-answer check hides the answer until answered', s.type === 'Check' && !/Right|Not quite|left is 55/.test(s.text), s.text);
  await evalJs(`(function(){ var i = document.querySelector('#sos-lesson-root [data-v2in]'); i.value = '55'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#sos-lesson-root [data-v2check]').click(); })(); true;`);
  await wait(200);
  const wrong = await evalJs(`({ res: (document.querySelector('#sos-lesson-root .v2-result')||{}).textContent || '', cards: window.SOS.deck.byNotePrefix('bd1','topic_${V}_').length,
    prog: JSON.stringify((window.SOS.breakdown.peek('${V}').topics[1].progress||{}).checks || {}) })`);
  t('a wrong answer shows ✗, the answer and why', /Not quite/.test(wrong.res) && /57/.test(wrong.res) && /left is 55/.test(wrong.res), wrong.res);
  t('...becomes a card', wrong.cards === deckBefore + 1, { before: deckBefore, after: wrong.cards });
  t('...and is recorded', /"4":false/.test(wrong.prog), wrong.prog);
  t('Next is never blocked', await evalJs(`!document.querySelector('#sos-lesson-root [data-next]').disabled`));
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2again]').click(); true;`);
  await wait(100);
  await evalJs(`(function(){ var i = document.querySelector('#sos-lesson-root [data-v2in]'); i.value = '57'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#sos-lesson-root [data-v2check]').click(); })(); true;`);
  await wait(200);
  s = await read();
  t('the right answer shows ✓ and the score updates', /Right/.test(s.text) && /1\/2 checks right/.test(s.count), s);
  await shot('5-check');
  await next(); s = await read();
  t('the trap step is a tinted card', s.type === 'Trap' && /trap/.test(s.cls) && /NullPointerException/.test(s.text), s);
  await shot('6-trap');
  await next();
  await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true })); true;`);
  await wait(200);
  s = await read();
  t('key 1 answers an mcq (option 1 = 67, right)', /Right/.test(s.text) && /2\/2 checks right/.test(s.count), s);
  await next(); s = await read();
  t('the compare step shows two labelled panels', s.type === 'Compare' && await evalJs(`document.querySelectorAll('#sos-lesson-root .v2-panel').length === 2`), s);
  await shot('8-compare');
  await next(); s = await read();
  t('the recap lists takeaways with ＋ card', s.type === 'Recap' && await evalJs(`document.querySelectorAll('#sos-lesson-root .v2-takeaways [data-addcard]').length === 5`), s);
  const before2 = await evalJs(`window.SOS.deck.byNotePrefix('bd1','topic_${V}_').length`);
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2addall]').click(); true;`);
  await wait(200);
  t('Add all makes a cloze card per takeaway', (await evalJs(`window.SOS.deck.byNotePrefix('bd1','topic_${V}_').length`)) === before2 + 5);
  await shot('9-recap');
  // Sheet asks: answered with the fixture, after a beat (the lesson's own summary shows first).
  const { TREENODE_SHEET } = await import('./fixtures/cheat-sheet.mjs');
  await evalJs(`(function(){
    localStorage.setItem('studyos_ai_v1', JSON.stringify({ provider: 'openai', keys: { openai: 'sk-test' }, models: { openai: 'test-model' }, baseUrl: { openai: 'https://ai.test/v1' } }));
    var SHEET = ${JSON.stringify(TREENODE_SHEET)}; var inner = window.fetch; window.__sheetAsks = 0;
    window.fetch = async function(url, init){
      if (String(url).indexOf('https://ai.test/') === 0) {
        var body = JSON.parse((init && init.body) || '{}');
        var text = body.messages.map(function(m){ return typeof m.content === 'string' ? m.content : m.content.map(function(p){ return p.text || ''; }).join(''); }).join('');
        if (/STUDY GUIDE for this topic/.test(text)) {
          window.__sheetAsks++; if (/THE STUDENT ASKED FOR THIS: shorter/.test(text)) window.__sheetNote = true;
          await new Promise(function(r){ setTimeout(r, 600); });
          return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(SHEET) }, finish_reason: 'stop' }] }), { status: 200 });
        }
      }
      return inner(url, init);
    };
  })(); true;`);
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2sheet]').click(); true;`);
  await wait(200);
  s = await read();
  t('the cheat sheet: diagram, bullets, code', s.type === 'Cheat sheet' && s.svg === 1 && /Missing child = null/.test(s.text) && await evalJs(`!!document.querySelector('#sos-lesson-root .v2-sheet .v2-code')`), s);
  t('...while the full sheet is written', /Writing the full cheat sheet/.test(s.text), s.text);
  await wait(1200);
  s = await read();
  const full = () => evalJs(`(function(){ var c = document.querySelector('#sos-lesson-root .sl-card');
    return { tldr: !!c.querySelector('.cs-tldr'), secs: c.querySelectorAll('.cs-sec').length, dl: c.querySelectorAll('.cs-terms dt').length,
      ol: c.querySelectorAll('ol.cs-list li').length, table: !!c.querySelector('.cs-table'), status: !!c.querySelector('.cs-status'), asks: window.__sheetAsks }; })()`);
  let fs = await full();
  t('the full sheet replaces it: tldr, sections, terms, steps, table', fs.tldr && fs.secs === 5 && fs.dl === 3 && fs.ol === 3 && fs.table && !fs.status && s.svg === 1, { fs, s });
  t('...from one ask', fs.asks === 1, fs);
  await shot('10-sheet');
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2sheetclose]').click(); true;`);
  await wait(150);
  await evalJs(`window.SOS.lessonUi.open('${V}', 't2', { sheet: true }); true;`);
  await wait(500);
  fs = await full();
  t('reopened: the saved sheet, no new ask', fs.tldr && fs.asks === 1, fs);
  await evalJs(`document.querySelector('#sos-lesson-root [data-csrewrite]').click(); true;`);
  await wait(200);
  await evalJs(`(function(){ document.querySelector('#sl-cs-note').value = 'shorter'; var b = [...document.querySelectorAll('.modal-footer .btn.primary')].pop(); b.click(); })(); true;`);
  await wait(1200);
  fs = await full();
  t('"Rewrite cheat sheet" asks again, with her note', fs.asks === 2 && fs.tldr && await evalJs('window.__sheetNote === true'), fs);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(300);
  s = await read();
  t('the sheet fits a phone', !s.overflow, s);
  await shot('10b-sheet-mobile');
  await send('Emulation.clearDeviceMetricsOverride');
  await wait(200);
  await evalJs(`window.SOS.lessonUi.open('${V}', 't2', { block: 8 }); true;`);
  await wait(300);
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2opensheet]').click(); true;`);
  await wait(200);
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2sheetclose]').click(); true;`);
  await wait(150);
  await next(); s = await read();
  t('then the key cards screen, as before', /Key cards/.test(s.type) && /10 of 10/.test(s.count), s);

  console.log('\nv2 walkthrough');
  await evalJs(`window.SOS.lessonUi.open('${V}', 't3'); true;`);
  await wait(300);
  await next();
  const frame = () => evalJs(`({ fc: document.querySelector('#sos-lesson-root .v2-fc').textContent, lit: [...document.querySelectorAll('#sos-lesson-root .v2-walk .dg-node.dg-hl')].map(n => n.dataset.dg).join(), note: document.querySelector('#sos-lesson-root .v2-note').textContent })`);
  let f = await frame();
  t('frame 1 highlights 60', f.fc === '1 / 3' && f.lit === 'n60' && /57 < 60/.test(f.note), f);
  await shot('11-walk-1');
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2frame="1"]').click(); true;`); await wait(80);
  f = await frame();
  t('frame 2 highlights 55', f.fc === '2 / 3' && f.lit === 'n55', f);
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2frame="1"]').click(); true;`); await wait(80);
  f = await frame();
  t('frame 3 highlights 57: found', f.fc === '3 / 3' && f.lit === 'n57' && /found/.test(f.note), f);
  await shot('12-walk-3');
  // A hidden headless tab throttles timers: bring it to the front first.
  await send('Page.bringToFront');
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2play]').click(); true;`);
  await wait(1700);
  f = await frame();
  t('autoplay steps through the frames', f.fc === '2 / 3', f);
  await evalJs(`document.querySelector('#sos-lesson-root [data-v2play]').click(); true;`);
  await next(); s = await read();
  t('an order check offers reordering', s.type === 'Check' && await evalJs(`document.querySelectorAll('#sos-lesson-root .v2-order li').length === 3`), s);

  console.log('\nv2 at phone width');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await evalJs(`window.SOS.lessonUi.open('${V}', 't2', { block: 0 }); true;`);
  await wait(300);
  const wide = [];
  for (let k = 0; k < 9; k++) {
    s = await read();
    if (s.overflow) wide.push(s.type);
    if (k === 7) {
      t('compare panels stack', await evalJs(`getComputedStyle(document.querySelector('#sos-lesson-root .v2-compare')).gridTemplateColumns.split(' ').length === 1`));
      await shot('m-compare');
    }
    if (k === 2) await shot('m-tree');
    if (k === 3) await shot('m-code');
    await next();
  }
  t('no step scrolls sideways at 390px', wide.length === 0, wide);
  await send('Emulation.clearDeviceMetricsOverride');

  console.log('\nv2 bad data');
  await evalJs(`window.SOS.lessonUi.open('${V}', 't4'); true;`);
  await wait(300);
  await next(); s = await read();
  t('a broken diagram shows its caption + "diagram unavailable"', s.unavailable === 1 && /Broken on purpose/.test(s.text), s);
  await next(); await next(); s = await read();
  t('a highlight to a missing id does not break the code step', s.type === 'Code', s);

  console.log('\nv1 lessons are untouched');
  await evalJs(`window.SOS.lessonUi.open('${V}', 't1'); true;`);
  await wait(300);
  s = await read();
  t('a v1 lesson still renders with the v1 labels', s.type === undefined && /Read/.test(s.count) && /root/.test(s.text), s);
  t('...with no class accent', s.accent === '', s.accent);
  t('...and offers "Upgrade to new format"', await evalJs(`!!document.querySelector('#sos-lesson-root [data-upgrade]')`));

  console.log('\nthe topic list');
  await evalJs(`(function(){ window._sosBridge.revealModule('bd1', 'bdm1'); })(); true;`);
  await wait(500);
  await evalJs(`(function(){ var b = document.querySelector('[data-bd-file="${V}"]'); if (b) b.click(); })(); true;`);
  await wait(400);
  const list = await evalJs(`(function(){
    var p = document.querySelector('[data-bd-panel="${V}"]');
    return p ? { metas: [...p.querySelectorAll('.bd-meta')].map(m => m.textContent), up: !!p.querySelector('[data-upgradeall]'), sheets: !!p.querySelector('[data-sheets]') } : null;
  })()`);
  t('v2 rows show ~N min · X steps · ✓ score', list && list.metas.some((m) => /~6 min · 9 steps · ✓ 2\/2/.test(m)), list);
  t('"Upgrade all lessons" is offered (a v1 topic remains)', list && list.up, list);
  t('"Print cheat sheets" is offered', list && list.sheets, list);
  await evalJs(`(function(){ var b = document.querySelector('[data-bd-panel="${V}"] [data-sheet="t2"]'); if (b) b.click(); })(); true;`);
  await wait(400);
  s = await read();
  t('a v2 row\'s Sheet button opens its (full) cheat sheet', s.type === 'Cheat sheet' && /Missing child/.test(s.text) && await evalJs(`!!document.querySelector('#sos-lesson-root .cs-tldr')`), s);
  t('no bookmark button on the cheat sheet', !(await evalJs(`!!document.querySelector('#sos-lesson-root [data-bookmark]')`)));

  console.log('\nbookmarks');
  const marks = () => evalJs(`JSON.stringify(window.SOS.breakdown.peek('${V}').topics[1].bookmarks || [])`).then(JSON.parse);
  await evalJs(`window.SOS.lessonUi.open('${V}', 't2', { block: 2 }); true;`);
  await wait(300);
  await evalJs(`document.querySelector('#sos-lesson-root [data-bookmark]').click(); true;`);
  await wait(150);
  let bms = await marks();
  t('the bookmark button saves the step', bms.length === 1 && bms[0].block === 2 && bms[0].heading === 'The example tree' && bms[0].text === '', bms);
  t('...and shows filled', await evalJs(`document.querySelector('#sos-lesson-root [data-bookmark]').classList.contains('on')`));
  // A passage: select the step's heading, as a mouse would.
  await evalJs(`(function(){ var h = document.querySelector('#sos-lesson-root .sl-card h2'); var r = document.createRange(); r.selectNodeContents(h);
    var s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })(); true;`);
  await wait(150);
  t('the selection bar offers Bookmark', await evalJs(`!!document.querySelector('.sl-selbar [data-sel="bookmark"]')`));
  await evalJs(`document.querySelector('.sl-selbar [data-sel="bookmark"]').click(); true;`);
  await wait(150);
  bms = await marks();
  t('...which saves the passage on that step', bms.length === 2 && bms[1].block === 2 && bms[1].text === 'The example tree', bms);
  await evalJs(`(function(){ window._sosBridge.revealModule('bd1', 'bdm1'); })(); true;`);
  await wait(500);
  await evalJs(`(function(){ if (!document.querySelector('[data-bd-panel="${V}"] .bd-head')) { var b = document.querySelector('[data-bd-file="${V}"]'); if (b) b.click(); } })(); true;`);
  await wait(400);
  const head = await evalJs(`(document.querySelector('[data-bd-panel="${V}"] [data-bookmarks]')||{}).textContent || ''`);
  t('the topic list shows "Bookmarks (2)"', /Bookmarks \(2\)/.test(head), head);
  await evalJs(`document.querySelector('[data-bd-panel="${V}"] [data-bookmarks]').click(); true;`);
  await wait(300);
  const rows = await evalJs(`[...document.querySelectorAll('.sos-ai-sheet .bm-row')].map(r => r.textContent.replace(/\\s+/g,' ').trim())`);
  t('the sheet lists both, the passage quoted', rows.length === 2 && rows.some((r) => /Concept/.test(r)), rows);
  await shot('13-bookmarks');
  await evalJs(`document.querySelector('.sos-ai-sheet .bm-row').click(); true;`);
  await wait(400);
  s = await read();
  t('tapping one opens the lesson at that step', /3 of 10/.test(s.count) && s.h2 === 'The example tree', s);
  await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true })); true;`);
  await wait(150);
  bms = await marks();
  t('B removes the step bookmark, the passage stays', bms.length === 1 && bms[0].text === 'The example tree', bms);

  // ── Watch: explainer videos, made automatically ───────────────────────
  console.log('\nwatch: explainer videos, made automatically');
  await send('Page.bringToFront');
  const key = (k) => evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true })); true;`);
  const vmod = await import('../StudyOS/js/modules/lesson-video.js');
  const { explainerFor } = await import('./fixtures/explainer.mjs');
  const RAW = explainerFor(L3), RAW2 = explainerFor(L2);
  const SCRIPT = vmod.validateExplainer(JSON.parse(JSON.stringify(RAW)), L3).value;
  const KINDS = SCRIPT.scenes.map((s) => s.kind);
  // A click the browser counts as the user's (audio may only start after one).
  const gesture = (expr) => send('Runtime.evaluate', { expression: expr, userGesture: true, awaitPromise: true, returnByValue: true });
  // The provider answers explainer asks with the fixture for that lesson (by
  // title; anything else gets the BST script, which fails validation); the
  // bridge's voice answers with silent MP3 frames (144 bytes = 24 ms, like
  // edge-tts); the cloud file store is recorded, never reached.
  await evalJs(`(function(){
    localStorage.setItem('studyos_ai_v1', JSON.stringify({ provider: 'openai', keys: { openai: 'sk-test' }, models: { openai: 'test-model' }, baseUrl: { openai: 'https://ai.test/v1' } }));
    window.__exp = { asks: {}, tts: 0, put: 0, bridge: true };
    var RAW = ${JSON.stringify(RAW)}, RAW2 = ${JSON.stringify(RAW2)}, T2 = ${JSON.stringify(JSON.stringify(L2.title))}, T3 = ${JSON.stringify(JSON.stringify(L3.title))};
    var inner = window.fetch;
    window.fetch = async function(url, init){
      var u = String(url);
      if (u.indexOf('https://ai.test/') === 0) {
        var body = JSON.parse((init && init.body) || '{}');
        var text = body.messages.map(function(m){ return typeof m.content === 'string' ? m.content : m.content.map(function(p){ return p.text || ''; }).join(''); }).join('');
        if (/explainer video|narration script/.test(text)) {
          var who = text.indexOf(T3) >= 0 ? 't3' : text.indexOf(T2) >= 0 ? 't2' : 'other';
          window.__exp.asks[who] = (window.__exp.asks[who] || 0) + 1;
          return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(who === 't2' ? RAW2 : RAW) }, finish_reason: 'stop' }] }), { status: 200 });
        }
      }
      if (u.indexOf('http://127.0.0.1:8781/') === 0) {
        if (!window.__exp.bridge) throw new TypeError('Failed to fetch');
        if (/\\/health$/.test(u)) return new Response(JSON.stringify({ ok: true, tts: true }), { status: 200 });
        if (/\\/api\\/tts\\/voices$/.test(u)) return new Response(JSON.stringify({ ok: true, voices: [
          { id: 'en-US-AvaMultilingualNeural', name: 'Ava (expressive)', locale: 'en-US' }, { id: 'en-US-AndrewMultilingualNeural', name: 'Andrew (expressive)', locale: 'en-US' }] }), { status: 200 });
        if (/\\/api\\/tts$/.test(u)) {
          window.__exp.tts++;
          var req = JSON.parse(init.body);
          var frame = new Uint8Array(144); frame[0] = 0xFF; frame[1] = 0xF3; frame[2] = 0x64; frame[3] = 0xC4;
          var lines = [], parts = [], start = 0;
          req.lines.forEach(function(text){
            var ws = text.split(/\\s+/).filter(Boolean), n = Math.max(4, ws.length);     // 1 frame a word
            for (var k = 0; k < n; k++) parts.push(frame);
            lines.push({ start: start, dur: n * 24, words: ws.map(function(w, j){ return { t: j * 24, d: 20, text: w }; }) });
            start += n * 24;
          });
          var all = new Uint8Array(parts.length * 144); parts.forEach(function(p, k){ all.set(p, k * 144); });
          var bin = ''; for (var i = 0; i < all.length; i++) bin += String.fromCharCode(all[i]);
          return new Response(JSON.stringify({ ok: true, voice: req.voice, lines: lines, mp3B64: btoa(bin) }), { status: 200 });
        }
      }
      if (u.indexOf('studyos-files') >= 0) {
        if (init && init.method === 'PUT') window.__exp.put++;
        return new Response(JSON.stringify({ ok: true }), { status: (init && (init.method === 'PUT' || init.method === 'DELETE')) ? 200 : 404 });
      }
      return inner(url, init);
    };
    // The maker, as boot starts it — on this one document, at test pace.
    window.__sosExplainersOnly = '${V}';
    window.__sosExplainerPace = 0.002;
    return import(new URL('StudyOS/js/modules/explainer-queue.js', location.href).href).then(function(q){ window.SOS.explainers = q; q.start(); return true; });
  })()`);
  const has = (tid) => `window.SOS.breakdown.explainerOf('${V}', '${tid}').then(function(e){ return !!(e && e.audioKey && e.lines && !e.stale); })`;
  let auto = false;
  for (let i = 0; i < 300 && !auto; i++) { auto = (await evalJs(has('t2'))) && (await evalJs(has('t3'))); if (!auto) await wait(100); }
  let ex = await evalJs(`window.__exp`);
  // t4 (broken diagrams) is a copy of t2's lesson, title and all: the two share a count.
  t('every lesson gets its video with no click: one ask and one recording each', auto && ex.asks.t2 === 2 && ex.asks.t3 === 1 && ex.tts === 3, ex);
  t('each MP3 goes to the cloud for her other devices', ex.put >= 2, ex);
  const failedT1 = await until(`window.SOS.breakdown.explainerOf('${V}', 't1', { raw: true }).then(function(e){ return !!(e && e.failures >= 2); })`, 15000);
  const asks1 = (await evalJs(`window.__exp`)).asks.other || 0;
  await wait(800);
  t('a lesson whose script never checks out is tried twice, then left alone', failedT1 && (await evalJs(`window.__exp`)).asks.other === asks1, await evalJs(`window.__exp`));
  t('the maker is this tab', await evalJs(`window.SOS.explainers.status().maker === true`));
  const saved = await evalJs(`window.SOS.breakdown.explainerOf('${V}', 't3')`);
  t('the explainer is saved with its lesson and voice, timings compact', saved && saved.script.scenes.length === SCRIPT.scenes.length && Array.isArray(saved.lines[0].w), saved && saved.lines && saved.lines[0]);

  // Watch plays it at once.
  await evalJs(`window.SOS.lessonUi.open('${V}', 't3', { block: 0 }); true;`);
  await wait(300);
  await gesture(`document.querySelector('#sos-lesson-root [data-watch]').click(); true;`);
  const mounted = await until(`!!document.querySelector('#sos-lesson-root .vx-frame .vx-scene')`, 8000);
  t('Watch plays the made video straight away', mounted && !(await evalJs(`!!document.querySelector('#sos-lesson-root .vx-make')`)));
  const vx = () => evalJs(`(function(){ var r = document.getElementById('sos-lesson-root');
    var sc = r.querySelector('.vx-scene'), p = r.querySelector('[data-vx-play]');
    return { kind: sc ? (sc.className.match(/vk-(title|keyterms|diagram|code|compare|figure|question|bullets)/) || [])[1] : null,
      time: (r.querySelector('[data-vx-time]')||{}).textContent, play: p && p.getAttribute('aria-label'),
      cap: (r.querySelector('[data-vx-cap]')||{}).textContent, capWord: !!r.querySelector('[data-vx-cap] b'),
      on: r.querySelectorAll('.vx-scene [data-k].on').length, hl: r.querySelectorAll('.vx-dia .dg-hl').length,
      note: (r.querySelector('.vx-note')||{}).textContent, sel: !!r.querySelector('.vx-code-src .v2-line.sel'),
      answer: !!(r.querySelector('.vx-answer') && !r.querySelector('.vx-answer').hidden), think: !!(r.querySelector('.vx-think') && !r.querySelector('.vx-think').hidden),
      ended: !!(r.querySelector('[data-vx-end]') && !r.querySelector('[data-vx-end]').hidden) }; })()`);
  let s0 = await vx();
  t('it opens on the title scene, playing', s0.kind === 'title' && s0.play === 'Pause', s0);
  // A headless browser takes a second or two to start its audio.
  await until(`(document.querySelector('#sos-lesson-root [data-vx-time]')||{}).textContent !== ${JSON.stringify(s0.time)}`, 8000);
  let s1 = await vx();
  t('the clock runs and captions mark the spoken word', s1.time !== s0.time && s1.cap.length > 10 && s1.capWord, [s0.time, s1]);
  const seekScene = (k, frac = 0.02) => evalJs(`(function(){ var tr = document.querySelector('#sos-lesson-root [data-vx-seek]'), r = tr.getBoundingClientRect();
    var ticks = [0].concat(Array.from(tr.querySelectorAll('i')).map(function(i){ return parseFloat(i.style.left) / 100; })), all = ticks.concat([1]);
    var x = ticks[${k}] + (all[${k} + 1] - ticks[${k}]) * ${frac};
    tr.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + r.width * x, pointerId: 1 }));
    tr.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })); return x; })()`);
  await key(' '); await wait(150);
  t('Space pauses', (await vx()).play === 'Play');
  const want = (kind) => KINDS.indexOf(kind);
  const walkScene = SCRIPT.scenes.findIndex((x) => x.kind === 'diagram' && L3.steps[x.step] && L3.steps[x.step].type === 'walkthrough');
  await seekScene(walkScene, 0.3); await wait(200);
  let sd = await vx();
  t('the walkthrough scene draws the diagram with its highlights and frame note', sd.kind === 'diagram' && sd.hl > 0 && sd.note.length > 3, sd);
  await seekScene(want('code'), 0.6); await wait(200);
  let sc = await vx();
  t('the code scene lights the line being explained', sc.kind === 'code' && sc.sel && /Line \d/.test(sc.note), sc);
  await seekScene(want('bullets'), 0.98); await wait(200);
  let sb = await vx();
  t('the recap\'s points have built up by the end of its scene', sb.kind === 'bullets' && sb.on === SCRIPT.scenes[want('bullets')].items.length, sb);
  await seekScene(want('bullets'), 0.0); await wait(200);
  sb = await vx();
  t('...and not at its start', sb.on < SCRIPT.scenes[want('bullets')].items.length, sb);
  const q = want('question');
  await seekScene(q, 0.62); await wait(200);
  let sq = await vx();
  t('a question counts down before its answer', sq.kind === 'question' && sq.think && !sq.answer, sq);
  await seekScene(q, 0.995); await wait(200);
  sq = await vx();
  t('...then shows the answer', sq.kind === 'question' && sq.answer && !sq.think, sq);
  await evalJs(`document.querySelector('#sos-lesson-root [data-vx-rate]').click(); true;`);
  t('speed steps up and is remembered', await evalJs(`document.querySelector('#sos-lesson-root [data-vx-rate]').textContent === '1.25×' && JSON.parse(localStorage.getItem('studyos_video_v1')).rate === 1.25`));
  await evalJs(`document.querySelector('#sos-lesson-root [data-vx-rate]').click(); document.querySelector('#sos-lesson-root [data-vx-rate]').click(); document.querySelector('#sos-lesson-root [data-vx-rate]').click(); document.querySelector('#sos-lesson-root [data-vx-rate]').click(); localStorage.removeItem('studyos_video_v1'); true;`);
  await key('Escape'); await wait(300);
  s = await read();
  t('Esc returns to reading at the step the video was teaching', !(await evalJs(`!!document.querySelector('#sos-lesson-root .vx')`)) && new RegExp(`${SCRIPT.scenes[q].step + 1} of`).test(s.count), [s.count, SCRIPT.scenes[q].step]);

  // Watching again: nothing is asked or recorded again.
  const before = await evalJs(`window.__exp`);
  await gesture(`document.querySelector('#sos-lesson-root [data-watch]').click(); true;`);
  await until(`!!document.querySelector('#sos-lesson-root .vx-frame .vx-scene')`, 8000);
  ex = await evalJs(`window.__exp`);
  t('watching again costs nothing', ex.asks.t3 === before.asks.t3 && ex.tts === before.tts, [before, ex]);
  t('it resumes at the step she was on', (await vx()).kind === 'question', await vx());
  await evalJs(`window.__sosVideoSpeedup = 40; true;`);
  await seekScene(KINDS.length - 1, 0.9);
  if ((await vx()).play === 'Play') await key(' ');
  const ended = await until(`!!(document.querySelector('#sos-lesson-root [data-vx-end]') && !document.querySelector('#sos-lesson-root [data-vx-end]').hidden)`, 15000);
  t('it plays to the end card', ended, await vx());
  t('the end card offers the next topic and a remake', await evalJs(`/next topic/i.test(document.querySelector('#sos-lesson-root [data-vx-end]').textContent) && /Remake/.test(document.querySelector('#sos-lesson-root [data-vx-end]').textContent)`));
  await wait(1700);
  const prog = await evalJs(`window.SOS.breakdown.peek('${V}').topics.find(function(x){ return x.id === 't3'; }).progress || {}`);
  t('watching to the end finishes the topic', prog.done === true, prog);
  await evalJs(`Array.from(document.querySelectorAll('#sos-lesson-root [data-vx-act]')).find(function(b){ return /Back to the lesson/.test(b.textContent); }).click(); true;`);
  await wait(200);
  t('"Back to the lesson" returns to the reader', !(await evalJs(`!!document.querySelector('#sos-lesson-root .vx')`)));

  // A rewritten lesson: Watch says the new video is on the way; "Make it now" makes it.
  await evalJs(`window.SOS.breakdown.setExplainer('${V}', 't3', { lessonHash: 'old' }).then(function(){ return true; })`);
  await gesture(`document.querySelector('#sos-lesson-root [data-watch]').click(); true;`);
  const staleCard = await until(`!!document.querySelector('#sos-lesson-root [data-vx-now]') && !!document.querySelector('#sos-lesson-root [data-vx-old]')`, 5000);
  t('a lesson changed since its video says the new one is on the way', staleCard && /on the way/.test(await evalJs(`document.querySelector('#sos-lesson-root .vx-make').textContent`)));
  await evalJs(`document.querySelector('#sos-lesson-root [data-vx-now]').click(); true;`);
  const remade = await until(`!!document.querySelector('#sos-lesson-root .vx-frame .vx-scene')`, 15000);
  ex = await evalJs(`window.__exp`);
  t('"Make it now" makes it, then it plays', remade && ex.asks.t3 === 2, ex);
  await key('Escape'); await wait(200);

  // No bridge here (the phone): videos are made on the PC.
  await evalJs(`window.__exp.bridge = false; true;`);
  await evalJs(`window.SOS.lessonUi.open('${FID}', window.SOS.breakdown.peek('${FID}').topics[0].id, { watch: true }); true;`);
  t('on a device without the bridge, Watch says the PC makes it', await until(`/made automatically on your PC/.test((document.querySelector('#sos-lesson-root .vx-make')||{}).textContent || '')`, 5000));
  await key('Escape'); await wait(200);
  await evalJs(`window.__exp.bridge = true; window.__sosVideoSpeedup = 0; true;`);

  // The topic row's Watch box (the first document's panel, rendered above).
  const row = await evalJs(`(function(){ var b = document.querySelector('[data-bd-panel="${FID}"] [data-watch]'); if (!b) return false; b.click(); return true; })()`);
  await wait(600);
  t('the topic row\'s Watch opens the video screen', row && await evalJs(`!!document.querySelector('#sos-lesson-root [data-vid-host]')`), row);
  await key('Escape'); await wait(200);

  // Screenshots for a look: scratch dir from the env, never the repo.
  const dir = process.env.SOS_SHOTS;
  if (dir) {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(dir, { recursive: true });
    for (const x of shots) writeFileSync(resolve(dir, x.name + '.png'), Buffer.from(x.data, 'base64'));
    console.log(`  (screenshots in ${dir})`);
  }
}

const errs = events
  .filter(e => e.method === 'Runtime.exceptionThrown')
  .map(e => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text || '?')
  .filter(e => !/firebase|firestore|net::|Failed to load resource|recaptcha|appCheck|installations|FirebaseError|gstatic|ERR_/i.test(e));
t('no uncaught exceptions', errs.length === 0, errs.slice(0, 4));

// Leave nothing behind for the next run.
await evalJs(`(function(){
  for (var i = classes.length - 1; i >= 0; i--) if (classes[i].id === 'bd1') classes.splice(i, 1);
  localStorage.removeItem('studyos_cards_bd1'); localStorage.removeItem('studyos_ai_v1');
})(); true;`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
