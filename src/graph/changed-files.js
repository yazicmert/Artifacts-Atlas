import { fileNode } from './map/marks.js';
import { countedOnce } from './files.js';

/**
 * The files that are new or changed since the scan before this one, from the dates the scan already
 * has, and those followed since this scan (monitoring/folder-follow.js), which it does not hold yet.
 * No file is opened. A date says when a file changed, never who changed it: no session is named here
 * that the scan has not linked itself.
 */
const newestFirst = (a, b) => b.at - a.at || b.sizeBytes - a.sizeBytes;

/** The first `limit` of a list by `compare`, without sorting all of a large one more than once. */
function first(list, compare, limit) {
  return list.sort(compare).slice(0, limit);
}

export function changedSince(state, { limit = 100 } = {}) {
  const since = state?.growth?.previousScannedAt || null;
  const from = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(from)) return { since: null, total: 0, newFiles: 0, newBytes: 0, bytes: 0, results: [] };
  const found = [];
  let newFiles = 0;
  let newBytes = 0;
  let bytes = 0;
  const sizeOf = countedOnce();
  for (const a of state.artifacts || []) {
    if (a.quarantined) continue;
    const born = Date.parse(a.createdAt || '') || 0;
    const changed = a.mtimeMs || Date.parse(a.modifiedAt || '') || 0;
    const at = Math.max(born, changed);
    if (at <= from) continue;
    const isNew = born > from;
    const size = sizeOf(a);
    if (isNew) {
      newFiles += 1;
      newBytes += size;
    }
    bytes += size;
    found.push({ artifact: a, at, sizeBytes: a.sizeBytes || 0, isNew });
  }
  return {
    since,
    total: found.length,
    newFiles,
    newBytes,
    bytes,
    results: first(found, newestFirst, limit).map(({ artifact, at, isNew }) => ({ ...fileNode(artifact), changedAt: new Date(at).toISOString(), isNew }))
  };
}
