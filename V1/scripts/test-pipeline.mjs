// Tests for js/modules/pipeline.js and the generated-output bridge (spec P-3/P-5).
//
// Three behaviours here are the reason the file exists:
//
//   "regenerating replaces rather than stacks"
//       "Regenerate with a different prompt" is a listed feature, so this path
//       runs repeatedly for one deck. Without the replace, a class accumulates
//       near-identical copies and the newest is indistinguishable from the rest.
//
//   "provenance survives serialization"
//       _sosSerializeClasses() strips underscore-prefixed keys on the way to
//       storage. Provenance kept under one vanished on the first save, which
//       silently broke the dedup that depends on it.
//
//   "the App Check token is attached"
//       Every /api/ai/* route is gated. If the client silently stops sending
//       the header, every pipeline call 401s and the failure looks like a
//       server problem rather than a client one.
//
//   "watchJob backs off and can be cancelled"
//       A deck takes minutes. A fixed fast poll would hammer the Worker while
//       nobody is looking, and a watch that outlives its panel leaks a timer.
//
// Run with:  npm run test:pipeline
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
const t = (name, cond) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
};

globalThis.window = {
  STUDYOS_CONFIG: { cloudflare: { ai: { enabled: true, baseUrl: 'https://ai.test' } } },
  _fbAppCheckToken: async () => 'tok-123',
};

const pipeline = await import(new URL('../StudyOS/js/modules/pipeline.js', import.meta.url).href);

// ── Request plumbing ──────────────────────────────────────────────────────
console.log('\npipeline: request plumbing');
let lastReq = null;
globalThis.fetch = async (url, init) => {
  lastReq = { url: String(url), init };
  return new Response(JSON.stringify({ ok: true, job: { id: 'j1', status: 'queued' } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } });
};

t('enabled() reflects config', pipeline.enabled() === true);

const { job, cached } = await pipeline.runPrompt({
  file: { id: 'f1', name: 'Lecture 3.pdf' },
  prompt: 'rewrite it', classId: 'c1', outputModuleId: 'm1',
});
t('posts to /api/ai/jobs', lastReq.url === 'https://ai.test/api/ai/jobs');
t('sends the App Check token', lastReq.init.headers['X-Firebase-AppCheck'] === 'tok-123');
t('returns the job', job.id === 'j1');
t('cached defaults false', cached === false);

const sent = JSON.parse(lastReq.init.body);
t('carries fileId', sent.fileId === 'f1');
t('carries the prompt text', sent.prompt === 'rewrite it');
t('omits slideCount when unknown', !('slideCount' in sent));
// The rewrite path's wire format must be byte-identical to before `mode`
// existed: the dormant Worker knows nothing about the field, and an absent
// mode is what makes every job already in jobs.json keep working.
t('omits mode on the default rewrite path', !('mode' in sent));

// ── Deck jobs go to NotebookLM ────────────────────────────────────────────
console.log('\npipeline: deck mode');
await pipeline.runPrompt({
  file: { id: 'f3', name: 'Lecture 4.pdf' },
  prompt: 'make slides', classId: 'c1', mode: 'notebooklm',
});
const deckSent = JSON.parse(lastReq.init.body);
t('carries mode when asked', deckSent.mode === 'notebooklm');
// config.site is 'claude'. A deck job carrying that would send the driver to
// load_deck_site('claude'), which exits — so mode has to win here.
t('forces site=notebooklm over the configured chat site',
  deckSent.site === 'notebooklm');

await pipeline.runPrompt({ file: { id: 'f4' }, prompt: 'p', mode: 'rewrite' });
t("an explicit mode:'rewrite' is still omitted from the wire",
  !('mode' in JSON.parse(lastReq.init.body)));

// A missing token must not throw here — the Worker answers 401 and that is the
// single failure path.
window._fbAppCheckToken = async () => null;
await pipeline.runPrompt({ file: { id: 'f2' }, prompt: 'p' });
t('no token still sends the request', !('X-Firebase-AppCheck' in lastReq.init.headers));
window._fbAppCheckToken = async () => 'tok-123';

// ── Errors ────────────────────────────────────────────────────────────────
console.log('\npipeline: errors');
globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, error: 'monthly_cap', spend: 20, cap: 20 }),
  { status: 402, headers: { 'Content-Type': 'application/json' } });
let caught = null;
try { await pipeline.runPrompt({ file: { id: 'f' }, prompt: 'p' }); } catch (e) { caught = e; }
t('a capped request rejects', !!caught);
t('surfaces the server reason', caught.message === 'monthly_cap');
t('keeps the status code', caught.status === 402);

// A batch reports per file rather than aborting on the first failure.
globalThis.fetch = async (url, init) => {
  const b = JSON.parse(init.body);
  if (b.fileId === 'bad') return new Response(JSON.stringify({ ok: false, error: 'nope' }), { status: 400 });
  return new Response(JSON.stringify({ ok: true, job: { id: 'j-' + b.fileId, status: 'queued' } }), { status: 200 });
};
const batch = await pipeline.runBatch(
  [{ id: 'a' }, { id: 'bad' }, { id: 'c' }], { prompt: 'p' });
t('batch runs every file', batch.length === 3);
t('one failure does not abort the rest', batch[0].ok && !batch[1].ok && batch[2].ok);
t('the failure names itself', batch[1].error === 'nope');

// ── watchJob ──────────────────────────────────────────────────────────────
console.log('\npipeline: watchJob');
{
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ ok: true, job: { id: 'j', status: calls >= 3 ? 'done' : 'running', progress: calls * 30 } }),
      { status: 200 });
  };
  const seen = [];
  await new Promise((res) => {
    pipeline.watchJob('j', (j) => { seen.push(j.status); if (j.status === 'done') res(); });
  });
  t('polls until done', seen[seen.length - 1] === 'done');
  t('reported progress along the way', seen.length >= 2);
}
{
  // Cancelling must stop the polling, or a closed panel leaks a timer forever.
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ ok: true, job: { id: 'j', status: 'running' } }), { status: 200 });
  };
  const cancel = pipeline.watchJob('j', () => {});
  await new Promise(r => setTimeout(r, 50));
  cancel();
  const after = calls;
  await new Promise(r => setTimeout(r, 150));
  t('cancel stops the polling', calls === after);
}

// ── addGeneratedNote (the bridge half) ────────────────────────────────────
console.log('\nbridge: addGeneratedNote');
{
  // Lift the real implementation out of studyos.js so the test covers the
  // shipped code rather than a paraphrase of it.
  const src = readFileSync(resolve(root, 'StudyOS/js/studyos.js'), 'utf8');
  const m = src.match(/window\._sosBridge\.addGeneratedNote = \(spec\) => \{[\s\S]*?\n\};/);
  if (!m) { fail++; console.log('  FAIL could not locate addGeneratedNote'); }
  else {
    const classes = [{ id: 'c1', name: 'DB', modules: [] }];
    let persisted = 0;
    const ctx = {
      classes,
      findClassOrKsu: (id) => classes.find(c => c.id === id),
      persistForCls: () => { persisted++; },
      renderModules: () => {}, refreshModuleNoteList: () => {},
      currentClassId: null, ICONS: { notes: '📝' },
      window: { _sosBridge: {} },
    };
    const fn = new Function(
      'classes', 'findClassOrKsu', 'persistForCls', 'renderModules',
      'refreshModuleNoteList', 'currentClassId', 'ICONS', 'window',
      m[0] + '; return window._sosBridge.addGeneratedNote;'
    )(ctx.classes, ctx.findClassOrKsu, ctx.persistForCls, ctx.renderModules,
      ctx.refreshModuleNoteList, ctx.currentClassId, ctx.ICONS, ctx.window);

    const n1 = fn({
      classId: 'c1', title: 'Rewritten — Lecture 3.pdf', body: '## Slide 1',
      meta: { sourceFileId: 'f1', promptId: 'p1', promptVersion: 2, model: 'claude-opus-5' },
    });
    t('creates the note', !!n1 && n1.title.includes('Lecture 3'));
    t('creates a Generated module on demand', classes[0].modules.length === 1
      && classes[0].modules[0].name === 'Generated' && classes[0].modules[0].type === 'notes');
    t('records provenance', n1._sos.promptVersion === 2 && n1._sos.model === 'claude-opus-5');
    t('persisted', persisted === 1);

    // Regenerating the SAME source must replace, not stack.
    const n2 = fn({
      classId: 'c1', title: 'Rewritten — Lecture 3.pdf', body: '## Slide 1 (v2)',
      meta: { sourceFileId: 'f1', promptId: 'p9', promptVersion: 1 },
    });
    t('regenerate replaces rather than stacks', classes[0].modules[0].notes.length === 1);
    t('keeps the note id stable across regenerate', n2.id === n1.id);
    t('body updated', classes[0].modules[0].notes[0].body === '## Slide 1 (v2)');

    // A DIFFERENT source is a different note.
    fn({ classId: 'c1', title: 'Lecture 4', body: 'x', meta: { sourceFileId: 'f2' } });
    t('a different source adds a note', classes[0].modules[0].notes.length === 2);

    t('unknown class is a no-op', fn({ classId: 'nope', body: 'x' }) === null);
    t('missing spec is a no-op', fn(null) === null);

    // A DOCUMENTS module must never receive the note. Every module carries a
    // `notes` array regardless of type, so this write succeeds silently and
    // then renders nowhere — the note is stored, invisible and unreachable.
    // P-4's auto-run passes the module the FILE landed in, which is a
    // documents module by definition, so without the type guard every
    // auto-run result vanishes. Caught in a real browser, not by a stub.
    const classes2 = [{
      id: 'c2', name: 'Auto', modules: [
        { id: 'docs', name: 'Source Material', type: 'documents', files: [], prompts: [], notes: [] },
      ],
    }];
    const fn2 = new Function(
      'classes', 'findClassOrKsu', 'persistForCls', 'renderModules',
      'refreshModuleNoteList', 'currentClassId', 'ICONS', 'window',
      m[0] + '; return window._sosBridge.addGeneratedNote;'
    )(classes2, (id) => classes2.find(c => c.id === id), () => {}, () => {}, () => {},
      null, { notes: '📝' }, { _sosBridge: {} });

    fn2({ classId: 'c2', moduleId: 'docs', title: 'T', body: 'B', meta: { sourceFileId: 'f9' } });
    const docsMod = classes2[0].modules.find(x => x.id === 'docs');
    const genMod = classes2[0].modules.find(x => x.name === 'Generated');
    t('a documents module never receives the note', docsMod.notes.length === 0, docsMod.notes);
    t('it goes to a Generated notes module instead', !!genMod && genMod.notes.length === 1);
    t('and that module is type notes', genMod && genMod.type === 'notes');

    // An explicit NOTES module is still honoured.
    const classes3 = [{
      id: 'c3', name: 'N', modules: [
        { id: 'mynotes', name: 'My Notes', type: 'notes', files: [], prompts: [], notes: [] },
      ],
    }];
    const fn3 = new Function(
      'classes', 'findClassOrKsu', 'persistForCls', 'renderModules',
      'refreshModuleNoteList', 'currentClassId', 'ICONS', 'window',
      m[0] + '; return window._sosBridge.addGeneratedNote;'
    )(classes3, (id) => classes3.find(c => c.id === id), () => {}, () => {}, () => {},
      null, { notes: '📝' }, { _sosBridge: {} });
    fn3({ classId: 'c3', moduleId: 'mynotes', title: 'T', body: 'B', meta: { sourceFileId: 'f1' } });
    t('an explicit notes module IS honoured',
      classes3[0].modules.find(x => x.id === 'mynotes').notes.length === 1);
    t('no extra Generated module was created', classes3[0].modules.length === 1);

    // With the notes up (js/sos-notebook.js), the note is a Notebook page in
    // the module's folder: handed to SOSNotes.putGenerated as HTML, with its
    // source for replace-on-regenerate, and mod.notes is left alone.
    const md = src.match(/function _sosMdToHtml\(md\) \{[\s\S]*?\n\}/);
    const calls = [];
    const classes4 = [{ id: 'c4', name: 'NB', modules: [
      { id: 'nbmod', name: 'Lectures', type: 'notes', files: [], prompts: [], notes: [] } ] }];
    let persisted4 = 0;
    const fn4 = new Function(
      'classes', 'findClassOrKsu', 'persistForCls', 'renderModules',
      'refreshModuleNoteList', 'currentClassId', 'ICONS', 'window',
      md[0] + '\n' + m[0] + '; return window._sosBridge.addGeneratedNote;'
    )(classes4, (id) => classes4.find(c => c.id === id), () => { persisted4++; }, () => {}, () => {},
      null, { notes: '📝' }, { _sosBridge: {}, SOSNotes: { putGenerated: (f, spec) => { calls.push([f, spec]); return Promise.resolve({ id: 'p1' }); } } });
    const r4 = fn4({ classId: 'c4', moduleId: 'nbmod', title: 'Lecture 5', body: '## Heading\n- point', meta: { sourceFileId: 'f5', promptVersion: 4 } });
    t('the notes path hands the page to SOSNotes.putGenerated', calls.length === 1 && calls[0][0] === 'nbmod', calls);
    t('...as HTML, with its title and source', calls[0] && /<h2>Heading<\/h2>/.test(calls[0][1].html) && /<li>point<\/li>/.test(calls[0][1].html)
      && calls[0][1].title === 'Lecture 5' && calls[0][1].sourceId === 'f5' && calls[0][1].meta.promptVersion === 4, calls[0] && calls[0][1]);
    t('...returns the module and a saved promise', r4 && r4.moduleId === 'nbmod' && typeof r4.saved.then === 'function', r4);
    t('...and never writes mod.notes', classes4[0].modules[0].notes.length === 0 && persisted4 === 1);
  }
}

// ── The key must never be in a client file ────────────────────────────────
console.log('\nsecurity');
{
  const files = ['StudyOS/js/modules/pipeline.js', 'StudyOS/config/config.js', 'StudyOS/js/studyos.js'];
  let leaked = [];
  // Strip comments first. Both files legitimately DISCUSS the key and the
  // endpoint in prose explaining why neither may appear in client code — a scan
  // that cannot tell a comment from a call flags exactly the files whose
  // documentation is doing its job, and a check that cries wolf gets muted.
  const decomment = (s) => s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

  for (const f of files) {
    const code = decomment(readFileSync(resolve(root, f), 'utf8'));
    // A real key literal, not the env-var NAME.
    if (/sk-ant-[A-Za-z0-9_-]{10,}/.test(code)) leaked.push(f + ' (key literal)');
    if (/api\.anthropic\.com/.test(code)) leaked.push(f + ' (calls Anthropic directly)');
  }
  t('no Anthropic key or direct call in any client file', leaked.length === 0);
}

// ── addGeneratedDoc: the generated deck is filed as a real PDF document ────
console.log('\nbridge: addGeneratedDoc');
{
  // Lifted from the shipped source, like addGeneratedNote above.
  const src = readFileSync(resolve(root, 'StudyOS/js/studyos.js'), 'utf8');
  // Three pieces: the per-source lock map, the wrapper that chains onto it, and
  // the implementation — all lifted from the shipped source, so the concurrency
  // test below exercises the real serialisation rather than a paraphrase.
  const _lock = src.match(/const _sosGenDocLocks = new Map\(\);/);
  const _wrap = src.match(/window\._sosBridge\.addGeneratedDoc = \(spec\) => \{[\s\S]*?\n\};/);
  const _impl = src.match(/const _sosAddGeneratedDoc = async \(spec\) => \{[\s\S]*?\n\};/);
  const m = (_lock && _wrap && _impl)
    ? [_lock[0] + '\n' + _impl[0] + '\n' + _wrap[0]] : null;
  if (!m) { fail++; console.log('  FAIL could not locate addGeneratedDoc'); }
  else {
    const mk = () => {
      const classes = [{ id: 'c1', name: 'DB', modules: [] }];
      const calls = { saved: 0, uploaded: [], persisted: 0, deleted: [], fileAdded: 0 };
      const ctx = {
        classes,
        findClassOrKsu: (id) => classes.find(c => c.id === id),
        persistForCls: () => { calls.persisted++; },
        renderModules: () => {},
        _sosRefreshModFiles: () => {},
        currentClassId: null,
        ICONS: { documents: '📄' },
        showNotif: () => {},
        SosFileStore: {
          saveBlob: async (blob, name) => { calls.saved++; return 'sf_' + calls.saved; },
          delete: async (id) => { calls.deleted.push(id); },
        },
        SosCloud: { remove: (id) => {} },
        sosUploadToCloud: async (file, meta) => { calls.uploaded.push(file.name); },
        // _sosFileAdded must NOT be reachable; if the code ever calls it the
        // counter moves and the auto-run-loop test below fails loudly.
        _sosFileAdded: () => { calls.fileAdded++; },
        window: { _sosBridge: {} },
      };
      const fn = new Function(
        'classes', 'findClassOrKsu', 'persistForCls', 'renderModules',
        '_sosRefreshModFiles', 'currentClassId', 'ICONS', 'showNotif',
        'SosFileStore', 'SosCloud', 'sosUploadToCloud', '_sosFileAdded', 'window',
        m[0] + '; return window._sosBridge.addGeneratedDoc;'
      )(ctx.classes, ctx.findClassOrKsu, ctx.persistForCls, ctx.renderModules,
        ctx._sosRefreshModFiles, ctx.currentClassId, ctx.ICONS, ctx.showNotif,
        ctx.SosFileStore, ctx.SosCloud, ctx.sosUploadToCloud, ctx._sosFileAdded,
        ctx.window);
      return { fn, classes, calls };
    };

    const pdfBlob = (bytes = 2048) =>
      new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });

    {
      const { fn, classes, calls } = mk();
      const r = await fn({
        classId: 'c1', name: 'Lecture 3 — Rewritten.pdf', blob: pdfBlob(),
        meta: { sourceFileId: 'f1', promptId: 'p1', promptVersion: 2 },
      });
      t('files the deck', !!r && r.title === 'Lecture 3 — Rewritten.pdf');
      t('creates a Generated DOCUMENTS module', classes[0].modules.length === 1
        && classes[0].modules[0].name === 'Generated'
        && classes[0].modules[0].type === 'documents');

      const f = classes[0].modules[0].files[0];
      t('lands in files[], not notes[]', !!f && classes[0].modules[0].notes.length === 0);
      t('stored as a real PDF', f.mime === 'application/pdf' && f.size === 2048);
      t('carries provenance', f.gen.generated === true && f.gen.sourceFileId === 'f1');
      t('went through the blob store', calls.saved === 1);
      t('went through the sanctioned cloud upload', calls.uploaded.length === 1
        && calls.uploaded[0] === 'Lecture 3 — Rewritten.pdf');
      t('persisted', calls.persisted >= 1);
      // The loop guard: filing output must never re-trigger auto-run.
      t('does NOT re-trigger auto-run', calls.fileAdded === 0);

      // REGRESSION: _sosSerializeClasses() strips every underscore-prefixed key
      // before localStorage/Firestore. Provenance kept under `_sos` was silently
      // dropped on the first save, which also broke the dedup that matches on
      // sourceFileId — so every regenerate stacked another copy of the deck.
      const persisted = JSON.parse(JSON.stringify(f, (k, v) =>
        (k.charAt && k.charAt(0) === '_') ? undefined : v));
      t('provenance survives serialization (no _-prefixed key)',
        persisted.gen && persisted.gen.sourceFileId === 'f1', persisted);
    }

    // Regenerating the same source replaces rather than stacks.
    {
      const { fn, classes, calls } = mk();
      await fn({ classId: 'c1', name: 'A — Rewritten.pdf', blob: pdfBlob(100),
                 meta: { sourceFileId: 'f1' } });
      await fn({ classId: 'c1', name: 'A — Rewritten.pdf', blob: pdfBlob(200),
                 meta: { sourceFileId: 'f1' } });
      const files = classes[0].modules[0].files;
      t('regenerate replaces rather than stacks', files.length === 1);
      t('keeps the newest bytes', files[0].size === 200);
      t('drops the superseded blob', calls.deleted.length === 1 && calls.deleted[0] === 'sf_1');

      // A different source is a genuinely different deck.
      await fn({ classId: 'c1', name: 'B — Rewritten.pdf', blob: pdfBlob(50),
                 meta: { sourceFileId: 'f2' } });
      t('a different source adds a second deck', classes[0].modules[0].files.length === 2);
    }

    // THE CHOSEN DESTINATION IS HONOURED, AND ANY FALLBACK IS REPORTED.
    //
    // This is the "generated perfectly, landed in the wrong module" bug seen
    // from the app side. Every step away from the module picked in the Run
    // sheet used to be taken SILENTLY, so a deck in the wrong place looked
    // identical to one that was never filed. Each fallback now names itself.
    {
      const { fn, classes } = mk();
      classes[0].modules = [
        { id: 'm_docs', name: 'GEMINI NOTES', type: 'documents', files: [], prompts: [], notes: [] },
        { id: 'm_notes', name: 'Scratch', type: 'notes', files: [], prompts: [], notes: [] },
      ];

      // The happy path: the module she picked is the module it lands in.
      const ok = await fn({ classId: 'c1', moduleId: 'm_docs', name: 'A.pdf',
                            blob: pdfBlob(10), meta: { sourceFileId: 'd1' } });
      t('lands in the module actually chosen', ok.moduleId === 'm_docs', ok.moduleId);
      t('and says so, for the toast', ok.moduleName === 'GEMINI NOTES');
      t('a clean run reports no redirect', !ok.redirected, ok.redirected);
      t('no stray Generated module is invented', classes[0].modules.length === 2);

      // A DELETED module: the deck must still be filed, but the fallback is
      // announced rather than silently swallowed.
      const gone = await fn({ classId: 'c1', moduleId: 'm_deleted', name: 'B.pdf',
                              blob: pdfBlob(10), meta: { sourceFileId: 'd2' } });
      t('a deleted destination still files the deck', !!gone && !gone.unfiled);
      t('and reports WHY it moved', gone.redirected === 'module-missing', gone.redirected);
      t('falling back creates Generated', gone.moduleName === 'Generated');

      // A NOTES module cannot render a PDF, so it is declined — but declining
      // silently is what made a filed deck invisible. Distinguish it from a
      // deleted module: this one is a bad id from the caller, not user action.
      const wrong = await fn({ classId: 'c1', moduleId: 'm_notes', name: 'C.pdf',
                               blob: pdfBlob(10), meta: { sourceFileId: 'd3' } });
      t('a notes module is declined, not filed into',
        wrong.moduleId !== 'm_notes' && classes[0].modules[1].files.length === 0);
      t('and is reported distinctly from a deleted one',
        wrong.redirected === 'not-a-documents-module', wrong.redirected);
    }

    // CONCURRENCY: trackJob's watcher and resumeWatches' catch-up sweep can
    // file the SAME finished job at once. Both await a blob write before they
    // touch mod.files, so without serialisation both miss the dedup and the
    // deck lands twice. This is not hypothetical — it produced seven copies of
    // one deck in a browser run.
    {
      const { fn, classes } = mk();
      await Promise.all([
        fn({ classId:'c1', name:'D.pdf', blob: pdfBlob(10), meta:{ sourceFileId:'dup' } }),
        fn({ classId:'c1', name:'D.pdf', blob: pdfBlob(20), meta:{ sourceFileId:'dup' } }),
        fn({ classId:'c1', name:'D.pdf', blob: pdfBlob(30), meta:{ sourceFileId:'dup' } }),
      ]);
      t('concurrent filing of one source yields ONE file',
        classes[0].modules[0].files.length === 1,
        classes[0].modules[0].files.map(f => f.size));
    }

    // Bad input is a no-op, not a throw.
    {
      const { fn, classes } = mk();
      // An unknown class REPORTS rather than returning null.
      //
      // It used to return null silently, which made a finished deck — real
      // NotebookLM quota already spent — vanish with no toast and no console
      // line, indistinguishable from "the pipeline never ran". It happens for
      // ordinary reasons: class deleted or recreated (ids are timestamps, so a
      // recreated class is a NEW id) during an ~11-minute job, or a device that
      // has not synced the class yet.
      //
      // `unfiled` is what tells resumeWatches NOT to call markFiled, so the
      // bytes stay claimable and the deck files itself once the class is back.
      // Returning null here would let the caller mark it filed forever.
      const gone = await fn({ classId: 'nope', blob: pdfBlob() });
      t('unknown class reports instead of vanishing', !!gone && gone.unfiled === true, gone);
      t('and says why, so the toast can explain it', gone && gone.reason === 'class-missing');
      t('and files nothing', classes[0].modules.length === 0);
      t('missing blob is a no-op', (await fn({ classId: 'c1' })) === null);
      t('missing spec is a no-op', (await fn(null)) === null);
      t('nothing was created', classes[0].modules.length === 0);
    }

  }
}

// ── fileResult only files a real PDF ──────────────────────────────────────
console.log('\npipeline: fileResult guards');
{
  const src = readFileSync(resolve(root, 'StudyOS/js/modules/pipeline.js'), 'utf8');
  t('fetches the PDF from its own endpoint, not the job JSON',
    /\/pdf['"`]/.test(src) && !/pdfB64/.test(src));
  t('verifies the %PDF- magic before filing', src.includes("'%PDF-'"));
  t('files through addGeneratedDoc, not addGeneratedNote',
    src.includes('addGeneratedDoc') && !src.includes('B.addGeneratedNote'));
  // A job from BEFORE the layout stage shipped has no hasPdf at all. The bridge
  // builds one on demand, so `undefined` must fall through rather than be
  // refused — otherwise the idempotency cache ("Already done") leaves the user
  // with no way to get the output ever again.
  t('refuses to file only when the layout actually FAILED',
    /job\.hasPdf === false/.test(src) && !/if \(!job\.hasPdf\)/.test(src));

  // The two pipelines produce different artifacts from one source, so they
  // must be distinguishable in the Generated module...
  t('names a NotebookLM deck distinctly from a rewrite',
    src.includes('— Slides.pdf') && src.includes('— Rewritten.pdf'));
  // ...and, more importantly, must not overwrite each other. addGeneratedDoc
  // dedups on provenance, not on filename, so `mode` has to reach it.
  t('sends mode in meta so the dedup can tell them apart',
    /meta:\s*\{[\s\S]*?\bmode,/.test(src));
}

// ── The dedup keeps both pipelines' output ────────────────────────────────
console.log('\nstudyos: generated-doc dedup is keyed by mode');
{
  const src = readFileSync(resolve(root, 'StudyOS/js/studyos.js'), 'utf8');
  // Matching on sourceFileId alone meant a NotebookLM deck REPLACED the Claude
  // rewrite of the same lecture and then deleted its bytes, silently.
  t('matches on mode as well as sourceFileId',
    /f\.gen\.sourceFileId === meta0\.sourceFileId[\s\S]{0,120}f\.gen\.mode \|\| 'rewrite'/.test(src));
  // Every doc filed before `mode` existed carries none, so both sides must
  // default or an old rewrite would stop matching a rewrite re-run.
  t("defaults missing mode to 'rewrite' on both sides",
    (src.match(/\|\| 'rewrite'/g) || []).length >= 2);
}

// ── A cached job must still be filed ──────────────────────────────────────
console.log('\npipeline-ui: cached results are re-filed');
{
  const src = readFileSync(resolve(root, 'StudyOS/js/modules/pipeline-ui.js'), 'utf8');
  // The reported bug: delete the Generated module, re-run, and the server says
  // "already generated" while nothing lands in the app.
  t('files cached hits instead of dropping them',
    /r\.cached\)/.test(src) && /re-file a cached job/.test(src));
  t('still only WATCHES the jobs that are actually running',
    /!r\.cached\)\.forEach\(r => trackJob/.test(src));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
