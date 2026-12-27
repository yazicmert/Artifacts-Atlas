/**
 * The tool calls a scan takes from session records, as operations: each one its own, a write that
 * did not happen no write, and times as times.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AdapterRegistry } from '../src/adapters/adapter-registry.js';
import { PlatformServices } from '../src/platform/platform-services.js';

/** What an app's adapter reads of `files`, paths below a made-up home; `make(home)` gives them. */
function readHome(adapterId, application, folder, make) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-operations-')));
  try {
    for (const [name, content] of Object.entries(make(home))) {
      const file = path.join(home, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    const root = path.join(home, folder);
    const { operations } = new AdapterRegistry().getAdapterById(adapterId).parseProvenanceRecords({
      application: { id: 'app', knownDataDirectories: [{ path: root }], ...application },
      authorizedRoots: [root],
      platformServices: new PlatformServices({ homeDir: home, platform: 'darwin' })
    });
    return operations.map((op) => ({ ...op, file: op.targetPath && path.relative(home, op.targetPath).split(path.sep).join('/') }));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const lines = (...records) => records.map((r) => JSON.stringify(r)).join('\n');
const at = (n) => `2026-11-12T09:00:0${n}.000Z`;

const KINDS_OF_RECORD = [
  {
    name: 'a call that says itself how it ended',
    application: { name: 'Gemini CLI' },
    folder: '.gemini',
    make: (home) => ({
      '.gemini/tmp/demo/chats/session-1.json': JSON.stringify({
        sessionId: 'one',
        messages: [{ type: 'gemini', timestamp: at(1), toolCalls: [['done.js', 'success'], ['failed.js', 'error']].map(([f, status]) => ({ id: f, name: 'write_file', status, args: { file_path: path.join(home, f), content: 'x' } })) }]
      })
    })
  },
  {
    name: 'a result apart from its call',
    application: { name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' },
    folder: 'Library/Application Support/Code',
    make: (home) => ({
      'Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/tasks/1/api_conversation_history.json': JSON.stringify([
        { role: 'assistant', ts: Date.parse(at(1)), content: ['done.js', 'failed.js'].map((f) => ({ type: 'tool_use', id: f, name: 'write_to_file', input: { path: path.join(home, f), content: 'x' } })) },
        { role: 'user', ts: Date.parse(at(2)), content: [{ type: 'tool_result', tool_use_id: 'done.js', is_error: false }, { type: 'tool_result', tool_use_id: 'failed.js', is_error: true }] }
      ])
    })
  },
  {
    name: 'records known by their shape only',
    application: { name: 'Some App' },
    folder: '.someapp',
    make: (home) => ({
      '.someapp/chat.jsonl': lines(
        { type: 'user', sessionId: 'one', timestamp: at(0), message: { role: 'user', content: 'Start' } },
        { type: 'assistant', sessionId: 'one', timestamp: at(1), message: { role: 'assistant', content: ['done.js', 'failed.js'].map((f) => ({ type: 'tool_use', id: f, name: 'Write', input: { file_path: path.join(home, f), content: 'x' } })) } },
        { type: 'user', sessionId: 'one', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'failed.js', is_error: true, content: 'SECRET' }] } }
      )
    })
  }
];

for (const { name, application, folder, make } of KINDS_OF_RECORD) {
  test(`a write that did not happen is no write in a scan: ${name}`, () => {
    const operations = readHome('generic-macos-app', application, folder, make);
    assert.deepEqual(operations.map((op) => [op.file, op.operationType]), [['done.js', 'LIKELY_WRITE'], ['failed.js', 'TOOL_CALL']]);
  });
}

test('the same call in a session and in its subagents is an operation each', () => {
  const edit = (home) => lines({ sessionId: 'one', cwd: home, timestamp: at(1), message: { content: [{ type: 'tool_use', id: 'c', name: 'Edit', input: { file_path: path.join(home, 'a.js') } }] } });
  const operations = readHome('claude-code', {}, '.claude', (home) => ({
    '.claude/projects/-demo/one.jsonl': edit(home),
    '.claude/projects/-demo/one/subagents/agent-a.jsonl': edit(home),
    '.claude/projects/-demo/one/subagents/agent-b.jsonl': edit(home)
  }));
  assert.equal(operations.length, 3);
  assert.equal(new Set(operations.map((op) => op.id)).size, 3);
  assert.deepEqual(operations.map((op) => op.sequence), [1, 2, 3]);
});

test("a time in one of Cursor's chat files is a time, however it is written", () => {
  const folder = 'Library/Application Support/Cursor';
  const times = [Date.parse(at(1)), at(2), undefined];
  const operations = readHome('cursor-ide', {}, folder, (home) => ({
    [`${folder}/User/workspaceStorage/w/composerData.json`]: JSON.stringify({
      allComposers: [null, { composerId: 'one', updatedAt: Date.parse(at(3)), operations: times.map((timestamp, i) => ({ filePath: path.join(home, `${i}.js`), timestamp })) }]
    })
  }));
  assert.deepEqual(operations.map((op) => op.timestamp), [at(1), at(2), at(3)]);
});

test('a file named by its address is that file, also in a record known by its shape', () => {
  const operations = readHome('generic-macos-app', { name: 'Some App' }, '.someapp', (home) => ({
    '.someapp/chat.jsonl': lines(
      { role: 'user', content: 'Start' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'x', function: { name: 'read_file', arguments: JSON.stringify({ path: pathToFileURL(path.join(home, 'my notes.md')).href }) } }] }
    )
  }));
  assert.deepEqual(operations.map((op) => op.file), ['my notes.md']);
});
