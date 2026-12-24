/**
 * How an app came to know a project, prompt by prompt, for the Network view: which of its files a
 * prompt opened for the first time, which it had to open again because an earlier chat had them, and
 * which it had already open in this chat. A chat begins without what earlier ones had in front of
 * them; what goes on from one to the next is what was written down. When older messages are
 * replaced by a summary, what was opened before is taken as gone too.
 *
 * Pure counts from the paths the network has anyway (prompt-network.js): it reads nothing more,
 * and is kept nowhere. It says what was opened, never what a model understood or remembers: a model
 * does not learn from a chat. A lower bound: a file counts only when the records name it, and
 * what only a subagent opened is left out, as it was not in the chat itself.
 */
import { markdownKindOf } from './written-content.js';

export const MAX_POINTS = 1200;

/** Whether a file is there to be read again by later chats: instructions, skills, an app's memory. */
export function isWrittenDown(p) {
  const kind = markdownKindOf(p);
  return /\.(?:md|mdc|mdx)$/i.test(p) && (kind === 'Agent instructions' || kind === 'Skills' || /[\\/]memor(?:y|ies)[\\/]/i.test(p)) || /[\\/]\.cursorrules$/i.test(p);
}

/**
 * @param {Array<object>} prompts of one project, oldest first: `{ app, sessionId, unread, timed,
 *   time, text, files: Map(path -> {changed, read, subagent}), compactions, afterCompaction }`
 * @param {{inProject?: (file: string, prompt: object) => boolean, loadedOf?: (sessionId: string) => string[]}} how
 *   `loadedOf`: the instruction files a chat's record says were loaded into it
 * @returns {{apps: Array<object>, knew: Map<number, object>}} `knew`: what the chat of a prompt
 *   had open before it, and how it came by the files it opened
 */
export function projectKnowledge(prompts, { inProject = () => true, loadedOf = () => [] } = {}) {
  const byApp = new Map();
  const knew = new Map();
  prompts.forEach((p, i) => {
    if (p.unread) return;
    const app = byApp.get(p.app) || byApp.set(p.app, { app: p.app, ever: new Set(), chats: new Map(), points: [], seen: new Set(), reopened: new Map() }).get(p.app);
    const files = [...p.files].filter(([file, e]) => !e.subagent && inProject(file, p)).map(([file]) => file);
    let chat = app.chats.get(p.sessionId);
    if (!chat) {
      if (!files.length) return;
      app.chats.set(p.sessionId, (chat = { nth: app.chats.size, open: new Set(), before: new Set(), prompts: [], fresh: 0, back: 0, again: 0, summaries: 0, replaced: false, wrote: [], loaded: loadedOf(p.sessionId) }));
    }
    // A chat continued as another one holds the same prompts once more: they opened nothing anew
    const copy = p.timed ? `${p.time}|${p.text}` : null;
    const copied = copy !== null && app.seen.has(copy);
    if (copy !== null) app.seen.add(copy);
    const summary = Boolean(p.compactions) || (p.afterCompaction && !chat.replaced);
    if (p.afterCompaction && !copied && !chat.replaced) {
      for (const f of chat.open) chat.before.add(f);
      chat.open.clear();
      chat.summaries += 1;
    }
    const had = chat.open.size;
    const now = { fresh: 0, back: 0, again: 0, known: 0 };
    for (const file of files) {
      const first = !app.ever.has(file);
      app.ever.add(file);
      if (copied) {
        chat.open.add(file);
        continue;
      }
      if (first) now.fresh += 1;
      else {
        const how = chat.open.has(file) ? 'known' : chat.before.has(file) ? 'again' : 'back';
        now[how] += 1;
        if (how === 'back') app.reopened.set(file, (app.reopened.get(file) || 0) + 1);
      }
      chat.open.add(file);
    }
    if (copied) return;
    for (const [file, e] of p.files) if (e.changed && isWrittenDown(file)) chat.wrote.push({ file, prompt: i });
    chat.replaced = Boolean(p.compactions);
    // Replaced by a summary while it worked: what it had before this prompt is gone
    if (p.compactions) {
      const own = new Set(files);
      for (const f of chat.open) if (!own.has(f)) chat.before.add(f);
      chat.open = own;
      chat.summaries += p.compactions;
    }
    chat.prompts.push(i);
    chat.fresh += now.fresh;
    chat.back += now.back;
    chat.again += now.again;
    knew.set(i, { had, chat: chat.nth, ...now });
    if (files.length) app.points.push({ prompt: i, chat: chat.nth, ...now, open: chat.open.size, ever: app.ever.size, ...(summary ? { summary: true } : {}) });
  });
  const apps = [...byApp.values()]
    .filter((a) => a.points.length)
    .map(({ app, ever, chats, points, reopened }) => {
      const list = [...chats.values()].filter((c) => c.prompts.length).map(({ open, before, replaced, prompts: own, ...c }) => ({ ...c, prompts: own.length, first: own[0], from: prompts[own[0]].time, to: prompts[own.at(-1)].time }));
      const sum = (key) => list.reduce((n, c) => n + c[key], 0);
      return { app, files: ever.size, fresh: sum('fresh'), back: sum('back'), again: sum('again'), chats: list, reopened: [...reopened].map(([file, n]) => ({ file, n })).sort((a, b) => b.n - a.n || a.file.localeCompare(b.file)), points: points.slice(-MAX_POINTS), earlier: Math.max(0, points.length - MAX_POINTS) };
    })
    .sort((a, b) => b.points.length - a.points.length);
  return { apps, knew };
}
