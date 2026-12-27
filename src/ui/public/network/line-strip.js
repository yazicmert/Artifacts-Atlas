/** The file from its first line to its last, by the prompt that changed each line last. */
import { atOnceText, linesSummary, unplacedText } from './notes.js';
import { appInk } from './river.js';
import { appName, promptRow, quiet, title } from './rows.js';
import { capital, day, rangeText } from './words.js';

/** One app: the later the change, the darker. Several: each in its color. */
function inkOf(net, order, several) {
  if (several) return (prompt) => appInk(net.prompts[prompt].app);
  const depth = (prompt) => (order.length < 2 ? 70 : Math.round(28 + (57 * order.indexOf(prompt)) / (order.length - 1)));
  return (prompt) => `color-mix(in srgb, var(--ink) ${depth(prompt)}%, var(--surface))`;
}

/** The runs of lines as parts of the strip; where the end is not recorded, a last part without one. */
function stripParts({ runs, length }, total, ink) {
  let at = 0;
  const parts = runs.map((r) => {
    const place = `left:${(at / total) * 100}%;width:${(r.n / total) * 100}%`;
    at += r.n;
    return r.prompt === null ? `<i class="is-unknown" style="${place}"></i>` : `<i data-line-of="${r.prompt}" style="${place};background:${ink(r.prompt)}"></i>`;
  });
  return parts.join('') + (length === null ? `<i class="is-unknown" style="left:${(at / total) * 100}%;right:0"></i>` : '');
}

function keysHtml(view, { lines, apps }, { order, several, ink }) {
  const key = (style, text) => `<span><i class="net-line-key" style="background:${style}"></i>${text}</span>`;
  const colors = several
    ? apps.filter((a) => order.some((p) => view.net.prompts[p].app === a)).map((a) => key(appInk(a), appName(view, a))).join('')
    : order.length > 1 ? key(`linear-gradient(90deg, ${ink(order[0])}, ${ink(order.at(-1))})`, 'Earlier to later') : '';
  return `<div class="net-legend">${colors}${lines.known === lines.length ? '' : '<span><i class="net-line-key is-unknown"></i>Older, or not recorded</span>'}</div>`;
}

export function linesHtml(view, i) {
  const { net, plural, escapeHtml } = view;
  const file = net.files[i];
  const { lines } = file;
  // One after the other they are told apart by when; line by line only where the records say where
  const notes = [atOnceText(net, i), unplacedText(net, i)].filter(Boolean).map((t) => `<p class="insight-quiet net-at-once">${escapeHtml(t)}</p>`).join('');
  if (!lines) return notes;
  const order = [...new Set(lines.runs.map((r) => r.prompt))].filter((p) => p !== null).sort((a, b) => a - b);
  const several = new Set(order.map((p) => net.prompts[p].app)).size > 1;
  const ink = inkOf(net, order, several);
  const total = lines.length ?? lines.runs.reduce((n, r) => n + r.n, 0) * 1.08;
  const label = `The file from its first line to its last. ${plural(order.length, 'prompt')} changed the lines that are known; each says which below.`;
  return `<section class="net-lines">${title('Who changed which lines last')}
    <p class="net-lines-sum">${escapeHtml(linesSummary(lines, day(lines.at)))}</p>${notes}
    <div class="net-line-strip${lines.length === null ? ' is-open' : ''}" data-lines="${i}" data-total="${total}" role="img" aria-label="${escapeHtml(label)}">${stripParts(lines, total, ink)}</div>
    ${keysHtml(view, file, { order, several, ink })}
    <div class="net-line-said">${quiet('Choose a part to see its prompt.')}</div></section>`;
}

/** The part of the file under the pointer: its lines, its prompt, and where else that one is. */
export function sayLine(view, strip, x) {
  const { runs } = view.net.files[Number(strip.dataset.lines)].lines;
  const total = Number(strip.dataset.total);
  const box = strip.getBoundingClientRect();
  const line = Math.min(total - 1, Math.max(0, ((x - box.left) / box.width) * total));
  let end = 0;
  const run = runs.find((r) => (end += r.n) > line) || null;
  const place = strip.closest('.net-lines').querySelector('.net-line-said');
  const key = run ? `${end}|${run.prompt}` : 'end';
  if (place.dataset.at === key) return;
  place.dataset.at = key;
  place.innerHTML = run ? runHtml(view, run, end) : quiet('What comes after this is not recorded.');
  lightLines(view, run ? run.prompt : null);
}

function runHtml(view, { n, prompt }, end) {
  const where = rangeText([[end - n + 1, end]]);
  return prompt === null ? quiet(`${capital(where)}: older, or changed by something that is not recorded.`) : promptRow(view, prompt, { note: where });
}

/** Lights the lines of one prompt; null lights none. */
export function lightLines({ root }, prompt) {
  for (const strip of root.querySelectorAll('.net-line-strip')) {
    const parts = [...strip.querySelectorAll('[data-line-of]')];
    const isOwn = (el) => el.dataset.lineOf === String(prompt);
    strip.classList.toggle('is-lit', parts.some(isOwn));
    for (const el of parts) el.classList.toggle('is-on', isOwn(el));
  }
}
