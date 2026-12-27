/** The window from its start: what the backend has to show, and every part's controls. */
import { finishUpdateView } from '/update-animation.js';
import { apiRequest } from '/window/api.js';
import { bindDropzoneEvents, handleDroppedOrSelectedBundle, openAppPickerModal, previewIdentifiedBundleInModal, renderDraggableBundles } from '/window/choose-app.js';
import { showFilesLeftSinceReview } from '/window/cleanup-review.js';
import { clearNodeSelection } from '/window/details.js';
import { bindExplorerControls, showAfterMove } from '/window/explorer.js';
import { initGraphCanvas } from '/window/map-canvas.js';
import { bindPermissionsEvents } from '/window/permissions.js';
import { bindPurgeEvents, updateQuarantineCountPill } from '/window/quarantine.js';
import { requestScan } from '/window/scanning.js';
import { bindUnusedEvents } from '/window/scheduled-cleanup.js';
import { bindContextualToolbarEvents } from '/window/selection.js';
import { syncMenuBar } from '/window/settings-parts.js';
import { openSettingsModal } from '/window/settings.js';
import { handleShellAction, listenForShellActions, syncShellMenu } from '/window/shell-menus.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { checkForAppUpdate, installOrOpenUpdate } from '/window/updates.js';
import { deviceName, escapeHtml, fileManagerName, formatBytes, isWindows, pluralize } from '/window/words.js';

async function initApp() {
  // Expose hooks for the native macOS SwiftUI + WKWebView host application
  window.handleNativeMacOSAppDrop = (bundlePath) => {
    if (bundlePath) {
      handleDroppedOrSelectedBundle(String(bundlePath).trim());
    }
  };
  // The Dock menu's items
  window.handleNativeShellAction = (action) => handleShellAction(action);
  window.handleNativeMacOSWorkspacePicked = (workspacePath) => {
    if (workspacePath) {
      uiState.pendingWorkspacePath = String(workspacePath).trim();
      requestScan({
        bundlePath: uiState.pendingBundlePath || null,
        workspacePath: uiState.pendingWorkspacePath
      });
    }
  };

  bindTopBarEvents();
  bindDropzoneEvents();
  bindExplorerControls();
  bindContextualToolbarEvents();
  bindModalEvents();
  initGraphCanvas();

  bindPermissionsEvents();
  bindPurgeEvents();
  bindUnusedEvents();

  // Inside the macOS app (WKWebView) the real window controls overlap the top-left corner
  if (/AppleWebKit/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent)) {
    document.documentElement.classList.add('native-shell');
  }

  // Permissions are asked when a scan of a real application starts (see requestScan), and
  // can be changed afterwards under Settings → Permissions.
  uiState.ready = loadBootstrap().then(syncShellMenu);
  await uiState.ready;
}

/**
 * (Re)loads server state. Called at startup and whenever the data scope changes.
 */
export async function loadBootstrap() {
  try {
    const boot = await apiRequest('/api/bootstrap');
    uiState.bootstrap = boot;
    // What the scheduled deletion did while the app was closed or in the background, told once
    const sd = boot.lastScheduledDeletion;
    if (sd && (sd.deleted || sd.neededAgain || sd.unscheduled)) {
      setTimeout(() => showToast(
        `${sd.deleted ? `Deleted ${pluralize(sd.deleted, 'file')} (${formatBytes(sd.freedBytes)}) that had waited in Quarantine.` : ''}${
          sd.neededAgain ? ` ${pluralize(sd.neededAgain, 'file')} ${sd.neededAgain === 1 ? 'was' : 'were'} made again by ${sd.neededAgain === 1 ? 'its app and is' : 'their apps and are'} kept.` : ''
        }${
          sd.unscheduled ? ` ${pluralize(sd.unscheduled, 'file')} in Quarantine will not be deleted by schedule any more: ${sd.unscheduled === 1 ? 'it may be something its app does' : 'they may be something their apps do'} not make again. See the Quarantine tab.` : ''
        }`.trim(), sd.unscheduled ? 14000 : 8000), 800);
    }
    syncMenuBar().catch(() => {});
    syncShellMenu();
    listenForShellActions();
    uiState.quarantine = boot.quarantine || null;
    uiState.pendingWorkspacePath = boot.defaultWorkspacePath || '';
    uiState.pendingBundlePath = null;

    const isLive = boot.mode === 'live';
    document.getElementById('demo-env-badge').classList.toggle('hidden', isLive);
    document.getElementById('live-env-badge').classList.toggle('hidden', !isLive);
    document.getElementById('bundle-dock-caption').textContent = isLive
      ? `AI apps on ${deviceName()}`
      : 'Sample apps';
    applyPlatformWording();
    document.getElementById('custom-bundle-path-input').value = '';

    renderDraggableBundles(boot.availableBundles || []);
    updateQuarantineCountPill();
    return boot;
  } catch (err) {
    // Without the list there is nothing to start from: say so in its place, with a way on
    const list = document.getElementById('draggable-bundles-list');
    list.innerHTML = `<p class="insight-quiet">The list of apps could not be read (${escapeHtml(err.message)}).</p><button class="secondary-btn" type="button">Try Again</button>`;
    list.querySelector('button').addEventListener('click', (e) => {
      e.target.disabled = true;
      loadBootstrap();
    });
    return null;
  }
}

/* Text that names the system: the Mac wording is in the markup, Windows replaces it. */
function applyPlatformWording() {
  const win = isWindows();
  document.getElementById('live-env-badge').textContent = win ? 'Your PC' : 'Your Mac';
  document.getElementById('ctx-reveal-finder-btn').textContent = `Show in ${fileManagerName()}`;
  const picker = Boolean(uiState.bootstrap?.systemPicker);
  document.getElementById('browse-app-btn').classList.toggle('hidden', !picker);
  document.getElementById('browse-workspace-btn').classList.toggle('hidden', !picker);
  document.getElementById('dropzone-how').textContent = win
    ? 'Drag a program or its Start Menu shortcut here, pick an app from the list below, or browse for one in Choose App.'
    : 'Drag an app from the Applications folder in Finder. Apps cannot be dragged out of the Dock; pick one from the list below instead.';
  document.getElementById('dropzone-headline').textContent = win
    ? 'Drop or choose an app to see what it left behind.'
    : 'Drop an app to see what it left behind.';
  document.getElementById('custom-bundle-path-input').placeholder = win
    ? 'C:\\Users\\you\\AppData\\Local\\Programs\\cursor\\Cursor.exe'
    : '/Applications/Claude.app';
  document.getElementById('custom-workspace-path-input').placeholder = win
    ? 'C:\\Users\\you\\Projects\\my-project'
    : '/Users/you/Projects/my-project';
}

function bindTopBarEvents() {
  document.getElementById('back-to-dropzone-btn').addEventListener('click', () => {
    document.getElementById('explorer-view').classList.add('hidden');
    document.getElementById('scanning-view').classList.add('hidden');
    document.getElementById('empty-workspace-view').classList.remove('hidden');
    document.getElementById('back-to-dropzone-btn').classList.add('hidden');
  });

  document.getElementById('settings-btn').addEventListener('click', () => {
    openSettingsModal();
  });
}

function bindModalEvents() {
  const closePicker = () =>
    document.getElementById('app-picker-modal').classList.add('hidden');
  document.getElementById('close-picker-modal-btn').addEventListener('click', closePicker);
  document.getElementById('cancel-picker-modal-btn').addEventListener('click', closePicker);

  document.getElementById('identify-custom-bundle-btn').addEventListener('click', async () => {
    const val = document.getElementById('custom-bundle-path-input').value.trim();
    if (val) {
      await previewIdentifiedBundleInModal(val);
    }
  });

  document.getElementById('authorize-start-scan-btn').addEventListener('click', async () => {
    const bundlePath = document.getElementById('custom-bundle-path-input').value.trim();
    const wsPath = document.getElementById('custom-workspace-path-input').value.trim();
    uiState.pendingWorkspacePath = wsPath;
    await requestScan({
      bundlePath: bundlePath || null,
      workspacePath: wsPath || null
    });
  });

  const closeCleanup = () =>
    document.getElementById('cleanup-review-modal').classList.add('hidden');
  document.getElementById('close-cleanup-modal-btn').addEventListener('click', closeCleanup);
  document.getElementById('cancel-cleanup-modal-btn').addEventListener('click', closeCleanup);

  document.getElementById('confirm-quarantine-btn').addEventListener('click', async () => {
    if (!uiState.pendingReview?.confirmationToken) return;
    const confirmBtn = document.getElementById('confirm-quarantine-btn');
    if (confirmBtn.disabled) return;
    // A large selection takes minutes: the button says so and the count moves
    const label = confirmBtn.textContent;
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Moving…';
    let progress = null;
    try {
      // Started in the background; the window asks how far it is and takes the result at the end
      await apiRequest('/api/cleanup/quarantine', 'POST', {
        artifactIds: Array.from(uiState.selectedArtifactIds),
        confirmationToken: uiState.pendingReview.confirmationToken,
        allowHighRiskSingleOverride: uiState.allowHighRiskSingleOverride,
        background: true
      });
      await new Promise((resolve) => {
        progress = setInterval(async () => {
          try {
            const state = await apiRequest('/api/cleanup/quarantine/progress', 'GET');
            const p = state.progress;
            if (p && p.total) confirmBtn.textContent = `Moving ${p.done.toLocaleString('en-US')} of ${p.total.toLocaleString('en-US')}…`;
            if (!p) resolve();
          } catch {
            // Asked again on the next tick
          }
        }, 700);
      });
      clearInterval(progress);
      const res = await apiRequest('/api/cleanup/quarantine/result', 'GET');

      const leftFiles = res.leftSinceReview > 0 ? res.blockedItems || [] : [];
      if (leftFiles.length > 0) {
        showFilesLeftSinceReview(res.quarantinedEntries.length, leftFiles, res.leftSinceReview);
      } else {
        closeCleanup();
      }
      clearNodeSelection();
      showAfterMove(res);

      showToast(`Moved ${pluralize(res.quarantinedEntries.length, 'file')} to Quarantine. The space is freed when you empty old files there.`, 6000);
    } catch (err) {
      if (/BUSY_MOVING/.test(err.message || '')) {
        showToast(err.message.replace(/^BUSY_MOVING: /, ''));
        return;
      }
      const expired = /EXPLICIT_CONFIRMATION_REQUIRED/.test(err.message || '');
      showToast(
        expired
          ? 'The review is out of date (files changed, or it was open over ten minutes). Nothing was moved. Review the selection again.'
          : `Could not move to Quarantine: ${err.message}`
      );
      if (expired) closeCleanup();
    } finally {
      if (progress) clearInterval(progress);
      confirmBtn.disabled = false;
      confirmBtn.textContent = label;
    }
  });

  const closeSettings = () =>
    document.getElementById('settings-modal').classList.add('hidden');
  document.getElementById('close-settings-modal-btn').addEventListener('click', closeSettings);
  document.getElementById('done-settings-modal-btn').addEventListener('click', closeSettings);

  document.getElementById('reset-demo-sandbox-btn').addEventListener('click', async () => {
    try {
      const res = await apiRequest('/api/demo/reset', 'POST');
      renderDraggableBundles(res.availableBundles || []);
      closeSettings();
      document.getElementById('back-to-dropzone-btn').click();
      showToast('Sample data reset.');
    } catch (err) {
      showToast(`Could not reset: ${err.message}`);
    }
  });
}

window.addEventListener('DOMContentLoaded', () => {
  initApp();
  // The first start of a new version (the backend marks the page once)
  const { updatedTo, updatedFrom } = document.documentElement.dataset;
  if (updatedTo) finishUpdateView(updatedTo, updatedFrom).finally(() => document.documentElement.classList.remove('is-opening'));
  document.getElementById('update-available-btn').addEventListener('click', installOrOpenUpdate);
  checkForAppUpdate();
  // A window that stays open keeps looking, so a new version shows up without a restart.
  // The backend asks GitHub at most once every five minutes however often it is asked.
  setInterval(checkForAppUpdate, 5 * 60 * 1000);
  const checkWhenBack = () => {
    if (!document.hidden && Date.now() - (uiState.updateCheckedAt || 0) > 60 * 1000) {
      checkForAppUpdate();
    }
  };
  document.addEventListener('visibilitychange', checkWhenBack);
  window.addEventListener('focus', checkWhenBack);
  // The Mac app has these in its File menu; a window on Windows has no menu
  window.addEventListener('keydown', (e) => {
    if (!isWindows() || !e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'o') return;
    e.preventDefault();
    if (uiState.scanningName || document.querySelector('.modal-backdrop:not(.hidden)')) return;
    document.getElementById(e.shiftKey ? 'browse-workspace-btn' : 'choose-app-btn').dispatchEvent(new Event('click'));
    if (e.shiftKey) openAppPickerModal(true);
  });
});
