/** The curves between the rows, from where the rows are now. */
import { pathReturns } from './model.js';
import { drawRiver } from './river.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const curve = (a, b) => {
  const mid = (a.x + b.x) / 2;
  return `M${a.x} ${a.y}C${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`;
};
const arc = (x, y1, y2, reach) => `M${x} ${y1}C${x - reach} ${y1} ${x - reach} ${y2} ${x} ${y2}`;

/** The empty picture behind a part of the page, or null while that is not to be seen. */
class Picture {
  static of(box) {
    return box && box.offsetParent !== null ? new Picture(box) : null;
  }

  constructor(box) {
    this.at = box.getBoundingClientRect();
    this.svg = box.querySelector(':scope > .net-links');
    this.svg.setAttribute('viewBox', `0 0 ${this.at.width} ${this.at.height}`);
    this.svg.replaceChildren();
  }

  /** The middle of a row's left or right side. */
  side(el, isRight) {
    const r = el.getBoundingClientRect();
    return { x: (isRight ? r.right : r.left) - this.at.left, y: r.top + r.height / 2 - this.at.top };
  }

  add(d, cls, data = {}) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', `net-link ${cls}`);
    for (const [k, v] of Object.entries(data)) path.dataset[k] = v;
    this.svg.append(path);
  }
}

/** From a part of the path that changed a file again, back to the part that changed it before. */
function drawPath({ root, net, focus }) {
  const box = root.querySelector('.net-path');
  const picture = Picture.of(box);
  if (!picture) return;
  const dots = new Map([...box.querySelectorAll('[data-part]')].map((el) => [Number(el.dataset.part), picture.side(el.querySelector('.net-dot'), false)]));
  for (const { from, to } of pathReturns(net.prompts[focus.index].path.parts).back) {
    const [a, b] = [dots.get(to), dots.get(from)];
    if (a && b) picture.add(arc(a.x - 3, a.y, b.y, Math.min(40, 14 + Math.abs(a.y - b.y) / 12)), 'is-back');
  }
}

const kindOf = (l) => (l.changed ? (l.likely ? 'is-changed is-likely' : 'is-changed') : l.likely ? 'is-likely' : 'is-read');

/** Prompts and the files they share, and the prompts that came back to a file. */
function drawOverview({ net }, stage, picture) {
  const rows = (kind) => new Map([...stage.querySelectorAll(`[data-${kind}]`)].map((el) => [Number(el.dataset[kind]), el]));
  const [prompts, files] = [rows('prompt'), rows('file')];
  for (const { from, to, changed } of net.steps) {
    if (!changed.length || !prompts.has(from) || !prompts.has(to)) continue;
    const [a, b] = [to, from].map((p) => picture.side(prompts.get(p), false));
    const isOther = net.prompts[to].app !== net.prompts[from].app;
    picture.add(arc(a.x, a.y, b.y, Math.min(44, 14 + Math.abs(b.y - a.y) / 9)), `is-back${isOther ? ' is-other' : ''}`, { p: to, q: from });
  }
  const links = [...prompts.keys()].flatMap((p) => net.prompts[p].files.filter((l) => files.has(l.file)).map((l) => ({ p, l })));
  // Changes on top of looks
  for (const { p, l } of [...links.filter((x) => !x.l.changed), ...links.filter((x) => x.l.changed)]) {
    picture.add(curve(picture.side(prompts.get(p), true), picture.side(files.get(l.file), false)), kindOf(l), { p, f: l.file });
  }
}

/** One prompt in the middle, between what it looked at and what it changed. */
function drawFocus(stage, picture) {
  const cell = stage.querySelector('.net-cell');
  const [left, , right] = stage.querySelectorAll('.net-column');
  // Stacked in a narrow window: the columns say it without curves
  if (left.getBoundingClientRect().right > cell.getBoundingClientRect().left) return;
  for (const el of left.querySelectorAll('.net-row')) picture.add(curve(picture.side(el, true), picture.side(cell, false)), el.classList.contains('is-likely') ? 'is-likely' : 'is-read');
  for (const el of right.querySelectorAll('.net-row')) picture.add(curve(picture.side(cell, true), picture.side(el, false)), 'is-changed');
}

export function drawLinks(view) {
  drawRiver(view);
  if (view.focus?.kind === 'prompt') drawPath(view);
  const stage = view.root.querySelector('.net-stage');
  const picture = Picture.of(stage);
  if (!picture) return;
  if (stage.dataset.stage === 'overview') drawOverview(view, stage, picture);
  else drawFocus(stage, picture);
}

/** Lights what a row is linked to, and dims the rest; null lights nothing. */
export function light({ root }, row) {
  const stage = root.querySelector('.net-overview');
  if (!stage) return;
  stage.classList.toggle('is-lit', Boolean(row));
  const rows = new Set([row]);
  const isLinked = ({ p, q, f }) => row !== null && (row.dataset.prompt === undefined ? f === row.dataset.file : p === row.dataset.prompt || q === row.dataset.prompt);
  for (const path of stage.querySelectorAll('.net-link')) {
    const { p, q, f } = path.dataset;
    const on = isLinked(path.dataset);
    path.classList.toggle('is-on', on);
    if (!on) continue;
    for (const v of [p, q]) if (v !== undefined) rows.add(stage.querySelector(`[data-prompt="${v}"]`));
    if (f !== undefined) rows.add(stage.querySelector(`[data-file="${f}"]`));
  }
  for (const el of stage.querySelectorAll('.net-row')) el.classList.toggle('is-on', rows.has(el));
}
