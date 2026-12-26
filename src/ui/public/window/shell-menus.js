/** The menus outside the window: the Dock menu on a Mac, the taskbar's jump list and the notification area on Windows (src/ui/shell-bridge.js). */
import { apiRequest } from '/window/api.js';
import { handleDroppedOrSelectedBundle, openAppPickerModal } from '/window/choose-app.js';
import { showExplorerTab } from '/window/explorer.js';
import { openSettingsModal } from '/window/settings.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { checkForAppUpdate } from '/window/updates.js';
import { deviceName, formatBytes } from '/window/words.js';

function hasShellMenu() {
  return Boolean(window.webkit?.messageHandlers?.atlasDock || uiState.bootstrap?.windowsShell);
}

/* Says what those menus have to offer now. Asked after anything that changes it. */
export async function syncShellMenu() {
  if (!hasShellMenu()) return;
  try {
    const scanning = uiState.scanningName || null;
    const state = await apiRequest('/api/shell', 'POST', { scanning });
    const quarantine = state.quarantineBytes > 0 ? formatBytes(state.quarantineBytes) : null;
    await window.webkit?.messageHandlers?.atlasDock?.postMessage({ recent: state.recent.map((a) => a.name), scanning, update: state.update, quarantine });
  } catch {
    // The menus keep what they had; the next change tries again
  }
}

/* An item chosen in one of those menus, or an app's row in the summary: the same as the window's
   own button for it, with the same questions. A dialog that is open is not swept away: it may be
   in the middle of a decision. */
export async function handleShellAction({ action, name = '', bundleId = null, twin = null } = {}) {
  // Chosen while the window was still opening
  await uiState.ready;
  // Asked before anything else, so nothing below waits and a second click finds the first one's scan
  let app = null;
  const ofApp = action === 'scan-app' || action === 'new-files';
  if (ofApp) {
    try {
      app = (await apiRequest('/api/shell/app', 'POST', { name, bundleId, twin })).app;
    } catch (err) {
      showToast(`Could not scan ${name || 'that app'}: ${err.message}`);
      return;
    }
  }
  const openDialog = [...document.querySelectorAll('.modal-backdrop:not(.hidden)')];
  const settings = document.getElementById('settings-modal');
  if (openDialog.some((d) => d !== settings && d.id !== 'app-picker-modal')) {
    showToast('Finish or close the open window first.');
    return;
  }
  openDialog.forEach((d) => d.classList.add('hidden'));
  if (action === 'settings') return openSettingsModal();
  if (action === 'update') return showUpdateFromMenu();
  if (uiState.scanningName) {
    showToast(`${uiState.scanningName} is still being scanned.`);
    return;
  }
  if (action === 'scan') return openAppPickerModal();
  if (ofApp) {
    // What was asked last counts, not a Wrapped that waited for another app
    uiState.tabAfterScan = null;
    uiState.filesAfterScan = action === 'new-files' && Boolean(app);
    if (app) {
      uiState.menuApp = app;
      return handleDroppedOrSelectedBundle(app.bundlePath);
    }
    showToast(`${name || 'That app'} was not found on ${deviceName()}. If you moved it, choose it here.`, 8000);
    return openAppPickerModal();
  }
  if (action === 'quarantine') return showExplorerTab('quarantine');
  if (action === 'wrapped') {
    if (uiState.activeState?.scan) return showExplorerTab('wrapped');
    // Wrapped is about one scanned app: it opens when the scan of the app chosen now is done
    uiState.tabAfterScan = 'wrapped';
    showToast('Choose an app. Wrapped opens when it has been scanned.', 6000);
    return openAppPickerModal();
  }
}

async function showUpdateFromMenu() {
  await checkForAppUpdate({ force: true });
  const update = uiState.update;
  if (!update?.enabled) {
    uiState.settingsTab = 'general';
    openSettingsModal();
    showToast('Checking for new versions is turned off. You can turn it on here.', 6000);
  } else if (update.updateAvailable) {
    showToast(`Artifact Atlas ${update.latestVersion} is available. Use the button at the top to update.`, 8000);
    document.getElementById('update-available-btn').focus();
  } else {
    showToast(update.error ? 'Could not reach GitHub to check for a new version.' : `Artifact Atlas ${update.currentVersion} is the latest version.`);
  }
}

/* Windows: actions come from ArtifactAtlas.exe through the backend, as an event stream. */
export function listenForShellActions() {
  if (!uiState.bootstrap?.windowsShell || uiState.shellEvents) return;
  uiState.shellEvents = new EventSource('/api/shell/actions');
  uiState.shellEvents.onmessage = (e) => {
    try {
      handleShellAction(JSON.parse(e.data));
    } catch {
      // Not an action
    }
  };
}
