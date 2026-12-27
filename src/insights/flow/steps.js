/**
 * The steps (requests) a session's prompts form, and each in numbers. Signals from wording, time and
 * file overlap: an estimate, never a judgement.
 */
import { promptExcerpt } from '../../provenance/session-prompt.js';
import { changesFiles } from './tool-calls.js';
import { contentWords, isContinuePrompt, isCorrectionPrompt } from './words.js';

const EXCERPT_CHARS = 280;
/** After a pause this long, a prompt starts a new request unless it corrects the last reply. */
export const STEP_GAP_MS = 30 * 60 * 1000;

function touchedFiles(turn) {
  return turn.tools.filter((tool) => tool.kind === 'read' || changesFiles(tool.kind)).flatMap((tool) => tool.targets);
}

function turnEnd(turn) {
  const times = [turn.time, ...turn.tools.map((t) => t.time)].filter((t) => t !== null && t !== undefined);
  return times.length ? maxOf(times) : null;
}

const maxOf = (list) => list.reduce((a, b) => Math.max(a, b), -Infinity);
const minOf = (list) => list.reduce((a, b) => Math.min(a, b), Infinity);

/** Files nearly every request works on (a main stylesheet): they say nothing about which request a prompt belongs to. */
function hubFiles(touched) {
  const turnsPerFile = new Map();
  for (const files of touched) for (const f of files) turnsPerFile.set(f, (turnsPerFile.get(f) || 0) + 1);
  return new Set([...turnsPerFile].filter(([, n]) => n >= 4 && n >= touched.length * 0.3).map(([f]) => f));
}

/** Whether a prompt goes on with the step; `own` are the files it works on, without the hubs. */
function continuesStep(step, turn, own) {
  if (!step) return false;
  const previous = step.turns.at(-1);
  if (turn.isCorrection || previous.interrupted) return true;
  const end = turnEnd(previous);
  const recent = turn.time === null || end === null || turn.time - end <= STEP_GAP_MS;
  return recent && (isContinuePrompt(turn.text) || own.some((f) => step.lastFiles.has(f)));
}

/**
 * Groups turns into steps (requests). A prompt continues the current step when it corrects the
 * last reply or follows an interruption; or, within half an hour of the last reply, when it is
 * a short "go on" or its reply works on a file the step's latest reply worked on.
 * `alsoTouched` adds files a turn changed that its tool calls do not name (the network only).
 */
export function groupSteps(turns, alsoTouched = null) {
  const touched = turns.map((t) => new Set([...touchedFiles(t), ...(alsoTouched?.get(t) || [])]));
  const hubs = hubFiles(touched);
  const steps = [];
  turns.forEach((turn, i) => {
    turn.isCorrection = isCorrectionPrompt(turn.text);
    const own = [...touched[i]].filter((f) => !hubs.has(f));
    if (!continuesStep(steps.at(-1), turn, own)) steps.push({ turns: [], files: new Set(), lastFiles: new Set() });
    const step = steps.at(-1);
    step.turns.push(turn);
    for (const f of touched[i]) step.files.add(f);
    if (own.length) step.lastFiles = new Set(own);
  });
  return steps;
}

/** The files the calls wrote, each with how often and when last. A write that failed wrote nothing. */
function filesWritten(tools) {
  const files = new Map();
  for (const tool of tools) {
    if (!changesFiles(tool.kind) || tool.isError) continue;
    for (const target of tool.targets) {
      if (tool.removed?.has(target)) continue;
      const file = files.get(target) || { path: target, edits: 0, lastWrite: null, status: 'unknown' };
      file.edits += 1;
      if (tool.time !== null) file.lastWrite = Math.max(file.lastWrite || 0, tool.time);
      files.set(target, file);
    }
  }
  return [...files.values()];
}

/** Words that came only after the step's first prompt: what had to be said again or added. */
function wordsAddedLater(first, later) {
  const firstWords = contentWords(first.text);
  const added = new Map();
  for (const turn of later) {
    for (const [key, shown] of contentWords(turn.text)) if (!firstWords.has(key) && !added.has(key)) added.set(key, shown);
  }
  return [...added].slice(0, 20);
}

/** A request in numbers; with `kept`, only its prompts among those (a part of the session). */
export function summarizeStep(step, index, kept = null) {
  const first = step.turns[0];
  const turns = kept ? step.turns.filter((t) => kept.has(t)) : step.turns;
  const later = turns.filter((t) => t !== first);
  const tools = turns.flatMap((t) => t.tools);
  // What became of each file is worked out for the whole session (session-flow.js)
  const files = filesWritten(tools);
  const repeatEdits = files.reduce((n, f) => n + f.edits - 1, 0);
  const corrections = later.filter((t) => t.isCorrection);
  const interrupts = turns.filter((t) => t.interrupted).length;
  const toolErrors = tools.filter((t) => t.isError).length;
  const times = [...turns, ...tools].map((t) => t.time).filter((t) => t !== null);
  const added = wordsAddedLater(first, later);
  return {
    index,
    numbers: {
      prompts: turns.length,
      corrections: corrections.length,
      interrupts,
      toolCalls: tools.length,
      toolErrors,
      shellCalls: tools.filter((t) => t.kind === 'shell').length,
      filesWritten: files.length,
      repeatEdits,
      startedAt: times.length ? minOf(times) : null,
      endedAt: times.length ? maxOf(times) : null,
      // Where it was hard going: prompts beyond the first, corrections and interruptions come
      // first; failed tool calls and files written over and over only among those alike in that
      stuckScore: later.length + corrections.length * 2 + interrupts * 2 + Math.min(0.999, (toolErrors + repeatEdits) / 1000)
    },
    files,
    display: {
      firstPrompt: promptExcerpt(first.text, EXCERPT_CHARS),
      correctionPrompts: corrections.map((t) => promptExcerpt(t.text, 160)).slice(0, 5),
      addedWords: added.map(([, shown]) => shown),
      addedWordKeys: added.map(([key]) => key)
    }
  };
}
