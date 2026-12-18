/* Claude Lockdown: the worker's side. Contract: docs/Guardian/lockdown.md
 *
 * Who is locked lives in D1 (LOCKDOWN_DB), because KV can serve an old answer
 * for a minute after an unlock. The passcode is the Guardian lock
 * applock:<owner>_claude, in KV like every other lock.
 *
 * Locking needs a pass. Unlocking needs the passcode (or the token it earned
 * on a device, which that device keeps under its biometric) AND a page's pass:
 * a PC pass can never unlock, so nothing Claude runs on the PC can either.
 *
 * The main worker file loads this one only for these routes and hands its
 * helpers in as `d`, so a fault here cannot take the app locks or reminders down.
 */
const BASE = 'https://taskhub-reminders.av1.workers.dev';
const PAGE = 'https://anthonyn99.github.io/A1/lockdown.html';
const UNLOCK_TTL = 90 * 86400, ACCESS_TTL = 3600, REFRESH_TTL = 180 * 86400;
const MAX_DEVICES = 20;

const now = () => Date.now();
const secs = () => Math.floor(Date.now() / 1000);
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const okId = (s) => /^[A-Za-z0-9_-]{8,64}$/.test(String(s || ''));

// ── Signed tokens ("<kind>.<payload>.<sig>"; the kind is signed too, so one
//    kind never passes for another, nor for a Guardian pass) ────────────────
async function mint(d, env, kind, payload, ttl) {
  const body = d.b64url(JSON.stringify({ ...payload, exp: secs() + ttl }));
  const sig = await crypto.subtle.sign('HMAC', await d.a1passKey(env.PASS_SECRET), new TextEncoder().encode(kind + '.' + body));
  return kind + '.' + body + '.' + d.b64url(sig);
}
async function open(d, env, kind, token) {
  const p = String(token || '').split('.');
  if (p.length !== 3 || p[0] !== kind || String(token).length > 4000) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await d.a1passKey(env.PASS_SECRET), d.a1passB64(p[2]), new TextEncoder().encode(kind + '.' + p[1]));
    if (!ok) return null;
    const o = JSON.parse(new TextDecoder().decode(d.a1passB64(p[1])));
    return o && o.exp > secs() ? o : null;
  } catch (e) { return null; }
}

// ── State ───────────────────────────────────────────────────────────────────
const lockKey = (d, owner) => d.jKey('applock', owner + '_claude');

async function load(env, owner) {
  const db = env.LOCKDOWN_DB;
  const [o, dv] = await db.batch([
    db.prepare('SELECT * FROM ld_owner WHERE owner=?').bind(owner),
    db.prepare('SELECT * FROM ld_device WHERE owner=? ORDER BY added').bind(owner),
  ]);
  const own = o.results[0] || { all_on: 0, all_v: 0, rem_v: 0, conn_v: 1 };
  return { own, devices: dv.results || [] };
}
const underAll = (own, v) => !!own.all_on && (v || 0) < own.all_v;
const deviceLocked = (own, x) => !!x.lk || underAll(own, x.un_v);
// The newest lock holding this PC, 0 when it is free.
const lockVersion = (own, x) => Math.max(x.lk ? x.lk_v : 0, underAll(own, x.un_v) ? own.all_v : 0);

function view(s) {
  const { own, devices } = s;
  return {
    all: { on: !!own.all_on, v: own.all_v, at: own.all_at || null, by: own.all_by || null },
    remote: { locked: underAll(own, own.rem_v) },
    devices: devices.map((x) => {
      const v = lockVersion(own, x);
      return { id: x.id, name: x.name, locked: v > 0, v,
        at: x.lk ? x.lk_at : (v ? own.all_at : null), by: x.lk ? x.lk_by : (v ? own.all_by : null),
        offlineAt: v > 0 && x.off_v >= v ? x.off_at : null };
    }),
  };
}

// "home pc" → the one device it names; null when none or more than one fits.
const FILLER = new Set(['my', 'the', 'this', 'a', 'pc', 'computer', 'machine', 'device', 'windows']);
export function matchDevice(devices, name) {
  const words = (s) => String(s || '').toLowerCase().replace(/['’]s\b/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  const want = words(name).filter((w) => !['my', 'the'].includes(w));
  if (!want.length) return null;
  const exact = devices.filter((x) => words(x.name).join(' ') === want.join(' '));
  if (exact.length === 1) return exact[0];
  const key = want.filter((w) => !FILLER.has(w));
  if (!key.length) return null;
  const some = devices.filter((x) => { const n = words(x.name); return key.every((w) => n.includes(w)); });
  return some.length === 1 ? some[0] : null;
}

async function lockIt(env, owner, target, by) {
  const db = env.LOCKDOWN_DB, t = now();
  const ensure = db.prepare('INSERT OR IGNORE INTO ld_owner (owner) VALUES (?)').bind(owner);
  // A version is never reused, and is always above every lock before it.
  const next = 'MAX(?2, (SELECT all_v FROM ld_owner WHERE owner=?1)+1, COALESCE((SELECT MAX(lk_v) FROM ld_device WHERE owner=?1),0)+1)';
  if (target === 'all') {
    await db.batch([ensure, db.prepare(`UPDATE ld_owner SET all_on=1, all_v=${next}, all_at=?2, all_by=?3 WHERE owner=?1`).bind(owner, t, by)]);
  } else {
    await db.batch([ensure, db.prepare(`UPDATE ld_device SET lk=1, lk_v=${next}, lk_at=?2, lk_by=?3 WHERE owner=?1 AND id=?4`).bind(owner, t, by, target)]);
  }
}
async function unlockIt(env, owner, target) {
  const db = env.LOCKDOWN_DB;
  const allV = '(SELECT all_v FROM ld_owner WHERE owner=?1)';
  if (target === 'all') {
    await db.batch([
      db.prepare('UPDATE ld_owner SET all_on=0, rem_v=all_v WHERE owner=?1').bind(owner),
      db.prepare(`UPDATE ld_device SET lk=0, un_v=COALESCE(${allV},0), off_at=NULL WHERE owner=?1`).bind(owner),
    ]);
  } else if (target === 'remote') {
    await db.prepare('UPDATE ld_owner SET rem_v=all_v WHERE owner=?1').bind(owner).run();
  } else {
    await db.prepare(`UPDATE ld_device SET lk=0, un_v=COALESCE(${allV},0), off_at=NULL WHERE owner=?1 AND id=?2`).bind(owner, target).run();
  }
}

// The passcode, throttled exactly like every other lock. → null when right, else the reply.
async function checkPasscode(d, env, owner, password, origin) {
  const k = lockKey(d, owner);
  const wait = await d.guessBlocked(env, k);
  if (wait) return d.throttled(wait, origin);
  const rec = await d.getJSON(env, k);
  if (!rec) return d.json({ ok: false, error: 'no-passcode' }, origin);
  if (!password || !(await d.verifyHash(String(password), rec))) { await d.guessFail(env, k); return d.json({ ok: false, error: 'wrong' }, origin); }
  await d.guessClear(env, k);
  return null;
}

// ── Routes ──────────────────────────────────────────────────────────────────
export async function handleLockdown(path, request, env, origin, url, d) {
  const json = (b, s) => d.json(b, origin, s);
  if (!env.LOCKDOWN_DB || !env.PASS_SECRET) return json({ ok: false, error: 'not set up' }, 503);
  if (path.startsWith('/lockdown/oauth/') || path === '/lockdown/mcp' || path.startsWith('/.well-known/')) return connector(path, request, env, url, d);

  const pass = await d.readA1Pass(request.headers.get('X-A1-Pass') || '', env);
  if (!pass) return json({ ok: false, error: 'pass-required' }, 401);
  const owner = pass.o, pc = pass.k === 'pc';
  const rec = () => d.getJSON(env, lockKey(d, owner));

  if (path === '/lockdown/state' && request.method === 'GET') {
    const dev = url.searchParams.get('device') || '';
    const [s, r] = await Promise.all([load(env, owner), rec()]);
    const out = { ok: true, hasPasscode: !!r, ver: await d.lockVer(r), ...view(s) };
    // An enrolled PC keeps the passcode's salted hash beside its lock state, so
    // it can still be unlocked with the passcode while this worker is down.
    if (pc && r && s.devices.some((x) => x.id === dev)) out.verifier = { hash: r.hash, salt: r.salt, iter: r.iter };
    return json(out);
  }
  if (request.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);
  let b = {};
  try { b = (await request.json()) || {}; } catch (e) { return json({ ok: false, error: 'bad json' }, 400); }
  const db = env.LOCKDOWN_DB;

  if (path === '/lockdown/enroll') {
    if (!pc) return json({ ok: false, error: 'pc-only' }, 403);
    const name = clean(b.name, 40);
    if (!okId(b.id) || !name) return json({ ok: false, error: 'missing fields' }, 400);
    const { devices } = await load(env, owner);
    if (devices.some((x) => x.id === b.id)) return json({ ok: true, already: true });
    if (devices.length >= MAX_DEVICES) return json({ ok: false, error: 'too many devices' }, 409);
    let n = name, i = 2;
    while (devices.some((x) => x.name.toLowerCase() === n.toLowerCase())) n = name.slice(0, 36) + ' ' + i++;
    await db.prepare('INSERT OR IGNORE INTO ld_device (owner,id,name,added) VALUES (?,?,?,?)').bind(owner, b.id, n, now()).run();
    return json({ ok: true, name: n });
  }

  if (path === '/lockdown/lock') {
    if (!(await rec())) return json({ ok: false, error: 'no-passcode' });
    const s = await load(env, owner);
    const names = s.devices.map((x) => x.name);
    let target = b.device;
    if (b.name) {
      const m = matchDevice(s.devices, b.name);
      if (!m) return json({ ok: false, error: 'no-device', devices: names });
      target = m.id;
    }
    const hit = target === 'all' ? { name: 'everything' } : s.devices.find((x) => x.id === target);
    if (!hit) return json({ ok: false, error: 'no-device', devices: names });
    await lockIt(env, owner, target, clean(b.by, 40) || (pc ? 'a PC' : 'the Lockdown page'));
    return json({ ok: true, locked: hit.name, id: target, ...view(await load(env, owner)) });
  }

  // "This PC was unlocked while you were down": shown on the page, changes no lock.
  if (path === '/lockdown/offline-note') {
    if (!pc || !okId(b.device)) return json({ ok: false, error: 'pc-only' }, 403);
    await db.prepare('UPDATE ld_device SET off_at=?, off_v=? WHERE owner=? AND id=?').bind(Math.min(now(), Number(b.at) || now()), Number(b.v) || 0, owner, b.device).run();
    return json({ ok: true });
  }

  // Everything below belongs to the page. A PC pass stops here.
  if (pc) return json({ ok: false, error: 'page-only' }, 403);

  if (path === '/lockdown/unlock') {
    const t = b.device;
    if (t !== 'all' && t !== 'remote' && !okId(t)) return json({ ok: false, error: 'missing fields' }, 400);
    if (b.token) {
      const u = await open(d, env, 'a1u', b.token);
      if (!u || u.o !== owner || u.v !== (await d.lockVer(await rec()))) return json({ ok: false, error: 'token' });
    } else {
      const no = await checkPasscode(d, env, owner, b.password, origin);
      if (no) return no;
    }
    await unlockIt(env, owner, t);
    return json({ ok: true, ...view(await load(env, owner)) });
  }
  // The passcode, once, for a token this device then keeps under its biometric.
  if (path === '/lockdown/token') {
    const no = await checkPasscode(d, env, owner, b.password, origin);
    if (no) return no;
    return json({ ok: true, token: await mint(d, env, 'a1u', { o: owner, v: await d.lockVer(await rec()) }, UNLOCK_TTL) });
  }
  if (path === '/lockdown/rename') {
    const name = clean(b.name, 40);
    if (!okId(b.device) || !name) return json({ ok: false, error: 'missing fields' }, 400);
    const { devices } = await load(env, owner);
    if (devices.some((x) => x.id !== b.device && x.name.toLowerCase() === name.toLowerCase())) return json({ ok: false, error: 'name-taken' });
    await db.prepare('UPDATE ld_device SET name=? WHERE owner=? AND id=?').bind(name, owner, b.device).run();
    return json({ ok: true, ...view(await load(env, owner)) });
  }
  if (path === '/lockdown/forget') {
    const s = await load(env, owner), x = s.devices.find((y) => y.id === b.device);
    if (x && deviceLocked(s.own, x)) return json({ ok: false, error: 'locked' });   // or forgetting would be an unlock
    if (x) await db.prepare('DELETE FROM ld_device WHERE owner=? AND id=?').bind(owner, x.id).run();
    return json({ ok: true, ...view(await load(env, owner)) });
  }
  if (path === '/lockdown/connector/approve') {
    const q = await open(d, env, 'a1cq', b.request);
    if (!q) return json({ ok: false, error: 'expired' });
    const no = await checkPasscode(d, env, owner, b.password, origin);
    if (no) return no;
    const { own } = await load(env, owner);
    const code = await mint(d, env, 'a1co', { o: owner, v: await d.lockVer(await rec()), cv: own.conn_v, c: q.c, r: q.r, ch: q.ch, id: crypto.randomUUID() }, 300);
    const to = new URL(q.r);
    to.searchParams.set('code', code);
    if (q.s) to.searchParams.set('state', q.s);
    return json({ ok: true, redirect: to.href });
  }
  if (path === '/lockdown/connector/disconnect') {
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO ld_owner (owner) VALUES (?)').bind(owner),
      db.prepare('UPDATE ld_owner SET conn_v=conn_v+1 WHERE owner=?').bind(owner),
    ]);
    return json({ ok: true });
  }
  return json({ ok: false, error: 'not found' }, 404);
}

/* For Shield's existing poll: the version of the newest lock holding this PC,
   so the agent locks the Windows screen once for each. 0 = free. */
export async function shieldLockVersion(env, owner, device) {
  if (!env.LOCKDOWN_DB || !okId(device)) return 0;
  const s = await load(env, owner), x = s.devices.find((y) => y.id === device);
  return x ? lockVersion(s.own, x) : 0;
}

/* ── The connector: a small MCP server for Claude Duet and Claude chat ───────
   It can lock, report and hand out the page's link. It has no unlock tool.
   OAuth 2.1 with PKCE; Tony approves it once on lockdown.html with the passcode.
   Changing the passcode, or Disconnect on the page, signs every connector out. */
const RETURN_HOSTS = ['claude.ai', 'claude.com'];
function returnOk(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && RETURN_HOSTS.includes(x.hostname) && !x.username && !x.hash;
  } catch (e) { return false; }
}
const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false };
const TOOLS = [
  { name: 'lock', title: 'Lock down',
    description: 'Locks Claude Code input on one of the user\'s computers, or on all of them plus phone and web. Call it when the user asks to lock down, or lock, a device. You cannot tell which device the user is on, so if they say "this device" ask for its name. Unlocking is not possible here: use open_page.',
    inputSchema: { type: 'object', properties: { device: { type: 'string', description: 'The computer\'s name as listed by status, or "all" for every device.' } }, required: ['device'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'status', title: 'Lockdown status', description: 'Lists the user\'s computers and whether each is locked down.',
    inputSchema: NO_ARGS, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'open_page', title: 'Lockdown page',
    description: 'Gives the link to the Lockdown page, the only place a device can be unlocked. Call it when the user asks to unlock. Never ask for the passcode in chat.',
    inputSchema: NO_ARGS, annotations: { readOnlyHint: true, openWorldHint: false } },
];
function statusText(s) {
  const v = view(s);
  if (!v.devices.length) return 'No computers are set up for Lockdown yet.';
  const lines = v.devices.map((x) => `- ${x.name}: ${x.offlineAt ? 'unlocked offline' : x.locked ? 'locked' : 'unlocked'}`);
  lines.push(`- Phone + web: ${v.remote.locked ? 'locked' : 'unlocked'}`);
  return lines.join('\n');
}
async function callTool(env, owner, name, args) {
  const s = await load(env, owner);
  if (name === 'status') return statusText(s);
  if (name === 'open_page') return `Unlock on the Lockdown page, with the passcode: ${PAGE}`;
  if (name !== 'lock') return null;
  const want = clean(args && args.device, 60);
  const all = /^(all|everything|all (my )?devices)$/i.test(want);
  const hit = all ? null : matchDevice(s.devices, want);
  if (!all && !hit) return `Nothing was locked: no single computer matches "${want}". The computers are: ${s.devices.map((x) => x.name).join(', ') || 'none yet'}.`;
  await lockIt(env, owner, all ? 'all' : hit.id, 'the Lockdown connector');
  return `Locked: ${all ? 'every computer, plus phone and web' : hit.name}. Work already running continues. To unlock: ${PAGE}`;
}
const reply = (b, status = 200, h = {}) => new Response(b === null ? null : JSON.stringify(b), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...h },
});
async function connector(path, request, env, url, d) {
  if (path.startsWith('/.well-known/oauth-protected-resource')) {
    return reply({ resource: BASE + '/lockdown/mcp', authorization_servers: [BASE], bearer_methods_supported: ['header'], resource_name: 'Lockdown' });
  }
  if (path.startsWith('/.well-known/oauth-authorization-server')) {
    return reply({
      issuer: BASE, authorization_endpoint: BASE + '/lockdown/oauth/authorize', token_endpoint: BASE + '/lockdown/oauth/token',
      registration_endpoint: BASE + '/lockdown/oauth/register', response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  }
  if (path === '/lockdown/oauth/register' && request.method === 'POST') {
    let b; try { b = await request.json(); } catch (e) { return reply({ error: 'invalid_client_metadata' }, 400); }
    const uris = Array.isArray(b && b.redirect_uris) ? b.redirect_uris.slice(0, 5).map(String) : [];
    if (!uris.length || !uris.every(returnOk)) return reply({ error: 'invalid_redirect_uri' }, 400);
    // Nothing is stored: the client id IS the signed registration.
    const id = await mint(d, env, 'a1cl', { r: uris }, 10 * 365 * 86400);
    return reply({ client_id: id, client_name: clean(b.client_name, 60), redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, 201);
  }
  if (path === '/lockdown/oauth/authorize' && request.method === 'GET') {
    const q = url.searchParams, c = await open(d, env, 'a1cl', q.get('client_id'));
    const r = q.get('redirect_uri') || '';
    if (!c || !c.r.includes(r) || !returnOk(r)) return new Response('This connector link is not valid. Remove the connector and add it again.', { status: 400 });
    if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(q.get('code_challenge') || '')) {
      const to = new URL(r);
      to.searchParams.set('error', 'invalid_request');
      if (q.get('state')) to.searchParams.set('state', q.get('state'));
      return Response.redirect(to.href, 302);
    }
    const ask = await mint(d, env, 'a1cq', { c: await sha(d, q.get('client_id')), r, ch: q.get('code_challenge'), s: String(q.get('state') || '').slice(0, 1000) }, 900);
    return Response.redirect(PAGE + '#connect=' + ask, 302);
  }
  if (path === '/lockdown/oauth/token' && request.method === 'POST') {
    const f = new URLSearchParams(await request.text());
    const bad = (e = 'invalid_grant') => reply({ error: e }, 400);
    let g;
    if (f.get('grant_type') === 'authorization_code') {
      g = await open(d, env, 'a1co', f.get('code'));
      if (!g || g.r !== f.get('redirect_uri') || g.c !== (await sha(d, f.get('client_id') || '')) || g.ch !== (await sha(d, f.get('code_verifier') || ''))) return bad();
      const db = env.LOCKDOWN_DB;
      const [, ins] = await db.batch([
        db.prepare('DELETE FROM ld_used WHERE exp<?').bind(secs()),
        db.prepare('INSERT OR IGNORE INTO ld_used (id,exp) VALUES (?,?)').bind(g.id, g.exp),
      ]);
      if (!ins.meta || !ins.meta.changes) return bad();   // a code works once
    } else if (f.get('grant_type') === 'refresh_token') {
      g = await open(d, env, 'a1cr', f.get('refresh_token'));
      if (!g || g.c !== (await sha(d, f.get('client_id') || ''))) return bad();
    } else return bad('unsupported_grant_type');
    if (!(await grantLive(d, env, g))) return bad();
    const p = { o: g.o, v: g.v, cv: g.cv, c: g.c };
    return reply({ access_token: await mint(d, env, 'a1ca', p, ACCESS_TTL), token_type: 'Bearer', expires_in: ACCESS_TTL, refresh_token: await mint(d, env, 'a1cr', p, REFRESH_TTL) });
  }
  if (path === '/lockdown/mcp') {
    const g = await open(d, env, 'a1ca', (request.headers.get('Authorization') || '').replace(/^Bearer /i, ''));
    if (!g || !(await grantLive(d, env, g))) {
      return reply({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/lockdown/mcp"` });
    }
    if (request.method !== 'POST') return reply(null, 405, { Allow: 'POST' });
    const fail = (id, code, message, status) => reply({ jsonrpc: '2.0', id, error: { code, message } }, status);
    let m; try { m = await request.json(); } catch (e) { return fail(null, -32700, 'parse error', 400); }
    if (!m || Array.isArray(m) || typeof m !== 'object') return fail(null, -32600, 'invalid request', 400);
    if (m.id === undefined || m.id === null) return reply(null, 202);
    const ok = (result) => reply({ jsonrpc: '2.0', id: m.id, result });
    const p = m.params || {};
    if (m.method === 'initialize') {
      return ok({
        protocolVersion: ['2025-11-25', '2025-06-18', '2025-03-26'].includes(p.protocolVersion) ? p.protocolVersion : '2025-06-18',
        capabilities: { tools: {} }, serverInfo: { name: 'Lockdown', version: '1.0.0' },
        instructions: 'Locks the user\'s computers against Claude Code input. It can lock and report; unlocking happens only on the Lockdown page, with a passcode that must never be typed in chat.',
      });
    }
    if (m.method === 'ping') return ok({});
    if (m.method === 'tools/list') return ok({ tools: TOOLS });
    if (m.method === 'tools/call') {
      const text = await callTool(env, g.o, p.name, p.arguments);
      if (text === null) return fail(m.id, -32602, 'unknown tool');
      return ok({ content: [{ type: 'text', text }], isError: text.startsWith('Nothing was locked') });
    }
    return fail(m.id, -32601, 'method not found');
  }
  return reply({ error: 'not found' }, 404);
}
async function sha(d, s) { return d.b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); }
// Still good: same passcode, and not disconnected since.
async function grantLive(d, env, g) {
  const [r, row] = await Promise.all([
    d.getJSON(env, lockKey(d, g.o)),
    env.LOCKDOWN_DB.prepare('SELECT conn_v FROM ld_owner WHERE owner=?').bind(g.o).first(),
  ]);
  return !!r && g.v === (await d.lockVer(r)) && g.cv === (row ? row.conn_v : 1);
}
