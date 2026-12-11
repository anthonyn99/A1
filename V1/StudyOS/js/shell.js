/* ============================================================================
 * StudyOS — app shell
 * ============================================================================
 * Applies the configured title and keeps the lock button and sync line in
 * whichever bar is on screen.
 *
 * The sidebar has no collapse (Tony, 2026-10-31: "Sidebar should always be
 * showing"): a desktop always shows it whole, a tablet always shows the icon
 * rail (CSS), a phone uses the bottom nav.
 * ------------------------------------------------------------------------- */
(function () {
  'use strict';

  var CFG   = window.STUDYOS_CONFIG || {};
  var SHELL = CFG.shell || {};

  /* ── Lock + sync placement ───────────────────────────────────────────────
   * Both live in the sidebar logo block (the lock in the tool row, with
   * LifeHub). Below 1024px the sidebar is either a rail (tablet) or gone
   * (phone), so neither has room: park them in the topbar action row. Moving the single nodes keeps their ids unique, which
   * applock.js and _sosSetSync both look up by id. */
  var NARROW = window.matchMedia('(max-width: 1024px)');
  function placeChrome() {
    // #sos-sb-tools = the lock and the LifeHub launcher, moved as one.
    var tools = document.getElementById('sos-sb-tools');
    var sync  = document.getElementById('sos-sync-status');
    var row   = document.querySelector('#study-root .sb-tool-row');
    var home  = document.querySelector('#study-root .sidebar-logo');
    var bar   = document.querySelector('#study-root .topbar-actions');
    if (!tools || !sync || !row || !home || !bar) return;
    if (NARROW.matches) {
      bar.insertBefore(sync, bar.firstChild);
      bar.insertBefore(tools, bar.firstChild);
    } else {
      row.appendChild(tools);
      home.appendChild(sync);
    }
    // A phone's bar holds the mark, the title, the lock, LifeHub and the sync
    // icon; the four add/import buttons left no room for the title ("Das..."),
    // so there they move into the + menu. A tablet keeps Brightspace in the
    // rail's foot and the add buttons in the bar.
    var d2l  = document.getElementById('sos-d2l-btn');
    var foot = document.querySelector('#study-root .sidebar-bottom');
    if (!d2l || !foot) return;
    var m = addMenu(bar);
    if (PHONE.matches) {
      ACTIONS.concat(d2l).forEach(function (b) { m.menu.appendChild(b); });
      bar.appendChild(m.btn);
    } else {
      closeMenu();
      if (m.btn.parentNode) m.btn.remove();
      ACTIONS.forEach(function (b) { bar.appendChild(b); });
      if (d2l.parentNode !== foot) foot.insertBefore(d2l, foot.firstChild);
    }
  }
  var PHONE = window.matchMedia('(max-width: 640px)');

  /* ── Phone + menu ─────────────────────────────────────────────────────────
   * Holds the bar's own buttons (moved, not copied, so their handlers and the
   * ids d2l-sync.js looks up stay as they are). The outside-tap and Escape
   * listeners exist only while it is open. */
  var ACTIONS = [];        // Add Event, New Task, New Class, in bar order
  var MENU = null;
  function addMenu(bar) {
    if (MENU) return MENU;
    ACTIONS = Array.prototype.slice.call(bar.querySelectorAll(':scope > .btn'));
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn primary';
    btn.id = 'sos-tb-add';
    btn.title = 'Add';
    btn.setAttribute('aria-label', 'Add');
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
    var menu = document.createElement('div');
    menu.id = 'sos-tb-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    document.getElementById('study-root').appendChild(menu);
    btn.addEventListener('click', function () { menu.hidden ? openMenu() : closeMenu(); });
    // Any choice closes it; the button's own onclick has already run.
    menu.addEventListener('click', function (e) { if (e.target.closest('.btn')) closeMenu(); });
    MENU = { btn: btn, menu: menu };
    return MENU;
  }
  function onOutside(e) {
    if (!MENU.menu.contains(e.target) && !MENU.btn.contains(e.target)) closeMenu();
  }
  function onKey(e) { if (e.key === 'Escape') closeMenu(); }
  function openMenu() {
    var r = MENU.btn.getBoundingClientRect();
    MENU.menu.style.top = Math.round(r.bottom + 6) + 'px';
    MENU.menu.style.right = Math.max(8, Math.round(window.innerWidth - r.right)) + 'px';
    MENU.menu.hidden = false;
    MENU.btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', closeMenu);
  }
  function closeMenu() {
    if (!MENU || MENU.menu.hidden) return;
    MENU.menu.hidden = true;
    MENU.btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', closeMenu);
  }

  /* iOS 26 home-screen apps with a translucent status bar draw the page from
   * the top of the screen but size it one status bar short, so `bottom: 0`
   * left a status-bar-high strip under the bottom nav. iOS keeps an installed
   * app's old status bar style, so the meta change alone does not reach it.
   * Measure the shortfall and let the nav drop by exactly that much. Only
   * there: a page in Safari, an opaque status bar (top inset 0) or a correct
   * WebKit all measure 0. */
  function fixIosGap() {
    var gap = 0;
    if (window.navigator.standalone === true) {
      var probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px)';
      document.body.appendChild(probe);
      var inset = parseFloat(getComputedStyle(probe).paddingTop) || 0;
      probe.remove();
      var tall = window.innerHeight > window.innerWidth;
      var full = tall ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
      var short = Math.round(full - window.innerHeight);
      // A status bar is 20-62pt; anything else is not this bug.
      if (inset > 0 && short >= 15 && short <= 70) gap = short;
    }
    document.documentElement.style.setProperty('--sos-ios-gap', gap + 'px');
  }

  function boot() {
    if (SHELL.title) document.title = SHELL.title;
    placeChrome();
    if (NARROW.addEventListener) NARROW.addEventListener('change', placeChrome);
    else if (NARROW.addListener) NARROW.addListener(placeChrome);   // older WebKit
    if (PHONE.addEventListener) PHONE.addEventListener('change', placeChrome);
    else if (PHONE.addListener) PHONE.addListener(placeChrome);
    fixIosGap();
    // Page-lifetime listener (the shell never unmounts); rotation re-measures.
    window.addEventListener('resize', fixIosGap);
    // The mark beside the wordmark (and its twin in a phone's header) returns
    // to the cover page (js/intro.js).
    ['sos-mark-btn', 'sos-mark-btn-top'].forEach(function (id) {
      var mark = document.getElementById(id);
      if (mark) mark.addEventListener('click', function () { if (window.sosShowIntro) window.sosShowIntro(); });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
