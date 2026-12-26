import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWrapped, readTurns } from '../src/insights/prompt-flow.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { queuedTextOfRecord } from '../src/provenance/session-prompt.js';
import { duringText } from '../src/ui/public/prompt-network.js';

/*
 * What the person writes while the AI is still at work is a prompt of its own in the Network
 * view: without it, all that followed would be told as the earlier prompt's. Invented.
 */
const PROJECT = path.resolve(os.tmpdir(), 'queued-shop');
const f = (name) => path.join(PROJECT, name);
const at = (min) => new Date(Date.UTC(2026, 5, 1, 10, min)).toISOString();
const rec = (min, type, more) => ({ type, timestamp: at(min), cwd: PROJECT, sessionId: 'one', ...more });
const asked = (min, content) => rec(min, 'user', { promptId: 'p1', origin: { kind: 'human' }, message: { role: 'user', content } });
const queued = (min, prompt, more = {}) => rec(min, 'attachment', { attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt, ...more } });
const call = (min, id, name, input, more = {}) => rec(min, 'assistant', { ...more, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const done = (min, id, more = {}) => rec(min, 'user', { promptId: 'p1', ...more, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const edit = (min, id, name, more) => call(min, id, 'Edit', { file_path: f(name), old_string: 'a', new_string: 'b' }, more);
const home = { homeDir: PROJECT, isProtectedSystemPath: () => false };

function chat(t, records, agents = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-queued-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file, list) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, list.map((r) => JSON.stringify(r)).join('\n') + '\n');
  };
  for (const [id, list] of Object.entries(agents)) write(path.join(dir, 'one', 'subagents', `agent-${id}.jsonl`), list.map((r) => ({ ...r, isSidechain: true, agentId: id })));
  write(path.join(dir, 'one.jsonl'), records);
  return { id: 'one', externalSessionId: 'one', sourcePath: path.join(dir, 'one.jsonl'), adapterId: 'claude-code' };
}
const networkOf = async (session) => {
  const { sessions } = await buildWrapped([session], { platformServices: home, withLinks: true });
  return buildPromptNetwork(sessions.map((x) => ({ ...x, app: { key: 'own', name: 'Claude Code' }, project: { name: 'shop', path: PROJECT } })));
};
const told = (net) => net.prompts.map((p) => [p.text, p.files.filter((x) => x.changed).map((x) => net.files[x.file].name).sort()]);

test('only what the person wrote is taken from what the app handed to the AI', () => {
  assert.equal(queuedTextOfRecord(queued(1, 'Also the footer')), 'Also the footer');
  assert.equal(queuedTextOfRecord(queued(1, [{ type: 'image', source: {} }, { type: 'text', text: 'Like this' }])), 'Like this');
  assert.equal(queuedTextOfRecord(queued(1, [{ type: 'image', source: {} }])), '[image]');
  // Versions before the app recorded where it came from
  assert.equal(queuedTextOfRecord(queued(1, 'Also the footer', { origin: undefined })), 'Also the footer');
  for (const r of [
    queued(1, '<task-notification>x</task-notification>', { commandMode: 'task-notification', origin: { kind: 'task-notification' } }),
    queued(1, '<task-notification>x</task-notification>', { origin: undefined }),
    queued(1, '<agent-message>x</agent-message>', { isMeta: true, origin: { kind: 'peer' } }),
    { ...queued(1, 'x'), isSidechain: true },
    { ...queued(1, 'x'), attachment: { type: 'nested_memory', content: 'x' } },
    { type: 'attachment' }, null
  ]) assert.equal(queuedTextOfRecord(r), '');
});

test('a prompt written while the AI was at work has its own work, and says it may be for either', async (t) => {
  const session = chat(t, [
    asked(0, 'Make the header'), edit(1, 'a', 'header.js'), done(1, 'a'),
    // Begun before it was written, ended after
    call(2, 'b', 'Bash', { command: 'npm run format' }), queued(3, 'Also the footer'),
    done(4, 'b', { toolUseResult: { bashEditDiff: { changedFiles: [f('style.css')], changedLines: [{ added: 1, removed: 1 }], files: [] } } }),
    edit(5, 'c', 'footer.js'), done(5, 'c'), edit(6, 'd', 'header.js'), done(6, 'd'),
    call(7, 'e', 'Bash', { command: 'npm test' }), done(7, 'e'),
    asked(20, 'Make the cart'), edit(21, 'g', 'header.js'), done(21, 'g')
  ]);
  const net = await networkOf(session);
  assert.deepEqual(told(net), [['Make the header', ['header.js', 'style.css']], ['Also the footer', ['footer.js', 'header.js']], ['Make the cart', ['header.js']]]);
  assert.deepEqual(net.prompts.map((p) => [p.during ?? false, p.round ?? null]), [[false, null], [true, 0], [false, null]]);
  assert.match(duringText(net, 1), /still at work on an earlier prompt.*may be for either: the record does not say which/);
  assert.match(duringText(net, 0), /^You wrote another prompt while Claude Code was at work on this one/);
  assert.equal(duringText(net, 2), '');
  assert.equal(net.prompts[0].path.unchecked, false, 'the tests ran after its change too');

  // Which of the two a change was for is not recorded: in numbers they are one
  const { files, reach, again } = net.stats;
  assert.deepEqual([files.total, files.again, reach.prompts, reach.many + reach.few + reach.one, again.waits], [3, 1, 2, 2, 1]);
  assert.equal(files.top[0].prompts, 2);
  assert.deepEqual(net.steps.map((s) => [s.from, s.to]), [[1, 2]], 'going on is not coming back');

  // Wrapped does not read them
  const { sessions } = await buildWrapped([session], { platformServices: home });
  assert.equal(sessions[0].numbers.promptCount, 2);
  assert.doesNotMatch(JSON.stringify(sessions), /Also the footer/);
  assert.equal(readTurns(session.sourcePath).turns.length, 2);
});

test('a subagent works for the prompt it was started for', async (t) => {
  const start = (min, id, agentId) => [call(min, id, 'Agent', { prompt: 'x' }), done(min, id, { toolUseResult: { agentId } })];
  const work = (min, id, name) => [edit(min, id, name, { promptId: 'p1' }), done(min, id)];
  const net = await networkOf(chat(t, [asked(0, 'Make the header'), ...start(1, 'a', 'a1'), queued(3, 'Also the footer'), ...start(4, 'b', 'b1')], { a1: work(6, 'x', 'header.js'), b1: work(5, 'y', 'footer.js') }));
  assert.deepEqual(told(net), [['Make the header', ['header.js']], ['Also the footer', ['footer.js']]]);
});

test('a skill still counts for what the AI changed after the next prompt was written', async (t) => {
  const net = await networkOf(chat(t, [asked(0, 'Make the header'), call(1, 's', 'Skill', { skill: 'layout' }), done(1, 's'), queued(3, 'Also the footer'), edit(4, 'c', 'footer.js'), done(4, 'c'), asked(20, 'Make the cart'), edit(21, 'g', 'cart.js'), done(21, 'g')]));
  assert.deepEqual(net.prompts[0].skills.map((s) => [s.name, s.files.map((i) => net.files[i].name)]), [['layout', ['footer.js']]]);
});

test('Codex says when it is at work: a second prompt in between is told as one', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-queued-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'rollout-2026-06-01T10-00-00-3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607.jsonl');
  const event = (min, payload) => ({ timestamp: at(min), type: 'event_msg', payload });
  const said = (min, text) => [{ timestamp: at(min), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }, event(min, { type: 'user_message', message: text })];
  fs.writeFileSync(file, [
    event(0, { type: 'task_started' }), ...said(0, 'Make the header'), ...said(2, 'Also the footer'), event(4, { type: 'task_complete' }),
    ...said(9, 'Thanks'), event(10, { type: 'task_started' }), ...said(10, 'Make the cart'), event(12, { type: 'turn_aborted', reason: 'interrupted' })
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  assert.deepEqual(readTurns(file, { withLinks: true }).turns.map((x) => [x.text, Boolean(x.during)]), [['Make the header', false], ['Also the footer', true], ['Thanks', false], ['Make the cart', false]]);
});
