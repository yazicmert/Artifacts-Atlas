import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlatformServices } from '../src/platform/platform-services.js';
import { Scanner } from '../src/scanner/scanner.js';

/* What a scan counts: every file once, wherever it is met, and what it could not read is told. */
const platformServices = new PlatformServices({ homeDir: path.join(os.tmpdir(), 'no-such-home') });

/** Files of these sizes in a folder of their own; `scan` reads it. */
function withFiles(sizes, run) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-counts-')));
  const at = (p) => path.join(root, ...p.split('/'));
  for (const [p, size] of Object.entries(sizes)) {
    fs.mkdirSync(path.dirname(at(p)), { recursive: true });
    fs.writeFileSync(at(p), 'x'.repeat(size));
  }
  const scan = async (options, settings) => {
    const { scan: record, rawEntries } = await new Scanner({ platformServices, ...settings }).scan({ authorizedRoots: [root], ...options });
    const names = (list) => list.map((p) => path.relative(root, p).split(path.sep).join('/'));
    return { record, listed: names(rawEntries.map((e) => e.canonicalPath)), denied: names(record.permissionLimitations.map((l) => l.path)), bytes: record.totalPhysicalBytes + record.measuredPhysicalBytes };
  };
  return Promise.resolve(run({ at, scan })).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

const PROJECT = { 'shop/app.js': 1, 'shop/.git/config': 10, 'shop/.git/hooks/pre-commit': 100, 'shop/node_modules/x/index.js': 1000 };

test('a file a session wrote inside a measured folder is counted once', () =>
  withFiles(PROJECT, async ({ at, scan }) => {
    const { record, listed, bytes } = await scan({ projectRoots: [at('shop')], extraFiles: [at('shop/.git/hooks/pre-commit')], bulkDirectoryMode: 'measure' });
    assert.deepEqual(listed, ['shop/.git/hooks/pre-commit', 'shop/app.js']);
    assert.equal(bytes, 1111);
    assert.deepEqual(record.bulkFolders.map((f) => [f.name, f.fileCount, f.physicalBytes]).sort(), [['.git', 1, 10], ['node_modules', 1, 1000]]);
  }));

test('a folder or file inside a measured folder that is read by itself is counted once', () =>
  withFiles(PROJECT, async ({ at, scan }) => {
    for (const own of ['shop/node_modules/x', 'shop/node_modules/x/index.js', 'shop/node_modules']) {
      const { listed, bytes } = await scan({ authorizedRoots: [at('shop'), at(own)], projectRoots: [at('shop')], bulkDirectoryMode: 'measure' });
      assert.deepEqual(listed, ['shop/app.js', 'shop/node_modules/x/index.js'], own);
      assert.equal(bytes, 1111, own);
    }
  }));

test('a hardlinked file is counted once across listed and measured files', () =>
  withFiles(PROJECT, async ({ at, scan }) => {
    fs.linkSync(at('shop/node_modules/x/index.js'), at('shop/copy.js'));
    const { record, bytes } = await scan({ projectRoots: [at('shop')], bulkDirectoryMode: 'measure' });
    assert.equal(bytes, 1111);
    assert.equal(record.totalLogicalBytes, 1001);
  }));

test('files past the limit are measured by folder, and one that cannot be read is told there too', { skip: process.platform === 'win32' }, () =>
  withFiles({ 'a.txt': 1, 'b/c/d/e/f.txt': 5, 'b/g.txt': 7, 'closed.txt': 9 }, async ({ at, scan }) => {
    fs.chmodSync(at('closed.txt'), 0);
    const { record, listed, denied } = await scan({ extraFiles: [at('a.txt')] }, { maxFiles: 1 });
    assert.deepEqual(listed, ['a.txt']);
    assert.deepEqual(denied, ['closed.txt']);
    assert.deepEqual([record.truncated, record.maxFilesLimit, record.overflow.fileCount, record.overflow.physicalBytes], [true, 1, 2, 12]);
    assert.deepEqual(record.overflow.folders, [
      { path: at('b'), fileCount: 1, physicalBytes: 7 },
      { path: at('b/c/d'), fileCount: 1, physicalBytes: 5 }
    ]);
    fs.rmSync(at('b'), { recursive: true });
    assert.equal((await scan({}, { maxFiles: 1 })).record.truncated, false, 'nothing that could be read was left out');
  }));

test('a folder the app may not enter is named once, also for a file of it that a session wrote', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () =>
  withFiles({ 'open/a.txt': 1, 'closed/in/b.txt': 2, 'closed/in/c.txt': 3 }, async ({ at, scan }) => {
    fs.chmodSync(at('closed'), 0);
    try {
      const { listed, denied } = await scan({ authorizedRoots: [at('open'), at('closed/in')], extraFiles: [at('closed/in/b.txt'), at('closed/in/c.txt')] });
      assert.deepEqual(listed, ['open/a.txt']);
      assert.deepEqual(denied, ['closed/in']);
    } finally {
      fs.chmodSync(at('closed'), 0o755);
    }
  }));

test('a scan cancelled while its last folder is read is a cancelled one', () =>
  withFiles({ 'a.txt': 1 }, async ({ scan }) => {
    const stop = new AbortController();
    const listImpl = async (dir) => {
      stop.abort();
      return fs.readdirSync(dir, { withFileTypes: true });
    };
    assert.equal((await scan({ signal: stop.signal }, { listImpl })).record.status, 'CANCELLED');
  }));

test('the user is asked only about a folder that needs permission, and again when they allowed it', () =>
  withFiles({ 'broken/a.txt': 1, 'closed/b.txt': 1 }, async ({ at, scan }) => {
    const asked = [];
    const codes = { broken: 'EIO', closed: 'EPERM' };
    const listImpl = async (dir) => {
      const code = codes[path.basename(dir)];
      if (code) throw Object.assign(new Error(code), { code });
      return fs.readdirSync(dir, { withFileTypes: true });
    };
    const onPermissionDenied = async (dir) => {
      asked.push(dir);
      delete codes.closed;
      return 'retry';
    };
    const { listed, denied } = await scan({ onPermissionDenied }, { listImpl });
    assert.deepEqual(asked, [at('closed')]);
    assert.deepEqual([listed, denied], [['closed/b.txt'], ['broken']]);
  }));
