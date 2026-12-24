/* A1 feed cache: a Firestore collection kept on this device, with only its
   CHANGES read from the server. Insight built it for its bank feed (2026-11);
   Finance and Wellness load it too since 2026-12-24, from
   https://anthonyn99.github.io/A1/Shared/feedcache.js. A page that finds no
   window.A1FeedCache (the file failed to load) keeps its old live query.

   Without it a page with no persistent Firestore cache re-reads the whole
   collection on every open and on every reconnect after a sleep. With it the
   documents live in IndexedDB, and Firestore is asked only for:
     · docs whose updatedAt is at or after the newest cached one (minus a
       10-minute margin for clock skew between writers): a live listener, so
       adds, edits and deletes while open arrive as before;
     · count() of the collection (1 read per 1,000 docs), after load and on
       demand (onMeta). The cache always holds every server doc (it started from
       a full read and has seen every change since), so equal counts mean equal
       sets; a mismatch means something was deleted while we were away → full
       re-read.
   A full re-read also happens every 7 days. Anything unexpected (storage
   blocked, more docs than the window, a query error) falls back to the page's
   old live query for this session.

   The contract for a collection that uses it: EVERY write stamps updatedAt
   (ms since epoch), and the page calls onMeta() when a writer signals that it
   may have deleted something.

   A1FeedCache.engine(io): io = {
     load() → record | null | undefined (undefined = storage unusable),
     save(record), clear(), now() → ms,
     render(list), ok(), legacy(why),
     fullFetch() → [{id, doc}], listenSince(ms, onChanges, onErr) → unsubscribe,
     count() → number,
     max (default 2000: the window a full read can vouch for),
     sortKey (default 'date'; newest first; numbers or strings)
   }  → { start(), onMeta(), local(changes) }
   local([{type:'added'|'modified'|'removed', id, doc}]): the page's own write,
   applied to the cache at once (a delete of an old doc never reaches the
   listener, whose window only covers recent docs).

   A1FeedCache.idbStore(dbName, key) → {load, save, clear} for io. */
(function () {
  'use strict';
  if (window.A1FeedCache) return;

  function plaidFeedEngine(io) {
    const MAX = io.max || 2000, MARGIN = 10 * 60 * 1000, FULL_EVERY = 7 * 864e5, KEY = io.sortKey || 'date';
    let docs = null, fullAt = 0, unsub = null, dead = false, live = false, saveT = null, checking = null, touched = null;
    const kv = (d) => (d[KEY] == null ? '' : d[KEY]);
    const cmp = (a, b) => { const x = kv(a), y = kv(b); return typeof x === 'number' && typeof y === 'number' ? y - x : String(y).localeCompare(String(x)); };
    const list = () => Object.values(docs).sort(cmp).slice(0, MAX);
    const newest = () => { let m = 0; for (const k in docs) { const u = Number(docs[k].updatedAt) || 0; if (u > m) m = u; } return m; };
    const persist = () => { clearTimeout(saveT); saveT = setTimeout(() => { if (!dead) io.save({ v: 1, docs, fullAt }); }, 400); };
    const toLegacy = (why) => {
      if (dead) return;
      dead = true; live = false; clearTimeout(saveT);
      if (unsub) { try { unsub(); } catch (e) {} unsub = null; }
      io.clear();
      io.legacy(why);
    };
    const apply = (changes) => {
      for (const c of changes) {
        if (c.type === 'removed') delete docs[c.id]; else docs[c.id] = c.doc;
        if (touched) touched.set(c.id, c.type === 'removed' ? null : c.doc);
      }
    };
    async function full() {
      touched = new Map();
      let got;
      try { got = await io.fullFetch(); } finally { var seen = touched; touched = null; }
      if (got.length >= MAX) return false;
      const fresh = {};
      for (const g of got) fresh[g.id] = g.doc;
      // A change the listener delivered while the read was in flight is newer
      // than what the read saw — keep it (or keep it gone).
      for (const [id, d] of seen) { if (d) fresh[id] = d; else delete fresh[id]; }
      docs = fresh; fullAt = io.now();
      persist(); io.render(list());
      return true;
    }
    function verify() {
      if (checking) return checking;
      checking = (async () => {
        const n = await io.count();
        if (n === Object.keys(docs).length) return true;
        if (n >= MAX) return false;
        return full();
      })().finally(() => { checking = null; });
      return checking;
    }
    return {
      async start() {
        const rec = await io.load();
        if (rec === undefined) { dead = true; io.legacy('no storage'); return; }
        if (rec && rec.v === 1 && rec.docs && typeof rec.docs === 'object') {
          docs = rec.docs; fullAt = Number(rec.fullAt) || 0;
          io.render(list());
        }
        try {
          if (!docs || io.now() - fullAt > FULL_EVERY) {
            docs = docs || {};
            if (!(await full())) return toLegacy('over window');
          }
          await new Promise((res, rej) => {
            let first = true;
            const fail = (e) => { if (first) { first = false; rej(e); } else toLegacy(e); };
            unsub = io.listenSince(Math.max(0, newest() - MARGIN), (changes) => {
              if (dead) return;
              try { apply(changes); persist(); io.render(list()); } catch (e) { fail(e); return; }
              if (first) { first = false; res(); }
            }, fail);
          });
          if (dead) return;
          if (!(await verify())) return toLegacy('over window');
          live = true;
          io.ok();
        } catch (e) { toLegacy(e); }
      },
      // A writer stamps its signal AFTER its writes, so a count taken on that
      // stamp sees every delete it made.
      onMeta() {
        if (!live || dead) return;
        verify().then((ok) => { if (!ok) toLegacy('over window'); }, (e) => toLegacy(e));
      },
      local(changes) {
        if (dead || !docs) return;
        apply(changes || []); persist(); io.render(list());
      },
    };
  }

  function idbStore(NAME, KEY) {
    const ST = 'kv';
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      let r;
      try { r = indexedDB.open(NAME, 1); } catch (e) { rej(e); return; }
      r.onupgradeneeded = () => r.result.createObjectStore(ST);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error('indexedDB blocked'));
    }));
    const run = async (mode, fn) => {
      const idb = await open();
      return new Promise((res, rej) => {
        const t = idb.transaction(ST, mode);
        const q = fn(t.objectStore(ST));
        t.oncomplete = () => res(q && q.result);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      });
    };
    return {
      // undefined = storage unusable (Brave's blocked storage, private window).
      async load() { try { return (await run('readonly', (s) => s.get(KEY))) || null; } catch (e) { return undefined; } },
      save(rec) { return run('readwrite', (s) => s.put(rec, KEY)).catch(() => {}); },
      clear() { return run('readwrite', (s) => s.delete(KEY)).catch(() => {}); },
    };
  }

  window.A1FeedCache = { engine: plaidFeedEngine, idbStore: idbStore };
})();
