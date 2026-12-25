/**
 * Which prompt last changed which lines of a file, for a file's story in the Network view.
 * Worked out from where the app's records say each change was: line numbers, and for each line of
 * a change whether it was added, removed or left as it was. Where an app records only a range
 * (Copilot Chat), the change's own old and new text are held against each other for these marks
 * (placeOfRanges) and nothing of them is given back. The file itself is not opened (AGENTS.md
 * rule 6). Pure; kept nowhere.
 *
 * A place is one of
 *   { whole: n }                 the change wrote the whole file, n lines
 *   { hunks: [hunk], context }   hunk: { oldStart, oldLines, newStart, newLines, marks }, marks one
 *                                character a line: ' ' unchanged, '-' removed, '+' added; and
 *                                where an app records only that lines were replaced: '?' a line
 *                                before, '!' a line after, of which it may be the same one;
 *                                `context` is how many unchanged lines the app keeps around a
 *                                change (0 when that is not known)
 *   null                         a change whose place is not recorded: what was known is given up
 *
 * What is known is runs of lines from top to bottom, [{ n, id }]. An id of null is a line nobody
 * is known to have changed; a last run of endless length, a file whose end is not known.
 */

const open = () => [{ n: Infinity, id: null }];
const lengthOf = (runs) => runs.reduce((sum, r) => sum + r.n, 0);
const whole = (n) => Number.isSafeInteger(n) && n >= 0;

const push = (runs, n, id) => {
  if (n <= 0) return;
  const last = runs.at(-1);
  if (last && last.id === id) last.n += n;
  else runs.push({ n, id });
};

/** A hunk as the app wrote it (`lines`: text behind a mark), without the text; null when it does not add up. */
export function hunkPlace(hunk) {
  if (!hunk || typeof hunk !== 'object' || !Array.isArray(hunk.lines)) return null;
  const { oldStart, oldLines, newStart, newLines } = hunk;
  if (![oldStart, oldLines, newStart, newLines].every(whole)) return null;
  // `\ No newline at end of file` is no line
  const marks = hunk.lines.map((line) => (typeof line === 'string' && line ? line[0] : '?')).filter((c) => c !== '\\').join('');
  if (/[^ +-]/.test(marks)) return null;
  const count = (c) => marks.split(c).length - 1;
  if (count(' ') + count('-') !== oldLines || count(' ') + count('+') !== newLines) return null;
  return { oldStart, oldLines, newStart, newLines, marks };
}

/**
 * The place of a change from its hunks, or null when one of them is not understood. With `counts`
 * ({ added, removed }, what the app says of the whole change) also when a part is missing.
 */
export function placeOfHunks(hunks, { context = 0, counts = null } = {}) {
  if (!Array.isArray(hunks) || !hunks.length) return null;
  const places = hunks.map(hunkPlace);
  if (places.includes(null)) return null;
  if (counts) {
    const marks = places.map((h) => h.marks).join('');
    if (marks.split('+').length - 1 !== counts.added || marks.split('-').length - 1 !== counts.removed) return null;
  }
  return { hunks: places, context };
}

/** The parts of a unified diff written as text (Codex), as hunks. */
export function hunksOfDiff(diff) {
  if (typeof diff !== 'string') return [];
  const hunks = [];
  let left = null;
  for (const line of diff.replace(/\n$/, '').split('\n')) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h && !(left && (left.old > 0 || left.new > 0))) {
      const [oldStart, oldLines, newStart, newLines] = [h[1], h[2] ?? 1, h[3], h[4] ?? 1].map(Number);
      left = { old: oldLines, new: newLines };
      hunks.push({ oldStart, oldLines, newStart, newLines, lines: [] });
    } else if (left && (left.old > 0 || left.new > 0)) {
      // An unchanged empty line may have lost its space
      const mark = line[0] || ' ';
      if (mark === '\\') continue;
      hunks.at(-1).lines.push(line || mark);
      if (mark !== '+') left.old -= 1;
      if (mark !== '-') left.new -= 1;
    }
  }
  return hunks;
}

/** The place of a change from such a diff. */
export const placeOfDiff = (diff) => placeOfHunks(hunksOfDiff(diff));

/** Two texts longer than this, by the product of their lines, are not compared. */
const MAX_COMPARED = 4_000_000;

/** The pairs of lines two lists share, in order, as `i * m + j`: the longest such run, by `same(i, j)`. */
function sharedLines(n, m, same) {
  let head = 0;
  while (head < n && head < m && same(head, head)) head += 1;
  let tail = 0;
  while (tail < n - head && tail < m - head && same(n - 1 - tail, m - 1 - tail)) tail += 1;
  const [h, w] = [n - head - tail, m - head - tail];
  if (h * w > MAX_COMPARED) return null;
  const pairs = new Set();
  for (let k = 0; k < head; k += 1) pairs.add(k * m + k);
  for (let k = 1; k <= tail; k += 1) pairs.add((n - k) * m + m - k);
  const best = new Uint32Array((h + 1) * (w + 1));
  const at = (i, j) => i * (w + 1) + j;
  for (let i = h - 1; i >= 0; i -= 1) for (let j = w - 1; j >= 0; j -= 1) {
    best[at(i, j)] = same(head + i, head + j) ? best[at(i + 1, j + 1)] + 1 : Math.max(best[at(i + 1, j)], best[at(i, j + 1)]);
  }
  for (let i = 0, j = 0; i < h && j < w;) {
    if (same(head + i, head + j)) pairs.add((head + i++) * m + head + j++);
    else if (best[at(i + 1, j)] >= best[at(i, j + 1)]) i += 1;
    else j += 1;
  }
  return pairs;
}

/**
 * The marks of a replaced text, line by line. The text may begin and end inside a line of the file:
 * what stands before it (`lead` characters) and after it there is the same on both sides, but not
 * known. A line that would be the same as another only if that fits is not sure.
 */
function marksOfTexts(before, after, lead) {
  const [a, b] = [before.split('\n'), after.split('\n')];
  const [n, m] = [a.length, b.length];
  const surely = (i, j) => a[i] === b[j] && (!lead || !i === !j) && (i === n - 1) === (j === m - 1);
  // What is known of the two whole lines does not speak against them being one
  const maybe = (i, j) => {
    if (surely(i, j)) return true;
    if ((!i === !j || !lead) && (i === n - 1) === (j === m - 1)) return false;
    const [p, q] = [i ? 0 : lead, j ? 0 : lead];
    const [pEnd, qEnd] = [p + a[i].length, q + b[j].length];
    if ((i < n - 1 && qEnd > pEnd) || (j < m - 1 && pEnd > qEnd)) return false;
    const [from, to] = [Math.max(p, q), Math.min(pEnd, qEnd)];
    return from >= to || a[i].slice(from - p, to - p) === b[j].slice(from - q, to - q);
  };
  const [sure, may] = [sharedLines(n, m, surely), sharedLines(n, m, maybe)];
  if (!sure || !may) return null;
  const same = [...sure].filter((p) => may.has(p)).sort((p, q) => p - q);
  const [oldSame, newSame] = [new Set(same.map((p) => Math.floor(p / m))), new Set(same.map((p) => p % m))];
  const [oldMay, newMay] = [new Set(), new Set()];
  const open = (i, j) => {
    oldMay.add(i);
    newMay.add(j);
  };
  for (const p of [...sure, ...may]) open(Math.floor(p / m), p % m);
  const look = (i, j) => !oldSame.has(i) && !newSame.has(j) && !surely(i, j) && maybe(i, j) && open(i, j);
  for (const i of new Set([0, n - 1])) for (let j = 0; j < m; j += 1) look(i, j);
  for (const j of new Set([0, m - 1])) for (let i = 0; i < n; i += 1) look(i, j);
  let marks = '';
  let [i, j] = [0, 0];
  const upTo = (x, y) => {
    for (; i < x; i += 1) marks += oldMay.has(i) ? '?' : '-';
    for (; j < y; j += 1) marks += newMay.has(j) ? '!' : '+';
  };
  for (const p of same) {
    upTo(Math.floor(p / m), p % m);
    marks += ' ';
    i += 1;
    j += 1;
  }
  upTo(n, m);
  return marks;
}

/**
 * The marks of one replaced range from the call's own old and new text, when the range is exactly
 * what is left of them once what both begin and end with is cut off, as Copilot's tool does; else
 * null. A range of the whole text or of whole lines (older versions, or a text the tool found only
 * by likeness) does not say that the file held the old text as the call has it.
 */
function marksOfEdit([startLine, startCol, endLine, endCol, ends, last, size], { before, after } = {}) {
  if (typeof before !== 'string' || typeof after !== 'string' || !before) return null;
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  if ((!head && !tail && size) || after.length - head - tail !== size) return null;
  const [start, gone, put] = [before.slice(0, head), before.slice(head, before.length - tail), after.slice(head, after.length - tail)].map((t) => t.split('\n'));
  if (put.length - 1 !== ends || put.at(-1).length !== last || gone.length - 1 !== endLine - startLine) return null;
  if (gone.at(-1).length + (gone.length > 1 ? 1 : startCol) !== endCol) return null;
  // Cut at whole lines, as the tool also does for a text it found only by likeness: the file may
  // have held other lines than the call has
  if (size && gone.join('') && (!head || before[head - 1] === '\n') && (!tail || before[before.length - tail] === '\n')) return null;
  // How much stands before the text in its first line; not asked where that line is the same in both
  const lead = start.length > 1 ? 0 : startCol - 1 - head;
  if (lead < 0 || start.length > startLine || (start.length > 1 && start.at(-1).length !== startCol - 1)) return null;
  const marks = marksOfTexts(before, after, lead);
  if (!marks) return null;
  const same = /^ */.exec(marks)[0].length;
  return { startLine: startLine - (start.length - 1) + same, marks: marks.slice(same).replace(/ +$/, '') };
}

/**
 * The place of a change from the ranges an editor replaced (VS Code's chat). `edits` are numbers
 * only, in the order they were made, each [start line, start column, end line, end column, line ends
 * in its text, length of its last line, length of its text]; `texts` the old and new text of each
 * replacement the call carried ({ before, after }), which are held against each other here and leave
 * nothing but the marks. A range goes from the first change to the last, so without texts that fit
 * it exactly it is not known which lines in between stayed; more than one text that fits and says
 * otherwise counts as none.
 */
export function placeOfRanges(edits, texts = []) {
  if (!Array.isArray(edits) || !edits.length) return null;
  const parts = [];
  let above = Infinity;
  for (const e of edits) {
    if (!Array.isArray(e) || e.length < 7 || !e.every(whole)) return null;
    const [startLine, startCol, endLine, endCol, ends, last, size] = e;
    if (startLine < 1 || startCol < 1 || endCol < 1 || endLine < startLine || (endLine === startLine && endCol < startCol)) return null;
    if (startLine === endLine && startCol === endCol && !size) continue;
    const told = texts.map((t) => marksOfEdit(e, t)).filter(Boolean);
    let part = told[0];
    if (!part || told.some((t) => t.marks !== part.marks || t.startLine !== part.startLine)) {
      // Up to the start of a line, and the text ends one: the line there is not touched
      const clean = endCol === 1 && !last && (startCol === 1 || (endLine > startLine && size > 0));
      const n = endLine - startLine + (clean ? 0 : 1);
      const m = ends + (clean ? 0 : 1);
      const sure = !n || !m || (n === 1 && m === 1);
      part = { startLine, marks: (sure ? '-' : '?').repeat(n) + (sure ? '+' : '!').repeat(m) };
    }
    // From the bottom up, so each range has the numbers the file had before the call
    const old = part.marks.replace(/[+!]/g, '').length;
    if (part.startLine + old > above) return null;
    above = part.startLine;
    if (part.marks) parts.push({ ...part, old });
  }
  if (!parts.length) return null;
  let shift = 0;
  const hunks = parts.reverse().map(({ startLine, marks, old }) => {
    const now = marks.replace(/[-?]/g, '').length;
    const hunk = { oldStart: old ? startLine : startLine - 1, oldLines: old, newStart: startLine + shift, newLines: now, marks };
    shift += now - old;
    return hunk;
  });
  return { hunks, context: 0 };
}

/** Unchanged lines at the end of a change, fewer than the app keeps: the file ended there. */
const endsFile = (place) => {
  const last = place.hunks.at(-1);
  return last.oldLines > 0 && /[ ]*$/.exec(last.marks)[0].length < place.context;
};

/** Whether a change can have been made to the lines known so far. */
function fits(runs, place) {
  const length = lengthOf(runs);
  let shift = 0;
  let from = 0;
  for (const h of place.hunks) {
    if (h.oldLines && h.newLines && h.newStart - h.oldStart !== shift) return false;
    const start = h.oldLines ? h.oldStart - 1 : h.newStart - 1 - shift;
    if (start < from || start + h.oldLines > length) return false;
    from = start + h.oldLines;
    shift += h.newLines - h.oldLines;
  }
  return !endsFile(place) || length === Infinity || length === from;
}

/**
 * Goes through the lines of a file as a change left them, top to bottom: `keep` for those that
 * stayed, `swap` for each spot with the runs taken out there and the marks of the lines put in.
 * An old line that may still be there is neither: it is not told whose line stands there now.
 */
function walk(runs, place, keep, swap) {
  let at = 0;
  let used = 0;
  let pos = 0;
  let shift = 0;
  const take = (n, each) => {
    while (n > 0 && at < runs.length) {
      const some = Math.min(n, runs[at].n - used);
      each(some, runs[at]);
      used += some;
      pos += some;
      n -= some;
      if (used === runs[at].n) {
        at += 1;
        used = 0;
      }
    }
  };
  for (const h of place.hunks) {
    take((h.oldLines ? h.oldStart - 1 : h.newStart - 1 - shift) - pos, keep);
    for (const [part] of h.marks.matchAll(/ +|[-+?!]+/g)) {
      if (part[0] === ' ') {
        take(part.length, keep);
        continue;
      }
      const gone = [];
      for (const [some] of part.matchAll(/-+|\?+/g)) take(some.length, (n, run) => some[0] === '-' && gone.push({ ...run, n }));
      swap(gone, part.replace(/[-?]+/g, ''));
    }
    shift += h.newLines - h.oldLines;
  }
  if (!endsFile(place)) for (let k = at; k < runs.length; k++) keep(runs[k].n - (k === at ? used : 0), runs[k]);
}

function applied(runs, place, id) {
  const out = [];
  walk(runs, place, (n, run) => push(out, n, run.id), (_gone, added) => {
    for (const [some] of added.matchAll(/\++|!+/g)) push(out, some.length, some[0] === '+' ? id : null);
  });
  return out;
}

/** The lines known after one more change. */
function after(runs, place, id) {
  if (!place) return open();
  if (place.hunks) {
    // Something between two changes is not recorded: only this change's own lines are sure
    const known = fits(runs, place) ? runs : open();
    return fits(known, place) ? applied(known, place, id) : open();
  }
  const out = [];
  push(out, place.whole, id);
  return out;
}

const measured = (runs) => {
  const length = lengthOf(runs);
  return length === Infinity ? { runs: runs.filter((r) => r.n !== Infinity), length: null } : { runs, length };
};

/**
 * The lines of a file after its recorded changes, oldest first: [{ id, place }].
 * @returns {{runs: Array<{n: number, id: *}>, length: number|null}} top to bottom, without the
 *   endless rest; `length` is null when how long the file was is not recorded
 */
export function lineOrigins(changes) {
  return measured(changes.reduce((runs, { id, place }) => after(runs, place, id), open()));
}

/**
 * The file as it was after each stretch of changes by one id, oldest first: [{ id, at, length,
 * spans, cuts }]. `spans` are the lines [from, to] that are this id's at that moment; `cuts`, for
 * a change that only took lines out, the line each part was taken from. A change whose place is
 * not recorded gives neither, and no length. `near`: of a change of which no line is sure, the
 * lines it was made in.
 */
export function lineMoments(changes) {
  const moments = [];
  let runs = open();
  changes.forEach(({ id, at, place }, k) => {
    runs = after(runs, place, id);
    if (id === null || changes[k + 1]?.id === id) return;
    const { length } = measured(runs);
    const spans = [];
    let line = 1;
    for (const r of runs) {
      if (r.id === id) spans.push([line, line + r.n - 1]);
      line += r.n;
    }
    const cuts = spans.length || !place?.hunks ? [] : place.hunks.filter((h) => h.marks.includes('-')).map((h) => Math.max(1, (h.newLines ? h.newStart : h.newStart + 1) + h.marks.slice(0, h.marks.indexOf('-')).replace(/[-?]/g, '').length));
    const near = spans.length || cuts.length || !place?.hunks ? [] : place.hunks.filter((h) => h.marks.includes('!')).map((h) => [h.newStart, h.newStart + h.newLines - 1]);
    moments.push({ id, at, length, spans, cuts, ...(near.length ? { near } : {}) });
  });
  return moments;
}

/** The id of a change that was no prompt's: undone, or put in place by Git. */
export const NO_PROMPT = '';

const joined = (a, b) => (b.every((x) => a.includes(x)) ? a : [...a, ...b.filter((x) => !a.includes(x))]);

/**
 * Who changed whose lines. Lines that were taken out and put in at one spot are one part: the new
 * ones stand where the old ones did, so they carry on who changed that place (`ids`). Which new
 * line came from which old one is not recorded and not said.
 * @param {Array<{id: *, place: object|null}>} changes of one file, oldest first
 * @returns {{links: Array<{from: *, to: *, own: number, lines: number}>, by: Map<*, {placed: boolean, unplaced: boolean, unsure: boolean, lost: *}>, places: Array<{from: number, to: number, ids: Array<*>}>}}
 *   links: `to` took out lines of `from` (`own`), or of what stood in their place by then (`lines`
 *   counts both), in the order it first happened;
 *   by: for each id whether the place of its changes is recorded (`placed`), whether that of some
 *   is not (`unplaced`), whether whose lines it took out is partly not known (`unsure`), and after
 *   whose change its lines could not be followed any more (`lost`, else null);
 *   places: the lines that stand now where more than one id changed something
 */
export function lineChain(changes) {
  const links = new Map();
  const by = new Map();
  const rest = () => [{ n: Infinity, id: null, ids: [] }];
  let runs = rest();
  const add = (out, n, id, ids) => {
    if (n <= 0) return;
    const last = out.at(-1);
    if (last && last.id === id && last.ids.length === ids.length && last.ids.every((x, i) => x === ids[i])) last.n += n;
    else out.push({ n, id, ids });
  };
  /** From here on nothing is known of the lines before: said of everyone who still had some. */
  const loseAll = (id) => {
    for (const x of new Set(runs.flatMap((r) => r.ids))) if (x !== id) by.get(x).lost ??= id;
    runs = rest();
  };
  for (const [k, { id, place }] of changes.entries()) {
    // A change of no prompt: its lines are no one's, and what stood there is gone
    const nobody = id === NO_PROMPT;
    const own = nobody ? { placed: false, unplaced: false, unsure: false, lost: null } : by.get(id) || by.set(id, { placed: false, unplaced: false, unsure: false, lost: null }).get(id);
    if (!place || (place.hunks && !fits(open(), place))) {
      own.unplaced = true;
      loseAll(id);
      continue;
    }
    own.placed = true;
    if (!place.hunks) {
      loseAll(id);
      runs = [];
      add(runs, place.whole, nobody ? null : id, nobody ? [] : [id]);
      continue;
    }
    if (!fits(runs, place)) {
      own.unsure = true;
      loseAll(id);
    }
    const out = [];
    walk(runs, place, (n, run) => add(out, n, run.id, run.ids), (gone, added) => {
      let ids = [];
      for (const g of gone) {
        if (g.id === null) own.unsure = true;
        for (const x of g.ids) {
          if (x === id || nobody) continue;
          const to = links.get(x) || links.set(x, new Map()).get(x);
          const link = to.get(id) || to.set(id, { from: x, to: id, own: 0, lines: 0, k }).get(id);
          link.lines += g.n;
          if (g.id === x) link.own += g.n;
        }
        ids = joined(ids, g.ids);
      }
      for (const [some] of added.matchAll(/\++|!+/g)) {
        if (some[0] === '+' && !nobody) add(out, some.length, id, joined(ids, [id]));
        else {
          own.unsure = true;
          add(out, some.length, null, []);
        }
      }
    });
    runs = out;
  }
  const places = [];
  let line = 1;
  for (const r of runs) {
    if (r.ids.length > 1) {
      const last = places.at(-1);
      // One spot can hold lines of several: it is one place as long as the same ones changed it
      if (last && last.to === line - 1 && last.ids.length === r.ids.length && r.ids.every((x) => last.ids.includes(x))) last.to = line + r.n - 1;
      else places.push({ from: line, to: line + r.n - 1, ids: r.ids });
    }
    line += r.n;
  }
  return { links: [...links.values()].flatMap((m) => [...m.values()]).sort((a, b) => a.k - b.k).map(({ k: _k, ...l }) => l), by, places };
}

const WORKTREE = /^(.*?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+(?=[\\/])/;

/** A file in a worktree Claude Code made inside a project is that project's file. */
export function withoutWorktree(p) {
  const m = WORKTREE.exec(p);
  return m ? m[1] + p.slice(m[0].length) : p;
}
