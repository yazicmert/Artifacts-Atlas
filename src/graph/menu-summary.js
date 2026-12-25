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
 * The change over time is that of the leftovers: the user's own project folders, often most of an
 * app's size, are left out of it, so that a project that grows does not look like the app keeping
 * more. What is left is the same whether a scan counted project folders or not, so such scans are
 * compared too.
 *
 * `check` is the check made with no window open (monitoring/background-check.js): how often the
 * user wants it, when it last ran and the apps it left to the window. An app it looked at says in
 * `changed` how many files are new since the last scan the user started.
 *
 * `live` says whether the user wants to see which app is at work; the times are in a file of their
 * own, `live.json` (monitoring/live-activity.js).
 *
 * What is not known is said, not left blank: `removableBytes` is null when it was never worked
 * out and 0 when nothing is suggested, `uncompared` says why there is no change to show.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pruneMenuIcons } from '../discovery/menu-icons.js';
import { parseVersion } from '../platform/update-check.js';
import { normalizeCheckEvery } from '../monitoring/background-check.js';

export const MENU_SUMMARY_FILE = 'menu-summary.json';
export const MAX_APPS = 6;
const MAX_POINTS = 12;
const PARTS = ['sessions', 'projects', 'temp', 'models', 'other'];
const LEFTOVER_PARTS = PARTS.filter((id) => id !== 'projects');
// The change shown is the one over this time, so that scanning twice does not hide it
const DAY_MS = 86400000;
const PERIOD_MS = 30 * DAY_MS;
// A row that opens also says the change since the scan nearest to a week before, when one is about
// that old; the time shown is always the one between the two scans
const WEEK_DAYS = [4, 7, 11];
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/;

/**
 * @param {{name: string, bundleId?: string|null, summaries: object[]}[]} apps the kept scan summaries of each app, newest first
 * @param {object} quarantine the Quarantine's totals (quarantineOverview)
 * @param {(app: object) => {icon: string|null, logo: string|null}} [options.picture] a listed app's
 *   picture: a file in `menu-icons/`, or the name of a logo the app ships
 * @param {string|null} [options.update] the newer version the update check found, if any
 */
export function buildMenuSummary(apps, quarantine, { now = Date.now(), picture = null, update = null, check = null, live = false } = {}) {
  const rows = apps
    .map((app) => {
      const { name, bundleId, summaries } = app;
      const finished = summaries.filter((s) => !s.cancelled && Number.isFinite(Date.parse(s.scannedAt || '')));
      if (!finished.length) return null;
      const last = finished[0];
      const period = scansOfPeriod(finished);
      const base = period.at(-1);
      const sizeOf = last.parts ? leftoversOf : totalOf;
      const movedOf = (s) => (last.parts ? s.movedLeftoverBytes : null) ?? s.movedBytes ?? 0;
      const changeSince = (from) => {
        const deltaBytes = sizeOf(last) - sizeOf(from);
        // What the user moved to the Quarantine from the scans before this one
        const moved = finished
          .slice(1)
          .filter((s) => timeOf(s) >= timeOf(from))
          .reduce((sum, s) => sum + movedOf(s), 0);
        // A fall that is mostly the user's own cleanup is not the app keeping less
        return { deltaBytes, since: from.scannedAt, cleanedUp: deltaBytes < 0 && moved * 2 >= -deltaBytes };
      };
      const change = period.length > 1 ? changeSince(base) : null;
      const week = scanOfAWeekAgo(period);
      return {
        app,
        name: String(name || 'App').slice(0, 80),
        bundleId: typeof bundleId === 'string' && bundleId.length <= 100 && BUNDLE_ID.test(bundleId) ? bundleId : null,
        // Which of several apps of this name; null when there is only one
        twin: Number.isInteger(app.twin) ? app.twin : null,
        scannedAt: last.scannedAt,
        bytes: totalOf(last),
        // The size without project folders, which the change below is of; null when the scan did
        // not keep its parts, and the change is of the whole size
        leftoverBytes: last.parts ? leftoversOf(last) : null,
        deltaBytes: change?.deltaBytes ?? null,
        // The scan the change is counted from
        since: change?.since ?? null,
        cleanedUp: change?.cleanedUp ?? false,
        // The same since about a week ago, when that is another time than the one above
        week: week && timeOf(week) - timeOf(base) >= DAY_MS ? changeSince(week) : null,
        // Only after a check in the background: a scan in the window shows its files itself
        changed: last.changed && Number.isFinite(last.changed.newFiles) ? last.changed : null,
        uncompared: change ? null : finished.length > 1 ? 'DIFFERENT_SCOPE' : 'FIRST_SCAN',
        removableBytes: Number.isFinite(last.removableBytes) ? last.removableBytes : null,
        // What the size consists of, and which of it grew most
        parts: partsOf(last),
        grew: grewMost(period, sizeOf),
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
    // Whether the app that shows this has the folders watched while no window is open (monitoring/live-activity.js)
    live: live === true,
    check: {
      everyMinutes: normalizeCheckEvery(check?.everyMinutes),
      at: Number.isFinite(Date.parse(check?.at || '')) ? check.at : null,
      needWindow: (check?.needWindow || []).slice(0, MAX_APPS).map((name) => String(name).slice(0, 80))
    },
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

const totalOf = (s) => (s.listedBytes || 0) + (s.measuredBytes || 0);
const leftoversOf = (s) => LEFTOVER_PARTS.reduce((sum, id) => sum + (s.parts[id] || 0), 0);
const timeOf = (s) => Date.parse(s.scannedAt);

/**
 * The scans that counted the same things as the last one, newest first, over the time the change
 * is shown for; when all of them are older, the one before. Others would look like growth.
 */
function scansOfPeriod(finished) {
  const [last] = finished;
  const same = finished.filter((s) => (last.parts ? s.parts && placesOf(s) === placesOf(last) : s.scope === last.scope));
  const recent = same.filter((s) => timeOf(same[0]) - timeOf(s) <= PERIOD_MS);
  return recent.length > 1 ? recent : same.slice(0, 2);
}

/** The places a scan read, without its permissions for project and dependency folders (scopeKey in scan-history.js). */
const placesOf = (s) => String(s.scope).replace(/^[P-][D-]@/, '@');

/** The scan nearest to a week before the last, or null when none is about that old. */
function scanOfAWeekAgo(period) {
  const [least, week, most] = WEEK_DAYS;
  const days = (s) => (timeOf(period[0]) - timeOf(s)) / DAY_MS;
  const near = period.filter((s) => days(s) >= least && days(s) <= most);
  return near.sort((a, b) => Math.abs(days(a) - week) - Math.abs(days(b) - week))[0] || null;
}

/** The parts of a scan's size that are there, always in the same order; null when it was not kept. */
function partsOf(scan) {
  if (!scan.parts) return null;
  return PARTS.filter((id) => scan.parts[id] > 0).map((id) => ({ id, bytes: scan.parts[id] }));
}

/** The part of the leftovers that grew most over the period. */
function grewMost(period, sizeOf) {
  const last = period[0];
  const base = period.at(-1);
  if (!last.parts || base === last) return null;
  const [top] = LEFTOVER_PARTS.map((id) => ({ id, bytes: (last.parts[id] || 0) - (base.parts[id] || 0) })).sort((a, b) => b.bytes - a.bytes);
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

/** What the last check without a window said: `{ at, needWindow }`. */
export const readMenuCheck = (dir) => readMenuSummary(dir)?.check || null;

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
