import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadAppDefinitions } from '../src/adapters/app-definitions.js';
import { readRecordFile } from '../src/adapters/record-formats.js';

/* What session records hold now and then, and what a damaged or odd one must not do. */

const specOf = (id, index = 0) => loadAppDefinitions().definitions.find((d) => d.id === id).records[index];
const lines = (list) => list.map((l) => JSON.stringify(l)).join('\n') + '\n';

function inFolder(run) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-reader-edges-')));
  try {
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const read = (file, spec, options) => [...readRecordFile(file, { definition: spec }, options)];
const prompts = (records) => records.filter((r) => r.type === 'user' && typeof r.message.content === 'string').map((r) => r.message.content);

const WORK = '/Users/alex/code/demo';
const goose = {
  picture: { type: 'image', data: 'PICTURE', mimeType: 'image/png' },
  words: (text) => ({ type: 'text', text }),
  thought: (thinking) => ({ type: 'thinking', thinking, signature: 's' }),
  call: (id) => ({ type: 'toolRequest', id, toolCall: { status: 'success', value: { name: 'shell', arguments: { command: 'ls' } } } }),
  result: (id) => ({ type: 'toolResponse', id, toolResult: { status: 'success', value: { content: [], isError: false } } })
};
const gooseMessages = [
  ['user', [goose.words('First')]],
  ['assistant', [goose.thought('Before the call'), goose.call('c1'), goose.words('After the call')]],
  ['user', [goose.result('c1'), goose.picture]],
  ['user', [goose.picture]],
  ['user', [goose.words(' \n'), goose.picture]],
  ['user', [goose.words(' \n')]]
];

function gooseFiles(root) {
  const db = new DatabaseSync(path.join(root, 'sessions.db'));
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, session_type TEXT, working_dir TEXT NOT NULL, created_at TIMESTAMP);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content_json TEXT, created_timestamp INTEGER, metadata_json TEXT);
  `);
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run('s1', 'user', WORK, '2026-12-11 09:00:00');
  gooseMessages.forEach(([role, items], i) => db.prepare('INSERT INTO messages (session_id, role, content_json, created_timestamp) VALUES (?, ?, ?, ?)').run('s1', role, JSON.stringify(items), 1765443600 + i));
  db.close();
  fs.writeFileSync(path.join(root, 's1.jsonl'), lines([{ working_dir: WORK }, ...gooseMessages.map(([role, content], i) => ({ role, content, created: 1765443600 + i }))]));
  return [[path.join(root, 'sessions.db'), specOf('goose', 0)], [path.join(root, 's1.jsonl'), specOf('goose', 1)]];
}

test('Goose: a prompt that is only a picture is one, in the database as in the older files', () => {
  inFolder((root) => {
    for (const [file, spec] of gooseFiles(root)) {
      const found = read(file, spec);
      assert.deepEqual(prompts(found), ['First', '[image]', '[image]'], path.basename(file));
      assert.equal(read(file, spec, { withText: false }).filter((r) => r.type === 'user').length, 3, `${path.basename(file)}: a scan counts the same`);
      assert.ok(!JSON.stringify(found).includes('PICTURE'));
    }
  });
});

test('Goose: what the AI wrote after a call stands after it', () => {
  inFolder((root) => {
    for (const [file, spec] of gooseFiles(root)) {
      const reply = read(file, spec, { withNotes: true }).find((r) => r.type === 'assistant');
      assert.deepEqual(reply.message.content.map((b) => b.type), ['thinking', 'tool_use', 'text'], path.basename(file));
    }
  });
});

test('Antigravity: a step written again counts once for the folder the work was in', () => {
  inFolder((root) => {
    const dir = path.join(root, '22222222-2222-4222-8222-222222222222', '.system_generated', 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const step = (step_index, Cwd) => ({ step_index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T10:00:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls', Cwd } }] });
    const file = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(file, lines([step(1, '/Users/alex'), step(1, '/Users/alex'), step(1, '/Users/alex'), step(2, WORK), step(3, WORK)]));
    const found = read(file, specOf('antigravity', loadAppDefinitions().definitions.find((d) => d.id === 'antigravity').records.findIndex((r) => r.reader === 'antigravity-transcript')));
    assert.deepEqual([...new Set(found.map((r) => r.cwd))], [WORK]);
  });
});

/** A chat's change log in VS Code: one request that made a file, then these changes. */
function chatLog(root, ...changes) {
  const dir = path.join(root, 'workspaceStorage', 'a', 'chatSessions');
  fs.mkdirSync(dir, { recursive: true });
  const made = `${WORK}/cart.js`;
  const request = {
    timestamp: 1765400000000,
    message: { text: 'Add a cart' },
    response: [
      { kind: 'toolInvocationSerialized', toolId: 'copilot_createFile', toolCallId: 'c1' },
      { kind: 'textEditGroup', uri: { path: made }, edits: [[{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: 'a\n' }]] }
    ],
    result: { metadata: { toolCallRounds: [{ toolCalls: [{ id: 'c1', name: 'create_file', arguments: JSON.stringify({ filePath: made, content: 'a\n' }) }] }] } }
  };
  const file = path.join(dir, 's1.jsonl');
  fs.writeFileSync(file, lines([{ kind: 0, v: { sessionId: 's1', creationDate: 1765400000000, requests: [request, { timestamp: 1765400060000, message: { text: 'Go on' }, response: [] }] } }, ...changes]));
  return read(file, specOf('vscode-copilot-chat'));
}

test('VS Code chat: a file undone is known also when the log says so later', () => {
  inFolder((root) => {
    const events = [{ uri: { path: `${WORK}/cart.js` }, eventKind: 2 }];
    const placeAfter = (...changes) => chatLog(root, ...changes).flatMap((r) => (r.type === 'assistant' ? r.message.content : [])).flatMap((b) => b.places || [])[0].after;
    assert.equal(placeAfter(), undefined);
    assert.equal(placeAfter({ kind: 1, k: ['requests', 1, 'editedFileEvents'], v: events }), new Date(1765400060000).toISOString());
  });
});

test('VS Code chat: a damaged change log changes nothing outside the chat and does not hold the scan', () => {
  inFolder((root) => {
    const started = Date.now();
    const found = chatLog(
      root,
      { kind: 1, k: ['requests', '__proto__', 'fromRecord'], v: true },
      { kind: 1, k: ['requests', 4294967000], v: {} },
      { kind: 2, k: ['requests', 1, 'response'], v: Array(200000).fill(null) }
    );
    assert.equal([].fromRecord, undefined);
    assert.deepEqual(prompts(found), ['Add a cart', 'Go on']);
    assert.ok(Date.now() - started < 5000);
  });
});
