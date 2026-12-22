/**
 * The wall shown while Artifact Atlas updates itself: one brick for every version, so 0.43 has
 * 43 and 1.00 has 100. It is laid as far as the download really is. One brick stays open while
 * the app restarts; the new copy opens on the same wall, lays that brick and clears the view.
 *
 * It only shows what the update does and never holds it up. Marks in ink, no color: color is
 * kept for cleanup risk.
 */

/** 0.43.1 → 43, 1.0.0 → 100, 1.2.0 → 102. A patch adds no brick. Null when it is no version. */
export function bricksFor(version) {
  const m = /^v?(\d+)\.(\d+)(?:\.\d+)?/.exec(String(version || ''));
  if (!m) return null;
  return Math.min(600, Math.max(1, Number(m[1]) * 100 + Number(m[2])));
}

/** How many bricks a row gets, from the bottom up: rows of the same length, the longer ones between shorter. */
function rowCounts(n, rows) {
  const base = Math.floor(n / rows);
  let extra = n - base * rows;
  const counts = Array(rows).fill(base);
  for (const first of [1, 0]) {
    for (let r = first; r < rows && extra > 0; r += 2, extra -= 1) counts[r] += 1;
  }
  return counts;
}

/** Where the bricks of a row end, 0 to 1. Every second row starts and ends with half a brick. */
function rowEdges(count, half) {
  if (!half || count < 3) return Array.from({ length: count + 1 }, (_, i) => i / count);
  const unit = 1 / (count - 1);
  return [0, ...Array.from({ length: count - 1 }, (_, i) => (i + 0.5) * unit), 1];
}

/**
 * Exactly `n` bricks that fill a wall of the given width to height, in the order they are laid
 * (from the bottom, left to right). Positions and sizes are shares of the wall.
 */
export function wallLayout(n, ratio = 1.6) {
  let best = null;
  for (let rows = 1; rows <= n; rows += 1) {
    const shape = (ratio * rows) / (n / rows);
    if (shape > 7 && best) break;
    const edges = rowCounts(n, rows).map((c, r) => rowEdges(c, r % 2 === 1));
    // Joints of two rows should not stand on each other
    let near = 0.5;
    for (let r = 1; r < rows; r += 1) {
      const width = 1 / (edges[r].length - 1);
      for (const a of edges[r].slice(1, -1)) for (const b of edges[r - 1].slice(1, -1)) near = Math.min(near, Math.abs(a - b) / width);
    }
    const score = Math.abs(Math.log(shape / 2.4)) + (1 - Math.min(1, near / 0.25)) * 0.35;
    if (!best || score < best.score) best = { score, edges };
  }
  const h = 1 / best.edges.length;
  return best.edges.flatMap((row, r) => row.slice(1).map((end, i) => ({ row: r, x: row[i], y: 1 - (r + 1) * h, w: end - row[i], h })));
}

/** How many bricks lie at this point of the update. The last one is laid by the new version. */
export function bricksLaid(n, { phase, received = 0, total = 0 } = {}) {
  if (phase === 'verifying' || phase === 'restarting') return n - 1;
  if (phase !== 'downloading' || !(total > 0)) return 0;
  return Math.floor((n - 1) * Math.min(1, Math.max(0, received / total)));
}

/** What is happening, in words. */
export function wallStatus({ phase, received = 0, total = 0 } = {}) {
  if (phase === 'verifying') return 'Checking the download…';
  if (phase === 'restarting') return 'Restarting. The last brick is laid when Artifact Atlas is back.';
  return total > 0 ? `Downloading… ${Math.floor(Math.min(1, received / total) * 100)}%` : 'Downloading…';
}

/** What the wall says once it is whole. */
export function wallDone(version, from) {
  const n = bricksFor(version);
  const before = bricksFor(from);
  const more = before ? n - before : 0;
  return `${n} ${n === 1 ? 'brick' : 'bricks'}${more > 0 ? `, ${more} more than ${from}` : ''}`;
}

const stillPlease = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function build(version, { hide = false } = {}) {
  const root = document.createElement('div');
  root.className = 'update-wall';
  root.innerHTML = `
    <div class="wall-bricks" aria-hidden="true"></div>
    <div class="wall-foot">
      <div><strong class="wall-title"></strong><div class="wall-status" role="status"></div></div>
      ${hide ? '<button type="button" class="ghost-btn wall-hide">Hide</button>' : ''}
    </div>`;
  root.querySelector('.wall-title').textContent = `Artifact Atlas ${version}`;
  document.body.appendChild(root);
  const field = root.querySelector('.wall-bricks');
  const n = bricksFor(version);
  const bricks = wallLayout(n, field.clientWidth / Math.max(1, field.clientHeight)).map((b, i) => {
    const el = document.createElement('div');
    // Three shades, spread so that neighbours differ
    el.className = `wall-brick shade-${(i * 7 + b.row * 2) % 3}`;
    el.style.left = `${b.x * 100}%`;
    el.style.top = `${b.y * 100}%`;
    el.style.width = `${b.w * 100}%`;
    el.style.height = `${b.h * 100}%`;
    // The wall opens from its middle
    el.style.setProperty('--away', `${Math.round(Math.hypot(b.x + b.w / 2 - 0.5, b.y + b.h / 2 - 0.5) * 520)}ms`);
    field.appendChild(el);
    return el;
  });
  const last = bricks.at(-1);
  last.classList.add('is-last');
  const label = document.createElement('span');
  label.textContent = String(version).split('.').slice(0, 2).join('.');
  last.appendChild(label);
  return { root, bricks, status: root.querySelector('.wall-status') };
}

/** Everything behind the wall rests while it stands. Returns how to wake it. */
function restBehind(root) {
  const resting = [...document.body.children].filter((el) => el !== root && el.id !== 'toast-container' && !el.inert);
  for (const el of resting) el.inert = true;
  return () => resting.forEach((el) => (el.inert = false));
}

/** The wall while an update is downloaded and checked. `update` takes the backend's install status. */
export function startWall(version) {
  if (!bricksFor(version)) return null;
  const { root, bricks, status } = build(version, { hide: true });
  const wake = restBehind(root);
  let laid = 0;
  let target = 0;
  let open = true;
  // A quick download is caught up with in about a second, brick by brick
  const timer = setInterval(() => {
    const step = Math.max(1, Math.ceil((target - laid) / 24));
    for (let i = 0; i < step && laid < target; i += 1) bricks[laid++].classList.add('is-laid');
  }, 40);
  const close = () => {
    if (!open) return;
    open = false;
    clearInterval(timer);
    wake();
    root.classList.add('is-gone');
    setTimeout(() => root.remove(), 250);
  };
  root.querySelector('.wall-hide').addEventListener('click', close);
  root.querySelector('.wall-hide').focus({ preventScroll: true });
  return {
    update(install) {
      if (!open) return;
      // Never takes a brick away again
      target = Math.max(target, bricksLaid(bricks.length, install));
      const text = wallStatus(install);
      if (status.textContent !== text) status.textContent = text;
    },
    isOpen: () => open,
    close
  };
}

/** The first start of a new version: the last brick, then the app. A click or a key goes on at once. */
export async function finishWall(version, from) {
  if (!bricksFor(version) || stillPlease()) return;
  const { root, bricks, status } = build(version);
  const wake = restBehind(root);
  document.documentElement.classList.remove('is-opening');
  for (const b of bricks.slice(0, -1)) b.classList.add('is-laid', 'is-there');
  let skip;
  const skipped = new Promise((resolve) => (skip = resolve));
  root.addEventListener('pointerdown', skip);
  window.addEventListener('keydown', skip, { once: true });
  try {
    await Promise.race([
      skipped,
      (async () => {
        await wait(450);
        bricks.at(-1).classList.add('is-laid');
        status.textContent = wallDone(version, from);
        await wait(1500);
      })()
    ]);
  } finally {
    window.removeEventListener('keydown', skip);
    wake();
    root.classList.add('is-opening-up');
    setTimeout(() => root.remove(), 950);
  }
}
