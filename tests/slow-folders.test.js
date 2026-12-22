import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Scanner } from '../src/scanner/scanner.js';
import { PlatformServices, isOnlineOnly, isNotDownloaded } from '../src/platform/platform-services.js';
import { isBroadUserFolder } from '../src/platform/broad-folders.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';

function tree(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-slow-')));
  for (const f of files) {
    const p = path.join(root, ...f.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'x');
  }
  return root;
}
// Read at once: on a busy machine a real folder must not run into the short limit meant for the one that never answers
const list = async (dir) => fs.readdirSync(dir, { withFileTypes: true });
const never = () => new Promise(() => {});
const platformServices = new PlatformServices({ homeDir: path.join(os.tmpdir(), 'no-such-home') });
const names = (r) => r.rawEntries.map((e) => e.name).sort();

test('S1. A folder that never answers is skipped and named; the rest of the scan goes on', async () => {
  const root = tree(['a/1.txt', 'hangs/2.txt', 'z/3.txt', 'proj/node_modules/hangs/4.js', 'proj/node_modules/ok/5.js']);
  try {
    const seen = [];
    let live = 0;
    const timer = setInterval(() => (live += 1), 5);
    const scanner = new Scanner({ platformServices, listTimeoutMs: 400, listImpl: (d) => (path.basename(d) === 'hangs' && !d.includes('node_modules') ? never() : list(d)) });
    const r = await scanner.scan({ authorizedRoots: [root], projectRoots: [path.join(root, 'proj')], bulkDirectoryMode: 'measure', onProgress: (p) => seen.push(p.waiting) });
    clearInterval(timer);
    assert.equal(r.scan.status, 'COMPLETED');
    assert.deepEqual(names(r), ['1.txt', '3.txt']);
    assert.deepEqual(r.scan.slowFolders, [path.join(root, 'hangs')]);
    assert.equal(r.scan.measuredFileCount, 2);
    assert.ok(seen.includes(true), 'the window is told the scan is waiting');
    assert.ok(live > 3, 'the app answers meanwhile');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('S2. A disk that hangs again and again is left, so it cannot take every thread', async () => {
  const roots = ['one', 'two', 'three', 'four'].map((n) => tree([`${n}/a/1`, `${n}/b/2`, `${n}/c/3`, `${n}/d/4`]));
  try {
    let asked = 0;
    const scanner = new Scanner({ platformServices, listTimeoutMs: 20, listImpl: (d) => (/^[abcd]$/.test(path.basename(d)) ? (asked++, never()) : list(d)) });
    const r = await scanner.scan({ authorizedRoots: roots });
    assert.equal(r.scan.status, 'COMPLETED');
    assert.ok(asked <= 3, `gave up after ${asked}`);
    assert.ok(r.scan.slowFolders.includes(roots[3]), 'what was not looked at is named');
  } finally {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('S3. Cancel ends a scan that waits for a folder', async () => {
  const root = tree(['a/1.txt']);
  try {
    const controller = new AbortController();
    const scanner = new Scanner({ platformServices, listImpl: never });
    setTimeout(() => controller.abort(), 20);
    const t = Date.now();
    const r = await scanner.scan({ authorizedRoots: [root], signal: controller.signal });
    assert.equal(r.scan.status, 'CANCELLED');
    assert.ok(Date.now() - t < 2000);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('S4. A folder iCloud keeps online is not downloaded, and is not a permission problem', async () => {
  const root = tree(['a/1.txt', 'cloud/2.txt', 'p/.venv/cloud/3.py']);
  try {
    const refused = Object.assign(new Error('Resource deadlock avoided'), { code: 'EDEADLK' });
    let asked = 0;
    const scanner = new Scanner({ platformServices, listImpl: (d) => (path.basename(d) === 'cloud' ? Promise.reject(refused) : list(d)) });
    const r = await scanner.scan({ authorizedRoots: [root], projectRoots: [path.join(root, 'p')], bulkDirectoryMode: 'measure', onPermissionDenied: async () => (asked++, 'skip') });
    assert.deepEqual([r.scan.onlineOnly.folderCount, r.scan.permissionLimitations.length, asked], [2, 0, 0]);
    assert.deepEqual(names(r), ['1.txt']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  // Node has no name for the error on a Mac, where its number is 11; on Linux 11 is another error
  assert.equal(isNotDownloaded({ code: 'Unknown system error -11', errno: -11 }, 'darwin'), true);
  assert.equal(isNotDownloaded({ code: 'EAGAIN', errno: -11 }, 'linux'), false);
  const st = { size: 90000, blocks: 0 };
  assert.equal(isOnlineOnly(st, '/Users/me/Documents/a.mov', 'darwin'), true);
  assert.equal(isOnlineOnly(st, '/Users/me/Library/Mobile Documents/com~apple~CloudDocs/a.mov', 'darwin'), true);
  assert.equal(isOnlineOnly({ size: 90000, blocks: 176 }, '/Users/me/Documents/a.mov', 'darwin'), false);
  assert.equal(isOnlineOnly(st, '/Users/me/.codex/a.jsonl', 'darwin'), false);
  assert.equal(isOnlineOnly(st, '/home/me/Documents/a.mov', 'linux'), false);
});

test('S5. Folders where people keep everything are told apart from projects', () => {
  const home = '/Users/me';
  for (const p of ['Documents', 'Desktop', 'Downloads', 'documents/', 'Library/Mobile Documents/com~apple~CloudDocs', 'Library/CloudStorage/Dropbox',
    'Documents/Belgeler - Ada MacBook Pro', "Desktop/Desktop - Ada's iMac", 'Library/Mobile Documents/com~apple~CloudDocs/Documents \u2013 Mac mini']) {
    assert.equal(isBroadUserFolder(`${home}/${p}`, home), true, p);
  }
  for (const p of ['Documents/shop', 'dev', 'Documents/Belgeler - Ada MacBook Pro/shop', 'Documents/shop - v2', 'Documents/machine - learning', 'Library/CloudStorage/Dropbox/shop']) {
    assert.equal(isBroadUserFolder(`${home}/${p}`, home), false, p);
  }
  assert.equal(isBroadUserFolder('/Volumes/Backup', home), true);
  assert.equal(isBroadUserFolder('/Volumes/Backup/shop', home), false);
  assert.equal(isBroadUserFolder('C:\\Users\\me\\OneDrive - Contoso', 'C:\\Users\\me'), true);
  assert.equal(isBroadUserFolder('C:\\Users\\me\\source\\shop', 'C:\\Users\\me'), false);
});

test('S6. A session started in Documents does not make all of Documents read; its files still are', async () => {
  const home = tree(['Documents/private.txt', 'Documents/made.txt', 'Documents/shop/app.js']);
  const line = (type, payload) => JSON.stringify({ timestamp: '2026-11-02T10:00:00.000Z', type, payload });
  const docs = path.join(home, 'Documents');
  const day = path.join(home, '.codex', 'sessions', '2026', '11', '02');
  fs.mkdirSync(day, { recursive: true });
  const patch = { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c', input: '*** Begin Patch\n*** Add File: made.txt\n+x\n*** End Patch' };
  fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), [line('session_meta', { id: 'a', cwd: docs }), line('response_item', patch)].join('\n'));
  fs.writeFileSync(path.join(day, 'rollout-b.jsonl'), [line('session_meta', { id: 'b', cwd: path.join(docs, 'shop'), thread_source: 'subagent' })].join('\n'));
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: ':memory:', quarantineRoot: path.join(home, 'vault') });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: 'atlas-known:codex', scanScope: { projectFolders: true, dependencyFolders: false } });
    const found = state.artifacts.map((a) => path.relative(home, a.canonicalPath).split(path.sep).join('/')).filter((p) => p.startsWith('Documents')).sort();
    assert.deepEqual(found, ['Documents/made.txt', 'Documents/shop/app.js']);
    assert.deepEqual(state.scan.scope.projectFoldersLeftOut, [docs]);
    assert.notEqual(state.artifacts.find((a) => a.name === 'made.txt').cleanupClassification, 'LOW');
    assert.equal(state.sessions.find((s) => s.externalSessionId === 'b').startedByAgent, true);
    // Tool calls are not written to the database: nothing reads them back
    assert.equal(service.sqliteStore.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'operations'").get().n, 0);
  } finally {
    service.sqliteStore.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
