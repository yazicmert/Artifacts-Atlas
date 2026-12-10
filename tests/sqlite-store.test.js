import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SQLiteStore } from '../src/persistence/sqlite-store.js';

const entry = {
  id: 'q1',
  schemaVersion: 1,
  batchId: 'b1',
  artifactId: 'art_1',
  artifactName: 'cache.bin',
  originalPath: '/home/u/.claude/cache.bin',
  quarantinePath: '/vault/q1/payload',
  manifestPath: '/vault/q1/manifest.json',
  sizeBytes: 10,
  originalMode: 0o644,
  originalMtimeMs: 1,
  originalInodeKey: '1:2',
  sha256: 'ab',
  riskCategory: 'LOW',
  artifactType: 'CACHE',
  provenanceConfidence: 'INFERRED',
  reason: 'test',
  quarantinedAt: '2026-12-01T00:00:00.000Z',
  restoredAt: null,
  status: 'QUARANTINED',
  sessionIds: []
};

test('an old database: its file index is dropped and its space given back; the Quarantine stays', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-store-'));
  const dbPath = path.join(dir, 'atlas.sqlite');
  try {
    // A database as an earlier version left it: a large file index, migration 9 not applied
    let store = new SQLiteStore(dbPath);
    store.saveQuarantineEntry(entry);
    store.db.exec(`CREATE TABLE artifacts (id TEXT PRIMARY KEY, canonical_path TEXT NOT NULL UNIQUE, quarantined INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX idx_artifacts_canonical_path ON artifacts(canonical_path);`);
    const insert = store.db.prepare('INSERT INTO artifacts (id, canonical_path) VALUES (?, ?)');
    store.db.exec('BEGIN');
    for (let i = 0; i < 40000; i++) insert.run(`art_${i}`, `/home/u/.claude/projects/some-long-project-folder-name/${'x'.repeat(200)}/${i}`);
    store.db.exec('COMMIT');
    store.db.prepare('DELETE FROM schema_migrations WHERE version = 9').run();
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    store.close();
    const before = fs.statSync(dbPath).size;
    assert.ok(before > 8 * 1024 * 1024, 'the old index is large');

    store = new SQLiteStore(dbPath);
    const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").all().map((r) => r.name);
    assert.equal(tables.includes('artifacts'), false);
    assert.equal(tables.includes('idx_artifacts_canonical_path'), false);
    assert.ok(store.getAppliedMigrations().some((m) => m.version === 9));
    assert.deepEqual(store.listQuarantineEntries().map((e) => e.id), ['q1'], 'the Quarantine records stay');
    // Saving an entry no longer touches a file index
    store.saveQuarantineEntry({ ...entry, id: 'q2', artifactId: 'art_2' });
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    store.close();
    assert.ok(fs.statSync(dbPath).size < before / 4, 'the space is given back');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
