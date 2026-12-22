/**
 * What earlier cleanups showed about a folder: how many files were moved from it, how many the
 * user put back, how many the app made again and how many nothing asked for since. From the
 * Quarantine's own records (paths, dates, status) and the files of the current scan; no file
 * is opened.
 *
 * It only ever narrows what is offered: a folder the user put files back from, or chose to keep,
 * is left out of the cleanups the app proposes. It never makes a file's label safer.
 */
import crypto from 'node:crypto';
import { containingRoot, reviewGroupKey } from './review-groups.js';

const DAY_MS = 86400000;
/** How long after a move a file nothing asked for counts as not needed. */
export const QUIET_DAYS = 7;

const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');

/** Names the folder a file is judged by, exactly as the review groups do (IDs as `*`), or null outside the scanned folders. */
export function folderKeyer(state) {
  const roots = [
    ...(state.application?.knownDataDirectories || []).map((d) => d.path),
    ...(state.workspaces || []).map((w) => w.canonicalPath)
  ].filter(Boolean);
  const sessionIds = new Set((state.sessions || []).map((s) => s.externalSessionId).filter(Boolean));
  // The files of one folder share the answer, and a scan asks for every file
  const byFolder = new Map();
  return (filePath) => {
    const folder = filePath.slice(0, Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1);
    if (byFolder.has(folder)) return byFolder.get(folder);
    let key = null;
    if (containingRoot(filePath, roots)) {
      const { root, parts } = reviewGroupKey(filePath, roots, sessionIds);
      key = [norm(root), ...parts].join('/');
    }
    byFolder.set(folder, key);
    return key;
  };
}

const empty = () => ({ moved: 0, putBack: 0, putBackAt: null, madeAgain: 0, quiet: 0 });

/** The sum of several folders' records. */
export function addUpHistory(records) {
  const sum = empty();
  for (const r of records) {
    if (!r) continue;
    for (const k of ['moved', 'putBack', 'madeAgain', 'quiet']) sum[k] += r[k];
    if (r.putBackAt && (!sum.putBackAt || r.putBackAt > sum.putBackAt)) sum.putBackAt = r.putBackAt;
  }
  return sum;
}

/**
 * @param {object} state the active scan
 * @param {object[]} entries every Quarantine record
 * @param {{kept?: Set<string>, suggestAgain?: Object<string, string>}} choices the folders the
 *   user keeps, and those they asked to have suggested again, with when
 */
export function buildCleanupHistory(state, entries, { kept = new Set(), suggestAgain = {} } = {}) {
  const keyOf = folderKeyer(state);
  const there = new Set((state.artifacts || []).filter((a) => !a.quarantined).map((a) => a.canonicalPath));
  const scannedAt = Date.parse(state.scan?.completedAt || state.scan?.startedAt || '');
  const folders = new Map();
  const touched = new Map();
  for (const e of entries || []) {
    const key = e.originalPath ? keyOf(e.originalPath) : null;
    if (!key) continue;
    for (const at of [e.quarantinedAt, e.restoredAt]) if (at && (!touched.has(key) || at > touched.get(key))) touched.set(key, at);
    if (!folders.has(key)) folders.set(key, empty());
    const f = folders.get(key);
    f.moved += 1;
    if (e.status === 'RESTORED') {
      f.putBack += 1;
      if (e.restoredAt && (!f.putBackAt || e.restoredAt > f.putBackAt)) f.putBackAt = e.restoredAt;
    } else if (e.neededAgainAt || there.has(e.originalPath)) {
      f.madeAgain += 1;
    } else if (Number.isFinite(scannedAt) && scannedAt - Date.parse(e.quarantinedAt || '') >= QUIET_DAYS * DAY_MS) {
      f.quiet += 1;
    }
  }
  const leftOutKey = (key) => {
    if (!key) return null;
    if (kept.has(key)) return 'kept';
    const at = folders.get(key)?.putBackAt;
    return at && !(suggestAgain[key] && suggestAgain[key] >= at) ? 'put-back' : null;
  };
  return {
    keyOf,
    folder: (key) => folders.get(key) || null,
    /** When this app last moved a file out of a folder or back into it, or null. */
    lastTouched: (key) => touched.get(key) || null,
    forPath: (filePath) => folders.get(keyOf(filePath)) || null,
    /** Why the app does not propose this file by itself: 'kept', 'put-back' or null. */
    leftOut: (filePath) => leftOutKey(keyOf(filePath))
  };
}

export const leftOutId = (key) => `lo_${crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}`;

/** Files left out of a proposal, by folder, largest first. Each is counted once by its inode. */
export function groupLeftOut(files, history) {
  const groups = new Map();
  const seen = new Set();
  for (const a of files) {
    const key = history.keyOf(a.canonicalPath);
    const reason = history.leftOut(a.canonicalPath);
    if (!key || !reason) continue;
    const g = groups.get(key) || { id: leftOutId(key), key, reason, count: 0, bytes: 0, putBack: history.folder(key)?.putBack || 0, putBackAt: history.folder(key)?.putBackAt || null };
    const inode = a.physicalInodeKey || a.canonicalPath;
    g.bytes += seen.has(inode) ? 0 : a.sizeBytes || 0;
    seen.add(inode);
    g.count += 1;
    groups.set(key, g);
  }
  return [...groups.values()].sort((x, y) => y.bytes - x.bytes || y.count - x.count);
}
