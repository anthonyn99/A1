// Iris with the PC off (A1-Priv docs/TradeHub/iris-claude.md, IC6): one step of Iris's tool loop on a free model.
//
//   POST /ai/agent { system, tools: [{ name, description, parameters }], messages }
//        messages are OpenAI-shaped: { role: 'user' | 'assistant' | 'tool', content, tool_calls?, tool_call_id? }
//        → { ok, provider, model, message: { content, tool_calls: [{ id, name, args }] }, used, cap, tried }
//   GET /ai/agent/limits → { cap, used, default, max }    PUT /ai/agent/limits { cap } → the same
//        the steps a day, set in Iris Settings ▸ Limits (meta `iris_agent_cap`; CAPS['iris-agent'] until one is set)
//
// The loop itself runs in the page (A1-Priv TradeHub/iris/agent.js, the same one Claude on the PC drives): every
// tool call still runs there, through registry.check and actions.run. This route only asks the model for its next
// step, so it never touches TradeHub and holds nothing between steps.
//
// Usage (rulebook 6, 20): each step is one call, counted twice: against the provider's own daily cap (the ledger, as
// the fast lane) and against Iris's own `iris-agent` cap (lib/ledger.js CAPS), so the lighter model can never use up
// the fast lane's day. Only providers that take OpenAI-style tools are asked (Workers AI is not); no retry storms:
// one try per provider, the next one on a failure.
//
// A provider's per-minute limit (Groq's free plan takes about three of these steps a minute) is not a failure: the
// answer is 429 { kind: 'busy', retryMs }, the step is given back to the day's allowance, the provider's health is left
// alone (three "failures" would bench it for the whole fast lane), and the page asks again once that time has passed.
// Groq answers 400 when the model itself wrote a malformed tool call: that step is asked once more, then refused.
import { fail, json } from './http.js';
import { bodyOf } from './charts.js';
import { Ledger, spend, CAPS, day } from './ledger.js';
import { order, modelRows, modelFor, refusal, isReasoning, todayLine } from './ai.js';

export const AGENT_BODY_MAX = 90_000, AGENT_TIMEOUT_MS = 30_000, AGENT_MAX_TOKENS = 1200, AGENT_BUSY_MAX_MS = 60_000;
export const LIMITS = { system: 12_000, tools: 48, toolDesc: 2_000, toolSchema: 8_000, messages: 40, content: 16_000 };
/** The providers that take tools the OpenAI way (Workers AI's binding does not). */
export const TOOL_PROVIDERS = ['groq', 'nvidia', 'openrouter'];
const NAME = /^[A-Za-z0-9_]{1,64}$/;
/** Tony's own cap on the lighter model's steps a day; at most AGENT_CAP_MAX, since Groq's ~90 a day is shared with the
 *  rest of quant-api. */
export const AGENT_CAP_KEY = 'iris_agent_cap', AGENT_CAP_MAX = 60;
export async function agentCap(env) {
  const row = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(AGENT_CAP_KEY).first();
  const n = row ? Number(row.v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= AGENT_CAP_MAX ? n : CAPS['iris-agent'];
}
async function limitsView(env) {
  const [cap, row] = await Promise.all([agentCap(env), env.DB.prepare('SELECT n FROM usage WHERE day = ? AND service = ?').bind(day(), 'iris-agent').first()]);
  return { ok: true, cap, used: (row && row.n) || 0, default: CAPS['iris-agent'], max: AGENT_CAP_MAX };
}
/** GET / PUT /ai/agent/limits. */
export async function agentLimits(env, req) {
  if (req.method === 'PUT') {
    const b = await bodyOf(req, 200);
    const n = b && b.cap;
    if (!Number.isInteger(n) || n < 1 || n > AGENT_CAP_MAX) throw fail(400, `cap is a whole number from 1 to ${AGENT_CAP_MAX}`);
    await env.DB.prepare('INSERT INTO meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(AGENT_CAP_KEY, String(n), Date.now()).run();
  }
  return json(await limitsView(env));
}
const ROLES = new Set(['user', 'assistant', 'tool']);

/** The body → { system, tools, messages } or a 400 that says what is wrong. */
export function agentPrompt(b) {
  if (!b || typeof b !== 'object') throw fail(400, 'send { system, tools, messages }');
  const system = String(b.system || '');
  if (system.length > LIMITS.system) throw fail(400, `system is at most ${LIMITS.system} characters`);
  if (!Array.isArray(b.tools) || b.tools.length > LIMITS.tools) throw fail(400, `tools: a list of at most ${LIMITS.tools}`);
  const tools = b.tools.map((t, i) => {
    if (!t || !NAME.test(String(t.name || ''))) throw fail(400, `tool ${i}: a name of letters, digits and _`);
    const params = t.parameters && typeof t.parameters === 'object' && !Array.isArray(t.parameters) ? t.parameters : { type: 'object', properties: {} };
    if (JSON.stringify(params).length > LIMITS.toolSchema) throw fail(400, `tool ${t.name}: its schema is too long`);
    return { type: 'function', function: { name: t.name, description: String(t.description || '').slice(0, LIMITS.toolDesc), parameters: params } };
  });
  if (!Array.isArray(b.messages) || !b.messages.length || b.messages.length > LIMITS.messages) throw fail(400, `messages: 1 to ${LIMITS.messages}`);
  const messages = b.messages.map((m, i) => {
    if (!m || !ROLES.has(m.role)) throw fail(400, `message ${i}: role is user, assistant or tool`);
    const content = m.content == null ? '' : String(m.content).slice(0, LIMITS.content);
    if (m.role === 'tool') return { role: 'tool', tool_call_id: String(m.tool_call_id || '').slice(0, 80), content };
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      return { role: 'assistant', content, tool_calls: m.tool_calls.slice(0, 8).map((c) => ({ id: String(c.id || '').slice(0, 80), type: 'function',
        function: { name: String((c.function && c.function.name) || c.name || '').slice(0, 64), arguments: typeof (c.function && c.function.arguments) === 'string' ? c.function.arguments.slice(0, 8000) : JSON.stringify(c.args || {}) } })) };
    }
    return { role: m.role, content };
  });
  if (messages[0].role !== 'user') throw fail(400, 'the first message is the user\'s');
  return { system: system + '\n\n' + todayLine(), tools, messages };
}

/** A model's message → { content, tool_calls: [{ id, name, args }] }. A call whose arguments are not JSON is kept with
 *  args null: the page answers it as an error, so the model can try again in its next step. */
export function messageOf(j) {
  const c = j && j.choices && j.choices[0], m = (c && c.message) || {};
  const tool_calls = (Array.isArray(m.tool_calls) ? m.tool_calls : []).map((t, i) => {
    let args = null;
    try { args = JSON.parse((t.function && t.function.arguments) || '{}'); } catch (e) {}
    return { id: String(t.id || 'call_' + i), name: String((t.function && t.function.name) || ''), args: args && typeof args === 'object' && !Array.isArray(args) ? args : null };
  });
  return { content: String(m.content || '').trim(), tool_calls };
}

/** A 429's wait in ms when it is a per-minute limit; 0 when it is longer (the day's) or not a 429. */
export function busyMs(r) {
  if (r.status !== 429) return 0;
  const h = r.headers && r.headers.get && r.headers.get('retry-after'), s = h == null || h === '' ? 15 : Number(h);
  return s >= 0 && s * 1000 <= AGENT_BUSY_MAX_MS ? Math.max(1000, Math.ceil(s * 1000)) : 0;
}

async function askOne(env, L, P, model, p) {
  const blocked = L.blocked(P.id);
  if (blocked) return { ok: false, why: blocked };
  if (!L.spend(P.id)) return { ok: false, why: 'at its daily cap' };
  const t0 = Date.now();
  let status = null;
  try {
    const r = await fetch(P.base + '/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
      headers: { authorization: 'Bearer ' + env[P.key], 'content-type': 'application/json' },
      body: JSON.stringify({ model, temperature: 0.2, tool_choice: 'auto', tools: p.tools,
        max_tokens: AGENT_MAX_TOKENS,   // one step: a tool call or a short answer (low reasoning effort needs no more)
        ...(isReasoning(model) ? { reasoning_effort: 'low' } : {}),
        messages: [{ role: 'system', content: p.system }, ...p.messages] }),
    });
    status = r.status;
    const retryMs = busyMs(r);
    if (retryMs) return { ok: false, why: 'at its per-minute limit', retryMs };
    if (r.status === 400 && /tool_use_failed|tool call validation|failed to call a function/i.test(await r.clone().text().catch(() => ''))) return { ok: false, why: 'the model wrote a malformed tool call', again: true };
    if (!r.ok) { const x = await refusal(env, P, model, r); throw new Error(x.why); }
    const msg = messageOf(await r.json());
    if (!msg.content && !msg.tool_calls.length) throw new Error('an empty answer');
    L.note(P.id, true, status, Date.now() - t0);
    return { ok: true, message: msg, ms: Date.now() - t0 };
  } catch (e) {
    const why = e && e.name === 'TimeoutError' ? 'timed out after ' + AGENT_TIMEOUT_MS / 1000 + ' s' : (e && e.message) || String(e);
    L.note(P.id, false, status, null, why);
    return { ok: false, why };
  }
}

export async function agent(env, req) {
  const p = agentPrompt(await bodyOf(req, AGENT_BODY_MAX));
  // Iris's own allowance first: past it, nothing is asked at all.
  if (!(await spend(env, 'iris-agent', 1, await agentCap(env)))) throw fail(429, 'Iris\'s lighter model has used its steps for today', { kind: 'rate_limited' });
  const L = await Ledger.load(env);
  const tried = [];
  let retryMs = 0;
  try {
    const rows = await modelRows(env);
    for (const P of order(env, L).filter((x) => TOOL_PROVIDERS.includes(x.id))) {
      const model = await modelFor(env, L, P, rows, Date.now());
      let r = await askOne(env, L, P, model, p);
      if (r.again) r = await askOne(env, L, P, model, p);
      if (r.ok) return json({ ok: true, provider: P.id, model, message: r.message, ms: r.ms, tried });
      if (r.retryMs) retryMs = retryMs ? Math.min(retryMs, r.retryMs) : r.retryMs;
      tried.push({ provider: P.id, model, why: r.why });
    }
  } finally { await L.flush(); }
  if (retryMs) {
    await spend(env, 'iris-agent', -1, 0);   // no step was taken: give it back
    throw fail(429, 'the lighter model is at its per-minute limit', { kind: 'busy', retryMs, tried });
  }
  if (!tried.length) tried.push({ provider: 'fast lane', why: 'no provider that takes tools has a key' });
  throw fail(503, 'no AI provider answered', { tried });
}

