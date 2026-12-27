/**
 * A chat session as VS Code keeps it, cut down to what is read of it: `<id>.json` (1.99 to 1.108),
 * the whole session, or the `<id>.jsonl` change log (1.109 and later, chatSessionOperationLog.ts).
 */
import { noteOf, notesIn } from '../ai-notes.js';
import { IMAGE_ONLY_PROMPT } from '../../provenance/picture-prompt.js';
import { isObject, jsonFileOf, jsonLinesOf, list, num } from '../reader-helpers.js';

/** The path of an address VS Code wrote, to hold two against each other: `/c:/a` is `C:\a`. */
export const pathKey = (p) => (typeof p === 'string' && p ? p.replace(/\\/g, '/').replace(/^\/(?=[a-z]:)/i, '').replace(/^[A-Z]:/, (d) => d.toLowerCase()) : null);

/** An edit VS Code made for the chat, as the numbers placeOfRanges takes: never its text. */
function rangeOf(edit) {
  if (Array.isArray(edit) || !edit) return edit || null;
  const { range: r, text } = edit;
  if (!isObject(r) || typeof text !== 'string') return null;
  const lines = text.replace(/\r/g, '').split('\n');
  const size = lines.reduce((n, l) => n + l.length, lines.length - 1);
  return [r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn, lines.length - 1, lines.at(-1).length, size];
}

/*
 * What is kept of a request, part by part. A change can come later and is cut down again, so each
 * of these also takes what it gave before and leaves it as it is.
 */

const keptPrompt = (req, withText) => {
  const text = typeof req.message === 'string' ? req.message : typeof req.message?.text === 'string' ? req.message.text : '';
  if (text.trim()) return withText ? text : '-';
  // That a picture was attached, nothing else of what was
  return list(req.variableData?.variables).some((v) => v?.kind === 'image') ? IMAGE_ONLY_PROMPT : '';
};

/** Numbers only: how full the context was, and what the whole reply used by model. */
const keptContext = (u) => (isObject(u) ? { currentTokens: num(u.currentTokens), tokenLimit: num(u.tokenLimit) } : undefined);
const keptTotals = (totals) => list(totals).map((t) => ({ inputTokens: num(t?.inputTokens), cachedTokens: num(t?.cachedTokens), outputTokens: num(t?.outputTokens) }));

/** The files the user undid or changed by hand before asking on (ChatRequestEditedFileEventKind 2 and 3). */
const keptUndone = (req) => (req.editedFileEvents ? list(req.editedFileEvents).filter((e) => e?.eventKind === 2 || e?.eventKind === 3).map((e) => pathKey(e.uri?.path)).filter(Boolean) : req.undone || []);

/** What Copilot wrote in one round, before the calls it made in it. */
function roundNotes(round) {
  const thoughts = [round?.thinking].flat().flatMap((t) => (isObject(t) ? notesIn([{ type: 'thinking', text: [t.text].flat().join('') }]) : notesIn(t, 'thought')));
  return [...thoughts, ...notesIn(round?.response)];
}

/** Copilot's own record of a reply: its rounds, each with its calls. */
const keptRound = (round, withNotes) => ({
  toolCalls: list(round?.toolCalls).map((c) => ({ name: c?.name, arguments: c?.arguments, id: c?.id })),
  ...(withNotes ? { notes: round?.notes || roundNotes(round) } : {})
});

function keptInvocation(p) {
  const { kind, toolId, toolCallId, startedAt, completedAt, toolSpecificData: data } = p;
  return {
    kind,
    toolId,
    toolCallId,
    startedAt,
    completedAt,
    failed: p.failed === true || Boolean(p.resultError) || p.resultDetails?.isError === true || p.isConfirmed?.type === 0 || p.isConfirmed === false,
    exit: p.exit ?? data?.terminalCommandState?.exitCode,
    command: typeof p.command === 'string' ? p.command : data?.kind === 'terminal' ? data.commandLine?.original : undefined
  };
}

/** The edits of a group in their batches: where each was, when asked for, else only that it was made. */
function keptEdits(p, withText) {
  const kept = withText && p.kind === 'textEditGroup' ? rangeOf : () => null;
  return { kind: p.kind, file: p.file ?? (p.isExternalEdit ? null : pathKey(p.uri?.path)), edits: list(p.edits).map((batch) => (Array.isArray(batch) ? batch.map(kept) : [null])) };
}

const NOTE_KINDS = [undefined, 'thinking', 'markdownContent'];

/** A part of the reply; null for one that is not read, so a later change by index still lands on the part it names. */
function keptPart(p, withText, withNotes) {
  if (!p) return null;
  if (p.kind === 'toolInvocationSerialized') return keptInvocation(p);
  if (p.kind === 'textEditGroup' || p.kind === 'notebookEditGroup') return keptEdits(p, withText);
  if (!withNotes || !NOTE_KINDS.includes(p.kind)) return null;
  return { kind: p.kind, note: true, value: p.kind === 'markdownContent' ? p.content?.value ?? p.value : Array.isArray(p.value) ? p.value.join('') : p.value };
}

/** One request with only what is read later: its prompt (or a mark without text), times, model, token counts, state and calls. */
function keptRequest(req, { withText, withNotes }) {
  if (!isObject(req)) return null;
  const { timestamp, promptTokens, completionTokens } = req;
  return {
    timestamp,
    promptTokens,
    completionTokens,
    isSystemInitiated: req.isSystemInitiated === true,
    modelId: typeof req.modelId === 'string' ? req.modelId : undefined,
    contextUsage: keptContext(req.contextUsage),
    modelTotals: keptTotals(req.modelTotals),
    message: { text: keptPrompt(req, withText) },
    // When the reply was complete: by then every change of it was made
    modelState: { completedAt: req.modelState?.completedAt },
    result: { metadata: { toolCallRounds: list(req.result?.metadata?.toolCallRounds).map((r) => keptRound(r, withNotes)) } },
    undone: withText ? keptUndone(req) : [],
    response: list(req.response).map((p) => keptPart(p, withText, withNotes))
  };
}

const keptSession = (v, options) => (isObject(v) ? { sessionId: v.sessionId, creationDate: v.creationDate, requests: Array.isArray(v.requests) ? v.requests.map((q) => keptRequest(q, options)) : null } : null);

/* ---------- The change log ---------- */

const SESSION_KEYS = ['requests', 'sessionId', 'creationDate'];
/** More than a chat has of anything: a place past it is a damaged line, not a list to make. */
const MAX_INDEX = 1e6;
const isKey = (k) => (typeof k === 'string' ? k !== '__proto__' : Number.isInteger(k) && k >= 0 && k < MAX_INDEX);

/** What stands at a path, made on the way where it is not there yet. */
function placeAt(root, keys) {
  let at = root;
  for (const k of keys) {
    if (at[k] === null || typeof at[k] !== 'object') at[k] = typeof k === 'number' ? [] : {};
    at = at[k];
  }
  return at;
}

/** One change: `kind` 1 sets the value at a path, 2 adds to the list there (after cutting it to `i`), 3 deletes it. */
function applyChange(root, { kind, k: keys, v, i }) {
  const holder = placeAt(root, keys.slice(0, -1));
  const last = keys.at(-1);
  if (kind === 1) holder[last] = v;
  else if (kind === 3) delete holder[last];
  else if (kind === 2) {
    const before = Array.isArray(holder[last]) ? holder[last] : [];
    holder[last] = [...(Number.isInteger(i) && i >= 0 ? before.slice(0, i) : before), ...list(v)];
  }
}

/** The request a change touched, cut down again, so that no text but the asked-for is kept. */
function cutDown(root, [first, index], options) {
  if (first !== 'requests' || !Array.isArray(root.requests)) return;
  if (Number.isInteger(index)) root.requests[index] = keptRequest(root.requests[index], options);
  else root.requests = root.requests.map((q) => keptRequest(q, options));
}

function replayLog(file, options) {
  let root = null;
  for (const change of jsonLinesOf(file)) {
    if (change.kind === 0) {
      root = keptSession(change.v, options);
      continue;
    }
    const keys = list(change.k);
    if (!root || !SESSION_KEYS.includes(keys[0]) || !keys.every(isKey)) continue;
    applyChange(root, change);
    cutDown(root, keys, options);
  }
  return root;
}

/** A session as `{ sessionId, creationDate, requests }`, or null. */
export function chatSessionOf(file, options) {
  const session = file.endsWith('.jsonl') ? replayLog(file, options) : keptSession(jsonFileOf(file), options);
  return Array.isArray(session?.requests) ? session : null;
}

/* ---------- What it wrote ---------- */

/** The texts in the reply's own parts, those of one kind between two calls joined. */
function notesInParts(parts) {
  const notes = [];
  let calls = 0;
  for (const p of parts) {
    if (p?.kind === 'toolInvocationSerialized') calls += 1;
    if (!p?.note || typeof p.value !== 'string') continue;
    const kind = p.kind === 'thinking' ? 'thought' : 'said';
    const last = notes.at(-1);
    if (last?.kind === kind && last.before === calls) last.text += p.value;
    else notes.push({ kind, text: p.value, before: calls });
  }
  return { calls, notes: notes.map((n) => noteOf(n.kind, n.text, n.before)).filter((n) => n.text) };
}

/** What it wrote for one request, in order: from Copilot's rounds, else from the reply's parts. */
export function requestNotes(request) {
  const notes = [];
  let before = 0;
  for (const round of request.result.metadata.toolCallRounds) {
    for (const n of round.notes) notes.push({ ...n, before });
    before += round.toolCalls.length;
  }
  const shown = notesInParts(request.response);
  if (!notes.length) return shown.notes;
  // The rounds end with the last call: what came after it stands in the reply only
  const known = new Set(notes.map((n) => n.text));
  return [...notes, ...shown.notes.filter((n) => n.before === shown.calls && !known.has(n.text)).map((n) => ({ ...n, before }))];
}
