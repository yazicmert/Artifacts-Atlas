/** Skills: which were used, and one of them prompt by prompt. */
import { LATEST_FILES } from '../network-latest.js';
import { SKILL_ROWS, skillNote, skillSummary, useNote } from '../network-skills.js';
import { barsHtml, changeChip, cut, firstOf, marked, promptRow, quiet, severalApps, showAll, title } from './rows.js';
import { andList, days, joined } from './words.js';

const AFTER_NOTE = '<p class="insight-quiet net-story-note">A file counts when it changed after the skill was used and before that prompt ended. That says when, not why; what later prompts did is not counted, and the Preview shows all that a prompt changed in a file.</p>';

/** The skills that were used, by their place in the list; one whose file was only read is not. */
export const usedSkills = ({ net }) => (net.skills || []).flatMap((s, i) => (s.uses ? [i] : []));

export function skillRow(view, i) {
  const skill = view.net.skills[i];
  return `<button type="button" class="net-row net-skill" data-skill="${i}"><span class="net-name">${view.focus ? view.escapeHtml(skill.name) : marked(view, skill.name)}</span><span class="net-meta">${view.escapeHtml(skillNote(view.net, skill, view.plural))}</span></button>`;
}

/** The skills the prompts used, the most used first. */
export function skillsHtml(view) {
  const { net, plural, escapeHtml } = view;
  const used = usedSkills(view);
  const { shown, more } = firstOf(view, 'skills', used, SKILL_ROWS);
  const read = net.skills.filter((s) => !s.uses).map((s) => s.name);
  const others = read.length - SKILL_ROWS;
  return `<div class="net-skills"><p class="net-summary">${plural(used.length, 'skill')} used here, the most used first.</p><div class="net-counts">${shown.map((i) => skillRow(view, i)).join('')}</div>
    ${more}
    ${read.length ? quiet(`Only the file was read, which is no use of it: ${escapeHtml(read.slice(0, SKILL_ROWS).join(', '))}${others > 0 ? ` and ${others} more` : ''}.`) : ''}${AFTER_NOTE}</div>`;
}

/** One prompt that used the skill, with the files that changed after it. */
function useHtml(view, skill, i) {
  const use = view.net.prompts[i].skills.find((x) => x.name === skill.name);
  const { rows, hidden } = cut(view, use.files, LATEST_FILES);
  const files = rows.length ? `<span class="net-meta">Changed after it</span>${rows.map((f) => changeChip(view, i, f)).join('')}` : '<span class="net-meta">No file changed after it</span>';
  return `<li class="net-latest-item">${promptRow(view, i, { note: useNote(use) })}<div class="net-latest-files">${files}${hidden ? `<span class="net-meta">and ${view.plural(hidden, 'more file')}</span>` : ''}</div></li>`;
}

/** One skill: where and how it was used, prompt by prompt. */
export function skillHtml(view, i) {
  const { net, plural, escapeHtml } = view;
  const s = net.skills[i];
  const { rows, hidden } = cut(view, s.prompts, SKILL_ROWS);
  const older = s.promptCount - s.prompts.length;
  const [count] = skillNote(net, s, plural).split(' · ');
  const meta = joined([count, s.from === null ? '' : days(s.from, s.to), severalApps(view) ? andList(s.apps.map((a) => net.apps[a].name)) : '']);
  const places = s.places.length > 1 ? title('Where') + barsHtml(s.places.map((x) => ({ label: escapeHtml(x.name || 'No project folder'), n: x.uses }))) : '';
  return `<div class="net-asked"><p class="net-cell-name">${escapeHtml(s.name)}</p><p class="net-meta">${escapeHtml(meta)}</p></div>
    <p class="net-summary">${escapeHtml(skillSummary(s, plural))}</p>
    ${places}
    <div class="net-latest net-skill-prompts">${title('Prompts that used it, newest first')}<ul>${rows.map((k) => useHtml(view, s, k)).join('')}</ul></div>
    ${showAll(hidden)}${older ? `<p class="net-more">${plural(older, 'older prompt')} not listed</p>` : ''}${AFTER_NOTE}`;
}

/** A skill as a chip, leading to where else it was used; by name only where it is not known here. */
export function skillChip({ net, escapeHtml }, name, hint = '') {
  const at = net.skills.findIndex((s) => s.name === name);
  if (at < 0) return `<span class="net-reason-file">${escapeHtml(name)}</span>`;
  return `<button type="button" class="word-chip net-hub" data-skill="${at}"${hint ? ` title="${escapeHtml(hint)}"` : ''}>${escapeHtml(name)}</button>`;
}

/** The skills a prompt used. */
export function skillsOfHtml(view, p) {
  const used = (p.skills || []).filter((s) => s.uses);
  if (!used.length) return '';
  return `<div class="net-used-skills"><span class="net-meta">${used.length === 1 ? 'Skill' : 'Skills'} it used</span>${used.map((s) => skillChip(view, s.name, useNote(s))).join('')}</div>`;
}
