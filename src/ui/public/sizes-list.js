/**
 * The rows of the Sizes view, as its tools ask for them: those whose name has every word that is
 * looked for, in the chosen order. Over what the window already has; nothing is asked of the backend.
 */
import { foldText, wordsOf } from './network-search.js';

const ORDERS = {
  bytes: (a, b) => b.bytes - a.bytes,
  files: (a, b) => b.artifactCount - a.artifactCount || b.bytes - a.bytes,
  name: (a, b) => a.label.localeCompare(b.label, 'en', { numeric: true, sensitivity: 'base' })
};

export function sizeRows(cells, { query = '', order = 'bytes' } = {}) {
  const words = wordsOf(query);
  return cells
    .filter((c) => {
      const name = foldText(c.label).text;
      return words.every((w) => name.includes(w));
    })
    .sort(ORDERS[order] || ORDERS.bytes);
}
