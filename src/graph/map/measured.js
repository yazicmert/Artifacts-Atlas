/**
 * What a scan measured without listing it: dependency and Git folders, and files past the file
 * limit. They are marks with a size and a file count only: nothing in them is listed, so nothing
 * in them can be selected or cleaned up.
 */
import path from 'node:path';
import { RiskCategory } from '../../models/entities.js';
import { toPathKey } from '../../platform/path-keys.js';
import { groupBy } from '../files.js';
import { firstOf, largestFirst, levelOf, summaryNode } from './marks.js';

export const LEVEL_MAX_MEASURED = 40;
const MEASURED_NOTE = 'Measured as a whole: counted and sized, never listed file by file, and never offered for cleanup.';
const OVERFLOW_NOTE = 'Past the file limit: these files are counted and sized by folder, but not listed, so they cannot be selected. Open the folder to see them.';

const sum = (folders, field) => folders.reduce((total, f) => total + f[field], 0);
const projectOf = (folder) => folder.projectRoot || path.dirname(folder.path);
/** The last two folder names, enough to tell folders apart on the map. */
const shortPath = (folder) => folder.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || folder;

function mark({ folders, at, extra, risk, ...node }) {
  const artifactCount = sum(folders, 'fileCount');
  const riskCounts = risk === RiskCategory.PROTECTED ? { PROTECTED: artifactCount } : {};
  const summary = { artifactCount, bytes: sum(folders, 'physicalBytes'), riskCounts, riskCategory: risk };
  return { ...summaryNode({ ...node, summary, extra: { measuredOnly: true, ...extra, ...(at && { path: toPathKey(at) }) } }), measuredOnly: true };
}
const dependencyMark = (node) => mark({ ...node, risk: RiskCategory.PROTECTED });
const overflowMark = (node) => mark({ ...node, risk: RiskCategory.REVIEW, extra: { pastLimit: true } });

/** The marks these have at the top of the map. */
export function measuredMarks({ scan }) {
  const { bulkFolders = [], overflow } = scan || {};
  return [
    ...(bulkFolders.length ? [dependencyMark({ id: 'measured', label: 'Dependencies & Git (measured)', folders: bulkFolders, drillId: 'measured' })] : []),
    // The total covers every file past the limit, also those beyond the folders kept
    ...(overflow?.fileCount > 0 ? [overflowMark({ id: 'overflow', label: 'Past the file limit (measured)', folders: [overflow], drillId: overflow.folders?.length ? 'overflow' : null })] : [])
  ];
}

/** The largest marks, with what they are and, when there are more, how many. */
function shownWith(note, marks, rest) {
  const first = firstOf(marks, LEVEL_MAX_MEASURED, (n, all) => `${note} Showing the ${n} largest of ${all}${rest}.`);
  return { children: first.shown, note: first.note || note };
}

export function measuredLevel({ state, title }, { project }) {
  const folders = state.scan?.bulkFolders || [];
  const breadcrumb = [{ id: 'root', title }, { id: 'measured', title: 'Dependencies & Git' }];
  if (!project) {
    const projects = Array.from(groupBy(folders, projectOf), ([at, own]) => dependencyMark({ id: `measured:${at}`, label: path.basename(at) || at, folders: own, drillId: `measured:${at}`, at }));
    const center = dependencyMark({ id: 'measured-center', label: `Dependencies & Git (${folders.length})`, folders });
    return levelOf({ id: 'measured', breadcrumb, parentId: 'root', center, ...shownWith(MEASURED_NOTE, largestFirst(projects), ' projects') });
  }
  const own = folders.filter((f) => projectOf(f) === project);
  if (!own.length) return null;
  const id = `measured:${project}`;
  const name = path.basename(project);
  const marks = own.map((f) => dependencyMark({ id: `measured-folder:${f.path}`, label: path.relative(project, f.path) || f.name, folders: [f], at: f.path }));
  return levelOf({
    id,
    breadcrumb: [...breadcrumb, { id, title: name }],
    parentId: 'measured',
    center: dependencyMark({ id: `measured-project:${project}`, label: name, folders: own, at: project }),
    ...shownWith(MEASURED_NOTE, largestFirst(marks), '')
  });
}

export function overflowLevel({ state, title }) {
  const { overflow } = state.scan || {};
  if (!overflow?.folders?.length) return null;
  const marks = overflow.folders.map((f) => overflowMark({ id: `overflow-folder:${f.path}`, label: shortPath(f.path), folders: [f], at: f.path }));
  return levelOf({
    id: 'overflow',
    breadcrumb: [{ id: 'root', title }, { id: 'overflow', title: 'Past the file limit' }],
    parentId: 'root',
    center: overflowMark({ id: 'overflow-center', label: 'Past the file limit', folders: [overflow] }),
    ...shownWith(OVERFLOW_NOTE, marks, ' folders')
  });
}
