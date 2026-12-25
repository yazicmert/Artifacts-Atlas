/**
 * The files more than one chat worked on at the same time, for the Network view: where one chat
 * changed a file after another had begun with it and before that one's last change to it. Told
 * only from the times the records hold, never from two changes being close together: one app
 * going on soon after another is no such case.
 *
 * It matters for who changed which lines. Each record tells of a file as its own app saw it; what
 * one app wrote over without seeing it is in neither. So the view says that lines and order may
 * be wrong there. Paths and times only; pure, kept nowhere.
 */

/** Whether two spans of time have more than an end in common; a moment counts when it is inside. */
const meet = ([a, b], [from, to]) => (a === b ? a > from && a < to : a < to && b > from);

/**
 * @param {Array<object>} touches one for each prompt and file it changed: `file`, `app`,
 *   `session`, `prompt` (a name of its own), `copy` (the same for the same prompt in a chat
 *   continued as another), `asked` (when the prompt was written, null when not recorded), `begun`
 *   (when it first looked at the file, null when that is not recorded), `changes` [[from, to], …]:
 *   when each change was made. Both are the same where the app records it; else the change was
 *   made at some time in between
 * @returns {Map<string, {apps: number[], chats: number, prompts: string[], loose: number[]}>} by file;
 *   `loose`: apps that do not record when a change was made
 */
export function workedAtOnce(touches) {
  const byFile = new Map();
  for (const t of touches) {
    if (!t.changes.length) continue;
    const from = Math.min(t.begun ?? t.asked ?? Infinity, ...t.changes.map((c) => c[0]));
    const to = Math.max(...t.changes.map((c) => c[1]));
    (byFile.get(t.file) || byFile.set(t.file, []).get(t.file)).push({ ...t, span: [from, to] });
  }
  const out = new Map();
  for (const [file, list] of byFile) {
    if (new Set(list.map((t) => t.session)).size < 2) continue;
    list.sort((a, b) => a.span[0] - b.span[0]);
    const met = new Set();
    list.forEach((a, i) => {
      for (let k = i + 1; k < list.length && list[k].span[0] < a.span[1]; k += 1) {
        const b = list[k];
        if (a.session === b.session || (a.copy !== null && a.copy === b.copy)) continue;
        if (a.changes.some((c) => meet(c, b.span)) || b.changes.some((c) => meet(c, a.span))) met.add(a).add(b);
      }
    });
    if (!met.size) continue;
    const all = [...met];
    const apps = (some) => [...new Set(some.map((t) => t.app))].sort((x, y) => x - y);
    out.set(file, {
      apps: apps(all),
      chats: new Set(all.map((t) => t.session)).size,
      prompts: all.map((t) => t.prompt),
      loose: apps(all.filter((t) => t.changes.some(([from, to]) => from !== to)))
    });
  }
  return out;
}
