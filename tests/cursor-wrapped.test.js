import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildWrapped } from '../src/insights/prompt-flow.js';
import { cursorGlobalDbFor, cursorToolCall, openCursorStore } from '../src/insights/cursor-records.js';

const at = (min) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();

function writeStore(dbPath, chats) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    const put = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
    for (const { id, bubbles, headers = true, inline = false } of chats) {
      const list = bubbles.map((b, i) => ({ bubbleId: `b${i}`, ...b }));
      const composer = { composerId: id, createdAt: Date.parse(at(0)), modelConfig: { modelName: 'demo-model' } };
      if (inline) composer.conversation = list;
      else if (headers) composer.fullConversationHeadersOnly = list.map((b) => ({ bubbleId: b.bubbleId, type: b.type }));
      put.run(`composerData:${id}`, JSON.stringify(composer));
      if (!inline) for (const b of list) put.run(`bubbleId:${id}:${b.bubbleId}`, Buffer.from(JSON.stringify(b)));
    }
  } finally {
    db.close();
  }
}

const call = (name, args, extra = {}) => ({ name, rawArgs: JSON.stringify(args), status: 'completed', result: 'TOOL_RESULT_TEXT', ...extra });

test('Cursor chats: prompts, tool calls, skills and Markdown files from its database, never the AI text', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cursor-wrapped-'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(home, 'app');
    const user = path.join(home, 'Library', 'Application Support', 'Cursor', 'User');
    const dbPath = path.join(user, 'globalStorage', 'state.vscdb');
    writeStore(dbPath, [
      {
        id: 'chat-1',
        bubbles: [
          { type: 1, createdAt: at(0), text: 'Add a settings page', context: { fileSelections: [{ uri: { fsPath: path.join(project, 'docs', 'design.md') } }, { uri: { fsPath: path.join(project, 'a.ts') } }] } },
          { type: 2, createdAt: at(1), text: 'AI_REPLY_TEXT', thinking: { text: 'AI_THINKING' }, tokenCount: { inputTokens: 1000, outputTokens: 50 }, toolFormerData: call('read_file_v2', { targetFile: '.cursor/skills/ui-kit/SKILL.md' }) },
          { type: 2, createdAt: at(2), toolFormerData: call('run_terminal_cmd', { command: 'cat AGENTS.md && npm test' }) },
          { type: 2, createdAt: at(3), toolFormerData: call('edit_file', { target_file: 'src/settings.tsx', code_edit: 'a\nb\nc\n' }, { status: 'error' }) },
          { type: 1, createdAt: at(10), text: 'That did not work, try again' },
          { type: 2, createdAt: at(11), toolFormerData: call('write', { file_path: 'docs/settings.md', contents: '# Settings\n## Theme\nBODY_TEXT\n' }) },
          { type: 2, createdAt: at(12), toolFormerData: call('codebase_search', { query: 'SEARCH_QUERY_TEXT' }) }
        ]
      },
      // No header list: its messages are read in time order
      { id: 'chat-2', headers: false, bubbles: [{ type: 2, createdAt: at(31), toolFormerData: call('read_file', { target_file: 'README.md' }) }, { type: 1, createdAt: at(30), text: 'Explain the readme' }] },
      // An older chat with its messages inline
      { id: 'chat-3', inline: true, bubbles: [{ type: 1, createdAt: at(40), text: 'Old chat' }, { type: 2, toolFormerData: call('read_file', { target_file: 'README.md' }) }] }
    ]);
    assert.equal(cursorGlobalDbFor(path.join(user, 'workspaceStorage', 'abc', 'state.vscdb')), dbPath);
    assert.equal(cursorGlobalDbFor(path.join(user, 'workspaceStorage', 'abc', 'composerData.json')), dbPath);
    assert.equal(cursorGlobalDbFor(dbPath), dbPath);
    assert.equal(cursorGlobalDbFor(path.join(root, 'x.jsonl')), null);

    const sessions = ['chat-1', 'chat-2', 'chat-3', 'missing'].map((id) => ({
      id,
      externalSessionId: id,
      sourcePath: path.join(user, 'workspaceStorage', 'abc', 'state.vscdb'),
      cursor: { dbPath, cwd: project }
    }));
    const services = { homeDir: home, isProtectedSystemPath: () => false };
    const w = await buildWrapped(sessions, { platformServices: services });
    assert.equal(w.numbers.sessionCount, 3, 'a chat not in the database is left out');
    const chat = w.sessions.find((f) => f.sessionId === 'chat-1');
    assert.deepEqual([chat.numbers.promptCount, chat.numbers.corrections, chat.numbers.toolCalls, chat.numbers.toolErrors], [2, 1, 5, 1]);
    assert.deepEqual([chat.numbers.tokens.input, chat.numbers.tokens.output, chat.numbers.models['demo-model']], [1000, 50, 1]);
    assert.deepEqual(w.numbers.skills.map((k) => [k.name, k.via.read]), [['ui-kit', 1]]);
    assert.equal(w.numbers.skills[0].where, path.join(project, '.cursor', 'skills', 'ui-kit', 'SKILL.md'));
    const docs = Object.fromEntries(w.numbers.docs.files.map((d) => [path.relative(project, d.path), d]));
    assert.equal(docs[path.join('docs', 'design.md')].loaded, 1, 'an attached Markdown file is put in context');
    assert.equal(docs['AGENTS.md'].shell, 1);
    assert.equal(docs[path.join('docs', 'settings.md')].written, 1);
    assert.deepEqual([docs['README.md'].sessions, docs['README.md'].read], [2, 2]);
    assert.equal(Object.keys(docs).some((k) => k.endsWith('a.ts')), false);
    assert.deepEqual(w.numbers.languages.map((l) => [l.language, l.lines]).sort(), [['Markdown', 3], ['TypeScript', 3]]);
    assert.deepEqual(w.display.markdownHeadings.map((h) => h.text).sort(), ['Settings', 'Theme']);
    const readme = w.sessions.find((f) => f.sessionId === 'chat-2');
    assert.equal(readme.steps[0].display.firstPrompt, 'Explain the readme', 'messages without a list come in time order');

    const all = JSON.stringify(w);
    for (const s of ['AI_REPLY_TEXT', 'AI_THINKING', 'TOOL_RESULT_TEXT', 'BODY_TEXT', 'SEARCH_QUERY_TEXT', 'npm test']) assert.equal(all.includes(s), false, `${s} is never read out`);

    // The database is closed afterwards (Windows cannot remove an open file)
    fs.rmSync(dbPath);
    assert.equal(fs.existsSync(dbPath), false);
    assert.equal(openCursorStore(dbPath), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Cursor tool calls map to the tools Wrapped counts', () => {
  assert.deepEqual(cursorToolCall('read_file', { target_file: 'a.md' }), { name: 'Read', input: { file_path: 'a.md' } });
  assert.deepEqual(cursorToolCall('edit_file_v2', { relativeWorkspacePath: 'a.ts', code_edit: 'x' }), { name: 'Edit', input: { file_path: 'a.ts', new_string: 'x' } });
  assert.deepEqual(cursorToolCall('search_replace', { file_path: 'a.ts', old_string: 'q', new_string: 'r' }), { name: 'Edit', input: { file_path: 'a.ts', new_string: 'r' } });
  assert.deepEqual(cursorToolCall('write', { file_path: 'n.md', contents: '# N' }), { name: 'Write', input: { file_path: 'n.md', content: '# N' } });
  assert.deepEqual(cursorToolCall('run_terminal_cmd', { command: 'ls' }), { name: 'Bash', input: { command: 'ls' } });
  assert.deepEqual(cursorToolCall('grep_search', { query: 'secret' }), { name: 'grep_search', input: {} }, 'other tools keep only their name');
  assert.equal(cursorToolCall('read_file', {}), null);
});

test('the Wrapped endpoint reads the sample Cursor chat', async () => {
  const { createAtlasServer } = await import('../src/ui/server.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cursor-endpoint-'));
  const { server, sessionToken, shutdown } = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), platform: 'darwin', dataDir: path.join(root, 'data') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Atlas-Token': sessionToken, 'Content-Type': 'application/json' };
  try {
    await fetch(`${url}/api/scan/start`, { method: 'POST', headers, body: JSON.stringify({ bundlePath: path.join(root, 'sandbox', 'Applications', 'Cursor.app') }) });
    const { wrapped } = await (await fetch(`${url}/api/wrapped`, { headers })).json();
    assert.deepEqual([wrapped.numbers.sessionCount, wrapped.numbers.promptCount, wrapped.numbers.corrections, wrapped.numbers.toolErrors], [1, 2, 1, 1]);
    assert.deepEqual(wrapped.skills.map((k) => [k.name, k.via.read]), [['refactor-check', 1]]);
    assert.ok(wrapped.skillSources.some((s) => s.kind === 'project' && s.calls === 1));
    assert.deepEqual(wrapped.docs.files.map((d) => d.name.split('/').slice(1).join('/')).sort(), ['AGENTS.md', 'docs/refactor-notes.md', 'docs/search-notes.md']);
    const text = JSON.stringify(wrapped);
    for (const s of ['Demo reply', 'Demo summary', 'demo tool result', root]) assert.equal(text.includes(s), false, s);
  } finally {
    await shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
