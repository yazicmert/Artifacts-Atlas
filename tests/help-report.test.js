import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { newIssueUrl, reportFacts, NEW_ISSUE_URL, URL_MAX, SIGN_IN_URL_MAX, WINDOWS_URL_MAX } from '../src/platform/problem-report.js';
import { openInBrowser } from '../src/platform/open-url.js';
import { resolveOpenTarget } from '../src/platform/permissions.js';
import { helpPanelHtml, namesHomeFolder, reportText, reportTitle } from '../src/ui/public/help.js';
import { windowCode } from './window-code.js';

const ISSUE = 'https://github.com/yazicmert/Artifacts-Atlas/issues/new';
const FACTS = { version: '1.2.3', system: 'macOS 15.1, arm64', data: 'the sample data' };

test('The report holds what was written, then the facts, and nothing cut', () => {
  const what = '  The scan stops.\nTwice in a row.  ';
  const text = reportText({ kind: 'problem', what, more: 'It should finish.', facts: FACTS });
  assert.equal(
    text,
    '### What happened\n\nThe scan stops.\nTwice in a row.\n\n### What was expected, or how to see it again\n\nIt should finish.\n\n### Version and system\n\nArtifact Atlas 1.2.3\nmacOS 15.1, arm64\nShowing the sample data\n'
  );
  assert.equal(reportText({ kind: 'idea', what: 'A key for it', facts: null }), '### What would help\n\nA key for it\n');
  assert.equal(reportText({ kind: 'idea', what: ' ', more: '', facts: null }), '');

  assert.equal(reportTitle({ kind: 'problem', what }), 'Problem: The scan stops.');
  assert.equal(reportTitle({ kind: 'question', what: '' }), '');
  // An unknown kind is a problem, and a long line is shortened in the title only
  const long = `${'word '.repeat(60)}end`;
  const title = reportTitle({ kind: 'nope', what: long });
  assert.ok(title.startsWith('Problem: word ') && title.endsWith('…') && title.length < 110);
  assert.ok(reportText({ kind: 'problem', what: long }).includes(long));
  // A letter of two code units is never halved
  assert.ok(reportTitle({ kind: 'idea', what: '🙂'.repeat(200) }).isWellFormed());
});

test('The issue address has a fixed host and path and carries the text as written', () => {
  const title = 'Problem: 100% & more = #1? "quoted" <b> ğüşiöç';
  const body = 'Line one\n\nhttps://example.com/?a=b&title=other#x\n`code` $(x) %PATH% ^ | 🙂';
  const url = new URL(newIssueUrl({ title, body }, { platform: 'darwin' }));
  assert.equal(url.origin + url.pathname, ISSUE);
  assert.equal(NEW_ISSUE_URL, ISSUE);
  assert.deepEqual([...url.searchParams.keys()], ['title', 'body']);
  assert.equal(url.searchParams.get('title'), title);
  assert.equal(url.searchParams.get('body'), body);
  assert.equal(url.hash, '');
  // Only the letters of an encoded address: nothing a command line could read its own way
  assert.match(url.href, /^https:\/\/github\.com\/[\w./-]+\?[\w%=&+.*-]+$/);

  const titleOnly = new URL(newIssueUrl({ title, body, titleOnly: true }));
  assert.deepEqual([...titleOnly.searchParams.keys()], ['title']);
});

test('Odd input is refused', () => {
  const refused = (report, code) => assert.throws(() => newIssueUrl(report, { platform: 'linux' }), (err) => err.message === code);
  for (const title of [undefined, null, 7, '', '   ', ['a'], { a: 1 }, 'a\nb', 'a\u0000b', 'x'.repeat(201), '\ud800']) refused({ title, body: 'text' }, 'REPORT_TITLE_INVALID');
  for (const body of [undefined, null, 7, '', ' \n ', ['a'], 'a\u0000b', 'a\u001bb', 'x'.repeat(60_001), 'a\udc00']) refused({ title: 'Title', body }, 'REPORT_TEXT_INVALID');
  refused(undefined, 'REPORT_TITLE_INVALID');
  // Only `true` leaves the text out
  refused({ title: 'Title', titleOnly: 'yes' }, 'REPORT_TEXT_INVALID');
});

test('A text too long for an address is refused, never cut', () => {
  const longest = (platform, letter) => {
    let n = 0;
    for (let step = 4096; step >= 1; step /= 2) {
      try {
        const url = newIssueUrl({ title: 'Title', body: letter.repeat(n + step) }, { platform });
        assert.equal(new URL(url).searchParams.get('body').length, (n + step) * letter.length);
        n += step;
      } catch (err) {
        assert.equal(err.message, 'REPORT_TOO_LONG_FOR_LINK');
        assert.equal(err.status, 413);
      }
    }
    return newIssueUrl({ title: 'Title', body: letter.repeat(n) }, { platform });
  };
  assert.equal(longest('darwin', 'x').length, URL_MAX);
  assert.equal(longest('win32', 'x').length, WINDOWS_URL_MAX);
  // Letters that are encoded grow again on GitHub's sign-in page
  const encoded = longest('darwin', 'ğ');
  assert.ok(encoded.length < URL_MAX && encodeURIComponent(encoded).length <= SIGN_IN_URL_MAX);
});

test('The facts are numbers and fixed words, whatever the system says', () => {
  assert.deepEqual(reportFacts({ appVersion: '0.40.0', live: false, platform: 'darwin', release: '24.1.0', arch: 'arm64', readMacVersion: () => '15.1.1' }), {
    version: '0.40.0',
    system: 'macOS 15.1.1, arm64',
    data: 'the sample data'
  });
  const facts = (o) => reportFacts({ appVersion: '1.0.0', live: true, arch: 'x64', readMacVersion: () => null, ...o });
  assert.equal(facts({ platform: 'win32', release: '10.0.22631' }).system, 'Windows 11 (10.0.22631), x64');
  assert.equal(facts({ platform: 'win32', release: '10.0.19045' }).system, 'Windows 10 (10.0.19045), x64');
  assert.equal(facts({ platform: 'darwin', release: '24.1.0' }).system, 'macOS, x64');
  // A kernel someone built can carry their name or their computer's
  assert.equal(facts({ platform: 'linux', release: '6.8.0-someone-laptop' }).system, 'Linux 6.8.0, x64');
  assert.equal(facts({ platform: 'linux', release: '6.8.0' }).data, 'the real files');
});

test('A page opens without a shell, and only at an encoded https address', async () => {
  const calls = [];
  const execFileImpl = (file, args, ...rest) => {
    calls.push([file, args, rest.length > 1 ? rest[0] : null]);
    // explorer.exe ends with 1 also when the page opened
    rest.at(-1)(file === 'explorer.exe' ? Object.assign(new Error('exit'), { code: 1 }) : null);
  };
  const url = newIssueUrl({ title: 'A "title" & more', body: 'one, two' }, { platform: 'win32' });
  assert.equal(await openInBrowser(url, { platform: 'win32', execFileImpl }), true);
  assert.equal(await openInBrowser(url, { platform: 'darwin', execFileImpl }), true);
  assert.deepEqual(calls, [
    ['explorer.exe', [`"${url}"`], { windowsVerbatimArguments: true }],
    ['/usr/bin/open', [url], null]
  ]);
  assert.equal(await openInBrowser(url, { platform: 'linux', execFileImpl }), false);
  assert.equal(await openInBrowser(url, { platform: 'win32', simulate: true, execFileImpl }), false);
  for (const odd of ['http://github.com/', 'file:///etc/passwd', 'https://a.example/" /select,C:\\', 'https://a.example/a b', '-R', null]) {
    assert.equal(await openInBrowser(odd, { platform: 'win32', execFileImpl }), false, String(odd));
  }
  assert.equal(calls.length, 2);
  const missing = (file, args, opts, done) => done(Object.assign(new Error('x'), { code: 'ENOENT' }));
  assert.equal(await openInBrowser(url, { platform: 'win32', execFileImpl: missing }), false);
});

test('Help opens only the pages it names', () => {
  assert.equal(resolveOpenTarget('help:issues'), 'https://github.com/yazicmert/Artifacts-Atlas/issues');
  assert.equal(resolveOpenTarget('help:security'), 'https://github.com/yazicmert/Artifacts-Atlas/security/advisories/new');
  assert.ok(resolveOpenTarget('help:privacy').endsWith('/legal/privacy/'));
  for (const target of ['help:', 'help', 'help:constructor', 'help:https://example.com']) assert.equal(resolveOpenTarget(target), null);
  assert.ok(fs.existsSync(path.join(import.meta.dirname, '..', 'site', 'legal', 'privacy', 'index.html')));
});

test('A folder of the user account in the text is pointed out', () => {
  for (const text of ['see /Users/someone/x', 'C:\\Users\\someone', '/home/someone/.claude']) assert.equal(namesHomeFolder(text), true, text);
  for (const text of ['', 'the Users folder', '~/.claude/projects', '/Applications/Some.app']) assert.equal(namesHomeFolder(text), false, text);
});

test('Help words itself for the system and the waits chosen', () => {
  const html = (o) => helpPanelHtml({ windows: false, device: 'this Mac', waits: { manualDays: 60, scheduledDays: 14 }, escapeHtml: String, ...o });
  assert.match(html(), /older than 60 days/);
  assert.match(html(), /deleted after 14 days/);
  assert.match(html(), /Full Disk Access/);
  assert.doesNotMatch(html({ windows: true, device: 'this PC' }), /menu bar|macOS|this Mac/);
});

/** Every file below a folder, as bytes. */
function filesBelow(dir) {
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath, e.name)));
}

test('The report goes to the browser and is kept nowhere', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-help-report-'));
  const opened = [];
  let requests = 0;
  const { server, service, sessionToken, shutdown } = createAtlasServer({
    sandboxRoot: path.join(dir, 'sandbox'),
    dataDir: dir,
    scheduledDeletions: false,
    platform: 'darwin',
    updateFetch: async () => {
      requests += 1;
      throw new Error('offline');
    },
    openExecFile: (file, args, done) => {
      opened.push([file, ...args]);
      done(null);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = async (route, body, headers = { 'X-Atlas-Token': sessionToken }) => {
    const res = await fetch(base + route, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const logged = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a) => logged.push(a.join(' '));
  console.error = (...a) => logged.push(a.join(' '));
  try {
    // The facts name nothing of this computer or of a scanned app
    const apps = (await send('/api/bootstrap')).data.availableBundles;
    await send('/api/scan/start', { bundlePath: apps[0].bundlePath });
    assert.ok(service.activeState.scan);
    const { facts } = (await send('/api/help/facts')).data;
    assert.deepEqual(Object.keys(facts), ['version', 'system', 'data']);
    assert.equal(facts.data, 'the sample data');
    const own = JSON.stringify(facts);
    for (const name of [os.homedir(), os.hostname(), dir, ...apps.map((a) => a.name)]) assert.ok(!name || name.length < 3 || !own.includes(name), name);
    // The system's own words ("Linux") may hold a short user name, so the shape is checked instead
    assert.match(facts.system, /^(?:macOS|Windows 1[01]|Linux)(?: \(?[\d.]+\)?)?, \w+$/);

    // A long Turkish text arrives whole, also when it comes in several chunks
    const marker = 'zxqvmarker';
    const text = `${marker} ${'ağ '.repeat(300)}`;
    const sent = await send('/api/help/report', { title: `Problem: ${marker}`, body: text, url: 'https://example.com/', host: 'example.com' });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.opened, true);
    const url = new URL(sent.data.url);
    assert.equal(url.origin + url.pathname, ISSUE);
    assert.equal(url.searchParams.get('body'), text);
    assert.deepEqual(opened, [['/usr/bin/open', sent.data.url]]);

    // Refused: nothing opens
    const long = await send('/api/help/report', { title: 'Problem', body: `${marker} ${'x'.repeat(9000)}` });
    assert.deepEqual([long.status, long.data.error], [413, 'REPORT_TOO_LONG_FOR_LINK']);
    for (const body of [null, [], { title: {} }, { title: 'a' }, { title: 'a', body: 5 }]) assert.equal((await send('/api/help/report', body)).status, 400);
    assert.equal((await send('/api/help/report', { title: 'a', body: 'b' }, {})).status, 401);
    assert.equal((await send('/api/help/report', { title: 'a', body: 'b' }, { 'X-Atlas-Token': sessionToken, Origin: 'https://example.com' })).status, 403);
    assert.equal(opened.length, 1);

    // The backend made no request for it, and wrote it nowhere: no log, file or database
    assert.equal(requests, 0);
    assert.ok(!logged.join('\n').includes(marker));
    assert.ok(!filesBelow(dir).some((bytes) => bytes.includes(marker)));
  } finally {
    console.log = log;
    console.error = error;
    await shutdown();
    assert.ok(!filesBelow(dir).some((bytes) => bytes.includes('zxqvmarker')));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Help and Permissions have one place each: a section of Settings', () => {
  const read = (f) => fs.readFileSync(new URL(`../src/ui/public/${f}`, import.meta.url), 'utf8');
  const html = read('index.html');
  const top = html.slice(html.indexOf('class="window-actions"'), html.indexOf('</header>'));
  assert.deepEqual([...top.matchAll(/<button id="([\w-]+)"/g)].map((m) => m[1]), ['update-available-btn', 'back-to-dropzone-btn', 'settings-btn']);
  const tabs = windowCode().match(/const SETTINGS_TABS = \[([\s\S]*?)\];/)[1];
  assert.deepEqual([...tabs.matchAll(/id: '(\w+)'/g)].map((m) => m[1]), ['general', 'permissions', 'cleanup', 'apps', 'help']);
  // The questions before a scan are the same content, not a copy that could say something else
  assert.equal(html.match(/id="permissions-content"/g).length, 1);
});
