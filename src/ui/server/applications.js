import path from 'node:path';
import fs from 'node:fs';
import { aiExtensionsIn } from '../../discovery/editor-extensions.js';
import { findKnownAppProfile, findStorePackageProfile, listKnownApplicationsWithData, profileDisplayName, profileLocations } from '../../discovery/app-footprint.js';
import { definitionsForApplication } from '../../adapters/app-definitions.js';
import { listStartMenuApplications, listStoreApplications } from '../../discovery/windows-apps.js';
import { KNOWN_APP_PREFIX, parseMacOSBinaryPlist, parseMacOSPlistXml } from '../../discovery/application-discovery.js';
import { MAX_RECENT_APPS, nameOf } from '../shell-bridge.js';
import { readWindowsAppIconPng } from '../../discovery/windows-icon.js';
import { readAppIconPng } from '../../discovery/app-icon.js';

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

/** The sample's apps: which of them, and what the list says of it. */
const SAMPLE_APPS = [
  ['claude', 'Anthropic AI coding assistant & desktop client (Multi-session JSONL provenance)'],
  ['cursor', 'AI-first code editor (workspaceStorage & Composer operation ledger)'],
  ['codex', 'OpenAI terminal coding agent (Rollout JSONL patch & shell ledger)'],
  ['unsupported', 'Third-party macOS app without AI session transcripts (Generic adapter fallback)']
];
const LISTED_FOR_MS = 15000;
const MAX_CACHED_ICONS = 600;

/** The applications the window and the menus can offer, and their icons. */
export function createApplications(atlas) {
  const { activeService, demoEnv, platform, options, liveHomeDir, currentMode } = atlas;
  // Whether a path names one of the sample apps: the same bundle on disk, by its real path
  const isSampleBundle = (requested) => {
    const ps = activeService().platformServices;
    const real = ps.resolveRealPathSafe(String(requested));
    return demoBundles().some((b) => ps.resolveRealPathSafe(b.bundlePath) === real);
  };

  const demoBundles = () => SAMPLE_APPS.map(([key, description]) => ({ ...demoEnv().appBundles[key], description, isDemoFixture: true }));

  const editorAiExtensions = (profile) => {
    const ps = activeService().platformServices;
    return aiExtensionsIn(profileLocations(profile, ps.isWindowsLayout).map((rel) => path.join(ps.homeDir, rel))).map((e) => e.name);
  };

  // Whether its prompts can be read: by its own adapter, or by a definition of files that can be
  const readsPrompts = (app, profile, definitions) =>
    ['claude', 'codex', 'cursor'].includes(profile?.id) || definitionsForApplication(app, definitions).some((d) => d.records.some((r) => r.container !== 'opaque'));

  /** One row of the list. `dataOnly`: not an installed app, only a data folder of a known one. */
  const describeBundle = ({ name, bundlePath, description, bundleId = null, dataOnly = null, profile = findKnownAppProfile({ name, bundleId }) }, definitions) => {
    // VS Code is an AI app by the extensions it holds (folder names only)
    const extensions = profile?.editor ? editorAiExtensions(profile) : [];
    return {
      name,
      bundleId,
      bundlePath,
      version: 'Installed',
      description,
      isDemoFixture: false,
      isKnownAIApp: Boolean(profile && (profile.ai || extensions.length > 0)),
      aiExtensions: extensions,
      profileId: profile ? profile.id : null,
      readsPrompts: readsPrompts({ name, bundleId }, profile, definitions),
      dataOnly: Boolean(dataOnly),
      // Shown as evidence
      evidencePath: dataOnly ? dataOnly.location : null
    };
  };

  const startMenuApps = () => {
    const programs = ['Microsoft', 'Windows', 'Start Menu', 'Programs'];
    const dirs = options.applicationDirs || [path.join(liveHomeDir, 'AppData', 'Roaming', ...programs), path.join(process.env.ProgramData || 'C:\\ProgramData', ...programs)];
    return listStartMenuApplications(dirs).map((app) => ({ name: app.name, bundlePath: app.shortcutPath, description: 'Start Menu' }));
  };

  // Store apps have no shortcut file; a known one is found by its data folder's name
  const storeApps = () => {
    const packagesDir = options.storePackagesDir || path.join(liveHomeDir, 'AppData', 'Local', 'Packages');
    return listStoreApplications(packagesDir)
      .map((pkg) => findStorePackageProfile(pkg.packageName))
      .filter(Boolean)
      .map((profile) => ({ name: profileDisplayName(profile), bundlePath: `${KNOWN_APP_PREFIX}${profile.id}`, description: 'Microsoft Store', profile }));
  };

  const applicationsIn = (appDir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(appDir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isDirectory() && entry.name.endsWith('.app'))
      .map((entry) => {
        const name = entry.name.replace(/\.app$/, '');
        const bundlePath = path.join(appDir, entry.name);
        // Known AI apps are told apart by their bundle identifier; others by name only
        const bundleId = findKnownAppProfile({ name }) ? readBundleIdentifier(bundlePath) : null;
        return { name, bundlePath, description: `Installed in ${appDir}`, bundleId };
      });
  };

  const appsWithData = () =>
    listKnownApplicationsWithData({ platformServices: activeService().platformServices }).map((known) => ({
      name: known.name,
      bundlePath: `${KNOWN_APP_PREFIX}${known.profileId}`,
      description: 'Not installed; data found',
      dataOnly: known
    }));

  // Installed applications, listed by name only (nothing is opened or run). On macOS these
  // are the .app bundles in the Applications folders; on Windows, the Start Menu shortcuts.
  // Known applications that left data but have nothing to list (command-line tools) follow.
  const installedBundles = () => {
    const { definitions } = activeService().appDefinitions();
    const bundles = new Map();
    const add = (app) => {
      if (!bundles.has(app.bundlePath)) bundles.set(app.bundlePath, describeBundle(app, definitions));
    };
    // Apps named by their profile, unless one of that profile is listed already
    const addUnlisted = (apps) => {
      const listed = new Set([...bundles.values()].map((b) => b.profileId && `${KNOWN_APP_PREFIX}${b.profileId}`));
      apps.filter((app) => !listed.has(app.bundlePath)).forEach(add);
    };
    if (platform === 'win32') {
      startMenuApps().forEach(add);
      addUnlisted(storeApps());
    } else {
      const appDirs = options.applicationDirs || ['/Applications', '/Applications/Utilities', path.join(liveHomeDir, 'Applications')];
      appDirs.flatMap(applicationsIn).forEach(add);
    }
    addUnlisted(appsWithData());
    return [...bundles.values()].sort((a, b) => Number(b.isKnownAIApp) - Number(a.isKnownAIApp) || a.name.localeCompare(b.name));
  };

  // The icons of a list are asked for right after it, so what was listed is kept for a while
  let listed = { at: 0, mode: null, paths: new Set() };
  const discoverAvailableBundles = () => {
    const mode = currentMode();
    const bundles = mode === 'live' ? installedBundles() : demoBundles();
    listed = { at: Date.now(), mode, paths: new Set(bundles.map((b) => b.bundlePath)) };
    return bundles;
  };

  // The apps scanned before that can be scanned again, newest first; never the samples. Where one
  // is now: in the list, else where it was chosen from (an app outside the Applications folders,
  // or data the list shows under an app installed since), else in the list under the bundle
  // identifier of an app that was moved.
  const scannedApps = () => {
    if (currentMode() !== 'live') return [];
    const service = activeService();
    const scanned = service.sqliteStore.listScannedApplications();
    if (!scanned.length) return [];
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
    return scanned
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

  // Application icons are requested once per row of the app list; reading them is cached
  const iconCache = new Map();
  const cachedAppIcon = (bundlePath) => {
    if (!iconCache.has(bundlePath)) {
      if (iconCache.size > MAX_CACHED_ICONS) iconCache.clear();
      iconCache.set(bundlePath, platform === 'win32' ? readWindowsAppIconPng(bundlePath) : readAppIconPng(bundlePath));
    }
    return iconCache.get(bundlePath);
  };
  const listedBundlePaths = () => {
    if (listed.mode !== currentMode() || Date.now() - listed.at > LISTED_FOR_MS) discoverAvailableBundles();
    return listed.paths;
  };

  return { isSampleBundle, discoverAvailableBundles, scannedApps, recentApps, scannedAppNamed, cachedAppIcon, listedBundlePaths };
}
