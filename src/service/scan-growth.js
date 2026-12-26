/**
 * What changed since an earlier scan of the same application, and this scan's numbers kept for
 * the next one (graph/scan-history.js). Numbers, names and dates only.
 */
import { compareScans, summarizeScanForHistory } from '../graph/scan-history.js';
import { changedSince } from '../graph/changed-files.js';
import { sessionLabel } from '../graph/report.js';

const HISTORY_SHOWN = 12;
const dayOf = (summary) => summary.scannedAt.slice(0, 10);

/**
 * The scans this one may be compared with. "Since the last scan" means one the user started: a
 * refresh is compared with what the scan it refreshes was compared with (`since`), and is itself
 * passed over by the next one.
 */
function earlierScans(all, isRefresh, since) {
  if (isRefresh) return all.filter((s) => since && s.scannedAt <= since);
  const started = all.filter((s) => !s.refresh);
  return started.length ? started : all;
}

/** Of a day's refreshes the last one is kept, and any after which files were moved to the Quarantine. */
function dropReplaced(store, replaced, summary) {
  for (const s of replaced) if (s.refresh && !s.movedBytes && dayOf(s) === dayOf(summary)) store.deleteScanSummary(s.scanId);
}

/** `shown`: the state this scan takes the place of. */
export function compareAndKeep(store, state, { refresh, background, shown }) {
  const summary = summarizeScanForHistory(state);
  if (refresh) summary.refresh = true;
  const takesPlace = refresh && !background;
  const all = store.listScanSummaries(summary.applicationId, 100).filter((s) => !s.cancelled);
  // The newest earlier scan that counted the same things; else the newest, to say why not
  const earlier = earlierScans(all, takesPlace, shown.growth?.previousScannedAt);
  const previous = earlier.find((s) => s.scope === summary.scope) || earlier[0] || null;
  const growth = compareScans(previous, summary);
  if (background) {
    // What the panel says is new, since the last scan the user started
    const { since, total, newFiles, newBytes } = changedSince({ ...state, growth }, { limit: 0 });
    if (since) summary.changed = { since, files: total, newFiles, newBytes };
  }
  // Names for the sessions that grew: their stored title, or their ID (never prompt text)
  const sessions = new Map((state.sessions || []).map((s) => [s.id, s]));
  for (const s of growth.sessions || []) s.label = sessions.has(s.sessionId) ? sessionLabel(sessions.get(s.sessionId)) : 'Session';
  if (state.scan.status !== 'CANCELLED') {
    store.saveScanSummary(summary);
    dropReplaced(store, background ? all : all.filter((s) => takesPlace && s.scanId === shown.scan?.id), summary);
  }
  const history = store
    .listScanSummaries(summary.applicationId, HISTORY_SHOWN)
    .filter((s) => s.scope === summary.scope)
    .map((s) => ({ scannedAt: s.scannedAt, bytes: s.listedBytes + s.measuredBytes }))
    .reverse();
  return { ...growth, history };
}
