/* apphead.js — the two pieces every A1 program's header shares.

   1. The app mark beside the title, the way Shield draws it: a line glyph in
      the accent colour, one title-height square, a small gap before the word.
        <span class="a1-app-ic" data-a1-app="mylist"></span>MyList
      The span is filled on load (and by A1Head.fill(root) for markup added
      later). Its size is 1em and its gap .4em, so it follows whatever size
      the title is set in: Shield's 20px title gets a 20px mark 8px away.
      The glyphs are each program's favicon mark without its tile.

   2. The sync status, Everwell's design (Tony, 2026-10-13): a dot and a word,
      no outline. "Syncing…" pulses gold, "Synced" is green and fades after
      two seconds, "Sync failed" is red and stays, "Offline" is grey.
        A1Head.sync(el, 'busy' | 'ok' | 'err' | 'off' | 'idle')
      el gets the dot and the word the first time; later calls only change
      the state. 'ok' while the browser is offline reads "Offline".

   One file for every page. The browser extensions and the Shield desktop UI
   cannot load a file from outside their own folder, so each carries a
   byte-identical copy (tests/apphead-wiring.test.js holds them to it). */
(function () {
  'use strict';
  if (window.A1Head) return;

  // viewBox 14 14 68 68 crops each favicon's 96-unit tile to its mark; the
  // stroke matches Shield's 1.6 on 24 at that scale.
  var G = {
    oneinbox: '<path d="M66 28H26a6 6 0 0 0-6 6v28a6 6 0 0 0 6 6h44a6 6 0 0 0 6-6V36"/><path d="M20 33 48 54 72.5 35.6"/><circle cx="75" cy="27" r="5.5" fill="currentColor" stroke="none"/>',
    mylist: '<path d="M42 32h30"/><path d="M42 48h30"/><path d="M42 64h30"/><circle cx="28" cy="32" r="3.5" fill="currentColor" stroke="none"/><circle cx="28" cy="48" r="3.5" fill="currentColor" stroke="none"/><circle cx="28" cy="64" r="3.5" fill="currentColor" stroke="none"/>',
    insight: '<path d="M48 24a24 24 0 1 0 24 24H48Z"/><path d="M60 20a20 20 0 0 1 16 16H60Z"/>',
    vault: '<rect x="22" y="42" width="52" height="34" rx="7"/><path d="M33 42v-9a15 15 0 0 1 30 0v9"/><path d="M48 55v8"/>',
    everwell: '<path d="M48 30C38 43 38 59 48 72 58 59 58 43 48 30Z"/><path d="M48 72C34 70 24 59 22 47 36 49 44 58 48 72Z"/><path d="M48 72C62 70 72 59 74 47 60 49 52 58 48 72Z"/><circle cx="48" cy="19" r="5.5" fill="currentColor" stroke="none"/>',
    shield: '<path d="M48 18 24 26.5v19.5c0 16 12 26 24 32 12-6 24-16 24-32V26.5Z"/><circle cx="48" cy="44" r="6.5"/><path d="M48 50.5v10"/>',
    riftiq: '<path d="M48 19 73 33.5v29L48 77 23 62.5v-29Z" stroke-width="4"/><path d="M48 26l5 12v18H43V38Z" fill="currentColor" stroke="none"/><rect x="33" y="56" width="30" height="6" rx="3" fill="currentColor" stroke="none"/><rect x="45" y="62" width="6" height="11" rx="3" fill="currentColor" stroke="none"/>',
    proview: '<rect x="18" y="24" width="60" height="42" rx="6"/><path d="M42 37l16 9-16 9Z" fill="currentColor" stroke="none"/><path d="M36 76h24"/>',
    magi: '<circle cx="48" cy="35.3" r="14.5" stroke-width="4.2"/><circle cx="36.4" cy="54.4" r="14.5" stroke-width="4.2"/><circle cx="59.6" cy="54.4" r="14.5" stroke-width="4.2"/><circle cx="48" cy="47.7" r="5.4" fill="currentColor" stroke="none"/>',
    taskhub: '<path d="M26 34l7 7 12-13"/><path d="M56 36h16"/><path d="M26 58h46"/><path d="M26 72h46"/>',
    journal: '<path d="M30 20h32a6 6 0 0 1 6 6v44a6 6 0 0 1-6 6H30Z"/><path d="M30 20a6 6 0 0 0-6 6v44a6 6 0 0 0 6 6"/><path d="M40 36h16"/><path d="M40 48h16"/>',
    brainstorm: '<path d="M48 20a18 18 0 0 0-10 33v7h20v-7a18 18 0 0 0-10-33Z"/><path d="M40 68h16"/><path d="M43 76h10"/>',
    gita: '<path d="M48 30c-6-5-14-7-24-7v44c10 0 18 2 24 7 6-5 14-7 24-7V23c-10 0-18 2-24 7Z"/><path d="M48 30v44"/>',
    shruti: '<path d="M48 40c-6-4-14-6-24-6v38c10 0 18 2 24 6 6-4 14-6 24-6V34c-10 0-18 2-24 6Z"/><path d="M48 40v38"/><path d="M41 28a10 10 0 0 1 14 0"/><path d="M35 21a19 19 0 0 1 26 0"/>',
    launcher: '<rect x="22" y="22" width="20" height="20" rx="5"/><rect x="54" y="22" width="20" height="20" rx="5"/><rect x="22" y="54" width="20" height="20" rx="5"/><rect x="54" y="54" width="20" height="20" rx="5"/>',
    wellness: '<path d="M26 52c0-10 8-18 18-18s18 8 18 18"/><path d="M22 62h12l5-10 6 20 5-10h24"/>'
  };
  // A program whose logo is full-colour art, not a line glyph: shown as its own picture (its gradients keep to
  // themselves however many are on the page), taller than the title so it reads beside it. TradeHub's is stamped here
  // by A1-Priv tools/tradehub-logo.mjs from TradeHub/img/logo.svg.
  var ART = {
    tradehub: "data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%27142%2034%20520%20731%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27limb%27%20x1%3D%270%27%20y1%3D%271%27%20x2%3D%27.8%27%20y2%3D%270%27%3E%3Cstop%20stop-color%3D%27%239A86C9%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23C0AEEA%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%23DBD0F5%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27wing%27%20x1%3D%27.18%27%20y1%3D%27.95%27%20x2%3D%27.72%27%20y2%3D%27.1%27%3E%3Cstop%20stop-color%3D%27%239A86C9%27%2F%3E%3Cstop%20offset%3D%27.54%27%20stop-color%3D%27%23C0AEEA%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%23DBD0F5%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27spark%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20stop-color%3D%27%23F7D3E1%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%23F0B3CB%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27flame%27%20gradientUnits%3D%27userSpaceOnUse%27%20x1%3D%27278%27%20y1%3D%27398%27%20x2%3D%27405%27%20y2%3D%27125%27%3E%3Cstop%20stop-color%3D%27%239A86C9%27%2F%3E%3Cstop%20offset%3D%27.33%27%20stop-color%3D%27%23C0AEEA%27%2F%3E%3Cstop%20offset%3D%27.76%27%20stop-color%3D%27%23F0B3CB%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%23F7D3E1%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cg%20transform%3D%27translate%28-18%200%29%27%3E%3Cpath%20fill%3D%27none%27%20stroke%3D%27%23C0AEEA%27%20stroke-width%3D%273.8%27%20d%3D%27M227%20496L264%20524M444%20659L645%20437%27%2F%3E%3Cpath%20fill%3D%27url%28%23limb%29%27%20d%3D%27M184%20520C252%20514%20228%20381%20369%20336C386%20364%20389%20365%20413%20362V383L385%20389C356%20357%20291%20388%20269%20453C250%20492%20228%20527%20184%20520ZM431%20359C465%20358%20464%20350%20470%20321C589%20340%20620%20461%20692%20442C636%20474%20589%20360%20501%20355Q474%20354%20461%20380L431%20381Z%27%2F%3E%3Cpath%20fill%3D%27url%28%23wing%29%27%20d%3D%27M255%20460C267%20430%20297%20388%20337%20378C273%20487%20313%20592%20423%20652C483%20685%20504%20721%20476%20761C495%20705%20429%20689%20365%20644C304%20601%20263%20529%20255%20460Z%27%2F%3E%3Cpath%20fill%3D%27%239A86C9%27%20d%3D%27M255%20460Q275%20418%20307%20394C259%20534%20353%20624%20423%20652C483%20685%20504%20721%20476%20761C495%20705%20429%20689%20365%20644C304%20601%20263%20529%20255%20460Z%27%2F%3E%3Cpath%20fill%3D%27url%28%23limb%29%27%20d%3D%27M307%20492Q318%20434%20360%20414C298%20484%20329%20594%20423%20652Q311%20593%20307%20492Z%27%2F%3E%3Cpath%20fill%3D%27url%28%23flame%29%27%20d%3D%27M251%20431Q251%20330%20312%20272Q289%20308%20289%20336C316%20297%20348%20252%20318%20209C356%20226%20353%20268%20332%20302C375%20247%20402%20183%20364%20126C408%20147%20415%20199%20395%20250Q463%20172%20464%2083C495%20204%20402%20288%20334%20336Q274%20379%20251%20431Z%27%2F%3E%3Cpath%20fill%3D%27%23C0AEEA%27%20d%3D%27M251%20431Q275%20349%20395%20250C361%20297%20318%20325%20296%20356Q268%20389%20251%20431Z%27%2F%3E%3Cpath%20fill%3D%27url%28%23spark%29%27%20d%3D%27M410%20181Q455%20129%20439%2037Q475%20114%20413%20212Z%27%2F%3E%3Cpath%20fill%3D%27url%28%23spark%29%27%20d%3D%27M320%20347C383%20289%20439%20282%20477%20200C455%20295%20365%20310%20320%20347Z%27%2F%3E%3Cpath%20fill%3D%27%23F0B3CB%27%20d%3D%27M344%20338Q380%20311%20414%20305L369%20330Z%27%2F%3E%3Cpath%20fill%3D%27%23C0AEEA%27%20d%3D%27M418%20343H426L441%20659L434%20655Z%27%2F%3E%3Cpath%20fill%3D%27url%28%23spark%29%27%20d%3D%27M420%20309L435%20356L422%20349L409%20357Z%27%2F%3E%3Cpath%20fill%3D%27%23C0AEEA%27%20d%3D%27M434%20693L439%20696L441%20744L436%20741L418%20762L418%20732L428%20717L418%20725L418%20712ZM444%20699L461%20712L463%20728L452%20718L463%20734L464%20761L445%20742Z%27%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E"
  };
  function icon(name) {
    if (ART[name]) return '<img src="' + ART[name] + '" alt="" draggable="false" decoding="async">';
    var g = G[name];
    if (!g) return '';
    return '<svg viewBox="14 14 68 68" fill="none" stroke="currentColor" stroke-width="4.6" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + g + '</svg>';
  }

  var CSS =
    // The gap is !important: a host's own reset (TradeHub's `#tradeboard-root
    // *{margin:0}`) would otherwise win over a class and close it.
    '.a1-app-ic{display:inline-block;width:1em;height:1em;margin:0 .4em 0 0!important;vertical-align:-.15em;flex-shrink:0;' +
      'color:var(--a1-app-ic,var(--ac,var(--accent,#c0aeea)));line-height:0}' +
    '.a1-app-ic svg{width:100%;height:100%;display:block}' +
    // Full-colour art: 1.5em tall, its extra height taken out of the line so the title's row stays as it was.
    '.a1-app-ic[data-a1-app="tradehub"]{width:1.067em;height:1.5em;margin:-.25em .34em -.25em 0!important;vertical-align:-.42em}' +
    '.a1-app-ic img{width:100%;height:100%;display:block;object-fit:contain}' +
    // Inside a flex title the gap is the title's own; the margin is dropped.
    '.a1-app-ic.a1-flex{margin-right:0!important}' +
    '.a1-sync{display:inline-flex;align-items:center;gap:6px;font-family:Inter,system-ui,-apple-system,sans-serif;' +
      'font-size:10.5px;font-weight:700;letter-spacing:0;text-transform:none;line-height:1.2;color:var(--a1-sync-tx,#adadb2);' +
      'padding:0 4px;white-space:nowrap;transition:opacity .45s;border:0;background:transparent}' +
    '.a1-sync.idle{opacity:0;pointer-events:none}' +
    '.a1-sync .a1-sync-dot{width:7px;height:7px;border-radius:50%;background:#8d8d94;flex-shrink:0}' +
    '.a1-sync.ok .a1-sync-dot{background:#a4b986}' +
    '.a1-sync.busy .a1-sync-dot{background:#e0b874;animation:a1SyncPulse 1s infinite}' +
    '.a1-sync.err{color:#d68a7c}.a1-sync.err .a1-sync-dot{background:#d68a7c}' +
    '.a1-sync.off .a1-sync-dot{background:#8d8d94}' +
    '@keyframes a1SyncPulse{0%,100%{opacity:1}50%{opacity:.35}}';

  function addStyle() {
    if (document.getElementById('a1-apphead-css')) return;
    var s = document.createElement('style');
    s.id = 'a1-apphead-css';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }
  addStyle();

  function fill(root) {
    var els = (root || document).querySelectorAll('.a1-app-ic[data-a1-app]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i], name = el.getAttribute('data-a1-app');
      if (el.getAttribute('data-a1-filled') === name) continue;
      el.innerHTML = icon(name);
      el.setAttribute('data-a1-filled', name);
      el.setAttribute('aria-hidden', 'true');
    }
  }

  var WORD = { busy: 'Syncing…', ok: 'Synced', err: 'Sync failed', off: 'Offline' };
  var timers = typeof WeakMap === 'function' ? new WeakMap() : null;
  function sync(el, kind) {
    if (!el) return;
    if (!el.querySelector('.a1-sync-dot')) {
      el.innerHTML = '<span class="a1-sync-dot"></span><span class="a1-sync-text"></span>';
      if (!el.hasAttribute('role')) el.setAttribute('role', 'status');
      if (!el.hasAttribute('aria-live')) el.setAttribute('aria-live', 'polite');
    }
    el.classList.add('a1-sync');
    if (timers) clearTimeout(timers.get(el));
    ['idle', 'ok', 'busy', 'err', 'off'].forEach(function (k) { el.classList.remove(k); });
    if (kind === 'idle') { el.classList.add('idle'); return; }
    if (!WORD[kind]) kind = 'ok';
    if (kind === 'ok' && navigator.onLine === false) kind = 'off';
    el.classList.add(kind);
    el.querySelector('.a1-sync-text').textContent = WORD[kind];
    el.setAttribute('data-sync', kind);
    if (kind === 'ok' && timers) {
      timers.set(el, setTimeout(function () { el.classList.add('idle'); }, 2000));
    }
  }

  // The same two pieces as React components, for pages whose header is
  // React (TaskHub, TradeHub, ...). React is looked up when they render, so
  // this file can load before it.
  //   h(A1Head.AppIcon, { app: 'taskhub', style })
  //   h(A1Head.SyncPill, { status })  status: 'saving' | 'saved' | 'error' |
  //     'off', anything else idle. "Synced" fades after two seconds.
  function AppIcon(p) {
    return window.React.createElement('span', { className: 'a1-app-ic', 'data-a1-app': p.app, 'aria-hidden': 'true', style: p.style,
      dangerouslySetInnerHTML: { __html: icon(p.app) } });
  }
  function SyncPill(p) {
    var R = window.React, h = R.createElement, st = p.status;
    var fs = R.useState(false), faded = fs[0], setFaded = fs[1];
    R.useEffect(function () {
      setFaded(false);
      if (st === 'saved') { var t = setTimeout(function () { setFaded(true); }, 2000); return function () { clearTimeout(t); }; }
    }, [st]);
    var k = st === 'saving' ? 'busy' : st === 'error' ? 'err' : st === 'saved' ? 'ok' : st === 'off' ? 'off' : 'idle';
    if (k === 'ok' && navigator.onLine === false) k = 'off';
    return h('span', { className: 'a1-sync ' + (k === 'idle' ? 'ok idle' : k + (faded ? ' idle' : '')), role: 'status',
      'aria-live': 'polite', style: p.style, 'data-sync': k },
      h('span', { className: 'a1-sync-dot' }), h('span', { className: 'a1-sync-text' }, WORD[k] || WORD.ok));
  }

  window.A1Head = { icon: icon, fill: fill, sync: sync, AppIcon: AppIcon, SyncPill: SyncPill, names: Object.keys(G).concat(Object.keys(ART)) };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { addStyle(); fill(); });
  } else fill();
})();
