import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { codexUserText, readRolloutBytes } from '../src/provenance/codex-rollout.js';
import { readSessionFirstPrompt } from '../src/provenance/session-prompt.js';
import { listKnownApplicationsWithData } from '../src/discovery/app-footprint.js';
import { buildDiagnostics } from '../src/discovery/diagnostics.js';
import { contentWords } from '../src/insights/prompt-flow.js';
import { wrappedForWindow } from '../src/insights/wrapped-view.js';

/**
 * Lines as Codex 0.179 wrote them when run against a local stand-in for the model, cut down to
 * the fields read (and a few that must not be). The ChatGPT desktop app runs the same Codex.
 */
const SECRET = 'SECRET-TEXT';
const item = (type, text) => ({ type, text });

function rollout({ id, cwd, home, scripted = true, subagent = false }) {
  const lines = [];
  let s = 0;
  const add = (type, payload) => lines.push(JSON.stringify({ timestamp: new Date(Date.UTC(2026, 10, 2, 10, 0, (s += 5))).toISOString(), type, payload }));
  const user = (parts, kinds) => add('response_item', { type: 'message', role: 'user', content: parts.map((t) => item('input_text', t)), internal_chat_message_metadata_passthrough: { content_item_kinds: kinds } });
  const did = (it) => add('event_msg', { type: 'item_completed', item: it });
  const file = (...p) => path.join(cwd, ...p);
  add('session_meta', { id, cwd, thread_source: subagent ? 'subagent' : 'user', source: 'exec' });
  add('response_item', { type: 'message', role: 'developer', content: [item('input_text', SECRET)] });
  add('turn_context', { cwd, model: 'gpt-6.3-astra' });
  user([`# AGENTS.md instructions for ${cwd}\n\n<INSTRUCTIONS>\n${SECRET}\n</INSTRUCTIONS>`, `<environment_context>\n<cwd>${cwd}</cwd>\n</environment_context>`], ['agents_md.instructions', 'environments.environment_context']);
  user(['use $cart to add a cart page'], ['user.text']);
  did({ type: 'UserMessage', id: 'u', content: [item('text', 'use $cart to add a cart page')] });
  add('event_msg', { type: 'user_message', message: 'use $cart to add a cart page' });
  user([`<skill>\n<name>cart</name>\n<path>${path.join(home, '.agents', 'skills', 'cart', 'SKILL.md')}</path>\n${SECRET}\n</skill>`], ['skills.selected_skill_instructions']);
  const script = (n, input) => add('response_item', { type: 'custom_tool_call', name: 'exec', call_id: `c${n}`, input });
  const out = (n) => add('response_item', { type: 'custom_tool_call_output', call_id: `c${n}`, output: [item('input_text', SECRET)] });
  if (scripted) {
    script(1, 'const r = await tools.apply_patch(`*** Begin Patch\n*** Add File: src/never-made.ts\n+x\n*** End Patch`);');
    did({ type: 'FileChange', id: 'exec-1', status: 'completed', changes: { [file('src', 'page.ts')]: { type: 'add', content: 'const a = 1;\nexport default a;\n' }, [file('a.txt')]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b\n', move_path: null } } });
    out(1);
    script(2, `await tools.exec_command({ cmd: "echo ${SECRET} > made.txt; cat NOTES.md" })`);
    did({ type: 'CommandExecution', id: 'exec-2', status: 'completed', exit_code: 0, command: ['/bin/bash', '-lc', `echo ${SECRET} > made.txt; cat NOTES.md`], cwd: pathToFileURL(cwd).href, aggregated_output: SECRET });
    did({ type: 'CommandExecution', id: 'exec-3', status: 'failed', exit_code: 3, command: ['/bin/bash', '-lc', 'exit 3'], cwd: pathToFileURL(cwd).href, aggregated_output: '' });
    did({ type: 'FileChange', id: 'exec-4', status: 'failed', changes: { [file('src', 'refused.ts')]: { type: 'add', content: 'x\n' } } });
    out(2);
  } else {
    // A call of its own: its item repeats it
    add('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'p1', input: '*** Begin Patch\n*** Add File: src/direct.ts\n+const b = 2;\n*** End Patch' });
    did({ type: 'FileChange', id: 'p1', status: 'completed', changes: { [file('src', 'direct.ts')]: { type: 'add', content: 'const b = 2;\n' } } });
  }
  add('response_item', { type: 'message', role: 'assistant', content: [item('output_text', SECRET)] });
  add('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 10, output_tokens: 9 } } });
  user(['no, that is wrong, keep the total visible'], ['user.text']);
  add('event_msg', { type: 'turn_aborted', reason: 'interrupted' });
  user(['<turn_aborted>\nThe user interrupted\n</turn_aborted>'], ['generic.turn_aborted']);
  return lines.join('\n') + '\n';
}

function setup(make) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-rollouts-')));
  const home = path.join(root, 'home');
  const write = (p, c = 'x') => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c);
  };
  const cwd = path.join(home, 'work', 'shop');
  make({ home, cwd, write, day: path.join(home, '.codex', 'sessions', '2026', '11', '02') });
  const services = [];
  const service = () => {
    const s = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, `i${services.length}.sqlite`), quarantineRoot: path.join(root, 'vault') });
    services.push(s);
    return s;
  };
  return { home, cwd, service, done: () => { for (const s of services) s.sqliteStore.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}

test('R1. The person\'s words in a Codex message, without what Codex or the app adds', () => {
  const msg = (...texts) => ({ type: 'message', role: 'user', content: texts.map((t) => item('input_text', t)) });
  // Older versions do not say where a part came from
  assert.equal(codexUserText(msg('# AGENTS.md instructions for /w\n\n<INSTRUCTIONS>\nx\n</INSTRUCTIONS>')), '');
  assert.equal(codexUserText(msg('<environment_context>\nx\n</environment_context>', 'fix it')), 'fix it');
  assert.equal(codexUserText(msg('<skill>\n<name>a</name>\nx\n</skill>')), '');
  assert.equal(codexUserText(msg('<user_shell_command>\nls\n</user_shell_command>')), '');
  assert.equal(codexUserText(msg('why does <skill> appear here?')), 'why does <skill> appear here?');
  // The open files the app puts before the request
  assert.equal(codexUserText(msg('# Context from my IDE setup:\n\n## Active file: a.ts\n\n## My request for Codex:\nmake it blue\n')), 'make it blue');
  assert.equal(codexUserText({ type: 'message', role: 'assistant', content: [item('output_text', 'no')] }), '');
});

test('R2. ChatGPT and Codex: one prompt is one prompt, and a script\'s work is what was recorded', async () => {
  const env = setup(({ home, cwd, write, day }) => {
    write(path.join(day, 'rollout-a.jsonl'), rollout({ id: 'one', cwd, home }));
    write(path.join(day, 'rollout-b.jsonl'), rollout({ id: 'two', cwd, home, scripted: false }));
    write(path.join(day, 'rollout-c.jsonl'), rollout({ id: 'child', cwd, home, subagent: true, scripted: false }));
    for (const f of ['src/page.ts', 'src/direct.ts', 'a.txt', 'made.txt', 'NOTES.md']) write(path.join(cwd, ...f.split('/')));
    write(path.join(home, '.agents', 'skills', 'cart', 'SKILL.md'));
    write(path.join(cwd, '.agents', 'skills', 'local', 'SKILL.md'));
    write(path.join(home, '.codex', 'generated_images', 's', 'x.png'));
    write(path.join(home, '.codex', 'thread_history_1.sqlite'));
  });
  try {
    const service = env.service();
    const state = await service.scanAndAnalyze({ bundlePath: 'atlas-known:codex', scanScope: { projectFolders: true, dependencyFolders: false } });
    const one = state.sessions.find((s) => s.externalSessionId === 'one');
    assert.equal(readSessionFirstPrompt(one).text, 'use $cart to add a cart page');
    const ops = state.operations.filter((o) => o.sessionId === one.id).map((o) => `${o.confidence} ${o.operationType} ${path.relative(env.cwd, o.targetPath).split(path.sep).join('/')}`);
    assert.deepEqual(ops, ['VERIFIED WRITE src/page.ts', 'VERIFIED PATCH a.txt', 'INFERRED SHELL_OUTPUT made.txt'], 'not the patch the script only held, nor the one refused');
    const two = state.sessions.find((s) => s.externalSessionId === 'two');
    assert.equal(state.operations.filter((o) => o.sessionId === two.id).length, 1, 'a call and its item are one operation');
    assert.ok(!JSON.stringify(state.operations).includes(SECRET));

    const of = (name) => state.artifacts.find((a) => a.canonicalPath.endsWith(path.join(...name.split('/'))));
    assert.equal(of('generated_images/s/x.png').cleanupClassification, 'HIGH');
    assert.equal(of('thread_history_1.sqlite').artifactType, 'SESSION_HISTORY');
    assert.equal(of('home/.agents/skills/cart/SKILL.md').cleanupClassification, 'PROTECTED');

    const w = await service.wrappedView({});
    const n = w.numbers;
    assert.equal(n.sessionCount, 2, 'an agent another session started has no prompts of the person');
    assert.equal(n.promptCount, 4);
    assert.equal(n.corrections, 2);
    assert.equal(n.interrupts, 2);
    assert.equal(n.toolErrors, 2);
    assert.equal(n.filesWritten, 3);
    assert.deepEqual(n.tokens, { input: 100, output: 18, cacheRead: 80, cacheWrite: 20 });
    assert.deepEqual(n.models, { 'gpt-6.3-astra': 2 });
    assert.equal(n.skills.find((s) => s.name === 'cart').calls, 2);
    assert.ok(n.docs.files.some((d) => d.name === 'shop/NOTES.md'));
    const own = w.skillSources.find((s) => s.kind === 'own');
    assert.deepEqual([own.skillNames, own.calls], [['cart'], 2]);
    assert.deepEqual(w.skillSources.find((s) => s.kind === 'project').unusedNames, ['local']);
    assert.ok(!JSON.stringify(w).includes(SECRET));

    const text = buildDiagnostics({ state, homeDir: env.home, platform: 'darwin' });
    assert.match(text, /item_completed\/FileChange/);
    assert.match(text, /"exec"/);
    for (const hidden of [SECRET, 'page.ts', 'cart page', '[object']) assert.ok(!text.includes(hidden), hidden);
  } finally {
    env.done();
  }
});

test('R3. A session Codex compressed is read like the others, once, and is as hard to remove', { skip: typeof zlib.zstdCompressSync !== 'function' }, async () => {
  const env = setup(({ home, cwd, write, day }) => {
    const text = rollout({ id: 'old', cwd, home });
    write(path.join(day, 'rollout-old.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(text)));
    // While Codex unpacks one, both are there
    const both = rollout({ id: 'both', cwd, home });
    write(path.join(day, 'rollout-both.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(both)));
    write(path.join(day, 'rollout-both.jsonl'), both);
    write(path.join(day, 'rollout-bad.jsonl.zst'), 'not compressed');
  });
  try {
    const service = env.service();
    const state = await service.scanAndAnalyze({ bundlePath: 'atlas-known:codex' });
    assert.deepEqual(state.sessions.map((s) => [s.externalSessionId, s.operationCount]).sort(), [['both', 2], ['old', 2]]);
    assert.equal(readSessionFirstPrompt(state.sessions.find((s) => s.externalSessionId === 'old')).text, 'use $cart to add a cart page');
    const zst = state.artifacts.filter((a) => a.canonicalPath.endsWith('.zst'));
    assert.equal(zst.length, 3);
    for (const a of zst) assert.deepEqual([a.artifactType, a.cleanupClassification], ['SESSION_HISTORY', 'HIGH']);
    assert.equal((await service.wrappedView({})).numbers.promptCount, 4);
    assert.equal(readRolloutBytes(zst.find((a) => a.canonicalPath.includes('bad')).canonicalPath), null);
  } finally {
    env.done();
  }
});

test('R4. ChatGPT Classic: found by the data it left; conversations are counted, never opened', async () => {
  const id = (n) => `0a1b2c3d-1111-2222-3333-44445555666${n}`;
  const env = setup(({ home, write }) => {
    const base = path.join(home, 'Library', 'Application Support', 'com.openai.chat');
    write(path.join(base, `conversations-v2-${id(0)}`, `${id(1)}.data`), SECRET);
    write(path.join(base, `conversations-v2-${id(0)}`, `${id(2)}.data`), SECRET);
    write(path.join(base, `drafts-v2-${id(0)}`, `${id(3)}.data`), SECRET);
  });
  try {
    const service = env.service();
    assert.deepEqual(listKnownApplicationsWithData({ platformServices: service.platformServices }).map((a) => a.name), ['ChatGPT Classic']);
    const state = await service.scanAndAnalyze({ bundlePath: 'atlas-known:chatgpt' });
    assert.equal(state.application.name, 'ChatGPT Classic');
    assert.deepEqual(state.sessions.map((s) => s.externalSessionId).sort(), [id(1), id(2)], 'a draft is not a conversation');
    for (const a of state.artifacts) assert.deepEqual([a.artifactType, a.cleanupClassification], ['SESSION_HISTORY', 'HIGH']);
    const w = await service.wrappedView({});
    assert.equal(w.activity.sessionCount, 2);
    assert.equal(w.activity.encodedOnly, 2);
    assert.ok(!JSON.stringify([state, w]).includes(SECRET));
  } finally {
    env.done();
  }
});

test('R5. Blocks and pictures the app puts in a message are not the person\'s words', () => {
  const msg = (...texts) => ({ type: 'message', role: 'user', content: texts.map((t) => item('input_text', t)) });
  const plugins = '<recommended_plugins>\nHere is a list of plugins that are available\n</recommended_plugins>';
  assert.equal(codexUserText(msg(plugins)), '');
  assert.equal(codexUserText(msg(`${plugins}\n<environment_context>\nx\n</environment_context>\nfix the map`)), 'fix the map');
  assert.equal(codexUserText(msg('<codex_internal_context source="user_goal">\nContinue working toward the active goal\n</codex_internal_context>')), '');
  assert.equal(codexUserText(msg('<image name=[Image #1] path="/var/folders/ab/T/x.png">', '</image>', 'make it like this')), 'make it like this');
  assert.equal(codexUserText(msg('<image>', '</image>')), '[image]', 'a picture alone is still a prompt');
  // What a person pastes stays theirs
  assert.equal(codexUserText(msg('<my_config>\na\n</my_config>')), '<my_config>\na\n</my_config>');
});

test('R6. Words added later: no paths of pasted pictures, addresses, IDs or connecting words', () => {
  const words = (t) => [...contentWords(t).values()];
  assert.deepEqual(words('/var/folders/k3/cq4s7pwx1gxcpl1xhlhj4bk40000gn/T/TemporaryItems/NSIRD_x/Ekran Resmi 2026-11-02 10.00.00.png harita'), ['harita']);
  assert.deepEqual(words('https://example.com/a/b?c=1 devam peki yani sayfa'), ['sayfa']);
  assert.deepEqual(words('see src/ui/theme.css and Image Icon'), ['theme.css', 'icon']);
  assert.deepEqual(words('KIRMIZI Işık'), ['kirmizi', 'ışık']);
});

test('R7. A project that moved: its files are not called gone, and two folders of one name are told apart', async () => {
  const env = setup(({ home, write, day }) => {
    const old = path.join(home, 'old', 'shop');
    const now = path.join(home, 'dev', 'shop');
    write(path.join(day, 'rollout-a.jsonl'), rollout({ id: 'one', cwd: old, home }));
    write(path.join(day, 'rollout-b.jsonl'), rollout({ id: 'two', cwd: now, home }));
    write(path.join(now, 'a.txt'));
  });
  try {
    const service = env.service();
    await service.scanAndAnalyze({ bundlePath: 'atlas-known:codex' });
    const w = await service.wrappedView({});
    assert.deepEqual(w.projects.map((p) => p.name).sort(), ['dev/shop', 'old/shop']);
    assert.equal(w.numbers.filesFolderGone, 2);
    assert.equal(w.numbers.filesGone, 1);
    const view = wrappedForWindow(w);
    assert.equal(view.numbers.keptShare, view.numbers.filesKept / 2, 'only files that can be looked for count');
    assert.equal(view.projectCount, 2);
    assert.match(view.story.find((s) => s.id === 'files').text, /2 were in project folders that are no longer where they were/);
    assert.ok(!JSON.stringify(view).includes(env.home), 'no full path');
  } finally {
    env.done();
  }
});
