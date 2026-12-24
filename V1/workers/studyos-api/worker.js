/* ============================================================================
 * studyos-api — Cloudflare Worker
 * ============================================================================
 * Its jobs, all on the FREE Workers plan (plus /yt/search, YouTube results
 * for a note's videos: see yt.js):
 *
 *   1. APP LOCK AUTH  (HTTP)
 *      Owns the StudyOS password. Stores only a salted PBKDF2-SHA256 hash in
 *      Workers KV — never the password, and never anything the browser holds.
 *
 *   2. REMINDER CRON  (scheduled)
 *      Every minute, reads Firestore /reminders for anything due, sends it
 *      through FCM so it arrives with StudyOS CLOSED, then deletes the doc.
 *
 * ── ROUTES ────────────────────────────────────────────────────────────────
 *   GET  /health                     → { ok, kv, fcm }  (setup check)
 *   POST /auth/journal/set-lock      { journal, entryId, password, hint }
 *   POST /auth/journal/verify        { journal, entryId, password }
 *   POST /auth/journal/remove-lock   { journal, entryId, password }
 *   POST /auth/journal/update-hint   { journal, entryId, password, hint }
 *   POST /auth/journal/hint          { journal, entryId }        → { hint }
 *   POST /auth/reset/request         { journal, entryId }        → { code }
 *   POST /auth/reset/confirm         { journal, entryId, code, password, hint }
 *
 * ── BINDINGS (wrangler.toml / secrets) ────────────────────────────────────
 *   KV   TOKEN_CACHE            lock hashes, reset codes, cached Google token
 *   var  FIREBASE_PROJECT_ID    the Firebase project id (the Index project)
 *   sec  FIREBASE_CLIENT_EMAIL  service-account email   (wrangler secret put)
 *   sec  FIREBASE_PRIVATE_KEY   service-account private key
 *   var  ALLOWED_ORIGINS        comma-separated site origins allowed to call
 *   var  REMINDERS_COLLECTION   default 'studyos_reminders'
 *   var  TOKENS_COLLECTION      default 'studyos_fcm_tokens'
 *
 * ⚠️ COLLECTION NAMING IS LOAD-BEARING. StudyOS shares the Index project, and
 * Index runs its OWN reminder cron over the `reminders` / `fcm_tokens`
 * collections. If this worker swept those same collections, both crons would
 * pick up the same documents — duplicate notifications, plus a race where one
 * deletes a document the other is still sending. The studyos_ prefix keeps the
 * two reminder systems completely separate. Do not "tidy" it away.
 *
 * The cron half needs the two secrets. The App Lock half does NOT — deploy
 * without them and passwords work while push stays dormant.
 *
 * ── WHY THE RESET CODE COMES BACK IN THE RESPONSE ─────────────────────────
 * /auth/reset/request returns the code to the page, which emails it through
 * Formspree from the browser. That looks odd but grants an attacker nothing:
 * set-lock is itself unauthenticated (it is a personal single-user app), so
 * anyone who could call reset could already call set-lock. Browser-origin
 * email is the proven path; server-origin email would need another provider.
 * ========================================================================== */

import { searchYouTube } from './yt.js';

const PBKDF2_ITER    = 100000;
const RESET_TTL      = 15 * 60;   // seconds a reset code stays valid
const RESET_MAX_TRIES = 6;        // wrong guesses before the code is burned

/* ── CORS ──────────────────────────────────────────────────────────────────
 * Echo the caller's origin when it is on the allow-list. Set ALLOWED_ORIGINS
 * to your real site once deployed; '*' is fine while testing but lets any page
 * attempt a password guess against your worker. */
function corsHeaders(origin, env) {
  const allowed = String((env && env.ALLOWED_ORIGINS) || '*')
    .split(',').map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes('*') || (origin && allowed.includes(origin));
  return {
    'Access-Control-Allow-Origin': ok ? (origin || '*') : allowed[0] || 'null',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
function json(body, origin, env, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(origin, env) },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url    = new URL(request.url);
    const path   = url.pathname;
    const origin = request.headers.get('Origin');

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin, env) });
    }

    if (path === '/health') {
      return json({
        ok: true,
        kv:  !!env.TOKEN_CACHE,
        fcm: !!(env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && env.FIREBASE_PROJECT_ID),
      }, origin, env);
    }

    if (path.startsWith('/auth/')) return handleAuth(path, request, env, origin);

    if (path === '/reels') return handleReels(request, env, origin);

    // Note videos: YouTube results for one concept (yt.js, edge-cached 7 days).
    if (path === '/yt/search' && request.method === 'GET') {
      try { return json({ ok: true, ...(await searchYouTube(url.searchParams.get('q'), ctx)) }, origin, env); }
      catch (e) { return json({ ok: false, error: String(e && e.message || e) }, origin, env, 502); }
    }

    if (path === '/notify') return handleNotify(request, env, origin);

    // Read-only. The widget's OWN Firebase SDK writes dashboards/veda_reels_cfg
    // directly (it's already authenticated, so there is no need to round-trip
    // through this Worker for that write) — this route exists purely so the
    // harvester, which runs as a plain Python script with no Firebase SDK, can
    // read it: watchShortcode (which reel to prioritize a video URL for) and
    // now refreshRequestedAt (the PC-side bridge watcher's poll target for the
    // widget's one-click refresh button — see server.py's _reels_watch_loop).
    if (path === '/reels-cfg' && request.method === 'GET') {
      const key = env.REELS_KEY;
      if (!key || request.headers.get('X-Reels-Key') !== key) {
        return json({ ok: false, error: 'unauthorized' }, origin, env, 401);
      }
      let token;
      try { token = await getGoogleAccessToken(env); }
      catch (e) { return json({ ok: false, error: String(e) }, origin, env, 502); }
      const docUrl = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}` +
                     `/databases/(default)/documents/dashboards/veda_reels_cfg`;
      const r = await fetch(docUrl, { headers: { Authorization: `Bearer ${token}` } });
      if (r.status === 404) return json({ ok: true, watchShortcode: '' }, origin, env);
      if (!r.ok) return json({ ok: false, error: 'firestore read ' + r.status }, origin, env, 502);
      const f = (await r.json()).fields || {};
      return json({
        ok: true,
        watchShortcode: f.watchShortcode ? fsDec(f.watchShortcode) : '',
        collection: f.collection ? fsDec(f.collection) : '',
        refreshRequestedAt: f.refreshRequestedAt ? fsDec(f.refreshRequestedAt) : 0,
      }, origin, env);
    }

    return json({ ok: false, error: 'unknown route' }, origin, env, 404);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env));
  },
};

/* ══ APP LOCK AUTH ═══════════════════════════════════════════════════════ */

const jKey = (journal, entryId) => `jlock:${journal}:${entryId}`;

async function getJSON(env, key) {
  try { return await env.TOKEN_CACHE.get(key, 'json'); } catch { return null; }
}

async function handleAuth(path, request, env, origin) {
  if (request.method !== 'POST') return json({ ok: false, error: 'POST only' }, origin, env, 405);
  if (!env.TOKEN_CACHE) return json({ ok: false, error: 'KV not bound' }, origin, env, 500);

  let body = {};
  try { body = await request.json(); }
  catch { return json({ ok: false, error: 'bad json' }, origin, env, 400); }

  const { journal, entryId, password, hint } = body;

  // Security pass 2026-12-07: set-lock used to overwrite an EXISTING password
  // with no proof of the old one (anyone could take the lock over), and the
  // verify/remove/hint routes had no limit on wrong guesses. Changing a
  // password still works exactly as the page does it: remove-lock with the
  // current password first, then set-lock.
  const gKey = 'fail:' + (journal && entryId ? jKey(journal, entryId) : 'none');
  if (/^\/auth\/journal\/(verify|remove-lock|update-hint)$/.test(path)) {
    const wait = await sosGuessBlocked(env, gKey);
    if (wait) return json({ ok: false, error: 'throttled', retryAfter: wait }, origin, env, 429);
  }

  if (path === '/auth/journal/set-lock') {
    if (!journal || !entryId || !password) return json({ ok: false, error: 'missing fields' }, origin, env, 400);
    if (await getJSON(env, jKey(journal, entryId))) return json({ ok: false, error: 'needs-current' }, origin, env, 409);
    const rec = await makeHash(password);
    rec.hint = typeof hint === 'string' ? hint : '';
    await env.TOKEN_CACHE.put(jKey(journal, entryId), JSON.stringify(rec));
    return json({ ok: true }, origin, env);
  }

  if (path === '/auth/journal/verify') {
    if (!journal || !entryId || !password) return json({ ok: false }, origin, env);
    const rec = await getJSON(env, jKey(journal, entryId));
    if (!rec) return json({ ok: false, noLock: true }, origin, env);
    const good = await verifyHash(password, rec);
    if (good) await env.TOKEN_CACHE.delete(gKey).catch(() => {}); else await sosGuessFail(env, gKey);
    return json({ ok: good }, origin, env);
  }

  if (path === '/auth/journal/remove-lock') {
    if (!journal || !entryId || !password) return json({ ok: false }, origin, env);
    const rec = await getJSON(env, jKey(journal, entryId));
    if (!rec) return json({ ok: true }, origin, env);          // already gone
    if (!(await verifyHash(password, rec))) { await sosGuessFail(env, gKey); return json({ ok: false }, origin, env); }
    await env.TOKEN_CACHE.delete(jKey(journal, entryId));
    return json({ ok: true }, origin, env);
  }

  if (path === '/auth/journal/update-hint') {
    if (!journal || !entryId || !password) return json({ ok: false }, origin, env);
    const rec = await getJSON(env, jKey(journal, entryId));
    if (!rec || !(await verifyHash(password, rec))) { if (rec) await sosGuessFail(env, gKey); return json({ ok: false }, origin, env); }
    rec.hint = typeof hint === 'string' ? hint : '';
    await env.TOKEN_CACHE.put(jKey(journal, entryId), JSON.stringify(rec));
    return json({ ok: true }, origin, env);
  }

  if (path === '/auth/journal/hint') {
    if (!journal || !entryId) return json({ noLock: true }, origin, env);
    const rec = await getJSON(env, jKey(journal, entryId));
    if (!rec) return json({ noLock: true }, origin, env);
    return json({ ok: true, hint: rec.hint || '' }, origin, env);
  }

  /* ── Password reset by emailed code ─────────────────────────────────────── */
  if (path === '/auth/reset/request') {
    if (!journal || !entryId) return json({ ok: false, error: 'missing fields' }, origin, env, 400);
    const key  = jKey(journal, entryId);
    const lock = await getJSON(env, key);
    if (!lock) return json({ ok: false, noLock: true }, origin, env);
    // The code is emailed FROM HERE and never returned (security pass
    // 2026-12-07): handing it to the caller so the page could mail it meant
    // anyone could request a code, read it, and set a new password. One
    // request a minute, so nobody can flood the inbox or the Formspree quota.
    const prev = await getJSON(env, 'reset:' + key);
    if (prev && prev.at && Date.now() - prev.at < 60 * 1000) return json({ ok: false, error: 'throttled', retryAfter: 60 }, origin, env, 429);
    const code = genResetCode();
    await env.TOKEN_CACHE.put('reset:' + key,
      JSON.stringify({ code: await makeHash(code), exp: Date.now() + RESET_TTL * 1000, tries: 0, at: Date.now() }),
      { expirationTtl: RESET_TTL });
    const label = 'StudyOS';
    let emailed = false;
    try {
      const r = await fetch(RESET_MAIL_ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          subject: label + ' — Password Reset Code', _subject: label + ' — Password Reset Code',
          message: 'Your password reset code for ' + label + ' is:\n\n    ' + code
            + '\n\nEnter this code in ' + label + ' to set a new password. It expires in 15 minutes.'
            + '\nIf you did not request this, you can ignore this email.\n\n— ' + label,
        }),
      });
      emailed = r.ok;
    } catch (_) {}
    return json({ ok: emailed, emailed, error: emailed ? undefined : 'mail-failed' }, origin, env);
  }

  if (path === '/auth/reset/confirm') {
    const code = String(body.code || '').trim().toUpperCase();
    if (!journal || !entryId || !code || !password) return json({ ok: false, error: 'missing fields' }, origin, env, 400);
    const key = jKey(journal, entryId);
    const rr  = await getJSON(env, 'reset:' + key);
    if (!rr) return json({ ok: false, error: 'expired' }, origin, env);
    if (Date.now() > (rr.exp || 0)) {
      await env.TOKEN_CACHE.delete('reset:' + key);
      return json({ ok: false, error: 'expired' }, origin, env);
    }
    if (!(await verifyHash(code, rr.code))) {
      rr.tries = (rr.tries || 0) + 1;
      if (rr.tries >= RESET_MAX_TRIES) {
        await env.TOKEN_CACHE.delete('reset:' + key);
        return json({ ok: false, error: 'locked' }, origin, env);
      }
      // Preserve the ORIGINAL window rather than resetting the TTL on each try,
      // so guessing can't keep a code alive indefinitely.
      const remainingTtl = Math.max(60, Math.ceil(((rr.exp || 0) - Date.now()) / 1000));
      await env.TOKEN_CACHE.put('reset:' + key, JSON.stringify(rr), { expirationTtl: remainingTtl });
      return json({ ok: false, error: 'badcode', remaining: RESET_MAX_TRIES - rr.tries }, origin, env);
    }
    const newRec = await makeHash(password);
    newRec.hint = typeof hint === 'string' ? hint : '';
    await env.TOKEN_CACHE.put(key, JSON.stringify(newRec));
    await env.TOKEN_CACHE.delete('reset:' + key);
    return json({ ok: true }, origin, env);
  }

  return json({ ok: false, error: 'unknown route' }, origin, env, 404);
}

// StudyOS's Formspree form (public, the same one config.js names): it delivers
// to the form owner's inbox, so no address has to live here.
const RESET_MAIL_ENDPOINT = 'https://formspree.io/f/xrenqnrp';

// Brute-force budget per lock: 8 wrong answers, then 15 minutes of refusals.
// Written only on a failure, so normal unlocking costs no KV writes.
const SOS_GUESS_MAX = 8, SOS_GUESS_WINDOW = 15 * 60;
async function sosGuessBlocked(env, k) {
  const r = await getJSON(env, k);
  if (r && r.until && Date.now() < r.until) return Math.max(1, Math.ceil((r.until - Date.now()) / 1000));
  return 0;
}
async function sosGuessFail(env, k) {
  const r = await getJSON(env, k);
  const n = ((r && r.n) || 0) + 1;
  const until = n >= SOS_GUESS_MAX ? Date.now() + SOS_GUESS_WINDOW * 1000 : 0;
  try { await env.TOKEN_CACHE.put(k, JSON.stringify({ n, until }), { expirationTtl: SOS_GUESS_WINDOW }); } catch (_) {}
}

/* ══ PASSWORD HASHING ════════════════════════════════════════════════════ */

function b64(bytes) { let s = ''; new Uint8Array(bytes).forEach(b => s += String.fromCharCode(b)); return btoa(s); }
function fromB64(str) { return Uint8Array.from(atob(str), c => c.charCodeAt(0)); }

async function pbkdf2(password, saltBytes, iter) {
  const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: iter, hash: 'SHA-256' }, km, 256);
  return new Uint8Array(bits);
}

async function makeHash(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { hash: b64(await pbkdf2(password, salt, PBKDF2_ITER)), salt: b64(salt), iter: PBKDF2_ITER };
}

async function verifyHash(password, rec) {
  if (!rec || !rec.hash || !rec.salt) return false;
  const got  = await pbkdf2(password, fromB64(rec.salt), rec.iter || PBKDF2_ITER);
  const want = fromB64(rec.hash);
  if (got.length !== want.length) return false;
  // Constant-time compare: never leak how much of the hash matched via timing.
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

function genResetCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no I, L, O, 0, 1
  const r = crypto.getRandomValues(new Uint8Array(6));
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[r[i] % alphabet.length];
  return s;
}

/* ══ REMINDER CRON ═══════════════════════════════════════════════════════
 * Reads only a NARROW due-window each tick. An unbounded query would return —
 * and bill for — up to 100 future-dated docs every single minute; bounding the
 * upper edge means a normal tick reads 0–2 docs.
 *
 *   lower: now - 90s   (covers a missed tick / clock skew)
 *   upper: now + 60s   (anything due before the next tick)
 *
 * Once an hour the lower bound widens to -2h to recover reminders that were
 * missed entirely (worker hiccup), without paying that read cost every tick.
 * ════════════════════════════════════════════════════════════════════════ */
async function runReminders(env) {
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) {
    return;   // push not configured — nothing to do, and nothing to warn about
  }

  const now = Date.now();
  let accessToken;
  try { accessToken = await getGoogleAccessToken(env); }
  catch (e) { console.error('[reminders] auth failed:', e.message); return; }

  const projectId = env.FIREBASE_PROJECT_ID;
  const baseUrl   = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  const authHdr   = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };

  const staleSweep = new Date(now).getUTCMinutes() === 0;
  const lower = staleSweep ? now - 2 * 60 * 60 * 1000 : now - 90 * 1000;
  const upper = now + 60 * 1000;

  // See the header note: these MUST stay distinct from Index's own
  // `reminders` / `fcm_tokens`, which have their own cron.
  const REMINDERS = env.REMINDERS_COLLECTION || 'studyos_reminders';
  const TOKENS    = env.TOKENS_COLLECTION    || 'studyos_fcm_tokens';

  // Single-field range filter on notifyAt → no composite index required.
  const queryRes = await fetch(`${baseUrl}:runQuery`, {
    method: 'POST', headers: authHdr,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: REMINDERS }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'notifyAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { integerValue: String(lower) } } },
              { fieldFilter: { field: { fieldPath: 'notifyAt' }, op: 'LESS_THAN_OR_EQUAL',    value: { integerValue: String(upper) } } },
            ],
          },
        },
        orderBy: [{ field: { fieldPath: 'notifyAt' }, direction: 'ASCENDING' }],
        limit: 50,
      },
    }),
  });
  if (!queryRes.ok) { console.error('[reminders] query failed:', await queryRes.text()); return; }

  const results = await queryRes.json();
  if (!Array.isArray(results)) return;

  const due = results.filter(r => r.document);
  if (!due.length) return;
  console.log(`[reminders] tick read ${due.length} doc(s) | window ${staleSweep ? '-2h' : '-90s'}..+60s`);

  // Fetch device tokens only when something is actually due.
  let tokens = [];
  const tokenDoc = new Map(), gone = new Set();   // token -> its document; tokens FCM says no longer exist
  try {
    const tRes = await fetch(`${baseUrl}/${TOKENS}`, { headers: authHdr });
    if (tRes.ok) {
      const tj = await tRes.json();
      for (const d of tj.documents || []) {
        const tk = d.fields?.token?.stringValue;
        if (tk) { tokens.push(tk); tokenDoc.set(tk, d.name); }
      }
    }
  } catch (e) { console.warn('[reminders] token fetch failed:', e.message); }

  if (!tokens.length) { console.warn(`[reminders] no device tokens in ${TOKENS}`); return; }

  for (const r of due) {
    const f     = r.document.fields || {};
    const id    = f.id?.stringValue || '';
    const title = f.title?.stringValue || 'StudyOS reminder';
    const bodyT = f.body?.stringValue || 'StudyOS';

    let delivered = false;
    for (const token of tokens) {
      if (gone.has(token)) continue;
      try { await sendFCM(projectId, token, title, bodyT, id, accessToken); delivered = true; }
      catch (e) {
        // An unregistered token is a device that uninstalled or cleared data. It was kept, so every later
        // reminder tried it again for good: its document goes now (below), once.
        if (e.status === 404 || e.code === 'UNREGISTERED') gone.add(token);
        console.warn('[reminders] send failed:', e.message);
      }
    }
    // Delete once handled so it can never fire twice. Deleting even when every
    // send failed is deliberate: a permanently-undeliverable reminder would
    // otherwise be retried every tick for two hours.
    try {
      await fetch(`https://firestore.googleapis.com/v1/${r.document.name}`, { method: 'DELETE', headers: authHdr });
    } catch (e) { console.warn('[reminders] delete failed:', e.message); }
    if (delivered) console.log(`[reminders] sent "${title}" (${id})`);
  }
  for (const tk of gone) {
    const name = tokenDoc.get(tk);
    if (!name) continue;
    try { await fetch(`https://firestore.googleapis.com/v1/${name}`, { method: 'DELETE', headers: authHdr }); }
    catch (e) { console.warn('[reminders] token delete failed:', e.message); }
  }
}

/* POST /notify {title, body} — an immediate push to every StudyOS device.
 *
 * For the StudyOS helper on Veda's PC (tools/sos-browser), which has no
 * Firebase credential by design: it sends the D2L sign-in number here so she
 * can type it into Microsoft Authenticator. AUTH is X-Reels-Key, the secret
 * that helper already shares with this worker (see /reels-cfg). Capped at
 * NOTIFY_PER_HOUR by one KV counter, so a looping caller cannot flood her
 * phone or this account's quota. */
const NOTIFY_PER_HOUR = 6;

async function handleNotify(request, env, origin) {
  if (request.method !== 'POST') return json({ ok: false, error: 'POST only' }, origin, env, 405);
  const key = env.REELS_KEY;
  if (!key || request.headers.get('X-Reels-Key') !== key) {
    return json({ ok: false, error: 'unauthorized' }, origin, env, 401);
  }
  let b = {};
  try { b = await request.json(); } catch { return json({ ok: false, error: 'bad json' }, origin, env, 400); }
  const title = String(b.title || '').trim().slice(0, 80);
  const body = String(b.body || '').trim().slice(0, 200);
  if (!title) return json({ ok: false, error: 'title required' }, origin, env, 400);
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) {
    return json({ ok: false, error: 'push not configured' }, origin, env, 503);
  }

  if (env.TOKEN_CACHE) {
    const slot = 'notify:' + Math.floor(Date.now() / 3600000);
    const n = parseInt((await env.TOKEN_CACHE.get(slot)) || '0', 10);
    if (n >= NOTIFY_PER_HOUR) return json({ ok: false, error: 'hourly limit reached' }, origin, env, 429);
    await env.TOKEN_CACHE.put(slot, String(n + 1), { expirationTtl: 7200 });
  }

  let accessToken;
  try { accessToken = await getGoogleAccessToken(env); }
  catch (e) { return json({ ok: false, error: 'auth failed' }, origin, env, 502); }
  const projectId = env.FIREBASE_PROJECT_ID;
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  const TOKENS = env.TOKENS_COLLECTION || 'studyos_fcm_tokens';
  const tRes = await fetch(`${baseUrl}/${TOKENS}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!tRes.ok) return json({ ok: false, error: 'token read ' + tRes.status }, origin, env, 502);
  const tokens = ((await tRes.json()).documents || [])
    .map(d => d.fields && d.fields.token && d.fields.token.stringValue).filter(Boolean);
  if (!tokens.length) return json({ ok: false, error: 'no devices have StudyOS notifications on' }, origin, env, 404);

  const id = 'notify-' + Date.now();
  const sent = await Promise.all(tokens.map(t =>
    sendFCM(projectId, t, title, body, id, accessToken).then(() => 1, () => 0)));
  return json({ ok: true, devices: tokens.length, sent: sent.reduce((a, c) => a + c, 0) }, origin, env);
}

async function sendFCM(projectId, token, title, body, id, accessToken) {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        token,
        // DATA-ONLY (no `notification` block). This guarantees the service
        // worker's onBackgroundMessage runs for EVERY message and draws it with
        // a unique tag, so several same-minute reminders can't be collapsed or
        // silently dropped by the browser's auto-display path.
        data: { id: String(id || ''), title: String(title), body: String(body), app: 'studyos' },
        android: { priority: 'high' },
        // A UNIQUE Topic per message stops the push service coalescing two
        // reminders fired at the same instant to the same device.
        webpush: { headers: { Urgency: 'high', TTL: '600', Topic: crypto.randomUUID().replace(/-/g, '') } },
      },
    }),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    const err = new Error(j.error?.message || String(res.status));
    err.status = res.status;
    err.code = (j.error?.details || []).map(d => d && d.errorCode).find(Boolean) || j.error?.status || '';
    throw err;
  }
}

/* ══ GOOGLE SERVICE-ACCOUNT TOKEN ════════════════════════════════════════
 * Signs a JWT with the service-account key and exchanges it for an access
 * token. Cached in memory and KV so a normal tick makes no token call at all.
 * ════════════════════════════════════════════════════════════════════════ */
let _memToken = null;

async function getGoogleAccessToken(env) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (_memToken && _memToken.expiresAt > nowSec + 300) return _memToken.token;

  if (env.TOKEN_CACHE) {
    try {
      const kv = await env.TOKEN_CACHE.get('gat', 'json');
      if (kv && kv.expiresAt > nowSec + 300) { _memToken = kv; return kv.token; }
    } catch (e) { console.warn('[reminders] KV read error:', e.message); }
  }

  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim  = b64url(JSON.stringify({
    iss: env.FIREBASE_CLIENT_EMAIL,
    sub: env.FIREBASE_CLIENT_EMAIL,
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec, exp: nowSec + 3600,
    scope: 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/datastore',
  }));
  const payload = `${header}.${claim}`;

  // Robust PEM parsing. A pasted secret arrives in several broken shapes:
  //   • real newlines (correct)          • literal "\n" two-char sequences
  //   • base64url chars (-/_) for +//    • stray wrapping quotes
  // Normalize all of them so a slightly-mangled secret still works.
  const raw = (env.FIREBASE_PRIVATE_KEY || '')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '')
    .replace(/^['"]|['"]$/g, '');
  const pemBody = raw
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+').replace(/_/g, '/')
    .trim();
  if (!pemBody || pemBody.length < 100) {
    throw new Error('FIREBASE_PRIVATE_KEY empty or too short after parsing — re-upload the secret');
  }

  const keyBytes = Uint8Array.from(atob(pemBody), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', keyBytes.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(payload));
  const jwt = `${payload}.${b64url(sig)}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
  });
  if (!res.ok) throw new Error(`Token exchange failed: ${await res.text()}`);
  const j = await res.json();

  const entry = { token: j.access_token, expiresAt: nowSec + 3600 };
  _memToken = entry;
  if (env.TOKEN_CACHE) {
    try { await env.TOKEN_CACHE.put('gat', JSON.stringify(entry), { expirationTtl: 3300 }); }
    catch (e) { console.warn('[reminders] KV write error:', e.message); }
  }
  return entry.token;
}

function b64url(data) {
  const b = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = ''; b.forEach(x => s += String.fromCharCode(x));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* ══ SAVED REELS ══════════════════════════════════════════════════════════
 * The cloud home for the saved-Instagram-reels widget in Veda's TaskHub.
 *
 * WHY A WORKER AND NOT DIRECT FIRESTORE
 * The widget itself reads Firestore directly through the page's own SDK, so
 * this route exists for the WRITE side: the harvest runs on a PC (Workers
 * cannot drive a browser, and reading a saved collection needs a logged-in
 * Instagram session) and has no Firebase credential by design — a process
 * driving a logged-in session is exactly the one that should not also hold
 * cloud write access. It POSTs here instead, and this Worker writes Firestore
 * with the service account.
 *
 * Nothing is stored on disk and nothing is served from localhost: after the
 * harvest POSTs, every device — phone included — reads the cloud.
 *
 * GET  /reels  → { ok, reels, collections, collection, user, count, omitted,
 *                  filesBase, savedAt }
 * PUT  /reels  ← { reels, collections, collection, user, filesBase }
 *
 * AUTH: X-Reels-Key must match the REELS_KEY secret. The document holds the
 * contents of a private collection, so the route is not public.
 */

// Firestore rejects any document over 1 MiB, and a rejected write is how
// external data once wedged a device's write queue for good. Capped here,
// server-side, so no client can push the document over the edge. Truncation is
// newest-first: the harvest appends, so the tail is the oldest saves, and a
// shuffle widget wants recent ones most.
const REELS_DOC_BUDGET = 700 * 1024;
const REELS_DOC_PATH   = 'dashboards/veda_reels';

// Firestore typed values, for the shapes this route actually stores.
function fsEnc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string')  return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number')  return Number.isInteger(v)
    ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fsEnc) } };
  const fields = {};
  for (const k of Object.keys(v)) fields[k] = fsEnc(v[k]);
  return { mapValue: { fields } };
}

function fsDec(v) {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue'    in v) return null;
  if ('stringValue'  in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue'  in v) return v.doubleValue;
  if ('arrayValue'   in v) return (v.arrayValue.values || []).map(fsDec);
  if ('mapValue'     in v) {
    const out = {}, f = v.mapValue.fields || {};
    for (const k of Object.keys(f)) out[k] = fsDec(f[k]);
    return out;
  }
  return null;
}

async function handleReels(request, env, origin) {
  const key = env.REELS_KEY;
  if (!key || request.headers.get('X-Reels-Key') !== key) {
    return json({ ok: false, error: 'unauthorized' }, origin, env, 401);
  }
  const projectId = env.FIREBASE_PROJECT_ID;
  if (!projectId) return json({ ok: false, error: 'no project id' }, origin, env, 500);

  let token;
  try { token = await getGoogleAccessToken(env); }
  catch (e) { return json({ ok: false, error: 'auth: ' + (e && e.message || e) }, origin, env, 502); }

  const docUrl = `https://firestore.googleapis.com/v1/projects/${projectId}` +
                 `/databases/(default)/documents/${REELS_DOC_PATH}`;
  const authHdr = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  if (request.method === 'GET') {
    const r = await fetch(docUrl, { headers: authHdr });
    // A missing document is the pre-first-harvest state, not an error.
    if (r.status === 404) {
      return json({ ok: true, reels: [], collections: [], collection: '',
                    user: '', count: 0, omitted: 0, filesBase: '', savedAt: 0 },
                  origin, env);
    }
    if (!r.ok) return json({ ok: false, error: 'firestore read ' + r.status }, origin, env, 502);
    const f = (await r.json()).fields || {};
    return json({
      ok: true,
      reels:       f.reels       ? fsDec(f.reels)       : [],
      collections: f.collections ? fsDec(f.collections) : [],
      collection:  f.collection  ? fsDec(f.collection)  : '',
      user:        f.user        ? fsDec(f.user)        : '',
      count:       f.count       ? fsDec(f.count)       : 0,
      omitted:     f.omitted     ? fsDec(f.omitted)     : 0,
      filesBase:   f.filesBase   ? fsDec(f.filesBase)   : '',
      savedAt:     f.savedAt     ? fsDec(f.savedAt)     : 0,
    }, origin, env);
  }

  if (request.method === 'PUT' || request.method === 'POST') {
    let body;
    try { body = await request.json(); }
    catch { return json({ ok: false, error: 'bad json' }, origin, env, 400); }

    const incoming = Array.isArray(body.reels) ? body.reels : [];

    // An empty list never overwrites a populated one. A logged-out scrape, a
    // changed selector and a genuinely empty collection are indistinguishable
    // from here, and only the last is benign — so the destructive reading is
    // refused. Clearing on purpose is ?allowEmpty=1, which must be asked for.
    const url = new URL(request.url);
    if (!incoming.length && url.searchParams.get('allowEmpty') !== '1') {
      const cur = await fetch(docUrl, { headers: authHdr });
      if (cur.ok) {
        const cf = (await cur.json()).fields || {};
        const had = cf.reels ? fsDec(cf.reels).length : 0;
        if (had) {
          return json({ ok: false, error: `refusing to overwrite ${had} stored reels with an empty list`,
                        kept: had }, origin, env, 409);
        }
      }
    }

    // Only the fields the widget reads. thumbSrc is deliberately dropped: IG's
    // CDN URLs are signed and expire within days, so storing one guarantees a
    // broken image later. The bytes live in studyos-files, keyed by thumbKey.
    //
    // videoUrl is the ONE exception to "never store a signed CDN url" — it is
    // Instagram's own progressive-download mp4 (verified: real ftyp header,
    // no session/cookies needed, plays with a plain <video> tag — DASH
    // fragments are NOT this). It also expires (measured ~1.5 days), but
    // unlike a thumbnail it cannot be re-copied into permanent storage: the
    // files are large (a 13s reel was already 693 KB) and this doc has a
    // 700 KB TOTAL budget, so only a handful can ever be kept here at once.
    // The harvester refreshes a small batch per run (see cmd_reels_video); an
    // expired or absent videoUrl means the widget shows the post's own still
    // (it never mounts Instagram's embed), never a broken player.
    //
    // kind: 'image' (a photo post) | 'removed' (deleted by its author) | ''.
    // Set by the harvester when a reel's page PROVES it has no video, so later
    // runs stop spending an Instagram page visit on it every time. Dropping it
    // here would undo that on the very next harvest.
    const slim = incoming
      .filter((x) => x && typeof x.shortcode === 'string' && x.shortcode)
      .map((x) => ({
        shortcode: String(x.shortcode).slice(0, 40),
        url: (typeof x.url === 'string' && x.url)
          ? x.url.slice(0, 300)
          : `https://www.instagram.com/reel/${x.shortcode}/`,
        thumbKey: typeof x.thumbKey === 'string' ? x.thumbKey.slice(0, 80) : '',
        caption:  typeof x.caption  === 'string' ? x.caption.slice(0, 300) : '',
        videoUrl: typeof x.videoUrl === 'string' ? x.videoUrl.slice(0, 2000) : '',
        videoUrlExpiresAt: Number.isFinite(x.videoUrlExpiresAt) ? x.videoUrlExpiresAt : 0,
        kind: (x.kind === 'image' || x.kind === 'removed') ? x.kind : '',
      }));

    const size = (a) => new TextEncoder().encode(JSON.stringify(a)).length;
    let kept = slim, omitted = 0;
    if (size(kept) > REELS_DOC_BUDGET) {
      // Reels carrying a real videoUrl are EXEMPT from truncation, wherever
      // they sit in the list. A plain newest-first prefix cut would silently
      // drop whatever the harvester just spent a real page visit fetching for
      // "the reel you're on right now" the moment that reel is not near the
      // start of a large collection — the exact case this feature exists for.
      const withVideo = slim.filter((x) => x.videoUrl);
      const withoutVideo = slim.filter((x) => !x.videoUrl);
      const videoBudget = size(withVideo);
      const remaining = Math.max(0, REELS_DOC_BUDGET - videoBudget);
      let lo = 0, hi = withoutVideo.length;
      while (lo < hi) {                      // largest prefix that fits
        const mid = (lo + hi + 1) >> 1;
        if (size(withoutVideo.slice(0, mid)) <= remaining) lo = mid; else hi = mid - 1;
      }
      omitted = withoutVideo.length - lo;
      // Restore original relative order rather than grouping video reels first,
      // so the widget's own ordering/shuffle logic sees nothing unusual.
      const keepSet = new Set([...withVideo, ...withoutVideo.slice(0, lo)]
        .map((x) => x.shortcode));
      kept = slim.filter((x) => keepSet.has(x.shortcode));
    }

    // The collection index, so the widget can offer a picker without the page
    // ever talking to Instagram.
    const collections = (Array.isArray(body.collections) ? body.collections : [])
      .filter((c) => c && typeof c.slug === 'string' && c.slug)
      .slice(0, 100)
      .map((c) => ({
        slug: String(c.slug).slice(0, 80),
        name: typeof c.name === 'string' && c.name ? c.name.slice(0, 120) : String(c.slug),
        count: Number.isFinite(c.count) ? c.count : 0,
      }));

    const payload = { fields: {
      reels:       fsEnc(kept),
      collections: fsEnc(collections),
      collection:  fsEnc(typeof body.collection === 'string' ? body.collection : ''),
      user:        fsEnc(typeof body.user === 'string' ? body.user : ''),
      count:       fsEnc(kept.length),
      omitted:     fsEnc(omitted),
      filesBase:   fsEnc(typeof body.filesBase === 'string' ? body.filesBase : ''),
      savedAt:     fsEnc(Date.now()),
    } };

    const w = await fetch(docUrl, { method: 'PATCH', headers: authHdr,
                                    body: JSON.stringify(payload) });
    if (!w.ok) {
      return json({ ok: false, error: 'firestore write ' + w.status,
                    detail: (await w.text()).slice(0, 300) }, origin, env, 502);
    }
    return json({ ok: true, count: kept.length, omitted,
                  collections: collections.length }, origin, env);
  }

  return json({ ok: false, error: 'method not allowed' }, origin, env, 405);
}
