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

/* ── Active recall (Phase 2) ───────────────────────────────────────────────
 * Cards are extracted from notes she ALREADY has, with no model call and no
 * network, so this loads whether or not an AI provider is configured.
 */
(async function recall() {
  const [deck, reviewUi, sessions] = await Promise.all([
    import('./deck.js'),
    import('./review-ui.js'),
    import('./sessions.js'),
  ]);
  window.SOS.deck = deck;
  window.SOS.review = reviewUi;
  window.SOS.sessions = sessions;

  // Sessions sync as one document, unioned by id (append-only, so nothing is
  // ever lost). Loaded once at boot and kept current by the listener.
  if (window._fbLoadSessions) {
    window._fbLoadSessions()
      .then(list => { if (Array.isArray(list) && list.length) sessions.applyRemote(list); })
      .catch(() => {});
  }
  window.addEventListener('fb-sessions-remote', (e) => {
    const d = (e && e.detail) || {};
    if (Array.isArray(d.sessions)) sessions.applyRemote(d.sessions);
  });

  // Called from inline onclick= in markup studyos.js renders; that file is a
  // classic script and cannot import these.
  window.sosStudy = (classId, extra) => reviewUi.startReview({ classId, ...(extra || {}) });
  window.sosStudyAll = () => reviewUi.startReview({});
  window.sosLearnNew = (scope, extra) => reviewUi.startReview(scope || {}, { mode: 'learn', ...(extra || {}) });
  // The class page's Flashcards section (deck tree, browse, editor).
  import('./cards-ui.js').then((cardsUi) => {
    window.SOS.cardsUi = cardsUi;
    window.sosDecorateClass = (cls) => cardsUi.decorateClass(cls);
    // A class page already open when this loaded gets its section now.
    // currentClassId is studyos.js's global (a classic-script `let`).
    let id = null;
    try { id = currentClassId; } catch (e) { id = null; }   // eslint-disable-line no-undef
    const view = document.getElementById('view-class');
    const cls = id && store.getClass(id);
    if (cls && view && view.classList.contains('active')) cardsUi.decorateClass(cls);
  }).catch((e) => console.warn('[StudyOS] cards section failed to load:', e));
  window.sosCram = (scope, extra) => reviewUi.startReview(scope || {}, { mode: 'cram', ...(extra || {}) });
  window.sosMakeCards = (classId, moduleId, noteId, isHtml) => {
    const cls = store.getClass(classId);
    const mod = cls && (cls.modules || []).find(m => m.id === moduleId);
    const note = mod && (mod.notes || []).find(n => n.id === noteId);
    if (!note) return;
    const r = deck.generateFromNote(classId, moduleId, note, { html: !!isHtml });
    try {
      window.showNotif && window.showNotif(
        r.added.length ? 'cards' : 'info',
        r.added.length ? `${r.added.length} card${r.added.length === 1 ? '' : 's'} added` : 'No new cards',
        r.added.length
          ? `${deck.countsFor(classId).total} in ${cls ? cls.name : 'this class'}`
          : 'Nothing new to extract from this note.');
    } catch (e) {}
    return r;
  };

  // Every page of a Notes module (its folder of StudyOS's Notebook, handed
  // over by js/studyos.js sosMakeCardsHere): pages are HTML, so the HTML
  // extractor. One summary for the lot.
  window.sosMakeCardsFromPages = (classId, moduleId, pages) => {
    let added = 0, kept = 0;
    for (const p of (pages || [])) {
      if (!p || !p.id) continue;
      const r = deck.generateFromNote(classId, moduleId, p, { html: true });
      added += r.added.length; kept += r.kept.length;
    }
    const cls = store.getClass(classId);
    try {
      window.showNotif && window.showNotif(
        added ? 'cards' : 'info',
        added ? `${added} card${added === 1 ? '' : 's'} added` : 'No new cards',
        added ? `${deck.countsFor(classId).total} in ${cls ? cls.name : 'this class'}`
              : (kept ? 'These pages\' cards are already in your deck.' : 'Nothing to make cards from in these pages yet.'));
    } catch (e) {}
    return { added, kept };
  };

  // Load each class's deck from the cloud once, and keep it current. Without
  // this a second device starts from an empty local deck.
  //
  // ONCE per class. store.onReady runs its callback on EVERY change, not only
  // at start, so this used to re-read every class's deck from the server (3
  // tries, 5 s timers each) on every save, sync and render event. On Veda's
  // tab that piled up ~1 GB of pending reads and choked the connection her
  // saves needed (2026-09-30). The deck's live listener (started by the first
  // load) keeps it current after that; a class added later is loaded then.
  const _deckLoaded = new Set();
  const _deckFetched = new Set();     // classes whose cloud deck has arrived
  store.onReady(() => {
    for (const cls of store.getClasses()) {
      if (!cls || !cls.id || _deckLoaded.has(cls.id)) continue;
      if (!window._fbLoadCards) break;
      _deckLoaded.add(cls.id);
      window._fbLoadCards(cls.id)
        .then(list => {
          if (!Array.isArray(list)) return;
          if (list.length || list.meta) deck.applyRemote(cls.id, list, list.meta);
          _deckFetched.add(cls.id);
        })
        .catch(() => {});
    }
  });

  // Breakdown was removed (2026-12-10) and its flashcards go with it, once,
  // after asking. Late, and only for classes whose cloud deck has arrived: a
  // class cleared from an empty local copy would be marked done while its
  // cards still sat in the cloud.
  let _purgeQueued = false;
  store.onReady(() => {
    if (_purgeQueued || window.__sosNoCardPurge) return;
    _purgeQueued = true;
    setTimeout(() => import('./cards-ui.js')
      .then((ui) => ui.offerBreakdownPurge([..._deckFetched]))
      .catch((e) => console.warn('[StudyOS] Breakdown card cleanup skipped:', e && e.message)), 8000);
  });
  window.addEventListener('fb-cards-remote', (e) => {
    const d = (e && e.detail) || {};
    if (d.classId && Array.isArray(d.cards)) deck.applyRemote(d.classId, d.cards, d.meta);
  });

  console.info('[StudyOS] active recall ready.');
})().catch(e => console.warn('[StudyOS] recall failed to start:', e));


/* ── AI: settings, and notes from a module's PDFs ──────────────────────────
 * NOT behind the bridge flag: with an ORCA (or other) key in AI settings it
 * needs no bridge at all. Only the "Claude Pro" provider and Office-to-PDF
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
