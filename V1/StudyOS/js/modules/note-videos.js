/* ============================================================================
 * StudyOS — YouTube videos for a note (the run, no UI)
 * ============================================================================
 * After a note is generated (or when she asks, on any note):
 *
 *   note text ──AI──> key concepts + a search query each
 *             ──studyos-api /yt/search──> YouTube results per concept
 *             ──AI──> the ones that really teach that concept (0-2 each)
 *
 * Two short asks to the main AI pick (not the notes model), no files. The
 * searches are edge-cached by the worker for 7 days. The result is kept on
 * the note itself (Notebook page `host.videos`), so it syncs with the note and
 * goes when the note goes; nothing is searched again unless she asks.
 * ------------------------------------------------------------------------- */

import * as ai from './ai.js';

const MAX_NOTE_CHARS = 24000;
const MAX_CONCEPTS = 6;
const PER_CONCEPT = 2;
const MIN_SECONDS = 120;          // under 2 minutes is a teaser, not a lesson
const MAX_SECONDS = 2 * 3600;

let _search = null;               // tests: setSearch(fn)
export function setSearch(fn) { _search = fn || null; }

function apiBase() {
  const c = window.STUDYOS_CONFIG || {};
  return String(((c.cloudflare || {}).apiWorker || {}).baseUrl || '').replace(/\/+$/, '');
}

async function search(q) {
  if (_search) return _search(q);
  const base = apiBase();
  if (!base) throw new Error('The StudyOS worker is not set up.');
  const r = await fetch(`${base}/yt/search?q=${encodeURIComponent(q)}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.error || `Video search failed (${r.status}).`);
  return Array.isArray(j.videos) ? j.videos : [];
}

export const fmtDuration = (s) => {
  s = Math.max(0, Math.round(Number(s) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
};

// ── Ask 1: the key concepts ───────────────────────────────────────────────
const CONCEPTS_SCHEMA = { type: 'object', additionalProperties: false, required: ['concepts'],
  properties: { concepts: { type: 'array', items: { type: 'object', additionalProperties: false,
    required: ['concept', 'query'], properties: { concept: { type: 'string' }, query: { type: 'string' } } } } } };

export function conceptsPrompt(noteText, context) {
  return `These are a student's study notes${context ? ` for the course "${context}"` : ''}. Pick the ${MAX_CONCEPTS - 2} to ${MAX_CONCEPTS} key concepts a student most needs to understand, the ones a good video lesson would help with. Skip trivia, definitions of everyday words and administrative content.

<notes>
${String(noteText || '').slice(0, MAX_NOTE_CHARS)}
</notes>

For each concept give:
- concept: a short name for it (2-6 words), as a heading.
- query: a precise YouTube search query that finds an explanation of exactly this concept in this subject (include the subject so results are not about something else with the same name; add "explained" or "lecture" where it helps).

Reply with ONE JSON object and nothing else:
{"concepts": [{"concept": "...", "query": "..."}]}`;
}

export function validConcepts(o) {
  const seen = new Set();
  const list = (o && Array.isArray(o.concepts) ? o.concepts : [])
    .filter((c) => c && typeof c.concept === 'string' && c.concept.trim() && typeof c.query === 'string' && c.query.trim())
    .map((c) => ({ concept: c.concept.trim().slice(0, 80), query: c.query.trim().slice(0, 150) }))
    .filter((c) => { const k = c.concept.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, MAX_CONCEPTS);
  return list.length ? { value: { concepts: list } } : { error: 'no concepts in the answer' };
}

// ── Ask 2: the videos worth watching ──────────────────────────────────────
const PICKS_SCHEMA = { type: 'object', additionalProperties: false, required: ['picks'],
  properties: { picks: { type: 'array', items: { type: 'object', additionalProperties: false,
    required: ['concept', 'ids'], properties: { concept: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } } } } } };

const fmtViews = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M views` : n >= 1e3 ? `${Math.round(n / 1e3)}K views` : `${n || 0} views`;

export function picksPrompt(groups, context) {
  const blocks = groups.map((g) => `## ${g.concept}\n` + g.candidates.map((v) =>
    `- id: ${v.id} | "${v.title}" | ${v.channel} | ${fmtDuration(v.seconds)} | ${fmtViews(v.views)} | ${v.published || ''}${v.snippet ? ` | ${v.snippet}` : ''}`).join('\n')).join('\n\n');
  return `A student${context ? ` in "${context}"` : ''} wants a short list of YouTube videos that teach each concept below. For each concept, these are YouTube's search results.

${blocks}

For each concept choose at most ${PER_CONCEPT} videos, best first, that:
- explain exactly that concept in this subject (not a different topic with the same name),
- are real teaching: a lecture, tutorial or clear explainer from a credible channel,
- are in English and not clickbait, a reaction, a compilation, an ad, a course trailer or a live stream.
Choose none for a concept when no result qualifies. Use only the ids given.

Reply with ONE JSON object and nothing else:
{"picks": [{"concept": "...", "ids": ["..."]}]}`;
}

/** The AI's picks, kept only where they name a real candidate of that concept. */
export function applyPicks(groups, data) {
  const byName = new Map((data && Array.isArray(data.picks) ? data.picks : [])
    .filter((p) => p && typeof p.concept === 'string')
    .map((p) => [p.concept.trim().toLowerCase(), Array.isArray(p.ids) ? p.ids.map(String) : []]));
  const used = new Set();
  return groups.map((g, i) => {
    const ids = byName.get(g.concept.toLowerCase()) || ((data && data.picks && data.picks[i] && data.picks[i].ids) || []);
    const videos = [];
    for (const id of ids) {
      const v = g.candidates.find((c) => c.id === id);
      if (!v || used.has(v.id) || videos.length >= PER_CONCEPT) continue;
      used.add(v.id);
      videos.push({ id: v.id, title: v.title, channel: v.channel, seconds: v.seconds });
    }
    return { concept: g.concept, videos };
  }).filter((g) => g.videos.length);
}

const usable = (v) => v && v.id && v.seconds >= MIN_SECONDS && v.seconds <= MAX_SECONDS;

/**
 * Videos for one note.
 * @param {object} o  { text, context, key, onStatus(text) }
 * @returns {Promise<{ at:number, concepts:Array<{concept, videos:Array<{id,title,channel,seconds}>}> }>}
 */
export async function findVideos(o) {
  const say = (t) => { try { o.onStatus && o.onStatus(t); } catch (e) {} };
  const text = String(o.text || '').trim();
  if (text.length < 40) throw new Error('This note is too short to find videos for.');

  say('Finding the key concepts…');
  const { data: c } = await ai.generateJSON({
    system: 'You pick the key concepts of study notes, for finding video lessons. You answer with JSON only.',
    prompt: conceptsPrompt(text, o.context), schema: CONCEPTS_SCHEMA, validate: validConcepts,
    maxTokens: 1500, key: o.key ? `videos:${o.key}:concepts` : '', pdf: null, docText: '',
  });

  say('Searching YouTube…');
  const groups = (await Promise.all(c.concepts.map(async (x) => {
    try { return { concept: x.concept, candidates: (await search(x.query)).filter(usable).slice(0, 6) }; }
    catch (e) { console.warn('[StudyOS] video search failed for', x.query, e); return { concept: x.concept, candidates: [], failed: true }; }
  })));
  const live = groups.filter((g) => g.candidates.length);
  if (!live.length) {
    throw new Error(groups.every((g) => g.failed) ? 'YouTube could not be searched right now. Try again later.' : 'No videos came up for this note’s concepts.');
  }

  say('Choosing the best videos…');
  const { data: p } = await ai.generateJSON({
    system: 'You choose high-quality educational videos and reject anything off-topic. You answer with JSON only.',
    prompt: picksPrompt(live, o.context), schema: PICKS_SCHEMA, maxTokens: 1500,
    key: o.key ? `videos:${o.key}:picks` : '', pdf: null, docText: '',
  });
  const concepts = applyPicks(live, p);
  if (!concepts.length) throw new Error('None of the videos found were a good match for this note.');
  return { at: Date.now(), concepts };
}

export default { findVideos, setSearch, fmtDuration, conceptsPrompt, picksPrompt, validConcepts, applyPicks };
