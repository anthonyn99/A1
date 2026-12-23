// ============================================================================
// studyos-files — Cloudflare Worker (free, no credit card)
//
// Cross-device file storage for StudyOS, backed by Workers KV (included in the
// free Workers plan — no R2, no Blaze, no card). Files uploaded on one device
// become viewable/downloadable on every device, because StudyOS stores the
// returned URL in its Firestore-synced metadata.
//
// A single KV value is capped at 25 MB, which used to be a hard ceiling on what
// could sync — a big PDF just stayed on the device that made it. Files larger
// than one value are now split client-side into parts and described by a small
// manifest stored under the file's own key, so GET /f/<key> serves any size
// back as one stream. The chunking is invisible to callers: same upload key,
// same download URL.
//
// Routes:
//   GET    /health          → status check
//   GET    /usage           → { bytes, files, limit } for the storage indicator
//   GET    /keys            → { files: [{ id, bytes, parts, manifest }] } for
//                             every "sf_" file (no bodies), for the self-cleanup
//   PUT    /f/<key>         → store a whole small file (raw body). Headers:
//                               Content-Type  → file mime (echoed back on GET)
//                               X-File-Name   → encodeURIComponent(filename)
//   PUT    /p/<key>/<i>     → store part <i> of a chunked upload (raw body)
//   PUT    /m/<key>         → finalize a chunked upload; body = JSON manifest
//                               { parts, size, type, name }
//   GET    /f/<key>         → the file bytes, reassembled if chunked.
//                             add ?dl=1 to force a download (Content-Disposition).
//   DELETE /f/<key>         → remove the file and every part stored under it,
//                             found by key prefix (a manifest is not required).
//
// KV limits (free plan): value ≤ 25 MB, 1 GB total, ~1000 writes/day.
//
// Bindings (wrangler.toml):
//   [[kv_namespaces]] binding = "FILES"   → the KV namespace holding the files
// ============================================================================


// ─── BEGIN GENERATED: appcheck (workers/_shared/appcheck.js) ───
// Do not edit here — edit the canonical copy and run tools/sync-appcheck.js
/* Firebase App Check verification for Cloudflare Workers.
 *
 * WHY THIS EXISTS
 * These Workers are called from pages hosted on GitHub Pages out of a PUBLIC
 * repo, so there is no such thing as a secret the client can hold — any key in
 * the page, or in the browser extension, is world-readable the moment it is
 * committed. That is why several of them ended up with no auth at all rather
 * than weak auth.
 *
 * An App Check token is the one credential that works here: it is minted at
 * runtime by reCAPTCHA against the registered origin, never stored anywhere,
 * and cannot be obtained by someone who is not actually running the app. It is
 * already enforced on Firebase for this project, so this extends the same
 * barrier to the Workers instead of inventing a second scheme.
 *
 * WHAT IT IS NOT
 * App Check attests "this request came from your app", not "this is Tony". It
 * stops strangers, not a person sitting at an unlocked machine. Anything
 * needing per-profile separation still needs the passcode.
 *
 * Canonical copy: workers/_shared/appcheck.js
 * Injected into each worker by tools/sync-appcheck.js — edit HERE, never in a
 * worker, then re-run the sync.
 */

// Firebase project number (messagingSenderId), not the project id.
const APPCHECK_PROJECT_NUM = '982539604706';
const APPCHECK_JWKS_URL = 'https://firebaseappcheck.googleapis.com/v1/jwks';
const APPCHECK_JWKS_TTL = 60 * 60 * 1000;

let _acJwks = null;
let _acJwksAt = 0;

function _acB64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function _acB64urlToJson(s) {
  return JSON.parse(new TextDecoder().decode(_acB64urlToBytes(s)));
}

async function _acKeys() {
  // Cached in module scope: an isolate handles many requests, and refetching
  // the key set per request would add a round trip to every call.
  if (_acJwks && Date.now() - _acJwksAt < APPCHECK_JWKS_TTL) return _acJwks;
  const r = await fetch(APPCHECK_JWKS_URL);
  if (!r.ok) throw new Error('jwks ' + r.status);
  const j = await r.json();
  _acJwks = j.keys || [];
  _acJwksAt = Date.now();
  return _acJwks;
}

/** Verify an App Check JWT. Returns true only if every check passes. */
async function verifyAppCheckToken(token) {
  try {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [h64, p64, s64] = parts;

    const header = _acB64urlToJson(h64);
    // Pin the algorithm. Accepting whatever the token names is how "alg: none"
    // and HMAC-with-the-public-key forgeries get in.
    if (header.alg !== 'RS256' || header.typ !== 'JWT' || !header.kid) return false;

    const keys = await _acKeys();
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return false;

    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      _acB64urlToBytes(s64),
      new TextEncoder().encode(h64 + '.' + p64)
    );
    if (!ok) return false;

    const p = _acB64urlToJson(p64);
    const now = Math.floor(Date.now() / 1000);
    // A valid signature over someone ELSE's project is still not our token, so
    // audience and issuer are as load-bearing as the signature itself.
    const aud = Array.isArray(p.aud) ? p.aud : [p.aud];
    if (!aud.includes('projects/' + APPCHECK_PROJECT_NUM)) return false;
    if (p.iss !== 'https://firebaseappcheck.googleapis.com/' + APPCHECK_PROJECT_NUM) return false;
    if (!p.exp || p.exp <= now) return false;
    if (p.iat && p.iat > now + 300) return false;   // clock skew, not the future
    return true;
  } catch {
    return false;
  }
}

/** Guard for a request. Returns null when allowed, or a 401 Response. */
async function requireAppCheck(request, cors) {
  const tok = request.headers.get('X-Firebase-AppCheck');
  if (await verifyAppCheckToken(tok)) return null;
  return new Response(
    JSON.stringify({ ok: false, error: 'unauthorized', hint: 'App Check token required' }),
    { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', ...(cors || {}) } }
  );
}
// ─── END GENERATED: appcheck ───

// ─── BEGIN GENERATED: a1pass (workers/_shared/a1pass.js) ───
// Do not edit here — edit the canonical copy and run tools/sync-a1pass.js
/* Guardian pass check for Cloudflare Workers.
 *
 * A device earns a pass by proving Tony's or Veda's profile password once
 * (taskhub-reminders /auth/pass, driven by Guardian.pass in the page). The
 * pass is "a1p.<payload>.<sig>": payload {o: owner, v: password version,
 * iat, exp, k?: 'pc'} as base64url JSON, sig = HMAC-SHA256 over "a1p.<payload>"
 * with the PASS_SECRET every worker that checks it holds. Checking it costs no
 * KV read and no network: a forged or expired pass fails here.
 *
 * Pages send it as the X-A1-Pass header (Guardian.pass.fetch / .headers()).
 * Never in a URL: a URL lands in caches, logs and history.
 *
 * Canonical copy: workers/_shared/a1pass.js
 * Injected into each worker by tools/sync-a1pass.js — edit HERE, never in a
 * worker, then re-run the sync.
 */
const A1PASS_OWNERS = ['tony', 'veda'];
let _a1passKey = null, _a1passSecret = '';
async function a1passKey(secret) {
  if (!secret) throw new Error('PASS_SECRET not set');
  if (_a1passKey && _a1passSecret === secret) return _a1passKey;
  _a1passKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  _a1passSecret = secret;
  return _a1passKey;
}
function a1passB64(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
// The pass's payload when it is genuine and current, else null.
async function readA1Pass(token, env) {
  if (typeof token !== 'string' || token.length > 600 || !env || !env.PASS_SECRET) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'a1p') return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await a1passKey(env.PASS_SECRET), a1passB64(parts[2]), new TextEncoder().encode('a1p.' + parts[1]));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(a1passB64(parts[1])));
    if (!p || !A1PASS_OWNERS.includes(p.o) || !(p.exp > Date.now() / 1000)) return null;
    return p;
  } catch (e) { return null; }
}
// null when the request carries a valid pass, else the 401 to return.
async function requireA1Pass(req, env, corsHeaders) {
  if (await readA1Pass(req.headers.get('X-A1-Pass') || '', env)) return null;
  return new Response(JSON.stringify({ ok: false, error: 'pass-required' }), {
    status: 401, headers: { 'Content-Type': 'application/json', ...(corsHeaders || {}) },
  });
}
// ─── END GENERATED: a1pass ───
const MAX_VALUE   = 24 * 1024 * 1024;        // per-KV-value ceiling we enforce (hard cap is 25 MB)
const KV_CAPACITY = 1024 * 1024 * 1024;      // free-plan total, for the usage indicator

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-File-Name, X-Firebase-AppCheck, X-A1-Pass',
    'Access-Control-Max-Age': '86400',
    // A stored file is served back with the type its uploader chose, so an
    // HTML or SVG upload must never run script here (security pass 2026-12-07).
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "script-src 'none'; object-src 'none'; base-uri 'none'",
  };
}
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors() },
  });
}

// Keys come straight from the client (StudyOS fileIds like "sf_<ts>_<rand>").
// Keep them tame so a bad request can't reach odd KV keys.
function safeKey(k) {
  return /^[A-Za-z0-9._-]{1,200}$/.test(k) ? k : null;
}
// Part keys share the file's prefix so a listing can attribute them to it, and
// so DELETE can find them without the manifest if it ever goes missing.
const partKey = (key, i) => key + '__p' + i;

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors() });

    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/' || path === '/health') {
      return json({ ok: true, service: 'studyos-files', kv: !!env.FILES, chunked: true, time: new Date().toISOString() });
    }

    if (!env.FILES) return json({ ok: false, error: 'KV namespace FILES not bound' }, 500);

    // Listing every file and deleting are what a stranger would use to copy or
    // wipe StudyOS, so they need the App Check token StudyOS's page mints
    // (security pass 2026-12-07). Uploads need the Guardian pass (X-A1-Pass,
    // workers/_shared/a1pass.js): StudyOS's page sends it, and the PC's reels
    // harvester sends its PC pass (~/.a1/pc-pass). Reading ONE file by its key
    // stays open: a key is known only to whoever saved it, and <img>/<a> links
    // cannot send a header. The reel_ listing holds public Instagram thumbnails.
    // On Veda's account the pass key arrives through the deploy workflow
    // (deploy-v1-workers.yml); until it has, uploads stay as they were.
    const needsAppCheck = path === '/usage' || req.method === 'DELETE' ||
      (path === '/keys' && url.searchParams.get('prefix') !== 'reel_');
    if (needsAppCheck) {
      const deny = await requireAppCheck(req, cors());
      if (deny) return deny;
    }
    // Deleting needs the pass as well as App Check (2026-12-23): App Check alone
    // is minted by any browser on StudyOS's public page. StudyOS sends both.
    if ((req.method === 'PUT' || req.method === 'DELETE') && env.PASS_SECRET) {
      const deny = await requireA1Pass(req, env, cors());
      if (deny) return deny;
    }

    // ── Storage usage (drives the client's capacity indicator) ─────────────
    // Sizes come from the metadata written on every put, so this never has to
    // read a single file body.
    if (path === '/usage') {
      let bytes = 0, files = 0, cursor;
      do {
        const page = await env.FILES.list({ cursor, limit: 1000 });
        for (const k of page.keys) {
          const m = k.metadata || {};
          const size = typeof m.size === 'number' ? m.size : 0;
          if (m.part) { bytes += size; continue; }   // a part: bytes only, never its own "file"
          files++;                                   // a manifest, or a whole small file
          // A manifest records the FULL file size for Content-Length, but those
          // bytes are physically stored in its parts — adding both double-counts.
          if (!m.chunked) bytes += size;
        }
        cursor = page.list_complete ? null : page.cursor;
      } while (cursor);
      return json({ ok: true, bytes, files, limit: KV_CAPACITY, maxFile: null });
    }

    // ── StudyOS file keys (for the self-cleanup) ───────────────────────────
    // Names and sizes of the StudyOS files stored here ("sf_" keys; parts are
    // folded into their file), never a body. The same list() /usage already
    // runs on every storage-meter refresh, so this adds no new kind of cost.
    // The client compares it with the files its classes point at, and deletes
    // (DELETE /f/<key>) only what nothing references.
    if (path === '/keys') {
      if (req.method !== 'GET') return json({ ok: false, error: 'method not allowed' }, 405);
      // ?prefix=reel_ lists the Reels widget's thumbnails (driver.py reels
      // --shrink-thumbs). Only these two families; StudyOS's default stays sf_.
      const prefix = url.searchParams.get('prefix') === 'reel_' ? 'reel_' : 'sf_';
      const files = {};
      let cursor;
      do {
        const page = await env.FILES.list({ prefix, cursor, limit: 1000 });
        for (const k of page.keys) {
          const m = k.metadata || {};
          const cut = k.name.search(/__p\d{1,5}$/);
          const id = cut > 0 ? k.name.slice(0, cut) : k.name;
          const f = files[id] || (files[id] = { id, bytes: 0, parts: 0, manifest: false });
          if (cut > 0) { f.parts++; f.bytes += typeof m.size === 'number' ? m.size : 0; }
          else { f.manifest = true; if (!m.chunked) f.bytes += typeof m.size === 'number' ? m.size : 0; }
        }
        cursor = page.list_complete ? null : page.cursor;
      } while (cursor);
      return json({ ok: true, files: Object.values(files) });
    }

    // ── Upload one part of a chunked file ──────────────────────────────────
    if (path.startsWith('/p/')) {
      if (req.method !== 'PUT') return json({ ok: false, error: 'method not allowed' }, 405);
      const rest = path.slice(3);
      const slash = rest.lastIndexOf('/');
      if (slash < 1) return json({ ok: false, error: 'bad part path' }, 400);
      const key = safeKey(decodeURIComponent(rest.slice(0, slash)));
      const idx = rest.slice(slash + 1);
      if (!key || !/^\d{1,5}$/.test(idx)) return json({ ok: false, error: 'bad key or index' }, 400);
      const buf = await req.arrayBuffer();
      if (buf.byteLength === 0) return json({ ok: false, error: 'empty part' }, 400);
      if (buf.byteLength > MAX_VALUE) return json({ ok: false, error: 'part too large', max: MAX_VALUE }, 413);
      await env.FILES.put(partKey(key, Number(idx)), buf, {
        metadata: { part: true, size: buf.byteLength },
      });
      return json({ ok: true, key, part: Number(idx), size: buf.byteLength });
    }

    // ── Finalize a chunked upload ──────────────────────────────────────────
    // The manifest lands LAST and under the file's own key, so a GET only ever
    // sees a complete file: an upload interrupted halfway leaves orphan parts
    // (reclaimed by re-uploading the same fileId) but never a broken download.
    if (path.startsWith('/m/')) {
      if (req.method !== 'PUT') return json({ ok: false, error: 'method not allowed' }, 405);
      const key = safeKey(decodeURIComponent(path.slice(3)));
      if (!key) return json({ ok: false, error: 'bad key' }, 400);
      let man;
      try { man = await req.json(); } catch (_) { return json({ ok: false, error: 'bad manifest' }, 400); }
      const parts = Number(man && man.parts);
      if (!parts || parts < 1 || parts > 10000) return json({ ok: false, error: 'bad part count' }, 400);
      const meta = {
        chunked: true,
        parts,
        size: Number(man.size) || 0,
        type: String(man.type || 'application/octet-stream'),
        name: String(man.name || 'document').slice(0, 200),
      };
      await env.FILES.put(key, JSON.stringify(meta), { metadata: meta });
      return json({ ok: true, key, parts, size: meta.size, chunked: true });
    }

    // All whole-file ops live under /f/<key>
    if (path.startsWith('/f/')) {
      const key = safeKey(decodeURIComponent(path.slice(3)));
      if (!key) return json({ ok: false, error: 'bad key' }, 400);

      // ── Upload (single value) ────────────────────────────────────────────
      if (req.method === 'PUT') {
        const buf = await req.arrayBuffer();
        if (buf.byteLength === 0) return json({ ok: false, error: 'empty body' }, 400);
        if (buf.byteLength > MAX_VALUE) {
          // The client is expected to chunk instead; say so explicitly rather
          // than failing in a way that looks like a network blip.
          return json({ ok: false, error: 'too large for one value — use chunked upload', max: MAX_VALUE }, 413);
        }
        const type = req.headers.get('Content-Type') || 'application/octet-stream';
        let name = 'document';
        try { name = decodeURIComponent(req.headers.get('X-File-Name') || '') || 'document'; } catch (_) {}
        // File bytes are the value; mime + name ride along as KV metadata so GET
        // can serve them back with the right headers.
        await env.FILES.put(key, buf, { metadata: { type, name, size: buf.byteLength } });
        return json({ ok: true, key, size: buf.byteLength });
      }

      // ── Download / view ──────────────────────────────────────────────────
      if (req.method === 'GET') {
        const head = await env.FILES.getWithMetadata(key, { type: 'arrayBuffer' });
        if (!head || !head.value) return json({ ok: false, error: 'not found' }, 404);
        const metadata = head.metadata || {};
        const type = metadata.type || 'application/octet-stream';
        const name = metadata.name || 'document';
        const headers = {
          'Content-Type': type,
          'Cache-Control': 'public, max-age=31536000, immutable',
          ...cors(),
        };
        if (url.searchParams.get('dl')) {
          // RFC 5987 filename* so unicode names survive.
          headers['Content-Disposition'] =
            `attachment; filename="${String(name).replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '')}"; ` +
            `filename*=UTF-8''${encodeURIComponent(name)}`;
        }

        if (!metadata.chunked) return new Response(head.value, { status: 200, headers });

        // Chunked: stream the parts back in order. Pulling one part at a time
        // keeps peak memory at one chunk regardless of how big the file is.
        const total = Number(metadata.parts) || 0;
        if (metadata.size) headers['Content-Length'] = String(metadata.size);
        let i = 0;
        const body = new ReadableStream({
          async pull(controller) {
            if (i >= total) { controller.close(); return; }
            const part = await env.FILES.get(partKey(key, i), { type: 'arrayBuffer' });
            if (!part) { controller.error(new Error('missing part ' + i)); return; }
            i++;
            controller.enqueue(new Uint8Array(part));
          },
        });
        return new Response(body, { status: 200, headers });
      }

      // ── Delete ───────────────────────────────────────────────────────────
      // Parts are found by their key PREFIX, not only through the manifest. The
      // manifest is written last, so an upload that stopped early (or a file
      // removed while it was still uploading) had parts but no manifest, and the
      // old manifest-only delete left every one of them in KV for good: a
      // removed video kept its storage (2026-09-30). A re-upload with fewer
      // parts also left the old tail behind; the prefix catches that too.
      if (req.method === 'DELETE') {
        let parts = 0, cursor;
        do {
          const page = await env.FILES.list({ prefix: key + '__p', cursor, limit: 1000 });
          for (const k of page.keys) {
            // Exact part keys only: "sf_1__p3" must not match file "sf_1__p3x".
            if (!/__p\d{1,5}$/.test(k.name) || k.name.slice(0, k.name.lastIndexOf('__p')) !== key) continue;
            await env.FILES.delete(k.name);
            parts++;
          }
          cursor = page.list_complete ? null : page.cursor;
        } while (cursor);
        await env.FILES.delete(key);
        return json({ ok: true, key, deleted: true, parts });
      }

      return json({ ok: false, error: 'method not allowed' }, 405);
    }

    return json({ ok: false, error: 'not found' }, 404);
  },
};
