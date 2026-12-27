/** What the update view is drawn with: sheets of paper in ink, and the app's mark they become. */
import { SHEET_H, SHEET_W, mix } from './layout.js';
import { part, smooth, soft } from './motion.js';

const PAD = 14;
const X = SHEET_W / 2;
const Y = SHEET_H / 2;
const FOLD = 12;
/** How far the tile's shadow reaches. */
const SHADOW_PAD = 40;

/** What is on a sheet, by its row: files of one kind end up in one row. */
const KINDS = [
  // Text
  (g) => { g.fillRect(-14, -12, 15, 4); for (const [i, w] of [28, 24, 28, 16].entries()) g.fillRect(-14, -3 + i * 7, w, 2.5); },
  // Code
  (g) => { for (const [i, [x, w]] of [[0, 14], [6, 18], [6, 12], [12, 14], [0, 10]].entries()) g.fillRect(-14 + x, -12 + i * 7, w, 3); },
  // A picture
  (g) => { g.beginPath(); g.arc(-7, -5, 3.6, 0, 7); g.fill(); g.beginPath(); g.moveTo(-15, 17); g.lineTo(-5, 5); g.lineTo(0, 10); g.lineTo(6, 1); g.lineTo(15, 17); g.fill(); },
  // A conversation
  (g) => { for (const [x, y, w] of [[-14, -12, 19], [-4, -1, 18], [-14, 10, 14]]) { g.beginPath(); g.roundRect(x, y, w, 8, 4); g.fill(); } },
  // Data
  (g) => { for (let r = 0; r < 4; r += 1) for (let c = 0; c < 3; c += 1) g.fillRect(-14 + c * 10, -12 + r * 7.5, 8, 5); }
];

/** A sheet, or on the way to the mark's tile: `round` 0 has the folded corner, 1 has four round ones. */
function outline(g, x, y, r, fold, round) {
  // The corner's two handles go from the straight fold to an arc
  const straight = fold / 3;
  const curve = mix(straight, fold * 0.5523, round);
  const bend = mix(straight, 0, round);
  g.beginPath();
  g.moveTo(-x + r, -y);
  g.lineTo(x - fold, -y);
  g.bezierCurveTo(x - fold + curve, -y + bend, x - bend, -y + fold - curve, x, -y + fold);
  g.lineTo(x, y - r);
  g.arcTo(x, y, x - r, y, r);
  g.lineTo(-x + r, y);
  g.arcTo(-x, y, -x, y - r, r);
  g.lineTo(-x, -y + r);
  g.arcTo(-x, -y, -x + r, -y, r);
  g.closePath();
}

function foldedCorner(g, x, y, fold) {
  g.beginPath();
  g.moveTo(x - fold, -y);
  g.lineTo(x - fold, -y + fold);
  g.lineTo(x, -y + fold);
  g.closePath();
  g.fill();
}

function writeLabel(g, label, font) {
  g.font = `600 ${label.length > 5 ? 11 : 14}px ${font}`;
  g.textAlign = 'center';
  g.fillText(label, 0, 9);
}

function drawSheet(g, { kind, label }, colors, blur) {
  const isNew = Boolean(label);
  g.shadowColor = 'rgba(0, 0, 0, 0.16)';
  g.shadowBlur = 7 * blur;
  g.shadowOffsetY = 2 * blur;
  g.fillStyle = isNew ? colors.ink : colors.sheet;
  outline(g, X, Y, 4, FOLD, 0);
  g.fill();
  g.shadowColor = 'transparent';
  if (!isNew) {
    g.strokeStyle = colors.line;
    g.lineWidth = 1;
    g.stroke();
  }
  g.fillStyle = isNew ? colors.quiet : colors.line;
  foldedCorner(g, X, Y, FOLD);
  g.fillStyle = isNew ? colors.paper : colors.quiet;
  g.globalAlpha = isNew ? 1 : 0.5;
  if (isNew) writeLabel(g, label, colors.font);
  else KINDS[kind % KINDS.length](g);
}

/**
 * The sheets, each drawn once and then only moved: a shadow for every file in every frame is slow.
 * `veil` is how much a sheet that lies far back takes the color of the ground (never see-through,
 * so what lies behind another one does not show in it).
 */
export function sheetMaker(colors, scale, ratio) {
  const made = new Map();
  const res = Math.min(4, Math.max(1, scale * ratio * 1.3));
  const w = SHEET_W + PAD * 2;
  const h = SHEET_H + PAD * 2;
  const canvas = (draw) => {
    const c = document.createElement('canvas');
    c.width = Math.ceil(w * res);
    c.height = Math.ceil(h * res);
    const g = c.getContext('2d');
    g.scale(res, res);
    g.translate(w / 2, h / 2);
    draw(g);
    return { c, w, h };
  };
  const once = (key, draw) => made.get(key) || made.set(key, canvas(draw)).get(key);
  return {
    sheet: ({ kind = 0, label = '', veil = 0 }) =>
      once(`${kind} ${label} ${veil}`, (g) => {
        drawSheet(g, { kind, label }, colors, res);
        if (!veil) return;
        g.globalCompositeOperation = 'source-atop';
        g.globalAlpha = veil;
        g.fillStyle = colors.ground;
        g.fillRect(-w / 2, -h / 2, w, h);
      }),
    /** What a sheet in the air throws on the others. */
    shadow: () =>
      once('shadow', (g) => {
        onlyShadow(g, 10 * res, w * res * 2);
        g.fillRect(-X - w * 2, -Y, SHEET_W, SHEET_H);
      }),
    tileShadow: tileShadowMaker()
  };
}

/** What is drawn `aside` to the left leaves its shadow only (the window on a Mac knows no blur filter). */
function onlyShadow(g, blur, aside) {
  g.shadowColor = '#000';
  g.shadowBlur = blur;
  g.shadowOffsetX = aside;
}

/**
 * The shadow of the tile and of the window it opens to: drawn once, its corners put at the
 * corners and its edges stretched between them. Blurring one the size of the window is slow.
 */
function tileShadowMaker() {
  const half = 80;
  const c = document.createElement('canvas');
  c.width = half * 2;
  c.height = half * 2;
  const s = c.getContext('2d');
  onlyShadow(s, 28, half * 4);
  s.beginPath();
  s.roundRect(SHADOW_PAD - half * 4, SHADOW_PAD, (half - SHADOW_PAD) * 2, (half - SHADOW_PAD) * 2, 14);
  s.fill();
  return (g, w, h, k) => {
    const x = w / 2 + SHADOW_PAD * k;
    const y = h / 2 + SHADOW_PAD * k;
    const corner = Math.min(half * k, x, y);
    const across = [[0, half, -x, corner], [half - 1, 2, corner - x, (x - corner) * 2], [half, half, x - corner, corner]];
    const down = [[0, half, -y, corner], [half - 1, 2, corner - y, (y - corner) * 2], [half, half, y - corner, corner]];
    for (const [sx, sw, dx, dw] of across) for (const [sy, sh, dy, dh] of down) if (dw > 0 && dh > 0) g.drawImage(c, sx, sy, sw, sh, dx, dy + 8 * k, dw, dh);
  };
}

/** The app's mark on its tile, `size` wide around 0, 0. It builds itself with `k` from 0 to 1: a point, the lines, the other two. */
function drawMark(g, size, k, { ink, paper }) {
  g.save();
  g.scale(size / 64, size / 64);
  g.translate(-32, -32);
  const line = smooth(part(k, 0.2, 0.75));
  const dot = (x, y, r, from, fill, stroke, width) => {
    const grown = smooth(part(k, from, from + 0.4));
    if (!grown) return;
    g.beginPath();
    g.arc(x, y, r * grown, 0, 7);
    g.fillStyle = fill;
    g.fill();
    if (!stroke) return;
    g.strokeStyle = stroke;
    g.lineWidth = width * grown;
    g.stroke();
  };
  if (line) {
    g.strokeStyle = paper;
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(mix(20.5, 33.5, line), mix(42.5, 19, line));
    g.lineTo(20.5, 42.5);
    g.lineTo(mix(20.5, 46.5, line), mix(42.5, 38.5, line));
    g.stroke();
  }
  dot(33.5, 19, 8.125, 0.6, '#0ca30c', ink, 1.75);
  dot(46.5, 38.5, 5, 0.5, ink, paper, 4);
  dot(20.5, 42.5, 8.75, 0, paper);
  g.restore();
}

/** The new file as it becomes the mark's tile (`round`), and the tile as it becomes the window (`open`). */
export function drawTile(g, { w, h, radius, round, open, scale, label, size }, colors) {
  const fold = mix(FOLD * scale, radius, round);
  outline(g, w / 2, h / 2, radius, fold, round);
  g.fillStyle = colors.ink;
  g.fill();
  const written = 1 - part(round, 0, 0.45);
  if (written) {
    g.globalAlpha = written;
    g.fillStyle = colors.quiet;
    foldedCorner(g, w / 2, h / 2, fold);
    g.fillStyle = colors.paper;
    g.save();
    g.scale(scale, scale);
    writeLabel(g, label, colors.font);
    g.restore();
  }
  g.globalAlpha = 1;
  drawMark(g, size * (1 + open), part(round, 0.35, 1), colors);
  // The window it becomes opens inside it, from the middle to its edge
  const inside = soft(part(open, 0, 0.2));
  if (!inside) return;
  g.beginPath();
  g.roundRect((-w / 2) * inside, (-h / 2) * inside, w * inside, h * inside, radius);
  g.fillStyle = colors.surface;
  g.fill();
}
