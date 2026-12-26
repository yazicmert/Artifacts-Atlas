/**
 * The two cleanups whose files are deleted on a date (AGENTS.md rule 2): safe files that went
 * unused, and the folders of its own files the app has not touched. Which files, what the user
 * confirms, and the move.
 */
import { SCHEDULED_BY_SUGGESTED_CLEANUP, SCHEDULED_BY_UNUSED_CLEANUP } from '../cleanup/cleanup-engine.js';
import { groupSuggestions, suggestionCandidates, summarizeSuggestions, SUGGESTION_DAY_CHOICES, SUGGESTION_DEFAULT_DAYS } from '../graph/cleanup-suggestions.js';
import { groupLeftOut } from '../graph/cleanup-history.js';
import { confirmationFor, takeConfirmed } from './confirmations.js';
import { quarantineView, splitBySessionActivity } from './cleanup-moves.js';

/** How long a safe file must have gone unused to be offered by the unused-files cleanup. */
export const UNUSED_DEFAULT_DAYS = 30;
export const UNUSED_DAY_CHOICES = [30, 90, 180];

const DAY_MS = 86400000;
const oneOf = (choices, days, fallback) => (choices.includes(Number(days)) ? Number(days) : fallback);
const suggestionDays = (days) => oneOf(SUGGESTION_DAY_CHOICES, days, SUGGESTION_DEFAULT_DAYS);
const unusedDays = (days) => oneOf(UNUSED_DAY_CHOICES, days, UNUSED_DEFAULT_DAYS);

/** Not changed since `cutoff`, nor opened where the system records it (an access time only rules a file out, never in). */
function isUnusedSince(file, cutoff) {
  const changed = Date.parse(file.modifiedAt || '');
  const opened = Date.parse(file.accessedAt || '');
  return Number.isFinite(changed) && changed <= cutoff && !(opened > cutoff);
}

/** The space files take on disk: a hardlinked file is one file there and counts once. */
function diskSpace() {
  const seen = new Set();
  return (key, bytes) => {
    if (seen.has(key)) return 0;
    seen.add(key);
    return bytes || 0;
  };
}

/**
 * Safe files that have not been used for minDays. The confirmation is bound to this exact list
 * and the date they will be deleted.
 */
export function prepareUnusedCleanup(service, { minDays, now = Date.now(), preview = false, choices = {} } = {}) {
  const days = unusedDays(minDays);
  const cutoff = now - days * DAY_MS;
  const unused = (service.activeState.artifacts || []).filter((a) => !a.quarantined && a.cleanupClassification === 'LOW' && isUnusedSince(a, cutoff));
  // Folders the user keeps, or put files back from, are theirs to decide
  const history = service.cleanupHistory(choices);
  const candidates = unused.filter((a) => !history.leftOut(a.canonicalPath));
  return {
    minDays: days,
    dayChoices: UNUSED_DAY_CHOICES,
    leftOut: groupLeftOut(unused, history),
    ...stage(service, candidates, { scheduledBy: SCHEDULED_BY_UNUSED_CLEANUP, now, preview })
  };
}

/** Suggested cleanups for the Insights card: folders of the app's own files left untouched. */
export function cleanupSuggestions(service, { minDays, now = Date.now(), choices = {} } = {}) {
  const suggestions = summarizeSuggestions(service.activeState, { minDays: suggestionDays(minDays), now, history: service.cleanupHistory(choices) });
  return { ...suggestions, deleteAfterDays: service.quarantineWaits.scheduledDays };
}

/**
 * The files of the suggested folders the user ticked, worked out again now. The confirmation
 * is bound to this exact list and its deletion date, like the unused cleanup's.
 */
export function prepareSuggestedCleanup(service, { groupIds = [], minDays, now = Date.now(), choices = {} } = {}) {
  const state = service.activeState;
  const days = suggestionDays(minDays);
  const suggested = suggestionCandidates(state, { minDays: days, now, history: service.cleanupHistory(choices) });
  const groups = groupSuggestions(state, suggested).filter((g) => groupIds.includes(g.id));
  const ids = new Set(groups.flatMap((g) => g.artifactIds));
  const candidates = state.artifacts.filter((a) => ids.has(a.id));
  return {
    minDays: days,
    dayChoices: SUGGESTION_DAY_CHOICES,
    folders: groups.map(({ id, folder, topLevel, count, bytes }) => ({ id, folder, topLevel, count, bytes })),
    reviewCount: candidates.filter((a) => a.cleanupClassification !== 'LOW').length,
    ...stage(service, candidates, { scheduledBy: SCHEDULED_BY_SUGGESTED_CLEANUP, now })
  };
}

/**
 * The list, its deletion date and, unless only previewed, the one-use confirmation for it.
 * A preview (the Insights card) never replaces a confirmation the user is looking at.
 */
function stage(service, candidates, { scheduledBy, now, preview = false }) {
  const deleteAfterDays = service.quarantineWaits.scheduledDays;
  const purgeAt = new Date(now + deleteAfterDays * DAY_MS).toISOString();
  const kind = scheduledBy === SCHEDULED_BY_UNUSED_CLEANUP ? 'unused' : 'suggested';
  if (!preview) service.pendingUnusedCleanup = confirmationFor(kind, candidates.map((a) => a.id), { now, bound: { scheduledBy, purgeAt } });
  const kinds = new Map();
  const onDisk = diskSpace();
  let bytes = 0;
  for (const { artifactType, physicalInodeKey, canonicalPath, sizeBytes } of candidates) {
    if (!kinds.has(artifactType)) kinds.set(artifactType, { artifactType, count: 0, bytes: 0 });
    const size = onDisk(physicalInodeKey || canonicalPath, sizeBytes);
    kinds.get(artifactType).count += 1;
    kinds.get(artifactType).bytes += size;
    bytes += size;
  }
  return {
    scheduledBy,
    deleteAfterDays,
    purgeAt,
    token: preview ? null : service.pendingUnusedCleanup?.token || null,
    count: candidates.length,
    bytes,
    kinds: [...kinds.values()].sort((a, b) => b.bytes - a.bytes)
  };
}

/** Moves the confirmed list to the Quarantine, to be deleted on its date unless made again. */
export async function executeUnusedCleanup(service, { token, now = Date.now(), onProgress, signal = null } = {}) {
  const pending = takeConfirmed(service, 'pendingUnusedCleanup', token, now);
  if (!pending) throw new Error('CLEANUP_CONFIRMATION_EXPIRED: Open the list again and confirm.');
  const { purgeAt, scheduledBy } = pending;
  // Files of a session that became active since stay where they are
  const { allowed } = splitBySessionActivity(service, pending.ids);
  // The cleanup review still checks every file (changed files, places, …)
  const selection = { artifacts: allowed, authorizedRoots: service.activeState.authorizedRoots, selectionSize: allowed.length };
  const { confirmationToken } = service.cleanupEngine.prepareCleanupReview(selection);
  // Without a token none of the files can move any more: all changed, vanished or are in use
  const { batchId, quarantinedEntries } = confirmationToken
    ? await service.cleanupEngine.executeQuarantineAsync({ ...selection, confirmationToken, schedule: { purgeAt, scheduledBy } }, { onProgress, signal })
    : { batchId: null, quarantinedEntries: [] };
  service.rebuildActiveGraph();
  const files = new Map(allowed.map((a) => [a.id, a]));
  const onDisk = diskSpace();
  return {
    batchId,
    purgeAt,
    movedCount: quarantinedEntries.length,
    movedBytes: quarantinedEntries.reduce((sum, e) => sum + onDisk(files.get(e.artifactId)?.physicalInodeKey || e.originalPath, e.sizeBytes), 0),
    blockedCount: pending.ids.length - quarantinedEntries.length,
    quarantine: quarantineView(service)
  };
}
