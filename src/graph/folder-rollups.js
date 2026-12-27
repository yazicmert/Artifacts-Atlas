/**
 * Where the files are: a short list of folders that together hold every file, for Sizes. It starts
 * at the folder that holds them all and keeps splitting the one with the most files into its
 * subfolders, until the list is detailed enough. A folder with both subfolders and files of its
 * own keeps a separate "files directly inside" entry.
 */
import { fromPathKey } from '../platform/path-keys.js';
import { countedOnce, folderName, pathBelow, riskCountsOf, summarizeRisk } from './files.js';
import { buildTree, firstWithContents } from './folder-tree.js';

export const MAX_FOLDER_ROLLUPS = 40;
/** A folder is split when it holds this share of all files, and at least so many. */
const SPLIT_SHARE = 0.12;
const SPLIT_FILES = 200;

const part = (folder, directOnly = false) => ({ folder, directOnly, files: directOnly ? folder.direct : folder.all });

/** The folder to split next: the one with the most files, when it is worth it. */
function fullest(parts, threshold) {
  const open = parts.filter((p) => !p.directOnly && p.folder.kids.size && (parts.length === 1 || p.files.length >= threshold));
  return open.reduce((most, p) => (!most || p.files.length > most.files.length ? p : most), null);
}

function splitFolders(top, total, maxFolders) {
  const threshold = Math.max(SPLIT_FILES, Math.ceil(total * SPLIT_SHARE));
  const parts = [part(top)];
  for (;;) {
    const next = fullest(parts, threshold);
    if (!next) return parts;
    const { folder } = next;
    const inside = [...Array.from(folder.kids.values(), (kid) => part(kid)), ...(folder.direct.length ? [part(folder, true)] : [])];
    if (parts.length - 1 + inside.length > maxFolders) return parts;
    parts.splice(parts.indexOf(next), 1, ...inside);
  }
}

/** The bytes are physical: data shared through hardlinks is in the folder its first name is in. */
export function buildFolderRollups(files, { maxFolders = MAX_FOLDER_ROLLUPS } = {}) {
  if (!files.length) return [];
  const sizeOf = countedOnce();
  const sizes = new Map(files.map((f) => [f, sizeOf(f)]));
  const top = firstWithContents(buildTree(files).root);
  return splitFolders(top, files.length, maxFolders)
    .map(({ folder, directOnly, files: own }) => {
      const label = pathBelow(folder.path, top.path) || folderName(top.path);
      const riskCounts = riskCountsOf(own);
      return {
        id: `folder:${folder.path}${directOnly ? ':files' : ''}`,
        path: fromPathKey(folder.path),
        label: directOnly ? `${label} (files directly inside)` : label,
        directOnly,
        artifactCount: own.length,
        bytes: own.reduce((sum, f) => sum + sizes.get(f), 0),
        riskCounts,
        riskCategory: summarizeRisk(riskCounts),
        artifactIds: own.map((f) => f.id)
      };
    })
    .sort((a, b) => b.bytes - a.bytes);
}
