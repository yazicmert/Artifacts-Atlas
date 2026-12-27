/** Latest: the newest prompts by day, or those left unfinished. */
import { resumeButton, unfinishedReasons } from '../network-continue.js';
import { LATEST_FILES, LATEST_ROWS, latestNotes, latestWork } from '../network-latest.js';
import { changeChip, likelyHtml, moreButton, promptRow, retentionHtml, sessionOf, title } from './rows.js';
import { joined, num, timeOf } from './words.js';

/** Of a prompt that changed no file: what it did instead. */
function nothingChanged(p) {
  if (p.files.length) return `Changed no file, looked at ${num(p.files.length)}`;
  return p.tried?.length ? 'Tried to change a file, which ended with an error' : 'Changed no file';
}

/** Under a prompt: the files it changed, the most changed first. */
function filesLine(view, i) {
  const p = view.net.prompts[i];
  const changed = p.files.filter((f) => f.changed).sort((a, b) => (b.lines || 0) - (a.lines || 0) || a.file - b.file);
  const chips = changed.slice(0, LATEST_FILES).map((l) => changeChip(view, i, l.file, { hint: l.likely ? ' (likely)' : '' })).join('');
  const more = changed.length - LATEST_FILES;
  const rest = !changed.length ? nothingChanged(p) : more > 0 ? `and ${view.plural(more, 'more file')}` : '';
  return `<div class="net-latest-files">${chips}${rest ? `<span class="net-meta">${view.escapeHtml(rest)}</span>` : ''}</div>`;
}

/** @param {object|undefined} open why its work seems unfinished, in the list of those */
function itemHtml(view, i, open) {
  const p = view.net.prompts[i];
  const notes = open ? unfinishedReasons(open) : latestNotes(p);
  const again = open ? resumeButton(sessionOf(view, p), i) : '';
  return `<li class="net-latest-item">${promptRow(view, i, { when: false, note: p.timed ? timeOf(p.time) : 'no recorded time' })}${filesLine(view, i)}${notes.length ? `<p class="net-latest-notes">${view.escapeHtml(joined(notes))}</p>` : ''}${again ? `<div class="net-resume">${again}<div class="net-resume-said" role="status"></div></div>` : ''}</li>`;
}

const unfinishedButton = (n, on) =>
  `<button type="button" class="chip-btn net-only-open" data-unfinished aria-pressed="${on}" title="Work whose last test, build or code check ended with an error, or that you stopped">Left Unfinished <span class="insight-num">${num(n)}</span></button>`;

/** The newest prompts, by day, each with the files it changed: a file shows its lines in the Preview. */
export function latestHtml(view) {
  const { net, plural, escapeHtml } = view;
  const unfinished = new Map((net.unfinished || []).map((u) => [u.prompt, u]));
  const only = view.openOnly && unfinished.size ? unfinished : null;
  const { days, total, more } = latestWork(net, { rows: view.latestRows, only: only && [...only.keys()] });
  const lead = only
    ? `${total === 1 ? 'One piece of work seems' : `${num(total)} pieces of work seem`} unfinished, newest first. Some may be done: what you did by hand is not recorded, and which prompts belong together is an estimate.`
    : `${plural(total, 'prompt')} that looked at or changed files, newest first.`;
  const older = net.numbers.notShown;
  return `<div class="net-latest"><div class="net-latest-head"><p class="net-summary">${lead}</p>${unfinished.size ? unfinishedButton(unfinished.size, Boolean(only)) : ''}</div>
    ${days.map((d) => `<section>${title(escapeHtml(d.title))}<ul>${d.prompts.map((i) => itemHtml(view, i, only?.get(i))).join('')}</ul></section>`).join('')}
    ${more ? moreButton(Math.min(more, LATEST_ROWS), 'data-older') : ''}
    <p class="insight-quiet net-story-note">From the apps' own records. What you or another program changed in between is not in them.${older ? ` ${plural(older, 'older prompt')} with files ${older === 1 ? 'is' : 'are'} not listed.` : ''}</p>${likelyHtml(view)}${retentionHtml(view)}</div>`;
}
