/**
 * The network of prompts and files: which files each prompt looked at and changed, and which
 * later prompt came back to them. Built from what the app's records say (prompt-flow.js,
 * `withLinks`), in memory, when the window asks for it, and kept nowhere (AGENTS.md rule 6):
 * it links no file to a session in the scan, changes no label and nothing cleanup offers.
 *
 * A link is recorded when the app wrote it down: a read, write or edit call, or its own list
 * of the files a command changed. It is likely when only a command names the file it reads.
 *
 * The path of a prompt is its calls in order, like ones together: looked, changed, ran tests, a
 * build or a check (known from the command's label only, shellCommandKinds). It is what the app
 * did, never what it thought: its text and thinking are not read here (prompt-reasoning.js does, for
 * the one prompt that is opened). Which prompts are one piece of work is an estimate (groupSteps in
 * flow/steps.js), as in Wrapped.
 *
 * What it does not draw: that two files were changed by the same prompt. On real work such
 * pairs were as frequent as in the same work shuffled, so they say nothing. A file a large
 * part of the prompts changes (a version file, a main stylesheet) links everything with
 * everything; it is listed apart and joins no two prompts.
 *
 * Several apps can be in one network: the scanned one, an editor's extensions, and other apps the
 * user added (atlas-service.js, peerNetworkFlows). A file more than one of them changed is where
 * they meet. An order between two apps is told only from times both recorded. An app whose
 * prompts the user did not allow is there as stretches of work without a text (`unread`).
 */
import path from 'node:path';
import { handOvers } from './hand-overs.js';
import { withoutWorktree } from './line-origins.js';
import { RUNS, pathOfCalls } from './network/call-parts.js';
import { appsByFile, changedFilesOf, countByFile, hubsOf, markTurns, stepsBack } from './network/coming-back.js';
import { NetworkRecords, isInside } from './network/gather.js';
import { promptsToShow } from './network/shown.js';
import { NetworkView } from './network/view.js';
import { projectKnowledge } from './project-knowledge.js';
import { unfinishedWork } from './unfinished.js';

export const MAX_NETWORK_PROMPTS = 400;
export { withoutWorktree, pathOfCalls };

const OPTIONS = {
  from: null,
  to: null,
  nameOf: (p) => path.basename(p),
  statusOf: () => null,
  isHere: () => true,
  savedAt: () => null,
  keyOf: null,
  wanted: null,
  maxPrompts: MAX_NETWORK_PROMPTS
};

/** Gives each prompt its path (`way`). */
function addPaths(prompts) {
  const ranLater = new Set();
  for (const p of prompts.toReversed()) {
    p.way = pathOfCalls(p.calls, p.files);
    // Tests that ran after the next prompt of the round was written ran after this one's changes too
    if (ranLater.has(p.round)) p.way.unchecked = false;
    if (p.way.parts.some((x) => RUNS.has(x.kind))) ranLater.add(p.round);
  }
}

/**
 * How each app came to know the project (projectKnowledge), told by the place of each prompt; null
 * when more than one project is shown, as chats of others know others.
 */
function knowledgeOf({ prompts, copied, at, loaded }) {
  if (!prompts[0]?.place || prompts.some((p) => p.place !== prompts[0].place)) return null;
  // A chat that began as a copy had open what the first one had: there its prompts are told again
  const copies = copied.filter((c) => at.has(c.of)).map(({ of, ...c }) => ({ p: { ...prompts[at.get(of)], ...c }, i: at.get(of) }));
  const told = [...prompts.map((p, i) => ({ p, i })), ...copies].sort((a, b) => a.i - b.i);
  const { apps, knew } = projectKnowledge(told.map((t) => t.p), { inProject: (file, p) => isInside(p.place, file), loadedOf: (id) => loaded.get(id) || [] });
  const placed = (row) => ({ ...row, prompt: told[row.prompt].i });
  return {
    knew: new Map([...knew].map(([k, v]) => [told[k].i, v])),
    apps: apps.map((a) => ({ ...a, points: a.points.map(placed), chats: a.chats.map((c) => ({ ...c, first: told[c.first].i, wrote: c.wrote.map(placed) })) }))
  };
}

/** What one chat wrote down and another one, or its own later part, opened after. */
function notesHandedOn({ prompts, copied, at, notes, loaded, begun }) {
  const inCopy = new Set(copied.map((c) => `${c.sessionId}|${c.of}`));
  const shown = notes.filter((e) => at.has(e.of)).map(({ of, ...e }) => ({ ...e, prompt: at.get(of) }));
  return handOvers(shown, prompts, { loadedOf: (id) => loaded.get(id) || [], begunAt: (id) => begun.get(id) ?? null, holds: (id, of) => inCopy.has(`${id}|${of}`) });
}

/**
 * @param {Array<object>} sessions sessions as buildWrapped gives them with `withLinks`, each with
 *   `project: {name, path}|null`, `app: {key, name}`, `likely` when its records are recognised
 *   and not verified, `tool` whose records it is (resume-command.js), `unread` for a stretch of work
 *   without its prompt, and `onlyTurns` (a Set) when only some of its prompts belong here
 * @param {{from?: number|null, to?: number|null, nameOf?: (p: string) => string, statusOf?: (p: string) => string|null, isHere?: (p: string) => boolean, savedAt?: (p: string) => number|null, keyOf?: ((p: string) => string)|null, wanted?: ((p: string) => boolean)|null, maxPrompts?: number}} options
 *   `isHere`: whether what is shown knows everyone who changed this file, so apps can meet in it;
 *   `nameOf` gives the name a file is shown by, `statusOf` whether a changed file is still there,
 *   `savedAt` when it was last saved (null when not known), `keyOf` the name a changed file is
 *   asked for by when the user opens a change of it, `wanted` the file whose story was asked for
 */
export function buildPromptNetwork(sessions, options = {}) {
  const given = { ...OPTIONS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  const records = new NetworkRecords(sessions, given);
  const { prompts } = records;
  addPaths(prompts);
  const unfinished = unfinishedWork(prompts.map((p) => ({ ...p, parts: p.way.parts, wentOn: records.wentOn.has(p.of) })));

  const changedBy = countByFile(prompts, changedFilesOf);
  const readBy = countByFile(prompts, (p) => [...p.files].filter(([, e]) => e.read).map(([file]) => file));
  const apps = appsByFile(prompts);
  const met = new Map([...apps].filter(([file, by]) => by.size > 1 && given.isHere(file)));
  for (const file of met.keys()) markTurns(prompts, file);
  const hubs = hubsOf(prompts, changedBy);
  const steps = stepsBack(prompts, hubs);

  const toShow = promptsToShow(prompts, { changedBy, met, wanted: given.wanted, unfinished, max: given.maxPrompts });
  const view = new NetworkView({ records, changedBy, readBy, apps, met, hubs, steps, unfinished, knowledge: knowledgeOf(records), ...toShow }, given);
  const chains = view.fileChains();
  const network = {
    apps: records.apps,
    prompts: view.shown.map((i) => view.prompt(i)),
    files: view.files,
    steps: view.stepsBack(),
    meetings: view.meetings(),
    numbers: view.numbers(),
    unfinished: view.unfinishedWork(),
    handed: view.handedOn(notesHandedOn(records)),
    knowledge: view.knowledgeOfApps(),
    skills: view.skills(),
    stats: view.stats(chains)
  };
  view.addFileDetails(chains);
  return network;
}
