/**
 * What the record readers share (record-readers.js, record-readers-tools.js): times, JSON, a
 * read-only database, a log's lines, and the two records they give. Text is only what a reader
 * passes in: these functions read nothing by themselves but the file they are given.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withNoteBlocks } from './ai-notes.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

const MAX_LOG_BYTES = 64 * 1024 * 1024;

/** The end of the year 9999: a larger number is no time in milliseconds. */
const LAST_TIME = 253402300799999;

/**
 * The first of some recorded values that is a time, as ISO text: a number or its digits (seconds
 * or milliseconds) or a date. Null when none is; an odd value never costs the record it is in.
 */
export function isoTime(...values) {
  for (const v of values) {
    let ms = NaN;
    if (typeof v === 'number' || (typeof v === 'string' && /^\d{9,}$/.test(v))) ms = v < 1e12 ? v * 1000 : Number(v);
    // SQLite's CURRENT_TIMESTAMP is UTC without a zone
    else if (typeof v === 'string') ms = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(v) ? `${v.replace(' ', 'T')}Z` : v);
    if (ms > 0 && ms <= LAST_TIME) return new Date(ms).toISOString();
  }
  return null;
}

export function parseJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
export const list = (v) => (Array.isArray(v) ? v : []);
/** A path that says where it starts, or null. */
export const absolute = (v) => (typeof v === 'string' && path.isAbsolute(v) ? v : null);
export const stemOf = (file) => path.basename(file, path.extname(file));

/** A path a tool call names, made absolute against the session's folder when it is relative. */
export function resolveArgs(args, dir, keys) {
  const a = parseJson(args);
  if (!isObject(a)) return a;
  if (!absolute(dir)) return a;
  const out = { ...a };
  for (const k of keys) if (typeof out[k] === 'string' && out[k] && !path.isAbsolute(out[k]) && !/^[a-z][a-z0-9+.-]*:/i.test(out[k])) out[k] = path.join(dir, out[k]);
  return out;
}

export function withDatabase(file, fn) {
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

export const tablesOf = (db) => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
/** A JSON column that is not valid JSON is read as empty, so one bad row does not stop the query. */
export const json = (col, empty = '{}') => `(CASE WHEN json_valid(${col}) THEN ${col} ELSE '${empty}' END)`;

/** A field inside such a column. */
export const jsonField = (col, field) => `json_extract(${col}, '$.${field}')`;
/** A column with the person's text: for the scan, which keeps no text, a mark that there is some. */
export const textColumn = (col, withText) => (withText ? col : `CASE WHEN length(trim(${col}, char(9, 10, 13, 32))) > 0 THEN '-' ELSE '' END`);

export function userRecord(sessionId, timestamp, cwd, text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) return null;
  return { sessionId, timestamp, ...(cwd ? { cwd } : {}), type: 'user', message: { role: 'user', content: t } };
}

export function assistantRecord(sessionId, timestamp, cwd, { calls = [], usage = null, model = null, toolCall, tools, failed = new Set(), exits = null, notes = null }) {
  const content = [];
  const failedToolIds = [];
  calls.forEach((c, i) => {
    if (typeof c.name !== 'string' || !c.name) return;
    const id = `${sessionId}:${timestamp || ''}:${content.length}:${i}`;
    // How a command ended, where the app records it (`exit`): a call that worked can have run one that failed
    const exit = c.exit ?? exits?.get(c.callId);
    // When this call was made, where the record's own time is not that (`until`: only by when it was)
    content.push({ type: 'tool_use', id, ...toolCall(c.name, c.args, tools), ...(Number.isInteger(exit) ? { ended: true } : {}), ...(c.time ? { time: c.time } : c.until ? { until: c.until } : {}), ...(c.places?.length ? { places: c.places } : {}) });
    if (c.failed || (Number.isInteger(exit) && exit !== 0) || (c.callId && failed.has(c.callId))) failedToolIds.push(id);
  });
  const u = usage && (usage.input > 0 || usage.output > 0 || usage.cacheRead > 0)
    ? { input_tokens: Math.max(0, usage.input || 0), output_tokens: Math.max(0, usage.output || 0), ...(usage.cacheRead > 0 ? { cache_read_input_tokens: usage.cacheRead } : {}) }
    : null;
  if (!content.length && !u && !notes?.length) return null;
  return {
    sessionId,
    timestamp,
    ...(cwd ? { cwd } : {}),
    type: 'assistant',
    message: { role: 'assistant', ...(typeof model === 'string' && model.length <= 120 ? { model } : {}), ...(u ? { usage: u } : {}), content: withNoteBlocks(content, notes) },
    failedToolIds
  };
}

export const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** A file's text, or null when it is not a file, too large or cannot be read. */
function textOfFile(file, maxBytes = MAX_LOG_BYTES) {
  const st = lstatOrNull(file);
  if (!st || !st.isFile() || st.size > maxBytes) return null;
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** The object a JSON file holds, or null. */
export function jsonFileOf(file, maxBytes) {
  const v = parseJson(textOfFile(file, maxBytes));
  return isObject(v) ? v : null;
}

/** The objects of a log, a line each; a line cut short or of anything else gives none. */
export function* jsonLinesOf(file) {
  for (const line of (textOfFile(file) ?? '').split('\n')) {
    const v = parseJson(line);
    if (isObject(v)) yield v;
  }
}
