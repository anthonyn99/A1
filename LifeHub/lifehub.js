/**
 * LifeHub — the A1 app switcher. Built once, used by every program.
 *
 * WHAT IT IS
 * A launcher (three app tiles and an accent diamond) that sits in a program's header and opens a grid of every
 * A1 app. Tap one and it opens — or, if it is already open in another tab,
 * that tab comes forward instead of a duplicate appearing. The list is data,
 * not code: names, links, icons, order and visibility are edited inside the
 * popup and live in ONE Firestore document, so a change made on the desktop
 * shows up in every program on every device.
 *
 * HOW A PROGRAM USES IT (the whole integration — see docs/LifeHub/README.md)
 *
 *   <a1-lifehub></a1-lifehub>                         ← in the header, where the icon goes
 *   <script src="LifeHub/lifehub.js" defer
 *           data-lock="guardian"></script>    ← once, before </body>
 *
 *   data-lock          CSS selector for the program's existing lock screen, or
 *                      "guardian" when the program locks with Guardian.
 *                      While that element is on screen the launcher is not
 *                      rendered at all (display:none — no empty slot).
 *   WHOSE LifeHub. There are exactly two: "LifeHub – Tony" (dashboards/
 *   lifehub) and "LifeHub – Veda" (dashboards/lifehub_veda), and the panel's
 *   title says which one is mounted. Every host names it with ONE of:
 *   data-profile       "tony" or "veda": a one-person program always mounts
 *                      that person's LifeHub (TradeHub "tony", StudyOS "veda").
 *   data-profile-attr  A program with Tony AND Veda profiles: the attribute
 *                      (on <body>, else <html>) that holds the active profile
 *                      ("tony" or "veda"). The launcher follows it live.
 *   A tag naming neither gets Tony's.
 *   data-accent        The program's accent color (default MAGI purple #c0aeea).
 *   data-additions     "off": never add the programs in ADDED_LATER / READDED to
 *                      a saved list from this host (the Vault Launcher: its own
 *                      storage would make it look like a new device).
 *   data-accent-veda   Veda's accent in a profile program (default #A892B0).
 *
 * A program whose Firebase starts lazily (MAGI) sets window.LifeHubFirebase to
 * an async function returning { db, fs } so LifeHub borrows that instance
 * instead of racing it to initializeFirestore.
 *
 * LOCAL PROGRAMS
 * An app's link can be a Windows path (C:\…\app.exe, \\server\share\…)
 * instead of a URL. A browser cannot start a program, so — exactly like
 * TaskHub's External Links (index.html _doOpen) — the click hands off to the
 * Shield desktop agent as `shieldopen:lh:<profile>:<id>`. The path itself
 * never travels in the link: the agent resolves the opaque id against the
 * map shield.html pushes it from this list (LifeHub.localLinks). Inside the
 * agent's own window the host launches it directly (configure({ openLocal })).
 * Devices that cannot launch local programs (phones, Macs) don't show those
 * tiles outside edit mode.
 *
 * WHY A CUSTOM ELEMENT
 * Half the hosts render their header with React, which rebuilds nodes as it
 * pleases. A custom element upgrades itself whenever and wherever it is
 * inserted, so a React header, a hand-written one and a future one all get the
 * same launcher with nothing to re-wire. Everything inside lives in shadow DOM:
 * no host stylesheet can bend it and none of its styles can leak out.
 *
 * MOUNTED INSIDE A PAGE
 * LifeHub.mount(element) draws the panel in the page itself instead of behind
 * a launcher: no backdrop, nothing to dismiss. The Vault Launcher extension's
 * LifeHub tab is one (docs/LifeHub/README.md, "Mounted in the page").
 *
 * FIREBASE (Spark plan — every read and write counts)
 *   • Nothing touches Firestore until the launcher is hovered, focused or
 *     tapped. A program that is opened and never used for switching costs 0.
 *   • Then ONE onSnapshot on ONE document (~2 KB) — 1 read to attach, 1 per
 *     real change after that. Unchanged data is never downloaded again.
 *   • No new Firebase app or connection: the host's modules are imported by
 *     the same URL, so the browser hands back the very same instances.
 *   • Drag, typing and toggling are local. A change becomes an OPERATION
 *     ("move these ids into this order", "rename x"); operations are batched
 *     for 350 ms and committed in a single transaction that re-applies them to
 *     whatever the server holds. That costs one read per save, and is what
 *     makes two devices editing at once merge instead of one silently erasing
 *     the other. Identical results are never written.
 *   • Tabs in the same browser share a localStorage mirror, so they update each
 *     other through the `storage` event for free.
 *   • A remote update that lands mid-drag or mid-edit is held until the
 *     gesture ends, then rebased under the local change — never mid-gesture.
 *
 * TABS
 * openTab() below is a port of index.html's _tnOpenTab (same window names,
 * same tab keys, same tabsync.js handshake), so a tab opened from TaskHub and
 * one opened from LifeHub are the SAME tab. The limits documented there apply
 * here unchanged: a tab the user opened by hand (bookmark, typed url) carries
 * no name and cannot be found by any web API; cross-origin links keep the
 * window-name pairing only.
 */
(function () {
  'use strict';
  var BOOT = document.currentScript;
  var FRESH = /[?&]lhfresh=/.test((BOOT && BOOT.src) || '');
  if (window.LifeHub || (window.__lifehubBoot && !FRESH)) return;
  window.__lifehubBoot = true;

  /* ── Always the deployed version ─────────────────────────────────────────
     GitHub Pages serves this file with max-age=600, so a plain refresh of a
     program reloads the PAGE but may run LifeHub from the HTTP cache for up to
     ten minutes after a deploy. So before running, ask the server whether this
     copy is still current: a conditional request (If-None-Match), which is a
     bodiless 304 when nothing changed — and which, when something did,
     replaces the cached copy as a side effect. If the server's text no longer
     contains this very code (main.toString()), the new version is loaded under
     a one-off URL with the same data-* attributes and this copy never runs.
     Bounded: offline, blocked or slow (> 1.5 s), the cached copy runs as
     before. Hosts that need LifeHub after load listen for `lifehub:ready`. */
  if (FRESH || !BOOT || !BOOT.src || typeof fetch !== 'function') { main(BOOT); return; }
  var started = false;
  function runCached() { if (!started) { started = true; main(BOOT); } }
  var guard = setTimeout(runCached, 1500);
  fetch(BOOT.src, { cache: 'no-cache', credentials: 'same-origin' }).then(function (r) {
    return r.ok ? r.text() : null;
  }).then(function (txt) {
    if (started) return;
    if (!txt || txt.indexOf(String(main)) !== -1) { clearTimeout(guard); runCached(); return; }
    clearTimeout(guard);
    started = true;
    var s = document.createElement('script');
    for (var i = 0; i < BOOT.attributes.length; i++) {
      var at = BOOT.attributes[i];
      if (at.name !== 'src' && at.name !== 'defer' && at.name !== 'async') s.setAttribute(at.name, at.value);
    }
    s.onerror = function () { main(BOOT); };
    s.src = BOOT.src.split('#')[0] + (BOOT.src.indexOf('?') < 0 ? '?' : '&') + 'lhfresh=' + Date.now();
    (document.body || document.head || document.documentElement).appendChild(s);
  }).catch(runCached);

  function main(SCRIPT) {
  if (window.LifeHub) return;
  function sattr(n) { return (SCRIPT && SCRIPT.getAttribute(n)) || ''; }

  var CFG = {
    lock: sattr('data-lock'),
    fixedProfile: sattr('data-profile'),
    profileAttr: sattr('data-profile-attr'),
    accent: sattr('data-accent'),
    accentVeda: sattr('data-accent-veda') || '#A892B0',
    locked: null,     // optional fn, via LifeHub.configure
    profile: null,    // optional fn, via LifeHub.configure
    additions: sattr('data-additions') !== 'off',
    openLocal: null,  // optional fn(path, app) → true if the host launched it
    openTab: null,    // optional fn(url, tabKey, app) → true if the host opened it
    openGroup: null,  // optional fn(urls) → true if the host opened them all
    here: null        // optional fn(app) → true if that app IS this window
  };

  var VERSION = '1.6.0';
  var DOC_COLL = 'dashboards';
  var FB_VER = '12.12.0';
  var FB_CONFIG = {
    apiKey: 'AIzaSyC2aKunOKj5WS8NpgZhpyMzOYecBr5t2_4',
    authDomain: 'task-dashboard-d2b53.firebaseapp.com',
    projectId: 'task-dashboard-d2b53',
    storageBucket: 'task-dashboard-d2b53.firebasestorage.app',
    messagingSenderId: '982539604706',
    appId: '1:982539604706:web:e93da1aef499fcee2044bb'
  };
  var APPCHECK_KEY = '6LeUyAstAAAAAEciRypd1i4Akq6ueFUYfXLaLaUX';
  var CLIENT = Math.random().toString(36).slice(2, 10);

  /* ── Icons ────────────────────────────────────────────────────────────────
     Each program's own favicon, verbatim from its <link rel="icon">, so the
     launcher shows exactly the mark the browser tab already shows. Referenced
     from data as "a1:<key>"; any other icon is a url or data:image. */
  var ICONS = {
    oneinbox: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><rect x='20' y='28' width='56' height='40' rx='6'/><path d='M20 33 48 54 76 33'/></g><circle cx='75' cy='27' r='9' fill='#1a1a1d'/><circle cx='75' cy='27' r='5.5' fill='#c0aeea'/></svg>",
    tradehub: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g transform='translate(2.257 3.048) scale(0.14396)'><defs><linearGradient id='fire' gradientUnits='userSpaceOnUse' x1='320' y1='102' x2='195' y2='330'><stop stop-color='#F0B3CB'/><stop offset='.30' stop-color='#F0B3CB'/><stop offset='.60' stop-color='#C0AEEA'/><stop offset='1' stop-color='#9A86C9'/></linearGradient></defs><path fill='#C0AEEA' d='M169 394L173 390 211 422 207 429Z'/><path fill='#C0AEEA' d='M317 516L417.5 400 428 410.5 486.5 347.3 473.7 344.5 507.5 332.8 496.6 364 492 352 428 422.6 417.8 412.1 324 520Z'/><path fill='#C0AEEA' d='M128 408.4C155 408 164 379 181 348C201 310 228 273 275.5 263C286 281 295 288 312 279.5V297.5Q302 297.5 291.5 306.2C278 292 251 290 229 307C210 320 198 347 186 375C171 402 148 412 128 408.4Z'/><path fill='#C0AEEA' d='M321 279C340 287 351 277 351.7 251.6C426 255 438 321 493 337.5L486 339.5C447 328 432 290 390 284C373 281 360 284 348 297C341 304 331 299 321 297.7Z'/><path fill='#1A1A1D' d='M371.5 274H378V280H371.5ZM382.5 271H389V280H382.5ZM393.5 268H400V280H393.5Z'/><path fill='#C0AEEA' d='M313.6 274H319.4L320 582.5H314.5Z'/><path fill='#C0AEEA' d='M299 557.5L314 542V582.6L299 599ZM320.5 542L335.2 553.3V598.8L320.5 582.5Z'/><path fill='#C0AEEA' d='M308.2 335.2H325.6V441.3H308.2Z'/><path fill='#F0B3CB' d='M305.2 280.5L315.6 240.5 327.6 279.6 316.5 273.6Z'/><path fill='#9A86C9' d='M185.6 362Q197 328 226 309C198 410 235 464 320 512C367 537 381 569 358 599C373 560 330 542 294 521C229 483 193 431 185.6 362Z'/><path fill='#DBD0F5' d='M226 309Q235 301 250.5 296.5C233 322 226.5 350 226.5 382C232 350 249 329 270.5 323.5C217 376 244 464 320 512C246 480 195 411 226 309Z'/><path fill='#9A86C9' opacity='.48' d='M226.5 382Q235 335 270.5 323.5C217 376 244 464 320 512Q225 461 226.5 382Z'/><path fill='#DBD0F5' d='M184 360Q211 307 250.5 296.5Q211 309 184 360Z'/><path fill='#F0B3CB' d='M329.4 25.5C350 67 344 115 308.1 168Q309 154 307.1 141.8C333 103 337 67 329.4 25.5Z'/><path fill='url(#fire)' d='M182.8 338.6Q180 256 230.7 212.4Q215.8 239 212.2 262.8C231.5 230.5 256 196 234.9 163.3C259.5 171.5 267.2 197 248 233C286 182 295 136 269.2 97.2C303.7 107 314 153 295 194.5C329 153 348.6 109 349.2 59.5C371 135 331 195 285 235Q339 201 359.5 156C350.2 209 306 231 270 250C224 274 194 309 182.8 338.6Z'/><path fill='#F0B3CB' d='M285 235Q339 201 359.5 156C350.2 209 306 231 270 250L236 271Z'/><path fill='#F0B3CB' d='M249 267Q284 245 311.5 237.5Q293 252 249 267Z'/><path fill='#C0AEEA' opacity='.57' d='M248 233L295 194.5Q272 225 238 252Z'/><path fill='#C0AEEA' opacity='.65' d='M182.8 338.6Q202 279 259 236Q205 288 182.8 338.6Z'/></g></svg>",
    mylist: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><path d='M42 32h30'/><path d='M42 48h30'/><path d='M42 64h30'/><circle cx='28' cy='32' r='3.5' fill='#c0aeea' stroke='none'/><circle cx='28' cy='48' r='3.5' fill='#c0aeea' stroke='none'/><circle cx='28' cy='64' r='3.5' fill='#c0aeea' stroke='none'/></g></svg>",
    insight: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><path d='M48 24a24 24 0 1 0 24 24H48Z'/><path d='M60 20a20 20 0 0 1 16 16H60Z'/></g></svg>",
    vault: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><rect x='22' y='42' width='52' height='34' rx='7'/><path d='M33 42v-9a15 15 0 0 1 30 0v9'/><path d='M48 55v8'/></g></svg>",
    everwell: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><path d='M48 30C38 43 38 59 48 72 58 59 58 43 48 30Z'/><path d='M48 72C34 70 24 59 22 47 36 49 44 58 48 72Z'/><path d='M48 72C62 70 72 59 74 47 60 49 52 58 48 72Z'/></g><circle cx='48' cy='19' r='5.5' fill='#dbd0f5'/></svg>",
    shield: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><path d='M48 14 22 23v24c0 17 13 28 26 35' stroke='#c0aeea'/><path d='M48 14 74 23v24c0 17-13 28-26 35' stroke='#8D769A'/><circle cx='48' cy='42' r='7' stroke='#adadb2'/><path d='M48 49v11' stroke='#adadb2'/></g></svg>",
    // The desktop agent: Shield's two-tone mark on a monitor, so the app and
    // its web page are told apart at a glance.
    'shield-desktop': "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke-width='4.5' stroke-linecap='round' stroke-linejoin='round'><rect x='16' y='20' width='64' height='44' rx='7' stroke='#adadb2'/><path d='M38 76h20M48 64v12' stroke='#adadb2'/><path d='M48 29 36 33.5v9c0 7 5.5 11.5 12 14.5' stroke='#c0aeea'/><path d='M48 29 60 33.5v9c0 7-5.5 11.5-12 14.5' stroke='#8D769A'/></g></svg>",
    riftiq: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><path d='M48 19 73 33.5v29L48 77 23 62.5v-29Z' fill='none' stroke='#c0aeea' stroke-width='4' stroke-linejoin='round'/><path d='M48 26l5 12v18H43V38Z' fill='#c0aeea'/><rect x='33' y='56' width='30' height='6' rx='3' fill='#dbd0f5'/><rect x='45' y='62' width='6' height='11' rx='3' fill='#9a86c9'/></svg>",
    magi: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='4.2'><circle cx='48' cy='35.3' r='14.5'/><circle cx='36.4' cy='54.4' r='14.5'/><circle cx='59.6' cy='54.4' r='14.5'/></g><circle cx='48' cy='47.7' r='5.4' fill='#dbd0f5'/></svg>",
    taskhub: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><path d='M26 34l7 7 12-13'/><path d='M56 36h16'/><path d='M26 58h46'/><path d='M26 72h46'/></g></svg>",
    // Wellness (Veda's), its own favicon verbatim.
    wellness: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1B1C1E'/><g fill='none' stroke='#8D769A' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><path d='M26 52c0-10 8-18 18-18s18 8 18 18'/><path d='M22 62h12l5-10 6 20 5-10h24'/></g></svg>",
    // StudyOS (Veda's), V1/StudyOS/assets/icon.svg with single quotes, on one line.
    studyos: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'><rect width='512' height='512' rx='112' fill='#26272A'/><g transform='translate(-19.4 2.2) scale(5.4)' fill='none' stroke='#B8A2C6' stroke-width='4.4' stroke-linecap='round' stroke-linejoin='round'><path d='M48 22 14 38l34 16 34-16Z'/><path d='M28 46v14c0 6 9 12 20 12s20-6 20-12V46'/><path d='M82 38v18'/></g><circle cx='423.4' cy='337' r='30' fill='#F0B3CB'/></svg>",
    // RiftLab (its own repo), its favicon, stamped by RiftLab tools/logo.mjs.
    riftlab: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g transform='translate(9.6 9.6) scale(0.8)'><path fill='#c0aeea' d='M8 48L31 13.5H45L22 48L45 82.5H31Z'/><path fill='#8f7cc4' d='M88 48L65 13.5H51L74 48L51 82.5H65Z'/><path fill='#F0B3CB' d='M48 30L60 48L48 66L36 48Z'/></g></svg>",
    // Orca (ORCA repo, app/web/templates/base.html), its favicon verbatim.
    orca: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><circle cx='48' cy='48' r='28'/><path d='M31 58C38 56 50 46 56 26C57 40 59 52 67 58Z' fill='#c0aeea' stroke='none'/><path d='M30 59H66'/><path d='M39 69H57' stroke='#dbd0f5'/></g></svg>",
    // Reserv (Veda's, RESERV repo), frontend/public/icon.svg with single quotes, on one line.
    reserv: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'><rect width='512' height='512' rx='112' fill='#26272A'/><path d='M256 104L408 256L256 408L104 256Z' fill='none' stroke='#B8A2C6' stroke-width='24' stroke-linejoin='round'/><path d='M256 196L316 256L256 316L196 256Z' fill='#8D769A'/><circle cx='412' cy='412' r='30' fill='#F0B3CB'/></svg>",
    lockdown: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><rect x='16' y='24' width='64' height='42' rx='7'/><path d='M36 78h24'/><rect x='37' y='44' width='22' height='15' rx='3' stroke='#F0B3CB'/><path d='M41 44v-4a7 7 0 0 1 14 0v4' stroke='#F0B3CB'/></g></svg>",
    shruti: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><path d='M48 40c-6-4-14-6-24-6v38c10 0 18 2 24 6 6-4 14-6 24-6V34c-10 0-18 2-24 6Z'/><path d='M48 40v38'/><path d='M41 28a10 10 0 0 1 14 0'/><path d='M35 21a19 19 0 0 1 26 0'/></g></svg>",
    link: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'><rect width='96' height='96' rx='22' fill='#1a1a1d'/><g fill='none' stroke='#c0aeea' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'><circle cx='48' cy='48' r='24'/><path d='M24 48h48'/><path d='M48 24c7 7 10 15 10 24s-3 17-10 24c-7-7-10-15-10-24s3-17 10-24z'/></g></svg>"
  };
  var ICON_KEYS = Object.keys(ICONS);
  // An icon's markup for the page. Gradient ids get a number of their own each time, so a copy in a hidden list
  // never takes the colors away from the one on screen.
  var iconSeq = 0;
  function iconSvg(k) {
    if (ICONS[k].indexOf("url(#") < 0) return ICONS[k];
    var n = 'lh' + (++iconSeq) + '-';
    return ICONS[k].replace(/ id='/g, " id='" + n).replace(/url\(#/g, 'url(#' + n);
  }

  /* ── Initial configuration ────────────────────────────────────────────────
     Seed data only — written to Firestore once, the first time the document is
     found missing, and editable from then on. Nothing in the UI reads these
     names; it reads the synced list.

     `tab` is the named-window key. The ones TaskHub already uses are kept
     identical (tradehub, warroom, vault, everwell, magi, shield_tony) so both
     launchers land on one tab per program. */
  var BASE = 'https://anthonyn99.github.io/A1/';
  // Veda's StudyOS is served from her own Cloudflare site (V1/scripts/build.mjs).
  var STUDYOS = 'https://tradeboard.vedapatel05.workers.dev/studyos/';
  // Programs that moved to the private repo's host on 2026-10-10
  // (docs/A1-Priv/a1-priv-move-plan.md).
  var PRIV = 'https://a1-priv.av1.workers.dev/';
  var SHIELD_EXE = {
    tony: 'C:\\Users\\antho\\AppData\\Local\\Shield\\shield-agent.exe',
    veda: 'C:\\Users\\vedap\\AppData\\Local\\Shield\\shield-agent.exe'
  };
  // The link the Shield tile carried before local paths existed. Lists that
  // still hold it are moved to the real path once, on first sync.
  var LEGACY_SHIELD_LINK = 'shieldopen:show';
  // OneInbox moved to the private host on 2026-10-28. Its old address is a
  // GitHub 404, so a stored tile that still holds it is moved to the new one,
  // once per sync, through the normal patch path (query and hash are kept).
  // Program pages sit at the top (A1's root, V1's top; docs/layout.md). For a
  // few hours on 2026-11-03 they were in folders, and this sync moved stored
  // tiles there; these move them (Tony's and Veda's lists alike) back to the
  // page's address. The old addresses also forward on their own (404.html).
  var MOVED_PAGES = [
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/oneinbox\.html(?=[?#]|$)/i, to: PRIV + 'oneinbox.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/(?:V1\/Wellness\/)?wellness\.html(?=[?#]|$)/i, to: BASE + 'V1/wellness.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/V1\/StudyOS\/studyos\.html(?=[?#]|$)/i, to: BASE + 'V1/studyos.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/V1\/TradeBoard\/tradeboard\.html(?=[?#]|$)/i, to: BASE + 'V1/tradeboard.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/V1\/Finance\/finance\.html(?=[?#]|$)/i, to: BASE + 'V1/finance.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/MyList\/mylist\.html(?=[?#]|$)/i, to: BASE + 'mylist.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/magi\/magi\.html(?=[?#]|$)/i, to: BASE + 'magi.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/Shield\/shield\.html(?=[?#]|$)/i, to: BASE + 'shield.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/Backup\/backup-(restore|export)\.html(?=[?#]|$)/i, to: BASE + 'backup-$1.html' },
    { from: /^https:\/\/anthonyn99\.github\.io\/A1\/Shruti\/shruti\.html(?=[?#]|$)/i, to: BASE + 'shruti.html' },
    // RiftLab has its own site and repository since 2026-12-28. It was Yun, then Practice; a tile still named either takes the new name too.
    { from: /^https:\/\/a1-priv\.av1\.workers\.dev\/(?:yun|practice|riftlab)(?:\.html)?(?=[?#]|$)/i, to: 'https://riftlab.av1.workers.dev/', oldName: /^(?:yun|practice)$/i, name: 'RiftLab' }
  ];
  var DEFAULT_APPS = [
    { id: 'oneinbox', name: 'OneInbox', url: PRIV + 'oneinbox.html', icon: 'a1:oneinbox', tab: 'oneinbox' },
    { id: 'tradehub', name: 'TradeHub', url: PRIV + 'tradehub.html', icon: 'a1:tradehub', tab: 'tradehub' },
    { id: 'mylist', name: 'MyList', url: BASE + 'mylist.html', icon: 'a1:mylist', tab: 'mylist' },
    { id: 'insight', name: 'Insight', url: PRIV + 'insight.html', icon: 'a1:insight', tab: 'insight' },
    { id: 'vault', name: 'Vault', url: PRIV + 'vault.html', icon: 'a1:vault', tab: 'vault' },
    { id: 'everwell', name: 'Everwell', url: PRIV + 'everwell.html', icon: 'a1:everwell', tab: 'everwell' },
    // The desktop agent, by its installed path (per-user NSIS install). It is
    // a local program like any other: the click goes through shieldopen:lh:…,
    // and the agent starting its own exe is a second launch, which surfaces
    // the running agent's window (lib.rs single-instance handler).
    { id: 'shield', name: 'Shield', url: SHIELD_EXE.tony, icon: 'a1:shield-desktop', tab: 'shield_app' },
    { id: 'shield_html', name: 'Shield (HTML)', url: BASE + 'shield.html', icon: 'a1:shield', tab: 'shield_tony' },
    { id: 'riftiq', name: 'RiftIQ', url: PRIV + 'riftiq.html', icon: 'a1:riftiq', tab: 'warroom' },
    { id: 'magi', name: 'MAGI', url: BASE + 'magi.html', icon: 'a1:magi', tab: 'magi' },
    { id: 'shruti', name: 'Shruti', url: BASE + 'shruti.html', icon: 'a1:shruti', tab: 'shruti' },
    { id: 'lockdown', name: 'Lockdown', url: BASE + 'lockdown.html', icon: 'a1:lockdown', tab: 'lockdown' }
  ];
  // Veda's own list: the programs that carry a Veda profile. Tab keys follow
  // TaskHub's per-profile ones (shield_veda), so both open the same tab.
  // TaskHub, StudyOS, Wellness and MAGI joined 2026-10-29 (Tony).
  var VEDA_APPS = [
    { id: 'taskhub', name: 'TaskHub', url: BASE + 'index.html', icon: 'a1:taskhub', tab: 'taskhub' },
    { id: 'studyos', name: 'StudyOS', url: STUDYOS, icon: 'a1:studyos', tab: 'studyos' },
    { id: 'mylist', name: 'MyList', url: BASE + 'mylist.html', icon: 'a1:mylist', tab: 'mylist' },
    { id: 'shield', name: 'Shield', url: SHIELD_EXE.veda, icon: 'a1:shield-desktop', tab: 'shield_app' },
    { id: 'shield_html', name: 'Shield (HTML)', url: BASE + 'shield.html', icon: 'a1:shield', tab: 'shield_veda' },
    { id: 'wellness', name: 'Wellness', url: BASE + 'V1/wellness.html', icon: 'a1:wellness', tab: 'wellness' },
    { id: 'magi', name: 'MAGI', url: BASE + 'magi.html', icon: 'a1:magi', tab: 'magi' },
    { id: 'shruti', name: 'Shruti', url: BASE + 'shruti.html', icon: 'a1:shruti', tab: 'shruti' }
  ];
  // Programs added to the defaults after the lists were first written. The
  // defaults only seed a missing document, so each of these is added to an
  // existing list once per device and profile (a marker in localStorage); a
  // tile removed afterwards stays removed on that device.
  var ADDED_LATER = ['shruti', 'lockdown'];   // lockdown is only in Tony's defaults, so only his list gets it
  // Added once more for one profile, on every device, if it is missing (a new
  // marker, so a device that already ran ADDED_LATER does it again). Tony,
  // 2026-10-22: Shruti on Veda's LifeHub.
  // 2026-10-29 (Tony): TaskHub, StudyOS, Wellness and MAGI on Veda's list, and Shruti
  // shown again (show: a tile that is there but hidden is switched back on).
  // A tile already opening the same page under another id counts as present.
  var READDED = { veda: [
    { id: 'shruti', mark: 'shruti@2' },
    { id: 'taskhub', mark: 'taskhub@1' }, { id: 'wellness', mark: 'wellness@1' },
    { id: 'magi', mark: 'magi@1' }, { id: 'shruti', mark: 'shruti@3', show: true },
    { id: 'studyos', mark: 'studyos@1' }
  ] };

  // One list per profile, each its own document and its own local mirror.
  // Tony's keeps the original names so nothing existing moves.
  var PROFILES = {
    tony: { doc: 'lifehub', ls: 'lifehub:v1', defaults: DEFAULT_APPS },
    veda: { doc: 'lifehub_veda', ls: 'lifehub:v1:veda', defaults: VEDA_APPS }
  };
  function isProfile(p) { return p === 'tony' || p === 'veda'; }
  // The panel's title names whose LifeHub is mounted.
  var TITLES = { tony: 'LifeHub \u2013 Tony', veda: 'LifeHub \u2013 Veda' };
  function lhTitle() { return TITLES[AP] || 'LifeHub'; }

  /* ── Small helpers ────────────────────────────────────────────────────── */
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function byId(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function cleanApp(a) {
    if (!a || typeof a !== 'object') return null;
    var id = String(a.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
    if (!id) return null;
    return {
      id: id,
      name: String(a.name || '').trim().slice(0, 40) || id,
      url: String(a.url || '').trim().slice(0, 2048),
      icon: String(a.icon || '').slice(0, 60000),
      tab: String(a.tab || ('lh_' + id)).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
      hidden: !!a.hidden
    };
  }
  function cleanList(list) {
    if (!Array.isArray(list)) return null;
    var seen = {}, out = [];
    list.forEach(function (a) {
      var c = cleanApp(a);
      if (c && !seen[c.id]) { seen[c.id] = 1; out.push(c); }
    });
    return out;
  }

  // Anything a page must never navigate to on the strength of synced data.
  var BAD_SCHEME = /^(javascript|data|vbscript|blob|file|about):/i;
  // A local Windows path (C:\…, C:/… or a \\server\share UNC path). MUST match
  // index.html's _isLocalPath and shield.html's isLocalPath exactly — the
  // agent only ever accepts what that same test accepts.
  function isLocalPath(u) {
    return typeof u === 'string' && !/^https?:\/\//i.test(u) && (/^[A-Za-z]:[\\/]/.test(u) || /^\\\\/.test(u));
  }
  // Only Windows can launch one (through the Shield agent). Elsewhere those
  // tiles would be dead buttons, so they are left out of the grid.
  var CAN_LOCAL = /Windows NT/i.test(navigator.userAgent || '') && !/Windows Phone/i.test(navigator.userAgent || '');
  function localKey(profile, id) { return 'lh:' + profile + ':' + id; }
  function normUrl(u) {
    u = String(u || '').trim();
    // Explorer's "Copy as path" wraps the path in quotes.
    if (/^"[^"]*"$/.test(u)) u = u.slice(1, -1).trim();
    if (!u) return '';
    // file:///C:/x.exe → C:\x.exe, the only form of file: worth keeping.
    var fm = /^file:\/\/\/([A-Za-z]:\/.*)$/i.exec(u);
    if (fm) { try { u = decodeURIComponent(fm[1]).replace(/\//g, '\\'); } catch (e) { return ''; } }
    // No control characters or characters Windows forbids in a path — they
    // could only be a mistake or an attempt to split the agent's command line.
    if (isLocalPath(u)) return /[\x00-\x1f"<>|?*]/.test(u) || /:/.test(u.slice(2)) ? '' : u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(u) && !/^[a-z]:[\\/]/i.test(u)) return BAD_SCHEME.test(u) ? '' : u;
    if (/^\/\//.test(u)) return 'https:' + u;
    if (/^[\w-]+(\.[\w-]+)+(:\d+)?([\/?#]|$)/.test(u)) return 'https://' + u;
    return '';
  }
  function isWeb(u) { return /^https?:\/\//i.test(u); }
  // Same program? Origin + path, ignoring query/hash, a trailing index.html
  // and trailing slashes — the rule index.html uses for StudyOS.
  function destKey(u) {
    try {
      var x = new URL(u, location.href);
      return (x.origin + x.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '')).toLowerCase();
    } catch (e) { return ''; }
  }
  // TradeHub is Tony's alone: Veda's LifeHub never draws it, opens it or offers its logo (Tony, 2026-12-22).
  function tonyOnly(a) { return S.profile === 'veda' && /\/tradehub(\.html?)?$/.test(destKey(normUrl(a.url))); }
  function isHere(u) { return isWeb(u) && destKey(u) === destKey(location.href); }

  /* ── Named tabs — ported from index.html's _tnOpenTab ─────────────────────
     Keep in step with that function and with tabsync.js (the destination
     side). tests/lifehub-wiring.test.js pins the shared protocol. */
  function tabName(key) { return 'a1tab_' + String(key).replace(/[^A-Za-z0-9_]/g, '_'); }
  function storeKey(key) { return tabName(key).slice(6); }
  function atDest(cur, url) {
    var c = String(cur).split('#')[0], u = String(url).split('#')[0];
    return c === u || c.indexOf(u) === 0;
  }
  function go(w, url) {
    try { w.location.replace(url); } catch (e) { try { w.location.href = url; } catch (e2) {} }
    try { w.focus(); } catch (e) {}
  }
  function claimedElsewhere(key) {
    try {
      var r = JSON.parse(localStorage.getItem('a1tab:' + key) || 'null');
      return !!(r && r.t && (Date.now() - r.t) < 20000);
    } catch (e) { return false; }
  }
  // A tab restored after a browser restart still claims this key but is
  // invisible to window.open(name). Ask it over the channel: it either comes
  // forward (we close the blank tab we hold) or retires (we use ours).
  function handOver(w, url, key, keep) {
    var bc = null;
    try { bc = new BroadcastChannel('a1tabs'); } catch (e) { bc = null; }
    if (!bc) { go(w, url); return; }
    var rid = Math.random().toString(36).slice(2);
    var settled = false, answered = false;
    var timer = setTimeout(function () { finish(false); }, 300);
    function finish(focused) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (focused || (keep && answered)) { try { w.close(); } catch (e) {} }
      else {
        if (answered) { try { bc.postMessage({ t: 'retire', k: key }); } catch (e) {} }
        go(w, url);
      }
      setTimeout(function () { try { bc.close(); } catch (e) {} }, 1500);
    }
    bc.onmessage = function (ev) {
      var d = ev && ev.data;
      if (!d || d.t !== 'claimed' || d.k !== key || d.rid !== rid) return;
      answered = true;
      if (keep) { finish(true); return; }
      // busy / not closable: retiring would lose a run or leave two tabs.
      finish(!!d.ok || !!d.busy || d.closable === false);
    };
    try { bc.postMessage({ t: 'claim', k: key, rid: rid }); } catch (e) { finish(false); }
  }
  // A destination on the other A1 origin gets its key as ?a1tab=: Brave wipes
  // window.name on a cross-site navigation, and that tab's heartbeat lives in
  // storage this page cannot read, so tabsync.js there names itself from the
  // url and runs the duplicate check on its own side. Same-origin urls stay
  // as they are (atDest compares them with the tab's address), and so does
  // any site that isn't A1 — the key would only be junk in its address.
  var A1_PAGE = /^https:\/\/(a1-priv\.av1\.workers\.dev\/|anthonyn99\.github\.io\/a1\/)/i;
  function keyed(url, key) {
    try {
      var u = new URL(url, location.href);
      if (u.origin === location.origin || !A1_PAGE.test(u.href)) return url;
      u.searchParams.set('a1tab', storeKey(key));
      return u.href;
    } catch (e) { return url; }
  }
  // `keep` (Open all): an existing tab that answers is left exactly as it is
  // — never retired — and the blank tab we hold is closed instead.
  // Must run synchronously inside the click: opening the tab is what spends
  // the user gesture. Deliberately never 'noopener' — the opener link is what
  // keeps the named tab findable (see index.html).
  function openTab(url, key, keep) {
    url = keyed(url, key);
    var name = tabName(key);
    var w = null;
    try { w = window.open('', name); } catch (e) { w = null; }
    if (!w) return null;
    var cur = null;
    try { cur = w.location.href; } catch (e) { cur = null; }
    if (cur === null) { try { w.focus(); } catch (e) {} return w; }
    if (cur !== '' && cur !== 'about:blank') {
      if (atDest(cur, url)) { try { w.focus(); } catch (e) {} } else { go(w, url); }
      return w;
    }
    var sk = storeKey(key);
    try { w.name = name; } catch (e) {}
    if (claimedElsewhere(sk)) handOver(w, url, sk, keep);
    else go(w, url);
    return w;
  }

  /* ══ Store ═════════════════════════════════════════════════════════════════
     One per profile (see PROFILES), made on first use. Each holds:
     base  — the last list the server was known to hold
     ops   — local changes not yet committed, as functions over a list
     apps  — what is shown: ops replayed on top of base

     A remote snapshot replaces base and re-derives apps, so a local change
     that has not reached the server yet is never lost under it.

     `S` is the store of the profile on screen; the UI only ever reads S.
     Everything that crosses an await takes its store explicitly, so a profile
     switch mid-save can never land one profile's list in the other's doc. */
  var stores = {};
  var S = null;
  function storeFor(p) {
    if (!stores[p]) stores[p] = makeStore(p);
    return stores[p];
  }
  // The list Reset returns to: the one Tony/Veda saved with "Set as default"
  // (kept in the same doc as `defaults`), else the built-in A1 list.
  function defsOf(st) { return st.userDef || st.defaults; }
  function makeStore(p) {
    var P = PROFILES[p];
    var st = {
      profile: p, doc: P.doc, lsKey: P.ls, defaults: P.defaults,
      base: null, apps: null, ops: [],
      busy: 0, stale: false, needSeed: false,
      inflight: false, again: false, wt: 0,
      unsub: null, subscribing: false, gen: 0, status: '',
      retryT: 0, retryN: 0, watched: false,
      userDef: null, defPending: null
    };
    var c = null;
    try { c = JSON.parse(localStorage.getItem(st.lsKey) || 'null'); } catch (e) { c = null; }
    var base = c && cleanList(c.base);
    var apps = c && cleanList(c.apps);
    st.userDef = (c && cleanList(c.ud)) || null;
    if (c && c.udPending && st.userDef) st.defPending = clone(st.userDef);
    st.base = base || clone(defsOf(st));
    st.apps = apps || clone(st.base);
    // Edits made while offline that never reached the server survive a reload
    // as one operation holding only what changed, so another device's edits
    // made meanwhile are kept.
    if (c && c.pending && apps && !same(apps, st.base)) st.ops = [diffOp(st.base, apps)];
    return st;
  }

  function saveCache(st) {
    try {
      localStorage.setItem(st.lsKey, JSON.stringify({ base: st.base, apps: st.apps, pending: st.ops.length > 0, ud: st.userDef, udPending: !!st.defPending }));
    } catch (e) {}
  }

  function replay(ops, list) {
    return ops.reduce(function (acc, op) { return cleanList(op(clone(acc))) || acc; }, list);
  }
  function setApps(st, next) {
    if (same(next, st.apps)) return;
    st.apps = next;
    saveCache(st);
    if (st === S) render();
    notifySubs(st);
  }
  // Hosts that draw the list themselves (LifeHub.watch, TaskHub's header
  // buttons) hear about every change to what is shown, and whether the list
  // has been confirmed by the server yet (`synced`).
  function notifySubs(st) {
    if (!st.subs || !st.subs.length) return;
    var meta = { synced: !!st.synced };
    st.subs.slice().forEach(function (cb) { try { cb(clone(st.apps), meta); } catch (e) {} });
  }
  function refreshFromBase(st) {
    st.stale = false;
    setApps(st, replay(st.ops, st.base));
    saveCache(st);
  }
  function receiveBase(st, list) {
    st.base = list;
    notifyLocal();
    if (st.busy) { st.stale = true; saveCache(st); return; }
    refreshFromBase(st);
  }
  function beginBusy() { S.busy++; }
  function endBusy() {
    S.busy = Math.max(0, S.busy - 1);
    if (!S.busy && S.stale) refreshFromBase(S);
  }
  function commit(st, op) {
    if (st.stale) refreshFromBase(st);
    st.ops.push(op);
    setApps(st, replay([op], st.apps));
    saveCache(st);
    scheduleWrite(st);
  }

  /* Operations. Each is applied to whatever list is current when it lands,
     so it names ids, never positions. */
  function replaceOp(list) { list = clone(list); return function () { return clone(list); }; }
  function patchOp(id, patch) {
    return function (list) {
      return list.map(function (a) { return a.id === id ? Object.assign({}, a, patch) : a; });
    };
  }
  function addOp(app) {
    return function (list) { return byId(list, app.id) ? list : list.concat([app]); };
  }
  function removeOp(id) {
    return function (list) { return list.filter(function (a) { return a.id !== id; }); };
  }
  // `order` is the ids that were on screen, in their new order. Only the slots
  // those ids occupy are refilled, so apps that were hidden (or added by
  // another device meanwhile) keep their places.
  function reorderOp(order) {
    return function (list) {
      var map = {};
      list.forEach(function (a) { map[a.id] = a; });
      var ids = order.filter(function (id) { return map[id]; });
      var set = {};
      ids.forEach(function (id) { set[id] = 1; });
      var k = 0;
      return list.map(function (a) { return set[a.id] ? map[ids[k++]] : a; });
    };
  }
  // What turned `from` into `to`, as one operation: the removed, changed and
  // added apps, and the order if it changed.
  function diffOp(from, to) {
    from = clone(from); to = clone(to);
    var gone = from.filter(function (a) { return !byId(to, a.id); });
    var added = to.filter(function (a) { return !byId(from, a.id); });
    var patches = [];
    to.forEach(function (a) {
      var was = byId(from, a.id), p = {};
      if (!was) return;
      Object.keys(a).forEach(function (k) { if (a[k] !== was[k]) p[k] = a[k]; });
      if (Object.keys(p).length) patches.push(patchOp(a.id, p));
    });
    var ids = function (l) { return l.map(function (a) { return a.id; }); };
    var order = ids(to);
    var moved = !same(order, ids(from.filter(function (a) { return byId(to, a.id); }).concat(added)));
    return function (list) {
      gone.forEach(function (a) { list = removeOp(a.id)(list); });
      patches.forEach(function (op) { list = op(list); });
      added.forEach(function (a) { list = addOp(clone(a))(list); });
      return moved ? reorderOp(order)(list) : list;
    };
  }
  // The Shield tile used to hand off with shieldopen:show. Move a list that
  // still carries it to the agent's real path — once, as an ordinary patch,
  // so it merges and is never written twice (an identical result is skipped).
  function migrate(st, list) {
    if (CFG.additions) ADDED_LATER.forEach(function (id) {
      var app = byId(st.defaults, id), mark = st.lsKey + ':added:' + id;
      if (!app) return;
      try { if (localStorage.getItem(mark)) return; localStorage.setItem(mark, '1'); } catch (e) { return; }
      if (!byId(list, id)) commit(st, addOp(clone(app)));
    });
    if (CFG.additions) (READDED[st.profile] || []).forEach(function (r) {
      var app = byId(st.defaults, r.id), mark = st.lsKey + ':added:' + r.mark;
      if (!app) return;
      try { if (localStorage.getItem(mark)) return; localStorage.setItem(mark, '1'); } catch (e) { return; }
      var have = byId(list, r.id) || (isWeb(app.url) && list.filter(function (x) {
        return isWeb(x.url) && destKey(x.url) === destKey(app.url);
      })[0]);
      if (!have) commit(st, addOp(clone(app)));
      else if (r.show && have.hidden) commit(st, patchOp(have.id, { hidden: false }));
    });
    if (!st.movedDone) {
      var moves = [];
      list.forEach(function (x) {
        MOVED_PAGES.forEach(function (m) {
          if (typeof x.url === 'string' && m.from.test(x.url)) {
            moves.push({ id: x.id, url: x.url.replace(m.from, m.to), name: m.name && m.oldName.test(String(x.name || '').trim()) ? m.name : null });
          }
        });
      });
      if (moves.length) {
        st.movedDone = true;
        moves.forEach(function (m) {
          commit(st, patchOp(m.id, { url: m.url }));
          if (m.name) commit(st, patchOp(m.id, { name: m.name }));
        });
      }
    }
    var a = byId(list, 'shield'), d = byId(st.defaults, 'shield');
    if (a && d && a.url === LEGACY_SHIELD_LINK && !st.migrated) {
      st.migrated = true;
      commit(st, patchOp('shield', { url: d.url }));
    }
    // TaskHub's one-time import of Tony's old header links (index.html
    // _lhImport, 2026-10-12) adds tiles with a 'link_<profile>_' tab. On a device
    // whose cached list was stale it re-added Everwell beside the tile that
    // already was Everwell. An imported tile that opens the same page as another
    // tile is that copy: it goes, once per sync, the original stays.
    if (!st.dupDone) {
      var seen = {}, dups = [];
      list.forEach(function (x) { if (isWeb(x.url) && !/^link_/.test(x.tab)) seen[destKey(x.url)] = 1; });
      list.forEach(function (x) { if (isWeb(x.url) && /^link_/.test(x.tab) && seen[destKey(x.url)]) dups.push(x.id); });
      if (dups.length) {
        st.dupDone = true;
        dups.forEach(function (id) { commit(st, removeOp(id)); });
      }
    }
  }

  /* ── Firebase ───────────────────────────────────────────────────────────── */
  function fbVersion() {
    try {
      var r = performance.getEntriesByType('resource');
      for (var i = 0; i < r.length; i++) {
        var m = /firebasejs\/([\d.]+)\/firebase-app\.js/.exec(r[i].name);
        if (m) return m[1];
      }
      var ss = document.querySelectorAll('script[type="module"]');
      for (var j = 0; j < ss.length; j++) {
        var m2 = /firebasejs\/([\d.]+)\/firebase-app\.js/.exec(ss[j].textContent || '');
        if (m2) return m2[1];
      }
    } catch (e) {}
    return FB_VER;
  }
  function waitFor(fn, ms) {
    return new Promise(function (res) {
      var t0 = Date.now();
      (function poll() {
        var v = null;
        try { v = fn(); } catch (e) { v = null; }
        if (v || Date.now() - t0 >= ms) return res(v || null);
        setTimeout(poll, 150);
      })();
    });
  }

  var conn = null;
  function connect() {
    if (!conn) {
      conn = openFirestore();
      conn.catch(function () { conn = null; });
    }
    return conn;
  }
  function docRef(c, st) { return c.fs.doc(c.db, DOC_COLL, st.doc); }
  // Forget this store's listener and the cached connection. Bumping `gen`
  // orphans any attach still in flight, so a retry can never leave two
  // listeners on one document (two reads per change, forever).
  function dropConnection(st) {
    st.gen++;
    if (st.unsub) { try { st.unsub(); } catch (e) {} }
    st.unsub = null;
    st.subscribing = false;
    conn = null;
  }

  async function openFirestore() {
    // A host whose Firebase starts on demand hands over its own instance.
    if (typeof window.LifeHubFirebase === 'function') {
      var h = await window.LifeHubFirebase();
      if (!h || !h.db) throw new Error('host Firebase unavailable');
      var hfs = h.fs || await import('https://www.gstatic.com/firebasejs/' + fbVersion() + '/firebase-firestore.js');
      return { db: h.db, fs: hfs };
    }
    var V = 'https://www.gstatic.com/firebasejs/' + fbVersion();
    var mods = await Promise.all([
      import(V + '/firebase-app.js'),
      import(V + '/firebase-auth.js'),
      import(V + '/firebase-firestore.js')
    ]);
    var appM = mods[0], authM = mods[1], fs = mods[2];
    function defApp() {
      var a = appM.getApps();
      for (var i = 0; i < a.length; i++) if (a[i].name === '[DEFAULT]') return a[i];
      return null;
    }
    // Normally the host has long since initialized everything by the time
    // anyone reaches for the launcher; the waits only matter on a cold start.
    var app = await waitFor(defApp, 4000);
    var own = false, db = null;
    if (!app) {
      // A program with no Firebase of its own: bring up the suite's, exactly
      // as the others do (same config, same App Check key, anonymous auth).
      own = true;
      app = appM.initializeApp(FB_CONFIG);
      try {
        var ac = await import(V + '/firebase-app-check.js');
        ac.initializeAppCheck(app, { provider: new ac.ReCaptchaV3Provider(APPCHECK_KEY), isTokenAutoRefreshEnabled: true });
      } catch (e) {}
      db = fs.initializeFirestore(app, { localCache: fs.memoryLocalCache() });
    } else {
      // Never call getFirestore before the host's initializeFirestore — ours
      // would claim the instance with default settings and the host's own
      // call would then throw. Wait until the host has made it.
      var ready = typeof appM._getProvider === 'function'
        ? await waitFor(function () { return appM._getProvider(app, 'firestore').isInitialized(); }, 6000)
        : true;
      if (ready) db = fs.getFirestore(app);
      else {
        try { db = fs.initializeFirestore(app, { localCache: fs.memoryLocalCache() }); }
        catch (e) { db = fs.getFirestore(app); }
      }
    }
    var auth = authM.getAuth(app);
    try { if (auth.authStateReady) await auth.authStateReady(); } catch (e) {}
    var G = window.Guardian || await borrowGuardian();
    if (!auth.currentUser && !own && !guardianBorrowed()) {
      await new Promise(function (res) {
        var t = setTimeout(done, 5000), off = null;
        function done() { clearTimeout(t); try { off && off(); } catch (e) {} res(); }
        off = authM.onAuthStateChanged(auth, function (u) { if (u) done(); });
      });
    }
    if (G && G.pass) {
      if (!guardianBorrowed()) await G.pass.signIn(auth, authM);
      else {
        // The host does not sign in (ORCA): a stored pass signs in silently; the
        // password is asked only with the panel open, and once declined, not
        // again until the refresh button is pressed.
        var ask = ui.open && !passDeclined;
        var u = await G.pass.signIn(auth, authM, { owner: readProfile() || undefined, prompt: ask, reload: false });
        if (!u) { if (ask) passDeclined = true; throw new Error('no-pass'); }
        // Guardian's card hid the launcher and closed the panel: bring it back.
        if (ask) { reopenAfterPass = true; applyVisible(true); }
      }
    }
    return { db: db, fs: fs };
  }
  /* Every lock host loads Guardian and signs its Firebase in with the pass. A
     host that has neither (ORCA, whose own lock is server-side) still needs the
     pass for Firestore, so LifeHub (or Beacon, the same code) brings Guardian in
     unpinned and marks the tag, which says "nobody here asks for the password". */
  var GUARDIAN_SRC = 'https://anthonyn99.github.io/A1/Guardian/guardian.js';
  var gLoad = null, passDeclined = false, reopenAfterPass = false;
  function guardianBorrowed() { return !!document.querySelector('script[data-a1-borrowed]'); }
  function borrowGuardian() {
    if (window.Guardian) return Promise.resolve(window.Guardian);
    if (gLoad) return gLoad;
    gLoad = new Promise(function (res) {
      var s = document.querySelector('script[data-a1-borrowed]');
      if (!s) {
        s = document.createElement('script');
        s.src = GUARDIAN_SRC;
        s.setAttribute('data-a1-borrowed', '');
        (document.head || document.documentElement).appendChild(s);
      }
      var done = function () { s.removeEventListener('load', done); s.removeEventListener('error', fail); res(window.Guardian || null); };
      var fail = function () { s.removeEventListener('load', done); s.removeEventListener('error', fail); if (s.parentNode) s.parentNode.removeChild(s); res(null); };
      s.addEventListener('load', done);
      s.addEventListener('error', fail);
      // Already loaded by the time we looked (the other module's tag).
      if (window.Guardian) done();
    });
    gLoad.then(function (g) { if (!g) gLoad = null; });
    return gLoad;
  }

  // Idempotent: the one listener per profile, attached on first use and kept.
  function ensureSync(st) {
    if (st.unsub || st.subscribing) return;
    st.subscribing = true;
    var gen = st.gen;
    connect().then(function (c) {
      if (gen !== st.gen) return;
      st.unsub = c.fs.onSnapshot(docRef(c, st), function (snap) { onSnap(st, snap); }, function () {
        if (gen !== st.gen) return;
        dropConnection(st);
        goOffline(st);
      });
    }).catch(function (e) {
      if (gen !== st.gen) return;
      // A silent attempt found no pass while the panel was opening: ask now,
      // not after the backoff.
      var askNow = e && e.message === 'no-pass' && ui.open && st === S && !passDeclined;
      goOffline(st);
      if (askNow) { st.subscribing = false; retry(st); }
    }).then(function () { if (gen === st.gen) st.subscribing = false; });
  }

  function onSnap(st, snap) {
    if (snap.metadata.hasPendingWrites) return;
    if (st.status === 'offline' || st.status === 'retry' || st.status === 'refresh') setStatus(st, '');
    clearTimeout(st.retryT); st.retryT = 0; st.retryN = 0;
    if (!snap.exists()) {
      // Only trust "missing" from the server, never from an empty cache.
      if (!snap.metadata.fromCache) { st.needSeed = true; scheduleWrite(st); }
      return;
    }
    var ud = cleanList((snap.data() || {}).defaults);
    if (ud && !st.defPending && !same(ud, st.userDef)) { st.userDef = ud; saveCache(st); }
    var list = cleanList((snap.data() || {}).apps);
    if (!list) return;
    var first = !st.synced;
    st.synced = true;
    if (!same(list, st.base)) receiveBase(st, list);
    else if (first) notifySubs(st);
    migrate(st, list);
    if (st.ops.length) scheduleWrite(st);
  }

  /* ── Offline, and getting back ─────────────────────────────────────────────
     "Offline" used to be sticky: one failed attach (a cold host still signing
     in, a blip while the tab opened in the background) and nothing ever tried
     again until the panel was reopened. Now a failure retries on its own with
     a backoff, the moment the browser reports it is online or the tab comes
     back to the front, and on demand from the refresh button beside the label.
     Failed attempts cost nothing; a successful one is the single read the
     listener needed anyway. Retries only run while someone can use the result
     — the panel is open on this profile, there are unsaved changes, or a host
     is watching the list (the Shield agent) — so an idle program never polls. */
  var RETRY_MS = [2000, 5000, 15000, 30000, 60000];
  function wanted(st) { return (ui.open && st === S) || st.ops.length > 0 || st.needSeed || !!st.defPending || st.watched; }
  function goOffline(st) {
    setStatus(st, 'offline');
    clearTimeout(st.retryT);
    st.retryT = 0;
    if (!wanted(st)) return;
    var ms = RETRY_MS[Math.min(st.retryN, RETRY_MS.length - 1)];
    st.retryN++;
    st.retryT = setTimeout(function () {
      st.retryT = 0;
      // Re-checked at fire time: the panel may have closed since.
      if (wanted(st) && (document.visibilityState === 'visible' || st.watched)) retry(st);
    }, ms);
  }
  function retry(st, manual) {
    clearTimeout(st.retryT);
    st.retryT = 0;
    if (manual) { st.retryN = 0; passDeclined = false; }
    if (st.inflight) { st.again = true; return; }
    dropConnection(st);
    // 'retry' says "Connecting…" (we were offline); 'refresh' is a manual
    // re-sync while online: the button spins, no label.
    setStatus(st, st.status === 'offline' || st.status === 'retry' ? 'retry' : 'refresh');
    ensureSync(st);
    if (st.ops.length || st.needSeed || st.defPending) scheduleWrite(st);
  }
  function retryAllOffline() {
    Object.keys(stores).forEach(function (p) {
      var st = stores[p];
      if (st.status === 'offline' && wanted(st)) retry(st);
      else if (st.ops.length || st.needSeed || st.defPending) scheduleWrite(st);
    });
  }

  function scheduleWrite(st) {
    clearTimeout(st.wt);
    st.wt = setTimeout(function () { flush(st); }, 350);
  }

  async function flush(st) {
    st.wt = 0;
    if (!st.ops.length && !st.needSeed && !st.defPending) return;
    if (st.inflight) { st.again = true; return; }
    st.inflight = true;
    setStatus(st, 'saving');
    var n = st.ops.length, ops = st.ops.slice(0, n), fallback = clone(st.base), pdef = st.defPending ? clone(st.defPending) : null, failed = false;
    try {
      var c = await connect();
      var ref = docRef(c, st);
      var result = null;
      await c.fs.runTransaction(c.db, async function (tx) {
        var snap = await tx.get(ref);
        var exists = snap.exists();
        var server = (exists && cleanList((snap.data() || {}).apps)) || fallback;
        var next = replay(ops, server);
        result = next;
        if (exists && same(next, server) && !pdef) return;   // nothing to write
        var data = { v: 1, apps: next, rev: Date.now(), by: CLIENT };
        if (pdef) data.defaults = pdef;
        // merge: the saved defaults live in this doc and must survive an ordinary save
        tx.set(ref, data, { merge: true });
      });
      st.ops.splice(0, n);
      if (pdef && same(pdef, st.defPending)) st.defPending = null;
      st.needSeed = false;
      st.retryN = 0;
      setStatus(st, '');
      if (result) receiveBase(st, result);
      saveCache(st);
      ensureSync(st);
    } catch (e) {
      // Kept, not dropped: the ops stay queued and go out on the next attempt.
      failed = true;
      dropConnection(st);
    }
    st.inflight = false;
    if (failed) { st.again = false; goOffline(st); return; }
    if (st.again || st.ops.length) { st.again = false; scheduleWrite(st); }
  }

  window.addEventListener('online', retryAllOffline);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') retryAllOffline();
  });
  // Another A1 tab in this browser saved — adopt it without touching Firebase.
  window.addEventListener('storage', function (e) {
    if (!e.newValue) return;
    Object.keys(stores).forEach(function (p) {
      var st = stores[p];
      if (e.key !== st.lsKey) return;
      try {
        var c = JSON.parse(e.newValue);
        var list = cleanList(c && c.base);
        if (list && !same(list, st.base)) receiveBase(st, list);
      } catch (err) {}
    });
  });

  /* ── Local programs for the Shield agent ───────────────────────────────────
     LifeHub.localLinks(cb) — used by shield.html inside the desktop agent, and
     only there. Watches BOTH profiles' lists (the agent serves whichever
     profile's browser clicks) and reports { 'lh:<profile>:<id>': path } for
     every app whose link is a local path, from the server-confirmed list —
     at once from the local mirror, then on every real change. */
  var localWatchers = [];
  function localMap() {
    var out = {};
    Object.keys(stores).forEach(function (p) {
      stores[p].base.forEach(function (a) {
        var u = normUrl(a.url);
        if (isLocalPath(u)) out[localKey(p, a.id)] = u;
      });
    });
    return out;
  }
  var lastLocalSig = '';
  function notifyLocal() {
    if (!localWatchers.length) return;
    var m = localMap(), sig = JSON.stringify(m);
    if (sig === lastLocalSig) return;
    lastLocalSig = sig;
    localWatchers.forEach(function (cb) { try { cb(clone(m)); } catch (e) {} });
  }
  function watchLocal(cb) {
    if (typeof cb !== 'function') return;
    localWatchers.push(cb);
    ['tony', 'veda'].forEach(function (p) {
      var st = storeFor(p);
      st.watched = true;
      ensureSync(st);
    });
    lastLocalSig = '';
    notifyLocal();
  }

  /* ══ Visibility: locked / profile ═════════════════════════════════════════ */
  var launchers = new Set();
  var lastVis = null, watchT = 0, watching = false;

  // The profile on screen: 'tony', 'veda', or null (unknown — no launcher).
  function readProfile() {
    try {
      var p;
      if (typeof CFG.profile === 'function') p = CFG.profile();
      else if (CFG.profileAttr) {
        // <body> first; a host that keeps it on <html> (MAGI) works too.
        p = document.body && document.body.getAttribute(CFG.profileAttr);
        if (!p) p = document.documentElement.getAttribute(CFG.profileAttr);
      }
      else p = CFG.fixedProfile || 'tony';
      return isProfile(p) ? p : null;
    } catch (e) { return null; }
  }
  function lockedNow() {
    try {
      if (typeof CFG.locked === 'function') return !!CFG.locked();
      // Any Guardian lock card on screen (Guardian/guardian.js) hides the
      // launcher, whatever the host names in data-lock.
      if (window.Guardian && window.Guardian.isOpen()) return true;
      if (!CFG.lock || CFG.lock === 'guardian') return false;
      var n = document.querySelectorAll(CFG.lock);
      for (var i = 0; i < n.length; i++) if (n[i].getClientRects().length) return true;
      return false;
    } catch (e) { return false; }
  }
  function computeVisible() { return !!readProfile() && !lockedNow(); }

  // Follow the host's profile: its own list, its own accent. A switch closes
  // the panel (it was showing the other person's apps) and drops the tiles,
  // since both lists use some of the same ids.
  var AP = null;
  function accentFor(p, l) { return p === 'veda' ? CFG.accentVeda : (CFG.accent || (l && l._hostAc) || ''); }
  function paintAccent(l) {
    var ac = accentFor(AP, l);
    if (ac) l.style.setProperty('--lh-ac', ac); else l.style.removeProperty('--lh-ac');
  }
  function useProfile(p) {
    if (p === AP && S) return;
    var had = !!S;
    AP = p;
    S = storeFor(p);
    launchers.forEach(paintAccent);
    if (!had || !ui.host) return;
    if (ui.open) close(true);
    var ac = accentFor(p, null);
    if (ac) ui.host.style.setProperty('--lh-ac', ac); else ui.host.style.removeProperty('--lh-ac');
    ui.host.toggleAttribute('data-veda', p === 'veda');
    Object.keys(ui.tiles).forEach(function (id) { var t = ui.tiles[id]; if (t.parentNode) t.parentNode.removeChild(t); });
    ui.tiles = {};
    setStatus(S, S.status);
  }
  function applyVisible(force) {
    var p = readProfile();
    if (p && p !== AP) useProfile(p);
    var v = !!p && !lockedNow();
    if (v === lastVis && !force) return;
    lastVis = v;
    launchers.forEach(function (l) { if (l.hidden === v) l.hidden = !v; });
    if (!v) close();
    else if (reopenAfterPass) { reopenAfterPass = false; if (!ui.open && ui.anchor && launchers.has(ui.anchor)) open(); }
  }
  function tick() { if (document.visibilityState === 'visible') applyVisible(false); }
  // A cheap local check twice a second — no DOM writes unless the answer
  // flips — which catches every host's lock/unlock without hooking each one.
  function startWatch() {
    if (!watchT) {
      watchT = setInterval(function () {
        if (!launchers.size) { clearInterval(watchT); watchT = 0; return; }
        tick();
      }, 500);
    }
    if (watching) return;
    watching = true;
    document.addEventListener('visibilitychange', tick);
    if (CFG.profileAttr) {
      [document.body, document.documentElement].forEach(function (n) {
        if (n) try { new MutationObserver(tick).observe(n, { attributes: true, attributeFilter: [CFG.profileAttr] }); } catch (e) {}
      });
    }
  }

  /* ══ Launcher element ═════════════════════════════════════════════════════ */
  // Three outlined app tiles and one solid diamond in the program's accent —
  // "your apps, and the one that moves you between them". The diamond turns
  // a quarter on hover and while the panel is open.
  var GRID_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<rect x="3.5" y="3.5" width="7" height="7" rx="2.2"/>' +
    '<rect x="3.5" y="13.5" width="7" height="7" rx="2.2"/>' +
    '<rect x="13.5" y="13.5" width="7" height="7" rx="2.2"/>' +
    '<rect class="core" x="14" y="4" width="6" height="6" rx="1.5"/>' +
    '</svg>';

  var LAUNCHER_CSS =
    ':host{display:inline-flex;flex:none;vertical-align:middle;line-height:0}' +
    ':host([hidden]){display:none!important}' +
    'button{all:unset;box-sizing:border-box;position:relative;width:var(--lh-size,34px);height:var(--lh-size,34px);' +
    'display:inline-grid;place-items:center;border-radius:10px;cursor:pointer;color:var(--lh-fg,#a3a1a6);' +
    '-webkit-tap-highlight-color:transparent;transition:background-color .15s,color .15s,transform .12s}' +
    'button svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round;overflow:visible}' +
    'button svg .core{fill:var(--lh-ac,#c0aeea);stroke:none;transform-box:fill-box;transform-origin:center;transform:rotate(45deg);' +
    'transition:transform .35s cubic-bezier(.2,.8,.2,1)}' +
    '@media (hover:hover){button:hover{background:rgba(128,128,128,.14);color:var(--lh-fg-hover,#ecebe8)}' +
    'button:hover svg .core{transform:rotate(135deg)}}' +
    'button[aria-expanded="true"] svg .core{transform:rotate(135deg)}' +
    'button:active{transform:scale(.9);background:rgba(128,128,128,.2)}' +
    'button[aria-expanded="true"]{background:rgba(128,128,128,.18);color:var(--lh-fg-hover,#ecebe8)}' +
    'button:focus-visible{outline:2px solid var(--lh-ac,#c0aeea);outline-offset:2px}' +
    '@media (pointer:coarse){button::after{content:"";position:absolute;inset:-5px}}';

  class LauncherEl extends HTMLElement {
    connectedCallback() { launcherConnected(this); }
    disconnectedCallback() { launcherDisconnected(this); }
  }
  function launcherConnected(self) {
    if (!self.shadowRoot) {
      var root = self.attachShadow({ mode: 'open' });
      root.innerHTML = '<style>' + LAUNCHER_CSS + '</style>' +
        '<button type="button" part="button" aria-label="A1 apps" aria-haspopup="dialog" aria-expanded="false" title="A1 apps">' + GRID_SVG + '</button>';
      var b = root.querySelector('button');
      self._btn = b;
      // Warm the one listener while the pointer is still on its way.
      b.addEventListener('pointerenter', warm);
      b.addEventListener('focus', warm);
      b.addEventListener('touchstart', warm, { passive: true });
      b.addEventListener('click', function () {
        if (!computeVisible()) { applyVisible(true); return; }
        if (ui.open && ui.anchor === self) close(); else open(self);
      });
    }
    self.setAttribute('data-no-hoverfx', '');
    // An accent the host wrote on the element itself is Tony's accent.
    if (self._hostAc === undefined) self._hostAc = self.style.getPropertyValue('--lh-ac');
    var p = readProfile();
    if (p) useProfile(p);
    paintAccent(self);
    launchers.add(self);
    var v = !!p && !lockedNow();
    if (self.hidden === v) self.hidden = !v;
    lastVis = v;
    startWatch();
  }
  // The listener of the profile on screen, and only that one.
  function warm() {
    var p = readProfile();
    if (!p) return;
    useProfile(p);
    ensureSync(S);
  }
  function launcherDisconnected(self) {
    launchers.delete(self);
    if (ui.open && ui.anchor === self) close();
  }

  /* ══ Panel ═════════════════════════════════════════════════════════════════ */
  var PANEL_CSS =
    ':host{all:initial}' +
    // all:initial drops the page's no-tap-highlight rule: no blue box on a phone tap or hold.
    ':host,*,*::before,*::after{-webkit-tap-highlight-color:transparent}' +
    'button,[role="button"]{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}' +
    '*{box-sizing:border-box}' +
    '[hidden]{display:none!important}' +
    '.wrap{--bg:#1c1c20;--bg2:#242428;--bd:#2e2f33;--bd2:#3b3c42;--tx:#ecebe8;--tx2:#d2d0cc;--dim:#8f8e94;' +
    '--hov:rgba(255,255,255,.055);--act:rgba(255,255,255,.09);--in:#141417;--bad:#d68a7c;--ac:var(--lh-ac,#c0aeea);' +
    'font:13px/1.35 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--tx);-webkit-font-smoothing:antialiased}' +
    '.bd{position:fixed;inset:0;background:transparent;touch-action:none;-webkit-tap-highlight-color:transparent}' +
    '.pop{position:fixed;display:flex;flex-direction:column;overflow:hidden;background:var(--bg);border:1px solid var(--bd);' +
    'border-radius:20px;box-shadow:0 24px 64px -12px rgba(0,0,0,.7),0 2px 10px rgba(0,0,0,.3);outline:none;' +
    'transform-origin:top right;animation:lh-in .16s cubic-bezier(.2,.8,.2,1)}' +
    '.pop.up{transform-origin:bottom right}.pop.left{transform-origin:top left}.pop.up.left{transform-origin:bottom left}' +
    '@keyframes lh-in{from{opacity:0;transform:scale(.95) translateY(-4px)}to{opacity:1;transform:none}}' +
    '@keyframes lh-rise{from{transform:translateY(100%)}to{transform:none}}' +
    '@keyframes lh-fade{from{opacity:0}to{opacity:1}}' +
    '.grab{display:none}' +
    '.m .bd{background:rgba(6,6,8,.52);animation:lh-fade .2s;will-change:opacity}' +
    // will-change: the sheet and dim get their own GPU layers up front, so the
    // dismiss animation starts on the first frame instead of after a layer is
    // built mid-gesture. A tighter shadow keeps that layer cheap on phones.
    '.m .pop{left:0!important;right:0;bottom:0;top:auto!important;width:auto!important;border-radius:22px 22px 0 0;border-bottom:0;' +
    'padding-bottom:env(safe-area-inset-bottom,0px);animation:lh-rise .26s cubic-bezier(.2,.8,.2,1);will-change:transform;' +
    'box-shadow:0 -8px 32px -10px rgba(0,0,0,.6)}' +
    '.m .grab{display:block;width:38px;height:4px;border-radius:2px;background:var(--bd2);margin:9px auto 0;flex:none}' +
    '.m .hd{touch-action:none}' +
    // The exit runs through the Web Animations API (exitAnim); these .css
    // rules are only the fallback for a browser without element.animate.
    '.closing.css .pop{opacity:0;transform:scale(.97);transition:opacity .14s ease-out,transform .14s ease-out}' +
    '.m.closing.css .pop{opacity:1;transform:translateY(100%);transition:transform .18s cubic-bezier(.4,0,.2,1)}' +
    '.closing.css .bd{opacity:0;transition:opacity .18s cubic-bezier(.4,0,.2,1)}' +
    '.hd{display:flex;align-items:center;gap:8px;padding:14px 12px 6px 18px;flex:none}' +
    '.ttl{flex:1;min-width:0;font-size:15px;font-weight:600;letter-spacing:.1px;color:var(--tx)}' +
    '.st{font-size:11px;color:var(--dim);white-space:nowrap}.st.bad{color:var(--bad)}' +
    '.ib.rf{margin-right:-6px}.ib.rf svg{width:16px;height:16px}.ib.rf:disabled{cursor:default}' +
    '.rf.spin svg{animation:lh-spin .8s linear infinite}@keyframes lh-spin{to{transform:rotate(360deg)}}' +
    '.ib{all:unset;box-sizing:border-box;width:34px;height:34px;display:grid;place-items:center;border-radius:50%;cursor:pointer;' +
    'color:var(--dim);transition:background-color .15s,color .15s;-webkit-tap-highlight-color:transparent}' +
    '.ib svg{width:17px;height:17px}.ib:hover{background:var(--hov);color:var(--tx)}.ib:active{background:var(--act)}' +
    '.ib:focus-visible,.t:focus-visible,.b:focus-visible,.chip:focus-visible{outline:2px solid var(--ac);outline-offset:-2px}' +
    '.done{all:unset;box-sizing:border-box;height:32px;padding:0 14px;border-radius:16px;cursor:pointer;font-weight:600;font-size:12.5px;' +
    'color:var(--ac);border:1px solid color-mix(in srgb,var(--ac) 45%,transparent);-webkit-tap-highlight-color:transparent}' +
    '.done:hover{background:color-mix(in srgb,var(--ac) 10%,transparent)}' +
    '.sc{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 10px 10px;scrollbar-width:thin;scrollbar-color:var(--bd2) transparent}' +
    '.grid{position:relative;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px}' +
    '.m .grid{grid-template-columns:repeat(4,minmax(0,1fr))}' +
    '@media (max-width:359px){.m .grid{grid-template-columns:repeat(3,minmax(0,1fr))}}' +
    '.t{all:unset;box-sizing:border-box;position:relative;min-width:0;display:flex;flex-direction:column;align-items:center;gap:8px;' +
    'padding:14px 4px 12px;border-radius:16px;cursor:pointer;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;' +
    '-webkit-tap-highlight-color:transparent;touch-action:manipulation}' +
    '@media (hover:hover){.t:hover{background:var(--hov)}.t:hover .ic{transform:translateY(-1px)}}' +
    '.t:active{background:var(--act)}' +
    '.ic{position:relative;width:48px;height:48px;border-radius:12px;display:grid;place-items:center;overflow:hidden;flex:none;' +
    'transition:transform .18s cubic-bezier(.2,.8,.2,1);pointer-events:none}' +
    '.ic::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px rgba(255,255,255,.07);pointer-events:none}' +
    '.ic svg{width:100%;height:100%;display:block}.ic img{width:100%;height:100%;object-fit:cover;display:block}' +
    '.ic.site,.ic.mono{background:var(--bg2);border:1px solid var(--bd)}.ic.site img{width:26px;height:26px;object-fit:contain}' +
    '.ic.mono{font-size:20px;font-weight:600;color:var(--ac)}' +
    '.nm{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;color:var(--tx2);pointer-events:none}' +
    '.t.here .ic{box-shadow:0 0 0 2px var(--bg),0 0 0 3.5px var(--ac)}' +
    '.t.off .ic,.t.off .nm{opacity:.35}' +
    '.eb{display:none;position:absolute;top:7px;right:calc(50% - 34px);width:20px;height:20px;border-radius:50%;background:var(--bg2);' +
    'border:1px solid var(--bd2);color:var(--tx2);place-items:center;pointer-events:none}.eb svg{width:11px;height:11px}' +
    '.edit .t:not(.add) .eb{display:grid}' +
    '.edit .t:not(.add):not(.ph){animation:lh-wig .28s ease-in-out}' +
    '@keyframes lh-wig{0%,100%{transform:none}35%{transform:rotate(-1.2deg)}70%{transform:rotate(1.2deg)}}' +
    '.add .ic{border:1.5px dashed var(--bd2);color:var(--dim)}.add .ic svg{width:20px;height:20px}.add .nm{color:var(--dim)}' +
    '.t.ph{background:transparent!important}.t.ph>*{visibility:hidden}' +
    '.t.ph::before{content:"";position:absolute;inset:6px;border-radius:14px;border:1.5px dashed var(--bd2);background:rgba(255,255,255,.02)}' +
    '.ghost{position:fixed;margin:0;pointer-events:none;z-index:3;background:var(--bg2);border-radius:16px;' +
    'box-shadow:0 18px 40px -8px rgba(0,0,0,.65),0 0 0 1px var(--bd2);transition:box-shadow .15s;will-change:transform}' +
    '.dragging .t:not(.ph){cursor:grabbing}' +
    '.empty{padding:28px 12px;text-align:center;color:var(--dim);font-size:12.5px;grid-column:1/-1}' +
    '.ft{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:8px 16px 14px;border-top:1px solid var(--bd);color:var(--dim);font-size:11.5px}' +
    '.ft .hint{flex:1 1 100%;min-width:0}.fb{display:flex;gap:8px;flex:1 1 100%}.fb .b{flex:1;justify-content:center}.b.sm{height:32px;padding:0 12px;font-size:12.5px}.b.warn{color:var(--bad);border-color:rgba(214,138,124,.5)}' +
    '.ed{display:flex;flex-direction:column;gap:14px;padding:2px 6px 6px}' +
    '.fld{display:flex;flex-direction:column;gap:6px}' +
    '.lbl{font-size:10.5px;font-weight:600;letter-spacing:1.1px;text-transform:uppercase;color:var(--dim)}' +
    '.in{all:unset;box-sizing:border-box;width:100%;background:var(--in);border:1px solid var(--bd);border-radius:10px;color:var(--tx);' +
    'padding:10px 12px;font-size:14px;line-height:1.3;transition:border-color .15s;cursor:text;user-select:text;-webkit-user-select:text}' +
    '.in:focus{border-color:var(--ac)}:host(:not([data-veda])) .in:focus{border-color:rgba(240,179,203,.42)}.in.err{border-color:var(--bad)}' +
    '.msg{font-size:11.5px;color:var(--bad);min-height:0}' +
    '.note{font-size:11.5px;color:var(--dim);line-height:1.35}' +
    '.chips{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}' +
    '.chip{all:unset;box-sizing:border-box;aspect-ratio:1;border-radius:11px;padding:3px;cursor:pointer;border:1.5px solid transparent;' +
    'display:grid;place-items:center;font-size:10px;font-weight:600;color:var(--dim);-webkit-tap-highlight-color:transparent}' +
    '.chip svg{width:100%;height:100%;display:block;border-radius:8px}' +
    '.chip.txt{background:var(--bg2);border-color:var(--bd)}' +
    '.chip:hover{border-color:var(--bd2)}.chip.on{border-color:var(--ac);color:var(--ac)}' +
    '.row{display:flex;align-items:center;gap:10px}' +
    '.sw{all:unset;box-sizing:border-box;position:relative;width:38px;height:22px;border-radius:11px;background:var(--bd2);cursor:pointer;flex:none;transition:background-color .15s}' +
    '.sw::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .18s}' +
    '.sw[aria-checked="true"]{background:var(--ac)}.sw[aria-checked="true"]::after{transform:translateX(16px)}' +
    '.sw:focus-visible{outline:2px solid var(--ac);outline-offset:2px}' +
    '.btns{display:flex;gap:8px;align-items:center;padding-top:2px}.btns .sp{flex:1}' +
    '.b{all:unset;box-sizing:border-box;height:36px;padding:0 15px;border-radius:10px;border:1px solid var(--bd2);cursor:pointer;' +
    'font-weight:600;font-size:13px;color:var(--tx);display:inline-flex;align-items:center;-webkit-tap-highlight-color:transparent;transition:background-color .15s,border-color .15s}' +
    '.b:hover{background:var(--hov)}.b.pri{color:var(--ac);border-color:color-mix(in srgb,var(--ac) 55%,transparent)}' +
    '.b.pri:hover{background:color-mix(in srgb,var(--ac) 10%,transparent)}' +
    '.b.dng{color:var(--bad);border-color:rgba(214,138,124,.35)}.b.dng.sure{background:rgba(214,138,124,.14);border-color:var(--bad)}' +
    // Mounted in the page (LifeHub.mount): the page's own scroller scrolls it,
    // the header and edit bar stay in view, and its buttons are outlined.
    '.pg{--bg:var(--lh-bg,#1c1c20)}.pg .bd,.pg .grab{display:none}' +
    '.pg .pop{position:static;overflow:visible;border:0;border-radius:0;box-shadow:none;animation:none}' +
    '.pg .hd{position:sticky;top:0;z-index:2;background:var(--bg);padding:8px 0 8px 2px}' +
    '.pg .sc{overflow:visible;padding:0 0 6px}.pg .ed{padding:2px 2px 6px}' +
    '.pg .grid{grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:4px}' +
    '.pg .chips{grid-template-columns:repeat(auto-fill,minmax(38px,1fr))}' +
    '.pg .ft{position:sticky;bottom:0;z-index:2;background:var(--bg);padding:10px 0 8px}' +
    '.pg .ib{width:32px;height:32px;border:1px solid var(--bd2);border-radius:6px}.pg .ib:hover{color:var(--ac);border-color:var(--ac)}' +
    '.pg .ib.rf{margin-right:0}' +
    '@media (pointer:coarse){.t{padding:16px 4px 14px}.in{font-size:16px}.ib{width:40px;height:40px}.b{height:42px}}' +
    '@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}';

  var SVG_PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  var SVG_OPENALL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="12" rx="2"/><path d="M3 8V6.5A1.5 1.5 0 0 1 4.5 5H8a1.5 1.5 0 0 1 1.5 1.5V8"/><path d="M9.5 8V6.5A1.5 1.5 0 0 1 11 5h3.5A1.5 1.5 0 0 1 16 6.5V8"/></svg>';
  var SVG_BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';
  var SVG_REFRESH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11.5A8 8 0 1 0 17.7 17.2"/><path d="M20 4.5v7h-7"/></svg>';
  var SVG_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';

  var ui = {
    host: null, root: null, wrap: null, pop: null, sc: null, grid: null, ed: null, ft: null,
    ttl: null, st: null, btnEdit: null, btnAll: null, btnDone: null, btnBack: null, btnRetry: null,
    open: false, embed: false, edit: false, view: 'grid', anchor: null, tiles: {}, addTile: null,
    closeT: 0, noClickUntil: 0, lastFocus: null, placeRaf: 0
  };

  // `into`: the element LifeHub.mount draws in; none = the popup panel.
  function build(into) {
    var host = el('div');
    host.id = 'a1-lifehub-panel';
    host.setAttribute('data-no-hoverfx', '');
    host.style.cssText = into ? 'display:block;'
      : 'position:fixed;inset:0;z-index:2147482600;display:none;pointer-events:none;';
    var ac0 = accentFor(AP, null);
    if (ac0) host.style.setProperty('--lh-ac', ac0);
    host.toggleAttribute('data-veda', AP === 'veda');
    var root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + PANEL_CSS + '</style>' +
      '<div class="wrap' + (into ? ' pg' : '') + '">' +
        '<div class="bd" style="pointer-events:auto"></div>' +
        '<div class="pop" role="' + (into ? 'region' : 'dialog') + '" aria-label="A1 apps" tabindex="-1" style="pointer-events:auto">' +
          '<div class="grab"></div>' +
          '<div class="hd">' +
            '<button class="ib back" type="button" aria-label="Back" hidden>' + SVG_BACK + '</button>' +
            '<div class="ttl">' + lhTitle() + '</div><span class="st" aria-live="polite"></span>' +
            '<button class="ib rf" type="button" aria-label="Retry connection" title="Retry now" hidden>' + SVG_REFRESH + '</button>' +
            '<button class="ib openall-btn" type="button" aria-label="Open all apps" title="Open all apps">' + SVG_OPENALL + '</button>' +
            '<button class="ib edit-btn" type="button" aria-label="Edit apps" title="Edit apps">' + SVG_PENCIL + '</button>' +
            '<button class="done" type="button" hidden>Done</button>' +
          '</div>' +
          '<div class="sc"><div class="grid"></div><div class="ed" hidden></div></div>' +
          '<div class="ft" hidden><span class="hint">Drag to reorder · tap to edit · v' + VERSION + '</span><div class="fb"><button class="b sm setdef" type="button">Set as default</button><button class="b sm reset" type="button">Reset</button></div></div>' +
        '</div>' +
      '</div>';
    (into || document.body).appendChild(host);

    ui.host = host; ui.root = root;
    ui.wrap = root.querySelector('.wrap');
    ui.pop = root.querySelector('.pop');
    ui.sc = root.querySelector('.sc');
    ui.grid = root.querySelector('.grid');
    ui.ed = root.querySelector('.ed');
    ui.ft = root.querySelector('.ft');
    ui.ttl = root.querySelector('.ttl');
    ui.st = root.querySelector('.st');
    ui.btnRetry = root.querySelector('.rf');
    ui.btnRetry.addEventListener('click', function () { retry(S, true); });
    ui.btnEdit = root.querySelector('.edit-btn');
    ui.btnAll = root.querySelector('.openall-btn');
    ui.btnAll.addEventListener('click', openAll);
    ui.btnDone = root.querySelector('.done');
    ui.btnBack = root.querySelector('.back');

    // Nothing inside LifeHub reaches the program underneath: its document
    // listeners ("click outside closes my menu", shortcuts) never see these.
    ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend',
     'keydown', 'keyup', 'keypress', 'contextmenu', 'input', 'change', 'focusin', 'focusout'].forEach(function (t) {
      host.addEventListener(t, function (e) { e.stopPropagation(); });
    });

    var bd = root.querySelector('.bd');
    // Dismissed the instant the finger (or button) goes DOWN outside — waiting
    // for the lift, or worse for the synthesized click, is the delay that read
    // as lag. The backdrop, now invisible, stays hit-testable until that same
    // pointer is released and its click has fired (see settleClose), so the
    // tap still can never reach whatever is underneath.
    bd.addEventListener('pointerdown', function (e) { e.preventDefault(); close(false, true); });
    function release() { if (ui.holdBd) setTimeout(function () { ui.holdBd = false; settleClose(); }, 80); }
    bd.addEventListener('pointerup', release);
    bd.addEventListener('pointercancel', release);
    // Belt and braces: an invisible backdrop left catching touches would freeze
    // the program, so the release is also heard on window (capture phase, ahead
    // of anything that could stop it) and there is a hard cap.
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    bd.addEventListener('click', function (e) { e.preventDefault(); close(); });
    bd.addEventListener('wheel', function (e) { e.preventDefault(); }, { passive: false });
    bd.addEventListener('touchmove', function (e) { e.preventDefault(); }, { passive: false });

    ui.btnEdit.addEventListener('click', function () { setEdit(true); });
    ui.btnDone.addEventListener('click', function () { setEdit(false); });
    ui.btnBack.addEventListener('click', function () { closeEditor(); });
    var reset = root.querySelector('.reset');
    reset.addEventListener('click', function () {
      if (!reset.classList.contains('warn')) {
        reset.classList.add('warn'); reset.textContent = 'Reset to defaults?';
        setTimeout(function () { reset.classList.remove('warn'); reset.textContent = 'Reset'; }, 3500);
        return;
      }
      reset.classList.remove('warn'); reset.textContent = 'Reset';
      commit(S, replaceOp(defsOf(S)));
    });

    var setdef = root.querySelector('.setdef');
    setdef.addEventListener('click', function () {
      if (!setdef.classList.contains('pri')) {
        setdef.classList.add('pri'); setdef.textContent = 'Use current apps?';
        setTimeout(function () { setdef.classList.remove('pri'); setdef.textContent = 'Set as default'; }, 3500);
        return;
      }
      setdef.classList.remove('pri');
      S.userDef = clone(S.apps);
      S.defPending = clone(S.userDef);
      saveCache(S);
      scheduleWrite(S);
      setdef.textContent = 'Default saved';
      setTimeout(function () { setdef.textContent = 'Set as default'; }, 1800);
    });

    ui.pop.addEventListener('keydown', onKey);
    armSheetSwipe();
  }

  function setStatus(st, s) {
    st.status = s;
    if (st !== S || !ui.st) return;
    ui.st.textContent = s === 'saving' ? 'Saving…' : s === 'offline' ? 'Offline' : s === 'retry' ? 'Connecting…' : '';
    ui.st.classList.toggle('bad', s === 'offline');
    ui.st.title = s === 'offline' ? 'Changes are kept here and sync when the connection is back.' : '';
    // The refresh button appears next to the pencil only while offline (and
    // while the retry it started is running), and spins during an attempt —
    // for at least one full turn, so a fast reconnect doesn't flicker.
    var busy = s === 'retry' || s === 'refresh';
    var b = ui.btnRetry;
    b.hidden = !(s === 'offline' || s === 'retry') || ui.view === 'ed';
    b.title = s === 'offline' ? 'Retry now' : 'Refresh';
    b.setAttribute('aria-label', s === 'offline' ? 'Retry connection' : 'Refresh apps');
    b.disabled = busy;
    clearTimeout(ui.spinT);
    if (busy) {
      if (!b.classList.contains('spin')) ui.spinAt = Date.now();
      b.classList.add('spin');
    } else {
      ui.spinT = setTimeout(function () { b.classList.remove('spin'); }, Math.max(0, 800 - (Date.now() - (ui.spinAt || 0))));
    }
  }

  function isSheet() { return !ui.embed && window.innerWidth < 600; }

  function place() {
    ui.placeRaf = 0;
    if (!ui.open || ui.embed) return;
    var sheet = isSheet(), pop = ui.pop, vw = window.innerWidth, vh = window.innerHeight;
    ui.wrap.classList.toggle('m', sheet);
    if (sheet) {
      pop.style.cssText = 'pointer-events:auto;max-height:' + Math.round(vh * 0.84) + 'px';
      return;
    }
    var r = ui.anchor ? ui.anchor.getBoundingClientRect() : { left: vw - 44, right: vw - 8, top: 8, bottom: 44 };
    var w = Math.min(336, vw - 16);
    var alignLeft = (r.left + r.right) / 2 < vw / 2;
    var left = alignLeft ? r.left - 6 : r.right - w + 6;
    left = Math.max(8, Math.min(left, vw - w - 8));
    var below = vh - r.bottom - 20, above = r.top - 20;
    var up = below < 300 && above > below;
    var maxH = Math.max(160, Math.min(580, up ? above : below));
    pop.classList.toggle('up', up);
    pop.classList.toggle('left', alignLeft);
    pop.style.cssText = 'pointer-events:auto;left:' + Math.round(left) + 'px;width:' + Math.round(w) + 'px;max-height:' + Math.round(maxH) + 'px;' +
      (up ? 'bottom:' + Math.round(vh - r.top + 8) + 'px;top:auto;' : 'top:' + Math.round(r.bottom + 8) + 'px;');
  }
  function queuePlace() { if (!ui.placeRaf) ui.placeRaf = requestAnimationFrame(place); }

  function onDocKey(e) {
    if (e.key === 'Escape' && ui.open) { e.stopPropagation(); e.preventDefault(); if (ui.view === 'ed') closeEditor(); else close(); }
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); if (ui.view === 'ed') closeEditor(); else close(); return; }
    if (ui.view !== 'grid') return;
    var keys = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 'd', ArrowUp: 'u' };
    if (!(e.key in keys)) return;
    var tiles = Array.prototype.slice.call(ui.grid.querySelectorAll('.t'));
    var i = tiles.indexOf(ui.root.activeElement);
    if (i < 0) return;
    var cols = getComputedStyle(ui.grid).gridTemplateColumns.split(' ').length || 3;
    var step = keys[e.key] === 'd' ? cols : keys[e.key] === 'u' ? -cols : keys[e.key];
    var j = Math.max(0, Math.min(tiles.length - 1, i + step));
    e.preventDefault();
    tiles[j].focus();
  }

  // The panel as part of the page: always open, nothing to dismiss (close()
  // leaves it alone). `scroller` is the page's element that scrolls it.
  function mount(into, scroller) {
    if (!into || ui.host) return false;
    ui.embed = true;
    build(into);
    if (scroller) ui.sc = scroller;
    ui.open = true;
    setEdit(false, true);
    setStatus(S, S.status);
    ensureSync(S);
    return true;
  }

  function open(anchor) {
    if (ui.embed) return;
    if (!ui.host) build();
    clearTimeout(ui.closeT);
    stopExit();
    ui.wrap.classList.remove('closing', 'css');
    ui.holdBd = false;
    ui.anchor = anchor || ui.anchor;
    ui.lastFocus = document.activeElement;
    ui.host.style.display = '';
    ui.open = true;
    pingExt();
    launchers.forEach(function (l) { if (l._btn) l._btn.setAttribute('aria-expanded', l === ui.anchor ? 'true' : 'false'); });
    // Every opening re-reads each web app's logo (see iconNode): forget what was
    // read last time and repaint, so a changed logo appears now.
    iconFresh = {};
    Object.keys(ui.tiles).forEach(function (id) { ui.tiles[id]._sig = ''; });
    setEdit(false, true);
    place();
    render();
    setStatus(S, S.status);
    // Reopening while offline is itself a reason to try again right away.
    if (S.status === 'offline') retry(S); else ensureSync(S);
    window.addEventListener('resize', queuePlace);
    window.addEventListener('scroll', queuePlace, true);
    document.addEventListener('keydown', onDocKey, true);
    try { ui.pop.focus({ preventScroll: true }); } catch (e) {}
  }

  // `instant` skips the exit animation — used when leaving for another tab,
  // where the page is backgrounded and its timers throttled. `byPointer`: the
  // close came from a press on the backdrop, which must keep catching that
  // press until it is released (see the backdrop listeners in build()).
  function settleClose() {
    if (ui.open || ui.holdBd || !ui.animDone) return;
    ui.host.style.display = 'none';
    ui.wrap.classList.remove('closing', 'css');
    stopExit();
  }
  // The dismiss (Tony, 2026-11-17: "laggy" on phones while the pop-in was smooth).
  // It used to be a class flip into CSS transitions: the flip restyled the whole
  // panel before the first frame, and the curve (.4,0,.2,1) starts at zero speed,
  // so the sheet sat still, then lurched. Now: one compositor animation per layer,
  // started from wherever the sheet is (mid-swipe too), on a sheet curve that
  // moves from the first frame. Returns its length in ms, or 0 (no WAAPI).
  function exitAnim() {
    var pop = ui.pop, bd = ui.root.querySelector('.bd');
    if (!pop.animate || !bd) return 0;
    var sheet = ui.wrap.classList.contains('m');
    var from = getComputedStyle(pop).transform;
    if (!from || from === 'none') from = 'translateY(0)';
    pop.style.transition = 'none'; pop.style.transform = '';
    var dur = sheet ? 240 : 140, ease = sheet ? 'cubic-bezier(.32,.72,0,1)' : 'cubic-bezier(.2,.8,.2,1)';
    var opt = { duration: dur, easing: ease, fill: 'forwards' };
    ui.exitA = [
      pop.animate(sheet ? [{ transform: from }, { transform: 'translateY(100%)' }]
        : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.97)' }], opt),
      bd.animate([{ opacity: 1 }, { opacity: 0 }], opt)
    ];
    return dur;
  }
  function stopExit() {
    if (!ui.exitA) return;
    ui.exitA.forEach(function (a) { try { a.cancel(); } catch (e) {} });
    ui.exitA = null;
    if (ui.pop) ui.pop.style.transition = '';
  }
  function close(instant, byPointer) {
    if (!ui.open) return;
    if (D) endDrag(true);
    if (ui.embed) return;
    if (ui.view === 'ed') closeEditor(true);
    ui.open = false;
    // Focus goes back to the launcher only for keyboard users; after a tap it
    // is pointless work (and on some phones a visible focus flash).
    var hadFocus = !byPointer && ui.root.activeElement != null;
    ui.holdBd = !!byPointer;
    if (ui.holdBd) setTimeout(function () { ui.holdBd = false; settleClose(); }, 1500);
    // The slide goes first: this frame must only start the animation. Touching
    // the host page (aria on its launcher buttons) invalidates ITS styles, which
    // on a heavy page costs a frame or two — felt as a hitch at the start of
    // the dismiss. That bookkeeping now waits until the first frame is out.
    if (instant === true || document.visibilityState !== 'visible') {
      ui.holdBd = false;
      ui.host.style.display = 'none';
      afterClose(hadFocus);
    } else {
      ui.animDone = false;
      var dur = exitAnim();
      ui.wrap.classList.add('closing');
      if (!dur) { ui.wrap.classList.add('css'); dur = 180; }
      ui.closeT = setTimeout(function () { ui.animDone = true; settleClose(); }, dur + 10);
      requestAnimationFrame(function () { setTimeout(function () { afterClose(hadFocus); }, 0); });
    }
  }
  function afterClose(hadFocus) {
    if (ui.open) return;   // reopened before this ran: those listeners are live again
    launchers.forEach(function (l) { if (l._btn) l._btn.setAttribute('aria-expanded', 'false'); });
    window.removeEventListener('resize', queuePlace);
    window.removeEventListener('scroll', queuePlace, true);
    document.removeEventListener('keydown', onDocKey, true);
    if (hadFocus && ui.anchor && ui.anchor._btn && ui.anchor.isConnected && !ui.anchor.hidden) {
      try { ui.anchor._btn.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function setEdit(on, quiet) {
    ui.edit = !!on;
    if (ui.view === 'ed' && !quiet) closeEditor(true);
    ui.wrap.classList.toggle('edit', ui.edit);
    ui.btnEdit.hidden = ui.edit || ui.view === 'ed';
    ui.btnAll.hidden = ui.btnEdit.hidden;
    ui.btnDone.hidden = !ui.edit || ui.view === 'ed';
    ui.ft.hidden = !ui.edit || ui.view === 'ed';
    ui.ttl.textContent = ui.edit ? 'Edit apps' : lhTitle();
    ui.tiles = ui.tiles || {};
    render();
  }

  /* ── Grid ────────────────────────────────────────────────────────────── */
  // An A1 program's page on either host (A1's, or the private repo's) gets its
  // built-in icon: exact, instant, and needs no network. The private host can't
  // be read by the lifehub-icon worker (a Cloudflare worker may not fetch
  // another workers.dev worker on its account), so without this an automatic
  // Everwell tile showed that host's /favicon.ico instead of Everwell's mark.
  // Programs served from Veda's Cloudflare site are not under A1's or the
  // private host, so they are named by address. Without this their tiles drew
  // the page's favicon at 26px inside a bordered tile, smaller than every
  // built-in mark. RiftLab has its own site too.
  var HOSTED_ICONS = [
    { re: /^https?:\/\/riftlab\.av1\.workers\.dev(?=[\/?#]|$)/i, key: 'riftlab' },
    { re: /^https?:\/\/orca\.vedapatel05\.workers\.dev(?=[\/?#]|$)/i, key: 'orca' },
    { re: /^https?:\/\/reserv\.vedapatel05\.workers\.dev(?=[\/?#]|$)/i, key: 'reserv' },
    { re: /^https?:\/\/tradeboard\.vedapatel05\.workers\.dev\/studyos(?=[\/?#]|$)/i, key: 'studyos' }
  ];
  function hostedIconFor(url) {
    for (var i = 0; i < HOSTED_ICONS.length; i++) if (HOSTED_ICONS[i].re.test(String(url || ''))) return HOSTED_ICONS[i].key;
    return '';
  }
  function a1IconFor(url) {
    var hk = hostedIconFor(url);
    if (hk) return hk;
    var m = /\/([a-z0-9_-]+)\.html?(?:[?#]|$)/i.exec(String(url || ''));
    if (!m || !ICONS[m[1].toLowerCase()]) return '';
    var k = destKey(url);
    return (k.indexOf(destKey(BASE)) === 0 || k.indexOf(destKey(PRIV)) === 0) ? m[1].toLowerCase() : '';
  }
  // A local program gets its built-in icon by file name (Tony, 2026-10-13: a
  // Shield tile on shield-agent.exe showed an "S"): shield-agent.exe and a
  // Shield.lnk shortcut are Shield's, as is the old shieldopen: hand-off.
  function localIconFor(url) {
    var u = String(url || '');
    if (/^shieldopen:/i.test(u)) return 'shield';
    if (!isLocalPath(u)) return '';
    var f = u.split(/[\\/]/).pop().replace(/\.(exe|lnk|url|bat|cmd)$/i, '').replace(/[-_ ]?(agent|app|desktop)$/i, '').toLowerCase();
    return f !== 'link' && ICONS[f] ? f : '';
  }
  function iconNode(a, cls) {
    var d = el('span', cls || 'ic');
    var ic = a.icon || '';
    var key = /^a1:/.test(ic) ? ic.slice(3) : '';
    // Automatic, or a built-in icon that no longer exists: the program's own.
    var auto = !ic || ic === 'auto' || (key && !ICONS[key]);
    if (auto) key = a1IconFor(a.url) || localIconFor(a.url);
    // These are always their own mark, even if the tile stored a site icon.
    else if (hostedIconFor(a.url)) key = hostedIconFor(a.url);
    if (key && ICONS[key]) { d.innerHTML = iconSvg(key); return d; }
    var cands = [];
    if (/^https?:\/\//i.test(ic) || /^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(ic)) cands.push(ic);
    else if (auto && isWeb(a.url)) { d.classList.add('site'); cands = siteIcons(a.url); }
    if (cands.length) {
      var img = new Image(), n = 0;
      img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer'; img.draggable = false;
      var next = function () {
        if (n < cands.length) { img.src = cands[n++]; return; }
        // Nothing loaded: the program's built-in icon, if it has one, before a letter.
        var fk = a1IconFor(a.url) || localIconFor(a.url);
        if (fk && ICONS[fk]) { d.className = cls || 'ic'; d.innerHTML = iconSvg(fk); return; }
        d.className = (cls || 'ic') + ' mono'; d.textContent = initial(a);
      };
      img.onerror = next;
      // A 1x1/blank answer is a miss too (some icon services return one for unknown sites).
      img.onload = function () { if (img.naturalWidth < 2 && n < cands.length) next(); };
      d.appendChild(img);
      // The page's own declared icon (<link rel=icon>) is the real logo; it can be read
      // when the site allows cross-origin reads (GitHub Pages does). Until then, services.
      // The last one found paints at once, and every opening of the panel reads the
      // page again, so a logo the program changed shows up on the next open.
      var base = cands, k = pageKey(a.url), fixed = pageIcons[k];
      if (fixed) cands = fixed.concat(base);
      if (!iconFresh[k]) discoverIcon(a.url, function (list) {
        if (!list || !list.length || JSON.stringify(list) === JSON.stringify(fixed || [])) return;
        if (img.isConnected !== false) { cands = list.concat(base); n = 0; next(); }
      });
      next();
      return d;
    }
    d.classList.add('mono');
    d.textContent = initial(a);
    return d;
  }
  // Icon candidates for a web page, best first: path-aware (so github.io/<project>/ works),
  // then the host's favicon.ico, then the host-wide services.
  function siteIcons(u) {
    var x; try { x = new URL(u); } catch (e) { return []; }
    return [
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=64&url=' + encodeURIComponent(x.origin + x.pathname),
      x.origin + '/favicon.ico',
      'https://icons.duckduckgo.com/ip3/' + x.hostname + '.ico',
      'https://www.google.com/s2/favicons?sz=64&domain=' + encodeURIComponent(x.hostname)
    ];
  }
  var pageIcons = {}, pageIconWait = {}, iconFresh = {};   // iconFresh: pages read since the panel opened
  function pageKey(u) { try { var x = new URL(u); return x.origin + x.pathname; } catch (e) { return String(u); } }
  try { pageIcons = JSON.parse(localStorage.getItem('lh_pageicons') || '{}') || {}; } catch (e) { pageIcons = {}; }
  function discoverIcon(u, cb) {
    var k = pageKey(u);
    iconFresh[k] = 1;
    if (pageIconWait[k]) { pageIconWait[k].push(cb); return; }
    pageIconWait[k] = [cb];
    var done = function (list) {
      var w = pageIconWait[k]; delete pageIconWait[k];
      if (list && list.length) {
        pageIcons[k] = list;
        try { localStorage.setItem('lh_pageicons', JSON.stringify(pageIcons)); } catch (e) {}
      }
      (w || []).forEach(function (f) { try { f(list); } catch (e) {} });
    };
    // Most sites send no CORS header, so the browser can't read their HTML. The
    // lifehub-icon worker reads the page and returns its declared icon links (public
    // pages only, links only); a direct read is the fallback.
    var routes = [
      function (x) { return 'https://lifehub-icon.av1.workers.dev/?u=' + encodeURIComponent(x); },
      function (x) { return x; }
    ];
    var parse = function (html) {
      var out = [], best = [], re = /<link\b[^>]*>/gi, m;
      while ((m = re.exec(html || ''))) {
        var tag = m[0], rel = /\brel\s*=\s*["']([^"']*)["']/i.exec(tag), hr = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
        if (!rel || !hr || !/\bicon\b/i.test(rel[1])) continue;
        var abs; try { abs = new URL(hr[1].replace(/&amp;/g, '&'), u).href; } catch (e) { continue; }
        if (abs.length > 30000) continue;
        (/apple-touch/i.test(rel[1]) ? best : out).push(abs);
      }
      return out.concat(best);
    };
    var guess = null;
    var tryRoute = function (i) {
      if (i >= routes.length) { done(guess); return; }
      var ctl = window.AbortController ? new AbortController() : null;
      var to = setTimeout(function () { if (ctl) ctl.abort(); }, 7000);
      // no-store: the worker's answer carries a day of max-age, and a cached copy is
      // exactly the stale logo this read is here to replace.
      fetch(routes[i](u), { mode: 'cors', credentials: 'omit', cache: 'no-store', signal: ctl ? ctl.signal : undefined })
        .then(function (r) { return r.ok ? r.text() : ''; })
        .then(function (html) {
          clearTimeout(to);
          var list, read = true;
          if (i === 0) {
            try {
              var j = JSON.parse(html);
              list = (j.icons || []).filter(function (x) { return typeof x === 'string'; });
              read = j.read !== false;
            } catch (e) { list = []; }
          } else list = parse(html);
          // The worker answers with /favicon.ico alone when it could not read the
          // page. That is a guess, so the page itself is asked first, and the
          // guess is kept only if that read finds nothing either.
          if (list.length && !read) { guess = list; tryRoute(i + 1); }
          else if (list.length) done(list);
          else tryRoute(i + 1);
        }).catch(function () { clearTimeout(to); tryRoute(i + 1); });
    };
    try { tryRoute(0); } catch (e) { done(null); }
  }
  function initial(a) { return (String(a.name || '?').trim().charAt(0) || '?').toUpperCase(); }

  function makeTile(id) {
    var t = el('button', 't');
    t.type = 'button';
    t.dataset.id = id;
    t.draggable = false;
    armTile(t);
    return t;
  }
  function paintTile(t, a) {
    t.textContent = '';
    t.appendChild(iconNode(a));
    t.appendChild(el('span', 'nm', a.name));
    var eb = el('span', 'eb'); eb.innerHTML = SVG_PENCIL; t.appendChild(eb);
    var here = isHere(normUrl(a.url));
    if (!here && typeof CFG.here === 'function') { try { here = !!CFG.here(clone(a)); } catch (e) {} }
    t.classList.toggle('here', here);
    t.classList.toggle('off', !!a.hidden);
    t.title = ui.edit ? 'Edit ' + a.name : here ? a.name + ' — you are here' : a.name;
    t.setAttribute('aria-label', (ui.edit ? 'Edit ' : 'Open ') + a.name + (a.hidden ? ' (hidden)' : ''));
  }

  function render() {
    if (!ui.open || D || ui.view !== 'grid') return;
    var list = S.apps.filter(function (a) { return !tonyOnly(a) && (ui.edit || (!a.hidden && (CAN_LOCAL || !isLocalPath(normUrl(a.url))))); });
    var grid = ui.grid, keep = {}, i = 0;
    list.forEach(function (a) {
      var t = ui.tiles[a.id];
      if (!t) t = ui.tiles[a.id] = makeTile(a.id);
      var sig = [a.name, a.icon, a.url, a.hidden, ui.edit].join('');
      if (t._sig !== sig) { paintTile(t, a); t._sig = sig; }
      keep[a.id] = 1;
      if (grid.children[i] !== t) grid.insertBefore(t, grid.children[i] || null);
      i++;
    });
    Object.keys(ui.tiles).forEach(function (id) {
      if (!keep[id]) { var t = ui.tiles[id]; if (t.parentNode) t.parentNode.removeChild(t); if (!byId(S.apps, id)) delete ui.tiles[id]; }
    });
    var empty = grid.querySelector('.empty');
    if (!list.length && !ui.edit) {
      if (!empty) { empty = el('div', 'empty', 'No apps yet — tap the pencil to add one.'); grid.appendChild(empty); }
    } else if (empty) empty.remove();
    if (ui.edit) {
      if (!ui.addTile) {
        var at = el('button', 't add');
        at.type = 'button';
        at.setAttribute('aria-label', 'Add an app');
        var ic = el('span', 'ic'); ic.innerHTML = SVG_PLUS;
        at.appendChild(ic); at.appendChild(el('span', 'nm', 'Add'));
        at.addEventListener('click', function () { openEditor(null); });
        ui.addTile = at;
      }
      grid.appendChild(ui.addTile);
    } else if (ui.addTile && ui.addTile.parentNode) ui.addTile.parentNode.removeChild(ui.addTile);
  }

  function onTileClick(e) {
    var t = e.currentTarget;
    if (Date.now() < ui.noClickUntil || D) { e.preventDefault(); return; }
    var a = byId(S.apps, t.dataset.id);
    if (!a) return;
    if (ui.edit) openEditor(a.id);
    else launch(a, S);
  }

  // `st` is the list the app came from: the panel's (S) or a host's (LifeHub.launch).
  function launch(a, st) {
    st = st || S;
    var url = normUrl(a.url);
    if (!url) { if (st === S && ui.open) openEditor(a.id); return; }
    if (isHere(url)) { close(); return; }
    if (isLocalPath(url)) { close(true); openLocal(a, url, st); return; }
    if (!isWeb(url)) {
      // Another program's protocol (shieldopen:, …): hand it to the OS, the
      // same way TaskHub hands local paths to Shield.
      close(true);
      try { location.href = url; } catch (e) {}
      return;
    }
    var key = a.tab || ('lh_' + a.id);
    if (typeof CFG.openTab === 'function') {
      try { if (CFG.openTab(url, storeKey(key), clone(a))) { close(true); return; } } catch (e) {}
    }
    if (tabExtOk) {
      // Desktop with the Vault extension: it sees every tab — opened by hand,
      // restored after a restart, on either origin — so it switches to the
      // app's tab if there is one and opens it only if there is not.
      try {
        window.postMessage({ source: 'a1-tabs', action: 'focusOrOpen', url: url, key: storeKey(key) }, location.origin);
        close(true);
        return;
      } catch (e) {}
    }
    var w = null;
    try { w = openTab(url, key); } catch (e) { w = null; }
    if (!w) {
      // Blocked: a real anchor with the SAME target name, so even this path
      // lands in the paired tab (no rel=noopener — it would break the name).
      try {
        var an = document.createElement('a');
        an.href = keyed(url, key); an.target = tabName(key);
        document.body.appendChild(an); an.click(); document.body.removeChild(an);
      } catch (e) {}
    }
    close(true);
  }

  /* ── Open all ─────────────────────────────────────────────────────────────
     Every visible web app, in grid order (left to right, top down — S.apps IS
     that order, so a rearrange reorders this too). Programs on this PC and the
     page you are already on are skipped. With the Vault extension (desktop) the
     tabs land as one purple tab group, through the same bridge Vault's "Open
     all" uses; a page can't make a tab group itself. Without it — every phone,
     any browser lacking the extension — they open as separate tabs. A second
     Open all REPLACES the first (`replace`): the extension closes the earlier
     LifeHub groups' tabs, keeping only tabs dragged or opened into them, and
     a group left empty disappears. Whether the
     extension is there is learned ahead of the click (its answer is async, and
     a plain window.open is only allowed inside the click itself). */
  // tabExtOk: the extension build can also switch to an app's existing tab
  // (launch). Asked separately, so an older build never swallows a tap.
  // tabShowOk: it can also show that tab an address's #fragment (LifeHub.showTab).
  var extOk = false, tabExtOk = false, tabShowOk = false;
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== window || !d || d.source !== 'vault-extension') return;
    if (d.action === 'aiLaunchPong') extOk = !!d.ok;
    if (d.action === 'tabPong') { tabExtOk = !!d.ok; tabShowOk = !!(d.ok && d.show); }
  });
  // Every ping starts from "no extension": a bridge orphaned by an extension
  // reload or update (it happens overnight; 2026-11-03) never answers, and a
  // stale yes would hand every tap to it — nothing opens until a refresh.
  // Without a yes, taps use openTab, which always works.
  function pingExt() {
    extOk = false; tabExtOk = false; tabShowOk = false;
    try { window.postMessage({ source: 'tradehub-vault', action: 'aiLaunchPing' }, location.origin); } catch (e) {}
    try { window.postMessage({ source: 'a1-tabs', action: 'tabPing' }, location.origin); } catch (e) {}
  }
  // Also after load (the extension's bridge starts at document_idle): hosts
  // call LifeHub.launch without ever opening the panel. And again whenever the
  // page comes back (wake from sleep, tab switch, back/forward cache).
  if (document.readyState === 'complete') setTimeout(pingExt, 300);
  else window.addEventListener('load', function () { setTimeout(pingExt, 300); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') pingExt(); });
  window.addEventListener('pageshow', function (e) { if (e.persisted) pingExt(); });
  function openAll() {
    var all = S.apps.filter(function (a) { return !a.hidden && !tonyOnly(a); }).map(function (a) {
      return { a: a, url: normUrl(a.url) };
    }).filter(function (x) { return x.url && isWeb(x.url); });
    if (all.length && typeof CFG.openGroup === 'function') {
      try { if (CFG.openGroup(all.map(function (x) { return x.url; }))) { close(true); return; } } catch (e) {}
    }
    // The program you're on is already open: with the extension it is pulled
    // into the group at its grid position; without, it is just left alone.
    var items = [], adoptPos = null;
    all.forEach(function (x) {
      if (isHere(x.url)) { if (adoptPos === null) adoptPos = items.length; } else items.push(x);
    });
    if (!items.length && (!extOk || adoptPos === null)) { close(); return; }
    if (extOk) {
      // Every app goes in, even one already open under its tab key (MAGI
      // always is: it names itself): the extension closes the earlier
      // group's copy, so skipping it here only left it out of the new group.
      try {
        window.postMessage({ source: 'vault-page', action: 'openLinkGroup', urls: items.map(function (x) { return x.url; }),
          name: 'LifeHub', color: '#a855f7', adoptPos: adoptPos, replace: true }, location.origin);
      } catch (e) {}
    } else {
      items.forEach(function (x) {
        var key = x.a.tab || ('lh_' + x.a.id);
        try { openTab(x.url, key, true); } catch (e) {}
      });
    }
    close(true);
  }

  // A program on this PC. Inside the Shield agent the host starts it itself;
  // anywhere else it goes to the agent as an opaque id, exactly as TaskHub's
  // local-path buttons do (index.html _doOpen). If Shield isn't installed or
  // running, nothing visible happens — the same as any unhandled protocol.
  function openLocal(a, path, st) {
    if (typeof CFG.openLocal === 'function') {
      try { if (CFG.openLocal(path, clone(a))) return; } catch (e) {}
    }
    try { location.href = 'shieldopen:' + localKey((st || S).profile, a.id); } catch (e) {}
  }

  /* ── Drag to reorder ──────────────────────────────────────────────────────
     Mouse/pen: press and move 6px. Touch: hold 280ms, then drag — a finger
     that moves first is scrolling, and scrolling is left alone. Everything
     happens in the DOM; the store hears about it once, on drop. */
  var D = null, P = null, T = null;

  function armTile(t) {
    t.addEventListener('click', onTileClick);
    t.addEventListener('pointerdown', onPD);
    t.addEventListener('touchstart', onTS, { passive: true });
    t.addEventListener('touchmove', onTM, { passive: false });
    t.addEventListener('touchend', onTE, { passive: false });
    t.addEventListener('touchcancel', onTC);
    t.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    t.addEventListener('dragstart', function (e) { e.preventDefault(); });
  }

  // Move/up are heard on window in the CAPTURE phase: the dragged tile is
  // re-inserted as it travels, which silently drops pointer capture, and the
  // panel stops bubbling events at its edge — capture on window sees them
  // before either can get in the way.
  function onPD(e) {
    if (e.pointerType === 'touch' || e.button !== 0 || D) return;
    var t = e.currentTarget;
    P = { t: t, x: e.clientX, y: e.clientY, id: e.pointerId };
    window.addEventListener('pointermove', onPM, true);
    window.addEventListener('pointerup', onPU, true);
    window.addEventListener('pointercancel', onPU, true);
  }
  function onPM(e) {
    if (!P || e.pointerId !== P.id) return;
    if (!D) {
      if (Math.abs(e.clientX - P.x) + Math.abs(e.clientY - P.y) < 6) return;
      beginDrag(P.t, P.x, P.y);
    }
    e.preventDefault();
    moveDrag(e.clientX, e.clientY);
  }
  function onPU(e) {
    if (!P || e.pointerId !== P.id) return;
    window.removeEventListener('pointermove', onPM, true);
    window.removeEventListener('pointerup', onPU, true);
    window.removeEventListener('pointercancel', onPU, true);
    P = null;
    if (D) { endDrag(e.type === 'pointercancel'); ui.noClickUntil = Date.now() + 350; }
  }

  function onTS(e) {
    if (e.touches.length !== 1 || D) { cancelPress(); return; }
    var p = e.touches[0], t = e.currentTarget;
    T = { t: t, x: p.clientX, y: p.clientY };
    T.timer = setTimeout(function () {
      if (!T || T.moved) return;
      T.timer = 0;
      beginDrag(T.t, T.x, T.y);
      try { navigator.vibrate && navigator.vibrate(8); } catch (err) {}
    }, 280);
  }
  function onTM(e) {
    if (!T) return;
    var p = e.touches[0];
    if (D) { e.preventDefault(); moveDrag(p.clientX, p.clientY); return; }
    if (Math.abs(p.clientX - T.x) + Math.abs(p.clientY - T.y) > 10) { T.moved = true; cancelPress(); }
  }
  function onTE(e) {
    var had = !!D;
    cancelPress();
    if (had) { e.preventDefault(); endDrag(false); ui.noClickUntil = Date.now() + 350; }
  }
  function onTC() { var had = !!D; cancelPress(); if (had) endDrag(false); }
  function cancelPress() { if (T && T.timer) clearTimeout(T.timer); T = null; }

  function gridTiles() { return Array.prototype.slice.call(ui.grid.querySelectorAll('.t:not(.add)')); }
  function gridOrder() { return gridTiles().map(function (t) { return t.dataset.id; }); }

  function beginDrag(t, x, y) {
    if (ui.view !== 'grid') return;
    beginBusy();
    var r = t.getBoundingClientRect();
    var g = t.cloneNode(true);
    g.className = 't ghost';
    g.removeAttribute('title');
    g.style.left = r.left + 'px'; g.style.top = r.top + 'px';
    g.style.width = r.width + 'px'; g.style.height = r.height + 'px';
    ui.wrap.appendChild(g);
    D = { t: t, g: g, ox: x - r.left, oy: y - r.top, l0: r.left, t0: r.top, x: x, y: y, start: gridOrder(), raf: 0 };
    t.classList.add('ph');
    ui.pop.classList.add('dragging');
    g.style.transform = 'scale(1.06)';
    autoScroll();
  }

  function moveDrag(x, y) {
    if (!D) return;
    D.x = x; D.y = y;
    D.g.style.transform = 'translate(' + (x - D.ox - D.l0) + 'px,' + (y - D.oy - D.t0) + 'px) scale(1.06)';
    retarget();
  }

  // Hit-test against each tile's LAYOUT slot (offsetLeft/Top ignore
  // transforms), not where it is drawn: mid-slide a neighbor is still painted
  // under the pointer, and testing that would bounce the order back and forth.
  function retarget() {
    var g = ui.grid.getBoundingClientRect();
    var px = D.x - g.left, py = D.y - g.top;
    var tiles = gridTiles(), over = null;
    for (var i = 0; i < tiles.length; i++) {
      var n = tiles[i];
      if (px >= n.offsetLeft && px < n.offsetLeft + n.offsetWidth && py >= n.offsetTop && py < n.offsetTop + n.offsetHeight) { over = n; break; }
    }
    if (!over || over === D.t) return;
    var from = tiles.indexOf(D.t), to = tiles.indexOf(over);
    if (from < 0 || to < 0) return;
    flip(function () { ui.grid.insertBefore(D.t, to > from ? over.nextSibling : over); });
  }

  // FLIP: remember where every tile was, move one, then animate each from its
  // old spot to its new one — so the grid slides rather than jumps.
  function flip(mutate) {
    var tiles = gridTiles(), first = [];
    tiles.forEach(function (n) { first.push(n.getBoundingClientRect()); });
    mutate();
    tiles.forEach(function (n, i) {
      var a = first[i], b = n.getBoundingClientRect();
      var dx = a.left - b.left, dy = a.top - b.top;
      if (!dx && !dy) return;
      n.style.transition = 'none';
      n.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
      void n.offsetWidth;
      n.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)';
      n.style.transform = '';
      clearTimeout(n._ft);
      n._ft = setTimeout(function () { n.style.transition = ''; }, 220);
    });
  }

  function autoScroll() {
    if (!D) return;
    var r = ui.sc.getBoundingClientRect(), edge = 44, v = 0;
    if (D.y < r.top + edge) v = -Math.ceil((r.top + edge - D.y) / 4);
    else if (D.y > r.bottom - edge) v = Math.ceil((D.y - (r.bottom - edge)) / 4);
    if (v) { var before = ui.sc.scrollTop; ui.sc.scrollTop += v; if (ui.sc.scrollTop !== before) retarget(); }
    D.raf = requestAnimationFrame(autoScroll);
  }

  function endDrag(canceled) {
    var d = D;
    if (!d) return;
    D = null;
    cancelAnimationFrame(d.raf);
    ui.pop.classList.remove('dragging');
    var order = gridOrder();
    if (canceled) {
      // Put the tiles back as they were; nothing is saved.
      d.start.forEach(function (id) { var t = ui.tiles[id]; if (t) ui.grid.appendChild(t); });
      if (ui.addTile && ui.addTile.parentNode) ui.grid.appendChild(ui.addTile);
    }
    var r = d.t.getBoundingClientRect();
    d.g.style.transition = 'transform .16s cubic-bezier(.2,.8,.2,1),box-shadow .16s';
    d.g.style.transform = 'translate(' + (r.left - d.l0) + 'px,' + (r.top - d.t0) + 'px) scale(1)';
    d.g.style.boxShadow = 'none';
    setTimeout(function () {
      if (d.g.parentNode) d.g.parentNode.removeChild(d.g);
      d.t.classList.remove('ph');
    }, 170);
    if (!canceled && order.join('\n') !== d.start.join('\n')) commit(S, reorderOp(order));
    endBusy();
    render();
  }

  /* ── Sheet: swipe the header down to dismiss ─────────────────────────── */
  function armSheetSwipe() {
    var hd = ui.root.querySelector('.hd'), grab = ui.root.querySelector('.grab'), y0 = null, dy = 0;
    function start(e) { if (!isSheet() || e.touches.length !== 1 || (e.target.closest && e.target.closest('button'))) return; y0 = e.touches[0].clientY; dy = 0; ui.pop.style.transition = 'none'; }
    function move(e) {
      if (y0 == null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      ui.pop.style.transform = 'translateY(' + dy + 'px)';
      e.preventDefault();
    }
    function end() {
      if (y0 == null) return;
      y0 = null;
      // A long enough pull dismisses from where the finger left it (exitAnim reads it).
      if (dy > 70) { close(); return; }
      ui.pop.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)';
      ui.pop.style.transform = '';
      setTimeout(function () { ui.pop.style.transition = ''; }, 220);
    }
    [hd, grab].forEach(function (n) {
      n.addEventListener('touchstart', start, { passive: true });
      n.addEventListener('touchmove', move, { passive: false });
      n.addEventListener('touchend', end);
      n.addEventListener('touchcancel', end);
    });
  }

  /* ── Editor ──────────────────────────────────────────────────────────── */
  function openEditor(id) {
    var a = id ? byId(S.apps, id) : null;
    if (id && !a) return;
    beginBusy();
    ui.view = 'ed';
    ui.editingId = id;
    var cur = a ? clone(a) : { id: '', name: '', url: '', icon: '', hidden: false };
    var iconSel = cur.icon && /^a1:/.test(cur.icon) && ICONS[cur.icon.slice(3)] ? cur.icon
      : (!cur.icon || cur.icon === 'auto') ? 'auto' : 'custom';

    var ed = ui.ed;
    ed.textContent = '';
    function field(label, input) {
      var f = el('label', 'fld');
      f.appendChild(el('span', 'lbl', label));
      f.appendChild(input);
      return f;
    }
    var nameIn = el('input', 'in'); nameIn.type = 'text'; nameIn.maxLength = 40; nameIn.value = cur.name;
    nameIn.placeholder = 'Name'; nameIn.autocomplete = 'off'; nameIn.spellcheck = false;
    var urlIn = el('input', 'in'); urlIn.type = 'text'; urlIn.value = cur.url; urlIn.placeholder = 'https://…  or  C:\\…\\app.exe';
    // No inputmode=url: phone URL keyboards have no backslash for a path.
    urlIn.autocomplete = 'off'; urlIn.spellcheck = false; urlIn.setAttribute('autocapitalize', 'off');
    var urlNote = el('div', 'note', 'A program on a Windows PC — opens through the Shield desktop app.');
    function syncNote() { urlNote.hidden = !isLocalPath(normUrl(urlIn.value)); }
    urlIn.addEventListener('input', syncNote);
    syncNote();
    var imgIn = el('input', 'in'); imgIn.type = 'text'; imgIn.placeholder = 'Image link (https://… or data:image/…)';
    imgIn.value = iconSel === 'custom' ? cur.icon : ''; imgIn.autocomplete = 'off'; imgIn.spellcheck = false;
    imgIn.setAttribute('autocapitalize', 'off');
    var msg = el('div', 'msg');

    ed.appendChild(field('Name', nameIn));
    var linkF = field('Link', urlIn);
    linkF.appendChild(urlNote);
    ed.appendChild(linkF);

    var iconF = el('div', 'fld');
    iconF.appendChild(el('span', 'lbl', 'Icon'));
    var chips = el('div', 'chips');
    function chip(value, content, label) {
      var c = el('button', 'chip');
      c.type = 'button';
      c.dataset.v = value;
      c.setAttribute('aria-label', label);
      c.title = label;
      if (typeof content === 'string') { c.classList.add('txt'); c.textContent = content; } else c.appendChild(content);
      c.addEventListener('click', function () { iconSel = value; syncChips(); if (value === 'custom') imgIn.focus(); });
      chips.appendChild(c);
    }
    chip('auto', 'Auto', 'Automatic — the program’s own icon, or the site’s');
    ICON_KEYS.forEach(function (k) {
      if (k === 'tradehub' && S.profile === 'veda') return;
      if (k === 'riftlab' && S.profile === 'veda') return;   // Tony's alone too
      var s = el('span'); s.innerHTML = iconSvg(k);
      chip('a1:' + k, s.firstChild, k);
    });
    chip('custom', 'URL', 'Use an image link');
    iconF.appendChild(chips);
    iconF.appendChild(imgIn);
    ed.appendChild(iconF);
    function syncChips() {
      Array.prototype.forEach.call(chips.children, function (c) {
        var on = c.dataset.v === iconSel;
        c.classList.toggle('on', on);
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      imgIn.hidden = iconSel !== 'custom';
    }
    syncChips();

    var showRow = el('div', 'row');
    var sw = el('button', 'sw'); sw.type = 'button'; sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', cur.hidden ? 'false' : 'true');
    sw.setAttribute('aria-label', 'Show in LifeHub');
    sw.addEventListener('click', function () { sw.setAttribute('aria-checked', sw.getAttribute('aria-checked') === 'true' ? 'false' : 'true'); });
    showRow.appendChild(sw);
    showRow.appendChild(el('span', null, 'Show in LifeHub'));
    ed.appendChild(showRow);
    ed.appendChild(msg);

    var btns = el('div', 'btns');
    if (a) {
      var del = el('button', 'b dng', 'Delete'); del.type = 'button';
      del.addEventListener('click', function () {
        if (!del.classList.contains('sure')) {
          del.classList.add('sure'); del.textContent = 'Tap to confirm';
          setTimeout(function () { del.classList.remove('sure'); del.textContent = 'Delete'; }, 3500);
          return;
        }
        commit(S, removeOp(a.id));
        closeEditor();
      });
      btns.appendChild(del);
    }
    btns.appendChild(el('span', 'sp'));
    var cancel = el('button', 'b', 'Cancel'); cancel.type = 'button';
    cancel.addEventListener('click', function () { closeEditor(); });
    var save = el('button', 'b pri', a ? 'Save' : 'Add'); save.type = 'button';
    btns.appendChild(cancel); btns.appendChild(save);
    ed.appendChild(btns);

    function doSave() {
      msg.textContent = '';
      nameIn.classList.remove('err'); urlIn.classList.remove('err'); imgIn.classList.remove('err');
      var name = nameIn.value.trim();
      var url = normUrl(urlIn.value);
      if (!name) { nameIn.classList.add('err'); msg.textContent = 'Give it a name.'; nameIn.focus(); return; }
      if (!url) { urlIn.classList.add('err'); msg.textContent = 'Enter a link such as https://example.com, or a program path such as C:\\Apps\\app.exe.'; urlIn.focus(); return; }
      var icon = iconSel === 'auto' ? '' : iconSel;
      if (iconSel === 'custom') {
        icon = imgIn.value.trim();
        if (!/^https?:\/\//i.test(icon) && !/^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(icon)) {
          imgIn.classList.add('err'); msg.textContent = 'The image link must start with https:// or data:image/.'; imgIn.focus(); return;
        }
      }
      var hidden = sw.getAttribute('aria-checked') !== 'true';
      if (a) {
        var patch = {}, n = 0;
        if (name !== a.name) { patch.name = name; n++; }
        if (url !== a.url) { patch.url = url; n++; }
        if (icon !== a.icon) { patch.icon = icon; n++; }
        if (hidden !== a.hidden) { patch.hidden = hidden; n++; }
        if (n) commit(S, patchOp(a.id, patch));
      } else {
        var base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'app';
        var nid = base + '-' + Math.random().toString(36).slice(2, 6);
        commit(S, addOp({ id: nid, name: name, url: url, icon: icon, tab: 'lh_' + nid.replace(/-/g, '_'), hidden: hidden }));
      }
      closeEditor();
    }
    save.addEventListener('click', doSave);
    [nameIn, urlIn, imgIn].forEach(function (i) {
      i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doSave(); } });
    });

    ui.grid.hidden = true;
    ui.ed.hidden = false;
    ui.ft.hidden = true;
    ui.btnBack.hidden = false;
    ui.btnRetry.hidden = true;
    ui.btnEdit.hidden = true;
    ui.btnAll.hidden = true;
    ui.btnDone.hidden = true;
    ui.ttl.textContent = a ? 'Edit app' : 'Add app';
    ui.sc.scrollTop = 0;
    setTimeout(function () { try { nameIn.focus({ preventScroll: true }); if (!a) nameIn.select(); } catch (e) {} }, 30);
  }

  function closeEditor(silent) {
    if (ui.view !== 'ed') return;
    ui.view = 'grid';
    ui.ed.textContent = '';
    ui.ed.hidden = true;
    ui.grid.hidden = false;
    ui.btnBack.hidden = true;
    setStatus(S, S.status);
    endBusy();
    if (!silent) { setEdit(ui.edit, true); try { ui.pop.focus({ preventScroll: true }); } catch (e) {} }
  }

  /* ══ Public API ════════════════════════════════════════════════════════════ */
  window.LifeHub = {
    version: VERSION,
    // Code-level alternative to the script attributes:
    //   LifeHub.configure({ locked: () => bool, profile: () => 'tony'|'veda', accent: '#hex' })
    configure: function (o) {
      o = o || {};
      if ('locked' in o) CFG.locked = o.locked;
      if ('profile' in o) CFG.profile = o.profile;
      if ('lock' in o) CFG.lock = o.lock;
      if ('profileAttr' in o) CFG.profileAttr = o.profileAttr;
      if ('openLocal' in o) CFG.openLocal = o.openLocal;
      if ('openTab' in o) CFG.openTab = o.openTab;
      if ('openGroup' in o) CFG.openGroup = o.openGroup;
      if ('here' in o) { CFG.here = o.here; Object.keys(ui.tiles).forEach(function (id) { ui.tiles[id]._sig = ''; }); render(); }
      if (o.accentVeda) CFG.accentVeda = o.accentVeda;
      if (o.accent || o.accentVeda) {
        if (o.accent) CFG.accent = o.accent;
        launchers.forEach(paintAccent);
        var ac = accentFor(AP, null);
        if (ui.host && ac) ui.host.style.setProperty('--lh-ac', ac);
      }
      applyVisible(true);
    },
    // Call after the host locks or unlocks to update at once instead of within
    // the next half-second check.
    refresh: function () { applyVisible(true); },
    open: function (anchor) {
      if (!computeVisible()) return;
      var a = anchor || Array.from(launchers).filter(function (l) { return !l.hidden && l.getClientRects().length; })[0];
      open(a || null);
    },
    close: close,
    // Draw the panel inside `el`, part of the page (no launcher, no backdrop).
    // { scroller }: the page's element that scrolls it. Once per page.
    mount: function (el, o) { return mount(el, o && o.scroller); },
    // Send unsaved changes now, not after the 350 ms batch (a page closing).
    flush: function () {
      Object.keys(stores).forEach(function (p) {
        var st = stores[p];
        if (st.wt) { clearTimeout(st.wt); flush(st); }
      });
    },
    apps: function () { return clone(S.apps); },
    // Which profile's list is on screen ('tony' | 'veda').
    profile: function () { return AP; },
    // Retry the connection now (what the refresh button does).
    retry: function () { retry(S, true); },
    // For the Shield desktop agent: cb({ 'lh:<profile>:<id>': path }) now and
    // on every change. See "Local programs for the Shield agent" above.
    localLinks: watchLocal,

    /* ── Headless: a host that shows the list its own way ───────────────────
       TaskHub (index.html) draws Tony's list as its header buttons and edits
       it from its Settings, with no launcher on the page. Same store, same
       operations, same one listener and batched transaction as the panel, so
       an edit made there shows in every program's LifeHub, and back. */
    // cb(apps, { synced }) now and on every change. Attaches the listener and
    // keeps it retrying while offline. Returns a function that stops the calls.
    watch: function (p, cb) {
      if (!isProfile(p) || typeof cb !== 'function') return function () {};
      var st = storeFor(p);
      (st.subs = st.subs || []).push(cb);
      st.watched = true;
      ensureSync(st);
      try { cb(clone(st.apps), { synced: !!st.synced }); } catch (e) {}
      return function () { st.subs = st.subs.filter(function (f) { return f !== cb; }); };
    },
    list: function (p) { return isProfile(p) ? clone(storeFor(p).apps) : []; },
    // Opens an app exactly as its tile does. Call it inside the click.
    launch: function (p, id) {
      if (!isProfile(p)) return false;
      var st = storeFor(p), a = byId(st.apps, id);
      if (!a) return false;
      launch(a, st);
      return true;
    },
    // Bring a program's open tab forward and show it `url`'s #fragment, however
    // that tab was opened; opens it if there is none. False without the Vault
    // extension (1.6.3 or later): the caller then opens the tab itself.
    showTab: function (url, key) {
      if (!tabShowOk) return false;
      try { window.postMessage({ source: 'a1-tabs', action: 'focusOrOpen', url: url, key: storeKey(key), show: true }, location.origin); } catch (e) { return false; }
      return true;
    },
    // Edits, as operations (they merge like the panel's). A link normUrl
    // refuses is refused here too: add returns null, update false.
    add: function (p, app) {
      if (!isProfile(p) || !app) return null;
      var name = String(app.name || '').trim().slice(0, 40), url = normUrl(app.url);
      if (!name || !url) return null;
      var nid = String(app.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
      if (!nid) {
        var base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'app';
        nid = base + '-' + Math.random().toString(36).slice(2, 6);
      }
      commit(storeFor(p), addOp(cleanApp({ id: nid, name: name, url: url, icon: app.icon || '',
        tab: app.tab || ('lh_' + nid.replace(/-/g, '_')), hidden: !!app.hidden })));
      return nid;
    },
    update: function (p, id, patch) {
      if (!isProfile(p) || !patch) return false;
      var st = storeFor(p), a = byId(st.apps, id);
      if (!a) return false;
      var out = {}, n = 0;
      if (patch.name != null) {
        var nm = String(patch.name).trim().slice(0, 40);
        if (!nm) return false;
        if (nm !== a.name) { out.name = nm; n++; }
      }
      if (patch.url != null) {
        var u = normUrl(patch.url);
        if (!u) return false;
        if (u !== a.url) { out.url = u; n++; }
      }
      if (patch.hidden != null && !!patch.hidden !== a.hidden) { out.hidden = !!patch.hidden; n++; }
      if (n) commit(st, patchOp(id, out));
      return true;
    },
    remove: function (p, id) { if (isProfile(p)) commit(storeFor(p), removeOp(id)); },
    // A host that tore its Firestore down and stood a new one up (TaskHub does
    // when backgrounded) moves LifeHub's listeners onto the new instance.
    reconnect: function () {
      Object.keys(stores).forEach(function (p) {
        var st = stores[p];
        if (!st.unsub && !st.subscribing) return;
        dropConnection(st);
        if (wanted(st)) ensureSync(st);
      });
    },
    // `ids`: the apps the host shows, in their new order. As in the panel,
    // apps it does not show keep their slots.
    reorder: function (p, ids) { if (isProfile(p) && Array.isArray(ids)) commit(storeFor(p), reorderOp(ids.slice())); },
    normUrl: normUrl,
    isLocalPath: isLocalPath,
    // Whether this device can start a program on the PC (Windows, via Shield).
    canLocal: CAN_LOCAL
  };

  useProfile(readProfile() || 'tony');

  if (!customElements.get('a1-lifehub')) customElements.define('a1-lifehub', LauncherEl);
  try { window.dispatchEvent(new Event('lifehub:ready')); } catch (e) {}
  }
})();
