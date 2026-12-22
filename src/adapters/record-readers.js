/**
 * Readers for session records that a definition cannot describe field by field: a database
 * holding many sessions, or a log of changes to one object. A definition names one of these by
 * its name (`container: "reader"`, `reader: "<name>"`) and says only where the files are; what
 * is read is fixed here, in code (AGENTS.md rules 3 and 6).
 *
 * Every reader gives Claude-shaped records, as record-formats.js does for definitions: the
 * person's text (only with `withText`), and tool calls by name with only the arguments
 * genericToolCall keeps (a path, the text a write carries, a command). The AI's text, its
 * thinking and tool results are never read: from a database, SQL takes out only the fields
 * named here (`json_extract`), so the rest of a row never reaches this process.
 *
 * Databases are opened read-only and closed before the reader returns.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const MAX_LOG_BYTES = 64 * 1024 * 1024;

function isoTime(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === 'string') {
    if (/^\d+$/.test(v)) return isoTime(Number(v));
    // SQLite's CURRENT_TIMESTAMP: UTC without a zone
    const s = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(v) ? `${v.replace(' ', 'T')}Z` : v;
    const t = Date.parse(s);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  return null;
}

function parseJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** A path a tool call names, made absolute against the session's folder when it is relative. */
function resolveArgs(args, dir, keys) {
  const a = parseJson(args);
  if (!a || typeof a !== 'object' || Array.isArray(a)) return a;
  if (!dir || !path.isAbsolute(dir)) return a;
  const out = { ...a };
  for (const k of keys) if (typeof out[k] === 'string' && out[k] && !path.isAbsolute(out[k]) && !/^[a-z][a-z0-9+.-]*:/i.test(out[k])) out[k] = path.join(dir, out[k]);
  return out;
}

function withDatabase(file, fn) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    return fn(db);
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      /* closed */
    }
  }
}

const tablesOf = (db) => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
/** A JSON column that is not valid JSON is read as empty, so one bad row does not stop the query. */
const json = (col, empty = '{}') => `(CASE WHEN json_valid(${col}) THEN ${col} ELSE '${empty}' END)`;

function userRecord(sessionId, timestamp, cwd, text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) return null;
  return { sessionId, timestamp, ...(cwd ? { cwd } : {}), type: 'user', message: { role: 'user', content: t } };
}

function assistantRecord(sessionId, timestamp, cwd, { calls = [], usage = null, model = null, toolCall, tools, failed = new Set() }) {
  const content = [];
  const failedToolIds = [];
  calls.forEach((c, i) => {
    if (typeof c.name !== 'string' || !c.name) return;
    const id = `${sessionId}:${timestamp || ''}:${content.length}:${i}`;
    content.push({ type: 'tool_use', id, ...toolCall(c.name, c.args, tools) });
    if (c.failed || (c.callId && failed.has(c.callId))) failedToolIds.push(id);
  });
  const u = usage && (usage.input > 0 || usage.output > 0 || usage.cacheRead > 0)
    ? { input_tokens: Math.max(0, usage.input || 0), output_tokens: Math.max(0, usage.output || 0), ...(usage.cacheRead > 0 ? { cache_read_input_tokens: usage.cacheRead } : {}) }
    : null;
  if (!content.length && !u) return null;
  return {
    sessionId,
    timestamp,
    ...(cwd ? { cwd } : {}),
    type: 'assistant',
    message: { role: 'assistant', ...(typeof model === 'string' && model.length <= 120 ? { model } : {}), ...(u ? { usage: u } : {}), content },
    failedToolIds
  };
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/* ---------- OpenCode and Kilo Code 7 (opencode.db, kilo.db) ---------- */

const OPENCODE_TOOLS = {
  tools: { write: ['write'], edit: ['edit', 'multiedit'], read: ['read'], shell: ['shell', 'bash'] },
  args: { path: ['path', 'filePath'], content: ['content', 'newString'], command: ['command'], workdir: ['workdir'] }
};

/**
 * OpenCode's database (anomalyco/opencode): the V2 tables (`session_v2`, `session_message`,
 * `session_part`, 2.x) and the V1 tables (`session`, `message`, `part`, 1.2 to 1.19, which V2
 * copies and leaves in place; a V1 session also in V2 is read once). Kilo Code 7 keeps the V1
 * tables in `kilo.db`. The person's text is a user message's `text` (V2) or its text parts that
 * the app did not add itself (V1); tool calls are tool parts' name and `state.input`.
 */
function readOpencode(file, { withText, sessionId: only, toolCall }) {
  return withDatabase(file, (db) => {
    const tables = tablesOf(db);
    const out = [];
    const seen = new Set();
    const pick = (sql, params) => db.prepare(sql).all(...params);
    const where = (col) => (only ? ` AND ${col} = ?` : '');
    const param = only ? [only] : [];
    const tools = OPENCODE_TOOLS;
    const pathKeys = ['path', 'filePath', 'workdir'];

    if (tables.has('session_v2') && tables.has('session_message')) {
      const sessions = new Map(pick(`SELECT id, directory, time_created FROM session_v2 WHERE 1 = 1${where('id')}`, param).map((s) => [s.id, s]));
      for (const id of sessions.keys()) seen.add(id);
      const calls = new Map();
      if (tables.has('session_part')) {
        for (const p of pick(
          `SELECT message_id, json_extract(${json('data')}, '$.name') AS name, json_extract(${json('data')}, '$.state.input') AS input, json_extract(${json('data')}, '$.state.status') AS status
           FROM session_part WHERE type = 'tool'${where('session_id')} ORDER BY message_id, ordinal`,
          param
        )) {
          if (!calls.has(p.message_id)) calls.set(p.message_id, []);
          calls.get(p.message_id).push(p);
        }
      }
      // Older V2 rows keep their parts inside the message
      for (const p of pick(
        `SELECT m.id AS message_id, json_extract(j.value, '$.name') AS name, json_extract(j.value, '$.state.input') AS input, json_extract(j.value, '$.state.status') AS status
         FROM session_message m, json_each(${json('m.data')}, '$.content') j
         WHERE m.type = 'assistant' AND json_extract(j.value, '$.type') = 'tool'${where('m.session_id')}`,
        param
      )) {
        if (calls.has(p.message_id) && !calls.get(p.message_id).inline) continue;
        if (!calls.has(p.message_id)) calls.set(p.message_id, Object.assign([], { inline: true }));
        calls.get(p.message_id).push(p);
      }
      const text = withText ? `json_extract(${json('data')}, '$.text')` : `CASE WHEN length(json_extract(${json('data')}, '$.text')) > 0 THEN '-' END`;
      for (const m of pick(
        `SELECT id, session_id, type, time_created, ${text} AS text,
           json_extract(${json('data')}, '$.tokens.input') AS ti, json_extract(${json('data')}, '$.tokens.output') AS tout,
           json_extract(${json('data')}, '$.tokens.cache.read') AS tcr, json_extract(${json('data')}, '$.model.id') AS model
         FROM session_message WHERE type IN ('user', 'assistant')${where('session_id')} ORDER BY session_id, seq`,
        param
      )) {
        const s = sessions.get(m.session_id);
        const dir = s && typeof s.directory === 'string' && s.directory ? s.directory : null;
        const time = isoTime(m.time_created) || (s && isoTime(s.time_created));
        const cwd = dir && path.isAbsolute(dir) ? dir : null;
        const r = m.type === 'user'
          ? userRecord(m.session_id, time, cwd, m.text)
          : assistantRecord(m.session_id, time, cwd, {
              calls: (calls.get(m.id) || []).map((c) => ({ name: c.name, args: resolveArgs(c.input, cwd, pathKeys), failed: c.status === 'error' })),
              usage: { input: num(m.ti), output: num(m.tout), cacheRead: num(m.tcr) },
              model: m.model,
              toolCall,
              tools
            });
        if (r) out.push(r);
      }
    }

    if (tables.has('session') && tables.has('message')) {
      const sessions = new Map(pick(`SELECT id, directory, time_created FROM session WHERE 1 = 1${where('id')}`, param).filter((s) => !seen.has(s.id)).map((s) => [s.id, s]));
      if (sessions.size) {
        const texts = new Map();
        const calls = new Map();
        if (tables.has('part')) {
          const text = withText ? `json_extract(${json('p.data')}, '$.text')` : `CASE WHEN length(json_extract(${json('p.data')}, '$.text')) > 0 THEN '-' END`;
          for (const p of pick(
            `SELECT p.message_id, ${text} AS text FROM part p JOIN message m ON m.id = p.message_id
             WHERE json_extract(${json('p.data')}, '$.type') = 'text' AND json_extract(${json('m.data')}, '$.role') = 'user'
               AND coalesce(json_extract(${json('p.data')}, '$.synthetic'), 0) = 0 AND coalesce(json_extract(${json('p.data')}, '$.ignored'), 0) = 0${where('p.session_id')}
             ORDER BY p.message_id, p.id`,
            param
          )) {
            if (typeof p.text !== 'string') continue;
            if (!texts.has(p.message_id)) texts.set(p.message_id, []);
            texts.get(p.message_id).push(p.text);
          }
          for (const p of pick(
            `SELECT message_id, json_extract(${json('data')}, '$.tool') AS name, json_extract(${json('data')}, '$.state.input') AS input, json_extract(${json('data')}, '$.state.status') AS status
             FROM part WHERE json_extract(${json('data')}, '$.type') = 'tool'${where('session_id')} ORDER BY message_id, id`,
            param
          )) {
            if (!calls.has(p.message_id)) calls.set(p.message_id, []);
            calls.get(p.message_id).push(p);
          }
        }
        for (const m of pick(
          `SELECT id, session_id, time_created, json_extract(${json('data')}, '$.role') AS role,
             json_extract(${json('data')}, '$.tokens.input') AS ti, json_extract(${json('data')}, '$.tokens.output') AS tout,
             json_extract(${json('data')}, '$.tokens.cache.read') AS tcr, json_extract(${json('data')}, '$.modelID') AS model,
             json_extract(${json('data')}, '$.path.cwd') AS pcwd
           FROM message WHERE 1 = 1${where('session_id')} ORDER BY session_id, time_created, id`,
          param
        )) {
          const s = sessions.get(m.session_id);
          if (!s) continue;
          const dirs = [s.directory, m.pcwd].filter((d) => typeof d === 'string' && d && path.isAbsolute(d));
          const cwd = dirs[0] || null;
          const time = isoTime(m.time_created) || isoTime(s.time_created);
          const r = m.role === 'user'
            ? userRecord(m.session_id, time, cwd, (texts.get(m.id) || []).join('\n'))
            : m.role === 'assistant'
              ? assistantRecord(m.session_id, time, cwd, {
                  calls: (calls.get(m.id) || []).map((c) => ({ name: c.name, args: resolveArgs(c.input, cwd, pathKeys), failed: c.status === 'error' })),
                  usage: { input: num(m.ti), output: num(m.tout), cacheRead: num(m.tcr) },
                  model: m.model,
                  toolCall,
                  tools
                })
              : null;
          if (r) out.push(r);
        }
      }
    }
    return out;
  });
}

/* ---------- Goose (sessions.db, and the older <id>.jsonl) ---------- */

const GOOSE_TOOLS = {
  tools: {
    write: ['write', 'developer__text_editor:write'],
    edit: ['edit', 'developer__text_editor:str_replace', 'developer__text_editor:insert'],
    read: ['developer__text_editor:view'],
    shell: ['shell', 'developer__shell']
  },
  args: { path: ['path'], content: ['content', 'after', 'file_text', 'new_str'], command: ['command'] }
};

/** Goose's older editor tool does what its `command` says: writing, editing or reading. */
function gooseCall(name, args) {
  const a = parseJson(args);
  const n = typeof name === 'string' && /(^|__)text_editor$/.test(name) && a && typeof a.command === 'string' ? `developer__text_editor:${a.command}` : name;
  return { name: n, args: a };
}

/**
 * Goose's database (block/goose, crates/goose/src/session/session_manager.rs): `sessions` and
 * `messages`, whose `content_json` items are read by type: a user message's `text` items (not
 * one the app hid from the person, `userVisible: false`, nor in a subagent's or hidden session),
 * an assistant message's `toolRequest` name and arguments, and only whether a tool response
 * failed.
 */
function readGooseDb(file, { withText, sessionId: only, toolCall }) {
  return withDatabase(file, (db) => {
    const tables = tablesOf(db);
    if (!tables.has('sessions') || !tables.has('messages')) return [];
    const param = only ? [only] : [];
    const where = (col) => (only ? ` AND ${col} = ?` : '');
    const sessions = new Map(db.prepare(`SELECT id, working_dir, created_at, session_type FROM sessions WHERE 1 = 1${where('id')}`).all(...param).map((s) => [s.id, s]));
    const items = `json_each(${json('m.content_json', '[]')}) j`;
    const failed = new Set(
      db.prepare(
        `SELECT json_extract(j.value, '$.id') AS id FROM messages m, ${items}
         WHERE m.role = 'user' AND json_extract(j.value, '$.type') = 'toolResponse'
           AND (json_extract(j.value, '$.toolResult.status') = 'error' OR json_extract(j.value, '$.toolResult.value.isError') = 1)${where('m.session_id')}`
      ).all(...param).map((r) => r.id)
    );
    const text = withText ? "json_extract(j.value, '$.text')" : "CASE WHEN length(json_extract(j.value, '$.text')) > 0 THEN '-' END";
    const rows = db.prepare(
      `SELECT m.id AS mid, m.session_id, m.role, m.created_timestamp AS t, json_extract(j.value, '$.type') AS type, ${text} AS text,
         coalesce(json_extract(${json('m.metadata_json')}, '$.userVisible'), 1) AS visible,
         json_extract(j.value, '$.id') AS cid, json_extract(j.value, '$.toolCall.status') AS status,
         json_extract(j.value, '$.toolCall.value.name') AS name, json_extract(j.value, '$.toolCall.value.arguments') AS args
       FROM messages m, ${items}
       WHERE ((m.role = 'user' AND json_extract(j.value, '$.type') = 'text') OR (m.role = 'assistant' AND json_extract(j.value, '$.type') = 'toolRequest'))${where('m.session_id')}
       ORDER BY m.session_id, m.id`
    ).all(...param);
    const out = [];
    let i = 0;
    while (i < rows.length) {
      const mid = rows[i].mid;
      const group = [];
      while (i < rows.length && rows[i].mid === mid) group.push(rows[i++]);
      const m = group[0];
      const s = sessions.get(m.session_id);
      const cwd = s && typeof s.working_dir === 'string' && path.isAbsolute(s.working_dir) ? s.working_dir : null;
      const time = isoTime(m.t) || (s && isoTime(s.created_at));
      let r = null;
      if (m.role === 'user') {
        const own = s && !['sub_agent', 'hidden'].includes(s.session_type);
        if (own && m.visible !== 0) r = userRecord(m.session_id, time, cwd, group.map((g) => g.text).filter((t) => typeof t === 'string').join('\n'));
      } else {
        r = assistantRecord(m.session_id, time, cwd, {
          calls: group.map((g) => ({ ...gooseCall(g.name, g.args), callId: g.cid, failed: g.status === 'error' })),
          toolCall,
          tools: GOOSE_TOOLS,
          failed
        });
      }
      if (r) out.push(r);
    }
    return out;
  });
}

function* jsonLinesOf(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size > MAX_LOG_BYTES) return;
  let body;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of body.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === 'object' && !Array.isArray(v)) yield v;
    } catch {
      /* a line cut short */
    }
  }
}

/** Goose's older session files: a first line about the session, then one message a line. */
function readGooseJsonl(file, { withText, toolCall }) {
  const sid = path.basename(file, path.extname(file));
  const out = [];
  let cwd = null;
  let first = true;
  const lines = [...jsonLinesOf(file)];
  const failed = new Set();
  for (const m of lines) {
    if (m.role !== 'user' || !Array.isArray(m.content)) continue;
    for (const c of m.content) {
      if (c && c.type === 'toolResponse' && (c.toolResult?.status === 'error' || c.toolResult?.value?.isError === true)) failed.add(c.id);
    }
  }
  for (const m of lines) {
    if (first && !Object.hasOwn(m, 'role')) {
      if (typeof m.working_dir === 'string' && path.isAbsolute(m.working_dir)) cwd = m.working_dir;
      first = false;
      continue;
    }
    first = false;
    const items = Array.isArray(m.content) ? m.content.filter((c) => c && typeof c === 'object') : [];
    const time = isoTime(m.created);
    let r = null;
    if (m.role === 'user') {
      if (m.metadata?.userVisible === false) continue;
      const text = items.filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
      r = userRecord(sid, time, cwd, withText ? text : text.trim() ? '-' : '');
    } else if (m.role === 'assistant') {
      const calls = items.filter((c) => c.type === 'toolRequest').map((c) => ({ ...gooseCall(c.toolCall?.value?.name, c.toolCall?.value?.arguments), callId: c.id, failed: c.toolCall?.status === 'error' }));
      r = assistantRecord(sid, time, cwd, { calls, toolCall, tools: GOOSE_TOOLS, failed });
    }
    if (r) out.push(r);
  }
  return out;
}

/* ---------- Antigravity's transcripts (brain/<id>/.system_generated/logs) ---------- */

const ANTIGRAVITY_TOOLS = {
  tools: {
    write: ['write_to_file', 'write_file'],
    edit: ['replace_file_content', 'multi_replace_file_content', 'edit_file'],
    read: ['view_file', 'read_file', 'view_file_outline'],
    shell: ['run_command']
  },
  args: { path: ['TargetFile', 'AbsolutePath', 'Path', 'FilePath', 'path'], content: ['CodeContent', 'ReplacementContent', 'Content', 'content'], command: ['CommandLine', 'command'], workdir: ['Cwd', 'cwd'] }
};

/** Steps that are neither a tool's result nor the person's: the app's own notes between them. */
const ANTIGRAVITY_NOT_RESULTS = new Set(['USER_INPUT', 'PLANNER_RESPONSE', 'CHECKPOINT', 'SYSTEM_MESSAGE', 'ERROR_MESSAGE', 'EPHEMERAL_MESSAGE', 'CONVERSATION_HISTORY', 'KNOWLEDGE_ARTIFACTS']);

/** A string argument some versions write as JSON inside the string (`"\"/a/b\""`), decoded once. */
function unquoted(v) {
  if (typeof v !== 'string' || v.length < 2 || v[0] !== '"' || v[v.length - 1] !== '"') return v;
  const inner = parseJson(v);
  return typeof inner === 'string' ? inner : v;
}

/** Only the arguments that are kept (a path, the text a write carries, a command, its folder). */
function antigravityArgs(raw) {
  const a = parseJson(raw);
  if (!a || typeof a !== 'object' || Array.isArray(a)) return {};
  const out = {};
  for (const names of Object.values(ANTIGRAVITY_TOOLS.args)) {
    for (const k of names) if (Object.hasOwn(a, k) && typeof a[k] === 'string') out[k] = unquoted(a[k]);
  }
  for (const k of ANTIGRAVITY_TOOLS.args.path) {
    if (typeof out[k] !== 'string' || !out[k].startsWith('file://')) continue;
    try {
      out[k] = fileURLToPath(out[k]);
    } catch {
      delete out[k];
    }
  }
  // Several replacements in one call: the text they write, together
  const chunks = parseJson(a.ReplacementChunks);
  if (out.ReplacementContent === undefined && Array.isArray(chunks)) {
    out.ReplacementContent = chunks.map((c) => (c && typeof c === 'object' ? unquoted(c.ReplacementContent) : null)).filter((t) => typeof t === 'string').join('\n');
  }
  return out;
}

/**
 * What the person typed in a USER_INPUT step: only what `<USER_REQUEST>` holds. The details the
 * app adds around it (open files, settings) are never taken: a step with tags of the app's but
 * no request gives nothing. The short transcript may cut the closing tag off.
 */
function antigravityRequest(content) {
  if (typeof content !== 'string') return '';
  const found = [...content.matchAll(/<USER_REQUEST>([\s\S]*?)(?:<\/USER_REQUEST>|(?=<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>)|$)/g)].map((m) => m[1].trim()).filter(Boolean);
  if (found.length) return found.join('\n');
  return /<\/?[A-Z][A-Z_]{3,}>/.test(content) ? '' : content.trim();
}

/** The conversation's ID: the folder that holds `.system_generated/logs/`, when it is one. */
function antigravityConversationId(file) {
  const id = path.basename(path.dirname(path.dirname(path.dirname(file))));
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

/**
 * Antigravity's own transcript of a conversation, `transcript_full.jsonl` or the shorter
 * `transcript.jsonl`: a step a line, `{ step_index, source, type, status, created_at, content,
 * tool_calls }`. Taken: the person's request of a USER_INPUT step, the names and kept arguments
 * of a PLANNER_RESPONSE's tool calls, its model, times, and whether a result step says ERROR.
 * Never the AI's text, its thinking or a result's content. Written from its documentation and
 * public descriptions; a field that is not there gives nothing. Steps may be written out of order
 * or again: the last line of a step counts.
 */
function readAntigravityTranscript(file, { withText, toolCall }) {
  const sid = antigravityConversationId(file);
  if (!sid) return [];
  const steps = new Map();
  const folders = new Map();
  let at = 0;
  for (const s of jsonLinesOf(file)) {
    at += 1;
    if (typeof s.type !== 'string') continue;
    const index = Number.isInteger(s.step_index) ? s.step_index : null;
    const step = { order: index ?? at, at, type: s.type, time: isoTime(s.created_at), error: s.status === 'ERROR' };
    if (s.type === 'USER_INPUT') {
      // The person's own input; anything another source put there is the app's
      if (s.source !== undefined && !/^USER/.test(String(s.source))) continue;
      const text = antigravityRequest(s.content);
      step.text = withText ? text : text ? '-' : '';
    } else if (s.type === 'PLANNER_RESPONSE') {
      step.model = typeof s.model === 'string' ? s.model : null;
      step.calls = (Array.isArray(s.tool_calls) ? s.tool_calls : [])
        .filter((c) => c && typeof c === 'object' && typeof c.name === 'string')
        .map((c) => ({ name: c.name, args: antigravityArgs(c.args) }));
      for (const c of step.calls) {
        const dir = c.args.Cwd || c.args.cwd;
        if (dir && path.isAbsolute(dir)) folders.set(dir, (folders.get(dir) || 0) + 1);
      }
    }
    steps.set(index === null ? `line:${at}` : index, step);
  }
  const ordered = [...steps.values()].sort((a, b) => a.order - b.order || a.at - b.at);
  // The folder most of its commands ran in
  const cwd = [...folders].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const out = [];
  ordered.forEach((step, i) => {
    let r = null;
    if (step.type === 'USER_INPUT') r = userRecord(sid, step.time, cwd, step.text);
    else if (step.type === 'PLANNER_RESPONSE') {
      const results = [];
      for (let k = i + 1; k < ordered.length && !['USER_INPUT', 'PLANNER_RESPONSE'].includes(ordered[k].type); k += 1) {
        if (!ANTIGRAVITY_NOT_RESULTS.has(ordered[k].type)) results.push(ordered[k]);
      }
      // Results name no call: they are matched in order, only when there is one for each
      const matched = results.length === step.calls.length;
      r = assistantRecord(sid, step.time, cwd, {
        calls: step.calls.map((c, n) => ({ ...c, failed: matched && results[n].error })),
        model: step.model,
        toolCall,
        tools: ANTIGRAVITY_TOOLS
      });
    }
    if (r) out.push(r);
  });
  return out;
}

/* ---------- VS Code's chat (GitHub Copilot Chat), .json and the .jsonl change log ---------- */

const VSCODE_CHAT_TOOLS = {
  tools: {
    write: ['create_file', 'copilot_createFile'],
    edit: ['replace_string_in_file', 'insert_edit_into_file', 'copilot_replaceString', 'copilot_insertEdit'],
    read: ['read_file', 'copilot_readFile'],
    shell: ['run_in_terminal']
  },
  args: { path: ['filePath'], content: ['content', 'newString', 'code'], command: ['command'] }
};

const CHAT_FOLDERS = new Set(['chatSessions', 'emptyWindowChatSessions', 'transferredChatSessions']);

/**
 * One request kept with only what is read later: its prompt (or a mark without text), times,
 * model, token counts, state, and its tool calls (from Copilot's record of them, else VS Code's
 * tool invocation parts). Parts that are not read become null, so a later change addressed by
 * index still lands on the part it names.
 */
function pruneRequest(req, withText) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) return null;
  const msg = req.message;
  const text = typeof msg === 'string' ? msg : msg && typeof msg.text === 'string' ? msg.text : '';
  const rounds = req.result?.metadata?.toolCallRounds;
  return {
    timestamp: req.timestamp,
    isSystemInitiated: req.isSystemInitiated === true,
    modelId: typeof req.modelId === 'string' ? req.modelId : undefined,
    promptTokens: req.promptTokens,
    completionTokens: req.completionTokens,
    message: { text: withText ? text : text.trim() ? '-' : '' },
    result: Array.isArray(rounds)
      ? { metadata: { toolCallRounds: rounds.map((r) => ({ toolCalls: (Array.isArray(r?.toolCalls) ? r.toolCalls : []).map((c) => ({ name: c?.name, arguments: c?.arguments, id: c?.id })) })) } }
      : {},
    response: (Array.isArray(req.response) ? req.response : []).map((p) =>
      p && p.kind === 'toolInvocationSerialized'
        ? {
            kind: p.kind,
            toolId: p.toolId,
            toolCallId: p.toolCallId,
            // Cut down again after a later change: what was kept stays
            failed: p.failed === true || Boolean(p.resultError) || p.resultDetails?.isError === true || p.isConfirmed?.type === 0 || p.isConfirmed === false,
            command: typeof p.command === 'string' ? p.command : p.toolSpecificData?.kind === 'terminal' ? p.toolSpecificData.commandLine?.original : undefined
          }
        : null
    )
  };
}

function setAt(root, keys, value) {
  let o = root;
  for (const k of keys.slice(0, -1)) {
    if (o[k] === null || typeof o[k] !== 'object') o[k] = typeof k === 'number' ? [] : {};
    o = o[k];
  }
  o[keys[keys.length - 1]] = value;
}

function getAt(root, keys) {
  let o = root;
  for (const k of keys) {
    if (o === null || typeof o !== 'object') return undefined;
    o = o[k];
  }
  return o;
}

/**
 * A session from VS Code's change log (chatSessionOperationLog.ts): `kind` 0 the whole object,
 * 1 set a value at a path, 2 push to an array at a path (after cutting it to `i`), 3 delete.
 * Requests are cut down after each change (pruneRequest), so the AI's text is not kept.
 */
function replayChatLog(file, withText) {
  let root = null;
  const prune = (r) => {
    if (r && Array.isArray(r.requests)) r.requests = r.requests.map((q) => pruneRequest(q, withText));
    return r;
  };
  for (const e of jsonLinesOf(file)) {
    const keys = Array.isArray(e.k) ? e.k.filter((k) => typeof k === 'string' || Number.isInteger(k)) : [];
    if (e.kind === 0) {
      root = prune(e.v && typeof e.v === 'object' ? { sessionId: e.v.sessionId, creationDate: e.v.creationDate, requests: e.v.requests } : null);
      continue;
    }
    if (!root || !keys.length || (Array.isArray(e.k) && keys.length !== e.k.length)) continue;
    if (keys[0] !== 'requests' && keys[0] !== 'sessionId' && keys[0] !== 'creationDate') continue;
    if (e.kind === 1) setAt(root, keys, e.v);
    else if (e.kind === 2) {
      let arr = getAt(root, keys);
      if (!Array.isArray(arr)) {
        arr = [];
        setAt(root, keys, arr);
      }
      if (Number.isInteger(e.i) && e.i >= 0) arr.length = Math.min(arr.length, e.i);
      if (Array.isArray(e.v)) arr.push(...e.v);
    } else if (e.kind === 3) {
      const parent = getAt(root, keys.slice(0, -1));
      if (parent && typeof parent === 'object') delete parent[keys[keys.length - 1]];
    }
    // The request this change touched, cut down again
    if (keys[0] === 'requests' && Array.isArray(root.requests)) {
      if (keys.length === 1) root.requests = root.requests.map((q) => pruneRequest(q, withText));
      else if (Number.isInteger(keys[1])) root.requests[keys[1]] = pruneRequest(root.requests[keys[1]], withText);
    }
  }
  return root;
}

/**
 * A chat session VS Code keeps for its chat view, where GitHub Copilot Chat works
 * (microsoft/vscode, chatSessionStore.ts): `<id>.json` (1.99 to 1.108) or the `<id>.jsonl`
 * change log (1.109 and later), in a workspace's `chatSessions` folder or the empty window's.
 * A request's `message.text` is the prompt (not a request the app started itself); tool calls
 * come from Copilot's own record of them (`result.metadata.toolCallRounds`), else from the tool
 * invocations in the response, by name.
 */
function readVscodeChat(file, { withText, toolCall }) {
  if (!CHAT_FOLDERS.has(path.basename(path.dirname(file)))) return [];
  let root;
  if (file.endsWith('.jsonl')) root = replayChatLog(file, withText);
  else {
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.size > MAX_LOG_BYTES) return [];
    const raw = parseJson((() => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    })());
    root = raw && typeof raw === 'object' ? { sessionId: raw.sessionId, creationDate: raw.creationDate, requests: Array.isArray(raw.requests) ? raw.requests.map((q) => pruneRequest(q, withText)) : null } : null;
  }
  if (!root || !Array.isArray(root.requests)) return [];
  const sid = typeof root.sessionId === 'string' && root.sessionId ? root.sessionId : path.basename(file, path.extname(file));
  const start = isoTime(root.creationDate);
  const out = [];
  for (const q of root.requests) {
    if (!q) continue;
    const time = isoTime(q.timestamp) || start;
    if (!q.isSystemInitiated) {
      const u = userRecord(sid, time, null, q.message.text);
      if (u) out.push(u);
    }
    const parts = q.response.filter(Boolean);
    const failed = new Set(parts.filter((p) => p.failed).map((p) => p.toolCallId));
    const rounds = q.result.metadata?.toolCallRounds || [];
    let calls = rounds.flatMap((r) => r.toolCalls).map((c) => ({ name: c.name, args: c.arguments, callId: c.id }));
    if (!calls.length) calls = parts.map((p) => ({ name: p.toolId, args: p.command ? { command: p.command } : null, callId: p.toolCallId }));
    const a = assistantRecord(sid, time, null, {
      calls,
      usage: { input: num(q.promptTokens), output: num(q.completionTokens) },
      model: q.modelId,
      toolCall,
      tools: VSCODE_CHAT_TOOLS,
      failed
    });
    if (a) out.push(a);
  }
  return out;
}

/**
 * The readers a definition can name. `many`: one file holds many sessions, told apart by the
 * records' session IDs (a database); otherwise a file is one session.
 */
export const RECORD_READERS = Object.freeze({
  'opencode-db': Object.freeze({ many: true, read: readOpencode }),
  'goose-db': Object.freeze({ many: true, read: readGooseDb }),
  'goose-jsonl': Object.freeze({ many: false, read: readGooseJsonl }),
  'vscode-chat': Object.freeze({ many: false, read: readVscodeChat }),
  // The app, its IDE and its CLI may each hold a copy: the one changed last is read
  'antigravity-transcript': Object.freeze({ many: false, newestFirst: true, read: readAntigravityTranscript })
});
