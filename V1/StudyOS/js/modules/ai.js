/* ============================================================================
 * StudyOS — AI providers
 * ============================================================================
 * Two calls for the rest of the app:
 *   generateJSON({ system, prompt, pdf, schema, validate })  a JSON answer;
 *     parsing, validation and the single repair ask are
 *     the SAME code for every provider.
 *   generateText({ prompt, pdfs })  a Markdown answer from one or more PDFs
 *     (notes from a module's documents).
 * Whichever provider Veda picked in AI settings answers them.
 *
 *   bridge     Claude Paid through the local browser bridge (tools/sos-browser,
 *              mode 'ask'). No API key; spends the subscription.
 *   anthropic  The Claude API with her own key, via the official SDK
 *              (vendored — StudyOS has no bundler).
 *   openai     Any OpenAI-compatible endpoint: OpenAI, OpenRouter, Groq, …
 *              — the base URL is editable.
 *   gemini     Google's Gemini API.
 *
 * ── WHERE KEYS LIVE ───────────────────────────────────────────────────────
 * localStorage on THIS device only (studyos_ai_v1). Never in the synced
 * StudyOS document, never in Firestore, never sent to the bridge. A key in
 * the synced doc would reach every device and every backup of it.
 * ------------------------------------------------------------------------- */

import * as pipeline from './pipeline.js';

const KEY = 'studyos_ai_v1';

export const PROVIDERS = {
  bridge:    { label: 'Claude Paid (local bridge)', needsKey: false },
  anthropic: { label: 'Anthropic API', needsKey: true, defaultModel: 'claude-opus-5-5' },
  openai:    { label: 'OpenAI-compatible', needsKey: true, defaultModel: '',
               defaultBase: 'https://api.openai.com/v1' },
  gemini:    { label: 'Google Gemini', needsKey: true, defaultModel: '' },
  // Her own router (Downloads/ORCA). OpenAI-shaped, but its models take text
  // only, so the PDF goes as extracted text.
  orca:      { label: 'ORCA', needsKey: true, defaultModel: '',
               defaultBase: 'https://orca.vedapatel05.workers.dev/v1' },
};

/* Short names for the chat sites ORCA drives, matched against the `model` a
 * reply names (the site's provider_model_id, e.g. "deepseek-web") — used when
 * the detected list (settings.orcaModels) does not name it. */
export const ORCA_MODELS = {
  claude:     { label: 'Claude',     served: /claude/i },
  chatgpt:    { label: 'ChatGPT',    served: /gpt|chatgpt|openai|o\d/i },
  deepseek:   { label: 'DeepSeek',   served: /deepseek/i },
  gemini:     { label: 'Gemini',     served: /gemini/i },
  perplexity: { label: 'Perplexity', served: /perplexity|sonar/i },
};

/** "deepseek-web" → "DeepSeek (browser)" from the detected list, else a
 *  short site name, else the id as ORCA gave it. */
export function servedName(model) {
  const m = String(model || '');
  // ORCA's cloud answer names itself: "GPT-OSS (cloud)".
  if (/ \(cloud\)$/.test(m)) return m;
  // ORCA names a picked model's reply by its backend key ("claude/free"), an
  // auto-routed one by the site's id ("claude-web"): either finds the row.
  const known = (settings().orcaModels.list || []).find((x) => m && (x.backend_key === m || x.provider_model_id === m));
  if (known) return known.display_name;
  const hit = Object.values(ORCA_MODELS).find((x) => x.served.test(m));
  return hit ? hit.label : m;
}

// Base64 inflates by a third, and the Claude API caps a request at 32 MB.
const MAX_PDF_BYTES = 24 * 1024 * 1024;

export class AIError extends Error {
  constructor(message, { kind = 'ai', retryable = false } = {}) {
    super(message);
    this.kind = kind;
    this.retryable = retryable;
  }
}

// ── Settings ─────────────────────────────────────────────────────────────
function defaults() {
  return {
    provider: pipeline.enabled() && pipeline.isLocalBridge() ? 'bridge' : 'anthropic',
    keys: { anthropic: '', openai: '', gemini: '', orca: '' },
    models: { anthropic: PROVIDERS.anthropic.defaultModel, openai: '', gemini: '', orca: '' },
    baseUrl: { openai: PROVIDERS.openai.defaultBase, orca: PROVIDERS.orca.defaultBase },
    // ORCA, one key (keys.orca): orcaPick is 'auto' (ORCA picks) or a model
    // key from ORCA's own list ("deepseek/free"), sent as the request's
    // `model`. orcaModels: that list as last detected (not secret).
    // orcaBusy: 'wait' for a busy pick, or 'auto' = let ORCA pick instead.
    orcaPick: 'auto',
    orcaModels: { list: [], detectedAt: 0 },
    orcaBusy: 'wait',
    // The ORCA model that writes notes: '' = Claude in the browser when ORCA
    // lists it (see notesPick), a backend key otherwise.
    notesPick: '',
  };
}

export function settings() {
  const d = defaults();
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!s || typeof s !== 'object') return d;
    return {
      provider: PROVIDERS[s.provider] ? s.provider : d.provider,
      keys: { ...d.keys, ...(s.keys || {}) },
      models: { ...d.models, ...(s.models || {}) },
      baseUrl: { ...d.baseUrl, ...(s.baseUrl || {}) },
      orcaPick: typeof s.orcaPick === 'string' && s.orcaPick.trim() ? s.orcaPick.trim() : d.orcaPick,
      orcaModels: s.orcaModels && Array.isArray(s.orcaModels.list) ? s.orcaModels : d.orcaModels,
      orcaBusy: s.orcaBusy === 'auto' ? 'auto' : 'wait',
      notesPick: typeof s.notesPick === 'string' ? s.notesPick.trim() : d.notesPick,
    };
  } catch (e) { return d; }
}

/** ORCA's Claude-in-the-browser row from the detected list, or null. */
export function claudeBrowserRow(list = settings().orcaModels.list) {
  return (list || []).find((m) => m.browser && /claude/i.test(m.provider_model_id + ' ' + m.backend_key)) || null;
}

/** The ORCA model notes go to: her notes pick, else Claude in the browser,
 *  else her general pick. */
export function notesPick(s = settings()) {
  if (s.notesPick) return s.notesPick;
  const row = claudeBrowserRow(s.orcaModels.list);
  return row ? row.backend_key : s.orcaPick;
}

/** `active()` with a different ORCA pick for one call (notes use their own). */
function withPick(a, pick) {
  if (a.id !== 'orca' || !pick || pick === a.pick) return a;
  const s = settings();
  const row = (s.orcaModels.list || []).find((x) => x.backend_key === pick);
  return { ...a, pick,
    model: pick === 'auto' ? 'Auto' : (row && row.display_name) || pick,
    pickServes: (row && row.provider_model_id) || '',
    busyToAuto: pick !== 'auto' && s.orcaBusy === 'auto' };
}

/** A spec's PDFs: `pdfs` (several), or the single `pdf`. */
const pdfsOf = (spec) => (Array.isArray(spec.pdfs) ? spec.pdfs : spec.pdf ? [spec.pdf] : []).filter((p) => p && p.b64);

/**
 * Save, then READ BACK. The A1 origin's localStorage has been measured full
 * on Veda's Brave, where setItem throws or silently keeps the old value — a
 * key that "saved" and then vanished would surface later as a baffling 401.
 * Returns { ok, error }.
 */
export function saveSettings(next) {
  const clean = { ...settings(), ...next };
  const raw = JSON.stringify(clean);
  try {
    localStorage.setItem(KEY, raw);
    if (localStorage.getItem(KEY) !== raw) return { ok: false, error: 'the browser did not keep it' };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: /quota/i.test(String(e && e.name) + String(e && e.message))
      ? 'this browser’s storage for the site is full' : String((e && e.message) || e) };
  }
}

/** The active provider, model and key — or why it cannot run. */
export function active() {
  const s = settings();
  const id = s.provider;
  if (id === 'orca') {
    const pick = s.orcaPick;
    const picked = pick !== 'auto';
    const row = picked ? (s.orcaModels.list || []).find((x) => x.backend_key === pick) : null;
    const key = s.keys.orca || '';
    return {
      id, label: PROVIDERS.orca.label, pick, key,
      model: picked ? (row && row.display_name) || pick : 'Auto',
      // What a reply from the pick names as its `model`, to check it was honoured.
      pickServes: (row && row.provider_model_id) || '',
      // A busy pick may be handed to whichever model is free, when she said so.
      busyToAuto: picked && s.orcaBusy === 'auto',
      baseUrl: (s.baseUrl.orca || PROVIDERS.orca.defaultBase).replace(/\/+$/, ''),
      problem: key ? '' : 'Add your ORCA key in AI settings.',
    };
  }
  const model = id === 'bridge' ? 'claude.ai' : (s.models[id] || PROVIDERS[id].defaultModel || '');
  let problem = '';
  if (id === 'bridge') {
    if (!pipeline.enabled() || !pipeline.isLocalBridge()) problem = 'The Claude Paid provider needs the local bridge switched on in config.';
  } else if (!s.keys[id]) problem = `Add your ${PROVIDERS[id].label} key in AI settings.`;
  else if (!model && id !== 'orca') problem = `Name a model for ${PROVIDERS[id].label} in AI settings.`;
  return { id, label: PROVIDERS[id].label, model, key: s.keys[id] || '',
           baseUrl: (s.baseUrl[id] || PROVIDERS[id].defaultBase || '').replace(/\/+$/, ''),
           problem };
}

// ── JSON out of an answer ─────────────────────────────────────────────────
/**
 * Pull ONE JSON object out of a model answer (port of the bridge's
 * kit.extract_json). Tries the LAST ```json fence first — a model that
 * "corrects itself" puts the good copy last — then any fence, then the first
 * balanced object in the raw text.
 */
export function extractJSON(text) {
  if (!text || !String(text).trim()) throw new AIError('empty answer', { kind: 'bad_json' });
  const src = String(text);
  const fences = [...src.matchAll(/```([\w-]*)[^\n]*\n([\s\S]*?)```/g)];
  const cands = [
    ...fences.filter(f => f[1].toLowerCase() === 'json').reverse().map(f => f[2]),
    ...fences.filter(f => f[1].toLowerCase() !== 'json').reverse().map(f => f[2]),
  ];
  const bal = balancedObject(src);
  if (bal) cands.push(bal);
  cands.push(src);

  let lastErr = 'no JSON object found';
  for (let c of cands) {
    c = c.trim().replace(/^\s*json\s*\n/i, '');
    const inner = balancedObject(c) || c;
    for (const attempt of [inner, inner.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        const v = JSON.parse(attempt);
        if (v && typeof v === 'object' && !Array.isArray(v)) return v;
        lastErr = 'JSON is not an object';
      } catch (e) { lastErr = 'invalid JSON: ' + e.message; }
    }
  }
  // Last resort: the same candidates, with the slips models make in long
  // prose mended (an unescaped quote, a raw newline, a missing comma).
  for (const c of cands) {
    const a = c.indexOf('{'), b = c.lastIndexOf('}');
    if (a < 0 || b <= a) continue;
    try {
      const v = JSON.parse(lenientJSON(c.slice(a, b + 1)));
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* keep the strict error: it names the real problem */ }
  }
  throw new AIError(lastErr, { kind: 'bad_json' });
}

/**
 * Mend almost-JSON in one pass: a `"` inside a string that is not followed by
 * `,` `:` `}` `]` (or the end) is a literal quote and is escaped; raw newlines
 * and tabs in strings are escaped; a bad escape keeps its backslash; curly
 * quotes used as delimiters become `"`; a missing comma between two values is
 * put back; trailing commas go. Valid JSON comes out unchanged.
 */
export function lenientJSON(src) {
  const s = String(src);
  let out = '', inStr = false;
  const nextSig = (i) => { while (i < s.length && /\s/.test(s[i])) i++; return i; };
  const closes = (i) => {          // does the quote at i end the string?
    const j = nextSig(i + 1);
    if (j >= s.length) return true;
    const c = s[j];
    if (c === '}' || c === ']' || c === ':' || (c === '"' && j > i + 1)) return true;   // `"x" "y"`: a comma is missing
    if (c !== ',') return false;
    const k = nextSig(j + 1);       // a comma inside prose is followed by a word
    return k >= s.length || /["{[\]}\-\d]|t(?=rue)|f(?=alse)|n(?=ull)/.test(s.slice(k, k + 5));
  };
  const lastSig = () => { const m = out.match(/(\S)\s*$/); return m ? m[1] : ''; };
  for (let i = 0; i < s.length; i++) {
    let ch = s[i];
    if (!inStr) {
      if (ch === '“' || ch === '”') ch = '"';
      if (ch === ',') {             // a trailing comma
        const j = nextSig(i + 1);
        if (s[j] === '}' || s[j] === ']') continue;
      }
      if ((ch === '"' || ch === '{' || ch === '[') && /["}\]\deul]/.test(lastSig())) out += ',';
      if (ch === '"') inStr = true;
      out += ch;
      continue;
    }
    if (ch === '\\') {
      const n = s[i + 1];
      if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) { out += s.slice(i, i + 6); i += 5; }
      else if (n && '"\\/bfnrt'.includes(n)) { out += ch + n; i++; }
      else out += '\\\\';
      continue;
    }
    if (ch === '"') {
      if (closes(i)) { inStr = false; out += ch; } else out += '\\"';
      continue;
    }
    if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch < ' ') out += ' ';
    else out += ch;
  }
  return out;
}

function balancedObject(s) {
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

const INLINE_RULE =
  'Reply with ONE fenced code block tagged json and nothing else. Write it ' +
  'inline in the chat — do NOT create an artifact, a file, or a document, and ' +
  'do not add commentary before or after the block.';

/* What a chat site behind ORCA is told about the reply. ORCA's own line for a
 * response_format says "no markdown fences" — and a chat site RENDERS an
 * unfenced reply as Markdown, which ORCA then reads back as display text:
 * \" loses its backslash (the JSON breaks), an <svg> is stripped, **bold**
 * loses its stars. Inside a code block the text is shown exactly as written,
 * on every site. So StudyOS sends no response_format and says this instead. */
const CHAT_JSON_RULE = INLINE_RULE +
  ' Do not search the web: everything you need is in this message and its attachments.';

/* A continuation's reply: the rest of a cut-off answer, not a new object. */
const CONT_RULE =
  'Reply with ONE fenced code block holding ONLY the continuation text, written ' +
  'inline in the chat — no artifact, file or canvas, nothing before or after it, ' +
  'and do not search the web.';

/** Whether an answer opens a JSON object it never closes: cut off. */
export function looksCutOff(text) {
  const s = String(text || '');
  const i = s.indexOf('{');
  return i >= 0 && !balancedObject(s.slice(i)) && s.length - i > 40;
}

/** The text of a continuation reply: its last fence's body, or the reply
 *  without the labels a site prints over a code block ("json", "Copy code"). */
export function continuationText(reply) {
  const src = String(reply || '');
  const fences = [...src.matchAll(/```[\w-]*[^\n]*\n([\s\S]*?)(?:```|$)/g)];
  if (fences.length) return fences[fences.length - 1][1];
  const lines = src.replace(/^\s+/, '').split('\n');
  let k = 0;
  while (k < Math.min(3, lines.length) && /^\s*(json|javascript|js|text|plaintext|copy|copy code|code)\s*$/i.test(lines[k])) k++;
  return lines.slice(k).join('\n');
}

/** A cut-off answer + its continuation, as one text. A model that repeats
 *  the last few characters before continuing has the overlap removed. */
export function stitch(partial, more) {
  let a = String(partial || '');
  const i = a.indexOf('{');
  if (i > 0) a = a.slice(i);
  a = a.replace(/\s+$/, '');
  let b = String(more || '').replace(/^\s*\n/, '');
  const lead = b.replace(/^\s+/, '');
  for (let k = Math.min(400, a.length, lead.length); k >= 8; k--) {
    if (a.endsWith(lead.slice(0, k))) { b = lead.slice(k); break; }
  }
  return a + b;
}

export function continuationPrompt(original, partial) {
  return `${original}

---
YOUR PREVIOUS REPLY TO THE REQUEST ABOVE WAS CUT OFF before it finished. This is everything you wrote, verbatim:
<partial>
${partial}
</partial>
Continue it from EXACTLY where it stops — the very next character onward. Do not repeat anything already written and do not start over: what you write is appended directly to the text above, to complete that one JSON object.`;
}
const MAX_CONTINUATIONS = 2;

export function repairPrompt(error, answer, schemaHint) {
  return 'The text below was meant to be a single valid JSON object but it could not be ' +
    `used (${error}). Fix it and return ONLY the corrected JSON. Keep every item; ` +
    'do not summarize, shorten or drop content.' +
    (schemaHint ? `\n\nThe required shape:\n${schemaHint}` : '') +
    `\n\n${INLINE_RULE}\n\n<broken>\n${String(answer).slice(0, 120000)}\n</broken>`;
}

// ── The one entry point ───────────────────────────────────────────────────
/**
 * @param {object} o
 * @param {string} o.system     instructions (who the model is, the rules)
 * @param {string} o.prompt     the request
 * @param {{b64:string, name:string, size?:number}} [o.pdf]  the source
 * @param {object} o.schema     JSON Schema of the answer
 * @param {(v:object)=>{value?:object, error?:string}} [o.validate]
 * @param {number} [o.maxTokens]
 * @param {string} [o.key]      stable id of this step (bridge cache + resume)
 * @param {string} [o.fileId]
 * @param {string} [o.resumeJobId]  a bridge job already running this step
 * @param {(id:string)=>void} [o.onJob]  told the bridge job id once queued
 * @returns {Promise<{ data:object, provider:string, model:string }>}
 */
const MIN_REPAIRABLE = 50;

export async function generateJSON(o) {
  const a = active();
  if (a.problem) throw new AIError(a.problem, { kind: 'setup' });
  if (o.pdf && o.pdf.size > MAX_PDF_BYTES) {
    throw new AIError('This PDF is over 24 MB — too large to send to a model in one piece.', { kind: 'too_large' });
  }

  // An adapter answers with its text, or { text, servedBy } when it knows
  // which model wrote it (ORCA names the site it routed to).
  let servedBy = '';
  const call = async (spec) => {
    const r = await ADAPTERS[a.id](a, spec);
    if (r && typeof r === 'object') { if (r.servedBy) servedBy = r.servedBy; return r.text || ''; }
    return r || '';
  };
  const done = (data) => ({ data, provider: a.id, model: a.model, servedBy });
  const schemaHint = JSON.stringify(o.schema);
  let text = await call({ ...o, attachPdf: true });

  let firstErr;
  try { return done(checked(extractJSON(text), o.validate)); }
  catch (e) { firstErr = e; }

  // A chat site that stopped mid-answer: ask for the REST and join the two.
  // A repair cannot do this — it only has the half that was written.
  for (let n = 1; n <= MAX_CONTINUATIONS && looksCutOff(text); n++) {
    const more = await call({
      system: o.system, prompt: continuationPrompt(o.prompt, text.slice(Math.max(0, text.indexOf('{')))),
      replyRule: CONT_RULE, maxTokens: o.maxTokens,
      key: o.key ? `${o.key}:cont${n}` : '', fileId: o.fileId, attachPdf: false,
      onJob: o.onJob, onWait: o.onWait,
    });
    text = stitch(text, continuationText(more));
    try { return done(checked(extractJSON(text), o.validate)); }
    catch (e) { firstErr = e; }
  }

  // An answer with no JSON in it — empty, or a short refusal like "Sorry, I
  // can't" — has no content to repair: a repair ask could only INVENT one.
  // That is how "No malformed JSON was provided to repair, so this is a
  // placeholder…" was once saved as a lesson. Fail it as a retryable step.
  const body = String(text || '').trim();
  if (!body || (!/[{[]/.test(body) && body.length < MIN_REPAIRABLE * 4)) {
    throw new AIError(body ? `The model answered without any JSON ("${body.slice(0, 60)}"), so there was nothing to repair.`
      : 'The model sent back an empty answer, so there was nothing to repair.', { kind: 'bad_json', retryable: true });
  }

  // ONE repair ask, WITHOUT the source: the content is already there and only
  // its shape is wrong. Cheaper and far more reliable than regenerating.
  const fixed = await call({
    system: 'You repair malformed JSON. You never drop or shorten content.',
    prompt: repairPrompt(firstErr.message, text, schemaHint),
    schema: o.schema, maxTokens: o.maxTokens,
    key: o.key ? o.key + ':repair' : '', fileId: o.fileId, attachPdf: false,
    onJob: o.onJob, onWait: o.onWait,
  });
  try { return done(checked(extractJSON(fixed), o.validate)); }
  catch (e) {
    throw new AIError(`The answer was unusable even after a repair ask (${e.message}).`, { kind: 'bad_json', retryable: true });
  }
}

// ── Text out: notes from one or more PDFs ─────────────────────────────────
/* The reply format for notes. A chat site renders an unfenced reply as
 * Markdown and ORCA reads back the DISPLAYED text: headings lose their #,
 * bold its stars, tables their pipes. Inside a code block the text is shown
 * exactly as written, so the notes come back as Markdown. Four backticks, so
 * a code example inside the notes cannot close the block early. */
/* What the PDF can draw (notes-pdf-layout.js), so the notes use it. Her own
 * prompt still decides what the notes cover. */
const NOTES_STYLE =
  'StudyOS turns your Markdown into a designed study-guide PDF by itself, so never mention PDFs, files, ' +
  'Markdown or the format, and do not write a table of contents (StudyOS builds one). Make it a pleasure ' +
  'to study from, using what the PDF draws well:\n' +
  '- # Title once, then one ## section per topic, numbered ("## 1. Base case"), ### for parts inside.\n' +
  '- Callouts as quote blocks that start with a tag line: "> [!KEY]" for key takeaways (end each section ' +
  'with one), "> [!TIP]", "> [!WARNING]" for common mistakes, "> [!EXAMPLE]" for a worked example, ' +
  '"> [!NOTE]"; every line of the callout starts with ">".\n' +
  '- Diagrams in ```mermaid blocks (flowchart, sequenceDiagram, classDiagram, stateDiagram) wherever a ' +
  'process, flow, call sequence, hierarchy or tree is easier to see than to read; keep labels short and ' +
  'plain (no HTML, no quotes or brackets inside labels). Use a plain ``` block for code and for layouts ' +
  'Mermaid cannot show (memory, stacks, tables of pointers).\n' +
  '- Tables for comparisons and step-by-step traces, one row per line.\n' +
  '- Short paragraphs, **bold** for the terms to remember, concrete worked examples with real values.';

/* The fence alone: any Markdown answer that must survive a chat site (the
 * notes below, Assignment prep's brief and draft check). */
export const FENCE_RULE =
  'Write the complete answer inline in the chat — do NOT create an artifact, a file, a canvas or a ' +
  'document. Put ALL of it inside ONE fenced code block opened with ````markdown (four backticks) ' +
  'and closed with ```` , so the Markdown arrives exactly as written. Nothing before or after the ' +
  'block. Do not search the web: everything you need is in this message and its attachments.';

export const NOTES_RULE = FENCE_RULE + '\n\n' + NOTES_STYLE;

const CODE_LABEL = /^\s*(markdown|md|text|plaintext|copy|copy code|code)\s*$/i;

/**
 * The notes out of a reply. With the fences visible (an API's raw text): the
 * body of the outer block. Read from a chat site's display (ORCA): the fences
 * are gone and the code block's label ("markdown", "Copy") sits on its own
 * line around the text, so those lines are dropped.
 */
export function notesFromReply(reply) {
  const src = String(reply || '').replace(/\r\n/g, '\n');
  const open = /^(`{3,}|~{3,})[ \t]*[\w-]*[ \t]*$/m.exec(src);
  // Only a fence at the top wraps the answer; one further down is a code
  // example inside unfenced notes.
  if (open && src.slice(0, open.index).trim().length < 200) {
    const fence = open[1];
    const start = open.index + open[0].length + 1;
    // The LAST closing fence of at least the same length: the outer block.
    const closeRe = new RegExp(`^${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`, 'gm');
    let end = -1, m;
    closeRe.lastIndex = start;
    while ((m = closeRe.exec(src))) end = m.index;
    const body = end >= start ? src.slice(start, end) : src.slice(start);
    if (body.trim()) return body.replace(/\s+$/, '') + '\n';
  }
  const lines = src.split('\n');
  // A continuation can end on the wrapper's closing fence with no opener: an
  // odd number of fence lines means the edge one is the wrapper's, not code.
  const FENCE = /^\s*(`{3,}|~{3,})[ \t]*[\w-]*[ \t]*$/;
  const edge = (l) => CODE_LABEL.test(l) || !l.trim();
  if (lines.filter((l) => FENCE.test(l)).length % 2) {
    let i = lines.length - 1;
    while (i >= 0 && edge(lines[i])) i--;
    if (i >= 0 && FENCE.test(lines[i])) lines.splice(i, 1);
  }
  while (lines.length && edge(lines[0])) lines.shift();
  while (lines.length && edge(lines[lines.length - 1])) lines.pop();
  return lines.length ? lines.join('\n') + '\n' : '';
}

/** A cut-off text + its continuation, with any repeated overlap removed. */
export function joinCut(partial, more) {
  const a = String(partial || '').replace(/\s+$/, '');
  let b = String(more || '').replace(/^\s*\n/, '');
  const lead = b.replace(/^\s+/, '');
  for (let k = Math.min(400, a.length, lead.length); k >= 8; k--) {
    if (a.endsWith(lead.slice(0, k))) { b = lead.slice(k); break; }
  }
  return a + (/^\s/.test(b) || !b ? '' : '\n') + b;
}

function textContinuationPrompt(original, partial) {
  return `${original}

---
YOUR PREVIOUS REPLY TO THE REQUEST ABOVE WAS CUT OFF before it finished. This is everything you wrote, verbatim:
<partial>
${partial}
</partial>
Continue it from EXACTLY where it stops. Do not repeat anything already written and do not start over: what you write is appended directly to the text above.`;
}

// Base64 is a third bigger than the files: 50 MB of PDFs is ~67 MB on the wire,
// well under the 100 MB a Cloudflare Worker (ORCA) accepts.
const MAX_PDFS_TOTAL_BYTES = 50 * 1024 * 1024;

/**
 * A Markdown answer from one or more PDFs, attached as files — what she used
 * to do by hand in a Claude chat. If no model free right now reads files
 * (ORCA's no_backend), asks once more with the PDFs' extracted text instead.
 *
 * @param {object} o
 * @param {string} o.prompt   the request (her notes prompt)
 * @param {Array<{b64:string,name:string,size?:number}>} o.pdfs
 * @param {string} [o.system]
 * @param {string} [o.orcaPick]  the ORCA model for this call (default: notesPick())
 * @param {(w:{until:number, why:string}|null)=>void} [o.onWait]  ORCA is busy
 * @param {string} [o.key]  a stable id (the bridge's cache)
 * @param {string} [o.replyRule]  the reply format (default: NOTES_RULE, the notes PDF's)
 * @returns {Promise<{ text:string, provider:string, model:string, servedBy:string, textOnly:boolean }>}
 */
export async function generateText(o) {
  const base = active();
  if (base.problem) throw new AIError(base.problem, { kind: 'setup' });
  const a = withPick(base, o.orcaPick || (base.id === 'orca' ? notesPick() : ''));
  const pdfs = (o.pdfs || []).filter((p) => p && p.b64);
  const big = pdfs.find((p) => (p.size || 0) > MAX_PDF_BYTES);
  if (big) throw new AIError(`${big.name || 'A PDF'} is over 24 MB — too large to send to a model.`, { kind: 'too_large' });
  if (pdfs.reduce((n, p) => n + (p.size || 0), 0) > MAX_PDFS_TOTAL_BYTES) {
    throw new AIError('These PDFs are over 50 MB together — pick fewer at a time.', { kind: 'too_large' });
  }
  if (a.id === 'bridge' && pdfs.length > 1) {
    throw new AIError('The Claude Paid bridge takes one PDF at a time — pick one, or use ORCA in AI settings.', { kind: 'setup' });
  }

  let servedBy = '';
  const call = async (spec) => {
    const r = await ADAPTERS[a.id](a, spec);
    if (r && typeof r === 'object') { if (r.servedBy) servedBy = r.servedBy; return { text: r.text || '', cut: !!r.cut }; }
    return { text: r || '', cut: false };
  };
  const spec = {
    system: o.system || '', prompt: o.prompt, pdfs, attachPdf: true, attachFile: true,
    docText: '',                    // the files themselves, no extracted copy
    replyRule: o.replyRule || NOTES_RULE, keepCut: true, maxTokens: o.maxTokens,
    key: o.key || '', fileId: o.fileId || '', onWait: o.onWait,
  };

  let textOnly = false, r;
  try { r = await call(spec); }
  catch (e) {
    if (!(e && e.kind === 'no_backend')) throw e;
    textOnly = true;
    r = await call({ ...spec, attachFile: false, docText: undefined });
  }
  let text = notesFromReply(r.text);
  for (let n = 1; n <= MAX_CONTINUATIONS && r.cut; n++) {
    r = await call({ ...spec, attachFile: !textOnly, docText: textOnly ? undefined : '',
      prompt: textContinuationPrompt(o.prompt, text), key: spec.key ? `${spec.key}:cont${n}` : '' });
    text = joinCut(text, notesFromReply(r.text));
  }
  if (!text.trim()) throw new AIError('The model sent back an empty answer.', { kind: 'empty', retryable: true });
  return { text, provider: a.id, model: a.model, servedBy, textOnly };
}

function checked(obj, validate) {
  if (!validate) return obj;
  const r = validate(obj) || {};
  if (r.error) throw new AIError(r.error, { kind: 'invalid' });
  return r.value || obj;
}

/** One tiny request, to prove the key and model work. */
export async function testConnection() {
  const a = active();
  if (a.problem) throw new AIError(a.problem, { kind: 'setup' });
  if (a.id === 'bridge') {
    const h = await pipeline.health();
    if (!h || !h.ok) throw new AIError('The bridge did not answer.');
    if (!(h.modes || []).includes('ask')) throw new AIError('The bridge is out of date — restart it to load the "ask" mode.');
    return 'Bridge is running.';
  }
  const r = await ADAPTERS[a.id](a, {
    system: '', prompt: 'Reply with the single word OK.', maxTokens: 256, attachPdf: false, test: true,
  });
  const text = r && typeof r === 'object' ? r.text : r;
  if (a.id === 'orca') {
    const who = servedName(r && r.servedBy) || 'a model';
    if (a.pick !== 'auto' && r.servedBy && r.servedBy !== a.pick && (!a.pickServes || r.servedBy !== a.pickServes)) {
      throw new AIError(`You picked ${a.model}, but ${who} answered — this ORCA does not honour a picked model yet. Update ORCA (it updates itself within a few minutes of a push).`, { kind: 'setup' });
    }
    return `Connected — ${who} replied “${String(text).trim().slice(0, 40)}” through ORCA.`;
  }
  return `Connected — ${a.model || a.label} replied “${String(text).trim().slice(0, 40)}”.`;
}

/**
 * The models her ORCA key can reach, from ORCA's own list (GET /admin/models,
 * which takes the same orca_sk_ key): usable ones first — browser chat sites
 * before API models — then the rest with why they are not usable. Saved to
 * settings.orcaModels so the picker and labels work without asking again.
 * Resolves [{ backend_key, display_name, provider_model_id, routable, why, browser }].
 */
export async function detectOrcaModels() {
  const s = settings();
  const key = s.keys.orca;
  if (!key) throw new AIError('Add your ORCA key first.', { kind: 'setup' });
  // /v1/models, not /admin/models: only /v1 lets a browser page call it (CORS).
  const base = (s.baseUrl.orca || PROVIDERS.orca.defaultBase).replace(/\/+$/, '');
  let res;
  try { res = await fetch(base + '/models', { headers: { Authorization: 'Bearer ' + key } }); }
  catch (e) {
    throw new AIError(`Could not reach ORCA at ${base} (${(e && e.message) || e}). If ORCA was just updated, give it a few minutes and try again.`,
      { kind: 'network', retryable: true });
  }
  const body = await res.json().catch(() => null);
  if (res.status === 401 || res.status === 403) throw new AIError(`ORCA rejected the key (${res.status}).`, { kind: 'auth' });
  const rows = body && (Array.isArray(body.data) ? body.data : body.models);
  if (!res.ok || !Array.isArray(rows)) {
    throw new AIError(`ORCA could not list its models (${res.status}${errorDetail(body) ? ': ' + errorDetail(body) : ''}).`, { kind: 'api' });
  }
  const list = rows.map((m) => {
    const browser = m.backend_type === 'browser';
    const why = m.routable ? '' : m.in_key_scope === false ? 'not allowed for this key (ORCA → Keys → Backends)'
      : !m.enabled ? 'switched off in ORCA'
      : browser ? 'not signed in on ORCA → Accounts' : 'no API key on ORCA → Accounts';
    return {
      backend_key: String(m.backend_key || ''),
      display_name: String(m.display_name || m.backend_key || ''),
      provider_model_id: String(m.provider_model_id || ''),
      routable: !!m.routable, why, browser,
    };
  }).filter((m) => m.backend_key)
    .sort((x, y) => (y.routable - x.routable) || (y.browser - x.browser) || x.display_name.localeCompare(y.display_name));
  const r = saveSettings({ orcaModels: { list, detectedAt: Date.now() } });
  if (!r.ok) console.warn('[ai] the ORCA model list was not saved:', r.error);
  return list;
}

// ── Adapters: (active, spec) → answer text ────────────────────────────────
const ADAPTERS = { bridge: viaBridge, anthropic: viaAnthropic, openai: viaOpenAI, gemini: viaGemini, orca: viaOpenAI };

async function viaBridge(a, spec) {
  const prompt = (spec.system ? spec.system + '\n\n' : '') + spec.prompt + '\n\n' + (spec.replyRule || INLINE_RULE);
  let job = null;

  // Re-attach to a job this step already started (the tab was closed mid-run).
  // Submitting again while it is still queued or running would start a SECOND
  // paid ask: the bridge's cache only answers for jobs that are done.
  if (spec.resumeJobId && spec.attachPdf) {
    try { job = await pipeline.getJob(spec.resumeJobId); } catch (e) { job = null; }
    if (job && job.status === 'error') job = null;
  }
  if (!job) {
    const pdf = pdfsOf(spec)[0];
    const r = await pipeline.ask({
      fileId: spec.fileId, sourceName: pdf && pdf.name,
      promptId: spec.key || 'ask', promptVersion: hash(prompt),
      prompt, fileB64: spec.attachPdf && pdf ? pdf.b64 : null,
    });
    job = r.job;
    if (spec.onJob && job && job.id) spec.onJob(job.id, !!spec.attachPdf);
  }
  job = await untilSettled(job);
  if (job.status !== 'done') throw new AIError(job.error || 'The bridge job failed.', { kind: 'bridge', retryable: true });
  return job.result || '';
}

function untilSettled(job) {
  if (job && (job.status === 'done' || job.status === 'error') && ('result' in job || job.status === 'error')) {
    return Promise.resolve(job);
  }
  return new Promise((resolve) => {
    const stop = pipeline.watchJob(job.id, (j) => {
      if (j.status === 'done' || j.status === 'error' || j.status === 'canceled') { stop && stop(); resolve(j); }
    });
  });
}

let _sdk = null;
async function anthropicSdk() {
  if (!_sdk) _sdk = import('../../vendor/anthropic-sdk-0.129.0/anthropic-sdk.mjs').then(m => m.default);
  return _sdk;
}

// Models that take adaptive thinking + effort, and the server-side refusal
// fallback. Anything else she types (an older or smaller model) gets a plain
// request rather than a 400.
const MODERN_CLAUDE = /^claude-(opus-(4-[678]|5)|sonnet-(4-6|5)|fable-5|mythos-5)/;
const FALLBACK_OK = /^claude-(opus-5|sonnet-5-5|fable-5-1)/;

async function viaAnthropic(a, spec) {
  const Anthropic = await anthropicSdk();
  const client = new Anthropic({ apiKey: a.key, dangerouslyAllowBrowser: true, maxRetries: 2 });
  const content = [];
  if (spec.attachPdf) {
    for (const pdf of pdfsOf(spec)) {
      content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.b64 },
        ...(pdf.name ? { title: pdf.name } : {}) });
    }
  }
  content.push({ type: 'text', text: spec.prompt + (spec.replyRule && !spec.schema ? '\n\n' + spec.replyRule : '') });

  const modern = MODERN_CLAUDE.test(a.model);
  const params = {
    model: a.model,
    max_tokens: spec.maxTokens || 64000,
    messages: [{ role: 'user', content }],
    ...(spec.system ? { system: spec.system } : {}),
    ...(modern ? { thinking: { type: 'adaptive' } } : {}),
    output_config: {
      ...(modern ? { effort: spec.test ? 'low' : 'high' } : {}),
      ...(spec.schema ? { format: { type: 'json_schema', schema: spec.schema } } : {}),
    },
  };
  if (!Object.keys(params.output_config).length) delete params.output_config;
  if (FALLBACK_OK.test(a.model)) {
    // A declined request is re-run on a fallback model inside the same call.
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
  }

  let msg;
  try {
    msg = await client.beta.messages.stream(params).finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new AIError('The Anthropic key was rejected.', { kind: 'auth' });
    if (e instanceof Anthropic.PermissionDeniedError) throw new AIError('This key may not use that model.', { kind: 'auth' });
    if (e instanceof Anthropic.NotFoundError) throw new AIError(`No such model: ${a.model}.`, { kind: 'setup' });
    if (e instanceof Anthropic.RateLimitError) throw new AIError('Rate limited by Anthropic — try again shortly.', { kind: 'rate', retryable: true });
    // A schema too complex for structured outputs (the v2 lesson's is large):
    // ask once more without it — the prompt states the shape, and the
    // answer is validated either way.
    if (e instanceof Anthropic.BadRequestError && spec.schema && /schema|output_config|format/i.test(e.message || '')) {
      return viaAnthropic(a, { ...spec, schema: undefined });
    }
    if (e instanceof Anthropic.BadRequestError) throw new AIError('Anthropic refused the request: ' + (e.message || ''), { kind: 'request' });
    if (e instanceof Anthropic.APIError) throw new AIError(`Anthropic error ${e.status || ''}: ${e.message}`, { kind: 'api', retryable: true });
    throw new AIError('Could not reach Anthropic: ' + ((e && e.message) || e), { kind: 'network', retryable: true });
  }
  if (msg.stop_reason === 'refusal') throw new AIError('The model declined this document.', { kind: 'refusal' });
  const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  if (msg.stop_reason === 'max_tokens' && !spec.test) {
    if (spec.keepCut) return { text, cut: true };
    throw new AIError('The answer hit the length limit before it finished.', { kind: 'too_long', retryable: true });
  }
  return text;
}

let _pdfjs = null;
async function pdfjs() {
  if (!_pdfjs) {
    _pdfjs = import('../../vendor/pdfjs-6.3.289/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdfjs-6.3.289/pdf.worker.min.mjs', import.meta.url).href;
      return m;
    });
  }
  return _pdfjs;
}

// A run of only bullet glyphs: •, ◼, □, ➢, … and the private-use code points
// Wingdings bullets extract as (or an empty string, which some fonts give).
const BULLET_ONLY = /^[\s•‣⁃■-◿☐-☒✓➢●-–·*-]*$/;

/**
 * pdf.js text items → the page's visual lines, in the order the page draws
 * them: [{ text, h, bullet }]. `h` is the font height (a slide's title is the
 * tallest line); `bullet` means the line opened with a bullet glyph.
 *
 * Superscripts are marked with ^: pdf.js hands "10" and "3" over as separate
 * items, the second smaller and raised, and joining them naively turns
 * "10³ and 2¹⁰" into "103 and 210" — a different number a model will then
 * teach as fact.
 */
export function linesFromItems(items) {
  const lines = [];
  let line = null, brk = true;
  for (const it of items || []) {
    const str = it && typeof it.str === 'string' ? it.str : '';
    const h = Math.abs((it && it.height) || 0);
    const y = it && it.transform ? it.transform[5] : 0;
    if (!h) {                                  // spaces and end-of-line markers
      if (line && str) { line.text += str; if (/\s/.test(str)) line.sup = false; }
      if (it && it.hasEOL) brk = true;
      continue;
    }
    if (line && !brk && Math.abs(y - line.y) <= line.h * 0.6) {
      if (!line.text.trim() && BULLET_ONLY.test(line.text)) { line.text = ''; line.h = h; line.y = y; }
      if (line.text && h < line.h * 0.8 && y - line.y > line.h * 0.15) {
        // "10" "-" "3": one exponent in two items is still ONE ^ (10^-3).
        line.text = line.sup ? line.text + str.trim() : line.text.replace(/\s+$/, '') + '^' + str.trim();
        line.sup = true;
      } else { line.text += str; line.sup = false; }
    } else {
      line = { text: BULLET_ONLY.test(str) ? '' : str, h, y, bullet: BULLET_ONLY.test(str) };
      lines.push(line);
    }
    brk = !!(it && it.hasEOL);
  }
  return lines
    .map((l) => ({ text: l.text.replace(/\s+/g, ' ').trim(), h: Math.round(l.h * 10) / 10, bullet: l.bullet }))
    .filter((l) => l.text);
}

/** A page as prompt text. The page-number line on a slide is dropped. */
export function pageText(page) {
  return (page.lines || [])
    .filter((l) => !/^\d{1,4}$/.test(l.text))
    .map((l) => (l.bullet ? '- ' : '') + l.text).join('\n');
}

function pdfBytes(b64) {
  const bin = atob(b64), data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  return data;
}

// A page is a FIGURE page when it paints a raster image of at least this many
// pixels. Measured on Chapter1-Introduction.pdf: its diagrams and photos are
// 400x200 to 1242x992; vector shapes are no signal (every slide draws a title
// bar, and bullets are paths too).
const FIGURE_MIN_PIXELS = 40000;

function hasFigure(lib, ops) {
  const O = lib.OPS;
  const paint = new Set([O.paintImageXObject, O.paintInlineImageXObject, O.paintImageMaskXObject, O.paintImageXObjectRepeat]);
  return ops.fnArray.some((f, i) => {
    if (!paint.has(f)) return false;
    const a = ops.argsArray[i] || [];
    const w = Number(a[1] || (a[0] && a[0].width) || 0), h = Number(a[2] || (a[0] && a[0].height) || 0);
    return w * h >= FIGURE_MIN_PIXELS;
  });
}

/** The pages of a base64 PDF: [{ n, lines, figure }]. `figure`: the page
 *  carries a picture (a diagram, photo, chart) that its text does not. */
export async function pdfPages(b64) {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: pdfBytes(b64) });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      let figure = false;
      try { figure = hasFigure(lib, await page.getOperatorList()); } catch (e) { figure = false; }
      pages.push({ n, lines: linesFromItems(tc.items), figure });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/**
 * Some pages of a base64 PDF as JPEG data URLs, for a model that reads text
 * only from the PDF but can look at pictures: [{ n, url }]. Rendered wide
 * enough to read a diagram's labels (1280 px), small enough to upload fast.
 */
export async function pdfPageImages(b64, pageNums, { width = 1280, quality = 0.8 } = {}) {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: pdfBytes(b64) });
  try {
    const doc = await task.promise;
    const out = [];
    for (const n of pageNums) {
      if (n < 1 || n > doc.numPages) continue;
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, width / base.width) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';                 // JPEG has no alpha: paint slides onto white
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      out.push({ n, url: canvas.toDataURL('image/jpeg', quality) });
    }
    return out;
  } finally {
    await task.destroy();
  }
}

const MAX_OCR_PAGES = 60;
const OCR_PROMPT = 'This is one page of a scanned document. Transcribe it: all text verbatim in reading order, tables as Markdown tables, '
  + 'then describe any diagram, chart or picture on it (parts, labels, arrows, values). Output only that, no preamble.';

/**
 * Pages of a scanned PDF (no selectable text) read by ORCA: each page is
 * rendered to a picture and sent to ORCA, whose Worker transcribes it with a
 * vision model for any text-only backend. Resolves the same shape as
 * pdfPages: [{ n, lines, figure }].
 */
export async function ocrPages(b64, onProgress) {
  const a = active();
  if (a.id !== 'orca') throw new AIError('Only ORCA reads scanned pages this way.', { kind: 'setup' });
  const lib = await pdfjs();
  const task = lib.getDocument({ data: pdfBytes(b64) });
  let count;
  try { count = (await task.promise).numPages; } finally { await task.destroy(); }
  if (count > MAX_OCR_PAGES) {
    throw new AIError(`This scan has ${count} pages; ORCA reads up to ${MAX_OCR_PAGES} scanned pages at a time. Split the PDF and try again.`, { kind: 'too_large' });
  }
  const pages = new Array(count);
  let done = 0, next = 0;
  const worker = async () => {
    while (next < count) {
      const n = ++next;
      const [img] = await pdfPageImages(b64, [n]);
      // ORCA's own OCR endpoint: no chat model is involved, so a busy browser
      // model or a provider's rate limit cannot stop it.
      let res;
      try {
        res = await fetch(a.baseUrl + '/ocr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + a.key },
          body: JSON.stringify({ image: img.url }),
        });
      } catch (e) {
        throw new AIError(`Could not reach ${a.baseUrl}: ${(e && e.message) || e}`, { kind: 'network', retryable: true });
      }
      const body = await res.json().catch(() => null);
      if (!res.ok) throw httpError('ORCA (reading page ' + n + ')', res.status, body, false);
      const text = String((body && body.text) || '').trim();
      pages[n - 1] = {
        n, figure: false,
        lines: text.split(/\r?\n/).map((t) => ({ text: t.replace(/\s+/g, ' ').trim(), h: 0, bullet: false })).filter((l) => l.text),
      };
      if (onProgress) onProgress(++done, count);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return pages;
}

/** The text of a base64 PDF, page by page, for models that cannot read the file. */
export async function pdfText(b64) {
  if (_pdfTextFn) return _pdfTextFn(b64);
  return (await pdfPages(b64)).map((p) => `--- page ${p.n} ---\n${pageText(p)}`).join('\n\n');
}
let _pdfTextFn = null;
/** Tests replace the reader (pdf.js runs only in a browser). */
export function setPdfText(fn) { _pdfTextFn = fn || null; }

async function viaOpenAI(a, spec) {
  let content = [];
  if (a.id === 'orca') {
    // ONE string, never content parts. ORCA's browser backends once typed only
    // "the last message whose content is a string" — a parts message was
    // skipped, the system prompt was sent as the question, and the model
    // invented a course it had never seen. A string reaches every backend.
    const pdfs = pdfsOf(spec);
    const docs = [];
    if (spec.attachPdf && pdfs.length) {
      // docText: the caller passes exactly the text to send ('' = none, the
      // files go on their own).
      if (typeof spec.docText === 'string') {
        if (spec.docText.trim()) docs.push({ name: pdfs[0].name, text: spec.docText.trim() });
      } else {
        for (const pdf of pdfs) {
          let text;
          try { text = (await pdfText(pdf.b64)).trim(); }
          catch (e) { throw new AIError(`Could not read the text of ${pdf.name || 'this PDF'}: ` + ((e && e.message) || e), { kind: 'bad_input' }); }
          if (!text) {
            // A scan: ORCA reads the page pictures itself.
            const pages = await ocrPages(pdf.b64);
            text = pages.map((p) => `--- page ${p.n} ---\n${pageText(p)}`).join('\n\n').trim();
            if (!text) throw new AIError(`ORCA could not read any text from ${pdf.name || 'this scanned PDF'}.`, { kind: 'bad_input' });
          }
          docs.push({ name: pdf.name, text });
        }
      }
    }
    content = docs.map((d) => `The source document (${d.name || 'source.pdf'}), as extracted text:\n<document>\n${d.text}\n</document>\n\n`).join('') + spec.prompt;
    // The reply format, from StudyOS (see CHAT_JSON_RULE) — a test ask has none.
    const rule = spec.replyRule || (spec.schema && !spec.test ? CHAT_JSON_RULE : '');
    // A long text goes as attached .txt files, not typed into the chat box:
    // see spillText. The reply format is always typed, last.
    const spilled = spillText(content);
    if (rule) { content += '\n\n' + rule; spilled.text += '\n\n' + rule; }
    // The PDF itself (OpenAI's file part) and pictures of figure pages, when
    // the caller sends them. ORCA routes such a request only to models that
    // take files / images -- and the text above rides along regardless.
    const images = spec.attachPdf ? (spec.images || []) : [];
    const file = spec.attachPdf && spec.attachFile
      ? pdfs.map((pdf) => ({ type: 'file', file: { filename: pdf.name || 'source.pdf', file_data: 'data:application/pdf;base64,' + pdf.b64 } }))
      : [];
    if (images.length || file.length || spilled.files.length) {
      content = [{ type: 'text', text: spilled.text }, ...spilled.files, ...file,
        ...images.map((url) => ({ type: 'image_url', image_url: { url } }))];
    }
  } else {
    if (spec.attachPdf) {
      for (const pdf of pdfsOf(spec)) {
        content.push({ type: 'file', file: { filename: pdf.name || 'source.pdf',
          file_data: 'data:application/pdf;base64,' + pdf.b64 } });
      }
    }
    content.push({ type: 'text', text: spec.prompt + (spec.replyRule && !spec.schema ? '\n\n' + spec.replyRule : '') });
  }
  const messages = [
    ...(spec.system ? [{ role: 'system', content: spec.system }] : []),
    { role: 'user', content },
  ];
  const orca = a.id === 'orca';
  // ORCA: the pick ("deepseek/free") is the request's `model`; Auto names
  // none. ORCA gets no response_format: see CHAT_JSON_RULE.
  let model = orca ? (a.pick && a.pick !== 'auto' ? a.pick : '') : (a.model && !/^(any|auto)$/i.test(a.model) ? a.model : '');
  const post = (response_format) => fetch(a.baseUrl + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + a.key },
    body: JSON.stringify({ ...(model ? { model } : {}), messages, ...(response_format ? { response_format } : {}) }),
  });

  let res;
  try {
    res = await post(spec.schema && !spec.test && !orca
      ? { type: 'json_schema', json_schema: { name: 'result', strict: true, schema: spec.schema } }
      : null);
    // Not every OpenAI-compatible host takes a JSON Schema; json_object is the
    // near-universal fallback, and validation catches the rest.
    if (res.status === 400 && spec.schema && !spec.test && !orca) res = await post({ type: 'json_object' });
    // ORCA busy: the pick (or every model) rate-limited, or the PC away
    // (503/429 with Retry-After). Wait it out — failing would only move on to
    // the next topic, which fails the same way — or, when she allowed it,
    // hand the step to whichever model is free.
    if (orca) {
      const deadline = Date.now() + MAX_BUSY_WAIT_MS;
      while (res.status === 503 || res.status === 429) {
        if (a.busyToAuto && model) {
          model = '';
          res = await post(null);
          continue;
        }
        const body = await res.clone().json().catch(() => null);
        // The PC is off: ORCA's cloud answers, when she allows it in ORCA's
        // settings ("Answer my programs too"). A refusal is not asked again
        // for ten minutes, and the wait goes on as before.
        if (!spec.test && /on your PC is offline/i.test(errorDetail(body)) && Date.now() >= cloudNoUntil) {
          const picked = model;
          model = 'cloud';
          const cloud = await post(null);
          if (cloud.ok) { res = cloud; break; }
          model = picked;
          cloudNoUntil = Date.now() + 10 * 60 * 1000;
        }
        const wait = retryAfterMs(res);
        if (Date.now() + wait > deadline) break;
        if (spec.onWait) spec.onWait({ until: Date.now() + wait, why: errorDetail(body) });
        await _sleep(wait);
        if (spec.onWait) spec.onWait(null);
        res = await post(null);
      }
    }
  } catch (e) {
    throw new AIError(`Could not reach ${a.baseUrl}: ${(e && e.message) || e}`, { kind: 'network', retryable: true });
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw httpError(orca ? 'ORCA' : 'the provider', res.status, body, spec.attachPdf);
  const choice = body && body.choices && body.choices[0];
  const c = choice && choice.message && choice.message.content;
  const text = Array.isArray(c) ? c.map(p => p.text || '').join('') : (c || '');
  const cut = !!(choice && choice.finish_reason === 'length' && !spec.test);
  if (cut && !spec.keepCut) {
    throw new AIError('The answer hit the length limit before it finished.', { kind: 'too_long', retryable: true });
  }
  if (orca) return { text, servedBy: (body && body.model) || '', cut };
  return cut ? { text, cut } : text;
}

// ── ORCA: waiting, and long text as files ─────────────────────────────────
const MAX_BUSY_WAIT_MS = 10 * 60 * 1000;
let cloudNoUntil = 0;
let _sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Tests replace the clock's waiting. */
export function setSleep(fn) { _sleep = fn || ((ms) => new Promise((r) => setTimeout(r, ms))); }

function retryAfterMs(res) {
  const h = res.headers && res.headers.get && res.headers.get('Retry-After');
  const n = Number(h);
  if (Number.isFinite(n) && n >= 0) return Math.max(5, Math.min(n, 15 * 60)) * 1000;
  const at = h ? Date.parse(h) : NaN;
  if (Number.isFinite(at)) return Math.max(5000, at - Date.now());
  return 60 * 1000;
}

const errorDetail = (body) => String((body && ((body.error && (body.error.message || body.error)) || body.message)) || '');

/* A chat site's composer is not a place for 100 KB of text: ORCA types it in
 * line by line and then checks it landed, some sites cap a message, and some
 * turn a long paste into an attachment chip that the check never finds. Every
 * site ORCA drives reads attached text files (and ORCA inlines them again for
 * a model that does not), so a long ask types its instructions and attaches
 * its big blocks — <document>, <source>, <partial>, <broken> — as .txt files. */
export const SPILL_CHARS = 12000;
const SPILL_TAGS = ['document', 'source', 'partial', 'broken'];

export function spillText(text) {
  const src = String(text || '');
  if (src.length <= SPILL_CHARS) return { text: src, files: [] };
  const files = [];
  const asFile = (name, body) => {
    files.push({ type: 'file', file: { filename: name, file_data: 'data:text/plain;base64,' + b64utf8(body) } });
  };
  let out = src;
  for (const tag of SPILL_TAGS) {
    // Every block of the tag: notes send one <document> per PDF.
    const re = new RegExp(`<${tag}>\\n?([\\s\\S]*?)\\n?</${tag}>`, 'g');
    const big = [...out.matchAll(re)].filter((m) => m[1].length >= 2000);
    big.forEach((m, i) => {
      const name = big.length > 1 ? `${tag}-${i + 1}.txt` : `${tag}.txt`;
      asFile(name, m[1]);
      out = out.replace(m[0], `<${tag}>\n(in the attached file ${name} — read ALL of it)\n</${tag}>`);
    });
  }
  if (out.length > SPILL_CHARS) {
    // No big block to move (or still too long): the whole ask goes as a file.
    asFile('request.txt', out);
    out = 'Your complete task is in the attached file request.txt. Read ALL of it, then do exactly what it says — including its reply format.';
  }
  return { text: out, files };
}

function b64utf8(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function viaGemini(a, spec) {
  const parts = [];
  if (spec.attachPdf) for (const pdf of pdfsOf(spec)) parts.push({ inline_data: { mime_type: 'application/pdf', data: pdf.b64 } });
  parts.push({ text: spec.prompt + (spec.replyRule && !spec.schema ? '\n\n' + spec.replyRule : '') });
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/'
    + encodeURIComponent(a.model) + ':generateContent';
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': a.key },
      body: JSON.stringify({
        ...(spec.system ? { systemInstruction: { parts: [{ text: spec.system }] } } : {}),
        contents: [{ role: 'user', parts }],
        ...(spec.test || !spec.schema ? {} : { generationConfig: { responseMimeType: 'application/json' } }),
      }),
    });
  } catch (e) {
    throw new AIError('Could not reach Gemini: ' + ((e && e.message) || e), { kind: 'network', retryable: true });
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw httpError('Gemini', res.status, body, spec.attachPdf);
  const cand = body && body.candidates && body.candidates[0];
  const text = ((cand && cand.content && cand.content.parts) || []).map(p => p.text || '').join('');
  if (cand && cand.finishReason === 'MAX_TOKENS' && !spec.test) {
    if (spec.keepCut) return { text, cut: true };
    throw new AIError('The answer hit the length limit before it finished.', { kind: 'too_long', retryable: true });
  }
  return text;
}

function httpError(who, status, body, hadPdf) {
  const detail = (body && ((body.error && (body.error.message || body.error)) || body.message)) || '';
  if (status === 401 || status === 403) return new AIError(`${who} rejected the key (${status}).`, { kind: 'auth' });
  if (who === 'ORCA' && (status === 404 || status === 503 || status === 429)) return orcaRefusal(status, String(detail));
  if (status === 404) return new AIError(`${who}: model not found (${detail || 404}).`, { kind: 'setup' });
  if (status === 429) return new AIError(`${who} rate-limited the request — try again shortly.`, { kind: 'rate', retryable: true });
  const pdfHint = hadPdf && /pdf|file|document|mime|unsupported/i.test(String(detail))
    ? ' This model may not read PDFs — pick one that does.' : '';
  return new AIError(`${who} error ${status}: ${String(detail).slice(0, 300)}${pdfHint}`,
    { kind: 'api', retryable: status >= 500 });
}

/* ORCA's "nothing can take this" (404 no_eligible_backend) lists each model's
 * reason. Only images/files nobody reads → not fatal: the caller retries with
 * text alone. A model signed out, switched off or outside the key's scope is
 * the same for every topic → `setup`, which stops the run once with ORCA's
 * own words. Still busy after the wait (503/429) → `rate`, retried later. */
function orcaRefusal(status, detail) {
  const said = detail.slice(0, 400);
  if (status !== 404) {
    return new AIError(`ORCA's models are all busy or rate-limited (${said || status}) — waited, then gave up on this step.`,
      { kind: 'rate', retryable: true });
  }
  // Models the request did not ask for, or the key may not use, say nothing
  // about why the rest refused.
  const reasons = said.split(/;\s*/).filter((r) => r && !/not the requested model|outside key|not scoped/i.test(r));
  if (reasons.length && reasons.every((r) => /input_modality|missing capabilities/i.test(r))) {
    return new AIError(`No ORCA model free right now reads attachments (${said}).`, { kind: 'no_backend', retryable: true });
  }
  return new AIError(`ORCA has no model it can use for this: ${said || 'no eligible backend'}. Check ORCA → Accounts (signed in?) and the key's Backends on ORCA → Keys.`,
    { kind: 'setup' });
}

/** FNV-1a — the prompt text as a cache version. */
export function hash(text) {
  const str = String(text || '');
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'h' + h.toString(36);
}

export default { ocrPages, pdfText, pdfPages, pdfPageImages, pageText, linesFromItems, PROVIDERS, ORCA_MODELS, servedName, detectOrcaModels, settings, saveSettings, active, generateJSON, testConnection, extractJSON, repairPrompt, hash, AIError,
  looksCutOff, continuationText, stitch, continuationPrompt, spillText, setSleep, setPdfText,
  generateText, notesFromReply, joinCut, notesPick, claudeBrowserRow, NOTES_RULE, FENCE_RULE };
