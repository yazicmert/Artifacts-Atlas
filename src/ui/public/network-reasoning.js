/**
 * How the AI worked its way from the opened prompt to what it did, in the Network view: what it
 * had in front of it, what it wrote or thought then, and what it changed. What it shows is read
 * from the record for this one prompt (src/insights/prompt-reasoning.js) and gone when another is
 * opened or the view is left (AGENTS.md rule 6). Words and markup only.
 *
 * It says what is recorded and what is not. It adds no names to the steps ("doubt", "idea"), judges
 * no thought and makes up none: a step without a note is a step without a note.
 */
import { vortexHtml } from './network-vortex.js';

const ROWS_FIRST = 11;
const CHIPS = 6;

const num = (n) => n.toLocaleString('en-US');
const some = (n, one, many = `${one}s`) => (n === 1 ? `1 ${one}` : `${num(n)} ${many}`);

/** How long after the prompt, in words. */
export function afterText(ms) {
  if (ms === null || ms === undefined) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `after ${s} s`;
  const min = Math.round(s / 60);
  return min < 60 ? `after ${min} min` : `after ${Math.floor(min / 60)} h ${min % 60} min`;
}

const RUN = { test: ['Tests', 'Tests'], build: ['A build', 'Builds'], check: ['A code check', 'Code checks'] };
/** Its tests, builds or code checks of one kind: how often, and how they ended where that is recorded. */
function runWords(kind, runs) {
  const failed = runs.filter((r) => r.failed).length;
  const untold = runs.filter((r) => r.untold).length;
  const all = runs.length;
  if (all === 1) return `${RUN[kind][0]}${failed ? ' that ended with an error' : untold ? ', result not recorded' : ''}`;
  const how = [
    failed ? `${failed === all ? 'each' : num(failed)} ended with an error` : '',
    untold ? (untold === all ? 'results not recorded' : `${num(untold)} without a recorded result`) : ''
  ].filter(Boolean);
  return [`${RUN[kind][1]}, ${num(all)} times`, ...how].join(', ');
}

/** What it had in front of it besides files, in words. */
export function contextWords(c) {
  if (!c) return [];
  const failed = (n, one) => (n ? `${some(n, one)} that ended with an error` : '');
  return [
    c.summaries ? 'A summary in place of older messages' : '',
    ...Object.keys(RUN).map((kind) => [kind, c.runs.filter((r) => r.kind === kind)]).filter(([, runs]) => runs.length).map(([kind, runs]) => runWords(kind, runs)),
    c.searches ? some(c.searches, 'search', 'searches') : '',
    c.web ? some(c.web, 'web page or search', 'web pages or searches') : '',
    c.agents ? `${some(c.agents, 'subagent')}${c.agentFiles ? `, which looked at ${some(c.agentFiles, 'file')}` : ''}` : '',
    c.commands ? some(c.commands, 'command') : '',
    failed(c.failedLooks, 'look'),
    failed(c.failedCommands, 'command'),
    failed(c.failedChanges, 'change'),
    c.other ? some(c.other, 'other tool') : ''
  ].filter(Boolean);
}

/** What is said above the steps: what the record holds of its notes, and what it does not. */
export function notesText(r, app) {
  const { said, thought, hidden } = r.notes;
  if (!said && !thought) return hidden ? `${app} recorded that it thought, but not what: its text is not in the record.` : `What ${app} wrote or thought for this prompt is not recorded.`;
  const has = [thought ? some(thought, 'thought') : '', said ? some(said, 'note') : ''].filter(Boolean).join(' and ');
  return `${has} in the record, in order.${hidden ? ` ${some(hidden, 'more thought')} ${hidden === 1 ? 'is' : 'are'} recorded without ${hidden === 1 ? 'its' : 'their'} text.` : ''}`;
}

/** A text with the words that also stand in the prompt marked. */
export function markedHtml(text, marks, escapeHtml) {
  let out = '';
  let last = 0;
  for (const [a, b] of marks) {
    out += `${escapeHtml(text.slice(last, a))}<mark class="net-found">${escapeHtml(text.slice(a, b))}</mark>`;
    last = b;
  }
  return out + escapeHtml(text.slice(last));
}

/** The rows that are shown at first, the last one always with them: what it came to stands there. */
export function firstRows(rows, whole) {
  return whole || rows.length <= ROWS_FIRST + 2 ? { rows, skipped: 0, at: -1 } : { rows: [...rows.slice(0, ROWS_FIRST), rows.at(-1)], skipped: rows.length - ROWS_FIRST - 1, at: ROWS_FIRST };
}

/**
 * One row of the list: what it had in front of it, and what it made of it.
 * @param {{escapeHtml: Function, chip: Function, gap: boolean}} how `chip(file,
 *   changed)` is the button or the plain name of a file; `gap` when steps before it are not shown
 */
function stepParts(r, rows, k, { escapeHtml, chip, gap = false }) {
  const row = rows[k];
  const chips = (files, changed) => `${files.slice(0, CHIPS).map((f) => chip(f, changed)).join('')}${files.length > CHIPS ? `<span class="net-meta">and ${some(files.length - CHIPS, 'more file')}</span>` : ''}`;
  // Whole and as it stands in the record, its Markdown included
  const note = (n, answer = false) =>
    `<div class="net-note is-${n.kind}">${answer ? '<span class="net-reason-title">Its answer</span>' : `<span class="net-meta">${n.kind === 'said' ? 'Wrote' : n.summary ? 'Thought, kept as a summary' : 'Thought'}</span>`}<p>${markedHtml(n.text, n.marks, escapeHtml)}</p>${n.more ? `<span class="net-meta">${num(n.more)} more letters not shown</span>` : ''}</div>`;
  const words = contextWords(row.context);
  const files = row.context?.files || [];
  const skills = (row.context?.skills || []).map((name) => `<span class="net-reason-word">Skill: ${escapeHtml(name)}</span>`).join('');
  const had = files.length || words.length || skills
    ? `${chips(files, false)}${skills}${words.map((w) => `<span class="net-reason-word">${escapeHtml(w)}</span>`).join('')}`
    : `<span class="net-reason-word">${k === 0 ? 'Your prompt' : row.kind === 'did' ? '' : rows[k - 1].kind === 'did' && !gap ? 'After that change' : 'What it had by then'}</span>`;
  // What the record says besides: a thought without its text, a stop, a change no step holds
  const last = k === rows.length - 1;
  const aside = [
    row.hidden ? `It ${row.hidden > 1 ? `thought ${num(row.hidden)} times` : 'thought'} here, but the text is not in the record.` : '',
    last && r.stopped ? 'You stopped it here.' : ''
  ].filter(Boolean).map((t) => `<span class="net-meta net-reason-aside">${t}</span>`).join('')
    + (last && r.also ? `<span class="net-meta net-reason-aside">Changed too, at a step that is not recorded:</span><span class="net-reason-also">${chips(r.also, true)}</span>` : '');
  if (row.kind === 'did') return { had, got: `<span class="net-reason-title">${row.agent ? 'Changed by a subagent' : 'Changed'}</span>${chips(row.files, true)}${aside}` };
  const silent = r.notes.said || r.notes.thought ? 'Wrote nothing here' : 'What it wrote here is not recorded';
  return { had, got: `${row.notes.map((n, j) => note(n, Boolean(row.answer) && j === row.notes.length - 1)).join('') || (row.hidden ? '' : `<span class="net-meta">${silent}</span>`)}${aside}` };
}

/** Whether there was anything new in front of it. */
const has = (c) => Boolean(c && (c.files.length || c.skills?.length || contextWords(c).length));

/**
 * The steps as they are read, one at a time: what it had looked at, what it wrote or thought then,
 * and the change right after it, when nothing was looked at in between. { from, did }: the row a
 * step begins with, and the rows of its changes.
 */
export function momentsOf(rows) {
  const out = [];
  rows.forEach((row, k) => {
    const now = out.at(-1);
    if (row.kind === 'did' && now && !has(row.context)) now.did.push(k);
    else out.push({ from: k, did: row.kind === 'did' ? [k] : [] });
  });
  return out;
}

/** What it had in front of it, by how it came there: what it opened, and what it ran. */
function hadTitle(c) {
  const looked = c.files.length || c.searches || c.web || c.failedLooks;
  const ran = c.runs.length || c.commands || c.agents || c.failedCommands || c.failedChanges || c.other;
  return looked ? (ran ? 'Looked at and ran' : 'Looked at') : ran ? 'Ran' : 'Had';
}

const EXCERPT = 180;
/**
 * One step of the picture: the prompt with the words that came up here, what it had (left), what
 * it wrote or thought (middle), what it changed then (right), and its place.
 *
 * Of the thoughts before it the last one is told, by the order of the record alone, with its
 * beginning (it stands whole at its own step), and the steps where a name in this one stood
 * already. That one thought builds on another is recorded by no app and never said.
 */
export function stepPanels(r, moments, i, { escapeHtml, chip, skill = (name) => escapeHtml(name) }) {
  const { rows } = r;
  const { from, did } = moments[i];
  const row = rows[from];
  const last = i === moments.length - 1;
  const chips = (files, changed) => `${files.slice(0, CHIPS).map((f) => chip(f, changed)).join('')}${files.length > CHIPS ? `<span class="net-meta">and ${some(files.length - CHIPS, 'more file')}</span>` : ''}`;
  const part = (title, html) => `<div class="net-flow-part"><h4>${title}</h4>${html}</div>`;
  const stepOf = (k) => moments.findLastIndex((m) => m.from <= k);
  const go = (k, text) => `<button type="button" class="net-flow-before" data-go="${stepOf(k)}"><span class="net-meta">Step ${num(stepOf(k) + 1)}</span>${text}</button>`;

  const c = row.context;
  const words = contextWords(c).map((w) => `<span class="net-reason-word">${escapeHtml(w)}</span>`).join('');
  const had = [];
  if (c?.files.length || words) had.push(part(hadTitle(c), `${chips(c.files, false)}${words}`));
  if (c?.skills?.length) had.push(part(c.skills.length === 1 ? 'Skill it used' : 'Skills it used', c.skills.map(skill).join('')));
  if (!had.length) had.push(`<span class="net-reason-word">${i ? 'Looked at nothing new' : 'Only your prompt'}</span>`);
  // Of what a summary replaced it had the summary, not the thoughts
  const begin = rows.findLastIndex((x, k) => k <= from && x.context?.summaries);
  const before = rows.findLastIndex((x, k) => k < from && k >= begin && x.notes?.length);
  if (before >= 0) {
    const n = rows[before].notes.at(-1);
    had.push(part(n.kind === 'said' ? 'Wrote before this' : 'Thought before this', go(before, `<span class="net-flow-start">${escapeHtml(n.text.slice(0, EXCERPT))}</span>`)));
  }
  const again = (row.earlier || []).filter((e) => stepOf(e.row) !== i);
  if (again.length) had.push(part('Came up before', again.map((e) => go(e.row, escapeHtml(e.names.join(', ')))).join('')));

  const when = afterText(row.after);
  const label = (text, title = false) => `<span class="${title ? 'net-reason-title' : 'net-meta'}">${text}</span>`;
  const notes = (row.notes || []).map((n, j) => {
    const answer = Boolean(row.answer) && j === row.notes.length - 1;
    return `<div class="net-note is-${n.kind}">${answer ? label('Its answer', true) : label(n.kind === 'said' ? 'Wrote' : n.summary ? 'Thought, kept as a summary' : 'Thought')}<p>${markedHtml(n.text, n.marks, escapeHtml)}</p>${n.more ? `<span class="net-meta">${num(n.more)} more letters not shown</span>` : ''}</div>`;
  }).join('');
  const hidden = [from, ...did.filter((k) => k !== from)].reduce((sum, k) => sum + (rows[k].hidden || 0), 0);
  const told = r.notes.said || r.notes.thought;
  const silent = row.agent ? 'A subagent worked here. What it wrote is not read.'
    : !told ? 'What it wrote here is not recorded.'
      : row.kind === 'did' ? (has(c) ? 'It looked, then changed files, and wrote nothing in between.' : 'It changed files and wrote nothing before it.')
        : 'It wrote nothing here.';
  const asides = [
    hidden ? `It ${hidden > 1 ? `thought ${num(hidden)} times` : 'thought'} here, but the text is not in the record.` : '',
    last && r.stopped ? 'You stopped it here.' : ''
  ].filter(Boolean).map((t) => `<span class="net-meta net-reason-aside">${t}</span>`).join('');

  const out = did.map((k) => part(rows[k].agent ? 'Then changed by a subagent' : 'Then changed', chips(rows[k].files, true)));
  const passed = rows[from].passed || did.map((k) => rows[k].passed).find(Boolean);
  if (passed?.length) out.push(part('Changed at the steps not shown', chips(passed, true)));
  if (last && r.also) out.push(part('Changed too, at a step that is not recorded', chips(r.also, true)));
  const changedAny = rows.some((x) => x.files?.length || x.passed?.length) || r.also;
  if (!out.length) out.push(`<span class="net-reason-word">${last && !changedAny ? 'No change to a file is recorded' : 'No change at this step'}</span>`);

  // The words of the prompt that came up here
  const here = new Set([...(row.notes || []).flatMap((n) => n.marks.map(([, , w]) => w)), ...[from, ...did].flatMap((k) => rows[k].named || [])]);
  const asked = markedHtml(r.prompt.text, r.prompt.marks.filter(([, , w]) => here.has(w)), escapeHtml) + (r.prompt.more ? ' …' : '');
  return {
    asked,
    had: had.join(''),
    looked: has(c) || i === 0,
    got: `${when ? `<span class="net-meta net-flow-when">${when}</span>` : ''}${notes || (hidden ? '' : `<p class="net-flow-none">${silent}</p>`)}${asides}`,
    out: out.join(''),
    changed: did.length > 0,
    label: `Step ${num(i + 1)} of ${num(moments.length)}`
  };
}

/** What is said below the steps. */
const footText = (r) => `Each text is shown whole and as it stands in the record; only what looks like a key is hidden, and its place says so. ${r.words.found ? 'The underlines are Atlas\'s: those words stand in your prompt too, found by their letters, so some can be missing or wrong. ' : ''}What an AI writes down need not be all that led it there, and some services give an app only a summary of a thought, which the record does not always say. Read from the record of this one prompt, shown here only and kept nowhere.${r.left ? ` ${some(r.left, 'step')} in between not shown.` : ''}`;

/** The same steps as a list. */
export function stepListHtml(r, { whole, escapeHtml, chip }) {
  const { rows, skipped, at } = firstRows(r.rows, whole);
  const items = rows.map((row, k) => {
    const gap = k === at ? `<li class="net-reason-gap"><button type="button" class="chip-btn" data-all>Show ${some(skipped, 'Step')} in Between</button></li>` : '';
    const when = afterText(row.after);
    const { had, got } = stepParts(r, rows, k, { escapeHtml, chip, gap: k === at });
    return `${gap}<li class="net-reason${row.kind === 'did' ? ' is-did' : row.answer ? ' is-answer' : ''}"><div class="net-reason-had">${had}</div><div class="net-reason-got">${got}${when ? `<span class="net-meta net-reason-when">${when}</span>` : ''}</div></li>`;
  });
  return `<div class="net-reason-heads" aria-hidden="true"><span>What it looked at</span><span>What it made of it</span></div><ol class="net-reasons">${items.join('')}</ol>`;
}

/**
 * @param {object} r what promptReasoning gave
 * @param {{app: string, whole: boolean, listed: boolean, escapeHtml: Function, chip: Function}} how
 */
export function reasoningHtml(r, { app, whole, listed = false, escapeHtml, chip }) {
  const lead = `<p class="insight-quiet">${escapeHtml(notesText(r, app))}</p>`;
  if (!r.rows.length) return lead;
  return `${lead}${vortexHtml(momentsOf(r.rows).length)}
    <p class="insight-quiet net-story-note">A picture of the record, not of the model: each ring is a step, the first at the top, and a thick one changed files. What it wrote before a step, and where the same file or code name came up before, is told by the record. Which thought built on which is not recorded.</p>
    <details class="net-reason-list"${listed ? ' open' : ''}><summary>All Steps as a List</summary>${stepListHtml(r, { whole, escapeHtml, chip })}</details>
    <p class="insight-quiet net-story-note">${footText(r)}</p>`;
}
