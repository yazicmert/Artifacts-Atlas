/**
 * The network as the window gets it: files and prompts by their places in two lists, everything
 * else by those places. A file is in the list once something shown names it.
 */
import path from 'node:path';
import { promptExcerpt } from '../../provenance/session-prompt.js';
import { workedAtOnce } from '../at-once.js';
import { NO_PROMPT, lineChain } from '../line-origins.js';
import { networkNumbers, placeNumbers, workNumbers } from '../network-numbers.js';
import { skillsOver } from '../network-skills.js';
import { changedFilesOf } from './coming-back.js';
import { SAVED_LATER_MS, chainOf, inOrder, linesOf, momentsOf } from './file-lines.js';
import { valueAt } from './gather.js';
import { triedBy } from './shown.js';

const EXCERPT_CHARS = 280;
/** Of a chat's first prompt, beside what the app knew of the project then. */
const CHAT_EXCERPT_CHARS = 120;
/** Parts of one prompt's path sent to the window, at most; the last ones are kept too. */
const MAX_PATH_PARTS = 120;
/** The files later chats opened again most, as many as the window lists. */
const MAX_REOPENED = 8;

const inNumbers = (a, b) => a - b;

export class NetworkView {
  /**
   * @param {object} facts what buildPromptNetwork worked out: `records` (NetworkRecords),
   *   `changedBy`, `readBy`, `apps` and `met` by file, `hubs`, `steps`, `knowledge`, and what
   *   promptsToShow gave
   * @param {object} options as buildPromptNetwork takes them
   */
  constructor(facts, options) {
    Object.assign(this, facts);
    this.options = options;
    this.prompts = facts.records.prompts;
    this.files = [];
    this.fileAt = new Map();
    /** The place of a shown prompt in the window's list, by its name. */
    this.shownOf = new Map(this.shown.map((i, n) => [this.prompts[i].of, n]));
  }

  /** The place of a file in the window's list; it is added when it is new. */
  indexOf(file) {
    return valueAt(this.fileAt, file, () => this.files.push(this.newFile(file)) - 1);
  }

  newFile(file) {
    const { nameOf, statusOf, keyOf } = this.options;
    const isChanged = this.changedBy.has(file);
    const status = isChanged ? statusOf(file) : null;
    return {
      name: nameOf(file),
      hub: this.hubs.has(file),
      changedBy: this.changedBy.get(file) || 0,
      readBy: this.readBy.get(file) || 0,
      apps: [...(this.apps.get(file) || [])].sort(inNumbers),
      gone: status === 'gone',
      folderGone: status === 'folder-gone',
      ...(keyOf && isChanged ? { key: keyOf(file) } : {})
    };
  }

  /** The place of a shown prompt in the window's list, or null. */
  placeOf(i) {
    return this.shownAt.get(i) ?? null;
  }

  /** Of rows about prompts, those whose prompt is shown, with its place in the window's list. */
  ofShown(rows) {
    return rows.filter((r) => this.shownAt.has(r.prompt)).map((r) => ({ ...r, prompt: this.shownAt.get(r.prompt) }));
  }

  prompt(i) {
    const p = this.prompts[i];
    const knew = this.knowledge?.knew.get(i);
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
      files: [...p.files].map(([file, e]) => this.link(file, e)),
      tried: [...triedBy(p, this.changedBy)].map(([file, n]) => ({ file: this.indexOf(file), n })),
      // The skills it used, with the files that changed after each (network-skills.js)
      skills: p.skills.map((s) => ({ ...s, files: this.indexesOf(s.files) })),
      work: this.works.get(p.work).length > 1 ? this.workIds.get(p.work) : null,
      correction: p.correction,
      interrupted: p.interrupted,
      // How full the model's context was, as the app recorded it (numbers only)
      context: p.context,
      compactions: p.compactions,
      afterCompaction: p.afterCompaction,
      // Written while the AI was at work on an earlier one, and which that was, where it is shown
      ...(p.during ? { during: true, round: this.placeOf(this.records.at.get(p.round)) } : {}),
      // What its chat had open before it, and how it came by its files (project-knowledge.js)
      ...(knew ? { knew } : {}),
      path: this.path(p.way)
    };
  }

  indexesOf(files) {
    return files.map((f) => this.indexOf(f));
  }

  link(file, e) {
    const link = { file: this.indexOf(file), changed: e.changed, read: e.read, lines: e.lines, likely: e.likely, subagent: e.subagent, at: e.at };
    if (e.likely && e.whose) link.whose = e.whose;
    if (e.turns) link.turns = e.turns;
    if (e.left) link.left = e.left;
    return link;
  }

  /** A prompt's path. Of a very long one the parts in the middle are left out and counted (`cut`). */
  path(way) {
    const half = MAX_PATH_PARTS / 2;
    const cut = Math.max(0, way.parts.length - MAX_PATH_PARTS);
    const parts = cut ? [...way.parts.slice(0, half), ...way.parts.slice(-half)] : way.parts;
    const part = ({ did, ...x }) => ({ ...x, files: this.indexesOf(x.files), ...(did ? { did: { ...did, looked: did.looked.length } } : {}) });
    return { ...way, parts: parts.map(part), cutAt: cut ? half : null, cut };
  }

  stepsBack() {
    return this.steps
      .filter((s) => this.shownAt.has(s.from) && this.shownAt.has(s.to))
      .map((s) => ({ from: this.placeOf(s.from), to: this.placeOf(s.to), changed: this.indexesOf(s.changed), read: this.indexesOf(s.read) }));
  }

  /** Every file more than one app changed, by which: each file is in one row. */
  meetings() {
    const rows = Map.groupBy(this.met, ([, apps]) => [...apps].sort(inNumbers).join('+'));
    return [...rows]
      .map(([apps, files]) => ({ apps: apps.split('+').map(Number), count: files.length, files: files.filter(([f]) => this.fileAt.has(f)).map(([f]) => this.indexOf(f)) }))
      .sort((a, b) => b.apps.length - a.apps.length || b.count - a.count);
  }

  numbers() {
    // By the prompts that are counted: work shown without its prompts is not in the sentence
    const counted = this.prompts.filter((p) => !p.unread);
    const links = this.prompts.flatMap((p) => [...p.files.values()]);
    const changes = links.filter((e) => e.changed);
    const isLookedFirst = (e) => e.read && (e.readAt === null || e.changedAt === null || e.readAt <= e.changedAt);
    return {
      prompts: counted.length,
      withFiles: this.withFiles,
      changing: counted.filter((p) => changedFilesOf(p).length).length,
      files: new Set(this.prompts.flatMap((p) => [...p.files.keys()])).size,
      filesChanged: new Set(counted.flatMap(changedFilesOf)).size,
      cameBack: new Set(this.steps.filter((s) => s.changed.length && !this.prompts[s.to].unread).map((s) => s.to)).size,
      changes: changes.length,
      lookedFirst: changes.filter(isLookedFirst).length,
      hubs: this.hubs.size,
      shown: this.latest,
      notShown: this.withFiles - this.latest
    };
  }

  /**
   * Work that seems unfinished, the newest first. A file of it saved after its last recorded
   * change was changed by hand or by another program since, and may be done.
   */
  unfinishedWork() {
    const lastChange = new Map();
    for (const p of this.prompts) {
      for (const file of changedFilesOf(p)) {
        const { times } = p.files.get(file);
        lastChange.set(file, Math.max(lastChange.get(file) ?? 0, ...(times.length ? times : [p.time ?? 0])));
      }
    }
    const isSavedLater = (file) => (this.options.savedAt(file) ?? 0) > lastChange.get(file) + SAVED_LATER_MS;
    return this.unfinished
      .map((u) => {
        const changed = new Set(this.works.get(this.prompts[u.prompt].work).flatMap((k) => changedFilesOf(this.prompts[k])));
        return { ...u, prompt: this.placeOf(u.prompt), savedLater: [...changed].some(isSavedLater) };
      })
      .reverse();
  }

  /** Notes one chat wrote and another opened. A prompt that is not shown keeps its app and its time. */
  handedOn({ files, quiet, untimed }) {
    const side = (i) => ({ prompt: this.placeOf(i), app: this.prompts[i].app });
    return {
      files: files.map(({ file, passes, ...f }) => ({ ...f, file: this.indexOf(file), passes: passes.map((x) => ({ ...x, from: side(x.from), to: side(x.to) })) })),
      quiet: this.indexesOf(quiet),
      untimed
    };
  }

  knowledgeOfApps() {
    return (this.knowledge?.apps || []).map((a) => ({
      ...a,
      reopened: a.reopened
        .slice(0, MAX_REOPENED)
        .filter((r) => r.n > 1 || a.reopened.length <= MAX_REOPENED)
        .map((r) => ({ file: this.indexOf(r.file), n: r.n })),
      points: a.points.map((p) => ({ ...p, prompt: this.placeOf(p.prompt) })),
      chats: a.chats.map((c) => ({
        ...c,
        first: this.placeOf(c.first),
        text: promptExcerpt(this.prompts[c.first].text, CHAT_EXCERPT_CHARS),
        loaded: c.loaded.map(this.options.nameOf),
        wrote: this.ofShown(c.wrote).map((w) => ({ file: this.indexOf(w.file), prompt: w.prompt }))
      }))
    }));
  }

  skills() {
    return skillsOver(this.prompts).map((s) => ({ ...s, promptCount: s.prompts.length, prompts: s.prompts.filter((i) => this.shownAt.has(i)).map((i) => this.shownAt.get(i)) }));
  }

  /** By file, its changes once and in their order, and who changed whose lines; where every change is known. */
  fileChains() {
    const chains = new Map();
    for (const [file, changes] of this.records.changesOf) {
      const once = this.options.isHere(file) ? inOrder(changes) : null;
      if (once?.length) chains.set(file, { once, chain: lineChain(once.map((c) => ({ id: c.of, place: c.place }))) });
    }
    return chains;
  }

  /** Adds to each file of the list what is told of its lines, and who was at work on it at once. */
  addFileDetails(chains) {
    const atOnce = workedAtOnce(this.records.touches);
    for (const [file, i] of this.fileAt) {
      const told = this.files[i];
      const met = atOnce.get(file);
      if (met) told.atOnce = { ...met, prompts: met.prompts.flatMap((of) => this.shownOf.get(of) ?? []).sort(inNumbers) };
      const unplaced = this.appsWithoutLines(file);
      if (unplaced.length) told.unplaced = unplaced;
      const { once = null, chain = null } = chains.get(file) || {};
      const lines = told.gone || told.folderGone ? null : linesOf(once, this.shownOf, this.options.savedAt(file));
      if (lines) told.lines = lines;
      const moments = momentsOf(once, this.shownOf);
      if (moments.length) told.moments = moments;
      if (chain) told.chain = chainOf(chain, this.shownOf);
    }
  }

  /** Of a file several apps changed: those whose record gives no lines, or gives them in no way read here. */
  appsWithoutLines(file) {
    const changes = (this.records.changesOf.get(file) || []).filter((c) => c.of !== NO_PROMPT);
    const apps = new Set(changes.map((c) => c.app));
    if (apps.size < 2) return [];
    return [...apps].filter((app) => !changes.some((c) => c.app === app && c.place)).sort(inNumbers);
  }

  /** The numbers count every prompt; a row leads to its prompt or file where that is shown. */
  stats(chains) {
    const { files, again, reach } = networkNumbers(this.prompts, { isHere: this.options.isHere, folderOf: (p) => path.dirname(p) });
    const places = placeNumbers(new Map([...chains].map(([file, c]) => [file, c.chain])), this.prompts, this.records.at);
    const work = workNumbers(this.prompts);
    const named = (rows) => rows.map(({ file, ...row }) => ({ ...row, name: this.options.nameOf(file), file: this.fileAt.get(file) ?? null }));
    return {
      files: { ...files, top: named(files.top) },
      places: { ...places, top: named(places.top) },
      work: { ...work, longest: this.ofShown(work.longest) },
      again: { ...again, longest: named(again.longest) },
      reach: { ...reach, widest: this.ofShown(reach.widest) }
    };
  }
}
