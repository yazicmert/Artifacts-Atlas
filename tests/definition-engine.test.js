import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateDefinition, loadAppDefinitions } from '../src/adapters/app-definitions.js';
import { readRecordFile } from '../src/adapters/record-formats.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { WRITE_OPERATION_TYPES } from '../src/models/entities.js';

const at = (min) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();

const base = {
  schema: 1,
  id: 'acme-agent',
  name: 'Acme Agent',
  apps: ['cursor'],
  records: [
    {
      base: 'appData',
      folders: ['User/globalStorage/acme.agent/tasks', 'User/globalStorage/acme.agent-nightly/tasks'],
      fileName: '^history\\.json$',
      maxDepth: 1,
      container: 'json',
      session: { id: ['$dirName'], time: ['created'] },
      message: { role: ['role'], user: ['user'], assistant: ['assistant'], text: ['content'], time: ['ts'], toolCalls: 'calls', toolName: ['name'], toolArgs: ['input'] }
    },
    {
      // Files that are there but no longer hold what the definition expects
      base: 'appData',
      folder: 'User/globalStorage/acme.agent/tasks',
      fileName: '^ui\\.json$',
      maxDepth: 1,
      container: 'json',
      messages: 'entries',
      session: { id: ['$dirName'] },
      message: { role: ['who'], user: ['person'], assistant: ['bot'], text: ['say'] }
    }
  ]
};

test('Definitions: folders, a base in the app data folders and IDs from the place are validated', () => {
  const d = validateDefinition(base);
  assert.equal(d.records[0].base, 'appData');
  assert.deepEqual(d.records[0].folders, [
    ['User', 'globalStorage', 'acme.agent', 'tasks'],
    ['User', 'globalStorage', 'acme.agent-nightly', 'tasks']
  ]);
  assert.deepEqual(d.records[0].session.id, ['$dirName']);
  const bad = (change, why) => assert.throws(() => validateDefinition({ ...base, records: [{ ...base.records[0], ...change }] }), why);
  bad({ base: 'root' }, /base/);
  bad({ folder: 'User/x' }, /either folder or folders/);
  bad({ folders: [] }, /folders/);
  bad({ folders: ['../etc'] }, /\.\./);
  bad({ folders: ['/etc'] }, /inside the home folder/);
  bad({ folders: Array.from({ length: 7 }, (_, i) => `a${i}`) }, /1–6/);
  // An opaque file may take its ID from its folder, and nothing else
  const opaque = { base: 'appData', folder: 'x', fileName: '^a\\.bin$', container: 'opaque', session: { id: ['$dirName'] } };
  assert.equal(validateDefinition({ ...base, records: [opaque] }).records[0].session.id[0], '$dirName');
  assert.throws(() => validateDefinition({ ...base, records: [{ ...opaque, session: { id: ['taskId'] } }] }), /opaque/);
});

test('An extension inside an editor with an adapter of its own: read by definition, inferred, and a changed format is noticed', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ext-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'shop');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'cart.js'), 'export {}\n');
  const bundle = path.join(root, 'Applications', 'Cursor.app');
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(bundle, 'Contents', 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleName</key><string>Cursor</string><key>CFBundleIdentifier</key><string>com.todesktop.230313mzl4w4u92</string></dict></plist>'
  );
  const appData = path.join(home, 'Library', 'Application Support', 'Cursor');
  const task = path.join(appData, 'User', 'globalStorage', 'acme.agent', 'tasks', 'task-1700000000000');
  const nightly = path.join(appData, 'User', 'globalStorage', 'acme.agent-nightly', 'tasks', 'task-1700000099999');
  for (const dir of [task, nightly]) fs.mkdirSync(dir, { recursive: true });
  const history = (prompt) => ({
    created: at(0),
    messages: [
      { role: 'user', content: prompt, ts: at(0) },
      { role: 'assistant', content: 'EXT_REPLY_TEXT', ts: at(1), calls: [{ name: 'write_to_file', input: { path: path.join(project, 'cart.js'), content: 'export {}\n' }, result: 'EXT_RESULT_TEXT' }] }
    ]
  });
  fs.writeFileSync(path.join(task, 'history.json'), JSON.stringify(history('Add a cart')));
  fs.writeFileSync(path.join(nightly, 'history.json'), JSON.stringify(history('Nightly prompt')));
  fs.writeFileSync(path.join(task, 'ui.json'), JSON.stringify({ items: [{ say: 'UI_TEXT' }] }));
  const defs = path.join(root, 'definitions');
  fs.mkdirSync(defs);
  fs.writeFileSync(path.join(defs, 'acme-agent.json'), JSON.stringify(base));
  // The same task folder name outside the app's data folders is never read
  const outside = path.join(home, 'User', 'globalStorage', 'acme.agent', 'tasks', 'task-outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'history.json'), JSON.stringify(history('Outside prompt')));

  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', definitionsDir: defs });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: bundle });
    assert.equal(state.application.adapterId, 'cursor-ide');
    const ext = state.sessions.filter((s) => s.recordSource && s.recordSource.definitionId === 'acme-agent');
    assert.deepEqual(ext.map((s) => s.externalSessionId).sort(), ['task-1700000000000', 'task-1700000099999']);
    for (const s of ext) {
      assert.equal(s.recordUnverified, true);
      assert.equal(s.startedAt, at(0));
    }
    const ops = state.operations.filter((o) => ext.some((s) => s.id === o.sessionId));
    assert.equal(ops.length, 2);
    assert.ok(ops.every((o) => o.confidence === 'INFERRED' && !WRITE_OPERATION_TYPES.has(o.operationType)));
    assert.ok(ops.every((o) => o.targetPath === path.join(project, 'cart.js')));
    // Nothing more is read: no project folder, and nothing of the conversation is kept
    assert.deepEqual(state.workspaces, []);
    assert.ok(!state.artifacts.some((a) => a.canonicalPath.startsWith(project)));
    const kept = JSON.stringify(state);
    for (const text of ['Add a cart', 'Nightly prompt', 'Outside prompt', 'EXT_REPLY_TEXT', 'EXT_RESULT_TEXT', 'UI_TEXT']) assert.ok(!kept.includes(text), text);
    assert.ok(!state.sessions.some((s) => s.externalSessionId === 'task-outside'));
    // The first prompt, for display
    const first = ext.find((s) => s.externalSessionId === 'task-1700000000000');
    assert.equal(service.readPromptOf(first).text, 'Add a cart');

    // Files found that give no session: the format may have changed
    const health = state.scan.definitionHealth;
    assert.deepEqual(
      health.map((h) => [h.definitionId, h.record, h.files, h.sessions, h.stale]),
      [
        ['acme-agent', 0, 2, 2, false],
        ['acme-agent', 1, 1, 0, true]
      ]
    );
  } finally {
    service.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Records built from each application's own source, as its definition reads them
function recordsOf(definitionId, file, withText = true) {
  const def = loadAppDefinitions().definitions.find((d) => d.id === definitionId);
  assert.ok(def, definitionId);
  const spec = def.records.find((r) => r.fileName.test(path.basename(file)));
  assert.ok(spec, `${definitionId} reads ${path.basename(file)}`);
  return { spec, records: [...readRecordFile(file, { definition: spec }, { withText })] };
}

function sample(rel, body) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-def-')));
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return { root, file };
}

test('Shipped definitions: Jan (janhq/jan, ThreadMessage with tool_call content items)', () => {
  const thread = '01JFAKE0000000000000000000';
  const lines = [
    { id: 'm1', object: 'thread.message', thread_id: thread, role: 'user', content: [{ type: 'text', text: { value: 'Create notes/todo.md with three items', annotations: [] } }], status: 'ready', created_at: 1764583200000 },
    {
      id: 'm2',
      object: 'thread.message',
      thread_id: thread,
      role: 'assistant',
      content: [
        { type: 'reasoning', text: { value: 'JAN_THINKING', annotations: [] } },
        { type: 'tool_call', tool_call_id: 'call_1', tool_name: 'write', input: { path: '/Users/sample/demo/notes/todo.md', content: '- a\n- b\n- c\n' }, output: 'JAN_TOOL_RESULT' },
        { type: 'text', text: { value: 'JAN_REPLY', annotations: [] } }
      ],
      status: 'ready',
      created_at: 1764583204512
    }
  ];
  const { root, file } = sample(`Library/Application Support/Jan/data/threads/${thread}/messages.jsonl`, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  try {
    const { records } = recordsOf('jan', file);
    assert.equal(records.length, 2);
    assert.deepEqual(records.map((r) => r.sessionId), [thread, thread]);
    assert.equal(records[0].message.content, 'Create notes/todo.md with three items');
    assert.equal(records[0].timestamp, new Date(1764583200000).toISOString());
    const calls = records[1].message.content;
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'Write');
    assert.equal(calls[0].input.file_path, '/Users/sample/demo/notes/todo.md');
    const shown = JSON.stringify(records);
    for (const text of ['JAN_THINKING', 'JAN_TOOL_RESULT', 'JAN_REPLY']) assert.ok(!shown.includes(text), text);
    // The scan keeps no text at all
    const scan = JSON.stringify(recordsOf('jan', file, false).records);
    assert.ok(!scan.includes('three items'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Shipped definitions: Windsurf and LM Studio conversations are never opened', () => {
  for (const [id, rel] of [
    ['windsurf-cascade', '.codeium/windsurf/cascade/0d6f4c2e-9b1a-4e7d-8c35-5a2b1f0e9d47.pb'],
    ['lmstudio', '.lmstudio/conversations/1764583200000.conversation.json']
  ]) {
    const def = loadAppDefinitions().definitions.find((d) => d.id === id);
    const spec = def.records[0];
    assert.equal(spec.container, 'opaque');
    assert.ok(spec.fileName.test(path.basename(rel)), rel);
    assert.ok(spec.folders.some((f) => rel.startsWith(f.join('/') + '/')), rel);
    // A file that is never opened gives no records
    const { root, file } = sample(rel, 'NOT_READ');
    try {
      assert.deepEqual(recordsOf(id, file).records, []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('Shipped definitions: GitHub Copilot CLI (session event schema of @github/copilot)', () => {
  const sid = '7c9e6679-7425-40de-944b-e07fc1f9fake';
  const ev = (n, type, data, extra = {}) => ({ id: `e${n}`, timestamp: `2026-12-11T09:00:0${n}.000Z`, parentId: n ? `e${n - 1}` : null, type, data, ...extra });
  const lines = [
    ev(0, 'session.start', { sessionId: sid, startTime: '2026-12-11T09:00:00.000Z', context: { cwd: '/Users/alex/code/demo' } }),
    ev(1, 'user.message', { content: 'Create hello.txt that says hi', transformedContent: 'COPILOT_WRAPPED_TEXT' }),
    ev(2, 'assistant.message', { messageId: 'm1', model: 'fake-model-1', content: 'COPILOT_REPLY', reasoningText: 'COPILOT_THINKING', toolRequests: [{ toolCallId: 'c1', name: 'create', arguments: { path: '/Users/alex/code/demo/hello.txt', file_text: 'hi\n' } }] }),
    ev(3, 'tool.execution_complete', { toolCallId: 'c1', success: true, result: { content: 'COPILOT_TOOL_RESULT' } }),
    // Not the person's: an automatic follow-up, an injected message, a subagent's
    ev(4, 'user.message', { content: 'AUTOPILOT_TEXT', isAutopilotContinuation: true }),
    ev(5, 'user.message', { content: 'INJECTED_TEXT', source: 'skill-pdf' }),
    ev(6, 'user.message', { content: 'SUBAGENT_TEXT' }, { agentId: 'sub-1' }),
    ev(7, 'assistant.message', { messageId: 'm2', content: 'COPILOT_REPLY', toolRequests: [{ toolCallId: 'c2', name: 'bash', arguments: { command: 'ls' } }] }, { agentId: 'sub-1' })
  ];
  const { root, file } = sample(`.copilot/session-state/${sid}/events.jsonl`, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  try {
    const { records } = recordsOf('copilot-cli', file);
    assert.deepEqual(records.map((r) => r.type), ['user', 'assistant']);
    assert.ok(records.every((r) => r.sessionId === sid));
    assert.equal(records[0].message.content, 'Create hello.txt that says hi');
    assert.equal(records[1].message.content[0].name, 'Write');
    assert.equal(records[1].message.content[0].input.file_path, '/Users/alex/code/demo/hello.txt');
    const shown = JSON.stringify(records);
    for (const text of ['COPILOT_WRAPPED_TEXT', 'COPILOT_REPLY', 'COPILOT_THINKING', 'COPILOT_TOOL_RESULT', 'AUTOPILOT_TEXT', 'INJECTED_TEXT', 'SUBAGENT_TEXT']) assert.ok(!shown.includes(text), text);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Shipped definitions: Qwen Code, current and older records (QwenLM/qwen-code)', () => {
  const sid = '3f2b8c1e-0000-4000-8000-00000000fa4e';
  const base = (n, type, extra) => ({ uuid: `u${n}`, parentUuid: n ? `u${n - 1}` : null, sessionId: sid, timestamp: `2026-12-11T09:00:0${n}.000Z`, type, cwd: '/Users/alex/code/demo', ...extra });
  const lines = [
    base(0, 'user', { provenance: 'real_user', message: { role: 'user', parts: [{ text: 'EXPANDED_FILE_TEXT' }] }, systemPayload: { displayText: 'Create hello.txt that says hi', hookContext: 'HOOK_TEXT' } }),
    base(1, 'assistant', {
      provenance: 'assistant_output',
      model: 'fake-model-1',
      message: { role: 'model', parts: [{ text: 'QWEN_THINKING', thought: true }, { functionCall: { id: 'c1', name: 'write_file', args: { file_path: '/Users/alex/code/demo/hello.txt', content: 'hi\n' } } }] },
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 20, cachedContentTokenCount: 100 }
    }),
    base(2, 'tool_result', { provenance: 'tool_result', message: { role: 'user', parts: [{ functionResponse: { id: 'c1', response: { output: 'QWEN_TOOL_RESULT' } } }] }, toolCallResult: { callId: 'c1', status: 'success' } }),
    base(3, 'assistant', { provenance: 'assistant_output', message: { role: 'model', parts: [{ text: 'QWEN_REPLY' }] } }),
    // Not the person's prompts
    base(4, 'user', { subtype: 'agent_message', message: { role: 'user', parts: [{ text: 'AGENT_MESSAGE_TEXT' }] } }),
    base(5, 'user', { provenance: 'mod_prompt', message: { role: 'user', parts: [{ text: 'MOD_TEXT' }] } }),
    // An older record with no provenance is the person's
    base(6, 'user', { message: { role: 'user', parts: [{ text: 'Now add a README' }] } })
  ];
  const cur = sample(`.qwen/projects/-Users-alex-code-demo/chats/${sid}.jsonl`, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const old = sample(
    '.qwen/tmp/0123abcd/chats/session-2025-08-01T10-00-3f2b8c1e.json',
    JSON.stringify({
      sessionId: 'old-qwen-1',
      startTime: '2025-08-01T10:00:00.000Z',
      messages: [
        { id: 'a', timestamp: '2025-08-01T10:00:00.000Z', type: 'user', content: 'Explain the project' },
        { id: 'b', timestamp: '2025-08-01T10:00:05.000Z', type: 'qwen', content: 'QWEN_OLD_REPLY', toolCalls: [{ id: 't', name: 'read_file', args: { absolute_path: '/Users/alex/code/demo/README.md' }, result: 'QWEN_OLD_RESULT', status: 'success' }] }
      ]
    })
  );
  try {
    const { records } = recordsOf('qwen-code', cur.file);
    assert.deepEqual(records.map((r) => r.type), ['user', 'assistant', 'user']);
    assert.equal(records[0].message.content, 'Create hello.txt that says hi');
    assert.equal(records[0].cwd, '/Users/alex/code/demo');
    assert.equal(records[1].message.content[0].name, 'Write');
    assert.deepEqual(records[1].message.usage, { input_tokens: 20, output_tokens: 20, cache_read_input_tokens: 100 });
    assert.equal(records[2].message.content, 'Now add a README');
    const shown = JSON.stringify(records);
    for (const text of ['EXPANDED_FILE_TEXT', 'HOOK_TEXT', 'QWEN_THINKING', 'QWEN_TOOL_RESULT', 'QWEN_REPLY', 'AGENT_MESSAGE_TEXT', 'MOD_TEXT']) assert.ok(!shown.includes(text), text);

    const older = recordsOf('qwen-code', old.file).records;
    assert.deepEqual(older.map((r) => r.type), ['user', 'assistant']);
    assert.equal(older[0].sessionId, 'old-qwen-1');
    assert.equal(older[1].message.content[0].name, 'Read');
    assert.ok(!JSON.stringify(older).includes('QWEN_OLD'));
  } finally {
    fs.rmSync(cur.root, { recursive: true, force: true });
    fs.rmSync(old.root, { recursive: true, force: true });
  }
});
