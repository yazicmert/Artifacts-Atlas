import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAX_PREVIEW_CHARS, MAX_PREVIEW_LINES, previewOfText, textOfCall, textOfHunks } from '../src/insights/change-text.js';
import { holdsSecrets } from '../src/classification/classification-engine.js';
import { changeNote, numberedLines } from '../src/ui/public/change-view.js';
import { createAtlasServer } from '../src/ui/server.js';

/*
 * One change as it was made: read only when the user opens it, only of the file asked for, and
 * kept nowhere.
 */
const lines = (text) => text.hunks.flatMap((h) => h.lines);

test('what a call says it changed: before and after where both are recorded', () => {
  assert.deepEqual(textOfCall({ old_string: 'a\nb\nc\n', new_string: 'a\nB\nB2\nc\n' }), { hunks: [{ oldStart: null, newStart: null, lines: [' a', '-b', '+B', '+B2', ' c'] }], before: 'known' });
  assert.deepEqual(lines(textOfCall({ old_string: 'x\nx', new_string: 'x\nx\nx' })), [' x', ' x', '+x']);
  assert.deepEqual(lines(textOfCall({ old_string: 'gone', new_string: '' })), ['-gone']);
  assert.equal(textOfCall({ edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }).hunks.length, 2);
  // Only the new text: what was there before is not made up
  assert.deepEqual(textOfCall({ content: 'one\r\ntwo\r\n' }), { hunks: [{ oldStart: null, newStart: null, lines: ['+one', '+two'] }], before: 'unknown' });
  assert.equal(textOfCall({ new_string: 'one' }).before, 'unknown');
  assert.equal(textOfCall({ file_path: 'a' }), null);
  assert.equal(textOfCall(null), null);
  const patch = '*** Begin Patch\n*** Update File: src/a.js\n@@ top\n same\n-old\n+new\n@@\n+more\n*** Add File: src/b.js\n+OTHER\n*** End Patch';
  assert.deepEqual(textOfCall({ input: patch }, (n) => n === 'src/a.js').hunks.map((h) => h.lines), [[' same', '-old', '+new'], ['+more']]);
  assert.deepEqual(lines(textOfCall({ input: patch }, (n) => n === 'src/b.js')), ['+OTHER']);
  assert.equal(textOfHunks([{ oldStart: 1 }]), null);
  assert.equal(textOfHunks([]), null);
});

test('a very long change is cut, and says by how much', () => {
  const cut = previewOfText({ before: 'known', hunks: [{ oldStart: 1, newStart: 1, lines: Array(MAX_PREVIEW_LINES - 1).fill('+a') }, { oldStart: 5, newStart: 5, lines: [`+${'x'.repeat(MAX_PREVIEW_CHARS * 2)}`, '+b', '+c'] }] });
  assert.equal(lines(cut).length, MAX_PREVIEW_LINES);
  assert.equal(cut.cut, 2);
  assert.equal(lines(cut).at(-1).length, MAX_PREVIEW_CHARS + 1);
});

test('the numbers beside the lines, and what is said of a change', () => {
  assert.deepEqual(numberedLines({ oldStart: 6, newStart: 8, lines: [' a', '-b', '+c', '+d', ' e'] }).map((l) => [l.from, l.to, l.text]), [[6, 8, 'a'], [7, null, 'b'], [null, 9, 'c'], [null, 10, 'd'], [8, 11, 'e']]);
  assert.deepEqual(numberedLines({ oldStart: null, newStart: null, lines: ['-b', '+c'] }).map((l) => [l.from, l.to]), [[null, null], [null, null]]);
  const hunks = [{ oldStart: null, newStart: null, lines: ['+a'] }];
  assert.equal(changeNote({ by: 'tool', text: { before: 'unknown', hunks } }), 'only the new text is recorded, not what was there before · where in the file is not recorded');
  assert.equal(changeNote({ by: 'tool', text: { before: 'known', hunks } }, { placed: true }), '', 'the strip above says where');
  assert.equal(changeNote({ by: 'command', text: null }, { time: '1 Nov' }), '1 Nov · by a command it ran · the record does not say what the lines were');
  assert.equal(changeNote({ by: 'tool', subagent: true, copy: true, text: { before: 'known', hunks: [{ oldStart: 1, newStart: 1, lines: [] }] } }), 'by a subagent · in a copy of the project (a worktree)');
});

test('files that can hold keys or passwords are known by their name', () => {
  for (const name of ['.env', '.env.local', 'server.pem', 'auth.json', '.claude.json', '.mcp.json', 'secrets.yml', 'prod.tfvars', '.git-credentials', 'id_ecdsa']) assert.ok(holdsSecrets(path.join('p', name)), name);
  assert.ok(holdsSecrets('C:\\Users\\me\\.ssh\\config'));
  for (const name of ['env.js', 'secretary.md', 'keyboard.js', 'README.md', 'credentials-form.tsx']) assert.ok(!holdsSecrets(path.join('p', name)), name);
});

const at = (min) => new Date(Date.UTC(2026, 9, 1, 10, min)).toISOString();
const json = (list) => list.map((r) => JSON.stringify(r)).join('\n') + '\n';

async function withServer(run) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-change-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'shop');
  const f = (...p) => path.join(project, ...p);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const sid = '11111111-2222-4333-8444-888888888888';
  const base = { sessionId: sid, cwd: project };
  let n = 0;
  const ask = (min, id, text) => ({ ...base, type: 'user', promptId: id, timestamp: at(min), origin: { kind: 'human' }, message: { role: 'user', content: text } });
  const call = (min, id, name, input, toolUseResult, extra = {}) => {
    const c = `c${++n}`;
    return [
      { ...base, ...extra, type: 'assistant', timestamp: at(min), message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET_REPLY' }, { type: 'tool_use', id: c, name, input }] } },
      { ...base, ...extra, type: 'user', promptId: id, timestamp: at(min), toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: c, content: 'SECRET_OUTPUT' }] } }
    ];
  };
  const made = (file, content) => [{ file_path: file, content }, { type: 'create', filePath: file, content, structuredPatch: [] }];
  const dir = path.join(home, '.claude', 'projects', 'shop');
  write(path.join(dir, `${sid}.jsonl`), json([
    ask(0, 'p1', 'Build the cart'),
    ...call(1, 'p1', 'Write', ...made(f('cart.js'), 'CART_ONE\nCART_TWO\n')),
    ...call(2, 'p1', 'Write', ...made(f('.env'), 'KEY=HIDDEN_KEY\n')),
    ask(10, 'p2', 'Fix the total'),
    ...call(11, 'p2', 'Edit', { file_path: f('cart.js'), old_string: 'CART_TWO', new_string: 'CART_NEW' }, { structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' CART_ONE', '-CART_TWO', '+CART_NEW'] }] }),
    ...call(12, 'p2', 'Bash', { command: 'SECRET_COMMAND' }, { stdout: 'SECRET_OUTPUT', bashEditDiff: { changedFiles: [f('other.js'), f('cart.js')], changedLines: [{ added: 1, removed: 0 }, { added: 1, removed: 0 }], files: [{ filePath: f('other.js'), hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+OTHER_FILE'] }] }] } })
  ]));
  write(path.join(dir, sid, 'subagents', 'agent-1.jsonl'), json(call(13, 'p2', 'Edit', { file_path: f('.claude', 'worktrees', 'a1', 'cart.js'), old_string: 'CART_NEW', new_string: 'CART_AGENT' }, undefined, { isSidechain: true })));
  const cid = '11111111-1111-4111-8111-999999999999';
  write(path.join(home, '.codex', 'sessions', '2026', '10', '01', `rollout-2026-10-01T10-00-00-${cid}.jsonl`), json([
    { timestamp: at(20), type: 'session_meta', payload: { id: cid, cwd: project, thread_source: 'user', source: 'cli' } },
    { timestamp: at(20), type: 'event_msg', payload: { type: 'user_message', message: 'Tidy it' } },
    { timestamp: at(21), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', id: 'e1', status: 'completed', changes: { [f('cart.js')]: { type: 'update', unified_diff: '@@ -2 +2 @@\n-CART_NEW\n+CART_CODEX\n', move_path: null } } } } }
  ]));
  // Today the file says something else
  for (const name of ['cart.js', 'other.js', '.env']) write(f(name), 'NOW\n');
  const dataDir = path.join(root, 'data');
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sb'), dataDir, platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'apps')] });
  try {
    await new Promise((r) => atlas.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${atlas.server.address().port}`;
    const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
    const post = async (p, body, h = headers) => {
      const res = await fetch(url + p, { method: 'POST', headers: h, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    const get = async (p) => (await fetch(url + p, { headers })).json();
    await post('/api/permissions/home-folder-scan', { granted: true });
    await post('/api/permissions/reviewed', {});
    const scan = async () => {
      const res = await post('/api/scan/start', { bundlePath: 'atlas-known:claude' });
      assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 200));
    };
    await scan();
    await run({ post, get, scan, f, dataDir, root });
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const network = async (get) => (await get('/api/prompt-network')).network;
const asked = (net, text, name) => {
  const p = net.prompts.find((x) => x.text === text);
  return { sessionId: p.sessionId, turn: p.turn, file: net.files.find((x) => x.name === name).key };
};

test('a change opens as it was made, for the one prompt and file asked for, and is kept nowhere', async () => {
  await withServer(async ({ post, get, scan, dataDir }) => {
    const change = '/api/prompt-network/change';
    // Nothing to ask for before the network was opened
    assert.equal((await post(change, { sessionId: 'x', turn: 0, file: 'y' })).status, 409);
    const net = await network(get);
    // The network itself carries no text of a file and no path
    for (const text of ['CART_', 'OTHER_FILE', 'HIDDEN_KEY', 'SECRET_']) assert.ok(!JSON.stringify(net).includes(text), text);

    const first = await post(change, asked(net, 'Build the cart', 'cart.js'));
    assert.deepEqual(first.body.change.changes.map((c) => [c.text.before, lines(c.text)]), [['new', ['+CART_ONE', '+CART_TWO']]]);

    const second = (await post(change, asked(net, 'Fix the total', 'cart.js'))).body.change;
    assert.deepEqual(second.changes.map((c) => [c.by, c.subagent, c.copy, c.text && lines(c.text)]), [
      ['tool', false, false, [' CART_ONE', '-CART_TWO', '+CART_NEW']],
      // A command whose record does not hold the lines says so
      ['command', false, false, null],
      ['tool', true, true, ['-CART_NEW', '+CART_AGENT']]
    ]);
    for (const text of ['OTHER_FILE', 'HIDDEN_KEY', 'SECRET_', 'NOW']) assert.ok(!JSON.stringify([first.body, second]).includes(text), text);
    assert.deepEqual(lines((await post(change, asked(net, 'Fix the total', 'other.js'))).body.change.changes[0].text), ['+OTHER_FILE']);

    // A file for keys: never its text
    const env = await post(change, asked(net, 'Build the cart', '.env'));
    assert.deepEqual(env.body.change, { withheld: true, changes: [] });

    // Only names the window was given, never a path, and only with the key
    const ask = asked(net, 'Build the cart', 'cart.js');
    for (const bad of [{ ...ask, sessionId: 'other' }, { ...ask, file: '/etc/hosts' }, { ...ask, turn: -1 }, { ...ask, turn: '0' }, {}]) assert.equal((await post(change, bad)).status, 404);
    assert.deepEqual((await post(change, { ...ask, turn: 7 })).body.change.changes, []);
    assert.ok((await post(change, ask, { 'Content-Type': 'application/json' })).status >= 400);

    // Another scan: the names of the old network lead nowhere
    await scan();
    assert.equal((await post(change, ask)).status, 409);
    for (const entry of fs.readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const kept = fs.readFileSync(path.join(entry.parentPath, entry.name)).toString('latin1');
      for (const text of ['CART_ONE', 'CART_AGENT', 'OTHER_FILE', 'HIDDEN_KEY']) assert.ok(!kept.includes(text), `${entry.name}: ${text}`);
    }
  });
});

test('another app\'s change opens only while the user allows its prompts', async () => {
  await withServer(async ({ post, get, scan }) => {
    const change = '/api/prompt-network/change';
    await post('/api/peer-apps', { include: ['codex'] });
    await scan();
    const without = await network(get);
    const stretch = without.prompts.find((p) => p.unread);
    assert.ok(stretch);
    assert.equal((await post(change, { sessionId: stretch.sessionId, turn: 0, file: without.files.find((x) => x.name === 'cart.js').key })).status, 404);

    await post('/api/peer-apps', { showPrompts: ['codex'] });
    const ask = asked(await network(get), 'Tidy it', 'cart.js');
    const got = (await post(change, ask)).body.change.changes;
    assert.deepEqual(got.map((c) => c.text.hunks), [[{ oldStart: 2, newStart: 2, lines: ['-CART_NEW', '+CART_CODEX'] }]]);
    // Taken back: also for a window that still shows it
    await post('/api/peer-apps', { hidePrompts: ['codex'] });
    assert.equal((await post(change, ask)).status, 404);
  });
});
