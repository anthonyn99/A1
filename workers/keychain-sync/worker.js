// ─────────────────────────────────────────────────────────────────────────────
// keychain-sync — Firestore proxy for the Vault browser extension.
//
// WHY THIS EXISTS
// The Firebase project (task-dashboard-d2b53) enforces App Check (reCAPTCHA v3).
// That blocks direct Firestore access from any non-registered origin — including
// a chrome-extension:// page — even with a valid anonymous ID token. A browser
// extension cannot mint a reCAPTCHA v3 App Check token.
//
// So Vault talks to this Worker instead. The Worker authenticates to Firestore
// with the Firebase **service account** (same secrets pattern as
// taskhub-reminders), which bypasses both App Check and security rules. It reads
// and writes the single shared document:
//
//     dashboards/keychain  →  { connections, colmap, savedAt }
//
// which is the exact same document the Index app's Keychain uses — so Vault and
// Keychain stay in perfect sync, both directions.
//
// The SAME plumbing now also serves Veda's Links program (Index → Veda → Links)
// for the Launcher extension, which has the identical App Check problem. Links
// is a different Firestore document but the same shape — { connections, colmap,
// savedAt } — so the two routes differ only in DOC_PATHS below.
//
// ENDPOINTS  (all require header  X-Vault-Key: <shared key, see AUTH>)
//   GET  /keychain   → { connections, colmap, savedAt, tabOrder }   dashboards/keychain
//   PUT  /keychain   ← { connections, colmap }              (savedAt server-side)
//
//   `tabOrder` is the Vault app's tab-bar order (written by vault.html), so the
//   Launcher can mirror it at no extra read — it rides on the doc it already
//   polls. PUT is a MASKED patch of connections/colmap/savedAt only, so a card
//   reorder from the Launcher can never wipe the tab order (or any other field
//   the app adds later).
//   PUT  /keychain/tabs  ← { tabOrder }                 that field alone (a tab
//                      dragged in the Launcher; the Vault app listens to the doc)
//   GET  /links      → { connections, colmap, savedAt }     dashboards/veda_links
//   PUT  /links      ← { connections, colmap }              (savedAt server-side)
//
//   GET  /lifehub    → { exists, updateTime, data }         dashboards/lifehub
//   PUT  /lifehub    ← { data, updateTime }                 409 if it changed since
//
//   Tony's LifeHub list, for the Launcher's LifeHub tab (Vault/vault-lifehub.js).
//   `updateTime` is the version the write was based on (null = no document yet):
//   if another device saved since, nothing is written and the caller re-reads and
//   re-applies its change, so neither edit is lost.
//
// AUTH
//   /lifehub   accepts VAULT_KEY only.
//   /keychain  accepts VAULT_KEY only — unchanged, Tony's Vault is untouched.
//   /links     accepts LINKS_KEY if that secret is set, otherwise VAULT_KEY. The
//              fallback means Launcher works the moment this file deploys, with
//              no new secret to provision; setting LINKS_KEY later splits the two
//              extensions onto separate keys (update Launcher's LAUNCHER_KEY to
//              match at the same time).
//
// SECRETS (wrangler secret put …): FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL,
//   FIREBASE_PRIVATE_KEY, VAULT_KEY  [, LINKS_KEY — optional, see AUTH]
// ─────────────────────────────────────────────────────────────────────────────

// Route → Firestore document. "/" stays on Keychain for older Vault builds that
// hit the bare origin.
const DOC_PATHS = {
  "/keychain": "dashboards/keychain",
  "/": "dashboards/keychain",
  "/keychain/tabs": "dashboards/keychain",
  "/links": "dashboards/veda_links",
  "/lifehub": "dashboards/lifehub"
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Vault-Key",
  "Access-Control-Max-Age": "86400"
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...CORS }
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const DOC_PATH = DOC_PATHS[url.pathname];
    if (!DOC_PATH) return json({ error: "not found" }, 404);

    // Shared-key gate — these documents hold personal data, so the proxy is not
    // public. Links may carry its own key; see AUTH in the header comment.
    const expected = url.pathname === "/links"
      ? (env.LINKS_KEY || env.VAULT_KEY)
      : env.VAULT_KEY;
    if (!expected || !safeEq(request.headers.get("X-Vault-Key"), expected)) {
      return json({ error: "unauthorized" }, 401);
    }

    const projectId = env.FIREBASE_PROJECT_ID;
    const docUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${DOC_PATH}`;

    try {
      const token = await getGoogleAccessToken(env);

      if (url.pathname === "/keychain/tabs") return await saveTabs(request, docUrl, token);
      if (url.pathname === "/lifehub") return await lifehub(request, docUrl, token);

      if (request.method === "GET") {
        const r = await fetch(docUrl, { headers: { Authorization: "Bearer " + token } });
        if (r.status === 404) return json({ connections: [], colmap: null, savedAt: 0 });
        if (!r.ok) return json({ error: "firestore read " + r.status, detail: await r.text() }, 502);
        const doc = await r.json();
        const f = doc.fields || {};
        return json({
          connections: f.connections ? decode(f.connections) : [],
          colmap: f.colmap ? decode(f.colmap) : null,
          savedAt: f.savedAt ? decode(f.savedAt) : 0,
          tabOrder: f.tabOrder ? decode(f.tabOrder) : null
        });
      }

      if (request.method === "PUT") {
        let body;
        try { body = await request.json(); } catch { return json({ error: "bad json" }, 400); }
        const connections = sanitize(Array.isArray(body.connections) ? body.connections : []);
        const colmap = Array.isArray(body.colmap) && body.colmap.length ? body.colmap : null;
        const payload = {
          fields: {
            connections: encode(connections),
            colmap: encode(colmap),
            savedAt: encode(Date.now())
          }
        };
        const mask = ["connections", "colmap", "savedAt"].map((f) => "updateMask.fieldPaths=" + f).join("&");
        const r = await fetch(docUrl + "?" + mask, {
          method: "PATCH",
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (!r.ok) return json({ error: "firestore write " + r.status, detail: await r.text() }, 502);
        return json({ ok: true, savedAt: payload.fields.savedAt.integerValue });
      }

      return json({ error: "method not allowed" }, 405);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  }
};

// ── The Vault tab bar's order ─────────────────────────────────────────────────
// Its own route, so a request without connections can never reach the writer above.
async function saveTabs(request, docUrl, token) {
  if (request.method !== "PUT") return json({ error: "method not allowed" }, 405);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad json" }, 400); }
  const order = body && body.tabOrder;
  if (!Array.isArray(order) || !order.length || order.length > 40 || new Set(order).size !== order.length ||
      !order.every((k) => typeof k === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(k))) return json({ error: "bad order" }, 400);
  const r = await fetch(docUrl + "?updateMask.fieldPaths=tabOrder&currentDocument.exists=true", {
    method: "PATCH",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { tabOrder: encode(order) } })
  });
  if (!r.ok) return json({ error: "firestore write " + r.status, detail: await r.text() }, 502);
  return json({ ok: true });
}

// ── LifeHub's document ────────────────────────────────────────────────────────
const LIFEHUB_FIELDS = ["v", "rev", "by", "apps", "defaults"];
const LIFEHUB_MAX = 600000;    // characters; Firestore's own cap is 1 MiB

function isAppList(l) {
  return Array.isArray(l) && l.length <= 300 &&
    l.every((a) => a && typeof a === "object" && typeof a.id === "string" && a.id && typeof a.url === "string");
}

async function lifehub(request, docUrl, token) {
  const auth = { Authorization: "Bearer " + token };
  if (request.method === "GET") {
    const r = await fetch(docUrl, { headers: auth });
    if (r.status === 404) return json({ exists: false, updateTime: null, data: null });
    if (!r.ok) return json({ error: "firestore read " + r.status, detail: await r.text() }, 502);
    const doc = await r.json();
    return json({ exists: true, updateTime: doc.updateTime, data: decode({ mapValue: { fields: doc.fields || {} } }) });
  }
  if (request.method === "PUT") {
    const raw = await request.text();
    if (raw.length > LIFEHUB_MAX) return json({ error: "too large" }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ error: "bad json" }, 400); }
    const data = body && body.data;
    if (!data || !isAppList(data.apps) || (data.defaults !== undefined && !isAppList(data.defaults))) {
      return json({ error: "bad list" }, 400);
    }
    // Every write names the version it was based on; one that doesn't is refused.
    if (body.updateTime !== null && typeof body.updateTime !== "string") return json({ error: "updateTime required" }, 400);
    const q = new URLSearchParams();
    const fields = {};
    for (const f of LIFEHUB_FIELDS) {
      if (data[f] === undefined) continue;
      fields[f] = encode(sanitize(data[f]));
      q.append("updateMask.fieldPaths", f);
    }
    if (body.updateTime === null) q.append("currentDocument.exists", "false");
    else q.append("currentDocument.updateTime", body.updateTime);
    const r = await fetch(docUrl + "?" + q, {
      method: "PATCH",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ fields })
    });
    if (!r.ok) {
      const detail = await r.text();
      const moved = r.status === 409 || r.status === 412 || /FAILED_PRECONDITION|ALREADY_EXISTS|ABORTED/.test(detail) ||
        (r.status === 404 && body.updateTime !== null);
      return moved ? json({ error: "changed" }, 409) : json({ error: "firestore write " + r.status, detail }, 502);
    }
    return json({ ok: true, updateTime: (await r.json()).updateTime });
  }
  return json({ error: "method not allowed" }, 405);
}

// ── Firestore typed-value <-> plain JS ────────────────────────────────────────
function encode(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number")
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(encode) } };
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) { if (v !== undefined) fields[k] = encode(v); }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function decode(v) {
  if (!v || typeof v !== "object") return v;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decode);
  if ("mapValue" in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = decode(val);
    return out;
  }
  return v;
}

function sanitize(obj) {
  if (Array.isArray(obj)) return obj.map(sanitize);
  if (obj && typeof obj === "object") {
    const out = {};
    for (const [k, v] of Object.entries(obj)) if (v !== null && v !== undefined) out[k] = sanitize(v);
    return out;
  }
  return obj;
}

// ── Service-account → Google access token (bypasses App Check + rules) ────────
// Verbatim pattern from workers/taskhub-reminders/worker.js.
let _memToken = null;

async function getGoogleAccessToken(env) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (_memToken && _memToken.expiresAt > nowSec + 300) return _memToken.token;

  if (env.TOKEN_CACHE) {
    try {
      const kv = await env.TOKEN_CACHE.get("gat", "json");
      if (kv && kv.expiresAt > nowSec + 300) { _memToken = kv; return kv.token; }
    } catch (e) { console.warn("KV read error:", e.message); }
  }

  const now = nowSec;
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: env.FIREBASE_CLIENT_EMAIL, sub: env.FIREBASE_CLIENT_EMAIL,
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
    scope: "https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/datastore"
  }));
  const payload = `${header}.${claim}`;
  let raw = (env.FIREBASE_PRIVATE_KEY || "")
    .replace(/\\n/g, "\n").replace(/\\r/g, "").replace(/^['"]|['"]$/g, "");
  const pemBody = raw
    .replace(/-----BEGIN PRIVATE KEY-----/g, "").replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/").trim();
  if (!pemBody || pemBody.length < 100)
    throw new Error("FIREBASE_PRIVATE_KEY empty/too short after parsing — re-upload the secret");
  const keyBytes = Uint8Array.from(atob(pemBody), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", keyBytes.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(payload));
  const jwt = `${payload}.${b64url(sig)}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`
  });
  if (!res.ok) throw new Error(`Token exchange failed: ${await res.text()}`);
  const j = await res.json();
  const entry = { token: j.access_token, expiresAt: now + 3600 };
  _memToken = entry;
  if (env.TOKEN_CACHE) {
    try { await env.TOKEN_CACHE.put("gat", JSON.stringify(entry), { expirationTtl: 3300 }); }
    catch (e) { console.warn("KV write error:", e.message); }
  }
  return entry.token;
}

function b64url(data) {
  const b = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = ""; b.forEach(x => s += String.fromCharCode(x));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Constant-time string compare for secrets (security pass 2026-12-07): a
// plain === stops at the first differing character, which leaks how much of
// a guess was right through the response time.
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < y.length; i++) d |= (x[i] || 0) ^ y[i];
  return d === 0;
}
