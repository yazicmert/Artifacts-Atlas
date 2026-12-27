/** The view of a scan: its tabs and controls, and what every view shows after files moved or the scan was made again. */
import { createFollow } from '/follow.js';
import { apiRequest } from '/window/api.js';
import { selectNodeInGraph } from '/window/details.js';
import { exportReport, renderInsightsView } from '/window/insights.js';
import { fitCameraToGraph, resizeCanvas } from '/window/map-camera.js';
import { loadGraphAppIcon } from '/window/map-marks.js';
import { loadMapLevel, reloadMapLevel } from '/window/map.js';
import { fillAppIcon } from '/window/marks.js';
import { leaveNetwork, renderNetworkView, showDetailsBeside } from '/window/network.js';
import { renderQuarantineVaultView, updateQuarantineCountPill } from '/window/quarantine.js';
import { renderScanNoticesBanner } from '/window/scan-notices.js';
import { renderScanOffers } from '/window/scan-offers.js';
import { renderGlobalInspectorSummary, scanTotalsLine } from '/window/scan-summary.js';
import { bindScanPermissionEvents, cancelScanRun, leaveScanningView, showScanPermission } from '/window/scanning.js';
import { runScanSearch, scanSearchActive, scheduleScanSearch } from '/window/search.js';
import { selectByDescription, updateContextualToolbar } from '/window/selection.js';
import { renderTreemapView } from '/window/sizes.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, formatBytes, formatDate, pluralize, shortPath } from '/window/words.js';
import { pickWrappedExtension, renderWrappedView } from '/window/wrapped.js';

export const appOnMap = (state) => (state?.application ? { ...state.application, isDemoFixture: Boolean(state.isDemoEnvironment) } : null);

export function transitionToExplorerView() {
  document.getElementById('scanning-view').classList.add('hidden');
  document.getElementById('explorer-view').classList.remove('hidden', 'quarantine-only');
  document.getElementById('back-to-dropzone-btn').classList.remove('hidden');
  // A scan shows what it found, also when the Quarantine was open before it
  if (uiState.tabAfterScan || uiState.activeTab === 'quarantine') uiState.switchTab(uiState.tabAfterScan || 'graph');

  const state = uiState.activeState;
  const app = state.application;

  document.getElementById('active-app-name').textContent = app ? app.name : 'Project folder';
  const appBundle = appOnMap(state);
  fillAppIcon(document.getElementById('active-app-icon'), appBundle);
  loadGraphAppIcon(appBundle);
  document.getElementById('active-app-meta').textContent = scanTotalsLine(state);

  renderScanNoticesBanner(state);
  renderScanOffers(state);
  // Asked for in the summary outside the window: what is new opens with the scan
  const showNew = uiState.filesAfterScan;
  followChanges().scanned().then(() => showNew && followChanges().showFiles());
  uiState.sessionLabels = null;
  runScanSearch();
  // VS Code's own kinds of files say little about its AI: its map opens by extension
  loadMapLevel(state.isEditor && state.aiExtensions ? 'root:extension' : 'root');
  renderGlobalInspectorSummary();
  renderTreemapView();
  renderQuarantineVaultView();
  updateContextualToolbar();
  updateQuarantineCountPill();
  // What was picked in Wrapped belongs to the scan before; an open tab shows the new scan
  uiState.wrappedExtension = null;
  uiState.wrappedProject = null;
  uiState.wrappedRange = null;
  if (uiState.activeTab === 'wrapped') renderWrappedView();
  if (uiState.activeTab === 'network') renderNetworkView();
  if (uiState.activeTab === 'insights') renderInsightsView();
}

/* Following changes (follow.js): what is new since the scan, and the scan made again by itself
   when nobody is working in the window */
let followView = null;

export function followChanges() {
  followView ||= createFollow({
    line: document.getElementById('follow-line'),
    panel: document.getElementById('changed-files'),
    api: apiRequest,
    escapeHtml,
    formatBytes,
    formatTime: (iso) => new Date(iso).toLocaleString(undefined, new Date(iso).toDateString() === new Date().toDateString() ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' }),
    formatDate,
    shortPath,
    showToast,
    isBusy: () =>
      Boolean(uiState.scanningName) ||
      uiState.selectedArtifactIds.size > 0 ||
      Boolean(uiState.selectedNodeId) ||
      // Both work on the scan they were opened with
      ['wrapped', 'network'].includes(uiState.activeTab) ||
      scanSearchActive() ||
      followView.isListOpen() ||
      Boolean(document.querySelector('.modal-backdrop:not(.hidden)')),
    offersShown: () => ['extension-homes-offer', 'peer-apps-offer'].some((id) => !document.getElementById(id).classList.contains('hidden')),
    openMap: () => {
      if (uiState.activeTab !== 'graph') uiState.switchTab('graph');
    },
    openFile: (node) => selectNodeInGraph(node),
    showState: showRefreshedState
  });
  return followView;
}

/* Files moved to the Quarantine or came back: every view that lists or counts files is told */
export function showAfterMove(res) {
  uiState.activeState = res.activeState;
  uiState.quarantine = res.quarantine || null;
  document.getElementById('active-app-meta').textContent = scanTotalsLine(res.activeState);
  runScanSearch();
  reloadMapLevel();
  renderGlobalInspectorSummary();
  renderTreemapView();
  renderQuarantineVaultView();
  updateQuarantineCountPill();
  if (uiState.activeTab === 'insights') renderInsightsView();
}

/* The same scan, brought up to date: the user stays where they are */
function showRefreshedState(res) {
  uiState.activeState = res.state;
  uiState.quarantine = res.quarantine || uiState.quarantine;
  document.getElementById('active-app-meta').textContent = scanTotalsLine(res.state);
  renderScanNoticesBanner(res.state);
  uiState.sessionLabels = null;
  runScanSearch();
  reloadMapLevel();
  renderGlobalInspectorSummary();
  renderTreemapView();
  renderQuarantineVaultView();
  updateContextualToolbar();
  updateQuarantineCountPill();
  if (uiState.activeTab === 'wrapped') renderWrappedView();
  if (uiState.activeTab === 'network') renderNetworkView();
  if (uiState.activeTab === 'insights') renderInsightsView();
}

/* A long page's parts in a menu of the toolbar: choosing one goes there */
function bindPartsMenu(menuId, bodyId) {
  const menu = document.getElementById(menuId);
  const body = document.getElementById(bodyId);
  const parts = () => [...body.querySelectorAll('.wrapped-section-title, .insight-title')];
  const fill = () => {
    const list = parts();
    menu.innerHTML = `<option value="">Go to…</option>${list.map((el, i) => `<option value="${i}">${escapeHtml(el.textContent.trim())}</option>`).join('')}`;
    menu.classList.toggle('hidden', list.length < 2);
  };
  menu.addEventListener('change', () => {
    const el = menu.value === '' ? null : parts()[Number(menu.value)];
    menu.value = '';
    if (!el) return;
    (el.closest('.insight-card') || el).scrollIntoView({ block: 'start' });
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  });
  new MutationObserver(fill).observe(body, { childList: true });
  fill();
}

export function bindExplorerControls() {
  const switchTab = (tab) => {
    uiState.activeTab = tab;
    document.getElementById('explorer-view').dataset.tab = tab;
    for (const tools of document.querySelectorAll('.view-tools')) tools.classList.toggle('hidden', tools.dataset.for !== tab);
    for (const name of ['graph', 'treemap', 'insights', 'wrapped', 'network', 'quarantine']) {
      const btn = document.getElementById(`tab-${name}-btn`);
      btn.classList.toggle('active', tab === name);
      btn.setAttribute('aria-selected', String(tab === name));
    }

    document.getElementById('panel-graph').classList.toggle('hidden', tab !== 'graph');
    document.getElementById('panel-network').classList.toggle('hidden', tab !== 'network');
    document.getElementById('panel-insights').classList.toggle('hidden', tab !== 'insights');
    document.getElementById('panel-wrapped').classList.toggle('hidden', tab !== 'wrapped');
    document.getElementById('panel-treemap').classList.toggle('hidden', tab !== 'treemap');
    document.getElementById('panel-quarantine').classList.toggle('hidden', tab !== 'quarantine');

    document.getElementById('explorer-view').classList.toggle('on-network', tab === 'network');
    showDetailsBeside(false);
    // A change that was read is gone when the view is left
    if (tab !== 'network') leaveNetwork();

    if (tab === 'graph') resizeCanvas();
    if (tab === 'treemap') renderTreemapView();
    if (tab === 'quarantine') renderQuarantineVaultView();
    if (tab === 'insights') renderInsightsView();
    if (tab === 'wrapped') renderWrappedView();
    if (tab === 'network') renderNetworkView();
  };
  uiState.switchTab = switchTab;

  document.getElementById('tab-graph-btn').addEventListener('click', () => switchTab('graph'));
  document.getElementById('tab-treemap-btn').addEventListener('click', () => switchTab('treemap'));
  document.getElementById('tab-quarantine-btn').addEventListener('click', () => switchTab('quarantine'));
  document.getElementById('tab-insights-btn').addEventListener('click', () => switchTab('insights'));
  document.getElementById('tab-wrapped-btn').addEventListener('click', () => switchTab('wrapped'));
  document.getElementById('tab-network-btn').addEventListener('click', () => switchTab('network'));
  for (const id of ['network-days', 'network-project']) {
    document.getElementById(id).addEventListener('change', (e) => {
      uiState[id === 'network-days' ? 'networkDays' : 'networkProject'] = e.target.value || null;
      renderNetworkView();
    });
  }
  document.getElementById('wrapped-days').addEventListener('change', (e) => {
    if (e.target.value === 'range') return;
    uiState.wrappedRange = null;
    uiState.wrappedDays = e.target.value === 'all' ? null : Number(e.target.value);
    renderWrappedView();
  });
  document.getElementById('wrapped-extension').addEventListener('change', (e) => {
    pickWrappedExtension(e.target.value);
    renderWrappedView();
  });
  document.getElementById('wrapped-project').addEventListener('change', (e) => {
    uiState.wrappedProject = e.target.value || null;
    renderWrappedView();
  });
  document.getElementById('insights-report-btn').addEventListener('click', exportReport);

  document.getElementById('graph-search-input').addEventListener('input', (e) => {
    uiState.searchQuery = e.target.value.trim();
    scheduleScanSearch();
  });

  document.getElementById('filter-confidence').addEventListener('change', (e) => {
    uiState.filterConfidence = e.target.value;
    scheduleScanSearch();
  });

  document.getElementById('filter-risk').addEventListener('change', (e) => {
    uiState.filterRisk = e.target.value;
    scheduleScanSearch();
  });

  document.getElementById('toggle-focus-mode-btn').addEventListener('click', (e) => {
    if (!uiState.activeTrace) {
      showToast('Select an item on the map first.');
      return;
    }
    uiState.focusMode = !uiState.focusMode;
    e.currentTarget.classList.toggle('active', uiState.focusMode);
  });

  document.getElementById('select-low-risk-btn').addEventListener('click', async () => {
    if (!uiState.activeState) return;
    try {
      const count = await selectByDescription({ kind: 'safe' });
      showToast(
        count > 0
          ? `Selected ${pluralize(count, 'file')} that ${count === 1 ? 'is' : 'are'} safe to remove.`
          : 'Nothing here is marked safe to remove.'
      );
    } catch (err) {
      showToast(`Could not select files: ${err.message}`);
    }
  });

  document.getElementById('reset-camera-btn').addEventListener('click', () => {
    // Marks the user moved go back to their places too
    uiState.marksMoved = false;
    uiState.levelLayout = null;
    fitCameraToGraph();
  });

  document.getElementById('treemap-group-by').addEventListener('change', (e) => {
    uiState.treemapGroupBy = e.target.value;
    renderTreemapView();
  });
  document.getElementById('sizes-search').addEventListener('input', (e) => {
    uiState.sizesQuery = e.target.value.trim();
    renderTreemapView();
  });
  document.getElementById('sizes-order').addEventListener('change', (e) => {
    uiState.sizesOrder = e.target.value;
    renderTreemapView();
  });
  document.getElementById('details-close').addEventListener('click', () => showDetailsBeside(false));
  bindPartsMenu('insights-parts', 'insights-body');
  bindPartsMenu('wrapped-parts', 'wrapped-body');

  bindScanPermissionEvents();
  document.getElementById('cancel-scan-btn').addEventListener('click', async () => {
    // The window goes back at once; the scan stops at its next step and keeps nothing
    cancelScanRun();
    showScanPermission(null);
    leaveScanningView();
    showToast('Scan cancelled.');
    try {
      await apiRequest('/api/scan/cancel', 'POST');
    } catch {
      // The scan request reports how it ended
    }
  });
}

/* Shows a tab whatever the window shows now. Without a scan there is only the Quarantine. */
export function showExplorerTab(tab) {
  const scanned = Boolean(uiState.activeState?.scan);
  document.getElementById('empty-workspace-view').classList.add('hidden');
  document.getElementById('scanning-view').classList.add('hidden');
  const explorer = document.getElementById('explorer-view');
  explorer.classList.toggle('quarantine-only', !scanned);
  explorer.classList.remove('hidden');
  document.getElementById('back-to-dropzone-btn').classList.remove('hidden');
  uiState.switchTab(tab);
}
