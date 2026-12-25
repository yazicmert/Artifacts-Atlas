/**
 * The opened prompt as a vortex, in the Network view: its words go in at the top, each ring on the
 * way down is a step of the record, in order, and what the AI changed comes out below. Beside the
 * ring it is at stands what it had looked at (left) and what it thought, wrote or changed (right).
 *
 * It is a picture of the record, not of the model, and says so: a ring stands for a step that is
 * recorded, and a word goes down only as far as the last step it was found in. Nothing in it means
 * more than that; how it turns is for the eye. It works on what the window already has of the one
 * opened prompt (network-reasoning.js) and keeps nothing.
 *
 * Drawn on a canvas in shades of the ink, without a library. It plays once, can be paused, stepped
 * through and turned, and stands still when it is done, out of sight, or when less motion is asked for.
 */
const TAU = Math.PI * 2;
const TOP = 0.15;
const BOTTOM = 0.92;
const MAX_WORDS = 22;
const STRANDS = 17;
const GRAINS = 460;
const SMOOTH = 100;
/** A picture of many rings is only lines: past this, the changes and the step it is at are drawn. */
const MAX_RINGS = 40;

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mix = (a, b, k) => a + (b - a) * k;
const soft = (x) => 1 - (1 - x) ** 3;
const noise = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** How far down step `k` of `n` lies: 0 is the mouth, 1 the tip. */
export const ringAt = (k, n) => (n < 2 ? (TOP + BOTTOM) / 2 : TOP + ((BOTTOM - TOP) * k) / (n - 1));
/** How wide it is there, against its mouth. */
export const widthAt = (u) => 0.09 + 0.91 * (1 - clamp(u, 0, 1)) ** 1.55;

/** A point of the picture, seen a little from above: where it is drawn, how large, and whether it is on the near side. */
export function project({ x, y, z }, { pitch, depth }) {
  const far = z * Math.cos(pitch) + y * Math.sin(pitch);
  const size = depth / (depth + far);
  return { x: x * size, y: (y * Math.cos(pitch) - z * Math.sin(pitch)) * size, size, near: z <= 0 };
}

/** How many words stand around a ring of this radius, in pixels, without touching. */
export const rowOf = (radius) => Math.max(4, Math.floor(radius / 17));
/** From one row of words to the one above it, in pixels. */
const WORD_ROW = 24;
/** A ring narrower than this has no room for words on it: they go around it at this distance, in pixels. */
const TIGHT = 76;

/** How long a step stays: longer for more to read, shorter where there are many. In milliseconds. */
export function stayFor(row, n) {
  const letters = (row.notes || []).reduce((sum, x) => sum + x.text.length, 0);
  return clamp(1500 + letters * 20, 1700, 6500) * clamp(24 / Math.max(1, n), 0.22, 1);
}

/**
 * The words of the prompt that are drawn, and the steps each was found in. Those found come first
 * and are marked; the others are there because they were asked too, as long as there is room.
 */
export function promptWords(prompt, rows) {
  const text = prompt.text || '';
  const steps = new Map();
  rows.forEach((row, k) => {
    const here = new Set([...(row.notes || []).flatMap((x) => x.marks.map(([, , b]) => b)), ...(row.named || [])]);
    for (const b of here) steps.set(b, [...(steps.get(b) || []), k]);
  });
  const marks = new Map(prompt.marks.map(([a, , b]) => [a, b]));
  const seen = new Set();
  const all = [];
  for (const [from, to] of prompt.words) {
    const word = text.slice(from, to);
    const b = marks.get(from) ?? null;
    const key = b ? `=${b}` : word.toLowerCase();
    if (seen.has(key) || (!b && word.length < 4)) continue;
    seen.add(key);
    all.push({ text: word.length > 18 ? `${word.slice(0, 17)}…` : word, steps: b ? steps.get(b) || [] : [], order: all.length });
  }
  return [...all.filter((w) => w.steps.length), ...all.filter((w) => !w.steps.length)].slice(0, MAX_WORDS).sort((a, b) => a.order - b.order).map(({ text: t, steps: s }) => ({ text: t, steps: s }));
}

/** The files that had come out by step `k`, each once, in the order they were changed. */
export function cameOut(rows, k) {
  const out = [];
  for (const row of rows.slice(0, k + 1)) for (const f of [...(row.passed || []), ...(row.files || [])]) if (!out.some((x) => (f.key ? x.key === f.key : x.name === f.name && !x.key))) out.push(f);
  return out;
}

/** Its frame; the panels are filled by `mountVortex`. */
export const vortexHtml = (n) => `<div class="net-vortex" data-vortex>
  <canvas aria-hidden="true"></canvas>
  <p class="net-vortex-in">Your prompt</p>
  <div class="net-vortex-side is-had" data-flow-side><h4>What it looked at</h4><div data-flow-had></div></div>
  <div class="net-vortex-side is-got" data-flow-side><h4>What it made of it</h4><div data-flow-got></div></div>
  <div class="net-vortex-out" data-flow-side><h4>What came out</h4><div data-flow-out></div></div>
  <div class="net-vortex-tools">
    ${n < 2 ? '<span hidden>' : ''}<button type="button" class="chip-btn" data-flow="play">Play</button>
    <button type="button" class="chip-btn" data-flow="back" aria-label="Step before"><span aria-hidden="true">‹</span></button>
    <input type="range" min="1" max="${n}" step="1" value="1" aria-label="Step">
    <button type="button" class="chip-btn" data-flow="next" aria-label="Next step"><span aria-hidden="true">›</span></button>${n < 2 ? '</span>' : ''}
    <span class="net-meta" data-flow-at></span>
  </div>
</div>`;

/**
 * @param {Element} box what `vortexHtml` made
 * @param {{reasoning: object, at?: number|null, panels: Function, onStep?: Function}} how `panels(k)`
 *   gives `{ had, got, out, label }` for a step; `at` is where to stand still, null to play from the start
 */
export function mountVortex(box, { reasoning, at = null, panels, onStep = () => {} }) {
  const { rows } = reasoning;
  const n = rows.length;
  const canvas = box.querySelector('canvas');
  const g = canvas.getContext('2d');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  const range = box.querySelector('input');
  const play = box.querySelector('[data-flow="play"]');
  const words = promptWords(reasoning.prompt, rows).map((w, i, all) => ({ ...w, u: -0.32 - 0.03 * i, angle: (TAU * i) / all.length, level: 0.015 + 0.05 * noise(i + 5), goal: (TAU * i) / all.length, tier: 0, out: 0, seen: 1 }));
  const grains = Array.from({ length: GRAINS }, (_, i) => ({ u: noise(i), angle: noise(i + 500) * TAU, off: 0.92 + noise(i + 900) * 0.2, size: 0.7 + noise(i + 1300) * 1.1 }));
  let step = -1;
  let playing = false;
  let shown = false;
  let left = 0;
  let turn = 0;
  let speed = 0;
  let pitch = 0.44;
  let place = 0;
  let flights = [];
  let size = null;
  let color = {};
  let frame = 0;
  let last = 0;
  let drag = null;

  const u = (k) => ringAt(k, n);
  const reachedBy = (w) => w.steps.filter((k) => k <= step).at(-1);
  const wordLevel = (w) => {
    const reached = reachedBy(w);
    return reached === undefined ? w.level : u(reached) + w.tier;
  };
  /** Words at one ring stand apart from each other: evenly around it, and in rows above it when they are many. */
  function spread() {
    const at = new Map();
    for (const w of words) {
      const k = reachedBy(w) ?? -1;
      at.set(k, [...(at.get(k) || []), w]);
    }
    for (const [k, group] of at) {
      const sorted = group.map((w) => ({ w, a: ((w.angle % TAU) + TAU) % TAU })).sort((a, b) => a.a - b.a);
      if (k < 0 || !size) {
        for (const { w } of sorted) Object.assign(w, { goal: w.angle, tier: 0, out: 0 });
        continue;
      }
      const tight = widthAt(u(k)) * size.radius < TIGHT;
      const wide = tight ? TIGHT : widthAt(u(k)) * size.radius;
      const many = rowOf(wide);
      const levels = Math.ceil(sorted.length / many);
      sorted.forEach(({ w, a }, i) => {
        const level = i % levels;
        const own = Math.ceil((sorted.length - level) / levels);
        const to = sorted[0].a + (TAU * (Math.floor(i / levels) + level / levels)) / own;
        Object.assign(w, { angle: a, goal: a + ((((to - a + Math.PI) % TAU) + TAU) % TAU) - Math.PI, tier: (-level * WORD_ROW) / size.tall, out: tight ? TIGHT : 0 });
      });
    }
  }

  function measure() {
    const r = box.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const css = getComputedStyle(box);
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    // Beside each other, or one below the other in a narrow window: the picture has the middle or the top
    const area = canvas.getBoundingClientRect();
    // Setting its size empties it, so only when it is another
    const [w, h] = [Math.round(area.width * ratio), Math.round(area.height * ratio)];
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    const sides = [...box.querySelectorAll('.net-vortex-side')].map((el) => el.getBoundingClientRect());
    const wide = sides[0].right < area.left + area.width / 2 && sides[1].left > area.left + area.width / 2;
    const from = wide ? sides[0].right - area.left : 0;
    const to = wide ? sides[1].left - area.left : area.width;
    const out = box.querySelector('.net-vortex-out').getBoundingClientRect();
    const room = box.querySelector('.net-vortex-tools').getBoundingClientRect().top - area.top;
    const bottom = Math.min(area.height, out.top - area.top, wide ? Infinity : room);
    // As high as there is room between what stands above it and what comes out below
    const wall = Math.max(40, (to - from) / 2 - 22);
    let tall = Math.max(80, bottom - 70);
    let radius = Math.min(wall, tall * 0.5);
    const seenFrom = { pitch, depth: tall * 2.4 };
    const ends = () => [project({ x: 0, y: -tall / 2, z: radius }, seenFrom).y, project({ x: 0, y: tall / 2, z: 0 }, seenFrom).y];
    const fit = Math.max(80, bottom - 34 - 26) / (ends()[1] - ends()[0]);
    tall *= fit;
    radius = Math.min(wall, radius * fit);
    seenFrom.depth = tall * 2.4;
    const cy = 34 - ends()[0];
    size = { room, ratio, width: area.width, height: area.height, wide, from, to, cx: (from + to) / 2, cy, tall, radius, bottom };
    color = Object.fromEntries(['ink', 'ink-2', 'ink-3', 'surface', 'surface-raised', 'line-strong'].map((c) => [c, css.getPropertyValue(`--${c}`).trim()]));
    color.font = css.fontFamily;
  }

  /** A place on its wall; its lower part sways a little, as a whirlwind does. `out` keeps words clear of the tip, on a flatter round. */
  const spot = (at, angle, off = 1, out = 0) => {
    const w = Math.max(widthAt(at) * size.radius * off, out);
    const deep = clamp(at, 0, 1) ** 1.4 * size.radius * 0.12;
    const [x, z] = [Math.sin(at * 3.1 + turn * 0.45) * deep, Math.cos(at * 2.3 + turn * 0.45) * deep];
    const p = project({ x: Math.cos(angle) * w, y: (at - 0.5) * size.tall, z: Math.sin(angle) * w * (out ? 0.4 : 1) }, { pitch, depth: size.tall * 2.4 });
    return { ...p, x: p.x + size.cx + x, y: p.y + size.cy - z * Math.sin(pitch) };
  };
  const ellipse = (at, off, take) => {
    let on = false;
    for (let i = 0; i <= 60; i += 1) {
      const p = spot(at, (TAU * i) / 60, off);
      const ok = !take || take(p);
      if (ok && on) g.lineTo(p.x, p.y);
      else if (ok) g.moveTo(p.x, p.y);
      on = ok;
    }
  };

  const sheet = (x, y, s, alpha) => {
    g.save();
    g.globalAlpha = alpha;
    g.translate(x, y);
    g.scale(s, s);
    g.beginPath();
    g.moveTo(-6, -8);
    g.lineTo(2, -8);
    g.lineTo(6, -4);
    g.lineTo(6, 8);
    g.lineTo(-6, 8);
    g.closePath();
    g.fillStyle = color['surface-raised'];
    g.fill();
    g.strokeStyle = color.ink;
    g.lineWidth = 1.2;
    g.stroke();
    g.fillStyle = color['ink-2'];
    for (const [w, y0] of [[5, -2], [7, 1], [4, 4]]) g.fillRect(-3.5, y0, w, 1.2);
    g.restore();
  };

  const fontOf = ({ at: { p, found, here } }) => `${found ? 600 : 400} ${(here ? 14 : found ? 12.5 : 11.5) * p.size}px ${color.font}`;
  /** Where each word is now. One that would lie on a nearer one goes, and comes back as it turns. */
  function placeWords() {
    for (const w of words) w.at = { p: spot(Math.max(w.u, -0.4), w.angle + turn * 0.8, w.u < 0 ? 0.6 : 1.04, w.out), found: w.steps.some((k) => k <= step), here: w.steps.includes(step) };
    const taken = [];
    const rank = ({ at: { p, found, here } }) => (here ? 4 : 0) + (found ? 2 : 0) + p.size;
    let changing = false;
    for (const w of [...words].sort((a, b) => rank(b) - rank(a))) {
      const { p } = w.at;
      g.font = fontOf(w);
      const [x, y] = [g.measureText(w.text).width / 2 + 3, 8 * p.size];
      const free = !taken.some((o) => Math.abs(o.x - p.x) < o.w + x && Math.abs(o.y - p.y) < o.h + y);
      if (free) taken.push({ x: p.x, y: p.y, w: x, h: y });
      w.seen = still.matches ? Number(free) : mix(w.seen, Number(free), 0.14);
      if (Math.abs(w.seen - Number(free)) > 0.02) changing = true;
    }
    return changing;
  }

  /** One half of it: what lies behind the axis, then what lies before it. */
  function half(front, strands) {
    const mine = (p) => p.near === front;
    // The strands that make its wall: dark as far as it has come, light below
    for (const lit of [false, true]) {
      g.beginPath();
      for (const strand of strands) {
        let on = false;
        for (let i = 0; i <= SMOOTH; i += 1) {
          const p = strand[i];
          const ok = mine(p) && i / SMOOTH <= place === lit;
          if (ok && on) g.lineTo(p.x, p.y);
          else if (ok) g.moveTo(p.x, p.y);
          on = ok;
        }
      }
      g.strokeStyle = color.ink;
      g.globalAlpha = (lit ? 0.5 : 0.17) * (front ? 1 : 0.36);
      g.lineWidth = front ? 1.2 : 0.8;
      g.stroke();
    }
    g.fillStyle = color.ink;
    for (const lit of [false, true]) {
      g.globalAlpha = (lit ? 0.6 : 0.2) * (front ? 1 : 0.4);
      g.beginPath();
      for (const x of grains) {
        if (x.u <= place !== lit) continue;
        const p = spot(x.u, x.angle + turn * (1.1 + x.u), x.off);
        if (!mine(p)) continue;
        g.moveTo(p.x + x.size * p.size, p.y);
        g.arc(p.x, p.y, x.size * p.size, 0, TAU);
      }
      g.fill();
    }
    // Its mouth
    g.beginPath();
    ellipse(0, 1, mine);
    g.strokeStyle = color.ink;
    g.globalAlpha = front ? 0.5 : 0.25;
    g.lineWidth = 1.2;
    g.stroke();
    for (let k = 0; k < n; k += 1) {
      const did = rows[k].kind === 'did';
      if (n > MAX_RINGS && !did && k !== step) continue;
      const now = k === step;
      g.beginPath();
      ellipse(u(k), 1.02, mine);
      g.strokeStyle = color.ink;
      g.globalAlpha = (now ? 1 : k < step ? 0.5 : 0.22) * (front ? 1 : 0.5);
      g.lineWidth = now ? 2.6 : did ? 1.8 : 1;
      g.stroke();
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    for (const w of words) {
      const { p, found, here } = w.at;
      if (!mine(p) || w.seen < 0.02) continue;
      g.font = fontOf(w);
      g.globalAlpha = w.seen * (here ? 1 : found ? 0.85 : 0.5) * (front ? 1 : found ? 0.6 : 0.35) * clamp((w.u + 0.4) * 9, 0, 1);
      g.strokeStyle = color.surface;
      g.lineWidth = 4;
      g.strokeText(w.text, p.x, p.y);
      g.fillStyle = found ? color.ink : color['ink-2'];
      g.fillText(w.text, p.x, p.y);
    }
  }

  function draw() {
    g.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
    g.clearRect(0, 0, size.width, size.height);
    // From the ring it is at to what stands beside it
    if (size.wide && step >= 0) {
      const y = spot(place, 0, 0).y;
      const w = widthAt(place) * size.radius * 1.02;
      g.strokeStyle = color.ink;
      g.lineWidth = 1;
      g.globalAlpha = 0.35;
      g.beginPath();
      g.moveTo(size.from - 8, y);
      g.lineTo(size.cx - w - 14, y);
      g.moveTo(size.cx + w + 14, y);
      g.lineTo(size.to + 8, y);
      g.stroke();
    }
    // Its body: thin slices, one on the other
    g.fillStyle = color.ink;
    for (let i = 0; i < 30; i += 1) {
      const at = i / 29;
      g.globalAlpha = at <= place ? 0.016 : 0.007;
      g.beginPath();
      ellipse(at, 1);
      g.fill();
    }
    const strands = Array.from({ length: STRANDS }, (_, s) => Array.from({ length: SMOOTH + 1 }, (_x, i) => spot(i / SMOOTH, (TAU * s) / STRANDS + turn + TAU * 1.05 * (i / SMOOTH) ** 0.75)));
    const changing = placeWords();
    half(false, strands);
    // The prompt on its way down
    const bead = spot(place, 0, 0);
    g.globalAlpha = 1;
    g.fillStyle = color.ink;
    g.beginPath();
    g.arc(bead.x, bead.y, 4.5, 0, TAU);
    g.fill();
    half(true, strands);
    for (const f of flights) {
      const t = clamp((f.t - f.wait) / f.long, 0, 1);
      if (f.t < f.wait) continue;
      const k = soft(t);
      const x = mix(f.x0, f.x1, k);
      const y = mix(f.y0, f.y1, k) - Math.sin(Math.PI * k) * f.lift;
      const alpha = Math.min(1, t * 6, (1 - t) * 5);
      if (f.sheet) sheet(x, y, mix(f.s0, f.s1, k), alpha);
      else {
        g.globalAlpha = alpha * 0.8;
        g.fillStyle = color.ink;
        g.beginPath();
        g.arc(x, y, 1.8, 0, TAU);
        g.fill();
      }
    }
    g.globalAlpha = 1;
    return changing;
  }

  /** What a step brings in from the left, gives to the right and lets out below. */
  function send(k) {
    if (still.matches || !size) return;
    const row = rows[k];
    const y = spot(u(k), 0, 0).y;
    const w = widthAt(u(k)) * size.radius;
    const had = Math.min(4, (row.context?.files || []).length);
    for (let i = 0; i < had; i += 1) flights.push({ t: 0, wait: i * 130, long: 900, sheet: true, x0: size.wide ? size.from - 6 : 20, y0: y + (i - (had - 1) / 2) * 20, x1: size.cx - w * 0.3, y1: y, s0: 1.1, s1: 0.5, lift: 22 });
    const wait = had ? 750 : 250;
    if (row.kind === 'did') {
      const tip = spot(1, 0, 0);
      const out = Math.min(4, row.files.length);
      for (let i = 0; i < out; i += 1) flights.push({ t: 0, wait: wait + i * 160, long: 1000, sheet: true, x0: tip.x, y0: tip.y - 6, x1: size.cx + (i - (out - 1) / 2) * 34, y1: size.bottom - 4, s0: 0.4, s1: 1, lift: 0 });
    } else if (row.notes?.length) for (let i = 0; i < 12; i += 1) flights.push({ t: 0, wait: wait + i * 45, long: 760, sheet: false, x0: size.cx + w * 0.8, y0: y + (noise(i) - 0.5) * 8, x1: size.wide ? size.to : size.width - 20, y1: y + (noise(i + 40) - 0.5) * 34, lift: 8 });
  }

  /** The ring whose line is drawn nearest to a point, its near side before its far side; null when none is close. */
  function ringNear(x, y) {
    let best = null;
    for (let k = 0; k < n; k += 1) {
      for (let i = 0; i < 72; i += 1) {
        const p = spot(u(k), (TAU * i) / 72, 1.02);
        const d = Math.hypot(p.x - x, p.y - y) + (p.near ? 0 : 6);
        if (!best || d < best.d) best = { k, d };
      }
    }
    return best && best.d <= 26 ? best.k : null;
  }

  /** What stands beside it goes down with it. */
  function beside() {
    if (!size) return;
    const y = spot(u(step), 0, 0).y;
    for (const el of box.querySelectorAll('.net-vortex-side')) el.style.transform = size.wide ? `translateY(${Math.round(clamp(y - 27, 0, Math.max(0, size.room - el.offsetHeight)))}px)` : '';
  }
  function label() {
    play.textContent = playing ? 'Pause' : step >= n - 1 ? 'Play Again' : 'Play';
  }
  function go(k, { quiet = false } = {}) {
    const next = clamp(k, 0, n - 1);
    const moved = next !== step;
    step = next;
    left = stayFor(rows[step], n);
    spread();
    const p = panels(step);
    box.querySelector('[data-flow-had]').innerHTML = p.had;
    box.querySelector('[data-flow-got]').innerHTML = p.got;
    box.querySelector('[data-flow-out]').innerHTML = p.out;
    box.querySelector('[data-flow-at]').textContent = p.label;
    range.value = String(step + 1);
    range.setAttribute('aria-valuetext', p.label);
    // Said, not disabled: a disabled button would lose the keyboard at the last step
    box.querySelector('[data-flow="back"]').setAttribute('aria-disabled', String(step === 0));
    box.querySelector('[data-flow="next"]').setAttribute('aria-disabled', String(step === n - 1));
    // Read out when the user steps; one that plays would talk without end
    box.querySelector('[data-flow-got]').setAttribute('aria-live', playing ? 'off' : 'polite');
    for (const el of box.querySelectorAll('.net-vortex-side')) el.scrollTop = 0;
    // What comes out can need another line: the picture ends above it
    measure();
    beside();
    if (still.matches || quiet) {
      place = u(step);
      for (const w of words) Object.assign(w, { u: wordLevel(w), angle: w.goal });
    } else if (moved) {
      if (!playing) flights = [];
      send(step);
    }
    label();
    onStep(step);
    wake();
  }

  function tick(now) {
    frame = 0;
    if (!canvas.isConnected) return stop();
    if (!shown || !size) return undefined;
    const dt = Math.min(50, now - (last || now));
    last = now;
    const calm = still.matches;
    speed = mix(speed, playing && !calm ? 0.75 : 0, 1 - 0.998 ** dt);
    turn += (speed * dt) / 1000;
    if (!calm) for (const x of grains) x.u = (x.u + (dt / 1000) * speed * (0.05 + 0.13 * x.u)) % 1;
    const ease = calm ? 1 : 1 - 0.9965 ** dt;
    place = mix(place, u(step), ease);
    let moving = Math.abs(place - u(step)) > 0.0008;
    for (const w of words) {
      const to = wordLevel(w);
      w.u = mix(w.u, to, calm ? 1 : 1 - 0.9975 ** dt);
      w.angle = mix(w.angle, w.goal, calm ? 1 : 1 - 0.9975 ** dt);
      if (Math.abs(w.u - to) > 0.002 || Math.abs(w.angle - w.goal) > 0.01) moving = true;
    }
    for (const f of flights) f.t += dt;
    flights = flights.filter((f) => f.t < f.wait + f.long);
    // While something in it is read or used, it waits
    if (playing && !box.querySelector('[data-flow-side]:hover, [data-flow-side]:focus-within')) {
      left -= dt;
      if (left <= 0) {
        if (step >= n - 1) {
          playing = false;
          label();
        } else go(step + 1);
      }
    }
    if (draw()) moving = true;
    if (playing || moving || flights.length || speed > 0.012 || drag) wake();
    else last = 0;
    return undefined;
  }
  function wake() {
    if (!frame && shown) frame = requestAnimationFrame(tick);
  }

  const resized = new ResizeObserver(() => {
    measure();
    if (step >= 0) beside();
    wake();
  });
  const seen = new IntersectionObserver(([e]) => {
    const first = !shown && step < 0;
    shown = e.isIntersecting;
    last = 0;
    if (!shown) return;
    if (first) start();
    wake();
  }, { threshold: 0.2 });
  const recolor = () => {
    measure();
    wake();
  };
  function stop() {
    cancelAnimationFrame(frame);
    resized.disconnect();
    seen.disconnect();
    dark.removeEventListener('change', recolor);
  }
  function start() {
    playing = at === null && !still.matches && n > 1;
    go(at ?? 0, { quiet: at !== null });
    label();
  }

  // Whoever opens a file or a note there, or marks a line, is reading: it stops until Play
  box.addEventListener('pointerdown', (e) => {
    if (!playing || !e.target.closest('[data-flow-side]')) return;
    playing = false;
    label();
  });
  box.addEventListener('click', (e) => {
    // A long note that opens needs the room above it
    if (e.target.closest('[data-note-more]')) requestAnimationFrame(beside);
    const what = e.target.closest('[data-flow]')?.dataset.flow;
    if (!what) return;
    if (what === 'play') {
      playing = !playing;
      if (playing && step >= n - 1) go(0);
      label();
      wake();
    } else {
      playing = false;
      go(step + (what === 'next' ? 1 : -1));
    }
  });
  range.addEventListener('input', () => {
    playing = false;
    go(Number(range.value) - 1);
  });
  // Dragged, it turns; clicked, it goes to the ring that is nearest
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, turn, pitch, far: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
    if (Math.hypot(dx, dy) > 4) drag.far = true;
    if (!drag.far) return;
    turn = drag.turn - dx / 130;
    pitch = clamp(drag.pitch + dy / 260, 0.12, 0.8);
    measure();
    beside();
    wake();
  });
  canvas.addEventListener('pointerup', (e) => {
    const was = drag;
    drag = null;
    if (!was || was.far || !size) return;
    const area = canvas.getBoundingClientRect();
    const [x, y] = [e.clientX - area.left, e.clientY - area.top];
    const k = ringNear(x, y);
    if (k === null) return;
    playing = false;
    go(k);
  });
  canvas.addEventListener('pointercancel', () => {
    drag = null;
  });
  dark.addEventListener('change', recolor);
  resized.observe(box);
  seen.observe(canvas);
  measure();
  return { stop };
}
