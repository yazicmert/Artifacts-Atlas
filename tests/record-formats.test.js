import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sniffRecordShape, readRecordFile, genericToolCall } from '../src/adapters/record-formats.js';
import { validateDefinition, loadAppDefinitions, definitionsForApplication } from '../src/adapters/app-definitions.js';
import { listKnownApplicationsWithData } from '../src/discovery/app-footprint.js';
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
  // Antigravity's editor runs the VS Code extensions too
  assert.deepEqual(definitionsForApplication({ name: 'Antigravity' }).map((d) => d.id), ['antigravity', 'cline', 'gemini-cli', 'kilo-code', 'roo-code']);
  assert.deepEqual(definitionsForApplication({ name: 'Nothing' }), []);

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
  assert.throws(bad((d) => (d.records[1].log = { messageId: ['id'] })), /log/);
  assert.throws(bad((d) => (d.records[0].log.messageId = [])), /messageId/);
  assert.throws(bad((d) => (d.records[0].log.run = 'x')), /unknown key/);
  assert.throws(bad((d) => (d.records[1].replacedBy = '../x')), /replacedBy/);
  assert.throws(bad((d) => (d.records[0].message.usage.input = ['constructor'])), /usage/);
  assert.throws(bad((d) => (d.records[0].message.usage.inputHoldsCacheRead = 'yes')), /inputHoldsCacheRead/);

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
  // A chat as Gemini CLI writes it (from its source): a log of lines, read by its definition
  const chats = path.join(home, '.gemini', 'tmp', 'weather', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const calls = [
    { id: 'c1', name: 'write_file', args: { file_path: path.join(project, 'src', 'forecast.py'), content: 'print(1)\n' }, result: 'TOOL_RESULT_TEXT', status: 'success', timestamp: at(1) },
    { id: 'c2', name: 'replace', args: { file_path: path.join(project, 'src', 'untouched.py'), old_string: 'a', new_string: 'b' }, status: 'error', timestamp: at(1) },
    { id: 'c3', name: 'run_shell_command', args: { command: 'python src/forecast.py', dir_path: project }, status: 'success', timestamp: at(1) }
  ];
  const chat = path.join(chats, 'session-2026-12-01T10-00-a1b2c3.jsonl');
  fs.writeFileSync(
    chat,
    jsonl([
      { sessionId: 'gem-session-1', projectHash: 'weather', startTime: at(0), lastUpdated: at(0), kind: 'main' },
      { id: 'm1', timestamp: at(0), type: 'user', content: [{ text: 'Add a forecast script @src/a.py' }], displayContent: [{ text: 'Add a forecast script' }] },
      { id: 'm2', timestamp: at(1), type: 'gemini', content: 'GEMINI_REPLY_TEXT', thoughts: [{ subject: 'THOUGHT_TEXT' }], toolCalls: calls.map((c) => ({ ...c, status: 'executing', result: undefined })) },
      // The same message written again when its calls finished and its tokens came: it replaces the first
      { id: 'm2', timestamp: at(1), type: 'gemini', content: 'GEMINI_REPLY_TEXT', model: 'gemini-2.5-pro', tokens: { input: 1200, output: 80, cached: 1000, thoughts: 20, tool: 0, total: 1300 }, toolCalls: calls },
      { $set: { lastUpdated: at(2) } },
      // Rewound: the user went back, so these never happened
      { id: 'm5', timestamp: at(3), type: 'user', content: 'REWOUND_PROMPT' },
      { id: 'm6', timestamp: at(3), type: 'gemini', content: 'GEMINI_REPLY_TEXT', toolCalls: [{ id: 'c6', name: 'write_file', args: { file_path: path.join(project, 'rewound.py'), content: 'x' }, status: 'success' }] },
      { $rewindTo: 'm5' },
      { id: 'm3', timestamp: at(5), type: 'user', content: 'That failed, try again' },
      { id: 'm7', timestamp: at(5), type: 'info', content: 'INFO_TEXT' },
      { id: 'm8', timestamp: at(5), type: 'user', content: 'REMOVED_PROMPT' },
      { $patch: { removeIds: ['m8'], updates: [{ id: 'm7', content: 'PATCHED_INFO_TEXT' }] } },
      { id: 'm4', timestamp: at(6), type: 'gemini', content: 'GEMINI_REPLY_TEXT', model: 'gemini-2.5-pro', toolCalls: [{ id: 'c4', name: 'read_file', args: { file_path: path.join(project, 'README.md') }, status: 'success' }] },
      { $patch: { id: 'm4', toolCalls: [{ id: 'c4', result: 'TOOL_RESULT_TEXT' }] } }
    ])
  );
  // The same chat before Gemini CLI moved it to the log beside it: not read twice
  const moved = path.join(chats, 'session-2026-12-01T10-00-a1b2c3.json');
  fs.writeFileSync(moved, JSON.stringify({ sessionId: 'gem-session-1', projectHash: 'weather', startTime: at(0), messages: [{ id: 'm1', timestamp: at(0), type: 'user', content: 'Add a forecast script' }] }));
  // An older chat that was never moved: read as a whole file
  const legacy = path.join(chats, 'session-2026-11-30T09-00-zz9.json');
  fs.writeFileSync(
    legacy,
    JSON.stringify({
      sessionId: 'gem-legacy',
      projectHash: 'weather',
      startTime: at(-60),
      messages: [
        { id: 'l1', timestamp: at(-60), type: 'user', content: 'Explain the project' },
        { id: 'l2', timestamp: at(-59), type: 'gemini', content: 'GEMINI_REPLY_TEXT', toolCalls: [{ id: 'k1', name: 'read_file', args: { absolute_path: path.join(project, 'README.md') }, status: 'success' }] }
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
  return { root, home, project, bundle, chat, moved, legacy, shaped };
}

test('An application without an adapter: its records are read by definition and by shape, as inferred only', async () => {
  const env = makeGeminiHome();
  const service = new ArtifactAtlasService({ homeDir: env.home, platform: 'darwin' });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: env.bundle });
    assert.equal(state.application.adapterId, 'generic-macos-app');
    const sessions = state.sessions.slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    assert.equal(sessions.length, 3);
    const [old, gem, shaped] = sessions;
    assert.equal(gem.externalSessionId, 'gem-session-1');
    assert.equal(gem.recordUnverified, true);
    assert.deepEqual(gem.recordSource, { kind: 'definition', definitionId: 'gemini-cli', record: 0, checked: false, user: false });
    assert.equal(gem.startedAt, at(0));
    assert.equal(gem.endedAt, at(6));
    assert.equal(old.externalSessionId, 'gem-legacy');
    assert.deepEqual(old.recordSource, { kind: 'definition', definitionId: 'gemini-cli', record: 1, checked: false, user: false });
    assert.deepEqual(shaped.recordSource, { kind: 'shape', shape: 'chat', container: 'jsonl' });
    assert.ok(!state.sessions.some((s) => s.sourcePath === fs.realpathSync(env.moved)));

    // No project folders, no write operations, every link inferred: nothing more is read
    assert.deepEqual(state.workspaces, []);
    const ops = state.operations.filter((o) => o.sessionId === gem.id);
    // Written again, rewound and patched lines are applied as Gemini CLI applies them
    // The edit ended with an error, so it is no edit
    assert.deepEqual(ops.map((o) => o.operationType), ['LIKELY_WRITE', 'TOOL_CALL', 'SHELL', 'READ']);
    assert.ok(!ops.some((o) => (o.targetPath || '').endsWith('rewound.py')));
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
    for (const text of ['Add a forecast script', 'GEMINI_REPLY_TEXT', 'TOOL_RESULT_TEXT', 'THOUGHT_TEXT', 'SHAPED_REPLY_TEXT', 'Summarise the logs', 'Explain the project']) assert.ok(!kept.includes(text), text);

    // The first prompt, for display
    assert.equal(service.readPromptOf(gem).text, 'Add a forecast script');
    assert.equal(service.readPromptOf(old).text, 'Explain the project');
    assert.equal(service.readPromptOf(shaped).text, 'Summarise the logs');

    // Wrapped reads them like transcripts
    const w = await service.wrappedView();
    const flow = w.sessions.find((s) => s.sessionId === gem.id);
    assert.ok(flow);
    assert.equal(flow.numbers.promptCount, 2);
    assert.equal(flow.numbers.corrections, 1);
    assert.equal(flow.numbers.filesWritten, 1, 'the edit that failed wrote nothing');
    assert.equal(flow.numbers.toolErrors, 1);
    // Token use counted once, cached input apart; the model by name
    assert.deepEqual(flow.numbers.tokens, { input: 200, output: 100, cacheRead: 1000, cacheWrite: 0 });
    assert.deepEqual(flow.numbers.models, { 'gemini-2.5-pro': 1 });
    assert.ok(w.sessions.find((s) => s.sessionId === shaped.id));
    const shown = JSON.stringify(w);
    for (const text of ['GEMINI_REPLY_TEXT', 'TOOL_RESULT_TEXT', 'THOUGHT_TEXT', 'SHAPED_REPLY_TEXT', 'REWOUND_PROMPT', 'REMOVED_PROMPT', 'INFO_TEXT']) assert.ok(!shown.includes(text), text);
  } finally {
    service.close?.();
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("The user's own definitions: read from Atlas's data folder, replace a shipped one by id, bad files left out with the reason", async () => {
  const root = tmp('atlas-user-defs-');
  const { createAtlasServer } = await import('../src/ui/server.js');
  const dataDir = path.join(root, 'data');
  const { server, sessionToken, shutdown } = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), platform: 'darwin', dataDir, simulateSystemOpen: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Atlas-Token': sessionToken, 'Content-Type': 'application/json' };
  try {
    let list = await (await fetch(`${url}/api/definitions`, { headers })).json();
    const byId = (id) => list.definitions.find((d) => d.id === id);
    // Every shipped definition is listed as shipped
    assert.ok(list.definitions.length >= 2 && list.definitions.every((d) => d.source === 'builtin'));
    assert.deepEqual(byId('antigravity').records.map((r) => r.container), ['reader', 'reader', 'opaque', 'opaque', 'opaque', 'opaque']);
    assert.deepEqual(byId('gemini-cli').records, [{ folder: '~/.gemini/tmp', folders: ['~/.gemini/tmp'], container: 'jsonl' }, { folder: '~/.gemini/tmp', folders: ['~/.gemini/tmp'], container: 'json' }]);

    // The folder is made on first use, with the format's description
    const opened = await (await fetch(`${url}/api/definitions/reveal`, { method: 'POST', headers, body: '{}' })).json();
    assert.equal(opened.folder, path.join(dataDir, 'definitions'));
    assert.ok(fs.readFileSync(path.join(opened.folder, 'README.md'), 'utf8').includes('# Session record definitions'));

    const gemini = JSON.parse(fs.readFileSync(new URL('../src/adapters/definitions/gemini-cli.json', import.meta.url), 'utf8'));
    fs.writeFileSync(path.join(opened.folder, 'gemini-fixed.json'), JSON.stringify({ ...gemini, checked: true, name: 'Gemini CLI (mine)' }));
    fs.writeFileSync(
      path.join(opened.folder, 'orbit.json'),
      JSON.stringify({ ...gemini, id: 'orbit-chat', name: 'Orbit Chat', apps: undefined, names: ['Orbit Chat'], bundleIds: ['com.example.orbit'], records: [{ ...gemini.records[0], folder: '.orbit/chats' }] })
    );
    fs.writeFileSync(path.join(opened.folder, 'outside.json'), JSON.stringify({ ...gemini, id: 'outside', records: [{ ...gemini.records[0], folder: '../../etc' }] }));
    fs.writeFileSync(path.join(opened.folder, 'big.json'), ' '.repeat(70 * 1024));
    fs.writeFileSync(path.join(opened.folder, 'notes.txt'), 'not read');

    list = await (await fetch(`${url}/api/definitions`, { headers })).json();
    assert.deepEqual([byId('antigravity'), byId('gemini-cli'), byId('orbit-chat')].map((d) => [d.id, d.source, d.name]), [['antigravity', 'builtin', 'Antigravity'], ['gemini-cli', 'user', 'Gemini CLI (mine)'], ['orbit-chat', 'user', 'Orbit Chat']]);
    assert.deepEqual(list.definitions.filter((d) => d.source === 'user').map((d) => d.id).sort(), ['gemini-cli', 'orbit-chat']);
    assert.deepEqual(list.replaced, ['gemini-cli']);
    assert.deepEqual(list.rejected.map((r) => r.file).sort(), ['big.json', 'outside.json']);
    assert.match(list.rejected.find((r) => r.file === 'outside.json').reason, /folder/);
  } finally {
    await shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A user's definition matches an app Atlas does not know, by name or bundle ID, and reads only inside its folders", async () => {
  const root = tmp('atlas-user-app-');
  const home = path.join(root, 'home');
  const defs = path.join(root, 'definitions');
  fs.mkdirSync(defs, { recursive: true });
  const bundle = path.join(root, 'Applications', 'Orbit Chat.app');
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(bundle, 'Contents', 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleName</key><string>Orbit Chat</string><key>CFBundleIdentifier</key><string>com.example.orbit.desktop</string></dict></plist>'
  );
  const chats = path.join(home, 'Library', 'Application Support', 'Orbit Chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(
    path.join(chats, 'c-1.jsonl'),
    jsonl([
      { sid: 'orbit-1', who: 'human', body: 'Rename the config loader', at: at(0) },
      { sid: 'orbit-1', who: 'bot', body: 'BOT_TEXT', at: at(1), calls: [{ tool: 'save', params: { target: '/w/loader.js', data: 'a\nb\n' } }] }
    ])
  );
  // The same kind of file outside the app's folders is not read
  fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Documents', 'c-2.jsonl'), fs.readFileSync(path.join(chats, 'c-1.jsonl')));
  const definition = (folder) => ({
    schema: 1,
    id: 'orbit-chat',
    name: 'Orbit Chat',
    bundleIds: ['com.example.orbit'],
    records: [
      {
        folder,
        fileName: '^c-[0-9]+\\.jsonl$',
        container: 'jsonl',
        session: { id: ['sid'] },
        message: { role: ['who'], user: ['human'], assistant: ['bot'], text: ['body'], time: ['at'], toolCalls: 'calls', toolName: ['tool'], toolArgs: ['params'] },
        tools: { write: ['save'] },
        args: { path: ['target'], content: ['data'] }
      }
    ]
  });
  fs.writeFileSync(path.join(defs, 'orbit.json'), JSON.stringify(definition('Library/Application Support/Orbit Chat/chats')));
  fs.writeFileSync(path.join(defs, 'orbit-docs.json'), JSON.stringify({ ...definition('Documents'), id: 'orbit-docs' }));
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', definitionsDir: defs });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: bundle });
    assert.equal(state.sessions.length, 1, 'only the file inside the app folder');
    const [session] = state.sessions;
    assert.equal(session.externalSessionId, 'orbit-1');
    assert.deepEqual(session.recordSource, { kind: 'definition', definitionId: 'orbit-chat', record: 0, checked: false, user: true });
    assert.deepEqual(state.operations.map((o) => [o.operationType, o.targetPath, o.confidence]), [['LIKELY_WRITE', path.resolve('/w/loader.js'), 'INFERRED']]);
    assert.equal(service.readPromptOf(session).text, 'Rename the config loader');
    assert.ok(!JSON.stringify(state).includes('BOT_TEXT'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('A file ID too large for a plain number is read exactly, so two files never look like one', async () => {
  const { physicalInodeKey } = await import('../src/platform/platform-services.js');
  const dir = tmp('atlas-inode-');
  try {
    const file = path.join(dir, 'a');
    fs.writeFileSync(file, 'x');
    const exact = fs.lstatSync(file, { bigint: true });
    // Above 2^53 neighbouring IDs round to the same number: the exact ID is read again
    assert.equal(physicalInodeKey({ dev: Number(exact.dev), ino: 2 ** 60 }, file), `${exact.dev}:${exact.ino}`);
    assert.equal(physicalInodeKey({ dev: 7, ino: 42 }, file), '7:42');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Antigravity: each conversation file is a session, never opened; its folders are linked by the ID in their path', async () => {
  const root = tmp('atlas-antigravity-');
  const home = path.join(root, 'home');
  const bundle = path.join(root, 'Applications', 'Antigravity.app');
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(bundle, 'Contents', 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleName</key><string>Antigravity</string><key>CFBundleIdentifier</key><string>com.google.antigravity</string></dict></plist>'
  );
  const A = '5f0c2a9e-1111-2222-3333-444455556666';
  const B = '7a1d3c5e-aaaa-bbbb-cccc-ddddeeeeffff';
  const C = '9e8d7c6b-1234-5678-9abc-def012345678';
  const g = (...p) => path.join(home, '.gemini', ...p);
  const write = (file, body, minutes) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    const t = new Date(Date.parse(at(minutes)));
    fs.utimesSync(file, t, t);
  };
  // Encrypted protobuf, as far as anyone knows: Atlas must never read it
  write(g('antigravity', 'conversations', `${A}.pb`), 'SECRET_CONVERSATION_BYTES', 10);
  write(g('antigravity', 'brain', A, 'task.md'), '# SECRET_PLAN_HEADING\n- [ ] step\n', 12);
  write(g('antigravity', 'annotations', `${A}.pbtxt`), 'note', 12);
  // The 2.x IDE's folder holds a copy of A and a conversation of its own
  write(g('antigravity-ide', 'conversations', `${A}.pb`), 'SECRET_CONVERSATION_BYTES', 30);
  write(g('antigravity-ide', 'conversations', `${B}.pb`), 'SECRET_CONVERSATION_BYTES', 40);
  // The CLI's conversation as a database, with its journal
  write(g('antigravity-cli', 'conversations', `${C}.db`), 'SQLite format 3\0', 50);
  write(g('antigravity-cli', 'conversations', `${C}.db-wal`), 'x', 50);
  write(g('antigravity', 'conversations', 'not-an-id.pb'), 'x', 5);

  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin' });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: bundle });
    assert.equal(state.application.adapterId, 'generic-macos-app');
    const sessions = state.sessions.slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    assert.deepEqual(sessions.map((s) => s.externalSessionId), [A, B, C]);
    const [a, b, c] = sessions;
    assert.deepEqual(a.recordSource, { kind: 'definition', definitionId: 'antigravity', record: 2, checked: false, user: false });
    assert.equal(b.recordSource.record, 3);
    assert.equal(c.recordSource.record, 4);
    // The copy of A in the IDE's folder is the same conversation: its dates widen A's
    assert.equal(a.sourcePath, fs.realpathSync(g('antigravity', 'conversations', `${A}.pb`)));
    assert.equal(a.endedAt, at(30));
    assert.equal(a.recordUnverified, true);
    assert.equal(state.operations.length, 0);
    assert.deepEqual(state.workspaces, []);

    const art = (...p) => state.artifacts.find((x) => x.canonicalPath === fs.realpathSync(g(...p)));
    const record = art('antigravity', 'conversations', `${A}.pb`);
    assert.ok(record.evidence.some((e) => e.ruleId === 'provenance.inferred.session_record'));
    for (const p of [['antigravity', 'conversations', `${A}.pb`], ['antigravity-ide', 'conversations', `${A}.pb`], ['antigravity', 'brain', A, 'task.md'], ['antigravity', 'annotations', `${A}.pbtxt`], ['antigravity-cli', 'conversations', `${C}.db-wal`]]) {
      const x = art(...p);
      assert.ok(x, p.join('/'));
      assert.equal(x.artifactType, 'SESSION_HISTORY', p.join('/'));
      assert.equal(x.cleanupClassification, 'HIGH', p.join('/'));
      assert.equal(x.provenanceConfidence, 'INFERRED', p.join('/'));
    }
    assert.deepEqual(art('antigravity', 'brain', A, 'task.md').sessionIds, [a.id]);
    assert.deepEqual(art('antigravity-ide', 'conversations', `${A}.pb`).sessionIds, [a.id]);

    // Nothing of a conversation is read, for the scan, the first prompt or Wrapped
    assert.ok(!JSON.stringify(state).includes('SECRET_'));
    assert.equal(service.readPromptOf(a)?.text ?? null, null);
    const w = await service.wrappedView();
    assert.ok(!JSON.stringify(w).includes('SECRET_'));
    // No prompt can be read, so Wrapped says what the dates and linked files say instead
    assert.equal(w.sessions.length, 0);
    const act = w.activity;
    assert.equal(act.sessionCount, 3);
    assert.equal(act.encodedOnly, 3);
    assert.equal(act.activeDays, 1);
    assert.equal(act.longestStreak.days, 1);
    assert.equal(act.weekdays.reduce((n, v) => n + v, 0), 3);
    assert.equal(act.hours.reduce((n, v) => n + v, 0), 3);
    assert.ok(act.files.count >= 5);
    assert.ok(act.files.kinds.every((k) => k.kind === 'SESSION_HISTORY'));
    assert.equal(act.conversations[0].label.startsWith('Conversation '), true);
    // A period without them has none; a project filter has none (they have no project)
    assert.equal((await service.wrappedView({ from: Date.parse(at(60)), to: Date.parse(at(90)) })).activity, null);
    assert.equal((await service.wrappedView({ projectPath: path.join(root, 'elsewhere') })).activity, null);
  } finally {
    service.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Antigravity: a conversation with a transcript gives its prompts, tools, skills and folder; the AI text is never taken', async () => {
  const root = tmp('atlas-antigravity-transcript-');
  const home = path.join(root, 'home');
  const bundle = path.join(root, 'Applications', 'Antigravity.app');
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(bundle, 'Contents', 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleName</key><string>Antigravity</string><key>CFBundleIdentifier</key><string>com.google.antigravity</string></dict></plist>'
  );
  const A = '5f0c2a9e-1111-2222-3333-444455556666';
  const B = '7a1d3c5e-aaaa-bbbb-cccc-ddddeeeeffff';
  const g = (...p) => path.join(home, '.gemini', ...p);
  const project = path.join(root, 'work', 'shop');
  const write = (file, body, minutes = 0) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    const t = new Date(Date.parse(at(minutes)));
    fs.utimesSync(file, t, t);
  };
  const logs = (folder, id, name) => g(folder, 'brain', id, '.system_generated', 'logs', name);
  const q = (v) => JSON.stringify(v);
  const steps = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: at(1), content: '<USER_REQUEST>\nadd a cart page\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nSECRET_METADATA open files\n</ADDITIONAL_METADATA>' },
    { step_index: 1, source: 'SYSTEM', type: 'CONVERSATION_HISTORY', status: 'DONE', created_at: at(1), content: 'SECRET_HISTORY' },
    // Written out of order: the steps are read by their index
    { step_index: 3, source: 'MODEL', type: 'RUN_COMMAND', status: 'ERROR', created_at: at(3), content: 'SECRET_OUTPUT' },
    {
      step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at(2), content: 'SECRET_REPLY', thinking: 'SECRET_THINKING', model: 'gemini-test',
      // Some versions write each string argument as JSON inside the string
      tool_calls: [{ name: 'run_command', args: { CommandLine: q('npm test --secret=SECRET_COMMAND'), Cwd: q(project) } }]
    },
    {
      step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at(4), content: 'SECRET_REPLY',
      tool_calls: [
        { name: 'view_file', args: { AbsolutePath: g('config', 'skills', 'cart-style', 'SKILL.md') } },
        { name: 'write_to_file', args: { TargetFile: path.join(project, 'cart.ts'), CodeContent: 'const a = 1;\nconst b = 2;\n', Description: 'SECRET_ARGUMENT' } },
        { name: 'multi_replace_file_content', args: { TargetFile: path.join(project, 'cart.ts'), ReplacementChunks: [{ ReplacementContent: 'x' }, { ReplacementContent: 'y' }] } }
      ]
    },
    { step_index: 5, source: 'SYSTEM', type: 'USER_INPUT', status: 'DONE', created_at: at(5), content: 'SECRET_NOT_TYPED' },
    { step_index: 6, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: at(6), content: '<USER_REQUEST>that is wrong, fix the total</USER_REQUEST>' }
  ];
  const body = steps.map((s) => JSON.stringify(s)).join('\n');
  write(logs('antigravity', A, 'transcript_full.jsonl'), body, 7);
  // The short one, and an older copy in the backup folder: the same conversation, read once
  write(logs('antigravity', A, 'transcript.jsonl'), body, 7);
  write(logs('antigravity-backup', A, 'transcript_full.jsonl'), JSON.stringify(steps[0]), 3);
  write(g('antigravity', 'conversations', `${A}.pb`), 'SECRET_CONVERSATION_BYTES', 900);
  write(g('antigravity-backup', 'conversations', `${A}.pb`), 'SECRET_CONVERSATION_BYTES', 900);
  // One without a transcript, and a folder that is not a conversation's
  write(g('antigravity', 'conversations', `${B}.pb`), 'SECRET_CONVERSATION_BYTES', 40);
  write(logs('antigravity', 'not-an-id', 'transcript.jsonl'), body, 7);
  write(g('config', 'skills', 'cart-style', 'SKILL.md'), '---\nname: cart-style\n---\n');
  write(g('config', 'skills', 'never-used', 'SKILL.md'), '---\nname: never-used\n---\n');
  write(path.join(project, 'cart.ts'), 'const a = 1;\n', 5);

  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin' });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: bundle });
    assert.deepEqual(state.sessions.map((s) => s.externalSessionId).sort(), [A, B]);
    const a = state.sessions.find((s) => s.externalSessionId === A);
    assert.equal(a.sourcePath, fs.realpathSync(logs('antigravity', A, 'transcript_full.jsonl')));
    // Its own times, not the dates of the encoded file beside it
    assert.deepEqual([a.startedAt, a.endedAt], [at(1), at(6)]);
    assert.equal(a.recordFolder, path.resolve(project));
    // Likely, never verified; the folder it names is not a project folder and is not read
    assert.deepEqual(state.workspaces, []);
    assert.ok(state.operations.length > 0 && state.operations.every((o) => o.confidence === 'INFERRED' && !['WRITE', 'EDIT'].includes(o.operationType)));
    assert.ok(!state.artifacts.some((x) => x.canonicalPath.includes('cart.ts')));
    assert.ok(!JSON.stringify(state).includes('SECRET_') && !JSON.stringify(state).includes('add a cart page'));
    for (const folder of ['antigravity', 'antigravity-backup']) {
      for (const file of [g(folder, 'conversations', `${A}.pb`), logs(folder, A, 'transcript_full.jsonl')]) {
        const x = state.artifacts.find((y) => y.canonicalPath === fs.realpathSync(file));
        assert.deepEqual([x.artifactType, x.cleanupClassification, x.sessionIds], ['SESSION_HISTORY', 'HIGH', [a.id]], file);
      }
    }

    assert.equal(service.readPromptOf(a).text, 'add a cart page');
    const w = await service.wrappedView();
    assert.ok(!JSON.stringify(w).includes('SECRET_'));
    assert.equal(w.sessions.length, 1);
    const n = w.sessions[0].numbers;
    assert.equal(n.promptCount, 2);
    assert.equal(n.corrections, 1);
    assert.equal(n.toolErrors, 1);
    assert.equal(n.filesWritten, 1);
    assert.deepEqual(w.numbers.skills.map((s) => [s.name, s.calls]), [['cart-style', 1]]);
    const own = w.skillSources.find((s) => s.id === 'own');
    assert.deepEqual([own.skills, own.calls, own.unusedNames], [2, 1, ['never-used']]);
    // Both conversations are in the activity; one has no prompt to read
    assert.deepEqual([w.activity.sessionCount, w.activity.encodedOnly], [2, 1]);
    // The folder its commands ran in is its project here, chosen by a key and not a path
    assert.deepEqual(w.projects.map((p) => p.name), ['shop']);
    assert.match(w.projects[0].id, /^record:[0-9a-f]{12}$/);
    assert.equal((await service.wrappedView({ projectKey: w.projects[0].id })).sessions.length, 1);
    assert.equal((await service.wrappedView({ projectKey: 'record:000000000000' })).sessions.length, 0);
  } finally {
    service.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Antigravity is listed by its own name, and an opaque record is refused anything to read', () => {
  const home = tmp('atlas-ag-list-');
  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli', 'brain'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'brain', 'x'), 'x');
    const found = listKnownApplicationsWithData({ platformServices: { homeDir: home, isWindowsLayout: false } });
    assert.deepEqual(found.filter((f) => f.profileId === 'gemini').map((f) => f.name), ['Antigravity']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
  const good = JSON.parse(fs.readFileSync(new URL('../src/adapters/definitions/antigravity.json', import.meta.url), 'utf8'));
  const bad = (change) => {
    const copy = structuredClone(good);
    change(copy);
    return () => validateDefinition(copy);
  };
  assert.doesNotThrow(bad(() => {}));
  assert.throws(bad((d) => (d.records[2].session.id = ['sessionId'])), /opaque/);
  assert.throws(bad((d) => (d.records[2].session.time = ['startTime'])), /unknown key/);
  assert.throws(bad((d) => (d.records[2].message = { role: ['type'], user: ['user'], assistant: ['model'] })), /opaque/);
  assert.throws(bad((d) => (d.records[2].container = 'protobuf')), /container/);
});
