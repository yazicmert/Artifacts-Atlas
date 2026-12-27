import { ArtifactType, RiskCategory } from '../models/entities.js';
import { countedOnce, listedFiles } from './files.js';

/**
 * What each session left behind, and how much of the scan can be traced to a session at all.
 *
 * A session is named on the map by the prompt that started it. Its files are split by how
 * the link is known and where the file is:
 *
 *   output   a tool call of the session wrote the file in a project folder, or changed a
 *            file that already existed elsewhere (the work it delivered)
 *   likely   a command the session ran names the file, or a folder holding it, as its
 *            output (`npm install`, `mkdir out`, `> out.txt`): INFERRED, not recorded.
 *            Measured dependency folders such an output covers are counted apart
 *            (likelyMeasured). Neither output nor cost: it may be the work it delivered.
 *   scratch  a tool call of the session created the file outside every project folder
 *            (screenshots, test files, temporary scripts)
 *   kept     the application keeps the file for the session (its ID is in the path:
 *            tool results, subagent records, todo lists, debug logs) or it was derived
 *            from a file the session wrote
 *   record   the session's own record (transcript and subagent transcripts)
 *
 * Everything but `output` and `likely` is what the session cost beyond the work it delivered.
 * These are lower bounds: files made by commands a session ran count only when the command
 * names them, and never as recorded. Only numbers are produced here; no conversation text,
 * and no command text.
 */

export const COST_PARTS = ['output', 'likely', 'scratch', 'kept', 'record'];

/** Parts that are not counted as what a session cost beyond its work. */
const NOT_COST = new Set(['output', 'likely']);

/** A session counts as possibly running when its record changed this recently. */
export const ACTIVE_SESSION_WINDOW_MS = 60 * 60 * 1000;

/** Whether a session's tool call created the file (rather than changed an existing one). */
function createdBySession(art, opTypeById) {
  return (art.operationIds || []).some((id) => opTypeById.get(id) === 'WRITE');
}

// Only write-type tool calls give a file operationIds (see WRITE_OPERATION_TYPES)
function partOf(art, opTypeById) {
  if (art.artifactType === ArtifactType.SESSION_HISTORY && !art.workspaceId) return 'record';
  if ((art.operationIds || []).length > 0) {
    return !art.workspaceId && createdBySession(art, opTypeById) ? 'scratch' : 'output';
  }
  if (art.provenanceBasis === 'SHELL_OUTPUT') return 'likely';
  return 'kept';
}

const operationTypes = (state) => new Map((state.operations || []).map((op) => [op.id, op.operationType]));

const emptyPart = () => ({ count: 0, bytes: 0 });

/**
 * @returns {{
 *   sessions: Object<string, {parts, likelyMeasured, shared, costCount, costBytes, lastActiveAt, possiblyRunning, recordedOperations}>,
 *   totals: {traced, likely, likelyMeasured, appWide, projects, all}
 * }}
 */
export function computePromptCosts(state, { now = Date.now() } = {}) {
  const live = listedFiles(state);
  const sessions = state.sessions || [];
  const known = new Set(sessions.map((s) => s.id));
  const opTypeById = operationTypes(state);
  const perSession = {};
  for (const s of sessions) {
    perSession[s.id] = {
      parts: Object.fromEntries(COST_PARTS.map((p) => [p, emptyPart()])),
      // Measured dependency folders a command it ran names as output (never listed)
      likelyMeasured: emptyPart(),
      shared: 0,
      costCount: 0,
      costBytes: 0,
      lastActiveAt: s.endedAt || null,
      recordedOperations: Number(s.operationCount || 0)
    };
  }

  // Totals count each physical file once, however many sessions it belongs to
  const totals = {
    traced: emptyPart(),
    likely: emptyPart(),
    likelyMeasured: emptyPart(),
    appWide: emptyPart(),
    projects: emptyPart(),
    all: emptyPart()
  };
  const sizeOf = countedOnce();
  // And each session's own numbers count it once too
  const sizeIn = Object.fromEntries(sessions.map((s) => [s.id, countedOnce()]));
  for (const art of live) {
    const sids = (art.sessionIds || []).filter((sid) => known.has(sid));
    const bytes = sizeOf(art);

    const bucket =
      sids.length > 0
        ? art.provenanceBasis === 'SHELL_OUTPUT'
          ? totals.likely
          : totals.traced
        : art.workspaceId
          ? totals.projects
          : totals.appWide;
    bucket.count += 1;
    bucket.bytes += bytes;
    totals.all.count += 1;
    totals.all.bytes += bytes;

    const part = partOf(art, opTypeById);
    for (const sid of sids) {
      const entry = perSession[sid];
      const own = sizeIn[sid](art);
      entry.parts[part].count += 1;
      entry.parts[part].bytes += own;
      if (sids.length > 1) entry.shared += 1;
      if (!NOT_COST.has(part)) {
        entry.costCount += 1;
        entry.costBytes += own;
      }
      // The newest change to anything the application keeps for the session
      if (part === 'record' || part === 'kept') {
        const at = art.modifiedAt || null;
        if (at && (!entry.lastActiveAt || at > entry.lastActiveAt)) entry.lastActiveAt = at;
      }
    }
  }
  for (const folder of state.scan?.bulkFolders || []) {
    const sids = (folder.sessionIds || []).filter((sid) => known.has(sid));
    if (sids.length === 0) continue;
    totals.likelyMeasured.count += folder.fileCount || 0;
    totals.likelyMeasured.bytes += folder.physicalBytes || 0;
    for (const sid of sids) {
      perSession[sid].likelyMeasured.count += folder.fileCount || 0;
      perSession[sid].likelyMeasured.bytes += folder.physicalBytes || 0;
    }
  }
  for (const entry of Object.values(perSession)) {
    const last = Date.parse(entry.lastActiveAt || '');
    // Without a date a session is never treated as finished
    entry.possiblyRunning = !Number.isFinite(last) || now - last < ACTIVE_SESSION_WINDOW_MS;
  }
  return { sessions: perSession, totals };
}

/**
 * Files that "remove this session's leftovers" may offer: linked to this session only, not
 * in a project folder, not its output (files it changed that existed before), not a file
 * linked to it only by a command it ran (`likely`: never offered), not a session
 * record (removing it would drop the prompt and every link of the session), and not
 * protected. A file it created must not be older than the session. Nothing is offered for
 * a session that may still be running. The cleanup review still checks every file.
 */
export function sessionLeftoverIds(state, sessionId, costs) {
  const entry = costs.sessions[sessionId];
  if (!entry || entry.possiblyRunning) return [];
  const session = (state.sessions || []).find((s) => s.id === sessionId);
  const startedAt = Date.parse(session?.startedAt || '');
  const opTypeById = operationTypes(state);
  return (state.artifacts || [])
    .filter((art) => {
      if (
        art.quarantined ||
        art.workspaceId ||
        (art.peers || []).length > 0 ||
        (art.sessionIds || []).length !== 1 ||
        art.sessionIds[0] !== sessionId ||
        art.cleanupClassification === RiskCategory.PROTECTED
      ) {
        return false;
      }
      const part = partOf(art, opTypeById);
      if (part === 'kept') return true;
      if (part !== 'scratch') return false;
      // Narrowing only: a file born well before the session started was not made by it
      const born = Date.parse(art.createdAt || '');
      return !(Number.isFinite(born) && Number.isFinite(startedAt) && born < startedAt - 60 * 1000);
    })
    .map((art) => art.id);
}
