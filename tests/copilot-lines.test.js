import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lineChain, lineMoments, lineOrigins, placeOfRanges } from '../src/insights/line-origins.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { readTurns } from '../src/insights/prompt-flow.js';
import { loadAppDefinitions } from '../src/adapters/app-definitions.js';
import { readRecordFile } from '../src/adapters/record-formats.js';
import { placeText } from '../src/ui/public/change-panel.js';

/*
 * Copilot Chat's changes in VS Code: which lines a prompt changed, from the ranges VS Code recorded
 * and the old and new text of the call itself, of which only marks and numbers are left (AGENTS.md
 * rule 6). A line may stay unknown; it must never be given to a prompt that did not change it.
 */

/** A replacement as Copilot's tool makes it: what old and new share at both ends is cut off. */
function editOf(file, oldText, newText, cut = true) {
  const at = file.indexOf(oldText);
  let head = 0;
  while (cut && head < oldText.length && head < newText.length && oldText[head] === newText[head]) head += 1;
  let tail = 0;
  while (cut && tail < oldText.length - head && tail < newText.length - head && oldText.at(-1 - tail) === newText.at(-1 - tail)) tail += 1;
  const point = (offset) => {
    const before = file.slice(0, offset).split('\n');
    return [before.length, before.at(-1).length + 1];
  };
  const [startLineNumber, startColumn] = point(at + head);
  const [endLineNumber, endColumn] = point(at + oldText.length - tail);
  return { range: { startLineNumber, startColumn, endLineNumber, endColumn }, text: newText.slice(head, newText.length - tail) };
}
const numbers = ({ range: r, text }) => [r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn, text.split('\n').length - 1, text.split('\n').at(-1).length, text.length];
const placeFor = (file, before, after, cut = true) => placeOfRanges([numbers(editOf(file, before, after, cut))], [{ before, after }]);
const marks = (place) => place.hunks.map((h) => h.marks).join('|');

test('the texts of a call say which lines of its range stayed', () => {
  const file = 'one\n  two\n  three\nfour\n';
  assert.equal(marks(placeFor(file, '  two\n', '  TWO\n')), '-+', 'one line');
  assert.deepEqual(placeFor(file, 'one\n  two', 'one\n  new\n  two').hunks, [{ oldStart: 1, oldLines: 0, newStart: 2, newLines: 1, marks: '+' }], 'a line put between two alike');
  assert.equal(marks(placeFor(file, '  two\n  three\n', '  three\n')), '-', 'one of two alike');
  assert.equal(marks(placeFor(file, 'one\n  two\n  three\nfour', 'one!\n  two\n  three\nfour!')), '-+  -+', 'those between the first and the last change');
  // What stands in the line after the text is not known: "four" can be a whole line, or not
  assert.equal(marks(placeFor(file, 'four', 'four\nfifth')), '?!+');
  // Begun inside a line: how much stands before it is known, not what
  assert.equal(marks(placeFor(file, 'two\n  three', 'new\n  two\n  three')), '?+!');
  assert.equal(marks(placeFor(file, 'two\n  three', 'new\n   two\n  three')), '-++', 'another indent is another line');
});

test('without texts that fit the range, only what the numbers say', () => {
  const file = 'one\n  two\n  three\nfour\n';
  const range = (before, after) => numbers(editOf(file, before, after));
  assert.equal(marks(placeOfRanges([range('  two\n', '  TWO\n')])), '-+');
  assert.equal(marks(placeOfRanges([range('one\n  two', 'one\nmore\n  two')])), '+');
  for (const texts of [[], [{ before: null, after: null }], [{ before: 'other\n  two', after: 'other\n  NEW\n  two!' }]]) assert.equal(marks(placeOfRanges([range('one\n  two\n  three', 'one!\n  two\n  three!')], texts)), '???!!!');
  // An older version records the whole text of the call, with the lines around the change
  assert.equal(marks(placeFor(file, 'one\n  two\n  three', 'one\n  TWO\n  three', false)), '???!!!');
  // Two of its texts fit the range and say otherwise
  const texts = [{ before: 'ab\nx\ncd', after: 'aB\nx\nCd' }, { before: 'ab\ny\ncd', after: 'aB\nx\nCd' }];
  const [first, second] = texts.map((t) => numbers(editOf('ab\nx\ncd\n', 'ab\nx\ncd', t.after)));
  assert.deepEqual(first, second);
  assert.equal(marks(placeOfRanges([first], [texts[0]])), '-+ -+');
  assert.equal(marks(placeOfRanges([first], texts)), '???!!!');
  for (const bad of [[[1, 1, 1]], [null], [[2, 1, 1, 1, 0, 0, 0]], [[1, 1, 1, 1, 0, 0, 0]], [[1, 1, 1, 1, 0, 0, '1']], []]) assert.equal(placeOfRanges(bad), null);
  // Several in one call come from the bottom up; in another order nothing is said
  const [top, low] = [range('one', 'ONE'), range('four', 'FOUR')];
  assert.deepEqual(placeOfRanges([low, top]).hunks.map((h) => [h.oldStart, h.newStart]), [[1, 1], [4, 4]]);
  assert.equal(placeOfRanges([top, low]), null);
});

test('a text the tool found only by likeness: the lines it kept are not said to have stayed', () => {
  // The file has "keep( 1 )", the call "keep(1)" in both its texts: the tool wrote the call's
  const [before, after] = ['start\nkeep(1)\nend;', 'START\nkeep(1)\nend.'];
  assert.equal(marks(placeOfRanges([[1, 1, 3, 5, 2, 4, after.length]], [{ before, after }])), '???!!!');
  // With lines around the change the tool cuts whole ones, and the range looks like an exact one
  const around = (t) => `top\n${t}\nlow`;
  assert.equal(marks(placeOfRanges([[2, 1, 4, 5, 2, 4, after.length]], [{ before: around(before), after: around(after) }])), '???!!!');
});

test('a line is given only to the prompt that changed it, over many edits', () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) >> 8) % n;
  let next = 0;
  const line = () => ' '.repeat(rnd(3) * 2) + ['a', 'ab', 'end', '}'][rnd(4)] + (next += 1);
  let told = 0;
  let all = 0;
  for (let round = 0; round < 500; round++) {
    let lines = Array.from({ length: 4 + rnd(20) }, () => ({ text: line(), by: 0 }));
    const changes = [{ id: 0, place: { whole: lines.length } }];
    const cut = round % 5 !== 0;
    for (let id = 1; id < 7; id++) {
      const from = rnd(lines.length);
      const old = lines.slice(from, from + 1 + rnd(6));
      // Some lines stay, some go, some are new; the call names them all
      const now = old.flatMap((l) => {
        const what = rnd(5);
        return what === 0 ? [] : what === 1 ? [{ text: l.text + 'x', by: id }] : what === 2 ? [{ text: line(), by: id }, l] : [l];
      });
      const text = (list) => list.map((l) => l.text).join('\n');
      if (!now.length || text(old) === text(now)) continue;
      const file = `${text(lines)}\n`;
      // Some calls begin at the first letter of a line, or end before its last one
      const begin = rnd(3) || !old[0].text.startsWith('  ') || !now[0].text.startsWith('  ') ? 0 : 2;
      const end = rnd(3) || old.at(-1).text.at(-1) !== now.at(-1).text.at(-1) ? undefined : -1;
      const [before, after] = [old, now].map((list) => text(list).slice(begin, end));
      const at = text(lines.slice(0, from)).length + (from ? 1 : 0) + begin;
      if (!before || before === after || file.indexOf(before) !== at) continue;
      changes.push({ id, place: placeFor(file, before, after, cut) });
      lines = [...lines.slice(0, from), ...now, ...lines.slice(from + old.length)];
    }
    const { runs, length } = lineOrigins(changes);
    assert.equal(length, lines.length, 'how long the file is stays known');
    const by = runs.flatMap((r) => Array(r.n).fill(r.id));
    by.forEach((id, i) => {
      if (id !== null) assert.equal(id, lines[i].by, `round ${round}, line ${i + 1}`);
      told += id !== null;
      all += 1;
    });
    // A link only where a line was surely taken out
    for (const l of lineChain(changes).links) assert.ok(l.own <= l.lines && l.lines > 0);
  }
  assert.ok(told / all > 0.7, `${told} of ${all}`);
});

test('of a change no line of which is sure, where it was made is still said', () => {
  const [, m] = lineMoments([{ id: 1, at: 1, place: { whole: 9 } }, { id: 2, at: 2, place: { hunks: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, marks: '??!!!' }], context: 0 } }]);
  assert.deepEqual([m.spans, m.cuts, m.near, m.length], [[], [], [[3, 5]], 10]);
  assert.match(placeText(m, (r) => `lines ${r[0].join(' to ')}`), /^It was made in lines 3 to 5 of 10\. Which of them it changed is not recorded\./);
});

/** A chat as VS Code keeps it: each request with its calls, each call with the edits it made. */
function chat(root, requests, { log = false } = {}) {
  const dir = path.join(root, 'User', 'workspaceStorage', '0f1e2d3c4b5a69788796a5b4c3d2e1f0', 'chatSessions');
  fs.mkdirSync(dir, { recursive: true });
  const T0 = 1765400000000;
  const made = requests.map(({ calls, events, extra = [] }, r) => ({
    requestId: `r${r}`,
    timestamp: T0 + r * 60000,
    message: { text: `Request ${r}` },
    ...(events ? { editedFileEvents: events } : {}),
    response: calls.flatMap((c, i) => [
      { kind: 'toolInvocationSerialized', toolId: 'copilot_x', toolCallId: `c${r}-${i}`, isComplete: true, startedAt: T0 + r * 60000 + i * 1000, completedAt: T0 + r * 60000 + i * 1000 + 500, ...(c.failed ? { resultError: true } : {}) },
      ...(c.edits ? [{ kind: 'textEditGroup', uri: { $mid: 1, scheme: 'file', path: c.file }, edits: [...c.edits.map((e) => [e]), []], done: true }] : [])
    ]).concat(extra),
    result: { metadata: { toolCallRounds: [{ toolCalls: calls.map((c, i) => ({ id: `c${r}-${i}`, name: c.name, arguments: JSON.stringify(c.args) })) }] } }
  }));
  const head = { version: 3, sessionId: '6b0f3c2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f', creationDate: T0 };
  const file = path.join(dir, `${head.sessionId}.json${log ? 'l' : ''}`);
  // The change log: the request as it was asked, then its parts one by one, a group changing later
  const steps = !log ? [] : [{ kind: 0, v: { ...head, requests: [] } }, ...made.flatMap((q, r) => [
    { kind: 2, k: ['requests'], v: [{ ...q, response: [], result: {} }] },
    ...q.response.flatMap((p, i) => [{ kind: 2, k: ['requests', r, 'response'], v: [p.edits ? { ...p, edits: p.edits.slice(0, 1), done: false } : p] }, ...(p.edits ? [{ kind: 2, k: ['requests', r, 'response'], i, v: [p] }] : [])]),
    { kind: 1, k: ['requests', r, 'result'], v: q.result }
  ])];
  fs.writeFileSync(file, log ? steps.map((s) => JSON.stringify(s)).join('\n') + '\n' : JSON.stringify({ ...head, requests: made }));
  return file;
}
const spec = loadAppDefinitions().definitions.find((d) => d.id === 'vscode-copilot-chat').records[0];
const F = '/Users/alex/demo/cart.js';
const create = (text, file = F) => ({ name: 'create_file', file, args: { filePath: file, content: text }, edits: [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text }] });
const replace = (now, before, after, more = {}) => ({ name: 'replace_string_in_file', file: F, args: { filePath: F, oldString: before, newString: after }, edits: [editOf(now, before, after)], ...more });

function linesAfter(requests, options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-copilot-lines-'));
  try {
    const file = chat(root, requests, options);
    const read = (o) => [...readRecordFile(file, { definition: spec }, o)];
    // The scan keeps neither the ranges nor the text
    const scan = JSON.stringify(read({ withText: false }));
    for (const x of ['places', 'hunks', 'SECRET']) assert.ok(!scan.includes(x), x);
    // What says where holds numbers and the path only
    const places = read({ withText: true }).flatMap((r) => (r.type === 'assistant' ? r.message.content : [])).flatMap((b) => b.places || []);
    assert.ok(!/SECRET/.test(JSON.stringify(places)));
    const { links, turns } = readTurns(file, { withLinks: true, records: read({ withText: true }) });
    const net = buildPromptNetwork([{ app: { key: 'copilot', name: 'GitHub Copilot' }, sessionId: 's', project: { name: 'demo', path: '/Users/alex/demo' }, numbers: { startedAt: 1765400000000 }, prompts: turns.map((t, i) => ({ time: t.time, text: `Request ${i}`, work: i })), links, calls: [] }]);
    return { places, file: net.files.find((f) => f.name.endsWith('cart.js')), net };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const says = ({ file, net }) => file.lines.runs.map((r) => [r.n, r.prompt === null ? null : net.prompts[r.prompt].text]);

test('a chat in VS Code: its lines are told from the ranges, in the file and in the change log', () => {
  const one = 'SECRET a\nSECRET b\nSECRET c\n';
  const two = 'SECRET a\nSECRET b\nSECRET new\nSECRET c\n';
  for (const log of [false, true]) {
    const got = linesAfter([{ calls: [create(one)] }, { calls: [replace(one, 'SECRET b\nSECRET c', 'SECRET b\nSECRET new\nSECRET c')] }, { calls: [replace(two, 'SECRET a', 'SECRET A')] }], { log });
    assert.equal(got.places.length, 3);
    // The line after the new one begins like it: the call's own texts say which of the two is new
    assert.deepEqual([got.file.lines.length, says(got)], [4, [[1, 'Request 2'], [1, 'Request 0'], [1, 'Request 1'], [1, 'Request 0']]]);
  }
});

test('several replacements in one call, also with the line ends of Windows', () => {
  const one = 'SECRET a\nSECRET b\nSECRET c\nSECRET d\nSECRET e\n';
  const top = ['SECRET a\nSECRET b\nSECRET c', 'SECRET A\nSECRET b\nSECRET C'];
  const low = ['SECRET d\nSECRET e', 'SECRET d\nSECRET e\nSECRET f'];
  const crlf = (t) => t.replace(/\n/g, '\r\n');
  const edits = [editOf(one, ...low), editOf(one, ...top)].map((e) => ({ ...e, text: crlf(e.text) }));
  const call = { name: 'multi_replace_string_in_file', file: F, args: { replacements: [top, low].map(([o, n]) => ({ filePath: F, oldString: crlf(o), newString: crlf(n) })) }, edits };
  const got = linesAfter([{ calls: [create(crlf(one))] }, { calls: [call] }]);
  assert.deepEqual([got.file.lines.length, says(got)], [6, [[1, 'Request 1'], [1, 'Request 0'], [1, 'Request 1'], [1, 'Request 0'], [1, null], [1, 'Request 1']]]);
});

test('what the record leaves open is not filled in', () => {
  const one = 'SECRET a\nSECRET b\n';
  const edit = replace(one, 'SECRET b', 'SECRET B');
  const known = (requests) => linesAfter(requests).file.lines?.known ?? 0;
  assert.equal(known([{ calls: [create(one)] }, { calls: [edit] }]), 2);
  // A patch replaces the whole file: which lines it changed is not recorded
  const patch = { name: 'apply_patch', file: F, args: { input: `*** Begin Patch\n*** Update File: ${F}\n@@\n-SECRET b\n+SECRET B\n*** End Patch` }, edits: [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 1 }, text: 'SECRET a\nSECRET B\n' }] };
  assert.equal(known([{ calls: [create(one)] }, { calls: [patch] }]), 0);
  // Two calls and one group: which of them it was is not recorded
  assert.equal(known([{ calls: [create(one)] }, { calls: [edit, { ...edit, edits: null }] }]), 0);
  // A call that ended with an error made none
  assert.equal(known([{ calls: [create(one)] }, { calls: [{ ...edit, edits: null, failed: true }, edit] }]), 2);
  // One that failed in part did: its lines are not told, and those before it no more
  assert.equal(known([{ calls: [create(one)] }, { calls: [{ ...edit, failed: true }] }]), 0);
  // Edits another program had already made on the disk
  assert.equal(known([{ calls: [create(one)] }, { calls: [edit] }, { calls: [], extra: [{ kind: 'textEditGroup', isExternalEdit: true, uri: { path: F }, edits: [[edit.edits[0]]] }] }]), 2);
  // Kept (1) changes nothing; undone (2) or changed by hand (3), what was known is given up
  for (const [eventKind, n] of [[1, 2], [2, 0], [3, 0]]) assert.equal(known([{ calls: [create(one)] }, { calls: [edit] }, { calls: [], events: [{ uri: { path: F }, eventKind }] }]), n, `event ${eventKind}`);
  // Said with the last change before it, and with no earlier one
  const undone = linesAfter([{ calls: [create(one)] }, { calls: [edit] }, { calls: [], events: [{ uri: { path: F }, eventKind: 2 }] }]);
  assert.deepEqual(undone.places.map((p) => Boolean(p.after)), [false, true]);
});

test('a replacement that changed nothing is no change, and one that failed in part is one of the files it changed', () => {
  const one = 'SECRET a\nSECRET b\n';
  const G = '/Users/alex/demo/list.js';
  const many = (edits, extra = [], ...list) => ({ calls: [{ name: 'multi_replace_string_in_file', file: F, args: { replacements: list.map(([filePath, o, n]) => ({ filePath, oldString: o, newString: n })) }, edits, failed: true }], extra });
  const changed = ({ net }) => Object.fromEntries(net.files.filter((f) => f.changedBy).map((f) => [f.name.split('/').pop(), [f.changedBy, f.lines?.known ?? 0]]));
  const made = { calls: [create(one)] };
  for (const log of [false, true]) {
    // The text was not found; an older version records no error, and no edit
    assert.deepEqual(changed(linesAfter([made, { calls: [replace(one, 'SECRET b', 'SECRET B', { edits: null })] }], { log })), { 'cart.js': [1, 2] });
    // One of two files: only that one, with the lines it got
    const half = many([editOf(one, 'SECRET b', 'SECRET B')], [], [F, 'SECRET b', 'SECRET B'], [G, 'SECRET x', 'SECRET y']);
    assert.deepEqual(changed(linesAfter([made, half], { log })), { 'cart.js': [2, 2] });
    // One of two places in a file: which text it was is not recorded, but the range is
    const part = many([editOf(one, 'SECRET b', 'SECRET B')], [], [F, 'SECRET b', 'SECRET B'], [F, 'SECRET x', 'SECRET y']);
    assert.deepEqual(changed(linesAfter([made, part], { log })), { 'cart.js': [2, 2] });
    assert.deepEqual(changed(linesAfter([made, many(null, [], [F, 'SECRET x', 'SECRET y'])], { log })), { 'cart.js': [1, 2] });
  }
  // A chat that records no edits at all says nothing by that
  assert.deepEqual(changed(linesAfter([{ calls: [replace(one, 'SECRET b', 'SECRET B', { edits: null })] }])), { 'cart.js': [1, 0] });
});

test('a Windows path is the same file as the address VS Code writes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-copilot-win-'));
  try {
    const file = chat(root, [{ calls: [{ ...create('a\nb\n', 'C:\\demo\\cart.js'), file: '/c:/demo/cart.js' }] }]);
    const places = [...readRecordFile(file, { definition: spec }, { withText: true })].flatMap((r) => (r.type === 'assistant' ? r.message.content : [])).flatMap((b) => b.places || []);
    assert.deepEqual(places, [{ path: 'C:\\demo\\cart.js', place: { whole: 2 } }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
