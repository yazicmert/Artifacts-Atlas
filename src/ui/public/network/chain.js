/** What a prompt changed, file by file: whose lines, and who changed its lines since. */
import { afterNote, beforeNote, chainEnd, promptChain } from '../network-chain.js';
import { lineRanges } from './model.js';
import { base, changeToggle, cut, fileLink, NOTHING, promptRow, quiet, title } from './rows.js';
import { andList, day, joined, rangeText } from './words.js';

const CHAIN_ROWS = 5;

const partHtml = (body, cls = '') => `<li class="net-part is-change${cls}"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body">${body}</div></li>`;

/** Another prompt that changed these lines, before or after this one. */
const otherHtml = (view, prompt, file, note) => partHtml(`${promptRow(view, prompt, { note: joined([day(view.net.prompts[prompt].time), note]), when: false })}${changeToggle(view, prompt, file)}`);

/** The chain of one file, with this prompt in its place. */
function fileChain(view, i, c) {
  const { net, plural, whole, escapeHtml } = view;
  const before = whole ? c.before : c.before.slice(-CHAIN_ROWS);
  const { rows: after, hidden: left } = cut(view, c.after, CHAIN_ROWS);
  const { lines } = net.files[c.file];
  const own = (lines && lineRanges(lines).get(i)) || null;
  const end = joined([left ? `${plural(left, 'more later prompt')} changed these lines.` : '', chainEnd(net, c, own, rangeText)], ' ');
  const here = `<span class="net-part-title">This prompt</span><span class="net-meta">${c.link.lines ? `changed ${plural(c.link.lines, 'line')}` : 'changed it'}</span>${changeToggle(view, i, c.file)}`;
  return {
    hidden: c.before.length - before.length + left,
    html: `<section class="net-chain"><h4 class="net-chain-file">${fileLink(view, c.file)}</h4><ol class="net-parts">${before.map((b) => otherHtml(view, b.prompt, c.file, beforeNote(b))).join('')}
      ${partHtml(here, ' is-here')}
      ${after.map((a) => otherHtml(view, a.prompt, c.file, afterNote(a))).join('')}</ol>${end ? quiet(escapeHtml(end)) : ''}</section>`
  };
}

/** Files without a chain, each showing its change. */
function quietFiles(view, i, text, list) {
  if (!list.length) return NOTHING;
  const { rows, hidden } = cut(view, list);
  return { hidden, html: `<div class="net-chain-quiet">${quiet(text)}${rows.map((c) => changeToggle(view, i, c.file, { label: view.escapeHtml(base(view, c.file)) })).join('')}</div>` };
}

export function chainHtml(view, i) {
  const { net, escapeHtml } = view;
  const all = view.loadChange && !net.prompts[i].unread ? promptChain(net, i) : [];
  if (!all.length) return NOTHING;
  const isLinked = (c) => c.before.length > 0 || c.after.length > 0;
  const isAlone = (c) => c.state === 'placed' && !c.lost && !c.elsewhere;
  const linked = cut(view, all.filter(isLinked));
  const alone = all.filter((c) => !isLinked(c) && isAlone(c));
  const chains = linked.rows.map((c) => fileChain(view, i, c));
  const own = quietFiles(view, i, `No other prompt is recorded to have changed these lines${chains.length ? ' in' : ''}:`, alone);
  const unknown = quietFiles(view, i, 'Which lines were changed, by this prompt or after it, is not recorded in full here:', all.filter((c) => !isLinked(c) && !isAlone(c)));
  const shared = alone.filter((c) => net.files[c.file].atOnce?.prompts.includes(i)).map((c) => base(view, c.file));
  return {
    hidden: [...chains, own, unknown].reduce((n, x) => n + x.hidden, linked.hidden),
    html: `<section class="net-steps net-changes">${title('What it changed, and what became of it')}
      ${chains.length ? quiet('Prompts that changed the same lines, file by file, from the first to the last. What you changed by hand is not recorded.') + chains.map((c) => c.html).join('') : ''}
      ${own.html}
      ${unknown.html}
      ${shared.length ? quiet(`Another chat worked on ${escapeHtml(andList(shared))} at the same time, so this may be off there.`) : ''}</section>`
  };
}
