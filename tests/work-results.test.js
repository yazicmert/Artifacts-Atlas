import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changesOf, compareSides, promptsWithCommandsOnly, stillStand, workResults, REWRITE_WINDOW_MS, MIN_SIDE } from '../src/insights/work-results.js';
import { analyzeSessionFlow, numbersOnly } from '../src/insights/prompt-flow.js';
import { findingText } from '../src/insights/wrapped-story.js';

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const NOW = Date.UTC(2026, 11, 20);

const tool = (kind, at, targets = [], extra = {}) => ({ kind, targets, isError: false, time: at, ...extra });
const prompt = (text, at, tools = [], extra = {}) => ({ text, time: at, tools, interrupted: false, picture: false, outputTokens: 100, model: 'm', ...extra });

/** Small seeded numbers, so a test always sees the same made-up work. */
function seeded(a) {
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sessions whose files are written again at a known rate. */
function work({ seed = 1, sessions = 60, pictureHelps = 0, pictureShare = () => 0.4, rate = () => 0.4 } = {}) {
  const random = seeded(seed);
  const again = new Map();
  const flows = [];
  for (let s = 0; s < sessions; s++) {
    const project = Math.floor(random() * 3);
    const start = NOW - 120 * DAY + Math.floor(random() * 110) * DAY;
    const changes = [];
    for (let i = 0; i < 6; i++) {
      const picture = random() < pictureShare(project);
      const at = start + i * 20 * MIN;
      const file = `/p${project}/s${s}-${i}.js`;
      if (random() < rate(project) - (picture ? pictureHelps : 0)) again.set(file, [at + 2 * DAY]);
      const no = { file: false, pasted: false, talked: false, read: true, ran: false, agent: false, plan: false, skill: false, late: false };
      changes.push({ startedAt: at, endedAt: at + 5 * MIN, files: [file], prompts: 1, words: 5 + Math.floor(random() * 30), toolCalls: 4, toolErrors: 0, activeMs: 5 * MIN, outputTokens: 1000, model: 'm', did: { ...no, picture }, display: { firstPrompt: 'Make it wider' } });
    }
    flows.push({ sessionId: `s${s}`, workspaceId: `p${project}`, project: { name: `P${project}`, path: `/p${project}` }, numbers: { commandsOnly: 1 }, changes });
  }
  return { flows, options: { now: NOW, history: { writeTimes: (p) => again.get(p) || [] } } };
}

test('a change: the prompts up to a reply that wrote files, and how it was asked and done', () => {
  const rows = changesOf([
    prompt('What would a login page need?', 0, [tool('read', 1 * MIN, ['/p/a.md'])]),
    prompt('Then add it to src/login.tsx', 5 * MIN, [
      tool('edit', 6 * MIN, ['/p/broken.js'], { isError: true }),
      tool('write', 7 * MIN, ['/p/src/login.tsx']),
      tool('shell', 8 * MIN)
    ], { picture: true }),
    prompt('Version 2.0 is next', 20 * MIN, [tool('shell', 21 * MIN)]),
    prompt('```\nTypeError: x\n```', 22 * MIN, [tool('write', 23 * MIN, ['/p/b.js'], {}), tool('other', 24 * MIN, [], { helper: 'agent' })])
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].files, ['/p/src/login.tsx'], 'a write that failed wrote nothing');
  assert.equal(rows[0].prompts, 2);
  assert.equal(rows[0].toolErrors, 1);
  assert.deepEqual(rows[0].did, { picture: true, file: true, pasted: false, talked: true, read: true, ran: true, agent: false, plan: false, skill: false, late: false });
  assert.equal(rows[1].did.pasted, true);
  assert.equal(rows[1].did.agent, true);
  assert.equal(rows[1].did.file, false, 'a version number is not a file');
  // A reply full of tool calls was work of its own, not talk before the next change
  const long = Array.from({ length: 30 }, (_, i) => tool('shell', i * MIN));
  assert.equal(changesOf([prompt('Look into it', 0, long), prompt('Go', 40 * MIN, [tool('write', 41 * MIN, ['/p/c.js'])])])[0].prompts, 1);
  assert.equal(promptsWithCommandsOnly([prompt('Look into it', 0, long), prompt('Go', 40 * MIN, [tool('write', 41 * MIN, ['/p/c.js'])]), prompt('Why?', 50 * MIN)]), 1);
});

test('a real difference is found, and nothing is found where there is none', () => {
  const real = work({ pictureHelps: 0.3 });
  const found = workResults(real.flows, real.options);
  assert.deepEqual(found.findings.map((f) => f.id), ['picture/rewritten']);
  const f = found.findings[0];
  assert.ok(f.with.value < f.without.value);
  assert.ok(f.examples.with.length > 0 && f.examples.without.length > 0);
  assert.equal(findingText(f).title, 'With a picture in the prompt: files written again less often');
  assert.deepEqual(workResults(real.flows, real.options), found, 'the same work gives the same result');

  let falseFindings = 0;
  for (let seed = 10; seed < 30; seed++) {
    const none = work({ seed });
    falseFindings += workResults(none.flows, none.options).findings.length;
  }
  assert.ok(falseFindings <= 2, `${falseFindings} findings in 20 sets of work without any difference`);
});

test('a hard project does not look like a way of working', () => {
  // Pictures are used most in the project where files are written again most
  const w = work({ sessions: 90, pictureShare: (p) => [0.15, 0.4, 0.8][p], rate: (p) => [0.1, 0.4, 0.75][p] });
  const r = workResults(w.flows, w.options);
  assert.equal(r.comparisons.find((c) => c.id === 'picture/rewritten').state, 'no-clear-difference');
  assert.ok(r.findings.every((f) => f.group === 'project'), 'only the projects differ');
});

test('too few changes and changes too young to tell say so', () => {
  const few = work({ sessions: 2, pictureHelps: 0.4 });
  const r = workResults(few.flows, few.options);
  assert.equal(r.findings.length, 0);
  assert.ok(r.comparisons.length > 0 && r.comparisons.every((c) => c.state === 'not-enough' && c.with.value === null));
  assert.equal(r.totals.commandsOnly, 2);

  const row = (at, files) => ({ startedAt: at, endedAt: at, files, prompts: 1, words: 1, toolCalls: 1, toolErrors: 0, activeMs: 0, outputTokens: 0, model: null, did: {}, display: { firstPrompt: '' } });
  const flow = (changes) => [{ sessionId: 's', workspaceId: 'p', project: null, changes }];
  const old = NOW - 30 * DAY;
  // Written again by the next change, too late to count, and by a change of today
  const t = workResults(flow([row(old, ['/a', '/b']), row(old + DAY, ['/a']), row(old + DAY + REWRITE_WINDOW_MS + 1, ['/a']), row(NOW - DAY, ['/c'])]), { now: NOW }).totals;
  assert.equal(t.changes, 4);
  assert.equal(t.tooRecent, 1);
  assert.equal(t.files, 4);
  assert.equal(t.rewritten, 0.25);
  assert.equal(workResults([], { now: NOW }).totals.changes, 0);
});

test('comparisons: strata, chance and many at once', () => {
  const entries = (n, side, value, stratum) => Array.from({ length: n }, (_, i) => ({ side, value, stratum, time: i }));
  // One side only in each project: nothing to set against each other
  assert.equal(compareSides([...entries(50, true, 0, 'a'), ...entries(50, false, 1, 'b')]).enough, false);
  assert.equal(compareSides([...entries(MIN_SIDE - 1, true, 0, 'a'), ...entries(50, false, 1, 'a')]).enough, false);
  const clear = compareSides([...entries(30, true, 0, 'a'), ...entries(30, false, 1, 'a')]);
  assert.equal(clear.difference, -1);
  assert.equal(clear.steady, true);
  assert.ok(clear.chance < 0.001);
  assert.deepEqual([...stillStand([0.001, 0.04, 0.9], 0.05)], [0]);
  assert.equal(stillStand([0.2, 0.5]).size, 0);
});

test('from a transcript: a picture is seen as there, never read, and the rows kept hold no text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-results-'));
  try {
    const at = (m) => new Date(Date.UTC(2026, 11, 1, 10, m)).toISOString();
    const base = (m) => ({ sessionId: 's1', cwd: dir, timestamp: at(m) });
    const file = path.join(dir, 's1.jsonl');
    const records = [
      { ...base(0), type: 'user', message: { role: 'user', content: [{ type: 'image', source: { data: 'PICTURE_BYTES' } }, { type: 'text', text: 'SECRET_WISH like this' }] } },
      { ...base(1), type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-test', usage: { output_tokens: 42 }, content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: path.join(dir, 'a.js'), content: 'x' } }] } },
      { ...base(2), type: 'user', message: { role: 'user', content: 'Now without one' } },
      { ...base(3), type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Write', input: { file_path: path.join(dir, 'b.js'), content: 'x' } }] } }
    ];
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n'));
    const flow = analyzeSessionFlow(file, { sessionId: 's1' });
    assert.deepEqual(flow.changes.map((c) => c.did.picture), [true, false]);
    assert.equal(flow.changes[0].outputTokens, 42);
    assert.equal(flow.changes[0].model, 'claude-test');
    const kept = JSON.stringify(numbersOnly(flow));
    assert.ok(!kept.includes('SECRET_WISH') && !kept.includes('PICTURE_BYTES'));
    // An app whose records give the text only cannot say whether there was a picture
    const other = analyzeSessionFlow(file, { records: [{ ...records[2] }, records[3]] });
    assert.equal(other.changes[0].did.picture, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('files changed by a command count where the app lists them, and not what Git brought in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-results-'));
  try {
    const at = (m) => new Date(Date.UTC(2026, 11, 1, 10, m)).toISOString();
    const base = (m) => ({ sessionId: 's1', cwd: dir, timestamp: at(m) });
    const f = (n) => path.join(dir, n);
    let n = 0;
    const run = (m, command, files, isError = false) => {
      const id = `t${++n}`;
      return [
        { ...base(m), type: 'user', message: { role: 'user', content: `Prompt ${m}` } },
        { ...base(m + 1), type: 'assistant', message: { id: `m${n}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } },
        { ...base(m + 2), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'SECRET_OUTPUT' }] }, toolUseResult: { stdout: 'SECRET_OUTPUT', ...(files ? { bashEditDiff: { changedFiles: files, changedLines: files.map(() => ({ added: 1, removed: 0 })), files: [{ filePath: files[0], hunks: [{ lines: ['+SECRET_LINE'] }] }] } } : {}) } }
      ];
    };
    const file = f('s1.jsonl');
    const records = [...run(0, 'npm test'), ...run(5, 'sed -i s/SECRET_WORD/b/ a.js', [f('a.js')]), ...run(10, 'git merge other', [f('a.js'), f('b.js')]), ...run(15, 'node fix.js', [f('c.js')], true)];
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n'));
    const flow = analyzeSessionFlow(file, { sessionId: 's1' });
    // The prompt before it is talk that led to the change; the merge is before the next one
    assert.deepEqual(flow.changes.map((c) => [c.files.map((p) => path.basename(p)), c.commandsOnly, c.did.ran]), [[['a.js'], true, null], [['c.js'], true, null]]);
    assert.equal(flow.numbers.commandsOnly, 2, 'the test run and the merge have no change of their own');
    assert.equal(flow.listsChangesFrom, Date.parse(at(7)));
    assert.ok(!/SECRET/.test(JSON.stringify(numbersOnly(flow))));
    const t = workResults([{ ...flow, workspaceId: 'p', project: null }], { now: NOW }).totals;
    assert.deepEqual([t.changes, t.byCommand], [2, 2]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('changes from before the app listed what commands changed are not set against later ones', () => {
  const since = NOW - 60 * DAY;
  // Before it, no file is seen to be written again; after it, every one is: no difference in the work
  const flows = Array.from({ length: 60 }, (_, i) => {
    const at = NOW - 100 * DAY + i * DAY;
    const late = at >= since;
    const row = (k) => ({ startedAt: at + k * 60 * MIN, endedAt: at + k * 60 * MIN + MIN, files: [`/p/${i}.js`], commandsOnly: late, prompts: 1, words: 5, toolCalls: 2, toolErrors: 0, activeMs: MIN, outputTokens: 100, model: late ? 'new' : 'old', did: {}, display: { firstPrompt: '' } });
    return { sessionId: `s${i}`, workspaceId: 'p', project: null, numbers: {}, listsChangesFrom: late ? at : null, changes: late ? [row(0), row(1)] : [row(0)] };
  });
  const r = workResults(flows, { now: NOW });
  assert.equal(r.totals.listedFrom, since);
  assert.ok(r.comparisons.filter((c) => c.id.startsWith('model:')).every((c) => c.state === 'not-enough'), 'the models do not differ, the record does');
  assert.equal(r.findings.length, 0);
});
