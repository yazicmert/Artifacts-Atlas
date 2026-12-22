import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { createDeterministicDemoEnvironment } from '../src/fixtures/demo-environment.js';
import { summarizeScanForHistory } from '../src/graph/scan-history.js';
import { SQLiteStore } from '../src/persistence/sqlite-store.js';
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
  assert.deepEqual([claude.since, claude.cleanedUp, claude.uncompared], ['2026-01-05T12:00:00.000Z', false, null]);
  assert.deepEqual([codex.deltaBytes, codex.since, codex.removableBytes, codex.uncompared], [null, null, null, 'FIRST_SCAN'], 'why there is nothing to say');
  assert.deepEqual([claude.bundleId, codex.bundleId], ['com.anthropic.claudefordesktop', null], 'a bundle identifier, never a path');
  assert.deepEqual(s.removable, { bytes: 7, apps: 1, onlyApp: 'Claude Code', unknownApps: 1 });
  assert.doesNotMatch(JSON.stringify(s), /secret/, 'no session and no file');
});

test('MS2. Many apps are counted, not listed, and what they have to remove is still added up', () => {
  const s = buildMenuSummary(Array.from({ length: 9 }, (_, i) => ({ name: `App ${i}`, summaries: [scan(i + 1, i, { removableBytes: 10 })] })), EMPTY);
  assert.deepEqual(s.removable, { bytes: 90, apps: 9, onlyApp: null, unknownApps: 0 });
  assert.deepEqual([s.apps.length, s.moreApps, s.apps[0].name], [6, 3, 'App 8']);
  const sizes = buildMenuSummary([5, 90, 40].map((bytes, i) => ({ name: `App ${i}`, summaries: [scan(i + 1, bytes)] })), EMPTY);
  assert.deepEqual(sizes.apps.map((a) => a.bytes), [90, 40, 5], 'the largest first, whichever was scanned last');
});

test('MS6. The change is the one over the last month, so scanning twice does not hide it', () => {
  const row = (...summaries) => buildMenuSummary([{ name: 'A', summaries }], EMPTY).apps[0];
  const at = (iso, bytes, extra) => scan(1, bytes, { scannedAt: iso, ...extra });
  const twice = row(at('2026-02-10T13:00:00.000Z', 50), at('2026-02-10T12:00:00.000Z', 50), at('2026-01-20T12:00:00.000Z', 40), at('2025-11-01T12:00:00.000Z', 1));
  assert.deepEqual([twice.deltaBytes, twice.since], [10, '2026-01-20T12:00:00.000Z']);
  assert.deepEqual(twice.history.map((p) => p.bytes), [40, 50, 50], 'the line covers the time the text names');
  // Nothing within a month: the scan before
  const late = row(at('2026-02-10T12:00:00.000Z', 50), at('2025-11-01T12:00:00.000Z', 1), at('2025-10-01T12:00:00.000Z', 9));
  assert.deepEqual([late.deltaBytes, late.since, late.history.length], [49, '2025-11-01T12:00:00.000Z', 2]);
  // Earlier scans that counted other things are named as the reason
  assert.equal(row(scan(3, 9, { scope: 'b' }), scan(2, 5)).uncompared, 'DIFFERENT_SCOPE');
  assert.equal(row(scan(3, 9), scan(2, 5, { cancelled: true })).uncompared, 'FIRST_SCAN');
  // A fall that is mostly the user's own cleanup is named; growth after one is growth
  assert.equal(row(scan(5, 60), scan(4, 100, { movedBytes: 30 }), scan(2, 100)).cleanedUp, true);
  assert.equal(row(scan(5, 60), scan(4, 100, { movedBytes: 5 })).cleanedUp, false);
  assert.equal(row(scan(5, 60, { movedBytes: 40 }), scan(4, 100)).cleanedUp, false, 'moved after the last scan: not yet in its size');
  assert.equal(row(scan(5, 160), scan(4, 100, { movedBytes: 30 })).cleanedUp, false);
  // Many scans keep the first and the last on the line
  const many = row(...Array.from({ length: 25 }, (_, i) => scan(28 - i, 100 - i)));
  assert.deepEqual([many.history.length, many.history[0].bytes, many.history.at(-1).bytes, many.deltaBytes], [12, 76, 100, 24]);
});

test('MS7. A row says what the size consists of, and what grew most', () => {
  const MB = 1024 * 1024;
  const parts = (sessions, projects, temp, models = 0, other = 0) => ({ parts: { sessions: sessions * MB, projects: projects * MB, temp: temp * MB, models, other: other * MB } });
  const row = (...summaries) => buildMenuSummary([{ name: 'A', summaries }], EMPTY).apps[0];
  const a = row(scan(9, 100 * MB, parts(60, 30, 10)), scan(5, 70 * MB, parts(50, 5, 15)), scan(2, 60 * MB));
  assert.deepEqual(a.parts, [{ id: 'sessions', bytes: 60 * MB }, { id: 'projects', bytes: 30 * MB }, { id: 'temp', bytes: 10 * MB }], 'only what is there, in one order');
  assert.deepEqual(a.grew, { id: 'sessions', bytes: 10 * MB, since: scan(5).scannedAt }, 'the most that grew besides project folders, from the first scan that says it');
  assert.equal(row(scan(9, 50 * MB, parts(50, 0, 0)), scan(5, 70 * MB, parts(50, 5, 15))).grew, null, 'nothing grew');
  const old = row(scan(9, 5));
  assert.deepEqual([old.parts, old.grew], [null, null], 'a scan from before this was kept');
});

test('MS9. The change is that of the leftovers, over about a week and a month, whatever a project does', () => {
  const GB = 1024 ** 3;
  const row = (...summaries) => buildMenuSummary([{ name: 'A', summaries }], EMPTY).apps[0];
  const at = (day, leftovers, projects, extra) => scan(day, (leftovers + projects) * GB, { scope: '--@5', parts: { sessions: leftovers * GB, projects: projects * GB, temp: 0, models: 0, other: 0 }, ...extra });
  // A project folder is counted now and was not before: only the rest is compared
  const a = row(at(28, 14, 49, { scope: 'PD@5' }), at(26, 13, 1), at(20, 12, 1), at(3, 10, 0));
  assert.deepEqual([a.bytes, a.leftoverBytes, a.deltaBytes, a.since], [63 * GB, 14 * GB, 4 * GB, scan(3).scannedAt]);
  assert.deepEqual(a.week, { deltaBytes: 2 * GB, since: scan(20).scannedAt, cleanedUp: false }, 'the scan nearest to a week before');
  assert.deepEqual(a.history.map((p) => p.bytes / GB), [10, 12, 13, 14], 'the line is of the same');
  // Other places read are other things counted, and a scan without parts says nothing of them
  assert.equal(row(at(28, 14, 0), at(20, 12, 0, { scope: '--@4' })).uncompared, 'DIFFERENT_SCOPE');
  assert.equal(row(at(28, 14, 0), at(20, 12, 0, { scope: '--@5+cline' })).uncompared, 'DIFFERENT_SCOPE');
  assert.equal(row(at(28, 14, 0), at(20, 12, 0, { parts: null })).uncompared, 'DIFFERENT_SCOPE');
  // Past the file limit the parts are not known: the whole size, and it is not called leftovers
  const whole = row(at(28, 14, 1, { parts: null }), at(20, 12, 1, { parts: null }));
  assert.deepEqual([whole.leftoverBytes, whole.deltaBytes, whole.uncompared], [null, 2 * GB, null]);
  // One scan is not told twice, and none that is not about a week old is called one
  assert.equal(row(at(28, 14, 0), at(21, 12, 0)).week, null);
  assert.equal(row(at(28, 14, 0), at(18, 12, 0), at(17, 11, 0, { scannedAt: '2026-01-17T18:00:00.000Z' })).week, null, 'less than a day apart, both would read the same');
  assert.equal(row(at(28, 14, 0), at(26, 12, 0), at(10, 12, 0)).week, null);
  // Files moved out of a project do not explain a fall of the leftovers
  const fell = (movedLeftoverBytes) => row(at(28, 4, 0), at(20, 14, 0, { movedBytes: 10 * GB, movedLeftoverBytes }), at(3, 14, 0));
  assert.deepEqual([fell(0).cleanedUp, fell(0).week.cleanedUp, fell(8 * GB).cleanedUp, fell(8 * GB).week.cleanedUp], [false, false, true, true]);
});

test('MS10. Many scans in a few days do not push the month out of what is kept', () => {
  const store = new SQLiteStore(':memory:');
  const from = Date.UTC(2026, 0, 1);
  const save = (days, n) => store.saveScanSummary({ scanId: `${days}-${n}`, applicationId: 'a', scannedAt: new Date(from + days * 86400000 + n * 60000).toISOString() });
  try {
    for (const day of [0, 20, 40]) for (const n of [1, 2]) save(day, n);
    for (let n = 0; n < 60; n++) save(60, n);
    const kept = store.listScanSummaries('a', 100).map((s) => s.scanId);
    assert.equal(kept.length, 52);
    assert.deepEqual(kept.slice(-2), ['40-2', '20-2'], 'the last of each day, for 45 days');
  } finally {
    store.close();
  }
});

test('MS8. The parts of a scan add up to its size, each physical file once', () => {
  const file = (name, sizeBytes, artifactType, extra = {}) => ({ canonicalPath: `/${name}`, name, physicalInodeKey: name, sizeBytes, artifactType, ...extra });
  const state = {
    scan: { id: 's', completedAt: scan(1).scannedAt, totalPhysicalBytes: 63, measuredPhysicalBytes: 100 },
    application: { id: 'a' },
    artifacts: [
      file('t', 1, 'SESSION_HISTORY'), file('l', 2, 'LOG'), file('c', 4, 'REGENERABLE_CACHE'), file('m', 8, 'MODEL_DATA'), file('u', 16, 'UNKNOWN'),
      file('p', 32, 'SESSION_HISTORY', { workspaceId: 'w' }), { ...file('p', 32, 'UNKNOWN'), canonicalPath: '/linked' }
    ]
  };
  const { parts, listedBytes, measuredBytes } = summarizeScanForHistory(state);
  assert.deepEqual(parts, { sessions: 1, projects: 132, temp: 6, models: 8, other: 16 });
  assert.equal(Object.values(parts).reduce((x, y) => x + y), listedBytes + measuredBytes);
  assert.equal(summarizeScanForHistory({ ...state, scan: { ...state.scan, truncated: true } }).parts, null);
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
    assert.equal(first.apps[0].uncompared, 'FIRST_SCAN');
    assert.equal(first.apps[0].parts.reduce((sum, p) => sum + p.bytes, 0), first.apps[0].bytes, 'the parts are the whole size');
    assert.equal(first.quarantine.heldCount, 0);
    assert.doesNotMatch(JSON.stringify(first), /[\\/]/, 'no path');

    // Moving files changes both numbers
    const { artifactIds } = await (await call('/api/selection/resolve', { kind: 'safe' })).json();
    const { review } = await (await call('/api/cleanup/review', { artifactIds })).json();
    assert.equal((await call('/api/cleanup/quarantine', { artifactIds, confirmationToken: review.confirmationToken })).status, 200);
    const second = await written((s) => s.quarantine.heldCount > 0);
    assert.ok(second.apps[0].removableBytes < first.apps[0].removableBytes);
    assert.equal(second.quarantine.waitingBytes, second.quarantine.heldBytes);
    assert.ok(Date.parse(second.quarantine.nextReadyAt) > Date.now(), 'when they may be emptied');
    // The next scan is smaller because of that
    await call('/api/scan/start', { bundlePath });
    const third = await written((s) => s.apps[0].deltaBytes !== null);
    assert.deepEqual([third.apps[0].cleanedUp, third.apps[0].deltaBytes < 0], [true, true]);

    await call('/api/settings/menu-bar', { on: false });
    await settled();
    assert.equal(fs.existsSync(file), false, 'turned off, the numbers go too');

    // An app scanned while the summary is off is known once it is on again
    assert.equal((await call('/api/scan/start', { bundlePath: demo.appBundles.cursor.bundlePath })).status, 200);
    await settled();
    assert.equal(fs.existsSync(file), false);
    await call('/api/scan/start', { bundlePath });
    await settled();
    await call('/api/settings/menu-bar', { on: true });
    const both = await written((s) => s.apps.length === 2);
    assert.equal(both.removable.unknownApps, 0);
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
