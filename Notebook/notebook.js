/* Notebook — the journals (MyJournal, Brainstorm Journal, OurJournal) as one
   program that runs inside whichever host page loads it. It has no page of its
   own. Contract: docs/Notebook/README.md. Plan: docs/Notebook/plan.md.

   LOADING. A host loads this file as a classic, SYNCHRONOUS script:
     <script src="Notebook/notebook.js?v=<stamp>"></script>
   and it writes the core engines in right behind its own tag, so they parse and
   run exactly where the host put it (index.html's app lock, NavOrder and
   profile code wrap journal functions while the page parses, so order matters).
   The DOCX editor and its stylesheet load at a second spot the host picks with
   Notebook.load('docx'), which keeps their place in the CSS cascade.

   MOUNTING. Notebook.mount({ profile, ... }) puts a side on the page: 'tony'
   is T's Notebook (the myjournal app, key tj), 'veda' is V's Notebook (the
   brainstorm app, key bj). Notebook.side(profile) gives a side's name and its
   "Editing in T's Notebook" line, for a host's own labels. Under its
   own key (index.html) an app is written in place while the page parses. Under
   any other key it is an INSTANCE: the app's own source with its key rewritten
   (tj or bj -> key, its store -> store, ...), its Firestore layer made from the
   @nb-store template in core/fb.js, mounted inline into the host's container.
   A change to either app therefore reaches every instance of that side at once.

   The ?v= stamp is a hash of this folder (tools/notebook-stamp.js). Every file
   written from here carries the same stamp, so one bump busts GitHub Pages'
   10-minute cache for all of them; tests/notebook-wiring.test.js fails when a
   host's stamp is stale. */
(function () {
'use strict';
if (window.Notebook) return;

var me = document.currentScript;
var src = (me && me.src) || '';
var BASE = src.replace(/[^\/]*$/, '');                 // .../Notebook/
var STAMP = (src.match(/[?&]v=([^&#]+)/) || [])[1] || '';

// What each group loads, in order. Stylesheets keep their cascade position.
var GROUPS = {
  core: ['core/jguard.js', 'core/viz.css', 'core/viz.js', 'core/convert.js', 'core/oj.css', 'core/oj.js', 'core/fb.js', 'core/md.js', 'core/plans.js'],
  docx: ['notebook.css', 'core/docx.js', 'core/mobile.js', 'core/typewriter.js'],
  // Apps: Notebook.mount({ app }) loads one where the host calls it.
  brainstorm: ['apps/brainstorm.css', 'apps/brainstorm.js'],
  myjournal: ['apps/myjournal.css', 'apps/myjournal.js']
};
// The key each app's source is written for. Mounting it under another key
// makes an instance (see MOUNTING above).
var NATIVE = { brainstorm: 'bj', myjournal: 'tj' };
// Notebook's two sides. A host names a side, not an app:
//   Notebook.mount({ profile: 'tony' })   T's Notebook (myjournal app, tj)
//   Notebook.mount({ profile: 'veda' })   V's Notebook (brainstorm app, bj)
// They work and are named the same way (OurJournal + MyJournal, the person's
// own); only the header, the colors and fonts, and Veda's extra templates
// differ. profile + key + store mounts an instance of that side, and every
// instance says which side it is ("Editing in T's Notebook").
var PROFILES = {
  // plans: the side's Plans document (core/plans.js). Each person's plan
  // writes go to their own side only.
  tony: { app: 'myjournal', key: 'tj', store: 'tony_journal', plans: 'tony_journal_plans', name: 'T\'s Notebook' },
  veda: { app: 'brainstorm', key: 'bj', store: 'journal', plans: 'journal_plans', name: 'V\'s Notebook' }
};
// A side's names, for anything that labels it: { profile, name, editing }.
function side(profile) {
  var p = PROFILES[profile];
  if (!p) throw new Error('Notebook.side: profile is tony or veda');
  return { profile: profile, name: p.name, editing: 'Editing in ' + p.name };
}
function resolveProfile(cfg) {
  if (!cfg) return cfg;
  // The older { app } form: the profile is the app's side.
  if (cfg.profile === undefined) { if (cfg.app === 'myjournal') cfg.profile = 'tony'; else if (cfg.app === 'brainstorm') cfg.profile = 'veda'; return cfg; }
  var p = PROFILES[cfg.profile];
  if (!p || (cfg.app && cfg.app !== p.app)) throw new Error('Notebook.mount: profile is tony or veda');
  cfg.app = p.app;
  if (!cfg.key) { cfg.key = p.key; cfg.store = cfg.store || p.store; }
  return cfg;
}
var loaded = {};

function url(f) { return BASE + f + (STAMP ? '?v=' + STAMP : ''); }

function load(group) {
  if (loaded[group]) return loaded[group];
  var files = GROUPS[group];
  if (!files) throw new Error('Notebook: no group ' + group);
  if (document.readyState === 'loading') {
    // During parsing a written tag is parsed next, so scripts run in order,
    // blocking, at this exact point in the document.
    loaded[group] = Promise.resolve();
    document.write(files.map(function (f) {
      return /\.css$/.test(f)
        ? '<link rel="stylesheet" href="' + url(f) + '">'
        : '<script src="' + url(f) + '"><\/script>';
    }).join(''));
    return loaded[group];
  }
  // A host that loads Notebook after parsing: ordered, but asynchronous. The
  // promise settles when the last script has run.
  var last = null;
  files.forEach(function (f) {
    var el;
    if (/\.css$/.test(f)) { el = document.createElement('link'); el.rel = 'stylesheet'; el.href = url(f); }
    else { el = document.createElement('script'); el.src = url(f); el.async = false; last = el; }
    document.head.appendChild(el);
  });
  loaded[group] = new Promise(function (res, rej) {
    if (!last) return res();
    last.onload = function () { res(); };
    last.onerror = function () { rej(new Error('Notebook: ' + group + ' failed to load')); };
  });
  return loaded[group];
}

// ── Instances ───────────────────────────────────────────────────────────────
function cap(k) { return k.charAt(0).toUpperCase() + k.slice(1); }

// A page's words as plain text (Notebook.page), whatever its template: every
// string in its data, markup removed. DOMParser documents are inert, so nothing
// in a page (an <img onerror>) runs while it is read.
function plainText(data) {
  var out = [];
  (function walk(v, k) {
    if (k === 'attachments' || out.length > 400) return;
    if (typeof v === 'string') {
      var t = v;
      if (/<[a-z!\/]/i.test(v) && typeof DOMParser === 'function') {
        try {
          var d = new DOMParser().parseFromString(v.replace(/<\/(p|div|li|h[1-6]|tr)>|<br\s*\/?>/gi, '$&\n'), 'text/html');
          t = (d.body && d.body.textContent) || '';
        } catch (e) { t = v.replace(/<[^>]*>/g, ' '); }
      }
      t = t.replace(/[ \t ]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
      if (t) out.push(t);
    } else if (v && typeof v === 'object') {
      Object.keys(v).forEach(function (kk) { walk(v[kk], kk); });
    }
  })(data, '');
  return out.join('\n');
}

// A tj source (MyJournal's app and sheet, and the store template every instance
// uses, Veda's side included), rewritten from tj to the instance's key. The tj
// sources name everything by prefix: ids and classes (tj-), functions and state
// (_tj, tjX, TJ_), the store (tony_journal, myjournal_ai...), the loader names
// (_fbLoadTonyJournal) and the title (MyJournal).
// tests/notebook-instance.test.js holds that nothing of tj's survives a rewrite
// to another key, and that the result still parses.
function rewrite(text, cfg) {
  var K = cfg.key;
  return text
    .split('tony_journal').join(cfg.store)
    .split('myjournal_ai').join(cfg.store + '_ai')
    .replace(/Tony(?=[A-Z])/g, cap(K))
    .replace(/(^|[^A-Z])TJ(?![a-z])/g, '$1' + K.toUpperCase())
    .replace(/(^|[^A-Za-z])tj(?![a-z])/g, '$1' + K)
    .split('MyJournal').join(cfg.title || cap(K));
}
// A bj source (Veda's app and sheet), rewritten from bj to the instance's key.
// Her loader names carry no prefix (_fbLoadJournal), so they become the names
// the store template defines (_fbLoad<Key>Journal, as MyJournal's do); her
// store literals ('journal', 'journal_img_', brainstorm_journal_v3) become the
// instance's store; her image marker (data-bjkey) becomes the template's
// (data-tjkey). Her name in the UI is not text here: the app reads cfg.title.
function rewriteBj(text, cfg) {
  var K = cfg.key, C = cap(K);
  return text
    .split('brainstorm_journal').join(cfg.store)
    .split("'journal_img_'").join("'" + cfg.store + "_img_'")
    .split("'journal'").join("'" + cfg.store + "'")
    .split('data-bjkey').join('data-tjkey')
    .split("'bjcanvas:'").join("'" + K + "canvas:'")
    .replace(/_fb(Save|Flush|Load|Resync|Delete)Journal/g, '_fb$1' + C + 'Journal')
    .replace(/_fbMigrateJournalIfNeeded/g, '_fbMigrate' + C + 'JournalIfNeeded')
    .replace(/_fbRehydratePageImages/g, '_fbRehydrate' + C + 'PageImages')
    .replace(/_fbCanSlimPageImage/g, '_fbCanSlim' + C + 'PageImage')
    .replace(/Brainstorm(?=[A-Z])/g, C)
    .replace(/(^|[^A-Z])BJ(?![a-z])/g, '$1' + K.toUpperCase())
    .replace(/(^|[^A-Za-z])bj(?![a-z])/g, '$1' + K);
}
function rewriteFor(app) { return app === 'brainstorm' ? rewriteBj : rewrite; }
// An instance runs after the host has parsed, so what the source waits for at
// load (DOMContentLoaded, index's fb-ready) is routed to the instance's own.
function rewriteApp(text, cfg) {
  var K = cfg.key;
  return rewriteFor(cfg.app)(text, cfg)
    .split("document.addEventListener('DOMContentLoaded', ").join('window.Notebook._whenReady(')
    .split("window.addEventListener('fb-ready', ").join("window.addEventListener('nb-" + K + "-fb-ready', ")
    .split('window._fbReady').join('window._nb' + cap(K) + 'FbReady');
}
// The instance's Firestore layer: core/fb.js's host bindings, the tj state and
// guards, the helpers it shares with Brainstorm's block, and tj's install block
// (everything between its @nb- markers), as one self-contained store.
function storeSource(fb, cfg) {
  // The markers are written with \n. A Windows checkout (core.autocrlf) serves
  // fb.js with \r\n, and every instance failed to mount ("fb.js marker").
  fb = String(fb).replace(/\r\n/g, '\n');
  function between(a, b, from) {
    var i = fb.indexOf(a, from || 0), j = fb.indexOf(b, i);
    if (i < 0 || j < 0) throw new Error('Notebook: fb.js marker ' + a);
    return { text: fb.slice(i + a.length, j), end: j };
  }
  var host = between("'use strict';\n", '// ── State that outlives').text;
  var st1 = between('// @nb-store {\n', '// @nb-store }');
  var sh1 = between('// @nb-shared {\n', '// @nb-shared }');
  var sh2 = between('// @nb-shared {\n', '// @nb-shared }', sh1.end);
  var st2 = between('// @nb-store {\n', '// @nb-store }', st1.end);
  var assign = between('function install(F) {\n', '\n\n').text;
  return '(function () {\n\'use strict\';\n' + host + st1.text
    + 'return {\ninstall: function (F) {\n' + assign + '\n' + sh1.text + sh2.text + st2.text + '},\n'
    + 'unsubscribe: function () { if (_tjUnsubscribe) { _tjUnsubscribe(); _tjUnsubscribe = null; } },\n'
    + 'rearm: function () { _tjServerSeen = false; },\n'
    + 'serverSeen: function () { return _tjServerSeen; }\n};\n})()';
}

// The rules of a stylesheet that are one app's (a selector naming #tj-root or a
// tj- id/class; bj for Veda's), @media blocks kept around them. notebook.css
// styles MyJournal under #tj-root; an instance needs those rules under its own
// root, and none of the unscoped rest again (the host already has them).
function tjRules(css) { return keyRules(css, 'tj'); }
function keyRules(css, nk) {
  var own = new RegExp('#' + nk + '-root|(^|[^A-Za-z])' + nk + '-');
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  var out = [], i = 0, n = css.length;
  function block(from) {          // index just past the } closing the block opened before `from`
    var d = 1, j = from;
    while (j < n && d) { if (css[j] === '{') d++; else if (css[j] === '}') d--; j++; }
    return j;
  }
  while (i < n) {
    var o = css.indexOf('{', i);
    if (o < 0) break;
    var head = css.slice(i, o).trim(), end = block(o + 1);
    if (/^@media|^@supports/.test(head)) {
      var inner = keyRules(css.slice(o + 1, end - 1), nk);
      if (inner) out.push(head + ' {\n' + inner + '\n}');
    } else if (own.test(head) && !/^@/.test(head)) {
      out.push(head + ' ' + css.slice(o, end));
    }
    i = end;
  }
  return out.join('\n');
}

function fetchText(f) {
  return fetch(url(f)).then(function (r) {
    if (!r.ok) throw new Error('Notebook: ' + f + ' ' + r.status);
    // Every rewrite and marker here is written with \n; a Windows checkout
    // (core.autocrlf) serves \r\n, which broke every instance mount.
    return r.text().then(function (t) { return t.replace(/\r\n/g, '\n'); });
  });
}
function loadScript(href) {
  return new Promise(function (res, rej) {
    var el = document.createElement('script');
    el.src = href; el.onload = function () { res(); }; el.onerror = function () { rej(new Error('Notebook: ' + href)); };
    document.head.appendChild(el);
  });
}

// What the apps borrow from a host, with a stand-in where the host has none.
function helpers() {
  var w = window, jobs = [];
  if (!w.TNI) jobs.push(loadScript(BASE + '../Shared/tni.js' + (STAMP ? '?v=' + STAMP : '')));
  if (!w.A1Drag) jobs.push(loadScript(BASE + '../Shared/dragsort.js' + (STAMP ? '?v=' + STAMP : '')));
  // Entry locks are Guardian locks. Loaded unpinned (never ?v=), like every
  // Guardian host, so a Guardian upgrade reaches instances too.
  if (!w.Guardian) jobs.push(loadScript(BASE + '../Guardian/guardian.js'));
  if (!w.uiAlert) w.uiAlert = function (m) { w.alert(String(m == null ? '' : m)); return Promise.resolve(); };
  if (!w.uiConfirm) w.uiConfirm = function (m) { return Promise.resolve(w.confirm(String(m == null ? '' : m))); };
  if (!w.uiPrompt) w.uiPrompt = function (m) { return Promise.resolve(w.prompt(String(m == null ? '' : m), '')); };
  if (!w.uiForm) w.uiForm = function (o) {
    var out = {};
    for (var i = 0; i < ((o && o.fields) || []).length; i++) {
      var f = o.fields[i], v = w.prompt(f.label || f.name, f.value || '');
      if (v === null) return Promise.resolve(null);
      out[f.name] = v;
    }
    return Promise.resolve(out);
  };
  return Promise.all(jobs);
}

// The host's Firestore: window.NotebookFirebase() -> { db, fs } (fs: the
// firebase-firestore module), as LifeHub's LifeHubFirebase.
function hostFirestore() {
  if (typeof window.NotebookFirebase !== 'function') return Promise.reject(new Error('Notebook: the host has no window.NotebookFirebase()'));
  return Promise.resolve(window.NotebookFirebase()).then(function (h) {
    if (!h || !h.db || !h.fs) throw new Error('Notebook: NotebookFirebase() gave no { db, fs }');
    if (typeof h.db === 'function' && !h.db()) throw new Error('Notebook: the host\'s Firestore is not up');
    return h;
  });
}
// The F core/fb.js expects from a host (see its header), built from { db, fs }:
// index.html passes its own helpers; another host gets these equivalents.
function hostF(h) {
  // db may be a getter: a host that re-creates its Firestore after a teardown
  // (TradeHub) hands over () => db, so every call reaches the live instance.
  var fs = h.fs, dbGet = typeof h.db === 'function' ? h.db : function () { return h.db; }, noop = function () {};
  var transient = { unavailable: 1, 'deadline-exceeded': 1, aborted: 1, internal: 1, cancelled: 1, unknown: 1 };
  function writeRetry(fn, label) {
    var attempt = 0;
    function go() {
      return Promise.resolve().then(fn).catch(function (err) {
        if (!transient[err && err.code] || attempt >= 3) throw err;
        console.warn((label || 'fb') + ': transient write error, retry ' + (attempt + 1), err.code);
        var wait = 400 * Math.pow(2, attempt++);
        return new Promise(function (r) { setTimeout(r, wait); }).then(go);
      });
    }
    return go();
  }
  var SERVER = typeof WeakSet === 'function' ? new WeakSet() : null;
  return {
    db: dbGet,
    doc: fs.doc, getDoc: fs.getDoc, getDocFromCache: fs.getDocFromCache || fs.getDoc, setDoc: fs.setDoc,
    updateDoc: fs.updateDoc, deleteDoc: fs.deleteDoc, deleteField: fs.deleteField, onSnapshot: fs.onSnapshot,
    writeRetry: writeRetry,
    upsert: function (ref, payload, label) {
      return writeRetry(function () {
        return fs.updateDoc(ref, payload).catch(function (err) {
          if (err && err.code === 'not-found') return fs.setDoc(ref, payload);
          throw err;
        });
      }, label);
    },
    byteSize: function (o) { try { return new Blob([JSON.stringify(o || {})]).size; } catch (e) { return JSON.stringify(o || {}).length; } },
    maxWriteBytes: 900000,
    a1b: noop,
    // A read the server confirmed; a cache fallback is never "server seen".
    freshGet: function (ref) {
      return (fs.getDocFromServer || fs.getDoc)(ref)
        .then(function (s) { if (SERVER && s) SERVER.add(s); return s; })
        .catch(function () { return fs.getDoc(ref).catch(function () { return null; }); });
    },
    isServerSnap: function (s) { return !!(s && SERVER && SERVER.has(s)); },
    watchStall: noop, stopStall: noop, stallRetry: {}
  };
}

// The sheets MyJournal draws on besides its own, in index.html's cascade
// order; myjournal.css goes in at TJ_AT (after Brainstorm's, before the docx
// sheet). Brainstorm's sheet holds the ribbon rule both journals share
// (.docx-toolbar's flex row, padding and gap), and notebook.css's tj rules must
// come AFTER myjournal.css or its .pt-btn color outranks the AI button's.
// Leaving a sheet out, or taking them in another order, is how Everwell's
// ribbon lost its layout (2026-10-12). tests/notebook-instance.test.js holds
// this order to index.html's.
var TJ_SHEETS = ['core/viz.css', 'core/oj.css', 'apps/brainstorm.css', 'notebook.css'];
var TJ_AT = 3;
// Veda's side the same way: brainstorm.css goes in at BJ_AT, before
// myjournal.css, as in index.html.
var BJ_SHEETS = ['core/viz.css', 'core/oj.css', 'apps/myjournal.css', 'notebook.css'];
var BJ_AT = 2;
// What an instance of each app is made from.
var SPEC = {
  myjournal: { js: 'apps/myjournal.js', css: 'apps/myjournal.css', sheets: TJ_SHEETS, at: TJ_AT },
  brainstorm: { js: 'apps/brainstorm.js', css: 'apps/brainstorm.css', sheets: BJ_SHEETS, at: BJ_AT }
};
function instanceSheet(ownCss, sheets, cfg) {
  var app = cfg.app || 'myjournal', rw = rewriteFor(app), nk = NATIVE[app];
  var parts = sheets.map(function (css) { return rw(keyRules(css, nk), cfg); });
  parts.splice(SPEC[app].at, 0, rw(ownCss, cfg));
  return hostGuard(cfg) + '\n' + parts.join('\n') + '\n' + instanceCss(cfg);
}
// A host's own element rules (Everwell's `select { width: 100% }`, a form
// padding, a font weight) would restyle Notebook's controls: index.html gives a
// bare form control only its Inter font, so MyJournal's show the browser's own
// look in Inter. all:revert + that font puts it back. :where() keeps it at element weight, and this sheet comes after
// the host's, so it beats the host's bare element rules but loses to every
// Notebook rule (each names a class or an id). Then index.html's default hover
// glow for every button in an app root (its :where(#tj-root,...) rule).
function hostGuard(cfg) {
  var R = ':where(#' + cfg.key + '-root)';
  return R + ' :is(input,select,textarea,button){all:revert;font-family:\'Inter\',system-ui,-apple-system,sans-serif;}\n'
    + R + ' :where(button,[role="button"]):hover:not([data-noglow]){box-shadow:var(--suite-glow);}\n'
    + R + ' :where(button,[role="button"]){transition:box-shadow .15s;}\n'
    + R + ' button{transition:box-shadow .15s;}';   // the same, past the revert above
}

// Instance CSS: the app inline in its container instead of over the page, and
// what the host turned off.
function instanceCss(cfg) {
  var R = '#' + cfg.key + '-root', css = [];
  var K = '#' + cfg.key;
  if (cfg.app === 'brainstorm') {
    // What index.html gives Veda's root: her purple hover glow and the accent
    // face its :root names (her body face is brainstorm.css's own). Her header
    // is index's nav (TaskHub, Gita, App Lock, profile); an instance lives
    // inside its host's own.
    css.push(R + '{--suite-glow:0 0 0 1px rgba(141,118,154,.42),0 0 10px rgba(141,118,154,.42);'
      + '--font-accent:\'Fraunces\',Georgia,serif;}');
    css.push(R + ' ' + K + '-nav-header{display:none!important;}');
  }
  // index.html gives every control on Tony's side tabular numerals (its
  // body[data-th-profile="tony"] rule), so MyJournal's buttons have them; an
  // instance of his side gets them here (Everwell's ribbon was a fraction of a
  // pixel narrower than MyJournal's without them).
  if (cfg.app === 'myjournal') css.push(R + ' :is(input,select,textarea,button){font-variant-numeric:tabular-nums;}');
  // A host's body line-height (TradeBoard's 1.55) is not the journal's: the
  // root starts from the browser's, as in index.html.
  css.push(R + '{line-height:normal;}');
  if (cfg.mode !== 'overlay') {
    css.push(R + '{position:relative!important;inset:auto!important;z-index:auto!important;'
      + 'display:flex!important;flex-direction:column;width:100%;height:100%;padding-top:0!important;}');
    // What the app pins to the VIEWPORT on a phone pins to the instance instead:
    // inside a host's transformed or offset container a fixed box peeks out at
    // the edge. (Since 2026-11-17 the list is a screen of its own and the bottom
    // bar is hidden, notebook.css "Phones and tablets"; these stay as a floor.)
    css.push('@media (max-width: 900px){' + R + ' ' + K + '-sidebar,' + R + ' ' + K + '-sidebar-backdrop{position:absolute!important;height:100%!important;}'
      + R + ' ' + K + '-bottom-bar{position:absolute!important;}}');
    // Editing on a phone (core/mobile.js sets nb-mfull): the instance takes the
    // whole window, as index.html's journals do (Tony, 2026-11-18). Every
    // ancestor drops what would make it the box a fixed element sits in (a
    // transform, a filter, containment), and the host's page stops scrolling
    // underneath. Every ancestor is also LIFTED to the root's level, not
    // flattened to z-index:auto: a fixed or sticky ancestor (Everwell's editor
    // overlay) stays a stacking context at level 0 even with auto, and the
    // host's own raised boxes (its cards, z-index 1+) painted over the editor
    // (Tony, 2026-11-18). Lifted, the whole chain sits above the host's page.
    // Under Notebook's own popups (100011+).
    var F = R + '.nb-mfull';
    css.push(F + '{position:fixed!important;inset:0!important;width:auto!important;height:auto!important;'
      + 'z-index:100000!important;padding-top:env(safe-area-inset-top,0px)!important;background:var(--bg);}');
    css.push(':has(' + F + '){transform:none!important;filter:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;'
      + 'perspective:none!important;contain:none!important;container-type:normal!important;will-change:auto!important;'
      + 'clip-path:none!important;mask:none!important;-webkit-mask:none!important;z-index:100000!important;}');
    css.push('html:has(' + F + '),body:has(' + F + '){overflow:hidden!important;}');
  }
  // features.sidebar false: the entry list, its phone drawer and the phone
  // bar's New button go, and so does the title bar's sidebar toggle (it
  // toggled nothing); the host picks the entry (Notebook.open).
  if (cfg.features && cfg.features.sidebar === false) css.push(R + ' ' + K + '-sidebar,' + R + ' ' + K + '-sidebar-backdrop,' + R + ' ' + K + '-bb-new,' + R + ' ' + K + '-fullscreen-btn{display:none!important;}');
  if (cfg.features && cfg.features.locks === false) css.push(R + ' ' + K + '-mobile-lock-btn,' + R + ' ' + K + '-btn-lock{display:none!important;}');
  if (Array.isArray(cfg.templates)) css.push(R + ' .template-card' + cfg.templates.map(function (t) { return ':not([data-template="' + t + '"])'; }).join('') + '{display:none!important;}');
  return css.join('\n');
}

// What a host may pass to mount an instance. Anything else is a typo or a
// setting Notebook doesn't have, and a host that silently loses a setting is
// how a program drifts from the others: refuse it. A new setting is added
// here, documented in docs/Notebook/README.md, and defaults so that every
// other program keeps working unchanged.
var OPTIONS = { profile: 1, app: 1, key: 1, store: 1, container: 1, mode: 1, title: 1, templates: 1, features: 1, pinned: 1, onSave: 1, onReady: 1, done: 1, sideNote: 1, folder: 1, displayDates: 1, look: 1, surface: 1 };
// A host's skin for its instance (look option, Notebook.look): lumen is TradeHub's new look (apps/lumen.css); off is
// MyJournal's own. The sheet loads only for a mount that passes look, and only applies while the root has its class.
var LOOKS = { lumen: 1, off: 1 };
function applyLook(cfg) {
  var root = document.getElementById(cfg.key + '-root');
  if (root) root.classList.toggle('nb-look-lumen', cfg.look === 'lumen');
  return !!root;
}
// How see-through an instance is (surface option, Notebook.surface; notebook.css "A see-through instance"): 'solid'
// (the default), 'clear' (the tints below), or { layer: color } over them. A color is anything CSS takes, a host's own
// variable included. Either side, any host; it works with or without look.
var SURFACES = { shell: 'rgba(38,37,44,.74)', list: 'rgba(12,11,16,.12)', bar: 'rgba(12,11,16,.24)', ribbon: 'rgba(12,11,16,.06)',
  stage: 'rgba(12,11,16,.2)', page: 'rgba(62,61,70,.6)', field: 'rgba(12,11,16,.2)', line: 'rgba(255,255,255,.08)' };
function checkSurface(v) {
  if (v == null || v === 'solid' || v === 'clear') return '';
  if (typeof v !== 'object') return 'surface is solid, clear or { layer: color }';
  var bad = Object.keys(v).filter(function (k) { return !SURFACES[k] || typeof v[k] !== 'string' || !window.CSS.supports('color', v[k]); });
  return bad.length ? 'surface has no such layer or color: ' + bad.join(', ') : '';
}
function applySurface(cfg) {
  var root = document.getElementById(cfg.key + '-root'), v = cfg.surface, on = v != null && v !== 'solid';
  if (!root) return false;
  Object.keys(SURFACES).forEach(function (k) {
    if (on) root.style.setProperty('--nb-sf-' + k, (typeof v === 'object' && v[k]) || SURFACES[k]);
    else root.style.removeProperty('--nb-sf-' + k);
  });
  root.classList.toggle('nb-surface', on);
  return true;
}
var FEATURES = { ourjournal: 1, locks: 1, sidebar: 1 };
function checkOptions(cfg) {
  // side is mount's own (Notebook.side of the profile), not a host's option.
  Object.keys(cfg).forEach(function (k) { if (!OPTIONS[k] && k !== 'side') throw new Error('Notebook.mount: unknown option ' + k); });
  Object.keys(cfg.features || {}).forEach(function (k) { if (!FEATURES[k]) throw new Error('Notebook.mount: unknown feature ' + k); });
  if (cfg.mode && cfg.mode !== 'inline' && cfg.mode !== 'overlay') throw new Error('Notebook.mount: mode is inline or overlay');
  if (cfg.look != null && !LOOKS[cfg.look]) throw new Error('Notebook.mount: look is lumen or off');
  var sf = checkSurface(cfg.surface);
  if (sf) throw new Error('Notebook.mount: ' + sf);
}

// Veda's faces, for a host that does not load them (index.html does).
var VEDA_FONTS = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600;700&family=Playfair+Display:wght@900&family=Lora:wght@400;700&family=Fraunces:opsz,wght@9..144,400..700&display=swap';
function vedaFonts() {
  if (document.querySelector('link[data-notebook-fonts]')) return;
  var l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = VEDA_FONTS; l.setAttribute('data-notebook-fonts', 'veda');
  document.head.appendChild(l);
}

// Beside an instance's page title: which side it is ("Editing in T's
// Notebook"), and the host's way out when it passes done: { label, onClick }
// (TradeHub's prompt editor: Done), in the title bar and in the phone header,
// so the host draws no bar of its own above the editor. done.note replaces
// the side line; sideNote: false leaves it out (a host that shows its own,
// Everwell). The root carries the side too: data-notebook-side="tony".
function addDone(cfg) {
  var d = cfg.done || {}, K = cfg.key, out = typeof d.onClick === 'function';
  var note = d.note !== undefined ? d.note : (cfg.sideNote === false ? '' : cfg.side.editing);
  var root = document.getElementById(K + '-root');
  if (root) { root.setAttribute('data-notebook-side', cfg.profile); root.setAttribute('aria-label', cfg.side.name); }
  if (!out && !note) return;
  [[K + '-entry-title-input', true], [K + '-mobile-title', false]].forEach(function (x) {
    var title = document.getElementById(x[0]);
    if (!title || !title.parentNode || !(out || x[1])) return;
    var wrap = document.createElement('span');
    wrap.className = 'nb-done';
    // The note gives way first when the bar is narrow (a host's own layout
    // beside the editor): it shrinks to an ellipsis, the title keeps its room.
    wrap.style.cssText = 'display:inline-flex;align-items:center;gap:10px;flex:0 1 auto;min-width:0;margin:0 6px;';
    if (x[1] && note) {
      var n = document.createElement('span');
      n.className = 'nb-done-note';
      n.title = note;
      n.style.cssText = 'font-size:11.5px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;';
      n.textContent = note;
      wrap.appendChild(n);
    }
    if (out) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'tb-btn nb-done-btn'; b.textContent = d.label || 'Done';
      b.style.flexShrink = '0';
      b.addEventListener('click', function () { d.onClick(); });
      wrap.appendChild(b);
    }
    title.parentNode.insertBefore(wrap, title.nextSibling);
  });
}

// Where an instance waits, hidden and still running, while its host has no
// place for it (detach, or a container that left the page during the mount).
function parkBox() {
  var park = document.getElementById('nb-park');
  if (!park) {
    park = document.createElement('div'); park.id = 'nb-park'; park.style.display = 'none';
    // A host's own control styler must not restyle what waits here (StudyOS's
    // wrapped the ribbon's selects while a module was closed, 2026-11-17):
    // data-native is every styler's opt-out.
    park.setAttribute('data-native', '');
    document.body.appendChild(park);
  }
  return park;
}

function instantiate(cfg) {
  var K = cfg.key, spec = SPEC[cfg.app];
  if (cfg.app === 'brainstorm') vedaFonts();
  return helpers()
    .then(function () { return load('core'); })
    .then(function () { return load('docx'); })
    .then(function () { return Promise.all([fetchText(spec.css), fetchText(spec.js), fetchText('core/fb.js')].concat(spec.sheets.map(fetchText)).concat(cfg.look != null ? [fetchText('apps/lumen.css')] : [])); })
    .then(function (t) {
      var st = document.createElement('style');
      st.setAttribute('data-notebook', K);
      var lookCss = cfg.look != null ? rewrite(t.pop(), cfg) : '';
      st.textContent = instanceSheet(t[0], t.slice(3), cfg) + (lookCss ? '\n' + lookCss : '');
      document.head.appendChild(st);
      // The app builds its markup right before its own script element, so the
      // element goes where the markup should: the host's container. The engines
      // above took a moment to arrive, and a host that re-renders (TradeHub's
      // React tabs) may have dropped that container meanwhile: a script put in
      // an element that is off the page never runs, so nothing was ever built
      // and only a reload brought the instance back. Off the page, it is built
      // set aside instead (as detach leaves it), and the host attaches it.
      var el = document.createElement('script');
      el.setAttribute('data-notebook', K);
      el.text = rewriteApp(t[1], cfg) + '\n//# sourceURL=' + BASE + spec.js + '#' + K;
      var box = cfg.container || document.body;
      (document.contains(box) ? box : parkBox()).appendChild(el);
      var store = (0, eval)(rewrite(storeSource(t[2], cfg), cfg) + '\n//# sourceURL=' + BASE + 'core/fb.js#' + K);
      return hostFirestore().then(function (h) {
        window.Notebook.fb.addStore(K, store, hostF(h));
        window['_nb' + cap(K) + 'FbReady'] = true;
        window.dispatchEvent(new Event('nb-' + K + '-fb-ready'));
        return window.Notebook.mounts[K];
      });
    });
}

function ctl(N, key, cmd, arg) {
  var cfg = N.mounts[key];
  if (!cfg) return Promise.reject(new Error('Notebook.' + cmd + ': nothing mounted as ' + key));
  return Promise.resolve(cfg._ready).then(function () {
    var f = window['_' + key + 'Control'];
    if (typeof f !== 'function') throw new Error('Notebook.' + cmd + ': ' + key + ' cannot do that');
    return f(cmd, arg);
  });
}
window.Notebook = {
  version: STAMP,
  base: BASE,
  load: load,
  // A host mounts a side: { profile: 'tony' } is T's Notebook, { profile:
  // 'veda' } V's Notebook (PROFILES above; the older { app, key, store } form
  // still works) and, for an instance, adds key + store and:
  //   container   the element it lives in (mode 'inline', the default for an
  //               instance); title (the app's name in its UI);
  //   features    { ourjournal, locks, sidebar } (an instance: ourjournal and
  //               locks off unless set, sidebar on unless set to false);
  //   templates   the template cards to offer, e.g. ['page'];
  //   pinned      [{ id, title, html }] pages always first, never trashed;
  //   onSave(entry), onReady()   hooks;
  //   done        { label, onClick, note } a Done button beside the title;
  //   sideNote    false: no "Editing in T's Notebook" beside the title.
  //   displayDates { day(ms), time(ms) } optional display functions for this instance.
  //   folder      the folder on screen (see Notebook.folder); null: every page.
  // key is the DOM/CSS/localStorage prefix (bj, tj, pb, ...), store its
  // Firestore document under dashboards/. Returns a promise of the config.
  mounts: {},
  profiles: PROFILES,
  side: side,
  displayDate: function (key, kind, ms) {
    var cfg = this.mounts[key], format = cfg && cfg.displayDates && cfg.displayDates[kind];
    return typeof format === 'function' ? format(ms) : '';
  },
  mount: function (cfg) {
    cfg = resolveProfile(cfg);
    if (!cfg || !GROUPS[cfg.app] || !NATIVE[cfg.app] || !cfg.key || !/^[a-z]{2,8}$/.test(cfg.key)) throw new Error('Notebook.mount: bad config');
    cfg.side = side(cfg.profile);
    if (this.mounts[cfg.key]) return this.mounts[cfg.key]._ready;
    if (NATIVE[cfg.app] === cfg.key) {
      this.mounts[cfg.key] = cfg; load(cfg.app);
      try {
        this._whenReady(function () {
          var root = document.getElementById(cfg.key + '-root');
          if (root) { root.setAttribute('data-notebook-side', cfg.profile); root.setAttribute('aria-label', cfg.side.name); }
          if (window.NotebookMobile) window.NotebookMobile.wire(cfg.key);
        });
      } catch (e) {}
      return (cfg._ready = Promise.resolve(cfg));
    }
    if (!cfg.store || !/^[a-z0-9_]+$/.test(cfg.store) || cfg.store === 'tony_journal' || cfg.store === 'journal') throw new Error('Notebook.mount: an instance needs its own store');
    checkOptions(cfg);
    // Menus and dialogs are appended to <body> and read its side to wear the
    // right colors. A host that does not mark one (TradeHub) showed Tony's
    // dialogs in the default saturated blue; notebook.css honours this only
    // while the host sets no data-th-profile of its own.
    try { if (document.body && !document.body.hasAttribute('data-nb-side')) document.body.setAttribute('data-nb-side', cfg.profile); } catch (e) {}
    this.mounts[cfg.key] = cfg;
    cfg.mode = cfg.mode || 'inline';
    // Always an array, and the app keeps this one, so Notebook.pin reaches it.
    cfg.pinned = Array.isArray(cfg.pinned) ? cfg.pinned : [];
    cfg.features = Object.assign({ ourjournal: false, locks: false, sidebar: true }, cfg.features || {});
    // A mount that failed (offline, a file that never arrived) leaves nothing
    // behind, so the host's retry starts clean. It used to stay recorded with
    // its failed promise, and every later mount() got that same failure back
    // until the page was reloaded.
    var self = this;
    return (cfg._ready = instantiate(cfg).then(function (r) { addDone(cfg); applyLook(cfg); applySurface(cfg); if (window.NotebookMobile) window.NotebookMobile.wire(cfg.key); return r; }, function (e) {
      if (self.mounts[cfg.key] === cfg) delete self.mounts[cfg.key];
      [].forEach.call(document.querySelectorAll('[data-notebook="' + cfg.key + '"]'), function (n) { n.remove(); });
      var root = document.getElementById(cfg.key + '-root');
      if (root) root.remove();
      throw e;
    }));
  },
  // Move a mounted instance into `container` (a host that re-renders its own
  // markup, e.g. TradeHub's React tab), or set it aside, hidden and still
  // running, while the host's spot for it is gone. Both return false when
  // nothing is mounted under `key` yet. A host never moves `#<key>-root` itself.
  // Switch an instance's look (lumen or off) while it runs, e.g. when the host's own look changes. Only a mount that
  // passed look has the lumen sheet; false when nothing is mounted under key.
  look: function (key, value) {
    var cfg = this.mounts[key];
    if (!cfg || !LOOKS[value]) return false;
    cfg.look = value;
    return applyLook(cfg);
  },
  // How see-through it is, changed while it runs: 'solid', 'clear' or { layer: color }. False when nothing is mounted
  // under key or the value is not one of those.
  surface: function (key, value) {
    var cfg = this.mounts[key];
    if (!cfg || value == null || checkSurface(value)) return false;
    cfg.surface = value;
    return applySurface(cfg);
  },
  attach: function (key, container) {
    var root = document.getElementById(key + '-root');
    if (!root || !this.mounts[key] || !container) return false;
    if (root.parentNode !== container) container.appendChild(root);
    return true;
  },
  detach: function (key) {
    var root = document.getElementById(key + '-root');
    if (!root || !this.mounts[key]) return false;
    var park = parkBox();
    if (root.parentNode !== park) park.appendChild(root);
    return true;
  },
  // Close the phone drawer (the entry list) of the app mounted under `key`, or
  // of every mounted app when no key is given. A host with its own drawer calls
  // it when that one opens, and listens for window 'notebook-drawer'
  // ({ key, open }) to close its own when a Notebook drawer opens. Returns how
  // many apps it asked.
  closeDrawer: function (key) {
    var keys = key ? [key] : Object.keys(this.mounts), n = 0;
    keys.forEach(function (k) {
      // On a phone (core/mobile.js, nb-shell) the list is a screen of its own,
      // not a drawer over the page: "closing" it opened an entry when TradeHub's
      // menu opened (Tony, 2026-11-18). The host's drawer simply covers it.
      var root = document.getElementById(k + '-root');
      if (root && root.classList.contains('nb-shell')) return;
      var f = window['_' + k + 'SetDrawer'];
      if (typeof f === 'function') { try { f(false); n++; } catch (e) {} }
    });
    return n;
  },
  // Open entry `id` in the app mounted under `key`, as a click on its row
  // would; opts.edit true/false switches edit/view mode. Waits for the mount
  // and for the entry to load. Resolves true once it is open, false if the
  // entry never turns up.
  open: function (key, id, opts) {
    var cfg = this.mounts[key];
    if (!cfg) return Promise.reject(new Error('Notebook.open: nothing mounted as ' + key));
    return Promise.resolve(cfg._ready).then(function () {
      var f = window['_' + key + 'OpenEntry'];
      if (typeof f !== 'function') throw new Error('Notebook.open: ' + key + ' cannot open entries');
      return f(id, opts);
    });
  },
  // Show folder `id` in the app mounted under `key` (null: every page). A
  // host that files its pages in groups (StudyOS: one per Notes module) keeps
  // one instance and switches its folder: the list, its search and tags, the
  // Trash and New Entry then work inside that folder, and a new page is made
  // in it (entry.folder). The page being edited is saved first. Resolves true
  // once the folder is on screen. Before the mount has finished it is the
  // folder the app opens on.
  folder: function (key, id) {
    var cfg = this.mounts[key];
    if (!cfg) return Promise.reject(new Error('Notebook.folder: nothing mounted as ' + key));
    var f = id == null || id === '' ? null : String(id);
    cfg.folder = f;
    return Promise.resolve(cfg._ready).then(function () {
      var set = window['_' + key + 'SetFolder'];
      if (typeof set !== 'function') throw new Error('Notebook.folder: ' + key + ' has no folders');
      // A later call has already set another folder: that one wins.
      if (cfg.folder !== f) return false;
      return set(f);
    });
  },
  // Write one page of the host's own into the instance under `key` (StudyOS's
  // AI-generated notes): { id, title, data: { html }, tags, folder, host } where
  // `host` is the host's own data for the page (kept on it, read back through
  // cfg.entries()). A new id makes the page; an id the store has takes what is
  // given as an edit would, saved and synced by Notebook. Resolves the page as
  // stored, or null when refused (a pinned page, one that is not a plain page).
  putPage: function (key, page) {
    var cfg = this.mounts[key];
    if (!cfg) return Promise.reject(new Error('Notebook.putPage: nothing mounted as ' + key));
    return Promise.resolve(cfg._ready).then(function () {
      var f = window['_' + key + 'PutEntry'];
      if (typeof f !== 'function') throw new Error('Notebook.putPage: ' + key + ' cannot take pages');
      return f(page);
    });
  },
  // Read the pages of the instance under `key` (a host that answers questions
  // about them: Neo). Resolves [{ id, title, template, folder, tags, created,
  // updated, pinned, locked }], Trash left out. `locked`: the page has its own
  // lock and is not open in this session.
  pages: function (key) {
    var cfg = this.mounts[key];
    if (!cfg) return Promise.reject(new Error('Notebook.pages: nothing mounted as ' + key));
    return Promise.resolve(cfg._ready).then(function () {
      var f = window['_' + key + 'Pages'];
      if (typeof f !== 'function') throw new Error('Notebook.pages: ' + key + ' cannot list pages');
      return f() || [];
    });
  },
  // One page: what pages() gives, plus `html` and `text` (its words, as plain
  // text, for any template). A locked page comes without them. null: no such page.
  page: function (key, id) {
    var cfg = this.mounts[key];
    if (!cfg) return Promise.reject(new Error('Notebook.page: nothing mounted as ' + key));
    return Promise.resolve(cfg._ready).then(function () {
      var f = window['_' + key + 'GetPage'];
      if (typeof f !== 'function') throw new Error('Notebook.page: ' + key + ' cannot read pages');
      var p = f(id);
      if (!p) return null;
      var data = p.data; delete p.data;
      if (!p.locked && data) { p.html = typeof data.html === 'string' ? data.html : ''; p.text = plainText(data); }
      return p;
    });
  },
  // Outside control of the instance under `key` (TradeHub's Iris): search(text) fills the
  // list's search box (resolves how many pages there are), mode('edit' | 'view') switches the
  // open page, exportPdf() does Export PDF on it, openTrash() opens the Trash to look (restore
  // and delete stay with the person at the screen), current() → { id, title, mode, search }.
  search: function (key, text) { return ctl(this, key, 'search', text); },
  mode: function (key, m) { return ctl(this, key, 'mode', m === 'edit' || m === true); },
  exportPdf: function (key) { return ctl(this, key, 'pdf'); },
  openTrash: function (key) { return ctl(this, key, 'trash'); },
  current: function (key) { return ctl(this, key, 'current'); },
  // Move a host's old pages into the instance under `key`, once: pages are
  // entries in Notebook's shape ({ id, title, created, updated, tags, folder,
  // data: { html } }, template 'page' by default). Only pages the store lacks
  // go in (an id it has is never overwritten); their images move out to their
  // own documents as on any save; `tag` is recorded in the store with them, so
  // a second call (this device or another) resolves 'already'. Resolves
  // { added, kept, failed } (a page in failed leaves the tag unrecorded, so
  // the next call retries it). Needs the server: it rejects offline, and the
  // host keeps its old copy as the backup either way.
  importPages: function (key, pages, tag) {
    var cfg = this.mounts[key];
    if (!cfg) return Promise.reject(new Error('Notebook.importPages: nothing mounted as ' + key));
    if (tag != null && !/^[A-Za-z0-9_-]{1,64}$/.test(String(tag))) return Promise.reject(new Error('Notebook.importPages: bad tag'));
    return Promise.resolve(cfg._ready).then(function () {
      var f = window['_fbImport' + cap(key) + 'Journal'];
      if (typeof f !== 'function') throw new Error('Notebook.importPages: ' + key + ' cannot import');
      return f(Array.isArray(pages) ? pages : [], tag == null ? null : String(tag));
    });
  },
  // Add a pinned page ({ id, title, html }) to an instance after it mounted:
  // for a host that keeps its own list and adds to it (TradeHub's prompts).
  // A pinned page the store lacks is made the moment Notebook.open asks for
  // it, seeded with `html`. An id already pinned keeps its place and seed.
  // Returns false when nothing is mounted under `key`.
  pin: function (key, page) {
    var cfg = this.mounts[key];
    if (!cfg || !Array.isArray(cfg.pinned) || !page || !page.id) return false;
    if (!cfg.pinned.some(function (p) { return p.id === page.id; })) cfg.pinned.push({ id: page.id, title: page.title || '', html: page.html || '' });
    return true;
  },
  // Run fn once the document has parsed (now, for an instance mounted later).
  _whenReady: function (fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else setTimeout(fn, 0);
  },
  _rewrite: rewrite,
  _plainText: plainText,
  _rewriteApp: rewriteApp,
  _storeSource: storeSource,
  _tjRules: tjRules,
  _instanceSheet: instanceSheet,
  _tjSheets: TJ_SHEETS,
  _tjAt: TJ_AT,
  _rewriteBj: rewriteBj,
  _keyRules: keyRules,
  _spec: SPEC,
  // DOCX editor config per app key (tj, bj, ...). core/docx.js reads this
  // object as its APPS registry; an app registered after the editor has
  // initialized is initialized on arrival.
  docxApps: {},
  // Persist every mounted journal's pending edit right now (the host's
  // pagehide / hidden-tab safety net calls this). Mount order: bj, then tj.
  flushAll: function () {
    Object.keys(this.mounts).forEach(function (key) {
      try { var f = window['_' + key + 'PersistNow']; if (f) f(); } catch (e) {}
    });
  },
  registerDocx: function (app, cfg) {
    this.docxApps[app] = cfg;
    if (this._docxInitApp) this._docxInitApp(app);
  }
};

// <script ... data-lazy>: a host that only mounts an instance later (TradeHub's
// Playbook tab) skips the engines until then; the instance loads them itself.
if (!(me && me.hasAttribute && me.hasAttribute('data-lazy'))) load('core');
})();
