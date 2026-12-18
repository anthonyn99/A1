/**
 * TRADE-DASHBOARD — Cloudflare Worker
 * ────────────────────────────────────────────────────────────────────────────
 * Support endpoints for TradeHub. The MacroBoard AI engine that used to live
 * here (FRED/Yahoo facts → grounded Gemini → block-schema render, the /build ·
 * /poll · /rate-status · /active-prompt · /_stage routes and the weekday cron)
 * has been removed along with the MacroBoard tab. What's left is the plumbing
 * other tabs still depend on:
 *
 *   GET  /                     health
 *   GET  /calendar             Catalysts feed (deterministic macro + Finnhub earnings)
 *   GET/POST /watchlist        the universal Control-tab ticker list (KV)
 *   GET/POST /analysis-config  Analysis-tab selection (prompt + searches + MAGI units);
 *                              Trading Auto Launch reads it to send the prompt (MAGI or a chat site)
 *   GET/POST /daily-reminder   Playbook's "Daily Reminder" page (Markdown);
 *                              Trading Auto Launch blocks the morning launch on it
 *   GET/POST/DELETE /prompts*  legacy CRUD no-ops (kept so stale front-ends don't 404)
 *
 * SECRETS (wrangler secret put — NEVER in code):
 *   FINNHUB_KEY    earnings for /calendar
 *
 * KV (TD_KV):  wl:current · td_analysis_prompt · td_daily_reminder
 * ──────────────────────────────────────────────────────────────────────────── */

/* ════════════════════════ CONFIG ════════════════════════ */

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
const VERSION = '2026-08-03-support-only';
const FH_BASE = 'https://finnhub.io/api/v1';

/* Watchlist fallback — used until the front-end first pushes POST /watchlist. */
const WATCHLIST = ['DRAM','SNDK','MU','INTC','WDC','AMD','CRWD','BE','GOOGL','PLTR',
  'NVDA','MRVL','CRDO','TSLA','SPCX','AAPL','MSFT','NET','SCCO','ERO','WMT','AMZN','BABA'];

async function fhFetch(path, env){
  if(!env.FINNHUB_KEY) return null;
  const sep = path.includes('?')?'&':'?';
  try{
    const r = await fetch(`${FH_BASE}${path}${sep}token=${env.FINNHUB_KEY}`,{signal:AbortSignal.timeout(8000)});
    if(!r.ok){ globalThis.__err=`${path}→${r.status}`; return null; }
    return await r.json();
  }catch(e){ globalThis.__err=`${path}→${e.message}`; return null; }
}

/* ── deterministic macro calendar (authoritative, never AI-guessed) ── */
const FOMC_DATES=['2026-01-28','2026-03-18','2026-04-29','2026-06-17','2026-07-29','2026-09-16','2026-10-28','2026-12-09','2027-01-27','2027-03-17','2027-04-28','2027-06-16','2027-07-28','2027-09-22','2027-11-03','2027-12-15'];
const MACRO_2026={
  jobs:['2026-01-09','2026-02-11','2026-03-06','2026-04-03','2026-05-08','2026-06-05','2026-07-02','2026-08-07','2026-09-04','2026-10-02','2026-11-06','2026-12-04'],
  cpi:['2026-01-13','2026-02-13','2026-03-11','2026-04-10','2026-05-12','2026-06-10','2026-07-14','2026-08-12','2026-09-11','2026-10-14','2026-11-10','2026-12-10'],
  ppi:['2026-01-15','2026-02-19','2026-03-12','2026-04-14','2026-05-14','2026-06-11','2026-07-16','2026-08-13','2026-09-15','2026-10-15','2026-11-13','2026-12-11'],
  pce:['2026-01-29','2026-02-26','2026-03-27','2026-04-30','2026-05-28','2026-06-25','2026-07-30','2026-08-26','2026-09-30','2026-10-29','2026-11-25','2026-12-23'],
  gdp:['2026-01-29','2026-02-26','2026-03-27','2026-04-30','2026-05-28','2026-06-25','2026-07-30','2026-08-26','2026-09-30','2026-10-29','2026-11-25','2026-12-23'],
  retail:['2026-01-16','2026-02-17','2026-03-16','2026-04-15','2026-05-15','2026-06-16','2026-07-16','2026-08-14','2026-09-16','2026-10-16','2026-11-17','2026-12-15'],
  fomc:FOMC_DATES,
};
const MON=['January','February','March','April','May','June','July','August','September','October','November','December'];
const prevMon = ds => MON[(parseInt(ds.slice(5,7),10)-2+12)%12];
function gdpQ(ds){ const m=parseInt(ds.slice(5,7),10),y=parseInt(ds.slice(0,4),10); if(m<=3)return`Q4 ${y-1}`; if(m<=6)return`Q1 ${y}`; if(m<=9)return`Q2 ${y}`; return`Q3 ${y}`; }
function authoritativeMacro(fromD,toD){
  const out=[]; const inWin=d=>d>=fromD&&d<=toD;
  const add=(d,name,cat,kind,when)=>{ if(inWin(d)) out.push({id:`macro_${d}_${cat}`,name,date:d,category:cat,kind:kind||cat,when:when||'bmo'}); };
  for(const d of MACRO_2026.jobs)   add(d,`${prevMon(d)} Jobs Report (NFP)`,'jobs','jobs');
  for(const d of MACRO_2026.cpi)    add(d,`${prevMon(d)} CPI Report`,'inflation','inflation');
  for(const d of MACRO_2026.ppi)    add(d,`${prevMon(d)} PPI Report`,'inflation','inflation');
  for(const d of MACRO_2026.pce)    add(d,`${prevMon(d)} PCE Report`,'inflation','inflation');
  for(const d of MACRO_2026.gdp)    add(d,`${gdpQ(d)} GDP`,'growth','growth');
  for(const d of MACRO_2026.retail) add(d,`${prevMon(d)} Retail Sales`,'growth','growth');
  for(const d of MACRO_2026.fomc)   add(d,'FOMC Rate Decision','fed','fed','pm');
  return out.sort((a,b)=>a.date.localeCompare(b.date));
}
const isoD = d => d.toISOString().slice(0,10);

/* ════════════════════════ CORS / JSON / KV ════════════════════════ */
// a1-priv: TradeHub's host since 2026-10-10 (docs/A1-Priv/a1-priv-move-plan.md).
const ALLOWED=['https://anthonyn99.github.io','https://a1-priv.av1.workers.dev'];
function cors(req){
  const o=req?.headers?.get('Origin')||'';
  let allow;
  if(ALLOWED.includes(o)) allow=o;
  else if(o==='null'||/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) allow=o;
  else allow=ALLOWED[0];
  return {'Access-Control-Allow-Origin':allow,'Access-Control-Allow-Methods':'GET,POST,DELETE,OPTIONS','Access-Control-Allow-Headers':'Content-Type, Cache-Control, Pragma, X-Firebase-AppCheck','Vary':'Origin'};
}
// charset is explicit: without it a client is free to guess, and PowerShell's
// Invoke-RestMethod guesses latin-1 and turns every em-dash into mojibake.
function json(d,s,req){ return new Response(JSON.stringify(d),{status:s||200,headers:{'Content-Type':'application/json; charset=utf-8',...cors(req)}}); }
async function kvGet(env,k){ try{ return await env.TD_KV.get(k,'json'); }catch{ return null; } }
async function kvPut(env,k,v,ttl){ await env.TD_KV.put(k,JSON.stringify(v), ttl?{expirationTtl:ttl}:undefined); }

/* Live watchlist — the Control-tab list the front-end pushes via POST /watchlist.
   Falls back to the hardcoded WATCHLIST until the first push. */
async function currentWatchlist(env){
  try{ const j=await env.TD_KV.get('wl:current','json'); if(Array.isArray(j)) return j; }catch{}
  return WATCHLIST;
}

/* Analysis-tab config — the front-end pushes the Analysis section's selection:
   the selected prompt PLUS the configured search/URL list and the AI destination.
   Trading Auto Launch reads it (GET /analysis-config) to open that AI site with that
   exact prompt (auto-submitted) and open each search.
   (The groupName/groupColor fields that used to live here belonged to the "Trading
   Analysis" browser tab group, which has been removed. Any left in KV are ignored.) */

/* The AI destination picked in the Analysis tab. Trading Auto Launch opens THIS
   instead of hardcoding ChatGPT, so changing the destination in TradeHub also
   changes what the morning launch opens. Only http(s) is accepted — the launcher
   hands the value straight to the browser. '' means "open no AI tab". */
function tdAiUrl(u){
  const s=String(u||'').trim();
  if(!s) return '';
  return /^https?:\/\//i.test(s) ? s.slice(0,500) : '';
}

/* The units the Analysis tab has ticked. A non-empty `orcaUnits` is how the
   launcher knows the destination is Orca rather than a chat site: these answer
   the prompt in the background instead of a page opening to type into.
   `magiUnits` is the same list from before 2026-12-15, when it was MAGI. Ids
   only, as Orca (and MAGI) name them. */
function tdUnits(v){
  if(!Array.isArray(v)) return [];
  const ok=new Set(['chatgpt','claude','claude-pro','gemini','deepseek','perplexity','grok']);
  return [...new Set(v.map(x=>String(x||'').trim().toLowerCase()))].filter(x=>ok.has(x)).slice(0,8);
}

async function getAnalysisConfig(env){
  const p=await kvGet(env,'td_analysis_prompt');
  const off=tdOff(p&&p.off);
  if(p&&(String(p.text||'').trim()||off.includes('daily')))
    return { name:p.name||'Prompt', text:String(p.text||''), off, searches:Array.isArray(p.searches)?p.searches:[],
             orcaUnits:tdUnits(p.orcaUnits), magiUnits:tdUnits(p.magiUnits),
             /* Deliberately left UNDEFINED (so JSON.stringify drops the key) for
                configs written before this field existed: the launcher reads a
                MISSING aiUrl as "use ChatGPT, as always" but an EMPTY one as the
                explicit "None" destination. Coercing the old shape to '' would
                silently stop the morning launch opening any AI tab. */
             aiUrl:(p.aiUrl===undefined||p.aiUrl===null)?undefined:tdAiUrl(p.aiUrl),
             /* News on Orca's chat searches (TradeHub News, Settings). Off only when switched off. */
             newsSearches:p.newsSearches!==false,
             auto:tdAutoPrompts(p.auto) };
  return null;
}
/* The reports with no prompt linked in TradeHub's Analysis (2026-12-18): they do
   not run. Named, never inferred from a missing text: an older TradeHub sends no
   `off`, and Orca then still falls back to its own copy of the wording. */
function tdOff(v){ return ['daily','movers','weekly'].filter(k=>Array.isArray(v)&&v.includes(k)); }

/* TradeHub's two standing prompts (2026-11-09): the ones linked to Today's
   Movers and Next Week, run on a schedule by Orca on Tony's PC (ORCA
   app/deliberation/standing.py), which reads them here. Each {name, text}; one
   missing and not in `off` makes Orca use its own copy. */
function tdAutoPrompts(a){
  const out={};
  for(const k of ['movers','weekly']){
    const v=a&&a[k];
    const text=String(v&&v.text||'').trim();
    if(text) out[k]={ name:String(v.name||'').slice(0,80), text:text.slice(0,16000) };
  }
  return out;
}
/* `check` marks the first push of a page load, which is nearly always what is
   already here: it is compared first and written only when different. A push that
   follows a change is written without asking, because KV can answer with the
   value from a minute ago. */
async function tdPutChanged(env, key, next, check){
  if(check===true){
    const {updatedAt,...was}=(await kvGet(env,key))||{};
    if(JSON.stringify(was)===JSON.stringify(next)) return;
  }
  await kvPut(env,key,{...next,updatedAt:Date.now()});
}
async function setAnalysisConfig(env, p){
  const off=tdOff(p&&p.off);
  const text=String(p&&p.text||'').trim(); if(!text&&!off.includes('daily')) return false;
  const searches=Array.isArray(p&&p.searches)
    ? p.searches.map(s=>String(s||'').slice(0,500)).filter(Boolean).slice(0,20) : [];
  /* Same undefined-vs-'' distinction as on read: a front-end old enough not to send
     aiUrl must not be recorded as having chosen "None". */
  const aiUrl=(p&&p.aiUrl!==undefined&&p.aiUrl!==null)?tdAiUrl(p.aiUrl):undefined;
  await tdPutChanged(env,'td_analysis_prompt',{ name:String(p&&p.name||'Prompt').slice(0,80), text:text.slice(0,16000), searches,
    aiUrl, orcaUnits:tdUnits(p&&p.orcaUnits), magiUnits:tdUnits(p&&p.magiUnits), newsSearches:!(p&&p.newsSearches===false), auto:tdAutoPrompts(p&&p.auto), off },p.check);
  return true;
}

/* Daily Reminder — the TradeHub Playbook page the trader must acknowledge before
   the morning workspace opens. TradeHub authors it as HTML and pushes a Markdown
   copy here; Trading Auto Launch GETs /daily-reminder and blocks the launch on a
   Confirm click. Kept in a slot of its own so it can never be clobbered by the
   analysis writer above. */
async function getDailyReminder(env){
  const r=await kvGet(env,'td_daily_reminder');
  if(r&&r.markdown&&String(r.markdown).trim())
    return { title:r.title||'Daily Reminder', markdown:String(r.markdown), updatedAt:r.updatedAt||null };
  return null;
}
async function setDailyReminder(env, p){
  const markdown=String(p&&p.markdown||'').trim(); if(!markdown) return false;
  await tdPutChanged(env,'td_daily_reminder',{
    title:String(p&&p.title||'Daily Reminder').slice(0,120),
    markdown:markdown.slice(0,20000),
  },p.check);
  return true;
}

/* ════════════════════════ /calendar (Catalysts) ════════════════════════ */
async function calendarHandler(url, env, request){
  const days=Math.min(30,Math.max(1,parseInt(url.searchParams.get('days')||'10',10)));
  const tickers=(url.searchParams.get('tickers')||'').split(',').map(s=>s.trim().toUpperCase()).filter(Boolean);
  const today=new Date(); const to=new Date(today); to.setDate(to.getDate()+days+4);
  const events=authoritativeMacro(isoD(today), isoD(to));
  if(tickers.length && env.FINNHUB_KEY){
    const ec=await fhFetch(`/calendar/earnings?from=${isoD(today)}&to=${isoD(to)}`, env);
    const wl=new Set(tickers);
    for(const e of (ec?.earningsCalendar||[])){
      const sym=(e.symbol||'').toUpperCase(); if(!wl.has(sym)) continue;
      events.push({ id:'earn_'+sym+'_'+e.date, name:sym+' Earnings', date:e.date, kind:'earnings', category:'earnings', when:(e.hour==='amc'||e.hour==='bmo')?e.hour:'amc', epsEstimate:e.epsEstimate??null });
    }
  }
  const windowDays=Math.max(days,14);
  const cutoff=isoD(new Date(today.getTime()+windowDays*86400000));
  const seen=new Set();
  const out=events.filter(e=>e.date>=isoD(today)&&e.date<=cutoff&&!seen.has(e.id)&&seen.add(e.id)).sort((a,b)=>a.date.localeCompare(b.date));
  return json({events:out,generatedAt:Date.now(),degraded:false,source:'trade-dashboard'},200,request);
}

/* ════════════════════════ ROUTER ════════════════════════ */
async function handle(request, env, ctx){
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'')||'/';
  const method=request.method;
  if(method==='OPTIONS') return new Response(null,{status:204,headers:cors(request)});

  if(path==='/'&&method==='GET')
    return json({ok:true,service:'trade-dashboard',version:VERSION},200,request);

  // App Check gate. The watchlist is a personal position list and the calendar
  // is derived from it. /analysis-config is deliberately NOT gated: the Vault
  // browser extension reads it and cannot hold a credential (public repo, and
  // extensions get no App Check token) - it returns a prompt template, not
  // personal data, so that is the accepted line.
  // POST /daily-reminder rewrites the text Trading Auto Launch makes Tony confirm
  // every morning, so only TradeHub (App Check) may write it. GET stays open:
  // launch.py reads it and holds no App Check token.
  // POST /analysis-config is gated the same way (2026-11-03): its aiUrl is what
  // the 6 AM launcher hands straight to the browser, so an open write let anyone
  // point the morning at any site. Only TradeHub writes it; the GET stays open.
  if (path === '/watchlist' || path === '/calendar' || ((path === '/daily-reminder' || path === '/analysis-config') && method === 'POST')) {
    const denied = await requireAppCheck(request, cors(request));
    if (denied) return denied;
  }

  if(path==='/calendar'&&method==='GET')
    return await calendarHandler(url,env,request);

  // Universal watchlist — front-end pushes TB_WL here so /calendar uses the exact
  // Control-tab list. Stored in KV; read by currentWatchlist().
  if(path==='/watchlist'&&method==='POST'){
    const body=await request.json().catch(()=>({}));
    if(!Array.isArray(body.tickers)) return json({ok:false,error:'tickers must be an array'},400,request);
    const tickers=body.tickers.map(t=>String(t||'').trim().toUpperCase()).filter(Boolean).slice(0,80);
    await env.TD_KV.put('wl:current',JSON.stringify(tickers));
    return json({ok:true,count:tickers.length},200,request);
  }
  if(path==='/watchlist'&&method==='GET'){
    const wl=await currentWatchlist(env);
    return json({ok:true,tickers:wl,count:wl.length},200,request);
  }

  // Analysis-tab config — the front-end pushes the Analysis selection (prompt +
  // search list) here; the Trading Auto Launch GETs it to send that exact
  // prompt (auto-submitted) and open each configured search.
  if(path==='/analysis-config'&&method==='POST'){
    const body=await request.json().catch(()=>({}));
    const ok=await setAnalysisConfig(env, body);
    if(!ok) return json({ok:false,error:'prompt text required'},400,request);
    const p=await getAnalysisConfig(env);
    return json({ok:true,name:p.name,preview:p.text.slice(0,160),searches:p.searches.length},200,request);
  }
  if(path==='/analysis-config'&&method==='GET'){
    const p=await getAnalysisConfig(env);
    if(!p) return json({ok:false,error:'no analysis config set'},404,request);
    return json({ok:true,name:p.name,text:p.text,searches:p.searches,aiUrl:p.aiUrl,orcaUnits:p.orcaUnits,magiUnits:p.magiUnits,newsSearches:p.newsSearches,auto:p.auto,off:p.off},200,request);
  }

  // Daily Reminder — TradeHub (Playbook → Daily Reminder) pushes the page here;
  // Trading Auto Launch GETs it and won't open the trading workspace until it's
  // acknowledged.
  if(path==='/daily-reminder'&&method==='POST'){
    const body=await request.json().catch(()=>({}));
    const ok=await setDailyReminder(env, body);
    if(!ok) return json({ok:false,error:'markdown required'},400,request);
    const p=await getDailyReminder(env);
    return json({ok:true,title:p.title,chars:p.markdown.length,updatedAt:p.updatedAt},200,request);
  }
  if(path==='/daily-reminder'&&method==='GET'){
    const p=await getDailyReminder(env);
    if(!p) return json({ok:false,error:'no daily reminder set'},404,request);
    return json({ok:true,title:p.title,markdown:p.markdown,updatedAt:p.updatedAt},200,request);
  }

  // legacy prompts CRUD kept so old cached front-ends don't 404
  if(path==='/prompts'&&method==='GET') return json({ok:true,prompts:[],activeId:null,note:'retired'},200,request);
  if(path==='/prompts'&&method==='POST') return json({ok:true,prompts:[],activeId:null},200,request);
  if(/^\/prompts\/.+$/.test(path)&&method==='DELETE') return json({ok:true},200,request);

  return json({ok:false,error:`Not found: ${method} ${path}`},404,request);
}

export default {
  async fetch(request, env, ctx){
    try{ return await handle(request,env,ctx); }
    catch(e){ console.error('[trade-dashboard] unhandled',e); return json({ok:false,error:'Internal error'},500,request); }
  },
};
