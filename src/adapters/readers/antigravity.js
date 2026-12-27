/**
 * Antigravity's own transcript of a conversation (brain/<id>/.system_generated/logs),
 * `transcript_full.jsonl` or the shorter `transcript.jsonl`: a step a line, `{ step_index, source,
 * type, status, created_at, content, tool_calls }`. Taken: the person's request of a USER_INPUT
 * step, the names and kept arguments of a PLANNER_RESPONSE's tool calls, its model, times, and
 * whether a result step says ERROR. Never a result's content; the AI's text only with `withNotes`
 * (record-readers.js). Written from its documentation and public descriptions: a field that is not
 * there gives nothing.
 */
import path from 'node:path';
import { notesIn } from '../ai-notes.js';
import { pathOfAddress } from '../../platform/file-address.js';
import { absolute, assistantRecord, isObject, isoTime, jsonLinesOf, list, parseJson, userRecord } from '../reader-helpers.js';

const TOOLS = {
  tools: {
    write: ['write_to_file', 'write_file'],
    edit: ['replace_file_content', 'multi_replace_file_content', 'edit_file'],
    read: ['view_file', 'read_file', 'view_file_outline'],
    shell: ['run_command']
  },
  args: { path: ['TargetFile', 'AbsolutePath', 'Path', 'FilePath', 'path'], content: ['CodeContent', 'ReplacementContent', 'Content', 'content'], command: ['CommandLine', 'command'], workdir: ['Cwd', 'cwd'] }
};

/** Steps that are neither a tool's result nor the person's: the app's own notes between them. */
const NOT_RESULTS = new Set(['CHECKPOINT', 'SYSTEM_MESSAGE', 'ERROR_MESSAGE', 'EPHEMERAL_MESSAGE', 'CONVERSATION_HISTORY', 'KNOWLEDGE_ARTIFACTS']);
const isTurn = (step) => step.type === 'USER_INPUT' || step.type === 'PLANNER_RESPONSE';

/** A string argument some versions write as JSON inside the string (`"\"/a/b\""`), decoded once. */
function unquoted(v) {
  if (typeof v !== 'string' || v.length < 2 || v[0] !== '"' || v[v.length - 1] !== '"') return v;
  const inner = parseJson(v);
  return typeof inner === 'string' ? inner : v;
}

/** The arguments of these names that are texts, each decoded. */
const textsOf = (args, names) => Object.fromEntries(names.filter((k) => Object.hasOwn(args, k) && typeof args[k] === 'string').map((k) => [k, unquoted(args[k])]));

/** Only the arguments that are kept (a path, the text a write carries, a command, its folder). */
function argsOf(raw) {
  const args = parseJson(raw);
  if (!isObject(args)) return {};
  // What a change replaces, for the one change the user opens; several in one call, part by part
  const out = textsOf(args, [...Object.values(TOOLS.args).flat(), 'TargetContent']);
  for (const k of TOOLS.args.path) {
    if (!out[k]?.startsWith('file://')) continue;
    out[k] = absolute(pathOfAddress(out[k]));
    if (!out[k]) delete out[k];
  }
  const chunks = parseJson(args.ReplacementChunks);
  if (out.ReplacementContent === undefined && Array.isArray(chunks)) {
    out.ReplacementChunks = chunks.filter((c) => typeof c?.ReplacementContent === 'string').map((c) => textsOf(c, ['ReplacementContent', 'TargetContent']));
  }
  return out;
}

/**
 * What the person typed in a USER_INPUT step: only what `<USER_REQUEST>` holds. The details the
 * app adds around it (open files, settings) are never taken: a step with tags of the app's but
 * no request gives nothing. The short transcript may cut the closing tag off.
 */
function requestIn(content) {
  if (typeof content !== 'string') return '';
  const found = [...content.matchAll(/<USER_REQUEST>([\s\S]*?)(?:<\/USER_REQUEST>|(?=<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>)|$)/g)].map((m) => m[1].trim()).filter(Boolean);
  if (found.length) return found.join('\n');
  return /<\/?[A-Z][A-Z_]{3,}>/.test(content) ? '' : content.trim();
}

/** The conversation's ID: the folder that holds `.system_generated/logs/`, when it is one. */
function conversationIdOf(file) {
  const id = path.basename(path.dirname(path.dirname(path.dirname(file))));
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

/** What is taken from one step; null for what another source than the person put in as input. */
function stepOf(s, { withText, withNotes }) {
  const step = { type: s.type, time: isoTime(s.created_at), error: s.status === 'ERROR' };
  if (s.type === 'USER_INPUT') {
    if (s.source !== undefined && !/^USER/.test(String(s.source))) return null;
    const text = requestIn(s.content);
    return { ...step, text: withText ? text : text && '-' };
  }
  if (s.type !== 'PLANNER_RESPONSE') return step;
  return {
    ...step,
    model: typeof s.model === 'string' ? s.model : null,
    notes: withNotes ? [...notesIn(s.thinking, 'thought'), ...notesIn(s.content)] : null,
    calls: list(s.tool_calls).filter((c) => typeof c?.name === 'string').map((c) => ({ name: c.name, args: argsOf(c.args) }))
  };
}

/** The steps in their order. They may be written out of order or again: the last line of a step counts. */
function stepsOf(file, options) {
  const steps = new Map();
  let line = 0;
  for (const s of jsonLinesOf(file)) {
    line += 1;
    const step = typeof s.type === 'string' ? stepOf(s, options) : null;
    if (!step) continue;
    const index = Number.isInteger(s.step_index) ? s.step_index : null;
    steps.set(index ?? `line:${line}`, { ...step, order: index ?? line, line });
  }
  return [...steps.values()].sort((a, b) => a.order - b.order || a.line - b.line);
}

/** The folder most of the commands ran in. */
function folderOf(steps) {
  const folders = steps.flatMap((s) => s.calls || []).map((c) => absolute(c.args.Cwd || c.args.cwd)).filter(Boolean);
  const uses = [...Map.groupBy(folders, (dir) => dir)].sort((a, b) => b[1].length - a[1].length);
  return uses[0]?.[0] || null;
}

/** The calls of a step with whether they failed. Results name no call: they are matched in order, only when there is one for each. */
function callsWithResults(steps, i) {
  let end = i + 1;
  while (end < steps.length && !isTurn(steps[end])) end += 1;
  const results = steps.slice(i + 1, end).filter((s) => !NOT_RESULTS.has(s.type));
  const { calls } = steps[i];
  return calls.map((c, n) => ({ ...c, failed: results.length === calls.length && results[n].error }));
}

export function readAntigravityTranscript(file, options) {
  const sessionId = conversationIdOf(file);
  if (!sessionId) return [];
  const steps = stepsOf(file, options);
  const cwd = folderOf(steps);
  const recordOf = (step, i) => {
    if (step.type === 'USER_INPUT') return userRecord(sessionId, step.time, cwd, step.text);
    if (step.type !== 'PLANNER_RESPONSE') return null;
    return assistantRecord(sessionId, step.time, cwd, { calls: callsWithResults(steps, i), model: step.model, toolCall: options.toolCall, tools: TOOLS, notes: step.notes });
  };
  return steps.map(recordOf).filter(Boolean);
}
