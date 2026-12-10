import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildWrapped } from '../src/insights/prompt-flow.js';
import { readSessionFirstPrompt } from '../src/provenance/session-prompt.js';
import { cursorGlobalDbFor, cursorToolCall, openCursorStore, cursorTranscriptRecord, isCursorAgentTranscript } from '../src/insights/cursor-records.js';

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
  // The sample apps are listed by their real path (on macOS the temp folder is a link)
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cursor-endpoint-')));
  const { server, sessionToken, shutdown } = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), platform: 'darwin', dataDir: path.join(root, 'data') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Atlas-Token': sessionToken, 'Content-Type': 'application/json' };
  try {
    const scanned = await (await fetch(`${url}/api/scan/start`, { method: 'POST', headers, body: JSON.stringify({ bundlePath: path.join(root, 'sandbox', 'Applications', 'Cursor.app') }) })).json();
    assert.equal(scanned.ok, true, `scan: ${JSON.stringify(scanned.error)}`);
    const answer = await (await fetch(`${url}/api/wrapped`, { headers })).json();
    assert.equal(answer.ok, true, `wrapped: ${JSON.stringify(answer.error)}`);
    const { wrapped } = answer;
    // The chat in Cursor's database and the one only its agent transcript records
    assert.deepEqual([wrapped.numbers.sessionCount, wrapped.numbers.promptCount, wrapped.numbers.corrections, wrapped.numbers.toolErrors], [2, 4, 2, 1]);
    const agent = wrapped.sessions.find((s) => s.label.startsWith('Add a --batch-size flag'));
    assert.deepEqual([agent.prompts, agent.corrections, agent.filesWritten], [2, 1, 2]);
    assert.deepEqual(wrapped.skills.map((k) => [k.name, k.calls, k.sessions, k.subagent]), [['refactor-check', 2, 2, 1]], "the transcript's subagent read the skill");
    assert.ok(wrapped.skillSources.some((s) => s.kind === 'project' && s.calls === 2));
    assert.deepEqual(wrapped.docs.files.map((d) => d.name.split('/').slice(1).join('/')).sort(), ['AGENTS.md', 'docs/benchmark-flags.md', 'docs/refactor-notes.md', 'docs/search-notes.md']);
    assert.ok(wrapped.languages.some((l) => l.language === 'Python'));
    const text = JSON.stringify(wrapped);
    for (const s of ['Demo reply', 'Demo summary', 'demo tool result', 'Demo agent reply', 'Demo context', 'user_query', 'cat AGENTS.md', root]) assert.equal(text.includes(s), false, s);
  } finally {
    await shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Cursor's agent transcripts: the user's query, tool calls and subagents; no AI text, a chat in the database read from there", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cursor-transcripts-'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(home, 'app');
    const id = '2cb862d9-8a30-4c5c-823b-f20169c3d18d';
    const dir = path.join(home, '.cursor', 'projects', 'Users-me-app', 'agent-transcripts', id);
    const line = (role, content) => JSON.stringify({ role, message: { content } });
    const tool = (name, input) => ({ type: 'tool_use', name, input });
    fs.mkdirSync(path.join(dir, 'subagents'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${id}.jsonl`),
      [
        line('user', [{ type: 'text', text: '<user_info>OS: SECRET_CONTEXT</user_info>\n<rules>RULES_TEXT</rules>\n<user_query>\nfix sorting when adding tasks\n</user_query>' }]),
        line('assistant', [{ type: 'text', text: 'AI_TEXT' }, tool('Shell', { command: 'cat AGENTS.md && npm test', working_directory: project }), tool('Read', { path: 'src/tasks.ts' }), tool('Read', { path: '.cursor/skills/sorting/SKILL.md' })]),
        line('assistant', [tool('StrReplace', { path: 'src/tasks.ts', old_string: 'a', new_string: 'b\nc' }), tool('Write', { path: 'NOTES.md', contents: '# Notes\nBODY\n' }), tool('Grep', { pattern: 'SEARCH_TEXT' })]),
        line('user', [{ type: 'text', text: '<user_query>still wrong, try again</user_query>' }]),
        '{not json'
      ].join('\n') + '\n'
    );
    fs.writeFileSync(path.join(dir, 'subagents', 'child.jsonl'), [line('user', [{ type: 'text', text: '<user_query>SUBAGENT_PROMPT</user_query>' }]), line('assistant', [tool('Read', { path: path.join(project, 'docs', 'plan.md') })])].join('\n') + '\n');
    const transcript = path.join(dir, `${id}.jsonl`);
    assert.equal(isCursorAgentTranscript(transcript), true);
    assert.equal(isCursorAgentTranscript(path.join(dir, 'subagents', 'child.jsonl')), true);
    assert.equal(isCursorAgentTranscript(path.join(home, '.claude', 'projects', 'x', `${id}.jsonl`)), false);
    assert.equal(cursorTranscriptRecord({ type: 'user', message: { role: 'user', content: 'x' } }), null, 'a line with a type is not Cursor\'s');
    const first = readSessionFirstPrompt({ sourcePath: path.join(dir, `${id}.jsonl`) });
    assert.equal(first.text, 'fix sorting when adding tasks', "the map's session label comes from the query alone");

    const services = { homeDir: home, isProtectedSystemPath: () => false };
    const session = { id: 's', externalSessionId: id, sourcePath: transcript, startedAt: at(0), endedAt: at(30), cursor: { dbPath: null, transcriptPath: transcript, cwd: null } };
    const w = await buildWrapped([session], { platformServices: services });
    const flow = w.sessions[0];
    assert.deepEqual([flow.numbers.promptCount, flow.numbers.corrections, flow.numbers.toolCalls, flow.numbers.filesWritten], [2, 1, 6, 2]);
    assert.equal(flow.steps[0].display.firstPrompt, 'fix sorting when adding tasks', 'only the query, not the context around it');
    assert.equal(flow.numbers.startedAt, Date.parse(at(0)), "without times in the transcript, the session's dates stand in");
    assert.deepEqual(w.numbers.skills.map((k) => [k.name, k.via.read]), [['sorting', 1]]);
    const docs = Object.fromEntries(w.numbers.docs.files.map((d) => [path.relative(project, d.path), d]));
    assert.equal(docs['AGENTS.md'].shell, 1, 'the folder the command ran in');
    assert.equal(docs['NOTES.md'].written, 1);
    assert.equal(docs[path.join('docs', 'plan.md')].read, 1, "a subagent's read counts for its chat");
    assert.equal(flow.steps.flatMap((s) => [s.display.firstPrompt, ...s.display.correctionPrompts]).some((t) => t.includes('SUBAGENT_PROMPT')), false, "a subagent's prompt is not a prompt");
    const all = JSON.stringify(w);
    for (const s of ['SECRET_CONTEXT', 'RULES_TEXT', 'AI_TEXT', 'BODY', 'SEARCH_TEXT', 'npm test', 'SUBAGENT_PROMPT']) assert.equal(all.includes(s), false, `${s} is never read out`);

    // Outside the period by the session's dates
    const later = await buildWrapped([session], { platformServices: services, from: Date.parse(at(60)) });
    assert.equal(later.numbers.sessionCount, 0);

    // A chat Cursor's database has is read from the database, its transcript left alone
    const dbPath = path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb');
    writeStore(dbPath, [{ id, bubbles: [{ type: 1, createdAt: at(0), text: 'From the database' }] }]);
    const both = await buildWrapped([{ ...session, cursor: { dbPath, transcriptPath: transcript, cwd: project } }], { platformServices: services });
    assert.deepEqual([both.sessions[0].numbers.promptCount, both.sessions[0].steps[0].display.firstPrompt], [1, 'From the database']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
