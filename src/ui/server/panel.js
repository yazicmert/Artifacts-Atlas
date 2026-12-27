import '../public/icons.js'; // globalThis.AtlasIcons, the same choice of logos as in the window
import { extensionIconOfApp, keepMenuIcon } from '../../discovery/menu-icons.js';
import { MAX_APPS, readMenuCheck, writeMenuSummary } from '../../graph/menu-summary.js';
import { PermissionStatus, probeFullDiskAccess } from '../../platform/permissions.js';
import { checkApps, needsWindow } from '../../monitoring/background-check.js';
import { isBroadUserFolder } from '../../platform/broad-folders.js';
import { LiveActivity, removeLive } from '../../monitoring/live-activity.js';
import { recordMatcher } from '../../monitoring/record-paths.js';

/** What the app shows outside its window: the menus, the summary's numbers and which app is at work. */
export function createPanel(atlas) {
  const { shell, settings, dataDir, activeService, clock, currentMode, options, platform, liveHomeDir, isBackgroundCheck } = atlas;
  const hasFullDiskAccess = () => probeFullDiskAccess({ platform, homeDir: liveHomeDir }) === PermissionStatus.GRANTED;

  let shellNow = {};
  const publishShell = (changes = {}) => {
    shellNow = { ...shellNow, ...changes };
    // Nobody reads it unless ArtifactAtlas.exe started this backend
    if (shell.enabled) shell.publish({ ...shellNow, update: atlas.newerVersion(), recent: atlas.recentApps().map((a) => a.name), menuBar: settings.menuBar });
  };

  // The numbers of the Mac app's menu bar summary, written after anything that changes them
  // while the user has it on. What a scan found to remove is kept with it either way, so the
  // summary knows it once it is turned on.
  // The icon of the user's own copy, else of its editor extension, else a logo Atlas ships
  const menuPicture = (service) => (app) => ({
    icon: keepMenuIcon(dataDir, atlas.cachedAppIcon(app.bundlePath || '') || extensionIconOfApp(app, service.platformServices.homeDir)),
    logo: globalThis.AtlasIcons.logoForApp(app)
  });

  const putMenuSummary = (check = readMenuCheck(dataDir)) => {
    const service = activeService();
    writeMenuSummary(
      dataDir,
      service.menuSummary({ now: clock(), picture: menuPicture(service), update: atlas.newerVersion(), check: { ...check, everyMinutes: settings.checkEveryMinutes }, live: settings.live })
    );
  };

  // Soon after rather than at once, so the answer to the window does not wait for it
  let menuSummaryTimer = null;
  const stopMenuSummary = () => clearTimeout(menuSummaryTimer);
  const refreshMenuSummary = () => {
    stopMenuSummary();
    menuSummaryTimer = setTimeout(() => {
      syncLive();
      // The sample data is never shown there
      if (currentMode() !== 'live') return;
      try {
        const service = activeService();
        service.keepScanNumbers({ choices: atlas.cleanupChoicesOf(service.activeState), now: clock() });
        if (!settings.menuBar) return;
        putMenuSummary();
      } catch {
        // The menu keeps the numbers it has; the next change writes them again
      }
    }, options.menuSummaryDelayMs ?? 400);
    menuSummaryTimer.unref?.();
  };

  /** Scans the apps the panel shows again and keeps their numbers (monitoring/background-check.js). */
  const checkScannedApps = async ({ isStopped } = {}) => {
    // The panel shows it, so without the panel there is nobody to tell
    if (currentMode() !== 'live' || !settings.menuBar) return null;
    const service = activeService();
    const access = { platform, homeDir: liveHomeDir, hasFullDiskAccess: hasFullDiskAccess() };
    const result = await checkApps(atlas.scannedApps().slice(0, MAX_APPS), {
      isStopped,
      needsWindow: (app) => needsWindow(dataFoldersOf(app), access),
      scan: async ({ bundlePath }) => {
        await service.scanAndAnalyze({ ...atlas.scanArgsFor({ bundlePath, workspacePaths: [] }), refresh: true, background: true });
        service.keepScanNumbers({ choices: atlas.cleanupChoicesOf(service.activeState), now: clock() });
      }
    });
    if (!isStopped?.()) putMenuSummary({ at: new Date(clock()).toISOString(), needWindow: result.needWindow });
    return result;
  };

  const dataFoldersOf = ({ dataDirectories }, { own = false } = {}) => {
    try {
      return JSON.parse(dataDirectories || '[]').filter((d) => !own || !d?.extensionKey).map((d) => d?.path).filter((dir) => typeof dir === 'string');
    } catch {
      return [];
    }
  };

  // ---------------------------------------------------------------------------------------
  // Which of the apps in the summary is at work now (monitoring/live-activity.js): only while the
  // user has it on and the summary is there to show it. This process looks while a window is open,
  // the `live` command while none is.
  // ---------------------------------------------------------------------------------------
  let live = null;
  let liveOf = null;
  const wantsLive = () => settings.live && settings.menuBar && currentMode() === 'live';
  const stopLive = () => {
    live?.close();
    live = null;
    liveOf = null;
  };

  /** Starts it, or starts it again when other apps or folders are to be watched. */
  const startLive = () => {
    const service = activeService();
    const { platformServices } = service;
    const access = { platform, homeDir: liveHomeDir, hasFullDiskAccess: hasFullDiskAccess() };
    const mayWatch = (dir) => !platformServices.isProtectedSystemPath(dir) && !isBroadUserFolder(dir, liveHomeDir);
    const apps = atlas.scannedApps().slice(0, MAX_APPS).map((app) => {
      const own = dataFoldersOf(app, { own: true });
      const { name, bundleId, twin, adapterId } = app;
      return { name, bundleId, twin, adapterId, folders: own.filter(mayWatch), left: needsWindow(own, access) };
    });
    // The one scanned last comes first in the list; that alone starts no new count
    apps.sort((a, b) => (`${a.name}|${a.bundleId}|${a.twin}` < `${b.name}|${b.bundleId}|${b.twin}` ? -1 : 1));
    const wanted = JSON.stringify(apps);
    if (live && wanted === liveOf) return live;
    stopLive();
    liveOf = wanted;
    live = new LiveActivity({
      apps: apps.map((app) => ({ ...app, isRecord: recordMatcher(app, { platformServices, definitions: service.appDefinitions().definitions }) })),
      dataDir,
      realPath: (dir) => {
        const real = platformServices.resolveRealPathSafe(dir);
        return real && mayWatch(real) ? real : null;
      }
    });
    return live;
  };

  /** The apps it does not watch, for Settings. */
  const liveLeft = () => (live ? live.apps.filter((a) => !a.watched).map((a) => a.name) : []);
  const syncLive = () => {
    if (isBackgroundCheck) return;
    if (!wantsLive()) {
      stopLive();
      removeLive(dataDir);
      return;
    }
    try {
      startLive();
    } catch {
      // The summary shows nothing live; the next change tries again
    }
  };

  return { publishShell, refreshMenuSummary, stopMenuSummary, checkScannedApps, wantsLive, stopLive, startLive, liveLeft, syncLive };
}
