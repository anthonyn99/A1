/**
 * Insight Worker — Plaid integration + Firestore sync for the Insight finance app
 * (INSIGHT_PLAN.md — steps 1–3: Sandbox pipeline, reusable link-token endpoints
 *  that become the "Add Account" flow, Firestore schema + daily cron sync).
 *
 * Environments:
 *   PLAID_ENV var selects sandbox|production. The build-phase production
 *   hard-block is retired (Sandbox pipeline proven, app-lock enforced
 *   server-side); /sandbox/* and the /transactions debug read-back stay
 *   sandbox-only via sandboxOnly().
 *
 * Token storage (KV binding INSIGHT_KV — never Firestore, never client-side):
 *   plaid:item:<item_id>   → { access_token, item_id, institution_id,
 *                              institution_name, env, createdAt }
 *   plaid:cursor:<item_id> → /transactions/sync cursor (per-item)
 *   gat                    → cached Google service-account access token
 *
 * Firestore schema (project task-dashboard-d2b53, all under dashboards/insight):
 *   dashboards/insight                            → meta doc: lastSyncAt,
 *                                                   lastSyncResults, env
 *   dashboards/insight/plaid_transactions/{txId}  → normalized bank transactions
 *                                                   (worker-written; the UI
 *                                                   treats source:'plaid' as
 *                                                   read-only per the plan)
 *   dashboards/insight/accounts/{accountId}       → live balances per account
 *   (manual_transactions / recurring / cash arrive with the UI build steps)
 *
 * Normalized transaction record (Plaid sign convention: positive = money OUT):
 *   { id, source:'plaid', item_id, institution, account_id, date,
 *     authorized_date, name, merchant, amount, currency, category,
 *     category_detailed, pending, logo_url, updatedAt }
 *
 * Endpoints:
 *   GET  /                   → health (env, item count — no secrets)
 *   POST /sandbox/e2e        → full Sandbox validation chain (sandbox-only)
 *   POST /link/token/create  → link_token for the Plaid Link widget; with
 *                              item_id it's an update-mode token that
 *                              re-logs an item the bank signed out; with
 *                              select:true too, it lets you pick which
 *                              accounts the item shares (a card that moved
 *                              banks, e.g. Discover → Capital One)
 *   POST /link/exchange      → public_token → access_token, stored in KV
 *   GET  /items              → stored items (names/ids only — no tokens)
 *   POST /items/remove       → unlink one item: Plaid /item/remove, its KV
 *                              token + cursor, and its Firestore accounts and
 *                              transactions
 *   POST /sync               → full pipeline for every item: Plaid
 *                              /transactions/sync → normalize → Firestore.
 *                              Same code path the daily cron runs.
 *   GET  /transactions       → read back recent txs from Firestore (debug /
 *                              verification; sandbox-mode only)
 *
 * Cron: daily 11:00 UTC → same full pipeline as POST /sync.
 *
 * Secrets: PLAID_CLIENT_ID, PLAID_SECRET_SANDBOX, PLAID_SECRET_PRODUCTION,
 *          FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
 */

const ALLOWED_ORIGIN = 'https://anthonyn99.github.io';
// Insight moved to A1-Priv's host on 2026-10-10 (docs/A1-Priv/a1-priv-move-plan.md).
const ALLOWED_ORIGINS = [ALLOWED_ORIGIN, 'https://a1-priv.av1.workers.dev'];

// Must be registered verbatim under Plaid Dashboard → Developers → API →
// Allowed redirect URIs before OAuth banks (Chase, Capital One, Wells Fargo)
// can be linked. See the fallback in /link/token/create. The page itself is
// the redirect target, and it only lives on A1-Priv's host (A1's old
// insight.html was removed 2026-10-22).
const REDIRECT_URI = 'https://a1-priv.av1.workers.dev/insight.html';
function redirectUriFor() { return REDIRECT_URI; }

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGIN;
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function json(body, origin, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(origin) }
  });
}

// ── Plaid plumbing ──────────────────────────────────────────────────────────

function plaidEnv(env) {
  return env.PLAID_ENV === 'production' ? 'production' : 'sandbox';
}

function plaidSecret(env) {
  return plaidEnv(env) === 'production' ? env.PLAID_SECRET_PRODUCTION : env.PLAID_SECRET_SANDBOX;
}

// The former production hard-block is retired: its two conditions are met
// (Sandbox pipeline proven end-to-end; app-lock enforced server-side on the
// connect flow). What remains: a secrets-presence check for every Plaid
// route, and a sandbox-only guard for test/debug endpoints so they vanish
// in production.
function secretsGate(env, origin) {
  if (!env.PLAID_CLIENT_ID || !plaidSecret(env)) {
    return json({
      ok: false,
      error: `Plaid secrets not set for ${plaidEnv(env)} — run: wrangler secret put PLAID_CLIENT_ID / PLAID_SECRET_${plaidEnv(env).toUpperCase()} --name insight-api`
    }, origin, 500);
  }
  return null;
}

function sandboxOnly(env, origin) {
  if (plaidEnv(env) !== 'sandbox') {
    return json({ ok: false, error: 'sandbox-only endpoint' }, origin, 403);
  }
  return null;
}

// POST to a Plaid endpoint with client credentials injected. Throws a rich
// error carrying Plaid's error_code so callers/logs show exactly what failed.
async function plaidPost(env, path, body) {
  const res = await fetch(`https://${plaidEnv(env)}.plaid.com${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: env.PLAID_CLIENT_ID,
      secret: plaidSecret(env),
      ...body
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`${path} → ${data.error_code || res.status}: ${data.error_message || 'unknown Plaid error'}`);
    err.plaid = { code: data.error_code, type: data.error_type, request_id: data.request_id };
    throw err;
  }
  return data;
}

// ── App-lock verification (same PBKDF2 records index.html's locks use) ──────
// The lock is created/changed via taskhub-reminders' /auth/journal/* endpoints
// (journal 'applock', entry 'tony_insight'); this worker only READS the record
// to gate the bank-connect endpoints server-side. No lock set → deny.
const LOCK_KEY = 'jlock:applock:tony_insight';

function b64ToBytes(str) { return Uint8Array.from(atob(str), c => c.charCodeAt(0)); }

async function verifyLock(env, password) {
  if (!password || !env.AUTH_KV) return false;
  let rec;
  try { rec = await env.AUTH_KV.get(LOCK_KEY, 'json'); } catch { return false; }
  if (!rec || !rec.hash || !rec.salt) return false;
  const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: b64ToBytes(rec.salt), iterations: rec.iter || 100000, hash: 'SHA-256' }, km, 256);
  const got = new Uint8Array(bits), want = b64ToBytes(rec.hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

// A verified password is exchanged for a device token (see /lock/session)
// that does NOT expire — a device stays trusted until it's locked manually or
// the password itself changes. That last part is enforced by stamping each
// token with the current password record's fingerprint: setting or resetting
// the password produces a new salt+hash, so every previously issued token
// stops matching and every device must authenticate again.
async function lockVersion(env) {
  try {
    const rec = await env.AUTH_KV.get(LOCK_KEY, 'json');
    if (!rec || !rec.hash || !rec.salt) return null;
    return rec.salt + ':' + rec.hash.slice(0, 24);
  } catch { return null; }
}

async function tokenValid(env, token) {
  if (!token) return false;
  const rec = await env.INSIGHT_KV.get('locktok:' + token, 'json');
  if (!rec || !rec.v) return false;
  const cur = await lockVersion(env);
  if (cur && rec.v !== cur) await dropStaleToken(env, token);
  return !!cur && rec.v === cur;
}

// A password change leaves every older session token in KV for good (they have
// no TTL on purpose). One that shows up with an old lock version is dead, so it
// is removed right here: no list and no extra request, and at most one delete
// per stale token, ever. cleanup-rules.json item insight-stale-locktok; false
// turns it into a dry run.
const SWEEP_STALE_TOKENS = true;
async function dropStaleToken(env, token) {
  if (!SWEEP_STALE_TOKENS) { console.log('[sweep] would delete a stale locktok'); return; }
  await env.INSIGHT_KV.delete('locktok:' + token).catch(() => {});
}

// Brute-force budget for /lock/session: 8 wrong answers, then 15 minutes of
// refusals. Written only on a failure, so normal use costs no KV writes.
const LOCK_FAIL_KEY = 'fail:lock';
const LOCK_GUESS_MAX = 8, LOCK_GUESS_WINDOW = 15 * 60;
async function lockGuessBlocked(env) {
  const r = await env.INSIGHT_KV.get(LOCK_FAIL_KEY, 'json').catch(() => null);
  if (r && r.until && Date.now() < r.until) return Math.max(1, Math.ceil((r.until - Date.now()) / 1000));
  return 0;
}
async function lockGuessFail(env) {
  const r = await env.INSIGHT_KV.get(LOCK_FAIL_KEY, 'json').catch(() => null);
  const n = ((r && r.n) || 0) + 1;
  const until = n >= LOCK_GUESS_MAX ? Date.now() + LOCK_GUESS_WINDOW * 1000 : 0;
  await env.INSIGHT_KV.put(LOCK_FAIL_KEY, JSON.stringify({ n, until }), { expirationTtl: LOCK_GUESS_WINDOW }).catch(() => {});
}

async function verifyLockOrToken(env, body) {
  if (body && body.token) return tokenValid(env, body.token);
  return verifyLock(env, body && body.lock);
}

const itemKey   = (id) => `plaid:item:${id}`;
const cursorKey = (id) => `plaid:cursor:${id}`;

// KV budget note: the free plan allows 100k reads but only 1,000 writes,
// 1,000 deletes and 1,000 LIST operations per day. Listing items costs
// 1 list + 1 read per item, so a short in-isolate cache keeps a burst of
// requests (page open → /sync → /items) down to a single list.
let _itemsCache = null, _itemsCacheAt = 0;
const ITEMS_TTL = 60 * 1000;

async function listItems(env, { fresh = false } = {}) {
  if (!fresh && _itemsCache && Date.now() - _itemsCacheAt < ITEMS_TTL) return _itemsCache;
  const out = [];
  let cursor;
  do {
    const page = await env.INSIGHT_KV.list({ prefix: 'plaid:item:', cursor });
    for (const k of page.keys) {
      const item = await env.INSIGHT_KV.get(k.name, 'json');
      if (item) out.push(item);
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  _itemsCache = out; _itemsCacheAt = Date.now();
  return out;
}

async function storeItem(env, item) {
  await env.INSIGHT_KV.put(itemKey(item.item_id), JSON.stringify(item));
  _itemsCache = null;            // a new institution must show up immediately
}

// /transactions/sync one item to completion. Retries PRODUCT_NOT_READY (a
// freshly-linked item's history takes a few seconds to extract — routine in
// Sandbox, possible in production) with a short backoff.
async function syncItem(env, item, { maxReadyRetries = 8 } = {}) {
  const startCursor = (await env.INSIGHT_KV.get(cursorKey(item.item_id))) || undefined;
  let cursor = startCursor;
  const added = [], modified = [], removed = [];
  let hasMore = true, readyRetries = 0, pages = 0;

  while (hasMore) {
    let data;
    try {
      data = await plaidPost(env, '/transactions/sync', {
        access_token: item.access_token,
        cursor,
        count: 500
      });
    } catch (e) {
      if (e.plaid?.code === 'PRODUCT_NOT_READY' && readyRetries < maxReadyRetries) {
        readyRetries++;
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }
      throw e;
    }
    pages++;
    added.push(...(data.added || []));
    modified.push(...(data.modified || []));
    removed.push(...(data.removed || []));
    cursor = data.next_cursor;
    hasMore = data.has_more;
  }

  // Persist the cursor only after a fully-consumed sync, so a mid-sync
  // failure re-reads from the last durable point instead of dropping a page.
  // Skipped when Plaid hands back the cursor we already had — a no-change
  // sync would otherwise burn one of the day's 1,000 KV writes per item.
  if (cursor && cursor !== startCursor) await env.INSIGHT_KV.put(cursorKey(item.item_id), cursor);
  return { added, modified, removed, pages, readyRetries };
}

// Compact, log/response-safe view of a transaction.
function txSummary(t) {
  return {
    id: t.transaction_id,
    date: t.date,
    name: t.merchant_name || t.name,
    amount: t.amount,
    currency: t.iso_currency_code,
    category: t.personal_finance_category?.primary || (t.category || [])[0] || null,
    pending: t.pending
  };
}

// ── Normalization ───────────────────────────────────────────────────────────

// "FOOD_AND_DRINK" → "Food & Drink" — display form of Plaid's
// personal_finance_category, stored alongside the raw detailed code so the UI
// can re-bucket later without a resync.
function prettyCategory(code) {
  if (!code) return null;
  return code.toLowerCase().split('_')
    .map(w => w === 'and' ? '&' : w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function normalizeTx(t, item) {
  return {
    id: t.transaction_id,
    source: 'plaid',
    item_id: item.item_id,
    institution: item.institution_name || item.institution_id || null,
    account_id: t.account_id,
    date: t.date,                                   // YYYY-MM-DD (posted)
    authorized_date: t.authorized_date || null,
    name: t.name || null,
    merchant: t.merchant_name || null,
    amount: t.amount,                               // Plaid: positive = money OUT
    currency: t.iso_currency_code || 'USD',
    category: prettyCategory(t.personal_finance_category?.primary),
    category_detailed: t.personal_finance_category?.detailed || null,
    pending: t.pending === true,
    logo_url: t.logo_url || t.personal_finance_category_icon_url || null,
    updatedAt: Date.now()
  };
}

function normalizeAccount(a, item) {
  return {
    account_id: a.account_id,
    item_id: item.item_id,
    institution: item.institution_name || item.institution_id || null,
    name: a.name || null,
    official_name: a.official_name || null,
    mask: a.mask || null,
    type: a.type || null,
    subtype: a.subtype || null,
    balance_current: a.balances?.current ?? null,
    balance_available: a.balances?.available ?? null,
    currency: a.balances?.iso_currency_code || 'USD',
    updatedAt: Date.now()
  };
}

// ── Firestore plumbing (service account — same pattern as taskhub-reminders) ─

let _memToken = null;

async function getGoogleAccessToken(env) {
  const nowSec = Math.floor(Date.now() / 1000);

  if (_memToken && _memToken.expiresAt > nowSec + 300) return _memToken.token;

  if (env.INSIGHT_KV) {
    try {
      const kv = await env.INSIGHT_KV.get('gat', 'json');
      if (kv && kv.expiresAt > nowSec + 300) { _memToken = kv; return kv.token; }
    } catch (e) { console.warn('KV read error:', e.message); }
  }

  const now    = nowSec;
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim  = b64url(JSON.stringify({
    iss: env.FIREBASE_CLIENT_EMAIL, sub: env.FIREBASE_CLIENT_EMAIL,
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope: 'https://www.googleapis.com/auth/datastore'
  }));
  const payload  = `${header}.${claim}`;
  // Robust PEM parsing — tolerate literal "\n", base64url chars, stray quotes
  // (same normalization taskhub-reminders needed for slightly-mangled secrets).
  let raw = (env.FIREBASE_PRIVATE_KEY || '')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '')
    .replace(/^['"]|['"]$/g, '');
  const pemBody  = raw
    .replace(/-----BEGIN PRIVATE KEY-----/g, '').replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+').replace(/_/g, '/')
    .trim();
  if (!pemBody || pemBody.length < 100) {
    throw new Error('FIREBASE_PRIVATE_KEY empty/too short after parsing — re-upload the secret');
  }
  const keyBytes = Uint8Array.from(atob(pemBody), c => c.charCodeAt(0));
  const key      = await crypto.subtle.importKey('pkcs8', keyBytes.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig      = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(payload));
  const jwt      = `${payload}.${b64url(sig)}`;
  const res      = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`
  });
  if (!res.ok) throw new Error(`Token exchange failed: ${await res.text()}`);
  const j = await res.json();

  const entry = { token: j.access_token, expiresAt: now + 3600 };
  _memToken   = entry;
  if (env.INSIGHT_KV) {
    try { await env.INSIGHT_KV.put('gat', JSON.stringify(entry), { expirationTtl: 3300 }); }
    catch (e) { console.warn('KV write error:', e.message); }
  }
  return entry.token;
}

function b64url(data) {
  const b = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = ''; b.forEach(x => s += String.fromCharCode(x));
  return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

function fsConfigured(env) {
  return !!(env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY);
}

const fsDocRoot = (env) =>
  `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;

// JS value → Firestore REST typed value. Nulls kept (nullValue) so a field
// like merchant:null is visible in the doc rather than silently absent.
function fsVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fsVal) } };
  return { mapValue: { fields: fsFields(v) } };
}

function fsFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = fsVal(v);
  return out;
}

// batchWrite in chunks of ≤500 (Firestore's per-call limit). `update` without
// a mask is a full set (create-or-overwrite) — right for normalized records we
// own end-to-end. Returns total write count.
async function fsBatchWrite(env, token, writes) {
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:batchWrite`;
  let written = 0;
  for (let i = 0; i < writes.length; i += 500) {
    const chunk = writes.slice(i, i + 500);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ writes: chunk })
    });
    if (!res.ok) throw new Error(`batchWrite failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    // batchWrite is non-atomic: per-write status array. Surface any failure.
    const bad = (data.status || []).filter(s => s.code && s.code !== 0);
    if (bad.length) throw new Error(`batchWrite: ${bad.length} write(s) failed: ${JSON.stringify(bad[0]).slice(0, 200)}`);
    written += chunk.length;
  }
  return written;
}

const LOGIN_CODES = new Set(['ITEM_LOGIN_REQUIRED', 'PENDING_EXPIRATION', 'PENDING_DISCONNECT']);

// ── Full sync pipeline (cron + POST /sync share this) ───────────────────────
// Per item: Plaid /transactions/sync → normalize → Firestore batchWrite
// (upsert added+modified, delete removed) → refresh account balances →
// stamp the meta doc. Firestore-less mode (secrets not yet set) still runs
// the Plaid leg and reports firestore:'skipped' so nothing hard-fails.
async function runFullSync(env, trigger) {
  const items = await listItems(env);
  const out = { ok: true, trigger, env: plaidEnv(env), synced: 0, results: [] };

  const writeFs = fsConfigured(env);
  let token = null;
  if (writeFs) token = await getGoogleAccessToken(env);
  else out.firestore = 'skipped — FIREBASE_* secrets not set';

  for (const item of items) {
    const r = { item_id: item.item_id, institution: item.institution_name, ok: true };
    try {
      const sync = await syncItem(env, item);
      r.added = sync.added.length;
      r.modified = sync.modified.length;
      r.removed = sync.removed.length;

      if (writeFs) {
        const root = fsDocRoot(env);
        const writes = [];
        for (const t of [...sync.added, ...sync.modified]) {
          writes.push({ update: {
            name: `${root}/dashboards/insight/plaid_transactions/${t.transaction_id}`,
            fields: fsFields(normalizeTx(t, item))
          }});
        }
        for (const t of sync.removed) {
          writes.push({ delete: `${root}/dashboards/insight/plaid_transactions/${t.transaction_id}` });
        }

        // Balances ride along on every sync (plan §4.6) — cheap, one call/item.
        const acc = await plaidPost(env, '/accounts/get', { access_token: item.access_token });
        for (const a of acc.accounts) {
          writes.push({ update: {
            name: `${root}/dashboards/insight/accounts/${a.account_id}`,
            fields: fsFields(normalizeAccount(a, item))
          }});
        }
        r.accounts = acc.accounts.length;
        r.firestoreWrites = await fsBatchWrite(env, token, writes);
      }
      out.synced++;
    } catch (e) {
      r.ok = false;
      r.error = e.message;
      // The bank signed the item out (password changed, MFA, consent
      // expired). Only a Plaid Link update-mode session fixes it, so the
      // page offers a Reconnect button for these.
      if (LOGIN_CODES.has(e.plaid?.code)) r.needsLogin = true;
      out.ok = false;
    }
    out.results.push(r);
  }

  if (writeFs) {
    try {
      await fsBatchWrite(env, token, [{ update: {
        name: `${fsDocRoot(env)}/dashboards/insight`,
        fields: fsFields({
          lastSyncAt: Date.now(),
          lastSyncTrigger: trigger,
          env: plaidEnv(env),
          lastSyncResults: out.results.map(r => ({
            institution: r.institution, item_id: r.item_id, ok: r.ok,
            needsLogin: !!r.needsLogin,
            added: r.added ?? 0, modified: r.modified ?? 0, removed: r.removed ?? 0
          }))
        })
      }}]);
    } catch (e) {
      out.metaWriteError = e.message;
    }
  }

  return out;
}

// Unlink one item everywhere. Plaid first (an already-dead item is fine),
// then the Firestore docs it wrote, then its KV token and cursor last, so a
// failure part-way leaves it listed and the remove can simply be retried.
//
// A card can sit on two items at once: when Discover moved to Capital One,
// the new Capital One link carried the same cards as the old one but only a
// few months of history. So a card that another item also has (same name +
// last 4) hands its older transactions — the ones before that item's
// earliest — over to it instead of losing them.
async function removeItem(env, item) {
  const out = { item_id: item.item_id, institution: item.institution_name };
  try { await plaidPost(env, '/item/remove', { access_token: item.access_token }); out.plaid = 'removed'; }
  catch (e) {
    if (!['ITEM_NOT_FOUND', 'INVALID_ACCESS_TOKEN'].includes(e.plaid?.code)) throw e;
    out.plaid = e.plaid.code;
  }
  if (fsConfigured(env)) {
    const token = await getGoogleAccessToken(env);
    const root = fsDocRoot(env);
    const str = (d, f) => d.fields?.[f]?.stringValue ?? null;
    const query = async (coll, field, value, fields) => {
      const res = await fetch(`https://firestore.googleapis.com/v1/${root}/dashboards/insight:runQuery`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ structuredQuery: {
          from: [{ collectionId: coll }],
          ...(field ? { where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } } } : {}),
          select: { fields: fields.map(f => ({ fieldPath: f })) }
        }})
      });
      if (!res.ok) throw new Error(`runQuery ${coll} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
      return (await res.json()).filter(r => r.document).map(r => r.document);
    };

    const accounts = await query('accounts', null, null, ['item_id', 'account_id', 'name', 'mask']);
    const cardKey = d => `${str(d, 'name')}|${str(d, 'mask')}`;
    const heirs = {};          // removed account_id → { item_id, account_id, since }
    for (const mine of accounts.filter(d => str(d, 'item_id') === item.item_id)) {
      const twin = accounts.find(d => str(d, 'item_id') !== item.item_id && str(d, 'mask') && cardKey(d) === cardKey(mine));
      if (!twin) continue;
      const theirs = await query('plaid_transactions', 'account_id', str(twin, 'account_id'), ['date']);
      const since = theirs.reduce((m, d) => (str(d, 'date') < m ? str(d, 'date') : m), '9999-99-99');
      heirs[str(mine, 'account_id')] = { item_id: str(twin, 'item_id'), account_id: str(twin, 'account_id'), since };
    }

    const writes = [];
    out.accounts = 0; out.plaid_transactions = 0; out.handedOver = 0;
    for (const d of accounts.filter(d => str(d, 'item_id') === item.item_id)) {
      writes.push({ delete: d.name }); out.accounts++;
    }
    for (const d of await query('plaid_transactions', 'item_id', item.item_id, ['account_id', 'date'])) {
      const heir = heirs[str(d, 'account_id')];
      if (heir && str(d, 'date') < heir.since) {
        writes.push({ update: { name: d.name, fields: fsFields({ item_id: heir.item_id, account_id: heir.account_id }) },
                      updateMask: { fieldPaths: ['item_id', 'account_id'] } });
        out.handedOver++;
      } else {
        writes.push({ delete: d.name }); out.plaid_transactions++;
      }
    }
    await fsBatchWrite(env, token, writes);
  }
  await env.INSIGHT_KV.delete(itemKey(item.item_id));
  await env.INSIGHT_KV.delete(cursorKey(item.item_id));
  _itemsCache = null;
  return out;
}

// ── Routes ──────────────────────────────────────────────────────────────────

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    try {
      if (path === '/' || path === '/health') {
        // Counting items costs a KV LIST (1,000/day on the free plan), so it
        // is opt-in: /?items=1. A bare health check touches KV zero times.
        const items = url.searchParams.get('items') === '1' && env.INSIGHT_KV
          ? (await env.INSIGHT_KV.list({ prefix: 'plaid:item:' })).keys.length : undefined;
        return json({
          ok: true,
          app: 'insight-api',
          plaidEnv: plaidEnv(env),
          secretsPresent: {
            clientId: !!env.PLAID_CLIENT_ID,
            envSecret: !!plaidSecret(env),
            firestore: fsConfigured(env)
          },
          linkedItems: items
        }, origin);
      }

      if (path === '/sandbox/e2e' && request.method === 'POST') {
        return await handleSandboxE2E(env, origin);
      }

      // ── App-lock sessions ──────────────────────────────────────────────
      if (path === '/lock/session' && request.method === 'POST') {
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        // Same budget Guardian enforces (security pass 2026-12-07): this
        // endpoint checked the password with no limit, so it was an unthrottled
        // side door for guessing it. 8 wrong answers lock it for 15 minutes.
        const wait = await lockGuessBlocked(env);
        if (wait) return json({ ok: false, error: 'throttled', retryAfter: wait }, origin, 429);
        if (!(await verifyLock(env, body.password))) {
          await lockGuessFail(env);
          return json({ ok: false, error: 'wrong password' }, origin, 401);
        }
        await env.INSIGHT_KV.delete(LOCK_FAIL_KEY).catch(() => {});
        const v = await lockVersion(env);
        if (!v) return json({ ok: false, error: 'no password set' }, origin, 401);
        const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
        // No TTL: the device stays trusted until it locks or the password changes.
        await env.INSIGHT_KV.put('locktok:' + token, JSON.stringify({ v, createdAt: Date.now() }));
        return json({ ok: true, token }, origin);
      }

      // Is this device still trusted? (false once the password is changed.)
      if (path === '/lock/check' && request.method === 'POST') {
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        return json({ ok: await tokenValid(env, body.token) }, origin);
      }

      if (path === '/lock/end' && request.method === 'POST') {
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        if (body.token) await env.INSIGHT_KV.delete('locktok:' + body.token);
        return json({ ok: true }, origin);
      }

      if (path === '/link/token/create' && request.method === 'POST') {
        const blocked = secretsGate(env, origin);
        if (blocked) return blocked;
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        if (!(await verifyLockOrToken(env, body))) {
          return json({ ok: false, error: 'app lock required', lockRequired: true }, origin, 401);
        }
        const base = {
          user: { client_user_id: 'tony' },
          client_name: 'Insight',
          products: ['transactions'],
          // Plaid's maximum, so a bank that is removed and linked again gets
          // its older history back (transaction ids change with the item).
          transactions: { days_requested: 730 },
          country_codes: ['US'],
          language: 'en'
        };
        // OAuth institutions (Chase, Capital One, Wells Fargo…) redirect the
        // browser to the bank and back, which requires this URI to be
        // registered under Allowed Redirect URIs in the Plaid Dashboard.
        // If it isn't registered yet, Plaid rejects the whole request — so
        // fall back to a redirect-less token, which still connects every
        // non-OAuth bank. `oauthReady:false` tells the UI to say so.
        // Update mode: an access_token instead of products re-logs that
        // item in place; the item_id and token stay the same, so there is
        // nothing to exchange afterwards.
        if (body.item_id) {
          const item = await env.INSIGHT_KV.get(itemKey(body.item_id), 'json');
          if (!item) return json({ ok: false, error: 'unknown item' }, origin, 404);
          delete base.products;
          delete base.transactions;
          base.access_token = item.access_token;
          if (body.select) base.update = { account_selection_enabled: true };
        }
        let data, oauthReady = true;
        try {
          data = await plaidPost(env, '/link/token/create', { ...base, redirect_uri: redirectUriFor(origin) });
        } catch (e) {
          if (e.plaid?.code !== 'INVALID_FIELD') throw e;
          oauthReady = false;
          data = await plaidPost(env, '/link/token/create', base);
        }
        return json({ ok: true, link_token: data.link_token, expiration: data.expiration, oauthReady }, origin);
      }

      if (path === '/link/exchange' && request.method === 'POST') {
        const blocked = secretsGate(env, origin);
        if (blocked) return blocked;
        let body = {};
        try { body = await request.json(); } catch { return json({ ok: false, error: 'bad json' }, origin, 400); }
        if (!(await verifyLockOrToken(env, body))) {
          return json({ ok: false, error: 'app lock required', lockRequired: true }, origin, 401);
        }
        if (!body.public_token) return json({ ok: false, error: 'missing public_token' }, origin, 400);

        const ex = await plaidPost(env, '/item/public_token/exchange', { public_token: body.public_token });
        const item = {
          access_token: ex.access_token,
          item_id: ex.item_id,
          institution_id: body.institution_id || null,
          institution_name: body.institution_name || null,
          env: plaidEnv(env),
          createdAt: Date.now()
        };
        await storeItem(env, item);
        return json({ ok: true, item_id: ex.item_id, institution: item.institution_name }, origin);
      }

      // POST + lock-gated: in production this lists your real institutions.
      if (path === '/items' && request.method === 'POST') {
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        if (!(await verifyLockOrToken(env, body))) {
          return json({ ok: false, error: 'app lock required', lockRequired: true }, origin, 401);
        }
        const items = await listItems(env);
        return json({
          ok: true,
          count: items.length,
          items: items.map(i => ({
            item_id: i.item_id,
            institution_id: i.institution_id,
            institution_name: i.institution_name,
            env: i.env,
            createdAt: i.createdAt
          }))
        }, origin);
      }

      if (path === '/items/remove' && request.method === 'POST') {
        const blocked = secretsGate(env, origin);
        if (blocked) return blocked;
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        if (!(await verifyLockOrToken(env, body))) {
          return json({ ok: false, error: 'app lock required', lockRequired: true }, origin, 401);
        }
        const item = body.item_id && await env.INSIGHT_KV.get(itemKey(body.item_id), 'json');
        if (!item) return json({ ok: false, error: 'unknown item' }, origin, 404);
        return json({ ok: true, ...(await removeItem(env, item)) }, origin);
      }

      // Sandbox-only: wipe sync cursors so the next /sync re-pulls full
      // history. Needed when the Firestore layer (or any downstream change)
      // arrives after a cursor already consumed the history — re-pulled txs
      // upsert by transaction_id, so this is always idempotent.
      if (path === '/sandbox/reset-cursors' && request.method === 'POST') {
        const blocked = sandboxOnly(env, origin) || secretsGate(env, origin);
        if (blocked) return blocked;
        const items = await listItems(env);
        for (const i of items) await env.INSIGHT_KV.delete(cursorKey(i.item_id));
        return json({ ok: true, cursorsReset: items.length }, origin);
      }

      if (path === '/sync' && request.method === 'POST') {
        const blocked = secretsGate(env, origin);
        if (blocked) return blocked;
        // A full sync spends Plaid calls and KV/Firestore writes, so only an
        // unlocked device may start one (security pass 2026-12-07). The daily
        // cron calls runFullSync directly and is unaffected.
        let sbody = {};
        try { sbody = await request.json(); } catch { sbody = {}; }
        if (!(await tokenValid(env, sbody.token))) {
          return json({ ok: false, error: 'app lock required', lockRequired: true }, origin, 401);
        }
        return json(await runFullSync(env, 'manual'), origin);
      }

      // Debug/verification read-back: newest Firestore transactions.
      // Sandbox-only — in production the frontend reads Firestore directly
      // via onSnapshot and no transaction data is exposed on this worker.
      if (path === '/transactions' && request.method === 'GET') {
        const blocked = sandboxOnly(env, origin) || secretsGate(env, origin);
        if (blocked) return blocked;
        if (!fsConfigured(env)) return json({ ok: false, error: 'FIREBASE_* secrets not set' }, origin, 500);
        const limit = Math.min(parseInt(url.searchParams.get('limit') || '10', 10) || 10, 100);
        const token = await getGoogleAccessToken(env);
        const res = await fetch(`https://firestore.googleapis.com/v1/${fsDocRoot(env)}/dashboards/insight:runQuery`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ structuredQuery: {
            from: [{ collectionId: 'plaid_transactions' }],
            orderBy: [{ field: { fieldPath: 'date' }, direction: 'DESCENDING' }],
            limit
          }})
        });
        if (!res.ok) return json({ ok: false, error: (await res.text()).slice(0, 400) }, origin, 500);
        const rows = await res.json();
        const docs = (Array.isArray(rows) ? rows : []).filter(r => r.document);
        return json({
          ok: true,
          count: docs.length,
          transactions: docs.map(r => {
            const f = r.document.fields || {};
            return {
              id: f.id?.stringValue,
              date: f.date?.stringValue,
              name: f.merchant?.stringValue || f.name?.stringValue,
              amount: parseFloat(f.amount?.doubleValue ?? f.amount?.integerValue ?? '0'),
              category: f.category?.stringValue || null,
              institution: f.institution?.stringValue,
              pending: f.pending?.booleanValue === true
            };
          })
        }, origin);
      }

      return json({ ok: false, error: 'unknown route' }, origin, 404);
    } catch (e) {
      return json({ ok: false, error: e.message || 'server error', plaid: e.plaid || undefined }, origin, 500);
    }
  },

  async scheduled(event, env, ctx) {
    // Daily incremental sync (plan §3) — runs in whichever env is active.
    ctx.waitUntil(
      runFullSync(env, 'cron')
        .then(r => console.log(`[cron] synced ${r.synced} item(s):`,
          r.results.map(x => `${x.institution}: +${x.added ?? 0}/~${x.modified ?? 0}/-${x.removed ?? 0}${x.ok ? '' : ' FAILED: ' + x.error}`).join(' | ')))
        .catch(e => console.error('[cron] sync failed:', e.message))
    );
  }
};

// ── Sandbox end-to-end validation (build step 1) ────────────────────────────
// Proves the full pipeline headlessly: sandbox public token (the API-side
// equivalent of completing Link with user_good / pass_good) → exchange →
// KV storage → accounts → transactions sync to completion. Response is a
// stage-by-stage report so a failure pinpoints exactly where the chain broke.
async function handleSandboxE2E(env, origin) {
  const blocked = sandboxOnly(env, origin) || secretsGate(env, origin);
  if (blocked) return blocked;

  const report = { ok: false, env: 'sandbox', stages: {} };

  // 1) Sandbox public token — First Platypus Bank (ins_109508), Plaid's
  //    canonical test institution for user_good / pass_good.
  const pub = await plaidPost(env, '/sandbox/public_token/create', {
    institution_id: 'ins_109508',
    initial_products: ['transactions'],
    options: { override_username: 'user_good', override_password: 'pass_good' }
  });
  report.stages.public_token = { ok: true };

  // 2) Exchange for a persistent access token — the same call the real
  //    "Add Account" flow will make after the Link widget hands back a
  //    public_token.
  const ex = await plaidPost(env, '/item/public_token/exchange', { public_token: pub.public_token });
  report.stages.exchange = { ok: true, item_id: ex.item_id };

  // 3) Persist exactly as production items will be persisted.
  const item = {
    access_token: ex.access_token,
    item_id: ex.item_id,
    institution_id: 'ins_109508',
    institution_name: 'First Platypus Bank (sandbox)',
    env: 'sandbox',
    createdAt: Date.now()
  };
  await storeItem(env, item);
  const stored = await env.INSIGHT_KV.get(itemKey(ex.item_id), 'json');
  report.stages.kv_storage = { ok: !!stored && stored.access_token === ex.access_token };

  // 4) Balances/accounts — comes free with the Transactions product.
  const acc = await plaidPost(env, '/accounts/get', { access_token: ex.access_token });
  report.stages.accounts = {
    ok: true,
    count: acc.accounts.length,
    accounts: acc.accounts.map(a => ({
      name: a.name, type: a.type, subtype: a.subtype,
      mask: a.mask, current: a.balances.current, available: a.balances.available
    }))
  };

  // 5) Full incremental sync to completion.
  const sync = await syncItem(env, item);
  report.stages.transactions_sync = {
    ok: true,
    added: sync.added.length,
    modified: sync.modified.length,
    removed: sync.removed.length,
    pages: sync.pages,
    productReadyRetries: sync.readyRetries,
    sample: sync.added.slice(0, 8).map(txSummary)
  };

  report.ok = Object.values(report.stages).every(s => s.ok);
  return json(report, origin);
}
