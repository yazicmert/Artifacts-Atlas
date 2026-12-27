/** The pointer and the keys over the Network view: what lights up, and what the Preview opens for. */
import { sayColumn } from './knowledge.js';
import { lightLines, sayLine } from './line-strip.js';
import { light } from './links.js';
import { goBack } from './pages.js';
import { press, pressInPreview } from './presses.js';
import { closePreview, targetOf } from './preview.js';

/** Lights what the row under the pointer or with the focus is linked to. */
function lightAround(view, { target }) {
  light(view, target.closest?.('.net-overview .net-row') || null);
  // A prompt of a file's story shows its lines in the strip above
  if (!target.closest?.('.net-line-strip')) lightLines(view, target.closest?.('.net-story [data-prompt], .net-line-said [data-prompt]')?.dataset.prompt ?? null);
}

function lightNothing(view) {
  light(view, null);
  lightLines(view, null);
}

function pointAtLine(view, { target, clientX }) {
  const strip = target.closest?.('.net-line-strip');
  if (strip) sayLine(view, strip, clientX);
}

/** The change of what the pointer rests on opens at the side; a page that moves under it asks for nothing. */
function followPointer(view) {
  let under = null;
  let where = '';
  view.root.addEventListener('pointermove', (e) => {
    const here = `${e.clientX},${e.clientY}`;
    if (e.pointerType === 'touch' || here === where) return;
    where = here;
    const el = e.target.closest('button, [data-line-of]');
    if (el === under) return;
    under = el;
    view.panel.point(el && targetOf(view, el), el);
  });
  view.root.addEventListener('pointerleave', () => {
    under = null;
    view.panel.point(null);
  });
}

function bindRoot(view) {
  const { root } = view;
  const on = (type, handle) => root.addEventListener(type, (e) => handle(view, e));
  on('click', press);
  on('pointerover', lightAround);
  on('pointerover', (_, e) => sayColumn(view, e.target));
  on('pointermove', pointAtLine);
  on('pointerdown', pointAtLine);
  on('focusin', lightAround);
  on('focusout', lightNothing);
  followPointer(view);
  on('pointerleave', lightNothing);
  on('keydown', (_, e) => {
    if (e.key === 'Escape' && (view.panel.shown() || view.focus)) {
      e.stopPropagation();
      if (view.panel.shown()) closePreview(view);
      else goBack(view);
    } else if (view.focus?.kind === 'history' && view.history.key(e)) e.preventDefault();
  });
}

/** The Preview stays while the pointer is on it. */
function bindPreview(view) {
  const { preview, panel } = view;
  const place = preview.closest('.provenance-inspector') || preview;
  place.addEventListener('pointerenter', () => panel.stay());
  place.addEventListener('pointerleave', () => panel.point(null));
  place.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !panel.shown()) return;
    e.stopPropagation();
    closePreview(view);
  });
  preview.addEventListener('click', (e) => pressInPreview(view, e));
}

export function bindPointer(view) {
  bindRoot(view);
  bindPreview(view);
}
