/**
 * Work that seems unfinished, for the Network view: what the records say was left, with nothing
 * recorded later that settles it. Pure; from the prompts the network already has. It is a list to
 * look through, never a judgement: what the user did by hand is not recorded.
 *
 * - The last test, build or code check of a project ended with an error. A later run of that kind
 *   in the project, by any app, replaces an earlier one, so one project gives at most one of each.
 *   One whose result the record does not hold replaces it too: it may have settled it.
 * - The user stopped a prompt whose work had changed files, nothing follows in that session, and
 *   no later prompt changed one of those files.
 */
export const RUN_KINDS = ['test', 'build', 'check'];

/** Whether the last run of a kind in a prompt's path ended with an error; null without one. */
export function lastRun(parts, kind) {
  const runs = (parts || []).filter((x) => x.kind === kind);
  return runs.length ? Boolean(runs.at(-1).failed) : null;
}

/** When a prompt last ran a kind: chats at work at once do not end in the order they were asked in. */
function runAt(p, kind) {
  const times = (calls) => (calls || []).flatMap((c) => [...(c.labels?.includes(kind) && typeof c.time === 'number' ? [c.time] : []), ...times(c.agent)]);
  return Math.max(p.time, ...times(p.calls));
}

/**
 * @param {Array<object>} prompts oldest first, each with `parts`, `calls`, `files` (Map of path → link),
 *   `work`, `sessionId`, `order` (its place in the session), `place` (its project), `time`, `timed`,
 *   `unread`, `interrupted`, `wentOn` (its chat was continued as another one, which went on)
 * @returns {Array<{prompt: number, runs: string[], stopped: boolean}>} oldest first
 */
export function unfinishedWork(prompts) {
  const found = new Map();
  const entry = (i) => found.get(i) || found.set(i, { prompt: i, runs: [], stopped: false }).get(i);
  // Without a time, whether something came later is not known
  const known = prompts.map((p, i) => i).filter((i) => prompts[i].timed && !prompts[i].unread);

  // Some apps give a chat one time only (Zed). What follows in the same chat came later all the same
  const untimedAfter = (i) =>
    prompts.map((p, k) => k).filter((k) => !prompts[k].timed && !prompts[k].unread && prompts[k].sessionId === prompts[i].sessionId && prompts[k].order > prompts[i].order).sort((a, b) => prompts[a].order - prompts[b].order);

  const last = new Map();
  for (const i of known) {
    for (const kind of RUN_KINDS) {
      const failed = lastRun(prompts[i].parts, kind);
      if (failed === null) continue;
      const key = `${kind}|${prompts[i].place ?? prompts[i].sessionId}`;
      const at = runAt(prompts[i], kind);
      if (!last.has(key) || at >= last.get(key).at) last.set(key, { i, kind, failed, at });
    }
  }
  for (const { i, kind, failed } of last.values()) {
    if (!failed) continue;
    const later = untimedAfter(i).filter((k) => lastRun(prompts[k].parts, kind) !== null).at(-1);
    if (later === undefined) entry(i).runs.push(kind);
    else if (lastRun(prompts[later].parts, kind)) entry(later).runs.push(kind);
  }

  const changedBy = (i) => [...prompts[i].files].filter(([, e]) => e.changed).map(([file]) => file);
  const lastOf = new Map();
  for (const i of known) lastOf.set(prompts[i].sessionId, i);
  const lastChange = new Map();
  prompts.forEach((p, i) => {
    for (const file of changedBy(i)) {
      const at = Math.max(p.time ?? 0, ...(p.files.get(file).times || []));
      lastChange.set(file, Math.max(at, lastChange.get(file) ?? 0));
    }
  });
  for (const i of known) {
    const p = prompts[i];
    if (!p.interrupted || p.wentOn || lastOf.get(p.sessionId) !== i || untimedAfter(i).length) continue;
    const mine = known.filter((k) => prompts[k].work === p.work);
    const files = new Set(mine.flatMap(changedBy));
    if (!files.size) continue;
    const own = Math.max(...mine.flatMap((k) => [prompts[k].time, ...[...prompts[k].files.values()].flatMap((e) => e.times || [])]));
    if (![...files].some((f) => lastChange.get(f) > own)) entry(i).stopped = true;
  }
  for (const e of found.values()) e.runs.sort((a, b) => RUN_KINDS.indexOf(a) - RUN_KINDS.indexOf(b));
  return [...found.values()].sort((a, b) => a.prompt - b.prompt);
}
