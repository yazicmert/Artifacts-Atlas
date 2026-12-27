/** A scan from the click to its result: the permissions it waits for, its progress, and a folder it cannot read. */
import { apiRequest } from '/window/api.js';
import { clearNodeSelection } from '/window/details.js';
import { appOnMap, transitionToExplorerView } from '/window/explorer.js';
import { noteSettingsOpened, rememberPermissionStatus, renderReopenHints } from '/window/full-disk-access.js';
import { loadGraphAppIcon } from '/window/map-marks.js';
import { askBeforeScan, closePermissionsModal, openSystemTarget } from '/window/permissions.js';
import { showFolderBeingRead, startLivePicture, stopLivePicture } from '/window/scan-live.js';
import { scanTotalBytes } from '/window/scan-summary.js';
import { syncShellMenu } from '/window/shell-menus.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { appNameFromPath, baseName, escapeHtml, formatBytes, pluralize, shortPath } from '/window/words.js';

/**
 * Every scan starts here. A scan of a real application first asks for the permissions it
 * needs: always while the home folder scan is not allowed, and once more the first time so
 * the user chooses what a scan counts. Sample apps are scanned without questions.
 */
export async function requestScan({ bundlePath = null, workspacePath = null }) {
  const boot = uiState.bootstrap || {};
  const isLive = boot.mode === 'live';
  const isSampleApp = (boot.availableBundles || []).some((b) => b.isDemoFixture && b.bundlePath === bundlePath);
  if (!isLive && (isSampleApp || !bundlePath)) {
    await executeScan({ bundlePath, workspacePath });
    return;
  }
  if (!isLive && !boot.canSwitchMode) {
    showToast('This window only shows sample data.');
    return;
  }
  if (!isLive || !boot.scanPermissionsReviewed) {
    uiState.pendingScan = {
      bundlePath,
      workspacePath,
      label: bundlePath ? appNameFromPath(bundlePath) : baseName(workspacePath) || 'this folder'
    };
    document.getElementById('app-picker-modal').classList.add('hidden');
    await askBeforeScan();
    return;
  }
  await executeScan({ bundlePath, workspacePath });
}

/** The Scan button of the pre-scan questions. */
export async function startPendingScan() {
  const pending = uiState.pendingScan;
  if (!pending) return;
  try {
    const payload = await apiRequest('/api/permissions/reviewed', 'POST', {});
    closePermissionsModal();
    if (uiState.bootstrap) {
      uiState.bootstrap.scanPermissionsReviewed = payload.scanPermissionsReviewed;
      uiState.bootstrap.mode = payload.mode;
    }
    await executeScan({ bundlePath: pending.bundlePath, workspacePath: pending.workspacePath });
  } catch (err) {
    showToast(`Could not start the scan: ${err.message}`);
  }
}

// The scan the window shows. One that was cancelled may still be stopping when the next one is
// started: it leaves the window, and the new scan's result, alone
let scanRun = 0;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const setText = (id, text) => (document.getElementById(id).textContent = text);

/** The totals so far, or of the finished scan. */
function showTotals(totals) {
  const count = (totals.discoveredArtifactCount || 0) + (totals.measuredFileCount || 0);
  setText('scan-metric-roots', Number(totals.scannedLocationsCount || 0).toLocaleString('en-US'));
  setText('scan-metric-count', count.toLocaleString('en-US'));
  setText('scan-metric-bytes', formatBytes(scanTotalBytes(totals)));
}

const PHASES = {
  permission: () => 'Waiting for your answer…',
  records: (p) => `Reading session records… ${Number(p.recordsDone || 0).toLocaleString('en-US')}${p.recordBytes ? `, ${formatBytes(p.recordBytes)}` : ''}`,
  analyzing: (p) => `Analyzing ${Number(p.discoveredArtifactCount || 0).toLocaleString('en-US')} files…`,
  linking: () => 'Linking files to their sessions…',
  classifying: () => 'Judging what is safe to remove…',
  mapping: () => 'Drawing the map…'
};

function showProgress(progress, scanningText) {
  const phase = progress.waiting ? () => 'Waiting for a slow folder to answer…' : PHASES[progress.phase];
  setText('scan-status-title', phase ? phase(progress) : scanningText);
  if (progress.currentPath) {
    setText('scan-current-path', progress.currentPath);
    showFolderBeingRead(progress.currentPath, progress.discoveredArtifactCount);
  }
  showTotals(progress);
}

/** Live progress: the folder being scanned right now and running totals, until this scan ends. */
async function followProgress(run, scanningText) {
  while (run === scanRun) {
    try {
      const { permission, progress } = await apiRequest('/api/scan/progress');
      if (run !== scanRun) return;
      // A scan can ask before it reports any progress (an app folder it cannot read is found
      // first), so the question is shown whatever the progress says
      showScanPermission(permission || null);
      if (progress) showProgress(progress, scanningText);
    } catch {
      // Progress is best-effort; the scan request itself reports failures
    }
    await wait(150);
  }
}

function openScanningView(bundlePath) {
  const name = bundlePath ? appNameFromPath(bundlePath) : null;
  for (const id of ['app-picker-modal', 'empty-workspace-view', 'explorer-view']) document.getElementById(id).classList.add('hidden');
  document.getElementById('scanning-view').classList.remove('hidden');
  const scanningText = `Scanning ${name ?? 'folder'}…`;
  setText('scan-status-title', scanningText);
  setText('scan-current-path', 'Preparing…');
  showTotals({});
  const listed = (uiState.bootstrap?.availableBundles || []).find((b) => b.bundlePath === bundlePath);
  loadGraphAppIcon(listed || (bundlePath ? { name, bundlePath } : null));
  startLivePicture(name ?? 'Folder');
  uiState.scanningName = name ?? 'A folder';
  syncShellMenu();
  return scanningText;
}

/** Starts the scan and waits for its result. It runs in the background: it may wait for the user to allow a folder. */
async function resultOfScan(run, { bundlePath, workspacePath }) {
  const { job } = await apiRequest('/api/scan/start', 'POST', {
    bundlePath,
    workspacePaths: workspacePath ? [workspacePath] : [],
    background: true
  });
  // Cancelled before the backend had begun
  if (run === uiState.cancelledRun && !uiState.scanningName) await apiRequest('/api/scan/cancel', 'POST');
  for (;;) {
    await wait(300);
    const res = await apiRequest(`/api/scan/result?job=${job}`, 'GET');
    if (!res.pending) return res;
  }
}

async function executeScan(asked) {
  const run = ++scanRun;
  followProgress(run, openScanningView(asked.bundlePath));
  try {
    const res = await resultOfScan(run, asked);
    if (run !== scanRun) {
      // Cancelled just as it finished: the backend has it as its scan now, so the window shows it
      if (uiState.scanningName || run !== uiState.cancelledRun) return;
      showToast('The scan was already done when you cancelled it.');
    }
    showScanPermission(null);
    uiState.activeState = res.state;
    uiState.quarantine = res.quarantine || null;
    clearNodeSelection();
    showTotals(res.state.scan);
    transitionToExplorerView();
  } catch (err) {
    if (run !== scanRun) return;
    leaveScanningView();
    if (/SCAN_CANCELLED/.test(err.message || '')) return;
    // A folder that could not be scanned is not taken along with the next app
    uiState.pendingWorkspacePath = '';
    showToast(`Scan failed: ${err.message}`);
  } finally {
    if (run === scanRun) endScanRun();
  }
}

/* The Cancel button: the window leaves the scan at once, whatever it is still doing. */
export function cancelScanRun() {
  uiState.cancelledRun = scanRun;
  endScanRun();
}

/* The window is not scanning any more: what was meant for that scan is forgotten. */
function endScanRun() {
  scanRun += 1;
  uiState.scanningName = null;
  uiState.tabAfterScan = null;
  uiState.filesAfterScan = false;
  stopLivePicture();
  syncShellMenu();
}

/** What Full Disk Access is now, so turning it on is noticed. */
async function lookAtFullDiskAccess() {
  rememberPermissionStatus(await apiRequest('/api/permissions'));
  renderReopenHints(Boolean(uiState.settingsOpenedAt) && uiState.fullDiskAccess !== 'GRANTED');
}

/* A scan waiting to be allowed to read folders: which ones, and the user's answer. */
export function showScanPermission(request) {
  const modal = document.getElementById('scan-permission-modal');
  if (!request) {
    uiState.scanPermissionId = null;
    uiState.scanPermissionMac = false;
    modal.classList.add('hidden');
    return;
  }
  if (uiState.scanPermissionId === request.id) return;
  uiState.scanPermissionId = request.id;
  const mac = Boolean(request.settingsTarget);
  uiState.scanPermissionMac = mac;
  if (mac) lookAtFullDiskAccess().catch(() => {});
  document.getElementById('scan-permission-body').innerHTML = `
    <p class="inspector-note">${
      mac
        ? 'macOS did not let Artifact Atlas read these folders. To include them, turn on Full Disk Access for Artifact Atlas in System Settings, then choose Try Again. If it still cannot read them, macOS may need Artifact Atlas to be reopened; Skip goes on without them.'
        : 'The system did not let Artifact Atlas read these folders. Give your account access to them, then choose Try Again, or Skip to go on without them.'
    }</p>
    <div class="kv-list">${request.paths.map((p) => `<div class="kv-item"><span class="kv-key mono">${escapeHtml(shortPath(p))}</span></div>`).join('')}</div>
    ${request.more ? `<p class="inspector-note">and ${pluralize(request.more, 'more folder')}</p>` : ''}
    <p class="inspector-note">The scan waits until you choose.</p>`;
  document.getElementById('scan-permission-settings').classList.toggle('hidden', !mac);
  modal.classList.remove('hidden');
}

export async function answerScanPermission(decision) {
  const id = uiState.scanPermissionId;
  if (!id) return;
  showScanPermission(null);
  try {
    await apiRequest('/api/scan/permission', 'POST', { id, decision });
  } catch {
    // The scan has moved on (cancelled or finished)
  }
}

export function bindScanPermissionEvents() {
  document.getElementById('scan-permission-retry').addEventListener('click', () => answerScanPermission('retry'));
  document.getElementById('scan-permission-skip').addEventListener('click', () => answerScanPermission('skip'));
  document.getElementById('scan-permission-skip-all').addEventListener('click', () => answerScanPermission('skip-all'));
  document.getElementById('scan-permission-settings').addEventListener('click', () => {
    noteSettingsOpened('full-disk-access');
    openSystemTarget('settings:full-disk-access');
  });
}

/* Back to what was on screen before the scan: the last scan's map, or the start. */
export function leaveScanningView() {
  document.getElementById('scanning-view').classList.add('hidden');
  // The icon in the middle of the map is the shown app's again
  loadGraphAppIcon(appOnMap(uiState.activeState));
  if (uiState.activeState?.scan) {
    document.getElementById('explorer-view').classList.remove('hidden');
  } else {
    document.getElementById('empty-workspace-view').classList.remove('hidden');
  }
}
