import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadAppDefinitions, validateDefinition, READERS } from '../src/adapters/app-definitions.js';
import { readRecordFile } from '../src/adapters/record-formats.js';
import { RECORD_READERS } from '../src/adapters/record-readers.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { WRITE_OPERATION_TYPES } from '../src/models/entities.js';

// Text that must never leave a reader: the AI's replies, thinking and tool results
const NEVER = ['AI_REPLY', 'AI_THINKING', 'TOOL_RESULT', 'SYSTEM_TEXT', 'SYNTHETIC_TEXT', 'HIDDEN_TEXT', 'SKILL_BODY', 'SUBAGENT_PROMPT'];

function tempRoot(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function specOf(definitionId, index = 0) {
  const def = loadAppDefinitions().definitions.find((d) => d.id === definitionId);
  assert.ok(def, definitionId);
  return def.records[index];
}

const read = (file, spec, options = {}) => [...readRecordFile(file, { definition: spec }, options)];

function assertNothingKept(records, label) {
  const shown = JSON.stringify(records);
  for (const text of NEVER) assert.ok(!shown.includes(text), `${label}: ${text}`);
}

test('Readers: the names a definition may use are the readers there are', () => {
  assert.deepEqual([...READERS].sort(), Object.keys(RECORD_READERS).sort());
  const def = (record) => ({ schema: 1, id: 'x', name: 'X', apps: ['opencode'], records: [record] });
  const place = { folder: '.local/share/x', fileName: '^x\\.db$', container: 'reader' };
  assert.equal(validateDefinition(def({ ...place, reader: 'opencode-db' })).records[0].reader, 'opencode-db');
  assert.throws(() => validateDefinition(def({ ...place, reader: 'sql-anything' })), /reader/);
  assert.throws(() => validateDefinition(def({ ...place })), /reader/);
  assert.throws(() => validateDefinition(def({ ...place, reader: 'opencode-db', message: { role: ['r'] } })), /not used with a "reader"/);
  assert.throws(() => validateDefinition(def({ ...place, container: 'json', reader: 'opencode-db', session: { id: ['id'] }, message: { role: ['r'] } })), /only for the "reader"/);
});

function opencodeDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
  `);
  const ins = (table, row) => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row).map((v) => (v && typeof v === 'object' ? JSON.stringify(v) : v)));
  // 2.x: a session with a prompt, a tool part and the AI's reply part
  ins('session_v2', { id: 'ses_v2', directory: '/Users/alex/code/demo', title: 'Add greeting file', time_created: 1765400000000, time_updated: 1765400060000 });
  ins('session_message', { id: 'msg_u1', session_id: 'ses_v2', type: 'user', seq: 1, time_created: 1765400000000, data: { text: 'Create hello.txt that says hi', time: { created: 1765400000000 } } });
  ins('session_message', { id: 'msg_s1', session_id: 'ses_v2', type: 'system', seq: 2, time_created: 1765400000500, data: { text: 'SYSTEM_TEXT' } });
  ins('session_message', { id: 'msg_k1', session_id: 'ses_v2', type: 'skill', seq: 3, time_created: 1765400000600, data: { text: 'SKILL_BODY' } });
  ins('session_message', { id: 'msg_a1', session_id: 'ses_v2', type: 'assistant', seq: 4, time_created: 1765400001000, data: { model: { id: 'fake-model-1' }, content: [], tokens: { input: 120, output: 40, cache: { read: 30 } } } });
  ins('session_part', { message_id: 'msg_a1', session_id: 'ses_v2', ordinal: 0, type: 'reasoning', data: { type: 'reasoning', text: 'AI_THINKING' } });
  ins('session_part', { message_id: 'msg_a1', session_id: 'ses_v2', ordinal: 1, type: 'tool', call_id: 'c1', data: { type: 'tool', name: 'write', state: { status: 'completed', input: { path: 'hello.txt', content: 'hi\n' }, content: [{ type: 'text', text: 'TOOL_RESULT' }] } } });
  ins('session_part', { message_id: 'msg_a1', session_id: 'ses_v2', ordinal: 2, type: 'tool', call_id: 'c2', data: { type: 'tool', name: 'shell', state: { status: 'error', input: { command: 'ls' }, error: 'TOOL_RESULT' } } });
  ins('session_part', { message_id: 'msg_a1', session_id: 'ses_v2', ordinal: 3, type: 'text', data: { type: 'text', text: 'AI_REPLY' } });
  // An older 2.x message that keeps its parts inline
  ins('session_message', { id: 'msg_a2', session_id: 'ses_v2', type: 'assistant', seq: 5, time_created: 1765400002000, data: { content: [{ type: 'text', text: 'AI_REPLY' }, { type: 'tool', name: 'read', state: { status: 'completed', input: { path: '/Users/alex/code/demo/README.md' }, content: 'TOOL_RESULT' } }] } });
  // 1.x: the same session copied into 2.x (read once), and one only in 1.x
  ins('session', { id: 'ses_v2', directory: '/Users/alex/code/demo', time_created: 1765400000000 });
  ins('session', { id: 'ses_v1', directory: '/Users/alex/code/old', time_created: 1735689600000 });
  ins('message', { id: 'msg_1u', session_id: 'ses_v1', time_created: 1735689600000, data: { role: 'user', time: { created: 1735689600000 }, system: 'SYSTEM_TEXT' } });
  ins('part', { id: 'prt_1', message_id: 'msg_1u', session_id: 'ses_v1', data: { type: 'text', text: 'Fix the old build' } });
  ins('part', { id: 'prt_2', message_id: 'msg_1u', session_id: 'ses_v1', data: { type: 'text', text: 'SYNTHETIC_TEXT', synthetic: true } });
  ins('message', { id: 'msg_2a', session_id: 'ses_v1', time_created: 1735689601000, data: { role: 'assistant', modelID: 'fake-model-0', path: { cwd: '/Users/alex/code/old' }, tokens: { input: 50, output: 10, cache: { read: 0 } } } });
  ins('part', { id: 'prt_3', message_id: 'msg_2a', session_id: 'ses_v1', data: { type: 'tool', tool: 'edit', state: { status: 'completed', input: { filePath: '/Users/alex/code/old/build.sh', oldString: 'a', newString: 'b\nc\n' }, output: 'TOOL_RESULT' } } });
  ins('part', { id: 'prt_4', message_id: 'msg_2a', session_id: 'ses_v1', data: { type: 'text', text: 'AI_REPLY' } });
  ins('message', { id: 'msg_x', session_id: 'ses_v2', time_created: 1765400000000, data: { role: 'user' } });
  ins('part', { id: 'prt_x', message_id: 'msg_x', session_id: 'ses_v2', data: { type: 'text', text: 'COPIED_V1_TEXT' } });
  db.close();
}

test('Readers: OpenCode database, 2.x and 1.x tables, with the AI text left in the database', () => {
  const root = tempRoot('atlas-opencode-');
  const file = path.join(root, 'opencode.db');
  opencodeDb(file);
  try {
    const spec = specOf('opencode');
    assert.ok(spec.fileName.test('opencode.db') && spec.fileName.test('opencode-nightly.db') && !spec.fileName.test('opencode.db-wal'));
    const records = read(file, spec);
    const v2 = records.filter((r) => r.sessionId === 'ses_v2');
    const v1 = records.filter((r) => r.sessionId === 'ses_v1');
    assert.equal(records.length, v2.length + v1.length);
    assert.deepEqual(v2.map((r) => r.type), ['user', 'assistant', 'user', 'assistant']);
    assert.equal(v2[0].message.content, 'Create hello.txt that says hi');
    assert.equal(v2[0].cwd, '/Users/alex/code/demo');
    const [write, shell] = v2[1].message.content;
    // A relative path is the session's folder joined with it
    assert.deepEqual([write.name, write.input.file_path, write.input.content], ['Write', path.join('/Users/alex/code/demo', 'hello.txt'), 'hi\n']);
    assert.deepEqual([shell.name, shell.input.command], ['Bash', 'ls']);
    assert.deepEqual(v2[1].message.usage, { input_tokens: 120, output_tokens: 40, cache_read_input_tokens: 30 });
    assert.equal(v2[1].message.model, 'fake-model-1');
    // The failed call is reported the way Claude Code's records say it
    assert.deepEqual(v2[2].message.content, [{ type: 'tool_result', tool_use_id: shell.id, is_error: true }]);
    assert.equal(v2[3].message.content[0].name, 'Read');
    assert.deepEqual(v1.map((r) => r.type), ['user', 'assistant']);
    assert.equal(v1[0].message.content, 'Fix the old build');
    assert.deepEqual([v1[1].message.content[0].name, v1[1].message.content[0].input.new_string], ['Edit', 'b\nc\n']);
    assertNothingKept(records, 'opencode');
    assert.ok(!JSON.stringify(records).includes('COPIED_V1_TEXT'));
    // The scan reads no text at all, and one session can be read alone
    const scan = read(file, spec, { withText: false });
    assert.ok(!JSON.stringify(scan).includes('hello.txt that'));
    assert.equal(scan.filter((r) => r.type === 'user').length, 2);
    assert.ok(read(file, spec, { sessionId: 'ses_v1' }).every((r) => r.sessionId === 'ses_v1'));
    // Kilo Code 7 keeps the same tables in kilo.db
    const kilo = loadAppDefinitions().definitions.find((d) => d.id === 'kilo-code').records.find((r) => r.reader === 'opencode-db');
    assert.ok(kilo.fileName.test('kilo.db') && kilo.fileName.test('kilo-beta.db'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function gooseDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT, session_type TEXT, working_dir TEXT NOT NULL, created_at TIMESTAMP, updated_at TIMESTAMP);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, session_id TEXT, role TEXT, content_json TEXT, created_timestamp INTEGER, metadata_json TEXT);
  `);
  const s = db.prepare('INSERT INTO sessions (id, name, session_type, working_dir, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  s.run('20261211_1', 'Greeting file', 'user', '/Users/alex/code/demo', '2026-12-11 09:00:00', '2026-12-11 09:00:20');
  s.run('20261211_2', 'Helper', 'sub_agent', '/Users/alex/code/demo', '2026-12-11 09:01:00', '2026-12-11 09:01:20');
  s.run('20250101_120000', 'Imported', 'user', '/Users/alex/code/old', '2025-01-01 12:00:00', '2025-01-01 12:00:05');
  const m = db.prepare('INSERT INTO messages (message_id, session_id, role, content_json, created_timestamp, metadata_json) VALUES (?, ?, ?, ?, ?, ?)');
  const visible = JSON.stringify({ userVisible: true, agentVisible: true });
  m.run('u1', '20261211_1', 'user', JSON.stringify([{ type: 'text', text: 'Create hello.txt that says hi' }]), 1765443600, visible);
  m.run('u0', '20261211_1', 'user', JSON.stringify([{ type: 'text', text: 'HIDDEN_TEXT' }]), 1765443600, JSON.stringify({ userVisible: false }));
  m.run('a1', '20261211_1', 'assistant', JSON.stringify([
    { type: 'thinking', thinking: 'AI_THINKING', signature: 'sig' },
    { type: 'text', text: 'AI_REPLY' },
    { type: 'toolRequest', id: 'call_1', toolCall: { status: 'success', value: { name: 'write', arguments: { path: '/Users/alex/code/demo/hello.txt', content: 'hi\n' } } } },
    { type: 'toolRequest', id: 'call_2', toolCall: { status: 'success', value: { name: 'shell', arguments: { command: 'ls' } } } }
  ]), 1765443602, visible);
  m.run('u2', '20261211_1', 'user', JSON.stringify([
    { type: 'toolResponse', id: 'call_1', toolResult: { status: 'success', value: { content: [{ type: 'text', text: 'TOOL_RESULT' }], isError: false } } },
    { type: 'toolResponse', id: 'call_2', toolResult: { status: 'success', value: { content: [{ type: 'text', text: 'TOOL_RESULT' }], isError: true } } }
  ]), 1765443603, visible);
  m.run('s1', '20261211_2', 'user', JSON.stringify([{ type: 'text', text: 'SUBAGENT_PROMPT' }]), 1765443660, visible);
  m.run('s2', '20261211_2', 'assistant', JSON.stringify([{ type: 'toolRequest', id: 'call_3', toolCall: { status: 'success', value: { name: 'edit', arguments: { path: '/Users/alex/code/demo/hello.txt', before: 'hi', after: 'hello' } } } }]), 1765443662, visible);
  m.run('i1', '20250101_120000', 'user', JSON.stringify([{ type: 'text', text: 'Make a greeting' }]), 1735732800, visible);
  m.run('bad', '20261211_1', 'user', 'not json', 1765443604, 'not json');
  db.close();
}

const gooseLegacy = [
  { working_dir: '/Users/alex/code/old', description: 'Greeting file', message_count: 2 },
  { id: 'u1', role: 'user', created: 1735732800, content: [{ type: 'text', text: 'Make a greeting' }], metadata: { userVisible: true } },
  { id: 'a1', role: 'assistant', created: 1735732802, content: [{ type: 'text', text: 'AI_REPLY' }, { type: 'toolRequest', id: 'c1', toolCall: { status: 'success', value: { name: 'developer__text_editor', arguments: { command: 'write', path: '/Users/alex/code/old/hello.txt', file_text: 'hi\n' } } } }, { type: 'toolRequest', id: 'c2', toolCall: { status: 'success', value: { name: 'developer__text_editor', arguments: { command: 'view', path: '/Users/alex/code/old/README.md' } } } }] },
  { id: 'u2', role: 'user', created: 1735732803, content: [{ type: 'toolResponse', id: 'c1', toolResult: { status: 'success', value: { content: [{ type: 'text', text: 'TOOL_RESULT' }] } } }] }
];

test('Readers: Goose database and its older session files', () => {
  const root = tempRoot('atlas-goose-');
  const db = path.join(root, 'sessions.db');
  const legacy = path.join(root, '20250101_120000.jsonl');
  gooseDb(db);
  fs.writeFileSync(legacy, gooseLegacy.map((l) => JSON.stringify(l)).join('\n') + '\n');
  try {
    const records = read(db, specOf('goose', 0));
    const main = records.filter((r) => r.sessionId === '20261211_1');
    assert.deepEqual(main.map((r) => r.type), ['user', 'assistant', 'user']);
    assert.equal(main[0].message.content, 'Create hello.txt that says hi');
    assert.equal(main[0].timestamp, new Date(1765443600 * 1000).toISOString());
    assert.equal(main[0].cwd, '/Users/alex/code/demo');
    assert.deepEqual(main[1].message.content.map((b) => b.name), ['Write', 'Bash']);
    assert.deepEqual(main[2].message.content, [{ type: 'tool_result', tool_use_id: main[1].message.content[1].id, is_error: true }]);
    // A subagent's session has its tool calls but no prompt of the person's
    const sub = records.filter((r) => r.sessionId === '20261211_2');
    assert.deepEqual(sub.map((r) => r.type), ['assistant']);
    assert.deepEqual([sub[0].message.content[0].name, sub[0].message.content[0].input.new_string], ['Edit', 'hello']);
    assertNothingKept(records, 'goose');

    const older = read(legacy, specOf('goose', 1));
    assert.deepEqual(older.map((r) => r.type), ['user', 'assistant']);
    assert.ok(older.every((r) => r.sessionId === '20250101_120000' && r.cwd === '/Users/alex/code/old'));
    // The older editor tool writes or reads by its command
    assert.deepEqual(older[1].message.content.map((b) => [b.name, b.input.file_path]), [['Write', '/Users/alex/code/old/hello.txt'], ['Read', '/Users/alex/code/old/README.md']]);
    assertNothingKept(older, 'goose-jsonl');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Readers: VS Code chat sessions, the .json file and the .jsonl change log', () => {
  const root = tempRoot('atlas-vscode-chat-');
  const dir = path.join(root, 'User', 'workspaceStorage', '0f1e2d3c4b5a69788796a5b4c3d2e1f0', 'chatSessions');
  fs.mkdirSync(dir, { recursive: true });
  const sid = '6b0f3c2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
  const request = (text, extra = {}) => ({
    requestId: 'request_1',
    timestamp: 1765400001000,
    message: { text, parts: [{ kind: 'text', text }] },
    variableData: { variables: [{ value: 'ATTACHED_FILE_TEXT' }] },
    modelId: 'copilot/fake-model',
    response: [
      { value: 'AI_REPLY', isTrusted: false },
      { kind: 'thinking', value: 'AI_THINKING' },
      { kind: 'toolInvocationSerialized', toolId: 'copilot_createFile', toolCallId: 'call_1', invocationMessage: 'AI_REPLY', isComplete: true, resultDetails: { input: '{}', output: [{ value: 'TOOL_RESULT' }] } },
      { kind: 'textEditGroup', uri: { scheme: 'file', path: '/Users/alex/demo/hello.sh' }, edits: [[{ text: '#!/bin/sh\n' }]] }
    ],
    result: {
      metadata: {
        renderedUserMessage: 'SYSTEM_TEXT',
        toolCallRounds: [{ id: 'r1', response: 'AI_REPLY', thinking: { text: 'AI_THINKING' }, toolCalls: [{ name: 'create_file', arguments: JSON.stringify({ filePath: '/Users/alex/demo/hello.sh', content: '#!/bin/sh\necho hello\n' }), id: 'call_1' }] }],
        toolCallResults: { call_1: { content: [{ value: 'TOOL_RESULT' }] } }
      }
    },
    modelState: { value: 1, completedAt: 1765400004000 },
    ...extra
  });
  const log = [
    { kind: 0, v: { version: 3, sessionId: sid, creationDate: 1765400000000, responderUsername: 'GitHub Copilot', requests: [], inputState: { inputText: 'DRAFT_TEXT' } } },
    { kind: 2, k: ['requests'], v: [request('Add a hello script')] },
    { kind: 2, k: ['requests', 0, 'response'], v: [{ value: 'AI_REPLY' }] },
    { kind: 1, k: ['customTitle'], v: 'Hello script' },
    { kind: 2, k: ['requests'], v: [request('SYSTEM_TEXT', { isSystemInitiated: true, timestamp: 1765400005000, result: {}, response: [] })] },
    { kind: 2, k: ['requests'], v: [request('Now make it executable', { timestamp: 1765400009000, result: {}, response: [{ kind: 'toolInvocationSerialized', toolId: 'run_in_terminal', toolCallId: 'call_9', resultError: 'TOOL_RESULT', toolSpecificData: { kind: 'terminal', commandLine: { original: 'chmod +x hello.sh' }, terminalCommandOutput: { text: 'TOOL_RESULT' } } }] })] },
    // A later change to a part by its index lands on the part it names
    { kind: 1, k: ['requests', 2, 'response', 0, 'isComplete'], v: true },
    { kind: 1, k: ['requests', 0, 'response', 0, 'value'], v: 'AI_REPLY' }
  ];
  const jsonl = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(jsonl, log.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const older = '11111111-2222-4333-8444-555555555555';
  const json = path.join(dir, `${older}.json`);
  fs.writeFileSync(json, JSON.stringify({ version: 3, sessionId: older, creationDate: 1735689600000, requests: [request('Explain the project', { timestamp: 1735689601000 })] }));
  try {
    const spec = specOf('vscode-copilot-chat');
    assert.equal(spec.replacedBy, '.jsonl');
    const records = read(jsonl, spec);
    assert.ok(records.every((r) => r.sessionId === sid));
    assert.deepEqual(records.map((r) => r.type), ['user', 'assistant', 'user', 'assistant', 'user']);
    assert.equal(records[0].message.content, 'Add a hello script');
    assert.deepEqual([records[1].message.content[0].name, records[1].message.content[0].input.file_path], ['Write', '/Users/alex/demo/hello.sh']);
    assert.equal(records[1].message.model, 'copilot/fake-model');
    assert.equal(records[2].message.content, 'Now make it executable');
    // Without Copilot's record of the call, VS Code's own invocation gives its name and command
    assert.deepEqual([records[3].message.content[0].name, records[3].message.content[0].input.command], ['Bash', 'chmod +x hello.sh']);
    assert.equal(records[4].message.content[0].is_error, true);
    assertNothingKept(records, 'vscode-chat');
    for (const text of ['ATTACHED_FILE_TEXT', 'DRAFT_TEXT']) assert.ok(!JSON.stringify(records).includes(text), text);
    const scan = read(jsonl, spec, { withText: false });
    assert.equal(scan.filter((r) => r.type === 'user').length, 2);
    assert.ok(!JSON.stringify(scan).includes('hello script'));

    const fromJson = read(json, spec);
    assert.deepEqual(fromJson.map((r) => r.type), ['user', 'assistant']);
    assert.equal(fromJson[0].message.content, 'Explain the project');
    assertNothingKept(fromJson, 'vscode-chat json');
    // A file of the same name outside a chat folder is not read
    const stray = path.join(root, 'User', 'workspaceStorage', '0f1e2d3c4b5a69788796a5b4c3d2e1f0', `${older}.json`);
    fs.copyFileSync(json, stray);
    assert.deepEqual(read(stray, spec), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Readers in a scan: one database gives many sessions, an imported older file is read once, and nothing is kept', async () => {
  const root = tempRoot('atlas-goose-scan-');
  const home = path.join(root, 'home');
  const sessions = path.join(home, '.local', 'share', 'goose', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  gooseDb(path.join(sessions, 'sessions.db'));
  fs.writeFileSync(path.join(sessions, '20250101_120000.jsonl'), gooseLegacy.map((l) => JSON.stringify(l)).join('\n') + '\n');
  fs.writeFileSync(path.join(sessions, '20240601_080000.jsonl'), [gooseLegacy[0], { ...gooseLegacy[1], content: [{ type: 'text', text: 'Only in the old file' }] }].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', definitionsDir: path.join(root, 'no-definitions') });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: 'atlas-known:goose' });
    const ids = state.sessions.map((s) => s.externalSessionId).sort();
    assert.deepEqual(ids, ['20240601_080000', '20250101_120000', '20261211_1', '20261211_2']);
    for (const s of state.sessions) {
      assert.equal(s.recordUnverified, true);
      assert.equal(s.recordSource.definitionId, 'goose');
    }
    const fromDb = state.sessions.filter((s) => s.sourcePath.endsWith('sessions.db'));
    assert.equal(fromDb.length, 3);
    assert.ok(fromDb.every((s) => s.recordSource.sessionKey === s.externalSessionId));
    // The imported session spans the database and the older file
    const imported = state.sessions.find((s) => s.externalSessionId === '20250101_120000');
    assert.ok(imported.sourcePath.endsWith('sessions.db'));
    const ops = state.operations.filter((o) => state.sessions.some((s) => s.id === o.sessionId));
    assert.ok(ops.every((o) => o.confidence === 'INFERRED' && !WRITE_OPERATION_TYPES.has(o.operationType)));
    assert.deepEqual(state.workspaces, []);
    const kept = JSON.stringify(state);
    for (const text of [...NEVER, 'Create hello.txt that says hi', 'Make a greeting', 'Only in the old file']) assert.ok(!kept.includes(text), text);
    // Each session's first prompt is read from its own rows of the database
    const main = state.sessions.find((s) => s.externalSessionId === '20261211_1');
    assert.equal(service.readPromptOf(main).text, 'Create hello.txt that says hi');
    assert.equal(service.readPromptOf(imported).text, 'Make a greeting');
    assert.equal(service.readPromptOf(state.sessions.find((s) => s.externalSessionId === '20261211_2')).available, false);
    const health = state.scan.definitionHealth.filter((h) => h.definitionId === 'goose');
    assert.deepEqual(health.map((h) => [h.record, h.files, h.sessions, h.stale]), [[0, 1, 3, false], [1, 2, 2, false]]);
    assert.equal(state.scan.recognisedSessionCount, 4);
  } finally {
    service.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
