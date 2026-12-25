/**
 * The check made while no window is open: each app scanned before is scanned again as it was, and
 * only the numbers are kept, for the summary in the menu bar or beside the clock. It runs when the
 * user presses Refresh there, or as often as they chose in Settings (off until they do). A process
 * of its own does it and ends (`check` in cli.js); it is started by the app, which must be running.
 *
 * It asks nothing, moves nothing and deletes nothing. An app whose folders macOS would ask about
 * is left to the window: a question of the system must never come up by itself. So is one with a
 * Linux home in WSL, since reading that starts Linux.
 */
import path from 'node:path';
import { wslRootOf } from '../platform/wsl.js';

/** How often, in minutes; 0 is only when asked. */
export const CHECK_EVERY_CHOICES = Object.freeze([0, 60, 180, 360, 1440]);
export const normalizeCheckEvery = (value) => (CHECK_EVERY_CHOICES.includes(value) ? value : 0);

/** Other apps' containers: without Full Disk Access macOS asks about them, again after each start of the app. */
export function needsWindow(dataDirectories, { platform, homeDir, hasFullDiskAccess }) {
  if (platform === 'win32') return dataDirectories.some((dir) => Boolean(wslRootOf(dir)));
  if (platform !== 'darwin' || hasFullDiskAccess) return false;
  const guarded = ['Containers', 'Group Containers'].map((name) => path.join(homeDir, 'Library', name) + path.sep);
  return dataDirectories.some((dir) => guarded.some((g) => `${dir}${path.sep}`.startsWith(g)));
}

/**
 * @param {{name: string, bundlePath: string, dataDirectories: string[]}[]} apps
 * @param {(app: object) => Promise<void>} scan scans one app and keeps its numbers
 * @returns {{checked: string[], needWindow: string[], failed: string[]}} names of apps
 */
export async function checkApps(apps, { scan, needsWindow, isStopped = () => false }) {
  const result = { checked: [], needWindow: [], failed: [] };
  for (const app of apps) {
    if (isStopped()) break;
    if (needsWindow(app)) {
      result.needWindow.push(app.name);
      continue;
    }
    try {
      await scan(app);
      result.checked.push(app.name);
    } catch {
      // The panel keeps the numbers of its last scan
      if (!isStopped()) result.failed.push(app.name);
    }
  }
  return result;
}
