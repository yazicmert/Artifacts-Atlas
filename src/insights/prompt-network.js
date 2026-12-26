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
 * did, never what it thought: its text and thinking are not read here (prompt-reasoning.js does, for the one prompt that is opened). Which prompts are one piece of
 * work is an estimate (groupSteps in prompt-flow.js), as in Wrapped.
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
import { NO_PROMPT, lineChain, lineMoments, lineOrigins, withoutWorktree } from './line-origins.js';
import { workedAtOnce } from './at-once.js';
import { withoutCopies } from './copied-prompts.js';
import { handOvers, isNote } from './hand-overs.js';
import { networkNumbers, placeNumbers, workNumbers } from './network-numbers.js';
import { skillsOfPrompt, skillsOver } from './network-skills.js';
import { projectKnowledge } from './project-knowledge.js';
import { UNDO, leftByRewind } from './undo-reach.js';
import { unfinishedWork } from './unfinished.js';
import { promptExcerpt } from '../provenance/session-prompt.js';
import { isMarkdownPath } from './written-content.js';

/** A file this many prompts changed, and this share of those that changed any, is a hub. */
export const HUB_MIN_PROMPTS = 4;
export const HUB_MIN_SHARE = 0.2;
export const MAX_NETWORK_PROMPTS = 400;
const EXCERPT_CHARS = 280;
/** Parts of one prompt's path sent to the window, at most; the last ones are kept too. */
const MAX_PATH_PARTS = 120;
const RUNS = new Set(['test', 'build', 'check']);

export { withoutWorktree };

/**
 * A prompt's calls as the parts of its path: like calls in a row are one part. `files` are the
 * files the prompt is linked to, so a word in a command that is no such file stays out.
 * `untold` counts the runs whose result the record does not hold (shellCommandRuns), and
 * `mixed` those whose command ended with an error that may be of something else in it. Work given
 * to an agent stays one part: `files` are those it changed, `did` what else it did.
 * @returns {{parts: Array<{kind: string, calls: number, failed: number, untold?: number, mixed?: number, did?: object, files: string[]}>, other: number, calls: number, ms: number|null, unchecked: boolean}}
 */
export function pathOfCalls(calls, files) {
  const parts = [];
  let other = 0;
  const kept = (list) => [...new Set(list.map(withoutWorktree))].filter((f) => files.has(f));
  const add = (kind, list, failed, untold = false, mixed = false) => {
    const last = parts[parts.length - 1];
    // Tests that failed and tests that did not are two parts: what came between them is the point
    const same = last && last.kind === kind && (!RUNS.has(kind) || (Boolean(last.failed) === failed && Boolean(last.untold) === untold));
    const part = same ? last : { kind, calls: 0, failed: 0, files: [] };
    if (!same) parts.push(part);
    part.calls += 1;
    if (failed) part.failed += 1;
    if (untold) part.untold = (part.untold || 0) + 1;
    if (mixed) part.mixed = (part.mixed || 0) + 1;
    for (const f of list) if (!part.files.includes(f)) part.files.push(f);
    return part;
  };
  // An agent's own calls in short: how many files it looked at, and what it ran, last outcome last
  const addAgent = (part, own) => {
    const its = pathOfCalls(own, files);
    const did = (part.did ||= { looked: [], runs: [], commands: 0, web: 0 });
    for (const p of its.parts) {
      if (p.kind === 'change') for (const f of p.files) if (!part.files.includes(f)) part.files.push(f);
      if (p.kind === 'look') for (const f of p.files) if (!did.looked.includes(f)) did.looked.push(f);
      if (p.kind === 'command') did.commands += p.calls;
      if (p.kind === 'web') did.web += p.calls;
      if (RUNS.has(p.kind)) did.runs = [...did.runs.filter((r) => r.kind !== p.kind), { kind: p.kind, failed: p.failed > 0, untold: Boolean(p.untold) }];
    }
  };
  for (const c of calls) {
    const changed = kept(c.changed);
    const read = kept(c.read);
    if (c.kind === 'other') other += 1;
    else if (c.kind !== 'command') {
      const part = add(c.kind, c.kind === 'change' ? changed : read, c.failed && c.kind === 'change');
      if (c.agent) addAgent(part, c.agent);
    }
    else {
      // One command may change files and then test them. An error is of the last thing it ran
      const does = [...(changed.length ? ['change'] : []), ...c.labels];
      if (!does.length) does.push(read.length ? 'look' : 'command');
      does.forEach((kind, i) => {
        const last = i === does.length - 1;
        // Whether what ran before it had one too is not in the record either
        const untold = RUNS.has(kind) && (Boolean(c.untold?.includes(kind)) || (c.endUntold && !c.failed) || (c.failed && (!last || Boolean(c.unclear?.includes(kind)))));
        add(kind, kind === 'change' ? changed : kind === 'look' ? read : [], c.failed && last && kind !== 'look' && !untold, untold, untold && c.failed);
      });
    }
  }
  const times = calls.map((c) => c.time).filter((t) => t !== null);
  // Code changed after the last test, build or check the record knows of
  const lastRun = parts.findLastIndex((p) => RUNS.has(p.kind));
  const unchecked = parts.some((p, i) => i > lastRun && p.kind === 'change' && p.files.some((f) => !isMarkdownPath(f)));
  return { parts, other, calls: calls.length, ms: times.length > 1 ? Math.max(...times) - Math.min(...times) : null, unchecked };
}

/** projectKnowledge over the prompts and the copies of them, told by the place of each prompt (`i`). */
function knowledgeOf(told, how) {
  const { apps, knew } = projectKnowledge(told.map((t) => t.p), how);
  const at = (k) => told[k].i;
  return {
    knew: new Map([...knew].map(([k, v]) => [at(k), v])),
    apps: apps.map((a) => ({ ...a, points: a.points.map((x) => ({ ...x, prompt: at(x.prompt) })), chats: a.chats.map((c) => ({ ...c, first: at(c.first), wrote: c.wrote.map((w) => ({ ...w, prompt: at(w.prompt) })) })) }))
  };
}

/** The files later chats opened again most, as many as the window lists. */
const MAX_REOPENED = 8;

/** A file saved this much after its last recorded change was changed by something else since. */
const SAVED_LATER_MS = 2 * 60 * 1000;

/**
 * Which shown prompt last changed which lines of a file (line-origins.js), or null when no line
 * can be told: `runs` from top to bottom, `prompt` null for a line whose prompt is not known;
 * `length` null when how long the file was is not recorded; `at` the last recorded change, and
 * `later` whether the file was saved after it, so its lines may be elsewhere now.
 */
function linesOf(once, shownOf, savedAt) {
  if (!once) return null;
  const { runs, length } = lineOrigins(once.map((c) => ({ id: shownOf.get(c.of) ?? null, place: c.place })));
  const known = runs.reduce((n, r) => n + (r.id === null ? 0 : r.n), 0);
  const at = once.at(-1).at;
  return known ? { runs: runs.map((r) => ({ n: r.n, prompt: r.id })), known, length, at, later: savedAt !== null && savedAt > at + SAVED_LATER_MS } : null;
}

/** A file's changes, each once and in their order; null when one has no time, as what came first is not known. */
function inOrder(changes) {
  if (changes.some((c) => c.at === null)) return null;
  const seen = new Set();
  const once = changes.filter((c) => {
    // A session continued as another one can hold the same call twice
    const key = c.call ? `${c.call}|${c.at}` : null;
    return !key || (!seen.has(key) && seen.add(key));
  });
  // Undone, or changed by hand before it was kept: from then on nothing is known of its lines
  const lost = once.filter((c) => c.after).map((c) => ({ of: NO_PROMPT, at: Math.max(c.at, c.after), place: null }));
  return [...once, ...lost].sort((a, b) => a.at - b.at);
}

/** Where each shown prompt changed a file, and how long the file was then (lineMoments): numbers only. */
function momentsOf(once, shownOf) {
  if (!once) return [];
  return lineMoments(once.map((c) => ({ id: shownOf.get(c.of) ?? null, at: c.at, place: c.place })))
    .filter((m) => m.spans.length || m.cuts.length || m.near)
    .map(({ id, ...m }) => ({ prompt: id, ...m }));
}

/**
 * What became of each shown prompt's lines in a file, for its chain: `links` from the prompt whose
 * lines (or what stood in their place) were taken out to the one that did it, and by prompt
 * (`of`) what is not recorded about it. A prompt that is not shown is left out and counted
 * (`elsewhere`). `places`: lines more than one prompt changed, top to bottom.
 */
function chainOf(chain, shownOf) {
  const shown = (id) => shownOf.get(id) ?? null;
  const links = chain.links.map((l) => ({ ...l, from: shown(l.from), to: shown(l.to) }));
  const elsewhere = new Map();
  for (const l of links) for (const [one, other] of [[l.from, l.to], [l.to, l.from]]) if (one !== null && other === null) elsewhere.set(one, (elsewhere.get(one) || 0) + 1);
  return {
    links: links.filter((l) => l.from !== null && l.to !== null),
    of: [...chain.by].filter(([id]) => shown(id) !== null).map(([id, b]) => ({ ...b, prompt: shown(id), lost: b.lost !== null, lostBy: b.lost === null ? null : shown(b.lost), elsewhere: elsewhere.get(shown(id)) || 0 })),
    places: chain.places.map(({ from, to, ids }) => ({ from, to, prompts: ids.map(shown).filter((x) => x !== null), more: ids.filter((id) => shown(id) === null).length }))
  };
}

const isInside = (dir, p) => Boolean(dir) && p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/**
 * @param {Array<object>} flows sessions as buildWrapped gives them with `withLinks`, each with
 *   `project: {name, path}|null`, `app: {key, name}`, `likely` when its records are recognised
 *   and not verified, `tool` whose records it is (resume-command.js), `unread` for a stretch of work without its prompt, and `onlyTurns` (a Set)
 *   when only some of its prompts belong here
 * @param {{from?: number|null, to?: number|null, nameOf?: (p: string) => string, statusOf?: (p: string) => string|null, isHere?: (p: string) => boolean, maxPrompts?: number}} options
 *   `isHere`: whether what is shown knows everyone who changed this file, so apps can meet in it;
 *   `nameOf` gives the name a file is shown by, `statusOf` whether a changed file is still there,
 *   `savedAt` when it was last saved (null when not known), `keyOf` the name a changed file is
 *   asked for by when the user opens a change of it
 */
export function buildPromptNetwork(sessions, { from = null, to = null, nameOf = (p) => path.basename(p), statusOf = () => null, isHere = () => true, savedAt = () => null, keyOf = null, wanted = null, maxPrompts = MAX_NETWORK_PROMPTS } = {}) {
  const prompts = [];
  // A chat continued as another one begins with a copy of it: each prompt counts once
  const flows = withoutCopies(sessions);
  const copied = [];
  const wentOn = new Set();
  // A file a command only names is taken when it is in the session's project, or when a record
  // names it too: a word that merely looks like a file name stays out
  const recorded = new Set();
  for (const flow of flows) for (const l of flow.links || []) if (l.kind === 'changed' || l.how === 'tool') recorded.add(withoutWorktree(l.path));

  const apps = [];
  const appAt = new Map();
  // The instruction files a session's record says were loaded into it
  const loaded = new Map();
  // When each began, and every time a note was read or changed (hand-overs.js)
  const begun = new Map();
  const notes = [];
  const appOf = (flow) => {
    const { key, name } = flow.app || { key: 'own', name: null };
    if (!appAt.has(key)) {
      appAt.set(key, apps.length);
      apps.push({ key, name, prompts: 0, unread: 0, likely: false });
    }
    return appAt.get(key);
  };
  // Every recorded change of a file with where it was, also by prompts outside the period
  const changesOf = new Map();
  // And each prompt's work on it, to tell where two chats were at work at once
  const touches = [];
  const workOf = (nth, i) => `${flows[nth].sessionId}|${flows[nth].prompts[i].work ?? i}`;
  for (const [nth, flow] of flows.entries()) {
    const app = appOf(flow);
    // Going on with a copied prompt's work is going on with that work
    const sameWork = new Map();
    for (const [i, to] of flow.copies || []) sameWork.set(workOf(nth, i), workOf(to.nth, to.turn));
    if (flow.likely) apps[app].likely = true;
    loaded.set(flow.sessionId, [...new Set((flow.numbers?.docs || []).filter((d) => d.loaded).map((d) => withoutWorktree(d.path)))]);
    const began = flow.prompts?.[0]?.time;
    if (typeof began === 'number') begun.set(flow.sessionId, began);
    const byTurn = new Map();
    const left = UNDO[flow.tool]?.reach === 'edits' ? leftByRewind(flow.links) : new Map();
    for (const l of flow.links || []) {
      const file = withoutWorktree(l.path);
      const named = l.kind === 'read' && l.how === 'command';
      const likely = named || Boolean(l.likely || (flow.likely && l.how !== 'command'));
      if (named && !recorded.has(file) && !isInside(flow.project?.path, file)) continue;
      if (l.kind === 'changed' && l.change !== null) (changesOf.get(file) || changesOf.set(file, []).get(file)).push({ of: l.whose ? NO_PROMPT : `${nth}|${l.turn}`, app, place: l.change?.place || null, at: l.change?.at ?? l.time, call: l.change?.call || null, after: l.change?.after || null });
      if (!l.whose && isNote(file)) notes.push({ file, of: `${nth}|${l.turn}`, kind: l.kind, at: (l.kind === 'changed' ? l.change?.at : null) ?? l.time, subagent: Boolean(l.subagent), likely, order: l.order ?? 0 });
      const files = byTurn.get(l.turn) || byTurn.set(l.turn, new Map()).get(l.turn);
      const e = files.get(file) || files.set(file, { read: 0, changed: 0, lines: null, sure: new Set(), likely: true, subagent: true, readAt: null, changedAt: null, times: [], spans: [] }).get(file);
      e[l.kind] += 1;
      const kept = l.kind === 'changed' && left.get(`${l.turn}|${l.path}`);
      if (kept) e.left = kept;
      // A file surely looked at and only likely changed is a likely change
      if (!likely) e.sure.add(l.kind);
      e.likely = !e.sure.has(e.changed ? 'changed' : 'read');
      if (l.whose) e.whose = !e.whose || e.whose === l.whose ? l.whose : 'either';
      if (!l.subagent) e.subagent = false;
      if (l.kind === 'changed' && l.lines !== null) e.lines = (e.lines || 0) + l.lines;
      const when = l.kind === 'read' ? 'readAt' : 'changedAt';
      if (l.time !== null && (e[when] === null || l.time < e[when])) e[when] = l.time;
      if (l.time !== null && l.kind === 'changed') {
        e.times.push(l.time);
        // Work Git brought in, or that may be another command's, was not written over a chat's just now
        if (l.whose) continue;
        const at = l.change?.at ?? l.time;
        e.spans.push([at, Math.max(at, l.until ?? at)]);
      }
    }
    // What Git put in place moves the lines of others, and they are no prompt's
    for (const g of flow.gitPlaced || []) (changesOf.get(g.path) || changesOf.set(g.path, []).get(g.path)).push({ of: NO_PROMPT, app, place: g.change?.place || null, at: g.change?.at ?? g.time, call: g.change?.call || null, after: null });
    const ofTurn = (list, i) => (list || []).filter((x) => x.turn === i);
    // A prompt and those written while the AI was still at work on it are one round: which of
    // them a change was for is not recorded, so what counts by prompt counts the round
    const heads = [];
    (flow.prompts || []).forEach((p, i) => heads.push(p.during && i ? heads[i - 1] : i));
    const roundOf = (i) => (flow.copies?.has(heads[i]) ? ((c) => `${c.nth}|${c.turn}`)(flow.copies.get(heads[i])) : `${nth}|${heads[i]}`);
    // The rest of its round: a skill it used was still at work there
    const restOf = (list, i) => (list || []).filter((x) => x.turn >= i && heads[x.turn] === heads[i]);
    const callsByTurn = new Map();
    for (const c of flow.calls || []) (callsByTurn.get(c.turn) || callsByTurn.set(c.turn, []).get(c.turn)).push(c);
    (flow.prompts || []).forEach((p, i) => {
      const asked = typeof p.time === 'number' && !flow.unread ? p.time : null;
      for (const [file, e] of byTurn.get(i) || []) if (e.spans.length) touches.push({ file, app, session: flow.sessionId, prompt: `${nth}|${i}`, copy: asked === null ? null : `${asked}|${p.text}`, asked, begun: e.readAt, changes: e.spans });
      const copy = flow.copies?.get(i);
      if (copy && i < flow.prompts.length - 1) wentOn.add(`${copy.nth}|${copy.turn}`);
      if (copy) return copied.push({ of: `${copy.nth}|${copy.turn}`, sessionId: flow.sessionId, place: flow.project?.path || null });
      if (flow.onlyTurns && !flow.onlyTurns.has(i)) return;
      const time = p.time ?? flow.numbers?.startedAt ?? null;
      if (time !== null && ((from !== null && time < from) || (to !== null && time > to))) return;
      apps[app][flow.unread ? 'unread' : 'prompts'] += 1;
      prompts.push({ time, timed: typeof p.time === 'number', app, unread: Boolean(flow.unread), order: i, of: `${nth}|${i}`, sessionId: flow.sessionId, project: flow.project?.name || null, place: flow.project?.path || null, text: p.text, files: byTurn.get(i) || new Map(), calls: callsByTurn.get(i) || [], skills: flow.skillUses?.some((u) => u.turn === i) ? skillsOfPrompt(ofTurn(flow.skillUses, i), restOf(flow.links, i)) : [], work: sameWork.get(workOf(nth, i)) ?? workOf(nth, i), correction: Boolean(p.correction), interrupted: Boolean(p.interrupted), context: p.context || null, compactions: p.compactions || 0, afterCompaction: Boolean(p.afterCompaction), during: Boolean(p.during), round: roundOf(i) });
    });
  }
  // Oldest first; without times, in the order of their session
  prompts.forEach((p, i) => (p.position = i));
  prompts.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || a.position - b.position);

  const ranLater = new Set();
  for (const p of [...prompts].reverse()) {
    p.way = pathOfCalls(p.calls, p.files);
    // Tests that ran after the next prompt of the round was written ran after this one's changes too
    if (ranLater.has(p.round)) p.way.unchecked = false;
    if (p.way.parts.some((x) => RUNS.has(x.kind))) ranLater.add(p.round);
  }
  const unfinished = unfinishedWork(prompts.map((p) => ({ ...p, parts: p.way.parts, wentOn: wentOn.has(p.of) })));

  const changedBy = new Map();
  let changing = 0;
  for (const p of prompts) {
    let any = false;
    for (const [file, e] of p.files) {
      if (!e.changed) continue;
      any = true;
      changedBy.set(file, (changedBy.get(file) || 0) + 1);
    }
    if (any) changing += 1;
  }
  // Where apps meet: the files more than one of them changed, by which ones
  const appsOfFile = new Map();
  for (const p of prompts) for (const [file, e] of p.files) if (e.changed) (appsOfFile.get(file) || appsOfFile.set(file, new Set()).get(file)).add(p.app);
  const met = new Map([...appsOfFile].filter(([file, a]) => a.size > 1 && isHere(file)));
  // One prompt can change a file, see another app change it, and change it again. For the files
  // apps meet in: each prompt's turns with the file, [first, last] change, which no change of
  // another app's falls into
  for (const file of met.keys()) {
    const timesOf = (p, e) => (!e?.changed ? [] : e.times.length ? e.times : p.timed ? [p.time] : []);
    const all = prompts.flatMap((p, i) => timesOf(p, p.files.get(file)).map((at) => ({ i, at, app: p.app }))).sort((a, b) => a.at - b.at || a.i - b.i);
    const open = new Map();
    let app = null;
    for (const c of all) {
      if (c.app !== app) open.clear();
      app = c.app;
      const e = prompts[c.i].files.get(file);
      if (!open.has(c.i)) open.set(c.i, (e.turns ||= [])[e.turns.push([c.at, c.at]) - 1]);
      open.get(c.i)[1] = c.at;
    }
  }
  const hubs = new Set([...changedBy].filter(([, n]) => n >= HUB_MIN_PROMPTS && n >= changing * HUB_MIN_SHARE).map(([f]) => f));

  // From one prompt to a later one: it changed again, or looked at, what the earlier one left.
  // The last prompt that changed the file is the one it goes back to
  // (by when each touched it: two sessions at work at once do not take turns by their prompts)
  const events = new Map();
  let changes = 0;
  let lookedFirst = 0;
  prompts.forEach((p, i) => {
    for (const [file, e] of p.files) {
      if (e.changed) {
        changes += 1;
        if (e.read && (e.readAt === null || e.changedAt === null || e.readAt <= e.changedAt)) lookedFirst += 1;
      }
      const at = e.changed ? e.changedAt : e.readAt;
      e.at = at ?? (p.timed ? p.time : null);
      (events.get(file) || events.set(file, []).get(file)).push({ i, at: e.at ?? p.time ?? 0, timed: e.at !== null, changed: Boolean(e.changed) });
    }
  });
  const back = new Map();
  for (const [file, list] of events) {
    if (hubs.has(file)) continue;
    list.sort((a, b) => a.at - b.at || a.i - b.i);
    let last = null;
    for (const ev of list) {
      // Without both times, which app came first is not known
      // Within a round the AI went on: it did not come back
      if (last && prompts[last.i].round !== prompts[ev.i].round && (prompts[last.i].app === prompts[ev.i].app || (last.timed && ev.timed))) {
        const key = `${last.i}-${ev.i}`;
        const s = back.get(key) || back.set(key, { from: last.i, to: ev.i, changed: [], read: [] }).get(key);
        s[ev.changed ? 'changed' : 'read'].push(file);
      }
      if (ev.changed) last = ev;
    }
  }
  const steps = [...back.values()].sort((a, b) => a.to - b.to || a.from - b.from);
  const cameBack = new Set(steps.filter((s) => s.changed.length && !prompts[s.to].unread).map((s) => s.to)).size;

  const withFiles = prompts.map((p, i) => i).filter((i) => prompts[i].files.size);
  // A change that failed is not a link: the file's story says it was tried, where it is known
  const triedBy = (p) => {
    const out = new Map();
    for (const c of p.calls) if (c.failed && c.kind === 'change') for (const f of c.changed.map(withoutWorktree)) if (changedBy.has(f)) out.set(f, (out.get(f) || 0) + 1);
    return out;
  };
  // The story of a file apps meet in is told whole, also where it began earlier
  const atMeeting = withFiles.filter((i) => [...prompts[i].files].some(([file, e]) => e.changed && met.has(file))).slice(-maxPrompts);
  // So is the one the window asked for
  const ofWanted = wanted ? withFiles.filter((i) => [...prompts[i].files.keys()].some(wanted)).slice(-maxPrompts) : [];
  const latest = [...new Set([...withFiles.slice(-maxPrompts), ...atMeeting, ...ofWanted])];
  const trying = prompts.map((p, i) => i).filter((i) => !prompts[i].files.size && triedBy(prompts[i]).size).slice(-maxPrompts);
  // The other prompts of a piece of work belong to its line, also those that named no file
  const works = new Map();
  prompts.forEach((p, i) => (works.get(p.work) || works.set(p.work, []).get(p.work)).push(i));
  const open = unfinished.map((u) => u.prompt);
  // And those that used a skill, also when they changed nothing
  const skilled = prompts.map((p, i) => i).filter((i) => prompts[i].skills.some((s) => s.uses)).slice(-maxPrompts);
  const shownWorks = new Set([...latest, ...trying, ...open, ...skilled].map((i) => prompts[i].work));
  const shown = [...new Set([...latest, ...trying, ...open, ...skilled, ...[...shownWorks].flatMap((w) => works.get(w))])].sort((a, b) => a - b);
  const workIds = new Map([...shownWorks].map((w, i) => [w, i]));
  const shownAt = new Map(shown.map((i, n) => [i, n]));
  const fileAt = new Map();
  const files = [];
  const indexOf = (p) => {
    if (!fileAt.has(p)) {
      fileAt.set(p, files.length);
      const status = changedBy.has(p) ? statusOf(p) : null;
      files.push({ name: nameOf(p), hub: hubs.has(p), changedBy: changedBy.get(p) || 0, readBy: 0, apps: [...(appsOfFile.get(p) || [])].sort((a, b) => a - b), gone: status === 'gone', folderGone: status === 'folder-gone', ...(keyOf && changedBy.has(p) ? { key: keyOf(p) } : {}) });
    }
    return fileAt.get(p);
  };
  const readBy = new Map();
  for (const p of prompts) for (const [file, e] of p.files) if (e.read) readBy.set(file, (readBy.get(file) || 0) + 1);

  // The numbers count every prompt; a row leads to its prompt or file where that is shown
  const stats = networkNumbers(prompts, { isHere, folderOf: (p) => path.dirname(p) });
  const shownOf = new Map(shown.map((i, n) => [prompts[i].of, n]));
  // How each app came to know the project: only where one is shown, as chats of others know others
  const oneProject = new Set(prompts.map((p) => p.place)).size === 1 && prompts[0].place;
  // A chat that began as a copy had open what the first one had: there its prompts are told again
  const place = new Map(prompts.map((p, i) => [p.of, i]));
  const told = [...prompts.map((p, i) => ({ p, i })), ...copied.filter((c) => place.has(c.of)).map(({ of, ...c }) => ({ p: { ...prompts[place.get(of)], ...c }, i: place.get(of) }))].sort((a, b) => a.i - b.i);
  const knowledge = oneProject ? knowledgeOf(told, { inProject: (file, p) => isInside(p.place, file), loadedOf: (id) => loaded.get(id) || [] }) : null;
  const headAt = new Map(prompts.map((p, i) => [p.of, i]));
  // What one chat wrote down and another one, or its own later part, opened after
  const inCopy = new Set(copied.map((c) => `${c.sessionId}|${c.of}`));
  const handed = handOvers(notes.filter((e) => headAt.has(e.of)).map(({ of, ...e }) => ({ ...e, prompt: headAt.get(of) })), prompts, { loadedOf: (id) => loaded.get(id) || [], begunAt: (id) => begun.get(id) ?? null, holds: (id, of) => inCopy.has(`${id}|${of}`) });
  const view = {
    apps,
    prompts: shown.map((i) => {
      const p = prompts[i];
      const way = p.way;
      const half = MAX_PATH_PARTS / 2;
      const cut = Math.max(0, way.parts.length - MAX_PATH_PARTS);
      const parts = cut ? [...way.parts.slice(0, half), ...way.parts.slice(-half)] : way.parts;
      return {
        time: p.time,
        sessionId: p.sessionId,
        // Which prompt of its session it is, to ask for one of its changes
        turn: p.order,
        project: p.project,
        app: p.app,
        unread: p.unread,
        timed: p.timed,
        text: p.unread ? null : promptExcerpt(p.text, EXCERPT_CHARS),
        files: [...p.files].map(([file, e]) => ({ file: indexOf(file), changed: e.changed, read: e.read, lines: e.lines, likely: e.likely, subagent: e.subagent, at: e.at, ...(e.likely && e.whose ? { whose: e.whose } : {}), ...(e.turns ? { turns: e.turns } : {}), ...(e.left ? { left: e.left } : {}) })),
        tried: [...triedBy(p)].map(([file, n]) => ({ file: indexOf(file), n })),
        // The skills it used, with the files that changed after each (network-skills.js)
        skills: p.skills.map((s) => ({ ...s, files: s.files.map(indexOf) })),
        work: works.get(p.work).length > 1 ? workIds.get(p.work) : null,
        correction: p.correction,
        interrupted: p.interrupted,
        // How full the model's context was, as the app recorded it (numbers only)
        context: p.context,
        compactions: p.compactions,
        afterCompaction: p.afterCompaction,
        // Written while the AI was at work on an earlier one, and which that was, where it is shown
        ...(p.during ? { during: true, round: shownAt.get(headAt.get(p.round)) ?? null } : {}),
        // What its chat had open before it, and how it came by its files (project-knowledge.js)
        ...(knowledge?.knew.has(i) ? { knew: knowledge.knew.get(i) } : {}),
        path: { ...way, parts: parts.map((x) => ({ ...x, files: x.files.map(indexOf), ...(x.did ? { did: { ...x.did, looked: x.did.looked.length } } : {}) })), cutAt: cut ? half : null, cut }
      };
    }),
    files,
    steps: steps
      .filter((s) => shownAt.has(s.from) && shownAt.has(s.to))
      .map((s) => ({ from: shownAt.get(s.from), to: shownAt.get(s.to), changed: s.changed.map(indexOf), read: s.read.map(indexOf) })),
    // Every file more than one app changed, by which: each file is in one row
    meetings: [...[...met].reduce((rows, [file, set]) => {
      const key = [...set].sort((a, b) => a - b).join('+');
      (rows.get(key) || rows.set(key, { apps: key.split('+').map(Number), files: [] }).get(key)).files.push(file);
      return rows;
    }, new Map()).values()]
      .map((m) => ({ apps: m.apps, count: m.files.length, files: m.files.filter((f) => fileAt.has(f)).map(indexOf) }))
      .sort((a, b) => b.apps.length - a.apps.length || b.count - a.count),
    numbers: {
      prompts: prompts.filter((p) => !p.unread).length,
      withFiles: withFiles.length,
      changing: prompts.filter((p) => !p.unread && [...p.files.values()].some((e) => e.changed)).length,
      files: new Set(prompts.flatMap((p) => [...p.files.keys()])).size,
      // By the prompts that are counted: work shown without its prompts is not in the sentence
      filesChanged: new Set(prompts.flatMap((p) => (p.unread ? [] : [...p.files].filter(([, e]) => e.changed).map(([file]) => file)))).size,
      cameBack,
      changes,
      lookedFirst,
      hubs: hubs.size,
      shown: latest.length,
      notShown: withFiles.length - latest.length
    }
  };
  // Work that seems unfinished, the newest first. A file of it saved after its last recorded
  // change was changed by hand or by another program since, and may be done
  const lastChange = new Map();
  for (const p of prompts) for (const [file, e] of p.files) if (e.changed) for (const t of e.times.length ? e.times : [p.time ?? 0]) lastChange.set(file, Math.max(t, lastChange.get(file) ?? 0));
  view.unfinished = unfinished
    .map((u) => {
      const changed = new Set(works.get(prompts[u.prompt].work).flatMap((k) => [...prompts[k].files].filter(([, e]) => e.changed).map(([file]) => file)));
      return { ...u, prompt: shownAt.get(u.prompt), savedLater: [...changed].some((file) => (savedAt(file) ?? 0) > lastChange.get(file) + SAVED_LATER_MS) };
    })
    .reverse();
  // Each file apps or prompts are known to have changed, once: its changes in their order, and
  // who changed whose lines
  const chains = new Map();
  for (const [file, changes] of changesOf) {
    const once = isHere(file) ? inOrder(changes) : null;
    if (once?.length) chains.set(file, { once, chain: lineChain(once.map((c) => ({ id: c.of, place: c.place }))) });
  }
  // A prompt that is not shown keeps its app and its time
  const passed = (i) => ({ prompt: shownAt.get(i) ?? null, app: prompts[i].app });
  view.handed = {
    files: handed.files.map(({ file, passes, ...f }) => ({ ...f, file: indexOf(file), passes: passes.map((x) => ({ ...x, from: passed(x.from), to: passed(x.to) })) })),
    quiet: handed.quiet.map(indexOf),
    untimed: handed.untimed
  };
  const atOnce = workedAtOnce(touches);
  for (const [p, i] of fileAt) {
    const met = atOnce.get(p);
    if (met) files[i].atOnce = { ...met, prompts: met.prompts.map((of) => shownOf.get(of)).filter((k) => k !== undefined).sort((a, b) => a - b) };
    // Of a file several apps changed: those whose record gives no lines, or gives them in no way read here
    const by = (changesOf.get(p) || []).filter((c) => c.of !== NO_PROMPT);
    const unplaced = new Set(by.map((c) => c.app)).size > 1 ? [...new Set(by.map((c) => c.app))].filter((a) => !by.some((c) => c.app === a && c.place)).sort((a, b) => a - b) : [];
    if (unplaced.length) files[i].unplaced = unplaced;
    files[i].readBy = readBy.get(p) || 0;
    const { once = null, chain = null } = chains.get(p) || {};
    const lines = !files[i].gone && !files[i].folderGone ? linesOf(once, shownOf, savedAt(p)) : null;
    if (lines) files[i].lines = lines;
    const moments = momentsOf(once, shownOf);
    if (moments.length) files[i].moments = moments;
    if (chain) files[i].chain = chainOf(chain, shownOf);
  }
  view.knowledge = (knowledge?.apps || []).map((a) => ({
    ...a,
    reopened: a.reopened.slice(0, MAX_REOPENED).filter((r) => r.n > 1 || a.reopened.length <= MAX_REOPENED).map((r) => ({ file: indexOf(r.file), n: r.n })),
    points: a.points.map((p) => ({ ...p, prompt: shownAt.get(p.prompt) ?? null })),
    chats: a.chats.map((c) => ({ ...c, first: shownAt.get(c.first) ?? null, text: promptExcerpt(prompts[c.first].text, 120), loaded: c.loaded.map(nameOf), wrote: c.wrote.filter((w) => shownAt.has(w.prompt)).map((w) => ({ file: indexOf(w.file), prompt: shownAt.get(w.prompt) })) }))
  }));
  view.skills = skillsOver(prompts).map((s) => {
    const own = s.prompts.filter((i) => shownAt.has(i));
    return { ...s, promptCount: s.prompts.length, prompts: own.map((i) => shownAt.get(i)) };
  });
  // In numbers: places several prompts changed, and how many prompts a piece of work had
  const promptOf = new Map(prompts.map((p, i) => [p.of, i]));
  const spots = placeNumbers(new Map([...chains].map(([file, c]) => [file, c.chain])), prompts, promptOf);
  const work = workNumbers(prompts);
  const placed = (rows) => rows.map(({ file, ...row }) => ({ ...row, name: nameOf(file), file: fileAt.get(file) ?? null }));
  view.stats = {
    files: { ...stats.files, top: placed(stats.files.top) },
    places: { ...spots, top: placed(spots.top) },
    work: { ...work, longest: work.longest.filter((w) => shownAt.has(w.prompt)).map((w) => ({ ...w, prompt: shownAt.get(w.prompt) })) },
    again: { ...stats.again, longest: placed(stats.again.longest) },
    reach: { ...stats.reach, widest: stats.reach.widest.filter((w) => shownAt.has(w.prompt)).map((w) => ({ ...w, prompt: shownAt.get(w.prompt) })) }
  };
  return view;
}
