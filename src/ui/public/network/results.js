/** What the search found, instead of what is open until the box is empty again. */
import { laterPrompts } from '../network-chain.js';
import { RESULT_ROWS, searchNetwork } from '../network-search.js';
import { firstOf, marked, promptRow, quiet, title, whereabouts } from './rows.js';
import { skillRow } from './skills.js';
import { andList, joined, num, splitName } from './words.js';

/** As much of a prompt as the window gets (EXCERPT_CHARS in src/insights/prompt-network.js). */
const EXCERPT_CHARS = 280;

/** Of a prompt that was found: how far it reached, and whether others changed its lines since. */
function foundNote(net, i) {
  const changed = net.prompts[i].files.filter((f) => f.changed).length;
  const later = changed ? laterPrompts(net, i) : 0;
  return later ? `${changed} changed, ${later === 1 ? 'a later prompt' : `${num(later)} later prompts`} changed its lines` : '';
}

function foundFile(view, i) {
  const { net, plural, escapeHtml } = view;
  const f = net.files[i];
  const { base, folder } = splitName(f.name);
  const isUnread = f.apps.some((a) => net.apps[a].unread);
  const changed = !f.changedBy ? 'only looked at' : isUnread ? 'changed' : `changed by ${plural(f.changedBy, 'prompt')}`;
  return `<button type="button" class="net-row net-file" data-file="${i}" title="${escapeHtml(f.name)}"><span class="net-name">${marked(view, base)}</span><span class="net-meta">${folder ? `${marked(view, folder)} · ` : ''}${escapeHtml(joined([changed, whereabouts(f)]))}</span></button>`;
}

function sectionHtml(view, name, key, found, row) {
  if (!found.length) return '';
  const { shown, more } = firstOf(view, key, found, RESULT_ROWS);
  return `<section>${title(name)}${shown.map(row).join('')}${more}</section>`;
}

/** What was looked in, and what was not. */
function scopeText({ net, plural }) {
  const { notShown } = net.numbers;
  const older = notShown ? ` ${plural(notShown, 'older prompt')} with files ${notShown === 1 ? 'is' : 'are'} not in it.` : '';
  return `Looks in the names of files and skills and in the first ${EXCERPT_CHARS} letters of each prompt${net.days ? ` of the last ${net.days} days` : ''}${net.projectId ? ', in this project' : ''}.${older}`;
}

export function resultsHtml(view) {
  const { net, plural, escapeHtml, query } = view;
  const { files, prompts, skills } = searchNetwork(net, query);
  const counts = [[files, 'file'], [prompts, 'prompt'], [skills, 'skill']].filter(([found]) => found.length).map(([found, word]) => plural(found.length, word));
  const elsewhere = net.projectId && (net.projects || []).length > 1 && view.onAllProjects;
  return `<div class="net-results"><p class="net-summary" role="status">${counts.length ? `${andList(counts)} found.` : `Nothing here has “${escapeHtml(query)}”.`}</p>
    ${sectionHtml(view, 'Skills', 'skills', skills, (i) => skillRow(view, i))}
    ${sectionHtml(view, 'Files', 'files', files, (i) => foundFile(view, i))}
    ${sectionHtml(view, 'Prompts, newest first', 'prompts', prompts, (i) => promptRow(view, i, { note: foundNote(net, i) }))}
    ${quiet(scopeText(view))}${elsewhere ? '<button type="button" class="chip-btn" data-all-projects>Search All Projects</button>' : ''}</div>`;
}
