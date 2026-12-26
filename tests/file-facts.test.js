import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ALL_PLACES, knownPlace, placeById } from '../src/classification/known-places.js';
import { ClassificationEngine } from '../src/classification/classification-engine.js';
import { PlatformServices } from '../src/platform/platform-services.js';
import { belongings, folderState } from '../src/graph/belongs-to.js';
import { folderTrends, summarizeFolders, MAX_FOLDERS_KEPT } from '../src/graph/folder-history.js';
import { fileFacts, sweepText, trendText } from '../src/graph/file-facts.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';

const DAY = 86400000;
const HERE = '11111111-2222-4333-8444-555555555555';
const GONE = '99999999-2222-4333-8444-555555555555';
const tempDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-facts-')));

test('FF1. Every known place says what it is and what is lost; only one with a source is called documented', () => {
  for (const r of ALL_PLACES) {
    assert.ok(r.what && r.lose && /[.]$/.test(r.what) && /[.]$/.test(r.lose), r.id);
    assert.equal(r.basis === 'documented', Boolean(r.source), r.id);
    assert.ok([null, 'HIGH', 'PROTECTED'].includes(r.raise), `${r.id} may only raise a label`);
    if (r.sweep) assert.equal(r.basis, 'documented', `${r.id}: that an app deletes something by itself needs a source`);
    if (r.session) assert.ok(/\[0-9a-f\]\{8\}/.test(r.rx.source), r.id);
    // One ID, one text
    assert.deepEqual([placeById(r.id).what, placeById(r.id).raise], [r.what, r.raise], r.id);
  }
});

test('FF2. A place is told from its path below the home folder, never by the same name elsewhere', () => {
  const at = (p, o) => knownPlace(p.toLowerCase(), o);
  assert.deepEqual([at(`/.claude/file-history/${GONE}/a@v1`).rule.id, at(`/.claude/file-history/${GONE}/a@v1`).sessionId], ['claude-file-history', GONE]);
  assert.equal(at('/dev/app/.claude/plans/x'), null);
  assert.equal(at('/dev/app/plans/x'), null);
  assert.equal(at('/AppData/Roaming/Code/User/globalStorage/github.copilot-chat/commandEmbeddings.json').rule.id, 'copilot-embeddings');
  // A general rule can ask for more care than the closest one, which still explains the file
  const mixed = at('/.codex/.tmp/x/leveldb/000003.log');
  assert.deepEqual([mixed.rule.id, mixed.raise.id], ['codex-temp', 'browser-store']);
  // A worktree a session ran in is a project folder, with rules of its own
  assert.equal(at('/.codex/worktrees/a/b/c.txt', { inProject: true }), null);
});

test('FF3. The table never lowers a label', () => {
  const homeDir = path.join(path.resolve(path.sep), 'Users', 'me');
  const engine = new ClassificationEngine({ platformServices: new PlatformServices({ homeDir }) });
  const RANK = { LOW: 1, REVIEW: 2, HIGH: 3, PROTECTED: 4 };
  for (const rel of ['.claude/.credentials.json', '.claude/skills/a/SKILL.md', '.claude/plans/p.md', '.claude/cache/changelog.md', '.claude/backups/x', `.claude/image-cache/${GONE}/1.png`, '.claude/todos/a.json', '.codex/auth.json', '.gemini/oauth_creds.json', '.cursor/mcp.json', '.claude/usage-data/report.html']) {
    for (const provenanceConfidence of ['UNKNOWN', 'INFERRED', 'VERIFIED']) {
      const canonicalPath = path.join(homeDir, ...rel.split('/'));
      const a = { name: path.basename(rel), canonicalPath, extension: path.extname(rel), workspaceId: null, provenanceConfidence, sharedDependencyIndicators: [], sessionIds: [], evidence: [] };
      const plain = engine.classifyByContextRules(a);
      const known = engine.classifyWithKnownPlaces(a);
      assert.ok(RANK[known.riskCategory] >= RANK[plain.riskCategory], `${rel} ${provenanceConfidence}`);
    }
  }
});

const file = (canonicalPath, extra = {}) => ({ id: canonicalPath, name: path.basename(canonicalPath), canonicalPath, artifactType: 'UNKNOWN', sizeBytes: 10, sessionIds: [], ...extra });

test('FF4. A session is called gone only when every record folder was read and none holds its ID', () => {
  const root = path.join(path.resolve(path.sep), 'h', '.claude');
  const orphan = file(path.join(root, 'file-history', GONE, 'a'), { knownPlace: { id: 'claude-file-history', sessionId: GONE } });
  const mine = file(path.join(root, 'file-history', HERE, 'a'), { knownPlace: { id: 'claude-file-history', sessionId: HERE } });
  const state = (scan = {}, extra = {}) => ({
    application: { knownDataDirectories: [{ path: root }] }, workspaces: [], sessions: [{ id: 's', externalSessionId: HERE }],
    scan: { status: 'COMPLETED', ...scan }, artifacts: [orphan, mine], ...extra
  });
  const said = (s, a = orphan) => belongings(s).session(a)?.state || null;
  assert.equal(said(state()), 'gone');
  assert.equal(said(state(), mine), 'here');
  // Anything that may hide the record: nothing is said
  for (const scan of [{ status: 'CANCELLED' }, { truncated: true }, { overflow: { fileCount: 1 } }, { slowFolders: [path.join(root, 'projects')] }, { permissionLimitations: [{ path: path.join(root, 'projects', 'x') }] }, { onlineOnly: { folderCount: 1 } }, { skippedSymlinks: [{ path: path.join(root, 'projects') }] }]) {
    assert.equal(said(state(scan)), null, JSON.stringify(scan));
    assert.equal(said(state(scan), mine), 'here');
  }
  assert.equal(said(state({ skippedSymlinks: [{ path: path.join(root, 'skills', 'x') }] })), 'gone');
  // A record that could not be read is still there; one Claude Code set aside is not the session's
  const record = (name, extra) => file(path.join(root, 'projects', 'p', name), { artifactType: 'SESSION_HISTORY', ...extra });
  assert.equal(said(state({}, { artifacts: [orphan, record(`${GONE}.jsonl`)] })), 'here');
  assert.equal(said(state({}, { artifacts: [orphan, record(`${GONE}.jsonl.superseded-1`, { knownPlace: { id: 'claude-transcript-aside', sessionId: GONE } })] })), 'gone');
  assert.equal(said(state({}, { artifacts: [orphan, record(`${GONE}.jsonl`, { quarantined: true })] })), 'gone');
  // A file that names no session: nothing is said
  assert.equal(said(state(), file(path.join(root, 'plans', 'a.md'))), null);
});

test('FF5. A project is called gone only when the folder that held it is still there', () => {
  const dir = tempDir();
  try {
    const project = path.join(dir, 'dev', 'app');
    fs.mkdirSync(project, { recursive: true });
    const bucket = (name, body) => {
      const at = path.join(dir, 'Code', 'User', 'workspaceStorage', name);
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(path.join(at, 'workspace.json'), body);
      return [file(path.join(at, 'workspace.json')), file(path.join(at, 'a.b', 'x'))];
    };
    const url = (p) => JSON.stringify({ folder: pathToFileURL(p).href });
    const cases = {
      here: [url(project), 'here'],
      gone: [url(path.join(dir, 'dev', 'old')), 'gone'],
      otherDisk: [url(path.join(dir, 'not-connected', 'app')), null],
      remote: [JSON.stringify({ folder: 'vscode-remote://ssh-remote%2Bbox/home/me/app' }), null],
      many: [JSON.stringify({ workspace: 'file:///x.code-workspace' }), null],
      broken: ['{', null]
    };
    const artifacts = Object.entries(cases).flatMap(([name, [body]]) => bucket(name, body));
    const b = belongings({ application: {}, scan: {}, workspaces: [], sessions: [], artifacts });
    for (const [name, [, expected]] of Object.entries(cases)) {
      const a = artifacts.find((x) => x.name === 'x' && x.canonicalPath.includes(`${path.sep}${name}${path.sep}`));
      assert.equal(b.project(a)?.state || null, expected, name);
    }
    if (process.platform !== 'win32') assert.equal(folderState('/Volumes/Backup'), null, 'a disk that is not connected');
    assert.equal(folderState('\\\\server\\share\\x'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('FF6. A folder is said to be cleared only after three scans over two weeks in which no file stayed', () => {
  const at = (d) => new Date(Date.UTC(2026, 0, 1) + d * DAY).toISOString();
  const MB = 1024 * 1024;
  // [scan day, size in MB, day the oldest file was made]
  const scans = (rows, extra = {}) => rows.map(([d, mb, oldest]) => ({ scannedAt: at(d), scope: 's', folders: { k: [3, mb * MB, oldest === null ? null : Date.parse(at(oldest))] }, ...extra })).reverse();
  const cleared = scans([[0, 10, -5], [10, 10, 4], [20, 10, 13]]);
  assert.deepEqual([folderTrends(cleared).of('k').clearedWithinDays, folderTrends(cleared).of('k').deltaBytes], [7, 0]);
  assert.match(trendText(folderTrends(cleared).of('k')), /none was older than 7 days/);
  assert.equal(folderTrends(scans([[0, 10, -5], [20, 10, 13]])).of('k'), null, 'two scans');
  assert.equal(folderTrends(scans([[0, 10, -5], [3, 10, 1], [6, 10, 5]])).of('k'), null, 'six days');
  assert.equal(folderTrends(scans([[0, 10, -5], [10, 10, -5], [20, 10, -5]])).of('k'), null, 'a file stayed');
  assert.equal(folderTrends(scans([[0, 10, null], [10, 10, 4], [20, 10, 13]])).of('k'), null, 'no date');
  assert.equal(folderTrends(cleared, { movedAt: () => at(5) }).of('k'), null, 'moved by this app');
  const grew = folderTrends(scans([[0, 10, -5], [2, 200, -5]])).of('k');
  assert.deepEqual([grew.deltaBytes, grew.clearedWithinDays], [190 * MB, null]);
  assert.equal(folderTrends(scans([[0, 10, -5], [2, 200, -5]], { truncated: true })).of('k'), null);
  const other = scans([[0, 10, -5], [2, 200, -5]]);
  other[1].scope = 'wider';
  assert.equal(folderTrends(other).of('k'), null, 'counted other things');
  assert.equal(folderTrends([]).of('k'), null);
});

test('FF7. What is kept of a folder is its name, a count, a size and a date; IDs are left out', () => {
  const root = path.join(path.resolve(path.sep), 'h', '.claude');
  const artifacts = Array.from({ length: MAX_FOLDERS_KEPT + 20 }, (_, i) => file(path.join(root, `folder${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, 'x'), { sizeBytes: i, createdAt: new Date(DAY * (i + 1)).toISOString() }));
  artifacts.push(file(path.join(root, 'file-history', GONE, 'a'), { sizeBytes: 5000, createdAt: new Date(DAY).toISOString() }), file(path.join(root, 'file-history', HERE, 'b'), { sizeBytes: 5000, createdAt: new Date(DAY * 9).toISOString() }));
  artifacts.push(file(path.join(path.resolve(path.sep), 'dev', 'app', 'x'), { sizeBytes: 9e9 }));
  const kept = summarizeFolders({ application: { knownDataDirectories: [{ path: root }] }, workspaces: [], sessions: [], artifacts });
  assert.equal(Object.keys(kept).length, MAX_FOLDERS_KEPT);
  const [name, numbers] = Object.entries(kept)[0];
  assert.ok(name.endsWith('/.claude/file-history/*'), name);
  assert.deepEqual(numbers, [2, 10000, DAY]);
});

test('FF8. That an app deletes a file by itself is told with its age and without a reason', () => {
  assert.match(sweepText('claude-debug', 45), /^Claude Code deletes this by itself after 30 days, unless you set another time\. This one last changed 45 days ago and is still here\.$/);
  assert.doesNotMatch(sweepText('claude-debug', 3), /still here/);
  assert.match(sweepText('claude-transcript', 3), /desktop app/);
  assert.match(sweepText('gemini-chats'), /Gemini CLI deletes these by itself after 30 days, when you use it in that project/);
  assert.match(sweepText('codex-worktree', 99), /15 newest/);
  assert.equal(sweepText('claude-agent-memory', 99), null);
  assert.equal(sweepText(null, 99), null);
});

test('FF9. After a scan the pane and the groups say what a folder is and whose session is gone; nothing more is offered', async () => {
  const dir = tempDir();
  const homeDir = path.join(dir, 'home');
  const write = (rel, body = 'x') => {
    const p = path.join(homeDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
    return p;
  };
  write(`.claude/projects/-app/${HERE}.jsonl`, `${JSON.stringify({ sessionId: HERE, type: 'user', cwd: path.join(homeDir, 'dev', 'app'), timestamp: new Date().toISOString(), message: { role: 'user', content: 'hi' } })}\n`);
  const orphan = write(`.claude/uploads/${GONE}/photo.bin`);
  const linked = write(`.claude/uploads/${HERE}/photo.bin`);
  const odd = write('.claude/odd/thing');
  const service = new ArtifactAtlasService({ homeDir, dbPath: path.join(dir, 'a.sqlite'), quarantineRoot: path.join(dir, 'vault') });
  try {
    await service.scanAndAnalyze({ bundlePath: 'atlas-known:claude' });
    const byPath = (p) => service.activeState.artifacts.find((a) => a.canonicalPath === p);
    const about = (p) => service.explainFile(byPath(p).id);
    assert.match(about(orphan).place.what, /attached to a session/);
    assert.equal(about(orphan).place.basis, 'documented');
    assert.ok(about(orphan).facts.some((f) => /no record on this disk/.test(f)));
    assert.ok(about(linked).facts.some((f) => /still has its record/.test(f)));
    assert.equal(about(odd).place, null);
    assert.equal(about(orphan).suggested, false);
    const groups = service.reviewGroups().groups;
    const uploads = groups.find((g) => g.place === 'claude-uploads');
    assert.deepEqual([uploads.kind, uploads.sessionsGone, uploads.count], ['known', 1, 2]);
    assert.equal(groups.find((g) => g.key.endsWith('/odd')).kind, 'unrecognised');
    // One file moved and another put back between two looks: as many are held as before, not the same
    const move = (p) => {
      const artifactIds = [byPath(p).id];
      return service.executeQuarantine({ artifactIds, confirmationToken: service.prepareCleanupReview(artifactIds).confirmationToken }).quarantinedEntries[0];
    };
    const held = move(orphan);
    const listed = () => service.reviewGroups().groups.map((g) => g.key.split('/').pop()).sort();
    assert.ok(listed().includes('odd'));
    service.restoreQuarantineEntry({ entryId: held.id });
    move(odd);
    assert.ok(!listed().includes('odd'), 'a moved file is not offered again');
  } finally {
    service.sqliteStore.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('FF10. Facts carry no path and no ID', () => {
  const a = file(`/h/.claude/uploads/${GONE}/x`, { knownPlace: { id: 'claude-uploads', sessionId: GONE }, modifiedAt: new Date().toISOString() });
  const { facts } = fileFacts(a, { belongs: { session: () => ({ state: 'gone' }), project: () => ({ state: 'gone', name: 'app' }) }, trends: { of: () => null }, keyOf: () => 'k' });
  assert.equal(facts.length, 3);
  assert.ok(facts.every((f) => !f.includes(GONE) && !f.includes('/h/')));
});
