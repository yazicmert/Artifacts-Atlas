import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const folder = path.join(site, 'wrapped');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const html = read(folder, 'index.html');
const css = read(folder, 'wrapped.css');
const js = read(folder, 'wrapped.js');

/** Every address the page names: links, scripts, styles, pictures and the masks in style attributes. */
const addresses = [...html.matchAll(/\s(?:href|src|srcset)="([^"]+)"/g), ...html.matchAll(/url\(([^)]+)\)/g), ...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);

test('every local link and file of the Wrapped page exists', () => {
  const local = addresses.filter((a) => !/^https?:/.test(a));
  assert.ok(local.length > 30);
  for (const address of local) {
    const [file, anchor] = address.replace(/\?[^#]*/, '').split('#');
    let target = file ? path.join(folder, file) : path.join(folder, 'index.html');
    assert.ok(fs.existsSync(target), `${address} does not exist`);
    if (fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
    if (anchor) assert.ok(read(target).includes(`id="${anchor}"`), `${address}: no such place on the page`);
  }
});

test('the Wrapped page loads nothing from outside', () => {
  const loaded = [...html.matchAll(/<(?:script|img|source|iframe|link rel="(?:stylesheet|icon|apple-touch-icon|preload)")[^>]*>/g)].map((m) => m[0]);
  assert.ok(loaded.length > 5);
  for (const tag of loaded) assert.doesNotMatch(tag, /(?:src|href|srcset)="(?:https?:)?\/\//, tag);
  assert.doesNotMatch(css, /@import|url\(\s*["']?(?:https?:)?\/\//);
  assert.doesNotMatch(js, /fetch\(|XMLHttpRequest|sendBeacon|https?:\/\//);
});

test('the page says who it is and is linked from every other page', () => {
  const address = 'https://yazicmert.github.io/Artifacts-Atlas/wrapped/';
  assert.ok(html.includes(`<link rel="canonical" href="${address}"`));
  assert.ok(html.includes(`<meta property="og:url" content="${address}"`));
  assert.ok(html.includes(`${address}og.png`) && fs.existsSync(path.join(folder, 'og.png')));
  const pages = fs.readdirSync(site, { recursive: true }).map(String).filter((f) => f.endsWith('index.html') && f !== path.join('wrapped', 'index.html'));
  assert.ok(pages.length > 5);
  for (const page of pages) {
    const links = [...read(site, page).matchAll(/href="([^"#?]*wrapped\/)"/g)].map((m) => path.resolve(site, path.dirname(page), m[1]));
    assert.ok(links.includes(folder), `${page} does not link to the Wrapped page`);
  }
  assert.ok(read(site, 'index.html').includes('id="wrapped"'), 'older links to the section on the home page keep working');
});

test('the example has a story for every week and project, and the page starts with the whole of it', () => {
  const window = {};
  vm.runInNewContext(read(folder, 'example.js'), { window });
  const { projects, weeks, views } = window.WRAPPED_EXAMPLE;
  for (const p of projects) {
    assert.ok(views[p.name], p.name);
    assert.equal(weeks.reduce((sum, w) => sum + (w.by[p.slot] || 0), 0), p.sessions);
  }
  for (const w of weeks) {
    assert.equal(views[w.label]?.n[0], String(w.total), w.label);
    for (const p of projects) assert.equal(Boolean(views[`${w.label}|${p.name}`]), Boolean(w.by[p.slot]), `${w.label} ${p.name}`);
  }
  assert.ok(html.includes(views.all.s.overall));
  for (const n of views.all.n) assert.ok(html.includes(`>${n}</dd>`), n);
});

test('the sitemap names every page, and the walkthrough shows only real applications', () => {
  const base = 'https://yazicmert.github.io/Artifacts-Atlas/';
  const pages = fs.readdirSync(site, { recursive: true }).map(String).filter((f) => path.basename(f) === 'index.html');
  const expected = pages.map((f) => base + f.split(path.sep).slice(0, -1).map((d) => `${d}/`).join(''));
  assert.deepEqual([...read(site, 'sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).sort(), expected.sort());
  assert.doesNotMatch(read(site, 'demo.js'), /NebulaSketch/, 'an application made up for the sample; the owner had it removed');
});
