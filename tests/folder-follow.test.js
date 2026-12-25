import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FolderFollow, outermost } from '../src/monitoring/folder-follow.js';
import { changedSince } from '../src/graph/changed-files.js';
import { changesText, followText, mayRefresh } from '../src/ui/public/follow.js';
import { createAtlasServer } from '../src/ui/server.js';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-follow-')));
const until = async (what, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await what()) return true;
  return false;
};
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A follower whose events the test gives itself. */
function byHand(root, known, more = {}) {
  let tell;
  const follower = new FolderFollow({
    folders: [root],
    known: new Map(known),
    watch: (_dir, _options, listener) => {
      tell = listener;
      return { on() {}, close() {} };
    },
    settleMs: 100_000,
    ...more
  });
  return { follower, change: (...names) => { for (const n of names) tell('rename', n); follower.look(); return follower.summary(); } };
}

test('new, grown and gone files are counted by name and size, and Atlas\'s own moves are not', () => {
  const root = tmp();
  const at = (...p) => path.join(root, ...p);
  put(at('log', 'old.txt'), 'x'.repeat(10));
  put(at('log', 'same.txt'), 'x');
  const moved = at('moved.txt');
  const { follower, change } = byHand(root, [[at('log', 'old.txt'), 10], [at('log', 'same.txt'), 1], [moved, 5], [at('dir', 'a'), 1], [at('dir', 'b'), 1]], { isMoved: (p) => p === moved, leaveOut: [at('atlas')] });
  try {
    // A known file touched without another size, a file Atlas moved, its own folder, an empty file, a database's side file
    put(at('atlas', 'atlas.db'), 'mine');
    put(at('empty'), '');
    put(at('state.db-shm'), 'side');
    let s = change(path.join('log', 'same.txt'), 'moved.txt', path.join('atlas', 'atlas.db'), 'empty', 'state.db-shm');
    assert.deepEqual([s.newFiles, s.grownFiles, s.goneFiles, follower.hasChanges, s.lastChangeAt], [0, 0, 0, false, null]);

    put(at('log', 'old.txt'), 'x'.repeat(25));
    put(at('debug', 'n.txt'), 'x'.repeat(100));
    // A folder moved in as a whole is told as one change; a folder that went is too
    put(at('new', 'deep', 'f.txt'), 'x'.repeat(7));
    s = change(path.join('log', 'old.txt'), path.join('debug', 'n.txt'), 'new', 'dir');
    assert.deepEqual([s.newFiles, s.newBytes, s.grownFiles, s.grownBytes, s.goneFiles, s.mostIn, s.complete], [2, 107, 1, 15, 2, 'debug', true]);
    assert.deepEqual(follower.files().results.map((f) => [path.relative(root, f.path).split(path.sep).join('/'), f.deltaBytes, f.isNew]), [['debug/n.txt', 100, true], ['log/old.txt', 15, false], ['new/deep/f.txt', 7, true]]);

    // A new file that went again leaves nothing
    fs.rmSync(at('debug'), { recursive: true });
    assert.equal(change('debug').newFiles, 1);
    // The system lost count: said, never guessed
    assert.equal(change(null).complete, false);
  } finally {
    follower.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a link is never followed out of the folder', { skip: process.platform === 'win32' }, () => {
  const root = tmp();
  const outside = tmp();
  put(path.join(outside, 'secret'), 'x');
  fs.symlinkSync(outside, path.join(root, 'way-out'));
  const { follower, change } = byHand(root, []);
  try {
    assert.equal(change('way-out').newFiles, 0);
  } finally {
    follower.close();
    for (const d of [root, outside]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('folders inside others are followed once, and one that cannot be watched is named', () => {
  const a = path.join(path.sep, 'h', '.app');
  assert.deepEqual(outermost([path.join(a, 'x'), a, a, `${a}-two`]), [a, `${a}-two`]);
  const wsl = '\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude';
  const follower = new FolderFollow({ folders: [a, wsl], known: new Map(), watch: () => { throw new Error('ENOSPC'); } });
  assert.deepEqual(follower.summary().notFollowed.sort(), [a, wsl].sort());
  follower.close();
});

test('the list since the scan before comes from dates, and says so little about who as they do', () => {
  const file = (name, created, modified) => ({ id: name, name, canonicalPath: `/h/${name}`, sizeBytes: 10, createdAt: created, modifiedAt: modified, mtimeMs: Date.parse(modified) });
  const state = {
    growth: { previousScannedAt: '2026-10-02T00:00:00.000Z' },
    artifacts: [
      file('old', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
      file('edited', '2026-10-01T00:00:00Z', '2026-10-03T00:00:00Z'),
      file('made', '2026-10-04T00:00:00Z', '2026-10-04T00:00:00Z'),
      // Copied here later with its old date
      file('copied', '2026-10-05T00:00:00Z', '2020-01-01T00:00:00Z'),
      { ...file('away', '2026-10-05T00:00:00Z', '2026-10-05T00:00:00Z'), quarantined: true }
    ]
  };
  const r = changedSince(state);
  assert.deepEqual([r.total, r.newFiles, r.bytes, r.results.map((f) => [f.label, f.isNew])], [3, 2, 30, [['copied', true], ['made', true], ['edited', false]]]);
  assert.equal(changedSince({ ...state, growth: { previousScannedAt: null } }).since, null);
});

test('the window says what changed, and refreshes only when nobody is working in it', () => {
  const words = { formatBytes: (n) => `${n} B`, formatTime: () => '14:32' };
  const quiet = { newFiles: 0, newBytes: 0, grownFiles: 0, grownBytes: 0, goneFiles: 0, mostIn: null, complete: true };
  const follow = { on: true, since: 'x', ready: true, changes: { ...quiet, newFiles: 340, newBytes: 9, grownFiles: 1, grownBytes: 4, goneFiles: 2, mostIn: 'debug' } };
  assert.equal(followText(follow, words), 'Since 14:32: 340 new files (9 B), 1 file that grew by 4 B and 2 files gone, most of it in debug.');
  assert.equal(followText({ ...follow, changes: quiet }, words), 'Following changes since 14:32. Nothing new yet.');
  assert.match(changesText({ ...quiet, newFiles: 1, newBytes: 1, complete: false }, words.formatBytes), /^At least 1 new file \(/);
  assert.equal(followText({ ...follow, on: false }, words), '');
  assert.equal(mayRefresh({ follow, busy: false, idleMs: 0, focused: false }), true);
  assert.equal(mayRefresh({ follow, busy: false, idleMs: 5000, focused: true }), false);
  assert.equal(mayRefresh({ follow, busy: false, idleMs: 61_000, focused: true }), true);
  assert.equal(mayRefresh({ follow, busy: true, idleMs: 61_000, focused: false }), false);
  assert.equal(mayRefresh({ follow: { ...follow, ready: false }, busy: false, idleMs: 61_000, focused: false }), false);
});

test('following is off until turned on, sees a real new file, and a refresh keeps the user\'s own scan as the one compared with', async () => {
  const root = tmp();
  const home = path.join(root, 'home');
  const sid = '11111111-2222-4333-8444-888888888888';
  put(path.join(home, '.claude', 'projects', 'shop', `${sid}.jsonl`), JSON.stringify({ type: 'user', sessionId: sid, cwd: path.join(home, 'shop'), timestamp: '2026-10-01T10:00:00Z', message: { role: 'user', content: 'SECRET_PROMPT' } }) + '\n');
  const dataDir = path.join(root, 'data');
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sb'), dataDir, platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'apps')], followQuietMs: 0, followGapMs: 0 });
  try {
    await new Promise((r) => atlas.server.listen(0, '127.0.0.1', r));
    const call = async (method, p, body) => {
      const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}${p}`, { method, headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      return { status: res.status, ...(await res.json()) };
    };
    const follow = async () => { const r = await call('GET', '/api/follow'); assert.equal(r.status, 200, r.error); return r.follow; };
    // The sample is never followed
    assert.deepEqual([(await follow()).available, (await follow()).offer], [false, false]);
    await call('POST', '/api/permissions/home-folder-scan', { granted: true });
    const scan = () => call('POST', '/api/scan/start', { bundlePath: 'atlas-known:claude' });
    await scan();
    const mine = await scan();
    let f = await follow();
    assert.deepEqual([f.on, f.offer, f.since], [false, true, null]);
    assert.equal((await call('POST', '/api/follow', {})).status, 400);
    f = (await call('POST', '/api/follow', { on: true })).follow;
    assert.deepEqual([f.on, f.offer, f.ready, f.changes.newFiles, f.changes.notFollowed], [true, false, false, 0, []]);

    // The system needs a moment before it tells of changes
    await new Promise((r) => setTimeout(r, 1000));
    put(path.join(home, '.claude', 'debug', 'new.txt'), 'SECRET_CONTENT');
    assert.ok(await until(async () => (await follow()).changes.newFiles === 1), JSON.stringify(await follow()));
    assert.ok(await until(async () => (await follow()).ready));
    const files = await call('GET', '/api/follow/files');
    assert.deepEqual(files.now.results.map((x) => [x.name, x.isNew, x.sizeBytes]), [['new.txt', true, 14]]);
    assert.ok(!JSON.stringify([await follow(), files]).includes('SECRET_'));

    const refresh = async () => {
      assert.equal((await call('POST', '/api/scan/refresh', {})).status, 202);
      let r;
      assert.ok(await until(async () => !(r = await call('GET', '/api/scan/refresh')).pending));
      return r;
    };
    const one = await refresh();
    assert.equal(one.status, 200);
    assert.equal(one.state.scan.discoveredArtifactCount, mine.state.scan.discoveredArtifactCount + 1);
    // Compared with what the user's scan was compared with, not with that scan itself
    assert.equal(one.state.growth.previousScannedAt, mine.state.growth.previousScannedAt);
    assert.equal((await follow()).changes.newFiles, 0);
    const two = await refresh();
    assert.equal(two.state.growth.previousScannedAt, mine.state.growth.previousScannedAt);
    // Of a day's refreshes one is kept beside the two scans; the user's next scan is compared with their last
    assert.equal(two.state.growth.history.length, 3);
    assert.equal((await scan()).state.growth.previousScannedAt, mine.state.scan.completedAt);

    // Work on what is shown comes first
    assert.equal((await call('POST', '/api/scan/refresh', {})).status, 202);
    await call('POST', '/api/scan/refresh/cancel', {});
    let stopped;
    assert.ok(await until(async () => !(stopped = await call('GET', '/api/scan/refresh')).pending));
    assert.deepEqual([stopped.status, stopped.error], [409, 'SCAN_CANCELLED']);

    // Taken back: nothing is followed or refreshed any more
    await call('POST', '/api/permissions/home-folder-scan', { granted: false });
    assert.equal((await follow()).since, null);
    assert.equal((await call('POST', '/api/scan/refresh', {})).status, 409);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).follow, { on: true, asked: true });
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
