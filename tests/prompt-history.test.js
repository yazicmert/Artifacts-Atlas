import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promptHistorySessions, historyProjectKey, HISTORY_PROJECT_KEY } from '../src/insights/prompt-history.js';

const line = (v) => JSON.stringify(v);

test('prompt history: prompts and times only, commands and pasted text left out, known sessions skipped', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-history-'));
  try {
    const home = path.join(root, '.claude');
    fs.mkdirSync(home);
    const project = path.join(root, 'Projects', 'old-app');
    const t0 = Date.parse('2025-03-04T10:00:00Z');
    fs.writeFileSync(path.join(home, 'history.jsonl'), [
      line({ display: 'Add a login page', pastedContents: { 1: { content: 'PASTED-SECRET' } }, timestamp: t0, project, sessionId: 'old-1' }),
      line({ display: '/compact', pastedContents: {}, timestamp: t0 + 1000, project, sessionId: 'old-1' }),
      line({ display: '!rm -rf build', pastedContents: {}, timestamp: t0 + 2000, project, sessionId: 'old-1' }),
      line({ display: 'Now add tests for it', pastedContents: {}, timestamp: t0 + 60000, project, sessionId: 'old-1' }),
      line({ display: 'Already in a transcript', pastedContents: {}, timestamp: t0, project, sessionId: 'known-1' }),
      line({ display: 'From an older version', pastedContents: {}, timestamp: t0 + 86400000, project }),
      line({ display: 'Same day, same project', pastedContents: {}, timestamp: t0 + 86400000 + 5000, project }),
      'not json',
      line({ display: 'no time', project, sessionId: 'x' }),
      line({ display: 'relative project', timestamp: t0, project: 'Projects/x', sessionId: '../bad id' })
    ].join('\n'));
    const { sessions, projects, files } = promptHistorySessions([home], { knownSessionIds: new Set(['known-1']) });
    assert.deepEqual(files, [path.join(home, 'history.jsonl')]);
    const text = JSON.stringify(sessions.map((s) => s.readRecords()));
    assert.equal(text.includes('PASTED-SECRET'), false, 'pasted contents are never read');
    assert.equal(text.includes('/compact'), false);
    assert.equal(text.includes('rm -rf'), false, 'a shell line is not kept');
    assert.equal(text.includes('Already in a transcript'), false, 'a session with a record is read from its record');

    const old = sessions.find((s) => s.externalSessionId === 'old-1');
    assert.ok(old.fromPromptHistory);
    assert.equal(old.startedAt, new Date(t0).toISOString());
    assert.deepEqual(old.readRecords().map((r) => r.message.content), ['Add a login page', 'Now add tests for it']);
    assert.equal(old.readRecords()[0].cwd, project);
    assert.equal(old.workspaceId, historyProjectKey(project));
    assert.match(old.workspaceId, HISTORY_PROJECT_KEY);

    const byDay = sessions.find((s) => s.externalSessionId.startsWith('history-') && s.workspaceId === old.workspaceId);
    assert.deepEqual(byDay.readRecords().map((r) => r.message.content), ['From an older version', 'Same day, same project'], 'lines without an ID: one session per project and day');

    const bad = sessions.find((s) => s.readRecords().some((r) => r.message.content === 'relative project'));
    assert.equal(bad.workspaceId, null, 'a relative project path is not a project');
    assert.equal(bad.externalSessionId.startsWith('history-'), true, 'an ID that is not an ID is not used');

    assert.deepEqual(projects.map((p) => p.name), ['old-app']);
    assert.equal(projects[0].canonicalPath, project);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prompt history: only regular files, only inside the scan', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-history-'));
  try {
    const home = path.join(root, '.claude');
    const elsewhere = path.join(root, 'elsewhere.jsonl');
    fs.mkdirSync(home);
    fs.writeFileSync(elsewhere, line({ display: 'linked', timestamp: Date.now(), sessionId: 'l' }) + '\n');
    try {
      fs.symlinkSync(elsewhere, path.join(home, 'history.jsonl'));
    } catch {
      return; // no symlinks here (Windows without the right)
    }
    assert.equal(promptHistorySessions([home]).sessions.length, 0, 'a link is not followed');
    const outside = { isWithinAuthorizedRoots: () => false };
    assert.equal(promptHistorySessions([home], { platformServices: outside, roots: [] }).files.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('wrapped for a scan: sessions only in the prompt history, by project key, nothing on the state', async () => {
  const { createDeterministicDemoEnvironment } = await import('../src/fixtures/demo-environment.js');
  const { ArtifactAtlasService } = await import('../src/atlas-service.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wrapped-history-'));
  let service = null;
  try {
    const demo = createDeterministicDemoEnvironment(root);
    const oldProject = path.join(demo.homeDir, 'Projects', 'retired-app');
    const t0 = Date.parse('2024-11-02T09:00:00Z');
    fs.writeFileSync(path.join(demo.homeDir, '.claude', 'history.jsonl'), [
      line({ display: 'Sketch the retired dashboard', pastedContents: {}, timestamp: t0, project: oldProject, sessionId: 'gone-1' }),
      line({ display: 'Make the chart legend smaller', pastedContents: {}, timestamp: t0 + 120000, project: oldProject, sessionId: 'gone-1' }),
      line({ display: 'Kept in its transcript', pastedContents: {}, timestamp: t0, project: demo.workspaceDir, sessionId: 'sess_alpha_01' })
    ].join('\n') + '\n');
    service = new ArtifactAtlasService({ homeDir: demo.homeDir, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });
    await service.scanAndAnalyze({ bundlePath: demo.appBundles.claude.bundlePath });
    const before = JSON.stringify(service.activeState);
    const w = await service.wrappedView();
    const gone = w.sessions.filter((s) => s.fromPromptHistory);
    assert.equal(gone.length, 1, 'a session whose transcript is known is read from the transcript');
    assert.match(JSON.stringify(w), /retired dashboard/);
    assert.equal(JSON.stringify(w).includes('Kept in its transcript'), false);
    assert.equal(w.retention.historySessions, 1);
    assert.ok(w.projects.some((p) => p.name === 'retired-app'));
    const key = historyProjectKey(oldProject);
    const one = await service.wrappedView({ projectKey: key });
    assert.equal(one.numbers.sessionCount, 1);
    assert.equal(JSON.stringify(service.activeState), before, 'nothing is added to the scan state');
    assert.equal(JSON.stringify(service.activeState).includes('retired dashboard'), false);
    const historyFile = service.activeState.artifacts.find((a) => a.canonicalPath.endsWith(path.join('.claude', 'history.jsonl')));
    assert.ok(historyFile, 'the prompt history is listed');
    assert.equal(historyFile.artifactType, 'SESSION_HISTORY');
    assert.notEqual(historyFile.cleanupClassification, 'LOW', 'the prompt history is never easy to remove');
  } finally {
    if (service) service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
