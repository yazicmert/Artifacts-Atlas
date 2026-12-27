/**
 * Where the files of the update view lie: sorted, and scattered before that. Pure numbers.
 *
 * The old version draws the first half and the new one the second, so the sorted picture is the
 * same in both: `fileLayout` and the measures in `fieldOf` stay as they are in the versions people
 * update from. How files lie before and which goes first is the old version's own.
 */

/** 0.43.1 → 43, 1.0.0 → 100, 1.2.0 → 102. A patch adds no file. Null when it is no version. */
export function filesFor(version) {
  const m = /^v?(\d+)\.(\d+)(?:\.\d+)?/.exec(String(version || ''));
  if (!m) return null;
  return Math.min(600, Math.max(1, Number(m[1]) * 100 + Number(m[2])));
}

/** The number a file stands for, as people read it: 58 → 0.58, 102 → 1.2. */
export const versionOf = (n) => `${Math.floor(n / 100)}.${n % 100}`;

/** What looks like chance, and is always the same for the same number. */
const noise = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** The newest files, which lie around the middle. */
const NEWEST = 9;

/** From `a` to `b`, exactly each of them at its end. */
export const mix = (a, b, k) => a * (1 - k) + b * k;

/** How many files each row holds: an odd number, the longer rows in the middle. */
function rowCounts(full, rows) {
  let base = Math.floor(full / rows);
  if (base % 2 === 0) base -= 1;
  const longer = (full - base * rows) / 2;
  const middle = (rows - 1) / 2;
  const counts = Array.from({ length: rows }, () => base);
  if (longer % 2) counts[middle] += 2;
  // Without the middle row, the pairs start beside it
  for (let i = 1; i <= Math.floor(longer / 2); i += 1) for (const r of [middle - i, middle + i]) counts[r] += 2;
  return counts;
}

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
    const counts = rowCounts(full, rows);
    const step = Math.min(84, width / Math.max(...counts), height / rows / 1.22);
    if (!best || step > best.step) best = { step, counts, middle: (rows - 1) / 2 };
  }
  const places = best.counts.flatMap((count, r) => Array.from({ length: count }, (_, c) => ({ row: r, x: c - (count - 1) / 2, y: (r - best.middle) * 1.22 })));
  // An even number leaves one place free at the end of the last row
  if (full !== n) places.pop();
  const far = Math.max(1, ...places.map((p) => Math.hypot(p.x, p.y)));
  const near = places.map((p, i) => ({ p, d: Math.hypot(p.x, p.y) / far, i })).sort((a, b) => a.d - b.d || a.i - b.i);
  // The newest nine keep their order around the middle; which older version lies where says nothing
  const newest = near.slice(0, NEWEST).reverse();
  const others = near.slice(NEWEST).sort((a, b) => b.d + noise(b.i) * 0.9 - (a.d + noise(a.i) * 0.9));
  return { step: best.step, files: [...others, ...newest].map((o) => o.p) };
}
/** Around the middle from the top, clockwise: 0 to 1. */
const angleOf = (x, y) => (Math.atan2(x, -y) / (2 * Math.PI) + 1) % 1;

/**
 * Who is put when, as groups: the frame first, then what is inside it, ring by ring, so the field
 * closes in on the open place and how much is left can be seen. The newest come last. Within a
 * group it goes around once.
 */
export function sortGroups(files) {
  const wide = Math.max(1, ...files.map((f) => Math.abs(f.x)));
  const high = Math.max(1, ...files.map((f) => Math.abs(f.y)));
  const rings = Math.max(1, Math.round(Math.min(wide, high / 1.22)));
  const ring = (f) => Math.ceil(Math.max(Math.abs(f.x) / wide, Math.abs(f.y) / high) * rings - 1e-9);
  const groups = Array.from({ length: rings + 1 }, () => []);
  const others = Math.max(0, files.length - NEWEST);
  for (let i = 0; i < others; i += 1) groups[ring(files[i])].push(i);
  for (const g of groups) g.sort((a, b) => angleOf(files[a].x, files[a].y) - angleOf(files[b].x, files[b].y));
  const newest = files.map((_, i) => i).slice(others, -1);
  return [...groups.reverse(), newest].filter((g) => g.length);
}

/** An even spread of `count` points over the window, never in rows, that leaves the middle free. */
function spread(count, { width, height, cx, cy, step }) {
  const free = step * 1.25;
  return Array.from({ length: count }, (_, i) => {
    const x = mix(-0.01, 1.01, (0.5 + (i + 1) * 0.7548776662) % 1) * width - cx;
    const y = mix(0.02, 0.96, (0.5 + (i + 1) * 0.5698402909) % 1) * height - cy;
    const d = Math.hypot(x, y) || 1;
    const out = d < free * 2 ? (free + d / 2) / d : 1;
    return { x: cx + x * out, y: cy + y * out };
  });
}

/** Every file lies near its place, on the same side: ways are short and do not cross the picture. */
function scatter(groups, places, size) {
  const { width, height, cx, cy } = size;
  const count = groups.reduce((sum, g) => sum + g.length, 0);
  const out = (p) => Math.max(Math.abs(p.x - cx) / width, Math.abs(p.y - cy) / height);
  const turn = (p) => angleOf((p.x - cx) / width, (p.y - cy) / height);
  const points = spread(count, size).sort((a, b) => out(b) - out(a));
  const lies = [];
  for (const group of groups) {
    const here = points.splice(0, group.length).sort((a, b) => turn(a) - turn(b));
    [...group].sort((a, b) => turn(places[a]) - turn(places[b])).forEach((i, at) => (lies[i] = here[at]));
  }
  return lies;
}

/** Under the files: the version, what is happening, and Hide. Its height is part of the picture both versions draw. */
const FOOT = 92;
const TOP = 40;
export const SHEET_W = 44;
export const SHEET_H = 56;

/** All places in a window of this size, in pixels. `order` is who is put when, without the last file. */
export function fieldOf(n, width, height) {
  const fieldH = Math.max(80, height - FOOT - TOP - 24);
  const { step, files } = fileLayout(n, Math.min(width - 48, fieldH * 2), fieldH);
  const cx = width / 2;
  const cy = TOP + fieldH / 2 + 4;
  const places = files.map((p) => ({ x: cx + p.x * step, y: cy + p.y * step }));
  const groups = sortGroups(files);
  const lies = scatter(groups, places, { width, height: height - FOOT, cx, cy, step });
  return {
    width,
    height,
    cx,
    cy,
    scale: (step * 0.68) / SHEET_W,
    far: Math.max(1, ...places.map((p) => Math.hypot(p.x - cx, p.y - cy))),
    order: groups.flat(),
    files: places.map((p, i) => ({
      ...p,
      row: files[i].row,
      away: Math.hypot(p.x - cx, p.y - cy),
      from: { ...(lies[i] || p), turn: (noise(i + 900) - 0.5) * 1.9, depth: 0.56 + noise(i + 400) * 0.36, drift: noise(i + 77) * 6.28 }
    }))
  };
}
