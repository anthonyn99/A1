// ─────────────────────────────────────────────────────────────────────────────
// Launcher ← Links shared backend (client side).
//
// Launcher keeps NO database of its own. It reads — and writes card ORDER back
// to — the single Firestore document Veda's Links program uses:
//
//     dashboards/veda_links  →  { connections, colmap, savedAt }
//
// A "connection" is a group:  { name, color, items: [ ... ] }, where items of
// type:'link' are { type:'link', name, url }. Links also stores email / phone /
// username / info / doc items — Launcher round-trips those untouched, so a
// reorder saved from here never drops data the popup does not render.
//
// The Firebase project enforces App Check (reCAPTCHA v3), which a browser
// extension cannot satisfy, so Launcher does NOT hit Firestore directly. It goes
// through the `keychain-sync` Cloudflare Worker's /links route, whose Firebase
// service account bypasses App Check + rules. Same source of truth as the Links
// program, both directions: Links listens on this document with onSnapshot, so a
// PUT from here lands in an open Links tab within a second.
//
// This file is loaded BOTH by popup.html (as a <script>) and by background.js
// (via importScripts), so it attaches to globalThis rather than window.
// ─────────────────────────────────────────────────────────────────────────────

const LauncherDB = (() => {
  // The keychain-sync Worker's Links endpoint. Its key (the worker's LINKS_KEY
  // secret) is NOT in this file: this folder is in a public repo, so a key here
  // is a key for everyone (the old one was, until 2026-12-23). It is kept in
  // this browser's extension storage, put there from the popup or from the
  // git-ignored launcher-key.local.json below.
  const WORKER_URL = "https://keychain-sync.av1.workers.dev/links";
  const KEY_STORE = "launcher_sync_key";

  // A key can also arrive as launcher-key.local.json ({"key":"vh-..."}) in
  // this folder, written on the PC and ignored by git, so nobody has to paste
  // it. Read once per load; when it differs from the stored key it replaces it
  // (a rotated key reaches the browser the same way).
  let fileKey = null;
  async function readFileKey() {
    if (fileKey !== null) return fileKey;
    fileKey = "";
    try {
      const r = await fetch(chrome.runtime.getURL("launcher-key.local.json"), { cache: "no-store" });
      if (r.ok) { const j = await r.json(); fileKey = String((j && j.key) || "").trim(); }
    } catch (_) {}
    return fileKey;
  }
  async function getKey() {
    let stored = "";
    try { const d = await chrome.storage.local.get(KEY_STORE); stored = (d && d[KEY_STORE]) || ""; } catch (_) {}
    const f = await readFileKey();
    if (f && f !== stored) { try { await setKey(f); } catch (_) {} return f; }
    return stored;
  }
  async function setKey(k) { await chrome.storage.local.set({ [KEY_STORE]: String(k || "").trim() }); }

  // A missing or refused key is its own error, so the popup can ask for it
  // instead of saying the network is down.
  function keyError(code) { const e = new Error("Launcher key " + code); e.code = code; return e; }
  async function headers(extra) {
    const k = await getKey();
    if (!k) throw keyError("missing");
    return Object.assign({ "X-Vault-Key": k }, extra || {});
  }

  // Last good payload, so the popup paints instantly instead of showing a
  // spinner on every open, and still shows something useful when offline.
  const CACHE_KEY = "launcher_links_cache";

  function normalizeDoc(d) {
    return {
      connections: Array.isArray(d && d.connections) ? d.connections : [],
      colmap: Array.isArray(d && d.colmap) ? d.colmap : null,
      savedAt: (d && d.savedAt) || 0
    };
  }

  async function load() {
    const r = await fetch(WORKER_URL, {
      headers: await headers(),
      cache: "no-store"
    });
    if (r.status === 401) throw keyError("refused");
    if (!r.ok) throw new Error("Launcher load failed: " + r.status + " " + (await safeText(r)));
    return normalizeDoc(await r.json());
  }

  // Write back. Only ORDER changes originate here (card drag-and-drop), but the
  // whole connections array is sent because the document is written whole —
  // exactly as the Links program writes it.
  async function save(state) {
    const body = {
      connections: Array.isArray(state.connections) ? state.connections : [],
      colmap: Array.isArray(state.colmap) && state.colmap.length ? state.colmap : null
    };
    const r = await fetch(WORKER_URL, {
      method: "PUT",
      headers: await headers({ "Content-Type": "application/json" }),
      body: JSON.stringify(body)
    });
    if (r.status === 401) throw keyError("refused");
    if (!r.ok) throw new Error("Launcher save failed: " + r.status + " " + (await safeText(r)));
    return await r.json();
  }

  // Pull just the launchable link items out of a connection (group).
  function linksOf(conn) {
    return ((conn && conn.items) || [])
      .filter(it => it && it.type === "link" && it.url)
      .map(it => ({ name: it.name || it.url, url: it.url }));
  }

  async function readCache() {
    try {
      const d = await chrome.storage.local.get(CACHE_KEY);
      return d && d[CACHE_KEY] ? normalizeDoc(d[CACHE_KEY]) : null;
    } catch (_) { return null; }
  }

  async function writeCache(doc) {
    try { await chrome.storage.local.set({ [CACHE_KEY]: normalizeDoc(doc) }); } catch (_) {}
  }

  // Fetch and cache in one step; used by the popup and by the background alarm.
  async function refresh() {
    const doc = await load();
    await writeCache(doc);
    return doc;
  }

  async function safeText(r) { try { return await r.text(); } catch { return ""; } }

  return { load, save, refresh, linksOf, readCache, writeCache, getKey, setKey, CACHE_KEY, WORKER_URL };
})();

if (typeof globalThis !== "undefined") globalThis.LauncherDB = LauncherDB;
