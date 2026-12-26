/**
 * The rows, buttons and notes the parts of the Network view share. `view` is what they all draw
 * from: the data shown, what is open, and the functions the window gave (prompt-network.js).
 */
import { matchRanges, wordsOf } from '../network-search.js';
import { andList, day, joined, num, percent, splitName } from './words.js';

const SIDE_ROWS = 10;
/** A part of a page that has nothing to show. */
export const NOTHING = { html: '', hidden: 0 };

export const title = (text) => `<h3 class="net-column-title">${text}</h3>`;
export const quiet = (text) => `<p class="insight-quiet">${text}</p>`;

export const severalProjects = ({ net }) => new Set(net.prompts.map((p) => p.project)).size > 1;
export const severalApps = ({ net }) => net.apps.length > 1;
export const appName = ({ net, escapeHtml }, app) => escapeHtml(net.apps[app].name);
export const base = ({ net }, file) => splitName(net.files[file].name).base;
const changedOf = (p) => p.files.filter((f) => f.changed);

/** A text with what was looked for marked in it. */
export function marked({ escapeHtml, query }, text) {
  if (!query) return escapeHtml(text);
  let out = '';
  let last = 0;
  for (const [from, to] of matchRanges(text, wordsOf(query))) {
    out += `${escapeHtml(text.slice(last, from))}<mark class="net-found">${escapeHtml(text.slice(from, to))}</mark>`;
    last = to;
  }
  return out + escapeHtml(text.slice(last));
}

/* ---------- prompts ---------- */

export function said(view, p) {
  if (p.unread) return `<span class="net-text is-unread">${appName(view, p.app)} worked here</span>`;
  return `<span class="net-text">${view.focus ? view.escapeHtml(p.text) : marked(view, p.text)}</span>`;
}

function touchedText(p) {
  const changed = changedOf(p).length;
  const read = p.files.length - changed;
  return joined([changed ? `${changed} changed` : '', read ? `${read} looked at` : ''], ', ');
}

/** @param {number|null} step its place in a file's story, for the change it stands for */
export function promptRow(view, i, { note = '', cls = '', app = severalApps(view), when = true, step = null } = {}) {
  const p = view.net.prompts[i];
  const meta = joined([
    app && !p.unread ? view.net.apps[p.app].name : '',
    when && (!p.unread || p.timed) ? day(p.time) : '',
    severalProjects(view) ? p.project : '',
    p.during ? 'written while it worked' : '',
    note || touchedText(p)
  ]);
  return `<button type="button" class="net-row net-prompt ${cls}" data-prompt="${i}"${step === null ? '' : ` data-at-step="${step}"`}>${said(view, p)}<span class="net-meta">${view.escapeHtml(meta)}</span></button>`;
}

/** Prompts that open under one line. */
export const moreRows = (summary, rows) => (rows.length ? `<details class="net-looks"><summary>${summary}</summary>${rows.join('')}</details>` : '');

/** Its chat, to open it again and for what the app's own undo likely leaves. */
export const sessionOf = ({ net }, p) => (p.unread ? null : net.sessions?.[p.sessionId] || null);

/* ---------- files ---------- */

export const whereabouts = (f) => (f.gone ? 'not there any more' : f.folderGone ? 'its project folder is elsewhere' : '');

export function fileRow({ net, escapeHtml }, i, note = '', cls = '') {
  const f = net.files[i];
  const { base: name, folder } = splitName(f.name);
  const apps = f.apps.length > 1 ? f.apps.map((a) => net.apps[a].name).join(' + ') : '';
  const meta = joined([note, apps, folder, whereabouts(f)]);
  return `<button type="button" class="net-row net-file ${cls}" data-file="${i}" title="${escapeHtml(f.name)}"><span class="net-name">${escapeHtml(name)}</span>${meta ? `<span class="net-meta">${escapeHtml(meta)}</span>` : ''}</button>`;
}

export function fileHead({ net, escapeHtml }, i) {
  const { base: name, folder } = splitName(net.files[i].name);
  return `<div class="net-asked"><p class="net-cell-name">${escapeHtml(name)}</p>${folder ? `<p class="net-meta">${escapeHtml(folder)}</p>` : ''}</div>`;
}

const chip = (view, i, attributes, { label = view.escapeHtml(base(view, i)), hint = '', cls = '' }) =>
  `<button type="button" class="word-chip net-hub${cls}" ${attributes} title="${view.escapeHtml(view.net.files[i].name + hint)}">${label}</button>`;

/** A file as a chip, which leads to its page. `label` is HTML, `hint` is not. */
export const fileChip = (view, i, look = {}) => chip(view, i, `data-file="${i}"`, look);
/** A file one prompt changed as a chip, which shows that change in the Preview. */
export const changeChip = (view, prompt, i, look = {}) => chip(view, i, `data-change="${prompt}" data-change-file="${i}" aria-pressed="false"`, look);

/** Shows a change in the Preview: what the lines were, and what they became. */
export function changeToggle({ net, loadChange }, prompt, file, { label = 'Show Change', step = null } = {}) {
  if (!loadChange || !net.files[file].key || net.prompts[prompt].unread) return '';
  return `<div class="net-change"><button type="button" class="chip-btn net-change-btn" aria-pressed="false" data-change="${prompt}" data-change-file="${file}"${step === null ? '' : ` data-at-step="${step}"`}>${label}</button></div>`;
}

export const fileLink = (view, i) => `<button type="button" class="net-inline" data-file="${i}" title="${view.escapeHtml(view.net.files[i].name)}">${view.escapeHtml(base(view, i))}</button>`;

export function fileList(view, list) {
  const shown = list.length > 3 ? list.slice(0, 2) : list;
  return andList([...shown.map((x) => fileLink(view, x)), ...(list.length > shown.length ? [`${list.length - shown.length} more`] : [])]);
}

/* ---------- lists cut short ---------- */

export const moreButton = (n, attribute, { word = 'More', cls = ' net-all' } = {}) => `<button type="button" class="chip-btn${cls}" ${attribute}>Show ${num(n)} ${word}</button>`;

/** The first rows of a list, and the button that shows the others; `key` is the list's own. */
export function firstOf({ wholeLists }, key, all, limit, look) {
  const shown = wholeLists.has(key) ? all : all.slice(0, limit);
  return { shown, more: all.length > shown.length ? moreButton(all.length - shown.length, `data-found="${key}"`, look) : '' };
}

/** On the page of one prompt or file one button shows all that is left out. */
export const cut = ({ whole }, list, limit = SIDE_ROWS) => ({ rows: whole ? list : list.slice(0, limit), hidden: whole ? 0 : Math.max(0, list.length - limit) });
export const showAll = (hidden) => (hidden > 0 ? moreButton(hidden, 'data-all') : '');

/* ---------- columns, bars and notes ---------- */

export const column = (view, name, rows, { more = 0, empty }) =>
  `<div class="net-column">${title(name)}${rows.join('') || quiet(empty)}${more > 0 ? `<p class="net-more">${view.plural(more, 'more file')} not drawn</p>` : ''}</div>`;

/** Counts as bars on one scale; each says its number, so no color has to be read. */
export function barsHtml(rows) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  const all = rows.reduce((n, r) => n + r.n, 0);
  const bar = ({ label, n }) => `<li><span>${label}</span><span class="net-bar-track"><i style="width:${(n / max) * 100}%"></i></span><span class="net-meta">${num(n)}${n ? ` · ${percent(n, all)}` : ''}</span></li>`;
  return `<ul class="net-bars">${rows.map(bar).join('')}</ul>`;
}

/** What the curves mean. */
export function legendHtml({ back = false, crossed = false } = {}) {
  const keys = [['changed', 'Changed'], ['read', 'Looked at'], ['likely', 'Likely looked at, from a command'], back && ['back', 'Came back to its file'], crossed && ['other', 'Another app came back to it']];
  return `<div class="net-legend">${keys.filter(Boolean).map(([key, text]) => `<span><i class="net-key net-key-${key}"></i>${text}</span>`).join('')}</div>`;
}

export function likelyHtml({ net, escapeHtml }) {
  const names = net.apps.filter((a) => a.likely).map((a) => a.name);
  return names.length ? quiet(`What ${escapeHtml(andList(names))} changed is likely: Atlas recognises ${names.length === 1 ? 'its' : 'their'} records but has not verified them.`) : '';
}

export const retentionHtml = ({ net, escapeHtml }) =>
  net.retention ? quiet(`Claude Code deletes a session's record ${net.retention.defaultDays} days after it was last used, unless <code>${escapeHtml(net.retention.setting)}</code> in its settings keeps them longer. Changes from a deleted record cannot be shown.`) : '';
