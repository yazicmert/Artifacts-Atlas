import test from 'node:test';
import assert from 'node:assert/strict';
import { changesWithin, createFileHistory, createStepReader, historyFiles, historySteps, placeOfStep } from '../src/ui/public/file-history.js';
import { fileStory } from '../src/ui/public/prompt-network.js';

/* The Network view's File History: a file change by change, one change read at a time. */
const prompt = (app, time, files, more = {}) => ({ sessionId: `s${app}`, turn: 0, app, time, timed: time !== null, unread: false, text: 'Ask', files, tried: [], path: { parts: [] }, ...more });
const change = (file, at, more = {}) => ({ file, changed: 1, read: 0, lines: 1, likely: false, subagent: false, at, ...more });
const file = (name, changedBy, more = {}) => ({ name, changedBy, readBy: 0, apps: [0], key: `k-${name}`, ...more });
const netOf = (prompts, files, apps = ['Claude Code', 'Codex']) => ({ apps: apps.map((name) => ({ name, unread: 0 })), prompts, files, steps: [], meetings: [] });
const stepsOf = (net, f = 0) => historySteps(net, f, fileStory(net, f));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the files are those that were changed, the most often changed first', () => {
  assert.deepEqual(historyFiles(netOf([], [file('b', 2), file('read', 0), file('c', 9), file('a', 2)])), [2, 3, 0]);
});

test('steps run from the first change to the last, a failed try in its place and without lines', () => {
  const net = netOf([prompt(0, 10, [change(0, 11)]), prompt(0, 20, [], { tried: [{ file: 0, n: 1 }] }), prompt(1, 30, [change(0, 31)])], [file('cart.ts', 2)]);
  const { steps, missing } = stepsOf(net);
  assert.deepEqual(steps.map((s) => [s.prompt, s.why]), [[0, null], [1, 'tried'], [2, null]]);
  assert.equal(missing, 0);
});

test('a prompt told in parts keeps its parts, and each shows only its own changes', () => {
  const net = netOf([prompt(0, 10, [change(0, 11, { turns: [[11, 12], [31, 33]] })]), prompt(1, 20, [change(0, 21)])], [file('cart.ts', 2, { apps: [0, 1] })]);
  const { steps } = stepsOf(net);
  assert.deepEqual(steps.map((s) => [s.prompt, s.at, s.until]), [[0, 11, 12], [1, 21, undefined], [0, 31, 33]]);
  const all = [{ at: 11 }, { at: 12 }, { at: 31 }, { at: null }];
  assert.deepEqual(changesWithin(all, 11, 12).map((c) => c.at), [11, 12, null]);
  assert.deepEqual(changesWithin(all, 31, 33).map((c) => c.at), [31, null]);
  assert.equal(changesWithin(all, null).length, 4);
});

test('with several apps, a change without a time has no place and stands at the end', () => {
  const net = netOf([prompt(1, null, [change(0, null)]), prompt(0, 10, [change(0, 11)]), prompt(1, 20, [change(0, 21)])], [file('cart.ts', 3)]);
  assert.deepEqual(stepsOf(net).steps.map((s) => [s.prompt, s.undated]), [[1, false], [2, false], [0, true]]);
});

test('an app whose prompts are not allowed, and a file without a key, have no lines to ask for', () => {
  const net = netOf([prompt(1, 10, [change(0, 11)], { unread: true, text: null }), prompt(0, 20, [change(0, 21)])], [file('cart.ts', 5)]);
  const { steps, missing } = stepsOf(net);
  assert.deepEqual(steps.map((s) => s.why), ['not-allowed', null]);
  assert.equal(missing, 3, 'prompts beyond those the network shows are told, not left out silently');
  net.files[0].key = undefined;
  assert.deepEqual(stepsOf(net).steps.map((s) => s.why), ['not-allowed', 'no-record']);
});

test('only the step the user stays on is read, once, and a late answer of a step left is dropped', async () => {
  const asked = [];
  const shown = [];
  let release;
  const reader = createStepReader((a) => { asked.push(a); return a === 'slow' ? new Promise((r) => (release = r)) : a; }, { wait: 5 });
  for (const step of [1, 2, 3]) reader.open(step, (got) => shown.push(got));
  await wait(30);
  assert.deepEqual([asked, shown], [[3], [3]]);
  reader.open('slow', (got) => shown.push(got));
  await wait(30);
  reader.leave();
  release('slow');
  await wait(5);
  assert.deepEqual([asked, shown], [[3, 'slow'], [3]]);
  const failing = createStepReader(() => { return Promise.reject(new Error('x')); }, { wait: 1 });
  failing.open(1, (got) => shown.push(got));
  await wait(20);
  assert.equal(shown.at(-1), null);
});

test('drawing the view reads nothing; opening a step asks for that one change', async () => {
  const asked = [];
  const boxes = new Map();
  const box = (sel) => boxes.get(sel) || boxes.set(sel, { innerHTML: '' }).get(sel);
  const words = { day: String, said: (p) => p.text, fileRow: () => '', promptRow: () => 'ROW', appMark: () => '', head: () => 'HEAD', note: () => '', range: String, changes: (el, got) => { el.innerHTML = `LINES ${got.changes.length}`; } };
  const history = createFileHistory({
    root: { querySelector: (sel) => (['.net-history', '.net-where'].includes(sel) ? null : box(sel)) },
    loadChange: async (a) => { asked.push(a); return { withheld: false, changes: [{ at: 21 }, { at: 99 }] }; },
    escapeHtml: String, plural: (n, w) => `${n} ${w}`, words
  });
  const net = netOf([prompt(0, 10, [change(0, 11)]), prompt(0, 20, [change(0, 21)], { turn: 7 }), prompt(1, 30, [change(0, 31)], { unread: true })], [file('cart.ts', 3)]);
  const html = history.html(net, 0, fileStory(net, 0), 0);
  assert.match(html, /Show Change/);
  assert.match(html, /What you or another program changed in between is not in them/);
  await wait(200);
  assert.deepEqual(asked, []);
  history.go(1);
  history.go(1);
  await wait(200);
  assert.deepEqual(asked, [{ sessionId: 's0', turn: 7, file: 'k-cart.ts' }]);
  assert.equal(box('.net-history-change').innerHTML, 'LINES 2');
  history.go(2);
  await wait(200);
  assert.equal(asked.length, 1, 'an app whose prompts are not allowed is not asked');
  assert.match(box('.net-history-detail').innerHTML, /What Codex changed here is not shown/);
  history.go(3);
  assert.equal(history.at(), 2);
});

test('where a step was comes from its own moment, and is not said when it is not recorded', () => {
  const moments = [
    { prompt: 0, at: 11, length: 100, spans: [[1, 100]], cuts: [] },
    { prompt: 1, at: 21, length: 120, spans: [[40, 59]], cuts: [] },
    { prompt: 0, at: 31, length: null, spans: [[7, 9]], cuts: [] }
  ];
  const net = netOf([prompt(0, 10, [change(0, 11, { turns: [[11, 12], [31, 33]] })]), prompt(1, 20, [change(0, 21)]), prompt(1, 40, [change(0, 41)]), prompt(1, 50, [], { tried: [{ file: 0, n: 1 }] })], [file('cart.ts', 3, { apps: [0, 1], moments })]);
  const { steps } = stepsOf(net);
  const places = steps.map((s) => placeOfStep(net, 0, s));
  assert.deepEqual(places.map((p) => p && [p.spans, p.length, p.longest]), [[[[1, 100]], 100, 120], [[[40, 59]], 120, 120], [[[7, 9]], null, 120], null, null]);
  delete net.files[0].moments;
  assert.equal(placeOfStep(net, 0, steps[0]), null);
});
