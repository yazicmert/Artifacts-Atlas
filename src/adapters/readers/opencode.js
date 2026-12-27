/**
 * OpenCode's database (opencode.db) and Kilo Code 7's (kilo.db). anomalyco/opencode keeps its
 * sessions in two sets of tables: `session_v2`, `session_message` and `session_part` (2.x), and
 * `session`, `message` and `part` (1.2 to 1.19), which 2.x copies and leaves in place: a session
 * in both is read once. Kilo Code 7 keeps the older set. SQL takes out only the fields named here
 * (record-readers.js).
 */
import { notesIn } from '../ai-notes.js';
import { IMAGE_ONLY_PROMPT } from '../../provenance/picture-prompt.js';
import { absolute, assistantRecord, isoTime, json, jsonField, num, resolveArgs, tablesOf, textColumn, userRecord, withDatabase } from '../reader-helpers.js';

const TOOLS = {
  tools: { write: ['write'], edit: ['edit', 'multiedit', 'apply_patch', 'patch'], read: ['read'], shell: ['shell', 'bash'] },
  args: { path: ['path', 'filePath'], content: ['content', 'newString'], command: ['command'], workdir: ['workdir'] }
};
const PATH_KEYS = ['path', 'filePath', 'workdir'];

const DATA = json('data');
const PART = json('p.data');
const MESSAGE = json('m.data');

const callColumns = (data, name) => `${jsonField(data, name)} AS name, ${jsonField(data, 'state.input')} AS input, ${jsonField(data, 'state.status')} AS status, ${jsonField(data, 'state.metadata.exit')} AS exit`;
const usageColumns = `${jsonField(DATA, 'tokens.input')} AS input, ${jsonField(DATA, 'tokens.output')} AS output, ${jsonField(DATA, 'tokens.cache.read')} AS cached`;
/** What the AI wrote in a part; of a tool's part only that it is there. */
const noteColumns = (data, type = jsonField(data, 'type')) => `${type} AS type, CASE WHEN ${type} <> 'tool' THEN ${jsonField(data, 'text')} END AS text`;

const byMessage = (rows) => Map.groupBy(rows, (r) => r.message_id);

/** The database as the two readers below ask it: `rows` of all its sessions, or of `only` one. */
function storeOf(db, only) {
  return {
    tables: tablesOf(db),
    rows: (select, sessionColumn, order = '') => db.prepare(`${select}${only ? ` AND ${sessionColumn} = ?` : ''} ${order}`).all(...(only ? [only] : []))
  };
}

/** The parts of the 2.x messages by message; an older 2.x row keeps them inside the message. */
function newerParts({ tables, rows }, { withNotes }) {
  const own = (columns, types) => (tables.has('session_part') ? byMessage(rows(`SELECT message_id, ${columns} FROM session_part WHERE type IN (${types})`, 'session_id', 'ORDER BY message_id, ordinal')) : []);
  const inside = (columns, where = '') => byMessage(rows(`SELECT m.id AS message_id, ${columns} FROM session_message m, json_each(${MESSAGE}, '$.content') j WHERE m.type = 'assistant'${where}`, 'm.session_id'));
  return {
    calls: new Map([...inside(callColumns('j.value', 'name'), ` AND ${jsonField('j.value', 'type')} = 'tool'`), ...own(callColumns(DATA, 'name'), "'tool'")]),
    notes: withNotes ? new Map([...inside(noteColumns('j.value')), ...own(noteColumns(DATA, 'type'), "'text', 'reasoning', 'tool'")]) : null
  };
}

function newerSessions(store, options) {
  if (!store.tables.has('session_v2') || !store.tables.has('session_message')) return { ids: new Set(), messages: [] };
  const sessions = new Map(store.rows('SELECT id, directory, time_created FROM session_v2 WHERE 1 = 1', 'id').map((s) => [s.id, s]));
  const messages = store.rows(
    `SELECT id, session_id, type AS role, time_created, ${textColumn(jsonField(DATA, 'text'), options.withText)} AS text, ${usageColumns}, ${jsonField(DATA, 'model.id')} AS model
     FROM session_message WHERE type IN ('user', 'assistant')`,
    'session_id',
    'ORDER BY session_id, seq'
  );
  const parts = newerParts(store, options);
  return { ids: new Set(sessions.keys()), messages: messages.map((m) => ({ ...m, session: sessions.get(m.session_id), calls: parts.calls.get(m.id), notes: parts.notes?.get(m.id) })) };
}

/** What the person wrote in the parts of a 1.x message (not what the app added), or that it is only a picture. */
function writtenIn(parts = []) {
  const texts = parts.filter((p) => typeof p.text === 'string').map((p) => p.text);
  return texts.some((t) => t.trim()) || !parts.some((p) => p.type === 'file') ? texts.join('\n') : IMAGE_ONLY_PROMPT;
}

/** The parts of the 1.x messages by message. */
function olderParts({ tables, rows }, { withText, withNotes }) {
  if (!tables.has('part')) return { written: new Map(), calls: new Map(), notes: null };
  const type = jsonField(PART, 'type');
  const ofRole = (role, columns, where) => byMessage(rows(
    `SELECT p.message_id, ${columns} FROM part p JOIN message m ON m.id = p.message_id WHERE ${jsonField(MESSAGE, 'role')} = '${role}' AND ${where}`,
    'p.session_id',
    'ORDER BY p.message_id, p.id'
  ));
  const isWritten = `${type} = 'text' AND coalesce(${jsonField(PART, 'synthetic')}, 0) = 0 AND coalesce(${jsonField(PART, 'ignored')}, 0) = 0`;
  const isPicture = `${type} = 'file' AND ${jsonField(PART, 'mime')} LIKE 'image/%'`;
  return {
    written: ofRole('user', `${type} AS type, CASE WHEN ${type} = 'text' THEN ${textColumn(jsonField(PART, 'text'), withText)} END AS text`, `((${isWritten}) OR (${isPicture}))`),
    calls: ofRole('assistant', callColumns(PART, 'tool'), `${type} = 'tool'`),
    notes: withNotes ? ofRole('assistant', noteColumns(PART), `${type} IN ('text', 'reasoning', 'tool')`) : null
  };
}

/** The sessions of the 1.x tables that 2.x has no copy of. */
function olderSessions(store, options, copied) {
  if (!store.tables.has('session') || !store.tables.has('message')) return [];
  const sessions = new Map(store.rows('SELECT id, directory, time_created FROM session WHERE 1 = 1', 'id').filter((s) => !copied.has(s.id)).map((s) => [s.id, s]));
  if (!sessions.size) return [];
  const parts = olderParts(store, options);
  return store.rows(
    `SELECT id, session_id, time_created, ${jsonField(DATA, 'role')} AS role, ${usageColumns}, ${jsonField(DATA, 'modelID')} AS model, ${jsonField(DATA, 'path.cwd')} AS cwd FROM message WHERE 1 = 1`,
    'session_id',
    'ORDER BY session_id, time_created, id'
  )
    .filter((m) => sessions.has(m.session_id))
    .map((m) => ({ ...m, session: sessions.get(m.session_id), text: writtenIn(parts.written.get(m.id)), calls: parts.calls.get(m.id), notes: parts.notes?.get(m.id) }));
}

function recordOf(m, toolCall) {
  const time = isoTime(m.time_created, m.session?.time_created);
  const cwd = absolute(m.session?.directory) || absolute(m.cwd);
  if (m.role === 'user') return userRecord(m.session_id, time, cwd, m.text);
  if (m.role !== 'assistant') return null;
  return assistantRecord(m.session_id, time, cwd, {
    calls: (m.calls || []).map((c) => ({ name: c.name, args: resolveArgs(c.input, cwd, PATH_KEYS), failed: c.status === 'error', exit: c.exit })),
    usage: { input: num(m.input), output: num(m.output), cacheRead: num(m.cached) },
    model: m.model,
    toolCall,
    tools: TOOLS,
    notes: m.notes && notesIn(m.notes)
  });
}

export function readOpencode(file, options) {
  return withDatabase(file, (db) => {
    const store = storeOf(db, options.sessionId);
    const newer = newerSessions(store, options);
    return [...newer.messages, ...olderSessions(store, options, newer.ids)].map((m) => recordOf(m, options.toolCall)).filter(Boolean);
  });
}
