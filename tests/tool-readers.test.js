import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { loadAppDefinitions } from '../src/adapters/app-definitions.js';
import { KNOWN_APP_PROFILES, findKnownAppProfile, profileDisplayName } from '../src/discovery/app-footprint.js';
import { TOOL_READERS } from '../src/adapters/record-readers-tools.js';
import { createAtlasServer } from '../src/ui/server.js';
import { WRITE_OPERATION_TYPES } from '../src/models/entities.js';

/*
 * The coding tools and local AI apps read without an adapter (record-readers-tools.js): for each
 * a made-up home holds a session in the tool's own format, and a scan of that tool must find the
 * session, its first prompt and its tool calls, and keep none of the text below.
 */
const NEVER = ['AI_REPLY', 'AI_THINKING', 'TOOL_RESULT', 'SYSTEM_TEXT', 'HIDDEN_TEXT', 'OWN_COMMAND', 'SECRET_VALUE'];
const PROMPT = 'Create hello.txt that says hi';
const SECOND = 'Now add a title';
// With a drive on Windows, as the records there have it
const DIR = path.resolve('/Users/alex/code/demo');
const FILE = path.join(DIR, 'hello.txt');
const T = Date.parse('2026-11-10T09:00:00.000Z');
const at = (s) => new Date(T + s * 1000).toISOString();
const ID = '7f3c2b1a-0d4e-4f5a-8b6c-9d0e1f2a3b4c';
const SUPPORT = 'Library/Application Support';

const put = (home, rel, body) => {
  const file = path.join(home, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (typeof body === 'function') body(file);
  else fs.writeFileSync(file, Array.isArray(body) ? body.map((l) => JSON.stringify(l)).join('\n') + '\n' : typeof body === 'string' ? body : JSON.stringify(body));
  return file;
};
const database = (sql, rows) => (file) => {
  const db = new DatabaseSync(file);
  db.exec(sql);
  for (const [table, row] of rows) {
    const v = Object.values(row).map((x) => (x && typeof x === 'object' && !(x instanceof Uint8Array) ? JSON.stringify(x) : x));
    db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${v.map(() => '?').join(', ')})`).run(...v);
  }
  db.close();
};
const text = (t) => ({ type: 'text', text: t });

/** Lines of Droid, Pi and OpenClaw: a line about the session, then its messages. */
const piLines = (id) => [
  { type: 'session', version: 3, id, timestamp: at(0), cwd: DIR },
  { type: 'message', id: 'a', timestamp: at(1), message: { role: 'user', content: [text(PROMPT)] } },
  { type: 'message', id: 'b', timestamp: at(2), message: { role: 'assistant', model: 'fake-model', usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 10 }, content: [{ type: 'thinking', thinking: 'AI_THINKING' }, text('AI_REPLY'), { type: 'toolCall', id: 'c1', name: 'write', arguments: { path: 'hello.txt', content: 'hi\n' } }, { type: 'toolCall', id: 'c2', name: 'bash', arguments: { command: 'ls' } }] } },
  { type: 'message', id: 'c', timestamp: at(3), message: { role: 'toolResult', toolCallId: 'c2', isError: true, content: [text('TOOL_RESULT')] } },
  { type: 'message', id: 'd', timestamp: at(60), message: { role: 'user', content: SECOND } }
];

const zedThread = {
  version: '0.3.0',
  title: 'Greeting',
  updated_at: at(60),
  model: { provider: 'x', model: 'fake-model' },
  request_token_usage: { u1: { input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 5 } },
  messages: [
    { User: { id: 'u1', content: [{ Text: PROMPT }, { Mention: { uri: 'x', content: 'HIDDEN_TEXT' } }] } },
    { Agent: { content: [{ Thinking: { text: 'AI_THINKING' } }, { Text: 'AI_REPLY' }, { ToolUse: { id: 'c1', name: 'edit_file', input: { path: 'demo/hello.txt', content: 'hi\n' } } }, { ToolUse: { id: 'c2', name: 'terminal', input: { command: 'ls', cd: 'demo' } } }], tool_results: { c2: { tool_use_id: 'c2', is_error: true, content: { Text: 'TOOL_RESULT' } } } } },
    'Resume',
    { User: { id: 'u2', content: [{ Text: SECOND }] } }
  ]
};

/* Each case: the tool, its files, the session it must give, and what a reader knows of it. */
const CASES = [
  {
    app: 'zed',
    files: {
      [`${SUPPORT}/Zed/threads/threads.db`]: database('CREATE TABLE threads (id TEXT PRIMARY KEY, parent_id TEXT, summary TEXT, updated_at TEXT, created_at TEXT, data_type TEXT, data BLOB, folder_paths TEXT)', [
        ['threads', { id: ID, summary: 'Greeting', updated_at: at(60), created_at: at(0), data_type: 'zstd', data: zlib.zstdCompressSync(JSON.stringify(zedThread)), folder_paths: DIR }],
        ['threads', { id: 'child-1', parent_id: ID, summary: 'Helper', updated_at: at(30), created_at: at(20), data_type: 'json', data: Buffer.from(JSON.stringify({ messages: [{ User: { id: 'x', content: [{ Text: 'HIDDEN_TEXT' }] } }, { Agent: { content: [{ ToolUse: { id: 'z', name: 'read_file', input: { path: 'demo/a.js' } } }] } }] })), folder_paths: DIR }],
        ['threads', { id: 'broken', summary: 'x', updated_at: at(1), created_at: at(1), data_type: 'zstd', data: Buffer.from('not packed'), folder_paths: DIR }]
      ])
    },
    ids: [ID, 'child-1'], tools: ['Edit', 'Bash'], prompts: 2, tokens: 130, failed: 1, cwd: DIR
  },
  {
    app: 'warp',
    files: {
      [`Library/Group Containers/2BBY89MBSN.dev.warp/${SUPPORT}/dev.warp.Warp-Stable/warp.sqlite`]: database(
        'CREATE TABLE ai_queries (id INTEGER PRIMARY KEY, exchange_id TEXT, conversation_id TEXT, start_ts DATETIME, input TEXT, working_directory TEXT, output_status TEXT, model_id TEXT); CREATE TABLE blocks (id INTEGER PRIMARY KEY, stylized_command BLOB, stylized_output BLOB, start_ts DATETIME, exit_code INTEGER, ai_metadata TEXT)',
        [
          ['ai_queries', { conversation_id: ID, start_ts: '2026-11-10 09:00:01', input: [{ Query: { text: PROMPT, context: [{ Text: 'HIDDEN_TEXT' }] } }], working_directory: DIR }],
          ['ai_queries', { conversation_id: ID, start_ts: '2026-11-10 09:01:00', input: [{ ActionResult: { result: 'TOOL_RESULT' } }], working_directory: DIR }],
          ['ai_queries', { conversation_id: ID, start_ts: '2026-11-10 09:01:30', input: [{ Query: { text: SECOND } }], working_directory: DIR }],
          ['blocks', { stylized_command: Buffer.from('\u001b[1mls\u001b[0m'), stylized_output: Buffer.from('TOOL_RESULT'), start_ts: '2026-11-10 09:00:10', exit_code: 1, ai_metadata: { conversation_id: ID } }],
          ['blocks', { stylized_command: Buffer.from('echo OWN_COMMAND'), stylized_output: Buffer.from('TOOL_RESULT'), start_ts: '2026-11-10 09:00:20', exit_code: 0, ai_metadata: null }]
        ]
      )
    },
    ids: [ID], tools: ['Bash'], prompts: 2, failed: 1, cwd: DIR
  },
  {
    app: 'kiro',
    files: {
      [`.kiro/sessions/cli/${ID}.json`]: { session_id: ID, cwd: DIR, created_at: at(0), updated_at: at(60), title: 'x', session_state: { rts_model_state: { model_info: { model_id: 'fake-model' } }, notes: 'AI_REPLY' } },
      [`.kiro/sessions/cli/${ID}.jsonl`]: [
        { version: 'v1', kind: 'Prompt', data: { message_id: 'm1', content: [{ kind: 'text', data: PROMPT }], meta: { timestamp: T / 1000 + 1 } } },
        { version: 'v1', kind: 'AssistantMessage', data: { message_id: 'm2', content: [{ kind: 'text', data: 'AI_REPLY' }, { kind: 'toolUse', data: { toolUseId: 't1', name: 'write', input: { command: 'create', path: 'hello.txt', content: 'hi\n' } } }, { kind: 'toolUse', data: { toolUseId: 't2', name: 'shell', input: { command: 'ls' } } }] } },
        { version: 'v1', kind: 'ToolResults', data: { message_id: 'm3', content: [{ kind: 'toolResult', data: { content: [{ kind: 'text', data: 'TOOL_RESULT' }] } }] } },
        { version: 'v1', kind: 'Prompt', data: { message_id: 'm4', content: [{ kind: 'text', data: SECOND }], meta: { timestamp: T / 1000 + 60 } } }
      ],
      '.kiro/sessions/ab12/sess_22222222/session.json': { id: 'sess_22222222', workspacePaths: [DIR], createdAt: at(100), modelId: 'fake-model' },
      '.kiro/sessions/ab12/sess_22222222/messages.jsonl': [
        { id: '1', timestamp: at(101), payload: { type: 'user', content: 'Explain the build' } },
        { id: '2', timestamp: at(102), payload: { type: 'assistant', content: 'AI_REPLY' } },
        { id: '3', timestamp: at(103), payload: { type: 'tool_call', toolName: 'readFile', input: { path: 'README.md' } } }
      ],
      [`${SUPPORT}/Kiro/User/globalStorage/kiro.kiroagent/workspace-sessions/L1VzZXJz/33333333-aaaa.json`]: { sessionId: '33333333-aaaa', title: 'x', history: [{ message: { role: 'user', content: [text('Older question')] } }, { message: { role: 'assistant', content: 'AI_REPLY' } }] }
    },
    ids: [ID, 'sess_22222222', '33333333-aaaa'], tools: ['Write', 'Bash'], prompts: 2, cwd: DIR
  },
  {
    app: 'factory',
    files: {
      [`.factory/sessions/-Users-alex-code-demo/${ID}.jsonl`]: [
        { type: 'session_start', id: ID, title: 'x', cwd: DIR },
        { type: 'message', id: 'a', timestamp: at(1), message: { role: 'user', content: [text('<system-reminder>\nSYSTEM_TEXT\n</system-reminder>'), text(PROMPT)] } },
        { type: 'message', id: 'b', timestamp: at(2), message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'AI_THINKING' }, text('AI_REPLY'), { type: 'tool_use', id: 'c1', name: 'Create', input: { file_path: FILE, content: 'hi\n' } }, { type: 'tool_use', id: 'c2', name: 'Execute', input: { command: 'ls' } }] } },
        { type: 'message', id: 'c', timestamp: at(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c2', is_error: true, content: 'TOOL_RESULT' }] } },
        { type: 'message', id: 'd', timestamp: at(60), message: { role: 'user', content: [text(SECOND)] } }
      ],
      [`.factory/sessions/-Users-alex-code-demo/${ID}.settings.json`]: { model: 'fake-model', tokenUsage: { inputTokens: 100, outputTokens: 15, cacheCreationTokens: 10, cacheReadTokens: 5, thinkingTokens: 5 } }
    },
    ids: [ID], tools: ['Write', 'Bash'], prompts: 2, tokens: 130, failed: 1, cwd: DIR
  },
  { app: 'pi', files: { [`.pi/agent/sessions/--Users-alex-code-demo--/2026-11-10T09-00-00-000Z_${ID}.jsonl`]: piLines(ID) }, ids: [ID], tools: ['Write', 'Bash'], prompts: 2, tokens: 130, failed: 1, cwd: DIR },
  {
    app: 'openclaw',
    files: {
      '.openclaw/agents/main/agent/openclaw-agent.sqlite': database('CREATE TABLE transcript_events (session_id TEXT, seq INTEGER, event_json TEXT, event_zstd BLOB, created_at INTEGER)', piLines(ID).map((l, i) => ['transcript_events', i === 1 ? { session_id: ID, seq: i, event_zstd: zlib.zstdCompressSync(JSON.stringify(l)), created_at: T + i * 1000 } : { session_id: ID, seq: i, event_json: l, created_at: T + i * 1000 }])),
      '.openclaw/agents/main/sessions/44444444-0d4e-4f5a-8b6c-9d0e1f2a3b4c.jsonl': piLines('44444444-0d4e-4f5a-8b6c-9d0e1f2a3b4c'),
      '.openclaw/openclaw.json': { token: 'SECRET_VALUE' }
    },
    ids: [ID, '44444444-0d4e-4f5a-8b6c-9d0e1f2a3b4c'], tools: ['Write', 'Bash'], prompts: 2, tokens: 130, failed: 1, cwd: DIR
  },
  {
    app: 'kimi',
    files: {
      '.kimi/kimi.json': { work_dirs: [{ path: '/Users/alex/other' }, { path: DIR }] },
      [`.kimi/sessions/${createHash('md5').update(DIR).digest('hex')}/${ID}/wire.jsonl`]: [
        { type: 'metadata', protocol_version: '1' },
        { timestamp: T / 1000 + 1, message: { type: 'TurnBegin', payload: { user_input: PROMPT } } },
        { timestamp: T / 1000 + 2, message: { type: 'ContentPart', payload: { type: 'think', think: 'AI_THINKING' } } },
        { timestamp: T / 1000 + 2, message: { type: 'ContentPart', payload: { type: 'text', text: 'AI_REPLY' } } },
        { timestamp: T / 1000 + 3, message: { type: 'ToolCall', payload: { type: 'function', id: 'c1', function: { name: 'WriteFile', arguments: '{"path": "hello' } } } },
        { timestamp: T / 1000 + 3, message: { type: 'ToolCallPart', payload: { arguments_part: '.txt", "content": "hi"}' } } },
        { timestamp: T / 1000 + 4, message: { type: 'ToolCall', payload: { type: 'function', id: 'c2', function: { name: 'Shell', arguments: '{"command": "ls"}' } } } },
        { timestamp: T / 1000 + 5, message: { type: 'ToolResult', payload: { tool_call_id: 'c2', return_value: { is_error: true, output: 'TOOL_RESULT' } } } },
        { timestamp: T / 1000 + 5, message: { type: 'StatusUpdate', payload: { token_usage: { input_other: 100, input_cache_creation: 10, input_cache_read: 5, output: 20 } } } },
        { timestamp: T / 1000 + 60, message: { type: 'TurnBegin', payload: { user_input: [text(SECOND)] } } }
      ],
      [`.kimi/sessions/${createHash('md5').update(DIR).digest('hex')}/${ID}/context.jsonl`]: [{ role: 'user', content: PROMPT }, { role: 'assistant', content: 'AI_REPLY' }],
      '.kimi-code/sessions/wd_demo_1/session_55555555/state.json': { cwd: DIR, createdAt: at(200) },
      '.kimi-code/sessions/wd_demo_1/session_55555555/agents/main/wire.jsonl': [
        { type: 'turn.prompt', time: T + 201000, input: [text('Explain the build')] },
        { type: 'llm.request', time: T + 202000, model: 'fake-model' },
        { type: 'context.append_loop_event', time: T + 203000, event: { type: 'tool.call', name: 'Read', args: { path: 'README.md' } } },
        { type: 'usage.record', time: T + 204000, model: 'fake-model', usage: { inputOther: 10, output: 2 } }
      ]
    },
    ids: [ID, 'session_55555555'], tools: ['Write', 'Bash'], prompts: 2, tokens: 130, failed: 1, cwd: DIR
  },
  {
    app: 'vibe',
    files: {
      '.vibe/logs/session/session_20261110_090000_7f3c2b1a/meta.json': { session_id: ID, start_time: at(0), end_time: at(60), environment: { working_directory: DIR }, stats: { session_prompt_tokens: 110, session_completion_tokens: 20 }, config: { active_model: 'fake-model' }, title: 'x' },
      '.vibe/logs/session/session_20261110_090000_7f3c2b1a/messages.jsonl': [
        { role: 'system', content: 'SYSTEM_TEXT' },
        { role: 'user', content: PROMPT },
        { role: 'assistant', content: 'AI_REPLY', reasoning_content: 'AI_THINKING', tool_calls: [{ id: 'c1', function: { name: 'write_file', arguments: '{"path":"hello.txt","content":"hi\\n"}' } }, { id: 'c2', function: { name: 'bash', arguments: '{"command":"ls"}' } }] },
        { role: 'tool', tool_call_id: 'c2', content: 'TOOL_RESULT' },
        { role: 'user', injected: true, content: 'HIDDEN_TEXT' },
        { role: 'user', content: SECOND }
      ],
      '.vibe/logs/session/unified/66666666/CURRENT': 'AI_REPLY',
      '.vibe/.env': 'KEY=SECRET_VALUE'
    },
    ids: [ID, '66666666'], tools: ['Write', 'Bash'], prompts: 2, tokens: 130, cwd: DIR
  },
  {
    app: 'grok',
    files: {
      [`.grok/sessions/%2FUsers%2Falex%2Fcode%2Fdemo/${ID}/summary.json`]: { info: { id: ID, cwd: DIR }, created_at: at(0), updated_at: at(60), session_summary: 'AI_REPLY' },
      [`.grok/sessions/%2FUsers%2Falex%2Fcode%2Fdemo/${ID}/updates.jsonl`]: [
        { method: 'session/update', params: { update: { sessionUpdate: 'user_message_chunk', content: text('Create hello.txt ') } } },
        { method: 'session/update', params: { update: { sessionUpdate: 'user_message_chunk', content: text('that says hi') } } },
        { method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: text('AI_THINKING') } } },
        { method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: text('AI_REPLY') } } },
        { timestamp: at(5), method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'write', kind: 'edit', rawInput: { file_path: 'hello.txt', content: 'hi\n' } } } },
        { timestamp: at(6), method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'Execute `echo SECRET_VALUE`', kind: 'execute', rawInput: { command: 'ls' } } } },
        { timestamp: at(7), method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'failed', content: [{ type: 'content', content: text('TOOL_RESULT') }] } } },
        { timestamp: at(8), method: '_x.ai/session/update', params: { update: { sessionUpdate: 'turn_completed', usage: { inputTokens: 110, outputTokens: 20, cachedReadTokens: 5 } } } },
        { method: 'session/update', params: { update: { sessionUpdate: 'user_message_chunk', content: text(SECOND) } } }
      ]
    },
    ids: [ID], tools: ['Write', 'Bash'], prompts: 2, tokens: 130, failed: 1, cwd: DIR
  },
  {
    app: 'openhands',
    files: Object.fromEntries([
      ['base_state.json', { id: ID, workspace: { working_dir: DIR }, agent: { llm: { model: 'fake-model', api_key: 'SECRET_VALUE' } } }],
      ['events/event-00000-aa.json', { id: '0', timestamp: at(0), source: 'agent', system_prompt: text('SYSTEM_TEXT') }],
      ['events/event-00001-ab.json', { id: '1', timestamp: at(1), source: 'user', llm_message: { role: 'user', content: [text(PROMPT)] } }],
      ['events/event-00002-ac.json', { id: '2', timestamp: at(2), source: 'agent', thought: [text('AI_THINKING')], tool_name: 'file_editor', tool_call_id: 'c1', action: { command: 'create', path: FILE, file_text: 'hi\n', kind: 'FileEditorAction' } }],
      ['events/event-00003-ad.json', { id: '3', timestamp: at(3), source: 'agent', tool_name: 'terminal', tool_call_id: 'c2', action: { command: 'ls', kind: 'TerminalAction' } }],
      ['events/event-00004-ae.json', { id: '4', timestamp: at(4), source: 'environment', tool_name: 'terminal', tool_call_id: 'c2', observation: { is_error: true, content: [text('TOOL_RESULT')] } }],
      ['events/event-00005-af.json', { id: '5', timestamp: at(60), source: 'user', llm_message: { role: 'user', content: [text(SECOND)] } }]
    ].map(([name, body]) => [`.openhands/conversations/7f3c2b1a0d4e4f5a8b6c9d0e1f2a3b4c/${name}`, body])),
    ids: ['7f3c2b1a0d4e4f5a8b6c9d0e1f2a3b4c'], tools: ['Write', 'Bash'], prompts: 2, failed: 1, cwd: DIR
  },
  {
    app: 'augment',
    files: {
      [`.augment/sessions/${ID}.json`]: {
        sessionId: ID, created: at(0), modified: at(60),
        chatHistory: [
          { finishedAt: at(5), exchange: { request_message: PROMPT, response_text: 'AI_REPLY', response_nodes: [{ thinking: { summary: 'AI_THINKING' } }, { tool_use: { tool_use_id: 'c1', tool_name: 'save-file', input_json: JSON.stringify({ path: FILE, file_content: 'hi\n' }) } }, { tool_use: { tool_use_id: 'c2', tool_name: 'launch-process', input_json: JSON.stringify({ command: 'ls', cwd: DIR }) } }] } },
          { finishedAt: at(9), exchange: { request_message: '', request_nodes: [{ tool_result_node: { tool_use_id: 'c2', is_error: true, content: 'TOOL_RESULT' } }], response_text: 'AI_REPLY', response_nodes: [] } },
          { exchange: { request_message: SECOND, response_nodes: [] } }
        ]
      },
      '.augment/session.json': { accessToken: 'SECRET_VALUE' }
    },
    ids: [ID], tools: ['Write', 'Bash'], prompts: 2, failed: 1
  },
  {
    app: 'codebuddy',
    files: {
      [`.codebuddy/projects/Users-alex-code-demo/${ID}.jsonl`]: [
        { id: '0', timestamp: T, type: 'message', role: 'user', content: [{ type: 'input_text', text: 'HIDDEN_TEXT' }], providerData: { isMeta: true }, cwd: DIR },
        { id: '1', timestamp: T + 1000, type: 'message', role: 'user', content: [{ type: 'input_text', text: PROMPT }], cwd: DIR },
        { id: '2', timestamp: T + 2000, type: 'reasoning', rawContent: [{ type: 'reasoning_text', text: 'AI_THINKING' }] },
        { id: '3', timestamp: T + 3000, type: 'function_call', name: 'Write', callId: 'c1', arguments: JSON.stringify({ file_path: FILE, content: 'hi\n' }), providerData: { model: 'fake-model' }, cwd: DIR },
        { id: '4', timestamp: T + 4000, type: 'function_call_result', name: 'Write', callId: 'c1', output: { type: 'text', text: 'TOOL_RESULT' } },
        { id: '5', timestamp: T + 5000, type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'AI_REPLY' }] },
        { id: '6', timestamp: T + 60000, type: 'message', role: 'user', content: [{ type: 'input_text', text: SECOND }], cwd: DIR }
      ]
    },
    ids: [ID], tools: ['Write'], prompts: 2, cwd: DIR
  },
  {
    app: 'hermes',
    files: {
      '.hermes/state.db': database(
        'CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, model TEXT, system_prompt TEXT, cwd TEXT, started_at REAL, ended_at REAL, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, title TEXT); CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, reasoning TEXT, timestamp REAL)',
        [
          ['sessions', { id: ID, source: 'cli', model: 'fake-model', system_prompt: 'SYSTEM_TEXT', cwd: DIR, started_at: T / 1000, ended_at: T / 1000 + 60, input_tokens: 110, output_tokens: 20, cache_read_tokens: 5 }],
          ['messages', { session_id: ID, role: 'user', content: PROMPT, timestamp: T / 1000 + 1 }],
          ['messages', { session_id: ID, role: 'assistant', content: 'AI_REPLY', reasoning: 'AI_THINKING', tool_calls: [{ id: 'c1', function: { name: 'write_file', arguments: '{"path":"hello.txt","content":"hi\\n"}' } }, { id: 'c2', function: { name: 'terminal', arguments: '{"command":"ls"}' } }], timestamp: T / 1000 + 2 }],
          ['messages', { session_id: ID, role: 'tool', content: 'TOOL_RESULT', timestamp: T / 1000 + 3 }],
          ['messages', { session_id: ID, role: 'user', content: SECOND, timestamp: T / 1000 + 60 }]
        ]
      )
    },
    ids: [ID], tools: ['Write', 'Bash'], prompts: 2, tokens: 130, cwd: DIR
  },
  {
    app: 'ollama',
    files: {
      [`${SUPPORT}/Ollama/db.sqlite`]: database(
        'CREATE TABLE settings (id INTEGER, token TEXT); CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, created_at TIMESTAMP); CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT, role TEXT, content TEXT, thinking TEXT, model_name TEXT, created_at TIMESTAMP); CREATE TABLE tool_calls (id INTEGER PRIMARY KEY, message_id INTEGER, type TEXT, function_name TEXT, function_arguments TEXT, function_result TEXT)',
        [
          ['settings', { id: 1, token: 'SECRET_VALUE' }],
          ['chats', { id: ID, title: 'x', created_at: '2026-11-10 09:00:00' }],
          ['messages', { chat_id: ID, role: 'user', content: PROMPT, created_at: '2026-11-10 09:00:01' }],
          ['messages', { chat_id: ID, role: 'assistant', content: 'AI_REPLY', thinking: 'AI_THINKING', model_name: 'fake-model', created_at: '2026-11-10 09:00:02' }],
          ['tool_calls', { message_id: 2, type: 'function', function_name: 'web_search', function_arguments: '{"q":"SECRET_VALUE"}', function_result: 'TOOL_RESULT' }],
          ['messages', { chat_id: ID, role: 'user', content: SECOND, created_at: '2026-11-10 09:01:00' }]
        ]
      ),
      '.ollama/history': 'HIDDEN_TEXT\n'
    },
    ids: [ID], tools: ['web_search'], prompts: 2
  },
  {
    app: 'amp',
    files: {
      '.local/share/amp/threads/T-7f3c2b1a-0d4e.json': {
        id: 'T-7f3c2b1a-0d4e', created: T, title: 'x', messages: [
          { role: 'user', messageId: 0, content: [text(PROMPT)], meta: { sentAt: T + 1000 } },
          { role: 'assistant', messageId: 1, content: [{ type: 'thinking', thinking: 'AI_THINKING' }, text('AI_REPLY'), { type: 'tool_use', id: 'c1', name: 'create_file', input: { path: FILE, content: 'hi\n' } }, { type: 'tool_use', id: 'c2', name: 'Bash', input: { cmd: 'ls' } }], usage: { model: 'fake-model', inputTokens: 100, cacheCreationInputTokens: 10, outputTokens: 20, cacheReadInputTokens: 5, timestamp: at(2) } },
          { role: 'user', messageId: 2, content: [{ type: 'tool_result', toolUseID: 'c1', run: { result: 'TOOL_RESULT' } }] },
          { role: 'user', messageId: 3, content: [text(SECOND)], meta: { sentAt: T + 60000 } }
        ]
      },
      '.local/share/amp/secrets.json': { apiKey: 'SECRET_VALUE' }
    },
    ids: ['T-7f3c2b1a-0d4e'], tools: ['Write', 'Bash'], prompts: 2
  },
  // Read by the shape of their lines alone, which is Claude Code's
  ...['iflow', 'qoder'].map((app) => ({
    app,
    shape: true,
    files: {
      [`.${app}/projects/-Users-alex-code-demo/${ID}.jsonl`]: [
        { type: 'user', uuid: '1', sessionId: ID, timestamp: at(1), cwd: DIR, message: { role: 'user', content: PROMPT } },
        { type: 'assistant', uuid: '2', sessionId: ID, timestamp: at(2), cwd: DIR, message: { role: 'assistant', model: 'fake-model', content: [text('AI_REPLY'), { type: 'tool_use', id: 'c1', name: 'write_file', input: { file_path: FILE, content: 'hi\n' } }] } },
        { type: 'user', uuid: '3', sessionId: ID, timestamp: at(3), cwd: DIR, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'TOOL_RESULT' }] } },
        { type: 'user', uuid: '4', sessionId: ID, timestamp: at(60), cwd: DIR, message: { role: 'user', content: SECOND } }
      ]
    },
    ids: [ID], tools: ['Write'], prompts: 2, cwd: DIR
  }))
];

async function withScan(files, app, fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `atlas-tool-${app}-`)));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  for (const [rel, body] of Object.entries(files)) put(home, rel, body);
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', definitionsDir: path.join(root, 'no-definitions') });
  try {
    await fn(service, await service.scanAndAnalyze({ bundlePath: `atlas-known:${app}` }), home);
  } finally {
    service.close?.();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

for (const c of CASES) {
  test(`Tool readers: ${c.app}, its sessions, first prompt and tool calls, and none of its text`, async () => {
    await withScan(c.files, c.app, async (service, state) => {
      assert.deepEqual(state.sessions.map((s) => s.externalSessionId).sort(), [...c.ids].sort());
      const main = state.sessions.find((s) => s.externalSessionId === c.ids[0]);
      assert.equal(main.recordUnverified, true);
      assert.equal(Boolean(main.recordSource?.definitionId), !c.shape);
      // From what the record says, not from the dates of files made a moment ago
      assert.equal(main.startedAt.slice(0, 10), '2026-11-10');
      assert.ok(Date.parse(main.startedAt) <= Date.parse(main.lastActivityAt || main.endedAt || main.startedAt));
      if (c.cwd) assert.equal(main.recordFolder, c.cwd);
      const ops = state.operations.filter((o) => o.sessionId === main.id);
      assert.equal(ops.length, c.tools.length, JSON.stringify(ops.map((o) => [o.operationType, o.toolName])));
      // Known by what they do, not only counted: a write Atlas does not know is missing from Network
      const KINDS = { Write: 'LIKELY_WRITE', Edit: 'LIKELY_EDIT', Read: 'READ', Bash: 'SHELL' };
      assert.deepEqual(ops.map((o) => o.operationType).sort(), c.tools.map((t) => KINDS[t] || 'TOOL_CALL').sort(), JSON.stringify(ops.map((o) => [o.operationType, o.toolName])));
      assert.ok(ops.every((o) => o.confidence === 'INFERRED' && !WRITE_OPERATION_TYPES.has(o.operationType)));
      assert.deepEqual(state.workspaces, [], 'a recognised record widens nothing');
      const kept = JSON.stringify(state);
      for (const t of [...NEVER, PROMPT, SECOND]) assert.ok(!kept.includes(t), `kept: ${t}`);
      // The records themselves are not offered for removal
      for (const a of state.artifacts.filter((x) => x.canonicalPath === main.sourcePath)) assert.ok(['HIGH', 'PROTECTED'].includes(a.cleanupClassification), a.canonicalPath);

      assert.equal(service.readPromptOf(main).text, PROMPT);

      const w = await service.wrappedView({});
      const shown = JSON.stringify(w);
      for (const t of NEVER) assert.ok(!shown.includes(t), `Wrapped shows: ${t}`);
      const flow = w.sessions.find((s) => s.sessionId === main.id);
      assert.ok(flow, 'in Wrapped');
      assert.equal(flow.numbers.promptCount, c.prompts);
      assert.equal(flow.numbers.toolCalls, c.tools.length);
      assert.equal(flow.numbers.toolErrors, c.failed || 0);
      if (c.tokens) assert.equal((flow.numbers.tokens.input || 0) + (flow.numbers.tokens.output || 0), c.tokens);
    });
  });
}

test('Tool readers: every reader is used by a definition, and each case above has one', () => {
  const { definitions, rejected } = loadAppDefinitions();
  assert.equal((rejected || []).length, 0);
  const used = new Set(definitions.flatMap((d) => d.records.map((r) => r.reader).filter(Boolean)));
  for (const name of Object.keys(TOOL_READERS)) assert.ok(used.has(name), name);
});

test('Tool readers: a file that is empty, cut short or something else gives nothing and stops nothing', async () => {
  const { definitions } = loadAppDefinitions();
  const { readRecordFile } = await import('../src/adapters/record-formats.js');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-tool-odd-')));
  try {
    const bodies = { empty: '', text: 'not a record\n', cut: '{"type":"message","message":{"role":"user","con', odd: '[1,null,"x"]\n{"type":null,"message":[],"payload":3,"params":{"update":null},"kind":"Prompt","data":null}\n{"role":"assistant","tool_calls":[null,{"function":null}]}\n', nested: '{"chatHistory":[null,{"exchange":{"response_nodes":[null,{"tool_use":null}],"request_nodes":[null]}}]}' };
    for (const spec of definitions.flatMap((d) => d.records).filter((r) => TOOL_READERS[r.reader])) {
      for (const [name, body] of Object.entries(bodies)) {
        const file = path.join(root, `${spec.reader}-${name}`);
        fs.writeFileSync(file, body);
        const records = [...readRecordFile(file, { definition: spec }, {})];
        assert.ok(records.every((r) => r && r.message), `${spec.reader} ${name}`);
      }
      const db = path.join(root, `${spec.reader}.db`);
      fs.rmSync(db, { force: true }); // a reader two definitions share
      database('CREATE TABLE other (id TEXT); CREATE TABLE messages (id TEXT); CREATE TABLE sessions (id TEXT); CREATE TABLE chats (id TEXT)', [])(db);
      assert.deepEqual([...readRecordFile(db, { definition: spec }, {})], [], spec.reader);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Tool readers: GPT4All chats are counted by file and never opened', async () => {
  const chat = `${SUPPORT}/nomic.ai/GPT4All/gpt4all-7f3c2b1a.chat`;
  await withScan({ [chat]: 'AI_REPLY and PROMPT_TEXT', [`${SUPPORT}/nomic.ai/GPT4All/localdocs_v3.db`]: 'x' }, 'gpt4all', async (service, state) => {
    assert.deepEqual(state.sessions.map((s) => s.externalSessionId), ['gpt4all-7f3c2b1a']);
    assert.ok(!JSON.stringify(state).includes('PROMPT_TEXT'));
    const a = state.artifacts.find((x) => x.canonicalPath.endsWith('.chat'));
    assert.deepEqual([a.artifactType, a.cleanupClassification], ['SESSION_HISTORY', 'HIGH']);
  });
});

test('Tool readers: the name every known app is listed under leads back to that app', () => {
  for (const profile of KNOWN_APP_PROFILES) {
    for (const name of [profileDisplayName(profile), profile.dataName].filter(Boolean)) assert.equal(findKnownAppProfile({ name })?.id, profile.id, name);
  }
});

test('Tool readers: before a scan, the window is told how the sessions of an app are read', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-tool-ui-')));
  const home = path.join(root, 'home');
  for (const rel of ['.vibe/a', '.junie/a', `${SUPPORT}/nomic.ai/GPT4All/a`, `${SUPPORT}/Zed/a`, '.claude/a']) put(home, rel, 'x');
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sb'), dataDir: path.join(root, 'd'), platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'none')] });
  await new Promise((done) => atlas.server.listen(0, '127.0.0.1', done));
  const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
  const api = async (p, body) => (await fetch(`http://127.0.0.1:${atlas.server.address().port}${p}`, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers })).json();
  try {
    await api('/api/permissions/home-folder-scan', { granted: true });
    const how = {};
    for (const id of ['claude', 'vibe', 'zed', 'gpt4all', 'junie']) how[id] = (await api('/api/app/identify', { bundlePath: `atlas-known:${id}` })).sessionRecords;
    assert.deepEqual(how, { claude: 'traced', vibe: 'recognised', zed: 'recognised', gpt4all: 'counted', junie: 'searched' });
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
