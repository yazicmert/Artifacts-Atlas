import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createApplications } from './server/applications.js';
import { createCleanupChoices } from './server/cleanup-choices.js';
import { createClientState } from './server/client-state.js';
import { createContext } from './server/context.js';
import { refuse, requestRefusal, readJsonBody, sendAnswer, tokenCheck } from './server/http.js';
import { serveFile } from './server/page.js';
import { createPanel } from './server/panel.js';
import { appRoutes } from './server/routes/app.js';
import { cleanupRoutes } from './server/routes/cleanup.js';
import { mapRoutes } from './server/routes/map.js';
import { scanRoutes } from './server/routes/scan.js';
import { settingsRoutes } from './server/routes/settings.js';
import { systemRoutes } from './server/routes/system.js';
import { workRoutes } from './server/routes/work.js';
import { createScans } from './server/scans.js';
import { createSelections } from './server/selections.js';
import { createWindowStart } from './server/window-start.js';
import { createUpdates } from './server/updates.js';

export { isLoopbackHostHeader } from './server/http.js';

// Each part gets what is there already (`atlas`) and adds its functions; one part calls
// another's as `atlas.name()`, so their order does not matter
const PARTS = [createUpdates, createApplications, createClientState, createCleanupChoices, createSelections, createScans, createPanel, createWindowStart];
const ROUTES = [appRoutes, systemRoutes, settingsRoutes, scanRoutes, workRoutes, mapRoutes, cleanupRoutes];

const HOUR_MS = 60 * 60 * 1000;
const GUARDED_WHILE_MOVING = new Set([
  '/api/cleanup/quarantine',
  '/api/cleanup/unused',
  '/api/cleanup/restore',
  '/api/quarantine/restore-batch',
  '/api/quarantine/purge',
  '/api/quarantine/run-scheduled',
  '/api/scan/start'
]);

/** Why a request has to wait for the files that are moving now, or null. */
function movingRefusal(move, req, url) {
  if (!move || req.method !== 'POST' || !GUARDED_WHILE_MOVING.has(url.pathname)) return null;
  const count = (n) => n.toLocaleString('en-US');
  const what = move.total ? `Files are still moving to the Quarantine (${count(move.done)} of ${count(move.total)}).` : 'A cleanup is still running.';
  return refuse(409, `BUSY_MOVING: ${what} Try again when it has finished.`, { progress: move });
}

/** An error nothing caught. The app's own mistake is marked, so the window offers to report it. */
function failure(err) {
  const isOwnMistake = [TypeError, ReferenceError, RangeError].some((kind) => err instanceof kind);
  return refuse(400, err.message || 'Unexpected error', isOwnMistake ? { unexpected: true } : {});
}

const quietly = (run) => {
  try {
    run();
  } catch {
    // On the way out: the next one is still closed
  }
};

/** The local server behind the window, and what the command line and the tests need of it. */
export function createAtlasServer(options = {}) {
  const atlas = createContext(options, fileURLToPath(import.meta.url));
  for (const createPart of PARTS) Object.assign(atlas, createPart(atlas));
  const routes = new Map(ROUTES.flatMap((routesOf) => Object.entries(routesOf(atlas))));
  const { jobs, services, sessionToken, isBackgroundCheck } = atlas;
  const isValidToken = tokenCheck(sessionToken);

  const respond = async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const refused = requestRefusal(req, url, isValidToken);
    if (refused) return refused;
    // Work on what is shown comes first: a refresh gives way and is made again later
    if (jobs.refresh && req.method === 'POST' && /^\/api\/(cleanup|quarantine|demo)\//.test(url.pathname)) atlas.cancelRefresh();
    const busy = movingRefusal(jobs.move, req, url);
    if (busy) return busy;
    const route = routes.get(`${req.method} ${url.pathname}`);
    if (route) return route({ req, res, url, readBody: () => readJsonBody(req) });
    return serveFile(req, res, url, { sessionToken, isValidToken, takeJustUpdated: atlas.takeJustUpdated, windowStart: atlas.windowStart });
  };
  const server = http.createServer(async (req, res) => {
    try {
      sendAnswer(res, await respond(req, res));
    } catch (err) {
      sendAnswer(res, failure(err));
    }
  });
  // The window polls while a long move or scan runs, and the end of a move (saving records,
  // rebuilding the map) can keep the server busy for seconds. With Node's 5-second default the
  // server could close an idle connection just as the window reuses it, which the window sees
  // as a reset. This server only listens on loopback, so idle connections are kept longer.
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;

  const timers = [];
  if (!isBackgroundCheck) {
    timers.push(setTimeout(atlas.syncLive, options.liveDelayMs ?? 1500));
    if (options.scheduledDeletions !== false) {
      timers.push(setTimeout(atlas.runScheduledDeletions, 5000), setInterval(atlas.runScheduledDeletions, HOUR_MS));
    }
  }
  timers.forEach((timer) => timer.unref?.());

  const shutdown = async () => {
    timers.forEach(clearTimeout);
    atlas.stopMenuSummary();
    atlas.stopFollowing();
    atlas.stopLive();
    atlas.clearPermissionRequest('skip');
    // A move in progress stops after the file in hand and saves its records before the
    // databases close; the files not reached stay where they were
    jobs.moveStop?.abort();
    await jobs.moveRun?.catch(() => {});
    for (const service of services.values()) quietly(() => service.cancelActiveScan());
    await new Promise((resolve) => {
      server.close(resolve);
      // The window's open connections (a request in flight, a kept-alive socket) must not hold
      // the app open while it quits
      server.closeAllConnections?.();
    });
    for (const service of services.values()) quietly(() => service.sqliteStore.close());
  };

  return {
    server,
    get service() {
      return atlas.activeService();
    },
    readAhead: atlas.readAhead,
    get demoEnv() {
      return atlas.demoEnv();
    },
    checkScannedApps: atlas.checkScannedApps,
    /** For the `live` command: null when the user does not want it, or the home folder is not to be read. */
    startLive: () => (atlas.wantsLive() ? atlas.startLive() : null),
    sessionToken,
    shutdown,
    shell: atlas.shell,
    publishShell: atlas.publishShell,
    runScheduledDeletions: atlas.runScheduledDeletions
  };
}
