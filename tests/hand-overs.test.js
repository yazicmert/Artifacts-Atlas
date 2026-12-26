import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWrapped } from '../src/insights/prompt-flow.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { handOvers, isNote, noteKind } from '../src/insights/hand-overs.js';
import { handedNote, handedSummary, handedTo, openedNote, wroteNote } from '../src/ui/public/network-handed.js';

/* What one chat wrote down and another one opened later: an order from recorded times, nothing more. */
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const prompt = (sessionId, time, rest = {}) => ({ sessionId, app: 0, time, timed: true, of: `${sessionId}${time}`, compactions: 0, afterCompaction: false, ...rest });
const event = (kind) => (prompt, at, rest = {}) => ({ file: '/p/plan.md', prompt, kind, at, subagent: false, likely: false, order: at ?? 0, ...rest });
const wrote = event('changed');
const opened = event('read');
const passes = (r) => r.files.flatMap((f) => f.passes.map((p) => [p.from, p.to, p.how, p.n]));

test('a note another chat opened after it was written, never before', () => {
  const prompts = [prompt('A', 1), prompt('B', 5), prompt('C', 9)];
  const r = handOvers([opened(1, 0), wrote(0, 2), opened(1, 6), opened(2, 9)], prompts);
  assert.deepEqual(passes(r), [[0, 2, 'chat', 1], [0, 1, 'chat', 1]]);
  assert.deepEqual([r.files[0].chats, r.files[0].at, r.files[0].apps, r.files[0].kind], [2, 9, [], 'Plans & notes']);
  // Opened before it was written: written, and opened by no one after
  assert.deepEqual(handOvers([opened(1, 1), wrote(0, 2)], prompts), { files: [], quiet: ['/p/plan.md'], untimed: 0 });
});

test('it is the last writer it is told of, and two chats are one line with how often', () => {
  const prompts = [prompt('A', 1), prompt('B', 5), prompt('C', 9), prompt('C', 12)];
  assert.deepEqual(passes(handOvers([wrote(0, 1), wrote(1, 5), opened(2, 9), opened(2, 10), opened(3, 12)], prompts)), [[1, 3, 'chat', 2]]);
  // Its own words opened again are no hand-over
  assert.deepEqual(passes(handOvers([wrote(2, 9), opened(3, 12)], prompts)), []);
});

test('within one chat: only after a summary that surely came in between, or with a subagent', () => {
  const plain = [prompt('A', 1), prompt('A', 5), prompt('A', 9)];
  assert.deepEqual(passes(handOvers([wrote(0, 1), opened(2, 9)], plain)), []);
  const after = [prompt('A', 1), prompt('A', 5, { compactions: 1 }), prompt('A', 9, { afterCompaction: true })];
  assert.deepEqual(passes(handOvers([wrote(0, 1), opened(2, 9)], after)), [[0, 2, 'summary', 1]]);
  // Written by the prompt the summary came in: which was first is not known
  assert.deepEqual(passes(handOvers([wrote(1, 5), opened(2, 9)], after)), []);
  const r = handOvers([wrote(0, 1, { subagent: true }), opened(0, 2)], plain);
  assert.deepEqual([passes(r), r.files[0].chats, r.files[0].passes[0].bySubagent], [[[0, 0, 'agent', 1]], 0, true]);
  assert.deepEqual(passes(handOvers([wrote(0, 1, { subagent: true }), opened(0, 2, { subagent: true })], plain)), []);
});

test('without a time nothing is told, and it is said', () => {
  assert.deepEqual(handOvers([wrote(0, null), opened(1, 5)], [prompt('A', 1), prompt('B', 5)]), { files: [], quiet: [], untimed: 1 });
});

test('rules the app loaded count when they were written before the chat began', () => {
  const file = '/p/CLAUDE.md';
  const prompts = [prompt('A', 1), prompt('B', 5), prompt('C', 6)];
  const how = { loadedOf: () => [file], begunAt: (id) => ({ A: 1, B: 1.5, C: 6 })[id] };
  assert.deepEqual(passes(handOvers([wrote(0, 2, { file })], prompts, how)), [[0, 2, 'loaded', 1]]);
});

test('a chat continued as another one has what the first one wrote', () => {
  const prompts = [prompt('A', 1), prompt('B', 5)];
  assert.deepEqual(passes(handOvers([wrote(0, 1), opened(1, 5)], prompts, { holds: (id, of) => id === 'B' && of === 'A1' })), []);
});

test('notes are Markdown and rules; code is not, whatever its folder', () => {
  assert.deepEqual(['/p/a.md', '/p/.cursorrules', '/p/notes/a.js', '/p/log.txt'].map(isNote), [true, true, false, false]);
  assert.deepEqual(['/p/AGENTS.md', '/h/.claude/projects/x/memory/a.md', '/h/.codex/memories/MEMORY.md', '/p/a.md'].map(noteKind), ['Agent instructions', 'Memory', 'Memory', null]);
});

test('the words say after, who and how often, and nothing of why', () => {
  const pass = { from: { prompt: 0, app: 0 }, to: { prompt: 1, app: 1 }, how: 'chat', n: 1, bySubagent: false, toSubagent: false, likely: false };
  assert.equal(wroteNote(pass, '2 Dec'), 'wrote in it, 2 Dec');
  assert.equal(wroteNote({ ...pass, bySubagent: true }, '2 Dec'), 'a subagent wrote in it, 2 Dec');
  assert.equal(openedNote({ ...pass, likely: true }, '3 Dec'), 'another chat opened it, 3 Dec (likely)');
  assert.equal(openedNote({ ...pass, how: 'summary', n: 2 }, '3 Dec'), 'the same chat opened it again after a summary, twice, last 3 Dec');
  const f = { file: 0, kind: 'Docs', chats: 1, apps: [0, 1], passes: [pass] };
  const own = { file: 1, kind: null, chats: 0, apps: [], passes: [{ ...pass, how: 'agent' }] };
  const net = { apps: [{ name: 'Claude Code' }, { name: 'Codex' }], handed: { files: [f, own], quiet: [], untimed: 0 } };
  assert.equal(handedNote(net, f, plural), 'Docs · opened by 1 later chat · Claude Code + Codex');
  assert.equal(handedNote(net, own, plural), 'between a chat and its subagent');
  assert.equal(handedSummary(net, plural), '1 note written in one chat was opened by another one later, from one app to another. 1 more went on within one chat, after a summary or between it and a subagent.');
  assert.deepEqual(handedTo(net, 1).map((x) => x.file), [0]);
  assert.deepEqual(handedTo({}, 1), []);
});

test('from the records: names and times only, across chats and apps, and nothing Git brought in', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-handed-'));
  try {
    const project = path.join(root, 'shop');
    const start = Date.UTC(2026, 10, 2, 10);
    const at = (m) => new Date(start + m * 60000).toISOString();
    let n = 0;
    const chat = (id) => {
      const base = { sessionId: id, cwd: project };
      const lines = [];
      return {
        lines,
        ask: (m, text) => lines.push({ ...base, type: 'user', promptId: `p${++n}`, timestamp: at(m), message: { role: 'user', content: text } }),
        call: (m, name, input, result = {}) => {
          const id2 = `t${++n}`;
          lines.push({ ...base, type: 'assistant', timestamp: at(m), message: { role: 'assistant', content: [{ type: 'tool_use', id: id2, name, input }] } }, { ...base, type: 'user', timestamp: at(m), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id2, content: 'RESULT_TEXT' }] }, ...result });
        }
      };
    };
    const [a, b] = ['aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002'].map(chat);
    const file = (f) => path.join(project, ...f.split('/'));
    a.ask(0, 'Plan the cart.');
    a.call(1, 'Write', { file_path: file('docs/plan.md'), content: '# NOTE_TEXT\n' });
    a.call(2, 'Bash', { command: 'git checkout main' }, { toolUseResult: { bashEditDiff: { changedFiles: [file('docs/merged.md')], changedLines: {} } } });
    b.ask(10, 'Build the cart.');
    b.call(11, 'Read', { file_path: file('docs/plan.md') });
    b.call(12, 'Read', { file_path: file('docs/merged.md') });
    const sources = [a, b].map((c, i) => {
      const sourcePath = path.join(root, `${i}.jsonl`);
      fs.writeFileSync(sourcePath, c.lines.map((l) => JSON.stringify(l)).join('\n'));
      return { id: `s${i}`, externalSessionId: c.lines[0].sessionId, sourcePath, adapterId: 'claude-code' };
    });
    const { sessions } = await buildWrapped(sources, { withLinks: true, platformServices: { homeDir: root, isProtectedSystemPath: () => false } });
    const net = buildPromptNetwork(sessions.map((s, i) => ({ ...s, app: { key: `k${i}`, name: `App ${i}` }, project: { name: 'shop', path: project } })));
    const [f] = net.handed.files;
    assert.deepEqual([net.handed.files.length, net.files[f.file].name, f.apps, f.passes.map((p) => [p.from, p.to, p.how, p.wroteAt, p.at])], [1, 'plan.md', [0, 1], [[{ prompt: 0, app: 0 }, { prompt: 1, app: 1 }, 'chat', start + 60000, start + 11 * 60000]]]);
    assert.equal(net.files[f.file].readBy, 1);
    assert.deepEqual(net.handed.quiet, []);
    assert.ok(!/NOTE_TEXT|RESULT_TEXT|git checkout/.test(JSON.stringify(net.handed)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
