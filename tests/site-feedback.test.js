import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/* The site's Feedback page: answers leave it only as an email the visitor sends */
const site = path.resolve(import.meta.dirname, '..', 'site');
const folder = path.join(site, 'feedback');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n');
const html = read(folder, 'index.html');
const js = read(folder, 'feedback.js');
const window = {};
vm.runInNewContext(js, { window });
const { answerText, mailAddress } = window.FEEDBACK_PAGE;

test('the email holds only what was chosen or written, and goes to one address', () => {
  const none = answerText({ why: [], tools: [], stopped: '', expected: '' });
  assert.equal(none, 'Hello,\n\nHow Artifact Atlas works for me:\n\n');
  const some = answerText({ why: ['Disk space', 'Just curious'], tools: [], best: 'The map', stopped: 'A question I did not get.', expected: '' });
  assert.match(some, /Why I tried it: Disk space, Just curious\nWhat helped most: The map\n\nWhat stopped me or felt unsafe:\nA question I did not get\.\n$/);
  // The permission is the visitor's to give: not ticked in the page, and in the email only when it is
  assert.match(html, /<input type="checkbox" id="fb-publish"[^>]*>/);
  assert.doesNotMatch(html, /<input[^>]*\schecked/);
  assert.doesNotMatch(some, /publish/);
  assert.match(answerText({ why: [], tools: [], size: '10–50 GB', publish: true }), /How much it found: 10–50 GB\n\nYou may count my choices in totals you publish, without my name\.\n$/);
  assert.match(mailAddress('?to=x@y.z&\nbcc: x@y.z'), /^mailto:teams@muzaffermertyazici\.engineer\?subject=Artifact%20Atlas%20feedback&body=%3Fto%3Dx%40y\.z%26%0D%0Abcc%3A%20x%40y\.z$/);
  assert.equal(mailAddress('ş'.repeat(400)), null, 'too long: said so, never cut');
});

test('the page sends, keeps and loads nothing', () => {
  assert.doesNotMatch(js, /fetch\(|XMLHttpRequest|sendBeacon|https?:\/\/|Storage|cookie|innerHTML/);
  assert.doesNotMatch(html, /<form[^>]*\saction=/);
  for (const tag of html.match(/<(?:script|img|source|iframe|link rel="(?:stylesheet|icon)")[^>]*>/gi)) assert.doesNotMatch(tag, /(?:src|href)="(?:https?:)?\/\//, tag);
  assert.deepEqual([...new Set([...(html + js).matchAll(/[\w.+-]+@[\w-]+\.[\w.]*\w/g)].map((m) => m[0]))], ['teams@muzaffermertyazici.engineer']);
  for (const name of ['why', 'tools', 'size', 'best', 'again']) assert.ok(html.includes(`name="${name}"`) && js.includes(`picked('${name}')`), name);
  for (const id of ['fb-publish', 'fb-stopped', 'fb-expected', 'fb-text', 'fb-send', 'fb-copy', 'fb-again', 'fb-said']) assert.ok(html.includes(`id="${id}"`) && js.includes(`'${id}'`), id);
});

test('its links and files exist, and every page links to it', () => {
  for (const [, address] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    if (/^(?:https?|mailto):/.test(address)) continue;
    const [file, anchor] = address.replace(/\?[^#]*/, '').split('#');
    let target = file ? path.join(folder, file) : path.join(folder, 'index.html');
    assert.ok(fs.existsSync(target), address);
    if (fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
    if (anchor) assert.ok(read(target).includes(`id="${anchor}"`), address);
  }
  assert.ok(fs.existsSync(path.join(folder, 'og.png')));
  for (const page of fs.readdirSync(site, { recursive: true }).map(String).filter((f) => path.basename(f) === 'index.html' && f !== path.join('feedback', 'index.html'))) {
    const links = [...read(site, page).matchAll(/href="([^"#?]*feedback\/)"/g)].map((m) => path.resolve(site, path.dirname(page), m[1]));
    assert.ok(links.includes(folder), page);
  }
});
