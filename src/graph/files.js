/** What every view of a scan counts and asks of its files. Pure: from what the scan knows, no file is opened. */
import { RiskCategory } from '../models/entities.js';
import { toPathKey } from '../platform/path-keys.js';

/** The files still there: one in the Quarantine is in no view and no total. */
export const listedFiles = (state) => (state?.artifacts || []).filter((a) => !a.quarantined);

/** What a file is on the disk: two names of one file (a hardlink) are one. */
export const inodeOf = (file) => file.physicalInodeKey || file.canonicalPath;

export const bySizeDesc = (a, b) => b.sizeBytes - a.sizeBytes;

/** What files take together; hardlinked data is counted once. */
export function physicalBytes(files) {
  const seen = new Set();
  let bytes = 0;
  for (const f of files) {
    const inode = inodeOf(f);
    if (seen.has(inode)) continue;
    seen.add(inode);
    bytes += f.sizeBytes || 0;
  }
  return bytes;
}

/** Gives the size of each file it is asked for, and 0 for data it gave before. */
export function countedOnce() {
  const seen = new Set();
  return (file) => {
    const inode = inodeOf(file);
    if (seen.has(inode)) return 0;
    seen.add(inode);
    return file.sizeBytes || 0;
  };
}

/** The items by what `keyOf` says of each, in the order the keys first come up. */
export function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (groups.has(key)) groups.get(key).push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export function countBy(items, keyOf) {
  const counts = {};
  for (const item of items) counts[keyOf(item)] = (counts[keyOf(item)] || 0) + 1;
  return counts;
}

export const riskCountsOf = (files) => countBy(files, (f) => f.cleanupClassification);

/**
 * The label of several files together. It is safe only when every file is; mixed ones are "review
 * first", unless most of them are high risk or protected.
 */
export function summarizeRisk(counts) {
  const present = Object.keys(counts).filter((risk) => counts[risk] > 0);
  if (present.length === 1) return present[0];
  const total = present.reduce((sum, risk) => sum + counts[risk], 0);
  const isMost = (risk) => (counts[risk] || 0) * 2 >= total;
  return [RiskCategory.HIGH, RiskCategory.PROTECTED].find(isMost) || RiskCategory.REVIEW;
}

/** File count, physical bytes and labels of a set of files. */
export function summarize(files) {
  const riskCounts = riskCountsOf(files);
  return { artifactCount: files.length, bytes: physicalBytes(files), riskCounts, riskCategory: summarizeRisk(riskCounts) };
}

/** What a file "is" by its name: its extension, or a short word for one without. */
export const NO_EXTENSION = 'no extension';
export function fileTypeOf({ name }) {
  const text = String(name || '');
  const dot = text.lastIndexOf('.');
  const isEnding = dot > 0 && dot < text.length - 1 && text.length - dot <= 12;
  return isEnding ? text.slice(dot).toLowerCase() : NO_EXTENSION;
}

/* ---------- folders, as '/'-separated keys (platform/path-keys.js) ---------- */

export function parentOf(dir) {
  const cut = dir.lastIndexOf('/');
  return cut <= 0 ? '/' : dir.slice(0, cut);
}

export const folderOf = (file) => (file.parentDir ? toPathKey(file.parentDir) : parentOf(toPathKey(file.canonicalPath)));

/** The part of a folder's path below another one; '' for that folder itself. */
export const pathBelow = (dir, top) => dir.slice(top === '/' ? 1 : top.length + 1);

export const folderName = (dir) => dir.slice(dir.lastIndexOf('/') + 1) || '/';

/** The largest `limit` files, first come first among equals, without sorting them all. */
export function largest(files, limit) {
  const top = [];
  const sizeOf = (f) => f.sizeBytes || 0;
  for (const file of files) {
    if (top.length === limit && sizeOf(file) <= sizeOf(top.at(-1))) continue;
    const at = top.findIndex((f) => sizeOf(f) < sizeOf(file));
    top.splice(at < 0 ? top.length : at, 0, file);
    if (top.length > limit) top.pop();
  }
  return top;
}
