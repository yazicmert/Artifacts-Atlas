import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { bricksFor, bricksLaid, wallDone, wallLayout, wallStatus } from '../src/ui/public/update-wall.js';

test('One brick for every version: 0.43 has 43, 1.00 has 100, a patch adds none', () => {
  assert.deepEqual(['0.43.0', '0.43.1', '0.50.0', '1.0.0', 'v1.2.3', '0.0.1'].map(bricksFor), [43, 43, 50, 100, 102, 1]);
  assert.deepEqual(['', null, 'latest'].map(bricksFor), [null, null, null]);
  assert.equal(wallDone('0.44.0', '0.43.1'), '44 bricks, 1 more than 0.43.1');
  assert.equal(wallDone('0.43.1', '0.43.0'), '43 bricks');
  assert.equal(wallDone('0.44.0', null), '44 bricks');
});

test('Every wall has exactly its bricks and no hole, whatever the window', () => {
  for (const ratio of [0.5, 1.2, 1.7, 3]) {
    for (let n = 1; n <= 260; n += 1) {
      const wall = wallLayout(n, ratio);
      assert.equal(wall.length, n);
      const rows = new Map();
      for (const b of wall) rows.set(b.row, [...(rows.get(b.row) || []), b]);
      for (const [r, row] of rows) {
        assert.ok(Math.abs(row[0].x) < 1e-9 && Math.abs(row.at(-1).x + row.at(-1).w - 1) < 1e-9, `${n}: row ${r} reaches both sides`);
        row.slice(1).forEach((b, i) => assert.ok(b.w > 0 && Math.abs(b.x - row[i].x - row[i].w) < 1e-9));
        assert.ok(Math.abs(row[0].y - (1 - (r + 1) / rows.size)) < 1e-9, 'laid from the bottom');
      }
    }
  }
});

test('The wall says no more than the download did, and leaves the last brick to the new version', () => {
  const at = (received, phase = 'downloading') => bricksLaid(44, { phase, received, total: 1000 });
  assert.deepEqual([at(0), at(500), at(999), at(1000), at(0, 'verifying'), at(0, 'restarting')], [0, 21, 42, 43, 43, 43]);
  assert.equal(bricksLaid(44, { phase: 'downloading', received: 900, total: 0 }), 0, 'a size that is not known gives no progress');
  assert.equal(wallStatus({ phase: 'downloading', received: 999, total: 1000 }), 'Downloading… 99%');
  assert.equal(wallStatus({ phase: 'downloading', received: 5, total: 0 }), 'Downloading…');
});

test('The page is marked at the first start of a new version only, and once', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wall-'));
  const mark = async (pendingUpdate) => {
    if (pendingUpdate) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ pendingUpdate: { stagingDir: path.join(root, 'none'), ...pendingUpdate } }));
    const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sb'), dataDir: root, platform: 'darwin', liveHomeDir: path.join(root, 'home'), applicationDirs: [], appVersion: '0.44.0', appBundlePath: null, updateFetch: async () => { throw new Error('offline'); } });
    await new Promise((done) => atlas.server.listen(0, '127.0.0.1', done));
    try {
      const page = async () => (await (await fetch(`http://127.0.0.1:${atlas.server.address().port}/?token=${atlas.sessionToken}`)).text()).match(/<html[^>]*>/)[0];
      return [await page(), await page()];
    } finally {
      await atlas.shutdown();
    }
  };
  const plain = '<html lang="en">';
  try {
    assert.deepEqual(await mark(null), [plain, plain]);
    assert.deepEqual(await mark({ version: '0.44.0', from: '0.43.0' }), ['<html lang="en" class="is-opening" data-updated-to="0.44.0" data-updated-from="0.43.0">', plain]);
    assert.deepEqual(await mark(null), [plain, plain], 'not at the next start');
    // Written by a version that did not keep where it came from, or by hand
    assert.match((await mark({ version: '0.44.0' }))[0], /data-updated-from="">$/);
    assert.match((await mark({ version: '0.44.0', from: '"><script>' }))[0], /data-updated-from="">$/);
    assert.deepEqual(await mark({ version: '0.45.0', from: '0.44.0' }), [plain, plain], 'an update that did not finish');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
