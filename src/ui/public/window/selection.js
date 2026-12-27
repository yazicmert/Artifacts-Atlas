/** The files that are chosen, and the bar that says how many and what can be done with them. */
import { apiRequest } from '/window/api.js';
import { openCleanupReviewModal } from '/window/cleanup-review.js';
import { clearNodeSelection, selectNodeInGraph } from '/window/details.js';
import { openRevealMenu } from '/window/reveal-menu.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { baseName, fileManagerName, formatBytes, pluralize, shortPath } from '/window/words.js';

// Count, size and first path of the current selection. The file list lives on the server,
// so the summary is requested whenever the selection changes; the latest request wins.
let selectionSummary = { count: 0, physicalBytes: 0, firstName: null, firstPath: null };
let selectionSummaryRequest = 0;

export function updateContextualToolbar(knownSummary = null) {
  const toolbar = document.getElementById('contextual-toolbar');
  const count = uiState.selectedArtifactIds.size;
  // The map marks what is selected
  uiState.lastDrawnSignature = null;

  if (count === 0) {
    toolbar.classList.add('hidden');
    selectionSummary = { count: 0, physicalBytes: 0, firstName: null, firstPath: null };
    selectionSummaryRequest += 1;
    return;
  }

  toolbar.classList.remove('hidden');
  document.getElementById('selected-count-badge').textContent = `${pluralize(count, 'file')} selected`;

  const show = (summary) => {
    selectionSummary = summary;
    document.getElementById('selected-size-label').textContent = formatBytes(summary.physicalBytes);
  };
  const request = ++selectionSummaryRequest;
  if (knownSummary) {
    show(knownSummary);
    return;
  }
  apiRequest('/api/selection/summary', 'POST', { artifactIds: Array.from(uiState.selectedArtifactIds) })
    .then((res) => {
      if (request === selectionSummaryRequest) show(res.summary);
    })
    .catch(() => {
      // The size label is informative only; the review step recomputes everything
    });
}

// Replaces the selection with files chosen by description (all safe files, a Sizes row).
let selectionRequest = 0;

export async function selectByDescription(description) {
  const request = ++selectionRequest;
  const res = await apiRequest('/api/selection/resolve', 'POST', description);
  // Another choice was made meanwhile: that one stands
  if (request !== selectionRequest) return res.artifactIds.length;
  uiState.selectedArtifactIds = new Set(res.artifactIds);
  updateContextualToolbar(res.summary);
  return res.artifactIds.length;
}

/** Adds the other files of the sessions the chosen file belongs to, or of its kind without one. */
async function addRelatedFiles() {
  if (!uiState.activeTrace) return showToast('No related files found.');
  const request = ++selectionRequest;
  try {
    const { artifactIds } = await apiRequest('/api/selection/resolve', 'POST', { kind: 'related', fileId: uiState.selectedNodeId });
    // Another choice was made meanwhile: that one stands
    if (request !== selectionRequest || uiState.selectedArtifactIds.size === 0) return;
    if (!artifactIds.length) return showToast('No related files found.');
    artifactIds.forEach((id) => uiState.selectedArtifactIds.add(id));
    updateContextualToolbar();
    showToast(`Added ${pluralize(artifactIds.length, 'related file')}.`);
  } catch (err) {
    showToast(`Could not find related files: ${err.message}`);
  }
}

export function bindContextualToolbarEvents() {
  document.getElementById('ctx-inspect-btn').addEventListener('click', async () => {
    const firstId = Array.from(uiState.selectedArtifactIds)[0];
    if (!firstId) return;
    try {
      // A file found by search or picked by description may not be on the open level
      const node = uiState.nodes.find((n) => n.id === firstId) || (await apiRequest('/api/graph/trace', 'POST', { nodeId: firstId })).node;
      if (node) await selectNodeInGraph(node, true);
    } catch (err) {
      showToast(`Could not load details: ${err.message}`);
    }
  });

  document.getElementById('ctx-reveal-finder-btn').addEventListener('click', async () => {
    if (uiState.selectedArtifactIds.size === 0) return;
    const button = document.getElementById('ctx-reveal-finder-btn');
    try {
      const artifactIds = Array.from(uiState.selectedArtifactIds);
      const res = await apiRequest('/api/finder/reveal', 'POST', { artifactIds });
      if (res.chooseRegion) {
        // Spread over several folders: the user picks which one to open
        openRevealMenu(button, res.reveal, async (index) => {
          const opened = await apiRequest('/api/finder/reveal', 'POST', { artifactIds, region: index });
          const region = res.reveal.regions[index];
          showToast(`Opened ${shortPath(region.path)}: ${pluralize(region.fileCount, 'selected file')}, ${formatBytes(region.bytes)}.${opened.commandPreview ? ` ${opened.commandPreview}` : ''}`);
        });
        return;
      }
      const r = res.reveal;
      const message =
        !r || r.kind === 'file'
          ? `Showing ${selectionSummary.firstName || baseName(res.path)} in ${fileManagerName()}.`
          : `Opened ${shortPath(r.path)}, the folder that holds all ${pluralize(r.totalCount, 'selected file')}.`;
      showToast(res.commandPreview ? `${message} ${res.commandPreview}` : message);
    } catch (err) {
      showToast(`Reveal failed: ${err.message}`);
    }
  });

  document.getElementById('ctx-select-related-btn').addEventListener('click', addRelatedFiles);

  document.getElementById('ctx-clear-selection-btn').addEventListener('click', () => {
    clearNodeSelection();
  });

  document.getElementById('ctx-delete-quarantine-btn').addEventListener('click', async () => {
    await openCleanupReviewModal(false);
  });
}
