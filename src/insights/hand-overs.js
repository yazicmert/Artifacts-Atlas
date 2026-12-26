/**
 * What one chat wrote down and another one opened later, for the Network view: a note, a plan or
 * an instruction file is how work goes on from a chat to the next, or from one app to another.
 * Pure, from the paths and times the network has anyway (prompt-network.js, AGENTS.md rule 6): no
 * file is opened, nothing of what a note says is known here, and nothing is kept.
 *
 * It tells an order and nothing more: this chat was the last one shown here to change the file, and that one
 * opened it after. Whether it was written for the other, and whether it was of use, is not
 * recorded. Without both times nothing is told, and a change that Git or another command may have
 * made is no one's writing.
 *
 * Only files people and models read as text by design (Markdown and `.cursorrules`): code that a
 * later chat opens is in the file's story and in What It Knew.
 */
import { isMarkdownPath, markdownKindOf } from './written-content.js';

export const isNote = (p) => isMarkdownPath(p) || /[\\/]\.cursorrules$/i.test(p);

/** What a note is, by its name and folder only; null when they do not say. */
export function noteKind(p) {
  if (/[\\/]memor(?:y|ies)[\\/]/i.test(p) || /[\\/]memory\.md$/i.test(p)) return 'Memory';
  const kind = markdownKindOf(p);
  return kind === 'Other Markdown' ? null : kind;
}

/**
 * @param {Array<{file: string, prompt: number, kind: 'read'|'changed', at: number|null, subagent: boolean, likely: boolean, order: number}>} events
 *   reads and changes of notes by the prompts, `prompt` the place in `prompts`
 * @param {Array<{sessionId: string, app: number, time: number|null, timed: boolean, of: string, compactions: number, afterCompaction: boolean}>} prompts oldest first
 * @param {{loadedOf?: (sessionId: string) => string[], begunAt?: (sessionId: string) => number|null, holds?: (sessionId: string, of: string) => boolean}} how
 *   `loadedOf`: instruction files a chat's record says were loaded into it, `begunAt`: when
 *   it began; `holds`: whether a chat went on from a copy that has this prompt in it, so what it
 *   wrote is its own
 * @returns {{files: Array<object>, quiet: string[], untimed: number}} `files`: { file, kind,
 *   chats, apps, at, passes }, the one opened last first. A pass is { from, to, how, n, at,
 *   wroteAt, likely, bySubagent, toSubagent }: `how` is `chat` (another chat opened it), `loaded`
 *   (the app loaded it into another chat), `summary` (the same chat, after its older messages were
 *   replaced by a summary) or `agent` (between a chat and a subagent of it). `quiet`: notes that
 *   were written and that no one is recorded to have opened after. `untimed`: notes that were
 *   opened or written at a time that is not recorded, so nothing is told of them
 */
export function handOvers(events, prompts, { loadedOf = () => [], begunAt = () => null, holds = () => false } = {}) {
  const chats = new Map();
  prompts.forEach((p, i) => (chats.get(p.sessionId) || chats.set(p.sessionId, []).get(p.sessionId)).push(i));
  /** Whether older messages of the chat were surely replaced between the two prompts. */
  const summaryBetween = (a, b) => {
    const own = chats.get(prompts[a].sessionId).filter((i) => i >= a && i <= b);
    // While the first one was at work, or right after it: the note may have been written later
    return own.some((i, k) => k > 0 && ((i < b && prompts[i].compactions) || (prompts[i].afterCompaction && !(k === 1 && prompts[a].compactions))));
  };
  const byFile = new Map();
  for (const e of events) if (isNote(e.file)) (byFile.get(e.file) || byFile.set(e.file, []).get(e.file)).push(e);
  // When in a chat a file was loaded is not told here: only what was written before it began counts
  for (const [sessionId, [first]] of chats) {
    const at = begunAt(sessionId);
    if (at !== null) for (const file of new Set(loadedOf(sessionId))) byFile.get(file)?.push({ file, prompt: first, kind: 'loaded', at, subagent: false, likely: false, order: -1 });
  }

  const files = [];
  const quiet = [];
  let untimed = 0;
  for (const [file, all] of byFile) {
    if (!all.some((e) => e.kind === 'changed')) continue;
    const list = all.filter((e) => e.at !== null).sort((a, b) => a.at - b.at || a.order - b.order);
    const passes = new Map();
    let last = null;
    for (const e of list) {
      if (e.kind === 'changed') {
        last = e;
        continue;
      }
      if (!last) continue;
      const [from, to] = [prompts[last.prompt], prompts[e.prompt]];
      const same = from.sessionId === to.sessionId || holds(to.sessionId, from.of);
      let how = e.kind === 'loaded' ? 'loaded' : 'chat';
      if (same) {
        if (e.kind === 'loaded') continue;
        // Two subagents may be one: which it was is not told apart here
        if (from.sessionId !== to.sessionId) continue;
        if (last.subagent !== e.subagent) how = 'agent';
        else if (!e.subagent && summaryBetween(last.prompt, e.prompt)) how = 'summary';
        else continue;
      }
      // One line for each two chats: the latest time, and how often
      const key = `${from.sessionId}|${to.sessionId}|${how}`;
      const known = passes.get(key);
      if (known && known.to === e.prompt) continue;
      passes.set(key, { from: last.prompt, to: e.prompt, how, n: (known?.n || 0) + 1, at: e.at, wroteAt: last.at, likely: last.likely || e.likely, bySubagent: last.subagent, toSubagent: e.subagent });
    }
    if (!passes.size) {
      if (list.length < all.length) untimed += 1;
      else quiet.push(file);
      continue;
    }
    const told = [...passes.values()].sort((a, b) => b.at - a.at || b.to - a.to);
    const others = told.filter((p) => p.how === 'chat' || p.how === 'loaded');
    files.push({
      file,
      kind: noteKind(file),
      chats: new Set(others.map((p) => prompts[p.to].sessionId)).size,
      apps: [...new Set(others.filter((p) => prompts[p.from].app !== prompts[p.to].app).flatMap((p) => [prompts[p.from].app, prompts[p.to].app]))].sort((a, b) => a - b),
      at: told[0].at,
      passes: told
    });
  }
  return { files: files.sort((a, b) => b.at - a.at || a.file.localeCompare(b.file)), quiet: quiet.sort(), untimed };
}
