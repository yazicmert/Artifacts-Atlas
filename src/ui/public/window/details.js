/** The details of what is chosen: opening and closing them, and what their buttons do. */
import { apiRequest } from '/window/api.js';
import { detailsHtml, loadNodePrompts } from '/window/details-parts.js';
import { showDetailsBeside, showFileStory } from '/window/network.js';
import { revealById } from '/window/reveal-menu.js';
import { selectByDescription, updateContextualToolbar } from '/window/selection.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { pluralize } from '/window/words.js';

// Only the details asked for last are shown
let detailsRequest = 0;

/** Nothing is shown in the details any more, nor what was asked for and is on its way. */
export function forgetDetails() {
  detailsRequest += 1;
  uiState.selectedNodeId = null;
  uiState.activeTrace = null;
}

function showDetailsText(isShown) {
  document.getElementById('inspector-empty-state').classList.toggle('hidden', isShown);
  document.getElementById('inspector-detail-content').classList.toggle('hidden', !isShown);
}

function closeDetails() {
  showDetailsBeside(false);
  forgetDetails();
  showDetailsText(false);
}

/** @param {boolean} takesOut a selected file is taken out of the selection again */
export async function selectNodeInGraph(node, multiSelect = false, takesOut = false) {
  showDetailsBeside(true);
  if (takesOut && uiState.selectedArtifactIds.delete(node.id)) {
    if (uiState.selectedNodeId === node.id) closeDetails();
    updateContextualToolbar();
    return;
  }
  const request = ++detailsRequest;
  const isFile = node.nodeType === 'ARTIFACT';
  uiState.selectedNodeId = node.id;
  if (!multiSelect) uiState.selectedArtifactIds.clear();
  if (isFile) uiState.selectedArtifactIds.add(node.id);
  updateContextualToolbar();

  // Marks that stand for many files (kinds, folders, measured folders) have no trace of
  // their own; their details are already on the mark
  if (node.metadata?.summary && !isFile) {
    uiState.activeTrace = null;
    renderNodeInspector(node, null);
    return;
  }

  try {
    const res = await apiRequest('/api/graph/trace', 'POST', { nodeId: node.id });
    if (request !== detailsRequest) return;
    uiState.activeTrace = res.trace;
    uiState.lastDrawnSignature = null;
    renderNodeInspector(node, res.trace, res.decision);
  } catch (err) {
    if (request === detailsRequest) showToast(`Could not load details: ${err.message}`);
  }
}

export function clearNodeSelection() {
  closeDetails();
  uiState.selectedArtifactIds.clear();
  uiState.focusMode = false;
  document.getElementById('toggle-focus-mode-btn').classList.remove('active');
  updateContextualToolbar();
}

/** Chooses the files a description stands for and says how many. */
async function selectAndTell(description, textFor) {
  try {
    showToast(textFor(await selectByDescription(description)));
  } catch (err) {
    showToast(`Could not select files: ${err.message}`);
  }
}

function selectLeftovers(node) {
  return selectAndTell({ kind: 'session-leftovers', sessionId: node.metadata.session.id }, (count) =>
    count > 0
      ? `Selected ${pluralize(count, 'file')} this session left behind. Review ${count === 1 ? 'it' : 'them'} before moving.`
      : 'Nothing this session left behind can be offered for removal.'
  );
}

function selectLevelFiles(node) {
  const levelId = node.drillId || uiState.mapLevel?.id || 'root';
  return selectAndTell({ kind: 'level', levelId }, (count) => `Selected ${pluralize(count, 'file')} in ${node.label}.`);
}

export function renderNodeInspector(node, trace, decision = null) {
  uiState.inspectedNodeId = node.id;
  showDetailsText(true);
  document.getElementById('inspector-detail-content').innerHTML = detailsHtml(node, trace, decision);
  loadNodePrompts(node);
  const onClick = (id, act) => document.getElementById(id)?.addEventListener('click', act);
  onClick('select-session-leftovers-btn', () => selectLeftovers(node));
  onClick('node-reveal-btn', () => revealById(node.id, node.label));
  onClick('node-story-btn', () => showFileStory(node.id));
  onClick('select-level-files-btn', () => selectLevelFiles(node));
}
