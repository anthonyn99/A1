/* ═══════════════════════════════════════════════════════════════════════════
 * d2l-sync.js — Brightspace calendar import
 * ---------------------------------------------------------------------------
 * Pulls the student's Brightspace calendar (via the studyos-d2l Worker) and
 * reconciles it into StudyOS's own `events` and `tasks`.
 *
 * SCOPE: deadlines, plus each course's files. The calendar feed is the
 * source of deadlines; the course pages check (the StudyOS helper on Veda's
 * PC, tools/sos-browser/d2l.py) adds what the calendar hides. Course files
 * are planned and moved by js/d2l-files.js; their panel rows and daily check
 * (autoFiles) are here. All of it runs by itself (autoSync) whenever StudyOS
 * opens. See ARCHITECTURE.md §8.
 *
 * ── The three things that make this safe ──────────────────────────────────
 *
 * 1. ONE-WAY, D2L WINS, BUT ONLY OVER ITS OWN FIELDS. Brightspace owns the
 *    title and the date. StudyOS owns everything Brightspace cannot know:
 *    done, weight, priority, notif, notes. Clobbering those on every sync is
 *    the bug the field-ownership table in reconcile() exists to prevent.
 *
 * 2. `done` SURVIVES THE WHOLESALE REPLACE. studyos.js:3603 assigns
 *    `tasks = remote.tasks` outright on every remote update, so a ticked
 *    import would be lost. _d2lDone below is a module-scope Map that lives
 *    outside the replaced array — the same trick _sosCloudUrls
 *    (js/studyos.js:372) uses to keep file URLs sticky.
 *
 * 3. AN EMPTY FEED NEVER DELETES ANYTHING. An expired Brightspace token
 *    returns an HTML login page, not an error. It parses to zero events, which
 *    without a guard reconciles to "D2L deleted your whole semester". This is
 *    the sharpest edge in the feature; see the guards in reconcile().
 *
 * Talks to studyos.js only through window._sosBridge — getClasses/getEvents/
 * getTasks/getD2LMap to read, applyD2L to write. Nothing here reaches into
 * that file's scope, and nothing there knows what D2L is.
 * ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var CFG = (window.STUDYOS_CONFIG || {}).cloudflare || {};
  var D2L = CFG.d2l || {};
  var API = String(D2L.baseUrl || '').replace(/\/+$/, '');
  var TOKEN_KEY = 'sos_d2l_token';

  // Degrade cleanly when unconfigured, exactly as taskmirror.js does.
  function enabled() {
    if (!API || D2L.enabled === false) return false;
    if (window.STUDYOS_CONFIG_READY && !window.STUDYOS_CONFIG_READY('cloudflare')) return false;
    return /^https:\/\//.test(API) && API.indexOf('‹REPLACE') === -1;
  }

  var B = null;
  function bridge() { B = window._sosBridge; return B; }

  /* ── Local-state carry-over ───────────────────────────────────────────────
     The problem this solves: studyos.js assigns `tasks = remote.tasks` outright
     on every remote update (js/studyos.js:3603). A task the user ticked is
     replaced by whatever the incoming document says, so without a copy held
     OUTSIDE that array, every tick on an imported item is lost the moment
     another device syncs. _sosCloudUrls (js/studyos.js:372) keeps file URLs
     sticky across the same replace; this is the same trick for `done`.

     Each entry is stamped with WHEN it was observed, and a later observation
     never loses to an earlier one. That ordering rule is what makes it correct
     rather than merely usually-right:

       - Reading the array back after a replace must not overwrite a tick that
         happened after the document being replayed was written. Without the
         stamp, learnDone() would re-read the wiped array and helpfully record
         done:false over the user's real done:true — the guard defeating itself.
       - A genuine untick, in this tab or arriving from TaskHub through
         setTaskDone, is newer than whatever is in the Map and must win.

     `seen` is the stamp source: a monotonic counter, not a clock, because two
     events inside the same millisecond are common and Date.now() cannot order
     them. */
  var _d2lDone = new Map();
  var _seq = 0;

  function noteDone(key, done, seq) {
    var prev = _d2lDone.get(key);
    if (prev && prev.seq > seq) return;         // an older observation: ignore
    _d2lDone.set(key, { done: !!done, seq: seq });
  }

  function learnDone() {
    if (!bridge() || !B.getTasks) return;
    var seq = ++_seq;
    var list = B.getTasks() || [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (t && t._d2l && t._d2l.k) noteDone(t._d2l.k, t.done, seq);
    }
  }

  /* After a remote replace the array is authoritative for everything EXCEPT
     the fields StudyOS owns locally, so this deliberately does not re-learn
     `done` from it — that is what poisoned the Map before. It only records
     keys it has never seen, so an item first encountered from another device
     still gets an initial value. */
  function learnNewKeysOnly() {
    if (!bridge() || !B.getTasks) return;
    var seq = ++_seq;
    var list = B.getTasks() || [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (t && t._d2l && t._d2l.k && !_d2lDone.has(t._d2l.k)) noteDone(t._d2l.k, t.done, seq);
    }
  }

  function doneFor(key, fallback) {
    var rec = _d2lDone.get(key);
    return rec ? rec.done : !!fallback;
  }

  /* WHEN each of the two is safe to run — the whole correctness argument:
   *
   *   fb-sos-saved  fires after a LOCAL write. Something in this tab changed
   *                 the data: a checkbox, or TaskHub ticking through
   *                 setTaskDone (js/studyos.js:3655). The array is the freshest
   *                 truth there is, so learn everything from it.
   *
   *   fb-sos-remote fires after ANOTHER device's document was applied over the
   *                 local arrays. Its `done` flags are that device's, which may
   *                 be older than a tick made here. Adopt only keys never seen
   *                 before, and leave known ones alone.
   *
   * studyos.js registers its own fb-sos-remote handler first (it loads first),
   * so its wholesale replace has already run by the time these fire; the
   * setTimeout makes that ordering explicit rather than incidental. */
  window.addEventListener('fb-sos-saved',  function () { setTimeout(learnDone, 0); });
  window.addEventListener('fb-sos-remote', function () { setTimeout(learnNewKeysOnly, 0); });

  /* ── Transport ────────────────────────────────────────────────────────────
     The Worker holds the feed URL; it is never sent here and never stored in
     the browser or in Firestore. Only the session token lives locally. */
  function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t) {
    try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) {}
  }

  async function api(path, body) {
    var r = await fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ token: getToken() }, body || {})),
    });
    var data = {};
    try { data = await r.json(); } catch (e) { data = { ok: false, error: 'bad response from the sync service' }; }
    if (r.status === 401) setToken('');
    return data;
  }

  async function ensureSession() {
    if (getToken()) {
      var st = await api('/feed/status', {});
      if (st && st.ok) return { ok: true, status: st };
    }
    var pw = await window.uiPrompt(
      'Enter your StudyOS App Lock password to connect Brightspace.',
      { title: 'Unlock', password: true, okLabel: 'Continue' });
    if (pw == null) return { ok: false, cancelled: true };
    var s = await api('/lock/session', { password: pw });
    if (!s || !s.ok) { await window.uiAlert('That password was not accepted.'); return { ok: false }; }
    setToken(s.token);
    var st2 = await api('/feed/status', {});
    return { ok: true, status: st2 };
  }

  /* ── Time ─────────────────────────────────────────────────────────────────
     The Worker deliberately does NOT convert UTC timestamps — it runs in UTC
     and cannot know where the student is. The browser can, so the conversion
     lands here. A floating TZID time is already the course's local wall clock
     and is left exactly as-is. */
  function localizeTime(item) {
    if (!item || item.allDay || !item.time) return { date: item ? item.date : '', time: '' };
    if (!item.isUtc) return { date: item.date, time: item.time };
    var m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(item.dtRaw || '');
    if (!m) return { date: item.date, time: item.time };
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    var p = function (n) { return String(n).padStart(2, '0'); };
    return {
      date: d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()),
      time: p(d.getHours()) + ':' + p(d.getMinutes()),
    };
  }

  function todayISO() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function shiftISO(days) {
    var d = new Date(); d.setDate(d.getDate() + days);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /* What becomes a StudyOS item, by the D2L tool that made it (items.js in the
     Worker). Readings, checklists and module dates are off by default: they
     are not deadlines you hand anything in for. */
  var DEFAULT_TYPES = {
    assignment: true, quiz: true, discussion: true,
    checklist: false, module: false, material: false, note: false, survey: false, event: false,
  };
  var TYPE_LABELS = [
    ['assignment', 'Assignments'], ['quiz', 'Quizzes & exams'], ['discussion', 'Discussions'],
    ['checklist', 'Checklists'], ['module', 'Module dates'], ['event', 'Other events'],
  ];

  function defaultMap() {
    return {
      version: 2, lastSyncAt: 0, horizonDays: 210, lookbackDays: 30,
      autoSync: true, types: Object.assign({}, DEFAULT_TYPES), courses: {},
    };
  }

  /* v1 maps were keyed on course names guessed from item titles ("FINALEXAM",
     "QUIZ1CHAPTER12"); v2 keys are D2L course ids ("ou4034534"). The old
     entries can never match again, so they are dropped, not migrated. */
  function upgradeMap(map) {
    var m = map && typeof map === 'object' ? map : defaultMap();
    m.courses = m.courses || {};
    if (!m.version || m.version < 2) {
      Object.keys(m.courses).forEach(function (k) { if (!/^ou\d+$/.test(k)) delete m.courses[k]; });
      m.version = 2;
    }
    if (!m.types) m.types = Object.assign({}, DEFAULT_TYPES);
    if (m.autoSync === undefined) m.autoSync = true;
    return m;
  }

  /* Match a detected D2L course against an existing StudyOS class, so the
     common case needs no manual mapping at all. Compares against `code` first
     (MATH 2202 vs math-2202) then falls back to a name prefix. */
  function normKey(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  var STOP = { to: 1, of: 1, in: 1, and: 1, the: 1, for: 1, a: 1, an: 1, intro: 1, introduction: 1, i: 1, ii: 0 };
  function words(s) {
    return String(s || '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/)
      .filter(function (w) { return w && !STOP[w]; });
  }

  function guessClassId(course, classes) {
    var key = normKey(course.key);
    var label = normKey(course.label);
    var code = normKey(course.code);
    // 1. A code: the class's code against the course's code, key or label.
    for (var i = 0; i < classes.length; i++) {
      var cc = normKey(classes[i].code);
      if (cc && (cc === code || cc === key || cc === label)) return classes[i].id;
    }
    // 2. A name: exact, or one contains the other, or the course's code in it.
    for (var j = 0; j < classes.length; j++) {
      var nm = normKey(classes[j].name);
      if (!nm) continue;
      if (nm === key || nm === label) return classes[j].id;
      if (code && nm.indexOf(code) !== -1) return classes[j].id;
      if (label.length >= 4 && nm.length >= 4 && (nm.indexOf(label) !== -1 || label.indexOf(nm) !== -1)) return classes[j].id;
      if (key && !/^OU\d+$/.test(key) && nm.indexOf(key) === 0) return classes[j].id;
      if (key && !/^OU\d+$/.test(key) && key.indexOf(nm) === 0 && nm.length >= 4) return classes[j].id;
    }
    // 3. Most of the course's words in the class name ("World History II" vs
    //    "Survey of World History II"). Only one class may qualify.
    var cw = words(course.label);
    if (cw.length) {
      var best = '', bestScore = 0, tie = false;
      classes.forEach(function (c) {
        var nw = words(c.name);
        if (!nw.length) return;
        var hit = cw.filter(function (w) { return nw.indexOf(w) !== -1; }).length;
        var score = hit / Math.min(cw.length, nw.length);
        if (score > bestScore) { best = c.id; bestScore = score; tie = false; }
        else if (score === bestScore) tie = true;
      });
      if (bestScore >= 0.6 && !tie) return best;
    }
    return '';
  }

  function byteSize(o) {
    try { return new Blob([JSON.stringify(o)]).size; }
    catch (e) { try { return JSON.stringify(o).length; } catch (_) { return 0; } }
  }

  function uid() { return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /* ── The course pages check (bridge: tools/sos-browser/d2l.py) ────────────
     The feed lists what D2L puts on the calendar. The bridge, on Veda's PC,
     reads the same items from each course (dropboxes, quizzes, discussion
     topics) and the result is kept in the synced map as `verify`, so every
     device merges the same list:
       - on both, same time            -> ok
       - on both, different time       -> the newer read wins (D2L changed
                                          between the two reads)
       - only on the course page       -> added (hidden from the calendar)
       - only in the feed              -> kept, counted
     A check older than VERIFY_MAX_AGE adds nothing: an item since deleted in
     D2L must not live on through a stale read. */
  var VERIFY_MAX_AGE = 21 * 24 * 60 * 60 * 1000;

  function utcParts(iso) {
    // "2026-10-06T03:59:00.000Z" -> the feed's own shape for a UTC time
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso || '');
    if (!m) return null;
    return { date: m[1] + '-' + m[2] + '-' + m[3], time: m[4] + ':' + m[5],
             dtRaw: m[1] + m[2] + m[3] + 'T' + m[4] + m[5] + m[6] + 'Z' };
  }
  function feedMs(i) {
    var m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(i.dtRaw || '');
    return m && i.isUtc ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
  }
  function pageType(tool, title) {
    var t = String(title || '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
    if (/\b(exam|midterm|final|test)\b/i.test(t) && tool !== 'discussion') return 'exam';
    return tool === 'quiz' ? 'quiz' : 'hw';
  }

  function withVerify(payload, map) {
    var v = map && map.verify;
    var stats = { fixed: 0, added: 0, onlyFeed: 0, matched: 0, at: v ? v.at : 0 };
    if (!v || !Array.isArray(v.items) || !v.items.length || Date.now() - (v.at || 0) > VERIFY_MAX_AGE) {
      return { payload: payload, stats: stats };
    }
    var items = (payload.items || []).slice();
    var byId = {}, byTitle = {};
    items.forEach(function (it, n) {
      if (it.phase === 'start') return;     // page rows are deadlines only
      var ou = String(it.courseKey || '').replace(/^ou/, '');
      if (it.objectId) byId[ou + '|' + it.objectId] = n;
      var tk = ou + '|' + it.tool + '|' + titleKey(it.title);
      if (!(tk in byTitle)) byTitle[tk] = n;
    });
    var hit = {};
    var feedAt = payload.fetchedAt || 0;
    var errs = v.errors || {};
    var covered = {};
    (v.ous || []).forEach(function (o) { covered[o] = true; });
    v.items.forEach(function (r) {
      var when = utcParts(r.due);
      if (!when) return;
      var n = byId[r.ou + '|' + r.id];
      if (n === undefined) n = byTitle[r.ou + '|' + r.tool + '|' + titleKey(r.title)];
      if (n !== undefined && !hit[n]) {
        hit[n] = true;
        stats.matched++;
        var it = items[n];
        var diff = Math.abs(Date.parse(r.due) - feedMs(it));
        if (diff > 120000 && (v.at || 0) > feedAt) {   // pages say 03:59:59, the feed 03:59:00
          items[n] = Object.assign({}, it, { date: when.date, time: when.time, dtRaw: when.dtRaw,
                                             isUtc: true, allDay: false, verified: 'fixed' });
          stats.fixed++;
        }
        return;
      }
      if (n !== undefined) return;            // second page row for one feed item
      items.push({
        key: 'v' + r.ou + r.id, courseKey: 'ou' + r.ou, tool: r.tool, phase: 'due', objectId: r.id,
        title: String(r.title || '').replace(/\s*[-–—]\s*Requires Respondus.*$/i, '') || '(untitled)',
        type: pageType(r.tool, r.title),
        date: when.date, time: when.time, dtRaw: when.dtRaw, isUtc: true, allDay: false,
        tzid: '', url: '', rrule: '', verified: 'page-only',
      });
      stats.added++;
    });
    items.forEach(function (it, n) {
      var ou = String(it.courseKey || '').replace(/^ou/, '');
      if (!hit[n] && !it.verified && it.phase !== 'start' && covered[ou] && !errs[ou] &&
          /^(assignment|quiz|discussion)$/.test(it.tool)) stats.onlyFeed++;
    });
    return { payload: Object.assign({}, payload, { items: items }), stats: stats };
  }

  /* "Quiz 1 - Requires Respondus … - Due" and "Quiz 1" are the same item. */
  function titleKey(s) {
    return String(s || '')
      .replace(/\s+[-–—]\s+(Due|Available|Availability Ends|Availability Starts|Starts|Ends)\s*$/i, '')
      .replace(/\s*[-–—]\s*Requires Respondus.*$/i, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  /* ── Reconcile ────────────────────────────────────────────────────────────
     Pure with respect to the bridge: computes the next arrays and a report,
     and does not apply anything. dryRun() and the UI both use it. */
  function reconcile(payload, map, newClasses) {
    var vr = withVerify(payload, map);
    payload = vr.payload;
    // NOT learnDone(): after a remote replace the array's `done` flags are
    // whatever the incoming document said, which is precisely the value this
    // Map exists to override. Re-reading here would let the replace poison the
    // record it is supposed to survive. Only genuinely-new keys are adopted.
    learnNewKeysOnly();
    var classes = B.getClasses() || [];
    var curEvents = B.getEvents() || [];
    var curTasks = B.getTasks() || [];
    var classIds = {};
    // newClasses: classes the mapping panel will create on apply.
    classes.concat(newClasses || []).forEach(function (c) { if (c && c.id) classIds[c.id] = true; });

    var existing = new Map();
    curEvents.concat(curTasks).forEach(function (it) {
      if (it && it._d2l && it._d2l.k) existing.set(it._d2l.k, it);
    });

    var lo = shiftISO(-Math.abs(map.lookbackDays || 30));
    var hi = shiftISO(Math.abs(map.horizonDays || 210));

    var types = map.types || DEFAULT_TYPES;
    var incoming = (payload.items || []).filter(function (i) {
      var cfg = map.courses[i.courseKey];
      if (!cfg || !cfg.enabled || !cfg.classId) return false;
      // A class deleted in StudyOS must not leave orphaned imports behind.
      if (!classIds[cfg.classId]) return false;
      // Only the kinds of D2L item chosen in the panel. A feed without tools
      // (other schools: payload.located === false) has nothing to filter on.
      if (i.tool && payload.located !== false && !types[i.tool]) return false;
      return i.date >= lo && i.date <= hi;
    });

    var nextEvents = curEvents.filter(function (e) { return !(e && e._d2l); });
    var nextTasks = curTasks.filter(function (t) { return !(t && t._d2l); });

    var report = { added: 0, updated: 0, unchanged: 0, removed: 0, seen: {}, byCourse: {} };

    /* Imports made under an older key (v1 keyed each Due/Available event
       separately) are matched to their new item by class + name, so the
       new item keeps the old id (TaskHub mirror), the tick, notes and priority,
       instead of being re-added beside a removed twin. */
    var incomingKeys = {};
    incoming.forEach(function (i) { incomingKeys[i.key] = true; });
    var legacy = new Map();
    existing.forEach(function (it, k) {
      if (incomingKeys[k]) return;
      var lk = it.classId + '|' + titleKey(it.name);
      if (!legacy.has(lk)) legacy.set(lk, { k: k, it: it });
    });

    incoming.forEach(function (i) {
      var cfg = map.courses[i.courseKey];
      var prior = existing.get(i.key);
      var isStart = i.phase === 'start';
      // A start ("opens") is never the old import of a deadline.
      if (!prior && !isStart) {
        var old = legacy.get(cfg.classId + '|' + titleKey(i.title));
        if (old) {
          prior = old.it;
          legacy.delete(cfg.classId + '|' + titleKey(i.title));
          report.seen[old.k] = true;
          noteDone(i.key, doneFor(old.k, prior.done), ++_seq);
        }
      }
      var when = localizeTime(i);
      /* auto (Veda, 2026-12-10): a start date is an event ("<item> opens");
         every due date is a task, exams and quizzes included. A plain
         calendar entry with neither (tool 'event') stays an event. Feeds
         without tools (other schools) keep the old rule. */
      var asTask = isStart ? false
        : cfg.importAs === 'tasks' ? true
        : cfg.importAs === 'events' ? false
        : i.tool ? i.tool !== 'event'
        : (i.allDay || i.type === 'hw');
      var name = isStart ? i.title + ' opens' : i.title;
      if (!isStart) report.byCourse[i.courseKey] = (report.byCourse[i.courseKey] || 0) + 1;

      report.seen[i.key] = true;

      if (asTask) {
        var priorDate = prior ? (prior.dueDate || '') : '';
        var priorTime = prior ? (prior.dueTime || '') : '';
        var changed = !prior || prior.name !== name || priorDate !== when.date || priorTime !== when.time ||
          prior.type !== (i.type || 'hw');
        nextTasks.push({
          // Reusing the prior id is critical: taskmirror.js mirrors tasks into
          // TaskHub keyed on it, so a fresh id every sync would spawn a
          // duplicate TaskHub row and orphan the old one.
          id: prior ? prior.id : uid(),
          name: name,                                           // D2L wins
          dueDate: when.date,                                   // D2L wins
          dueTime: when.time,                                   // D2L wins
          type: i.type || 'hw',      // exam / quiz tasks feed the countdown
          priority: (prior && prior.priority) || 'medium',      // local wins
          classId: cfg.classId,
          notes: (prior && prior.notes != null) ? prior.notes : (i.url || i.description || ''), // local wins
          notif: (prior && prior.notif) || 'none',              // local wins
          repeat: 'none', repeatDays: [], repeatEndDate: '',
          done: doneFor(i.key, prior ? prior.done : false),     // local wins
          // o/ou: the D2L item itself ("db4440612" in course 4034534), so
          // Assignment prep can find the task of an item it read.
          _d2l: { k: i.key, at: Date.now(), o: i.objectId || '', ou: String(i.courseKey || '').replace(/^ou/, '') },
        });
        if (!prior) report.added++; else if (changed) report.updated++; else report.unchanged++;
      } else {
        var changedE = !prior || prior.name !== name || prior.date !== when.date || prior.time !== when.time;
        nextEvents.push({
          id: prior ? prior.id : uid(),
          name: name,                                           // D2L wins
          date: when.date,                                      // D2L wins
          time: when.time,                                      // D2L wins
          classId: cfg.classId,
          // A type the user corrected by hand outranks the heuristic.
          // An opening is not the exam itself: 'other', so the countdown
          // lists each exam once (its due task).
          type: (prior && prior._d2lTypeOverride) ? prior._d2lTypeOverride : (isStart ? 'other' : i.type),
          notif: (prior && prior.notif) || 'none',              // local wins
          weight: prior ? (prior.weight || 0) : 0,              // local wins
          repeat: 'none', repeatDays: [], repeatEndDate: '',
          _d2l: { k: i.key, at: Date.now() },
        });
        if (prior && prior._d2lTypeOverride) {
          nextEvents[nextEvents.length - 1]._d2lTypeOverride = prior._d2lTypeOverride;
        }
        if (!prior) report.added++; else if (changedE) report.updated++; else report.unchanged++;
      }
    });

    existing.forEach(function (_v, k) { if (!report.seen[k]) report.removed++; });

    report.verify = vr.stats;
    report.events = nextEvents;
    report.tasks = nextTasks;
    report.existingCount = existing.size;
    report.incomingCount = incoming.length;
    report.bytes = byteSize({ events: nextEvents, tasks: nextTasks });
    return report;
  }

  /* ── Guards ───────────────────────────────────────────────────────────────
     Returns an error string, or null when the import is safe to apply. */
  var SIZE_CEILING = 600 * 1024;   // 900 KB doc budget minus room for the rest

  function guard(report, payload) {
    // The big one. A feed that fetched fine but yielded nothing is far more
    // likely to be an expired token serving a login page than a semester that
    // genuinely emptied overnight.
    if (report.incomingCount === 0 && report.existingCount > 0) {
      return 'Brightspace returned no matching events, but you have ' + report.existingCount +
        ' imported item(s). Nothing was changed — this usually means the calendar link expired. ' +
        'Reconnect it from Brightspace › Calendar › Subscribe.';
    }
    if (report.removed > 0 && report.removed > report.existingCount / 2) {
      return null; // handled as a confirmation, not a hard stop — see apply()
    }
    if (report.bytes > SIZE_CEILING) {
      return 'This import would use ' + Math.round(report.bytes / 1024) + ' KB, over the ' +
        Math.round(SIZE_CEILING / 1024) + ' KB budget for a single sync document. ' +
        'Reduce the import window in Settings, or skip a course.';
    }
    return null;
  }

  async function apply(report, map, newClasses) {
    var err = guard(report);
    if (err) { await window.uiAlert(err, { title: 'Import stopped' }); return false; }

    if (report.removed > 0 && report.removed > report.existingCount / 2) {
      var ok = await window.uiConfirm(
        'This will remove ' + report.removed + ' of your ' + report.existingCount +
        ' imported items. That is a lot at once — it can happen at the end of a term, but it also ' +
        'happens when a calendar link partly fails. Continue?',
        { title: 'Remove ' + report.removed + ' items?', okLabel: 'Continue', danger: true });
      if (!ok) return false;
    }

    commit(report, map, newClasses);
    return true;
  }

  function commit(report, map, newClasses) {
    // File imports write their own record (saveFiles) while this map copy was
    // out; keep theirs, or the next check would import those files again.
    var cur = B.getD2LMap && B.getD2LMap();
    if (cur && cur.files) map.files = cur.files;
    map.lastSyncAt = Date.now();
    map.lastCounts = report.byCourse || {};
    map.rulesV = RULES_V;
    if (report.verify) map.verifyStats = report.verify;
    setLocalLast(map.lastSyncAt);
    setAttention('');
    B.applyD2L({ events: report.events, tasks: report.tasks, map: map, newClasses: newClasses || [] });
  }

  /* ── UI ───────────────────────────────────────────────────────────────────
     A self-contained modal rather than a new view: switchView() hardcodes its
     own titles/nav maps (js/studyos.js:734), so a new view would mean editing
     that function's internals, and the mobile bottom nav has no free slot. */
  var elModal = null;

  function css() {
    if (document.getElementById('d2l-style')) return;
    var s = document.createElement('style');
    s.id = 'd2l-style';
    s.textContent = [
      '.d2l-back{position:fixed;inset:0;background:rgba(15,12,20,.55);backdrop-filter:blur(4px);z-index:9000;display:flex;align-items:center;justify-content:center;padding:16px}',
      '.d2l-card{background:var(--card,#fff);color:var(--text,#241f2b);border-radius:18px;max-width:640px;width:100%;max-height:88vh;overflow:auto;box-shadow:0 24px 60px rgba(0,0,0,.3)}',
      '.d2l-hd{padding:20px 22px 12px;display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--line,#ece7f0)}',
      '.d2l-hd h2{margin:0;font-size:18px;font-weight:700;flex:1}',
      '.d2l-bd{padding:18px 22px}',
      '.d2l-ft{padding:14px 22px 20px;display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap}',
      '.d2l-p{margin:0 0 12px;line-height:1.55;font-size:14px;color:var(--muted,#6f6579)}',
      '.d2l-warn{background:rgba(220,150,40,.12);border:1px solid rgba(220,150,40,.35);border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.5;margin:0 0 14px}',
      '.d2l-err{background:rgba(210,60,60,.1);border:1px solid rgba(210,60,60,.35);border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.5;margin:0 0 14px}',
      '.d2l-in{width:100%;padding:11px 12px;border:1px solid var(--line,#ddd6e2);border-radius:10px;font:inherit;font-size:14px;background:var(--bg,#faf8fc);color:inherit;box-sizing:border-box}',
      '.d2l-btn{padding:10px 16px;border-radius:10px;border:1px solid var(--line,#ddd6e2);background:var(--bg,#f6f3f8);color:inherit;font:inherit;font-size:14px;font-weight:600;cursor:pointer}',
      '.d2l-btn.pri{background:var(--accent,#8D769A);border-color:var(--accent,#8D769A);color:#fff}',
      '.d2l-btn:disabled{opacity:.5;cursor:default}',
      '.d2l-row{border:1px solid var(--line,#ece7f0);border-radius:12px;padding:12px 14px;margin-bottom:10px}',
      '.d2l-row h4{margin:0 0 2px;font-size:14px;font-weight:700;display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.d2l-meta{font-size:12px;color:var(--muted,#8b8194);margin-bottom:9px}',
      '.d2l-flag{font-size:11px;font-weight:700;padding:2px 7px;border-radius:99px;background:rgba(220,150,40,.16);color:#c2a173}',
      '.d2l-sel{width:100%;padding:9px 10px;border:1px solid var(--line,#ddd6e2);border-radius:9px;font:inherit;font-size:13px;background:var(--bg,#faf8fc);color:inherit;margin-bottom:7px;box-sizing:border-box}',
      '.d2l-seg{display:flex;gap:6px;font-size:12px;align-items:center;flex-wrap:wrap;color:var(--muted,#6f6579)}',
      '.d2l-seg button{padding:5px 11px;border-radius:8px;border:1px solid var(--line,#ddd6e2);background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer}',
      '.d2l-seg button[aria-pressed="true"]{background:var(--accent,#8D769A);border-color:var(--accent,#8D769A);color:#fff}',
      '.d2l-stat{display:flex;gap:18px;flex-wrap:wrap;margin:0 0 14px;font-size:14px}',
      '.d2l-stat b{display:block;font-size:22px;font-weight:700;line-height:1.2}',
      '.d2l-note{font-size:12px;color:var(--muted,#8b8194);line-height:1.5}',
      '@media(prefers-color-scheme:dark){.d2l-card{background:#241f2b;color:#f2eef6}.d2l-in,.d2l-sel,.d2l-btn{background:#2e2836}}',
    ].join('');
    document.head.appendChild(s);
  }

  function close() { if (elModal) { elModal.remove(); elModal = null; } }

  function shell(title, bodyHTML, footHTML) {
    css();
    close();
    elModal = document.createElement('div');
    elModal.className = 'd2l-back';
    elModal.innerHTML =
      '<div class="d2l-card" role="dialog" aria-modal="true"><div class="d2l-hd"><h2>' + title + '</h2>' +
      '<button class="d2l-btn" data-x>Close</button></div>' +
      '<div class="d2l-bd">' + bodyHTML + '</div>' +
      '<div class="d2l-ft">' + (footHTML || '') + '</div></div>';
    elModal.addEventListener('click', function (e) { if (e.target === elModal) close(); });
    elModal.querySelector('[data-x]').onclick = close;
    document.body.appendChild(elModal);
    return elModal;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* Panel 1 — Connect */
  function panelConnect(msg) {
    var body =
      '<p class="d2l-p">In Brightspace, open <b>Calendar</b>, click <b>Subscribe</b>, choose ' +
      '<b>All Calendars and Tasks</b>, and copy the link it gives you.</p>' +
      (msg ? '<div class="d2l-err">' + esc(msg) + '</div>' : '') +
      '<div class="d2l-warn"><b>That link is a password.</b> Anyone who has it can read your whole ' +
      'course calendar. It is stored in your own Cloudflare Worker &mdash; never in this browser, ' +
      'and never in your synced data.</div>' +
      '<input class="d2l-in" id="d2l-url" type="password" autocomplete="off" spellcheck="false" ' +
      'placeholder="https://…brightspace.com/d2l/le/calendar/feed/user/feed.ics?token=…">' +
      '<p class="d2l-note" style="margin-top:10px">No <b>Subscribe</b> button? Your school has ' +
      'disabled calendar feeds, and there is no way around that without an API account from them.</p>';
    var m = shell('Connect Brightspace', body,
      '<button class="d2l-btn" data-cancel>Cancel</button>' +
      '<button class="d2l-btn pri" data-go>Connect</button>');
    m.querySelector('[data-cancel]').onclick = close;
    var go = m.querySelector('[data-go]');
    go.onclick = async function () {
      var url = (m.querySelector('#d2l-url').value || '').trim();
      if (!url) return;
      go.disabled = true; go.textContent = 'Checking…';
      var res = await api('/feed/set', { url: url });
      go.disabled = false; go.textContent = 'Connect';
      if (!res || !res.ok) { panelConnect((res && res.error) || 'Could not read that feed.'); return; }
      openMapping(res.probe);
    };
    setTimeout(function () { var i = m.querySelector('#d2l-url'); if (i) i.focus(); }, 30);
  }

  /* Panel 2 — Map courses onto classes
     Courses come from D2L itself, one per course offering, each pre-matched to
     a StudyOS class. A course that matches nothing offers to create its class,
     so connecting is one click. Needed again only when a new course appears. */
  var _pendingMap = null;
  var NEW_CLASS = '__new__';

  function openMapping(probe) {
    var classes = (bridge() && B.getClasses()) || [];
    var map = upgradeMap(B.getD2LMap());
    var courses = (probe.courses || []).filter(function (c) { return c.key !== '(unassigned)'; });

    courses.forEach(function (c) {
      var cur = map.courses[c.key];
      var live = cur && cur.classId && classes.some(function (k) { return k.id === cur.classId; });
      if (!live) {
        map.courses[c.key] = {
          classId: guessClassId(c, classes) || NEW_CLASS, label: c.label, code: c.code || '',
          importAs: (cur && cur.importAs) || 'auto', enabled: true,
        };
      } else {
        cur.label = c.label;
        cur.code = c.code || cur.code || '';
      }
    });
    _pendingMap = map;

    var opts = function (sel) {
      return '<option value="' + NEW_CLASS + '"' + (sel === NEW_CLASS ? ' selected' : '') + '>New class</option>' +
        '<option value=""' + (sel === '' ? ' selected' : '') + '>Skip this course</option>' +
        classes.map(function (c) {
          return '<option value="' + esc(c.id) + '"' + (c.id === sel ? ' selected' : '') + '>' +
            esc(c.name) + (c.code ? ' (' + esc(c.code) + ')' : '') + '</option>';
        }).join('');
    };

    var rows = courses.map(function (c) {
      var cfg = map.courses[c.key];
      var meta = [c.term, c.section && 'Section ' + c.section, c.code,
        c.count + ' deadline' + (c.count === 1 ? '' : 's')].filter(Boolean).join(' · ');
      return '<div class="d2l-row" data-key="' + esc(c.key) + '">' +
        '<h4>' + esc(c.label) + '</h4>' +
        '<div class="d2l-meta">' + esc(meta) + '</div>' +
        '<select class="d2l-sel" data-cls>' + opts(cfg.enabled ? cfg.classId : '') + '</select></div>';
    }).join('');

    var m = shell('Match your courses',
      '<p class="d2l-p">Each Brightspace course and the StudyOS class its deadlines go to. ' +
      '<b>New class</b> creates it for you.</p>' + rows,
      '<button class="d2l-btn" data-cancel>Cancel</button>' +
      '<button class="d2l-btn pri" data-next>Preview import</button>');

    m.querySelector('[data-cancel]').onclick = close;
    m.querySelectorAll('.d2l-row').forEach(function (row) {
      var key = row.getAttribute('data-key');
      row.querySelector('[data-cls]').onchange = function () {
        _pendingMap.courses[key].classId = this.value;
        _pendingMap.courses[key].enabled = !!this.value;
      };
    });
    m.querySelector('[data-next]').onclick = function () { runPreview(_pendingMap); };
  }

  /* Classes the mapping chose to create. They get their ids now, so the
     preview can count their deadlines, and are only added on apply. */
  function pendingClasses(map) {
    var out = [];
    Object.keys(map.courses).forEach(function (k) {
      var cfg = map.courses[k];
      if (cfg.enabled && cfg.classId === NEW_CLASS) {
        cfg.classId = uid();
        out.push({ id: cfg.classId, name: cfg.label || k, code: cfg.code || '' });
      }
    });
    return out;
  }

  /* Panel 3 — Preview and apply */
  async function runPreview(map) {
    shell('Checking Brightspace…', '<p class="d2l-p">Fetching your calendar…</p>', '');
    var payload = await api('/sync', { force: true });
    if (!payload || !payload.ok) {
      shell('Brightspace', '<div class="d2l-err">' + esc((payload && payload.error) || 'Sync failed.') + '</div>',
        '<button class="d2l-btn" data-cancel>Close</button>');
      elModal.querySelector('[data-cancel]').onclick = close;
      return;
    }

    var newClasses = pendingClasses(map);
    var rep = reconcile(payload, map, newClasses);
    var hard = guard(rep);

    var notes = [];
    if (payload.stale) notes.push('Showing the last successful fetch — Brightspace did not respond just now.');
    if (payload.truncated) notes.push('Your calendar is unusually large, so only the first ' + payload.totalParsed + ' items were read.');
    if (newClasses.length) {
      notes.push('Creates ' + newClasses.length + ' class' + (newClasses.length === 1 ? '' : 'es') + ': ' +
        newClasses.map(function (c) { return c.name; }).join(', ') + '.');
    }

    var body = hard
      ? '<div class="d2l-err">' + esc(hard) + '</div>'
      : '<div class="d2l-stat">' +
        '<div><b>' + rep.added + '</b>adding</div>' +
        '<div><b>' + rep.updated + '</b>updating</div>' +
        '<div><b>' + rep.unchanged + '</b>unchanged</div>' +
        '<div><b>' + rep.removed + '</b>removing</div></div>' +
        '<p class="d2l-note">Anything you have ticked off stays ticked. Your own events and tasks are ' +
        'never touched.<br>Estimated size after import: <b>' + Math.round(rep.bytes / 1024) +
        ' KB</b> of your 900 KB budget.</p>' +
        (notes.length ? '<p class="d2l-note" style="margin-top:10px">' + notes.map(esc).join('<br>') + '</p>' : '');

    var nothing = rep.added + rep.updated + rep.removed === 0 && !newClasses.length;
    var foot = hard
      ? '<button class="d2l-btn" data-cancel>Close</button>'
      : '<button class="d2l-btn" data-back>Back</button>' +
        '<button class="d2l-btn pri" data-apply>' + (nothing ? 'Nothing to change' : 'Import') + '</button>';

    var mm = shell('Preview import', body, foot);
    if (mm.querySelector('[data-cancel]')) mm.querySelector('[data-cancel]').onclick = close;
    if (mm.querySelector('[data-back]')) {
      mm.querySelector('[data-back]').onclick = function () {
        // The ids minted for new classes are not real yet: offer "New class" again.
        newClasses.forEach(function (c) {
          Object.keys(map.courses).forEach(function (k) {
            if (map.courses[k].classId === c.id) map.courses[k].classId = NEW_CLASS;
          });
        });
        openMapping({ courses: payload.courses });
      };
    }
    var ap = mm.querySelector('[data-apply]');
    if (ap) {
      ap.onclick = async function () {
        ap.disabled = true;
        if (nothing) { commit(rep, map, []); close(); return; }
        var ok = await apply(rep, map, newClasses);
        if (ok) {
          shell('Brightspace',
            '<p class="d2l-p">Imported. ' + rep.added + ' added, ' + rep.updated + ' updated' +
            (rep.removed ? ', ' + rep.removed + ' removed' : '') + '.</p>' +
            '<p class="d2l-note">From now on this runs by itself whenever StudyOS opens.</p>',
            '<button class="d2l-btn pri" data-cancel>Done</button>');
          elModal.querySelector('[data-cancel]').onclick = close;
        } else { ap.disabled = false; }
      };
    }
  }

  /* ── Time text (rulebook 18) ─────────────────────────────────────────── */
  function ago(ms) {
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    var h = Math.round(m / 60);
    return h < 48 ? h + 'h ago' : Math.round(h / 24) + 'd ago';
  }
  function whenText(ms) {
    if (!ms) return 'never';
    var d = new Date(ms);
    return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) + ', ' +
      d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) +
      ' (' + ago(ms) + ')';
  }

  /* The course pages line in the panel, and its two actions. */
  function verifyRow(map) {
    var v = map.verify, st = map.verifyStats;
    var line = v && v.checkedAt
      ? 'Course pages checked ' + whenText(v.checkedAt) +
        (st ? ': ' + [st.matched + ' matched',
                      st.fixed && st.fixed + ' date' + (st.fixed === 1 ? '' : 's') + ' corrected',
                      st.added && st.added + ' hidden from the calendar, added',
                      st.onlyFeed && st.onlyFeed + ' only in the calendar'].filter(Boolean).join(' · ') : '') + '.'
      : 'Course pages not checked yet.';
    var btns = bridgeOn()
      ? '<div class="d2l-seg" style="margin-top:8px"><button data-verify>Check course pages</button>' +
        '<button data-signin>Sign in to D2L</button></div>' +
        '<div class="d2l-meta" data-autologin style="margin:10px 0 0">Automatic sign-in: checking…</div>' +
        '<div class="d2l-seg" style="margin-top:6px"><button data-savelogin>Save sign-in</button>' +
        '<button data-forgetlogin>Forget</button></div>'
      : '<div class="d2l-note">Checked on the PC that runs the StudyOS helper.</div>';
    return '<div class="d2l-row"><div class="d2l-meta" style="margin:0">' + esc(line) + '</div>' + btns + '</div>';
  }

  async function checkPages(map, host) {
    shell('Brightspace', '<p class="d2l-p">Reading your courses in Brightspace. This takes up to a minute.</p>', '');
    var r = await refreshVerify(map, host, true);
    if (r === 'signin') { signIn(map, host, true); return; }
    if (r !== 'updated') {
      shell('Brightspace', '<div class="d2l-err">The course pages could not be read. Is the StudyOS helper running on this PC?</div>',
        '<button class="d2l-btn" data-cancel>Close</button>');
      elModal.querySelector('[data-cancel]').onclick = close;
      return;
    }
    runPreview(map);
  }

  async function signIn(map, host, wasSignedOut) {
    var st = await bridgeCall('/api/d2l/credentials', { op: 'status', host: host }, 15000);
    var auto = st && st.saved && !st.bad;
    shell('Sign in to D2L',
      (wasSignedOut ? '<div class="d2l-warn">Brightspace is signed out in the StudyOS helper.</div>' : '') +
      (auto
        ? '<p class="d2l-p">Signing in with your saved sign-in. Check your phone: a StudyOS notification ' +
          'brings the number to enter in Microsoft Authenticator (within a minute).</p>'
        : '<p class="d2l-p">A Brightspace window opened on this PC. Sign in there, Microsoft Authenticator included. ' +
          'It closes by itself when you are in (up to 5 minutes).</p>'), '');
    var r = await bridgeCall('/api/d2l/login', { host: host }, 360000);
    if (!r || !r.ok) {
      shell('Sign in to D2L', '<div class="d2l-err">' + esc((r && r.error) || 'The sign-in window could not open.') + '</div>',
        '<button class="d2l-btn" data-cancel>Close</button>');
      elModal.querySelector('[data-cancel]').onclick = close;
      return;
    }
    setAttention('');
    checkPages(map, host);
  }

  /* Notifications on this device: where the D2L sign-in number arrives (and
     StudyOS reminders when the app is closed). Turning them on needs a tap,
     so the browser's permission prompt is allowed to show. */
  var PUSH_TEXT = {
    on: 'Notifications on this device: on.',
    off: 'Notifications on this device: off. Turn them on on your phone so D2L sign-in numbers reach it.',
    blocked: 'Notifications on this device: blocked in the browser settings.',
    unsupported: 'Notifications on this device: not available in this browser.',
  };
  var PUSH_HELP = {
    off: 'The browser did not allow notifications. Try again and choose Allow.',
    blocked: 'Notifications are blocked for this site. Allow them in the browser\'s site settings, then turn them on here.',
    unsupported: 'This browser cannot show StudyOS notifications. On an iPhone, add StudyOS to the Home Screen and open it from there.',
  };
  function pushState() { return window.sosPushState ? window.sosPushState() : 'unsupported'; }
  function pushRow() {
    var st = pushState();
    return '<div class="d2l-seg" style="margin:0 0 16px"><span data-pushstate>' + esc(PUSH_TEXT[st]) + '</span>' +
      (st === 'on' ? '' : '<button data-push>Turn on</button>') + '</div>';
  }

  /* The saved sign-in lives in Windows Credential Manager on the PC (the
     StudyOS helper, d2l.py). This page only sends it there once and is told
     back a masked email; the password is never kept in the browser. */
  async function paintAutoLogin(m, host) {
    var el = m.querySelector('[data-autologin]');
    if (!el) return;
    var st = await bridgeCall('/api/d2l/credentials', { op: 'status', host: host }, 15000);
    if (!el.isConnected) return;
    el.textContent = !st || st.ok === false ? 'Automatic sign-in: the StudyOS helper is not answering.'
      : !st.saved ? 'Automatic sign-in: off. Save your sign-in and the helper signs in by itself, sending the Authenticator number to your phone.'
      : st.bad ? 'Automatic sign-in: your saved password was rejected. Save it again.'
      : 'Automatic sign-in: on (' + st.email + ').';
  }

  function saveLoginForm(host) {
    var m = shell('Save sign-in',
      '<p class="d2l-p">Your KSU email and password go only to the StudyOS helper on this PC, which keeps ' +
      'them in Windows Credential Manager. When D2L signs out, it signs back in and sends the ' +
      'Microsoft Authenticator number to your phone.</p>' +
      '<input class="d2l-in" id="d2l-em" type="email" autocomplete="off" spellcheck="false" placeholder="KSU email" style="margin-bottom:10px">' +
      '<input class="d2l-in" id="d2l-pw" type="password" autocomplete="off" placeholder="Password">',
      '<button class="d2l-btn" data-cancel>Cancel</button><button class="d2l-btn pri" data-save>Save</button>');
    m.querySelector('[data-cancel]').onclick = function () { open(); };
    var sv = m.querySelector('[data-save]');
    sv.onclick = async function () {
      var em = m.querySelector('#d2l-em'), pw = m.querySelector('#d2l-pw');
      if (!em.value.trim() || !pw.value) return;
      sv.disabled = true;
      var r = await bridgeCall('/api/d2l/credentials', { op: 'save', host: host, email: em.value.trim(), password: pw.value }, 15000);
      pw.value = '';
      if (!r || r.ok === false) {
        sv.disabled = false;
        await window.uiAlert((r && r.error) || 'The StudyOS helper did not answer.', { title: 'Not saved' });
        return;
      }
      setAttention('');
      open();
    };
    setTimeout(function () { var i = m.querySelector('#d2l-em'); if (i) i.focus(); }, 30);
  }

  async function forgetLogin(host) {
    var ok = await window.uiConfirm('Remove your saved D2L sign-in from this PC? The helper will stop signing in by itself.',
      { title: 'Forget sign-in', okLabel: 'Forget', danger: true });
    if (!ok) return;
    await bridgeCall('/api/d2l/credentials', { op: 'forget', host: host }, 15000);
    open();
  }

  /* ── Course files (js/d2l-files.js) ──────────────────────────────────────
     A course's files go into its class, one module per D2L module, slides as
     PDFs. The first import of a course is a preview she confirms; after that
     its new files come in by themselves (autoFiles, once a day, from
     autoSync). Only where the StudyOS helper runs; the phone gets the files
     through the normal sync. Nothing lands in the PC's own folders. */
  var FILES_EVERY = 24 * 60 * 60 * 1000;
  var FILES_LAST_KEY = 'sos_d2l_files_last';
  var FULL_AT = 0.9;                     // of the cloud store: stop importing there
  var _filesBusy = false;
  function FX() { return window.SosD2LFiles; }

  /* Merges an import's record into the CURRENT map (never an older copy). */
  function saveFiles(ou, delta) {
    var m = upgradeMap(B.getD2LMap());
    m.files = m.files || {};
    var r = m.files['ou' + ou] || (m.files['ou' + ou] = { t: {}, mods: {} });
    Object.assign(r.t, delta.t);
    Object.assign(r.mods, delta.mods);
    r.at = Date.now();
    B.applyD2L({ map: m });
  }

  async function bridgeTake(token, i) {
    try {
      var r = await fetch(BRIDGE + '/api/d2l/staged/' + token + '/' + i, { signal: within(120000) });
      return r.ok ? await r.blob() : null;
    } catch (e) { return null; }
  }

  /* '' when there is room, else why not. */
  async function cloudFull() {
    if (!B.cloudUsage) return '';
    try {
      var u = await B.cloudUsage();
      return u.bytes >= u.limit * FULL_AT
        ? 'Your StudyOS cloud storage is over ' + Math.round(FULL_AT * 100) + '% full. Remove some files, then import again.'
        : '';
    } catch (e) { return ''; }
  }

  function classFor(map, k) {
    var cfg = map.courses[k];
    return cfg && (B.getClasses() || []).find(function (c) { return c.id === cfg.classId; });
  }

  function importOpts(host, k, cls, plan, extra) {
    var ou = k.slice(2);
    return Object.assign({
      B: B, call: bridgeCall, take: bridgeTake, host: host, ou: ou, cls: cls, plan: plan,
      save: function (d) { saveFiles(ou, d); },
    }, extra || {});
  }

  function filesLine(map, k) {
    var r = map.files && map.files[k];
    var n = r ? Object.keys(r.t || {}).length : 0;
    var txt = r ? 'Files: ' + n + ' from Brightspace. New ones come in by themselves.' : 'Files: not imported yet.';
    return '<div class="d2l-meta" style="margin:6px 0 0">' + esc(txt) + '</div>' +
      (bridgeOn() && FX()
        ? '<div class="d2l-seg" style="margin-top:8px"><button data-files="' + esc(k) + '">' +
          (r ? 'Check for new files' : 'Import files') + '</button></div>'
        : '');
  }

  function failText(err) {
    var k = err && err.kind;
    return k === 'signin_needed' ? SIGNIN_MSG : k === 'login_bad' ? LOGIN_BAD_MSG
      : k === 'no_bridge' ? 'The StudyOS helper is not running on this PC.'
      : (err && err.error) || 'Brightspace did not answer.';
  }

  var REASON_WORD = { link: 'link', 'web page': 'web page', video: 'video', audio: 'audio file',
                      archive: 'zip file', spreadsheet: 'spreadsheet', 'broken on D2L': 'broken file',
                      'other file type': 'other file' };
  function skippedText(skipped) {
    var by = {};
    skipped.forEach(function (s) { by[s.reason] = (by[s.reason] || 0) + 1; });
    return Object.keys(by).map(function (r) {
      var w = REASON_WORD[r] || r;
      return by[r] + ' ' + w + (by[r] === 1 ? '' : 's');
    }).join(', ');
  }

  async function filesPreview(host, k) {
    if (!bridge() || !FX()) return;
    var map = upgradeMap(B.getD2LMap());
    var cfg = map.courses[k] || {};
    var cls = classFor(map, k);
    var title = esc(cfg.label || 'Course') + ' files';
    var closeBtn = '<button class="d2l-btn" data-cancel>Close</button>';
    var fail = function (msg) {
      shell(title, '<div class="d2l-err">' + esc(msg) + '</div>', closeBtn);
      elModal.querySelector('[data-cancel]').onclick = function () { open(); };
    };
    if (!cls) { fail('Match this course to a class first.'); return; }
    if (_filesBusy) { fail('Files are being imported right now. Try again when that finishes.'); return; }
    shell(title, '<p class="d2l-p">Reading the course\'s files in Brightspace. This takes up to a minute.</p>', '');
    var ou = k.slice(2);
    var r = await bridgeCall('/api/d2l/content', { host: host, ous: [ou], force: true }, 420000);
    if (!elModal) return;                  // closed while it read
    var course = r && r.ok && r.courses && r.courses[ou];
    if (!course || course.error) { fail(course ? 'Brightspace refused this course\'s content (' + course.error + ').' : failText(r)); return; }

    var plan = FX().planImport(course, map.files && map.files[k], cls);
    var creating = plan.groups.filter(function (g) { return !g.modId; });
    var modName = function (id) {
      var m = (cls.modules || []).find(function (x) { return x.id === id; });
      return m ? m.name : '';
    };
    var rows = plan.groups.map(function (g) {
      return '<div class="d2l-row"><h4>' + esc(g.title) + '</h4>' +
        '<div class="d2l-meta" style="margin:0 0 4px">' +
        esc(g.modId ? 'Into your module ' + modName(g.modId) : 'New module') + ' · ' +
        g.files.length + ' file' + (g.files.length === 1 ? '' : 's') + '</div>' +
        '<div class="d2l-note">' + g.files.map(function (f) { return esc(f.title); }).join('<br>') + '</div></div>';
    }).join('');
    var notes = [];
    if (plan.have.length) notes.push(plan.have.length + ' already in this class (left as they are).');
    if (plan.skipped.length) notes.push('Not imported: ' + skippedText(plan.skipped) + '.');
    if (plan.count > FX().MAX_PER_RUN) {
      notes.push('The first ' + FX().MAX_PER_RUN + ' come in now and the rest on the next check (free storage limits).');
    }
    var changed = plan.changed.length
      ? '<div class="d2l-warn">' + plan.changed.length + ' file' + (plan.changed.length === 1 ? ' was' : 's were') +
        ' changed on Brightspace since you imported ' + (plan.changed.length === 1 ? 'it' : 'them') + ': ' +
        esc(plan.changed.map(function (f) { return f.title; }).join(', ')) +
        '. Re-importing adds the new version beside the old one.</div>'
      : '';
    var body =
      '<div class="d2l-stat"><div><b>' + plan.count + '</b>new files</div>' +
      '<div><b>' + plan.groups.length + '</b>modules</div>' +
      '<div><b>' + creating.length + '</b>new modules</div></div>' +
      changed + rows +
      (notes.length ? '<p class="d2l-note" style="margin-top:10px">' + notes.map(esc).join('<br>') + '</p>' : '') +
      '<p class="d2l-note" style="margin-top:10px">Slides and Word files arrive as PDFs. Nothing is saved to your ' +
      'Downloads folder. After this, new files in this course come in by themselves.</p>';
    var foot = '<button class="d2l-btn" data-back>Back</button>' +
      (plan.changed.length ? '<button class="d2l-btn" data-reimport>Re-import changed</button>' : '') +
      '<button class="d2l-btn pri" data-import>' +
      (plan.count ? 'Import ' + Math.min(plan.count, FX().MAX_PER_RUN) + ' file' + (plan.count === 1 ? '' : 's') : 'Nothing new') +
      '</button>';
    var mm = shell(title, body, foot);
    mm.querySelector('[data-back]').onclick = function () { open(); };
    var go = function (p) { runImport(host, k, cls, p, title); };
    mm.querySelector('[data-import]').onclick = function () {
      // Nothing new still records the files already there, so later checks skip them.
      if (!plan.count) { if (plan.have.length || !(map.files && map.files[k])) saveFiles(ou, { t: haveT(plan), mods: {} }); open(); return; }
      go(plan);
    };
    var re = mm.querySelector('[data-reimport]');
    if (re) re.onclick = function () { go(FX().changedPlan(plan)); };
  }

  function haveT(plan) {
    var t = {};
    plan.have.forEach(function (f) { t[f.topicId] = f.modified || 1; });
    return t;
  }

  async function runImport(host, k, cls, plan, title) {
    var full = await cloudFull();
    if (full) {
      shell(title, '<div class="d2l-err">' + esc(full) + '</div>', '<button class="d2l-btn" data-cancel>Close</button>');
      elModal.querySelector('[data-cancel]').onclick = close;
      return;
    }
    if (_filesBusy) return;
    _filesBusy = true;
    var m = shell(title,
      '<p class="d2l-p" data-prog>Bringing files in from Brightspace…</p>' +
      '<p class="d2l-note">Slides are turned into PDFs on this PC, so this takes a while. You can close this ' +
      'and keep using StudyOS; the import carries on.</p>', '');
    var res;
    try {
      res = await FX().importCourse(importOpts(host, k, cls, plan, {
        onProgress: function (n, t) {
          var p = m.querySelector('[data-prog]');
          if (p && p.isConnected) p.textContent = 'Imported ' + n + ' of ' + t + ' files…';
        },
      }));
    } finally { _filesBusy = false; }
    var lines = [res.imported + ' file' + (res.imported === 1 ? '' : 's') + ' added to ' + cls.name + '.'];
    if (res.remaining > 0) lines.push(res.remaining + ' more come in on the next check.');
    if (res.error) lines.push('Stopped early: ' + failText(res.error));
    if (!m.isConnected) {                   // closed meanwhile: a toast instead
      if (window.showNotif) window.showNotif(res.error ? 'alert' : 'check', 'Brightspace files', lines.join(' '));
      return;
    }
    shell(title,
      '<p class="d2l-p">' + esc(lines.join(' ')) + '</p>' +
      (res.failed.length
        ? '<div class="d2l-warn">Not imported:<br>' + res.failed.map(function (f) {
            return esc(f.title) + ': ' + esc(f.error);
          }).join('<br>') + '</div>'
        : '') +
      '<p class="d2l-note">New files in this course now come in by themselves.</p>',
      '<button class="d2l-btn pri" data-cancel>Done</button>');
    elModal.querySelector('[data-cancel]').onclick = close;
  }

  /* Once a day on the PC: new files in every course imported before. */
  async function autoFiles(host) {
    if (!host || !bridgeOn() || _filesBusy || !FX() || !bridge() || !B.addFiles) return { skipped: 'not ready' };
    var last = 0;
    try { last = +localStorage.getItem(FILES_LAST_KEY) || 0; } catch (e) {}
    if (Date.now() - last < FILES_EVERY) return { skipped: 'recent' };
    var map = upgradeMap(B.getD2LMap());
    var keys = Object.keys(map.files || {}).filter(function (k) {
      return map.courses[k] && map.courses[k].enabled && map.courses[k].classId;
    });
    if (!keys.length) return { skipped: 'none' };
    _filesBusy = true;
    try {
      var r = await bridgeCall('/api/d2l/content', { host: host, ous: keys.map(function (k) { return k.slice(2); }) }, 420000);
      if (!r || !r.ok) return { error: r && r.kind };   // the deadlines check already flags a sign-out
      try { localStorage.setItem(FILES_LAST_KEY, String(Date.now())); } catch (e) {}
      if (await cloudFull()) return { skipped: 'full' };
      var budget = FX().MAX_PER_RUN, total = 0, where = [];
      for (var i = 0; i < keys.length && budget > 0; i++) {
        var k = keys[i], course = r.courses && r.courses[k.slice(2)];
        var cur = upgradeMap(B.getD2LMap());
        var cls = classFor(cur, k);
        if (!course || course.error || !cls) continue;
        var plan = FX().planImport(course, cur.files && cur.files[k], cls);
        if (!plan.count && !plan.have.length) continue;
        var res = await FX().importCourse(importOpts(host, k, cls, plan, { limit: budget }));
        budget -= res.imported + res.failed.length;
        if (res.imported) { total += res.imported; where.push(cls.name); }
        if (res.error) break;
      }
      if (total && window.showNotif) {
        window.showNotif('check', 'Brightspace files',
          total + ' new file' + (total === 1 ? '' : 's') + ' in ' + where.join(', ') + '.');
      }
      return { imported: total };
    } finally { _filesBusy = false; }
  }

  /* Entry point */
  async function open() {
    if (!enabled()) {
      await window.uiAlert('Brightspace import is not configured for this install.');
      return;
    }
    if (!bridge()) { await window.uiAlert('StudyOS is still starting up. Try again in a moment.'); return; }

    shell('Brightspace', '<p class="d2l-p">Checking your connection…</p>', '');
    var s = await ensureSession();
    if (!s.ok) { close(); return; }

    if (!s.status || !s.status.configured) { panelConnect(); return; }

    var map = upgradeMap(B.getD2LMap());
    var classes = B.getClasses() || [];
    var nameOf = function (id) {
      var c = classes.find(function (x) { return x.id === id; });
      return c ? c.name : '';
    };
    var keys = Object.keys(map.courses).filter(function (k) { return map.courses[k].enabled; });
    // Nothing matched yet: the matching screen is the only useful next step.
    if (!keys.length) {
      var probe = await api('/sync', { force: false });
      if (probe && probe.ok) { openMapping({ courses: probe.courses }); return; }
    }
    var counts = map.lastCounts || {};
    var attn = getAttention();

    var courseRows = keys.length
      ? keys.map(function (k) {
          var cfg = map.courses[k];
          var n = counts[k] || 0;
          return '<div class="d2l-row"><h4>' + esc(cfg.label || k) + '</h4>' +
            '<div class="d2l-meta" style="margin:0">' + esc(nameOf(cfg.classId) || 'No class') + ' · ' +
            n + ' deadline' + (n === 1 ? '' : 's') + '</div>' + filesLine(map, k) + '</div>';
        }).join('')
      : '<p class="d2l-p">No courses matched yet. Use <b>Match courses</b> to set them up.</p>';

    var typeRow = '<div class="d2l-seg" style="margin:4px 0 14px"><span>Import</span>' +
      TYPE_LABELS.map(function (t) {
        return '<button data-type="' + t[0] + '" aria-pressed="' + !!map.types[t[0]] + '">' + esc(t[1]) + '</button>';
      }).join('') + '</div>';

    var body =
      (attn ? '<div class="d2l-warn">' + esc(attn.msg) + '</div>' : '') +
      '<p class="d2l-p">Connected to <b>' + esc(s.status.host || 'Brightspace') + '</b>. ' +
      'Last synced: ' + esc(whenText(Math.max(map.lastSyncAt || 0, getLocalLast()))) + '.</p>' +
      typeRow +
      '<div class="d2l-seg" style="margin:0 0 16px"><span>Sync automatically</span>' +
      '<button data-auto aria-pressed="' + (map.autoSync !== false) + '">' +
      (map.autoSync !== false ? 'On' : 'Off') + '</button></div>' +
      pushRow() +
      verifyRow(map) +
      courseRows;

    var m = shell('Brightspace', body,
      '<button class="d2l-btn" data-dis>Disconnect</button>' +
      '<button class="d2l-btn" data-remap>Match courses</button>' +
      '<button class="d2l-btn pri" data-sync>Sync now</button>');

    // Type and auto-sync choices ride along with the next sync's map write;
    // toggling alone writes nothing.
    m.querySelectorAll('[data-type]').forEach(function (b) {
      b.onclick = function () {
        var t = b.getAttribute('data-type');
        map.types[t] = !map.types[t];
        b.setAttribute('aria-pressed', String(!!map.types[t]));
      };
    });
    var au = m.querySelector('[data-auto]');
    au.onclick = function () {
      map.autoSync = map.autoSync === false;
      au.setAttribute('aria-pressed', String(map.autoSync));
      au.textContent = map.autoSync ? 'On' : 'Off';
    };
    m.querySelector('[data-sync]').onclick = function () { runPreview(map); };
    var pb = m.querySelector('[data-push]');
    if (pb) pb.onclick = async function () {
      pb.disabled = true;
      var ok = window.sosEnablePush ? await window.sosEnablePush() : false;
      pb.disabled = false;
      if (!pb.isConnected) return;
      var st = m.querySelector('[data-pushstate]');
      if (st) st.textContent = PUSH_TEXT[pushState()];
      if (ok) pb.remove();
      else await window.uiAlert(PUSH_HELP[pushState()] || PUSH_HELP.off, { title: 'Notifications are off' });
    };
    var host = s.status.host;
    rememberHost(host);
    var vc = m.querySelector('[data-verify]');
    if (vc) vc.onclick = function () { checkPages(map, host); };
    var vs = m.querySelector('[data-signin]');
    if (vs) vs.onclick = function () { signIn(map, host); };
    var sl = m.querySelector('[data-savelogin]');
    if (sl) sl.onclick = function () { saveLoginForm(host); };
    var fl = m.querySelector('[data-forgetlogin]');
    if (fl) fl.onclick = function () { forgetLogin(host); };
    paintAutoLogin(m, host);
    m.querySelectorAll('[data-files]').forEach(function (b) {
      b.onclick = function () { filesPreview(host, b.getAttribute('data-files')); };
    });
    m.querySelector('[data-remap]').onclick = async function () {
      var p = await api('/sync', { force: false });
      if (p && p.ok) openMapping({ courses: p.courses });
      else await window.uiAlert((p && p.error) || 'Could not reach Brightspace.');
    };
    m.querySelector('[data-dis]').onclick = async function () {
      var ok = await window.uiConfirm(
        'Disconnect Brightspace? Your imported items stay in StudyOS — they simply stop updating.',
        { title: 'Disconnect', okLabel: 'Disconnect', danger: true });
      if (!ok) return;
      await api('/feed/clear', {});
      setToken('');
      setAttention('');
      close();
    };
  }

  window.sosD2LOpen = open;

  /* ── Automatic sync ───────────────────────────────────────────────────────
     Runs when StudyOS opens and when its tab comes back into view, at most
     once per AUTO_EVERY per device (the Worker adds its own 15-minute floor on
     the school's feed). It applies only what the preview would have applied
     without a question; anything that would need one (an expired link, a
     mass removal, a new course to match) changes nothing and marks the
     sidebar button instead. It waits for Firestore's server copy
     (fb-sos-server-seen), so it never reconciles against a stale cache.
     An unchanged result writes nothing. */
  var AUTO_EVERY = 6 * 60 * 60 * 1000;
  // Bump when reconcile's rules change what lands where (2: starts are events,
  // every due date a task), so the next open applies them without waiting.
  var RULES_V = 2;
  var LAST_KEY = 'sos_d2l_last';
  var ATTN_KEY = 'sos_d2l_attn';
  var _autoBusy = false;

  function getLocalLast() { try { return +localStorage.getItem(LAST_KEY) || 0; } catch (e) { return 0; } }
  function setLocalLast(ms) { try { localStorage.setItem(LAST_KEY, String(ms)); } catch (e) {} }

  function getAttention() {
    try { var a = JSON.parse(localStorage.getItem(ATTN_KEY) || 'null'); return a && a.msg ? a : null; }
    catch (e) { return null; }
  }
  function setAttention(msg) {
    try { msg ? localStorage.setItem(ATTN_KEY, JSON.stringify({ msg: msg, at: Date.now() })) : localStorage.removeItem(ATTN_KEY); }
    catch (e) {}
    paintButton();
  }

  function serverSeen() { return !window._fbSosServerSeen || !!window._fbSosServerSeen(); }

  /* The bridge answers only on the PC it runs on (tools/sos-browser, the same
     one StudyOS's AI uses); anywhere else the course pages check is skipped and
     the last check, kept in the synced map, still applies. */
  var BRIDGE = String(((CFG.ai || {}).baseUrl) || '').replace(/\/+$/, '');
  var VERIFY_EVERY = 24 * 60 * 60 * 1000;
  var LOGIN_BAD_MSG = 'Your saved D2L password was rejected. Open Brightspace and choose Save sign-in.';
  var SIGNIN_MSG = 'Brightspace is signed out in StudyOS\'s helper on this PC. ' +
    'Open Brightspace and choose Sign in to D2L.';

  function bridgeOn() { return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BRIDGE); }
  function within(ms) {
    return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
  }

  async function bridgeCall(path, body, ms) {
    if (!bridgeOn()) return { ok: false, kind: 'no_bridge' };
    try {
      var h = await fetch(BRIDGE + '/health', { signal: within(2500) });
      if (!h.ok) return { ok: false, kind: 'no_bridge' };
    } catch (e) { return { ok: false, kind: 'no_bridge' }; }
    try {
      var r = await fetch(BRIDGE + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: within(ms),
      });
      return await r.json();
    } catch (e) { return { ok: false, kind: 'bridge_error', error: String((e && e.message) || e) }; }
  }

  function mappedOus(map) {
    return Object.keys(map.courses).filter(function (k) {
      return /^ou\d+$/.test(k) && map.courses[k].enabled && map.courses[k].classId;
    }).map(function (k) { return k.slice(2); });
  }

  /* Reads the course pages through the bridge when a day has passed (or when
     asked), into map.verify. Returns 'updated', 'signin' or ''. */
  async function refreshVerify(map, host, force) {
    if (!host || !bridgeOn()) return '';
    if (!force && Date.now() - ((map.verify && map.verify.checkedAt) || 0) < VERIFY_EVERY) return '';
    var ous = mappedOus(map);
    if (!ous.length) return '';
    var r = await bridgeCall('/api/d2l/verify', { host: host, ous: ous, force: !!force }, 420000);
    if (r && r.ok) {
      map.verify = {
        at: r.at, checkedAt: Date.now(), ous: ous, errors: r.errors || {},
        items: (r.items || []).slice(0, 400).map(function (i) {
          return { ou: String(i.ou), tool: i.tool, id: i.id, title: String(i.title || '').slice(0, 120), due: i.due };
        }),
      };
      return 'updated';
    }
    return r && r.kind === 'login_bad' ? 'login_bad' : r && r.kind === 'signin_needed' ? 'signin' : '';
  }

  async function autoSync(opts) {
    var force = !!(opts && opts.force);
    if (_autoBusy || !enabled() || !bridge() || !B.getD2LMap || !serverSeen()) return { skipped: 'not ready' };
    if (!getToken()) return { skipped: 'no session' };   // never connected on this device
    var map = upgradeMap(B.getD2LMap());
    if (map.autoSync === false && !force) return { skipped: 'off' };
    // A map synced under older import rules is due now, whatever the clock says.
    var rulesChanged = (map.rulesV || 1) < RULES_V;
    if (!force && !rulesChanged && Date.now() - Math.max(map.lastSyncAt || 0, getLocalLast()) < AUTO_EVERY) return { skipped: 'recent' };

    _autoBusy = true;
    var filesHost = '';
    try {
      var p = await api('/sync', { force: false });
      if (!p || !p.ok) {
        if (!getToken()) setAttention('Brightspace is signed out on this device. Open it to unlock.');
        return { error: (p && p.error) || 'no response' };
      }
      var fresh = (p.courses || []).filter(function (c) {
        return c.key !== '(unassigned)' && !map.courses[c.key];
      });
      var hasMapped = Object.keys(map.courses).some(function (k) {
        return map.courses[k].enabled && map.courses[k].classId;
      });
      if (!hasMapped) {
        setAttention('Brightspace found your courses. Open it to match them to your classes.');
        return { skipped: 'unmapped' };
      }

      var vNote = await refreshVerify(map, p.host, force);
      filesHost = p.host;
      rememberHost(p.host);
      var rep = reconcile(p, map);
      var err = guard(rep);
      if (err) { setAttention(err); return { blocked: err }; }
      if (rep.removed > 0 && rep.removed > rep.existingCount / 2) {
        setAttention(rep.removed + ' imported items would be removed. Open Brightspace to review before anything changes.');
        return { blocked: 'mass removal' };
      }

      var changed = rep.added + rep.updated + rep.removed;
      if (changed || vNote === 'updated' || rulesChanged) {
        commit(rep, map, []);
        if (window.showNotif && changed) {
          window.showNotif('check', 'Brightspace synced', [
            rep.added && rep.added + ' new',
            rep.updated && rep.updated + ' changed',
            rep.removed && rep.removed + ' removed',
          ].filter(Boolean).join(' · '));
        }
      } else {
        // Nothing moved: remember the check on this device only, no cloud write.
        setLocalLast(Date.now());
        setAttention('');
      }
      if (vNote === 'signin') setAttention(SIGNIN_MSG);
      if (vNote === 'login_bad') setAttention(LOGIN_BAD_MSG);
      if (fresh.length) {
        setAttention('New course in Brightspace: ' + fresh.map(function (c) { return c.label; }).join(', ') +
          '. Open it to choose its class.');
      }
      return { added: rep.added, updated: rep.updated, removed: rep.removed, applied: !!changed };
    } finally {
      _autoBusy = false;
      // Course files after the deadlines, in the background: it can take minutes.
      // Then Assignment prep (js/modules/assignment-prep.js), so the course
      // files just imported are there for it to reuse.
      if (filesHost) {
        autoFiles(filesHost).catch(function () {}).then(function () {
          if (window.sosAssignPrep && window.sosAssignPrep.auto) window.sosAssignPrep.auto({ host: filesHost }).catch(function () {});
        });
      }
    }
  }

  function kick() { setTimeout(function () { autoSync().catch(function () {}); }, 1500); }
  window.addEventListener('fb-sos-server-seen', kick, { once: true });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') kick();
  });
  // Already past the server load when this file ran (it loads late).
  if (window._fbSosServerSeen && window._fbSosServerSeen()) kick();

  // Test seam: scripts/test-d2l-client.mjs drives reconcile() directly so the
  // done-carry-over can be asserted on the rebuilt items, not just on counts.
  /* Assignment prep (js/modules/assignment-prep.js) talks to the bridge
     through these, so the PC-only rules (health first, timeouts) stay one copy. */
  var HOST_KEY = 'sos_d2l_host';
  function rememberHost(h) { try { if (h) localStorage.setItem(HOST_KEY, String(h)); } catch (e) {} }
  window.sosD2LBridge = {
    on: bridgeOn, call: bridgeCall, take: bridgeTake,
    host: function () { try { return localStorage.getItem(HOST_KEY) || ''; } catch (e) { return ''; } },
    map: function () { return bridge() && B.getD2LMap ? upgradeMap(B.getD2LMap()) : null; },
    mappedOus: function () { var m = this.map(); return m ? mappedOus(m) : []; },
    titleKey: titleKey,
  };

  window._d2lInternals = { reconcile: reconcile, guard: guard, learnDone: learnDone,
                           learnNewKeysOnly: learnNewKeysOnly, doneFor: doneFor,
                           localizeTime: localizeTime, defaultMap: defaultMap,
                           upgradeMap: upgradeMap, autoSync: autoSync, withVerify: withVerify, refreshVerify: refreshVerify,
                           getAttention: getAttention, pendingClasses: pendingClasses,
                           guessClassId: guessClassId, doneMap: _d2lDone,
                           saveFiles: saveFiles, autoFiles: autoFiles, filesPreview: filesPreview };

  // Console helper: report what a sync WOULD do, without applying anything.
  window._d2lDryRun = async function () {
    if (!bridge()) return 'bridge not ready';
    var p = await api('/sync', { force: true });
    if (!p || !p.ok) return p;
    var rep = reconcile(p, upgradeMap(B.getD2LMap()));
    return {
      added: rep.added, updated: rep.updated, unchanged: rep.unchanged, removed: rep.removed,
      incoming: rep.incomingCount, existing: rep.existingCount, byCourse: rep.byCourse,
      bytes: rep.bytes, blocked: guard(rep), term: p.term, courses: p.courses,
    };
  };

  // Hide the entry point entirely when unconfigured, rather than offering a
  // button that can only fail. A sync that needs a look marks it.
  function paintButton() {
    var b = document.getElementById('sos-d2l-btn');
    if (!b) return;
    b.style.display = enabled() ? '' : 'none';
    var a = getAttention();
    b.classList.toggle('d2l-attn', !!a);
    b.title = a ? a.msg : 'Your Brightspace deadlines, synced automatically';
    if (!document.getElementById('d2l-attn-style')) {
      var st = document.createElement('style');
      st.id = 'd2l-attn-style';
      st.textContent = '#sos-d2l-btn.d2l-attn{border-color:var(--accent,#8D769A);box-shadow:inset 0 0 0 1px var(--accent,#8D769A)}';
      document.head.appendChild(st);
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', paintButton);
  } else { paintButton(); }

  setTimeout(learnDone, 1200);
})();
