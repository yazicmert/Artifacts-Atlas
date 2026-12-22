import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { createDeterministicDemoEnvironment } from '../src/fixtures/demo-environment.js';
import { buildMenuSummary, keepMenuUpdate, MENU_SUMMARY_FILE, readMenuUpdate, writeMenuSummary } from '../src/graph/menu-summary.js';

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

test('MS4. A newer version is kept as a version number and nothing else, without touching the sizes', () => {
  assert.equal(buildMenuSummary([], EMPTY).update, null);
  assert.equal(buildMenuSummary([], EMPTY, { update: 'v0.37.0' }).update, '0.37.0');
  assert.equal(buildMenuSummary([], EMPTY, { update: '/Users/someone/secret' }).update, null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-menu-'));
  const file = path.join(dir, MENU_SUMMARY_FILE);
  try {
    keepMenuUpdate(dir, '0.37.0');
    assert.equal(fs.existsSync(file), false, 'no file is made for it: the summary may be off');
    assert.equal(readMenuUpdate(dir), null);
    const before = buildMenuSummary([{ name: 'Codex', summaries: [scan(2, 10)] }], EMPTY, { now: 0 });
    writeMenuSummary(dir, before);
    keepMenuUpdate(dir, '0.37.0');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...before, update: '0.37.0' });
    assert.equal(readMenuUpdate(dir), '0.37.0');
    keepMenuUpdate(dir, null);
    assert.equal(readMenuUpdate(dir), null);
    fs.writeFileSync(file, '{"version":1,"upd');
    assert.equal(readMenuUpdate(dir), null, 'half a file says nothing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MS5. The mark follows the update check: kept between runs, gone after the update and when the check is off', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-menu-')));
  const data = path.join(dir, 'data');
  const file = path.join(data, MENU_SUMMARY_FILE);
  const demo = createDeterministicDemoEnvironment(path.join(dir, 'home'));
  let latest = 'v0.37.0';
  let requests = 0;
  let running = null;
  const start = async (appVersion) => {
    const lines = [];
    const atlas = createAtlasServer({
      dataDir: data, homeDir: demo.homeDir, menuSummaryDelayMs: 0, scheduledDeletions: false, appVersion, shellWrite: (l) => lines.push(l),
      updateFetch: async () => {
        requests += 1;
        if (!latest) throw new Error('offline');
        return { ok: true, status: 200, json: async () => ({ tag_name: latest }) };
      }
    });
    await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
    const call = async (route, body) =>
      (
        await fetch(`http://127.0.0.1:${atlas.server.address().port}${route}`, {
          method: body ? 'POST' : 'GET',
          headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': atlas.sessionToken },
          body: body && JSON.stringify(body)
        })
      ).json();
    running = { shutdown: atlas.shutdown, call, told: () => JSON.parse(lines.at(-1).slice(lines.at(-1).indexOf('{'))).update };
    return running;
  };
  const kept = () => readMenuUpdate(data);
  const until = async (test) => {
    for (let i = 0; i < 100 && !test(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(test());
  };
  try {
    let app = await start('0.36.0');
    await app.call('/api/settings/menu-bar', { on: true });
    await until(() => fs.existsSync(file));
    // What the page says does not count, only what the check found
    assert.equal((await app.call('/api/shell', { update: '9.9.9' })).update, null);
    assert.equal(requests, 0, 'the menus never ask GitHub themselves');
    await app.call('/api/update');
    assert.deepEqual([kept(), app.told(), (await app.call('/api/shell', {})).update], ['0.37.0', '0.37.0', '0.37.0']);
    await app.shutdown();

    // The next start knows it before it has asked, and still does when it cannot ask
    latest = null;
    app = await start('0.36.0');
    assert.equal((await app.call('/api/shell', {})).update, '0.37.0');
    const offline = (await app.call('/api/update')).update;
    assert.deepEqual([offline.updateAvailable, offline.latestVersion, offline.error], [true, '0.37.0', 'NETWORK_ERROR']);
    // Turned off, the mark goes at once; what was found before does not come back with the check
    await app.call('/api/update', { enabled: false });
    assert.deepEqual([kept(), app.told()], [null, null]);
    assert.equal((await app.call('/api/update', { enabled: true })).update.updateAvailable, false);
    assert.equal(kept(), null);
    latest = 'v0.37.0';
    await app.call('/api/update', { enabled: true });
    assert.equal(kept(), '0.37.0');
    await app.shutdown();

    // After the update the file still names what is now running: no mark, and the file is put right
    latest = null;
    app = await start('0.37.0');
    assert.equal((await app.call('/api/shell', {})).update, null);
    await app.call('/api/settings/menu-bar', { on: true });
    await until(() => kept() === null);
    await app.shutdown();

    // A release that was taken back is not kept
    keepMenuUpdate(data, '0.38.0');
    latest = 'v0.37.0';
    app = await start('0.37.0');
    assert.equal((await app.call('/api/shell', {})).update, '0.38.0');
    await app.call('/api/update');
    assert.deepEqual([kept(), (await app.call('/api/shell', {})).update], [null, null]);
  } finally {
    await running?.shutdown();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
