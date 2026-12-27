import fs from 'node:fs';
import { refuse, sendIcon } from '../http.js';
import { definitionsForApplication } from '../../../adapters/app-definitions.js';
import { createDeterministicDemoEnvironment } from '../../../fixtures/demo-environment.js';

/** The window's start, the list of applications, the menus outside the window and updates. */
export function appRoutes(atlas) {
  const { activeService, currentMode, settings, saveSettings, permissionsPayload } = atlas;
  const { nativePicker, shell, demoEnv, sandboxRoot, explicitHomeDir } = atlas;
  const { discoverAvailableBundles, listedBundlePaths, cachedAppIcon, extensionIcon, identifyTyped, typedPath, recentApps, scannedAppNamed } = atlas;
  const { stateForClient, takeScheduledDeletionNotice, liveLeft, publishShell } = atlas;
  const { newerVersion, updateStatus, setUpdateCheck, installUpdate } = atlas;

  // How an app's sessions are read: traced by an adapter, recognised or only counted by a
  // definition, or looked for by the shape of its records
  const howRecordsAreRead = (application) => {
    if (application.isSupportedAIApp) return 'traced';
    const records = definitionsForApplication(application, activeService().appDefinitions().definitions).flatMap((d) => d.records);
    if (!records.length) return 'searched';
    return records.every((r) => r.container === 'opaque') ? 'counted' : 'recognised';
  };

  return {
    // Lightweight readiness endpoint for macOS app launcher
    'GET /api/health': () => ({
      status: 'ready',
      pid: process.pid,
      platform: process.platform,
      arch: process.arch
    }),

    // Everything the window needs to start
    'GET /api/bootstrap': () => ({
      ...permissionsPayload(),
      arch: process.arch,
      systemPicker: nativePicker,
      // Started by ArtifactAtlas.exe, which has the jump list and the notification area
      windowsShell: shell.enabled,
      menuBar: settings.menuBar,
      checkEveryMinutes: settings.checkEveryMinutes,
      live: settings.live,
      liveLeft: liveLeft(),
      lastScheduledDeletion: takeScheduledDeletionNotice(),
      isDemoEnvironment: activeService().activeState.isDemoEnvironment,
      homeDir: activeService().platformServices.homeDir,
      quarantineVaultLocation: activeService().cleanupEngine.quarantineRoot,
      availableBundles: discoverAvailableBundles(),
      defaultWorkspacePath: currentMode() === 'demo' ? demoEnv.workspaceDir : '',
      activeState: stateForClient(activeService().activeState),
      quarantine: activeService().quarantineView()
    }),

    // The icon an installed AI extension of the scanned editor carries (static read), by its key
    'GET /api/extension-icon': ({ res, url }) => {
      const png = extensionIcon(url.searchParams.get('key') || '');
      return png ? sendIcon(res, png) : refuse(404, 'NO_ICON');
    },

    // The application's own icon, copied out of its bundle (static read, nothing is run).
    // Only bundles that are already listed in the picker can be asked for.
    'GET /api/app/icon': ({ res, url }) => {
      const requested = url.searchParams.get('bundlePath') || '';
      const png = listedBundlePaths().has(requested) ? cachedAppIcon(requested) : null;
      return png ? sendIcon(res, png) : refuse(404, 'NO_ICON');
    },

    'POST /api/app/identify': async ({ readBody }) => {
      const { bundlePath } = await readBody();
      if (!bundlePath) return refuse(400, 'bundlePath is required');
      // Only looked at: the scan that is shown keeps its own application
      const application = identifyTyped(typedPath(bundlePath));
      return { application, sessionRecords: howRecordsAreRead(application) };
    },

    'POST /api/mode': async ({ readBody }) => {
      const { mode } = await readBody();
      if (explicitHomeDir) return refuse(409, 'HOME_SCOPE_PINNED_BY_CLI');
      if (mode !== 'demo' && mode !== 'live') return refuse(400, 'mode must be "demo" or "live"');
      if (mode === 'live' && !settings.homeScanConsentAt) return refuse(403, 'HOME_FOLDER_SCAN_CONSENT_REQUIRED');
      activeService().cancelActiveScan();
      settings.mode = mode;
      saveSettings();
      return permissionsPayload();
    },

    'GET /api/update': async () => ({ update: await updateStatus() }),

    'POST /api/update': async ({ readBody }) => {
      const body = await readBody();
      if (typeof body.enabled === 'boolean') setUpdateCheck(body.enabled);
      return { update: await updateStatus({ force: Boolean(body.checkNow) }) };
    },

    'POST /api/update/install': async () => {
      try {
        return { restarting: true, ...(await installUpdate()) };
      } catch (err) {
        return refuse(409, err.message, { update: await updateStatus() });
      }
    },

    // What the menus outside the window offer: the window asks after anything that changes it,
    // and says what only it knows (a scan it shows)
    'POST /api/shell': async ({ readBody }) => {
      const body = await readBody();
      publishShell({ scanning: body.scanning });
      const quarantine = activeService().sqliteStore.quarantineOverview({ limit: 0 });
      return {
        recent: recentApps(),
        update: newerVersion(),
        quarantineBytes: currentMode() === 'live' ? quarantine.heldBytes || 0 : 0,
        menuBar: settings.menuBar,
        lastAction: shell.lastAction
      };
    },

    // Where the app chosen in one of those menus is now; null when it cannot be found any more
    'POST /api/shell/app': async ({ readBody }) => {
      const { name, bundleId, twin } = await readBody();
      return { app: scannedAppNamed(name, typeof bundleId === 'string' ? bundleId : null, Number.isInteger(twin) ? twin : null) };
    },

    'GET /api/shell/actions': ({ res }) => {
      if (!shell.enabled) return refuse(404, 'NO_SHELL');
      return shell.connect(res);
    },

    'POST /api/demo/reset': () => {
      if (currentMode() !== 'demo') return refuse(409, 'DEMO_RESET_ONLY_IN_SAMPLE_DATA_MODE');
      fs.rmSync(sandboxRoot, { recursive: true, force: true });
      createDeterministicDemoEnvironment(sandboxRoot);
      Object.assign(activeService().activeState, { application: null, graph: null, artifacts: [] });
      return { availableBundles: discoverAvailableBundles() };
    }
  };
}
