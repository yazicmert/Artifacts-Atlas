/**
 * Readers for session records that a definition cannot describe field by field: a database
 * holding many sessions, or a log of changes to one object. A definition names one of these by
 * its name (`container: "reader"`, `reader: "<name>"`) and says only where the files are; what
 * is read is fixed here, in code (AGENTS.md rules 3 and 6).
 *
 * Every reader gives Claude-shaped records, as record-formats.js does for definitions: the
 * person's text (only with `withText`), and tool calls by name with only the arguments
 * genericToolCall keeps (a path, the text a write carries, a command). Tool results are never
 * read, and the AI's own text and thinking only when asked for with `withNotes` (ai-notes.js: the
 * one prompt the user opens, for display): from a database, SQL takes out only the fields
 * named here (`json_extract`), so the rest of a row never reaches this process. Where a row can
 * only be read whole (Zed's packed threads, OpenClaw's event lines) it is parsed in memory, like a
 * line of a log, and these fields are taken from it at once (record-readers-tools.js).
 *
 * Databases are opened read-only and closed before the reader returns.
 */
import fs from 'node:fs';
import path from 'node:path';
import { workspaceFolderOf } from '../graph/belongs-to.js';
import { fileURLToPath } from 'node:url';
import { noteOf, notesIn } from './ai-notes.js';
import { IMAGE_ONLY_PROMPT, isPictureAlone } from '../provenance/picture-prompt.js';
import { MAX_LOG_BYTES, assistantRecord, isoTime, json, jsonLinesOf, num, parseJson, resolveArgs, tablesOf, userRecord, withDatabase } from './reader-helpers.js';
import { TOOL_READERS } from './record-readers-tools.js';
import { placeOfRanges } from '../insights/line-origins.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

/* ---------- OpenCode and Kilo Code 7 (opencode.db, kilo.db) ---------- */

const OPENCODE_TOOLS = {
  tools: { write: ['write'], edit: ['edit', 'multiedit', 'apply_patch', 'patch'], read: ['read'], shell: ['shell', 'bash'] },
  args: { path: ['path', 'filePath'], content: ['content', 'newString'], command: ['command'], workdir: ['workdir'] }
};

/** The notes of each message, from its parts in order. */
function partNotes(rows, into) {
  const parts = new Map();
  for (const p of rows) (parts.get(p.message_id) || parts.set(p.message_id, []).get(p.message_id)).push(p);
  for (const [id, list] of parts) into.set(id, notesIn(list));
}

/**
 * OpenCode's database (anomalyco/opencode): the V2 tables (`session_v2`, `session_message`,
 * `session_part`, 2.x) and the V1 tables (`session`, `message`, `part`, 1.2 to 1.19, which V2
 * copies and leaves in place; a V1 session also in V2 is read once). Kilo Code 7 keeps the V1
 * tables in `kilo.db`. The person's text is a user message's `text` (V2) or its text parts that
 * the app did not add itself (V1); tool calls are tool parts' name and `state.input`.
 */
function readOpencode(file, { withText, withNotes, sessionId: only, toolCall }) {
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
          `SELECT message_id, json_extract(${json('data')}, '$.name') AS name, json_extract(${json('data')}, '$.state.input') AS input, json_extract(${json('data')}, '$.state.status') AS status, json_extract(${json('data')}, '$.state.metadata.exit') AS exit
           FROM session_part WHERE type = 'tool'${where('session_id')} ORDER BY message_id, ordinal`,
          param
        )) {
          if (!calls.has(p.message_id)) calls.set(p.message_id, []);
          calls.get(p.message_id).push(p);
        }
      }
      // Older V2 rows keep their parts inside the message
      for (const p of pick(
        `SELECT m.id AS message_id, json_extract(j.value, '$.name') AS name, json_extract(j.value, '$.state.input') AS input, json_extract(j.value, '$.state.status') AS status, json_extract(j.value, '$.state.metadata.exit') AS exit
         FROM session_message m, json_each(${json('m.data')}, '$.content') j
         WHERE m.type = 'assistant' AND json_extract(j.value, '$.type') = 'tool'${where('m.session_id')}`,
        param
      )) {
        if (calls.has(p.message_id) && !calls.get(p.message_id).inline) continue;
        if (!calls.has(p.message_id)) calls.set(p.message_id, Object.assign([], { inline: true }));
        calls.get(p.message_id).push(p);
      }
      // Its text and thinking, each before the calls that came after it
      const notes = new Map();
      if (withNotes) {
        const value = (col) => `json_extract(${col}, '$.type') AS type, CASE WHEN json_extract(${col}, '$.type') <> 'tool' THEN json_extract(${col}, '$.text') END AS text`;
        const inParts = tables.has('session_part') ? pick(`SELECT message_id, type, CASE WHEN type <> 'tool' THEN json_extract(${json('data')}, '$.text') END AS text FROM session_part WHERE type IN ('text', 'reasoning', 'tool')${where('session_id')} ORDER BY message_id, ordinal`, param) : [];
        const inside = pick(`SELECT m.id AS message_id, ${value('j.value')} FROM session_message m, json_each(${json('m.data')}, '$.content') j WHERE m.type = 'assistant'${where('m.session_id')}`, param);
        const own = new Set(inParts.map((p) => p.message_id));
        partNotes([...inParts, ...inside.filter((p) => !own.has(p.message_id))], notes);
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
              calls: (calls.get(m.id) || []).map((c) => ({ name: c.name, args: resolveArgs(c.input, cwd, pathKeys), failed: c.status === 'error', exit: c.exit })),
              usage: { input: num(m.ti), output: num(m.tout), cacheRead: num(m.tcr) },
              model: m.model,
              toolCall,
              tools,
              notes: notes.get(m.id)
            });
        if (r) out.push(r);
      }
    }

    if (tables.has('session') && tables.has('message')) {
      const sessions = new Map(pick(`SELECT id, directory, time_created FROM session WHERE 1 = 1${where('id')}`, param).filter((s) => !seen.has(s.id)).map((s) => [s.id, s]));
      if (sessions.size) {
        const texts = new Map();
        const calls = new Map();
        const notes = new Map();
        if (withNotes && tables.has('part')) {
          partNotes(
            pick(
              `SELECT p.message_id, json_extract(${json('p.data')}, '$.type') AS type, CASE WHEN json_extract(${json('p.data')}, '$.type') <> 'tool' THEN json_extract(${json('p.data')}, '$.text') END AS text FROM part p JOIN message m ON m.id = p.message_id
               WHERE json_extract(${json('p.data')}, '$.type') IN ('text', 'reasoning', 'tool') AND json_extract(${json('m.data')}, '$.role') = 'assistant'${where('p.session_id')}
               ORDER BY p.message_id, p.id`,
              param
            ),
            notes
          );
        }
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
            `SELECT DISTINCT p.message_id FROM part p JOIN message m ON m.id = p.message_id
             WHERE json_extract(${json('p.data')}, '$.type') = 'file' AND json_extract(${json('p.data')}, '$.mime') LIKE 'image/%' AND json_extract(${json('m.data')}, '$.role') = 'user'${where('p.session_id')}`,
            param
          )) if (!texts.get(p.message_id)?.some((t) => t.trim())) texts.set(p.message_id, [IMAGE_ONLY_PROMPT]);
          for (const p of pick(
            `SELECT message_id, json_extract(${json('data')}, '$.tool') AS name, json_extract(${json('data')}, '$.state.input') AS input, json_extract(${json('data')}, '$.state.status') AS status, json_extract(${json('data')}, '$.state.metadata.exit') AS exit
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
                  calls: (calls.get(m.id) || []).map((c) => ({ name: c.name, args: resolveArgs(c.input, cwd, pathKeys), failed: c.status === 'error', exit: c.exit })),
                  usage: { input: num(m.ti), output: num(m.tout), cacheRead: num(m.tcr) },
                  model: m.model,
                  toolCall,
                  tools,
                  notes: notes.get(m.id)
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
function readGooseDb(file, { withText, withNotes, sessionId: only, toolCall }) {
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
         json_extract(j.value, '$.toolCall.value.name') AS name, json_extract(j.value, '$.toolCall.value.arguments') AS args${withNotes ? ", json_extract(j.value, '$.thinking') AS thinking" : ''}
       FROM messages m, ${items}
       WHERE ((m.role = 'user' AND json_extract(j.value, '$.type') = 'text') OR (m.role = 'assistant' AND json_extract(j.value, '$.type') IN ('toolRequest'${withNotes ? ", 'text', 'thinking', 'redactedThinking'" : ''})))${where('m.session_id')}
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
          notes: withNotes ? notesIn(group.map((g) => ({ type: g.type, text: g.type === 'thinking' ? g.thinking : g.text }))) : null,
          calls: group.filter((g) => g.type === 'toolRequest').map((g) => ({ ...gooseCall(g.name, g.args), callId: g.cid, failed: g.status === 'error' })),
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

/** Goose's older session files: a first line about the session, then one message a line. */
function readGooseJsonl(file, { withText, withNotes, toolCall }) {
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
      r = userRecord(sid, time, cwd, !text.trim() && isPictureAlone(items) ? IMAGE_ONLY_PROMPT : withText ? text : text.trim() ? '-' : '');
    } else if (m.role === 'assistant') {
      const calls = items.filter((c) => c.type === 'toolRequest').map((c) => ({ ...gooseCall(c.toolCall?.value?.name, c.toolCall?.value?.arguments), callId: c.id, failed: c.toolCall?.status === 'error' }));
      r = assistantRecord(sid, time, cwd, { calls, toolCall, tools: GOOSE_TOOLS, failed, notes: withNotes ? notesIn(items) : null });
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
  // What a change replaces, for the one change the user opens; several in one call, part by part
  if (typeof a.TargetContent === 'string') out.TargetContent = unquoted(a.TargetContent);
  const chunks = parseJson(a.ReplacementChunks);
  if (out.ReplacementContent === undefined && Array.isArray(chunks)) {
    out.ReplacementChunks = chunks
      .filter((c) => c && typeof c === 'object' && typeof c.ReplacementContent === 'string')
      .map((c) => ({ ReplacementContent: unquoted(c.ReplacementContent), ...(typeof c.TargetContent === 'string' ? { TargetContent: unquoted(c.TargetContent) } : {}) }));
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
 * Never a result's content; the AI's text only with `withNotes`. Written from its documentation and
 * public descriptions; a field that is not there gives nothing. Steps may be written out of order
 * or again: the last line of a step counts.
 */
function readAntigravityTranscript(file, { withText, withNotes, toolCall }) {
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
      if (withNotes) step.notes = [...notesIn(s.thinking, 'thought'), ...notesIn(s.content)];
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
        tools: ANTIGRAVITY_TOOLS,
        notes: step.notes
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
    edit: ['replace_string_in_file', 'multi_replace_string_in_file', 'insert_edit_into_file', 'edit_notebook_file', 'apply_patch', 'copilot_replaceString', 'copilot_multiReplaceString', 'copilot_insertEdit', 'copilot_applyPatch'],
    read: ['read_file', 'copilot_readFile'],
    shell: ['run_in_terminal']
  },
  args: { path: ['filePath'], content: ['content', 'newString', 'code'], command: ['command'] }
};

const CHAT_FOLDERS = new Set(['chatSessions', 'emptyWindowChatSessions', 'transferredChatSessions']);

/** What Copilot wrote in one round, before the calls it made in it. */
const roundNotes = (r) => [...(Array.isArray(r?.thinking) ? r.thinking : [r?.thinking]).flatMap((t) => (t && typeof t === 'object' ? notesIn([{ type: 'thinking', text: Array.isArray(t.text) ? t.text.join('') : t.text }]) : notesIn(t, 'thought'))), ...notesIn(r?.response)];

/** An edit VS Code made for the chat, as the numbers placeOfRanges takes: never its text. */
function rangeOf(e) {
  if (Array.isArray(e) || !e) return e || null;
  const { range: r, text } = e;
  if (!r || typeof r !== 'object' || typeof text !== 'string') return null;
  const lines = text.replace(/\r/g, '').split('\n');
  const size = lines.reduce((n, l) => n + l.length, lines.length - 1);
  return [r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn, lines.length - 1, lines.at(-1).length, size];
}

/** How many edits a group holds. */
const editCount = (edits) => (Array.isArray(edits) ? edits.reduce((n, batch) => n + (Array.isArray(batch) ? batch.length : 1), 0) : 0);

/** The path of an address VS Code wrote, to hold two against each other: `/c:/a` is `C:\a`. */
const pathKey = (p) => (typeof p === 'string' && p ? p.replace(/\\/g, '/').replace(/^\/(?=[a-z]:)/i, '').replace(/^[A-Z]:/, (d) => d.toLowerCase()) : null);

/** The files the user undid or changed by hand before asking on (ChatRequestEditedFileEventKind 2 and 3). */
const undoneFiles = (events) => (Array.isArray(events) ? events.map((e) => (typeof e === 'string' ? e : e?.eventKind === 2 || e?.eventKind === 3 ? pathKey(e.uri?.path) : null)).filter(Boolean) : []);

/**
 * One request kept with only what is read later: its prompt (or a mark without text), times,
 * model, token counts, state, and its tool calls (from Copilot's record of them, else VS Code's
 * tool invocation parts). Parts that are not read become null, so a later change addressed by
 * index still lands on the part it names.
 */
function pruneRequest(req, withText, withNotes = false) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) return null;
  const msg = req.message;
  const text = typeof msg === 'string' ? msg : msg && typeof msg.text === 'string' ? msg.text : '';
  // That a picture was attached, nothing else of what was
  const picture = (Array.isArray(req.variableData?.variables) ? req.variableData.variables : []).some((v) => v?.kind === 'image');
  const rounds = req.result?.metadata?.toolCallRounds;
  return {
    timestamp: req.timestamp,
    isSystemInitiated: req.isSystemInitiated === true,
    modelId: typeof req.modelId === 'string' ? req.modelId : undefined,
    promptTokens: req.promptTokens,
    completionTokens: req.completionTokens,
    // How full the context was, and what the whole reply used by model: numbers only
    contextUsage: req.contextUsage && typeof req.contextUsage === 'object' ? { currentTokens: num(req.contextUsage.currentTokens), tokenLimit: num(req.contextUsage.tokenLimit) } : undefined,
    modelTotals: Array.isArray(req.modelTotals) ? req.modelTotals.map((t) => ({ inputTokens: num(t?.inputTokens), cachedTokens: num(t?.cachedTokens), outputTokens: num(t?.outputTokens) })) : undefined,
    message: { text: !text.trim() && picture ? IMAGE_ONLY_PROMPT : withText ? text : text.trim() ? '-' : '' },
    // When the reply was complete: by then every change of it was made
    modelState: { completedAt: req.modelState?.completedAt },
    result: Array.isArray(rounds)
      ? { metadata: { toolCallRounds: rounds.map((r) => ({ toolCalls: (Array.isArray(r?.toolCalls) ? r.toolCalls : []).map((c) => ({ name: c?.name, arguments: c?.arguments, id: c?.id })), ...(withNotes ? { notes: r?.notes || roundNotes(r) } : {}) })) } }
      : {},
    undone: withText ? undoneFiles(req.undone || req.editedFileEvents) : [],
    response: (Array.isArray(req.response) ? req.response : []).map((p) =>
      p && p.kind === 'toolInvocationSerialized'
        ? {
            kind: p.kind,
            toolId: p.toolId,
            toolCallId: p.toolCallId,
            startedAt: p.startedAt,
            completedAt: p.completedAt,
            // Cut down again after a later change: what was kept stays
            failed: p.failed === true || Boolean(p.resultError) || p.resultDetails?.isError === true || p.isConfirmed?.type === 0 || p.isConfirmed === false,
            exit: p.exit ?? p.toolSpecificData?.terminalCommandState?.exitCode,
            command: typeof p.command === 'string' ? p.command : p.toolSpecificData?.kind === 'terminal' ? p.toolSpecificData.commandLine?.original : undefined
          }
        : p && (p.kind === 'notebookEditGroup' || (p.kind === 'textEditGroup' && !withText))
          ? { kind: p.kind, file: p.file ?? (p.isExternalEdit ? null : pathKey(p.uri?.path)), count: Math.max(p.count || 0, editCount(p.edits)) }
        : p && p.kind === 'textEditGroup'
          ? { kind: p.kind, file: p.file ?? (p.isExternalEdit ? null : pathKey(p.uri?.path)), count: editCount(p.edits), edits: (Array.isArray(p.edits) ? p.edits : []).map((batch) => (Array.isArray(batch) ? batch.map(rangeOf) : [null])) }
        : withNotes && p && (p.kind === undefined || p.kind === 'thinking' || p.kind === 'markdownContent')
          ? { kind: p.kind, note: true, value: p.kind === 'markdownContent' ? p.content?.value ?? p.value : Array.isArray(p.value) ? p.value.join('') : p.value }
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
 * Requests are cut down after each change (pruneRequest), so no text but the asked-for is kept.
 */
function replayChatLog(file, withText, withNotes) {
  let root = null;
  const prune = (r) => {
    if (r && Array.isArray(r.requests)) r.requests = r.requests.map((q) => pruneRequest(q, withText, withNotes));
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
      if (keys.length === 1) root.requests = root.requests.map((q) => pruneRequest(q, withText, withNotes));
      else if (Number.isInteger(keys[1])) root.requests[keys[1]] = pruneRequest(root.requests[keys[1]], withText, withNotes);
    }
  }
  return root;
}

const COPILOT_REPLACES = new Set(['replace_string_in_file', 'multi_replace_string_in_file', 'copilot_replaceString', 'copilot_multiReplaceString']);
const COPILOT_CREATES = new Set(['create_file', 'copilot_createFile']);

/**
 * Where in their files a request's calls made their changes, from the ranges VS Code recorded
 * (numbers only) and the old and new text of the call itself: a new file's length, and what Copilot
 * replaced. A patch and a rewritten file replace all of it, which says nothing of what changed.
 * VS Code gives each call one group a file and names no call in it: they are matched in order, only
 * when there is one for each. Gives each call its `places` (marks and numbers), and the files
 * something else was done to.
 */
function placeCalls(calls, groups, { failed, toolCall }) {
  const byFile = new Map();
  const of = (file) => byFile.get(file) || byFile.set(file, { calls: [], groups: [] }).get(file);
  for (const g of groups) if (g.file) of(g.file).groups.push(g);
  for (const c of calls) {
    if (failed.has(c.callId)) continue;
    const { name, input } = toolCall(c.name, c.args, VSCODE_CHAT_TOOLS);
    const files = name === 'apply_patch' ? [...String(input.input || '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1].trim()) : ['Write', 'Edit'].includes(name) ? [input.file_path] : [];
    for (const file of new Set(files)) if (pathKey(file)) of(pathKey(file)).calls.push({ call: c, file });
  }
  const other = [];
  for (const [key, { calls: made, groups: at }] of byFile) {
    if (!made.length) other.push(key);
    if (made.length !== at.length) continue;
    made.forEach(({ call, file }, i) => {
      const edits = at[i].edits.flat();
      let place = null;
      if (COPILOT_REPLACES.has(call.name)) {
        // Held against each other in placeOfRanges, which gives marks and numbers only
        const plain = (text) => (typeof text === 'string' ? text.replace(/\r/g, '') : null);
        const args = resolveArgs(call.args) || {};
        const all = Array.isArray(args.replacements) ? args.replacements : [args];
        place = placeOfRanges(edits, all.map((r) => ({ before: plain(r?.oldString), after: plain(r?.newString) })));
      } else if (COPILOT_CREATES.has(call.name) && edits.length === 1 && edits[0]?.[0] === 1 && edits[0][1] === 1) place = { whole: edits[0][4] + (edits[0][5] ? 1 : 0) };
      if (place) (call.places ||= []).push({ path: file, place });
    });
  }
  return other;
}

/**
 * What Copilot's replacements did, from the edits VS Code recorded beside them. A call that ended
 * with an error can have changed some of its files: it is told as the change of those. And one that
 * did not find its text made no edit, which older versions record without an error; asked only
 * where the chat records edits at all, by the file's name, since a path can be written two ways.
 */
function settleReplaces(calls, groups, failed, recordsEdits) {
  const nameOf = (file) => String(file).split('/').pop().toLowerCase();
  const filesOf = (c) => {
    const args = resolveArgs(c.args) || {};
    return (Array.isArray(args.replacements) ? args.replacements : [args]).filter((r) => r && typeof r === 'object' && pathKey(r.filePath));
  };
  const replaces = calls.filter((c) => COPILOT_REPLACES.has(c.name));
  const worked = new Set(calls.filter((c) => !failed.has(c.callId)).flatMap((c) => filesOf(c).map((r) => pathKey(r.filePath))));
  const edited = new Set(groups.filter((g) => g.file).map((g) => nameOf(g.file)));
  for (const c of replaces) {
    const all = filesOf(c);
    if (failed.has(c.callId)) {
      if (!Array.isArray((resolveArgs(c.args) || {}).replacements)) continue;
      const done = new Map();
      for (const r of all) {
        const key = pathKey(r.filePath);
        const of = worked.has(key) ? [] : groups.filter((g) => g.kind === 'textEditGroup' && g.file === key);
        if (of.length === 1 && of[0].count) (done.get(key) || done.set(key, { count: of[0].count, list: [] }).get(key)).list.push(r);
      }
      if (!done.size) continue;
      // With fewer edits than replacements it is not recorded which of them were made
      c.args = { replacements: [...done.values()].flatMap(({ count, list }) => (count === list.length ? list : [{ filePath: list[0].filePath }])) };
      failed.delete(c.callId);
    } else if (recordsEdits && all.length && !all.some((r) => edited.has(nameOf(pathKey(r.filePath))))) failed.add(c.callId);
  }
}

/** From `time` on nothing is known of these files' lines: said with the last change made to each. */
function loseLines(out, files, time) {
  for (const key of files) {
    const last = out.flatMap((r) => (r.type === 'assistant' ? r.message.content : [])).flatMap((b) => b.places || []).findLast((x) => pathKey(x.path) === key);
    if (last) last.after = time;
  }
}

/**
 * A chat session VS Code keeps for its chat view, where GitHub Copilot Chat works
 * (microsoft/vscode, chatSessionStore.ts): `<id>.json` (1.99 to 1.108) or the `<id>.jsonl`
 * change log (1.109 and later), in a workspace's `chatSessions` folder or the empty window's.
 * A request's `message.text` is the prompt (not a request the app started itself); tool calls
 * come from Copilot's own record of them (`result.metadata.toolCallRounds`), else from the tool
 * invocations in the response, by name.
 */
function readVscodeChat(file, { withText, withNotes, toolCall }) {
  if (!CHAT_FOLDERS.has(path.basename(path.dirname(file)))) return [];
  let root;
  if (file.endsWith('.jsonl')) root = replayChatLog(file, withText, withNotes);
  else {
    const st = lstatOrNull(file);
    if (!st || !st.isFile() || st.size > MAX_LOG_BYTES) return [];
    const raw = parseJson((() => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    })());
    root = raw && typeof raw === 'object' ? { sessionId: raw.sessionId, creationDate: raw.creationDate, requests: Array.isArray(raw.requests) ? raw.requests.map((q) => pruneRequest(q, withText, withNotes)) : null } : null;
  }
  if (!root || !Array.isArray(root.requests)) return [];
  const sid = typeof root.sessionId === 'string' && root.sessionId ? root.sessionId : path.basename(file, path.extname(file));
  const start = isoTime(root.creationDate);
  // The folder the window had open, from the workspace's own file: that address only
  const cwd = workspaceFolderOf(path.join(path.dirname(path.dirname(file)), 'workspace.json'));
  const out = [];
  const groupsOf = (q) => q.response.filter((p) => p?.kind === 'textEditGroup' || p?.kind === 'notebookEditGroup');
  const recordsEdits = root.requests.some((q) => q && groupsOf(q).length);
  for (const q of root.requests) {
    if (!q) continue;
    const time = isoTime(q.timestamp) || start;
    loseLines(out, q.undone, time);
    if (!q.isSystemInitiated) {
      const u = userRecord(sid, time, cwd, q.message.text);
      if (u) out.push(u);
    }
    const parts = q.response.filter((p) => p?.kind === 'toolInvocationSerialized');
    const failed = new Set(parts.filter((p) => p.failed).map((p) => p.toolCallId));
    const exits = new Map(parts.map((p) => [p.toolCallId, p.exit]));
    const rounds = q.result.metadata?.toolCallRounds || [];
    let calls = rounds.flatMap((r) => r.toolCalls).map((c) => ({ name: c.name, args: c.arguments, callId: c.id }));
    if (!calls.length) calls = parts.map((p) => ({ name: p.toolId, args: p.command ? { command: p.command } : null, callId: p.toolCallId }));
    // A request can take long: each call has a time of its own in newer versions. Without one, it
    // was made between the request and the end of the reply
    const ended = q.modelState.completedAt > Date.parse(time || '') ? isoTime(q.modelState.completedAt) : null;
    const madeAt = new Map(parts.map((p) => [p.toolCallId, isoTime(p.completedAt ?? p.startedAt)]));
    calls = calls.map((c) => ({ ...c, time: madeAt.get(c.callId) || null, until: ended }));
    settleReplaces(calls, groupsOf(q), failed, recordsEdits);
    if (withText) loseLines(out, placeCalls(calls, q.response.filter((p) => p?.kind === 'textEditGroup'), { failed, toolCall }), ended || time);
    const a = assistantRecord(sid, time, cwd, {
      calls,
      notes: withNotes ? requestNotes(q, rounds) : null,
      usage: chatUsage(q),
      model: q.modelId,
      toolCall,
      tools: VSCODE_CHAT_TOOLS,
      failed,
      exits
    });
    if (a) {
      // Its prompt count is the latest model call's: what the context held at the end
      const held = num(q.contextUsage?.currentTokens) || num(q.promptTokens);
      if (held) a.message.context = { tokens: held, limit: num(q.contextUsage?.tokenLimit) || null };
      out.push(a);
    }
  }
  return out;
}

/** What it wrote for one request, in order: from Copilot's rounds, else from the reply's parts. */
function requestNotes(q, rounds) {
  const notes = [];
  let before = 0;
  for (const r of rounds) {
    for (const n of r.notes || []) notes.push({ ...n, before });
    before += r.toolCalls.length;
  }
  // The rounds end with the last call: what came after it stands in the reply only
  const shown = [];
  let calls = 0;
  for (const p of q.response) {
    if (p?.kind === 'toolInvocationSerialized') calls += 1;
    else if (p?.note && typeof p.value === 'string') {
      const kind = p.kind === 'thinking' ? 'thought' : 'said';
      const last = shown.at(-1);
      if (last && last.kind === kind && last.before === calls) last.text += p.value;
      else shown.push({ kind, text: p.value, before: calls });
    }
  }
  const own = shown.map((n) => noteOf(n.kind, n.text, n.before)).filter((n) => n.text);
  if (!notes.length) return own;
  const known = new Set(notes.map((n) => n.text));
  return [...notes, ...own.filter((n) => n.before === calls && !known.has(n.text)).map((n) => ({ ...n, before }))];
}

/**
 * What a reply used. `modelTotals` covers every model call of it (chatService.ts), where recorded;
 * `promptTokens` only the latest one. The input holds what came from the cache.
 */
function chatUsage(q) {
  const totals = q.modelTotals || [];
  const sum = (k) => totals.reduce((n, t) => n + t[k], 0);
  if (!sum('inputTokens') && !sum('outputTokens')) return { input: num(q.promptTokens), output: num(q.completionTokens) };
  const cached = Math.min(sum('cachedTokens'), sum('inputTokens'));
  return { input: sum('inputTokens') - cached, output: sum('outputTokens'), cacheRead: cached };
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
  'antigravity-transcript': Object.freeze({ many: false, newestFirst: true, read: readAntigravityTranscript }),
  ...TOOL_READERS
});
