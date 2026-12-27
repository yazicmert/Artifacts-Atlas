/** The Sizes view: what the files take, by kind, project, session and folder. No physical file is counted twice. */
import { RiskCategory } from '../models/entities.js';
import { countedOnce, groupBy, listedFiles, physicalBytes, riskCountsOf, summarizeRisk } from './files.js';
import { buildFolderRollups } from './folder-rollups.js';

const byBytesDesc = (a, b) => b.bytes - a.bytes;
const withBytes = (rows) => rows.filter((row) => row.bytes > 0).sort(byBytesDesc);
const row = (id, label, files, bytes) => ({ id, label, bytes, riskCategory: summarizeRisk(riskCountsOf(files)), artifactIds: files.map((f) => f.id), artifactCount: files.length });

/** All files together, and by label; what is not one of the first three counts as protected. */
function totalsOf(files) {
  const sizeOf = countedOnce();
  const bytes = { [RiskCategory.LOW]: 0, [RiskCategory.REVIEW]: 0, [RiskCategory.HIGH]: 0, [RiskCategory.PROTECTED]: 0 };
  for (const f of files) bytes[f.cleanupClassification in bytes ? f.cleanupClassification : RiskCategory.PROTECTED] += sizeOf(f);
  return {
    totalPhysicalBytes: Object.values(bytes).reduce((sum, n) => sum + n, 0),
    reclaimablePhysicalBytes: bytes[RiskCategory.LOW],
    reviewPhysicalBytes: bytes[RiskCategory.REVIEW],
    highRiskPhysicalBytes: bytes[RiskCategory.HIGH],
    protectedOrUncertainPhysicalBytes: bytes[RiskCategory.PROTECTED]
  };
}

const kindRow = (g) => ({ id: g.id, label: g.name, riskCategory: g.riskSummary, bytes: g.deduplicatedBytes, artifactType: g.artifactType, artifactCount: g.artifactIds.length, artifactIds: g.artifactIds });

/** By project folder, and what is in none: the app's own folders. Data in two of them counts in each. */
function workspaceRows({ application, workspaces }, files) {
  const names = new Map((workspaces || []).map((w) => [w.id, `Workspace: ${w.name}`]));
  const own = `${application?.name || 'Application'} Data Containers`;
  return Array.from(groupBy(files, (f) => f.workspaceId || '__app_container__'), ([id, list]) => row(id, names.get(id) || own, list, physicalBytes(list)));
}

const SHARED = '__shared_multi_session__';
const NO_SESSION = '__unattributed_session__';

/** By session; a file of several is in a row of its own, so that nothing is counted twice across them. */
function sessionRows({ sessions }, files) {
  const labels = new Map([[SHARED, 'Shared by several sessions'], [NO_SESSION, 'The app as a whole (no session)'], ...(sessions || []).map((s) => [s.id, s.title])]);
  const rowOf = ({ sessionIds: ids }) => (ids.length > 1 ? SHARED : ids[0] || NO_SESSION);
  const sizeOf = countedOnce();
  const sizes = new Map(files.map((f) => [f, sizeOf(f)]));
  return Array.from(groupBy(files, rowOf), ([id, list]) => row(id, labels.get(id) || `Session ${id}`, list, list.reduce((sum, f) => sum + sizes.get(f), 0)));
}

export function sizesOf(state) {
  const files = listedFiles(state);
  return {
    ...totalsOf(files),
    byGroup: withBytes((state.artifactGroups || []).map(kindRow)),
    byWorkspace: withBytes(workspaceRows(state, files)),
    bySession: withBytes(sessionRows(state, files)),
    byFolder: buildFolderRollups(files)
  };
}
