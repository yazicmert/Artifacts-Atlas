/**
 * The opened prompt as a vortex one goes down through, in the Network view: each ring is a step of
 * the record, in order, and one step at a time stands in front of it. In the middle what the AI
 * wrote or thought there, on the left what it had for it (files, skills, the thought before), on
 * the right what it changed then, and above it the prompt, with the words that came up again.
 *
 * It is a picture of the record, not of the model, and says so: a ring stands for a step that is
 * recorded and a thick one for a step that changed files. Nothing in it means more than that. What
 * stands in front comes from network-reasoning.js; this file only draws, and keeps nothing.
 *
 * Drawn on a canvas in shades of the ink, without a library. It moves only from one step to the
 * next, so that nothing moves while one reads, and not at all where less motion is asked for.
 */
const TAU = Math.PI * 2;
/** More steps than this are too many to pick by their dots: a slider stands there instead. */
export const MAX_DOTS = 24;
/** How many rings above and below are drawn: further away they are only lines on lines. */
const ABOVE = 2.4;
const BELOW = 14;
const STRANDS = 16;

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mix = (a, b, k) => a + (b - a) * k;

/** How large a ring is, `d` steps below the one it is at (above it: less than 0). */
export const sizeAt = (d) => 0.74 ** d;
/** Where it lies: from the ring it is at, the ones below come closer together towards `low`, the passed ones rise towards the viewer. */
export const heightAt = (d, { at, low }) => at + (d > 0 ? (1 - sizeAt(d)) * (low - at) : (1 - sizeAt(d)) * at * 0.9);

/** How long a step stays when it plays: longer for more to read. In milliseconds. */
export const stayFor = (letters) => clamp(2200 + letters * 28, 2600, 14000);

export const vortexHtml = (n) => {
  const dots = n <= MAX_DOTS;
  const pick = dots
    ? `<span class="net-flow-track" data-flow-track></span>`
    : `<input type="range" min="1" max="${n}" value="1" step="1" aria-label="Step" data-flow-pick>`;
  return `<div class="net-flow${dots ? '' : ' has-many'}" data-vortex>
  <canvas aria-hidden="true"></canvas>
  <div class="net-flow-asked"><h4>Your prompt</h4><p data-flow-asked></p></div>
  <div class="net-flow-side is-had" data-flow-had></div>
  <div class="net-flow-card" data-flow-got tabindex="0" role="group" aria-label="What it wrote or thought"></div>
  <div class="net-flow-side is-did" data-flow-out></div>
  <div class="net-flow-tools">
    <span${n > 1 ? '' : ' hidden'}><button type="button" class="chip-btn" data-flow="play">Play</button></span>
    <span class="net-flow-mid"${n > 1 ? '' : ' hidden'}><button type="button" class="chip-btn" data-flow="back" aria-label="Step before"><span aria-hidden="true">‹</span></button>
    ${pick}
    <button type="button" class="chip-btn" data-flow="next" aria-label="Next step"><span aria-hidden="true">›</span></button></span>
    <span class="net-meta" data-flow-at aria-live="polite"></span>
  </div>
</div>`;
};

/**
 * Starts the picture in `box`.
 * @param {{steps: {changed: boolean, letters: number}[], at: number, panels: Function,
 *   onStep: Function}} how `panels(k)` is what stands at step `k` (stepPanels)
 * @returns {{stop: Function}}
 */
export function mountVortex(box, { steps, at = 0, panels, onStep = () => {} }) {
  const n = steps.length;
  const $ = (q) => box.querySelector(q);
  const canvas = $('canvas');
  const g = canvas.getContext('2d');
  const [askedBox, hadBox, card, outBox, where, play, track, pick] = ['[data-flow-asked]', '[data-flow-had]', '[data-flow-got]', '[data-flow-out]', '[data-flow-at]', '[data-flow="play"]', '[data-flow-track]', '[data-flow-pick]'].map($);
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  let step = -1;
  let pos = 0;
  let frame = 0;
  let last = 0;
  let playing = false;
  let left = 0;
  let alive = true;
  let seen = true;
  let looked = false;

  if (track) track.innerHTML = steps.map((s, k) => `<button type="button" data-go="${k}"${s.changed ? ' class="is-did"' : ''} aria-label="Step ${k + 1} of ${n}${s.changed ? ', changed files' : ''}"></button>`).join('');

  function draw() {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const [w, h] = [Math.round(r.width * ratio), Math.round(r.height * ratio)];
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, r.width, r.height);
    // Behind the card where there is room beside it, else in a place of its own above it
    const c = card.getBoundingClientRect();
    const own = c.top >= r.bottom - 1;
    const cx = own ? r.width / 2 : c.left + c.width / 2 - r.left;
    const cy = own ? r.height * 0.4 : c.top + c.height / 2 - r.top;
    const R = own ? Math.min(r.width * 0.4, 210) : c.width / 2 + 34;
    const flat = own ? 0.2 : 0.26;
    const look = { at: cy, low: own ? r.height * 1.05 : cy + (r.height - cy) * 1.12 };
    const point = (d, a) => [cx + Math.cos(a) * R * sizeAt(d), heightAt(d, look) + Math.sin(a) * R * sizeAt(d) * flat];
    g.strokeStyle = getComputedStyle(box).getPropertyValue('--ink').trim();
    // Its wall, only the near side of it, fading out at both ends
    const end = Math.min(BELOW, n - 0.4 - pos);
    const top = -3.2;
    for (let s = 0; s < STRANDS; s += 1) {
      let before = null;
      for (let i = 0; i <= 110; i += 1) {
        const d = top + ((end - top) * i) / 110;
        const angle = (TAU * s) / STRANDS + (d + pos) * 0.55;
        const now = Math.sin(angle) > 0 ? point(d, angle) : null;
        if (now && before) {
          g.globalAlpha = 0.13 * Math.sin(angle) * clamp((end - d) * 1.2, 0, 1) * clamp((d - top) / 2, 0, 1);
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(...before);
          g.lineTo(...now);
          g.stroke();
        }
        before = now;
      }
    }
    for (let k = Math.max(0, Math.ceil(pos - ABOVE)); k < Math.min(n, pos + BELOW); k += 1) {
      const d = k - pos;
      const near = Math.max(0, 1 - Math.abs(d));
      g.globalAlpha = mix(d < 0 ? 0.1 : 0.2, 0.85, near);
      g.lineWidth = mix(steps[k].changed ? 2.2 : 1, steps[k].changed ? 3 : 1.8, near);
      g.beginPath();
      g.ellipse(cx, heightAt(d, look), R * sizeAt(d), R * sizeAt(d) * flat, 0, 0, TAU);
      g.stroke();
    }
    // What it looked at goes in, what it changed comes out
    const a = hadBox.getBoundingClientRect();
    const b = outBox.getBoundingClientRect();
    if (!own && a.right < c.left) {
      const arrow = (x0, x1) => {
        g.beginPath();
        g.moveTo(x0, cy);
        g.lineTo(x1, cy);
        g.moveTo(x1 - 5, cy - 4);
        g.lineTo(x1, cy);
        g.lineTo(x1 - 5, cy + 4);
        g.stroke();
      };
      g.globalAlpha = 0.45 * (1 - Math.min(1, Math.abs(pos - step) * 3));
      g.lineWidth = 1.2;
      if (looked) arrow(a.right - r.left - 12, c.left - r.left - 6);
      if (steps[step]?.changed) arrow(c.right - r.left + 6, b.left - r.left + 12);
    }
    g.globalAlpha = 1;
  }

  const tell = () => {
    play.textContent = playing ? 'Pause' : step >= n - 1 && n > 1 ? 'Play Again' : 'Play';
  };

  function go(k) {
    const to = clamp(k, 0, n - 1);
    if (to === step) return;
    // A button in what is replaced gives the keyboard's place to the card
    const held = [askedBox, hadBox, card, outBox].some((el) => el !== document.activeElement && el.contains(document.activeElement));
    const first = step < 0;
    step = to;
    const p = panels(step);
    looked = p.looked;
    askedBox.innerHTML = p.asked;
    hadBox.innerHTML = p.had;
    card.innerHTML = p.got;
    outBox.innerHTML = p.out;
    outBox.classList.toggle('is-empty', !p.changed);
    where.textContent = p.label;
    for (const el of [card, hadBox, outBox]) el.scrollTop = 0;
    // Of a long prompt the part is shown that came up here, without moving the page
    const lit = askedBox.querySelector('mark');
    if (lit) askedBox.scrollTop = Math.max(0, lit.offsetTop - askedBox.clientHeight / 2 + lit.offsetHeight / 2);
    for (const el of track?.children || []) {
      const j = Number(el.dataset.go);
      el.classList.toggle('is-past', j < step);
      if (j === step) el.setAttribute('aria-current', 'step');
      else el.removeAttribute('aria-current');
    }
    if (pick) {
      pick.value = String(step + 1);
      pick.setAttribute('aria-valuetext', p.label);
    }
    if (held) card.focus({ preventScroll: true });
    if (!first && !still.matches) for (const el of [card, hadBox, outBox]) el.animate([{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: el === card ? 100 : 200, easing: 'ease-out', fill: 'backwards' });
    left = stayFor(steps[step].letters);
    tell();
    onStep(step);
    wake();
  }

  /** One is reading: the pointer rests on a text, or the keyboard is in it. */
  const reads = () => [askedBox, card, hadBox, outBox].some((el) => el.matches(':hover') || el.contains(document.activeElement));

  function tick(now) {
    frame = 0;
    if (!alive) return;
    if (!canvas.isConnected) return stop();
    const dt = Math.min(50, now - (last || now));
    last = now;
    pos = still.matches ? step : mix(pos, step, 1 - 0.994 ** dt);
    if (Math.abs(pos - step) < 0.002) pos = step;
    draw();
    if (playing && !reads()) {
      left -= dt;
      if (left <= 0) {
        if (step < n - 1) go(step + 1);
        if (step >= n - 1) playing = false;
        tell();
      }
    }
    if (seen && (pos !== step || playing)) wake();
    else last = 0;
  }
  function wake() {
    if (!frame && alive) frame = requestAnimationFrame(tick);
  }

  const move = (k) => {
    playing = false;
    go(k);
    tell();
  };
  const clicked = (e) => {
    const jump = e.target.closest('[data-go]');
    const what = e.target.closest('[data-flow]')?.dataset.flow;
    if (jump) move(Number(jump.dataset.go));
    else if (what === 'play') {
      playing = !playing;
      if (playing && step >= n - 1) go(0);
      tell();
      wake();
    } else if (what) move(step + (what === 'next' ? 1 : -1));
  };
  const keyed = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target.matches('input')) return;
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    move(step + by);
  };
  const picked = () => move(Number(pick.value) - 1);
  box.addEventListener('click', clicked);
  box.addEventListener('keydown', keyed);
  pick?.addEventListener('input', picked);
  dark.addEventListener('change', wake);
  const resized = new ResizeObserver(wake);
  for (const el of [box, card]) resized.observe(el);
  const sight = new IntersectionObserver(([e]) => {
    seen = e.isIntersecting;
    if (seen) wake();
  });
  sight.observe(box);
  function stop() {
    alive = false;
    cancelAnimationFrame(frame);
    resized.disconnect();
    sight.disconnect();
    dark.removeEventListener('change', wake);
  }
  go(at);
  pos = step;
  return { stop };
}
