import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArtifactAtlasService } from '../src/atlas-service.js';

const DAY = 24 * 60 * 60 * 1000;
const SID = '0a1b2c3d-1111-4222-8333-444455556666';
const cannotLock = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

/** A made-up home with one finished Claude Code session, and the service that reads it. */
function home(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-edges-')));
  const homeDir = path.join(root, 'home');
  const service = new ArtifactAtlasService({ homeDir, platform: 'darwin', dbPath: path.join(root, 'a.sqlite'), quarantineRoot: path.join(root, 'vault') });
  t.after(() => {
    service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const write = (name, text = 'x'.repeat(200), daysAgo = 60) => {
    const file = path.join(homeDir, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    const at = new Date(Date.now() - daysAgo * DAY);
    fs.utimesSync(file, at, at);
    return file;
  };
  const session = (id, cwd, tool = []) =>
    write(
      `.claude/projects/shop/${id}.jsonl`,
      [
        { type: 'user', sessionId: id, cwd, timestamp: '2026-01-05T10:00:00.000Z', message: { role: 'user', content: 'Hello' } },
        { type: 'assistant', sessionId: id, cwd, timestamp: '2026-01-05T10:01:00.000Z', message: { role: 'assistant', content: tool } }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n')
    );
  const scan = (options) => service.scanAndAnalyze({ bundlePath: 'atlas-known:claude', ...options });
  return { homeDir, service, write, session, scan };
}

const oldLogs = ({ write }, n) => Array.from({ length: n }, (_, i) => write(`.claude/debug/${i}.txt`));

test('A confirmed cleanup whose files all vanished meanwhile moves nothing and says so, without an error', async (t) => {
  const h = home(t);
  const files = oldLogs(h, 3);
  await h.scan();
  const plan = h.service.prepareUnusedCleanup({ minDays: 30 });
  assert.equal(plan.count, 3);
  for (const file of files) fs.rmSync(file);
  const done = await h.service.executeUnusedCleanup({ token: plan.token });
  assert.deepEqual([done.batchId, done.movedCount, done.movedBytes, done.blockedCount], [null, 0, 0, 3]);
  // The confirmation was used all the same
  await assert.rejects(() => h.service.executeUnusedCleanup({ token: plan.token }), /CLEANUP_CONFIRMATION_EXPIRED/);
});

test('A hardlinked file counts once in the space a suggested cleanup frees', async (t) => {
  const h = home(t);
  const first = h.write('.claude/statsig/a.json');
  fs.linkSync(first, h.write('.claude/statsig/b.json').replace('b.json', 'c.json'));
  await h.scan();
  const { groups } = h.service.cleanupSuggestions({ minDays: 7 });
  const plan = h.service.prepareSuggestedCleanup({ minDays: 7, groupIds: groups.map((g) => g.id) });
  assert.deepEqual([plan.count, plan.bytes, plan.kinds.map((k) => k.bytes)], [3, 400, [400]]);
  const done = await h.service.executeUnusedCleanup({ token: plan.token });
  assert.deepEqual([done.movedCount, done.movedBytes], [3, 400]);
});

test('A file whose session began to run after the review stays, and is named', async (t) => {
  const h = home(t);
  const made = h.write('.claude/cache/made.bin');
  const other = h.write('.claude/cache/other.bin');
  h.session(SID, path.join(h.homeDir, 'shop'), [{ type: 'tool_use', id: 'w', name: 'Write', input: { file_path: made, content: 'x' } }]);
  const state = await h.scan();
  const ids = [made, other].map((file) => state.artifacts.find((a) => a.canonicalPath === file).id);
  const review = h.service.prepareCleanupReview(ids);
  assert.equal(review.totalEligibleCount, 2);
  for (const session of state.sessions) session.endedAt = new Date().toISOString();
  const moved = h.service.executeQuarantine({ artifactIds: ids, confirmationToken: review.confirmationToken });
  assert.deepEqual(moved.quarantinedEntries.map((e) => e.originalPath), [other]);
  assert.deepEqual(moved.blockedItems.map((b) => [b.canonicalPath, b.code]), [[made, 'SESSION_MAY_BE_RUNNING']]);
  assert.equal(moved.leftSinceReview, 1);
});

test('A session started in Documents does not make it a project to walk', async (t) => {
  const h = home(t);
  const letter = h.write('Documents/letter.txt');
  const own = h.write('shop/readme.txt');
  h.session(SID, path.join(h.homeDir, 'Documents'));
  h.session('1a1b2c3d-1111-4222-8333-444455556666', path.join(h.homeDir, 'shop'));
  const { artifacts } = await h.scan({ scanScope: { projectFolders: true } });
  const listed = new Set(artifacts.map((a) => a.canonicalPath));
  assert.deepEqual([listed.has(letter), listed.has(own)], [false, true]);
});

test('Of a day’s refreshes the last stays, and any after which files were moved', async (t) => {
  const h = home(t);
  h.session(SID, path.join(h.homeDir, 'shop'));
  const [file] = oldLogs(h, 1);
  const kept = () => h.service.sqliteStore.listScanSummaries(h.service.activeState.application.id, 99).map((s) => s.scanId);
  await h.scan();
  const first = await h.scan({ refresh: true });
  const second = await h.scan({ refresh: true });
  assert.deepEqual([kept().includes(first.scan.id), kept().includes(second.scan.id)], [false, true]);

  const id = second.artifacts.find((a) => a.canonicalPath === file).id;
  const review = h.service.prepareCleanupReview([id]);
  h.service.executeQuarantine({ artifactIds: [id], confirmationToken: review.confirmationToken });
  h.service.keepScanNumbers();
  const third = await h.scan({ refresh: true });
  assert.deepEqual([kept().includes(second.scan.id), kept().includes(third.scan.id)], [true, true]);
});

const CLINE = 'Library/Application Support/Cursor/User/globalStorage/saoudrizwan.claude-dev/tasks/1767000000000';
const clineTask = (text) => JSON.stringify([{ role: 'user', content: [{ type: 'text', text }] }]);

test('A record a definition finds and that cannot be opened is named, and says nothing about its format', cannotLock, async (t) => {
  const h = home(t);
  const locked = h.write(`${CLINE}/api_conversation_history.json`, clineTask('<task>Hi</task>'));
  fs.chmodSync(locked, 0);
  const { scan } = await h.scan({ bundlePath: 'atlas-known:cursor' });
  assert.deepEqual(scan.unreadableRecords, [locked]);
  assert.deepEqual(scan.definitionHealth.filter((d) => d.stale), []);
});

test('A record in a folder that cannot be entered is named and does not end the scan', cannotLock, async (t) => {
  const h = home(t);
  const record = h.session(SID, path.join(h.homeDir, 'shop'));
  const dir = path.dirname(record);
  // Its folder can be listed, and nothing in it looked at
  fs.chmodSync(dir, 0o444);
  try {
    const { scan, sessions } = await h.scan();
    assert.deepEqual([scan.unreadableRecords, sessions.length], [[record], 0]);
  } finally {
    fs.chmodSync(dir, 0o755);
  }
});
