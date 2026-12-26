/** What It Knew: how each app came to know the project, chat by chat, for the first time or again. */
import { CHAT_ROWS, MIN_COLUMNS, columnText, knowledgeChart, knowledgeColumns, knowledgeText } from '../network-knowledge.js';
import { base, changeChip, fileChip, firstOf, likelyHtml, retentionHtml, title } from './rows.js';
import { andList, days, joined, num } from './words.js';

const openedText = (c) => {
  const kinds = [[c.fresh, 'for the first time'], [c.back, 'an earlier chat had'], [c.again, 'after a summary']].filter(([n]) => n);
  return kinds.length ? `Opened ${andList(kinds.map(([n, how]) => `${num(n)} ${how}`))}` : 'Opened nothing new to it';
};

const loadedText = ({ loaded }) => (loaded.length ? ` · began with ${andList(loaded.slice(0, 4))}${loaded.length > 4 ? ` and ${loaded.length - 4} more` : ''}` : '');

function chatHtml(view, c) {
  const { escapeHtml, plural } = view;
  const meta = joined([`Chat ${c.nth + 1}`, c.from === null ? '' : days(c.from, c.to), plural(c.prompts, 'prompt')]);
  const text = `<span class="net-text">${escapeHtml(c.text)}</span><span class="net-meta">${escapeHtml(meta)}</span>`;
  const row = c.first === null ? `<div class="net-row is-still">${text}</div>` : `<button type="button" class="net-row net-prompt" data-prompt="${c.first}">${text}</button>`;
  // Each file once, with the last prompt that wrote it
  const wrote = [...new Map(c.wrote.map((w) => [w.file, w])).values()];
  const down = wrote.length ? `<div class="net-latest-files"><span class="net-meta">Wrote down</span>${wrote.map((w) => changeChip(view, w.prompt, w.file)).join('')}</div>` : '';
  return `<li class="net-latest-item">${row}<p class="net-knew-how">${escapeHtml(openedText(c) + loadedText(c))}</p>${down}</li>`;
}

/** The files a chat had open, prompt by prompt. */
function chartHtml({ plural }, a, k) {
  const wroteAt = new Set(a.chats.flatMap((c) => c.wrote.map((w) => w.prompt)));
  const chart = knowledgeChart(a, k, wroteAt);
  if (chart.cols.length < MIN_COLUMNS) return '';
  const each = chart.cols.some((c) => c.prompts.length > 1) ? 'a prompt or a few' : 'a prompt';
  const keys = [['fresh', 'First time'], ['again', 'Again'], ['open', 'Opened earlier in this chat'], ['ever', 'All files opened so far'], ...(wroteAt.size ? [['wrote', 'Wrote something down']] : [])];
  return `<figure class="net-knew-figure">${chart.svg}<figcaption><p class="net-knew-said net-meta" data-said="${k}">Each column is ${each}, its height the files its chat had opened by then. Rest the pointer on one, or click it.</p>
    <div class="net-legend">${keys.map(([key, text]) => `<span><i class="net-knew-key is-${key}"></i>${text}</span>`).join('')}</div>${a.earlier ? `<p class="net-more">${plural(a.earlier, 'earlier prompt')} not drawn</p>` : ''}</figcaption></figure>`;
}

function appHtml(view, a, k) {
  const { net, appMark, escapeHtml } = view;
  const app = net.apps[a.app];
  const name = app.name || 'The app';
  const { shown, more } = firstOf(view, `chats:${k}`, [...a.chats].reverse(), CHAT_ROWS);
  const count = (r) => (r.n > 1 ? ` <span class="chip-count">${num(r.n)} times</span>` : '');
  const again = (r) => fileChip(view, r.file, { label: escapeHtml(base(view, r.file)) + count(r) });
  return `<section class="net-knew">${net.knowledge.length > 1 ? `<h3 class="net-chapter-app">${appMark(app)}${escapeHtml(name)}</h3>` : ''}<p class="net-summary">${escapeHtml(knowledgeText(a, name, { days: net.days }))}</p>
    ${chartHtml(view, a, k)}
    ${a.reopened.length ? `${title('Opened again by later chats, the most first')}<div class="word-chips">${a.reopened.map(again).join('')}</div>` : ''}
    <div class="net-latest">${title('Chats, newest first')}<ul>${shown.map((c) => chatHtml(view, c)).join('')}</ul></div>${more}</section>`;
}

export const knowledgeHtml = (view) =>
  `${view.net.knowledge.map((a, k) => appHtml(view, a, k)).join('')}<p class="insight-quiet net-story-note">A new chat begins without what earlier ones had opened, and a summary replaces what was there. What goes on is what was written down, such as instructions, skills or the app's own memory files. This says which files were opened, not what the model understood: it does not learn from a chat. At least this many, as only files the records name are counted, and what only a subagent opened was not in the chat itself.</p>${likelyHtml(view)}${retentionHtml(view)}`;

/** The column of the chart an event is on: { app, column, chats }, or null. */
export function columnAt(view, target) {
  const at = view.tab === 'knowledge' && !view.focus && target.closest?.('[data-column]')?.dataset.column;
  if (!at) return null;
  const [app, k] = at.split(':').map(Number);
  const known = view.net.knowledge[app];
  return { app, column: knowledgeColumns(known.points)[k], chats: known.chats.length };
}

/** Says what the column under the pointer holds. */
export function sayColumn(view, target) {
  const on = columnAt(view, target);
  if (on) view.root.querySelector(`[data-said="${on.app}"]`).textContent = columnText(on.column, on.chats);
}
