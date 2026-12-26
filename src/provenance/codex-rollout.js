import { notesIn } from '../adapters/ai-notes.js';
import fs from 'node:fs';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { IMAGE_ONLY_PROMPT } from './picture-prompt.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

/**
 * What Codex's session files (rollouts) hold beyond plain lines: Codex in the terminal, and the
 * ChatGPT desktop app, which runs it. Checked against files Codex 0.179 wrote.
 *
 * - An older rollout may be compressed where it is (`rollout-….jsonl.zst`).
 * - A `user` message is not always the person's: Codex adds AGENTS.md, the environment and the
 *   body of a chosen skill as user messages. The person's text is told apart here, once, for
 *   every reader (the first prompt and Wrapped).
 * - Newer models call their tools from a script (one `exec` call). What the script really did is
 *   recorded beside it, as `item_completed` events: a `CommandExecution`, or a `FileChange` with
 *   the full path of every file. A command's output and the AI's text in these are never read.
 */

/** A rollout's name, plain or compressed. */
export const ROLLOUT_FILE = /\.jsonl(\.zst)?$/i;
const COMPRESSED = /\.zst$/i;
/** A compressed rollout is unpacked in memory only, up to this size. */
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024;

export const isCompressedRollout = (p) => COMPRESSED.test(String(p || ''));
export const rolloutStem = (p) => path.basename(String(p)).replace(ROLLOUT_FILE, '');

/**
 * A rollout's bytes, or null when it cannot be read (not a regular file, damaged, too large, or
 * a runtime without Zstandard). `head` reads only the start: that many bytes of the file.
 */
export function readRolloutBytes(file, { head = null } = {}) {
  let fd;
  try {
    const st = lstatOrNull(file);
    if (!st || !st.isFile()) return null;
    let bytes;
    if (head !== null && head < st.size) {
      fd = fs.openSync(file, 'r');
      bytes = Buffer.alloc(head);
      bytes = bytes.subarray(0, fs.readSync(fd, bytes, 0, head, 0));
    } else bytes = fs.readFileSync(file);
    if (!isCompressedRollout(file)) return bytes;
    if (typeof zlib.zstdDecompressSync !== 'function') return null;
    // A start of the file is unpacked as far as it goes
    const options = head === null ? {} : { finishFlush: zlib.constants.ZSTD_e_flush };
    return zlib.zstdDecompressSync(bytes, { ...options, maxOutputLength: MAX_UNPACKED_BYTES });
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/* ------------------------------------------------------------- the person's text */

/**
 * Blocks Codex writes into a user message; none is the person's words. The names are the ones
 * the program holds: only these are left out, so XML a person pastes stays theirs.
 */
const ADDED_TAGS = [
  'environment_context', 'user_instructions', 'skill', 'user_shell_command', 'turn_aborted', 'subagent_notification', 'content_filter_guidance',
  'recommended_plugins', 'codex_internal_context', 'plugins_instructions', 'skills_instructions', 'apps_instructions', 'catalog_apps_instructions',
  'environments_instructions', 'developer_instructions', 'managed_developer_instructions', 'model_instructions', 'model_switch', 'model_catalog_change',
  'collaboration_mode', 'multi_agent_mode', 'multi_agent_role', 'agent_message_board_notification', 'codex_delegation', 'persistent_mode',
  'context_window', 'context_window_guidance', 'context_window_reminder', 'token_budget', 'rollout_budget', 'current_time_reminder', 'current_time_unavailable',
  'image_resize_notice', 'git_attribution', 'user_verification_notice', 'command_sessions', 'startup_context', 'transcript_delta',
  'realtime_conversation', 'realtime_delegation', 'side_conversation', 'thread_network_requirements'
];
const ADDED_START = new RegExp(`^\\s*<(${ADDED_TAGS.join('|')})(?: [^>]*)?>[\\s\\S]*?</\\1>\\s*`);
const AGENTS_START = /^\s*# AGENTS\.md instructions\b[\s\S]*?<\/INSTRUCTIONS>\s*/;
/** The app puts open files and tabs before the person's words, which follow this heading. */
const REQUEST_HEADING = /^## My request for Codex:[ \t]*$/m;
/** Where an attached picture was, with its number and the path of its copy. */
const IMAGE_MARK = /<image\b[^>]*>|<\/image>|\[Image #\d+\]/g;

/** A part without the blocks Codex put before the person's words. */
function withoutAdded(text) {
  let rest = text;
  for (;;) {
    const next = rest.replace(ADDED_START, '').replace(AGENTS_START, '');
    if (next === rest) return rest;
    rest = next;
  }
}

function partsOf(payload) {
  const content = payload?.content;
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.map((p) => (p && (p.type === 'text' || p.type === 'input_text') && typeof p.text === 'string' ? p.text : ''));
}

/** The person's text in a Codex message (`response_item` or `user_message`), or ''. */
export function codexUserText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  let parts;
  if (payload.type === 'user_message') parts = typeof payload.message === 'string' ? [payload.message] : [];
  else if (payload.type === 'message' && payload.role === 'user') {
    parts = partsOf(payload);
    // Newer versions say where each part came from (`user.text`, `agents_md.instructions`, …)
    const kinds = payload.internal_chat_message_metadata_passthrough?.content_item_kinds;
    if (Array.isArray(kinds) && kinds.length === parts.length && kinds.some((k) => typeof k === 'string' && k !== 'unknown')) {
      parts = parts.filter((_, i) => kinds[i] === 'unknown' || String(kinds[i]).startsWith('user.'));
    }
  } else return '';
  const joined = parts.map((p) => (p ? withoutAdded(p) : '')).filter(Boolean).join('\n');
  const text = joined.replace(IMAGE_MARK, '').replace(/\n{3,}/g, '\n\n');
  // A picture sent without a word is a prompt too
  if (!text.trim()) return joined.trim() ? IMAGE_ONLY_PROMPT : '';
  const heading = /^\s*# (Context from my IDE setup|Files mentioned by the user)/.test(text) ? REQUEST_HEADING.exec(text) : null;
  return (heading ? text.slice(heading.index + heading[0].length) : text).trim();
}

/** The skill Codex put in the chat because the person chose it: its name and path, never its body. */
export function codexChosenSkill(payload) {
  if (payload?.type !== 'message' || payload.role !== 'user') return null;
  for (const part of partsOf(payload)) {
    const m = /^\s*<skill>\s*<name>([^<\n]{1,120})<\/name>\s*<path>([^<\n]{1,1000})<\/path>/.exec(part);
    if (m) return { name: m[1].trim(), path: m[2].trim() };
  }
  return null;
}

/** Whether the person stopped the reply here. */
export function isCodexInterruption(payload) {
  if (payload?.type === 'turn_aborted') return payload.reason === undefined || payload.reason === 'interrupted';
  return payload?.type === 'message' && payload.role === 'user' && partsOf(payload).some((p) => /^\s*<turn_aborted>/.test(p));
}

/** A rollout of an agent another session started: its "user" messages are that session's. */
export function isCodexSubagentMeta(payload) {
  return Boolean(payload && (payload.thread_source === 'subagent' || (payload.source && typeof payload.source === 'object' && payload.source.subagent)));
}

/* ------------------------------------------------------------- what a tool did */

/** A `file://` address or a path, as a path; a Linux one stays a Linux one on Windows. */
function pathOf(value) {
  if (typeof value !== 'string' || !value) return null;
  if (!value.startsWith('file://')) return value;
  try {
    const p = decodeURIComponent(new URL(value).pathname);
    return /^\/[A-Za-z]:/.test(p) ? p.slice(1).replace(/\//g, '\\') : p;
  } catch {
    return null;
  }
}

/**
 * What an `item_completed` event says a tool did, or null:
 *   { kind: 'command', id, command, workdir, failed }
 *   { kind: 'files', id, failed, changes: [{ path, type: 'add'|'update'|'delete', movedTo, text }] }
 * `text` is the content or diff the change carries, for counting lines only.
 */
export function codexCompletedItem(payload) {
  const item = payload?.type === 'item_completed' && payload.item && typeof payload.item === 'object' ? payload.item : null;
  if (!item) return null;
  const id = typeof item.id === 'string' ? item.id : null;
  const failed = typeof item.status === 'string' && item.status !== 'completed' && item.status !== 'in_progress';
  if (item.type === 'CommandExecution') {
    return { kind: 'command', id, command: item.command, workdir: pathOf(item.cwd), failed };
  }
  if (item.type === 'FileChange' && item.changes && typeof item.changes === 'object') {
    const changes = [];
    for (const [key, change] of Object.entries(item.changes)) {
      const p = pathOf(key);
      if (!p || !change || !['add', 'update', 'delete'].includes(change.type)) continue;
      changes.push({
        path: p,
        type: change.type,
        movedTo: pathOf(change.move_path),
        text: typeof change.content === 'string' ? change.content : typeof change.unified_diff === 'string' ? change.unified_diff : ''
      });
    }
    return changes.length ? { kind: 'files', id, failed, changes } : null;
  }
  return null;
}

/**
 * What Codex wrote in a line of its rollout, as notes (ai-notes.js): for the one prompt the user
 * opens in the Network view only. It writes most of them more than once (as an item, an event
 * and a finished item); the caller keeps each text once. Of a thought it mostly keeps a summary,
 * in parts, and says so; the thought itself only for some models. One it keeps encrypted, without
 * a summary, is told by an empty text.
 */
export function codexNotes(payload) {
  const thoughtNotes = (content, summary) => notesIn([{ type: 'reasoning', content, summary }]).filter((n) => n.text);
  if (!payload || typeof payload !== 'object') return [];
  if (payload.type === 'message' && payload.role === 'assistant') return notesIn(payload.content);
  if (payload.type === 'reasoning') return notesIn([payload]);
  if (payload.type === 'agent_message') return notesIn(payload.message);
  if (payload.type === 'agent_reasoning') return thoughtNotes([], payload.text);
  if (payload.type === 'agent_reasoning_raw_content') return thoughtNotes(payload.text, []);
  const item = payload.type === 'item_completed' && payload.item && typeof payload.item === 'object' ? payload.item : null;
  if (item?.type === 'AgentMessage') return notesIn(item.content);
  if (item?.type === 'Reasoning') return thoughtNotes(item.raw_content, item.summary_text);
  return [];
}

/** What Codex itself writes in place of a result when a call did not go through (as in 0.179). */
const NOT_DONE = /^(?:apply_patch verification failed|patch rejected|exec_command failed|failed to parse (?:function arguments|exec_command)|exec command rejected|aborted by user|writing (?:is blocked|outside of the project)|command timed out)/i;
/** The lines Codex writes above a command's output; what stands below them is not looked at. */
const OUTPUT_HEAD = /^(?:Exit code: -?\d+|Chunk ID: .*|Wall time: .*|Process .*|Total output lines: .*|Original token count: .*|\s*)$/;

/**
 * How a call ended, from what Codex wrote above its output: `failed`, `ok`, `running` (a command that
 * was still at work when it was answered) or null when that is not said. The output itself is not looked at, so a
 * file that is shown and names an exit code says nothing.
 */
export function codexCallEnd(output) {
  let out = output;
  if (typeof out === 'string' && out.startsWith('{')) {
    try {
      const parsed = JSON.parse(out);
      if (parsed && typeof parsed === 'object' && ('metadata' in parsed || 'success' in parsed || 'exit_code' in parsed)) out = parsed;
    } catch {
      // A text that begins like it
    }
  }
  if (Array.isArray(out)) out = out.find((x) => typeof x?.text === 'string')?.text ?? '';
  if (out && typeof out === 'object') {
    if (out.success === false) return 'failed';
    const code = out.metadata?.exit_code ?? out.exit_code;
    if (Number.isInteger(code)) return code === 0 ? 'ok' : 'failed';
    out = typeof out.content === 'string' ? out.content : typeof out.output === 'string' ? out.output : '';
  }
  if (typeof out !== 'string') return null;
  const text = out.slice(0, 2000);
  if (NOT_DONE.test(text)) return 'failed';
  for (const line of text.split('\n')) {
    if (!OUTPUT_HEAD.test(line)) break;
    const code = /^(?:Exit code:|Process exited with code) (-?\d+)/.exec(line);
    if (code) return Number(code[1]) === 0 ? 'ok' : 'failed';
    if (/^Process running with session ID/.test(line)) return 'running';
  }
  return null;
}

/** The number a command still at work can be asked by later (`write_stdin`), or null. */
export function codexRunningSession(output) {
  const text = Array.isArray(output) ? output.find((x) => typeof x?.text === 'string')?.text : output?.content ?? output;
  if (typeof text !== 'string' || codexCallEnd(text) !== 'running') return null;
  return /^Process running with session ID (\d+)/m.exec(text)?.[1] ?? null;
}

/** A completed change written as the patch it was, so its lines are counted like any other's. */
export function patchOfChanges(changes) {
  const out = ['*** Begin Patch'];
  for (const c of changes) {
    out.push(`*** ${c.type === 'add' ? 'Add' : c.type === 'delete' ? 'Delete' : 'Update'} File: ${c.movedTo || c.path}`);
    if (c.type === 'add') for (const line of c.text.replace(/\n$/, '').split('\n')) out.push(`+${line}`);
    else if (c.type === 'update') for (const line of c.text.split('\n')) if (line.startsWith('+') && !line.startsWith('+++ ')) out.push(line);
  }
  return [...out, '*** End Patch'].join('\n');
}
