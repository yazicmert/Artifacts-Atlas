import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { createAtlasServer } from '../src/ui/server.js';
import { peerAppsFor } from '../src/discovery/peer-apps.js';
import { sharedProjects } from '../src/graph/peer-links.js';
import { summarizeScanForHistory } from '../src/graph/scan-history.js';
import { reportData, reportCsv } from '../src/graph/report.js';

const SECRET = 'SECRET-PROMPT-TEXT';
const DAY = 86400000;
const CODEX_ID = '11111111-1111-4111-8111-111111111111';

/**
 * One project Claude Code and Codex both worked in. By size: 1000 only Claude Code, 2000 only
 * Codex, 4000 both, 8000 neither, 16000 a dependency folder Claude Code's command installed,
 * 32000 a build Codex's command redirected into dist.
 */
function setup({ codexAgo = 3 * DAY } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-peers-')));
  const home = path.join(root, 'home');
  const cwd = path.join(home, 'work', 'shop');
  const file = (...p) => path.join(cwd, ...p);
  const write = (p, c) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof c === 'number' ? 'x'.repeat(c) : c);
  };
  write(file('src', 'claude.js'), 1000);
  write(file('src', 'codex.js'), 2000);
  write(file('src', 'both.js'), 4000);
  write(file('src', 'mine.js'), 8000);
  write(file('node_modules', 'x', 'index.js'), 16000);
  write(file('dist', 'out.js'), 32000);
  write(path.join(home, 'work', 'other', 'elsewhere.js'), 700);

  const at = (ago) => new Date(Date.now() - ago).toISOString();
  const lines = (list) => list.map((l) => JSON.stringify(l)).join('\n') + '\n';
  const base = { sessionId: 'claude-one', cwd };
  const call = (ago, name, input) => ({ ...base, timestamp: at(ago), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name, input }] } });
  const claude = path.join(home, '.claude', 'projects', 'shop', 'claude-one.jsonl');
  write(claude, lines([
    { ...base, timestamp: at(9 * DAY), type: 'user', message: { role: 'user', content: SECRET } },
    call(9 * DAY - 1000, 'Write', { file_path: file('src', 'claude.js'), content: 'x' }),
    call(9 * DAY - 2000, 'Write', { file_path: file('src', 'both.js'), content: 'x' }),
    call(9 * DAY - 3000, 'Bash', { command: 'npm install' })
  ]));
  const did = (ago, item) => ({ timestamp: at(ago), type: 'event_msg', payload: { type: 'item_completed', item } });
  const codex = path.join(home, '.codex', 'sessions', '2026', '11', '02', `rollout-2026-11-02T10-00-00-${CODEX_ID}.jsonl`);
  write(codex, lines([
    { timestamp: at(codexAgo + 5000), type: 'session_meta', payload: { id: CODEX_ID, cwd, thread_source: 'user', source: 'exec' } },
    did(codexAgo + 4000, { type: 'UserMessage', id: 'u', content: [{ type: 'text', text: SECRET }] }),
    did(codexAgo + 3000, { type: 'FileChange', id: 'e1', status: 'completed', changes: { [file('src', 'codex.js')]: { type: 'add', content: 'x\n' }, [file('src', 'both.js')]: { type: 'update', unified_diff: `@@ -1 +1 @@\n-a\n+${SECRET}\n`, move_path: null }, [path.join(home, 'work', 'other', 'elsewhere.js')]: { type: 'add', content: 'x\n' } } }),
    did(codexAgo, { type: 'CommandExecution', id: 'e2', status: 'completed', exit_code: 0, command: ['/bin/bash', '-lc', `echo ${SECRET} > dist/out.js`], cwd: pathToFileURL(cwd).href, aggregated_output: SECRET })
  ]));
  for (const [p, ago] of [[claude, 9 * DAY], [codex, codexAgo]]) fs.utimesSync(p, new Date(Date.now() - ago), new Date(Date.now() - ago));
  const services = [];
  const service = () => {
    const s = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, `i${services.length}.sqlite`), quarantineRoot: path.join(root, 'vault') });
    services.push(s);
    return s;
  };
  const scan = (app, options = {}) => service().scanAndAnalyze({ bundlePath: `atlas-known:${app}`, scanScope: { projectFolders: true, dependencyFolders: true }, ...options });
  return { root, home, cwd, codex, services, scan, done: () => { for (const s of services) s.sqliteStore.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}
const bytesOf = (p) => p?.bytes ?? null;
const listed = (state, name) => state.artifacts.find((a) => a.name === name);

test('PA1. A shared project is counted once and told apart, the same from either app', async () => {
  const env = setup();
  try {
    const a = sharedProjects(await env.scan('claude', { peerApps: ['codex'] }));
    assert.equal(a.projects.length, 1, 'the project only one of them recorded a session in is not shared');
    const [p] = a.projects;
    assert.deepEqual([p.name, p.sessions, p.peerSessions.codex], ['shop', 1, 1]);
    assert.deepEqual([bytesOf(p.own), bytesOf(p.peers.codex), bytesOf(p.several), bytesOf(p.none), p.bytes], [17000, 34000, 4000, 8000, 63000]);
    const b = sharedProjects(await env.scan('codex', { peerApps: ['claude-code'] }));
    const q = b.projects.find((r) => r.name === 'shop');
    assert.deepEqual([bytesOf(q.own), bytesOf(q.peers['claude-code']), bytesOf(q.several), bytesOf(q.none), q.bytes], [34000, 17000, 4000, 8000, 63000]);
  } finally {
    env.done();
  }
});

test('PA2. Without whole project folders only recorded files count, and the scan lists no more than before', async () => {
  const env = setup();
  try {
    const scope = { projectFolders: false, dependencyFolders: false };
    const alone = await env.scan('claude', { scanScope: scope });
    const paths = alone.artifacts.map((x) => x.canonicalPath).sort();
    const numbers = summarizeScanForHistory(alone);
    const together = await env.scan('claude', { scanScope: scope, peerApps: ['codex'] });
    assert.deepEqual(together.artifacts.map((x) => x.canonicalPath).sort(), paths);
    const after = summarizeScanForHistory(together);
    assert.deepEqual([after.scope, after.listedBytes, after.parts], [numbers.scope, numbers.listedBytes, numbers.parts], 'so earlier scans can still be compared');
    assert.equal(together.sessions.length, 1, 'the other app’s sessions are not sessions of this scan');
    const x = sharedProjects(together);
    const [p] = x.projects;
    assert.deepEqual([bytesOf(p.own), bytesOf(p.peers.codex), bytesOf(p.several), p.none, x.everyFile], [1000, 2000, 4000, null, false]);
  } finally {
    env.done();
  }
});

test('PA3. Not added, the other app is not read; an unknown key adds nothing', async () => {
  const env = setup();
  try {
    for (const peerApps of [undefined, [], ['/etc', 'chatgpt', 'claude-code']]) {
      const state = await env.scan('claude', { peerApps });
      assert.deepEqual([state.peers, state.scan.peerApps.read], [[], []]);
      assert.equal(sharedProjects(state), null);
      assert.ok(state.artifacts.every((x) => !x.peers));
    }
  } finally {
    env.done();
  }
});

test('PA4. A link of the other app asks for more care and never makes a file this app’s', async () => {
  const env = setup();
  try {
    const before = await env.scan('claude');
    const after = await env.scan('claude', { peerApps: ['codex'] });
    const order = ['LOW', 'REVIEW', 'HIGH', 'PROTECTED'];
    for (const x of after.artifacts) {
      const old = before.artifacts.find((y) => y.canonicalPath === x.canonicalPath);
      assert.ok(order.indexOf(x.cleanupClassification) >= order.indexOf(old.cleanupClassification), x.name);
      assert.deepEqual([x.provenanceConfidence, x.sessionIds], [old.provenanceConfidence, old.sessionIds], x.name);
    }
    const codex = listed(after, 'codex.js');
    assert.equal(codex.provenanceConfidence, 'UNKNOWN');
    assert.match(codex.sharedDependencyIndicators.join(), /^Written by a session of Codex/);
    assert.match(codex.evidence[0].summary, /Codex recorded it/);
    assert.match(listed(after, 'out.js').sharedDependencyIndicators.join(), /^Likely made by a session of Codex/);
    assert.equal(listed(after, 'mine.js').peers, undefined);
  } finally {
    env.done();
  }
});

test('PA5. Files an open session of the other app worked on are not moved', async () => {
  const env = setup({ codexAgo: 5 * 60000 });
  try {
    await env.scan('claude', { peerApps: ['codex'] });
    const service = env.services.at(-1);
    const id = (name) => listed(service.activeState, name).id;
    const split = service.splitBySessionActivity([id('out.js'), id('codex.js'), id('both.js'), id('claude.js')]);
    assert.deepEqual(split.blocked.map((b) => b.name).sort(), ['both.js', 'codex.js', 'out.js']);
    assert.match(split.blocked[0].reasons[0], /^A Codex session/);
    assert.deepEqual(split.allowed.map((x) => x.name), ['claude.js']);
  } finally {
    env.done();
  }
});

test('PA6. A session of the other app that went on after the scan is noticed', async () => {
  const env = setup();
  try {
    await env.scan('claude', { peerApps: ['codex'] });
    const service = env.services.at(-1);
    const id = listed(service.activeState, 'codex.js').id;
    assert.equal(service.splitBySessionActivity([id]).blocked.length, 0);
    fs.utimesSync(env.codex, new Date(), new Date());
    assert.equal(service.splitBySessionActivity([id]).blocked.length, 1);
  } finally {
    env.done();
  }
});

test('PA7. Wrapped names the other app’s later write instead of "you or another program"', async () => {
  const env = setup();
  try {
    const numbers = async (peerApps) => {
      await env.scan('claude', { peerApps });
      const both = path.join(env.cwd, 'src', 'both.js');
      const when = new Date(Date.now() - 3 * DAY - 3000);
      fs.utimesSync(both, when, when);
      const claude = path.join(env.cwd, 'src', 'claude.js');
      const written = new Date(Date.now() - 9 * DAY);
      fs.utimesSync(claude, written, written);
      return (await env.services.at(-1).wrappedView()).numbers;
    };
    const alone = await numbers([]);
    assert.deepEqual([alone.filesChangedOutside, alone.filesRewrittenByOtherApp], [1, 0]);
    const together = await numbers(['codex']);
    assert.deepEqual([together.filesChangedOutside, together.filesRewrittenByOtherApp, together.filesKept], [0, 1, 1]);
  } finally {
    env.done();
  }
});

test('PA8. Nothing the person or the other app said is kept, nor any command', async () => {
  const env = setup();
  try {
    const state = await env.scan('claude', { peerApps: ['codex'] });
    const kept = JSON.stringify(state.peers.map((p) => ({ ...p, writeTimes: [...p.writeTimes] }))) + JSON.stringify(state.artifacts) + JSON.stringify(sharedProjects(state));
    assert.ok(!kept.includes(SECRET) && !kept.includes('echo'));
    assert.deepEqual(Object.keys(state.peers[0].sessions[0]).sort(), ['endedAt', 'folder', 'id', 'record', 'recordPath', 'startedAt'], 'no title');
    assert.deepEqual(Object.keys(state.peers[0].sessions[0].record).sort(), ['adapterId', 'externalSessionId', 'recordSource', 'sourcePath', 'transcriptPath'], 'where its record is, not what it says');
    for (const f of fs.readdirSync(env.root).filter((n) => n.includes('.sqlite'))) assert.ok(!fs.readFileSync(path.join(env.root, f)).includes(CODEX_ID), 'the other app’s sessions are not stored');
    const csv = reportCsv(reportData(state));
    assert.match(csv, /shared project,shop,\d+,34000,[^\n]*only Codex/);
  } finally {
    env.done();
  }
});

test('PA9. Who is offered: another coding app with session records, for a scan of one', async () => {
  const env = setup();
  try {
    const state = await env.scan('claude');
    const ps = env.services[0].platformServices;
    assert.deepEqual(peerAppsFor(state.application, ps).map((p) => p.key), ['codex']);
    assert.deepEqual(peerAppsFor({ ...state.application, adapterId: 'generic-macos-app' }, ps), []);
    assert.deepEqual(peerAppsFor({ ...state.application, adapterId: 'cursor-ide', extensionHomes: [{ key: 'claude-code' }] }, ps).map((p) => p.key), ['codex'], 'one already part of the scan is not read twice');
    fs.rmSync(path.join(env.home, '.codex', 'sessions'), { recursive: true });
    assert.deepEqual(peerAppsFor(state.application, ps), []);
  } finally {
    env.done();
  }
});

test('PA10. The window asks once, by key, and the answer can be taken back', async () => {
  const env = setup();
  const atlas = createAtlasServer({ sandboxRoot: path.join(env.root, 'sandbox'), dataDir: path.join(env.root, 'data'), liveHomeDir: env.home, platform: 'darwin' });
  await new Promise((r) => atlas.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${atlas.server.address().port}`;
  const headers = { 'X-Atlas-Token': atlas.sessionToken, 'Content-Type': 'application/json' };
  const call = async (p, body) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) })).json();
  try {
    await call('/api/permissions/home-folder-scan', { granted: true });
    const scan = async () => (await call('/api/scan/start', { bundlePath: 'atlas-known:claude' })).state;
    const flags = (s) => s.peerApps.map((p) => [p.key, p.included, p.offer]);
    assert.deepEqual(flags(await scan()), [['codex', false, true]]);
    assert.equal((await call('/api/insights/shared-projects')).shared, null);
    assert.deepEqual(flags(await call('/api/peer-apps', { decline: ['codex'], include: ['/etc'] })), [['codex', false, false]]);
    await call('/api/peer-apps', { include: ['codex'] });
    assert.deepEqual(flags(await scan()), [['codex', true, false]]);
    const { shared } = await call('/api/insights/shared-projects');
    assert.equal(shared.projects[0].name, 'shop');
    await call('/api/peer-apps', { leaveOut: ['codex'] });
    assert.deepEqual(flags(await scan()), [['codex', false, false]]);
    assert.equal((await call('/api/insights/shared-projects')).shared, null);
  } finally {
    await atlas.shutdown();
    env.done();
  }
});
