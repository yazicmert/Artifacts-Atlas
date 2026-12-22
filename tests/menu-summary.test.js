import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { createDeterministicDemoEnvironment } from '../src/fixtures/demo-environment.js';
import { buildMenuSummary, MENU_SUMMARY_FILE } from '../src/graph/menu-summary.js';

const scan = (day, bytes, extra = {}) => ({
  scanId: `s${day}`, scannedAt: `2026-01-${String(day).padStart(2, '0')}T12:00:00.000Z`, scope: 'a', cancelled: false,
  listedBytes: bytes, measuredBytes: 0, sessions: { 'secret-session': 5 }, kinds: {}, ...extra
});
const EMPTY = { heldBytes: 0, heldCount: 0, readyBytes: 0, scheduledBytes: 0, nextDueAt: null };

test('MS1. Only scans that counted the same things are compared, oldest first, and a cancelled one is left out', () => {
  const s = buildMenuSummary(
    [
      { name: 'Codex', bundleId: '/Applications/Codex.app', summaries: [scan(2, 10)] },
      { name: 'Claude Code', bundleId: 'com.anthropic.claudefordesktop', summaries: [scan(9, 999, { cancelled: true }), scan(8, 70, { measuredBytes: 30, removableBytes: 7 }), scan(6, 5000, { scope: 'b' }), scan(5, 60)] },
      { name: 'Never finished', summaries: [scan(3, 1, { cancelled: true })] }
    ],
    { ...EMPTY, heldBytes: 4, nextDueAt: '2026-01-20T00:00:00.000Z', entries: [{ originalPath: '/h/secret-file' }] }
  );
  assert.deepEqual(s.apps.map((a) => a.name), ['Claude Code', 'Codex'], 'newest scan first');
  const [claude, codex] = s.apps;
  assert.deepEqual([claude.bytes, claude.deltaBytes, claude.removableBytes], [100, 40, 7]);
  assert.deepEqual(claude.history.map((p) => p.bytes), [60, 100]);
  assert.deepEqual([codex.deltaBytes, codex.removableBytes], [null, null], 'nothing is said that is not known');
  assert.deepEqual([claude.bundleId, codex.bundleId], ['com.anthropic.claudefordesktop', null], 'a bundle identifier, never a path');
  assert.deepEqual(s.removable, { bytes: 7, apps: 1, onlyApp: 'Claude Code', unknownApps: 1 });
  assert.doesNotMatch(JSON.stringify(s), /secret/, 'no session and no file');
});

test('MS2. Many apps are counted, not listed, and what they have to remove is still added up', () => {
  const s = buildMenuSummary(Array.from({ length: 9 }, (_, i) => ({ name: `App ${i}`, summaries: [scan(i + 1, i, { removableBytes: 10 })] })), EMPTY);
  assert.deepEqual(s.removable, { bytes: 90, apps: 9, onlyApp: null, unknownApps: 0 });
  assert.deepEqual([s.apps.length, s.moreApps, s.apps[0].name], [6, 3, 'App 8']);
});

test('MS3. The numbers are written only while the summary is on, never for the sample, and hold no path', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-menu-')));
  const home = path.join(dir, 'home');
  const data = path.join(dir, 'data');
  const demo = createDeterministicDemoEnvironment(home);
  const file = path.join(data, MENU_SUMMARY_FILE);
  const start = async (options) => {
    const { server, shutdown, sessionToken } = createAtlasServer({ dataDir: data, menuSummaryDelayMs: 0, scheduledDeletions: false, ...options });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const call = (route, body) =>
      fetch(`http://127.0.0.1:${server.address().port}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
        body: JSON.stringify(body)
      });
    return { shutdown, call };
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 60));
  const written = async (test) => {
    for (let i = 0; i < 100; i++) {
      if (fs.existsSync(file)) {
        const s = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (test(s)) return s;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the summary was not written: ' + (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 'no file'));
  };
  let running = null;
  try {
    running = await start({ sandboxRoot: path.join(dir, 'sample') });
    assert.equal((await running.call('/api/settings/menu-bar', { on: 'yes' })).status, 400);
    await running.call('/api/settings/menu-bar', { on: true });
    await settled();
    assert.equal(fs.existsSync(file), false, 'sample data is never shown in the menu bar');
    await running.call('/api/settings/menu-bar', { on: false });
    await running.shutdown();
    running = null;

    running = await start({ homeDir: demo.homeDir });
    const { call } = running;
    const { bundlePath } = demo.appBundles.claude;
    assert.equal((await call('/api/scan/start', { bundlePath })).status, 200);
    await settled();
    assert.equal(fs.existsSync(file), false, 'off by default');

    await call('/api/settings/menu-bar', { on: true });
    const first = await written((s) => s.apps.length === 1);
    assert.ok(first.apps[0].bytes > 0 && first.apps[0].removableBytes > 0);
    assert.equal(first.quarantine.heldCount, 0);
    assert.doesNotMatch(JSON.stringify(first), /[\\/]/, 'no path');

    // Moving files changes both numbers
    const { artifactIds } = await (await call('/api/selection/resolve', { kind: 'safe' })).json();
    const { review } = await (await call('/api/cleanup/review', { artifactIds })).json();
    assert.equal((await call('/api/cleanup/quarantine', { artifactIds, confirmationToken: review.confirmationToken })).status, 200);
    const second = await written((s) => s.quarantine.heldCount > 0);
    assert.ok(second.apps[0].removableBytes < first.apps[0].removableBytes);

    await call('/api/settings/menu-bar', { on: false });
    await settled();
    assert.equal(fs.existsSync(file), false, 'turned off, the numbers go too');
  } finally {
    await running?.shutdown();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
