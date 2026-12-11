import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeWslHome,
  normalizeWslHomes,
  linuxToWindowsPath,
  linuxPathMapper,
  wslRootOf,
  wslDistroOf,
  linuxPathOf,
  MAX_WSL_HOMES
} from '../src/platform/wsl.js';
import { physicalInodeKey, PlatformServices } from '../src/platform/platform-services.js';
import { createAtlasServer } from '../src/ui/server.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';

const ROOT = '\\\\wsl.localhost\\Ubuntu';

test('WSL1. A home is a distribution share’s home folder, written one way', () => {
  assert.equal(normalizeWslHome('\\\\wsl.localhost\\Ubuntu\\home\\me'), '\\\\wsl.localhost\\Ubuntu\\home\\me');
  assert.equal(normalizeWslHome('\\\\wsl$\\Ubuntu-22.04\\home\\me\\'), '\\\\wsl.localhost\\Ubuntu-22.04\\home\\me');
  assert.equal(normalizeWslHome('//wsl.localhost/Debian/home/me'), '\\\\wsl.localhost\\Debian\\home\\me');
  assert.equal(normalizeWslHome('\\\\WSL.LOCALHOST\\Ubuntu\\root'), '\\\\wsl.localhost\\Ubuntu\\root');
  for (const bad of [
    '\\\\wsl.localhost\\Ubuntu',
    '\\\\wsl.localhost\\Ubuntu\\home',
    '\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude',
    '\\\\wsl.localhost\\Ubuntu\\etc',
    '\\\\wsl.localhost\\Ubuntu\\home\\..',
    '\\\\server\\share\\home\\me',
    'C:\\Users\\me',
    '/home/me',
    '',
    null
  ]) {
    assert.equal(normalizeWslHome(bad), null, String(bad));
  }
  const many = Array.from({ length: 12 }, (_, i) => `\\\\wsl$\\D${i}\\home\\me`);
  const kept = normalizeWslHomes(['\\\\wsl.localhost\\Ubuntu\\home\\me', '\\\\WSL$\\ubuntu\\home\\ME', 'nope', ...many]);
  assert.equal(kept.length, MAX_WSL_HOMES);
  assert.equal(kept[0], '\\\\wsl.localhost\\Ubuntu\\home\\me');
  assert.ok(!kept.includes('nope'));
  assert.equal(kept.filter((h) => h.toLowerCase().includes('ubuntu')).length, 1, 'the same home once, whatever its case');
});

test('WSL2. Linux paths in records become the Windows paths to the same files', () => {
  assert.equal(linuxToWindowsPath('/home/me/app/x.js', ROOT), `${ROOT}\\home\\me\\app\\x.js`);
  assert.equal(linuxToWindowsPath('/home/me/app/', ROOT), `${ROOT}\\home\\me\\app`);
  assert.equal(linuxToWindowsPath('/', ROOT), `${ROOT}\\`);
  assert.equal(linuxToWindowsPath('/mnt/c/Users/me/proj/a.ts', ROOT), 'C:\\Users\\me\\proj\\a.ts');
  assert.equal(linuxToWindowsPath('/mnt/d', ROOT), 'D:\\');
  assert.equal(linuxToWindowsPath('file:///home/me/a%20b.md', ROOT), `${ROOT}\\home\\me\\a b.md`);
  // Left as they are: relative, home-relative, Windows and non-strings
  for (const same of ['src/x.js', '~/x', 'C:\\x', '//server/x', undefined, null, 3]) {
    assert.equal(linuxToWindowsPath(same, ROOT), same);
  }
  assert.equal(linuxPathMapper('C:\\Users\\me\\.claude\\projects\\a\\s.jsonl'), null);
  const map = linuxPathMapper(`${ROOT}\\home\\me\\.claude\\projects\\-home-me-app\\s.jsonl`);
  assert.equal(map('/home/me/app/x.js'), `${ROOT}\\home\\me\\app\\x.js`);
  assert.equal(wslRootOf('\\\\wsl$\\Ubuntu\\home\\me'), '\\\\wsl$\\Ubuntu');
  assert.equal(wslDistroOf(`${ROOT}\\home\\me`), 'Ubuntu');
  assert.equal(linuxPathOf(`${ROOT}\\home\\me\\.ssh\\id`), '/home/me/.ssh/id');
  assert.equal(linuxPathOf('C:\\Users'), null);
});

test('WSL3. Files of two distributions never share an identity (both report device 0)', () => {
  const st = { dev: 0, ino: 281474976712158 };
  assert.equal(physicalInodeKey(st, `${ROOT}\\home\\me\\a`), '\\\\wsl.localhost\\ubuntu:281474976712158');
  assert.notEqual(physicalInodeKey(st, `${ROOT}\\home\\me\\a`), physicalInodeKey(st, '\\\\wsl.localhost\\Debian\\home\\me\\a'));
  assert.equal(physicalInodeKey({ dev: 7, ino: 9 }, `${ROOT}\\x`), '7:9');
});

test('WSL4. Homes are read only for the live home of a Windows user on Windows', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wsl-'));
  try {
    const wanted = [`${ROOT}\\home\\me`];
    const sample = new PlatformServices({ homeDir: home, platform: 'darwin', liveHome: false, wslHomes: wanted });
    assert.deepEqual(sample.wslHomes, []);
    const live = new PlatformServices({ homeDir: home, platform: 'win32', liveHome: true, wslHomes: wanted });
    assert.deepEqual(live.wslHomes, process.platform === 'win32' ? wanted : []);
    live.setWslHomes(['not a home']);
    assert.deepEqual(live.wslHomes, []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('WSL5. Protected places inside a distribution', { skip: process.platform !== 'win32' }, () => {
  const ps = new PlatformServices({ homeDir: os.homedir(), platform: 'win32' });
  for (const p of ['', '\\etc\\passwd', '\\usr\\bin\\x', '\\home', '\\home\\me', '\\root', '\\home\\me\\.ssh\\id_ed25519', '\\home\\me\\.aws\\credentials']) {
    assert.equal(ps.isProtectedSystemPath(`${ROOT}${p}`), true, p);
  }
  for (const p of ['\\home\\me\\.claude', '\\home\\me\\.codex\\sessions\\r.jsonl', '\\root\\.claude\\todos\\a.json']) {
    assert.equal(ps.isProtectedSystemPath(`${ROOT}${p}`), false, p);
  }
  assert.equal(ps.isProtectedChildPath(`${ROOT}\\home\\me\\.ssh`), true);
});

test('WSL6. Settings: homes are added and removed by the window, checked, and kept', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wsl-server-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const stat = [];
  const picked = [];
  const make = (platform) =>
    createAtlasServer({
      dataDir: path.join(root, `data-${platform}`),
      liveHomeDir: home,
      platform,
      simulateSystemOpen: true,
      pickImpl: async (kind) => {
        picked.push(kind);
        return '\\\\wsl$\\Debian\\home\\me';
      },
      wslStatImpl: (p) => {
        stat.push(p);
        return p.includes('Missing') ? null : { isDirectory: () => true };
      }
    });
  const win = make('win32');
  const mac = make('darwin');
  const api = async (atlas, route, body) => {
    const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    await new Promise((resolve) => win.server.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve) => mac.server.listen(0, '127.0.0.1', resolve));
    assert.equal((await api(win, '/api/wsl')).data.available, true);
    assert.equal((await api(mac, '/api/wsl')).data.available, false);
    assert.equal((await api(mac, '/api/wsl/add', { path: `${ROOT}\\home\\me` })).status, 404);

    assert.equal((await api(win, '/api/wsl/add', { path: 'C:\\Users\\me' })).data.error, 'NOT_A_WSL_HOME');
    assert.equal((await api(win, '/api/wsl/add', { path: `${ROOT}\\home\\me\\.claude` })).data.error, 'NOT_A_WSL_HOME');
    assert.equal((await api(win, '/api/wsl/add', { path: '\\\\wsl.localhost\\Missing\\home\\me' })).data.error, 'WSL_HOME_NOT_FOUND');
    assert.deepEqual(stat, ['\\\\wsl.localhost\\Missing\\home\\me'], 'only a valid home is looked at');

    const added = await api(win, '/api/wsl/add', { path: `${ROOT}\\home\\me\\` });
    assert.equal(added.data.added, `${ROOT}\\home\\me`);
    const again = await api(win, '/api/wsl/add', { path: '\\\\WSL$\\ubuntu\\home\\me' });
    assert.equal(again.data.added, null, 'the same home is not added twice');
    const viaPicker = await api(win, '/api/wsl/add', { pick: true });
    assert.equal(viaPicker.data.added, '\\\\wsl.localhost\\Debian\\home\\me');
    assert.deepEqual(picked, ['wsl-home']);

    const listed = (await api(win, '/api/wsl')).data.homes;
    assert.deepEqual(listed.map((h) => [h.index, h.distro]), [[0, 'Ubuntu'], [1, 'Debian']]);
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'data-win32', 'settings.json'), 'utf8'));
    assert.deepEqual(saved.wslHomes, [`${ROOT}\\home\\me`, '\\\\wsl.localhost\\Debian\\home\\me']);

    assert.equal((await api(win, '/api/wsl/remove', { index: 5 })).status, 400);
    assert.deepEqual((await api(win, '/api/wsl/remove', { index: 0 })).data.homes, ['\\\\wsl.localhost\\Debian\\home\\me']);
  } finally {
    await win.shutdown();
    await mac.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A real distribution: set ATLAS_WSL_TEST_HOME to a Linux home built by scripts/wsl-test-home.sh
const wslHome = process.env.ATLAS_WSL_TEST_HOME;
test('WSL7. A real WSL home: sessions, links and kinds as on a Mac', { skip: process.platform !== 'win32' || !wslHome }, async () => {
  const root = wslRootOf(wslHome);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wsl-live-'));
  const make = () =>
    new ArtifactAtlasService({
      homeDir: os.homedir(),
      platform: 'win32',
      liveHome: true,
      wslHomes: [wslHome],
      dbPath: path.join(data, `atlas-${Math.random()}.sqlite`),
      quarantineRoot: path.join(data, 'vault')
    });

  const claude = make();
  try {
    const state = await claude.scanAndAnalyze({ bundlePath: 'atlas-known:claude' });
    const session = state.sessions.find((s) => s.externalSessionId === '11111111-2222-3333-4444-555555555555');
    const seen = () =>
      JSON.stringify({
        wslHomes: claude.platformServices.wslHomes,
        claudeHomes: claude.platformServices.claudeConfigHomes(),
        roots: state.scan.authorizedRoots,
        sessions: state.sessions.map((s) => s.sourcePath),
        limits: state.scan.permissionLimitations.slice(0, 5)
      });
    assert.ok(session, `the session recorded inside WSL is found: ${seen()}`);
    assert.ok(session.sourcePath.toLowerCase().startsWith(root.toLowerCase()));
    const write = state.operations.find((o) => o.sessionId === session.id && o.operationType === 'WRITE');
    assert.equal(write.targetPath.toLowerCase(), `${root}\\home\\dev\\app\\x.js`.toLowerCase());
    const workspace = state.workspaces.find((w) => w.id === session.workspaceId);
    assert.equal(workspace.canonicalPath.toLowerCase(), `${root}\\home\\dev\\app`.toLowerCase());
    const transcript = state.artifacts.find((a) => a.canonicalPath === session.sourcePath);
    assert.equal(transcript.artifactType, 'SESSION_HISTORY');
    assert.ok(transcript.physicalInodeKey.startsWith(root.toLowerCase()));
    // Nothing else of the distribution was listed: the app's own folder and the files its sessions recorded writing
    const written = new Set(state.operations.filter((o) => o.operationType === 'WRITE').map((o) => o.targetPath.toLowerCase()));
    const stray = state.artifacts
      .map((a) => a.canonicalPath.toLowerCase())
      .filter((p) => p.startsWith(root.toLowerCase()) && !p.includes('\\.claude\\') && !written.has(p));
    assert.deepEqual(stray, []);
  } finally {
    claude.sqliteStore.close();
  }

  const codex = make();
  try {
    const state = await codex.scanAndAnalyze({ bundlePath: 'atlas-known:codex' });
    const session = state.sessions.find((s) => s.externalSessionId === '66666666-7777-8888-9999-000000000000');
    assert.ok(session, 'the Codex rollout recorded inside WSL is found');
    const targets = state.operations.filter((o) => o.sessionId === session.id).map((o) => o.targetPath.toLowerCase()).sort();
    assert.deepEqual(targets, [`${root}\\home\\dev\\app\\x.js`, `${root}\\home\\dev\\app\\y.js`].map((p) => p.toLowerCase()));
  } finally {
    codex.sqliteStore.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('WSL8. Online-only files (a sync app’s placeholders) are recognised by their allocation', async () => {
  const { isOnlineOnly } = await import('../src/platform/platform-services.js');
  const placeholder = { size: 5 * 1024 * 1024, blocks: 0 };
  assert.equal(isOnlineOnly(placeholder, 'C:\\Users\\me\\OneDrive\\a.zip', 'win32'), true);
  assert.equal(isOnlineOnly({ size: 5 * 1024 * 1024, blocks: 10240 }, 'C:\\Users\\me\\OneDrive\\a.zip', 'win32'), false, 'on this disk');
  assert.equal(isOnlineOnly({ size: 900, blocks: 0 }, 'C:\\Users\\me\\a.txt', 'win32'), false, 'a small file kept in the volume’s records');
  assert.equal(isOnlineOnly(placeholder, '\\\\wsl.localhost\\Ubuntu\\home\\me\\a', 'win32'), false, 'a WSL share reports space its own way');
  assert.equal(isOnlineOnly(placeholder, '/Users/me/a.zip', 'darwin'), false);
  assert.equal(isOnlineOnly(placeholder, 'C:\\a.zip', 'darwin'), false);
});
