/** The change shown beside the view (change-panel.js): which one a place stands for, and showing it. */
import { createChangePanel, sideFor } from '../change-panel.js';
import { createChangeView } from '../change-view.js';
import { historySteps } from '../file-history.js';
import { resumeButton, undoOfChange } from '../network-continue.js';
import { storyNote } from './notes.js';
import { base, fileHead, promptRow, sessionOf } from './rows.js';
import { fileStory } from './stories.js';
import { clock, rangeText } from './words.js';

/** A file's changes, first to last, worked out once for the data shown. */
export function stepsOf({ net, steps }, file) {
  if (!steps.has(file)) steps.set(file, historySteps(net, file, fileStory(net, file)).steps);
  return steps.get(file);
}

/** All one prompt did to a file, also when its story tells it in parts. */
function wholeStep(view, file, prompt) {
  const own = stepsOf(view, file).filter((s) => s.prompt === prompt);
  const last = own.findLast((s) => s.link) || own.at(-1);
  if (!last || last.until === undefined) return last || null;
  const link = view.net.prompts[prompt].files.find((l) => l.file === file && l.changed);
  return { ...last, link, until: undefined, again: false, ends: true };
}

/** In a stretch of the story: the last change made there. */
function stepInScene(view, file, el) {
  if (view.focus || view.query || view.tab !== 'story') return null;
  const scene = view.story.scenes[el.closest('.net-scene')?.dataset.scene];
  if (!scene) return null;
  const isInTime = (s) => s.until === undefined || (s.at >= scene.from && s.at <= scene.to);
  return stepsOf(view, file).findLast((s) => scene.entries.some((e) => e.prompt === s.prompt) && isInTime(s));
}

function latestStep(view, file) {
  const all = stepsOf(view, file);
  return all.findLast((s) => s.link) || all.at(-1);
}

/**
 * The change a place in the view stands for: of the prompt it is about, else the file's latest.
 * Only a file, its lines or a change stand for one; a prompt leads to its own page. A file
 * nothing here changed has none (null).
 */
export function targetOf(view, at) {
  const { net, focus, root } = view;
  const el = at.closest?.('[data-change], [data-file], .net-file[data-history], [data-line-of]');
  if (!net || !el || !root.contains(el)) return null;
  const { change, changeFile, atStep, lineOf } = el.dataset;
  const prompt = change ?? lineOf;
  const file = Number(changeFile ?? el.dataset.file ?? el.dataset.history ?? focus.index);
  let step;
  if (atStep !== undefined) step = stepsOf(view, file)[Number(atStep)];
  else if (prompt !== undefined) step = wholeStep(view, file, Number(prompt));
  else step = (focus?.kind === 'prompt' ? wholeStep(view, file, focus.index) : stepInScene(view, file, el)) || latestStep(view, file);
  return step ? { net, file, step } : null;
}

/** Marks the places in the view that stand for the change that is shown. */
export function mark(view) {
  const { panel, root } = view;
  for (const el of root.querySelectorAll('[data-change], .net-row[data-file], .net-file[data-history], .net-line-strip [data-line-of]')) {
    const target = panel.shown() ? targetOf(view, el) : null;
    const on = Boolean(target) && panel.shows(target);
    if (el.dataset.change !== undefined) el.setAttribute('aria-pressed', String(on));
    else el.classList.toggle('is-shown', on);
  }
}

/** A change that is clicked stays beside the view; clicked again, it goes. */
export function pressChange(view, el) {
  const { panel } = view;
  const target = targetOf(view, el);
  if (!target) return;
  if (panel.kept() && panel.shows(target)) return void panel.clear();
  // The view gets narrower: what was clicked stays where it is
  const { top } = el.getBoundingClientRect();
  panel.show(target, { keep: true, at: el });
  view.stage()?.scrollBy(0, el.getBoundingClientRect().top - top);
}

/** Closed with a key or its button: the focus goes back to what stands for the change. */
export function closePreview({ root, preview, panel }) {
  const place = root.querySelector('[data-change][aria-pressed="true"], .is-shown, [data-step][aria-current="step"]');
  const hadFocus = preview.contains(document.activeElement);
  panel.clear();
  if (hadFocus) (place || root.querySelector('[data-back], [data-view]'))?.focus({ preventScroll: true });
}

/** Under a change: its chat again, and whether the app's undo would leave it. */
function underChange(view, net, { prompt, link }) {
  const p = prompt === null ? null : net.prompts[prompt];
  const session = p && sessionOf({ net }, p);
  if (!session) return '';
  const undo = undoOfChange(link, session.undo, net.apps[p.app].name);
  const again = resumeButton(session, prompt);
  return `${undo ? `<p class="net-meta net-undo">${view.escapeHtml(undo)}</p>` : ''}${again ? `<div class="net-preview-resume">${again}<div class="net-resume-said" role="status"></div></div>` : ''}`;
}

/** Where the words of a row are: a row can be as wide as the view. */
function textBox(el) {
  const range = document.createRange();
  range.selectNodeContents(el.querySelector('.net-name') || el);
  return range.getBoundingClientRect();
}

export function createPreview(view) {
  const { preview, escapeHtml, plural, loadChange, onPreview, onWider } = view;
  view.changeView = createChangeView({ root: preview, escapeHtml, plural });
  return createChangePanel({
    root: preview,
    loadChange,
    changeView: view.changeView,
    escapeHtml,
    onWider,
    words: {
      head: (file) => fileHead(view, file),
      promptRow: (prompt, options) => promptRow(view, prompt, options),
      note: (step) => storyNote(view.net, step),
      range: rangeText,
      clock,
      name: (file) => base(view, file),
      appName: (net, step) => net.apps[step.app].name,
      on: (net, step) => underChange(view, net, step)
    },
    onShown: (now, { kept, at }) => {
      mark(view);
      if (!now) view.history.closed();
      onPreview(now && { kept, side: (pane, width) => (at ? sideFor(textBox(at), pane, width) : 'right') });
    }
  });
}
