import fs from 'node:fs';

/**
 * What stands at a path, links not followed; null when nothing does or it cannot be looked at
 * (a folder that cannot be entered, a disk that stopped answering). One such place never ends a
 * scan. `throwIfNoEntry: false` alone covers only the first.
 */
export function lstatOrNull(p) {
  try {
    return fs.lstatSync(p, { throwIfNoEntry: false }) || null;
  } catch {
    return null;
  }
}
