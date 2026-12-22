/**
 * TradeHub's trash can — Control tickers, Control prompts. (The Playbook is a
 * Notebook instance since 2026-10-09 and has Notebook's own trash; its old
 * pages[] are migrated once, which section "The Playbook moves to Notebook"
 * guards.)
 *
 * WHY THIS FILE EXISTS
 * The trash can has no storage of its own. A trashed prompt keeps its slot in
 * the prompts document's prompts[], and trashed tickers ride in a `trash` field
 * on the watchlist document. That design is what keeps the feature free — a
 * delete already wrote that document, so nothing extra is read or written — but
 * it puts the trash one careless write away from being erased: anything that
 * persists the VISIBLE list to one of those documents silently empties the can.
 *
 * So this suite guards both halves:
 *
 *   1. The pure helpers behave (expiry boundary, newest-first cap, and the rule
 *      that the migrated Daily Reminder page is never trashed — Trading Auto
 *      Launch reads it).
 *
 *   2. The wiring cannot regress to a live-only write. Those are static checks,
 *      because the failure is invisible at runtime: the delete works, the trash
 *      looks right, and the items are gone on the next device that syncs.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// TradeHub lives in ../A1-Priv since 2026-10-10 (tests/moved.js).
const M = require('./moved');
if (!M.has('tradehub.html')) { M.skipNote('tradehub.html'); process.exit(0); }
const SRC = M.read('tradehub.html');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  PASS  ' + name + (detail ? '  [' + detail + ']' : '')); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  [' + detail + ']' : '')); }
}
function section(t) { console.log('\n' + t); }

/* ── Pull the real helper source out of the page and run it ──────────────────
   Evaluated rather than re-implemented, so these checks track the shipping code
   instead of a copy of it that can drift. */
function extract(startMarker, endMarker) {
  const a = SRC.indexOf(startMarker);
  if (a < 0) throw new Error('marker not found: ' + startMarker);
  const b = SRC.indexOf(endMarker, a);
  if (b < 0) throw new Error('end marker not found: ' + endMarker);
  return SRC.slice(a, b);
}

const helperSrc = extract('const TB_TRASH_TTL =', 'function TBTrashModal');
const pbSrc = extract('const TB_PB_DAILY_ID=', 'function tbPbNormalize')
            + extract('function tbPbNormalize', '/* ── Playbook: a Notebook instance');

const sandbox = {
  // tbPbDefaultPages runs the seed through the page's markdown renderer; the
  // trash rules do not care what HTML comes out, only that a page object does.
  tbMdToHtml: s => String(s),
  localStorage: { getItem: () => null, setItem: () => {} },
  console,
};
vm.createContext(sandbox);
// `const` in a vm context does not land on the sandbox object, so the script
// hands the bindings back explicitly as its completion value.
const EXPORTS = ['TB_TRASH_TTL', 'TB_TRASH_MAX', 'TB_TRASH_BYTES', 'tbTrashDaysLeft',
                 'tbTrashExpired', 'tbTrashSort', 'tbTrashCap', 'tbTrashCount',
                 'TB_TRASH_SECTIONS', 'tbPbNormalize', 'TB_PB_DAILY_ID', 'TB_DOC_SAFE',
                 'tbJsonBytes'];
const { TB_TRASH_TTL, TB_TRASH_MAX, TB_TRASH_BYTES, tbTrashDaysLeft, tbTrashExpired,
        tbTrashSort, tbTrashCap, tbTrashCount, TB_TRASH_SECTIONS, tbPbNormalize,
        TB_PB_DAILY_ID, TB_DOC_SAFE, tbJsonBytes } =
  vm.runInContext(helperSrc + '\n' + pbSrc + '\n({' + EXPORTS.join(',') + '})', sandbox);

const DAY = 86400000;
const ago = d => Date.now() - d * DAY;

/* ════════════════════════════════════════════════════════════════════════════ */
section('The 30-day window');

check('the TTL really is 30 days', TB_TRASH_TTL === 30 * DAY, TB_TRASH_TTL + 'ms');
check('something deleted just now is not expired', tbTrashExpired(Date.now()) === false);
check('29 days old survives', tbTrashExpired(ago(29)) === false);
check('31 days old is expired', tbTrashExpired(ago(31)) === true);
check('a missing stamp counts as expired', tbTrashExpired(undefined) === true,
      'an item with no stamp can never age out otherwise — it would sit in the can forever');

check('a fresh item shows 30 days left', tbTrashDaysLeft(Date.now()) === 30);
check('a 29-day-old item shows 1 day left', tbTrashDaysLeft(ago(29)) === 1);
check('an expired item never shows a negative countdown', tbTrashDaysLeft(ago(45)) === 0,
      'the row renders this number directly');

/* Restoring clears the stamp entirely, so the NEXT delete starts a new 30 days
   rather than resuming the old one. This is the behaviour the feature was asked
   for, and the only thing that can break it is carrying a stamp across. */
section('Restoring resets the countdown');
{
  const item = { id: 'p1', trashed: ago(28) };
  check('an old trashed item is nearly out of time', tbTrashDaysLeft(item.trashed) === 2);
  const restored = Object.assign({}, item); delete restored.trashed;
  check('restoring removes the stamp', !('trashed' in restored),
        'a leftover stamp is what would make a re-delete expire immediately');
  const reTrashed = Object.assign({}, restored, { trashed: Date.now() });
  check('re-deleting starts a fresh 30 days', tbTrashDaysLeft(reTrashed.trashed) === 30);
}

/* ════════════════════════════════════════════════════════════════════════════ */
section('The per-section cap keeps the document under 1 MiB');

check('a cap is set', typeof TB_TRASH_MAX === 'number' && TB_TRASH_MAX > 0, String(TB_TRASH_MAX));
{
  const many = [];
  for (let i = 0; i < TB_TRASH_MAX + 25; i++) many.push({ id: 'x' + i, trashed: ago(i) });
  const capped = tbTrashCap(many);
  check('the cap is enforced', capped.length === TB_TRASH_MAX, capped.length + ' of ' + many.length);
  check('it keeps the NEWEST deletions', capped[0].id === 'x0' && capped[capped.length - 1].id === 'x' + (TB_TRASH_MAX - 1),
        'dropping what you just deleted instead of what has nearly aged out would be the wrong way round');
}
/* The byte budget is the limit that actually protects the document. A trashed
   prompt keeps its full text in the SAME document as the live prompts, so sixty
   long ones would push it past Firestore's 1 MiB ceiling — at which point every
   save fails and the LIVE prompts stop persisting too. */
{
  const big = n => ({ id: 'b' + n, trashed: Date.now() - n * 1000, body: 'x'.repeat(90 * 1024) });
  const capped = tbTrashCap([big(1), big(2), big(3), big(4), big(5)]);
  const bytes = capped.reduce((n, i) => n + JSON.stringify(i).length, 0);
  check('a few huge pages are capped by SIZE, not count', capped.length < 5,
        capped.length + ' of 5 kept, ' + Math.round(bytes / 1024) + 'KB');
  check('the kept set stays inside the byte budget', bytes <= TB_TRASH_BYTES,
        Math.round(bytes / 1024) + 'KB of ' + Math.round(TB_TRASH_BYTES / 1024) + 'KB');
  check('it keeps the newest of them', capped[0].id === 'b1',
        'the page you just deleted is the one you are most likely to want back');
}
{
  // A single item over budget is still kept — dropping it would make the delete
  // look as though it had silently failed.
  const huge = { id: 'h', trashed: Date.now(), body: 'x'.repeat(TB_TRASH_BYTES * 2) };
  check('one oversized item is never dropped on its own', tbTrashCap([huge]).length === 1);
}
{
  // Small items must still get the full count allowance.
  const many = [];
  for (let i = 0; i < TB_TRASH_MAX + 10; i++) many.push({ t: 'T' + i, trashed: ago(i) });
  check('tiny items are capped by COUNT', tbTrashCap(many).length === TB_TRASH_MAX,
        'tickers are a few bytes each — the byte budget must not bite first');
}
{
  const out = tbTrashSort([{ trashed: ago(5) }, { trashed: ago(1) }, { trashed: ago(9) }]);
  check('sorting is newest-first', out[0].trashed > out[1].trashed && out[1].trashed > out[2].trashed);
  check('sorting does not mutate its input', (() => {
    const src = [{ trashed: 1 }, { trashed: 9 }];
    tbTrashSort(src);
    return src[0].trashed === 1;
  })(), 'these arrays are React state');
}

/* ════════════════════════════════════════════════════════════════════════════
   The playbook grows: every page the user adds shares ONE Firestore document
   with the trash. The rule that keeps that safe is that the trash yields — the
   live pages get the room first, always.
   ════════════════════════════════════════════════════════════════════════════ */
section('The trash yields to live content as the playbook grows');

check('there is a document budget', typeof TB_DOC_SAFE === 'number' && TB_DOC_SAFE < 1048576,
      Math.round(TB_DOC_SAFE / 1024) + 'KB, under the 1MiB Firestore ceiling');

{
  const page = n => ({ id: 'p' + n, trashed: Date.now() - n * 1000, body: 'x'.repeat(40 * 1024) });
  const dead = [page(1), page(2), page(3), page(4), page(5), page(6)];

  // A small playbook: the can gets its full ceiling.
  const roomy = tbTrashCap(dead, TB_DOC_SAFE - 5 * 1024);
  // A nearly-full playbook: the same deletions must be cut back hard.
  const tight = tbTrashCap(dead, TB_DOC_SAFE - (TB_DOC_SAFE - 50 * 1024));

  check('a small playbook leaves the can its full allowance', roomy.length > tight.length,
        roomy.length + ' kept vs ' + tight.length + ' when the pages are large');
  check('a large playbook shrinks the can instead of the document',
        tbJsonBytes(tight) <= 50 * 1024 + 41 * 1024,
        Math.round(tbJsonBytes(tight) / 1024) + 'KB kept');
  check('the can still keeps the most recent deletion', tight[0].id === 'p1',
        'yielding must not mean losing what you just deleted');
}
{
  // The extreme: live pages have consumed everything. One item is still kept
  // (tbTrashCap never drops the newest), but the can cannot grow past that.
  const dead = [];
  for (let i = 0; i < 10; i++) dead.push({ id: 'p' + i, trashed: Date.now() - i * 1000, body: 'y'.repeat(20 * 1024) });
  const starved = tbTrashCap(dead, 0);
  check('a full playbook starves the can rather than failing the save', starved.length === 1,
        'live pages win — a document that will not save loses work that is still being written');
  check('a negative leftover is treated as no room', tbTrashCap(dead, -50000).length === 1);
}
{
  check('the ceiling still applies when there is lots of room',
        tbTrashCap([{ id: 'a', trashed: 2, body: 'z'.repeat(200 * 1024) },
                    { id: 'b', trashed: 1, body: 'z'.repeat(200 * 1024) }], TB_DOC_SAFE).length === 1,
        'TB_TRASH_BYTES caps the can even in an empty playbook');
}

check('the shared-document writer passes its leftover room',
      (SRC.match(/tbTrashCap\(.{0,60}?TB_DOC_SAFE-tbJsonBytes\(live\)\)/g) || []).length === 1,
      'persistPrompts');

/* ════════════════════════════════════════════════════════════════════════════ */
section('Sections and counts');

check('there are exactly three sections', TB_TRASH_SECTIONS.length === 3,
      TB_TRASH_SECTIONS.map(s => s.key).join(', '));
check('they are tickers, prompts and lists (Quant R2: Tony\'s own watchlists; the Playbook has Notebook\'s trash)',
      TB_TRASH_SECTIONS.map(s => s.key).sort().join(',') === 'lists,prompts,tickers');
check('a list row is keyed by its id and shows its size',
      TB_TRASH_SECTIONS.find(s => s.key === 'lists').id({ id: 'c:x' }) === 'c:x' &&
      TB_TRASH_SECTIONS.find(s => s.key === 'lists').name({ id: 'c:x', name: 'Semis', tickers: ['MU', 'AMD'] }) === 'Semis (2)');
TB_TRASH_SECTIONS.forEach(s => {
  check(s.key + ' can key and label its rows',
        typeof s.id === 'function' && typeof s.name === 'function' && !!s.label && !!s.icon);
});
check('a ticker row is keyed by its symbol',
      TB_TRASH_SECTIONS.find(s => s.key === 'tickers').id({ t: 'NVDA' }) === 'NVDA');
check('an untitled prompt still gets a label',
      TB_TRASH_SECTIONS.find(s => s.key === 'prompts').name({ id: 'p' }) === 'Untitled prompt');
check('the badge counts every section',
      tbTrashCount({ tickers: [1], prompts: [1, 2, 3] }) === 4);
check('the badge survives a missing section', tbTrashCount({}) === 0 && tbTrashCount(null) === 0,
      'state can be mid-load');

/* ════════════════════════════════════════════════════════════════════════════ */
section('The Daily Reminder page arrives in Notebook untrashed and first');

{
  // Trading Auto Launch reads this page every trading morning. tbPbNormalize
  // pins it first unconditionally, so a trashed copy would be pinned AND hidden.
  const out = tbPbNormalize([{ id: TB_PB_DAILY_ID, title: 'Daily Reminder', trashed: Date.now() },
                             { id: 'pb_2', title: 'Rules' }]);
  check('a stamp on the daily page is stripped', !out[0].trashed, 'AutoLaunch would lose the page');
  check('it is still pinned first', out[0].id === TB_PB_DAILY_ID);
  check('other pages are untouched', out[1].id === 'pb_2');
}
{
  const stamped = Date.now();
  const input = [{ id: TB_PB_DAILY_ID, trashed: stamped }];
  tbPbNormalize(input);
  check('normalising does not mutate the page it was handed', input[0].trashed === stamped,
        'these objects are React state and are shared with the live list');
}
{
  const out = tbPbNormalize([{ id: 'pb_9', title: 'Setups', trashed: ago(3) }]);
  check('a trashed ordinary page is KEPT in the array', out.some(p => p.id === 'pb_9' && p.trashed),
        'the trash can lives in this array — dropping it here would be the delete');
  check('and a daily page is synthesised when one is missing', out[0].id === TB_PB_DAILY_ID);
}

/* ════════════════════════════════════════════════════════════════════════════
   Wiring. The failure these guard against is silent: the delete appears to
   work, and the trash is gone on the next sync.
   ════════════════════════════════════════════════════════════════════════════ */
section('Nothing writes a live-only list over the trash');

function slice(startMarker, endMarker) {
  const a = SRC.indexOf(startMarker), b = SRC.indexOf(endMarker, a);
  return (a < 0 || b < 0) ? '' : SRC.slice(a, b);
}

const promptPage = slice('function TBPromptManager(', '\n/* ═');
check('TBPromptManager source was found', promptPage.length > 1000, promptPage.length + ' chars');
check('TBPromptManager never writes Firestore itself', !/_fbSaveTBPrompts/.test(promptPage),
      'it only ever holds the LIVE prompts — writing those would erase every trashed prompt');
check('its delete goes to the trash', /onTrash\(/.test(promptPage));


const wlEditor = slice('function TBWatchlistEditor(', '/* ── Watchlists ──');
check('removing a ticker goes to the trash (the editor, Quant off)', wlEditor.length > 500 && /onTrashTickers/.test(wlEditor), wlEditor.length + ' chars');
const wlManager = slice('function TBWatchlistManager(', '/* ── Control Page');
check('...and in the list manager (Quant on): the TradeHub list\'s remove is handed onTrashTickers',
      /onTrashTickers:\(l,next\)=>P\(\)\.onTrashTickers/.test(wlManager), wlManager.length + ' chars');

/* The three persist* helpers in TBApp are the only writers, and each is handed
   the COMPLETE array (live + trashed) by its save* wrapper. */
const app = slice('const persistPrompts=', 'const trash=useMemo');
check('persistPrompts splits live from trashed before writing',
      /persistPrompts[\s\S]{0,400}?filter\(p=>p\.trashed\)/.test(app));
check('savePrompts re-attaches the trashed prompts',
      /const savePrompts=arr=>persistPrompts\(\[\.\.\.arr,\.\.\.prompts\.filter\(p=>p\.trashed\)\]\)/.test(app),
      'this is the line that stops an edit in Control from emptying the can');
check('a delete stamps a fresh Date.now()', /const ts=Date\.now\(\)/.test(app),
      'reusing an old stamp is how restore-then-delete would fail to reset the clock');

section('The ticker trash rides in the watchlist document');

const fbWl = slice('window._fbSaveTBWatchlist =', '// ── Playbook → Notebook, once');
check('the watchlist writer accepts a trash argument', /_fbSaveTBWatchlist = \(tickers, trash\)/.test(fbWl));
check('it writes with merge', /\{ merge: true \}/.test(fbWl),
      'a plain setDoc from a caller that omits trash would delete the stored trash field');
check('an omitted trash is left alone, not written as empty',
      /if \(_trash !== undefined\) payload\.trash = _trash/.test(fbWl));

// The read itself (since R2 one read serves TBApp and the watchlists store, through window._fbLoadTBWatchlist).
const fbLoad = slice('const _tbWlReadOnce =', 'window._fbSaveTBWatchlist');
check('the loader returns the trash alongside the tickers',
      /tickers:/.test(fbLoad) && /trash:/.test(fbLoad));

section('No new Firestore document, listener or read');

const paths = (SRC.match(/^\s*const TB_[A-Z_]+_PATH\s*=\s*"[^"]+"/gm) || []).length;
check('no trash document was added', !/tradeboard_trash/.test(SRC),
      paths + ' TradeHub document paths, unchanged');
// 8: the standing listeners. Analysis' two on MAGI's documents went 2026-12-15 (Orca).
const workspaceWatch = extract('window._fbWatchChartWorkspace =', 'window._fbSaveChartWorkspace =');
check('the workspace watcher listens only to the existing layout document',
      (workspaceWatch.match(/onSnapshot\(/g) || []).length === 1 &&
      /onSnapshot\(doc\(db, 'dashboards', 'tradehub_layout'\)/.test(workspaceWatch));
// The paper journal's watcher (a block since 2026-12-22: it listens again after a teardown, like the workspace's).
const paperWatch = extract('window._fbWatchPaperJournal =', 'window._fbChangePaperJournal =');
check('the paper journal watcher listens only to its own document',
      (paperWatch.match(/onSnapshot\(/g) || []).length === 1 && /tradeboard_paper_journal/.test(paperWatch));
check('trash continues to use the existing watchlist and prompt listeners',
      (SRC.replace(workspaceWatch, '').replace(paperWatch, '').match(/onSnapshot\(/g) || []).length === 8);

section('The auto-purge does not cost a write when nothing expired');
check('each sweep compares lengths before persisting',
      /if\(prKeep\.length!==pr\.length\)persistPrompts/.test(SRC) &&
      /if\(wtKeep\.length!==wt\.length\)persistWatchlist/.test(SRC),
      'an unconditional sweep would write all three documents on every boot');
check('the sweep reads through a ref, not a closure', /_tbTrashLatest\.current/.test(SRC),
      'it runs on a timer — a closure would sweep against state from six seconds ago');

section('The Playbook moves to Notebook');

const pbHost = slice('/* ── Playbook: a Notebook instance', 'function TBApp(');
check('the Playbook tab mounts MyJournal as a Notebook instance on its own store',
      /profile:'tony',key:'pb',store:'tradehub_playbook'/.test(pbHost) && /templates:\['page'\]/.test(pbHost));
check('the Daily Reminder is a pinned page with its fixed id',
      /pinned:\[\{id:TB_PB_DAILY_ID,title:'Daily Reminder'/.test(pbHost));
check('every confirmed save of it is pushed to the launcher (and only it)',
      /onSave:tbPbPushReminder/.test(pbHost) && /entry\.id!==TB_PB_DAILY_ID/.test(pbHost) && /\/daily-reminder/.test(pbHost));
check('it mounts only after the migration succeeds',
      /_fbMigrateTBPlaybook\(tbPbToEntries\)\)\s*\.then\(\(\)=>\{[^}]*tbMountNotebook\(cfg\)/.test(pbHost));
const mig = slice('window._fbMigrateTBPlaybook =', '    // Analysis cfg');
check('the migration is one transaction', /runTransaction\(db, async \(tx\)/.test(mig));
check('...that runs once (a marker, or any entry already there)',
      /_migratedFrom/.test(mig) && /k\.indexOf\('e_'\) === 0/.test(mig));
check('...and never writes the old document (it stays as the backup)',
      !/tx\.(set|update|delete)\(oRef/.test(mig) && /tx\.set\(nRef, out, \{ merge: true \}\)/.test(mig));
{
  const sandbox2 = { tbMdToHtml: (x) => String(x), tbSanitizeHtml: (x) => 'S:' + x, console };
  const conv = vm.runInNewContext(pbSrc + '\n' + slice('function tbPbToEntries', 'let _tbReminderSent') + '\ntbPbToEntries', sandbox2);
  const out = conv([{ id: 'pb_2', title: 'Rules', body: '<p>r</p>', createdAt: 5, updatedAt: 6 },
                    { id: 'pb_3', title: 'Old', body: '<p>o</p>', trashed: 99 },
                    { id: TB_PB_DAILY_ID, title: 'Daily Reminder', body: '<p>d</p>', trashed: 7 }]);
  check('converted pages keep their ids, Daily Reminder first',
        JSON.stringify(out._order) === JSON.stringify([TB_PB_DAILY_ID, 'pb_2', 'pb_3']), JSON.stringify(out._order));
  check('each becomes a MyJournal page entry with sanitised HTML',
        out.e_pb_2.template === 'page' && out.e_pb_2.data.html === 'S:<p>r</p>' && out.e_pb_2.created === 5 && out.e_pb_2.updated === 6);
  check('a trashed page keeps its stamp', out.e_pb_3.trashed === 99 && out.e_pb_3.trashChangedAt === 99);
  check('the Daily Reminder never arrives trashed', !out['e_' + TB_PB_DAILY_ID].trashed);
}
check('nothing of the old Playbook editor is left', !/_fbSaveTBPlaybook|_fbLoadTBPlaybook|persistPlaybook|TBPlaybookEditor|fb-tb-playbook/.test(SRC));

/* ════════════════════════════════════════════════════════════════════════════ */
console.log('\n' + '='.repeat(64));
if (fail) { console.log(fail + ' of ' + (pass + fail) + ' checks FAILED.'); process.exit(1); }
console.log('All ' + pass + ' TradeHub trash checks passed.');

