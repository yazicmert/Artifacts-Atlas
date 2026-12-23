import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayTitle, endedInError, latestNotes, latestWork } from '../src/ui/public/network-latest.js';

const NOW = new Date(2026, 5, 10, 12).getTime();
const at = (day, hour) => new Date(2026, 5, day, hour).getTime();
const run = (kind, failed) => ({ kind, calls: 1, failed: failed ? 1 : 0, files: [] });
const prompt = (time, { parts = [], timed = true, files = [{ file: 0, changed: true }], ...more } = {}) => ({ time, timed, files, path: { parts }, ...more });

test('the newest prompt comes first, by day, and those without a time last, said so', () => {
  const net = { prompts: [prompt(at(8, 9)), prompt(at(9, 9), { timed: false }), prompt(at(9, 23)), prompt(at(10, 1)), prompt(at(10, 11))] };
  const { days, total, more } = latestWork(net, { now: NOW });
  assert.deepEqual(days, [{ title: 'Today', prompts: [4, 3] }, { title: 'Yesterday', prompts: [2] }, { title: 'Monday 8 June', prompts: [0] }, { title: 'When is not recorded', prompts: [1] }]);
  assert.deepEqual([total, more], [5, 0]);
  assert.deepEqual(latestWork(net, { rows: 2, now: NOW }).more, 3);
  assert.match(dayTitle(new Date(2025, 5, 8).getTime(), NOW), /2025/);
});

test('a run is told by how the last one ended, and never called passed', () => {
  const fixed = prompt(at(10, 9), { parts: [run('test', true), run('change'), run('test', false)] });
  const broken = prompt(at(10, 10), { parts: [run('test', false), run('test', true), run('build', false)], interrupted: true });
  const silent = prompt(at(10, 11));
  assert.deepEqual(latestNotes(fixed), ['Tests ended with an error, a later run did not']);
  assert.deepEqual(latestNotes(broken), ['Tests ended with an error', 'You stopped it']);
  assert.deepEqual(latestNotes(silent), []);
  assert.deepEqual([fixed, broken, silent].map(endedInError), [false, true, false]);
  const only = latestWork({ prompts: [fixed, broken, silent] }, { failedOnly: true, now: NOW });
  assert.deepEqual([only.days[0].prompts, only.total, only.failed], [[1], 1, 1]);
});

test('a prompt without any file is not listed, a try that failed is', () => {
  const net = { prompts: [prompt(at(10, 9), { files: [] }), prompt(at(10, 10), { files: [], tried: [{ file: 0, n: 1 }] })] };
  assert.deepEqual(latestWork(net, { now: NOW }).days, [{ title: 'Today', prompts: [1] }]);
});
