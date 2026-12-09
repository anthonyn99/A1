// neo-vm (workers3/neo-vm): the worker that asks Oracle for Neo Cortex's free Arm VM every 15 minutes. A fake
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
function oracle({ instances = [], launch = {}, listStatus = 200 } = {}) {
  const calls = [];
  const call = async (method, url, body) => {
    calls.push({ method, url, body });
    if (method === 'GET' && url.includes('/instances?')) return { status: listStatus, json: listStatus === 200 ? instances : null, text: listStatus === 429 ? 'TooManyRequests' : '' };
    if (url.includes('/images?')) return { status: 200, json: [{ id: 'ocid1.image.ubuntu' }], text: '' };
    if (url.includes('/availabilityDomains?')) return { status: 200, json: [{ name: 'AD-1' }, { name: 'AD-2' }, { name: 'AD-3' }], text: '' };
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
