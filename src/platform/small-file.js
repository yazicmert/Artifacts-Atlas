import fs from 'node:fs';
import { lstatOrNull } from './lstat-or-null.js';

/** The text of a regular file of at most `limit` bytes, a link not followed; else null. */
export function readSmallFile(file, limit) {
  const st = lstatOrNull(file);
  if (!st?.isFile() || st.size > limit) return null;
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** What such a file holds as JSON; null where it holds none. */
export function readSmallJson(file, limit) {
  const text = readSmallFile(file, limit);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
