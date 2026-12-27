/**
 * The Network view's numbers: which files prompts came back to, how long until a changed file
 * was changed again, how many files a prompt changes, which places in a file several prompts
 * changed, and how many prompts a piece of work had. Over the whole period, also the
 * prompts too early to be drawn. (Passes between apps are counted from the story the window
 * tells, so the two cannot differ: projectStory in src/ui/public/network/stories.js.)
 *
 * Pure counts of what the records say, worked out with the network and kept nowhere. They judge
 * nothing: a file changed often can be one that was hard to get right, or simply where the work
 * is. Files changed together are not counted (see prompt-network.js).
 */
const HOUR = 3600000;
/** Up to when a next change counts as within an hour, a day, a week; after that it is later. */
export const AGAIN_LIMITS = Object.freeze({ hour: HOUR, day: 24 * HOUR, week: 7 * 24 * HOUR });
/** Below this many, a typical time is not told. */
export const MIN_TYPICAL = 5;
const MAX_FILES = 24;
const MAX_WIDEST = 5;
const MAX_LONGEST = 5;
const MAX_PLACES = 12;
const MAX_WORKS = 8;

const middle = (values) => {
  const v = [...values].sort((a, b) => a - b);
  const at = v.length / 2;
  return v.length % 2 ? v[Math.floor(at)] : (v[at - 1] + v[at]) / 2;
};
/** A change that may be none of the prompt's own (`whose` in flow/file-links.js): never counted as one. */
const maybeNot = (e) => Boolean(e.likely && e.whose);
const dayOf = (t) => new Date(t).toDateString();

/**
 * A prompt with those written while the AI was still at work on it, as one: which of them a
 * change was for is not recorded, and going on with a file is not coming back to it. `at` is the
 * place of the first one in `prompts`.
 */
function rounds(prompts) {
  const out = new Map();
  prompts.forEach((p, at) => {
    const key = p.round ?? at;
    const r = out.get(key);
    if (!r) return out.set(key, { ...p, at });
    if (r.files === prompts[r.at].files) r.files = new Map(r.files);
    for (const [file, e] of p.files) {
      const own = r.files.get(file);
      const changes = [own, e].filter((x) => x?.changed);
      // Of one that may be another's and one that is surely its own, only the sure one counts
      const sure = changes.filter((x) => !maybeNot(x));
      if (!changes.length) continue;
      const kept = sure.length ? sure : changes;
      r.files.set(file, { ...kept[0], times: kept.flatMap((x) => (x.times.length ? x.times : (x === own ? r : p).timed ? [(x === own ? r : p).time] : [])) });
    }
  });
  return [...out.values()];
}

/**
 * @param {Array<{time: number|null, timed: boolean, app: number, unread: boolean, files: Map<string, {changed: number, times: number[]}>}>} prompts
 *   as buildPromptNetwork orders them
 * @param {{isHere?: (p: string) => boolean, folderOf?: (p: string) => string}} options
 *   `isHere`: whether everyone who changed this file is known; others are left out where that
 *   matters, and counted
 * @returns numbers whose `file` is a path and whose `prompt` is a place in `prompts`
 */
export function networkNumbers(prompts, { isHere = () => true, folderOf = () => '' } = {}) {
  const byFile = new Map();
  const reach = { prompts: 0, one: 0, few: 0, many: 0, typical: null, widest: [] };
  const sizes = [];
  // Changes Git or another command may have made instead: which is not recorded
  let unsure = 0;
  rounds(prompts).forEach((p) => {
    const prompt = p.at;
    const all = [...p.files].filter(([, e]) => e.changed);
    const changed = all.filter(([, e]) => !maybeNot(e));
    unsure += all.length - changed.length;
    for (const [file, e] of changed) {
      const times = e.times.length ? e.times : p.timed ? [p.time] : [];
      (byFile.get(file) || byFile.set(file, []).get(file)).push({ app: p.app, unread: p.unread, from: times.length ? Math.min(...times) : null, to: times.length ? Math.max(...times) : null });
    }
    // A stretch of work without its prompts can be several of them
    if (p.unread || !changed.length) return;
    const n = changed.length;
    reach.prompts += 1;
    reach[n === 1 ? 'one' : n <= 5 ? 'few' : 'many'] += 1;
    sizes.push({ prompt, files: n, folders: new Set(changed.map(([f]) => folderOf(f))).size });
  });
  if (sizes.length) reach.typical = middle(sizes.map((s) => s.files));
  reach.widest = sizes.filter((s) => s.files > 1).sort((a, b) => b.files - a.files || b.prompt - a.prompt).slice(0, MAX_WIDEST);

  const files = { total: 0, again: 0, elsewhere: 0, unsure, top: [] };
  // Every file has a last change, so what is counted is the waits between changes, not the share
  // of changes that had a next one: that would only be the number of files again
  const again = { waits: 0, hour: 0, day: 0, week: 0, later: 0, untimed: 0, typicalMs: null, longest: [] };
  const top = [];
  const waits = [];
  for (const [file, list] of byFile) {
    if (!isHere(file)) {
      files.elsewhere += 1;
      continue;
    }
    files.total += 1;
    const timed = list.filter((c) => c.from !== null);
    if (list.length > 1) {
      files.again += 1;
      top.push({
        file,
        prompts: list.filter((c) => !c.unread).length,
        stretches: list.filter((c) => c.unread).length,
        apps: [...new Set(list.map((c) => c.app))].sort((a, b) => a - b),
        // Only when every change has a time: else the dates would leave some out
        days: timed.length === list.length ? new Set(list.flatMap((c) => [dayOf(c.from), dayOf(c.to)])).size : null,
        from: timed.length === list.length ? Math.min(...list.map((c) => c.from)) : null,
        to: timed.length === list.length ? Math.max(...list.map((c) => c.to)) : null
      });
    }
    // A change without a time can be the next one of any other: nothing is said of this file
    if (timed.length < list.length) {
      if (list.length > 1) again.untimed += 1;
      continue;
    }
    timed.sort((a, b) => a.from - b.from || a.to - b.to);
    timed.forEach((c, i) => {
      const next = timed[i + 1];
      if (!next) return;
      // Two apps at work at once: the next one began before this one was done
      const ms = Math.max(0, next.from - c.to);
      again.waits += 1;
      again[ms <= AGAIN_LIMITS.hour ? 'hour' : ms <= AGAIN_LIMITS.day ? 'day' : ms <= AGAIN_LIMITS.week ? 'week' : 'later'] += 1;
      waits.push({ file, ms });
    });
  }
  files.top = top.sort((a, b) => b.prompts + b.stretches - (a.prompts + a.stretches) || (b.to ?? 0) - (a.to ?? 0) || a.file.localeCompare(b.file)).slice(0, MAX_FILES);
  if (waits.length >= MIN_TYPICAL) again.typicalMs = middle(waits.map((w) => w.ms));
  // Each file once, by its longest wait of more than a day
  const seen = new Set();
  again.longest = waits
    .filter((w) => w.ms > AGAIN_LIMITS.day)
    .sort((a, b) => b.ms - a.ms || a.file.localeCompare(b.file))
    .filter((w) => !seen.has(w.file) && seen.add(w.file))
    .slice(0, MAX_LONGEST);
  return { files, again, reach };
}

/**
 * The places in files more than one prompt changed: lines that were replaced, by different
 * prompts, where they stand now. Lower bounds: a change whose lines are not recorded is not in it.
 * @param {Map<string, {places: Array<object>, by: Map}>} chains by file, as lineChain gives them
 * @param {Array<object>} prompts @param {Map<string, number>} promptOf a change's id → its prompt
 */
export function placeNumbers(chains, prompts, promptOf) {
  const out = { total: 0, two: 0, three: 0, more: 0, files: 0, unplaced: 0, top: [] };
  const top = [];
  for (const [file, { places, by }] of chains) {
    // A stretch of work without its prompts can be several of them: nothing is counted there
    const known = places
      .filter(({ ids }) => !ids.some((id) => prompts[promptOf.get(id)]?.unread))
      .map(({ from, to, ids }) => ({ file, from, to, prompts: new Set(ids.filter((id) => promptOf.has(id)).map((id) => prompts[promptOf.get(id)].round ?? id)).size }))
      .filter((p) => p.prompts > 1);
    if ([...by].some(([id, b]) => b.unplaced && promptOf.has(id))) out.unplaced += 1;
    if (known.length) out.files += 1;
    for (const p of known) {
      out.total += 1;
      out[p.prompts === 2 ? 'two' : p.prompts === 3 ? 'three' : 'more'] += 1;
    }
    top.push(...known);
  }
  out.top = top.sort((a, b) => b.prompts - a.prompts || b.to - b.from - (a.to - a.from) || a.file.localeCompare(b.file) || a.from - b.from).slice(0, MAX_PLACES);
  return out;
}

/**
 * How many prompts each piece of work that changed a file had. Which prompts belong together is
 * an estimate (groupSteps in prompt-flow.js), and many prompts can simply be a bigger piece of
 * work: it is a count, never a grade.
 */
export function workNumbers(prompts) {
  const works = new Map();
  prompts.forEach((p, i) => {
    if (!p.unread) (works.get(p.work) || works.set(p.work, []).get(p.work)).push(i);
  });
  const out = { total: 0, one: 0, few: 0, more: 0, longest: [] };
  const longest = [];
  for (const list of works.values()) {
    if (!list.some((i) => [...prompts[i].files.values()].some((e) => e.changed && !maybeNot(e)))) continue;
    const n = list.length;
    out.total += 1;
    out[n === 1 ? 'one' : n <= 3 ? 'few' : 'more'] += 1;
    if (n === 1) continue;
    const timed = list.every((i) => prompts[i].timed);
    // The last test, build or code check of the whole piece of work
    const run = list.flatMap((i) => prompts[i].way?.parts || []).findLast((x) => ['test', 'build', 'check'].includes(x.kind)) || null;
    longest.push({ prompt: list[0], prompts: n, corrections: list.slice(1).filter((i) => prompts[i].correction).length, ms: timed ? Math.max(0, prompts[list.at(-1)].time - prompts[list[0]].time) : null, run: run ? { kind: run.kind, failed: run.failed > 0, ...(run.untold ? { untold: true } : {}) } : null });
  }
  out.longest = longest.sort((a, b) => b.prompts - a.prompts || b.prompt - a.prompt).slice(0, MAX_WORKS);
  return out;
}
