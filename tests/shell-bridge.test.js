import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createShellBridge, parseShellAction, SHELL_ACTIONS, SHELL_ACTION_PREFIX, SHELL_STATE_PREFIX, shellState } from '../src/ui/shell-bridge.js';
import { createAtlasServer } from '../src/ui/server.js';
import { createDeterministicDemoEnvironment } from '../src/fixtures/demo-environment.js';

const repoFile = (...p) => fs.readFileSync(new URL('../' + p.join('/'), import.meta.url), 'utf8');
const line = (action) => SHELL_ACTION_PREFIX + JSON.stringify(action);

test('SB1. Only the few known actions are taken from outside the window', () => {
  assert.deepEqual(parseShellAction(line({ action: 'quarantine', name: 'x' })), { action: 'quarantine', name: '' });
  assert.deepEqual(parseShellAction(line({ action: 'scan-app', name: 'Claude\u0007 Code' })), { action: 'scan-app', name: 'Claude  Code' });
  for (const bad of ['', 'quarantine', line({ action: 'purge' }), line({ action: 'scan-app' }), SHELL_ACTION_PREFIX + '{', line({ action: 'scan-app', name: 'x'.repeat(5000) })]) {
    assert.equal(parseShellAction(bad), null, bad.slice(0, 60));
  }
});

test('SB2. The menus get names and yes or no, whatever is passed', () => {
  const state = shellState({ recent: ['A', '', 'B', 'C', 'D'], scanning: 'A\nB', update: '1.2.3; rm', menuBar: 'yes', closing: true, prompt: 'secret' });
  assert.deepEqual(state, { version: 1, recent: ['A', 'B', 'C'], scanning: 'A B', update: null, menuBar: false, closing: true });
});

test('SB3. The state is written once per change, and an action waits a while for a window', () => {
  const lines = [];
  let time = 0;
  const bridge = createShellBridge({ write: (l) => lines.push(l), now: () => time });
  bridge.publish({ recent: ['A'] });
  bridge.publish({ recent: ['A'] });
  bridge.publish({ recent: ['B'] });
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => l.startsWith(SHELL_STATE_PREFIX) && !l.includes('\n')));
  const window = () => {
    const got = [];
    return { got, writeHead() {}, on() {}, write: (t) => t.startsWith('data:') && got.push(JSON.parse(t.slice(5)).action) };
  };
  bridge.receive(line({ action: 'wrapped' }));
  const first = window();
  bridge.connect(first);
  assert.deepEqual(first.got, ['wrapped']);
  const second = window();
  bridge.connect(second);
  bridge.receive(line({ action: 'settings' }));
  assert.deepEqual([first.got, second.got], [['wrapped'], ['settings']], 'the newest window, once');
  const late = createShellBridge({ write: () => {}, now: () => time });
  late.receive(line({ action: 'update' }));
  time = 120_000;
  const third = window();
  late.connect(third);
  assert.deepEqual(third.got, [], 'forgotten after a minute');
});

test('SB4. The menus offer the apps really scanned, never the sample, and the server answers only its launcher', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-shell-')));
  const demo = createDeterministicDemoEnvironment(path.join(dir, 'home'));
  const start = async (options) => {
    const atlas = createAtlasServer({ scheduledDeletions: false, ...options });
    await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${atlas.server.address().port}`;
    const headers = { 'Content-Type': 'application/json', 'X-Atlas-Token': atlas.sessionToken };
    return { ...atlas, base, headers, call: async (route, body) => (await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) })).json() };
  };
  let running = null;
  try {
    const lines = [];
    const last = () => JSON.parse(lines.at(-1).slice(SHELL_STATE_PREFIX.length));
    running = await start({ dataDir: path.join(dir, 'a'), sandboxRoot: path.join(dir, 'sample'), shellWrite: (l) => lines.push(l) });
    await running.call('/api/scan/start', { bundlePath: (await (await fetch(running.base + '/api/bootstrap', { headers: running.headers })).json()).availableBundles[0].bundlePath });
    assert.deepEqual((await running.call('/api/shell', { scanning: 'Sample' })).recent, []);
    assert.deepEqual([last().recent, last().scanning], [[], 'Sample']);
    running.shell.receive(line({ action: 'quarantine' }));
    assert.equal((await running.call('/api/shell', {})).lastAction, 'quarantine');
    await running.call('/api/settings/menu-bar', { on: true });
    assert.equal(last().menuBar, true);
    await running.shutdown();

    running = await start({ dataDir: path.join(dir, 'b'), homeDir: demo.homeDir, applicationDirs: [path.join(dir, 'none')], storePackagesDir: path.join(dir, 'none') });
    assert.equal((await fetch(running.base + '/api/shell/actions', { headers: running.headers })).status, 404, 'no launcher, no stream');
    await running.call('/api/scan/start', { bundlePath: 'atlas-known:claude' });
    // Neither is installed: an app that only left data can be scanned again too
    fs.mkdirSync(path.join(demo.homeDir, '.gemini'), { recursive: true });
    fs.writeFileSync(path.join(demo.homeDir, '.gemini', 'settings.json'), '{}');
    await running.call('/api/scan/start', { bundlePath: 'atlas-known:gemini' });
    const { recent } = await running.call('/api/shell', {});
    assert.equal(recent.length, 2, JSON.stringify(recent));
    assert.equal(recent[1].bundlePath, 'atlas-known:claude');
  } finally {
    await running?.shutdown();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('SB5. ArtifactAtlas.exe, the installer and the backend agree on names', () => {
  const backend = repoFile('packaging', 'windows', 'Backend.cs');
  const taskbar = repoFile('packaging', 'windows', 'Taskbar.cs');
  const known = [.../Known = new string\[\] \{ ([^}]*) \}/.exec(backend)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...known].sort(), [...SHELL_ACTIONS].sort());
  assert.ok(backend.includes(`"${SHELL_STATE_PREFIX}"`) && backend.includes(`"${SHELL_ACTION_PREFIX}{`));
  const id = /const string AppId = "([^"]+)"/.exec(taskbar)[1];
  const icons = repoFile('packaging', 'windows', 'ArtifactAtlas.iss').split('\n').filter((l) => l.startsWith('Name: "{auto'));
  assert.equal(icons.length, 2);
  for (const icon of icons) assert.ok(icon.includes(`AppUserModelID: "${id}"`), icon);
  // Every source file is compiled into the program
  const build = repoFile('scripts', 'package-windows.ps1');
  for (const file of fs.readdirSync(new URL('../packaging/windows/', import.meta.url)).filter((f) => f.endsWith('.cs'))) {
    assert.ok(build.includes(`packaging\\windows\\${file}`), file);
  }
});

test('SB6. A new version is only shown outside the window: compared with this copy, never fetched or installed there', () => {
  const swift = ['MenuBarSummary.swift', 'DockMenu.swift', 'ArtifactAtlasApp.swift'].map((f) => repoFile('Sources', 'ArtifactAtlasApp', f)).join('\n');
  const tray = repoFile('packaging', 'windows', 'Tray.cs');
  const launcher = repoFile('packaging', 'windows', 'Launcher.cs');
  assert.match(swift, /AppVersion\.newer\(found, than: running\)/);
  // The badge and both marks take the version only after that comparison
  assert.equal(swift.match(/badgeLabel/g).length, 1);
  for (const text of [tray, launcher]) assert.match(text, /UpdateMark\.Newer\([a-z]+\.Update, UpdateMark\.Running\(\)\)/);
  // Choosing it asks the window, like the Dock menu's item
  assert.match(swift, /target == \.update \{ dockMenu\.ask\("update"\) \}/);
  assert.match(tray, /Ask\(new ShellAction\("update", null\)\)/);
  assert.ok(SHELL_ACTIONS.includes('update'));
  for (const text of [swift, tray, launcher]) {
    assert.doesNotMatch(text, /api\.github|releases\/latest|\/api\/update|UNUserNotification|requestUserAttention|ShowBalloonTip|FlashWindow/);
  }
  // The same words on both
  const label = 'Artifact Atlas, update available';
  assert.ok(repoFile('Sources', 'ArtifactAtlasCore', 'Models', 'MenuBarIcon.swift').includes(`"${label}"`) && tray.includes(`"${label}"`));
  assert.ok(repoFile('Sources', 'ArtifactAtlasCore', 'Models', 'MenuSummary.swift').includes('"Version \\(version) is available"'));
  assert.ok(tray.includes('"Version " + version + " is available"'));
});
