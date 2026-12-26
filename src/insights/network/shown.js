/** Which prompts of a network the window gets, and which pieces of work they are in. */
import { withoutWorktree } from '../line-origins.js';

/**
 * By file, how often a prompt tried to change it and failed. That is not a link: the file's story
 * says it was tried, where the file is known (`changedBy`).
 */
export function triedBy(prompt, changedBy) {
  const tried = new Map();
  for (const call of prompt.calls) {
    if (!call.failed || call.kind !== 'change') continue;
    for (const file of call.changed.map(withoutWorktree)) if (changedBy.has(file)) tried.set(file, (tried.get(file) || 0) + 1);
  }
  return tried;
}

/**
 * The newest prompts with files, at most `max`, and with them what would leave a story or a list
 * incomplete: every prompt of the files apps meet in (`met`) and of the one the window asked for
 * (`wanted`), those that tried to change a known file, used a skill or left work unfinished, and
 * the other prompts of the same pieces of work.
 * @returns {{shown: number[], shownAt: Map<number, number>, works: Map<string, number[]>, workIds: Map<string, number>, withFiles: number, latest: number}}
 *   `shown` by their places, oldest first, and `shownAt` the other way round
 */
export function promptsToShow(prompts, { changedBy, met, wanted, unfinished, max }) {
  const newest = (isOne) => prompts.flatMap((p, i) => (isOne(p) ? [i] : [])).slice(-max);
  const latest = new Set([
    ...newest((p) => p.files.size),
    ...newest((p) => [...p.files].some(([file, e]) => e.changed && met.has(file))),
    ...(wanted ? newest((p) => [...p.files.keys()].some(wanted)) : [])
  ]);
  const chosen = [
    ...latest,
    ...newest((p) => !p.files.size && triedBy(p, changedBy).size),
    ...unfinished.map((u) => u.prompt),
    ...newest((p) => p.skills.some((s) => s.uses))
  ];
  const works = Map.groupBy(prompts.keys(), (i) => prompts[i].work);
  const shownWorks = [...new Set(chosen.map((i) => prompts[i].work))];
  const shown = shownWorks.flatMap((w) => works.get(w)).sort((a, b) => a - b);
  return {
    shown,
    shownAt: new Map(shown.map((i, n) => [i, n])),
    works,
    workIds: new Map(shownWorks.map((w, n) => [w, n])),
    withFiles: prompts.filter((p) => p.files.size).length,
    latest: latest.size
  };
}
