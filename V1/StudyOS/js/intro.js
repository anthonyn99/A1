/* ============================================================================
 * StudyOS — the cover page
 * ============================================================================
 * Shown on every launch: the mortarboard, "StudyOS", one line under it, and
 * "Click to continue" ("Tap" on a touch screen). The mark in the sidebar
 * brings it back (window.sosShowIntro). It is a still page: a flat color and a
 * few hairline rings, drawn by the stylesheet and one SVG.
 *
 * A lock sits ABOVE the cover (Guardian's card is on top of everything), so a
 * locked StudyOS asks for its password over this page, never over her data.
 * ------------------------------------------------------------------------- */
(function () {
  'use strict';

  var el = document.getElementById('sos-intro');
  if (!el) return;
  var cta = el.querySelector('.sos-intro-cta');
  if (cta) cta.textContent = window.matchMedia('(pointer: coarse)').matches ? 'Tap to continue' : 'Click to continue';

  var leaving = false;
  function hide() {
    if (leaving || el.hidden) return;
    leaving = true;
    el.classList.add('leave');
    setTimeout(function () { el.hidden = true; el.classList.remove('leave'); leaving = false; }, 300);
  }
  function show() {
    el.hidden = false;
    try { el.focus({ preventScroll: true }); } catch (e) {}
  }
  window.sosShowIntro = show;
  window.sosHideIntro = hide;

  el.addEventListener('click', hide);
  el.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') { e.preventDefault(); hide(); }
  });

  // A deep link (?class=…), a file being shared in, or a pull-to-refresh
  // (js/pulltorefresh.js) goes straight to work.
  var skip = /[?&]fresh=1/.test(location.search);
  if (skip) try { var fu = new URL(location.href); fu.searchParams.delete('fresh'); history.replaceState(history.state, '', fu.toString()); } catch (e) {}
  if (skip || /[?&](class|ingest)=/.test(location.search) || /\/(share|open-file)/.test(location.pathname)) el.hidden = true;
  else show();
})();
