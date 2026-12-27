/**
 * Readers for the session records of coding tools and local AI apps without an adapter: Zed,
 * Warp, Kiro, Factory Droid, Pi, OpenClaw, Kimi, Mistral Vibe, Grok, OpenHands, Auggie,
 * CodeBuddy, Hermes and Ollama. The rules are those of record-readers.js (AGENTS.md rules 3 and
 * 6): given back are the person's text (only with `withText`), tool calls by name with only the
 * arguments genericToolCall keeps, times, models and token counts; never a tool's result. The
 * AI's own text and its thinking are left out too, unless asked for with `withNotes` (ai-notes.js):
 * for the one prompt the user opens, for display.
 *
 * Where a record can only be parsed whole (a line of a log, Zed's compressed thread), it is
 * parsed in memory and these fields are taken from it at once; nothing else is kept.
 *
 * Every format here was written from published packages (the tools' own, or readers of them)
 * and not yet compared with real files: a field that is not there gives nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { noteOf, notesIn } from './ai-notes.js';
import { IMAGE_ONLY_PROMPT, isPictureAlone } from '../provenance/picture-prompt.js';
import { MAX_LOG_BYTES, assistantRecord, isoTime, json, jsonLinesOf, num, parseJson, resolveArgs, tablesOf, userRecord, withDatabase } from './reader-helpers.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

const PATH_KEYS = ['path', 'file_path', 'filePath', 'target_file', 'cwd', 'workdir'];
const MAX_EVENT_FILES = 20000;
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const absolute = (v) => (typeof v === 'string' && v && path.isAbsolute(v) ? v : null);
const stemOf = (file) => path.basename(file, path.extname(file));

/** A small JSON file beside a record (its session's details), or null. */
function readBeside(file, maxBytes = MAX_LOG_BYTES) {
  const st = lstatOrNull(file);
  if (!st || !st.isFile() || st.size > maxBytes) return null;
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** Text an app puts into a user message itself, in a block of its own that starts with its tag. */
const APP_BLOCK = /^\s*<(system-reminder|system_reminder|environment_context|environment_details|identity|user_info|system_info|project_layout|additional_data|context)\b/i;

/** The person's text in a message body: its text parts, without the blocks the app added. */
function personText(content, { types = ['text', 'input_text'] } = {}) {
  if (typeof content === 'string') return APP_BLOCK.test(content) ? '' : content.trim();
  const words = list(content)
    .filter((p) => isObject(p) && typeof p.text === 'string' && (p.type === undefined || types.includes(p.type)) && !APP_BLOCK.test(p.text))
    .map((p) => p.text.trim())
    .filter(Boolean)
    .join('\n');
  return words || (isPictureAlone(content) ? IMAGE_ONLY_PROMPT : '');
}

/** The person's text, or a mark in its place for the scan, which keeps no text. */
const said = (text, withText) => (withText ? text : text ? '-' : '');

const columnsOf = (db, table) => new Set(db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((c) => c.name));

/* ---------- Zed (threads.db) ---------- */

const ZED_TOOLS = {
  tools: { write: ['create_file', 'write_file', 'save_file'], edit: ['edit_file', 'streaming_edit_file'], read: ['read_file', 'open'], shell: ['terminal'] },
  args: { path: ['path'], content: ['content', 'new_text'], command: ['command'], workdir: ['cd', 'cwd'] }
};

/** Zed names a file from its project's folder on (`app/src/a.js` in `/x/app`). */
function zedArgs(input, cwd) {
  const a = parseJson(input);
  if (!isObject(a)) return {};
  const out = {};
  for (const k of ['path', 'content', 'new_text', 'command', 'cd', 'cwd']) if (typeof a[k] === 'string') out[k] = a[k];
  const edits = list(a.edits).filter((e) => isObject(e) && typeof e.new_text === 'string');
  if (edits.length) out.edits = edits.map((e) => ({ new_text: e.new_text, ...(typeof e.old_text === 'string' ? { old_text: e.old_text } : {}) }));
  if (!cwd) return out;
  for (const k of ['path', 'cd', 'cwd']) {
    if (!out[k] || path.isAbsolute(out[k])) continue;
    out[k] = out[k].split(/[\\/]/)[0] === path.basename(cwd) ? path.join(path.dirname(cwd), out[k]) : path.join(cwd, out[k]);
  }
  return out;
}

/** Zed names a part by its key: `{ Text }`, `{ Thinking: { text } }`, `{ RedactedThinking }`. */
const zedNotes = (parts) =>
  notesIn(
    list(parts).map((p) => {
      if (!isObject(p) || p.type) return p;
      if (typeof p.Text === 'string') return p.Text;
      if (p.Thinking) return { type: 'thinking', text: p.Thinking.text };
      return p.RedactedThinking !== undefined ? { type: 'redacted_thinking' } : p.ToolUse ? { type: 'tool_use' } : null;
    })
  );

function zedThread(type, data) {
  if (data === null || data === undefined) return null;
  try {
    const bytes = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
    if (type === 'json') return parseJson(bytes.toString('utf8'));
    if (type !== 'zstd' || typeof zlib.zstdDecompressSync !== 'function') return null;
    return parseJson(zlib.zstdDecompressSync(bytes, { maxOutputLength: MAX_UNPACKED_BYTES }).toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Zed's agent threads: a row a thread, its data JSON or Zstandard-packed JSON. Messages are
 * `{ User: { content: [{ Text }] } }` and `{ Agent: { content: [{ ToolUse }], tool_results } }`
 * (0.3), or `{ role, segments, tool_uses, tool_results }` (0.1 and 0.2). A message has no time of
 * its own: the first takes the thread's start, the last its last change. A thread an agent
 * started (`parent_id`) has no prompts of the person.
 */
function readZedThreads(file, { withText, withNotes, sessionId: only, toolCall }) {
  return withDatabase(file, (db) => {
    if (!tablesOf(db).has('threads')) return [];
    const cols = columnsOf(db, 'threads');
    const pick = ['id', 'updated_at', 'data_type', 'data', ...['parent_id', 'created_at', 'folder_paths'].filter((c) => cols.has(c))];
    const out = [];
    for (const row of db.prepare(`SELECT ${pick.join(', ')} FROM threads${only ? ' WHERE id = ?' : ''}`).iterate(...(only ? [only] : []))) {
      const t = zedThread(row.data_type, row.data);
      if (!t || typeof row.id !== 'string') continue;
      const folder = typeof row.folder_paths === 'string' ? row.folder_paths.split('\n').find((p) => absolute(p.trim())) : null;
      const cwd = absolute(folder && folder.trim()) || absolute(list(t.initial_project_snapshot?.worktree_snapshots)[0]?.worktree_path);
      const model = typeof t.model?.model === 'string' ? t.model.model : null;
      const usageById = isObject(t.request_token_usage) ? t.request_token_usage : {};
      let lastUser = null;
      const made = [];
      for (const m of list(t.messages)) {
        if (!isObject(m)) continue;
        const user = isObject(m.User) ? m.User : m.role === 'user' ? m : null;
        if (user) {
          lastUser = user.id;
          if (row.parent_id || m.is_hidden === true) continue;
          const text = m.role
            ? personText(m.segments)
            : list(user.content).map((c) => (isObject(c) && typeof c.Text === 'string' ? c.Text.trim() : '')).filter(Boolean).join('\n');
          made.push(userRecord(row.id, null, cwd, said(text, withText)));
          continue;
        }
        const agent = isObject(m.Agent) ? m.Agent : m.role === 'assistant' ? m : null;
        if (!agent) continue;
        const notes = withNotes ? zedNotes(m.role ? m.segments : agent.content) : null;
        const uses = m.role ? list(m.tool_uses) : list(agent.content).map((c) => (isObject(c) ? c.ToolUse : null));
        const results = isObject(agent.tool_results) ? Object.values(agent.tool_results) : list(agent.tool_results);
        const failed = new Set(results.filter((r) => isObject(r) && r.is_error === true).map((r) => r.tool_use_id));
        const u = lastUser !== null && isObject(usageById[lastUser]) ? usageById[lastUser] : null;
        made.push(
          assistantRecord(row.id, null, cwd, {
            calls: uses.filter(isObject).map((c) => ({ name: c.name, args: zedArgs(c.input, cwd), callId: c.id })),
            usage: u && { input: num(u.input_tokens) + num(u.cache_creation_input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens) },
            model,
            toolCall,
            tools: ZED_TOOLS,
            failed,
            notes
          })
        );
        if (u) delete usageById[lastUser];
      }
      const records = made.filter(Boolean);
      if (!records.length) continue;
      const end = isoTime(row.updated_at) || isoTime(t.updated_at);
      records[0].timestamp = isoTime(row.created_at) || isoTime(t.initial_project_snapshot?.timestamp) || end;
      if (records.length > 1) records[records.length - 1].timestamp = end;
      for (const r of records) out.push(r);
    }
    return out;
  });
}

/* ---------- Warp (warp.sqlite) ---------- */

/** A command as Warp stores it, without the escape codes that style it. */
const plainCommand = (v) => (typeof v === 'string' ? v : v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '').trim();

/**
 * Warp's agent conversations: what the person asked (`ai_queries.input`, only its `Query.text`)
 * and the commands the agent ran (`blocks` whose `ai_metadata` names the conversation). The
 * person's own terminal commands, and every block's output, are never read.
 */
function readWarpDb(file, { withText, withNotes, sessionId: only, toolCall }) {
  return withDatabase(file, (db) => {
    const tables = tablesOf(db);
    if (!tables.has('ai_queries')) return [];
    const param = only ? [only] : [];
    const text = withText ? "json_extract(j.value, '$.Query.text')" : "CASE WHEN length(json_extract(j.value, '$.Query.text')) > 0 THEN '-' END";
    const items = [];
    const folders = new Map();
    for (const q of db.prepare(
      `SELECT q.conversation_id AS sid, q.start_ts AS t, q.working_directory AS dir, group_concat(${text}, char(10)) AS text
       FROM ai_queries q, json_each(${json('q.input', '[]')}) j
       WHERE q.conversation_id IS NOT NULL AND json_extract(j.value, '$.Query.text') IS NOT NULL${only ? ' AND q.conversation_id = ?' : ''}
       GROUP BY q.rowid ORDER BY q.start_ts`
    ).all(...param)) {
      const cwd = absolute(q.dir);
      if (cwd) folders.set(q.sid, cwd);
      items.push({ at: isoTime(q.t), record: userRecord(q.sid, isoTime(q.t), cwd, withText ? q.text : '-') });
    }
    const blocks = tables.has('blocks') ? columnsOf(db, 'blocks') : new Set();
    if (blocks.has('ai_metadata') && blocks.has('stylized_command')) {
      const sid = `json_extract(${json('ai_metadata')}, '$.conversation_id')`;
      for (const b of db.prepare(
        `SELECT ${sid} AS sid, start_ts AS t, stylized_command AS command${blocks.has('exit_code') ? ', exit_code AS code' : ''}
         FROM blocks WHERE ai_metadata IS NOT NULL AND ${only ? `${sid} = ?` : `${sid} IS NOT NULL`} ORDER BY start_ts`
      ).all(...param)) {
        const command = plainCommand(b.command);
        if (!command) continue;
        const at = isoTime(b.t);
        items.push({ at, record: assistantRecord(b.sid, at, folders.get(b.sid) || null, { calls: [{ name: 'run_command', args: { command }, exit: b.code }], toolCall, tools: undefined }) });
      }
    }
    return items.filter((i) => i.record).sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))).map((i) => i.record);
  });
}

/* ---------- Kiro (its command line, and its editor's newer sessions) ---------- */

const KIRO_TOOLS = {
  tools: {
    write: ['fs_write:create', 'write:create', 'fsWrite', 'write'],
    edit: ['fs_write:str_replace', 'fs_write:insert', 'fs_write:append', 'write:strReplace', 'write:insert', 'strReplace', 'fsAppend', 'editCode', 'edit'],
    read: ['fs_read', 'read', 'readFile', 'readCode'],
    shell: ['execute_bash', 'execute_cmd', 'executeBash', 'executePwsh', 'shell']
  },
  args: { path: ['path', 'file_path', 'filePath'], content: ['file_text', 'text', 'content', 'new_str', 'newStr'], command: ['command'], workdir: ['cwd', 'working_dir'] }
};

/** Kiro's file tool does what its `command` says, like Goose's older one. */
function kiroCall(name, input, cwd) {
  const a = resolveArgs(input, cwd, PATH_KEYS);
  if (typeof name !== 'string') return { name, args: a };
  if (/^(fs_)?write$/.test(name) && isObject(a) && typeof a.command === 'string') return { name: `${name}:${a.command}`, args: a };
  return { name, args: a };
}

/**
 * Kiro's command line keeps `<id>.jsonl` (`{ kind: 'Prompt' | 'AssistantMessage' | 'ToolResults' |
 * 'Clear', data }`) with the session's folder and dates in `<id>.json` beside it.
 */
function readKiroCli(file, { withText, withNotes, toolCall }) {
  const about = readBeside(path.join(path.dirname(file), `${stemOf(file)}.json`)) || {};
  const sid = typeof about.session_id === 'string' && about.session_id ? about.session_id : stemOf(file);
  const cwd = absolute(about.cwd);
  const model = about.session_state?.rts_model_state?.model_info?.model_id;
  const out = [];
  let last = isoTime(about.created_at);
  for (const line of jsonLinesOf(file)) {
    const data = isObject(line.data) ? line.data : {};
    const parts = list(data.content).filter(isObject);
    last = isoTime(data.meta?.timestamp) || last;
    if (line.kind === 'Prompt') {
      const text = personText(parts.filter((p) => p.kind === 'text').map((p) => ({ text: p.data })));
      out.push(userRecord(sid, last, cwd, said(text, withText)));
    } else if (line.kind === 'AssistantMessage') {
      const calls = parts.filter((p) => p.kind === 'toolUse' && isObject(p.data)).map((p) => kiroCall(p.data.name, p.data.input ?? p.data.args, cwd));
      out.push(assistantRecord(sid, last, cwd, { calls, model, toolCall, tools: KIRO_TOOLS, notes: withNotes ? notesIn(parts.map((p) => (p.kind === 'text' ? p.data : { ...(isObject(p.data) ? p.data : {}), type: p.kind }))) : null }));
    }
  }
  return out.filter(Boolean);
}

/** Kiro's editor from its second session format on: `messages.jsonl` beside `session.json`. */
function readKiroEditor(file, { withText, withNotes, toolCall }) {
  const about = readBeside(path.join(path.dirname(file), 'session.json')) || {};
  const sid = typeof about.id === 'string' && about.id ? about.id : path.basename(path.dirname(file));
  const cwd = absolute(list(about.workspacePaths)[0]);
  const out = [];
  for (const line of jsonLinesOf(file)) {
    const p = isObject(line.payload) ? line.payload : {};
    const at = isoTime(line.timestamp) || isoTime(about.createdAt);
    if (p.type === 'user') out.push(userRecord(sid, at, cwd, said(personText(p.content), withText)));
    else if (withNotes && p.type === 'assistant') out.push(assistantRecord(sid, at, cwd, { notes: notesIn(p.content, p.operationType === 'Reasoning' ? 'thought' : 'said') }));
    else if (p.type === 'tool_call') {
      const call = kiroCall(p.toolName ?? p.name, p.input ?? p.args ?? p.arguments ?? p.rawInput, cwd);
      out.push(assistantRecord(sid, at, cwd, { calls: [call], model: about.modelId, toolCall, tools: KIRO_TOOLS }));
    }
  }
  return out.filter(Boolean);
}

/* ---------- Factory Droid, Pi and OpenClaw: a line about the session, then its messages ---------- */

const DROID_TOOLS = {
  tools: { write: ['Create', 'Write'], edit: ['Edit', 'MultiEdit'], read: ['Read'], shell: ['Execute'] },
  args: { path: ['file_path', 'path'], content: ['content', 'new_str', 'new_string'], command: ['command'], workdir: ['cwd'] }
};
const PI_TOOLS = {
  tools: { write: ['write'], edit: ['edit'], read: ['read'], shell: ['bash', 'exec'] },
  args: { path: ['path', 'file_path'], content: ['content', 'newText'], command: ['command'], workdir: ['workdir', 'cwd'] }
};
/** A message of the person that came from the app: a report of another agent, a scheduled run. */
const APP_MESSAGE = (m) => m.isMeta === true || m.synthetic === true || m.hidden === true;

/** The records of lines `{ type: 'message', message: { role, content } }`, after a session line. */
function messageLines(lines, sid, { withText, withNotes = false, toolCall, tools, usageOf = () => null }) {
  const kept = [];
  const failed = new Set();
  let cwd = null;
  for (const { line, at } of lines) {
    if (line.type === 'session' || line.type === 'session_start') {
      cwd = absolute(line.cwd) || cwd;
      continue;
    }
    const m = line.type === 'message' && isObject(line.message) ? line.message : null;
    if (!m) continue;
    if (m.role === 'toolResult' && m.isError === true) failed.add(m.toolCallId);
    for (const c of m.role === 'user' ? list(m.content) : []) if (isObject(c) && c.type === 'tool_result' && c.is_error === true) failed.add(c.tool_use_id);
    if (m.role === 'user' || m.role === 'assistant') kept.push({ line, m, time: isoTime(line.timestamp) || isoTime(m.timestamp) || at, cwd });
  }
  return kept
    .map(({ line, m, time, cwd: dir }) => {
      if (m.role === 'user') return APP_MESSAGE(line) || APP_MESSAGE(m) ? null : userRecord(sid, time, dir, said(personText(m.content), withText));
      const uses = list(m.content).filter((c) => isObject(c) && ['tool_use', 'toolCall', 'toolUse'].includes(c.type));
      return assistantRecord(sid, time, dir, {
        calls: uses.map((c) => ({ name: c.name, args: resolveArgs(c.input ?? c.arguments, dir, PATH_KEYS), callId: c.id })),
        usage: usageOf(m),
        model: m.model,
        toolCall,
        tools,
        failed,
        notes: withNotes ? notesIn(m.content) : null
      });
    })
    .filter(Boolean);
}

const piUsage = (m) => (isObject(m.usage) ? { input: num(m.usage.input) + num(m.usage.cacheWrite), output: num(m.usage.output), cacheRead: num(m.usage.cacheRead) } : null);

/** The ID in a session's first line, else the file's name. */
function headerId(lines, file) {
  const first = lines.find(({ line }) => line.type === 'session' || line.type === 'session_start');
  return first && typeof first.line.id === 'string' && first.line.id ? first.line.id : stemOf(file);
}

/** Factory Droid: `<id>.jsonl`, with the model and the session's token counts in `<id>.settings.json`. */
function readDroid(file, { withText, withNotes, toolCall }) {
  const lines = [...jsonLinesOf(file)].map((line) => ({ line, at: null }));
  const sid = headerId(lines, file);
  const about = readBeside(path.join(path.dirname(file), `${stemOf(file)}.settings.json`)) || {};
  const out = messageLines(lines, sid, { withText, withNotes, toolCall, tools: DROID_TOOLS });
  // Counted for the session as a whole: they go with its last reply
  const u = isObject(about.tokenUsage) ? about.tokenUsage : null;
  const total = u && assistantRecord(sid, out[out.length - 1]?.timestamp || null, null, {
    usage: { input: num(u.inputTokens) + num(u.cacheCreationTokens), output: num(u.outputTokens) + num(u.thinkingTokens), cacheRead: num(u.cacheReadTokens) },
    model: about.model,
    toolCall,
    tools: DROID_TOOLS
  });
  return total && out.length ? [...out, total] : out;
}

/** Pi's sessions, and OpenClaw's while it kept them as files (OpenClaw is built on Pi). */
function readPi(file, { withText, withNotes, toolCall }) {
  const lines = [...jsonLinesOf(file)].map((line) => ({ line, at: null }));
  return messageLines(lines, headerId(lines, file), { withText, withNotes, toolCall, tools: PI_TOOLS, usageOf: piUsage });
}

/** OpenClaw's database of one agent: `transcript_events`, whose rows are the same lines. */
function readOpenclawDb(file, { withText, withNotes, sessionId: only, toolCall }) {
  return withDatabase(file, (db) => {
    if (!tablesOf(db).has('transcript_events')) return [];
    const cols = columnsOf(db, 'transcript_events');
    const packed = cols.has('event_zstd') ? ', event_zstd' : '';
    const sessions = db.prepare(`SELECT DISTINCT session_id FROM transcript_events${only ? ' WHERE session_id = ?' : ''}`).all(...(only ? [only] : []));
    const rows = db.prepare(`SELECT event_json${packed}, created_at FROM transcript_events WHERE session_id = ? ORDER BY seq`);
    const out = [];
    for (const { session_id: sid } of sessions) {
      const lines = [];
      for (const r of rows.iterate(sid)) {
        let raw = r.event_json;
        if (typeof raw !== 'string' && r.event_zstd && typeof zlib.zstdDecompressSync === 'function') {
          try {
            raw = zlib.zstdDecompressSync(r.event_zstd, { maxOutputLength: MAX_UNPACKED_BYTES }).toString('utf8');
          } catch {
            raw = null;
          }
        }
        const line = parseJson(raw);
        if (isObject(line)) lines.push({ line, at: isoTime(r.created_at) });
      }
      for (const r of messageLines(lines, String(sid), { withText, withNotes, toolCall, tools: PI_TOOLS, usageOf: piUsage })) out.push(r);
    }
    return out;
  });
}

/* ---------- Kimi CLI and Kimi Code (wire.jsonl) ---------- */

const KIMI_TOOLS = {
  tools: { write: ['WriteFile', 'Write'], edit: ['StrReplaceFile', 'Edit'], read: ['ReadFile', 'Read'], shell: ['Shell', 'Bash'] },
  args: { path: ['path', 'file_path'], content: ['content', 'new', 'new_string'], command: ['command'], workdir: ['cwd'] }
};

/** Kimi's edit tool holds its replacements in `edit`, one or a list: the text they write, together. */
function kimiArgs(raw, cwd) {
  const a = resolveArgs(raw, cwd, PATH_KEYS);
  if (!isObject(a) || a.edit === undefined) return a;
  const edits = (Array.isArray(a.edit) ? a.edit : [a.edit]).filter((e) => isObject(e) && typeof e.new === 'string');
  return { ...a, edits };
}

/** The folder a Kimi CLI session ran in: its folder's name is the hash of a path in `kimi.json`. */
function kimiFolder(sessionDir) {
  const about = readBeside(path.join(sessionDir, '..', '..', '..', 'kimi.json'), 4 * 1024 * 1024);
  const hash = path.basename(path.dirname(sessionDir));
  const hit = list(about?.work_dirs).find((d) => isObject(d) && typeof d.path === 'string' && createHash('md5').update(d.path).digest('hex') === hash);
  return absolute(hit?.path);
}

/** Parts of one note, joined as they were streamed. */
const joinedNotes = (parts) => {
  const thought = notesIn([parts[0]])[0].kind === 'thought';
  return [noteOf(thought ? 'thought' : 'said', parts.map((p) => p.think ?? p.text ?? '').join(''))];
};

/** Kimi CLI's events, `{ timestamp, message: { type, payload } }`; a subagent's are left out. */
function readKimiWire(file, { withText, withNotes, toolCall }) {
  const dir = path.dirname(file);
  const sid = path.basename(dir);
  const cwd = kimiFolder(dir);
  const out = [];
  let open = null;
  const events = [];
  for (const line of jsonLinesOf(file)) {
    const type = line.message?.type;
    const p = isObject(line.message?.payload) ? line.message.payload : {};
    const at = isoTime(line.timestamp);
    if (type === 'TurnBegin' || type === 'SteerInput') events.push({ at, text: said(personText(p.user_input), withText) });
    else if (type === 'ContentPart' && withNotes) {
      const notes = notesIn([p]);
      const last = events.at(-1);
      // Written as it came in: parts of one kind after another are one note
      if (last?.notes && notes.length === 1 && last.notes[0].kind === notes[0].kind) last.raw.push(p);
      else if (notes.length) events.push({ at, notes, raw: [p] });
    } else if (type === 'ToolCall' || type === 'ToolCallRequest') {
      const fn = isObject(p.function) ? p.function : p;
      open = { at, name: fn.name, args: typeof fn.arguments === 'string' ? fn.arguments : '', id: p.id };
      events.push(open);
    } else if (type === 'ToolCallPart' && open && typeof p.arguments_part === 'string') open.args += p.arguments_part;
    else if (type === 'ToolResult' && p.return_value?.is_error === true) events.push({ failed: p.tool_call_id });
    else if (type === 'StatusUpdate' && isObject(p.token_usage)) events.push({ at, usage: p.token_usage });
  }
  const failed = new Set(events.filter((e) => e.failed).map((e) => e.failed));
  for (const e of events) {
    if (e.text !== undefined) out.push(userRecord(sid, e.at, cwd, e.text));
    else if (e.name) out.push(assistantRecord(sid, e.at, cwd, { calls: [{ name: e.name, args: kimiArgs(e.args, cwd), callId: e.id }], toolCall, tools: KIMI_TOOLS, failed }));
    else if (e.notes) out.push(assistantRecord(sid, e.at, cwd, { notes: joinedNotes(e.raw) }));
    else if (e.usage) out.push(assistantRecord(sid, e.at, cwd, { usage: { input: num(e.usage.input_other) + num(e.usage.input_cache_creation), output: num(e.usage.output), cacheRead: num(e.usage.input_cache_read) }, toolCall, tools: KIMI_TOOLS }));
  }
  return out.filter(Boolean);
}

/** Kimi Code's events of a session's main agent, in `<session>/agents/main/wire.jsonl`. */
function readKimiCode(file, { withText, withNotes, toolCall }) {
  const session = path.dirname(path.dirname(path.dirname(file)));
  const about = readBeside(path.join(session, 'state.json')) || {};
  const sid = path.basename(session);
  const cwd = absolute(about.cwd) || absolute(about.workDir);
  let model = null;
  const out = [];
  for (const line of jsonLinesOf(file)) {
    const at = isoTime(line.time) || isoTime(about.createdAt);
    if (line.type === 'turn.prompt' || line.type === 'turn.steer') out.push(userRecord(sid, at, cwd, said(personText(line.input), withText)));
    else if (line.type === 'llm.request') model = typeof line.model === 'string' ? line.model : model;
    else if (withNotes && line.type === 'context.append_loop_event' && line.event?.type === 'content.part') out.push(assistantRecord(sid, at, cwd, { notes: notesIn([line.event.part]) }));
    else if (line.type === 'context.append_loop_event' && line.event?.type === 'tool.call') out.push(assistantRecord(sid, at, cwd, { calls: [{ name: line.event.name, args: kimiArgs(line.event.args, cwd) }], model, toolCall, tools: KIMI_TOOLS }));
    else if (line.type === 'usage.record' && isObject(line.usage)) {
      const u = line.usage;
      out.push(assistantRecord(sid, at, cwd, { usage: { input: num(u.inputOther) + num(u.inputCacheCreation), output: num(u.output), cacheRead: num(u.inputCacheRead) }, model: line.model || model, toolCall, tools: KIMI_TOOLS }));
    }
  }
  return out.filter(Boolean);
}

/* ---------- Mistral Vibe (messages.jsonl beside meta.json) ---------- */

const VIBE_TOOLS = {
  tools: { write: ['write_file'], edit: ['edit', 'search_replace'], read: ['read_file', 'read'], shell: ['bash'] },
  args: { path: ['file_path', 'path'], content: ['content', 'new_string'], command: ['command'], workdir: ['cwd'] }
};

/** Vibe's messages have no times: the first takes the session's start, the last its end. */
function readVibe(file, { withText, withNotes, toolCall }) {
  const about = readBeside(path.join(path.dirname(file), 'meta.json')) || {};
  const sid = typeof about.session_id === 'string' && about.session_id ? about.session_id : path.basename(path.dirname(file));
  const cwd = absolute(about.environment?.working_directory);
  const out = [];
  for (const m of jsonLinesOf(file)) {
    const at = isoTime(m.timestamp);
    if (m.role === 'user' && m.injected !== true) out.push(userRecord(sid, at, cwd, said(personText(typeof m.input_text === 'string' && m.input_text ? m.input_text : m.content), withText)));
    else if (m.role === 'assistant') {
      const calls = list(m.tool_calls).filter((c) => isObject(c) && isObject(c.function)).map((c) => ({ name: c.function.name, args: resolveArgs(c.function.arguments, cwd, PATH_KEYS) }));
      out.push(assistantRecord(sid, at, cwd, { calls, toolCall, tools: VIBE_TOOLS, notes: withNotes ? [...notesIn(m.reasoning_content, 'thought'), ...notesIn(m.content)] : null }));
    }
  }
  const records = out.filter(Boolean);
  if (records.length) {
    const start = isoTime(about.start_time);
    const end = isoTime(about.end_time) || start;
    records[0].timestamp ||= start;
    records[records.length - 1].timestamp ||= end;
    const s = isObject(about.stats) ? about.stats : {};
    const total = assistantRecord(sid, end, cwd, { usage: { input: num(s.session_prompt_tokens), output: num(s.session_completion_tokens) }, model: about.config?.active_model, toolCall, tools: VIBE_TOOLS });
    if (total) records.push(total);
  }
  return records;
}

/* ---------- Grok's command line (updates.jsonl beside summary.json) ---------- */

/** What a tool call of the protocol does, by its kind. */
const ACP_KINDS = { tools: { write: ['write', 'write_file', 'create_file'], edit: ['edit', 'edit_file', 'search_replace'], read: ['read', 'read_file'], shell: ['execute', 'bash', 'run_terminal_cmd'] } };
const ACP_KNOWN = new Set(Object.values(ACP_KINDS.tools).flat());
/** A tool's name. A title written for people (`Read src/a.js`) can hold a path or a command: its kind stands for it. */
const acpName = (u) => {
  const title = typeof u.title === 'string' && /^[A-Za-z][\w.:-]{0,79}$/.test(u.title) ? u.title : null;
  const kind = typeof u.kind === 'string' && /^\w{1,40}$/.test(u.kind) ? u.kind : null;
  // A name not known here still says by its kind what it does
  return title && (ACP_KNOWN.has(title.toLowerCase()) || !ACP_KNOWN.has(kind)) ? title : kind || title || 'tool';
};

/** A line an update of the Agent Client Protocol: the person's message in parts, tool calls by name. */
function readGrok(file, { withText, withNotes, toolCall }) {
  const about = readBeside(path.join(path.dirname(file), 'summary.json')) || {};
  const info = isObject(about.info) ? about.info : {};
  const sid = typeof info.id === 'string' && info.id ? info.id : path.basename(path.dirname(file));
  const cwd = absolute(info.cwd);
  const updates = [...jsonLinesOf(file)].map((line) => ({ u: line.params?.update, at: isoTime(line.timestamp) || isoTime(line.params?._meta?.timestamp) })).filter(({ u }) => isObject(u));
  const failed = new Set(updates.filter(({ u }) => u.sessionUpdate === 'tool_call_update' && u.status === 'failed').map(({ u }) => u.toolCallId));
  const out = [];
  let words = [];
  let saidAt = null;
  const flush = () => {
    const text = personText(words.join(''));
    if (words.length) out.push(userRecord(sid, saidAt, cwd, said(text, withText)));
    words = [];
  };
  // What the AI wrote comes in pieces, like the person's message
  let streamed = null;
  const told = () => {
    if (streamed) out.push(assistantRecord(sid, streamed.at, cwd, { notes: [noteOf(streamed.kind, streamed.parts.join(''))].filter((n) => n.text) }));
    streamed = null;
  };
  for (const { u, at } of updates) {
    if (u.sessionUpdate === 'user_message_chunk') {
      told();
      if (!words.length) saidAt = at;
      if (typeof u.content?.text === 'string') words.push(u.content.text);
      continue;
    }
    flush();
    if (/^agent_(thought|message)_chunk$/.test(u.sessionUpdate)) {
      if (!withNotes || typeof u.content?.text !== 'string') continue;
      const kind = u.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'said';
      if (streamed && streamed.kind !== kind) told();
      streamed ||= { kind, at, parts: [] };
      streamed.parts.push(u.content.text);
      continue;
    }
    told();
    if (u.sessionUpdate === 'tool_call') out.push(assistantRecord(sid, at, cwd, { calls: [{ name: acpName(u), args: resolveArgs(u.rawInput, cwd, PATH_KEYS), callId: u.toolCallId }], toolCall, tools: ACP_KINDS, failed }));
    else if (u.sessionUpdate === 'turn_completed' && isObject(u.usage)) out.push(assistantRecord(sid, at, cwd, { usage: { input: num(u.usage.inputTokens), output: num(u.usage.outputTokens), cacheRead: num(u.usage.cachedReadTokens) }, toolCall }));
  }
  told();
  flush();
  const records = out.filter(Boolean);
  if (records.length) {
    records[0].timestamp ||= isoTime(about.created_at);
    records[records.length - 1].timestamp ||= isoTime(about.updated_at) || isoTime(about.last_active_at);
  }
  return records;
}

/* ---------- OpenHands (base_state.json beside events/) ---------- */

const OPENHANDS_TOOLS = {
  tools: {
    write: ['file_editor:create', 'str_replace_editor:create'],
    edit: ['file_editor:str_replace', 'file_editor:insert', 'str_replace_editor:str_replace', 'str_replace_editor:insert'],
    read: ['file_editor:view', 'str_replace_editor:view'],
    shell: ['terminal', 'execute_bash']
  },
  args: { path: ['path'], content: ['file_text', 'new_str'], command: ['command'] }
};

/** An OpenHands conversation: a file an event, in the `events` folder beside its state. */
function readOpenhands(file, { withText, withNotes, toolCall }) {
  const dir = path.dirname(file);
  const about = readBeside(file) || {};
  const sid = path.basename(dir);
  const cwd = absolute(about.workspace?.working_dir);
  let names = [];
  try {
    names = fs.readdirSync(path.join(dir, 'events'), { withFileTypes: true }).filter((e) => e.isFile() && /^event-\d+-.+\.json$/.test(e.name)).map((e) => e.name).sort().slice(0, MAX_EVENT_FILES);
  } catch {
    return [];
  }
  const kept = [];
  const failed = new Set();
  for (const name of names) {
    const e = readBeside(path.join(dir, 'events', name));
    if (!e) continue;
    const at = isoTime(e.timestamp);
    if (e.source === 'user' && isObject(e.llm_message)) kept.push({ at, text: said(personText(e.llm_message.content), withText) });
    else if (e.source === 'agent' && typeof e.tool_name === 'string' && (isObject(e.action) || isObject(e.tool_call))) {
      const a = isObject(e.action) ? e.action : parseJson(e.tool_call.arguments ?? e.tool_call.function?.arguments);
      kept.push({ at, notes: withNotes ? [...notesIn(e.reasoning_content, 'thought'), ...notesIn(e.thought)] : null, id: e.tool_call_id, name: /editor$/.test(e.tool_name) && typeof a?.command === 'string' ? `${e.tool_name}:${a.command}` : e.tool_name, args: resolveArgs(a, cwd, PATH_KEYS) });
    } else if (withNotes && e.source === 'agent' && isObject(e.llm_message)) kept.push({ at, notes: [...notesIn(e.llm_message.reasoning_content, 'thought'), ...notesIn(e.llm_message.content)] });
    else if (e.tool_call_id && (e.observation?.is_error === true || typeof e.error === 'string')) failed.add(e.tool_call_id);
  }
  return kept
    .map((k) => (k.name || k.notes ? assistantRecord(sid, k.at, cwd, { notes: k.notes, calls: k.name ? [{ name: k.name, args: k.args, callId: k.id }] : [], model: about.agent?.llm?.model, toolCall, tools: OPENHANDS_TOOLS, failed }) : userRecord(sid, k.at, cwd, k.text)))
    .filter(Boolean);
}

/* ---------- Augment's Auggie (sessions/<id>.json) ---------- */

const AUGGIE_TOOLS = {
  tools: { write: ['save-file'], edit: ['str-replace-editor', 'apply_patch'], read: ['view'], shell: ['launch-process'] },
  args: { path: ['path', 'file_path'], content: ['file_content', 'new_str_1', 'new_str'], command: ['command'], workdir: ['cwd'] }
};

/** Auggie numbers the parts of an edit (`old_str_1`, `new_str_1`, …): as a list of parts. */
function auggieArgs(raw, cwd) {
  const a = resolveArgs(raw, cwd, PATH_KEYS);
  if (!isObject(a)) return a;
  const parts = Object.keys(a).map((k) => /^new_str_(\d+)$/.exec(k)?.[1]).filter(Boolean).sort((x, y) => x - y);
  return parts.length ? { ...a, edits: parts.map((n) => ({ old_str: a[`old_str_${n}`], new_str: a[`new_str_${n}`] })) } : a;
}

/** A reply's thoughts and its text: from its parts, else the text kept beside them. */
function auggieNotes(x) {
  const parts = list(x.response_nodes).filter(isObject).map((n) => (isObject(n.thinking) ? { type: 'thinking', ...n.thinking } : isObject(n.tool_use) ? { type: 'tool_use' } : typeof n.content === 'string' ? n.content : null));
  const notes = notesIn(parts);
  return notes.some((n) => n.kind === 'said') ? notes : [...notes, ...notesIn(x.response_text).map((n) => ({ ...n, before: 0 }))].sort((a, b) => a.before - b.before);
}

/** `chatHistory`: an exchange holds what was asked and the reply's parts, its tool calls among them. */
function readAuggie(file, { withText, withNotes, toolCall }) {
  const root = readBeside(file);
  if (!root) return [];
  const sid = typeof root.sessionId === 'string' && root.sessionId ? root.sessionId : stemOf(file);
  const turns = list(root.chatHistory).filter(isObject).map((h) => ({ x: isObject(h.exchange) ? h.exchange : h, at: isoTime(h.finishedAt) }));
  const failed = new Set();
  for (const { x } of turns) for (const n of list(x.request_nodes)) if (n?.tool_result_node?.is_error === true) failed.add(n.tool_result_node.tool_use_id);
  const out = [];
  let cwd = null;
  turns.forEach(({ x, at }, i) => {
    // The folder it worked in, told with what was asked: that path only
    for (const n of list(x.request_nodes)) {
      const at0 = n?.ide_state_node?.workspace_folders?.[0];
      const dir = at0?.repository_root ?? at0?.folder_root;
      if (typeof dir === 'string' && path.isAbsolute(dir)) cwd = dir;
    }
    const time = at || (i === 0 ? isoTime(root.created) : null);
    const asked = typeof x.request_message === 'string' && x.request_message ? x.request_message : list(x.request_nodes).map((n) => (typeof n?.text_node?.content === 'string' ? n.text_node.content : '')).filter(Boolean).join('\n');
    out.push(userRecord(sid, time, cwd, said(personText(asked), withText)));
    const uses = list(x.response_nodes).map((n) => n?.tool_use).filter(isObject);
    out.push(assistantRecord(sid, time, cwd, { calls: uses.map((u) => ({ name: u.tool_name, args: auggieArgs(u.input_json, cwd), callId: u.tool_use_id })), toolCall, tools: AUGGIE_TOOLS, failed, notes: withNotes ? auggieNotes(x) : null }));
  });
  const records = out.filter(Boolean);
  if (records.length) records[records.length - 1].timestamp ||= isoTime(root.modified);
  return records;
}

/* ---------- CodeBuddy (projects/<folder>/<id>.jsonl) ---------- */

/** A line an item: `{ type: 'message', role, content }` or `{ type: 'function_call', name, arguments }`. */
function readCodebuddy(file, { withText, withNotes, toolCall }) {
  const sid = stemOf(file);
  const out = [];
  let cwd = null;
  for (const line of jsonLinesOf(file)) {
    const about = isObject(line.providerData) ? line.providerData : {};
    cwd = absolute(line.cwd) || cwd;
    const at = isoTime(line.timestamp) || isoTime(line.createdAt);
    if (line.type === 'message' && line.role === 'user') {
      if (about.isMeta === true || about.isCompactInternal === true || about.isSubAgent === true) continue;
      out.push(userRecord(sid, at, cwd, said(personText(line.content), withText)));
    } else if (withNotes && (line.type === 'reasoning' || (line.type === 'message' && line.role === 'assistant'))) out.push(assistantRecord(sid, at, cwd, { notes: notesIn(line.type === 'reasoning' ? [line] : line.content) }));
    else if (line.type === 'function_call') out.push(assistantRecord(sid, at, cwd, { calls: [{ name: line.name, args: resolveArgs(line.arguments, cwd, PATH_KEYS) }], model: about.model, toolCall }));
  }
  return out.filter(Boolean);
}

/* ---------- Hermes Agent (state.db) ---------- */

const HERMES_TOOLS = {
  tools: { write: ['write_file'], edit: ['patch'], read: ['read_file'], shell: ['terminal'] },
  args: { path: ['path', 'file_path'], content: ['content', 'new_string'], command: ['command'], workdir: ['workdir', 'cwd'] }
};

/** Hermes's `sessions` and `messages`: a user message's text, a reply's `tool_calls`, never its text. */
function readHermesDb(file, { withText, withNotes, sessionId: only, toolCall }) {
  return withDatabase(file, (db) => {
    const tables = tablesOf(db);
    if (!tables.has('sessions') || !tables.has('messages')) return [];
    const sc = columnsOf(db, 'sessions');
    const mc = columnsOf(db, 'messages');
    const col = (set, c) => (set.has(c) ? c : `NULL AS ${c}`);
    const where = only ? ' WHERE id = ?' : '';
    const param = only ? [only] : [];
    const sessions = new Map(
      db.prepare(`SELECT id, ${['cwd', 'model', 'started_at', 'ended_at', 'input_tokens', 'output_tokens', 'cache_read_tokens'].map((c) => col(sc, c)).join(', ')} FROM sessions${where}`).all(...param).map((s) => [s.id, s])
    );
    const text = withText ? 'content' : "CASE WHEN length(content) > 0 THEN '-' END";
    const out = [];
    const last = new Map();
    for (const m of db.prepare(
      `SELECT session_id, role, CASE WHEN role = 'user' THEN ${text} END AS text, CASE WHEN role = 'assistant' THEN tool_calls END AS calls, ${col(mc, 'timestamp')}${withNotes ? `, CASE WHEN role = 'assistant' THEN content END AS reply, ${col(mc, 'reasoning')}` : ''}
       FROM messages WHERE role IN ('user', 'assistant')${only ? ' AND session_id = ?' : ''} ORDER BY session_id, ${mc.has('timestamp') ? 'timestamp, ' : ''}rowid`
    ).all(...param)) {
      const s = sessions.get(m.session_id);
      if (!s) continue;
      const cwd = absolute(s.cwd);
      const at = isoTime(m.timestamp) || isoTime(s.started_at);
      const r = m.role === 'user'
        ? userRecord(s.id, at, cwd, personText(m.text))
        : assistantRecord(s.id, at, cwd, { calls: list(parseJson(m.calls)).filter((c) => isObject(c) && isObject(c.function)).map((c) => ({ name: c.function.name, args: resolveArgs(c.function.arguments, cwd, PATH_KEYS) })), model: s.model, toolCall, tools: HERMES_TOOLS, notes: withNotes ? [...notesIn(m.reasoning, 'thought'), ...notesIn(m.reply)] : null });
      if (!r) continue;
      out.push(r);
      last.set(s.id, at);
    }
    // Token counts are kept for a session as a whole: they go with its last message
    for (const [id, at] of last) {
      const s = sessions.get(id);
      const total = assistantRecord(id, at, absolute(s.cwd), { usage: { input: num(s.input_tokens), output: num(s.output_tokens), cacheRead: num(s.cache_read_tokens) }, model: s.model, toolCall, tools: HERMES_TOOLS });
      if (total) out.push(total);
    }
    return out;
  });
}

/* ---------- Ollama's app (db.sqlite) ---------- */

/** The chats of Ollama's own window: what the person wrote and the names of the tools called. */
function readOllamaDb(file, { withText, withNotes, sessionId: only, toolCall }) {
  return withDatabase(file, (db) => {
    const tables = tablesOf(db);
    if (!tables.has('chats') || !tables.has('messages')) return [];
    const mc = columnsOf(db, 'messages');
    if (!['chat_id', 'role', 'content', 'created_at'].every((c) => mc.has(c))) return [];
    const calls = new Map();
    const tc = tables.has('tool_calls') ? columnsOf(db, 'tool_calls') : new Set();
    if (tc.has('message_id') && tc.has('function_name')) {
      for (const c of db.prepare('SELECT message_id, function_name AS name FROM tool_calls ORDER BY rowid').all()) {
        if (!calls.has(c.message_id)) calls.set(c.message_id, []);
        calls.get(c.message_id).push({ name: c.name });
      }
    }
    const text = withText ? 'content' : "CASE WHEN length(content) > 0 THEN '-' END";
    return db
      .prepare(
        `SELECT id, chat_id, role, created_at, ${mc.has('model_name') ? 'model_name' : 'NULL'} AS model, CASE WHEN role = 'user' THEN ${text} END AS text${withNotes ? `, CASE WHEN role = 'assistant' THEN content END AS reply, ${mc.has('thinking') ? 'thinking' : 'NULL AS thinking'}` : ''}
         FROM messages WHERE role IN ('user', 'assistant')${only ? ' AND chat_id = ?' : ''} ORDER BY chat_id, created_at, rowid`
      )
      .all(...(only ? [only] : []))
      .map((m) => {
        const sid = String(m.chat_id);
        const at = isoTime(m.created_at);
        return m.role === 'user' ? userRecord(sid, at, null, m.text) : assistantRecord(sid, at, null, { calls: calls.get(m.id) || [], model: m.model, toolCall, notes: withNotes ? [...notesIn(m.thinking, 'thought'), ...notesIn(m.reply)] : null });
      })
      .filter(Boolean);
  });
}

const one = (read) => Object.freeze({ many: false, read });
const many = (read) => Object.freeze({ many: true, read });

export const TOOL_READERS = Object.freeze({
  'zed-threads': many(readZedThreads),
  'warp-db': many(readWarpDb),
  'kiro-cli': one(readKiroCli),
  'kiro-editor': one(readKiroEditor),
  'droid-jsonl': one(readDroid),
  'pi-jsonl': one(readPi),
  'openclaw-db': many(readOpenclawDb),
  'kimi-wire': one(readKimiWire),
  'kimi-code': one(readKimiCode),
  'vibe-jsonl': one(readVibe),
  'grok-updates': one(readGrok),
  'openhands-events': one(readOpenhands),
  'auggie-json': one(readAuggie),
  'codebuddy-jsonl': one(readCodebuddy),
  'hermes-db': many(readHermesDb),
  'ollama-db': many(readOllamaDb)
});
