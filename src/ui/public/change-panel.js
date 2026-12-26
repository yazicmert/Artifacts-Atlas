/**
 * The Network view's Preview: the lines one prompt changed in one file, as they were then. The
 * view has the whole window until a file is looked at. Where the pointer rests on one, it opens at
 * the side and goes when the pointer leaves; a click keeps it until it is closed. One change at a
 * time, read then, and gone when another is shown or it closes (AGENTS.md rule 6). Passing over a
 * file reads nothing.
 */
import { changesWithin, createStepReader, placeOfStep } from './file-history.js';

/** How long the pointer rests on a file before its change is read. */
export const REST_MS = 350;
/** How long it stays after the pointer left the file, so the way to it can be gone. */
export const LEAVE_MS = 450;

/** The side to open at, so that what the pointer is on stays in sight: left only where right covers it more. */
export function sideFor(text, pane, width) {
  const right = Math.max(0, text.right - (pane.right - width));
  const left = Math.max(0, pane.left + width - text.left);
  return left < right ? 'left' : 'right';
}

/** The lines of a step in the file as it was after it, in words. `range` words line ranges. */
export function placeText(place, range) {
  const of = place.length === null ? '' : ` of ${place.length.toLocaleString('en-US')}`;
  const end = place.length === null ? ' How long the file was is not recorded.' : '';
  if (place.near) return `It was made in ${range(place.near)}${of}. Which of them it changed is not recorded.${end}`;
  if (!place.spans.length) return `It only took lines out, at ${range(place.cuts.map((c) => [c, c]))}${of}.${end}`;
  const said = range(place.spans);
  return `${said[0].toUpperCase()}${said.slice(1)}${of} ${said.startsWith('line ') ? 'was' : 'were'} this prompt's after this step.${end}`;
}

const keyOf = ({ file, step }) => `${file}|${step.prompt}|${step.until === undefined ? '' : step.at}|${step.why || ''}`;

/**
 * @param {object} words what it shares with the view: `promptRow(prompt, options)`, `note(step)`,
 *   `head(file)`, `range(ranges)`, `clock(time)`, `name(file)`, `appName(net, step)`,
 *   `on(net, step)`: what stands under the change
 * @param {Function} onShown called with what is shown now ({ net, file, step } or null), and with
 *   whether it is kept and the place in the view it was opened from ({ kept, at })
 * @param {Function} onWider called with whether the user wants the place wider
 */
export function createChangePanel({ root, loadChange, changeView, escapeHtml, words, onShown = () => {}, onWider = () => {}, rest = REST_MS, leave = LEAVE_MS }) {
  const reader = createStepReader(loadChange || (async () => null));
  let now = null;
  let kept = false;
  let wide = false;
  let timer = null;
  let leaving = null;
  let from = null;

  const quiet = (text) => `<p class="insight-quiet">${escapeHtml(text)}</p>`;
  const WHY = {
    tried: () => 'This try ended with an error, so it changed nothing to show.',
    'not-allowed': (name) => `What ${name} changed here is not shown, since its prompts are not.`,
    'no-record': () => 'The record of this change could not be found any more.'
  };

  /** The file as a strip, first line to last, and where this step's lines are in it. */
  function whereHtml({ net, file, step }) {
    if (!net.files[file].moments || step.why) return '';
    const m = placeOfStep(net, file, step);
    if (!m) return '';
    const at = (line) => `${((line - 1) / m.total) * 100}%`;
    return `<div class="net-where"><div class="net-where-track" aria-hidden="true"><div class="net-where-file${m.length === null ? ' is-open' : ''}" style="width:${(m.total / m.longest) * 100}%">${m.spans.map(([a, b]) => `<i style="left:${at(a)};width:${((b - a + 1) / m.total) * 100}%"></i>`).join('')}${(m.near || []).map(([a, b]) => `<i class="is-near" style="left:${at(a)};width:${((b - a + 1) / m.total) * 100}%"></i>`).join('')}${m.cuts.map((c) => `<i class="is-cut" style="left:${at(c)}"></i>`).join('')}</div></div><p class="net-meta">${escapeHtml(placeText(m, words.range))}</p></div>`;
  }

  function draw() {
    if (!now) {
      root.innerHTML = '';
      return;
    }
    const { net, file, step } = now;
    const more = `<span class="net-code-tools"><button type="button" class="chip-btn" data-file="${file}">Its Story</button>${net.files[file].changedBy > 1 && step.prompt !== null ? '<button type="button" class="chip-btn" data-history>File History</button>' : ''}</span>`;
    root.innerHTML = `<div class="net-preview-head"><h3 class="inspector-title">Preview</h3><span class="net-code-tools"><button type="button" class="chip-btn" data-keep${kept ? ' hidden' : ''}>Keep Open</button><button type="button" class="chip-btn net-wider" data-wider aria-pressed="${wide}">Wider</button><button type="button" class="chip-btn" data-close>Close</button></span></div>
      <div class="net-preview-file">${words.head(file)}${more}</div>${step.prompt === null ? '' : words.promptRow(step.prompt, { note: words.note(step) })}${whereHtml(now)}
      <div class="net-preview-change">${step.why ? quiet(WHY[step.why](step.why === 'not-allowed' ? words.appName(net, step) : '')) : quiet('Reading the record…')}</div>${words.on?.(net, step) || ''}<p class="sr-only" role="status"></p>`;
  }

  const stay = () => {
    clearTimeout(timer);
    clearTimeout(leaving);
    leaving = null;
  };
  const isNow = (target) => Boolean(now) && now.net === target.net && keyOf(now) === keyOf(target);

  /** Shows a change: { net, file, step }, a step as historySteps gives it; `at` is the place it is opened from. */
  function show(target, { keep = false, wait = 0, at = null } = {}) {
    stay();
    from = at;
    if (isNow(target)) return void (keep && hold());
    kept = keep;
    const was = now?.file === target.file && now.net === target.net ? root.querySelector('.net-where-file')?.style.width : null;
    now = target;
    reader.leave();
    draw();
    root.closest('.provenance-inspector')?.scrollTo?.({ top: 0 });
    const strip = root.querySelector('.net-where-file');
    if (was && strip) {
      // The file grows or shrinks from how it was drawn before
      const to = strip.style.width;
      strip.style.width = was;
      strip.getBoundingClientRect();
      strip.style.width = to;
    }
    onShown(now, { kept, at });
    const { net, file, step } = target;
    if (step.why) return;
    const p = net.prompts[step.prompt];
    reader.open({ sessionId: p.sessionId, turn: p.turn, file: net.files[file].key }, (got) => {
      const box = root.querySelector('.net-preview-change');
      if (!box) return;
      if (!got) {
        box.innerHTML = quiet('The change could not be read. Open Network again to try once more.');
        return;
      }
      // One prompt told in parts: only the changes of this part
      changeView.show(box, { ...got, placed: Boolean(placeOfStep(net, file, step)), changes: changesWithin(got.changes, step.until === undefined ? null : step.at, step.until) }, words.name(file), words.clock);
      const said = root.querySelector('[role="status"].sr-only');
      if (said) said.textContent = `Preview shows the change of ${words.name(file)}.`;
    }, wait);
  }

  function clear() {
    stay();
    if (!now) return;
    reader.leave();
    now = null;
    kept = false;
    from = null;
    draw();
    onShown(null, { kept, at: null });
  }

  /** It stays until it is closed, or another is clicked. */
  function hold() {
    stay();
    if (!now || kept) return;
    kept = true;
    root.querySelector('[data-keep]')?.toggleAttribute('hidden', true);
    onShown(now, { kept, at: from });
  }

  return {
    show,
    clear,
    /**
     * The pointer is on a change (null: on none): shown once it rests there, and gone a moment
     * after it left. While one is kept the pointer changes nothing.
     */
    point(target, at = null) {
      clearTimeout(timer);
      if (kept) return;
      if (!target) {
        if (now) leaving ??= setTimeout(clear, leave);
        return;
      }
      stay();
      if (!isNow(target)) timer = setTimeout(() => show(target, { at }), rest);
    },
    /** The pointer is on the Preview itself. */
    stay,
    keep: hold,
    kept: () => kept,
    wider() {
      wide = !wide;
      root.querySelector('[data-wider]')?.setAttribute('aria-pressed', String(wide));
      onWider(wide);
    },
    shown: () => now,
    shows: (target) => Boolean(now) && keyOf(now) === keyOf(target)
  };
}
