import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAtlasServer } from '../src/ui/server.js';
import { PUBLIC_DIR } from './window-code.js';

async function started(t, { consent = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-start-')));
  const applications = path.join(root, 'Applications');
  // Windows allows no < in a folder's name
  const odd = process.platform === 'win32' ? "$& $'" : "$& <!--<script> $'";
  for (const name of ['Claude', 'Cursor', odd]) fs.mkdirSync(path.join(applications, `${name}.app`, 'Contents'), { recursive: true });
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const dataDir = path.join(root, 'data');
  // As a user who said yes to the home folder finds it at the next start
  fs.mkdirSync(dataDir);
  if (consent) fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ mode: 'live', homeScanConsentAt: '2026-01-01T00:00:00.000Z' }));
  const atlas = createAtlasServer({ dataDir, platform: 'darwin', liveHomeDir: home, applicationDirs: [applications], simulateSystemOpen: true, scheduledDeletions: false, updateFetch: async () => assert.fail('no request') });
  await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${atlas.server.address().port}`;
  const headers = { 'X-Atlas-Token': atlas.sessionToken };
  const page = async () => (await fetch(`${url}/?token=${atlas.sessionToken}`)).text();
  return { atlas, url, headers, page, dataDir };
}

const dataOf = (page) => JSON.parse(/<script type="application\/json" id="atlas-start">([^<]*)<\/script>/.exec(page)[1]);

test('the list of apps comes with the page, the same one the window can ask for', async (t) => {
  const { url, headers, page, dataDir } = await started(t, { consent: true });
  const text = await page();
  const came = dataOf(text);
  const { ok, ...asked } = await (await fetch(`${url}/api/bootstrap`, { headers })).json();
  assert.equal(ok, true);
  assert.deepEqual(came, asked);
  assert.equal(came.mode, 'live');
  assert.deepEqual(came.availableBundles.filter((b) => b.isKnownAIApp && !b.dataOnly).map((b) => b.name), ['Claude', 'Cursor']);
  // A folder's name is only text there, and the page around it stays whole
  assert.ok(came.availableBundles.some((b) => b.name.startsWith('$& ')));
  assert.equal(text.match(/<\/head>/g).length, 1);
  // With real files shown the sample is not written
  assert.equal(fs.existsSync(path.join(dataDir, 'sandbox')), false);
  // Without the key there is neither the page nor the list
  assert.doesNotMatch(await (await fetch(`${url}/`)).text(), /atlas-start|Cursor/);
});

test('the sample is there as soon as it is shown', async (t) => {
  const { page } = await started(t);
  const came = dataOf(await page());
  assert.equal(came.mode, 'demo');
  assert.ok(came.availableBundles.length >= 4);
  for (const b of came.availableBundles) assert.ok(fs.existsSync(b.bundlePath), b.name);
  assert.ok(fs.existsSync(came.defaultWorkspacePath));
});

test('a list that cannot be read leaves the page without it, and the window asks', async (t) => {
  const { atlas, page, url, headers } = await started(t);
  atlas.service.quarantineView = () => {
    throw new Error('not now');
  };
  const text = await page();
  assert.doesNotMatch(text, /id="atlas-start"/);
  assert.match(text, /src="\/app\.js"/);
  assert.equal((await fetch(`${url}/api/bootstrap`, { headers })).ok, false);
});

test('the page asks at once for all that the first list needs, and for no more', () => {
  const needed = new Set(['/start.js']);
  for (const module of needed) {
    for (const [, asked] of fs.readFileSync(path.join(PUBLIC_DIR, module), 'utf8').matchAll(/^import [^']*'([^']+)';$/gm)) needed.add(asked);
  }
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const named = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map(([, href]) => href);
  assert.deepEqual(named.sort(), [...needed].sort());
  assert.ok(html.indexOf('src="/start.js"') < html.indexOf('src="/app.js"'));
});
