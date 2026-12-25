import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexCallEnd } from '../src/provenance/codex-rollout.js';
import { readTurns } from '../src/insights/prompt-flow.js';
import { codexShellPatch } from '../src/provenance/shell-outputs.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';

/*
 * How a call of Codex ended, from what it writes above the output, and what a patch did. A try
 * that changed nothing must not be told as a change, nor a failed test as one without an error.
 */
test('how a Codex call ended', () => {
  const ends = {
    failed: [
      '{"output":"x","metadata":{"exit_code":1,"duration_seconds":0.1}}',
      'Exit code: 1\nWall time: 0.4 seconds\nOutput:\nx',
      'Exit code: 124\nWall time: 10 seconds\nTotal output lines: 900\nOutput:\nx',
      'Chunk ID: a1b2\nWall time: 0.2 seconds\nProcess exited with code 2\nOriginal token count: 4\nOutput:\nx',
      'apply_patch verification failed: Failed to find expected lines in /w/a.js:\nconst a',
      'patch rejected: writing outside of the project; rejected by user approval settings',
      'exec_command failed: CreateProcess', 'aborted by user after 3.1s', 'failed to parse function arguments: expected value',
      { content: 'x', success: false },
      [{ type: 'input_text', text: 'Exit code: 1\nWall time: 0 seconds\nOutput:\n' }]
    ],
    running: ['Chunk ID: a1b2\nWall time: 10.0 seconds\nProcess running with session ID 71\nOutput:\n'],
    ok: [
      '{"output":"x","metadata":{"exit_code":0}}',
      'Exit code: 0\nWall time: 0.4 seconds\nOutput:\nProcess exited with code 1',
      // What a command printed says nothing of how it ended
      'Wall time: 0.1 seconds\nProcess exited with code 0\nOutput:\n{"exit_code": 1, "success": false}'
    ],
    null: [
      '{"success2": 1}', 'const a = 1;\nExit code: 1', '{"name":"demo","exit_codes":[1]', 'Success. Updated the following files:\nM a.js', '', null, undefined, 7
    ]
  };
  for (const [end, list] of Object.entries(ends)) for (const o of list) assert.equal(String(codexCallEnd(o)), end, JSON.stringify(o));
});

test('a Codex patch that did not go through is no change, and a moved file is known by its new name', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-codex-ends-'));
  try {
    const cwd = path.join(root, 'demo');
    let n = 0;
    const add = (type, payload) => ({ timestamp: new Date(Date.parse('2026-11-10T09:00:00Z') + ++n * 1000).toISOString(), type, payload });
    const call = (id, body, output) => [add('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: id, input: `*** Begin Patch\n${body}\n*** End Patch` }), add('response_item', { type: 'custom_tool_call_output', call_id: id, output })];
    const run = (id, output) => [add('response_item', { type: 'function_call', name: 'shell_command', call_id: id, arguments: JSON.stringify({ command: 'npm test', workdir: cwd }) }), add('response_item', { type: 'function_call_output', call_id: id, output })];
    const ok = 'Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\n';
    const file = path.join(root, 'rollout-2026-11-10T09-00-00-3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607.jsonl');
    fs.writeFileSync(file, [
      add('session_meta', { id: '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607', cwd }),
      add('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Rename the list' }] }),
      ...call('a', '*** Update File: list.js\n@@\n-old\n+new', 'apply_patch verification failed: Failed to find expected lines'),
      ...call('b', '*** Update File: list.js\n*** Move to: items.js\n@@\n-one\n+two\n+three\n*** Add File: more.js\n+x', ok),
      ...run('c', 'Exit code: 1\nWall time: 2 seconds\nOutput:\nx'),
      ...run('d', 'Chunk ID: 1\nWall time: 10 seconds\nProcess running with session ID 4\nOutput:\n'),
      ...run('e', 'Exit code: 0\nWall time: 2 seconds\nOutput:\nx')
    ].map((x) => JSON.stringify(x)).join('\n') + '\n');
    const got = readTurns(file, { withLinks: true, textOf: () => true });
    assert.deepEqual(got.links.map((l) => [path.relative(cwd, l.path), l.kind, l.lines]), [['items.js', 'changed', 2], ['more.js', 'changed', 1]]);
    assert.deepEqual(got.calls.map((c) => [c.kind, c.failed, c.untold]), [['change', true, []], ['change', false, []], ['command', true, []], ['command', false, ['test']], ['command', false, []]]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a patch Codex applied through the shell is read as the patch it is', () => {
  const patch = '*** Begin Patch\n*** Add File: a.js\n+x\n*** End Patch';
  const of = (command, extra = {}) => codexShellPatch({}, { command, ...extra });
  assert.deepEqual(of(['apply_patch', patch], { workdir: '/w' }), { patch, workdir: '/w' });
  assert.deepEqual(of(['bash', '-lc', `apply_patch <<'EOF'\n${patch}\nEOF\n`]), { patch, workdir: null });
  assert.equal(of(['bash', '-lc', `cd app && apply_patch <<'EOF'\n${patch}\nEOF`], { workdir: '/w' }).workdir, path.join('/w', 'app'));
  for (const command of [
    ['bash', '-lc', `apply_patch <<'EOF'\n${patch}\nEOF\nnpm test`],
    ['bash', '-lc', `cat > p.txt <<'EOF'\n${patch}\nEOF`],
    ['bash', '-lc', `cd $DIR && apply_patch <<'EOF'\n${patch}\nEOF`],
    ['apply_patch', '--help'], 'npm test', null
  ]) assert.equal(of(command), null, JSON.stringify(command));
});

test('the scan does not call a write that did not happen a write', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-no-write-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'demo');
  const put = (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  const names = ['done.js', 'failed.js', 'refused.js', 'moved.js', 'shown.js', 'shell.js', 'both.js'];
  for (const n of names) put(path.join(project, n), 'x');
  let n = 0;
  const time = () => new Date(Date.parse('2026-11-12T09:00:00Z') + ++n * 1000).toISOString();
  // Claude Code
  const sid = '2b7e4c1d-9a3f-4e58-8c60-1d2e3f4a5b6c';
  const claude = (role, content) => ({ type: role, sessionId: sid, cwd: project, timestamp: time(), message: { role, content } });
  const tool = (id, name, file, error) => [
    claude('assistant', [{ type: 'tool_use', id, name, input: { file_path: path.join(project, file), content: 'x', old_string: 'a', new_string: 'b' } }]),
    claude('user', [{ type: 'tool_result', tool_use_id: id, content: 'x', ...(error ? { is_error: true } : {}) }])
  ];
  put(path.join(home, '.claude', 'projects', '-demo', `${sid}.jsonl`), [
    claude('user', 'Start'), ...tool('t1', 'Write', 'done.js', false), ...tool('t2', 'Edit', 'failed.js', true), ...tool('t3', 'Write', 'refused.js', true),
    ...tool('t4', 'Edit', 'both.js', true), ...tool('t5', 'Edit', 'both.js', false)
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  // Codex
  const cid = '4c8f5d2e-0b4a-4f69-9d71-2e3f4a5b6c7d';
  const codex = (type, payload) => ({ timestamp: time(), type, payload });
  const call = (id, name, args, output) => [
    codex('response_item', name === 'apply_patch' ? { type: 'custom_tool_call', name, call_id: id, input: args } : { type: 'function_call', name, call_id: id, arguments: JSON.stringify(args) }),
    codex('response_item', { type: name === 'apply_patch' ? 'custom_tool_call_output' : 'function_call_output', call_id: id, output })
  ];
  const update = (file) => `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch`;
  put(path.join(home, '.codex', 'sessions', '2026', '11', '12', `rollout-2026-11-12T09-00-00-${cid}.jsonl`), [
    codex('session_meta', { id: cid, cwd: home }), codex('turn_context', { cwd: project }),
    ...call('c1', 'apply_patch', update('done.js'), 'Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess.'),
    ...call('c2', 'apply_patch', update('failed.js'), 'apply_patch verification failed: Failed to find expected lines'),
    ...call('c3', 'shell', { command: ['bash', '-lc', `apply_patch <<'EOF'\n${update('shell.js')}\nEOF`], workdir: project }, '{"output":"","metadata":{"exit_code":0}}'),
    ...call('c4', 'shell', { command: ['bash', '-lc', `cat <<'EOF'\n${update('shown.js')}\nEOF`], workdir: project }, '{"output":"","metadata":{"exit_code":0}}'),
    ...call('c5', 'shell', { command: ['apply_patch', update('refused.js')], workdir: project }, '{"output":"x","metadata":{"exit_code":1}}')
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  try {
    for (const [app, written, tried] of [['claude', ['both.js', 'done.js'], ['both.js', 'failed.js', 'refused.js']], ['codex', ['done.js', 'shell.js'], ['failed.js', 'refused.js']]]) {
      const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, `${app}.sqlite`) });
      try {
        const state = await service.scanAndAnalyze({ bundlePath: `atlas-known:${app}`, scanScope: { projectFolders: true } });
        const named = (types) => [...new Set(state.operations.filter((o) => o.targetPath && types.includes(o.operationType)).map((o) => path.relative(project, o.targetPath)))].sort();
        assert.deepEqual(named(['WRITE', 'EDIT', 'PATCH']), written, app);
        assert.deepEqual(named(['TOOL_CALL']), tried, app);
        for (const file of ['failed.js', 'refused.js', 'shown.js']) {
          const art = state.artifacts.find((a) => a.canonicalPath === path.join(project, file));
          assert.notEqual(art.provenanceConfidence, 'VERIFIED', `${app} ${file}`);
        }
      } finally {
        service.sqliteStore.close();
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('how a long command of Codex ended is told by the call that waited for it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-codex-waits-'));
  try {
    let n = 0;
    const add = (type, payload) => ({ timestamp: new Date(Date.parse('2026-11-10T09:00:00Z') + ++n * 1000).toISOString(), type, payload });
    const call = (id, name, args, output) => [add('response_item', { type: 'function_call', name, call_id: id, arguments: JSON.stringify(args) }), add('response_item', { type: 'function_call_output', call_id: id, output })];
    const still = (k) => `Chunk ID: 1\nWall time: 10 seconds\nProcess running with session ID ${k}\nOutput:\n`;
    const ended = (code) => `Chunk ID: 2\nWall time: 4 seconds\nProcess exited with code ${code}\nOutput:\nx`;
    const sid = '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f608';
    const file = path.join(root, `rollout-2026-11-10T09-00-00-${sid}.jsonl`);
    fs.writeFileSync(file, [
      add('session_meta', { id: sid, cwd: root }), add('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Test it' }] }),
      ...call('a', 'exec_command', { cmd: 'npm test' }, still(4)), ...call('b', 'write_stdin', { session_id: 4, chars: '' }, still(4)), ...call('c', 'write_stdin', { session_id: 4, chars: '' }, ended(1)),
      ...call('d', 'exec_command', { cmd: 'npm run build' }, still(5)), ...call('e', 'write_stdin', { session_id: 5, chars: '' }, ended(0)),
      ...call('f', 'exec_command', { cmd: 'npm test' }, still(6))
    ].map((x) => JSON.stringify(x)).join('\n') + '\n');
    const got = readTurns(file, { withLinks: true });
    assert.deepEqual(got.calls.filter((c) => c.kind === 'command' && c.labels.length).map((c) => [c.labels, c.failed, c.untold]), [[['test'], true, []], [['build'], false, []], [['test'], false, ['test']]]);
    assert.ok(got.calls.filter((c) => !c.labels?.length).every((c) => !c.failed), 'waiting is no failed call');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
