/**
 * What one prompt changed in one file, as the app's record has it: the lines that were there and
 * the lines that took their place. It is the change of that moment, also when the file reads
 * differently today or is gone.
 *
 * Text, so for display only (AGENTS.md rule 6): read when the user opens that one change, sent
 * to the window with that answer and kept nowhere. Pure.
 *
 * A change's text is
 *   { hunks: [{ oldStart, newStart, lines }], before }
 * `lines` are text behind a mark (' ' unchanged, '-' removed, '+' added); the starts are null
 * when where it was in the file is not recorded. `before` is 'known', 'new' for a file the change
 * made, or 'unknown' when only the new text is recorded.
 */
import { cutText } from '../provenance/cut-text.js';

/** Lines of one change, and characters of one line, sent to the window at most. */
export const MAX_PREVIEW_LINES = 2000;
export const MAX_PREVIEW_CHARS = 2000;

const str = (v) => (typeof v === 'string' ? v : null);
const linesOf = (text) => (text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : []);
const marked = (mark, text) => linesOf(text).map((l) => mark + l);
const placed = (lines, start = null) => ({ oldStart: start, newStart: start, lines });

/** An edit by its old and its new text: the lines both begin and end with are unchanged. */
function replaced(before, after) {
  const [a, b] = [linesOf(before), linesOf(after)];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const same = (list) => list.map((l) => ` ${l}`);
  return placed([
    ...same(a.slice(0, head)),
    ...a.slice(head, a.length - tail).map((l) => `-${l}`),
    ...b.slice(head, b.length - tail).map((l) => `+${l}`),
    ...same(a.slice(a.length - tail))
  ]);
}

/** The part of a patch (`*** Begin Patch`) that is about one file; `isFile` says which name it is. */
function textOfPatch(patch, isFile) {
  const hunks = [];
  let kind = null;
  let of = null;
  for (const line of patch.split(/\r?\n/)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    // A file moved while it was changed is known by its new name
    const moved = of && /^\*\*\* Move to: (.+)$/.exec(line);
    if (header) {
      of = header[1];
      kind = isFile(header[2].trim()) ? of : null;
    } else if (moved) kind = isFile(moved[1].trim()) ? of : null;
    else if (!kind || line.startsWith('*** ')) continue;
    else if (line.startsWith('@@')) hunks.push(placed([]));
    else if (/^[ +-]/.test(line)) (hunks.at(-1) || hunks[hunks.push(placed([])) - 1]).lines.push(line);
  }
  const kept = hunks.filter((h) => h.lines.length);
  if (!kept.length) return null;
  const all = kept.flatMap((h) => h.lines);
  return { hunks: kept, before: all.every((l) => l[0] === '+') ? 'unknown' : 'known' };
}

/** What a write or edit call says it changes in a file, before the app told how it went; or null. */
export function textOfCall(input, isFile = () => true) {
  if (!input || typeof input !== 'object') return null;
  const patch = str(input.input) ?? str(input.patch);
  if (patch && /^\*\*\* Begin Patch/m.test(patch)) return textOfPatch(patch, isFile);
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  const pairs = edits.map((e) => [str(e?.old_string) ?? str(e?.old_str), str(e?.new_string) ?? str(e?.new_str) ?? str(e?.newText) ?? str(e?.new_source)]);
  if (pairs.length && pairs.every(([before, after]) => before !== null && after !== null)) return { hunks: pairs.map(([before, after]) => replaced(before, after)), before: 'known' };
  const after = pairs.map(([, text]) => text).filter((t) => t !== null);
  const whole = str(input.content) ?? str(input.file_text) ?? str(input.contents) ?? str(input.code_content) ?? str(input.text);
  const texts = after.length ? after : whole === null ? [] : [whole];
  const hunks = texts.map((t) => placed(marked('+', t))).filter((h) => h.lines.length);
  return hunks.length ? { hunks, before: 'unknown' } : null;
}

/** A change the app recorded part by part (`structuredPatch`, a command's `hunks`); null when it has no text. */
export function textOfHunks(hunks) {
  if (!Array.isArray(hunks) || !hunks.length) return null;
  const kept = hunks.filter((h) => h && Array.isArray(h.lines) && h.lines.length && h.lines.every((l) => typeof l === 'string'));
  if (kept.length !== hunks.length) return null;
  const start = (n) => (Number.isSafeInteger(n) ? n : null);
  return { hunks: kept.map((h) => ({ oldStart: start(h.oldStart), newStart: start(h.newStart), lines: h.lines.filter((l) => l[0] !== '\\') })), before: 'known' };
}

/** A file made or removed as a whole. */
export const textOfNewFile = (text) => ({ hunks: [placed(marked('+', text), 1)], before: 'new' });
export const textOfRemovedFile = (text) => ({ hunks: [placed(marked('-', text), 1)], before: 'known' });

/** The text as it goes to the window: cut where it is very long, and said so. */
export function previewOfText(text) {
  let left = MAX_PREVIEW_LINES;
  let cut = 0;
  const hunks = [];
  for (const h of text.hunks) {
    const lines = h.lines.slice(0, left);
    cut += h.lines.length - lines.length;
    left -= lines.length;
    if (lines.length) hunks.push({ ...h, lines: lines.map((l) => (l.length > MAX_PREVIEW_CHARS ? `${cutText(l, MAX_PREVIEW_CHARS)}…` : l)) });
  }
  return { before: text.before, hunks, cut };
}
