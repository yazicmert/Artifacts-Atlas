/**
 * The numbers the Mac app's menu bar summary shows (AGENTS.md: `src/graph/menu-summary.js`):
 * per scanned app its size at the last scans, what it had to remove, and what waits in the
 * Quarantine. Only app names, dates and numbers: anyone may see the menu bar, so never a prompt,
 * a session title, a project or a path. The Mac app only reads the file; it scans nothing.
 */
import fs from 'node:fs';
import path from 'node:path';

export const MENU_SUMMARY_FILE = 'menu-summary.json';
const MAX_APPS = 6;
const MAX_POINTS = 12;

/**
 * @param {{name: string, summaries: object[]}[]} apps the kept scan summaries of each app, newest first
 * @param {object} quarantine the Quarantine's totals (quarantineOverview)
 */
export function buildMenuSummary(apps, quarantine, { now = Date.now() } = {}) {
  const rows = apps
    .map(({ name, summaries }) => {
      const finished = summaries.filter((s) => !s.cancelled && Number.isFinite(Date.parse(s.scannedAt || '')));
      if (!finished.length) return null;
      const last = finished[0];
      // Only scans that counted the same things make a line; others would look like growth
      const points = finished
        .filter((s) => s.scope === last.scope)
        .slice(0, MAX_POINTS)
        .map((s) => ({ at: s.scannedAt, bytes: (s.listedBytes || 0) + (s.measuredBytes || 0) }));
      return {
        name: String(name || 'App').slice(0, 80),
        scannedAt: last.scannedAt,
        bytes: points[0].bytes,
        deltaBytes: points.length > 1 ? points[0].bytes - points[1].bytes : null,
        removableBytes: Number.isFinite(last.removableBytes) ? last.removableBytes : null,
        history: points.reverse()
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
  return {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    apps: rows.slice(0, MAX_APPS),
    moreApps: Math.max(0, rows.length - MAX_APPS),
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
}

export function removeMenuSummary(dir) {
  fs.rmSync(path.join(dir, MENU_SUMMARY_FILE), { force: true });
}
