import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_PLACES } from '../src/classification/known-places.js';
import { FOLDERS, GUIDES, llmsFull, pageText, placesOf, withFolders } from '../scripts/site-text.js';
import { windowCode } from './window-code.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, 'site', f), 'utf8').replace(/\r\n/g, '\n');
const HINT = 'run: node scripts/site-text.js';

test('the guides name every place the app knows in a folder, by the rule the app itself finds there', () => {
  for (const name of Object.keys(FOLDERS)) {
    const places = placesOf(name);
    for (const { id, rel, rule } of places) assert.equal(rule?.id, id, rel);
    const known = ALL_PLACES.map((r) => r.id).filter((id) => id.startsWith(`${name}-`) && !ELSEWHERE.has(id));
    assert.deepEqual(known.filter((id) => !FOLDERS[name].places[id]), [], `${name}: add the place to scripts/site-text.js`);
  }
});

// Places of the same apps that are not in ~/.claude or ~/.codex
const ELSEWHERE = new Set(['claude-program', 'claude-cowork-session', 'claude-vm', 'claude-app-program', 'claude-app-extensions']);

test('the folder lists of the guides say what the app says', () => {
  for (const guide of GUIDES) assert.equal(read(guide), withFolders(read(guide)), `${guide}: ${HINT}`);
});

test('llms-full.txt is the text of the pages as they are now', () => {
  assert.ok(read('llms-full.txt') === llmsFull(read), HINT);
  assert.doesNotMatch(read('llms-full.txt').replace(/`[^`]*`/g, ''), /<\/?(div|span|p|a|i|svg|strong)\b|&(amp|lt|gt|quot);/);
});

test('llms.txt names only pages of the site and files of the repository that exist', () => {
  const text = read('llms.txt');
  const base = read('index.html').match(/<link rel="canonical" href="([^"]+)"/)[1];
  const links = [...text.matchAll(/\]\((https:[^)]+)\)/g)].map((m) => m[1]);
  assert.ok(links.length > 10);
  for (const url of links) {
    const raw = 'https://raw.githubusercontent.com/yazicmert/Artifacts-Atlas/main/';
    const file = url.startsWith(raw) ? url.slice(raw.length) : path.join('site', url.slice(base.length), url.endsWith('/') ? 'index.html' : '');
    assert.ok(url.startsWith(raw) || url.startsWith(base), url);
    assert.ok(fs.existsSync(path.join(root, file)), url);
  }
});

test('names that stand beside each other on a page are told apart in the text', () => {
  const page = '<main><p><span>Changed</span><code>a.ts</code><code>b.ts</code></p><p><span class="tag req">Needed</span><span class="tag">In the app</span></p></main>';
  assert.equal(pageText(page, 'https://example.com/'), 'Changed `a.ts` `b.ts`\n\nNeeded, In the app');
});

test('a guide quotes the words the app shows', () => {
  const guide = read('guides/reading-a-scan/index.html');
  const app = [windowCode(), ...['network-continue.js', 'network/latest.js'].map((f) => fs.readFileSync(path.join(root, 'src/ui/public', f), 'utf8'))].join('\n');
  for (const words of ['Its output', 'Created elsewhere', 'Kept by the app for it', 'Left Unfinished', 'ended with an error, and no later run without one is recorded']) {
    assert.ok(guide.includes(words), words);
    assert.ok(app.includes(words), `${words}: the app says it differently now`);
  }
});
