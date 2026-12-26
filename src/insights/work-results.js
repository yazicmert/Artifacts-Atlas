/**
 * The results part of Wrapped: what the traces of the work show when they are compared, as
 * numbers. Nothing here is a rating by the user or a reading of what they meant.
 *
 * A row is a change: the prompts up to a reply that wrote files, and that reply. How it was
 * asked and done (a picture, a file named, its length, another agent, …) is compared with what
 * became of it: whether its files were written again within a week, how many of its tool calls
 * failed, how long it ran and how much the model wrote.
 *
 * A comparison is a finding only when
 *   - there are at least MIN_SIDE changes on both sides, set against each other within one
 *     project and one size of change only, so a project or big changes do not make the difference;
 *   - the difference is one worth telling (MIN_SHARE, MIN_RATIO);
 *   - shuffling the rows makes one like it too rarely to be chance, counting that many
 *     comparisons are made at once (Benjamini-Hochberg);
 *   - it goes the same way in the earlier and the later half of the work.
 * It says that two things went together, never that one caused the other. The others are named
 * with the reason: no clear difference, or not enough changes.
 *
 * The rows hold numbers, paths and yes/no values. The first prompt's excerpt is in `display`,
 * for the window only (AGENTS.md rule 6). Nothing is opened here.
 */
import path from 'node:path';
import { promptExcerpt } from '../provenance/session-prompt.js';
import { languageOf } from './written-content.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Files written again after this long are later work, not the same one. */
export const REWRITE_WINDOW_MS = 7 * DAY;
/** Prompts this far before a change are not part of it. */
const TALK_GAP_MS = 12 * HOUR;
/** A reply with more tool calls than this was work of its own, not talk before a change. */
const TALK_CALLS = 10;
const ACTIVE_GAP_MS = 5 * 60 * 1000;
export const MIN_SIDE = 15;
const MIN_HALF_SIDE = 4;
const MIN_SHARE = 0.08;
const MIN_RATIO = 1.25;
/** Most comparisons are settled by the first shuffles; only a rare difference needs them all. */
const SHUFFLES = 9999;
const SETTLED_AFTER = 20;
const FALSE_DISCOVERY = 0.05;
const MAX_LEVELS = 4;
const MAX_FINDINGS = 6;
const LATE_IN_SESSION = 20;
const MANY_FILES = 4;

/* ---------- rows ---------- */

function namesFile(text) {
  for (const [run] of String(text || '').matchAll(/[\w.\-/\\~]+/g)) {
    // Its last ending, looked for by itself: see contentWords in prompt-flow.js
    let end = 0;
    for (const m of run.matchAll(/(?<=[\w-])\.[a-z][a-z0-9]{0,9}(?!\w)/gi)) end = m.index + m[0].length;
    if (end && languageOf(run.slice(0, end)) !== 'Other') return true;
  }
  return false;
}

/** Output, an error or code put into the prompt: a fenced block, or many lines. */
function isPasted(text) {
  const t = String(text || '');
  return /^[^\S\r\n]*```/m.test(t) || t.split('\n').filter((l) => l.trim()).length >= 10;
}

const wordCount = (text) => (String(text || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).length;

function activeTime(times) {
  const t = times.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  let ms = 0;
  for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] <= ACTIVE_GAP_MS) ms += t[i] - t[i - 1];
  return ms;
}

/** A command whose changed files the app listed (Claude Code): it wrote them, also when it ended with an error. */
const byCommand = (t) => Boolean(t.changed && t.changed.length);
/** A write that failed wrote nothing. */
const wroteFiles = (t) => byCommand(t) || ((t.kind === 'write' || t.kind === 'edit') && !t.isError && t.targets.length > 0);

/**
 * The changes of one session, in order. `turns` are readTurns()' prompts with the tool calls
 * after each.
 */
export function changesOf(turns) {
  const used = new Set(turns.flatMap((t) => t.tools.map((x) => x.kind)));
  const rows = [];
  let talk = [];
  turns.forEach((turn, i) => {
    const before = talk[talk.length - 1];
    if (before && (before.tools.length > TALK_CALLS || (turn.time !== null && before.time !== null && turn.time - before.time > TALK_GAP_MS))) talk = [];
    talk.push(turn);
    const wrote = turn.tools.filter(wroteFiles);
    if (!wrote.length) return;
    const tools = talk.flatMap((t) => t.tools);
    const firstWrite = tools.indexOf(wrote[0]);
    const lastWrite = tools.lastIndexOf(wrote[wrote.length - 1]);
    const lastWriteAt = new Map();
    for (const t of wrote) for (const f of byCommand(t) ? t.changed : t.targets) lastWriteAt.set(f, byCommand(t) ? t.changedAt : t.time);
    const times = talk.map((t) => t.time).concat(tools.map((t) => t.time)).filter((t) => t !== null && t !== undefined);
    const pictures = talk.map((t) => t.picture).filter((p) => p === true || p === false);
    rows.push({
      startedAt: times.length ? Math.min(...times) : null,
      endedAt: times.length ? Math.max(...times) : null,
      files: [...lastWriteAt.keys()],
      commandsOnly: wrote.every(byCommand),
      prompts: talk.length,
      words: talk.reduce((n, t) => n + wordCount(t.text), 0),
      toolCalls: tools.length,
      toolErrors: tools.filter((t) => t.isError).length,
      activeMs: activeTime(times),
      outputTokens: talk.reduce((n, t) => n + (t.outputTokens || 0), 0),
      model: turn.model || null,
      did: {
        picture: pictures.length ? pictures.includes(true) : null,
        file: talk.some((t) => namesFile(t.text)),
        pasted: talk.some((t) => isPasted(t.text)),
        talked: talk.length > 1,
        // Only where the app has such a tool: Codex reads files with a command
        read: used.has('read') ? tools.slice(0, firstWrite).some((t) => t.kind === 'read') : null,
        // Of a command that wrote a file it is not known what else it did
        ran: used.has('shell') && !byCommand(tools[lastWrite]) ? tools.slice(lastWrite + 1).some((t) => t.kind === 'shell') : null,
        agent: tools.some((t) => t.helper === 'agent'),
        plan: tools.some((t) => t.helper === 'plan'),
        skill: tools.some((t) => t.helper === 'skill'),
        late: i >= LATE_IN_SESSION
      },
      display: { firstPrompt: promptExcerpt(talk[0].text, 160) }
    });
    talk = [];
  });
  return rows;
}

/**
 * Prompts whose reply ran commands and has no recorded change. Only Claude Code lists the files a
 * command changed, and only in newer versions; elsewhere they are not in the record, so what became
 * of them is not known: said next to the results, never guessed.
 */
export function promptsWithCommandsOnly(turns) {
  return turns.filter((t) => t.tools.some((x) => x.kind === 'shell') && !t.tools.some(wroteFiles)).length;
}

/* ---------- what is compared ---------- */

/**
 * Yes/no traits: `with` and `without` name the two sides. `effort` says whether time and tokens
 * are compared too: not for a trait that is more work by itself (another agent, more files).
 */
const TRAITS = [
  { id: 'picture', group: 'asked', with: 'With a picture in the prompt', without: 'Without one', effort: true },
  { id: 'file', group: 'asked', with: 'A file named in the prompt', without: 'None named', effort: true },
  { id: 'long', group: 'asked', with: 'Longer prompts', without: 'Shorter prompts', effort: true },
  { id: 'pasted', group: 'asked', with: 'Output or code pasted in', without: 'None pasted', effort: true },
  { id: 'talked', group: 'asked', with: 'Talked over first', without: 'Written on the first prompt' },
  { id: 'read', group: 'done', with: 'Read a file before writing', without: 'Wrote without reading' },
  { id: 'ran', group: 'done', with: 'Ran a command after its last write', without: 'Ended with the write', failed: false },
  { id: 'plan', group: 'done', with: 'Kept a list of steps', without: 'No list of steps' },
  { id: 'agent', group: 'done', with: 'Used another agent', without: 'No other agent' },
  { id: 'skill', group: 'done', with: 'Used a skill', without: 'No skill' },
  { id: 'big', group: 'done', with: `${MANY_FILES} files or more at once`, without: 'Fewer files', sized: true },
  { id: 'late', group: 'when', with: `After the first ${LATE_IN_SESSION} prompts of a session`, without: 'Earlier in it', effort: true },
  { id: 'night', group: 'when', with: 'Between 23:00 and 5:00', without: 'At other hours', effort: true },
  { id: 'recent', group: 'when', with: 'The later half of the time', without: 'The earlier half', effort: true, time: true }
];

export const OUTCOMES = Object.freeze({
  rewritten: { id: 'rewritten', kind: 'share' },
  failed: { id: 'failed', kind: 'share' },
  time: { id: 'time', kind: 'ratio' },
  tokens: { id: 'tokens', kind: 'ratio' }
});

function median(values) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)];
}

/** A small seeded generator: the same rows always give the same answer. */
function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Two sides set against each other within each stratum. `entries`: { side, value, stratum,
 * time }. Returns the sides' levels and sizes, the difference, how often shuffling gives one
 * as large, and whether both halves of the time agree; or { enough: false }.
 */
export function compareSides(entries, { shuffles = SHUFFLES, seed = 1, halves = true } = {}) {
  const groups = new Map();
  for (const e of entries) {
    const g = groups.get(e.stratum) || [];
    g.push(e);
    groups.set(e.stratum, g);
  }
  const usable = [...groups.values()].filter((g) => g.some((e) => e.side) && g.some((e) => !e.side));
  const count = (side) => usable.reduce((n, g) => n + g.filter((e) => e.side === side).length, 0);
  const n1 = count(true);
  const n0 = count(false);
  if (n1 < MIN_SIDE || n0 < MIN_SIDE) return { enough: false, n1, n0 };

  const levels = (list) => {
    let w = 0;
    let a = 0;
    let b = 0;
    for (const g of list) {
      const s1 = g.filter((e) => e.side);
      const s0 = g.filter((e) => !e.side);
      if (!s1.length || !s0.length) continue;
      const weight = (s1.length * s0.length) / g.length;
      w += weight;
      a += (weight * s1.reduce((n, e) => n + e.value, 0)) / s1.length;
      b += (weight * s0.reduce((n, e) => n + e.value, 0)) / s0.length;
    }
    return w ? { with: a / w, without: b / w } : null;
  };
  const seen = levels(usable);
  const difference = seen.with - seen.without;

  // Shuffled within each stratum; the sides' sizes stay
  const random = randomFrom(seed);
  const packed = usable.map((g) => {
    const s1 = g.filter((e) => e.side).length;
    const values = Float64Array.from(g, (e) => e.value);
    return { values, s1, s0: g.length - s1, total: values.reduce((n, v) => n + v, 0) };
  });
  const weights = packed.reduce((n, g) => n + (g.s1 * g.s0) / (g.s1 + g.s0), 0);
  let asLarge = 0;
  let made = 0;
  while (made < shuffles && asLarge < SETTLED_AFTER) {
    made += 1;
    let d = 0;
    for (const g of packed) {
      let sum = 0;
      for (let i = 0; i < g.s1; i++) {
        const j = i + Math.floor(random() * (g.values.length - i));
        const t = g.values[i];
        g.values[i] = g.values[j];
        g.values[j] = t;
        sum += g.values[i];
      }
      d += ((g.s1 * g.s0) / (g.s1 + g.s0)) * (sum / g.s1 - (g.total - sum) / g.s0);
    }
    if (Math.abs(d / weights) >= Math.abs(difference) - 1e-12) asLarge += 1;
  }

  let steady = true;
  if (halves) {
    const middle = median(usable.flat().map((e) => e.time ?? 0));
    for (const half of [(e) => (e.time ?? 0) < middle, (e) => (e.time ?? 0) >= middle]) {
      const part = usable.map((g) => g.filter(half));
      const paired = part.filter((g) => g.some((e) => e.side) && g.some((e) => !e.side)).flat();
      const l = levels(part);
      if (paired.filter((e) => e.side).length < MIN_HALF_SIDE || paired.filter((e) => !e.side).length < MIN_HALF_SIDE || !l) steady = null;
      else if (steady !== null && Math.sign(l.with - l.without) !== Math.sign(difference)) steady = false;
    }
  }
  return { enough: true, n1, n0, with: seen.with, without: seen.without, difference, chance: (1 + asLarge) / (1 + made), steady };
}

/** Which of many comparisons still stand when they are made at once (Benjamini-Hochberg). */
export function stillStand(chances, rate = FALSE_DISCOVERY) {
  const order = chances.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  let last = -1;
  order.forEach((x, k) => {
    if (x.p <= ((k + 1) / order.length) * rate) last = k;
  });
  return new Set(order.slice(0, last + 1).map((x) => x.i));
}

/* ---------- results ---------- */

/** Files nearly every change of a project writes (a main stylesheet): being written again says nothing. */
function hubFiles(rows) {
  const byProject = new Map();
  for (const r of rows) {
    const p = byProject.get(r.projectId) || { rows: 0, files: new Map() };
    p.rows += 1;
    for (const f of r.files) p.files.set(f, (p.files.get(f) || 0) + 1);
    byProject.set(r.projectId, p);
  }
  const hubs = new Set();
  for (const p of byProject.values()) for (const [f, n] of p.files) if (n >= 4 && n >= p.rows * 0.3) hubs.add(f);
  return hubs;
}

function addOutcomes(rows, { history, now, writesByFile }) {
  const hubs = hubFiles(rows);
  for (const r of rows) {
    const files = r.files.filter((f) => !hubs.has(f));
    const again = (f) => {
      const later = (t) => t > r.endedAt && t <= r.endedAt + REWRITE_WINDOW_MS;
      return (writesByFile.get(f) || []).some(later) || Boolean(history && history.writeTimes && history.writeTimes(f).some(later));
    };
    // A change younger than the week still has time to be written again: it is not counted yet
    const known = r.endedAt !== null && files.length > 0 && r.endedAt + REWRITE_WINDOW_MS <= now;
    r.filesAgain = known ? files.filter(again).length : null;
    r.filesCounted = known ? files.length : 0;
    r.tooRecent = r.endedAt !== null && r.endedAt + REWRITE_WINDOW_MS > now;
    r.outcome = {
      rewritten: known ? r.filesAgain / files.length : null,
      failed: r.toolCalls ? r.toolErrors / r.toolCalls : null,
      time: r.activeMs >= 1000 ? Math.log(r.activeMs) : null,
      tokens: r.outputTokens > 0 ? Math.log(r.outputTokens) : null
    };
  }
  return hubs.size;
}

const sizeOf = (r) => (r.files.length === 1 ? '1' : r.files.length < MANY_FILES ? '2' : '3');

function topLevels(rows, key) {
  const counts = new Map();
  for (const r of rows) if (r[key]) counts.set(r[key], (counts.get(r[key]) || 0) + 1);
  if (counts.size < 2) return [];
  const top = [...counts].filter(([, n]) => n >= MIN_SIDE).sort((a, b) => b[1] - a[1]).slice(0, MAX_LEVELS).map(([v]) => v);
  // Two of them against each other is one comparison, not two
  return counts.size === 2 ? top.slice(0, 1) : top;
}

function comparisonsFor(rows) {
  const words = median(rows.map((r) => r.words));
  const times = median(rows.map((r) => r.startedAt).filter((t) => t !== null));
  const side = {
    long: (r) => r.words > words,
    big: (r) => r.files.length >= MANY_FILES,
    night: (r) => {
      if (r.startedAt === null) return null;
      const h = new Date(r.startedAt).getHours();
      return h >= 23 || h < 5;
    },
    recent: (r) => (r.startedAt === null ? null : r.startedAt >= times)
  };
  const list = TRAITS.map((t) => ({
    ...t,
    ...(t.id === 'long' ? { with: `Prompts of more than ${words} words`, without: 'Shorter prompts' } : {}),
    sideOf: side[t.id] || ((r) => r.did[t.id]),
    stratumOf: (r) => `${r.projectId}|${t.sized ? '' : sizeOf(r)}|${r.listed}`
  }));
  const levels = (key, group, name, others, stratumOf) => {
    for (const v of topLevels(rows, key)) {
      list.push({ id: `${key}:${v}`, group, with: name(v), without: others, effort: true, sideOf: (r) => (r[key] ? r[key] === v : null), stratumOf });
    }
  };
  const byProjectAndSize = (r) => `${r.projectId}|${sizeOf(r)}|${r.listed}`;
  levels('model', 'model', (v) => v, 'Other models', byProjectAndSize);
  levels('app', 'app', (v) => v, 'Other apps', byProjectAndSize);
  // A project against the others: only the size of a change is held the same
  const names = new Map(rows.map((r) => [r.projectId, r.project]));
  levels('projectId', 'project', (v) => names.get(v) || 'No project', 'Other projects', (r) => `${sizeOf(r)}|${r.listed}`);
  return list;
}

function weightedShare(rows, part, whole) {
  const w = rows.reduce((n, r) => n + whole(r), 0);
  return w ? rows.reduce((n, r) => n + part(r), 0) / w : null;
}

/** How a set of changes went, as plain totals. */
function totalsOf(rows) {
  const old = rows.filter((r) => r.filesAgain !== null);
  return {
    changes: rows.length,
    files: old.reduce((n, r) => n + r.filesCounted, 0),
    counted: old.length,
    rewritten: weightedShare(old, (r) => r.filesAgain, (r) => r.filesCounted),
    failed: weightedShare(rows, (r) => r.toolErrors, (r) => r.toolCalls),
    medianMs: median(rows.map((r) => r.activeMs).filter((x) => x >= 1000)),
    medianTokens: median(rows.map((r) => r.outputTokens).filter((x) => x > 0))
  };
}

/** Months, or weeks when all of it is within ten weeks. */
function periodsOf(rows) {
  const dated = rows.filter((r) => r.startedAt !== null);
  if (!dated.length) return { unit: 'week', list: [] };
  const first = Math.min(...dated.map((r) => r.startedAt));
  const last = Math.max(...dated.map((r) => r.startedAt));
  const unit = last - first <= 70 * DAY ? 'week' : 'month';
  const startOf = (t) => {
    const d = new Date(t);
    if (unit === 'month') return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
  };
  const groups = new Map();
  for (const r of dated) {
    const k = startOf(r.startedAt);
    groups.set(k, [...(groups.get(k) || []), r]);
  }
  return { unit, list: [...groups].sort((a, b) => a[0] - b[0]).slice(-12).map(([from, list]) => ({ from, ...totalsOf(list) })) };
}

/**
 * The results for the sessions of a Wrapped.
 * @param {Array} flows buildWrapped's sessions, with `project` and `extension` set
 * @param {object} options `history` (writeHistory), `now`, and the period shown
 */
export function workResults(flows, { history = null, now = Date.now(), from = null, to = null, shuffles = SHUFFLES } = {}) {
  const everyWrite = new Map();
  const rows = [];
  // Since when an app lists what its commands changed. Changes before and after are never set
  // against each other: more is seen after it, which is no difference in the work
  const listedFrom = new Map();
  for (const flow of flows || []) {
    const since = flow.listsChangesFrom ?? null;
    const app = flow.extension || null;
    if (since !== null && !(listedFrom.get(app) <= since)) listedFrom.set(app, since);
  }
  for (const flow of flows || []) {
    for (const c of flow.changes || []) {
      if (c.startedAt !== null) for (const f of c.files) everyWrite.set(f, [...(everyWrite.get(f) || []), c.endedAt]);
      if ((from !== null && c.endedAt !== null && c.endedAt < from) || (to !== null && c.startedAt !== null && c.startedAt > to)) continue;
      rows.push({
        ...c,
        sessionId: flow.sessionId,
        projectId: flow.workspaceId || '',
        project: flow.project ? flow.project.name : null,
        app: flow.extension || null,
        listed: c.startedAt !== null && c.startedAt >= (listedFrom.get(flow.extension || null) ?? Infinity) ? 1 : 0,
        folder: flow.project ? flow.project.path : null
      });
    }
  }
  const mainFiles = addOutcomes(rows, { history, now, writesByFile: everyWrite });
  const comparisons = [];
  for (const c of comparisonsFor(rows)) {
    for (const o of Object.values(OUTCOMES)) {
      if (o.kind === 'ratio' && !c.effort) continue;
      if (o.id === 'failed' && c.failed === false) continue;
      const entries = [];
      for (const r of rows) {
        const side = c.sideOf(r);
        const value = r.outcome[o.id];
        if ((side === true || side === false) && value !== null) entries.push({ side, value, stratum: c.stratumOf(r), time: r.startedAt });
      }
      const sides = { with: entries.filter((e) => e.side).length, without: entries.filter((e) => !e.side).length };
      // Nothing on one side at all: it was not done, so there is nothing to compare
      if (!sides.with || !sides.without) continue;
      comparisons.push({ trait: c, outcome: o, result: compareSides(entries, { shuffles, halves: !c.time }) });
    }
  }
  const tested = comparisons.filter((c) => c.result.enough);
  const standing = stillStand(tested.map((c) => c.result.chance));
  tested.forEach((c, i) => {
    const { difference, steady } = c.result;
    const large = c.outcome.kind === 'share' ? Math.abs(difference) >= MIN_SHARE : Math.abs(difference) >= Math.log(MIN_RATIO);
    c.found = standing.has(i) && large && steady === true;
  });
  const order = Object.keys(OUTCOMES);
  const shown = (c) => {
    const level = (v) => (c.outcome.kind === 'ratio' ? Math.exp(v) : v);
    const r = c.result;
    return {
      id: `${c.trait.id}/${c.outcome.id}`,
      group: c.trait.group,
      outcome: c.outcome.id,
      with: { label: c.trait.with, changes: r.n1, value: r.enough ? level(r.with) : null },
      without: { label: c.trait.without, changes: r.n0, value: r.enough ? level(r.without) : null },
      state: c.found ? 'found' : r.enough ? 'no-clear-difference' : 'not-enough'
    };
  };
  const found = comparisons
    .filter((c) => c.found)
    .sort((a, b) => order.indexOf(a.outcome.id) - order.indexOf(b.outcome.id) || a.result.chance - b.result.chance || Math.abs(b.result.difference) - Math.abs(a.result.difference));
  const byProject = new Map();
  for (const r of rows) byProject.set(r.projectId, [...(byProject.get(r.projectId) || []), r]);
  return {
    totals: { ...totalsOf(rows), sessions: new Set(rows.map((r) => r.sessionId)).size, commandsOnly: (flows || []).reduce((n, f) => n + (f.numbers ? f.numbers.commandsOnly || 0 : 0), 0), tooRecent: rows.filter((r) => r.tooRecent).length, mainFiles, byCommand: rows.filter((r) => r.commandsOnly).length, listedFrom: rows.some((r) => r.listed) && rows.some((r) => !r.listed) ? Math.min(...listedFrom.values()) : null },
    findings: found.slice(0, MAX_FINDINGS).map((c) => ({ ...shown(c), examples: examplesOf(rows, c) })),
    moreFindings: Math.max(0, found.length - MAX_FINDINGS),
    comparisons: comparisons.map(shown),
    projects: [...byProject.values()].map((list) => ({ name: list[0].project, ...totalsOf(list) })).sort((a, b) => b.changes - a.changes).slice(0, 8),
    periods: periodsOf(rows),
    minimum: MIN_SIDE
  };
}

/** The latest changes of each side, whatever became of them, so they can be looked at. */
function examplesOf(rows, c, max = 4) {
  const pick = (side) =>
    rows
      .filter((r) => c.trait.sideOf(r) === side && r.outcome[c.outcome.id] !== null)
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
      .slice(0, max)
      .map((r) => ({
        sessionId: r.sessionId,
        project: r.project,
        startedAt: r.startedAt,
        firstPrompt: r.display.firstPrompt,
        files: r.files.slice(0, 3).map((f) => (r.folder && f.startsWith(r.folder + path.sep) ? path.relative(r.folder, f) : path.basename(f))),
        fileCount: r.files.length,
        filesCounted: r.filesCounted,
        filesAgain: r.filesAgain,
        toolCalls: r.toolCalls,
        toolErrors: r.toolErrors,
        activeMs: r.activeMs,
        outputTokens: r.outputTokens
      }));
  return { with: pick(true), without: pick(false) };
}
