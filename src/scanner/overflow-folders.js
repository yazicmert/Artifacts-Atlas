import path from 'node:path';
import { isInside } from '../platform/is-inside.js';

/** Past this many folders, files are totalled one folder below the root. */
const MAX_FOLDERS = 5000;
const FOLDERS_KEPT = 200;

/**
 * Files past the file limit, totalled by folder so the map can say where they are. A folder is
 * the walk root plus up to three folders below it.
 */
export class OverflowFolders {
  constructor(roots) {
    this.roots = [...roots].sort((a, b) => b.length - a.length);
    this.byPath = new Map();
  }

  add(filePath, bytes) {
    const root = this.roots.find((r) => filePath !== r && isInside(filePath, r));
    if (!root) return;
    const folders = path.relative(root, path.dirname(filePath)).split(path.sep).filter(Boolean);
    const isNew = !this.byPath.has(path.join(root, ...folders.slice(0, 3)));
    const key = path.join(root, ...folders.slice(0, isNew && this.byPath.size >= MAX_FOLDERS ? 1 : 3));
    if (!this.byPath.has(key)) this.byPath.set(key, { path: key, fileCount: 0, physicalBytes: 0 });
    const folder = this.byPath.get(key);
    folder.fileCount += 1;
    folder.physicalBytes += bytes;
  }

  largest() {
    return [...this.byPath.values()].sort((a, b) => b.physicalBytes - a.physicalBytes).slice(0, FOLDERS_KEPT);
  }
}
