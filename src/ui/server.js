import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ArtifactAtlasService } from '../atlas-service.js';
import { createDeterministicDemoEnvironment } from '../fixtures/demo-environment.js';
import { RestoreConflictStrategy } from '../models/entities.js';
import { execFile } from 'node:child_process';
import {
  describePermissions,
  PermissionStatus,
  probeFullDiskAccess,
  resolveOpenTarget,
  normalizeScanScope,
  SCAN_SCOPE_PERMISSIONS
} from '../platform/permissions.js';
import { replaceFile } from '../platform/write-file.js';
import { openInBrowser } from '../platform/open-url.js';
import { newIssueUrl, reportFacts, ReportError } from '../platform/problem-report.js';
import { findKnownAppProfile, findStorePackageProfile, listKnownApplicationsWithData, profileDisplayName, profileLocations } from '../discovery/app-footprint.js';
import { listStartMenuApplications, listStoreApplications } from '../discovery/windows-apps.js';
import { PICK_KINDS, pickWithWindowsDialog } from '../platform/windows-picker.js';
import { normalizeWslHome, normalizeWslHomes, wslDistroOf, MAX_WSL_HOMES } from '../platform/wsl.js';
import { chooseRevealTarget } from '../graph/reveal-target.js';
import { summarizeProjectLeftovers, projectBuildOutputIds } from '../graph/project-leftovers.js';
import { findIdenticalFiles, copiesToSelect } from '../graph/identical-files.js';
import { reportData, reportHtml, reportCsv } from '../graph/report.js';
import { currentTotals } from '../graph/scan-totals.js';
import { buildDiagnostics } from '../discovery/diagnostics.js';
import { fromPathKey } from '../platform/path-keys.js';
import { KNOWN_APP_PREFIX, parseMacOSBinaryPlist, parseMacOSPlistXml } from '../discovery/application-discovery.js';

/**
 * The bundle identifier in an application's Info.plist (static read; the app is not run).
 * Used to tell apart apps that share a name, such as the ChatGPT app that now hosts Codex
 * and ChatGPT Classic.
 */
function readBundleIdentifier(bundlePath) {
  try {
    const raw = fs.readFileSync(path.join(bundlePath, 'Contents', 'Info.plist'));
    const plist = raw.toString('latin1', 0, 6) === 'bplist' ? parseMacOSBinaryPlist(raw) : parseMacOSPlistXml(raw.toString('utf8'));
    return typeof plist.CFBundleIdentifier === 'string' ? plist.CFBundleIdentifier : null;
  } catch {
    return null;
  }
}
import { readAppIconPng } from '../discovery/app-icon.js';
import { readWindowsAppIconPng } from '../discovery/windows-icon.js';
import { FolderFollow } from '../monitoring/folder-follow.js';
import { LiveActivity, removeLive } from '../monitoring/live-activity.js';
import { isBroadUserFolder } from '../platform/broad-folders.js';
import { recordMatcher } from '../monitoring/record-paths.js';
import { CHECK_EVERY_CHOICES, checkApps, needsWindow, normalizeCheckEvery } from '../monitoring/background-check.js';
import { changedSince } from '../graph/changed-files.js';
import { buildMapLevel, describeFiles, fileNode, levelArtifactIds, levelMatches, searchFiles } from '../graph/map-levels.js';
import { sessionLeftoverIds } from '../graph/prompt-costs.js';
import { measureSharedCaches } from '../graph/shared-caches.js';
import { extensionsWithSessions, hasAiExtensions, replacedVersionIds, summarizeEditorExtensions } from '../graph/editor-extensions.js';
import { AI_EXTENSIONS, aiExtensionsIn } from '../discovery/editor-extensions.js';
import { extensionHomesFor } from '../discovery/extension-homes.js';
import { PEER_APPS, isEditorApplication, peerAppsFor } from '../discovery/peer-apps.js';
import { sharedProjects } from '../graph/peer-links.js';
import { readExtensionIconPng } from '../discovery/extension-icon.js';
import { extensionIconOfApp, keepMenuIcon } from '../discovery/menu-icons.js';
import { reviewGroupsForClient, reviewGroupFolder } from '../graph/review-groups.js';
import { groupFacts } from '../graph/file-facts.js';
import { groupLeftOut } from '../graph/cleanup-history.js';
import { MAX_APPS, keepMenuUpdate, readMenuCheck, readMenuUpdate, removeMenuSummary, writeMenuSummary } from '../graph/menu-summary.js';
import './public/icons.js'; // globalThis.AtlasIcons, the same choice of logos as in the window
import { createShellBridge, MAX_RECENT_APPS, nameOf } from './shell-bridge.js';
import { normalizeQuarantineWaits, PURGE_WAIT_CHOICES, SCHEDULED_WAIT_CHOICES } from '../cleanup/cleanup-engine.js';
import { cardPng, shareCard } from '../insights/share-card.js';
import { wrappedForWindow, WRAPPED_DAY_CHOICES } from '../insights/wrapped-view.js';
import { HISTORY_PROJECT_KEY } from '../insights/prompt-history.js';
import { definitionsForApplication, describeDefinition, DEFINITIONS_DIR } from '../adapters/app-definitions.js';
import {
  checkForUpdate,
  compareVersions,
  isRateLimited,
  UPDATE_CHECK_BACKOFF_MS,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_MIN_GAP_MS
} from '../platform/update-check.js';
import {
  findRunningAppBundle,
  canInstallInPlace,
  resolveInstallTarget,
  installedCopy,
  mountedDiskImageCopies,
  readSwapFailure,
  downloadVerifiedRelease,
  stageVerifiedBundle,
  launchSwap,
  launchReopen,
  createStagingDir
} from '../platform/self-update.js';
import {
  WINDOWS_ZIP_ASSET_NAME,
  findRunningWindowsInstall,
  resolveWindowsInstallTarget,
  stageVerifiedWindowsPackage,
  launchWindowsSwap
} from '../platform/self-update-windows.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const PLAIN_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.icns': 'application/octet-stream'
};

/** What the interface's address shows to anyone who did not get it from the app. */
const LOCKED_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Artifact Atlas</title>
  <style>
    :root { color-scheme: light dark; }
    body { font: 15px/1.5 system-ui, sans-serif; max-width: 34em; margin: 18vh auto 0; padding: 0 24px; }
    h1 { font-size: 20px; }
  </style>
</head>
<body>
  <h1>Open Artifact Atlas from the app</h1>
  <p>This page opens only in the app's own window, so other programs on this computer cannot use it.</p>
  <p>Started from the command line? Use the whole address it printed. It is a new one at every start.</p>
</body>
</html>
`;

function parseCookies(cookieHeader = '') {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = v;
    }
  }
  return out;
}

/**
 * True only when the Host header names loopback exactly (optionally with a numeric port).
 */
export function isLoopbackHostHeader(hostHeader) {
  const match = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.exec(
    String(hostHeader || '').trim().toLowerCase()
  );
  return Boolean(match);
}

/** An error the app names by a code (`SCAN_CANCELLED`, `BUSY_MOVING: …`) is one it expects. */
const isErrorCode = (message) => /^[A-Z][A-Z0-9_]+(?::|$)/.test(String(message || ''));

// The running version: the package.json shipped next to the source tree.
function readAppVersion() {
  try {
    const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || null;
  } catch {
    return null;
  }
}

export function createAtlasServer(options = {}) {
  const defaultBaseDir =
    options.dataDir ||
    process.env.ATLAS_DATA_DIR ||
    path.join(os.tmpdir(), 'artifact-atlas-live-workspace');

  const sandboxRoot = options.sandboxRoot || path.join(defaultBaseDir, 'sandbox');
  // The check without a window (`check` in cli.js) answers no request, reads the settings only
  // and leaves everything a window is for alone
  const isBackgroundCheck = options.backgroundCheck === true;
  const demoEnv = isBackgroundCheck ? { homeDir: sandboxRoot, workspaceDir: sandboxRoot } : createDeterministicDemoEnvironment(sandboxRoot);

  const dbPath = options.dbPath || path.join(defaultBaseDir, 'atlas-index.sqlite');
  const quarantineRoot =
    options.quarantineRoot || path.join(defaultBaseDir, 'quarantine-vault');

  // Local API security token (Requirement 8). Every /api/* route except /api/health always
  // requires it: a caller-supplied token (packaged app) or a random per-process token. The page
  // hands it to the UI (HttpOnly cookie + meta tag) only when it was opened with the token:
  // any program and any user of this computer can reach a loopback port.
  const explicitToken = options.apiToken || process.env.ATLAS_API_TOKEN || null;
  const sessionToken = explicitToken || crypto.randomBytes(32).toString('hex');
  const sessionTokenDigest = crypto.createHash('sha256').update(sessionToken).digest();
  const isValidToken = (candidate) => {
    if (typeof candidate !== 'string' || candidate.length === 0) {
      return false;
    }
    const digest = crypto.createHash('sha256').update(candidate).digest();
    return crypto.timingSafeEqual(digest, sessionTokenDigest);
  };

  // ---------------------------------------------------------------------------------------
  // Data scope: "demo" (isolated sandbox fixtures) or "live" (the user's real home folder).
  // Live scanning needs the user's explicit, persisted consent; until then every request is
  // served from the sandbox. An explicit homeDir (CLI --home) pins the server to that home.
  // ---------------------------------------------------------------------------------------
  const explicitHomeDir = options.homeDir || null;
  const liveHomeDir = explicitHomeDir || options.liveHomeDir || os.homedir();
  const platform = options.platform || process.platform;
  const settingsPath = path.join(defaultBaseDir, 'settings.json');
  // The user's own definitions of where other apps keep their session records
  const definitionsDir = path.join(defaultBaseDir, 'definitions');

  // AI extensions whose own folders outside the editor its scans read too, and those the user
  // said not now to (keys only; discovery/extension-homes.js)
  const normalizeExtensionHomes = (raw) => {
    const keys = (list) => (Array.isArray(list) ? [...new Set(list)] : []).filter((key) => AI_EXTENSIONS.some((e) => e.key === key && e.elsewhere));
    const included = keys(raw?.included);
    return { included, declined: keys(raw?.declined).filter((key) => !included.includes(key)) };
  };
  // Other coding apps whose session records a scan reads too, to tell apart who wrote what in the
  // projects they share, and those the user said not now to (keys only; discovery/peer-apps.js)
  const normalizePeerApps = (raw) => {
    const keys = (list) => (Array.isArray(list) ? [...new Set(list)] : []).filter((key) => PEER_APPS.some((p) => p.key === key));
    const included = keys(raw?.included);
    // `prompts`: those whose prompts the Network view may show too, asked apart
    return { included, declined: keys(raw?.declined).filter((key) => !included.includes(key)), prompts: keys(raw?.prompts).filter((key) => included.includes(key)) };
  };
  /** Field by field: what is missing or not understood means the default. */
  const loadSettings = () => {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch {
      // The first start, or a file that cannot be read: every default
    }
    raw = raw && typeof raw === 'object' ? raw : {};
    return {
      homeScanConsentAt: typeof raw.homeScanConsentAt === 'string' ? raw.homeScanConsentAt : null,
      mode: raw.mode === 'live' ? 'live' : 'demo',
      updateCheckEnabled: raw.updateCheckEnabled !== false,
      scanScope: normalizeScanScope(raw.scanScope),
      pendingUpdate:
        raw.pendingUpdate && typeof raw.pendingUpdate.version === 'string' && typeof raw.pendingUpdate.stagingDir === 'string'
          ? {
              version: raw.pendingUpdate.version,
              stagingDir: raw.pendingUpdate.stagingDir,
              ...(typeof raw.pendingUpdate.relocatedFrom === 'string' ? { relocatedFrom: raw.pendingUpdate.relocatedFrom } : {}),
              ...(typeof raw.pendingUpdate.from === 'string' ? { from: raw.pendingUpdate.from } : {})
            }
          : null,
      scanPermissionsReviewedAt:
        typeof raw.scanPermissionsReviewedAt === 'string' ? raw.scanPermissionsReviewedAt : null,
      // Review-first groups the user chose to keep, by app: { appKey: [group keys] }
      keptReviewGroups: raw.keptReviewGroups && typeof raw.keptReviewGroups === 'object' ? raw.keptReviewGroups : {},
      suggestAgain: raw.suggestAgain && typeof raw.suggestAgain === 'object' ? raw.suggestAgain : {},
      // How long files wait in the Quarantine, chosen in Settings
      quarantineWaits: normalizeQuarantineWaits(raw.quarantineWaits),
      // The Mac app's menu bar summary is on: its numbers are written (see menu-summary.js)
      menuBar: raw.menuBar === true,
      // Follow changes in the scanned app's folders while the app is open (off until the user
      // turns it on), and whether the window has asked about it
      follow: { on: raw.follow?.on === true, asked: raw.follow?.asked === true },
      // How often the scanned apps are looked at while no window is open, in minutes; 0: never
      checkEveryMinutes: normalizeCheckEvery(raw.checkEveryMinutes),
      // Whether the summary shows which app is at work now (off until the user turns it on)
      live: raw.live === true,
      // The app name each of those keys belongs to, for Settings
      keptReviewGroupNames:
        raw.keptReviewGroupNames && typeof raw.keptReviewGroupNames === 'object' ? raw.keptReviewGroupNames : {},
      // What the last scheduled deletion did, told once on the next start
      lastScheduledDeletion:
        raw.lastScheduledDeletion && typeof raw.lastScheduledDeletion.at === 'string' ? raw.lastScheduledDeletion : null,
      // Everything scheduled deletions did so far, kept for Settings (numbers only)
      scheduledDeletionTotals:
        raw.scheduledDeletionTotals && typeof raw.scheduledDeletionTotals.lastAt === 'string' ? raw.scheduledDeletionTotals : null,
      // Linux homes inside WSL the user added, read for Claude Code and Codex (wsl.js)
      wslHomes: normalizeWslHomes(raw.wslHomes),
      extensionHomes: normalizeExtensionHomes(raw.extensionHomes),
      peerApps: normalizePeerApps(raw.peerApps),
      // The same for scans of an editor: a yes given for a coding app's scans is not one for these
      editorPeerApps: normalizePeerApps(raw.editorPeerApps)
    };
  };
  const settings = loadSettings();
  // The Dock menu, or the jump list and notification area on Windows (shell-bridge.js). `write`
  // is there only when ArtifactAtlas.exe started this backend and reads its output.
  const shell = createShellBridge({ write: options.shellWrite || null, now: options.now || Date.now });
  let shellNow = {};
  const publishShell = (changes = {}) => {
    shellNow = { ...shellNow, ...changes };
    shell.publish({ ...shellNow, update: newerVersion(), recent: recentApps().map((a) => a.name), menuBar: settings.menuBar });
  };
  const saveSettings = () => {
    if (isBackgroundCheck) return;
    fs.mkdirSync(defaultBaseDir, { recursive: true });
    replaceFile(settingsPath, JSON.stringify(settings, null, 2), { sync: true });
  };

  // New-version check. This is the app's only network request; it can be turned off, and its
  // result is cached so GitHub is asked at most once every five minutes however often the
  // window asks (Check Now: at most once every 30 seconds; after GitHub turned the address
  // away for asking too often, not for half an hour). Requests made at the same time share
  // one. A check that fails keeps the last version found, so the update button stays.
  const appVersion = options.appVersion || readAppVersion();
  let cachedUpdate = null;
  let updateInFlight = null;
  // What an earlier run found counts until this one has asked, unless this copy is that version
  const versionBefore = settings.updateCheckEnabled ? readMenuUpdate(defaultBaseDir) : null;
  let foundBefore = compareVersions(versionBefore, appVersion) > 0 ? { latestVersion: versionBefore, updateAvailable: true } : null;
  // The newer version the app's icon shows a mark for, or null
  const newerVersion = () => {
    const found = settings.updateCheckEnabled ? cachedUpdate || foundBefore : null;
    return found?.updateAvailable ? found.latestVersion : null;
  };
  let markedVersion = newerVersion();
  const refreshUpdateMark = () => {
    if (newerVersion() === markedVersion) return;
    markedVersion = newerVersion();
    try {
      if (settings.menuBar) keepMenuUpdate(defaultBaseDir, markedVersion);
      publishShell();
    } catch {
      // A check never fails for the mark; the next change of the menus says it
    }
  };
  const updateStatus = async ({ force = false } = {}) => {
    if (!settings.updateCheckEnabled) {
      return { enabled: false, currentVersion: appVersion, updateAvailable: false, install: installStatus() };
    }
    const age = cachedUpdate ? Date.now() - Date.parse(cachedUpdate.checkedAt) : Infinity;
    const limited = isRateLimited(cachedUpdate);
    const due = limited
      ? age >= UPDATE_CHECK_BACKOFF_MS
      : age >= UPDATE_CHECK_INTERVAL_MS || (force && age >= UPDATE_CHECK_MIN_GAP_MS);
    if (due) {
      if (!updateInFlight) {
        const previous = cachedUpdate || foundBefore;
        updateInFlight = checkForUpdate({
          currentVersion: appVersion,
          fetchImpl: options.updateFetch || globalThis.fetch
        })
          .then((result) => {
            cachedUpdate =
              result.error && previous?.latestVersion
                ? { ...result, latestVersion: previous.latestVersion, updateAvailable: previous.updateAvailable }
                : result;
            refreshUpdateMark();
          })
          .finally(() => {
            updateInFlight = null;
          });
      }
      await updateInFlight;
    }
    return { enabled: true, ...cachedUpdate, install: installStatus() };
  };

  // In-place update. Only a packaged copy in a writable folder can replace itself; any
  // other copy is sent to the download page instead.
  // On macOS the running copy is a .app bundle; on Windows, the folder holding
  // ArtifactAtlas.exe.
  const isWindowsUpdate = platform === 'win32';
  // The system file dialogs of the Windows app (the Mac app has its own Open panels)
  // Only on the system the app runs on: a test or --platform never opens anything there
  const openPage = (address) =>
    openInBrowser(address, { platform, simulate: Boolean(options.simulateSystemOpen) || (platform !== process.platform && !options.openExecFile), execFileImpl: options.openExecFile || execFile });
  const pickImpl = options.pickImpl || pickWithWindowsDialog;
  const nativePicker = platform === 'win32' && (process.platform === 'win32' || Boolean(options.pickImpl));
  const appBundlePath =
    options.appBundlePath !== undefined
      ? options.appBundlePath
      : isWindowsUpdate
        ? findRunningWindowsInstall(fileURLToPath(import.meta.url))
        : findRunningAppBundle(fileURLToPath(import.meta.url));
  const installState = { phase: 'idle', error: null, received: 0, total: 0 };
  const installTarget = () =>
    isWindowsUpdate
      ? resolveWindowsInstallTarget({ installDir: appBundlePath, localAppData: options.localAppData })
      : resolveInstallTarget({
          appBundlePath,
          platform,
          homeDir: liveHomeDir,
          systemApplicationsDir: options.systemApplicationsDir || '/Applications',
          // Where a translocated copy was opened from, as the Mac app read it from the system
          originalBundlePath:
            options.originalBundlePath !== undefined ? options.originalBundlePath : process.env.ATLAS_ORIGINAL_APP_BUNDLE || null
        });
  // An update that was started before this launch: if this is still the old version, the
  // helper did not finish, and its log says why. Reported once.
  let lastFailure = null;
  // An update that installed this copy somewhere else (from the disk image into Applications):
  // the Dock icon the user opened it from still names the old copy. Reported once.
  let relocatedFrom = null;
  // The first start after an update: the window opens on the sorted files (update-animation.js), once
  let justUpdated = null;
  if (settings.pendingUpdate && !isBackgroundCheck) {
    if (settings.pendingUpdate.version !== appVersion) {
      lastFailure = {
        version: settings.pendingUpdate.version,
        detail: readSwapFailure(settings.pendingUpdate.stagingDir) || 'the app was reopened before the new version was in place'
      };
    } else {
      const { from, relocatedFrom: movedFrom } = settings.pendingUpdate;
      justUpdated = { version: appVersion, from: PLAIN_VERSION.test(from || '') ? from : null };
      if (movedFrom && movedFrom !== appBundlePath) relocatedFrom = movedFrom;
    }
    settings.pendingUpdate = null;
    try {
      saveSettings();
    } catch {
      // The notice is still shown for this launch
    }
  }
  // Where this copy runs, so the window can say which copy the Dock should keep: the disk
  // image's copy is never updated in place, and one in Applications may already exist.
  const runningCopy = () => {
    if (isWindowsUpdate || platform !== 'darwin' || !appBundlePath) return null;
    const onDiskImage = appBundlePath.startsWith('/Volumes/');
    return {
      path: appBundlePath,
      onDiskImage,
      installed: onDiskImage
        ? installedCopy({ appBundlePath, homeDir: liveHomeDir, systemApplicationsDir: options.systemApplicationsDir || '/Applications' })
        : null,
      // The app's disk images still mounted while another copy runs: Spotlight, Launchpad or a
      // Dock icon may open their old copy, which then installs updates beside this one
      mountedImages: onDiskImage ? [] : mountedDiskImageCopies({ volumesDir: options.volumesDir || '/Volumes' }),
      relocatedFrom
    };
  };
  const installStatus = () => ({
    ...installTarget(),
    copy: runningCopy(),
    lastFailure,
    phase: installState.phase,
    error: installState.error,
    received: installState.received,
    total: installState.total
  });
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
      const zipPath = await downloadVerifiedRelease({
        version: status.latestVersion,
        stagingDir,
        fetchImpl: options.updateFetch || globalThis.fetch,
        onProgress: (p) => Object.assign(installState, p),
        ...(isWindowsUpdate ? { assetName: WINDOWS_ZIP_ASSET_NAME } : {})
      });
      installState.phase = 'verifying';
      const staged = isWindowsUpdate
        ? stageVerifiedWindowsPackage({ zipPath, stagingDir, expectedVersion: status.latestVersion })
        : stageVerifiedBundle({ zipPath, stagingDir, expectedVersion: status.latestVersion });
      installState.phase = 'restarting';
      // The helper waits for the app (this backend's parent) to quit, swaps it and reopens it
      settings.pendingUpdate = {
        version: status.latestVersion,
        from: appVersion,
        stagingDir,
        ...(possible.relocates && !isWindowsUpdate ? { relocatedFrom: appBundlePath } : {})
      };
      saveSettings();
      if (isWindowsUpdate) {
        await launchWindowsSwap({
          installDir: possible.targetPath,
          runningDir: appBundlePath,
          stagedDir: staged,
          appPid: options.appPid || process.ppid,
          stagingDir
        });
        // The window closes itself next; the launcher must quit with it, not stay by the clock
        publishShell({ closing: true });
      } else {
        launchSwap({
          appBundlePath: possible.targetPath,
          runningBundlePath: appBundlePath,
          stagedBundle: staged,
          appPid: options.appPid || process.ppid,
          stagingDir
        });
      }
      return { version: status.latestVersion };
    } catch (err) {
      Object.assign(installState, { phase: 'failed', error: err.message });
      if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true });
      // Already reported here; nothing is left for the next launch to report
      if (settings.pendingUpdate) {
        settings.pendingUpdate = null;
        try {
          saveSettings();
        } catch {
          // On a full disk the reason the update failed is what the user needs to see
        }
      }
      throw err;
    }
  };

  const services = new Map();
  const currentMode = () => {
    if (explicitHomeDir) {
      return 'live';
    }
    return settings.mode === 'live' && settings.homeScanConsentAt ? 'live' : 'demo';
  };
  /** The scanned editor's AI extensions, and where those that keep their sessions elsewhere do. */
  function editorExtensionsNow() {
    const service = activeService();
    return summarizeEditorExtensions(service.activeState, { homes: extensionHomesFor(service.activeState.application, service.platformServices) });
  }
  /**
   * The folders outside a scanned editor its AI extensions keep their sessions in, whether this
   * scan read them and whether the user said not now: what the window offers after a scan.
   */
  function extensionHomesNow(state) {
    const homes = extensionHomesFor(state.application, activeService().platformServices);
    const included = new Set((state.application?.extensionHomes || []).map((h) => h.key));
    return homes.map((h) => ({ key: h.key, name: h.name, folder: h.folder, included: included.has(h.key), declined: settings.extensionHomes.declined.includes(h.key) }));
  }
  /** The other coding apps with session records here, whether this scan read them, and whether the
      user said not now. Nothing is offered in the sample. */
  const peerChoice = (application) => (isEditorApplication(application) ? 'editorPeerApps' : 'peerApps');
  function peerAppsNow(state) {
    const chosen = settings[peerChoice(state.application)];
    const read = new Set(state.scan?.peerApps?.read || []);
    const failed = new Set(state.scan?.peerApps?.failed || []);
    // A recognised record names its session's project without making it one of the scan's
    const inProjects = (state.workspaces || []).length > 0 || (state.sessions || []).some((s) => s.recordFolder);
    return peerAppsFor(state.application, activeService().platformServices).map((p) => ({
      key: p.key,
      name: p.name,
      folder: p.folder,
      included: read.has(p.key),
      failed: failed.has(p.name),
      declined: chosen.declined.includes(p.key),
      prompts: chosen.prompts.includes(p.key),
      inProjects,
      offer: currentMode() === 'live' && inProjects && !chosen.included.includes(p.key) && !chosen.declined.includes(p.key)
    }));
  }
  // The icon each installed AI extension carries, read once per scan
  let extensionIcons = { scanId: null, byKey: new Map() };
  function extensionIcon(key) {
    const state = activeService().activeState;
    const scanId = state?.scan?.id || null;
    if (extensionIcons.scanId !== scanId) extensionIcons = { scanId, byKey: new Map() };
    const extension = AI_EXTENSIONS.find((e) => e.key === key);
    if (!extension || !scanId) return null;
    if (!extensionIcons.byKey.has(key)) {
      extensionIcons.byKey.set(key, readExtensionIconPng((state.editorExtensions || []).map((e) => e.dir), extension));
    }
    return extensionIcons.byKey.get(key);
  }

  let wrappedAbort = null;
  let networkAbort = null;
  const activeService = () => {
    const mode = currentMode();
    if (!services.has(mode)) {
      const isPinnedHome = Boolean(explicitHomeDir);
      services.set(
        mode,
        mode === 'live'
          ? new ArtifactAtlasService({
              homeDir: liveHomeDir,
              platform,
              maxFiles: options.maxFiles,
              dbPath: isPinnedHome ? dbPath : path.join(defaultBaseDir, 'live', 'atlas-index.sqlite'),
              quarantineRoot: isPinnedHome
                ? quarantineRoot
                : path.join(defaultBaseDir, 'live', 'quarantine-vault'),
              isDemoEnvironment: false,
              definitionsDir,
              wslHomes: settings.wslHomes
            })
          : new ArtifactAtlasService({
              homeDir: demoEnv.homeDir,
              // The sample home folder is laid out like a Mac's on every system
              platform: 'darwin',
              dbPath,
              quarantineRoot,
              isDemoEnvironment: true,
              definitionsDir
            })
      );
      // Records of a move that was cut off (the app was killed mid-move) are taken back from
      // the manifests on disk, so every file in the vault is listed and can be put back
      // After the first answers, so opening the window does not wait for it
      const created = services.get(mode);
      created.setQuarantineWaits(settings.quarantineWaits);
      if (!isBackgroundCheck) setTimeout(() => {
        try {
          created.cleanupEngine.reconcileManifests();
        } catch {
          // The vault may not exist yet, or the database closed meanwhile
        }
      }, 1500).unref?.();
    }
    return services.get(mode);
  };

  const permissionsPayload = () => ({
    mode: currentMode(),
    canSwitchMode: !explicitHomeDir,
    platform,
    liveHomeDir,
    // False until the user has answered the questions asked before the first real scan
    scanPermissionsReviewed: Boolean(settings.scanPermissionsReviewedAt),
    scanScope: settings.scanScope,
    // Asked with them, once: whether to follow what changes after a scan (off until chosen)
    follow: { on: settings.follow.on },
    // The Mac app can be reopened from the window, so macOS applies Full Disk Access
    canReopen: platform === 'darwin' && Boolean(appBundlePath) && !isWindowsUpdate,
    // This copy of the Mac app, the one Full Disk Access has to be given to
    appCopyPath: platform === 'darwin' && !isWindowsUpdate ? appBundlePath || null : null,
    permissions: describePermissions({
      platform,
      homeDir: liveHomeDir,
      homeScanConsentAt: explicitHomeDir ? 'pinned-by-cli' : settings.homeScanConsentAt,
      scanScope: settings.scanScope
    })
  });

  // Whether a path names one of the sample apps: the same bundle on disk, by its real path
  const isSampleBundle = (requested) => {
    const ps = activeService().platformServices;
    const real = ps.resolveRealPathSafe(String(requested));
    return demoBundles().some((b) => ps.resolveRealPathSafe(b.bundlePath) === real);
  };

  const demoBundles = () => [
    {
      ...demoEnv.appBundles.claude,
      description: 'Anthropic AI coding assistant & desktop client (Multi-session JSONL provenance)',
      isDemoFixture: true
    },
    {
      ...demoEnv.appBundles.cursor,
      description: 'AI-first code editor (workspaceStorage & Composer operation ledger)',
      isDemoFixture: true
    },
    {
      ...demoEnv.appBundles.codex,
      description: 'OpenAI terminal coding agent (Rollout JSONL patch & shell ledger)',
      isDemoFixture: true
    },
    {
      ...demoEnv.appBundles.unsupported,
      description: 'Third-party macOS app without AI session transcripts (Generic adapter fallback)',
      isDemoFixture: true
    }
  ];

  // Installed applications, listed by name only (nothing is opened or run). On macOS these
  // are the .app bundles in the Applications folders; on Windows, the Start Menu shortcuts.
  // Known applications that left data but have nothing to list (command-line tools) follow.
  const editorAiExtensions = (profile) => {
    const ps = activeService().platformServices;
    return aiExtensionsIn(profileLocations(profile, ps.isWindowsLayout).map((rel) => path.join(ps.homeDir, rel))).map((e) => e.name);
  };
  const installedBundles = () => {
    const bundles = [];
    const definitions = activeService().appDefinitions().definitions;
    // Whether its prompts can be read: by its own adapter, or by a definition of files that can be
    const readsPrompts = (app, profile) =>
      ['claude', 'codex', 'cursor'].includes(profile?.id) || definitionsForApplication(app, definitions).some((d) => d.records.some((r) => r.container !== 'opaque'));
    const seen = new Set();
    const add = (name, bundlePath, description, bundleId = null, dataOnly = null, knownProfile = null) => {
      if (seen.has(bundlePath)) {
        return;
      }
      seen.add(bundlePath);
      const profile = knownProfile || findKnownAppProfile({ name, bundleId });
      // VS Code is an AI app by the extensions it holds (folder names only)
      const extensions = profile?.editor ? editorAiExtensions(profile) : [];
      bundles.push({
        name,
        bundleId,
        bundlePath,
        version: 'Installed',
        description,
        isDemoFixture: false,
        isKnownAIApp: Boolean(profile && (profile.ai || extensions.length > 0)),
        aiExtensions: extensions,
        profileId: profile ? profile.id : null,
        readsPrompts: readsPrompts({ name, bundleId }, profile),
        // Not an installed app: only a data folder of a known one was found (shown as evidence)
        dataOnly: Boolean(dataOnly),
        evidencePath: dataOnly ? dataOnly.location : null
      });
    };

    if (platform === 'win32') {
      const startMenuDirs = options.applicationDirs || [
        path.join(liveHomeDir, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
        path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      ];
      for (const app of listStartMenuApplications(startMenuDirs)) {
        add(app.name, app.shortcutPath, 'Start Menu');
      }
      // Store apps have no shortcut file; a known one is found by its data folder's name
      const listed = new Set(bundles.map((b) => b.profileId).filter(Boolean));
      const packagesDir = options.storePackagesDir || path.join(liveHomeDir, 'AppData', 'Local', 'Packages');
      for (const pkg of listStoreApplications(packagesDir)) {
        const profile = findStorePackageProfile(pkg.packageName);
        if (profile && !listed.has(profile.id)) {
          listed.add(profile.id);
          add(profileDisplayName(profile), `${KNOWN_APP_PREFIX}${profile.id}`, 'Microsoft Store', null, null, profile);
        }
      }
    } else {
      const appDirs = options.applicationDirs || [
        '/Applications',
        '/Applications/Utilities',
        path.join(liveHomeDir, 'Applications')
      ];
      for (const appDir of appDirs) {
        let entries = [];
        try {
          entries = fs.readdirSync(appDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (entry.isDirectory() && entry.name.endsWith('.app')) {
            const name = entry.name.replace(/\.app$/, '');
            const bundlePath = path.join(appDir, entry.name);
            // Known AI apps are told apart by their bundle identifier; others by name only
            const bundleId = findKnownAppProfile({ name }) ? readBundleIdentifier(bundlePath) : null;
            add(name, bundlePath, `Installed in ${appDir}`, bundleId);
          }
        }
      }
    }

    const listedProfiles = new Set(bundles.map((b) => b.profileId).filter(Boolean));
    for (const known of listKnownApplicationsWithData({ platformServices: activeService().platformServices })) {
      if (!listedProfiles.has(known.profileId)) {
        add(known.name, `${KNOWN_APP_PREFIX}${known.profileId}`, 'Not installed; data found', null, known);
      }
    }

    return bundles.sort(
      (a, b) =>
        Number(b.isKnownAIApp) - Number(a.isKnownAIApp) || a.name.localeCompare(b.name)
    );
  };

  const discoverAvailableBundles = () =>
    currentMode() === 'live' ? installedBundles() : demoBundles();

  // The apps scanned before that can be scanned again, newest first; never the samples. Where one
  // is now: in the list, else where it was chosen from (an app outside the Applications folders,
  // or data the list shows under an app installed since), else in the list under the bundle
  // identifier of an app that was moved.
  const scannedApps = () => {
    if (currentMode() !== 'live') return [];
    const service = activeService();
    const listed = installedBundles();
    const withData = new Set(listKnownApplicationsWithData({ platformServices: service.platformServices }).map((k) => `${KNOWN_APP_PREFIX}${k.profileId}`));
    const isThere = (reference) => {
      if (reference.startsWith(KNOWN_APP_PREFIX)) return withData.has(reference);
      const stat = fs.lstatSync(reference, { throwIfNoEntry: false });
      return Boolean(stat && (platform === 'win32' || stat.isDirectory()));
    };
    const placeOf = ({ bundlePath, bundleId }) => {
      if (!bundlePath) return null;
      if (listed.some((b) => b.bundlePath === bundlePath)) return bundlePath;
      try {
        if (isThere(bundlePath)) return bundlePath;
      } catch {
        // Its place cannot be read
      }
      return (bundleId && listed.find((b) => b.bundleId === bundleId)?.bundlePath) || null;
    };
    return service.sqliteStore
      .listScannedApplications()
      .map((a) => ({ name: a.name, bundleId: a.bundleId || null, twin: a.twin, bundlePath: placeOf(a), adapterId: a.adapterId, dataDirectories: a.dataDirectories }))
      .filter((a) => a.bundlePath);
  };
  const recentApps = () => scannedApps().slice(0, MAX_RECENT_APPS).map(({ name, bundlePath }) => ({ name, bundlePath }));
  // The app a menu names. The summary lists more apps than the menus offer, and two apps can share
  // a name (ChatGPT and ChatGPT Classic), which the bundle identifier tells apart where it is
  // given, or its number among them (Windows has no such identifiers).
  const scannedAppNamed = (name, bundleId, twin) => {
    const wanted = nameOf(name);
    const named = wanted ? scannedApps().filter((a) => nameOf(a.name) === wanted && (!bundleId || a.bundleId === bundleId)) : [];
    const app = twin ? named.find((a) => a.twin === twin) : named.find((a) => a.bundleId === (bundleId || null)) || named[0];
    return app ? { name: app.name, bundlePath: app.bundlePath } : null;
  };

  // The UI works from summaries. The file list, evidence and edge lists stay on the server:
  // a scan can hold hundreds of thousands of files, and the UI asks for file ids only when
  // the user selects something (see the /api/selection routes).
  const TREEMAP_GROUPINGS = ['byGroup', 'byWorkspace', 'bySession', 'byFolder'];
  const stateForClient = (state) => {
    if (!state) return state;
    let graph = state.graph;
    if (graph) {
      const treemap = { ...graph.treemap };
      for (const key of TREEMAP_GROUPINGS) {
        if (Array.isArray(treemap[key])) {
          treemap[key] = treemap[key].map(({ artifactIds, ...cell }) => cell);
        }
      }
      // The map is fetched level by level (/api/map/level), so the overview graph stays here
      graph = {
        ...graph,
        nodes: [],
        edges: [],
        treemap,
      };
    }
    return {
      application: state.application,
      workspaces: state.workspaces,
      scan: state.scan
        ? {
            ...state.scan,
            // Counts are enough for the UI; the full lists can be very long
            scannedLocations: undefined,
            scannedLocationsCount: (state.scan.scannedLocations || []).length,
            skippedSymlinks: (state.scan.skippedSymlinks || []).slice(0, 50),
            skippedBulkDirectories: (state.scan.skippedBulkDirectories || []).slice(0, 50),
            skippedBulkDirectoryCount: (state.scan.skippedBulkDirectories || []).length,
            // The map lists measured folders by project; the panel needs totals only
            bulkFolders: undefined,
            bulkFolderCount: (state.scan.bulkFolders || []).length,
            permissionLimitations: (state.scan.permissionLimitations || []).slice(0, 200)
          }
        : state.scan,
      // What is still in place, for the header and the summary; `scan` stays what the scan found
      totals: state.scan ? currentTotals(state) : null,
      graph,
      isDemoEnvironment: state.isDemoEnvironment,
      promptCosts: state.promptCosts || null,
      growth: state.growth || null,
      // Whether the map can be split by AI extension, and whether it opens that way (VS Code)
      aiExtensions: hasAiExtensions(state),
      extensionHomes: extensionHomesNow(state),
      peerApps: peerAppsNow(state),
      // Those whose own icon can be shown (/api/extension-icon)
      extensionIcons: (state.editorExtensions || []).length ? AI_EXTENSIONS.map((e) => e.key).filter((key) => extensionIcon(key)) : [],
      isEditor: Boolean(state.application && findKnownAppProfile({ name: state.application.name, bundleId: state.application.bundleId })?.editor)
    };
  };

  // File ids for a selection the user made by description rather than one by one.
  const resolveSelection = (state, body) => {
    const live = (state.artifacts || []).filter((a) => !a.quarantined);
    if (body.kind === 'review-group' && typeof body.groupId === 'string') {
      const group = findReviewGroup(activeService(), body.groupId);
      if (!group) return [];
      const ids = new Set(group.artifactIds);
      return (state.artifacts || []).filter((a) => ids.has(a.id) && !a.quarantined && a.cleanupClassification === 'REVIEW').map((a) => a.id);
    }
    // The versions of an AI extension its editor replaced (one extension's, or all with '*')
    if (body.kind === 'replaced-extensions' && typeof body.extension === 'string') {
      return replacedVersionIds(state, body.extension);
    }
    if (body.kind === 'safe') {
      return live.filter((a) => a.cleanupClassification === 'LOW').map((a) => a.id);
    }
    if (body.kind === 'level') {
      const ids = levelArtifactIds(state, body.levelId);
      if (!ids) return [];
      const liveIds = new Set(live.map((a) => a.id));
      return ids.filter((id) => liveIds.has(id));
    }
    // The files a finished session left behind outside your projects (see prompt-costs.js)
    if (body.kind === 'session-leftovers' && typeof body.sessionId === 'string' && state.promptCosts) {
      return sessionLeftoverIds(state, body.sessionId, state.promptCosts);
    }
    // All copies but one of a group of identical files (never the kept one, never protected)
    if (body.kind === 'copies' && typeof body.groupId === 'string') {
      const result = copiesJob && copiesJob.scanId === state.scan?.id ? copiesJob.result : null;
      const groups = (result?.groups || []).filter((g) => body.groupId === '*' || g.id === body.groupId);
      return groups.flatMap((g) => copiesToSelect(g, state));
    }
    // The build outputs of one listed worktree or project
    if (body.kind === 'project-build' && typeof body.targetId === 'string') {
      const leftovers = projectLeftovers(state);
      const row = [...(leftovers?.worktrees || []), ...(leftovers?.buildProjects || [])].find((r) => r.id === body.targetId);
      return row ? projectBuildOutputIds(state, row.path) : [];
    }
    if (body.kind === 'search') {
      if (!String(body.query || '').trim() && (body.risk || 'ALL') === 'ALL' && (body.origin || 'ALL') === 'ALL') return [];
      return searchFiles(state, body).ids;
    }
    if (body.kind === 'cell' && TREEMAP_GROUPINGS.includes(body.groupBy)) {
      const cell = (state.graph?.treemap?.[body.groupBy] || []).find((c) => c.id === body.cellId);
      if (!cell) return [];
      const liveIds = new Set(live.map((a) => a.id));
      return (cell.artifactIds || []).filter((id) => liveIds.has(id));
    }
    return null;
  };

  // Deletions the user scheduled with the unused-files cleanup: checked shortly after start and
  // every hour while the app is open, for every vault in use (see runScheduledDeletions)
  const clock = options.now || (() => Date.now());
  // A scan started by the window runs in the background; it may wait for the user to allow a
  // folder it could not read (the permission request below)
  let scanJob = null;
  let scanJobCount = 0;
  let permissionRequest = null;
  const clearPermissionRequest = (decision) => {
    const pending = permissionRequest;
    permissionRequest = null;
    if (pending) pending.resolve(decision);
  };
  const askScanPermission = (paths) =>
    new Promise((resolve) => {
      clearPermissionRequest('skip');
      permissionRequest = { id: crypto.randomBytes(8).toString('hex'), paths: [...paths], resolve };
    });

  // The one move (or deletion) running now, with its progress. Files move in batches and the
  // app keeps answering meanwhile; anything else that moves, restores, deletes or rescans waits.
  let moveJob = null;
  // How to stop that move at a file boundary when the app quits, and the promise to wait for
  let moveStop = null;
  let moveRun = null;
  // The outcome of a move started in the background, until the window takes it
  let lastMoveResult = null;
  const GUARDED_WHILE_MOVING = new Set([
    '/api/cleanup/quarantine',
    '/api/cleanup/unused',
    '/api/cleanup/restore',
    '/api/quarantine/restore-batch',
    '/api/quarantine/purge',
    '/api/quarantine/run-scheduled',
    '/api/scan/start'
  ]);
  // The numbers of the Mac app's menu bar summary, written after anything that changes them
  // while the user has it on. What a scan found to remove is kept with it either way, so the
  // summary knows it once it is turned on.
  // The icon of the user's own copy, else of its editor extension, else a logo Atlas ships
  const menuPicture = (service) => (app) => ({
    icon: keepMenuIcon(defaultBaseDir, cachedAppIcon(app.bundlePath || '') || extensionIconOfApp(app, service.platformServices.homeDir)),
    logo: globalThis.AtlasIcons.logoForApp(app)
  });
  const putMenuSummary = (check = readMenuCheck(defaultBaseDir)) => {
    const service = activeService();
    writeMenuSummary(
      defaultBaseDir,
      service.menuSummary({ now: clock(), picture: menuPicture(service), update: newerVersion(), check: { ...check, everyMinutes: settings.checkEveryMinutes }, live: settings.live })
    );
  };
  // Soon after rather than at once, so the answer to the window does not wait for it
  let menuSummaryTimer = null;
  const refreshMenuSummary = () => {
    clearTimeout(menuSummaryTimer);
    menuSummaryTimer = setTimeout(() => {
      syncLive();
      // The sample data is never shown there
      if (currentMode() !== 'live') return;
      try {
        const service = activeService();
        service.keepScanNumbers({ choices: cleanupChoicesOf(service.activeState), now: clock() });
        if (!settings.menuBar) return;
        putMenuSummary();
      } catch {
        // The menu keeps the numbers it has; the next change writes them again
      }
    }, options.menuSummaryDelayMs ?? 400);
    menuSummaryTimer.unref?.();
  };
  // ---------------------------------------------------------------------------------------
  // Following changes: only while the user has it on, only the scanned app's own folders, and
  // only paths and sizes (monitoring/folder-follow.js). What they mean is left to a scan
  // ---------------------------------------------------------------------------------------
  const FOLLOW_QUIET_MS = options.followQuietMs ?? 2 * 60 * 1000;
  const FOLLOW_GAP_MS = options.followGapMs ?? 10 * 60 * 1000;
  let following = null;
  let refreshJob = null;
  // How the scan now shown was started, to make it again: { scanId, args }
  let shownScan = null;
  const stopFollowing = () => {
    following?.follower.close();
    following = null;
  };
  const canFollow = (state) => currentMode() === 'live' && Boolean(state?.scan && state.application && state.scan.status !== 'CANCELLED' && shownScan?.scanId === state.scan.id);
  const syncFollowing = () => {
    const service = activeService();
    const state = service.activeState;
    const wanted = settings.follow.on && canFollow(state);
    if (following && (!wanted || following.scanId !== state.scan.id)) stopFollowing();
    if (!wanted || following) return;
    const read = new Set(state.scan.scannedLocations || []);
    const folders = (state.application.knownDataDirectories || []).map((d) => service.platformServices.resolveRealPathSafe(d.path)).filter((dir) => dir && read.has(dir));
    const byPath = new Map((state.artifacts || []).map((a) => [a.canonicalPath, a]));
    following = {
      scanId: state.scan.id,
      follower: new FolderFollow({
        folders,
        known: new Map((state.artifacts || []).filter((a) => !a.quarantined).map((a) => [a.canonicalPath, a.sizeBytes || 0])),
        isMoved: (filePath) => Boolean(byPath.get(filePath)?.quarantined),
        leaveOut: [service.platformServices.resolveRealPathSafe(defaultBaseDir)]
      })
    };
  };
  const cancelRefresh = () => {
    // Its own one only: a scan the user started meanwhile goes on
    if (refreshJob?.status === 'running') refreshJob.controller?.abort();
  };
  const followView = () => {
    syncFollowing();
    const state = activeService().activeState;
    const view = { on: settings.follow.on, available: canFollow(state), offer: canFollow(state) && !settings.follow.on && !settings.follow.asked, refreshing: refreshJob?.status === 'running' };
    if (!following) return { ...view, since: null, changes: null, ready: false };
    const now = Date.now();
    const { follower } = following;
    const took = Date.parse(state.scan.completedAt) - Date.parse(state.scan.startedAt) || 0;
    const since = Date.parse(state.scan.completedAt) || follower.startedAt;
    return {
      ...view,
      scannedAt: state.scan.completedAt,
      since: new Date(follower.startedAt).toISOString(),
      changes: follower.summary(),
      // Things have settled, and a long scan is not made again and again
      ready: follower.hasChanges && now - (follower.lastChangeAt || follower.startedAt) >= FOLLOW_QUIET_MS && now - since >= Math.max(FOLLOW_GAP_MS, took * 20)
    };
  };
  /** A path from the window's fields, where people type `~` for their home folder. */
  const typedPath = (value) => {
    const text = String(value || '').trim();
    return /^~(?=[\\/]|$)/.test(text) ? path.join(activeService().platformServices.homeDir, text.slice(1)) : text;
  };
  const isFolder = (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  /** What an app's path names. Part of a path would be looked for where the backend happens to run. */
  const identifyTyped = (reference) => {
    if (!path.isAbsolute(reference) && !reference.startsWith(KNOWN_APP_PREFIX)) throw new Error(`Not a full path: ${reference}`);
    return activeService().applicationDiscovery.identifyApplication(reference);
  };
  const scanArgsFor = ({ bundlePath, workspacePaths, artificialDelayMs = 0 }) => ({
    bundlePath,
    // A folder scanned by itself does not take the app of the scan before along
    folderOnly: !bundlePath && workspacePaths.length > 0,
    additionalWorkspacePaths: workspacePaths,
    artificialDelayMs,
    scanScope: settings.scanScope,
    extensionHomes: settings.extensionHomes.included,
    // The sample's apps are all made up: they are told apart without a question
    peerApps: currentMode() === 'demo' ? PEER_APPS.map((p) => p.key) : settings.peerApps.included,
    editorPeerApps: currentMode() === 'demo' ? [] : settings.editorPeerApps.included
  });

  /** Scans the apps the panel shows again and keeps their numbers (monitoring/background-check.js). */
  const checkScannedApps = async ({ isStopped } = {}) => {
    // The panel shows it, so without the panel there is nobody to tell
    if (currentMode() !== 'live' || !settings.menuBar) return null;
    const service = activeService();
    const hasFullDiskAccess = probeFullDiskAccess({ platform, homeDir: liveHomeDir }) === PermissionStatus.GRANTED;
    const result = await checkApps(scannedApps().slice(0, MAX_APPS), {
      isStopped,
      needsWindow: (app) => needsWindow(dataFoldersOf(app), { platform, homeDir: liveHomeDir, hasFullDiskAccess }),
      scan: async ({ bundlePath }) => {
        await service.scanAndAnalyze({ ...scanArgsFor({ bundlePath, workspacePaths: [] }), refresh: true, background: true });
        service.keepScanNumbers({ choices: cleanupChoicesOf(service.activeState), now: clock() });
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
    const hasFullDiskAccess = probeFullDiskAccess({ platform, homeDir: liveHomeDir }) === PermissionStatus.GRANTED;
    const apps = scannedApps().slice(0, MAX_APPS).map((app) => ({
      name: app.name,
      bundleId: app.bundleId,
      twin: app.twin,
      adapterId: app.adapterId,
      folders: dataFoldersOf(app, { own: true }).filter((dir) => !platformServices.isProtectedSystemPath(dir) && !isBroadUserFolder(dir, liveHomeDir)),
      left: needsWindow(dataFoldersOf(app, { own: true }), { platform, homeDir: liveHomeDir, hasFullDiskAccess })
    }));
    // The one scanned last comes first in the list; that alone starts no new count
    apps.sort((a, b) => (`${a.name}|${a.bundleId}|${a.twin}` < `${b.name}|${b.bundleId}|${b.twin}` ? -1 : 1));
    const wanted = JSON.stringify(apps);
    if (live && wanted === liveOf) return live;
    stopLive();
    liveOf = wanted;
    live = new LiveActivity({
      apps: apps.map((app) => ({ ...app, isRecord: recordMatcher(app, { platformServices, definitions: service.appDefinitions().definitions }) })),
      dataDir: defaultBaseDir,
      realPath: (dir) => {
        const real = platformServices.resolveRealPathSafe(dir);
        return real && !platformServices.isProtectedSystemPath(real) && !isBroadUserFolder(real, liveHomeDir) ? real : null;
      }
    });
    return live;
  };
  /** The apps it does not watch, for Settings. */
  const liveLeft = () => (live ? live.apps.filter((a) => !a.watched).map((a) => a.name) : []);
  const syncLive = () => {
    if (isBackgroundCheck) return;
    if (wantsLive()) {
      try {
        startLive();
      } catch {
        // The summary shows nothing live; the next change tries again
      }
    } else {
      stopLive();
      removeLive(defaultBaseDir);
    }
  };

  const runScheduledDeletions = async () => {
    const total = { deleted: 0, freedBytes: 0, neededAgain: 0, unscheduled: 0 };
    // Never while files are moving; the next hourly check picks it up
    if (moveJob) return total;
    for (const service of services.values()) {
      try {
        const r = await service.cleanupEngine.runScheduledDeletions({ now: clock() });
        total.deleted += r.deleted;
        total.freedBytes += r.freedBytes;
        total.neededAgain += r.neededAgain;
        total.unscheduled += r.unscheduled;
        if (r.deleted > 0) service.rebuildActiveGraph();
      } catch {
        // Tried again in an hour
      }
    }
    if (total.deleted > 0 || total.neededAgain > 0 || total.unscheduled > 0) {
      const prev = settings.lastScheduledDeletion || { deleted: 0, freedBytes: 0, neededAgain: 0 };
      settings.lastScheduledDeletion = {
        at: new Date(clock()).toISOString(),
        deleted: prev.deleted + total.deleted,
        freedBytes: prev.freedBytes + total.freedBytes,
        neededAgain: prev.neededAgain + total.neededAgain,
        unscheduled: (prev.unscheduled || 0) + total.unscheduled
      };
      const all = settings.scheduledDeletionTotals || { deleted: 0, freedBytes: 0, neededAgain: 0 };
      settings.scheduledDeletionTotals = {
        lastAt: settings.lastScheduledDeletion.at,
        deleted: all.deleted + total.deleted,
        freedBytes: all.freedBytes + total.freedBytes,
        neededAgain: all.neededAgain + total.neededAgain
      };
      saveSettings();
      refreshMenuSummary();
    }
    return total;
  };
  const scheduledDeletionTimer = options.scheduledDeletions === false || isBackgroundCheck ? null : setTimeout(runScheduledDeletions, 5000);
  const scheduledDeletionInterval = options.scheduledDeletions === false || isBackgroundCheck ? null : setInterval(runScheduledDeletions, 60 * 60 * 1000);
  scheduledDeletionTimer?.unref?.();
  scheduledDeletionInterval?.unref?.();
  // Soon after the start, once the window has what it needs
  const liveTimer = isBackgroundCheck ? null : setTimeout(syncLive, options.liveDelayMs ?? 1500);
  liveTimer?.unref?.();
  // Told once: the first bootstrap after it happened gets it, then it is cleared
  const takeScheduledDeletionNotice = () => {
    const notice = settings.lastScheduledDeletion;
    if (notice) {
      settings.lastScheduledDeletion = null;
      saveSettings();
    }
    return notice;
  };

  // Files with identical content, searched only when the user asks (see identical-files.js)
  let copiesJob = null;
  const copiesStatus = () => {
    const state = activeService().activeState;
    if (!copiesJob || copiesJob.scanId !== state?.scan?.id) return { status: 'idle' };
    const { controller, ...rest } = copiesJob;
    return rest;
  };
  const startCopies = () => {
    const state = activeService().activeState;
    if (!state?.scan) return { status: 'idle' };
    if (copiesJob && copiesJob.scanId === state.scan.id && copiesJob.status === 'running') return copiesStatus();
    const controller = new AbortController();
    copiesJob = { scanId: state.scan.id, status: 'running', progress: { doneBytes: 0, totalBytes: 0 }, result: null, controller };
    const job = copiesJob;
    findIdenticalFiles(state, { signal: controller.signal, onProgress: (p) => (job.progress = p) })
      .then((result) => Object.assign(job, { status: 'done', result }))
      .catch((err) => Object.assign(job, { status: err.message === 'CANCELLED' ? 'cancelled' : 'failed', error: err.message }));
    return copiesStatus();
  };

  // Worktrees and build outputs of this scan (see project-leftovers.js), worked out once per scan,
  // move or restore: each makes a new graph
  let leftoversCache = null;
  const projectLeftovers = (state) => {
    if (!state?.scan) return null;
    if (!leftoversCache || leftoversCache.graph !== state.graph) {
      leftoversCache = {
        graph: state.graph,
        value: summarizeProjectLeftovers(state, { readGitMetadata: Boolean(state.scan.scope?.dependencyFolders) })
      };
    }
    return leftoversCache.value;
  };

  // The folder or file behind a mark of the map, a worktree or a project. Only places the scan
  // listed can be shown; the client never names a path here.
  // Caches AI tools share, measured when the user asks; kept per service (sample or real home)
  const sharedCachesByService = new WeakMap();
  // Review-first groups the user kept, for the app now scanned
  const appKeyOf = (state) => state?.application?.bundleId || state?.application?.name || 'none';
  const keptGroupsOf = (state) => new Set(Array.isArray(settings.keptReviewGroups?.[appKeyOf(state)]) ? settings.keptReviewGroups[appKeyOf(state)] : []);
  // What the user decided about folders of the scanned app: kept ones, and those put back from
  // that they want suggested again (graph/cleanup-history.js)
  const cleanupChoicesOf = (state) => {
    const again = settings.suggestAgain?.[appKeyOf(state)];
    return { kept: keptGroupsOf(state), suggestAgain: again && typeof again === 'object' ? again : {} };
  };
  // Apps with kept review groups, in a stable order: the list Settings shows and forgets by
  const keptGroupApps = () =>
    Object.entries(settings.keptReviewGroups || {})
      .filter(([, keys]) => Array.isArray(keys) && keys.length)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([app, keys]) => ({ app, name: settings.keptReviewGroupNames?.[app] || app, keys: keys.filter((k) => typeof k === 'string') }));
  const cleanupSettingsView = () => {
    const q = activeService().quarantineView();
    const waiting = (q.batches || []).reduce(
      (acc, b) => {
        // Files still due for deletion; one the app made again has lost its date, so it is not among them
        acc.count += b.waitingCount || 0;
        acc.batches += 1;
        if (b.dueAt && (!acc.nextDueAt || b.dueAt < acc.nextDueAt)) acc.nextDueAt = b.dueAt;
        return acc;
      },
      { count: 0, batches: 0, nextDueAt: null }
    );
    return {
      quarantine: {
        heldCount: q.heldCount,
        heldBytes: q.heldBytes,
        oldestHeldAt: q.oldestHeldAt,
        purgedCount: q.purgedCount,
        purgedBytes: q.purgedBytes,
        scheduled: waiting
      },
      scheduledDeletions: settings.scheduledDeletionTotals || null,
      waits: { ...settings.quarantineWaits, manualChoices: PURGE_WAIT_CHOICES, scheduledChoices: SCHEDULED_WAIT_CHOICES },
      kept: keptGroupApps().map((a, index) => ({ index, name: a.name, groups: a.keys.map((label, i) => ({ index: i, label })) }))
    };
  };
  const reviewGroupsOf = (service) => service.reviewGroups({ kept: keptGroupsOf(service.activeState), now: clock() });
  const reviewViewOf = (service) => {
    const history = service.cleanupHistory(cleanupChoicesOf(service.activeState));
    const trends = service.folderTrends(history);
    const withPast = (g) => ({ ...g, history: history.folder(g.key), facts: groupFacts(g, { trends }) });
    const r = reviewGroupsForClient(reviewGroupsOf(service));
    return { ...r, groups: r.groups.map(withPast), kept: r.kept.map(withPast) };
  };
  const findReviewGroup = (service, id) => {
    const r = reviewGroupsOf(service);
    return [...r.groups, ...r.kept].find((g) => g.id === id) || null;
  };
  const revealPathForId = (state, id) => {
    if (!state) return null;
    const rg = /^review-group:(rg_[0-9a-f]{16})$/.exec(id);
    if (rg) {
      const group = findReviewGroup(activeService(), rg[1]);
      return group ? reviewGroupFolder(group) : null;
    }
    const shared = /^shared-cache:(.+)$/.exec(id);
    if (shared) {
      const row = (sharedCachesByService.get(activeService())?.caches || []).find((c) => c.id === shared[1]);
      return row ? row.path : null;
    }
    const live = (state.artifacts || []).filter((a) => !a.quarantined);
    const art = live.find((a) => a.id === id);
    if (art) return art.canonicalPath;
    const leftovers = projectLeftovers(state);
    const listed = [...(leftovers?.worktrees || []), ...(leftovers?.buildProjects || [])].find((r) => r.id === id);
    if (listed) return listed.path;
    const dir = /^(?:dir|type):.*?::(\/[^]*?)(?:::[^:]*)?$/.exec(id);
    if (dir) {
      const folder = fromPathKey(dir[1]);
      const hasFiles = live.some((a) => a.canonicalPath === folder || a.canonicalPath.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep));
      return hasFiles ? folder : null;
    }
    const pastLimit = /^overflow-folder:(.+)$/.exec(id);
    if (pastLimit) {
      return (state.scan?.overflow?.folders || []).some((f) => f.path === pastLimit[1]) ? pastLimit[1] : null;
    }
    const measured = /^measured(?:-folder|-project)?:(.+)$/.exec(id);
    if (measured) {
      const p = measured[1];
      const known = (state.scan?.bulkFolders || []).some((f) => f.path === p || f.projectRoot === p);
      return known ? p : null;
    }
    return null;
  };

  // Count, physical size and first path for a set of file ids.
  const summarizeSelection = (state, artifactIds, { withReveal = false } = {}) => {
    const wanted = new Set(Array.isArray(artifactIds) ? artifactIds : []);
    const seenInodes = new Set();
    let count = 0;
    let physicalBytes = 0;
    let first = null;
    const files = [];
    for (const art of state.artifacts || []) {
      if (!wanted.has(art.id) || art.quarantined) continue;
      count += 1;
      if (!first) first = art;
      files.push({ path: art.canonicalPath, bytes: art.sizeBytes || 0 });
      const key = art.physicalInodeKey || art.canonicalPath;
      if (!seenInodes.has(key)) {
        seenInodes.add(key);
        physicalBytes += art.sizeBytes || 0;
      }
    }
    return {
      count,
      physicalBytes,
      firstName: first ? first.name : null,
      firstPath: first ? first.canonicalPath : null,
      // What Show in Finder / File Explorer opens; worked out only when asked for
      reveal: withReveal
        ? chooseRevealTarget(files, {
            homeDir: activeService().platformServices.homeDir,
            // Paths on disk follow the system this runs on, whatever layout the home folder has
            pathApi: path
          })
        : undefined
    };
  };

  // The review dialog lists at most this many files; totals always cover the whole selection.
  const REVIEW_LIST_LIMIT = 200;
  const reviewForClient = (review) => ({
    ...review,
    eligibleItems: (review.eligibleItems || []).slice(0, REVIEW_LIST_LIMIT),
    blockedItems: (review.blockedItems || []).slice(0, REVIEW_LIST_LIMIT),
    listLimit: REVIEW_LIST_LIMIT
  });

  // Application icons are requested once per row of the app list. Reading them is cached,
  // and so is the list of bundles that may be asked for.
  const iconCache = new Map();
  const cachedAppIcon = (bundlePath) => {
    if (!iconCache.has(bundlePath)) {
      if (iconCache.size > 600) iconCache.clear();
      iconCache.set(bundlePath, platform === 'win32' ? readWindowsAppIconPng(bundlePath) : readAppIconPng(bundlePath));
    }
    return iconCache.get(bundlePath);
  };
  let listedCache = { at: 0, mode: null, paths: new Set() };
  const listedBundlePaths = () => {
    const mode = currentMode();
    if (listedCache.mode !== mode || Date.now() - listedCache.at > 15000) {
      listedCache = { at: Date.now(), mode, paths: new Set(discoverAvailableBundles().map((b) => b.bundlePath)) };
    }
    return listedCache.paths;
  };

  const sendJson = (res, statusCode, payload, extraHeaders = {}) => {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      ...extraHeaders
    });
    res.end(body);
  };

  const readJsonBody = (req) =>
    new Promise((resolve, reject) => {
      let data = '';
      // A letter of several bytes may lie across two chunks
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        data += chunk;
        // A selection of a million files is about 30 MB of ids; the window is the only sender
        if (data.length > 128 * 1024 * 1024) {
          reject(new Error('Request payload too large'));
          req.destroy();
        }
      });
      req.on('end', () => {
        if (!data.trim()) {
          resolve({});
          return;
        }
        try {
          const body = JSON.parse(data);
          resolve(body && typeof body === 'object' ? body : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });

  /**
   * Verifies that requests originate locally (loopback Host, non-cross-site Origin,
   * and valid session token when strict token protection is active).
   */
  const verifyLocalRequestSecurity = (req, url) => {
    // 1. Verify socket remote address is loopback (127.0.0.1 or ::1)
    const remoteAddr = req.socket?.remoteAddress || '';
    if (
      remoteAddr &&
      remoteAddr !== '127.0.0.1' &&
      remoteAddr !== '::1' &&
      remoteAddr !== '::ffff:127.0.0.1'
    ) {
      return { allowed: false, status: 403, error: 'FORBIDDEN_NON_LOOPBACK_CLIENT' };
    }

    // 2. DNS Rebinding Guard: Host header hostname must be exactly a loopback name.
    // Prefix matching is not enough (`localhost.evil.example` resolves wherever an attacker likes).
    if (!isLoopbackHostHeader(req.headers.host)) {
      return { allowed: false, status: 403, error: 'FORBIDDEN_HOST_HEADER' };
    }

    // 3. Cross-Origin CSRF Guard: block cross-origin browser requests
    const originHeader = req.headers.origin;
    if (originHeader) {
      try {
        const parsedOrigin = new URL(originHeader);
        if (
          parsedOrigin.hostname !== '127.0.0.1' &&
          parsedOrigin.hostname !== 'localhost' &&
          parsedOrigin.hostname !== '[::1]' &&
          parsedOrigin.protocol !== 'file:'
        ) {
          return { allowed: false, status: 403, error: 'FORBIDDEN_CROSS_ORIGIN_REQUEST' };
        }
      } catch {
        return { allowed: false, status: 403, error: 'INVALID_ORIGIN_HEADER' };
      }
    }

    if (req.headers['sec-fetch-site'] === 'cross-site') {
      return { allowed: false, status: 403, error: 'FORBIDDEN_CROSS_SITE_FETCH' };
    }

    // 4. API Token check for /api/* routes (except /api/health)
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/health') {
      const headerToken = req.headers['x-atlas-token'];
      const cookies = parseCookies(req.headers.cookie);
      const providedToken = headerToken || cookies.atlas_token;

      if (!isValidToken(providedToken)) {
        return {
          allowed: false,
          status: 401,
          error: 'UNAUTHORIZED_LOCAL_API_TOKEN'
        };
      }
    }

    return { allowed: true };
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');

      const securityCheck = verifyLocalRequestSecurity(req, url);
      if (!securityCheck.allowed) {
        return sendJson(res, securityCheck.status, {
          ok: false,
          error: securityCheck.error
        });
      }

      // Work on what is shown comes first: a refresh gives way and is made again later
      if (refreshJob && req.method === 'POST' && /^\/api\/(cleanup|quarantine|demo)\//.test(url.pathname)) cancelRefresh();

      if (moveJob && req.method === 'POST' && GUARDED_WHILE_MOVING.has(url.pathname)) {
        return sendJson(res, 409, {
          ok: false,
          error: moveJob.total
            ? `BUSY_MOVING: Files are still moving to the Quarantine (${moveJob.done.toLocaleString('en-US')} of ${moveJob.total.toLocaleString('en-US')}). Try again when it has finished.`
            : 'BUSY_MOVING: A cleanup is still running. Try again when it has finished.',
          progress: moveJob
        });
      }

      // Lightweight readiness endpoint for macOS app launcher
      if (url.pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          status: 'ready',
          pid: process.pid,
          platform: process.platform,
          arch: process.arch
        });
      }

      // API routes
      if (url.pathname === '/api/bootstrap' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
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
        });
      }

      // The icon an installed AI extension of the scanned editor carries (static read), by its key
      if (url.pathname === '/api/extension-icon' && req.method === 'GET') {
        const png = extensionIcon(url.searchParams.get('key') || '');
        if (!png) return sendJson(res, 404, { ok: false, error: 'NO_ICON' });
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
        res.end(png);
        return;
      }

      // The application's own icon, copied out of its bundle (static read, nothing is run).
      // Only bundles that are already listed in the picker can be asked for.
      if (url.pathname === '/api/app/icon' && req.method === 'GET') {
        const requested = url.searchParams.get('bundlePath') || '';
        const png = listedBundlePaths().has(requested) ? cachedAppIcon(requested) : null;
        if (!png) {
          return sendJson(res, 404, { ok: false, error: 'NO_ICON' });
        }
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': png.length,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(png);
        return;
      }

      if (url.pathname === '/api/app/identify' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.bundlePath) {
          return sendJson(res, 400, { ok: false, error: 'bundlePath is required' });
        }
        // Only looked at: the scan that is shown keeps its own application
        const application = identifyTyped(typedPath(body.bundlePath));
        // How its sessions are read: traced by an adapter, recognised or only counted by a
        // definition, or looked for by the shape of its records
        const records = application.isSupportedAIApp ? [] : definitionsForApplication(application, activeService().appDefinitions().definitions).flatMap((d) => d.records);
        const sessionRecords = application.isSupportedAIApp ? 'traced' : !records.length ? 'searched' : records.every((r) => r.container === 'opaque') ? 'counted' : 'recognised';
        return sendJson(res, 200, { ok: true, application, sessionRecords });
      }

      if (url.pathname === '/api/scan/start' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const asked = {
          bundlePath: typedPath(body.bundlePath) || null,
          workspacePaths: (Array.isArray(body.workspacePaths) ? body.workspacePaths : [body.workspacePath]).map(typedPath).filter(Boolean)
        };
        // Sample mode scans the built-in sample apps only. A real application is scanned
        // after the user has allowed the home folder scan.
        // Compared by real path: one bundle can be named by several paths (on macOS the
        // temp folder is a link, /var -> /private/var), and a link must not stand in for it
        if (currentMode() === 'demo' && asked.bundlePath && !isSampleBundle(asked.bundlePath)) {
          return sendJson(res, 409, { ok: false, error: 'HOME_FOLDER_SCAN_NOT_ALLOWED' });
        }
        const service = activeService();
        // A slip in a typed path is said at once, before anything is scanned
        if (asked.bundlePath) identifyTyped(asked.bundlePath);
        const wrong = asked.workspacePaths.find((p) => !path.isAbsolute(p) || !isFolder(p));
        if (wrong) return sendJson(res, 400, { ok: false, error: path.isAbsolute(wrong) ? `There is no folder at ${wrong}` : `Not a full path: ${wrong}` });
        const scanArgs = scanArgsFor({ ...asked, artificialDelayMs: Number(body.artificialDelayMs || 0) });
        const scanShown = (state) => {
          shownScan = { scanId: state.scan.id, args: asked };
          syncFollowing();
          refreshMenuSummary();
        };
        // From the window the scan runs in the background: it can wait for the user to allow a
        // folder (in System Settings) without the request running into a time limit
        if (body.background) {
          clearPermissionRequest('skip');
          scanJob = { id: (scanJobCount += 1), status: 'running', outcome: null };
          const job = scanJob;
          service
            .scanAndAnalyze({ ...scanArgs, onPermissionNeeded: askScanPermission })
            .then((state) => {
              job.outcome = { status: 200, body: { ok: true, state: stateForClient(state), quarantine: service.quarantineView() } };
              scanShown(state);
            })
            .catch((err) => {
              job.outcome = err.message === 'SCAN_CANCELLED'
                ? { status: 409, body: { ok: false, error: 'SCAN_CANCELLED' } }
                : { status: 500, body: { ok: false, error: err.message, unexpected: !isErrorCode(err.message) } };
            })
            .finally(() => {
              job.status = 'done';
              // A newer scan may be asking by now
              if (!scanJob || scanJob === job) clearPermissionRequest('skip');
            });
          return sendJson(res, 202, { ok: true, started: true, job: job.id });
        }
        let state;
        try {
          state = await service.scanAndAnalyze(scanArgs);
        } catch (err) {
          if (err.message === 'SCAN_CANCELLED') return sendJson(res, 409, { ok: false, error: 'SCAN_CANCELLED' });
          throw err;
        }
        scanShown(state);
        return sendJson(res, 200, {
          ok: true,
          state: stateForClient(state),
          quarantine: activeService().quarantineView()
        });
      }

      // The user's answer to the offer after an editor's scan: which AI extensions' own folders
      // its scans read too. Only known extensions, by key; the folders come from their profiles
      if (url.pathname === '/api/extension-homes' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const known = (list) => (Array.isArray(list) ? list : []).filter((key) => AI_EXTENSIONS.some((e) => e.key === key && e.elsewhere));
        const now = settings.extensionHomes;
        const include = known(body.include);
        const leaveOut = known(body.leaveOut);
        const included = [...new Set([...now.included, ...include])].filter((key) => !leaveOut.includes(key));
        const declined = [...new Set([...now.declined, ...known(body.decline), ...leaveOut])].filter((key) => !included.includes(key));
        settings.extensionHomes = { included, declined };
        saveSettings();
        return sendJson(res, 200, { ok: true, extensionHomes: extensionHomesNow(activeService().activeState) });
      }

      // Which other coding apps' session records scans read too. Known apps only, by key; the
      // folders are those their readers know
      if (url.pathname === '/api/peer-apps' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { included: include } = normalizePeerApps({ included: body?.include });
        const { included: out } = normalizePeerApps({ included: body?.leaveOut });
        const choice = peerChoice(activeService().activeState?.application);
        const chosen = settings[choice];
        settings[choice] = normalizePeerApps({
          included: [...chosen.included, ...include].filter((key) => !out.includes(key)),
          declined: [...chosen.declined, ...out, ...normalizePeerApps({ included: body?.decline }).included].filter((key) => !include.includes(key)),
          prompts: [...chosen.prompts, ...normalizePeerApps({ included: body?.showPrompts }).included].filter((key) => !out.includes(key) && !(Array.isArray(body?.hidePrompts) && body.hidePrompts.includes(key)))
        });
        saveSettings();
        return sendJson(res, 200, { ok: true, peerApps: peerAppsNow(activeService().activeState) });
      }

      if (url.pathname === '/api/scan/progress' && req.method === 'GET') {
        const svc = activeService();
        return sendJson(res, 200, {
          ok: true,
          active: Boolean(svc.scanInProgress),
          progress: svc.lastProgress,
          // Folders the scan is waiting to be allowed to read
          permission: permissionRequest
            ? { id: permissionRequest.id, paths: permissionRequest.paths.slice(0, 20), more: Math.max(0, permissionRequest.paths.length - 20), settingsTarget: platform === 'darwin' ? 'settings:full-disk-access' : null }
            : null
        });
      }
      if (url.pathname === '/api/scan/permission' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!permissionRequest || body.id !== permissionRequest.id) return sendJson(res, 404, { ok: false, error: 'NO_PERMISSION_REQUEST' });
        clearPermissionRequest(['retry', 'skip', 'skip-all'].includes(body.decision) ? body.decision : 'skip');
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === '/api/scan/result' && req.method === 'GET') {
        if (!scanJob) return sendJson(res, 404, { ok: false, error: 'NO_SCAN' });
        // A newer scan took the place of the one asked for, which was cancelled by it
        const asked = url.searchParams.get('job');
        if (asked && Number(asked) !== scanJob.id) return sendJson(res, 409, { ok: false, error: 'SCAN_CANCELLED' });
        if (scanJob.status !== 'done') return sendJson(res, 202, { ok: true, pending: true });
        const { outcome } = scanJob;
        scanJob = null;
        return sendJson(res, outcome.status, outcome.body);
      }

      // The scan now shown, made again while the window stays as it is. It asks nothing: a folder it
      // cannot read is left out and named, as before
      if (url.pathname === '/api/scan/refresh' && req.method === 'POST') {
        const service = activeService();
        if (refreshJob?.status === 'running' || scanJob?.status === 'running' || moveJob || service.scanInProgress) return sendJson(res, 409, { ok: false, error: 'BUSY' });
        if (!canFollow(service.activeState)) return sendJson(res, 409, { ok: false, error: 'NOTHING_TO_REFRESH' });
        const { args } = shownScan;
        const job = (refreshJob = { status: 'running', outcome: null, service });
        service
          .scanAndAnalyze({ ...scanArgsFor(args), refresh: true })
          .then((state) => {
            shownScan = { scanId: state.scan.id, args };
            syncFollowing();
            refreshMenuSummary();
            job.outcome = { status: 200, body: { ok: true, state: stateForClient(state), quarantine: service.quarantineView() } };
          })
          .catch((err) => {
            const cancelled = err.message === 'SCAN_CANCELLED';
            job.outcome = { status: cancelled ? 409 : 500, body: { ok: false, error: err.message, ...(cancelled ? {} : { unexpected: !isErrorCode(err.message) }) } };
          })
          .finally(() => (job.status = 'done'));
        job.controller = service.currentScanAbortController;
        return sendJson(res, 202, { ok: true, started: true });
      }
      if (url.pathname === '/api/scan/refresh/cancel' && req.method === 'POST') {
        cancelRefresh();
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === '/api/scan/refresh' && req.method === 'GET') {
        if (!refreshJob) return sendJson(res, 404, { ok: false, error: 'NO_SCAN' });
        if (refreshJob.status !== 'done') return sendJson(res, 202, { ok: true, pending: true });
        const { outcome } = refreshJob;
        refreshJob = null;
        return sendJson(res, outcome.status, outcome.body);
      }

      if (url.pathname === '/api/follow' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, follow: followView() });
      }
      if (url.pathname === '/api/follow/files' && req.method === 'GET') {
        syncFollowing();
        const now = following ? following.follower.files() : { total: 0, results: [] };
        return sendJson(res, 200, {
          ok: true,
          following: Boolean(following),
          now: { ...now, results: now.results.map((f) => ({ ...f, name: path.basename(f.path) })) },
          scan: changedSince(activeService().activeState)
        });
      }
      if (url.pathname === '/api/follow' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (typeof body.on !== 'boolean') return sendJson(res, 400, { ok: false, error: 'MISSING_CHOICE' });
        settings.follow = { on: body.on, asked: true };
        saveSettings();
        if (!body.on) cancelRefresh();
        return sendJson(res, 200, { ok: true, follow: followView() });
      }

      if (url.pathname === '/api/permissions' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, ...permissionsPayload() });
      }

      // Quit and open the app again, so macOS applies a privacy permission just turned on.
      // Only this app's own bundle is opened, after it has quit.
      if (url.pathname === '/api/app/reopen' && req.method === 'POST') {
        if (platform !== 'darwin' || !appBundlePath || isWindowsUpdate) {
          return sendJson(res, 409, { ok: false, error: 'REOPEN_NOT_AVAILABLE' });
        }
        try {
          (options.launchReopen || launchReopen)({ appBundlePath, appPid: options.appPid || process.ppid });
        } catch (err) {
          return sendJson(res, 409, { ok: false, error: err.message });
        }
        return sendJson(res, 200, { ok: true });
      }

      // Shows this copy of the app in Finder, to drag it into the Full Disk Access list.
      // Only the running app's own bundle, never a path the window sends.
      if (url.pathname === '/api/app/reveal' && req.method === 'POST') {
        if (platform !== 'darwin' || !appBundlePath || isWindowsUpdate) {
          return sendJson(res, 409, { ok: false, error: 'REVEAL_NOT_AVAILABLE' });
        }
        if (options.simulateSystemOpen || process.platform !== 'darwin') {
          return sendJson(res, 200, { ok: true, revealed: false, path: appBundlePath });
        }
        const revealed = await new Promise((resolve) => execFile('/usr/bin/open', ['-R', appBundlePath], (err) => resolve(!err)));
        return sendJson(res, 200, { ok: true, revealed, path: appBundlePath });
      }

      // Grant or revoke the in-app consent to scan the real home folder
      if (url.pathname === '/api/permissions/home-folder-scan' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (explicitHomeDir) {
          return sendJson(res, 409, { ok: false, error: 'HOME_SCOPE_PINNED_BY_CLI' });
        }
        activeService().cancelActiveScan();
        if (body.granted === true) {
          settings.homeScanConsentAt = new Date().toISOString();
          settings.mode = 'live';
        } else {
          settings.homeScanConsentAt = null;
          settings.mode = 'demo';
          // Without the permission its numbers are not shown in the menu bar either
          clearTimeout(menuSummaryTimer);
          removeMenuSummary(defaultBaseDir);
          stopFollowing();
          syncLive();
        }
        saveSettings();
        return sendJson(res, 200, { ok: true, ...permissionsPayload() });
      }

      // Scan scope: what a scan may count beyond the application's own folders. Asked before
      // the first real scan and changeable under Settings → Permissions at any time.
      if (url.pathname === '/api/permissions/scan-scope' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const key = SCAN_SCOPE_PERMISSIONS[body.id];
        if (!key || typeof body.granted !== 'boolean') {
          return sendJson(res, 400, { ok: false, error: 'UNKNOWN_SCAN_SCOPE' });
        }
        settings.scanScope = { ...settings.scanScope, [key]: body.granted };
        saveSettings();
        return sendJson(res, 200, { ok: true, ...permissionsPayload() });
      }

      // The user has answered the questions asked before a scan
      if (url.pathname === '/api/permissions/reviewed' && req.method === 'POST') {
        settings.scanPermissionsReviewedAt = new Date().toISOString();
        // Following was one of them: left off is an answer too, and it is not asked again
        settings.follow = { ...settings.follow, asked: true };
        saveSettings();
        return sendJson(res, 200, { ok: true, ...permissionsPayload() });
      }

      if (url.pathname === '/api/mode' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (explicitHomeDir) {
          return sendJson(res, 409, { ok: false, error: 'HOME_SCOPE_PINNED_BY_CLI' });
        }
        if (body.mode !== 'demo' && body.mode !== 'live') {
          return sendJson(res, 400, { ok: false, error: 'mode must be "demo" or "live"' });
        }
        if (body.mode === 'live' && !settings.homeScanConsentAt) {
          return sendJson(res, 403, { ok: false, error: 'HOME_FOLDER_SCAN_CONSENT_REQUIRED' });
        }
        activeService().cancelActiveScan();
        settings.mode = body.mode;
        saveSettings();
        return sendJson(res, 200, { ok: true, ...permissionsPayload() });
      }

      // Opens a permission's documentation page or System Settings pane (allowlisted targets only)
      if (url.pathname === '/api/update' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, update: await updateStatus() });
      }

      if (url.pathname === '/api/update' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (typeof body.enabled === 'boolean') {
          settings.updateCheckEnabled = body.enabled;
          saveSettings();
          cachedUpdate = null;
          foundBefore = null;
          refreshUpdateMark();
        }
        return sendJson(res, 200, {
          ok: true,
          update: await updateStatus({ force: Boolean(body.checkNow) })
        });
      }

      if (url.pathname === '/api/update/install' && req.method === 'POST') {
        try {
          const result = await installUpdate();
          return sendJson(res, 200, { ok: true, restarting: true, ...result });
        } catch (err) {
          return sendJson(res, 409, { ok: false, error: err.message, update: await updateStatus() });
        }
      }

      if (url.pathname === '/api/system/pick' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!nativePicker) {
          return sendJson(res, 404, { ok: false, error: 'NO_SYSTEM_PICKER' });
        }
        if (!PICK_KINDS.includes(body.kind)) {
          return sendJson(res, 400, { ok: false, error: 'UNKNOWN_PICKER' });
        }
        try {
          const startMenuDir = path.join(liveHomeDir, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
          const picked = await pickImpl(body.kind, { startMenuDir });
          return sendJson(res, 200, { ok: true, path: picked || null });
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err.message });
        }
      }

      if (url.pathname === '/api/system/open' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const targetUrl = resolveOpenTarget(body.target);
        if (!targetUrl) {
          return sendJson(res, 400, { ok: false, error: 'UNKNOWN_OPEN_TARGET' });
        }
        if (/^https:\/\//.test(targetUrl)) {
          return sendJson(res, 200, { ok: true, opened: await openPage(targetUrl), url: targetUrl });
        }
        if (platform !== 'darwin' || options.simulateSystemOpen) {
          return sendJson(res, 200, { ok: true, opened: false, url: targetUrl });
        }
        const opened = await new Promise((resolve) => {
          execFile('/usr/bin/open', [targetUrl], (err) => resolve(!err));
        });
        return sendJson(res, 200, { ok: true, opened, url: targetUrl });
      }

      // What a report from Settings → Help says by itself (src/platform/problem-report.js)
      if (url.pathname === '/api/help/facts' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, facts: reportFacts({ appVersion, live: currentMode() === 'live' }) });
      }

      // Opens GitHub's new-issue page in the user's browser with the report they wrote. The page
      // sends only the text, never an address; nothing of it is kept or logged.
      if (url.pathname === '/api/help/report' && req.method === 'POST') {
        const body = await readJsonBody(req);
        let issueUrl;
        try {
          issueUrl = newIssueUrl({ title: body?.title, body: body?.body, titleOnly: body?.titleOnly }, { platform });
        } catch (err) {
          if (!(err instanceof ReportError)) throw err;
          return sendJson(res, err.status, { ok: false, error: err.message });
        }
        return sendJson(res, 200, { ok: true, opened: await openPage(issueUrl), url: issueUrl });
      }

      if (url.pathname === '/api/scan/cancel' && req.method === 'POST') {
        // A scan waiting for the user stops waiting
        clearPermissionRequest('skip');
        const result = activeService().cancelActiveScan();
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (url.pathname === '/api/graph/trace' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const trace = activeService().inspectNodeProvenance(body.nodeId);
        if (!trace) {
          return sendJson(res, 404, { ok: false, error: 'Node not found in active graph' });
        }
        const decision = activeService().explainFile(body.nodeId, { choices: cleanupChoicesOf(activeService().activeState), now: clock() });
        const artifact = (activeService().activeState.artifacts || []).find((a) => a.id === body.nodeId);
        // The file as a mark, for one that is not on the open level of the map
        return sendJson(res, 200, { ok: true, trace, decision, node: artifact ? fileNode(artifact) : null });
      }

      // First prompt of the session(s) behind a node, read from the transcript for display.
      // It is sent to the local window only and is not kept anywhere.
      if (url.pathname === '/api/node/prompt' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, ...activeService().describeNodePrompts(body.nodeId) });
      }

      // Diagnostics the user can copy to help support more applications; made on request,
      // never sent anywhere (see src/discovery/diagnostics.js)
      // Definitions of where other apps keep their session records: the shipped ones and the
      // user's own, read now, with the reason a file was left out
      // Linux homes inside WSL: listed without being read (reading one starts its distribution)
      if (url.pathname === '/api/wsl' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          available: platform === 'win32',
          max: MAX_WSL_HOMES,
          homes: settings.wslHomes.map((home, index) => ({ index, path: home, distro: wslDistroOf(home) }))
        });
      }

      // Adds a home the user typed or picked. It must be a home in a distribution's share, and
      // is read once here to see that it is a folder: that starts the distribution if it is stopped.
      if (url.pathname === '/api/wsl/add' && req.method === 'POST') {
        if (platform !== 'win32') return sendJson(res, 404, { ok: false, error: 'WSL_ONLY_ON_WINDOWS' });
        const body = await readJsonBody(req);
        let chosen = typeof body.path === 'string' ? body.path : null;
        if (!chosen && body.pick === true) {
          if (!nativePicker) return sendJson(res, 404, { ok: false, error: 'NO_SYSTEM_PICKER' });
          try {
            chosen = await pickImpl('wsl-home', { startMenuDir: '' });
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: err.message });
          }
          if (!chosen) return sendJson(res, 200, { ok: true, cancelled: true, homes: settings.wslHomes });
        }
        const home = normalizeWslHome(chosen);
        if (!home) return sendJson(res, 400, { ok: false, error: 'NOT_A_WSL_HOME' });
        if (settings.wslHomes.some((h) => h.toLowerCase() === home.toLowerCase())) {
          return sendJson(res, 200, { ok: true, homes: settings.wslHomes, added: null });
        }
        if (settings.wslHomes.length >= MAX_WSL_HOMES) return sendJson(res, 400, { ok: false, error: 'TOO_MANY_WSL_HOMES' });
        const st = options.wslStatImpl ? options.wslStatImpl(home) : fs.lstatSync(home, { throwIfNoEntry: false });
        if (!st || !st.isDirectory()) return sendJson(res, 400, { ok: false, error: 'WSL_HOME_NOT_FOUND' });
        settings.wslHomes = [...settings.wslHomes, home];
        saveSettings();
        if (services.has('live')) services.get('live').platformServices.setWslHomes(settings.wslHomes);
        return sendJson(res, 200, { ok: true, homes: settings.wslHomes, added: home });
      }

      if (url.pathname === '/api/wsl/remove' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const index = Number(body.index);
        if (!Number.isInteger(index) || index < 0 || index >= settings.wslHomes.length) {
          return sendJson(res, 400, { ok: false, error: 'UNKNOWN_WSL_HOME' });
        }
        settings.wslHomes = settings.wslHomes.filter((_, i) => i !== index);
        saveSettings();
        if (services.has('live')) services.get('live').platformServices.setWslHomes(settings.wslHomes);
        return sendJson(res, 200, { ok: true, homes: settings.wslHomes });
      }

      if (url.pathname === '/api/definitions' && req.method === 'GET') {
        const { definitions, rejected, replaced = [] } = activeService().appDefinitions();
        return sendJson(res, 200, {
          ok: true,
          folder: definitionsDir,
          definitions: definitions.map(describeDefinition),
          replaced,
          rejected
        });
      }

      // The user's definitions folder, made on first use with the format's description, shown
      // in Finder / File Explorer
      if (url.pathname === '/api/definitions/reveal' && req.method === 'POST') {
        fs.mkdirSync(definitionsDir, { recursive: true });
        const readme = path.join(definitionsDir, 'README.md');
        if (!fs.lstatSync(readme, { throwIfNoEntry: false })) {
          fs.copyFileSync(path.join(DEFINITIONS_DIR, 'README.md'), readme);
        }
        const shown = await activeService().platformServices.revealInFinder(readme, { simulate: Boolean(options.simulateSystemOpen) });
        return sendJson(res, 200, { ok: true, folder: definitionsDir, shown: shown.ok });
      }

      if (url.pathname === '/api/diagnostics' && req.method === 'POST') {
        const service = activeService();
        const body = await readJsonBody(req);
        const text = buildDiagnostics({
          all: body.all === true,
          state: service.activeState,
          homeDir: service.platformServices.homeDir,
          platform: service.platformServices.platform,
          appVersion
        });
        return sendJson(res, 200, { ok: true, text });
      }

      // A report of this scan, written to the data folder and shown in Finder / File Explorer
      if (url.pathname === '/api/report' && req.method === 'POST') {
        const state = activeService().activeState;
        if (!state?.scan) return sendJson(res, 409, { ok: false, error: 'NO_SCAN' });
        const data = reportData(state, { leftovers: projectLeftovers(state), copies: copiesJob?.scanId === state.scan.id ? copiesJob.result : null });
        const dir = path.join(defaultBaseDir, 'reports');
        fs.mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const base = `${String(data.application).replace(/[^\w.-]+/g, '-').slice(0, 40)}-${stamp}`;
        const htmlPath = path.join(dir, `${base}.html`);
        const csvPath = path.join(dir, `${base}.csv`);
        fs.writeFileSync(htmlPath, reportHtml(data, { appVersion }));
        fs.writeFileSync(csvPath, reportCsv(data));
        const shown = await activeService().platformServices.revealInFinder(htmlPath, { simulate: Boolean(options.simulateSystemOpen) });
        return sendJson(res, 200, { ok: true, htmlPath, csvPath, shown: shown.ok });
      }

      // What a cleanup would give back, against the disk's free space (numbers only)
      if (url.pathname === '/api/insights/space' && req.method === 'GET') {
        const service = activeService();
        const space = await service.spaceOutlook({ choices: cleanupChoicesOf(service.activeState), now: clock(), withDisk: currentMode() === 'live' });
        return sendJson(res, 200, { ok: true, space });
      }

      // What each AI extension of the scanned editor left, and where its sessions are kept
      // The projects this app shares with the other apps the user added (graph/peer-links.js)
      if (url.pathname === '/api/insights/shared-projects' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, shared: sharedProjects(activeService().activeState) });
      }
      if (url.pathname === '/api/insights/extensions' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, extensions: editorExtensionsNow() });
      }

      // Review-first files by folder: one decision per group (move to the Quarantine, or keep)
      if (url.pathname === '/api/review-groups' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, review: { ...reviewViewOf(activeService()), homeDir: activeService().platformServices.homeDir } });
      }
      if (url.pathname === '/api/review-groups/keep' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const service = activeService();
        const group = findReviewGroup(service, String(body.groupId || ''));
        if (!group) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_GROUP' });
        const app = appKeyOf(service.activeState);
        const keys = new Set(keptGroupsOf(service.activeState));
        if (body.keep === false) keys.delete(group.key);
        else keys.add(group.key);
        settings.keptReviewGroups = { ...(settings.keptReviewGroups || {}), [app]: [...keys].slice(0, 500) };
        const appName = service.activeState?.application?.name;
        if (appName) settings.keptReviewGroupNames = { ...(settings.keptReviewGroupNames || {}), [app]: String(appName).slice(0, 120) };
        saveSettings();
        return sendJson(res, 200, { ok: true, review: reviewViewOf(service) });
      }

      // Settings → Cleanup: the Quarantine's totals, what scheduled deletions did, and the
      // groups kept per app. A kept group is forgotten by its place in this list, never by a key
      // the window sends.
      if (url.pathname === '/api/settings/cleanup' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, cleanup: cleanupSettingsView() });
      }
      // How long files wait in the Quarantine: one of the offered waits, never less than a week
      if (url.pathname === '/api/settings/quarantine-waits' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const wanted = { ...settings.quarantineWaits };
        if (body.manualDays !== undefined) wanted.manualDays = body.manualDays;
        if (body.scheduledDays !== undefined) wanted.scheduledDays = body.scheduledDays;
        const waits = normalizeQuarantineWaits(wanted);
        if (waits.manualDays !== wanted.manualDays || waits.scheduledDays !== wanted.scheduledDays) {
          return sendJson(res, 400, { ok: false, error: 'UNKNOWN_WAIT' });
        }
        settings.quarantineWaits = waits;
        saveSettings();
        for (const service of services.values()) service.setQuarantineWaits(waits);
        refreshMenuSummary();
        return sendJson(res, 200, { ok: true, cleanup: cleanupSettingsView(), quarantine: activeService().quarantineView() });
      }
      // The Mac app keeps this setting; its window tells the backend, so the numbers are written
      // only while someone looks at them
      if (url.pathname === '/api/settings/menu-bar' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (typeof body.on !== 'boolean') return sendJson(res, 400, { ok: false, error: 'MISSING_CHOICE' });
        settings.menuBar = body.on;
        saveSettings();
        refreshMenuSummary();
        syncLive();
        if (!body.on) removeMenuSummary(defaultBaseDir);
        publishShell();
        return sendJson(res, 200, { ok: true, on: settings.menuBar, liveLeft: liveLeft() });
      }
      // How often the scanned apps are looked at while no window is open; the app that shows the
      // summary reads it there
      if (url.pathname === '/api/settings/background-check' && req.method === 'POST') {
        const { everyMinutes } = await readJsonBody(req);
        if (!CHECK_EVERY_CHOICES.includes(everyMinutes)) return sendJson(res, 400, { ok: false, error: 'UNKNOWN_CHOICE' });
        settings.checkEveryMinutes = everyMinutes;
        saveSettings();
        refreshMenuSummary();
        return sendJson(res, 200, { ok: true, everyMinutes });
      }
      if (url.pathname === '/api/settings/live' && req.method === 'POST') {
        const { on } = await readJsonBody(req);
        if (typeof on !== 'boolean') return sendJson(res, 400, { ok: false, error: 'MISSING_CHOICE' });
        settings.live = on;
        saveSettings();
        syncLive();
        refreshMenuSummary();
        // Those it cannot watch, for Settings
        return sendJson(res, 200, { ok: true, on, left: liveLeft() });
      }
      // What the menus outside the window offer: the window asks after anything that changes it,
      // and says what only it knows (a scan it shows)
      if (url.pathname === '/api/shell' && req.method === 'POST') {
        const body = await readJsonBody(req);
        publishShell({ scanning: body.scanning });
        const quarantine = activeService().sqliteStore.quarantineOverview({ limit: 0 });
        return sendJson(res, 200, {
          ok: true,
          recent: recentApps(),
          update: newerVersion(),
          quarantineBytes: currentMode() === 'live' ? quarantine.heldBytes || 0 : 0,
          menuBar: settings.menuBar,
          lastAction: shell.lastAction
        });
      }
      // Where the app chosen in one of those menus is now; null when it cannot be found any more
      if (url.pathname === '/api/shell/app' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, app: scannedAppNamed(body.name, typeof body.bundleId === 'string' ? body.bundleId : null, Number.isInteger(body.twin) ? body.twin : null) });
      }
      if (url.pathname === '/api/shell/actions' && req.method === 'GET') {
        if (!shell.enabled) return sendJson(res, 404, { ok: false, error: 'NO_SHELL' });
        return shell.connect(res);
      }
      if (url.pathname === '/api/settings/kept-groups/forget' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const apps = keptGroupApps();
        const entry = apps[Number(body.app)];
        if (!Number.isInteger(Number(body.app)) || !entry) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_APP' });
        const keys = [...entry.keys];
        if (body.group === undefined || body.group === null) keys.length = 0;
        else {
          const at = Number(body.group);
          if (!Number.isInteger(at) || at < 0 || at >= keys.length) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_GROUP' });
          keys.splice(at, 1);
        }
        const kept = { ...(settings.keptReviewGroups || {}) };
        const names = { ...(settings.keptReviewGroupNames || {}) };
        if (keys.length) kept[entry.app] = keys;
        else {
          delete kept[entry.app];
          delete names[entry.app];
        }
        settings.keptReviewGroups = kept;
        settings.keptReviewGroupNames = names;
        saveSettings();
        return sendJson(res, 200, { ok: true, cleanup: cleanupSettingsView() });
      }

      if (url.pathname === '/api/insights/shared-caches' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, shared: sharedCachesByService.get(activeService()) || null });
      }
      if (url.pathname === '/api/insights/shared-caches' && req.method === 'POST') {
        const service = activeService();
        const measured = await measureSharedCaches(service.platformServices);
        const shared = { measuredAt: new Date(clock()).toISOString(), caches: measured.caches };
        sharedCachesByService.set(service, shared);
        return sendJson(res, 200, { ok: true, shared });
      }

      if (url.pathname === '/api/insights/copies' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, copies: copiesStatus() });
      }
      if (url.pathname === '/api/insights/copies/start' && req.method === 'POST') {
        return sendJson(res, 200, { ok: true, copies: startCopies() });
      }
      if (url.pathname === '/api/insights/copies/cancel' && req.method === 'POST') {
        if (copiesJob?.status === 'running') copiesJob.controller.abort();
        return sendJson(res, 200, { ok: true });
      }

      // Wrapped: how the work in the scanned sessions went. Prompts are read from the
      // transcripts now and sent to this window only (AGENTS.md rule 6); a newer request
      // stops an older one that is still reading
      if (url.pathname === '/api/wrapped' && req.method === 'GET') {
        const service = activeService();
        if (!service.activeState?.scan) return sendJson(res, 409, { ok: false, error: 'NO_SCAN' });
        const days = Number(url.searchParams.get('days'));
        // A week or month picked on the timeline: its first and last millisecond
        const rangeFrom = Number(url.searchParams.get('from'));
        const rangeTo = Number(url.searchParams.get('to'));
        const range =
          url.searchParams.has('from') && url.searchParams.has('to') && Number.isSafeInteger(rangeFrom) && Number.isSafeInteger(rangeTo) && rangeFrom >= 0 && rangeFrom < rangeTo
            ? { from: rangeFrom, to: rangeTo }
            : null;
        const projectId = url.searchParams.get('project') || null;
        // A project folder named only by the prompt history has a key made from its path
        const historyKey = projectId && HISTORY_PROJECT_KEY.test(projectId) ? projectId : null;
        const project = projectId && !historyKey ? (service.activeState.workspaces || []).find((w) => w.id === projectId) : null;
        if (projectId && !project && !historyKey) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_PROJECT' });
        // One AI extension of a scanned editor
        const extensionKey = url.searchParams.get('extension') || null;
        if (extensionKey && !extensionsWithSessions(service.activeState.sessions).some((e) => e.key === extensionKey)) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_EXTENSION' });
        if (wrappedAbort) wrappedAbort.abort();
        const abort = (wrappedAbort = new AbortController());
        try {
          const wrapped = await service.wrappedView({
            from: range ? range.from : WRAPPED_DAY_CHOICES.includes(days) ? Date.now() - days * 86400000 : null,
            to: range ? range.to : null,
            projectPath: project ? project.canonicalPath : null,
            projectKey: historyKey,
            extensionKey,
            signal: abort.signal
          });
          const view = wrappedForWindow(wrapped);
          // The editor's other AI extensions: their sessions are in a folder of their own, which
          // the user has not added to this scan, or are not in a record Atlas can read
          const inEditor = extensionKey || !hasAiExtensions(service.activeState) ? null : editorExtensionsNow();
          if (inEditor && view.extensions) {
            const shown = new Set(view.extensions.choices.map((e) => e.key));
            view.extensions.elsewhere = inEditor.extensions.filter((e) => e.elsewhere && !e.elsewhere.included).map((e) => ({ key: e.key, name: e.name, folder: e.elsewhere.folder, here: shown.has(e.key) }));
            view.extensions.unreadable = inEditor.extensions.filter((e) => !e.elsewhere && !shown.has(e.key)).map((e) => e.name);
          }
          return sendJson(res, 200, { ok: true, wrapped: { ...view, card: shareCard(service.activeState, { sample: currentMode() === 'demo' }), days: !range && WRAPPED_DAY_CHOICES.includes(days) ? days : null, range, projectId: project ? project.id : historyKey } });
        } catch (err) {
          if (String(err && err.message) === 'WRAPPED_CANCELLED') return sendJson(res, 409, { ok: false, error: 'WRAPPED_CANCELLED' });
          throw err;
        } finally {
          if (wrappedAbort === abort) wrappedAbort = null;
        }
      }

      // The picture to share, as the window drew it: written to the data folder and shown there.
      // Only a PNG of its size is taken, under a name made here; it is sent nowhere
      if (url.pathname === '/api/share-card' && req.method === 'POST') {
        const card = shareCard(activeService().activeState);
        if (card.reason) return sendJson(res, 409, { ok: false, error: card.reason });
        const png = cardPng((await readJsonBody(req)).png);
        if (!png) return sendJson(res, 400, { ok: false, error: 'NOT_A_CARD' });
        const dir = path.join(defaultBaseDir, 'pictures');
        fs.mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const file = path.join(dir, `Artifact-Atlas-${String(card.app).replace(/[^\w.-]+/g, '-').slice(0, 40)}-${stamp}.png`);
        fs.writeFileSync(file, png);
        const shown = await activeService().platformServices.revealInFinder(file, { simulate: Boolean(options.simulateSystemOpen) });
        return sendJson(res, 200, { ok: true, path: file, shown: shown.ok });
      }

      // One change of the network the window shows, read from its record because the user opened it
      if (url.pathname === '/api/prompt-network/change' && req.method === 'POST') {
        const service = activeService();
        const body = await readJsonBody(req);
        try {
          const change = await service.promptChange({
            sessionId: body.sessionId,
            turn: body.turn,
            file: body.file,
            peerPrompts: currentMode() === 'demo' ? PEER_APPS.map((p) => p.key) : settings[peerChoice(activeService().activeState?.application)].prompts
          });
          return sendJson(res, 200, { ok: true, change });
        } catch (err) {
          const code = String(err && err.message);
          if (code === 'NETWORK_NOT_OPEN') return sendJson(res, 409, { ok: false, error: code });
          if (code === 'UNKNOWN_CHANGE') return sendJson(res, 404, { ok: false, error: code });
          throw err;
        }
      }

      // What the AI wrote and thought for the one prompt the user opened, read from its record now
      if (url.pathname === '/api/prompt-network/reasoning' && req.method === 'POST') {
        const body = await readJsonBody(req);
        try {
          const reasoning = await activeService().promptReasoning({
            sessionId: body.sessionId,
            turn: body.turn,
            peerPrompts: currentMode() === 'demo' ? PEER_APPS.map((p) => p.key) : settings[peerChoice(activeService().activeState?.application)].prompts
          });
          return sendJson(res, 200, { ok: true, reasoning });
        } catch (err) {
          const code = String(err && err.message);
          if (code === 'NETWORK_NOT_OPEN') return sendJson(res, 409, { ok: false, error: code });
          if (code === 'UNKNOWN_PROMPT') return sendJson(res, 404, { ok: false, error: code });
          throw err;
        }
      }

      // The network of prompts and files, under Wrapped's rules: read now, for this window only
      if (url.pathname === '/api/prompt-network' && req.method === 'GET') {
        const service = activeService();
        if (!service.activeState?.scan) return sendJson(res, 409, { ok: false, error: 'NO_SCAN' });
        const days = Number(url.searchParams.get('days'));
        const asked = url.searchParams.get('project');
        const known = asked && ((service.activeState.workspaces || []).some((w) => w.id === asked) || HISTORY_PROJECT_KEY.test(asked));
        if (asked && asked !== 'all' && !known) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_PROJECT' });
        if (networkAbort) networkAbort.abort();
        const abort = (networkAbort = new AbortController());
        try {
          const network = await service.promptNetwork({
            // A file of the scan whose story is asked for, by its id: its project is shown
            artifactId: url.searchParams.get('file'),
            from: WRAPPED_DAY_CHOICES.includes(days) ? Date.now() - days * 86400000 : null,
            projectKey: asked === 'all' ? null : asked || 'latest',
            // Another app's prompts only when the user allowed them; the sample's are made up
            peerPrompts: currentMode() === 'demo' ? PEER_APPS.map((p) => p.key) : settings[peerChoice(activeService().activeState?.application)].prompts,
            signal: abort.signal
          });
          return sendJson(res, 200, { ok: true, network: { ...network, peers: currentMode() === 'demo' ? [] : peerAppsNow(service.activeState), days: WRAPPED_DAY_CHOICES.includes(days) ? days : null, dayChoices: WRAPPED_DAY_CHOICES } });
        } catch (err) {
          if (String(err && err.message) === 'WRAPPED_CANCELLED') return sendJson(res, 409, { ok: false, error: 'WRAPPED_CANCELLED' });
          throw err;
        } finally {
          if (networkAbort === abort) networkAbort = null;
        }
      }

      if (url.pathname === '/api/project-leftovers' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, leftovers: projectLeftovers(activeService().activeState) });
      }

      if (url.pathname === '/api/finder/reveal' && req.method === 'POST') {
        const body = await readJsonBody(req);
        // A selection is revealed by what the summary chose for it (a file or a folder)
        // Only places the server listed can be shown; a path sent by the window is never opened
        let target = null;
        let reveal = null;
        if (Array.isArray(body.artifactIds)) {
          reveal = summarizeSelection(activeService().activeState, body.artifactIds, { withReveal: true }).reveal;
          if (!reveal) return sendJson(res, 404, { ok: false, error: 'NOTHING_SELECTED' });
          // A region is chosen by its place in the list the server worked out, not by a path
          const index = Number.isInteger(body.region) ? body.region : 0;
          if (!reveal.regions[index]) return sendJson(res, 400, { ok: false, error: 'UNKNOWN_REGION' });
          target = reveal.regions[index].path;
          // With several regions and none chosen, only the list is sent back to choose from
          if (reveal.regionCount > 1 && !Number.isInteger(body.region)) {
            return sendJson(res, 200, { ok: true, chooseRegion: true, reveal });
          }
        } else if (typeof body.targetId === 'string') {
          target = revealPathForId(activeService().activeState, body.targetId);
          if (!target) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_TARGET' });
        } else {
          return sendJson(res, 400, { ok: false, error: 'NOTHING_TO_SHOW' });
        }
        const result = await activeService().platformServices.revealInFinder(target, { simulate: Boolean(options.simulateSystemOpen) });
        return sendJson(res, result.ok ? 200 : 404, { ...result, reveal });
      }

      if (url.pathname === '/api/selection/resolve' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const artifactIds = resolveSelection(activeService().activeState, body);
        if (artifactIds === null) {
          return sendJson(res, 400, { ok: false, error: 'UNKNOWN_SELECTION_KIND' });
        }
        return sendJson(res, 200, {
          ok: true,
          artifactIds,
          summary: summarizeSelection(activeService().activeState, artifactIds)
        });
      }

      // What one row of the Sizes view consists of
      if (url.pathname === '/api/sizes/row' && req.method === 'POST') {
        const { groupBy, cellId } = await readJsonBody(req);
        const state = activeService().activeState;
        const ids = resolveSelection(state, { kind: 'cell', groupBy, cellId });
        if (!ids?.length) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_ROW' });
        return sendJson(res, 200, { ok: true, ...describeFiles(state, ids) });
      }

      // Search over every listed file of the scan, not only the marks of the open level
      if (url.pathname === '/api/search' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const state = activeService().activeState;
        const { total, bytes, results, ids } = searchFiles(state, {
          query: body.query,
          risk: body.risk,
          origin: body.origin
        });
        // Which marks of the open level hold the matches
        const matches = typeof body.levelId === 'string' ? levelMatches(state, buildMapLevel(state, body.levelId), ids) : null;
        return sendJson(res, 200, { ok: true, total, bytes, results, matches });
      }

      if (url.pathname === '/api/map/level' && req.method === 'POST') {
        const body = await readJsonBody(req);
        // Session marks carry their first prompt, read now for this response only
        const level = activeService().decorateLevelWithPrompts(
          buildMapLevel(activeService().activeState, body.levelId || 'root')
        );
        if (!level) {
          return sendJson(res, 404, { ok: false, error: 'UNKNOWN_MAP_LEVEL' });
        }
        // Opened while searching or filtering: which of its marks hold the matches
        if (body.filter) {
          const state = activeService().activeState;
          level.matches = levelMatches(state, level, searchFiles(state, { query: body.filter.query, risk: body.filter.risk, origin: body.filter.origin }).ids);
        }
        return sendJson(res, 200, { ok: true, level });
      }

      if (url.pathname === '/api/selection/summary' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          ok: true,
          summary: summarizeSelection(activeService().activeState, body.artifactIds)
        });
      }

      if (url.pathname === '/api/cleanup/review' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const review = activeService().prepareCleanupReview(
          body.artifactIds || [],
          Boolean(body.allowHighRiskSingleOverride)
        );
        return sendJson(res, 200, { ok: true, review: reviewForClient(review) });
      }

      if (url.pathname === '/api/cleanup/quarantine' && req.method === 'POST') {
        const body = await readJsonBody(req);
        moveJob = { kind: 'quarantine', done: 0, total: Array.isArray(body.artifactIds) ? body.artifactIds.length : 0 };
        lastMoveResult = null;
        const service = activeService();
        moveStop = new AbortController();
        const run = service
          .executeQuarantineAsync(
            {
              artifactIds: body.artifactIds || [],
              confirmationToken: body.confirmationToken,
              allowHighRiskSingleOverride: Boolean(body.allowHighRiskSingleOverride)
            },
            { onProgress: (p) => (moveJob = { kind: 'quarantine', ...p }), signal: moveStop.signal }
          )
          .then((result) => ({ ok: true, ...result, updatedGraph: undefined, activeState: stateForClient(service.activeState) }))
          .catch((err) => ({ ok: false, error: err.message }))
          .finally(() => {
            moveJob = null;
            moveStop = null;
            refreshMenuSummary();
          });
        moveRun = run;
        // The window asks for the result when the move is done, so a long move never runs into
        // a request time limit; without `background` the answer waits for the move
        if (body.background) {
          run.then((outcome) => (lastMoveResult = outcome));
          return sendJson(res, 202, { ok: true, started: true, progress: moveJob });
        }
        const outcome = await run;
        return sendJson(res, outcome.ok ? 200 : 500, outcome);
      }
      if (url.pathname === '/api/cleanup/quarantine/progress' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, progress: moveJob, finished: !moveJob && Boolean(lastMoveResult) });
      }
      if (url.pathname === '/api/cleanup/quarantine/result' && req.method === 'GET') {
        if (moveJob) return sendJson(res, 409, { ok: false, error: 'BUSY_MOVING: The move has not finished yet.' });
        const outcome = lastMoveResult;
        lastMoveResult = null;
        if (!outcome) return sendJson(res, 404, { ok: false, error: 'NO_MOVE_RESULT' });
        return sendJson(res, outcome.ok ? 200 : 409, outcome);
      }

      // The unused-files cleanup: the list of safe files unused for N days, then the confirmed
      // move, with their deletion date
      if (url.pathname === '/api/cleanup/unused/prepare' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          ok: true,
          cleanup: activeService().prepareUnusedCleanup({ minDays: body.minDays, now: clock(), preview: Boolean(body.preview), choices: cleanupChoicesOf(activeService().activeState) })
        });
      }
      // Suggested cleanups: folders of the app's own files left untouched, cleared in one step
      if (url.pathname === '/api/cleanup/suggestions' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, suggestions: activeService().cleanupSuggestions({ minDays: body.minDays, now: clock(), choices: cleanupChoicesOf(activeService().activeState) }) });
      }
      // A folder left out because files were put back from it, or it was kept: suggest it again.
      // Found by its id among the folders left out now, never by a path the window sends.
      if (url.pathname === '/api/cleanup/suggest-again' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const service = activeService();
        const state = service.activeState;
        const choices = cleanupChoicesOf(state);
        const history = service.cleanupHistory(choices);
        const folder = groupLeftOut((state.artifacts || []).filter((a) => !a.quarantined), history).find((g) => g.id === body.id);
        if (!folder) return sendJson(res, 404, { ok: false, error: 'UNKNOWN_FOLDER' });
        const app = appKeyOf(state);
        if (choices.kept.has(folder.key)) {
          settings.keptReviewGroups = { ...(settings.keptReviewGroups || {}), [app]: [...choices.kept].filter((k) => k !== folder.key) };
        }
        if (folder.putBackAt) {
          const at = new Date(Math.max(clock(), Date.parse(folder.putBackAt))).toISOString();
          settings.suggestAgain = { ...(settings.suggestAgain || {}), [app]: Object.fromEntries([...Object.entries(choices.suggestAgain).filter(([k]) => k !== folder.key), [folder.key, at]].slice(-500)) };
        }
        saveSettings();
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === '/api/cleanup/suggested/prepare' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const groupIds = Array.isArray(body.groupIds) ? body.groupIds.filter((id) => typeof id === 'string').slice(0, 100) : [];
        return sendJson(res, 200, {
          ok: true,
          cleanup: activeService().prepareSuggestedCleanup({ groupIds, minDays: body.minDays, now: clock(), choices: cleanupChoicesOf(activeService().activeState) })
        });
      }
      if (url.pathname === '/api/cleanup/unused' && req.method === 'POST') {
        const body = await readJsonBody(req);
        try {
          moveJob = { kind: 'scheduled', done: 0, total: 0 };
          moveStop = new AbortController();
          moveRun = activeService().executeUnusedCleanup({ token: body.token, now: clock(), onProgress: (p) => (moveJob = { kind: 'scheduled', ...p }), signal: moveStop.signal });
          const result = await moveRun;
          return sendJson(res, 200, { ok: true, ...result, activeState: stateForClient(activeService().activeState) });
        } catch (err) {
          return sendJson(res, 409, { ok: false, error: err.message });
        } finally {
          moveJob = null;
          moveStop = null;
          moveRun = null;
          refreshMenuSummary();
        }
      }
      if (url.pathname === '/api/cleanup/unused/progress' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, progress: moveJob });
      }
      if (url.pathname === '/api/quarantine/restore-batch' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = activeService().restoreQuarantineBatch({ batchId: String(body.batchId || '') });
        refreshMenuSummary();
        return sendJson(res, 200, { ok: true, ...result, activeState: stateForClient(activeService().activeState) });
      }
      if (url.pathname === '/api/quarantine/run-scheduled' && req.method === 'POST' && options.allowManualScheduledRun) {
        return sendJson(res, 200, { ok: true, result: await runScheduledDeletions() });
      }

      // Emptying the Quarantine: first the list of what has waited long enough, then the
      // confirmed deletion of exactly that list
      if (url.pathname === '/api/quarantine/purge/prepare' && req.method === 'POST') {
        return sendJson(res, 200, { ok: true, purge: activeService().preparePurge() });
      }
      if (url.pathname === '/api/quarantine/purge' && req.method === 'POST') {
        const body = await readJsonBody(req);
        try {
          moveJob = { kind: 'purge', done: 0, total: 0 };
          const result = await activeService().purgeQuarantine({ token: body.token });
          return sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          return sendJson(res, 409, { ok: false, error: err.message });
        } finally {
          moveJob = null;
          refreshMenuSummary();
        }
      }

      if (url.pathname === '/api/cleanup/restore' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = activeService().restoreQuarantineEntry({
          entryId: body.entryId,
          conflictStrategy: body.conflictStrategy || RestoreConflictStrategy.FAIL_IF_EXISTS
        });
        refreshMenuSummary();
        return sendJson(res, 200, {
          ok: true,
          ...result,
          updatedGraph: undefined,
          activeState: stateForClient(activeService().activeState)
        });
      }

      if (url.pathname === '/api/demo/reset' && req.method === 'POST') {
        if (currentMode() !== 'demo') {
          return sendJson(res, 409, { ok: false, error: 'DEMO_RESET_ONLY_IN_SAMPLE_DATA_MODE' });
        }
        fs.rmSync(sandboxRoot, { recursive: true, force: true });
        createDeterministicDemoEnvironment(sandboxRoot);
        activeService().activeState.application = null;
        activeService().activeState.graph = null;
        activeService().activeState.artifacts = [];
        return sendJson(res, 200, {
          ok: true,
          availableBundles: discoverAvailableBundles()
        });
      }

      // Serve static files from src/ui/public
      const relPath = url.pathname === '/' ? '/index.html' : url.pathname;
      const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
      const filePath = path.join(PUBLIC_DIR, safePath);
      // Found by the file it is, however the address spells it (a Mac's disk ignores case)
      const isPage = path.resolve(filePath).toLowerCase() === path.join(PUBLIC_DIR, 'index.html').toLowerCase();
      if (isPage) {
        // The address the app opens its window with, or the cookie when that window loads again
        const opened = [url.searchParams.get('token'), parseCookies(req.headers.cookie).atlas_token];
        if (!opened.some(isValidToken)) {
          res.writeHead(401, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
          });
          res.end(LOCKED_PAGE);
          return;
        }
      }

      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        const headers = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        };

        // Inject session token cookie and meta tag into index.html (opened with the token, above)
        if (isPage) {
          headers['Referrer-Policy'] = 'no-referrer';
          headers['Set-Cookie'] = `atlas_token=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`;
          const rawHtml = fs.readFileSync(filePath, 'utf8');
          let injectedHtml = rawHtml.replace(
            '</head>',
            `  <meta name="atlas-api-token" content="${sessionToken}" />\n</head>`
          );
          if (justUpdated && PLAIN_VERSION.test(justUpdated.version)) {
            // Marked in the page itself, so the app does not show for a moment before the files
            injectedHtml = injectedHtml.replace(
              '<html lang="en">',
              `<html lang="en" class="is-opening" data-updated-to="${justUpdated.version}" data-updated-from="${justUpdated.from || ''}">`
            );
          }
          justUpdated = null;
          res.writeHead(200, headers);
          res.end(injectedHtml);
          return;
        }

        res.writeHead(200, headers);
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, {
        ok: false,
        error: err.message || 'Unexpected error',
        // The app's own mistake rather than a refusal: the window offers to report it
        ...(err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError ? { unexpected: true } : {})
      });
    }
  });
  // The window polls while a long move or scan runs, and the end of a move (saving records,
  // rebuilding the map) can keep the server busy for seconds. With Node's 5-second default the
  // server could close an idle connection just as the window reuses it, which the window sees
  // as a reset. This server only listens on loopback, so idle connections are kept longer.
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;

  const shutdown = async () => {
    clearTimeout(scheduledDeletionTimer);
    clearInterval(scheduledDeletionInterval);
    clearTimeout(menuSummaryTimer);
    clearTimeout(liveTimer);
    stopFollowing();
    stopLive();
    // A move in progress stops after the file in hand and saves its records before the
    // databases close; the files not reached stay where they were
    clearPermissionRequest('skip');
    if (moveStop) moveStop.abort();
    if (moveRun) await moveRun.catch(() => {});
    return new Promise((resolve) => {
      for (const svc of services.values()) {
        try {
          svc.cancelActiveScan();
        } catch {
          // Ignore
        }
      }
      server.close(() => {
        for (const svc of services.values()) {
          try {
            svc.sqliteStore.close();
          } catch {
            // Ignore
          }
        }
        resolve();
      });
      // The window's open connections (a request in flight, a kept-alive socket) must not hold
      // the app open while it quits
      server.closeAllConnections?.();
    });
  };

  return {
    server,
    get service() {
      return activeService();
    },
    demoEnv,
    checkScannedApps,
    /** For the `live` command: null when the user does not want it, or the home folder is not to be read. */
    startLive: () => (wantsLive() ? startLive() : null),
    sessionToken,
    shutdown,
    shell,
    publishShell,
    runScheduledDeletions
  };
}
