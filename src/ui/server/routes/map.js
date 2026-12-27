import fs from 'node:fs';
import { answer, refuse } from '../http.js';
import { describeFiles, searchFiles } from '../../../graph/file-search.js';
import { buildMapLevel, levelMatches } from '../../../graph/map-levels.js';
import { fileNode } from '../../../graph/map/marks.js';
import { reportCsv, reportData, reportHtml } from '../../../graph/report.js';
import { sharedProjects } from '../../../graph/peer-links.js';
import { measureSharedCaches } from '../../../graph/shared-caches.js';

/** The map, Sizes, search, selections and Insights. */
export function mapRoutes(atlas) {
  const { activeService, currentMode, clock, jobs, appVersion, exportPath, showInFolder } = atlas;
  const { cleanupChoicesOf, projectLeftovers, copiesOf, copiesStatus, startCopies, sharedCachesByService, editorExtensionsNow } = atlas;
  const { resolveSelection, summarizeSelection, revealPathForId } = atlas;
  const stateNow = () => activeService().activeState;
  const found = (state, { query, risk, origin }) => searchFiles(state, { query, risk, origin });
  const shown = async (target, reveal) => {
    const result = await showInFolder(target);
    return answer(result.ok ? 200 : 404, { ...result, reveal });
  };

  return {
    'POST /api/graph/trace': async ({ readBody }) => {
      const body = await readBody();
      const trace = activeService().inspectNodeProvenance(body.nodeId);
      if (!trace) return refuse(404, 'File not found in this scan');
      const state = stateNow();
      const decision = activeService().explainFile(body.nodeId, { choices: cleanupChoicesOf(state), now: clock() });
      const artifact = (state.artifacts || []).find((a) => a.id === body.nodeId);
      // The file as a mark, for one that is not on the open level of the map
      return { trace, decision, node: artifact ? fileNode(artifact) : null };
    },

    // First prompt of the session(s) behind a node, read from the transcript for display.
    // It is sent to the local window only and is not kept anywhere.
    'POST /api/node/prompt': async ({ readBody }) => {
      const { nodeId } = await readBody();
      return activeService().describeNodePrompts(nodeId);
    },

    // A report of this scan, written to the data folder and shown in Finder / File Explorer
    'POST /api/report': async () => {
      const state = stateNow();
      if (!state?.scan) return refuse(409, 'NO_SCAN');
      const data = reportData(state, { leftovers: projectLeftovers(state), copies: copiesOf(state) });
      const base = exportPath('reports', data.application);
      const htmlPath = `${base}.html`;
      const csvPath = `${base}.csv`;
      fs.writeFileSync(htmlPath, reportHtml(data, { appVersion }));
      fs.writeFileSync(csvPath, reportCsv(data));
      return { htmlPath, csvPath, shown: (await showInFolder(htmlPath)).ok };
    },

    // What a cleanup would give back, against the disk's free space (numbers only)
    'GET /api/insights/space': async () => {
      const service = activeService();
      return { space: await service.spaceOutlook({ choices: cleanupChoicesOf(service.activeState), now: clock(), withDisk: currentMode() === 'live' }) };
    },

    // The projects this app shares with the other apps the user added (graph/peer-links.js)
    'GET /api/insights/shared-projects': () => ({ shared: sharedProjects(stateNow()) }),

    // What each AI extension of the scanned editor left, and where its sessions are kept
    'GET /api/insights/extensions': () => ({ extensions: editorExtensionsNow() }),

    'GET /api/insights/shared-caches': () => ({ shared: sharedCachesByService.get(activeService()) || null }),

    'POST /api/insights/shared-caches': async () => {
      const service = activeService();
      const measured = await measureSharedCaches(service.platformServices);
      const shared = { measuredAt: new Date(clock()).toISOString(), caches: measured.caches };
      sharedCachesByService.set(service, shared);
      return { shared };
    },

    'GET /api/insights/copies': () => ({ copies: copiesStatus() }),

    'POST /api/insights/copies/start': () => ({ copies: startCopies() }),

    'POST /api/insights/copies/cancel': () => {
      if (jobs.copies?.status === 'running') jobs.copies.controller.abort();
      return {};
    },

    'GET /api/project-leftovers': () => ({ leftovers: projectLeftovers(stateNow()) }),

    // Only places the server listed can be shown; a path sent by the window is never opened
    'POST /api/finder/reveal': async ({ readBody }) => {
      const body = await readBody();
      if (!Array.isArray(body.artifactIds)) {
        if (typeof body.targetId !== 'string') return refuse(400, 'NOTHING_TO_SHOW');
        const target = revealPathForId(stateNow(), body.targetId);
        return target ? shown(target, null) : refuse(404, 'UNKNOWN_TARGET');
      }
      // A selection is revealed by what the summary chose for it (a file or a folder)
      const { reveal } = summarizeSelection(stateNow(), body.artifactIds, { withReveal: true });
      if (!reveal) return refuse(404, 'NOTHING_SELECTED');
      // A region is chosen by its place in the list the server worked out, not by a path
      const isChosen = Number.isInteger(body.region);
      const region = reveal.regions[isChosen ? body.region : 0];
      if (!region) return refuse(400, 'UNKNOWN_REGION');
      // With several regions and none chosen, only the list is sent back to choose from
      if (reveal.regionCount > 1 && !isChosen) return { chooseRegion: true, reveal };
      return shown(region.path, reveal);
    },

    'POST /api/selection/resolve': async ({ readBody }) => {
      const body = await readBody();
      const artifactIds = resolveSelection(stateNow(), body);
      if (artifactIds === null) return refuse(400, 'UNKNOWN_SELECTION_KIND');
      return { artifactIds, summary: summarizeSelection(stateNow(), artifactIds) };
    },

    // What one row of the Sizes view consists of
    'POST /api/sizes/row': async ({ readBody }) => {
      const { groupBy, cellId } = await readBody();
      const state = stateNow();
      const ids = resolveSelection(state, { kind: 'cell', groupBy, cellId });
      if (!ids?.length) return refuse(404, 'UNKNOWN_ROW');
      return describeFiles(state, ids);
    },

    // Search over every listed file of the scan, not only the marks of the open level
    'POST /api/search': async ({ readBody }) => {
      const body = await readBody();
      const state = stateNow();
      const { total, bytes, results, ids } = found(state, body);
      // Which marks of the open level hold the matches
      const matches = typeof body.levelId === 'string' ? levelMatches(state, buildMapLevel(state, body.levelId), ids) : null;
      return { total, bytes, results, matches };
    },

    'POST /api/map/level': async ({ readBody }) => {
      const body = await readBody();
      // Session marks carry their first prompt, read now for this response only
      const state = stateNow();
      const level = activeService().decorateLevelWithPrompts(buildMapLevel(state, body.levelId || 'root'));
      if (!level) return refuse(404, 'UNKNOWN_MAP_LEVEL');
      // Opened while searching or filtering: which of its marks hold the matches
      if (body.filter) level.matches = levelMatches(state, level, found(state, body.filter).ids);
      return { level };
    },

    'POST /api/selection/summary': async ({ readBody }) => {
      const { artifactIds } = await readBody();
      return { summary: summarizeSelection(stateNow(), artifactIds) };
    }
  };
}
