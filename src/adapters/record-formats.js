/**
 * Session records of applications Atlas has no adapter for, read without code per application:
 *
 *   - by shape: a `.jsonl` (or a `.json` holding a list of messages) in the application's own
 *     data folders whose lines look like one of the common record shapes:
 *       claude  { type: 'user'|'assistant', message: { role, content } }   (tool_use blocks)
 *       cursor  { role: 'user'|'assistant', message: { content } }          (no type)
 *       chat    { role: 'user'|'assistant'|'tool', content, tool_calls }   (function calls)
 *   - by definition: a JSON file in `definitions/` that says where an application keeps its
 *     records and which fields hold what (app-definitions.js).
 *
 * Either way the records come out shaped like Claude Code's, for the scan (structure only:
 * `withText: false` drops every text) and for Wrapped (the user's text, like any transcript).
 * What the AI wrote is never read. Tool calls are mapped to Read, Write, Edit and Bash by name
 * only when the name is a known one; anything else keeps its name and no arguments.
 *
 * A record read this way is recognised, not verified: links made from it are INFERRED and
 * never widen what the scan reads (AGENTS.md rule 3).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cursorTranscriptRecord } from '../insights/cursor-records.js';
import { IMAGE_ONLY_PROMPT, isPictureAlone } from '../provenance/picture-prompt.js';
import { recordLines } from '../provenance/record-lines.js';
import { notesIn, withNoteBlocks } from './ai-notes.js';
import { findDefinition } from './app-definitions.js';
import { isoTime } from './reader-helpers.js';
import { RECORD_READERS } from './record-readers.js';

const SNIFF_BYTES = 64 * 1024;
const SNIFF_LINES = 60;
const MAX_JSON_FILE_BYTES = 16 * 1024 * 1024;
const MAX_LINE_BYTES = 4 * 1024 * 1024;

/* ---------- tool calls ---------- */

const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Tool names that mean one thing in every AI app that uses them. */
const DEFAULT_TOOLS = {
  write: ['write', 'writefile', 'createfile', 'writetofile', 'newfile'],
  edit: ['edit', 'editfile', 'multiedit', 'strreplace', 'strreplaceeditor', 'strreplacebasededittool', 'searchreplace', 'replace', 'replaceinfile', 'applydiff', 'multistrreplace'],
  read: ['read', 'readfile', 'viewfile', 'view', 'openfile'],
  shell: ['bash', 'shell', 'runcommand', 'runshellcommand', 'executecommand', 'runterminalcmd', 'runterminalcommand', 'execcommand', 'terminal']
};
const DEFAULT_ARGS = {
  path: ['file_path', 'filePath', 'path', 'target_file', 'targetFile', 'absolute_path', 'absolutePath', 'filename', 'file'],
  content: ['content', 'contents', 'file_text', 'fileText', 'new_string', 'newString', 'new_str', 'code_edit', 'newText', 'new_text', 'text'],
  command: ['command', 'cmd'],
  workdir: ['workdir', 'cwd', 'working_directory', 'workingDirectory', 'directory', 'dir_path'],
  patch: ['patchText', 'patch', 'input', 'patch_text', 'diff'],
  files: ['files', 'paths', 'file_paths', 'filePaths'],
  edits: ['replacements', 'edits', 'ReplacementChunks'],
  before: ['old_string', 'oldString', 'old_str', 'oldStr', 'oldText', 'old_text', 'before', 'old', 'TargetContent'],
  commands: ['commands']
};
// GPT models change files with one patch text that names them, in whatever app they work
const PATCH_TOOLS = new Set(['applypatch', 'patch', 'copilotapplypatch']);
const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: .+$/m;
const PATCH_FILE_LINES = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): .+$/gm;

const firstString = (obj, names) => {
  if (!obj || typeof obj !== 'object') return null;
  for (const n of names) if (Object.hasOwn(obj, n) && typeof obj[n] === 'string' && obj[n]) return obj[n];
  return null;
};

const firstList = (obj, names) => names.map((n) => (Object.hasOwn(obj, n) ? obj[n] : null)).find((v) => Array.isArray(v) && v.length) || [];
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Several files changed by one call, each named beside its new text, as the patch it amounts to; or null. */
function patchOfEdits(list, names) {
  const parts = list.filter(isPlain).map((e) => [firstString(e, names.path), firstString(e, names.content) ?? '']).filter(([file]) => file && !/[\r\n]/.test(file));
  if (!parts.length) return null;
  return ['*** Begin Patch', ...parts.flatMap(([file, text]) => [`*** Update File: ${file}`, '@@', ...(text ? text.replace(/\r?\n$/, '').split(/\r?\n/).map((l) => `+${l}`) : [])]), '*** End Patch'].join('\n');
}

/** The parts of an edit written as SEARCH / REPLACE blocks (Cline, Roo Code): the old text and the new. */
const SWAP = /^(?:<{5,9}|-{5,9}) SEARCH>?[^\n]*\n(?::start_line:[^\n]*\n)?(?:-{5,9}\n)?([\s\S]*?)^={5,9}[^\n]*\n([\s\S]*?)^(?:>{5,9}|\+{5,9}) REPLACE/gm;
const swapsOf = (diff) => [...diff.replace(/\r\n/g, '\n').matchAll(SWAP)].map((m) => ({ old_string: m[1].replace(/\n$/, ''), new_string: m[2].replace(/\n$/, '') }));

/** The commands of one call that runs several, a line each: as text, or a program and its arguments. */
const quoted = (v) => (/^[\w@%+=:,./-]+$/.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`);
const commandLines = (list) => list
  .map((c) => (typeof c === 'string' ? c : isPlain(c) && typeof c.command === 'string' ? [c.command, ...(Array.isArray(c.args) ? c.args.filter((x) => typeof x === 'string').map(quoted) : [])].join(' ') : null))
  .filter(Boolean)
  .join('\n');

/**
 * A tool call as the tools Atlas counts: `Write`, `Edit`, `Read`, `Bash`, `apply_patch` (a patch
 * that names its files), or its own name with no arguments. `tools` and `args` (from a
 * definition) replace the default name lists.
 */
export function genericToolCall(name, args, { tools = null, args: argNames = null } = {}) {
  const key = norm(name);
  const lists = tools || DEFAULT_TOOLS;
  const kind = ['write', 'edit', 'read', 'shell'].find((k) => (lists[k] || []).some((n) => norm(n) === key)) || null;
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const names = { ...DEFAULT_ARGS, ...(argNames || {}) };
  const file = firstString(a, names.path);
  if (!file && (kind === 'write' || kind === 'edit' || PATCH_TOOLS.has(key))) {
    const text = firstString(a, names.patch);
    const patch = text && PATCH_FILE.test(text) ? text : kind ? patchOfEdits(firstList(a, names.edits), names) : null;
    if (patch) return { name: 'apply_patch', input: { input: patch } };
  }
  if (!file && kind === 'read') {
    const files = firstList(a, names.files).map((f) => (typeof f === 'string' ? f : firstString(f, names.path))).filter(Boolean);
    if (files.length) return { name: 'Read', input: { file_path: files[0], ...(files.length > 1 ? { file_paths: files } : {}) } };
  }
  // An edit of several parts, or one written as blocks: the old and the new text of each
  const swaps = !file || kind !== 'edit' ? [] : typeof a.diff === 'string' ? swapsOf(a.diff) : firstList(a, names.edits).filter(isPlain).map((e) => ({ old_string: firstString(e, names.before) ?? undefined, new_string: firstString(e, names.content) ?? '' }));
  if (swaps.length) return { name: 'Edit', input: { file_path: file, edits: swaps } };
  switch (kind) {
    case 'write':
      return file ? { name: 'Write', input: { file_path: file, content: firstString(a, names.content) ?? '' } } : { name: String(name), input: {} };
    case 'edit':
      return file ? { name: 'Edit', input: { file_path: file, ...(firstString(a, names.before) ? { old_string: firstString(a, names.before) } : {}), new_string: firstString(a, names.content) ?? '' } } : { name: String(name), input: {} };
    case 'read':
      return file ? { name: 'Read', input: { file_path: file } } : { name: String(name), input: {} };
    case 'shell': {
      const workdir = firstString(a, names.workdir);
      return { name: key === 'powershell' ? 'PowerShell' : 'Bash', input: { command: firstString(a, names.command) ?? firstString(a, names.commands) ?? commandLines(firstList(a, names.commands)), ...(workdir ? { workdir } : {}) } };
    }
    default:
      return { name: String(name || 'tool').slice(0, 80), input: {} };
  }
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : null;
  } catch {
    // A patch can be the whole argument, as plain text
    return PATCH_FILE.test(raw) ? { input: raw } : null;
  }
}

/** The plain text of a message body: a string, or the text parts of a list. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((p) => p && typeof p === 'object' && typeof p.text === 'string' && (!p.type || p.type === 'text' || p.type === 'input_text'))
    .map((p) => p.text)
    .join('\n');
}

/** Of a call only its name and the paths and folder it names. */
function callOnly({ id, name, time, input }) {
  const kept = { file_path: input?.file_path, file_paths: input?.file_paths, workdir: input?.workdir };
  if (name === 'apply_patch') kept.input = (input?.input?.match(PATCH_FILE_LINES) || []).join('\n');
  return { type: 'tool_use', id, name, ...(time ? { time } : {}), input: Object.fromEntries(Object.entries(kept).filter(([, v]) => v)) };
}

/** Only what the scan keeps: the calls, and which of them failed (`ids`, besides the results it holds). */
function structureOnly(record, ids) {
  const blocks = Array.isArray(record.message?.content) ? record.message.content : [];
  const failed = [...blocks.filter((b) => b?.type === 'tool_result' && b.is_error === true).map((b) => b.tool_use_id), ...ids].map(failedResult);
  const calls = blocks.filter((b) => b?.type === 'tool_use').map(callOnly);
  return { sessionId: record.sessionId || null, cwd: record.cwd || null, timestamp: record.timestamp || null, type: record.type, message: { role: record.message?.role, content: [...calls, ...failed] } };
}

/** That a call failed, as Claude Code writes it, without its text. */
const failedResult = (tool_use_id) => ({ type: 'tool_result', tool_use_id, is_error: true });

/** Calls that failed, as the result Claude Code writes, without its text. */
const failedRecord = (sessionId, timestamp, ids) => ({ sessionId, timestamp, type: 'user', message: { role: 'user', content: ids.map(failedResult) } });

/* ---------- shapes ---------- */

function lineShape(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const msg = o.message && typeof o.message === 'object' && !Array.isArray(o.message) ? o.message : null;
  if ((o.type === 'user' || o.type === 'assistant') && msg && Object.hasOwn(msg, 'content')) return { shape: 'claude', user: o.type === 'user' };
  if (!Object.hasOwn(o, 'type') && (o.role === 'user' || o.role === 'assistant') && msg && Object.hasOwn(msg, 'content')) return { shape: 'cursor', user: o.role === 'user' };
  if (['user', 'assistant', 'tool', 'system'].includes(o.role) && !msg && (Object.hasOwn(o, 'content') || Array.isArray(o.tool_calls))) return { shape: 'chat', user: o.role === 'user' };
  return null;
}

/** Codex and other apps with an adapter of their own: never read by shape. */
const OWN_ADAPTER_MARK = (o) => o && typeof o === 'object' && ['session_meta', 'response_item', 'turn_context', 'event_msg'].includes(o.type);

function vote(objects) {
  const tally = new Map();
  let n = 0;
  for (const o of objects) {
    if (OWN_ADAPTER_MARK(o)) return null;
    n += 1;
    const s = lineShape(o);
    if (!s) continue;
    const t = tally.get(s.shape) || { count: 0, users: 0 };
    t.count += 1;
    if (s.user) t.users += 1;
    tally.set(s.shape, t);
  }
  const ranked = [...tally.entries()].sort((a, b) => b[1].count - a[1].count);
  if (!ranked.length) return null;
  const [shape, best] = ranked[0];
  const runnerUp = ranked[1] ? ranked[1][1].count : 0;
  // Several messages of one shape, one of them the user's, and not a mix of shapes
  if (best.count < 2 || best.users < 1 || best.count < n * 0.3 || runnerUp * 2 > best.count) return null;
  return shape;
}

function readHead(filePath, bytes) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(bytes);
    const read = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, read).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function messagesOfJson(root, messagesPath = null) {
  if (messagesPath) {
    const v = getPath(root, messagesPath);
    return Array.isArray(v) ? v : null;
  }
  if (Array.isArray(root)) return root;
  if (root && typeof root === 'object' && Array.isArray(root.messages)) return root.messages;
  return null;
}

/**
 * The record shape of a file, from its first lines (or, for a `.json`, its messages), or null.
 * @returns {{shape: 'claude'|'cursor'|'chat', container: 'jsonl'|'json'}|null}
 */
export function sniffRecordShape(filePath) {
  const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size < 2) return null;
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jsonl' || ext === '.ndjson') {
    const head = readHead(filePath, SNIFF_BYTES);
    if (!head) return null;
    const lines = head.split('\n');
    if (st.size > SNIFF_BYTES) lines.pop();
    const objects = [];
    for (const line of lines) {
      if (objects.length >= SNIFF_LINES) break;
      const t = line.trim();
      if (!t) continue;
      try {
        objects.push(JSON.parse(t));
      } catch {
        // A cut or broken line: not counted
      }
    }
    const shape = vote(objects);
    return shape ? { shape, container: 'jsonl' } : null;
  }
  if (ext === '.json' && st.size <= MAX_JSON_FILE_BYTES) {
    const head = readHead(filePath, 4096);
    if (!head || !/"role"\s*:/.test(head)) return null;
    let root;
    try {
      root = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return null;
    }
    const messages = messagesOfJson(root);
    if (!messages) return null;
    const shape = vote(messages.slice(0, SNIFF_LINES));
    return shape ? { shape, container: 'json' } : null;
  }
  return null;
}

/* ---------- reading ---------- */

/** A value by a dotted path of own properties (`payload.cwd`), or undefined. */
export function getPath(obj, dotted) {
  let v = obj;
  for (const part of String(dotted).split('.')) {
    if (!v || typeof v !== 'object' || !Object.hasOwn(v, part)) return undefined;
    v = v[part];
  }
  return v;
}

const firstPath = (obj, paths = []) => {
  for (const p of paths) {
    const v = getPath(obj, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
};

function* jsonLines(filePath) {
  for (const buf of recordLines(filePath, { maxLine: MAX_LINE_BYTES })) {
    if (buf.length === 0 || buf.length > MAX_LINE_BYTES) continue;
    let v;
    try {
      v = JSON.parse(buf.toString('utf8'));
    } catch {
      continue;
    }
    yield v;
  }
}

function readJsonFile(filePath) {
  const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size > MAX_JSON_FILE_BYTES) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function fromClaudeShape(o, sessionId, withNotes = false) {
  if (!o || (o.type !== 'user' && o.type !== 'assistant') || !o.message) return null;
  const base = { sessionId: o.sessionId || o.session_id || sessionId, ...(typeof o.cwd === 'string' ? { cwd: o.cwd } : {}), timestamp: isoTime(o.timestamp, o.createdAt) };
  if (o.type === 'user') {
    if (o.isMeta || o.isSidechain || o.isCompactSummary) return null;
    const content = isPictureAlone(o.message.content) ? IMAGE_ONLY_PROMPT : Array.isArray(o.message.content)
      ? o.message.content.filter((b) => b && (b.type === 'text' || b.type === 'tool_result'))
      : textOf(o.message.content);
    return { ...base, type: 'user', message: { role: 'user', content } };
  }
  const blocks = Array.isArray(o.message.content)
    ? o.message.content.filter((b) => b && b.type === 'tool_use').map((b) => ({ type: 'tool_use', ...(typeof b.id === 'string' ? { id: b.id } : {}), ...genericToolCall(b.name, b.input) }))
    : [];
  const usage = o.message.usage && typeof o.message.usage === 'object' ? { input_tokens: Number(o.message.usage.input_tokens) || 0, output_tokens: Number(o.message.usage.output_tokens) || 0 } : null;
  const notes = withNotes && !o.isSidechain ? notesIn(o.message.content) : [];
  if (!blocks.length && !usage && !notes.length) return null;
  return { ...base, type: 'assistant', message: { role: 'assistant', ...(typeof o.message.id === 'string' ? { id: o.message.id } : {}), ...(usage ? { usage } : {}), content: withNoteBlocks(blocks, notes) } };
}

function fromChatShape(o, sessionId, withNotes = false) {
  if (!o || typeof o !== 'object') return null;
  const base = { sessionId, timestamp: isoTime(o.timestamp, o.created_at, o.createdAt, o.time) };
  if (o.role === 'user') {
    const text = textOf(o.content).trim() || (isPictureAlone(o.content) ? IMAGE_ONLY_PROMPT : '');
    return text ? { ...base, type: 'user', message: { role: 'user', content: text } } : null;
  }
  const notes = withNotes && o.role === 'assistant' ? [...notesIn(o.reasoning_content ?? o.reasoning, 'thought'), ...notesIn(o.content)] : [];
  if (o.role !== 'assistant' || (!Array.isArray(o.tool_calls) && !notes.length)) return null;
  const blocks = (Array.isArray(o.tool_calls) ? o.tool_calls : [])
    .filter((c) => c && typeof c === 'object')
    .map((c) => {
      const fn = c.function && typeof c.function === 'object' ? c.function : c;
      return { type: 'tool_use', ...(typeof c.id === 'string' ? { id: c.id } : {}), ...genericToolCall(fn.name, parseArgs(fn.arguments ?? fn.args ?? fn.input)) };
    });
  return blocks.length || notes.length ? { ...base, type: 'assistant', message: { role: 'assistant', content: withNoteBlocks(blocks, notes) } } : null;
}

/** Cursor's agent transcripts and files written like them; its tool names are mapped there. */
const fromCursorShape = (o, sessionId, withNotes = false) => cursorTranscriptRecord(o, { sessionId, withNotes });

/**
 * The person's text in a user message: its text parts, or with `textTags` only what those tags
 * hold (`<task>…</task>`), so the app's own text around it (environment details, tool results
 * written as text) is never taken. A text block is read whole only to find the tags.
 */
function userTextOf(m, msg) {
  const raw = msg.text && msg.text.length ? firstPath(m, msg.text) : undefined;
  if (!msg.textTags) return textOf(raw).trim() || (isPictureAlone(raw) ? IMAGE_ONLY_PROMPT : '');
  const parts = Array.isArray(raw) ? raw.map((p) => textOf([p])) : [textOf(raw)];
  const found = [];
  for (const part of parts) {
    for (const tag of msg.textTags) {
      const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
      for (const hit of part.matchAll(re)) if (hit[1].trim()) found.push(hit[1].trim());
    }
  }
  return found.join('\n').trim();
}

/** A field that is there and says something: not missing, null, false or empty. */
const isSet = (v) => v !== undefined && v !== null && v !== false && v !== '';

/** A folder as an app writes it, a path or a `file:` address; null when it is neither. */
export function folderOf(v) {
  if (typeof v !== 'string' || !v) return null;
  let dir = v;
  if (/^file:/i.test(v)) {
    try {
      dir = fileURLToPath(v);
    } catch {
      return null;
    }
  }
  return path.isAbsolute(dir) ? dir : null;
}

const MAX_FOLDER_FILE_BYTES = 16 * 1024 * 1024;

/** The folder a small file beside the record names (`session.folderFile`): that one value, nothing else of the file. */
function folderBeside(filePath, spec, sessionId) {
  if (!spec) return null;
  const file = path.join(path.dirname(filePath), ...spec.path.replace('$dirName', () => path.basename(path.dirname(filePath))).split('/'));
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size > (spec.folder.length ? MAX_FOLDER_FILE_BYTES : 4096)) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  if (!spec.folder.length) return folderOf(text.trim());
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (spec.id.length) v = Array.isArray(v) ? v.find((o) => String(firstPath(o, spec.id)) === sessionId) : null;
  return folderOf(firstPath(v, spec.folder));
}

/**
 * The calls a message says failed, for an app that writes a result apart from its call. `ids` are
 * the calls seen so far, by the app's own IDs. Only the ID and that one field are looked at.
 */
function failedResults(m, spec, ids) {
  const rule = spec.message.toolResult;
  if (!rule || !m || typeof m !== 'object') return [];
  const found = !rule.in ? [m] : m.toolResults || getPath(m, rule.in);
  return (Array.isArray(found) ? found : [])
    .filter((r) => r && typeof r === 'object' && rule.values.includes(String(getPath(r, rule.field))))
    .map((r) => ids.get(getPath(r, rule.id)))
    .filter(Boolean);
}

/** What the AI wrote in a message, from the fields a definition names for it. */
function definedNotes(m, msg) {
  const thought = msg.thinking && msg.thinking.length ? notesIn(firstPath(m, msg.thinking), 'thought') : [];
  const reply = msg.reply && msg.reply.length ? notesIn(firstPath(m, msg.reply)) : [];
  return [...thought, ...reply].sort((a, b) => a.before - b.before);
}

/** One message of a definition's records as a Claude-shaped record, or null. */
function fromDefinition(m, spec, sessionId, sessionTime, { folder = null, ids = null, place = '', withNotes = false } = {}) {
  if (!m || typeof m !== 'object') return null;
  const msg = spec.message;
  if ((msg.skip || []).some((rule) => (rule.values ? rule.values.includes(getPath(m, rule.field)) : isSet(getPath(m, rule.field))))) return null;
  const role = firstPath(m, msg.role);
  const time = isoTime(firstPath(m, msg.time || [])) || sessionTime;
  const cwd = folderOf(msg.cwd ? firstPath(m, msg.cwd) : null) || folder;
  const base = { sessionId, timestamp: time, ...(cwd ? { cwd } : {}) };
  if ((msg.user || []).includes(role)) {
    const text = userTextOf(m, msg);
    return text ? { ...base, type: 'user', message: { role: 'user', content: text } } : null;
  }
  // A thought some apps write as a message of its own
  if (withNotes && msg.reply && role === 'thinking') return { ...base, type: 'assistant', message: { role: 'assistant', content: withNoteBlocks([], notesIn(firstPath(m, msg.reply), 'thought')) } };
  if (!(msg.assistant || []).includes(role)) return null;
  const notes = withNotes ? definedNotes(m, msg) : [];
  const calls = msg.toolCalls ? getPath(m, msg.toolCalls) : undefined;
  const blocks = [];
  const failed = [];
  (Array.isArray(calls) ? calls : []).forEach((c, i) => {
    if (!c || typeof c !== 'object') return;
    const name = firstPath(c, msg.toolName || ['name']);
    if (typeof name !== 'string') return;
    // Its place in the record: two messages can have the same time, or none
    const id = `${sessionId}:${place}:${i}`;
    blocks.push({ type: 'tool_use', id, ...genericToolCall(name, parseArgs(firstPath(c, msg.toolArgs || ['args'])), { tools: spec.tools, args: spec.args }) });
    const own = ids && msg.toolId ? firstPath(c, msg.toolId) : undefined;
    if (own !== undefined) ids.set(own, id);
    if (msg.toolFailed && (msg.toolFailed.values || []).includes(getPath(c, msg.toolFailed.field))) failed.push(id);
  });
  const usage = usageOf(m, msg.usage);
  if (!blocks.length && !usage && !notes.length) return null;
  const messageId = spec.log ? firstPath(m, spec.log.messageId) : undefined;
  const model = msg.model ? firstPath(m, msg.model) : undefined;
  return {
    ...base,
    type: 'assistant',
    message: {
      role: 'assistant',
      ...(typeof messageId === 'string' ? { id: `${sessionId}:${messageId}` } : {}),
      ...(typeof model === 'string' && model.length <= 120 ? { model } : {}),
      ...(usage ? { usage } : {}),
      content: withNoteBlocks(blocks, notes)
    },
    failedToolIds: failed
  };
}

/** A definition's token counts as Claude's usage fields, or null when it names none. */
function usageOf(m, spec) {
  if (!spec) return null;
  const sum = (paths) => paths.reduce((n, p) => {
    const v = Number(getPath(m, p));
    return Number.isFinite(v) && v > 0 ? n + v : n;
  }, 0);
  const input = sum(spec.input);
  const output = sum(spec.output);
  const cacheRead = sum(spec.cacheRead);
  if (!input && !output && !cacheRead) return null;
  return {
    input_tokens: spec.inputHoldsCacheRead ? Math.max(0, input - cacheRead) : input,
    output_tokens: output,
    ...(cacheRead ? { cache_read_input_tokens: cacheRead } : {})
  };
}

function setPath(obj, dotted, value) {
  const parts = String(dotted).split('.');
  let o = obj;
  for (const part of parts.slice(0, -1)) {
    if (!Object.hasOwn(o, part) || !o[part] || typeof o[part] !== 'object') o[part] = {};
    o = o[part];
  }
  o[parts[parts.length - 1]] = value;
}

/**
 * Only the fields a definition reads from a message, so a long log is not held whole: never tool
 * results, and the user's text, or the AI's text and thoughts, only when they are asked for.
 */
function pickMessage(m, spec, withText, withNotes = false) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const msg = spec.message;
  const out = {};
  const copy = (paths, from = m, into = out) => {
    for (const p of paths || []) {
      const v = getPath(from, p);
      if (v !== undefined) setPath(into, p, v);
    }
  };
  copy(spec.log ? spec.log.messageId : []);
  copy((msg.skip || []).map((rule) => rule.field));
  copy(msg.role);
  copy(msg.time);
  copy(msg.cwd);
  // Of a result only its call's ID and the field that says it failed
  if (msg.toolResult) {
    const rule = msg.toolResult;
    const found = rule.in ? getPath(m, rule.in) : null;
    if (!rule.in) copy([rule.id, rule.field]);
    else if (Array.isArray(found)) {
      out.toolResults = found.filter((r) => r && typeof r === 'object' && getPath(r, rule.id) !== undefined).map((r) => {
        const o = {};
        copy([rule.id, rule.field], r, o);
        return o;
      });
    }
  }
  const role = firstPath(m, msg.role);
  if ((msg.user || []).includes(role)) {
    // The scan keeps no text: a mark stands in for it so the message still counts, with its time
    if (withText) copy(msg.text);
    else if (msg.text && msg.text.length && userTextOf(m, msg)) setPath(out, msg.text[0], msg.textTags ? `<${msg.textTags[0]}>-</${msg.textTags[0]}>` : '-');
  }
  if ((msg.assistant || []).includes(role)) {
    copy(msg.model);
    // Before the calls: they may stand in the same list
    if (withNotes) for (const paths of [msg.reply, msg.thinking]) copy(paths);
    if (withNotes && msg.toolCalls && [...(msg.reply || []), ...(msg.thinking || [])].includes(msg.toolCalls)) return out;
    if (msg.usage) for (const k of ['input', 'output', 'cacheRead']) copy(msg.usage[k]);
    const calls = msg.toolCalls ? getPath(m, msg.toolCalls) : undefined;
    if (Array.isArray(calls)) {
      const callFields = [...(msg.toolName || ['name']), ...(msg.toolArgs || ['args']), ...(msg.toolFailed ? [msg.toolFailed.field] : []), ...(msg.toolId || [])];
      setPath(out, msg.toolCalls, calls.map((c) => {
        if (!c || typeof c !== 'object') return null;
        const o = {};
        copy(callFields, c, o);
        return o;
      }));
    }
  }
  return out;
}

const plainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/**
 * A log's messages as the application shows them: a line with a message ID adds that message or
 * replaces an earlier one with the same ID; a rewind line removes a message and all after it; a
 * patch line changes, removes or reorders messages; a set line changes the session's details (and
 * may hold all messages anew); any other line adds to the session's details.
 */
function readLog(filePath, spec, withText, withNotes) {
  const log = spec.log;
  const messages = new Map();
  let header = {};
  const add = (m) => {
    const id = firstPath(m, log.messageId);
    if (typeof id !== 'string' || !id) return;
    const picked = pickMessage(m, spec, withText, withNotes);
    if (picked) messages.set(id, picked);
  };
  const patchOne = (p) => {
    const id = firstPath(p, log.messageId);
    const existing = typeof id === 'string' ? messages.get(id) : undefined;
    if (!existing) return;
    // Its fields over the message's; tool calls keep theirs (a patch only adds results)
    const merged = { ...existing };
    const callsRoot = spec.message.toolCalls ? spec.message.toolCalls.split('.')[0] : null;
    for (const [k, v] of Object.entries(p)) if (k !== callsRoot && k !== '__proto__') merged[k] = v;
    const picked = pickMessage(merged, spec, withText, withNotes);
    if (picked) messages.set(id, picked);
  };
  for (const line of jsonLines(filePath)) {
    if (!plainObject(line)) continue;
    if (log.rewindTo && typeof getPath(line, log.rewindTo) === 'string') {
      const to = getPath(line, log.rewindTo);
      if (!messages.has(to)) {
        messages.clear();
        continue;
      }
      let found = false;
      for (const id of [...messages.keys()]) {
        if (id === to) found = true;
        if (found) messages.delete(id);
      }
      continue;
    }
    if (log.patch && plainObject(getPath(line, log.patch))) {
      const p = getPath(line, log.patch);
      patchOne(p);
      if (Array.isArray(p.updates)) for (const u of p.updates) if (plainObject(u)) patchOne(u);
      if (Array.isArray(p.removeIds)) for (const id of p.removeIds) if (typeof id === 'string') messages.delete(id);
      if (Array.isArray(p.orderIds)) {
        const ordered = p.orderIds.filter((id) => typeof id === 'string' && messages.has(id));
        const inOrder = new Set(ordered);
        const entries = [...[...messages].filter(([id]) => !inOrder.has(id)), ...ordered.map((id) => [id, messages.get(id)])];
        messages.clear();
        for (const [id, m] of entries) messages.set(id, m);
      }
      continue;
    }
    if (log.set && plainObject(getPath(line, log.set))) {
      const set = getPath(line, log.set);
      if (Array.isArray(set.messages)) {
        messages.clear();
        for (const m of set.messages) if (plainObject(m)) add(m);
      }
      const { messages: _, ...rest } = set;
      header = { ...header, ...rest };
      continue;
    }
    if (typeof firstPath(line, log.messageId) === 'string') {
      add(line);
      continue;
    }
    const { messages: list, ...rest } = line;
    header = { ...header, ...rest };
    if (Array.isArray(list)) for (const m of list) if (plainObject(m)) add(m);
  }
  return { header, messages: [...messages.values()] };
}

/**
 * The records of one file as Claude-shaped records.
 * @param {string} filePath
 * @param {{shape?: string, container?: string, definition?: object}} source  from sniffRecordShape, or { definition: recordSpec }
 * @param {{withText?: boolean, withNotes?: boolean}} options  withText false for the scan: no text
 *   of any kind is returned; withNotes for the one prompt the user opens: also what the AI wrote
 */
export function* readRecordFile(filePath, source, { withText = true, withNotes = false, sessionId = null } = {}) {
  const stem = path.basename(filePath, path.extname(filePath));
  // An ID from the file's place: its name, or the name of the folder it is in (a task folder)
  const placeId = (p) => (p === '$fileStem' ? stem : p === '$dirName' ? path.basename(path.dirname(filePath)) : undefined);
  const emit = function* (record) {
    if (!record) return;
    const failed = record.failedToolIds || [];
    delete record.failedToolIds;
    if (!withText) {
      yield structureOnly(record, failed);
      return;
    }
    yield record;
    if (failed.length) yield failedRecord(record.sessionId, record.timestamp, failed);
  };
  if (source.definition) {
    const spec = source.definition;
    // An opaque file is never opened: it names its session and holds nothing Atlas reads
    if (spec.container === 'opaque') return;
    // A format read in code, by name: only the records of one session when it is asked for
    if (spec.container === 'reader') {
      const reader = RECORD_READERS[spec.reader];
      if (!reader) return;
      const toolCall = (name, args, opts) => genericToolCall(name, parseArgs(args), opts);
      let n = 0;
      for (const record of reader.read(filePath, { withText, withNotes: withText && withNotes, sessionId: sessionId || null, toolCall })) {
        // Two messages can have the same time, or none: each call's ID is its own by its place
        const mark = `#${(n += 1)}`;
        if (record?.type === 'assistant') {
          for (const b of record.message.content) if (b.id) b.id += mark;
          record.failedToolIds = (record.failedToolIds || []).map((id) => id + mark);
        }
        yield* emit(record);
      }
      return;
    }
    const one = (root) => {
      const sid = String(spec.session.id.reduce((v, p) => v ?? placeId(p) ?? firstPath(root, [p]), undefined) ?? stem);
      const sessionTime = isoTime(firstPath(root || {}, spec.session.time || []));
      const folder = folderOf(firstPath(root || {}, spec.session.folder)) || folderBeside(filePath, spec.session.folderFile, sid);
      return { sid, sessionTime, folder };
    };
    const ids = new Map();
    let place = 0;
    const told = function* (m, sid, sessionTime, folder) {
      const failed = failedResults(m, spec, ids);
      if (failed.length) yield failedRecord(sid, isoTime(firstPath(m, spec.message.time || [])) || sessionTime, failed);
      yield* emit(fromDefinition(m, spec, sid, sessionTime, { folder, ids, place: (place += 1), withNotes: withText && withNotes }));
    };
    if (spec.container === 'json') {
      const root = readJsonFile(filePath);
      const messages = root ? messagesOfJson(root, spec.messages) : null;
      if (!messages) return;
      const { sid, sessionTime, folder } = one(root);
      for (const m of messages) yield* told(m, sid, sessionTime, folder);
    } else if (spec.log) {
      const { header, messages } = readLog(filePath, spec, withText, withText && withNotes);
      const { sid, sessionTime, folder } = one(header);
      for (const m of messages) yield* told(m, sid, sessionTime, folder);
    } else {
      let folder;
      for (const m of jsonLines(filePath)) {
        const sid = String(firstPath(m, spec.session.id.filter((p) => placeId(p) === undefined)) ?? spec.session.id.map(placeId).find((v) => v !== undefined) ?? stem);
        // Said by a line of its own, for the lines after it
        if (folder === undefined) folder = folderBeside(filePath, spec.session.folderFile, sid);
        folder = folderOf(firstPath(m, spec.session.folder)) || folder;
        yield* told(m, sid, null, folder);
      }
    }
    return;
  }
  const convert = source.shape === 'claude' ? fromClaudeShape : source.shape === 'cursor' ? fromCursorShape : source.shape === 'chat' ? fromChatShape : null;
  if (!convert) return;
  if (source.container === 'json') {
    const messages = messagesOfJson(readJsonFile(filePath));
    if (!messages) return;
    for (const m of messages) yield* emit(convert(m, stem, withText && withNotes));
  } else {
    for (const m of jsonLines(filePath)) yield* emit(convert(m, stem, withText && withNotes));
  }
}

/**
 * The records of a session recognised by the scan (`session.recordSource`), read again now:
 * for Wrapped and the first prompt, with text; null when its definition is gone.
 */
export function recordsOfSession(session, { withText = true, withNotes = false, definitions = undefined } = {}) {
  const rs = session && session.recordSource;
  if (!rs || !session.sourcePath) return null;
  let source = null;
  if (rs.kind === 'shape' && ['claude', 'cursor', 'chat'].includes(rs.shape)) source = { shape: rs.shape, container: rs.container === 'json' ? 'json' : 'jsonl' };
  if (rs.kind === 'definition') {
    const def = findDefinition(rs.definitionId, definitions);
    const spec = def && def.records[rs.record];
    if (spec) source = { definition: spec };
  }
  // A file that holds many sessions (a database): only this one's records
  return source ? readRecordFile(session.sourcePath, source, { withText, withNotes, sessionId: rs.sessionKey || null }) : null;
}
