import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { readTurns } from '../src/insights/prompt-flow.js';
import { loadAppDefinitions } from '../src/adapters/app-definitions.js';
import { readRecordFile } from '../src/adapters/record-formats.js';
import { atOnceText, unplacedText } from '../src/ui/public/prompt-network.js';
import { chainEnd, promptChain } from '../src/ui/public/network-chain.js';

/*
 * Files two chats worked on at the same time: told from the recorded times only, for any app,
 * and never because two changes merely came close together.
 */
const T0 = Date.UTC(2026, 10, 1, 10);
const at = (m) => (m === null ? null : T0 + m * 60000);

/** Prompts [minute|null, text, [[file, minute|null, kind, more]]]. */
function flow(app, id, prompts, extra = {}) {
  return {
    app: { key: app, name: app },
    sessionId: id,
    project: { name: 'shop', path: '/w/shop' },
    numbers: { startedAt: T0 },
    prompts: prompts.map(([m, text], i) => ({ time: at(m), text, work: i })),
    links: prompts.flatMap(([, , files], turn) => files.map(([p, m, kind = 'changed', more = {}]) => ({ turn, path: `/w/shop/${p}`, kind, how: 'tool', time: at(m), lines: 1, ...(kind === 'changed' ? { change: { place: more.place || null, at: at(m), call: `${id}${turn}${m}` } } : {}), ...(more.until ? { until: at(more.until) } : {}) }))),
    calls: [],
    ...extra
  };
}
const told = (flows, options) => {
  const net = buildPromptNetwork(flows, options);
  const i = net.files.findIndex((f) => f.name === 'cart.js');
  return { net, i, once: net.files[i].atOnce || null, text: atOnceText(net, i) };
};

test('another app changed a file between a prompt’s first look at it and its last change', () => {
  const { net, once, text } = told([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1, 'read'], ['cart.js', 5]]]]),
    flow('Codex', 'b', [[2, 'two', [['cart.js', 3]]], [60, 'later', [['cart.js', 61]]]])
  ]);
  assert.deepEqual([once.apps.map((a) => net.apps[a].name), once.prompts.map((p) => net.prompts[p].text), once.loose], [['Claude Code', 'Codex'], ['one', 'two'], []]);
  assert.equal(text, 'Claude Code and Codex worked on this file at the same time.');
});

test('one after the other is not at the same time, however close', () => {
  assert.equal(told([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1, 'read'], ['cart.js', 5]]]]),
    flow('Cursor', 'b', [[2, 'two', [['cart.js', 5.01, 'read'], ['cart.js', 5.02]]]])
  ]).once, null);
  // Only looked at meanwhile: nothing was changed under the other
  assert.equal(told([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1, 'read'], ['cart.js', 5]]]]),
    flow('Cursor', 'b', [[2, 'two', [['cart.js', 3, 'read']]]])
  ]).once, null);
});

test('times that are not recorded say nothing, and a chat continued as another is one', () => {
  assert.equal(told([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1, 'read'], ['cart.js', 5]]]]),
    flow('Cursor', 'b', [[null, 'two', [['cart.js', null]]]])
  ]).once, null);
  const same = [[0, 'one', [['cart.js', 1, 'read'], ['cart.js', 3], ['cart.js', 5]]]];
  assert.equal(told([flow('Claude Code', 'a', same), flow('Claude Code', 'b', same)]).once, null);
});

test('two chats of one app, and an app whose prompts are not allowed', () => {
  assert.equal(told([
    flow('Antigravity', 'a', [[0, 'one', [['cart.js', 1, 'read'], ['cart.js', 5]]]]),
    flow('Antigravity', 'b', [[2, 'two', [['cart.js', 3]]]])
  ]).text, 'Two chats of Antigravity worked on this file at the same time.');
  assert.equal(told([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1, 'read'], ['cart.js', 5]]]]),
    flow('Cursor', 'b', [[3, '', [['cart.js', 3]]]], { unread: true })
  ]).text, 'Claude Code and Cursor worked on this file at the same time.');
});

test('where only the reply’s span is recorded, the order is told to be unsure', () => {
  const { net, once, text } = told([
    flow('GitHub Copilot', 'a', [[0, 'one', [['cart.js', 0, 'changed', { until: 6 }]]]]),
    flow('Cline', 'b', [[2, 'two', [['cart.js', 3]]]])
  ]);
  assert.deepEqual(once.loose.map((a) => net.apps[a].name), ['GitHub Copilot']);
  assert.match(text, /^GitHub Copilot and Cline worked on this file at the same time\. GitHub Copilot does not record when a file was changed there/);
});

test('with lines: the file and the prompt’s chain say it may be off, and an app without lines is named', () => {
  const whole = { place: { whole: 4 } };
  const part = { place: { hunks: [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, marks: '-+' }], context: 0 } };
  const { net, i, text } = told([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1, 'changed', whole], ['cart.js', 5, 'changed', part]]]]),
    flow('Codex', 'b', [[2, 'two', [['cart.js', 3, 'changed', part]]]])
  ]);
  assert.ok(net.files[i].lines);
  assert.match(text, /whose line is whose may be wrong\.$/);
  const chain = promptChain(net, net.prompts.findIndex((p) => p.text === 'two')).find((c) => c.file === i);
  assert.equal(chain.state, 'placed');
  assert.match(chainEnd(net, chain, null, String), /Another chat worked on this file at the same time, so this may be off\./);

  const other = told([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1, 'changed', whole]]]]),
    flow('Cursor', 'b', [[20, 'two', [['cart.js', 21]]]])
  ]);
  assert.equal(other.once, null);
  assert.equal(unplacedText(other.net, other.i), 'Which lines Cursor changed is not known here, so lines cannot be told apart by app.');
  assert.equal(unplacedText(net, i), '');
});

test('Copilot Chat: each call has its own time where VS Code wrote it, else the span of its reply', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-at-once-')));
  try {
    const dir = path.join(root, 'User', 'workspaceStorage', '0f1e2d3c4b5a69788796a5b4c3d2e1f0', 'chatSessions');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(root, 'shop', 'cart.js');
    const request = (id, m, times) => ({
      requestId: id, timestamp: at(m), message: { text: `prompt ${id}` },
      response: [{ kind: 'toolInvocationSerialized', toolId: 'copilot_createFile', toolCallId: id, isComplete: true, ...times }],
      result: { metadata: { toolCallRounds: [{ id: 'r', toolCalls: [{ id, name: 'create_file', arguments: JSON.stringify({ filePath: file, content: 'a\nb\n' }) }] }] } },
      modelState: { value: 1, completedAt: at(m + 10) }
    });
    const record = path.join(dir, '6b0f3c2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.json');
    fs.writeFileSync(record, JSON.stringify({ version: 3, sessionId: 's', creationDate: T0, requests: [request('timed', 0, { startedAt: at(6), completedAt: at(7) }), request('untimed', 20, {})] }));
    const spec = loadAppDefinitions().definitions.find((d) => d.id === 'vscode-copilot-chat').records[0];
    const { links } = readTurns(record, { withLinks: true, records: readRecordFile(record, { definition: spec }) });
    // The first has its time; of the second only that it was made before the reply ended
    assert.deepEqual(links.filter((l) => l.kind === 'changed').map((l) => [l.time, l.until ?? null]), [[at(7), null], [at(20), at(30)]]);
    const scan = [...readRecordFile(record, { definition: spec }, { withText: false })].flatMap((r) => r.message.content).filter((b) => b.name === 'Write');
    assert.deepEqual(scan.map((b) => b.time || null), [new Date(at(7)).toISOString(), null]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/*
 * The same from the apps' own records: a scan of VS Code with Copilot Chat and Roo Code, and
 * Cursor and Antigravity beside it, all at work on one file within a few minutes.
 */
test('Cursor, Antigravity and two extensions in VS Code: told from each one’s own times', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-at-once-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'shop');
  const support = path.join(home, 'Library', 'Application Support');
  const iso = (m) => new Date(at(m)).toISOString();
  const put = (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  const store = (p, table, rows) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const db = new DatabaseSync(p);
    db.exec(`CREATE TABLE ${table} (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)`);
    for (const [k, v] of rows) db.prepare(`INSERT INTO ${table} (key, value) VALUES (?, ?)`).run(k, JSON.stringify(v));
    db.close();
  };
  const cart = path.join(project, 'cart.js');
  const theme = path.join(project, 'theme.css');
  put(cart, 'x');
  put(theme, 'x');
  const folder = JSON.stringify({ folder: pathToFileURL(project).href });
  const bucket = '0f1e2d3c4b5a69788796a5b4c3d2e1f0';

  // Copilot Chat, asked at 0, its two edits at 1 and 6
  const id = '44444444-4444-4444-8444-444444444444';
  const edit = (n, file) => ({ id: n, name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: file, oldString: 'a', newString: 'b' }) });
  const done = (n, m) => ({ kind: 'toolInvocationSerialized', toolId: 'copilot_replaceString', toolCallId: n, isComplete: true, startedAt: at(m), completedAt: at(m) });
  const swap = { kind: 'textEditGroup', uri: { scheme: 'file', path: (process.platform === 'win32' ? '/' : '') + cart.replace(/\\/g, '/') }, edits: [[{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }, text: 'b' }], []], done: true };
  put(path.join(support, 'Code', 'User', 'workspaceStorage', bucket, 'workspace.json'), folder);
  put(path.join(support, 'Code', 'User', 'workspaceStorage', bucket, 'chatSessions', `${id}.json`), JSON.stringify({ version: 3, sessionId: id, creationDate: T0, requests: [{ requestId: 'r', timestamp: at(0), message: { text: 'Sketch the cart' }, response: [done('a', 1), swap, done('b', 6), swap], result: { metadata: { toolCallRounds: [{ toolCalls: [edit('a', cart), edit('b', cart)] }] } } }] }));
  // Roo Code, one edit at 3; and the theme on its own, long after
  const task = '55555555-4444-4444-8444-444444444444';
  const roo = path.join(support, 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'tasks', task);
  const call = (m, n, name, input) => [{ role: 'assistant', ts: at(m), content: [{ type: 'tool_use', id: n, name, input }] }, { role: 'user', ts: at(m), content: [{ type: 'tool_result', tool_use_id: n, content: 'ok' }] }];
  const says = (m, text) => ({ role: 'user', ts: at(m), content: [{ type: 'text', text: `<user_message>\n${text}\n</user_message>` }] });
  put(path.join(roo, 'api_conversation_history.json'), JSON.stringify([says(2, 'Round the total'), ...call(3, 't1', 'write_to_file', { path: 'cart.js', content: 'a' }), says(200, 'Soften the theme'), ...call(201, 't2', 'write_to_file', { path: 'theme.css', content: 'a' })]));
  put(path.join(roo, 'history_item.json'), JSON.stringify({ id: task, ts: at(2), task: 'Round the total', workspace: project }));
  // Cursor, one edit at 4
  const user = path.join(support, 'Cursor', 'User');
  put(path.join(user, 'workspaceStorage', bucket, 'workspace.json'), folder);
  store(path.join(user, 'workspaceStorage', bucket, 'state.vscdb'), 'ItemTable', [['composer.composerData', { allComposers: [{ composerId: 'chat-1', createdAt: at(3), lastUpdatedAt: at(4) }] }]]);
  store(path.join(user, 'globalStorage', 'state.vscdb'), 'cursorDiskKV', [
    ['composerData:chat-1', { composerId: 'chat-1', createdAt: at(3), fullConversationHeadersOnly: [{ bubbleId: 'b0', type: 1 }, { bubbleId: 'b1', type: 2 }] }],
    ['bubbleId:chat-1:b0', { bubbleId: 'b0', type: 1, createdAt: iso(3), text: 'Name the cart' }],
    ['bubbleId:chat-1:b1', { bubbleId: 'b1', type: 2, createdAt: iso(4), toolFormerData: { name: 'write', status: 'completed', rawArgs: JSON.stringify({ file_path: cart, contents: 'a\n' }) } }]
  ]);
  // Antigravity, one edit at 5, and the theme an hour before Roo Code's
  const step = (i, m, x) => JSON.stringify({ step_index: i, created_at: iso(m), status: 'DONE', ...x });
  const change = (i, m, file) => step(i, m, { source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'replace_file_content', args: { TargetFile: file, StartLine: 1, EndLine: 1, ReplacementContent: 'a' } }] });
  put(path.join(home, '.gemini', 'antigravity', 'brain', '22222222-2222-4222-8222-222222222222', '.system_generated', 'logs', 'transcript_full.jsonl'), [
    step(0, 4, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Fit the cart to a phone</USER_REQUEST>' }), change(1, 5, cart), change(2, 140, theme)
  ].join('\n') + '\n');

  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });
  try {
    await service.scanAndAnalyze({ bundlePath: 'atlas-known:vscode', editorPeerApps: ['cursor', 'antigravity'] });
    // Without its prompts nothing of Cursor's chat database is read, so what it changed is not known
    for (const [peerPrompts, apps] of [[['cursor', 'antigravity'], ['Antigravity', 'Cursor', 'GitHub Copilot', 'Roo Code']], [[], ['Antigravity', 'GitHub Copilot', 'Roo Code']]]) {
      const net = await service.promptNetwork({ projectKey: 'latest', peerPrompts });
      const of = (name) => net.files.findIndex((f) => f.name.endsWith(name));
      const once = net.files[of('cart.js')].atOnce;
      assert.deepEqual(once?.apps.map((a) => net.apps[a].name).sort(), apps);
      assert.deepEqual(once.loose, [], 'each one recorded when it made its change');
      // Of these only Copilot Chat's lines are recorded in a way read here
      assert.match(unplacedText(net, of('cart.js')), /^Which lines .* changed is not known here/);
      assert.deepEqual(net.files[of('cart.js')].unplaced.map((a) => net.apps[a].name).sort(), apps.filter((a) => a !== 'GitHub Copilot'));
      assert.equal(net.files[of('theme.css')].atOnce, undefined, 'one after the other');
    }
  } finally {
    service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
