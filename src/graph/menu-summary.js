/**
 * The numbers the summary in the Mac's menu bar and the Windows notification area shows (AGENTS.md: `src/graph/menu-summary.js`):
 * per scanned app its size at the last scans, what it had to remove, and what waits in the
 * Quarantine. Only app names, what their pictures are called (a bundle identifier, a copied icon's
 * file name, a shipped logo's name), dates and numbers: anyone may see the menu bar, so never a
 * prompt, a session title, a project or a path. The app only reads the file; it scans nothing.
 *
 * There is no total of the apps' sizes: a scan may count project files, and two scans may count
 * the same ones (an editor and an extension in it). What can be removed is added up, as "up to".
 */
import fs from 'node:fs';
import path from 'node:path';
import { pruneMenuIcons } from '../discovery/menu-icons.js';

export const MENU_SUMMARY_FILE = 'menu-summary.json';
const MAX_APPS = 6;
const MAX_POINTS = 12;
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/;

/**
 * @param {{name: string, bundleId?: string|null, summaries: object[]}[]} apps the kept scan summaries of each app, newest first
 * @param {object} quarantine the Quarantine's totals (quarantineOverview)
 * @param {(app: object) => {icon: string|null, logo: string|null}} [options.picture] a listed app's
 *   picture: a file in `menu-icons/`, or the name of a logo the app ships
 */
export function buildMenuSummary(apps, quarantine, { now = Date.now(), picture = null } = {}) {
  const rows = apps
    .map((app) => {
      const { name, bundleId, summaries } = app;
      const finished = summaries.filter((s) => !s.cancelled && Number.isFinite(Date.parse(s.scannedAt || '')));
      if (!finished.length) return null;
      const last = finished[0];
      // Only scans that counted the same things make a line; others would look like growth
      const points = finished
        .filter((s) => s.scope === last.scope)
        .slice(0, MAX_POINTS)
        .map((s) => ({ at: s.scannedAt, bytes: (s.listedBytes || 0) + (s.measuredBytes || 0) }));
      return {
        app,
        name: String(name || 'App').slice(0, 80),
        bundleId: typeof bundleId === 'string' && bundleId.length <= 100 && BUNDLE_ID.test(bundleId) ? bundleId : null,
        scannedAt: last.scannedAt,
        bytes: points[0].bytes,
        deltaBytes: points.length > 1 ? points[0].bytes - points[1].bytes : null,
        removableBytes: Number.isFinite(last.removableBytes) ? last.removableBytes : null,
        history: points.reverse()
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
  // Over all apps, also those past the listed ones; what an app has to remove is known only once
  // a scan of it was looked at with the summary on
  const removable = rows.filter((r) => r.removableBytes > 0);
  return {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    apps: rows.slice(0, MAX_APPS).map(({ app, ...row }) => ({ ...row, icon: null, logo: null, ...(picture ? picture(app) : {}) })),
    moreApps: Math.max(0, rows.length - MAX_APPS),
    removable: {
      bytes: removable.reduce((sum, r) => sum + r.removableBytes, 0),
      apps: removable.length,
      onlyApp: removable.length === 1 ? removable[0].name : null,
      unknownApps: rows.filter((r) => r.removableBytes === null).length
    },
    quarantine: {
      heldBytes: quarantine.heldBytes || 0,
      heldCount: quarantine.heldCount || 0,
      readyBytes: quarantine.readyBytes || 0,
      scheduledBytes: quarantine.scheduledBytes || 0,
      nextDueAt: quarantine.nextDueAt || null
    }
  };
}

/** Written beside and then renamed, so the menu never reads half a file. */
export function writeMenuSummary(dir, summary) {
  const file = path.join(dir, MENU_SUMMARY_FILE);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(temporary, JSON.stringify(summary), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, file);
  pruneMenuIcons(dir, summary.apps.map((a) => a.icon));
}

export function removeMenuSummary(dir) {
  fs.rmSync(path.join(dir, MENU_SUMMARY_FILE), { force: true });
  pruneMenuIcons(dir);
}
