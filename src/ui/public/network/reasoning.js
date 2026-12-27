/** How it got there, on the page of one prompt: read when it opens, and gone when it is left (AGENTS.md rule 6). */
import { markedHtml, momentsOf, reasoningHtml, stepPanels } from '../network-reasoning.js';
import { mountVortex } from '../network-vortex.js';
import { drawLinks } from './links.js';
import { mark } from './preview.js';
import { base, changeChip, fileChip, quiet, title } from './rows.js';
import { skillChip } from './skills.js';

/** The file of the network one of the steps names: by its key, or by its name when only one of this prompt's files has it. */
function fileOfStep(view, p, f) {
  const byKey = f.key ? view.net.files.findIndex((x) => x.key === f.key) : -1;
  if (byKey >= 0) return byKey;
  const same = p.files.filter((l) => base(view, l.file) === f.name);
  return same.length === 1 ? same[0].file : -1;
}

/** Draws a file of the steps: a button where the network has it, which shows the change where the prompt made one. */
function stepChip(view, prompt) {
  const p = view.net.prompts[prompt];
  return (f, changed) => {
    const label = view.escapeHtml(f.name);
    const i = fileOfStep(view, p, f);
    if (i < 0) return `<span class="net-reason-file">${label}</span>`;
    const isOwn = changed && view.loadChange && view.net.files[i].key && p.files.some((l) => l.file === i && l.changed);
    return isOwn ? changeChip(view, prompt, i, { label }) : fileChip(view, i, { label });
  };
}

function bodyHtml(view, i) {
  const { net, reasoning, whole, escapeHtml } = view;
  if (reasoning?.failed) return quiet('Its record could not be read.');
  if (!reasoning?.value) return quiet('Reading its record…');
  return reasoningHtml(reasoning.value, { app: net.apps[net.prompts[i].app].name || 'The app', whole, listed: Boolean(reasoning.listed), escapeHtml, chip: stepChip(view, i) });
}

const isReadable = (view, i) => Boolean(view.loadReasoning) && !view.net.prompts[i].unread;

export const reasoningSection = (view, i) => (isReadable(view, i) ? `<section class="net-reason-section" data-reasoning>${title('How it got there')}<div>${bodyHtml(view, i)}</div></section>` : '');

/** The whole prompt, with the words that came up again; until it is read, its start. */
export function askedHtml({ net, reasoning, escapeHtml }, i) {
  const got = reasoning?.value?.prompt;
  if (!got?.text) return escapeHtml(net.prompts[i].text);
  return `${markedHtml(got.text, got.marks, escapeHtml)}${got.more ? ' …' : ''}`;
}

/** The picture goes with the texts it holds, as soon as the prompt is left. */
export function endVortex(view) {
  view.vortex?.stop();
  view.vortex = null;
}

/** The picture of its steps starts, or stands where it stood when the view is drawn again. */
function startVortex(view, i) {
  endVortex(view);
  const box = view.root.querySelector('[data-vortex]');
  const mine = view.reasoning;
  if (!box || !mine?.value) return;
  const { rows } = mine.value;
  const moments = momentsOf(rows);
  const words = { escapeHtml: view.escapeHtml, chip: stepChip(view, i), skill: (name) => skillChip(view, name) };
  const lettersOf = (m) => (rows[m.from].notes || []).reduce((sum, n) => sum + n.text.length, 0);
  view.vortex = mountVortex(box, {
    steps: moments.map((m) => ({ changed: m.did.length > 0, letters: lettersOf(m) })),
    at: mine.at ?? 0,
    panels: (k) => stepPanels(mine.value, moments, k, words),
    onStep: (k) => {
      mine.at = k;
      mark(view);
    }
  });
  box.parentElement.querySelector('.net-reason-list').addEventListener('toggle', (e) => {
    mine.listed = e.target.open;
  });
}

/** Draws something in the page; what the user reads below its top edge stays where it is. */
function keepInPlace(view, draw) {
  const stage = view.stage();
  const edge = stage?.getBoundingClientRect().top ?? 0;
  const read = [...view.root.children].find((el) => el.getBoundingClientRect().top >= edge);
  const top = read?.getBoundingClientRect().top;
  draw();
  if (read && stage?.scrollTop) stage.scrollTop += read.getBoundingClientRect().top - top;
}

/** Read for the prompt that is open, and only while it is. */
async function readReasoning(view, i) {
  const asked = { prompt: i, value: null, failed: false };
  view.reasoning = asked;
  const { sessionId, turn } = view.net.prompts[i];
  try {
    const value = await view.loadReasoning({ sessionId, turn });
    if (view.reasoning === asked) asked.value = value;
  } catch {
    asked.failed = true;
  }
  const isOpen = view.reasoning === asked && view.focus?.kind === 'prompt' && view.focus.index === i;
  const place = isOpen && view.root.querySelector('[data-reasoning] > div');
  if (!place) return;
  keepInPlace(view, () => {
    place.innerHTML = bodyHtml(view, i);
    view.root.querySelector('.net-asked .net-cell-text').innerHTML = askedHtml(view, i);
    startVortex(view, i);
  });
  mark(view);
  drawLinks(view);
}

/** After the page of a prompt is drawn. */
export function showReasoning(view, i) {
  if (!view.reasoning && isReadable(view, i)) readReasoning(view, i);
  else startVortex(view, i);
}
