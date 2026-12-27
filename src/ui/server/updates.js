import fs from 'node:fs';
import { keepMenuUpdate, readMenuUpdate } from '../../graph/menu-summary.js';
import { UPDATE_CHECK_BACKOFF_MS, UPDATE_CHECK_INTERVAL_MS, UPDATE_CHECK_MIN_GAP_MS, checkForUpdate, compareVersions, isRateLimited } from '../../platform/update-check.js';
import { WINDOWS_ZIP_ASSET_NAME, launchWindowsSwap, resolveWindowsInstallTarget, stageVerifiedWindowsPackage } from '../../platform/self-update-windows.js';
import { createStagingDir, downloadVerifiedRelease, installedCopy, launchSwap, mountedDiskImageCopies, readSwapFailure, resolveInstallTarget, stageVerifiedBundle } from '../../platform/self-update.js';
import { isPlainVersion } from './page.js';

/**
 * The new-version check and the update in place.
 *
 * The check is this app's only network request; it can be turned off, and its result is cached so
 * GitHub is asked at most once every five minutes however often the window asks (Check Now: at
 * most once every 30 seconds; after GitHub turned the address away for asking too often, not for
 * half an hour). Requests made at the same time share one. A check that fails keeps the last
 * version found, so the update button stays.
 */
export function createUpdates(atlas) {
  const { settings, dataDir, appVersion, options, isWindowsUpdate, appBundlePath, platform, liveHomeDir, saveSettings } = atlas;
  const systemApplicationsDir = options.systemApplicationsDir || '/Applications';
  const fetcher = () => options.updateFetch || globalThis.fetch;

  let cachedUpdate = null;
  let updateInFlight = null;
  // What an earlier run found counts until this one has asked, unless this copy is that version
  const versionBefore = settings.updateCheckEnabled ? readMenuUpdate(dataDir) : null;
  let foundBefore = compareVersions(versionBefore, appVersion) > 0 ? { latestVersion: versionBefore, updateAvailable: true } : null;

  /** The newer version the app's icon shows a mark for, or null. */
  const newerVersion = () => {
    const found = settings.updateCheckEnabled ? cachedUpdate || foundBefore : null;
    return found?.updateAvailable ? found.latestVersion : null;
  };
  let markedVersion = newerVersion();
  const refreshUpdateMark = () => {
    if (newerVersion() === markedVersion) return;
    markedVersion = newerVersion();
    try {
      if (settings.menuBar) keepMenuUpdate(dataDir, markedVersion);
      atlas.publishShell();
    } catch {
      // A check never fails for the mark; the next change of the menus says it
    }
  };

  const isCheckDue = (force) => {
    const age = cachedUpdate ? Date.now() - Date.parse(cachedUpdate.checkedAt) : Infinity;
    if (isRateLimited(cachedUpdate)) return age >= UPDATE_CHECK_BACKOFF_MS;
    return age >= UPDATE_CHECK_INTERVAL_MS || (force && age >= UPDATE_CHECK_MIN_GAP_MS);
  };
  const askGitHub = async () => {
    const previous = cachedUpdate || foundBefore;
    try {
      const result = await checkForUpdate({ currentVersion: appVersion, fetchImpl: fetcher() });
      const { latestVersion, updateAvailable } = previous || {};
      cachedUpdate = result.error && latestVersion ? { ...result, latestVersion, updateAvailable } : result;
      refreshUpdateMark();
    } finally {
      updateInFlight = null;
    }
  };
  const updateStatus = async ({ force = false } = {}) => {
    if (!settings.updateCheckEnabled) {
      return { enabled: false, currentVersion: appVersion, updateAvailable: false, install: installStatus() };
    }
    if (isCheckDue(force)) {
      updateInFlight ||= askGitHub();
      await updateInFlight;
    }
    return { enabled: true, ...cachedUpdate, install: installStatus() };
  };
  /** The user turned the check on or off: what was found before no longer counts. */
  const setUpdateCheck = (enabled) => {
    settings.updateCheckEnabled = enabled;
    saveSettings();
    cachedUpdate = null;
    foundBefore = null;
    refreshUpdateMark();
  };

  // In-place update. Only a packaged copy in a writable folder can replace itself; any other
  // copy is sent to the download page instead.
  const installState = { phase: 'idle', error: null, received: 0, total: 0 };
  const installTarget = () =>
    isWindowsUpdate
      ? resolveWindowsInstallTarget({ installDir: appBundlePath, localAppData: options.localAppData })
      : resolveInstallTarget({
          appBundlePath,
          platform,
          homeDir: liveHomeDir,
          systemApplicationsDir,
          // Where a translocated copy was opened from, as the Mac app read it from the system
          originalBundlePath: options.originalBundlePath !== undefined ? options.originalBundlePath : process.env.ATLAS_ORIGINAL_APP_BUNDLE || null
        });

  // What became of an update started before this launch, each told once:
  // it did not finish (still the old version), and the helper's log says why;
  let lastFailure = null;
  // it installed this copy somewhere else (from the disk image into Applications), so the Dock
  // icon the user opened it from still names the old copy;
  let relocatedFrom = null;
  // it is done: the window opens on the sorted files (update-animation.js)
  let justUpdated = null;
  const settlePendingUpdate = () => {
    const { version, stagingDir, from, relocatedFrom: movedFrom } = settings.pendingUpdate;
    if (version !== appVersion) {
      lastFailure = { version, detail: readSwapFailure(stagingDir) || 'the app was reopened before the new version was in place' };
    } else {
      justUpdated = { version: appVersion, from: isPlainVersion(from) ? from : null };
      if (movedFrom && movedFrom !== appBundlePath) relocatedFrom = movedFrom;
    }
    settings.pendingUpdate = null;
    try {
      saveSettings();
    } catch {
      // The notice is still shown for this launch
    }
  };
  if (settings.pendingUpdate && !atlas.isBackgroundCheck) settlePendingUpdate();
  const takeJustUpdated = () => {
    const update = justUpdated;
    justUpdated = null;
    return update;
  };

  // Where this copy runs, so the window can say which copy the Dock should keep: the disk
  // image's copy is never updated in place, and one in Applications may already exist.
  const runningCopy = () => {
    if (isWindowsUpdate || platform !== 'darwin' || !appBundlePath) return null;
    const onDiskImage = appBundlePath.startsWith('/Volumes/');
    return {
      path: appBundlePath,
      onDiskImage,
      installed: onDiskImage ? installedCopy({ appBundlePath, homeDir: liveHomeDir, systemApplicationsDir }) : null,
      // The app's disk images still mounted while another copy runs: Spotlight, Launchpad or a
      // Dock icon may open their old copy, which then installs updates beside this one
      mountedImages: onDiskImage ? [] : mountedDiskImageCopies({ volumesDir: options.volumesDir || '/Volumes' }),
      relocatedFrom
    };
  };
  const installStatus = () => {
    const { phase, error, received, total } = installState;
    return { ...installTarget(), copy: runningCopy(), lastFailure, phase, error, received, total };
  };

  /** Downloads the release and unpacks it once every check of it passed (platform/self-update.js). */
  const fetchAndCheck = async (status, stagingDir) => {
    const zipPath = await downloadVerifiedRelease({
      version: status.latestVersion,
      stagingDir,
      fetchImpl: fetcher(),
      onProgress: (p) => Object.assign(installState, p),
      ...(isWindowsUpdate ? { assetName: WINDOWS_ZIP_ASSET_NAME } : {})
    });
    installState.phase = 'verifying';
    return isWindowsUpdate
      ? stageVerifiedWindowsPackage({ zipPath, stagingDir, expectedVersion: status.latestVersion })
      : stageVerifiedBundle({ zipPath, stagingDir, expectedVersion: status.latestVersion });
  };
  /** Starts the helper, which waits for the app (this backend's parent) to quit, swaps it and reopens it. */
  const startSwap = async ({ targetPath, staged, stagingDir }) => {
    const appPid = options.appPid || process.ppid;
    if (!isWindowsUpdate) {
      launchSwap({ appBundlePath: targetPath, runningBundlePath: appBundlePath, stagedBundle: staged, appPid, stagingDir });
      return;
    }
    await launchWindowsSwap({ installDir: targetPath, runningDir: appBundlePath, stagedDir: staged, appPid, stagingDir });
    // The window closes itself next; the launcher must quit with it, not stay by the clock
    atlas.publishShell({ closing: true });
  };
  const giveUp = (err, stagingDir) => {
    Object.assign(installState, { phase: 'failed', error: err.message });
    if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true });
    // Already reported here; nothing is left for the next launch to report
    if (!settings.pendingUpdate) return;
    settings.pendingUpdate = null;
    try {
      saveSettings();
    } catch {
      // On a full disk the reason the update failed is what the user needs to see
    }
  };
  const installUpdate = async () => {
    const possible = installTarget();
    if (!possible.ok) throw new Error(possible.reason);
    if (installState.phase !== 'idle' && installState.phase !== 'failed') throw new Error('UPDATE_ALREADY_RUNNING');
    // From here on, before anything is waited for: a second click must not start a second update
    Object.assign(installState, { phase: 'downloading', error: null, received: 0, total: 0 });
    let stagingDir = null;
    try {
      const status = await updateStatus({ force: true });
      if (!status.updateAvailable) throw new Error('NO_UPDATE_AVAILABLE');
      stagingDir = createStagingDir();
      const staged = await fetchAndCheck(status, stagingDir);
      installState.phase = 'restarting';
      settings.pendingUpdate = {
        version: status.latestVersion,
        from: appVersion,
        stagingDir,
        ...(possible.relocates && !isWindowsUpdate ? { relocatedFrom: appBundlePath } : {})
      };
      saveSettings();
      await startSwap({ targetPath: possible.targetPath, staged, stagingDir });
      return { version: status.latestVersion };
    } catch (err) {
      giveUp(err, stagingDir);
      throw err;
    }
  };

  return { newerVersion, updateStatus, setUpdateCheck, installUpdate, takeJustUpdated };
}
