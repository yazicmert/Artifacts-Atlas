import { answer, refuse } from '../http.js';
import { reviewForClient } from '../client-state.js';
import { groupLeftOut } from '../../../graph/cleanup-history.js';
import { RestoreConflictStrategy } from '../../../models/entities.js';

/** What leaves its place and what comes back: reviews, moves, the Quarantine. */
export function cleanupRoutes(atlas) {
  const { activeService, settings, saveSettings, clock, jobs, options, stateForClient, refreshMenuSummary } = atlas;
  const { appKeyOf, keptGroupsOf, cleanupChoicesOf, reviewViewOf, findReviewGroup, runScheduledDeletions } = atlas;

  const choicesNow = () => cleanupChoicesOf(activeService().activeState);
  const stateNow = () => stateForClient(activeService().activeState);
  /**
   * Moves (or deletes) files while nothing else may: `jobs.move` holds its progress, and
   * `jobs.moveStop` stops it at a file boundary when the app quits.
   */
  const runMove = (kind, total, move) => {
    jobs.move = { kind, done: 0, total };
    jobs.moveStop = new AbortController();
    const run = move({ onProgress: (p) => (jobs.move = { kind, ...p }), signal: jobs.moveStop.signal }).finally(() => {
      jobs.move = null;
      jobs.moveStop = null;
      jobs.moveRun = null;
      refreshMenuSummary();
    });
    jobs.moveRun = run;
    return run;
  };
  return {
    // Review-first files by folder: one decision per group (move to the Quarantine, or keep)
    'GET /api/review-groups': () => ({ review: { ...reviewViewOf(activeService()), homeDir: activeService().platformServices.homeDir } }),

    'POST /api/review-groups/keep': async ({ readBody }) => {
      const body = await readBody();
      const service = activeService();
      const group = findReviewGroup(service, String(body.groupId || ''));
      if (!group) return refuse(404, 'UNKNOWN_GROUP');
      const app = appKeyOf(service.activeState);
      const keys = new Set(keptGroupsOf(service.activeState));
      if (body.keep === false) keys.delete(group.key);
      else keys.add(group.key);
      settings.keptReviewGroups = { ...(settings.keptReviewGroups || {}), [app]: [...keys].slice(0, 500) };
      const appName = service.activeState?.application?.name;
      if (appName) settings.keptReviewGroupNames = { ...(settings.keptReviewGroupNames || {}), [app]: String(appName).slice(0, 120) };
      saveSettings();
      return { review: reviewViewOf(service) };
    },

    'POST /api/cleanup/review': async ({ readBody }) => {
      const body = await readBody();
      return { review: reviewForClient(activeService().prepareCleanupReview(body.artifactIds || [], Boolean(body.allowHighRiskSingleOverride))) };
    },

    'POST /api/cleanup/quarantine': async ({ readBody }) => {
      const { artifactIds, confirmationToken, allowHighRiskSingleOverride, background } = await readBody();
      jobs.moved = null;
      const service = activeService();
      const wanted = { artifactIds: artifactIds || [], confirmationToken, allowHighRiskSingleOverride: Boolean(allowHighRiskSingleOverride) };
      const run = runMove('quarantine', Array.isArray(artifactIds) ? artifactIds.length : 0, (how) => service.executeQuarantineAsync(wanted, how)).then(
        (result) => ({ ok: true, ...result, updatedGraph: undefined, activeState: stateForClient(service.activeState) }),
        (err) => ({ ok: false, error: err.message })
      );
      // The window asks for the result when the move is done, so a long move never runs into
      // a request time limit; without `background` the answer waits for the move
      if (background) {
        run.then((outcome) => (jobs.moved = outcome));
        return answer(202, { ok: true, started: true, progress: jobs.move });
      }
      const outcome = await run;
      return answer(outcome.ok ? 200 : 500, outcome);
    },

    'GET /api/cleanup/quarantine/progress': () => ({ progress: jobs.move, finished: !jobs.move && Boolean(jobs.moved) }),

    'GET /api/cleanup/quarantine/result': () => {
      if (jobs.move) return refuse(409, 'BUSY_MOVING: The move has not finished yet.');
      const outcome = jobs.moved;
      jobs.moved = null;
      if (!outcome) return refuse(404, 'NO_MOVE_RESULT');
      return answer(outcome.ok ? 200 : 409, outcome);
    },

    // The unused-files cleanup: the list of safe files unused for N days, then the confirmed
    // move, with their deletion date
    'POST /api/cleanup/unused/prepare': async ({ readBody }) => {
      const body = await readBody();
      return { cleanup: activeService().prepareUnusedCleanup({ minDays: body.minDays, now: clock(), preview: Boolean(body.preview), choices: choicesNow() }) };
    },

    // Suggested cleanups: folders of the app's own files left untouched, cleared in one step
    'POST /api/cleanup/suggestions': async ({ readBody }) => {
      const body = await readBody();
      return { suggestions: activeService().cleanupSuggestions({ minDays: body.minDays, now: clock(), choices: choicesNow() }) };
    },

    // A folder left out because files were put back from it, or it was kept: suggest it again.
    // Found by its id among the folders left out now, never by a path the window sends.
    'POST /api/cleanup/suggest-again': async ({ readBody }) => {
      const body = await readBody();
      const service = activeService();
      const state = service.activeState;
      const choices = cleanupChoicesOf(state);
      const history = service.cleanupHistory(choices);
      const folder = groupLeftOut((state.artifacts || []).filter((a) => !a.quarantined), history).find((g) => g.id === body.id);
      if (!folder) return refuse(404, 'UNKNOWN_FOLDER');
      const app = appKeyOf(state);
      if (choices.kept.has(folder.key)) {
        settings.keptReviewGroups = { ...(settings.keptReviewGroups || {}), [app]: [...choices.kept].filter((k) => k !== folder.key) };
      }
      if (folder.putBackAt) {
        const at = new Date(Math.max(clock(), Date.parse(folder.putBackAt))).toISOString();
        settings.suggestAgain = { ...(settings.suggestAgain || {}), [app]: Object.fromEntries([...Object.entries(choices.suggestAgain).filter(([k]) => k !== folder.key), [folder.key, at]].slice(-500)) };
      }
      saveSettings();
      return {};
    },

    'POST /api/cleanup/suggested/prepare': async ({ readBody }) => {
      const body = await readBody();
      const groupIds = Array.isArray(body.groupIds) ? body.groupIds.filter((id) => typeof id === 'string').slice(0, 100) : [];
      return { cleanup: activeService().prepareSuggestedCleanup({ groupIds, minDays: body.minDays, now: clock(), choices: choicesNow() }) };
    },

    'POST /api/cleanup/unused': async ({ readBody }) => {
      const { token } = await readBody();
      try {
        const result = await runMove('scheduled', 0, (how) => activeService().executeUnusedCleanup({ token, now: clock(), ...how }));
        return { ...result, activeState: stateNow() };
      } catch (err) {
        return refuse(409, err.message);
      }
    },

    'GET /api/cleanup/unused/progress': () => ({ progress: jobs.move }),

    'POST /api/quarantine/restore-batch': async ({ readBody }) => {
      const body = await readBody();
      const result = activeService().restoreQuarantineBatch({ batchId: String(body.batchId || '') });
      refreshMenuSummary();
      return { ...result, activeState: stateNow() };
    },

    // Emptying the Quarantine: first the list of what has waited long enough, then the
    // confirmed deletion of exactly that list
    'POST /api/quarantine/purge/prepare': () => ({ purge: activeService().preparePurge() }),

    'POST /api/quarantine/purge': async ({ readBody }) => {
      const { token } = await readBody();
      try {
        return await runMove('purge', 0, () => activeService().purgeQuarantine({ token }));
      } catch (err) {
        return refuse(409, err.message);
      }
    },

    'POST /api/cleanup/restore': async ({ readBody }) => {
      const body = await readBody();
      const result = activeService().restoreQuarantineEntry({
        entryId: body.entryId,
        conflictStrategy: body.conflictStrategy || RestoreConflictStrategy.FAIL_IF_EXISTS
      });
      refreshMenuSummary();
      return { ...result, updatedGraph: undefined, activeState: stateNow() };
    },

    // For the tests: the hourly check of the scheduled deletions, now
    ...(options.allowManualScheduledRun ? { 'POST /api/quarantine/run-scheduled': async () => ({ result: await runScheduledDeletions() }) } : {})
  };
}
