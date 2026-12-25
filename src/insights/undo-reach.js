/**
 * What an app's own way of undoing leaves as it is, for the Network view. From the links the
 * network already has: which call changed a file, whether a subagent did, and when. Pure.
 *
 * Only what an app's documentation says is said:
 * - Claude Code (code.claude.com/docs/en/checkpointing): /rewind puts back files Claude edited
 *   with its file tools in that conversation. A file only a command changed stays as it is, and
 *   so does a subagent's change to a file Claude had not edited there before.
 * - Gemini CLI (docs/cli/rewind.md in its package): /rewind undoes what its edit tools changed,
 *   not what a shell command did. Its records do not say which files a command changed.
 * - Codex: its list of commands names none that puts files back.
 * For other apps nothing is said. That a change could be undone is never claimed: snapshots are
 * deleted after a while, and a file changed since can be another matter.
 */
export const UNDO = {
  'claude-code': { command: '/rewind', reach: 'edits' },
  'gemini-cli': { command: '/rewind', reach: 'tools' },
  codex: { command: null, reach: 'none' }
};

/**
 * The changes of one session /rewind would likely leave, by prompt and file: `turn|path` →
 * { by: ['command' | 'subagent'], all } (`all`: every change this prompt made to the file). A
 * file with a change whose time is not known is left out, since what came first is not known.
 */
export function leftByRewind(links) {
  const byFile = new Map();
  for (const l of links || []) if (l.kind === 'changed') (byFile.get(l.path) || byFile.set(l.path, []).get(l.path)).push(l);
  const out = new Map();
  for (const [file, list] of byFile) {
    if (list.some((l) => typeof l.time !== 'number')) continue;
    // From its first edit by Claude's own tools on, the file is one /rewind knows
    const known = Math.min(...list.filter((l) => l.how === 'tool' && !l.subagent).map((l) => l.time));
    const counts = new Map();
    for (const l of list) {
      const c = counts.get(l.turn) || counts.set(l.turn, { left: 0, of: 0, by: new Set() }).get(l.turn);
      c.of += 1;
      if (l.time >= known) continue;
      c.left += 1;
      c.by.add(l.subagent ? 'subagent' : 'command');
    }
    for (const [turn, c] of counts) if (c.left) out.set(`${turn}|${file}`, { by: [...c.by].sort(), all: c.left === c.of });
  }
  return out;
}
