import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reviewGroupKey } from '../src/graph/review-groups.js';

test('Claude Code background jobs: the record is session history, the temp folder is reviewable, a clone there is kept', async () => {
  const { createDeterministicDemoEnvironment } = await import('../src/fixtures/demo-environment.js');
  const { ArtifactAtlasService } = await import('../src/atlas-service.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-jobs-'));
  let service = null;
  try {
    const demo = createDeterministicDemoEnvironment(root);
    const claudeHome = path.join(demo.homeDir, '.claude');
    const job = path.join(claudeHome, 'jobs', '127f11d3');
    const old = new Date('2026-08-08T10:00:00Z');
    const files = {
      record: 'parent-transcript.jsonl',
      state: 'state.json',
      script: path.join('tmp', 'run.sh'),
      query: path.join('tmp', 'q.sql'),
      built: path.join('tmp', 'dd', 'Build', 'Products', 'Debug', 'app.o'),
      fetched: path.join('tmp', 'dd', 'SourcePackages', 'checkouts', 'swift-crypto', 'Sources', 'x509', 'a.cc'),
      fetchedGit: path.join('tmp', 'dd', 'SourcePackages', 'checkouts', 'swift-crypto', '.git', 'HEAD'),
      secret: path.join('tmp', '.env'),
      cloneGit: path.join('tmp', 'myrepo', '.git', 'HEAD'),
      cloneSource: path.join('tmp', 'myrepo', 'notes.txt')
    };
    for (const rel of Object.values(files)) {
      const p = path.join(job, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, 'data '.repeat(40));
      fs.utimesSync(p, old, old);
    }
    service = new ArtifactAtlasService({ homeDir: demo.homeDir, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });
    await service.scanAndAnalyze({ bundlePath: demo.appBundles.claude.bundlePath });
    const of = (key) => {
      const a = service.activeState.artifacts.find((x) => x.canonicalPath === fs.realpathSync(path.join(job, files[key])));
      assert.ok(a, `${key} is listed`);
      return a;
    };
    for (const key of ['record', 'state']) {
      assert.equal(of(key).artifactType, 'SESSION_HISTORY', key);
      assert.equal(of(key).cleanupClassification, 'HIGH', key);
    }
    for (const key of ['script', 'query', 'built']) {
      assert.equal(of(key).artifactType, 'TEMP_FILE', key);
      assert.equal(of(key).cleanupClassification, 'REVIEW', `${key}: reviewable, never LOW`);
    }
    for (const key of ['fetched', 'fetchedGit']) {
      assert.equal(of(key).artifactType, 'DERIVED_DATA', key);
      assert.equal(of(key).cleanupClassification, 'REVIEW', key);
    }
    assert.equal(of('secret').cleanupClassification, 'PROTECTED', 'secrets stay protected in a job temp folder');
    assert.equal(of('cloneGit').cleanupClassification, 'PROTECTED', 'a clone\'s Git metadata stays protected');
    assert.equal(of('cloneSource').cleanupClassification, 'HIGH', 'a clone may hold work that was never pushed');

    // Grouped as one temp folder, whatever the job's ID
    const { parts } = reviewGroupKey(path.join(job, files.script), [claudeHome]);
    assert.deepEqual(parts, ['jobs', '*', 'tmp']);
  } finally {
    if (service) service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
