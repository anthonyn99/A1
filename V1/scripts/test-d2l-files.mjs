// Tests for js/d2l-files.js: what a Brightspace course-files import plans and
// does, run against fakes (no browser, no bridge, no network).
//
// The cases that matter most:
//   - a file imported once is never imported again, so one deleted in
//     StudyOS stays deleted;
//   - a file already uploaded by hand (by its title or by D2L's own file
//     name, "19slide.pdf") is not duplicated;
//   - a module renamed in StudyOS is still the one its D2L module fills;
//   - only files that were actually stored count as imported.
//
// Run with:  npm run test:d2l:files
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(root, 'StudyOS/js/d2l-files.js'), 'utf8');
const sb = { console, Map, Set, JSON, Math, String, Number, Object, Array, RegExp, Promise, File, Blob };
sb.window = sb;
vm.createContext(sb);
vm.runInContext(src, sb);
const F = sb.SosD2LFiles;

let pass = 0, fail = 0;
function t(name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
}

const course = {
  modules: [
    { id: '10', title: 'Textbook', files: [{ topicId: '1', title: 'Book', ext: '.pdf', fname: 'Java-Liang', modified: 100 }] },
    { id: '11', title: '3.  Recursion (Chapter 18)', files: [
      { topicId: '2', title: 'Ch 18 slides', ext: '.pptx', fname: '18slide', modified: 100 },
      { topicId: '3', title: 'Notes', ext: '.docx', fname: 'notes', modified: 100 },
    ] },
    { id: '12', title: '4. Generics', files: [{ topicId: '4', title: "Chapter-19-Liang's Slides", ext: '.pptx', fname: '19slide', modified: 100 }] },
  ],
  skipped: [{ title: 'Videos', reason: 'link' }],
};
const cls = () => ({
  id: 'c1', name: 'Data Structures', modules: [
    { id: 'm1', name: 'textbook', files: [] },
    { id: 'm2', name: 'Generics notes', files: [{ name: '19slide.pdf' }] },
  ],
});

// ── planImport ─────────────────────────────────────────────────────────────
let p = F.planImport(course, null, cls());
t('first import: every new file is planned', p.count === 3, p.count);
t('a D2L module matches an existing StudyOS module by name, case and spacing aside',
  p.groups[0].modId === 'm1', p.groups[0]);
t('a module with no match is created (modId null) and its title is tidied',
  p.groups[1].modId === null && p.groups[1].title === '3. Recursion (Chapter 18)', p.groups[1]);
t('a file uploaded by hand under D2L\'s own file name is not imported again',
  p.have.length === 1 && p.have[0].topicId === '4', p.have);
t('a module whose only file is already there is not planned', p.groups.length === 2);
t('the skipped list rides along', p.skipped.length === 1 && p.create === 1);

const rec = { t: { 1: 100, 2: 100, 3: 100, 4: 100 }, mods: { 11: 'm9' } };
p = F.planImport(course, rec, cls());
t('everything imported before: nothing planned (a deleted file stays deleted)', p.count === 0 && !p.groups.length);

const newer = JSON.parse(JSON.stringify(course));
newer.modules[1].files[0].modified = 200;
newer.modules[1].files.push({ topicId: '5', title: 'Lab', ext: '.pdf', fname: 'lab', modified: 300 });
const c2 = cls();
c2.modules.push({ id: 'm9', name: 'Recursion (renamed)', files: [] });
p = F.planImport(newer, rec, c2);
t('a new file in a known module goes into the module it was linked to, even renamed',
  p.count === 1 && p.groups[0].modId === 'm9' && p.groups[0].files[0].topicId === '5', p.groups);
t('a file changed on D2L since its import is reported, not re-imported',
  p.changed.length === 1 && p.changed[0].topicId === '2' && p.changed[0].modId === 'm9', p.changed);
const cp = F.changedPlan(p);
t('changedPlan groups the changed files by module for a re-import',
  cp.count === 1 && cp.groups[0].modId === 'm9' && cp.groups[0].files[0].topicId === '2', cp);
p = F.planImport(newer, { t: { 1: 100, 2: 0, 3: 100, 4: 100, 5: 1 }, mods: {} }, cls());
t('a file recorded as too big (0) is neither retried nor reported changed', p.count === 0 && !p.changed.length, p);

// ── importCourse ───────────────────────────────────────────────────────────
function fakeB(c) {
  const added = [];
  return {
    added,
    addModule(classId, name) {
      const id = 'new' + c.modules.length;
      c.modules.push({ id, name, files: [] });
      return id;
    },
    async addFiles(classId, modId, files, opts) {
      let n = 0;
      for (const f of files) {
        if (f.name.startsWith('FAILSAVE')) continue;      // IndexedDB refused it
        const meta = Object.assign({}, opts.extra(f), { name: f.name });
        c.modules.find((m) => m.id === modId).files.push(meta);
        added.push({ modId, meta });
        n++;
      }
      return n;
    },
  };
}

const c3 = cls();
const B = fakeB(c3);
const calls = [], saves = [];
const plan = F.planImport(course, null, c3);
const res = await F.importCourse({
  B, cls: c3, plan, host: 'kennesaw.view.usg.edu', ou: '4034534',
  call: async (path, body) => {
    calls.push(body);
    return { ok: true, token: 'tok', files: body.files.map((f, i) => (
      f.topicId === '3' ? { topicId: '3', error: 'larger than 40 MB, open it on D2L' }
        : { topicId: f.topicId, i, name: f.title + '.pdf', size: 3, mime: 'application/pdf' })) };
  },
  take: async () => new Blob(['%PDF']),
  save: (d) => saves.push(JSON.parse(JSON.stringify(d))),
});
t('one bridge call for the batch, with the course id', calls.length === 1 && calls[0].ou === '4034534' && calls[0].files.length === 3, calls);
t('two files stored, the too-big one reported', res.imported === 2 && res.failed.length === 1 && !res.error, res);
t('a new module was created for the unmatched D2L module', c3.modules.some((m) => m.name === '3. Recursion (Chapter 18)'));
t('each stored file carries d2l {ou, topicId} as a plain key',
  B.added.every((a) => a.meta.d2l && a.meta.d2l.ou === '4034534' && a.meta.d2l.topicId), B.added);
const last = saves[saves.length - 1];
t('the record lists imported, already-there and too-big files',
  last.t[1] === 100 && last.t[2] === 100 && last.t[4] === 100 && last.t[3] === 0, last);
t('and links each D2L module to its StudyOS module', last.mods[10] === 'm1' && /^new/.test(last.mods[11]), last.mods);

const c4 = cls();
const B4 = fakeB(c4);
const saves4 = [];
const r4 = await F.importCourse({
  B: B4, cls: c4, plan: F.planImport({ modules: [{ id: '20', title: 'Week 1', files: [
    { topicId: '7', title: 'FAILSAVE deck', ext: '.pptx', modified: 5 },
    { topicId: '8', title: 'Good', ext: '.pdf', modified: 5 },
  ] }] }, null, c4),
  host: 'h.edu', ou: '1',
  call: async (path, body) => ({ ok: true, token: 'x', files: body.files.map((f, i) => ({ topicId: f.topicId, i, name: f.title + '.pdf' })) }),
  take: async () => new Blob(['%PDF']),
  save: (d) => saves4.push(JSON.parse(JSON.stringify(d))),
});
t('a file the device failed to store is not recorded, so the next check retries it',
  r4.imported === 1 && saves4[0].t[7] === undefined && saves4[0].t[8] === 5 && r4.failed.length === 1, { r4, s: saves4 });

const r5 = await F.importCourse({
  B: fakeB(cls()), cls: cls(), plan: F.planImport(course, null, cls()), host: 'h.edu', ou: '1',
  call: async () => ({ ok: false, kind: 'signin_needed' }), take: async () => null, save: () => {},
});
t('signed out: stops with the reason, imports nothing', r5.imported === 0 && r5.error.kind === 'signin_needed', r5);

const big = { modules: [{ id: '30', title: 'All', files: Array.from({ length: 60 }, (_, i) => ({ topicId: String(100 + i), title: 'f' + i, ext: '.pdf', modified: 1 })) }] };
const c6 = cls();
const calls6 = [];
const r6 = await F.importCourse({
  B: fakeB(c6), cls: c6, plan: F.planImport(big, null, c6), host: 'h.edu', ou: '1', limit: 40,
  call: async (path, body) => { calls6.push(body.files.length); return { ok: true, token: 't', files: body.files.map((f, i) => ({ topicId: f.topicId, i, name: f.title + '.pdf' })) }; },
  take: async () => new Blob(['%PDF']), save: () => {},
});
t('batches of 25, capped by the limit, the rest left for next time',
  JSON.stringify(calls6) === '[25,15]' && r6.imported === 40 && r6.remaining === 20, { calls6, r6 });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
