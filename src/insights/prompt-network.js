/**
 * The network of prompts and files: which files each prompt looked at and changed, and which
 * later prompt came back to them. Built from what the app's records say (prompt-flow.js,
 * `withLinks`), in memory, when the window asks for it, and kept nowhere (AGENTS.md rule 6):
 * it links no file to a session in the scan, changes no label and nothing cleanup offers.
 *
 * A link is recorded when the app wrote it down: a read, write or edit call, or its own list
 * of the files a command changed. It is likely when only a command names the file it reads.
 *
 * What it does not draw: that two files were changed by the same prompt. On real work such
 * pairs were as frequent as in the same work shuffled, so they say nothing. A file a large
 * part of the prompts changes (a version file, a main stylesheet) links everything with
 * everything; it is listed apart and joins no two prompts.
 */
import path from 'node:path';
import { promptExcerpt } from '../provenance/session-prompt.js';

/** A file this many prompts changed, and this share of those that changed any, is a hub. */
export const HUB_MIN_PROMPTS = 4;
export const HUB_MIN_SHARE = 0.2;
export const MAX_NETWORK_PROMPTS = 400;
const EXCERPT_CHARS = 280;

const WORKTREE = /^(.*?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+(?=[\\/])/;

/** A file in a worktree Claude Code made inside a project is that project's file. */
export function withoutWorktree(p) {
  const m = WORKTREE.exec(p);
  return m ? m[1] + p.slice(m[0].length) : p;
}

const isInside = (dir, p) => Boolean(dir) && p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/**
 * @param {Array<object>} flows sessions as buildWrapped gives them with `withLinks`, each with
 *   `project: {name, path}|null`
 * @param {{from?: number|null, to?: number|null, nameOf?: (p: string) => string, statusOf?: (p: string) => string|null, maxPrompts?: number}} options
 *   `nameOf` gives the name a file is shown by, `statusOf` whether a changed file is still there
 */
export function buildPromptNetwork(flows, { from = null, to = null, nameOf = (p) => path.basename(p), statusOf = () => null, maxPrompts = MAX_NETWORK_PROMPTS } = {}) {
  const prompts = [];
  // A file a command only names is taken when it is in the session's project, or when a record
  // names it too: a word that merely looks like a file name stays out
  const recorded = new Set();
  for (const flow of flows) for (const l of flow.links || []) if (l.kind === 'changed' || l.how === 'tool') recorded.add(withoutWorktree(l.path));

  for (const flow of flows) {
    const byTurn = new Map();
    for (const l of flow.links || []) {
      const file = withoutWorktree(l.path);
      const likely = l.kind === 'read' && l.how === 'command';
      if (likely && !recorded.has(file) && !isInside(flow.project?.path, file)) continue;
      const files = byTurn.get(l.turn) || byTurn.set(l.turn, new Map()).get(l.turn);
      const e = files.get(file) || files.set(file, { read: 0, changed: 0, lines: null, likely: true, subagent: true, readAt: null, changedAt: null }).get(file);
      e[l.kind] += 1;
      if (!likely) e.likely = false;
      if (!l.subagent) e.subagent = false;
      if (l.kind === 'changed' && l.lines !== null) e.lines = (e.lines || 0) + l.lines;
      const when = l.kind === 'read' ? 'readAt' : 'changedAt';
      if (l.time !== null && (e[when] === null || l.time < e[when])) e[when] = l.time;
    }
    (flow.prompts || []).forEach((p, i) => {
      const time = p.time ?? flow.numbers?.startedAt ?? null;
      if (time !== null && ((from !== null && time < from) || (to !== null && time > to))) return;
      prompts.push({ time, order: i, sessionId: flow.sessionId, project: flow.project?.name || null, text: p.text, files: byTurn.get(i) || new Map() });
    });
  }
  // Oldest first; without times, in the order of their session
  prompts.forEach((p, i) => (p.position = i));
  prompts.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || a.position - b.position);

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
  const hubs = new Set([...changedBy].filter(([, n]) => n >= HUB_MIN_PROMPTS && n >= changing * HUB_MIN_SHARE).map(([f]) => f));

  // From one prompt to a later one: it changed again, or looked at, what the earlier one left.
  // The last prompt that changed the file is the one it goes back to
  const lastChange = new Map();
  const steps = [];
  let cameBack = 0;
  let changes = 0;
  let lookedFirst = 0;
  prompts.forEach((p, i) => {
    const back = new Map();
    for (const [file, e] of p.files) {
      if (e.changed) {
        changes += 1;
        if (e.read && (e.readAt === null || e.changedAt === null || e.readAt <= e.changedAt)) lookedFirst += 1;
      }
      const earlier = lastChange.get(file);
      if (earlier === undefined || hubs.has(file)) continue;
      const s = back.get(earlier) || back.set(earlier, { changed: [], read: [] }).get(earlier);
      s[e.changed ? 'changed' : 'read'].push(file);
    }
    for (const [earlier, s] of back) steps.push({ from: earlier, to: i, ...s });
    if ([...back.values()].some((s) => s.changed.length)) cameBack += 1;
    for (const [file, e] of p.files) if (e.changed) lastChange.set(file, i);
  });

  const withFiles = prompts.map((p, i) => i).filter((i) => prompts[i].files.size);
  const shown = withFiles.slice(-maxPrompts);
  const shownAt = new Map(shown.map((i, n) => [i, n]));
  const fileAt = new Map();
  const files = [];
  const indexOf = (p) => {
    if (!fileAt.has(p)) {
      fileAt.set(p, files.length);
      const status = changedBy.has(p) ? statusOf(p) : null;
      files.push({ name: nameOf(p), hub: hubs.has(p), changedBy: changedBy.get(p) || 0, readBy: 0, gone: status === 'gone', folderGone: status === 'folder-gone' });
    }
    return fileAt.get(p);
  };
  const readBy = new Map();
  for (const p of prompts) for (const [file, e] of p.files) if (e.read) readBy.set(file, (readBy.get(file) || 0) + 1);

  const view = {
    prompts: shown.map((i) => {
      const p = prompts[i];
      return {
        time: p.time,
        sessionId: p.sessionId,
        project: p.project,
        text: promptExcerpt(p.text, EXCERPT_CHARS),
        files: [...p.files].map(([file, e]) => ({ file: indexOf(file), changed: e.changed, read: e.read, lines: e.lines, likely: e.likely, subagent: e.subagent }))
      };
    }),
    files,
    steps: steps
      .filter((s) => shownAt.has(s.from) && shownAt.has(s.to))
      .map((s) => ({ from: shownAt.get(s.from), to: shownAt.get(s.to), changed: s.changed.map(indexOf), read: s.read.map(indexOf) })),
    numbers: {
      prompts: prompts.length,
      withFiles: withFiles.length,
      changing,
      files: new Set(prompts.flatMap((p) => [...p.files.keys()])).size,
      filesChanged: changedBy.size,
      cameBack,
      changes,
      lookedFirst,
      hubs: hubs.size,
      notShown: withFiles.length - shown.length
    }
  };
  for (const [p, i] of fileAt) files[i].readBy = readBy.get(p) || 0;
  return view;
}
