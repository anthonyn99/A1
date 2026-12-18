/* debriefruns.js — a TaskHub's catalyst debriefs in Orca (Batch 17, A1-Priv docs/TradeHub/analysis-refine.md).
 *
 * catdebrief.js has the rules (which run belongs to which card); this file talks to Orca for a TaskHub: it starts a
 * debrief, knows which cards are being debriefed and which are ready, and says when that changes. The debrief itself
 * is read in TradeHub, so a whole run is never fetched here.
 *
 *   A1DebriefRuns.create({ key, onChange }) →
 *     rows                      Orca's debrief runs of the last week, without their answers
 *     start(events, profile, macroET) → Promise<run>; rejects with words fit to show
 *     need()                    a card that can have a debrief is on screen: read the list (see usage)
 *     due(ms)                   one look when an automatic debrief should be there, one more ten minutes later
 *     isStarting(events)        its ▶ was pressed and Orca has not answered yet
 *     close()
 *
 * Usage (rulebook 20): one list read when first needed, kept on the device and read again at most every five minutes
 * when the tab comes back. While a debrief runs, the list is looked at 45 s after it began, then every 15 s, only
 * with the tab on screen; once a minute for one that stands still. Nothing is asked otherwise.
 *
 * Plain ES5-ish script, no build step, one global. tests/debriefruns.test.js runs it in a sandbox. */
(function (root) {
  'use strict';
  var BASE = 'https://orca.vedapatel05.workers.dev/v1';
  var LS = 'a1_debrief_runs', GAP = 5 * 60000, FIRST = 45000, STEP = 15000, SLOW = 60000, STALLED = 25 * 60000, LATER = 10 * 60000, MAX = 40;
  var SHORT = ['id', 'title', 'tag', 'status', 'created_at', 'updated_at', 'ended_at', 'error'];

  function create(opts) {
    var key = opts.key, onChange = opts.onChange || function () {}, base = opts.base || BASE;
    var fetchFn = opts.fetch || function () { return root.fetch.apply(root, arguments); };
    var now = opts.now || function () { return Date.now(); };
    var doc = opts.doc || root.document || null;
    var rows = [], readAt = 0, looking = null, pollT = 0, dueT = 0, dueFor = 0, starting = {}, refused = '', wanted = false, closed = false;
    try { var kept = JSON.parse(root.localStorage.getItem(LS) || 'null'); if (kept && Array.isArray(kept.rows)) { rows = kept.rows; readAt = +kept.at || 0; } } catch (e) {}

    function hidden() { return !!(doc && doc.hidden); }
    function emit() { if (!closed) try { onChange(api); } catch (e) {} }
    function short(r) { var o = {}; SHORT.forEach(function (k) { if (r[k] != null) o[k] = r[k]; }); return o; }
    function keep() { try { root.localStorage.setItem(LS, JSON.stringify({ at: readAt, rows: rows })); } catch (e) {} }
    function live() { return rows.filter(function (r) { return r.status === 'running'; }); }

    function call(path, init) {
      return Promise.resolve(key()).then(function (k) {
        if (!k) throw new Error('No Orca key was found on this device. Open Shruti once, or paste the key in TradeHub.');
        if (k === refused) throw new Error('Orca refused this key.');
        init = init || {};
        init.headers = { Authorization: 'Bearer ' + k };
        if (init.body) init.headers['Content-Type'] = 'application/json';
        return fetchFn(base + '/deliberations' + path, init).then(function (res) {
          return res.json().catch(function () { return null; }).then(function (data) {
            if (res.ok && data) return data;
            var err = (data && data.error) || {};
            if (res.status === 401) { refused = k; throw new Error('Orca refused this key.'); }
            throw new Error(err.kind === 'pc_offline' ? 'Orca on your PC is not answering. Wake the PC, then try again.' : err.message || 'Orca answered ' + res.status + '.');
          });
        }, function () { var e = new Error('Orca could not be reached. Check your connection.'); e.network = true; throw e; });
      });
    }

    function schedule() {
      clearTimeout(pollT); pollT = 0;
      var l = live();
      if (closed || !l.length || hidden()) return;
      var t = now(), wait = SLOW;
      l.forEach(function (r) {
        var began = Date.parse(r.created_at) || t, said = Date.parse(r.updated_at) || began;
        if (t - Math.max(said, began) > STALLED) return;
        wait = Math.min(wait, t - began < FIRST ? Math.max(FIRST - (t - began), 1000) : STEP);
      });
      pollT = setTimeout(look, wait);
    }
    function look() {
      if (looking) return looking;
      clearTimeout(pollT); pollT = 0;
      looking = call('?kind=debrief&limit=' + MAX).then(function (d) {
        var next = (d.deliberations || []).map(short);
        readAt = now();
        var same = JSON.stringify(next) === JSON.stringify(rows);
        rows = api.rows = next;
        keep();
        if (!same) emit();
      }, function (e) { if (!e.network) readAt = now(); }).then(function () { looking = null; schedule(); });
      return looking;
    }
    function onVisible() {
      if (hidden()) { clearTimeout(pollT); pollT = 0; return; }
      if (live().length || (wanted && now() - readAt > GAP)) look();
    }
    if (doc) doc.addEventListener('visibilitychange', onVisible);

    var api = {
      rows: rows,
      look: look,
      need: function () { if (wanted) return; wanted = true; if (hidden()) return; if (now() - readAt > GAP || live().length) look(); },
      due: function (at) {
        if (closed || !at || at === dueFor) return;
        dueFor = at; clearTimeout(dueT);
        var there = function () { return rows.some(function (r) { return (Date.parse(r.created_at) || 0) >= at - 60000; }); };
        var arm = function (t, then) { dueT = setTimeout(then, Math.min(Math.max(t - now(), 0), 2147000000)); };
        arm(at, function () {
          if (now() < at - 1000) { dueFor = 0; api.due(at); return; }
          if (hidden()) return;   // coming back looks by itself
          look().then(function () { if (!there() && !closed) arm(now() + LATER, function () { if (!hidden() && !there()) look(); }); });
        });
      },
      isStarting: function (events) { return !!starting[root.A1Debrief.tag(events)]; },
      start: function (events, profile, macroET) {
        var D = root.A1Debrief, tag = D.tag(events);
        if (!tag) return Promise.reject(new Error('There is nothing to debrief.'));
        if (starting[tag]) return starting[tag];
        var units = D.config()[profile].units;
        var body = { prompt: D.prompt(events, D.config(), macroET), kind: 'debrief', title: D.title(events), tag: tag, join: true,
          client_id: 'tk-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) };
        if (units.length) body.units = units;
        var post = function () { return call('', { method: 'POST', body: JSON.stringify(body) }); };
        refused = '';
        var p = post().catch(function (e) { if (!e.network) throw e; return post(); })   // the same client_id: never a second run
          .then(function (r) {
            var one = short(r.run && !r.id ? r.run : r);
            rows = api.rows = [one].concat(rows.filter(function (x) { return x.id !== one.id; })).slice(0, MAX);
            keep(); schedule();
            return one;
          });
        starting[tag] = p;
        var end = function () { delete starting[tag]; emit(); };
        p.then(end, end);
        emit();
        return p;
      },
      close: function () { closed = true; clearTimeout(pollT); clearTimeout(dueT); if (doc) doc.removeEventListener('visibilitychange', onVisible); }
    };
    schedule();
    return api;
  }
  root.A1DebriefRuns = { create: create, LS: LS };
})(typeof window !== 'undefined' ? window : this);
