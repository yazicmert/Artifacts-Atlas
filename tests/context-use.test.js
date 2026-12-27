/**
 * How full the model's context was, when it was compacted, the tokens of a session's agents, and
 * records larger than Node can hold as one text (record-lines.js, prompt-flow.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordLines } from '../src/provenance/record-lines.js';
import { buildWrapped, readTurns } from '../src/insights/prompt-flow.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { wrappedForWindow } from '../src/insights/wrapped-view.js';
import { wrappedStory } from '../src/insights/wrapped-story.js';
import { readRolloutStructure, readTranscriptStructure } from '../src/adapters/adapter-registry.js';
import { RECORD_READERS } from '../src/adapters/record-readers.js';
import { networkPage } from '../src/ui/public/network/model.js';
import { contextText } from '../src/ui/public/network/notes.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';

const temp = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-context-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
};
const write = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
};
const at = (m) => new Date(Date.UTC(2026, 10, 1, 10, m)).toISOString();
const SID = 'aaaaaaaa-1111-4111-8111-111111111111';
const base = { sessionId: SID, cwd: path.resolve('/work/shop') };
const asks = (m, content) => ({ ...base, type: 'user', timestamp: at(m), message: { role: 'user', content } });
const replies = (m, id, usage, extra = {}) => ({ ...base, type: 'assistant', timestamp: at(m), message: { role: 'assistant', id, model: 'claude-x', content: [{ type: 'text', text: 'SECRET REPLY' }], usage }, ...extra });
const usage = (input, cacheRead, cacheWrite, output) => ({ input_tokens: input, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite, output_tokens: output });
const compacts = (m, trigger, preTokens) => ({ ...base, type: 'system', subtype: 'compact_boundary', timestamp: at(m), content: 'Conversation compacted', compactMetadata: { trigger, preTokens, postTokens: 20000 } });

const claudeSession = (dir) => {
  const file = write(path.join(dir, `${SID}.jsonl`), [
    asks(0, 'Build the cart'),
    replies(1, 'r1', usage(10, 60000, 5000, 100)),
    // The same reply, written again for its next part
    replies(1, 'r1', usage(10, 60000, 5000, 100)),
    replies(2, 'r2', usage(10, 160000, 4000, 200)),
    compacts(3, 'auto', 166000),
    replies(4, 'r3', usage(10, 70000, 1000, 50)),
    asks(10, 'Now add the total'),
    replies(11, 'r4', usage(10, 80000, 0, 50)),
    compacts(12, 'manual', 90000),
    asks(20, 'And the tax'),
    // A reply in two rounds: the last one says what it held
    replies(21, 'r5', { ...usage(20, 200000, 0, 90), iterations: [usage(10, 90000, 0, 40), usage(10, 110000, 0, 50)] })
  ]);
  write(path.join(dir, SID, 'subagents', 'agent-1.jsonl'), [
    { ...asks(1, 'SECRET TASK'), isSidechain: true },
    { ...replies(2, 's1', usage(5, 30000, 2000, 700)), isSidechain: true },
    { ...replies(2, 's1', usage(5, 30000, 2000, 700)), isSidechain: true },
    { ...compacts(3, 'auto', 99999), isSidechain: true }
  ]);
  return file;
};

test('A record is read line by line, whole or cut where a line is too long', (t) => {
  const file = path.join(temp(t), 'a.jsonl');
  const long = 'x'.repeat(3 * 1024 * 1024);
  fs.writeFileSync(file, `one\n\n${long}\nçay\r\nlast`);
  const lines = [];
  for (const b of recordLines(file)) lines.push(b.toString('utf8'));
  assert.ok(lines[2] === long, 'the long line is whole');
  assert.deepEqual(lines.toSpliced(2, 1), ['one', '', 'çay\r', 'last']);
  const cut = [];
  for (const b of recordLines(file, { maxLine: 1000 })) cut.push(b.length);
  assert.deepEqual(cut, [3, 0, 1001, 5, 4], 'one byte over the limit says that it was cut');
  assert.deepEqual([...recordLines(path.join(path.dirname(file), 'none.jsonl'))], []);
  assert.throws(() => [...recordLines(path.dirname(file), { strict: true })]);
});

test('A session record over 512 MB keeps its session, its prompts and its files', { timeout: 120000 }, async (t) => {
  // Mostly empty space, which most disks do not store
  const dir = temp(t);
  const file = path.join(dir, `${SID}.jsonl`);
  const target = path.join(base.cwd, 'cart.js');
  const call = { ...base, type: 'assistant', timestamp: at(2), message: { role: 'assistant', id: 'w', content: [{ type: 'tool_use', id: 'c', name: 'Write', input: { file_path: target, content: 'x' } }] } };
  const fd = fs.openSync(file, 'w');
  const tail = Buffer.from(`\n${JSON.stringify(call)}\n`);
  fs.writeSync(fd, `${JSON.stringify(asks(0, 'Build the cart'))}\n`);
  fs.writeSync(fd, tail, 0, tail.length, 530 * 1024 * 1024);
  fs.closeSync(fd);
  const read = readTranscriptStructure(file);
  assert.ok(read, 'it is read');
  assert.deepEqual(read.records.flatMap((r) => r.record.message.content.map((b) => b.input.file_path)), [target]);
  assert.deepEqual(readTurns(file).turns.map((x) => [x.text, x.tools.length]), [['Build the cart', 1]]);
});

test('Tokens of the agents a session started are counted, and apart', (t) => {
  const read = readTurns(claudeSession(temp(t)), { sessionId: SID });
  assert.deepEqual(read.tokens, { input: 60, output: 490, cacheRead: 570000, cacheWrite: 10000 });
  assert.deepEqual(read.subagentTokens, { input: 5, output: 700, cacheRead: 30000, cacheWrite: 2000 });
  assert.deepEqual(read.turns.map((x) => x.outputTokens), [350, 50, 90], 'what a prompt cost does not change');
});

test('Claude Code: how full the context was at each prompt, and what the app compacted', (t) => {
  const read = readTurns(claudeSession(temp(t)), { sessionId: SID });
  assert.deepEqual(read.turns.map((x) => x.context), [
    { first: 65010, last: 71010, peak: 164010, limit: null },
    { first: 80010, last: 80010, peak: 80010, limit: null },
    { first: 110010, last: 110010, peak: 110010, limit: null }
  ]);
  assert.deepEqual(read.compactions.map((c) => [c.trigger, c.before]), [['auto', 166000], ['manual', 90000]], 'an agent\'s own is not the session\'s');
  assert.deepEqual(read.turns.map((x) => [x.compactions || 0, x.afterCompaction]), [[1, false], [0, true], [0, true]]);
});

test('Codex: the last reply\'s size against the limit it records, and one compaction written twice', (t) => {
  const count = (m, input, output, last) => ({ timestamp: at(m), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: output, total_tokens: input + output }, last_token_usage: { input_tokens: last }, model_context_window: 200000 } } });
  const ask = (m, message) => ({ timestamp: at(m), type: 'event_msg', payload: { type: 'user_message', message } });
  const file = write(path.join(temp(t), `rollout-2026-11-01T10-00-00-${SID}.jsonl`), [
    { timestamp: at(0), type: 'session_meta', payload: { id: SID, cwd: base.cwd } },
    ask(1, 'Build the cart'),
    count(2, 50000, 100, 50000),
    count(3, 170000, 300, 120000),
    { timestamp: at(4), type: 'compacted', payload: { message: 'SECRET SUMMARY' } },
    { timestamp: at(4), type: 'event_msg', payload: { type: 'context_compacted' } },
    // The same total again: the app's news, not a reply
    count(4, 170000, 300, 9000),
    ask(5, 'Now the tax'),
    count(6, 200000, 400, 30000)
  ]);
  const read = readTurns(file, { sessionId: SID });
  assert.deepEqual(read.turns.map((x) => x.context), [
    { first: 50000, last: 120000, peak: 120000, limit: 200000 },
    { first: 30000, last: 30000, peak: 30000, limit: 200000 }
  ]);
  assert.deepEqual(read.compactions.map((c) => [c.trigger, c.before]), [[null, 120000]]);
  assert.deepEqual(read.turns.map((x) => [x.compactions || 0, x.afterCompaction]), [[0, false], [0, true]], 'whether it came while it worked is not recorded');
  assert.equal(readRolloutStructure(file).fileSessionId, SID);
});

test('Copilot Chat: the whole reply\'s tokens where VS Code keeps them, and the context at its end', (t) => {
  const file = path.join(temp(t), 'chatSessions', 'c1.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({
    sessionId: 'c1',
    creationDate: Date.parse(at(0)),
    requests: [
      { message: { text: 'Build the cart' }, timestamp: Date.parse(at(1)), modelId: 'm', promptTokens: 40000, completionTokens: 10, response: [], contextUsage: { currentTokens: 42000, tokenLimit: 128000 }, promptTokenDetails: [{ category: 'SECRET', label: 'SECRET', percentageOfPrompt: 3 }], modelTotals: [{ model: 'm', inputTokens: 90000, cachedTokens: 60000, outputTokens: 700 }, { model: 'n', inputTokens: 5000, cachedTokens: 0, outputTokens: 50 }] },
      { message: { text: 'Now the tax' }, timestamp: Date.parse(at(2)), modelId: 'm', promptTokens: 50000, completionTokens: 20, response: [] }
    ]
  }));
  const records = RECORD_READERS['vscode-chat'].read(file, { withText: true, toolCall: () => ({}) });
  assert.ok(!JSON.stringify(records).includes('SECRET'));
  const read = readTurns(null, { records });
  assert.deepEqual(read.tokens, { input: 85000, output: 770, cacheRead: 60000, cacheWrite: 0 });
  assert.deepEqual(read.turns.map((x) => x.context), [{ first: null, last: 42000, peak: 42000, limit: 128000 }, { first: null, last: 50000, peak: 50000, limit: null }]);
});

test('Wrapped and the network say it in words, and say nothing where nothing is recorded', async (t) => {
  const dir = temp(t);
  const file = claudeSession(dir);
  const wrapped = await buildWrapped([{ id: 's', externalSessionId: SID, sourcePath: file }], { withLinks: true });
  const c = wrapped.numbers.context;
  assert.deepEqual([c.prompts, c.typical, c.peak, c.typicalShare, c.compactions, c.asked, c.compactedAt], [3, 80010, 164010, null, 2, 1, 128000]);
  assert.deepEqual(c.columns.map((x) => x.prompts), [0, 2, 1], 'the last column with a prompt ends the chart');
  assert.ok(!JSON.stringify(wrapped).includes('SECRET'));
  const story = wrappedStory(wrappedForWindow({ ...wrapped, application: null, period: null, projects: [] }));
  const said = Object.fromEntries(story.map((s) => [s.id, s.text]));
  assert.equal(said.context, 'When it began to answer a prompt, the model typically had 80 thousand tokens in front of it, and 164 thousand at most. Older messages were replaced by a summary (compacted) twice, once because you asked, typically at 128 thousand.');
  assert.match(said.tokens, /The agents it started for parts of the work used 33 thousand more, counted apart\./);

  const net = buildPromptNetwork(wrapped.sessions.map((f) => ({ ...f, links: [{ turn: 1, path: path.join(base.cwd, 'a.js'), kind: 'changed', how: 'tool', time: null, lines: 1 }] })));
  assert.deepEqual(net.prompts.map(contextText), ['The model had 80K tokens in front of it when it began to answer. This was the first prompt after older messages were replaced by a summary.']);
  assert.equal(contextText({ context: { first: 65010, last: 71010, peak: 164010, limit: 200000 }, compactions: 1 }), 'The model had 65K tokens in front of it (33% of its limit) when it began to answer, 164K at most while it worked. Older messages were replaced by a summary once while it worked.');
  assert.equal(contextText({ context: { first: null, last: 42000, peak: 42000, limit: 128000 } }), 'The model had 42K tokens in front of it (33% of its limit) at the end of its answer.');
  assert.equal(contextText({ context: null, compactions: 0 }), '');
  const plain = write(path.join(dir, 'p.jsonl'), [asks(0, 'Hello')]);
  const none = await buildWrapped([{ id: 'p', externalSessionId: SID, sourcePath: plain }]);
  assert.equal(none.numbers.context, null);
  assert.ok(!wrappedStory(wrappedForWindow({ ...none, application: null, period: null, projects: [] })).some((s) => s.id === 'context'));
});

test('A small project where every file is a hub still shows its prompts', () => {
  const file = (i, hub) => ({ name: `f${i}`, hub });
  const net = (files) => ({ files, prompts: [{ files: [{ file: 0, changed: 1 }] }, { files: [{ file: 1, changed: 1 }] }] });
  const small = networkPage(net([file(0, true), file(1, true)]));
  assert.deepEqual([small.prompts, small.files, small.hubsDrawn, small.onlyHubs], [[1, 0], [1, 0], true, 0]);
  const large = networkPage(net([file(0, true), file(1, false)]));
  assert.deepEqual([large.prompts, large.files, large.hubsDrawn, large.onlyHubs], [[1], [1], false, 1]);
});

test('A session record that cannot be read is named, not left out silently', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const root = temp(t);
  const file = write(path.join(root, 'home', '.claude', 'projects', 'shop', `${SID}.jsonl`), [asks(0, 'Hello')]);
  fs.chmodSync(file, 0);
  const service = new ArtifactAtlasService({ homeDir: path.join(root, 'home'), platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'v') });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: 'atlas-known:claude' });
    assert.deepEqual(state.scan.unreadableRecords, [file]);
  } finally {
    service.sqliteStore.close();
  }
});
