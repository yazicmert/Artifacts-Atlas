/**
 * What the window says of the scan shown besides the map: groups to review, what a file still
 * belongs to, how the folders behave, what a cleanup would give back. Worked out from the scan's
 * own facts, the Quarantine and earlier scans' numbers; no file of the user is opened.
 */
import fs from 'node:fs';
import { belongings } from '../graph/belongs-to.js';
import { buildCleanupHistory } from '../graph/cleanup-history.js';
import { buildMenuSummary } from '../graph/menu-summary.js';
import { buildReviewGroups } from '../graph/review-groups.js';
import { explainDecision } from '../graph/decision-factors.js';
import { fileFacts } from '../graph/file-facts.js';
import { folderTrends as trendsOver } from '../graph/folder-history.js';
import { reclaimableNow, spaceOutlook as outlookOf } from '../graph/reclaimable-space.js';
import { outOfWorktrees } from '../discovery/app-worktrees.js';
import { withoutWorktree } from '../insights/prompt-network.js';
import { CHANGE_OPERATION_TYPES } from './operation-types.js';
import { worktreesOf } from './project-files.js';

/** Worked out once for the same things (`of`): a scan, a move and a restore each make a new map. */
function once(service, name, of, make) {
  const kept = service.workedOut.get(name);
  if (kept?.of.every((thing, i) => thing === of[i])) return kept.result;
  const result = make();
  service.workedOut.set(name, { of, result });
  return result;
}

/** What the files of the scan still belong to (graph/belongs-to.js). */
export function belongsOf(service) {
  const state = service.activeState;
  return once(service, 'belongs', [state.graph], () => belongings(state));
}

/** Review-first files grouped by folder, so they are decided a group at a time. */
export function reviewGroups(service, { kept = new Set(), now = Date.now() } = {}) {
  const state = service.activeState;
  return once(service, 'reviewGroups', [state.graph, [...kept].sort().join('|')], () => buildReviewGroups(state, { kept, now, belongs: belongsOf(service) }));
}

/**
 * What earlier cleanups showed about the scanned folders, and which the user keeps.
 * `choices` is { kept, suggestAgain } from the settings (see graph/cleanup-history.js).
 */
export function cleanupHistory(service, choices = {}) {
  return buildCleanupHistory(service.activeState, service.sqliteStore.listQuarantineEntries(), choices);
}

/** How the app's folders behaved over its last scans, up to the one shown (graph/folder-history.js). */
export function folderTrends(service, history = cleanupHistory(service)) {
  const { application, scan } = service.activeState;
  const summaries = service.sqliteStore.listScanSummaries(application?.id || null, 50);
  return trendsOver(summaries[0]?.scanId === scan?.id ? summaries : [], { movedAt: history.lastTouched });
}

/** The disk a folder is on, or null when that is not known: the window leaves the comparison out. */
async function diskOf(folder) {
  try {
    const s = await fs.promises.statfs(folder);
    return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

/**
 * What a cleanup would give back, against the free space of the disk the home folder is on.
 * The disk is left out for the sample data, whose files are not the user's.
 */
export async function spaceOutlook(service, { choices = {}, now = Date.now(), withDisk = true } = {}) {
  const removable = reclaimableNow(service.activeState, { history: cleanupHistory(service, choices), now });
  const { heldCount: count, heldBytes: bytes } = service.sqliteStore.quarantineOverview({ limit: 0 });
  return outlookOf(removable, { count, bytes }, withDisk ? await diskOf(service.platformServices.homeDir) : null);
}

/**
 * Keeps with the last scan's summary what the app has to remove and what the user moved to the
 * Quarantine from it, for the menu bar summary once another app is scanned. Numbers only.
 */
export function keepScanNumbers(service, { choices = {}, now = Date.now() } = {}) {
  const { scan, application, artifacts = [] } = service.activeState;
  if (!scan?.id || !application?.id) return;
  const kept = service.sqliteStore.listScanSummaries(application.id, 1)[0];
  if (kept?.scanId !== scan.id) return;
  const { bytes: removableBytes } = reclaimableNow(service.activeState, { history: cleanupHistory(service, choices), now });
  const moved = artifacts.filter((a) => a.quarantined);
  const bytesOf = (files) => files.reduce((sum, a) => sum + (a.sizeBytes || 0), 0);
  const movedBytes = bytesOf(moved);
  if (kept.removableBytes === removableBytes && (kept.movedBytes || 0) === movedBytes) return;
  // Leftovers are told without the user's project folders
  service.sqliteStore.saveScanSummary({ ...kept, removableBytes, movedBytes, movedLeftoverBytes: bytesOf(moved.filter((a) => !a.workspaceId)) });
}

/** The numbers of the summary in the menu bar and beside the clock (graph/menu-summary.js). */
export function menuSummary(service, { now = Date.now(), picture = null, update = null, check = null, live = false } = {}) {
  const { sqliteStore, quarantineWaits } = service;
  const apps = sqliteStore
    .listScannedApplications()
    .map(({ id, name, bundleId, twin, bundlePath }) => ({ name, bundleId, twin, bundlePath, summaries: sqliteStore.listScanSummaries(id, 100) }));
  const quarantine = sqliteStore.quarantineOverview({ limit: 0, minAgeDays: quarantineWaits.manualDays, now });
  return buildMenuSummary(apps, quarantine, { now, picture, update, check, live });
}

/** What a file is, why it has its label and whether it is suggested, for the details pane; null for anything but a file. */
export function explainFile(service, artifactId, { choices = {}, now = Date.now() } = {}) {
  const state = service.activeState;
  const artifact = (state.artifacts || []).find((a) => a.id === artifactId);
  if (!artifact) return null;
  const history = cleanupHistory(service, choices);
  return {
    ...explainDecision(artifact, { state, history, now }),
    ...fileFacts(artifact, { belongs: belongsOf(service), trends: folderTrends(service, history), keyOf: history.keyOf, now }),
    hasStory: changedFiles(service).has(service.platformServices.pathKey(artifact.canonicalPath))
  };
}

/**
 * The files a record of this scan says a session changed, with those that did: the ones the
 * Network view has a story of. From the paths the scan kept; no record is read.
 * @returns {Map<string, string[]>} by the file's key, the projects of the sessions, the last one last
 */
export function changedFiles(service) {
  const { activeState: state, platformServices } = service;
  return once(service, 'changedFiles', [state], () => {
    const files = new Map();
    const out = outOfWorktrees(worktreesOf(state, platformServices));
    const projectOf = new Map((state.sessions || []).map((s) => [s.id, s.workspaceId]));
    const changes = (state.operations || []).filter((op) => op.targetPath && CHANGE_OPERATION_TYPES.has(op.operationType) && projectOf.has(op.sessionId));
    for (const op of changes.sort((a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0))) {
      const key = platformServices.pathKey(out(withoutWorktree(op.targetPath)));
      if (!files.has(key)) files.set(key, []);
      files.get(key).push(projectOf.get(op.sessionId) || null);
    }
    return files;
  });
}

/** The project to tell a file's story in: the innermost it is in, else the one of the session that changed it last. */
export function storyProject(service, file, projects) {
  const { platformServices } = service;
  const known = projects.filter((w) => w?.canonicalPath);
  const inside = known
    .filter((w) => platformServices.isWithinAuthorizedRoots(file, [w.canonicalPath]))
    .sort((a, b) => b.canonicalPath.length - a.canonicalPath.length)[0];
  if (inside) return inside.id;
  const by = changedFiles(service).get(platformServices.pathKey(file)) || [];
  return by.findLast((id) => known.some((w) => w.id === id)) || null;
}
