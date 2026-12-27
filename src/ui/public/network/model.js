/** What the Network view draws from the data it got: a page of prompts and files, and what one prompt or file is linked to. Pure. */
export const PROMPTS_PER_PAGE = 16;
export const FILES_PER_PAGE = 22;

/** The prompts of a page and the files they share it with, in an order that crosses few links. */
export function networkPage(net, page = 0) {
  // Newest on top; a prompt that only touched hubs has no link to draw
  // (in a small project every file can be one: then they are what there is to draw)
  const hubsDrawn = !net.prompts.some((p) => p.files.some((f) => !net.files[f.file].hub));
  const draws = (f) => hubsDrawn || !net.files[f.file].hub;
  const drawn = net.prompts.map((p, i) => i).filter((i) => net.prompts[i].files.some(draws)).reverse();
  const prompts = drawn.slice(page * PROMPTS_PER_PAGE, (page + 1) * PROMPTS_PER_PAGE);
  const row = new Map(prompts.map((p, r) => [p, r]));
  const touched = new Map();
  for (const p of prompts) {
    for (const f of net.prompts[p].files) {
      if (!draws(f)) continue;
      const t = touched.get(f.file) || touched.set(f.file, { changed: 0, links: 0, rows: 0 }).get(f.file);
      t.links += 1;
      t.rows += row.get(p);
      if (f.changed) t.changed += 1;
    }
  }
  // Those that join prompts first, then those that were changed
  const ranked = [...touched].sort((a, b) => b[1].links - a[1].links || b[1].changed - a[1].changed || a[0] - b[0]);
  const files = ranked.slice(0, FILES_PER_PAGE).sort((a, b) => a[1].rows / a[1].links - b[1].rows / b[1].links || a[0] - b[0]).map(([f]) => f);
  return { prompts, files, moreFiles: ranked.length - files.length, hubsDrawn, onlyHubs: net.prompts.filter((p) => p.files.length).length - drawn.length, pages: Math.max(1, Math.ceil(drawn.length / PROMPTS_PER_PAGE)) };
}

/** What a prompt built on, and which later ones came back to what it left. */
export function promptNeighbours(net, index) {
  const files = [...net.prompts[index].files].sort((a, b) => Number(net.files[a.file].hub) - Number(net.files[b.file].hub));
  return {
    // A file it looked at and then changed stands on the side of what came out, marked
    read: files.filter((f) => f.read && !f.changed),
    // The most changed first, where the lines are known
    changed: files.filter((f) => f.changed).sort((a, b) => (b.lines || 0) - (a.lines || 0)),
    before: net.steps.filter((s) => s.to === index).sort((a, b) => b.from - a.from),
    after: net.steps.filter((s) => s.from === index).sort((a, b) => a.to - b.to)
  };
}

export function fileNeighbours(net, file) {
  const links = net.prompts.flatMap((p, i) => p.files.filter((f) => f.file === file).map((f) => ({ prompt: i, ...f })));
  return { read: links.filter((l) => !l.changed), changed: links.filter((l) => l.changed) };
}

/** The parts of a file each prompt changed last: prompt → [[first line, last line], …]. */
export function lineRanges(lines) {
  const out = new Map();
  let at = 1;
  for (const { n, prompt } of lines.runs) {
    if (prompt !== null) (out.get(prompt) || out.set(prompt, []).get(prompt)).push([at, at + n - 1]);
    at += n;
  }
  return out;
}

/**
 * Where a path came back to a file it had changed: from the later part to the last one before
 * it that changed the file, and the files each part changed again.
 */
export function pathReturns(parts) {
  const last = new Map();
  const back = new Map();
  const again = parts.map(() => new Set());
  parts.forEach((part, i) => {
    if (part.kind !== 'change') return;
    for (const f of part.files) {
      if (last.has(f)) {
        again[i].add(f);
        back.set(`${last.get(f)}-${i}`, { from: last.get(f), to: i });
      }
      last.set(f, i);
    }
  });
  return { again, back: [...back.values()] };
}
