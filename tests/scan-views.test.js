import test from 'node:test';
import assert from 'node:assert/strict';
import { changedSince } from '../src/graph/changed-files.js';
import { buildMapLevel, levelArtifactIds } from '../src/graph/map-levels.js';
import { typeBreakdown } from '../src/graph/map/scopes.js';
import { relatedFileIds, traceFile } from '../src/graph/origin-trace.js';
import { computePromptCosts } from '../src/graph/prompt-costs.js';
import { sizesOf } from '../src/graph/sizes.js';

/* What the map, Sizes and the details say of a scan: nothing that is not so, on a scan of any size. */
const HOME = '/home/u/app';
const file = (i, more = {}) => ({
  id: `art_${i}`,
  name: `f${i}.log`,
  canonicalPath: `${HOME}/f${i}.log`,
  parentDir: HOME,
  sizeBytes: 100,
  artifactType: 'LOG',
  groupId: 'g',
  provenanceConfidence: 'INFERRED',
  cleanupClassification: 'REVIEW',
  sessionIds: [],
  operationIds: [],
  quarantined: false,
  ...more
});
const files = (count, more = () => ({})) => Array.from({ length: count }, (_, i) => file(i, more(i)));
const scanOf = (artifacts, more = {}) => ({
  application: { id: 'app', name: 'Big' },
  artifacts,
  artifactGroups: [{ id: 'g', name: 'Logs', artifactType: 'LOG', artifactIds: artifacts.map((a) => a.id), deduplicatedBytes: 1, riskSummary: 'REVIEW' }],
  sessions: [],
  scan: {},
  ...more
});

test('one file is "1 file"', () => {
  const [app, kind] = buildMapLevel(scanOf(files(1)), 'root').nodes;
  assert.deepEqual([app.subtitle, kind.subtitle], ['1 file', '1 file']);
});

test('the sessions level says by what its sessions were chosen', () => {
  const sessions = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, title: `S${i}` }));
  const promptCosts = { sessions: Object.fromEntries(sessions.map((s, i) => [s.id, { costBytes: i }])) };
  const level = buildMapLevel(scanOf(files(60, () => ({ sessionIds: ['s0'] })), { sessions, promptCosts }), 'sessions');
  assert.equal(level.nodes[1].label, 'S49', 'what was left behind comes first, not the number of files');
  assert.equal(level.note, 'Showing the 40 sessions that left the most behind out of 50.');
  const whole = scanOf(files(60, () => ({ sessionIds: ['s0'] })), { sessions: sessions.slice(0, 40), promptCosts });
  assert.equal(buildMapLevel(whole, 'sessions').note, null, 'nothing is left out');
});

test('a list of file types that is cut says so', () => {
  const state = scanOf(files(300, (i) => ({ name: `f${i}.t${i % 30}`, sizeBytes: 100 + (i % 30) })));
  assert.equal(buildMapLevel(state, 'root:type').note, 'Showing the 22 file types that take the most space out of 30.');
  const folder = buildMapLevel(state, 'group:g');
  assert.equal(folder.nodes.filter((n) => n.metadata.isTypeBundle).length, 14);
  assert.match(folder.note, /300 files directly in this folder: the 12 largest, and the 14 largest of 30 file types\./);
});

test('a hardlinked file is counted once: by type, by session and among the new files', () => {
  const linked = files(2, (i) => ({ physicalInodeKey: '1:7', sizeBytes: 500, sessionIds: ['s'], createdAt: '2026-11-02T00:00:00Z' }));
  assert.deepEqual(typeBreakdown(linked).types, [{ type: '.log', count: 2, bytes: 500 }]);
  const state = scanOf(linked, { sessions: [{ id: 's', title: 'S' }], growth: { previousScannedAt: '2026-11-01T00:00:00Z' } });
  assert.deepEqual(computePromptCosts(state).sessions.s.costBytes, 500);
  const changed = changedSince(state);
  assert.deepEqual([changed.total, changed.bytes, changed.newBytes], [2, 500, 500]);
});

test('the files several sessions share are one row, whatever their number of sessions', () => {
  const state = scanOf(files(2, (i) => ({ sessionIds: i ? ['a', 'b', 'c'] : ['a', 'b'] })));
  assert.deepEqual(sizesOf(state).bySession.map((row) => [row.label, row.artifactCount]), [['Shared by several sessions', 2]]);
});

test('a file leads to its tool call, session and app, and to all related files, in a scan of any size', () => {
  const COUNT = 2000;
  const isWritten = (i) => i % 2 === 1;
  const artifacts = files(COUNT, (i) => (isWritten(i) ? { sessionIds: ['s'], operationIds: [`op_${i}`], provenanceConfidence: 'VERIFIED', quarantined: i === 1 } : {}));
  const written = artifacts.filter((a) => a.operationIds.length);
  const edge = (sourceId, targetId, edgeType) => ({ id: `${sourceId}>${targetId}`, sourceId, targetId, edgeType, confidence: 'VERIFIED', evidenceIds: [], explanation: '' });
  const state = scanOf(artifacts, {
    sessions: [{ id: 's', title: 'One' }],
    operations: written.map((a, i) => ({ id: a.operationIds[0], toolName: 'Write', sequence: i })),
    provenanceEdges: [
      ...written.flatMap((a) => [edge(a.id, a.operationIds[0], 'CREATED_BY'), edge(a.operationIds[0], 's', 'GENERATED_DURING')]),
      edge('s', 'app', 'BELONGS_TO'),
      // The same link recorded twice is one
      edge('s', 'app', 'BELONGS_TO')
    ],
    unknownOriginNodeId: 'unk'
  });
  const { provenanceHops: hops, highlightedNodeIds } = traceFile(state, 'art_1999');
  assert.deepEqual(hops.map((h) => [h.depth, h.edgeType, h.toNodeLabel]), [
    [1, 'CREATED_BY', 'Write (#999)'],
    [1, 'CONTAINS', 'Logs'],
    [2, 'GENERATED_DURING', 'One'],
    [3, 'BELONGS_TO', 'Big']
  ]);
  assert.deepEqual(highlightedNodeIds, ['art_1999', 'op_1999', 'g', 's', 'app']);
  // The others of its session; without a session, those of its kind. One in the Quarantine is not among them.
  assert.equal(relatedFileIds(state, 'art_1999').length, COUNT / 2 - 2);
  assert.equal(relatedFileIds(state, 'art_0').length, COUNT - 2);
  assert.equal(traceFile(state, 'art_1'), null, 'a file in the Quarantine');
  assert.equal(traceFile(state, 's'), null, 'not a file');
  assert.deepEqual(relatedFileIds(state, 'nope'), []);
});

test('a level follows the files that go and come back, also one for another', () => {
  const state = scanOf(files(3));
  const listed = () => levelArtifactIds(state, 'root');
  state.artifacts[0].quarantined = true;
  assert.deepEqual(listed(), ['art_1', 'art_2']);
  state.artifacts[0].quarantined = false;
  state.artifacts[2].quarantined = true;
  assert.deepEqual(listed(), ['art_0', 'art_1']);
});

test('an id that is no level gives none', () => {
  const state = scanOf(files(3));
  for (const id of ['x', 'root:', 'root:constructor', 'bucket:constructor:x', 'bucket:risk', 'group:', 'dir:', 'dir:all::a', 'type:all::/a', 'type:all::/a::.md', 'measured:', '::', 'constructor:x']) {
    const level = buildMapLevel(state, id);
    assert.ok(level === null || id === 'measured:', id);
    assert.ok(!levelArtifactIds(state, id)?.length, id);
  }
});
