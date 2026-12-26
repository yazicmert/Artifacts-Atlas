import { PURGE_WAIT_CHOICES, SCHEDULED_WAIT_CHOICES } from '../../cleanup/cleanup-engine.js';
import { groupFacts } from '../../graph/file-facts.js';
import { reviewGroupsForClient } from '../../graph/review-groups.js';

const NOTHING_DELETED = { deleted: 0, freedBytes: 0, neededAgain: 0, unscheduled: 0 };
const addDeletions = (a, b) => Object.fromEntries(Object.keys(NOTHING_DELETED).map((key) => [key, (a[key] || 0) + (b[key] || 0)]));

/** What the user decided about folders, and the deletions they scheduled. */
export function createCleanupChoices(atlas) {
  const { jobs, services, clock, settings, saveSettings, activeService } = atlas;
  /** Kept for Settings and for the notice at the next start (numbers only). */
  const noteDeletions = (total) => {
    const at = new Date(clock()).toISOString();
    settings.lastScheduledDeletion = { at, ...addDeletions(settings.lastScheduledDeletion || NOTHING_DELETED, total) };
    const { deleted, freedBytes, neededAgain } = addDeletions(settings.scheduledDeletionTotals || NOTHING_DELETED, total);
    settings.scheduledDeletionTotals = { lastAt: at, deleted, freedBytes, neededAgain };
    saveSettings();
    atlas.refreshMenuSummary();
  };

  // Deletions the user scheduled with the unused-files cleanup: checked shortly after start and
  // every hour while the app is open, for every vault in use (see CleanupEngine)
  const runScheduledDeletions = async () => {
    let total = NOTHING_DELETED;
    // Never while files are moving; the next hourly check picks it up
    if (jobs.move) return total;
    for (const service of services.values()) {
      try {
        const result = await service.cleanupEngine.runScheduledDeletions({ now: clock() });
        total = addDeletions(total, result);
        if (result.deleted > 0) service.rebuildActiveGraph();
      } catch {
        // Tried again in an hour
      }
    }
    if (total.deleted > 0 || total.neededAgain > 0 || total.unscheduled > 0) noteDeletions(total);
    return total;
  };

  // Told once: the first bootstrap after it happened gets it, then it is cleared
  const takeScheduledDeletionNotice = () => {
    const notice = settings.lastScheduledDeletion;
    if (notice) {
      settings.lastScheduledDeletion = null;
      saveSettings();
    }
    return notice;
  };

  // Review-first groups the user kept, for the app now scanned
  const appKeyOf = (state) => state?.application?.bundleId || state?.application?.name || 'none';
  const keptGroupsOf = (state) => {
    const kept = settings.keptReviewGroups?.[appKeyOf(state)];
    return new Set(Array.isArray(kept) ? kept : []);
  };

  // What the user decided about folders of the scanned app: kept ones, and those put back from
  // that they want suggested again (graph/cleanup-history.js)
  const cleanupChoicesOf = (state) => {
    const again = settings.suggestAgain?.[appKeyOf(state)];
    return { kept: keptGroupsOf(state), suggestAgain: again && typeof again === 'object' ? again : {} };
  };

  // Apps with kept review groups, in a stable order: the list Settings shows and forgets by
  const keptGroupApps = () =>
    Object.entries(settings.keptReviewGroups || {})
      .filter(([, keys]) => Array.isArray(keys) && keys.length)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([app, keys]) => ({ app, name: settings.keptReviewGroupNames?.[app] || app, keys: keys.filter((k) => typeof k === 'string') }));
  const cleanupSettingsView = () => {
    const q = activeService().quarantineView();
    const batches = q.batches || [];
    // Files still due for deletion; one the app made again has lost its date, so it is not among them
    const waiting = {
      count: batches.reduce((sum, b) => sum + (b.waitingCount || 0), 0),
      batches: batches.length,
      nextDueAt: batches.map((b) => b.dueAt).filter(Boolean).sort()[0] || null
    };
    const { heldCount, heldBytes, oldestHeldAt, purgedCount, purgedBytes } = q;
    return {
      quarantine: { heldCount, heldBytes, oldestHeldAt, purgedCount, purgedBytes, scheduled: waiting },
      scheduledDeletions: settings.scheduledDeletionTotals || null,
      waits: { ...settings.quarantineWaits, manualChoices: PURGE_WAIT_CHOICES, scheduledChoices: SCHEDULED_WAIT_CHOICES },
      kept: keptGroupApps().map((a, index) => ({ index, name: a.name, groups: a.keys.map((label, i) => ({ index: i, label })) }))
    };
  };

  const reviewGroupsOf = (service) => service.reviewGroups({ kept: keptGroupsOf(service.activeState), now: clock() });
  const reviewViewOf = (service) => {
    const history = service.cleanupHistory(cleanupChoicesOf(service.activeState));
    const trends = service.folderTrends(history);
    const withPast = (g) => ({ ...g, history: history.folder(g.key), facts: groupFacts(g, { trends }) });
    const r = reviewGroupsForClient(reviewGroupsOf(service));
    return { ...r, groups: r.groups.map(withPast), kept: r.kept.map(withPast) };
  };

  const findReviewGroup = (service, id) => {
    const r = reviewGroupsOf(service);
    return [...r.groups, ...r.kept].find((g) => g.id === id) || null;
  };

  return { appKeyOf, keptGroupsOf, cleanupChoicesOf, keptGroupApps, cleanupSettingsView, reviewViewOf, findReviewGroup, runScheduledDeletions, takeScheduledDeletionNotice };
}
