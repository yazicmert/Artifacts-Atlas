import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import '../site/download-hold.js';

const SITE = path.join(import.meta.dirname, '..', 'site');
const RELEASES = 'https://github.com/yazicmert/Artifacts-Atlas/releases/latest';
const hold = globalThis.AtlasDownloadHold;
const read = (...parts) => fs.readFileSync(path.join(SITE, ...parts), 'utf8');

function pages(dir = SITE) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return pages(full);
    return entry.name.endsWith('.html') ? [full] : [];
  });
}

const hrefs = (html) => [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((m) => m[1]);

test('the download links are plain links to the release files, so they work without the script', () => {
  const links = hrefs(read('index.html')).filter((href) => href.startsWith(`${RELEASES}/download/`));
  const count = (name) => links.filter((href) => href === `${RELEASES}/download/${name}`).length;
  // Hero and install card, which closes the page
  assert.equal(count('ArtifactAtlas-macOS.dmg'), 2);
  assert.equal(count('ArtifactAtlas-Windows-Setup.exe'), 2);
  assert.ok(count('ArtifactAtlas-macOS.zip') >= 1);
  assert.ok(count('ArtifactAtlas-Windows.zip') >= 1);
  assert.ok(count('SHA256SUMS.txt') >= 1);
});

test('every page with a download loads the step, and its files exist', () => {
  let withDownloads = 0;
  for (const page of pages()) {
    const html = fs.readFileSync(page, 'utf8');
    if (!hrefs(html).some((href) => hold.downloadOf(href))) continue;
    withDownloads += 1;
    for (const [, src] of [...html.matchAll(/(?:src|href)="([^"]*download-hold\.(?:js|css))\?v=\d+"/g)]) {
      assert.ok(fs.existsSync(path.resolve(path.dirname(page), src)), `${src} for ${page}`);
    }
    assert.match(html, /<script src="[^"]*download-hold\.js\?v=\d+" defer[^>]*>/, page);
    assert.match(html, /<link rel="stylesheet" href="[^"]*download-hold\.css\?v=\d+"/, page);
  }
  assert.ok(withDownloads >= 1);
});

test('only the release files are held; checksums, the release page and other links are not', () => {
  assert.equal(hold.downloadOf(`${RELEASES}/download/ArtifactAtlas-macOS.dmg`).name, 'ArtifactAtlas-macOS.dmg');
  assert.ok(hold.downloadOf(`${RELEASES}/download/ArtifactAtlas-Windows.zip`));
  for (const other of [
    `${RELEASES}/download/SHA256SUMS.txt`,
    RELEASES,
    'https://example.com/releases/latest/download/ArtifactAtlas-macOS.dmg',
    `${RELEASES}/download/../../x.exe`,
    '#install',
    undefined
  ]) assert.equal(hold.downloadOf(other), null, String(other));
});

test('a new tab, a middle click and a saved link stay the browser\'s own', () => {
  const click = { button: 0, defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  assert.equal(hold.isPlainClick(click), true);
  assert.equal(hold.isPlainClick({ ...click, button: 1 }), false);
  for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey', 'defaultPrevented']) {
    assert.equal(hold.isPlainClick({ ...click, [key]: true }), false, key);
  }
});

test('a hold fills with time, starts over when let go, and is ended only by what began it', () => {
  const one = hold.createHold(1000);
  assert.equal(one.progress(5), 0);
  assert.equal(one.press('pointer', 100), true);
  assert.equal(one.progress(100), 0);
  assert.equal(one.progress(600), 0.5);
  // A second finger or a key neither restarts nor ends it
  assert.equal(one.press('key:Enter', 700), false);
  assert.equal(one.release('key:Enter'), false);
  assert.equal(one.progress(850), 0.75);
  assert.equal(one.release('pointer'), true);
  assert.equal(one.isDown(), false);
  assert.equal(one.progress(5000), 0);
  assert.equal(one.release('pointer'), false);
  // Time held before does not count
  one.press('key: ', 6000);
  assert.equal(one.progress(6999) < 1, true);
  assert.equal(one.progress(7000), 1);
  assert.equal(one.progress(9000), 1);
  assert.ok(hold.HOLD_MS >= 1500 && hold.HOLD_MS <= 2000);
});

test('the other way takes two presses, however far apart, but not two at once', () => {
  const two = hold.createTwoPresses();
  assert.equal(two.press(1000), 1);
  assert.equal(two.press(1001), 1);
  assert.equal(two.press(1200), 2);
  two.reset();
  assert.equal(two.press(2000), 1);
  assert.equal(two.press(600000), 2);
});

test('only simple signs of a program count, and an ordinary press is never one', () => {
  assert.equal(hold.looksAutomated({ webdriver: false }, { isTrusted: true }), false);
  assert.equal(hold.looksAutomated({}, { isTrusted: true }), false);
  assert.equal(hold.looksAutomated({}), false);
  assert.equal(hold.looksAutomated({ webdriver: true }, { isTrusted: true }), true);
  assert.equal(hold.looksAutomated({ webdriver: false }, { isTrusted: false }), true);
});

test('the step sends nothing, keeps only what the privacy page says and promises nothing it cannot do', () => {
  const script = read('download-hold.js');
  assert.doesNotMatch(script, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|document\.cookie|userAgent|canvas/i);
  assert.equal((script.match(/sessionStorage\.setItem/g) || []).length, 2);
  const addresses = [...(script + read('download-hold.css')).matchAll(/https?:\/\/[^\s'"]+/g)].map((m) => m[0]);
  assert.deepEqual(addresses, [RELEASES]);
  assert.doesNotMatch(script, /getAttribute\('data-(?!view)/, 'where a visitor is sent is never read from the page');
  assert.match(read('legal', 'privacy', 'index.html'), /press-and-hold step[^.]*session storage[^.]*name of the file you chose/);
  assert.doesNotMatch(read('install', 'install.js'), /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|setItem|document\.cookie|userAgent|navigator|https?:/i);
  const shown = script.slice(script.indexOf('var MARKUP'), script.indexOf('var ui = null'));
  assert.doesNotMatch(shown, /\b(verified|secure|safe|protected|bot|human)\b/i);
});

test('the install page starts what a download button asked for, once, and only a release file', () => {
  const kept = {};
  globalThis.sessionStorage = { getItem: (k) => kept[k] ?? null, removeItem: (k) => { delete kept[k]; } };
  try {
    const key = read('download-hold.js').match(/STARTING = '([^']+)'/)[1];
    assert.equal(hold.takeStarting(), null);
    kept[key] = 'ArtifactAtlas-macOS.dmg';
    assert.deepEqual(hold.takeStarting(), { name: 'ArtifactAtlas-macOS.dmg', href: `${RELEASES}/download/ArtifactAtlas-macOS.dmg` });
    assert.equal(hold.takeStarting(), null, 'a reload does not download it again');
    for (const other of ['https://example.com/a.dmg', '../../x.exe', 'SHA256SUMS.txt']) {
      kept[key] = other;
      assert.equal(hold.takeStarting(), null, other);
    }
  } finally { delete globalThis.sessionStorage; }
});

test('every file the site offers has its steps on the install page, and works without the script', () => {
  const page = read('install', 'index.html');
  const ways = [...page.matchAll(/<section class="in-way[^"]*" id="([\w-]+)" data-file="([^"]+)">([\s\S]*?)<\/section>/g)];
  const offered = new Set(hrefs(read('index.html')).map((href) => hold.downloadOf(href)?.name).filter(Boolean));
  assert.deepEqual(ways.map((w) => w[2]).sort(), [...offered].sort());
  for (const [, id, file, html] of ways) {
    assert.equal((html.match(/<li class="in-step">/g) || []).length, 3, id);
    assert.ok(hrefs(html).includes(`${RELEASES}/download/${file}`), id);
  }
  const ids = new Set(ways.map((w) => w[1]));
  for (const href of hrefs(page).filter((h) => h.startsWith('#'))) assert.ok(ids.has(href.slice(1)), href);
  const css = read('install', 'install.css');
  assert.match(css, /\.js \.in-way:not\(\.is-on\) \{ display: none; \}/);
  assert.match(read('index.html'), /<script src="download-hold\.js\?v=\d+" defer data-to-install>/);
});
