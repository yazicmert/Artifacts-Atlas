/** What a scan found, in numbers: by label and origin, and by whether the app made it. */
import { ProvenanceConfidence } from '../models/entities.js';
import { countBy, countedOnce, listedFiles, physicalBytes, riskCountsOf } from './files.js';

const { VERIFIED, INFERRED, UNKNOWN } = ProvenanceConfidence;

/** Which part of what was found a file is in, see madeWithTotals. */
function partOf(file) {
  if (file.provenanceConfidence === VERIFIED && file.operationIds?.length) return 'recorded';
  if (file.provenanceBasis === 'SHELL_OUTPUT') return 'likely';
  return file.workspaceId ? 'projects' : 'appData';
}

/**
 * What the scan found, split by whether the app made it. Each listed file is in one part,
 * and each physical file is counted once across the parts:
 *   recorded  a write tool call of a session names it (VERIFIED)
 *   likely    a command a session ran names it, or a folder holding it, as its output
 *             (INFERRED); measured dependency folders such an output covers are added apart
 *   appData   everything else outside project folders: the app's own folders
 *   projects  everything else in project folders, with the measured dependency and Git
 *             folders no command's output covers. Not counted as made by the app.
 * Both made-with parts are lower bounds: not every command names what it makes.
 */
export function madeWithTotals(files, bulkFolders = []) {
  const part = () => ({ count: 0, bytes: 0, measuredFileCount: 0, measuredBytes: 0 });
  const totals = { recorded: part(), likely: part(), appData: part(), projects: part() };
  const sizeOf = countedOnce();
  for (const file of files) {
    const own = totals[partOf(file)];
    own.count += 1;
    own.bytes += sizeOf(file);
  }
  for (const folder of bulkFolders || []) {
    const own = folder.sessionIds?.length ? totals.likely : totals.projects;
    own.measuredFileCount += folder.fileCount || 0;
    own.measuredBytes += folder.physicalBytes || 0;
  }
  return totals;
}

function largestOf(files) {
  const top = files.reduce((most, f) => (!most || f.sizeBytes > most.sizeBytes ? f : most), null);
  return top && { id: top.id, name: top.name, sizeBytes: top.sizeBytes };
}

const totalOf = (files) => ({ count: files.length, bytes: physicalBytes(files) });

export function statsOf(state) {
  const files = listedFiles(state);
  const [own, inProjects] = [files.filter((f) => !f.workspaceId), files.filter((f) => f.workspaceId)];
  const origins = countBy(files, (f) => f.provenanceConfidence);
  return {
    artifactCount: files.length,
    sessionCount: state.sessions?.length || 0,
    operationCount: state.operations?.length || 0,
    riskCounts: riskCountsOf(files),
    largestArtifact: largestOf(files),
    // The application's own folders versus files inside project folders
    scopeTotals: { appData: totalOf(own), projects: totalOf(inProjects) },
    // Made with the app (recorded, likely) apart from its own folders and project files
    madeWith: madeWithTotals(files, state.scan?.bulkFolders),
    verifiedArtifactCount: origins[VERIFIED] || 0,
    inferredArtifactCount: origins[INFERRED] || 0,
    unknownArtifactCount: origins[UNKNOWN] || 0,
    // The display splits unknown origin by where the file is; the origin itself stays UNKNOWN
    unknownInProjectsCount: inProjects.filter((f) => f.provenanceConfidence === UNKNOWN).length
  };
}
