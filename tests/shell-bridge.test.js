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
  assert.match(repoFile('Sources', 'ArtifactAtlasCore', 'Models', 'ShellRequest.swift'), /case \.update: return ShellRequest\("update"\)/);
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

/** A made-up Mac: apps as a user has them, whose own names differ from the picker's. */
function macWithApps(dir) {
  const home = path.join(dir, 'home');
  const apps = path.join(dir, 'Applications');
  const install = (folder, file, name, bundleId) => {
    const contents = path.join(folder, `${file}.app`, 'Contents');
    fs.mkdirSync(contents, { recursive: true });
    fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundleId}</string><key>CFBundleName</key><string>${name}</string></dict></plist>`);
    return path.join(folder, `${file}.app`);
  };
  const write = (...p) => {
    fs.mkdirSync(path.dirname(path.join(home, ...p)), { recursive: true });
    fs.writeFileSync(path.join(home, ...p), '{}');
  };
  write('.codex', 'config.json');
  write('.claude', 'settings.json');
  write('.cline', 'data', 'settings.json');
  write('.gemini', 'settings.json');
  write('Library', 'Application Support', 'Code', 'User', 'settings.json');
  return {
    home, apps, install,
    paths: {
      Claude: install(apps, 'Claude', 'Claude', 'com.anthropic.claudefordesktop'),
      Cline: 'atlas-known:cline',
      Code: install(apps, 'Visual Studio Code', 'Code', 'com.microsoft.VSCode'),
      Antigravity: install(apps, 'Antigravity', 'Antigravity', 'com.google.antigravity'),
      ChatGPT: install(apps, 'ChatGPT', 'ChatGPT', 'com.openai.codex')
    }
  };
}

test('SB7. Every app in the summary is found by the name on its row, wherever it is now', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-shell-')));
  const mac = macWithApps(dir);
  const data = path.join(dir, 'data');
  const start = async () => {
    const atlas = createAtlasServer({ scheduledDeletions: false, menuSummaryDelayMs: 0, platform: 'darwin', dataDir: data, homeDir: mac.home, applicationDirs: [mac.apps] });
    await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
    const headers = { 'Content-Type': 'application/json', 'X-Atlas-Token': atlas.sessionToken };
    const call = async (route, body) => (await fetch(`http://127.0.0.1:${atlas.server.address().port}${route}`, { method: 'POST', headers, body: JSON.stringify(body) })).json();
    return { ...atlas, call, find: async (name, bundleId) => (await call('/api/shell/app', { name, bundleId })).app?.bundlePath ?? null };
  };
  let running = null;
  try {
    running = await start();
    for (const bundlePath of Object.values(mac.paths)) assert.equal((await running.call('/api/scan/start', { bundlePath })).ok, true, bundlePath);
    await running.call('/api/settings/menu-bar', { on: true });
    const file = path.join(data, 'menu-summary.json');
    for (let i = 0; i < 200 && !fs.existsSync(file); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    const rows = JSON.parse(fs.readFileSync(file, 'utf8')).apps;
    assert.deepEqual(rows.map((r) => r.name), ['ChatGPT', 'Antigravity', 'Code', 'Cline', 'Claude']);
    assert.equal((await running.call('/api/shell', {})).recent.length, 3, 'the menus list fewer than the summary');
    await running.shutdown();

    // A row is chosen while nothing runs: a new backend knows them all
    running = await start();
    for (const row of rows) assert.equal(await running.find(row.name, row.bundleId), mac.paths[row.name], row.name);
    assert.equal(await running.find('Code'), mac.paths.Code, 'the Windows panel and the menus give a name only');
    assert.equal(await running.find('ChatGPT', 'com.openai.chat'), null, 'another app of that name is not taken for it');
    assert.equal(await running.find('Never scanned'), null);
    assert.equal(await running.find(''), null);
    assert.equal(await running.find({ a: 1 }), null);

    // Dropped on the window from elsewhere, so the picker does not list it
    const elsewhere = mac.install(path.join(dir, 'Downloads'), 'Notes AI', 'Notes AI', 'test.notes-ai');
    await running.call('/api/scan/start', { bundlePath: elsewhere });
    assert.equal(await running.find('Notes AI', 'test.notes-ai'), elsewhere);
    fs.rmSync(elsewhere, { recursive: true });
    assert.equal(await running.find('Notes AI', 'test.notes-ai'), null, 'gone');

    // Moved within the Applications folders: found by its bundle identifier
    const moved = path.join(mac.apps, 'ChatGPT Work.app');
    fs.renameSync(mac.paths.ChatGPT, moved);
    assert.equal(await running.find('ChatGPT', 'com.openai.codex'), null, 'a name the app list does not know has no identifier');
    fs.renameSync(moved, path.join(mac.apps, 'Codex.app'));
    assert.equal(await running.find('ChatGPT', 'com.openai.codex'), path.join(mac.apps, 'Codex.app'));

    // Offered by its data only, which is gone too
    fs.rmSync(path.join(mac.home, '.cline'), { recursive: true });
    assert.equal(await running.find('Cline'), null);
  } finally {
    await running?.shutdown();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('SB8. An app\'s row asks for a scan of that app on both systems, and one chosen before the backend ran still arrives', () => {
  const request = repoFile('Sources', 'ArtifactAtlasCore', 'Models', 'ShellRequest.swift');
  assert.match(request, /case \.app\(let name, let bundleId\): return ShellRequest\("scan-app", name: name, bundleId: bundleId\)/);
  assert.match(repoFile('Sources', 'ArtifactAtlasCore', 'Models', 'MenuSummaryView.swift'), /onOpen\(\.app\(name: app\.name, bundleId: app\.bundleId\)\)/);
  assert.match(repoFile('Sources', 'ArtifactAtlasApp', 'MenuBarSummary.swift'), /open\(\)\s+if let request = target\.request \{ dockMenu\.ask\(request\) \}/);
  // With new files the button leads to their list, in the window
  assert.match(request, /case \.newFiles\(let name, let bundleId\): return ShellRequest\("new-files", name: name, bundleId: bundleId\)/);
  assert.match(repoFile('packaging', 'windows', 'Tray.cs'), /some \? "Show New Files" : "Scan Again", false, delegate \{ Ask\(new ShellAction\(some \? "new-files" : "scan-app", name, app\.Twin\)\)/);

  // Windows: the line is read before the window has connected
  const bridge = createShellBridge({ write: () => {} });
  bridge.receive(line({ action: 'scan-app', name: 'ChatGPT' }));
  const got = [];
  bridge.connect({ writeHead() {}, on() {}, write: (t) => t.startsWith('data:') && got.push(JSON.parse(t.slice(5))) });
  assert.deepEqual(got, [{ action: 'scan-app', name: 'ChatGPT' }]);
});

test('SB9. Two apps of one name without identifiers, as on Windows, are never taken for each other', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-shell-twin-')));
  const data = path.join(dir, 'data');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const install = (where) => {
    const contents = path.join(dir, where, 'Notes AI.app', 'Contents');
    fs.mkdirSync(contents, { recursive: true });
    fs.writeFileSync(path.join(contents, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleName</key><string>Notes AI</string></dict></plist>');
    return path.dirname(contents);
  };
  const places = [install('One'), install('Two')];
  const atlas = createAtlasServer({ scheduledDeletions: false, menuSummaryDelayMs: 0, platform: 'darwin', dataDir: data, homeDir: home, applicationDirs: [path.join(dir, 'none')] });
  await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
  const headers = { 'Content-Type': 'application/json', 'X-Atlas-Token': atlas.sessionToken };
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${atlas.server.address().port}${route}`, { method: 'POST', headers, body: JSON.stringify(body) })).json();
  try {
    for (const bundlePath of places) assert.equal((await call('/api/scan/start', { bundlePath })).ok, true);
    await call('/api/settings/menu-bar', { on: true });
    const file = path.join(data, 'menu-summary.json');
    for (let i = 0; i < 200 && !fs.existsSync(file); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    const rows = JSON.parse(fs.readFileSync(file, 'utf8')).apps;
    assert.deepEqual(rows.map((r) => [r.name, r.bundleId]), [['Notes AI', null], ['Notes AI', null]]);
    assert.deepEqual(rows.map((r) => r.twin).sort(), [1, 2]);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(dir), 'a number, never a path');
    const found = [];
    for (const twin of [1, 2]) found.push((await call('/api/shell/app', { name: 'Notes AI', twin })).app?.bundlePath);
    assert.deepEqual([...found].sort(), [...places].sort());
    assert.equal((await call('/api/shell/app', { name: 'Notes AI', twin: 3 })).app, null);
  } finally {
    await atlas.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // The number goes through the line from the Windows program, and the menus name each name once
  assert.deepEqual(parseShellAction(`${SHELL_ACTION_PREFIX}{"action":"scan-app","name":"Notes AI","twin":2}`), { action: 'scan-app', name: 'Notes AI', twin: 2 });
  assert.deepEqual(parseShellAction(`${SHELL_ACTION_PREFIX}{"action":"scan-app","name":"Notes AI","twin":"x"}`), { action: 'scan-app', name: 'Notes AI' });
  assert.deepEqual(shellState({ recent: ['Notes AI', 'Notes AI', 'Codex'] }).recent, ['Notes AI', 'Codex']);
  const tray = repoFile('packaging', 'windows', 'Tray.cs');
  assert.ok(tray.includes('one.Name == app.Name && one.Twin == app.Twin') && tray.includes('name, app.Twin)'));
});
