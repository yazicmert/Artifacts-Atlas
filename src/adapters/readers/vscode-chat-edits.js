/**
 * What Copilot's calls did to files, from the edits VS Code recorded beside them (AGENTS.md rule 6:
 * numbers and marks only). VS Code gives each call one group a file and names no call in it.
 */
import { placeOfRanges } from '../../insights/line-origins.js';
import { isObject, parseJson } from '../reader-helpers.js';
import { pathKey } from './vscode-chat-log.js';

const REPLACES = new Set(['replace_string_in_file', 'multi_replace_string_in_file', 'copilot_replaceString', 'copilot_multiReplaceString']);
const CREATES = new Set(['create_file', 'copilot_createFile']);

export const isEditGroup = (p) => p?.kind === 'textEditGroup' || p?.kind === 'notebookEditGroup';
const isTextGroup = (p) => p?.kind === 'textEditGroup';
const editCount = (group) => group.edits.flat().length;

/** What a replacing call was to replace, each `{ filePath, oldString, newString }`. */
function replacementsOf(call) {
  const args = parseJson(call.args) || {};
  return (Array.isArray(args.replacements) ? args.replacements : [args]).filter((r) => isObject(r) && pathKey(r.filePath));
}

/* ---------- Which replacements were made ---------- */

/**
 * The replacements of a call that ended with an error, those in the files VS Code recorded edits
 * of. A file another call changed too, or with several groups, says nothing of this one.
 */
function madeInPart(call, groups, changedByOthers) {
  const byFile = Map.groupBy(replacementsOf(call), (r) => pathKey(r.filePath));
  return [...byFile].flatMap(([file, wanted]) => {
    const own = changedByOthers.has(file) ? [] : groups.filter((g) => isTextGroup(g) && g.file === file);
    const made = own.length === 1 ? editCount(own[0]) : 0;
    if (!made) return [];
    // With fewer edits than replacements it is not recorded which of them were made
    return made === wanted.length ? wanted : [{ filePath: wanted[0].filePath }];
  });
}

const nameOf = (file) => file.split('/').pop().toLowerCase();

/**
 * What Copilot's replacements did. A call that ended with an error can have changed some of its
 * files: it is told as the change of those. And one that did not find its text made no edit, which
 * older versions record without an error; asked only where the chat records edits at all, by the
 * file's name, since a path can be written two ways.
 */
export function settleReplaces(calls, groups, failed, recordsEdits) {
  const changed = new Set(calls.filter((c) => !failed.has(c.callId)).flatMap((c) => replacementsOf(c).map((r) => pathKey(r.filePath))));
  const edited = new Set(groups.filter((g) => g.file).map((g) => nameOf(g.file)));
  for (const call of calls.filter((c) => REPLACES.has(c.name))) {
    if (!failed.has(call.callId)) {
      const wanted = replacementsOf(call);
      if (recordsEdits && wanted.length && !wanted.some((r) => edited.has(nameOf(pathKey(r.filePath))))) failed.add(call.callId);
      continue;
    }
    const made = Array.isArray(parseJson(call.args)?.replacements) ? madeInPart(call, groups, changed) : [];
    if (!made.length) continue;
    call.args = { replacements: made };
    failed.delete(call.callId);
  }
}

/* ---------- Where the changes are ---------- */

/** The files a call was to change. */
function filesOf(call, { toolCall, tools }) {
  const { name, input } = toolCall(call.name, call.args, tools);
  const files = name === 'apply_patch' ? [...String(input.input || '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1].trim()) : ['Write', 'Edit'].includes(name) ? [input.file_path] : [];
  return [...new Set(files)].filter(pathKey);
}

const plain = (text) => (typeof text === 'string' ? text.replace(/\r/g, '') : null);

/**
 * Where in its file a call made its change: a new file's length, or what Copilot replaced, its old
 * and new text held against each other in placeOfRanges, which gives marks and numbers only. A
 * patch and a rewritten file replace all of it, which says nothing of what changed: null.
 */
function placeOf(call, group) {
  const edits = group.edits.flat();
  if (REPLACES.has(call.name)) {
    const args = parseJson(call.args) || {};
    const wanted = Array.isArray(args.replacements) ? args.replacements : [args];
    return placeOfRanges(edits, wanted.map((r) => ({ before: plain(r?.oldString), after: plain(r?.newString) })));
  }
  if (!CREATES.has(call.name) || edits.length !== 1) return null;
  const [line, column, , , lineEnds, lastLength] = edits[0] || [];
  return line === 1 && column === 1 ? { whole: lineEnds + (lastLength ? 1 : 0) } : null;
}

/**
 * Gives each call of a request its `places` in the files it changed, and returns the files
 * something else changed. Calls and groups are matched in order, only when there is one for each.
 */
export function placeCalls(calls, parts, { failed, toolCall, tools }) {
  const groups = Map.groupBy(parts.filter((p) => isTextGroup(p) && p.file), (g) => g.file);
  const changes = calls.filter((c) => !failed.has(c.callId)).flatMap((call) => filesOf(call, { toolCall, tools }).map((file) => ({ call, file })));
  const byFile = Map.groupBy(changes, (c) => pathKey(c.file));
  for (const [key, made] of byFile) {
    const own = groups.get(key) || [];
    if (own.length !== made.length) continue;
    made.forEach(({ call, file }, i) => {
      const place = placeOf(call, own[i]);
      if (place) (call.places ||= []).push({ path: file, place });
    });
  }
  return [...groups.keys()].filter((file) => !byFile.has(file));
}

/** From `time` on nothing is known of these files' lines: said with the last change made to each. */
export function loseLines(records, files, time) {
  if (!files.length) return;
  const places = records.flatMap((r) => (r.type === 'assistant' ? r.message.content : [])).flatMap((b) => b.places || []);
  for (const file of files) {
    const last = places.findLast((p) => pathKey(p.path) === file);
    if (last) last.after = time;
  }
}
