import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWrapped, readTurns } from '../src/insights/prompt-flow.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { projectKnowledge } from '../src/insights/project-knowledge.js';
import { gitPlaces } from '../src/provenance/shell-outputs.js';
import { withoutCopies } from '../src/insights/copied-prompts.js';
import { cursorTranscriptRecord } from '../src/insights/cursor-records.js';
import { readSessionFirstPrompt, userTextOfRecord } from '../src/provenance/session-prompt.js';

/*
 * What a prompt is, and how often it counts: a picture sent alone is one, and a prompt a chat
 * brought with it from another chat is the same one. Invented projects and prompts.
 */
const PROJECT = path.resolve(os.tmpdir(), 'copied-shop');
const f = (name) => path.join(PROJECT, name);
const at = (min) => new Date(Date.UTC(2026, 5, 1, 10, min)).toISOString();
const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'NEVER' } };
let n = 0;
const prompt = (min, content) => ({ type: 'user', uuid: `u${++n}`, timestamp: at(min), cwd: PROJECT, message: { role: 'user', content } });
const change = (min, name, id = `t${min}${name}`) => [
  { type: 'assistant', uuid: `u${++n}`, timestamp: at(min), cwd: PROJECT, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: f(name), old_string: 'a', new_string: 'b' } }] } },
  { type: 'user', uuid: `u${++n}`, timestamp: at(min), cwd: PROJECT, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }
];
const home = { homeDir: PROJECT, isProtectedSystemPath: () => false };

function chats(t, all) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-copied-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return Object.entries(all).map(([id, records]) => {
    const sourcePath = path.join(dir, `${id}.jsonl`);
    fs.writeFileSync(sourcePath, records.map((r) => JSON.stringify({ ...r, sessionId: id })).join('\n') + '\n');
    return { id, externalSessionId: id, sourcePath, adapterId: 'claude-code' };
  });
}

async function networkOf(sessions) {
  const { sessions: flows } = await buildWrapped(sessions, { platformServices: home, withLinks: true });
  return buildPromptNetwork(flows.map((x) => ({ ...x, app: { key: 'own', name: 'Claude Code' }, project: { name: 'shop', path: PROJECT } })));
}
const changedBy = (net) => Object.fromEntries(net.files.map((x) => [x.name, x.changedBy]));

test('a picture sent without a word is a prompt, and its work is its own', async (t) => {
  const [chat] = chats(t, { one: [prompt(0, 'Make the header'), ...change(1, 'header.js'), prompt(5, [picture, { type: 'text', text: '' }]), ...change(6, 'footer.js')] });
  const net = await networkOf([chat]);
  assert.deepEqual(net.prompts.map((p) => [p.text, p.files.map((x) => net.files[x.file].name)]), [['Make the header', ['header.js']], ['[image]', ['footer.js']]]);
  assert.doesNotMatch(JSON.stringify(net), /NEVER/);
});

test('a picture in a tool\'s result is no prompt, and other apps\' pictures are', () => {
  assert.equal(userTextOfRecord({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [picture] }] } }), '');
  assert.equal(userTextOfRecord({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }, picture] } }), '');
  assert.equal(userTextOfRecord({ type: 'user', isMeta: true, message: { role: 'user', content: [picture] } }), '');
  assert.equal(cursorTranscriptRecord({ role: 'user', message: { content: [picture] } }).message.content, '[image]');
});

test('a chat that starts with a picture is still named by its first words', (t) => {
  const [one, two] = chats(t, { one: [prompt(0, [picture]), prompt(1, 'Like this, but blue')], two: [prompt(0, [picture])] });
  assert.equal(readSessionFirstPrompt(one).text, 'Like this, but blue');
  assert.equal(readSessionFirstPrompt(two).text, '[image]');
});

test('a chat continued as another counts its prompts and changes once', async (t) => {
  const shared = [prompt(0, 'Make the cart'), ...change(1, 'cart.js'), prompt(10, 'Make the list'), ...change(11, 'list.js'), ...change(12, 'cart.js')];
  const sessions = chats(t, { first: [...shared, prompt(20, 'Round the price'), ...change(21, 'price.js')], second: [...shared, prompt(30, 'Show the total'), ...change(31, 'cart.js')] });
  const net = await networkOf(sessions);
  assert.deepEqual(net.prompts.map((p) => p.text), ['Make the cart', 'Make the list', 'Round the price', 'Show the total']);
  assert.deepEqual(changedBy(net), { 'cart.js': 3, 'list.js': 1, 'price.js': 1 });
  assert.equal(net.numbers.hubs, 0, 'counted twice, the cart would have been a hub and its links hidden');
  assert.equal(net.numbers.changes, 5);
  // The second chat had open what the first had when it went on
  const last = net.prompts.at(-1);
  assert.equal(last.sessionId, 'second');
  assert.equal(last.knew.had, 2);
  assert.equal(last.knew.known, 1);
  // And it went on with the work of a prompt it brought with it
  assert.equal(last.work, net.prompts[1].work);
  const wrapped = await buildWrapped(sessions, { platformServices: home });
  assert.equal(wrapped.numbers.promptCount, 4);
  assert.equal(wrapped.numbers.toolCalls, 5);
});

test('what only the second chat did for a shared prompt is told with it, not lost', async (t) => {
  const shared = [prompt(0, 'Make the cart'), ...change(1, 'cart.js')];
  const net = await networkOf(chats(t, { first: [...shared, ...change(2, 'list.js')], second: [...shared, ...change(40, 'total.js')] }));
  assert.equal(net.prompts.length, 1);
  assert.deepEqual(changedBy(net), { 'cart.js': 1, 'list.js': 1, 'total.js': 1 });
});

test('a stopped prompt that another chat went on with is not left unfinished', async (t) => {
  const stop = { type: 'user', uuid: 'stop', timestamp: at(12), cwd: PROJECT, message: { role: 'user', content: '[Request interrupted by user]' } };
  const shared = [prompt(10, 'Make the cart'), ...change(11, 'cart.js'), stop];
  assert.equal((await networkOf(chats(t, { first: shared }))).unfinished.length, 1);
  assert.equal((await networkOf(chats(t, { first: shared, second: [...shared, prompt(20, 'go on'), ...change(21, 'list.js')] }))).unfinished.length, 0);
});

test('the same words at another time, or of another app, are another prompt', () => {
  const flow = (sessionId, key, time) => ({ sessionId, app: { key }, prompts: [{ time, text: 'go on' }], links: [], calls: [], skillUses: [] });
  const none = [flow('a', 'own', 1), flow('b', 'own', 2), flow('c', 'other', 1), flow('d', 'own', null), flow('e', 'own', null)];
  assert.ok(withoutCopies(none).every((x) => !x.copies));
  assert.equal(withoutCopies([flow('a', 'own', 1), flow('b', 'own', 1)])[1].copies.size, 1);
});

test('each prompt keeps its place in its own chat, which is how it is asked for', (t) => {
  const [chat] = chats(t, { one: [prompt(0, 'a'), prompt(1, [picture]), prompt(2, 'b')] });
  assert.deepEqual(readTurns(chat.sourcePath, { withLinks: true }).turns.map((x) => x.text), ['a', '[image]', 'b']);
});

const command = (min, line, files, id = `g${min}`, more = {}) => [
  { type: 'assistant', uuid: `u${++n}`, timestamp: at(min), cwd: PROJECT, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: line } }] } },
  { type: 'user', uuid: `u${++n}`, timestamp: at(min), cwd: PROJECT, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult: { bashEditDiff: { files: files.map((name) => ({ filePath: f(name), hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] })), changedFiles: files.map(f), changedLines: files.map(() => ({ added: 1, removed: 1 })), ...more } } }
];

test('what Git alone put in place is no prompt\'s, and what it may have put there is likely', async (t) => {
  const [chat] = chats(t, { one: [
    prompt(0, 'Make the cart'), ...command(1, 'node build-cart.js', ['cart.js']),
    prompt(10, 'Bring in the other work'), ...command(11, 'git fetch -q origin && git merge --no-edit origin/main 2>/dev/null | tail -3; npm test', ['cart.js', 'list.js']),
    prompt(20, 'Bring it in and round'), ...command(21, 'git merge other && node round.js', ['cart.js'])
  ] });
  const net = await networkOf([chat]);
  const links = net.prompts.map((p) => p.files.map((x) => [net.files[x.file].name, x.changed, x.likely, Boolean(x.whose), x.lines]));
  assert.deepEqual(links, [[['cart.js', 1, false, false, 2]], [], [['cart.js', 1, true, true, null]]].filter((x, i) => i !== 1 || net.prompts.length === 3));
  assert.deepEqual(changedBy(net), { 'cart.js': 2 });
  const cart = net.files.find((x) => x.name === 'cart.js');
  assert.equal(cart.lines, undefined, 'the line that stands there came with a merge: no prompt is named for it');
  assert.deepEqual(cart.chain.links, []);
});

test('whether Git alone changed the files of a command', () => {
  const told = (c) => gitPlaces(c);
  for (const c of ['git merge --no-edit main', 'cd shop && git checkout -- src | cat', 'git pull -q; git status --short; echo "$(git rev-parse HEAD)"', 'git stash -q; npm test; git stash pop -q', 'if git merge main > /dev/null 2>&1; then echo ok; fi', 'sed -n 1,3p a.js; git reset --hard']) assert.equal(told(c), 'only', c);
  for (const c of ['git merge main && node write.js', 'git checkout main; echo x > a.js', "sed -i 's/a/b/' a.js; git merge main", 'git apply fix.diff; git checkout b.js', 'git merge main; eslint --fix src', 'X=$(node make.js); git pull', 'git merge main; bash fix.sh']) assert.equal(told(c), 'mixed', c);
  for (const c of ['git status', 'git commit -qam "merge the lists"', 'git checkout -b new', 'node merge.js', 'git add -A && git push', 'git log --merge', '']) assert.equal(told(c), null, c);
});

test('a change made while another command was at work is likely, and its lines are no prompt\'s', async (t) => {
  const read = { type: 'assistant', timestamp: at(12), cwd: PROJECT, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: f('cart.js') } }] } };
  const [chat] = chats(t, { one: [
    prompt(0, 'Make the cart'), ...command(1, 'node build-cart.js', ['cart.js']),
    prompt(10, 'Look at it'), { ...read, uuid: `u${++n}` }, ...command(13, 'node report.js', ['cart.js', 'list.js'], 'g13', { shared: true })
  ] });
  const net = await networkOf([chat]);
  assert.deepEqual(net.prompts.map((p) => p.files.map((x) => [net.files[x.file].name, x.read, x.changed, x.likely, x.whose, x.lines])), [
    [['cart.js', 0, 1, false, undefined, 2]],
    // That it was looked at is sure, that this prompt changed it is not
    [['cart.js', 1, 1, true, 'other', null], ['list.js', 0, 1, true, 'other', null]]
  ]);
  assert.equal(net.files.find((x) => x.name === 'cart.js').lines, undefined);
  const { files: counted, reach } = net.stats;
  assert.deepEqual([counted.total, counted.again, counted.unsure, reach.prompts], [1, 0, 2, 1], 'what is not sure is in no number, and counted apart');
  const files = new Map([['a.js', { read: 1, changed: 0, likely: false }], ['b.js', { read: 0, changed: 1, likely: true, whose: 'other' }]]);
  const { apps } = projectKnowledge([{ app: 0, sessionId: 'one', timed: true, time: 1, text: 'x', files }]);
  assert.equal(apps[0].files, 1, 'b.js was not opened by the chat');
});
