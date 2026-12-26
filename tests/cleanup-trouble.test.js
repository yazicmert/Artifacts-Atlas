import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { physicalInodeKey } from '../src/platform/platform-services.js';

const DAY = 86400000;

/** A home with these cache files, a service over it, and the files as a scan would list them. */
async function withVault(names, fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-trouble-')));
  const cache = path.join(dir, 'home', '.claude', 'statsig');
  fs.mkdirSync(cache, { recursive: true });
  const service = new ArtifactAtlasService({ homeDir: path.join(dir, 'home'), platform: 'darwin', dbPath: path.join(dir, 'atlas.sqlite'), quarantineRoot: path.join(dir, 'vault') });
  const engine = service.cleanupEngine;
  const at = (name) => path.join(cache, name);
  const artifacts = names.map((name, i) => {
    fs.writeFileSync(at(name), `content of ${name}`);
    const st = fs.lstatSync(at(name));
    return {
      id: `art_${i}`, name, canonicalPath: at(name), sizeBytes: st.size, mtimeMs: st.mtimeMs, mode: st.mode, physicalInodeKey: physicalInodeKey(st, at(name)),
      cleanupClassification: 'LOW', provenanceConfidence: 'VERIFIED', artifactType: 'CACHE', cleanupExplanation: 'A cache.'
    };
  });
  const move = (schedule = null) => {
    const review = engine.prepareCleanupReview({ artifacts });
    return engine.executeQuarantine({ artifacts, confirmationToken: review.confirmationToken, schedule });
  };
  try {
    await fn({ engine, store: service.sqliteStore, at, move, inCache: () => fs.readdirSync(cache).sort() });
  } finally {
    service.sqliteStore.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** One function of node:fs replaced while `fn` runs; `replacement` gets the real one. */
async function withFs(name, replacement, fn) {
  const real = fs[name];
  fs[name] = replacement(real.bind(fs));
  try {
    return await fn();
  } finally {
    fs[name] = real;
  }
}
const failing = (code) => Object.assign(new Error(code), { code });
const entriesOf = (moved) => moved.quarantinedEntries.map((e) => e.artifactName).sort();
const blockedOf = (moved) => moved.blockedItems.map((b) => `${b.name} ${b.code}`).sort();

test('A file the app writes to between its check and its move stays: moved, it could not be put back', () =>
  withVault(['a.log', 'b.log'], async ({ engine, at, move, inCache }) => {
    // The app writes to b.log while a.log is on its way
    const moved = await withFs('renameSync', (real) => (from, to) => {
      real(from, to);
      if (from === at('a.log')) fs.appendFileSync(at('b.log'), ' and more');
    }, () => move());
    assert.deepEqual(entriesOf(moved), ['a.log']);
    assert.deepEqual(blockedOf(moved), ['b.log FILE_CHANGED_SINCE_SCAN']);
    assert.deepEqual(inCache(), ['b.log']);
    for (const e of moved.quarantinedEntries) engine.restoreQuarantineEntry({ entryId: e.id });
    assert.equal(fs.readFileSync(at('a.log'), 'utf8'), 'content of a.log');
  }));

test('On a full disk a file that did move is listed as moved, and one that was put back as put back', () =>
  withVault(['a.log'], async ({ engine, store, at, move, inCache }) => {
    const full = (real) => (file, data, ...rest) => {
      if (String(file).endsWith('manifest.json') && !String(file).includes('batch-') && /"status": "(QUARANTINED|RESTORED)"/.test(String(data))) throw failing('ENOSPC');
      return real(file, data, ...rest);
    };
    const moved = await withFs('writeFileSync', full, () => move());
    assert.deepEqual(inCache(), []);
    assert.deepEqual(entriesOf(moved), ['a.log'], 'it is in the Quarantine, so it is not told as left in place');
    assert.deepEqual(store.listQuarantineEntries('QUARANTINED').map((e) => e.artifactName), ['a.log']);
    const [entry] = moved.quarantinedEntries;
    const back = await withFs('writeFileSync', full, () => engine.restoreQuarantineEntry({ entryId: entry.id }));
    assert.equal(back.restored, true);
    assert.equal(fs.readFileSync(at('a.log'), 'utf8'), 'content of a.log');
    assert.equal(store.getQuarantineEntryById(entry.id).status, 'RESTORED');
  }));

for (const stuck of ['a.db', 'a.db-wal']) {
  test(`A database of which a part cannot be moved stays whole (${stuck})`, () =>
    withVault(['a.db', 'a.db-shm', 'a.db-wal', 'z.log'], async ({ at, move, inCache, store }) => {
      const moved = await withFs('renameSync', (real) => (from, to) => {
        if (from === at(stuck)) throw failing('EBUSY');
        return real(from, to);
      }, () => move());
      assert.deepEqual(entriesOf(moved), ['z.log']);
      assert.deepEqual(inCache(), ['a.db', 'a.db-shm', 'a.db-wal']);
      assert.equal(fs.readFileSync(at('a.db'), 'utf8'), 'content of a.db');
      assert.equal(moved.blockedItems.length, 3);
      assert.deepEqual(store.listQuarantineEntries().map((e) => e.artifactName), ['z.log']);
    }));
}

test('One file that cannot be looked at or deleted does not stop the others of a scheduled cleanup', () =>
  withVault(['a.log', 'b.log', 'c.log'], async ({ engine, store, at, move }) => {
    const now = Date.now();
    const moved = move({ purgeAt: new Date(now + 7 * DAY).toISOString(), scheduledBy: 'unused-cleanup' });
    const idOf = (name) => moved.quarantinedEntries.find((e) => e.artifactName === name).id;
    const run = () => engine.runScheduledDeletions({ now: now + 8 * DAY });
    const result = await withFs('lstatSync', (real) => (file, ...rest) => {
      if (file === at('a.log')) throw failing('EACCES');
      return real(file, ...rest);
    }, () => withFs('unlinkSync', (real) => (file) => {
      if (String(file).includes(idOf('b.log'))) throw failing('EBUSY');
      return real(file);
    }, run));
    assert.deepEqual([result.deleted, result.skipped], [1, 2]);
    const status = (name) => store.getQuarantineEntryById(idOf(name)).status;
    assert.deepEqual(['a.log', 'b.log', 'c.log'].map(status), ['QUARANTINED', 'QUARANTINED', 'PURGED'], 'a place that cannot be looked at may hold the file again');
    // The next hour, with nothing in the way
    assert.equal((await run()).deleted, 2);
  }));

test('One file that cannot be deleted does not stop emptying the others, and what is gone is told as gone', () =>
  withVault(['a.log', 'b.log', 'c.log'], async ({ engine, store, move }) => {
    const moved = move();
    const ids = moved.quarantinedEntries.map((e) => e.id);
    const purged = await withFs('unlinkSync', (real) => (file) => {
      if (String(file).includes(ids[1])) throw failing('EPERM');
      return real(file);
    }, () => engine.purgeEntries(ids, { now: Date.now() + 40 * DAY }));
    assert.deepEqual(purged.map((p) => p.id).sort(), [ids[0], ids[2]].sort());
    assert.deepEqual(ids.map((id) => store.getQuarantineEntryById(id).status), ['PURGED', 'QUARANTINED', 'PURGED']);
  }));
