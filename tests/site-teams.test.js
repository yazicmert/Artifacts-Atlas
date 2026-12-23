import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/* The site's For teams page: an example report that changes with the visitor, and answers that
   leave the page only as an email the visitor sends. */
const site = path.resolve(import.meta.dirname, '..', 'site');
const folder = path.join(site, 'teams');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n');
const html = read(folder, 'index.html');
const js = read(folder, 'teams.js');
const css = read(folder, 'teams.css');
const window = {};
vm.runInNewContext(js, { window });
const { TEAM, APPS, PARTS, LIMITS, defaults, reportHtml, answerText, mailAddress } = window.TEAMS_PAGE;

test('the report in the page is the one its script draws, and its controls match', () => {
  assert.ok(html.includes(`<div id="tm-report">${reportHtml(defaults, 90)}</div>`));
  for (const p of PARTS) assert.match(html, new RegExp(`id="tm-${p.id}"${p.on ? ' checked' : ''} />${p.name}<`));
  assert.deepEqual([...html.matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1])), [...LIMITS]);
});

test('the numbers add up, whatever is in the report', () => {
  const total = (TEAM.flatMap((c) => c.holds.map((h) => h[1])).reduce((a, b) => a + b, 0)).toFixed(1);
  for (const computers of [false, true]) {
    for (const limit of LIMITS) {
      const out = reportHtml({ space: true, oldest: true, limit: true, projects: true, computers }, limit);
      assert.ok(out.includes(`<dd>${total} GB</dd>`));
      const rows = [...out.matchAll(/<tr><th scope="row">.*?<\/tr>/g)].map((m) => m[0]);
      assert.equal(rows.length, computers ? TEAM.flatMap((c) => c.holds).length : Object.keys(APPS).length);
      const sum = rows.reduce((n, r) => n + Number(r.match(/([\d.]+) GB/)[1]), 0);
      assert.equal(sum.toFixed(1), total);
      const over = TEAM.filter((c) => c.holds.some((h) => h[2] > limit)).length;
      assert.ok(out.includes(`computers with records older than ${limit} days</dt><dd>${over}</dd>`));
    }
  }
  // Names only when asked for
  const plain = reportHtml(defaults, 90);
  for (const c of TEAM) for (const name of [c.name, ...c.projects]) assert.ok(!plain.includes(name), name);
});

test('the email holds only what was chosen or written, and opens only the visitor\'s mail app', () => {
  const text = answerText({ parts: ['Space it takes'], size: '10–49', tools: [], missing: '' });
  assert.match(text, /We would want in it: Space it takes\nPeople who code with AI tools: 10–49\n$/);
  assert.doesNotMatch(text, /undefined|Tools in use|What is missing/);
  const address = mailAddress('one & two\nthree');
  assert.ok(address.startsWith('mailto:teams@muzaffermertyazici.engineer?subject=') && address.endsWith('&body=one%20%26%20two%0D%0Athree'));
  assert.equal(mailAddress('ş'.repeat(400)), null, 'too long: said so, never cut');
  assert.match(mailAddress('?to=x@y.z&\r\nbcc: x@y.z'), /&body=%3Fto%3Dx%40y\.z%26%0D%0D%0Abcc%3A%20x%40y\.z$/, 'what is written can add no one to the email');
});

test('the page sends, keeps and loads nothing, and says what it is', () => {
  assert.doesNotMatch(js, /fetch\(|XMLHttpRequest|sendBeacon|https?:\/\/|Storage|cookie/);
  assert.doesNotMatch(html, /<form[^>]*\saction=/);
  assert.doesNotMatch(css, /@import|url\(/);
  for (const tag of html.match(/<(?:script|img|source|iframe|link rel="(?:stylesheet|icon)")[^>]*>/gi)) assert.doesNotMatch(tag, /(?:src|href)="(?:https?:)?\/\//, tag);
  assert.ok(html.includes('an idea, not a product yet'));
  assert.match(html, /Never in it<\/strong>Prompts, replies or code, and no ranking of people/);
  // An address made for this page, on the site's own domain, never a private one
  assert.deepEqual([...(html + js).matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)].map((m) => m[0]), ['teams@muzaffermertyazici.engineer']);
  assert.ok(read(site, 'legal', 'privacy', 'index.html').includes('id="website"'));
});

test('its links and files exist, and every page links to it', () => {
  const local = [...html.matchAll(/\s(?:href|src)="([^"]+)"/g), ...html.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]).filter((a) => !/^(?:https?|mailto):/.test(a));
  for (const address of local) {
    const [file, anchor] = address.replace(/\?[^#]*/, '').split('#');
    let target = file ? path.join(folder, file) : path.join(folder, 'index.html');
    assert.ok(fs.existsSync(target), address);
    if (fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
    if (anchor) assert.ok(read(target).includes(`id="${anchor}"`), address);
  }
  assert.ok(fs.existsSync(path.join(folder, 'og.png')));
  for (const page of fs.readdirSync(site, { recursive: true }).map(String).filter((f) => path.basename(f) === 'index.html' && f !== path.join('teams', 'index.html'))) {
    const links = [...read(site, page).matchAll(/href="([^"#?]*teams\/)"/g)].map((m) => path.resolve(site, path.dirname(page), m[1]));
    assert.ok(links.includes(folder), page);
  }
});
