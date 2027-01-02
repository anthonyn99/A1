// The budget ledger and provider health (D1 tables `usage`, `provider_health`).
//
// Every call to an outside service goes through spend(), which counts it and
// refuses once the service's daily cap is reached. A provider that failed
// three times in a row, or hit its cap, is skipped for SKIP_MS (state in
// provider_health.skip_until), so a dead source costs nothing while it is down.

// Daily caps per outside service (calls a day), far under each free tier.
export const CAPS = {
  finnhub: 20000,   // free: 60 a minute
  alpaca: 30000,    // free: 200 a minute
  'alpaca-boats': 3000, // overnight bars, on by default since 2026-12-07 (each chart re-reads every 2-5 min overnight); free: 200 a minute; its failure must never inhibit the main feed
  coinbase: 5000,   // crypto candles and 24-hour stats, no key (B1)
  public: 5000,
  yahoo: 5000,
  // This worker's own tries at two sites that refuse Cloudflare (2027-01-02): their own lines, so 'yahoo-crumb' and 'nasdaq'
  // say how the PC that reads them for everyone is doing (lib/macro.js noteCalls). Control does not list these two.
  'yahoo-direct': 2000,
  'nasdaq-direct': 2000,
  'alpaca-options': 4000, // option chains, about 20 calls each, at most twice a symbol a day; its failure must never inhibit the main feed
  'debrief-news': 500,
  'debrief-bing': 500,
  treasury: 500,    // official daily yield CSV; used when FRED has not published the latest rates
  'treasury-month': 500, // separate current-month file when the annual archive is unavailable
  'widget-rows': 700, // the phone widget's open route (lib/widget-rows.js): each build is about 5 calls, edge-cached 60 s
  'cnbc-chart': 4000, // the futures', dollar's and VIX's minutes while Yahoo has none (2026-12-24), edge-cached 60 s a symbol
  cnbc: 3000,       // live 2- and 10-year yields (Tradeweb, no key; 2026-12-03), edge-cached 60 s: about one call a minute at most
  sec: 2000,
  alphavantage: 20, // free: 25 a day
  tiingo: 400,      // free: 1,000 a day and 50 an hour (providers/others.js HOUR_CAP)
  groq: 90,         // free: 100 a day (its own header says so; 1,000 until late 2026)
  // Iris's other fast-lane providers (lib/ai.js); each is skipped without its key.
  openrouter: 40,   // free models: 50 a day without credits
  nvidia: 400,
  workersai: 150,   // Workers AI's free daily allowance is small
  // Iris's hearing (lib/hear.js): Groq's Whisper has its own allowance (100 a day), apart from its chat.
  'whisper-groq': 90,
  // Iris with the PC off (lib/ai-agent.js): each step of its tool loop, on top of the provider's own count, so the
  // lighter model can never use up the fast lane's day (about 8 requests of a few steps).
  'iris-agent': 30,
  'whisper-workersai': 1000,   // account 3's own allowance (workers3/quant-hear): about 4,000 short clips a day
};
export const SKIP_MS = 5 * 60_000;
export const FAILS_TO_SKIP = 3;

export const LAT_SAMPLES = 15;
/** A provider that answered well, and whose stored row already says so, has that row (and its answer-time sample) written
 *  at most once in this long (2026-12-11: each outside call wrote its health and latency rows, two of the three D1 writes
 *  per call, which neared account 2's 100,000 a day). A failure, a cap, or a change from bad to good is always written. */
export const HEALTH_EVERY_MS = 60_000;

/** The last LAT_SAMPLES answer times of each provider: { provider: [ms…] } (meta rows `lat:<provider>`). */
export async function readLatency(env) {
  const out = {};
  // A key range, not LIKE: LIKE is case-blind in SQLite, so it cannot use meta's key and read EVERY meta row, on every
  // request that loads the ledger (2026-12-11, D1 rows read on account 2).
  const rows = (await env.DB.prepare("SELECT k, v FROM meta WHERE k >= 'lat:' AND k < 'lat;'").all()).results || [];
  for (const r of rows) { try { const a = JSON.parse(r.v); if (Array.isArray(a)) out[r.k.slice(4)] = a; } catch (e) {} }
  return out;
}
export function median(xs) {
  if (!xs || !xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : Math.round((s[n / 2 - 1] + s[n / 2]) / 2);
}

export const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const capOf = (service) => CAPS[service.split(':')[0]];

/** Count `n` calls to `service` today. Resolves false (and counts nothing)
 *  when the service is at its cap, so the caller moves to the next source. `cap`: a cap Tony set (ai-agent.js). */
export async function spend(env, service, n = 1, cap = capOf(service)) {
  const d = day();
  if (cap) {
    const row = await env.DB.prepare('SELECT n FROM usage WHERE day = ? AND service = ?').bind(d, service).first();
    if (row && row.n + n > cap) return false;
  }
  await env.DB.prepare(UPSERT_USAGE).bind(d, service, n).run();
  return true;
}
const UPSERT_USAGE = 'INSERT INTO usage (day, service, n) VALUES (?, ?, ?) ON CONFLICT (day, service) DO UPDATE SET n = n + excluded.n';
/** Batch 11 E2: add counts to today's usage in one batch ({ service: n }); for callers that count in bulk. */
export async function countUsage(env, counts, now = Date.now()) {
  const q = Object.entries(counts || {}).filter(([, n]) => n > 0).map(([p, n]) => env.DB.prepare(UPSERT_USAGE).bind(day(now), p, Math.round(n)));
  if (!q.length) return;
  if (env.DB.batch) await env.DB.batch(q); else for (const s of q) await s.run();
}


/** Record how a provider just answered (one write). Three failures in a row
 *  open the skip window; an answer closes it. */
export async function noteHealth(env, provider, ok, status, latencyMs, detail, now = Date.now()) {
  await healthStmt(env, provider, ok, status, latencyMs, detail, now, ok ? 0 : 1).run();
}
/** One provider's health row after a request: its LAST answer, with `failInc`
 *  failures added to the run of failures (0 when the last answer was good). */
function healthStmt(env, provider, ok, status, latencyMs, detail, now, failInc) {
  return env.DB.prepare('INSERT INTO provider_health (provider, ok, status, latency_ms, detail, at, ok_at, fails, skip_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) '
    + 'ON CONFLICT (provider) DO UPDATE SET ok = excluded.ok, status = excluded.status, latency_ms = excluded.latency_ms, detail = excluded.detail, at = excluded.at, '
    + 'ok_at = COALESCE(excluded.ok_at, provider_health.ok_at), '
    + 'fails = CASE WHEN excluded.ok = 1 THEN 0 ELSE provider_health.fails + excluded.fails END, '
    + 'skip_until = CASE WHEN excluded.ok = 1 THEN NULL '
    + `WHEN provider_health.fails + excluded.fails >= ${FAILS_TO_SKIP} THEN excluded.at + ${SKIP_MS} ELSE provider_health.skip_until END`)
    .bind(provider, ok ? 1 : 0, status == null ? null : status, latencyMs == null ? null : Math.round(latencyMs),
      ok ? null : String(detail || '').slice(0, 200), now, ok ? now : null, ok ? 0 : failInc,
      !ok && failInc >= FAILS_TO_SKIP ? now + SKIP_MS : null);
}
/** A provider reached its cap: skip it for SKIP_MS without calling that a failure. */
function capStmt(env, provider, now) {
  return env.DB.prepare('INSERT INTO provider_health (provider, ok, status, latency_ms, detail, at, ok_at, fails, skip_until) VALUES (?, 1, NULL, NULL, ?, ?, NULL, 0, ?) '
    + 'ON CONFLICT (provider) DO UPDATE SET skip_until = excluded.skip_until, detail = excluded.detail')
    .bind(provider, 'at its daily cap', now, now + SKIP_MS);
}

/* ── counts merged across requests ───────────────────────────────────────── */
// The day's counter was the most written row on account 2: about 5,300 writes a weekday, each adding a call or two to the
// same few rows (2026-12-26). A request that has a ctx now leaves its counts here, and one write every MERGE_MS adds up
// everything this isolate counted meanwhile. Only services with a high cap: a low one is counted at once, exactly.
export const MERGE_MS = 20_000;   // inside the 30 s Cloudflare lets waitUntil run after the answer
export const MERGE_CAP = 2000;
const held = new Map();           // 'day|service' -> calls not written yet
let heldUntil = 0;                // when the request holding the timer writes them; long past = it was cut off, so the next one takes over
async function writeHeld(env) {
  if (Date.now() < heldUntil + 5000) return;   // another request's timer is on it
  heldUntil = Date.now() + MERGE_MS;
  await new Promise((r) => setTimeout(r, MERGE_MS));
  const rows = [...held]; held.clear(); heldUntil = 0;
  const q = rows.map(([k, n]) => { const i = k.indexOf('|'); return env.DB.prepare(UPSERT_USAGE).bind(k.slice(0, i), k.slice(i + 1), n); });
  if (!q.length) return;
  if (env.DB.batch) await env.DB.batch(q); else for (const s of q) await s.run();
}

/**
 * One request's view of the ledger: today's usage, every provider's health and
 * answer times read once (three reads); the writes gathered and sent together
 * at the end (`flush`, one D1 batch) with ONE row per provider touched, however
 * many calls it took (Finnhub answers one symbol a call).
 */
export class Ledger {
  static async load(env, now = Date.now()) {
    const L = new Ledger(env, now);
    const [u, h, lat] = await Promise.all([
      env.DB.prepare('SELECT service, n FROM usage WHERE day = ?').bind(day(now)).all(),
      env.DB.prepare('SELECT * FROM provider_health').all(),
      readLatency(env),
    ]);
    for (const r of (u && u.results) || []) L.used[r.service] = r.n;
    for (const [k, n] of held) if (k.startsWith(day(now) + '|')) { const p = k.slice(k.indexOf('|') + 1); L.used[p] = (L.used[p] || 0) + n; }
    for (const r of (h && h.results) || []) { L.health[r.provider] = r; L.stored[r.provider] = r; }
    L.lat = lat;
    return L;
  }
  constructor(env, now) {
    this.env = env; this.now = now; this.used = {}; this.health = {}; this.lat = {};
    this.stored = {};     // provider -> its provider_health row as read (load), for the HEALTH_EVERY_MS skip
    this.spent = {};      // provider -> calls this request
    this.last = {};       // provider -> { ok, status, latencyMs, detail, failTail }
    this.capped = new Set();
    this.caps = {};       // a service's own daily cap, where it is not in CAPS (each Gemini model's budget)
  }
  cap(provider) { return this.caps[provider] != null ? this.caps[provider] : capOf(provider); }
  /** Why `provider` may not be asked now, or '' when it may. */
  blocked(provider) {
    const h = this.health[provider];
    if (h && h.skip_until && h.skip_until > this.now) return ((h.fails || 0) >= FAILS_TO_SKIP ? 'failing' : 'at its cap') + ', skipped until ' + new Date(h.skip_until).toISOString();
    const cap = this.cap(provider);
    if (cap && (this.used[provider] || 0) >= cap) return 'at its daily cap';
    return '';
  }
  /** Count `n` calls. False when that would pass the cap (the provider is
   *  then put in the skip window, and nothing is counted). */
  spend(provider, n = 1) {
    const cap = this.cap(provider);
    if (cap && (this.used[provider] || 0) + n > cap) {
      this.health[provider] = Object.assign({ fails: 0 }, this.health[provider], { skip_until: this.now + SKIP_MS });
      this.capped.add(provider);
      return false;
    }
    this.used[provider] = (this.used[provider] || 0) + n;
    this.spent[provider] = (this.spent[provider] || 0) + n;
    return true;
  }
  note(provider, ok, status, latencyMs, detail) {
    const h = this.health[provider] || { fails: 0 };
    const fails = ok ? 0 : (h.fails || 0) + 1;
    this.health[provider] = Object.assign({}, h, { ok: ok ? 1 : 0, fails, skip_until: ok ? null : fails >= FAILS_TO_SKIP ? this.now + SKIP_MS : h.skip_until });
    const prev = this.last[provider];
    this.last[provider] = { ok, status, latencyMs, detail, failTail: ok ? 0 : ((prev && prev.failTail) || 0) + 1 };
    if (ok && Number.isFinite(latencyMs)) {
      this.lat[provider] = (this.lat[provider] || []).concat(Math.round(latencyMs)).slice(-LAT_SAMPLES);
      this.last[provider].lat = true;
    }
  }
  /** True when provider `p`'s good answer `x` needs no write: its stored row is good, not skipped and fresh. */
  quiet(p, x) {
    const h = this.stored[p];
    return !!(x.ok && !x.failTail && h && h.ok === 1 && !(h.fails > 0) && !(h.skip_until > this.now)
      && !this.capped.has(p) && Number.isFinite(h.at) && this.now - h.at < HEALTH_EVERY_MS);
  }
  /** Write what this request counted. With `ctx` (its promise goes to waitUntil), the busy services' counts wait to be
   *  merged with other requests' (writeHeld); without it everything is written now. */
  async flush(ctx) {
    const q = [], merge = !!(ctx && ctx.waitUntil);
    let kept = false;
    for (const [p, n] of Object.entries(this.spent)) {
      if (merge && this.caps[p] == null && capOf(p) >= MERGE_CAP) { const k = day(this.now) + '|' + p; held.set(k, (held.get(k) || 0) + n); kept = true; }
      else q.push(this.env.DB.prepare(UPSERT_USAGE).bind(day(this.now), p, n));
    }
    for (const [p, x] of Object.entries(this.last)) {
      if (this.quiet(p, x)) continue;
      q.push(healthStmt(this.env, p, x.ok, x.status, x.latencyMs, x.detail, this.now, x.failTail));
      if (x.lat) {
        q.push(this.env.DB.prepare('INSERT INTO meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at')
          .bind('lat:' + p, JSON.stringify(this.lat[p]), this.now));
      }
    }
    for (const p of this.capped) if (!this.last[p]) q.push(capStmt(this.env, p, this.now));
    this.spent = {}; this.last = {}; this.capped.clear();
    const write = async () => {
      if (!q.length) return;
      if (this.env.DB.batch) await this.env.DB.batch(q);
      else for (const s of q) await s.run();
    };
    await Promise.all([write(), kept ? writeHeld(this.env) : null]);
  }
}
