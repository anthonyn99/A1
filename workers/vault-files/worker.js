// ============================================================================
// vault-files — Cloudflare Worker (free, no credit card)
//
// Cross-device file storage for the Keychain (Tony) and Links (Veda) apps,
// backed by Workers KV. Each app gets its OWN KV namespace so their files are
// fully separated:
//   /keychain/f/<key>  → KEYCHAIN namespace   (Tony's Keychain)
//   /links/f/<key>     → LINKS namespace      (Veda's Links)
//
// Replaces the old base64-in-Firestore approach (capped at ~900 KB/file and
// bloated the synced doc). Only the returned URL rides in Firestore now.
//
// Routes (per bucket):
//   PUT    /<bucket>/f/<key>   → store raw body. Headers: Content-Type, X-File-Name
//   GET    /<bucket>/f/<key>   → return bytes (?dl=1 forces a download)
//   DELETE /<bucket>/f/<key>   → remove
//   GET    /health             → status
//
// PUT and DELETE need the Guardian pass (X-A1-Pass, workers/_shared/a1pass.js):
// only a device that proved a profile password can add or remove files. GET
// stays open: a file is fetched by a key only its owner knows, from <img>,
// <a href> and download links that cannot carry a header.
//
// KV free plan: value ≤ 25 MB, 1 GB total, ~1000 writes/day per namespace.
//
// Bindings (wrangler.toml): KEYCHAIN, LINKS  (one KV namespace each)
// ============================================================================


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
const MAX_BYTES = 25 * 1024 * 1024;
const BUCKETS = { keychain: 'KEYCHAIN', links: 'LINKS' };

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-File-Name, X-A1-Pass',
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
function safeKey(k) {
  return /^[A-Za-z0-9._-]{1,200}$/.test(k) ? k : null;
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors() });

    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/' || path === '/health') {
      return json({ ok: true, service: 'vault-files', keychain: !!env.KEYCHAIN, links: !!env.LINKS, time: new Date().toISOString() });
    }

    // /<bucket>/f/<key>
    const m = path.match(/^\/([a-z]+)\/f\/(.+)$/);
    if (m) {
      const bindingName = BUCKETS[m[1]];
      if (!bindingName) return json({ ok: false, error: 'unknown bucket' }, 404);
      const KV = env[bindingName];
      if (!KV) return json({ ok: false, error: bindingName + ' namespace not bound' }, 500);
      const key = safeKey(decodeURIComponent(m[2]));
      if (!key) return json({ ok: false, error: 'bad key' }, 400);
      if (req.method === 'PUT' || req.method === 'DELETE') {
        const deny = await requireA1Pass(req, env, cors());
        if (deny) return deny;
      }

      if (req.method === 'PUT') {
        const buf = await req.arrayBuffer();
        if (buf.byteLength === 0) return json({ ok: false, error: 'empty body' }, 400);
        if (buf.byteLength > MAX_BYTES) return json({ ok: false, error: 'too large', max: MAX_BYTES }, 413);
        const type = req.headers.get('Content-Type') || 'application/octet-stream';
        let name = 'document';
        try { name = decodeURIComponent(req.headers.get('X-File-Name') || '') || 'document'; } catch (_) {}
        await KV.put(key, buf, { metadata: { type, name } });
        return json({ ok: true, key, size: buf.byteLength });
      }

      if (req.method === 'GET') {
        const { value, metadata } = await KV.getWithMetadata(key, { type: 'arrayBuffer' });
        if (!value) return json({ ok: false, error: 'not found' }, 404);
        const type = (metadata && metadata.type) || 'application/octet-stream';
        const name = (metadata && metadata.name) || 'document';
        const headers = {
          'Content-Type': type,
          'Cache-Control': 'public, max-age=31536000, immutable',
          ...cors(),
        };
        if (url.searchParams.get('dl')) {
          headers['Content-Disposition'] =
            `attachment; filename="${name.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '')}"; ` +
            `filename*=UTF-8''${encodeURIComponent(name)}`;
        }
        return new Response(value, { status: 200, headers });
      }

      if (req.method === 'DELETE') {
        await KV.delete(key);
        return json({ ok: true, key, deleted: true });
      }

      return json({ ok: false, error: 'method not allowed' }, 405);
    }

    return json({ ok: false, error: 'not found' }, 404);
  },
};
