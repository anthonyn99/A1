// neo-vm: asks Oracle for Neo Cortex's free Arm VM every 15 minutes, from Cloudflare, so the asking goes on while
// Tony's PC is off (A1-Priv docs/TradeHub/quant-roles.md F5, 2026-12-08). Phoenix had no free A1 capacity for hours.
// It ONLY launches. Setup (bootstrap.sh: Neo Cortex, the deploy key, the VM's secrets) stays on the PC, whose task
// "TradeHub Neo Cortex VM" finds the VM the next time the PC is on. The PC no longer launches, so the two never race.
//
// ALWAYS FREE ONLY (Tony 2026-12-08): VM.Standard.A1.Flex at 1 OCPU / 6 GB (half the free Arm allowance; smaller asks
// find room sooner), one 100 GB boot volume, the existing neo-cortex subnet, never a second VM, never a paid shape.
//
// Each run: one GET for an existing neo-cortex VM. None (or only TERMINATED ones): the newest Ubuntu 24.04 Arm image,
// the availability domains, then one launch per domain until one takes. "Out of host capacity" tries the next domain;
// 429 ends the round. Once the VM exists the check runs only in the run starting on the hour (24 Oracle reads a day):
// if Oracle ever terminates the VM, this worker grabs a new slot by itself. A STOPPED VM is left alone.
//
// Secrets (wrangler secret put, CLOUDFLARE_ACCOUNT_ID = account 3; none in this public repo):
//   OCI_KEY   the API signing key, PKCS#8 PEM (the PC's ~/.oci/oci_api_key.pem)
//   OCI_CFG   JSON { tenancy, user, fingerprint, region, subnet, sshKey }
// Missing either: the run logs it and does nothing.

export const NAME = 'neo-cortex';
export const SHAPE = 'VM.Standard.A1.Flex';
export const OCPUS = 1, MEM_GB = 6, BOOT_GB = 100;

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

export async function importKey(pem) {
  const body = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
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

export function launchBody(cfg, ad, imageId) {
  return {
    compartmentId: cfg.tenancy,
    availabilityDomain: ad,
    displayName: NAME,
    shape: SHAPE,
    shapeConfig: { ocpus: OCPUS, memoryInGBs: MEM_GB },
    sourceDetails: { sourceType: 'image', imageId, bootVolumeSizeInGBs: BOOT_GB },
    createVnicDetails: { subnetId: cfg.subnet, assignPublicIp: true },
    metadata: { ssh_authorized_keys: cfg.sshKey },
  };
}

// One run. `call(method, url, body)` returns { status, json, text }; `log` records a line. Returns what happened.
export async function runOnce(cfg, call, { minute = new Date().getUTCMinutes(), log = console.log } = {}) {
  const core = `https://iaas.${cfg.region}.oraclecloud.com/20160918`;
  const idn = `https://identity.${cfg.region}.oraclecloud.com/20160918`;
  const ten = encodeURIComponent(cfg.tenancy);
  const list = await call('GET', `${core}/instances?compartmentId=${ten}&displayName=${NAME}`);
  if (list.status === 429) { log('rate limited on the instance list; next run'); return 'rate-limited'; }
  if (list.status !== 200) { log(`instance list failed: ${list.status} ${String(list.text).slice(0, 200)}`); return 'error'; }
  const alive = (list.json || []).filter((i) => i.lifecycleState !== 'TERMINATED');
  if (alive.length) { log(`VM exists (${alive[0].lifecycleState}); nothing to do`); return 'exists'; }

  const imgs = await call('GET', `${core}/images?compartmentId=${ten}&operatingSystem=${encodeURIComponent('Canonical Ubuntu')}&operatingSystemVersion=24.04&shape=${SHAPE}&sortBy=TIMECREATED&sortOrder=DESC&limit=1`);
  const image = imgs.status === 200 && imgs.json && imgs.json[0] && imgs.json[0].id;
  if (!image) { log(`no Ubuntu 24.04 Arm image: ${imgs.status} ${String(imgs.text).slice(0, 200)}`); return 'error'; }
  const adr = await call('GET', `${idn}/availabilityDomains?compartmentId=${ten}`);
  const ads = adr.status === 200 ? (adr.json || []).map((a) => a.name) : [];
  if (!ads.length) { log(`no availability domains: ${adr.status} ${String(adr.text).slice(0, 200)}`); return 'error'; }

  for (const ad of ads) {
    const r = await call('POST', `${core}/instances`, JSON.stringify(launchBody(cfg, ad, image)));
    if (r.status === 200 && r.json && r.json.id) { log(`LAUNCHED ${r.json.id} in ${ad}`); return 'launched'; }
    if (r.status === 429) { log(`rate limited at ${ad}; next run`); return 'rate-limited'; }
    if (/capacity/i.test(String(r.text))) { log(`${ad}: out of capacity`); continue; }
    log(`launch failed at ${ad}: ${r.status} ${String(r.text).slice(0, 300)}`); return 'error';
  }
  return 'no-capacity';
}

// Once a VM exists only the run on the hour checks; the state lives in Oracle itself, so no storage is used.
export function shouldCheck(minute, lastSeen) { return lastSeen !== 'exists' || minute < 15; }

let lastSeen = null; // per isolate only: a fresh isolate checks once, then the hour rule applies

export default {
  async scheduled(event, env) {
    let cfg;
    try { cfg = JSON.parse(env.OCI_CFG || ''); } catch { cfg = null; }
    if (!cfg || !env.OCI_KEY || !cfg.tenancy || !cfg.user || !cfg.fingerprint || !cfg.region || !cfg.subnet || !cfg.sshKey) {
      console.log('neo-vm: OCI_KEY / OCI_CFG not set; nothing done'); return;
    }
    const minute = new Date(event.scheduledTime || Date.now()).getUTCMinutes();
    if (!shouldCheck(minute, lastSeen)) return;
    const key = await importKey(env.OCI_KEY);
    const call = async (method, url, body) => {
      const res = await fetch(url, await signedRequest(cfg, key, method, url, body));
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch {}
      return { status: res.status, json, text };
    };
    lastSeen = await runOnce(cfg, call, { minute, log: (m) => console.log('neo-vm: ' + m) });
  },
  async fetch() { return new Response('Not found', { status: 404 }); },
};
