/**
 * What the sessions of a network hold, put together: its prompts, oldest first, each with the
 * files it looked at and changed and its calls, and beside them what is told of a file over all
 * prompts (where its changes were, who worked on it when, the notes among them).
 *
 * A prompt has a name (`of`: its session's place in the list and its own place in the session),
 * by which the other modules speak of it.
 */
import path from 'node:path';
import { withoutCopies } from '../copied-prompts.js';
import { isNote } from '../hand-overs.js';
import { NO_PROMPT, withoutWorktree } from '../line-origins.js';
import { skillsOfPrompt } from '../network-skills.js';
import { UNDO, leftByRewind } from '../undo-reach.js';

export const isInside = (dir, p) => Boolean(dir) && p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** The value of a key, made when there is none yet. */
export function valueAt(map, key, make) {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
}
const newList = () => [];
const newMap = () => new Map();

const earlier = (a, b) => (a === null || b < a ? b : a);
/** When a change was made: its own time where the app recorded one, else that of its call. */
const timeOfChange = (l) => l.change?.at ?? l.time;

/** What one prompt did with one file. */
class FileWork {
  read = 0;
  changed = 0;
  lines = null;
  /** The kinds of link that are sure, and whether what it did is only likely: one surely looked at and only likely changed is a likely change. */
  sure = new Set();
  likely = true;
  subagent = true;
  readAt = null;
  changedAt = null;
  /** When it changed the file, and from when to when each change of its own went on. */
  times = [];
  spans = [];

  add(l, likely) {
    this[l.kind] += 1;
    if (!likely) this.sure.add(l.kind);
    this.likely = !this.sure.has(this.changed ? 'changed' : 'read');
    if (l.whose) this.whose = !this.whose || this.whose === l.whose ? l.whose : 'either';
    if (!l.subagent) this.subagent = false;
    if (l.kind === 'changed' && l.lines !== null) this.lines = (this.lines || 0) + l.lines;
    if (l.time !== null) this.addTime(l);
  }

  addTime(l) {
    if (l.kind === 'read') {
      this.readAt = earlier(this.readAt, l.time);
      return;
    }
    this.changedAt = earlier(this.changedAt, l.time);
    this.times.push(l.time);
    // Work Git brought in, or that may be another command's, was not written over a chat's just now
    if (l.whose) return;
    const at = timeOfChange(l);
    this.spans.push([at, Math.max(at, l.until ?? at)]);
  }
}

/** Every file that was changed, or that a record names, not only a command. */
function recordedFiles(flows) {
  const links = flows.flatMap((flow) => flow.links || []);
  return new Set(links.filter((l) => l.kind === 'changed' || l.how === 'tool').map((l) => withoutWorktree(l.path)));
}

/** By prompt, the first one of its round: a prompt and those written while the AI was still at work on it. */
function headsOf(prompts) {
  const heads = [];
  prompts.forEach((p, i) => heads.push(p.during && i ? heads[i - 1] : i));
  return heads;
}

export class NetworkRecords {
  constructor(sessions, { from, to }) {
    this.from = from;
    this.to = to;
    // A chat continued as another one begins with a copy of it: each prompt counts once
    this.flows = withoutCopies(sessions);
    this.recorded = recordedFiles(this.flows);
    this.prompts = [];
    this.apps = [];
    this.appAt = new Map();
    this.copied = [];
    /** The prompts a copy's chat went on after. */
    this.wentOn = new Set();
    /** By session: the instruction files its record says were loaded into it, and when it began. */
    this.loaded = new Map();
    this.begun = new Map();
    /** Every time a note was read or changed (hand-overs.js). */
    this.notes = [];
    /** By file: every recorded change with where it was, also by prompts outside the period. */
    this.changesOf = new Map();
    /** Each prompt's work on a file, to tell where two chats were at work at once. */
    this.touches = [];
    this.flows.forEach((flow, nth) => this.readFlow(flow, nth));
    // Oldest first; without times, in the order of their session
    this.prompts.forEach((p, i) => (p.position = i));
    this.prompts.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || a.position - b.position);
    /** Where a prompt stands, by its name. */
    this.at = new Map(this.prompts.map((p, i) => [p.of, i]));
  }

  appOf(flow) {
    const { key, name } = flow.app || { key: 'own', name: null };
    const at = valueAt(this.appAt, key, () => this.apps.push({ key, name, prompts: 0, unread: 0, likely: false }) - 1);
    if (flow.likely) this.apps[at].likely = true;
    return at;
  }

  readFlow(flow, nth) {
    const app = this.appOf(flow);
    this.loaded.set(flow.sessionId, [...new Set((flow.numbers?.docs || []).filter((d) => d.loaded).map((d) => withoutWorktree(d.path)))]);
    const began = flow.prompts?.[0]?.time;
    if (typeof began === 'number') this.begun.set(flow.sessionId, began);

    const files = this.readLinks(flow, nth, app);
    const calls = Map.groupBy(flow.calls || [], (c) => c.turn);
    const prompts = flow.prompts || [];
    const heads = headsOf(prompts);
    // Going on with a copied prompt's work is going on with that work
    const wentOnWith = new Map([...(flow.copies || [])].map(([i, to]) => [this.workOf(nth, i), this.workOf(to.nth, to.turn)]));
    prompts.forEach((prompt, i) => this.readPrompt({ flow, nth, app, i, heads, wentOnWith, prompt, files: files.get(i) || new Map(), calls: calls.get(i) || [] }));
  }

  /** The files of each prompt of a session, by its place in it. */
  readLinks(flow, nth, app) {
    const byTurn = new Map();
    const left = UNDO[flow.tool]?.reach === 'edits' ? leftByRewind(flow.links) : new Map();
    for (const l of flow.links || []) {
      const file = withoutWorktree(l.path);
      const named = l.kind === 'read' && l.how === 'command';
      // A file a command only names is taken when it is in the session's project, or when a record
      // names it too: a word that merely looks like a file name stays out
      if (named && !this.recorded.has(file) && !isInside(flow.project?.path, file)) continue;
      const likely = named || Boolean(l.likely || (flow.likely && l.how !== 'command'));
      const of = `${nth}|${l.turn}`;
      if (l.kind === 'changed' && l.change !== null) this.addChange(file, { of: l.whose ? NO_PROMPT : of, app, at: timeOfChange(l), change: l.change });
      if (!l.whose && isNote(file)) this.notes.push({ file, of, kind: l.kind, at: l.kind === 'changed' ? timeOfChange(l) : l.time, subagent: Boolean(l.subagent), likely, order: l.order ?? 0 });
      const work = valueAt(valueAt(byTurn, l.turn, newMap), file, () => new FileWork());
      work.add(l, likely);
      const kept = l.kind === 'changed' && left.get(`${l.turn}|${l.path}`);
      if (kept) work.left = kept;
    }
    // What Git put in place moves the lines of others, and they are no prompt's
    for (const g of flow.gitPlaced || []) this.addChange(g.path, { of: NO_PROMPT, app, at: timeOfChange(g), change: { ...g.change, after: null } });
    return byTurn;
  }

  addChange(file, { of, app, at, change }) {
    valueAt(this.changesOf, file, newList).push({ of, app, place: change?.place || null, at, call: change?.call || null, after: change?.after || null });
  }

  readPrompt({ flow, nth, app, i, heads, wentOnWith, prompt: p, files, calls }) {
    const of = `${nth}|${i}`;
    this.addTouches({ flow, app, of, prompt: p, files });
    const copy = flow.copies?.get(i);
    if (copy) {
      const first = `${copy.nth}|${copy.turn}`;
      if (i < flow.prompts.length - 1) this.wentOn.add(first);
      this.copied.push({ of: first, sessionId: flow.sessionId, place: flow.project?.path || null });
      return;
    }
    if (flow.onlyTurns && !flow.onlyTurns.has(i)) return;
    const time = p.time ?? flow.numbers?.startedAt ?? null;
    if (!this.isInPeriod(time)) return;
    this.apps[app][flow.unread ? 'unread' : 'prompts'] += 1;
    this.prompts.push({
      time,
      timed: typeof p.time === 'number',
      app,
      unread: Boolean(flow.unread),
      order: i,
      of,
      sessionId: flow.sessionId,
      project: flow.project?.name || null,
      place: flow.project?.path || null,
      text: p.text,
      files,
      calls,
      skills: this.skillsOf(flow, i, heads),
      work: wentOnWith.get(this.workOf(nth, i)) ?? this.workOf(nth, i),
      correction: Boolean(p.correction),
      interrupted: Boolean(p.interrupted),
      context: p.context || null,
      compactions: p.compactions || 0,
      afterCompaction: Boolean(p.afterCompaction),
      during: Boolean(p.during),
      round: this.roundOf(flow, nth, heads[i])
    });
  }

  isInPeriod(time) {
    if (time === null) return true;
    return (this.from === null || time >= this.from) && (this.to === null || time <= this.to);
  }

  addTouches({ flow, app, of, prompt, files }) {
    const asked = typeof prompt.time === 'number' && !flow.unread ? prompt.time : null;
    const copy = asked === null ? null : `${asked}|${prompt.text}`;
    for (const [file, e] of files) if (e.spans.length) this.touches.push({ file, app, session: flow.sessionId, prompt: of, copy, asked, begun: e.readAt, changes: e.spans });
  }

  /** The skills a prompt used. What changed after one also in the rest of its round: the skill was still at work there. */
  skillsOf(flow, i, heads) {
    const uses = (flow.skillUses || []).filter((u) => u.turn === i);
    if (!uses.length) return [];
    return skillsOfPrompt(uses, (flow.links || []).filter((l) => l.turn >= i && heads[l.turn] === heads[i]));
  }

  /** The piece of work a prompt is in, by its session and place. */
  workOf(nth, i) {
    const { sessionId, prompts } = this.flows[nth];
    return `${sessionId}|${prompts[i].work ?? i}`;
  }

  /** Which prompt of a round a change was for is not recorded, so what counts by prompt counts the round. */
  roundOf(flow, nth, head) {
    const copy = flow.copies?.get(head);
    return copy ? `${copy.nth}|${copy.turn}` : `${nth}|${head}`;
  }
}
