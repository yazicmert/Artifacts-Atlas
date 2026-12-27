import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createAtlasServer } from '../src/ui/server.js';

test('HTTP Desktop UI Server & REST API end-to-end integration test', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-server-test-'));
  const { server, service, sessionToken } = createAtlasServer({ sandboxRoot, dataDir: sandboxRoot });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.equal(address.address, '127.0.0.1', 'Server must bind strictly to loopback 127.0.0.1');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Verify UI HTML serves cleanly and injects atlas-api-token meta tag
    const htmlRes = await fetch(`${baseUrl}/?token=${sessionToken}`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('Drop an app to see what it left behind.'));
    assert.ok(htmlText.includes('meta name="atlas-api-token"'));

    assert.ok(htmlText.includes(`content="${sessionToken}"`));

    // 2. Verify /api/bootstrap (token is always required, even without an explicit --api-token)
    assert.equal((await fetch(`${baseUrl}/api/bootstrap`)).status, 401);
    const bootRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { 'X-Atlas-Token': sessionToken }
    });
    const bootData = await bootRes.json();
    assert.equal(bootData.ok, true);
    assert.ok(bootData.availableBundles.length >= 4);

    const claudeBundle = bootData.availableBundles.find((b) => b.name === 'Claude Code');
    assert.ok(claudeBundle);

    // 3. Verify /api/app/identify
    const idRes = await fetch(`${baseUrl}/api/app/identify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({ bundlePath: claudeBundle.bundlePath })
    });
    const idData = await idRes.json();
    assert.equal(idData.ok, true);
    assert.equal(idData.application.bundleId, 'com.anthropic.claudefordesktop');
    assert.equal(idData.sessionRecords, 'traced');

    // 4. Verify /api/scan/start
    const scanRes = await fetch(`${baseUrl}/api/scan/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({ bundlePath: claudeBundle.bundlePath })
    });
    const scanData = await scanRes.json();
    assert.equal(scanData.ok, true);
    assert.ok(scanData.state.graph.treemap.byFolder.every((row) => !row.artifactIds), 'file ids stay on the server');
    const rootRes = await fetch(`${baseUrl}/api/map/level`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({ levelId: 'root' })
    });
    const rootLevel = (await rootRes.json()).level;
    assert.ok(rootLevel.nodes.length >= 4 && rootLevel.nodes.length <= 60);

    // 5. Verify /api/graph/trace on a low-risk artifact
    // The file list stays on the server; the UI asks for ids by description
    const safeRes = await fetch(`${baseUrl}/api/selection/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({ kind: 'safe' })
    });
    const safeData = await safeRes.json();
    assert.ok(safeData.artifactIds.length > 0);
    assert.equal(safeData.summary.count, safeData.artifactIds.length);
    assert.ok(safeData.summary.physicalBytes > 0);
    const lowRiskArt = { id: safeData.artifactIds[0] };
    assert.equal(scanData.state.artifacts, undefined);

    const traceRes = await fetch(`${baseUrl}/api/graph/trace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({ nodeId: lowRiskArt.id })
    });
    const traceData = await traceRes.json();
    assert.equal(traceData.ok, true);
    assert.ok(traceData.trace.highlightedNodeIds.includes(lowRiskArt.id));

    // 6. Verify /api/cleanup/review & /api/cleanup/quarantine & /api/cleanup/restore
    const revRes = await fetch(`${baseUrl}/api/cleanup/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({ artifactIds: [lowRiskArt.id] })
    });
    const revData = await revRes.json();
    assert.equal(revData.ok, true);
    assert.equal(revData.review.totalEligibleCount, 1);

    const qRes = await fetch(`${baseUrl}/api/cleanup/quarantine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({
        artifactIds: [lowRiskArt.id],
        confirmationToken: revData.review.confirmationToken
      })
    });
    const qData = await qRes.json();
    assert.equal(qData.ok, true);
    assert.equal(qData.quarantinedEntries.length, 1);

    const restoreRes = await fetch(`${baseUrl}/api/cleanup/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({
        entryId: qData.quarantinedEntries[0].id,
        conflictStrategy: 'FAIL_IF_EXISTS'
      })
    });
    const restoreData = await restoreRes.json();
    assert.equal(restoreData.ok, true);
    assert.equal(restoreData.restored, true);

    // 7. Emptying the Quarantine: nothing before 30 days, then exactly the confirmed list, once
    const post = async (route, body) => {
      const res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
        body: JSON.stringify(body)
      });
      return { status: res.status, data: await res.json() };
    };
    const rev2 = (await post('/api/cleanup/review', { artifactIds: [lowRiskArt.id] })).data;
    const held = (await post('/api/cleanup/quarantine', { artifactIds: [lowRiskArt.id], confirmationToken: rev2.review.confirmationToken })).data.quarantinedEntries[0];
    assert.equal((await post('/api/quarantine/purge/prepare', {})).data.purge.count, 0);
    const aged = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    service.sqliteStore.db.prepare('UPDATE quarantine_entries SET quarantined_at = ? WHERE id = ?').run(aged, held.id);
    const manifest = JSON.parse(fs.readFileSync(held.manifestPath, 'utf8'));
    fs.writeFileSync(held.manifestPath, JSON.stringify({ ...manifest, quarantinedAt: aged }));
    const prepared = (await post('/api/quarantine/purge/prepare', {})).data.purge;
    assert.equal(prepared.count, 1);
    assert.equal((await post('/api/quarantine/purge', { token: 'purge_guess' })).status, 409);
    // The list is asked for again before confirming
    const again = (await post('/api/quarantine/purge/prepare', {})).data.purge;
    const purged = await post('/api/quarantine/purge', { token: again.token });
    assert.equal(purged.status, 200);
    assert.equal(purged.data.purgedCount, 1);
    assert.equal(fs.existsSync(held.quarantinePath), false);
    assert.equal(purged.data.quarantine.entries.find((e) => e.id === held.id).status, 'PURGED');
    assert.equal((await post('/api/quarantine/purge', { token: again.token })).status, 409, 'used once');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    service.sqliteStore.close();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('Local API protection: enforces X-Atlas-Token authentication and blocks cross-origin CSRF', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-sec-test-'));
  const secretToken = 'test_secret_token_998877';
  const { server, shutdown } = createAtlasServer({
    sandboxRoot,
    dataDir: sandboxRoot,
    apiToken: secretToken
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Unauthenticated /api/bootstrap must fail with 401
    const unauthRes = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(unauthRes.status, 401);

    // 2. Authenticated /api/bootstrap with X-Atlas-Token succeeds
    const authRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { 'X-Atlas-Token': secretToken }
    });
    assert.equal(authRes.status, 200);

    // A body that is no object is read as an empty one, not as an error of the app's own
    const empty = await fetch(`${baseUrl}/api/mode`, { method: 'POST', headers: { 'X-Atlas-Token': secretToken }, body: 'null' });
    assert.ok(!(await empty.json()).unexpected);

    // 3. Cross-origin request with Origin: https://evil.example.com must fail with 403
    const csrfRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: {
        'X-Atlas-Token': secretToken,
        Origin: 'https://evil.example.com'
      }
    });
    assert.equal(csrfRes.status, 403);
  } finally {
    await shutdown();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('The page gives the key only to a window that was opened with it', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-page-key-'));
  const { server, sessionToken, shutdown } = createAtlasServer({ sandboxRoot, dataDir: sandboxRoot });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const stale = 'a'.repeat(64);
    const without = [
      ['/', {}],
      ['/index.html', {}],
      ['//index.html', {}],
      ['/./index.html', {}],
      ['/x/../index.html', {}],
      ['/%2e/index.html', {}],
      ['/index.html/', {}],
      ['/INDEX.HTML', {}],
      ['/?token=', {}],
      [`/?token=${stale}`, {}],
      ['/', { Cookie: `atlas_token=${stale}` }],
      ['/', { Cookie: 'atlas_token=' }]
    ];
    for (const [address, headers] of without) {
      const res = await fetch(baseUrl + address, { headers });
      const text = await res.text();
      assert.ok([401, 404].includes(res.status), `${address}: ${res.status}`);
      assert.equal(res.headers.get('set-cookie'), null, address);
      assert.ok(!text.includes(sessionToken) && !text.includes('atlas-api-token') && !text.includes('atlas-start'), address);
    }
    const locked = await fetch(`${baseUrl}/`);
    assert.equal(locked.status, 401);
    assert.match(await locked.text(), /Open Artifact Atlas from the app/);

    // Opened by the app, also in a browser that still has the cookie of an earlier start
    const opened = await fetch(`${baseUrl}/?token=${sessionToken}`, { headers: { Cookie: `atlas_token=${stale}` } });
    assert.equal(opened.status, 200);
    assert.equal(opened.headers.get('referrer-policy'), 'no-referrer');
    const cookie = opened.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    // Loaded again without the key in its address
    const again = await fetch(`${baseUrl}/`, { headers: { Cookie: cookie.split(';')[0] } });
    assert.equal(again.status, 200);
    assert.ok((await again.text()).includes(`content="${sessionToken}"`));
    // An address opens the page and nothing else
    assert.equal((await fetch(`${baseUrl}/api/bootstrap?token=${sessionToken}`)).status, 401);
  } finally {
    await shutdown();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('The key reaches the backend in its environment only, and its output does not repeat it', async () => {
  for (const given of ['spawn_key_123', null]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-key-'));
    const env = { ...process.env };
    delete env.ATLAS_API_TOKEN;
    if (given) env.ATLAS_API_TOKEN = given;
    const child = spawn(process.execPath, [path.resolve('src/cli.js'), 'serve', '--port', '0', '--data-dir', dataDir, '--watch-stdin'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env
    });
    try {
      const output = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('not ready')), 15000);
        let buffer = '';
        child.stdout.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          if (!buffer.includes('Available .apps')) return;
          clearTimeout(timeout);
          resolve(buffer);
        });
        child.on('error', reject);
      });
      const { url } = JSON.parse(/ATLAS_SERVER_READY:(.*)/.exec(output)[1]);
      const page = /Local Desktop UI:\s+(\S+)/.exec(output)[1];
      if (given) {
        assert.ok(!output.includes(given));
        assert.equal((await fetch(`${url}/?token=${given}`)).status, 200);
        assert.equal((await fetch(page)).status, 401);
      } else {
        assert.match(page, /\/\?token=[0-9a-f]{64}$/, 'the address to open is the whole one');
        assert.equal((await fetch(page)).status, 200);
      }
    } finally {
      const gone = new Promise((resolve) => child.on('exit', resolve));
      child.stdin.end();
      await gone;
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
  // Every user of a computer can read a program's arguments
  for (const file of ['src/cli.js', 'Sources/ArtifactAtlasCore/Services/BackendProcessManager.swift', 'packaging/windows/Backend.cs']) {
    assert.doesNotMatch(fs.readFileSync(path.resolve(file), 'utf8'), /--api-token/, file);
  }
  assert.match(fs.readFileSync(path.resolve('src/cli.js'), 'utf8'), /delete process\.env\.ATLAS_API_TOKEN/);
});

test('Spawned backend lifecycle: starts on loopback port 0 and shuts down cleanly when stdin closes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-spawn-test-'));
  const cliPath = path.resolve('src/cli.js');

  const child = spawn(
    process.execPath,
    [cliPath, 'serve', '--port', '0', '--data-dir', dataDir, '--watch-stdin'],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );

  try {
    const readyPayload = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for ATLAS_SERVER_READY')), 8000);
      let buffer = '';
      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (const line of buffer.split('\n')) {
          if (line.startsWith('ATLAS_SERVER_READY:')) {
            clearTimeout(timeout);
            resolve(JSON.parse(line.slice('ATLAS_SERVER_READY:'.length)));
          }
        }
      });
      child.on('error', reject);
    });

    assert.equal(readyPayload.host, '127.0.0.1');
    assert.ok(readyPayload.port > 0);

    const healthRes = await fetch(`${readyPayload.url}/api/health`);
    assert.equal(healthRes.status, 200);

    // Closing stdin simulates the parent macOS app exiting
    const exitPromise = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    child.stdin.end();
    const exitCode = await exitPromise;
    assert.equal(exitCode, 0);
  } finally {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already exited
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('A large move runs in the background: the server keeps answering, other cleanups wait, the result is taken once', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-server-move-'));
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot, dataDir: sandboxRoot, scheduledDeletions: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, body) => {
    const res = await fetch(`${base}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    // Kept-alive connections outlast a busy end of a move, so the window's polling is not reset
    assert.ok(server.keepAliveTimeout >= 30_000);
    assert.ok(server.headersTimeout > server.keepAliveTimeout);
    const boot = (await call('/api/bootstrap')).data;
    const claude = boot.availableBundles.find((b) => b.name === 'Claude Code');
    // Many safe cache files in the sample, so the move takes a while
    const cache = path.join(fs.realpathSync(sandboxRoot), 'sandbox-home', 'Library', 'Caches', 'com.anthropic.claudefordesktop', 'Cache_Data');
    fs.mkdirSync(cache, { recursive: true });
    for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(cache, `f_${i}`), 'x');
    assert.equal((await call('/api/scan/start', { bundlePath: claude.bundlePath })).data.ok, true);
    const ids = (await call('/api/selection/resolve', { kind: 'safe' })).data.artifactIds;
    assert.ok(ids.length >= 3000);
    const review = (await call('/api/cleanup/review', { artifactIds: ids })).data.review;
    assert.ok(review.confirmationToken);

    const started = await call('/api/cleanup/quarantine', { artifactIds: ids, confirmationToken: review.confirmationToken, background: true });
    assert.equal(started.status, 202);
    // While it runs: other requests are answered, and another cleanup or a restore waits
    assert.equal((await call('/api/health')).status, 200);
    const busy = await call('/api/cleanup/restore', { entryId: 'x' });
    if (busy.status === 409) assert.match(busy.data.error, /BUSY_MOVING/);

    let progress = (await call('/api/cleanup/quarantine/progress')).data;
    for (let i = 0; i < 600 && progress.progress; i++) {
      await new Promise((r) => setTimeout(r, 100));
      progress = (await call('/api/cleanup/quarantine/progress')).data;
    }
    assert.equal(progress.finished, true);
    const result = await call('/api/cleanup/quarantine/result');
    assert.equal(result.status, 200);
    assert.equal(result.data.quarantinedEntries.length, ids.length);
    assert.equal((await call('/api/cleanup/quarantine/result')).status, 404, 'the result is taken once');

    // Put Back works once the move is done
    const entry = result.data.quarantine.entries[0];
    assert.equal(result.data.quarantine.heldCount, ids.length);
    assert.ok(JSON.stringify(result.data.quarantine).length < 2e6, 'the window gets a summary, not every entry');
    const restored = await call('/api/cleanup/restore', { entryId: entry.id });
    assert.equal(restored.status, 200);
  } finally {
    await shutdown();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('Review first by folder: groups instead of files, a group selects its files, Keep is remembered', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-review-groups-'));
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot, dataDir: sandboxRoot, scheduledDeletions: false, simulateSystemOpen: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, body) => {
    const res = await fetch(`${base}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    const home = path.join(fs.realpathSync(sandboxRoot), 'sandbox-home');
    // Two sessions' working files in one folder pattern, under the app's .tmp
    for (const sid of ['3f2a1b4c-1111-2222-3333-444455556666', '7e9d0c1b-aaaa-bbbb-cccc-ddddeeeeffff']) {
      for (let i = 0; i < 5; i++) {
        const f = path.join(home, '.claude', 'work', sid, 'out', `part-${i}.bin`);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, 'x'.repeat(100));
      }
    }
    const claude = (await call('/api/bootstrap')).data.availableBundles.find((b) => b.name === 'Claude Code');
    await call('/api/scan/start', { bundlePath: claude.bundlePath });
    const review = (await call('/api/review-groups')).data.review;
    const work = review.groups.find((g) => g.label.endsWith('/.claude/work/*/out'));
    assert.ok(work, 'the two sessions\' folders are one group');
    assert.equal(work.count, 10);
    assert.ok(!('artifactIds' in work), 'file ids stay on the server');
    assert.ok(work.examples.length > 0 && work.examples.length <= 3);

    const sel = (await call('/api/selection/resolve', { kind: 'review-group', groupId: work.id })).data;
    assert.equal(sel.artifactIds.length, 10);
    const shown = await call('/api/finder/reveal', { targetId: `review-group:${work.id}` });
    assert.equal(shown.status, 200);
    assert.ok(shown.data.path.endsWith(path.join('.claude', 'work')), 'the folder before the session IDs');

    const kept = (await call('/api/review-groups/keep', { groupId: work.id })).data.review;
    assert.ok(!kept.groups.some((g) => g.id === work.id));
    assert.ok(kept.kept.some((g) => g.id === work.id));
    // Remembered across a new scan
    await call('/api/scan/start', { bundlePath: claude.bundlePath });
    assert.ok((await call('/api/review-groups')).data.review.kept.some((g) => g.id === work.id));
    const again = (await call('/api/review-groups/keep', { groupId: work.id, keep: false })).data.review;
    assert.ok(again.groups.some((g) => g.id === work.id));

    // Settings → Cleanup lists kept groups by app and forgets them by their place in the list
    await call('/api/review-groups/keep', { groupId: work.id });
    const cleanup = (await call('/api/settings/cleanup')).data.cleanup;
    assert.equal(cleanup.kept.length, 1);
    assert.equal(cleanup.kept[0].name, 'Claude Code', 'shown by the app\'s name');
    assert.ok(cleanup.kept[0].groups[0].label.endsWith('/.claude/work/*/out'));
    assert.equal(cleanup.quarantine.heldCount, 0);
    assert.equal(cleanup.quarantine.scheduled.count, 0);
    assert.equal(cleanup.scheduledDeletions, null);
    assert.equal((await call('/api/settings/kept-groups/forget', { app: 5 })).status, 404);
    assert.equal((await call('/api/settings/kept-groups/forget', { app: 0, group: 9 })).status, 404);
    assert.equal((await call('/api/settings/kept-groups/forget', { app: '../x' })).status, 404);
    const forgotten = (await call('/api/settings/kept-groups/forget', { app: 0, group: 0 })).data.cleanup;
    assert.equal(forgotten.kept.length, 0);
    assert.ok((await call('/api/review-groups')).data.review.groups.some((g) => g.id === work.id), 'offered again');
  } finally {
    await shutdown();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('A scan waits for a folder it cannot read: Try Again reads it, Skip goes on, Cancel ends the wait', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-scan-permission-'));
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot, dataDir: sandboxRoot, scheduledDeletions: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, body) => {
    const res = await fetch(`${base}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  const realAccess = fs.accessSync;
  try {
    const home = path.join(fs.realpathSync(sandboxRoot), 'sandbox-home');
    const locked = path.join(home, '.claude', 'locked');
    fs.mkdirSync(locked, { recursive: true });
    fs.writeFileSync(path.join(locked, 'inside.log'), 'x');
    // The system refuses this folder until the user allows it
    let allowed = false;
    fs.accessSync = (p, mode) => {
      if (!allowed && String(p) === locked) {
        const err = new Error('EPERM: operation not permitted');
        err.code = 'EPERM';
        throw err;
      }
      return realAccess(p, mode);
    };
    const claude = (await call('/api/bootstrap')).data.availableBundles.find((b) => b.name === 'Claude Code');
    const waitForPermission = async () => {
      for (let i = 0; i < 200; i++) {
        const p = (await call('/api/scan/progress')).data;
        if (p.permission) return p.permission;
        await new Promise((r) => setTimeout(r, 25));
      }
      return null;
    };
    const result = async () => {
      for (let i = 0; i < 400; i++) {
        const r = await call('/api/scan/result');
        if (!r.data.pending) return r;
        await new Promise((r2) => setTimeout(r2, 25));
      }
      return null;
    };

    // Try Again after allowing: the folder is read
    assert.equal((await call('/api/scan/start', { bundlePath: claude.bundlePath, background: true })).status, 202);
    const asked = await waitForPermission();
    assert.ok(asked, 'the scan asks');
    assert.deepEqual(asked.paths, [locked]);
    allowed = true;
    assert.equal((await call('/api/scan/permission', { id: asked.id, decision: 'retry' })).status, 200);
    const done = await result();
    assert.equal(done.status, 200);
    assert.equal((await call('/api/selection/resolve', { kind: 'safe' })).status, 200);
    assert.ok(done.data.state.scan.permissionLimitations.every((l) => l.path !== locked));

    // Skip: the scan goes on without it and says so
    allowed = false;
    await call('/api/scan/start', { bundlePath: claude.bundlePath, background: true });
    const again = await waitForPermission();
    await call('/api/scan/permission', { id: again.id, decision: 'skip' });
    const skipped = await result();
    assert.equal(skipped.status, 200);
    assert.ok(skipped.data.state.scan.permissionLimitations.some((l) => l.path === locked));

    // Cancel while it waits: the wait ends and the scan stops
    await call('/api/scan/start', { bundlePath: claude.bundlePath, background: true });
    assert.ok(await waitForPermission());
    await call('/api/scan/cancel', {});
    const cancelled = await result();
    assert.equal(cancelled.status, 409);
    assert.equal(cancelled.data.error, 'SCAN_CANCELLED');
    assert.equal((await call('/api/scan/progress')).data.permission, null);
  } finally {
    fs.accessSync = realAccess;
    await shutdown();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('A scan that cannot read an app data folder asks before anything else, and says it is waiting', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-early-permission-'));
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot, dataDir: sandboxRoot, scheduledDeletions: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, body) => {
    const res = await fetch(`${base}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  const realReaddir = fs.readdirSync;
  try {
    const locked = path.join(fs.realpathSync(sandboxRoot), 'sandbox-home', 'Library', 'Caches');
    fs.readdirSync = (p, o) => {
      if (String(p) === locked) {
        const err = new Error('EPERM: operation not permitted');
        err.code = 'EPERM';
        throw err;
      }
      return realReaddir(p, o);
    };
    const claude = (await call('/api/bootstrap')).data.availableBundles.find((b) => b.name === 'Claude Code');
    await call('/api/scan/start', { bundlePath: claude.bundlePath, background: true });
    let progress = null;
    for (let i = 0; i < 200 && !progress?.permission; i++) {
      progress = (await call('/api/scan/progress')).data;
      if (!progress.permission) await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(progress.permission, 'the question is there from the start');
    assert.ok(progress.permission.paths.includes(locked));
    assert.equal(progress.progress.phase, 'permission', 'the window can say it is waiting');
    await call('/api/scan/permission', { id: progress.permission.id, decision: 'skip-all' });
    let done = null;
    for (let i = 0; i < 400 && !done; i++) {
      const r = await call('/api/scan/result');
      if (!r.data.pending) done = r;
      else await new Promise((r2) => setTimeout(r2, 25));
    }
    assert.equal(done.status, 200);
  } finally {
    fs.readdirSync = realReaddir;
    await shutdown();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('Sample mode: a sample app named through a link is the same app; any other app is refused', async () => {
  const realRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-sample-link-')));
  const linked = path.join(path.dirname(realRoot), `${path.basename(realRoot)}-link`);
  let linkMade = true;
  try {
    fs.symlinkSync(realRoot, linked, 'junction');
  } catch {
    linkMade = false;
  }
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot: path.join(realRoot, 'sandbox'), dataDir: path.join(realRoot, 'data'), scheduledDeletions: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const start = async (bundlePath) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/scan/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: JSON.stringify({ bundlePath })
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    if (linkMade) {
      const viaLink = await start(path.join(linked, 'sandbox', 'Applications', 'Claude.app'));
      assert.equal(viaLink.data.ok, true, JSON.stringify(viaLink.data.error));
    }
    const other = path.join(realRoot, 'Elsewhere.app');
    fs.mkdirSync(path.join(other, 'Contents'), { recursive: true });
    const refused = await start(other);
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'HOME_FOLDER_SCAN_NOT_ALLOWED');
  } finally {
    await shutdown();
    // The link itself only, never what it points to (a junction is removed like a folder)
    if (linkMade) {
      try {
        fs.unlinkSync(linked);
      } catch {
        fs.rmdirSync(linked);
      }
    }
    fs.rmSync(realRoot, { recursive: true, force: true });
  }
});

test('Settings → Cleanup keeps what scheduled deletions did, after the one-time notice is told', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cleanup-settings-'));
  fs.writeFileSync(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({
      lastScheduledDeletion: { at: '2026-12-01T10:00:00.000Z', deleted: 3, freedBytes: 300, neededAgain: 1 },
      scheduledDeletionTotals: { lastAt: '2026-12-01T10:00:00.000Z', deleted: 12, freedBytes: 4096, neededAgain: 2 }
    })
  );
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot: path.join(dataDir, 'sandbox'), dataDir, scheduledDeletions: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => (await fetch(`${base}${p}`, { headers: { 'X-Atlas-Token': sessionToken } })).json();
  try {
    assert.equal((await get('/api/bootstrap')).lastScheduledDeletion?.deleted, 3, 'the notice is told once');
    assert.equal((await get('/api/bootstrap')).lastScheduledDeletion, null);
    const totals = (await get('/api/settings/cleanup')).cleanup.scheduledDeletions;
    assert.deepEqual(totals, { lastAt: '2026-12-01T10:00:00.000Z', deleted: 12, freedBytes: 4096, neededAgain: 2 });
  } finally {
    await shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
