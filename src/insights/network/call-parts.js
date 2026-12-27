/**
 * The path of a prompt: its calls in order, like ones together (looked, changed, ran tests, a
 * build or a check). Known from the kinds and files of the calls only, never from their text.
 */
import { withoutWorktree } from '../line-origins.js';
import { isMarkdownPath } from '../written-content.js';

/** The parts that run something and have a result. */
export const RUNS = new Set(['test', 'build', 'check']);

const addNew = (list, more) => {
  for (const x of more) if (!list.includes(x)) list.push(x);
};

/** Whether a call goes on with the last part. Tests that failed and tests that did not are two: what came between them is the point. */
function goesOn(last, kind, { failed, untold }) {
  if (last?.kind !== kind) return false;
  return !RUNS.has(kind) || (last.failed > 0 === failed && Boolean(last.untold) === untold);
}

/**
 * How one thing a command did ended. An error is of the last thing it ran, and whether what ran
 * before it had one too is not in the record.
 */
function endOf(call, kind, isLast) {
  const unclear = call.failed ? !isLast || call.unclear?.includes(kind) : call.endUntold;
  const untold = RUNS.has(kind) && Boolean(call.untold?.includes(kind) || unclear);
  return { failed: Boolean(call.failed && isLast && kind !== 'look' && !untold), untold, mixed: Boolean(untold && call.failed) };
}

class PathParts {
  constructor(files) {
    this.files = files;
    this.parts = [];
    this.other = 0;
  }

  /** Of the files a call names, those the prompt is linked to: a word that is no such file stays out. */
  linked(paths) {
    return [...new Set(paths.map(withoutWorktree))].filter((f) => this.files.has(f));
  }

  add(kind, files, end) {
    let part = this.parts.at(-1);
    if (!goesOn(part, kind, end)) this.parts.push((part = { kind, calls: 0, failed: 0, files: [] }));
    part.calls += 1;
    if (end.failed) part.failed += 1;
    if (end.untold) part.untold = (part.untold || 0) + 1;
    if (end.mixed) part.mixed = (part.mixed || 0) + 1;
    addNew(part.files, files);
    return part;
  }

  addCall(call) {
    if (call.kind === 'other') this.other += 1;
    else if (call.kind === 'command') this.addCommand(call);
    else {
      const changes = call.kind === 'change';
      const part = this.add(call.kind, this.linked(changes ? call.changed : call.read), { failed: Boolean(call.failed && changes), untold: false });
      if (call.agent) this.addAgent(part, call.agent);
    }
  }

  /** One command may change files and then test them. */
  addCommand(call) {
    const files = { change: this.linked(call.changed), look: this.linked(call.read) };
    const does = [...(files.change.length ? ['change'] : []), ...call.labels];
    if (!does.length) does.push(files.look.length ? 'look' : 'command');
    does.forEach((kind, i) => this.add(kind, files[kind] || [], endOf(call, kind, i === does.length - 1)));
  }

  /** An agent's own calls in short: how many files it looked at, and what it ran, last outcome last. */
  addAgent(part, calls) {
    const did = (part.did ||= { looked: [], runs: [], commands: 0, web: 0 });
    for (const { kind, files, calls: n, failed, untold } of pathOfCalls(calls, this.files).parts) {
      if (kind === 'change') addNew(part.files, files);
      if (kind === 'look') addNew(did.looked, files);
      if (kind === 'command') did.commands += n;
      if (kind === 'web') did.web += n;
      if (RUNS.has(kind)) did.runs = [...did.runs.filter((r) => r.kind !== kind), { kind, failed: failed > 0, untold: Boolean(untold) }];
    }
  }

  /** Whether code changed after the last test, build or check the record knows of. */
  get unchecked() {
    const lastRun = this.parts.findLastIndex((p) => RUNS.has(p.kind));
    return this.parts.slice(lastRun + 1).some((p) => p.kind === 'change' && p.files.some((f) => !isMarkdownPath(f)));
  }
}

/**
 * A prompt's calls as the parts of its path: like calls in a row are one part. `files` are the
 * files the prompt is linked to. `untold` counts the runs whose result the record does not hold
 * (shellCommandRuns), and `mixed` those whose command ended with an error that may be of something
 * else in it. Work given to an agent stays one part: `files` are those it changed, `did` what else
 * it did.
 * @returns {{parts: Array<{kind: string, calls: number, failed: number, untold?: number, mixed?: number, did?: object, files: string[]}>, other: number, calls: number, ms: number|null, unchecked: boolean}}
 */
export function pathOfCalls(calls, files) {
  const path = new PathParts(files);
  for (const call of calls) path.addCall(call);
  const times = calls.map((c) => c.time).filter((t) => t !== null);
  return { parts: path.parts, other: path.other, calls: calls.length, ms: times.length > 1 ? Math.max(...times) - Math.min(...times) : null, unchecked: path.unchecked };
}
