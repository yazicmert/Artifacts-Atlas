import path from 'node:path';
import { replacedVersionIds } from '../../graph/editor-extensions.js';
import { levelArtifactIds, searchFiles } from '../../graph/map-levels.js';
import { sessionLeftoverIds } from '../../graph/prompt-costs.js';
import { copiesToSelect, findIdenticalFiles } from '../../graph/identical-files.js';
import { projectBuildOutputIds, summarizeProjectLeftovers } from '../../graph/project-leftovers.js';
import { reviewGroupFolder } from '../../graph/review-groups.js';
import { fromPathKey } from '../../platform/path-keys.js';
import { chooseRevealTarget } from '../../graph/reveal-target.js';

// The UI works from summaries. The file list, evidence and edge lists stay on the server:
// a scan can hold hundreds of thousands of files, and the UI asks for file ids only when
// the user selects something (see the /api/selection routes).
export const TREEMAP_GROUPINGS = ['byGroup', 'byWorkspace', 'bySession', 'byFolder'];

const liveFilesOf = (state) => (state.artifacts || []).filter((a) => !a.quarantined);
const idsOf = (files) => files.map((a) => a.id);
/** Those of the ids whose file is still listed. */
const stillListed = (state, ids) => {
  const listed = new Set(idsOf(liveFilesOf(state)));
  return (ids || []).filter((id) => listed.has(id));
};

/** What the user selected or pointed at, as file ids, totals or a place on the disk. */
export function createSelections(atlas) {
  const { activeService, jobs } = atlas;

  /** The identical files found in this scan, once they were searched. */
  const copiesOf = (state) => (jobs.copies && jobs.copies.scanId === state.scan?.id ? jobs.copies.result : null);
  const leftoverRow = (state, id) => {
    const leftovers = projectLeftovers(state);
    return [...(leftovers?.worktrees || []), ...(leftovers?.buildProjects || [])].find((r) => r.id === id);
  };

  // File ids for a selection the user made by description rather than one by one, by its kind.
  // `needs`: the field that has to be a text; without it the kind is not understood.
  const SELECTIONS = {
    'review-group': {
      needs: 'groupId',
      ids: (state, { groupId }) => {
        const group = atlas.findReviewGroup(activeService(), groupId);
        const ids = new Set(group?.artifactIds);
        return idsOf(liveFilesOf(state).filter((a) => ids.has(a.id) && a.cleanupClassification === 'REVIEW'));
      }
    },
    // The versions of an AI extension its editor replaced (one extension's, or all with '*')
    'replaced-extensions': { needs: 'extension', ids: (state, { extension }) => replacedVersionIds(state, extension) },
    safe: { ids: (state) => idsOf(liveFilesOf(state).filter((a) => a.cleanupClassification === 'LOW')) },
    level: { ids: (state, { levelId }) => stillListed(state, levelArtifactIds(state, levelId)) },
    // The files a finished session left behind outside your projects (see prompt-costs.js)
    'session-leftovers': { needs: 'sessionId', ids: (state, { sessionId }) => (state.promptCosts ? sessionLeftoverIds(state, sessionId, state.promptCosts) : null) },
    // All copies but one of a group of identical files (never the kept one, never protected)
    copies: {
      needs: 'groupId',
      ids: (state, { groupId }) =>
        (copiesOf(state)?.groups || []).filter((g) => groupId === '*' || g.id === groupId).flatMap((g) => copiesToSelect(g, state))
    },
    // The build outputs of one listed worktree or project
    'project-build': {
      needs: 'targetId',
      ids: (state, { targetId }) => {
        const row = leftoverRow(state, targetId);
        return row ? projectBuildOutputIds(state, row.path) : [];
      }
    },
    search: {
      ids: (state, body) => {
        const { query, risk, origin } = body;
        const isAsked = String(query || '').trim() || (risk || 'ALL') !== 'ALL' || (origin || 'ALL') !== 'ALL';
        return isAsked ? searchFiles(state, body).ids : [];
      }
    },
    cell: {
      ids: (state, { groupBy, cellId }) => {
        if (!TREEMAP_GROUPINGS.includes(groupBy)) return null;
        const cell = (state.graph?.treemap?.[groupBy] || []).find((c) => c.id === cellId);
        return stillListed(state, cell?.artifactIds);
      }
    }
  };
  /** The ids, or null for a kind that is not known. */
  const resolveSelection = (state, body) => {
    const selection = Object.hasOwn(SELECTIONS, body.kind) ? SELECTIONS[body.kind] : null;
    if (!selection || (selection.needs && typeof body[selection.needs] !== 'string')) return null;
    return selection.ids(state, body);
  };

  // Files with identical content, searched only when the user asks (see identical-files.js)
  const copiesStatus = () => {
    const state = activeService().activeState;
    if (!jobs.copies || jobs.copies.scanId !== state?.scan?.id) return { status: 'idle' };
    const { controller, ...rest } = jobs.copies;
    return rest;
  };

  const startCopies = () => {
    const state = activeService().activeState;
    if (!state?.scan) return { status: 'idle' };
    if (jobs.copies && jobs.copies.scanId === state.scan.id && jobs.copies.status === 'running') return copiesStatus();
    const controller = new AbortController();
    jobs.copies = { scanId: state.scan.id, status: 'running', progress: { doneBytes: 0, totalBytes: 0 }, result: null, controller };
    const job = jobs.copies;
    findIdenticalFiles(state, { signal: controller.signal, onProgress: (p) => (job.progress = p) })
      .then((result) => Object.assign(job, { status: 'done', result }))
      .catch((err) => Object.assign(job, { status: err.message === 'CANCELLED' ? 'cancelled' : 'failed', error: err.message }));
    return copiesStatus();
  };

  // Worktrees and build outputs of this scan (see project-leftovers.js), worked out once per scan,
  // move or restore: each makes a new graph
  let leftoversCache = null;
  const projectLeftovers = (state) => {
    if (!state?.scan) return null;
    if (!leftoversCache || leftoversCache.graph !== state.graph) {
      leftoversCache = {
        graph: state.graph,
        value: summarizeProjectLeftovers(state, { readGitMetadata: Boolean(state.scan.scope?.dependencyFolders) })
      };
    }
    return leftoversCache.value;
  };

  // Caches AI tools share, measured when the user asks; kept per service (sample or real home)
  const sharedCachesByService = new WeakMap();

  /** The folder a mark of the map stands for (`dir:…::<path>`), when files are listed in it. */
  const folderOfMark = (state, key) => {
    const folder = fromPathKey(key);
    const inside = folder.endsWith(path.sep) ? folder : folder + path.sep;
    return liveFilesOf(state).some((a) => a.canonicalPath === folder || a.canonicalPath.startsWith(inside)) ? folder : null;
  };
  // Marks named by what they stand for, each with how its place is found
  const PLACES = [
    [/^review-group:(rg_[0-9a-f]{16})$/, (state, id) => {
      const group = atlas.findReviewGroup(activeService(), id);
      return group ? reviewGroupFolder(group) : null;
    }],
    [/^shared-cache:(.+)$/, (state, id) => (sharedCachesByService.get(activeService())?.caches || []).find((c) => c.id === id)?.path],
    [/^(?:dir|type):.*?::(\/[^]*?)(?:::[^:]*)?$/, folderOfMark],
    [/^overflow-folder:(.+)$/, (state, folder) => (state.scan?.overflow?.folders || []).find((f) => f.path === folder)?.path],
    [/^measured(?:-folder|-project)?:(.+)$/, (state, folder) => ((state.scan?.bulkFolders || []).some((f) => f.path === folder || f.projectRoot === folder) ? folder : null)]
  ];
  // The folder or file behind a mark of the map, a worktree or a project. Only places the scan
  // listed can be shown; the client never names a path here.
  const revealPathForId = (state, id) => {
    if (!state) return null;
    for (const [pattern, placeOf] of PLACES) {
      const match = pattern.exec(id);
      if (match) return placeOf(state, match[1]) || null;
    }
    return liveFilesOf(state).find((a) => a.id === id)?.canonicalPath || leftoverRow(state, id)?.path || null;
  };

  // Count, physical size and first path for a set of file ids.
  const summarizeSelection = (state, artifactIds, { withReveal = false } = {}) => {
    const wanted = new Set(Array.isArray(artifactIds) ? artifactIds : []);
    const chosen = liveFilesOf(state).filter((a) => wanted.has(a.id));
    // A file with several names is on the disk once
    const byInode = new Map();
    for (const a of chosen) {
      const key = a.physicalInodeKey || a.canonicalPath;
      if (!byInode.has(key)) byInode.set(key, a.sizeBytes || 0);
    }
    return {
      count: chosen.length,
      physicalBytes: [...byInode.values()].reduce((sum, bytes) => sum + bytes, 0),
      firstName: chosen.length ? chosen[0].name : null,
      firstPath: chosen.length ? chosen[0].canonicalPath : null,
      // What Show in Finder / File Explorer opens; worked out only when asked for
      reveal: withReveal
        ? chooseRevealTarget(
            chosen.map((a) => ({ path: a.canonicalPath, bytes: a.sizeBytes || 0 })),
            // Paths on disk follow the system this runs on, whatever layout the home folder has
            { homeDir: activeService().platformServices.homeDir, pathApi: path }
          )
        : undefined
    };
  };

  return { resolveSelection, copiesOf, copiesStatus, startCopies, projectLeftovers, sharedCachesByService, revealPathForId, summarizeSelection };
}
