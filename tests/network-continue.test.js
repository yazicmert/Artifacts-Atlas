import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resumeCommand, toolOfSession } from '../src/provenance/resume-command.js';
import { leftByRewind } from '../src/insights/undo-reach.js';
import { unfinishedWork } from '../src/insights/unfinished.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { copyResume, noResumeText, resumeWhere, undoOfChange, undoText, unfinishedReasons } from '../src/ui/public/network-continue.js';

const ID = '0a1b2c3d-1111-4111-8111-111111111111';
const claude = (over = {}) => ({ adapterId: 'claude-code', externalSessionId: ID, sourcePath: `/Users/alex/.claude/projects/-Users-alex-demo/${ID}.jsonl`, ...over });
const read = (definitionId, sourcePath = '/Users/alex/x', externalSessionId = ID) => ({ adapterId: 'generic-macos-app', externalSessionId, sourcePath, recordSource: { kind: 'definition', definitionId, record: 0 } });
const command = (s, platform = 'darwin') => resumeCommand(s, { platform }).command;

test('each app has its own command to open a chat again, and one without says so', () => {
  assert.equal(command(claude()), `claude --resume ${ID}`);
  assert.equal(command({ ...claude(), adapterId: 'codex-cli', sourcePath: `/Users/alex/.codex/sessions/2026/12/01/rollout-x-${ID}.jsonl` }), `codex resume ${ID}`);
  assert.equal(command(read('gemini-cli')), `gemini --resume ${ID}`);
  assert.equal(command(read('opencode', '/x/opencode.db', 'ses_4f2a9c')), 'opencode -s ses_4f2a9c');
  assert.equal(command(read('goose', '/x/sessions.db', '20261201_3')), 'goose session --resume --session-id 20261201_3');
  assert.equal(command(read('antigravity', `/Users/alex/.gemini/antigravity-cli/brain/${ID}/x.jsonl`)), `agy --conversation ${ID}`);
  // The app's own window, an editor's chat and an extension's task are not opened by those tools
  assert.deepEqual(resumeCommand(read('antigravity', `/Users/alex/.gemini/antigravity/brain/${ID}/x.jsonl`)), { none: 'unknown' });
  assert.deepEqual(resumeCommand(claude({ adapterId: 'cursor-ide' })), { none: 'unknown' });
  assert.deepEqual(resumeCommand(read('cline', `/Users/alex/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/tasks/1/x.json`)), { none: 'unknown' });
  assert.deepEqual(resumeCommand(claude({ adapterId: 'codex-cli', sourcePath: `/Users/alex/.codex/archived_sessions/rollout-${ID}.jsonl` })), { none: 'archived' });
  assert.deepEqual(resumeCommand({ ...claude(), fromPromptHistory: true }), { none: 'deleted' });
  // A definition of the user's own names no tool whose command is known
  assert.equal(toolOfSession({ recordSource: { kind: 'definition', user: true, definitionId: 'gemini-cli' } }), null);
  assert.deepEqual(resumeCommand(null), { none: 'unknown' });
});

test('nothing in a record becomes part of a command', () => {
  for (const id of ['a; rm -rf ~', '$(touch x)', '`id`xxxx', '--dangerous-flag', '../../etc/x', 'a b c d e f', `${ID}\nrm`, `${ID}:file.jsonl`, '', 'constructor']) {
    if (id !== 'constructor') assert.equal(command(claude({ externalSessionId: id })), undefined, id);
    assert.equal(command(read(id)), undefined);
  }
  assert.equal(command(claude({ sourcePath: `/Users/alex/.claude-a"; id; "/projects/x/${ID}.jsonl` })), undefined);
});

test('another account of Claude Code is named in the command, and a chat inside WSL is opened there', () => {
  const work = claude({ sourcePath: `C:\\Users\\alex\\.claude-work\\projects\\x\\${ID}.jsonl` });
  assert.equal(command(work), `CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude --resume ${ID}`);
  const win = resumeCommand(work, { platform: 'win32' });
  assert.equal(win.command, `$env:CLAUDE_CONFIG_DIR="$HOME\\.claude-work"; claude --resume ${ID}`);
  assert.match(resumeWhere(win), /PowerShell/);
  const wsl = resumeCommand(claude({ sourcePath: `\\\\wsl.localhost\\Ubuntu\\home\\alex\\.claude-work\\projects\\x\\${ID}.jsonl` }), { platform: 'win32' });
  assert.deepEqual([wsl.command, wsl.wsl], [`CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude --resume ${ID}`, 'Ubuntu']);
  assert.equal(resumeWhere(wsl), 'Paste it into a terminal inside Ubuntu.');
  assert.equal(resumeWhere(resumeCommand(read('gemini-cli')), 'demo'), 'Paste it into a terminal opened in the folder of demo.');
});

test('every command belongs to an app whose records are read', () => {
  const ids = new Set(fs.readdirSync(new URL('../src/adapters/definitions/', import.meta.url)).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(new URL(`../src/adapters/definitions/${f}`, import.meta.url), 'utf8')).id));
  const src = fs.readFileSync(new URL('../src/provenance/resume-command.js', import.meta.url), 'utf8');
  const tools = [...src.matchAll(/^ {2}'?([a-z-]+)'?: \{ command:/gm)].map((m) => m[1]);
  assert.ok(tools.length > 10);
  assert.deepEqual(tools.filter((t) => !ids.has(t) && t !== 'claude-code' && t !== 'codex'), []);
});

const link = (turn, path, time, over = {}) => ({ turn, path, time, kind: 'changed', how: 'tool', subagent: false, ...over });

test('what /rewind would leave: files only a command or a subagent changed, never one Claude had edited', () => {
  const left = leftByRewind([
    link(0, '/a', 10, { how: 'command' }),
    link(1, '/a', 20),
    link(2, '/a', 30, { how: 'command' }),
    link(2, '/b', 31, { subagent: true }),
    link(2, '/b', 32, { how: 'command' }),
    link(3, '/c', 40, { how: 'command' }),
    link(3, '/c', 41),
    link(3, '/d', null, { how: 'command' }),
    { ...link(3, '/e', 42, { how: 'command' }), kind: 'read' }
  ]);
  assert.deepEqual([...left], [['0|/a', { by: ['command'], all: true }], ['2|/b', { by: ['command', 'subagent'], all: true }], ['3|/c', { by: ['command'], all: false }]]);
});

const run = (kind, failed) => ({ kind, failed: failed ? 1 : 0 });
const prompt = (time, over = {}) => ({ time, timed: true, unread: false, interrupted: false, sessionId: 's', work: `s|${time}`, place: '/p', parts: [], files: new Map(), ...over });
const wrote = (path, ...times) => new Map([[path, { changed: 1, times }]]);

test('unfinished: the last run of a kind in a project ended with an error', () => {
  const one = [prompt(1, { parts: [run('test', true), run('build', false)] }), prompt(2, { parts: [run('build', true)] })];
  assert.deepEqual(unfinishedWork(one), [{ prompt: 0, runs: ['test'], stopped: false }, { prompt: 1, runs: ['build'], stopped: false }]);
  // A later run without an error settles it, also one of another session or app; one elsewhere does not
  assert.deepEqual(unfinishedWork([...one, prompt(3, { sessionId: 'other', parts: [run('test', false), run('build', true), run('build', false)] })]), []);
  // Without a time of its own, what follows in the same chat still came later
  const untimed = (over) => prompt(null, { timed: false, order: 5, ...over });
  const first = prompt(1, { order: 1, parts: [run('test', true)] });
  assert.deepEqual(unfinishedWork([first, untimed({ parts: [run('test', false)] })]), []);
  assert.deepEqual(unfinishedWork([first, untimed({ parts: [run('test', true)] })]).map((u) => u.prompt), [1]);
  assert.equal(unfinishedWork([first, untimed({ sessionId: 'other', parts: [run('test', false)] })]).length, 1);
  assert.equal(unfinishedWork([...one, prompt(3, { place: '/q', parts: [run('test', false)] })]).length, 2);
  // Failed again: only the last one is told
  assert.deepEqual(unfinishedWork([one[0], prompt(5, { parts: [run('test', true)] })]).map((u) => u.prompt), [1]);
  // Two chats at work at once: the run that ended last counts, not the prompt that was asked last
  const ran = (time) => [{ labels: ['test'], time }];
  const long = prompt(1, { sessionId: 'long', calls: ran(9), parts: [run('test', true)] });
  assert.deepEqual(unfinishedWork([long, prompt(2, { sessionId: 'short', calls: ran(3), parts: [run('test', false)] })]).map((u) => u.prompt), [0]);
  assert.deepEqual(unfinishedWork([{ ...long, calls: [{ labels: [], time: 2, agent: ran(9) }], parts: [run('test', false)] }, prompt(2, { sessionId: 'short', calls: ran(3), parts: [run('test', true)] })]), []);
  // What has no time of its own, or is shown without its prompts, says nothing
  assert.deepEqual(unfinishedWork([prompt(1, { timed: false, parts: [run('test', true)] }), prompt(2, { unread: true, parts: [run('test', true)] })]), []);
});

test('unfinished: work the user stopped, unless something went on with it', () => {
  const stopped = [prompt(1, { work: 'w', files: wrote('/a', 1) }), prompt(2, { work: 'w', interrupted: true })];
  assert.deepEqual(unfinishedWork(stopped), [{ prompt: 1, runs: [], stopped: true }]);
  assert.deepEqual(unfinishedWork([...stopped, prompt(3)]), [], 'the chat went on');
  assert.deepEqual(unfinishedWork([...stopped, prompt(3, { sessionId: 'other', files: wrote('/a', 3) })]), [], 'another chat changed its file');
  assert.equal(unfinishedWork([...stopped, prompt(3, { sessionId: 'other', files: wrote('/b', 3) })]).length, 1);
  assert.deepEqual(unfinishedWork([prompt(1, { interrupted: true })]), [], 'nothing was changed');
});

test('the network names unfinished work, newest first, with files saved later, and what /rewind leaves', () => {
  const at = Date.UTC(2026, 10, 2);
  const min = 60000;
  const flow = (sessionId, prompts, links, calls, more = {}) => ({ sessionId, app: 0, tool: 'claude-code', project: { path: '/p', name: 'demo' }, prompts, links, calls, ...more });
  const asked = (time, over = {}) => ({ time, text: 'Do it', work: 0, interrupted: false, correction: false, ...over });
  const net = buildPromptNetwork([
    flow('one', [asked(at)], [link(0, '/p/a.js', at + min, { how: 'command', lines: 2 })], [{ kind: 'command', labels: ['test'], failed: true, changed: [], read: [], time: at + 2 * min, turn: 0 }]),
    flow('two', [asked(at + 60 * min, { interrupted: true })], [link(0, '/p/b.js', at + 61 * min, { lines: 1 })], [])
  ], { savedAt: (p) => (p.endsWith('b.js') ? at + 600 * min : at + min) });
  assert.deepEqual(net.unfinished.map((u) => [net.prompts[u.prompt].sessionId, u.runs, u.stopped, u.savedLater]), [['two', [], true, true], ['one', ['test'], false, false]]);
  const of = (id) => net.prompts.find((p) => p.sessionId === id).files[0].left;
  assert.deepEqual([of('one'), of('two')], [{ by: ['command'], all: true }, undefined]);
});

test('the words claim no more than is known', async () => {
  const files = [{ file: 0, changed: true, left: { by: ['command'], all: true } }, { file: 1, changed: true, left: { by: ['subagent'], all: false } }, { file: 2, changed: true }];
  const name = (i) => ['a.js', 'b.js', 'c.js'][i];
  const edits = { command: '/rewind', reach: 'edits' };
  assert.equal(undoText({ files }, edits, 'Claude Code', name), '/rewind in Claude Code would likely leave a.js and b.js as they are: changed by a command and by a subagent, at least in part.');
  assert.equal(undoText({ files: [files[2]] }, edits, 'Claude Code', name), '');
  assert.equal(undoText({ files }, null, 'Cursor', name), '', 'nothing is said of an app whose documentation was not read');
  assert.match(undoText({ files }, { command: null, reach: 'none' }, 'Codex', name), /names none that puts files back/);
  assert.equal(undoOfChange(files[0], edits, 'Claude Code'), 'Changed by a command: /rewind in Claude Code would likely leave it.');
  assert.equal(undoOfChange(files[2], edits, 'Claude Code'), '');
  assert.deepEqual(unfinishedReasons({ runs: ['test'], stopped: true, savedLater: true }), ['Tests ended with an error, and no later run without one is recorded', 'You stopped it, and no later prompt picked it up', 'One of its files was saved again later']);
  assert.match(noResumeText({ none: 'unknown' }, 'Cursor'), /No command .* is known here/);
  const box = {};
  const session = { resume: { command: 'claude --resume x', anywhere: true } };
  let got = null;
  await copyResume({ session, project: 'demo', box, escapeHtml: (s) => s, copy: async (t) => { got = t; } });
  assert.equal(got, 'claude --resume x');
  assert.match(box.innerHTML, /Copied\. Paste it into a terminal\./);
  await copyResume({ session, project: 'demo', box, escapeHtml: (s) => s, copy: async () => { throw new Error('no'); } });
  assert.match(box.innerHTML, /claude --resume x.*Could not copy/);
});
