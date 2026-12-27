/**
 * Goose's sessions (block/goose, crates/goose/src/session/session_manager.rs): its database,
 * `sessions` and `messages`, whose `content_json` holds the parts of a message, and the older
 * files, a first line about the session and then one message a line. Read by type: the text of a
 * user message (not one the app hid from the person, `userVisible: false`, nor in a subagent's or
 * hidden session), the name and arguments of a `toolRequest`, and only whether a tool response
 * failed (record-readers.js).
 */
import { notesIn } from '../ai-notes.js';
import { IMAGE_ONLY_PROMPT, isPictureAlone } from '../../provenance/picture-prompt.js';
import { absolute, assistantRecord, isoTime, json, jsonField, jsonLinesOf, list, parseJson, stemOf, tablesOf, textColumn, userRecord, withDatabase } from '../reader-helpers.js';

const TOOLS = {
  tools: {
    write: ['write', 'developer__text_editor:write'],
    edit: ['edit', 'developer__text_editor:str_replace', 'developer__text_editor:insert'],
    read: ['developer__text_editor:view'],
    shell: ['shell', 'developer__shell']
  },
  args: { path: ['path'], content: ['content', 'after', 'file_text', 'new_str'], command: ['command'] }
};

/** Goose's older editor tool does what its `command` says: writing, editing or reading. */
function callOf(part) {
  const args = parseJson(part.args);
  const isEditor = typeof part.name === 'string' && /(^|__)text_editor$/.test(part.name) && typeof args?.command === 'string';
  return { name: isEditor ? `developer__text_editor:${args.command}` : part.name, args, callId: part.id, failed: part.failed };
}

function writtenIn(parts, withText) {
  const text = parts.filter((p) => p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
  if (text.trim()) return withText ? text : '-';
  return isPictureAlone(parts) ? IMAGE_ONLY_PROMPT : '';
}

/** For its notes only: which of the parts are calls, so what was written after one stands after it. */
const noteParts = (parts) => parts.map((p) => ({ type: p.type === 'toolRequest' ? 'tool' : p.type, text: p.type === 'thinking' ? p.thinking : p.text }));

/**
 * Messages as records, in both forms the same: `{ sessionId, time, cwd, role, own, parts }`. `own`
 * says that the person can have written it; a part has its `type`, `text`, `thinking`, `id`, a
 * call's `name` and `args`, and whether it `failed`.
 */
function recordsOf(messages, { withText, withNotes, toolCall }) {
  const failed = new Set(messages.filter((m) => m.role === 'user').flatMap((m) => m.parts.filter((p) => p.type === 'toolResponse' && p.failed).map((p) => p.id)));
  const recordOf = ({ sessionId, time, cwd, role, own, parts }) => {
    if (role === 'user') return own ? userRecord(sessionId, time, cwd, writtenIn(parts, withText)) : null;
    if (role !== 'assistant') return null;
    return assistantRecord(sessionId, time, cwd, {
      calls: parts.filter((p) => p.type === 'toolRequest').map(callOf),
      toolCall,
      tools: TOOLS,
      failed,
      notes: withNotes ? notesIn(noteParts(parts)) : null
    });
  };
  return messages.map(recordOf).filter(Boolean);
}

const NOT_THE_PERSON = ['sub_agent', 'hidden'];

export function readGooseDb(file, options) {
  return withDatabase(file, (db) => {
    const tables = tablesOf(db);
    if (!tables.has('sessions') || !tables.has('messages')) return [];
    const { sessionId: only, withText, withNotes } = options;
    const rows = (sql, sessionColumn, order = '') => db.prepare(`${sql}${only ? ` AND ${sessionColumn} = ?` : ''} ${order}`).all(...(only ? [only] : []));
    const sessions = new Map(rows('SELECT id, working_dir, created_at, session_type FROM sessions WHERE 1 = 1', 'id').map((s) => [s.id, s]));
    const field = (name) => jsonField('j.value', name);
    // Of the AI's messages its calls only, and what it wrote when asked for
    const parts = rows(
      `SELECT m.id AS message, m.session_id, m.role, m.created_timestamp AS time, coalesce(${jsonField(json('m.metadata_json'), 'userVisible')}, 1) AS visible,
         ${field('type')} AS type, ${field('id')} AS id, ${field('toolCall.value.name')} AS name, ${field('toolCall.value.arguments')} AS args,
         CASE WHEN ${field('type')} = 'text' THEN ${textColumn(field('text'), withText)} END AS text, ${withNotes ? field('thinking') : 'NULL'} AS thinking,
         coalesce(${field('toolCall.status')} = 'error' OR ${field('toolResult.status')} = 'error' OR ${field('toolResult.value.isError')} = 1, 0) AS failed
       FROM messages m, json_each(${json('m.content_json', '[]')}) j
       WHERE (m.role = 'user' OR (m.role = 'assistant' AND ${field('type')} IN ('toolRequest'${withNotes ? ", 'text', 'thinking', 'redactedThinking'" : ''})))`,
      'm.session_id',
      'ORDER BY m.session_id, m.id'
    );
    const messages = [...Map.groupBy(parts, (p) => p.message).values()].map((group) => {
      const [m] = group;
      const s = sessions.get(m.session_id);
      return {
        sessionId: m.session_id,
        time: isoTime(m.time, s?.created_at),
        cwd: absolute(s?.working_dir),
        role: m.role,
        own: Boolean(s) && !NOT_THE_PERSON.includes(s.session_type) && m.visible !== 0,
        parts: group.map((p) => ({ ...p, failed: p.failed === 1 }))
      };
    });
    return recordsOf(messages, options);
  });
}

/** A part of an older file's message, with the names the database's columns have. */
const partOf = (p) => ({
  type: p.type,
  text: p.text,
  thinking: p.thinking,
  id: p.id,
  name: p.toolCall?.value?.name,
  args: p.toolCall?.value?.arguments,
  failed: p.toolCall?.status === 'error' || p.toolResult?.status === 'error' || p.toolResult?.value?.isError === true
});

export function readGooseJsonl(file, options) {
  const lines = [...jsonLinesOf(file)];
  const about = lines[0] && !Object.hasOwn(lines[0], 'role') ? lines.shift() : null;
  const messages = lines.map((m) => ({
    sessionId: stemOf(file),
    time: isoTime(m.created),
    cwd: absolute(about?.working_dir),
    role: m.role,
    own: m.metadata?.userVisible !== false,
    parts: list(m.content).filter((p) => p && typeof p === 'object').map(partOf)
  }));
  return recordsOf(messages, options);
}
