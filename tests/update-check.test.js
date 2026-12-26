import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import {
  checkForUpdate,
  compareVersions,
  parseVersion,
  RELEASES_API_URL,
  RELEASES_PAGE_URL
} from '../src/platform/update-check.js';
import { resolveOpenTarget } from '../src/platform/permissions.js';
import { createAtlasServer } from '../src/ui/server.js';

const releaseResponse = (release, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => release
});

test('version parsing and comparison', () => {
  assert.deepEqual(parseVersion('v0.4.2'), [0, 4, 2]);
  assert.deepEqual(parseVersion('1.10.0'), [1, 10, 0]);
  assert.equal(parseVersion('latest'), null);
  assert.equal(parseVersion('1.2'), null);
  assert.ok(compareVersions('0.4.10', '0.4.9') > 0, 'numeric, not alphabetical');
  assert.ok(compareVersions('v1.0.0', '0.9.9') > 0);
  assert.ok(compareVersions('0.4.1', '0.4.2') < 0);
  assert.equal(compareVersions('0.4.2', 'v0.4.2'), 0);
});

test('the update check reports a newer release and sends nothing but the request itself', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return releaseResponse({ tag_name: 'v0.5.0', draft: false, prerelease: false });
  };
  const result = await checkForUpdate({ currentVersion: '0.4.2', fetchImpl });
  assert.equal(result.updateAvailable, true);
  assert.equal(result.latestVersion, '0.5.0');
  assert.equal(result.releaseUrl, RELEASES_PAGE_URL);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, RELEASES_API_URL);
  assert.equal(calls[0].init.body, undefined, 'no request body');
  assert.equal(calls[0].init.method, undefined, 'a plain GET');
  assert.deepEqual(Object.keys(calls[0].init.headers).sort(), ['Accept', 'User-Agent']);
  assert.equal(calls[0].init.headers['User-Agent'], 'ArtifactAtlas/0.4.2');
});

test('the update check stays quiet when there is nothing to offer or the network fails', async () => {
  const check = (release, status) =>
    checkForUpdate({ currentVersion: '0.4.2', fetchImpl: async () => releaseResponse(release, status) });

  assert.equal((await check({ tag_name: 'v0.4.2' })).updateAvailable, false);
  assert.equal((await check({ tag_name: 'v0.4.1' })).updateAvailable, false);
  assert.equal((await check({ tag_name: 'v0.9.0', prerelease: true })).updateAvailable, false);
  assert.equal((await check({ tag_name: 'v0.9.0', draft: true })).updateAvailable, false);
  assert.equal((await check({ tag_name: 'nightly' })).error, 'NO_USABLE_RELEASE');
  assert.equal((await check({}, 403)).error, 'HTTP_403');

  const offline = await checkForUpdate({
    currentVersion: '0.4.2',
    fetchImpl: async () => {
      throw new Error('offline');
    }
  });
  assert.equal(offline.updateAvailable, false);
  assert.equal(offline.error, 'NETWORK_ERROR');
  assert.equal((await checkForUpdate({ currentVersion: 'dev', fetchImpl: async () => releaseResponse({}) })).error, 'UNKNOWN_CURRENT_VERSION');
});

test('update endpoint: cached, switchable, persisted, and the open target is allowlisted', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-update-'));
  let requests = 0;
  const options = {
    sandboxRoot: path.join(root, 'sandbox'),
    dataDir: root,
    appVersion: '0.4.2',
    updateFetch: async () => {
      requests += 1;
      return releaseResponse({ tag_name: 'v0.6.0' });
    }
  };
  let atlas = createAtlasServer(options);
  await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
  const api = async (method, body) => {
    const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}/api/update`, {
      method,
      headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    return (await res.json()).update;
  };
  try {
    const first = await api('GET');
    assert.equal(first.enabled, true);
    assert.equal(first.currentVersion, '0.4.2');
    assert.equal(first.latestVersion, '0.6.0');
    assert.equal(first.updateAvailable, true);
    await api('GET');
    assert.equal(requests, 1, 'the result is cached between checks');

    // Turning the check off stops all requests
    const off = await api('POST', { enabled: false });
    assert.equal(off.enabled, false);
    assert.equal(off.updateAvailable, false);
    await api('GET');
    assert.equal(requests, 1);

    // The choice survives a restart
    await atlas.shutdown();
    atlas = createAtlasServer(options);
    await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
    assert.equal((await api('GET')).enabled, false);
    assert.equal(requests, 1);

    const on = await api('POST', { enabled: true, checkNow: true });
    assert.equal(on.updateAvailable, true);
    assert.equal(requests, 2);

    assert.equal(resolveOpenTarget('update:latest'), RELEASES_PAGE_URL);
    assert.equal(resolveOpenTarget('update:https://evil.example'), null);
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('update endpoint: every five minutes, Check Now at most every 30 seconds, and a wait after GitHub refuses', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-update-'));
  const realNow = Date.now;
  let clock = Date.parse('2026-12-21T12:00:00Z');
  Date.now = () => clock;
  let requests = 0;
  let answer = () => releaseResponse({ tag_name: 'v0.6.0' });
  let gate = null;
  const atlas = createAtlasServer({
    sandboxRoot: path.join(root, 'sandbox'),
    dataDir: root,
    appVersion: '0.4.2',
    updateFetch: async () => {
      requests += 1;
      if (gate) await gate;
      return answer();
    }
  });
  await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
  const api = async (method, body) => {
    const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}/api/update`, {
      method,
      headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    return (await res.json()).update;
  };
  const minutes = (n) => {
    clock += n * 60 * 1000;
  };
  try {
    assert.equal((await api('GET')).latestVersion, '0.6.0');
    assert.equal(requests, 1);

    // Within five minutes the answer is the cached one; after them GitHub is asked again
    minutes(4);
    await api('GET');
    assert.equal(requests, 1);
    minutes(1);
    await api('GET');
    assert.equal(requests, 2);

    // Check Now asks at once, but not twice within 30 seconds
    clock += 10 * 1000;
    await api('POST', { checkNow: true });
    assert.equal(requests, 2, 'Check Now right after a check is the same answer');
    clock += 25 * 1000;
    await api('POST', { checkNow: true });
    assert.equal(requests, 3);

    // Requests made at the same time share one
    minutes(5);
    let open;
    gate = new Promise((resolve) => {
      open = resolve;
    });
    const together = Promise.all([api('GET'), api('GET'), api('POST', { checkNow: true })]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    open();
    await together;
    gate = null;
    assert.equal(requests, 4);

    // A failed check keeps the version found before, so the update button stays
    minutes(5);
    answer = () => {
      throw new Error('offline');
    };
    const offline = await api('GET');
    assert.equal(requests, 5);
    assert.equal(offline.error, 'NETWORK_ERROR');
    assert.equal(offline.latestVersion, '0.6.0');
    assert.equal(offline.updateAvailable, true);

    // GitHub turned the address away: no request for half an hour, Check Now included
    minutes(5);
    answer = () => releaseResponse({}, 403);
    assert.equal((await api('GET')).error, 'HTTP_403');
    assert.equal(requests, 6);
    minutes(10);
    await api('GET');
    await api('POST', { checkNow: true });
    assert.equal(requests, 6);
    minutes(20);
    answer = () => releaseResponse({ tag_name: 'v0.7.0' });
    assert.equal((await api('GET')).latestVersion, '0.7.0');
    assert.equal(requests, 7);
  } finally {
    Date.now = realNow;
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------- In-place update ----------

const selfUpdate = await import('../src/platform/self-update.js');
const cryptoMod = await import('node:crypto');

function downloadResponse(body, { url, status = 200 } = {}) {
  const buf = Buffer.from(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (name) => (name.toLowerCase() === 'content-length' ? String(buf.length) : null) },
    text: async () => buf.toString('utf8'),
    body: (async function* () {
      yield buf.subarray(0, Math.ceil(buf.length / 2));
      yield buf.subarray(Math.ceil(buf.length / 2));
    })()
  };
}

test('updater: release URLs, digest parsing and where the app can replace itself', () => {
  assert.deepEqual(selfUpdate.releaseAssetUrls('v0.5.0'), {
    zipUrl: 'https://github.com/yazicmert/Artifacts-Atlas/releases/download/v0.5.0/ArtifactAtlas-macOS.zip',
    sumsUrl: 'https://github.com/yazicmert/Artifacts-Atlas/releases/download/v0.5.0/SHA256SUMS.txt'
  });
  assert.equal(selfUpdate.releaseAssetUrls('../../evil'), null);

  const digest = 'a'.repeat(64);
  const sums = `${'b'.repeat(64)}  ArtifactAtlas-macOS.dmg\n${digest}  ArtifactAtlas-macOS.zip\n`;
  assert.equal(selfUpdate.digestFromSums(sums, 'ArtifactAtlas-macOS.zip'), digest);
  assert.equal(selfUpdate.digestFromSums(sums, 'Other.zip'), null);
  assert.equal(selfUpdate.digestFromSums('not a sums file', 'ArtifactAtlas-macOS.zip'), null);

  const inBundle = '/Applications/ArtifactAtlas.app/Contents/Resources/app/src/ui/server.js';
  assert.equal(selfUpdate.findRunningAppBundle(inBundle), '/Applications/ArtifactAtlas.app');
  assert.equal(selfUpdate.findRunningAppBundle('/home/user/basket/src/ui/server.js'), null);

  const can = (appBundlePath, platform = 'darwin') => selfUpdate.canInstallInPlace({ appBundlePath, platform }).reason;
  assert.equal(can(null), 'NOT_PACKAGED');
  assert.equal(can('/Applications/ArtifactAtlas.app', 'linux'), 'NOT_MACOS');
  assert.equal(can('/Volumes/Artifact Atlas/ArtifactAtlas.app'), 'RUNNING_FROM_DISK_IMAGE');
  assert.equal(can('/private/var/folders/x/AppTranslocation/ABC/d/ArtifactAtlas.app'), 'TRANSLOCATED');
  assert.equal(can('/nonexistent-dir/ArtifactAtlas.app'), 'FOLDER_NOT_WRITABLE');

  // A standard account cannot write to Applications, but its own copy there can still be
  // updated where it is: only the bundle's Contents are swapped, on the same volume
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-inplace-')));
  try {
    const apps = path.join(root, 'Applications');
    const bundle = path.join(apps, 'ArtifactAtlas.app');
    fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
    const notWritable = (blocked) => (p) => !blocked.includes(p);
    const check = (blocked, stagingBase = root) =>
      selfUpdate.canInstallInPlace({ appBundlePath: bundle, platform: 'darwin', stagingBase, writable: notWritable(blocked) });
    assert.deepEqual(check([]), { ok: true, reason: null });
    assert.deepEqual(check([apps]), { ok: true, reason: null }, 'the folder holding it need not be writable');
    assert.equal(check([bundle]).reason, 'FOLDER_NOT_WRITABLE', 'the bundle itself must be');
    assert.equal(check([path.join(bundle, 'Contents')]).reason, 'FOLDER_NOT_WRITABLE', 'and its Contents');
    assert.equal(check([apps], path.join(root, 'missing')).reason, 'FOLDER_NOT_WRITABLE', 'a staging folder that cannot be compared is refused');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater: a download is kept only when it matches the published digest and comes from GitHub', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-selfupdate-'));
  const zipBytes = Buffer.from('pretend this is the release zip '.repeat(200));
  const goodDigest = cryptoMod.createHash('sha256').update(zipBytes).digest('hex');
  const requested = [];
  const fetchWith = (sumsDigest, finalHost = 'release-assets.githubusercontent.com') => async (url, init) => {
    requested.push({ url, init });
    return url.endsWith('SHA256SUMS.txt')
      ? downloadResponse(`${sumsDigest}  ArtifactAtlas-macOS.zip\n`, { url })
      : downloadResponse(zipBytes, { url: `https://${finalHost}/some/object` });
  };
  try {
    const zipPath = await selfUpdate.downloadVerifiedRelease({
      version: '0.5.0',
      stagingDir: path.join(root, 'ok'),
      fetchImpl: fetchWith(goodDigest)
    });
    assert.deepEqual(fs.readFileSync(zipPath), zipBytes);
    assert.ok(requested.every((r) => r.url.startsWith('https://github.com/yazicmert/Artifacts-Atlas/releases/download/v0.5.0/')));
    assert.ok(requested.every((r) => r.init.body === undefined), 'nothing is sent');

    await assert.rejects(
      selfUpdate.downloadVerifiedRelease({ version: '0.5.0', stagingDir: path.join(root, 'bad'), fetchImpl: fetchWith('c'.repeat(64)) }),
      /UPDATE_DIGEST_MISMATCH/
    );
    assert.equal(fs.existsSync(path.join(root, 'bad', 'ArtifactAtlas-macOS.zip')), false, 'a mismatching download is removed');

    await assert.rejects(
      selfUpdate.downloadVerifiedRelease({ version: '0.5.0', stagingDir: path.join(root, 'host'), fetchImpl: fetchWith(goodDigest, 'evil.example') }),
      /UPDATE_HOST_NOT_ALLOWED/
    );
    await assert.rejects(
      selfUpdate.downloadVerifiedRelease({ version: '0.5.0', stagingDir: path.join(root, 'nosum'), fetchImpl: async (url) => downloadResponse('nothing useful', { url }) }),
      /UPDATE_DIGEST_MISSING/
    );
    await assert.rejects(
      selfUpdate.downloadVerifiedRelease({ version: 'latest', stagingDir: path.join(root, 'v'), fetchImpl: fetchWith(goodDigest) }),
      /UPDATE_VERSION_INVALID/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater: a copy that cannot replace itself reports why, and the install route refuses', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-install-'));
  let requests = 0;
  const atlas = createAtlasServer({
    sandboxRoot: path.join(root, 'sandbox'),
    dataDir: root,
    appVersion: '0.4.2',
    appBundlePath: null,
    updateFetch: async () => {
      requests += 1;
      return releaseResponse({ tag_name: 'v0.6.0' });
    }
  });
  await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
  const call = async (urlPath, method) => {
    const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}${urlPath}`, {
      method,
      headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    const status = (await call('/api/update', 'GET')).data.update;
    assert.equal(status.updateAvailable, true);
    assert.equal(status.install.ok, false);
    assert.equal(status.install.phase, 'idle');

    const install = await call('/api/update/install', 'POST');
    assert.equal(install.status, 409);
    assert.equal(install.data.ok, false);
    assert.equal(requests, 1, 'nothing is downloaded when the copy cannot be replaced');
    assert.equal((await call('/api/update/install', 'GET')).status, 404);
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater: asked twice at once, one update is made', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-twice-')));
  const bundle = path.join(root, 'ArtifactAtlas.app');
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  const asked = [];
  const atlas = createAtlasServer({
    sandboxRoot: path.join(root, 'sandbox'),
    dataDir: root,
    appVersion: '0.4.2',
    platform: 'darwin',
    appBundlePath: bundle,
    updateFetch: async (url) => {
      asked.push(url.split('/').pop());
      await new Promise((resolve) => setTimeout(resolve, 80));
      if (url === RELEASES_API_URL) return releaseResponse({ tag_name: 'v0.6.0' });
      return { ok: false, status: 503, url };
    }
  });
  await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
  const install = async () => {
    const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}/api/update/install`, {
      method: 'POST',
      headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' },
      body: '{}'
    });
    return (await res.json()).error;
  };
  try {
    assert.deepEqual((await Promise.all([install(), install()])).sort(), ['UPDATE_ALREADY_RUNNING', 'UPDATE_DOWNLOAD_HTTP_503']);
    assert.equal(asked.filter((name) => name === 'SHA256SUMS.txt').length, 1);
    assert.equal(await install(), 'UPDATE_DOWNLOAD_HTTP_503', 'a failed one can be tried again');
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater: the swap helper refuses unexpected paths and keeps the previous version until done', () => {
  const script = selfUpdate.swapScript();
  assert.match(script, /case "\$APP" in \/\*\.app\) ;; \*\) echo "refusing/);
  assert.match(script, /case "\$NEW" in "\$STAGING"\/\*\/ArtifactAtlas\.app\) ;;/);
  // Replaced where it is, the bundle folder stays and only its Contents are swapped, the old
  // ones moved aside first and put back if the new ones cannot be moved in
  assert.ok(script.indexOf('mv "$APP/Contents" "$BACKUP/Contents"') < script.indexOf('mv "$NEW/Contents" "$APP/Contents"'));
  assert.match(script, /copy failed, restoring the previous version[\s\S]*mv "\$BACKUP\/Contents" "\$APP\/Contents"/);
  assert.match(script, /stat -f %d "\$APP"\)" = "\$\(stat -f %d "\$STAGING"\)/, 'only on the same volume, where a move is a rename');
  // Otherwise the old bundle is moved aside before the copy and restored if the copy fails
  assert.ok(script.indexOf('mv "$APP" "$BACKUP"') < script.indexOf('ditto "$NEW" "$APP"'));
  assert.match(script, /copy failed, restoring the previous version[\s\S]*mv "\$BACKUP" "\$APP"/);
  // The previous version is removed before the new one is opened
  assert.ok(script.indexOf('rm -rf "$STAGING/previous" "$STAGING/unpacked"') < script.lastIndexOf('/usr/bin/open "$REOPEN"'));
  assert.doesNotMatch(script, /open -n/);
  // Every rm stays inside the staging folder or is the half-copied app or Contents being replaced
  const removals = script.match(/rm -rf [^\n;]+/g) || [];
  assert.ok(removals.length > 0);
  for (const line of removals) {
    assert.ok(/^rm -rf ("\$STAGING\/[^"]+"( |$))+$/.test(line) || line === 'rm -rf "$APP"' || line === 'rm -rf "$APP/Contents"', line);
  }
});

test('updater: a copy that cannot be replaced where it is goes into an Applications folder', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-target-')));
  try {
    const home = path.join(root, 'home');
    const systemApps = path.join(root, 'Applications');
    fs.mkdirSync(home, { recursive: true });
    const resolve = (appBundlePath, extra = {}) =>
      selfUpdate.resolveInstallTarget({ appBundlePath, platform: 'darwin', homeDir: home, systemApplicationsDir: systemApps, ...extra });

    // A copy in a writable folder is replaced where it is
    const installed = path.join(root, 'Tools', 'ArtifactAtlas.app');
    fs.mkdirSync(path.join(installed, 'Contents'), { recursive: true });
    assert.deepEqual(resolve(installed), { ok: true, reason: null, targetPath: installed, relocates: false });

    // Opened from the disk image, with no Applications folder at all: the user's own one is used
    const fromImage = '/Volumes/Artifact Atlas/ArtifactAtlas.app';
    assert.deepEqual(resolve(fromImage), {
      ok: true,
      reason: 'RUNNING_FROM_DISK_IMAGE',
      targetPath: path.join(home, 'Applications', 'ArtifactAtlas.app'),
      relocates: true
    });

    // With a writable Applications folder, that one is preferred, also over an older copy in it
    fs.mkdirSync(path.join(systemApps, 'ArtifactAtlas.app'), { recursive: true });
    const translocated = '/private/var/folders/x/AppTranslocation/ABC/d/ArtifactAtlas.app';
    assert.equal(resolve(translocated).targetPath, path.join(systemApps, 'ArtifactAtlas.app'));
    assert.equal(resolve(translocated).reason, 'TRANSLOCATED');

    // Opened from Downloads (translocated): the copy it was opened from is replaced where it
    // is, so the Dock's copy is the one updated, whatever its folder is called
    const plist = (id) => `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`;
    const downloaded = path.join(root, 'Downloads', 'ArtifactAtlas 2.app');
    fs.mkdirSync(path.join(downloaded, 'Contents'), { recursive: true });
    fs.writeFileSync(path.join(downloaded, 'Contents', 'Info.plist'), plist(selfUpdate.APP_BUNDLE_ID));
    assert.deepEqual(resolve(translocated, { originalBundlePath: downloaded }), { ok: true, reason: null, targetPath: downloaded, relocates: false });
    // Never another app, a link, a relative path, a disk image or a translocated path
    const other = path.join(root, 'Downloads', 'Other.app');
    fs.mkdirSync(path.join(other, 'Contents'), { recursive: true });
    fs.writeFileSync(path.join(other, 'Contents', 'Info.plist'), plist('com.example.other'));
    const link = path.join(root, 'Downloads', 'Link.app');
    fs.symlinkSync(downloaded, link);
    for (const bad of [other, link, 'Downloads/ArtifactAtlas.app', '/Volumes/X/ArtifactAtlas.app', translocated, `${downloaded}/../ArtifactAtlas 2.app`, path.join(root, 'Downloads'), null]) {
      assert.equal(resolve(translocated, { originalBundlePath: bad }).relocates, true, `not used: ${bad}`);
    }
    // Only for a translocated copy
    assert.equal(resolve(fromImage, { originalBundlePath: downloaded }).targetPath, path.join(systemApps, 'ArtifactAtlas.app'));

    // Something that is not an app folder at the target is never replaced
    fs.rmSync(path.join(systemApps, 'ArtifactAtlas.app'), { recursive: true });
    fs.writeFileSync(path.join(systemApps, 'ArtifactAtlas.app'), 'a file, not a bundle');
    assert.equal(resolve(fromImage).targetPath, path.join(home, 'Applications', 'ArtifactAtlas.app'));

    assert.equal(resolve(null).ok, false);
    assert.equal(resolve(installed, { platform: 'win32' }).reason, 'NOT_MACOS');

    // The helper installs into a folder that has no copy yet, and reopens the running copy
    // when nothing could be installed
    const script = selfUpdate.swapScript();
    assert.match(script, /REOPEN="\$\{6:-\$APP\}"/);
    assert.match(script, /if \[ -e "\$APP" \]; then/);
    assert.match(script, /\[ "\$HAD_PREVIOUS" = "1" \] && mv "\$BACKUP" "\$APP"/);
    fs.writeFileSync(path.join(root, 'swap.sh'), script);
    assert.equal(spawnSync('/bin/bash', ['-n', path.join(root, 'swap.sh')]).status, process.platform === 'win32' ? null : 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater: an update that did not finish is reported once, with the helper\'s reason', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-failed-update-'));
  const staging = path.join(root, 'staging');
  fs.mkdirSync(staging);
  assert.equal(selfUpdate.readSwapFailure(staging), null);
  fs.writeFileSync(path.join(staging, 'update.log'), 'update started\ninstalled\nupdate finished with status 0\n');
  assert.equal(selfUpdate.readSwapFailure(staging), null);
  fs.writeFileSync(path.join(staging, 'update.log'), 'update started\nmv: Operation not permitted\nfailed: could not move the installed copy aside\n');
  assert.equal(selfUpdate.readSwapFailure(staging), 'could not move the installed copy aside');

  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ pendingUpdate: { version: '0.6.0', stagingDir: staging } }));
  const start = (appVersion) =>
    createAtlasServer({
      sandboxRoot: path.join(root, 'sandbox'),
      dataDir: root,
      appVersion,
      appBundlePath: null,
      updateFetch: async () => releaseResponse({ tag_name: 'v0.6.0' })
    });
  const lastFailure = async (atlas) => {
    await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
    const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}/api/update`, { headers: { 'X-Atlas-Token': atlas.sessionToken } });
    const data = await res.json();
    await atlas.shutdown();
    return data.update.install.lastFailure;
  };
  try {
    // Still the old version after an update was started: the reason is shown
    assert.deepEqual(await lastFailure(start('0.5.0')), { version: '0.6.0', detail: 'could not move the installed copy aside' });
    // It is reported once
    assert.equal(await lastFailure(start('0.5.0')), null);
    // The new version starting is not a failure
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ pendingUpdate: { version: '0.6.0', stagingDir: staging } }));
    assert.equal(await lastFailure(start('0.6.0')), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater: the window is told when this copy runs from the disk image, and which copy an update moved', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-copy-notice-'));
  const applications = path.join(root, 'Applications');
  const writeBundle = (bundle, id, version) => {
    fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
    fs.writeFileSync(
      path.join(bundle, 'Contents', 'Info.plist'),
      `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`
    );
  };
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const volumesDir = path.join(root, 'Volumes');
  fs.mkdirSync(volumesDir);
  try {
    // No copy in Applications yet
    assert.equal(selfUpdate.installedCopy({ appBundlePath: '/Volumes/Artifact Atlas/ArtifactAtlas.app', homeDir: home, systemApplicationsDir: applications }), null);
    // Another app's bundle under the same name is not offered
    writeBundle(path.join(applications, 'ArtifactAtlas.app'), 'com.example.other', '9.9.9');
    assert.equal(selfUpdate.installedCopy({ appBundlePath: '/Volumes/Artifact Atlas/ArtifactAtlas.app', homeDir: home, systemApplicationsDir: applications }), null);
    writeBundle(path.join(applications, 'ArtifactAtlas.app'), 'com.artifactatlas.desktop', '0.6.0');
    const installed = { path: path.join(applications, 'ArtifactAtlas.app'), version: '0.6.0' };
    assert.deepEqual(selfUpdate.installedCopy({ appBundlePath: '/Volumes/Artifact Atlas/ArtifactAtlas.app', homeDir: home, systemApplicationsDir: applications }), installed);
    // The running copy itself is not "another copy"
    assert.equal(selfUpdate.installedCopy({ appBundlePath: installed.path, homeDir: home, systemApplicationsDir: applications }), null);

    const start = (appVersion, appBundlePath) =>
      createAtlasServer({
        sandboxRoot: path.join(root, 'sandbox'),
        dataDir: root,
        appVersion,
        platform: 'darwin',
        liveHomeDir: home,
        appBundlePath,
        systemApplicationsDir: applications,
        volumesDir,
        updateFetch: async () => releaseResponse({ tag_name: 'v0.6.0' })
      });
    const copyOf = async (atlas) => {
      await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
      const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}/api/update`, { headers: { 'X-Atlas-Token': atlas.sessionToken } });
      const data = await res.json();
      await atlas.shutdown();
      return data.update.install.copy;
    };

    // Running the disk image's copy while one is in Applications
    assert.deepEqual(await copyOf(start('0.5.0', '/Volumes/Artifact Atlas/ArtifactAtlas.app')), {
      path: '/Volumes/Artifact Atlas/ArtifactAtlas.app',
      onDiskImage: true,
      installed,
      mountedImages: [],
      relocatedFrom: null
    });

    // An update moved the disk image's copy into Applications: said once, by the new version
    const staging = path.join(root, 'staging');
    fs.mkdirSync(staging);
    fs.writeFileSync(
      path.join(root, 'settings.json'),
      JSON.stringify({ pendingUpdate: { version: '0.6.0', stagingDir: staging, relocatedFrom: '/Volumes/Artifact Atlas/ArtifactAtlas.app' } })
    );
    assert.deepEqual(await copyOf(start('0.6.0', installed.path)), {
      path: installed.path,
      onDiskImage: false,
      installed: null,
      mountedImages: [],
      relocatedFrom: '/Volumes/Artifact Atlas/ArtifactAtlas.app'
    });
    assert.equal((await copyOf(start('0.6.0', installed.path))).relocatedFrom, null);

    // The app's disk images still mounted while the copy in Applications runs: only volumes
    // named like its disk image are looked at, and only a bundle with this app's identifier counts
    writeBundle(path.join(volumesDir, 'Artifact Atlas', 'ArtifactAtlas.app'), 'com.artifactatlas.desktop', '0.5.0');
    writeBundle(path.join(volumesDir, 'Artifact Atlas 1', 'ArtifactAtlas.app'), 'com.artifactatlas.desktop', '0.4.0');
    writeBundle(path.join(volumesDir, 'Backup Disk', 'ArtifactAtlas.app'), 'com.artifactatlas.desktop', '0.3.0');
    writeBundle(path.join(volumesDir, 'Artifact Atlas 2', 'ArtifactAtlas.app'), 'com.example.other', '0.2.0');
    fs.mkdirSync(path.join(volumesDir, 'Artifact Atlas 3'));
    const mounted = [
      { volume: 'Artifact Atlas', path: path.join(volumesDir, 'Artifact Atlas', 'ArtifactAtlas.app'), version: '0.5.0' },
      { volume: 'Artifact Atlas 1', path: path.join(volumesDir, 'Artifact Atlas 1', 'ArtifactAtlas.app'), version: '0.4.0' }
    ];
    assert.deepEqual(selfUpdate.mountedDiskImageCopies({ volumesDir }), mounted);
    assert.deepEqual(selfUpdate.mountedDiskImageCopies({ volumesDir: path.join(root, 'missing') }), []);
    assert.deepEqual((await copyOf(start('0.6.0', installed.path))).mountedImages, mounted);
    // A copy running from the disk image is told about that instead
    assert.deepEqual((await copyOf(start('0.5.0', '/Volumes/Artifact Atlas/ArtifactAtlas.app'))).mountedImages, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('reopen: the helper waits for the app to end, then opens the bundle by its exact path', { skip: process.platform === 'win32' }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-reopen-')));
  const opened = path.join(root, 'opened');
  const appBundlePath = `/Applications/My "$(touch ${root}/ran)" & Apps/ArtifactAtlas.app`;
  const app = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    await new Promise((resolve) => {
      selfUpdate.launchReopen({
        appBundlePath,
        appPid: app.pid,
        // The same helper, with a stand-in for macOS's `open` that notes what it was given
        spawnImpl: (cmd, args, opts) => {
          const note = 'printf "%s|%s" "$ATLAS_REOPEN_APP" >' + opened;
          spawn(cmd, [args[0], args[1].replace('/usr/bin/open', note), ...args.slice(2)], opts).on('exit', resolve);
          // The test waits for it
          return { unref() {} };
        }
      });
    });
    assert.equal(app.signalCode, 'SIGTERM');
    assert.equal(fs.readFileSync(opened, 'utf8'), `|${appBundlePath}`);
    assert.deepEqual(fs.readdirSync(root), ['opened'], 'nothing in the path was run');
  } finally {
    app.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('reopen: only this app\'s own bundle is opened, after it quits, and only from the Mac app', async () => {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { unref() {} };
  };
  selfUpdate.launchReopen({ appBundlePath: '/Applications/ArtifactAtlas.app', appPid: 4321, spawnImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, '/bin/bash');
  assert.equal(calls[0].args[0], '-c');
  assert.match(calls[0].args[1], /kill -TERM "\$1"/);
  assert.match(calls[0].args[1], /\/usr\/bin\/open "\$APP"$/);
  assert.deepEqual(calls[0].args.slice(2), ['atlas-reopen', '4321']);
  assert.equal(calls[0].opts.env.ATLAS_REOPEN_APP, '/Applications/ArtifactAtlas.app');
  assert.equal(calls[0].opts.detached, true);
  assert.throws(() => selfUpdate.launchReopen({ appBundlePath: 'relative/ArtifactAtlas.app', appPid: 4321, spawnImpl }), /NOT_PACKAGED/);
  assert.throws(() => selfUpdate.launchReopen({ appBundlePath: '/Applications/Other', appPid: 4321, spawnImpl }), /NOT_PACKAGED/);
  assert.throws(() => selfUpdate.launchReopen({ appBundlePath: '/Applications/ArtifactAtlas.app', appPid: 1, spawnImpl }), /NO_APP_PROCESS/);
  assert.equal(calls.length, 1);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-reopen-'));
  const reopened = [];
  const start = (extra) =>
    createAtlasServer({
      sandboxRoot: path.join(root, 'sandbox'),
      dataDir: root,
      appVersion: '0.5.0',
      updateFetch: async () => releaseResponse({ tag_name: 'v0.5.0' }),
      launchReopen: (args) => reopened.push(args),
      ...extra
    });
  const call = async (atlas) => {
    await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${atlas.server.address().port}`;
    const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
    const permissions = await (await fetch(`${base}/api/permissions`, { headers })).json();
    const res = await fetch(`${base}/api/app/reopen`, { method: 'POST', headers, body: '{}' });
    const body = await res.json();
    const reveal = await fetch(`${base}/api/app/reveal`, { method: 'POST', headers, body: '{}' });
    const revealBody = await reveal.json();
    await atlas.shutdown();
    return { canReopen: permissions.canReopen, appCopyPath: permissions.appCopyPath, status: res.status, body, reveal: { status: reveal.status, ...revealBody } };
  };
  try {
    // Run from source or on another system: nothing to reopen
    assert.deepEqual(await call(start({ platform: 'linux', appBundlePath: null })), {
      canReopen: false,
      appCopyPath: null,
      status: 409,
      body: { ok: false, error: 'REOPEN_NOT_AVAILABLE' },
      reveal: { status: 409, ok: false, error: 'REVEAL_NOT_AVAILABLE' }
    });
    assert.equal(reopened.length, 0);
    // The Mac app reopens its own bundle
    // The Mac app reopens its own bundle, and shows that bundle in Finder (never another path)
    assert.deepEqual(await call(start({ platform: 'darwin', appBundlePath: '/Applications/ArtifactAtlas.app', appPid: 4321, simulateSystemOpen: true })), {
      canReopen: true,
      appCopyPath: '/Applications/ArtifactAtlas.app',
      status: 200,
      body: { ok: true },
      reveal: { status: 200, ok: true, revealed: false, path: '/Applications/ArtifactAtlas.app' }
    });
    assert.deepEqual(reopened, [{ appBundlePath: '/Applications/ArtifactAtlas.app', appPid: 4321 }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('A Mac update is installed only when the developer of every release signed it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-signer-'));
  const plist = `<plist><dict><key>CFBundleIdentifier</key><string>${selfUpdate.APP_BUNDLE_ID}</string>
<key>CFBundleShortVersionString</key><string>0.6.0</string></dict></plist>`;
  // ditto and codesign exist on a Mac only; what they are asked, and what a refusal does, is checked here
  const staged = (codesign, extra = {}) => {
    const calls = [];
    const run = (tool, args) => {
      if (tool === '/usr/bin/ditto') {
        const contents = path.join(args.at(-1), 'ArtifactAtlas.app', 'Contents');
        fs.mkdirSync(contents, { recursive: true });
        fs.writeFileSync(path.join(contents, 'Info.plist'), plist);
        return;
      }
      assert.equal(tool, '/usr/bin/codesign');
      calls.push(args);
      codesign(args);
    };
    const bundle = selfUpdate.stageVerifiedBundle({ zipPath: 'x.zip', stagingDir: root, expectedVersion: '0.6.0', run, ...extra });
    return { bundle, calls };
  };
  const signer = (args) => args.find((a) => a.startsWith('-R='));
  try {
    const { bundle, calls } = staged(() => {});
    assert.ok(bundle.endsWith('ArtifactAtlas.app'));
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes('--deep') && calls[0].includes('--strict'));
    assert.equal(signer(calls[1]), `-R=${selfUpdate.RELEASE_REQUIREMENT}`);
    assert.ok(calls.every((args) => args.at(-1) === bundle));

    assert.throws(() => staged(() => { throw new Error('altered'); }), /UPDATE_SIGNATURE_BROKEN/);
    assert.throws(() => staged((args) => { if (signer(args)) throw new Error('another team'); }), /UPDATE_SIGNED_BY_SOMEONE_ELSE/);
    assert.throws(() => staged((args) => { if (signer(args)) throw new Error(); }, { requirement: undefined }), /UPDATE_SIGNED_BY_SOMEONE_ELSE/, 'a missing value is the default');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.match(selfUpdate.RELEASE_REQUIREMENT, /^anchor apple generic and identifier "com\.artifactatlas\.desktop" and /);
  assert.match(selfUpdate.RELEASE_REQUIREMENT, /certificate leaf\[subject\.OU\] = "[A-Z0-9]{10}"$/);
  // The app itself never asks for less
  const server = fs.readFileSync(new URL('../src/ui/server/updates.js', import.meta.url), 'utf8');
  assert.match(server, /stageVerifiedBundle\(\{ zipPath, stagingDir, expectedVersion: status\.latestVersion \}\)/);
});

test('An update that was refused never leads to the download page', () => {
  const app = fs.readFileSync(new URL('../src/ui/public/app.js', import.meta.url), 'utf8');
  const listed = /const UPDATE_REFUSED_REASONS = \{([\s\S]*?)\};/.exec(app)[1];
  for (const code of ['UPDATE_SIGNED_BY_SOMEONE_ELSE', 'UPDATE_SIGNATURE_BROKEN', 'UPDATE_DIGEST_MISMATCH', 'UPDATE_BUNDLE_ID_MISMATCH', 'UPDATE_VERSION_MISMATCH']) {
    assert.ok(listed.includes(`${code}:`), code);
  }
  const click = app.slice(app.indexOf('async function installOrOpenUpdate()'));
  assert.ok(click.indexOf('if (updateRefused(') < click.indexOf("openSystemTarget('update:latest')"), 'the refusal is looked at first');
});
