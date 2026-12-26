import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { earlierSteps, MAX_NOTE_CHARS, MAX_ROWS, promptReasoning, sameWord, withoutKeys } from '../src/insights/prompt-reasoning.js';
import { afterText, contextWords, firstRows, markedHtml, notesText, momentsOf, reasoningHtml, stepPanels } from '../src/ui/public/network-reasoning.js';
import { notesIn, withNoteBlocks } from '../src/adapters/ai-notes.js';
import { analyzeSessionFlow } from '../src/insights/prompt-flow.js';
import { createAtlasServer } from '../src/ui/server.js';

/*
 * How the AI got from one prompt to what it did: read only for the prompt the user opens, in the
 * order of the record, and kept nowhere. Nothing is filled in where the record is silent.
 */
/** Step `k` of the picture, as it stands in the window. */
const panel = (r, k, how) => stepPanels(r, momentsOf(r.rows), k, how);
const call = (order, kind, x = {}) => ({ order, kind, time: order * 1000, changed: [], read: [], labels: [], failed: false, ...x });
const note = (order, text, kind = 'said') => ({ order, kind, text, time: order * 1000 });

test('what it had in front of it, what it wrote then, and what it changed, in order', () => {
  const r = promptReasoning({
    text: 'The total is wrong, please check the tax',
    time: 0,
    notes: [note(1, 'I look at the **total** first.'), note(4, 'Totals and `tax` come from one place.', 'thought'), note(5, '', 'thought'), note(9, 'Done.')],
    calls: [call(2, 'look', { read: ['/p/src/cart.js'] }), call(3, 'look'), call(6, 'change', { changed: ['/p/src/tax.js'] }), call(7, 'change', { changed: ['/p/src/cart.js'] }), call(8, 'command', { labels: ['test'], failed: true })]
  });
  assert.deepEqual(r.rows.map((x) => [x.kind, x.context?.files.map((f) => f.name) || null, (x.notes || x.files).map((n) => n.text || n.name)]), [
    ['drew', null, ['I look at the **total** first.']],
    ['drew', ['cart.js'], ['Totals and `tax` come from one place.']],
    ['did', null, ['tax.js', 'cart.js']],
    ['drew', [], ['Done.']]
  ]);
  assert.equal(r.rows[1].context.searches, 1);
  assert.deepEqual(r.rows[3].context.runs, [{ kind: 'test', failed: true }]);
  assert.equal(r.rows.at(-1).answer, true);
  assert.deepEqual(r.notes, { said: 2, thought: 1, hidden: 1 });
  // The words of the prompt that came up again, also with another ending; "please" says nothing
  assert.deepEqual(r.prompt.marks.map(([a, b]) => r.prompt.text.slice(a, b)), ['total', 'tax']);
  assert.deepEqual(r.rows[1].notes[0].marks.map(([a, b]) => r.rows[1].notes[0].text.slice(a, b)), ['Totals', 'tax']);
});

test('nothing is made up: a step without a note, no notes, a stop, a failed change', () => {
  const quiet = promptReasoning({ text: 'x', calls: [call(1, 'look', { read: ['/p/a.js'] }), call(2, 'change', { changed: ['/p/a.js'] }), call(3, 'change', { changed: ['/p/b.js'], failed: true })] });
  assert.deepEqual(quiet.rows.map((r) => [r.kind, r.notes?.length ?? null]), [['did', null], ['drew', 0]]);
  assert.equal(quiet.rows[1].context.failedChanges, 1);
  assert.deepEqual(quiet.rows[0].files.map((f) => f.name), ['a.js']);
  assert.equal(notesText(quiet, 'Codex'), 'What Codex wrote or thought for this prompt is not recorded.');
  // Its steps are shown all the same, and say that what it wrote is not in the record
  assert.match(panel(quiet, 1, { escapeHtml: String, chip: (f) => f.name }).got, /What it wrote here is not recorded/);
  assert.ok(!reasoningHtml(promptReasoning({ text: 'x' }), { app: 'Codex', whole: false, escapeHtml: String, chip: (f) => f.name }).includes('data-vortex'));
  assert.equal(notesText({ notes: { said: 0, thought: 0, hidden: 3 } }, 'Codex'), 'Codex recorded that it thought, but not what: its text is not in the record.');
  assert.equal(promptReasoning({ text: 'x', notes: [note(1, 'half')], interrupted: true }).rows[0].answer, undefined);
  // How a command ended does not tell how the tests in it went
  assert.deepEqual(promptReasoning({ calls: [call(1, 'command', { labels: ['test'], untold: ['test'] })] }).rows[0].context.runs, [{ kind: 'test', failed: false, untold: true }]);
});

test('a text is shown whole and letter for letter, and a summary of a thought is called one', () => {
  const text = `# Plan\n\n\n1. \`tax.js\`  first, **then** [the cart](cart.js)\n\`\`\`js\n  const total = 1;\n\`\`\`\n${'It adds up. '.repeat(1000)}end`;
  const r = promptReasoning({ text: 'fix the total', notes: [note(1, text, 'thought'), { ...note(2, 'Short'), kind: 'thought', summary: true }] });
  assert.equal(r.rows[0].notes[0].text, text);
  const { got } = panel(r, 0, { escapeHtml: String, chip: (f) => f.name });
  assert.equal(got.replace(/<mark class="net-found">|<\/mark>/g, '').includes(`<p>${text}</p>`), true);
  assert.match(got, /Thought, kept as a summary<\/span><p>Short/);
  assert.ok(!/Show All|…/.test(got));
});

test('a thought and its summary are both told, each once, also where Codex writes them twice', () => {
  assert.deepEqual(notesIn([{ type: 'reasoning', content: [{ type: 'reasoning_text', text: 'RAW' }], summary: [{ type: 'summary_text', text: 'A' }, { type: 'summary_text', text: 'B' }] }]).map((n) => [n.text, n.summary || false]), [['RAW', false], ['A', true], ['B', true]]);
  assert.deepEqual(notesIn([{ type: 'reasoning', summary: [], encrypted_content: 'x' }]), [{ kind: 'thought', text: '', before: 0 }]);
  assert.deepEqual(notesIn({ subject: 'Cart', description: 'I look.' }, 'thought').map((n) => n.text), ['Cart\nI look.']);
  // As the block a reader makes of it, and read again
  const [, block] = withNoteBlocks([{ type: 'tool_use' }], [{ kind: 'thought', text: 'A', before: 1, summary: true }]);
  assert.deepEqual(notesIn([block]), [{ kind: 'thought', text: 'A', before: 0, summary: true }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-codex-notes-'));
  const file = path.join(dir, 'rollout-2026-01-02T10-00-00-11111111-2222-4333-8444-555555555555.jsonl');
  let ms = 0;
  const line = (type, payload) => JSON.stringify({ timestamp: `2026-01-02T10:00:00.${String((ms += 1)).padStart(3, '0')}Z`, type, payload });
  fs.writeFileSync(file, [
    line('session_meta', { id: '11111111-2222-4333-8444-555555555555', cwd: '/p' }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the cart' }] }),
    line('response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: '**One**' }, { type: 'summary_text', text: '**Two**' }], encrypted_content: 'x' }),
    line('event_msg', { type: 'agent_reasoning', text: '**One**' }),
    line('event_msg', { type: 'agent_reasoning', text: '**Two**' }),
    line('event_msg', { type: 'item_completed', item: { type: 'Reasoning', id: 'r', summary_text: ['**One**', '**Two**'], raw_content: [] } }),
    line('response_item', { type: 'function_call', name: 'shell', arguments: '{"command":["bash","-lc","ls"]}', call_id: 'c1' }),
    line('response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: '**One**' }] })
  ].join('\n'));
  const { notes } = analyzeSessionFlow(file, { withLinks: true, notesOf: 0 });
  assert.deepEqual(notes.map((n) => [n.kind, n.text, n.summary]), [['thought', '**One**', true], ['thought', '**Two**', true], ['thought', '**One**', true]]);
  fs.rmSync(dir, { recursive: true });
});

test('what looks like a key is left out, and a long note says how much of it is missing', () => {
  const text = `Use sk-abcdefghijklmnop1234 and API_KEY="abc123def456" now, AKIAABCDEFGHIJKLMNOP, ghp_${'a1'.repeat(15)}\n-----BEGIN RSA PRIVATE KEY-----\nMII\n-----END RSA PRIVATE KEY-----`;
  const out = withoutKeys(text);
  for (const key of ['abcdefghijklmnop1234', 'abc123def456', 'AKIAABCDEFGHIJKLMNOP', 'a1a1a1', 'MII']) assert.ok(!out.includes(key), key);
  const more = withoutKeys(`postgres://me:hunter2@db/x, Authorization: Bearer abcDEF123456789012345, hf_${'b2'.repeat(12)}`);
  for (const key of ['hunter2', 'abcDEF', 'b2b2']) assert.ok(!more.includes(key), key);
  assert.equal(withoutKeys('See http://a.b/c:d, Basic information about everything'), 'See http://a.b/c:d, Basic information about everything');
  assert.equal(withoutKeys('The token: refreshed on login. A secret = nothing'), 'The token: refreshed on login. A secret = nothing');
  const r = promptReasoning({ text: `sk-abcdefghijklmnop1234`, notes: [note(1, 'word '.repeat(MAX_NOTE_CHARS / 4))] });
  assert.ok(!r.prompt.text.includes('abcdefghijklmnop'));
  const [n] = r.rows[0].notes;
  assert.ok(n.text.length <= MAX_NOTE_CHARS && n.more > 0 && r.cut === n.more);
});

const texts = { escapeHtml: String, chip: (f, changed) => `[${f.name}${changed ? '*' : ''}]` };

test('what a call named: read files also of a command that tests, and none of a call that failed', () => {
  const r = promptReasoning({
    text: 'x',
    calls: [
      call(1, 'command', { labels: ['test'], read: ['/p/a.js'] }),
      call(2, 'look', { read: ['/p/gone.js'], failed: true }),
      call(3, 'command', { read: ['/p/b.js'], failed: true }),
      call(4, 'command', { read: ['/p/c.js'], changed: ['/p/d.js'], labels: ['test'], failed: true }),
      call(5, 'command', { labels: ['test'], failed: true })
    ]
  });
  assert.deepEqual(r.rows.map((x) => [x.kind, x.context.files.map((f) => f.name)]), [['did', ['a.js']], ['drew', []]]);
  assert.deepEqual(contextWords(r.rows[0].context), ['Tests', '1 look that ended with an error', '1 command that ended with an error']);
  assert.deepEqual(contextWords(r.rows[1].context), ['Tests, 2 times, each ended with an error']);
  // Runs that failed before one that did not are told too
  const run = (failed, untold) => ({ kind: 'test', failed, ...(untold ? { untold } : {}) });
  assert.deepEqual(contextWords({ files: [], runs: [run(true), run(true), run(false)] }), ['Tests, 3 times, 2 ended with an error']);
  assert.deepEqual(contextWords({ files: [], runs: [run(false, true), run(false)] }), ['Tests, 2 times, 1 without a recorded result']);
});

test('what a subagent changed is a step of its own, where it was done; what no step holds is said', () => {
  const agent = [call(1, 'change', { changed: ['/p/late.js'], time: 6500 }), call(2, 'change', { changed: ['/p/not.js'], failed: true, time: 6600 }), call(3, 'look', { read: ['/p/seen.js'], time: 6700 })];
  const r = promptReasoning({
    text: 'x', time: 0,
    notes: [note(3, 'It works on that. I go on.'), note(8, 'Both are done.')],
    calls: [call(2, 'agent', { agent }), call(5, 'change', { changed: ['/p/own.js'] })],
    changed: ['/p/late.js', '/p/own.js', '/p/other.js']
  });
  assert.deepEqual(r.rows.map((x) => [x.kind, x.agent || false, (x.files || []).map((f) => f.name)]), [['drew', false, []], ['did', false, ['own.js']], ['did', true, ['late.js']], ['drew', false, []]]);
  // The AI did not look at what its subagent looked at
  assert.ok(!JSON.stringify(r.rows).includes('seen.js'));
  assert.deepEqual(contextWords(r.rows[0].context), ['1 subagent, which looked at 1 file']);
  // Both changes came right after what it wrote: they stand at that step, each with who made it
  assert.deepEqual(momentsOf(r.rows), [{ from: 0, did: [1, 2] }, { from: 3, did: [] }]);
  assert.match(panel(r, 0, texts).out, /Then changed<\/h4>\[own\.js\*\].*Then changed by a subagent<\/h4>\[late\.js\*\]/);
  assert.deepEqual(r.also.map((f) => f.name), ['other.js']);
  assert.match(panel(r, 1, texts).out, /at a step that is not recorded<\/h4>\[other\.js\*\]/);
  assert.ok(!panel(r, 1, texts).out.includes('own.js'));
});

test('a stop, a thought without its text and a summary stand at their step', () => {
  const r = promptReasoning({
    text: 'x', interrupted: true,
    notes: [note(1, 'I start.'), { order: 2, kind: 'summary', text: '', time: 2000 }, note(3, '', 'thought'), note(4, 'On I go.'), note(5, 'I check it.')],
    calls: [call(6, 'look', { read: ['/p/a.js'] })]
  });
  assert.deepEqual(r.rows.map((x) => x.hidden || 0), [0, 1, 0]);
  assert.match(panel(r, 1, texts).had, /Had<\/h4>.*A summary in place of older messages/);
  assert.match(panel(r, 1, texts).got, /It thought here, but the text is not in the record/);
  assert.match(panel(r, 2, texts).got, /It wrote nothing here.*You stopped it here/);
  assert.ok(!panel(r, 1, texts).got.includes('You stopped'));
  assert.deepEqual(r.notes, { said: 3, thought: 0, hidden: 1 });
  // Only the last of what it wrote is its answer; a thought before it is none
  const told = promptReasoning({ text: 'x', notes: [note(1, 'Is it so?', 'thought'), note(2, 'It is.')] });
  assert.match(panel(told, 0, texts).got, /Thought<\/span><p>Is it so.*Its answer<\/span><p>It is\./);
  // Without a recorded change, none is claimed or denied
  assert.match(panel(told, 0, texts).out, /No change to a file is recorded/);
});

test('of very many steps, the files of those left out still come out', () => {
  const calls = Array.from({ length: MAX_ROWS }, (_, i) => [call(2 * i + 1, 'look'), call(2 * i + 2, 'change', { changed: [`/p/f${i}.js`] })]).flat();
  const r = promptReasoning({ text: 'x', calls, notes: [note(5000, 'Done.')] });
  assert.equal(r.rows.length, MAX_ROWS);
  assert.equal(r.left, 1);
  const at = momentsOf(r.rows);
  assert.match(stepPanels(r, at, at.length - 1, texts).out, /Changed at the steps not shown<\/h4>.*\[f299\.js\*\]/);
});

test('one word with other endings is known again, and words that only begin alike are not', () => {
  const same = ['remove removing', 'removed removing', 'cart carts', 'story stories', 'compute computation', 'test testing', 'tax taxes', 'dosya dosyalari', 'dosyayi dosyalar', 'kitap kitabi', 'renk rengi', 'kod kodu', 'mantik mantigi'];
  const other = ['content context', 'cart care', 'form format', 'log login', 'state static', 'class clash', 'interface internet', 'component compose', 'print printingers', 'tab table', 'app apply'];
  for (const p of same) assert.ok(sameWord(...p.split(' ')), p);
  for (const p of other) assert.ok(!sameWord(...p.split(' ')), p);
  // A word made to be slow is answered at once, and so is a long note
  const start = performance.now();
  assert.ok(!sameWord('kitap', `kitap${'ki'.repeat(5000)}!`) && !sameWord('kitap', `kitap${'ki'.repeat(11)}!`));
  for (const part of ['a-', 'token ', '[', '[a](', 'Basic  ']) withoutKeys(part.repeat(20000));
  withoutKeys(`token${' '.repeat(100000)}Basic${' '.repeat(100000)}`);
  promptReasoning({ text: 'x', notes: [note(1, '['.repeat(100000)), note(2, '[a]('.repeat(25000))] });
  assert.ok(performance.now() - start < 2000);
  // Writing without spaces is told apart into words too
  const r = promptReasoning({ text: '购物车的总价不对', notes: [note(1, '我先看购物车。')] });
  assert.equal(r.prompt.text.slice(...r.prompt.marks[0]), '购物');
});

test('beside the vortex: what it had, what came before, and what it changed right after', () => {
  const r = promptReasoning({
    text: 'fix the cart', time: 0,
    notes: [note(1, 'I look at the cart.'), note(5, 'So `cart.js` asks tax.js.', 'thought'), note(9, 'Done.')],
    calls: [call(2, 'change', { changed: ['/p/cart.js'] }), call(3, 'look', { read: ['/p/tax.js'] }), call(4, 'other', { skill: true }), call(6, 'change', { changed: ['/p/tax.js', '/p/cart.js'] }), call(7, 'command', { labels: ['test'], failed: true }), call(8, 'change', { changed: ['/p/late.js'] })],
    skills: [{ name: 'money<check', order: 3.5 }, { name: 'money<check', order: 3.6 }]
  });
  const how = { escapeHtml: (t) => String(t).replaceAll('<', '&lt;'), chip: (f, changed) => `[${f.name}${changed ? '*' : ''}]` };
  const at = (k) => panel(r, k, how);
  // A thought and the change right after it are one step; one that was looked for first is its own
  assert.deepEqual(momentsOf(r.rows).map((m) => [r.rows[m.from].kind, m.did.length]), [['drew', 1], ['drew', 1], ['did', 1], ['drew', 0]]);
  assert.match(at(0).had, /Only your prompt/);
  assert.match(at(0).asked, /fix the <mark class="net-found">cart<\/mark>/);
  assert.match(at(0).out, /Then changed<\/h4>\[cart\.js\*\]/);
  // Files, the skill once and by its name only, the thought before, and where the same names stood
  assert.match(at(1).had, /Looked at<\/h4>\[tax\.js\]<\/div>.*Skill it used<\/h4>money&lt;check<\/div>.*Wrote before this<\/h4>.*Step 1.*I look at the cart\..*Came up before<\/h4>.*Step 1<\/span>cart\.js</);
  assert.ok(!at(1).had.includes('other tool'));
  assert.match(at(2).had, /Ran<\/h4>.*Tests that ended with an error/);
  assert.match(at(2).got, /It looked, then changed files, and wrote nothing in between/);
  assert.match(at(3).got, /after 9 s.*Its answer/);
  assert.match(at(3).had, /Looked at nothing new.*Thought before this/);
  assert.match(at(3).out, /No change at this step/);
  assert.deepEqual([at(0).changed, at(3).changed, at(1).label], [true, false, 'Step 2 of 4']);
  const list = reasoningHtml(r, { app: 'A', whole: false, ...how });
  assert.match(list, /Skill: money&lt;check/);
});

test('an earlier step is named only for the same name of a file or a part of code, never for words in common', () => {
  const t = (text) => ({ notes: [{ text }] });
  assert.deepEqual(earlierSteps([
    t('The delivery price is rounded before the discount, e.g. 19.90.'),
    t('The delivery price is rounded before the discount, e.g. 19.90.'),
    { files: [{ name: 'tax.js' }] },
    t('`tax.js` asks src/cartTotal.js, and cartTotal is rounded.'),
    t('So cartTotal comes first.'),
    { context: { summaries: 1 }, ...t('cartTotal and tax.js') },
    t('tax.js.')
  ]), [[], [], [], [{ row: 2, names: ['tax.js'] }], [{ row: 3, names: ['cartTotal'] }], [], [{ row: 5, names: ['tax.js'] }]]);
  const start = performance.now();
  earlierSteps([t('a.'.repeat(50000)), t(`${'a-'.repeat(50000)}.`), t(`${'_'.repeat(100000)}!`), t('./'.repeat(50000))]);
  assert.ok(performance.now() - start < 1000);
});

test('its words in the window', () => {
  assert.deepEqual([afterText(4000), afterText(65000), afterText(3900000), afterText(null)], ['after 4 s', 'after 1 min', 'after 1 h 5 min', '']);
  assert.deepEqual(contextWords({ files: [], runs: [{ kind: 'test', failed: true }, { kind: 'test', failed: false }], searches: 2, web: 0, agents: 1, commands: 1, other: 0 }), ['Tests, 2 times, 1 ended with an error', '2 searches', '1 subagent', '1 command']);
  assert.equal(markedHtml('a <b> c', [[2, 5]], (t) => t.replaceAll('<', '&lt;')), 'a <mark class="net-found">&lt;b></mark> c');
  const rows = Array.from({ length: 30 }, (_, i) => i);
  assert.deepEqual([firstRows(rows, false).rows.length, firstRows(rows, false).rows.at(-1), firstRows(rows, false).skipped, firstRows(rows, true).skipped], [12, 29, 18, 0]);
  const html = reasoningHtml(promptReasoning({ text: '<img>', notes: [note(1, '<script>x</script>')] }), { app: 'A', whole: false, escapeHtml: (t) => String(t).replaceAll('<', '&lt;'), chip: () => '' });
  assert.ok(!html.includes('<script>') && html.includes('&lt;script>'));
});

const at = (min) => new Date(Date.UTC(2026, 9, 1, 10, min)).toISOString();
const json = (list) => list.map((r) => JSON.stringify(r)).join('\n') + '\n';

test('read for the prompt that is opened only, by the names of the network, and kept nowhere', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-reason-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'shop');
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const base = { sessionId: '11111111-1111-4111-8111-111111111111', cwd: project };
  const says = (min, content, more = {}) => ({ ...base, type: 'assistant', timestamp: at(min), message: { role: 'assistant', model: 'm', content }, ...more });
  const asks = (min, id, content) => ({ ...base, type: 'user', promptId: id, timestamp: at(min), message: { role: 'user', content } });
  const edit = (id) => ({ type: 'tool_use', id, name: 'Edit', input: { file_path: path.join(project, 'cart.js'), old_string: 'a', new_string: 'b' } });
  const result = (min, id, tool) => asks(min, id, [{ type: 'tool_result', tool_use_id: tool, content: 'TOOL_OUTPUT' }]);
  put(path.join(project, 'cart.js'), 'x\n');
  put(path.join(home, '.claude', 'projects', 'shop', `${base.sessionId}.jsonl`), json([
    asks(0, 'p1', 'Build the cart'),
    says(1, [{ type: 'thinking', thinking: 'THOUGHT_ONE', signature: 's' }, { type: 'text', text: 'WROTE_ONE' }, edit('t1')]),
    result(2, 'p1', 't1'),
    says(3, [{ type: 'text', text: 'APP_ERROR' }], { isApiErrorMessage: true }),
    asks(5, 'p2', 'Fix the total'),
    says(6, [{ type: 'redacted_thinking', data: 'CIPHER' }, { type: 'text', text: 'WROTE_TWO' }, edit('t2')]),
    result(7, 'p2', 't2')
  ]));
  put(path.join(home, '.claude', 'projects', 'shop', base.sessionId, 'subagents', 'agent-1.jsonl'), json([{ ...says(6, [{ type: 'text', text: 'AGENT_WROTE' }, { ...edit('t3') }]), isSidechain: true, agentId: '1', promptId: 'p2' }]));
  const dataDir = path.join(root, 'data');
  const atlas = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), dataDir, platform: 'darwin', liveHomeDir: home, applicationDirs: [path.join(root, 'apps')] });
  try {
    await new Promise((r) => atlas.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${atlas.server.address().port}`;
    const headers = { 'Content-Type': 'application/json', 'X-Atlas-Token': atlas.sessionToken };
    const send = async (route, body, h = headers) => {
      const res = await fetch(url + route, body ? { method: 'POST', headers: h, body: JSON.stringify(body) } : { headers: h });
      return { status: res.status, text: await res.text() };
    };
    const route = '/api/prompt-network/reasoning';
    await send('/api/permissions/home-folder-scan', { granted: true });
    await send('/api/permissions/reviewed', {});
    const scan = () => send('/api/scan/start', { bundlePath: 'atlas-known:claude' });
    assert.equal((await scan()).status, 200);
    assert.equal((await send(route, { sessionId: 'x', turn: 0 })).status, 409);
    const net = await send('/api/prompt-network');
    const NEVER = ['THOUGHT_ONE', 'WROTE_ONE', 'WROTE_TWO', 'AGENT_WROTE', 'APP_ERROR', 'CIPHER', 'TOOL_OUTPUT'];
    for (const other of [net.text, (await send('/api/wrapped')).text]) for (const text of NEVER) assert.ok(!other.includes(text), text);

    const { prompts, files } = JSON.parse(net.text).network;
    const ask = (start) => {
      const p = prompts.find((x) => x.text.startsWith(start));
      return { sessionId: p.sessionId, turn: p.turn };
    };
    const first = await send(route, ask('Build'));
    const one = JSON.parse(first.text).reasoning;
    assert.deepEqual(one.rows.flatMap((r) => r.notes || []).map((n) => [n.kind, n.text]), [['thought', 'THOUGHT_ONE'], ['said', 'WROTE_ONE']]);
    assert.deepEqual(one.rows.at(-1).files, [{ name: 'cart.js', key: files.find((f) => f.name === 'cart.js').key }]);
    for (const text of ['WROTE_TWO', 'AGENT_WROTE', 'APP_ERROR', 'CIPHER', 'TOOL_OUTPUT', home]) assert.ok(!first.text.includes(text), text);
    const second = await send(route, ask('Fix'));
    assert.deepEqual(JSON.parse(second.text).reasoning.notes, { said: 1, thought: 0, hidden: 1 });
    for (const text of ['WROTE_ONE', 'THOUGHT_ONE', 'AGENT_WROTE', 'CIPHER']) assert.ok(!second.text.includes(text), text);

    for (const bad of [{ ...ask('Build'), sessionId: 'other' }, { ...ask('Build'), turn: -1 }, { ...ask('Build'), turn: '0' }, { ...ask('Build'), turn: 9 }, {}]) assert.equal((await send(route, bad)).status, 404);
    assert.ok((await send(route, ask('Build'), { 'Content-Type': 'application/json' })).status >= 400);
    await scan();
    assert.equal((await send(route, ask('Build'))).status, 409);
    for (const entry of fs.readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const kept = fs.readFileSync(path.join(entry.parentPath, entry.name)).toString('latin1');
      for (const text of NEVER) assert.ok(!kept.includes(text), `${entry.name}: ${text}`);
    }
  } finally {
    await atlas.shutdown();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
