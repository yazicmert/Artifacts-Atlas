import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChangePanel, placeText, sideFor } from '../src/ui/public/change-panel.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const file = (name) => ({ name, key: `k-${name}`, changedBy: 2 });
const net = { apps: [{ name: 'Claude Code' }, { name: 'Codex' }], prompts: [0, 1, 2].map((turn) => ({ sessionId: 's', turn })), files: [file('cart.ts'), file('b.ts')] };
const step = (prompt, more = {}) => ({ prompt, app: 0, at: prompt, why: null, link: {}, ...more });
const target = (f, prompt, more) => ({ net, file: f, step: step(prompt, more) });

function panelOf({ rest = 15, leave = 25 } = {}) {
  const asked = [];
  const drawn = [];
  const box = { innerHTML: '' };
  const shown = [];
  const root = { innerHTML: '', closest: () => null, querySelector: (sel) => (sel === '.net-preview-change' ? box : null) };
  const panel = createChangePanel({
    root, rest, leave, escapeHtml: String,
    onShown: (now, how) => shown.push(now ? (how.kept ? 'kept' : 'over') : 'closed'),
    loadChange: async (a) => { asked.push(a.turn); return { withheld: false, changes: [{ at: 1 }, { at: 9 }] }; },
    changeView: { show: (el, got) => drawn.push(got.changes.length) },
    words: { head: (i) => `HEAD ${i}`, promptRow: (p) => `PROMPT ${p}`, note: () => '', range: String, clock: String, name: String, appName: (of, s) => of.apps[s.app].name }
  });
  return { panel, root, asked, drawn, shown };
}

test('passing over files reads nothing; the one the pointer rests on is read once', async () => {
  const { panel, asked, drawn, root } = panelOf();
  for (const p of [0, 1, 2]) panel.point(target(0, p));
  panel.point(null);
  await wait(40);
  assert.deepEqual(asked, []);
  panel.point(target(0, 1));
  await wait(40);
  assert.match(root.innerHTML, /HEAD 0[^]*PROMPT 1/);
  panel.point(target(0, 1));
  await wait(40);
  assert.deepEqual([asked, drawn], [[1], [2]]);
});

test('it is there while the pointer is on the file or on it, and goes when the pointer left', async () => {
  const { panel, root, shown } = panelOf();
  assert.equal(root.innerHTML, '', 'nothing is drawn before a file is looked at');
  panel.point(target(0, 1));
  await wait(30);
  // On the way to it, over nothing, and then on it
  panel.point(null);
  await wait(10);
  panel.stay();
  await wait(50);
  assert.deepEqual(shown, ['over']);
  // From one file to the next it does not go in between
  panel.point(null);
  panel.point(target(1, 2));
  await wait(50);
  assert.deepEqual(shown, ['over', 'over']);
  panel.point(null);
  panel.point(null);
  await wait(50);
  assert.deepEqual([shown, panel.shown(), root.innerHTML], [['over', 'over', 'closed'], null, '']);
});

test('a change that was clicked stays, and the pointer changes nothing, until it is closed', async () => {
  const { panel, asked, shown } = panelOf();
  panel.show(target(0, 0), { keep: true });
  panel.point(target(0, 2));
  await wait(30);
  panel.point(null);
  await wait(50);
  assert.deepEqual([asked, shown, panel.kept()], [[0], ['kept'], true]);
  panel.clear();
  panel.point(target(0, 2));
  await wait(30);
  // Kept as it is: it is not read a second time
  panel.keep();
  panel.point(null);
  await wait(50);
  assert.deepEqual([asked, shown], [[0, 2], ['kept', 'closed', 'over', 'kept']]);
});

test('it opens at the side that leaves the file in sight', () => {
  const pane = { left: 0, right: 1000 };
  assert.equal(sideFor({ left: 40, right: 120 }, pane, 380), 'right');
  assert.equal(sideFor({ left: 700, right: 780 }, pane, 380), 'left');
  // Where both would cover it, the one that covers less
  assert.equal(sideFor({ left: 300, right: 640 }, pane, 380), 'right');
});

test('what cannot be shown is said and not read, and leaving takes the lines away', async () => {
  const { panel, asked, root } = panelOf();
  panel.show(target(0, 1, { app: 1, why: 'not-allowed' }));
  assert.match(root.innerHTML, /What Codex changed here is not shown/);
  panel.show(target(0, 2));
  panel.clear();
  await wait(20);
  assert.deepEqual([asked, panel.shown()], [[], null]);
  assert.doesNotMatch(root.innerHTML, /HEAD/);
});

test('a part of a prompt shows only the changes made in it', async () => {
  const { panel, drawn } = panelOf();
  panel.show(target(0, 0, { at: 0, until: 5 }));
  await wait(20);
  assert.deepEqual(drawn, [1]);
});

test('the place of a step says only what is recorded', () => {
  const range = (list) => `lines ${list.map((r) => r.join('–')).join(' and ')}`;
  assert.equal(placeText({ spans: [[4, 9]], cuts: [], length: 1200 }, range), "Lines 4–9 of 1,200 were this prompt's after this step.");
  assert.match(placeText({ spans: [[4, 9]], cuts: [], length: null }, range), /How long the file was is not recorded/);
  assert.match(placeText({ spans: [], cuts: [7], length: 90 }, range), /It only took lines out, at lines 7–7 of 90/);
});
