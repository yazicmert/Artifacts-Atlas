import test from 'node:test';
import assert from 'node:assert/strict';
import { changedWords, createChangeView, pairedRows, textToCopy } from '../src/ui/public/change-view.js';

/* How the one change the user opened is shown: from its own lines, and nothing more. */
const cut = (text, ranges) => ranges.map(([a, b]) => text.slice(a, b));
const words = (a, b) => {
  const d = changedWords(a, b);
  return d && [cut(a, d.before), cut(b, d.after)];
};

test('only the words that changed are marked', () => {
  assert.deepEqual(words('const total = sum(items);', 'const total = sum(items, tax);'), [[], [', tax']]);
  assert.deepEqual(words('  return price * 2;', '  return price * count;'), [['2'], ['count']]);
  assert.deepEqual(words('Emoji 🙂 stays, ünlü old', 'Emoji 🙂 stays, ünlü new'), [['old'], ['new']]);
  // Words next to each other are one mark
  assert.deepEqual(words('the cart shows the old price here', 'the cart shows a brand new price here'), [['the old'], ['a brand new']]);
});

test('lines with little in common are not one line that changed', () => {
  assert.equal(changedWords('const a = 1;', 'import path from "node:path";'), null);
  assert.equal(changedWords('', 'x'), null);
  assert.equal(changedWords('', ''), null);
});

test('what is marked, taken out of both lines, leaves the same words', () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const parts = ['cart', 'total', '(', ')', ' ', 'tax', '🙂', 'x1'];
  const line = () => Array.from({ length: 6 + rnd(9) }, () => parts[rnd(8)]);
  const edited = (list) => list.flatMap((w) => [[w], [w], [w], [], [parts[rnd(8)]], [w, parts[rnd(8)]]][rnd(6)]);
  const rest = (text, ranges) => { let out = ''; let at = 0; for (const [a, b] of ranges) { assert.ok(a >= at && b > a); out += text.slice(at, a); at = b; } return (out + text.slice(at)).replace(/\s/g, ''); };
  let told = 0;
  for (let k = 0; k < 3000; k += 1) {
    const was = line();
    const [a, b] = [was.join(''), edited(was).join('')];
    const d = changedWords(a, b);
    if (!d) continue;
    told += 1;
    assert.equal(rest(a, d.before), rest(b, d.after), `${a} | ${b}`);
  }
  assert.ok(told > 500);
});

test('side by side, a line stands beside the one it became, and none is lost', () => {
  const hunk = { oldStart: 5, newStart: 5, lines: [' top', '-const a = price * 2;', '-gone for good', '+// a new note first', '+const a = price * count;', ' end', '+last'] };
  const rows = pairedRows(hunk);
  const pair = rows.find((r) => r.words);
  assert.deepEqual([pair.before.text, pair.after.text], ['const a = price * 2;', 'const a = price * count;']);
  assert.deepEqual(rows.flatMap((r) => (r.before ? [r.before.from] : [])), [5, 6, 7, 8]);
  assert.deepEqual(rows.flatMap((r) => (r.after ? [r.after.to] : [])), [5, 6, 7, 8, 9]);
  const long = { oldStart: 1, newStart: 1, lines: [...Array(200).fill('-a b c'), ...Array(150).fill('+a b d')] };
  const many = pairedRows(long);
  assert.equal(many.length, 200);
  assert.ok(many.every((r) => !r.words), 'too much to compare is shown unmarked');
});

test('a copy is what is shown of one side, without marks or numbers', () => {
  const text = { hunks: [{ lines: [' a', '-b', '+c'] }, { lines: ['+  d'] }] };
  assert.equal(textToCopy(text, 'before'), 'a\nb');
  assert.equal(textToCopy(text, 'after'), 'a\nc\n\n  d');
});

/** A place and its status line, as far as the view needs them. */
function viewAt(width, copy) {
  const status = { textContent: '' };
  const place = { innerHTML: '', isConnected: true, querySelector: (sel) => (sel === '[data-copied]' ? status : { focus() {} }) };
  const box = { set innerHTML(v) { this.said = v; }, firstElementChild: place };
  const view = createChangeView({ root: { clientWidth: width, querySelectorAll: () => [place] }, escapeHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'), plural: (n, w) => `${n} ${w}s`, copy });
  const button = (dataset) => ({ dataset, closest: () => place });
  return { view, place, box, status, button };
}
const CHANGE = { at: 1, by: 'tool', text: { before: 'known', cut: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ['-let a = <b>;', '+let a = <i>;'] }] } };

test('the change is drawn escaped, in two columns only where there is room', async () => {
  const wide = viewAt(1000, async () => {});
  wide.view.show(wide.box, { changes: [CHANGE] }, 'cart.ts', String);
  assert.match(wide.place.innerHTML, /&lt;<ins class="net-word">i<\/ins>>/);
  assert.match(wide.place.innerHTML, /aria-pressed="true">One Column/);
  assert.equal(await wide.view.press(wide.button({ sides: 'true' })), true);
  assert.match(wide.place.innerHTML, /net-sides/);
  assert.match(wide.place.innerHTML, /before on the left and after on the right/);
  const narrow = viewAt(400, async () => {});
  narrow.view.show(narrow.box, { changes: [CHANGE] }, 'cart.ts', String);
  await narrow.view.press(narrow.button({ sides: 'true' }));
  assert.doesNotMatch(narrow.place.innerHTML, /net-sides|Side by Side/);
});

test('a copy says what it holds, and a file that can hold keys has nothing to copy', async () => {
  const copied = [];
  const v = viewAt(1000, async (t) => copied.push(t));
  v.view.show(v.box, { changes: [{ ...CHANGE, text: { ...CHANGE.text, cut: 9 } }] }, 'cart.ts', String);
  await v.view.press(v.button({ copy: 'before', copyOf: '0' }));
  assert.deepEqual(copied, ['let a = <b>;']);
  assert.match(v.status.textContent, /as they were before\. Only what is shown here/);
  const refused = viewAt(1000, async () => { throw new Error('no'); });
  refused.view.show(refused.box, { changes: [CHANGE] }, 'cart.ts', String);
  await refused.view.press(refused.button({ copy: 'after', copyOf: '0' }));
  assert.match(refused.status.textContent, /Could not copy/);
  const secret = viewAt(1000, async () => {});
  secret.view.show(secret.box, { withheld: true, changes: [] }, '.env', String);
  assert.match(secret.box.said, /can hold keys or passwords/);
  assert.equal(await secret.view.press(secret.button({ copy: 'after', copyOf: '0' })), false);
});
