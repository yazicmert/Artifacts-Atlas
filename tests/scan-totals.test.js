import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { currentTotals } from '../src/graph/scan-totals.js';
import { buildMapLevel } from '../src/graph/map-levels.js';
import { reportData } from '../src/graph/report.js';
import { Scanner } from '../src/scanner/scanner.js';
import { ArtifactIndexer } from '../src/indexer/artifact-indexer.js';
import { PlatformServices } from '../src/platform/platform-services.js';

test('T1. Header, summary and map agree after a move and after files are put back; what the scan found stays', async () => {
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-totals-'));
  const { server, service, sessionToken } = createAtlasServer({ sandboxRoot, dataDir: sandboxRoot });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const call = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json();
    assert.equal(data.ok, true, `${route}: ${data.error}`);
    return data;
  };
  const move = async (artifactIds) => {
    const { review } = await call('/api/cleanup/review', { artifactIds });
    assert.equal(review.totalEligibleCount, artifactIds.length);
    return call('/api/cleanup/quarantine', { artifactIds, confirmationToken: review.confirmationToken });
  };
  // What the window draws: `totals` in the header and the summary, the root mark on the map
  const agree = async (state, count, bytes, moved) => {
    const mark = (await call('/api/map/level', { levelId: 'root' })).level.nodes[0].metadata.summary;
    assert.deepEqual([state.totals.fileCount, state.totals.listedBytes, state.totals.movedCount], [count, bytes, moved]);
    assert.deepEqual([mark.artifactCount, mark.bytes, mark.measuredBytes], [count, bytes, state.totals.measuredBytes]);
    // The rows below the total add up to it
    assert.equal(state.graph.stats.artifactCount, count);
    assert.equal(state.graph.treemap.totalPhysicalBytes, bytes);
    const report = reportData(service.activeState);
    assert.deepEqual([report.fileCount, report.listedBytes, report.movedCount], [count, bytes, moved]);
  };
  try {
    const { availableBundles } = await call('/api/bootstrap');
    const bundlePath = availableBundles.find((b) => b.name === 'Claude Code').bundlePath;
    const { state } = await call('/api/scan/start', { bundlePath });
    const found = [state.scan.discoveredArtifactCount, state.scan.totalPhysicalBytes, state.scan.measuredPhysicalBytes];
    const summaries = () => service.sqliteStore.listScanSummaries(state.application.id, 10).map((s) => [s.scanId, s.fileCount, s.listedBytes, s.measuredBytes]);
    const history = summaries();
    assert.deepEqual(history, [[state.scan.id, ...found]]);
    await agree(state, found[0], found[1], 0);

    // Select Safe, Move to Quarantine
    const safe = await call('/api/selection/resolve', { kind: 'safe' });
    const moved = await move(safe.artifactIds);
    const count = moved.quarantinedEntries.length;
    assert.ok(count > 1);
    await agree(moved.activeState, found[0] - count, found[1] - safe.summary.physicalBytes, count);

    // One file put back, then the rest
    const [first, ...rest] = moved.quarantinedEntries;
    const one = await call('/api/cleanup/restore', { entryId: first.id });
    const restBytes = rest.reduce((n, e) => n + e.sizeBytes, 0);
    await agree(one.activeState, found[0] - rest.length, found[1] - restBytes, rest.length);
    const all = await call('/api/quarantine/restore-batch', { batchId: first.batchId });
    await agree(all.activeState, ...found.slice(0, 2), 0);

    // One of two links to a file: a file less, but its bytes are still there
    const linked = service.activeState.artifacts.filter((a, _, list) => list.some((b) => b !== a && b.physicalInodeKey === a.physicalInodeKey));
    if (linked.length > 0) {
      const half = await move([linked[0].id]);
      await agree(half.activeState, found[0] - 1, found[1], 1);
    }

    // What the scan found is not rewritten, in the scan or in its history
    const now = service.activeState.scan;
    assert.deepEqual([now.discoveredArtifactCount, now.totalPhysicalBytes, now.measuredPhysicalBytes], found);
    assert.deepEqual(summaries(), history);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    service.sqliteStore.close();
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('T2. A file also linked from a measured folder is counted once, there', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-totals-link-')));
  try {
    const project = path.join(root, 'project');
    const data = path.join(root, 'zdata');
    fs.mkdirSync(path.join(project, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(project, 'node_modules', 'pkg', 'index.js'), Buffer.alloc(5000));
    fs.linkSync(path.join(project, 'node_modules', 'pkg', 'index.js'), path.join(data, 'linked.js'));
    fs.writeFileSync(path.join(data, 'own.log'), Buffer.alloc(300));
    const scanner = new Scanner({ platformServices: new PlatformServices({ homeDir: root }) });
    const { scan, rawEntries } = await scanner.scan({
      authorizedRoots: [project, data],
      projectRoots: [project],
      bulkDirectoryMode: 'measure'
    });
    const artifacts = new ArtifactIndexer().indexEntries({ rawEntries, scanId: scan.id });
    const state = { application: null, scan, artifacts, sessions: [], operations: [], artifactGroups: [] };
    assert.deepEqual([scan.totalPhysicalBytes, scan.measuredPhysicalBytes], [300, 5000]);
    const totals = currentTotals(state);
    assert.deepEqual(totals, { fileCount: 2, listedBytes: 300, measuredFileCount: 1, measuredBytes: 5000, movedCount: 0 });
    const mark = buildMapLevel(state, 'root').nodes[0].metadata.summary;
    assert.deepEqual([mark.artifactCount, mark.bytes, mark.measuredBytes], [2, 300, 5000]);
    // Moving the link takes a file off the list and no bytes: they are in the measured folder
    artifacts.find((a) => a.name === 'linked.js').quarantined = true;
    assert.deepEqual(currentTotals({ ...state }), { ...totals, fileCount: 1, movedCount: 1 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
