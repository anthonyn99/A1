// CPU time and outcome of each Worker call on one Cloudflare account, per day and worker (GraphQL analytics, read only):
// does a worker stay inside the free plan's 10 ms a call, and are any calls killed for it? Written 2027-01-01 to size how
// many strategies Helios may run on paper at once (workers3/quant-bot).
// Run: CF_TOKEN=… CF_ACCOUNT=… node tools/cf-cpu.mjs [days]   ("Cloudflare CPU (account 3)" runs it with the stored secrets)
const token = process.env.CF_TOKEN, acct = process.env.CF_ACCOUNT, days = Math.min(30, Number(process.argv[2]) || 4);
if (!token || !acct) { console.error('CF_TOKEN and CF_ACCOUNT are needed'); process.exit(2); }
for (let d = days; d >= 0; d--) {
  const from = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10), to = new Date(Date.parse(from) + 86_400_000).toISOString().slice(0, 10);
  const query = `{ viewer { accounts(filter:{accountTag:"${acct}"}) { workersInvocationsAdaptive(limit:500, filter:{datetime_geq:"${from}T00:00:00Z", datetime_lt:"${to}T00:00:00Z"}) { sum { requests errors subrequests } quantiles { cpuTimeP50 cpuTimeP75 cpuTimeP99 cpuTimeP999 } dimensions { scriptName status } } } } }`;
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) });
  const j = await r.json();
  if (j.errors) { console.log('GraphQL refused:', JSON.stringify(j.errors).slice(0, 300)); process.exit(1); }
  const ms = (x) => (Number(x) / 1000).toFixed(1);
  for (const x of j.data.viewer.accounts[0].workersInvocationsAdaptive.sort((a, b) => b.sum.requests - a.sum.requests)) {
    console.log(`${from}  ${x.dimensions.scriptName.padEnd(14)} ${x.dimensions.status.padEnd(20)} calls ${String(x.sum.requests).padStart(6)}  errors ${x.sum.errors}  CPU ms p50 ${ms(x.quantiles.cpuTimeP50)} p75 ${ms(x.quantiles.cpuTimeP75)} p99 ${ms(x.quantiles.cpuTimeP99)} p99.9 ${ms(x.quantiles.cpuTimeP999)}`);
  }
}
