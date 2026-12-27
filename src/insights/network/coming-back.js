/**
 * Between prompts: the files several apps meet in, the hubs nearly every prompt changes, and
 * which later prompt came back to what an earlier one left.
 */
import { valueAt } from './gather.js';

/** A file this many prompts changed, and this share of those that changed any, is a hub. */
export const HUB_MIN_PROMPTS = 4;
export const HUB_MIN_SHARE = 0.2;

export const changedFilesOf = (p) => [...p.files].filter(([, e]) => e.changed).map(([file]) => file);
const byTime = (a, b) => a.at - b.at || a.i - b.i;

/** How many prompts have each file in the list `filesOf` gives. */
export function countByFile(prompts, filesOf) {
  const counts = new Map();
  for (const p of prompts) for (const file of filesOf(p)) counts.set(file, (counts.get(file) || 0) + 1);
  return counts;
}

export function hubsOf(prompts, changedBy) {
  const changing = prompts.filter((p) => changedFilesOf(p).length).length;
  return new Set([...changedBy].filter(([, n]) => n >= HUB_MIN_PROMPTS && n >= changing * HUB_MIN_SHARE).map(([file]) => file));
}

/** By file, the apps that changed it. */
export function appsByFile(prompts) {
  const apps = new Map();
  for (const p of prompts) for (const file of changedFilesOf(p)) valueAt(apps, file, () => new Set()).add(p.app);
  return apps;
}

/**
 * One prompt can change a file, see another app change it, and change it again. Marks, in a file
 * apps meet in, each prompt's turns with it (`turns`): [first, last] change, which no change of
 * another app's falls into.
 */
export function markTurns(prompts, file) {
  const timesOf = (p, e) => {
    if (!e?.changed) return [];
    if (e.times.length) return e.times;
    return p.timed ? [p.time] : [];
  };
  const changes = prompts.flatMap((p, i) => timesOf(p, p.files.get(file)).map((at) => ({ i, at, app: p.app }))).sort(byTime);
  const open = new Map();
  let app = null;
  for (const c of changes) {
    if (c.app !== app) open.clear();
    app = c.app;
    if (open.has(c.i)) open.get(c.i)[1] = c.at;
    else {
      const turn = [c.at, c.at];
      open.set(c.i, turn);
      (prompts[c.i].files.get(file).turns ||= []).push(turn);
    }
  }
}

/** Who touched each file when. Two sessions at work at once do not take turns by their prompts. */
function touchesByFile(prompts) {
  const touches = new Map();
  prompts.forEach((p, i) => {
    for (const [file, e] of p.files) {
      e.at = (e.changed ? e.changedAt : e.readAt) ?? (p.timed ? p.time : null);
      valueAt(touches, file, () => []).push({ i, at: e.at ?? p.time ?? 0, timed: e.at !== null, changed: Boolean(e.changed) });
    }
  });
  return touches;
}

/**
 * From one prompt to a later one that changed again, or looked at, what the earlier one left. The
 * last prompt that changed the file is the one it goes back to. Marks when each prompt touched
 * each of its files (`at`).
 * @returns {Array<{from: number, to: number, changed: string[], read: string[]}>}
 */
export function stepsBack(prompts, hubs) {
  const steps = new Map();
  const isStep = (last, next) => {
    const [a, b] = [prompts[last.i], prompts[next.i]];
    // Within a round the AI went on: it did not come back
    if (a.round === b.round) return false;
    // Without both times, which app came first is not known
    return a.app === b.app || (last.timed && next.timed);
  };
  for (const [file, touches] of touchesByFile(prompts)) {
    if (hubs.has(file)) continue;
    let last = null;
    for (const next of touches.sort(byTime)) {
      if (last && isStep(last, next)) valueAt(steps, `${last.i}-${next.i}`, () => ({ from: last.i, to: next.i, changed: [], read: [] }))[next.changed ? 'changed' : 'read'].push(file);
      if (next.changed) last = next;
    }
  }
  return [...steps.values()].sort((a, b) => a.to - b.to || a.from - b.from);
}
