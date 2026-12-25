import test from 'node:test';
import assert from 'node:assert/strict';
import { cameOut, project, promptWords, ringAt, rowOf, stayFor, vortexHtml, widthAt } from '../src/ui/public/network-vortex.js';
import { promptReasoning } from '../src/insights/prompt-reasoning.js';

/* The vortex shows the record: a ring for each step, in order, and words only where they were found. */
test('rings go down in order, inside the picture, each narrower than the one before', () => {
  for (const n of [2, 7, 300]) {
    const at = Array.from({ length: n }, (_, k) => ringAt(k, n));
    assert.ok(at.every((u, k) => u > 0 && u < 1 && (!k || (u > at[k - 1] && widthAt(u) < widthAt(at[k - 1])))), String(n));
  }
  assert.ok(ringAt(0, 1) > 0 && ringAt(0, 1) < 1);
  assert.ok(widthAt(1) > 0);
});

test('seen from above: what is near is larger and lower, and what is on its axis stays there', () => {
  const eye = { pitch: 0.44, depth: 1000 };
  const [near, far, middle] = [-100, 100, 0].map((z) => project({ x: 50, y: 0, z }, eye));
  assert.ok(near.size > middle.size && middle.size > far.size);
  assert.ok(near.y > middle.y && middle.y > far.y);
  assert.deepEqual([near.near, far.near], [true, false]);
  assert.equal(project({ x: 0, y: 40, z: 0 }, eye).x, 0);
});

test('a word goes only to the steps it was found in, by a text or by the name of a file', () => {
  const r = promptReasoning({
    text: 'The total is wrong when the total and the tax change',
    notes: [{ order: 1, kind: 'said', text: 'Totals first.', time: 1 }, { order: 3, kind: 'said', text: 'Nothing about it.', time: 3 }],
    calls: [{ order: 2, kind: 'look', read: ['/p/taxRate.js'], changed: [], time: 2 }]
  });
  assert.deepEqual(promptWords(r.prompt, r.rows), [{ text: 'total', steps: [0] }, { text: 'wrong', steps: [] }, { text: 'when', steps: [] }, { text: 'tax', steps: [1] }, { text: 'change', steps: [] }]);
  // Found ones have their place also at the end of a long prompt
  const words = Array.from({ length: 60 }, (_, i) => `word${String.fromCharCode(97 + (i % 26))}${i}`).join(' ');
  const long = promptReasoning({ text: `${words} cart`, notes: [{ order: 1, kind: 'said', text: 'the cart', time: 1 }] });
  const drawn = promptWords(long.prompt, long.rows);
  assert.equal(drawn.length, 22);
  assert.deepEqual(drawn.at(-1), { text: 'cart', steps: [0] });
  assert.deepEqual(promptWords({ text: '', marks: [], words: [] }, []), []);
  // Each part of a joined word is a word: here only the second was found
  const joined = promptReasoning({ text: 'fix cart-total', notes: [{ order: 1, kind: 'said', text: 'the total', time: 1 }] });
  assert.deepEqual(promptWords(joined.prompt, joined.rows), [{ text: 'cart', steps: [] }, { text: 'total', steps: [0] }]);
});

test('what came out by a step, each file once', () => {
  const f = (name, key = null) => ({ name, key });
  const rows = [{ kind: 'drew' }, { kind: 'did', files: [f('a.js', 'k1'), f('b.js')] }, { kind: 'did', files: [f('a.js', 'k2'), f('b.js'), f('a.js', 'k1')] }];
  assert.deepEqual([0, 1, 2].map((k) => cameOut(rows, k).map((x) => x.key || x.name)), [[], ['k1', 'b.js'], ['k1', 'b.js', 'k2']]);
});

test('a step stays as long as there is to read, and many steps do not take forever', () => {
  const row = (n) => ({ notes: [{ text: 'x'.repeat(n) }] });
  assert.ok(stayFor(row(200), 5) > stayFor(row(10), 5));
  assert.ok(stayFor(row(4000), 5) <= 6500);
  assert.ok(stayFor({ kind: 'did' }, 5) >= 1500);
  assert.ok(300 * stayFor(row(0), 300) < 120000);
  assert.match(vortexHtml(7), /max="7"/);
  // One step has nothing to play
  assert.match(vortexHtml(1), /<span hidden><button[^>]*data-flow="play"/);
  // More words around a wide ring than around a narrow one
  assert.ok(rowOf(200) > rowOf(80) && rowOf(10) === 4);
});
