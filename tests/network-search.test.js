import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { foldText, matchRanges, searchNetwork, wordsOf } from '../src/ui/public/network-search.js';
import { createAtlasServer } from '../src/ui/server.js';

/* Finding a file or a prompt in the Network view, and the way there from a file on the map */

const cut = (text, query) => matchRanges(text, wordsOf(query)).map(([a, b]) => text.slice(a, b));

test('letters are found without their case and accents, and marked in the text as it is', () => {
  assert.equal(foldText('İSTANBUL ışık Görünüm').text, 'istanbul isik gorunum');
  assert.deepEqual(cut('Görünüm düzelsin', 'gorun DUZ'), ['Görün', 'düz']);
  assert.deepEqual(cut('Gorunu\u0308m', 'gorunum'), ['Gorunu\u0308m']);
  assert.deepEqual(cut('🌱 Straße', 'strasse'), ['Straße']);
  assert.deepEqual(cut('aXa xa', 'xa a'), ['aXa', 'xa']);
  assert.deepEqual(cut('nothing', ''), []);
  assert.deepEqual(cut('a.b (c)', '.b (c)'), ['.b', '(c)'], 'nothing in a query is a pattern');
});

test('files by their own name first, prompts newest first, and work without its prompts is not guessed', () => {
  const file = (name, changedBy = 1) => ({ name, changedBy });
  const net = {
    files: [file('cart/notes.md', 9), file('src/old-cart.ts', 5), file('src/cart.ts', 2), file('src/cart.css', 4), file('README.md')],
    prompts: [{ text: 'Build the cart' }, { text: null, unread: true }, { text: 'Fix the total of the cart' }, { text: 'Colors' }]
  };
  assert.deepEqual(searchNetwork(net, 'cart'), { files: [3, 2, 1, 0], prompts: [2, 0], skills: [] });
  assert.deepEqual(searchNetwork(net, 'cart total'), { files: [], prompts: [2], skills: [] }, 'every word has to be there');
  assert.deepEqual(searchNetwork(net, 'src cart.ts').files, [2, 1]);
  assert.deepEqual(searchNetwork(net, '  '), { files: [], prompts: [], skills: [] });
});

test('a file on the map leads to its story, in its project, also when it is an old one', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-find-')));
  const home = path.join(root, 'home');
  const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const project = (name) => path.join(home, 'Projects', name);
  const session = (id, cwd, day, prompts) => {
    const base = { sessionId: id, cwd };
    let n = 0;
    const lines = prompts.flatMap(({ text, file }, i) => {
      const timestamp = new Date(Date.UTC(2026, 9, day, 8, i)).toISOString();
      const call = `${id.slice(0, 4)}-${(n += 1)}`;
      return [
        { ...base, type: 'user', promptId: `p${i}`, timestamp, origin: { kind: 'human' }, message: { role: 'user', content: text } },
        { ...base, type: 'assistant', timestamp, message: { role: 'assistant', content: [{ type: 'tool_use', id: call, name: 'Write', input: { file_path: file, content: 'x' } }] } },
        { ...base, type: 'user', promptId: `p${i}`, timestamp, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: 'ok' }] } }
      ];
    });
    write(path.join(home, '.claude', 'projects', path.basename(cwd), `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  };
  const old = path.join(project('garden-shop'), 'src', 'first.ts');
  const other = path.join(project('museum-guide'), 'rooms.md');
  const busy = path.join(project('garden-shop'), 'src', 'busy.ts');
  for (const f of [old, other, busy]) write(f, 'x');
  session('aaaaaaaa-1111-4111-8111-111111111111', project('garden-shop'), 1, [{ text: 'Start the shop', file: old }, ...Array.from({ length: 420 }, (_, i) => ({ text: `Step ${i}`, file: busy }))]);
  session('bbbbbbbb-1111-4111-8111-111111111111', project('museum-guide'), 9, [{ text: 'List the rooms', file: other }]);

  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), dataDir: path.join(root, 'data'), platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'apps')] });
  try {
    await new Promise((resolve) => atlas.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${atlas.server.address().port}`;
    const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
    const post = async (url, body) => (await fetch(base + url, { method: 'POST', headers, body: JSON.stringify(body) })).json();
    const network = async (query = '') => (await (await fetch(`${base}/api/prompt-network?${query}`, { headers })).json()).network;
    await post('/api/permissions/home-folder-scan', { granted: true });
    await post('/api/permissions/reviewed', {});
    await post('/api/scan/start', { bundlePath: 'atlas-known:claude' });
    let state;
    for (let i = 0; i < 200 && !state?.scan; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      state = atlas.liveService?.activeState || atlas.service?.activeState;
    }
    assert.ok(state?.scan, 'scanned');
    const idOf = (f) => state.artifacts.find((a) => a.canonicalPath === f)?.id;
    const hasStory = async (f) => (await post('/api/graph/trace', { nodeId: idOf(f) })).decision.hasStory;
    assert.equal(await hasStory(old), true);
    assert.equal(await hasStory(state.artifacts.find((a) => a.canonicalPath.endsWith('.jsonl')).canonicalPath), false, 'no session changed the record itself');

    // Without asking for it the oldest prompt is past the latest ones, in another project
    const plain = await network();
    assert.equal(plain.openFile, null);
    assert.equal(plain.projects.find((p) => p.id === plain.projectId).name, 'museum-guide');
    const asked = await network(`file=${encodeURIComponent(idOf(old))}`);
    assert.equal(asked.projects.find((p) => p.id === asked.projectId).name, 'garden-shop');
    const at = asked.files.findIndex((f) => f.key === asked.openFile);
    assert.equal(asked.files[at].name, 'src/first.ts');
    assert.ok(asked.prompts.some((p) => p.text === 'Start the shop' && p.files.some((f) => f.file === at && f.changed)));
    assert.equal(asked.numbers.notShown, 20);
    // An id the scan does not know is no file, and no path is taken for one
    for (const unknown of ['nope', old]) assert.equal((await network(`file=${encodeURIComponent(unknown)}`)).openFile, null);
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
