/* ============================================================================
 * StudyOS — module boot  (upgrade spec Phase 1 wiring)
 * ============================================================================
 * The single entry point for everything under js/modules/. studyos.html loads
 * exactly one module script; this file decides what actually starts.
 *
 * ── WHY A SINGLE ENTRY POINT ──────────────────────────────────────────────
 * Every <script type="module"> is deferred and runs after js/studyos.js, so
 * load ORDER between modules is the one thing a plain list of script tags
 * would leave to chance. One entry point makes that order explicit.
 * ------------------------------------------------------------------------- */

import { store } from './store.js';

// Always exposed, so the console can inspect state.
window.SOS = window.SOS || {};
window.SOS.store = store;

/* ── Sessions ──────────────────────────────────────────────────────────────
 * Pomodoro session log. Synced as one document, unioned by id (append-only,
 * so nothing is ever lost). Loaded once at boot and kept current by the
 * listener.
 */
(async function boot() {
  const sessions = await import('./sessions.js');
  window.SOS.sessions = sessions;

  if (window._fbLoadSessions) {
    window._fbLoadSessions()
      .then(list => { if (Array.isArray(list) && list.length) sessions.applyRemote(list); })
      .catch(() => {});
  }
  window.addEventListener('fb-sessions-remote', (e) => {
    const d = (e && e.detail) || {};
    if (Array.isArray(d.sessions)) sessions.applyRemote(d.sessions);
  });
})().catch(e => console.warn('[StudyOS] sessions failed to start:', e));


/* ── AI: settings, and notes from a module's PDFs ──────────────────────────
 * NOT behind the bridge flag: with an ORCA (or other) key in AI settings it
 * needs no bridge at all. Only the "Claude Paid" provider and Office-to-PDF
 * conversion do, and they say so when used without one. */
(async function aiTools() {
  if (window.SOS.__aiBooted) return;          // a second boot.js?x= import
  window.SOS.__aiBooted = true;
  const [ai, aiSettings, md, notesUi, videosUi] = await Promise.all([
    import('./ai.js'),
    import('./ai-settings.js'),
    import('./md.js'),
    import('./notes-gen-ui.js'),
    import('./note-videos-ui.js'),
  ]);
  window.SOS.ai = ai;
  window.SOS.aiSettings = aiSettings;
  window.SOS.md = md;
  window.SOS.notesGen = notesUi;
  // Called by studyos.js's refreshDocList for every file row, and by its
  // Documents module header for the Select toggle.
  window.sosDecorateDocRow = (item, cls, mod, f) => notesUi.decorateRow(item, cls, mod, f);
  window.sosDecorateDocModule = (host, cls, mod, list) => notesUi.decorateModule(host, cls, mod, list);
  // A generated notes PDF's viewer and its Videos (notes-gen-ui.js calls it).
  window.sosNoteVideos = videosUi;
  // Breakdown's local copy of its topics (removed 2026-12-10). Only this
  // device's cache: the cloud documents are left alone.
  try { if (window.indexedDB) indexedDB.deleteDatabase('sos_topics'); } catch (e) {}
  console.info('[StudyOS] AI tools ready.');
})().catch(e => console.warn('[StudyOS] AI tools failed to start:', e));


/* ── Assignment prep ───────────────────────────────────────────────────────
 * Graded D2L items due within a week get a brief, a folder and a draft check.
 * The pass runs only on the PC with the bridge (it starts itself); every
 * device shows what it wrote in the task popup. */
(async function assignmentPrep() {
  if (window.SOS.__aprepBooted) return;
  window.SOS.__aprepBooted = true;
  const [prep, prepUi] = await Promise.all([
    import('./assignment-prep.js'),
    import('./assignment-prep-ui.js'),
  ]);
  window.sosAssignPrep = prep;                      // d2l-sync.js runs its pass after a sync
  window.sosDecorateTaskModal = (t) => {            // studyos.js, whenever the task popup opens
    prepUi.decorateTaskModal(t).catch(e => console.warn('[StudyOS] prep line failed:', e));
  };
})().catch(e => console.warn('[StudyOS] assignment prep failed to start:', e));
