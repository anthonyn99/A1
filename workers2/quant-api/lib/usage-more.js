// What GET /usage says besides the providers' health (Control ▸ Data & AI; A1-Priv TradeHub/data/services.js): the last
// notification sent, the last job started on GitHub, and the newest day of FINRA's short volume. Three small
// indexed reads; a part that cannot be read is null, so the page says "Not known" instead of guessing.
const one = async (env, sql) => { try { return (await env.DB.prepare(sql).first()) || null; } catch (e) { return null; } };

/** → { push: { at, ok, why, devices } | null, job: { at, name } | null, finra: 'YYYY-MM-DD' | null } */
export async function usageMore(env) {
  const [p, j, f] = await Promise.all([
    // pushed: 1 = sent, 0 = the send failed, NULL = held back on purpose (quiet hours, switched off): not a send.
    one(env, 'SELECT at, pushed, why, devices FROM alert_fires WHERE pushed IS NOT NULL ORDER BY id DESC LIMIT 1'),
    one(env, "SELECT k, at FROM meta WHERE k >= 'dispatch:' AND k < 'dispatch;' ORDER BY at DESC LIMIT 1"),
    one(env, "SELECT MAX(day) AS day FROM short_volume WHERE symbol IN ('AAPL', 'MSFT', 'NVDA', 'SPY')"),
  ]);
  let devices = 0;
  try { devices = JSON.parse((p && p.devices) || '[]').length; } catch (e) { /* an old row */ }
  return {
    push: p ? { at: p.at, ok: p.pushed === 1, why: p.pushed === 1 ? null : p.why || null, devices } : null,
    job: j ? { at: j.at, name: String(j.k || '').split(':')[2] || '' } : null,
    finra: (f && f.day) || null,
  };
}
