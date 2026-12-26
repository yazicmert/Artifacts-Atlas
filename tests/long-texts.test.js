import test from 'node:test';
import assert from 'node:assert/strict';
import { contentWords } from '../src/insights/prompt-flow.js';
import { changesOf } from '../src/insights/work-results.js';
import { plainPowerShell, shellCommandRuns, shellOutputPaths } from '../src/provenance/shell-outputs.js';

/*
 * A prompt can hold anything pasted: a key, a picture as text, a log of empty lines. A pattern
 * that looks through such a run again from every place in it held Wrapped and Network for minutes.
 */
const RUNS = { letters: 'a', slashes: '/', backslashes: '\\', endings: 'a.', path: 'ab-_/~', lines: '\n', spaces: ' ' };
const PASTED = Object.entries(RUNS).map(([name, part]) => [name, `x${part.repeat(Math.ceil(50000 / part.length))}y`]);

const quick = (name, work) => {
  const started = performance.now();
  work();
  const ms = performance.now() - started;
  assert.ok(ms < 3000, `${name}: ${Math.round(ms)} ms`);
};

test('A prompt with a long pasted text is read at once', () => {
  for (const [name, text] of PASTED) {
    quick(`words, ${name}`, () => contentWords(text));
    quick(`changes, ${name}`, () => changesOf([{ text, time: 1, tools: [{ kind: 'write', isError: false, targets: ['/p/a.js'], time: 2 }] }]));
    quick(`PowerShell, ${name}`, () => plainPowerShell(text));
  }
});

test('The words, file names and PowerShell commands read are the same as before', () => {
  const names = (text) => [...contentWords(text).values()];
  assert.deepEqual(names('see ~/work/app/src/a.b.tsx-old, notes.md. and x.y/z.test.js'), ['a.b.tsx', 'notes.md', 'z.test.js', 'old', 'notes']);
  assert.equal(plainPowerShell('Get-Content a\\b.md;\n  gc c.md | type d.md; mygc e'), 'cat a/b.md;\n  cat c.md | cat d.md; mygc e');
});

test('A command with a very long list or chain in it is read at once, and costs no other its place', () => {
  const read = {
    'a list of names': () => assert.equal(shellOutputPaths(`mkdir -- ${'a '.repeat(150000)}`, '/w/p').length, 1),
    'a bundle of letters': () => assert.equal(shellOutputPaths(`mkdir -${'p'.repeat(150000)} a`, '/w/p').length, 1),
    'a path of slashes': () => assert.deepEqual(shellOutputPaths(`${'/'.repeat(100000)}a b`, '/w/p'), []),
    'a runner that runs a runner': () => assert.deepEqual(shellCommandRuns(`${'npx '.repeat(20000)}jest`).kinds, [])
  };
  for (const [name, work] of Object.entries(read)) quick(name, work);
  assert.deepEqual(shellCommandRuns('uv run python -m pytest').kinds, ['test'], 'what people write is still read');
});
