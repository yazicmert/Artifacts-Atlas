/**
 * The Network view: prompts, the files each looked at and changed, and the later prompts that
 * came back to them. Rows are real buttons and the links are curves drawn between them, so no
 * label can lie on another and the keyboard and a screen reader reach everything. The data is
 * worked out in src/insights/prompt-network.js; prompt text is shown here and kept nowhere.
 *
 * It opens on the newest prompts (network-latest.js). With several apps each row names its app,
 * and the story of the files they both changed is a click away. A file opened is one story from
 * top to bottom: which app changed it with which prompt, what did not work, and where another app
 * took over. Its pages and their parts are in network/.
 */
import { STEP_WAIT, createFileHistory } from './file-history.js';
import { LATEST_ROWS } from './network-latest.js';
import { drawLinks } from './network/links.js';
import { openPage, render } from './network/pages.js';
import { bindPointer } from './network/pointer.js';
import { createPreview } from './network/preview.js';
import { endVortex } from './network/reasoning.js';
import { fileHead, fileRow, said } from './network/rows.js';
import { usedSkills } from './network/skills.js';
import { projectStory } from './network/stories.js';
import { day } from './network/words.js';

/** Where the view stands when it gets new data: at the newest prompts, with nothing open. */
const atStart = () => ({
  tab: 'latest',
  // The page that is open: { kind, index, from }, `from` being the one it was opened from
  focus: null,
  // Every row of an opened prompt or file, not only the first of each side
  whole: false,
  latestRows: LATEST_ROWS,
  openOnly: false,
  allScenes: false,
  allFiles: false,
  // The number whose details are open, and whether all its files are listed
  figure: null,
  allTop: false,
  // The page of prompts under Links and Numbers
  page: 0,
  // The lists of a tab or of the results that are shown whole, by their names
  wholeLists: new Set(),
  // What is known of each file's changes, once worked out (preview.js)
  steps: new Map(),
  // How the AI came from the opened prompt to what it did: { prompt, value, failed }, for as long as it is open
  reasoning: null
});

/** One file, change by change (file-history.js), in the rows and words of this view. */
function historyOf(view) {
  return createFileHistory({
    root: view.root,
    openStep: (net, file, step) => view.panel.show({ net, file, step }, { keep: true, wait: STEP_WAIT }),
    escapeHtml: view.escapeHtml,
    plural: view.plural,
    words: { day, said: (p) => said(view, p), fileRow: (file, note) => fileRow(view, file, note), appMark: view.appMark, head: (file) => fileHead(view, file) }
  });
}

/**
 * `preview` is the place at the side for the change that is shown. `onPreview` is told how it is
 * there: null (not at all), or `{ kept, side(pane, width) }`, the side it covers least at while
 * only the pointer holds it open.
 */
export function createPromptNetworkView({ root, preview, escapeHtml, pluralize, appMark = () => '', loadChange = null, loadReasoning = null, onAllProjects = null, onPreview = () => {}, onWider = () => {} }) {
  const view = {
    ...{ root, preview, escapeHtml, plural: pluralize, appMark, loadChange, loadReasoning, onAllProjects, onPreview, onWider },
    stage: () => root.closest('.stage-panel'),
    net: null,
    // The story of the files several apps changed, when there are any
    story: null,
    query: '',
    // Where the page stood when the first row was opened, to come back to
    stood: 0,
    vortex: null,
    ...atStart()
  };
  view.history = historyOf(view);
  view.panel = createPreview(view);
  bindPointer(view);
  // A stretch opened or closed moves those below it
  root.addEventListener('toggle', () => drawLinks(view), true);
  new ResizeObserver(() => drawLinks(view)).observe(root);

  return {
    show(net) {
      view.panel.clear();
      view.history.reset();
      Object.assign(view, atStart(), { net, story: net.meetings.length ? projectStory(net) : null });
      render(view);
    },
    /** What the box has now; an opened prompt or file gives way to what is found. */
    search(text) {
      const query = text.trim();
      if (query === view.query) return;
      view.panel.clear();
      Object.assign(view, { query, wholeLists: new Set(), focus: null, whole: false });
      render(view);
      view.stage()?.scrollTo({ top: 0 });
    },
    /** From the box to the first thing found. */
    enterResults() {
      root.querySelector('.net-results .net-row')?.focus();
    },
    /** The skills the prompts used; false when none is recorded. */
    openSkills() {
      if (!view.net || !usedSkills(view).length) return false;
      view.tab = 'skills';
      render(view, { focusRow: '.net-skill' });
      return true;
    },
    /** The story of one file, by the key the network gave it; false when it is not in it. */
    openFile(key) {
      const index = view.net ? view.net.files.findIndex((f) => f.key === key) : -1;
      if (index < 0) return false;
      openPage(view, { kind: 'file', index });
      return true;
    },
    clear() {
      view.history.leave();
      endVortex(view);
      view.panel.clear();
      Object.assign(view, { net: null, focus: null, reasoning: null });
    }
  };
}
