import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSettings } from './settings.js';
import { createShellBridge } from '../shell-bridge.js';
import { ArtifactAtlasService } from '../../atlas-service.js';
import { createDeterministicDemoEnvironment } from '../../fixtures/demo-environment.js';
import { openInBrowser } from '../../platform/open-url.js';
import { findRunningWindowsInstall } from '../../platform/self-update-windows.js';
import { findRunningAppBundle } from '../../platform/self-update.js';
import { pickWithWindowsDialog } from '../../platform/windows-picker.js';
import { replaceFile } from '../../platform/write-file.js';

/** The running version: the package.json shipped next to the source tree. */
function readAppVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version || null;
  } catch {
    return null;
  }
}

/**
 * What the server's parts share (`atlas`): where things are, the settings, the services and the
 * work going on now (`jobs`). The parts add their functions to it (../server.js).
 * `serverPath`: where server.js runs from, which names the copy of the app this is.
 */
export function createContext(options, serverPath) {
  const dataDir = options.dataDir || process.env.ATLAS_DATA_DIR || path.join(os.tmpdir(), 'artifact-atlas-live-workspace');
  const sandboxRoot = options.sandboxRoot || path.join(dataDir, 'sandbox');
  // The check without a window (`check` in cli.js) answers no request, reads the settings only
  // and leaves everything a window is for alone
  const isBackgroundCheck = options.backgroundCheck === true;
  // The sample is written when it is first needed: with the user's own files shown it is not
  let sample = isBackgroundCheck ? { homeDir: sandboxRoot, workspaceDir: sandboxRoot } : null;
  const demoEnv = () => (sample ??= createDeterministicDemoEnvironment(sandboxRoot));

  // The data shown is the "demo" (isolated sandbox fixtures) or "live" (the user's real home
  // folder). Live scanning needs the user's explicit, persisted consent; until then every
  // request is served from the sandbox. A homeDir (CLI --home) pins the server to that home.
  const explicitHomeDir = options.homeDir || null;
  const liveHomeDir = explicitHomeDir || options.liveHomeDir || os.homedir();
  const platform = options.platform || process.platform;
  const clock = options.now || Date.now;
  // The user's own definitions of where other apps keep their session records
  const definitionsDir = path.join(dataDir, 'definitions');
  const settingsPath = path.join(dataDir, 'settings.json');
  const settings = loadSettings(settingsPath);
  const saveSettings = () => {
    if (isBackgroundCheck) return;
    fs.mkdirSync(dataDir, { recursive: true });
    replaceFile(settingsPath, JSON.stringify(settings, null, 2), { sync: true });
  };

  // The running copy: a .app bundle on macOS, the folder holding ArtifactAtlas.exe on Windows
  const isWindowsUpdate = platform === 'win32';
  const findRunningCopy = isWindowsUpdate ? findRunningWindowsInstall : findRunningAppBundle;

  const services = new Map();
  const currentMode = () => (explicitHomeDir || (settings.mode === 'live' && settings.homeScanConsentAt) ? 'live' : 'demo');
  const createService = (mode) => {
    // The sample, and a home the command line named, are kept in the data folder itself
    const ownDir = mode === 'live' && !explicitHomeDir ? path.join(dataDir, 'live') : null;
    const kept = {
      dbPath: ownDir ? path.join(ownDir, 'atlas-index.sqlite') : options.dbPath || path.join(dataDir, 'atlas-index.sqlite'),
      quarantineRoot: ownDir ? path.join(ownDir, 'quarantine-vault') : options.quarantineRoot || path.join(dataDir, 'quarantine-vault'),
      definitionsDir
    };
    return mode === 'live'
      ? new ArtifactAtlasService({ ...kept, homeDir: liveHomeDir, platform, maxFiles: options.maxFiles, isDemoEnvironment: false, wslHomes: settings.wslHomes })
      : // The sample home folder is laid out like a Mac's on every system
        new ArtifactAtlasService({ ...kept, homeDir: demoEnv().homeDir, platform: 'darwin', isDemoEnvironment: true });
  };
  // Records of a move that was cut off (the app was killed mid-move) are taken back from the
  // manifests on disk, so every file in the vault is listed and can be put back. After the
  // first answers, so opening the window does not wait for it
  const reconcileSoon = (service) => {
    const reconcile = () => {
      try {
        service.cleanupEngine.reconcileManifests();
      } catch {
        // The vault may not exist yet, or the database closed meanwhile
      }
    };
    setTimeout(reconcile, 1500).unref?.();
  };
  const activeService = () => {
    const mode = currentMode();
    if (!services.has(mode)) {
      const service = createService(mode);
      services.set(mode, service);
      service.setQuarantineWaits(settings.quarantineWaits);
      if (!isBackgroundCheck) reconcileSoon(service);
    }
    return services.get(mode);
  };

  return {
    options,
    dataDir,
    sandboxRoot,
    isBackgroundCheck,
    demoEnv,
    explicitHomeDir,
    liveHomeDir,
    platform,
    clock,
    definitionsDir,
    settings,
    saveSettings,
    services,
    currentMode,
    activeService,
    appVersion: options.appVersion || readAppVersion(),
    isWindowsUpdate,
    appBundlePath: options.appBundlePath !== undefined ? options.appBundlePath : findRunningCopy(serverPath),
    // Every /api/ route except /api/health needs this token: the one the packaged app made, or a
    // random one of this process. The page hands it to the window only when it was opened with
    // it: any program and any user of this computer can reach a loopback port.
    sessionToken: options.apiToken || process.env.ATLAS_API_TOKEN || crypto.randomBytes(32).toString('hex'),
    // The Dock menu, or the jump list and notification area on Windows (shell-bridge.js). `write`
    // is there only when ArtifactAtlas.exe started this backend and reads its output.
    shell: createShellBridge({ write: options.shellWrite || null, now: clock }),
    // The system file dialogs of the Windows app (the Mac app has its own Open panels)
    pickImpl: options.pickImpl || pickWithWindowsDialog,
    nativePicker: platform === 'win32' && (process.platform === 'win32' || Boolean(options.pickImpl)),
    // Only on the system the app runs on: a test or --platform never opens anything there
    openPage: (address) =>
      openInBrowser(address, {
        platform,
        simulate: Boolean(options.simulateSystemOpen) || (platform !== process.platform && !options.openExecFile),
        execFileImpl: options.openExecFile || execFile
      }),
    /** Shows a file or folder in Finder / File Explorer: `{ ok, … }`. */
    showInFolder: (target) => activeService().platformServices.revealInFinder(target, { simulate: Boolean(options.simulateSystemOpen) }),
    /** Where a file made for the user goes: a folder of the data folder, by the app and the time. */
    exportPath: (folder, name, prefix = '') => {
      const dir = path.join(dataDir, folder);
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      return path.join(dir, `${prefix}${String(name).replace(/[^\w.-]+/g, '-').slice(0, 40)}-${stamp}`);
    },
    jobs: {
      // The scan the window started, how many there were, and what it waits for: allowed folders
      scan: null,
      scanCount: 0,
      permission: null,
      // The move going on: its progress, what stops it, its promise; and how the last one ended
      move: null,
      moveStop: null,
      moveRun: null,
      moved: null,
      // The scan made again while following, how the one now shown was started ({ scanId, args })
      refresh: null,
      shownScan: null,
      following: null,
      copies: null,
      // What Wrapped and Network are reading now, to stop it when they are asked again
      wrapped: null,
      network: null
    }
  };
}
