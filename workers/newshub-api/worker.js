// ============================================================================
// newshub-api  — Cloudflare Worker
//
// Routes:
//   GET /health         → status check
//   GET /news           → events (cached, 5min TTL)
//   GET /news?fresh=1   → force refresh, bypass cache
//
// Bindings (set via wrangler secret put / Cloudflare dashboard):
//   GEMINI_KEY, FINNHUB_KEY, MARKETAUX_KEY, STOCKDATA_KEY, ALPHAVANTAGE_KEY
//   POLYGON_KEY, TIINGO_KEY, NVIDIA_API_KEY
//   NEWSHUB_CACHE (KV namespace)
// ============================================================================

// ── Canonical default watchlist ───────────────────────────────────────────
// MUST stay in sync with the client's TB_WATCHLIST (tradehub.html:938). When the
// client requests this exact set (the un-customized default), the worker uses
// the shared 'events:v1' cache key, so the cron pre-warm is actually consumed
// instead of being orphaned under a per-list key the client never reads.
// Order-independent set equality is what matters (see wlHash / isCustom), so this
// array must contain the SAME MEMBERS as the client list — kept identical below.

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
const WATCHLIST = ['DRAM','SNDK','MU','INTC','WDC','AMD','CRWD','BE','GOOGL','PLTR','NVDA','MRVL','CRDO','TSLA','SPCX','AAPL','MSFT','NET','SCCO','ERO','WMT','AMZN','BABA'];

// Sector inference table (mirrors client TB_TICKER_SECTORS). Unknown → 'Diversified'
// so news still surfaces for tickers not listed here.
const SECTOR_LOOKUP = {
  SNDK:'Storage', MU:'Semiconductor/Memory', WDC:'Storage', INTC:'Semiconductor',
  AMD:'Semiconductor', CRDO:'Semiconductor', MRVL:'AI/Semiconductor', DRAM:'Semiconductor/Memory',
  SKHY:'Semiconductor/Memory', // SK Hynix ADR — Nasdaq-listed Jul 2026 (HBM/DRAM/NAND leader)
  LMT:'Defense', CRWD:'Cybersecurity', NET:'Cybersecurity', BE:'Clean Energy',
  GOOGL:'Tech/Mega-Cap', AAPL:'Tech/Mega-Cap', MSFT:'Tech/Mega-Cap',
  PLTR:'AI/Software', NVDA:'AI/Semiconductor', TSLA:'EV/Auto', SPCX:'Space/SPAC',
  SCCO:'Copper/Mining', ERO:'Copper/Mining', WMT:'Retail', AMZN:'Tech/Retail',
  BABA:'China/Tech', LMND:'InsurTech', EXPE:'Travel', NVS:'Pharma', MS:'Financials',
  XOM:'Energy', CVX:'Energy', VLO:'Refining', CNQ:'Energy',
  COF:'Financials', FCX:'Copper/Mining', MMM:'Industrials', SMH:'Semiconductor',
  VMC:'Materials/Construction',
};
// Runtime overlay: AI-derived sectors hydrated from KV (meta:TICKER) for tickers
// not in the static table above. Merged via hydrateMeta() before each build so
// inferSector() and the Gemini prompt see real sectors for newly-added tickers.
const SECTOR_DERIVED = {};
function inferSector(t){ return SECTOR_LOOKUP[t] || SECTOR_DERIVED[t] || 'Diversified'; }

// Company-name aliases so headline matching catches articles that name the
// company but not the ticker. Extend freely — unknown tickers match on symbol.
// Aliases include: company names, key CEOs/execs, major products, and sub-brands.
// More aliases = more legitimate headlines caught when ticker symbol isn't in headline.
const ALIASES = {
  DRAM:['dram'],
  SKHY:['sk hynix','hynix','sk hynix inc','skhynix'],
  SNDK:['sandisk'],
  MU:['micron','sanjay mehrotra','hbm3','hbm4'],
  INTC:['intel','pat gelsinger','lip-bu tan','gaudi','foundry','18a'],
  WDC:['western digital'],
  AMD:['advanced micro','lisa su','epyc','ryzen','instinct','mi300','mi325','mi350','rocm'],
  CRWD:['crowdstrike','falcon platform','george kurtz'],
  BE:['bloom energy','kr sridhar','fuel cell'],
  LMT:['lockheed','lockheed martin','f-35','jim taiclet','sikorsky','skunk works'],
  GOOGL:['google','alphabet','sundar pichai','youtube','waymo','deepmind','gemini model','android','pixel','google cloud','search ads'],
  PLTR:['palantir','alex karp','foundry platform','gotham','aip'],
  NVDA:['nvidia','jensen huang','blackwell','h100','h200','b100','b200','gb200','gb300','rubin','cuda','dgx','grace hopper','hopper gpu'],
  CRDO:['credo','credo technology','seet','active electrical cable'],
  TSLA:['tesla','elon musk','cybertruck','model y','model 3','model s','model x','robotaxi','cybercab','fsd','full self-driving','optimus','dojo','gigafactory','semi truck'],
  SPCX:['spacex','starship','starlink','falcon 9','dragon capsule'],
  AAPL:['apple','tim cook','iphone','ipad','macbook','vision pro','app store','apple silicon','m4 chip','apple intelligence','aapl'],
  MSFT:['microsoft','satya nadella','azure','copilot','xbox','activision','openai partnership','dynamics 365'],
  NET:['cloudflare','matthew prince','workers ai','r2 storage','warp client'],
  SCCO:['southern copper','grupo mexico','buenavista'],
  ERO:['ero copper','caraiba','tucuma','xavantina'],
  WMT:['walmart','doug mcmillon','sam\'s club','walmart+','flipkart'],
  AMZN:['amazon','aws','bezos','andy jassy','prime day','rufus','bedrock','anthropic deal','kuiper','whole foods','twitch'],
  BABA:['alibaba','jack ma','daniel zhang','eddie wu','taobao','tmall','aliexpress','alicloud','ant group','cainiao'],
  MRVL:['marvell'],
  LMND:['lemonade','daniel schreiber','shai wininger'],
  EXPE:['expedia','vrbo','hotels.com','trivago','ariane gorin'],
  NVS:['novartis','vas narasimhan','kisqali','entresto','pluvicto','cosentyx'],
  MS:['morgan stanley','ted pick','james gorman','wealth management'],
  XOM:['exxon','exxonmobil','darren woods','permian basin','pioneer natural'],
  CVX:['chevron','mike wirth','hess corp','tengizchevroil'],
  VLO:['valero','valero energy','lane riggs','crack spread'],
  CNQ:['canadian natural','canadian natural resources','tim mckay','oil sands'],
  COF:['capital one','richard fairbank','discover financial','venture x'],
  FCX:['freeport','freeport-mcmoran','freeport mcmoran','grasberg','kathleen quirk'],
  MMM:['3m','3m company','william brown','post-it','scotch tape','solventum'],
  SMH:['vaneck semiconductor','semiconductor etf','soxx','philadelphia semiconductor','sox index'],
  VMC:['vulcan materials','vulcan','aggregates','crushed stone','tom hill'],
};
// AI-derived aliases (from KV meta:TICKER) merged in at build time by hydrateMeta().
const ALIASES_DERIVED = {};
function aliasesFor(t){ return ALIASES[t] || ALIASES_DERIVED[t] || []; }

// The company behind each symbol, for the AI prompt. The prompt used to give the
// model bare symbols and sectors ("NET=Cybersecurity"), so a Netflix story (no
// Netflix on the watchlist) came back tagged NET, bullish, on 2026-12-12: the
// model read the letters, not the company. Naming the company stops that.
const COMPANY_NAMES = {
  DRAM:'Roundhill Memory ETF', SKHY:'SK Hynix', SNDK:'Sandisk', MU:'Micron', INTC:'Intel',
  WDC:'Western Digital', AMD:'Advanced Micro Devices', CRWD:'CrowdStrike', BE:'Bloom Energy',
  LMT:'Lockheed Martin', GOOGL:'Alphabet (Google)', PLTR:'Palantir', NVDA:'Nvidia',
  CRDO:'Credo Technology', TSLA:'Tesla', SPCX:'SpaceX', AAPL:'Apple', MSFT:'Microsoft',
  NET:'Cloudflare', SCCO:'Southern Copper', ERO:'Ero Copper', WMT:'Walmart', AMZN:'Amazon',
  BABA:'Alibaba', MRVL:'Marvell', LMND:'Lemonade', EXPE:'Expedia', NVS:'Novartis',
  MS:'Morgan Stanley', XOM:'ExxonMobil', CVX:'Chevron', VLO:'Valero', CNQ:'Canadian Natural Resources',
  COF:'Capital One', FCX:'Freeport-McMoRan', MMM:'3M', SMH:'VanEck Semiconductor ETF',
  VMC:'Vulcan Materials',
};
// AI-derived names (from KV meta:TICKER) merged in at build time by hydrateMeta().
const NAMES_DERIVED = {};
function companyName(t){ return COMPANY_NAMES[t] || NAMES_DERIVED[t] || ''; }

// True when the text never names this ticker's company but does carry another
// proper noun that starts with the symbol: "Netflix" for NET, "Amdocs" for AMD,
// "Intchain" for INTC. That is a look-alike, not the company, so the AI's guess
// is dropped. The ticker's own names ("Googleplex" for GOOGL) never count.
function tickerLookalike(sym, text){
  sym = String(sym||'').toUpperCase();
  if (!sym || !text || sym.length < 2 || !/^[A-Z]+$/.test(sym)) return false;
  const own = [...aliasesFor(sym), companyName(sym)].map(a => String(a||'').toLowerCase().split(/[\s(]/)[0]).filter(Boolean);
  const re = new RegExp('\\b' + sym + '[A-Za-z]+', 'gi');
  let m;
  while ((m = re.exec(text))){
    const w = m[0];
    if (w[0] !== w[0].toUpperCase()) continue;          // "network", "multiple": plain words
    const lo = w.toLowerCase();
    if (own.some(a => lo.startsWith(a) || a.startsWith(lo))) continue;
    return true;
  }
  return false;
}

// ── Industry / supply-chain THEME attribution ──────────────────────────────
// isRelevant() only catches articles that name a ticker or its company alias.
// But the BIGGEST moves often come from news that names NONE of our companies:
// a rival's capex cut, an industry supply glut, a commodity swing, an export
// control. "SK Hynix slows memory expansion" / "Korea memory output cut" tanks
// SNDK/MU/WDC without naming any of them — so the old filter dropped it.
//
// THEMES bridges that gap. If an article hits a theme's keywords it is
// attributed to every watchlist ticker that theme affects. Clustering then
// folds the multi-attribution into one event and the AI scores its impact.
// Keep keywords SPECIFIC (industry/supply/pricing/policy terms) so we widen
// coverage of real sector news without dragging in generic noise.
const THEMES = [
  // Memory / NAND / DRAM / HBM supply + pricing (SKHY, SNDK, MU, WDC)
  { tickers:['SKHY','SNDK','MU','WDC'], kw:[
    /\bsk[\s-]?hynix\b/, /\bhynix\b/, /\bkioxia\b/, /\bymtc\b/, /\bmicron\b/,
    /\bnand\b/, /\bdram\b/, /\bhbm\d?e?\b/, /\bflash memory\b/, /\bnand flash\b/,
    /\bmemory (chip|chips|price|prices|pricing|market|glut|shortage|demand|supply|capex|expansion|output|production|oversupply|undersupply)\b/,
    /\bchip (glut|oversupply|shortage)\b/, /\bssd (price|pricing|shortage)\b/,
    /\bsamsung (electronics|memory|semiconductor|semiconductors|chip|chips)\b/,
  ] },
  // HBM / advanced-packaging — the AI-accelerator memory bottleneck. The memory
  // theme above maps HBM news to the memory MAKERS (SNDK/MU/WDC); this maps the
  // SAME supply signal through to the accelerator / interconnect names, so
  // "SK Hynix qualifies HBM4 at Nvidia" or a CoWoS capacity crunch reads through
  // to NVDA/AMD/MRVL/CRDO instead of only tagging the memory suppliers.
  { tickers:['NVDA','AMD','MRVL','CRDO'], kw:[
    /\bhbm\d?e?\b/, /\bhigh[- ]bandwidth memory\b/, /\bcowos\b/,
    /\badvanced packaging\b/, /\bchip[- ]on[- ]wafer\b/,
  ] },
  // Broad semiconductor supply / equipment / trade policy (semis on the list).
  // SMH is the VanEck semis ETF — broad semi news moves it directly.
  { tickers:['SKHY','INTC','AMD','NVDA','CRDO','MU','MRVL','SMH'], kw:[
    /\btsmc\b/, /\btaiwan semiconductor\b/, /\basml\b/, /\bapplied materials\b/,
    /\bchip (export|exports|tariff|tariffs|ban|bans|curb|curbs|control|controls)\b/,
    /\bsemiconductor (tariff|tariffs|export|exports|subsid|shortage|glut)\b/,
    /\bchips act\b/, /\beuv\b/, /\bwafer (fab|price|prices|shortage)\b/,
    /\bfoundry (capacity|price|prices|demand|utilization)\b/, /\bsemiconductor index\b/,
  ] },
  // Copper / industrial metals (SCCO, ERO, FCX)
  { tickers:['SCCO','ERO','FCX'], kw:[
    /\bcopper (price|prices|demand|supply|market|futures|inventories|smelter|smelting|output)\b/,
    /\blme copper\b/, /\bcodelco\b/, /\bfreeport\b/, /\bcomex copper\b/,
  ] },
  // Crude / refining (XOM, CVX, VLO, CNQ)
  { tickers:['XOM','CVX','VLO','CNQ'], kw:[
    /\bopec\b/, /\bopec\+/, /\bcrude oil\b/, /\bbrent crude\b/, /\bwti crude\b/,
    /\boil price\b/, /\boil prices\b/, /\brefining margin\b/, /\bcrack spread\b/,
    /\b(oil|crude) (output|supply|production) cut\b/,
  ] },
  // Defense spending (LMT)
  { tickers:['LMT'], kw:[
    /\bpentagon budget\b/, /\bdefense (budget|spending|appropriation|appropriations)\b/,
    /\bndaa\b/, /\bdefense contract\b/, /\bmissile (order|deal|defense)\b/,
  ] },
];
// AI-derived per-ticker theme keywords (compiled regexes), hydrated from KV
// meta:TICKER by hydrateMeta(). Mirrors the static THEMES above but keyed by a
// single ticker, so a newly-added ticker gets industry/supply-chain read-through
// (a rival's capex, a commodity swing, a policy shift) with no hardcoding.
const THEME_KW_DERIVED = {};
// Turn an AI keyword phrase into a safe whole-phrase regex. Rejects too-short /
// too-long / un-compilable strings so noise keywords can't broaden everything.
function kwToRegex(s){
  s = String(s||'').toLowerCase().trim();
  if (s.length < 3 || s.length > 60) return null;
  const esc = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try { return new RegExp('\\b' + esc + '\\b'); } catch(e){ return null; }
}
// Return the set of watchlist tickers an article maps to via theme keywords.
function themeTickers(text, wl){
  if (!text) return [];
  const lo = text.toLowerCase();
  const hits = new Set();
  for (const th of THEMES){
    if (th.kw.some(re => re.test(lo))){
      for (const t of th.tickers) if (wl.includes(t)) hits.add(t);
    }
  }
  // AI-derived per-ticker themes — only for tickers in this watchlist.
  for (const t of wl){
    if (hits.has(t)) continue;
    const res = THEME_KW_DERIVED[t];
    if (res && res.some(re => re.test(lo))) hits.add(t);
  }
  return [...hits];
}
// Broaden a fetched batch: for each article, emit extra copies tagged to any
// theme-linked watchlist ticker it didn't already carry. Marked theme:true so
// clustering/finalize can give sector news a NONE-reject safety net.
function broadenByTheme(articles, wl){
  const extra = [];
  for (const a of articles){
    const tix = themeTickers((a.headline||'') + ' ' + (a.summary||''), wl);
    for (const t of tix){
      if (t === a.ticker) continue;
      extra.push({ ...a, ticker:t, theme:true });
    }
  }
  return extra;
}

// ── Dynamic watchlist support ─────────────────────────────────────────────
// On-demand /news may pass ?tickers=A,B,C — the whole pipeline runs against the
// caller's list. A request whose list equals WATCHLIST (order-independent) is
// treated as the default so it shares the cron cache.
//
// Sanitize an incoming ?tickers= list → uppercase, A-Z0-9./- only, deduped, capped.
function parseTickers(raw){
  if (raw === '') return [];
  if (!raw) return null;
  const out = [];
  const seen = new Set();
  for (let t of raw.split(',')){
    t = t.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g,'');
    if (t && t.length <= 6 && !seen.has(t)){ seen.add(t); out.push(t); }
  }
  return out.length ? out.slice(0, 40) : null;
}
// Build a sector map for an arbitrary watchlist.
function sectorsFor(wl){
  const m = {};
  for (const t of wl) m[t] = inferSector(t);
  return m;
}
// Stable cache-key suffix for a given watchlist (order-independent).
function wlHash(wl){
  return [...wl].sort().join(',');
}
// Default sector map, computed once from the canonical watchlist.
const SECTORS = sectorsFor(WATCHLIST);

// ── AI sector auto-derivation ──────────────────────────────────────────────
// Any ticker NOT in the static SECTOR_LOOKUP gets classified by Gemini ONCE,
// then cached in KV (meta:TICKER, 30d). This is what lets a freshly-added ticker
// flow through the WHOLE system — UI chip, News sector filter + Gemini prompt,
// alias matching — without anyone hardcoding it. The Control tab calls
// GET /sectors on add; the news pipeline calls hydrateMeta() to overlay the
// cached results before building.
const META_TTL = 30 * 24 * 3600;          // 30 days — sector/company identity is stable
const SECTOR_VOCAB = [
  'Semiconductor','AI/Semiconductor','Semiconductor/Memory','Storage','AI/Software',
  'Tech/Mega-Cap','Tech/Retail','Cybersecurity','Clean Energy','EV/Auto','Space/SPAC',
  'Copper/Mining','Materials/Construction','Industrials','Energy','Refining','Retail',
  'Financials','InsurTech','China/Tech','Pharma','Travel','Defense','Diversified',
];
// Ask Gemini to classify a batch of unknown tickers.
// Returns { TICKER:{sector,name,aliases[],themeKw[]} }.
async function aiClassifyTickers(tickers, env){
  if (!tickers.length || !env.GEMINI_KEY) return {};
  const prompt = `You are a stock-market reference engine. For each US-listed ticker below, return its GICS-style sector label, official company/fund name, search aliases, and industry "theme" keywords.
Tickers: ${tickers.join(', ')}
Pick the "sector" from this controlled vocabulary when one fits; otherwise return a concise 1-2 word sector of your own:
${SECTOR_VOCAB.join(', ')}
"aliases": 3-7 lowercase strings a news headline might use instead of the ticker — company short name, CEO last name, flagship product/brand, common nicknames. No generic words.
"themeKw": 4-8 lowercase industry/supply-chain phrases that MOVE THIS STOCK even when the company is NOT named — e.g. a key commodity ("copper prices"), a rival/supplier ("tsmc"), an end-market or policy term ("data center capex", "auto tariffs"), a pricing/supply term ("memory glut"). Be SPECIFIC — these are matched as whole phrases in news text, so generic words like "market" or "stock" cause false positives and must be avoided. For a sector ETF, use the broad terms that move the whole sector.
If a ticker is an ETF, set sector to the sector it tracks (e.g. a semiconductor ETF -> "Semiconductor").
Return ONLY a JSON array; each element: {"ticker","sector","name","aliases","themeKw"}.`;
  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 2048,
      responseMimeType: 'application/json',
      responseSchema: { type:'ARRAY', items:{ type:'OBJECT', properties:{
        ticker:{type:'STRING'}, sector:{type:'STRING'}, name:{type:'STRING'},
        aliases:{ type:'ARRAY', items:{type:'STRING'} },
        themeKw:{ type:'ARRAY', items:{type:'STRING'} },
      }, required:['ticker','sector'] } },
      thinkingConfig: { thinkingBudget: 0 },
    },
  });
  const clean = arr => Array.isArray(arr)
    ? arr.map(a=>String(a).toLowerCase().trim()).filter(a=>a&&a.length>=3&&a.length<=40).slice(0,8)
    : [];
  const out = {};
  for (const model of ['gemini-2.5-flash-lite','gemini-2.5-flash','gemini-3.1-flash-lite']){   // 2.0-flash retired (404)
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_KEY}`,
        { method:'POST', headers:{'Content-Type':'application/json'}, body });
      if (!r.ok) continue;
      const j = await r.json();
      let text = j.candidates?.[0]?.content?.parts?.[0]?.text || '';
      text = text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```\s*$/,'').trim();
      const arr = JSON.parse(text);
      if (!Array.isArray(arr)) continue;
      for (const e of arr){
        const t = (e.ticker||'').toUpperCase().trim();
        if (!t || !e.sector) continue;
        out[t] = {
          sector: String(e.sector).slice(0,40),
          name: String(e.name||'').slice(0,80),
          aliases: clean(e.aliases).slice(0,7),
          themeKw: clean(e.themeKw),
        };
      }
      if (Object.keys(out).length) return out;
    } catch(e){ /* try next model */ }
  }
  return out;
}
// Resolve sector/meta for a list of tickers: static table → KV cache → AI (cached).
// Returns { TICKER:{sector,name,aliases} } for everything resolvable. Tickers that
// stay unresolved (AI down) simply fall back to 'Diversified' downstream.
async function resolveMeta(tickers, env){
  const result = {};
  const missing = [];
  for (const t of tickers){
    if (SECTOR_LOOKUP[t]){ result[t] = { sector: SECTOR_LOOKUP[t], name:'', aliases: ALIASES[t]||[] }; continue; }
    let cached = null;
    try { cached = await env.NEWSHUB_CACHE.get('meta:'+t, 'json'); } catch(e){}
    if (cached && cached.sector){ result[t] = cached; continue; }
    missing.push(t);
  }
  if (missing.length){
    const ai = await aiClassifyTickers(missing, env);
    for (const t of missing){
      const m = ai[t];
      if (m && m.sector){
        result[t] = m;
        try { await env.NEWSHUB_CACHE.put('meta:'+t, JSON.stringify(m), { expirationTtl: META_TTL }); } catch(e){}
      }
    }
  }
  return result;
}
// Overlay cached/derived sectors + aliases into the runtime maps so inferSector(),
// the Gemini prompt, and isRelevant() all see real values for added tickers.
// Read-only against KV (NO AI calls) — keeps the build hot path cheap; the AI
// classification happens up front via the /sectors endpoint when a ticker is added.
async function hydrateMeta(wl, env){
  for (const t of wl){
    if (SECTOR_LOOKUP[t]) continue;
    if (SECTOR_DERIVED[t]) continue;            // already hydrated this isolate
    let cached = null;
    try { cached = await env.NEWSHUB_CACHE.get('meta:'+t, 'json'); } catch(e){}
    if (cached && cached.sector){
      SECTOR_DERIVED[t] = cached.sector;
      if (Array.isArray(cached.aliases) && cached.aliases.length) ALIASES_DERIVED[t] = cached.aliases;
      if (cached.name) NAMES_DERIVED[t] = String(cached.name).slice(0, 80);
      if (Array.isArray(cached.themeKw) && cached.themeKw.length){
        const res = cached.themeKw.map(kwToRegex).filter(Boolean);
        if (res.length) THEME_KW_DERIVED[t] = res;
      }
    }
  }
}
// Hydrate then build the sector map — use in build entry points so custom lists
// with newly-added tickers get their real (AI-derived) sectors, not 'Diversified'.
async function sectorsForLive(wl, env){
  await hydrateMeta(wl, env);
  return sectorsFor(wl);
}

const HOURS = 72;   // news lookback = 3 days.
// Fallback chain: tries in order. If one returns 429 (quota), worker skips to next.
// Quota-exhaustion state lives in KV for 1 hour so we don't waste retries.
// Unified AI fallback chain — tried in order, first available wins.
// Gemini uses Google's API; NIM entries use NVIDIA's OpenAI-compatible endpoint.
// Format: { provider: 'gemini'|'nim', model: '...' }
// ── AI fallback chain — tried in order, strongest-RELIABLE first ────────────
// The first pass throws EVERY batch at avail[0], so the primary MUST return full
// 8-event batches fast. gemini-3.5-flash is the flagship but a THINKING model:
// even at thinkingLevel:low it spends ~10s+ and its thinking tokens eat the output
// budget → it returns EMPTY on this rapid structured-batch task (verified via
// /test-ai: 0/8 in 10.4s, vs 3.1-flash-lite 8/8 in 4s, 2.5-flash 8/8 in 5s). So it
// is DEMOTED to a late gemini fallback; the fast, high-throughput models lead. Only
// when a model is genuinely quota-exhausted (429) do we drop to the next.
const AI_CHAIN = [
  { provider:'gemini', model:'gemini-3.1-flash-lite' },       // PRIMARY: newest-gen Flash, full 8-event batches in ~4s, HIGHEST free daily quota — carries the load
  { provider:'gemini', model:'gemini-2.5-flash' },            // proven full Flash — strong, ~5s/batch
  { provider:'gemini', model:'gemini-2.5-flash-lite' },       // high-RPD lite fallback
  { provider:'gemini', model:'gemini-3.5-flash' },            // flagship but slow/thinky here → LAST-RESORT gemini (given extra output budget in geminiBody so it's usable when reached)
  // No NIM entries: NVIDIA retired every llama/mixtral model this chain used
  // (410 Gone since 2026-08-26), and each dead try still spent one of the build's
  // 50 subrequests. The only live NIM model that passes /test-ai at n=8
  // (openai/gpt-oss-20b, checked 2026-10-23) takes ~59s a batch, far past
  // AI_CALL_TIMEOUT. Re-check with /nim-scan + /test-ai?provider=nim before adding one.
];
// Keep these for /health display
const GEMINI_CHAIN = AI_CHAIN.filter(e=>e.provider==='gemini').map(e=>e.model);
const NIM_CHAIN    = AI_CHAIN.filter(e=>e.provider==='nim').map(e=>e.model);
const QUOTA_COOLDOWN = 3600; // 1h before retrying a model that hit 429
// Google Search grounding (the calendar's macro and earnings searches) has its own, much smaller free
// quota. A 429 there says nothing about the model's plain quota, so it blocks only the grounded calls
// (2026-12-10: one calendar build's grounding 429s blocked all four models for an hour, and the 6:48
// AM News Summary found nothing to run). A plain daily block still stops the grounded calls too.
const groundBlockKey = (model) => 'quota_block:ground:' + model;
async function groundBlocked(env, model){
  const [plain, ground] = await Promise.all([
    env.NEWSHUB_CACHE.get('quota_block:'+model).catch(()=>null),
    env.NEWSHUB_CACHE.get(groundBlockKey(model)).catch(()=>null),
  ]);
  return !!(plain || ground);
}
// How long build diagnostics (stage:aistats / stage:lasterror) live. These used to
// expire after 30 min, which made them useless for the failure that matters most:
// the 6am cron build. By the time anyone opens TradeHub and notices the feed is
// stale, the only two keys that say WHY the AI phase failed are long gone. Matches
// the cron:lastrun / cron:lastnews retention so /_stage-debug tells one whole story.
const DIAG_TTL = 7*86400;
const BATCH_SIZE = 8;        // 8 events/batch — best balance: model returns most
                             // of them, and 5 batches finish fast in one wave.
const MAX_EVENTS = 56;       // 7 batches of 8. Raised from 40 once the strong-
                             // primary-first AI pass made batches reliable (each
                             // first-pass call returns its full batch), so more
                             // events get analyzed without extra salvage churn.
const PER_TICKER_CAP = 6;    // max events per ticker in the top-N, so one noisy
                             // ticker (e.g. AMZN) can't crowd out the rest of the
                             // watchlist — every ticker/sector gets its top news.
                             // 6 (was 4) keeps more depth on a heavy-news ticker
                             // (earnings day) while breadth fill still runs after.
// How many requests the per-ticker phase may cost the BUILD's own invocation.
// Normally the /_fetch helpers do that work in invocations of their own and this is
// barely touched; it is the ceiling for the Finnhub-only fallback when they fail.
// 27, not 34: fetch and AI share ONE invocation (staging is off), so this cap is
// really "how much of Cloudflare's 50 may the fetch phase take". 27 per-ticker +
// FETCH_WIRE_SUBREQUESTS leaves the AI phase its floor (see aiSubBudgetFor) with
// margin to spare. At 34 a full-length watchlist put fetch+AI at 57 and the build
// was hard-killed before writing anything — the exact failure the staged
// orchestrator was built for, still latent after staging was disabled.
const FINNHUB_PER_TICKER_CAP = 27;
// The non-per-ticker wires in a rich build, 1 subrequest each: Marketaux,
// StockData, AlphaVantage, Finnhub general, TickerTick bulk, SEC EDGAR, entity
// news. Tiingo is disabled. Counted so the AI budget can be derived rather than
// guessed.
const FETCH_WIRE_SUBREQUESTS = 7;
const AI_CALL_TIMEOUT = 12000; // ms — MUST be < AI_PHASE_BUDGET_MS. A single call
                               // hanging near a 35s timeout blew the 20s phase
                               // budget (deadline only stops NEW calls, not
                               // in-flight ones) → most batches left raw → false
                               // degraded. 12s kills a stuck call early so the
                               // batch can salvage/fallback within budget.
                             // headroom without letting a slow model stall the build.
const AI_CONCURRENCY = 12;   // fire all ~10 small batches in one parallel wave
                             // now bounded by AI_PHASE_BUDGET_MS, so 4-wide parallel
                             // helps the whole build finish inside the Worker budget.
const CACHE_TTL = 21600;     // 6 hours — pre-warm cache survives between cron runs, so regular Refresh = free cache hit (no quota / rate-token burn)
// How long a Force fresh request will hold its response open waiting for its own
// build (see the /news dispatch). A rich build measures ~47s end to end, so this
// covers the normal case with margin; past it the client falls back to polling.
const FRESH_WAIT_MS = 60000;
// Hard wall-clock budget for the AI phase of a build. Cloudflare Workers have a
// limited CPU/duration budget; under a Gemini 503 storm, per-batch retries can
// pile up and run the whole build past the limit → the build is killed and only
// raw gets cached. We stop launching NEW retries/calls once this elapses and
// just accept whatever finished, so a partial-but-analyzed result still caches.
const AI_PHASE_BUDGET_MS = 25000; // one ~12s wave + one ~12s salvage wave
                                  // runs in a background waitUntil with a limited
                                  // wall-clock; a 45s budget meant the build got
                                  // killed before writing cache (→ stuck "Building").
                                  // 20s + ~10s fetch fits comfortably.

// Set at the start of each build's AI phase. callGemini/callNIM stop launching
// NEW retry attempts once Date.now() passes this, so a 503 storm can't run the
// build past the Worker budget. 0 = no deadline (e.g. /ai-test single calls).
let _aiDeadline = 0;
function aiBudgetLeft(){ return _aiDeadline === 0 || Date.now() < _aiDeadline; }

// HARD subrequest budget for the AI phase. Cloudflare caps each invocation at 50
// subrequests TOTAL. The fetch phase is now in separate staged invocations, so
// the AI invocation starts fresh — but a 503/RPM retry storm across ~9 batches
// can still pile up past 50 HTTP calls and get the build KILLED (→ no cache → the
// "AI quota exhausted / RAW" symptom). We count every AI HTTP call and stop
// launching new ones past this ceiling; any unanalyzed batches fall back to raw
// individually. Ceiling < 50 leaves headroom for KV + the next-stage kick.
let _aiSubrequests = 0;
// Total AI HTTP calls one build may make. Sized against the fetch phase, which
// shares this invocation (staging is off — see fitsOneInvocation) and spends
// roughly watchlist-length + 7 of Cloudflare's 50: ~31 on the default 23-ticker
// rich build, leaving ~19. 16 puts the whole build near 47, safely under the cap.
//
// This was 12, and that is what filled the 2026-08-21 06:00 build with RAW cards.
// The first pass is 7 batches = 7 calls, but free-tier RPM 429s made callGemini
// retry, and the pass spent all 12 — so the OMISSION-RETRY pass below, which is
// gated on aiCallBudgetLeft() and is the ONLY thing that re-asks events a model
// silently skipped, never fired at all. 16 of 52 events ended with no verdict and
// fell through to raw, on a morning when every model was healthy and 7/7 batches
// "succeeded" (stage:aistats: batches 7, failed 0, subrequestsUsed 12,
// enrichedAI 36, rawFallback 16). Nothing was quota-exhausted.
const AI_SUBREQUEST_CEILING = 16;
// ...of which this many are RESERVED for the omission-retry pass. Raising the
// ceiling alone does NOT fix the above: a retry storm expands to fill whatever it
// is given, and the pass that actually rescues dropped events runs last. So the
// first pass and its salvage rounds may only spend budget - RESERVE; the reserve
// is unlocked for the omission pass, which is where raw cards are won back.
const AI_OMISSION_RESERVE = 5;
// The least the AI phase can work with: one call per batch for a full-size first
// pass, plus the reserve. Below this the phase is structurally broken, not merely
// tight — some batch never gets asked at all.
const AI_SUBREQUEST_FLOOR = Math.ceil(MAX_EVENTS / BATCH_SIZE) + AI_OMISSION_RESERVE;
// Cloudflare's hard limit is 50 per invocation; build to 46 and keep 4 for the
// odd extra KV/self call so we are never deciding this at the edge.
const BUILD_SUBREQUEST_CAP = 46;
// Derived per build rather than hardcoded. A hardcoded budget is only ever right
// for one watchlist length — at 34 tickers the old constants summed to 57 and the
// invocation was killed outright — so take what the fetch phase will actually
// need and give the AI the rest, clamped to a workable range.
// `spent` is what the fetch phase really used, when the caller knows it.
function aiSubBudgetFor(wl, spent){
  const fetchEst = spent || Math.min((wl||[]).length, FINNHUB_PER_TICKER_CAP) + FETCH_WIRE_SUBREQUESTS;
  return Math.max(AI_SUBREQUEST_FLOOR, Math.min(AI_SUBREQUEST_CEILING, BUILD_SUBREQUEST_CAP - fetchEst));
}
let _aiSubBudget = AI_SUBREQUEST_CEILING;
// Flipped on for the duration of the omission-retry pass so it — and only it —
// may dip into the reserve. Same module-level-flag pattern as _aiDeadline.
let _aiUseReserve = false;
function aiCallBudgetLeft(){
  return _aiSubrequests < (_aiSubBudget - (_aiUseReserve ? 0 : AI_OMISSION_RESERVE));
}
function countAICall(){ _aiSubrequests++; }

// ─── Per-API daily budgets ────────────────────────────────────────────────
// Free tier daily caps. We track usage in KV and stop calling an API before
// it 429s, so quotas last all day. Reserve headroom (cap below true limit).
const API_BUDGETS = {
  marketaux:    { limit: 90,  key: 'budget:marketaux' },   // true 100/day
  stockdata:    { limit: 90,  key: 'budget:stockdata' },   // true 100/day
  alphavantage: { limit: 22,  key: 'budget:alphavantage' },// true 25/day
  finnhub:      { limit: 9999,key: 'budget:finnhub' },     // 60/min, effectively unlimited daily
  polygon:      { limit: 9999,key: 'budget:polygon' },     // 5/min free tier; per-ticker, no hard daily cap we track
  tiingo:       { limit: 45,  key: 'budget:tiingo' },      // ~50/hour free tier — one multi-symbol call per build
};

function budgetDayKey(api){
  return API_BUDGETS[api].key + ':' + new Date().toISOString().slice(0,10);
}
async function getBudgetUsed(env, api){
  try { return parseInt(await env.NEWSHUB_CACHE.get(budgetDayKey(api)) || '0', 10); }
  catch(e){ return 0; }
}
async function bumpBudget(env, api, n){
  n = n || 1;
  const k = budgetDayKey(api);
  const used = await getBudgetUsed(env, api) + n;
  const now = new Date();
  const secsToMidnight = 86400 - (now.getUTCHours()*3600 + now.getUTCMinutes()*60 + now.getUTCSeconds());
  try { await env.NEWSHUB_CACHE.put(k, String(used), { expirationTtl: secsToMidnight + 60 }); } catch(e){}
  return used;
}
async function budgetAvailable(env, api){
  const used = await getBudgetUsed(env, api);
  return used < API_BUDGETS[api].limit;
}

/** Whether Google accepts a Gemini key: its model list, which spends no allowance. → { set, ok, status } (ok null: no answer) */
async function checkGeminiKey(key){
  if (!key) return { set:false, ok:null, status:null };
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers:{ 'x-goog-api-key':key }, signal:AbortSignal.timeout(8000) });
    return { set:true, ok:r.ok ? true : r.status < 500 ? false : null, status:r.status };
  } catch(e){ return { set:true, ok:null, status:null }; }
}

// ─── utils ────────────────────────────────────────────────────────────────
function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Firebase-AppCheck',
    // Cross-origin JS can't read a response header unless it's exposed here. The
    // News tab reads X-Cache to tell a finished build from a still-building one;
    // without this it always read null, so a completed build never auto-displayed.
    'Access-Control-Expose-Headers': 'X-Cache, X-Building, X-Rate-Limited',
  };
}
function ymd(d){ return d.toISOString().slice(0,10); }
function normKey(s){ return (s||'').toLowerCase().replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim(); }
function stripUrl(u){
  if (!u) return '';
  try { const x = new URL(u); return (x.hostname + x.pathname).toLowerCase().replace(/\/+$/,''); }
  catch(e) { return (u||'').toLowerCase().split('?')[0].split('#')[0]; }
}
// A bare symbol used to match case-INSENSITIVELY, so any headline containing the
// word "be" counted as Bloom Energy news and "net income" as Cloudflare — and
// Finnhub's general feed attributes through this check, pinning unrelated
// market-wide stories to those tickers. Now a symbol that is also an ordinary
// word (XATTR_WORD_SYMBOLS) needs a real symbol form ($BE, (NYSE: BE), (BE)),
// and short symbols must appear in CAPITALS. Aliases ("bloom energy", "micron",
// "dram", "cloudflare") still match exactly as before, so coverage is kept.
function isRelevant(ticker, text){
  if (!text) return false;
  const sym = String(ticker||'').toUpperCase();
  const esc = sym.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  if (XATTR_WORD_SYMBOLS.has(sym)){
    if (xattrSymRe(sym).test(text)) return true;
  } else if (sym.length <= 3){
    if (new RegExp('\\b'+esc+'\\b').test(text)) return true;
  } else if (new RegExp('\\b'+esc+'\\b','i').test(text)) return true;
  const lo = text.toLowerCase();
  for (const a of aliasesFor(sym)) if (lo.includes(a)) return true;
  return false;
}

// ─── Cross-ticker attribution: which WATCHLIST names does this TEXT mention? ──
// candidateTickers used to come ONLY from feed attribution — the ticker whose API
// wire an article arrived on. So "Marvell's deal with Google indicates custom
// silicon is 'advantageous,' Wedbush says", pulled in on GOOGL's company-news
// feed, carried candidateTickers ['GOOGL'] and nothing ever read the word
// "Marvell". The AI is then told point-blank that primaryTicker must come from
// that list, so MRVL — a watchlist name the story is half about — could not be
// tagged. This scans the actual article text for EVERY watchlist ticker.
//
// Precision matters more than recall here: this runs against every article, not
// just the one whose feed it came from, and a wrong ticker on a card is worse than
// a missing one. So the matcher is deliberately STRICTER than isRelevant():
//   • a symbol must look like a symbol — $MRVL, (NASDAQ:MRVL), (MRVL), or a
//     standalone UPPERCASE word — never a lowercase English-word collision;
//   • symbols that are also ordinary words or industry terms (BE, MU, NET, DRAM…)
//     need the $ or exchange-prefixed form — "DRAM prices surge" is about the
//     commodity, and an all-caps headline would match the rest;
//   • aliases match on word boundaries, not substrings, so "Apple Intelligence"
//     no longer reads as Intel;
//   • generic industry terms are excluded — they describe a sector, not a
//     company, and would stamp DRAM on every memory story.
const XATTR_WEAK_ALIASES = new Set([
  'dram','foundry','fuel cell','aggregates','crushed stone','oil sands',
  'crack spread','wealth management','semiconductor etf','sox index',
  'philadelphia semiconductor','active electrical cable','search ads','android',
]);
const XATTR_WORD_SYMBOLS = new Set([
  'BE','MU','MS','NET','ALL','ON','IT','SO','AT','GO','KEY','CAR','LOW','NOW',
  'RUN','SEE','BIG','EAT','PLAY','REAL','WORK','LIFE','HOPE','FAST','WELL','TAP',
  // Industry terms that are also symbols — the word in a headline almost always
  // means the technology/index, not the security.
  'DRAM','SMH','SOXX','AI','EV','GDP','CPI','FED','SEC','ETF','IPO','CEO','CFO',
]);
// Most candidates any one event may carry. A "top 10 AI stocks" roundup names the
// whole watchlist; without a ceiling it would balloon the AI prompt and match
// every ticker filter at once.
const XATTR_MAX_CANDIDATES = 8;
const _xattrSymRe = new Map(), _xattrAliasRe = new Map();
function xattrSymRe(sym){
  let re = _xattrSymRe.get(sym);
  if (!re){
    const s = sym.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
    re = new RegExp('\\$'+s+'\\b|\\b(?:NASDAQ|NYSE|NYSEARCA|AMEX|OTC|CBOE)\\s*:\\s*'+s+'\\b|\\(\\s*'+s+'\\s*\\)', 'i');
    _xattrSymRe.set(sym, re);
  }
  return re;
}
function xattrAliasRe(a){
  let re = _xattrAliasRe.get(a);
  if (!re){
    re = new RegExp('\\b'+a.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:\u2019s|\'s|s)?\\b', 'i');
    _xattrAliasRe.set(a, re);
  }
  return re;
}
function mentionedTickers(text, wl){
  if (!text) return [];
  const out = [];
  for (const raw of (wl||[])){
    const sym = (raw||'').toUpperCase();
    if (!sym) continue;
    if (xattrSymRe(sym).test(text)){ out.push(sym); continue; }
    // Bare uppercase symbol — case-SENSITIVE on purpose, and only for symbols
    // that aren't ordinary English words.
    if (sym.length >= 3 && !XATTR_WORD_SYMBOLS.has(sym) &&
        new RegExp('\\b'+sym.replace(/[.\-]/g,'\\$&')+'\\b').test(text)){ out.push(sym); continue; }
    for (const a of aliasesFor(sym)){
      if (a.length < 4 || XATTR_WEAK_ALIASES.has(a)) continue;
      if (xattrAliasRe(a).test(text)){ out.push(sym); break; }
    }
  }
  return out;
}

// ─── source fetchers ──────────────────────────────────────────────────────
// Every fetcher swallows its own failures and returns [], so a dead key or a
// rate-limited source used to look exactly like a quiet news day (2026-10-23:
// the 6am build got 5 articles and showed "AI quota exhausted"). srcFetch keeps
// a per-host tally of HTTP statuses for the current build; fetchAllSources
// saves it to stage:fetchstats, which /_stage-debug shows.
let _srcStats = {};
async function srcFetch(url, init, stats){
  const host = (String(url).match(/^https?:\/\/([^/]+)/) || [])[1] || '?';
  const all = stats || _srcStats;
  const s = all[host] || (all[host] = {});
  try {
    const r = await fetch(url, init);
    s[r.status] = (s[r.status] || 0) + 1;
    return r;
  } catch(e){ s.threw = (s.threw || 0) + 1; throw e; }
}
// Finnhub per-ticker with date range — but we run it AFTER other sources
// and only for tickers that need more coverage. Real article URLs returned
// so cross-ticker dedup works cleanly in clustering.
async function fetchFinnhub(ticker, env, fromD, toD, stats){
  try {
    const r = await srcFetch(`https://finnhub.io/api/v1/company-news?symbol=${ticker}&from=${fromD}&to=${toD}&token=${env.FINNHUB_KEY}`, undefined, stats);
    if (!r.ok) return [];
    const arr = await r.json();
    if (!Array.isArray(arr)) return [];
    // Filter to articles that actually mention this ticker/company
    return arr
      .filter(a => a.headline && isRelevant(ticker, (a.headline||'') + ' ' + (a.summary||'')))
      .map(a => ({
        feed:'fh', ticker,
        headline: a.headline||'', summary: a.summary||'',
        url: a.url||'#', source: a.source||'Finnhub',
        ts: (a.datetime||0)*1000,
      }));
  } catch(e){ return []; }
}
// TickerTick ALLOWLIST — only pass financial/business news sources.
// Flip from blocklist to allowlist: much more reliable given TickerTick indexes everything.
const TT_ALLOWLIST = [
  // Major financial / business news
  'reuters','bloomberg','wsj','ft.com','financialtimes',
  'cnbc','marketwatch','barrons','seekingalpha','fool.com','motleyfool',
  'benzinga','thestreet','investorplace','zacks','nasdaq.com',
  'finance.yahoo','yahoo.com/finance','yahoo.com/news',
  'businesswire','prnewswire','globenewswire','accesswire','businessinsider',
  'forbes','fortune','economist','bloombergtax',
  // Stock/trading analysis
  'stockanalysis','macrotrends','wisesheets','simply wall','gurufocus',
  'chartmill','marketbeat','tipranks','stocknews','barchart',
  // Wire/breaking stock news (added — these are pure stock-catalyst goldmines)
  'streetinsider','thefly','briefing.com','morningstar',
  'investors.com','investing.com','schaeffersresearch','quiverquant',
  'finbold','simplywall','sharewise',
  // "Why the stock moved" explainer desks — exactly the catchy Robinhood-style
  // headlines ("Why Sandisk Stock Just Dropped", "What's Behind the Memory Split").
  // 247wallst + wccftech are TickerTick-indexed but were missing from this list.
  '247wallst','wccftech','kiplinger','marketrealist',
  // Financial institutions / research
  'sec.gov','edgar','irs.gov','federalreserve',
  // Tech but business-focused
  'techcrunch','axios','theinfo','theinformation','arstechnica',
  'venturebeat','wired','cnet.com/tech',
  // Broad news with financial sections
  'apnews','bbc.com/business','nytimes.com/business','washingtonpost.com/business',
  'foxbusiness','cbsnews.com/money',
];
function isTTAllowed(url, site){
  const check = ((url||'') + '|' + (site||'')).toLowerCase();
  return TT_ALLOWLIST.some(a => check.includes(a));
}

// Extract Finnhub's internal story ID from its redirect URL for cross-ticker dedup
function finnhubId(url){
  if (!url) return '';
  const m = url.match(/[?&]id=([a-f0-9]+)/i);
  return m ? m[1] : '';
}

async function fetchTickerTick(ticker, cutoff){
  try {
    const r = await srcFetch(`https://api.tickertick.com/feed?q=tt:${ticker.toLowerCase()}&n=20`);
    if (!r.ok) return [];
    const j = await r.json();
    return (j.stories||[])
      .filter(s => (s.time||0) >= cutoff && isTTAllowed(s.url, s.site))
      .map(s => ({
        feed:'tt', ticker,
        headline:s.title||'', summary:s.description||'',
        url:s.url||'#', source:s.site||'TickerTick', ts:s.time||0,
      }));
  } catch(e){ return []; }
}
// TickerTick BULK — one query for the whole watchlist via its (or tt:a tt:b…)
// syntax instead of one call per ticker. Free, no key. Stories arrive tagged with
// their ticker(s); we keep only allowlisted financial publishers within the window
// and attribute each to its first watchlist ticker. ≤30 tickers/query → the
// default 29-ticker WL is a SINGLE subrequest (vs 29 in the old per-ticker path).
async function fetchTickerTickBulk(wl, cutoff){
  const wlSet = new Set(wl.map(t => t.toUpperCase()));
  const out = [];
  const CHUNK = 30;
  for (let i=0; i<wl.length; i+=CHUNK){
    const terms = wl.slice(i, i+CHUNK).map(t => 'tt:' + t.toLowerCase());
    const q = terms.length === 1 ? terms[0] : `(or ${terms.join(' ')})`;
    try {
      const r = await srcFetch(`https://api.tickertick.com/feed?q=${encodeURIComponent(q)}&n=150`);
      if (!r.ok) continue;
      const j = await r.json();
      for (const s of (j.stories||[])){
        if ((s.time||0) < cutoff) continue;
        if (!isTTAllowed(s.url, s.site)) continue;
        const tk = (s.tickers||[]).map(x => (x||'').toUpperCase()).find(x => wlSet.has(x));
        if (!tk) continue;
        out.push({
          feed:'tt', ticker:tk,
          headline:s.title||'', summary:s.description||'',
          url:s.url||'#', source:s.site||'TickerTick', ts:s.time||0,
        });
      }
    } catch(e){}
  }
  return out;
}

// ─── SEC EDGAR 8-K material filings (free, no key) ─────────────────────────────
// 8-Ks are the canonical source of MATERIAL corporate events (earnings, M&A, exec
// changes, restatements, bankruptcies). One market-wide "getcurrent" atom call
// returns the most recent filings WITH their item codes in the summary, so we get
// descriptive headlines and event types from a SINGLE subrequest — no per-filing
// fetches. We map each filing's CIK back to a watchlist ticker via SEC's
// ticker→CIK table (cached in KV for a week; one cold fetch ~weekly).
const EDGAR_HEADERS = { 'User-Agent': 'tradehub-newshub research anthonypn99@gmail.com', 'Accept-Encoding':'gzip, deflate' };
const EDGAR_8K_ITEMS = {
  '1.01':'Material Definitive Agreement','1.02':'Termination of Material Agreement',
  '1.03':'Bankruptcy or Receivership','1.05':'Material Cybersecurity Incident',
  '2.01':'Completion of Acquisition/Disposition','2.02':'Results of Operations (Earnings)',
  '2.03':'Material Financial Obligation','2.04':'Triggering Event on Financial Obligation',
  '2.05':'Costs from Exit/Disposal','2.06':'Material Impairment',
  '3.01':'Delisting / Listing-Standard Notice','3.02':'Unregistered Equity Sale',
  '3.03':'Modification of Security-Holder Rights','4.01':'Change in Accountant',
  '4.02':'Non-Reliance on Prior Financials (Restatement)','5.01':'Change in Control',
  '5.02':'Executive/Director Change','5.03':'Bylaw/Charter Amendment',
  '5.07':'Shareholder Vote Results','7.01':'Reg FD Disclosure',
  '8.01':'Other Material Event','9.01':'Financial Statements & Exhibits',
};
// ticker(UPPER) → CIK(int). KV-cached 7 days; rebuilt from SEC on miss.
async function loadCikMap(env){
  try { const c = await env.NEWSHUB_CACHE.get('edgar:cikmap'); if (c) return JSON.parse(c); } catch(e){}
  try {
    const r = await srcFetch('https://www.sec.gov/files/company_tickers.json', { headers: EDGAR_HEADERS });
    if (!r.ok) return {};
    const j = await r.json();
    const map = {};
    for (const k in j){ const row = j[k]; if (row && row.ticker) map[String(row.ticker).toUpperCase()] = row.cik_str; }
    await env.NEWSHUB_CACHE.put('edgar:cikmap', JSON.stringify(map), { expirationTtl: 7*86400 }).catch(()=>{});
    return map;
  } catch(e){ return {}; }
}
async function fetchEdgar8K(env, wl, cutoff){
  try {
    const cikMap = await loadCikMap(env);
    const cik2tk = {};                       // "CIK without leading zeros" → ticker
    for (const t of wl){ const c = cikMap[t.toUpperCase()]; if (c != null) cik2tk[String(c)] = t.toUpperCase(); }
    if (!Object.keys(cik2tk).length) return [];
    const r = await srcFetch('https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&count=100&output=atom', { headers: EDGAR_HEADERS });
    if (!r.ok) return [];
    const xml = await r.text();
    const out = [];
    for (const e of xml.split('<entry>').slice(1)){
      const title = ((e.match(/<title>([\s\S]*?)<\/title>/)||[])[1] || '').trim();
      const cikM = title.match(/\((\d{4,10})\)/);
      if (!cikM) continue;
      const tk = cik2tk[String(parseInt(cikM[1], 10))];
      if (!tk) continue;                     // not a watchlist filer
      const upd = (e.match(/<updated>([^<]+)<\/updated>/)||[])[1];
      const ts = upd ? Date.parse(upd) : Date.now();
      if (ts < cutoff) continue;
      const href = (e.match(/href="([^"]+)"/)||[])[1] || 'https://www.sec.gov';
      const summaryRaw = (e.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)||[])[1] || '';
      const items = [...summaryRaw.matchAll(/Item\s+(\d+\.\d+)/g)].map(m => m[1]);
      const labels = items.map(c => EDGAR_8K_ITEMS[c] || ('Item ' + c));
      const company = title.replace(/^8-K\s*-\s*/,'').replace(/\s*\(\d{4,10}\)\s*\(Filer\)\s*$/,'').trim();
      out.push({
        feed:'ec', ticker:tk,
        headline:`${company} filed SEC 8-K — ${labels.length ? labels.join('; ') : 'material event'}`,
        summary:`Official SEC 8-K filing. Items: ${items.length ? items.map((c,i)=>`${c} (${labels[i]})`).join(', ') : 'unspecified'}.`,
        url:href, source:'SEC EDGAR', ts,
      });
    }
    return out;
  } catch(e){ return []; }
}
async function fetchMarketaux(symbols, env, isoFrom){
  try {
    const r = await srcFetch(`https://api.marketaux.com/v1/news/all?symbols=${symbols.join(',')}&filter_entities=true&language=en&published_after=${isoFrom}&limit=3&api_token=${env.MARKETAUX_KEY}`);
    if (!r.ok) return [];
    const j = await r.json();
    const out = [];
    (j.data||[]).forEach(item => {
      const ent = (item.entities||[]).filter(e=>e.symbol&&symbols.includes(e.symbol))
        .sort((a,b)=>(b.match_score||0)-(a.match_score||0))[0];
      if (!ent) return;
      out.push({
        feed:'mx', ticker:ent.symbol,
        headline:item.title||'', summary:item.description||'',
        url:item.url||'#', source:item.source||'Marketaux',
        ts:item.published_at?Date.parse(item.published_at):Date.now(),
        apiSentiment:ent.sentiment_score
      });
    });
    return out;
  } catch(e){ return []; }
}
async function fetchStockData(symbols, env, isoFrom){
  try {
    const r = await srcFetch(`https://api.stockdata.org/v1/news/all?symbols=${symbols.join(',')}&filter_entities=true&language=en&published_after=${isoFrom}&limit=50&api_token=${env.STOCKDATA_KEY}`);
    if (!r.ok) return [];
    const j = await r.json();
    const out = [];
    (j.data||[]).forEach(item => {
      const ent = (item.entities||[]).filter(e=>e.symbol&&symbols.includes(e.symbol))
        .sort((a,b)=>(b.match_score||0)-(a.match_score||0))[0];
      if (!ent) return;
      out.push({
        feed:'sd', ticker:ent.symbol,
        headline:item.title||'', summary:item.description||'',
        url:item.url||'#', source:item.source||'StockData',
        ts:item.published_at?Date.parse(item.published_at):Date.now(),
        apiSentiment:ent.sentiment_score
      });
    });
    return out;
  } catch(e){ return []; }
}
async function fetchAlphaVantage(symbols, env, hours){
  try {
    const since = new Date(Date.now() - hours*3600*1000);
    const iso = since.toISOString();
    const timeFrom = iso.slice(0,4)+iso.slice(5,7)+iso.slice(8,10)+'T'+iso.slice(11,13)+iso.slice(14,16);
    const r = await srcFetch(`https://www.alphavantage.co/query?function=NEWS_SENTIMENT&tickers=${symbols.slice(0,50).join(',')}&time_from=${timeFrom}&limit=200&apikey=${env.ALPHAVANTAGE_KEY}`);
    if (!r.ok) return [];
    const j = await r.json();
    const out = [];
    (j.feed||[]).forEach(item => {
      const cands = (item.ticker_sentiment||[]).filter(t=>symbols.includes(t.ticker))
        .sort((a,b)=>parseFloat(b.relevance_score||0)-parseFloat(a.relevance_score||0));
      if (!cands.length) return;
      const tk = cands[0];
      let ts = Date.now();
      if (item.time_published){
        const s = item.time_published;
        ts = Date.UTC(+s.slice(0,4), +s.slice(4,6)-1, +s.slice(6,8), +s.slice(9,11), +s.slice(11,13), +s.slice(13,15));
      }
      const sc = parseFloat(tk.ticker_sentiment_score);
      out.push({
        feed:'av', ticker:tk.ticker,
        headline:item.title||'', summary:item.summary||'',
        url:item.url||'#', source:item.source||'AlphaVantage', ts,
        apiSentiment: isNaN(sc)?undefined:sc,
      });
    });
    return out;
  } catch(e){ return []; }
}

// ─── Polygon.io news (free tier ~5 req/min). Per-ticker; carries publisher +
// insights sentiment. Requires POLYGON_KEY secret. ───────────────────────────
async function fetchPolygon(ticker, env, isoFrom){
  if (!env.POLYGON_KEY) return [];
  try {
    const r = await srcFetch(`https://api.polygon.io/v2/reference/news?ticker=${ticker}&published_utc.gte=${isoFrom}Z&order=desc&limit=10&sort=published_utc&apiKey=${env.POLYGON_KEY}`);
    if (!r.ok) return [];
    const j = await r.json();
    return (j.results||[]).map(item => {
      // Polygon "insights" sometimes carry a per-ticker sentiment label.
      const ins = (item.insights||[]).find(x => x.ticker === ticker);
      let apiSentiment;
      if (ins?.sentiment === 'positive') apiSentiment = 0.5;
      else if (ins?.sentiment === 'negative') apiSentiment = -0.5;
      return {
        feed:'pg', ticker,
        headline: item.title||'', summary: item.description||'',
        url: item.article_url||'#', source: item.publisher?.name||'Polygon',
        ts: item.published_utc ? Date.parse(item.published_utc) : Date.now(),
        apiSentiment,
      };
    });
  } catch(e){ return []; }
}

// ─── Tiingo news — DISABLED. Free tier returns 403 on /tiingo/news (the News
// API is a paid "Power" add-on). Kept here so it's trivial to re-enable if you
// ever upgrade: set TIINGO_ENABLED and the fetcher + wiring already exist. ─────
async function fetchTiingo(symbols, env, isoFrom){
  if (!env.TIINGO_KEY || !env.TIINGO_ENABLED) return [];
  try {
    const startDate = isoFrom.slice(0,10);
    const r = await srcFetch(`https://api.tiingo.com/tiingo/news?tickers=${symbols.slice(0,50).join(',').toLowerCase()}&startDate=${startDate}&limit=100&sortBy=publishedDate`, {
      headers: { 'Authorization': 'Token ' + env.TIINGO_KEY, 'Content-Type': 'application/json' },
    });
    if (!r.ok) return [];
    const j = await r.json();
    if (!Array.isArray(j)) return [];
    const upper = symbols.map(s=>s.toUpperCase());
    const out = [];
    for (const item of j){
      // Pick the first article ticker that's on our watchlist.
      const t = (item.tickers||[]).map(x=>(x||'').toUpperCase()).find(x=>upper.includes(x));
      if (!t) continue;
      out.push({
        feed:'tg', ticker:t,
        headline: item.title||'', summary: item.description||'',
        url: item.url||'#', source: item.source||'Tiingo',
        ts: item.publishedDate ? Date.parse(item.publishedDate) : Date.now(),
      });
    }
    return out;
  } catch(e){ return []; }
}

// ─── Finnhub MARKET-WIDE general news (uses existing FINNHUB_KEY, no extra key).
// One global call; we attribute each story to any watchlist ticker it mentions. ─
async function fetchFinnhubGeneral(env, wl, cutoff){
  try {
    const r = await srcFetch(`https://finnhub.io/api/v1/news?category=general&token=${env.FINNHUB_KEY}`);
    if (!r.ok) return [];
    const arr = await r.json();
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const a of arr){
      const ts = (a.datetime||0)*1000;
      if (ts < cutoff) continue;
      const text = (a.headline||'') + ' ' + (a.summary||'');
      // Attribute to every watchlist ticker the story actually mentions.
      for (const t of wl){
        if (isRelevant(t, text)){
          out.push({
            feed:'fg', ticker:t,
            headline:a.headline||'', summary:a.summary||'',
            url:a.url||'#', source:a.source||'Finnhub', ts,
          });
        }
      }
    }
    return out;
  } catch(e){ return []; }
}

// ─── Google News entity search (free, no key) ─────────────────────────────────
// The biggest catalysts for our memory / AI-semi names often come from companies
// that are NOT watchlist tickers: SK Hynix + Samsung Electronics (memory), Kioxia
// (NAND), TSMC (foundry), Broadcom (AI silicon). Finnhub general only surfaces
// them opportunistically. This does ONE Google News RSS search (1 subrequest) for
// those entities in a semiconductor context, then attributes each story to the
// affected watchlist tickers via ENTITY_MAP — so a Korea/Taiwan supply story that
// names none of our companies still surfaces (tagged theme:true → NONE-reject
// safety net). Fails open (→ []) so a Google hiccup never breaks a build.
const ENTITY_MAP = [
  { re:/\bsk[\s-]?hynix\b|\bhynix\b/i,           tickers:['SKHY','MU','SNDK','WDC','NVDA'] },
  { re:/\bsamsung\b/i,                            tickers:['MU','SNDK','WDC'] },
  { re:/\bkioxia\b/i,                             tickers:['SNDK','WDC','MU'] },
  { re:/\btsmc\b|\btaiwan semiconductor\b/i,      tickers:['NVDA','AMD','INTC','MU','CRDO','MRVL'] },
  { re:/\bbroadcom\b|\bavgo\b/i,                  tickers:['NVDA','AMD','MRVL','CRDO'] },
];
const ENTITY_QUERY = '("SK Hynix" OR "Samsung Electronics" OR Kioxia OR TSMC OR "Taiwan Semiconductor" OR Broadcom) (semiconductor OR memory OR chip OR HBM OR DRAM OR NAND OR foundry OR wafer OR earnings OR capex)';
function gnDecode(s){
  return (s||'')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1')
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"')
    .replace(/&#0?39;/g,"'").replace(/&apos;/g,"'").replace(/&amp;/g,'&');
}
// Publisher allowlist for the entity feed — Google News surfaces a lot of low-tier
// reprints (local papers, crypto blogs, AOL syndication). Reuses the TickerTick
// quality tier PLUS the chip/foundry/Asia trade press entity search legitimately
// turns up (Tom's Hardware, Taipei Times, DigiTimes, Korea Herald…). Matched as a
// substring of the publisher name with spaces/punct stripped. Kept deliberately
// broad on trade/Asia press so real memory scoops (e.g. HBM expansion) survive.
const ENTITY_SOURCE_ALLOW = [
  'reuters','bloomberg','wsj','wallstreetjournal','financialtimes','cnbc','marketwatch',
  'barrons','seekingalpha','motleyfool','fool','benzinga','thestreet','investorplace',
  'zacks','nasdaq','yahoo','businesswire','prnewswire','globenewswire','businessinsider',
  'forbes','fortune','economist','morningstar','investing','investors','ibd',
  'investorsbusinessdaily','streetinsider','thefly','marketbeat','tipranks','barchart',
  '247wallst','wccftech','kiplinger','techcrunch','axios','theinformation','arstechnica',
  'venturebeat','wired','apnews','bbc','nytimes','washingtonpost',
  'tomshardware','theregister','digitimes','nikkei','semafor','taipeitimes','koreaherald',
  'koreajoongangdaily','koreaeconomicdaily','kedglobal','chosunbiz','businesskorea','yonhap',
  'trendforce','anandtech','servethehome','datacenterdynamics',
];
function entitySourceAllowed(name){
  const n = (name||'').toLowerCase().replace(/[^a-z0-9]/g,'');
  if (!n) return false;
  return ENTITY_SOURCE_ALLOW.some(a => n.includes(a));
}
// Source: Yahoo Finance headline RSS for the entities' OWN listings, one request.
// This used to be a Google News search, but news.google.com answers Cloudflare's
// egress IPs with a 503 "Sorry…" bot page (verified 2026-10-08), so the feed had
// silently returned nothing on every build. Yahoo serves Workers fine, and its RSS
// takes several symbols at once: TSMC, Broadcom, Samsung Electronics (Korea),
// SK hynix (Korea) and Kioxia (Tokyo). Attribution is unchanged — a story only
// counts when it NAMES one of those companies (ENTITY_MAP), so a generic market
// piece that merely rode along in the feed is dropped.
const ENTITY_SYMBOLS = ['TSM', 'AVGO', '005930.KS', '000660.KS', '285A.T'];
async function fetchEntityNews(env, wl, cutoff){
  try {
    const wlSet = new Set(wl.map(t => t.toUpperCase()));
    // Skip the request entirely if none of the mapped tickers are on this list.
    const active = ENTITY_MAP.filter(m => m.tickers.some(t => wlSet.has(t)));
    if (!active.length) return [];
    const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(ENTITY_SYMBOLS.join(','))}&region=US&lang=en-US`;
    const r = await srcFetch(url, { headers:{ 'User-Agent':'Mozilla/5.0 (compatible; tradehub-newshub/1.0)' } });
    if (!r.ok) return [];
    const xml = await r.text();
    const pick = (block, tag) => gnDecode((block.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>')) || [])[1] || '').trim();
    const out = [];
    for (const block of xml.split('<item>').slice(1)){
      const headline = pick(block, 'title');
      if (!headline) continue;
      const pub = pick(block, 'pubDate');
      const ts = pub ? Date.parse(pub) : 0;
      if (!ts || ts < cutoff) continue;
      const summary = pick(block, 'description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      // Headline first; the summary only when the headline names no entity
      // ("Chipmaker's quarter beats" → summary says TSMC).
      const tix = new Set();
      for (const m of active){ if (m.re.test(headline)){ for (const t of m.tickers) if (wlSet.has(t)) tix.add(t); } }
      if (!tix.size) for (const m of active){ if (m.re.test(summary)){ for (const t of m.tickers) if (wlSet.has(t)) tix.add(t); } }
      if (!tix.size) continue;
      const link = pick(block, 'link') || '#';
      for (const t of tix){
        out.push({ feed:'gn', ticker:t, theme:true,
          headline, summary: summary.slice(0, 400), url: link, source: 'Yahoo Finance', ts });
      }
    }
    return out;
  } catch(e){ return []; }
}

// ─── Free RSS sources (no key), 2026-12-17 ────────────────────────────────────
// Three feeds per ticker on top of Finnhub, plus four market-wide feeds. That is
// four requests per ticker, far past one invocation's 50, so the build hands the
// watchlist to itself in groups of HELPER_TICKERS through the SELF binding
// (/_fetch): each call is its own invocation with its own 50. Every ticker on the
// list is covered, however long it is; before this only the first 27 were.
// Google News refuses Cloudflare but answers Tony's PC, so Orca reads it there (see
// fetchOrcaFeed). Nasdaq's RSS refuses both. Don't re-add either here.
const HELPER_TICKERS = 9;                 // 9 x 4 = 36 requests per helper
// Diagnostics and AI probes that need STAGE_SECRET (see the gate in fetch).
const OPS_ROUTES = new Set(['/_stage-status', '/_stage-debug', '/build-trace', '/nim-scan', '/ai-test', '/reset-exhausted', '/clear-cache', '/test-ai']);
const RSS_HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; RSSReader/1.0)' };
const RSS_TIMEOUT = 8000;
const SUMMARY_MAX = 500;                  // the AI prompt never needs more
const MARKET_FEEDS = [
  ['CNBC', 'https://www.cnbc.com/id/100003114/device/rss/rss.html'],
  ['CNBC', 'https://www.cnbc.com/id/19854910/device/rss/rss.html'],
  ['MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_topstories'],
  ['The Wall Street Journal', 'https://feeds.content.dowjones.io/public/rss/RSSMarketsMain'],
];
function rssTag(block, tag){
  return gnDecode((block.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>')) || [])[1] || '').trim();
}
// One feed -> [{ headline, summary, url, ts, block }] inside the news window.
async function fetchRss(url, cutoff, stats){
  try {
    const r = await srcFetch(url, { headers: RSS_HEADERS, signal: AbortSignal.timeout(RSS_TIMEOUT) }, stats);
    if (!r.ok) return [];
    const out = [];
    for (const block of (await r.text()).split(/<item[\s>]/).slice(1)){
      const ts = Date.parse(rssTag(block, 'pubDate')) || 0;
      const headline = rssTag(block, 'title');
      if (!headline || ts < cutoff || ts > Date.now() + 3600000) continue;
      const summary = rssTag(block, 'description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX);
      out.push({ headline, summary, url: rssTag(block, 'link') || '#', ts, block });
    }
    return out;
  } catch(e){ return []; }
}
// Bing wraps every link in its own redirect; the publisher's address is inside it.
function bingUrl(u){
  try { return new URL(u).searchParams.get('url') || u; } catch(e){ return u; }
}
// What to type into a news search for one ticker.
function searchName(t){ return (companyName(t) || aliasesFor(t)[0] || '').replace(/\s*\(.*\)/, ''); }
function newsQuery(t){ const name = searchName(t); return name ? `"${name}" stock` : `${t} stock`; }
const TICKER_FEEDS = [
  async (t, cutoff, stats) => (await fetchRss(`https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(t)}&region=US&lang=en-US`, cutoff, stats))
    .filter(a => isRelevant(t, a.headline + ' ' + a.summary)).map(a => ({ ...a, feed:'yh', source:'Yahoo Finance' })),
  // Seeking Alpha tags each story with its symbols, so a headline that names no
  // company still counts when it is about only a few of them.
  async (t, cutoff, stats) => (await fetchRss(`https://seekingalpha.com/api/sa/combined/${encodeURIComponent(t)}.xml`, cutoff, stats))
    .filter(a => isRelevant(t, a.headline) || (a.block.match(/<sa:symbol>/g) || []).length <= 3)
    .map(a => ({ ...a, feed:'sa', source:'Seeking Alpha' })),
  // Bing News searches the whole web, so only known publishers pass.
  async (t, cutoff, stats) => {
    return (await fetchRss(`https://www.bing.com/news/search?q=${encodeURIComponent(newsQuery(t))}&format=rss&qft=${encodeURIComponent('interval="7"')}`, cutoff, stats))
      .map(a => ({ ...a, feed:'bn', url: bingUrl(a.url), source: rssTag(a.block, 'News:Source') }))
      .filter(a => entitySourceAllowed(a.source) && isRelevant(t, a.headline + ' ' + a.summary));
  },
];
// Every source for a few tickers: what one /_fetch helper runs.
async function fetchTickerGroup(env, tickers, fromD, toD, cutoff){
  const http = {}, articles = [];
  const jobs = tickers.flatMap(t => [
    () => fetchFinnhub(t, env, fromD, toD, http),
    ...TICKER_FEEDS.map(f => () => f(t, cutoff, http).then(list => list.map(({ block, ...a }) => ({ ...a, ticker: t })))),
  ]);
  await mapLimit(jobs, 6, async job => {
    for (const a of await job()) if (a.ts >= cutoff) articles.push({ ...a, summary: (a.summary || '').slice(0, SUMMARY_MAX) });
  });
  return { articles, http };
}
async function fetchMarketFeeds(wl, cutoff){
  const lists = await Promise.all(MARKET_FEEDS.map(async ([source, url]) =>
    (await fetchRss(url, cutoff)).flatMap(({ block, ...a }) =>
      mentionedTickers(a.headline + ' ' + a.summary, wl).map(ticker => ({ ...a, feed:'mk', source, ticker })))));
  return lists.flat();
}
// ─── News from Orca on Tony's PC (2026-12-17) ────────────────────────────────
// ORCA app/news/ reads Google News for every ticker before each build, and four
// times a day asks its chat units for stories the feeds miss. It POSTs one list to
// /orca-news, kept in one KV key; a build merges it like any other source. With the
// PC off or asleep the list just ages out of the news window.
//   feed 'gp' = Google News, 'ou' = a story a unit found and Orca then proved.
// Contract: A1-Priv docs/TradeHub/news-orca.md.
const ORCA_KEY = 'orca:feed';
const ORCA_TTL = 3 * 86400;
const ORCA_MAX = 700;                     // articles in one list
function orcaCaller(req, env){
  return !!env.TONY_ORCA_KEY && req.headers.get('authorization') === 'Bearer ' + env.TONY_ORCA_KEY;
}
function webUrl(u){ try { return /^https?:$/.test(new URL(u).protocol) ? String(u).slice(0, 1000) : '#'; } catch(e){ return '#'; } }
// Only what a build reads, within bounds. Throws when there is no list at all.
function cleanOrcaFeed(b, now){
  if (!b || !Array.isArray(b.articles)) throw new Error('articles must be a list');
  const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const list = v => Array.isArray(v) ? v : [];
  const articles = [];
  for (const a of b.articles.slice(0, ORCA_MAX)){
    const h = str(a?.h, 300), ts = +a?.ts || 0;
    const t = list(a?.t).map(x => str(x, 10).toUpperCase()).filter(Boolean).slice(0, XATTR_MAX_CANDIDATES);
    if (!h || !t.length || !ts || ts > now + 3600000) continue;
    articles.push({ t, h, u: webUrl(a.u), p: str(a.p, 60) || 'Google News', ts, ...(a.by ? { by: str(a.by, 30) } : {}) });
  }
  const search = +b.search?.at ? { at: +b.search.at, units: list(b.search.units).slice(0, 8).map(u => (
    { name: str(u?.name, 30), found: +u?.found || 0, kept: +u?.kept || 0, ...(u?.why ? { why: str(u.why, 160) } : {}) })) } : null;
  return { at: now, articles, search };
}
async function readOrcaFeed(env){
  try { const j = JSON.parse(await env.NEWSHUB_CACHE.get(ORCA_KEY) || 'null'); return Array.isArray(j?.articles) ? j : null; } catch(e){ return null; }
}
// With the PC off, Orca's cloud search (ORCA worker/src/cloud/news.ts) sends only what it
// found, marked `add`: the PC's last list stays until it ages out of the news window.
// `kept` is counted here, where a headline's company is recognized.
function addToOrcaFeed(had, feed, now){
  const fresh = feed.articles.map(a => ({ ...a, t: a.t.filter(t => isRelevant(t, a.h)) })).filter(a => a.t.length);
  const seen = new Set(), articles = [];
  for (const a of [...fresh, ...(had ? had.articles : [])]){
    const key = a.h.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 70);
    if (a.ts < now - ORCA_TTL * 1000 || seen.has(key)) continue;
    seen.add(key); articles.push(a);
  }
  if (feed.search && feed.search.units.length) feed.search.units[0].kept = fresh.length;
  return { at: now, articles: articles.slice(0, ORCA_MAX), search: feed.search };
}
// → { articles, note }; the note is what the finished build says about Orca.
async function fetchOrcaFeed(env, wl, cutoff){
  const j = await readOrcaFeed(env), articles = [];
  if (!j) return { articles, note: null };
  const have = new Set(wl);
  let stories = 0, picks = 0;
  for (const a of j.articles){
    if (a.ts < cutoff) continue;
    // A search result must name the company. A unit's story was already proved.
    const tickers = a.t.filter(t => have.has(t) && (a.by || isRelevant(t, a.h)));
    if (!tickers.length) continue;
    stories++; if (a.by) picks++;
    for (const ticker of tickers) articles.push({ feed: a.by ? 'ou' : 'gp', ticker, headline: a.h, summary: '', url: a.u, source: a.p, ts: a.ts });
  }
  return { articles, note: { at: j.at, stories, picks, searchAt: j.search ? j.search.at : null } };
}

// Per-ticker news for the WHOLE watchlist. A group whose helper fails falls back
// to Finnhub alone, here, for as many tickers as this invocation can still afford.
async function fetchPerTicker(env, wl, fromD, toD, cutoff){
  const groups = [];
  for (let i = 0; i < wl.length; i += HELPER_TICKERS) groups.push(wl.slice(i, i + HELPER_TICKERS));
  const canHelp = !!(env.SELF && typeof env.SELF.fetch === 'function' && env.STAGE_SECRET);
  const results = await Promise.all(groups.map(async tickers => {
    if (!canHelp) return null;
    try {
      const meta = {};
      for (const t of tickers) if (ALIASES_DERIVED[t] || NAMES_DERIVED[t]) meta[t] = { aliases: ALIASES_DERIVED[t], name: NAMES_DERIVED[t] };
      const r = await env.SELF.fetch('https://self/_fetch', {
        method: 'POST', headers: { 'x-stage-key': env.STAGE_SECRET },
        body: JSON.stringify({ tickers, fromD, toD, cutoff, meta }),
      });
      return r.ok ? await r.json() : null;
    } catch(e){ console.error('news helper failed:', e.message); return null; }
  }));
  const articles = [];
  for (const res of results){
    if (!res) continue;
    for (const a of res.articles) articles.push(a);
    for (const [host, codes] of Object.entries(res.http)){
      const s = _srcStats[host] || (_srcStats[host] = {});
      for (const [code, n] of Object.entries(codes)) s[code] = (s[code] || 0) + n;
    }
  }
  const spent = canHelp ? groups.length : 0;
  const left = groups.filter((_, i) => !results[i]).flat()
    .slice(0, Math.max(0, FINNHUB_PER_TICKER_CAP - MARKET_FEEDS.length - spent));
  await mapLimit(left, 6, async t => { articles.push(...await fetchFinnhub(t, env, fromD, toD)); });
  const helped = results.filter(Boolean).length;
  return { articles, spent: spent + left.length, helpers: `${helped}/${groups.length}` };
}

// ─── Finnhub real-time quotes (free, 60/min). One call per ticker; the /quotes
// route KV-caches the whole map ~60s so repeated News opens don't re-hit the API.
// Powers the client's "Top Movers" strip + per-card % change (price-move
// correlation). Returns null for invalid/empty symbols so they're skipped. ─────
async function fetchQuote(ticker, env){
  try {
    const r = await fetch(`https://finnhub.io/api/v1/quote?symbol=${ticker}&token=${env.FINNHUB_KEY}`);
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || (j.c === 0 && j.pc === 0)) return null; // no data / bad symbol
    return { c:j.c, d:j.d, dp:j.dp, h:j.h, l:j.l, o:j.o, pc:j.pc, t:j.t };
  } catch(e){ return null; }
}
async function fetchQuotes(wl, env){
  const out = {};
  const queue = [...wl];
  async function worker(){
    while (queue.length){
      const t = queue.shift();
      const q = await fetchQuote(t, env);
      if (q) out[t] = q;
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, wl.length || 1) }, worker));
  return out;
}

// Source tiers (all 1 subrequest each unless noted), tuned to pack maximum
// coverage under Cloudflare's 50-subrequest/invocation cap:
//   ALWAYS-ON (every build): Finnhub general + per-ticker Finnhub, TickerTick
//     (bulk, free), SEC EDGAR 8-K (free), Marketaux + StockData (generous ~90/day
//     caps, budget-gated). These give broad multi-ticker + material-filing coverage
//     even on a normal cache-miss refresh — no more "Finnhub-only" blind spot.
//   RICH-ONLY (useLimitedAPIs = force-fresh / cron rich tick): AlphaVantage (scarce
//     25/day) + Tiingo (paid, disabled), reserved so their tiny quotas survive.
async function fetchAllSources(env, useLimitedAPIs, wl){
  wl = wl || WATCHLIST;
  _srcStats = {};
  const now = new Date();
  const cutoff = now.getTime() - HOURS*3600*1000;
  const from = new Date(cutoff);
  const fromD = ymd(from), toD = ymd(now);
  const isoFrom = from.toISOString().slice(0,19);

  let mx=[], sd=[], av=[], tg=[], fg=[], tt=[], ec=[], gn=[];
  const tasks = [];
  // ── Broad multi-symbol wires — run on EVERY build, budget-gated. ──
  const [mxOk, sdOk] = await Promise.all([ budgetAvailable(env,'marketaux'), budgetAvailable(env,'stockdata') ]);
  if (mxOk){ tasks.push(fetchMarketaux(wl, env, isoFrom).then(r=>{mx=r;return bumpBudget(env,'marketaux');})); }
  if (sdOk){ tasks.push(fetchStockData(wl, env, isoFrom).then(r=>{sd=r;return bumpBudget(env,'stockdata');})); }
  // ── Scarce-quota wires — only on rich/force-fresh builds. ──
  if (useLimitedAPIs){
    const [avOk, tgOk] = await Promise.all([ budgetAvailable(env,'alphavantage'), budgetAvailable(env,'tiingo') ]);
    if (avOk){ tasks.push(fetchAlphaVantage(wl, env, HOURS).then(r=>{av=r;return bumpBudget(env,'alphavantage');})); }
    if (tgOk && env.TIINGO_KEY && env.TIINGO_ENABLED){ tasks.push(fetchTiingo(wl, env, isoFrom).then(r=>{tg=r;return bumpBudget(env,'tiingo');})); }
  }
  // ── Free always-on breadth + canonical filings (each 1 subrequest). ──
  tasks.push(fetchFinnhubGeneral(env, wl, cutoff).then(r=>{fg=r;}));   // market-wide, attributed
  tasks.push(fetchTickerTickBulk(wl, cutoff).then(r=>{tt=r;}));        // 1 bulk OR-query for the WL
  tasks.push(fetchEdgar8K(env, wl, cutoff).then(r=>{ec=r;}));          // SEC 8-K material events
  tasks.push(fetchEntityNews(env, wl, cutoff).then(r=>{gn=r;}));       // supply-chain entities (SK hynix/Samsung/TSMC/Kioxia/Broadcom)
  let mk=[];
  tasks.push(fetchMarketFeeds(wl, cutoff).then(r=>{mk=r;}));           // CNBC, MarketWatch, WSJ
  let orca = { articles: [], note: null };
  tasks.push(fetchOrcaFeed(env, wl, cutoff).then(r=>{orca=r;}));       // Google News + unit searches from Tony's PC (one KV read)
  await Promise.all(tasks);

  // ── Per-ticker sources for every ticker on the watchlist (see fetchPerTicker).
  const per = await fetchPerTicker(env, wl, fromD, toD, cutoff);

  const all = [...mx, ...sd, ...av, ...tg, ...fg, ...tt, ...ec, ...gn, ...mk, ...per.articles, ...orca.articles]
    .filter(a => a.headline && a.ts >= cutoff);
  const byFeed = {};
  for (const a of all) byFeed[a.feed] = (byFeed[a.feed] || 0) + 1;
  await env.NEWSHUB_CACHE.put('stage:fetchstats', JSON.stringify({
    at: Date.now(), wl: wl.length, limited: !!useLimitedAPIs, articles: all.length, byFeed, http: _srcStats,
    helpers: per.helpers, orca: orca.note, uncovered: wl.filter(t => !all.some(a => a.ticker === t)),
  }), { expirationTtl: DIAG_TTL }).catch(()=>{});
  // Theme broadening: re-attribute sector/supply-chain articles to every
  // affected watchlist ticker (e.g. an SK-Hynix memory story → SNDK+MU+WDC),
  // so big industry news that names none of our companies still surfaces.
  const articles = [...all, ...broadenByTheme(all, wl)];
  articles.orca = orca.note;
  articles.fetchSpent = FETCH_WIRE_SUBREQUESTS + MARKET_FEEDS.length + per.spent;   // for aiSubBudgetFor
  return articles;
}

// ─── STAGED FETCH: fetch ONE slice of work, well under the 50-subrequest cap ──
// Cloudflare caps each Worker invocation at 50 subrequests. A full build needs
// ~87 per-ticker fetches (29 tickers × fh+tt+pg) + limited sources + AI calls,
// which blows the cap and kills the AI phase (the "quota exhausted / RAW" bug).
// The orchestrator runs this once per ticker-slice in SEPARATE self-invocations,
// each with its own fresh 50 budget, and stages the articles in KV. Quality is
// identical — same sources, same tickers — just spread across invocations.
//
// opts = { tickers:[...slice], includeGeneral:bool, includeLimited:bool }
// Subrequest cost = tickers.length*3 (+1 general) (+~3 limited) — keep tickers ≤14.
async function fetchSlice(env, wl, opts){
  const { tickers, includeGeneral, includeLimited } = opts;
  const now = new Date();
  const cutoff = now.getTime() - HOURS*3600*1000;
  const from = new Date(cutoff);
  const fromD = ymd(from), toD = ymd(now);
  const isoFrom = from.toISOString().slice(0,19);

  let mx=[], sd=[], av=[], tg=[], fg=[], gn=[];

  // Limited-quota sources (multi-symbol, 1 subrequest each) — only on the slice
  // flagged includeLimited, and only on force-fresh. Scoped to the FULL watchlist
  // (these APIs take all symbols in one call) so we don't lose cross-ticker news.
  if (includeLimited){
    const [mxOk, sdOk, avOk, tgOk] = await Promise.all([
      budgetAvailable(env,'marketaux'),
      budgetAvailable(env,'stockdata'),
      budgetAvailable(env,'alphavantage'),
      budgetAvailable(env,'tiingo'),
    ]);
    const tasks = [];
    if (mxOk){ tasks.push(fetchMarketaux(wl, env, isoFrom).then(r=>{mx=r;return bumpBudget(env,'marketaux');})); }
    if (sdOk){ tasks.push(fetchStockData(wl, env, isoFrom).then(r=>{sd=r;return bumpBudget(env,'stockdata');})); }
    if (avOk){ tasks.push(fetchAlphaVantage(wl, env, HOURS).then(r=>{av=r;return bumpBudget(env,'alphavantage');})); }
    if (tgOk && env.TIINGO_KEY && env.TIINGO_ENABLED){ tasks.push(fetchTiingo(wl, env, isoFrom).then(r=>{tg=r;return bumpBudget(env,'tiingo');})); }
    await Promise.all(tasks);
  }

  // Finnhub general (1 subrequest, market-wide) — runs on the slice flagged
  // includeGeneral, attributed to any FULL-watchlist ticker it mentions.
  if (includeGeneral){
    fg = await fetchFinnhubGeneral(env, wl, cutoff);
    gn = await fetchEntityNews(env, wl, cutoff);   // supply-chain entity search (1 subrequest)
  }

  // Per-ticker for THIS slice only (fh+tt+pg = 3 subrequests/ticker).
  const perTicker = [];
  const queue = [...tickers];
  async function worker(){
    while (queue.length){
      const t = queue.shift();
      const [fh, tt, pg] = await Promise.all([
        fetchFinnhub(t, env, fromD, toD),
        fetchTickerTick(t, cutoff),
        fetchPolygon(t, env, isoFrom),
      ]);
      perTicker.push(...fh, ...tt, ...pg);
    }
  }
  await Promise.all(Array.from({length:6}, worker));

  const all = [...mx, ...sd, ...av, ...tg, ...fg, ...gn, ...perTicker]
    .filter(a => a.headline && a.ts >= cutoff);
  return [...all, ...broadenByTheme(all, wl)];
}

// Split a watchlist into slices small enough to stay under the subrequest cap.
// 13 tickers × 3 = 39 subrequests; slice 0 also runs general (1) + limited
// sources (~3) = ~43, safely under the 50 cap. Fewer slices = shorter chain.
const TICKERS_PER_SLICE = 13;
function sliceTickers(wl){
  const out = [];
  for (let i=0; i<wl.length; i+=TICKERS_PER_SLICE) out.push(wl.slice(i, i+TICKERS_PER_SLICE));
  return out;
}

// ─── clustering: dedupe + merge same-event articles ───────────────────────
// Strategy:
//   Step 0 — pre-dedupe within each ticker by normalized headline (kills Finnhub
//             repetition where the same Yahoo story appears 6× under AMZN).
//   Step 1 — cluster cross-source by non-Finnhub URL (reliable canonical URL).
//   Step 2 — cluster by ticker+headline-sig (first 60 chars of norm headline).
//   Step 3 — merge URL clusters whose headline matches a sig cluster.
//   Cap sourceCount at 10 for display; real count stored separately.

const MAX_SOURCES_PER_EVENT = 10;

// ── Step 4 helper: semantic merge of near-duplicate events ─────────────────
// Lexical clustering (URL / first-60-char headline) leaves many differently-
// worded takes on the SAME big story as separate cards (e.g. 8 "SK Hynix $26.5B
// US IPO" variants). This second pass folds them by salient-token overlap, GATED
// on (a) a shared candidate ticker and (b) a shared STRONG token (proper noun or
// number) — so genuinely distinct stories about the same company (SK Hynix IPO vs
// SK Hynix HBM deal) and different analyst actions (Goldman $640 vs Stifel) stay
// apart, while pure rewordings of one event collapse into a single multi-source card.
const MERGE_STOP = new Set('the a an to in on of for and or at as is are its it has have had will be was were this that with from by up over into out new than more after before ahead amid set say says said could may can not no but how why what when who their they you your his her our we he she them then so if off per via did does do today now here heres'.split(' '));
// Weekdays, months and move verbs are not "distinctive": "Why Did Palo Alto Stock Jump
// 10% On Monday?" shared did/stock/jump/monday with "Why Did Bloom Energy Stock Jump
// 18% On Monday?", "monday" passed as the strong token, and Palo Alto + Alphabet were
// folded into BE's SpaceX card (2026-12-01).
const MERGE_GENERIC = new Set('raises raised rises rise raise shares share record demand memory market markets price prices pricing chip chips stock stocks sector target targets billion million trillion offering deal deals report reports earnings growth giant firm maker makers plan plans launch launches company unveils buy sell hold rating ratings analyst analysts surge surges soar soars jump jumps fall falls drop drops gain gains debut open opens opening close closes week day quarter year years high low big data chipmaker semiconductor monday tuesday wednesday thursday friday saturday sunday weekend january february march april june july august september october november december decembers boost boosts popped pops climbs climb rallies rally plunges plunge slides slide tumbles tumble sinks sink skyrockets soared jumped jumping fell dropped session premarket'.split(' '));
function nhTokens(text){
  const out = new Set();
  const parts = (text||'').toLowerCase().replace(/[^a-z0-9.\s$%]/g,' ').split(/\s+/);
  for (let t of parts){
    t = t.replace(/^\$+/,'').replace(/[.%]+$/,'');
    if (!t) continue;
    const m = t.match(/^(\d[\d.]*)(bn|b|m|k|billion|million|trillion|t)?$/); // fold $26.5bn/26.5b/26.5billion → 26.5
    if (m) t = m[1].replace(/\.+$/,'');
    if (!t) continue;
    if (MERGE_STOP.has(t)) continue;
    if (/[a-z]/.test(t) && t.length < 3) continue; // drop tiny words, keep numeric tokens
    out.add(t);
  }
  return out;
}
// Words that say nothing about WHICH story it is: what every article on a busy
// ticker shares. A deal between two companies still needs one word beyond these.
const MERGE_FILLER = new Set('share shares stock stocks buy buying sell selling hold market markets price prices week day quarter year years high low big data billion million trillion rating ratings analyst analysts worth right history street wall better best top should next things reasons reason investor investors investing investment trade trading trader traders time good know says invest forecast'.split(' '));
function isStrongTok(t){
  if (/\d/.test(t)) return !/^(19|20)\d\d$/.test(t);   // a number, but not a year
  return t.length >= 4 && !MERGE_GENERIC.has(t) && !MERGE_FILLER.has(t);
}
function nhEventTokens(ev){ return nhTokens((ev.sources||[]).slice(0,3).map(s=>s.headline||'').join(' ')); }
// "micron" -> MU, "jensen"/"huang" -> NVDA. A company's own name is in every story
// about it, so it never proves two stories are the same one.
function mergeNameOwners(events){
  const owner = new Map();
  for (const e of events) for (const t of (e.candidateTickers||[])){
    for (const a of [t, ...aliasesFor(t).slice(0, 2)]) for (const w of nhTokens(a)) if (!owner.has(w)) owner.set(w, t);
  }
  return owner;
}
// 2026-12-17: one card, "Is Nvidia Stock Worth Buying Right Now?", held 129 stories,
// Micron's $8.5B Apple deal among them, and Tony never saw the deal. Two causes:
// company names counted as distinctive, and one matching pair was enough to join
// two whole groups, so A~B~C~D chained unrelated stories. Now a name proves nothing
// by itself, and two groups join only when at least a third of their pairs match.
function mergeSimilarEvents(events){
  const n = events.length;
  if (n < 2) return events;
  const toks  = events.map(nhEventTokens);
  const tset  = events.map(e => new Set((e.candidateTickers||[]).filter(t => t && t !== 'NONE')));
  const owner = mergeNameOwners(events);
  const WIN = 36*3600*1000;                       // don't merge takes >36h apart
  const sameStory = (i, j) => {
    const a = toks[i], b = toks[j];
    const small = a.size<=b.size ? a : b, big = a.size<=b.size ? b : a;
    const shared = [...small].filter(t => big.has(t));
    if (shared.length < 3 || shared.length / small.size < 0.45) return 0;
    const rest = shared.filter(t => !owner.has(t));
    // Distinctive: a telling word or number, or the same two companies doing the
    // same thing ("Micron ... Apple ... deal").
    const companies = new Set(shared.filter(t => owner.has(t)).map(t => owner.get(t)));
    if (!rest.some(isStrongTok) && !(companies.size >= 2 && rest.some(t => !MERGE_FILLER.has(t) && !/^\d/.test(t)))) return 0;
    return shared.length / small.size;
  };
  // Only events that share words are compared, through a word index.
  const seenAt = new Map(), hits = new Uint16Array(n), pairs = [], linked = new Set();
  for (let i=0;i<n;i++){
    const near = [];
    for (const t of toks[i]){
      const at = seenAt.get(t);
      if (!at){ seenAt.set(t, [i]); continue; }
      for (const j of at){ if (!hits[j]++) near.push(j); }
      at.push(i);
    }
    for (const j of near){
      const common = hits[j]; hits[j] = 0;
      if (common < 3 || Math.abs((events[i].ts||0)-(events[j].ts||0)) > WIN) continue;
      let shareTk = false; for (const t of tset[i]){ if (tset[j].has(t)){ shareTk = true; break; } }
      if (!shareTk) continue;                      // must be about a common ticker
      const sim = sameStory(i, j);
      if (sim){ pairs.push([sim, j, i]); linked.add(j*n+i); }
    }
  }
  pairs.sort((x,y) => y[0]-x[0] || x[1]-y[1] || x[2]-y[2]);
  const groupOf = events.map((_, i) => [i]);
  for (const [, a, b] of pairs){
    const A = groupOf[a], B = groupOf[b];
    if (A === B) continue;
    let links = 0;
    for (const x of A) for (const y of B) if (linked.has(x<y ? x*n+y : y*n+x)) links++;
    if (links * 3 < A.length * B.length) continue;
    for (const y of B){ A.push(y); groupOf[y] = A; }
  }
  const groups = new Map();
  groupOf.forEach(g => groups.set(g, g));
  const merged = [];
  for (const idxs of groups.values()){
    if (idxs.length === 1){ merged.push(events[idxs[0]]); continue; }
    // Representative = most-sourced, then newest — its summary/shape leads the card.
    idxs.sort((x,y)=> (events[y].sourceCount||0)-(events[x].sourceCount||0) || (events[y].ts||0)-(events[x].ts||0));
    const rep = events[idxs[0]];
    const tix=new Set(), srcs=[], seen=new Set(); let ts=0, themed=false;
    for (const i of idxs){
      const e = events[i];
      (e.candidateTickers||[]).forEach(t=>tix.add(t));
      themed = themed || !!e.themed;
      ts = Math.max(ts, e.ts||0);
      for (const s of (e.sources||[])){
        const key = (s.url && !s.url.includes('finnhub.io/api/news') ? stripUrl(s.url) : '') || normKey(s.headline).slice(0,70);
        if (seen.has(key)) continue; seen.add(key); srcs.push(s);
      }
    }
    srcs.sort((a,b)=>(b.ts||0)-(a.ts||0));
    merged.push({ ...rep, candidateTickers:[...tix], themed, sources:srcs.slice(0,MAX_SOURCES_PER_EVENT), sourceCount:srcs.length, ts });
  }
  merged.sort((a,b)=>(b.ts||0)-(a.ts||0));
  return merged.map((e,i)=>({ ...e, id:'evt_'+i })); // re-id so the AI batch mapping stays 1:1
}

function clusterArticles(articles, wl){
  wl = wl || WATCHLIST;
  articles.sort((a,b) => b.ts - a.ts);

  // ── Step 0a: per-ticker dedupe by headline ─────────────────────────────
  // Kills Finnhub repeating the same Yahoo article 6x under the same ticker.
  const seenPerTicker = new Set();
  const pass1 = [];
  for (const a of articles){
    const k = a.ticker + '|' + normKey(a.headline).slice(0,70);
    if (seenPerTicker.has(k)) continue;
    seenPerTicker.add(k);
    pass1.push(a);
  }

  // ── Accumulate every ticker seen per URL / per headline-sig BEFORE dedup ──
  // Step 0b drops same-URL duplicates (keeping one feed), which would otherwise
  // erase the multi-ticker attribution that theme broadening + general news
  // create. We stash the full ticker set per URL and per headline so the final
  // event can reclaim ALL affected tickers (so a memory story surfaces as
  // SNDK+MU+WDC, not just whichever copy survived dedup).
  const urlTix = new Map(), sigTix = new Map();
  const themedKeys = new Set();   // url/sig keys that came from a theme match
  for (const a of pass1){
    const uk = a.url && !a.url.includes('finnhub.io/api/news') ? stripUrl(a.url) : '';
    const sg = normKey(a.headline).slice(0,60);
    if (uk){ if(!urlTix.has(uk)) urlTix.set(uk,new Set()); urlTix.get(uk).add(a.ticker); if(a.theme) themedKeys.add('u:'+uk); }
    if (sg && sg.length>=8){ if(!sigTix.has(sg)) sigTix.set(sg,new Set()); sigTix.get(sg).add(a.ticker); if(a.theme) themedKeys.add('s:'+sg); }
  }

  // ── Step 0b: cross-ticker dedupe by URL + headline ────────────────────────
  // Precedence: mx/sd/av (relevance-scored) > tt (allowlist filtered) > fh
  pass1.sort((a,b) => {
    // Orca's copies carry no summary, so any other copy of the same story wins.
    const p = {ec:0, mx:0, sd:0, av:0, tg:1, pg:1, tt:2, fh:3, fg:4, gp:5, ou:5};
    return (p[a.feed]??3) - (p[b.feed]??3) || b.ts - a.ts;
  });
  const seenGlobal = new Set();
  const deduped = [];
  for (const a of pass1){
    const urlKey = a.url && !a.url.includes('finnhub.io/api/news') ? stripUrl(a.url) : '';
    const hlKey  = normKey(a.headline).slice(0,70);

    if (urlKey && seenGlobal.has('u:'+urlKey)) continue;
    if (hlKey.length > 12 && seenGlobal.has('h:'+hlKey)) continue;

    if (urlKey)            seenGlobal.add('u:'+urlKey);
    if (hlKey.length > 12) seenGlobal.add('h:'+hlKey);
    deduped.push(a);
  }

  // ── Step 1: cluster by canonical URL (non-Finnhub) ────────────────────
  const events  = new Map();
  const claimed = new Set();
  const urlBuckets = new Map();

  for (let i=0; i<deduped.length; i++){
    const a = deduped[i];
    if (!a.url || a.url.includes('finnhub.io/api/news')) continue;
    const u = stripUrl(a.url);
    if (!u || u.length < 10) continue;
    if (urlBuckets.has(u)){
      urlBuckets.get(u).articles.push(a);
      urlBuckets.get(u).tickers.add(a.ticker);
      claimed.add(i);
    } else if (!claimed.has(i)){
      const ev = { articles:[a], tickers:new Set([a.ticker]) };
      urlBuckets.set(u, ev);
      events.set('u:'+u, ev);
      claimed.add(i);
    }
  }

  // ── Step 2: cluster remaining by headline sig (cross-ticker now ok since deduped) ──
  const sigBuckets = new Map();
  for (let i=0; i<deduped.length; i++){
    if (claimed.has(i)) continue;
    const a = deduped[i];
    const sig = normKey(a.headline).slice(0,60);
    if (!sig || sig.length < 8) continue;
    if (sigBuckets.has(sig)){
      sigBuckets.get(sig).articles.push(a);
      sigBuckets.get(sig).tickers.add(a.ticker);
      claimed.add(i);
    } else {
      const ev = { articles:[a], tickers:new Set([a.ticker]) };
      sigBuckets.set(sig, ev);
      events.set('s:'+sig, ev);
      claimed.add(i);
    }
  }

  // ── Step 3: merge URL clusters into sig clusters ──────────────────────
  for (const [k, ev] of events){
    if (!k.startsWith('u:')) continue;
    const sig = normKey(ev.articles[0].headline).slice(0,60);
    if (sigBuckets.has(sig)){
      const other = sigBuckets.get(sig);
      if (other !== ev){
        ev.articles.push(...other.articles);
        other.tickers.forEach(t => ev.tickers.add(t));
        events.delete('s:'+sig);
      }
    }
  }

  // ── Singletons ────────────────────────────────────────────────────────
  for (let i=0; i<deduped.length; i++){
    if (claimed.has(i)) continue;
    const a = deduped[i];
    events.set('lone:'+i, { articles:[a], tickers:new Set([a.ticker]) });
  }

  // A story one of Orca's units picked stays marked when another copy of it was kept.
  const sigOf = h => normKey(h).slice(0,60);
  const picked = new Set(articles.filter(a => a.feed === 'ou').map(a => sigOf(a.headline)));
  const clustered = [...events.values()].map((ev, idx) => {
    ev.articles.sort((a,b) => b.ts - a.ts);
    const realCount = ev.articles.length;
    // Reclaim every ticker this event's URLs/headlines were attributed to
    // pre-dedup, and flag the event as themed if any contributing copy was a
    // theme (sector) match.
    const tix = new Set(ev.tickers);
    let themed = false;
    for (const a of ev.articles){
      const uk = a.url && !a.url.includes('finnhub.io/api/news') ? stripUrl(a.url) : '';
      const sg = normKey(a.headline).slice(0,60);
      if (uk && urlTix.has(uk)){ urlTix.get(uk).forEach(t=>tix.add(t)); if(themedKeys.has('u:'+uk)) themed=true; }
      if (sg && sigTix.has(sg)){ sigTix.get(sg).forEach(t=>tix.add(t)); if(themedKeys.has('s:'+sg)) themed=true; }
    }
    // Cross-attribution: union in every watchlist name the article TEXT mentions,
    // not just the wire it arrived on — see mentionedTickers(). Added AFTER the
    // feed-attributed ones so candidateTickers[0] (the per-ticker cap key in
    // selectTopEvents, and the raw-fallback primary) still reflects the source.
    if (tix.size < XATTR_MAX_CANDIDATES){
      const scanText = ev.articles.slice(0, 4)
        .map(a => (a.headline||'') + '. ' + (a.summary||'')).join('\n');
      for (const t of mentionedTickers(scanText, wl)){
        if (tix.size >= XATTR_MAX_CANDIDATES) break;
        tix.add(t);
      }
    }
    return {
      id: 'evt_' + idx,
      candidateTickers: [...tix],
      themed,
      sources: ev.articles.slice(0, MAX_SOURCES_PER_EVENT).map(a => ({
        name: a.source, url: a.url, headline: a.headline,
        summary: (a.summary||'').slice(0,500), feed: a.feed,
        apiSentiment: a.apiSentiment, ts: a.ts,
        ...(picked.has(sigOf(a.headline)) ? { pick: true } : {}),
      })),
      sourceCount: realCount,
      ts: ev.articles[0].ts,
    };
  });
  // Step 4: fold differently-worded takes on the same big story into one card.
  return mergeSimilarEvents(clustered);
}

// ─── Gemini analyze (batched) ─────────────────────────────────────────────
// ─── mark a model as quota-blocked for QUOTA_COOLDOWN seconds ────────────
async function markModelBlocked(env, model, ctx){
  try {
    ctx.waitUntil(env.NEWSHUB_CACHE.put('quota_block:'+model, '1', { expirationTtl: QUOTA_COOLDOWN }));
  } catch(e){}
}

// Sentiment is judged PER TICKER. One label per story used to be the only
// verdict, so "Nvidia's board explores replacing its CEO; traders rotate into
// AMD" came back NEUTRAL: bearish NVDA and bullish AMD averaged to nothing, and
// the Summary then called the NVDA point neutral too (2026-11-12). The overall
// sentiment is now the SUBJECT's, and every other ticker gets its own.
const SENTIMENT_RULES = `
SENTIMENT — judge it for each stock on its own, the way that stock will trade on this news:
- sentiment / sentimentScore = the direction for primaryTicker. tickerSentiments = one entry for EVERY additionalTicker, each judged for that stock alone (empty when there are none; the primary's verdict is sentiment itself).
- Rivals often move OPPOSITE to the subject. Never call a story neutral because it is good for one name and bad for another — give each its own sign.
- Never soften to neutral with a mitigating clause ("despite strong demand", "long-term intact"). The near-term trade decides.
- Judge the NEW information in the article. An event reported earlier and restated as background (a CEO exit from days ago, a known lawsuit, last week's downgrade) is already in the price and does not set the verdict; the fresh fact does. A beat-and-raise reported alongside an older negative is BULL for the subject, and the summary leads with the beat.
- Fresh news that cuts both ways (a beat with a soft guide, an upgrade with a PT cut): net them by size; the bigger number decides. The scarier word does not win by default.
- Clearly BEARISH for the subject: CEO/founder ousted, pushed out or a sudden departure; board turmoil; accounting problems, restatements, probes, subpoenas, lawsuits with teeth; guidance cut, miss, profit warning; downgrade or PT cut; lost customer or contract; export ban or sanction hitting it; deal doubt that hurts it; dilution, big insider selling; production halts, recalls, outages.
- Clearly BULLISH for the subject: beat-and-raise, upgrade or PT raise, big contract or customer win, approval, buyback or dividend hike, large insider or CEO buying, deal that lifts it, shortage or price hike it sells into.
- An acquirer paying a rich price is usually bear for the acquirer and bull for the target.
- neutral ONLY when the stock has no plausible near-term direction from this news (routine filings, previews with no new facts, already-priced events).
- score magnitude: 0.7-1.0 thesis-changing (CEO ouster, fraud, guidance shock, transformative deal); 0.4-0.7 material; 0.15-0.4 mild. A neutral is 0.
`;

// "NET=Cloudflare (Cybersecurity)": the company beside the symbol, so the model
// never matches a ticker by its letters.
function tickerMapLine(sectors){
  return Object.entries(sectors).map(([t,s]) => { const n = companyName(t); return n ? `${t}=${n} (${s})` : `${t}=${s}`; }).join(', ');
}
const TICKER_IDENTITY_RULE = `TICKER IDENTITY: a watchlist ticker means ONLY the company named beside it above. Never tag a ticker because its letters look like another company's name or symbol: NET is Cloudflare, not Netflix (NFLX); AMD is not Amdocs; MU is not a music company. A company that is not on the watchlist gets no ticker of its own; tag only the watchlist names the story really affects.`;

function buildGeminiPrompt(events, wl, sectors){
  wl = wl || WATCHLIST; sectors = sectors || SECTORS;
  return `You are a stock market intelligence analyst for an active trader monitoring this watchlist: ${wl.join(', ')}.

Sector map: ${tickerMapLine(sectors)}
${TICKER_IDENTITY_RULE}

TASK: For each news event below, assign the watchlist ticker it is MOST about, write a trader summary, and score its market impact.

RULES:
1. If the headline/summary is directly about a watchlist company → assign that ticker.
2. If multiple watchlist tickers are mentioned, pick the one most central to the story as primaryTicker — and put EVERY OTHER watchlist ticker the story materially affects in additionalTickers. A story is rarely about one name only: a partnership, supply deal, lawsuit, or analyst note names both sides, and BOTH trade on it. Example: "Marvell's deal with Google validates custom silicon" → primaryTicker GOOGL or MRVL, additionalTickers MUST contain the other. Never leave additionalTickers empty when a second watchlist company is named or is a direct party to the event.
2b. candidateTickers is a HINT from our scanner, not a limit on additionalTickers — if the text names a watchlist company that candidateTickers missed, still list it in additionalTickers.
3. INDUSTRY / SUPPLY-CHAIN / COMPETITOR / COMMODITY / MACRO news counts as RELEVANT even when it names NONE of the watchlist companies. A rival's capex cut, a supply glut or shortage, a commodity price swing, an export control, or a sector-wide pricing move directly drives our names — assign it to the affected watchlist ticker(s) in candidateTickers, do NOT mark it NONE. Example: "SK Hynix slows memory expansion" / "Korea memory output cut" → assign MU/SNDK/WDC, it is the REASON those stocks moved.
4. When candidateTickers is non-empty, primaryTicker MUST be one of them unless the story has truly zero connection to any. Only use "NONE" for genuine off-watchlist noise.
5. Analyst upgrades/downgrades, price target changes, earnings previews, product news — ALL keep their ticker even if minor.
6. Be INCLUSIVE — minor relevant article (impactScore 10-20) is better than dropping it.
7. Confirmed termination of consequential merger or acquisition talks is at least important (60). Losing a reported deal premium is bearish for the target. Judge the other party separately and use the reported facts and price reaction. SCORE BY REAL MARKET IMPACT, not by whether the company is named. A sector-wide supply/pricing/policy shift that is actively moving the stock is major-to-critical (impactScore 70-95), even if our company is not in the headline. Do not under-score industry news just because it is indirect.
8. primaryTicker is the story's SUBJECT — the company whose own board, CEO, earnings, guidance, deal, product, lawsuit or rating it is. A rival that merely benefits is an additionalTicker, never the primary. "Nvidia's board explores replacing Jensen Huang; traders rotate into AMD" → primaryTicker NVDA, additionalTickers [AMD].
${SENTIMENT_RULES}${FACT_RULES}${currentFactsRule()}SUMMARY FORMAT — 2-3 concise sentences, trader-focused:
(1) What happened — lead with the subject company; key numbers, price targets, % moves, dollar amounts.
(2) Why it matters + near-term price direction for the subject (e.g. "+2-5% pop", "modest pressure", "neutral until earnings"), and for any additional ticker that moves the other way, say so.
The summary's stated direction MUST agree with sentiment.

Return a JSON array. Each element MUST have: id, summary, sentiment ("bull"|"neutral"|"bear"), sentimentScore, tickerSentiments, impactScore, eventType, primaryTicker, additionalTickers, sectors, relevanceConfidence.

CRITICAL: Return EXACTLY one object for EVERY event id below — never skip or omit any. If an event is irrelevant, still include it with primaryTicker "NONE". The array length MUST equal the number of events provided.

Events:
${JSON.stringify(events.map(ev => ({
  id: ev.id,
  candidateTickers: ev.candidateTickers,
  sources: promptSources(ev).map(s => s.summary ? ({ source: s.name, headline: s.headline, summary: s.summary }) : ({ source: s.name, headline: s.headline })),
  ...(otherHeadlines(ev).length ? { otherHeadlines: otherHeadlines(ev) } : {}),
})), null, 2)}`;
}

// What the AI reads for one event. Until 2026-12-01 it read only the 3 NEWEST
// sources, and a big story's newest copies are the vaguest recaps: BE's +18% day on
// SpaceX's 4.3 GW fuel-cell permit filing went in as "SpaceX Gives Bloom a Major
// Boost" x2 + an unrelated Palo Alto headline, so the card said "could lead to a
// boost" while "Why Did Bloom Energy Stock Jump 18%" and "SpaceX emerges as potential
// major customer" sat unread further down. Now: up to 4 sources with their summary,
// fact-bearing ones first (numbers, %, filing/contract words), and every other
// distinct headline as a one-liner (cheap, and headlines carry the facts).
const FACT_RX = /\d|%|\b(contract|agreement|agreed|signs?|signed|order|orders|filing|filed|files|permit|deal|award|awarded|approv\w*|guidance|beat|miss|upgrade|downgrade|acquir\w*|merger|stake|customer|supply)\b/i;
function factWeight(s){
  const t = (s.headline||'') + ' ' + (s.summary||'');
  return (FACT_RX.test(s.headline||'') ? 2 : 0) + (FACT_RX.test(t) ? 1 : 0) + ((s.summary||'').length > 80 ? 1 : 0);
}
function promptSources(ev){
  const srcs = (ev.sources||[]).map((s, i) => ({ s, i, w: factWeight(s) }));
  srcs.sort((a,b) => b.w - a.w || a.i - b.i);     // ties keep newest-first
  return srcs.slice(0, 4).map(({ s }) => ({ name: s.name, headline: s.headline, summary: (s.summary||'').slice(0,400) }));
}
function otherHeadlines(ev){
  const used = new Set(promptSources(ev).map(s => normKey(s.headline).slice(0,70)));
  const out = [];
  for (const s of (ev.sources||[])){
    const k = normKey(s.headline).slice(0,70);
    if (!k || used.has(k)) continue;
    used.add(k); out.push(s.headline);
    if (out.length >= 6) break;
  }
  return out;
}

// Every model's knowledge stops before today, so left alone it states old facts as current (TradeHub's Analysis,
// 2026-12-13: "Former President Trump" while he is president). Each writing prompt gets today's date and takes
// people's titles from the sources. Mirrors quant-api's todayLine (A1 workers2/quant-api/lib/ai.js).
function currentFactsRule(now){
  const day = new Date(now || Date.now()).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  return `
TODAY is ${day} (US Eastern). Your training data ends before today, so offices, jobs and titles may have changed since then. Describe people, their titles and roles, and events only as the sources state them. Never add a title or status from memory, such as former, current, ex-, outgoing or incoming; if the sources give no title, use the name alone.
`;
}

// How a summary states facts. The AI used to turn a hard fact into a maybe ("could
// lead to a major boost") and say nothing of an 18% move printed in a headline.
const FACT_RULES = `
FACTS — read EVERY source and otherHeadline before writing; the most specific facts win:
- Lead with the concrete event: the document or action (contract, order, regulatory filing, permit, guidance, rating change), the counterparty, and the numbers ($, GW, units, %, price target). Use facts from ANY headline or summary of the event, not just the first.
- If a headline states the stock's move ("jumps 18%", "soars 18%", "falls 9% after hours"), state that move as fact in sentence (1), with the session it happened in when known.
- Say exactly how firm it is, in plain words: "signed/agreed" only when a source says signed, agreed, awarded or ordered; "a filing/permit shows" for regulatory documents; "reportedly"/"Bloomberg reports" for unconfirmed reports; "analysts speculate" for opinion. Never shrink a confirmed fact into "could"/"may", and never inflate a filing, report or rumor into a signed deal.
- If the stock moved 10% or more on this news, impactScore is at least 75.
`;

function buildNIMPrompt(events, wl, sectors){
  wl = wl || WATCHLIST; sectors = sectors || SECTORS;
  const lines = events.map(ev => {
    const src = promptSources(ev).slice(0,3).map(s => `  - [${s.name}] ${s.headline}. ${(s.summary||'').slice(0,200)}`).join('\n');
    const more = otherHeadlines(ev).map(h => `  - ${h}`).join('\n');
    return `EVENT_ID: ${ev.id}\nTICKERS: ${ev.candidateTickers.join(', ')}\nSOURCES:\n${src}${more ? `\nOTHER HEADLINES:\n${more}` : ''}`;
  }).join('\n\n---\n\n');

  return `Watchlist: ${wl.join(', ')}
Sector map: ${tickerMapLine(sectors)}
${TICKER_IDENTITY_RULE}

Analyze each news event below. INDUSTRY / SUPPLY-CHAIN / COMPETITOR / COMMODITY / MACRO news is RELEVANT even when it names none of the watchlist companies — a rival's capex cut, a supply glut/shortage, a commodity move, or an export control drives our names directly. If candidateTickers (TICKERS) is non-empty, primaryTicker MUST be one of them unless there is zero connection; only use "NONE" for true off-watchlist noise. Score by REAL market impact: a sector-wide shift actively moving the stock is major-to-critical (70-95) even if indirect. primaryTicker is the story's SUBJECT (whose CEO/board/earnings/deal/rating it is), not a rival that benefits.
${SENTIMENT_RULES}${FACT_RULES}${currentFactsRule()}For EACH event output one JSON object with EXACTLY these fields:
- id: the EVENT_ID string
- summary: 2-3 concise sentences — (1) what happened with key numbers/PTs, (2) why it matters + near-term price direction
- sentiment: "bull", "neutral", or "bear" — the direction for primaryTicker (the subject company)
- sentimentScore: number from -1.0 to 1.0, same sign as sentiment
- tickerSentiments: array of {ticker, sentiment, score} — one for EACH additionalTicker, each judged for that stock alone ([] when there are none)
- impactScore: integer 0-100 (90+=critical, 75+=major, 60+=important, 40+=notable, 10+=minor)
- eventType: one of earnings/guidance/upgrade/downgrade/merger/regulatory/product/personnel/macro/valuation/other
- primaryTicker: the single most relevant watchlist ticker, or "NONE"
- additionalTickers: EVERY OTHER watchlist ticker the story materially affects — a partnership, supply deal, lawsuit or analyst note names both sides and BOTH trade on it, so list them. Do not leave this empty when a second watchlist company is named or is a direct party. candidateTickers (TICKERS) is a hint, not a limit — include a watchlist name it missed.
- sectors: array of affected sectors
- relevanceConfidence: number 0.0-1.0

Output ONLY a JSON array containing one object per event. No markdown. No explanation. Start with [ end with ].

CRITICAL: You MUST return EXACTLY ${events.length} objects — one for every EVENT_ID listed below, in the same order. Do not skip, merge, or omit any event. If an event seems irrelevant, still include it with primaryTicker "NONE". The array length MUST equal ${events.length}.

EVENTS:
${lines}`;
}

// Build the Gemini request body. v1beta REST needs camelCase keys.
// 2.5 models are *thinking* models — without thinkingBudget:0 they burn the
// output-token budget on reasoning and return MAX_TOKENS with empty content.
// ── Calendar config ─────────────────────────────────────────────────────────
const CAL_TTL        = 12 * 3600;   // 12h cache — macro/earnings calendar barely moves
const CAL_LOCK_TTL   = 120;         // build-lock auto-expiry
// The calendar builds on its own twice a day: 6:30 AM and 12 PM Mountain (Tony,
// 2026-12-18: "6 am and one midday"). Whatever a build gives, healthy, partial or
// degraded, is what plain requests get until the next one; only Force (fresh=1),
// which Tony starts, builds it in between. A degraded build
// (no earnings, or none at all) used to go uncached, so TradeHub's 5-minute morning
// check rebuilt it ~12 times an hour all day (Dec 17-18: account 1's KV writes
// doubled to the 50% alert). It is kept under its own key, so a healthy build for
// the day is still read first. The key carries the day, so the TTL only has to
// outlast it.
const CAL_DEGRADED_TTL = 26 * 3600;
// The CRON holds the calendar lock for its WHOLE invocation — news pre-warm, the
// pause, the calendar build and its retry — not just the build. A client that opens
// TradeHub at 6:01 would otherwise find no lock and no cache and start its own
// calendar build straight into the news pre-warm's Finnhub fan-out, starving both.
// While the lock is held, /calendar answers 202 "building" (or a STALE hit) and the
// client polls / retries on its next tick instead of competing. Auto-expires, so a
// cron that dies mid-flight can't wedge the endpoint.
const CAL_CRON_LOCK_TTL = 600;      // 10 min — covers the 06:30 calendar build + its one retry
const CAL_DAYS_MAX   = 31;          // clamp the lookahead window (front-end asks for 30)
// Grounded-search calendar. gemini-3.5-flash is a thinking model that 429s (low
// grounding quota) or lets thinking eat the small output budget → empty, so it is
// DEMOTED to a trailing fallback; lead with the reliable 2.5-flash. (See the News
// AI_CHAIN note — same lesson applied program-wide.)
// gemini-2.0-flash was retired by Google (404 "no longer available", seen in a
// 2026-11-09 build); gemini-3.1-flash-lite (the news build's primary, highest
// free quota) took its place.
const CAL_MACRO_MODELS = ['gemini-2.5-flash', 'gemini-3.1-flash-lite', 'gemini-3.5-flash'];

// Only these macro releases are accepted (whitelist kills hallucinated junk).
// [regex, category]. First match wins.
const MACRO_WHITELIST = [
  [/\bcpi\b|consumer price/i,                         'inflation'],
  [/\bppi\b|producer price/i,                         'inflation'],
  [/\bpce\b|personal consumption/i,                   'inflation'],
  // Fed. Speaker events used to need the literal word "Fed"/"Federal Reserve" or
  // a title, so a perfectly normal AI phrasing like "Christopher Waller Speech"
  // or "Waller at Reuters NEXT Newsmaker Event" was silently rejected here and
  // never reached the calendar — only Powell and Warsh were known by surname.
  // Now: sitting Board members and reserve-bank presidents are matched by
  // surname, and the set of speaking-event words is much wider (panels, fireside
  // chats, newsmaker appearances — not just "speech"). FED_SPEAKERS needs a look
  // whenever the Board or a reserve bank changes hands; ambiguous surnames that
  // collide with well-known non-Fed names (Cook, Barr, Williams) are deliberately
  // left out and still rely on the "Fed"/title path.
  [/\bfomc\b|fed(eral)? (reserve|funds)|rate decision|powell|warsh|interest rate decision|fomc minutes|jackson hole|semiannual monetary policy|monetary policy report|beige book|(fed|federal reserve|fomc|board of governors)[^.]*(speech|remarks|testimony|speaks|speaking|keynote|panel|discussion|interview|appearance|newsmaker|fireside|town hall|economic outlook)|(chair|vice chair|governor|president)[^.]*(speech|remarks|testimony|speaks|speaking|keynote|panel|discussion|interview|appearance|newsmaker|fireside|town hall)|\b(waller|jefferson|bowman|kugler|miran|logan|goolsbee|musalem|schmid|hammack|collins|bostic|barkin|daly|kashkari|harker|mester|bullard)\b[^.]*(speech|remarks|testimony|speaks|speaking|keynote|panel|discussion|interview|appearance|newsmaker|fireside|town hall|economic outlook)/i, 'fed'],
  [/nonfarm|non-farm|\bnfp\b|jobs report|payroll|unemployment rate/i, 'jobs'],
  [/\bjolts\b|job openings|labor turnover/i,           'jobs'],
  [/\badp\b|adp (national )?employment/i,              'jobs'],
  [/jobless claims|initial claims|continuing claims/i, 'jobs'],
  [/\bgdp\b|gross domestic/i,                          'growth'],
  [/retail sales/i,                                    'growth'],
  [/\bism\b|\bpmi\b|manufacturing index|services index|chicago business barometer/i, 'growth'],
  [/durable goods/i,                                   'growth'],
  [/consumer confidence|conference board/i,            'sentiment'],
  [/michigan|consumer sentiment/i,                     'sentiment'],
  [/housing starts|building permits|existing home|new home sales|home sales/i, 'housing'],
  [/trade balance|trade deficit|international trade/i, 'trade'],
];
function macroCategory(name){
  for (const [re, cat] of MACRO_WHITELIST) if (re.test(name)) return cat;
  return null; // not whitelisted → reject
}

// Market-impact tier for a macro release, by standard consensus (Forex Factory /
// Investing.com-style). high = can move indices; medium = watched; low = minor.
// Order matters: FOMC Minutes (medium) must be tested before FOMC decision (high).
function macroImportance(name){
  const n = name || '';
  if (/fomc minutes/i.test(n)) return 'medium';
  if (/\bcpi\b|consumer price|nonfarm|non-farm|\bnfp\b|jobs report|\bfomc\b|rate decision|powell|\bpce\b|personal consumption|\bgdp\b|gross domestic|\becb\b|european central bank|jackson hole|semiannual|monetary policy report|humphrey/i.test(n)) return 'high';
  if (/\bppi\b|producer price|retail sales|\bjolts\b|job openings|\bism\b|\badp\b|jobless claims|initial claims|consumer confidence|flash pmi|s&p global flash|beige book/i.test(n)) return 'medium';
  // A sitting Chair/Vice-Chair/Governor on the record between meetings routinely
  // repositions the rate path — a single Waller speech moved September hike odds
  // from ~65-70% to ~50% — so these read Med, not the Low they used to.
  if (/chair|vice chair|governor|\bfed\b|federal reserve|waller|jefferson|bowman|kugler|miran/i.test(n)) return 'medium';
  return 'low'; // michigan, chicago pmi, durable goods, housing, home sales, trade, regional-president remarks
}

// ── AUTHORITATIVE macro release calendar ─────────────────────────────────────
// Since 2026-11-09 the official schedules are READ, not typed in. Once a day (the
// 06:30 cron tick, refreshMacroSchedule) the worker fetches each agency's own
// published calendar, checks it, and keeps the result in KV (MS_KEY):
//   CPI, PPI, jobs, JOLTS → FRED's release calendar (the St. Louis Fed mirrors
//                           BLS's schedule; bls.gov refuses automated readers)
//   PCE, GDP              → BEA's calendar feed (.ics), FRED as the cross-check
//   Retail sales          → Census's indicator calendar, FRED as the cross-check
//   Housing starts, new home sales, durable goods, trade → the same Census page
//   FOMC                  → federalreserve.gov's meeting calendar
//   ECB                   → the ECB's Governing Council calendar
// A year counts as OFFICIAL for a release only when its list is complete and
// passes the sanity checks in msCheckList. An official year's dates win over any
// AI answer; a year with no official list yet falls back to grounded Gemini,
// flagged "(approx)" (Est. in Catalysts). Nothing here needs a person each year:
// when an agency publishes next year, the next daily read picks it up, and a date
// an agency moves is followed within a day. macroScheduleStatus says what is not
// official yet or not answering, and TradeHub's Catalysts shows it.
//
// MACRO_BUILTIN is the fallback, used for a year the feed has never completed;
// the feed's own list replaces it. FRED adds BLS's next year late (on January 1,
// 2027 it still had none), so BLS's published 2027 dates are listed here, checked
// on bls.gov and against OMB's schedule of Principal Federal Economic Indicators
// for 2027 (JOLTS is on bls.gov only). Existing home sales are NAR's own list. The
// other lists are the old 2026 table. Note its Jan-Mar 2026 PPI/PCE/GDP/retail dates are
// the pre-shutdown originals, which the agencies moved; the feed has the real ones.
// S&P Global's Flash PMI has no calendar a worker may read (pmi.spglobal.com
// refuses automated readers), so it is built-in for 2026 and AI-estimated after.
const MACRO_BUILTIN = {
  jobs: ['2026-01-09','2026-02-11','2026-03-06','2026-04-03','2026-05-08','2026-06-05','2026-07-02','2026-08-07','2026-09-04','2026-10-02','2026-11-06','2026-12-04',
         '2027-01-08','2027-02-05','2027-03-05','2027-04-02','2027-05-07','2027-06-04','2027-07-02','2027-08-06','2027-09-03','2027-10-08','2027-11-05','2027-12-03'],
  cpi:  ['2026-01-13','2026-02-13','2026-03-11','2026-04-10','2026-05-12','2026-06-10','2026-07-14','2026-08-12','2026-09-11','2026-10-14','2026-11-10','2026-12-10',
         '2027-01-13','2027-02-11','2027-03-10','2027-04-13','2027-05-12','2027-06-10','2027-07-14','2027-08-11','2027-09-14','2027-10-14','2027-11-10','2027-12-10'],
  ppi:  ['2026-01-15','2026-02-19','2026-03-12','2026-04-14','2026-05-14','2026-06-11','2026-07-15','2026-08-13','2026-09-10','2026-10-15','2026-11-13','2026-12-15',
         '2027-01-14','2027-02-12','2027-03-12','2027-04-14','2027-05-13','2027-06-11','2027-07-15','2027-08-10','2027-09-10','2027-10-15','2027-11-12','2027-12-15'],
  pce:  ['2026-01-29','2026-02-26','2026-03-27','2026-04-30','2026-05-28','2026-06-25','2026-07-30','2026-08-26','2026-09-30','2026-10-29','2026-11-25','2026-12-23'],
  gdp:  ['2026-01-29','2026-02-26','2026-03-27','2026-04-30','2026-05-28','2026-06-25','2026-07-30','2026-08-26','2026-09-30','2026-10-29','2026-11-25','2026-12-23'],
  retail: ['2026-01-16','2026-02-17','2026-03-16','2026-04-15','2026-05-15','2026-06-16','2026-07-16','2026-08-14','2026-09-16','2026-10-15','2026-11-17','2026-12-16'],
  fomc: ['2026-01-28','2026-03-18','2026-04-29','2026-06-17','2026-07-29','2026-09-16','2026-10-28','2026-12-09'],
  jolts: ['2026-02-03','2026-05-05','2026-06-02','2026-06-30','2026-08-04','2026-09-01','2026-09-29','2026-11-03','2026-12-01',
          '2027-01-05','2027-02-02','2027-03-09','2027-03-30','2027-05-04','2027-06-02','2027-06-29','2027-08-03','2027-08-31','2027-10-05','2027-11-02','2027-12-01'],
  // Existing home sales: the National Association of Realtors' release schedule.
  existing: ['2027-01-12','2027-02-10','2027-03-09','2027-04-12','2027-05-11','2027-06-08','2027-07-12','2027-08-10','2027-09-09','2027-10-12','2027-11-09','2027-12-09'],
  // S&P Global US Flash PMI: the release weekday varies month to month (no rule).
  flashpmi: ['2026-01-23','2026-02-20','2026-03-24','2026-04-23','2026-05-21','2026-06-23','2026-07-24','2026-08-21','2026-09-23','2026-10-23','2026-11-23','2026-12-16'],
  // ECB monetary-policy decision days (Day 2 of each meeting).
  ecb: ['2026-07-23','2026-09-10','2026-10-29','2026-12-17',
        '2027-02-04','2027-03-18','2027-04-29','2027-06-10','2027-07-22','2027-09-09','2027-10-28','2027-12-16'],
};
const MON_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
// Marquee, pre-scheduled Fed-Chair events with FIXED dates that reliably move
// markets — distinct from ad-hoc FOMC-member speeches (grounded Gemini supplies
// those best-effort). The FOMC press conference (where the Chair speaks) is
// already covered by the FOMC Rate Decision entries, so it's not repeated here.
//   • Jackson Hole = Fed Chair keynote day (Fri) of the KC Fed symposium.
//   • Testimony = semiannual Monetary Policy Report to Congress (House + Senate).
// NOTE: the Fed Chair from May 2026 is Warsh (not Powell) — names kept generic.
// Testimony dates are set ~2 wks ahead by the committees and no agency publishes
// them as a calendar, so only confirmed ones are listed and other years fall back
// to grounded AI.
const FED_CHAIR_EVENTS = [
  { date:'2026-07-14', name:'Fed Chair Semiannual Testimony (House)' },
  { date:'2026-07-15', name:'Fed Chair Semiannual Testimony (Senate)' },
  { date:'2026-08-28', name:'Jackson Hole Symposium — Fed Chair Keynote' },
];

// ══ MACRO SCHEDULE FEED ═══════════════════════════════════════════════════════
const MS_KEY = 'macro:sched:v1';
// Honest identification: these are public calendars read once a day.
const MS_UA = 'A1-Catalysts/1.0 (+https://newshub-api.av1.workers.dev; reads official release calendars once a day)';
const MS_FETCH_TIMEOUT = 15000;
const MS_CHANGE_KEEP_DAYS = 14;     // how long a "this date moved" note is kept
const MS_CHANGE_WARN_DAYS = 7;      // ...and shown
const MS_STALE_DAYS = 2;            // the daily check missing two days running
const MS_SOURCE_DOWN_DAYS = 3;      // a source failing three days running
const MS_REFRESH_MIN_GAP = 3600 * 1000;   // /macro-schedule?refresh=1 at most hourly
// primary: who publishes the schedule. fred: FRED release id (rid), the
// cross-check (or the only machine-readable copy, for BLS's releases).
// minor: a low-impact release; a missing year is estimated without a warning.
// perYear: the fewest releases a complete year can have. Monthly releases come
// 12 times a year; shutdown catch-up years have MORE, never fewer than 11 (JOLTS
// 2026 had 12 on 9 distinct months), so the floor is 11 plus first/last-month
// bounds (msCheckList). FOMC and the ECB meet 8 times a year.
const MS_SERIES = {
  cpi:    { label:'CPI',          primary:'fred',   fred:10,  perYear:11, monthly:true },
  ppi:    { label:'PPI',          primary:'fred',   fred:46,  perYear:11, monthly:true },
  jobs:   { label:'jobs report',  primary:'fred',   fred:50,  perYear:11, monthly:true },
  jolts:  { label:'JOLTS',        primary:'fred',   fred:192, perYear:11, monthly:true },
  pce:    { label:'PCE',          primary:'bea',    fred:54,  perYear:11, monthly:true },
  gdp:    { label:'GDP',          primary:'bea',    fred:53,  perYear:11, monthly:true },
  retail: { label:'retail sales', primary:'census', fred:9,   perYear:11, monthly:true },
  starts:   { label:'housing starts', primary:'census', perYear:11, monthly:true, minor:true },
  newhomes: { label:'new home sales', primary:'census', perYear:11, monthly:true, minor:true },
  durables: { label:'durable goods',  primary:'census', perYear:11, monthly:true, minor:true },
  trade:    { label:'trade balance',  primary:'census', perYear:11, monthly:true, minor:true },
  fomc:   { label:'FOMC',        primary:'fed',              perYear:8,  monthly:false },
  ecb:    { label:'ECB',          primary:'ecb',              perYear:8,  monthly:false, nonUS:true },
};
const MS_SOURCE_NAMES = { fred:'FRED (St. Louis Fed)', bea:'BEA', census:'Census', fed:'the Federal Reserve', ecb:'the ECB' };
// Who a missing year is waiting on, in the words the warning uses.
const MS_AWAIT = { fred:"FRED (BLS's dates)", bea:'BEA', census:'Census', fed:'the Fed', ecb:'the ECB' };
const MS_MONTH_IDX = Object.fromEntries(MON_NAMES.map((m, i) => [m.toLowerCase(), i + 1]));

function msIso(y, m, d){ return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`; }
function msValidIso(y, m, d){ const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; }
// An instant as a New York calendar date (ICS times are UTC).
function msEtDate(ms){
  return new Intl.DateTimeFormat('en-CA', { timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date(ms));
}
function msDecode(s){
  return String(s).replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&#0?39;|&apos;/g,"'").replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>');
}

// ── Parsers. Each returns { rows:[{date, ref?}], err? } or, for multi-series
//    sources, { by:{series:[rows]} }. A parser that finds nothing returns an
//    empty list: the caller treats "page answered but nothing parsed" as a
//    format change, not as "no releases".

// FRED's per-release calendar page (fred.stlouisfed.org/releases/calendar?rid=N&y=Y):
// a bold date header, then one row per release that day, each linking
// /release?rid=N. Dates and links are paired in document order, so styling
// changes don't matter. Only rows for the asked rid and year count.
function msParseFred(html, rid, year){
  const rows = [];
  const re = /(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+([A-Z][a-z]+)\s+(\d{1,2}),\s+(\d{4})|href="\/release\?rid=(\d+)"/g;
  let cur = null, m;
  while ((m = re.exec(html))){
    if (m[1]){
      const mo = MS_MONTH_IDX[m[2].toLowerCase()], y = +m[4], d = +m[3];
      cur = (mo && msValidIso(y, mo, d)) ? msIso(y, mo, d) : null;
    } else if (cur && +m[5] === rid && cur.slice(0,4) === String(year)){
      rows.push({ date: cur });
    }
  }
  // "Releases 1 - 50 of 73": a paged list is not the whole year.
  const pg = /Releases\s+\d+\s*-\s*(\d+)\s+of\s+(\d+)/.exec(html);
  return { rows: msUniqRows(rows), truncated: !!(pg && +pg[2] > +pg[1]) };
}

// BEA's calendar feed: RFC 5545, folded lines, UTC times. GDP rows are the
// national quarterly estimates only ("GDP (Advance Estimate), 3rd Quarter 2026",
// "Gross Domestic Product, 3rd Quarter 2025 (Updated Estimate)"), never GDP by
// state/county/industry. ref carries BEA's own period so the label is right even
// when a release covers two months (shutdown catch-ups).
function msParseBea(ics){
  const text = String(ics).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
  const by = { pce: [], gdp: [] };
  for (const ev of text.split('BEGIN:VEVENT').slice(1)){
    const sm = /\nSUMMARY[^:\n]*:([^\n]*)/.exec('\n' + ev);
    const dm = /\nDTSTART([^:\n]*):(\d{8})(T(\d{6})(Z?))?/.exec('\n' + ev);
    if (!sm || !dm) continue;
    const sum = sm[1].replace(/\\([,;\\])/g, '$1').replace(/\\n/gi, ' ').trim();
    const ds = dm[2];
    let date;
    if (dm[3] && dm[5] === 'Z'){
      const t = Date.UTC(+ds.slice(0,4), +ds.slice(4,6) - 1, +ds.slice(6,8), +dm[4].slice(0,2), +dm[4].slice(2,4));
      date = msEtDate(t);
    } else {
      date = `${ds.slice(0,4)}-${ds.slice(4,6)}-${ds.slice(6,8)}`; // local (America/New_York per the feed) or all-day
    }
    let mm;
    if ((mm = /^Personal Income and Outlays,\s*(.+)$/i.exec(sum))){
      const ref = mm[1].replace(/\s*\d{4}\s*$/, '').trim();
      by.pce.push({ date, ref });
    } else if (/^(GDP|Gross Domestic Product)\b/i.test(sum) && !/\bby (State|County|Industry|Metro)/i.test(sum.split(',')[0]) && (mm = /(1st|2nd|3rd|4th) Quarter(?: and Year)? (\d{4})/i.exec(sum))){
      by.gdp.push({ date, ref: `Q${mm[1][0]} ${mm[2]}` });
    }
  }
  return { by: { pce: msUniqRows(by.pce), gdp: msUniqRows(by.gdp) } };
}

// Census's economic-indicator calendar: a table whose date cell carries a sortable
// key (YYYYMMDDHHMM, Eastern) and whose last column is the period covered.
// { rows } = retail sales; { by } = each release read from this page.
const MS_CENSUS_ROWS = [
  ['retail', /Advance Monthly Sales for Retail/i],
  ['starts', /New Residential Construction/i],
  ['newhomes', /New Residential Sales/i],
  ['durables', /Advance Report on Durable Goods/i],
  ['trade', /U\.S\. International Trade in Goods and Services/i],
];
function msParseCensus(html){
  const by = Object.fromEntries(MS_CENSUS_ROWS.map(([s]) => [s, []])), rows = by.retail;
  for (const tr of String(html).split(/<tr\b/i).slice(1)){
    const hit = MS_CENSUS_ROWS.find(([, re]) => re.test(tr.replace(/\s+/g, ' ')));
    if (!hit) continue;
    const k = /sorttable_customkey="(\d{4})(\d{2})(\d{2})/.exec(tr);
    let date = null;
    if (k && msValidIso(+k[1], +k[2], +k[3])) date = msIso(+k[1], +k[2], +k[3]);
    if (!date){
      const t = /([A-Z][a-z]+)\s+(\d{1,2}),\s+(\d{4})/.exec(tr.replace(/<[^>]+>/g, ' '));
      const mo = t && MS_MONTH_IDX[t[1].toLowerCase()];
      if (mo && msValidIso(+t[3], mo, +t[2])) date = msIso(+t[3], mo, +t[2]);
    }
    if (!date) continue;
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(c => msDecode(c[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim());
    const per = cells.find(c => /^[A-Z][a-z]+ \d{4}$/.test(c) && MS_MONTH_IDX[c.split(' ')[0].toLowerCase()]);
    by[hit[0]].push(per ? { date, ref: per.split(' ')[0] } : { date });
  }
  for (const s of Object.keys(by)) by[s] = msUniqRows(by[s]);
  return { rows: by.retail, by };
}

// federalreserve.gov's FOMC calendar: one panel per year ("2027 FOMC Meetings"),
// each meeting a month cell ("January", "Apr/May") and a date cell ("27-28",
// "16-17*", "30-1"). The decision is announced on the meeting's LAST day. A cell
// without a range ("22 (notation vote)") is not a scheduled meeting.
function msParseFomc(html){
  const out = [];
  const parts = String(html).split(/(\d{4}) FOMC Meetings/);
  for (let i = 1; i + 1 < parts.length; i += 2){
    const year = +parts[i], body = parts[i + 1];
    const re = /fomc-meeting__month[^>]*>\s*(?:<strong>)?\s*([A-Za-z]+(?:\/[A-Za-z]+)?)\s*(?:<\/strong>)?[\s\S]*?fomc-meeting__date[^>]*>\s*([^<]*)</g;
    let m;
    while ((m = re.exec(body))){
      const months = m[1].split('/').map(s => msMonthOf(s));
      const dm = /^(\d{1,2})\s*-\s*(\d{1,2})\*?\s*$/.exec(m[2].trim());
      if (!dm || !months[0]) continue;
      const a = +dm[1], b = +dm[2];
      let mo = months[months.length - 1];
      if (months.length === 1 && b < a) mo = months[0] + 1;        // "30-1" under a single month
      let y = year;
      if (mo > 12){ mo -= 12; y += 1; }
      if (msValidIso(y, mo, b)) out.push({ date: msIso(y, mo, b) });
    }
  }
  return { rows: msUniqRows(out) };
}
function msMonthOf(s){
  const k = String(s).trim().toLowerCase();
  if (MS_MONTH_IDX[k]) return MS_MONTH_IDX[k];
  const i = MON_NAMES.findIndex(n => n.toLowerCase().startsWith(k.slice(0, 3)) && k.length >= 3);
  return i >= 0 ? i + 1 : 0;
}

// The ECB's Governing Council calendar: <dt>DD/MM/YYYY</dt><dd>description</dd>.
// The rate decision is the monetary-policy meeting's final day: "(Day 2)" or the
// one "followed by press conference". Non-monetary meetings never count.
function msParseEcb(html){
  const rows = [];
  const re = /<dt[^>]*>\s*(\d{2})\/(\d{2})\/(\d{4})\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi;
  let m;
  while ((m = re.exec(String(html)))){
    const desc = msDecode(m[4].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!/monetary policy meeting/i.test(desc) || /non-monetary/i.test(desc)) continue;
    if (!/day 2|press conference/i.test(desc)) continue;
    const d = +m[1], mo = +m[2], y = +m[3];
    if (msValidIso(y, mo, d)) rows.push({ date: msIso(y, mo, d) });
  }
  return { rows: msUniqRows(rows) };
}

function msUniqRows(rows){
  const seen = new Map();
  for (const r of rows) if (r && r.date && !seen.has(r.date)) seen.set(r.date, r);
  return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// ── Checks. A list is accepted for a year only when it is believable:
//   • every date is in that year, on a weekday, and (US releases) not a federal
//     holiday — agencies never release on one;
//   • monthly: at least 11 releases, none piled 3+ into one month, starting by
//     February and running into November (so a half-loaded page can't pass);
//   • FOMC/ECB: at least 8 decisions, at least 3 weeks apart.
// Returns { ok, reason }.
function msCheckList(series, year, dates){
  const spec = MS_SERIES[series];
  if (!spec) return { ok:false, reason:'unknown series' };
  const ys = String(year);
  const hol = spec.nonUS ? new Set() : fedHolidaySet(+year);
  for (const d of dates){
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d.slice(0,4) !== ys) return { ok:false, reason:`${d} is not in ${ys}` };
    const w = isoDow(d);
    if (w === 0 || w === 6) return { ok:false, reason:`${d} falls on a weekend` };
    if (hol.has(d)) return { ok:false, reason:`${d} is a federal holiday` };
  }
  if (dates.length < spec.perYear) return { ok:false, reason:`only ${dates.length} dates (a full year has at least ${spec.perYear})`, short:true };
  if (spec.monthly){
    const per = {};
    for (const d of dates){ const k = d.slice(5,7); per[k] = (per[k] || 0) + 1; if (per[k] > 2) return { ok:false, reason:`3 or more releases in ${MON_NAMES[+k-1]}` }; }
    const months = dates.map(d => +d.slice(5,7));
    if (Math.min(...months) > 2 || Math.max(...months) < 11) return { ok:false, reason:'the list does not run from early in the year to the end', short:true };
  } else {
    for (let i = 1; i < dates.length; i++){
      if (dayGapIso(dates[i-1], dates[i]) < 21) return { ok:false, reason:`${dates[i-1]} and ${dates[i]} are under 3 weeks apart` };
    }
  }
  return { ok:true };
}
function dayGapIso(a, b){ return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }

// ── Merge one run into the stored record.
// fetched: { sources:{name:{ok, err}}, lists:{ series:{ year:{ primary:[rows]|null,
//            fred:[rows]|null } } } }   (null = that source did not answer)
// A series-year is replaced only by a list that passes msCheckList. The past part
// of a year comes from the new list where it has one, else from the stored list
// (Census and the ECB only list what is still ahead). A list that fails keeps the
// stored one and files an issue. Returns the new record.
function msMergeRun(prev, fetched, nowMs){
  const today = msEtDate(nowMs);
  const rec = {
    v: 1,
    checkedAt: nowMs,
    sources: {},
    series: {},
    changes: ((prev && prev.changes) || []).filter(c => nowMs - c.at < MS_CHANGE_KEEP_DAYS * 86400000),
    issues: [],
  };
  // Source health carries over: okAt is the last time it answered usefully.
  for (const name of Object.keys(MS_SOURCE_NAMES)){
    const was = (prev && prev.sources && prev.sources[name]) || {};
    const now = fetched.sources[name];
    rec.sources[name] = now && now.ok
      ? { okAt: nowMs, at: nowMs }
      : { okAt: was.okAt || null, at: nowMs, err: (now && now.err) || 'not fetched' };
  }
  const prevSeries = (prev && prev.series) || {};
  for (const series of Object.keys(MS_SERIES)){
    const spec = MS_SERIES[series];
    rec.series[series] = {};
    const years = new Set([...Object.keys(prevSeries[series] || {}), ...Object.keys((fetched.lists[series]) || {})]);
    for (const year of [...years].sort()){
      const old = (prevSeries[series] || {})[year] || null;
      const got = ((fetched.lists[series]) || {})[year] || {};
      // Fill a list's missing past from the stored one (sources that list only
      // what is ahead), then check it.
      const fill = (rows) => {
        if (!rows || !rows.length) return null;
        const have = new Set(rows.map(r => r.date));
        const first = rows[0].date;
        const past = old ? old.dates.filter(d => d < first && d < today && !have.has(d)).map(d => ({ date:d, ref:(old.refs || {})[d] })) : [];
        return msUniqRows([...past, ...rows]);
      };
      const cand = [];
      if (spec.primary !== 'fred' && got.primary) cand.push({ src: spec.primary, rows: fill(got.primary) });
      if (spec.fred && got.fred) cand.push({ src: 'fred', rows: fill(got.fred) });
      let chosen = null;
      const verdicts = [];
      for (const c of cand){
        if (!c.rows) { verdicts.push({ src:c.src, ok:false, reason:'no dates listed', short:true, empty:true }); continue; }
        const v = msCheckList(series, year, c.rows.map(r => r.date));
        verdicts.push({ src:c.src, ...v });
        if (v.ok && !chosen) chosen = c;
      }
      // Agency vs FRED: when both are complete, a future date only one lists is
      // worth a look (the agency's list is used).
      const okC = cand.filter((c, i) => verdicts[i].ok);
      if (okC.length === 2){
        const a = new Set(okC[0].rows.map(r => r.date).filter(d => d >= today));
        const b = new Set(okC[1].rows.map(r => r.date).filter(d => d >= today));
        const onlyA = [...a].filter(d => !b.has(d)), onlyB = [...b].filter(d => !a.has(d));
        if (onlyA.length || onlyB.length) rec.issues.push({ code:'mismatch', series, year, [okC[0].src]: onlyA, [okC[1].src]: onlyB });
      }
      if (chosen){
        const dates = chosen.rows.map(r => r.date);
        const refs = {};
        for (const r of chosen.rows) if (r.ref) refs[r.date] = r.ref;
        // FRED rows carry no period; keep BEA/Census periods learnt earlier for the
        // same dates.
        if (old && old.refs) for (const d of dates) if (!refs[d] && old.refs[d]) refs[d] = old.refs[d];
        rec.series[series][year] = { dates, refs, src: chosen.src, at: nowMs };
        if (old){
          const before = old.dates.filter(d => d >= today), after = dates.filter(d => d >= today);
          const removed = before.filter(d => !after.includes(d)), added = after.filter(d => !before.includes(d));
          if (removed.length || added.length) rec.changes.push({ series, year, removed, added, at: nowMs });
        }
      } else {
        if (old) rec.series[series][year] = old;
        // A source that answered with something unbelievable is an issue. An
        // empty answer for a year nobody has published yet is not: that is the
        // normal state of next year until the agencies publish it.
        for (const v of verdicts){
          if (v.ok) continue;
          if (v.empty) continue;
          if (v.short && !old) { rec.issues.push({ code:'incomplete', series, year, src:v.src, reason:v.reason }); continue; }
          rec.issues.push({ code: v.short ? 'shrank' : 'rejected', series, year, src:v.src, reason:v.reason });
        }
      }
    }
    // Drop years long past (keep last year for January's look-back).
    const minYear = +today.slice(0,4) - 1;
    for (const y of Object.keys(rec.series[series])) if (+y < minYear) delete rec.series[series][y];
  }
  return rec;
}

// Fetch every source for the years that matter (this year and next) and merge.
// ~19 subrequests (FRED: one page per release per year), well inside one cron
// invocation's 50. Never throws: a failed source is recorded on the record.
async function msFetchAll(nowMs, fetchImpl){
  const f = fetchImpl || fetch;
  const today = msEtDate(nowMs);
  const Y = +today.slice(0,4);
  const years = [Y, Y + 1];
  const get = async (url) => {
    const r = await f(url, { headers: { 'User-Agent': MS_UA, 'Accept': 'text/html,text/calendar,*/*' }, signal: AbortSignal.timeout(MS_FETCH_TIMEOUT) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  };
  const sources = {};
  const lists = {};
  const put = (series, year, which, rows) => {
    lists[series] = lists[series] || {};
    lists[series][year] = lists[series][year] || {};
    lists[series][year][which] = rows;
  };
  const byYear = (rows, y) => rows.filter(r => r.date.slice(0,4) === String(y));

  const tasks = [];
  // FRED: every release with a rid, both years.
  const fredJobs = [];
  for (const [series, spec] of Object.entries(MS_SERIES)) if (spec.fred) for (const y of years) fredJobs.push({ series, rid: spec.fred, y });
  tasks.push((async () => {
    let okCur = 0, errs = [];
    await Promise.all(fredJobs.map(async (j) => {
      try {
        const html = await get(`https://fred.stlouisfed.org/releases/calendar?rid=${j.rid}&y=${j.y}`);
        const p = msParseFred(html, j.rid, j.y);
        if (p.truncated){ errs.push(`rid ${j.rid} ${j.y}: paged list`); return; }
        put(j.series, j.y, 'fred', p.rows);
        // FRED says so itself when it lists nothing for a year yet: an answer, not a failure.
        const none = !p.rows.length && /No release dates are available/i.test(html);
        if (j.y === Y && (p.rows.length || none)) okCur++;
        else if (j.y === Y) errs.push(`rid ${j.rid} ${j.y}: no dates found (page format changed?)`);
      } catch(e){ errs.push(`rid ${j.rid} ${j.y}: ${e.message}`); }
    }));
    // FRED answered usefully when every current-year page parsed or said it has no
    // dates yet. Next year's pages are legitimately empty until the agencies publish.
    const curPages = fredJobs.filter(j => j.y === Y).length;
    sources.fred = okCur === curPages ? { ok:true } : { ok:false, err: errs.slice(0, 3).join('; ') || 'no dates found' };
  })());
  tasks.push((async () => {
    try {
      const p = msParseBea(await get('https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics'));
      for (const y of years){ put('pce', y, 'primary', byYear(p.by.pce, y)); put('gdp', y, 'primary', byYear(p.by.gdp, y)); }
      const cur = byYear(p.by.pce, Y).length + byYear(p.by.gdp, Y).length;
      sources.bea = cur ? { ok:true } : { ok:false, err:'no GDP/PCE dates found (feed format changed?)' };
    } catch(e){ sources.bea = { ok:false, err:e.message }; }
  })());
  tasks.push((async () => {
    try {
      const p = msParseCensus(await get('https://www.census.gov/economic-indicators/calendar-listview.html'));
      for (const [s, rows] of Object.entries(p.by)) for (const y of years) put(s, y, 'primary', byYear(rows, y));
      sources.census = p.rows.length ? { ok:true } : { ok:false, err:'no retail-sales dates found (page format changed?)' };
    } catch(e){ sources.census = { ok:false, err:e.message }; }
  })());
  tasks.push((async () => {
    try {
      const p = msParseFomc(await get('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'));
      for (const y of years) put('fomc', y, 'primary', byYear(p.rows, y));
      sources.fed = byYear(p.rows, Y).length ? { ok:true } : { ok:false, err:'no meetings found for this year (page format changed?)' };
    } catch(e){ sources.fed = { ok:false, err:e.message }; }
  })());
  tasks.push((async () => {
    try {
      const p = msParseEcb(await get('https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html'));
      for (const y of years) put('ecb', y, 'primary', byYear(p.rows, y));
      sources.ecb = p.rows.length ? { ok:true } : { ok:false, err:'no rate decisions found (page format changed?)' };
    } catch(e){ sources.ecb = { ok:false, err:e.message }; }
  })());
  await Promise.all(tasks);
  return { sources, lists };
}

async function loadMacroSchedule(env){
  try { return JSON.parse(await env.NEWSHUB_CACHE.get(MS_KEY) || 'null'); } catch(e){ return null; }
}
// The daily read. One KV read, ~19 fetches, one KV write.
async function refreshMacroSchedule(env, nowMs, fetchImpl){
  const now = nowMs || Date.now();
  const prev = await loadMacroSchedule(env);
  const fetched = await msFetchAll(now, fetchImpl);
  const rec = msMergeRun(prev, fetched, now);
  await env.NEWSHUB_CACHE.put(MS_KEY, JSON.stringify(rec));
  return rec;
}

// ── Which dates to use. For each release and year: the feed's official list if
//    it has one, else the built-in table's (2026), else none (AI fills in, Est.).
function msYearsOf(series, rec){
  const out = {};
  for (const d of (MACRO_BUILTIN[series] || [])){ const y = d.slice(0,4); (out[y] = out[y] || { dates:[], refs:{}, src:'builtin' }).dates.push(d); }
  const fed = rec && rec.series && rec.series[series];
  if (fed) for (const [y, v] of Object.entries(fed)) if (v && Array.isArray(v.dates) && v.dates.length) out[y] = { dates: v.dates, refs: v.refs || {}, src: v.src };
  return out;
}
function msOfficial(series, year, rec){ return !!msYearsOf(series, rec)[String(year)]; }
function msDatesOf(series, rec){
  const out = [];
  for (const v of Object.values(msYearsOf(series, rec))) for (const d of v.dates) out.push({ date:d, ref:v.refs[d] || null });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// What an AI-sourced macro name is, so its year can be checked against the
// official lists. null = not a release we schedule (pending home sales,
// speeches...), which AI supplies every year.
function macroSeriesOf(name){
  const n = String(name || '');
  if (/jackson hole/i.test(n)) return 'jackson';
  if (/semiannual|monetary policy report|humphrey/i.test(n)) return 'testimony';
  if (/speech|remarks|speaks|speaking|keynote|panel|discussion|interview|appearance|newsmaker|fireside|town hall/i.test(n)) return null;
  if (/\becb\b|european central bank/i.test(n)) return 'ecb';
  if (/minutes/i.test(n) && /\bfomc\b|\bfed\b|federal reserve/i.test(n)) return 'minutes';
  if (/flash pmi|s&p global flash/i.test(n)) return 'flashpmi';
  if (/chicago pmi|chicago business/i.test(n)) return 'chicago';
  if (/\bism\b/i.test(n)) return 'ism';
  if (/\badp\b/i.test(n)) return 'adp';
  if (/jobless claims|initial claims|continuing claims/i.test(n)) return 'claims';
  if (/\bjolts\b|job openings|labor turnover/i.test(n)) return 'jolts';
  if (/nonfarm|non-farm|\bnfp\b|jobs report|employment situation|payroll/i.test(n)) return 'jobs';
  if (/\bppi\b|producer price/i.test(n)) return 'ppi';
  if (/\bcpi\b|consumer price/i.test(n)) return 'cpi';
  if (/\bpce\b|personal consumption|personal income/i.test(n)) return 'pce';
  if (/\bgdp\b|gross domestic/i.test(n)) return 'gdp';
  if (/retail sales/i.test(n)) return 'retail';
  if (/consumer confidence/i.test(n)) return 'confidence';
  if (/michigan|consumer sentiment/i.test(n)) return 'michigan';
  if (/\bfomc\b|rate decision|fed(eral)? funds|interest rate decision/i.test(n)) return 'fomc';
  if (/housing starts|building permits|new residential construction/i.test(n)) return 'starts';
  if (/new home sales|new residential sales/i.test(n)) return 'newhomes';
  if (/existing[- ]home sales/i.test(n)) return 'existing';
  if (/durable goods/i.test(n)) return 'durables';
  if (/trade balance|trade deficit|international trade/i.test(n) && !/advance|goods trade/i.test(n)) return 'trade';
  return null;
}
// Is this release on this date already supplied exactly (official list or rule)?
function macroCovered(series, date, rec){
  const y = date.slice(0,4);
  switch (series){
    case null: case undefined: return false;
    case 'ism': case 'chicago': case 'confidence': case 'michigan': case 'claims': return true;   // rules (computedMacro)
    case 'adp': return msOfficial('jobs', y, rec);
    case 'minutes': return msOfficial('fomc', addDaysIso(date, -21).slice(0,4), rec);
    case 'flashpmi': case 'existing': return msOfficial(series, y, rec);
    case 'jackson': return FED_CHAIR_EVENTS.some(e => e.date.slice(0,4) === y && /jackson/i.test(e.name));
    case 'testimony': return FED_CHAIR_EVENTS.some(e => e.date.slice(0,4) === y && /testimony/i.test(e.name));
    default: return MS_SERIES[series] ? msOfficial(series, y, rec) : false;
  }
}
// Every release that has a schedule (official or rule). An AI event of one of
// these in a year without an official list is shown, flagged (approx).
const MS_SCHEDULED = new Set([...Object.keys(MS_SERIES), 'existing', 'flashpmi', 'adp', 'minutes', 'jackson', 'testimony']);

// ── What Catalysts should say. Pure: the record, the time, and the window.
// Returns { warnings:[{code, level:'warn'|'info', text}], official:{series:[years]},
//           checkedAt }. Every case that can leave a date wrong or estimated is
// covered; tests/newshub-macro-schedule.test.js walks each one.
function macroScheduleStatus(rec, nowMs, windowDays){
  const today = msEtDate(nowMs);
  const Y = +today.slice(0,4), M = +today.slice(5,7), D = +today.slice(8,10);
  const toD = addDaysIso(today, windowDays || 30);
  const warnings = [];
  const fmtDay = (d) => `${MON_NAMES[+d.slice(5,7)-1].slice(0,3)} ${+d.slice(8,10)}`;
  const label = (s) => (MS_SERIES[s] || {}).label || s;
  const list = (arr) => arr.length <= 1 ? arr.join('') : arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];
  const ago = (ms) => { const d = Math.floor((nowMs - ms) / 86400000); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };

  // 1. The daily check itself.
  if (!rec){
    warnings.push({ code:'feed-missing', level:'warn', text:"The daily check of the official release calendars hasn't run yet, so dates come from the built-in 2026 table and AI estimates." });
  } else if (nowMs - rec.checkedAt > MS_STALE_DAYS * 86400000){
    warnings.push({ code:'feed-stale', level:'warn', text:`The official release calendars were last checked ${ago(rec.checkedAt)} — the daily 6:20 AM (Mountain) check isn't running, so a moved date could be missed.` });
  }
  // 2. Each source. Down = its LAST attempt failed and it hasn't answered for
  //    3 days. (When the whole check stopped running, 1. says so; every source
  //    looking "old" then is not five more problems.)
  if (rec) for (const [name, s] of Object.entries(rec.sources || {})){
    if (!s || !s.err) continue;
    const down = !s.okAt || nowMs - s.okAt > MS_SOURCE_DOWN_DAYS * 86400000;
    if (!down) continue;
    const since = s.okAt ? `since ${fmtDay(msEtDate(s.okAt))}` : 'on any check yet';
    warnings.push({ code:'source-down', level:'warn', source:name, text:`${MS_SOURCE_NAMES[name] || name}'s calendar hasn't answered ${since}${s.err ? ` (${s.err})` : ''}; its last good dates are still used.` });
  }
  // 3. Releases in the next 30 days with no official date (shown as Est.).
  const yearsInWindow = [...new Set([today.slice(0,4), toD.slice(0,4)])];
  const official = {};
  const watched = Object.keys(MS_SERIES).filter(s => !MS_SERIES[s].minor);
  for (const s of Object.keys(MS_SERIES)) official[s] = Object.keys(msYearsOf(s, rec)).sort();
  for (const y of yearsInWindow){
    // Only the part of the window inside year y matters.
    const from = y === today.slice(0,4) ? today : `${y}-01-01`;
    const to = y === toD.slice(0,4) ? toD : `${y}-12-31`;
    const missing = watched.filter(s => !official[s].includes(y) && msExpectedIn(s, from, to));
    if (missing.length) warnings.push({ code:'window-estimated', level:'warn', year:y, series:missing,
      text:`${list(missing.map(label))} ${y} ${missing.length === 1 ? 'date isn\'t' : 'dates aren\'t'} published by the agencies yet (waiting on ${list([...new Set(missing.map(s => MS_AWAIT[MS_SERIES[s].primary]))])}), so ${missing.length === 1 ? 'it shows' : 'they show'} as Est. AI estimates until the official list arrives — that switch is automatic.` });
  }
  // 4. Next year, from mid-November: which lists are still to come. A note, for
  //    each release until 3. takes it over as a warning (its window reaches the
  //    first day that release could fall on).
  if ((M === 11 && D >= 15) || M === 12){
    const ny = String(Y + 1);
    const warned = new Set(warnings.filter(w => w.code === 'window-estimated' && w.year === ny).flatMap(w => w.series));
    const missing = watched.filter(s => !official[s].includes(ny) && !warned.has(s));
    if (missing.length) warnings.push({ code:'next-year-pending', level:'info', year:ny, series:missing,
      text:`${ny} schedule not out yet for ${list(missing.map(label))} (waiting on ${list([...new Set(missing.map(s => MS_AWAIT[MS_SERIES[s].primary]))])}). It's picked up automatically the day it's published.` });
  }
  // 5. What the last run found wrong.
  if (rec) for (const i of (rec.issues || [])){
    if (i.code === 'mismatch'){
      // The agency's list is the one used, so this cannot leave a date wrong; it
      // is a note, and only for dates in the window. FRED also lists revision
      // days the agency files separately (retail sales' annual revision, e.g.
      // Apr 25 2025), which would otherwise show up every year.
      const parts = Object.entries(i).filter(([k, v]) => Array.isArray(v)).map(([k, v]) => [k, v.filter(d => d >= today && d <= toD)]).filter(([, v]) => v.length)
        .map(([k, v]) => `${MS_SOURCE_NAMES[k] || k} alone lists ${list(v.map(fmtDay))}`);
      if (parts.length) warnings.push({ code:'mismatch', level:'info', series:i.series, text:`${label(i.series)} ${i.year}: the agency and FRED disagree — ${parts.join('; ')}. The agency's date is used.` });
    } else if (i.code === 'shrank'){
      warnings.push({ code:'shrank', level:'warn', series:i.series, text:`${label(i.series)} ${i.year}: ${MS_SOURCE_NAMES[i.src] || i.src} now lists ${i.reason.replace(/^only /, 'only ')} — a release may have been postponed. The previous schedule is kept; check the agency's site.` });
    } else if (i.code === 'rejected'){
      warnings.push({ code:'rejected', level:'warn', series:i.series, text:`${label(i.series)} ${i.year}: ${MS_SOURCE_NAMES[i.src] || i.src}'s list was not used (${i.reason}).` });
    } else if (i.code === 'incomplete' && watched.includes(i.series) && !official[i.series].includes(String(i.year)) && (+i.year === Y || (+i.year === Y + 1 && M >= 10))){
      // Only while that year has no official list from anywhere (the built-in
      // table covers 2026's ECB, whose page lists only what is still ahead).
      warnings.push({ code:'incomplete', level:'info', series:i.series, text:`${label(i.series)} ${i.year}: ${MS_SOURCE_NAMES[i.src] || i.src} lists part of the year so far (${i.reason}); waiting for the full list.` });
    }
  }
  // 6. Official dates that moved in the past week (still ahead).
  if (rec) for (const c of (rec.changes || [])){
    if (nowMs - c.at > MS_CHANGE_WARN_DAYS * 86400000) continue;
    const removed = (c.removed || []).filter(d => d >= today), added = (c.added || []).filter(d => d >= today);
    if (!removed.length && !added.length) continue;
    // A date in another year says its year: "FOMC moved from Dec 8 to Nov 17" read as
    // this year's meeting moving into next week, when it was 2027's (2026-11-15).
    const day = (d) => fmtDay(d) + (d.slice(0, 4) === today.slice(0, 4) ? '' : ', ' + d.slice(0, 4));
    let what;
    if (removed.length === 1 && added.length === 1) what = `moved from ${day(removed[0])} to ${day(added[0])}`;
    else what = [removed.length ? `${list(removed.map(day))} dropped` : '', added.length ? `${list(added.map(day))} added` : ''].filter(Boolean).join(', ');
    const later = removed.concat(added).every(d => d > toD);
    warnings.push({ code:'moved', level:'info', series:c.series, text:`${label(c.series)} ${what} on the official schedule (${ago(c.at)}). ${later ? 'Nothing in these 30 days changes.' : 'Catalysts follows it.'}` });
  }
  // Each text reads as a sentence (labels like "jobs report" and "the ECB" lead some).
  for (const w of warnings) w.text = w.text.charAt(0).toUpperCase() + w.text.slice(1);
  return { warnings, official, checkedAt: rec ? rec.checkedAt : null };
}
// Could this release fall between from and to (same year)? Without the year's
// list nobody knows the dates, so this errs towards warning: any stretch of the
// year counts once it reaches the earliest day that release has ever come out
// (monthly ones by the 5th of January — JOLTS/jobs; FOMC and the ECB never meet
// before the 20th of January).
function msExpectedIn(series, from, to){
  const y = from.slice(0,4);
  return to >= (MS_SERIES[series].monthly ? `${y}-01-05` : `${y}-01-20`);
}

// Reference month label: most reports cover the PRIOR month; GDP covers a quarter.
function prevMonthLabel(dateStr){
  const m = parseInt(dateStr.slice(5,7),10) - 1; // 0-based this month
  const pm = (m + 11) % 12; // previous month
  return MON_NAMES[pm];
}
function gdpQuarterLabel(dateStr){
  // BEA releases a given quarter's estimates over the following ~3 months.
  const m = parseInt(dateStr.slice(5,7),10); const y = parseInt(dateStr.slice(0,4),10);
  if (m>=1 && m<=3)  return `Q4 ${y-1}`;
  if (m>=4 && m<=6)  return `Q1 ${y}`;
  if (m>=7 && m<=9)  return `Q2 ${y}`;
  return `Q3 ${y}`;
}
// ── Date helpers for rule-based (computed) releases ──────────────────────────
// UTC-safe (worker runs UTC; all calendar dates are bare YYYY-MM-DD ET dates).
function addDaysIso(iso, n){ const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0,10); }
function isoDow(iso){ return new Date(iso + 'T00:00:00Z').getUTCDay(); } // 0=Sun … 6=Sat

// Federal holidays (BLS/Census/Conference Board are closed these days, which is
// what shifts business-day-anchored releases — NOT the NYSE calendar, which
// differs on Columbus/Veterans Day & Good Friday). Reuses the nth-weekday and
// Sat→Fri / Sun→Mon observance helpers defined for the market-holiday block.
const _fedHolCache = {};
function fedHolidaySet(Y){
  if (_fedHolCache[Y]) return _fedHolCache[Y];
  const s = new Set();
  // New Year's Day. On a Saturday it is observed on Friday Dec 31 of the year
  // BEFORE (mktObserve can't express that: it returned "YYYY-01-00"), so that
  // year's set carries it (last line) and this one has nothing for Jan 1.
  if (mktDow(Y,1,1) !== 6) s.add(mktObserve(Y,1,1,false));
  s.add(mktIso(Y,1,  mktNthDow(Y,1,1,3)));                         // MLK — 3rd Mon Jan
  s.add(mktIso(Y,2,  mktNthDow(Y,2,1,3)));                         // Washington — 3rd Mon Feb
  s.add(mktIso(Y,5,  mktLastDow(Y,5,1)));                          // Memorial — last Mon May
  s.add(mktObserve(Y,6,19,false));                                // Juneteenth
  s.add(mktObserve(Y,7,4,false));                                 // Independence Day
  s.add(mktIso(Y,9,  mktNthDow(Y,9,1,1)));                         // Labor — 1st Mon Sep
  s.add(mktIso(Y,10, mktNthDow(Y,10,1,2)));                        // Columbus — 2nd Mon Oct
  s.add(mktObserve(Y,11,11,false));                               // Veterans Day
  s.add(mktIso(Y,11, mktNthDow(Y,11,4,4)));                        // Thanksgiving — 4th Thu Nov
  s.add(mktObserve(Y,12,25,false));                               // Christmas Day
  if (mktDow(Y+1,1,1) === 6) s.add(mktIso(Y,12,31));               // next New Year's, observed Dec 31
  return (_fedHolCache[Y] = s);
}
function isFedBiz(Y,M,d,hol){ const w = mktDow(Y,M,d); return w>=1 && w<=5 && !hol.has(mktIso(Y,M,d)); }
function nthBusinessDay(Y,M,n){ const hol = fedHolidaySet(Y); const dim = new Date(Date.UTC(Y,M,0)).getUTCDate(); let c=0; for (let d=1; d<=dim; d++){ if (isFedBiz(Y,M,d,hol) && ++c===n) return mktIso(Y,M,d); } return null; }
function lastBusinessDay(Y,M){ const hol = fedHolidaySet(Y); const dim = new Date(Date.UTC(Y,M,0)).getUTCDate(); for (let d=dim; d>=1; d--){ if (isFedBiz(Y,M,d,hol)) return mktIso(Y,M,d); } return null; }

// Michigan Sentiment, [preliminary, final] by month: the survey's own list (data.sca.isr.umich.edu, "2027 Release Dates";
// it posts the next year's each December). It has no fixed rule: "last Friday" put December 2026's final on Christmas Day,
// a week late. A month not listed: the final on the 4th Friday (the 3rd in November and December), the preliminary two
// weeks before, moved off a holiday.
const MICHIGAN_DATES = {
  '2026-11': ['06','20'], '2026-12': ['04','18'],
  '2027-01': ['08','22'], '2027-02': ['12','26'], '2027-03': ['12','25'], '2027-04': ['09','23'], '2027-05': ['07','21'], '2027-06': ['11','25'],
  '2027-07': ['16','30'], '2027-08': ['13','27'], '2027-09': ['10','24'], '2027-10': ['08','22'], '2027-11': ['05','19'], '2027-12': ['03','17'],
};
function michiganDates(Y, M){
  const ym = mktIso(Y,M,1).slice(0,7), listed = MICHIGAN_DATES[ym];
  if (listed) return listed.map(d => ym + '-' + d);
  const final = mktIso(Y, M, mktNthDow(Y,M,5, M >= 11 ? 3 : 4));
  return [addDaysIso(final, -14), final].map(d => { while (fedHolidaySet(+d.slice(0,4)).has(d)) d = addDaysIso(d, -1); return d; });
}

// Rule-based macro releases that follow a fixed scheduling rule, so they're exact
// by construction for every year (Michigan has its own list above). ADP and FOMC Minutes hang off the official
// jobs/FOMC dates, so they exist exactly where those do.
function computedMacro(fromD, toD, rec){
  const out = [];
  const inWin = d => d && d >= fromD && d <= toD;
  const add = (date, name, category, series) => { if (inWin(date)) out.push({ kind:'macro', ticker:null, name, date, category, series }); };
  const y0 = +fromD.slice(0,4), y1 = +toD.slice(0,4);
  for (let Y=y0; Y<=y1; Y++){
    const m0 = (Y===y0) ? +fromD.slice(5,7) : 1;
    const m1 = (Y===y1) ? +toD.slice(5,7)   : 12;
    for (let M=m0; M<=m1; M++){
      const lbl = MON_NAMES[M-1];
      const prevLbl = MON_NAMES[(M+10)%12];
      // ISM: the 1st and 3rd business days of the month; in January, the 2nd and 4th.
      add(nthBusinessDay(Y,M, M===1 ? 2 : 1), `${prevLbl} ISM Manufacturing PMI`, 'growth', 'ism');
      add(nthBusinessDay(Y,M, M===1 ? 4 : 3), `${prevLbl} ISM Services PMI`,      'growth', 'ism');
      add(mktIso(Y,M,mktLastDow(Y,M,2)), `${lbl} Consumer Confidence`, 'sentiment', 'confidence'); // last Tue
      const [prelim, final] = michiganDates(Y, M);
      add(prelim, `${lbl} Michigan Sentiment (Prelim)`, 'sentiment', 'michigan');
      add(final,  `${lbl} Michigan Sentiment (Final)`,  'sentiment', 'michigan');
      add(lastBusinessDay(Y,M), `${lbl} Chicago PMI`, 'growth', 'chicago'); // last business day
    }
  }
  // ADP National Employment — the Wednesday immediately preceding each NFP
  // (usually 2 days before a Friday NFP; 1 day before in holiday-shifted weeks).
  for (const { date:d, ref } of msDatesOf('jobs', rec)){ let adp = addDaysIso(d, -1); while (isoDow(adp) !== 3) adp = addDaysIso(adp, -1); add(adp, `${ref || prevMonthLabel(d)} ADP Employment`, 'jobs', 'adp'); }
  // FOMC Minutes — released exactly 3 weeks after each rate decision (a Wednesday).
  for (const { date:d } of msDatesOf('fomc', rec)){ add(addDaysIso(d, 21), 'FOMC Minutes', 'fed', 'minutes'); }
  // Initial Jobless Claims — Thursdays; the Labor Department moves the release to
  // the day before when Thursday is a federal holiday (Thanksgiving, a Thursday
  // Christmas / New Year's / July 4th / Juneteenth / Veterans Day).
  for (let d = fromD; d <= toD; d = addDaysIso(d, 1)){
    if (isoDow(d) !== 4) continue;
    let rel = d === '2026-12-24' ? '2026-12-23' : d;   // moved that once for Christmas Eve, which is not a federal holiday
    while (fedHolidaySet(+rel.slice(0,4)).has(rel) || isoDow(rel) === 0 || isoDow(rel) === 6) rel = addDaysIso(rel, -1);
    add(rel, 'Initial Jobless Claims', 'jobs', 'claims');
  }
  return out;
}

// Build authoritative events that fall within [fromD, toD]. rec = the stored
// schedule (loadMacroSchedule); null falls back to the built-in table.
function authoritativeMacro(fromD, toD, rec){
  const out = [];
  const inWin = d => d >= fromD && d <= toD;
  const add = (date, name, category, series) => { if (inWin(date)) out.push({ kind:'macro', ticker:null, name, date, category, series }); };
  // BEA/Census name the period themselves (a shutdown catch-up PCE covered
  // "October and November"); FRED rows don't, so the usual prior-month rule.
  for (const { date:d, ref } of msDatesOf('jobs', rec))   add(d, `${ref || prevMonthLabel(d)} Jobs Report (NFP)`, 'jobs', 'jobs');
  for (const { date:d, ref } of msDatesOf('cpi', rec))    add(d, `${ref || prevMonthLabel(d)} CPI Report`, 'inflation', 'cpi');
  for (const { date:d, ref } of msDatesOf('ppi', rec))    add(d, `${ref || prevMonthLabel(d)} PPI Report`, 'inflation', 'ppi');
  for (const { date:d, ref } of msDatesOf('pce', rec))    add(d, `${ref || prevMonthLabel(d)} PCE Report`, 'inflation', 'pce');
  for (const { date:d, ref } of msDatesOf('gdp', rec))    add(d, `${ref || gdpQuarterLabel(d)} GDP`, 'growth', 'gdp');
  for (const { date:d, ref } of msDatesOf('retail', rec)) add(d, `${ref || prevMonthLabel(d)} Retail Sales`, 'growth', 'retail');
  for (const { date:d, ref } of msDatesOf('starts', rec))   add(d, `${ref || prevMonthLabel(d)} Housing Starts`, 'housing', 'starts');
  for (const { date:d, ref } of msDatesOf('newhomes', rec)) add(d, `${ref || prevMonthLabel(d)} New Home Sales`, 'housing', 'newhomes');
  for (const { date:d, ref } of msDatesOf('existing', rec)) add(d, `${ref || prevMonthLabel(d)} Existing Home Sales`, 'housing', 'existing');
  for (const { date:d, ref } of msDatesOf('durables', rec)) add(d, `${ref || prevMonthLabel(d)} Durable Goods Orders`, 'growth', 'durables');
  // Trade covers the second month before its release.
  for (const { date:d, ref } of msDatesOf('trade', rec))    add(d, `${ref || prevMonthLabel(addDaysIso(d.slice(0,8) + '01', -1))} Trade Balance`, 'trade', 'trade');
  for (const { date:d } of msDatesOf('fomc', rec))        add(d, 'FOMC Rate Decision', 'fed', 'fomc');
  // JOLTS — released ~5-6 weeks after its reference month; label that month.
  for (const { date:d } of msDatesOf('jolts', rec))       add(d, `${MON_NAMES[+addDaysIso(d,-38).slice(5,7)-1]} JOLTS Job Openings`, 'jobs', 'jolts');
  // Flash PMI reports the CURRENT month (preliminary), so label with the RELEASE month.
  for (const { date:d } of msDatesOf('flashpmi', rec))    add(d, `${MON_NAMES[+d.slice(5,7)-1]} S&P Global Flash PMI`, 'growth', 'flashpmi');
  // ECB rate decisions (non-US) and marquee Fed-Chair events.
  for (const { date:d } of msDatesOf('ecb', rec))         add(d, 'ECB Rate Decision', 'ecb', 'ecb');
  for (const e of FED_CHAIR_EVENTS)                      add(e.date, e.name, 'fed', /jackson/i.test(e.name) ? 'jackson' : 'testimony');
  // Rule-based releases (ISM, Consumer Confidence, Michigan, Chicago PMI, ADP,
  // FOMC Minutes, jobless claims) — computed, exact by construction.
  out.push(...computedMacro(fromD, toD, rec));
  return out;
}

// AI (grounded Gemini) macro next to the authoritative list. For every release
// that has a schedule (official list or rule), AI's version is DROPPED in a year
// that schedule covers (the real date wins) and KEPT, flagged "(approx)", in a
// year it doesn't yet (e.g. next year before the agency publishes) — so the
// calendar still has the release, visibly not yet verified. Releases nobody
// schedules (pending home sales, speeches) come
// from AI every year, unflagged. Returns the AI events to add.
function mergeAiMacro(authMacro, aiMacro, rec){
  const authKey = new Set(authMacro.map(e => e.category + '|' + e.date));
  const extra = [];
  for (const e of (aiMacro || [])){
    const series = macroSeriesOf(e.name);
    if (macroCovered(series, e.date, rec)) continue;
    // Already covered exactly. Keyed by category+date, which is right for data
    // releases (one CPI per day) but wrong for speakers: officials talk ON macro
    // days, so an FOMC Minutes or rate-decision entry would swallow every Fed
    // speech sharing that date. Speaker events are exempt from the collision.
    const isSpeaker = /speech|remarks|testimony|speaks|speaking|keynote|panel|discussion|interview|appearance|newsmaker|fireside|town hall/i.test(e.name);
    if (!isSpeaker && authKey.has(e.category + '|' + e.date)) continue;
    if (series && MS_SCHEDULED.has(series)) {
      extra.push({ ...e, series, approx: true, name: /\(approx\)/i.test(e.name) ? e.name : (e.name + ' (approx)') });
    } else {
      extra.push(e);
    }
  }
  return extra;
}
// { series: [years with an official list] } for every scheduled release; ADP and
// FOMC Minutes follow the jobs and FOMC lists they are derived from.
function macroOfficialYears(rec){
  const o = {};
  for (const s of [...Object.keys(MS_SERIES), 'existing', 'flashpmi']) o[s] = Object.keys(msYearsOf(s, rec)).sort();
  o.adp = o.jobs;
  o.minutes = o.fomc;
  return o;
}

// Today / +N days as YYYY-MM-DD in America/New_York (worker runs UTC).
function etDateStr(offsetDays = 0){
  const now = new Date(Date.now() + offsetDays * 86400000);
  // en-CA gives YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(now);
}

// ── Earnings via Finnhub /calendar/earnings ──────────────────────────────────
// PER-SYMBOL queries (not one bulk call). The bulk /calendar/earnings response is
// hard-capped at ~1500 rows, so for a 30-day window across ALL US names our
// watchlist tickers fall past the cap and silently vanish (this is exactly why
// newly-added names like TSM returned NO earnings). Querying &symbol=<ticker>
// returns only that name's report and is immune to the cap, so ANY ticker in the
// Control watchlist gets its earnings fetched. Bounded concurrency keeps us under
// Finnhub's 60 req/min; the whole endpoint is cached 12h so this runs rarely.
// ── One earnings date per ticker ─────────────────────────────────────────────
// The sources disagree by a day or so on reports not yet confirmed, and merging
// them by ticker+date published BOTH: TSLA on Oct 20 (Finnhub) and Oct 21
// (Nasdaq), SCCO on Oct 26 and 27 (2026-10-13). A company reports once a
// quarter and the window is 30 days, so a ticker gets ONE date:
//   1. the date the most sources agree on (2+ is what `confirmed` means);
//   2. on a tie, Nasdaq's, then Finnhub's, then AlphaVantage's. Nasdaq lists a
//      company's announced date as soon as it is out; Finnhub keeps serving its
//      estimate (Tesla announced Oct 21 on Oct 2; Finnhub still said Oct 20);
//   3. then the earlier date.
// `sources` rides along so the front-end can apply the same rule.
// A Google-searched date ('ai') is ONE vote. When the search says the company
// announced it, 'ai-confirmed' rides along as a marker, not a vote: it ranks the
// date above a lone Finnhub/AlphaVantage estimate but never above Nasdaq (the
// search once called NVDA's Nov 17 "announced" while Nasdaq listed Nov 18,
// NVIDIA's usual Wednesday).
const EARN_SRC_RANK = { nasdaq: 3, 'ai-confirmed': 2.5, finnhub: 2, av: 1, ai: 0.5 };
function pickEarningsDates(earnMap, dateVotes){
  const best = new Map();   // ticker → { ev, votes, rank }
  for (const [key, ev] of earnMap){
    const srcs = [...(dateVotes.get(key) || [])];
    const cand = { ev, votes: srcs.filter(s => s !== 'ai-confirmed').length, rank: Math.max(0, ...srcs.map(s => EARN_SRC_RANK[s] || 0)) };
    ev.confirmed = cand.votes >= 2;
    ev.sources = srcs.sort();
    const cur = best.get(ev.ticker);
    if (!cur || cand.votes > cur.votes || (cand.votes === cur.votes && (cand.rank > cur.rank
        || (cand.rank === cur.rank && ev.date < cur.ev.date)))) best.set(ev.ticker, cand);
  }
  return [...best.values()].map(c => c.ev);
}

// ── Which tickers Finnhub is asked about (Quant Batch 2 B2, 2026-11-20) ─────────
// Finnhub is per-symbol (above), so a 40-ticker followed list (Tony's Webull Main)
// would take 40 of the build's 50 subrequests beside Nasdaq's ~22 pages. Nasdaq (every
// US report, by date) and AlphaVantage (one bulk call) run FIRST; Finnhub is then
// asked only about tickers those two do not already agree on, within what is left of the
// budget: first the ones only ONE source dates (Finnhub's vote confirms them, dropping the
// EST tag), then those with no date at all (most report nothing in a 30-day window). A ticker left out simply has one
// vote less this build (never a removal: the front-end removes only what every
// source answered for).
// Reserve = the worst case of everything else in a build: AV 1, the macro search up to 3 (it steps down
// Gemini models on a 429), the AI earnings search up to 2, the push to Firebase 1, one spare.
const EARN_SUBREQ_TOTAL = 50, EARN_SUBREQ_RESERVE = 8;
function earnFinnhubTargets(wl, nasEarn, avEarn, budget){
  const dates = new Map();   // ticker → Map(date → Set(src))
  const add = (src, e) => { if (!e || !e.ticker || !e.date) return; if (!dates.has(e.ticker)) dates.set(e.ticker, new Map()); const m = dates.get(e.ticker); if (!m.has(e.date)) m.set(e.date, new Set()); m.get(e.date).add(src); };
  for (const e of nasEarn || []) add('nasdaq', e);
  for (const e of avEarn || []) add('av', e);
  const agreed = (t) => [...(dates.get(t) || new Map()).values()].some((srcs) => srcs.size >= 2);
  const none = wl.filter((t) => !dates.has(t)), one = wl.filter((t) => dates.has(t) && !agreed(t));
  return [...one, ...none].slice(0, Math.max(0, budget));
}

async function fetchEarningsCalendar(wl, env, fromD, toD, diag, cov){
  if (!env.FINNHUB_KEY){ diag&&diag.push('finnhub: NO KEY'); return []; }
  const out = [];
  const CONC = 6;
  let idx = 0, httpErr = 0;
  async function drain(){
    while (idx < wl.length){
      const sym = wl[idx++];
      try {
        const r = await fetch(`https://finnhub.io/api/v1/calendar/earnings?from=${fromD}&to=${toD}&symbol=${encodeURIComponent(sym)}&token=${env.FINNHUB_KEY}`);
        if (!r.ok){ httpErr++; continue; }
        const j = await r.json();
        const rows = Array.isArray(j.earningsCalendar) ? j.earningsCalendar : [];
        if (cov) cov.finnhubSyms.push(sym);
        for (const e of rows){
          const esym = (e.symbol || sym).toUpperCase();
          if (esym !== sym) continue;                       // symbol-scoped, but guard anyway
          if (!e.date || e.date < fromD || e.date > toD) continue;
          // hour: 'bmo' before-open | 'amc' after-close | 'dmh' during
          const when = (e.hour || '').toLowerCase();
          out.push({
            kind: 'earnings',
            ticker: sym,
            name: `${sym} Earnings`,
            date: e.date,
            category: 'earnings',
            when: when || null,
            epsEst: (e.epsEstimate ?? null),
          });
        }
      } catch(e){ httpErr++; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONC, wl.length) }, drain));
  diag&&diag.push('finnhub: '+out.length+' earnings across '+wl.length+' symbols (per-symbol'+(httpErr?', '+httpErr+' errs':'')+')');
  return out;
}

// ── Earnings cross-check via AlphaVantage EARNINGS_CALENDAR ───────────────────
// Second independent source. Returns a bulk CSV of expected report dates for the
// next ~3 months; we filter to the watchlist + window. With Nasdaq it decides which
// tickers Finnhub is still asked about (earnFinnhubTargets), and its date is one vote.
// Free tier is ~25 req/day — fine since /calendar is cached 12h.
async function fetchEarningsAlphaVantage(wl, env, fromD, toD, diag, cov){
  if (!env.ALPHAVANTAGE_KEY){ diag&&diag.push('av-earn: NO KEY'); return []; }
  try {
    const r = await fetch(`https://www.alphavantage.co/query?function=EARNINGS_CALENDAR&horizon=3month&apikey=${env.ALPHAVANTAGE_KEY}`);
    if (!r.ok){ diag&&diag.push('av-earn: HTTP '+r.status); return []; }
    const csv = await r.text();
    // Rate-limit / info responses come back as JSON, not CSV.
    if (csv.trimStart().startsWith('{')){ diag&&diag.push('av-earn: non-csv (rate/info)'); return []; }
    const set = new Set(wl);
    const out = [];
    const lines = csv.split('\n');
    for (let i = 1; i < lines.length; i++){       // skip header row
      const line = lines[i];
      const c = line.indexOf(',');
      if (c < 0) continue;
      const sym = line.slice(0, c).trim().toUpperCase();
      if (!set.has(sym)) continue;
      // First YYYY-MM-DD on the line is reportDate (name field may contain commas).
      const m = line.match(/\d{4}-\d{2}-\d{2}/);
      const date = m ? m[0] : null;
      if (!date || date < fromD || date > toD) continue;
      out.push({ ticker: sym, date });
    }
    // A header-only CSV is an empty answer, not "none of these report", so it
    // does not count as AV having answered (same rule as Nasdaq's empty pages).
    if (cov) cov.av = lines.filter(l => /\d{4}-\d{2}-\d{2}/.test(l)).length > 0;
    diag&&diag.push('av-earn: '+out.length+' in-window matches');
    return out;
  } catch(e){ diag&&diag.push('av-earn: EXC '+e.message); return []; }
}

// ── Earnings via Nasdaq calendar (covers foreign ADRs Finnhub/AV miss) ────────
// Finnhub + AlphaVantage are US-domestic-focused and OMIT foreign ADRs that file
// a 6-K instead of a 10-Q — TSM, BABA, NVS, etc. returned NO earnings from either.
// Nasdaq's public earnings calendar DOES list them. It's per-DATE (no range, no
// symbol filter), so we scan the weekdays in the window and filter to the
// watchlist. No API key — just needs a User-Agent. Bounded concurrency; the whole
// /calendar endpoint is 12h-cached so this scan runs rarely. If Nasdaq blocks the
// request the source simply returns [] and Finnhub/AV still stand.
async function fetchEarningsNasdaq(wl, env, fromD, toD, diag, cov){
  const set = new Set(wl);
  const dates = [];
  for (let t = Date.parse(fromD+'T00:00:00Z'); t <= Date.parse(toD+'T00:00:00Z'); t += 86400000){
    const dow = new Date(t).getUTCDay();
    if (dow === 0 || dow === 6) continue;                 // markets closed → no reports
    dates.push(new Date(t).toISOString().slice(0,10));
  }
  const out = [];
  const CONC = 6;
  let ok = 0;
  // A date that fails is a HOLE, not "nobody reports that day": foreign ADRs like
  // TSM come from Nasdaq alone, so one aborted page silently drops their earnings
  // from the whole build (TSM vanished from Catalysts this way, 2026-10). Failed
  // dates get a second pass, and the dates that really answered are reported in
  // `cov.nasdaqDates` so the front-end can tell "not listed" from "never checked".
  // Nasdaq DOWN (2026-12-21/22: every page hung to its timeout, from the PC as well): the first
  // round all failing means the rest will too. Stop there and skip the second pass, so the
  // pages it would have burned (46 of the build's 50) stay with Finnhub, which still answers.
  const dead = () => !ok && misses >= CONC;
  let misses = 0;
  async function scan(list){
    const failed = [];
    let idx = 0;
    async function drain(){
      while (idx < list.length){
        if (dead()){ failed.push(...list.slice(idx)); idx = list.length; break; }
        const date = list[idx++];
        if (cov) cov.nasdaqTries = (cov.nasdaqTries || 0) + 1;   // each page is one of the build's 50 subrequests
        try {
          const r = await fetch(`https://api.nasdaq.com/api/calendar/earnings?date=${date}`, {
            headers: { 'User-Agent': 'tradehub-newshub/1.0', 'Accept': 'application/json' },
            signal: AbortSignal.timeout(8000),
          });
          if (!r.ok){ failed.push(date); misses++; continue; }
          const j = await r.json();
          const rows = ((j && j.data) || {}).rows || [];
          ok++;
          // An empty page proves nothing (a quiet day and a blocked answer look the
          // same), so only a date that listed SOMEONE counts as covered.
          if (rows.length && cov) cov.nasdaqDates.push(date);
          for (const row of rows){
            const sym = (row.symbol || '').toUpperCase();
            if (!set.has(sym)) continue;
            const tm = (row.time || '').toLowerCase();
            const when = tm.includes('pre-market') ? 'bmo' : tm.includes('after-hours') ? 'amc' : null;
            const epsRaw = String(row.epsForecast || '').replace(/[^0-9.\-]/g,'');
            out.push({ ticker: sym, date, when, epsEst: epsRaw ? parseFloat(epsRaw) : null });
          }
        } catch(e){ failed.push(date); misses++; }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONC, list.length) }, drain));
    return failed;
  }
  let failed = await scan(dates);
  if (failed.length && !dead()) failed = await scan(failed);
  if (cov) cov.nasdaqFailed = failed.slice().sort();
  diag&&diag.push('nasdaq: '+out.length+' earnings across '+ok+'/'+dates.length+' dates'+(failed.length?', still failing: '+failed.join(' '):''));
  return out;
}

// ── Macro via grounded Gemini (Google Search) ────────────────────────────────
// Grounding can't be combined with responseSchema, so we ask for a JSON array in
// the text and parse + salvage it, then hard-filter against the whitelist+window.
// The window's macro answer barely changes within a day, and each build is close
// to Cloudflare's 50 subrequests (Nasdaq per weekday + Finnhub on what is left), so
// it is searched once per window and reused — which is what pays for the
// earnings search (fetchEarningsAI) on the same budget.
async function fetchMacroCalendarCached(env, fromD, toD, diag){
  const key = 'cal:macro:' + fromD + ':' + toD;
  try { const c = await env.NEWSHUB_CACHE.get(key); if (c){ diag&&diag.push('macro: from cache'); return JSON.parse(c); } } catch(e){}
  const out = await fetchMacroCalendar(env, fromD, toD, diag);
  if (out && out.length) await env.NEWSHUB_CACHE.put(key, JSON.stringify(out), { expirationTtl: CAL_TTL }).catch(()=>{});
  return out;
}

async function fetchMacroCalendar(env, fromD, toD, diag){
  const prompt =
`You are a financial calendar API. Using Google Search, list scheduled US macroeconomic data releases and Federal Reserve events between ${fromD} and ${toD} (inclusive), US Eastern dates.

Include ONLY these release types if they fall in the window: CPI, PPI, PCE, FOMC rate decision / Fed meeting, FOMC Minutes, Nonfarm Payrolls (jobs report), ADP Employment, JOLTS Job Openings, weekly Initial Jobless Claims, GDP, Retail Sales, ISM/PMI, S&P Global Flash PMI, Durable Goods, Consumer Confidence, Michigan Consumer Sentiment, Housing Starts, Building Permits, Existing Home Sales, New Home Sales, Trade Balance, officially-scheduled Federal Reserve Chair/Vice-Chair/Governor speeches and testimony (incl. semiannual Monetary Policy Report to Congress and the Jackson Hole symposium).

Federal Reserve speaking events count even when they are one-off appearances announced only days ahead — conference keynotes, moderated panels, fireside chats and newsmaker interviews, not just formal speeches and Congressional testimony. Include every sitting Governor and reserve-bank President, not only the Chair.

Name every Fed speaking event in exactly this form so it is machine-readable: "Fed <Title> <Surname> Speech" — for example "Fed Governor Waller Speech", "Fed Chair Warsh Testimony", "Fed President Williams Remarks". Never return a Fed speaker event under a bare personal name.

Return ONLY a JSON array, no prose, no markdown fences. Each item:
{"name":"<official release name incl. month/period, e.g. 'May CPI Report'>","date":"YYYY-MM-DD"}

Use the real published schedule. If unsure of an exact date, omit that item. Dates must be within ${fromD}..${toD}.`;

  for (const model of CAL_MACRO_MODELS){
    if (await groundBlocked(env, model)){ diag&&diag.push(model+': KV-blocked'); continue; }
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_KEY}`;
      // Minimize thinking so the JSON isn't starved (3.x → thinkingLevel low; 2.5 →
      // thinkingBudget 0). gemini-3.5-flash still thinks heavily, so give it a much
      // larger output budget when reached so it doesn't return empty.
      const gc = { temperature: 0.1, maxOutputTokens: model === 'gemini-3.5-flash' ? 8192 : 2048 };
      if (model.startsWith('gemini-3')) gc.thinkingConfig = { thinkingLevel: 'low' };
      else if (model.startsWith('gemini-2.5')) gc.thinkingConfig = { thinkingBudget: 0 };
      const body = JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],            // grounding
        generationConfig: gc,
      });
      const r = await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body, signal: AbortSignal.timeout(20000) });
      if (r.status === 429){
        await env.NEWSHUB_CACHE.put(groundBlockKey(model), '1', { expirationTtl: QUOTA_COOLDOWN }).catch(()=>{});
        diag&&diag.push(model+': 429 quota');
        continue;
      }
      if (!r.ok){ const eb=(await r.text()).slice(0,300); diag&&diag.push(model+': HTTP '+r.status+' '+eb); continue; }
      const j = await r.json();
      let text = j.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('') || '';
      text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
      diag&&diag.push(model+': raw='+text.slice(0,400));
      let arr = null;
      try { arr = JSON.parse(text); } catch(e){ arr = salvageJsonArray(text); }
      if (!Array.isArray(arr) || !arr.length){ diag&&diag.push(model+': 0 items'); continue; }

      const seen = new Set();
      const out = [];
      for (const it of arr){
        const name = (it && it.name || '').toString().trim();
        const date = (it && it.date || '').toString().trim();
        if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        if (date < fromD || date > toD) continue;     // window clamp
        const cat = macroCategory(name);
        if (!cat) continue;                            // whitelist gate
        const k = name.toLowerCase()+'|'+date;
        if (seen.has(k)) continue; seen.add(k);
        out.push({ kind:'macro', ticker:null, name, date, category:cat });
      }
      diag&&diag.push(model+': kept '+out.length);
      if (out.length) return out;
    } catch(e){ diag&&diag.push(model+': EXC '+e.message); }
  }
  return [];
}

// ── US market holidays (NYSE/Nasdaq) — COMPUTED, never needs updating ─────────
// Full closures + half-days (1 PM ET early close), derived from NYSE rules:
// nth-weekday-of-month, Easter computus for Good Friday, and Sat→Fri / Sun→Mon
// observance (New Year is NOT observed when it lands on a Saturday). Surfaced as
// calendar events so Catalysts + both TaskHubs show which days the market is
// closed and why. Mirror of the same logic in tradehub.html (market clock).
function mktDow(y,m,d){return new Date(Date.UTC(y,m-1,d)).getUTCDay();}
function mktNthDow(y,m,wd,n){let c=0;for(let d=1;d<=31;d++){if(mktDow(y,m,d)===wd&&++c===n)return d;}return null;}
function mktLastDow(y,m,wd){const dim=new Date(Date.UTC(y,m,0)).getUTCDate();for(let d=dim;d>=1;d--)if(mktDow(y,m,d)===wd)return d;}
function mktIso(y,m,d){return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;}
function mktEaster(Y){const a=Y%19,b=Math.floor(Y/100),c=Y%100,d=Math.floor(b/4),e=b%4,f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d-g+15)%30,i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451);return [Math.floor((h+l-7*m+114)/31),((h+l-7*m+114)%31)+1];}
function mktObserve(y,m,d,isNY){const w=mktDow(y,m,d);if(w===6)return isNY?null:mktIso(y,m,d-1);if(w===0)return mktIso(y,m,d+1);return mktIso(y,m,d);}
function mktComputeYear(Y){
  const H={},HD={};
  const ny=mktObserve(Y,1,1,true); if(ny)H[ny]="New Year's Day";
  H[mktIso(Y,1,mktNthDow(Y,1,1,3))]='MLK Jr. Day';
  H[mktIso(Y,2,mktNthDow(Y,2,1,3))]="Presidents' Day";
  const [em,ed]=mktEaster(Y); const gf=new Date(Date.UTC(Y,em-1,ed)); gf.setUTCDate(gf.getUTCDate()-2);
  H[mktIso(gf.getUTCFullYear(),gf.getUTCMonth()+1,gf.getUTCDate())]='Good Friday';
  H[mktIso(Y,5,mktLastDow(Y,5,1))]='Memorial Day';
  if(Y>=2022)H[mktObserve(Y,6,19,false)]='Juneteenth';
  H[mktObserve(Y,7,4,false)]='Independence Day';
  H[mktIso(Y,9,mktNthDow(Y,9,1,1))]='Labor Day';
  const tg=mktNthDow(Y,11,4,4); H[mktIso(Y,11,tg)]='Thanksgiving Day';
  const xm=mktObserve(Y,12,25,false); H[xm]='Christmas Day';
  HD[mktIso(Y,11,tg+1)]='Day after Thanksgiving';
  const j4=mktDow(Y,7,4); if(j4>=2&&j4<=5)HD[mktIso(Y,7,3)]='Independence Day Eve';
  const d24=mktDow(Y,12,24); if(d24>=1&&d24<=5&&xm!==mktIso(Y,12,24))HD[mktIso(Y,12,24)]='Christmas Eve';
  return {H,HD};
}
const _mktHolCache={};
function mktHolYear(Y){return _mktHolCache[Y]||(_mktHolCache[Y]=mktComputeYear(Y));}

// Holiday/half-day events within [fromD, toD] (inclusive). Computed across the
// years the window spans, so only the next ~30 days surface.
function marketHolidayEvents(fromD, toD, diag){
  const out = [];
  for (let Y = +fromD.slice(0,4); Y <= +toD.slice(0,4); Y++){
    const { H, HD } = mktHolYear(Y);
    for (const [date, name] of Object.entries(H)){
      if (date < fromD || date > toD) continue;
      out.push({ kind:'holiday', ticker:null, category:'holiday', date, name:`${name} — Market Closed` });
    }
    for (const [date, name] of Object.entries(HD)){
      if (date < fromD || date > toD) continue;
      out.push({ kind:'holiday', ticker:null, category:'holiday', date, name:`${name} — Early Close (1 PM ET)` });
    }
  }
  diag && diag.push('holidays: '+out.length+' in window');
  return out;
}

// Deterministic id so re-fetch overwrites (never dupes) downstream in Firestore.
function calEventId(ev){
  const t = ev.kind === 'earnings' ? `earnings_${ev.ticker}`
          : ev.kind === 'holiday'  ? 'holiday'
          : `macro_${ev.category}_${ev.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').slice(0,40)}`;
  return `mc_${t}_${ev.date}`;
}

// Live watchlist resolver for CRON builds. The front-end pushes TB_WL (the
// Control-tab list) to POST /watchlist → stored at KV 'wl:current'. Cron reads
// it and replicates the /news + /calendar key logic EXACTLY, so the warmed
// cache lands on the same key the app will request. Falls back to WATCHLIST.
// The list TradeHub last pushed to /watchlist (KV 'wl:current'), or null.
async function readSavedWatchlist(env){
  try {
    const raw = await env.NEWSHUB_CACHE.get('wl:current');
    if (raw){ const j = JSON.parse(raw);
      if (Array.isArray(j)) return j;
      if (Array.isArray(j?.tickers)) return j.tickers; }
  } catch(e){}
  return null;
}

/** Up to WL_RECENT_MAX lists TradeHub devices pushed lately (KV 'wl:recent', sorted
 *  hashes, newest first). Each device sends its own followed lists, so two devices can
 *  differ; only wl:current used to count, and the device that pushed second never got an
 *  intraday rebuild (2026-12-22: the PC's News stuck at 6 AM). */
const WL_RECENT_MAX = 4;
async function recentWatchlists(env){
  try { const j = JSON.parse(await env.NEWSHUB_CACHE.get('wl:recent') || '[]'); return Array.isArray(j) ? j.filter((h) => typeof h === 'string') : []; }
  catch(e){ return []; }
}
async function rememberWatchlist(env, tickers){
  const h = wlHash(tickers), list = await recentWatchlists(env);
  if (list[0] === h) return;
  await env.NEWSHUB_CACHE.put('wl:recent', JSON.stringify([h, ...list.filter((x) => x !== h)].slice(0, WL_RECENT_MAX))).catch(() => {});
}
/** A list a TradeHub device pushed: wl:current (or the default when none), or one of wl:recent. */
async function isKnownWatchlist(env, wl){
  const h = wlHash(wl);
  if (h === wlHash((await readSavedWatchlist(env)) || WATCHLIST)) return true;
  return (await recentWatchlists(env)).includes(h);
}

async function resolveCronWatchlist(env){
  const saved = await readSavedWatchlist(env);
  const isCustom = !!saved && wlHash(saved) !== wlHash(WATCHLIST);
  const wl = isCustom ? saved : WATCHLIST;
  return {
    wl,
    sectors:  isCustom ? await sectorsForLive(wl, env) : SECTORS,
    cacheKey: isCustom ? 'events:v1:' + wlHash(wl) : 'events:v1',
    lockKey:  isCustom ? 'build:lock:' + wlHash(wl): 'build:lock',
  };
}

// Cron helper: build the Catalysts calendar and write it to the SAME cache key
// the /calendar endpoint reads, so the tab loads instantly on open (Wed/Sun).
// Uses the live TB_WL (wl:current) + days=30 — the front-end requests days=30,
// so the pre-warm key MUST use the same window or the warmed cache is never hit.
async function prewarmCalendar(env){
  const { wl } = await resolveCronWatchlist(env);
  const days   = 30;
  const calKey = `cal:v2:${wlHash(wl)}:${etDateStr(0)}:${days}`;
  const calLock= `cal:lock:${wlHash(wl)}`;
  // Long TTL: the retry below can push this build past the 120s client-facing lock.
  await env.NEWSHUB_CACHE.put(calLock, '1', { expirationTtl: CAL_CRON_LOCK_TTL });
  try {
    let result = await buildCalendar(wl, env, days);
    // RETRY a build that lost its earnings. This build runs seconds behind the news
    // pre-warm, which has just spent the invocation's ~6 outbound connections and
    // most of Finnhub's 60/min on its own fan-out — so the calendar's three earnings
    // sources are exactly what gets starved (observed 2026-07-31: 9 earnings, 1
    // confirmed; and again on 2026-08-04, where the morning calendar reached every
    // device with no earnings dates at all). Whatever the cron caches is what every
    // device publishes to the shared doc, so this is the one build worth paying a
    // minute to get right. Mirrors the same retry cronPrewarmNews does for news.
    // A PARTIAL build (source holes) gets the same one retry: the hole is usually
    // a single ADR's earnings date, and this is the build every device publishes.
    if (result && (result.degraded || result.partial)){
      console.warn(`[cron] calendar ${result.degraded ? 'degraded' : 'partial'} (${result.earningsCount || 0} earnings) — pausing for the Finnhub window, then retrying.`);
      await new Promise(r => setTimeout(r, 65000));   // clear Finnhub's per-minute cap
      const retry = await buildCalendar(wl, env, days).catch(e => { console.warn('[cron] calendar retry failed:', e.message); return null; });
      if (retry && ((retry.earningsCount || 0) > (result.earningsCount || 0)
                    || (!retry.degraded && !retry.partial && (retry.earningsCount || 0) >= (result.earningsCount || 0)))) result = retry;
    }
    // Only a HEALTHY build gets cached: the key lives 12h, so caching an
    // earnings-less calendar would hand the same broken answer to every device all
    // day. Leaving it unwritten makes the first real request rebuild instead.
    if (result && result.events && result.events.length && !result.degraded){
      await env.NEWSHUB_CACHE.put(calKey, JSON.stringify(result), { expirationTtl: CAL_TTL });
      // Push to Firebase so TaskHub weekly view updates without needing TradeHub open.
      // Writes to dashboards/market_calendar — same doc the TradeHub Catalysts tab writes.
      // (See the App Check note above pushMarketCalToFirebase: this has never actually
      // succeeded from a Worker. The browser-side orchestrator is what really publishes.)
      await pushMarketCalToFirebase(result).catch(e => console.warn('[cron] firebase push failed:', e.message));
    } else if (result) {
      // Kept for the day like any other morning build, so no request rebuilds it on its own.
      await env.NEWSHUB_CACHE.put(`cal:deg:${wlHash(wl)}:${etDateStr(0)}:${days}`, JSON.stringify(result), { expirationTtl: CAL_DEGRADED_TTL }).catch(()=>{});
      console.warn(`[cron] calendar still degraded after retry (${result.earningsCount || 0} earnings) — kept for the day; Force rebuilds it.`);
    }
    return result;
  } finally {
    await env.NEWSHUB_CACHE.delete(calLock);
  }
}

// Firestore REST write — no SDK needed, just fetch().
// Public API key + project (same values embedded in the front-end).
const FB_PROJECT  = 'task-dashboard-d2b53';
const FB_API_KEY  = 'AIzaSyC2aKunOKj5WS8NpgZhpyMzOYecBr5t2_4';
const FB_DOC_PATH = 'dashboards/market_calendar';
const FB_NEWS_PATH = 'dashboards/tradeboard_news';   // the doc the News tab reads

// ⚠ THE PUSHES BELOW CANNOT SUCCEED FROM A WORKER — verified 2026-07-21.
// This project enforces Firebase App Check on Firestore, and App Check tokens come
// from reCAPTCHA v3 in a real browser, so REST from here is rejected no matter what
// credential is attached. Measured: anonymous signUp returns 200 and a valid ID
// token, but the very next Firestore REST call still returns 403 PERMISSION_DENIED
// (with or without a bearer token). So every "push to Firebase so the client
// auto-displays" call below has ALWAYS failed silently into its .catch.
// Consequence for the front-end: it must NEVER depend on a worker push to display a
// finished build. TradeHub now polls the worker cache itself (News tab) and pulls +
// publishes the morning build from the app-level orchestrator, which runs in the
// browser where App Check works. Leave these calls in place (harmless, one-line
// warn) — but if you're debugging "the build finished and nothing showed up", this
// is not the mechanism to fix. Re-enabling it needs an App Check debug/service
// token, or the rules relaxed for this specific doc.
function encodeFirestoreValue(v){
  if(v === null || v === undefined) return { nullValue: null };
  if(typeof v === 'boolean') return { booleanValue: v };
  if(typeof v === 'number' && Number.isInteger(v)) return { integerValue: String(v) };
  if(typeof v === 'number') return { doubleValue: v };
  if(typeof v === 'string') return { stringValue: v };
  if(Array.isArray(v)) return { arrayValue: { values: v.map(encodeFirestoreValue) } };
  if(typeof v === 'object'){
    const fields = {};
    for(const [k,val] of Object.entries(v)){ if(val != null) fields[k] = encodeFirestoreValue(val); }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

async function pushMarketCalToFirebase(result){
  const now = Date.now();
  const events = result.events || [];
  const fields = {
    events:      encodeFirestoreValue(events),
    generatedAt: { integerValue: String(now) },
    savedAt:     { integerValue: String(now) },
  };
  const url = `https://firestore.googleapis.com/v1/projects/${FB_PROJECT}/databases/(default)/documents/${FB_DOC_PATH}?key=${FB_API_KEY}`;
  const r = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
    signal: AbortSignal.timeout(12000),
  });
  if(!r.ok){ const t = await r.text().catch(()=>''); throw new Error(`Firestore ${r.status}: ${t.slice(0,120)}`); }
  console.log(`[cron] pushed ${events.length} calendar events to Firebase`);
}

// Push a finished NEWS build to the same Firestore doc the client's News tab reads.
// The client subscribes to this doc at module level (onSnapshot, always active), so
// this makes a completed build AUTO-DISPLAY — live when the News tab is open, and
// already-loaded when the user returns to it — with no dependence on client polling.
// Mirrors pushMarketCalToFirebase, but uses an updateMask so the user's saved filter
// `settings` on the doc are preserved (a maskless PATCH would delete them).
async function pushNewsToFirebase(result){
  const now = Date.now();
  const events = result.events || [];
  const fields = {
    events:      encodeFirestoreValue(events),
    generatedAt: { integerValue: String(now) },
    degraded:    { booleanValue: !!result.degraded },
    savedAt:     { integerValue: String(now) },
  };
  const mask = ['events','generatedAt','degraded','savedAt'].map(f => 'updateMask.fieldPaths=' + f).join('&');
  const url = `https://firestore.googleapis.com/v1/projects/${FB_PROJECT}/databases/(default)/documents/${FB_NEWS_PATH}?key=${FB_API_KEY}&${mask}`;
  const r = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
    signal: AbortSignal.timeout(12000),
  });
  if(!r.ok){ const t = await r.text().catch(()=>''); throw new Error(`Firestore news ${r.status}: ${t.slice(0,120)}`); }
  console.log(`[news] pushed ${events.length} events to Firebase`);
}

// ── Earnings via grounded Gemini (Google Search) ────────────────────────────
// Finnhub, Nasdaq and AlphaVantage between them still miss or misdate names:
// SCCO reported on 2026-10-21 while the sources listed Oct 26 and Oct 27 the
// week before, and two days AFTER the report Finnhub still had Oct 26 as
// "upcoming". So every watchlist ticker is looked up with Google Search too: its
// last report and its next one, kept per ticker in one KV key.
//
// The searching happens in /earnings-search, which TradeHub calls just before
// each calendar build. It runs in its own invocation because a calendar build
// already spends ~48 of Cloudflare's 50 subrequests (Finnhub per ticker + Nasdaq
// per weekday), and one search call covering 15 tickers came back blank for 4 of
// them (2026-10-23) — 5 per call answers properly. buildCalendar only reads the
// answers, plus at most one call for tickers nobody has searched yet (one added
// since the last search, or an older TradeHub that doesn't call the endpoint).
const EARN_AI_KEY = 'earn:ai:v1';
const EARN_AI_FRESH_MS = 20 * 3600 * 1000;
const EARN_AI_BLANK_MS = 6 * 3600 * 1000;    // a "don't know" is re-asked sooner
const EARN_AI_BATCH = 5;                       // tickers per search call
const EARN_AI_MAX_CALLS = 10;                  // per /earnings-search invocation
async function searchEarningsBatch(need, env, today, diag){
  const prompt =
`You are a financial calendar API. Using Google Search, find the quarterly earnings report dates for these stock tickers: ${need.join(', ')}.
Today is ${today} (US Eastern).

For EACH ticker return:
- "last": the date of its most recent earnings report BEFORE today, or null
- "next": the date of its next earnings report ON OR AFTER today, or null if no date is known yet, even as an estimate
- "nextConfirmed": true only if the company itself has announced that next date (press release / investor relations); false for analyst or data-site estimates
- "when": "bmo" (before market open), "amc" (after market close) or null

Funds and ETFs that do not report earnings get next null. Use the company's own announcement over estimates. Dates are US Eastern, YYYY-MM-DD.

Return ONLY a JSON array, no prose, no markdown fences:
[{"ticker":"AAPL","last":"YYYY-MM-DD","next":"YYYY-MM-DD","nextConfirmed":true,"when":"amc"}]`;
  for (const model of CAL_MACRO_MODELS){
    if (await groundBlocked(env, model)){ diag&&diag.push('ai-earn '+model+': KV-blocked'); continue; }
    try {
      const gc = { temperature: 0.1, maxOutputTokens: model === 'gemini-3.5-flash' ? 8192 : 2048 };
      if (model.startsWith('gemini-3')) gc.thinkingConfig = { thinkingLevel: 'low' };
      else if (model.startsWith('gemini-2.5')) gc.thinkingConfig = { thinkingBudget: 0 };
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_KEY}`, {
        method:'POST', headers:{'Content-Type':'application/json'}, signal: AbortSignal.timeout(25000),
        body: JSON.stringify({ contents:[{ parts:[{ text: prompt }] }], tools:[{ google_search:{} }], generationConfig: gc }),
      });
      if (r.status === 429){
        await env.NEWSHUB_CACHE.put(groundBlockKey(model), '1', { expirationTtl: QUOTA_COOLDOWN }).catch(()=>{});
        diag&&diag.push('ai-earn '+model+': 429 quota'); continue;
      }
      if (!r.ok){ diag&&diag.push('ai-earn '+model+': HTTP '+r.status+' '+(await r.text()).slice(0,200)); continue; }
      const j = await r.json();
      let text = j.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('') || '';
      text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
      let arr = null;
      try { arr = JSON.parse(text); } catch(e){ arr = salvageJsonArray(text); }
      if (!Array.isArray(arr) || !arr.length){ diag&&diag.push('ai-earn '+model+': 0 items raw='+text.slice(0,200)); continue; }
      diag&&diag.push('ai-earn '+model+': '+arr.length+' answers for '+need.join(','));
      return arr;
    } catch(e){ diag&&diag.push('ai-earn '+model+': EXC '+e.message); }
  }
  return null;
}
// Reads the searched answers for `tickers`, first searching the ones that are
// missing or stale — at most `maxCalls` calls of EARN_AI_BATCH tickers each.
async function fetchEarningsAI(tickers, env, today, diag, maxCalls){
  let cache = {};
  try { cache = JSON.parse(await env.NEWSHUB_CACHE.get(EARN_AI_KEY) || '{}') || {}; } catch(e){ cache = {}; }
  const now = Date.now();
  const isFresh = a => a && now - (a.at || 0) < ((a.last || a.next) ? EARN_AI_FRESH_MS : EARN_AI_BLANK_MS);
  const need = tickers.filter(t => !isFresh(cache[t]));
  let calls = 0, wrote = false;
  if (env.GEMINI_KEY){
    const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const batches = [];
    for (let i = 0; i < need.length && batches.length < (maxCalls || 1); i += EARN_AI_BATCH) batches.push(need.slice(i, i + EARN_AI_BATCH));
    calls = batches.length;
    // 3 at a time: quick enough that the calendar build waiting on it barely
    // notices, gentle enough on the free per-minute limit that a 429 doesn't
    // block the model (and with it the macro search) for the hour.
    const results = await mapLimit(batches, 3, b => searchEarningsBatch(b, env, today, diag));
    for (let k = 0; k < batches.length; k++){
      const batch = batches[k], got = results[k];
      if (!got) continue;
      const asked = new Set(batch);
      for (const it of got){
        const t = String(it && it.ticker || '').trim().toUpperCase();
        if (!asked.has(t)) continue;
        const last = isDate(it.last) && it.last < today ? it.last : null;
        const next = isDate(it.next) && it.next >= today ? it.next : null;
        const when = /^(bmo|amc)$/.test(it.when || '') ? it.when : null;
        cache[t] = { last, next, nextConfirmed: !!(next && it.nextConfirmed === true), when, at: now };
      }
      // A ticker the model skipped is remembered as "no answer" (re-asked after
      // EARN_AI_BLANK_MS), so it is not searched again on every build.
      for (const t of batch) if (!cache[t] || cache[t].at !== now) cache[t] = { last:null, next:null, nextConfirmed:false, when:null, at: now };
      wrote = true;
    }
  }
  if (wrote){
    for (const t of Object.keys(cache)) if (now - (cache[t].at || 0) > 14 * 86400000) delete cache[t];
    await env.NEWSHUB_CACHE.put(EARN_AI_KEY, JSON.stringify(cache), { expirationTtl: 14 * 86400 }).catch(()=>{});
  }
  diag&&diag.push('ai-earn: '+(tickers.length - need.length)+' cached, '+need.length+' needed, '+calls+' call(s)');
  // Search results carry the same stale estimates the sources do: on 2026-10-23
  // it answered SCCO last Oct 21 (right) AND next Oct 27 (the old estimate). A
  // "next" this close after a report that happened is not the next report.
  const out = {};
  for (const t of tickers){
    const a = cache[t];
    if (!a) continue;
    out[t] = (a.last && a.next && dayDiff(a.next, a.last) <= EARN_STALE_AFTER_REPORT_DAYS)
      ? { ...a, next: null, nextConfirmed: false } : a;
  }
  return out;
}

// Quarterly reports land ~90 days apart, so a date this soon after a report
// that already happened is the old quarter's estimate still being served.
const EARN_STALE_AFTER_REPORT_DAYS = 60;
const EARN_RECENT_REPORT_DAYS = 45;
const dayDiff = (a, b) => (Date.parse(a+'T00:00:00Z') - Date.parse(b+'T00:00:00Z')) / 86400000;

async function buildCalendar(wl, env, days, diag){
  const fromD = etDateStr(0);
  const toD   = etDateStr(Math.min(days, CAL_DAYS_MAX));

  // 1) AUTHORITATIVE macro from the official schedules (the daily feed, see
  //    refreshMacroSchedule; the built-in 2026 table only where it has nothing).
  const sched = await loadMacroSchedule(env);
  const authMacro = authoritativeMacro(fromD, toD, sched);
  diag && diag.push('authoritative macro: ' + authMacro.length + ' events (schedule ' + (sched ? 'checked ' + new Date(sched.checkedAt).toISOString() : 'missing: built-in table') + ')');

  // 2) Earnings from THREE independent sources — Finnhub + Nasdaq + AlphaVantage —
  //    plus Gemini macro (supplement only). Nasdaq covers foreign ADRs (TSM, BABA,
  //    NVS…) that the other two omit, so ANY watchlist ticker gets its date.
  // What each earnings source ACTUALLY answered for. The front-end removes a
  // previously published earnings date only when this build moved it or every
  // source answered for it and none listed it. A missing row from a source that
  // never answered is a hole, not a cancellation.
  const cov = { finnhubSyms: [], nasdaqDates: [], nasdaqFailed: [], av: false, nasdaqTries: 0 };
  const [aiMacro, avEarn, nasEarn] = await Promise.all([
    fetchMacroCalendarCached(env, fromD, toD, diag),
    fetchEarningsAlphaVantage(wl, env, fromD, toD, diag, cov),
    fetchEarningsNasdaq(wl, env, fromD, toD, diag, cov),
  ]);
  // Then Finnhub, only where Nasdaq and AlphaVantage do not already agree, within the budget left (B2).
  const fhBudget = EARN_SUBREQ_TOTAL - EARN_SUBREQ_RESERVE - cov.nasdaqTries;
  const fhList = earnFinnhubTargets(wl, nasEarn, avEarn, fhBudget);
  diag && diag.push('finnhub targets: ' + fhList.length + ' of ' + wl.length + ' (budget ' + fhBudget + ')');
  cov.finnhubAsked = fhList.slice();   // `partial` compares Finnhub's answers with what it was asked, not the whole list
  const earn = await fetchEarningsCalendar(fhList, env, fromD, toD, diag, cov);

  // 2b) Merge earnings across all three sources by ticker+date. Finnhub & Nasdaq
  //     carry the report time + EPS estimate; we keep the richest value seen. A
  //     (ticker,date) confirmed by ≥2 independent sources drops the "EST" tag;
  //     single-source dates stay flagged estimated on the front-end.
  const earnMap   = new Map();   // ticker|date → merged event
  const dateVotes = new Map();   // ticker|date → Set(source)
  const addEarn = (src, ev) => {
    if (!ev || !ev.ticker || !ev.date) return;
    const key = ev.ticker + '|' + ev.date;
    if (!dateVotes.has(key)) dateVotes.set(key, new Set());
    dateVotes.get(key).add(src);
    const prev = earnMap.get(key);
    if (!prev){
      earnMap.set(key, { kind:'earnings', ticker:ev.ticker, name:`${ev.ticker} Earnings`, date:ev.date, category:'earnings', when:ev.when||null, epsEst:(ev.epsEst ?? null) });
    } else {
      if (!prev.when && ev.when) prev.when = ev.when;
      if (prev.epsEst == null && ev.epsEst != null) prev.epsEst = ev.epsEst;
    }
  };
  for (const e of earn)    addEarn('finnhub', e);
  for (const e of nasEarn) addEarn('nasdaq',  e);
  for (const a of avEarn)  addEarn('av',      a);

  // 2c) Google-searched dates for every ticker the sources leave without a date
  //     two of them agree on (see fetchEarningsAI). A company-announced date
  //     is one vote either way (see EARN_SRC_RANK for what 'ai-confirmed' does).
  const agreed = new Set();
  for (const [key, srcs] of dateVotes) if (srcs.size >= 2) agreed.add(key.split('|')[0]);
  const aiEarn = await fetchEarningsAI(wl, env, fromD, diag, 1).catch(e => { diag&&diag.push('ai-earn: EXC '+e.message); return {}; });
  for (const [t, a] of Object.entries(aiEarn)){
    if (!a.next || a.next > toD) continue;
    addEarn('ai', { ticker:t, date:a.next, when:a.when });
    if (a.nextConfirmed) dateVotes.get(t + '|' + a.next).add('ai-confirmed');
  }
  // A ticker that already reported this quarter has no other report coming in a
  // 30-day window: whatever a source still lists is the old estimate (SCCO,
  // 2026-10-23: reported Oct 21, Finnhub still said Oct 26). Removed before the
  // pick so the AI's real next date, if in window, can win.
  const reported = {};
  for (const [t, a] of Object.entries(aiEarn)){
    if (!a.last || dayDiff(fromD, a.last) > EARN_RECENT_REPORT_DAYS) continue;
    reported[t] = a.last;
    for (const key of [...earnMap.keys()]){
      const [kt, kd] = key.split('|');
      if (kt !== t || kd === a.next || dayDiff(kd, a.last) > EARN_STALE_AFTER_REPORT_DAYS) continue;
      // Two listing sources agreeing outweighs one search answer saying the
      // report already happened.
      if ([...(dateVotes.get(key) || [])].filter(x => x !== 'ai' && x !== 'ai-confirmed').length >= 2) continue;
      earnMap.delete(key); dateVotes.delete(key);
      diag && diag.push('ai-earn: dropped stale '+t+' '+kd+' (reported '+a.last+')');
    }
  }
  cov.reported = reported;
  cov.ai = Object.keys(aiEarn).sort();
  const earnOut = pickEarningsDates(earnMap, dateVotes);
  diag && diag.push('earnings: '+earnOut.filter(e=>e.confirmed).length+' confirmed / '+earnOut.length+' total (3 sources + AI search)');
  // Reports from the last two weeks, so a date no build caught beforehand still
  // lands on the published calendar's past days (tbPublishCalendar keeps them).
  const recent = Object.entries(reported)
    .filter(([, d]) => dayDiff(fromD, d) <= 14)
    .map(([t, d]) => { const ev = { kind:'earnings', ticker:t, name:`${t} Earnings`, date:d, category:'earnings', when:null, epsEst:null, confirmed:true, sources:['ai'], reported:true }; return { ...ev, id: calEventId(ev) }; });

  // 3) Merge: authoritative wins (mergeAiMacro). Which years each scheduled
  //    release is official for rides on coverage: TradeHub's merge uses it to
  //    retire published estimates and dates the official schedule no longer has.
  const extraMacro = mergeAiMacro(authMacro, aiMacro, sched);
  cov.macroOfficial = macroOfficialYears(sched);
  cov.macroWindow = [fromD, toD];

  const macro = [...authMacro, ...extraMacro];
  // 4) Market holidays / half-days in-window — so Catalysts + both TaskHubs show
  //    which upcoming days the market is closed (and why).
  const holidays = marketHolidayEvents(fromD, toD, diag);
  const events = [...earnOut, ...macro, ...holidays]
    .map(ev => ({ ...ev, id: calEventId(ev), ...(ev.kind === 'macro' ? { importance: macroImportance(ev.name) } : {}) }))
    .sort((a,b) => a.date.localeCompare(b.date));
  // DEGRADED means "do not trust this build enough to cache it or overwrite a good
  // one". Macro comes from the stored official schedule, so it shows up even
  // when every network call failed — which is why `!events.length` alone was a
  // useless health check: a run where Finnhub was rate-limited, Nasdaq's 8s scan
  // aborted and AlphaVantage was out of quota still returned a full-looking macro
  // calendar with degraded:false. It then got cached for 12h and published over the
  // real one, wiping every earnings date until someone pressed Force. A watchlist
  // this size ALWAYS has earnings in a 30-day window, so zero earnings is a failed
  // build, not a quiet quarter.
  const degraded = !events.length || (wl.length > 0 && !earnOut.length);
  // PARTIAL = usable, but with holes: a Nasdaq date that failed twice (the only
  // source for ADRs like TSM) or Finnhub symbols that never answered. Kept for the
  // day like any morning build (only Force rebuilds); the front-end keeps published
  // dates through it either way.
  const partial = !degraded && (cov.nasdaqFailed.length > 0 || cov.finnhubSyms.length < (cov.finnhubAsked || wl).length);
  return { events, recent, generatedAt: Date.now(), from: fromD, to: toD, earningsCount: earnOut.length, degraded, partial, coverage: cov };
}


function geminiBody(model, prompt){
  const gc = {
    temperature: 0.2,
    // gemini-3.5-flash is a heavy THINKING model — its thinking tokens count
    // against maxOutputTokens, so an 8k budget gets fully consumed thinking and it
    // returns EMPTY (finishReason=MAX_TOKENS). Give it much more room so the JSON
    // survives. Other models don't think heavily and only generate what they need,
    // so the larger cap is harmless for them (kept at 8192 to bound latency).
    maxOutputTokens: model === 'gemini-3.5-flash' ? 24576 : 8192,
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id:                   { type: 'STRING' },
          summary:              { type: 'STRING' },
          sentiment:            { type: 'STRING', enum: ['bull','neutral','bear'] },
          sentimentScore:       { type: 'NUMBER' },
          tickerSentiments:     { type: 'ARRAY', items: { type: 'OBJECT', properties: {
            ticker:    { type: 'STRING' },
            sentiment: { type: 'STRING', enum: ['bull','neutral','bear'] },
            score:     { type: 'NUMBER' },
          }, required: ['ticker','sentiment'] } },
          impactScore:          { type: 'INTEGER' },
          eventType:            { type: 'STRING' },
          primaryTicker:        { type: 'STRING' },
          additionalTickers:    { type: 'ARRAY', items: { type: 'STRING' } },
          sectors:              { type: 'ARRAY', items: { type: 'STRING' } },
          relevanceConfidence:  { type: 'NUMBER' },
        },
        required: ['id','summary','sentiment','impactScore','primaryTicker']
      }
    }
  };
  // Keep thinking minimal so fast structured output isn't truncated. Gemini 3.x
  // uses thinkingLevel (can't fully disable → "low"); 2.5 uses thinkingBudget:0.
  if (model.startsWith('gemini-3')) gc.thinkingConfig = { thinkingLevel: 'low' };
  else if (model.startsWith('gemini-2.5')) gc.thinkingConfig = { thinkingBudget: 0 };
  return { contents: [{ parts: [{ text: prompt }] }], generationConfig: gc };
}

async function callGemini(model, prompt, env, ctx, blockKey, request){
  // Two transient failure classes get retried (NOT dropped):
  //  • 429 RPM — per-minute rate (free tier). Brief backoff, retry. Only a DAILY
  //    quota 429 earns the long KV block.
  //  • 503/500/502/504 — Google-side overload ("model experiencing high demand").
  //    Very common on flash-lite under load; these used to fall straight through
  //    to `!r.ok → null` and silently drop the batch → whole build went RAW.
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_KEY}`;
  const body = JSON.stringify(geminiBody(model, prompt));
  const signal = request?.signal;
  let r, lastBody = '';
  for (let attempt = 0; attempt < 4; attempt++){
    if (!signal){
      if (!aiCallBudgetLeft()) return null;
      countAICall();
    }
    r = await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body, signal });
    if (!r.ok && r.status !== 429) request?.note?.(String(r.status));
    if (r.status === 429){
      lastBody = (await r.text()).slice(0, 500);
      const isDaily = /per[ _-]?day|daily limit|FreeTier.*Day/i.test(lastBody);
      request?.note?.(isDaily ? '429 daily' : '429 rate');
      if (isDaily){
        console.warn(`Gemini ${model} 429 DAILY quota — blocking ${QUOTA_COOLDOWN}s`);
        if (!request || request.markDailyBlock(model)){
          await env.NEWSHUB_CACHE.put(blockKey, '1', { expirationTtl: QUOTA_COOLDOWN }).catch(()=>{});
        }
        return null;
      }
      if (signal) return null; // the feed's next pass can use a different model
      if (!aiBudgetLeft() || !aiCallBudgetLeft()) return null; // out of build/subrequest budget — don't retry
      console.warn(`Gemini ${model} 429 RPM (attempt ${attempt+1}/4) — backing off`);
      await new Promise(res => setTimeout(res, 1000 * (attempt + 1))); // 1s,2s,3s
      continue;
    }
    if (r.status === 503 || r.status === 500 || r.status === 502 || r.status === 504){
      if (signal) return null;
      if (!aiBudgetLeft() || !aiCallBudgetLeft()) return null; // out of build/subrequest budget — don't retry
      console.warn(`Gemini ${model} ${r.status} overload (attempt ${attempt+1}/4) — backing off`);
      await new Promise(res => setTimeout(res, 1000 * (attempt + 1))); // 1s,2s,3s
      continue;
    }
    break; // success or a non-retryable error
  }
  if (r.status === 429){ console.warn(`Gemini ${model} 429 persisted — dropping batch`); return null; }
  if (r.status >= 500){ console.warn(`Gemini ${model} ${r.status} overload persisted — dropping batch`); return null; }
  if (!r.ok){ console.error(`Gemini ${model} HTTP ${r.status}:`, (await r.text()).slice(0,300)); return null; }
  const j = await r.json();
  const cand = j.candidates?.[0];
  const finish = cand?.finishReason;
  let text = (cand?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
  if (!text){ request?.note?.('empty ' + finish); console.error(`Gemini ${model} empty content, finishReason=${finish}`); return null; }
  if (finish && finish !== 'STOP') console.warn(`Gemini ${model} finishReason=${finish} (may be truncated)`);
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  try { return JSON.parse(text); }
  catch(e){
    // Salvage a truncated array: keep whole objects up to the last complete one.
    // Truncation (finishReason=MAX_TOKENS) used to drop the entire batch to null
    // and risk the whole build going RAW. Recovering the complete leading objects
    // means most of the batch still gets analyzed.
    const salvaged = salvageJsonArray(text);
    if (salvaged && salvaged.length){
      console.warn(`Gemini ${model} salvaged ${salvaged.length} objs from truncated JSON (finish=${finish})`);
      return salvaged;
    }
    request?.note?.('bad json');
    console.error(`Gemini ${model} JSON parse failed (finish=${finish}):`, text.slice(0,200));
    return null;
  }
}

// Best-effort recovery of a truncated JSON array of objects. Finds the last
// top-level "}," boundary and closes the array there. Returns [] if nothing
// usable can be recovered.
function salvageJsonArray(text){
  if (!text) return [];
  const start = text.indexOf('[');
  if (start === -1) return [];
  let depth = 0, lastObjEnd = -1, inStr = false, esc = false;
  for (let i = start; i < text.length; i++){
    const c = text[i];
    if (esc){ esc = false; continue; }
    if (c === '\\'){ esc = true; continue; }
    if (c === '"'){ inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '{') depth++;
    else if (c === '}'){ depth--; if (depth === 0) lastObjEnd = i; }
  }
  if (lastObjEnd === -1) return [];
  try { return JSON.parse(text.slice(start, lastObjEnd + 1) + ']'); }
  catch(e){ return []; }
}

async function callNIM(model, prompt, env, ctx, blockKey){
  const nimBody = JSON.stringify({
    model,
    messages: [
      { role: 'system', content: 'You are a financial analyst. Respond with valid JSON array only — no markdown, no code fences, no explanation.' },
      { role: 'user', content: prompt },
    ],
    temperature: 0.1,
    max_tokens: 6000,
    stream: false,
  });
  let r;
  for (let attempt = 0; attempt < 3; attempt++){
    if (!aiCallBudgetLeft()) return null; // hard subrequest cap reached — don't fire
    countAICall();
    r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${env.NVIDIA_API_KEY}` },
      body: nimBody,
    });
    if (r.status === 429){
      console.warn(`NIM ${model} 429 — blocking for ${QUOTA_COOLDOWN}s`);
      await env.NEWSHUB_CACHE.put(blockKey, '1', { expirationTtl: QUOTA_COOLDOWN }).catch(()=>{});
      return null;
    }
    if (r.status >= 500){ // transient overload — back off and retry
      if (!aiBudgetLeft() || !aiCallBudgetLeft()) return null;
      console.warn(`NIM ${model} ${r.status} overload (attempt ${attempt+1}/3) — backing off`);
      await new Promise(res => setTimeout(res, 1000 * (attempt + 1)));
      continue;
    }
    break;
  }
  if (r.status >= 500){ console.warn(`NIM ${model} 5xx persisted — dropping batch`); return null; }
  if (!r.ok){ console.error(`NIM ${model} ${r.status}:`, (await r.text()).slice(0,200)); return null; }
  const j = await r.json();
  let text = j.choices?.[0]?.message?.content || '';
  if (!text){ console.error(`NIM ${model} empty content`); return null; }
  // Strip markdown fences if the model added them anyway
  text = text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim();
  const arrStart = text.indexOf('['), arrEnd = text.lastIndexOf(']');
  if (arrStart === -1 || arrEnd === -1){
    // Model echoed the prompt or returned prose — treat as failure (advance
    // chain) rather than throwing, so callers handle it uniformly.
    console.error(`NIM ${model} no JSON array (echo/prose?):`, text.slice(0,160));
    return null;
  }
  try {
    const parsed = JSON.parse(text.slice(arrStart, arrEnd+1));
    if (Array.isArray(parsed)) return parsed;
    return parsed && typeof parsed === 'object' ? [parsed] : null;
  } catch(e){
    console.error(`NIM ${model} JSON parse failed:`, text.slice(0,160));
    return null;
  }
}

function impactTier(score){
  if (score >= 90) return 'critical';
  if (score >= 75) return 'major';
  if (score >= 60) return 'important';
  if (score >= 40) return 'notable';
  return 'minor';
}

// Race a promise against a timeout. On timeout resolves null (the underlying
// fetch is abandoned). Keeps one hung AI call from stalling the whole build.
function withTimeout(promise, ms, label){
  let to;
  const timeout = new Promise(res => { to = setTimeout(() => { console.warn(`${label} timed out (${ms}ms)`); res(null); }, ms); });
  return Promise.race([ Promise.resolve(promise).finally(() => clearTimeout(to)), timeout ]);
}

// Run fn over items with a max concurrency (so we don't fire all batches at the
// AI provider at once and trip its concurrency limit). Preserves order.
async function mapLimit(items, limit, fn){
  const results = new Array(items.length);
  let next = 0;
  async function worker(){
    while (next < items.length){
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const VERDICT_FIELDS = ['id','summary','sentiment','impactScore','primaryTicker'];
function validVerdicts(parsed, batch){
  const expected = new Set(batch.map(e => e.id));
  return parsed.filter(o => o && typeof o === 'object' && expected.has(o.id) && VERDICT_FIELDS.every(k => k in o));
}

// Call ONE chain entry on ONE batch. Returns a validated array tagged with
// __model, or null on any failure (quota / bad schema / timeout / no key).
async function callModel(entry, batch, env, ctx, wl, sectors, request){
  const { provider, model } = entry;
  const blockKey = provider === 'nim'
    ? 'quota_block:nim:' + model.replace('/','_')
    : 'quota_block:' + model;
  let parsed;
  try {
    if (provider === 'gemini'){
      parsed = request
        ? await callGemini(model, buildGeminiPrompt(batch, wl, sectors), env, ctx, blockKey, request)
        : await withTimeout(callGemini(model, buildGeminiPrompt(batch, wl, sectors), env, ctx, blockKey), AI_CALL_TIMEOUT, `gemini/${model}`);
    } else {
      if (!env.NVIDIA_API_KEY){ console.error('NVIDIA_API_KEY not set — skipping NIM'); return null; }
      parsed = await withTimeout(callNIM(model, buildNIMPrompt(batch, wl, sectors), env, ctx, blockKey), AI_CALL_TIMEOUT, `nim/${model}`);
    }
  } catch(e){ request?.note?.(e.name === 'TimeoutError' ? 'timeout' : 'threw'); console.error(`callModel ${provider}/${model} threw:`, e.message); return null; }
  if (!Array.isArray(parsed) || !parsed.length) return null;
  // Validate PER-ELEMENT and keep the good ones. Previously we checked only
  // parsed[0] and nuked the ENTIRE batch if that single element was incomplete —
  // so one malformed first item dropped 6 good events to raw, causing the
  // intermittent "0 enriched → degraded" runs. Now a bad item is skipped while
  // the rest survive.
  const valid = validVerdicts(parsed, batch);
  if (!valid.length){
    request?.note?.('no valid verdicts');
    console.error(`${provider}/${model} no valid verdicts for the requested events`);
    return null;
  }
  valid.__model = (provider === 'nim' ? 'nim:' : '') + model;
  return valid;
}

// Importance heuristic used to pick which events reach the AI (and to seed
// pre-AI ordering). Favors corroboration, recency, and catalyst language.
const IMPORTANT_KW = /(upgrade|downgrade|price target|raises|cuts guidance|guidance|earnings|beats|misses|acquir|merger|lawsuit|\bsec\b|investigation|recall|partnership|contract|launch|approval|\bfda\b|deal|buyback|dividend|surge|plunge|soar|tumble|record high|all-time|breakout|guides|tariff|antitrust|\bdoj\b|export ban|export control|sanction|chip ban|layoff|restructur|bankrupt|spinoff|stock split|\bipo\b|delist|short report|hindenburg|citron|muddy waters|insider sell|insider buy|\b13f\b|breach|cyberattack|ransomware|outage|capex|production cut|opec|barrel|inventory build|pre-announce|warns|profit warning|halts|halted|suspension|class action|whistleblower|subpoena|raid|patent|infringement|spinout|stake|activist|elliott|carl icahn|buffett|berkshire)/i;
// Evergreen pieces with no news in them. They are written daily about every big
// name, so a pile of them used to outrank a real story.
const EVERGREEN = /\b(should you (buy|sell)|is it (too late|time to)|is now (a|the) (good|right) time|worth buying|buy, sell,? or hold|better (stock|buy|ai stock)|stocks? to buy|could be worth|if you('d)? (had )?invested|history (says|suggests)|millionaire|(will|could) be worth this much|is worth this much today|what i think|trending stock|stacks up against|price prediction|which (stock|is the better)|where will|stock a buy right now|(market|industry) (size|report|forecast)|forecast to (grow|reach))\b/i;
function scoreImportance(ev){
  // Many outlets = market-moving, up to a point: past six, each extra copy adds little.
  const n = ev.sourceCount || 1;
  let s = 12 * Math.min(n, 6) + (n > 6 ? 6 * Math.log2(n / 6) : 0);
  const heads = (ev.sources || []).slice(0, 6).map(x => (x.headline || '').replace(/’/g, "'")).filter(Boolean);
  if (heads.length) s -= 45 * heads.filter(h => EVERGREEN.test(h)).length / heads.length;
  const ageH = (Date.now() - (ev.ts || 0)) / 3600000;
  s += Math.max(0, 36 - ageH);                          // recency bonus (≤36h)
  const hl = ev.sources?.[0]?.headline || '';
  if (ev.sources?.some(src => IMPORTANT_KW.test(src.headline || '') && !EVERGREEN.test(src.headline))) s += 25;
  if (ev.sources?.some(src => src.pick)) s += 15;       // an Orca unit, asked what moves the stock, named it
  if (/\$\d|\d+\s?%/.test(hl)) s += 10;                // concrete numbers / PT / %
  // SEC 8-K filings are material by definition — make sure they survive selection
  // even when phrased without catalyst keywords. Earnings/M&A/exec/restatement
  // items get a bigger bump than routine disclosures.
  if ((ev.sources||[]).some(s => s.feed === 'ec')){
    const ehl = (ev.sources||[]).find(s=>s.feed==='ec')?.headline || hl;
    s += /Earnings|Acquisition|Director|Bankruptcy|Restatement|Control|Delisting|Cybersecurity|Material Definitive/i.test(ehl) ? 35 : 18;
  }
  return s;
}

// Pick top events with PER-TICKER COVERAGE. Pass 1: take the best events but cap
// each ticker so no single ticker dominates. Pass 2: fill any remaining slots
// ignoring the cap. Guarantees breadth across the whole watchlist.
function selectTopEvents(events, max, perTickerCap){
  const scored = events
    .map(e => ({ e, s: scoreImportance(e) }))
    .sort((a,b) => b.s - a.s);
  const out = []; const perT = {}; const used = new Set();
  const tickerOf = e => e.candidateTickers?.[0] || '?';

  // Pass 1 — GUARANTEE COVERAGE: take the single highest-importance event for
  // EACH ticker first, so every watchlist name that has news appears in the feed.
  // Without this, on a big list (e.g. 29 tickers) the ~10 hottest megacaps fill
  // all `max` slots in importance order and freshly-added / quieter tickers
  // (COF, FCX, MMM, SMH, VMC…) get nothing. This is the fix for "force-fresh
  // didn't pick up the new tickers."
  for (const { e } of scored){
    const t = tickerOf(e);
    if (t === '?' || perT[t]) continue;     // already have this ticker's best
    perT[t] = 1; out.push(e); used.add(e.id);
    if (out.length >= max) return out;
  }
  // Pass 2 — fill remaining slots by importance, up to perTickerCap per ticker.
  for (const { e } of scored){
    if (used.has(e.id)) continue;
    const t = tickerOf(e);
    if ((perT[t] || 0) >= perTickerCap) continue;
    perT[t] = (perT[t] || 0) + 1; out.push(e); used.add(e.id);
    if (out.length >= max) return out;
  }
  // Pass 3 — top off the budget with anything left (cap relaxed).
  for (const { e } of scored){
    if (used.has(e.id)) continue;
    out.push(e);
    if (out.length >= max) break;
  }
  return out;
}

function batchEvents(events){
  const batches = [];
  for (let i=0; i<events.length; i+=BATCH_SIZE) batches.push(events.slice(i, i+BATCH_SIZE));
  return batches;
}

// ─── The last resort before a raw card: TradeHub's free API models ─────────────
// quant-api's fast lane (Groq, Cerebras, OpenRouter, Mistral..., each inside its own
// daily cap). Never through Orca: it has no API model on Tony's profile and hands such
// a request to a chat account (2026-12-17). Asked only when Gemini left cards
// unanswered, which on most builds is never.
const BACKUP_URL = 'https://quant-api.av1-2.workers.dev/ai/chat';
const BACKUP_BATCH = 6;                   // what fits its 1,500-token answers
const BACKUP_MAX_CALLS = 10;
const BACKUP_BUDGET_MS = 20000;
async function backupVerdicts(env, events, wl, sectors, room){
  const jobs = [], outputs = [], stats = { left: events.length, calls: 0, verdicts: 0 };
  const calls = env.TONY_ORCA_KEY ? Math.min(BACKUP_MAX_CALLS, room) : 0;
  for (let i = 0; i < events.length && jobs.length < calls; i += BACKUP_BATCH) jobs.push(events.slice(i, i + BACKUP_BATCH));
  const deadline = Date.now() + BACKUP_BUDGET_MS;
  const note = why => { (stats.failed ??= {})[why] = (stats.failed[why] || 0) + 1; };
  await mapLimit(jobs, 4, async (batch, i) => {
    outputs[i] = null;
    const ms = deadline - Date.now();
    if (ms < 2000) return note('no time');
    stats.calls++;
    try {
      const r = await fetch(BACKUP_URL, { method: 'POST', signal: AbortSignal.timeout(ms),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.TONY_ORCA_KEY },
        body: JSON.stringify({ stream: false, max_tokens: 1500, temperature: 0.1,
          system: 'You are a financial analyst. Respond with a valid JSON array only: no markdown, no code fences, no explanation.',
          messages: [{ role: 'user', content: buildNIMPrompt(batch, wl, sectors) + '\n\nKeep every summary under 45 words and print the JSON compactly, without indentation.' }] }) });
      if (!r.ok) return note(String(r.status));
      const j = await r.json();
      const valid = validVerdicts(salvageJsonArray(j.text), batch);
      if (!valid.length) return note('no valid verdicts');
      valid.__model = `${j.provider}:${j.model}`;
      stats.verdicts += valid.length;
      outputs[i] = valid;
    } catch(e){ note(e.name === 'TimeoutError' ? 'timeout' : 'threw'); }
  });
  return { jobs, outputs, stats };
}

async function runPipeline(env, ctx, useLimitedAPIs, wl, sectors, prefetchedArticles){
  wl = wl || WATCHLIST; sectors = sectors || SECTORS;
  const wlSet = new Set(wl);
  // prefetchedArticles: when the staged orchestrator already gathered articles in
  // separate invocations, skip fetching here (we'd blow the subrequest cap again).
  const articles = prefetchedArticles || await fetchAllSources(env, useLimitedAPIs, wl);
  let events = clusterArticles(articles, wl);

  // Rank by importance with per-ticker coverage; cap to control AI cost + time.
  events = selectTopEvents(events, MAX_EVENTS, PER_TICKER_CAP);

  // Selection guarantees ticker coverage. Sort those picks so the highest
  // impact events get the first slots in both AI passes.
  const priority = new Map(events.map(e => [e.id, scoreImportance(e)]));
  events.sort((a,b) => priority.get(b.id) - priority.get(a.id) || b.ts - a.ts);
  const batches = batchEvents(events);
  const outputs = new Array(batches.length).fill(null);
  const avail = [];
  if (env.GEMINI_KEY && batches.length){
    for (const entry of AI_CHAIN){
      if (entry.provider !== 'gemini') continue;
      try { if (await env.NEWSHUB_CACHE.get('quota_block:' + entry.model)) continue; } catch(e){}
      avail.push(entry);
    }
  }

  const budget = aiSubBudgetFor(wl, articles.fetchSpent);
  const deadline = Date.now() + AI_PHASE_BUDGET_MS;
  const attempts = {};
  let analysisStats = {};
  const dailyBlocked = new Set();
  function markDailyBlock(model){
    if (dailyBlocked.has(model)) return false;
    dailyBlocked.add(model);
    return true;
  }
  let used = 0;
  async function ask(entry, batch){
    const ms = Math.min(AI_CALL_TIMEOUT, deadline - Date.now());
    if (ms <= 0 || used >= budget || dailyBlocked.has(entry.model)) return null;
    used++;
    const stats = attempts[entry.model] ??= { calls: 0, verdicts: 0 };
    stats.calls++;
    // Why a call came back empty, e.g. { '429 rpm': 2, timeout: 1 }: a build where one
    // model answers nothing used to leave no trace of the reason.
    const note = why => { (stats.failed ??= {})[why] = (stats.failed[why] || 0) + 1; };
    const out = await callModel(entry, batch, env, ctx, wl, sectors, { signal: AbortSignal.timeout(ms), markDailyBlock, note });
    stats.verdicts += new Set((out || []).map(o => o.id)).size;
    return out;
  }

  if (avail.length){
    // Use the higher-quota Lite models for the first wave. Keep 2.5 Flash
    // available for the separate News Summary and for recovery when needed.
    // Each batch makes one call, even if the model is overloaded.
    const lite = avail.filter(e => e.model.endsWith('-flash-lite'));
    const first = lite.length ? lite : avail.slice(0, 1);
    const assigned = batches.map((_, i) => first[i % first.length]);
    const initial = await mapLimit(batches, AI_CONCURRENCY, (b, i) => ask(assigned[i], b));
    initial.forEach((out, i) => { outputs[i] = out; });

    // Rebatch only missing IDs. Prefer a different model that has delivered
    // verdicts in this build and give the highest-impact omissions first dibs.
    const recovery = avail.filter(e => !dailyBlocked.has(e.model))
      .sort((a,b) => Number(!!attempts[b.model]?.verdicts) - Number(!!attempts[a.model]?.verdicts));
    const byModel = new Map();
    batches.forEach((b, i) => {
      const answered = new Set((outputs[i] || []).map(o => o.id));
      const missing = b.filter(e => !answered.has(e.id));
      if (!missing.length) return;
      const model = recovery.find(entry => entry !== assigned[i]) || recovery[0];
      if (!model) return;
      if (!byModel.has(model)) byModel.set(model, []);
      byModel.get(model).push(...missing);
    });
    const jobs = [...byModel].flatMap(([model, missing]) => batchEvents(missing).map(batch => ({ model, batch })));
    jobs.sort((a,b) => priority.get(b.batch[0].id) - priority.get(a.batch[0].id));
    const retried = await mapLimit(jobs, AI_CONCURRENCY, j => ask(j.model, j.batch));
    jobs.forEach((j, i) => { batches.push(j.batch); outputs.push(retried[i]); });

    const succeeded = outputs.filter(Boolean).length;
    const sample = outputs.findIndex(Boolean);
    analysisStats = {
      availModels: avail.map(a => a.model), attempts, batches: batches.length,
      succeeded, failed: batches.length - succeeded, subrequestsUsed: used,
      subrequestBudget: budget, budgetMs: AI_PHASE_BUDGET_MS, at: Date.now(),
      omittedAfterFirstPass: jobs.reduce((n, j) => n + j.batch.length, 0),
      omissionRecovered: retried.reduce((n, out) => n + (out?.length || 0), 0),
      dbgSample: outputs[sample]?.slice(0,2) || null,
      dbgExpectedIds: batches[sample]?.map(e => e.id).slice(0,5) || null,
      dbgReturnedIds: outputs[sample]?.map(o => o.id).slice(0,5) || null,
    };
  }

  // ── What Gemini left unanswered goes to the free API models ──────────────
  const answeredIds = new Set(outputs.flatMap(out => (out || []).map(o => o.id)));
  const left = events.filter(e => !answeredIds.has(e.id));
  if (left.length){
    const b = await backupVerdicts(env, left, wl, sectors, BUILD_SUBREQUEST_CAP - (articles.fetchSpent || 0) - used);
    b.jobs.forEach((job, i) => { batches.push(job); outputs.push(b.outputs[i]); });
    analysisStats.backup = b.stats;
  }

  // ── Merge AI output back onto events ─────────────────────────────────────
  const enriched = [];
  const modelsUsed = new Set();
  const aiRejectedIds = new Set();   // events the AI SAW and judged not relevant (NONE)
  for (let bi=0; bi<batches.length; bi++){
    const out = outputs[bi];
    if (!out || !out.length) continue;
    if (out.__model) modelsUsed.add(out.__model);
    const map = new Map(out.map(o => [o.id, o]));
    for (const ev of batches[bi]){
      const ai = map.get(ev.id);
      if (!ai) continue; // AI didn't return this id — leave for raw fallback
      if (!ai.primaryTicker || ai.primaryTicker === 'NONE'){
        // Safety net: a THEME-matched (sector/supply-chain) event the AI mislabels
        // as NONE is exactly the big industry news we must not drop. Reclaim it
        // with its first valid watchlist candidate and a real impact floor.
        const themedCand = ev.themed ? (ev.candidateTickers||[]).find(t=>wlSet.has(t)) : null;
        if (!themedCand){
          aiRejectedIds.add(ev.id); // genuine off-watchlist noise → drop
          continue;
        }
        const floor = Math.max(ai.impactScore || 0, 60);
        enriched.push({
          id: ev.id,
          primaryTicker: themedCand,
          additionalTickers: mergeAddlTickers(ai.additionalTickers, ev, themedCand, wlSet, ai.summary),
          sectors: (ai.sectors||[]).filter(Boolean),
          eventType: ai.eventType || 'macro',
          summary: ai.summary || (ev.sources?.[0]?.headline || ''),
          ...aiSentiment(ai, themedCand, mergeAddlTickers(ai.additionalTickers, ev, themedCand, wlSet, ai.summary)),
          impact: { score: floor, tier: impactTier(floor) },
          relevanceConfidence: ai.relevanceConfidence ?? 0.6,
          ts: ev.ts,
          sources: ev.sources.map(s => ({ name:s.name, url:s.url, headline:s.headline, feed:s.feed, ts:s.ts })),
          sourceCount: ev.sourceCount,
          aiAnalyzed: true,
        });
        continue;
      }
      // Use the AI's ticker if it's a watchlist ticker the article actually
      // mentioned. If the AI picked a ticker NOT in this event's candidates (a
      // hallucination — e.g. tagging a Lucid story as TSLA), fall back to the
      // article's own primary candidate so the analysis attaches to the RIGHT
      // stock instead of a made-up one.
      const candList = ev.candidateTickers || [];
      let primaryTicker = ai.primaryTicker;
      if (!candList.includes(primaryTicker)){
        const realCand = candList.find(t => wlSet.has(t));
        if (!realCand){ aiRejectedIds.add(ev.id); continue; } // nothing valid → drop
        primaryTicker = realCand;
      }
      if (!wlSet.has(primaryTicker)){ aiRejectedIds.add(ev.id); continue; }
      enriched.push({
        id: ev.id,
        primaryTicker: primaryTicker,
        additionalTickers: mergeAddlTickers(ai.additionalTickers, ev, primaryTicker, wlSet, ai.summary),
        sectors: (ai.sectors||[]).filter(Boolean),
        eventType: ai.eventType || 'other',
        summary: ai.summary || '',
        ...aiSentiment(ai, primaryTicker, mergeAddlTickers(ai.additionalTickers, ev, primaryTicker, wlSet, ai.summary)),
        impact: { score: ai.impactScore || 0, tier: impactTier(ai.impactScore || 0) },
        relevanceConfidence: ai.relevanceConfidence ?? 1,
        ts: ev.ts,
        sources: ev.sources.map(s => ({ name:s.name, url:s.url, headline:s.headline, feed:s.feed, ts:s.ts })),
        sourceCount: ev.sourceCount,
        aiAnalyzed: true,
      });
    }
  }

  // ── Per-batch raw fallback ───────────────────────────────────────────────
  // Raw-fill any event that didn't get an AI verdict — whether its batch failed
  // entirely OR the AI returned the batch but omitted this event. EXCEPT events
  // the AI explicitly rejected as off-watchlist noise (NONE), which we drop.
  const enrichedIds = new Set(enriched.map(e => e.id));
  let rawCount = 0;
  for (let bi=0; bi<batches.length; bi++){
    for (const ev of batches[bi]){
      if (enrichedIds.has(ev.id)) continue;     // already AI-enriched (or raw-filled)
      if (aiRejectedIds.has(ev.id)) continue;    // AI said off-watchlist → drop
      const primary = ev.candidateTickers?.[0] || '';
      if (!primary || !wlSet.has(primary)) continue;
      // The omission pass appends its retry batches to `batches`, so an event
      // that never got a verdict sits in its original batch AND in every retry
      // batch. Without this, each copy was raw-filled: the same "Raw" card
      // showed two or three times in a row (2026-11-06, 8 events doubled).
      enrichedIds.add(ev.id);
      const headline = ev.sources?.[0]?.headline || '';
      const rawScore = Math.min(50, 20 + (ev.sourceCount||1)*5);
      enriched.push({
        id: ev.id,
        primaryTicker: primary,
        additionalTickers: (ev.candidateTickers||[]).slice(1).filter(t=>wlSet.has(t)),
        sectors: [],
        eventType: 'other',
        summary: headline,
        sentiment: { label: 'neutral', score: 0 },
        impact: { score: rawScore, tier: impactTier(rawScore) },
        relevanceConfidence: 0.5,
        ts: ev.ts,
        sources: (ev.sources||[]).map(s => ({ name:s.name, url:s.url, headline:s.headline, feed:s.feed, ts:s.ts })),
        sourceCount: ev.sourceCount,
        aiAnalyzed: false,
      });
      rawCount++;
    }
  }

  enriched.sort((a,b) => b.impact.score - a.impact.score || b.ts - a.ts);
  // Degraded means the AI phase genuinely failed to run (all models blocked /
  // timed out → nothing analyzed). If even a handful of events got real AI
  // verdicts, the pipeline worked — the rest being raw is just the low-signal
  // tail or AI-rejected noise, NOT a degraded build. Banner only shows when the
  // AI produced essentially nothing.
  const aiCount = enriched.filter(e=>e.aiAnalyzed).length;
  const degraded = aiCount < 3;
  await env.NEWSHUB_CACHE.put('stage:aistats', JSON.stringify({
    ...analysisStats, at: Date.now(), enrichedAI: aiCount, rawFallback: rawCount, totalOut: enriched.length,
  }), { expirationTtl: DIAG_TTL }).catch(()=>{});
  // articleCount is the fetch phase's raw yield. A build with 0 events AND 0
  // articles failed at fetch (sources blocked/starved); 0 events with articles > 0
  // means clustering/AI dropped everything. Without it the two are indistinguishable
  // from outside, which is what made the 6am zero-event builds so hard to diagnose.
  return { events: enriched, modelsUsed: [...modelsUsed], degraded, articleCount: articles.length, orca: articles.orca || null };
}

// ── Windowed AI analysis (for staged AI sub-stages) ───────────────────────
// Analyzes a SUBSET of pre-clustered events (one window's worth) and returns the
// AI-enriched results. Mirrors runPipeline's analyze+merge, but scoped to a few
// batches so each invocation stays within the Worker CPU/wall + subrequest budget.
// The full event set is clustered ONCE in the prep stage and stored in KV, so ids
// are stable across window invocations.
async function aiAnalyzeWindow(env, ctx, eventsSubset, wl, sectors){
  const wlSet = new Set(wl);
  const batches = [];
  for (let i=0; i<eventsSubset.length; i+=BATCH_SIZE) batches.push(eventsSubset.slice(i, i+BATCH_SIZE));
  const outputs = {};

  const avail = [];
  for (const entry of AI_CHAIN){
    if (entry.slow) continue;
    if (entry.provider === 'nim' && !env.NVIDIA_API_KEY) continue;
    const blockKey = entry.provider === 'nim'
      ? 'quota_block:nim:' + entry.model.replace('/','_')
      : 'quota_block:' + entry.model;
    try { if (await env.NEWSHUB_CACHE.get(blockKey)) continue; } catch(e){}
    avail.push(entry);
  }

  if (batches.length && avail.length){
    _aiDeadline = Date.now() + AI_PHASE_BUDGET_MS;
    _aiSubrequests = 0; _aiUseReserve = false; _aiSubBudget = aiSubBudgetFor(wl);
    // First pass on the STRONGEST model (see runPipeline note): round-robin onto
    // weak fallbacks left most events RAW; the strong primary returns full batches.
    const primary = avail[0];
    const jobs = batches.map((b, i) => ({ b, i }));
    const ran = await mapLimit(jobs, AI_CONCURRENCY,
      j => callModel(primary, j.b, env, ctx, wl, sectors).catch(() => null));
    ran.forEach((out, k) => { if (out){ outputs[jobs[k].i] = out; } });
    // One salvage round on a fallback model for dropped batches.
    let dropped = batches.map((b, i) => ({ b, i })).filter(x => !outputs[x.i]);
    if (dropped.length && avail.length > 1 && aiBudgetLeft()){
      const retried = await mapLimit(dropped, AI_CONCURRENCY,
        x => callModel(avail[(x.i + 1) % avail.length], x.b, env, ctx, wl, sectors).catch(() => null));
      retried.forEach((out, k) => { if (out){ outputs[dropped[k].i] = out; } });
    }
    _aiDeadline = 0; _aiSubrequests = 0;
  }

  const enriched = [];
  const modelsUsed = new Set();
  for (let bi=0; bi<batches.length; bi++){
    const out = outputs[bi];
    if (!out || !out.length) continue;
    if (out.__model) modelsUsed.add(out.__model);
    const map = new Map(out.map(o => [o.id, o]));
    for (const ev of batches[bi]){
      const ai = map.get(ev.id);
      // An AI primary the scanner never found, that only looks like a word in
      // the story ("Netflix" read as NET), falls through to the raw card.
      const aiLook = ai && !(ev.candidateTickers||[]).includes(ai.primaryTicker) &&
        tickerLookalike(ai.primaryTicker, [ai.summary||'', ...(ev.sources||[]).map(s => s && s.headline || '')].join(' . '));
      if (ai && !aiLook && ai.primaryTicker && ai.primaryTicker !== 'NONE' && wlSet.has(ai.primaryTicker)){
        enriched.push({
          id: ev.id,
          primaryTicker: ai.primaryTicker,
          additionalTickers: mergeAddlTickers(ai.additionalTickers, ev, ai.primaryTicker, wlSet, ai.summary),
          sectors: (ai.sectors||[]).filter(Boolean),
          eventType: ai.eventType || 'other',
          summary: ai.summary || '',
          ...aiSentiment(ai, ai.primaryTicker, mergeAddlTickers(ai.additionalTickers, ev, ai.primaryTicker, wlSet, ai.summary)),
          impact: { score: ai.impactScore || 0, tier: impactTier(ai.impactScore || 0) },
          relevanceConfidence: ai.relevanceConfidence ?? 1,
          ts: ev.ts,
          sources: ev.sources.map(s => ({ name:s.name, url:s.url, headline:s.headline, feed:s.feed, ts:s.ts })),
          sourceCount: ev.sourceCount,
          aiAnalyzed: true,
        });
      }
    }
  }
  return { enriched, modelsUsed: [...modelsUsed], availCount: avail.length };
}

// Build the final cached doc from clustered events + the AI-enriched results
// collected across all windows. Any event the AI didn't cover falls back to raw.
function finalizeEvents(events, enrichedList, wl){
  const wlSet = new Set(wl);
  // A re-delivered aiwin kick appends its window's results a second time, so
  // keep the first verdict per id.
  const enrichedIds = new Set();
  const enriched = enrichedList.filter(e => !enrichedIds.has(e.id) && enrichedIds.add(e.id));
  let rawCount = 0;
  for (const ev of events){
    if (enrichedIds.has(ev.id)) continue;
    const primary = ev.candidateTickers?.[0] || '';
    if (!primary || !wlSet.has(primary)) continue;
    enrichedIds.add(ev.id);   // one card per event, whatever the input repeats
    const headline = ev.sources?.[0]?.headline || '';
    const rawScore = Math.min(50, 20 + (ev.sourceCount||1)*5);
    enriched.push({
      id: ev.id, primaryTicker: primary,
      additionalTickers: (ev.candidateTickers||[]).slice(1).filter(t=>wlSet.has(t)),
      sectors: [], eventType:'other', summary: headline,
      sentiment: { label:'neutral', score:0 },
      impact: { score: rawScore, tier: impactTier(rawScore) },
      relevanceConfidence: 0.5, ts: ev.ts,
      sources: (ev.sources||[]).map(s => ({ name:s.name, url:s.url, headline:s.headline, feed:s.feed, ts:s.ts })),
      sourceCount: ev.sourceCount, aiAnalyzed: false,
    });
    rawCount++;
  }
  enriched.sort((a,b) => b.impact.score - a.impact.score || b.ts - a.ts);
  const degraded = enriched.length > 0 && rawCount > enriched.length / 2;
  return { events: enriched, degraded };
}

// Turn the model's sentiment into { sentiment, tickerSentiment } for one event.
// tickerSentiment maps each tagged ticker to its OWN { label, score }; the
// event's sentiment is always the primary (subject) ticker's. Guards, all seen
// in real output:
//  - a label and score that disagree: "neutral" with -0.5 is a bear call the
//    model talked itself out of, so a clear score (|s| >= 0.25) sets the label;
//    a bull/bear label with a 0 or opposite-signed score gets a matching sign.
//  - primaryTicker replaced by the hallucination fallback: the model's overall
//    verdict was for ANOTHER ticker, so the new primary uses its own entry, or
//    neutral if the model gave it none.
//  - an overall "neutral" next to a signed entry for the same primary is the old
//    averaging habit (bear subject + bull rival = neutral) — the entry wins.
function cleanSent(label, score){
  let sc = typeof score === 'number' && isFinite(score) ? Math.max(-1, Math.min(1, score)) : 0;
  let lb = (label === 'bull' || label === 'bear') ? label : 'neutral';
  if (lb === 'neutral' && Math.abs(sc) >= 0.25) lb = sc > 0 ? 'bull' : 'bear';
  if (lb === 'bull' && sc <= 0) sc = sc < 0 ? -sc : 0.3;
  if (lb === 'bear' && sc >= 0) sc = sc > 0 ? -sc : -0.3;
  if (lb === 'neutral') sc = Math.max(-0.2, Math.min(0.2, sc));
  return { label: lb, score: Math.round(sc * 100) / 100 };
}
function aiSentiment(ai, primary, addl){
  const per = {};
  for (const t of (Array.isArray(ai.tickerSentiments) ? ai.tickerSentiments : [])){
    const k = String((t && t.ticker) || '').toUpperCase();
    if (k && !per[k]) per[k] = cleanSent(t.sentiment, t.score);
  }
  let overall = cleanSent(ai.sentiment, ai.sentimentScore);
  const own = per[primary];
  if (String(ai.primaryTicker || '').toUpperCase() !== primary) overall = own || { label:'neutral', score:0 };
  else if (own && overall.label === 'neutral' && own.label !== 'neutral') overall = own;
  const tickerSentiment = { [primary]: overall };
  for (const t of (addl || [])) if (per[t]) tickerSentiment[t] = per[t];
  return { sentiment: overall, tickerSentiment };
}

// The AI's additionalTickers alone is not enough. It routinely names a second
// watchlist company in the summary and still returns additionalTickers: [] — which
// is how "Marvell's deal with Google" shipped tagged GOOGL-only while the summary
// discussed MRVL. candidateTickers is scanner-derived (mentionedTickers() reads the
// real article text), so union the two and let the scanner backstop the model.
//
// But the union must not tag a story with every company its article body
// mentions: "Nvidia's board explores replacing Jensen Huang" shipped with 17
// additional tickers (2026-11-12) because the piece ran through the market.
// When we have the story's own words (its headlines + the AI summary), a name
// the story itself states is kept; a name only the body or the model brought
// in is kept just while the list stays short (ADDL_UNSTATED_MAX).
const ADDL_MAX = 8, ADDL_UNSTATED_MAX = 3;
function mergeAddlTickers(aiAddl, ev, primary, wlSet, aiSummary){
  const all = [];
  const seen = new Set([primary]);
  for (const t of [...(aiAddl||[]), ...((ev && ev.candidateTickers)||[])]){
    const u = (t||'').toUpperCase();
    if (!u || seen.has(u) || !wlSet.has(u)) continue;
    seen.add(u); all.push(u);
  }
  const text = [aiSummary || '', ...(((ev && ev.sources) || []).map(s => s && s.headline || ''))].join(' . ').trim();
  if (!text) return all;
  const stated = new Set(mentionedTickers(text, all));
  const aiSet = new Set((aiAddl||[]).map(t => (t||'').toUpperCase()));
  const out = all.filter(t => stated.has(t)).slice(0, ADDL_MAX);
  for (const t of all){
    if (out.length >= ADDL_UNSTATED_MAX || out.length >= ADDL_MAX) break;
    if (!stated.has(t) && aiSet.has(t) && !tickerLookalike(t, text)) out.push(t);
  }
  return out;
}

// Build raw (unanalyzed) events directly from staged articles — used as a last
// resort if the AI stage throws, so the feed still shows headlines instead of
// polling forever. Mirrors the per-event raw shape produced inside runPipeline.
function rawFallbackEvents(articles, wl){
  const wlSet = new Set(wl);
  let events = clusterArticles(articles, wl);
  events = selectTopEvents(events, MAX_EVENTS, PER_TICKER_CAP);
  const out = [];
  for (const ev of events){
    const primary = ev.candidateTickers?.[0] || '';
    if (!primary || !wlSet.has(primary)) continue;
    const headline = ev.sources?.[0]?.headline || '';
    const rawScore = Math.min(50, 20 + (ev.sourceCount||1)*5);
    out.push({
      id: ev.id,
      primaryTicker: primary,
      additionalTickers: (ev.candidateTickers||[]).slice(1).filter(t=>wlSet.has(t)),
      sectors: [], eventType: 'other', summary: headline,
      sentiment: { label:'neutral', score:0 },
      impact: { score: rawScore, tier: impactTier(rawScore) },
      relevanceConfidence: 0.5, ts: ev.ts,
      sources: (ev.sources||[]).map(s => ({ name:s.name, url:s.url, headline:s.headline, feed:s.feed, ts:s.ts })),
      sourceCount: ev.sourceCount, aiAnalyzed: false,
    });
  }
  out.sort((a,b) => b.impact.score - a.impact.score || b.ts - a.ts);
  return out;
}

// Cron variant: no inbound request, so origin is passed explicitly (env.WORKER_ORIGIN).
// Builds the default watchlist into the default cache key.
async function startStagedBuildCron(env, ctx, origin, useLimitedAPIs){
  const cacheKey = 'events:v1', lockKey = 'build:lock';
  // Respect an in-progress build (e.g. a user force-fresh) — don't double-build.
  const existing = await env.NEWSHUB_CACHE.get(lockKey).catch(()=>null);
  if (existing) { console.log('Cron skipped: build already in progress'); return; }
  await env.NEWSHUB_CACHE.put(lockKey, '1', { expirationTtl: 600 });

  const wl = WATCHLIST, sectors = SECTORS;
  const buildId = cacheKey.replace(/[^a-zA-Z0-9]/g,'_') + '_' + Date.now().toString(36);
  const slices = sliceTickers(wl);
  const k = stageKeys(buildId);
  // Only the meta: the first fetch stage reads a missing articles key as [] (KV
  // writes are account 1's daily limit; an empty seed was one wasted write a build).
  await env.NEWSHUB_CACHE.put(k.meta, JSON.stringify({
    wl, sectors, useLimited: !!useLimitedAPIs, cacheKey, lockKey,
    sliceCount: slices.length, nextSlice: 0,
  }), { expirationTtl: STAGE_TTL });
  await kickStage(env, origin, buildId, 'fetch', 0);
}

// ─── Build pipeline + write to KV ────────────────────────────────────────
// prefetchedArticles: supplied by the staged orchestrator (articles already
// gathered across separate invocations). When omitted, fetches inline — used by
// the simple/legacy path and small custom watchlists that fit under the cap.
async function buildAndCache(env, ctx, useLimitedAPIs, wl, sectors, cacheKey, lockKey, prefetchedArticles){
  wl = wl || WATCHLIST; sectors = sectors || SECTORS;
  cacheKey = cacheKey || 'events:v1';
  lockKey = lockKey || 'build:lock';
  let result;
  try {
    result = await runPipeline(env, ctx, useLimitedAPIs, wl, sectors, prefetchedArticles);
  } catch(e){
    // Capture WHY the build died (visible via /_stage-debug) and still write a
    // result so the poller stops. Without this a throw leaves no cache → stuck
    // "Building" forever.
    const info = { stage:'inline-build', msg:e.message, stack:(e.stack||'').slice(0,1000), at:Date.now() };
    await env.NEWSHUB_CACHE.put('stage:lasterror', JSON.stringify(info), { expirationTtl: DIAG_TTL }).catch(()=>{});
    console.error('inline build threw:', e.message, e.stack);
    result = { events: [], modelsUsed: [], degraded: true, articleCount: 0 };
  }
  const body = JSON.stringify({
    events: result.events,
    generatedAt: Date.now(),
    watchlist: wl,
    sectors: sectors,
    modelsUsed: result.modelsUsed,
    degraded: result.degraded || false,
    articleCount: result.articleCount ?? null,
    orca: result.orca || null,
  });
  // ALWAYS write a result so the client poller terminates — it must be cached, or
  // every poll re-kicks a fresh build → infinite "Building…" loop.
  // A degraded (raw) build USED to get a 600s TTL, on the theory that a short life
  // made it "self-heal soon". It doesn't: nothing rebuilds on a timer. Opening the
  // News tab is a pure cacheOnly PEEK, and the cron runs once a day — so a degraded
  // 6am build simply EVAPORATED at 6:10am and left an empty cache. The worker's
  // Firebase push can't work either (App Check — see the note above
  // pushMarketCalToFirebase), so the UI then fell all the way back to whatever the
  // browser last wrote, i.e. "updated 18 hours ago" with no way to recover.
  // Raw headlines with no AI summary still beat an empty feed, so a degraded build
  // now survives the morning; any good build (or Force fresh, which bypasses cache)
  // overwrites it.
  const ttl = result.degraded ? 14400 : CACHE_TTL; // 4h for raw, 6h for good
  // ...but a build that produced NOTHING must never overwrite a doc that has real
  // news in it. That write is what turned a failed 6am build into a blank feed:
  // yesterday's perfectly readable headlines were replaced by "events: []", so the
  // News tab had nothing to show and Refresh was the only way out. Leaving the last
  // good doc in place means a failed build is invisible — you keep reading the
  // previous build until a later one succeeds. The client keeps its own generatedAt
  // check, so it still knows this morning's build hasn't landed and keeps trying.
  let keptPrevious = false;
  if (!result.events.length){
    try {
      const prev = await env.NEWSHUB_CACHE.get(cacheKey);
      if (prev){ const pj = JSON.parse(prev); keptPrevious = Array.isArray(pj.events) && pj.events.length > 0; }
    } catch(e){}
  }
  if (!keptPrevious) await env.NEWSHUB_CACHE.put(cacheKey, body, { expirationTtl: ttl });
  await env.NEWSHUB_CACHE.delete(lockKey); // release build lock
  // Push to Firebase so the client's onSnapshot auto-displays the finished build
  // (whether the News tab is open or not) — no polling needed. Only push non-empty
  // results so a failed/empty build never wipes the last good news. Fire-and-forget;
  // a Firestore hiccup must never fail the build.
  if (result.events && result.events.length){
    const p = pushNewsToFirebase(result).catch(e => console.warn('[news] firebase push failed:', e.message));
    if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  }
  console.log(`Pipeline done: ${result.events.length} events (${result.articleCount ?? '?'} articles), degraded=${result.degraded}, ttl=${ttl}, wl=${wl.length}${keptPrevious?' — EMPTY, kept previous cached doc':''}`);
  return body;
}

// ─── STAGED BUILD ORCHESTRATION ───────────────────────────────────────────
// Why: one invocation can't make all fetch+AI subrequests (50-cap). So we split:
//   • N "fetch" invocations, each gathering one ticker-slice → append to KV stage
//   • 1 "ai" invocation, reading the staged articles → cluster + AI + cache
// Each invocation is triggered by the worker calling its OWN URL (self-fetch),
// giving every stage a fresh 50-subrequest budget. State passes through KV.
//
// A build is identified by a buildId; staging keys are namespaced under it and
// auto-expire so a crashed build leaves no litter.
const STAGE_TTL = 900; // 15 min — must exceed the full staged chain (fetch slices + AI prep + windows + finalize, run sequentially)

function stageKeys(buildId){
  return {
    meta:     'stage:'+buildId+':meta',     // { wl, sectors, useLimited, cacheKey, lockKey, slices, doneSlices }
    articles: 'stage:'+buildId+':articles', // accumulated raw articles (JSON array)
    events:   'stage:'+buildId+':events',   // clustered+selected events (fixed, ids stable)
    enriched: 'stage:'+buildId+':enriched', // AI-enriched results accumulated across windows
  };
}
// How many BATCHES of events each AI window invocation processes. Kept small so a
// window (≈BATCH_SIZE*AI_WINDOW_BATCHES events of NIM calls) finishes well inside
// the Worker CPU/wall budget. 9 batches → ~5 windows.
const AI_WINDOW_BATCHES = 2;

// Derive the worker's own origin from the inbound request so self-invocation
// hits the same deployment.
function selfOrigin(req){
  try { return new URL(req.url).origin; } catch(e){ return null; }
}

// Kick a staged build. Writes meta + empty articles, then fires the FIRST fetch
// stage. Returns immediately (caller already holds the build lock).
async function startStagedBuild(env, ctx, req, useLimitedAPIs, wl, sectors, cacheKey, lockKey){
  const buildId = cacheKey.replace(/[^a-zA-Z0-9]/g,'_') + '_' + Date.now().toString(36);
  const slices = sliceTickers(wl);
  const k = stageKeys(buildId);
  // Only the meta: the first fetch stage reads a missing articles key as [] (KV
  // writes are account 1's daily limit; an empty seed was one wasted write a build).
  await env.NEWSHUB_CACHE.put(k.meta, JSON.stringify({
    wl, sectors, useLimited: !!useLimitedAPIs, cacheKey, lockKey,
    sliceCount: slices.length, nextSlice: 0,
  }), { expirationTtl: STAGE_TTL });
  // Fire the first fetch stage. Prefer the SELF binding; fall back to HTTP origin.
  // Only if NEITHER exists do we inline-build (correct, but cap-bound).
  const origin = selfOrigin(req) || env.WORKER_ORIGIN || null;
  if (!env.SELF && !origin){
    await buildAndCache(env, ctx, useLimitedAPIs, wl, sectors, cacheKey, lockKey);
    return;
  }
  await kickStage(env, origin, buildId, 'fetch', 0);
}

// Fire one stage as a fresh self-invocation. Fire-and-forget: we don't await the
// body, just the dispatch, so the current invocation can return.
// Prefer the SELF service binding (worker → itself via RPC) — a plain fetch() to
// our own workers.dev hostname loops back and 404s on many CF setups. The binding
// dispatches a genuinely fresh invocation (own 50-subrequest budget) with no
// hostname loopback. Falls back to HTTP self-fetch only if the binding is absent.
async function kickStage(env, origin, buildId, stage, sliceIdx){
  const path = `/_stage?build=${encodeURIComponent(buildId)}&stage=${stage}` +
               (sliceIdx!=null ? `&slice=${sliceIdx}` : '') +
               `&key=${encodeURIComponent(env.STAGE_SECRET||'')}`;
  const url = (env.SELF && typeof env.SELF.fetch === 'function') ? ('https://self' + path)
            : ((origin || env.WORKER_ORIGIN || '') + path);
  const doFetch = (env.SELF && typeof env.SELF.fetch === 'function')
    ? env.SELF.fetch(url, { method:'POST' })
    : fetch(url, { method:'POST' });
  // We only need the request to LAND (which starts the next invocation). We do
  // NOT want to block until the entire downstream chain finishes — otherwise the
  // first stage's invocation would stay alive for the whole multi-minute build and
  // get reaped. Race the dispatch against a short delay: long enough for the
  // subrequest to be sent, short enough not to hold this invocation.
  try {
    await Promise.race([
      doFetch.then(r => r.text().catch(()=>{})).catch(e => console.error('kick fetch err:', e.message)),
      new Promise(res => setTimeout(res, 1500)),
    ]);
  } catch(e){ console.error('kickStage dispatch failed:', e.message); }
}

// Stash a stage error so it's readable via /_stage-debug (CF runtime kills don't
// throw, but real JS errors do — this captures those).
async function stashStageError(env, stageLabel, buildId, e, count){
  const info = { stage:stageLabel, buildId, msg:e.message, stack:(e.stack||'').slice(0,800), at:Date.now(), count };
  console.error(`stage ${stageLabel} threw:`, e.message, e.stack);
  await env.NEWSHUB_CACHE.put('stage:lasterror', JSON.stringify(info), { expirationTtl: DIAG_TTL }).catch(()=>{});
}

// Write a raw-degraded result so the client poller terminates + headlines show,
// when the AI path fails. Accepts either staged articles (cluster fresh) or an
// already-clustered events array.
async function writeRawFallback(env, meta, articles, events){
  try {
    const rawEvents = events
      ? finalizeEvents(events, [], meta.wl).events
      : rawFallbackEvents(articles||[], meta.wl);
    const body = JSON.stringify({ events: rawEvents, generatedAt: Date.now(), watchlist: meta.wl, sectors: meta.sectors, modelsUsed: [], degraded: true });
    await env.NEWSHUB_CACHE.put(meta.cacheKey, body, { expirationTtl: 600 });
  } catch(e){ console.error('raw fallback write failed:', e.message); }
  await env.NEWSHUB_CACHE.delete(meta.lockKey).catch(()=>{});
}

// Delete all staging keys for a build.
// Only the meta key is deleted: without it a stray late stage call answers 410
// instead of running the build again. The other three expire with STAGE_TTL on
// their own, and a delete spends the same 1,000-a-day budget as a write.
async function cleanupStage(env, k){
  await env.NEWSHUB_CACHE.delete(k.meta).catch(()=>{});
}

// Handle a single stage invocation. Returns a Response (the dispatcher ignores
// the body — what matters is the side effects + the NEXT kickStage).
async function handleStage(env, ctx, req, buildId, stage, sliceIdx){
  const k = stageKeys(buildId);
  const metaRaw = await env.NEWSHUB_CACHE.get(k.meta);
  if (!metaRaw) return new Response(JSON.stringify({ error:'stage meta missing/expired', buildId }), { status:410, headers:{...cors(),'Content-Type':'application/json'} });
  const meta = JSON.parse(metaRaw);
  const wl = meta.wl, sectors = meta.sectors, useLimited = meta.useLimited;
  // Each stage is a fresh invocation, so the derived alias/theme overlays start
  // empty — re-hydrate from KV so isRelevant() and broadenByTheme() see AI-derived
  // aliases + industry keywords during this slice's fetch.
  await hydrateMeta(wl, env);
  const slices = sliceTickers(wl);
  const origin = selfOrigin(req);

  if (stage === 'fetch'){
    const i = sliceIdx|0;
    const slice = slices[i] || [];
    // Limited sources + general are gathered ONCE, on slice 0, against the full WL.
    const got = await fetchSlice(env, wl, {
      tickers: slice,
      includeGeneral: i === 0,
      includeLimited: i === 0 && useLimited,
    });
    // Append this slice's articles to the staged accumulator (last-write-wins is
    // safe here because stages run strictly sequentially, one after the next).
    const prevRaw = await env.NEWSHUB_CACHE.get(k.articles).catch(()=>'[]');
    let prev = [];
    try { prev = JSON.parse(prevRaw||'[]'); } catch(e){ prev = []; }
    const merged = prev.concat(got);
    await env.NEWSHUB_CACHE.put(k.articles, JSON.stringify(merged), { expirationTtl: STAGE_TTL });

    const next = i + 1;
    // Dispatch the next stage WITHOUT blocking on its completion. Earlier we
    // awaited it, but env.SELF.fetch() resolves only when the callee RESPONDS —
    // and since each stage awaited ITS successor, slice 0 ended up blocking on the
    // entire downstream chain (all fetch slices + the full ~40s AI phase) in a
    // single invocation, which blew the per-invocation wall-clock and got killed
    // mid-AI → no cache written. Firing in waitUntil lets THIS invocation return
    // immediately while the SELF binding spins up the next as its own invocation.
    const nextStage = next < slices.length ? 'fetch' : 'ai';
    const nextSlice = next < slices.length ? next : null;
    ctx.waitUntil(kickStage(env, origin, buildId, nextStage, nextSlice));
    return new Response(JSON.stringify({ ok:true, stage:'fetch', slice:i, gathered:got.length, total:merged.length }),
      { headers:{...cors(),'Content-Type':'application/json'} });
  }

  // ── AI PREP: cluster + select events ONCE, store them, kick first window. ──
  // Clustering happens a single time so event ids are stable across windows.
  if (stage === 'ai'){
    let articles = [];
    try { articles = JSON.parse(await env.NEWSHUB_CACHE.get(k.articles) || '[]'); } catch(e){ articles = []; }
    try {
      let events = clusterArticles(articles, wl);
      events = selectTopEvents(events, MAX_EVENTS, PER_TICKER_CAP);
      // No empty `enriched` seed: the windows read a missing key as [] (one KV write a build saved).
      await env.NEWSHUB_CACHE.put(k.events, JSON.stringify(events), { expirationTtl: STAGE_TTL });
      ctx.waitUntil(kickStage(env, origin, buildId, 'aiwin', 0));
      return new Response(JSON.stringify({ ok:true, stage:'ai-prep', events:events.length }),
        { headers:{...cors(),'Content-Type':'application/json'} });
    } catch(e){
      await stashStageError(env, 'ai-prep', buildId, e, articles.length);
      await writeRawFallback(env, meta, articles);
      ctx.waitUntil(cleanupStage(env, k));
      return new Response(JSON.stringify({ ok:false, stage:'ai-prep', err:e.message }),
        { status:500, headers:{...cors(),'Content-Type':'application/json'} });
    }
  }

  // ── AI WINDOW: analyze one slice of batches, append enriched, kick next. ──
  if (stage === 'aiwin'){
    const cursor = sliceIdx|0; // here sliceIdx = batch-window index
    let events = [], enrichedSoFar = [];
    try { events = JSON.parse(await env.NEWSHUB_CACHE.get(k.events) || '[]'); } catch(e){ events = []; }
    try { enrichedSoFar = JSON.parse(await env.NEWSHUB_CACHE.get(k.enriched) || '[]'); } catch(e){ enrichedSoFar = []; }

    const eventsPerWindow = AI_WINDOW_BATCHES * BATCH_SIZE;
    const start = cursor * eventsPerWindow;
    const windowEvents = events.slice(start, start + eventsPerWindow);
    const totalWindows = Math.ceil(events.length / eventsPerWindow);

    let winEnriched = 0, winAvail = -1;
    try {
      if (windowEvents.length){
        const res = await aiAnalyzeWindow(env, ctx, windowEvents, wl, sectors);
        winEnriched = res.enriched.length;
        winAvail = res.availCount;
        if (res.enriched.length){
          enrichedSoFar = enrichedSoFar.concat(res.enriched);
          await env.NEWSHUB_CACHE.put(k.enriched, JSON.stringify(enrichedSoFar), { expirationTtl: STAGE_TTL });
        }
      }
    } catch(e){
      // A window failing shouldn't kill the build — log + continue; missing events
      // get raw fallback at finalize.
      await stashStageError(env, 'aiwin:'+cursor, buildId, e, windowEvents.length);
    }
    const next = cursor + 1;
    // Status breadcrumb so /_stage-debug shows whether windows fire + why 0 enriched.
    // Written on the LAST window, and on any window that enriched nothing (the case it
    // exists to explain), not on every window: it was ~4 KV writes a build for a
    // diagnostic the next window overwrote anyway (2026-11-16, account 1's KV alert).
    if (next >= totalWindows || (windowEvents.length && !winEnriched)){
      await env.NEWSHUB_CACHE.put('stage:winstatus', JSON.stringify({
        buildId, window:cursor, windowEvents:windowEvents.length, availModels:winAvail,
        windowEnriched:winEnriched, totalSoFar:enrichedSoFar.length, at:Date.now(),
      }), { expirationTtl: DIAG_TTL }).catch(()=>{});
    }

    if (next < totalWindows){
      ctx.waitUntil(kickStage(env, origin, buildId, 'aiwin', next));
    } else {
      ctx.waitUntil(kickStage(env, origin, buildId, 'aifin', null));
    }
    return new Response(JSON.stringify({ ok:true, stage:'aiwin', window:cursor, totalWindows, windowEvents:windowEvents.length }),
      { headers:{...cors(),'Content-Type':'application/json'} });
  }

  // ── AI FINALIZE: merge enriched + raw fallback → write cache, cleanup. ──
  if (stage === 'aifin'){
    let events = [], enrichedList = [];
    try { events = JSON.parse(await env.NEWSHUB_CACHE.get(k.events) || '[]'); } catch(e){ events = []; }
    try { enrichedList = JSON.parse(await env.NEWSHUB_CACHE.get(k.enriched) || '[]'); } catch(e){ enrichedList = []; }
    try {
      const { events: finalEvents, degraded } = finalizeEvents(events, enrichedList, wl);
      const anyAnalyzed = enrichedList.some(e => e.aiAnalyzed);
      const body = JSON.stringify({
        events: finalEvents, generatedAt: Date.now(), watchlist: wl, sectors,
        modelsUsed: anyAnalyzed ? ['nim/gemini'] : [], degraded,
      });
      const ttl = degraded ? 600 : CACHE_TTL;
      await env.NEWSHUB_CACHE.put(meta.cacheKey, body, { expirationTtl: ttl });
      await env.NEWSHUB_CACHE.delete(meta.lockKey).catch(()=>{});
      // Push to Firebase so the client's onSnapshot AUTO-DISPLAYS the finished build
      // with no polling. The staged path (large watchlists) usually outlasts the
      // client's poll cap, so without this the News tab only updates on a tab
      // remount. Mirrors buildAndCache; only push non-empty results so a failed
      // build never wipes the last good news. Fire-and-forget.
      if (finalEvents && finalEvents.length){
        ctx.waitUntil(pushNewsToFirebase({ events: finalEvents, degraded })
          .catch(e => console.warn('[news] staged firebase push failed:', e.message)));
      }
    } catch(e){
      await stashStageError(env, 'aifin', buildId, e, enrichedList.length);
      await writeRawFallback(env, meta, null, events);
    }
    ctx.waitUntil(cleanupStage(env, k));
    return new Response(JSON.stringify({ ok:true, stage:'aifin', enriched:enrichedList.length, events:events.length }),
      { headers:{...cors(),'Content-Type':'application/json'} });
  }

  return new Response(JSON.stringify({ error:'unknown stage', stage }), { status:400, headers:{...cors(),'Content-Type':'application/json'} });
}

// ─── NEWS DIGEST — the Summary overlay ────────────────────────────────────
// ONE AI call that reads the finished build and writes the market read for it.
//
// ── Why this is cheap, and must stay cheap ─────────────────────────────────
// The digest NEVER re-fetches articles and NEVER re-analyzes events. Its input
// is the build's own output — events that already carry an AI summary, a
// sentiment and an impact score — so the whole watchlist compresses to ~5k
// tokens of one-line-per-event text. That is a single call against a model's
// daily request quota, versus the 7-16 the analysis phase spends.
//
// It is also cached HARDER than the news itself: the KV key embeds the build's
// generatedAt, so one digest is generated per BUILD, not per view. Opening the
// Summary overlay ten times, on three devices, costs exactly zero after the
// first. A new build mints a new key; the old digest just ages out.
//
// ── Why it does NOT run inside the build invocation ────────────────────────
// It can't. A build already spends ~46 of Cloudflare's 50 subrequests per
// invocation (see BUILD_SUBREQUEST_CAP and the note above FINNHUB_PER_TICKER_CAP
// about a 34-ticker build hitting 57 and being killed before it wrote anything).
// Adding an AI call to that budget risks exactly that failure, and a broken
// build is a far worse outcome than a summary that arrives a few seconds later.
// So the digest lives on its own endpoint with its own fresh 50-subrequest
// budget, and the CLIENT warms it in the background the moment a build lands —
// which is what makes it "already there" when the overlay opens.
const SUMMARY_TTL = 7*86400; // 7 days. The key is pinned to one build's
                             // generatedAt so it can never go stale, and the doc
                             // is a few KB — so there is no reason for it to
                             // expire before the build it describes stops being
                             // the one on screen. It MUST outlive the 6h news
                             // cache (CACHE_TTL) by a wide margin: the client
                             // goes on showing a build from Firebase long after
                             // the worker's copy of it is gone, and the digest
                             // has to still be there when it does.
const SUMMARY_LOCK_TTL = 90; // one generation is ~4-8s; this only stops two
                             // devices opening Summary at once from both paying.

// Digest model chain, DELIBERATELY led by a different model than AI_CHAIN.
// The analysis phase pounds gemini-3.1-flash-lite (7-16 calls/build), so leading
// the digest with the same model would make the two compete for one daily request
// quota. gemini-2.5-flash is only a FALLBACK for analysis, so its quota is
// essentially untouched — and it is the stronger synthesizer of the two, which is
// what a once-per-build summarization call should be spending on.
//
// Every entry below was run against a real 56-event build before being listed
// (via ?model=&nocache=1) — measured latency in the comments. (gemini-2.0-flash
// was never here: it failed this digest twice in a row, and Google has since
// retired it.)
const SUMMARY_CHAIN = [
  { provider:'gemini', model:'gemini-2.5-flash' },       // PRIMARY ~5.9s — richest synthesis, and analysis only uses it as a fallback so the quotas stay separate
  { provider:'gemini', model:'gemini-3.1-flash-lite' },  // ~4.9s — tight and fast, but shares its quota with the analysis phase's primary
  { provider:'gemini', model:'gemini-2.5-flash-lite' },  // ~3.3s — fastest, thinner notes
  { provider:'gemini', model:'gemini-3.5-flash' },       // ~8.3s — slow thinker, last Gemini resort
  { provider:'nim',    model:'meta/llama-3.1-70b-instruct' }, // separate provider — survives a Gemini-wide daily cap
];

const DIGEST_SCHEMA = {
  type: 'OBJECT',
  properties: {
    headline:  { type:'STRING' },
    tone:      { type:'STRING', enum:['bull','bear','mixed'] },
    toneScore: { type:'NUMBER' },
    overview:  { type:'STRING' },
    keyPoints: { type:'ARRAY', items:{ type:'OBJECT', properties:{
      text:    { type:'STRING' },
      stance:  { type:'STRING', enum:['bull','bear','neutral'] },
      tickerStances: { type:'ARRAY', items:{ type:'OBJECT', properties:{
        ticker: { type:'STRING' },
        stance: { type:'STRING', enum:['bull','bear','neutral'] },
      }, required:['ticker','stance'] } },
    }, required:['text','stance','tickerStances'] } },
    tickers:   { type:'ARRAY', items:{ type:'OBJECT', properties:{
      ticker: { type:'STRING' },
      stance: { type:'STRING', enum:['bull','bear','neutral'] },
      note:   { type:'STRING' },
    }, required:['ticker','stance','note'] } },
    themes:    { type:'ARRAY', items:{ type:'OBJECT', properties:{
      name:   { type:'STRING' },
      stance: { type:'STRING', enum:['bull','bear','neutral'] },
      note:   { type:'STRING' },
    }, required:['name','stance','note'] } },
    risks:     { type:'ARRAY', items:{ type:'STRING' } },
    watch:     { type:'ARRAY', items:{ type:'STRING' } },
  },
  // toneScore must be required: left optional, gemini-2.5-flash dropped it
  // every time and the Summary gauge sat at 0.00 (2026-12-11).
  required: ['headline','tone','toneScore','overview','keyPoints','tickers','themes'],
};

// One line per event. This is the whole model input, so it is packed: no ids, no
// urls, no source lists — none of that changes the market read, and all of it
// would multiply the token count. Highest-impact first so a truncating model
// still sees what matters.
// Each ticker carries its OWN verdict (tickerSentiment), subject first, so the
// digest can't blur "bad for NVDA, good for AMD" into one neutral point.
// Builds from before 2026-11-12 have no tickerSentiment: the subject gets the
// event's sentiment and the rest are listed bare.
function evTickerSents(e){
  const ts = (e && e.tickerSentiment) || {};
  const out = [];
  const tks = [e.primaryTicker, ...(e.additionalTickers||[])].filter(Boolean);
  tks.forEach((t, i) => {
    const s = ts[t] || (i === 0 ? e.sentiment : null);
    out.push({ ticker: t, label: s ? (s.label || 'neutral') : null, score: s && typeof s.score === 'number' ? s.score : 0, subject: i === 0 });
  });
  return out;
}
// ── The tape: how the names actually traded (2026-11-18) ───────────────────
// The digest used to see only the news, never the market's answer to it. On
// 2026-11-18 it led with "Nvidia faces leadership uncertainty" while NVDA was
// +5% after hours and +3-4% pre-market on a beat-and-raise, with AMD, AVGO and
// TSM up beside it: the CEO exit was days old and already in the price (NVDA
// had fallen ~25% that month). So the digest now reads each name's last session
// and its pre/after-hours move (buildMarket: Yahoo spark, 2 fetches, no KV, its
// own invocation's budget) and treats the tape as the referee. A tape that
// cannot be read leaves the digest exactly as before.
const TAPE_RULES = `- MARKET REACTION is the market's verdict on this news. When a name's news reads one way but it is moving 2%+ the other way, the market is trading a different story: say which one and why (e.g. "the beat outweighs a CEO exit already in the price"), and set that name's stance with the tape. Keep the news stance only when the news is newer than the move (a fresh shock the tape has not met yet).
- News the stock has already moved on is priced in. Do not lead with it; lead with what is moving prices now.
- The headline and tone must fit the tape: a broad rally in the names that matter is not a bearish read.
`;
const fmtPct = v => (v > 0 ? '+' : '') + v.toFixed(1) + '%';
function tapeMove(s){
  if (!s) return null;
  const dp = typeof s.dp === 'number' && isFinite(s.dp) ? +s.dp.toFixed(2) : null;
  const ext = s.ext && typeof s.ext.dp === 'number' && isFinite(s.ext.dp) ? { kind: s.ext.kind, dp: +s.ext.dp.toFixed(2) } : null;
  return dp == null && !ext ? null : { dp, ext };
}
// Read the tape for the names in these events. Never throws: null = no tape.
async function fetchTape(events, wl){
  const inWl = new Set((wl || []).map(t => String(t).toUpperCase()));
  const tk = [];
  for (const e of (events || [])) for (const t of [e.primaryTicker, ...(e.additionalTickers || [])])
    if (t && inWl.has(t) && !tk.includes(t)) tk.push(t);
  if (!tk.length) return null;
  try {
    const m = await Promise.race([buildMarket(tk.slice(0, 40)), new Promise(res => setTimeout(() => res(null), 9000))]);
    if (!m || !m.ok) return null;
    const stocks = {};
    for (const t of Object.keys(m.stocks || {})){ const mv = tapeMove(m.stocks[t]); if (mv) stocks[t] = mv; }
    if (!Object.keys(stocks).length) return null;
    const context = (m.context || []).filter(c => typeof c.dp === 'number' && isFinite(c.dp)).map(c => ({ label: c.label, dp: +c.dp.toFixed(2) }));
    return { asOf: m.asOf || Date.now(), stocks, context };
  } catch(e){ return null; }
}
function tapeBlock(tape){
  if (!tape || !tape.stocks) return '';
  const at = new Intl.DateTimeFormat('en-US', { timeZone:'America/New_York', weekday:'short', hour:'numeric', minute:'2-digit' }).format(new Date(tape.asOf));
  const lines = Object.entries(tape.stocks).map(([t, m]) => {
    const parts = [];
    if (m.dp != null) parts.push('last session ' + fmtPct(m.dp));
    if (m.ext) parts.push((m.ext.kind === 'pre' ? 'pre-market ' : 'after hours ') + fmtPct(m.ext.dp));
    return `${t}: ${parts.join(', ')}`;
  });
  const ctx = (tape.context || []).map(c => `${c.label} ${fmtPct(c.dp)}`).join(', ');
  return `
MARKET REACTION (as of ${at} ET; "last session" = the last regular session vs the close before it; pre-market is vs that close, after hours vs the regular close)
${lines.join('\n')}${ctx ? '\nMarket: ' + ctx : ''}
`;
}
// The moves the overlay shows beside each name, for the names the digest uses.
function digestMoves(d, tape){
  if (!tape || !tape.stocks) return null;
  const names = new Set();
  (d.tickers || []).forEach(t => names.add(t.ticker));
  (d.keyPoints || []).forEach(k => (k.tickerStances || []).forEach(t => names.add(t.ticker)));
  const moves = {};
  names.forEach(t => { if (tape.stocks[t]) moves[t] = tape.stocks[t]; });
  return Object.keys(moves).length ? { asOf: tape.asOf, moves } : null;
}
function buildDigestPrompt(events, wl, tape){
  const now = Date.now();
  const rows = events
    .slice()
    .sort((a,b) => (b.impact?.score||0) - (a.impact?.score||0))
    .map(e => {
      const tks = evTickerSents(e).map(t => t.label
        ? `${t.ticker} ${t.label}${t.label === 'neutral' ? '' : (t.score > 0 ? '+' : '') + t.score.toFixed(2)}`
        : t.ticker).join(' | ');
      const age = e.ts ? Math.max(0, Math.round((now - e.ts) / 3600000)) + 'h' : '';
      return `[${tks}] ${e.impact?.tier||'minor'}/${e.impact?.score||0} ${e.eventType||''} ${age} :: ${e.summary||''}`;
    })
    .join('\n');

  return `You are a senior sell-side analyst writing the morning market read for ONE trader who holds/watches this exact list: ${wl.join(', ')}.

Below are ${events.length} already-analyzed news events from the last 72 hours. Each line is:
[SUBJECT stance±score | OTHER stance±score ...] impactTier/impactScore eventType age :: summary
The FIRST ticker is the story's subject (whose CEO, board, earnings, deal or rating it is). Every ticker has its own stance — the same story is often bearish for the subject and bullish for a rival.

EVENTS
${rows}
${tapeBlock(tape)}
${currentFactsRule(now)}
Write a concise, decision-useful digest of THIS news. Rules:
- Synthesize across events. Connect related stories into one narrative; never restate the list.
- Be specific and quantitative. Keep the real numbers ($96.2B, -1.96%, 12.9B deal) — they are why this is worth reading.
- Weight by impactScore. Critical/major events drive the read; minor ones only matter if several point the same way.
- "stance" is that item's directional read for the trader: bull, bear, or neutral. Judge it, do not average it.
- A key point's stance is its SUBJECT's stance. Its tickerStances list the subject FIRST, then each other name with its OWN stance. "Nvidia's board explores replacing its CEO; AMD gains on rotation" is a BEAR point with tickerStances [NVDA bear, AMD bull] — never neutral because the effects split across names.
- Never soften a clearly directional event to neutral with a "despite" clause. A CEO ouster, probe, guidance cut or downgrade is bearish for its subject; a beat-and-raise, upgrade or big win is bullish.
- A ticker's stance in "tickers" must agree with that ticker's own stances in the events above, weighted by impact; a critical event dominates minor ones.
- Weight fresh news over stale: a 4h-old critical event outranks a 60h-old one.
${tape ? TAPE_RULES : ''}- Only name tickers that actually appear above.
- Give people only the titles the events give them; never add former, current, ex-, outgoing or incoming from memory.
- No hedging filler, no "investors should consult", no restating these instructions.

Fields:
- headline: ONE sentence, under 110 chars — the single most important thing in this news.
- tone / toneScore: the net read across everything. toneScore is -1 (max bearish) to 1 (max bullish).
- overview: 2-3 sentences. The narrative tying the biggest stories together.
- keyPoints: 4-6 items, ordered most to least important. Each ONE sentence with its concrete detail, naming its subject company first.
- tickers: only names with news that MOVES them (max 8), ordered by importance. note = one clause, under 90 chars.
- themes: 2-4 cross-cutting narratives (e.g. "AI capex cycle", "memory pricing"). note = one clause.
- risks: 2-3 concrete things that could go wrong, drawn from this news.
- watch: 2-3 specific things to watch next (a date, a print, a confirmation).

Return JSON only.`;
}

// Standalone Gemini call for the digest. Deliberately NOT callGemini(): that one
// is wired to the events-array schema and, more importantly, to the BUILD's
// subrequest/deadline budget (aiCallBudgetLeft / aiBudgetLeft). The digest runs
// in its own invocation with its own fresh budget, so borrowing those counters
// would make it refuse to fire whenever a build had recently exhausted them.
async function callGeminiDigest(model, prompt, env){
  const gc = {
    temperature: 0.3,   // a shade above the analysis pass — this is prose, not extraction
    maxOutputTokens: model.startsWith('gemini-3.5') ? 16384 : 6144,
    responseMimeType: 'application/json',
    responseSchema: DIGEST_SCHEMA,
  };
  if (model.startsWith('gemini-3')) gc.thinkingConfig = { thinkingLevel: 'low' };
  else if (model.startsWith('gemini-2.5')) gc.thinkingConfig = { thinkingBudget: 0 };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_KEY}`;
  const body = JSON.stringify({ contents:[{ parts:[{ text: prompt }] }], generationConfig: gc });

  let r, lastBody = '';
  for (let attempt = 0; attempt < 3; attempt++){
    r = await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body, signal: AbortSignal.timeout(30000) });
    if (r.status === 429){
      lastBody = (await r.text()).slice(0, 500);
      // Only a DAILY cap earns the shared cooldown block — the same key the
      // analysis phase reads, so a capped model is skipped everywhere at once.
      if (/per day|PerDay|daily limit|quota.*exhaust|FreeTier.*Day/i.test(lastBody)){
        await env.NEWSHUB_CACHE.put('quota_block:'+model, '1', { expirationTtl: QUOTA_COOLDOWN }).catch(()=>{});
        console.warn(`[digest] ${model} 429 DAILY — blocked ${QUOTA_COOLDOWN}s`);
        return null;
      }
      await new Promise(res => setTimeout(res, 1200 * (attempt + 1)));
      continue;
    }
    if (r.status >= 500){
      await new Promise(res => setTimeout(res, 1200 * (attempt + 1)));
      continue;
    }
    break;
  }
  if (!r || !r.ok){
    if (r) console.warn(`[digest] ${model} HTTP ${r.status}:`, (await r.text().catch(()=>'')).slice(0,200));
    return null;
  }
  const j = await r.json();
  const cand = j.candidates?.[0];
  let text = cand?.content?.parts?.[0]?.text || '';
  if (!text){ console.warn(`[digest] ${model} empty, finishReason=${cand?.finishReason}`); return null; }
  text = text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```\s*$/,'').trim();
  try { return JSON.parse(text); }
  catch(e){ console.warn(`[digest] ${model} JSON parse failed:`, text.slice(0,200)); return null; }
}

// NIM fallback — reached only if every Gemini model is capped. Prompted for a
// bare object since NIM has no responseSchema.
async function callNimDigest(model, prompt, env){
  if (!env.NVIDIA_API_KEY) return null;
  const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method:'POST',
    headers:{ 'Content-Type':'application/json', 'Authorization':`Bearer ${env.NVIDIA_API_KEY}` },
    body: JSON.stringify({
      model,
      messages: [
        { role:'system', content:'You are a senior sell-side analyst. Respond with a single valid JSON object only — no markdown, no code fences, no explanation.' },
        { role:'user', content: prompt + `\n\nReturn ONE JSON object with keys: headline (string), tone ("bull"|"bear"|"mixed"), toneScore (number -1..1), overview (string), keyPoints (array of {text, stance, tickerStances: [{ticker, stance}] with the subject first}), tickers (array of {ticker, stance, note}), themes (array of {name, stance, note}), risks (array of strings), watch (array of strings). stance is "bull"|"bear"|"neutral".` },
      ],
      temperature: 0.3, max_tokens: 3000, stream: false,
    }),
    signal: AbortSignal.timeout(45000),
  }).catch(()=>null);
  if (!r || !r.ok) return null;
  const j = await r.json().catch(()=>null);
  let text = j?.choices?.[0]?.message?.content || '';
  if (!text) return null;
  text = text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim();
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a === -1 || b === -1) return null;
  try { return JSON.parse(text.slice(a, b+1)); } catch(e){ return null; }
}

// The net tone score, -1..1. A model that skips it (or returns a string) gets
// one worked out from its own stances, so the gauge never sits at 0 while the
// label says Bearish or Bullish.
function digestToneScore(d){
  const n = typeof d.toneScore === 'number' ? d.toneScore : parseFloat(d.toneScore);
  if (isFinite(n) && n !== 0) return Math.round(Math.max(-1, Math.min(1, n)) * 100) / 100;
  const v = x => x === 'bull' ? 1 : x === 'bear' ? -1 : 0;
  const all = [].concat(Array.isArray(d.keyPoints) ? d.keyPoints : [], Array.isArray(d.tickers) ? d.tickers : [], Array.isArray(d.themes) ? d.themes : []);
  let s = all.length ? all.reduce((a, k) => a + v(k && k.stance), 0) / all.length : 0;
  if (d.tone === 'bear' && s > -0.1) s = -0.1;
  if (d.tone === 'bull' && s < 0.1) s = 0.1;
  return Math.round(Math.max(-1, Math.min(1, s)) * 100) / 100;
}

// Normalize whatever the model returned into the exact shape the UI renders, so
// a model that drops a field or invents a stance can't break the overlay.
function normalizeDigest(d){
  if (!d || typeof d !== 'object') return null;
  const stance = v => (v === 'bull' || v === 'bear') ? v : 'neutral';
  const str = (v, cap) => typeof v === 'string' ? v.trim().slice(0, cap) : '';
  const arr = v => Array.isArray(v) ? v : [];
  const out = {
    headline:  str(d.headline, 200),
    tone:      (d.tone === 'bull' || d.tone === 'bear') ? d.tone : 'mixed',
    toneScore: digestToneScore(d),
    overview:  str(d.overview, 900),
    keyPoints: arr(d.keyPoints).slice(0,8).map(k => {
      // tickerStances is the shape since 2026-11-12; `tickers` (plain strings) is
      // kept beside it for older clients and filled from it.
      let ts = arr(k && k.tickerStances).map(t => ({ ticker: String((t && t.ticker) || '').toUpperCase(), stance: stance(t && t.stance) }));
      if (!ts.length) ts = arr(k && k.tickers).map(t => ({ ticker: String(t||'').toUpperCase(), stance: 'neutral' }));
      const seen = new Set();
      ts = ts.filter(t => t.ticker && !seen.has(t.ticker) && seen.add(t.ticker)).slice(0,6);
      return { text: str(k && k.text, 400), stance: stance(k && k.stance), tickerStances: ts, tickers: ts.map(t => t.ticker) };
    }).filter(k => k.text),
    tickers:   arr(d.tickers).slice(0,10).map(t => ({
      ticker: String((t && t.ticker) || '').toUpperCase(), stance: stance(t && t.stance), note: str(t && t.note, 200),
    })).filter(t => t.ticker),
    themes:    arr(d.themes).slice(0,6).map(t => ({
      name: str(t && t.name, 80), stance: stance(t && t.stance), note: str(t && t.note, 200),
    })).filter(t => t.name),
    risks:     arr(d.risks).slice(0,4).map(s => str(s, 300)).filter(Boolean),
    watch:     arr(d.watch).slice(0,4).map(s => str(s, 300)).filter(Boolean),
  };
  // Without a headline or any body there is nothing worth showing — treat it as
  // a failed generation so the chain advances to the next model.
  if (!out.headline && !out.overview && !out.keyPoints.length) return null;
  return out;
}

// Hold the digest's stances to the per-ticker verdicts it was given. The model
// still writes the read; this only stops it labeling a ticker "neutral" when
// that ticker's own news clearly points one way (the NVDA CEO story, 2026-11-12),
// or the opposite way when the evidence is overwhelming.
//   net(t) = impact-weighted mean of t's own scores (subject 1x, others 0.6x).
function reconcileDigest(d, events){
  const acc = {};
  for (const e of (events || [])){
    if (e.aiAnalyzed === false) continue;
    const w0 = Math.max(5, (e.impact && e.impact.score) || 0);
    for (const t of evTickerSents(e)){
      if (!t.label) continue;
      const w = w0 * (t.subject ? 1 : 0.6);
      const a = acc[t.ticker] || (acc[t.ticker] = { w:0, s:0 });
      a.w += w; a.s += w * t.score;
    }
  }
  const net = t => acc[t] && acc[t].w ? acc[t].s / acc[t].w : 0;
  const sign = v => v > 0 ? 'bull' : 'bear';
  const fix = (cur, n, neutralAt) => {
    if (cur === 'neutral' && Math.abs(n) >= neutralAt) return sign(n);
    if (cur !== 'neutral' && Math.abs(n) >= 0.6 && sign(n) !== cur) return sign(n);
    return cur;
  };
  d.tickers.forEach(t => { t.stance = fix(t.stance, net(t.ticker), 0.3); });
  d.keyPoints.forEach(k => {
    k.tickerStances.forEach(t => { if (t.stance === 'neutral' && Math.abs(net(t.ticker)) >= 0.4) t.stance = sign(net(t.ticker)); });
    const subj = k.tickerStances[0];
    if (k.stance === 'neutral' && subj && subj.stance !== 'neutral') k.stance = subj.stance;
  });
  return d;
}

// Walk the chain until a model returns something usable. `only` pins a single
// model (used by ?model= when comparing models).
async function generateDigest(events, wl, env, only){
  const tape = await fetchTape(events, wl);
  const prompt = buildDigestPrompt(events, wl, tape);
  const chain = only ? [{ provider: only.startsWith('meta/') ? 'nim' : 'gemini', model: only }] : SUMMARY_CHAIN;
  for (const entry of chain){
    // Respect the cooldown the analysis phase sets — no point spending a call on
    // a model we already know is capped today.
    if (!only){
      const bk = entry.provider === 'gemini' ? 'quota_block:'+entry.model : 'quota_block:nim:'+entry.model.replace('/','_');
      try { if (await env.NEWSHUB_CACHE.get(bk)) continue; } catch(e){}
    }
    if (entry.provider === 'gemini' && !env.GEMINI_KEY) continue;
    const t0 = Date.now();
    let raw = null;
    try {
      raw = entry.provider === 'gemini'
        ? await callGeminiDigest(entry.model, prompt, env)
        : await callNimDigest(entry.model, prompt, env);
    } catch(e){ console.warn(`[digest] ${entry.model} threw:`, e.message); }
    const d = normalizeDigest(raw);
    if (d){
      reconcileDigest(d, events);
      const mv = digestMoves(d, tape);
      if (mv){ d.moves = mv.moves; d.movesAt = mv.asOf; }
      d.model = entry.model;
      d.ms = Date.now() - t0;
      console.log(`[digest] built by ${entry.model} in ${d.ms}ms (${events.length} events)`);
      return d;
    }
    console.warn(`[digest] ${entry.model} produced nothing — advancing chain`);
  }
  return null;
}

function summaryCacheKey(wl, generatedAt){
  return `summary:v1:${wlHash(wl)}:${generatedAt}`;
}

// ─── Rate limit helpers ───────────────────────────────────────────────────
// Free API quotas:
//   Gemini 2.5-flash: 250 req/day  → ~15 calls/refresh → max 16 fresh/day
//   AlphaVantage:     25 req/day   → 1 call/refresh    → max 25 fresh/day
//   StockData:        100 req/day  → 1 call/refresh    → max 100 fresh/day
//   Marketaux:        100 req/day  → 1 call/refresh    → max 100 fresh/day
//   Finnhub:          60 req/min   → 22 calls/refresh  → throttled by concurrency
//   TickerTick:       no hard limit (rate ~10/min per IP)
// Binding constraint: Gemini at 16/day. We cap at 12 forced refreshes/day
// (4 from cron warmups don't count against user quota).
// Cache TTL = 4min, so within-cache hits are free.
const DAILY_FRESH_LIMIT = 12;        // max force-fresh per calendar day
const MIN_FRESH_INTERVAL = 5 * 60;  // min 5 minutes between forced refreshes (seconds)

function utcDayKey(){
  return 'rl:day:' + new Date().toISOString().slice(0,10); // e.g. rl:day:2026-06-15
}

async function checkRateLimit(env){
  const dayKey = utcDayKey();
  const lastKey = 'rl:last_fresh';
  const [ countRaw, lastRaw ] = await Promise.all([
    env.NEWSHUB_CACHE.get(dayKey),
    env.NEWSHUB_CACHE.get(lastKey),
  ]);
  const count = parseInt(countRaw || '0', 10);
  const lastTs = parseInt(lastRaw || '0', 10);
  const nowSec = Math.floor(Date.now() / 1000);
  const secSinceLast = nowSec - lastTs;

  if (count >= DAILY_FRESH_LIMIT){
    return { blocked: true, reason: `Daily refresh limit reached (${DAILY_FRESH_LIMIT}/day). Resets at midnight UTC.`, count, limit: DAILY_FRESH_LIMIT };
  }
  if (lastTs > 0 && secSinceLast < MIN_FRESH_INTERVAL){
    const waitSec = MIN_FRESH_INTERVAL - secSinceLast;
    return { blocked: true, reason: `Too soon — wait ${Math.ceil(waitSec/60)} more minute(s) before refreshing.`, waitSec };
  }
  return { blocked: false, count, secSinceLast };
}

// Explicit administrative reset. News builds respect provider cooldowns.
async function clearQuotaBlocks(env){
  const deletes = [];
  for (const m of GEMINI_CHAIN) deletes.push(env.NEWSHUB_CACHE.delete('quota_block:'+m).catch(()=>{}));
  for (const m of NIM_CHAIN)    deletes.push(env.NEWSHUB_CACHE.delete('quota_block:nim:'+m.replace('/','_')).catch(()=>{}));
  await Promise.all(deletes);
}

async function bumpRateLimit(env){
  const dayKey = utcDayKey();
  const lastKey = 'rl:last_fresh';
  const countRaw = await env.NEWSHUB_CACHE.get(dayKey);
  const count = parseInt(countRaw || '0', 10) + 1;
  const nowSec = Math.floor(Date.now() / 1000);
  // Day key expires at midnight UTC (seconds until midnight)
  const now = new Date();
  const secsUntilMidnight = 86400 - (now.getUTCHours()*3600 + now.getUTCMinutes()*60 + now.getUTCSeconds());
  await Promise.all([
    env.NEWSHUB_CACHE.put(dayKey, String(count), { expirationTtl: secsUntilMidnight + 60 }),
    env.NEWSHUB_CACHE.put(lastKey, String(nowSec), { expirationTtl: MIN_FRESH_INTERVAL + 60 }),
  ]);
  return count;
}

// ─── Cron: News pre-warm ──────────────────────────────────────────────────
// Runs ALONE in its cron invocation (see scheduled()) so it owns the outbound
// connection budget and all 50 subrequests. retry=true is the 06:10 rebuild of a
// raw 06:00 build: always rich and respects model cooldowns.
async function cronPrewarmNews(env, ctx, retry){
  const richKey = 'cron:rich:' + new Date().toISOString().slice(0,13);
  const already = retry ? null : await env.NEWSHUB_CACHE.get(richKey).catch(()=>null);
  const useLimited = !already;                 // first tick of the hour → rich
  if (!already) ctx.waitUntil(env.NEWSHUB_CACHE.put(richKey, '1', { expirationTtl: 7200 }));
  const { wl, sectors, cacheKey, lockKey } = await resolveCronWatchlist(env);
  // Breadcrumb: "did the 6am build actually run, and what came out?" was
  // previously unanswerable — a cron that never fired and one whose build got
  // killed mid-flight look identical from outside (both leave an empty cache,
  // so opening TradeHub just starts a build). Recorded for a week; read it at
  // /_stage-debug → cronLastRun / cronLastNews.
  ctx.waitUntil(env.NEWSHUB_CACHE.put('cron:lastrun',
    JSON.stringify({ at: Date.now(), rich: useLimited, wl: wl.length }),
    { expirationTtl: 7*86400 }).catch(()=>{}));
  try {
    const body = await buildAndCache(env, ctx, useLimited, wl, sectors, cacheKey, lockKey);
    let events = 0, articles = null, degraded = null;
    try { const j = JSON.parse(body); events = (j.events||[]).length; articles = j.articleCount ?? null; degraded = !!j.degraded; } catch(e){}
    // NO retry in this invocation. One build spends ~47 of Cloudflare's 50
    // subrequests, so a second build here gets only the first 2-3 fetches through
    // and every other source + every AI call throws "too many subrequests" (each
    // fetcher swallows it as []). That retry is what turned 2026-10-23's 6am build
    // into 5 articles / 0 analyzed, shown as "AI quota exhausted" — and it is the
    // likely cause of 2026-07-31's "0 events, twice" too. A degraded or empty cron
    // build is rebuilt by the 06:10 cron tick (cronRetryNews), in a NEW
    // invocation with its own 50, and failing that by TradeHub's morning check.
    await env.NEWSHUB_CACHE.put('cron:lastnews',
      JSON.stringify({ at: Date.now(), events, articles, degraded, rich: useLimited, retry: !!retry }),
      { expirationTtl: 7*86400 }).catch(()=>{});
  } catch(e){
    console.error('Cron news failed:', e.message);
    await env.NEWSHUB_CACHE.put('cron:lastnews',
      JSON.stringify({ at: Date.now(), error: String(e.message).slice(0,200), retry: !!retry }),
      { expirationTtl: 7*86400 }).catch(()=>{});
  }
  // stage:aistats is overwritten by every later build (a Force, an intraday
  // refresh), so by the time anyone asks "why was the 6am build raw?" the answer
  // is gone (2026-11-09). Keep the cron's own copy for the week.
  try {
    const ai = await env.NEWSHUB_CACHE.get('stage:aistats');
    if (ai) await env.NEWSHUB_CACHE.put(retry ? 'cron:lastai:retry' : 'cron:lastai', ai, { expirationTtl: 7*86400 });
  } catch(e){}
}

// 06:10 tick: rebuild the morning news if the 06:00 build came back raw, empty or
// errored. Before this, nothing on the worker side retried it; a raw 6am build
// stayed on screen until TradeHub was opened AND its morning check fired a
// fresh build (2026-11-09: 6:00 build raw, every model healthy at 6:43). This runs
// in its own cron invocation, so it has the full 50 subrequests the 06:00 run
// had already spent. Skipped when someone has already rebuilt it since.
async function cronRetryNews(env, ctx){
  let last = null;
  try { last = JSON.parse(await env.NEWSHUB_CACHE.get('cron:lastnews') || 'null'); } catch(e){}
  if (!last || last.retry || Date.now() - (last.at || 0) > 30*60*1000) return; // no 06:00 build today, or already retried
  if (!last.error && !last.degraded && (last.events || 0) > 0) return;          // 06:00 build was healthy
  const { cacheKey } = await resolveCronWatchlist(env);
  try {
    const j = JSON.parse(await env.NEWSHUB_CACHE.get(cacheKey) || 'null');
    if (j && !j.degraded && Array.isArray(j.events) && j.events.length && (j.generatedAt || 0) > (last.at || 0)) return; // already rebuilt
  } catch(e){}
  console.warn('[cron] 06:00 news build was raw/empty — rebuilding at 06:10');
  await cronPrewarmNews(env, ctx, true);
}

// True when a cron run lands in the 6 AM hour in Mountain time. The cron fires
// at 12:00 and 13:00 UTC because a UTC schedule cannot follow daylight saving:
// 12:00 UTC is 6 AM in MDT, 13:00 UTC is 6 AM in MST. Exactly one of the two
// passes on any day, so the builds begin at 6 AM all year, never at 5.
// ── Intraday news refresh (2026-11-03) ───────────────────────────────────────
// The feed used to be built once (the 6 AM cron) and then only on demand, so
// news breaking mid-session never reached TradeHub unless someone pressed
// Refresh. TradeHub now asks /news?intraday=1 every 15 minutes while the market
// is open; a build older than INTRADAY_REFRESH_MS is rebuilt on the ordinary
// (non-fresh) path — the cheap sources, never the 12-a-day force budget — and
// the build lock means one rebuild serves every device. Outside the regular
// session (and on NYSE holidays) intraday=1 is an ordinary cache read.
const INTRADAY_REFRESH_MS = 45 * 60 * 1000;
function etClock(ms){
  const p = new Intl.DateTimeFormat('en-US', { timeZone:'America/New_York', hour12:false, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', weekday:'short' })
    .formatToParts(new Date(ms)).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  const hh = (+p.hour) % 24;
  return { date: `${p.year}-${p.month}-${p.day}`, mins: hh * 60 + (+p.minute), weekday: p.weekday };
}
/** 8:00 to 9:30 AM ET on a trading day: after the 6 AM Mountain build, before the bell. */
const ORCA_LATE_MIN_AGE_MS = 10 * 60 * 1000;
function isMorningBeforeOpenET(ms){
  const c = etClock(ms);
  if (c.weekday === 'Sat' || c.weekday === 'Sun') return false;
  if (mktHolYear(+c.date.slice(0, 4)).H[c.date]) return false;
  return c.mins >= 8 * 60 && c.mins < 9 * 60 + 30;
}
function isRegularSessionET(ms){
  const c = etClock(ms);
  if (c.weekday === 'Sat' || c.weekday === 'Sun') return false;
  const { H, HD } = mktHolYear(+c.date.slice(0, 4));
  if (H[c.date]) return false;
  const close = HD[c.date] ? 13 * 60 : 16 * 60;
  // Through a quarter hour past the close, so the closing-bell news lands too.
  return c.mins >= 9 * 60 + 30 && c.mins <= close + 15;
}

// ── /market: the market at a glance, and extended-hours stock prices ────────
// Yahoo Finance's public spark endpoint: one call for many symbols, no key,
// pre/after-hours included. Context = S&P and Nasdaq futures, semiconductors
// (SOXX), the 10-year yield, WTI and Brent crude, VIX and the dollar index (8:
// TradeHub lays them out 4 by 2). Cached 2 minutes in the Cache API (no KV
// write, no quota). TradeHub prefers Webull's own quotes when the account has
// OpenAPI market data, and uses this otherwise.
const MARKET_CONTEXT = [
  { key:'es',  sym:'ES=F',     label:'S&P fut' },
  { key:'nq',  sym:'NQ=F',     label:'Nasdaq fut' },
  { key:'soxx',sym:'SOXX',     label:'Semis (SOXX)' },
  { key:'tnx', sym:'^TNX',     label:'10Y yield', unit:'%' },
  { key:'cl',  sym:'CL=F',     label:'WTI oil' },
  { key:'bz',  sym:'BZ=F',     label:'Brent oil' },
  { key:'vix', sym:'^VIX',     label:'VIX' },
  { key:'dxy', sym:'DX-Y.NYB', label:'Dollar' },
];
const MARKET_TTL = 120;
const YAHOO_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
function sparkPoints(closes, n){
  const v = (closes || []).filter(x => typeof x === 'number' && isFinite(x));
  if (v.length <= n) return v.map(x => +x.toFixed(4));
  const out = [];
  for (let i = 0; i < n; i++) out.push(+v[Math.round(i * (v.length - 1) / (n - 1))].toFixed(4));
  return out;
}
async function yahooSpark(symbols){
  const out = {};
  for (let i = 0; i < symbols.length; i += 20){
    const chunk = symbols.slice(i, i + 20);
    const u = 'https://query1.finance.yahoo.com/v7/finance/spark?symbols=' + chunk.map(encodeURIComponent).join(',') + '&range=1d&interval=5m&includePrePost=true';
    const r = await fetch(u, { headers:{ 'User-Agent': YAHOO_UA, 'Accept':'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('spark HTTP ' + r.status);
    const j = await r.json();
    for (const res of ((j && j.spark && j.spark.result) || [])){
      const x = res && res.response && res.response[0];
      if (!x || !x.meta) continue;
      const closes = (((x.indicators || {}).quote || [])[0] || {}).close || [];
      const ts = x.timestamp || [];
      let li = closes.length - 1; while (li >= 0 && !(typeof closes[li] === 'number')) li--;
      out[res.symbol] = { meta: x.meta, last: li >= 0 ? closes[li] : null, lastTs: li >= 0 ? ts[li] : null, closes };
    }
  }
  return out;
}
// One stock: today's regular-session move, plus the pre/after-hours price when
// the latest trade sits in that session.
function sparkStock(s){
  const m = s.meta, reg = +m.regularMarketPrice || null, prev = +(m.chartPreviousClose ?? m.previousClose) || null;
  const dp = reg && prev ? (reg - prev) / prev * 100 : null;
  const tp = m.currentTradingPeriod || {};
  let ext = null;
  if (s.last && s.lastTs){
    const inP = (per) => per && s.lastTs >= per.start && s.lastTs < per.end;
    // Pre-market is measured from the LAST close, which before the open is still
    // regularMarketPrice. It used to be measured from chartPreviousClose (the
    // close before that): on 2026-11-18 TSM closed -3.7% at 359.69, traded 369.96
    // pre-market (+2.9%) and showed -0.9%.
    if (inP(tp.pre) && reg) ext = { kind:'pre', price: s.last, dp: (s.last - reg) / reg * 100 };
    else if (inP(tp.post) && reg) ext = { kind:'post', price: s.last, dp: (s.last - reg) / reg * 100 };
  }
  return { c: reg, pc: prev, dp, ext, points: sparkPoints(s.closes, 48) };
}
async function buildMarket(tickers){
  const want = [...MARKET_CONTEXT.map(x => x.sym), ...tickers];
  const got = await yahooSpark(want);
  const context = MARKET_CONTEXT.map(c => {
    const s = got[c.sym];
    if (!s || s.last == null) return { ...c, price:null, dp:null, points:[] };
    const prev = +(s.meta.chartPreviousClose ?? s.meta.previousClose) || null;
    return { ...c, price: s.last, dp: prev ? (s.last - prev) / prev * 100 : null, points: sparkPoints(s.closes, 48) };
  });
  const stocks = {};
  for (const t of tickers){ const s = got[t]; if (s && s.meta){ stocks[t] = sparkStock(s); } }
  return { ok: context.some(c => c.price != null) || Object.keys(stocks).length > 0, source:'yahoo', context, stocks, asOf: Date.now() };
}

function isCronBuildHour(ms){
  const h = +new Intl.DateTimeFormat('en-US', { timeZone:'America/Denver', hour:'numeric', hourCycle:'h23' }).format(new Date(ms));
  return h === 6;
}
// The midday Catalysts build (Tony, 2026-12-18: "6 am and one midday"): the run that
// lands on 12 PM in America/Denver, 18:00 UTC in daylight time and 19:00 UTC in standard.
function isCronMiddayHour(ms){
  const h = +new Intl.DateTimeFormat('en-US', { timeZone:'America/Denver', hour:'numeric', hourCycle:'h23' }).format(new Date(ms));
  return h === 12;
}

// ─── HTTP handler ─────────────────────────────────────────────────────────
export default {
  // Cron — pre-warms cache. Uses Finnhub+TickerTick every run (no daily cap),
  // but only spends Marketaux/StockData/AlphaVantage quota a few times/day at
  // staggered hours so they don't get exhausted.
  async scheduled(event, env, ctx){
    // Fires at :00, :10 and :20 of 12:00 AND 13:00 UTC; only the runs in the 6 AM
    // Mountain hour build (see isCronBuildHour and wrangler.toml), so builds begin
    // at 06:00 MST or MDT.
    // 12 PM Mountain: the day's second and last Catalysts build, on its :00 tick only.
    // It replaces the morning's calendar unless it comes back worse (a degraded build
    // never overwrites a healthy one, see prewarmCalendar); Force still rebuilds any time.
    if (isCronMiddayHour(event.scheduledTime)){
      if (new Date(event.scheduledTime).getUTCMinutes() < 10)
        ctx.waitUntil(prewarmCalendar(env).catch(e => console.error('Cron midday calendar failed:', e.message)));
      return;
    }
    if (!isCronBuildHour(event.scheduledTime)) return;
    // Both pre-warms run EVERY day (Mon-Sun), not day/holiday-gated: world/company
    // news doesn't stop on weekends, and forward earnings/macro dates shift daily
    // while the client only ever surfaces the forward 30-day window.
    //
    // ── SEQUENTIAL, NEWS FIRST — do not "optimize" this back into two parallel
    //    waitUntil()s. ────────────────────────────────────────────────────────
    // Both pre-warms used to be kicked concurrently in this one invocation, and
    // they starved each other:
    //   • A Worker invocation may hold only ~6 simultaneous outbound connections.
    //     Each build internally fans out at concurrency 6 assuming it owns them,
    //     so together they queued ~100 fetches through one 6-lane pipe.
    //   • Both hammer Finnhub — calendar 1/ticker + news 1/ticker + general — so
    //     31 tickers meant ~63 Finnhub calls in a few seconds, past its 60/min cap.
    //   • Nasdaq's earnings scan aborts at 8s (AbortSignal.timeout), so every one
    //     of its ~22 date fetches died waiting in that queue.
    // Observed on 2026-07-31: the calendar came out crippled (9 earnings, only 1
    // confirmed by a 2nd source, foreign ADRs like BABA/SKHY missing entirely) and
    // the news build fetched ZERO articles — twice, since the retry repeated the
    // identical failing configuration. Standalone builds of each, minutes apart on
    // the same data, came back healthy (56 news events; 22 earnings, 10 confirmed).
    //
    // ── ONE BUILD PER INVOCATION (2026-11-09). ─────────────────────────────────
    // Running them one after the other still shared ONE invocation's 50
    // subrequests: news spends ~44-48, so the calendar after it was starved every
    // single morning (Cloudflare analytics: the 6am run used exactly 50, every day
    // 11-02..11-09), and the news build had nothing left for a retry. So the cron
    // expression fires at :00, :10, :20 and :30 of the 6 AM hour, and each tick is
    // its own invocation with its own 50:
    //   06:00  news build
    //   06:10  news rebuild, only if the 06:00 build came back raw/empty
    //   06:20  read the official release calendars (refreshMacroSchedule, ~19
    //          fetches), so the calendar built next uses today's schedule
    //   06:30  Catalysts calendar, unless TradeHub already built a healthy one
    // Ten minutes apart also keeps Finnhub's 60/min cap out of the picture.
    const minute = new Date(event.scheduledTime).getUTCMinutes();
    ctx.waitUntil((async () => {
      if (minute < 10){ await cronPrewarmNews(env, ctx); return; }
      if (minute < 20){ await cronRetryNews(env, ctx).catch(e => console.error('Cron news retry failed:', e.message)); return; }
      if (minute < 30){ await refreshMacroSchedule(env).catch(e => console.error('Cron macro schedule failed:', e.message)); return; }
      try {
        const { wl } = await resolveCronWatchlist(env);
        const calKey = `cal:v2:${wlHash(wl)}:${etDateStr(0)}:30`;
        const j = JSON.parse(await env.NEWSHUB_CACHE.get(calKey) || 'null');
        if (j && !j.degraded && Array.isArray(j.events) && j.events.length) return; // already built today
        if (await env.NEWSHUB_CACHE.get(`cal:deg:${wlHash(wl)}:${etDateStr(0)}:30`)) return; // built today, degraded: Force only
      } catch(e){}
      await prewarmCalendar(env).catch(e => console.error('Cron calendar failed:', e.message));
    })());
  },

  async fetch(req, env, ctx){
    if (req.method === 'OPTIONS')
      return new Response(null, { headers: cors() });

    const url = new URL(req.url);

    // ── /watchlist (POST) — front-end pushes TB_WL (Control-tab list) so cron +
    // builds use the exact same list the app requests. Stored at KV 'wl:current'.
    // ── /watchlist/lists (POST) — Tony's lists by name (2026-12-22), for the Claude app's home-screen widget to
    // switch between; GET /watchlist?lists=1 returns them. KV 'wl:lists', written only when they changed.
    // Both writes need App Check (TradeHub's fetch wrapper adds it): until
    // 2026-12-23 anyone could overwrite the list, spend account 1's KV write
    // budget with changing lists, and set Gemini classifying made-up tickers.
    if ((url.pathname === '/watchlist' || url.pathname === '/watchlist/lists') && req.method === 'POST'){
      const denied = await requireAppCheck(req, cors());
      if (denied) return denied;
    }
    if (url.pathname === '/watchlist/lists' && req.method === 'POST'){
      const body = await req.json().catch(() => null);
      if (!Array.isArray(body?.lists))
        return new Response(JSON.stringify({ ok:false, error:'lists must be an array' }), { status:400, headers:{ ...cors(), 'Content-Type':'application/json' } });
      const lists = body.lists.slice(0, 20).map(l => ({
        id: String(l && l.id || '').slice(0, 40),
        name: String(l && l.name || '').trim().slice(0, 40),
        tickers: (Array.isArray(l && l.tickers) ? l.tickers : []).map(t => String(t||'').trim().toUpperCase()).filter(t => /^[A-Z0-9.\-^=]{1,12}$/.test(t)).slice(0, 80),
      })).filter(l => l.id && l.name && l.tickers.length);
      const next = JSON.stringify(lists);
      const prev = await env.NEWSHUB_CACHE.get('wl:lists').catch(() => null);
      if (prev !== next) await env.NEWSHUB_CACHE.put('wl:lists', next);
      return new Response(JSON.stringify({ ok:true, count:lists.length }), { headers:{ ...cors(), 'Content-Type':'application/json' } });
    }
    // ── /watchlist/rows?tickers= (at most 40): the phone widget's rows, as TradeHub's own Watchlist draws them (live
    // price, change, line). quant-api builds them (workers2/quant-api/lib/widget-rows.js); passed on here because the
    // widget may only call this host (another one would reset the settings saved in it). Cached at the edge 60 s.
    if (url.pathname === '/watchlist/rows' && req.method === 'GET'){
      const tk = String(url.searchParams.get('tickers') || '').toUpperCase().split(',').filter(t => /^[A-Z0-9.\-^=]{1,12}$/.test(t)).slice(0, 40);
      const hdrs = { ...cors(), 'Content-Type':'application/json' };
      if (!tk.length) return new Response(JSON.stringify({ ok:false, error:'no tickers' }), { status:400, headers:hdrs });
      const cacheReq = new Request('https://newshub-cache.internal/wl-rows/' + encodeURIComponent(tk.join(',')));
      try { const hit = await caches.default.match(cacheReq); if (hit) return new Response(await hit.text(), { headers:hdrs }); } catch(e){}
      try {
        const r = await fetch('https://quant-api.av1-2.workers.dev/widget/rows?symbols=' + encodeURIComponent(tk.join(',')), { signal: AbortSignal.timeout(14000) });
        const body = await r.text();
        if (r.ok) ctx.waitUntil(caches.default.put(cacheReq, new Response(body, { headers:{ 'Content-Type':'application/json', 'Cache-Control':'max-age=60' } })).catch(()=>{}));
        return new Response(body, { status:r.status, headers:hdrs });
      } catch(e){ return new Response(JSON.stringify({ ok:false, error:'quotes are not answering' }), { status:502, headers:hdrs }); }
    }
    if (url.pathname === '/watchlist'){
      if (req.method === 'POST'){
        const body = await req.json().catch(() => null);
        if (!Array.isArray(body?.tickers))
          return new Response(JSON.stringify({ ok:false, error:'tickers must be an array' }), { status:400, headers:{ ...cors(), 'Content-Type':'application/json' } });
        const tickers = body.tickers.map(t => String(t||'').trim().toUpperCase()).filter(Boolean).slice(0, 80);
        // Every TradeHub load pushes once; most pushes repeat the stored list, so
        // a write happens only when it actually changed (account 1's KV budget).
        const next = JSON.stringify(tickers);
        const prev = await env.NEWSHUB_CACHE.get('wl:current').catch(() => null);
        if (prev !== next) await env.NEWSHUB_CACHE.put('wl:current', next);
        // The last few lists TradeHub devices pushed (a phone following one list, the PC three):
        // each may refresh intraday (see intradayDue). Written only when a new list joins.
        if (prev !== next) await rememberWatchlist(env, tickers);
        // Warm sector/alias classification for any non-static tickers in the
        // background so the next cron/news build already has them cached.
        const unknown = tickers.filter(t => !SECTOR_LOOKUP[t]);
        if (unknown.length) ctx.waitUntil(resolveMeta(unknown, env).catch(()=>{}));
        return new Response(JSON.stringify({ ok:true, count:tickers.length }), { headers:{ ...cors(), 'Content-Type':'application/json' } });
      }
      const cur = await resolveCronWatchlist(env);
      const out = { ok:true, tickers:cur.wl, count:cur.wl.length };
      if (url.searchParams.get('lists') === '1'){
        try { const l = JSON.parse(await env.NEWSHUB_CACHE.get('wl:lists') || '[]'); out.lists = Array.isArray(l) ? l : []; } catch (e) { out.lists = []; }
      }
      return new Response(JSON.stringify(out), { headers:{ ...cors(), 'Content-Type':'application/json' } });
    }

    // ── /sectors?tickers=A,B,C — AI sector auto-derivation for the Control tab.
    // For each ticker: static table → KV cache → Gemini classify (then cache).
    // Returns { sectors:{TICKER:label}, meta:{TICKER:{name,aliases}} }. This is
    // what lets a newly-added ticker show its real sector everywhere instead of
    // "Diversified", with zero hardcoding.
    if (url.pathname === '/sectors'){
      const tk = parseTickers(url.searchParams.get('tickers'));
      if (!tk || !tk.length)
        return new Response(JSON.stringify({ ok:false, error:'no tickers' }), { status:400, headers:{ ...cors(), 'Content-Type':'application/json' } });
      const meta = await resolveMeta(tk, env);
      const sectors = {};
      for (const [t, m] of Object.entries(meta)) sectors[t] = m.sector;
      return new Response(JSON.stringify({ ok:true, sectors, meta }), { headers:{ ...cors(), 'Content-Type':'application/json' } });
    }

    // ── /quotes?tickers=A,B,C — real-time Finnhub quotes for the watchlist,
    // cached 5 min (Cache API). Powers the Top Movers strip + per-card % change (price-move
    // correlation). Cheap: Finnhub quotes are 60/min, effectively unlimited daily.
    // ?fresh=1 bypasses the cache. Returns { quotes:{T:{c,d,dp,h,l,o,pc}}, asOf }.
    // Cache window for /quotes. Keep this >= the client's poll cadence in
    // tradehub.html (5 min) — a TTL shorter than the poll guarantees a miss
    // and an upstream fetch on every single request.
    const QUOTES_TTL = 300;
    // ── /market?tickers=A,B — futures, yields, oil, VIX, dollar + extended-hours
    // prices and sparklines for the tickers (see buildMarket).
    if (url.pathname === '/market'){
      const tk = (parseTickers(url.searchParams.get('tickers')) || []).slice(0, 40);
      const cacheReq = new Request('https://newshub-cache.internal/market/' + (tk.length ? wlHash(tk) : 'ctx'));
      try { const hit = await caches.default.match(cacheReq); if (hit) return new Response(await hit.text(), { headers:{ ...cors(), 'Content-Type':'application/json', 'X-Cache':'HIT' } }); } catch(e){}
      let payload;
      try { payload = await buildMarket(tk); }
      catch(e){ payload = { ok:false, error: e.message, context: [], stocks: {}, asOf: Date.now() }; }
      const body = JSON.stringify(payload);
      if (payload.ok) ctx.waitUntil(caches.default.put(cacheReq, new Response(body, { headers:{ 'Content-Type':'application/json', 'Cache-Control':'max-age=' + MARKET_TTL } })).catch(()=>{}));
      return new Response(body, { headers:{ ...cors(), 'Content-Type':'application/json' } });
    }

    if (url.pathname === '/quotes'){
      const tk = parseTickers(url.searchParams.get('tickers')) || WATCHLIST;
      // Cached in the Cache API, not KV: a News tab polls every few minutes, and
      // a 5-minute quote copy written to KV cost one of the account's 1,000 daily
      // writes per poll. caches.default costs nothing against any quota.
      const cacheReq = new Request('https://newshub-cache.internal/quotes/' + wlHash(tk));
      if (url.searchParams.get('fresh') !== '1'){
        try {
          const hit = await caches.default.match(cacheReq);
          if (hit){ const c = await hit.json(); if (c && c.quotes) return new Response(JSON.stringify({ ok:true, ...c, cached:true }), { headers:{ ...cors(), 'Content-Type':'application/json' } }); }
        } catch(e){}
      }
      const quotes = await fetchQuotes(tk, env);
      const payload = { quotes, asOf: Date.now() };
      // Only a quote set that actually came back is cached, so a Finnhub blip is
      // not served for five minutes.
      if (quotes && Object.keys(quotes).length){
        ctx.waitUntil(caches.default.put(cacheReq, new Response(JSON.stringify(payload), { headers:{ 'Content-Type':'application/json', 'Cache-Control':'max-age=' + QUOTES_TTL } })).catch(()=>{}));
      }
      return new Response(JSON.stringify({ ok:true, ...payload }), { headers:{ ...cors(), 'Content-Type':'application/json' } });
    }

    // ── /_stage — INTERNAL staged-build worker. Called by the worker on itself,
    // once per fetch-slice + once for the AI phase, each in a fresh invocation so
    // every stage gets its own 50-subrequest budget. Secret-gated so it can't be
    // driven externally. Not for browser/client use.
    if (url.pathname === '/_stage'){
      const provided = url.searchParams.get('key') || '';
      const expected = env.STAGE_SECRET || '';
      if (!expected || provided !== expected){
        return new Response(JSON.stringify({ error:'forbidden' }), { status:403, headers:{...cors(),'Content-Type':'application/json'} });
      }
      const buildId = url.searchParams.get('build') || '';
      const stage   = url.searchParams.get('stage') || '';
      const sliceP  = url.searchParams.get('slice');
      const sliceIdx = sliceP == null ? null : parseInt(sliceP, 10);
      if (!buildId || !stage) return new Response(JSON.stringify({ error:'missing build/stage' }), { status:400, headers:{...cors(),'Content-Type':'application/json'} });
      return await handleStage(env, ctx, req, buildId, stage, sliceIdx);
    }

    // ── /_fetch — INTERNAL news helper: every per-ticker source for up to
    // HELPER_TICKERS tickers, called by a build through SELF (see fetchPerTicker).
    // Same secret as /_stage, so nobody outside can spend the Finnhub key.
    if (url.pathname === '/_fetch'){
      if (!env.STAGE_SECRET || req.headers.get('x-stage-key') !== env.STAGE_SECRET)
        return new Response(JSON.stringify({ error:'forbidden' }), { status:403, headers:{...cors(),'Content-Type':'application/json'} });
      const b = await req.json();
      for (const [t, m] of Object.entries(b.meta || {})){
        if (m.aliases) ALIASES_DERIVED[t] = m.aliases;
        if (m.name) NAMES_DERIVED[t] = m.name;
      }
      const out = await fetchTickerGroup(env, b.tickers.slice(0, HELPER_TICKERS), b.fromD, b.toD, b.cutoff);
      return new Response(JSON.stringify(out), { headers:{ 'Content-Type':'application/json' } });
    }

    // ── /orca-news — GET: what Orca last sent (the News tab's Settings). With Tony's
    // Orca key also what to read: each ticker's search phrase, the publishers that
    // count, and when the last build fetched. POST (key needed): Orca's list.
    if (url.pathname === '/orca-news'){
      const head = { ...cors(), 'Content-Type':'application/json' };
      const isOrca = orcaCaller(req, env);
      if (req.method === 'POST'){
        if (!isOrca) return new Response(JSON.stringify({ ok:false, error:'forbidden' }), { status:403, headers:head });
        let feed;
        try {
          const sent = await req.json();
          feed = cleanOrcaFeed(sent, Date.now());
          if (sent.add === true){
            await resolveCronWatchlist(env);   // each ticker's names, for isRelevant
            feed = addToOrcaFeed(await readOrcaFeed(env), feed, Date.now());
          }
        }
        catch(e){ return new Response(JSON.stringify({ ok:false, error:e.message }), { status:400, headers:head }); }
        await env.NEWSHUB_CACHE.put(ORCA_KEY, JSON.stringify(feed), { expirationTtl: ORCA_TTL });
        return new Response(JSON.stringify({ ok:true, articles:feed.articles.length }), { headers:head });
      }
      const feed = await readOrcaFeed(env);
      const out = { ok:true, at:feed?.at || null, articles:feed?.articles.length || 0, search:feed?.search || null };
      if (isOrca){
        const { wl } = await resolveCronWatchlist(env);
        let stats = null;
        try { stats = JSON.parse(await env.NEWSHUB_CACHE.get('stage:fetchstats') || 'null'); } catch(e){}
        out.builtAt = stats?.at || null;
        out.tickers = wl.map(t => ({ t, name: searchName(t), q: newsQuery(t) }));
        out.publishers = ENTITY_SOURCE_ALLOW;
      }
      return new Response(JSON.stringify(out), { headers:head });
    }

    // Operator routes: diagnostics and AI probes. Several spend the Gemini / NIM
    // quotas or the news APIs' daily budgets, and two wipe the cache or the
    // cooldown flags, so they need STAGE_SECRET (x-stage-key header, or ?key=),
    // like /_stage. No page calls them; until 2026-12-23 anyone could.
    if (OPS_ROUTES.has(url.pathname)){
      const key = req.headers.get('x-stage-key') || url.searchParams.get('key') || '';
      if (!env.STAGE_SECRET || key !== env.STAGE_SECRET)
        return new Response(JSON.stringify({ error:'forbidden' }), { status:403, headers:{...cors(),'Content-Type':'application/json'} });
    }

    // ── /_stage-status — read-only diagnostic: is staged build configured/active?
    if (url.pathname === '/_stage-status'){
      const lock = await env.NEWSHUB_CACHE.get('build:lock').catch(()=>null);
      // List staging keys (best-effort; KV list may be eventually consistent).
      let stageKeysFound = [];
      try {
        const ls = await env.NEWSHUB_CACHE.list({ prefix:'stage:' });
        stageKeysFound = (ls.keys||[]).map(x=>x.name);
      } catch(e){}
      const out = {
        stageSecretSet: !!env.STAGE_SECRET,
        workerOriginSet: !!env.WORKER_ORIGIN,
        workerOrigin: env.WORKER_ORIGIN || null,
        selfOriginFromReq: selfOrigin(req),
        tickersPerSlice: TICKERS_PER_SLICE,
        watchlistLen: WATCHLIST.length,
        expectedSlices: sliceTickers(WATCHLIST).length,
        buildLockHeld: !!lock,
        stagingKeys: stageKeysFound,
        nvidiaKeyPresent: !!env.NVIDIA_API_KEY,
        geminiKeyPresent: !!env.GEMINI_KEY,
      };
      return new Response(JSON.stringify(out, null, 2), { headers:{...cors(),'Content-Type':'application/json'} });
    }

    // ── /_stage-debug — inspect staged-build state (read-only, no secret). Shows
    // lock, recent staging keys, and tests whether the worker can self-invoke.
    if (url.pathname === '/_stage-debug'){
      // ?trigger=1&key=SECRET → clear quota blocks + start a staged build for the
      // default watchlist, WITHOUT burning the daily force-fresh budget. For testing.
      if (url.searchParams.get('trigger') === '1'){
        if ((url.searchParams.get('key')||'') !== (env.STAGE_SECRET||'')){
          return new Response(JSON.stringify({ error:'forbidden' }), { status:403, headers:{...cors(),'Content-Type':'application/json'} });
        }
        const tickersParam = url.searchParams.get('tickers');
        const tw = parseTickers(tickersParam) || WATCHLIST;
        const isCustomT = wlHash(tw) !== wlHash(WATCHLIST);
        const ck = isCustomT ? 'events:v1:' + wlHash(tw) : 'events:v1';
        const lk = isCustomT ? 'build:lock:' + wlHash(tw) : 'build:lock';
        const sc = isCustomT ? await sectorsForLive(tw, env) : SECTORS;
        await clearQuotaBlocks(env);
        await env.NEWSHUB_CACHE.delete(lk).catch(()=>{}); // clear any stale lock
        await env.NEWSHUB_CACHE.put(lk, '1', { expirationTtl: 180 });
        // AWAIT the build (don't background it): the request handler gets full
        // wall-clock, unlike a waitUntil that gets reaped at ~30s. This tells us
        // definitively whether the build completes + what it produces.
        const t0 = Date.now();
        let buildErr = null, evCount = 0, degraded = null;
        try {
          const bodyStr = await buildAndCache(env, ctx, true, tw, sc, ck, lk);
          const parsed = JSON.parse(bodyStr);
          evCount = (parsed.events||[]).length;
          degraded = parsed.degraded;
        } catch(e){ buildErr = e.message; await env.NEWSHUB_CACHE.delete(lk).catch(()=>{}); }
        return new Response(JSON.stringify({
          triggered:true, mode:'inline-sync', cacheKey:ck, tickers:tw.length,
          ms: Date.now()-t0, events: evCount, degraded, err: buildErr,
        }, null, 2), { headers:{...cors(),'Content-Type':'application/json'} });
      }
      const out = { config:{}, lock:null, stagingKeys:[], selfFetch:null };
      out.config.stageSecretSet = !!env.STAGE_SECRET;
      out.config.selfBindingPresent = !!(env.SELF && typeof env.SELF.fetch === 'function');
      out.config.workerOrigin = env.WORKER_ORIGIN || null;
      out.config.derivedOrigin = selfOrigin(req);
      out.config.watchlistLen = WATCHLIST.length;
      out.config.slices = sliceTickers(WATCHLIST).map(s=>s.length);
      try { out.lock = await env.NEWSHUB_CACHE.get('build:lock'); } catch(e){ out.lock = 'err:'+e.message; }
      try { const le = await env.NEWSHUB_CACHE.get('stage:lasterror'); out.lastError = le ? JSON.parse(le) : null; } catch(e){ out.lastError = 'err:'+e.message; }
      try { const ws = await env.NEWSHUB_CACHE.get('stage:winstatus'); out.lastWindowStatus = ws ? JSON.parse(ws) : null; } catch(e){ out.lastWindowStatus = 'err'; }
      try { const ai = await env.NEWSHUB_CACHE.get('stage:aistats'); out.aiStats = ai ? JSON.parse(ai) : null; } catch(e){ out.aiStats = 'err'; }
      try { const fs = await env.NEWSHUB_CACHE.get('stage:fetchstats'); out.fetchStats = fs ? JSON.parse(fs) : null; } catch(e){ out.fetchStats = 'err'; }
      // Did the 6am cron fire, and what did its build produce? null on either line
      // means that cron tick never ran at all (vs. ran and failed, which records
      // an error). Kept 7 days.
      try { const cr = await env.NEWSHUB_CACHE.get('cron:lastrun');  out.cronLastRun  = cr ? JSON.parse(cr) : null; } catch(e){ out.cronLastRun  = 'err'; }
      try { const cn = await env.NEWSHUB_CACHE.get('cron:lastnews'); out.cronLastNews = cn ? JSON.parse(cn) : null; } catch(e){ out.cronLastNews = 'err'; }
      try { const ca = await env.NEWSHUB_CACHE.get('cron:lastai'); out.cronLastAI = ca ? JSON.parse(ca) : null; } catch(e){ out.cronLastAI = 'err'; }
      try { const cr = await env.NEWSHUB_CACHE.get('cron:lastai:retry'); out.cronRetryAI = cr ? JSON.parse(cr) : null; } catch(e){ out.cronRetryAI = 'err'; }
      // List every cached events:* key + size, so a cacheKey mismatch (build wrote
      // one key, client reads another) is immediately visible.
      try {
        const evl = await env.NEWSHUB_CACHE.list({ prefix:'events:' });
        out.eventCacheKeys = [];
        for (const key of (evl.keys||[])){
          let n = '?';
          try { const v = await env.NEWSHUB_CACHE.get(key.name); const j = JSON.parse(v); n = (j.events||[]).length + (j.degraded?' (degraded)':''); } catch(e){ n='parse-err'; }
          out.eventCacheKeys.push({ key:key.name, events:n });
        }
      } catch(e){ out.eventCacheKeys = ['err:'+e.message]; }
      try {
        const list = await env.NEWSHUB_CACHE.list({ prefix:'stage:' });
        out.stagingKeys = (list.keys||[]).map(k=>k.name);
        // Dump meta + article count for the most recent build to see chain progress.
        const metaKey = out.stagingKeys.find(n=>n.endsWith(':meta'));
        const artKey  = out.stagingKeys.find(n=>n.endsWith(':articles'));
        if (metaKey){ try { out.meta = JSON.parse(await env.NEWSHUB_CACHE.get(metaKey)); } catch(e){ out.meta = 'err:'+e.message; } }
        if (artKey){ try { const a = JSON.parse(await env.NEWSHUB_CACHE.get(artKey)||'[]'); out.articleCount = a.length; } catch(e){ out.articleCount = 'err:'+e.message; } }
        const evKey  = out.stagingKeys.find(n=>n.endsWith(':events'));
        const enKey  = out.stagingKeys.find(n=>n.endsWith(':enriched'));
        if (evKey){ try { out.stagedEventCount = JSON.parse(await env.NEWSHUB_CACHE.get(evKey)||'[]').length; } catch(e){ out.stagedEventCount='err'; } }
        if (enKey){ try { out.enrichedCount = JSON.parse(await env.NEWSHUB_CACHE.get(enKey)||'[]').length; } catch(e){ out.enrichedCount='err'; } }
      } catch(e){ out.stagingKeys = ['err:'+e.message]; }
      // Test self-invocation: can the worker fetch its own origin?
      const origin = env.WORKER_ORIGIN || selfOrigin(req);
      if (origin){
        try {
          const r = await fetch(origin + '/health', { method:'GET' });
          out.selfFetch = { ok:r.ok, status:r.status, origin };
        } catch(e){ out.selfFetch = { ok:false, threw:e.message, origin }; }
      } else {
        out.selfFetch = { ok:false, note:'no origin available' };
      }
      return new Response(JSON.stringify(out, null, 2), { headers:{...cors(),'Content-Type':'application/json'} });
    }

    // /health
    if (url.pathname === '/' || url.pathname === '/health'){
      const status = {};
      for (const m of GEMINI_CHAIN){
        try { const b = await env.NEWSHUB_CACHE.get('quota_block:'+m); status[m] = b ? 'cooling-down' : 'available'; }
        catch(e){ status[m] = 'unknown'; }
      }
      const nimStatus = {};
      for (const m of NIM_CHAIN){
        const k = 'quota_block:nim:'+m.replace('/','_');
        try { const b = await env.NEWSHUB_CACHE.get(k); nimStatus[m] = b ? 'cooling-down' : 'available'; }
        catch(e){ nimStatus[m] = 'unknown'; }
      }
      let cachedEventCount = null;
      try { const c = await env.NEWSHUB_CACHE.get('events:v1'); if(c){ const j=JSON.parse(c); cachedEventCount=j.events?.length??0; }} catch(e){}
      // Rate limit status
      const dayKey = utcDayKey();
      const countRaw = await env.NEWSHUB_CACHE.get(dayKey).catch(()=>'0');
      const lastRaw  = await env.NEWSHUB_CACHE.get('rl:last_fresh').catch(()=>null);
      return new Response(JSON.stringify({
        status:'ok', service:'newshub-api',
        watchlist: WATCHLIST.length, cacheTTL: CACHE_TTL, cachedEventCount,
        geminiChain: GEMINI_CHAIN, modelStatus: status,
        nimChain: NIM_CHAIN, nimStatus,
        rateLimit: { usedToday: parseInt(countRaw||'0'), limit: DAILY_FRESH_LIMIT, lastFreshAgo: lastRaw ? Math.max(0, Math.floor(Date.now()/1000)-parseInt(lastRaw)) : null },
      }, null, 2), { headers: { ...cors(), 'Content-Type':'application/json' } });
    }

    // /build-trace — runs the REAL AI phase on actual fetched events, one batch
    // at a time (concurrency 1), reporting per batch which model was tried and
    // whether it succeeded. Caches NOTHING. Shows exactly what dies in a build.
    if (url.pathname === '/build-trace'){
      try {
        const articles = await fetchAllSources(env, true, WATCHLIST);
        let events = clusterArticles(articles, WATCHLIST);
        events = selectTopEvents(events, MAX_EVENTS, PER_TICKER_CAP);
        const batches = [];
        for (let i=0;i<events.length;i+=BATCH_SIZE) batches.push(events.slice(i,i+BATCH_SIZE));
        // Only trace the first 3 batches so we don't burn quota/time.
        const trace = [];
        const tryBatches = batches.slice(0, 3);
        _aiDeadline = Date.now() + AI_PHASE_BUDGET_MS;
        for (let bi=0; bi<tryBatches.length; bi++){
          const batchTrace = { batch: bi, size: tryBatches[bi].length, attempts: [] };
          for (const entry of AI_CHAIN){
            if (entry.slow) continue;
            if (entry.provider==='nim' && !env.NVIDIA_API_KEY) continue;
            const t0 = Date.now();
            let res, err;
            try {
              if (entry.provider==='gemini'){
                res = await callGemini(entry.model, buildGeminiPrompt(tryBatches[bi], WATCHLIST, SECTORS), env, null, 'k');
              } else {
                res = await callNIM(entry.model, buildNIMPrompt(tryBatches[bi], WATCHLIST, SECTORS), env, null, 'k');
              }
            } catch(e){ err = e.message; }
            batchTrace.attempts.push({ model: entry.model, ok: !!res, count: res?res.length:0, ms: Date.now()-t0, err });
            if (res) break;
          }
          trace.push(batchTrace);
        }
        _aiDeadline = 0;
        return new Response(JSON.stringify({ totalBatches: batches.length, traced: trace.length, trace }, null, 2), { headers:{...cors(),'Content-Type':'application/json'} });
      } catch(e){
        return new Response(JSON.stringify({ error:e.message }), { status:500, headers:{...cors(),'Content-Type':'application/json'} });
      }
    }

    // /nim-scan — probe candidate NVIDIA NIM models, report which are live (200)
    // vs dead (404). Lets us pick a current primary instead of guessing names.
    if (url.pathname === '/nim-scan'){
      const candidates = [
        'mistralai/mixtral-8x22b-instruct-v0.1',
        'mistralai/mistral-small-24b-instruct',
        'mistralai/mistral-nemotron',
        'meta/llama-3.1-8b-instruct',
        'meta/llama-3.1-70b-instruct',
        'meta/llama-3.3-70b-instruct',
        'qwen/qwen2.5-7b-instruct',
        'microsoft/phi-3.5-mini-instruct',
        'google/gemma-2-9b-it',
        'nvidia/llama-3.1-nemotron-70b-instruct',
      ];
      const results = {};
      for (const m of candidates){
        try {
          const rr = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
            method:'POST',
            headers:{ 'Content-Type':'application/json', 'Authorization':`Bearer ${env.NVIDIA_API_KEY}` },
            body: JSON.stringify({ model:m, messages:[{role:'user',content:'Reply OK.'}], max_tokens:5, stream:false }),
          });
          const t = await rr.text();
          results[m] = { status: rr.status, ok: rr.ok, preview: rr.ok ? 'LIVE' : t.slice(0,120) };
        } catch(e){ results[m] = { threw: e.message }; }
      }
      return new Response(JSON.stringify(results, null, 2), { headers:{...cors(),'Content-Type':'application/json'} });
    }

    // /ai-test — calls the REAL Gemini path on one tiny synthetic batch and
    // returns the raw HTTP status + body. Lets us see WHY builds go fully raw
    // when health shows everything available (auth? body? response shape?).
    if (url.pathname === '/ai-test'){
      const out = {};
      const batch = [{
        id:'t1', candidateTickers:['NVDA'], sourceCount:1, ts:Date.now(),
        sources:[{ name:'Test', url:'#', headline:'Nvidia beats earnings, raises guidance', summary:'Test article.', feed:'fh', ts:Date.now() }],
      }];
      // Raw Gemini HTTP probe (flash-lite) — show status + first chunk of body.
      try {
        const model = 'gemini-3.1-flash-lite';
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_KEY}`,
          { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(geminiBody(model, buildGeminiPrompt(batch, WATCHLIST, SECTORS))) }
        );
        const txt = await r.text();
        out.geminiRaw = { httpStatus:r.status, ok:r.ok, bodyPreview: txt.slice(0, 800) };
      } catch(e){ out.geminiRaw = { threw: e.message }; }
      // Full callModel path result (null = failed somewhere in parse/validate).
      try {
        const parsed = await callModel({provider:'gemini',model:'gemini-3.1-flash-lite'}, batch, env, null, WATCHLIST, SECTORS);
        out.callModelResult = parsed ? { ok:true, count:parsed.length, sample:parsed[0] } : { ok:false, note:'callModel returned null' };
      } catch(e){ out.callModelResult = { threw: e.message }; }
      // Isolate: bare callGemini (no withTimeout wrapper).
      try {
        const bare = await callGemini('gemini-3.1-flash-lite', buildGeminiPrompt(batch, WATCHLIST, SECTORS), env, null, 'quota_block:gemini-3.1-flash-lite');
        out.callGeminiBare = bare ? { ok:true, count:bare.length, sample:bare[0] } : { ok:false, note:'callGemini returned null' };
      } catch(e){ out.callGeminiBare = { threw: e.message }; }
      // Isolate: withTimeout around a trivially-resolving promise.
      try {
        const wt = await withTimeout(Promise.resolve([{id:'x',summary:'s',sentiment:'bull',impactScore:1,primaryTicker:'NVDA'}]), AI_CALL_TIMEOUT, 'selftest');
        out.withTimeoutSelfTest = wt ? { ok:true, count:wt.length } : { ok:false, note:'withTimeout returned null on instant promise!' };
      } catch(e){ out.withTimeoutSelfTest = { threw: e.message }; }
      out.geminiKeyPresent = !!env.GEMINI_KEY;
      // NIM probe — PRIMARY model now. Confirm it returns valid analysis JSON
      // (8b models can be weak at structured output — verify before relying on it).
      try {
        const nim = await callNIM('meta/llama-3.1-8b-instruct', buildNIMPrompt(batch, WATCHLIST, SECTORS), env, null, 'quota_block:nim:meta_llama-3.1-8b-instruct');
        out.nimPrimary = nim ? { ok:true, count:nim.length, sample:nim[0] } : { ok:false, note:'callNIM(llama-3.1-8b) returned null' };
      } catch(e){ out.nimPrimary = { threw: e.message }; }
      out.nvidiaKeyPresent = !!env.NVIDIA_API_KEY;
      // Raw NIM HTTP probe — show the actual status/body so we know WHY Mixtral
      // returns null (deprecated model name? auth? format?).
      try {
        const m = 'meta/llama-3.1-8b-instruct';
        const rr = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
          method:'POST',
          headers:{ 'Content-Type':'application/json', 'Authorization':`Bearer ${env.NVIDIA_API_KEY}` },
          body: JSON.stringify({ model:m, messages:[{role:'user',content:'Reply with the word OK.'}], max_tokens:10, stream:false }),
        });
        const t = await rr.text();
        out.nimRaw = { httpStatus: rr.status, ok: rr.ok, bodyPreview: t.slice(0, 600) };
      } catch(e){ out.nimRaw = { threw: e.message }; }
      return new Response(JSON.stringify(out, null, 2), { headers:{...cors(),'Content-Type':'application/json'} });
    }

    // /keys: TradeHub's Control ▸ Data & AI. Which keys are set (never the keys), whether Google accepts the Gemini
    // one (its model list: free, no allowance used), today's budgets, resting models, and how each news source
    // answered the last build. Reads only, for TradeHub (App Check); the page asks at most every 10 minutes.
    if (url.pathname === '/keys' && req.method === 'GET'){
      const denied = await requireAppCheck(req, cors());
      if (denied) return denied;
      const kv = k => env.NEWSHUB_CACHE.get(k).catch(() => null);
      const limited = ['marketaux', 'stockdata', 'alphavantage', 'tiingo'];
      const [gemini, statsRaw, resting, used] = await Promise.all([
        checkGeminiKey(env.GEMINI_KEY), kv('stage:fetchstats'),
        Promise.all(GEMINI_CHAIN.map(m => kv('quota_block:' + m))), Promise.all(limited.map(a => getBudgetUsed(env, a))),
      ]);
      let last = null; try { last = statsRaw ? JSON.parse(statsRaw) : null; } catch(e){}
      return new Response(JSON.stringify({
        ok:true, gemini,
        keys: { nvidia:!!env.NVIDIA_API_KEY, finnhub:!!env.FINNHUB_KEY, marketaux:!!env.MARKETAUX_KEY, stockdata:!!env.STOCKDATA_KEY,
          alphavantage:!!env.ALPHAVANTAGE_KEY, polygon:!!env.POLYGON_KEY, tiingo:!!env.TIINGO_KEY, orca:!!env.TONY_ORCA_KEY },
        models: Object.fromEntries(GEMINI_CHAIN.map((m, i) => [m, !resting[i]])),
        budgets: Object.fromEntries(limited.map((a, i) => [a, { used:used[i], cap:API_BUDGETS[a].limit }])),
        build: last ? { at:last.at, http:last.http || {} } : null,
      }), { headers:{ ...cors(), 'Content-Type':'application/json', 'Cache-Control':'no-store' } });
    }

    // /debug — source fetch only, no Gemini. Uses Finnhub+TickerTick only (no quota burn).
    // Operator diagnostics: internal counts, feed breakdowns and API budgets.
    // Nothing in any app calls these, so gating them costs nothing.
    if (url.pathname === '/debug' || url.pathname === '/rate-status') {
      const denied = await requireAppCheck(req, cors());
      if (denied) return denied;
    }

    if (url.pathname === '/debug'){
      try {
        const reqTickers = parseTickers(url.searchParams.get('tickers'));
        const wl = reqTickers || WATCHLIST;
        const articles = await fetchAllSources(env, true, wl);
        const events = clusterArticles(articles, wl);
        const byTicker = {};
        const byFeed = {};
        articles.forEach(a => {
          byTicker[a.ticker] = (byTicker[a.ticker]||0)+1;
          byFeed[a.feed] = (byFeed[a.feed]||0)+1;
        });
        return new Response(JSON.stringify({
          rawArticles: articles.length, clusteredEvents: events.length,
          byFeed,  // mx/sd/av/tg/fg/fh/tt/pg counts — confirms each source is live
          byTicker,
          topEvents: events.slice(0,10).map(e => ({ headline: e.sources[0]?.headline?.slice(0,80), tickers: e.candidateTickers, sourceCount: e.sourceCount })),
        }, null, 2), { headers: { ...cors(), 'Content-Type':'application/json' } });
      } catch(e){
        return new Response(JSON.stringify({ error: e.message }), { status:500, headers: { ...cors(), 'Content-Type':'application/json' } });
      }
    }

    // /rate-status — returns current rate limit state (cheap KV reads only)
    if (url.pathname === '/rate-status'){
      try {
        const dayKey = utcDayKey();
        const [ countRaw, lastRaw ] = await Promise.all([ env.NEWSHUB_CACHE.get(dayKey), env.NEWSHUB_CACHE.get('rl:last_fresh') ]);
        const count = parseInt(countRaw||'0', 10);
        const lastTs = parseInt(lastRaw||'0', 10);
        const nowSec = Math.floor(Date.now()/1000);
        const secSinceLast = nowSec - lastTs;
        const cooldownRemaining = Math.max(0, MIN_FRESH_INTERVAL - secSinceLast);
        const [mxU, sdU, avU] = await Promise.all([
          getBudgetUsed(env,'marketaux'), getBudgetUsed(env,'stockdata'), getBudgetUsed(env,'alphavantage'),
        ]);
        return new Response(JSON.stringify({
          usedToday: count, limit: DAILY_FRESH_LIMIT, remaining: DAILY_FRESH_LIMIT - count,
          cooldownSec: cooldownRemaining, minIntervalSec: MIN_FRESH_INTERVAL,
          apiBudgets: {
            marketaux:    { used: mxU, limit: API_BUDGETS.marketaux.limit },
            stockdata:    { used: sdU, limit: API_BUDGETS.stockdata.limit },
            alphavantage: { used: avU, limit: API_BUDGETS.alphavantage.limit },
          },
        }), { headers: { ...cors(), 'Content-Type':'application/json' } });
      } catch(e){
        return new Response(JSON.stringify({ error: e.message }), { status:500, headers: { ...cors(), 'Content-Type':'application/json' } });
      }
    }

    // /reset-exhausted — clears local quota_block cooldown flags (NOT Google's server-side daily quota)
    if (url.pathname === '/reset-exhausted'){
      try {
        const deletes = [];
        for (const m of GEMINI_CHAIN) deletes.push(env.NEWSHUB_CACHE.delete('quota_block:'+m).catch(()=>{}), env.NEWSHUB_CACHE.delete(groundBlockKey(m)).catch(()=>{}));
        for (const m of NIM_CHAIN) deletes.push(env.NEWSHUB_CACHE.delete('quota_block:nim:'+m.replace('/','_')).catch(()=>{}));
        await Promise.all(deletes);
        return new Response(JSON.stringify({ ok: true, cleared: [...GEMINI_CHAIN, ...NIM_CHAIN] }), { headers: { ...cors(), 'Content-Type':'application/json' } });
      } catch(e){
        return new Response(JSON.stringify({ error: e.message }), { status:500, headers: { ...cors(), 'Content-Type':'application/json' } });
      }
    }

    // /clear-cache — nukes the cached events doc so the next load forces a clean rebuild.
    // ?tickers=A,B,C clears that specific watchlist's cache instead of the default.
    if (url.pathname === '/clear-cache'){
      try {
        const ct = parseTickers(url.searchParams.get('tickers'));
        const ck = ct ? 'events:v1:' + wlHash(ct) : 'events:v1';
        const lk = ct ? 'build:lock:' + wlHash(ct) : 'build:lock';
        await env.NEWSHUB_CACHE.delete(ck);
        await env.NEWSHUB_CACHE.delete(lk);
        return new Response(JSON.stringify({ ok: true, cleared: ck }), { headers: { ...cors(), 'Content-Type':'application/json' } });
      } catch(e){
        return new Response(JSON.stringify({ error: e.message }), { status:500, headers: { ...cors(), 'Content-Type':'application/json' } });
      }
    }

    // /test-ai — fires ONE real analysis call (same schema/config as production) so we
    // can see exactly what a provider returns. ?provider=gemini|nim & ?model=<name>
    // & ?n=8 to test a realistic multi-event batch (THIS is what the build does —
    // single-event tests hide truncation/timeout failures).
    if (url.pathname === '/test-ai'){
      try {
        const provider = url.searchParams.get('provider') || 'gemini';
        const model = url.searchParams.get('model') || (provider === 'nim' ? 'mistralai/mixtral-8x7b-instruct' : 'gemini-3.1-flash-lite');
        const n = Math.min(20, Math.max(1, parseInt(url.searchParams.get('n') || '1', 10)));
        const sampleTickers = ['NVDA','MU','AMD','TSLA','AAPL','MSFT','GOOGL','PLTR','WDC','SNDK'];
        const testEvents = Array.from({ length: n }, (_, i) => ({
          id: 't'+(i+1),
          candidateTickers: [sampleTickers[i % sampleTickers.length]],
          sources: [{ name:'Test', headline:`${sampleTickers[i % sampleTickers.length]} rises after analysts lift price target; strong demand drives upside`, summary:'Test event for batch sizing.' }],
        }));
        const blockKey = 'test_block_ignore';
        const t0 = Date.now();
        let parsed = null;
        if (provider === 'gemini'){
          parsed = await callGemini(model, buildGeminiPrompt(testEvents), env, {waitUntil:()=>{}}, blockKey);
        } else {
          parsed = await callNIM(model, buildNIMPrompt(testEvents), env, {waitUntil:()=>{}}, blockKey);
        }
        const ms = Date.now() - t0;
        const required = ['id','summary','sentiment','impactScore','primaryTicker'];
        const valid = parsed && parsed.length > 0 && required.every(k => k in parsed[0]);
        const missing = parsed?.[0] ? required.filter(k=>!(k in parsed[0])) : required;
        return new Response(JSON.stringify({
          provider, model, eventsSent: n, eventsReturned: parsed?.length ?? 0, ms, valid, missing,
          note: parsed === null ? 'NULL — call failed/empty/parse error (likely truncation or echo)' : 'ok',
          sample: parsed?.[0] || null,
        }, null, 2), { headers:{ ...cors(), 'Content-Type':'application/json' } });
      } catch(e){
        return new Response(JSON.stringify({ error: e.message }), { status:500, headers:{ ...cors(), 'Content-Type':'application/json' } });
      }
    }

    // ── /calendar?tickers=A,B,C&days=10 ──────────────────────────────────────
    // Earnings (Finnhub, filtered to tickers) + macro (grounded AI, whitelisted).
    // Cached 12h per watchlist+date. ?fresh=1 forces a rebuild (counts vs daily cap).
    // /earnings-search?tickers=A,B,C — Google-search the earnings dates of every
    // ticker whose answer is missing or stale (see fetchEarningsAI). TradeHub
    // calls it right before each calendar build; answered tickers cost nothing,
    // so it is cheap to call every time. Its own invocation = its own 50
    // subrequests, which the calendar build has none of to spare.
    if (url.pathname === '/earnings-search'){
      const tk = parseTickers(url.searchParams.get('tickers'));
      if (!tk || !tk.length)
        return new Response(JSON.stringify({ ok:false, error:'no tickers' }), { status:400, headers:{ ...cors(), 'Content-Type':'application/json' } });
      const diag = [];
      const answers = await fetchEarningsAI(tk, env, etDateStr(0), diag, EARN_AI_MAX_CALLS).catch(e => { diag.push('EXC '+e.message); return {}; });
      return new Response(JSON.stringify({ ok:true, answers, diag }), { headers:{ ...cors(), 'Content-Type':'application/json' } });
    }

    // ── /macro-schedule — what the official-schedule feed knows and what Catalysts
    // should warn about (macroScheduleStatus). One KV read, cached 5 min in the
    // Cache API (free). ?refresh=1 reads the agencies now, at most once an hour
    // (the 06:20 cron does it daily); ?full=1 adds every stored date.
    if (url.pathname === '/macro-schedule'){
      const jsonH = { ...cors(), 'Content-Type':'application/json' };
      const full = url.searchParams.get('full') === '1';
      const wantRefresh = url.searchParams.get('refresh') === '1';
      const cacheReq = new Request('https://newshub-cache.internal/macro-schedule' + (full ? '/full' : ''));
      if (!wantRefresh){
        try { const hit = await caches.default.match(cacheReq); if (hit) return new Response(await hit.text(), { headers:{ ...jsonH, 'X-Cache':'HIT' } }); } catch(e){}
      }
      let rec = await loadMacroSchedule(env);
      let refreshed = false, refreshNote = null;
      if (wantRefresh){
        if (rec && Date.now() - rec.checkedAt < MS_REFRESH_MIN_GAP){
          refreshNote = 'checked ' + Math.round((Date.now() - rec.checkedAt) / 60000) + ' min ago; refresh allowed once an hour';
        } else {
          try { rec = await refreshMacroSchedule(env); refreshed = true; }
          catch(e){ refreshNote = 'refresh failed: ' + e.message; }
        }
      }
      const status = macroScheduleStatus(rec, Date.now(), 30);
      const years = {};
      if (rec) for (const [s, ys] of Object.entries(rec.series || {})){
        years[s] = {};
        for (const [y, v] of Object.entries(ys)) years[s][y] = { n: v.dates.length, src: v.src, first: v.dates[0], last: v.dates[v.dates.length - 1], ...(full ? { dates: v.dates, refs: v.refs } : {}) };
      }
      const body = JSON.stringify({ ok:true, refreshed, refreshNote, status,
        checkedAt: rec ? rec.checkedAt : null, sources: rec ? rec.sources : null, years,
        issues: rec ? rec.issues : [], changes: rec ? rec.changes : [] });
      // Bust both cached variants after a refresh so the next read sees it.
      if (refreshed){ ctx.waitUntil(Promise.all(['', '/full'].map(p => caches.default.delete(new Request('https://newshub-cache.internal/macro-schedule' + p)))).catch(()=>{})); }
      else ctx.waitUntil(caches.default.put(cacheReq, new Response(body, { headers:{ 'Content-Type':'application/json', 'Cache-Control':'max-age=300' } })).catch(()=>{}));
      return new Response(body, { headers: jsonH });
    }

    if (url.pathname === '/calendar'){
      const days     = Math.min(parseInt(url.searchParams.get('days') || '10', 10) || 10, CAL_DAYS_MAX);
      const calFresh = url.searchParams.get('fresh') === '1';
      const calWl    = parseTickers(url.searchParams.get('tickers')) || WATCHLIST;
      const calKey   = `cal:v2:${wlHash(calWl)}:${etDateStr(0)}:${days}`;
      const calLock  = `cal:lock:${wlHash(calWl)}`;

      const calDegKey = `cal:deg:${wlHash(calWl)}:${etDateStr(0)}:${days}`;

      if (!calFresh){
        try {
          const cached = await env.NEWSHUB_CACHE.get(calKey);
          if (cached) return new Response(cached, { headers:{ ...cors(), 'Content-Type':'application/json', 'X-Cache':'HIT' } });
          // No healthy build today: the day's degraded one. Only Force builds again.
          const deg = await env.NEWSHUB_CACHE.get(calDegKey);
          if (deg) return new Response(deg, { headers:{ ...cors(), 'Content-Type':'application/json', 'X-Cache':'HIT-DEGRADED' } });
        } catch(e){}
      }

      if (calFresh){
        const rl = await checkRateLimit(env);
        if (rl.blocked){
          try {
            const cached = await env.NEWSHUB_CACHE.get(calKey);
            if (cached){ const j = JSON.parse(cached); j._rateLimited = true; j._rateLimitReason = rl.reason;
              return new Response(JSON.stringify(j), { headers:{ ...cors(), 'Content-Type':'application/json', 'X-Cache':'HIT', 'X-Rate-Limited':'1' } }); }
          } catch(e){}
          return new Response(JSON.stringify({ error:'rate_limited', reason: rl.reason }), { status:429, headers:{ ...cors(), 'Content-Type':'application/json' } });
        }
      }

      const calBusy = await env.NEWSHUB_CACHE.get(calLock).catch(()=>null);
      if (calBusy){
        try { const cached = await env.NEWSHUB_CACHE.get(calKey);
          if (cached) return new Response(cached, { headers:{ ...cors(), 'Content-Type':'application/json', 'X-Cache':'STALE', 'X-Building':'1' } });
        } catch(e){}
        return new Response(JSON.stringify({ status:'building', message:'Calendar building. Poll /calendar in 10s.' }),
          { status:202, headers:{ ...cors(), 'Content-Type':'application/json' } });
      }

      if (url.searchParams.get('debug') === '1'){
        const diag = [];
        const result = await buildCalendar(calWl, env, days, diag);
        return new Response(JSON.stringify({ ...result, _diag: diag, _wl: calWl }, null, 2), { headers:{ ...cors(), 'Content-Type':'application/json', 'X-Cache':'DEBUG' } });
      }

      if (calFresh) await bumpRateLimit(env);
      await env.NEWSHUB_CACHE.put(calLock, '1', { expirationTtl: CAL_LOCK_TTL });

      try {
        const result = await buildCalendar(calWl, env, days);
        // NEVER cache a degraded build. The key is per-DAY with a 12h TTL, so one
        // earnings-less result used to poison every plain Refresh for the rest of the
        // day — Force (fresh=1) was the only way out, which is exactly the symptom
        // that made earnings vanish every so often. Leaving the key unwritten costs
        // one extra rebuild and lets the very next request recover on its own.
        if (result.events.length && !result.degraded)
          ctx.waitUntil(env.NEWSHUB_CACHE.put(calKey, JSON.stringify(result), { expirationTtl: CAL_TTL }));
        else
          ctx.waitUntil(env.NEWSHUB_CACHE.put(calDegKey, JSON.stringify(result), { expirationTtl: CAL_DEGRADED_TTL }).catch(()=>{}));
        await env.NEWSHUB_CACHE.delete(calLock);
        // And never hand a degraded build back when a healthy one is already cached —
        // the caller publishes what it receives to the shared doc that TradeHub and
        // both TaskHubs read, so returning the worse answer is actively destructive.
        if (result.degraded){
          try {
            const cached = await env.NEWSHUB_CACHE.get(calKey);
            if (cached){
              const j = JSON.parse(cached);
              if ((j.earningsCount || 0) > (result.earningsCount || 0))
                return new Response(cached, { headers:{ ...cors(), 'Content-Type':'application/json', 'X-Cache':'HIT-KEPT' } });
            }
          } catch(e){}
        }
        return new Response(JSON.stringify(result), { headers:{ ...cors(), 'Content-Type':'application/json', 'X-Cache': calFresh ? 'FRESH' : 'MISS' } });
      } catch(e){
        await env.NEWSHUB_CACHE.delete(calLock);
        return new Response(JSON.stringify({ error: e.message, events: [] }), { status:500, headers:{ ...cors(), 'Content-Type':'application/json' } });
      }
    }

    // ── /summary?tickers=A,B,C — the Summary overlay's market read ──────────
    // Reads the CACHED build and returns a digest of it. Never fetches articles,
    // never starts a news build, never touches the force-fresh rate limit — the
    // only thing it can spend is one AI call, and only when this exact build has
    // not been digested yet (the KV key embeds the build's generatedAt).
    //
    //   ?peek=1    report whether a digest is ready WITHOUT generating one (free)
    //   ?model=…   pin one model instead of walking SUMMARY_CHAIN (comparison)
    //   ?nocache=1 force regeneration — costs a call, so it is gated on ?model=
    if (url.pathname === '/summary'){
      const sTickers = parseTickers(url.searchParams.get('tickers'));
      const sCustom  = !!sTickers && wlHash(sTickers) !== wlHash(WATCHLIST);
      const sWl      = sCustom ? sTickers : WATCHLIST;
      const sNewsKey = sCustom ? 'events:v1:' + wlHash(sWl) : 'events:v1';
      const jsonHead = (extra) => ({ ...cors(), 'Content-Type':'application/json', ...(extra||{}) });
      const modelOverride = url.searchParams.get('model') || '';
      const noCache = url.searchParams.get('nocache') === '1' && !!modelOverride;

      // ── Serve a already-built digest WITHOUT needing the news doc ───────────
      // The caller tells us which build it is looking at (?gen=), so the cached
      // digest can be fetched by key directly.
      //
      // This is what stops a summary from "disappearing" on its own. Everything
      // below derives sGen by READING the news doc — but that doc lives 6h
      // (CACHE_TTL) while a digest lives far longer, and the client keeps showing
      // its build from Firebase long after the worker's copy has expired. So a
      // few hours after a Force fresh, with the news still on screen, this
      // endpoint would fall straight through to "No build to summarize yet" and
      // report that nothing had ever been built — while the digest sat in KV the
      // whole time under a key nobody could compute any more.
      const genParam = parseInt(url.searchParams.get('gen') || '0', 10) || 0;
      if (genParam && !noCache){
        try {
          const pinned = await env.NEWSHUB_CACHE.get(summaryCacheKey(sWl, genParam));
          if (pinned) return new Response(pinned, { headers: jsonHead({ 'X-Cache':'HIT-PINNED' }) });
        } catch(e){}
      }

      // The build this digest describes.
      let news = null;
      try { const raw = await env.NEWSHUB_CACHE.get(sNewsKey); if (raw) news = JSON.parse(raw); } catch(e){}
      const sEvents = (news && Array.isArray(news.events)) ? news.events : [];
      if (!sEvents.length){
        return new Response(JSON.stringify({ ok:false, unavailable:true, reason:'No build to summarize yet — refresh the news first.' }), { headers: jsonHead() });
      }
      // A degraded build is raw headlines with no AI verdicts, and it only ever
      // happens because the AI chain was unavailable — so there is nothing good to
      // summarize AND nothing to summarize it with. Say so rather than spending a
      // call to produce a digest of headlines.
      if (news.degraded || sEvents.every(e => e.aiAnalyzed === false)){
        return new Response(JSON.stringify({ ok:false, unavailable:true, reason:'This build is raw headlines (AI analysis unavailable) — nothing to summarize. Try Force fresh.' }), { headers: jsonHead() });
      }

      const sGen = news.generatedAt || 0;
      const sKey = summaryCacheKey(sWl, sGen);

      if (!noCache){
        try {
          const hit = await env.NEWSHUB_CACHE.get(sKey);
          if (hit) return new Response(hit, { headers: jsonHead({ 'X-Cache':'HIT' }) });
        } catch(e){}
      }

      // Peek: the client's cheap "is it warm?" check. Must never generate.
      if (url.searchParams.get('peek') === '1'){
        return new Response(JSON.stringify({ ok:false, pending:true, generatedAt:sGen }), { headers: jsonHead({ 'X-Cache':'MISS' }) });
      }

      // One generation per build, even if two devices open Summary together.
      const sLock = 'summary:lock:' + wlHash(sWl) + ':' + sGen;
      if (!noCache){
        let held = null;
        try { held = await env.NEWSHUB_CACHE.get(sLock); } catch(e){}
        if (held){
          return new Response(JSON.stringify({ ok:false, building:true, message:'Summary is being written — retry shortly.' }),
            { status:202, headers: jsonHead() });
        }
        await env.NEWSHUB_CACHE.put(sLock, '1', { expirationTtl: SUMMARY_LOCK_TTL }).catch(()=>{});
      }

      try {
        const digest = await generateDigest(sEvents, sWl, env, modelOverride);
        if (!digest){
          await env.NEWSHUB_CACHE.delete(sLock).catch(()=>{});
          // Don't assert a cause we haven't checked. A null here means the chain
          // ran out, which is usually a daily cap but can equally be a model that
          // won't produce the schema — saying "rate limited" either way sends the
          // reader off to wait for a midnight reset that isn't the problem.
          // Report which models are ACTUALLY on cooldown and let that speak.
          let capped = [];
          try {
            const checks = await Promise.all(SUMMARY_CHAIN.map(async e => {
              const bk = e.provider === 'gemini' ? 'quota_block:'+e.model : 'quota_block:nim:'+e.model.replace('/','_');
              return (await env.NEWSHUB_CACHE.get(bk)) ? e.model : null;
            }));
            capped = checks.filter(Boolean);
          } catch(e){}
          const reason = modelOverride
            ? `Model ${modelOverride} did not return a usable summary.`
            : capped.length === SUMMARY_CHAIN.length
              ? 'Every summary model is rate-limited. Quotas reset at midnight UTC.'
              : `No summary model returned a usable result.${capped.length ? ' Rate-limited: ' + capped.join(', ') + '.' : ''} Try again shortly.`;
          return new Response(JSON.stringify({ ok:false, unavailable:true, reason, cappedModels: capped }),
            { status:503, headers: jsonHead() });
        }
        const payload = {
          ok: true,
          summary: digest,
          generatedAt: sGen,          // the BUILD this describes — the client pins on it
          builtAt: Date.now(),
          eventCount: sEvents.length,
          watchlist: sWl,
        };
        const bodyOut = JSON.stringify(payload);
        // Only the canonical (non-override) digest is cached, so model comparison
        // runs can never poison the copy everyone else reads.
        if (!modelOverride){
          await env.NEWSHUB_CACHE.put(sKey, bodyOut, { expirationTtl: SUMMARY_TTL }).catch(()=>{});
        }
        await env.NEWSHUB_CACHE.delete(sLock).catch(()=>{});
        return new Response(bodyOut, { headers: jsonHead({ 'X-Cache':'MISS' }) });
      } catch(e){
        await env.NEWSHUB_CACHE.delete(sLock).catch(()=>{});
        console.error('[digest] failed:', e.message);
        return new Response(JSON.stringify({ ok:false, unavailable:true, reason:'Summary failed: ' + e.message }),
          { status:500, headers: jsonHead() });
      }
    }

    if (url.pathname !== '/news')
      return new Response('Not found', { status: 404, headers: cors() });

    const fresh = url.searchParams.get('fresh') === '1';

    // Dynamic watchlist: ?tickers=A,B,C runs the pipeline against the caller's
    // list. A list that EQUALS the canonical WATCHLIST (order-independent) is
    // treated as the default → shares the cron-warmed 'events:v1' cache instead
    // of being orphaned under a per-list key the cron never writes.
    const customTickers = parseTickers(url.searchParams.get('tickers'));
    const isCustom = !!customTickers && wlHash(customTickers) !== wlHash(WATCHLIST);
    const wl       = isCustom ? customTickers : WATCHLIST;
    const sectors  = isCustom ? await sectorsForLive(wl, env) : SECTORS;
    const cacheKey = isCustom ? 'events:v1:' + wlHash(wl) : 'events:v1';
    const lockKey  = isCustom ? 'build:lock:' + wlHash(wl) : 'build:lock';

    // ── Read the cache once ────────────────────────────────────────────────
    // buildAndCache ALWAYS writes a document, even when the pipeline threw or
    // found nothing (that's deliberate — it terminates the client poller). So an
    // "events: []" doc is a FAILED build sitting in KV for its whole 4h TTL, not
    // news. It must never satisfy a plain Refresh: a 6am cron build that died
    // used to pin the feed blank until 10am, with the morning auto-kick and the
    // Refresh button both short-circuiting on it, and only Force fresh (which
    // skips the cache entirely) able to escape. Empty = build again.
    let cachedRaw = null, cachedHasEvents = false, cachedGen = 0;
    try {
      cachedRaw = await env.NEWSHUB_CACHE.get(cacheKey);
      if (cachedRaw){
        try { const j = JSON.parse(cachedRaw); cachedHasEvents = Array.isArray(j.events) && j.events.length > 0; cachedGen = +j.generatedAt || 0; }
        catch(e){ cachedHasEvents = false; }   // unparseable doc counts as failed
      }
    } catch(e){}

    // Intraday refresh (see INTRADAY_REFRESH_MS): during the regular session a
    // build older than 45 min is rebuilt on the ordinary path below.
    // Only for a watchlist a TradeHub device pushed (wl:current or wl:recent): a stray list (a
    // headless test page left running on a fixture watchlist, 2026-12-10) gets its
    // cached build back instead of a real rebuild every 45 min. One KV read, and
    // only when a rebuild would otherwise be due.
    // Before the open (2026-12-22): the PC is never woken for Orca's 5:50 AM search, so it runs
    // when the PC does, after the 6 AM build. From 8:00 AM ET a build older than what Orca last
    // sent (and over ORCA_LATE_MIN_AGE_MS old) is rebuilt once, so its stories land before the bell.
    const intradayAsk = url.searchParams.get('intraday') === '1' && cachedHasEvents;
    const intradayDue = intradayAsk && (
        isRegularSessionET(Date.now()) ? Date.now() - cachedGen > INTRADAY_REFRESH_MS
          : isMorningBeforeOpenET(Date.now()) && Date.now() - cachedGen > ORCA_LATE_MIN_AGE_MS
            && ((await readOrcaFeed(env))?.at || 0) > cachedGen)
      && await isKnownWatchlist(env, wl);

    // Cache hit with REAL news → return immediately (free, no rate limit).
    if (!fresh && cachedRaw && cachedHasEvents && !intradayDue){
      return new Response(cachedRaw, { headers: { ...cors(), 'Content-Type':'application/json', 'X-Cache':'HIT' } });
    }

    // ── Peek mode (?cacheOnly=1) → NEVER builds ───────────────────────────
    // Used when simply opening the News tab, and by the client's build poller.
    // It must not kick a build, take the lock, or spend any quota. An empty
    // cached doc is still handed back verbatim (not as a miss) so a poller can
    // see its generatedAt and stop, rather than spinning to the timeout.
    const cacheOnly = url.searchParams.get('cacheOnly') === '1';
    if (cacheOnly){
      if (cachedRaw){
        return new Response(cachedRaw, { headers: { ...cors(), 'Content-Type':'application/json', 'X-Cache': cachedHasEvents ? 'HIT' : 'HIT-EMPTY' } });
      }
      return new Response(JSON.stringify({ events: [], _cacheMiss: true }),
        { headers: { ...cors(), 'Content-Type':'application/json', 'X-Cache':'MISS' } });
    }

    // ── Rate limit ONLY applies to force-fresh ────────────────────────────
    // Force-fresh spends the limited-API daily budget, so it's capped. A regular
    // cache-miss build (cheap Finnhub+TickerTick + no-cap NIM) must NOT drain the
    // daily force-fresh budget — that was making normal browsing exhaust "12/day".
    if (fresh){
      const rl = await checkRateLimit(env);
      if (rl.blocked){
        try {
          if (cachedRaw && cachedHasEvents){
            const j = JSON.parse(cachedRaw);
            j._rateLimited = true;
            j._rateLimitReason = rl.reason;
            return new Response(JSON.stringify(j), {
              headers: { ...cors(), 'Content-Type':'application/json', 'X-Cache':'HIT', 'X-Rate-Limited':'1' }
            });
          }
        } catch(e){}
        return new Response(JSON.stringify({ error: 'rate_limited', reason: rl.reason, usedToday: rl.count, limit: DAILY_FRESH_LIMIT }),
          { status: 429, headers: { ...cors(), 'Content-Type':'application/json' } });
      }
    }

    // ── Check if a build is already in progress ────────────────────────────
    // A fresh request also joins an in-flight build to avoid spending quota twice.
    const buildLock = await env.NEWSHUB_CACHE.get(lockKey).catch(()=>null);
    if (buildLock){
      // Real news to show while the build runs → hand it over, flagged building.
      // An EMPTY cached doc is not worth showing: answer 202 instead, so the
      // "a build is running, keep polling" signal is in the BODY and doesn't
      // depend on the client being able to read the X-Building header.
      if (cachedRaw && cachedHasEvents){
        return new Response(cachedRaw, { headers: { ...cors(), 'Content-Type':'application/json', 'X-Cache':'STALE', 'X-Building':'1' } });
      }
      return new Response(JSON.stringify({ status:'building', message:'Pipeline is running. Poll /news in 15 seconds.' }),
        { status: 202, headers: { ...cors(), 'Content-Type':'application/json' } });
    }

    // ── Kick off async build ───────────────────────────────────────────────
    if (fresh){
      await bumpRateLimit(env);     // only force-fresh counts against the daily cap
    }
    // Lock auto-expires if a build crashes. Staged builds run several sequential
    // self-invocations, so they get a longer lease than a single inline build.
    const fitsOneInvocationEarly = wl.length <= TICKERS_PER_SLICE;
    const lockTtl = (env.STAGE_SECRET && !fitsOneInvocationEarly) ? 600 : 180;
    await env.NEWSHUB_CACHE.put(lockKey, '1', { expirationTtl: lockTtl });

    // Force-fresh spends the limited-API quota (full quality). Regular refresh
    // uses Finnhub+TickerTick only to preserve quota.
    const useLimited = fresh;

    // ── Choose build mode ────────────────────────────────────────────────────
    // Full watchlists (29 tickers × 3 sources = 87 subrequests) blow Cloudflare's
    // 50-per-invocation cap, killing the AI phase → degraded RAW. The staged
    // orchestrator splits fetch+AI across self-invocations so each stays under the
    // cap. Small watchlists that already fit one invocation skip staging (faster,
    // fewer moving parts). If STAGE_SECRET isn't configured, fall back to inline.
    // Staging DISABLED: with per-ticker trimmed to Finnhub-only, the whole build
    // (fetch + AI) fits in one invocation under the 50-subrequest cap. The staged
    // self-invocation chain proved too fragile (handoffs between sub-stages failed
    // unpredictably), so we run inline. Set STAGE_FORCE_ON=1 to re-enable staging.
    const fitsOneInvocation = true;
    const canStage = env.STAGE_FORCE_ON === '1' && !!env.STAGE_SECRET && (!!env.SELF || !!selfOrigin(req) || !!env.WORKER_ORIGIN);

    if (canStage && !fitsOneInvocation){
      ctx.waitUntil(
        startStagedBuild(env, ctx, req, useLimited, wl, sectors, cacheKey, lockKey)
          .catch(async(e) => { console.error('Staged build failed to start:', e.message); await env.NEWSHUB_CACHE.delete(lockKey); })
      );
    } else {
      // Inline single-invocation build (small list, or staging unavailable).
      const buildP = buildAndCache(env, ctx, useLimited, wl, sectors, cacheKey, lockKey)
        .catch(async(e) => {
          console.error('Build failed:', e.message);
          await env.NEWSHUB_CACHE.delete(lockKey);
          return null;
        });
      // Keep it alive if we answer before it lands.
      ctx.waitUntil(buildP);

      // ── Force fresh WAITS for its build ──────────────────────────────────
      // It used to be pure fire-and-forget: respond 202 immediately, build in
      // waitUntil. But waitUntil work is reaped not long after the response, and a
      // rich build takes ~47s (measured: cron 12:00:03 → 12:00:50). So a Force
      // fresh was routinely KILLED mid-pipeline — it wrote no events doc, no
      // stage:aistats, and no stage:lasterror, leaving nothing behind at all. The
      // client then polled for 4 minutes and blamed "quota may be exhausted",
      // which was never the problem (2026-08-21: every model 'available', 0
      // batches failed). The request handler gets real wall clock — that is why
      // /_stage-debug?trigger=1 completes the identical build reliably — so await
      // it here and hand back the finished feed.
      //
      // Bounded, so a genuinely stuck pipeline can't hang the tab: past the bound
      // we fall through to the stale/202 + client-poll path exactly as before,
      // with the build continuing in waitUntil having already done most of its
      // work inside the request.
      // A plain cache-miss build waits too (2026-10-08). That is what a watchlist
      // change in Control kicks, and fire-and-forget builds were reaped once a
      // list ran past ~30s — no cache, no lock, no error, and the tab sat on
      // "Building…" until the poller gave up. Seen on TradeBoard's copy of this
      // worker with a 22-ticker list; the same code path runs here.
      {
        const done = await Promise.race([
          buildP,
          new Promise(res => setTimeout(() => res(undefined), FRESH_WAIT_MS)),
        ]);
        if (done){
          try {
            const j = JSON.parse(done);
            if (Array.isArray(j.events) && j.events.length){
              return new Response(done, { headers: { ...cors(), 'Content-Type':'application/json', 'X-Cache':'FRESH' } });
            }
          } catch(e){}
        }
      }
    }

    // Real stale news → show it while the fresh build runs in the background.
    // Nothing (or an empty failed doc) → 202, so "building" is unmistakable in
    // the body rather than only in a header.
    if (cachedRaw && cachedHasEvents){
      return new Response(cachedRaw, { headers: { ...cors(), 'Content-Type':'application/json', 'X-Cache':'STALE', 'X-Building':'1' } });
    }

    return new Response(JSON.stringify({ status:'building', message:'Pipeline started. Poll /news in 20 seconds.' }),
      { status: 202, headers: { ...cors(), 'Content-Type':'application/json' } });
  }
};
