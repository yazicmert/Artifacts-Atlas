// What holds for every page of the project site: it can be printed, read after a jump and without
// scripts, and it names the app's places as the app does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const read = (...parts) => fs.readFileSync(path.join(site, ...parts), 'utf8');
const found = (ending) => fs.readdirSync(site, { recursive: true }).filter((f) => f.endsWith(ending));
const pages = found('index.html');

test('on paper nothing waits to be scrolled to, and the colors are the light ones', () => {
  const css = read('style.css');
  const print = css.slice(css.indexOf('@media print'));
  assert.match(print, /\.motion \.reveal,[^}]*\{\s*opacity: 1;\s*transform: none;/);
  for (const file of found('.css')) assert.doesNotMatch(read(file), /@media \(prefers-color-scheme: dark\)/, `${file}: dark colors would be printed`);
});

test('a block shows once enough of it is there, or the window begins inside it', () => {
  let seen;
  const listeners = {};
  const none = { forEach() {} };
  const context = {
    window: { matchMedia: () => ({ matches: false }), IntersectionObserver: true, addEventListener: (type, fn) => { listeners[type] = fn; } },
    document: { documentElement: { classList: { add() {} } }, querySelectorAll: () => none },
    IntersectionObserver: class { constructor(fn, options) { seen = fn; context.options = options; } observe() {} unobserve() {} }
  };
  vm.runInNewContext(read('motion.js'), context);
  const shown = (was, isIntersecting, top, height, visible) => {
    const classes = new Set(was ? ['in'] : []);
    const classList = { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) };
    seen([{ target: { classList, querySelector: () => null, querySelectorAll: () => none }, isIntersecting, intersectionRatio: visible / height, intersectionRect: { height: visible }, boundingClientRect: { top } }]);
    return classes.has('in');
  };
  assert.equal(shown(false, true, 800, 100, 10), false, 'only its first lines, at the lower edge');
  assert.equal(shown(false, true, 780, 100, 20), true, 'enough of it');
  assert.equal(shown(false, true, -94, 100, 6), true, 'its last lines, at the upper edge after a jump');
  assert.equal(shown(false, true, 100, 3000, 300), true, 'a block much taller than the window');
  assert.equal(shown(true, true, 790, 100, 5), true, 'it does not leave while a part of it is there');
  assert.equal(shown(true, false, 900, 100, 0), true, 'what was read stays when the page is scrolled back');
  assert.equal(shown(true, false, -400, 100, 0), true, 'passed');
  assert.ok(context.options.threshold.includes(0));
  assert.equal(typeof listeners.beforeprint, 'function');
});

/** The Feedback page's script on a made-up form: what is ticked, and what the browser put in the text. */
function feedback({ ticked = [], text = '' } = {}) {
  const on = {};
  const element = (value = '') => ({ value, checked: false, textContent: '', focus() {}, addEventListener(type, fn) { this[type] = fn; } });
  const elements = { 'fb-text': element(text), 'fb-said': element(), 'fb-stopped': element(), 'fb-expected': element(), 'fb-publish': element(), 'fb-again': element(), 'fb-send': element(), 'fb-copy': element() };
  const form = element();
  form.querySelectorAll = (selector) => ticked.filter(([name]) => selector.includes(`"${name}"`)).map(([, value]) => ({ value }));
  elements['fb-form'] = form;
  const window = { addEventListener: (type, fn) => { on[type] = fn; } };
  vm.runInNewContext(read('feedback', 'feedback.js'), { window, navigator: {}, document: { documentElement: { classList: { add() {} } }, getElementById: (id) => elements[id] } });
  return { text: elements['fb-text'], ticked, on, choose: () => form.input({ target: {} }), again: () => elements['fb-again'].click() };
}

test('what a visitor wrote stays theirs when they come back to the page', () => {
  // The browser puts the text back after the script ran, or before it
  const after = feedback();
  after.text.value = 'My own words';
  after.on.pageshow();
  after.choose();
  assert.equal(after.text.value, 'My own words');
  const before = feedback({ text: 'My own words' });
  before.choose();
  assert.equal(before.text.value, 'My own words');
  before.again();
  assert.match(before.text.value, /^Hello,/);
  // Ticks that came back are in the text, and later ones still change it
  const ticks = feedback();
  ticks.ticked.push(['tools', 'Codex']);
  ticks.on.pageshow();
  assert.match(ticks.text.value, /AI tools I use: Codex/);
  ticks.ticked.push(['tools', 'Cursor']);
  ticks.choose();
  assert.match(ticks.text.value, /AI tools I use: Codex, Cursor/);
  assert.match(read('teams', 'teams.js'), /addEventListener\('pageshow', start\)/);
});

test('the pages name the places of the app as it has them', () => {
  for (const page of pages) {
    const html = read(page);
    // Help and Permissions are in Settings, not in the bar at the top of the window
    assert.doesNotMatch(html, /<strong>Help<\/strong>|top bar/, page);
  }
});

test('every page has the same short header, which works without scripts', () => {
  const links = (html) => {
    const nav = html.match(/<nav class="topnav"[\s\S]*?<\/nav>/)[0];
    return { bar: nav.replace(/<details[\s\S]*?<\/details>/, ''), menu: nav.match(/<details class="nav-more">\s*<summary>[\s\S]*?<\/details>/)[0] };
  };
  const names = (part) => [...part.matchAll(/<a [^>]*>(?:<strong>)?([^<]+)/g)].map((m) => m[1]);
  for (const page of pages) {
    const { bar, menu } = links(read(page));
    assert.deepEqual(names(bar), ['Guides', 'GitHub', 'Download'], page);
    assert.deepEqual(names(menu), ['Insights', 'Wrapped', 'Network', 'AI inside VS Code', 'In your chat', 'Supported apps', 'Permissions', 'For teams', 'Guides', 'GitHub'], page);
    for (const [, href] of (bar + menu).matchAll(/href="([^"]+)"/g)) {
      if (href.startsWith('https://')) continue;
      const [folder, anchor] = href.split('#');
      const target = path.join(path.dirname(page), folder, 'index.html');
      assert.ok(fs.existsSync(path.join(site, target)), `${page}: ${href}`);
      if (anchor) assert.ok(read(target).includes(`id="${anchor}"`), `${page}: ${href}`);
    }
  }
});

test('older links into the home page keep working', () => {
  const html = read('index.html');
  for (const id of ['how-links-are-known', 'risk', 'guarantees', 'insights', 'wrapped', 'network', 'editor-ai', 'in-your-chat', 'supported', 'numbers', 'leftovers', 'install']) {
    assert.equal(html.split(`id="${id}"`).length, 2, id);
  }
});

test('the story leaves no empty space without scripts', () => {
  assert.match(read('index.html'), /<noscript><style>\.story, \.needs-script \{ display: none; \}<\/style><\/noscript>\s*<\/head>/);
});

test('every page asks for the same version of a shared file', () => {
  const versions = {};
  for (const page of pages) {
    for (const [, file, version] of read(page).matchAll(/([\w./-]+\.(?:js|css))\?v=(\d+)/g)) {
      const name = path.posix.join(path.dirname(page).split(path.sep).join('/'), file);
      (versions[name] = versions[name] || new Set()).add(version);
    }
  }
  // A style or script no page asks for any more was lost by accident
  for (const file of [...found('.css'), ...found('.js')]) {
    const name = file.split(path.sep).join('/');
    assert.ok(versions[name], `${name} is on no page`);
  }
  for (const page of ['feedback', 'network', 'teams', 'wrapped']) assert.match(read(page, 'index.html'), /wrapped\.css\?v=/, page);
  for (const [name, all] of Object.entries(versions)) assert.equal(all.size, 1, `${name}: ${[...all]}`);
});

test('an address that is not there leads back into the site, from whatever folder it was in', () => {
  const html = read('404.html');
  assert.match(html, /<meta name="robots" content="noindex" \/>/);
  const links = [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  for (const link of links) {
    assert.match(link, /^(\/|#|https:|mailto:)/, 'GitHub Pages shows this page at the address that was asked for');
    if (!link.startsWith('/')) continue;
    const file = link.split(/[?#]/)[0].slice(1);
    assert.ok(fs.existsSync(path.join(site, file, file && !file.endsWith('/') ? '' : 'index.html')), link);
  }
  assert.equal(html.match(/<header|<div class="topbar">[\s\S]*?<\/details>/)[0].replace(/="\//g, '="../../'), read('legal', 'terms', 'index.html').match(/<header|<div class="topbar">[\s\S]*?<\/details>/)[0], 'the same menu as every page');
});

test('the Features menu is marked for its own pages, not for a link it holds only on a phone', () => {
  const css = read('style.css');
  const wide = css.slice(0, css.indexOf('@media (max-width: 640px)', css.indexOf('.nav-narrow {')));
  assert.match(wide, /\.nav-more:has\(a:not\(\.nav-narrow\)\[aria-current="page"\]\) > summary/);
  assert.doesNotMatch(wide, /\.nav-more:has\(\[aria-current="page"\]\)/);
});

test('the download buttons say what runs it: no Intel Mac', () => {
  assert.match(read('index.html'), /class="hero-facts">[^<]*Apple silicon/);
});

test('the story shows no folder that a guide says is no longer written', () => {
  const old = [...read('guides', 'claude-folder', 'index.html').matchAll(/<code>~\/\.claude\/([^<]+)<\/code><\/dt><dd>A folder current versions/g)].flatMap((m) => m[1].split(', '));
  assert.ok(old.length);
  for (const folder of old) assert.ok(!read('story.js').includes(`.claude/${folder}`), folder);
});
