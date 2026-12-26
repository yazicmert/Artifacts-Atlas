import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkFigures } from '../src/ui/public/network/figures.js';
import { sceneNote, storyNote } from '../src/ui/public/network/notes.js';
import { fileStory, projectStory } from '../src/ui/public/network/stories.js';
import { laterText } from '../src/ui/public/network/words.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.join(here, '..', 'site');
const folder = path.join(site, 'network');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const html = read(folder, 'index.html');
const home = read(site, 'index.html');
const net = JSON.parse(read(here, 'site-network-example.json'));
const words = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').trim();
const scenesOf = (text) => [...text.matchAll(/<li class="rv-scene"([^>]*)>([\s\S]*?)(?=<li class="rv-scene"|<\/ol>)/g)].map((m) => ({ took: m[1].match(/data-took="([^"]*)"/)?.[1] || '', app: Number(m[1].match(/data-app="(\d)"/)[1]), text: words(m[2]), html: m[2] }));
const base = (i) => net.files[i].name.split('/').at(-1);

/** What the page (or the home page, its first stretches) must say of each stretch of work. */
function checkStory(shown, scenes) {
  assert.equal(shown.length, scenes.length);
  scenes.forEach((scene, i) => {
    const at = shown[i];
    assert.equal(at.app, scene.app);
    assert.equal(at.took, scene.took.map((t) => `${t.scene}:${t.files.length}`).join(' '));
    assert.ok(at.text.startsWith(net.apps[scene.app].name), at.text);
    for (const t of scene.took) {
      assert.ok(at.text.includes(`from ${net.apps[t.app].name}`), at.text);
      for (const f of t.files) assert.ok(at.text.includes(base(f)), at.text);
    }
    if (scene.took.length === 1 && scene.took[0].files.length === 1) assert.ok(at.text.includes(laterText(scene.gap)), at.text);
    for (const e of scene.entries) assert.ok(at.text.includes(net.prompts[e.prompt].text), at.text);
    assert.ok(at.text.endsWith(sceneNote(net, scene)), `${at.text}\n${sceneNote(net, scene)}`);
  });
}

test('the story on the Network page is what the app says of the same project', () => {
  const story = projectStory(net);
  checkStory(scenesOf(html.slice(html.indexOf('id="story"'), html.indexOf('id="one-file"'))), story.scenes);
  checkStory(scenesOf(home.slice(home.indexOf('id="network"'), home.indexOf('</figure>', home.indexOf('id="network"')))), story.scenes.slice(0, 3));
  assert.ok(words(html).includes(`${story.count} files here were changed by more than one app. Files passed between them ${story.passes} times, ${base(story.files[0].file)} the most, ${story.files[0].passes} times.`));
});

test('the numbers on the page are the app\'s own for the same project', () => {
  const shown = [...html.matchAll(/<div data-figure="(\w+)">\s*<dt>([\s\S]*?)<\/dt>/g)].map((m) => [m[1], words(m[2])]);
  assert.deepEqual(shown, networkFigures(net, projectStory(net)).map((f) => [f.key, `${f.value} ${f.label}`]));
});

test('the story of each file on the page is what the app says of it', () => {
  const { files } = projectStory(net);
  const parts = html.slice(html.indexOf('id="one-file"'), html.indexOf('id="one-prompt"')).split('<div class="nf-story ').slice(1);
  assert.equal(parts.length, files.length);
  files.forEach(({ file }, i) => {
    const { chapters, undated } = fileStory(net, file);
    assert.equal(undated.length, 0);
    assert.ok(words(parts[i]).includes(base(file)));
    for (const app of new Set(chapters.map((c) => c.app))) {
      const n = chapters.flatMap((c) => c.entries).filter((e) => e.app === app && e.link).length;
      assert.ok(parts[i].includes(`${net.apps[app].name} changed it ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}`), `${base(file)}: ${net.apps[app].name} ${n}`);
    }
    const shown = scenesOf(parts[i]);
    assert.deepEqual(shown.map((s) => s.app), chapters.map((c) => c.app));
    chapters.forEach((c, k) => {
      const lines = [...shown[k].html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => words(m[1]));
      assert.equal(lines.length, c.entries.length);
      c.entries.forEach((e, n) => assert.ok(lines[n].startsWith(net.prompts[e.prompt].text) && lines[n].endsWith(storyNote(net, e)), lines[n]));
    });
  });
});

test('the Network page is linked from every page, and its links and files exist', () => {
  for (const page of fs.readdirSync(site, { recursive: true }).map(String).filter((f) => path.basename(f) === 'index.html' && f !== path.join('network', 'index.html'))) {
    const links = [...read(site, page).matchAll(/href="([^"#?]*network\/)"/g)].map((m) => path.resolve(site, path.dirname(page), m[1]));
    assert.ok(links.includes(folder), `${page} does not link to the Network page`);
  }
  const styles = read(folder, 'network.css') + read(folder, 'river.css');
  const all = [...html.matchAll(/\s(?:href|src|srcset)="([^"]+)"/g), ...html.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]).filter((a) => !/^https?:/.test(a));
  assert.ok(all.length > 30);
  for (const address of all) {
    const [file, anchor] = address.replace(/\?[^#]*/, '').split('#');
    let target = path.join(folder, file || 'index.html');
    assert.ok(fs.existsSync(target), `${address} does not exist`);
    if (fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
    if (anchor) assert.ok(read(target).includes(`id="${anchor}"`), `${address}: no such place on the page`);
  }
  assert.ok(fs.existsSync(path.join(folder, 'og.png')));
  for (const [, tag] of html.matchAll(/(<(?:script|img|source|iframe|link rel="(?:stylesheet|icon|apple-touch-icon)")[^>]*>)/g)) assert.doesNotMatch(tag, /(?:src|href|srcset)="(?:https?:)?\/\//, tag);
  assert.doesNotMatch(styles, /@import|url\(/);
  assert.doesNotMatch(read(folder, 'river.js'), /fetch\(|XMLHttpRequest|sendBeacon|https?:\/\//);
  assert.ok(read(site, 'wrapped', 'index.html').includes('id="network"'), 'older links to the part on the Wrapped page keep working');
});
