import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWrapped } from '../src/insights/prompt-flow.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { skillsOfPrompt, skillsOver } from '../src/insights/network-skills.js';
import { skillNote, skillSummary, useNote, wayText } from '../src/ui/public/network-skills.js';
import { searchNetwork } from '../src/ui/public/network-search.js';

const MIN = 60000;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const use = (name, time, rest = {}) => ({ name, via: 'tool', time, subagent: false, order: time ?? 0, ...rest });
const changed = (file, time, rest = {}) => ({ path: file, kind: 'changed', time, subagent: false, order: time ?? 0, ...rest });

test('only what changed after the skill counts, up to the end of that prompt', () => {
  const [s] = skillsOfPrompt([use('kit', 5)], [changed('/p/before.js', 4), changed('/p/after.js', 6), { ...changed('/p/read.js', 7), kind: 'read' }]);
  assert.deepEqual([s.uses, s.files], [1, ['/p/after.js']]);
  // Of the same moment, or without times: the order in the record
  assert.deepEqual(skillsOfPrompt([use('kit', 5, { order: 2 })], [changed('/p/a.js', 5, { order: 1 }), changed('/p/b.js', 5, { order: 3 })])[0].files, ['/p/b.js']);
  assert.deepEqual(skillsOfPrompt([use('kit', null, { order: 2 })], [changed('/p/a.js', null, { order: 1 }), changed('/p/b.js', null, { order: 3 })])[0].files, ['/p/b.js']);
  // Chosen in the prompt itself: all of its work came after
  assert.deepEqual(skillsOfPrompt([use('kit', 5, { via: 'typed' })], [changed('/p/a.js', 5, { order: 1 })])[0].files, ['/p/a.js']);
});

test('used twice: from its first use on, each file once, in a worktree as in the project', () => {
  const [s] = skillsOfPrompt([use('kit', 5), use('kit', 8)], [changed('/p/a.js', 6), changed('/p/.claude/worktrees/x/a.js', 9), changed('/p/b.js', 9)]);
  assert.deepEqual([s.uses, s.ways, s.files], [2, { tool: 2 }, ['/p/a.js', '/p/b.js']]);
});

test("a subagent's skill gets only what subagents changed", () => {
  const links = [changed('/p/main.js', 9), changed('/p/sub.js', 9, { subagent: true })];
  assert.deepEqual(skillsOfPrompt([use('kit', 5, { subagent: true })], links)[0].files, ['/p/sub.js']);
  // Between two record files an order says nothing
  assert.deepEqual(skillsOfPrompt([use('kit', null)], [changed('/p/sub.js', null, { subagent: true, order: 99 })])[0].files, []);
});

test('over all prompts: where, how often and how; a file that was only read is no use', () => {
  const p = (skills, rest) => ({ skills, sessionId: 's', project: 'shop', app: 0, time: 1, timed: true, ...rest });
  const one = (files, ways = { tool: 1 }) => ({ name: 'kit', uses: 1, ways, looked: 0, subagent: 0, files });
  const [kit, seen] = skillsOver([p([one(['a', 'b'])]), p([one([], { typed: 1 })], { project: 'notes', sessionId: 't', time: 5 }), p([one(['a'])], { time: 9 }), p([{ name: 'seen', uses: 0, ways: {}, looked: 2, subagent: 0, files: [] }])]);
  assert.deepEqual([kit.uses, kit.ways, kit.prompts, kit.changing, kit.files, kit.sessions, kit.from, kit.to], [3, { tool: 2, typed: 1 }, [2, 1, 0], 2, 2, 2, 1, 9]);
  assert.deepEqual(kit.places, [{ name: 'shop', uses: 2 }, { name: 'notes', uses: 1 }]);
  assert.deepEqual([seen.uses, seen.looked, seen.prompts], [0, 2, []]);
  const said = { ...kit, promptCount: 3 };
  assert.equal(skillNote({ projectId: null }, said, plural), 'Used 3 times · shop, notes · 2 files changed after it');
  assert.equal(skillNote({ projectId: 'x' }, said, plural), 'Used 3 times · 2 files changed after it');
  assert.equal(skillSummary(said, plural), 'Called by the app twice, chosen in a prompt once. Files changed after it in 2 of 3 prompts, 2 files in all.');
  assert.equal(wayText({ shell: 1 }, { counts: false }), 'its SKILL.md read by a command (likely)');
  assert.equal(useNote({ uses: 1, ways: { tool: 1 }, subagent: 1 }), 'called by the app, by a subagent');
});

test('from the records: Claude Code by its tool or typed, Codex by reading the file, and no skill text', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-net-skills-'));
  try {
    const project = path.join(root, 'shop');
    const start = Date.UTC(2026, 10, 2, 10);
    const at = (m) => new Date(start + m * MIN).toISOString();
    const base = { sessionId: 'aaaaaaaa-0000-4000-8000-000000000001', cwd: project };
    let n = 0;
    const user = (m, id, content, rest = {}) => ({ ...base, type: 'user', promptId: id, timestamp: at(m), message: { role: 'user', content }, ...rest });
    const tool = (m, name, input) => ({ ...base, type: 'assistant', timestamp: at(m), message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${++n}`, name, input }] } });
    const write = (m, file) => tool(m, 'Write', { file_path: path.join(project, file), content: 'x\n' });
    const claude = path.join(root, 'claude.jsonl');
    const lines = [
      { ...base, type: 'attachment', timestamp: at(0), attachment: { type: 'skill_listing', names: ['release'], content: 'LISTING_TEXT' } },
      user(0, 'p1', 'Add a cart page.'),
      write(1, 'before.js'),
      tool(2, 'Skill', { skill: 'cart-kit', args: 'ARGS_TEXT' }),
      user(2, 'p1', [{ type: 'text', text: 'SKILL_BODY_TEXT' }], { isMeta: true, sourceToolUseID: `t${n}` }),
      write(3, 'after.js'),
      tool(4, 'Read', { file_path: path.join(root, '.claude', 'skills', 'seen', 'SKILL.md') }),
      user(10, 'p2', 'And now a footer.'),
      write(11, 'later.js'),
      user(20, 'p3', '<command-name>/release</command-name>\n<command-args></command-args>'),
      write(21, 'notes.md')
    ];
    fs.writeFileSync(claude, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const codex = path.join(root, 'rollout-2026-11-02T10-00-00-bbbbbbbb-0000-4000-8000-000000000002.jsonl');
    const own = path.join(project, '.agents', 'skills', 'mine', 'SKILL.md');
    const item = (m, payload) => ({ timestamp: at(m), type: 'response_item', payload });
    const patch = (m, file) => item(m, { type: 'custom_tool_call', name: 'apply_patch', call_id: `p${m}`, input: `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch` });
    const cat = (m, file) => item(m, { type: 'function_call', name: 'shell', call_id: `c${m}`, arguments: JSON.stringify({ command: ['bash', '-lc', `cat ${file}`], workdir: project }) });
    const rollout = [
      { timestamp: at(30), type: 'session_meta', payload: { id: 'bbbbbbbb-0000-4000-8000-000000000002', cwd: project } },
      item(30, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Tidy the cart.' }] }),
      cat(31, '.agents/skills/tidy/SKILL.md'),
      patch(32, path.join(project, 'cart.js')),
      // A skill this session writes is read to work on it
      patch(33, own),
      cat(34, '.agents/skills/mine/SKILL.md')
    ];
    fs.writeFileSync(codex, rollout.map((l) => JSON.stringify(l)).join('\n') + '\n');

    const { sessions, numbers } = await buildWrapped([{ id: 'a', externalSessionId: base.sessionId, sourcePath: claude }, { id: 'b', externalSessionId: 'bbbbbbbb-0000-4000-8000-000000000002', sourcePath: codex }], { withLinks: true });
    const net = buildPromptNetwork(sessions.map((s, i) => ({ ...s, project: { name: 'shop', path: project }, app: i ? { key: 'codex', name: 'Codex' } : { key: 'own', name: 'Claude Code' } })));
    const of = Object.fromEntries(net.skills.map((s) => [s.name, s]));
    const after = (name) => of[name].prompts.map((i) => [net.prompts[i].text, net.prompts[i].skills.find((s) => s.name === name).files.map((f) => net.files[f].name)]);
    assert.deepEqual(after('cart-kit'), [['Add a cart page.', ['after.js']]], 'neither what came before it nor what a later prompt changed');
    assert.deepEqual(after('release'), [['/release', ['notes.md']]]);
    assert.equal(of.release.ways.typed, 1);
    assert.equal(after('tidy')[0][1][0], 'cart.js');
    assert.equal(of.tidy.ways.shell, 1);
    assert.deepEqual([of.seen.uses, of.seen.looked, of.seen.prompts], [0, 1, []]);
    assert.deepEqual([of.mine.uses, of.mine.looked], [0, 1], 'a skill the session wrote itself was not used by reading it');
    // Wrapped counts the same uses
    for (const s of numbers.skills) assert.equal(s.calls, of[s.name].uses, s.name);
    assert.deepEqual(searchNetwork(net, 'CART-K').skills.map((i) => net.skills[i].name), ['cart-kit']);
    assert.deepEqual(searchNetwork(net, 'seen').skills, [], 'one that was not used has no prompts to show');
    const all = JSON.stringify(net) + JSON.stringify(sessions);
    for (const secret of ['SKILL_BODY_TEXT', 'LISTING_TEXT', 'ARGS_TEXT']) assert.equal(all.includes(secret), false, `${secret} is never read out`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
