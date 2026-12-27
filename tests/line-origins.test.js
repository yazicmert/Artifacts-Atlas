import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hunkPlace, lineMoments, lineOrigins, placeOfDiff, placeOfHunks } from '../src/insights/line-origins.js';
import { buildWrapped } from '../src/insights/prompt-flow.js';
import { buildPromptNetwork } from '../src/insights/prompt-network.js';
import { lineRanges } from '../src/ui/public/network/model.js';
import { linesSummary, storyNote } from '../src/ui/public/network/notes.js';
import { fileStory } from '../src/ui/public/network/stories.js';
import { rangeText } from '../src/ui/public/network/words.js';

/*
 * Which prompt changed which lines last, from line numbers and marks only. A line may be left
 * unknown; it must never be given to a prompt that did not change it.
 */
const SECRET = 'SECRET_LINE';
const perLine = ({ runs }) => runs.flatMap((r) => Array(r.n).fill(r.id));

/** Changes at several places of a file as hunks with `context` lines around, joined where they meet. */
function hunksOf(before, edits, context) {
  const hunks = [];
  let shift = 0;
  let last = null;
  for (const { at, del, add } of edits) {
    const from = Math.max(0, at - context);
    if (last && from <= last.end) {
      last.lines.splice(last.lines.length - last.tail);
      last.lines.push(...before.slice(last.done, at).map((x) => ` ${x}`));
    } else {
      last = { from, newFrom: from + shift, lines: before.slice(from, at).map((x) => ` ${x}`) };
      hunks.push(last);
    }
    last.done = at + del;
    last.end = Math.min(before.length, last.done + context);
    last.tail = last.end - last.done;
    last.lines.push(...before.slice(at, last.done).map((x) => `-${x}`), ...add.map((x) => `+${x}`), ...before.slice(last.done, last.end).map((x) => ` ${x}`));
    shift += add.length - del;
  }
  return hunks.map(({ from, newFrom, lines }) => {
    const oldLines = lines.filter((l) => l[0] !== '+').length;
    const newLines = lines.filter((l) => l[0] !== '-').length;
    // With no line on a side, a diff names the line before it
    return { oldStart: from + (oldLines ? 1 : 0), oldLines, newStart: newFrom + (newLines ? 1 : 0), newLines, lines };
  });
}
const asText = (hunks) => hunks.map((h) => `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}\n`).join('');

test('a line is given to the prompt that really changed it last, and to no other', () => {
  let seed = 11;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) >> 8) % n;
  let told = 0;
  let all = 0;
  for (let round = 0; round < 400; round++) {
    const context = [0, 1, 3][round % 3];
    const known = round % 2 === 0;
    const size = rnd(40);
    // Each line carries who wrote it: what the answer is held against
    let file = Array.from({ length: size }, () => ({ by: known ? 0 : null }));
    const changes = known ? [{ id: 0, place: { whole: size } }] : [];
    for (let k = 1; k < 8; k++) {
      const edits = [];
      for (let at = rnd(8); at <= file.length && edits.length < 3; at += 1 + rnd(14)) {
        const del = Math.min(rnd(4), file.length - at);
        const add = Array.from({ length: rnd(5) }, () => ({ by: k }));
        if (del || add.length) edits.push({ at, del, add });
        at += del;
      }
      if (!edits.length) continue;
      const hunks = hunksOf(file, edits, context).map((h) => ({ ...h, lines: h.lines.map((l) => l[0]) }));
      const place = round % 5 === 0 ? placeOfDiff(asText(hunks)) : placeOfHunks(hunks, { context });
      assert.ok(place);
      for (const { at, del, add } of [...edits].reverse()) file.splice(at, del, ...add);
      changes.push({ id: k, place });
    }
    const said = lineOrigins(changes);
    const lines = perLine(said);
    if (known) {
      assert.equal(said.length, file.length);
      assert.deepEqual(lines, file.map((l) => l.by), `round ${round}`);
    }
    assert.ok(lines.length <= file.length);
    if (said.length !== null) assert.equal(said.length, file.length);
    lines.forEach((id, i) => id !== null && assert.equal(id, file[i].by, `round ${round}, line ${i + 1}`));
    file.forEach((l, i) => l.by !== null && assert.equal(lines[i], l.by, `round ${round}, line ${i + 1}`));
    told += lines.filter((id) => id !== null).length;
    all += file.length;
  }
  assert.ok(told > all / 2);
});

test('after a change nobody recorded, what was known before is given up', () => {
  const at = (oldStart, oldLines, newLines, marks) => ({ hunks: [{ oldStart, oldLines, newStart: oldStart, newLines, marks }], context: 3 });
  // A place that is not recorded
  assert.deepEqual(lineOrigins([{ id: 1, place: { whole: 9 } }, { id: 2, place: null }]), { runs: [], length: null });
  // A change past the end of the file as it was known
  assert.deepEqual(lineOrigins([{ id: 1, place: { whole: 9 } }, { id: 2, place: at(20, 6, 7, '   +   ') }]).runs, [{ n: 22, id: null }, { n: 1, id: 2 }]);
  // Fewer unchanged lines after a change than the app keeps say the file ended there: it was longer
  const ends = lineOrigins([{ id: 1, place: { whole: 30 } }, { id: 2, place: at(5, 4, 5, '   + ') }]);
  assert.deepEqual(ends, { runs: [{ n: 7, id: null }, { n: 1, id: 2 }, { n: 1, id: null }], length: 9 });
  // Two parts that do not fit each other are not taken at all
  const wrong = { hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, marks: ' +' }, { oldStart: 9, oldLines: 1, newStart: 9, newLines: 2, marks: ' +' }], context: 0 };
  assert.deepEqual(lineOrigins([{ id: 1, place: { whole: 30 } }, { id: 2, place: wrong }]), { runs: [], length: null });
  assert.deepEqual(lineOrigins([{ id: 1, place: { whole: 4 } }, { id: 2, place: { whole: 0 } }]), { runs: [], length: 0 });
});

test('a place holds numbers and marks only, and nothing when it does not add up', () => {
  const hunk = { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [` ${SECRET}`, `-${SECRET}`, `+${SECRET}`, '\\ No newline at end of file'] };
  assert.deepEqual(hunkPlace(hunk), { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, marks: ' -+' });
  for (const bad of [null, {}, { ...hunk, oldLines: 3 }, { ...hunk, newStart: '1' }, { ...hunk, lines: 'x' }, { ...hunk, lines: [SECRET, '-a', '+a'] }, { ...hunk, lines: [1, '-a', '+a'] }]) assert.equal(hunkPlace(bad), null);
  assert.equal(placeOfHunks([]), null);
  assert.equal(placeOfHunks([hunk, null]), null);
  assert.ok(placeOfHunks([hunk], { counts: { added: 1, removed: 1 } }));
  // A part of a long change is missing
  assert.equal(placeOfHunks([hunk], { counts: { added: 40, removed: 1 } }), null);
  assert.equal(placeOfDiff('no diff'), null);
  assert.equal(placeOfDiff('@@ -1,3 +1,3 @@\n a\n-b\n+c\n'), null);
  // A line of the file that looks like a diff's own
  assert.equal(placeOfDiff('--- a\n+++ b\n@@ -1,2 +1,2 @@\n--- old\n+@@ -9 +9 @@\n same\n').hunks[0].marks, '-+ ');
});

const T0 = Date.UTC(2026, 10, 1, 10);
const at = (min) => new Date(T0 + min * 60000).toISOString();

async function networkOf(records, { rollout = null, extra = {} } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-lines-')));
  try {
    const project = path.join(root, 'shop');
    const id = '11111111-2222-4333-8444-777777777777';
    const file = path.join(root, rollout ? `rollout-2026-11-01T10-00-00-${id}.jsonl` : `${id}.jsonl`);
    fs.writeFileSync(file, records(project, id).map((r) => JSON.stringify(r)).join('\n') + '\n');
    const wrapped = await buildWrapped([{ id, externalSessionId: id, sourcePath: file }], { withLinks: true });
    for (const s of wrapped.sessions) s.project = { name: 'shop', path: project };
    assert.ok(!JSON.stringify(wrapped.sessions.map((s) => s.links)).includes(SECRET));
    const net = buildPromptNetwork(wrapped.sessions, extra);
    assert.ok(!JSON.stringify(net).includes(SECRET));
    return net;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const linesIn = (net, name) => net.files.find((f) => f.name === name)?.lines || null;

const claude = (project, sessionId) => {
  const base = { sessionId, cwd: project };
  let n = 0;
  return {
    f: (...p) => path.join(project, ...p),
    ask: (min, id, text) => ({ ...base, type: 'user', promptId: id, timestamp: at(min), origin: { kind: 'human' }, message: { role: 'user', content: text } }),
    call: (min, id, name, input, toolUseResult, isError = false) => {
      const call = `c${++n}`;
      return [
        { ...base, type: 'assistant', timestamp: at(min), message: { role: 'assistant', content: [{ type: 'tool_use', id: call, name, input }] } },
        { ...base, type: 'user', promptId: id, timestamp: at(min), toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, is_error: isError, content: SECRET }] } }
      ];
    }
  };
};
const hunk = (start, marks) => ({ oldStart: start, oldLines: marks.replace(/\+/g, '').length, newStart: start, newLines: marks.replace(/-/g, '').length, lines: [...marks].map((c) => c + SECRET) });

test('Claude Code: writes, edits and commands give a file its lines; what has no place gives none', async () => {
  const net = await networkOf((project, sid) => {
    const { f, ask, call } = claude(project, sid);
    const written = `${SECRET}\n`.repeat(20);
    const bash = (files) => ({ stdout: SECRET, bashEditDiff: { moreFiles: 0, files: files.map(([p, h]) => ({ filePath: p, hunks: h })), changedFiles: files.map(([p]) => p), changedLines: files.map(([, , c]) => c), createdFiles: [f('made.js')] } });
    return [
      ask(0, 'p1', 'Build the cart'),
      ...call(1, 'p1', 'Write', { file_path: f('cart.js'), content: written }, { type: 'create', filePath: f('cart.js'), content: written, structuredPatch: [] }),
      ...call(2, 'p1', 'Write', { file_path: f('old.js'), content: written }, { type: 'create', filePath: f('old.js'), content: written, structuredPatch: [] }),
      ask(10, 'p2', 'Fix the total'),
      ...call(11, 'p2', 'Edit', { file_path: f('cart.js'), old_string: SECRET, new_string: SECRET }, { filePath: f('cart.js'), oldString: SECRET, originalFile: SECRET, structuredPatch: [hunk(5, '   --+++   ')] }),
      // One that failed changed nothing
      ...call(12, 'p2', 'Edit', { file_path: f('cart.js'), old_string: SECRET, new_string: SECRET }, 'Error', true),
      // One the app says nothing about: what was known of this file is given up
      ...call(13, 'p2', 'Edit', { file_path: f('old.js'), old_string: SECRET, new_string: SECRET }),
      // The same file in a worktree is another copy of it
      ...call(14, 'p2', 'Edit', { file_path: f('.claude', 'worktrees', 'one', 'cart.js'), old_string: SECRET, new_string: SECRET }),
      ask(20, 'p3', 'Run the script'),
      ...call(21, 'p3', 'Bash', { command: 'node fix.js' }, bash([
        [f('cart.js'), [hunk(19, '   +')], { added: 1, removed: 0 }],
        [f('made.js'), undefined, { added: 7, removed: 0 }],
        // Not all of a long change is there
        [f('long.js'), [hunk(1, '+   ')], { added: 90, removed: 0 }]
      ]))
    ];
  }, { extra: { savedAt: (p) => T0 + (p.endsWith('made.js') ? 60 : 21) * 60000 } });
  const cart = linesIn(net, 'cart.js');
  assert.deepEqual(cart.runs, [{ n: 7, prompt: 0 }, { n: 3, prompt: 1 }, { n: 11, prompt: 0 }, { n: 1, prompt: 2 }]);
  assert.deepEqual([cart.known, cart.length, cart.at, cart.later], [22, 22, T0 + 21 * 60000, false]);
  assert.equal(linesIn(net, 'old.js'), null);
  assert.equal(linesIn(net, 'long.js'), null);
  const made = linesIn(net, 'made.js');
  assert.deepEqual([made.runs, made.length, made.later], [[{ n: 7, prompt: 2 }], 7, true]);

  // In words: only the prompt whose lines are left says so, after its last change
  const said = fileStory(net, net.files.findIndex((f) => f.name === 'cart.js')).chapters.flatMap((c) => c.entries).map((e) => storyNote(net, e));
  assert.match(said[0], /the last to change lines 1–7 and 11–21/);
  assert.match(said[1], /the last to change lines 8–10/);
  assert.match(said[2], /the last to change line 22/);
});

test('Claude Code: nothing is told of a file others may have changed, one that is gone, or changes without a time', async () => {
  const records = (project, sid, { f, ask, call } = claude(project, sid)) => [
    ask(0, 'p1', 'Go'),
    ...call(1, 'p1', 'Write', { file_path: f('a.js'), content: 'x\n' }, { type: 'create', structuredPatch: [] })
  ];
  assert.equal(linesIn(await networkOf(records), 'a.js').known, 1);
  assert.equal(linesIn(await networkOf(records, { extra: { isHere: () => false } }), 'a.js'), null);
  assert.equal(linesIn(await networkOf(records, { extra: { statusOf: () => 'gone' } }), 'a.js'), null);
  assert.equal(linesIn(await networkOf((project, sid) => records(project, sid).map(({ timestamp: _t, ...r }) => r)), 'a.js'), null);
  // A prompt outside the period: its lines are not said to be another's
  const later = await networkOf((project, sid) => {
    const { f, ask, call } = claude(project, sid);
    return [...records(project, sid, { f, ask, call }), ask(50, 'p2', 'More'), ...call(51, 'p2', 'Edit', { file_path: f('a.js'), old_string: 'a', new_string: 'b' }, { structuredPatch: [hunk(1, ' ++')] })];
  }, { extra: { from: T0 + 40 * 60000 } });
  assert.deepEqual(linesIn(later, 'a.js').runs, [{ n: 1, prompt: null }, { n: 2, prompt: 0 }]);
});

test('Codex: a finished file change gives its place by the diff it records', async () => {
  const net = await networkOf((project, id) => {
    const f = (...p) => path.join(project, ...p);
    const did = (min, call, changes, status = 'completed') => ({ timestamp: at(min), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', id: call, status, changes } } });
    const say = (min, message) => ({ timestamp: at(min), type: 'event_msg', payload: { type: 'user_message', message } });
    return [
      { timestamp: at(0), type: 'session_meta', payload: { id, cwd: project, source: 'cli' } },
      say(0, 'Build it'),
      did(1, 'e1', { [f('a.js')]: { type: 'add', content: `${SECRET}\n`.repeat(6) }, [f('b.js')]: { type: 'add', content: SECRET } }),
      say(5, 'Change it'),
      did(6, 'e2', { [f('a.js')]: { type: 'update', unified_diff: `@@ -2,3 +2,4 @@\n ${SECRET}\n-${SECRET}\n+${SECRET}\n+${SECRET}\n ${SECRET}\n`, move_path: null } }),
      did(7, 'e3', { [f('a.js')]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-x\n+y\n', move_path: null } }, 'failed'),
      did(8, 'e4', { [f('b.js')]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-x\n+y\n', move_path: f('c.js') } })
    ];
  }, { rollout: true });
  assert.deepEqual(linesIn(net, 'a.js').runs, [{ n: 2, prompt: 0 }, { n: 2, prompt: 1 }, { n: 3, prompt: 0 }]);
  assert.equal(linesIn(net, 'c.js'), null);
});

test('the lines in words', () => {
  assert.equal(rangeText([[4, 4]]), 'line 4');
  assert.equal(rangeText([[40, 62], [80, 80]]), 'lines 40–62 and 80');
  assert.equal(rangeText([[1, 2], [4, 5], [7, 8], [10, 1200]]), 'lines 1–2, 4–5 and 2 more parts');
  assert.deepEqual([...lineRanges({ runs: [{ n: 3, prompt: 1 }, { n: 2, prompt: null }, { n: 1, prompt: 1 }] })], [[1, [[1, 3], [6, 6]]]]);
  assert.equal(linesSummary({ known: 12, length: 30, later: false }, '1 Nov'), 'The last prompt to change it is known for 12 of 30 lines.');
  assert.equal(linesSummary({ known: 30, length: 30, later: false }, '1 Nov'), 'The last prompt to change it is known for all 30 lines.');
  assert.equal(linesSummary({ known: 1, length: null, later: true }, '1 Nov'), 'The last prompt to change it is known for 1 line. How long the file is was not recorded. This is how the file was after its last change here, 1 Nov. It was saved again later, so lines may have moved.');
});

test('the file after each step: how long it was, and which lines were that step\'s', () => {
  const at = (oldStart, oldLines, newStart, newLines, marks) => ({ hunks: [{ oldStart, oldLines, newStart, newLines, marks }], context: 3 });
  const moments = lineMoments([
    { id: 1, at: 1, place: { whole: 30 } },
    { id: 2, at: 2, place: at(10, 6, 10, 8, '   ++   ') },
    { id: 2, at: 3, place: at(1, 3, 1, 4, '+   ') },
    { id: 3, at: 4, place: at(20, 8, 20, 6, '   --   ') },
    { id: 4, at: 5, place: null },
    { id: null, at: 6, place: { whole: 9 } }
  ]);
  assert.deepEqual(moments, [
    { id: 1, at: 1, length: 30, spans: [[1, 30]], cuts: [] },
    // Two changes of one prompt are one step, and its first lines moved down
    { id: 2, at: 3, length: 33, spans: [[1, 1], [14, 15]], cuts: [] },
    { id: 3, at: 4, length: 31, spans: [], cuts: [23] },
    { id: 4, at: 5, length: null, spans: [], cuts: [] }
  ]);
});
