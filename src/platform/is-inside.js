import path from 'node:path';

/** Whether a path is a folder or stands somewhere in it. */
export const isInside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
