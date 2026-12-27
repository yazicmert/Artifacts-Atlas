import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { searchFiles, searchWords } from '../src/graph/file-search.js';
import { buildMapLevel, levelMatches } from '../src/graph/map-levels.js';
import { createAtlasServer } from '../src/ui/server.js';

const file = (canonicalPath, more = {}) => ({
  id: `art:${canonicalPath}`,
  name: canonicalPath.split(/[\\/]/).pop(),
  canonicalPath,
  parentDir: canonicalPath.replace(/[\\/][^\\/]*$/, ''),
  sizeBytes: 1000,
  artifactType: 'CACHE',
  cleanupClassification: 'REVIEW',
  provenanceConfidence: 'UNKNOWN',
  sessionIds: [],
  ...more
});

test('Search finds a file whatever the case, the accents, the slashes and the order of the words', () => {
  const state = {
    artifacts: [
      file('/Users/sam/.app/logs/Görünüm raporu.md'.normalize('NFD')),
      file('/Users/sam/.app/cache/İSTANBUL.json'),
      file('C:\\Users\\sam\\AppData\\Roaming\\App\\logs\\main.log')
    ]
  };
  const names = (query) => searchFiles(state, { query }).results.map((n) => n.label.normalize('NFC')).sort();
  for (const query of ['Görünüm', 'gorunum', 'GÖRÜNÜM', 'raporu görünüm', '  logs   gorunum ']) assert.deepEqual(names(query), ['Görünüm raporu.md'], query);
  assert.deepEqual(names('istanbul'), ['İSTANBUL.json']);
  // A path as the window shows it, and with either slash
  assert.deepEqual(names('~/.app/cache'), ['İSTANBUL.json']);
  assert.deepEqual(names('app/logs/main'), ['main.log']);
  assert.deepEqual(names('app\\logs\\main'), ['main.log']);
  // Every word has to be there
  assert.deepEqual(names('gorunum main'), []);
  assert.deepEqual(searchWords('~/a  A ~'), ['/a', 'a', '~']);
  assert.equal(searchFiles(state, { query: '   ' }).total, 3, 'only blanks is no search');
});

test('A filtered level keeps the marks that hold a matching file, whatever their own label', () => {
  const cache = [file('/h/.app/cache/a.json', { cleanupClassification: 'LOW' }), file('/h/.app/cache/deep/b.json'), file('/h/.app/cache/deep/c.json', { cleanupClassification: 'HIGH' })];
  const logs = [file('/h/.app/logs/d.log')];
  const state = {
    application: { id: 'app', name: 'App' },
    artifacts: [...cache, ...logs],
    sessions: [],
    artifactGroups: [
      { id: 'cache', name: 'Caches', artifactType: 'CACHE', artifactIds: cache.map((a) => a.id) },
      { id: 'logs', name: 'Logs', artifactType: 'LOG', artifactIds: logs.map((a) => a.id) }
    ]
  };
  const root = buildMapLevel(state, 'root');
  assert.notEqual(root.nodes.find((n) => n.id === 'group:cache').riskCategory, 'LOW', 'the group is not called safe');
  const low = searchFiles(state, { risk: 'LOW' }).ids;
  assert.deepEqual(levelMatches(state, root, low), { 'group:cache': 1 });
  const inside = buildMapLevel(state, 'group:cache');
  assert.deepEqual(levelMatches(state, inside, low), { [cache[0].id]: 1 });
  assert.deepEqual(Object.values(levelMatches(state, inside, searchFiles(state, { query: 'deep' }).ids)), [2]);
  assert.deepEqual(levelMatches(state, root, []), {});
  assert.deepEqual(levelMatches(state, null, low), {});
});

test('Looking at another app, a folder scanned alone and a cancelled scan leave the shown scan right', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-shown-scan-'));
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot, dataDir: sandboxRoot, scheduledDeletions: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const call = async (p, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  const result = async (job) => {
    for (let i = 0; i < 800; i++) {
      const r = await call(`/api/scan/result?job=${job}`);
      if (!r.data.pending) return r;
      await new Promise((next) => setTimeout(next, 25));
    }
    return null;
  };
  const title = async () => (await call('/api/map/level', { levelId: 'root' })).data.level.breadcrumb[0].title;
  try {
    const apps = (await call('/api/bootstrap')).data.availableBundles;
    const pathOf = (name) => apps.find((b) => b.name === name).bundlePath;
    const { state } = (await call('/api/scan/start', { bundlePath: pathOf('Claude Code') })).data;

    // The picker names another app: nothing of the shown scan changes
    assert.equal((await call('/api/app/identify', { bundlePath: pathOf('Cursor') })).data.application.name, 'Cursor');
    assert.equal(await title(), 'Claude Code');

    // The answer to a search says which marks of the open level hold the matches; a level opened
    // while filtering says it too
    const found = (await call('/api/search', { risk: 'LOW', levelId: 'root' })).data;
    assert.ok(found.total > 0 && Object.keys(found.matches).length > 0);
    assert.deepEqual((await call('/api/map/level', { levelId: 'root', filter: { query: '', risk: 'LOW', origin: 'ALL' } })).data.level.matches, found.matches);
    assert.equal((await call('/api/map/level', { levelId: 'root' })).data.level.matches, undefined);
    // A file that is not on the open level can still be shown
    const id = found.results[0].id;
    assert.equal((await call('/api/graph/trace', { nodeId: id })).data.node.id, id);

    // Cancelled while it runs: the app shown stays
    const cancelled = (await call('/api/scan/start', { bundlePath: pathOf('Cursor'), background: true, artificialDelayMs: 20 })).data;
    await call('/api/scan/cancel', {});
    assert.equal((await result(cancelled.job)).data.error, 'SCAN_CANCELLED');
    assert.equal(await title(), 'Claude Code');

    // Another one started before the first has ended: each gets its own answer, in any order
    const first = (await call('/api/scan/start', { bundlePath: pathOf('Cursor'), background: true, artificialDelayMs: 20 })).data;
    const second = (await call('/api/scan/start', { bundlePath: pathOf('Codex CLI'), background: true })).data;
    assert.notEqual(first.job, second.job);
    assert.equal((await result(first.job)).data.error, 'SCAN_CANCELLED');
    assert.equal((await result(second.job)).data.state.application.name, 'Codex CLI');
    assert.equal(await title(), 'Codex CLI');

    // A folder by itself does not take the app of the scan before along
    const folder = path.join(fs.realpathSync(sandboxRoot), 'sandbox-home', 'only-this');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'x');
    const alone = (await call('/api/scan/start', { workspacePaths: [folder] })).data.state;
    assert.equal(alone.application, null);
    assert.equal(alone.scan.discoveredArtifactCount, 1);
    assert.ok(state.scan.discoveredArtifactCount > 1);
  } finally {
    await shutdown();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});
