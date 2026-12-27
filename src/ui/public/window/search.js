/** The search over every listed file, and the names of the sessions it and Sizes show. */
import { apiRequest } from '/window/api.js';
import { selectNodeInGraph } from '/window/details.js';
import { selectByDescription } from '/window/selection.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { RISK_DOT_CLASS, escapeHtml, formatBytes, pluralize, shortPath } from '/window/words.js';

/* Search and the risk and origin filters look through every file of the scan. The marks on
   the open level are dimmed as before; the matches are listed in the details panel. */
let scanSearchTimer = null;

export function scheduleScanSearch() {
  clearTimeout(scanSearchTimer);
  scanSearchTimer = setTimeout(runScanSearch, 250);
}

export function scanSearchActive() {
  return Boolean(uiState.searchQuery) || uiState.filterRisk !== 'ALL' || uiState.filterConfidence !== 'ALL';
}

export const scanSearchDescription = () => ({ query: uiState.searchQuery, risk: uiState.filterRisk, origin: uiState.filterConfidence });

/* What the search found, over the map, and whether the open level holds any of it. */
let scanSearchFound = null;

export function renderMapSearchNote() {
  const mapNote = document.getElementById('map-search-note');
  const found = scanSearchFound;
  if (!mapNote || !found) return;
  const what = found.query ? `“${found.query}”` : 'these filters';
  const here = Object.keys(uiState.mapMatches?.counts || {}).length;
  mapNote.textContent = found.total === 0
    ? `No files in this scan match ${what}. Files already moved to the Quarantine are not searched: look in the Quarantine tab.`
    : `${pluralize(found.total, 'file')} ${found.total === 1 ? 'matches' : 'match'} ${what}${here ? '' : `, ${found.total === 1 ? 'but not' : 'none of them'} in the part of the map that is open`}. ${found.total === 1 ? 'It is' : 'They are'} listed beside the map.`;
  mapNote.classList.toggle('is-line', found.total > 0);
  mapNote.classList.remove('hidden');
}

export const fileRowHtml = (n, i) => `
      <button type="button" class="search-row" data-index="${i}">
        <span class="legend-dot ${RISK_DOT_CLASS[n.riskCategory] || ''}"></span>
        <span class="search-row-name">${escapeHtml(n.label)}</span>
        <span class="search-row-size">${formatBytes(n.sizeBytes)}</span>
        <span class="search-row-path mono">${escapeHtml(shortPath(n.metadata.canonicalPath))}</span>
      </button>`;
let scanSearchRequest = 0;

export async function runScanSearch() {
  clearTimeout(scanSearchTimer);
  const box = document.getElementById('search-results');
  if (!box) return;
  const mapNote = document.getElementById('map-search-note');
  const request = ++scanSearchRequest;
  const hide = () => {
    box.classList.add('hidden');
    box.innerHTML = '';
    scanSearchFound = null;
    if (mapNote) mapNote.classList.add('hidden');
  };
  if (!scanSearchActive() || !uiState.activeState) {
    uiState.mapMatches = null;
    hide();
    return;
  }
  const description = scanSearchDescription();
  const levelId = uiState.mapLevel?.id || null;
  let res;
  try {
    res = await apiRequest('/api/search', 'POST', { ...description, levelId });
  } catch (err) {
    if (request !== scanSearchRequest) return;
    // What was found before does not answer this search
    uiState.mapMatches = null;
    hide();
    showToast(`Could not search: ${err.message}`);
    return;
  }
  // A newer search, or a search in a newer scan, may have started meanwhile
  if (request !== scanSearchRequest) return;
  if (levelId && levelId === uiState.mapLevel?.id) {
    uiState.mapMatches = { levelId, key: JSON.stringify(description), counts: res.matches || {} };
  } else if (uiState.mapMatches?.key !== JSON.stringify(description)) {
    // Another level was opened meanwhile
    scheduleScanSearch();
  }
  box.classList.remove('hidden');
  // The results are at the top of the side panel, which may be scrolled down
  const inspector = document.getElementById('provenance-inspector');
  if (inspector) inspector.scrollTop = 0;
  scanSearchFound = { ...description, total: res.total };
  renderMapSearchNote();
  const rows = res.results.map(fileRowHtml).join('');
  box.innerHTML = `
    <div class="inspector-section">
      <div class="search-head">
        <div class="inspector-section-title">${res.total === 0 ? 'No files match' : `${pluralize(res.total, 'file')} ${res.total === 1 ? 'matches' : 'match'} · ${formatBytes(res.bytes)}`}</div>
        <button type="button" class="link-btn" id="search-clear-btn">Clear</button>
      </div>
      ${res.total > res.results.length ? `<div class="inspector-note">Showing the ${res.results.length} largest. Narrow the search or the filters to see others.</div>` : ''}
      <div class="search-list">${rows}</div>
      ${res.total > 0 ? `<button id="search-select-all-btn" class="secondary-btn" type="button">Select All ${pluralize(res.total, 'File')}</button>` : ''}
    </div>`;
  box.querySelectorAll('.search-row').forEach((row) => {
    row.addEventListener('click', () => selectNodeInGraph(res.results[Number(row.dataset.index)]));
  });
  document.getElementById('search-clear-btn').addEventListener('click', () => {
    uiState.searchQuery = '';
    uiState.filterRisk = 'ALL';
    uiState.filterConfidence = 'ALL';
    document.getElementById('graph-search-input').value = '';
    document.getElementById('filter-risk').value = 'ALL';
    document.getElementById('filter-confidence').value = 'ALL';
    runScanSearch();
  });
  const selectAll = document.getElementById('search-select-all-btn');
  if (selectAll) {
    selectAll.addEventListener('click', async () => {
      try {
        const count = await selectByDescription({ kind: 'search', ...description });
        showToast(`Selected ${pluralize(count, 'file')}. Every file is reviewed before it moves.`);
      } catch (err) {
        showToast(`Could not select files: ${err.message}`);
      }
    });
  }
}

// Session names as the map shows them, for the Sizes tab
// (asked for once per scan, however many rows wait for them)
let sessionLabelsAsked = null;

export function loadSessionLabels() {
  const state = uiState.activeState;
  if (sessionLabelsAsked?.state !== state) sessionLabelsAsked = { state, done: readSessionLabels(state) };
  return sessionLabelsAsked.done;
}

async function readSessionLabels(state) {
  try {
    const res = await apiRequest('/api/map/level', 'POST', { levelId: 'sessions' });
    // A newer scan has sessions of its own
    if (state !== uiState.activeState) return;
    uiState.sessionLabels = new Map(
      res.level.nodes
        .filter((n) => n.metadata?.session?.id)
        .map((n) => [n.metadata.session.id, n.label])
    );
  } catch {
    if (state === uiState.activeState) uiState.sessionLabels = new Map();
  }
}
