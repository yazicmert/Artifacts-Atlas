/**
 * What shows while Artifact Atlas updates itself: files lie scattered over the window and sort
 * themselves, as far as the download really is. There is one for every version, so 0.61 has 61
 * and 1.00 has 100. One place in the middle stays open while the app restarts; the new copy
 * starts with the same picture, puts its own file there, and all of them become the app's mark,
 * which opens as the window.
 *
 * It only shows what the update does and never holds it up. Marks in ink, no color: color is
 * kept for cleanup risk. The green dot belongs to the mark.
 */

/** 0.43.1 → 43, 1.0.0 → 100, 1.2.0 → 102. A patch adds no file. Null when it is no version. */
export function filesFor(version) {
  const m = /^v?(\d+)\.(\d+)(?:\.\d+)?/.exec(String(version || ''));
  if (!m) return null;
  return Math.min(600, Math.max(1, Number(m[1]) * 100 + Number(m[2])));
}

/** The number a file stands for, as people read it: 58 → 0.58, 102 → 1.2. */
export const versionOf = (n) => `${Math.floor(n / 100)}.${n % 100}`;

/** Always the same spread for the same place, so the new version starts with the same picture. */
const noise = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * Where `n` files lie when they are sorted, in the order of their versions: `x` and `y` from the
 * middle in steps of a place, and the size of a step in a field of this size. Rows hold an odd
 * number, the longer ones in the middle, so one place is the middle; the newest file gets it and
 * the ones before it lie around it.
 */
export function fileLayout(n, width, height) {
  const full = n % 2 ? n : n + 1;
  let best = null;
  for (let rows = 1; rows <= full; rows += 2) {
    let base = Math.floor(full / rows);
    if (base % 2 === 0) base -= 1;
    const longer = (full - base * rows) / 2;
    const middle = (rows - 1) / 2;
    const counts = Array.from({ length: rows }, () => base);
    if (longer % 2) counts[middle] += 2;
    // Without the middle row, the pairs start beside it
    for (let i = 1; i <= Math.floor(longer / 2); i += 1) for (const r of [middle - i, middle + i]) counts[r] += 2;
    const step = Math.min(84, width / Math.max(...counts), height / rows / 1.22);
    if (!best || step > best.step) best = { step, counts, middle };
  }
  const places = best.counts.flatMap((count, r) => Array.from({ length: count }, (_, c) => ({ row: r, x: c - (count - 1) / 2, y: (r - best.middle) * 1.22 })));
  // An even number leaves one place free at the end of the last row
  if (full !== n) places.pop();
  const far = Math.max(1, ...places.map((p) => Math.hypot(p.x, p.y)));
  const near = places.map((p, i) => ({ p, d: Math.hypot(p.x, p.y) / far, i })).sort((a, b) => a.d - b.d || a.i - b.i);
  // The newest nine keep their order around the middle; the others come from everywhere, rather from outside
  const newest = near.slice(0, 9).reverse();
  const others = near.slice(9).sort((a, b) => b.d + noise(b.i) * 0.9 - (a.d + noise(a.i) * 0.9));
  return { step: best.step, files: [...others, ...newest].map((o) => o.p) };
}

/** How many files are sorted at this point of the update. The last one is put by the new version. */
export function filesSorted(n, { phase, received = 0, total = 0 } = {}) {
  if (phase === 'verifying' || phase === 'restarting') return n - 1;
  if (phase !== 'downloading' || !(total > 0)) return 0;
  return Math.floor((n - 1) * Math.min(1, Math.max(0, received / total)));
}

/** What is happening, in words. */
export function updateStatus({ phase, received = 0, total = 0 } = {}) {
  if (phase === 'verifying') return 'Checking the download…';
  if (phase === 'restarting') return 'Restarting…';
  return total > 0 ? `Downloading… ${Math.floor(Math.min(1, received / total) * 100)}%` : 'Downloading…';
}

/** What it says once the new version runs. */
export const updateDone = (from) => (filesFor(from) ? `Updated from ${from}` : 'Updated');

const stillPlease = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const part = (t, from, to) => Math.min(1, Math.max(0, (t - from) / (to - from)));
const mix = (a, b, k) => a + (b - a) * k;
const smooth = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const soft = (x) => 1 - (1 - x) ** 3;
/** Goes a little too far and comes back. */
const settle = (x) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2;

const FLIGHT = 950;
// The new version's part, in milliseconds from its start
const DROP = [180, 720];
const GATHER = [1550, 2250];
const MARK = [2050, 2350];
const OPEN = [2380, 3050];

const SHEET_W = 44;
const SHEET_H = 56;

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

function sheetShape(g) {
  const x = SHEET_W / 2;
  const y = SHEET_H / 2;
  g.beginPath();
  g.moveTo(-x + 4, -y);
  g.lineTo(x - 12, -y);
  g.lineTo(x, -y + 12);
  g.lineTo(x, y - 4);
  g.arcTo(x, y, x - 4, y, 4);
  g.lineTo(-x + 4, y);
  g.arcTo(-x, y, -x, y - 4, 4);
  g.lineTo(-x, -y + 4);
  g.arcTo(-x, -y, -x + 4, -y, 4);
  g.closePath();
}

/** The app's mark on its tile, `size` wide around 0, 0. */
function drawMark(g, size, ink, paper) {
  g.scale(size / 64, size / 64);
  g.translate(-32, -32);
  const dot = (x, y, r, fill, line, width) => {
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fillStyle = fill;
    g.fill();
    if (!line) return;
    g.strokeStyle = line;
    g.lineWidth = width;
    g.stroke();
  };
  g.strokeStyle = paper;
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(33.5, 19);
  g.lineTo(20.5, 42.5);
  g.lineTo(46.5, 38.5);
  g.stroke();
  dot(33.5, 19, 8.125, '#0ca30c', ink, 1.75);
  dot(46.5, 38.5, 5, ink, paper, 4);
  dot(20.5, 42.5, 8.75, paper);
}

/** The picture itself: one canvas, painted from the time each file started. */
function scene(root, version, from) {
  const canvas = root.querySelector('canvas');
  const g = canvas.getContext('2d');
  const n = filesFor(version);
  // Newer than the version that was here before
  const known = Math.min(filesFor(from) ?? n - 1, n - 1);
  const still = stillPlease();
  const starts = Array(n).fill(null);
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  let size;
  let colors;
  let sprites;

  function measure() {
    const css = getComputedStyle(root);
    const color = (name) => css.getPropertyValue(name).trim();
    colors = { ground: color('--surface-sunken'), sheet: color('--surface-raised'), line: color('--line-strong'), ink: color('--ink'), paper: color('--ink-inverse'), quiet: color('--ink-3') };
    const width = root.clientWidth;
    const height = root.clientHeight;
    const foot = root.querySelector('.update-foot').offsetHeight;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const top = 40;
    const fieldH = Math.max(80, height - foot - top - 24);
    const layout = fileLayout(n, Math.min(width - 48, fieldH * 2), fieldH);
    const scale = (layout.step * 0.68) / SHEET_W;
    size = { width, height, ratio, scale, cx: width / 2, cy: top + fieldH / 2 + 4 };
    size.files = layout.files.map((p, i) => {
      // An even spread over the whole window, never in rows
      const a = (0.5 + (i + 1) * 0.7548776662) % 1;
      const b = (0.5 + (i + 1) * 0.5698402909) % 1;
      return {
        x: size.cx + p.x * layout.step,
        y: size.cy + p.y * layout.step,
        kind: p.row % KINDS.length,
        fromX: mix(-0.02, 1.02, a) * width + (noise(i) - 0.5) * 50,
        fromY: mix(0.03, 0.97, b) * (height - foot),
        turn: (noise(i + 900) - 0.5) * 2.3,
        depth: 0.62 + noise(i + 400) * 0.6,
        drift: noise(i + 77) * 6.28
      };
    });
    sprites = new Map();
  }

  /** A sheet is drawn once and then only moved: a shadow for every file in every frame is slow. */
  function sprite(kind, isNew, label) {
    const key = `${kind}${isNew}${label}`;
    if (sprites.has(key)) return sprites.get(key);
    const pad = 14;
    const res = Math.min(4, Math.max(1, size.scale * size.ratio * 1.3));
    const c = document.createElement('canvas');
    c.width = Math.ceil((SHEET_W + pad * 2) * res);
    c.height = Math.ceil((SHEET_H + pad * 2) * res);
    const s = c.getContext('2d');
    s.scale(res, res);
    s.translate(SHEET_W / 2 + pad, SHEET_H / 2 + pad);
    s.shadowColor = 'rgba(0, 0, 0, 0.16)';
    s.shadowBlur = 7 * res;
    s.shadowOffsetY = 2 * res;
    s.fillStyle = isNew ? colors.ink : colors.sheet;
    sheetShape(s);
    s.fill();
    s.shadowColor = 'transparent';
    if (!isNew) {
      s.strokeStyle = colors.line;
      s.lineWidth = 1;
      s.stroke();
    }
    s.beginPath();
    s.moveTo(SHEET_W / 2 - 12, -SHEET_H / 2);
    s.lineTo(SHEET_W / 2 - 12, -SHEET_H / 2 + 12);
    s.lineTo(SHEET_W / 2, -SHEET_H / 2 + 12);
    s.closePath();
    s.fillStyle = isNew ? colors.quiet : colors.line;
    s.fill();
    s.fillStyle = isNew ? colors.paper : colors.quiet;
    s.globalAlpha = isNew ? 1 : 0.5;
    if (label) {
      s.font = `600 ${label.length > 5 ? 11 : 14}px ${getComputedStyle(root).fontFamily}`;
      s.textAlign = 'center';
      s.fillText(label, 0, 9);
    } else KINDS[kind](s);
    const made = { c, w: SHEET_W + pad * 2, h: SHEET_H + pad * 2 };
    sprites.set(key, made);
    return made;
  }

  function put(i, x, y, turn, scale, alpha) {
    if (alpha <= 0) return;
    const isNew = i >= known;
    // The newest says its whole version when it is a patch: that is what is new
    const own = i === n - 1 && filesFor(from) === n ? String(version).replace(/^v/, '') : versionOf(i + 1);
    const s = sprite(isNew ? 0 : size.files[i].kind, isNew, isNew ? own : '');
    g.save();
    g.globalAlpha = alpha;
    g.translate(x, y);
    g.rotate(turn);
    g.scale(scale, scale);
    g.drawImage(s.c, -s.w / 2, -s.h / 2, s.w, s.h);
    g.restore();
  }

  function clear() {
    g.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.fillStyle = colors.ground;
    g.fillRect(0, 0, size.width, size.height);
  }

  /** The open place in the middle; it breathes while nothing else moves. */
  function openPlace(alpha) {
    const w = SHEET_W * size.scale;
    const h = SHEET_H * size.scale;
    g.save();
    g.globalAlpha = alpha;
    g.strokeStyle = colors.ink;
    g.lineWidth = 1.5;
    g.setLineDash([5, 5]);
    g.beginPath();
    g.roundRect(size.cx - w / 2, size.cy - h / 2, w, h, 5);
    g.stroke();
    g.restore();
  }

  /** While it downloads and restarts. `waitingAt`: since when all that can be sorted is sorted. */
  function paintSorting(now, begun, waitingAt) {
    clear();
    const seen = still ? 1 : part(now - begun, 0, 450);
    const flying = [];
    const draw = (i) => {
      const f = size.files[i];
      const s = size.scale;
      if (starts[i] === null) {
        // With less motion a file shows once it is in its place
        if (still) return;
        const sway = (now - begun) / 1000;
        put(i, f.fromX + Math.sin(sway * 0.55 + f.drift) * 9, f.fromY + Math.cos(sway * 0.45 + f.drift) * 8, f.turn + Math.sin(sway * 0.4 + f.drift) * 0.07, s * f.depth, seen * mix(0.3, 0.75, part(f.depth, 0.62, 1.22)));
        return;
      }
      const t = still ? 1 : part(now - starts[i], 0, FLIGHT);
      if (t < 1 && !flying.includes(i)) return void flying.push(i);
      const k = smooth(t);
      const sway = (starts[i] - begun) / 1000;
      const lift = Math.sin(t * Math.PI);
      let y = mix(f.fromY + Math.cos(sway * 0.45 + f.drift) * 8, f.y, k) - lift * 46;
      if (waitingAt && !still) {
        // A wave goes through the rows now and then
        const wave = ((now - waitingAt) / 1000) % 2.2;
        const away = ((f.x - size.cx + (f.y - size.cy) * 0.5) / size.width + 0.75 - wave * 1.1) / 0.07;
        y -= Math.exp(-away * away) * 10;
      }
      put(i, mix(f.fromX + Math.sin(sway * 0.55 + f.drift) * 9, f.x, k), y, mix(f.turn, 0, soft(t)), s * mix(f.depth, 1, k) * (1 + lift * 0.22), mix(0.6, 1, soft(t)));
    };
    for (let i = 0; i < n - 1; i += 1) draw(i);
    // What flies is above what lies
    for (const i of [...flying]) draw(i);
    const breath = waitingAt && !still ? 0.5 + 0.5 * Math.sin((now - waitingAt) / 420 - 1.5) : 0.3;
    openPlace(seen * mix(0.2, 0.75, breath));
  }

  /** The first start of the new version, `t` milliseconds in. */
  function paintDone(t) {
    clear();
    const { cx, cy, scale } = size;
    const drop = part(t, ...DROP);
    const hit = t - (DROP[0] + (DROP[1] - DROP[0]) * 0.78);
    const far = Math.hypot(size.width, size.height) / 2;
    for (let i = 0; i < n - 1; i += 1) {
      const f = size.files[i];
      const dx = f.x - cx;
      const dy = f.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      // The others give way for a moment as the new file lands
      const push = hit > 0 ? Math.sin(Math.min(1, Math.max(0, hit - d * 0.55) / 320) * Math.PI) * 9 * Math.exp(-d / (far * 0.7)) : 0;
      const k = smooth(part(t, GATHER[0] + (d / far) * 160, GATHER[1] - 160 + (d / far) * 160));
      put(i, mix(f.x + (dx / d) * push, cx, k), mix(f.y + (dy / d) * push, cy, k), k * (noise(i + 900) - 0.5) * 1.6, scale * mix(1, 0.5, k), 1 - part(k, 0.86, 1));
    }
    if (drop <= 0) return openPlace(0.3);
    const gather = smooth(part(t, ...GATHER));
    const toMark = smooth(part(t, ...MARK));
    if (toMark <= 0) {
      const land = drop < 0.78 ? (drop / 0.78) ** 2 : 1;
      const after = drop < 0.78 ? 0 : Math.sin(part(drop, 0.78, 1) * Math.PI) * 0.05;
      put(n - 1, cx, cy - (1 - land) * 70, (1 - land) * -0.14, scale * (mix(1.9, 1, land) - after) * (1 + gather * 0.18), part(drop, 0, 0.15));
      return undefined;
    }
    // The file becomes the mark's tile, and the tile the window
    const open = smooth(part(t, ...OPEN));
    const tile = Math.min(112, size.height * 0.2);
    const w = mix(mix(SHEET_W * scale * 1.18, tile * settle(toMark), toMark), size.width, open);
    const h = mix(mix(SHEET_H * scale * 1.18, tile * settle(toMark), toMark), size.height, open);
    const y = mix(cy, size.height / 2, open);
    const shape = () => {
      g.beginPath();
      g.roundRect(cx - w / 2, y - h / 2, w, h, mix(mix(5, tile * 0.22, toMark), 0, open));
    };
    g.save();
    g.shadowColor = 'rgba(0, 0, 0, 0.28)';
    g.shadowBlur = mix(10, 60, open) * size.ratio;
    g.shadowOffsetY = mix(3, 18, open) * size.ratio;
    g.fillStyle = colors.ink;
    shape();
    g.fill();
    g.restore();
    if (open > 0) {
      // Behind the canvas is the app itself
      g.save();
      g.globalCompositeOperation = 'destination-out';
      g.globalAlpha = part(open, 0.01, 0.3);
      shape();
      g.fill();
      g.restore();
    }
    g.save();
    g.globalAlpha = toMark * (1 - part(open, 0, 0.35));
    g.translate(cx, y);
    drawMark(g, tile * settle(toMark) * (1 + open * 1.5), colors.ink, colors.paper);
    g.restore();
    return undefined;
  }

  measure();
  let paint = () => {};
  let frame = 0;
  const loop = () => {
    paint(performance.now());
    frame = requestAnimationFrame(loop);
  };
  const again = () => {
    measure();
    paint(performance.now());
  };
  window.addEventListener('resize', again);
  dark.addEventListener('change', again);
  return {
    n,
    /** Paints at once, so nothing shows before it, and then in every frame. */
    run(how) {
      paint = how;
      cancelAnimationFrame(frame);
      loop();
    },
    sort: (i, now) => (starts[i] = now),
    paintSorting,
    paintDone,
    stop() {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', again);
      dark.removeEventListener('change', again);
    }
  };
}

function build(version, from, { hide = false } = {}) {
  const root = document.createElement('div');
  root.className = 'update-view';
  root.innerHTML = `
    <canvas aria-hidden="true"></canvas>
    <div class="update-foot">
      <strong class="update-title"></strong>
      <div class="update-status" role="status"></div>
      ${hide ? '<button type="button" class="ghost-btn update-hide">Hide</button>' : ''}
    </div>`;
  root.querySelector('.update-title').textContent = `Artifact Atlas ${version}`;
  document.body.appendChild(root);
  return { root, status: root.querySelector('.update-status'), scene: scene(root, version, from) };
}

/** Everything behind it rests while it shows. Returns how to wake it. */
function restBehind(root) {
  const resting = [...document.body.children].filter((el) => el !== root && el.id !== 'toast-container' && !el.inert);
  for (const el of resting) el.inert = true;
  return () => resting.forEach((el) => (el.inert = false));
}

/** While an update is downloaded and checked. `update` takes the backend's install status. */
export function startUpdateView(version, from) {
  if (!filesFor(version)) return null;
  const { root, status, scene: files } = build(version, from, { hide: true });
  const wake = restBehind(root);
  const begun = performance.now();
  let sorted = 0;
  let target = 0;
  let next = begun + 350;
  let waitingAt = 0;
  let open = true;
  files.run((now) => {
    // A quick download is caught up with in about a second and a half, file by file
    while (sorted < target && now >= next) {
      files.sort(sorted, now);
      sorted += 1;
      next = Math.max(next, now - 100) + Math.min(120, 1400 / Math.max(12, target - sorted));
    }
    if (!waitingAt && sorted === files.n - 1 && now > next + FLIGHT) waitingAt = now;
    files.paintSorting(now, begun, waitingAt);
  });
  const close = () => {
    if (!open) return;
    open = false;
    wake();
    root.classList.add('is-gone');
    setTimeout(() => {
      files.stop();
      root.remove();
    }, 250);
  };
  root.querySelector('.update-hide').addEventListener('click', close);
  root.querySelector('.update-hide').focus({ preventScroll: true });
  return {
    update(install) {
      if (!open) return;
      // Never takes a file out of its place again
      target = Math.max(target, filesSorted(files.n, install));
      const text = updateStatus(install);
      if (status.textContent !== text) status.textContent = text;
    },
    isOpen: () => open,
    close
  };
}

/** The first start of a new version: its own file, then the app. A click or a key goes on at once. */
export async function finishUpdateView(version, from) {
  if (!filesFor(version) || stillPlease()) return;
  const { root, status, scene: files } = build(version, from);
  const wake = restBehind(root);
  let begun = performance.now();
  files.run((now) => files.paintDone(now - begun));
  document.documentElement.classList.remove('is-opening');
  let skip;
  const skipped = new Promise((resolve) => (skip = resolve));
  root.addEventListener('pointerdown', skip);
  window.addEventListener('keydown', skip, { once: true });
  try {
    await Promise.race([
      skipped,
      (async () => {
        await wait(DROP[1] - 100);
        status.textContent = updateDone(from);
        await wait(OPEN[0] - DROP[1] + 100);
      })()
    ]);
  } finally {
    window.removeEventListener('keydown', skip);
    wake();
    // Skipped: straight to the mark that opens
    begun = Math.min(begun, performance.now() - OPEN[0]);
    root.classList.add('is-opening-up');
    setTimeout(() => {
      files.stop();
      root.remove();
    }, OPEN[1] - OPEN[0] + 60);
  }
}
