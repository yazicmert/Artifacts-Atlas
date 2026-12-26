import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeSessionFlow,
  buildWrapped,
  numbersOnly,
  isCorrectionPrompt,
  contentWords,
  fold,
  groupSteps,
  fileStatus,
  writeHistory,
  STEP_GAP_MS
} from '../src/insights/prompt-flow.js';
import { readSessionFirstPrompt } from '../src/provenance/session-prompt.js';

const SID = '11111111-2222-4333-8444-555555555555';

function writeTranscript(dir, project) {
  const login = path.join(project, 'src', 'login.tsx');
  const readme = path.join(project, 'README.md');
  const notes = path.join(project, 'notes.md');
  fs.mkdirSync(path.dirname(login), { recursive: true });
  const at = (min) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();
  let msg = 0;
  const user = (min, content, extra = {}) => ({ type: 'user', sessionId: SID, cwd: project, timestamp: at(min), message: { role: 'user', content }, ...extra });
  const assistant = (min, blocks, usage = { input_tokens: 100, output_tokens: 50 }) => ({
    type: 'assistant',
    sessionId: SID,
    cwd: project,
    timestamp: at(min),
    message: { id: `msg_${++msg}`, role: 'assistant', model: 'claude-test', content: blocks, usage }
  });
  const tool = (id, name, input) => ({ type: 'tool_use', id, name, input });
  const result = (min, id, isError = false) => user(min, [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'x' }]);
  const reply = { ...assistant(6, [tool('t4', 'Edit', { file_path: login })]) };
  const records = [
    // Step 1: a login page, corrected twice and interrupted once
    user(0, 'Login sayfası ekle, src/login.tsx içinde olsun'),
    assistant(1, [tool('t1', 'Write', { file_path: login, content: 'SECRET_CONTENT_NOT_KEPT' })]),
    result(1, 't1'),
    user(2, 'Olmadı, buton mobilde görünmüyor'),
    assistant(3, [tool('t2', 'Edit', { file_path: login, old_string: 'a', new_string: 'b' })]),
    result(3, 't2', true),
    assistant(4, [tool('t3', 'Bash', { command: 'npm run build > PRIVATE_COMMAND_OUT.txt' })]),
    user(4, [{ type: 'text', text: '[Request interrupted by user for tool use]' }]),
    user(5, 'Hâlâ aynı, dark mode da bozuk'),
    reply,
    // The same reply written as a second record: its usage is counted once
    { ...reply, message: { ...reply.message, content: [{ type: 'text', text: 'done' }] } },
    result(6, 't4'),
    // Step 2: new work
    user(30, 'Şimdi README yaz'),
    assistant(31, [tool('t5', 'Write', { file_path: readme }), tool('t6', 'Write', { file_path: 'notes.md' })]),
    user(32, 'devam'),
    // A subagent's record and another session's record are not this session's prompts
    { ...user(33, 'SUBAGENT PROMPT'), isSidechain: true },
    { ...user(34, 'OTHER SESSION PROMPT'), sessionId: 'other' }
  ];
  const file = path.join(dir, `${SID}.jsonl`);
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n{broken line\n');
  // login.tsx is as the session left it; notes.md was changed a day later; README.md is gone
  fs.writeFileSync(login, 'x');
  const t = new Date(Date.UTC(2026, 11, 1, 10, 6));
  fs.utimesSync(login, t, t);
  fs.writeFileSync(notes, 'y');
  const later = new Date(Date.UTC(2026, 11, 2, 10, 0));
  fs.utimesSync(notes, later, later);
  return { file, login, readme, notes };
}

test('correction markers: clear wording only, in Turkish and English, any case or accents', () => {
  assert.equal(isCorrectionPrompt('HÂLÂ çalışmıyor'), true);
  assert.equal(isCorrectionPrompt('olmadı tekrar dene'), true);
  assert.equal(isCorrectionPrompt('It still crashes'), true);
  assert.equal(isCorrectionPrompt("That's not what I asked"), true);
  assert.equal(isCorrectionPrompt('Fix the login bug'), false);
  assert.equal(isCorrectionPrompt('Add a stillness animation'), false, 'whole words only');
  assert.equal(fold('İSTANBUL Işık'), 'istanbul isik');
});

test('content words: no stopwords or markers, file names kept whole', () => {
  const words = contentWords('Olmadı, lütfen src/login.tsx dosyasında butonu düzelt ve hala mobilde');
  assert.ok(words.has('login.tsx'));
  assert.ok(words.has('mobilde'));
  assert.ok(!words.has('olmadi'));
  assert.ok(!words.has('hala'));
  assert.ok(!words.has('lutfen'));
});

test('a session flow: steps, corrections, interruptions, errors, outcomes and added words', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-flow-'));
  try {
    const project = path.join(root, 'proj');
    const t = writeTranscript(root, project);
    const flow = analyzeSessionFlow(t.file, { sessionId: SID });

    assert.equal(flow.numbers.promptCount, 5, 'the interruption, the subagent and the other session are not prompts');
    assert.equal(flow.numbers.stepCount, 2);
    const [first, second] = flow.steps;
    assert.equal(first.numbers.prompts, 3);
    assert.equal(first.numbers.corrections, 2);
    assert.equal(first.numbers.interrupts, 1);
    assert.equal(first.numbers.toolErrors, 1);
    assert.equal(first.numbers.repeatEdits, 1, 'login.tsx was written twice; the edit that failed wrote nothing');
    assert.equal(first.numbers.shellCalls, 1);
    assert.deepEqual(first.files.map((f) => [path.basename(f.path), f.status]), [['login.tsx', 'kept']]);
    assert.equal(flow.numbers.stuckStepIndex, 0);

    assert.equal(second.numbers.prompts, 2, '"devam" carries on with the same step');
    const outcomes = Object.fromEntries(second.files.map((f) => [path.basename(f.path), f.status]));
    assert.deepEqual(outcomes, { 'README.md': 'gone', 'notes.md': 'changed-later' });
    // Each file once for the session, though login.tsx was written twice
    assert.deepEqual(
      [flow.numbers.filesWritten, flow.numbers.filesKept, flow.numbers.filesChangedLater, flow.numbers.filesGone],
      [3, 1, 1, 1]
    );

    const added = first.display.addedWords;
    for (const w of ['buton', 'mobilde', 'dark', 'mode']) assert.ok(added.includes(w), `${w} was added after the first prompt`);
    assert.ok(!added.includes('login.tsx'), 'it was in the first prompt');
    assert.ok(!added.some((w) => ['olmadı', 'hâlâ', 'hala'].includes(w)), 'correction markers are not content');
    assert.match(first.display.firstPrompt, /^Login sayfası ekle/);

    assert.deepEqual(flow.numbers.tokens, { input: 500, output: 250, cacheRead: 0, cacheWrite: 0 });
    assert.equal(flow.numbers.models['claude-test'], 5);
    assert.equal(flow.numbers.activeMs, 6 * 60 * 1000 + 2 * 60 * 1000, 'gaps over five minutes are not active time');

    // What may be kept holds no prompt text, no words, no command and no file content
    const kept = JSON.stringify(numbersOnly(flow));
    for (const s of ['Login sayfası', 'buton', 'mobilde', 'README yaz', 'PRIVATE_COMMAND_OUT', 'npm run build', 'SECRET_CONTENT_NOT_KEPT', 'SUBAGENT']) {
      assert.equal(kept.includes(s), false, `${s} is not in the numbers`);
    }
    // The display part never carries the shell command or file content either
    const shown = JSON.stringify(flow);
    for (const s of ['PRIVATE_COMMAND_OUT', 'npm run build', 'SECRET_CONTENT_NOT_KEPT', 'SUBAGENT PROMPT', 'OTHER SESSION']) {
      assert.equal(shown.includes(s), false, `${s} is not read out`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('wrapped: totals across sessions, the hardest steps and the words most often added', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wrapped-'));
  try {
    const a = writeTranscript(fs.mkdirSync(path.join(root, 'a'), { recursive: true }) || path.join(root, 'a'), path.join(root, 'pa'));
    const b = writeTranscript(fs.mkdirSync(path.join(root, 'b'), { recursive: true }) || path.join(root, 'b'), path.join(root, 'pb'));
    const sessions = [
      { id: 's1', externalSessionId: SID, sourcePath: a.file, title: 'A' },
      { id: 's2', externalSessionId: SID, sourcePath: b.file, title: 'B' },
      { id: 's3', sourcePath: path.join(root, 'missing.jsonl') },
      { id: 's4', sourcePath: path.join(root, 'state.vscdb') }
    ];
    const w = await buildWrapped(sessions);
    assert.equal(w.numbers.sessionCount, 2);
    assert.equal(w.numbers.promptCount, 10);
    assert.equal(w.numbers.stepCount, 4);
    assert.equal(w.numbers.promptsPerStep, 2.5);
    assert.equal(w.numbers.stepsWithCorrections, 2);
    assert.equal(w.hardestSteps[0].step.index, 0);
    const mobilde = w.display.addedWords.find((x) => x.word === 'mobilde');
    assert.equal(mobilde.steps, 2);

    const outside = await buildWrapped(sessions, { from: Date.UTC(2026, 11, 5) });
    assert.equal(outside.numbers.sessionCount, 0, 'sessions before the period are left out');

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(buildWrapped(sessions, { signal: ac.signal }), /WRAPPED_CANCELLED/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a period: only what falls in it counts of a session that goes on longer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wrapped-part-'));
  try {
    const project = path.join(root, 'proj');
    const day = (d, min = 0) => new Date(Date.UTC(2026, 10, d, 10, min)).toISOString();
    let id = 0;
    const line = (type, time, content, extra = {}) => ({ type, sessionId: SID, cwd: project, timestamp: time, message: { role: type, content, ...extra } });
    const write = (time, file, fails = false) => {
      id += 1;
      return [
        line('assistant', time, [{ type: 'tool_use', id: `t${id}`, name: 'Write', input: { file_path: path.join(project, file), content: 'a\nb\n' } }], { id: `m${id}`, model: time < day(5) ? 'old-model' : 'new-model', usage: { input_tokens: 10, output_tokens: 7 } }),
        line('user', time, [{ type: 'tool_result', tool_use_id: `t${id}`, is_error: fails, content: 'x' }])
      ];
    };
    const records = [
      line('user', day(1), 'Build the invoice page'),
      ...write(day(1, 1), 'invoice.js'),
      line('user', day(1, 2), 'Wrong, the total is missing'),
      ...write(day(1, 3), 'invoice.js'),
      line('user', day(10), 'Wrong, add the currency'),
      ...write(day(10, 1), 'invoice.js'),
      line('user', day(10, 40), 'Write a guide'),
      ...write(day(10, 41), 'guide.md'),
      ...write(day(10, 42), 'refused.md', true)
    ];
    const file = path.join(root, `${SID}.jsonl`);
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n'));
    const sessions = [{ id: 's1', externalSessionId: SID, sourcePath: file, startedAt: day(1), endedAt: day(10, 42) }];
    const all = await buildWrapped(sessions);
    const n = (w) => [w.numbers.promptCount, w.numbers.stepCount, w.numbers.corrections, w.numbers.toolCalls, w.numbers.toolErrors, w.numbers.tokens.output, w.numbers.filesWritten];
    assert.deepEqual(n(all), [4, 2, 2, 5, 1, 35, 2]);
    const early = await buildWrapped(sessions, { from: Date.parse(day(1)), to: Date.parse(day(2)) });
    const late = await buildWrapped(sessions, { from: Date.parse(day(9)) });
    assert.deepEqual(n(early), [2, 1, 1, 2, 0, 14, 1]);
    assert.deepEqual(n(late), [2, 2, 1, 3, 1, 21, 2], 'the correction belongs to the request begun before the period');
    assert.deepEqual([early, late].map((w) => Object.keys(w.sessions[0].numbers.models)), [['old-model'], ['new-model']]);
    assert.equal(early.numbers.activeMs + late.numbers.activeMs, all.numbers.activeMs);
    assert.equal(early.sessions[0].files[0].lastWrite, Date.parse(day(10, 1)), 'what became of a file is told from its last write, also a later one');
    assert.match(late.sessions[0].steps[0].display.firstPrompt, /^Build the invoice page/, 'a request is named by how it began');
    assert.equal(late.sessions[0].numbers.stuckStepIndex, 0);
    const between = await buildWrapped(sessions, { from: Date.parse(day(4)), to: Date.parse(day(6)) });
    assert.equal(between.numbers.sessionCount, 0, 'a session that rested in the period is not part of it');
    assert.equal(all.numbers.languages.reduce((sum, l) => sum + l.lines, 0), 8, 'a refused write has no lines');
    assert.ok(!all.numbers.docs.files.some((d) => d.path.endsWith('refused.md')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a file whose write has no time: judged by the session\'s end, else not known', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wrapped-untimed-'));
  try {
    const target = path.join(root, 'a.js');
    fs.writeFileSync(target, 'x');
    const end = Date.UTC(2026, 10, 1);
    fs.utimesSync(target, new Date(end + 5 * 86400000), new Date(end + 5 * 86400000));
    const file = path.join(root, `${SID}.jsonl`);
    const line = (role, content) => JSON.stringify({ type: role, sessionId: SID, cwd: root, message: { role, content } });
    fs.writeFileSync(file, [line('user', 'Write it'), line('assistant', [{ type: 'tool_use', id: 't', name: 'Write', input: { file_path: target, content: 'x' } }])].join('\n'));
    assert.equal(analyzeSessionFlow(file, { sessionId: SID }).files[0].status, 'unknown');
    assert.equal(analyzeSessionFlow(file, { sessionId: SID, sessionEnd: end }).files[0].status, 'changed-later');
    fs.rmSync(target);
    assert.equal(analyzeSessionFlow(file, { sessionId: SID }).files[0].status, 'gone');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('where it got stuck: prompts and corrections come before failed calls', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wrapped-stuck-'));
  try {
    const at = (min) => new Date(Date.UTC(2026, 10, 1, 10, min)).toISOString();
    const line = (role, min, content) => JSON.stringify({ type: role, sessionId: SID, cwd: root, timestamp: at(min), message: { role, content } });
    const failed = Array.from({ length: 30 }, (_, i) => [
      line('assistant', 1, [{ type: 'tool_use', id: `f${i}`, name: 'Bash', input: { command: 'x' } }]),
      line('user', 1, [{ type: 'tool_result', tool_use_id: `f${i}`, is_error: true, content: 'x' }])
    ]).flat();
    const file = path.join(root, `${SID}.jsonl`);
    fs.writeFileSync(file, [line('user', 0, 'Check the disk'), ...failed, line('user', 50, 'Build a form'), line('assistant', 51, [{ type: 'text', text: 'ok' }]), line('user', 52, 'Wrong, it does not work')].join('\n'));
    const flow = analyzeSessionFlow(file, { sessionId: SID });
    assert.deepEqual(flow.steps.map((s) => s.numbers.toolErrors), [30, 0]);
    assert.equal(flow.numbers.stuckStepIndex, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('wrapped for a scan: sessions of the scan only, by project, nothing kept on the state', async () => {
  const { createDeterministicDemoEnvironment } = await import('../src/fixtures/demo-environment.js');
  const { ArtifactAtlasService } = await import('../src/atlas-service.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wrapped-scan-'));
  let service = null;
  try {
    const demo = createDeterministicDemoEnvironment(root);
    service = new ArtifactAtlasService({ homeDir: demo.homeDir, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });
    await service.scanAndAnalyze({ bundlePath: demo.appBundles.claude.bundlePath });
    const before = JSON.stringify(service.activeState.sessions);
    const w = await service.wrappedView();
    assert.ok(w.numbers.sessionCount >= 2);
    assert.ok(w.sessions.every((s) => s.steps.length > 0));
    assert.equal(w.projects[0].name, 'neural-search-engine');
    assert.match(JSON.stringify(w), /vector index/i, 'prompt excerpts are on the result for the window');
    assert.equal(JSON.stringify(service.activeState).includes('Set up the core vector index'), false, 'and not on the state');
    assert.equal(JSON.stringify(service.activeState.sessions), before);
    const one = await service.wrappedView({ projectPath: demo.workspaceDir });
    assert.equal(one.numbers.sessionCount, w.projects[0].sessions);
    const none = await service.wrappedView({ projectPath: path.join(root, 'elsewhere') });
    assert.equal(none.numbers.sessionCount, 0);
  } finally {
    if (service) service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the Wrapped endpoint: sample sessions, a project by id only, and the token', async () => {
  const { createAtlasServer } = await import('../src/ui/server.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wrapped-api-'));
  const { server, sessionToken, shutdown } = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), platform: 'darwin', dataDir: path.join(root, 'data') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Atlas-Token': sessionToken, 'Content-Type': 'application/json' };
  try {
    assert.equal((await fetch(`${url}/api/wrapped`, { headers })).status, 409, 'no scan yet');
    const scanned = await (await fetch(`${url}/api/scan/start`, { method: 'POST', headers, body: JSON.stringify({ bundlePath: path.join(root, 'sandbox', 'Applications', 'Claude.app') }) })).json();
    assert.equal(scanned.ok, true, `scan: ${JSON.stringify(scanned.error)}`);
    const answer = await (await fetch(`${url}/api/wrapped`, { headers })).json();
    assert.equal(answer.ok, true, `wrapped: ${JSON.stringify(answer.error)}`);
    const { wrapped } = answer;
    assert.equal(wrapped.numbers.sessionCount, 2);
    assert.equal(wrapped.numbers.corrections, 2, 'the sample has a session that was corrected twice');
    assert.equal(wrapped.hardestSteps[0].numbers.interrupts, 1);
    assert.match(wrapped.hardestSteps[0].firstPrompt, /SIMD/);
    assert.ok(wrapped.addedWords.some((x) => x.word === 'fallback'));
    assert.equal(JSON.stringify(wrapped).includes(root), false, 'no full paths go to the window');
    const projectId = wrapped.projects[0].id;
    const one = await (await fetch(`${url}/api/wrapped?project=${encodeURIComponent(projectId)}&days=7`, { headers })).json();
    assert.equal(one.wrapped.projectId, projectId);
    assert.equal(one.wrapped.days, 7);
    // The timeline covers every session, whatever is picked, and a bar of it picks a period
    assert.equal(wrapped.timeline.buckets.reduce((n, b) => n + b.total, 0), 2);
    assert.equal(wrapped.retention.setting, 'cleanupPeriodDays');
    assert.equal(wrapped.requestSizes.reduce((n, b) => n + b.requests, 0), wrapped.numbers.stepCount);
    const bar = wrapped.timeline.buckets.find((b) => b.total > 0);
    const picked = (await (await fetch(`${url}/api/wrapped?from=${bar.from}&to=${bar.to}&days=7`, { headers })).json()).wrapped;
    assert.deepEqual(picked.range, { from: bar.from, to: bar.to });
    assert.equal(picked.days, null, 'a picked week or month wins over the last days');
    assert.equal(picked.numbers.sessionCount, 2);
    assert.equal(picked.timeline.buckets.length, wrapped.timeline.buckets.length);
    const before = (await (await fetch(`${url}/api/wrapped?from=0&to=${bar.from - 1}`, { headers })).json()).wrapped;
    assert.equal(before.numbers.sessionCount, 0);
    assert.equal(before.timeline.buckets.reduce((n, b) => n + b.total, 0), 2, 'the timeline still shows where the work is');
    assert.equal((await (await fetch(`${url}/api/wrapped?from=5&to=2`, { headers })).json()).wrapped.range, null, 'a range that ends before it starts is ignored');
    assert.equal((await fetch(`${url}/api/wrapped?project=${encodeURIComponent(root)}`, { headers })).status, 404, 'a path is not a project id');
    assert.equal((await fetch(`${url}/api/wrapped`)).status, 401);
  } finally {
    await shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('correction markers: "still", "again", "yine" only next to a failure', () => {
  for (const yes of ['Still slow on large indexes', 'yine hata veriyor', 'hâlâ görünmüyor', 'again it crashes on start', "it still doesn't load", 'Hayır, yanlış dosya']) {
    assert.equal(isCorrectionPrompt(yes), true, yes);
  }
  for (const no of ['run the tests again', 'yine şunu da ekle', 'we still need a dark mode', 'gene bir tablo yap', 'hangi dosyada yine bakalım']) {
    assert.equal(isCorrectionPrompt(no), false, no);
  }
});

test('requests: a long pause, the latest files and files in nearly every request', () => {
  const min = 60000;
  const turn = (text, at, files = []) => ({ text, time: at * min, interrupted: false, tools: files.map((f) => ({ kind: 'edit', targets: [f], time: at * min + min })) });
  // app.css is touched by nearly every request: it does not join them
  const steps = groupSteps([
    turn('Add a login page', 0, ['/p/login.tsx', '/p/app.css']),
    turn('Make the button bigger', 5, ['/p/login.tsx', '/p/app.css']),
    turn('Now a settings page', 10, ['/p/settings.tsx', '/p/app.css']),
    turn('Add a dark theme', 15, ['/p/theme.ts', '/p/app.css']),
    turn('Fix spacing on login', 20, ['/p/login.tsx', '/p/app.css']),
    turn('And the footer', 22, ['/p/footer.tsx', '/p/app.css'])
  ]);
  assert.deepEqual(
    steps.map((s) => s.turns.map((t) => t.text)),
    [['Add a login page', 'Make the button bigger'], ['Now a settings page'], ['Add a dark theme'], ['Fix spacing on login'], ['And the footer']],
    'the same file only joins a request when the last reply worked on it'
  );
  const paused = groupSteps([
    turn('Add a login page', 0, ['/p/login.tsx']),
    turn('Tweak the login copy', 200, ['/p/login.tsx']),
    turn('devam', 260, []),
    turn('still broken, same error', 400, [])
  ]);
  assert.deepEqual(
    paused.map((s) => s.turns.map((t) => t.text)),
    [['Add a login page'], ['Tweak the login copy'], ['devam', 'still broken, same error']],
    'after a pause only a correction carries on'
  );
  assert.equal(STEP_GAP_MS, 30 * min);
});

test('file outcomes: the last save time against every session\'s writes and hours', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-outcome-'));
  try {
    const at = (h) => Date.UTC(2026, 10, 1, h);
    const file = (name, savedAt) => {
      const p = path.join(root, name);
      fs.writeFileSync(p, 'x');
      fs.utimesSync(p, new Date(savedAt), new Date(savedAt));
      return p;
    };
    const kept = file('kept.ts', at(10));
    const rewritten = file('rewritten.ts', at(15));
    const byCommand = file('formatted.ts', at(11));
    const otherRan = file('other.ts', at(15) + 600000);
    const outside = file('outside.ts', at(20));
    const iso = (t) => new Date(t).toISOString();
    const history = writeHistory(
      [
        { operationType: 'WRITE', targetPath: rewritten, sessionId: 'B', timestamp: iso(at(15)) },
        { operationType: 'READ', targetPath: outside, sessionId: 'B', timestamp: iso(at(16)) }
      ],
      [
        { id: 'A', startedAt: iso(at(9)), endedAt: iso(at(11) + 60000) },
        { id: 'B', startedAt: iso(at(14)), endedAt: iso(at(16)) }
      ]
    );
    const status = (p) => fileStatus(p, at(10), null, { history, sessionKey: 'A' });
    assert.equal(status(kept), 'kept');
    assert.equal(status(rewritten), 'rewritten-later');
    assert.equal(status(byCommand), 'changed-in-session');
    assert.equal(status(otherRan), 'changed-in-other-session');
    assert.equal(status(outside), 'changed-outside', 'a read is not a write');
    assert.equal(status(path.join(root, 'missing.ts')), 'gone');
    assert.equal(fileStatus(outside, at(10), null), 'changed-later', 'without history only "later" is known');
    assert.deepEqual([...history.sessionsWriting(rewritten)], ['B']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('only what the person wrote is a prompt: messages the app added are not, a quote is not a correction', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-added-'));
  try {
    const at = (min) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();
    const user = (min, content, extra = {}) => ({ type: 'user', sessionId: SID, cwd: dir, timestamp: at(min), message: { role: 'user', content }, ...extra });
    const edit = (min, id) => ({
      type: 'assistant', sessionId: SID, cwd: dir, timestamp: at(min),
      message: { id: `m${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: path.join(dir, 'a.js') } }] }
    });
    const ended = '<task-notification>\n<summary>The build failed again</summary>\n</task-notification>';
    const file = path.join(dir, `${SID}.jsonl`);
    const records = [
      user(0, ended), // An older record without an origin
      user(1, 'Build the page', { origin: { kind: 'human' }, promptSource: 'sdk' }),
      user(2, ended, { origin: { kind: 'task-notification' }, promptSource: 'system' }),
      edit(3, 't1'),
      user(4, 'From another agent', { origin: { kind: 'peer' } }),
      user(5, 'What does <task-notification> mean?')
    ];
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n'));
    const flow = analyzeSessionFlow(file, { sessionId: SID });
    assert.equal(flow.numbers.promptCount, 2);
    assert.equal(flow.numbers.corrections, 0);
    assert.equal(flow.steps[0].numbers.toolCalls, 1, 'the work after an added message belongs to the prompt before it');
    assert.deepEqual(readSessionFirstPrompt({ sourcePath: file, externalSessionId: SID }).text, 'Build the page');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(isCorrectionPrompt('> It still crashes on start\n\nAdd a note about this'), false);
  assert.equal(isCorrectionPrompt('> I fixed the start\n\nIt still crashes'), true);
});
