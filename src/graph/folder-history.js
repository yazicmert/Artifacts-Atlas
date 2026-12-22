/**
 * How the app's folders behaved over the last scans: whether one grows, and whether something
 * clears it (its oldest file keeps getting newer). From numbers kept with each scan's summary:
 * per folder the count, the size and when its oldest file was made. A file that is changed in
 * place keeps that date, so a log written to all the time is not taken for a cleared folder. It
 * explains only; it never makes a file safer to remove or adds one to what is suggested.
 *
 * Folders are named as the review groups name them (IDs as `*`), only inside the app's own data
 * folders, never a project's.
 */
import { folderKeyer } from './cleanup-history.js';
import { containingRoot } from './review-groups.js';

const DAY_MS = 86400000;
export const MAX_FOLDERS_KEPT = 80;
const CLEARED_SCANS = 3;
const CLEARED_DAYS = 14;
const GROWTH_BYTES = 5 * 1024 * 1024;
const LOOK_BACK_DAYS = 120;

/** The largest folders of a scan, for its summary: `{ key: [count, bytes, oldest] }`: when its oldest file was made, in ms, or null when one has no such date. */
export function summarizeFolders(state) {
  const roots = (state.application?.knownDataDirectories || []).map((d) => d.path).filter(Boolean);
  const keyOf = folderKeyer(state);
  const known = new Map();
  const folders = new Map();
  const seen = new Set();
  for (const a of state.artifacts || []) {
    if (a.quarantined || a.workspaceId || !a.canonicalPath) continue;
    const dir = a.parentDir || a.canonicalPath.slice(0, a.canonicalPath.length - a.name.length);
    if (!known.has(dir)) known.set(dir, containingRoot(a.canonicalPath, roots) ? keyOf(a.canonicalPath) : null);
    const key = known.get(dir);
    if (!key) continue;
    const f = folders.get(key) || [0, 0, Infinity];
    f[0] += 1;
    const inode = a.physicalInodeKey || a.canonicalPath;
    if (!seen.has(inode)) f[1] += a.sizeBytes || 0;
    seen.add(inode);
    // One file without a date, and nothing can be said of the oldest
    const at = Date.parse(a.createdAt || '');
    f[2] = f[2] === null || !Number.isFinite(at) || at <= 0 ? null : Math.min(f[2], at);
    folders.set(key, f);
  }
  return Object.fromEntries([...folders].sort((x, y) => y[1][1] - x[1][1]).slice(0, MAX_FOLDERS_KEPT));
}

/**
 * What the kept summaries of an app say about its folders. `summaries` newest first, the first
 * the scan now shown; only finished scans that counted the same things and listed every file.
 * `movedAt(key)` gives when Atlas last moved a file from a folder, or null.
 */
export function folderTrends(summaries, { movedAt = () => null } = {}) {
  const latest = summaries[0];
  const usable = latest?.folders && !latest.cancelled && !latest.truncated
    ? summaries.filter((s) => s.folders && !s.cancelled && !s.truncated && s.scope === latest.scope && Date.parse(latest.scannedAt) - Date.parse(s.scannedAt) <= LOOK_BACK_DAYS * DAY_MS)
    : [];
  return {
    scans: usable.length,
    of(key) {
      const now = usable[0]?.folders[key];
      if (!now || usable.length < 2) return null;
      // Only as far back as Atlas itself moved nothing from it: that is not the app's doing
      const moved = Date.parse(movedAt(key) || '');
      const steps = [];
      for (const s of usable) {
        const at = Date.parse(s.scannedAt);
        if (Number.isFinite(moved) && at <= moved) break;
        // A folder missing from a full list was too small to be kept, or not there
        if (!s.folders[key]) break;
        steps.push({ at, bytes: s.folders[key][1], oldest: s.folders[key][2] });
      }
      if (steps.length < 2) return null;
      const last = steps[0];
      const first = steps[steps.length - 1];
      const deltaBytes = last.bytes - first.bytes;
      const result = { since: new Date(first.at).toISOString(), scans: steps.length, deltaBytes: Math.abs(deltaBytes) >= GROWTH_BYTES ? deltaBytes : 0, clearedWithinDays: null };
      const dated = steps.every((s) => s.oldest !== null);
      if (steps.length >= CLEARED_SCANS && dated && last.at - first.at >= CLEARED_DAYS * DAY_MS) {
        // Every file there at the first scan is gone or was made again since: the oldest now is newer
        const forward = steps.every((s, i) => i === 0 || steps[i - 1].oldest >= s.oldest);
        if (forward && last.oldest > first.at) result.clearedWithinDays = Math.max(1, Math.ceil(Math.max(...steps.map((s) => s.at - s.oldest)) / DAY_MS));
      }
      return result.deltaBytes || result.clearedWithinDays ? result : null;
    }
  };
}
