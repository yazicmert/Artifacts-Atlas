import path from 'node:path';
import { SHELL_OUTPUT_OPERATION_TYPES } from '../models/entities.js';

/** A file born this long before its session started was not made by it (narrowing only). */
export const BORN_BEFORE_SESSION_MS = 60 * 1000;

/** A folder and every folder above it. */
function* upwards(folder) {
  for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
    yield dir;
    if (path.dirname(dir) === dir) return;
  }
}

/** The list kept under `key`, made when there is none yet. */
export function listOf(map, key) {
  let list = map.get(key);
  if (!list) map.set(key, (list = []));
  return list;
}

/**
 * Paths named as output by commands sessions ran (SHELL_OUTPUT / SHELL_OUTPUT_DIR operations),
 * indexed by path so a file is matched by looking up itself and the folders above it: the
 * work per file grows with its depth, not with the number of commands. A folder output that is
 * a project folder or an app data folder, or holds one, is not used as a folder: everything a
 * user keeps there would otherwise be linked to one command.
 */
export function buildShellOutputIndex(operations, { blockedRoots = [] } = {}) {
  const exact = new Map();
  const trees = new Map();
  const blocked = new Set(blockedRoots.filter(Boolean).flatMap((root) => [...upwards(root)]));
  let size = 0;
  for (const op of operations) {
    if (!op.targetPath || !SHELL_OUTPUT_OPERATION_TYPES.has(op.operationType)) continue;
    const output = path.resolve(op.targetPath);
    if (blocked.has(output)) continue;
    listOf(op.operationType === 'SHELL_OUTPUT_DIR' ? trees : exact, output).push(op);
    size += 1;
  }
  return {
    size,
    /** The operations whose output is this path or a folder holding it. */
    lookup(filePath) {
      if (size === 0) return [];
      const holding = [...upwards(filePath)].flatMap((dir) => trees.get(dir) || []);
      return [...(exact.get(path.resolve(filePath)) || []), ...holding];
    }
  };
}

/**
 * Dependency and Git folders measured as a whole (`scan.bulkFolders`) are never listed, so a
 * file-by-file link cannot reach them. A folder that is, or lies inside, a command's output
 * (`npm install` -> node_modules, `git clone` -> the clone's .git) gets the IDs of those
 * sessions, so the numbers can count it as likely made with the app. It stays measured only:
 * never listed, never selectable.
 */
export function attributeBulkFolders(bulkFolders, shellIndex) {
  let attributed = 0;
  for (const folder of bulkFolders || []) {
    if (!folder || typeof folder.path !== 'string') continue;
    const ops = shellIndex.lookup(folder.path);
    if (ops.length === 0) {
      delete folder.sessionIds;
      continue;
    }
    folder.sessionIds = Array.from(new Set(ops.map((op) => op.sessionId)));
    attributed += 1;
  }
  return attributed;
}
