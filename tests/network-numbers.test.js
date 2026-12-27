import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { networkFigures } from '../src/ui/public/network/figures.js';
import { projectStory } from '../src/ui/public/network/stories.js';
import { spanText } from '../src/ui/public/network/words.js';

/* The Network view's numbers: counts of what the records say, and nothing they do not. */
const HOUR = 3600000;
const DAY = 24 * HOUR;
const T0 = new Date(2026, 10, 2, 10).getTime();

/** prompts: [hours after T0 | null, text, [[file, hours | null, kind]]] */
function flow(app, id, prompts, extra = {}) {
  const at = (h) => (h === null ? null : T0 + h * HOUR);
  return {
    app: { key: app, name: app },
    sessionId: id,
    project: { name: 'shop', path: '/w/shop' },
    numbers: { startedAt: T0 },
    prompts: prompts.map(([h, text], i) => ({ time: at(h), text, work: i })),
    links: prompts.flatMap(([, , files], turn) => files.map(([p, h, kind = 'changed']) => ({ turn, path: p.startsWith('/') ? p : `/w/shop/${p}`, kind, how: 'tool', time: at(h), lines: 3 }))),
    calls: [],
    ...extra
  };
}
const build = (flows, options) => buildPromptNetwork(flows, options);
const figures = (net) => networkFigures(net, net.meetings.length ? projectStory(net) : null);

test('files prompts came back to: how many prompts, on how many days, by which apps', () => {
  const net = build([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 0], ['page.js', 0], ['read.js', 0, 'read']]], [1, 'two', [['cart.js', 1], ['cart.js', 2]]], [48, 'three', [['cart.js', 48], ['read.js', 48, 'read']]]]),
    flow('Codex', 'b', [[72, 'four', [['cart.js', 72]]]], { unread: true })
  ]);
  const { files } = net.stats;
  assert.deepEqual([files.total, files.again, files.elsewhere], [2, 1, 0], 'a file only looked at is not a changed one');
  assert.equal(files.top.length, 1);
  const [cart] = files.top;
  assert.deepEqual([cart.name, cart.prompts, cart.stretches, cart.apps.map((a) => net.apps[a].name), cart.days], ['cart.js', 3, 1, ['Claude Code', 'Codex'], 3], 'work without its prompts is no prompt');
  assert.equal(net.files[cart.file].name, 'cart.js', 'the row leads to the file');
  assert.deepEqual([cart.from, cart.to], [T0, T0 + 72 * HOUR]);
});

test('how long until a changed file was changed again: all one prompt did to a file is one change', () => {
  const net = build([flow('Claude Code', 'a', [
    [0, 'one', [['a.js', 0], ['a.js', 1], ['b.js', 0], ['c.js', 0]]],
    [3, 'two', [['a.js', 3]]],
    [75, 'three', [['a.js', 75], ['b.js', 75]]],
    [400, 'four', [['a.js', 400]]]
  ])]);
  const { again } = net.stats;
  assert.deepEqual([again.waits, again.hour, again.day, again.week, again.later], [4, 0, 1, 2, 1]);
  assert.equal(again.typicalMs, null, 'four waits are too few for a typical one');
  assert.deepEqual(again.longest.map((l) => [l.name, l.ms / HOUR]), [['a.js', 325], ['b.js', 75]], 'each file once');
});

test('a change without a time takes its file out of the waits, and says so', () => {
  const net = build([
    flow('Claude Code', 'a', [[0, 'one', [['a.js', 0], ['b.js', 0]]], [5, 'two', [['a.js', 5], ['b.js', 5]]]]),
    flow('Cursor', 'c', [[null, 'three', [['a.js', null]]]])
  ]);
  const { again, files } = net.stats;
  assert.deepEqual([again.waits, again.untimed, again.day], [1, 1, 1], 'only the other file has a known wait');
  const a = files.top.find((f) => f.name === 'a.js');
  assert.deepEqual([a.prompts, a.days, a.from, a.to], [3, null, null, null], 'the count holds, the dates would leave one out');
});

test('two apps at work at once are no negative wait', () => {
  const net = build([
    flow('Claude Code', 'a', [[0, 'one', [['a.js', 0], ['a.js', 4]]]]),
    flow('Codex', 'b', [[1, 'two', [['a.js', 2]]]])
  ]);
  assert.deepEqual([net.stats.again.waits, net.stats.again.hour], [1, 1]);
});

test('a file whose other changes are not looked up is left out, but still a file the prompt changed', () => {
  const net = build([flow('Claude Code', 'a', [[0, 'one', [['a.js', 0], ['/other/x.js', 0]]], [1, 'two', [['a.js', 1], ['/other/x.js', 1]]]])], { isHere: (p) => p.startsWith('/w/shop/') });
  const { files, again, reach } = net.stats;
  assert.deepEqual([files.total, files.again, files.elsewhere, files.top.map((f) => f.name)], [1, 1, 1, ['a.js']]);
  assert.equal(again.waits, 1);
  assert.deepEqual([reach.prompts, reach.few, reach.widest[0].files, reach.widest[0].folders], [2, 2, 2, 2]);
});

test('how many files a prompt changed: only prompts, only changes', () => {
  const many = Array.from({ length: 7 }, (_, i) => [`src/${i}.js`, 5]);
  const net = build([
    flow('Claude Code', 'a', [[0, 'one', [['a.js', 0]]], [1, 'two', [['a.js', 1], ['b.js', 1]]], [5, 'wide', many], [6, 'looked', [['a.js', 6, 'read']]]]),
    flow('Codex', 'b', [[9, 'hidden', [['a.js', 9], ['b.js', 9], ['c.js', 9]]]], { unread: true })
  ]);
  const { reach } = net.stats;
  assert.deepEqual([reach.prompts, reach.one, reach.few, reach.many, reach.typical], [3, 1, 1, 1, 2]);
  assert.deepEqual(reach.widest.map((w) => [net.prompts[w.prompt].text, w.files, w.folders]), [['wide', 7, 1], ['two', 2, 1]]);
});

test('the numbers count prompts too early to be drawn; a row leads only to what is shown', () => {
  const net = build([flow('Claude Code', 'a', [[0, 'old', [['old.js', 0], ['x.js', 0], ['y.js', 0]]], [1, 'old too', [['old.js', 1]]], [2, 'new', [['new.js', 2]]]])], { maxPrompts: 1 });
  assert.equal(net.prompts.length, 1);
  assert.deepEqual([net.stats.files.top[0].name, net.stats.files.top[0].file], ['old.js', null]);
  assert.deepEqual([net.stats.reach.prompts, net.stats.reach.widest], [3, []]);
});

test('passes between apps are those of the story, by who took over from whom', () => {
  const net = build([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 0], ['page.js', 0]]], [50, 'late', [['cart.js', 50]]]]),
    flow('Codex', 'b', [[3, 'two', [['cart.js', 3], ['page.js', 10]]]])
  ]);
  const story = projectStory(net);
  assert.deepEqual(story.handovers.map((h) => [net.apps[h.from].name, net.apps[h.to].name, h.count, h.soonest / HOUR, h.latest / HOUR]), [['Claude Code', 'Codex', 2, 3, 10], ['Codex', 'Claude Code', 1, 47, 47]]);
  assert.equal(story.passes, story.files.reduce((n, f) => n + f.passes, 0), 'the files add up to it');
  assert.equal(figures(net).find((f) => f.key === 'apps').value, '3 times');
});

test('the figures in words, and none where there is little to say', () => {
  const net = build([flow('Claude Code', 'a', [[0, 'one', [['a.js', 0], ['b.js', 0]]], [1, 'two', [['a.js', 1]]]])]);
  assert.deepEqual(figures(net).map((f) => `${f.value} ${f.label}`), [
    '1 of 2 files were changed by more than one prompt',
    '1.5 files changed by a typical prompt that changed any'
  ]);
  assert.deepEqual(figures(build([flow('Claude Code', 'a', [[0, 'one', [['a.js', 0]]]])])), [], 'one prompt has no numbers');
  const often = build([flow('Claude Code', 'a', Array.from({ length: 25 }, (_, i) => [i * 2, `p${i}`, [['a.js', i * 2]]]))]);
  assert.equal(`${figures(often)[1].value} ${figures(often)[1].label}`, '2 hours typically between one change of a file and the next');
  assert.deepEqual([0, 60000, 3 * HOUR, 2 * DAY].map(spanText), ['under a minute', '1 minute', '3 hours', '2 days']);
});
