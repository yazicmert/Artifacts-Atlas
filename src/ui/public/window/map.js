/** The levels of the map: opening one, the way back up, and drawing the scan's first one. */
import { apiRequest } from '/window/api.js';
import { forgetDetails, renderNodeInspector } from '/window/details.js';
import { fitCameraToGraph, resizeCanvas } from '/window/map-camera.js';
import { renderMapSearchNote, scanSearchActive, scanSearchDescription, scheduleScanSearch } from '/window/search.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml } from '/window/words.js';

/* Map levels: the map shows one level at a time. Clicking a kind, a session or a folder
   opens it; the breadcrumb and Escape go back up. */
window.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  const anyDialogOpen = [...document.querySelectorAll('.modal-backdrop')].some((m) => !m.classList.contains('hidden'));
  if (typing || anyDialogOpen || uiState.activeTab !== 'graph' || !uiState.mapLevel?.parentId) return;
  if (e.key === 'Escape' || e.key === 'Backspace') {
    e.preventDefault();
    loadMapLevel(uiState.mapLevel.parentId);
  }
});

// Only the level asked for last is shown: an answer that comes late (a slow level, or one of the
// scan before) is left aside
let mapLevelRequest = 0;

export async function loadMapLevel(levelId) {
  const request = ++mapLevelRequest;
  const filter = scanSearchActive() ? scanSearchDescription() : null;
  try {
    const res = await apiRequest('/api/map/level', 'POST', { levelId, filter });
    if (request !== mapLevelRequest) return;
    uiState.mapMatches = filter ? { levelId: res.level.id, key: JSON.stringify(filter), counts: res.level.matches || {} } : null;
    showMapLevel(res.level);
    renderMapSearchNote();
    // The search changed while the level was loading
    if (scanSearchActive() && uiState.mapMatches?.key !== JSON.stringify(scanSearchDescription())) scheduleScanSearch();
  } catch (err) {
    if (request !== mapLevelRequest) return;
    if (levelId !== 'root') {
      // The level may have emptied (for example after a cleanup): fall back to the top
      await loadMapLevel('root');
    } else {
      showToast(`Could not load the map: ${err.message}`);
    }
  }
}

export function reloadMapLevel() {
  return loadMapLevel(uiState.mapLevel?.id || 'root');
}

function showMapLevel(level) {
  uiState.mapLevel = level;
  forgetDetails();
  uiState.hoveredNode = null;
  document.getElementById('graph-hover-tooltip')?.classList.add('hidden');
  loadGraphFromState(level);
  renderMapBreadcrumb();
  const center = uiState.nodes.find((n) => n.pinned);
  if (center && level.parentId) {
    renderNodeInspector(center, null);
  } else {
    document.getElementById('inspector-detail-content').classList.add('hidden');
    document.getElementById('inspector-empty-state').classList.remove('hidden');
  }
}

// Ways to split the scan at the top of the map (see GROUPINGS in src/graph/map/groupings.js)
const MAP_GROUPINGS = [
  ['kind', 'Kind'],
  ['risk', 'Cleanup risk'],
  ['origin', 'Origin'],
  ['age', 'Last change'],
  ['type', 'File type'],
  ['extension', 'AI extension']
];

function renderMapBreadcrumb() {
  const nav = document.getElementById('map-breadcrumb');
  const level = uiState.mapLevel;
  if (!nav || !level) return;
  const crumbs = level.breadcrumb
    .map((crumb, i) =>
      i === level.breadcrumb.length - 1
        ? `<span class="crumb current" aria-current="page">${escapeHtml(crumb.title)}</span>`
        : `<button class="crumb" type="button" data-level="${escapeHtml(crumb.id)}">${escapeHtml(crumb.title)}</button>`
    )
    .join('<span class="crumb-sep" aria-hidden="true">/</span>');
  nav.innerHTML = `
    ${level.parentId ? `<button class="crumb-up" type="button" data-level="${escapeHtml(level.parentId)}" title="Up one level (Esc)">←</button>` : ''}
    <div class="crumbs">${crumbs}</div>
    ${level.note ? `<span class="crumb-note">${escapeHtml(level.note)}</span>` : '<span class="crumb-note">Click a mark to open it.</span>'}
    <label class="map-group-by">
      <span>Group by</span>
      <select id="map-group-by" class="filter-select">
        ${MAP_GROUPINGS.filter(([value]) => value !== 'extension' || uiState.activeState?.aiExtensions).map(([value, label]) => `<option value="${value}"${level.grouping === value ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
    </label>
  `;
  nav.querySelectorAll('[data-level]').forEach((btn) => {
    btn.addEventListener('click', () => loadMapLevel(btn.dataset.level));
  });
  nav.querySelector('#map-group-by').addEventListener('change', (e) => {
    loadMapLevel(e.target.value === 'kind' ? 'root' : `root:${e.target.value}`);
  });
}

function loadGraphFromState(graphData) {
  if (!graphData) return;
  uiState.nodes = graphData.nodes.map((n) => ({
    ...n
  }));
  uiState.edges = graphData.edges.map((e) => ({ ...e }));
  uiState.levelLayout = null;
  uiState.marksMoved = false;
  uiState.lastDrawnSignature = null;
  // A level arrives already laid out. Its marks grow out of the middle one, then rest.
  const origin = uiState.nodes.find((n) => n.pinned) || { x: 0, y: 0 };
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const now = performance.now();
  uiState.nodes.forEach((n, i) => {
    n.toX = n.x;
    n.toY = n.y;
    n.enterStart = now + (n.pinned ? 0 : 60 + Math.min(i, 30) * 14);
    n.enter = reduceMotion || n.pinned ? 1 : 0;
    if (!reduceMotion && !n.pinned) {
      n.x = origin.x;
      n.y = origin.y;
    }
  });
  resizeCanvas();
  fitCameraToGraph();
  uiState.fitCameraAtTick = null;
}
