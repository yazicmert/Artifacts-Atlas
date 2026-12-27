/** Handed On: what one chat wrote down and another one opened later. */
import { HANDED_ROWS, PASS_ROWS, QUIET_ROWS, handedNote, handedSummary, handedTo, openedNote, wroteNote } from '../network-handed.js';
import { LATEST_FILES } from '../network-latest.js';
import { cut, fileChip, fileRow, firstOf, likelyHtml, NOTHING, promptRow, retentionHtml, severalApps, title } from './rows.js';
import { clock, joined } from './words.js';

/** The prompt that wrote a note, or opened it. */
function endHtml(view, { prompt, app }, note) {
  if (prompt !== null) return promptRow(view, prompt, { note, when: false });
  return `<div class="net-row is-still"><span class="net-text">An older prompt</span><span class="net-meta">${view.escapeHtml(joined([severalApps(view) ? view.net.apps[app].name : '', note]))}</span></div>`;
}

const passHtml = (view, x) =>
  `<div class="net-pass${x.likely ? ' is-likely' : ''}">${endHtml(view, x.from, wroteNote(x, clock(x.wroteAt)))}<span class="net-pass-arrow" aria-hidden="true">→</span>${endHtml(view, x.to, openedNote(x, clock(x.at)))}</div>`;

/** One note, with the last time it was handed on. */
function noteHtml(view, f) {
  const { net, plural } = view;
  const earlier = f.passes.length > 1 ? `<button type="button" class="net-inline net-pass-more" data-file="${f.file}">${plural(f.passes.length - 1, 'earlier time')}</button>` : '';
  return `<li class="net-latest-item">${fileRow(view, f.file, handedNote(net, f, plural))}${passHtml(view, f.passes[0])}${earlier}</li>`;
}

function unopenedHtml(view) {
  const { shown, more } = firstOf(view, 'quiet', view.net.handed.quiet, QUIET_ROWS, { cls: '' });
  if (!shown.length) return '';
  return `<section>${title('Written, and not opened by a later chat as far as is recorded')}<div class="word-chips">${shown.map((i) => fileChip(view, i)).join('')}${more}</div></section>`;
}

/** The notes, the one opened last first. */
export function handedHtml(view) {
  const { net, plural, escapeHtml } = view;
  const { files, untimed } = net.handed;
  const { shown, more } = firstOf(view, 'handed', files, HANDED_ROWS);
  const unknown = untimed ? ` Of ${plural(untimed, 'more file')} it is not recorded when they were written or opened.` : '';
  const unread = net.apps.some((a) => a.unread) ? ' Of an app shown without its prompts only what it wrote is known, not what it opened.' : '';
  return `<div class="net-handed"><p class="net-summary">${escapeHtml(handedSummary(net, plural))}</p>
    <ul>${shown.map((f) => noteHtml(view, f)).join('')}</ul>
    ${more}
    ${unopenedHtml(view)}
    <p class="insight-quiet net-story-note">Notes, plans, instructions and other Markdown files, by their names and the times the apps recorded. This says what was opened after it was written, not that it was written for that chat or was of use to it. What a file says is not read.${unknown}${unread}</p>${likelyHtml(view)}${retentionHtml(view)}</div>`;
}

/** The same for one file, on its page. */
export function handedOfFile(view, i) {
  const note = view.net.handed?.files.find((x) => x.file === i);
  if (!note) return NOTHING;
  const { rows, hidden } = cut(view, note.passes, PASS_ROWS);
  return { html: `<section class="net-handed">${title('Handed on')}${rows.map((x) => passHtml(view, x)).join('')}</section>`, hidden };
}

/** The notes a prompt opened that another chat had written. */
export function handedToHtml(view, i) {
  const all = handedTo(view.net, i);
  if (!all.length) return '';
  const chips = all.slice(0, LATEST_FILES).map(({ file, pass }) => fileChip(view, file, { hint: `: ${openedNote(pass, clock(pass.at))}` }));
  return `<div class="net-used-skills"><span class="net-meta">Handed on from an earlier chat</span>${chips.join('')}${all.length > chips.length ? `<span class="net-meta">and ${all.length - chips.length} more</span>` : ''}</div>`;
}
