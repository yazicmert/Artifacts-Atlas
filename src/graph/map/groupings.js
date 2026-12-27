/**
 * The other ways to split a scan at the top of the map. Each gives its parts (`buckets`) and says
 * which one a file is in (`keyOf`); a part then opens by folder, like a kind of file or a session.
 */
import { extensionBuckets, extensionKeyOf } from '../editor-extensions.js';
import { NO_EXTENSION, fileTypeOf, groupBy, physicalBytes } from '../files.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_TYPES = 22;

const bucketsOf = (labels) => () => Object.entries(labels).map(([key, label]) => ({ key, label }));

const AGES = [
  ['week', 7],
  ['month', 30],
  ['halfyear', 183],
  ['older', Infinity]
];
function ageOf({ modifiedAt }, now) {
  const days = (now - Date.parse(modifiedAt || '')) / DAY_MS;
  return AGES.find(([, most]) => days <= most)?.[0] || 'unknown';
}

export const typeLabel = (type) => (type === NO_EXTENSION ? 'No extension' : `${type} files`);

function largestTypes(files) {
  const sizes = Array.from(groupBy(files, fileTypeOf), ([type, list]) => ({ type, bytes: physicalBytes(list) }));
  return sizes
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, MAX_TYPES)
    .map(({ type }) => ({ key: type, label: typeLabel(type) }));
}

export const GROUPINGS = {
  risk: {
    buckets: bucketsOf({ LOW: 'Safe to remove', REVIEW: 'Review first', HIGH: 'High risk', PROTECTED: 'Protected' }),
    keyOf: (file) => file.cleanupClassification
  },
  origin: {
    buckets: bucketsOf({ VERIFIED: 'Recorded by a session', INFERRED: 'Likely from this app', UNKNOWN: 'Unknown origin' }),
    keyOf: (file) => file.provenanceConfidence
  },
  age: {
    buckets: bucketsOf({ week: 'Last 7 days', month: '8 to 30 days ago', halfyear: '1 to 6 months ago', older: 'More than 6 months ago', unknown: 'Date unknown' }),
    keyOf: ageOf
  },
  type: { buckets: largestTypes, keyOf: fileTypeOf },
  // An editor's files by the AI extension they belong to (offered when the scan has some)
  extension: { buckets: extensionBuckets, keyOf: extensionKeyOf }
};

export const groupingOf = (name) => (Object.hasOwn(GROUPINGS, name) ? GROUPINGS[name] : null);
