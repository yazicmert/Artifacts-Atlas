/**
 * Declarative definitions of where an AI application keeps its session records and which fields
 * hold what: one JSON file per application in `definitions/`, no code. A definition is data: it is
 * validated strictly (unknown keys, odd paths and long patterns are refused) and can only narrow
 * what is read to files inside the folders a scan already reads. Links made from it are INFERRED
 * (AGENTS.md rule 3); `checked: false` says it was written from documentation, not checked
 * against real files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findKnownAppProfile } from '../discovery/app-footprint.js';

export const DEFINITIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'definitions');

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const FIELD = /^(?!.*(?:^|\.)(?:__proto__|prototype|constructor)(?:\.|$))[A-Za-z0-9_$-]{1,60}(?:\.[A-Za-z0-9_$-]{1,60}){0,5}$/;
const MAX_LIST = 24;
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{1,99}$/;
/** A user's definitions: at most this many files, each at most this large. */
const MAX_USER_FILES = 50;
const MAX_USER_FILE_BYTES = 64 * 1024;

function fail(where, what) {
  throw new Error(`Definition ${where}: ${what}`);
}

function onlyKeys(obj, allowed, where) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail(where, 'must be an object');
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) fail(where, `unknown key "${k}"`);
}

function strings(v, where, { required = false, pattern = null, max = MAX_LIST, maxLen = 60 } = {}) {
  if (v === undefined && !required) return undefined;
  if (!Array.isArray(v) || (required && v.length === 0) || v.length > max) fail(where, `must be a list of 1–${max} strings`);
  for (const s of v) {
    if (typeof s !== 'string' || !s || s.length > maxLen || (pattern && !pattern.test(s))) fail(where, `bad entry ${JSON.stringify(s)}`);
  }
  return [...v];
}

function field(v, where, required = false) {
  if (v === undefined && !required) return undefined;
  if (typeof v !== 'string' || !FIELD.test(v)) fail(where, 'must be a field name or dotted path');
  return v;
}

/** A home-relative folder: no root, no `..`, no empty part. */
function homeFolder(v, where) {
  if (typeof v !== 'string' || !v || v.length > 200 || path.isAbsolute(v) || /^[A-Za-z]:/.test(v) || v.includes('\\')) fail(where, 'must be a folder inside the home folder, written with /');
  const parts = v.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) fail(where, 'must not hold empty, . or .. parts');
  return parts;
}

/** An older file the application moved to a new one beside it (same name, this extension). */
function replacedByOf(r, where) {
  if (r.replacedBy === undefined) return null;
  if (typeof r.replacedBy !== 'string' || !/^\.[A-Za-z0-9]{1,10}$/.test(r.replacedBy)) fail(`${where}.replacedBy`, 'must be an extension such as ".jsonl"');
  return r.replacedBy;
}

/** The readers record-readers.js has, by name (kept here so this module reads no code of theirs). */
export const READERS = Object.freeze([
  'opencode-db', 'goose-db', 'goose-jsonl', 'vscode-chat', 'antigravity-transcript',
  'zed-threads', 'warp-db', 'kiro-cli', 'kiro-editor', 'droid-jsonl', 'pi-jsonl', 'openclaw-db', 'kimi-wire', 'kimi-code',
  'vibe-jsonl', 'grok-updates', 'openhands-events', 'auggie-json', 'codebuddy-jsonl', 'hermes-db', 'ollama-db'
]);

/** Where a record's folders start: the home folder, or each of the application's own data folders. */
const BASES = ['home', 'appData'];
/** Session IDs that come from the file's place: its name without extension, or its folder's name. */
const PLACE_IDS = ['$fileStem', '$dirName'];

/** Fields that leave a message out: set at all (a field name), or set to one of some values. */
function skipRules(v, where) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 8) fail(where, 'must be a list of at most 8 fields');
  return v.map((rule, i) => {
    if (typeof rule === 'string') return { field: field(rule, `${where}[${i}]`, true), values: null };
    onlyKeys(rule, ['field', 'values'], `${where}[${i}]`);
    return { field: field(rule.field, `${where}[${i}].field`, true), values: strings(rule.values, `${where}[${i}].values`, { required: true, max: 8 }) };
  });
}

/**
 * Whether a pattern repeats a group that itself repeats something or has alternatives, such as
 * `(a+)+` or `(a|aa)+`: matching one can take longer than anyone waits, on one long name.
 */
function repeatsRepeats(pattern) {
  const open = [{ repeats: false, choices: false }];
  let closed = null;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    const group = open.at(-1);
    const before = closed;
    closed = null;
    if (c === '\\') i += 1;
    else if (c === '[') {
      // A set of characters: nothing in it is a group
      for (i += 1; i < pattern.length && pattern[i] !== ']'; i++) if (pattern[i] === '\\') i += 1;
    } else if (c === '(') open.push({ repeats: false, choices: false });
    else if (c === '|') group.choices = true;
    else if (c === ')' && open.length > 1) {
      closed = open.pop();
      const around = open.at(-1);
      around.repeats ||= closed.repeats;
      around.choices ||= closed.choices;
    } else if (/[*+{]/.test(c)) {
      const exact = /^\{\d+\}/.test(pattern.slice(i));
      if (before && (before.repeats || (before.choices && !exact))) return true;
      if (!exact) group.repeats = true;
    }
  }
  return false;
}

/** A pattern for a file's or folder's name. */
function namePattern(v, where) {
  if (typeof v !== 'string' || !v || v.length > 200) fail(where, 'must be a pattern of at most 200 characters');
  if (repeatsRepeats(v)) fail(where, 'must not repeat a group that repeats something or has alternatives');
  try {
    return new RegExp(v);
  } catch {
    return fail(where, 'is not a valid pattern');
  }
}

/**
 * Small files beside a record in which some apps keep the folder a session was started in, by
 * their path from the record's folder. A definition names one of these and no other file; only the
 * folder is taken from it (`folder`: the fields that hold it, none when the file is the path; `id`:
 * in a list of many sessions, the field with a session's ID).
 */
const FOLDER_FILES = Object.freeze(['history_item.json', '$dirName.json', '../.project_root', '../../state/taskHistory.json']);
function folderFileOf(v, where, depth) {
  if (v === undefined) return null;
  onlyKeys(v, ['path', 'folder', 'id'], where);
  if (!FOLDER_FILES.includes(v.path)) fail(`${where}.path`, `must be one of ${FOLDER_FILES.join(', ')}`);
  if (v.path.split('../').length > depth) fail(`${where}.path`, 'must stay inside the folder the records are in');
  const list = (x, w) => (strings(x, w, { max: 4 }) || []).map((f) => field(f, w, true));
  return { path: v.path, folder: list(v.folder, `${where}.folder`), id: list(v.id, `${where}.id`) };
}

function recordSpec(r, where) {
  onlyKeys(r, ['folder', 'folders', 'base', 'fileName', 'dirName', 'companions', 'maxDepth', 'container', 'reader', 'messages', 'replacedBy', 'log', 'session', 'message', 'tools', 'args'], where);
  // One folder, or a few the application uses on different systems or versions; those not there are skipped
  if ((r.folder === undefined) === (r.folders === undefined)) fail(where, 'must have either folder or folders');
  const folders = r.folder !== undefined ? [homeFolder(r.folder, `${where}.folder`)] : null;
  if (r.folders !== undefined) {
    if (!Array.isArray(r.folders) || r.folders.length === 0 || r.folders.length > 6) fail(`${where}.folders`, 'must list 1–6 folders');
  }
  const allFolders = folders || r.folders.map((f, i) => homeFolder(f, `${where}.folders[${i}]`));
  const folder = allFolders[0];
  const base = r.base === undefined ? 'home' : r.base;
  if (!BASES.includes(base)) fail(`${where}.base`, 'must be "home" or "appData"');
  const fileName = namePattern(r.fileName, `${where}.fileName`);
  // The folder directly around a file, when an app keeps other things beside its conversations
  const dirName = r.dirName === undefined ? null : namePattern(r.dirName, `${where}.dirName`);
  // Files the app keeps beside a session's record that are no session of their own (a copy of
  // the conversation for the model, a subagent's): never read, also not by their shape
  const companions = r.companions === undefined ? null : namePattern(r.companions, `${where}.companions`);
  const maxDepth = r.maxDepth === undefined ? 3 : r.maxDepth;
  if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 8) fail(`${where}.maxDepth`, 'must be a whole number from 0 to 8');
  if (!['jsonl', 'json', 'opaque', 'reader'].includes(r.container)) fail(`${where}.container`, 'must be "jsonl", "json", "opaque" or "reader"');
  const place = { folder, folders: allFolders, base, fileName, dirName, companions, maxDepth, container: r.container, messages: null, replacedBy: replacedByOf(r, where), log: null };
  const notDescribed = { message: null, tools: null, args: null };
  // A format Atlas reads in code (record-readers.js), named here; the definition says only where
  if (r.container === 'reader') {
    for (const k of ['messages', 'log', 'session', 'message', 'tools', 'args']) if (r[k] !== undefined) fail(`${where}.${k}`, 'is not used with a "reader": it reads its format itself');
    if (!READERS.includes(r.reader)) fail(`${where}.reader`, `must be one of ${READERS.join(', ')}`);
    return Object.freeze({ ...place, ...notDescribed, reader: r.reader, session: { id: [], time: [] } });
  }
  if (r.reader !== undefined) fail(`${where}.reader`, 'is only for the "reader" container');
  // A file whose contents are never read: one file is one session, named by the file
  if (r.container === 'opaque') {
    for (const k of ['messages', 'log', 'message', 'tools', 'args']) if (r[k] !== undefined) fail(`${where}.${k}`, 'is not read from an "opaque" file');
    onlyKeys(r.session, ['id'], `${where}.session`);
    if (!Array.isArray(r.session.id) || r.session.id.length !== 1 || !PLACE_IDS.includes(r.session.id[0])) fail(`${where}.session.id`, 'of an "opaque" file must be ["$fileStem"] or ["$dirName"]');
    return Object.freeze({ ...place, ...notDescribed, session: { id: [r.session.id[0]], time: [] } });
  }
  if (r.container === 'jsonl' && r.messages !== undefined) fail(`${where}.messages`, 'is only for "json" files');
  // A log: each line adds or replaces a message by its ID, or rewinds, patches or sets
  let log = null;
  if (r.log !== undefined) {
    if (r.container !== 'jsonl') fail(`${where}.log`, 'is only for "jsonl" files');
    onlyKeys(r.log, ['messageId', 'rewindTo', 'patch', 'set'], `${where}.log`);
    const ids = strings(r.log.messageId, `${where}.log.messageId`, { required: true, max: 4 });
    for (const f of ids) field(f, `${where}.log.messageId`, true);
    log = {
      messageId: ids,
      rewindTo: field(r.log.rewindTo, `${where}.log.rewindTo`) || null,
      patch: field(r.log.patch, `${where}.log.patch`) || null,
      set: field(r.log.set, `${where}.log.set`) || null
    };
  }
  onlyKeys(r.session, ['id', 'time', 'folder', 'folderFile'], `${where}.session`);
  const sessionIdFields = strings(r.session.id, `${where}.session.id`, { required: true, max: 4 });
  for (const f of sessionIdFields) if (!PLACE_IDS.includes(f)) field(f, `${where}.session.id`);
  onlyKeys(r.message, ['role', 'user', 'assistant', 'skip', 'text', 'textTags', 'time', 'cwd', 'model', 'usage', 'toolCalls', 'toolName', 'toolArgs', 'toolFailed', 'toolId', 'toolResult', 'reply', 'thinking'], `${where}.message`);
  const m = r.message;
  const fields = (v, w, required) => {
    const list = strings(v, w, { required, max: 6 });
    if (list) for (const f of list) field(f, w, true);
    return list;
  };
  const message = {
    role: fields(m.role, `${where}.message.role`, true),
    user: strings(m.user, `${where}.message.user`, { required: true, max: 6 }),
    assistant: strings(m.assistant, `${where}.message.assistant`, { required: true, max: 6 }),
    // A message with any of these fields set is not the person's, or not the main session's
    // (an automatic follow-up, an injected message, a subagent's): it is left out
    skip: skipRules(m.skip, `${where}.message.skip`),
    // The person's text is only what these tags hold (an app that wraps it among its own text)
    textTags: strings(m.textTags, `${where}.message.textTags`, { max: 6, pattern: /^[A-Za-z][A-Za-z0-9_-]{0,30}$/ }) || null,
    text: fields(m.text, `${where}.message.text`, false) || [],
    time: fields(m.time, `${where}.message.time`, false) || [],
    cwd: fields(m.cwd, `${where}.message.cwd`, false),
    model: fields(m.model, `${where}.message.model`, false),
    usage: undefined,
    toolCalls: field(m.toolCalls, `${where}.message.toolCalls`),
    toolName: fields(m.toolName, `${where}.message.toolName`, false) || ['name'],
    toolArgs: fields(m.toolArgs, `${where}.message.toolArgs`, false) || ['args'],
    toolFailed: undefined,
    toolId: fields(m.toolId, `${where}.message.toolId`, false) || null,
    // What the AI wrote: read only for the one prompt the user opens in the Network view
    reply: fields(m.reply, `${where}.message.reply`, false) || null,
    thinking: fields(m.thinking, `${where}.message.thinking`, false) || null,
    toolResult: null
  };
  if (m.toolFailed !== undefined) {
    onlyKeys(m.toolFailed, ['field', 'values'], `${where}.message.toolFailed`);
    message.toolFailed = { field: field(m.toolFailed.field, `${where}.message.toolFailed.field`, true), values: strings(m.toolFailed.values, `${where}.message.toolFailed.values`, { required: true, max: 6 }) };
  }
  // A result written as a message of its own (or as parts of one, in the list `in`): the ID of
  // its call and the field that says the call failed. Nothing else of a result is read
  if (m.toolResult !== undefined) {
    const w = `${where}.message.toolResult`;
    if (!message.toolId) fail(w, 'needs toolId, the field a call has its ID in');
    onlyKeys(m.toolResult, ['in', 'id', 'field', 'values'], w);
    message.toolResult = { in: field(m.toolResult.in, `${w}.in`) || null, id: field(m.toolResult.id, `${w}.id`, true), field: field(m.toolResult.field, `${w}.field`, true), values: strings(m.toolResult.values, `${w}.values`, { required: true, max: 6 }) };
  }
  if (m.usage !== undefined) {
    // Token counts: each a list of fields that are added up
    onlyKeys(m.usage, ['input', 'output', 'cacheRead', 'inputHoldsCacheRead'], `${where}.message.usage`);
    if (m.usage.inputHoldsCacheRead !== undefined && typeof m.usage.inputHoldsCacheRead !== 'boolean') fail(`${where}.message.usage.inputHoldsCacheRead`, 'must be true or false');
    message.usage = {
      input: fields(m.usage.input, `${where}.message.usage.input`, false) || [],
      output: fields(m.usage.output, `${where}.message.usage.output`, false) || [],
      cacheRead: fields(m.usage.cacheRead, `${where}.message.usage.cacheRead`, false) || [],
      inputHoldsCacheRead: m.usage.inputHoldsCacheRead === true
    };
  }
  let tools = null;
  if (r.tools !== undefined) {
    onlyKeys(r.tools, ['write', 'edit', 'read', 'shell'], `${where}.tools`);
    tools = {};
    for (const k of ['write', 'edit', 'read', 'shell']) tools[k] = strings(r.tools[k], `${where}.tools.${k}`) || [];
  }
  let args = null;
  if (r.args !== undefined) {
    onlyKeys(r.args, ['path', 'content', 'command', 'workdir'], `${where}.args`);
    args = {};
    for (const k of ['path', 'content', 'command', 'workdir']) {
      const list = strings(r.args[k], `${where}.args.${k}`, { max: 8 });
      if (list) args[k] = list;
    }
  }
  return Object.freeze({
    ...place,
    messages: field(r.messages, `${where}.messages`) || null,
    log,
    session: {
      id: sessionIdFields,
      time: fields(r.session.time, `${where}.session.time`, false) || [],
      folder: fields(r.session.folder, `${where}.session.folder`, false) || [],
      folderFile: folderFileOf(r.session.folderFile, `${where}.session.folderFile`, Math.min(...allFolders.map((f) => f.length)))
    },
    message,
    tools,
    args
  });
}

/** A definition checked field by field; throws with where it went wrong. */
export function validateDefinition(raw, where = 'definition') {
  onlyKeys(raw, ['schema', 'id', 'name', 'apps', 'names', 'bundleIds', 'checked', 'note', 'records'], where);
  if (raw.schema !== 1) fail(where, 'schema must be 1');
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) fail(`${where}.id`, 'must be lowercase letters, digits and -');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 80) fail(`${where}.name`, 'must be a short name');
  // Which applications it describes: Atlas's known profiles by id, or by name or bundle ID
  const apps = strings(raw.apps, `${where}.apps`, { pattern: ID, max: 16 }) || [];
  const names = (strings(raw.names, `${where}.names`, { max: 8 }) || []).map((n) => n.trim().toLowerCase());
  const bundleIds = (strings(raw.bundleIds, `${where}.bundleIds`, { pattern: BUNDLE_ID, max: 8, maxLen: 100 }) || []).map((b) => b.toLowerCase());
  if (!apps.length && !names.length && !bundleIds.length) fail(where, 'must name its application in apps, names or bundleIds');
  if (raw.checked !== undefined && typeof raw.checked !== 'boolean') fail(`${where}.checked`, 'must be true or false');
  if (raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > 400)) fail(`${where}.note`, 'must be a short text');
  if (!Array.isArray(raw.records) || raw.records.length === 0 || raw.records.length > 8) fail(`${where}.records`, 'must list 1–8 record kinds');
  return Object.freeze({
    id: raw.id,
    name: raw.name.trim(),
    apps,
    names,
    bundleIds,
    checked: raw.checked === true,
    records: Object.freeze(raw.records.map((r, i) => recordSpec(r, `${where}.records[${i}]`)))
  });
}

let cache = null;

function readDefinitionFiles(dir, { user = false } = {}) {
  const definitions = [];
  const rejected = [];
  let names = [];
  try {
    names = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.json'))
      .map((e) => e.name)
      .sort();
  } catch {
    names = [];
  }
  if (user && names.length > MAX_USER_FILES) {
    rejected.push({ file: names.slice(MAX_USER_FILES).join(', '), reason: `Only the first ${MAX_USER_FILES} definition files are read.` });
    names = names.slice(0, MAX_USER_FILES);
  }
  const seen = new Set();
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      // A user's file must be a regular file of modest size; a link is not followed
      const st = fs.lstatSync(file);
      if (!st.isFile()) throw new Error(`Definition ${name}: not a regular file`);
      if (user && st.size > MAX_USER_FILE_BYTES) throw new Error(`Definition ${name}: larger than ${MAX_USER_FILE_BYTES / 1024} KB`);
      let raw;
      try {
        // Windows editors can put a byte order mark first
        raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      } catch (err) {
        throw new Error(`Definition ${name}: not valid JSON (${err.message})`);
      }
      const def = validateDefinition(raw, name);
      if (seen.has(def.id)) throw new Error(`Definition ${name}: id "${def.id}" is used twice`);
      seen.add(def.id);
      definitions.push(Object.freeze({ ...def, source: user ? 'user' : 'builtin', file: name }));
    } catch (err) {
      rejected.push({ file: name, reason: err.message });
    }
  }
  return { definitions, rejected };
}

/** The definitions shipped with Atlas. A file that does not validate is left out, with the reason. */
export function loadAppDefinitions(dir = DEFINITIONS_DIR) {
  if (dir === DEFINITIONS_DIR && cache) return cache;
  const result = readDefinitionFiles(dir);
  if (dir === DEFINITIONS_DIR) cache = result;
  return result;
}

/**
 * The shipped definitions and the user's own, from a folder in Atlas's data folder. A user's
 * definition with the id of a shipped one replaces it (that is how a definition is corrected).
 * Read again on every call: the user may have just added or changed a file.
 */
export function combinedDefinitions(userDir = null) {
  const shipped = loadAppDefinitions();
  if (!userDir) return { definitions: shipped.definitions, rejected: shipped.rejected, userDir: null };
  const user = readDefinitionFiles(userDir, { user: true });
  const replaced = new Set(user.definitions.map((d) => d.id));
  return {
    definitions: [...shipped.definitions.filter((d) => !replaced.has(d.id)), ...user.definitions],
    rejected: [...shipped.rejected, ...user.rejected],
    replaced: [...replaced].filter((id) => shipped.definitions.some((d) => d.id === id)),
    userDir
  };
}

/** The definitions that describe an application: by its known profile, its name or its bundle ID. */
export function definitionsForApplication(application, definitions = loadAppDefinitions().definitions) {
  if (!application) return [];
  const profile = findKnownAppProfile({ name: application.name, bundleId: application.bundleId });
  const name = String(application.name || '').trim().toLowerCase();
  const bundleId = String(application.bundleId || '').trim().toLowerCase();
  return definitions.filter(
    (d) =>
      (profile && d.apps.includes(profile.id)) ||
      (name && d.names.includes(name)) ||
      (bundleId && d.bundleIds.some((prefix) => bundleId === prefix || bundleId.startsWith(prefix.endsWith('.') ? prefix : `${prefix}.`)))
  );
}

export function findDefinition(id, definitions = loadAppDefinitions().definitions) {
  return definitions.find((d) => d.id === id) || null;
}

/** What the window shows of a definition: names, the folders it reads below ~, and its source. */
export function describeDefinition(d) {
  return {
    id: d.id,
    name: d.name,
    source: d.source || 'builtin',
    file: d.file || null,
    checked: d.checked,
    apps: d.apps,
    names: d.names,
    bundleIds: d.bundleIds,
    records: d.records.map((r) => ({
      folder: [r.base === 'appData' ? '<app data>' : '~', ...r.folder].join('/'),
      folders: r.folders.map((f) => [r.base === 'appData' ? '<app data>' : '~', ...f].join('/')),
      container: r.container
    }))
  };
}
