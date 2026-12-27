/** What the app did for a prompt, in order, on the prompt's page. */
import { pathReturns } from './model.js';
import { agentText, pathPartText } from './notes.js';
import { base, cut, fileChip, NOTHING, quiet, title } from './rows.js';
import { joined, num, took } from './words.js';

const PATH_ROWS = 14;
const PATH_FILES = 6;
const UNTOLD = 'How this went is not told by how its command ended, for example because more ran after it';

/** @param {Set<number>} again the files it had changed before in this path */
function partHtml(view, part, k, { again, likely }) {
  const { title: name, failed, untold } = pathPartText(part);
  const agents = agentText(part);
  const { rows, hidden } = cut(view, part.files, PATH_FILES);
  const chip = (f) => {
    const label = `${view.escapeHtml(base(view, f))}${again.has(f) ? ' <span class="net-again">again</span>' : ''}`;
    return fileChip(view, f, { label, ...(likely.has(f) ? { cls: ' is-likely', hint: ' (likely, from a command)' } : {}) });
  };
  const said = joined([name, failed && `<span class="net-failed">${failed}</span>`, untold && `<span class="net-meta" title="${UNTOLD}">${untold}</span>`, agents && `<span class="net-meta">${agents}</span>`], ' ');
  return {
    hidden,
    html: `<li class="net-part is-${part.kind}${part.failed ? ' has-failed' : ''}" data-part="${k}"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body"><span class="net-part-title">${said}</span>${rows.map(chip).join('')}${hidden ? `<span class="net-meta">and ${view.plural(hidden, 'more file')}</span>` : ''}</div></li>`
  };
}

export function pathHtml(view, p) {
  const { plural } = view;
  const { parts, other, calls, ms, unchecked, cut: missing, cutAt } = p.path;
  if (!parts.length) return NOTHING;
  const { again } = pathReturns(parts);
  const likely = new Set(p.files.filter((f) => f.likely && !f.changed).map((f) => f.file));
  const { rows, hidden } = cut(view, parts, PATH_ROWS);
  const items = rows.map((part, k) => partHtml(view, part, k, { again: again[k], likely }));
  const gap = (k) => (missing && k === cutAt ? `<li class="net-part net-part-gap"><span class="net-meta">${plural(missing, 'part')} in between not shown</span></li>` : '');
  // Said of its end, so only when the end is there
  const notes = hidden ? [] : [p.interrupted && 'You stopped it here.', unchecked && 'No test, build or check is recorded after its last change.'].filter(Boolean);
  return {
    hidden: items.reduce((n, item) => n + item.hidden, hidden),
    html: `<section class="net-path-section">${title('What it did, in order')}
      ${quiet(`${plural(calls, 'tool call')}${ms === null ? '' : ` over ${took(ms)}`}${other ? `, ${num(other)} of them to other tools` : ''}.`)}
      <div class="net-path"><svg class="net-links" aria-hidden="true"></svg><ol class="net-parts">${items.map((item, k) => gap(k) + item.html).join('')}</ol></div>
      ${notes.map((t) => `<p class="net-more">${t}</p>`).join('')}</section>`
  };
}
