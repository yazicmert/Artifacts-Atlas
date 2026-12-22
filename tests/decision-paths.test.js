import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClassificationEngine } from '../src/classification/classification-engine.js';
import { PlatformServices } from '../src/platform/platform-services.js';
import { suggestionContext, whyNotSuggested } from '../src/graph/cleanup-suggestions.js';
import { createQuarantineEntryModel } from '../src/models/entities.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';

const DAY = 86400000;
const APP = 'Library/Application Support';

/*
 * Places below the home folder with the label they must have, and whether Suggested cleanup may
 * offer them. [path, label, offered]. The first group holds what nobody makes again.
 */
const PATHS = [
  ['.gemini/antigravity/scratch/thesis.docx', 'HIGH', false],
  ['.gemini/antigravity/scratch/my-game/main.py', 'HIGH|PROTECTED', false],
  ['.gemini/antigravity-ide/playground/a/out/x.bin', 'HIGH', false],
  ['.gemini/antigravity-browser-profile/Default/Login Data', 'HIGH', false],
  ['.gemini/antigravity-browser-profile/Default/Preferences', 'HIGH', false],
  [`${APP}/Code/Local Storage/leveldb/000003.log`, 'HIGH', false],
  [`${APP}/Claude/IndexedDB/https_claude.ai_0.indexeddb.leveldb/000004.log`, 'HIGH', false],
  [`${APP}/Claude/Cookies`, 'HIGH', false],
  [`${APP}/Claude/local-agent-mode-sessions/a/b/outputs/out/report.docx`, 'HIGH', false],
  ['.cache/lm-studio/conversations/1750000000000.json', 'HIGH', false],
  ['.cache/lm-studio/config-presets/mine.preset.json', 'HIGH', false],
  ['.cache/lm-studio/user-files/pic.png', 'HIGH', false],
  ['.codex/worktrees/ab12/app/out/render-final.mov', 'HIGH', false],
  ['.codex/worktrees/ab12/app/logs/results.log', 'HIGH', false],
  ['.gemini/tmp/0f0f0f0f/shell_history', 'HIGH', false],
  // Named like a log or a build output only: kept for a look, not offered
  ['.claude/odd/run.log', 'REVIEW', false],
  ['.claude/odd/out/picture.png', 'REVIEW', false],
  ['.claude/hooks/notify', 'REVIEW', false],
  // What the apps do make again is still offered
  ['.claude/debug/a.txt', 'LOW', true],
  ['.claude/shell-snapshots/snap-1.sh', 'LOW', true],
  ['.claude/statsig/x', 'LOW', true],
  ['.claude/logs/run.log', 'REVIEW', true],
  ['.codex/.tmp/unpack/u.dat', 'REVIEW', true],
  ['.gemini/tmp/0f0f0f0f/tool-outputs/a.txt', 'REVIEW', true],
  ['.codex/log/codex-tui.log', 'LOW', true],
  ['.cache/lm-studio/server-logs/2026-01/a.log', 'REVIEW', true],
  [`${APP}/Claude/Cache/Cache_Data/f_1`, 'LOW', true],
  [`${APP}/Claude/Code Cache/js/a`, 'LOW', true],
  ['.gemini/antigravity-browser-profile/Default/Cache/Cache_Data/f_1', 'REVIEW', true]
];

const artifact = (home, rel, extra = {}) => {
  const canonicalPath = path.join(home, ...rel.split('/'));
  const old = new Date(Date.now() - 60 * DAY).toISOString();
  return {
    id: rel, name: path.basename(rel), canonicalPath, parentDir: path.dirname(canonicalPath), extension: path.extname(rel), sizeBytes: 10,
    provenanceConfidence: 'INFERRED', evidence: [], sessionIds: [], operationIds: [], sharedDependencyIndicators: [], workspaceId: null, modifiedAt: old, ...extra
  };
};

// A folder above the home folder, or the user's name, must never say what a file is
for (const home of ['me', 'scratch/me', 'build', '.cache/logs', 'src/out']) {
  test(`DP1. What nobody makes again is never offered, what the app makes again still is (home folder ${home})`, () => {
    const homeDir = path.join(path.resolve(path.sep), 'Users', ...home.split('/'));
    const engine = new ClassificationEngine({ platformServices: new PlatformServices({ homeDir }) });
    const folders = ['.gemini', '.claude', '.codex', '.cache/lm-studio', `${APP}/Claude`, `${APP}/Code`];
    const state = {
      application: { knownDataDirectories: folders.map((f) => ({ path: path.join(homeDir, ...f.split('/')) })) },
      artifacts: [], sessions: [], workspaces: [], operations: [], scan: { completedAt: new Date().toISOString() }
    };
    const context = suggestionContext(state);
    for (const [rel, label, offered] of PATHS) {
      const a = artifact(homeDir, rel);
      const result = engine.classifySingleArtifact(a);
      assert.ok(label.split('|').includes(result.riskCategory), `${rel}: ${result.riskCategory}, expected ${label}`);
      const reason = whyNotSuggested({ ...a, artifactType: result.artifactType, cleanupClassification: result.riskCategory }, context);
      assert.equal(!reason, offered, `${rel}: ${reason || 'offered'}`);
    }
    // The user's own scratch folder in a project, even when a session wrote the file
    const own = engine.classifySingleArtifact(artifact(homeDir, 'scratch/thesis/chapter1.tex', { workspaceId: 'ws', provenanceConfidence: 'VERIFIED' }));
    assert.notEqual(own.riskCategory, 'LOW');
  });
}

test('DP2. A file moved before the rules became more careful is not deleted on its date: it stays in the Quarantine and can be put back', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-paths-')));
  const homeDir = path.join(dir, 'home');
  const service = new ArtifactAtlasService({ homeDir, dbPath: path.join(dir, 'a.sqlite'), quarantineRoot: path.join(dir, 'vault') });
  try {
    const { sqliteStore, cleanupEngine } = service;
    const quarantinedAt = new Date(Date.now() - 8 * DAY).toISOString();
    const autoPurgeAt = new Date(Date.now() - DAY).toISOString();
    const files = {
      thesis: ['.gemini/antigravity/scratch/thesis.docx', 'TEMP_FILE', 'LOW'],
      database: [`${APP}/Code/Local Storage/leveldb/000003.log`, 'LOG', 'REVIEW'],
      oddLog: ['.claude/odd/run.log', 'LOG', 'REVIEW'],
      cache: ['.claude/statsig/x', 'REGENERABLE_CACHE', 'LOW'],
      realLog: ['.claude/logs/run.log', 'LOG', 'REVIEW']
    };
    const entries = Object.entries(files).map(([id, [rel, artifactType, riskCategory]]) => {
      const at = path.join(dir, 'vault', 'batches', 'b1', id);
      const entry = createQuarantineEntryModel({
        id, batchId: 'b1', artifactId: id, artifactName: path.basename(rel), quarantinePath: path.join(at, 'payload'), manifestPath: path.join(at, 'manifest.json'), originalPath: path.join(homeDir, ...rel.split('/')), status: 'QUARANTINED', artifactType, riskCategory,
        quarantinedAt, autoPurgeAt, scheduledBy: 'suggested-cleanup', sizeBytes: 4
      });
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(entry.quarantinePath, 'data');
      fs.writeFileSync(entry.manifestPath, JSON.stringify(entry));
      return entry;
    });
    sqliteStore.saveQuarantineEntries(entries);
    const result = await cleanupEngine.runScheduledDeletions();
    const left = (id) => fs.existsSync(path.join(dir, 'vault', 'batches', 'b1', id, 'payload'));
    assert.deepEqual(Object.keys(files).filter(left), ['thesis', 'database', 'oddLog'], JSON.stringify(result));
    assert.deepEqual([result.deleted, result.unscheduled], [2, 3]);
    const thesis = sqliteStore.getQuarantineEntryById('thesis');
    assert.deepEqual([thesis.status, thesis.autoPurgeAt, thesis.scheduledBy], ['QUARANTINED', null, null]);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'vault', 'batches', 'b1', 'thesis', 'manifest.json'), 'utf8'));
    assert.deepEqual([manifest.status, manifest.autoPurgeAt], ['QUARANTINED', null]);
    assert.ok(sqliteStore.quarantineOverview({}).entries.some((e) => e.id === 'thesis'), 'listed on its own, to be put back');
    assert.equal((await cleanupEngine.runScheduledDeletions()).unscheduled, 0, 'told once');
  } finally {
    service.sqliteStore.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
