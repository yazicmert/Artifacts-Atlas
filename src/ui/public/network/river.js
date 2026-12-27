/** The river of a story: each app in a lane of its own, and a band where files passed to another. */

/** Lanes with a color of their own; the icon and the name say which app it is. */
const LANE_COLORS = 6;
/** A crossing begins this far above the stretch it leads to. */
const TURN = 76;

/** By the app, not by its place in this story: the same color wherever it is. */
export const appInk = (k) => (k < LANE_COLORS ? `var(--series-${k + 1})` : 'var(--ink-3)');

/** Apps one after the other, as marks in their colors. */
export const markTrain = ({ net, appMark }, apps, before = '') =>
  `<span class="net-turn-marks" aria-hidden="true">${before}${apps.map((a) => `<span style="--lane-ink:${appInk(a)}">${appMark(net.apps[a])}</span>`).join('')}</span>`;

/** One stretch on the river: the app's mark in its lane, and what it did beside it. */
const sceneHtml = ({ net, appMark }, lanes, { app, key, body, hollow }) =>
  `<li class="net-scene" data-scene="${key}" data-app="${app}" style="--lane:${lanes.indexOf(app)};--lane-ink:${appInk(app)}"><span class="net-node${hollow ? ' is-hollow' : ''}">${appMark(net.apps[app])}</span><div class="net-scene-body">${body}</div></li>`;

/**
 * @param {number[]} apps the app of every stretch of the story; the lanes stand in the order they come in
 * @param {object[]} scenes those that are drawn: { app, key, body, hollow }; hollow where nothing was changed
 * @param {boolean} isCut whether earlier ones are left out above
 */
export function riverHtml(view, apps, scenes, isCut = false) {
  const lanes = [...new Set(apps)];
  return `<div class="net-river${isCut ? ' is-cut' : ''}" style="--lanes:${lanes.length}"><svg class="net-links" aria-hidden="true"></svg><ol>${scenes.map((s) => sceneHtml(view, lanes, s)).join('')}</ol></div>`;
}

const gradient = (id, from, to, stops) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${from}" y2="${to}">${stops}</linearGradient>`;

/**
 * From the stretch that had a file to the one that took it over. Straight from the stretch before
 * it, the band runs all the way down: that is the thread to follow. From further up only the
 * crossing is drawn: it grows out of the other app's lane.
 */
function bandHtml({ from, to, app, files }, nodes, laneX, id) {
  const b = nodes.get(to);
  const a = nodes.get(from) || { x: laneX.get(app) ?? b.x, y: b.y - TURN };
  const isNext = from === to - 1;
  const turn = Math.max(a.y, b.y - TURN);
  const mid = (turn + b.y) / 2;
  const grow = isNext ? '' : `<stop offset="0" style="stop-color:${appInk(app)};stop-opacity:0.3"/>`;
  const stops = `${grow}<stop offset="0.15" style="stop-color:${appInk(app)}"/><stop offset="0.85" style="stop-color:${appInk(b.app)}"/>`;
  const way = `M${a.x} ${isNext ? a.y : turn}V${turn}C${a.x} ${mid} ${b.x} ${mid} ${b.x} ${b.y}`;
  return { turn, html: `${gradient(id, turn, b.y, stops)}<path class="net-band" stroke="url(#${id})" stroke-width="${Math.min(12, 3 + (files - 1) * 1.5)}" d="${way}"/>` };
}

/** The bands of what is drawn: in one file's story from each chapter to the next, else by the files each stretch took over. */
function bandsOf({ focus, story }, nodes) {
  const keys = [...nodes.keys()];
  if (focus) return keys.slice(1).map((k) => ({ from: k - 1, to: k, app: nodes.get(k - 1)?.app, files: 1 }));
  return keys.flatMap((k) => story.scenes[k].took.map((t) => ({ from: t.scene, to: k, app: t.app, files: t.files.length })));
}

/** The lanes and bands, from where the marks are now. The more files passed, the wider. */
export function drawRiver(view) {
  const box = view.root.querySelector('.net-river');
  if (!box || box.offsetParent === null) return;
  const svg = box.querySelector('.net-links');
  const at = box.getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${at.width} ${at.height}`);
  const nodes = new Map([...box.querySelectorAll('.net-scene')].map((el) => {
    const r = el.querySelector('.net-node').getBoundingClientRect();
    return [Number(el.dataset.scene), { app: Number(el.dataset.app), x: r.left + r.width / 2 - at.left, y: r.top + r.height / 2 - at.top }];
  }));
  const laneX = new Map([...nodes.values()].map((n) => [n.app, n.x]));
  const reach = new Map([...laneX.keys()].map((app) => [app, [...nodes.values()].filter((n) => n.app === app).map((n) => n.y)]));
  const bands = bandsOf(view, nodes).map((link, k) => {
    const band = bandHtml(link, nodes, laneX, `net-band-${k}`);
    // A crossing leaves its app's lane, so the lane reaches it
    reach.get(link.app)?.push(band.turn);
    return band.html;
  });
  const lanes = [...laneX].map(([app, x]) => `<path class="net-lane" style="stroke:${appInk(app)}" d="M${x} ${Math.min(...reach.get(app))}V${Math.max(...reach.get(app))}"/>`);
  svg.innerHTML = [...lanes, ...bands].join('');
}
