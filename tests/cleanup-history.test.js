import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { createAtlasServer } from '../src/ui/server.js';
import { createDeterministicDemoEnvironment } from '../src/fixtures/demo-environment.js';
import { buildCleanupHistory, groupLeftOut } from '../src/graph/cleanup-history.js';
import { explainDecision } from '../src/graph/decision-factors.js';
import { normalizeQuarantineWaits } from '../src/cleanup/cleanup-engine.js';
import { reclaimableNow, spaceOutlook } from '../src/graph/reclaimable-space.js';
import { suggestionContext, whyNotSuggested } from '../src/graph/cleanup-suggestions.js';

const DAY = 86400000;

function sandbox() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-history-')));
  return { dir, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const ROOT = path.join(path.sep, 'h', '.claude');
const at = (...parts) => path.join(ROOT, ...parts);
const file = (p, extra = {}) => ({
  id: p, name: path.basename(p), canonicalPath: p, cleanupClassification: 'LOW', artifactType: 'CACHE', provenanceConfidence: 'INFERRED',
  modifiedAt: new Date(Date.now() - 40 * DAY).toISOString(), sizeBytes: 100, sessionIds: [], operationIds: [], ...extra
});
const stateOf = (artifacts) => ({
  application: { knownDataDirectories: [{ path: ROOT }] }, artifacts, sessions: [], workspaces: [], operations: [],
  scan: { id: 's', completedAt: new Date().toISOString() }
});
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

test('CH1. What became of earlier cleanups is told apart by folder: put back, made again, not made again', () => {
  const there = file(at('cache', 'a', '1'));
  const state = stateOf([there, file(at('logs', 'x', '2'))]);
  const h = buildCleanupHistory(state, [
    { originalPath: there.canonicalPath, status: 'QUARANTINED', quarantinedAt: ago(9) }, // there again
    { originalPath: at('cache', 'a', 'gone'), status: 'PURGED', quarantinedAt: ago(9) },
    { originalPath: at('cache', 'a', 'new'), status: 'QUARANTINED', quarantinedAt: ago(2) }, // too early to say
    { originalPath: at('cache', 'a', 'noted'), status: 'QUARANTINED', quarantinedAt: ago(3), neededAgainAt: ago(1) },
    { originalPath: at('logs', 'x', 'back'), status: 'RESTORED', quarantinedAt: ago(9), restoredAt: ago(8) },
    { originalPath: path.join(path.sep, 'elsewhere', 'y'), status: 'RESTORED', quarantinedAt: ago(9), restoredAt: ago(8) }
  ]);
  const cache = h.forPath(there.canonicalPath);
  assert.deepEqual([cache.moved, cache.putBack, cache.madeAgain, cache.quiet], [4, 0, 2, 1]);
  assert.equal(h.leftOut(there.canonicalPath), null, 'made again is only told, it leaves nothing out');
  assert.equal(h.leftOut(at('logs', 'x', '2')), 'put-back');
  assert.equal(h.forPath(path.join(path.sep, 'elsewhere', 'y')), null, 'outside the scanned folders nothing is said');
});

test('CH2. "Suggest again" counts until files are put back once more; a kept folder is left out', () => {
  const f = file(at('logs', 'x', '2'));
  const state = stateOf([f]);
  const back = (days) => [{ originalPath: at('logs', 'x', 'back'), status: 'RESTORED', quarantinedAt: ago(20), restoredAt: ago(days) }];
  const key = buildCleanupHistory(state, []).keyOf(f.canonicalPath);
  const again = { [key]: ago(5) };
  assert.equal(buildCleanupHistory(state, back(8), { suggestAgain: again }).leftOut(f.canonicalPath), null);
  assert.equal(buildCleanupHistory(state, back(2), { suggestAgain: again }).leftOut(f.canonicalPath), 'put-back');
  const kept = buildCleanupHistory(state, [], { kept: new Set([key]) });
  assert.equal(kept.leftOut(f.canonicalPath), 'kept');
  assert.deepEqual(groupLeftOut([f], kept).map((g) => [g.reason, g.count, g.bytes]), [['kept', 1, 100]]);
});

test('CH3. Earlier cleanups never make anything more removable: they only leave files out', () => {
  const risky = [
    file(at('projects', 'p', 's.jsonl'), { cleanupClassification: 'HIGH', artifactType: 'SESSION_HISTORY' }),
    file(at('settings.json'), { cleanupClassification: 'PROTECTED', artifactType: 'CONFIGURATION' }),
    file(at('odd', 'x', 'f'), { cleanupClassification: 'REVIEW', artifactType: 'UNKNOWN' }),
    file(at('cache', 'u', 'f'), { provenanceConfidence: 'UNKNOWN' }),
    file(at('cache', 'c', 'f'), { provenanceBasis: 'SHELL_OUTPUT' }),
    file(at('cache', 's', 'f'), { sessionIds: ['a', 'b'] })
  ];
  const state = stateOf([...risky, file(at('cache', 'ok', 'f'))]);
  // Every one of these folders was cleaned up before and nothing came back
  const history = buildCleanupHistory(state, state.artifacts.map((a) => ({ originalPath: `${a.canonicalPath}-old`, status: 'PURGED', quarantinedAt: ago(30) })));
  const context = suggestionContext(state, { history });
  assert.deepEqual(state.artifacts.filter((a) => !whyNotSuggested(a, context)).map((a) => a.id), [at('cache', 'ok', 'f')]);
  assert.deepEqual(risky.map((a) => whyNotSuggested(a, context)), ['high', 'protected', 'not-remade', 'origin', 'origin', 'shared']);
});

test('CH4. The reasons shown for a label are the ones the rules used', () => {
  const safe = file(at('cache', 'ok', 'f'));
  const command = file(at('cache', 'c', 'f'), { provenanceBasis: 'SHELL_OUTPUT', gitRepositoryRoot: ROOT, sessionIds: ['a', 'b'] });
  const record = file(at('projects', 'p', 's.jsonl'), { cleanupClassification: 'HIGH', artifactType: 'SESSION_HISTORY', provenanceConfidence: 'VERIFIED', modifiedAt: ago(0) });
  const state = stateOf([safe, command, record]);
  const say = (a) => explainDecision(a, { state });
  assert.equal(say(safe).suggested, true);
  assert.deepEqual(say(safe).against, []);
  assert.match(explainDecision(file(at('logs', 'x', 'f'), { cleanupClassification: 'REVIEW' }), { state }).against[0], /do not prove/);
  assert.match(say(safe).for.join(' '), /fills again by itself.*has not changed for 40 days/);
  assert.equal(say(command).suggested, false);
  assert.match(say(command).against.join(' '), /Only a command links it.*inside a Git repository.*2 sessions use it/);
  assert.match(say(record).suggestion, /High-risk files are never suggested/);
  assert.match(say(record).against.join(' '), /changed within the last day/);
});

test('CH6. Space to get back counts each file on disk once, and only what may go now', () => {
  const linked = { physicalInodeKey: '1:7' };
  const state = stateOf([
    file(at('cache', 'a', '1'), linked), file(at('cache', 'a', '2'), linked),
    file(at('cache', 'new', '3'), { modifiedAt: ago(0) }), // safe, only too recent to be suggested
    file(at('logs', 'x', '4')),
    file(at('odd', 'x', '5'), { cleanupClassification: 'REVIEW', artifactType: 'UNKNOWN' }),
    file(at('projects', 'p', '6'), { cleanupClassification: 'HIGH' }),
    file(at('cache', 'a', '7'), { quarantined: true })
  ]);
  const history = buildCleanupHistory(state, [{ originalPath: at('logs', 'x', 'back'), status: 'RESTORED', quarantinedAt: ago(9), restoredAt: ago(8) }]);
  const removable = reclaimableNow(state, { history });
  assert.deepEqual(removable, { count: 3, bytes: 200 });
  const outlook = spaceOutlook(removable, { count: 1, bytes: 300 }, { totalBytes: 10000, freeBytes: 1000 });
  assert.deepEqual([outlook.gainBytes, outlook.freeAfterBytes, outlook.growthPercent], [500, 1500, 50]);
  assert.equal(spaceOutlook(removable, { count: 0, bytes: 0 }, { totalBytes: 10000, freeBytes: 0 }).growthPercent, null);
  assert.equal(spaceOutlook(removable, { count: 0, bytes: 0 }, null).freeAfterBytes, null);
});

test('CH7. The server explains a file, shows space and suggests a folder again only by an id it listed', async () => {
  const box = sandbox();
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot: box.dir, dataDir: box.dir, scheduledDeletions: false });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { 'X-Atlas-Token': sessionToken, 'Content-Type': 'application/json' };
    const post = (url, body) => fetch(base + url, { method: 'POST', headers, body: JSON.stringify(body) });
    const boot = await (await fetch(`${base}/api/bootstrap`, { headers })).json();
    const claude = boot.availableBundles.find((b) => b.name === 'Claude Code');
    assert.ok(claude, 'the sample offers Claude');
    await post('/api/scan/start', { bundlePath: claude.bundlePath });
    const space = (await (await fetch(`${base}/api/insights/space`, { headers })).json()).space;
    assert.ok(space.removable.bytes > 0);
    assert.equal(space.disk, null, "the sample's files are never compared with the real disk");
    assert.equal((await post('/api/cleanup/suggest-again', { id: '/etc' })).status, 404);
    // The Quarantine's waits: only the offered ones, none under a week, kept for the next start
    const wait = (body) => post('/api/settings/quarantine-waits', body);
    for (const bad of [{ manualDays: 1 }, { manualDays: '7' }, { scheduledDays: 0 }, { scheduledDays: 90 }]) assert.equal((await wait(bad)).status, 400);
    const set = await (await wait({ manualDays: 60, scheduledDays: 14 })).json();
    assert.deepEqual([set.cleanup.waits.manualDays, set.cleanup.waits.scheduledDays], [60, 14]);
    assert.deepEqual([set.quarantine.minAgeDays, set.quarantine.scheduledDays], [60, 14]);
    const plan = (await (await post('/api/cleanup/unused/prepare', { preview: true })).json()).cleanup;
    assert.equal(plan.deleteAfterDays, 14);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(box.dir, 'settings.json'), 'utf8')).quarantineWaits, { manualDays: 60, scheduledDays: 14 });
  } finally {
    await shutdown();
    box.remove();
  }
});

test('CH5. A folder files were put back from is left out of both cleanups, until asked for again', async () => {
  const box = sandbox();
  try {
    const demo = createDeterministicDemoEnvironment(box.dir);
    const service = new ArtifactAtlasService({ homeDir: demo.homeDir, platform: 'darwin', dbPath: path.join(box.dir, 'a.sqlite'), quarantineRoot: path.join(box.dir, 'v') });
    try {
      const state = await service.scanAndAnalyze({ bundlePath: demo.appBundles.claude.bundlePath });
      const now = Date.now();
      const age = () => state.artifacts.forEach((a) => Object.assign(a, { modifiedAt: ago(60), accessedAt: ago(60) }));
      age();
      const before = service.cleanupSuggestions({ now });
      const plan = service.prepareSuggestedCleanup({ groupIds: before.groups.map((g) => g.id), now });
      const target = state.artifacts.find((a) => service.pendingUnusedCleanup.ids.includes(a.id) && a.cleanupClassification === 'LOW');
      assert.ok(plan.token && target);
      // The files were re-dated only in memory; the review compares with the disk
      Object.assign(target, { modifiedAt: fs.statSync(target.canonicalPath).mtime.toISOString() });
      const ready = service.prepareCleanupReview([target.id]);
      const moved = service.executeQuarantine({ artifactIds: [target.id], confirmationToken: ready.confirmationToken });
      assert.equal(moved.quarantinedEntries.length, 1);
      assert.deepEqual([moved.quarantine.readyCount, moved.quarantine.scheduledCount], [0, 0]);
      assert.equal(moved.quarantine.nextReadyAt, new Date(Date.parse(moved.quarantinedEntries[0].quarantinedAt) + 30 * DAY).toISOString());
      const later = service.quarantineView({ now: now + 31 * DAY });
      assert.deepEqual([later.readyCount, later.nextReadyAt], [1, null]);
      service.restoreQuarantineEntry({ entryId: moved.quarantinedEntries[0].id, conflictStrategy: 'FAIL_IF_EXISTS' });
      age();

      const after = service.cleanupSuggestions({ now });
      const left = after.leftOut.find((f) => f.reason === 'put-back');
      assert.equal(left.putBack, 1);
      service.prepareSuggestedCleanup({ groupIds: before.groups.map((g) => g.id), now });
      assert.ok(!service.pendingUnusedCleanup?.ids.includes(target.id), 'not by an id the window still holds either');
      const unused = service.prepareUnusedCleanup({ now });
      assert.ok(!service.pendingUnusedCleanup?.ids.includes(target.id));
      assert.ok(unused.leftOut.some((f) => f.id === left.id));
      assert.match(service.explainFile(target.id, { now }).suggestion, /You put files back/);
      // The user can still move it themselves
      Object.assign(target, { modifiedAt: fs.statSync(target.canonicalPath).mtime.toISOString() });
      assert.equal(service.prepareCleanupReview([target.id]).totalEligibleCount, 1);
      age();

      const choices = { suggestAgain: { [left.key]: new Date(Date.now() + 1000).toISOString() } };
      assert.equal(service.cleanupSuggestions({ now, choices }).leftOut.length, 0);
      service.prepareUnusedCleanup({ now, choices });
      assert.ok(service.pendingUnusedCleanup.ids.includes(target.id));
      assert.equal(service.explainFile('nothing', { now }), null);
    } finally {
      service.sqliteStore.close();
    }
  } finally {
    box.remove();
  }
});

test('CH8. The chosen wait decides what may be emptied; a confirmed list is held to a wait made longer meanwhile', async () => {
  assert.deepEqual(normalizeQuarantineWaits({ manualDays: 1, scheduledDays: 3 }), { manualDays: 30, scheduledDays: 7 });
  const box = sandbox();
  try {
    const demo = createDeterministicDemoEnvironment(box.dir);
    const service = new ArtifactAtlasService({ homeDir: demo.homeDir, platform: 'darwin', dbPath: path.join(box.dir, 'a.sqlite'), quarantineRoot: path.join(box.dir, 'v') });
    try {
      const state = await service.scanAndAnalyze({ bundlePath: demo.appBundles.claude.bundlePath });
      const ids = state.artifacts.filter((a) => a.cleanupClassification === 'LOW').slice(0, 1).map((a) => a.id);
      const review = service.prepareCleanupReview(ids);
      const [entry] = service.executeQuarantine({ artifactIds: ids, confirmationToken: review.confirmationToken }).quarantinedEntries;
      const at = (days) => Date.parse(entry.quarantinedAt) + days * DAY + 1000;
      assert.equal(service.preparePurge({ now: at(8) }).count, 0, '30 days unless chosen otherwise');
      service.setQuarantineWaits({ manualDays: 7 });
      assert.equal(service.preparePurge({ now: at(6) }).count, 0);
      const list = service.preparePurge({ now: at(8) });
      assert.equal(list.count, 1);
      service.setQuarantineWaits({ manualDays: 60 });
      assert.equal((await service.purgeQuarantine({ token: list.token, now: at(8) })).purgedCount, 0);
      assert.equal(service.quarantineView({ now: at(61) }).readyCount, 1);
      service.setQuarantineWaits({ manualDays: 7 });
      const again = service.preparePurge({ now: at(8) });
      assert.equal((await service.purgeQuarantine({ token: again.token, now: at(8) })).purgedCount, 1);
    } finally {
      service.sqliteStore.close();
    }
  } finally {
    box.remove();
  }
});
