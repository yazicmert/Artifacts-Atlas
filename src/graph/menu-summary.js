/**
 * The numbers the summary in the Mac's menu bar and the Windows notification area shows (AGENTS.md: `src/graph/menu-summary.js`):
 * per scanned app its size at the last scans, what it had to remove, and what waits in the
 * Quarantine; and the newer version of Artifact Atlas the last check found, for the mark on the
 * icon. Only app names, what their pictures are called (a bundle identifier, a copied icon's
 * file name, a shipped logo's name), dates and numbers: anyone may see the menu bar, so never a
 * prompt, a session title, a project or a path. The app only reads the file; it scans nothing.
 *
 * There is no total of the apps' sizes: a scan may count project files, and two scans may count
 * the same ones (an editor and an extension in it). What can be removed is added up, as "up to".
 *
 * What is not known is said, not left blank: `removableBytes` is null when it was never worked
 * out and 0 when nothing is suggested, `uncompared` says why there is no change to show.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pruneMenuIcons } from '../discovery/menu-icons.js';
import { parseVersion } from '../platform/update-check.js';

export const MENU_SUMMARY_FILE = 'menu-summary.json';
const MAX_APPS = 6;
const MAX_POINTS = 12;
// The change shown is the one over this time, so that scanning twice does not hide it
const PERIOD_MS = 30 * 86400000;
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/;

/**
 * @param {{name: string, bundleId?: string|null, summaries: object[]}[]} apps the kept scan summaries of each app, newest first
 * @param {object} quarantine the Quarantine's totals (quarantineOverview)
 * @param {(app: object) => {icon: string|null, logo: string|null}} [options.picture] a listed app's
 *   picture: a file in `menu-icons/`, or the name of a logo the app ships
 * @param {string|null} [options.update] the newer version the update check found, if any
 */
export function buildMenuSummary(apps, quarantine, { now = Date.now(), picture = null, update = null } = {}) {
  const rows = apps
    .map((app) => {
      const { name, bundleId, summaries } = app;
      const finished = summaries.filter((s) => !s.cancelled && Number.isFinite(Date.parse(s.scannedAt || '')));
      if (!finished.length) return null;
      const last = finished[0];
      const period = scansOfPeriod(finished);
      const base = period.at(-1);
      const deltaBytes = period.length > 1 ? sizeOf(last) - sizeOf(base) : null;
      // What the user moved to the Quarantine from the scans before this one
      const moved = finished
        .slice(1)
        .filter((s) => timeOf(s) >= timeOf(base))
        .reduce((sum, s) => sum + (s.movedBytes || 0), 0);
      return {
        app,
        name: String(name || 'App').slice(0, 80),
        bundleId: typeof bundleId === 'string' && bundleId.length <= 100 && BUNDLE_ID.test(bundleId) ? bundleId : null,
        scannedAt: last.scannedAt,
        bytes: sizeOf(last),
        deltaBytes,
        // The scan the change is counted from
        since: deltaBytes === null ? null : base.scannedAt,
        // A fall that is mostly the user's own cleanup is not the app keeping less
        cleanedUp: deltaBytes < 0 && moved * 2 >= -deltaBytes,
        uncompared: deltaBytes !== null ? null : finished.length > 1 ? 'DIFFERENT_SCOPE' : 'FIRST_SCAN',
        removableBytes: Number.isFinite(last.removableBytes) ? last.removableBytes : null,
        // What the size consists of, and which of it grew most
        parts: partsOf(last),
        grew: grewMost(period),
        history: thinned(period).reverse().map((s) => ({ at: s.scannedAt, bytes: sizeOf(s) }))
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
  // Over all apps, also those past the listed ones; what an app has to remove is not known when
  // its last scan was made before Atlas kept it
  const removable = rows.filter((r) => r.removableBytes > 0);
  return {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    update: versionOf(update),
    // The latest scans, by size, so that a row does not move each time its app is scanned
    apps: rows.slice(0, MAX_APPS).sort((a, b) => b.bytes - a.bytes).map(({ app, ...row }) => ({ ...row, icon: null, logo: null, ...(picture ? picture(app) : {}) })),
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
      nextDueAt: quarantine.nextDueAt || null,
      // Moved by hand and still waiting, and when the first of these may be emptied
      waitingBytes: quarantine.waitingBytes || 0,
      nextReadyAt: quarantine.nextReadyAt || null
    }
  };
}

const sizeOf = (s) => (s.listedBytes || 0) + (s.measuredBytes || 0);
const timeOf = (s) => Date.parse(s.scannedAt);

/**
 * The scans that counted the same things as the last one, newest first, over the time the change
 * is shown for; when all of them are older, the one before. Others would look like growth.
 */
function scansOfPeriod(finished) {
  const same = finished.filter((s) => s.scope === finished[0].scope);
  const recent = same.filter((s) => timeOf(same[0]) - timeOf(s) <= PERIOD_MS);
  return recent.length > 1 ? recent : same.slice(0, 2);
}

const PARTS = ['sessions', 'projects', 'temp', 'models', 'other'];

/** The parts of a scan's size that are there, always in the same order; null when it was not kept. */
function partsOf(scan) {
  if (!scan.parts) return null;
  return PARTS.filter((id) => scan.parts[id] > 0).map((id) => ({ id, bytes: scan.parts[id] }));
}

/** The part that grew most since the oldest scan of the period that says what it consists of. */
function grewMost(period) {
  const last = period[0];
  const base = period.findLast((s) => s.parts);
  if (!last.parts || !base || base === last) return null;
  const [top] = PARTS.map((id) => ({ id, bytes: (last.parts[id] || 0) - (base.parts[id] || 0) })).sort((a, b) => b.bytes - a.bytes);
  // As little as the row itself calls little change is not named
  return top.bytes >= Math.max(1024 * 1024, sizeOf(last) / 1000) ? { ...top, since: base.scannedAt } : null;
}

/** At most as many as the line has room for, always with the first and the last. */
function thinned(scans) {
  if (scans.length <= MAX_POINTS) return [...scans];
  return Array.from({ length: MAX_POINTS }, (_, i) => scans[Math.round((i * (scans.length - 1)) / (MAX_POINTS - 1))]);
}

/** A version as "1.2.3", or null for anything else. */
const versionOf = (value) => parseVersion(value)?.join('.') || null;

/** Written beside and then renamed, so the menu never reads half a file. */
function replaceFile(dir, summary) {
  const file = path.join(dir, MENU_SUMMARY_FILE);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(temporary, JSON.stringify(summary), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, file);
}

export function writeMenuSummary(dir, summary) {
  replaceFile(dir, summary);
  pruneMenuIcons(dir, summary.apps.map((a) => a.icon));
}

function readMenuSummary(dir) {
  try {
    const summary = JSON.parse(fs.readFileSync(path.join(dir, MENU_SUMMARY_FILE), 'utf8'));
    return summary?.version === 1 ? summary : null;
  } catch {
    return null;
  }
}

/** The newer version an earlier run of the app found, or null. */
export const readMenuUpdate = (dir) => versionOf(readMenuSummary(dir)?.update);

/** Changes only the version in a file that is there: the sizes and dates stay as they were. */
export function keepMenuUpdate(dir, update) {
  const summary = readMenuSummary(dir);
  if (!summary || versionOf(summary.update) === versionOf(update)) return;
  replaceFile(dir, { ...summary, update: versionOf(update) });
}

export function removeMenuSummary(dir) {
  fs.rmSync(path.join(dir, MENU_SUMMARY_FILE), { force: true });
  pruneMenuIcons(dir);
}
