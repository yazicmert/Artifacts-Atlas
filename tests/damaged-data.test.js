import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { createDeterministicDemoEnvironment } from '../src/fixtures/demo-environment.js';

const tempDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-damaged-')));

/** Runs `work` against a server on the data folder; `ask` calls its API. */
async function withServer(dataDir, work) {
  const atlas = createAtlasServer({ dataDir, liveHomeDir: path.join(dataDir, 'home'), simulateSystemOpen: true });
  await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
  const ask = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    return { status: res.status, ...(await res.json()) };
  };
  try {
    return await work(ask, atlas);
  } finally {
    await new Promise((resolve) => atlas.server.close(resolve));
    atlas.service.sqliteStore.close();
  }
}

test('A damaged database does not keep the window from opening: it is set aside, and the Quarantine comes back from its manifests', async () => {
  const dir = tempDir();
  try {
    const demo = createDeterministicDemoEnvironment(path.join(dir, 'sandbox'));
    const dbPath = path.join(dir, 'atlas-index.sqlite');
    const service = new ArtifactAtlasService({ homeDir: demo.homeDir, platform: 'darwin', dbPath, quarantineRoot: path.join(dir, 'quarantine-vault') });
    const state = await service.scanAndAnalyze({ bundlePath: demo.appBundles.claude.bundlePath });
    const artifactIds = state.artifacts.filter((a) => a.cleanupClassification === 'LOW').map((a) => a.id).slice(0, 2);
    const { confirmationToken } = service.prepareCleanupReview(artifactIds);
    service.executeQuarantine({ artifactIds, confirmationToken });
    const held = service.sqliteStore.listQuarantineEntries().map((e) => e.id).sort();
    assert.ok(held.length > 0);
    service.sqliteStore.close();
    for (const end of ['-wal', '-shm']) fs.rmSync(dbPath + end, { force: true });
    fs.writeFileSync(dbPath, 'not a database any more '.repeat(400));

    await withServer(dir, async (ask, atlas) => {
      const boot = await ask('/api/bootstrap');
      assert.equal(boot.status, 200, boot.error);
      atlas.service.cleanupEngine.reconcileManifests();
      assert.deepEqual(atlas.service.sqliteStore.listQuarantineEntries('QUARANTINED').map((e) => e.id).sort(), held);
    });
    assert.ok(fs.readFileSync(`${dbPath}.damaged`, 'utf8').startsWith('not a database'), 'the damaged file is kept');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Settings are replaced whole: a save that cannot be finished leaves the ones before', async () => {
  const dir = tempDir();
  const write = fs.writeFileSync;
  try {
    fs.mkdirSync(path.join(dir, 'home'));
    const file = path.join(dir, 'settings.json');
    await withServer(dir, async (ask) => {
      assert.equal((await ask('/api/permissions/home-folder-scan', { granted: true })).status, 200);
      const before = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.ok(before.homeScanConsentAt);
      // The disk is full: what is written stops halfway
      fs.writeFileSync = (target, data, ...rest) => {
        write(target, String(data).slice(0, 20), ...rest);
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      };
      const answer = await ask('/api/update', { enabled: false });
      fs.writeFileSync = write;
      assert.notEqual(answer.status, 200, 'the window is told');
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), before);
    });
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
  } finally {
    fs.writeFileSync = write;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
