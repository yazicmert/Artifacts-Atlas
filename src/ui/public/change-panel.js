/**
 * The Network view's Preview, beside the view where the details of a file are elsewhere: the
 * lines one prompt changed in one file, as they were then. It shows the change the user clicks,
 * or the one the pointer rests on: one at a time, read then, and gone when another is shown or
 * the view is left (AGENTS.md rule 6). Passing over a file reads nothing.
 */
import { changesWithin, createStepReader, placeOfStep } from './file-history.js';

/** How long the pointer rests on a file before its change is read. */
export const REST_MS = 350;

/** The lines of a step in the file as it was after it, in words. `range` words line ranges. */
export function placeText(place, range) {
  const of = place.length === null ? '' : ` of ${place.length.toLocaleString('en-US')}`;
  const end = place.length === null ? ' How long the file was is not recorded.' : '';
  if (!place.spans.length) return `It only took lines out, at ${range(place.cuts.map((c) => [c, c]))}${of}.${end}`;
  const said = range(place.spans);
  return `${said[0].toUpperCase()}${said.slice(1)}${of} ${said.startsWith('line ') ? 'was' : 'were'} this prompt's after this step.${end}`;
}

const keyOf = ({ file, step }) => `${file}|${step.prompt}|${step.until === undefined ? '' : step.at}|${step.why || ''}`;

/**
 * @param {object} words what it shares with the view: `promptRow(prompt, options)`, `note(step)`,
 *   `head(file)`, `range(ranges)`, `clock(time)`, `name(file)`, `appName(net, step)`,
 *   `on(net, step)`: what stands under the change
 * @param {Function} onShown called with what is shown now ({ net, file, step } or null)
 * @param {Function} onWider called with whether the user wants the place wider
 */
export function createChangePanel({ root, loadChange, changeView, escapeHtml, words, onShown = () => {}, onWider = () => {}, rest = REST_MS }) {
  const reader = createStepReader(loadChange || (async () => null));
  let now = null;
  let kept = false;
  let wide = false;
  let timer = null;

  const quiet = (text) => `<p class="insight-quiet">${escapeHtml(text)}</p>`;
  const WHY = {
    tried: () => 'This try ended with an error, so it changed nothing to show.',
    'not-allowed': (name) => `What ${name} changed here is not shown, since its prompts are not.`,
    none: () => 'No prompt here changed this file, so there is no change to show.',
    'no-record': () => 'The record of this change could not be found any more.'
  };

  /** The file as a strip, first line to last, and where this step's lines are in it. */
  function whereHtml({ net, file, step }) {
    if (!net.files[file].moments || step.why) return '';
    const m = placeOfStep(net, file, step);
    if (!m) return '';
    const at = (line) => `${((line - 1) / m.total) * 100}%`;
    return `<div class="net-where"><div class="net-where-track" aria-hidden="true"><div class="net-where-file${m.length === null ? ' is-open' : ''}" style="width:${(m.total / m.longest) * 100}%">${m.spans.map(([a, b]) => `<i style="left:${at(a)};width:${((b - a + 1) / m.total) * 100}%"></i>`).join('')}${m.cuts.map((c) => `<i class="is-cut" style="left:${at(c)}"></i>`).join('')}</div></div><p class="net-meta">${escapeHtml(placeText(m, words.range))}</p></div>`;
  }

  function draw() {
    if (!now) {
      root.innerHTML = `<h3 class="inspector-title">Preview</h3>${quiet('Click a file, or rest the pointer on it, to see the lines a prompt changed in it, as they were then.')}`;
      return;
    }
    const { net, file, step } = now;
    const more = `<span class="net-code-tools"><button type="button" class="chip-btn" data-file="${file}">Its Story</button>${net.files[file].changedBy > 1 && step.prompt !== null ? '<button type="button" class="chip-btn" data-history>File History</button>' : ''}</span>`;
    root.innerHTML = `<div class="net-preview-head"><h3 class="inspector-title">Preview</h3><span class="net-code-tools"><button type="button" class="chip-btn" data-keep aria-pressed="${kept}" title="The pointer changes nothing here while it is kept">Keep Open</button><button type="button" class="chip-btn net-wider" data-wider aria-pressed="${wide}">Wider</button></span></div>
      <div class="net-preview-file">${words.head(file)}${more}</div>${step.prompt === null ? '' : words.promptRow(step.prompt, { note: words.note(step) })}${whereHtml(now)}
      <div class="net-preview-change">${step.why ? quiet(WHY[step.why](step.why === 'not-allowed' ? words.appName(net, step) : '')) : quiet('Reading the record…')}</div>${words.on?.(net, step) || ''}<p class="sr-only" role="status"></p>`;
  }

  /** Shows a change: { net, file, step }, a step as historySteps gives it. */
  function show(target, { keep = false, wait = 0 } = {}) {
    clearTimeout(timer);
    const same = now && keyOf(now) === keyOf(target) && now.net === target.net;
    if (keep !== kept) {
      kept = keep;
      root.querySelector('[data-keep]')?.setAttribute('aria-pressed', String(kept));
    }
    if (same) return;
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
    onShown(now);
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
      changeView.show(box, { ...got, changes: changesWithin(got.changes, step.until === undefined ? null : step.at, step.until) }, words.name(file), words.clock);
      const said = root.querySelector('[role="status"].sr-only');
      if (said) said.textContent = `Preview shows the change of ${words.name(file)}.`;
    }, wait);
  }

  function clear() {
    clearTimeout(timer);
    reader.leave();
    now = null;
    kept = false;
    draw();
    onShown(null);
  }

  return {
    show,
    clear,
    /** The pointer is on a change (null: on none): shown once it rests there, unless one is kept. */
    point(target) {
      clearTimeout(timer);
      if (!target || kept) return;
      timer = setTimeout(() => show(target), rest);
    },
    /** Another page of the view: what is shown stays, and the pointer may change it again. */
    release() {
      clearTimeout(timer);
      if (kept) this.keep(false);
    },
    keep(on = !kept) {
      kept = on;
      root.querySelector('[data-keep]')?.setAttribute('aria-pressed', String(kept));
    },
    wider() {
      wide = !wide;
      root.querySelector('[data-wider]')?.setAttribute('aria-pressed', String(wide));
      onWider(wide);
    },
    shown: () => now,
    shows: (target) => Boolean(now) && keyOf(now) === keyOf(target)
  };
}
