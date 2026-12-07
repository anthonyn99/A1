/* Guardian pass check for Cloudflare Workers.
 *
 * A device earns a pass by proving Tony's or Veda's profile password once
 * (taskhub-reminders /auth/pass, driven by Guardian.pass in the page). The
 * pass is "a1p.<payload>.<sig>": payload {o: owner, v: password version,
 * iat, exp, k?: 'pc'} as base64url JSON, sig = HMAC-SHA256 over "a1p.<payload>"
 * with the PASS_SECRET every worker that checks it holds. Checking it costs no
 * KV read and no network: a forged or expired pass fails here.
 *
 * Pages send it as the X-A1-Pass header; an <img>/<video> URL, which can't
 * carry a header, as ?ap=<pass>.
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
function a1passFrom(req, url) {
  return req.headers.get('X-A1-Pass') || (url ? url.searchParams.get('ap') : '') || '';
}
// null when the request carries a valid pass, else the 401 to return.
async function requireA1Pass(req, env, corsHeaders, url) {
  if (await readA1Pass(a1passFrom(req, url), env)) return null;
  return new Response(JSON.stringify({ ok: false, error: 'pass-required' }), {
    status: 401, headers: { 'Content-Type': 'application/json', ...(corsHeaders || {}) },
  });
}
