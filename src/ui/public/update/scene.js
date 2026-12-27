/** The picture of the update view: one canvas, painted from where each file is at a time (motion.js). */
import { SHEET_H, SHEET_W, fieldOf, filesFor, mix, versionOf } from './layout.js';
import { DONE, REST_BREATH, donePose, driftPose, dropPose, flightPose, part, smooth, soft, waitingBreath, waitingPose } from './motion.js';
import { drawTile, sheetMaker } from './sheets.js';

/** How far back a file that still drifts lies: three steps are enough to look like depth. */
const VEILS = [0.62, 0.46, 0.3];
const veilOf = ({ from }) => VEILS[Math.min(2, Math.floor((from.depth - 0.56) / 0.12))];

function colorsOf(root) {
  const css = getComputedStyle(root);
  const color = (name) => css.getPropertyValue(name).trim();
  return { ground: color('--surface-sunken'), surface: color('--surface'), sheet: color('--surface-raised'), line: color('--line-strong'), ink: color('--ink'), paper: color('--ink-inverse'), quiet: color('--ink-3'), font: css.fontFamily };
}

/** What all painting shares: the canvas in the size of the window, the places in it and the sheets. */
function stage(root, version, from) {
  const canvas = root.querySelector('canvas');
  const n = filesFor(version);
  const at = {
    g: canvas.getContext('2d'),
    n,
    // Files with a number are newer than the version that was here before
    known: Math.min(filesFor(from) ?? n - 1, n - 1),
    // The newest says its whole version when it is a patch: that is what is new
    newest: filesFor(from) === n ? String(version).replace(/^v/, '') : versionOf(n)
  };
  at.measure = () => {
    const width = root.clientWidth;
    const height = root.clientHeight;
    at.ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * at.ratio);
    canvas.height = Math.round(height * at.ratio);
    at.colors = colorsOf(root);
    at.field = fieldOf(n, width, height);
    at.sheets = sheetMaker(at.colors, at.field.scale, at.ratio);
    const { files } = at.field;
    const by = (order) => files.map((_, i) => i).sort((a, b) => order(files[a]) - order(files[b]));
    at.farFirst = by((f) => f.from.depth);
    at.outerFirst = by((f) => -f.away);
  };
  at.measure();
  return at;
}

function clear({ g, ratio, colors, field }) {
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.fillStyle = colors.ground;
  g.fillRect(0, 0, field.width, field.height);
}

function putImage({ g, field }, made, { x, y, turn, scale }, alpha) {
  g.save();
  g.globalAlpha = alpha;
  g.translate(x, y);
  g.rotate(turn);
  g.scale(scale * field.scale, scale * field.scale);
  g.drawImage(made.c, -made.w / 2, -made.h / 2, made.w, made.h);
  g.restore();
}

/** Puts a file on the picture, in a pose of motion.js. */
function put(at, i, pose, { veil = 0, alpha = 1 } = {}) {
  const { sheets, field, n, known, newest } = at;
  // The higher it is, the further away its shadow falls
  if (pose.height > 0.01) {
    const below = { ...pose, y: pose.y + pose.height * 15 * field.scale, scale: pose.scale * (1 + pose.height * 0.12) };
    putImage(at, sheets.shadow(), below, 0.15 * Math.min(1, pose.height * 2) * alpha);
  }
  const label = i === n - 1 ? newest : i >= known ? versionOf(i + 1) : '';
  putImage(at, sheets.sheet({ kind: label ? 0 : field.files[i].row, label, veil }), pose, alpha);
}

/** The open place in the middle. */
function paintOpenPlace({ g, field, colors }, alpha) {
  const { cx, cy, scale } = field;
  const w = SHEET_W * scale;
  const h = SHEET_H * scale;
  g.save();
  g.globalAlpha = alpha;
  g.strokeStyle = colors.ink;
  g.lineWidth = 1.5;
  g.setLineDash([5, 5]);
  g.beginPath();
  g.roundRect(cx - w / 2, cy - h / 2, w, h, 5);
  g.stroke();
  g.restore();
}

/**
 * While it downloads and restarts. `flights` holds for each file that set off, in the order they
 * are put, when, from where and for how long; `waiting` is how strong the wave is that goes
 * through the sorted files.
 */
function paintSorting(at, { now, begun, flights, still, waitingAt, waiting }) {
  const { files, order, far } = at.field;
  const seen = still ? 1 : soft(part(now - begun, 0, 700));
  const left = new Set(still ? [] : order.slice(flights.length));
  clear(at);
  // From the back to the front: what drifts, what is sorted, what is on its way
  for (const i of at.farFirst) if (left.has(i)) put(at, i, driftPose(files[i], now - begun), { veil: veilOf(files[i]), alpha: seen });
  paintOpenPlace(at, seen * waitingBreath(now - waitingAt, waiting));
  const onItsWay = (flight) => now < flight.at + flight.time;
  flights.forEach((flight, k) => onItsWay(flight) || put(at, order[k], waitingPose(files[order[k]], far, now - waitingAt, waiting)));
  flights.forEach((flight, k) => {
    if (!onItsWay(flight)) return;
    const t = part(now, flight.at, flight.at + flight.time);
    const pose = flightPose(files[order[k]], flight.start, t);
    put(at, order[k], pose, { veil: veilOf(files[order[k]]) });
    // It comes out of the haze as it sets off
    put(at, order[k], { ...pose, height: 0 }, { alpha: part(t, 0, 0.3) });
  });
}

/** The new file on its way to the mark's tile, and the tile on its way to the window. */
function paintTile(at, t) {
  const { g } = at;
  const { cx, cy, scale, width, height } = at.field;
  const round = smooth(part(t, ...DONE.mark));
  const open = smooth(part(t, ...DONE.open));
  const size = Math.min(112, height * 0.2);
  const w = mix(mix(SHEET_W * scale, size, round), width, open);
  const h = mix(mix(SHEET_H * scale, size, round), height, open);
  const radius = mix(mix(4 * scale, size * 0.22, round), 0, open);
  g.save();
  g.translate(cx, mix(cy, height / 2, open));
  g.globalAlpha = 0.26 * round;
  at.sheets.tileShadow(g, w, h, mix(0.5, 1.5, open));
  g.globalAlpha = 1;
  drawTile(g, { w, h, radius, round, open, scale: scale * mix(1, 1.25, round), label: at.newest, size }, at.colors);
  // Then the app shows, which is behind the canvas
  const shown = part(open, 0.42, 0.85);
  if (shown) {
    g.globalCompositeOperation = 'destination-out';
    g.globalAlpha = shown;
    g.fillRect(-w / 2, -h / 2, w, h);
  }
  g.restore();
}

/** The first start of the new version, `t` milliseconds in. At 0 it is what the old one ended with. */
function paintDone(at, t) {
  clear(at);
  if (t < DONE.drop[1]) paintOpenPlace(at, REST_BREATH * (1 - part(t, DONE.landed - 160, DONE.drop[1])));
  if (t < DONE.gather[1]) for (const i of at.outerFirst) if (i < at.n - 1) put(at, i, donePose(at.field.files[i], at.field, t));
  if (t < DONE.mark[0]) {
    if (t > DONE.drop[0]) put(at, at.n - 1, dropPose(at.field, t));
  } else paintTile(at, t);
}

export function scene(root, version, from) {
  const at = stage(root, version, from);
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  let paint = () => {};
  let frame = 0;
  const loop = (now) => {
    frame = requestAnimationFrame(loop);
    paint(now);
  };
  const again = () => {
    at.measure();
    paint(performance.now(), true);
  };
  window.addEventListener('resize', again);
  dark.addEventListener('change', again);
  return {
    n: at.n,
    field: () => at.field,
    /** Paints at once, so nothing shows before it, and then in every frame. None come while the window is hidden. */
    run(how) {
      paint = how;
      loop(performance.now());
    },
    paintSorting: (state) => paintSorting(at, state),
    paintDone: (t) => paintDone(at, t),
    stop() {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', again);
      dark.removeEventListener('change', again);
    }
  };
}
