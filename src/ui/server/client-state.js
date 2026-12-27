import { hasAiExtensions, summarizeEditorExtensions } from '../../graph/editor-extensions.js';
import { currentTotals } from '../../graph/scan-totals.js';
import { extensionHomesFor } from '../../discovery/extension-homes.js';
import { PEER_APPS, isEditorApplication, peerAppsFor } from '../../discovery/peer-apps.js';
import { AI_EXTENSIONS } from '../../discovery/editor-extensions.js';
import { readExtensionIconPng } from '../../discovery/extension-icon.js';
import { describePermissions } from '../../platform/permissions.js';
import { findKnownAppProfile } from '../../discovery/app-footprint.js';
import { TREEMAP_GROUPINGS } from './selections.js';

// The review dialog lists at most this many files; totals always cover the whole selection.
const REVIEW_LIST_LIMIT = 200;

/** The review as the dialog shows it. */
export const reviewForClient = (review) => ({
  ...review,
  eligibleItems: (review.eligibleItems || []).slice(0, REVIEW_LIST_LIMIT),
  blockedItems: (review.blockedItems || []).slice(0, REVIEW_LIST_LIMIT),
  listLimit: REVIEW_LIST_LIMIT
});

/** The scan without its long lists: counts are enough for the window. */
function scanForClient(scan) {
  if (!scan) return scan;
  const { scannedLocations, skippedSymlinks, skippedBulkDirectories, bulkFolders, permissionLimitations } = scan;
  return {
    ...scan,
    scannedLocations: undefined,
    scannedLocationsCount: (scannedLocations || []).length,
    skippedSymlinks: (skippedSymlinks || []).slice(0, 50),
    skippedBulkDirectories: (skippedBulkDirectories || []).slice(0, 50),
    skippedBulkDirectoryCount: (skippedBulkDirectories || []).length,
    // The map lists measured folders by project; the panel needs totals only
    bulkFolders: undefined,
    bulkFolderCount: (bulkFolders || []).length,
    permissionLimitations: (permissionLimitations || []).slice(0, 200)
  };
}

/** The totals of the scan without the file ids of each Sizes row; those stay here (see selections.js). */
function graphForClient(graph) {
  if (!graph) return graph;
  const treemap = { ...graph.treemap };
  for (const key of TREEMAP_GROUPINGS) {
    if (Array.isArray(treemap[key])) treemap[key] = treemap[key].map(({ artifactIds, ...cell }) => cell);
  }
  return { ...graph, treemap };
}

/** What the window is told about the scan, the permissions and what a scan could read besides. */
export function createClientState(atlas) {
  const { activeService, settings, currentMode, explicitHomeDir, platform, liveHomeDir, appBundlePath, isWindowsUpdate } = atlas;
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

  /** Which of the two answers counts for the scanned app: a coding app's scans, or an editor's. */
  const peerChoice = (application) => (isEditorApplication(application) ? 'editorPeerApps' : 'peerApps');
  /** The other apps whose prompts the Network view may show; the sample's are all made up. */
  const peerPromptsAllowed = () => (currentMode() === 'demo' ? PEER_APPS.map((p) => p.key) : settings[peerChoice(activeService().activeState?.application)].prompts);
  /**
   * The other coding apps with session records here, whether this scan read them, and whether the
   * user said not now. Nothing is offered in the sample.
   */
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

  const stateForClient = (state) => {
    if (!state) return state;
    const { application } = state;
    return {
      application,
      workspaces: state.workspaces,
      scan: scanForClient(state.scan),
      // What is still in place, for the header and the summary; `scan` stays what the scan found
      totals: state.scan ? currentTotals(state) : null,
      graph: graphForClient(state.graph),
      isDemoEnvironment: state.isDemoEnvironment,
      promptCosts: state.promptCosts || null,
      growth: state.growth || null,
      // Whether the map can be split by AI extension, and whether it opens that way (VS Code)
      aiExtensions: hasAiExtensions(state),
      extensionHomes: extensionHomesNow(state),
      peerApps: peerAppsNow(state),
      // Those whose own icon can be shown (/api/extension-icon)
      extensionIcons: (state.editorExtensions || []).length ? AI_EXTENSIONS.map((e) => e.key).filter((key) => extensionIcon(key)) : [],
      isEditor: Boolean(application && findKnownAppProfile({ name: application.name, bundleId: application.bundleId })?.editor)
    };
  };

  return { editorExtensionsNow, extensionHomesNow, peerChoice, peerAppsNow, peerPromptsAllowed, extensionIcon, permissionsPayload, stateForClient };
}
