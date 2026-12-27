/**
 * How the work of one session went: its steps in numbers, what became of the files it wrote, and
 * the skills and Markdown files it used. Built from the turns read-turns.js gives.
 */
import { changesOf, promptsWithCommandsOnly } from '../work-results.js';
import { markdownKindOf } from '../written-content.js';
import { countOutcomes, fileStatus } from './file-outcomes.js';
import { activeTimeOf, readTurns } from './read-turns.js';
import { groupSteps, summarizeStep } from './steps.js';
import { addTokens, noTokens } from './token-use.js';
import { fold } from './words.js';

export const SKILL_VIAS = ['tool', 'typed', 'read', 'shell'];
export const noVias = () => Object.fromEntries(SKILL_VIAS.map((v) => [v, 0]));

/** The entry of a map, made when it is not there yet. */
export function entryOf(map, key, make) {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
}

/**
 * The part of a session inside a period. A session can go on for weeks: only the prompts given in
 * the period count, with all they led to, and the time, tokens and replies recorded in it. A
 * prompt without a time stands with the one before it (else the next one); a record without any
 * times is left whole, since its dates are the session's.
 */
function inPeriodOf(read, isIn) {
  let time = read.turns.find((t) => t.time !== null)?.time ?? null;
  const turns = read.turns.filter((t) => {
    time = t.time ?? time;
    return isIn(time);
  });
  const part = { tokens: noTokens(), subagentTokens: noTokens(), models: {} };
  for (const u of read.uses.filter((x) => isIn(x.time))) {
    addTokens(u.subagent ? part.subagentTokens : part.tokens, u.tokens);
    if (u.model) part.models[u.model] = (part.models[u.model] || 0) + 1;
  }
  return {
    ...part,
    kept: new Set(turns),
    turns,
    toolCalls: turns.reduce((n, t) => n + t.tools.length, 0),
    compactions: read.compactions.filter((c) => isIn(c.time)),
    activeMs: activeTimeOf(read.times.filter(isIn))
  };
}

/** The steps of the network: also by the files commands changed, which the app lists itself. */
function workOfTurns({ turns, links }) {
  const byCommand = new Map();
  for (const l of links) if (l.kind === 'changed' && l.how === 'command') entryOf(byCommand, turns[l.turn], () => new Set()).add(l.path);
  return new Map(groupSteps(turns, byCommand).flatMap((step, i) => step.turns.map((t) => [t, i])));
}

/** The later of two times, either of which may not be recorded. */
const isLater = (a, b) => (a ?? -Infinity) > (b ?? -Infinity);

/**
 * Each file of the steps once: what became of it after the session's last write, also when that came
 * after the period. Without a time the session's end stands in; without either it is not known
 * whether the file is as it was left. `whole` are the steps of the whole session.
 */
function filesOfSteps(steps, whole, sessionEnd, statusOf) {
  const lastWrites = new Map();
  for (const f of whole.flatMap((s) => s.files)) if (!lastWrites.has(f.path) || isLater(f.lastWrite, lastWrites.get(f.path))) lastWrites.set(f.path, f.lastWrite);
  const inSteps = new Set(steps.flatMap((s) => s.files.map((f) => f.path)));
  return [...lastWrites]
    .filter(([p]) => inSteps.has(p))
    .map(([p, lastWrite]) => {
      const when = lastWrite ?? sessionEnd;
      const status = statusOf(p, when);
      return { path: p, lastWrite, status: when === null && status === 'kept' ? 'unknown' : status };
    });
}

/** In a request, a file a later request of the same session wrote again was reworked. */
function setOutcomes(steps, whole, files) {
  const statusOf = new Map(files.map((f) => [f.path, f.status]));
  const lastStep = new Map(whole.flatMap((s) => s.files.map((f) => [f.path, s.index])));
  for (const step of steps) {
    for (const f of step.files) f.status = lastStep.get(f.path) > step.index ? 'reworked' : statusOf.get(f.path);
    step.numbers.filesKept = countOutcomes(step.files).filesKept;
  }
}

/** The place of the step that was the hardest going, or null when none was. */
function hardestStep(steps) {
  const hardest = Math.max(0, ...steps.map((s) => s.numbers.stuckScore));
  return hardest > 0 ? steps.findIndex((s) => s.numbers.stuckScore === hardest) : null;
}

/**
 * How full a session's context was, or null when its records do not say. `sizes` has one number
 * per prompt: the tokens the model had in front of it when it began to answer (where the app only
 * records the end of a reply, then); `shares` the same as a part of the limit, where recorded.
 */
function contextNumbers({ turns, compactions }) {
  const told = turns.map((t) => t.context).filter(Boolean);
  if (!told.length && !compactions.length) return null;
  const sizeOf = (c) => c.first ?? c.last;
  return {
    sizes: told.map(sizeOf),
    shares: told.filter((c) => c.limit).map((c) => sizeOf(c) / c.limit),
    peak: told.reduce((n, c) => Math.max(n, c.peak), 0) || null,
    atEnd: told.some((c) => c.first === null),
    compactions: compactions.length,
    asked: compactions.filter((c) => c.trigger === 'manual').length,
    compactedAt: compactions.map((c) => c.before).filter(Boolean)
  };
}

/** A session's skills: uses by how they started, where the app loaded each from, and how often its file was only read. */
function summarizeSkills(events, skillPaths) {
  const byName = new Map();
  for (const e of events.filter((x) => x.kind === 'skill')) {
    const s = entryOf(byName, e.name, () => ({ name: e.name, calls: 0, via: noVias(), subagent: 0, looked: 0, where: skillPaths[e.name] || null }));
    s.where ||= e.where || null;
    if (e.looked) {
      s.looked += 1;
      continue;
    }
    s.calls += 1;
    s.via[e.via] += 1;
    if (e.subagent) s.subagent += 1;
  }
  return [...byName.values()];
}

/** A session's Markdown files: whether the app loaded it, how often it was read and written. */
function summarizeDocs(events, writes) {
  const byPath = new Map();
  const uses = [
    ...events.filter((e) => e.kind === 'doc').map((e) => ({ ...e, how: e.via })),
    ...writes.filter((w) => w.markdown).map((w) => ({ ...w, how: 'written' }))
  ];
  for (const { path: p, how, subagent } of uses) {
    const d = entryOf(byPath, p, () => ({ path: p, kind: markdownKindOf(p), loaded: 0, read: 0, shell: 0, written: 0, subagent: 0 }));
    d[how] += 1;
    if (subagent) d.subagent += 1;
  }
  return [...byPath.values()];
}

/**
 * What a session's write and edit tool calls wrote, per file: its language, how often it was
 * written, the lines written and, for Markdown, its kind and the count of each element. Heading
 * text is kept apart (display-only).
 */
function summarizeWrites(writes) {
  const byPath = new Map();
  const headingsByPath = new Map();
  for (const w of writes) {
    const f = entryOf(byPath, w.path, () => ({ path: w.path, language: w.language, writes: 0, lines: 0 }));
    f.writes += 1;
    f.lines += w.lines;
    if (w.markdown) {
      f.markdownKind = w.markdown.kind;
      f.markdown ||= {};
      for (const [k, n] of Object.entries(w.markdown.counts)) f.markdown[k] = (f.markdown[k] || 0) + n;
    }
    // A file written again repeats its headings: each heading counts once per file
    for (const h of w.headings || []) entryOf(entryOf(headingsByPath, w.path, () => new Map()), fold(h), () => h);
  }
  return { files: [...byPath.values()], headings: [...headingsByPath.values()].flatMap((m) => [...m.values()]) };
}

/** A prompt as the network gets it; its text is for display only. The first one of a chat has nothing before it to correct, whatever its words. */
const promptForNetwork = (t, i, work) => ({
  time: t.time,
  text: t.text,
  work,
  correction: i > 0 && Boolean(t.isCorrection),
  interrupted: Boolean(t.interrupted),
  context: t.context || null,
  compactions: t.compactions || 0,
  afterCompaction: Boolean(t.afterCompaction),
  ...(t.during ? { during: true } : {})
});

/**
 * The flow of one session. `fileOutcome` can be replaced in tests; it reads only the files the
 * session's write tool calls named (lstat), like the scan does.
 */
export function analyzeSessionFlow(transcriptPath, options = {}) {
  const { sessionKey = null, history = null, missingFolders = [], platformServices = null, fileOutcome = fileStatus, from = null, to = null, sessionEnd = null, withLinks = false, notesOf = null, ...reading } = options;
  const read = readTurns(transcriptPath, { ...reading, withLinks, notesOf, homeDir: platformServices ? platformServices.homeDir : null });
  const grouped = groupSteps(read.turns);
  const workOf = withLinks ? workOfTurns(read) : null;

  const isIn = (time) => time === null || time === undefined || ((from === null || time >= from) && (to === null || time <= to));
  // The network cuts by itself: a prompt is asked for there by its place in the whole session
  const part = !withLinks && (from !== null || to !== null) ? inPeriodOf(read, isIn) : null;
  const shown = part || read;
  const whole = grouped.map((s, i) => summarizeStep(s, i));
  const steps = part ? grouped.map((s, i) => s.turns.some((t) => part.kept.has(t)) && summarizeStep(s, i, part.kept)).filter(Boolean) : whole;
  const files = filesOfSteps(steps, whole, sessionEnd, (p, when) => fileOutcome(p, when, platformServices, { history, sessionKey, missingFolders }));
  setOutcomes(steps, whole, files);

  // Writes and skill and document events count in the period they happened in
  const writes = read.writes.filter((w) => isIn(w.time));
  const events = read.events.filter((e) => isIn(e.time));
  const written = summarizeWrites(writes);
  const sum = (key) => steps.reduce((n, s) => n + s.numbers[key], 0);
  return {
    numbers: {
      promptCount: shown.turns.length,
      stepCount: steps.length,
      corrections: sum('corrections'),
      interrupts: sum('interrupts'),
      toolCalls: shown.toolCalls,
      toolErrors: sum('toolErrors'),
      ...countOutcomes(files),
      repeatEdits: sum('repeatEdits'),
      startedAt: read.startedAt,
      endedAt: read.endedAt,
      activeMs: shown.activeMs,
      tokens: shown.tokens,
      subagentTokens: shown.subagentTokens,
      agentSession: read.agentSession,
      context: contextNumbers(shown),
      models: shown.models,
      stuckStepIndex: hardestStep(steps),
      commandsOnly: promptsWithCommandsOnly(shown.turns),
      skills: summarizeSkills(events, read.skillPaths),
      docs: summarizeDocs(events, writes)
    },
    written: written.files,
    // Each file the session wrote, once, with what became of it
    files,
    display: { headings: written.headings },
    steps,
    // One row per change, for the results (work-results.js)
    changes: changesOf(read.turns),
    listsChangesFrom: read.listsChangesFrom,
    // For the network of prompts and files (prompt-network.js), only when asked for; numbersOnly()
    // leaves it out
    ...(withLinks ? { prompts: read.turns.map((t, i) => promptForNetwork(t, i, workOf.get(t))), links: read.links, gitPlaced: read.gitPlaced, calls: read.calls, skillUses: read.skillUses } : {}),
    ...(notesOf !== null ? { notes: read.notes } : {})
  };
}

/** The parts of a flow that may be kept: numbers and paths, no prompt text or words. */
export function numbersOnly(flow) {
  return {
    numbers: flow.numbers,
    written: flow.written,
    files: flow.files,
    steps: flow.steps.map((s) => ({ index: s.index, numbers: s.numbers, files: s.files })),
    changes: flow.changes.map(({ display: _shown, ...row }) => row)
  };
}
