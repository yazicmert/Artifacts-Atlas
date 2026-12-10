import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sniffRecordShape, readRecordFile, genericToolCall } from '../src/adapters/record-formats.js';
import { validateDefinition, loadAppDefinitions, definitionsForProfile } from '../src/adapters/app-definitions.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { WRITE_OPERATION_TYPES } from '../src/models/entities.js';

const at = (min) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Record shapes: Claude-like, Cursor-like and chat records are recognised; anything else is not', () => {
  const dir = tmp('atlas-shapes-');
  try {
    const write = (name, body) => {
      fs.writeFileSync(path.join(dir, name), body);
      return path.join(dir, name);
    };
    const claude = write('a.jsonl', jsonl([
      { type: 'user', timestamp: at(0), message: { role: 'user', content: 'PROMPT_ONE' } },
      { type: 'assistant', timestamp: at(1), message: { role: 'assistant', content: [{ type: 'text', text: 'AI_TEXT' }, { type: 'tool_use', name: 'write_file', input: { file_path: '/p/a.md', content: '# A\n' } }] } }
    ]));
    const cursor = write('b.jsonl', jsonl([
      { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nPROMPT_TWO\n</user_query>' }] } },
      { role: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { path: '/p/b.md' } }] } }
    ]));
    const chat = write('c.jsonl', jsonl([
      { role: 'system', content: 'SYSTEM_TEXT' },
      { role: 'user', content: 'PROMPT_THREE', timestamp: at(2) },
      { role: 'assistant', content: 'AI_TEXT', tool_calls: [{ id: 't1', type: 'function', function: { name: 'create_file', arguments: JSON.stringify({ path: '/p/c.py', contents: 'x = 1\n' }) } }] },
      { role: 'tool', tool_call_id: 't1', content: 'TOOL_RESULT' }
    ]));
    const chatJson = write('d.json', JSON.stringify({ messages: [{ role: 'user', content: 'PROMPT_FOUR' }, { role: 'assistant', content: 'AI_TEXT' }] }));
    const codex = write('rollout.jsonl', jsonl([{ type: 'session_meta', payload: {} }, { type: 'response_item', payload: { type: 'message', role: 'user', content: [] } }]));
    const settings = write('settings.json', JSON.stringify({ theme: 'dark', role: 'admin' }));
    const oneLine = write('e.jsonl', jsonl([{ role: 'user', content: 'alone' }]));
    const noUser = write('f.jsonl', jsonl([{ role: 'assistant', content: 'a' }, { role: 'assistant', content: 'b' }]));

    assert.deepEqual(sniffRecordShape(claude), { shape: 'claude', container: 'jsonl' });
    assert.deepEqual(sniffRecordShape(cursor), { shape: 'cursor', container: 'jsonl' });
    assert.deepEqual(sniffRecordShape(chat), { shape: 'chat', container: 'jsonl' });
    assert.deepEqual(sniffRecordShape(chatJson), { shape: 'chat', container: 'json' });
    for (const p of [codex, settings, oneLine, noUser]) assert.equal(sniffRecordShape(p), null, path.basename(p));

    // Links are not followed
    const link = path.join(dir, 'link.jsonl');
    try {
      fs.symlinkSync(claude, link);
      assert.equal(sniffRecordShape(link), null);
    } catch {
      // Links unsupported here
    }

    // With text: the user's text and known tool calls; never the AI's text, a system text or results
    const withText = [...readRecordFile(chat, sniffRecordShape(chat))];
    assert.equal(withText[0].message.content, 'PROMPT_THREE');
    assert.equal(withText[1].message.content[0].name, 'Write');
    assert.equal(withText[1].message.content[0].input.file_path, '/p/c.py');
    const all = JSON.stringify([claude, cursor, chat, chatJson].flatMap((p) => [...readRecordFile(p, sniffRecordShape(p))]));
    for (const secret of ['AI_TEXT', 'SYSTEM_TEXT', 'TOOL_RESULT']) assert.ok(!all.includes(secret), secret);
    assert.ok(all.includes('PROMPT_TWO') && all.includes('PROMPT_FOUR'));

    // For the scan: structure only, no text of any kind
    const structure = JSON.stringify([claude, cursor, chat, chatJson].flatMap((p) => [...readRecordFile(p, sniffRecordShape(p), { withText: false })]));
    for (const secret of ['PROMPT', 'AI_TEXT', '# A', 'x = 1']) assert.ok(!structure.includes(secret), secret);
    assert.ok(structure.includes('/p/a.md') && structure.includes('/p/c.py'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Tool calls are mapped by known names only', () => {
  assert.deepEqual(genericToolCall('write_to_file', { path: '/a', content: 'x' }), { name: 'Write', input: { file_path: '/a', content: 'x' } });
  assert.deepEqual(genericToolCall('str_replace_editor', { path: '/a', new_str: 'y' }), { name: 'Edit', input: { file_path: '/a', new_string: 'y' } });
  assert.deepEqual(genericToolCall('view_file', { absolute_path: '/a' }), { name: 'Read', input: { file_path: '/a' } });
  assert.deepEqual(genericToolCall('execute_command', { command: 'ls', cwd: '/w' }), { name: 'Bash', input: { command: 'ls', workdir: '/w' } });
  // Unknown names keep their name and lose their arguments
  assert.deepEqual(genericToolCall('web_search', { query: 'SECRET' }), { name: 'web_search', input: {} });
  // A definition's own names replace the defaults
  assert.equal(genericToolCall('write_file', { file: '/a' }, { tools: { write: ['put'], edit: [], read: [], shell: [] } }).name, 'write_file');
  assert.equal(genericToolCall('put', { file: '/a' }, { tools: { write: ['put'], edit: [], read: [], shell: [] } }).name, 'Write');
});

test('Definitions: the shipped ones validate; a bad one is refused with the reason', () => {
  const { definitions, rejected } = loadAppDefinitions();
  assert.deepEqual(rejected, []);
  const gemini = definitions.find((d) => d.id === 'gemini-cli');
  assert.ok(gemini);
  assert.equal(gemini.checked, false);
  assert.deepEqual(definitionsForProfile('gemini').map((d) => d.id), ['gemini-cli']);
  assert.deepEqual(definitionsForProfile('nothing'), []);

  const good = JSON.parse(fs.readFileSync(new URL('../src/adapters/definitions/gemini-cli.json', import.meta.url), 'utf8'));
  const bad = (change) => {
    const copy = structuredClone(good);
    change(copy);
    return () => validateDefinition(copy);
  };
  assert.throws(bad((d) => (d.records[0].folder = '../outside')), /folder/);
  assert.throws(bad((d) => (d.records[0].folder = '/etc')), /folder/);
  assert.throws(bad((d) => (d.records[0].folder = 'C:/Users')), /folder/);
  assert.throws(bad((d) => (d.records[0].fileName = '(')), /fileName/);
  assert.throws(bad((d) => (d.records[0].fileName = '^(a+)+$')), /fileName/);
  assert.throws(bad((d) => (d.records[0].message.text = ['__proto__.x'])), /text/);
  assert.throws(bad((d) => (d.records[0].command = 'rm -rf /')), /unknown key/);
  assert.throws(bad((d) => (d.extra = true)), /unknown key/);
  assert.throws(bad((d) => (d.records[0].maxDepth = 50)), /maxDepth/);
  assert.throws(bad((d) => (d.schema = 2)), /schema/);

  const dir = tmp('atlas-defs-');
  try {
    fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify(good));
    fs.writeFileSync(path.join(dir, 'broken.json'), '{');
    const loaded = loadAppDefinitions(dir);
    assert.deepEqual(loaded.definitions.map((d) => d.id), ['gemini-cli']);
    assert.equal(loaded.rejected.length, 1);
    assert.equal(loaded.rejected[0].file, 'broken.json');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeGeminiHome() {
  const root = tmp('atlas-gemini-');
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'weather');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'forecast.py'), 'print(1)\n');
  fs.writeFileSync(path.join(project, 'src', 'untouched.py'), 'print(2)\n');
  const bundle = path.join(root, 'Applications', 'Antigravity.app');
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(bundle, 'Contents', 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleName</key><string>Antigravity</string><key>CFBundleIdentifier</key><string>com.google.antigravity</string></dict></plist>'
  );
  // A chat as Gemini CLI writes them, read by its definition
  const chats = path.join(home, '.gemini', 'tmp', '9f2c1ab0', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const chat = path.join(chats, 'session-2026-12-01T10-00-a1b2c3.json');
  fs.writeFileSync(
    chat,
    JSON.stringify({
      sessionId: 'gem-session-1',
      projectHash: '9f2c1ab0',
      startTime: at(0),
      lastUpdated: at(9),
      messages: [
        { id: 'm1', timestamp: at(0), type: 'user', content: 'Add a forecast script' },
        {
          id: 'm2',
          timestamp: at(1),
          type: 'gemini',
          content: 'GEMINI_REPLY_TEXT',
          toolCalls: [
            { id: 'c1', name: 'write_file', args: { file_path: path.join(project, 'src', 'forecast.py'), content: 'print(1)\n' }, result: 'TOOL_RESULT_TEXT', status: 'success' },
            { id: 'c2', name: 'replace', args: { file_path: path.join(project, 'src', 'untouched.py'), old_string: 'a', new_string: 'b' }, status: 'error' },
            { id: 'c3', name: 'run_shell_command', args: { command: 'python src/forecast.py', directory: project }, status: 'success' }
          ]
        },
        { id: 'm3', timestamp: at(5), type: 'user', content: 'That failed, try again' },
        { id: 'm4', timestamp: at(6), type: 'gemini', content: 'GEMINI_REPLY_TEXT', toolCalls: [{ id: 'c4', name: 'read_file', args: { absolute_path: path.join(project, 'README.md') }, status: 'success' }] }
      ]
    })
  );
  // A file of another kind in the same folders, recognised by its shape
  const history = path.join(home, '.gemini', 'history');
  fs.mkdirSync(history, { recursive: true });
  const shaped = path.join(history, 'chat-7.jsonl');
  fs.writeFileSync(
    shaped,
    jsonl([
      { role: 'user', content: 'Summarise the logs', timestamp: at(20) },
      { role: 'assistant', content: 'SHAPED_REPLY_TEXT', tool_calls: [{ id: 'x', function: { name: 'read_file', arguments: JSON.stringify({ path: path.join(project, 'logs.md') }) } }], timestamp: at(21) }
    ])
  );
  fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ theme: 'x' }));
  return { root, home, project, bundle, chat, shaped };
}

test('An application without an adapter: its records are read by definition and by shape, as inferred only', async () => {
  const env = makeGeminiHome();
  const service = new ArtifactAtlasService({ homeDir: env.home, platform: 'darwin' });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: env.bundle });
    assert.equal(state.application.adapterId, 'generic-macos-app');
    const sessions = state.sessions.slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    assert.equal(sessions.length, 2);
    const [gem, shaped] = sessions;
    assert.equal(gem.externalSessionId, 'gem-session-1');
    assert.equal(gem.recordUnverified, true);
    assert.deepEqual(gem.recordSource, { kind: 'definition', definitionId: 'gemini-cli', record: 0, checked: false });
    assert.equal(gem.startedAt, at(0));
    assert.deepEqual(shaped.recordSource, { kind: 'shape', shape: 'chat', container: 'jsonl' });

    // No project folders, no write operations, every link inferred: nothing more is read
    assert.deepEqual(state.workspaces, []);
    const ops = state.operations.filter((o) => o.sessionId === gem.id);
    assert.deepEqual(ops.map((o) => o.operationType), ['LIKELY_WRITE', 'LIKELY_EDIT', 'SHELL', 'READ']);
    assert.ok(state.operations.every((o) => o.confidence === 'INFERRED' && !WRITE_OPERATION_TYPES.has(o.operationType)));
    assert.ok(!state.artifacts.some((a) => a.canonicalPath.startsWith(fs.realpathSync(env.project))));

    // The records are the sessions' records: inferred, and never easy to remove
    for (const file of [env.chat, env.shaped]) {
      const art = state.artifacts.find((a) => a.canonicalPath === fs.realpathSync(file));
      assert.ok(art, file);
      assert.equal(art.provenanceConfidence, 'INFERRED');
      assert.ok(art.evidence.some((e) => e.ruleId === 'provenance.inferred.session_record'));
      assert.equal(art.artifactType, 'SESSION_HISTORY');
      assert.equal(art.cleanupClassification, 'HIGH');
    }
    // Nothing of the conversations is kept on the scan
    const kept = JSON.stringify(state);
    for (const text of ['Add a forecast script', 'GEMINI_REPLY_TEXT', 'TOOL_RESULT_TEXT', 'SHAPED_REPLY_TEXT', 'Summarise the logs']) assert.ok(!kept.includes(text), text);

    // The first prompt, for display
    assert.equal(service.readPromptOf(gem).text, 'Add a forecast script');
    assert.equal(service.readPromptOf(shaped).text, 'Summarise the logs');

    // Wrapped reads them like transcripts
    const w = await service.wrappedView();
    const flow = w.sessions.find((s) => s.sessionId === gem.id);
    assert.ok(flow);
    assert.equal(flow.numbers.promptCount, 2);
    assert.equal(flow.numbers.corrections, 1);
    assert.equal(flow.numbers.filesWritten, 2);
    assert.equal(flow.numbers.toolErrors, 1);
    assert.ok(w.sessions.find((s) => s.sessionId === shaped.id));
    const shown = JSON.stringify(w);
    for (const text of ['GEMINI_REPLY_TEXT', 'TOOL_RESULT_TEXT', 'SHAPED_REPLY_TEXT']) assert.ok(!shown.includes(text), text);
  } finally {
    service.close?.();
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});
