/**
 * How much of the disk a cleanup would give back: files that may go now, what the Quarantine
 * still holds, and the disk's free space. Numbers only. Moving a file to the Quarantine frees
 * nothing (it stays on the disk), so every figure is for after it is deleted from there.
 */
import { suggestionContext, whyNotSuggested } from './cleanup-suggestions.js';

/** Files that can go now: marked safe or suggested, not kept, put back, or of a running session. Each inode once. */
export function reclaimableNow(state, { history = null, now = Date.now() } = {}) {
  const context = suggestionContext(state, { history, now });
  const seen = new Set();
  let count = 0;
  let bytes = 0;
  for (const a of state.artifacts || []) {
    const reason = whyNotSuggested(a, context);
    if (reason) {
      if (a.quarantined || a.cleanupClassification !== 'LOW') continue;
      if (history?.leftOut(a.canonicalPath)) continue;
      if ((a.sessionIds || []).some((sid) => context.costs.sessions[sid]?.possiblyRunning)) continue;
    }
    count += 1;
    const inode = a.physicalInodeKey || a.canonicalPath;
    if (!seen.has(inode)) bytes += a.sizeBytes || 0;
    seen.add(inode);
  }
  return { count, bytes };
}

/**
 * @param {{count: number, bytes: number}} removable
 * @param {{count: number, bytes: number}} held what the Quarantine holds
 * @param {{totalBytes: number, freeBytes: number}|null} disk null when it is not known
 */
export function spaceOutlook(removable, held, disk) {
  const gain = removable.bytes + held.bytes;
  const known = disk && disk.totalBytes > 0 && disk.freeBytes >= 0;
  return {
    removable,
    held,
    gainBytes: gain,
    disk: known ? disk : null,
    freeAfterBytes: known ? Math.min(disk.totalBytes, disk.freeBytes + gain) : null,
    // By how much the free space grows; not said of a full disk
    growthPercent: known && disk.freeBytes > 0 ? (gain / disk.freeBytes) * 100 : null
  };
}
