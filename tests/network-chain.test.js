import test from 'node:test';
import assert from 'node:assert/strict';
import { lineChain, lineOrigins } from '../src/insights/line-origins.js';
import { placeNumbers, workNumbers } from '../src/insights/network-numbers.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { afterNote, beforeNote, chainEnd, laterPrompts, promptChain } from '../src/ui/public/network-chain.js';
import { figuresHtml, networkFigures } from '../src/ui/public/network/figures.js';
import { rangeText } from '../src/ui/public/network/words.js';

/*
 * The chain of a prompt: whose lines it changed, and who changed its lines since, from line
 * numbers and marks only. A prompt is never said to have changed another's lines when it did not.
 */
const place = (oldStart, marks, newStart = oldStart, context = 0) => ({ hunks: [{ oldStart, oldLines: marks.replace(/\+/g, '').length, newStart, newLines: marks.replace(/-/g, '').length, marks }], context });
const pair = (l) => `${l.from}>${l.to}:${l.own}/${l.lines}`;

test('a made-up history with a known answer: who took out whose lines', () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) >> 8) % n;
  let told = 0;
  for (let round = 0; round < 300; round++) {
    const size = 5 + rnd(30);
    let file = Array.from({ length: size }, () => ({ by: 0, ids: [0] }));
    const changes = [{ id: 0, place: { whole: size } }];
    const truth = new Map();
    for (let k = 1; k < 9; k++) {
      // Some prompts change a file more than once
      const id = 1 + rnd(6);
      const from = rnd(file.length);
      const del = Math.min(rnd(4), file.length - from);
      const add = rnd(4);
      if (!del && !add) continue;
      const gone = file.slice(from, from + del);
      for (const g of gone) for (const x of g.ids) {
        if (x === id) continue;
        const t = truth.get(`${x}>${id}`) || truth.set(`${x}>${id}`, { own: 0, lines: 0 }).get(`${x}>${id}`);
        t.lines += 1;
        if (g.by === x) t.own += 1;
      }
      const ids = [...new Set([...gone.flatMap((g) => g.ids), id])];
      file.splice(from, del, ...Array.from({ length: add }, () => ({ by: id, ids })));
      changes.push({ id, place: place(from + (del ? 1 : 0), '-'.repeat(del) + '+'.repeat(add), from + (add ? 1 : 0)) });
      if (!file.length) break;
    }
    const { links, places, by } = lineChain(changes);
    assert.deepEqual(new Map(links.map((l) => [`${l.from}>${l.to}`, { own: l.own, lines: l.lines }])), truth, `round ${round}`);
    for (const p of places) for (let i = p.from; i <= p.to; i++) assert.deepEqual([...file[i - 1].ids].sort(), [...p.ids].sort(), `round ${round}, line ${i}`);
    assert.equal(places.reduce((n, p) => n + p.to - p.from + 1, 0), file.filter((l) => l.ids.length > 1).length);
    assert.ok([...by.values()].every((b) => b.placed && !b.unplaced && !b.unsure && b.lost === null));
    assert.deepEqual(lineOrigins(changes).runs.flatMap((r) => Array(r.n).fill(r.id)), file.map((l) => l.by));
    told += links.length;
  }
  assert.ok(told > 500);
});

test('the chain goes on through what stood in the place of a line, and stops where nothing is known', () => {
  const start = { id: 'a', place: { whole: 10 } };
  const { links, places } = lineChain([start, { id: 'b', place: place(4, '--+++') }, { id: 'c', place: place(5, '-+') }, { id: 'd', place: place(9, '-+') }]);
  // c changed what b had put in a's place: a's chain has it, as nothing of a's own
  assert.deepEqual(links.map(pair), ['a>b:2/2', 'a>c:0/1', 'b>c:1/1', 'a>d:1/1']);
  // d's place is another one; the lines b and c left at one spot are told by who changed them
  assert.deepEqual(places, [{ from: 4, to: 4, ids: ['a', 'b'] }, { from: 5, to: 5, ids: ['a', 'b', 'c'] }, { from: 6, to: 6, ids: ['a', 'b'] }, { from: 9, to: 9, ids: ['a', 'd'] }]);

  // A change without its lines: nobody is said to have changed a's lines, and a's are lost
  const lost = lineChain([start, { id: 'b', place: null }, { id: 'c', place: place(2, '-+') }]);
  assert.deepEqual(lost.links, []);
  assert.deepEqual(lost.by.get('a'), { placed: true, unplaced: false, unsure: false, lost: 'b' });
  assert.deepEqual(lost.by.get('b'), { placed: false, unplaced: true, unsure: false, lost: null });
  // c took out a line whose prompt is not known
  assert.equal(lost.by.get('c').unsure, true);
  assert.deepEqual(lost.places, []);
  // The same where a change cannot have been made to the file as it was known
  const other = lineChain([start, { id: 'c', place: place(40, '-+') }]);
  assert.deepEqual([other.links, other.by.get('a').lost, other.by.get('c').unsure], [[], 'c', true]);
  // Changing its own lines again is no other prompt's
  assert.deepEqual(lineChain([start, { id: 'a', place: place(1, '-+') }]), { links: [], by: new Map([['a', { placed: true, unplaced: false, unsure: false, lost: null }]]), places: [] });
});

const T0 = Date.UTC(2026, 10, 1, 10);
const HOUR = 3600000;
/** Prompts as a session's reader gives them: [hour, text, work, [[file, place], …], extra]. */
const flowOf = (rows, extra = {}) => ({
  sessionId: 's1', project: { name: 'shop', path: '/shop' }, app: { key: 'own', name: 'Claude Code' }, numbers: {},
  prompts: rows.map(([h, text, work, , more]) => ({ time: T0 + h * HOUR, text, work, ...more })),
  links: rows.flatMap(([h, , , files], turn) => files.map(([file, at]) => ({ turn, path: `/shop/${file}`, kind: 'changed', how: 'tool', time: T0 + h * HOUR + 1000, lines: 3, change: { at: T0 + h * HOUR + 1000, place: at, call: `${turn}${file}` } }))),
  calls: rows.flatMap(([, , , , more], turn) => (more?.test === undefined ? [] : [{ turn, kind: 'command', labels: ['test'], changed: [], read: [], failed: more.test, time: null }])),
  ...extra
});

const story = () => flowOf([
  [0, 'Build the cart', 0, [['cart.js', { whole: 20 }], ['old.js', { whole: 5 }], ['note.md', { whole: 3 }]]],
  [1, 'Fix the total', 0, [['cart.js', place(5, '---+++')]], { correction: true, test: true }],
  [2, 'Still wrong', 0, [['cart.js', place(6, '-+')]], { correction: true, test: false }],
  [30, 'Add a coupon', 1, [['cart.js', place(15, '--+')], ['old.js', null]]]
]);

test('a prompt that is looked for shows its files and who changed its lines since', () => {
  const net = buildPromptNetwork([story()]);
  const name = (c) => net.files[c.file].name;
  const first = promptChain(net, 0);
  assert.deepEqual(first.map((c) => [name(c), c.after.map((a) => [a.prompt, a.own, a.lines])]), [['cart.js', [[1, 3, 3], [2, 0, 1], [3, 2, 2]]], ['old.js', []], ['note.md', []]]);
  assert.deepEqual(first.map((c) => c.lost), [false, true, false]);
  assert.equal(laterPrompts(net, 0), 3);
  const second = promptChain(net, 1)[0];
  assert.deepEqual([second.before, second.after], [[{ prompt: 0, own: 3, lines: 3 }], [{ prompt: 2, own: 1, lines: 1 }]]);
  // Whose change has no lines says so, and stands last
  assert.deepEqual(promptChain(net, 3).map((c) => [name(c), c.state]), [['cart.js', 'placed'], ['old.js', 'unplaced']]);

  assert.equal(beforeNote(second.before[0]), 'this prompt changed 3 lines of it');
  assert.deepEqual(first[0].after.map(afterNote), ['changed 3 of these lines', 'changed what stood in their place', 'changed 2 of these lines']);
  assert.equal(afterNote({ own: 1, lines: 4 }), 'changed 1 of these lines, and what stood in the place of others');
  assert.equal(chainEnd(net, second, [[5, 5], [7, 7]], rangeText), 'After the last recorded change, lines 5 and 7 were still as it left them.');
  assert.equal(chainEnd(net, second, [[5, 5]], rangeText), 'After the last recorded change, line 5 was still as it left it.');
  assert.equal(chainEnd(net, second, null, rangeText), 'None of its lines were left as it wrote them.');
  assert.match(chainEnd(net, first[1], null, rangeText), /^From there its lines cannot be followed/);
  assert.equal(chainEnd(net, first[2], null, rangeText), '');
});

test('a prompt that is not listed is counted in the chain, and a file others may change has none', () => {
  const later = buildPromptNetwork([story()], { from: T0 + HOUR / 2 });
  const [c] = promptChain(later, 0);
  assert.deepEqual([c.before, c.elsewhere], [[], 1]);
  assert.match(chainEnd(later, c, null, rangeText), /1 more prompt that changed these lines is not listed here\.$/);
  const away = buildPromptNetwork([story()], { isHere: () => false });
  assert.ok(away.files.every((f) => !f.chain));
  assert.ok(promptChain(away, 0).every((x) => x.state === 'unknown' && !x.after.length));
  assert.equal(away.stats.places.total, 0);
});

test('how many prompts changed one place, and how many a piece of work had', () => {
  const net = buildPromptNetwork([story()]);
  const { top, ...places } = net.stats.places;
  assert.deepEqual(places, { total: 4, two: 3, three: 1, more: 0, files: 1, unplaced: 1 });
  assert.deepEqual([top[0].name, top[0].from, top[0].to, top[0].prompts], ['cart.js', 6, 6, 3]);
  const { longest, ...work } = net.stats.work;
  assert.deepEqual(work, { total: 2, one: 1, few: 1, more: 0 });
  // The last run of the whole work is told as it ended; the numbers call nothing good or bad
  assert.deepEqual(longest, [{ prompt: 0, prompts: 3, corrections: 2, ms: 2 * HOUR, run: { kind: 'test', failed: false } }]);
  const said = (n) => networkFigures(n, null).filter((f) => ['places', 'work'].includes(f.key)).map((f) => `${f.value} ${f.label}`);
  // Two pieces of work are too few for a figure
  assert.deepEqual(said(net), ['4 places in files were changed by more than one prompt']);
  assert.deepEqual(said(buildPromptNetwork([flowOf(Array.from({ length: 6 }, (_, i) => [i * 20, `p${i}`, Math.max(1, i), [[`f${i}.js`, { whole: 2 }]]]))])), ['4 of 5 pieces of work that changed files had one prompt']);

  // Work whose prompts are not shown can be several prompts: neither is counted
  const unread = { ...flowOf([[40, 'x', 0, [['cart.js', place(6, '-+')]]]]), sessionId: 's2', unread: true, app: { key: 'codex', name: 'Codex' } };
  const two = buildPromptNetwork([story(), unread]);
  assert.equal(two.stats.work.total, 2);
  assert.equal(two.stats.places.three, 0);
  assert.equal(two.stats.places.two, 3);
  assert.deepEqual(workNumbers([]), { total: 0, one: 0, few: 0, more: 0, longest: [] });
  assert.equal(placeNumbers(new Map(), [], new Map()).total, 0);
});

test('every number opens with its details', () => {
  const net = buildPromptNetwork([story()]);
  const { files, again, reach, work } = net.stats;
  // As if there were enough of everything for each number to be shown
  Object.assign(work, { total: 9 });
  const view = { net, story: null, allTop: false, escapeHtml: (text) => String(text), plural: (n, word) => `${n} ${word}${n === 1 ? '' : 's'}` };
  const keys = networkFigures(net, null).map((f) => f.key);
  assert.ok(keys.includes('places') && files.again && again.waits && reach.prompts, keys.join());
  for (const key of keys) assert.match(figuresHtml({ ...view, figure: key }), /insight-quiet/, key);
  assert.match(figuresHtml({ ...view, figure: 'places' }), /A place is lines that were replaced by others at the same spot/);
});
