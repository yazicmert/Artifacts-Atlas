import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { filesSorted, finishUpdateView, paceOf, startUpdateView, updateDone, updateStatus } from '../src/ui/public/update-animation.js';
import { fieldOf, fileLayout, filesFor, sortGroups, versionOf } from '../src/ui/public/update/layout.js';
import { DONE, REST_BREATH, donePose, driftPose, dropPose, flightPose, flightTime, restPose, waitingBreath, waitingPose } from '../src/ui/public/update/motion.js';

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
  assert.equal(updateStatus({ phase: 'downloading', received: 21e6, total: 42.3e6 }), 'Downloading… 49% of 42 MB');
  assert.equal(updateStatus({ phase: 'downloading', received: 21e6, total: 42e6 }, 9000), 'Waiting for the connection… 50% of 42 MB');
  assert.equal(updateStatus({ phase: 'verifying' }, 9000), 'Checking the download…', 'only a download can stand still');
});

const WINDOWS = [[1280, 820], [560, 760], [1900, 700], [420, 520]];

test('The sorted picture is the one released versions end with, whose files the new version finds', () => {
  // Worked out with the code of 0.66.1. Who updates from it sees the first half drawn by that
  // version: a change here is a jump in the middle of their update
  for (const [n, w, h, scale, pinned] of [
    [67, 1280, 820, 1.2693, '48c0f8dfd42d29a1'],
    [67, 560, 760, 0.8501, 'e0e912ac77eea3dd'],
    [100, 1900, 700, 0.9845, '24619cf50b611703'],
    [102, 420, 520, 0.4422, 'f06e42c95704a1a2']
  ]) {
    const field = fieldOf(n, w, h);
    const places = field.files.map((f) => `${f.x.toFixed(3)} ${f.y.toFixed(3)} ${f.row % 5}`).join('\n');
    assert.equal(field.scale.toFixed(4), String(scale));
    assert.equal(crypto.createHash('sha256').update(places).digest('hex').slice(0, 16), pinned, `${n} files in ${w} by ${h}`);
  }
});

test('The new version starts with the picture the old one ended with', () => {
  for (const [w, h] of WINDOWS) {
    const field = fieldOf(67, w, h);
    for (const file of field.files.slice(0, -1)) {
      const rest = restPose(file);
      assert.deepEqual(waitingPose(file, field.far, 1234, 0), rest, 'nothing moves any more as the app restarts');
      assert.deepEqual(donePose(file, field, 0), rest);
      assert.deepEqual(donePose(file, field, DONE.landed), rest, 'until the new file lands');
      const landed = flightPose(file, driftPose(file, 900), 1);
      for (const key of Object.keys(rest)) assert.ok(Math.abs(landed[key] - rest[key]) < 1e-6, `a flight ends in the place: ${key}`);
    }
    const { cx, cy } = field;
    assert.deepEqual(dropPose(field, DONE.drop[1]), { x: cx, y: cy, turn: 0, scale: 1, height: 0 }, 'its own file ends in the open place');
    assert.ok(dropPose(field, 0).y < -40 * field.scale, 'and comes from outside the window');
  }
  assert.equal(waitingBreath(777, 0), REST_BREATH);
});

test('No file jumps: from one picture to the next every one moves a little', () => {
  const field = fieldOf(67, 1280, 820);
  const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  for (const file of field.files.slice(0, -1)) {
    const start = driftPose(file, 900);
    assert.ok(far(flightPose(file, start, 0), start) < 1e-9, 'it sets off from where it drifted');
    const steps = flightTime(file) / 16;
    for (let i = 1; i <= steps; i += 1) assert.ok(far(flightPose(file, start, i / steps), flightPose(file, start, (i - 1) / steps)) < 26);
    for (let t = 16; t <= DONE.gather[1]; t += 16) assert.ok(far(donePose(file, field, t), donePose(file, field, t - 16)) < 62, `at ${t}`);
    assert.ok(far(donePose(file, field, DONE.gather[1]), { x: field.cx, y: field.cy }) < 1e-6, 'all end under the new file');
  }
});

test('The field closes in on the open place: the frame first, the newest last, each file once', () => {
  for (const n of [1, 2, 9, 10, 11, 67, 100, 260, 600]) {
    for (const [w, h] of WINDOWS) {
      const { order, files, step } = { ...fieldOf(n, w, h), ...fileLayout(n, w, h) };
      assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: n - 1 }, (_, i) => i), `${n}: all but the last`);
      if (n > 10) assert.deepEqual(order.slice(-8), Array.from({ length: 8 }, (_, i) => n - 9 + i));
      assert.ok(step > 0 && files.length === n);
    }
  }
  const { files } = fileLayout(67, 1232, 664);
  const [frame, ...inner] = sortGroups(files);
  const rows = files.map((f) => f.row);
  assert.ok(files.every((f, i) => ![Math.min(...rows), Math.max(...rows)].includes(f.row) || frame.includes(i)), 'the outer rows are the frame');
  assert.ok(inner.length >= 1);
});

test('Files wait inside the window, off the open place, and each near its own', () => {
  for (const [w, h] of WINDOWS) {
    const field = fieldOf(67, w, h);
    assert.deepEqual(fieldOf(67, w, h), field, 'always the same for the same size');
    const waiting = field.files.slice(0, -1).map((f) => f.from);
    assert.equal(new Set(waiting.map((p) => `${p.x} ${p.y}`)).size, 66);
    for (const p of waiting) {
      assert.ok(p.x > -20 && p.x < w + 20 && p.y > 0 && p.y < h - 92, 'never under the words');
      assert.ok(Math.hypot(p.x - field.cx, p.y - field.cy) > 95 * field.scale, 'the open place stays free');
      assert.ok(p.depth < 1, 'what waits lies behind what is sorted');
    }
    const ways = field.files.slice(0, -1).map((f) => Math.hypot(f.x - f.from.x, f.y - f.from.y)).sort((a, b) => a - b);
    assert.ok(ways[33] < Math.hypot(w, h) * 0.13, `ways are short: ${ways[33]}`);
  }
});

test('A quick download is caught up with soon, and sooner once the app restarts', () => {
  assert.ok(paceOf(66, false) * 66 <= 1500);
  assert.ok(paceOf(66, true) * 66 + 0.7 * Math.max(...fieldOf(67, 1280, 820).files.slice(0, -1).map(flightTime)) < 1500, 'done before a window on Windows closes itself');
  assert.equal(paceOf(1, false), 140, 'a slow one is not made to look quick');
  assert.ok(DONE.open[1] <= 3100, 'the first start is not held longer than before');
});

test('With less motion there is no opening, and without a version no view', async () => {
  const before = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    // There is no document here: drawing anything would throw
    assert.equal(await finishUpdateView('0.67.0', '0.66.1'), undefined);
    assert.equal(startUpdateView('latest', '0.66.1'), null);
    globalThis.window = { matchMedia: () => ({ matches: false }) };
    await assert.rejects(finishUpdateView('0.67.0', '0.66.1'), /document is not defined/);
  } finally {
    globalThis.window = before;
  }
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
