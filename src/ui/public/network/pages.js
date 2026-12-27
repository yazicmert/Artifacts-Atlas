/** What the Network view shows now, and the way from one page to the next and back. */
import { historyFiles } from '../file-history.js';
import { storyHtml } from './between-apps.js';
import { fileHtml } from './file-page.js';
import { handedHtml } from './handed.js';
import { knowledgeHtml } from './knowledge.js';
import { latestHtml } from './latest.js';
import { drawLinks } from './links.js';
import { overviewHtml } from './overview.js';
import { mark } from './preview.js';
import { promptHtml } from './prompt-page.js';
import { endVortex, showReasoning } from './reasoning.js';
import { resultsHtml } from './results.js';
import { skillHtml, skillsHtml, usedSkills } from './skills.js';
import { fileStory } from './stories.js';

/** The tabs in their order; one that has nothing to show is left out. `home` is what the way back calls it. */
const TABS = [
  { key: 'latest', name: 'Latest', html: latestHtml },
  { key: 'history', name: 'File History', home: 'Files', has: ({ net }) => historyFiles(net).length, html: ({ history, net }) => history.filesHtml(net) },
  { key: 'knowledge', name: 'What It Knew', has: ({ net }) => net.knowledge?.length, html: knowledgeHtml },
  { key: 'handed', name: 'Handed On', has: ({ net }) => net.handed?.files.length, html: handedHtml },
  { key: 'story', name: 'Between Apps', has: ({ story }) => story, html: storyHtml },
  { key: 'skills', name: 'Skills', has: (view) => usedSkills(view).length, html: skillsHtml },
  { key: 'prompts', name: 'Links and Numbers', html: overviewHtml }
];

/** What can be opened, by its kind; the name is what the way back calls it. */
const PAGES = {
  prompt: { name: 'Prompt', html: promptHtml },
  file: { name: 'Its Story', html: fileHtml },
  skill: { name: 'Skill', html: skillHtml },
  history: { name: 'File History', html: ({ history, net, focus }, file) => history.html(net, file, fileStory(net, file), focus.at || 0) }
};

const tabOf = (view) => TABS.find((t) => t.key === view.tab);

const tabsHtml = (view) =>
  `<div class="net-views" role="group" aria-label="What to show">${TABS.filter((t) => !t.has || t.has(view)).map((t) => `<button type="button" data-view="${t.key}" aria-pressed="${view.tab === t.key}">${t.name}</button>`).join('')}</div>`;

/** From one prompt or file to the next: one step back, or out of them all. */
function wayBackHtml(view) {
  const { from } = view.focus;
  const tab = tabOf(view);
  const home = view.query ? 'Results' : tab.home || tab.name;
  return `<nav class="net-crumb" aria-label="Network level"><button type="button" class="chip-btn" data-back><span aria-hidden="true">‹</span> ${from ? PAGES[from.kind].name : home}</button>${from ? `<button type="button" class="chip-btn" data-out>${home}</button>` : ''}</nav>`;
}

function pageHtml(view) {
  const { focus } = view;
  if (focus) return wayBackHtml(view) + PAGES[focus.kind].html(view, focus.index);
  return view.query ? resultsHtml(view) : tabsHtml(view) + tabOf(view).html(view);
}

/** @param {string|null} focusRow the row the focus goes to; the first one where that is on another page */
export function render(view, { focusRow = null } = {}) {
  const { net, focus, history, root } = view;
  if (!net) return;
  history.leave();
  endVortex(view);
  if (focus?.kind !== 'prompt' || view.reasoning?.prompt !== focus.index) view.reasoning = null;
  root.innerHTML = pageHtml(view);
  history.settle();
  if (focus?.kind === 'prompt') showReasoning(view, focus.index);
  // The step the user came for is shown at once
  if (focus?.kind === 'history') history.go(history.at());
  mark(view);
  drawLinks(view);
  if (focusRow) (root.querySelector(focusRow) || root.querySelector('.net-row'))?.focus();
}

/** Below what is read of a prompt when it opens: how far from the end, which that does not change; else null. */
function pastReasoning(view) {
  const [box, stage] = [view.root.querySelector('[data-reasoning]'), view.stage()];
  return box && stage && box.getBoundingClientRect().bottom <= stage.getBoundingClientRect().top ? stage.scrollHeight - stage.scrollTop : null;
}

/** Where a page leads back to: where it was opened, or one already on the way there, which is not opened twice. */
function wayTo(view, next) {
  const { focus, history, whole } = view;
  if (!focus) return null;
  const way = [{ ...focus, at: focus.kind === 'history' ? history.at() : 0, stood: view.stage()?.scrollTop || 0, fromEnd: pastReasoning(view), whole }];
  while (way.at(-1).from) way.push(way.at(-1).from);
  const seen = way.findIndex((f) => f.kind === next.kind && f.index === next.index);
  return way[seen + 1] || null;
}

/**
 * @param {object} next `{ kind, index }` of PAGES, and of a file's history the step to begin `at`
 * @param {boolean} withPreview the change that is shown belongs to what opens
 */
export function openPage(view, next, withPreview = false) {
  if (withPreview) view.panel.keep();
  else view.panel.clear();
  if (!view.focus) view.stood = view.stage()?.scrollTop || 0;
  view.focus = { ...next, from: wayTo(view, next) };
  view.whole = false;
  render(view, { focusRow: '[data-back]' });
  view.stage()?.scrollTo({ top: 0 });
}

/** @param {boolean} out all the way, to where the first one was opened */
export function goBack(view, out = false) {
  let was = view.focus;
  if (out) while (was.from) was = was.from;
  const to = was.from;
  view.panel.clear();
  view.focus = to;
  view.whole = Boolean(to?.whole);
  render(view, { focusRow: `[data-${was.kind}="${was.index}"]${was.kind === 'file' ? `, [data-change-file="${was.index}"]` : ''}` });
  const stage = view.stage();
  const top = !to ? view.stood : to.fromEnd === null ? to.stood : stage?.scrollHeight - to.fromEnd;
  stage?.scrollTo({ top });
}
