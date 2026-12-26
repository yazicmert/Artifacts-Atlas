/** Links and Numbers: prompts and files side by side, with the links drawn between them. */
import { figuresHtml } from './figures.js';
import { networkPage } from './model.js';
import { column, fileRow, legendHtml, likelyHtml, promptRow, quiet, retentionHtml, severalApps, title } from './rows.js';
import { andList, num } from './words.js';

function pagerHtml(page, pages) {
  if (pages < 2) return '';
  const button = (to, label) => `<button type="button" class="chip-btn" data-page="${to}"${to < 0 || to >= pages ? ' disabled' : ''}>${label}</button>`;
  return `<div class="net-pager">${button(page + 1, 'Earlier Prompts')}<span class="net-meta">${page + 1} of ${pages}</span>${button(page - 1, 'Later Prompts')}</div>`;
}

const hubsOf = (net) => net.files.map((f, i) => [f, i]).filter(([f]) => f.hub).sort((a, b) => b[0].changedBy - a[0].changedBy);

function hubsHtml({ net, plural, escapeHtml }, { hubsDrawn, onlyHubs }) {
  const hubs = hubsOf(net);
  if (!hubs.length || hubsDrawn) return '';
  const chip = ([f, i]) => `<button type="button" class="word-chip net-hub" data-file="${i}">${escapeHtml(f.name)} <span class="insight-num">${f.changedBy}</span></button>`;
  return `<section class="net-hubs">${title('Files most work passes through')}${quiet(`Changed by a fifth of the prompts or more. They would join everything with everything, so they are not drawn above.${onlyHubs ? ` ${plural(onlyHubs, 'prompt')} touched only these.` : ''}`)}<div class="word-chips">${hubs.map(chip).join('')}</div></section>`;
}

function summaryText({ net, plural }, { hubsDrawn }) {
  const { changing, prompts, filesChanged, cameBack, hubs } = net.numbers;
  const back = cameBack ? ` ${num(cameBack)} came back to a file an earlier prompt had changed${hubs && !hubsDrawn ? ', those below that most work passes through left out' : ''}.` : '';
  return `${num(changing)} of ${plural(prompts, 'prompt')} changed files, ${plural(filesChanged, 'file')} in all.${back}`;
}

/** Whether a curve on this page goes from one app's prompt to another's. */
const isCrossed = ({ net }, { prompts }) => net.steps.some((s) => s.changed.length && net.prompts[s.from].app !== net.prompts[s.to].app && prompts.includes(s.from) && prompts.includes(s.to));

function linksHtml(view) {
  const { net, escapeHtml } = view;
  const page = networkPage(net, view.page);
  const { shown, notShown } = net.numbers;
  const apart = severalApps(view) && !net.meetings.length ? `<p class="insight-quiet net-meet-none">No file here was changed by more than one of ${escapeHtml(andList(net.apps.map((a) => a.name)))}.</p>` : '';
  return `${apart}<p class="net-summary">${summaryText(view, page)}</p>
    <div class="net-stage net-overview" data-stage="overview">
      <svg class="net-links" aria-hidden="true"></svg>
      <div class="net-column">${title('Prompts, newest first')}${page.prompts.map((i) => promptRow(view, i)).join('')}</div>
      ${column(view, 'Files', page.files.map((i) => fileRow(view, i)), { more: page.moreFiles, empty: 'No file that is not a hub.' })}
    </div>
    ${legendHtml({ back: true, crossed: isCrossed(view, page) })}${pagerHtml(view.page, page.pages)}
    ${hubsHtml(view, page)}
    ${likelyHtml(view)}${retentionHtml(view)}${notShown ? quiet(`The latest ${num(shown)} prompts with files; ${num(notShown)} earlier ones are only in the numbers.`) : ''}`;
}

export const overviewHtml = (view) => figuresHtml(view) + linksHtml(view);
