// Tests for "Generate notes": ai.generateText and js/modules/notes-gen.js.
//
// The cases this file exists for:
//
//   "every PDF goes to the model as a file, in ONE ask"
//       The point of the feature is what Veda did by hand: several PDFs and
//       one prompt in one Claude chat, one note back.
//
//   "the notes go to Claude in the browser, not the general AI pick"
//       Notes have their own ORCA model (default: Claude in the browser);
//       her other AI keeps its own setting.
//
//   "Markdown survives a chat site"
//       ORCA reads a reply's DISPLAYED text. The notes are asked for inside a
//       code block, and the block's label lines are dropped on the way back.
//
//   "re-running the same files replaces the note, other files do not"
//       The dedup key is the set of files plus the prompt text.
//
// Every provider is stubbed at fetch — nothing here reaches a real API.
// Run with:  node scripts/test-notes-gen.mjs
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
const notes = [];             // files the run added
let testCls = { modules: [] };
globalThis.window = {
  STUDYOS_CONFIG: { cloudflare: { ai: { enabled: true, baseUrl: 'http://127.0.0.1:8781', site: 'claude' } } },
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  _sosBridge: {
    getClasses: () => [], getEvents: () => [], getTasks: () => [], getNotes: () => [],
    getKsu: () => ({ modules: [] }), getModules: () => [], getSnapshot: () => null, subscribe: () => () => {},
    resolveBlob: async (f) => new Blob([f.bytes || '%PDF-1.4 x']),
    // Files land in the module's list, as an upload does (handleFilesAdded).
    addFiles: async (classId, modId, files, opts) => {
      const mod = (testCls.modules || []).find((m) => m.id === modId);
      if (!mod) return 0;
      files.forEach((f, i) => { const m = Object.assign({}, opts.extra ? opts.extra(f) : null, { id: 'new' + i, name: f.name, mime: f.type }); mod.files.push(m); notes.push({ modId, file: f, meta: m }); });
      return files.length;
    },
  },
};
globalThis.CustomEvent = class { constructor(t, i) { this.type = t; this.detail = (i || {}).detail; } };
globalThis.FileReader = class {
  readAsDataURL(blob) {
    blob.arrayBuffer().then((buf) => { this.result = 'data:application/pdf;base64,' + Buffer.from(buf).toString('base64'); this.onload(); });
  }
};

let calls = [];
let responder = () => new Response('{}', { status: 200 });
globalThis.fetch = async (url, init = {}) => {
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  calls.push({ url: String(url), body });
  return responder({ url: String(url), body });
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const reply = (content, finish = 'stop', model = 'claude/free') => json({ model, choices: [{ message: { content }, finish_reason: finish }] });

const ai = await import(new URL('../StudyOS/js/modules/ai.js', import.meta.url).href);
const gen = await import(new URL('../StudyOS/js/modules/notes-gen.js', import.meta.url).href);
ai.setSleep(async () => {});
// pdf.js is browser-only: the text-only fallback reads this instead.
ai.setPdfText(async (b64) => `--- page 1 ---\ntext of ${b64}`);

const ORCA_LIST = [
  { backend_key: 'deepseek/free', display_name: 'DeepSeek (browser)', provider_model_id: 'deepseek-web', routable: true, why: '', browser: true },
  { backend_key: 'claude/free', display_name: 'Claude (browser)', provider_model_id: 'claude-web', routable: true, why: '', browser: true },
];
ai.saveSettings({ provider: 'orca', keys: { orca: 'orca_sk_x' }, baseUrl: { orca: 'https://orca.test/v1' },
  orcaPick: 'deepseek/free', orcaModels: { list: ORCA_LIST, detectedAt: Date.now() } });

const A = { b64: 'QUFB', name: 'Lecture 1.pdf', size: 3 };
const Bp = { b64: 'QkJC', name: 'Lecture 2.pdf', size: 3 };

// ── notesFromReply ────────────────────────────────────────────────────────
console.log('\nnotesFromReply');
t('the body of a four-backtick block, inner code kept',
  ai.notesFromReply('````markdown\n# Title\n\n```js\nx()\n```\n\n- a\n````') === '# Title\n\n```js\nx()\n```\n\n- a\n');
t('a chat site\'s display text: the label lines go',
  ai.notesFromReply('markdown\n# Title\n| a | b |\n|---|---|\n| 1 | 2 |\nCopy') === '# Title\n| a | b |\n|---|---|\n| 1 | 2 |\n');
t('a code example lower down is not taken for the wrapper',
  ai.notesFromReply('# Notes\n' + 'Intro text that is long enough to be prose. '.repeat(6) + '\n```js\nx()\n```\nMore.').startsWith('# Notes'));
t('a cut-off block keeps what was written', ai.notesFromReply('````markdown\n# T\n- one') === '# T\n- one\n');
t('joinCut drops a repeated overlap', ai.joinCut('alpha beta gamma delta', 'gamma delta epsilon') === 'alpha beta gamma delta epsilon');

// ── notesPick ─────────────────────────────────────────────────────────────
console.log('\nnotesPick');
t('defaults to Claude in the browser', ai.notesPick() === 'claude/free');
ai.saveSettings({ notesPick: 'deepseek/free' });
t('her own notes pick wins', ai.notesPick() === 'deepseek/free');
ai.saveSettings({ notesPick: '' });

// ── generateText ──────────────────────────────────────────────────────────
console.log('\ngenerateText (ORCA)');
calls = [];
responder = () => reply('````markdown\n# Week 1\n- point\n````');
let out = await ai.generateText({ prompt: 'Make study notes.', pdfs: [A, Bp] });
const body = calls[0].body;
const parts = body.messages.find((m) => m.role === 'user').content;
t('one ask for all the PDFs', calls.length === 1);
t('sent to Claude in the browser, not her general pick', body.model === 'claude/free', body.model);
t('every PDF is a file part', Array.isArray(parts) && parts.filter((p) => p.type === 'file').map((p) => p.file.filename).join() === 'Lecture 1.pdf,Lecture 2.pdf', parts);
t('no extracted-text copy rides along', !JSON.stringify(parts).includes('<document>'));
t('the prompt and the reply rule are typed', parts[0].type === 'text' && parts[0].text.startsWith('Make study notes.') && parts[0].text.includes('````markdown'), parts[0]);
t('the notes come back as Markdown', out.text === '# Week 1\n- point\n', out.text);
t('names who wrote them', out.servedBy === 'claude/free' && ai.servedName(out.servedBy) === 'Claude (browser)');
t('no response_format (ORCA)', !('response_format' in body));

console.log('\ngenerateText: fallbacks');
calls = [];
let n = 0;
responder = () => (n++ === 0
  ? json({ error: { message: 'claude/free: missing capabilities input_modality file' } }, 404)
  : reply('# Plain'));
out = await ai.generateText({ prompt: 'Notes.', pdfs: [A] }).catch((e) => e);
t('no model reads files: once more as text, flagged', out && out.textOnly === true && out.text === '# Plain\n', out);
t('...and that retry carries no file part', calls.length === 2 && !JSON.stringify(calls[1].body).includes('"type":"file"'));

calls = []; n = 0;
responder = () => reply(n++ === 0 ? '````markdown\n# Long\n- one' : '- two\n````', n === 1 ? 'length' : 'stop');
out = await ai.generateText({ prompt: 'Notes.', pdfs: [A] });
t('a cut-off answer is continued and joined', calls.length === 2 && out.text === '# Long\n- one\n- two\n', out.text);
t('the continuation carries what was written', JSON.stringify(calls[1].body).includes('<partial>'));

let err = await ai.generateText({ prompt: 'x', pdfs: [{ b64: 'x', name: 'Huge.pdf', size: 30 * 1024 * 1024 }] }).catch((e) => e);
t('a PDF over 24 MB is refused before sending', err && err.kind === 'too_large');

calls = [];
responder = () => reply('');
err = await ai.generateText({ prompt: 'x', pdfs: [A] }).catch((e) => e);
t('an empty answer fails, it is never saved', err && err.kind === 'empty');

// ── spillText: one file per document block ────────────────────────────────
console.log('\nspillText');
const big = 'y'.repeat(9000);
const sp = ai.spillText(`<document>\n${big}\n</document>\n<document>\n${big}\n</document>\nDo it.`);
t('two big documents become two files', sp.files.map((f) => f.file.filename).join() === 'document-1.txt,document-2.txt', sp.files.map((f) => f.file.filename));
t('the instructions stay typed', /Do it\.$/.test(sp.text));

// ── notes-gen.generate ────────────────────────────────────────────────────
console.log('\nnotes-gen');
t('runKey ignores file order', gen.runKey(['a', 'b'], 'p') === gen.runKey(['b', 'a'], 'p'));
t('runKey changes with the prompt', gen.runKey(['a'], 'p1') !== gen.runKey(['a'], 'p2'));
t('runKey changes with the files', gen.runKey(['a'], 'p') !== gen.runKey(['a', 'b'], 'p'));
t('default title names the first file and the rest',
  gen.defaultTitle([{ name: 'Ch 3.pdf' }, { name: 'Ch 4.pdf' }]) === 'Notes: Ch 3 (+1)');
t('Word, PowerPoint and PDF can be used; images cannot',
  gen.canUse({ id: 'a', name: 'x.pdf' }) && gen.canUse({ id: 'b', name: 'x.pptx' }) && gen.canUse({ id: 'c', name: 'x.docx' }) && !gen.canUse({ id: 'd', name: 'x.png' }));

calls = []; notes.length = 0;
responder = () => reply('````markdown\n# CS 3503 notes\n| a | b |\n|---|---|\n| 1 | 2 |\n````');
const cls = testCls = { id: 'c1', name: 'Computer Architecture', code: 'CS 3503', modules: [
  { id: 'docs', name: 'Lectures', type: 'documents', files: [], prompts: [], notes: [] },
  { id: 'd2', name: 'Other', type: 'documents', files: [], prompts: [], notes: [] }] };
const files = [{ id: 'f1', name: 'Ch1.pdf', mime: 'application/pdf' }, { id: 'f2', name: 'Ch2.pdf', mime: 'application/pdf' }];
const statuses = [];
const made = [];
const makePdf = async (o) => { made.push(o); return new File(['%PDF-1.4 notes'], o.title + '.pdf', { type: 'application/pdf' }); };
const res = await gen.generate({ cls, moduleId: 'docs', files, promptText: 'Notes for {{class}}.', promptId: 'p9', makePdf,
  onStatus: (s) => statuses.push(s) });
const sentText = calls[0].body.messages.find((m) => m.role === 'user').content[0].text;
t('the prompt is filled in for the class', sentText.startsWith('Notes for Computer Architecture.'), sentText.slice(0, 60));
t('the notes become ONE PDF', made.length === 1 && notes.length === 1 && notes[0].file.type === 'application/pdf', notes.map((n) => n.file.name));
t('by default it is filed in the module the files came from', notes[0].modId === 'docs' && cls.modules[0].files.length === 1, notes[0].modId);
t('the PDF is made from the Markdown, titled, naming its sources', made[0].markdown.includes('| a | b |') && made[0].title === 'Notes: Ch1 (+1)'
  && made[0].sources.join() === 'Ch1.pdf,Ch2.pdf' && made[0].className === 'Computer Architecture', made[0]);
const g = notes[0].meta.generated || {};
t('the file says it was generated, from what and by whom', g.key === gen.runKey(['f1', 'f2'], 'Notes for {{class}}.')
  && g.sourceFiles.join() === 'Ch1.pdf,Ch2.pdf' && g.promptId === 'p9' && g.servedBy === 'claude/free', g);
t('no underscore keys (they are stripped on save)', !Object.keys(notes[0].meta).some((k) => k[0] === '_'));
t('it reports the file, its Markdown and who wrote it', res.moduleId === 'docs' && res.fileId === 'new0'
  && /CS 3503 notes/.test(res.markdown) && res.servedBy === 'Claude (browser)', res);
notes.length = 0;
await gen.generate({ cls, moduleId: 'docs', files, promptText: 'Notes for {{class}}.', targetId: 'd2', makePdf });
t('only when she picks another module does it go there', notes.length === 1 && notes[0].modId === 'd2');
t('an earlier PDF is never replaced', cls.modules[0].files.length === 1 && cls.modules[1].files.length === 1);
t('progress was shown along the way', statuses.some((s) => /Reading Ch1\.pdf/.test(s)) && statuses.some((s) => /Sending 2 PDFs/.test(s)), statuses);
t('a finished run is not offered for Retry', gen.lastRun() === null);

responder = () => json({ error: { message: 'key revoked' } }, 401);
err = await gen.generate({ cls, moduleId: 'docs', files, promptText: 'p', makePdf }).catch((e) => e);
t('a failure reaches the page with its reason', err && /rejected the key/.test(err.message), err && err.message);
t('a run that failed in this tab is not left for Retry', gen.lastRun() === null);
err = await gen.generate({ cls, moduleId: 'docs', files: [], promptText: 'p' }).catch((e) => e);
t('no files: a plain message, nothing sent', err && /Pick at least one file/.test(err.message));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
