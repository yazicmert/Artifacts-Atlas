/** A new version: the check, and the button that installs it. */
import { startUpdateView } from '/update-animation.js';
import { apiRequest } from '/window/api.js';
import { renderAppCopyNotice } from '/window/app-copy-notice.js';
import { openSystemTarget } from '/window/permissions.js';
import { syncShellMenu } from '/window/shell-menus.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { isWindows } from '/window/words.js';

const UPDATE_BLOCKED_REASONS = {
  FOLDER_NOT_WRITABLE: 'This copy is in a folder you cannot change, and neither Applications folder can be written to',
  TRANSLOCATED: 'macOS is running this copy from a temporary location and no Applications folder can be written to',
  RUNNING_FROM_DISK_IMAGE: 'This copy runs from the disk image and no Applications folder can be written to',
  NOT_PACKAGED: 'This copy runs from source',
  NOT_MACOS: null,
  NOT_PACKAGED_WINDOWS: null
};

// A download that is not what the project published. The download page has the same file, so
// the window never leads there after one of these.
const UPDATE_REFUSED_REASONS = {
  UPDATE_SIGNED_BY_SOMEONE_ELSE: 'it was not signed by the developer of Artifact Atlas',
  UPDATE_SIGNATURE_BROKEN: 'its signature does not match its files',
  UPDATE_DIGEST_MISMATCH: 'it is not the file its release lists',
  UPDATE_BUNDLE_ID_MISMATCH: 'it is not Artifact Atlas',
  UPDATE_VERSION_MISMATCH: 'it is not the version its release names'
};
const updateRefused = (install) => (install?.phase === 'failed' && UPDATE_REFUSED_REASONS[install.error]) || null;
const refusedText = (why) =>
  `The update was refused: ${why}. Nothing was changed. Please do not install it by hand, and tell the project under Settings, Help.`;

/** What the button says while an update is on its way, or failed. */
const PHASE_LABELS = {
  downloading: ({ latestVersion, install }) => {
    const share = install.total > 0 ? ` ${Math.round((install.received / install.total) * 100)}%` : '';
    return `Downloading ${latestVersion}…${share}`;
  },
  verifying: () => 'Checking the download…',
  restarting: () => 'Restarting…',
  failed: ({ install }) => (updateRefused(install) ? 'Update refused' : 'Update failed. Open download page')
};

const whereInstalled = (update) => (update.install?.relocates ? ' in Applications' : '');

function pillLabel(update) {
  const label = PHASE_LABELS[update.install?.phase];
  if (label) return label(update);
  return uiState.updateArmed ? `Install ${update.latestVersion}${whereInstalled(update)} and restart?` : `Update available: ${update.latestVersion}`;
}

function pillTitle(update) {
  const refused = updateRefused(update.install);
  if (refused) return refusedText(refused);
  return update.install?.ok
    ? `You have ${update.currentVersion}. Click to download, check and install the new version${whereInstalled(update)}.`
    : `You have ${update.currentVersion}. Open the download page.`;
}

// Shows a button in the title bar when a newer version has been released.
export function renderUpdatePill() {
  const pill = document.getElementById('update-available-btn');
  if (!pill) return;
  const update = uiState.update;
  const isOffered = Boolean(update?.enabled && update.updateAvailable);
  pill.classList.toggle('hidden', !isOffered);
  if (!isOffered) return;
  pill.disabled = ['downloading', 'verifying', 'restarting'].includes(update.install?.phase);
  pill.textContent = pillLabel(update);
  pill.title = pillTitle(update);
  pill.classList.toggle('armed', Boolean(uiState.updateArmed));
}

/** The first click asks; without a second one the button is back to what it said. */
function armUpdate() {
  uiState.updateArmed = true;
  renderUpdatePill();
  setTimeout(() => {
    if (!uiState.updateArmed) return;
    uiState.updateArmed = false;
    renderUpdatePill();
  }, 8000);
}

function showInstall(update, view) {
  uiState.update = update;
  renderUpdatePill();
  view?.update(update.install);
}

/** Follows the download until the returned function is called. */
function followInstall(view) {
  const poll = setInterval(async () => {
    try {
      const { update } = await apiRequest('/api/update');
      const phase = update.install?.phase;
      if (uiState.updateInstalling && phase && phase !== 'idle') showInstall(update, view);
    } catch {
      // The backend stops while the app restarts
    }
  }, 250);
  return () => clearInterval(poll);
}

function onInstallFailed(update, err) {
  uiState.updateInstalling = false;
  showInstall({ ...update, install: { ...update.install, phase: 'failed', error: err.message } });
  // The reason stays on screen; the button now leads to the download page, unless it was refused
  const refused = updateRefused(uiState.update.install);
  if (refused) showToast(refusedText(refused), 15000);
  else showToast(`The update could not be installed (${err.message}). Nothing was changed.`, 12000);
}

async function installUpdate(update) {
  uiState.updateArmed = false;
  uiState.updateInstalling = true;
  // Drawn while the update runs, never waited for
  const view = startUpdateView(update.latestVersion, update.currentVersion);
  showInstall({ ...update, install: { ...update.install, phase: 'downloading', received: 0, total: 0 } }, view);
  const stopFollowing = followInstall(view);
  try {
    await apiRequest('/api/update/install', 'POST', {});
    stopFollowing();
    showInstall({ ...uiState.update, install: { ...update.install, phase: 'restarting' } }, view);
    if (!view?.isOpen()) showToast(`Installing ${update.latestVersion}. Artifact Atlas will reopen in a moment.`);
    // On Windows the window is a browser app window: closing it lets the launcher quit, so
    // the helper can replace the app and open it again
    if (isWindows()) setTimeout(() => window.close(), 1500);
  } catch (err) {
    stopFollowing();
    view?.close();
    onInstallFailed(update, err);
  }
}

// The update button: the first click asks, the second downloads, checks and installs, then
// the app restarts. A copy that cannot be replaced where it is goes into Applications. Only
// when nothing can be installed from here does the button open the download page, and it
// says why first.
export async function installOrOpenUpdate() {
  const { update } = uiState;
  const refused = updateRefused(update?.install);
  if (refused) {
    showToast(refusedText(refused), 15000);
    return;
  }
  if (update?.install?.phase === 'failed') {
    openSystemTarget('update:latest');
    return;
  }
  if (!update?.install?.ok) {
    const why = UPDATE_BLOCKED_REASONS[update?.install?.reason];
    if (why) showToast(`${why}, so the update cannot be installed from here. Opening the download page.`, 12000);
    openSystemTarget('update:latest');
    return;
  }
  if (uiState.updateArmed) await installUpdate(update);
  else armUpdate();
}

// When the last check reached GitHub, in words, and why it did not if it did not
export function updateCheckedText(update) {
  const at = Date.parse(update?.checkedAt || '');
  if (!Number.isFinite(at)) return '';
  const minutes = Math.floor((Date.now() - at) / 60000);
  const ago = minutes < 1 ? 'just now' : minutes === 1 ? '1 minute ago' : minutes < 60 ? `${minutes} minutes ago` : 'over an hour ago';
  if (update.error === 'HTTP_403' || update.error === 'HTTP_429') {
    return `GitHub asked to wait (too many checks from this network); trying again in half an hour. Last asked ${ago}.`;
  }
  if (update.error) return `Could not reach GitHub ${ago}. It tries again every 5 minutes.`;
  return `Checked ${ago}. Looks again every 5 minutes while open.`;
}

// A version found while the window is open is announced once, besides the button
export function noteNewVersion(update) {
  if (!update?.enabled || !update.updateAvailable || !update.latestVersion) return;
  if (uiState.announcedVersion === update.latestVersion) return;
  const first = uiState.announcedVersion === undefined;
  uiState.announcedVersion = update.latestVersion;
  if (!first) showToast(`Artifact Atlas ${update.latestVersion} is available. Use the button at the top to update.`, 8000);
}

export async function checkForAppUpdate({ force = false } = {}) {
  if (uiState.updateInstalling) return;
  uiState.updateCheckedAt = Date.now();
  try {
    const res = force ? await apiRequest('/api/update', 'POST', { checkNow: true }) : await apiRequest('/api/update');
    if (uiState.updateInstalling) return;
    const firstLook = !uiState.update;
    uiState.update = res.update;
    renderUpdatePill();
    if (firstLook) uiState.announcedVersion = res.update.updateAvailable ? res.update.latestVersion : null;
    else noteNewVersion(res.update);
    // An update started before this launch did not finish: say so once
    if (firstLook && res.update.install?.lastFailure) {
      const failure = res.update.install.lastFailure;
      showToast(`Version ${failure.version} could not be installed: ${failure.detail}. This is still ${res.update.currentVersion}.`, 12000);
    }
    if (firstLook) renderAppCopyNotice(res.update);
    syncShellMenu();
  } catch {
    // Offline or blocked: stay quiet
  }
}
