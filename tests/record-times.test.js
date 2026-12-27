import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isoTime } from '../src/adapters/reader-helpers.js';
import { ClaudeCodeAdapter } from '../src/adapters/adapter-registry.js';
import { readRecordFile, sniffRecordShape } from '../src/adapters/record-formats.js';
import { openCursorStore } from '../src/insights/cursor-records.js';
import { promptHistorySessions } from '../src/insights/prompt-history.js';
import { readTurns } from '../src/insights/prompt-flow.js';
import { PlatformServices } from '../src/platform/platform-services.js';

const T = Date.UTC(2026, 11, 1, 10);
const ISO = new Date(T).toISOString();
/** Times no calendar holds: in nanoseconds, in microseconds, or damaged. */
const ODD_TIMES = [T * 1e6, T * 1000, 1e300, -1, 'soon', '99999999999999999999'];

function inFolder(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-times-'));
  try {
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

test('Record times: seconds, milliseconds and text are one time; one that cannot be is none', () => {
  for (const v of [T, T / 1000, String(T), String(T / 1000), ISO, '2026-12-01T11:00:00+01:00', '2026-12-01 10:00:00']) assert.equal(isoTime(v), ISO, String(v));
  for (const v of [...ODD_TIMES, null, undefined, 0, NaN, {}]) assert.equal(isoTime(v), null, String(v));
  assert.equal(isoTime(null, 'soon', T), ISO, 'the first that is a time');
});

test('Record times: one line with an odd time does not cost the rest of a chat record', () => {
  inFolder((dir) => {
    for (const odd of ODD_TIMES) {
      const file = path.join(dir, 'chat.jsonl');
      fs.writeFileSync(file, jsonl([{ role: 'user', content: 'one', timestamp: odd }, { role: 'assistant', content: 'x' }, { role: 'user', content: 'two', timestamp: T }]));
      const users = [...readRecordFile(file, sniffRecordShape(file))].filter((r) => r.type === 'user');
      assert.deepEqual(users.map((r) => r.timestamp), [null, ISO], String(odd));
    }
  });
});

test('Record times: one odd line in the prompt history does not cost Wrapped the others', () => {
  inFolder((dir) => {
    for (const odd of ODD_TIMES) {
      fs.writeFileSync(path.join(dir, 'history.jsonl'), jsonl([{ display: 'one', timestamp: odd, sessionId: 'a' }, { display: 'two', timestamp: T, sessionId: 'b' }]));
      assert.deepEqual(promptHistorySessions([dir]).sessions.map((s) => [s.externalSessionId, s.startedAt]), [['b', ISO]], String(odd));
    }
  });
});

test('Record times: Cursor messages with an odd time are kept, and those timed by number are in order', () => {
  inFolder((dir) => {
    const file = path.join(dir, 'state.vscdb');
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)');
    const put = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
    put.run('composerData:odd', JSON.stringify({ createdAt: T * 1e6 }));
    put.run('bubbleId:odd:a', JSON.stringify({ type: 1, text: 'one', createdAt: T * 1e6 }));
    put.run('composerData:late', JSON.stringify({ createdAt: T }));
    put.run('bubbleId:late:a', JSON.stringify({ type: 1, text: 'second', createdAt: T + 60000 }));
    put.run('bubbleId:late:b', JSON.stringify({ type: 1, text: 'first', createdAt: T }));
    db.close();
    const store = openCursorStore(file);
    try {
      const texts = (id) => [...store.records(id)].filter((r) => r.type === 'user').map((r) => r.message.content);
      assert.deepEqual(texts('odd'), ['one']);
      assert.deepEqual(texts('late'), ['first', 'second']);
    } finally {
      store.close();
    }
  });
});

test('A file address that is not well formed, or a call without arguments, does not end the scan or Wrapped', async () => {
  // By its real name, as the app has it: a Mac's temp folder is a link
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-address-')));
  try {
    const folder = path.join(home, '.claude', 'projects', '-w');
    fs.mkdirSync(folder, { recursive: true });
    const timestamp = '2026-05-01T10:00:00.000Z';
    const write = (id, name) => ({ type: 'assistant', sessionId: 's', cwd: home, timestamp, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: name, content: 'x' } }] } });
    const record = path.join(folder, 's.jsonl');
    fs.writeFileSync(record, [{ type: 'user', sessionId: 's', cwd: home, timestamp, message: { role: 'user', content: 'Write the notes' } }, write('a', path.join(home, 'one.md')), write('b', 'file:///w/100%.md'), write('c', path.join(home, 'two.md'))].map((r) => JSON.stringify(r)).join('\n'));
    const read = await new ClaudeCodeAdapter().parseProvenanceRecordsAsync({ application: { id: 'app', knownDataDirectories: [] }, authorizedRoots: [home], platformServices: new PlatformServices({ homeDir: home, platform: 'darwin' }) }, {});
    assert.deepEqual(read.operations.map((o) => path.basename(o.targetPath)), ['one.md', '100%.md', 'two.md']);
    assert.equal(readTurns(record).toolCalls, 3);

    const rollout = path.join(home, 'rollout.jsonl');
    fs.writeFileSync(rollout, [{ type: 'event_msg', payload: { type: 'user_message', message: 'Go on' } }, { type: 'response_item', payload: { type: 'function_call', name: 'write_stdin', call_id: 'c', arguments: 'null' } }].map((r) => JSON.stringify({ timestamp, ...r })).join('\n'));
    assert.equal(readTurns(rollout).toolCalls, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
