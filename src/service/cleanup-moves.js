/**
 * Moving files to the Quarantine, putting them back and emptying it, for the scan shown: what
 * the user confirmed, held against what is there now. The moves themselves, with their own
 * checks, are the CleanupEngine's (AGENTS.md rule 2).
 */
import { computePromptCosts } from '../graph/prompt-costs.js';
import { peerActivity } from '../graph/peer-links.js';
import { confirmationFor, takeConfirmed } from './confirmations.js';

const ROWS_SHOWN = 300;
const PURGE_ROWS_SHOWN = 200;

/* ---------- files that may be moved ---------- */

/**
 * Splits a selection into files that may be reviewed and files of a session that may
 * still be running (changed in the last hour, or with no date). Those are never moved,
 * however they were selected: the tool using them would break.
 */
export function splitBySessionActivity(service, artifactIds) {
  const state = service.activeState;
  const wanted = new Set(artifactIds);
  const selected = state.artifacts.filter((a) => wanted.has(a.id) && !a.quarantined);
  const costs = computePromptCosts(state);
  const runningPeer = peerActivity(state);
  const allowed = [];
  const blocked = [];
  for (const file of selected) {
    const isRunningHere = (file.sessionIds || []).some((id) => costs.sessions[id]?.possiblyRunning);
    const session = isRunningHere ? 'A session this file belongs to' : runningPeer(file) && `A ${runningPeer(file)} session that worked on this file`;
    if (session) blocked.push(blockedAsRunning(file, session));
    else allowed.push(file);
  }
  return { selectionSize: selected.length, allowed, blocked };
}

const blockedAsRunning = (file, session) => ({
  artifactId: file.id,
  name: file.name,
  canonicalPath: file.canonicalPath,
  riskCategory: file.cleanupClassification,
  provenanceConfidence: file.provenanceConfidence,
  code: 'SESSION_MAY_BE_RUNNING',
  reasons: [`${session} changed in the last hour or has no date, so it may still be running. Its files are not moved.`]
});

/* ---------- a review and the move it confirms ---------- */

export function prepareCleanupReview(service, artifactIds, allowHighRiskSingleOverride) {
  const { allowed, blocked, selectionSize } = splitBySessionActivity(service, artifactIds);
  // Bulk rules follow what the user selected, not what is left after setting files aside
  const rules = { authorizedRoots: service.activeState.authorizedRoots, allowHighRiskSingleOverride, selectionSize };
  const review = service.cleanupEngine.prepareCleanupReview({ artifacts: allowed, ...rules });
  // What the user is about to confirm: exactly these files, under these rules, for ten minutes
  service.pendingCleanupReview = review.confirmationToken
    ? { token: review.confirmationToken, eligibleIds: new Set(review.eligibleItems.map((i) => i.artifactId)), rules, preparedAt: Date.now() }
    : null;
  const blockedItems = [...(review.blockedItems || []), ...blocked];
  return { ...review, blockedItems, totalBlockedCount: blockedItems.length };
}

/**
 * What a confirmed move will move, checked again now, and what stays and why.
 *
 * With the review the window just showed, only the files it listed as eligible can move, and each
 * is checked again: a file that changed, vanished or whose session became active since the review
 * stays where it is and is reported, while the others move. Any other token (such as the command
 * line's, from another process) must match a fresh review of the whole selection.
 */
export function planQuarantine(service, { artifactIds = [], confirmationToken, allowHighRiskSingleOverride = false, now = Date.now() }) {
  const pending = takeConfirmed(service, 'pendingCleanupReview', confirmationToken, now);
  const { allowed, blocked: running, selectionSize } = splitBySessionActivity(service, artifactIds);
  const { authorizedRoots, artifacts } = service.activeState;
  if (!pending) {
    return { fromReview: false, engineArgs: { selectionSize, artifacts: allowed, authorizedRoots, confirmationToken, allowHighRiskSingleOverride }, dropped: [], missing: 0 };
  }
  const { eligibleIds } = pending;
  const rules = { ...pending.rules, authorizedRoots };
  const confirmed = allowed.filter((a) => eligibleIds.has(a.id));
  const recheck = service.cleanupEngine.prepareCleanupReview({ artifacts: confirmed, ...rules });
  const stillThere = new Set(artifacts.filter((a) => !a.quarantined).map((a) => a.id));
  const eligible = new Set(recheck.eligibleItems.map((i) => i.artifactId));
  const engineArgs = recheck.confirmationToken && {
    ...rules,
    artifacts: confirmed.filter((a) => eligible.has(a.id)),
    confirmationToken: recheck.confirmationToken,
    reviewed: { ...recheck, blockedItems: [] }
  };
  return {
    fromReview: true,
    engineArgs,
    dropped: [...recheck.blockedItems, ...running.filter((b) => eligibleIds.has(b.artifactId))],
    missing: [...eligibleIds].filter((id) => !stillThere.has(id)).length
  };
}

export function finishQuarantine(service, plan, moved) {
  const result = moved
    ? { ...moved, blockedItems: [...plan.dropped, ...(moved.blockedItems || [])] }
    : { batchId: null, quarantinedEntries: [], blockedItems: plan.dropped };
  if (plan.fromReview) result.leftSinceReview = result.blockedItems.length + plan.missing;
  return afterMove(service, result);
}

/** The map without the files that moved, and with those that came back. */
function afterMove(service, result) {
  service.rebuildActiveGraph();
  return { ...result, updatedGraph: service.activeState.graph, quarantine: quarantineView(service) };
}

/* ---------- putting back ---------- */

/** Puts one file back; the file of the scan at that path is shown again. */
function putBack(service, entry, args, fileOf) {
  const result = service.cleanupEngine.restoreQuarantineEntry(args);
  const file = entry && fileOf(entry.artifactId);
  if (file && result.restoredToPath === file.canonicalPath) file.quarantined = false;
  return result;
}

export function restoreQuarantineEntry(service, { entryId, conflictStrategy }) {
  const entry = service.sqliteStore.getQuarantineEntryById(entryId);
  const fileOf = (id) => service.activeState.artifacts.find((a) => a.id === id);
  return afterMove(service, putBack(service, entry, { entryId, conflictStrategy }, fileOf));
}

/** Puts back every file of one cleanup that is still held; files whose place is taken stay. */
export function restoreQuarantineBatch(service, { batchId }) {
  // By path, so a database is back before the files beside it
  const entries = service.sqliteStore
    .listQuarantineEntries('QUARANTINED')
    .filter((e) => e.batchId === batchId)
    .sort((a, b) => (a.originalPath < b.originalPath ? -1 : 1));
  // One look-up table, not a search of every file per entry
  const files = new Map((service.activeState.artifacts || []).map((a) => [a.id, a]));
  let restored = 0;
  for (const entry of entries) {
    try {
      putBack(service, entry, { entryId: entry.id, conflictStrategy: 'FAIL_IF_EXISTS' }, (id) => files.get(id));
      restored += 1;
    } catch {
      // Its place is taken: it stays in the Quarantine
    }
  }
  service.rebuildActiveGraph();
  return { restored, kept: entries.length - restored, quarantine: quarantineView(service) };
}

/* ---------- the Quarantine ---------- */

/**
 * The Quarantine as the window shows it (see SQLiteStore.quarantineOverview): totals, one row
 * per scheduled cleanup and the newest 300 other entries, each with only what a row shows.
 */
export function quarantineView(service, { now = Date.now() } = {}) {
  const { manualDays, scheduledDays } = service.quarantineWaits;
  const view = service.sqliteStore.quarantineOverview({ limit: ROWS_SHOWN, minAgeDays: manualDays, now });
  const sessionsOf = new Map((service.activeState.artifacts || []).map((a) => [a.id, a.sessionIds]));
  const entries = view.entries.map(({ id, batchId, artifactId, artifactName, originalPath, sizeBytes, sha256, status, quarantinedAt, restoredAt, purgedAt, sessionIds }) => ({
    id,
    batchId,
    artifactName,
    originalPath,
    sizeBytes,
    sha256,
    status,
    quarantinedAt,
    restoredAt,
    purgedAt,
    // Stored with the entry; entries made before this was stored fall back to the scan
    sessionIds: sessionIds?.length ? sessionIds : sessionsOf.get(artifactId) || []
  }));
  return { ...view, scheduledDays, entries };
}

/**
 * What "Empty Quarantine" would delete: entries held as long as the user chose (30 days by default). The confirmation
 * token is bound to exactly this list; anything that changes in between is not deleted.
 */
export function preparePurge(service, { now = Date.now() } = {}) {
  const minAgeDays = service.quarantineWaits.manualDays;
  const entries = service.cleanupEngine.listPurgeableEntries({ now, minAgeDays });
  service.pendingPurge = confirmationFor('purge', entries.map((e) => e.id), { now });
  // The largest are shown; the confirmation still covers exactly the whole list
  const shown = entries.toSorted((a, b) => (b.payloadBytes || 0) - (a.payloadBytes || 0)).slice(0, PURGE_ROWS_SHOWN);
  return {
    minAgeDays,
    token: service.pendingPurge?.token || null,
    count: entries.length,
    totalBytes: entries.reduce((sum, e) => sum + (e.payloadBytes || 0), 0),
    entries: shown.map((e) => ({ id: e.id, artifactName: e.artifactName, originalPath: e.originalPath, sizeBytes: e.payloadBytes, quarantinedAt: e.quarantinedAt }))
  };
}

export async function purgeQuarantine(service, { token, now = Date.now() }) {
  const pending = takeConfirmed(service, 'pendingPurge', token, now);
  if (!pending) throw new Error('PURGE_CONFIRMATION_EXPIRED: Open the list again and confirm.');
  const purged = await service.cleanupEngine.purgeEntries(pending.ids, { now, minAgeDays: service.quarantineWaits.manualDays });
  return {
    purgedCount: purged.length,
    skippedCount: pending.ids.length - purged.length,
    freedBytes: purged.reduce((sum, p) => sum + (p.sizeBytes || 0), 0),
    quarantine: quarantineView(service)
  };
}
