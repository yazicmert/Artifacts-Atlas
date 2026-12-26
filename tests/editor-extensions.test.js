import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { createAtlasServer } from '../src/ui/server.js';
import { editorFileKind, editorPlace, parseExtensionFolder } from '../src/classification/editor-paths.js';
import { AI_EXTENSIONS, readInstalledExtensions } from '../src/discovery/editor-extensions.js';
import { extensionHomesFor } from '../src/discovery/extension-homes.js';
import { readExtensionIconPng } from '../src/discovery/extension-icon.js';
import { replacedVersionIds, summarizeEditorExtensions } from '../src/graph/editor-extensions.js';
import { suggestionCandidates } from '../src/graph/cleanup-suggestions.js';
import { buildMapLevel, levelArtifactIds } from '../src/graph/map-levels.js';
import { findKnownAppProfile } from '../src/discovery/app-footprint.js';
import { appRecordLayout } from '../src/discovery/diagnostics.js';
import { definitionsForApplication } from '../src/adapters/app-definitions.js';

const DAY = 24 * 60 * 60 * 1000;
/** Days ahead of the files just written: a folder's change time cannot be set back. */
const LATER = () => Date.now() + 3 * DAY;

function write(file, contents = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

const entry = (id, folder, days = 10) => ({ identifier: { id }, version: '1.0.0', relativeLocation: folder, metadata: { installedTimestamp: Date.now() - days * DAY } });

/** A made-up Mac home with VS Code, several AI extensions and one that was removed. */
function makeHome() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-vscode-')));
  const home = path.join(root, 'home');
  const code = path.join(home, 'Library', 'Application Support', 'Code');
  const ext = path.join(home, '.vscode', 'extensions');
  for (const f of ['saoudrizwan.claude-dev-3.40.0', 'saoudrizwan.claude-dev-3.41.0', 'anthropic.claude-code-2.1.0-darwin-arm64', 'ms-python.python-2026.1.0']) {
    write(path.join(ext, f, 'package.json'), '{}');
    write(path.join(ext, f, 'dist', 'extension.js'), 'code');
  }
  write(path.join(ext, 'extensions.json'), JSON.stringify([
    entry('saoudrizwan.claude-dev', 'saoudrizwan.claude-dev-3.41.0'),
    entry('anthropic.claude-code', 'anthropic.claude-code-2.1.0-darwin-arm64'),
    entry('ms-python.python', 'ms-python.python-2026.1.0')
  ]));
  const cline = path.join(code, 'User', 'globalStorage', 'saoudrizwan.claude-dev');
  write(path.join(cline, 'tasks', '1765400000000', 'api_conversation_history.json'), JSON.stringify([
    { role: 'user', content: [{ type: 'text', text: '<task>\nAdd a footer\n</task>' }] }
  ]));
  write(path.join(cline, 'tasks', '1765400000000', 'ui_messages.json'), '[]');
  write(path.join(cline, 'checkpoints', '1234', '.git', 'objects', 'ab', 'cdef'), 'object');
  write(path.join(cline, 'settings', 'cline_mcp_settings.json'), '{}');
  // Removed from the editor, its storage stayed
  write(path.join(code, 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'tasks', 't1', 'ui_messages.json'), '[]');
  const ws = path.join(code, 'User', 'workspaceStorage', 'a'.repeat(32));
  write(path.join(ws, 'chatSessions', '01936b2e-7c4a-4f00-8a00-000000000001.json'), JSON.stringify({ sessionId: '01936b2e-7c4a-4f00-8a00-000000000001', creationDate: 1765400000000, requests: [{ message: { text: 'Explain this' }, response: [], timestamp: 1765400000000 }] }));
  write(path.join(ws, 'chatEditingSessions', '01936b2e-7c4a-4f00-8a00-000000000001', 'contents', 'abc'), 'before');
  write(path.join(ws, 'GitHub.copilot-chat', 'index.db'), 'index');
  write(path.join(code, 'User', 'globalStorage', 'state.vscdb'), 'state');
  write(path.join(code, 'User', 'keybindings.json'), '[]');
  write(path.join(code, 'User', 'History', 'x1', 'abcd.js'), 'old');
  write(path.join(code, 'Backups', 'w1', 'untitled', 'draft'), 'unsaved');
  write(path.join(code, 'CachedExtensionVSIXs', 'saoudrizwan.claude-dev-3.41.0'), 'zip');
  write(path.join(code, 'logs', '20260101T000000', 'window1', 'exthost', 'saoudrizwan.claude-dev', 'Cline.log'), 'log');
  write(path.join(home, '.claude', 'projects', 'p', 's.jsonl'), '{}\n');
  write(path.join(home, 'Library', 'Application Support', 'Codec', 'x.dat'), 'another app');
  const bundle = path.join(root, 'Applications', 'Visual Studio Code.app');
  write(path.join(bundle, 'Contents', 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleName</key><string>Code</string><key>CFBundleIdentifier</key><string>com.microsoft.VSCode</string></dict></plist>');
  return { root, home, code, ext, bundle };
}

test('Editors: a file\'s place says which extension it belongs to', () => {
  assert.deepEqual(parseExtensionFolder('GitHub.copilot-chat-0.31.2'), { id: 'github.copilot-chat', version: '0.31.2' });
  assert.deepEqual(parseExtensionFolder('anthropic.claude-code-2.1.0-darwin-arm64'), { id: 'anthropic.claude-code', version: '2.1.0-darwin-arm64' });
  assert.equal(parseExtensionFolder('.obsolete'), null);
  const mac = '/users/me/library/application support/code/';
  const id = (p) => editorPlace(p)?.id;
  assert.equal(id('/users/me/.vscode/extensions/openai.chatgpt-1.2.3/out/x.js'), 'openai.chatgpt');
  assert.equal(id(`${mac}user/globalstorage/kilocode.kilo-code/tasks/1/ui_messages.json`), 'kilocode.kilo-code');
  assert.equal(id(`${mac}user/workspacestorage/abc/github.copilot-chat/x.db`), 'github.copilot-chat');
  assert.equal(id('/c:/users/me/appdata/roaming/code - insiders/user/globalstorage/github.copilot-chat/a'), 'github.copilot-chat');
  assert.equal(editorPlace(`${mac}user/workspacestorage/abc/chatsessions/1.jsonl`).place, 'chat');
  assert.deepEqual(editorPlace(`${mac}user/globalstorage/state.vscdb`), { place: 'editor', id: null });
  // Not an editor's folder: a project with the same folder names, or another app
  assert.equal(editorPlace('/users/me/dev/code/user/globalstorage/a.b/c'), null);
  assert.equal(editorPlace('/users/me/library/application support/codec/user/globalstorage/a.b/c'), null);
  assert.equal(editorFileKind(`${mac}backups/w/untitled/1`), 'unsaved');
  assert.equal(new Set(AI_EXTENSIONS.flatMap((e) => e.ids)).size, AI_EXTENSIONS.flatMap((e) => e.ids).length);
  assert.ok(AI_EXTENSIONS.every((e) => e.ids.every((i) => i === i.toLowerCase())));
});

test('Editors: Insiders and VSCodium are told apart from VS Code and read the same definitions', () => {
  assert.equal(findKnownAppProfile({ name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' }).id, 'vscode');
  assert.equal(findKnownAppProfile({ name: 'x', bundleId: 'com.microsoft.VSCodeInsiders' }).id, 'vscode-insiders');
  assert.equal(findKnownAppProfile({ name: 'VSCodium' }).id, 'vscodium');
  const ids = (name) => definitionsForApplication({ name }).map((d) => d.id);
  assert.ok(ids('Visual Studio Code').length > 0);
  assert.deepEqual(ids('Visual Studio Code - Insiders'), ids('Visual Studio Code'));
  assert.deepEqual(ids('VSCodium'), ids('Visual Studio Code'));
});

test('Editors: a version is called replaced only when the editor\'s own lists show it', () => {
  const { root, home, code, ext } = makeHome();
  try {
    const dirs = [path.join(home, '.vscode'), code];
    const read = (now = LATER(), d = dirs) => readInstalledExtensions(d, { now })[0];
    const old = path.join(ext, 'saoudrizwan.claude-dev-3.40.0');
    assert.deepEqual([...read().replaced], [old]);
    // A folder that has just appeared may be an update under way
    assert.equal(read(Date.now()).replaced.size, 0);
    // Without the editor's data folder its profiles cannot be seen
    assert.equal(read(LATER(), [path.join(home, '.vscode')]).known, false);
    // A profile still uses it
    const profile = path.join(code, 'User', 'profiles', 'p1', 'extensions.json');
    write(profile, JSON.stringify([entry('saoudrizwan.claude-dev', 'saoudrizwan.claude-dev-3.40.0')]));
    assert.equal(read().replaced.size, 0);
    write(profile, '{ not json');
    assert.deepEqual([read().known, read().replaced.size], [false, 0]);
    fs.rmSync(profile);
    // The folder the list names is gone: the older one may be all there is
    fs.renameSync(path.join(ext, 'saoudrizwan.claude-dev-3.41.0'), path.join(root, 'moved'));
    assert.equal(read().replaced.size, 0);
    for (const bad of ['[]', '{}', JSON.stringify([{ identifier: { id: 'a.b' } }])]) {
      write(path.join(ext, 'extensions.json'), bad);
      assert.equal(read().known, false, bad);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Editors: a scan of VS Code tells its AI extensions apart and keeps the user\'s files safe', async () => {
  const { root, home, code, ext, bundle } = makeHome();
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin' });
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 3 * DAY;
    const state = await service.scanAndAnalyze({ bundlePath: bundle });
    Date.now = realNow;
    const at = (...parts) => {
      const hit = state.artifacts.find((a) => a.canonicalPath === path.join(...parts));
      assert.ok(hit, parts.join('/'));
      return `${hit.artifactType} ${hit.cleanupClassification}`;
    };
    const cline = path.join(code, 'User', 'globalStorage', 'saoudrizwan.claude-dev');
    const ws = path.join(code, 'User', 'workspaceStorage', 'a'.repeat(32));
    assert.equal(at(code, 'Backups', 'w1', 'untitled', 'draft'), 'USER_CONTENT PROTECTED');
    assert.equal(at(code, 'User', 'History', 'x1', 'abcd.js'), 'USER_CONTENT HIGH');
    assert.equal(at(code, 'User', 'keybindings.json'), 'USER_CONTENT PROTECTED');
    assert.equal(at(code, 'User', 'globalStorage', 'state.vscdb'), 'USER_CONTENT HIGH');
    assert.equal(at(cline, 'tasks', '1765400000000', 'ui_messages.json'), 'SESSION_HISTORY HIGH');
    assert.equal(at(cline, 'checkpoints', '1234', '.git', 'objects', 'ab', 'cdef'), 'CHECKPOINT PROTECTED');
    assert.equal(at(cline, 'settings', 'cline_mcp_settings.json'), 'USER_CONTENT PROTECTED');
    assert.equal(at(ws, 'chatSessions', '01936b2e-7c4a-4f00-8a00-000000000001.json'), 'SESSION_HISTORY HIGH');
    assert.equal(at(ws, 'chatEditingSessions', '01936b2e-7c4a-4f00-8a00-000000000001', 'contents', 'abc'), 'CHECKPOINT HIGH');
    assert.equal(at(code, 'CachedExtensionVSIXs', 'saoudrizwan.claude-dev-3.41.0'), 'REGENERABLE_CACHE REVIEW');
    assert.equal(at(code, 'logs', '20260101T000000', 'window1', 'exthost', 'saoudrizwan.claude-dev', 'Cline.log'), 'LOG LOW');
    // The extension in use stays; the one the editor replaced can be reviewed
    assert.equal(at(ext, 'saoudrizwan.claude-dev-3.41.0', 'dist', 'extension.js'), 'USER_CONTENT HIGH');
    assert.equal(at(ext, 'saoudrizwan.claude-dev-3.40.0', 'dist', 'extension.js'), 'DERIVED_DATA REVIEW');
    assert.equal(at(ext, 'saoudrizwan.claude-dev-3.40.0', 'package.json'), 'DERIVED_DATA REVIEW');
    assert.ok(!state.artifacts.some((a) => a.canonicalPath.includes('Codec') || a.canonicalPath.includes(`${path.sep}.claude${path.sep}`)));
    // Never offered for a scheduled deletion: an installed extension, or anything of the user's
    const offered = suggestionCandidates(state, { minDays: 7, now: realNow() + 60 * DAY }).map((a) => path.relative(home, a.canonicalPath));
    assert.ok(offered.every((p) => /CachedExtensionVSIXs|[\\/]logs[\\/]/.test(p)), offered.join('\n'));

    const x = summarizeEditorExtensions(state, { homes: extensionHomesFor(state.application, service.platformServices) });
    const row = (key) => x.extensions.find((e) => e.key === key);
    assert.deepEqual(x.extensions.map((e) => e.key).sort(), ['claude-code', 'cline', 'github-copilot', 'roo-code']);
    assert.deepEqual([row('cline').status, row('cline').old.versions, row('cline').old.movable, row('cline').sessions], ['installed', ['3.40.0'], 2, 1]);
    assert.equal(row('roo-code').status, 'not-installed');
    // The editor may bring Copilot itself, so nothing is said about it
    assert.deepEqual([row('github-copilot').status, row('github-copilot').sessions], [null, 1]);
    assert.deepEqual(row('claude-code').elsewhere, { name: 'Claude Code', folder: path.join(home, '.claude'), included: false });
    assert.equal(x.other.extensions, 1);
    assert.deepEqual(replacedVersionIds(state, 'claude-code'), []);
    assert.equal(replacedVersionIds(state).length, 2);

    const top = buildMapLevel(state, 'root:extension');
    const labels = top.nodes.slice(1).map((n) => n.label);
    for (const l of ['GitHub Copilot', 'Cline', 'Claude Code', 'Roo Code', 'Other extensions', 'The editor itself']) assert.ok(labels.includes(l), l);
    assert.ok(!labels.includes('Other places'));
    assert.equal(top.nodes.slice(1).reduce((n, m) => n + m.metadata.summary.artifactCount, 0), state.artifacts.length);
    assert.equal(levelArtifactIds(state, 'bucket:extension:cline').length, row('cline').count);
  } finally {
    Date.now = realNow;
    service.sqliteStore.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Editors: diagnostics name the folders of known AI extensions, and no others', () => {
  const { root, home, code } = makeHome();
  try {
    write(path.join(code, 'User', 'globalStorage', 'acme.secret-project', 'data.json'), '{}');
    const shown = Object.keys(appRecordLayout([code], home, { limit: 60 })).join('\n');
    assert.match(shown, /globalStorage\/saoudrizwan\.claude-dev\/tasks\/<n>/);
    assert.match(shown, /chatSessions\/<id>\.json/);
    assert.doesNotMatch(shown, /acme/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Editors: the window lists VS Code by its AI extensions and points to sessions kept elsewhere', async () => {
  const { root, home, bundle } = makeHome();
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), dataDir: path.join(root, 'data'), liveHomeDir: home, applicationDirs: [path.dirname(bundle)], platform: 'darwin' });
  await new Promise((r) => atlas.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${atlas.server.address().port}`;
  const call = async (p, body) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  try {
    assert.equal((await call('/api/insights/extensions')).extensions?.extensions.length || 0, 0);
    await call('/api/permissions/home-folder-scan', { granted: true });
    const boot = await call('/api/bootstrap');
    const code = boot.availableBundles.find((b) => b.bundlePath === bundle);
    assert.equal(code.isKnownAIApp, true);
    assert.deepEqual(code.aiExtensions, ['Claude Code', 'Cline', 'Roo Code']);
    const { state } = await call('/api/scan/start', { bundlePath: bundle });
    assert.deepEqual([state.aiExtensions, state.isEditor], [true, true]);
    const { extensions } = await call('/api/insights/extensions');
    const claude = extensions.extensions.find((e) => e.key === 'claude-code');
    assert.equal(claude.elsewhere.folder, path.join(home, '.claude'));
    assert.equal(claude.elsewhere.included, false);
    assert.deepEqual(state.extensionHomes, [{ key: 'claude-code', name: 'Claude Code', folder: path.join(home, '.claude'), included: false, declined: false }]);

    // Wrapped: every extension with sessions, and each on its own
    const { wrapped } = await call('/api/wrapped');
    assert.deepEqual(wrapped.extensions.rows.map((e) => [e.key, e.sessions, e.prompts]).sort(), [['cline', 1, 1], ['github-copilot', 1, 1]]);
    assert.deepEqual(wrapped.sessions.map((s) => s.extension).sort(), ['Cline', 'GitHub Copilot']);
    assert.deepEqual(wrapped.extensions.elsewhere.map((e) => [e.key, e.folder, e.here]), [['claude-code', path.join(home, '.claude'), false]]);
    assert.deepEqual(wrapped.extensions.unreadable, ['Roo Code']);
    const cline = (await call('/api/wrapped?extension=cline')).wrapped;
    assert.deepEqual([cline.application.name, cline.numbers.sessionCount, cline.numbers.promptCount], ['Cline', 1, 1]);
    assert.equal(cline.extensions.picked.key, 'cline');
    assert.equal(cline.extensions.choices.length, 2, 'the others can still be picked');
    assert.equal(cline.timeline.buckets.reduce((n, b) => n + b.total, 0) + cline.timeline.earlierSessions, 1, 'its own timeline');
    // Only an extension with sessions in this scan
    for (const key of ['claude-code', 'nope']) assert.equal((await call(`/api/wrapped?extension=${key}`)).error, 'UNKNOWN_EXTENSION');
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Editors: the folders extensions keep outside the editor join its scan only when the user adds them', async () => {
  const { root, home, ext, bundle } = makeHome();
  const project = path.join(root, 'site');
  const made = path.join(project, 'header.css');
  write(made, 'a{}');
  const id = '01936b2e-7c4a-4f00-8a00-0000000000aa';
  const at = '2026-01-05T10:00:00.000Z';
  const transcript = path.join(home, '.claude', 'projects', 'site', `${id}.jsonl`);
  write(transcript, [
    { type: 'user', sessionId: id, cwd: project, timestamp: at, message: { role: 'user', content: 'Make the header sticky' } },
    { type: 'assistant', sessionId: id, cwd: project, timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: made, content: 'a{}' } }] } }
  ].map((l) => JSON.stringify(l)).join('\n'));
  // One task Cline moved to its own folder and left in the editor's, and one only there
  for (const task of ['1765400000000', '1765400009999']) {
    write(path.join(home, '.cline', 'data', 'tasks', task, 'api_conversation_history.json'), JSON.stringify([{ role: 'user', content: [{ type: 'text', text: '<task>\nRename the page\n</task>' }] }]));
  }
  // The desktop app's own data is not the extension's
  write(path.join(home, 'Library', 'Application Support', 'Claude', 'config.json'), '{}');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  const cline = path.join(ext, 'saoudrizwan.claude-dev-3.41.0');
  write(path.join(cline, 'package.json'), JSON.stringify({ icon: 'assets/icon.png' }));
  write(path.join(cline, 'assets', 'icon.png'), png);
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), dataDir: path.join(root, 'data'), liveHomeDir: home, applicationDirs: [path.dirname(bundle)], platform: 'darwin' });
  await new Promise((r) => atlas.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${atlas.server.address().port}`;
  const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
  const call = async (p, body) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) })).json();
  try {
    await call('/api/permissions/home-folder-scan', { granted: true });
    const first = (await call('/api/scan/start', { bundlePath: bundle })).state;
    assert.deepEqual(first.extensionHomes.map((h) => [h.key, h.included]), [['claude-code', false], ['cline', false]]);
    assert.deepEqual(first.extensionIcons, ['cline']);
    const icon = await fetch(`${base}/api/extension-icon?key=cline`, { headers });
    assert.deepEqual([icon.status, icon.headers.get('content-type'), Buffer.from(await icon.arrayBuffer()).equals(png)], [200, 'image/png', true]);
    for (const key of ['claude-code', 'nope', '../x']) assert.equal((await fetch(`${base}/api/extension-icon?key=${encodeURIComponent(key)}`, { headers })).status, 404);

    // Not now: remembered, and only a known extension with a folder of its own can be named
    const later = await call('/api/extension-homes', { decline: ['cline'], include: ['roo-code', '/etc', 'nope'] });
    assert.deepEqual(later.extensionHomes.map((h) => [h.key, h.included, h.declined]), [['claude-code', false, false], ['cline', false, true]]);

    await call('/api/extension-homes', { include: ['claude-code', 'cline'] });
    const { state } = await call('/api/scan/start', { bundlePath: bundle });
    assert.equal(state.application.name, first.application.name);
    assert.deepEqual(state.extensionHomes.map((h) => [h.key, h.included]), [['claude-code', true], ['cline', true]]);
    assert.equal(state.growth.comparable, false, 'a scan that reads more is not growth');
    const { extensions } = await call('/api/insights/extensions');
    const row = (key) => extensions.extensions.find((e) => e.key === key);
    // The transcript above and the empty one of the made-up home
    assert.deepEqual([row('claude-code').sessions, row('claude-code').elsewhere.included], [2, true]);
    assert.ok(row('claude-code').places.some((p) => p.place === 'home' && p.count >= 1));
    // One map and one Wrapped, the moved task counted once
    const { wrapped } = await call('/api/wrapped');
    assert.deepEqual(wrapped.extensions.rows.map((e) => [e.key, e.sessions]).sort(), [['claude-code', 1], ['cline', 2], ['github-copilot', 1]]);
    assert.deepEqual(wrapped.extensions.elsewhere, []);
    const claude = (await call('/api/wrapped?extension=claude-code')).wrapped;
    assert.deepEqual([claude.application.name, claude.numbers.promptCount, claude.numbers.filesWritten], ['Claude Code', 1, 1]);
    const files = (await call('/api/map/level', { levelId: 'bucket:extension:claude-code' })).level;
    assert.ok(files.nodes.length > 1);

    await call('/api/extension-homes', { leaveOut: ['claude-code'] });
    const after = (await call('/api/scan/start', { bundlePath: bundle })).state;
    assert.deepEqual(after.extensionHomes.map((h) => [h.key, h.included, h.declined]), [['claude-code', false, true], ['cline', true, false]]);
  } finally {
    await atlas.shutdown();
  }
  // What it reads, and that a record's write stays recorded
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin' });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: bundle, extensionHomes: ['claude-code'] });
    const of = (p) => state.artifacts.find((a) => a.canonicalPath === p);
    assert.equal(of(made).provenanceConfidence, 'VERIFIED');
    assert.equal(`${of(transcript).artifactType} ${of(transcript).cleanupClassification} ${of(transcript).extensionKey}`, 'SESSION_HISTORY HIGH claude-code');
    assert.ok(!state.artifacts.some((a) => a.canonicalPath.includes(path.join('Application Support', 'Claude'))));
    assert.ok(!state.artifacts.some((a) => a.canonicalPath.includes(`${path.sep}.cline${path.sep}`)));
  } finally {
    service.sqliteStore.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Editors: an extension\'s icon is a real PNG inside its own folder, or none', { skip: process.platform === 'win32' }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-icon-')));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
  const extension = { ids: ['a.b'] };
  const dir = path.join(root, 'extensions');
  const folder = path.join(dir, 'a.b-1.10.0');
  const read = (icon) => {
    write(path.join(folder, 'package.json'), JSON.stringify({ icon }));
    return readExtensionIconPng([dir], extension);
  };
  try {
    write(path.join(root, 'outside.png'), png);
    write(path.join(folder, 'fake.png'), 'not a picture');
    write(path.join(folder, 'icon.svg'), '<svg/>');
    write(path.join(folder, 'icon.png'), png);
    fs.symlinkSync(path.join(root, 'outside.png'), path.join(folder, 'link.png'));
    fs.symlinkSync(root, path.join(folder, 'out'));
    for (const bad of ['../../outside.png', path.join(root, 'outside.png'), 'fake.png', 'icon.svg', 'link.png', 'out/outside.png', 'gone.png', 7]) assert.equal(read(bad), null, String(bad));
    assert.ok(read('icon.png').equals(png));
    // The newest version's, by number
    write(path.join(dir, 'a.b-1.9.0', 'package.json'), JSON.stringify({ icon: 'old.png' }));
    write(path.join(dir, 'a.b-1.9.0', 'old.png'), Buffer.concat([png, Buffer.from('old')]));
    assert.ok(read('icon.png').equals(png));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
