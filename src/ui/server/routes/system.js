import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { refuse } from '../http.js';
import { DEFINITIONS_DIR, describeDefinition } from '../../../adapters/app-definitions.js';
import { buildDiagnostics } from '../../../discovery/diagnostics.js';
import { resolveOpenTarget } from '../../../platform/permissions.js';
import { ReportError, newIssueUrl, reportFacts } from '../../../platform/problem-report.js';
import { launchReopen } from '../../../platform/self-update.js';
import { PICK_KINDS } from '../../../platform/windows-picker.js';
import { MAX_WSL_HOMES, normalizeWslHome, wslDistroOf } from '../../../platform/wsl.js';

/** Resolves to whether macOS opened it. */
const openOnMac = (...args) => new Promise((resolve) => execFile('/usr/bin/open', args, (err) => resolve(!err)));

/** What reaches the system around the app: its dialogs and pages, WSL homes, definitions, help. */
export function systemRoutes(atlas) {
  const { activeService, currentMode, settings, saveSettings, services, options, platform, appVersion } = atlas;
  const { appBundlePath, isWindowsUpdate, liveHomeDir, nativePicker, pickImpl, openPage, showInFolder, definitionsDir } = atlas;
  const isMacApp = platform === 'darwin' && Boolean(appBundlePath) && !isWindowsUpdate;

  const keepWslHomes = (homes) => {
    settings.wslHomes = homes;
    saveSettings();
    services.get('live')?.platformServices.setWslHomes(homes);
  };

  return {
    // Quit and open the app again, so macOS applies a privacy permission just turned on.
    // Only this app's own bundle is opened, after it has quit.
    'POST /api/app/reopen': () => {
      if (!isMacApp) return refuse(409, 'REOPEN_NOT_AVAILABLE');
      try {
        (options.launchReopen || launchReopen)({ appBundlePath, appPid: options.appPid || process.ppid });
        return {};
      } catch (err) {
        return refuse(409, err.message);
      }
    },

    // Shows this copy of the app in Finder, to drag it into the Full Disk Access list.
    // Only the running app's own bundle, never a path the window sends.
    'POST /api/app/reveal': async () => {
      if (!isMacApp) return refuse(409, 'REVEAL_NOT_AVAILABLE');
      const canOpen = !options.simulateSystemOpen && process.platform === 'darwin';
      return { revealed: canOpen && (await openOnMac('-R', appBundlePath)), path: appBundlePath };
    },

    'POST /api/system/pick': async ({ readBody }) => {
      const { kind } = await readBody();
      if (!nativePicker) return refuse(404, 'NO_SYSTEM_PICKER');
      if (!PICK_KINDS.includes(kind)) return refuse(400, 'UNKNOWN_PICKER');
      try {
        const startMenuDir = path.join(liveHomeDir, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
        return { path: (await pickImpl(kind, { startMenuDir })) || null };
      } catch (err) {
        return refuse(500, err.message);
      }
    },

    // Opens a permission's documentation page or System Settings pane (allowlisted targets only)
    'POST /api/system/open': async ({ readBody }) => {
      const body = await readBody();
      const targetUrl = resolveOpenTarget(body.target);
      if (!targetUrl) return refuse(400, 'UNKNOWN_OPEN_TARGET');
      if (/^https:\/\//.test(targetUrl)) return { opened: await openPage(targetUrl), url: targetUrl };
      const canOpen = platform === 'darwin' && !options.simulateSystemOpen;
      return { opened: canOpen && (await openOnMac(targetUrl)), url: targetUrl };
    },

    // What a report from Settings → Help says by itself (src/platform/problem-report.js)
    'GET /api/help/facts': () => ({ facts: reportFacts({ appVersion, live: currentMode() === 'live' }) }),

    // Opens GitHub's new-issue page in the user's browser with the report they wrote. The page
    // sends only the text, never an address; nothing of it is kept or logged.
    'POST /api/help/report': async ({ readBody }) => {
      const { title, body, titleOnly } = await readBody();
      try {
        const url = newIssueUrl({ title, body, titleOnly }, { platform });
        return { opened: await openPage(url), url };
      } catch (err) {
        if (!(err instanceof ReportError)) throw err;
        return refuse(err.status, err.message);
      }
    },

    // Linux homes inside WSL: listed without being read (reading one starts its distribution)
    'GET /api/wsl': () => ({
      available: platform === 'win32',
      max: MAX_WSL_HOMES,
      homes: settings.wslHomes.map((home, index) => ({ index, path: home, distro: wslDistroOf(home) }))
    }),

    // Adds a home the user typed or picked. It must be a home in a distribution's share, and
    // is read once here to see that it is a folder: that starts the distribution if it is stopped.
    'POST /api/wsl/add': async ({ readBody }) => {
      if (platform !== 'win32') return refuse(404, 'WSL_ONLY_ON_WINDOWS');
      const body = await readBody();
      let chosen = typeof body.path === 'string' ? body.path : null;
      if (!chosen && body.pick === true) {
        if (!nativePicker) return refuse(404, 'NO_SYSTEM_PICKER');
        try {
          chosen = await pickImpl('wsl-home', { startMenuDir: '' });
        } catch (err) {
          return refuse(500, err.message);
        }
        if (!chosen) return { cancelled: true, homes: settings.wslHomes };
      }
      const home = normalizeWslHome(chosen);
      if (!home) return refuse(400, 'NOT_A_WSL_HOME');
      if (settings.wslHomes.some((h) => h.toLowerCase() === home.toLowerCase())) return { homes: settings.wslHomes, added: null };
      if (settings.wslHomes.length >= MAX_WSL_HOMES) return refuse(400, 'TOO_MANY_WSL_HOMES');
      const stat = options.wslStatImpl ? options.wslStatImpl(home) : fs.lstatSync(home, { throwIfNoEntry: false });
      if (!stat?.isDirectory()) return refuse(400, 'WSL_HOME_NOT_FOUND');
      keepWslHomes([...settings.wslHomes, home]);
      return { homes: settings.wslHomes, added: home };
    },

    'POST /api/wsl/remove': async ({ readBody }) => {
      const index = Number((await readBody()).index);
      if (!Number.isInteger(index) || index < 0 || index >= settings.wslHomes.length) return refuse(400, 'UNKNOWN_WSL_HOME');
      keepWslHomes(settings.wslHomes.filter((_, i) => i !== index));
      return { homes: settings.wslHomes };
    },

    // Definitions of where other apps keep their session records: the shipped ones and the
    // user's own, read now, with the reason a file was left out
    'GET /api/definitions': () => {
      const { definitions, rejected, replaced = [] } = activeService().appDefinitions();
      return { folder: definitionsDir, definitions: definitions.map(describeDefinition), replaced, rejected };
    },

    // The user's definitions folder, made on first use with the format's description, shown
    // in Finder / File Explorer
    'POST /api/definitions/reveal': async () => {
      fs.mkdirSync(definitionsDir, { recursive: true });
      const readme = path.join(definitionsDir, 'README.md');
      if (!fs.lstatSync(readme, { throwIfNoEntry: false })) {
        fs.copyFileSync(path.join(DEFINITIONS_DIR, 'README.md'), readme);
      }
      return { folder: definitionsDir, shown: (await showInFolder(readme)).ok };
    },

    // Diagnostics the user can copy to help support more applications; made on request,
    // never sent anywhere (see src/discovery/diagnostics.js)
    'POST /api/diagnostics': async ({ readBody }) => {
      const { all } = await readBody();
      const { activeState: state, platformServices } = activeService();
      return { text: buildDiagnostics({ all: all === true, state, homeDir: platformServices.homeDir, platform: platformServices.platform, appVersion }) };
    }
  };
}
