import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildReviewGroups, reviewGroupKey, reviewGroupsForClient } from '../src/graph/review-groups.js';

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

test('review groups: files of several known places in one folder are told one by one, an unknown one is not hidden', () => {
  const root = path.join(path.sep, 'h', '.claude');
  const id = 'aaaaaaaa-1111-4111-8111-111111111111';
  const file = (rel, place) => ({ id: rel, name: path.basename(rel), canonicalPath: path.join(root, ...rel.split('/')), cleanupClassification: 'REVIEW', artifactType: 'UNKNOWN', sizeBytes: 1, sessionIds: [], ...(place ? { knownPlace: { id: place } } : {}) });
  const known = [file(`projects/shop/${id}/tool-results/a.txt`, 'claude-tool-results'), file(`projects/shop/${id}/tool-results/b.txt`, 'claude-tool-results'), file(`projects/shop/${id}/subagents/a.meta.json`, 'claude-transcript')];
  const state = (artifacts) => ({ application: { knownDataDirectories: [{ path: root, role: 'CONFIG' }] }, sessions: [], workspaces: [], operations: [], artifacts });
  const [group, ...more] = reviewGroupsForClient(buildReviewGroups(state(known))).groups;
  assert.equal(more.length, 0);
  assert.equal(group.kind, 'known');
  assert.deepEqual(group.several.map((s) => s.count), [2, 1]);
  assert.match(group.several[0].what, /tool calls/);
  assert.match(group.several[1].lose, /no longer go back/);
  const [mixed] = buildReviewGroups(state([...known, file(`projects/shop/${id}/other.bin`)])).groups;
  assert.deepEqual([mixed.kind, mixed.basis], ['partly', null]);
  assert.deepEqual(mixed.several.map((s) => s.count), [2, 1, 1]);
  assert.match(mixed.several.at(-1).what, /^Not recognised/);
  const [none] = buildReviewGroups(state([file(`projects/shop/${id}/other.bin`)])).groups;
  assert.deepEqual([none.kind, none.several], ['unrecognised', undefined]);
});
