// Tests for js/modules/breakdown.js — topics → lessons → flashcards.
//
// The cases this file exists for:
//
//   "a model's lesson is untrusted"
//       A check whose answer is not one of its choices can never be marked
//       right; a lesson of only checks teaches nothing (SOLO's rule). Both are
//       caught here, not in front of her.
//
//   "a failed key stops the run"
//       A bad key fails every topic identically. Running the rest would spend
//       a request per topic to learn the same thing twelve times.
//
//   "two devices never lose each other's topics"
//       Merging is newest-wins PER TOPIC, not per document.
//
//   "flashcards land in the review deck, grouped per topic"
//       noteId 'topic_<fileId>_<topicId>' — so a topic's review, a document's
//       review, and a regenerate that keeps reviewed cards all work.
//
// Providers are stubbed at fetch — nothing here reaches a real API.
// Run with:  node scripts/test-breakdown.mjs
let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra == null ? '' : '\n       ' + JSON.stringify(extra).slice(0, 400))); }
};

// ── Stubs ─────────────────────────────────────────────────────────────────
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const FILE = { id: 'f1', name: 'Lecture 4.pdf', mime: 'application/pdf', fileId: 'f1' };
const classes = [{ id: 'c1', name: 'Databases', code: 'CS 3410',
  modules: [{ id: 'm1', name: 'Lectures', type: 'documents', files: [FILE], prompts: [], notes: [] }] }];
const docsSaved = [];
const summaries = [];
const listeners = {};
globalThis.window = {
  STUDYOS_CONFIG: { cloudflare: { ai: { enabled: false } } },
  addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
  removeEventListener() {},
  dispatchEvent(e) { (listeners[e.type] || []).forEach((fn) => fn(e)); return true; },
  _sosBridge: {
    getClasses: () => classes, getEvents: () => [], getTasks: () => [], getNotes: () => [],
    getKsu: () => ({ modules: [] }), getModules: () => [], getSnapshot: () => null, subscribe: () => () => {},
    resolveBlob: async () => new Blob(['%PDF-1.4 fake'], { type: 'application/pdf' }),
    setFileStudy: (classId, moduleId, fileId, s) => summaries.push({ classId, moduleId, fileId, s }),
  },
  _fbSaveDoc: (path, payload) => docsSaved.push({ path, payload: JSON.parse(JSON.stringify(payload)) }),
  _fbSaveCards: () => {},
};
globalThis.CustomEvent = class { constructor(t, i) { this.type = t; this.detail = (i || {}).detail; } };
globalThis.FileReader = class {
  readAsDataURL(blob) {
    blob.arrayBuffer().then((b) => {
      this.result = 'data:application/pdf;base64,' + Buffer.from(b).toString('base64');
      this.onload && this.onload();
    });
  }
};
// No IndexedDB in Node: the store must work without its local cache.
globalThis.indexedDB = { open() { const r = {}; setTimeout(() => r.onerror && r.onerror(), 0); return r; } };

let calls = [];
let responder = null;
globalThis.fetch = async (url, init = {}) => {
  const body = JSON.parse(init.body || '{}');
  calls.push({ url: String(url), body });
  return responder(body);
};
const reply = (obj) => new Response(JSON.stringify({ choices: [{ message: { content: typeof obj === 'string' ? obj : JSON.stringify(obj) }, finish_reason: 'stop' }] }), { status: 200 });

const bd = await import(new URL('../StudyOS/js/modules/breakdown.js', import.meta.url).href);
const ai = await import(new URL('../StudyOS/js/modules/ai.js', import.meta.url).href);
const cs = await import(new URL('../StudyOS/js/modules/cheat-sheet.js', import.meta.url).href);
const deck = await import(new URL('../StudyOS/js/modules/deck.js', import.meta.url).href);
bd.setLessonFormat('v1'); // these cases pin the v1 lesson writer; v2 has its own section at the end

// ── Validation ────────────────────────────────────────────────────────────
console.log('\nvalidateTopics');
{
  const r = bd.validateTopics({ topics: [
    { title: 'Keys', summary: 's', style: 'definitions', key_points: ['superkey', ''], pages: '3-5' },
    { title: '', summary: 'untitled' },
    { title: 'Joins', style: 'weird' },
  ] });
  t('drops an untitled topic', r.value.topics.length === 2, r);
  t('an unknown style falls back to concept', r.value.topics[1].style === 'concept');
  t('empty key points are dropped', r.value.topics[0].key_points.length === 1);
  t('no topics is an error', !!bd.validateTopics({ topics: [] }).error);
  t('at most 15 topics', bd.validateTopics({ topics: Array.from({ length: 30 }, (_, i) => ({ title: 'T' + i })) }).value.topics.length === 15);
}

console.log('\nvalidateLesson');
const GOOD = {
  blocks: [
    { kind: 'read', title: 'What a key is', markdown: 'A **key** identifies a row.', steps: [], questions: [], points: [] },
    { kind: 'steps', title: 'Find the key', markdown: '', steps: [{ title: 'List attributes', body: 'Write them down.' }, { title: '', body: '' }], questions: [], points: [] },
    { kind: 'check', title: 'Check', markdown: '', steps: [], points: [], questions: [
      { q: 'Which is minimal?', choices: ['Superkey', 'Candidate key', 'Candidate key'], answer: ' candidate  KEY ', explanation: 'Minimal by definition.' },
      { q: 'Answer not offered', choices: ['A', 'B'], answer: 'C', explanation: '' },
      { q: 'One choice only', choices: ['A'], answer: 'A', explanation: '' },
    ] },
    { kind: 'poem', title: 'x', markdown: 'nope' },
    { kind: 'recap', title: 'Recap', markdown: '', steps: [], questions: [], points: ['Keys identify rows.'] },
  ],
  flashcards: [
    { front: 'What is a candidate key?', back: 'A minimal superkey.' },
    { front: 'what is a candidate key?', back: 'dup' },
    { front: 'Same', back: 'same' },
    { front: '', back: 'x' },
  ],
};
{
  const r = bd.validateLesson(GOOD);
  const kinds = r.value.blocks.map((b) => b.kind);
  t('unknown kinds dropped, known kept in order', kinds.join() === 'read,steps,check,recap', kinds);
  t('empty steps dropped', r.value.blocks[1].steps.length === 1);
  const qs = r.value.blocks[2].questions;
  t('a question whose answer is not a choice is dropped', qs.length === 1, qs);
  t('duplicate choices collapse', qs[0].choices.length === 2, qs[0].choices);
  t('a loosely-typed answer is matched and stored EXACTLY', qs[0].answer === 'Candidate key', qs[0].answer);
  t('flashcards deduped, blank/self-answering ones dropped', r.value.flashcards.length === 1, r.value.flashcards);
  t('all checks and no teaching is rejected',
    !!bd.validateLesson({ blocks: [GOOD.blocks[2]], flashcards: GOOD.flashcards }).error);
  t('no flashcards is rejected', !!bd.validateLesson({ blocks: GOOD.blocks, flashcards: [] }).error);
}

console.log('\nfigures in a lesson');
{
  const fig = (page, svg = '', title = 'A figure') => ({ kind: 'figure', title, markdown: '', steps: [], questions: [], points: [], page, svg });
  const SVG = '<svg viewBox="0 0 10 10"><rect width="5" height="5" fill="#000"/><text x="1" y="9">CPU</text></svg>';
  const lesson = (...figs) => ({ blocks: [GOOD.blocks[0], ...figs, GOOD.blocks[4]], flashcards: GOOD.flashcards });
  const kept = (o, opts) => bd.validateLesson(o, opts).value.blocks.filter((b) => b.kind === 'figure');

  const pages = kept(lesson(fig(6), fig(9), fig('6'), fig(6, '', 'again')), { figurePages: [6], allowFigures: true });
  t('a figure page is kept; a non-figure page, a string page and a second copy are dropped',
    pages.length === 1 && pages[0].page === 6 && pages[0].title === 'A figure', pages);
  t('without allowFigures every figure is dropped (a gap follow-up adds none)',
    kept(lesson(fig(6), fig(0, SVG)), { figurePages: [6] }).length === 0 && kept(lesson(fig(6)), undefined).length === 0);

  const drawn = kept(lesson(fig(0, SVG)), { allowFigures: true });
  t('a clean drawing is kept, with an xmlns added', drawn.length === 1 && drawn[0].svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox'), drawn);
  for (const [name, bad] of [
    ['<script>', '<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>'],
    ['an onload= handler', '<svg viewBox="0 0 1 1" onload="alert(1)"></svg>'],
    ['an outside <image>', '<svg viewBox="0 0 1 1"><image href="http://evil.test/x.png"/></svg>'],
    ['an outside href', '<svg viewBox="0 0 1 1"><a href="http://evil.test"><rect/></a></svg>'],
    ['<foreignObject>', '<svg viewBox="0 0 1 1"><foreignObject><div>x</div></foreignObject></svg>'],
    ['an outside url()', '<svg viewBox="0 0 1 1"><rect fill="url(http://evil.test/p)"/></svg>'],
    ['a non-SVG', '<div>not a drawing</div>'],
    ['an SVG over 12 KB', '<svg viewBox="0 0 1 1">' + '<rect/>'.repeat(2000) + '</svg>'],
  ]) t(`a drawing with ${name} is dropped`, kept(lesson(fig(0, bad)), { allowFigures: true }).length === 0);
  t('an internal reference (#id) is fine',
    kept(lesson(fig(0, '<svg viewBox="0 0 1 1"><defs><marker id="a"/></defs><path marker-end="url(#a)"/><use href="#a"/></svg>')), { allowFigures: true }).length === 1);
  t('at most 2 drawings', kept(lesson(fig(0, SVG), fig(0, SVG), fig(0, SVG)), { allowFigures: true }).length === 2);
  const redraw = kept(lesson(fig(9, SVG), fig(6, SVG)), { figurePages: [6], allowFigures: true });
  t('a drawing that claims a non-figure page keeps no page; one that redraws a figure page keeps it',
    redraw.length === 2 && redraw[0].page === 0 && redraw[1].page === 6, redraw);
  t('figures are not teaching: figures + checks alone are rejected',
    !!bd.validateLesson({ blocks: [fig(6), GOOD.blocks[2]], flashcards: GOOD.flashcards }, { figurePages: [6], allowFigures: true }).error);

  const base = [GOOD.blocks[0], { kind: 'recap', points: ['x'] }];
  const placed = bd.placeFigures(base, [3, 6]);
  t('a figure page the lesson did not show is added before the recap',
    placed.map((b) => b.kind + (b.page || '')).join() === 'read,figure3,figure6,recap', placed.map((b) => b.kind));
  t('a page the lesson shows is not added again',
    bd.placeFigures([fig(6), ...base], [6]).filter((b) => b.kind === 'figure').length === 1);
  t('a drawing that redraws page 6 covers it', bd.placeFigures([{ ...fig(6, SVG) }, ...base], [6]).filter((b) => b.kind === 'figure').length === 1);
  t('no figure pages, nothing added', bd.placeFigures(base, []) === base);
}

console.log('\nprompts');
{
  const all = [{ id: 'a', title: 'Keys', style: 'procedure', key_points: ['find the closure'], summary: 's', pages: '3' },
               { id: 'b', title: 'Joins' }];
  const p = bd.lessonPrompt({ className: 'CS 3410', sourceName: 'L4.pdf', topic: all[0], index: 0, all });
  t('the style decides the shape', p.includes(bd.STYLE_GUIDE.procedure));
  t('the checklist is in the prompt', p.includes('find the closure'));
  t('the other topics are named so they are not taught twice', p.includes('- Joins'));
  t('flashcard rules are in the prompt, with a budget', /cards worth remembering/.test(p) && /Budget: between \d+ and \d+ cards/.test(p), p.slice(p.indexOf('FLASHCARDS'), p.indexOf('FLASHCARDS') + 120));
  t('the gap-fill prompt asks for no flashcards', /No flashcards/.test(bd.gapsPrompt({ sourceName: 'x', topic: all[0], missing: [{ page: 1, text: 'a line' }] })));
  t('the topics prompt asks for full coverage', /Cover the whole document with no gaps/.test(bd.topicsPrompt({ sourceName: 'x' })));
  t('without figure pages, a lesson may still draw — but is offered no page to show',
    /Draw a diagram/.test(p) && !/"page": a figure page/.test(p) && !/has a figure on page/.test(p));
  const pf = bd.lessonPrompt({ className: '', sourceName: 'L4.pdf', topic: all[0], index: 0, all, figurePages: [3, 6] });
  t('with figure pages, the lesson is told which pages to show or redraw',
    /"page": a figure page/.test(pf) && /has a figure on pages 3, 6 of this topic/.test(pf) && /the page you are redrawing/.test(pf));

  // Her own prompt is ADDED before the reply format, never in place of it.
  const MINE = 'Stress the distinctions; my exam is multiple choice.';
  const tp = bd.topicsPrompt({ sourceName: 'x' });
  const gp = bd.gapsPrompt({ sourceName: 'x', topic: all[0], missing: [{ page: 1, text: 'a line' }] });
  const withMine = [
    bd.topicsPrompt({ sourceName: 'x', instructions: MINE }),
    bd.lessonPrompt({ className: 'CS 3410', sourceName: 'L4.pdf', topic: all[0], index: 0, all, instructions: MINE }),
    bd.gapsPrompt({ sourceName: 'x', topic: all[0], missing: [{ page: 1, text: 'a line' }], instructions: MINE }),
  ];
  t('no prompt of her own: every prompt is unchanged',
    !/STUDENT'S OWN/.test(tp + p + gp)
    && tp === bd.topicsPrompt({ sourceName: 'x', instructions: '  ' })
    && p === bd.lessonPrompt({ className: 'CS 3410', sourceName: 'L4.pdf', topic: all[0], index: 0, all, instructions: '' }));
  t('her prompt reaches the topics, lesson and gap-fill prompts', withMine.every((x) => x.includes(MINE)));
  t('...just before the reply format',
    withMine.every((x) => x.indexOf(MINE) > 0 && x.indexOf(MINE) < x.indexOf('Reply with ONE JSON object')));
  t('...which stay in full', /Cover the whole document with no gaps/.test(withMine[0]) && /cards worth remembering/.test(withMine[1]));
}

console.log('\nmergeDocs');
{
  const a = { fileId: 'f', updatedAt: 10, listedAt: 1, topics: [
    { id: 't1', title: 'A', status: 'ready', updatedAt: 9 }, { id: 't2', title: 'B', status: 'pending', updatedAt: 1 }] };
  const b = { fileId: 'f', updatedAt: 12, listedAt: 1, topics: [
    { id: 't1', title: 'A', status: 'writing', updatedAt: 5 }, { id: 't2', title: 'B', status: 'ready', updatedAt: 11 }] };
  const m = bd.mergeDocs(a, b);
  t('each topic keeps its newest copy', m.topics[0].status === 'ready' && m.topics[1].status === 'ready', m.topics);
  const relisted = { fileId: 'f', updatedAt: 20, listedAt: 15, topics: [{ id: 't9', title: 'New', updatedAt: 20 }] };
  t('a re-listed breakdown drops the old run\'s topics', bd.mergeDocs(a, relisted).topics.map((x) => x.id).join() === 't9');
}

// ── A full run against a stubbed provider ─────────────────────────────────
console.log('\nrun — end to end');
// These runs predate the document checks: no page text, so none apply.
bd.setPageReader(async () => null);
ai.saveSettings({ provider: 'openai', keys: { openai: 'sk' }, models: { openai: 'm' }, baseUrl: { openai: 'https://x.test/v1' } });
const TOPICS = { topics: [
  { title: 'Keys', summary: 'Superkeys and candidate keys', style: 'definitions', key_points: ['superkey'], pages: '1-3' },
  { title: 'Joins', summary: 'Inner and outer joins', style: 'procedure', key_points: ['inner join'], pages: '4-6' },
] };
const lessonFor = (title) => ({
  blocks: [{ kind: 'read', title, markdown: `All about ${title}.`, steps: [], questions: [], points: [] }],
  flashcards: [{ front: `Define ${title}?`, back: `${title} explained.` }, { front: `Why ${title}?`, back: 'Because.' }],
});
let broke = false;
responder = (body) => {
  const text = body.messages.find((m) => m.role === 'user').content.map((p) => p.text || '').join('');
  if (/Break it into the TOPICS/.test(text)) return reply(TOPICS);
  if (/malformed|could not be used/.test(text)) return reply(lessonFor('Joins'));
  if (/title: Joins/.test(text) && !broke) { broke = true; return reply('{"blocks": [oops, this answer is broken JSON but long enough to be worth a repair]}'); }
  const m = text.match(/title: (\w+)/);
  return reply(lessonFor(m ? m[1] : 'X'));
};
calls = [];
const doc = await bd.run('c1', 'm1', FILE);
t('the breakdown finished', doc.status === 'ready', { status: doc.status, error: doc.error });
t('two topics, both written', doc.topics.length === 2 && doc.topics.every((x) => x.status === 'ready'), doc.topics.map((x) => x.status));
t('topics keep the document\'s order', doc.topics.map((x) => x.title).join() === 'Keys,Joins');
t('1 topics call + 2 lessons + 1 repair', calls.length === 4, calls.length);
const fileParts = calls.map((c) => c.body.messages.find((m) => m.role === 'user').content.some((p) => p.type === 'file'));
t('every generation call carries the PDF (each is stand-alone)', fileParts.filter(Boolean).length === 3, fileParts);
t('the repair call does not', fileParts.filter((x) => !x).length === 1, fileParts);
const keysCards = deck.forClass('c1').filter((c) => c.sourceNoteId === bd.noteIdFor('f1', doc.topics[0].id));
t('flashcards landed in the review deck, per topic', keysCards.length === 2, deck.forClass('c1').map((c) => c.sourceNoteId));
t('cards belong to the source file\'s module', keysCards.every((c) => c.moduleId === 'm1'));
t('the whole document\'s cards are reachable by prefix', deck.byNotePrefix('c1', bd.notePrefixFor('f1')).length === 4);
t('card count recorded on the topic', doc.topics[0].cardCount === 2);
const lastSaved = docsSaved.filter((d) => d.path === 'studyos_topics/f1').pop();
t('synced to its OWN Firestore doc', !!lastSaved && lastSaved.payload.topics.length === 2, docsSaved.map((d) => d.path));
t('the synced doc holds the lessons', lastSaved.payload.topics[1].lesson.blocks[0].markdown === 'All about Joins.');
const lastSum = summaries.filter((s) => s.fileId === 'f1').pop();
t('the file gets a tiny summary for its row', lastSum && lastSum.s.status === 'ready' && lastSum.s.done === 2 && lastSum.s.total === 2, lastSum);
t('the summary is only written when it changes', summaries.length <= 6, summaries.map((s) => JSON.stringify(s.s)));

console.log('\nrun again — nothing is re-spent');
calls = [];
await bd.run('c1', 'm1', FILE);
t('a finished breakdown makes no requests', calls.length === 0, calls.length);

console.log('\nprogress');
bd.setProgress('f1', doc.topics[0].id, { block: 3, done: true });
t('progress is saved on the topic', bd.peek('f1').topics[0].progress.done === true);

console.log('\nher prompt, per document');
{
  const MINE = 'Explain it like I am new to databases.';
  const F = { id: 'f5', name: 'L6.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F);
  const textOf = (c) => c.body.messages.find((m) => m.role === 'user').content.map((x) => x.text || '').join('');
  calls = [];
  const d = await bd.run('c1', 'm1', F, { instructions: { text: MINE, promptId: 'p1', moduleId: 'pm1', name: 'Beginner' } });
  t('the breakdown finished under her prompt', d.status === 'ready', { s: d.status, e: d.error });
  t('it is saved on the document', d.instructions && d.instructions.text === MINE && d.instructions.name === 'Beginner');
  t('every ask carried it (topics + each lesson)', calls.length === 3 && calls.every((c) => textOf(c).includes(MINE)), calls.map(textOf).map((x) => x.includes(MINE)));
  const synced = docsSaved.filter((x) => x.path === 'studyos_topics/f5').pop();
  t('it syncs with the breakdown', synced && synced.payload.instructions.text === MINE);

  calls = [];
  await bd.regenerate('f5', d.topics[0].id, F);
  t('a retried topic is rewritten under the same prompt', calls.length >= 1 && calls.every((c) => textOf(c).includes(MINE)), calls.length);

  const F6 = { id: 'f6', name: 'L7.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F6);
  calls = [];
  const d6 = await bd.run('c1', 'm1', F6);
  t('a document run without one gets the built-in prompt only',
    !d6.instructions && calls.length > 0 && calls.every((c) => !/STUDENT'S OWN/.test(textOf(c))));
}

console.log('\na bad key stops the run');
const FILE2 = { id: 'f2', name: 'L5.pdf', mime: 'application/pdf' };
classes[0].modules[0].files.push(FILE2);
calls = [];
responder = (body) => {
  const text = body.messages.find((m) => m.role === 'user').content.map((p) => p.text || '').join('');
  if (/Break it into the TOPICS/.test(text)) {
    return reply({ topics: ['A', 'B', 'C', 'D', 'E'].map((x) => ({ title: 'Topic ' + x, summary: '', style: 'concept', key_points: [], pages: '' })) });
  }
  return new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 });
};
const d2 = await bd.run('c1', 'm1', FILE2);
t('the run is marked failed with the reason', d2.status === 'failed' && /key/i.test(d2.error), { s: d2.status, e: d2.error });
t('it stopped instead of trying every topic', calls.length <= 3, calls.length);

console.log('\nsetup problems never spend');
ai.saveSettings({ provider: 'openai', keys: { openai: '' } });
calls = [];
let threw = null;
try { await bd.run('c1', 'm1', { id: 'f3', name: 'x.pdf', mime: 'application/pdf' }); } catch (e) { threw = e; }
t('no key: refused with a setup error', threw && threw.kind === 'setup', threw && threw.message);
t('...before any request', calls.length === 0);
threw = null;
try { await bd.run('c1', 'm1', { id: 'f4', name: 'grades.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); } catch (e) { threw = e; }
t('a file that is not a PDF, Word or slides is refused with a clear message', threw && /PDF/.test(threw.message) && /Word/.test(threw.message), threw && threw.message);

console.log('\nslide decks go through the bridge as a PDF');
{
  const pipeline = await import(new URL('../StudyOS/js/modules/pipeline.js', import.meta.url).href);
  const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  t('.pptx / .ppt are breakable, a .xlsx or .txt is not',
    pipeline.isBreakable({ name: 'Ch 2.pptx', mime: PPTX }) && pipeline.isBreakable({ name: 'old.ppt', mime: '' })
    && !pipeline.isBreakable({ name: 'grades.xlsx', mime: '' }) && !pipeline.isBreakable({ name: 'notes.txt', mime: 'text/plain' }));
  t('a PDF is not treated as slides', !pipeline.isSlidesFile({ name: 'x.pdf', mime: 'application/pdf' }));

  ai.saveSettings({ provider: 'openai', keys: { openai: 'sk' }, models: { openai: 'm' }, baseUrl: { openai: 'https://x.test/v1' } });
  // No local bridge configured: refused before any request.
  calls = [];
  threw = null;
  const S1 = { id: 'fs1', name: 'Ch 2.pptx', mime: PPTX };
  classes[0].modules[0].files.push(S1);
  try { await bd.run('c1', 'm1', S1); } catch (e) { threw = e; }
  t('no bridge: a setup error naming the bridge', threw && threw.kind === 'setup' && /bridge/i.test(threw.message), threw && threw.message);
  t('...with no request at all', calls.length === 0, calls);

  const realFetch = globalThis.fetch;
  window.STUDYOS_CONFIG.cloudflare.ai.baseUrl = 'http://127.0.0.1:8781';
  const converts = [];
  let convertReply = () => new Response('%PDF-1.7 converted', { status: 200, headers: { 'Content-Type': 'application/pdf' } });
  globalThis.fetch = async (url, init = {}) => {
    if (/\/api\/convert\/pdf$/.test(String(url))) { converts.push(JSON.parse(init.body)); return convertReply(); }
    return realFetch(url, init);
  };
  try {
    // PowerPoint missing on this PC: the bridge's error, and nothing asked.
    convertReply = () => new Response(JSON.stringify({ ok: false, error: 'PowerPoint is not installed on this PC' }), { status: 422 });
    calls = []; threw = null;
    try { await bd.run('c1', 'm1', S1); } catch (e) { threw = e; }
    t('a failed conversion stops the run with the bridge\'s reason', threw && threw.kind === 'setup' && /PowerPoint/.test(threw.message), threw && threw.message);
    t('...before any model request', calls.length === 0, calls.length);
    t('...and the deck was sent to the bridge', converts.length === 1 && converts[0].sourceName === 'Ch 2.pptx' && converts[0].fileB64);

    // Converted: the model gets the PDF, named as one.
    convertReply = () => new Response('%PDF-1.7 converted', { status: 200 });
    calls = [];
    responder = () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 });
    const S2 = { id: 'fs2', name: 'Ch 3.pptx', mime: PPTX };
    classes[0].modules[0].files.push(S2);
    try { await bd.run('c1', 'm1', S2); } catch (e) { /* the key is rejected; the attachment is what is checked */ }
    const filePart = calls.length && calls[0].body.messages.find((m) => m.role === 'user').content.find((p) => p.type === 'file');
    t('the converted PDF is what the model receives', filePart && filePart.file.filename === 'Ch 3.pdf'
      && Buffer.from(filePart.file.file_data.split(',')[1], 'base64').toString() === '%PDF-1.7 converted', filePart && filePart.file.filename);
    const n = converts.length;
    await pipeline.pdfOf(S2);
    t('a second use of the same deck does not convert again', converts.length === n);
  } finally {
    globalThis.fetch = realFetch;
    delete window.STUDYOS_CONFIG.cloudflare.ai.baseUrl;
  }
}

console.log('\nWord documents go through the bridge as a PDF');
{
  const pipeline = await import(new URL('../StudyOS/js/modules/pipeline.js', import.meta.url).href);
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  t('Word formats are breakable, by mime or by name',
    [{ name: 'a', mime: DOCX }, { name: 'a', mime: 'application/msword' }, { name: 'a', mime: 'application/rtf' },
     { name: 'a', mime: 'application/vnd.oasis.opendocument.text' },
     { name: 'Essay.docx', mime: '' }, { name: 'old.DOC', mime: '' }, { name: 'n.rtf', mime: '' }, { name: 'l.odt', mime: '' }]
      .every((f) => pipeline.isWordFile(f) && pipeline.isBreakable(f) && pipeline.isOfficeFile(f)));
  t('a Word document is not slides, and a PDF is not Word',
    !pipeline.isSlidesFile({ name: 'Essay.docx', mime: DOCX }) && !pipeline.isWordFile({ name: 'x.pdf', mime: 'application/pdf' }));

  ai.saveSettings({ provider: 'openai', keys: { openai: 'sk' }, models: { openai: 'm' }, baseUrl: { openai: 'https://x.test/v1' } });
  const W1 = { id: 'fw1', name: 'Week 3 notes.docx', mime: DOCX };
  classes[0].modules[0].files.push(W1);
  calls = []; threw = null;
  try { await bd.run('c1', 'm1', W1); } catch (e) { threw = e; }
  t('no bridge: a setup error saying Word documents need it',
    threw && threw.kind === 'setup' && /Word documents/.test(threw.message) && /bridge/i.test(threw.message), threw && threw.message);
  t('...with no request at all', calls.length === 0, calls);

  const realFetch = globalThis.fetch;
  window.STUDYOS_CONFIG.cloudflare.ai.baseUrl = 'http://127.0.0.1:8781';
  const converts = [];
  let convertReply = () => new Response(JSON.stringify({ ok: false, error: 'Word is not installed on this PC' }), { status: 422 });
  globalThis.fetch = async (url, init = {}) => {
    if (/\/api\/convert\/pdf$/.test(String(url))) { converts.push(JSON.parse(init.body)); return convertReply(); }
    return realFetch(url, init);
  };
  try {
    calls = []; threw = null;
    try { await bd.run('c1', 'm1', W1); } catch (e) { threw = e; }
    t('a failed Word conversion stops the run with the bridge\'s reason',
      threw && threw.kind === 'setup' && /Word is not installed/.test(threw.message), threw && threw.message);
    t('...before any model request', calls.length === 0, calls.length);
    t('...and the document went to the bridge under its own name',
      converts.length === 1 && converts[0].sourceName === 'Week 3 notes.docx' && converts[0].fileB64, converts.map((c) => c.sourceName));

    convertReply = () => new Response('%PDF-1.7 from word', { status: 200 });
    calls = [];
    responder = () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 });
    const W2 = { id: 'fw2', name: 'Essay.docx', mime: DOCX };
    classes[0].modules[0].files.push(W2);
    try { await bd.run('c1', 'm1', W2); } catch (e) { /* the key is rejected; the attachment is what is checked */ }
    const filePart = calls.length && calls[0].body.messages.find((m) => m.role === 'user').content.find((p) => p.type === 'file');
    t('the model receives Word\'s PDF, named as one', filePart && filePart.file.filename === 'Essay.pdf'
      && Buffer.from(filePart.file.file_data.split(',')[1], 'base64').toString() === '%PDF-1.7 from word', filePart && filePart.file.filename);
  } finally {
    globalThis.fetch = realFetch;
    delete window.STUDYOS_CONFIG.cloudflare.ai.baseUrl;
  }
}

console.log('\nremove');
ai.saveSettings({ provider: 'openai', keys: { openai: 'sk' } });
const before = deck.byNotePrefix('c1', bd.notePrefixFor('f1')).length;
await bd.remove('f1');
t('unreviewed cards are removed with the breakdown', before === 4 && deck.byNotePrefix('c1', bd.notePrefixFor('f1')).length === 0);
t('the doc is marked removed and emptied', bd.peek('f1').status === 'removed' && bd.peek('f1').topics.length === 0);
t('the file summary is cleared', summaries.filter((s) => s.fileId === 'f1').pop().s === null);

// ── Checked against the document ──────────────────────────────────────────
/* The case this section exists for: Chapter1-Introduction.pdf (computer
 * architecture) came back as "Demand and Supply" / "Price Elasticity" —
 * ORCA's browser backend had delivered only the system prompt, and nothing
 * checked the answer against the PDF. The fixture is that chapter's slides. */
const L = (text, h = 22, bullet = true) => ({ text, h, bullet });
const T = (text) => ({ text, h: 36, bullet: false });
const CH1 = [
  { n: 1, lines: [T('Chapter 1 - Introduction'), L('1', 12, false)] },
  { n: 2, lines: [T('Chapter 1 Objectives'), L('Know the concentration of computer organization and'), L('computer architecture', 22, false),
    L('Understand units of measure common to computer systems'), L('Understand the computer as a layered system'),
    L('Be able to explain the von Neumann architecture and the'), L('function of basic computer components.', 22, false), L('2', 12, false)] },
  { n: 3, lines: [T('Computer Organization and'), T('Architecture'), L('Computer organization', 28),
    L('It focuses on the working mechanism of all physical'), L('aspects of computer systems', 22, false),
    L('e.g., circuit design, control signals, memory types, etc.', 18), L('Try to answer the question: How does a computer work?'),
    L('Computer architecture', 28), L('It focuses on the structure and behavior of the computer'),
    L('systems. It affects the logical execution of programs.', 22, false),
    L('e.g., instruction sets, instruction formats, data types,', 18), L('addressing modes, etc.', 18, false),
    L('Try to answer the question: How do I design a'), L('computer?', 22, false), L('3', 12, false)] },
  { n: 4, lines: [T('Chapter 1 Objectives'), L('Know the concentration of computer organization and'), L('computer architecture', 22, false),
    L('Understand units of measure common to computer systems'), L('Understand the computer as a layered system'),
    L('Be able to explain the von Neumann architecture and the'), L('function of basic computer components.', 22, false), L('4', 12, false)] },
  { n: 5, lines: [T('The Measures of Speed and'), T('Capacity'),
    L('Kilo- (K) = 1 thousand = 10^3 and 2^10'), L('Mega- (M) = 1 million = 10^6 and 2^20'), L('Giga- (G) = 1 billion = 10^9 and 2^30'),
    L('Whether a metric refers to a power of ten or a', 24, false), L('power of two typically depends upon what is', 24, false),
    L('being measured.', 24, false), L('5', 12, false)] },
  { n: 6, lines: [T("Measures of Speed and Capacity ('cont.)"), L('A CPU operates at 133MHz', 28),
    L('What’s the duration of one cycle (in sec.)?'), L('1/ (133,000,000 cycles/second) = 7.52ns/cycle', 20, false), L('6', 12, false)] },
  { n: 7, lines: [T('Summery: Fetch-decode-execute Cycle'),
    L('The Control Unit (CU) fetches the next instruction from memory. It uses Program Counter (PC) to determine where the instruction is located.'),
    L('The CU decodes the fetched instruction into a language that the ALU can understand.'),
    L('Any data operands required to execute the instruction are fetched from memory and placed into the registers within the CPU.'),
    L('The ALU executes the instruction and places results in either in the registers or the memory.'), L('7', 12, false)] },
  { n: 8, lines: [L('End of Chapter 1', 20, false), L('8', 12, false)] },
];
const ECON = { topics: [
  { title: 'Introduction to Demand and Supply', summary: 'How buyers and sellers set the market price.', style: 'concept',
    key_points: ['The demand curve slopes downward', 'Market equilibrium is where supply meets demand', 'Price determination in microeconomic markets'], pages: '1-3' },
  { title: 'Calculating Price Elasticity of Demand', summary: 'The midpoint formula.', style: 'procedure',
    key_points: ['Elasticity is the percentage change in quantity demanded over percentage change in price', 'Use the midpoint formula'], pages: '4-6' },
  { title: 'Key Microeconomic Terminology', summary: 'Terms.', style: 'definitions',
    key_points: ['Scarcity, opportunity cost, marginal utility', 'Consumer surplus and producer surplus'], pages: '7' },
] };
const REAL = { topics: [
  { title: 'Computer organization versus computer architecture', summary: 'The two concentrations.', style: 'definitions',
    key_points: ['Computer organization: the working mechanism of the physical aspects — circuit design, control signals, memory types',
      'Computer architecture: structure and behavior — instruction sets, instruction formats, data types, addressing modes'], pages: '3' },
  { title: 'Units of speed and capacity', summary: 'Prefixes, powers of ten and two, cycle time.', style: 'procedure',
    key_points: ['Kilo, Mega, Giga as powers of ten and powers of two', 'A CPU at 133MHz has a cycle time of 7.52ns'], pages: '5-6' },
  // no topic for page 7 — the fetch-decode-execute cycle
] };

console.log('\ntokens — a paraphrase matches, a different number does not');
{
  const a = bd.tokensOf('Kilo = 10³ and 2¹⁰; 1,048,576 bytes; seven levels; $10^{-3}$ and 10<sup>6</sup>');
  t('superscripts read as ^', a.nums.has('10^3') && a.nums.has('2^10') && a.nums.has('10^6'), [...a.nums]);
  t('a negative exponent survives LaTeX', a.nums.has('10^-3'), [...a.nums]);
  t('thousands separators are dropped', a.nums.has('1048576'), [...a.nums]);
  t('number words are numbers', a.nums.has('7'), [...a.nums]);
  t('plurals stem to one word', bd.tokensOf('computers').words.has('comput') && bd.tokensOf('computer').words.has('comput'));
  t('acronyms count', bd.tokensOf('the CPU and ALU').words.has('cpu') && bd.tokensOf('the CPU and ALU').words.has('alu'));
}

console.log('\nparsePages');
{
  t('ranges and singles', bd.parsePages('4-9, 12', 36).pages.join() === '4,5,6,7,8,9,12');
  t('an en dash and words', bd.parsePages('slides 4–6', 36).pages.join() === '4,5,6');
  t('past the end is bad', bd.parsePages('30-40', 36).bad === true);
  t('nothing is bad', bd.parsePages('', 36).bad === true);
  t('a fine range is not bad', bd.parsePages('3', 36).bad === false);
}

console.log('\nthe source model');
const M = bd.sourceModel(CH1);
{
  t('the title slide, the agenda slide (both showings) and the closing slide are not material',
    M.content.join() === '3,5,6,7', M.content);
  t('a repeated page is known as a repeat', M.dupOf.get(4) === 2);
  const withFig = bd.sourceModel([...CH1.slice(0, 7), { n: 8, lines: [T('Computer Organization and Architecture'), L('8', 12, false)], figure: true }]);
  t('a slide that is only a title and a diagram is material', withFig.content.includes(8), withFig.content);
  const items = bd.pageItems(CH1[2]);
  t('wrapped lines join their bullet', items.some((i) => i.text === 'It focuses on the working mechanism of all physical aspects of computer systems'), items.map((i) => i.text));
  t('the slide title is flagged', items[0].title === true && items[0].text === 'Computer Organization and');
  t('the page number is not an item', !items.some((i) => i.text === '3'));
  const src = bd.sourceText(M, [4, 5]);
  t('source text is marked by page', src.includes('--- page 5 ---') && src.includes('Kilo- (K) = 1 thousand = 10^3 and 2^10'), src);
  t('a repeated page is named, not repeated', src.includes('--- page 4 --- (same as page 2)'));
}

console.log('\ngroundTopics');
{
  const g = bd.groundTopics(bd.validateTopics(ECON).value.topics, M);
  t('an invented course is caught — every topic', g.invented.length === 3, g.invented.map((x) => x.title));
  t('the feedback names them', /not in the document at all/.test(g.feedback) && g.feedback.includes('Demand and Supply'));
  const r = bd.groundTopics(bd.validateTopics(REAL).value.topics, M);
  t('real topics pass, even paraphrased', r.invented.length === 0, r);
  t('the page no topic covers is found', r.uncovered.join() === '7', r.uncovered);
  const bad = bd.groundTopics([{ ...REAL.topics[0], pages: '40-44' }], M);
  t('impossible pages are caught', bad.badPages.length === 1 && /impossible page numbers/.test(bad.feedback));
  const add = bd.fallbackTopics([7], M);
  t('an uncovered page becomes its own topic, named by its title', add.length === 1 && add[0].title === 'Summery: Fetch-decode-execute Cycle' && add[0].pages === '7', add);
  t('...holding every line of the page as its checklist', add[0].key_points.length === 4 && add[0].key_points[1].startsWith('The CU decodes'), add[0].key_points);
  t('adjacent uncovered pages make one topic', bd.fallbackTopics([5, 6], M).length === 1 && bd.fallbackTopics([5, 6], M)[0].title === 'The Measures of Speed and');
}

console.log('\nitemMissing');
{
  const item = { page: 6, text: '1/ (133,000,000 cycles/second) = 7.52ns/cycle', title: false };
  t('a lesson without the number misses the line', bd.itemMissing(item, bd.tokensOf('A cycle is short: about seven nanoseconds.')));
  t('a lesson with it covers the line', !bd.itemMissing(item, bd.tokensOf('One cycle takes 1 / 133,000,000 cycles per second = 7.52 ns per cycle.')));
  const k = { page: 5, text: 'Kilo- (K) = 1 thousand = 10^3 and 2^10', title: false };
  t('10³ in a lesson covers 10^3 in the source', !bd.itemMissing(k, bd.tokensOf('**Kilo (K)** means one thousand: 10³ in decimal, 2¹⁰ in binary.')));
  t('a title is never a gap', !bd.itemMissing({ page: 3, text: 'Architecture', title: true }, bd.tokensOf('')));
}

// ── End to end, through ORCA ──────────────────────────────────────────────
/* The stub's lessons echo their <source> section — a model that read it —
 * minus any line matching `drop`, so a gap is exactly what the test says. */
const sourceOfPrompt = (text) => {
  const m = text.match(/<source>\n([\s\S]*?)\n<\/source>/);
  return m ? m[1].split('\n').filter((l) => l && !l.startsWith('---')).map((l) => l.replace(/^- /, '')) : [];
};
const echoLesson = (text, drop) => {
  const lines = sourceOfPrompt(text).filter((l) => !(drop && drop.test(l)));
  return {
    blocks: [{ kind: 'read', title: 'The material', markdown: lines.join('\n\n'), steps: [], questions: [], points: [] },
      { kind: 'recap', title: 'Recap', markdown: '', steps: [], questions: [], points: ['Know it.'] }],
    flashcards: lines.slice(0, 3).map((l) => ({ front: `What should you know about ${l.split(/\s+/).slice(0, 3).join(' ')}?`, back: l.slice(0, 200) })),
  };
};
const userText = (body) => {
  const c = body.messages.find((m) => m.role === 'user').content;
  return typeof c === 'string' ? c : c.map((p) => p.text || '').join('');
};
const CH1_FILE = { id: 'ch1', name: 'Chapter1-Introduction.pdf', mime: 'application/pdf' };
classes[0].modules[0].files.push(CH1_FILE);
bd.setPageReader(async () => CH1);
ai.saveSettings({ provider: 'orca', keys: { orca: 'orca_sk_test' }, models: { orca: '' }, baseUrl: { orca: 'https://orca.test/v1' } });

console.log('\nrun — invented topics are rejected, then the real list is used');
{
  calls = [];
  let topicAsks = 0;
  responder = (body) => {
    const text = userText(body);
    if (/Break it into the TOPICS/.test(text)) return reply(topicAsks++ === 0 ? ECON : REAL);
    if (/leaves out the source lines below/.test(text)) {
      const missing = [...text.matchAll(/\[page \d+\] (.*)/g)].map((m) => m[1]);
      return reply({ blocks: [{ kind: 'example', title: 'Cycle time', markdown: missing.join('\n\n'), steps: [], questions: [], points: [] }],
        flashcards: [{ front: 'How long is one cycle at 133MHz?', back: '1/(133,000,000 cycles/second) = 7.52ns/cycle.' }] });
    }
    // The units lesson leaves out the cycle-time lines.
    return reply(echoLesson(text, /133|cycle/i));
  };
  const d = await bd.run('c1', 'm1', CH1_FILE);
  const asks = calls.map((c) => userText(c.body));
  const userOf = (c) => c.body.messages.find((m) => m.role === 'user').content;
  const generation = calls.filter((c) => /Break it into the TOPICS|Write ONE lesson/.test(userText(c.body)));
  t('topic and lesson asks carry the PDF itself, as a file part after the text',
    generation.every((c) => Array.isArray(userOf(c)) && userOf(c)[0].type === 'text' && userOf(c)[1].type === 'file'
      && userOf(c)[1].file.filename === 'Chapter1-Introduction.pdf' && userOf(c)[1].file.file_data.startsWith('data:application/pdf;base64,')),
    generation.map((c) => (Array.isArray(userOf(c)) ? userOf(c).map((p) => p.type) : typeof userOf(c))));
  t('the gap-fill ask is one string: its lines are verbatim, no upload needed',
    calls.filter((c) => /leaves out the source lines below/.test(userText(c.body))).every((c) => typeof userOf(c) === 'string'));
  t('the prompt says the PDF is attached too', /the PDF itself is attached too/.test(userText(calls[0].body)));
  t('the topics ask carries the document, page by page', asks[0].includes('--- page 5 ---') && asks[0].includes('Kilo- (K) = 1 thousand = 10^3 and 2^10'));
  t('...and not twice (no separate extracted copy)', asks[0].split('--- page 5 ---').length === 2);
  t('an invented list is asked for again, saying why', topicAsks === 2 && /PREVIOUS LIST WAS REJECTED/.test(asks[1]) && asks[1].includes('Demand and Supply'), asks[1] && asks[1].slice(0, 200));
  t('the breakdown finished', d.status === 'ready', { status: d.status, error: d.error, topics: d.topics.map((x) => [x.title, x.status, x.error]) });
  t('no invented topic survived', !d.topics.some((x) => /Demand|Elasticity|Microeconomic/.test(x.title)), d.topics.map((x) => x.title));
  t('the page the model skipped got its own topic, in document order',
    d.topics.map((x) => x.title).join(' | ') === 'Computer organization versus computer architecture | Units of speed and capacity | Summery: Fetch-decode-execute Cycle',
    d.topics.map((x) => x.title));
  const lessonAsk = asks.find((a) => /title: Units of speed and capacity/.test(a));
  t('a lesson ask carries its pages verbatim', !!lessonAsk && lessonAsk.includes('SOURCE —') && lessonAsk.includes('7.52ns/cycle'), lessonAsk && lessonAsk.slice(0, 300));
  t('...and only its pages', !!lessonAsk && !lessonAsk.includes('--- page 3 ---'));
  const gapAsk = asks.find((a) => /leaves out the source lines below/.test(a));
  t('the lines a lesson left out are asked for, verbatim', !!gapAsk && gapAsk.includes('[page 6] 1/ (133,000,000 cycles/second) = 7.52ns/cycle'), gapAsk && gapAsk.slice(0, 400));
  t('only the topic that left lines out gets a follow-up', asks.filter((a) => /leaves out the source lines below/.test(a)).length === 1);
  const units = d.topics[1];
  t('the extra blocks go in before the recap', units.lesson.blocks.map((b) => b.kind).join() === 'read,example,recap', units.lesson.blocks.map((b) => b.kind));
  t('nothing is left untaught', d.topics.every((x) => x.gapChecked && x.gaps.length === 0), d.topics.map((x) => x.gaps));
  const cardsNow = deck.forClass('c1').filter((c) => c.sourceNoteId === bd.noteIdFor('ch1', units.id));
  t('the follow-up adds lesson blocks but no cards (it completes the lesson, not the deck)',
    cardsNow.length >= 1 && cardsNow.length === units.cardCount && !cardsNow.some((c) => /one cycle at 133MHz/.test(c.q)),
    cardsNow.map((c) => c.q));
  t('the checks are recorded', d.checks && d.checks.pages === 8 && d.checks.content === 4 && d.checks.gaps === 0 && d.checks.added === 1, d.checks);
  t('1 + 1 topic asks, 3 lessons, 1 follow-up', calls.length === 6, calls.length);
}

console.log('\nrun — a model that never saw the document saves nothing');
{
  const F = { id: 'ch1b', name: 'Chapter1-Introduction.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F);
  calls = [];
  responder = () => reply(ECON);
  let threw = null;
  try { await bd.run('c1', 'm1', F); } catch (e) { threw = e; }
  t('the run fails, saying the topics do not match', threw && threw.kind === 'ungrounded' && /don't match this document/.test(threw.message), threw && threw.message);
  t('asked twice, then stopped', calls.length === 2, calls.length);
  t('no topics were saved', bd.peek('ch1b').topics.length === 0 && bd.peek('ch1b').status === 'failed');
  t('no cards were added', deck.byNotePrefix('c1', bd.notePrefixFor('ch1b')).length === 0);
}

console.log('\nrun — an invented lesson is not saved');
{
  const F = { id: 'ch1c', name: 'Chapter1-Introduction.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F);
  calls = [];
  responder = (body) => {
    const text = userText(body);
    if (/Break it into the TOPICS/.test(text)) return reply({ topics: [REAL.topics[0]] });
    return reply({ blocks: [{ kind: 'read', title: 'Supply and demand', markdown: 'Buyers and sellers meet at the market equilibrium price, where quantity supplied equals quantity demanded.', steps: [], questions: [], points: [] }],
      flashcards: [{ front: 'What is market equilibrium?', back: 'Where supply meets demand.' }] });
  };
  const d = await bd.run('c1', 'm1', F);
  const org = d.topics.find((x) => x.title.startsWith('Computer organization'));
  t('the topic fails, naming its pages', org.status === 'failed' && /does not match page 3/.test(org.error), org.error);
  t('its cards were not added', deck.byNotePrefix('c1', bd.noteIdFor('ch1c', org.id)).length === 0);
}

// ── Any ORCA model: busy models are waited for, failures retried once ────
/* On free chat accounts a model is often busy (ORCA: 503 + Retry-After) and a
 * reply can come back unusable. Neither may leave a "partial" breakdown with
 * most topics failed: the step waits, and a topic that failed for a reason
 * that passes is written again before the run ends. Which model wrote each
 * topic is kept, for the status line. */
console.log('\nrun — on any ORCA model: waits, one retry pass, who wrote it');
{
  const F = { id: 'ch1w', name: 'Chapter1-Introduction.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F);
  const waits = [];
  ai.setSleep(async (ms) => { waits.push(ms); });
  const replyAs = (obj, model) => new Response(JSON.stringify({ model, choices: [{ message: { content: typeof obj === 'string' ? obj : JSON.stringify(obj) }, finish_reason: 'stop' }] }), { status: 200 });
  const busy = () => new Response(JSON.stringify({ error: { message: 'every model is rate-limited' } }), { status: 503, headers: { 'Retry-After': '45' } });
  calls = [];
  let unitsAsks = 0, orgAsks = 0;
  const seenWaits = [];
  const onEvt = () => { if (bd.waitingOf('ch1w', bd.peek('ch1w') && bd.peek('ch1w').topics[1] && bd.peek('ch1w').topics[1].id)) seenWaits.push(1); };
  window.addEventListener('sos-breakdown', onEvt);
  responder = (body) => {
    const text = userText(body);
    if (/Break it into the TOPICS/.test(text)) return replyAs(REAL, 'gemini-web');
    if (/title: Units of speed and capacity/.test(text) && unitsAsks++ === 0) return busy();
    // "Computer organization" is unusable twice: with the PDF, then text-only
    // (withFallback). A reply that short is never sent to a repair ask —
    // there is nothing to repair. The retry pass then writes it.
    if (/title: Computer organization/.test(text) && orgAsks++ < 2) return replyAs('Sorry, I could not do that.', 'chatgpt-web');
    return replyAs(echoLesson(text), /title: Computer organization/.test(text) ? 'claude-web' : 'deepseek-web');
  };
  const d = await bd.run('c1', 'm1', F);
  window.removeEventListener('sos-breakdown', onEvt);
  const org = d.topics.find((x) => x.title.startsWith('Computer organization'));
  const units = d.topics.find((x) => x.title.startsWith('Units'));
  t('the run finished with every topic written', d.status === 'ready' && d.topics.every((x) => x.status === 'ready'),
    { status: d.status, topics: d.topics.map((x) => [x.title, x.status, x.error]) });
  t('a busy model was waited for (Retry-After), not failed', waits.includes(45000) && units.status === 'ready', waits);
  t('the wait showed on the topic while it lasted', seenWaits.length > 0 && !bd.waitingOf('ch1w', units.id));
  t('an unusable lesson was written again in the retry pass', org.status === 'ready' && org.rev === 1 && !org.retryable, { rev: org.rev, err: org.error });
  t('each topic records which model wrote it', units.servedBy === 'deepseek-web' && org.servedBy === 'claude-web', d.topics.map((x) => x.servedBy));
  t('...and the topic list too', d.listedBy === 'gemini-web', d.listedBy);
  t('the wait itself is never saved', !JSON.stringify(d).includes('rate-limited'));
  ai.setSleep(null);
}

// ── Figures: ORCA's models read text, so slides' pictures go as images ────
/* ORCA now takes standard image parts (its browser models attach them). A
 * figure page in a topic's span is rendered and sent with that lesson's ask;
 * when no image-capable model is free (ORCA answers 404 no_eligible_backend)
 * the lesson is written from the text instead of failing. */
console.log('\nfigures ride along with ORCA lesson asks');
{
  const FIG = CH1.map((p) => (p.n === 3 || p.n === 6 ? { ...p, figure: true } : p));
  bd.setPageReader(async () => FIG);
  const rendered = [];
  bd.setPageRenderer(async (b64, nums) => { rendered.push(nums); return nums.map((n) => ({ n, url: `data:image/jpeg;base64,PAGE${n}` })); });
  ai.saveSettings({ provider: 'orca', keys: { orca: 'orca_sk_test' }, models: { orca: '' }, baseUrl: { orca: 'https://orca.test/v1' } });
  const F = { id: 'ch1fig', name: 'Chapter1-Introduction.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F);
  calls = [];
  let refuseImages = false;
  responder = (body) => {
    const user = body.messages.find((m) => m.role === 'user').content;
    const text = userText(body);
    if (refuseImages && Array.isArray(user)) {  // no model that takes files or images is free
      return new Response(JSON.stringify({ error: { message: 'no eligible backend: input_modality:file', type: 'no_eligible_backend' } }), { status: 404 });
    }
    if (/Break it into the TOPICS/.test(text)) return reply({ topics: [...REAL.topics, { ...bd.fallbackTopics([7], M)[0] }] });
    return reply(echoLesson(text));
  };
  const d = await bd.run('c1', 'm1', F);
  const lessonCalls = calls.filter((c) => /Write ONE lesson/.test(userText(c.body)));
  const partsOf = (c) => c.body.messages.find((m) => m.role === 'user').content;
  const withImages = lessonCalls.filter((c) => partsOf(c).some((p) => p.type === 'image_url'));
  t('only the topics whose pages hold figures send images', withImages.length === 2, lessonCalls.map((c) => partsOf(c).map((p) => p.type)));
  const parts = withImages.map(partsOf);
  t('text, then the PDF, then one image part per figure page',
    parts.every((p) => p[0].type === 'text' && p[1].type === 'file' && p.slice(2).every((x) => x.type === 'image_url'))
      && parts.flat().filter((x) => x.type === 'image_url').length === 2, parts.map((p) => p.map((x) => x.type)));
  t('the image is the rendered page', parts.flat().some((x) => x.image_url && x.image_url.url === 'data:image/jpeg;base64,PAGE6'));
  t('the prompt names the attached figure pages', /FIGURES — page 6 is attached as an image/.test(userText(withImages.find((c) => /title: Units of speed/.test(userText(c.body))).body)));
  t('only figure pages are rendered, per topic', JSON.stringify(rendered) === '[[3],[6]]', rendered);
  t('a topic records which figures it saw', d.topics.find((x) => x.title.startsWith('Units')).figures.join() === '6');
  t('the topics ask sends no images (the text and the PDF list them fine)', !partsOf(calls[0]).some((p) => p.type === 'image_url'), partsOf(calls[0]).map((p) => p.type));
  t('every lesson records that it had the PDF', d.topics.every((x) => x.pdfSent === true) && d.checks.pdfMissed === 0 && d.checks.pdfSent.topics === true, d.checks);
  const figsOf = (x) => x.lesson.blocks.filter((b) => b.kind === 'figure').map((b) => b.page);
  t('a figure page the lesson left out is shown anyway, before the recap',
    figsOf(d.topics[0]).join() === '3' && figsOf(d.topics[1]).join() === '6'
      && d.topics[1].lesson.blocks.map((b) => b.kind).slice(-2).join() === 'figure,recap', d.topics.map((x) => x.lesson.blocks.map((b) => b.kind)));
  t('a topic with no figure pages gets none', figsOf(d.topics[2]).length === 0);
  t('the doc counts its figures', d.checks.figures === 2 && d.checks.drawn === 0, d.checks);

  console.log('\n...and when no image-capable model is free');
  const F2 = { id: 'ch1fig2', name: 'Chapter1-Introduction.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F2);
  calls = [];
  refuseImages = true;
  const d2 = await bd.run('c1', 'm1', F2);
  t('the breakdown still finishes', d2.status === 'ready', { s: d2.status, e: d2.error, t: d2.topics.map((x) => [x.title, x.status, x.error]) });
  const units = d2.topics.find((x) => x.title.startsWith('Units'));
  t('the lesson was written from the text instead', units.status === 'ready' && units.figures.length === 0 && units.figuresSkipped.join() === '6', units);
  t('the doc says figures were not seen', d2.checks.figuresSkipped === 2, d2.checks);
  t('...nor the PDF, anywhere', d2.checks.pdfSent.topics === false && d2.checks.pdfMissed === 3, d2.checks);
  t('each refused ask was retried once, as text', calls.filter((c) => typeof c.body.messages.find((m) => m.role === 'user').content === 'string'
    && /Break it into the TOPICS|Write ONE lesson/.test(userText(c.body))).length === 4, calls.length);
  t('...but its figures are still shown from the PDF', d2.checks.figures === 2, d2.checks);

  /* A provider that reads the PDF itself gets no images, but its lessons
   * show the document's figures all the same — and may draw their own. */
  console.log('\n...and with a provider that reads the PDF itself');
  ai.saveSettings({ provider: 'openai', keys: { openai: 'sk' }, models: { openai: 'm' }, baseUrl: { openai: 'https://x.test/v1' } });
  const F3 = { id: 'ch1fig3', name: 'Chapter1-Introduction.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F3);
  calls = [];
  rendered.length = 0;
  refuseImages = false;
  const SVG = '<svg viewBox="0 0 100 40"><rect x="2" y="2" width="40" height="20" fill="none" stroke="#000"/><text x="5" y="15">CPU</text></svg>';
  const figBlock = (page, svg = '') => ({ kind: 'figure', title: 'The figure', markdown: '', steps: [], questions: [], points: [], page, svg });
  responder = (body) => {
    const text = userText(body);
    if (/Break it into the TOPICS/.test(text)) return reply({ topics: [...REAL.topics, { ...bd.fallbackTopics([7], M)[0] }] });
    const l = echoLesson(text);
    // Organization: shows a page that is no figure. Units: redraws page 6.
    // Fetch-decode: draws a figure of its own.
    if (/title: Computer organization/.test(text)) l.blocks.splice(1, 0, figBlock(9));
    else if (/title: Units/.test(text)) l.blocks.splice(1, 0, figBlock(6, SVG));
    else l.blocks.splice(1, 0, figBlock(0, SVG));
    return reply(l);
  };
  const d3 = await bd.run('c1', 'm1', F3);
  const lessonAsks = calls.filter((c) => /Write ONE lesson/.test(userText(c.body)));
  t('no images are sent or rendered', rendered.length === 0 && !lessonAsks.some((c) => partsOf(c).some((p) => p.type === 'image_url')));
  t('the prompt lists the topic\'s figure pages', /has a figure on page 3 of this topic/.test(userText(lessonAsks.find((c) => /title: Computer organization/.test(userText(c.body))).body)));
  const [org, un, fde] = d3.topics.map((x) => x.lesson.blocks.filter((b) => b.kind === 'figure'));
  t('a figure on a wrong page is dropped, and the right page is added', org.length === 1 && org[0].page === 3 && !org[0].svg, org);
  t('a drawing that redraws page 6 stands in for it', un.length === 1 && un[0].page === 6 && un[0].svg.includes('CPU'), un);
  t('a lesson with no figure pages may draw its own', fde.length === 1 && fde[0].page === 0 && fde[0].svg.startsWith('<svg xmlns='), fde);
  t('the doc counts both kinds', d3.checks.figures === 1 && d3.checks.drawn === 2, d3.checks);
  ai.saveSettings({ provider: 'orca', keys: { orca: 'orca_sk_test' }, models: { orca: '' }, baseUrl: { orca: 'https://orca.test/v1' } });
  bd.setPageRenderer(null);
  bd.setPageReader(async () => null);
}

console.log('\na PDF with no text');
{
  bd.setPageReader(async () => [{ n: 1, lines: [] }]);
  let threw = null;
  try { await bd.run('c1', 'm1', { id: 'scan', name: 'scan.pdf', mime: 'application/pdf' }); } catch (e) { threw = e; }
  bd.setPageOcr(async () => [{ n: 1, lines: [] }]);
  try { await bd.run('c1', 'm1', { id: 'scan', name: 'scan.pdf', mime: 'application/pdf' }); } catch (e) { threw = e; }
  t('ORCA (text only) says so when even OCR finds nothing', threw && threw.kind === 'bad_input' && /could not read any text/.test(threw.message), threw && threw.message);
  bd.setPageOcr(async () => [{ n: 1, lines: [{ text: 'Cells are the unit of life and divide by mitosis.', h: 0, bullet: false }] }]);
  let ocrErr = null;
  try { await bd.run('c1', 'm1', { id: 'scan-ocr', name: 'scan.pdf', mime: 'application/pdf' }); } catch (e) { ocrErr = e; }
  // Past reading the document: the mock's topics just don't match the fake page.
  t('ORCA reads a scan through OCR instead of refusing', !ocrErr || ocrErr.kind === 'ungrounded', ocrErr && ocrErr.message);
  bd.setPageOcr(null);
  ai.saveSettings({ provider: 'openai', keys: { openai: 'sk' }, models: { openai: 'm' }, baseUrl: { openai: 'https://x.test/v1' } });
  calls = [];
  responder = (body) => reply(/Break it into the TOPICS/.test(userText(body)) ? TOPICS : lessonFor('Keys'));
  const d = await bd.run('c1', 'm1', { id: 'scan2', name: 'scan.pdf', mime: 'application/pdf' });
  t('a provider that reads the PDF runs unchecked, and says so', d.status === 'ready' && d.checks && /no selectable text/.test(d.checks.skipped), d.checks);
  bd.setPageReader(async () => null);
}

// ── Fewer, better cards (overhaul §6) ─────────────────────────────────────
/* Fixtures are cards that were really in her deck (audit §3.1). */
console.log('\ncard budget');
{
  t('a small topic gets at least 4', bd.cardBudget({ key_points: ['a'] }).max === 4);
  t('a big topic is capped at 12', bd.cardBudget({ key_points: Array(40).fill('x') }).max === 12);
  t('5 key points -> 6 cards', bd.cardBudget({ key_points: Array(5).fill('x') }).max === 6);
  t('definitions get +2', bd.cardBudget({ key_points: Array(5).fill('x'), style: 'definitions' }).max === 8);
  t('a boilerplate topic gets none', bd.cardBudget({ boilerplate: true, key_points: ['x'] }).max === 0);
  t('min is at most 3', bd.cardBudget({ key_points: [] }).min === 3);
}

console.log('\nmeta and trivia cards');
{
  const meta = [
    'What is the heading on page 3?',
    'What explanatory text appears beneath the heading on the supplied page 4?',
    'What is the exact presentation copyright line?',
    'Which organization is named in the presentation copyright line?',
    'How should dates ending in "present" be interpreted in this lesson?',
    'Which textbook are these slides from?',
  ];
  t('every audited meta card is caught', meta.every(bd.isMetaCard), meta.filter((f) => !bd.isMetaCard(f)));
  const real = [
    'What causes a page fault?',
    'What does the page table map?',
    'Which OSI layer is the presentation layer?',
    'How does a document database store records?',
    'What is the range of 8-bit two\'s complement?',
    'Why does a sliding window protocol need sequence numbers?',
  ];
  t('subject terms that look like meta words are kept', real.every((f) => !bd.isMetaCard(f)), real.filter(bd.isMetaCard));
}

console.log('\nfilterCards');
{
  const kilo = [
    { kind: 'basic', front: 'What named amount does Kilo- stand for?', back: 'One thousand.', priority: 2 },
    { kind: 'basic', front: 'What power of ten is Kilo-?', back: '10^3.', priority: 2 },
    { kind: 'basic', front: 'What power of two is Kilo-?', back: '2^10.', priority: 2 },
  ];
  const cards = [
    { kind: 'basic', front: 'What is the heading on page 3?', back: 'Computer Organization and Architecture.', priority: 1 },
    { kind: 'basic', front: 'Is a DBMS software?', back: 'Yes.', priority: 1 },
    { kind: 'basic', front: 'What does DBMS stand for?', back: 'Database management system.', priority: 1 },
    { kind: 'basic', front: 'What does the acronym DBMS stand for?', back: 'Database management system', priority: 2 },
    { kind: 'cloze', front: 'A relation is in 3NF if it is in 2NF and has no {{1::transitive dependencies}}.', back: '', priority: 1 },
    { kind: 'basic', front: 'Why does two\'s complement have one more negative value than positive?', back: 'Because zero takes one of the non-negative patterns.', priority: 1 },
    ...kilo,
  ];
  const r = bd.filterCards(cards, { budget: { max: 4 } });
  t('meta dropped', r.dropped.meta === 1 && !r.active.concat(r.suggested).some((c) => /heading/.test(c.front)), r.dropped);
  t('yes/no dropped', r.dropped.yesno === 1, r.dropped);
  t('a near-duplicate dropped, keeping the higher priority', r.dropped.dup >= 1
    && r.active.concat(r.suggested).filter((c) => /DBMS stand for/.test(c.front)).length === 1
    && r.active.concat(r.suggested).find((c) => /DBMS stand for/.test(c.front)).priority === 1, r);
  t('at most the budget is active', r.active.length === 4, r.active.map((c) => c.front));
  t('priority-1 cards are active first', r.active.filter((c) => c.priority === 1).length === 3, r.active.map((c) => [c.priority, c.front]));
  t('the rest become suggestions, not lost', r.suggested.length >= 1 && r.suggested.length <= 4, r.suggested.map((c) => c.front));
  t('the cloze card survives', r.active.some((c) => c.kind === 'cloze'));
  const against = bd.filterCards([{ kind: 'basic', front: 'What does DBMS stand for?', back: 'Database management system.', priority: 1 }],
    { budget: { max: 4 }, existing: [{ q: 'What does DBMS stand for?', a: 'Database management system' }] });
  t('a card the class already has is dropped', against.active.length === 0 && against.dropped.dup === 1, against);
  const self = bd.filterCards([{ kind: 'basic', front: 'What is a primary key, the unique identifier?', back: 'The unique identifier', priority: 1 }], { budget: { max: 4 } });
  t('a card whose answer is on its front is dropped', self.active.length === 0 && self.dropped.self === 1, self.dropped);
}

console.log('\ncleanLesson');
{
  const blocks = [
    { kind: 'read', title: 'A', markdown: 'Databases store data [1]. They are fast.[2][3] The supplied page does not explain indexes. Use `arr[1]` and array[1] = 5 here.' },
    { kind: 'read', title: 'B', markdown: 'A short follow-up.' },
    { kind: 'recap', title: 'Recap', points: ['Know it [4].'] },
    { kind: 'read', title: 'C', markdown: 'Text after the recap that is long enough to stand alone. '.repeat(10) },
  ];
  const r = bd.cleanLesson(blocks);
  const all = r.blocks.map((b) => b.markdown || (b.points || []).join(' ')).join(' ');
  t('citation markers are stripped', !/\[\d\]/.test(all.replace('`arr[1]`', '').replace('array[1] = 5', '')), all);
  t('code and real indexes are kept', all.includes('`arr[1]`') && all.includes('array[1] = 5'), all);
  t('meta sentences are dropped', !/supplied page/.test(all) && r.stripped === 1, all);
  t('short consecutive reads merge', r.blocks[0].markdown.includes('A short follow-up.') && r.blocks.filter((b) => b.kind === 'read').length === 2, r.blocks.map((b) => b.title));
  t('the recap is moved last', r.blocks[r.blocks.length - 1].kind === 'recap', r.blocks.map((b) => b.kind));
  const many = Array.from({ length: 30 }, (_, i) => ({ kind: 'example', title: 'E' + i, markdown: 'Example ' + i }));
  const capped = bd.cleanLesson([...many, { kind: 'recap', title: 'R', points: ['p'] }]);
  t('at most 18 blocks, the recap kept', capped.blocks.length === 18 && capped.blocks[17].kind === 'recap');
  const v = bd.validateLesson({ blocks, flashcards: [{ front: 'Why are databases fast [1]?', back: 'Indexes [2].', priority: 1 }] });
  t('validateLesson cleans too', !/\[\d\]/.test(v.value.flashcards[0].front + v.value.flashcards[0].back) && v.value.blocks[v.value.blocks.length - 1].kind === 'recap', v.value);
  const gaps = bd.validateLesson({ blocks: [{ kind: 'read', title: 'x', markdown: 'more' }] }, { cards: false });
  t('a gap follow-up needs no cards', !gaps.error && gaps.value.flashcards.length === 0);
}

console.log('\nthe sanity gate (the placeholder lesson)');
{
  const placeholder = [{ kind: 'read', title: 'Intro', markdown: 'No malformed JSON was provided to repair, so this is a placeholder matching the exact schema requirements.' }];
  t('placeholder text is rejected', /filler/.test(bd.sanityProblem(placeholder, { pages: 1 })));
  t('a lesson too short for its pages is rejected', /too short/.test(bd.sanityProblem([{ kind: 'read', title: 'x', markdown: 'Tiny.' }], { pages: 3, sourceChars: 4000 })));
  t('a real lesson passes', bd.sanityProblem([{ kind: 'read', title: 'x', markdown: 'Real teaching. '.repeat(60) }], { pages: 3, sourceChars: 4000 }) === '');
  t('a sparse slide needs less', bd.sanityProblem([{ kind: 'read', title: 'x', markdown: 'Short but fine. '.repeat(8) }], { pages: 2, sourceChars: 200 }) === '');
}

console.log('\nboilerplate pages');
{
  t('the objectives slide is boilerplate, not material', M.boilerplate.has(2) && !M.content.includes(2));
  t('...and its bullets become learning objectives', M.objectives.some((o) => /units of measure/.test(o)), M.objectives);
  const copy = bd.sourceModel([
    { n: 1, lines: [T('Recursion'), L('A function that calls itself, with a base case that stops it and a step toward it.')] },
    { n: 2, lines: [T('Copyright'), L('Copyright © 2019 Pearson Education, Inc. All Rights Reserved')] },
    { n: 3, lines: [T('Acknowledgements'), L('These slides are adapted from material by the textbook authors')] },
    { n: 4, lines: [T('Questions?'), L('Thank you for listening today')] },
  ]);
  t('copyright, acknowledgements and closing slides are not material', copy.content.join() === '1', { content: copy.content, bp: [...copy.boilerplate] });
  t('a real slide titled with a boilerplate word but full of content stays',
    bd.sourceModel([{ n: 1, lines: [T('Outline of the algorithm'), ...Array.from({ length: 6 }, (_, i) => L(`Step ${i}: compare the key with element ${i} and swap when it is smaller than the pivot value`))] }]).content.join() === '1');
}

console.log('\nfallback topics merge short runs into a neighbour');
{
  const topics = [{ title: 'The Measures of Speed and Capacity', key_points: ['Kilo Mega Giga powers of ten and two'], pages: '5' }];
  const add = bd.fallbackTopics([6], M, topics);
  t('a one-page run that belongs with the topic next to it joins it', add.length === 0 && topics[0].pages === '5, 6'
    && topics[0].key_points.some((k) => /133MHz/.test(k)), { add, topics });
  const far = [{ title: 'Computer organization versus architecture', key_points: ['organization', 'architecture'], pages: '3' }];
  t('a run with no fitting neighbour still gets its own topic', bd.fallbackTopics([7], M, far).length === 1);
}

console.log('\nitemMissing ignores heading fragments');
{
  t('a one-word fragment is never a gap', !bd.itemMissing({ page: 1, text: 'Examples', title: false }, bd.tokensOf('')));
  t('a fragment with a number still is', bd.itemMissing({ page: 1, text: 'Giga 10^9', title: false }, bd.tokensOf('')));
}

console.log('\nan empty answer is never "repaired" into a lesson');
{
  calls = [];
  responder = () => reply('');
  let threw = null;
  try {
    await ai.generateJSON({ system: 's', prompt: 'go', schema: bd.LESSON_SCHEMA, validate: bd.validateLesson, key: 'x:empty' });
  } catch (e) { threw = e; }
  t('it fails as retryable bad_json', threw && threw.kind === 'bad_json' && threw.retryable === true, threw && threw.message);
  t('no repair ask was sent', calls.length === 1 && !calls.some((c) => /malformed JSON/.test(JSON.stringify(c.body))), calls.length);
}

// ── v2 lessons: typed steps, lint repair, upgrade ─────────────────────────
console.log('\nv2 — end to end');
{
  const { TREENODE } = await import('./fixtures/lesson-v2.mjs');
  const { TREENODE_SHEET } = await import('./fixtures/cheat-sheet.mjs');
  let nCard = 0;
  let sheetMode = 'good', sheetAsks = 0, sheetFixes = 0;
  const WORDS = ['heap', 'graph', 'queue', 'stack', 'trie', 'hash', 'sort', 'merge', 'split', 'rotate', 'balance', 'height', 'depth', 'level', 'parent', 'sibling'];
  // Distinct cards per answer, so the class's near-duplicate filter keeps them.
  const cardsOnce = () => Array.from({ length: 4 }, () => { const w = WORDS[nCard % WORDS.length] + (nCard++); return { front: `Explain ${w} precisely?`, back: `${w} answer`, tag: 'definition' }; });
  const v2fix = (title, mut = (x) => x) => mut({ ...JSON.parse(JSON.stringify(TREENODE)), title, flashcards: cardsOnce() });
  const noHook = (x) => ({ ...x, steps: x.steps.slice(1) });
  bd.setPageReader(async () => null);
  const F8 = { id: 'f8', name: 'L8.pdf', mime: 'application/pdf' }, F9 = { id: 'f9', name: '25slide.pdf', mime: 'application/pdf' };
  classes[0].modules[0].files.push(F8, F9);
  let mode = 'good';
  let fixes = 0;
  responder = (body) => {
    const text = body.messages.find((m) => m.role === 'user').content.map((p) => p.text || '').join('');
    if (/Break it into the TOPICS/.test(text)) return reply(TOPICS);
    if (/STUDY GUIDE for this topic/.test(text)) {
      sheetAsks++;
      if (sheetMode === 'broken') return reply({ nothing: 'useful' });
      return reply(sheetMode === 'thin' ? { tldr: '', sections: [{ title: 'A', kind: 'points', items: [{ term: '', text: 'tiny' }] }] } : TREENODE_SHEET);
    }
    if (/study guide breaks some rules/.test(text)) { sheetFixes++; return reply(TREENODE_SHEET); }
    if (/breaks some rules/.test(text)) { fixes++; return reply(mode === 'stubborn' ? v2fix('Fixed?', noHook) : v2fix('Fixed')); }
    if (/visual learner/.test(text)) {
      const m = text.match(/TOPIC: (\w+)/);
      return reply(mode === 'good' ? v2fix(m ? m[1] : 'X') : v2fix(m ? m[1] : 'X', noHook));
    }
    const m = text.match(/title: (\w+)/);
    return reply(lessonFor(m ? m[1] : 'X'));
  };
  bd.setLessonFormat('v2');
  calls = [];
  const d9 = await bd.run('c1', 'm1', F9);
  t('a v2 breakdown finishes', d9.status === 'ready', { status: d9.status, error: d9.error, t: d9.topics.map((x) => x.error) });
  t('its lessons are version 2', d9.topics.every((x) => x.lesson && x.lesson.version === 2 && x.lesson.steps.length === 9));
  t('the v2 prompt asked for data diagrams', calls.some((c) => /Never output SVG/.test(JSON.stringify(c.body))));
  t('a lesson that passes the lint needs no fix ask', fixes === 0 && calls.length - sheetAsks === 3, calls.length);
  t('then one cheat sheet ask per lesson', sheetAsks === 2 && sheetFixes === 0, { sheetAsks, sheetFixes });
  const e9 = await bd.sheetOf('f9', d9.topics[0].id);
  t('the sheet is saved, current, with the running example filled in', e9 && !e9.stale && e9.sheet.sections.length === 4 && e9.sheet.diagram.nodes.length === 7, e9);
  t('...in its own synced doc', docsSaved.some((d) => d.path === 'studyos_sheets/f9'));
  t('...stamped with the sheet spec, so an older spec reads as stale', e9.v === cs.SHEET_V && cs.SHEET_V === 2);
  t('...and the run cleared its label counter', !bd.peek('f9').sheets);
  const n9 = sheetAsks;
  await bd.run('c1', 'm1', F9);
  t('a finished run does not ask for current sheets again', sheetAsks === n9, sheetAsks);
  const fixable = sheetAsks;
  sheetMode = 'thin';
  const e9b = await bd.writeSheet('f9', d9.topics[1].id, { fresh: true });
  t('a thin sheet gets ONE fix ask, and the better answer is kept', sheetAsks === fixable + 1 && sheetFixes === 1 && e9b.sheet.sections.length === 4, { sheetAsks, sheetFixes });
  t('the real tokenizer finds a missing checklist point',
    cs.missingPoints(e9b.sheet, ['TreeNode holds element, left and right', 'AVL rotations rebalance in 1.44 log n'], bd.tokensOf).join() === 'AVL rotations rebalance in 1.44 log n');
  sheetMode = 'good';
  const [ja, jb] = [bd.writeSheet('f9', d9.topics[1].id), bd.writeSheet('f9', d9.topics[1].id)];
  t('two calls at once share one job', ja === jb);
  await ja;
  t('not marked for review', d9.topics.every((x) => !x.needsReview));
  const c9 = deck.byNotePrefix('c1', bd.notePrefixFor('f9'));
  t('its flashcards joined the deck', c9.length === 8, c9.length);
  t('the checks read v2 lessons too', /NullPointerException/.test(bd.lessonText(bd.blocksOf(d9.topics[0].lesson), [])));

  console.log('\nv2 — the lint repair loop');
  mode = 'fixable'; fixes = 0;
  await bd.regenerate('f9', d9.topics[0].id, F9, { note: 'more diagrams' });
  let t0 = bd.peek('f9').topics[0];
  t('a lesson without a hook gets ONE fix ask', fixes === 1, fixes);
  t('the rewritten lesson got a new sheet', !(await bd.sheetOf('f9', d9.topics[0].id)).stale);
  t('...whose answer is kept', t0.lesson.title === 'Fixed' && t0.lesson.steps[0].type === 'hook' && !t0.needsReview, t0.lesson.title);
  t('her rewrite note reaches the prompt', calls.some((c) => /THE STUDENT ASKED FOR THIS REWRITE: more diagrams/.test(JSON.stringify(c.body))));
  mode = 'stubborn'; fixes = 0;
  sheetMode = 'broken';
  await bd.regenerate('f9', d9.topics[0].id, F9);
  t('a sheet that fails never fails its lesson', bd.peek('f9').topics[0].status === 'ready' && !bd.peek('f9').sheets);
  t('...and its old sheet now reads as stale (written on the next open)', (await bd.sheetOf('f9', d9.topics[0].id)).stale === true);
  sheetMode = 'good';
  t0 = bd.peek('f9').topics[0];
  t('at most 2 fix asks', fixes === 2, fixes);
  t('...then what is valid is saved, marked needs review', t0.status === 'ready' && t0.needsReview === true && t0.lesson.version === 2);
  const versions = await bd.versionsOf('f9', t0.id);
  t('the last 2 versions are kept', versions.length === 2 && versions[0].lesson.title === 'Fixed', versions.map((v) => v.lesson.title));
  t('...in their own synced doc', docsSaved.some((d) => d.path === 'studyos_lessons_prev/f9'));
  await bd.restoreVersion('f9', t0.id, 0);
  t('switching back restores that version', bd.peek('f9').topics[0].lesson.title === 'Fixed' && (await bd.versionsOf('f9', t0.id))[0].lesson.title === 'Keys');

  console.log('\nv2 — upgrading a v1 document');
  mode = 'good';
  bd.setLessonFormat('v1');
  const d8 = await bd.run('c1', 'm1', F8);
  t('a v1 document to upgrade', d8.topics.every((x) => !x.lesson.version));
  const before = deck.byNotePrefix('c1', bd.notePrefixFor('f8')).filter(deck.isLive).map((c) => c.id);
  bd.setLessonFormat('v2');
  bd.setProgress('f8', d8.topics[0].id, { block: 2, wrong: [{ b: 0, q: 0 }] });
  await bd.upgradeAll('f8', F8);
  const u = bd.peek('f8');
  t('every topic is now v2', u.topics.every((x) => x.lesson.version === 2) && u.status === 'ready', u.topics.map((x) => x.status));
  t('the label counter is cleared', !u.upgrade);
  const after = deck.byNotePrefix('c1', bd.notePrefixFor('f8')).filter(deck.isLive).map((c) => c.id);
  t('the v1 cards are kept', before.every((id) => after.includes(id)), { before, after });
  t('new cards were added beside them', after.length > before.length, after.length);
  t('old progress no longer points into the new steps', !u.topics[0].progress.wrong && !u.topics[0].progress.block);
  t('the v1 lesson is a previous version', (await bd.versionsOf('f8', u.topics[0].id))[0].lesson.blocks.length >= 1);
  const again = deck.byNotePrefix('c1', bd.notePrefixFor('f8')).filter(deck.isLive).length;
  await bd.upgradeAll('f8', F8);
  t('upgrading again does nothing (no v1 topics left)', deck.byNotePrefix('c1', bd.notePrefixFor('f8')).filter(deck.isLive).length === again);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
