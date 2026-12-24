/* firebase-messaging-sw.js
 * MUST live at the SITE ROOT (same folder as index.html) so the scope './'
 * registration in index.html resolves to it. Without this file, getToken()
 * fails and NO background FCM push is ever delivered to the device.
 */
importScripts('https://www.gstatic.com/firebasejs/12.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.12.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyC2aKunOKj5WS8NpgZhpyMzOYecBr5t2_4",
  authDomain: "task-dashboard-d2b53.firebaseapp.com",
  projectId: "task-dashboard-d2b53",
  storageBucket: "task-dashboard-d2b53.firebasestorage.app",
  messagingSenderId: "982539604706",
  appId: "1:982539604706:web:e93da1aef499fcee2044bb"
});

// SW_VERSION — bump to force phones to discard any stale cached service worker.
// A pre-fix SW that drew every reminder with a FIXED tag caused push #2 (e.g. a
// task) to REPLACE push #1 (e.g. an event) fired at the same minute, so only one
// showed on mobile. Changing these bytes makes the browser install this build,
// and skipWaiting + clients.claim below swap it in immediately.
const SW_VERSION = '2026-12-18-tradehub-logo';

// GUARDED: firebase.messaging() throws in browsers where push is unavailable —
// notably Brave with "Use Google services for push messaging" off. At top level
// that exception aborts the whole worker script, so the registration FAILS and
// the page then has nothing to call showNotification() through. Catching it lets
// the worker install and keep drawing OS notification cards on request; only the
// background-push handler below is skipped.
var messaging = null;
try { messaging = firebase.messaging(); }
catch (e) { console.warn('[TH SW] FCM unavailable, OS notifications still work:', e && e.message); }

// Take over promptly when this file changes, so the data-only handler below
// replaces any older cached service worker without needing a manual unregister.
self.addEventListener('install', function(){ self.skipWaiting(); });
self.addEventListener('activate', function(e){ e.waitUntil(self.clients.claim()); });

// Messages are DATA-ONLY, so this runs for EVERY message (no SDK auto-display
// race) and we draw each with a UNIQUE tag → multiple same-minute reminders
// never collapse into one and none get dropped.
//
// Final-guard dedup: a duplicate DELIVERY of the SAME occurrence (FCM retry,
// or two scheduler docs that slipped through) must not draw a second card on
// THIS device. We key on the occurrence (series + minute derived from the doc
// id '<series>_<ms>'), NOT the full id, so two DISTINCT reminders at the same
// minute (different series) still each show. The fired set is kept in a tiny
// Cache entry so it survives the SW being evicted between pushes.
function swOccKey(id){
  if(!id) return null;
  var m = String(id).match(/^(.*)_(\d{10,})$/);
  if(!m) return 'occ:' + id;
  var minute = Math.floor(parseInt(m[2],10) / 60000);
  return 'occ:' + m[1] + ':' + minute;
}
// CONTENT key — the occurrence key above only dedups deliveries that agree on
// the series id, and the common real-world duplicate does NOT: every edit of a
// repeating task re-expands it under a brand-new notifyRepeatId, leaving the
// previous series alive in the cloud. Several series then fire the SAME reminder
// text at the SAME minute under different ids, and every one drew its own card.
// Same profile + same text inside the 5-min window is one reminder to a human.
function swContentKey(dash, body){
  return 'dupc:' + (dash || 'all') + '|' + String(body || '').trim().toLowerCase();
}
var SW_DEDUP_CACHE = 'th-notif-dedup';
var SW_DEDUP_WINDOW = 5 * 60 * 1000;
// Entries older than the window mean nothing, yet were never deleted (two or
// three per reminder, forever). Swept at most hourly, when a reminder arrives.
var _swDedupSwept = 0;
async function sweepDedup(cache){
  if(Date.now() - _swDedupSwept < 60 * 60 * 1000) return;
  _swDedupSwept = Date.now();
  try{
    var reqs = await cache.keys();
    for(var i = 0; i < reqs.length; i++){
      var r = await cache.match(reqs[i]);
      var ts = r ? (parseInt(await r.text(), 10) || 0) : 0;
      if(Date.now() - ts >= SW_DEDUP_WINDOW) await cache.delete(reqs[i]);
    }
  }catch(e){}
}
// Claim every key at once: if ANY of them was claimed inside the window this is
// a duplicate delivery and nothing is drawn; otherwise all of them are claimed
// so no later path can draw the same reminder again.
async function alreadyShown(keys){
  var list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
  if(!list.length) return false;
  try{
    var cache = await caches.open(SW_DEDUP_CACHE);
    for(var i = 0; i < list.length; i++){
      var hit = await cache.match('/__th_dedup__/' + encodeURIComponent(list[i]));
      if(hit){
        var ts = parseInt(await hit.text(), 10) || 0;
        // Treat as duplicate only within the window; older entries are stale.
        if(Date.now() - ts < SW_DEDUP_WINDOW) return true;
      }
    }
    await Promise.all(list.map(function(k){
      return cache.put('/__th_dedup__/' + encodeURIComponent(k), new Response(String(Date.now())));
    }));
    await sweepDedup(cache);
    return false;
  }catch(e){ return false; }
}
// Page → SW: the page just drew the OS card itself (desktop dual-surface path).
// Claim its keys so a push for the same occurrence — or for the same reminder
// text from an orphaned series — arriving moments later draws nothing.
async function markShown(keys){
  var list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
  if(!list.length) return;
  try{
    var cache = await caches.open(SW_DEDUP_CACHE);
    await Promise.all(list.map(function(k){
      return cache.put('/__th_dedup__/' + encodeURIComponent(k), new Response(String(Date.now())));
    }));
  }catch(e){}
}

// ── Per-device main dashboard (scope gate) ─────────────────────────────────
// The SW draws the OS notification even when the app is FULLY CLOSED, so it
// can't read the page's localStorage td6_mainDash at that moment. The page
// pushes its current main here (on load + whenever it changes); we persist it
// in a Cache entry that survives the SW being evicted. onBackgroundMessage then
// gates each push: a profile-scoped reminder (tony/veda) draws ONLY when this
// device's stored main equals it. Belt-and-suspenders over the Worker's
// send-side fcm_tokens.mainDash filter, which can be stale.
var SW_MAINDASH_CACHE = 'th-maindash';
var SW_MAINDASH_URL = '/__th_maindash__';
async function setStoredMainDash(dash){
  // NEVER persist 'all'/empty as this device's main. The page posts whatever
  // localStorage holds at load time, and that is 'all' before a profile has been
  // picked (or on the very first paint after a data clear). Storing it made
  // shouldShowForDash('tony') compare 'all' === 'tony' → false and SILENTLY DROP
  // every profile-scoped push on that device — a desktop could go permanently
  // deaf while the phone kept working. Treat 'all' as "unknown": leave whatever
  // is stored alone so the gate falls back to trusting the Worker's send-side
  // scoping (which is already correct) instead of swallowing the notification.
  // 'none' is NOT "unknown" — it is an explicit opt-out (Un-main), so it falls
  // through and IS persisted; otherwise a closed-app push would keep drawing on
  // a device the user deliberately unlinked.
  if(!dash || dash === 'all') return;
  try{
    var cache = await caches.open(SW_MAINDASH_CACHE);
    await cache.put(SW_MAINDASH_URL, new Response(String(dash)));
  }catch(e){}
}
async function getStoredMainDash(){
  try{
    var cache = await caches.open(SW_MAINDASH_CACHE);
    var hit = await cache.match(SW_MAINDASH_URL);
    if(hit) return (await hit.text()) || null;
  }catch(e){}
  return null; // unknown — caller falls back to showing (trusts send-side scope)
}
// The profile most recently OPENED on this device, which is not always the one
// it is main for: the first profile opened on a device claims main permanently,
// so the other person can use it every day and still fail every main-based gate.
// That is fine for a scheduled reminder (a personal alarm belongs to the main
// profile) and wrong for a Plans event, which is addressed to a person. Empty is
// never stored, same rule as the main above: a page that has not picked a
// profile yet must not overwrite what an earlier session already told us.
var SW_LASTDASH_URL = '/__th_lastdash__';
async function setStoredLastDash(dash){
  if(!dash) return;
  try{
    var cache = await caches.open(SW_MAINDASH_CACHE);
    await cache.put(SW_LASTDASH_URL, new Response(String(dash)));
  }catch(e){}
}
async function getStoredLastDash(){
  try{
    var cache = await caches.open(SW_MAINDASH_CACHE);
    var hit = await cache.match(SW_LASTDASH_URL);
    if(hit) return (await hit.text()) || null;
  }catch(e){}
  return null;
}
// shouldShow: a banner/notification fires only if THIS device's main matches the
// reminder's dash. 'all' always shows. If we've never been told the main yet
// (stored===null), show — the Worker already scoped the send, and the page will
// populate this on its next load.
async function shouldShowForDash(dash, kind){
  var stored = await getStoredMainDash();
  // 'none' = the user pressed Un-main on this device: it is main for NEITHER
  // profile and must draw nothing at all. Tested before the 'all' shortcut,
  // since an 'all'-tagged reminder still belongs to one of the two TaskHubs.
  if(stored === 'none') return false;
  if(!dash || dash === 'all') return true;
  if(stored === null) return true;      // unknown — trust the send-side scope
  if(stored === dash) return true;
  // A Plans EVENT is addressed to a person, not to this device's role, so the
  // profile actually in use here answers it. Without this a device whose main is
  // the other profile drew nothing when the app was closed — and its open-app
  // banner was gated the same way — so a proposed plan reached neither surface.
  // Scheduled reminders are unaffected: they never carry kind==='event'.
  if(kind !== 'event') return false;
  var last = await getStoredLastDash();
  return last === dash;
}

// Page → SW: receive the current main dashboard and persist it.
self.addEventListener('message', function(e){
  var msg = e.data || {};
  if(msg && msg.type === 'th-set-maindash'){
    e.waitUntil(setStoredMainDash(msg.mainDash));
  }
  if(msg && msg.type === 'th-set-lastdash'){
    e.waitUntil(setStoredLastDash(msg.lastDash));
  }
  if(msg && msg.type === 'th-mark-shown'){
    // `keys` (array) is the current shape; `key` kept for an older page build.
    e.waitUntil(markShown(msg.keys || msg.key));
  }
});

// Post the reminder to every open client so a backgrounded (open-but-unfocused)
// tab shows the in-app banner too — not just the OS notification. The page
// dedups against its own fired-set so this can't double up with the foreground
// onMessage path. Fully-closed tabs have no client to receive this (OS
// notification still fires); on next open the page banner just won't replay.
function postBannerToClients(id, body, dash, kind){
  return self.clients.matchAll({ type:'window', includeUncontrolled:true }).then(function(list){
    list.forEach(function(c){ try{ c.postMessage({ type:'th-notif-banner', id:id, body:body, dash:dash||'all', kind:kind||'reminder' }); }catch(e){} });
  });
}

// TradeHub's alerts (kind 'quant', from taskhub-reminders /quant-push): Tony's
// devices only, so the same strict gate as a reminder (this device's main must
// be Tony's). Drawn as TradeHub's own card; `tag` collapses repeats of one rule;
// a tap opens the alert's place in TradeHub (notificationclick, below). Not
// handed to TaskHub's open windows: it is TradeHub's, not a TaskHub reminder.
var QUANT_PAGE = 'https://a1-priv.av1.workers.dev/tradehub.html';
function quantUrl(u){ return (typeof u === 'string' && u.indexOf(QUANT_PAGE) === 0) ? u : QUANT_PAGE; }
function showQuant(d){
  return shouldShowForDash('tony', 'reminder').then(function(allowed){
    if(!allowed) return;
    return self.registration.showNotification(d.title || 'TradeHub alert', {
      body: d.body && d.body !== d.title ? d.body : '',
      tag: d.tag || 'tbq',
      renotify: true,
      data: { kind: 'quant', url: quantUrl(d.url) },
      // TradeHub's logo, a PNG: Android does not draw an SVG here.
      icon: 'https://a1-priv.av1.workers.dev/TradeHub/img/icon-192.png'
    });
  });
}

if (messaging) messaging.onBackgroundMessage(function(payload){
  const d = payload.data || {};
  if (d.kind === 'quant') return showQuant(d);
  const body  = d.body || d.title || 'Task reminder';
  const id    = d.id || '';
  const dash  = d.dash || 'all';
  // 'event' (a Plans notification) or 'reminder' (a scheduled alarm). Absent on
  // a push from an older worker → the stricter reminder gate, as before.
  const kind  = d.kind || 'reminder';
  const key   = swOccKey(d.id);
  const tag   = (d.id || 'th') + '_' + Date.now() + '_' + Math.random().toString(36).slice(2,7);
  // SCOPE FIRST: a profile-scoped reminder must NOT draw on a device whose
  // current main is the other profile (or unset='all'). Closed-app pushes hit
  // here, so this is the only gate that can stop a wrong-profile OS notification
  // when the cloud token's mainDash is stale.
  return shouldShowForDash(dash, kind).then(function(allowed){
    if(!allowed) return; // wrong profile for this device — draw nothing
    return alreadyShown([key, swContentKey(dash, body)]).then(function(dup){
      if(dup) return; // same occurrence already shown on this device — skip
    // Draw the OS notification-centre card, then hand the same reminder to any
    // open window (see the .then after showNotification). The PAGE decides what
    // to do with it: a DESKTOP window renders the in-app banner too, so an
    // open-but-unfocused desktop gets BOTH surfaces. Previously it got the OS
    // card and nothing in-app, while a FOCUSED desktop got the banner and
    // nothing in the notification center. MOBILE pages ignore the post, keeping
    // the OS card as the single surface there.
      return self.registration.showNotification('\u2726 TaskHub', {
        body: body,
        tag: tag,
        renotify: true,
        requireInteraction: true,
        // Read back by notificationclick: a Plans card opens the Plans panel.
        data: { kind: kind, dash: dash },
        icon: 'data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20viewBox%3D%270%200%2096%2096%27%3E%3Crect%20width%3D%2796%27%20height%3D%2796%27%20rx%3D%2722%27%20fill%3D%27%234a7c59%27/%3E%3Ctext%20x%3D%2750%25%27%20y%3D%2765%25%27%20text-anchor%3D%27middle%27%20font-size%3D%2756%27%3E%E2%9C%93%3C/text%3E%3C/svg%3E'
      }).then(function(){
        // Best-effort — must never block or fail the card that was just drawn.
        return postBannerToClients(id, body, dash, kind).catch(function(){});
      });
    });
  });
});

// Focus / open the app when a notification is tapped. A Plans card (kind
// 'event') also opens the Plans panel for the profile it was addressed to: an
// open window is told to, and a cold open goes to ./#plans-<profile>. Before
// this a tap only focused TaskHub on whatever it last showed, so the plan the
// notification was about was nowhere on screen.
self.addEventListener('notificationclick', function(event){
  event.notification.close();
  var d = event.notification.data || {};
  // A TradeHub alert opens TradeHub at the alert (another site: always a new tab).
  if (d.kind === 'quant') { event.waitUntil(clients.openWindow ? clients.openWindow(quantUrl(d.url)) : Promise.resolve()); return; }
  var plans = d.kind === 'event';
  var dash = (d.dash === 'tony' || d.dash === 'veda') ? d.dash : '';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list){
      for (const c of list) {
        if ('focus' in c) {
          if (plans) { try { c.postMessage({ type: 'th-open-plans', dash: dash }); } catch(e){} }
          return c.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(plans ? './#plans' + (dash ? '-' + dash : '') : './');
    })
  );
});
