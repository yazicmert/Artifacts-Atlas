import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sizeRows } from '../src/ui/public/sizes-list.js';

const html = fs.readFileSync(new URL('../src/ui/public/index.html', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../src/ui/public/app.js', import.meta.url), 'utf8');

/** The tools of each view: the ids of the controls in its part of the toolbar. */
function tools() {
  const bar = html.slice(html.indexOf('class="explorer-toolbar"'), html.indexOf('class="explorer-split-pane"'));
  return Object.fromEntries([...bar.matchAll(/<div class="view-tools[^"]*" data-for="(\w+)"[^>]*>([^]*?)\n        <\/div>/g)].map(([, view, body]) => [view, [...body.matchAll(/<(?:input|select|button)[^>]*? id="([\w-]+)"/g)].map((m) => m[1])]));
}

test('every view has tools of its own, and none has those of another', () => {
  const all = tools();
  const views = [...app.matchAll(/addEventListener\('click', \(\) => switchTab\('(\w+)'\)\)/g)].map((m) => m[1]);
  assert.deepEqual(Object.keys(all).sort(), [...new Set(views)].sort());
  for (const [view, ids] of Object.entries(all)) assert.ok(ids.length, view);
  // The map's marks, selection and camera mean nothing elsewhere
  const map = ['graph-search-input', 'filter-risk', 'filter-confidence', 'select-low-risk-btn', 'toggle-focus-mode-btn', 'reset-camera-btn'];
  assert.deepEqual(all.graph, map);
  const ids = Object.values(all).flat();
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.equal(html.split(`id="${id}"`).length, 2, `${id} is there once`);
});

test('the list of sizes is narrowed by name and put in order', () => {
  const cells = [
    { label: 'Görünüm düzeltmesi', bytes: 10, artifactCount: 9 },
    { label: 'cache 10', bytes: 300, artifactCount: 1 },
    { label: 'Cache 2', bytes: 200, artifactCount: 4 }
  ];
  const labels = (options) => sizeRows(cells, options).map((c) => c.label);
  assert.deepEqual(labels(), ['cache 10', 'Cache 2', 'Görünüm düzeltmesi']);
  assert.deepEqual(labels({ order: 'files' }), ['Görünüm düzeltmesi', 'Cache 2', 'cache 10']);
  assert.deepEqual(labels({ order: 'name', query: 'cache' }), ['Cache 2', 'cache 10']);
  assert.deepEqual(labels({ query: 'gorunum duzelt' }), ['Görünüm düzeltmesi']);
  assert.deepEqual(labels({ query: 'nothing' }), []);
});
