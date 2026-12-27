import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTurns, buildWrapped, numbersOnly, analyzeSessionFlow } from '../src/insights/prompt-flow.js';
import { buildPromptNetwork, pathOfCalls, withoutWorktree } from '../src/insights/prompt-network.js';
import { shellCommandKinds, shellCommandRuns, shellFileReads, shellMarkdownReads } from '../src/provenance/shell-outputs.js';
import { networkPage, promptNeighbours, fileNeighbours, pathReturns, PROMPTS_PER_PAGE } from '../src/ui/public/network/model.js';
import { agentText, pathPartText } from '../src/ui/public/network/notes.js';
import { latestNotes } from '../src/ui/public/network-latest.js';
import { createAtlasServer } from '../src/ui/server.js';

/*
 * The network of prompts and files: what each prompt looked at and changed, from what the
 * app's records say. None of the text below may come out of it.
 */
const NEVER = ['SECRET_COMMAND', 'SECRET_OUTPUT', 'SECRET_LINE', 'SECRET_CONTENT', 'SECRET_REPLY'];
const SID = '11111111-2222-4333-8444-666666666666';
const at = (min) => new Date(Date.UTC(2026, 10, 1, 10, min)).toISOString();

function transcript(project) {
  const f = (...p) => path.join(project, ...p);
  const base = { sessionId: SID, cwd: project };
  const prompt = (min, id, text) => ({ ...base, type: 'user', promptId: id, timestamp: at(min), origin: { kind: 'human' }, message: { role: 'user', content: text } });
  const call = (min, id, name, input) => ({ ...base, type: 'assistant', timestamp: at(min), message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET_REPLY' }, { type: 'tool_use', id, name, input }] } });
  const result = (min, promptId, id, extra = {}, isError = false) => ({ ...base, type: 'user', promptId, timestamp: at(min), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'SECRET_OUTPUT' }] }, ...extra });
  const diff = (files, lines) => ({ toolUseResult: { stdout: 'SECRET_OUTPUT', bashEditDiff: { files: files.map((p) => ({ filePath: p, hunks: [{ lines: ['+SECRET_LINE'] }] })), moreFiles: 0, changedFiles: files, changedLines: lines } } });
  const main = [
    prompt(0, 'p1', 'Add a login page'),
    call(1, 'c1', 'Read', { file_path: f('src', 'app.js') }),
    result(1, 'p1', 'c1'),
    call(2, 'c2', 'Write', { file_path: f('src', 'login.js'), content: 'SECRET_CONTENT\nline' }),
    result(2, 'p1', 'c2'),
    // A command the app says changed two files; its text names neither
    call(3, 'c3', 'Bash', { command: 'node SECRET_COMMAND && cat src/theme.css' }),
    result(3, 'p1', 'c3', diff([f('src', 'app.js'), f('src', 'routes.js')], [{ added: 3, removed: 1 }, { added: 5, removed: 0 }])),
    prompt(10, 'p2', 'The button is wrong'),
    // A failed edit and a file that could not be read
    call(11, 'c4', 'Edit', { file_path: f('src', 'never.js'), old_string: 'a', new_string: 'SECRET_CONTENT' }),
    result(11, 'p2', 'c4', {}, true),
    call(12, 'c5', 'Edit', { file_path: f('src', 'login.js'), old_string: 'a', new_string: 'SECRET_CONTENT' }),
    result(12, 'p2', 'c5'),
    // The end of a background task is not the person's prompt: what it leads to is p2's
    { ...prompt(20, 'auto', 'done'), origin: { kind: 'task-notification' } },
    call(21, 'c6', 'Bash', { command: 'sed -n 1,5p src/routes.js /etc/hosts.conf; grep -e a.b -n' }),
    result(21, 'auto', 'c6'),
    prompt(30, 'p3', 'Thanks')
  ];
  // A subagent the first prompt started, in a worktree, still at work after the second prompt
  const copy = f('.claude', 'worktrees', 'agent-1', 'src', 'theme.css');
  const sub = [
    { ...prompt(4, 'p1', 'SECRET_COMMAND do it'), isSidechain: true },
    { ...call(12, 's1', 'Edit', { file_path: copy, old_string: 'a', new_string: 'SECRET_CONTENT' }), isSidechain: true },
    { ...result(12, 'p1', 's1'), isSidechain: true }
  ];
  return { main, sub };
}

function madeHome() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-network-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'shop');
  for (const n of ['app.js', 'login.js', 'theme.css']) {
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.writeFileSync(path.join(project, 'src', n), 'x');
  }
  const { main, sub } = transcript(project);
  const dir = path.join(home, '.claude', 'projects', project.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(path.join(dir, SID, 'subagents'), { recursive: true });
  const file = path.join(dir, `${SID}.jsonl`);
  fs.writeFileSync(file, main.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, SID, 'subagents', 'agent-1.jsonl'), sub.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return { root, home, project, file };
}

const nameIn = (project) => (p) => path.relative(project, p).split(path.sep).join('/');

test('prompt network: each prompt with what it looked at and changed, and nothing else', async () => {
  const { root, project, file } = madeHome();
  try {
    const wrapped = await buildWrapped([{ id: 's', externalSessionId: SID, sourcePath: file }], { withLinks: true });
    wrapped.sessions[0].project = { name: 'shop', path: project };
    const net = buildPromptNetwork(wrapped.sessions, { nameOf: nameIn(project), statusOf: (p) => (fs.existsSync(p) ? 'kept' : 'gone') });
    const shown = net.prompts.map((p) => ({ text: p.text, files: Object.fromEntries(p.files.map((l) => [net.files[l.file].name, l])) }));
    assert.deepEqual(shown.map((p) => p.text), ['Add a login page', 'The button is wrong'], 'a prompt without files is only counted');

    const [first, second] = shown;
    assert.deepEqual(Object.keys(first.files).sort(), ['src/app.js', 'src/login.js', 'src/routes.js', 'src/theme.css']);
    // The app's own list of what the command changed, with the lines
    assert.equal(first.files['src/routes.js'].changed, 1);
    assert.equal(first.files['src/routes.js'].lines, 5);
    assert.ok(first.files['src/app.js'].changed && first.files['src/app.js'].read);
    // The subagent's edit belongs to the prompt that started it, and its worktree's copy is the project's file
    assert.equal(first.files['src/theme.css'].changed, 1);

    // A failed edit changed nothing; what followed an automatic message is the person's last prompt's
    assert.deepEqual(Object.keys(second.files).sort(), ['src/login.js', 'src/routes.js']);
    assert.equal(second.files['src/routes.js'].likely, true, 'named by a command only');
    assert.equal(second.files['src/login.js'].likely, false);

    // The second prompt changed the first one's file again and looked at another
    assert.equal(net.steps.length, 1);
    assert.deepEqual([net.steps[0].from, net.steps[0].to], [0, 1]);
    assert.deepEqual(net.steps[0].changed.map((i) => net.files[i].name), ['src/login.js']);
    assert.deepEqual(net.steps[0].read.map((i) => net.files[i].name), ['src/routes.js']);
    assert.equal(net.files.find((f) => f.name === 'src/routes.js').gone, true);
    assert.deepEqual({ prompts: net.numbers.prompts, changing: net.numbers.changing, cameBack: net.numbers.cameBack }, { prompts: 3, changing: 2, cameBack: 1 });

    // The path: its own calls in order; a subagent's are not among them, a failed edit changed nothing
    const way = (i) => net.prompts[i].path.parts.map((x) => [x.kind, x.failed, x.files.map((f) => net.files[f].name)]);
    assert.deepEqual(way(0), [['look', 0, ['src/app.js']], ['change', 0, ['src/login.js', 'src/app.js', 'src/routes.js']]]);
    assert.deepEqual(way(1), [['change', 1, ['src/login.js']], ['look', 0, ['src/routes.js']]]);
    assert.equal(net.prompts[1].path.ms, 10 * 60000);
    const all = JSON.stringify(net) + JSON.stringify(wrapped.sessions[0].links) + JSON.stringify(wrapped.sessions[0].calls);
    for (const word of NEVER) assert.ok(!all.includes(word), word);
    // What may be kept of a session holds no prompt and no link
    const kept = numbersOnly(wrapped.sessions[0]);
    assert.equal(kept.prompts, undefined);
    assert.equal(kept.links, undefined);
    assert.equal(kept.calls, undefined);
    // Nothing is collected unless the network is asked for
    assert.equal(analyzeSessionFlow(file, { sessionId: SID }).links, undefined);
    assert.equal(readTurns(file, { sessionId: SID }).links.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('prompt network: in another app\'s records a command gives Markdown files only', () => {
  const { root, project } = madeHome();
  try {
    const line = (type, payload, min) => JSON.stringify({ timestamp: at(min), type, payload });
    const file = path.join(root, 'rollout.jsonl');
    fs.writeFileSync(file, [
      line('session_meta', { id: SID, cwd: project }, 0),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Look around' }] }, 1),
      line('response_item', { type: 'function_call', name: 'exec_command', call_id: 'x1', arguments: JSON.stringify({ cmd: 'cat src/app.js notes.md', workdir: project }) }, 2)
    ].join('\n'));
    assert.deepEqual(readTurns(file, { withLinks: true }).links.map((l) => nameIn(project)(l.path)), ['notes.md']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('prompt network: files in much of the work are hubs and join no prompts', () => {
  const link = (turn, p, kind = 'changed') => ({ turn, path: path.resolve(`/p/${p}`), kind, how: 'tool', lines: 1, time: turn, subagent: false });
  const prompts = Array.from({ length: 20 }, (_, i) => ({ time: i, text: `prompt ${i}` }));
  const links = prompts.flatMap((_, i) => [link(i, 'version.json'), ...(i % 5 ? [link(i, `f${i}.js`)] : [])]).concat(link(19, 'f1.js'));
  const net = buildPromptNetwork([{ sessionId: 's', project: null, prompts, links }]);
  assert.deepEqual(net.files.filter((f) => f.hub).map((f) => f.name), ['version.json']);
  assert.equal(net.numbers.cameBack, 1, 'only through the file that is not a hub');
  assert.deepEqual(net.steps.map((s) => [s.from, s.to]), [[1, 19]]);

  // On the page: newest first, no hub drawn, and no prompt that has nothing to draw
  const page = networkPage(net, 0);
  assert.equal(page.prompts.length, PROMPTS_PER_PAGE);
  assert.equal(page.prompts[0], 19);
  assert.equal(page.onlyHubs, 4);
  assert.ok(page.files.every((i) => !net.files[i].hub));
  // Every prompt on a file's side, also for a hub; a prompt with what it built on
  assert.equal(fileNeighbours(net, net.files.findIndex((f) => f.hub)).changed.length, 20);
  assert.equal(promptNeighbours(net, 19).before[0].from, 1);
  assert.equal(promptNeighbours(net, 1).after[0].to, 19);

  // Only the latest are drawn; the numbers stay whole
  const cut = buildPromptNetwork([{ sessionId: 's', project: null, prompts, links }], { maxPrompts: 5 });
  assert.equal(cut.prompts.length, 5);
  assert.equal(cut.numbers.notShown, 15);
  assert.equal(cut.numbers.changing, 20);
  assert.equal(buildPromptNetwork([{ sessionId: 's', project: null, prompts, links }], { from: 15 }).numbers.prompts, 5);
});

test('files a command reads: names with an ending, never a number, a pattern or an option', () => {
  const cwd = path.resolve('/p');
  const reads = (c) => shellFileReads(c, cwd).map((p) => path.relative(cwd, p).split(path.sep).join('/')).sort();
  assert.deepEqual(reads('cat src/a.js b.css | grep -A 3 foo.bar'), ['b.css', 'src/a.js']);
  assert.deepEqual(reads("sed -e 's/a.b/c.d/' -n x.ts"), ['x.ts']);
  assert.deepEqual(reads('head -n 20 README; tail -c 1.5 log.txt'), ['log.txt']);
  assert.deepEqual(reads('cat $HOME/a.js *.js src/{a,b}.js'), []);
  assert.deepEqual(reads('rm a.js; node b.js; echo c.js'), []);
  assert.deepEqual(shellMarkdownReads('cat a.md b.js', cwd), [path.join(cwd, 'a.md')], 'Wrapped still sees Markdown only');
  assert.equal(withoutWorktree('/p/.claude/worktrees/x/src/a.js'), '/p/src/a.js');
  assert.equal(withoutWorktree('/p/.claude/worktrees/x'), '/p/.claude/worktrees/x');
});

test('the network endpoint: the project worked in last, names only, and the token', async () => {
  const { root, home, project } = madeHome();
  const dataDir = path.join(root, 'd');
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sb'), dataDir, platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'none')] });
  await new Promise((done) => atlas.server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${atlas.server.address().port}`;
  const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
  const get = (p) => fetch(base + p, { headers });
  const post = (p, body) => fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    assert.notEqual((await fetch(`${base}/api/prompt-network`)).status, 200, 'not without the token');
    await post('/api/permissions/home-folder-scan', { granted: true });
    assert.equal((await (await post('/api/scan/start', { bundlePath: 'atlas-known:claude' })).json()).ok, true);
    const res = await get('/api/prompt-network');
    const text = await res.text();
    const { network } = JSON.parse(text);
    assert.equal(network.projects[0].name, 'shop');
    assert.equal(network.projectId, network.projects[0].id);
    assert.equal(network.prompts.length, 2);
    assert.ok(network.files.some((f) => f.name === 'src/login.js'), 'names start inside the project');
    assert.ok(!text.includes(JSON.stringify(project).slice(1, -1)), 'no full path');
    for (const word of NEVER) assert.ok(!text.includes(word), word);
    const all = (await (await get('/api/prompt-network?project=all')).json()).network;
    assert.equal(all.projectId, null);
    assert.ok(all.files.some((f) => f.name === 'shop/src/login.js'));
    assert.equal((await get('/api/prompt-network?project=nope')).status, 404);
    // Kept nowhere: no prompt in anything the app wrote
    const state = await (await get('/api/bootstrap')).text();
    assert.ok(!state.includes('The button is wrong'));
    const files = fs.readdirSync(dataDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    for (const e of files) {
      const body = fs.readFileSync(path.join(e.parentPath, e.name)).toString('latin1');
      for (const word of [...NEVER, 'The button is wrong']) assert.ok(!body.includes(word), `${e.name}: ${word}`);
    }
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('the network opens on a project with files, not on a later chat without any', async () => {
  const { root, home, file } = madeHome();
  // A later chat in another project that names no file, and a later one only the history has
  const chat = path.join(home, 'Projects', 'chat');
  const old = path.join(home, 'Projects', 'old');
  const CHAT_ID = '22222222-2222-4333-8444-666666666666';
  const dir = path.join(path.dirname(path.dirname(file)), chat.replace(/[^A-Za-z0-9]/g, '-'));
  for (const d of [chat, old, dir]) fs.mkdirSync(d, { recursive: true });
  const line = { sessionId: CHAT_ID, cwd: chat, type: 'user', promptId: 'q1', timestamp: '2026-11-05T10:00:00.000Z', origin: { kind: 'human' }, message: { role: 'user', content: 'What is a closure?' } };
  fs.writeFileSync(path.join(dir, `${CHAT_ID}.jsonl`), JSON.stringify(line) + '\n');
  fs.writeFileSync(path.join(home, '.claude', 'history.jsonl'), JSON.stringify({ display: 'An older question', pastedContents: {}, timestamp: Date.parse('2026-11-06T10:00:00.000Z'), project: old, sessionId: '33333333-2222-4333-8444-666666666666' }) + '\n');
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sb'), dataDir: path.join(root, 'd'), platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'none')] });
  await new Promise((done) => atlas.server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${atlas.server.address().port}`;
  const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
  const network = async (q = '') => (await (await fetch(`${base}/api/prompt-network${q}`, { headers })).json()).network;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    await post('/api/permissions/home-folder-scan', { granted: true });
    assert.equal((await (await post('/api/scan/start', { bundlePath: 'atlas-known:claude' })).json()).ok, true);
    const first = await network();
    assert.deepEqual(first.projects.map((p) => p.name), ['old', 'chat', 'shop'], 'the list stays in the order of work');
    const idOf = (name) => first.projects.find((p) => p.name === name).id;
    assert.equal(first.projectId, idOf('shop'));
    assert.equal(first.prompts.length, 2);
    assert.equal(first.filledProject, null);
    // A project the user picks is shown as it is, with the way to one that has files
    const picked = await network(`?project=${idOf('chat')}`);
    assert.equal(picked.projectId, idOf('chat'));
    assert.equal(picked.numbers.prompts, 1);
    assert.equal(picked.prompts.length, 0);
    assert.equal(picked.onlyFromHistory, false);
    assert.deepEqual(picked.filledProject, { id: idOf('shop'), name: 'shop' });
    const deleted = await network(`?project=${encodeURIComponent(idOf('old'))}`);
    assert.equal(deleted.numbers.prompts, 1);
    assert.equal(deleted.onlyFromHistory, true);
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('what a command runs: tests, a build or a check by the command itself, never by a word in it', () => {
  const TABLE = [
    ['npm test 2>&1 | tail -5', ['test']], ['npm run test:unit', ['test']], ['CI=1 npx vitest run', ['test']], ['python3 -m pytest -q', ['test']], ['uv run pytest', ['test']],
    ['node --test tests/a.test.js', ['test']], ['swift build && swift test', ['build', 'test']], ['./gradlew clean build', ['build']], ['make', ['build']], ['make -j4 test', ['test']],
    ['tsc --noEmit', ['check']], ['npx tsc', ['build']], ['pnpm lint', ['check']], ['bash -lc "go test ./..."', ['test']], ['for f in a; do node --check $f; done', ['check']],
    ['git commit -m "npm test"', []], ['echo npm test', []], ['grep -rn pytest .', []], ['cat jest.config.js', []], ['npm i jest', []], ['npm run dev', []], ['npm test --help', []],
    ['cat <<E > a.sh\nnpm test\nE', []], ['constructor name', []], ['make constructor', []], ['$RUN test', []], ['', []], [null, []]
  ];
  for (const [command, kinds] of TABLE) assert.deepEqual(shellCommandKinds(command), kinds, String(command));
  assert.deepEqual(shellCommandKinds('npm test | Select-Object -Last 5', { powershell: true }), ['test']);
  assert.deepEqual(shellCommandKinds('if ($x) { npm test }', { powershell: true }), [], 'what only PowerShell understands is left out');
});

test('a run counts as told only where the way its command ended says how it went', () => {
  const told = ['npm test', 'npm test;', 'npm test > out.txt 2>&1', 'npm test && echo ok', 'npm test && cat a | tail', '(cd a && npm test)', 'cat a | npx jest', 'set -o pipefail; npm test | tail', 'set -euo pipefail\nnpm test | tail\necho done', 'bash -lc "npm test"'];
  const hidden = ['npm test | tail -5', 'npm test 2>&1 |& tail', 'npm test; echo done', 'npm test\necho done', 'npm test || true', 'npm test && a || b', 'npm test &', '! npm test', '(npm test) | tail', 'set -e; npm test && a; b', 'if npm test; then echo a; fi', 'bash -c "npm test | tail"', 'bash -c "npm test" | tail'];
  for (const c of told) assert.deepEqual(shellCommandRuns(c), { kinds: ['test'], untold: [], unclear: [] }, c);
  for (const c of hidden) assert.deepEqual(shellCommandRuns(c), { kinds: ['test'], untold: ['test'], unclear: [] }, c);
  // Without an error the tests had none; with one it may be the push
  for (const c of ['npm test && git push', 'npm test && (git push)', 'npm test && cat log | grep x', 'bash -c "npm test" && git push']) assert.deepEqual(shellCommandRuns(c), { kinds: ['test'], untold: [], unclear: ['test'] }, c);

  const call = (extra) => ({ kind: 'command', labels: ['test'], untold: [], read: [], changed: [], failed: false, time: null, ...extra });
  const { parts } = pathOfCalls([call({ failed: true }), call({ untold: ['test'] }), call({ untold: ['test'], failed: true }), call({}), call({ labels: ['build', 'test'], failed: true })], new Map());
  assert.deepEqual(parts.map((p) => [p.kind, p.calls, p.failed, p.untold || 0, p.mixed || 0]), [['test', 1, 1, 0, 0], ['test', 2, 0, 2, 1], ['test', 1, 0, 0, 0], ['build', 1, 0, 1, 1], ['test', 1, 1, 0, 0]]);
  assert.deepEqual(parts.map((p) => pathPartText(p)).map((t) => t.failed || t.untold || ''), ['ended with an error', 'results not recorded, one command ended with an error', '', 'result not recorded, its command ended with an error', 'ended with an error']);
  const push = { labels: ['test'], unclear: ['test'] };
  assert.deepEqual(pathOfCalls([call(push), call({ ...push, failed: true })], new Map()).parts.map((p) => [p.failed, p.untold || 0]), [[0, 0], [0, 1]]);
  assert.deepEqual(latestNotes({ path: { parts: parts.slice(0, 2) } }), ['Tests ended with an error, how a later run ended is not recorded']);
  assert.deepEqual(latestNotes({ path: { parts: [parts[0], parts[2]] } }), ['Tests ended with an error, a later run did not']);
  assert.deepEqual(latestNotes({ path: { parts: [parts[1]] } }), [], 'a run whose result is not known is no error');
});

test('what an agent did for a prompt is told under the call that started it, never its words', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-agent-')));
  const f = (n) => path.join(root, 'shop', n);
  const b = { sessionId: SID, cwd: path.join(root, 'shop') };
  const at = (m) => new Date(Date.UTC(2026, 10, 1, 10, m)).toISOString();
  const say = (m, promptId, text) => ({ ...b, type: 'user', promptId, timestamp: at(m), origin: { kind: 'human' }, message: { role: 'user', content: text } });
  const call = (m, id, name, input, x = {}) => ({ ...b, ...x, type: 'assistant', timestamp: at(m), message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET_REPLY' }, { type: 'tool_use', id, name, input }] } });
  const done = (m, promptId, id, toolUseResult, x = {}, bad = false) => ({ ...b, ...x, type: 'user', promptId, timestamp: at(m), toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'SECRET_OUTPUT', ...(bad ? { is_error: true } : {}) }] } });
  const ask = { description: 'SECRET_TASK', prompt: 'SECRET_TASK' };
  const its = { isSidechain: true, agentId: 'a1' };
  const main = [say(0, 'p1', 'Fix the cart'), call(1, 'c1', 'Agent', ask), done(9, 'p1', 'c1', { agentId: 'a1', status: 'completed', prompt: 'SECRET_TASK' }), call(10, 'c2', 'Agent', ask), done(11, 'p1', 'c2', { agentId: 'unknown' }), say(20, 'p2', 'More')];
  const sub = [
    { ...say(1, 'p1', 'SECRET_TASK'), ...its },
    // It began with a copy of the call that started it
    call(2, 'c1', 'Agent', ask, its),
    call(3, 's1', 'Read', { file_path: f('cart.js') }, its),
    call(4, 's2', 'Edit', { file_path: f('cart.js'), old_string: 'a', new_string: 'SECRET_CONTENT' }, its),
    call(5, 's3', 'Bash', { command: 'npm test # SECRET_COMMAND' }, its),
    done(5, 'p1', 's3', {}, its, true),
    call(6, 's4', 'Bash', { command: 'ls' }, its),
    call(7, 's5', 'WebFetch', { url: 'SECRET_URL' }, its),
    // Given more work by a later prompt: that is not this prompt's
    { ...say(21, 'p2', 'SECRET_TASK'), ...its },
    call(22, 's6', 'Edit', { file_path: f('later.js'), old_string: 'a', new_string: 'b' }, its)
  ];
  const file = path.join(root, `${SID}.jsonl`);
  fs.mkdirSync(path.join(root, SID, 'subagents'), { recursive: true });
  fs.writeFileSync(file, main.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(root, SID, 'subagents', 'agent-a1.jsonl'), sub.map((r) => JSON.stringify(r)).join('\n') + '\n');
  try {
    const wrapped = await buildWrapped([{ id: 's', externalSessionId: SID, sourcePath: file }], { withLinks: true });
    const net = buildPromptNetwork(wrapped.sessions.map((s) => ({ ...s, project: { name: 'shop', path: b.cwd } })), { nameOf: (p) => path.basename(p) });
    const [part, ...more] = net.prompts[0].path.parts;
    assert.equal(more.length, 0);
    assert.deepEqual([part.kind, part.calls, part.files.map((i) => net.files[i].name)], ['agent', 2, ['cart.js']]);
    assert.equal(agentText(part), 'They looked at one file · ran tests, which ended with an error · ran one other command · looked on the web · changed');
    assert.ok(!JSON.stringify(net).includes('SECRET'));
    assert.equal(agentText({ kind: 'agent', calls: 1, files: [] }), '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the path of a prompt: like steps together, a failed test apart, returns and an untested end', () => {
  const call = (kind, extra = {}) => ({ kind, labels: [], read: [], changed: [], failed: false, time: null, ...extra });
  const files = new Map(['/p/a.js', '/p/b.js', '/p/README.md'].map((f) => [f, {}]));
  const run = (failed = false) => call('command', { labels: ['test'], failed });
  const way = pathOfCalls([
    call('look', { read: ['/p/a.js'] }),
    call('command', { read: ['/p/b.js', '/elsewhere/word.like'] }),
    call('other'),
    call('change', { changed: ['/p/a.js'] }),
    run(true),
    run(false),
    // One command that changed a file and then tested it, and failed at the test
    call('command', { changed: ['/p/a.js'], labels: ['test'], failed: true }),
    call('command'),
    call('change', { changed: ['/p/b.js'] })
  ], files);
  assert.deepEqual(way.parts.map((p) => [p.kind, p.calls, p.failed, p.files]), [
    ['look', 2, 0, ['/p/a.js', '/p/b.js']], ['change', 1, 0, ['/p/a.js']], ['test', 1, 1, []], ['test', 1, 0, []], ['change', 1, 0, ['/p/a.js']], ['test', 1, 1, []], ['command', 1, 0, []], ['change', 1, 0, ['/p/b.js']]
  ]);
  assert.equal(way.other, 1);
  assert.equal(way.unchecked, true);
  assert.equal(pathOfCalls([call('change', { changed: ['/p/a.js'] }), run(), call('change', { changed: ['/p/README.md'] })], files).unchecked, false, 'a text needs no test');
  const back = pathReturns(way.parts);
  assert.deepEqual(back.back, [{ from: 1, to: 4 }]);
  assert.deepEqual([...back.again[4]], ['/p/a.js']);
  assert.deepEqual(pathPartText(way.parts[2]), { title: 'Ran tests', failed: 'ended with an error' });
  assert.deepEqual(pathPartText({ kind: 'command', calls: 3, failed: 1, files: [] }), { title: 'Ran 3 commands', failed: '1 of 3 ended with an error' });
});

test('the piece of work: the prompts that belong together, also one that named no file', () => {
  const prompt = (text, work, more = {}) => ({ time: null, text, work, correction: false, interrupted: false, ...more });
  const link = (turn, p) => ({ turn, path: p, kind: 'changed', how: 'tool', time: null, subagent: false, lines: 1 });
  const flow = { sessionId: 's', project: null, prompts: [prompt('Add a login', 0), prompt('It does not work', 0, { correction: true }), prompt('Now the footer', 1), prompt('What is a closure?', 2)], links: [link(0, '/p/a.js'), link(2, '/p/b.js')], calls: [] };
  const net = buildPromptNetwork([flow]);
  assert.deepEqual(net.prompts.map((p) => [p.text, p.work, p.correction]), [['Add a login', 0, false], ['It does not work', 0, true], ['Now the footer', null, false]]);
  assert.equal(net.numbers.shown, 2);
  assert.equal(networkPage(net).prompts.length, 2, 'the overview draws only prompts with a file');
  assert.equal(networkPage(net).onlyHubs, 0);
});

test('files changed are counted for the prompts that are counted, not for work shown without them', () => {
  const link = (turn, p) => ({ turn, path: p, kind: 'changed', how: 'tool', time: null, lines: 1, subagent: false });
  const flow = (sessionId, more, ...files) => ({ sessionId, project: null, prompts: [{ time: 1, text: sessionId, work: 0 }], links: files.map((f) => link(0, f)), calls: [], ...more });
  const { numbers } = buildPromptNetwork([flow('a', { app: { key: 'a', name: 'A' } }, '/p/a.js'), flow('b', { app: { key: 'b', name: 'B' }, unread: true }, '/p/b.js', '/p/c.js')]);
  assert.deepEqual([numbers.prompts, numbers.changing, numbers.filesChanged], [1, 1, 1]);
});

test('the first prompt of a chat has nothing to correct, whatever its words', async () => {
  const { root, file, project } = madeHome();
  try {
    const at = (m) => new Date(Date.UTC(2026, 11, 1, 9, m)).toISOString();
    const ask = (m, content) => ({ type: 'user', sessionId: SID, cwd: project, promptId: `q${m}`, timestamp: at(m), message: { role: 'user', content } });
    fs.writeFileSync(file, [ask(1, 'No, that is wrong'), ask(2, 'No, that is wrong')].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const wrapped = await buildWrapped([{ id: 's', externalSessionId: SID, sourcePath: file }], { withLinks: true });
    assert.deepEqual(wrapped.sessions[0].prompts.map((p) => p.correction), [false, true]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the path in a Codex record: a completed command and change, with an error the app recorded', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-path-codex-')));
  try {
    const p = path.join(root, 'app');
    const file = path.join(root, 'rollout-2026-11-01T10-00-00-11111111-2222-4333-8444-777777777777.jsonl');
    const line = (type, payload) => JSON.stringify({ timestamp: at(1), type, payload });
    fs.writeFileSync(file, [
      line('session_meta', { id: '11111111-2222-4333-8444-777777777777', cwd: p }),
      line('event_msg', { type: 'user_message', message: 'Fix the header' }),
      line('response_item', { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test -- SECRET_COMMAND'], workdir: p }) }),
      line('response_item', { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: 'SECRET_OUTPUT', metadata: { exit_code: 1 } }) }),
      line('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c2', input: `*** Begin Patch\n*** Update File: ${path.join(p, 'head.js')}\n@@\n+SECRET_LINE\n*** End Patch` })
    ].join('\n') + '\n');
    const flow = analyzeSessionFlow(file, { withLinks: true });
    const net = buildPromptNetwork([{ sessionId: 's', project: { name: 'app', path: p }, ...flow }], { nameOf: nameIn(p) });
    assert.deepEqual(net.prompts[0].path.parts.map((x) => [x.kind, x.failed]), [['test', 1], ['change', 0]]);
    assert.equal(net.prompts[0].path.unchecked, true);
    for (const word of NEVER) assert.ok(!(JSON.stringify(net) + JSON.stringify(flow.calls)).includes(word), word);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a file only "What It Knew" names is told as fully as the others, though its prompts are not shown', () => {
  const lib = path.join(path.sep, 'w', 'lib.js');
  const chat = (sessionId, start) => ({
    sessionId,
    project: { name: 'w', path: path.join(path.sep, 'w') },
    prompts: [{ time: start, text: `Ask ${sessionId}` }, { time: start + 1000, text: `Then ${sessionId}` }],
    links: [
      { turn: 0, path: lib, kind: 'read', how: 'tool', time: start },
      { turn: 1, path: path.join(path.sep, 'w', 'app.js'), kind: 'changed', how: 'tool', time: start + 1000, lines: 1 }
    ],
    calls: [],
    skillUses: []
  });
  const net = buildPromptNetwork([chat('one', 1e6), chat('two', 2e6), chat('three', 3e6)], { maxPrompts: 1 });
  const { file, n } = net.knowledge[0].reopened.find((r) => net.files[r.file].name === 'lib.js');
  assert.equal(n, 2);
  assert.ok(!net.prompts.some((p) => p.files.some((f) => f.file === file)), 'none of its prompts is shown');
  assert.equal(net.files[file].readBy, 3);
});
