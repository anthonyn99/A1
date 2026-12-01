'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { packageLauncher } = require('../Warden/warden-install.js');

const root = path.resolve(__dirname, '..');
const config = { repo: 'VedaCPatel/warden', ref: 'main', dir: 'Warden' };
const paths = fs.readdirSync(path.join(root, 'Warden'), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'));

function github({ sha = 'a'.repeat(40), missingFile, failLatest = false } = {}) {
  const treeSha = 'b'.repeat(40);
  const reads = [];
  return {
    reads,
    async fetch(url, { cache }) {
      assert.equal(cache, 'no-store');
      reads.push(url);
      if (url.endsWith('/commits/main')) {
        return failLatest ? new Response('', { status: 403 }) : Response.json({ sha, commit: { tree: { sha: treeSha } } });
      }
      if (url.endsWith('/git/trees/' + treeSha + '?recursive=1')) {
        return Response.json({ tree: paths.map(path => ({ type: 'blob', mode: '100644', path })) });
      }
      const prefix = 'https://raw.githubusercontent.com/' + config.repo + '/' + sha + '/';
      assert.ok(url.startsWith(prefix), url);
      const file = decodeURIComponent(url.slice(prefix.length));
      return file === missingFile
        ? new Response('', { status: 404 })
        : new Response(fs.readFileSync(path.join(root, file)));
    }
  };
}

function zipEntries(buffer) {
  let position = 0;
  const entries = new Map();
  while (buffer.readUInt32LE(position) === 0x04034b50) {
    assert.equal(buffer.readUInt16LE(position + 8), 0);
    const size = buffer.readUInt32LE(position + 18);
    const nameLength = buffer.readUInt16LE(position + 26);
    const start = position + 30;
    const name = buffer.toString('utf8', start, start + nameLength);
    const dataStart = start + nameLength + buffer.readUInt16LE(position + 28);
    entries.set(name, buffer.subarray(dataStart, dataStart + size).toString('utf8'));
    position = dataStart + size;
  }
  assert.equal(buffer.readUInt32LE(position), 0x02014b50);
  assert.equal(buffer.readUInt32LE(buffer.length - 22), 0x06054b50);
  return entries;
}

test('installer resolves main fresh, pins all files, and packages the complete runtime', async () => {
  for (const revision of ['a'.repeat(40), 'c'.repeat(40)]) {
    const mock = github({ sha: revision });
    const result = await packageLauncher(config, mock.fetch);
    assert.equal(result.sha, revision.slice(0, 8));
    assert.ok(mock.reads[0].endsWith('/commits/main'));
    const zip = zipEntries(Buffer.from(await result.zip.arrayBuffer()));
    const manifest = JSON.parse(zip.get('Warden/manifest.json'));
    assert.equal(result.version, manifest.version);
    assert.ok(zip.has('Warden/warden-apikey-panel.js'));
    assert.ok(zip.has('Warden/dragsort.js'));
    assert.ok(![...zip.keys()].some(path => /\/workers\/|\.test\.[cm]?js$|\.md$/.test(path)));
    for (const match of zip.get('Warden/popup.html').matchAll(/<script src="([^"]+)"/g)) {
      assert.ok(zip.has('Warden/' + match[1]), match[1]);
    }
    for (const imports of zip.get('Warden/background.js').matchAll(/importScripts\(([^)]+)\)/g)) {
      for (const file of imports[1].matchAll(/['"]([^'"]+)['"]/g)) assert.ok(zip.has('Warden/' + file[1]), file[1]);
    }
  }
});

test('installer rejects an incomplete download and does not use a stale fallback', async () => {
  const unavailable = github({ failLatest: true });
  await assert.rejects(packageLauncher(config, unavailable.fetch), /403/);
  assert.equal(unavailable.reads.length, 1);
  const incomplete = github({ missingFile: 'Warden/popup.js' });
  await assert.rejects(packageLauncher(config, incomplete.fetch), /404/);
});
