import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { answer, isErrorCode, refuse } from './http.js';
import { FolderFollow } from '../../monitoring/folder-follow.js';
import { KNOWN_APP_PREFIX } from '../../discovery/application-discovery.js';
import { PEER_APPS } from '../../discovery/peer-apps.js';
import { listedFiles } from '../../graph/files.js';

/** The scan the window started, the one made again while it follows changes, and what a scan is given. */
export function createScans(atlas) {
  const { jobs, options, currentMode, activeService, settings, dataDir } = atlas;

  const scanned = (service, state) => ({ state: atlas.stateForClient(state), quarantine: service.quarantineView() });
  /** What a scan leads to once the window has its result: it can be followed and made again. */
  const scanShown = (state, args) => {
    jobs.shownScan = { scanId: state.scan.id, args };
    syncFollowing();
    atlas.refreshMenuSummary();
  };

  /** Runs a scan in the background; `job` holds the answer to give once it is done. */
  const runScanJob = async (job, service, scanArgs, shownArgs) => {
    try {
      const state = await service.scanAndAnalyze(scanArgs);
      job.outcome = answer(200, { ok: true, ...scanned(service, state) });
      scanShown(state, shownArgs);
    } catch (err) {
      job.outcome = err.message === 'SCAN_CANCELLED' ? refuse(409, err.message) : refuse(500, err.message, { unexpected: !isErrorCode(err.message) });
    } finally {
      job.status = 'done';
    }
  };

  // A scan started by the window may wait for the user to allow a folder it could not read
  const clearPermissionRequest = (decision) => {
    const pending = jobs.permission;
    jobs.permission = null;
    if (pending) pending.resolve(decision);
  };

  const askScanPermission = (paths) =>
    new Promise((resolve) => {
      clearPermissionRequest('skip');
      jobs.permission = { id: crypto.randomBytes(8).toString('hex'), paths: [...paths], resolve };
    });
  // ---------------------------------------------------------------------------------------
  // Following changes: only while the user has it on, only the scanned app's own folders, and
  // only paths and sizes (monitoring/folder-follow.js). What they mean is left to a scan
  // ---------------------------------------------------------------------------------------
  const FOLLOW_QUIET_MS = options.followQuietMs ?? 2 * 60 * 1000;
  const FOLLOW_GAP_MS = options.followGapMs ?? 10 * 60 * 1000;
  const stopFollowing = () => {
    jobs.following?.follower.close();
    jobs.following = null;
  };

  const canFollow = (state) => currentMode() === 'live' && Boolean(state?.scan && state.application && state.scan.status !== 'CANCELLED' && jobs.shownScan?.scanId === state.scan.id);
  const syncFollowing = () => {
    const service = activeService();
    const state = service.activeState;
    const wanted = settings.follow.on && canFollow(state);
    if (jobs.following && (!wanted || jobs.following.scanId !== state.scan.id)) stopFollowing();
    if (!wanted || jobs.following) return;
    const read = new Set(state.scan.scannedLocations || []);
    const folders = (state.application.knownDataDirectories || []).map((d) => service.platformServices.resolveRealPathSafe(d.path)).filter((dir) => dir && read.has(dir));
    const byPath = new Map((state.artifacts || []).map((a) => [a.canonicalPath, a]));
    jobs.following = {
      scanId: state.scan.id,
      follower: new FolderFollow({
        folders,
        known: new Map(listedFiles(state).map((a) => [a.canonicalPath, a.sizeBytes || 0])),
        isMoved: (filePath) => Boolean(byPath.get(filePath)?.quarantined),
        leaveOut: [service.platformServices.resolveRealPathSafe(dataDir)]
      })
    };
  };

  const cancelRefresh = () => {
    // Its own one only: a scan the user started meanwhile goes on
    if (jobs.refresh?.status === 'running') jobs.refresh.controller?.abort();
  };

  const followView = () => {
    syncFollowing();
    const state = activeService().activeState;
    const view = { on: settings.follow.on, available: canFollow(state), offer: canFollow(state) && !settings.follow.on && !settings.follow.asked, refreshing: jobs.refresh?.status === 'running' };
    if (!jobs.following) return { ...view, since: null, changes: null, ready: false };
    const now = Date.now();
    const { follower } = jobs.following;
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

  return { scanned, scanShown, runScanJob, clearPermissionRequest, askScanPermission, stopFollowing, canFollow, syncFollowing, cancelRefresh, followView, typedPath, isFolder, identifyTyped, scanArgsFor };
}
