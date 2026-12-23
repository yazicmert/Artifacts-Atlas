import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CHECK_EVERY_CHOICES, checkApps, needsWindow, normalizeCheckEvery } from '../src/monitoring/background-check.js';
import { parseShellAction, SHELL_ACTION_PREFIX } from '../src/ui/shell-bridge.js';
import { createAtlasServer } from '../src/ui/server.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const run = (args, { endInputAtOnce = false } = {}) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', CLI, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    if (endInputAtOnce) child.stdin.end();
    child.on('exit', (code) => resolve({ code, output }));
  });

test('only the offered times count, and an app a system question could come up for is left to the window', async () => {
  assert.deepEqual(CHECK_EVERY_CHOICES.map(normalizeCheckEvery), [...CHECK_EVERY_CHOICES]);
  assert.deepEqual([1, -60, '60', null, Infinity].map(normalizeCheckEvery), [0, 0, 0, 0, 0]);
  const home = path.join(path.sep, 'Users', 'me');
  const mac = { platform: 'darwin', homeDir: home, hasFullDiskAccess: false };
  const container = path.join(home, 'Library', 'Containers', 'com.example.app');
  assert.equal(needsWindow([path.join(home, '.claude'), container], mac), true);
  assert.equal(needsWindow([container], { ...mac, hasFullDiskAccess: true }), false);
  assert.equal(needsWindow([path.join(home, '.claude'), path.join(home, 'Library', 'Application Support', 'X')], mac), false);
  assert.equal(needsWindow(['\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude'], { platform: 'win32', homeDir: 'C:\\Users\\me' }), true);
  assert.equal(needsWindow(['C:\\Users\\me\\.claude'], { platform: 'win32', homeDir: 'C:\\Users\\me' }), false);

  const seen = [];
  const apps = ['A', 'B', 'C', 'D'].map((name) => ({ name }));
  const r = await checkApps(apps, {
    needsWindow: (a) => a.name === 'B',
    scan: async (a) => { seen.push(a.name); if (a.name === 'A') throw new Error('EIO'); },
    isStopped: () => seen.length === 2
  });
  assert.deepEqual([seen, r], [['A', 'C'], { checked: ['C'], needWindow: ['B'], failed: ['A'] }]);
});

test('a row\'s new files are an action the window knows, with the app named', () => {
  assert.deepEqual(parseShellAction(`${SHELL_ACTION_PREFIX}{"action":"new-files","name":"Codex"}`), { action: 'new-files', name: 'Codex' });
  assert.equal(parseShellAction(`${SHELL_ACTION_PREFIX}{"action":"new-files"}`), null);
});

test('the check scans what was scanned before, keeps numbers only and leaves the user\'s own scan the one compared with', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-check-')));
  const home = path.join(root, 'home');
  const dataDir = path.join(root, 'data');
  const summaryFile = path.join(dataDir, 'menu-summary.json');
  const sid = '11111111-2222-4333-8444-888888888888';
  put(path.join(home, '.claude', 'projects', 'shop', `${sid}.jsonl`), JSON.stringify({ type: 'user', sessionId: sid, cwd: path.join(home, 'shop'), timestamp: '2026-10-01T10:00:00Z', message: { role: 'user', content: 'SECRET_PROMPT' } }) + '\n');
  const open = () => createAtlasServer({ dataDir, homeDir: home, platform: 'darwin', applicationDirs: [path.join(root, 'apps')], menuSummaryDelayMs: 0, scheduledDeletions: false, updateFetch: async () => { throw new Error('offline'); } });
  const check = (more) => run(['check', '--data-dir', dataDir, '--home', home, '--platform', 'darwin', '--watch-stdin'], more);
  let atlas = open();
  try {
    const listen = () => new Promise((r) => atlas.server.listen(0, '127.0.0.1', r));
    const call = async (p, body) => {
      const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}${p}`, { method: 'POST', headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, ...(await res.json()) };
    };
    await listen();
    const mine = await call('/api/scan/start', { bundlePath: 'atlas-known:claude' });
    // Without the summary there is nobody to tell, so nothing is scanned
    assert.equal((await check()).code, 3);
    assert.equal(fs.existsSync(summaryFile), false);

    await call('/api/settings/menu-bar', { on: true });
    assert.equal((await call('/api/settings/background-check', { everyMinutes: 5 })).status, 400);
    assert.equal((await call('/api/settings/background-check', { everyMinutes: 60 })).everyMinutes, 60);
    await new Promise((r) => setTimeout(r, 200));
    const before = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
    assert.deepEqual([before.check, before.apps[0].changed], [{ everyMinutes: 60, at: null, needWindow: [] }, null]);
    await atlas.shutdown();

    const settings = fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8');
    put(path.join(home, '.claude', 'debug', 'secret-name.txt'), 'x'.repeat(5000));
    for (let i = 0; i < 2; i++) {
      const done = await check();
      assert.deepEqual([done.code, done.output.trim()], [0, '']);
    }
    const text = fs.readFileSync(summaryFile, 'utf8');
    const after = JSON.parse(text);
    const [app] = after.apps;
    assert.deepEqual([app.changed.since, app.changed.newFiles, app.changed.newBytes], [mine.state.scan.completedAt, 1, 5000]);
    assert.equal(app.bytes, before.apps[0].bytes + 5000);
    assert.ok(Date.parse(after.check.at) > Date.parse(before.updatedAt));
    assert.ok(!/SECRET|secret-name|shop/.test(text));
    // The settings are the window's
    assert.equal(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'), settings);

    // The app closing its input ends it, with nothing half kept
    const stopped = await check({ endInputAtOnce: true });
    assert.equal(stopped.code, 0);
    assert.equal(fs.readFileSync(summaryFile, 'utf8'), text);

    // Two checks of a day leave one summary, and the next scan lists the new file
    atlas = open();
    await listen();
    const next = await call('/api/scan/start', { bundlePath: 'atlas-known:claude' });
    assert.equal(next.state.growth.previousScannedAt, mine.state.scan.completedAt);
    assert.equal(next.state.growth.history.length, 3);
    await new Promise((r) => setTimeout(r, 200));
    const now = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
    // Seen in the window now; when the last check was stays known
    assert.deepEqual([now.apps[0].changed, now.check.at], [null, after.check.at]);
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
