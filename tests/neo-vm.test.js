// neo-vm (workers3/neo-vm): the worker that asks Oracle for Helios's two free VMs every 15 minutes. A fake
// Oracle plays every answer; a throwaway RSA key checks the request signature verifies.
//
// Run: node tests/neo-vm.test.js
'use strict';
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

const CFG = { tenancy: 'ocid1.tenancy.oc1..t', user: 'ocid1.user.oc1..u', fingerprint: 'aa:bb', region: 'us-phoenix-1', subnet: 'ocid1.subnet.oc1.phx.s', sshKey: 'ssh-ed25519 AAAA test' };

// A fake Oracle: `instances` is the list answer, `launch` maps each availability domain to { status, text }.
function oracle({ instances = [], launch = {}, listStatus = 200, offers = ['AD-2'] } = {}) {
  const calls = [];
  const call = async (method, url, body) => {
    calls.push({ method, url, body });
    if (method === 'GET' && url.includes('/instances?')) return { status: listStatus, json: listStatus === 200 ? instances.filter((i) => !i.displayName || url.includes('displayName=' + i.displayName)) : null, text: listStatus === 429 ? 'TooManyRequests' : '' };
    if (url.includes('/images?')) return { status: 200, json: [{ id: 'ocid1.image.ubuntu' }], text: '' };
    if (url.includes('/availabilityDomains?')) return { status: 200, json: [{ name: 'AD-1' }, { name: 'AD-2' }, { name: 'AD-3' }], text: '' };
    if (url.includes('/shapes?')) return { status: 200, json: [{ shape: 'VM.Standard.A1.Flex' }, ...(offers.some((ad) => url.includes('availabilityDomain=' + ad + '&')) ? [{ shape: 'VM.Standard.E2.1.Micro' }] : [])], text: '' };
    if (method === 'POST') {
      const ad = JSON.parse(body).availabilityDomain;
      const r = launch[ad] || { status: 500, text: '{"code":"InternalError","message":"Out of host capacity."}' };
      let json = null; try { json = JSON.parse(r.text); } catch {}
      return { status: r.status, json, text: r.text };
    }
    return { status: 404, json: null, text: '' };
  };
  return { call, calls, launches: () => calls.filter((c) => c.method === 'POST') };
}

(async () => {
  const w = await import(pathToFileURL(path.join(__dirname, '..', 'workers3', 'neo-vm', 'worker.js')).href);
  const quiet = { log: () => {} };

  console.log('existing VM');
  let o = oracle({ instances: [{ lifecycleState: 'RUNNING' }] });
  ok('a running VM: nothing launched, one read only', (await w.runOnce(CFG, o.call, quiet)) === 'exists' && o.calls.length === 1);
  o = oracle({ instances: [{ lifecycleState: 'STOPPED' }] });
  ok('a stopped VM is left alone (never a second VM)', (await w.runOnce(CFG, o.call, quiet)) === 'exists' && o.launches().length === 0);
  o = oracle({ instances: [{ lifecycleState: 'TERMINATED' }] });
  ok('only a terminated VM: asks again', (await w.runOnce(CFG, o.call, quiet)) === 'no-capacity' && o.launches().length === 3);

  console.log('asking');
  o = oracle();
  ok('no capacity anywhere: one launch per domain, then stops', (await w.runOnce(CFG, o.call, quiet)) === 'no-capacity' && o.launches().length === 3);
  o = oracle({ launch: { 'AD-2': { status: 200, text: '{"id":"ocid1.instance.new"}' } } });
  ok('capacity in AD-2: launched there, AD-3 never asked', (await w.runOnce(CFG, o.call, quiet)) === 'launched' && o.launches().length === 2);
  o = oracle({ launch: { 'AD-1': { status: 429, text: 'TooManyRequests' } } });
  ok('429 ends the round at once', (await w.runOnce(CFG, o.call, quiet)) === 'rate-limited' && o.launches().length === 1);
  o = oracle({ listStatus: 429 });
  ok('429 on the list: no launch', (await w.runOnce(CFG, o.call, quiet)) === 'rate-limited' && o.launches().length === 0);
  o = oracle({ launch: { 'AD-1': { status: 401, text: '{"code":"NotAuthenticated"}' } } });
  ok('any other error stops the round (no blind retries)', (await w.runOnce(CFG, o.call, quiet)) === 'error' && o.launches().length === 1);

  console.log('always free');
  const b = w.launchBody(CFG, 'AD-1', 'img');
  ok('A1.Flex at 1 OCPU / 6 GB', b.shape === 'VM.Standard.A1.Flex' && b.shapeConfig.ocpus === 1 && b.shapeConfig.memoryInGBs === 6);
  ok('100 GB boot, the existing subnet, public IP, the SSH key', b.sourceDetails.bootVolumeSizeInGBs === 100 && b.createVnicDetails.subnetId === CFG.subnet && b.createVnicDetails.assignPublicIp === true && b.metadata.ssh_authorized_keys === CFG.sshKey);
  ok('named neo-cortex (what the PC task looks for)', b.displayName === 'neo-cortex');

  console.log('the small VM');
  const m = w.launchBody(CFG, 'AD-2', 'img', w.SMALL);
  ok('E2.1.Micro, no shape config, its own name, 50 GB', m.shape === 'VM.Standard.E2.1.Micro' && !('shapeConfig' in m) && m.displayName === 'helios-micro' && m.sourceDetails.bootVolumeSizeInGBs === 50);
  ok('only the two Always Free shapes, disks together inside 200 GB', w.VMS.map((v) => v.shape).join() === 'VM.Standard.A1.Flex,VM.Standard.E2.1.Micro' && w.VMS.reduce((a, v) => a + v.bootGB, 0) <= 200);
  const small = (x) => x.launches().map((c) => JSON.parse(c.body)).filter((x) => x.displayName === 'helios-micro');
  o = oracle();
  let out = await w.runAll(CFG, o.call, quiet);
  ok('both asked; the small one only where it is offered', out['neo-cortex'] === 'no-capacity' && out['helios-micro'] === 'no-capacity' && o.launches().length === 4 && small(o).length === 1 && small(o)[0].availabilityDomain === 'AD-2');
  o = oracle({ offers: [] });
  out = await w.runAll(CFG, o.call, quiet);
  ok('offered nowhere: never launched', out['helios-micro'] === 'not-offered' && small(o).length === 0);
  o = oracle({ launch: { 'AD-1': { status: 401, text: '{}' } } });
  out = await w.runAll(CFG, o.call, quiet);
  ok('an error on the big one does not stop the small one', out['neo-cortex'] === 'error' && small(o).length === 1);
  const o2 = oracle();
  out = await w.runAll(CFG, async (me, u, bo) => { if (u.includes('displayName=neo-cortex')) throw new Error('network'); return o2.call(me, u, bo); }, quiet);
  ok('nor does a thrown one', out['neo-cortex'] === 'error' && small(o2).length === 1);
  o = oracle({ instances: [{ displayName: 'helios-micro', lifecycleState: 'RUNNING' }] });
  out = await w.runAll(CFG, o.call, quiet);
  ok('the small one exists: never a second, the big one still asked', out['helios-micro'] === 'exists' && small(o).length === 0 && o.launches().length === 3);

  console.log('the alert');
  const told = [], news = async (v, id) => { told.push(v.name + ' ' + id); };
  o = oracle({ launch: { 'AD-2': { status: 200, text: '{"id":"new"}' } } });
  await w.runAll(CFG, o.call, { ...quiet, news });
  ok('each claimed VM is told', told.join() === 'neo-cortex new,helios-micro new', told.join());
  const T = Date.parse('2026-12-29T00:00:00Z'), at = (min) => oracle({ instances: [{ id: 'x', displayName: 'helios-micro', lifecycleState: 'RUNNING', timeCreated: new Date(T - min * 60000).toISOString() }] });
  told.length = 0; await w.runAll(CFG, at(30).call, { ...quiet, news, now: T });
  ok('told again in its first hour', told.join() === 'helios-micro x', told.join());
  told.length = 0; await w.runAll(CFG, at(90).call, { ...quiet, news, now: T });
  ok('and not after it', told.length === 0);
  o = oracle({ launch: { 'AD-2': { status: 200, text: '{"id":"new"}' } } });
  out = await w.runAll(CFG, o.call, { ...quiet, news: async () => { throw new Error('down'); } });
  ok('a failed alert never undoes the claim', out['neo-cortex'] === 'launched' && out['helios-micro'] === 'launched');

  console.log('the daily cost check');
  const cost = async (items, status = 200) => { const t = [], asked = []; const r = await w.costCheck(CFG, async (m, u, bo) => { asked.push([m, u, JSON.parse(bo)]); return { status, json: { items }, text: '' }; }, { ...quiet, now: Date.parse('2026-12-30T16:00:05Z'), news: async (v, id) => { t.push(id + '|' + v.title + '|' + v.body); } }); return { r, t, asked }; };
  const line = (sku, amount, qty = 5) => ({ skuPartNumber: sku, skuName: 'name ' + sku, computedQuantity: qty, computedAmount: amount });
  let k = await cost([line('B91962', 0), line('B91961', 0)]);
  ok('free disk speed is told once, by a fixed key', k.r === 'free' && k.t.length === 1 && k.t[0].startsWith('disk-speed-free|'));
  ok('it reads seven days, grouped by part', k.asked[0][2].timeUsageStarted === '2026-12-23T00:00:00.000Z' && k.asked[0][2].timeUsageEnded === '2026-12-31T00:00:00.000Z' && k.asked[0][2].groupBy[0] === 'skuPartNumber');
  k = await cost([line('B91962', 0.05), line('B1', 0.02), line('B2', 0)]);
  ok('any charge is told, once a month, and never called free', k.r === 'charged' && k.t.length === 1 && k.t[0].startsWith('cost-2026-12|') && k.t[0].includes('$0.07'));
  k = await cost([line('B91961', 0)]); ok('no line for the disk speed yet: nothing is claimed', k.r === 'no-lines' && !k.t.length);
  k = await cost([], 500); ok('a failed read is an error, not good news', k.r === 'error' && !k.t.length);

  console.log('signature');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) + 'OCI_API_KEY\n';
  const key = await w.importKey(pem);
  ok('reads a PEM with Oracle\'s trailing OCI_API_KEY line', !!key);
  const url = 'https://iaas.us-phoenix-1.oraclecloud.com/20160918/instances';
  const body = JSON.stringify(b);
  const req = await w.signedRequest(CFG, key, 'POST', url, body);
  const auth = req.headers.authorization;
  const names = /headers="([^"]+)"/.exec(auth)[1].split(' ');
  ok('a POST signs date, target, host and the body headers', names.join(' ') === 'date (request-target) host x-content-sha256 content-type content-length');
  ok('keyId is tenancy/user/fingerprint', auth.includes('keyId="ocid1.tenancy.oc1..t/ocid1.user.oc1..u/aa:bb"'));
  ok('body hash is the sha256 of the body', req.headers['x-content-sha256'] === crypto.createHash('sha256').update(body).digest('base64'));
  const signing = names.map((n) => n === '(request-target)' ? '(request-target): post /20160918/instances' : n === 'host' ? 'host: iaas.us-phoenix-1.oraclecloud.com' : `${n}: ${req.headers[n]}`).join('\n');
  const sig = Buffer.from(/signature="([^"]+)"/.exec(auth)[1], 'base64');
  ok('the signature verifies with the public key', crypto.verify('sha256', Buffer.from(signing), publicKey, sig));
  ok('Host is left to the runtime', !('host' in req.headers));
  const g = await w.signedRequest(CFG, key, 'GET', url + '?compartmentId=x');
  ok('a GET signs only date, target, host', /headers="date \(request-target\) host"/.test(g.headers.authorization) && g.body === undefined);
  let threw = false; try { await w.importKey('not a key'); } catch { threw = true; }
  ok('a bad key fails loudly', threw);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
