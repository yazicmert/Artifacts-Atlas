import test from 'node:test';
import assert from 'node:assert/strict';
import { isWrittenDown, projectKnowledge } from '../src/insights/project-knowledge.js';
import { columnText, knewText, knowledgeChart, knowledgeColumns, knowledgeText } from '../src/ui/public/network-knowledge.js';

/* How an app came to know a project: what each chat opened, for the first time or again. */
const prompt = (sessionId, time, files, more = {}) => ({ app: 0, sessionId, time, timed: true, text: `${sessionId}${time}`, unread: false, compactions: 0, afterCompaction: false, files: new Map(Object.entries(files).map(([f, how]) => [`/p/${f}`, { changed: how.includes('c') ? 1 : 0, read: how.includes('r') ? 1 : 0, subagent: how.includes('s') }])), ...more });

test('first time, again in a new chat, and still open in this one', () => {
  const { apps: [a], knew } = projectKnowledge([
    prompt('A', 1, { 'a.js': 'r', 'b.js': 'c' }),
    prompt('A', 2, { 'a.js': 'c', 'CLAUDE.md': 'c' }),
    prompt('B', 3, { 'CLAUDE.md': 'r', 'a.js': 'r', 'c.js': 'c' }),
    prompt('B', 4, { 'a.js': 'c' })
  ]);
  assert.deepEqual([a.files, a.fresh, a.back, a.again], [4, 4, 2, 0]);
  assert.deepEqual([knew.get(0), knew.get(1), knew.get(2), knew.get(3)].map((k) => [k.had, k.fresh, k.back, k.again, k.known]), [[0, 2, 0, 0, 0], [2, 1, 0, 0, 1], [0, 1, 2, 0, 0], [3, 0, 0, 0, 1]]);
  assert.deepEqual(a.points.map((p) => [p.chat, p.open, p.ever]), [[0, 2, 2], [0, 3, 3], [1, 3, 4], [1, 3, 4]]);
  assert.deepEqual(a.chats.map((c) => [c.prompts, c.first, c.wrote.map((w) => w.prompt)]), [[2, 0, [1]], [2, 2, []]]);
  assert.deepEqual(a.reopened, [{ file: '/p/a.js', n: 1 }, { file: '/p/CLAUDE.md', n: 1 }].sort((x, y) => x.file.localeCompare(y.file)));
});

test('a summary empties the chat once, also when it came while a prompt was at work', () => {
  const { apps: [a], knew } = projectKnowledge([
    prompt('A', 1, { 'a.js': 'r', 'b.js': 'r' }),
    prompt('A', 2, { 'c.js': 'r' }, { compactions: 1 }),
    prompt('A', 3, { 'a.js': 'r', 'c.js': 'r' }, { afterCompaction: true }),
    prompt('A', 4, { 'a.js': 'r' }, { afterCompaction: true })
  ]);
  assert.deepEqual([knew.get(2).had, knew.get(2).again, knew.get(2).known], [1, 1, 1]);
  assert.deepEqual([knew.get(3).had, knew.get(3).again], [0, 1]);
  assert.deepEqual([a.again, a.back, a.chats[0].summaries], [2, 0, 2]);
});

test('what does not count: subagents, a copied chat, other apps, work without its prompt, files elsewhere', () => {
  const first = prompt('A', 1, { 'a.js': 'r', 'agent.js': 'rs', 'far.js': 'r' });
  const { apps, knew } = projectKnowledge([
    first,
    // The chat was continued as another one: its record begins with the same prompt
    { ...first, sessionId: 'B' },
    prompt('B', 2, { 'a.js': 'r' }),
    prompt('C', 3, { 'a.js': 'r' }, { app: 1 }),
    prompt('D', 4, { 'a.js': 'r' }, { unread: true, app: 2 })
  ], { inProject: (f) => !f.includes('far') });
  assert.deepEqual(apps.map((a) => [a.app, a.files, a.back, a.chats.length]), [[0, 1, 0, 2], [1, 1, 0, 1]]);
  assert.deepEqual([knew.get(2).had, knew.get(2).known, knew.has(1), knew.has(4)], [1, 1, false, false]);
  assert.deepEqual(projectKnowledge([]).apps, []);
});

test('a chat has all its prompts, and one that only repeats another is not counted', () => {
  const first = prompt('A', 2, { 'a.js': 'r' });
  const { apps: [a], knew } = projectKnowledge([
    prompt('A', 1, {}),
    first,
    { ...first, sessionId: 'copy' },
    prompt('B', 3, { 'b.js': 'r' }),
    prompt('B', 4, {})
  ]);
  assert.deepEqual(a.chats.map((c) => [c.nth, c.prompts, c.first, c.from, c.to]), [[0, 2, 1, 1, 2], [1, 2, 3, 3, 4]]);
  assert.deepEqual(a.points.map((p) => p.chat), [0, 1]);
  assert.equal(knew.get(3).chat, 1);
});

test('what later chats can read again', () => {
  for (const f of ['/p/CLAUDE.md', '/p/docs/AGENTS.md', '/h/.claude/skills/x/SKILL.md', '/h/.claude/projects/p/memory/build.md', 'C:\\p\\.cursorrules', '/p/.cursor/rules/a.mdc']) assert.ok(isWrittenDown(f), f);
  for (const f of ['/p/README.md', '/p/src/memory/cache.js', '/p/src/rules/engine.ts', '/p/notes.md']) assert.ok(!isWrittenDown(f), f);
});

test('its words and its chart', () => {
  assert.equal(knewText({ knew: { had: 3, fresh: 1, back: 2, again: 0, known: 0 } }), 'Before this prompt, its chat had opened 3 files of the project. For it, the app opened 1 for the first time and 2 again that an earlier chat had opened.');
  assert.equal(knewText({}), '');
  assert.equal(knewText({ knew: { had: 0, fresh: 0, back: 0, again: 0, known: 0 } }), '');
  assert.equal(knowledgeText({ chats: [1, 2], files: 8, back: 1, again: 0 }, 'Codex'), 'In 2 chats, Codex opened 8 files of this project. Files opened before were opened again once by a later chat.');
  assert.equal(knowledgeText({ chats: [1], files: 1, back: 0, again: 0 }, 'Codex', { days: 7 }), 'In 1 chat, Codex opened 1 file of this project in the last 7 days.');
  const points = Array.from({ length: 1000 }, (_, i) => ({ prompt: i, chat: i < 500 ? 0 : 1, fresh: 1, back: 0, again: 0, known: 0, open: (i % 500) + 1, ever: i + 1 }));
  const cols = knowledgeColumns(points);
  assert.ok(cols.length <= 170);
  // Every prompt is in one column, and no column holds two chats
  assert.equal(cols.reduce((n, c) => n + c.prompts.length, 0), 1000);
  assert.ok(cols.every((c) => c.fresh + c.again <= c.open && new Set(c.prompts.map((p) => p < 500)).size === 1));
  assert.equal(columnText(cols[0], 2), 'Chat 1 of 2, 7 prompts: opened 7 for the first time. 7 files open in this chat by then, 7 opened in all.');
  const { svg } = knowledgeChart({ points }, 0, new Set([3]));
  assert.equal((svg.match(/is-wrote/g) || []).length, 1);
  assert.ok(!/NaN|Infinity|height="-/.test(svg));
});
