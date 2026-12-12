/**
 * Picks the test suites a change can affect, for the quick check Claude Queue
 * runs after each queued task (CLAUDE_QUEUE_CHECK=changed). The full suite
 * takes ~8 minutes; the queue runs it in full at night instead.
 *
 * A suite is picked when its source names a changed file (its file name or
 * stem) or a folder the file sits in. A changed suite always runs itself.
 * Anything that could affect every suite (test tooling, package files, Shared/,
 * the root helpers) or a change git can't list means: run everything.
 *
 * StudyOS keeps its own suite in V1 (npm run test:studyos, ~20 s), which the
 * root suite never runs: a StudyOS change runs it too.
 *
 * Returns null for "run everything", else {files, picked, studyos}.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// Folder and file names too common to say which app a change belongs to.
const GENERIC = new Set([
  'v1', 'js', 'css', 'src', 'app', 'apps', 'lib', 'core', 'modules', 'public', 'scripts',
  'assets', 'images', 'img', 'docs', 'tools', 'data', 'index', 'main', 'utils', 'util',
  'styles', 'style', 'config', 'readme', 'test', 'tests', 'desktop', 'workers', 'worker',
  'package', 'package-lock', 'tsconfig',
]);
// Changes here can break any suite.
const EVERYTHING = [/^tests\/(?!.*\.test\.m?js$)/, /^package(-lock)?\.json$/, /^Shared\//,
  /^(dragsort|popups|scrollbar)\.js$/];

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

/** Files changed since `base` (committed or not), plus untracked ones. */
function changedFiles(base) {
  const lines = [
    git(['diff', '--name-only', base || 'HEAD']),
    git(['ls-files', '--others', '--exclude-standard']),
  ].join('\n');
  return [...new Set(lines.split('\n').map((l) => l.trim()).filter(Boolean))];
}

function keysFor(file) {
  const parts = file.split('/');
  const name = parts.pop();
  const stem = name.replace(/\.[^.]+$/, '');
  const keys = [];
  // A root file is a whole single-file app (index.html is TaskHub): always a key.
  if (!parts.length || !GENERIC.has(stem.toLowerCase())) keys.push(name);
  if (stem.length >= 4 && !GENERIC.has(stem.toLowerCase())) keys.push(stem);
  for (const dir of parts) if (dir.length >= 3 && !GENERIC.has(dir.toLowerCase())) keys.push(dir);
  return keys.map((k) => k.toLowerCase());
}

function selectSuites(suites, base) {
  let files;
  try { files = changedFiles(base); } catch { return null; }
  if (files.some((f) => EVERYTHING.some((re) => re.test(f)))) return null;

  const keys = new Set(files.flatMap(keysFor));
  const picked = suites.filter((f) => {
    if (files.includes(`tests/${f}`)) return true;
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8').toLowerCase();
    for (const k of keys) if (src.includes(k)) return true;
    return false;
  });
  const studyos = files.some((f) => /^V1\/(StudyOS|scripts)\//.test(f));
  return { files, picked, studyos };
}

module.exports = { selectSuites, changedFiles, keysFor };
