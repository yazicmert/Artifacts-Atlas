import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { fileLayout, filesFor, filesSorted, updateDone, updateStatus, versionOf } from '../src/ui/public/update-animation.js';

test('One file for every version: 0.43 has 43, 1.00 has 100, a patch adds none', () => {
  assert.deepEqual(['0.43.0', '0.43.1', '0.50.0', '1.0.0', 'v1.2.3', '0.0.1'].map(filesFor), [43, 43, 50, 100, 102, 1]);
  assert.deepEqual(['', null, 'latest'].map(filesFor), [null, null, null]);
  assert.deepEqual([5, 58, 100, 102].map(versionOf), ['0.5', '0.58', '1.0', '1.2']);
  assert.deepEqual([updateDone('0.43.1'), updateDone(''), updateDone(undefined)], ['Updated from 0.43.1', 'Updated', 'Updated']);
});

test('Every version has its own place, inside the window, and the newest lies in the middle', () => {
  for (const [w, h] of [[500, 900], [700, 420], [1200, 640], [2400, 700]]) {
    for (let n = 1; n <= 260; n += 1) {
      const { step, files } = fileLayout(n, w, h);
      assert.equal(files.length, n);
      assert.equal(new Set(files.map((f) => `${f.x} ${f.y}`)).size, n, `${n}: no place twice`);
      assert.deepEqual([files.at(-1).x, files.at(-1).y], [0, 0], `${n}: the newest is the middle`);
      for (const f of files) assert.ok((Math.abs(f.x) + 0.5) * step <= w / 2 + 1e-6 && (Math.abs(f.y) + 0.61) * step <= h / 2 + 1e-6, `${n}: inside`);
      const far = (f) => Math.hypot(f.x, f.y);
      if (n > 9) assert.ok(Math.max(...files.slice(-4).map(far)) <= Math.min(...files.slice(0, -4).map(far)) + 1e-9, `${n}: the newest lie around it`);
      assert.deepEqual(fileLayout(n, w, h).files, files, 'the new version starts with the same picture');
    }
  }
});

test('No more is sorted than was downloaded, and the last file is left to the new version', () => {
  const at = (received, phase = 'downloading') => filesSorted(44, { phase, received, total: 1000 });
  assert.deepEqual([at(0), at(500), at(999), at(1000), at(0, 'verifying'), at(0, 'restarting')], [0, 21, 42, 43, 43, 43]);
  assert.equal(filesSorted(44, { phase: 'downloading', received: 900, total: 0 }), 0, 'a size that is not known gives no progress');
  assert.equal(updateStatus({ phase: 'downloading', received: 999, total: 1000 }), 'Downloading… 99%');
  assert.equal(updateStatus({ phase: 'downloading', received: 5, total: 0 }), 'Downloading…');
});

test('The page is marked at the first start of a new version only, and once', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-update-'));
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
