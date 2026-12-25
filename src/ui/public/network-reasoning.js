/**
 * How the AI worked its way from the opened prompt to what it did, in the Network view: what it
 * had in front of it, what it wrote or thought then, and what it changed. What it shows is read
 * from the record for this one prompt (src/insights/prompt-reasoning.js) and gone when another is
 * opened or the view is left (AGENTS.md rule 6). Words and markup only.
 *
 * It says what is recorded and what is not. It adds no names to the steps ("doubt", "idea"), judges
 * no thought and makes up none: a step without a note is a step without a note.
 */
import { cameOut, vortexHtml } from './network-vortex.js';

const NOTE_START = 420;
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

/** A text with the words that also stand in the prompt marked; `from` and `to` cut a part out of it. */
export function markedHtml(text, marks, escapeHtml, from = 0, to = text.length) {
  let out = '';
  let last = from;
  for (const [a, b] of marks) {
    if (a < from || b > to) continue;
    out += `${escapeHtml(text.slice(last, a))}<mark class="net-found">${escapeHtml(text.slice(a, b))}</mark>`;
    last = b;
  }
  return out + escapeHtml(text.slice(last, to));
}

/** Where a long note is cut at first: at the end of a word, outside a marked one. */
export function noteCut(text) {
  if (text.length <= NOTE_START * 1.3) return text.length;
  const space = text.slice(0, NOTE_START).search(/\s\S*$/);
  return space > NOTE_START / 2 ? space : NOTE_START;
}

/** The rows that are shown at first, the last one always with them: what it came to stands there. */
export function firstRows(rows, whole) {
  return whole || rows.length <= ROWS_FIRST + 2 ? { rows, skipped: 0, at: -1 } : { rows: [...rows.slice(0, ROWS_FIRST), rows.at(-1)], skipped: rows.length - ROWS_FIRST - 1, at: ROWS_FIRST };
}

/**
 * What stands beside one step: what it had in front of it, and what it made of it.
 * @param {{escapeHtml: Function, chip: Function, gap: boolean}} how `chip(file,
 *   changed)` is the button or the plain name of a file; `gap` when steps before it are not shown
 */
function stepParts(r, rows, k, { escapeHtml, chip, gap = false }) {
  const row = rows[k];
  const chips = (files, changed) => `${files.slice(0, CHIPS).map((f) => chip(f, changed)).join('')}${files.length > CHIPS ? `<span class="net-meta">and ${some(files.length - CHIPS, 'more file')}</span>` : ''}`;
  const note = (n, answer = false) => {
    const end = noteCut(n.text);
    const rest = end < n.text.length;
    return `<div class="net-note is-${n.kind}">${answer ? '<span class="net-reason-title">Its answer</span>' : `<span class="net-meta">${n.kind === 'thought' ? 'Thought' : 'Wrote'}</span>`}<p>${markedHtml(n.text, n.marks, escapeHtml, 0, end)}${rest ? `<span class="net-note-dots">…</span><span class="net-note-rest" hidden>${markedHtml(n.text, n.marks, escapeHtml, end)}${n.more ? ` … (${num(n.more)} more letters not shown)` : ''}</span>` : ''}</p>${rest ? '<button type="button" class="chip-btn net-note-more" data-note-more aria-expanded="false">Show All of It</button>' : ''}</div>`;
  };
  const words = contextWords(row.context);
  const files = row.context?.files || [];
  const had = files.length || words.length
    ? `${chips(files, false)}${words.map((w) => `<span class="net-reason-word">${escapeHtml(w)}</span>`).join('')}`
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

/** What stands beside the vortex at step `k`: the step, what had come out by then, and its place. */
export function stepPanels(r, k, how) {
  const { had, got } = stepParts(r, r.rows, k, how);
  const n = r.rows.length;
  const files = [...cameOut(r.rows, k), ...(k === n - 1 ? r.also || [] : [])];
  const when = afterText(r.rows[k].after);
  const out = files.length
    ? `${files.slice(-CHIPS).map((f) => how.chip(f, true)).join('')}${files.length > CHIPS ? `<span class="net-meta">and ${some(files.length - CHIPS, 'more file')}${k > 0 && cameOut(r.rows, k - 1).length >= files.length - CHIPS ? ' before' : ''}</span>` : ''}`
    : `<span class="net-meta">${k === n - 1 ? 'No change to a file is recorded' : 'No change so far'}</span>`;
  const row = r.rows[k];
  // Beside the picture an empty place would look like something missing
  return { had: k && !row.context ? '<span class="net-reason-word">Nothing new</span>' : had, got: `<div class="net-reason-got is-${row.kind}">${got}</div>`, out, label: `Step ${num(k + 1)} of ${num(n)}${when ? ` · ${when}` : ''}` };
}

/** What is said below the steps. */
const footText = (r) => `${r.words.found ? 'Underlined words stand in your prompt too, found by their letters, so some can be missing or wrong. ' : ''}What an AI writes down is what it said, which need not be all that led it there. Read from the record of this one prompt, shown here only and kept nowhere.${r.left ? ` ${some(r.left, 'step')} in between not shown.` : ''}`;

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
  return `${lead}${vortexHtml(r.rows.length)}
    <p class="insight-quiet net-story-note">A picture of the record, not of the model: each ring is a step, the first at the top. A word of your prompt goes down as far as the last step it came up in. Drag it to turn it, or click a ring.</p>
    <details class="net-reason-list"${listed ? ' open' : ''}><summary>All Steps as a List</summary>${stepListHtml(r, { whole, escapeHtml, chip })}</details>
    <p class="insight-quiet net-story-note">${footText(r)}</p>`;
}
