// neo-vm: asks Oracle for Helios's two free VMs every 15 minutes, from Cloudflare, so the asking goes on while
// Tony's PC is off (A1-Priv docs/TradeHub/quant-cloud-vm.md; quant-roles.md F5, 2026-12-08).
//   neo-cortex     the big one: Arm, 1 OCPU / 6 GB, a 100 GB boot volume. Phoenix has had no room since 2026-12-08.
//   helios-micro   the small one (Tony 2026-12-28): x86, 1/8 OCPU / 1 GB, a 50 GB boot volume.
// It ONLY launches. The big VM's setup (bootstrap.sh: Helios, the deploy key, the VM's secrets) stays on the PC, whose
// task "TradeHub Helios VM" finds it the next time the PC is on. The PC never launches, so the two never race. The small
// VM gets no job until it is measured.
//
// ALWAYS FREE ONLY (Tony 2026-12-08): one VM of each name, never a paid shape, both disks together under the free 200 GB
// (half the free Arm allowance; smaller asks find room sooner), the existing neo-cortex subnet.
//
// Each run asks for each VM on its own: whatever happens to one never stops the other. For each: one GET for an existing
// VM of its name. None (or only TERMINATED ones): the newest Ubuntu 24.04 image for its shape, the availability domains
// (for the small one, only those that offer its shape), then one launch per domain until one takes. "Out of host
// capacity" tries the next domain; 429 ends that VM's round. A VM that exists costs that one read and nothing else
// (Oracle reads are free; no Cloudflare storage is used); if Oracle ever terminates it, this worker asks again by
// itself. A STOPPED VM is left alone.
//
// A claimed VM sends Tony one alert (quant-bot VmNews, a service binding). It is sent again on the runs of the VM's first
// hour in case one failed; quant-api pushes each VM once.
//
// Once a day (COST_HOUR UTC) it also reads what the account was charged in the last 7 days: Tony is told of any charge (once
// a month), and, once, that the small VM's disk is really free, the last question before a Pay As You Go upgrade
// (A1-Priv docs/TradeHub/open-scalp.md CL5).
//
// Secrets (wrangler secret put, CLOUDFLARE_ACCOUNT_ID = account 3; none in this public repo):
//   OCI_KEY   the API signing key, PKCS#8 PEM (the PC's ~/.oci/oci_api_key.pem)
//   OCI_CFG   JSON { tenancy, user, fingerprint, region, subnet, sshKey }
// Missing either: the run logs it and does nothing.

export const BIG = Object.freeze({ name: 'neo-cortex', shape: 'VM.Standard.A1.Flex', config: Object.freeze({ ocpus: 1, memoryInGBs: 6 }), bootGB: 100,
  title: 'Helios: Oracle gave us the big VM', body: 'The free 6 GB cloud VM is claimed. Your PC sets it up the next time it is on.' });
export const SMALL = Object.freeze({ name: 'helios-micro', shape: 'VM.Standard.E2.1.Micro', bootGB: 50, someDomains: true,
  title: 'Helios: Oracle gave us the small VM', body: 'The free 1 GB cloud VM is claimed. Tell Claude, so it can be measured and put to work.' });
export const VMS = [BIG, SMALL];
export const NEWS_MS = 60 * 60_000;   // how long after its creation a VM's alert is sent again

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

export async function importKey(pem) {
  // Only what sits between the markers: Oracle's key files end with an extra "OCI_API_KEY" line.
  const m = /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec(String(pem));
  if (!m) throw new Error('OCI_KEY is not a PKCS#8 PEM');
  const body = m[1].replace(/\s+/g, '');
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

// Oracle's request signature (draft-cavage HTTP signatures): GET signs date, (request-target), host; a body adds
// x-content-sha256, content-type and content-length.
export async function signedRequest(cfg, key, method, url, body) {
  const u = new URL(url);
  const headers = { date: new Date().toUTCString(), host: u.host };
  const names = ['date', '(request-target)', 'host'];
  if (body !== undefined) {
    const bytes = enc.encode(body);
    headers['x-content-sha256'] = b64(await crypto.subtle.digest('SHA-256', bytes));
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(bytes.length);
    names.push('x-content-sha256', 'content-type', 'content-length');
  }
  const line = (n) => n === '(request-target)' ? `(request-target): ${method.toLowerCase()} ${u.pathname}${u.search}` : `${n}: ${headers[n]}`;
  const sig = b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(names.map(line).join('\n'))));
  const keyId = `${cfg.tenancy}/${cfg.user}/${cfg.fingerprint}`;
  const out = { ...headers, authorization: `Signature version="1",keyId="${keyId}",algorithm="rsa-sha256",headers="${names.join(' ')}",signature="${sig}"` };
  delete out.host; // the runtime sets Host from the URL (the same value that was signed)
  return { method, headers: out, body };
}

export function launchBody(cfg, ad, imageId, vm = BIG) {
  return {
    compartmentId: cfg.tenancy,
    availabilityDomain: ad,
    displayName: vm.name,
    shape: vm.shape,
    ...(vm.config ? { shapeConfig: { ...vm.config } } : {}),
    sourceDetails: { sourceType: 'image', imageId, bootVolumeSizeInGBs: vm.bootGB },
    createVnicDetails: { subnetId: cfg.subnet, assignPublicIp: true },
    metadata: { ssh_authorized_keys: cfg.sshKey },
  };
}

// One VM's round. `call(method, url, body)` returns { status, json, text }; `log` records a line; `news(vm, id)` tells
// Tony. Returns what happened.
export async function runOnce(cfg, call, { log = console.log, vm = BIG, news = async () => {}, now = Date.now() } = {}) {
  const core = `https://iaas.${cfg.region}.oraclecloud.com/20160918`;
  const idn = `https://identity.${cfg.region}.oraclecloud.com/20160918`;
  const ten = encodeURIComponent(cfg.tenancy);
  const list = await call('GET', `${core}/instances?compartmentId=${ten}&displayName=${vm.name}`);
  if (list.status === 429) { log('rate limited on the instance list; next run'); return 'rate-limited'; }
  if (list.status !== 200) { log(`instance list failed: ${list.status} ${String(list.text).slice(0, 200)}`); return 'error'; }
  const alive = (list.json || []).filter((i) => i.lifecycleState !== 'TERMINATED');
  if (alive.length) {
    if (now - Date.parse(alive[0].timeCreated) < NEWS_MS) await news(vm, alive[0].id);
    log(`VM exists (${alive[0].lifecycleState}); nothing to do`); return 'exists';
  }

  const imgs = await call('GET', `${core}/images?compartmentId=${ten}&operatingSystem=${encodeURIComponent('Canonical Ubuntu')}&operatingSystemVersion=24.04&shape=${vm.shape}&sortBy=TIMECREATED&sortOrder=DESC&limit=1`);
  const image = imgs.status === 200 && imgs.json && imgs.json[0] && imgs.json[0].id;
  if (!image) { log(`no Ubuntu 24.04 image: ${imgs.status} ${String(imgs.text).slice(0, 200)}`); return 'error'; }
  const adr = await call('GET', `${idn}/availabilityDomains?compartmentId=${ten}`);
  let ads = adr.status === 200 ? (adr.json || []).map((a) => a.name) : [];
  if (!ads.length) { log(`no availability domains: ${adr.status} ${String(adr.text).slice(0, 200)}`); return 'error'; }

  if (vm.someDomains) {
    const offers = [];
    for (const ad of ads) {
      const sh = await call('GET', `${core}/shapes?compartmentId=${ten}&availabilityDomain=${encodeURIComponent(ad)}&limit=500`);
      if (sh.status === 200 && (sh.json || []).some((x) => x.shape === vm.shape)) offers.push(ad);
    }
    if (!offers.length) { log('no availability domain offers it'); return 'not-offered'; }
    ads = offers;
  }

  for (const ad of ads) {
    const r = await call('POST', `${core}/instances`, JSON.stringify(launchBody(cfg, ad, image, vm)));
    if (r.status === 200 && r.json && r.json.id) { log(`LAUNCHED ${r.json.id} in ${ad}`); await news(vm, r.json.id); return 'launched'; }
    if (r.status === 429) { log(`rate limited at ${ad}; next run`); return 'rate-limited'; }
    if (/capacity/i.test(String(r.text))) { log(`${ad}: out of capacity`); continue; }
    log(`launch failed at ${ad}: ${r.status} ${String(r.text).slice(0, 300)}`); return 'error';
  }
  return 'no-capacity';
}

// Every VM's round, one after the other; one that throws never stops the next. -> { name: what happened }
export async function runAll(cfg, call, { log = console.log, news, now } = {}) {
  const out = {};
  for (const vm of VMS) {
    const say = (m) => log(`${vm.name}: ${m}`);
    const tell = async (v, id) => { try { if (news) await news(v, id); } catch (e) { say('alert failed: ' + e.message); } };
    try { out[vm.name] = await runOnce(cfg, call, { log: say, vm, news: tell, now }); }
    catch (e) { say('failed: ' + e.message); out[vm.name] = 'error'; }
  }
  return out;
}

export const COST_HOUR = 16, DISK_SPEED = 'B91962';   // Oracle's part number for Block Volume Performance Units
/** The last 7 days' charges by part number -> what it found: 'charged', 'free', 'no-lines', or 'error'. */
export async function costCheck(cfg, call, { log = console.log, news = async () => {}, now = Date.now() } = {}) {
  const day = (n) => new Date(Math.floor(now / 86_400_000 + n) * 86_400_000).toISOString();
  const r = await call('POST', `https://usageapi.${cfg.region}.oci.oraclecloud.com/20200107/usage`, JSON.stringify({ tenantId: cfg.tenancy,
    timeUsageStarted: day(-7), timeUsageEnded: day(1), granularity: 'DAILY', queryType: 'COST', groupBy: ['skuPartNumber', 'skuName'] }));
  if (r.status !== 200 || !r.json || !Array.isArray(r.json.items)) { log(`cost check failed: ${r.status} ${String(r.text).slice(0, 200)}`); return 'error'; }
  const used = r.json.items.filter((i) => Number(i.computedQuantity) > 0), paid = used.filter((i) => Number(i.computedAmount) > 0);
  log(`cost check: ${used.length} lines, ${paid.length} charged` + (used.length ? ': ' + [...new Set(used.map((i) => `${i.skuPartNumber} ${i.skuName}`))].join('; ').slice(0, 600) : ''));
  if (paid.length) {
    const sum = paid.reduce((n, i) => n + Number(i.computedAmount), 0), names = [...new Set(paid.map((i) => i.skuName || i.skuPartNumber))].join(', ').slice(0, 160);
    await news({ title: 'Helios: Oracle shows a charge', body: `$${sum.toFixed(2)} in the last 7 days (${names}). Don't upgrade; tell Claude.` }, `cost-${new Date(now).toISOString().slice(0, 7)}`);
    return 'charged';
  }
  if (used.some((i) => i.skuPartNumber === DISK_SPEED)) {
    await news({ title: 'Helios: the Oracle disk is free', body: 'Oracle lists the disk speed at $0.00, so nothing is left to check before Pay As You Go. The steps are in the Morning scalps chapter of the Roadmap.' }, 'disk-speed-free');
    return 'free';
  }
  return 'no-lines';
}

export default {
  async scheduled(event, env) {
    let cfg;
    try { cfg = JSON.parse(env.OCI_CFG || ''); } catch { cfg = null; }
    if (!cfg || !env.OCI_KEY || !cfg.tenancy || !cfg.user || !cfg.fingerprint || !cfg.region || !cfg.subnet || !cfg.sshKey) {
      console.log('neo-vm: OCI_KEY / OCI_CFG not set; nothing done'); return;
    }
    const key = await importKey(env.OCI_KEY);
    const call = async (method, url, body) => {
      const res = await fetch(url, await signedRequest(cfg, key, method, url, body));
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch {}
      return { status: res.status, json, text };
    };
    const log = (m) => console.log('neo-vm: ' + m);
    const news = async (vm, id) => { if (!(await env.NEWS.claimed({ id, title: vm.title, body: vm.body }))) throw new Error('quant-api did not take it'); };
    await runAll(cfg, call, { log, news });
    const at = new Date(event.scheduledTime);
    if (at.getUTCHours() === COST_HOUR && at.getUTCMinutes() < 15) await costCheck(cfg, call, { log, news }).catch((e) => log('cost check failed: ' + e.message));
  },
  async fetch() { return new Response('Not found', { status: 404 }); },
};
