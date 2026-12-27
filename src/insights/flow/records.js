/**
 * What one line of a session record says, for read-turns.js: its time, a slash command the person
 * typed, whether a picture came with a prompt; and where a session's subagents wrote theirs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { textOfContent } from '../../provenance/session-prompt.js';
import { lstatOrNull } from '../../platform/lstat-or-null.js';

/** Subagent transcripts read per session, at most. */
const MAX_SUBAGENT_FILES = 200;

/** Text a client writes in place of a prompt when the user stopped a reply. */
export const INTERRUPT_TEXT = /^\[Request interrupted by user/;

export function timeOf(record) {
  const t = Date.parse(record.timestamp || record.createdAt || '');
  return Number.isFinite(t) ? t : null;
}

/**
 * Whether a picture came with a prompt: true or false where the record keeps the parts of the
 * message, null where it only has the text. The picture itself is never read.
 */
export function hasPicture(message) {
  if (Array.isArray(message.images) || Array.isArray(message.local_images)) {
    return Boolean(message.images?.length || message.local_images?.length);
  }
  if (Array.isArray(message.content)) return message.content.some((part) => typeof part?.type === 'string' && /image/.test(part.type));
  return typeof message.content === 'string' && message.role === 'user' ? false : null;
}

/** A slash command the user typed: `<command-name>/name</command-name>` (Claude Code). */
const COMMAND_NAME = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;

/** The name and arguments of a typed slash command in a user record, or null. */
export function typedCommandOf(record) {
  if (record.isMeta || record.isSidechain || record.isCompactSummary || record.type === 'assistant') return null;
  if (record.message?.role !== 'user') return null;
  const text = textOfContent(record.message.content).trim();
  const name = text.startsWith('<command-') ? COMMAND_NAME.exec(text)?.[1] : null;
  if (!name) return null;
  return { name: name.slice(0, 120), args: (COMMAND_ARGS.exec(text)?.[1] || '').trim() };
}

const isRealFolder = (p) => Boolean(lstatOrNull(p)?.isDirectory());

/** A transcript's subagent transcripts (`<session>/subagents/*.jsonl`): real files in real folders only. */
export function subagentFiles(transcriptPath) {
  const folder = path.dirname(transcriptPath);
  const stem = path.basename(transcriptPath, path.extname(transcriptPath));
  // Claude Code: <session>.jsonl and <session>/subagents/; Cursor: <id>/<id>.jsonl and <id>/subagents/
  const parent = path.basename(folder) === stem ? folder : path.join(folder, stem);
  const dir = path.join(parent, 'subagents');
  if (!isRealFolder(parent) || !isRealFolder(dir)) return [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => /\.jsonl$/i.test(n))
    .sort()
    .slice(0, MAX_SUBAGENT_FILES)
    .map((n) => path.join(dir, n))
    .filter((p) => lstatOrNull(p)?.isFile());
}
