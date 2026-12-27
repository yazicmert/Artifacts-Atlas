/** Finding files of a scan by their paths, and what a set of files consists of. No file is opened. */
import { RiskCategory } from '../models/entities.js';
import { foldText } from '../ui/public/network-search.js';
import { largest, listedFiles, physicalBytes } from './files.js';
import { fileNode } from './map/marks.js';

// A path as it is searched: case, accents and the kind of slash do not matter ("gorunum" finds
// "Görünüm", also as a Mac writes it). Kept for as long as the scan's file list exists.
const PLAIN_ASCII = /^[\x00-\x7f]*$/;
const searchKey = (text) => (PLAIN_ASCII.test(text) ? text.toLowerCase() : foldText(text).text).replaceAll('\\', '/');
const keysOfList = new WeakMap();
function searchKeysOf(files) {
  // The path ends with the file name, so one key covers both
  if (!keysOfList.has(files)) keysOfList.set(files, files.map((f) => searchKey(f.canonicalPath)));
  return keysOfList.get(files);
}

/** The words of a query. The window writes the home folder as "~", so a path copied from it is found. */
export function searchWords(query) {
  const words = searchKey(String(query || '')).split(/\s+/);
  return [...new Set(words.map((w) => w.replace(/^~(?=\/)/, '')).filter(Boolean))];
}

const described = (files, limit) => ({ total: files.length, bytes: physicalBytes(files), results: largest(files, limit).map(fileNode) });

/**
 * Files anywhere in the scan whose path holds every word of the query, optionally narrowed by
 * cleanup risk and origin. The map shows one level at a time, so search runs over every
 * listed file, not only the marks on screen. Largest first.
 */
export function searchFiles(state, { query = '', risk = 'ALL', origin = 'ALL', limit = 60 } = {}) {
  const words = searchWords(query);
  const files = state.artifacts || [];
  const keys = words.length ? searchKeysOf(files) : [];
  const isWanted = (f, i) =>
    !f.quarantined && ['ALL', f.cleanupClassification].includes(risk) && ['ALL', f.provenanceConfidence].includes(origin) && words.every((w) => keys[i].includes(w));
  const found = files.filter(isWanted);
  return { ...described(found, limit), ids: found.map((f) => f.id) };
}

/**
 * What one row of the Sizes view consists of: its files by risk, and the largest.
 * @param {string[]} ids the files of the row
 */
export function describeFiles(state, ids, { limit = 25 } = {}) {
  const wanted = new Set(ids);
  const files = listedFiles(state).filter((f) => wanted.has(f.id));
  const risks = {};
  for (const risk of Object.values(RiskCategory)) {
    const own = files.filter((f) => f.cleanupClassification === risk);
    if (own.length) risks[risk] = { count: own.length, bytes: physicalBytes(own) };
  }
  return { ...described(files, limit), risks };
}
