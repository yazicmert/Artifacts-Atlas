import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChangePanel, placeText } from '../src/ui/public/change-panel.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const file = (name) => ({ name, key: `k-${name}`, changedBy: 2 });
const net = { apps: [{ name: 'Claude Code' }, { name: 'Codex' }], prompts: [0, 1, 2].map((turn) => ({ sessionId: 's', turn })), files: [file('cart.ts'), file('b.ts')] };
const step = (prompt, more = {}) => ({ prompt, app: 0, at: prompt, why: null, link: {}, ...more });
const target = (f, prompt, more) => ({ net, file: f, step: step(prompt, more) });

function panelOf({ rest = 15 } = {}) {
  const asked = [];
  const drawn = [];
  const box = { innerHTML: '' };
  const attributes = {};
  const root = { innerHTML: '', closest: () => null, querySelector: (sel) => (sel === '.net-preview-change' ? box : sel === '[data-keep]' ? { setAttribute: (k, v) => (attributes[k] = v) } : null) };
  const panel = createChangePanel({
    root, rest, escapeHtml: String,
    loadChange: async (a) => { asked.push(a.turn); return { withheld: false, changes: [{ at: 1 }, { at: 9 }] }; },
    changeView: { show: (el, got) => drawn.push(got.changes.length) },
    words: { head: (i) => `HEAD ${i}`, promptRow: (p) => `PROMPT ${p}`, note: () => '', range: String, clock: String, name: String, appName: (of, s) => of.apps[s.app].name }
  });
  return { panel, root, asked, drawn, attributes };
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

test('a change kept open stays under the pointer until it is let go', async () => {
  const { panel, asked, attributes } = panelOf();
  panel.show(target(0, 0), { keep: true });
  panel.point(target(0, 2));
  await wait(40);
  assert.deepEqual(asked, [0]);
  panel.keep();
  assert.equal(attributes['aria-pressed'], 'false');
  panel.point(target(0, 2));
  await wait(40);
  assert.deepEqual(asked, [0, 2]);
});

test('what cannot be shown is said and not read, and leaving takes the lines away', async () => {
  const { panel, asked, root } = panelOf();
  panel.show(target(0, 1, { app: 1, why: 'not-allowed' }));
  assert.match(root.innerHTML, /What Codex changed here is not shown/);
  panel.show({ net, file: 1, step: { prompt: null, why: 'none' } });
  assert.match(root.innerHTML, /No prompt here changed this file/);
  assert.doesNotMatch(root.innerHTML, /PROMPT|File History/);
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
