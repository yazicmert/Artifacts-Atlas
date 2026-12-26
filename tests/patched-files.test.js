import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { genericToolCall } from '../src/adapters/record-formats.js';
import { WRITE_OPERATION_TYPES } from '../src/models/entities.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';

/*
 * One call that touches several files, or names its file only inside a patch: how GPT models edit
 * in any app, how Copilot Chat replaces in several files, and how Cline 4 reads and runs.
 */
const PATCH = ['*** Begin Patch', '*** Add File: src/new.js', '+export const a = 1;', '+// OWN_LINE', '*** Update File: src/old.js', '@@', ' const x = 1;', '-const y = 2;', '+const y = 3;', '*** Delete File: src/gone.js', '*** End Patch'].join('\n');

test('A patch names its files, whatever the app calls the argument', () => {
  for (const args of [{ patchText: PATCH }, { input: PATCH, explanation: 'x' }, { patch: PATCH }]) {
    assert.deepEqual(genericToolCall('apply_patch', args), { name: 'apply_patch', input: { input: PATCH } });
    assert.deepEqual(genericToolCall('ApplyPatch', args, { tools: { write: [], edit: ['edit'], read: [], shell: [] } }), { name: 'apply_patch', input: { input: PATCH } }, 'also where a list does not name it');
  }
  // Text that names no file, and a tool that only happens to have such an argument, stay what they were
  assert.deepEqual(genericToolCall('apply_patch', { input: 'SECRET' }), { name: 'apply_patch', input: {} });
  assert.deepEqual(genericToolCall('send_mail', { input: PATCH }), { name: 'send_mail', input: {} });
  // A patch tool that names its file beside the text
  assert.equal(genericToolCall('edit', { path: '/a', input: PATCH }).input.file_path, '/a');
});

test('Several files or commands in one call', () => {
  assert.deepEqual(genericToolCall('read_file', { files: [{ path: '/a', start_line: 1 }, { path: '/b' }, {}, '/c'] }), { name: 'Read', input: { file_path: '/a', file_paths: ['/a', '/b', '/c'] } });
  assert.deepEqual(genericToolCall('read_file', { files: [{ path: '/a' }] }), { name: 'Read', input: { file_path: '/a' } });
  assert.deepEqual(genericToolCall('bash', { commands: ['npm test', { command: 'git', args: ['commit', '-m', "it's done"] }, 7] }).input, { command: "npm test\ngit commit -m 'it'\\''s done'" });
  assert.deepEqual(genericToolCall('bash', { commands: 'npm test' }).input, { command: 'npm test' });
  const many = genericToolCall('multi_edit', { replacements: [{ filePath: '/a', oldString: 'x', newString: 'y\nz\n' }, { filePath: '/b', newString: '' }, { newString: 'lost' }] });
  assert.deepEqual(many, { name: 'apply_patch', input: { input: '*** Begin Patch\n*** Update File: /a\n@@\n+y\n+z\n*** Update File: /b\n@@\n*** End Patch' } });
});

const DIR = path.resolve('/Users/alex/code/demo');
const T = Date.parse('2026-11-10T09:00:00.000Z');

async function scanned(app, fill, fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-patched-')));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', definitionsDir: path.join(root, 'none') });
  try {
    fill((rel) => {
      const file = path.join(home, ...rel.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return file;
    });
    await fn(service, await service.scanAndAnalyze({ bundlePath: `atlas-known:${app}` }));
  } finally {
    service.close?.();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

test('OpenCode with a GPT model: the files its patch names are in the scan, Wrapped and Network, their text only on request', async () => {
  await scanned('opencode', (at) => {
    const db = new DatabaseSync(at('.local/share/opencode/opencode.db'));
    db.exec('CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER); CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT); CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);');
    const add = (sql, ...v) => db.prepare(sql).run(...v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : x)));
    add('INSERT INTO session VALUES (?, ?, ?)', 'ses_1', DIR, T);
    add('INSERT INTO message VALUES (?, ?, ?, ?)', 'msg_1', 'ses_1', T, { role: 'user' });
    add('INSERT INTO part VALUES (?, ?, ?, ?)', 'prt_1', 'msg_1', 'ses_1', { type: 'text', text: 'Split the module' });
    add('INSERT INTO message VALUES (?, ?, ?, ?)', 'msg_2', 'ses_1', T + 5000, { role: 'assistant', modelID: 'fake-model' });
    add('INSERT INTO part VALUES (?, ?, ?, ?)', 'prt_2', 'msg_2', 'ses_1', { type: 'tool', tool: 'apply_patch', state: { status: 'completed', input: { patchText: PATCH }, output: 'TOOL_RESULT' } });
    db.close();
  }, async (service, state) => {
    const ops = state.operations.map((o) => [o.operationType, path.relative(DIR, o.targetPath || DIR).split(path.sep).join('/')]);
    assert.deepEqual(ops, [['LIKELY_WRITE', 'src/new.js'], ['LIKELY_EDIT', 'src/old.js']]);
    assert.ok(state.operations.every((o) => o.confidence === 'INFERRED' && !WRITE_OPERATION_TYPES.has(o.operationType)));
    assert.ok(!JSON.stringify(state).includes('OWN_LINE'), 'the text of a patch is not kept');
    const { sessions } = await service.wrappedView({});
    assert.equal(sessions[0].numbers.toolCalls, 1);
    assert.equal(sessions[0].numbers.filesWritten, 2, 'the file the patch deletes is not one it wrote');
    const network = await service.promptNetwork({});
    assert.ok(!JSON.stringify(network).includes('OWN_LINE'));
    assert.deepEqual(network.files.map((f) => f.name.split('/').pop()).sort(), ['gone.js', 'new.js', 'old.js']);
    const [prompt] = network.prompts;
    const file = network.files.findIndex((f) => f.name.endsWith('old.js'));
    const change = await service.promptChange({ sessionId: prompt.sessionId, turn: prompt.turn, file: network.files[file].key });
    assert.equal(change.changes.length, 1);
    const shown = JSON.stringify(change.changes[0].text);
    assert.ok(shown.includes('const y = 2;') && shown.includes('const y = 3;') && !shown.includes('OWN_LINE'), 'that one file only');
  });
});

test('Cline 4: files read together and commands run together are told as what they are', async () => {
  await scanned('cline', (at) => {
    const messages = [
      { role: 'user', ts: T, content: [{ type: 'text', text: '<user_input>Look at both</user_input>' }] },
      {
        role: 'assistant',
        ts: T + 5000,
        content: [
          { type: 'tool_use', id: 'a', name: 'read_files', input: { files: [{ path: path.join(DIR, 'a.js') }, { path: path.join(DIR, 'b.js') }] } },
          { type: 'tool_use', id: 'b', name: 'run_commands', input: { commands: ['cd app', 'npm test'] } },
          { type: 'tool_use', id: 'c', name: 'apply_patch', input: { input: PATCH.replaceAll('src/', `${DIR}/src/`) } }
        ]
      }
    ];
    fs.writeFileSync(at('.cline/data/sessions/1765400000000_a-B3x_cli/1765400000000_a-B3x_cli.messages.json'), JSON.stringify({ sessionId: '1765400000000_a-B3x_cli', messages }));
  }, async (service, state) => {
    assert.deepEqual(state.operations.map((o) => o.operationType), ['READ', 'READ', 'SHELL', 'LIKELY_WRITE', 'LIKELY_EDIT']);
    const [prompt] = (await service.promptNetwork({})).prompts;
    assert.deepEqual(prompt.path.parts.map((p) => p.kind), ['look', 'test', 'change']);
  });
});
