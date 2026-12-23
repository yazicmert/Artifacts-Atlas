/**
 * What the Network view opens on: the prompts, newest first, by day, each with the files it
 * changed and what the records say of its last test, build or code check. Pure; from what the
 * network already holds (src/insights/prompt-network.js), so nothing more is read. It says what is
 * recorded and judges nothing: a run without an error is not called passed, and a missing one is
 * said only where the prompt is opened.
 */
export const LATEST_ROWS = 20;
export const LATEST_FILES = 5;

const RUNS = { test: 'Tests', build: 'A build', check: 'A code check' };

/** The runs of a prompt whose last one ended with an error, or an earlier one did: [{ kind, last }]. */
export function failedRuns(p) {
  return Object.keys(RUNS).flatMap((kind) => {
    const runs = (p.path?.parts || []).filter((x) => x.kind === kind);
    return runs.some((x) => x.failed) ? [{ kind, last: Boolean(runs.at(-1).failed) }] : [];
  });
}

/** Whether the last test, build or code check of a prompt ended with an error. */
export const endedInError = (p) => failedRuns(p).some((r) => r.last);

/** What is recorded of a prompt besides its files, in words. */
export function latestNotes(p) {
  return [
    ...failedRuns(p).map((r) => `${RUNS[r.kind]} ended with an error${r.last ? '' : ', a later run did not'}`),
    p.interrupted ? 'You stopped it' : '',
    p.correction ? 'Seems a correction' : ''
  ].filter(Boolean);
}

const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

/** A day in words, seen from `now`. */
export function dayTitle(t, now = Date.now()) {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dayKey(t) === dayKey(now)) return 'Today';
  if (dayKey(t) === dayKey(yesterday)) return 'Yesterday';
  const other = new Date(t).getFullYear() !== new Date(now).getFullYear();
  return new Date(t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', ...(other ? { year: 'numeric' } : {}) });
}

/**
 * The first `rows` prompts, newest first, by day: { days: [{ title, prompts }], total, more,
 * failed }. Those whose time is not recorded come last, in a group that says so.
 */
export function latestWork(net, { rows = LATEST_ROWS, failedOnly = false, now = Date.now() } = {}) {
  const all = net.prompts.map((p, i) => i).filter((i) => net.prompts[i].files.length || net.prompts[i].tried?.length);
  const failed = all.filter((i) => endedInError(net.prompts[i]));
  const list = (failedOnly ? failed : all).sort((a, b) => {
    const [p, q] = [net.prompts[a], net.prompts[b]];
    return Number(q.timed) - Number(p.timed) || (p.timed ? q.time - p.time : 0) || b - a;
  });
  const days = [];
  for (const i of list.slice(0, rows)) {
    const p = net.prompts[i];
    const title = p.timed ? dayTitle(p.time, now) : 'When is not recorded';
    if (days.at(-1)?.title !== title) days.push({ title, prompts: [] });
    days.at(-1).prompts.push(i);
  }
  return { days, total: list.length, more: Math.max(0, list.length - rows), failed: failed.length };
}
