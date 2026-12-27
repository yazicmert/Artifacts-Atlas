/**
 * What is told of a file's lines, from the line numbers of its recorded changes (line-origins.js),
 * for the prompts that are shown.
 */
import { NO_PROMPT, lineMoments, lineOrigins } from '../line-origins.js';

/** A file saved this much after its last recorded change was changed by something else since. */
export const SAVED_LATER_MS = 2 * 60 * 1000;

/** A file's changes, each once and in their order; null when one has no time, as what came first is not known. */
export function inOrder(changes) {
  if (changes.some((c) => c.at === null)) return null;
  const seen = new Set();
  const once = changes.filter((c) => {
    // A session continued as another one can hold the same call twice
    const key = c.call ? `${c.call}|${c.at}` : null;
    return !key || (!seen.has(key) && seen.add(key));
  });
  // Undone, or changed by hand before it was kept: from then on nothing is known of its lines
  const lost = once.filter((c) => c.after).map((c) => ({ of: NO_PROMPT, at: Math.max(c.at, c.after), place: null }));
  return [...once, ...lost].sort((a, b) => a.at - b.at);
}

/**
 * Which shown prompt last changed which lines of a file, or null when no line can be told: `runs`
 * from top to bottom, `prompt` null for a line whose prompt is not known; `length` null when how
 * long the file was is not recorded; `at` the last recorded change, and `later` whether the file
 * was saved after it, so its lines may be elsewhere now.
 */
export function linesOf(once, shownOf, savedAt) {
  if (!once) return null;
  const { runs, length } = lineOrigins(once.map((c) => ({ id: shownOf.get(c.of) ?? null, place: c.place })));
  const known = runs.reduce((n, r) => n + (r.id === null ? 0 : r.n), 0);
  if (!known) return null;
  const { at } = once.at(-1);
  return { runs: runs.map((r) => ({ n: r.n, prompt: r.id })), known, length, at, later: savedAt !== null && savedAt > at + SAVED_LATER_MS };
}

/** Where each shown prompt changed a file, and how long the file was then (lineMoments): numbers only. */
export function momentsOf(once, shownOf) {
  if (!once) return [];
  return lineMoments(once.map((c) => ({ id: shownOf.get(c.of) ?? null, at: c.at, place: c.place })))
    .filter((m) => m.spans.length || m.cuts.length || m.near)
    .map(({ id, ...m }) => ({ prompt: id, ...m }));
}

/** By shown prompt, how many of its links lead to a prompt that is not shown. */
function linksElsewhere(links) {
  const n = new Map();
  const count = (one, other) => {
    if (one !== null && other === null) n.set(one, (n.get(one) || 0) + 1);
  };
  for (const { from, to } of links) {
    count(from, to);
    count(to, from);
  }
  return n;
}

/**
 * What became of each shown prompt's lines in a file, for its chain: `links` from the prompt whose
 * lines (or what stood in their place) were taken out to the one that did it, and by prompt
 * (`of`) what is not recorded about it. A prompt that is not shown is left out and counted
 * (`elsewhere`). `places`: lines more than one prompt changed, top to bottom.
 */
export function chainOf(chain, shownOf) {
  const shown = (id) => shownOf.get(id) ?? null;
  const links = chain.links.map((l) => ({ ...l, from: shown(l.from), to: shown(l.to) }));
  const elsewhere = linksElsewhere(links);
  return {
    links: links.filter((l) => l.from !== null && l.to !== null),
    of: [...chain.by]
      .filter(([id]) => shown(id) !== null)
      .map(([id, b]) => ({ ...b, prompt: shown(id), lost: b.lost !== null, lostBy: b.lost === null ? null : shown(b.lost), elsewhere: elsewhere.get(shown(id)) || 0 })),
    places: chain.places.map(({ from, to, ids }) => ({ from, to, prompts: ids.map(shown).filter((x) => x !== null), more: ids.filter((id) => shown(id) === null).length }))
  };
}
