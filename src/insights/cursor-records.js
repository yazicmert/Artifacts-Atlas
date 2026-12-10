/**
 * Cursor's chats for Wrapped. Cursor keeps them in its global state database
 * (`User/globalStorage/state.vscdb`, table `cursorDiskKV`): a `composerData:<id>` value per chat,
 * listing its messages ("bubbles") in order, and a `bubbleId:<id>:<bubble>` value per message.
 *
 * Read the same way as a transcript (AGENTS.md rule 6): when the user opens Wrapped, in memory,
 * from a database inside the folders of the active scan, opened read-only. Each message becomes
 * a record shaped like Claude Code's, for prompt-flow.js:
 *   - a user message: its text (the prompt, display-only like any prompt) and the Markdown files
 *     attached to it (paths only);
 *   - a tool call: its name and the arguments prompt-flow counts (the paths it names, the text
 *     a write carries to be counted, a terminal command to be read for Markdown files it reads);
 *     whether it failed;
 *   - token use.
 * The text of the AI's replies, its thinking and tool results are never read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** At most this many messages are read per chat. */
const MAX_BUBBLES = 20000;
const MAX_VALUE_BYTES = 8 * 1024 * 1024;

/**
 * The global state database that holds the chats listed by a file in a workspace folder
 * (`User/workspaceStorage/<id>/state.vscdb`), or the global database itself. Null otherwise.
 */
export function cursorGlobalDbFor(sourcePath) {
  if (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath)) return null;
  const parts = path.resolve(sourcePath).split(path.sep);
  const at = parts.lastIndexOf('workspaceStorage');
  if (at > 0 && parts.length === at + 3) return [...parts.slice(0, at), 'globalStorage', 'state.vscdb'].join(path.sep);
  if (parts.length >= 2 && parts[parts.length - 2] === 'globalStorage' && parts[parts.length - 1] === 'state.vscdb') return path.resolve(sourcePath);
  return null;
}

function textOf(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return value.length > MAX_VALUE_BYTES ? null : Buffer.from(value).toString('utf8');
  return null;
}

function parseJson(value) {
  const text = textOf(value);
  if (!text || text.length > MAX_VALUE_BYTES) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function argsOf(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function timeOf(...values) {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v).toISOString();
    if (typeof v === 'string' && Number.isFinite(Date.parse(v))) return new Date(Date.parse(v)).toISOString();
  }
  return null;
}

const str = (v) => (typeof v === 'string' && v ? v : null);

function filePathOf(uri) {
  if (!uri) return null;
  if (typeof uri === 'string') return uri.startsWith('file://') ? decodeURIComponent(uri.slice(7)) : uri;
  if (typeof uri === 'object') return str(uri.fsPath) || str(uri.path) || null;
  return null;
}

/**
 * A Cursor tool call as the tool prompt-flow knows: `Read`, `Write`, `Edit`, `Bash` or its own
 * name. Only the arguments prompt-flow counts are kept.
 */
export function cursorToolCall(name, args) {
  const bare = String(name || '').replace(/_v\d+$/, '');
  const a = args || {};
  const target = str(a.target_file) || str(a.targetFile) || str(a.file_path) || str(a.filePath) || str(a.relative_workspace_path) || str(a.relativeWorkspacePath) || str(a.path);
  switch (bare) {
    case 'read_file':
      return target ? { name: 'Read', input: { file_path: target } } : null;
    case 'write':
    case 'create_file':
      return target ? { name: 'Write', input: { file_path: target, content: str(a.contents) ?? str(a.content) ?? str(a.file_text) ?? '' } } : null;
    case 'edit_file':
    case 'search_replace':
    case 'MultiEdit':
    case 'multi_edit': {
      if (!target) return null;
      if (Array.isArray(a.edits)) return { name: 'MultiEdit', input: { file_path: target, edits: a.edits.map((e) => ({ new_string: (e && (str(e.new_string) ?? str(e.newString))) || '' })) } };
      return { name: 'Edit', input: { file_path: target, new_string: str(a.code_edit) ?? str(a.codeEdit) ?? str(a.new_string) ?? str(a.newString) ?? str(a.contents) ?? '' } };
    }
    case 'run_terminal_cmd':
    case 'run_terminal_command':
      return { name: 'Bash', input: { command: str(a.command) ?? '', ...(str(a.cwd) ? { workdir: a.cwd } : {}) } };
    default:
      return { name: bare || 'tool', input: {} };
  }
}

/** The database, opened read-only, if it holds Cursor's chats; null otherwise. */
export function openCursorStore(dbPath) {
  const st = fs.lstatSync(dbPath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cursorDiskKV'").get();
    if (!has) {
      db.close();
      return null;
    }
    const one = db.prepare('SELECT value FROM cursorDiskKV WHERE key = ?');
    const range = db.prepare('SELECT key, value FROM cursorDiskKV WHERE key >= ? AND key < ? LIMIT ?');
    return {
      records: (composerId, options) => composerRecords({ one, range }, composerId, options),
      close() {
        try {
          db.close();
        } catch {
          // Already closed
        }
      }
    };
  } catch {
    try {
      db?.close();
    } catch {
      // Not open
    }
    return null;
  }
}

/** The chat's messages in order: from its header list, or all its messages by time. */
function bubblesOf({ one, range }, composerId, composer) {
  const inline = Array.isArray(composer.conversation) ? composer.conversation.filter((b) => b && typeof b === 'object') : null;
  if (inline && inline.length) return inline.slice(0, MAX_BUBBLES);
  const headers = Array.isArray(composer.fullConversationHeadersOnly) ? composer.fullConversationHeadersOnly : null;
  if (headers && headers.length) {
    const out = [];
    for (const h of headers.slice(0, MAX_BUBBLES)) {
      const id = h && str(h.bubbleId);
      if (!id) continue;
      const b = parseJson(one.get(`bubbleId:${composerId}:${id}`)?.value);
      if (b) out.push(b);
    }
    return out;
  }
  const prefix = `bubbleId:${composerId}:`;
  const rows = range.all(prefix, `bubbleId:${composerId};`, MAX_BUBBLES);
  return rows
    .map((r) => parseJson(r.value))
    .filter(Boolean)
    .map((b, i) => ({ b, i, t: Date.parse(b.createdAt || '') || 0 }))
    .sort((x, y) => x.t - y.t || x.i - y.i)
    .map((x) => x.b);
}

/**
 * One chat as records shaped like Claude Code's (see the top of this file).
 * @param {string} composerId
 * @param {{cwd?: string|null}} options  the chat's workspace folder, for relative paths
 */
function* composerRecords(statements, composerId, { cwd = null } = {}) {
  if (typeof composerId !== 'string' || !composerId) return;
  const composer = parseJson(statements.one.get(`composerData:${composerId}`)?.value);
  if (!composer) return;
  const fallbackTime = timeOf(composer.createdAt);
  const model = str(composer.modelConfig?.modelName);
  let lastTime = fallbackTime;
  let n = 0;
  for (const b of bubblesOf(statements, composerId, composer)) {
    n += 1;
    const time = timeOf(b.createdAt, b.timingInfo?.clientStartTime, b.timingInfo?.clientRpcSendTime) || lastTime;
    lastTime = time;
    const base = { sessionId: composerId, timestamp: time, ...(cwd ? { cwd } : {}) };
    if (b.type === 1) {
      // The user's message: its text is the prompt; attached Markdown files are put in context
      const attached = [];
      const context = b.context && typeof b.context === 'object' ? b.context : {};
      for (const sel of Array.isArray(context.fileSelections) ? context.fileSelections : []) {
        const p = filePathOf(sel && sel.uri);
        if (p && /\.(md|mdx|mdc|markdown)$/i.test(p)) attached.push({ path: p });
      }
      if (attached.length) yield { ...base, type: 'attachment', attachment: { type: 'instructions', files: attached } };
      const text = str(b.text);
      if (text) yield { ...base, type: 'user', message: { role: 'user', content: text } };
      continue;
    }
    if (b.type !== 2) continue;
    // The AI's message: its text is never read, only its tool call and token use
    const message = { id: `${composerId}:${str(b.bubbleId) || n}`, role: 'assistant', content: [] };
    const tokens = b.tokenCount && typeof b.tokenCount === 'object' ? b.tokenCount : null;
    if (tokens && (tokens.inputTokens || tokens.outputTokens)) {
      message.usage = { input_tokens: Number(tokens.inputTokens) || 0, output_tokens: Number(tokens.outputTokens) || 0 };
      const m = str(b.modelInfo?.modelName) || model;
      if (m) message.model = m;
    }
    const tf = b.toolFormerData && typeof b.toolFormerData === 'object' ? b.toolFormerData : null;
    let failed = false;
    if (tf && str(tf.name)) {
      const call = cursorToolCall(tf.name, argsOf(tf.rawArgs) || argsOf(tf.params));
      if (call) {
        const id = str(tf.toolCallId) || message.id;
        message.content.push({ type: 'tool_use', id, name: call.name, input: call.input });
        failed = tf.status === 'error' || tf.additionalData?.status === 'error';
        if (failed) message.failedToolId = id;
      }
    }
    if (!message.content.length && !message.usage) continue;
    const failedId = message.failedToolId;
    delete message.failedToolId;
    yield { ...base, type: 'assistant', message };
    if (failed) yield { ...base, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: failedId, is_error: true }] } };
  }
}
