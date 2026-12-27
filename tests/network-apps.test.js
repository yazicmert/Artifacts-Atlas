import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAtlasServer } from '../src/ui/server.js';
import { fileKeys } from '../src/service/project-files.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { stretchesOf, sharedProjects } from '../src/graph/peer-links.js';
import { peerAppsFor, peerAppOf } from '../src/discovery/peer-apps.js';
import { appWorktrees } from '../src/discovery/app-worktrees.js';
import { sceneNote, storyNote } from '../src/ui/public/network/notes.js';
import { fileStory, projectStory } from '../src/ui/public/network/stories.js';
import { laterText } from '../src/ui/public/network/words.js';

/*
 * Several apps in one network: where they changed the same files, in which order, and what is
 * shown of an app whose prompts the user did not allow.
 */
const MIN = 60000;
const T0 = Date.UTC(2026, 10, 1, 10);
const NEVER = ['SECRET_REPLY', 'SECRET_OUTPUT', 'SECRET_COMMAND', 'SECRET_CONTENT'];
const CLAUDE_SAYS = 'Build the cart page';
const CODEX_SAYS = 'Split the cart into functions';
const ANTIGRAVITY_SAYS = 'Make the cart fit a phone';

/** One flow as buildWrapped gives it: prompts [minute|null, text, [[file, minute|null, kind]]]. */
function flow(app, id, prompts, extra = {}) {
  const at = (m) => (m === null ? null : T0 + m * MIN);
  return {
    app: { key: app, name: app },
    sessionId: id,
    project: { name: 'shop', path: '/w/shop' },
    numbers: { startedAt: T0 },
    prompts: prompts.map(([m, text], i) => ({ time: at(m), text, work: i })),
    links: prompts.flatMap(([, , files], turn) => files.map(([p, m, kind = 'changed']) => ({ turn, path: `/w/shop/${p}`, kind, how: 'tool', time: at(m), lines: 3 }))),
    calls: [],
    ...extra
  };
}
const idOf = (net, name) => net.files.findIndex((f) => f.name === name);

test('where apps meet: every file more than one changed, in one row, by exactly which', () => {
  const net = buildPromptNetwork([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1], ['page.js', 1], ['own.js', 1]]]]),
    flow('Codex', 'b', [[10, 'two', [['cart.js', 11], ['page.js', 11], ['own.js', 12, 'read']]]]),
    flow('Antigravity', 'c', [[20, 'three', [['cart.js', 21]]]], { likely: true })
  ]);
  assert.deepEqual(net.meetings.map((m) => [m.apps.map((a) => net.apps[a].name), m.files.map((f) => net.files[f].name)]), [
    [['Claude Code', 'Codex', 'Antigravity'], ['cart.js']],
    [['Claude Code', 'Codex'], ['page.js']]
  ], 'a file another app only looked at is no meeting');
  assert.deepEqual(net.prompts[2].files.map((f) => f.likely), [true], 'a recognised record is likely, not recorded');
});

test('the story of the shared files: stretches by app, and what each took over from whom', () => {
  const H = 60;
  const net = buildPromptNetwork([
    flow('Claude Code', 'a', [[0, 'one', [['cart.js', 1], ['page.js', 1]]], [5, 'two', [['cart.js', 6], ['own.js', 6]]], [40, 'three', [['page.js', 41]]], [50 * H, 'late', [['cart.js', 50 * H]]]]),
    flow('Codex', 'b', [[30, 'four', [['cart.js', 31]]], [60, 'five', [['page.js', 61], ['cart.js', 61]]]]),
    flow('Cursor', 'c', [[null, 'no times', [['cart.js', null]]]])
  ]);
  const { scenes, undated, files, count, passes } = projectStory(net);
  const names = (list) => list.map((f) => net.files[f].name);
  assert.deepEqual(scenes.map((s) => [net.apps[s.app].name, s.entries.map((e) => net.prompts[e.prompt].text), s.took.map((t) => [net.apps[t.app].name, t.scene, names(t.files)]), s.gap === null ? null : laterText(s.gap)]), [
    // It went on with its own file beside the other app: still one stretch
    ['Claude Code', ['one', 'two', 'three'], [], null],
    ['Codex', ['four'], [['Claude Code', 0, ['cart.js']]], '25 minutes later'],
    ['Codex', ['five'], [['Claude Code', 0, ['page.js']]], '20 minutes later'],
    ['Claude Code', ['late'], [['Codex', 2, ['cart.js']]], '2 days later']
  ].map((x) => x));
  assert.deepEqual(undated.map((e) => net.prompts[e.prompt].text), ['no times'], 'without a time it has no place in the order');
  assert.deepEqual([names(files.map((f) => f.file)), files[0].passes, files[0].turns.map((a) => net.apps[a].name), count, passes], [['cart.js', 'page.js'], 2, ['Claude Code', 'Codex', 'Claude Code'], 2, 3]);
  assert.equal(sceneNote(net, scenes[0]), '12 lines changed');
  assert.deepEqual([0, 60000, 3 * 3600000, 40 * 3600000].map(laterText), ['right after', '1 minute later', '3 hours later', '2 days later']);
});

test('the order between apps is that of the changes, and is not told without both times', () => {
  // Claude Code was asked first and changed the file last
  const net = buildPromptNetwork([
    flow('Claude Code', 'a', [[0, 'slow', [['cart.js', 50]]]]),
    flow('Codex', 'b', [[10, 'quick', [['cart.js', 11]]]]),
    flow('Cursor', 'c', [[null, 'no times', [['cart.js', null]]]])
  ]);
  const said = (i) => net.prompts[i].text;
  assert.deepEqual(net.steps.map((s) => [said(s.from), said(s.to)]), [['quick', 'slow']]);
  const story = fileStory(net, idOf(net, 'cart.js'));
  assert.deepEqual(story.chapters.map((c) => [net.apps[c.app].name, c.entries.map((e) => said(e.prompt))]), [['Codex', ['quick']], ['Claude Code', ['slow']]]);
  assert.deepEqual(story.undated.map((e) => said(e.prompt)), ['no times']);
});

test('a file’s story: changes, a try that failed, what it ran after, and who took over', () => {
  const file = '/w/shop/cart.js';
  const call = (turn, kind, extra = {}) => ({ turn, kind, labels: [], read: [], changed: kind === 'change' ? [file] : [], failed: false, time: null, ...extra });
  const claude = flow('Claude Code', 'a', [[0, 'build', [['cart.js', 1]]], [90, 'again', []]]);
  claude.calls = [call(0, 'change'), call(0, 'command', { labels: ['test'], failed: true }), call(1, 'change', { failed: true })];
  claude.prompts[1].interrupted = true;
  const codex = flow('Codex', 'b', [[30, 'fix', [['cart.js', 31]]]]);
  codex.calls = [call(0, 'change'), call(0, 'command', { labels: ['test'] })];
  const net = buildPromptNetwork([claude, codex]);
  const story = fileStory(net, 0);
  assert.deepEqual(story.chapters.map((c) => net.apps[c.app].name), ['Claude Code', 'Codex', 'Claude Code']);
  assert.deepEqual(story.chapters.flatMap((c) => c.entries.map((e) => storyNote(net, e))), [
    'changed it, 3 lines · tests after it ended with an error',
    'changed it, 3 lines · then ran tests',
    'tried to change it, which ended with an error · you stopped it'
  ]);
  assert.equal(net.numbers.changing, 2, 'a try that failed changed nothing');
});

test('an app without its prompts: stretches of work, by session and half an hour', () => {
  const op = (sessionId, m, p, operationType = 'EDIT') => ({ sessionId, operationType, targetPath: p, timestamp: new Date(T0 + m * MIN).toISOString() });
  const list = stretchesOf([op('s', 0, '/w/a'), op('s', 5, '/w/b'), op('s', 6, '/w/a'), op('s', 90, '/w/a'), op('t', 5, '/w/a', 'LIKELY_EDIT'), op('t', 6, '/elsewhere/x'), op('s', 7, '/w/dist', 'SHELL_OUTPUT_DIR')], (p) => p.startsWith('/w/'));
  assert.deepEqual(list.map((s) => [s.sessionId, (s.time - T0) / MIN, s.files.map((f) => f.path)]), [['s', 0, ['/w/a', '/w/b']], ['s', 90, ['/w/a']], ['t', 5, ['/w/a']]]);
  assert.deepEqual(list.map((s) => s.files[0].likely), [false, false, true]);
});

/** A project Claude Code, Codex and Antigravity each changed `cart.js` in. */
function madeHome() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-meet-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'shop');
  const file = (n) => path.join(project, n);
  const at = (m) => new Date(T0 + m * MIN).toISOString();
  const write = (p, lines) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Array.isArray(lines) ? lines.map((l) => JSON.stringify(l)).join('\n') + '\n' : lines);
  };
  for (const n of ['cart.js', 'theme.css']) write(file(n), 'x');
  const b = { sessionId: 'aaaaaaaa-1111-4111-8111-111111111111', cwd: project };
  write(path.join(home, '.claude', 'projects', 'shop', `${b.sessionId}.jsonl`), [
    { ...b, type: 'user', timestamp: at(0), origin: { kind: 'human' }, message: { role: 'user', content: CLAUDE_SAYS } },
    { ...b, type: 'assistant', timestamp: at(1), message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET_REPLY' }, { type: 'tool_use', id: 'c1', name: 'Write', input: { file_path: file('cart.js'), content: 'SECRET_CONTENT' } }] } }
  ]);
  const id = '11111111-1111-4111-8111-111111111111';
  const event = (m, payload) => ({ timestamp: at(m), type: 'event_msg', payload });
  write(path.join(home, '.codex', 'sessions', '2026', '11', '01', `rollout-2026-11-01T10-00-00-${id}.jsonl`), [
    { timestamp: at(60), type: 'session_meta', payload: { id, cwd: project, thread_source: 'user', source: 'exec' } },
    event(60, { type: 'user_message', message: CODEX_SAYS }),
    event(62, { type: 'item_completed', item: { type: 'FileChange', id: 'e1', status: 'completed', changes: { [file('cart.js')]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+SECRET_CONTENT\n', move_path: null } } } }),
    event(63, { type: 'item_completed', item: { type: 'CommandExecution', id: 'e2', status: 'completed', exit_code: 0, command: ['/bin/bash', '-lc', 'echo SECRET_COMMAND'], aggregated_output: 'SECRET_OUTPUT' } })
  ]);
  const conv = '22222222-2222-4222-8222-222222222222';
  const step = (i, m, x) => ({ step_index: i, created_at: at(m), status: 'DONE', ...x });
  write(path.join(home, '.gemini', 'antigravity', 'brain', conv, '.system_generated', 'logs', 'transcript_full.jsonl'), [
    step(0, 120, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>${ANTIGRAVITY_SAYS}</USER_REQUEST>` }),
    step(1, 121, { source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'SECRET_REPLY', tool_calls: [{ name: 'replace_file_content', args: { TargetFile: file('cart.js'), ReplacementContent: 'SECRET_CONTENT' } }, { name: 'run_command', args: { CommandLine: 'ls', Cwd: project } }] })
  ]);
  return { root, home, project };
}

test('the window: another app’s prompts only after a yes of their own, and never again after a no', async () => {
  const { root, home } = madeHome();
  const dataDir = path.join(root, 'd');
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sb'), dataDir, platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'none')] });
  await new Promise((done) => atlas.server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${atlas.server.address().port}`;
  const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
  const call = async (p, body) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) })).json();
  const network = async () => {
    const text = JSON.stringify((await call('/api/prompt-network')).network);
    for (const word of NEVER) assert.ok(!text.includes(word), word);
    return { text, net: JSON.parse(text) };
  };
  const has = (text) => [CLAUDE_SAYS, CODEX_SAYS, ANTIGRAVITY_SAYS].map((w) => text.includes(w));
  try {
    await call('/api/permissions/home-folder-scan', { granted: true });
    const scan = () => call('/api/scan/start', { bundlePath: 'atlas-known:claude' });
    await scan();
    const alone = await network();
    assert.deepEqual([has(alone.text), alone.net.apps.length, alone.net.meetings], [[true, false, false], 1, []]);
    assert.deepEqual(alone.net.peers.map((p) => [p.key, p.included, p.prompts]), [['codex', false, false], ['antigravity', false, false]]);
    // Prompts cannot be allowed for an app that is not added
    await call('/api/peer-apps', { showPrompts: ['codex'] });
    await call('/api/peer-apps', { include: ['codex', 'antigravity'] });
    await scan();
    const silent = await network();
    assert.deepEqual(has(silent.text), [true, false, false]);
    assert.deepEqual(silent.net.meetings.map((m) => m.apps.map((a) => silent.net.apps[a].name)), [['Claude Code', 'Codex', 'Antigravity']]);
    assert.deepEqual(silent.net.prompts.map((p) => [p.unread, p.text === null]), [[false, false], [true, true], [true, true]]);
    assert.equal(silent.net.numbers.prompts, 1, 'a stretch of work is not counted as a prompt');
    await call('/api/peer-apps', { showPrompts: ['codex', '/etc'] });
    assert.deepEqual(has((await network()).text), [true, true, false]);
    await call('/api/peer-apps', { showPrompts: ['antigravity'] });
    const all = await network();
    assert.deepEqual(has(all.text), [true, true, true]);
    assert.deepEqual(all.net.prompts.map((p) => p.files.filter((f) => f.changed).map((f) => f.likely)), [[false], [false], [true]]);
    assert.ok(!all.text.includes(JSON.stringify(home).slice(1, -1)) || all.net.peers.some((p) => p.folder), 'only the offer names a folder');
    assert.ok(all.net.files.every((f) => !path.isAbsolute(f.name)));
    // Kept nowhere, and not part of the scan
    const state = JSON.stringify(await call('/api/bootstrap')) + JSON.stringify(await call('/api/wrapped'));
    assert.ok(!state.includes(CODEX_SAYS) && !state.includes(ANTIGRAVITY_SAYS));
    for (const e of fs.readdirSync(dataDir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile())) {
      const body = fs.readFileSync(path.join(e.parentPath, e.name)).toString('latin1');
      for (const word of [...NEVER, CLAUDE_SAYS, CODEX_SAYS, ANTIGRAVITY_SAYS]) assert.ok(!body.includes(word), `${e.name}: ${word}`);
    }
    await call('/api/peer-apps', { hidePrompts: ['codex'] });
    assert.deepEqual(has((await network()).text), [true, false, true]);
    // An app left out takes its yes with it
    await call('/api/peer-apps', { leaveOut: ['antigravity'] });
    await call('/api/peer-apps', { include: ['antigravity'] });
    await scan();
    assert.deepEqual(has((await network()).text), [true, false, false]);
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Antigravity among the other apps: its transcripts only, likely, and never a safer label', async () => {
  const { root, home, project } = madeHome();
  // An encoded conversation is not a place that is read
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity', 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'antigravity', 'conversations', '33333333-2222-4222-8222-222222222222.pb'), 'x');
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });
  try {
    const before = await service.scanAndAnalyze({ bundlePath: 'atlas-known:claude' });
    const ps = service.platformServices;
    const offered = peerAppsFor(before.application, ps).find((p) => p.key === 'antigravity');
    assert.deepEqual(offered.folders, [path.join(home, '.gemini', 'antigravity', 'brain')]);
    const after = await service.scanAndAnalyze({ bundlePath: 'atlas-known:claude', peerApps: ['antigravity'] });
    assert.equal(after.peers[0].sessions.length, 1);
    const pick = (s) => s.artifacts.find((a) => a.canonicalPath === path.join(project, 'cart.js'));
    assert.deepEqual([pick(after).cleanupClassification, pick(after).provenanceConfidence, pick(after).sessionIds], [pick(before).cleanupClassification, pick(before).provenanceConfidence, pick(before).sessionIds]);
    assert.deepEqual(pick(after).peers.map((p) => [p.name, p.basis]), [['Antigravity', 'likely']]);
    assert.match(pick(after).sharedDependencyIndicators.join(), /Likely made by a session of Antigravity: its record names it as written/);
    assert.equal(sharedProjects(after).projects[0].several.count, 1);
    // A scan of Antigravity can add the others; another app without an adapter cannot
    const its = await service.scanAndAnalyze({ bundlePath: 'atlas-known:gemini' });
    assert.equal(peerAppOf(its.application).key, 'antigravity');
    assert.deepEqual(peerAppsFor(its.application, ps).map((p) => p.key), ['claude-code', 'codex']);
    assert.deepEqual(peerAppsFor({ ...its.application, name: 'Zed', bundleId: null }, ps), []);
    await service.scanAndAnalyze({ bundlePath: 'atlas-known:gemini', peerApps: ['claude-code', 'codex'] });
    const net = await service.promptNetwork({ projectKey: 'latest', peerPrompts: ['codex'] });
    assert.deepEqual(net.meetings.map((m) => m.apps.map((a) => net.apps[a].name)), [['Antigravity', 'Claude Code', 'Codex']]);
    assert.deepEqual(net.prompts.map((p) => p.text), [null, CODEX_SAYS, ANTIGRAVITY_SAYS]);
  } finally {
    service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a project that holds another: work in the inner one is told there, never without the scanned app', async () => {
  const { root, home, project } = madeHome();
  // Claude Code was started in the home folder last, and wrote a file of its own there
  const b = { sessionId: 'bbbbbbbb-1111-4111-8111-111111111111', cwd: home };
  const at = (m) => new Date(T0 + m * MIN).toISOString();
  const lines = (name) => [
    { ...b, type: 'user', timestamp: at(300), origin: { kind: 'human' }, message: { role: 'user', content: 'Note it down' } },
    { ...b, type: 'assistant', timestamp: at(301), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'h1', name: 'Write', input: { file_path: name, content: 'x' } }] } }
  ].map((l) => JSON.stringify(l)).join('\n') + '\n';
  const record = path.join(home, '.claude', 'projects', 'home', `${b.sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(path.join(home, 'notes.md'), 'x');
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });
  const stops = async (state, folder, peerPrompts) => {
    const net = await service.promptNetwork({ projectKey: state.workspaces.find((w) => w.canonicalPath === folder).id, peerPrompts });
    return projectStory(net).scenes.map((s) => net.apps[s.app].name);
  };
  try {
    const everyone = ['Claude Code', 'Codex', 'Antigravity'];
    for (const [name, inHome] of [
      [path.join(home, 'notes.md'), []],
      // A file its session here changed too is a meeting here as well, told from its beginning
      [path.join(project, 'cart.js'), [...everyone, 'Claude Code']]
    ]) {
      fs.writeFileSync(record, lines(name));
      const state = await service.scanAndAnalyze({ bundlePath: 'atlas-known:claude', peerApps: ['codex', 'antigravity'] });
      for (const prompts of [[], ['antigravity'], ['codex', 'antigravity']]) {
        assert.deepEqual(await stops(state, home, prompts), inHome, `${path.basename(name)}, prompts of ${prompts}`);
        // Also what its session started in the home folder did in the project
        assert.deepEqual(await stops(state, project, prompts), inHome.length ? inHome : everyone);
      }
      const rows = sharedProjects(state).projects;
      assert.deepEqual(rows.filter((r) => r.path === home).map((r) => r.peerSessions), [], 'their sessions are the inner project’s');
    }
  } finally {
    service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('apps at work at the same time: a prompt is told in parts, and who took over from whom holds', () => {
  const net = buildPromptNetwork([
    // Asked first, and changed page.js again after Codex had
    flow('Claude Code', 'a', [[0, 'long', [['cart.js', 1], ['page.js', 2], ['page.js', 50]]]]),
    flow('Codex', 'b', [[10, 'short', [['page.js', 20], ['page.js', 25]]]])
  ]);
  const { scenes, files } = projectStory(net);
  const names = (list) => list.map((f) => net.files[f].name);
  assert.deepEqual(scenes.map((s) => [net.apps[s.app].name, names(s.files), s.took.map((t) => net.apps[t.app].name), s.gap && s.gap / MIN]), [
    ['Claude Code', ['page.js'], [], null],
    ['Codex', ['page.js'], ['Claude Code'], 18],
    ['Claude Code', ['page.js'], ['Codex'], 25]
  ]);
  assert.match(sceneNote(net, scenes[2]), /still the prompt from before/);
  assert.equal(files[0].passes, 2);
  const story = fileStory(net, idOf(net, 'page.js'));
  assert.deepEqual(story.chapters.map((c) => [net.apps[c.app].name, c.entries.length]), [['Claude Code', 1], ['Codex', 1], ['Claude Code', 1]]);
  assert.match(storyNote(net, story.chapters[2].entries[0]), /still the same prompt/);
});

test('without its prompts, a file an app wrote twice in one stretch keeps both times', () => {
  const op = (m) => ({ sessionId: 's', operationType: 'EDIT', targetPath: '/w/a', timestamp: new Date(T0 + m * MIN).toISOString() });
  assert.deepEqual(stretchesOf([op(0), op(20)]).map((s) => s.files.map((f) => f.times.map((t) => (t - T0) / MIN))), [[[0, 20]]]);
});

test('one file written two ways is one file: accents, case, a link to the folder, a worktree', async () => {
  const { root, home, project } = madeHome();
  const link = path.join(home, 'p');
  fs.symlinkSync(path.join(home, 'Projects'), link, 'junction');
  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });
  try {
    const keyOf = fileKeys(service.platformServices);
    const key = keyOf(path.join(project, 'cart.js'));
    for (const other of [path.join(link, 'shop', 'cart.js'), path.join(project, 'CART.js'), path.join(project, '.claude', 'worktrees', 'try', 'cart.js')]) assert.equal(keyOf(other), key, other);
    assert.equal(keyOf(path.join(link, 'shop', 'gone', 'x.js')), keyOf(path.join(project, 'gone', 'x.js')), 'also where nothing is any more');
    assert.equal(keyOf(path.join(project, '\u00d6dev', 'a.js')), keyOf(path.join(project, 'O\u0308dev', 'a.js')));
    assert.notEqual(keyOf(path.join(project, 'cart.ts')), key);
  } finally {
    service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('work in a worktree an app made is work on its project, where Git’s own files say so', async () => {
  const { root, home, project } = madeHome();
  const put = (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  // The project's Git folder and a worktree Codex made of it; a folder of that name Git does not list
  const tree = path.join(home, '.codex', 'worktrees', 'ab12', 'shop');
  const git = path.join(project, '.git', 'worktrees', 'shop');
  put(path.join(git, 'HEAD'), 'ref: refs/heads/try\n');
  put(path.join(git, 'commondir'), '../..\n');
  put(path.join(git, 'gitdir'), `${path.join(tree, '.git')}\n`);
  put(path.join(tree, '.git'), `gitdir: ${git}\n`);
  put(path.join(tree, 'cart.js'), 'x');
  const stray = path.join(home, '.codex', 'worktrees', 'cd34', 'shop');
  put(path.join(stray, '.git'), `gitdir: ${path.join(project, '.git', 'worktrees', 'gone')}\n`);
  const id = '44444444-1111-4111-8111-111111111111';
  const at = (m) => new Date(T0 + m * MIN).toISOString();
  const lines = [
    { timestamp: at(200), type: 'session_meta', payload: { id, cwd: tree, thread_source: 'user', source: 'exec' } },
    { timestamp: at(200), type: 'event_msg', payload: { type: 'user_message', message: 'Try it in a worktree' } },
    { timestamp: at(201), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', id: 'w1', status: 'completed', changes: { [path.join(tree, 'cart.js')]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b\n', move_path: null } } } } }
  ];
  put(path.join(home, '.codex', 'sessions', '2026', '11', '01', `rollout-2026-11-01T13-20-00-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  // A session Claude Code ran in a worktree of its own
  const own = path.join(project, '.claude', 'worktrees', 'side');
  put(path.join(own, 'theme.css'), 'x');
  const b = { sessionId: '55555555-1111-4111-8111-111111111111', cwd: own };
  put(path.join(home, '.claude', 'projects', 'shop-side', `${b.sessionId}.jsonl`), [
    { ...b, type: 'user', timestamp: at(300), origin: { kind: 'human' }, message: { role: 'user', content: 'Side work' } },
    { ...b, type: 'assistant', timestamp: at(301), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'c9', name: 'Write', input: { file_path: path.join(own, 'theme.css'), content: 'x' } }] } }
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');

  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });
  const told = (net) => net.prompts.map((p) => [p.text, p.files.filter((f) => f.changed).map((f) => net.files[f.file].name)]);
  try {
    assert.deepEqual([...appWorktrees([tree, path.join(tree, 'src'), stray, project], service.platformServices)], [[tree, project]]);
    const claude = { bundlePath: 'atlas-known:claude', peerApps: ['codex'] };
    const codex = { bundlePath: 'atlas-known:codex' };
    // Without the permission for dependency and Git folders no Git file is read
    await service.scanAndAnalyze(claude);
    let net = await service.promptNetwork({ projectKey: 'latest', peerPrompts: ['codex'] });
    assert.deepEqual(net.projects.map((p) => p.name), ['shop']);
    assert.deepEqual(told(net), [[CLAUDE_SAYS, ['cart.js']], [CODEX_SAYS, ['cart.js']], ['Side work', ['theme.css']]]);
    await service.scanAndAnalyze({ ...claude, scanScope: { dependencyFolders: true } });
    net = await service.promptNetwork({ projectKey: 'latest', peerPrompts: ['codex'] });
    assert.deepEqual(told(net), [[CLAUDE_SAYS, ['cart.js']], [CODEX_SAYS, ['cart.js']], ['Try it in a worktree', ['cart.js']], ['Side work', ['theme.css']]]);
    // Its lines are those of another copy
    assert.equal(net.files.find((f) => f.name === 'cart.js').lines?.runs.some((r) => r.prompt === 2) || false, false);
    const change = await service.promptChange({ sessionId: net.prompts[2].sessionId, turn: net.prompts[2].turn, file: net.files.find((f) => f.name === 'cart.js').key, peerPrompts: ['codex'] });
    assert.deepEqual(change.changes.map((c) => c.copy), [true]);
    // A scan of the app itself: one project, not one more for each worktree
    await service.scanAndAnalyze(codex);
    assert.equal((await service.promptNetwork({ projectKey: 'latest' })).projects.length, 2);
    await service.scanAndAnalyze({ ...codex, scanScope: { dependencyFolders: true } });
    net = await service.promptNetwork({ projectKey: 'latest' });
    assert.deepEqual(net.projects.map((p) => p.name), ['shop']);
    assert.deepEqual(told(net), [[CODEX_SAYS, ['cart.js']], ['Try it in a worktree', ['cart.js']]]);
    // Wrapped tells the same: the work under its project
    const wrapped = await service.wrappedView({});
    assert.deepEqual([...new Set(wrapped.sessions.map((x) => x.project?.path))], [project]);
  } finally {
    service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a scan of an editor: the apps beside it are asked about apart, never what comes with an extension', async () => {
  const { root, home, project } = madeHome();
  const id = '44444444-4444-4444-8444-444444444444';
  const ws = path.join(home, 'Library', 'Application Support', 'Code', 'User', 'workspaceStorage', '0f1e2d3c4b5a69788796a5b4c3d2e1f0');
  fs.mkdirSync(path.join(ws, 'chatSessions'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'workspace.json'), JSON.stringify({ folder: pathToFileURL(project).href }));
  const calls = [{ id: 'a', name: 'create_file', arguments: JSON.stringify({ filePath: path.join(project, 'cart.js'), content: 'SECRET_CONTENT' }) }];
  fs.writeFileSync(path.join(ws, 'chatSessions', `${id}.json`), JSON.stringify({ version: 3, sessionId: id, creationDate: T0, requests: [{ requestId: 'r', timestamp: T0 + 30 * MIN, message: { text: 'Sketch the cart' }, response: [{ kind: 'toolInvocationSerialized', toolId: 'copilot_x', toolCallId: 'a', isComplete: true }], result: { metadata: { toolCallRounds: [{ toolCalls: calls }] } } }] }));
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sb'), dataDir: path.join(root, 'd'), platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'none')] });
  await new Promise((done) => atlas.server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${atlas.server.address().port}`;
  const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
  const call = async (p, body) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) })).json();
  const scan = async (app) => (await call('/api/scan/start', { bundlePath: `atlas-known:${app}` })).state;
  const flags = (list) => list.map((p) => [p.key, p.included, p.offer]);
  const meetings = async () => {
    const { network } = await call('/api/prompt-network');
    return { said: JSON.stringify(network), apps: network.meetings.map((m) => m.apps.map((a) => network.apps[a].name)) };
  };
  try {
    await call('/api/permissions/home-folder-scan', { granted: true });
    // Added for a scan of Claude Code: no yes for a scan of the editor
    await scan('claude');
    await call('/api/peer-apps', { include: ['antigravity'], showPrompts: ['antigravity'] });
    const first = await scan('vscode');
    assert.equal(first.isEditor, true);
    assert.deepEqual(flags(first.peerApps), [['antigravity', false, true]], 'Claude Code and Codex are offered with their extension only');
    assert.deepEqual((await meetings()).apps, []);
    assert.deepEqual(flags((await call('/api/peer-apps', { include: ['antigravity'] })).peerApps), [['antigravity', false, false]], 'read from the next scan on');
    const second = await scan('vscode');
    assert.deepEqual(second.scan.peerApps.read, ['antigravity']);
    const silent = await meetings();
    assert.equal(silent.apps.length, 1);
    assert.ok(silent.apps[0].includes('Antigravity') && silent.apps[0].length === 2, String(silent.apps));
    assert.ok(!silent.said.includes(ANTIGRAVITY_SAYS), 'its prompts are asked for apart here too');
    await call('/api/peer-apps', { showPrompts: ['antigravity'] });
    assert.ok((await meetings()).said.includes(ANTIGRAVITY_SAYS));
    // Taken back here, it stays as it was for Claude Code
    await call('/api/peer-apps', { leaveOut: ['antigravity'] });
    assert.deepEqual((await scan('vscode')).scan.peerApps.read, []);
    assert.deepEqual((await scan('claude')).scan.peerApps.read, ['antigravity']);
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
