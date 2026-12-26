/**
 * The map is explored one level at a time. Each level is a small graph: the item being looked at in
 * the middle, and what it contains around it (map/level-ids.js lists them). A scan of any size stays
 * readable and fast because no level holds more than a few dozen marks. Levels only describe the
 * scan. Cleanup still moves files one by one.
 */
import { NodeType } from '../models/entities.js';
import { filesOfType, folderLevel, typeLevel } from './map/folder-levels.js';
import { parseLevelId } from './map/level-ids.js';
import { measuredLevel, overflowLevel } from './map/measured.js';
import { scanOf, scopeOf } from './map/scopes.js';
import { groupingLevel, rootLevel, sessionsLevel } from './map/top-levels.js';

/** Each kind of level: how it is built, and the files it stands for (null: it is not there). */
const LEVELS = {
  root: { build: rootLevel, files: (scan) => scan.files },
  grouping: { build: groupingLevel, files: (scan) => scan.files },
  sessions: { build: sessionsLevel, files: (scan) => scan.filesOfSessions() },
  scope: { build: folderLevel, files: (scan, { scope }) => scopeOf(scan, scope)?.files },
  dir: { build: folderLevel, files: (scan, { scope, dir }) => inScope(scan, scope, (own) => own.tree.byPath.get(dir)?.all) },
  type: { build: typeLevel, files: (scan, parsed) => inScope(scan, parsed.scope, (own) => filesOfType(own, parsed)) },
  // Measured folders are never files that can be selected
  measured: { build: measuredLevel, files: () => [] },
  overflow: { build: overflowLevel, files: () => [] }
};

function inScope(scan, id, read) {
  const scope = scopeOf(scan, id);
  return scope && (read(scope) || []);
}

/** The level with its marks, or null for one that is not there. */
export function buildMapLevel(state, levelId = 'root') {
  const parsed = parseLevelId(levelId);
  return parsed && state ? LEVELS[parsed.kind].build(scanOf(state), parsed) : null;
}

/** File ids a level stands for (used by "Select files here"). */
export function levelArtifactIds(state, levelId) {
  const parsed = parseLevelId(levelId);
  const files = parsed && LEVELS[parsed.kind].files(scanOf(state), parsed);
  return files ? files.map((f) => f.id) : null;
}

/**
 * How many matching files each mark of a level holds, so a filtered map keeps the kinds, folders
 * and sessions the files are in. A mark without any is left out. Measured folders list no files.
 * @param {object} level what buildMapLevel gave
 * @param {string[]} ids the matching files (searchFiles)
 */
export function levelMatches(state, level, ids) {
  const wanted = new Set(ids);
  const filesOf = ({ id, nodeType, drillId }) => (nodeType === NodeType.ARTIFACT ? [id] : (drillId && levelArtifactIds(state, drillId)) || []);
  const counts = (level?.nodes || []).map((node) => [node.id, filesOf(node).filter((id) => wanted.has(id)).length]);
  return Object.fromEntries(counts.filter(([, count]) => count));
}
