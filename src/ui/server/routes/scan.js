import path from 'node:path';
import { answer, refuse } from '../http.js';
import { isExtensionElsewhere, normalizePeerApps } from '../settings.js';
import { changedSince } from '../../../graph/changed-files.js';

/** Scanning, following what changes after it, and what else a scan may read. */
export function scanRoutes(atlas) {
  const { typedPath, currentMode, isSampleBundle, activeService, identifyTyped, isFolder, scanArgsFor, jobs, scanned, scanShown, runScanJob, syncFollowing, clearPermissionRequest, askScanPermission, settings, saveSettings, extensionHomesNow, peerChoice, peerAppsNow, platform, canFollow, cancelRefresh, followView } = atlas;
  /** Folders the scan is waiting to be allowed to read, as the window lists them. */
  const permissionAsked = () => {
    if (!jobs.permission) return null;
    const { id, paths } = jobs.permission;
    return { id, paths: paths.slice(0, 20), more: Math.max(0, paths.length - 20), settingsTarget: platform === 'darwin' ? 'settings:full-disk-access' : null };
  };

  return {
    'POST /api/scan/start': async ({ readBody }) => {
      const body = await readBody();
      const asked = {
        bundlePath: typedPath(body.bundlePath) || null,
        workspacePaths: (Array.isArray(body.workspacePaths) ? body.workspacePaths : [body.workspacePath]).map(typedPath).filter(Boolean)
      };
      // Sample mode scans the built-in sample apps only. A real application is scanned
      // after the user has allowed the home folder scan.
      // Compared by real path: one bundle can be named by several paths (on macOS the
      // temp folder is a link, /var -> /private/var), and a link must not stand in for it
      if (currentMode() === 'demo' && asked.bundlePath && !isSampleBundle(asked.bundlePath)) {
        return refuse(409, 'HOME_FOLDER_SCAN_NOT_ALLOWED');
      }
      const service = activeService();
      // A slip in a typed path is said at once, before anything is scanned
      if (asked.bundlePath) identifyTyped(asked.bundlePath);
      const wrong = asked.workspacePaths.find((p) => !path.isAbsolute(p) || !isFolder(p));
      if (wrong) return refuse(400, path.isAbsolute(wrong) ? `There is no folder at ${wrong}` : `Not a full path: ${wrong}`);
      const scanArgs = scanArgsFor({ ...asked, artificialDelayMs: Number(body.artificialDelayMs || 0) });
      // From the window the scan runs in the background: it can wait for the user to allow a
      // folder (in System Settings) without the request running into a time limit
      if (body.background) {
        clearPermissionRequest('skip');
        const job = (jobs.scan = { id: (jobs.scanCount += 1), status: 'running', outcome: null });
        runScanJob(job, service, { ...scanArgs, onPermissionNeeded: askScanPermission }, asked).then(() => {
          // A newer scan may be asking by now
          if (!jobs.scan || jobs.scan === job) clearPermissionRequest('skip');
        });
        return answer(202, { ok: true, started: true, job: job.id });
      }
      try {
        const state = await service.scanAndAnalyze(scanArgs);
        scanShown(state, asked);
        return scanned(service, state);
      } catch (err) {
        if (err.message === 'SCAN_CANCELLED') return refuse(409, err.message);
        throw err;
      }
    },

    // The user's answer to the offer after an editor's scan: which AI extensions' own folders
    // its scans read too. Only known extensions, by key; the folders come from their profiles
    'POST /api/extension-homes': async ({ readBody }) => {
      const body = await readBody();
      const known = (list) => (Array.isArray(list) ? list : []).filter(isExtensionElsewhere);
      const now = settings.extensionHomes;
      const leaveOut = known(body.leaveOut);
      const included = [...new Set([...now.included, ...known(body.include)])].filter((key) => !leaveOut.includes(key));
      const declined = [...new Set([...now.declined, ...known(body.decline), ...leaveOut])].filter((key) => !included.includes(key));
      settings.extensionHomes = { included, declined };
      saveSettings();
      return { extensionHomes: extensionHomesNow(activeService().activeState) };
    },

    // Which other coding apps' session records scans read too. Known apps only, by key; the
    // folders are those their readers know
    'POST /api/peer-apps': async ({ readBody }) => {
      const body = await readBody();
      const known = (list) => normalizePeerApps({ included: list }).included;
      const include = known(body.include);
      const leaveOut = known(body.leaveOut);
      const hidden = [...leaveOut, ...known(body.hidePrompts)];
      const choice = peerChoice(activeService().activeState?.application);
      const chosen = settings[choice];
      settings[choice] = normalizePeerApps({
        included: [...chosen.included, ...include].filter((key) => !leaveOut.includes(key)),
        declined: [...chosen.declined, ...leaveOut, ...known(body.decline)].filter((key) => !include.includes(key)),
        prompts: [...chosen.prompts, ...known(body.showPrompts)].filter((key) => !hidden.includes(key))
      });
      saveSettings();
      return { peerApps: peerAppsNow(activeService().activeState) };
    },

    'GET /api/scan/progress': () => {
      const { scanInProgress, lastProgress } = activeService();
      return { active: Boolean(scanInProgress), progress: lastProgress, permission: permissionAsked() };
    },

    'POST /api/scan/permission': async ({ readBody }) => {
      const body = await readBody();
      if (!jobs.permission || body.id !== jobs.permission.id) return refuse(404, 'NO_PERMISSION_REQUEST');
      clearPermissionRequest(['retry', 'skip', 'skip-all'].includes(body.decision) ? body.decision : 'skip');
      return {};
    },

    'GET /api/scan/result': ({ url }) => {
      if (!jobs.scan) return refuse(404, 'NO_SCAN');
      // A newer scan took the place of the one asked for, which was cancelled by it
      const asked = url.searchParams.get('job');
      if (asked && Number(asked) !== jobs.scan.id) return refuse(409, 'SCAN_CANCELLED');
      if (jobs.scan.status !== 'done') return answer(202, { ok: true, pending: true });
      const { outcome } = jobs.scan;
      jobs.scan = null;
      return outcome;
    },

    // The scan now shown, made again while the window stays as it is. It asks nothing: a folder it
    // cannot read is left out and named, as before
    'POST /api/scan/refresh': () => {
      const service = activeService();
      if (jobs.refresh?.status === 'running' || jobs.scan?.status === 'running' || jobs.move || service.scanInProgress) return refuse(409, 'BUSY');
      if (!canFollow(service.activeState)) return refuse(409, 'NOTHING_TO_REFRESH');
      const { args } = jobs.shownScan;
      const job = (jobs.refresh = { status: 'running', outcome: null, service });
      runScanJob(job, service, { ...scanArgsFor(args), refresh: true }, args);
      job.controller = service.currentScanAbortController;
      return answer(202, { ok: true, started: true });
    },

    'POST /api/scan/refresh/cancel': () => {
      cancelRefresh();
      return {};
    },

    'GET /api/scan/refresh': () => {
      if (!jobs.refresh) return refuse(404, 'NO_SCAN');
      if (jobs.refresh.status !== 'done') return answer(202, { ok: true, pending: true });
      const { outcome } = jobs.refresh;
      jobs.refresh = null;
      return outcome;
    },

    'GET /api/follow': () => ({ follow: followView() }),

    'GET /api/follow/files': () => {
      syncFollowing();
      const now = jobs.following ? jobs.following.follower.files() : { total: 0, results: [] };
      return {
        following: Boolean(jobs.following),
        now: { ...now, results: now.results.map((f) => ({ ...f, name: path.basename(f.path) })) },
        scan: changedSince(activeService().activeState)
      };
    },

    'POST /api/follow': async ({ readBody }) => {
      const body = await readBody();
      if (typeof body.on !== 'boolean') return refuse(400, 'MISSING_CHOICE');
      settings.follow = { on: body.on, asked: true };
      saveSettings();
      if (!body.on) cancelRefresh();
      return { follow: followView() };
    },

    'POST /api/scan/cancel': () => {
      // A scan waiting for the user stops waiting
      clearPermissionRequest('skip');
      return activeService().cancelActiveScan();
    }
  };
}
