// Starts TradeHub Quant's scheduled GitHub jobs on time (2026-11-29). GitHub's own cron started them 4 to 8 hours late,
// or never (gh run list, week of 2026-11-23): the close snapshot, the paper runs and the ideas were "too late" every day
// and premarket / midday never ran. A workflow_dispatch starts within seconds, so this worker's every-minute cron asks
// GitHub for each job at its New York time. GitHub's cron stays as a fallback (the runner leaves when a slot is stored,
// and tools/quant-runner.mjs builds a late close or ideas for their own day; TradeHub/core/slots.js lateGate).
//
//   dispatch(env, ms, fetchFn) → { sent } | { skipped } | { error }
// Off until the secret GH_DISPATCH_TOKEN is set (a fine-grained token for anthonyn99/A1-Priv, Actions: read and write).
// Each job is asked for once a trading day: a meta row `dispatch:<day>:<job>` claims it (a failed ask lets it go, so the
// next minute tries again, for up to SPAN_MIN minutes). Cost: no read outside the job windows, one write a job a day (five jobs).
import { nyClock } from './time.js';
import { isTradingDay } from './holidays.js';

export const REPO = 'anthonyn99/A1-Priv', WORKFLOW = 'quant-runner.yml', SPAN_MIN = 20;
// [the runner's job, minutes after New York midnight]: a minute or two after each slot (TradeHub/core/slots.js SLOTS).
export const JOBS = [['premarket', 8 * 60 + 31], ['open30', 10 * 60 + 1], ['midday', 12 * 60 + 31], ['close', 16 * 60 + 12], ['ideas', 20 * 60 + 32]];

/** The job due at `ms` (New York), or null. */
export function dueJob(ms) {
  const c = nyClock(ms);
  if (!isTradingDay(c.date)) return null;
  const j = JOBS.find(([, m]) => c.minutes >= m && c.minutes < m + SPAN_MIN);
  return j ? { job: j[0], day: c.date } : null;
}

export async function dispatch(env, ms = Date.now(), fetchFn = fetch) {
  if (!env.GH_DISPATCH_TOKEN) return { skipped: 'no token' };
  const due = dueJob(ms);
  if (!due) return { skipped: 'nothing due' };
  const key = `dispatch:${due.day}:${due.job}`;
  const claim = await env.DB.prepare('INSERT OR IGNORE INTO meta (k, v, at) VALUES (?, ?, ?)').bind(key, 'asked', ms).run();
  if (!(claim && claim.meta && claim.meta.changes)) return { skipped: 'already asked' };
  const let_go = () => env.DB.prepare('DELETE FROM meta WHERE k = ?').bind(key).run().catch(() => {});
  let res;
  try {
    res = await fetchFn(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + env.GH_DISPATCH_TOKEN, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'tradehub-quant-api', 'content-type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { job: due.job, force: 'no' } }),
    });
  } catch (e) { await let_go(); return { error: 'network: ' + (e.message || e), job: due.job }; }
  if (res.status !== 204) { await let_go(); return { error: 'GitHub ' + res.status, job: due.job }; }
  // The claims older than a week go (five rows a trading day).
  await env.DB.prepare("DELETE FROM meta WHERE k LIKE 'dispatch:%' AND at < ?").bind(ms - 7 * 86_400_000).run().catch(() => {});
  return { sent: due.job, day: due.day };
}
