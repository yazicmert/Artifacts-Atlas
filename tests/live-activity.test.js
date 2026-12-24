import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LiveActivity, LIVE_FILE, WORKING_MS } from '../src/monitoring/live-activity.js';
import { recordMatcher } from '../src/monitoring/record-paths.js';
import { PlatformServices } from '../src/platform/platform-services.js';
import { createAtlasServer } from '../src/ui/server.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');
const SID = '11111111-2222-4333-8444-999999999999';
const put = (file, text = 'x\n') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, text);
};
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-live-')));
const until = async (what, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
    const got = what();
    if (got) return got;
  }
  return what();
};
const read = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, LIVE_FILE), 'utf8'));
  } catch {
    return null;
  }
};

test('a session record is told by its place and name, never by its ending alone', () => {
  const root = temp();
  try {
    const platformServices = new PlatformServices({ homeDir: root, platform: 'darwin' });
    const of = (app) => {
      const match = recordMatcher({ folders: [], bundleId: null, ...app }, { platformServices });
      return (...parts) => match(path.join(root, ...parts));
    };
    fs.mkdirSync(path.join(root, '.claude', 'projects'), { recursive: true });
    const claude = of({ name: 'Claude Code', adapterId: 'claude-code' });
    const own = claude('.claude', 'projects', 'shop', `${SID}.jsonl`);
    assert.ok(own.session);
    assert.equal(claude('.claude', 'projects', 'shop', SID, 'subagents', 'agent-1.jsonl').session, own.session, "a subagent's record is its session's");
    assert.notEqual(claude('.claude', 'projects', 'shop', 'other.jsonl').session, own.session);
    for (const no of [['.claude', 'history.jsonl'], ['.claude', 'projects', 'shop', SID, 'tool-results', 'a.jsonl'], ['.claude', 'projects', 'shop', 'memory.md'], ['shop', 'data.jsonl']]) assert.equal(claude(...no), null, no.join('/'));
    const codex = of({ name: 'Codex', adapterId: 'codex-cli' });
    assert.ok(codex('.codex', 'sessions', '2026', '10', '01', `rollout-2026-10-01T10-00-00-${SID}.jsonl`));
    assert.equal(codex('.codex', 'log', 'codex.jsonl'), null);
    const cursor = of({ name: 'Cursor', adapterId: 'cursor-ide' });
    assert.ok(cursor('.cursor', 'projects', 'shop', 'agent-transcripts', SID, `${SID}.jsonl`));
    assert.equal(cursor('.cursor', 'projects', 'shop', 'terminals', '1.jsonl'), null);
    // By a definition; one database holds many sessions, and writes beside itself first
    const opencode = of({ name: 'OpenCode', adapterId: 'generic-macos-app' });
    assert.deepEqual(opencode('.local', 'share', 'opencode', 'opencode.db-wal'), { session: null });
    assert.equal(opencode('.local', 'share', 'opencode', 'log', 'opencode.log'), null);
    const data = path.join(root, 'Library', 'Application Support', 'Code');
    const code = of({ name: 'Visual Studio Code', adapterId: 'generic-macos-app', folders: [data] });
    assert.ok(code('Library', 'Application Support', 'Code', 'User', 'workspaceStorage', 'a1', 'chatSessions', `${SID}.json`));
    assert.equal(code('Library', 'Application Support', 'Code', 'User', 'settings.json'), null);
    // Its files have the same name in every task's folder: two tasks are two sessions
    const cline = of({ name: 'Cline', adapterId: 'generic-macos-app', folders: [data] });
    const task = (id, name = 'api_conversation_history.json') => cline('Library', 'Application Support', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'tasks', id, name)?.session;
    assert.ok(task('1765400000000') && task('1765400000001'));
    assert.notEqual(task('1765400000000'), task('1765400000001'));
    // Its database holds what the person typed in the terminal too: that says nothing of an agent
    const warp = of({ name: 'Warp', adapterId: 'generic-macos-app' });
    for (const dir of [['.warp'], ['Library', 'Application Support', 'dev.warp.Warp-Stable'], ['Library', 'Group Containers', '2BBY89MBSN.dev.warp', 'Library', 'Application Support', 'dev.warp.Warp-Stable']]) assert.equal(warp(...dir, 'warp.sqlite'), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** Watching without the system's notices, so what is told and when is certain. */
function byHand(root, over = {}) {
  const heard = [];
  let now = over.startAt ?? Date.now();
  const live = new LiveActivity({
    apps: [{ name: 'Claude Code', folders: [path.join(root, 'app')], isRecord: (f) => (f.endsWith('.jsonl') ? { session: path.basename(f) } : null) }, { name: 'ChatGPT', folders: [path.join(root, 'other')], isRecord: () => null, left: true }],
    dataDir: path.join(root, 'data'),
    now: () => now,
    watch: (folder, _options, listener) => {
      heard.push(listener);
      return { on() {}, close() {} };
    },
    ...over
  });
  const wrote = (...names) => {
    for (const name of names) {
      put(path.join(root, 'app', name));
      heard[0]('change', name);
    }
    live.look();
  };
  return { live, wrote, heard, tick: (ms) => (now += ms) };
}

test('an app is at work while its record is written; files are counted once, and only names, times and counts are kept', () => {
  const root = temp();
  try {
    for (const dir of ['app', 'other', 'data']) fs.mkdirSync(path.join(root, dir));
    put(path.join(root, 'app', 'old.txt'));
    const { live, wrote, heard, tick } = byHand(root);
    assert.equal(heard.length, 1, 'one left to the window is not watched');
    assert.deepEqual(live.view().apps.map((a) => [a.name, a.watched]), [['Claude Code', true], ['ChatGPT', false]]);
    wrote('cache.bin');
    assert.equal(live.view().apps[0].recordAt, null, 'a file that is no record says nothing about work');
    wrote('SECRET_NAME.jsonl', 'b.jsonl', 'cache.bin');
    const at = live.view();
    assert.deepEqual([at.apps[0].recordAt, at.apps[0].sessions, at.apps[0].files], [at.at, 2, 3]);
    assert.equal(read(path.join(root, 'data')).apps[0].sessions, 2, 'written at once when an app starts');
    assert.equal(fs.readFileSync(path.join(root, 'data', LIVE_FILE), 'utf8').includes('SECRET_NAME'), false);
    tick(WORKING_MS + 1000);
    wrote('b.jsonl');
    assert.equal(live.view().apps[0].sessions, 1);
    // Named by the system but gone, empty, or laid beside a database by who reads it
    const before = live.view().apps[0].files;
    fs.writeFileSync(path.join(root, 'app', 'empty.jsonl'), '');
    put(path.join(root, 'app', 'x.db-shm'));
    for (const name of ['gone.jsonl', 'empty.jsonl', 'x.db-shm', null]) heard[0]('rename', name);
    live.look();
    assert.equal(live.view().apps[0].files, before);
    live.close();
    assert.equal(fs.existsSync(path.join(root, 'data', LIVE_FILE)), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the next one to look takes over when it was last at work, for a short time, and counts its own files', () => {
  const root = temp();
  try {
    for (const dir of ['app', 'data']) fs.mkdirSync(path.join(root, dir));
    const first = byHand(root);
    first.wrote('a.jsonl');
    const { recordAt } = first.live.view().apps[0];
    first.live.close();
    const next = byHand(root);
    assert.deepEqual([next.live.view().apps[0].recordAt, next.live.view().apps[0].files], [recordAt, 0]);
    next.live.close();
    const late = byHand(root, { startAt: Date.now() + 3600000 });
    assert.equal(late.live.view().apps[0].recordAt, null);
    late.live.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('off until the user turns it on; the window looks while it is open, the command after it, and nothing is read out', async () => {
  const root = temp();
  const home = path.join(root, 'home');
  const dataDir = path.join(root, 'data');
  const record = path.join(home, '.claude', 'projects', 'shop', `${SID}.jsonl`);
  const line = JSON.stringify({ type: 'user', sessionId: SID, cwd: path.join(home, 'shop'), timestamp: '2026-10-01T10:00:00Z', message: { role: 'user', content: 'SECRET_PROMPT' } }) + '\n';
  put(record, line);
  const atlas = createAtlasServer({ dataDir, homeDir: home, platform: 'darwin', applicationDirs: [path.join(root, 'apps')], menuSummaryDelayMs: 0, liveDelayMs: 0, scheduledDeletions: false, updateFetch: async () => { throw new Error('offline'); } });
  let child = null;
  try {
    await new Promise((r) => atlas.server.listen(0, '127.0.0.1', r));
    const call = async (p, body) => {
      const res = await fetch(`http://127.0.0.1:${atlas.server.address().port}${p}`, { method: body ? 'POST' : 'GET', headers: { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      return { status: res.status, ...(await res.json()) };
    };
    await call('/api/scan/start', { bundlePath: 'atlas-known:claude' });
    await call('/api/settings/menu-bar', { on: true });
    await until(() => fs.existsSync(path.join(dataDir, 'menu-summary.json')));
    assert.equal((await call('/api/bootstrap')).live, false);
    assert.equal(read(dataDir), null, 'nothing is watched before the user asks');
    assert.equal((await call('/api/settings/live', { on: 'yes' })).status, 400);
    assert.deepEqual((await call('/api/settings/live', { on: true })).left, []);
    assert.equal(read(dataDir).apps[0].name, 'Claude Code');
    // Notices start a moment after the system was asked for them
    const seen = await until(() => {
      put(record, line);
      return read(dataDir)?.apps[0].recordAt;
    });
    assert.ok(seen, 'its record was written, so it is at work');
    assert.equal(read(dataDir).apps[0].sessions, 1);
    assert.equal(await until(() => JSON.parse(fs.readFileSync(path.join(dataDir, 'menu-summary.json'), 'utf8')).live), true, 'the app that shows the summary reads it there');
    const text = fs.readFileSync(path.join(dataDir, LIVE_FILE), 'utf8');
    for (const never of ['SECRET', SID, 'shop', root]) assert.equal(text.includes(never), false, never);

    // Scanning another app adds it; scanning one again changes nothing and starts no new count
    put(path.join(home, '.codex', 'sessions', '2026', '10', '01', `rollout-2026-10-01T10-00-00-${SID}.jsonl`), '{}\n');
    await call('/api/scan/start', { bundlePath: 'atlas-known:codex' });
    const { since: both } = await until(() => read(dataDir)?.apps.length === 2 && read(dataDir));
    await call('/api/scan/start', { bundlePath: 'atlas-known:claude' });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(read(dataDir).since, both);

    await call('/api/settings/live', { on: false });
    assert.equal(read(dataDir), null, 'turned off, it is gone at once');
    await call('/api/settings/live', { on: true });
    // Without the summary there is nowhere to show it
    await call('/api/settings/menu-bar', { on: false });
    assert.equal(read(dataDir), null);
    await call('/api/settings/menu-bar', { on: true });
    assert.ok(read(dataDir));
    await atlas.shutdown();

    child = spawn(process.execPath, ['--no-warnings', CLI, 'live', '--data-dir', dataDir, '--home', home, '--watch-stdin'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const exit = new Promise((r) => child.on('exit', r));
    const since = read(dataDir).since;
    await until(() => read(dataDir)?.since > since);
    const files = await until(() => {
      put(record, line);
      return read(dataDir)?.apps[0].files;
    });
    assert.equal(files, 1);
    child.stdin.end();
    assert.equal(await exit, 0, 'it ends with the app');

    // Turned off: the command has nothing to do
    const settings = path.join(dataDir, 'settings.json');
    fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, 'utf8')), live: false }));
    const off = spawn(process.execPath, ['--no-warnings', CLI, 'live', '--data-dir', dataDir, '--home', home, '--watch-stdin'], { stdio: 'pipe' });
    assert.equal(await new Promise((r) => off.on('exit', r)), 3);
  } finally {
    child?.kill();
    await atlas.shutdown().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
