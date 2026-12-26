/**
 * Files as a tree of folders. Each folder keeps its direct files and, in the order the files came,
 * every file below it, so a view reads only the folders it shows.
 */
import { folderOf, parentOf, pathBelow, summarize } from './files.js';

const newFolder = (path, parent) => ({ name: parent ? pathBelow(path, parent.path) : '', path, parent, direct: [], all: [], kids: new Map(), summary: null });

/** A folder no file is in any more, for a view that was open on it. */
export const emptyFolder = (path) => newFolder(path, null);

export function buildTree(files) {
  const root = newFolder('/', null);
  const byPath = new Map([['/', root]]);
  const folderAt = (path) => {
    if (byPath.has(path)) return byPath.get(path);
    const parent = folderAt(parentOf(path));
    const folder = newFolder(path, parent);
    parent.kids.set(folder.name, folder);
    byPath.set(path, folder);
    return folder;
  };
  for (const file of files) {
    const own = folderAt(folderOf(file));
    own.direct.push(file);
    for (let folder = own; folder; folder = folder.parent) folder.all.push(file);
  }
  return { root, byPath };
}

/** Skips folders that hold a single subfolder and nothing else, so no click is wasted. */
export function firstWithContents(folder) {
  let at = folder;
  while (at.direct.length === 0 && at.kids.size === 1) [at] = at.kids.values();
  return at;
}

/** File count, bytes and labels of everything in and below a folder, worked out once. */
export function summaryOf(folder) {
  folder.summary ||= summarize(folder.all);
  return { ...folder.summary, riskCounts: { ...folder.summary.riskCounts } };
}
