/* ============================================================================
 * studyos-api — YouTube search for StudyOS's note videos
 * ============================================================================
 * GET /yt/search?q=<query>  ->  { ok, videos: [{ id, title, channel, seconds,
 * views, published, snippet }] }
 *
 * Reads YouTube's public results page (its embedded ytInitialData), so there
 * is no API key and no quota. Each query is cached at the edge for 7 days
 * (Cache API: free, no KV writes), so re-finding videos for a note costs
 * nothing. Shorts, live streams and premieres are dropped: they are not
 * lessons.
 * ------------------------------------------------------------------------- */

const CACHE_SECONDS = 7 * 24 * 3600;
const MAX_QUERY = 160;
const MAX_RESULTS = 10;

const text = (t) => !t ? '' : (t.simpleText != null ? String(t.simpleText)
  : Array.isArray(t.runs) ? t.runs.map((r) => r.text || '').join('') : '');

/** "1:02:03" -> 3723; '' -> 0 */
export function toSeconds(s) {
  const parts = String(s || '').split(':').map(Number);
  if (!parts.length || parts.some((n) => !isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

/** "1,917 views" -> 1917; "No views" -> 0 */
export function toViews(s) {
  const n = String(s || '').replace(/[^0-9]/g, '');
  return n ? Number(n) : 0;
}

/** The video results in a YouTube results page, best-first as YouTube ranks them. */
export function parseResults(html, max = MAX_RESULTS) {
  const src = String(html || '');
  const mark = src.indexOf('ytInitialData = ');
  if (mark < 0) return [];
  const start = src.indexOf('{', mark);
  const end = src.indexOf(';</script>', start);
  if (start < 0 || end < 0) return [];
  let data;
  try { data = JSON.parse(src.slice(start, end)); } catch { return []; }

  const found = [];
  (function walk(o) {
    if (!o || typeof o !== 'object' || found.length >= 60) return;
    if (o.videoRenderer) { found.push(o.videoRenderer); return; }
    for (const k in o) walk(o[k]);
  })(data);

  const out = [], seen = new Set();
  for (const v of found) {
    const id = String(v.videoId || '');
    if (!/^[A-Za-z0-9_-]{11}$/.test(id) || seen.has(id)) continue;
    const url = (((v.navigationEndpoint || {}).commandMetadata || {}).webCommandMetadata || {}).url || '';
    if (/^\/shorts\//.test(url)) continue;
    const seconds = toSeconds(text(v.lengthText));
    if (!seconds) continue;                                   // live or upcoming
    const live = (v.badges || []).some((b) => /live/i.test(String((b.metadataBadgeRenderer || {}).label || '')));
    if (live) continue;
    seen.add(id);
    out.push({
      id,
      title: text(v.title).slice(0, 200),
      channel: text(v.ownerText || v.longBylineText).slice(0, 100),
      seconds,
      views: toViews(text(v.viewCountText)),
      published: text(v.publishedTimeText).slice(0, 40),
      snippet: ((v.detailedMetadataSnippets || [])[0] ? text(v.detailedMetadataSnippets[0].snippetText) : '').slice(0, 240),
    });
    if (out.length >= max) break;
  }
  return out;
}

/** Search YouTube for `q` (cached 7 days). Resolves { videos } or throws. */
export async function searchYouTube(q, ctx) {
  const query = String(q || '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
  if (!query) throw new Error('empty query');
  const cacheKey = new Request('https://studyos-api.cache/yt?q=' + encodeURIComponent(query.toLowerCase()));
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();

  // sp=EgIQAQ%3D%3D: videos only (no channels or playlists).
  const r = await fetch('https://www.youtube.com/results?hl=en&gl=US&sp=EgIQAQ%253D%253D&search_query=' + encodeURIComponent(query), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
      Cookie: 'CONSENT=YES+1',
    },
  });
  if (!r.ok) throw new Error('youtube ' + r.status);
  const body = { videos: parseResults(await r.text()) };
  if (body.videos.length) {
    const put = cache.put(cacheKey, new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=' + CACHE_SECONDS },
    }));
    if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
  }
  return body;
}
