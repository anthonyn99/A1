/* ═══════════════════════════════════════════════════════════════════════════
 * d2l-files.js — Brightspace course files into StudyOS modules
 * ---------------------------------------------------------------------------
 * Each mapped course's files come straight from Brightspace into its class:
 * one StudyOS module per D2L module that holds files, slides and Word files
 * turned into PDFs on the way. Nothing is downloaded to the PC's folders: the
 * StudyOS helper (tools/sos-browser, d2l.py + server.py) fetches into its own
 * staging folder and hands each file over once.
 *
 *   list      POST /api/d2l/content {host, ous}        -> modules + files
 *   plan      planImport(course, rec, cls)              (pure, tested)
 *   fetch     POST /api/d2l/files {host, ou, files}     -> token + names
 *   collect   GET  /api/d2l/staged/<token>/<i>          -> PDF bytes
 *   store     _sosBridge.addModule / addFiles           (the one ingest path)
 *
 * What was imported is kept in the synced D2L map, `map.files['ou<id>']`:
 *   t:    { topicId: modified ms }   a file once imported (or found already
 *                                     uploaded by hand) is never imported
 *                                     again, so a file deleted in StudyOS
 *                                     stays deleted
 *   mods: { d2lModuleId: modId }     so a renamed module is not duplicated
 * A course with a record is imported automatically from then on (d2l-sync.js
 * autoSync); the first import is always a preview she confirms.
 *
 * The UI and the map writes live in d2l-sync.js; this file only plans and
 * moves files. Loaded before it.
 * ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  // Workers KV's free tier allows 1000 writes a day and every file is at least
  // one, so one run never imports more than this; the rest come next run.
  var MAX_PER_RUN = 150;
  var BATCH = 25;                       // = d2l.MAX_FILES_PER_FETCH

  function norm(s) {
    return String(s || '').toLowerCase().replace(/\.[a-z0-9]{1,5}$/, '').replace(/[^a-z0-9]+/g, '');
  }
  function clean(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

  function classIndex(cls) {
    var mods = {}, byName = {}, names = {};
    ((cls && cls.modules) || []).forEach(function (m) {
      mods[m.id] = m;
      if (!byName[norm(m.name)]) byName[norm(m.name)] = m;
      (m.files || []).forEach(function (f) { names[norm(f.name)] = true; });
    });
    return { mods: mods, byName: byName, names: names };
  }

  /* What an import of one course would do, against the class as it is now.
     course: the bridge's entry for it ({modules, skipped}); rec: map.files
     entry or null. Returns groups of files to import per target module
     (modId null = a module to create), files already there, files D2L changed
     since they were imported, and the skipped list. */
  function planImport(course, rec, cls) {
    var known = (rec && rec.t) || {};
    var links = (rec && rec.mods) || {};
    var idx = classIndex(cls);
    var groups = [], have = [], changed = [], count = 0;
    ((course && course.modules) || []).forEach(function (m) {
      var title = clean(m.title) || 'Brightspace';
      var linked = links[m.id] && idx.mods[links[m.id]] ? links[m.id] : null;
      var named = idx.byName[norm(title)];
      var g = { d2lId: String(m.id), title: title, modId: linked || (named ? named.id : null), files: [] };
      (m.files || []).forEach(function (f) {
        if (known[f.topicId] !== undefined) {
          if (f.modified && known[f.topicId] > 1 && f.modified > known[f.topicId]) {
            changed.push(Object.assign({ d2lId: g.d2lId, module: title, modId: g.modId }, f));
          }
          return;
        }
        if (idx.names[norm(f.title)] || (f.fname && idx.names[norm(f.fname)])) { have.push(f); return; }
        g.files.push(f);
        count++;
      });
      if (g.files.length) groups.push(g);
    });
    return {
      groups: groups, count: count, have: have, changed: changed,
      skipped: (course && course.skipped) || [],
      create: groups.filter(function (g) { return !g.modId; }).length,
    };
  }

  /* The files D2L changed after they were imported, as a plan of their own:
     a re-import adds the new version beside the old one, never over it
     (cards and notes may point at the old file). */
  function changedPlan(plan) {
    var by = {}, groups = [];
    plan.changed.forEach(function (f) {
      var g = by[f.d2lId];
      if (!g) { g = by[f.d2lId] = { d2lId: f.d2lId, title: f.module, modId: f.modId, files: [] }; groups.push(g); }
      g.files.push(f);
    });
    return { groups: groups, count: plan.changed.length, have: [], changed: [], skipped: [],
             create: groups.filter(function (g) { return !g.modId; }).length };
  }

  /* Imports a plan's files. o: {B, call, take, host, ou, cls, plan, save,
     onProgress, limit}. call(path, body, ms) is d2l-sync's bridgeCall; take
     (token, i) resolves to a Blob or null; save(delta) merges {t, mods} into
     the synced map, and runs after every batch so an interrupted import
     resumes where it stopped. Resolves {imported, failed, remaining, error}. */
  async function importCourse(o) {
    var plan = o.plan, B = o.B, ou = String(o.ou);
    var limit = Math.min(o.limit || MAX_PER_RUN, MAX_PER_RUN);
    var delta = { t: {}, mods: {} };
    plan.have.forEach(function (f) { delta.t[f.topicId] = f.modified || 1; });
    plan.groups.forEach(function (g) { if (g.modId) delta.mods[g.d2lId] = g.modId; });

    var queue = [];
    plan.groups.forEach(function (g) { g.files.forEach(function (f) { queue.push({ g: g, f: f }); }); });
    var total = Math.min(queue.length, limit);
    queue = queue.slice(0, total);
    var imported = 0, failed = [], error = null;
    if (o.onProgress) o.onProgress(0, total);

    for (var i = 0; i < queue.length && !error; i += BATCH) {
      var chunk = queue.slice(i, i + BATCH);
      var r = await o.call('/api/d2l/files', {
        host: o.host, ou: ou,
        files: chunk.map(function (q) { return { topicId: q.f.topicId, title: q.f.title, ext: q.f.ext }; }),
      }, 20 * 60 * 1000);
      if (!r || !r.ok) { error = r || { kind: 'no_bridge' }; break; }
      var byTopic = {};
      (r.files || []).forEach(function (x) { byTopic[x.topicId] = x; });

      // Collect this batch's files, grouped by the module they land in.
      var perMod = new Map();
      for (var j = 0; j < chunk.length; j++) {
        var q = chunk[j], x = byTopic[q.f.topicId];
        if (!x || x.error) {
          failed.push({ title: q.f.title, error: (x && x.error) || 'not fetched' });
          // Too big never changes by retrying: record it so no later check fetches it again.
          if (x && /larger than/.test(x.error || '')) delta.t[q.f.topicId] = 0;
          continue;
        }
        var blob = await o.take(r.token, x.i);
        if (!blob) { failed.push({ title: q.f.title, error: 'not handed over' }); continue; }
        if (!q.g.modId) {
          q.g.modId = B.addModule(o.cls.id, q.g.title, 'documents');
          if (!q.g.modId) { failed.push({ title: q.f.title, error: 'module not created' }); continue; }
          delta.mods[q.g.d2lId] = q.g.modId;
        }
        var file = new File([blob], x.name, { type: 'application/pdf' });
        if (!perMod.has(q.g.modId)) perMod.set(q.g.modId, []);
        perMod.get(q.g.modId).push({ file: file, f: q.f });
      }

      for (var [modId, list] of perMod) {
        var topicOf = new Map(list.map(function (e) { return [e.file, e.f]; }));
        await B.addFiles(o.cls.id, modId, list.map(function (e) { return e.file; }), {
          quiet: true,
          // Runs only for a file that was stored, so only those count as imported.
          extra: function (file) {
            var f = topicOf.get(file);
            if (!f) return null;
            delta.t[f.topicId] = f.modified || 1;
            imported++;
            return { d2l: { ou: ou, topicId: f.topicId } };
          },
        });
        list.forEach(function (e) {
          if (delta.t[e.f.topicId] === undefined) failed.push({ title: e.f.title, error: 'not saved on this device' });
        });
      }
      o.save(delta);
      if (o.onProgress) o.onProgress(Math.min(i + chunk.length, total), total);
    }
    if (!queue.length) o.save(delta);
    return { imported: imported, failed: failed, remaining: plan.count - total, error: error };
  }

  window.SosD2LFiles = { planImport: planImport, changedPlan: changedPlan, importCourse: importCourse, norm: norm, MAX_PER_RUN: MAX_PER_RUN };
})();
