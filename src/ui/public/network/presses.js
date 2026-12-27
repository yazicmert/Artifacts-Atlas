/** What a button of the Network view does, by the attribute it carries. */
import { STORY_FILES } from './between-apps.js';
import { TOP_FILES } from './figures.js';
import { columnAt } from './knowledge.js';
import { goBack, openPage, render } from './pages.js';
import { closePreview, pressChange, stepsOf, targetOf } from './preview.js';
import { sessionOf } from './rows.js';
import { copyResume } from '../network-continue.js';
import { LATEST_ROWS } from '../network-latest.js';

/** The command of the chat a prompt is in, copied and shown beside its button. */
function pressResume(view, el) {
  const p = view.net.prompts[Number(el.dataset.resume)];
  const box = el.closest('.net-resume, .net-preview-resume').querySelector('.net-resume-said');
  return copyResume({ session: sessionOf(view, p), project: p.project, box, escapeHtml: view.escapeHtml });
}

/** The lists a button shows whole stand in one of these; its rows by the list's name. */
const LISTS = '.net-knew, .net-results section, .net-skills, .net-handed';
const LIST_ROWS = { files: '.net-file', skills: '.net-skill', prompts: '.net-prompt', quiet: '.net-hub' };

/** Shows a list whole, and the focus goes to the first row that was not there. */
function showList(view, el) {
  const key = el.dataset.found;
  const rowsOf = (list) => list?.querySelectorAll(LIST_ROWS[key] || '.net-latest-item') || [];
  const lists = () => [...view.root.querySelectorAll(LISTS)];
  const list = el.closest(LISTS);
  const nth = lists().indexOf(list);
  const shown = rowsOf(list).length;
  view.wholeLists.add(key);
  render(view);
  const next = rowsOf(lists()[nth])[shown];
  (next?.querySelector('button') || next)?.focus();
}

function showTab(view, el) {
  view.tab = el.dataset.view;
  view.panel.clear();
  render(view, { focusRow: `[data-view="${view.tab}"]` });
}

function showUnfinished(view) {
  view.openOnly = !view.openOnly;
  view.latestRows = LATEST_ROWS;
  render(view, { focusRow: '[data-unfinished]' });
}

function showOlder(view) {
  const rows = () => view.root.querySelectorAll('.net-latest-item .net-row');
  const items = view.root.querySelectorAll('.net-latest-item').length;
  view.latestRows += LATEST_ROWS;
  render(view);
  rows()[items]?.focus();
}

function showFigure(view, el) {
  const { figure } = el.dataset;
  view.figure = view.figure === figure ? null : figure;
  view.allTop = false;
  render(view, { focusRow: `[data-figure="${figure}"]` });
}

/** All that is left out of a prompt's or file's page. It stands above and below, so the page stays where it was. */
function showWhole(view) {
  const top = view.stage()?.scrollTop || 0;
  view.whole = true;
  render(view);
  // The button is gone
  view.root.querySelector('[data-back]')?.focus({ preventScroll: true });
  view.stage()?.scrollTo({ top });
}

function showPage(view, el) {
  view.page = Number(el.dataset.page);
  render(view);
  const [first, stage] = [view.root.querySelector('.net-overview'), view.stage()];
  if (first && stage) stage.scrollTop += first.getBoundingClientRect().top - stage.getBoundingClientRect().top - 12;
  first?.querySelector('.net-prompt')?.focus({ preventScroll: true });
}

function moreHistory(view) {
  const files = view.root.querySelectorAll('.net-history-files .net-row').length;
  view.history.more();
  render(view, { focusRow: `.net-history-files .net-row:nth-of-type(${files + 1})` });
}

/** A file that is opened has its change beside its story. */
function openFile(view, el) {
  const target = targetOf(view, el);
  if (target) view.panel.show(target, { keep: true });
  openPage(view, { kind: 'file', index: Number(el.dataset.file) }, Boolean(target));
}

const open = (kind, withPreview) => (view, el) => openPage(view, { kind, index: Number(el.dataset[kind]) }, withPreview);

/** Shows all of one list the view remembers by a name of its own. */
const showAllOf = (name, focusRow) => (view) => {
  view[name] = true;
  render(view, { focusRow });
};

/** The first of these a button has says what it does. */
const PRESSES = {
  resume: pressResume,
  change: pressChange,
  found: showList,
  allProjects: (view) => view.onAllProjects(),
  step: ({ history }, el) => history.go(Number(el.dataset.step)),
  stepBy: ({ history }, el) => history.go(history.at() + Number(el.dataset.stepBy)),
  history: open('history'),
  historyMore: moreHistory,
  back: (view) => goBack(view),
  out: (view) => goBack(view, true),
  view: showTab,
  unfinished: showUnfinished,
  older: showOlder,
  figure: showFigure,
  top: showAllOf('allTop', `.net-count:nth-of-type(${TOP_FILES + 1})`),
  scenes: showAllOf('allScenes', '.net-quote'),
  files: showAllOf('allFiles', `.net-turns:nth-of-type(${STORY_FILES + 1})`),
  all: showWhole,
  page: showPage,
  skill: open('skill'),
  prompt: open('prompt'),
  file: openFile
};

/** The history of the file in the Preview, at the step that is shown there. */
function openShownHistory(view) {
  const { file, step } = view.panel.shown();
  const at = stepsOf(view, file).findIndex((s) => s.prompt === step.prompt && (step.until === undefined || s.at === step.at));
  openPage(view, { kind: 'history', index: file, at: Math.max(0, at) }, true);
}

function widenPreview({ panel }) {
  panel.keep();
  panel.wider();
}

const PREVIEW_PRESSES = {
  resume: pressResume,
  keep: ({ panel }) => panel.keep(),
  close: closePreview,
  wider: widenPreview,
  history: openShownHistory,
  file: open('file', true),
  prompt: open('prompt', true)
};

function pressIn(presses, view, el) {
  const key = Object.keys(presses).find((k) => el.dataset[k] !== undefined);
  if (key) presses[key](view, el);
}

/** A column of What It Knew leads to its last prompt that is still known. */
function pressColumn(view, target) {
  const prompt = columnAt(view, target)?.column.prompts.findLast((p) => p !== null) ?? null;
  if (prompt !== null) openPage(view, { kind: 'prompt', index: prompt });
}

export function press(view, { target }) {
  if (!view.net) return;
  const el = target.closest('button');
  if (el) pressIn(PRESSES, view, el);
  else pressColumn(view, target);
}

export function pressInPreview(view, { target }) {
  const el = target.closest('button');
  if (!el || !view.net) return;
  if (el.closest('[data-changes]')) view.changeView.press(el);
  else pressIn(PREVIEW_PRESSES, view, el);
}
