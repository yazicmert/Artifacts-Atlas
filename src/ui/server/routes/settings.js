import { refuse } from '../http.js';
import { removeMenuSummary } from '../../../graph/menu-summary.js';
import { SCAN_SCOPE_PERMISSIONS } from '../../../platform/permissions.js';
import { normalizeQuarantineWaits } from '../../../cleanup/cleanup-engine.js';
import { CHECK_EVERY_CHOICES } from '../../../monitoring/background-check.js';

const without = (map, key) => Object.fromEntries(Object.entries(map).filter(([k]) => k !== key));

/** The permissions and every choice of the Settings window. */
export function settingsRoutes(atlas) {
  const { activeService, services, settings, saveSettings, explicitHomeDir, dataDir } = atlas;
  const { permissionsPayload, cleanupSettingsView, keptGroupApps, stopFollowing } = atlas;
  const { refreshMenuSummary, stopMenuSummary, publishShell, syncLive, liveLeft } = atlas;
  return {
    'GET /api/permissions': () => permissionsPayload(),

    // Grant or revoke the in-app consent to scan the real home folder
    'POST /api/permissions/home-folder-scan': async ({ readBody }) => {
      const body = await readBody();
      if (explicitHomeDir) {
        return refuse(409, 'HOME_SCOPE_PINNED_BY_CLI');
      }
      activeService().cancelActiveScan();
      if (body.granted === true) {
        settings.homeScanConsentAt = new Date().toISOString();
        settings.mode = 'live';
      } else {
        settings.homeScanConsentAt = null;
        settings.mode = 'demo';
        // Without the permission its numbers are not shown in the menu bar either
        stopMenuSummary();
        removeMenuSummary(dataDir);
        stopFollowing();
        syncLive();
      }
      saveSettings();
      return permissionsPayload();
    },

    // Scan scope: what a scan may count beyond the application's own folders. Asked before
    // the first real scan and changeable under Settings → Permissions at any time.
    'POST /api/permissions/scan-scope': async ({ readBody }) => {
      const body = await readBody();
      const key = SCAN_SCOPE_PERMISSIONS[body.id];
      if (!key || typeof body.granted !== 'boolean') {
        return refuse(400, 'UNKNOWN_SCAN_SCOPE');
      }
      settings.scanScope = { ...settings.scanScope, [key]: body.granted };
      saveSettings();
      return permissionsPayload();
    },

    // The user has answered the questions asked before a scan
    'POST /api/permissions/reviewed': () => {
      settings.scanPermissionsReviewedAt = new Date().toISOString();
      // Following was one of them: left off is an answer too, and it is not asked again
      settings.follow = { ...settings.follow, asked: true };
      saveSettings();
      return permissionsPayload();
    },

    // Settings → Cleanup: the Quarantine's totals, what scheduled deletions did, and the
    // groups kept per app. A kept group is forgotten by its place in this list, never by a key
    // the window sends.
    'GET /api/settings/cleanup': () => ({ cleanup: cleanupSettingsView() }),

    // How long files wait in the Quarantine: one of the offered waits, never less than a week
    'POST /api/settings/quarantine-waits': async ({ readBody }) => {
      const body = await readBody();
      const wanted = { ...settings.quarantineWaits };
      if (body.manualDays !== undefined) wanted.manualDays = body.manualDays;
      if (body.scheduledDays !== undefined) wanted.scheduledDays = body.scheduledDays;
      const waits = normalizeQuarantineWaits(wanted);
      if (waits.manualDays !== wanted.manualDays || waits.scheduledDays !== wanted.scheduledDays) {
        return refuse(400, 'UNKNOWN_WAIT');
      }
      settings.quarantineWaits = waits;
      saveSettings();
      for (const service of services.values()) service.setQuarantineWaits(waits);
      refreshMenuSummary();
      return { cleanup: cleanupSettingsView(), quarantine: activeService().quarantineView() };
    },

    // The Mac app keeps this setting; its window tells the backend, so the numbers are written
    // only while someone looks at them
    'POST /api/settings/menu-bar': async ({ readBody }) => {
      const body = await readBody();
      if (typeof body.on !== 'boolean') return refuse(400, 'MISSING_CHOICE');
      settings.menuBar = body.on;
      saveSettings();
      refreshMenuSummary();
      syncLive();
      if (!body.on) removeMenuSummary(dataDir);
      publishShell();
      return { on: settings.menuBar, liveLeft: liveLeft() };
    },

    // How often the scanned apps are looked at while no window is open; the app that shows the
    // summary reads it there
    'POST /api/settings/background-check': async ({ readBody }) => {
      const { everyMinutes } = await readBody();
      if (!CHECK_EVERY_CHOICES.includes(everyMinutes)) return refuse(400, 'UNKNOWN_CHOICE');
      settings.checkEveryMinutes = everyMinutes;
      saveSettings();
      refreshMenuSummary();
      return { everyMinutes };
    },

    'POST /api/settings/live': async ({ readBody }) => {
      const { on } = await readBody();
      if (typeof on !== 'boolean') return refuse(400, 'MISSING_CHOICE');
      settings.live = on;
      saveSettings();
      syncLive();
      refreshMenuSummary();
      // Those it cannot watch, for Settings
      return { on, left: liveLeft() };
    },

    'POST /api/settings/kept-groups/forget': async ({ readBody }) => {
      const { app: appIndex, group } = await readBody();
      const entry = keptGroupApps()[Number(appIndex)];
      if (!Number.isInteger(Number(appIndex)) || !entry) return refuse(404, 'UNKNOWN_APP');
      // One group, or every group of the app when none is named
      let keys = [];
      if (group !== undefined && group !== null) {
        if (!(Number(group) in entry.keys)) return refuse(404, 'UNKNOWN_GROUP');
        keys = entry.keys.filter((_, i) => i !== Number(group));
      }
      settings.keptReviewGroups = { ...settings.keptReviewGroups, [entry.app]: keys };
      if (!keys.length) {
        settings.keptReviewGroups = without(settings.keptReviewGroups, entry.app);
        settings.keptReviewGroupNames = without(settings.keptReviewGroupNames, entry.app);
      }
      saveSettings();
      return { cleanup: cleanupSettingsView() };
    }
  };
}
