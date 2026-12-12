// Tests for Assignment prep: js/modules/assignment-prep.js.
//
// The cases this file exists for:
//
//   "the prompts never ask for the work itself"
//       Her line (2026-12-12): prep and a draft check, the AI never writes
//       the deliverable. The brief, the check and the folder's CLAUDE.md say so.
//
//   "a changed item is marked stale and pushed once"
//       The change watch compares the item's hash; the same change read
//       twice is one push, not two.
//
//   "the first news read only learns"
//       Otherwise every announcement already on D2L would push on day one.
//
//   "nothing unchanged is written"
//       The pass runs daily; an unchanged document and an already-scheduled
//       reminder cost no Firestore write (rulebook 20).
//
// Every provider and the bridge are stubbed; nothing here reaches D2L or a model.
// Run with:  node scripts/test-assignment-prep.mjs
let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 400))); }
};

// ── Stubs ─────────────────────────────────────────────────────────────────
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => mem.delete(k),
};
const NOW = Date.parse('2026-12-12T12:00:00');
const HOUR = 3600e3, DAYMS = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const cls = { id: 'c1', name: 'Data Structures', code: 'CS3305', modules: [] };
let tasks = [];
const done = [];
const reminders = [], canceled = [];
let cloud = {};                     // the Firestore document
let writes = 0;
let calls = [];                     // bridge calls
let bridgeAnswer = () => ({ ok: true });
const titleKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
globalThis.window = {
  STUDYOS_CONFIG: { cloudflare: { ai: { enabled: true, baseUrl: 'http://127.0.0.1:8781', site: 'claude' } } },
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  _sosBridge: {
    getClasses: () => [cls], getEvents: () => [], getTasks: () => tasks, getNotes: () => [],
    getKsu: () => ({ modules: [] }), getModules: () => [], getSnapshot: () => null, subscribe: () => () => {},
    setTaskDone: (id, v) => { const x = tasks.find((y) => y.id === id); if (!x) return false; x.done = v; done.push(id); return true; },
  },
  sosD2LBridge: {
    on: () => true, host: () => 'kennesaw.view.usg.edu', mappedOus: () => ['4034534'], titleKey,
    map: () => ({ courses: { ou4034534: { enabled: true, classId: 'c1' } }, files: {} }),
    call: async (path, body) => { calls.push({ path, body }); return bridgeAnswer(path, body); },
    take: async () => null,
  },
  thScheduleNotif: (r) => { reminders.push(r); },
  thCancelNotif: (id) => { canceled.push(id); },
  _fbLoadAssignPrep: async () => JSON.parse(JSON.stringify(cloud)),
  _fbSaveAssignPrep: async (d) => { writes++; cloud = JSON.parse(JSON.stringify(d)); return true; },
};
globalThis.CustomEvent = class { constructor(ty, i) { this.type = ty; this.detail = (i || {}).detail; } };

let aiCalls = [];
let aiReply = '';
globalThis.fetch = async (url, init = {}) => {
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  aiCalls.push({ url: String(url), body });
  return new Response(JSON.stringify({ model: 'claude/free', choices: [{ message: { content: aiReply }, finish_reason: 'stop' }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const ai = await import(new URL('../StudyOS/js/modules/ai.js', import.meta.url).href);
const ap = await import(new URL('../StudyOS/js/modules/assignment-prep.js', import.meta.url).href);
ai.setSleep(async () => {});
ai.saveSettings({ provider: 'orca', keys: { orca: 'orca_sk_x' }, baseUrl: { orca: 'https://orca.test/v1' },
  orcaPick: 'claude/free', orcaModels: { list: [
    { backend_key: 'claude/free', display_name: 'Claude (browser)', provider_model_id: 'claude-web', routable: true, why: '', browser: true },
  ], detectedAt: Date.now() } });

const BRIEF = [
  '## What is asked', 'Build a binary search tree with insert and delete.',
  '## Hand in', '- BST.java', '- A README',
  '## Checklist', '- [ ] insert works (10 points)', '- [ ] delete handles two children (15 points)', '- [ ] README explains the tests',
  '## Read first', '- Lecture 9 Trees.pdf',
  '## Plan', 'Estimate: 6 hours', '1. Monday: insert and tests', '2. Wednesday: delete',
  '## Ask the professor', '- Is recursion required?',
].join('\n');

// ── Small helpers ─────────────────────────────────────────────────────────
console.log('\nformat');
t('dates read like Thursday, November 12, 1:48 PM', ap.fmtWhen(Date.parse('2026-11-12T13:48:00')) === 'Thursday, November 12, 1:48 PM',
  ap.fmtWhen(Date.parse('2026-11-12T13:48:00')));
t('4h ago', ap.ago(NOW - 4 * HOUR, NOW) === '4h ago');
t('2d ago', ap.ago(NOW - 2 * DAYMS, NOW) === '2d ago');
t('in 3d', ap.ago(NOW + 3 * DAYMS, NOW) === 'in 3d');
t('graded unless it says otherwise', ap.isGraded({ title: 'Lab 3' }) && !ap.isGraded({ title: 'Practice quiz (not graded)' }));
t('a quiz is an exam; so is a midterm assignment', ap.isExam({ tool: 'quiz', title: 'Quiz 1' }) && ap.isExam({ tool: 'assignment', title: 'Midterm project' }) &&
  !ap.isExam({ tool: 'assignment', title: 'Lab 3' }));

console.log('\nparseBrief');
const pb = ap.parseBrief(BRIEF);
t('checklist bullets, boxes dropped', JSON.stringify(pb.checklist) === JSON.stringify(['insert works (10 points)', 'delete handles two children (15 points)', 'README explains the tests']), pb.checklist);
t('the estimate from the plan', pb.estimate === '6 hours', pb.estimate);
t('the questions', pb.questions.length === 1 && pb.questions[0] === 'Is recursion required?', pb.questions);
t('"None." is no question', ap.parseBrief('## Ask the professor\n- None.').questions.length === 0);
t('the section titles', pb.sections.join('|') === 'What is asked|Hand in|Checklist|Read first|Plan|Ask the professor', pb.sections);
t('covered modules, quotes dropped', JSON.stringify(ap.parseBrief('## Covered modules\n- "Module 3: Trees"\n- Module 4').covered) === JSON.stringify(['Module 3: Trees', 'Module 4']));

console.log('\nstripCode');
const long = 'Fix this:\n```java\nint a;\nint b;\nint c;\nint d;\n```\nDone.';
t('a code block over three lines goes', !/int c/.test(ap.stripCode(long)) && /Code removed/.test(ap.stripCode(long)), ap.stripCode(long));
t('a short one stays', /int a;/.test(ap.stripCode('See:\n```\nint a;\n```\n')));
t('text around it stays', /Fix this:/.test(ap.stripCode(long)) && /Done\./.test(ap.stripCode(long)));

console.log('\ntaskFor and d2lIdOf');
const rec0 = { key: '4034534_db100', ou: '4034534', id: 'db100', title: 'Lab 3: BST', classId: 'c1' };
t('by the D2L id', ap.taskFor(rec0, [{ id: 'x', name: 'Other', _d2l: { o: 'db100', ou: '4034534' } }], 'c1', titleKey).id === 'x');
t('by class and title', ap.taskFor(rec0, [{ id: 'y', name: 'Lab 3 - BST', classId: 'c1', _d2l: { o: '' } }], 'c1', titleKey).id === 'y');
t('not a task she made by hand', ap.taskFor(rec0, [{ id: 'z', name: 'Lab 3: BST', classId: 'c1' }], 'c1', titleKey) === null);
t('another course\'s same id is not it', ap.taskFor(rec0, [{ id: 'w', name: 'X', _d2l: { o: 'db100', ou: '999' } }], 'c1', null) === null);
const map = window.sosD2LBridge.map();
t('d2lIdOf: from _d2l', JSON.stringify(ap.d2lIdOf({ _d2l: { o: 'qi7', ou: '55' } }, map)) === '{"ou":"55","id":"qi7"}');
t('d2lIdOf: from the link in the notes', JSON.stringify(ap.d2lIdOf({ notes: 'https://x/d2l/lms/dropbox/user/folder_submit_files.d2l?db=4444&ou=4034316' }, map)) === '{"ou":"4034316","id":"db4444"}');
t('d2lIdOf: a discussion link', ap.d2lIdOf({ notes: 'https://x/d2l/le/4034316/discussions/topics/321/View' }, map).id === 'tp321');
t('d2lIdOf: the class\'s course when the notes say nothing', ap.d2lIdOf({ classId: 'c1', _d2l: { k: 'abc' } }, map).ou === '4034534');

console.log('\nwantsBuild');
const due3 = iso(NOW + 3 * DAYMS);
const task = { id: 't1', name: 'Lab 3: BST', classId: 'c1', done: false, _d2l: { o: 'db100', ou: '4034534' } };
t('due in 3 days, no prep: build', ap.wantsBuild({ ...rec0, due: due3, hash: 'h1' }, task, NOW));
t('no task: no build', !ap.wantsBuild({ ...rec0, due: due3, hash: 'h1' }, null, NOW));
t('a done task: no build', !ap.wantsBuild({ ...rec0, due: due3, hash: 'h1' }, { ...task, done: true }, NOW));
t('due in 9 days: not yet', !ap.wantsBuild({ ...rec0, due: iso(NOW + 9 * DAYMS), hash: 'h1' }, task, NOW));
t('past due: no build', !ap.wantsBuild({ ...rec0, due: iso(NOW - HOUR), hash: 'h1' }, task, NOW));
t('submitted: no build', !ap.wantsBuild({ ...rec0, due: due3, hash: 'h1', submitted: true }, task, NOW));
t('a current prep: no build', !ap.wantsBuild({ ...rec0, due: due3, hash: 'h1', prep: { md: 'x', hash: 'h1', stale: '' } }, task, NOW));
t('a stale prep: build', ap.wantsBuild({ ...rec0, due: due3, hash: 'h2', prep: { md: 'x', hash: 'h1', stale: 'the files' } }, task, NOW));
t('a failed ask waits a day', !ap.wantsBuild({ ...rec0, due: due3, hash: 'h1', prep: { failedHash: 'h1', failedAt: NOW - HOUR } }, task, NOW));
t('then tries again', ap.wantsBuild({ ...rec0, due: due3, hash: 'h1', prep: { failedHash: 'h1', failedAt: NOW - 25 * HOUR } }, task, NOW));

// ── merge: change watch and announcements ─────────────────────────────────
console.log('\nmerge');
const classOf = (ou) => (ou === '4034534' ? cls : null);
const item = (o = {}) => ({ ou: '4034534', tool: 'assignment', id: 'db100', title: 'Lab 3: BST', due: due3, points: 20,
  url: 'https://kennesaw.view.usg.edu/d2l/lms/dropbox/user/folder_submit_files.d2l?db=100&ou=4034534',
  hash: 'h1', instructions: 'Build a BST.', sources: [{ topicId: 9, title: 'Lab 3 directions', ext: 'pdf', kind: 'pdf', role: 'spec', modified: 1 }],
  submitted: false, ...o });
const doc = { v: 1, items: {}, seen: {} };
let pushes = ap.merge(doc, { items: [item(), { ...item(), ou: '777', id: 'db1' }], news: { 4034534: [{ id: 'n1', title: 'Welcome', items: ['db100'] }] } }, classOf, NOW);
t('the matched course\'s item is kept', !!doc.items['4034534_db100'] && Object.keys(doc.items).length === 1);
t('a course with no class is skipped', !doc.items['777_db1']);
t('the first news read only learns', pushes.length === 0 && doc.seen['4034534'].includes('n1'), pushes);
const rec = doc.items['4034534_db100'];
rec.prep = { md: BRIEF, hash: 'h1', from: ap.fromOf(rec), stale: '' };
pushes = ap.merge(doc, { items: [item()], news: {} }, classOf, NOW);
t('same hash: nothing pushed, not stale', pushes.length === 0 && rec.prep.stale === '');
pushes = ap.merge(doc, { items: [item({ hash: 'h2', instructions: 'Build an AVL tree.' })], news: {} }, classOf, NOW);
t('a new hash: stale, named', rec.prep.stale === 'the instructions', rec.prep.stale);
t('and pushed once', pushes.length === 1 && /Changed on D2L: Lab 3/.test(pushes[0].title), pushes);
pushes = ap.merge(doc, { items: [item({ hash: 'h2', instructions: 'Build an AVL tree.' })], news: {} }, classOf, NOW);
t('the same change read again: no second push', pushes.length === 0);
pushes = ap.merge(doc, { items: [item({ hash: 'h3', instructions: 'Build an AVL tree.', due: iso(NOW + 4 * DAYMS) })], news: {} }, classOf, NOW);
t('a moved due date is named', /the due date/.test(rec.prep.stale) && pushes.length === 1, rec.prep.stale);
rec.prep.stale = '';
pushes = ap.merge(doc, { items: [item({ hash: 'h3', due: iso(NOW + 4 * DAYMS) })],
  news: { 4034534: [{ id: 'n1', title: 'Welcome', items: ['db100'] }, { id: 'n2', title: 'Lab 3 extended', text: 'Now due Friday.', items: ['db100'] }] } }, classOf, NOW);
t('a new announcement naming it: pushed, attached, stale', pushes.length === 1 && /Lab 3 extended/.test(pushes[0].title) &&
  rec.news[0].id === 'n2' && rec.prep.stale === 'an announcement', { pushes, stale: rec.prep.stale });
pushes = ap.merge(doc, { items: [item({ hash: 'h3', due: iso(NOW + 4 * DAYMS) })],
  news: { 4034534: [{ id: 'n2', title: 'Lab 3 extended', items: ['db100'] }] } }, classOf, NOW);
t('the same announcement again: nothing', pushes.length === 0);

console.log('\nprompts');
const bp = ap.briefPrompt(rec, cls, { texts: [{ title: 'Lab 3 directions', text: 'Implement insert.' }] });
t('the brief never does the work', /Never do the work itself/.test(bp) && /no solutions/.test(bp) && /no code that solves any part/.test(bp));
t('the brief asks for the six sections', ['## What is asked', '## Hand in', '## Checklist', '## Read first', '## Plan', '## Ask the professor'].every((h) => bp.includes(h)));
t('the course file is in the ask', bp.includes('Implement insert.'));
t('the announcement is in the ask', bp.includes('Now due Friday.'));
const ep = ap.briefPrompt({ ...rec, tool: 'quiz', title: 'Quiz 4' }, cls, { modules: [{ id: 1, title: 'Module 3: Trees' }, { id: 2, title: 'Module 4: Heaps' }] });
t('an exam asks for its covered modules, from the list', ep.includes('## Covered modules') && ep.includes('Module 3: Trees | Module 4: Heaps') && !ep.includes('## Hand in'));
const cp = ap.checkPrompt({ ...rec, prep: { md: BRIEF, checklist: pb.checklist } }, cls, [{ name: 'BST.java', text: 'class BST {}' }]);
t('the draft check never writes the fix', /NEVER write corrected code/.test(cp) && cp.includes('class BST {}') && cp.includes('- insert works (10 points)'));
const cf = ap.claudeFile({ ...rec, prep: { md: BRIEF, checklist: pb.checklist } }, cls);
t('the folder\'s CLAUDE.md is tutor mode', /tutor mode/.test(cf) && /Never write the graded solution/.test(cf));

// ── prune ─────────────────────────────────────────────────────────────────
console.log('\nprune');
const pd = { v: 1, items: {}, seen: {} };
for (let i = 0; i < 40; i++) pd.items['k' + i] = { key: 'k' + i, due: iso(NOW + (i - 5) * DAYMS) };
pd.items.old = { key: 'old', due: iso(NOW - 8 * DAYMS) };
pd.items.nodate = { key: 'nodate', due: '' };
ap.prune(pd, NOW);
t('a week past due and undated items go', !pd.items.old && !pd.items.nodate);
t('capped at 30, the furthest out kept', Object.keys(pd.items).length === 30 && !!pd.items.k39 && !pd.items.k0);
const big = { v: 1, seen: {}, items: {
  past: { key: 'past', due: iso(NOW - DAYMS), prep: { md: 'x'.repeat(400000) }, check: { md: 'y'.repeat(100000) } },
  soon: { key: 'soon', due: iso(NOW + DAYMS), prep: { md: 'z'.repeat(300000) } },
} };
ap.prune(big, NOW);
t('too big: the oldest lose their check, then a past brief', !big.items.past.check && !big.items.past.prep && !!big.items.soon.prep,
  { size: JSON.stringify(big).length });

// ── applyDone ─────────────────────────────────────────────────────────────
console.log('\napplyDone');
const realNow = Date.now();
const ad = { v: 1, seen: {}, items: {
  a: { key: 'a', ou: '4034534', id: 'db1', title: 'Lab 1', classId: 'c1', due: iso(realNow + 3 * DAYMS), submitted: true },
  b: { key: 'b', ou: '4034534', id: 'db2', title: 'Lab 2', classId: 'c1', due: iso(realNow + 3 * DAYMS), submitted: false },
} };
tasks = [
  { id: 'ta', name: 'Lab 1', classId: 'c1', done: false, _d2l: { o: 'db1', ou: '4034534' } },
  { id: 'tb', name: 'Lab 2', classId: 'c1', done: false, _d2l: { o: 'db2', ou: '4034534' } },
];
t('a submission seen ticks its task', ap.applyDone(ad, realNow) === 1 && tasks[0].done && done.includes('ta'));
t('an open item gets its 24-hour reminder', reminders.length === 1 && reminders[0].id === 'aprep_miss_b' &&
  /nothing submitted/.test(reminders[0].body) && Date.parse(reminders[0].notifyAt) === Date.parse(ad.items.b.due) - DAYMS, reminders);
ap.applyDone(ad, realNow);
t('the same reminder is not written again', reminders.length === 1);
ad.items.b.submitted = true;
ap.applyDone(ad, realNow);
t('submitted: the reminder is canceled', canceled.includes('aprep_miss_b') && ad.items.b.alert === 0);

// ── The pass, end to end (bridge and model stubbed) ───────────────────────
console.log('\nauto');
cloud = {};
writes = 0;
tasks = [{ id: 't1', name: 'Lab 3: BST', classId: 'c1', done: false, _d2l: { o: 'db100', ou: '4034534' } }];
const detail = { ok: true, items: [{ ...item({ due: iso(realNow + 3 * DAYMS), sources: [] }), texts: [{ title: 'Lab 3 directions', text: 'Implement insert and delete.' }] }],
  news: { 4034534: [] }, modules: { 4034534: [{ id: 1, title: 'Module 3: Trees' }] } };
bridgeAnswer = (path) => path === '/api/d2l/detail' ? detail
  : path === '/api/assign/workspace' ? { ok: true, path: 'C:\\Users\\x\\Documents\\StudyOS\\Data Structures\\Lab 3 BST' } : { ok: false };
aiReply = '````markdown\n' + BRIEF + '\n````';
let res = await ap.auto({});
const got = ap.current() && ap.current().items['4034534_db100'];
t('one item read, one brief written', res.built === 1 && got && got.prep && got.prep.checklist.length === 3, res);
t('one model ask, with the course file in it', aiCalls.length === 1 && JSON.stringify(aiCalls[0].body).includes('Implement insert and delete.'));
t('the folder was made and recorded', calls.some((c) => c.path === '/api/assign/workspace') && /Lab 3 BST$/.test(got.folder || ''));
t('the folder got BRIEF.md and tutor-mode CLAUDE.md', (() => { const w = calls.find((c) => c.path === '/api/assign/workspace'); return w && /Build a binary search tree/.test(w.body.brief) && /tutor mode/.test(w.body.claude); })());
t('the brief reached the cloud', !!(cloud.items && cloud.items['4034534_db100'] && cloud.items['4034534_db100'].prep.md));
res = await ap.auto({});
t('coming back within 30 minutes: no pass', res.skipped === 'ran recently', res);
const w0 = writes;
t('an unchanged document is not written', (await ap.saveNow()) === true && writes === w0);
mem.delete('sos_aprep_pass');
aiCalls = [];
res = await ap.auto({});
t('a second pass the same day: no D2L read, no ask', res.built === 0 && aiCalls.length === 0 &&
  calls.filter((c) => c.path === '/api/d2l/detail').length === 1, res);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
