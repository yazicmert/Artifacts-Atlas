/**
 * How the one change the user opened is shown: the words of a line that changed, one column or
 * two side by side, and its text to copy. It works on what that one answer brought and reads
 * nothing more; the text is gone with the place it stands in (AGENTS.md rule 6). Nothing is ever
 * written to a project: a copy goes to the clipboard, when the user asks for it.
 */

/** Lines and words compared at most: past that a part is one change as a whole. */
const MAX_PAIR_LINES = 80;
const MAX_WORDS = 400;
/** How much of its words two lines share to be one line that changed. */
const SAME_LINE = 0.4;
/** Two columns need this much room, in pixels. */
export const SPLIT_WIDTH = 720;

/** The lines of a part with their numbers then: before it (`from`) and after it (`to`). */
export function numberedLines({ oldStart, newStart, lines }) {
  let from = oldStart;
  let to = newStart;
  return lines.map((line) => {
    const mark = line[0];
    const row = { mark, text: line.slice(1), from: mark === '+' || from === null ? null : from, to: mark === '-' || to === null ? null : to };
    if (mark !== '+' && from !== null) from += 1;
    if (mark !== '-' && to !== null) to += 1;
    return row;
  });
}

/** What is to say about a change besides its lines, in words. `placed`: where it was is shown already. */
export function changeNote(change, { time = '', placed = false } = {}) {
  const t = change.text;
  return [
    time,
    change.subagent ? 'by a subagent' : change.by === 'command' ? 'by a command it ran' : '',
    change.copy ? 'in a copy of the project (a worktree)' : '',
    !t ? 'the record does not say what the lines were' : t.before === 'new' ? 'it made the file' : t.before === 'unknown' ? 'only the new text is recorded, not what was there before' : '',
    !placed && t && t.hunks.length && t.hunks.every((h) => h.oldStart === null) ? 'where in the file is not recorded' : ''
  ].filter(Boolean).join(' · ');
}

const wordsIn = (text) => text.match(/[\p{L}\p{N}_]+|\s+|[^]/gu) || [];

/** The longest run of pairs, in order, by a score for each pair (0: no pair). */
function aligned(n, m, score) {
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) {
    const s = score(i, j);
    best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], s ? s + best[i + 1][j + 1] : 0);
  }
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    const s = score(i, j);
    if (s && best[i][j] === s + best[i + 1][j + 1]) pairs.push([i++, j++]);
    else if (best[i][j] === best[i + 1][j]) i += 1;
    else j += 1;
  }
  return pairs;
}

/**
 * Which characters of two lines differ, as ranges [from, to] of each, word by word; null when the
 * lines share too little to be one line that changed.
 */
export function changedWords(before, after) {
  const [a, b] = [wordsIn(before), wordsIn(after)];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const [am, bm] = [a.length - head - tail, b.length - head - tail];
  const [keptA, keptB] = [new Set(), new Set()];
  for (let k = 0; k < head; k += 1) keptA.add(k) && keptB.add(k);
  for (let k = 1; k <= tail; k += 1) keptA.add(a.length - k) && keptB.add(b.length - k);
  if (am <= MAX_WORDS && bm <= MAX_WORDS) {
    for (const [i, j] of aligned(am, bm, (x, y) => (a[head + x] === b[head + y] ? (/\s/.test(a[head + x]) ? 0.1 : 1) : 0))) {
      keptA.add(head + i);
      keptB.add(head + j);
    }
  }
  const weight = (list, kept) => list.reduce((n, w, k) => n + (kept(k) && w.trim() ? w.length : 0), 0);
  const all = weight(a, () => true) + weight(b, () => true);
  if (!all || (weight(a, (k) => keptA.has(k)) + weight(b, (k) => keptB.has(k))) / all < SAME_LINE) return null;
  const ranges = (list, kept) => {
    const out = [];
    let at = 0;
    list.forEach((w, k) => {
      const last = out.at(-1);
      // A space between two changed words belongs to the change
      const between = kept.has(k) && !w.trim() && last?.[1] === at && k + 1 < list.length && !kept.has(k + 1);
      if (!kept.has(k) || between) {
        if (last?.[1] === at) last[1] = at + w.length;
        else out.push([at, at + w.length]);
      }
      at += w.length;
    });
    return out;
  };
  return { before: ranges(a, keptA), after: ranges(b, keptB) };
}

/**
 * The lines of a part as rows: { before, after }, each a numbered line or null. An unchanged line
 * is both; a removed line stands beside the added one it became, with the `words` that changed in
 * each, or alone.
 */
export function pairedRows(hunk) {
  const rows = [];
  let [removed, added] = [[], []];
  const settle = () => {
    const known = removed.length <= MAX_PAIR_LINES && added.length <= MAX_PAIR_LINES;
    const diffs = new Map();
    const diff = (i, j) => {
      const key = i * added.length + j;
      if (!diffs.has(key)) diffs.set(key, changedWords(removed[i].text, added[j].text));
      return diffs.get(key);
    };
    const share = (i, j) => {
      const d = diff(i, j);
      if (!d) return 0;
      const n = (list) => list.reduce((sum, [from, to]) => sum + to - from, 0);
      return 1 - (n(d.before) + n(d.after)) / (removed[i].text.length + added[j].text.length || 1) + 0.01;
    };
    const pairs = known ? aligned(removed.length, added.length, share) : [];
    let [i, j] = [0, 0];
    const alone = (toI, toJ) => {
      // Beside each other to save room; without marked words, nothing says one became the other
      for (; i < toI || j < toJ; i += 1, j += 1) rows.push({ before: i < toI ? removed[i] : null, after: j < toJ ? added[j] : null, words: null });
      [i, j] = [toI, toJ];
    };
    for (const [x, y] of pairs) {
      alone(x, y);
      rows.push({ before: removed[x], after: added[y], words: diff(x, y) });
      [i, j] = [x + 1, y + 1];
    }
    alone(removed.length, added.length);
    [removed, added] = [[], []];
  };
  numberedLines(hunk).forEach((numbered, key) => {
    const line = { ...numbered, key };
    if (line.mark === '-') {
      if (added.length) settle();
      removed.push(line);
    } else if (line.mark === '+') added.push(line);
    else {
      settle();
      rows.push({ before: line, after: line, words: null });
    }
  });
  settle();
  return rows;
}

/** A change's text before or after it, as it is shown: its parts one after another, an empty line between. */
export function textToCopy(text, side) {
  const drop = side === 'before' ? '+' : '-';
  return text.hunks.map((h) => h.lines.filter((l) => l[0] !== drop).map((l) => l.slice(1)).join('\n')).filter(Boolean).join('\n\n');
}

const has = (text, mark) => text.hunks.some((h) => h.lines.some((l) => l[0] === mark));

export function createChangeView({ root, escapeHtml, plural, copy = (text) => navigator.clipboard.writeText(text) }) {
  let split = false;
  // What each open place shows, to draw it the other way; gone with the place itself
  const shown = new WeakMap();
  const open = () => [...root.querySelectorAll('[data-changes]')].filter((el) => shown.has(el));
  const roomy = () => root.clientWidth >= SPLIT_WIDTH;

  const KIND = { '+': ['is-added', 'Added', '+'], '-': ['is-removed', 'Removed', '−'] };
  function lineText(line, words) {
    if (!line || !KIND[line.mark]) return line ? escapeHtml(line.text) : '';
    const tag = line.mark === '-' ? 'del' : 'ins';
    const said = `<span class="sr-only">${KIND[line.mark][1]}: </span>`;
    if (!words) return said + (line.mark === '-' ? line.text.replace(/^(\s*)([^]*)$/, (_, space, text) => `${space}<del>${escapeHtml(text)}</del>`) : escapeHtml(line.text));
    let out = said;
    let at = 0;
    for (const [from, to] of words) {
      out += `${escapeHtml(line.text.slice(at, from))}<${tag} class="net-word">${escapeHtml(line.text.slice(from, to))}</${tag}>`;
      at = to;
    }
    return out + escapeHtml(line.text.slice(at));
  }
  const markCell = (line) => `<span class="net-code-mark" aria-hidden="true">${KIND[line?.mark]?.[2] ?? ' '}</span>`;
  const no = (n) => `<span class="net-code-no">${n ?? ''}</span>`;
  const oneLine = (line, words) => `<div class="net-code-line ${KIND[line.mark]?.[0] || ''}">${no(line.from)}${no(line.to)}${markCell(line)}<span class="net-code-text">${lineText(line, words)}</span></div>`;

  /** Under each other: what went, then what came, as the record has them. */
  function columnHtml(hunk) {
    const words = new Map();
    for (const r of pairedRows(hunk)) if (r.words) words.set(`-${r.before.key}`, r.words.before).set(`+${r.after.key}`, r.words.after);
    return numberedLines(hunk).map((l, k) => oneLine(l, words.get(`${l.mark}${k}`))).join('');
  }
  function sidesHtml(hunk) {
    const cell = (line, n, words) => `<div class="net-side ${line ? KIND[line.mark]?.[0] || '' : 'is-empty'}">${no(n)}${markCell(line)}<span class="net-code-text">${lineText(line, words)}</span></div>`;
    return pairedRows(hunk).map((r) => `<div class="net-sides">${cell(r.before, r.before?.from, r.words?.before)}${cell(r.after, r.after?.to, r.words?.after)}</div>`).join('');
  }

  function partHtml(c, k, name, clock, placed) {
    const t = c.text && c.text.hunks.length ? c.text : null;
    const note = `<p class="net-meta">${escapeHtml(changeNote(c, { time: clock(c.at), placed }))}</p>`;
    if (!t) return `<section class="net-code-part">${note}</section>`;
    const sides = split && roomy() && t.before === 'known' && has(t, '-') && has(t, '+');
    const button = (side, label) => `<button type="button" class="chip-btn" data-copy="${side}" data-copy-of="${k}">${label}</button>`;
    const tools = [t.before === 'known' && has(t, '-') ? button('before', 'Copy Before') : '', has(t, '+') ? button('after', t.before === 'known' ? 'Copy After' : 'Copy') : ''].join('');
    return `<section class="net-code-part"><div class="net-code-head">${note}<span class="net-code-tools">${tools}</span></div>
      <div class="net-code${t.before === 'new' ? ' is-new' : ''}${sides ? ' is-sides' : ''}" tabindex="0" role="group" aria-label="${escapeHtml(`${name}, as it was changed then${sides ? ', before on the left and after on the right' : ''}`)}"><div class="net-code-lines">${t.hunks.map(sides ? sidesHtml : columnHtml).join('<div class="net-code-gap" aria-hidden="true">⋯</div>')}</div></div>${t.cut ? `<p class="net-more">${plural(t.cut, 'more line')} not shown</p>` : ''}</section>`;
  }

  const quiet = (text) => `<p class="insight-quiet">${text}</p>`;
  function draw(el) {
    const { got, name, clock } = shown.get(el);
    const both = got.changes.some((c) => c.text && c.text.before === 'known' && has(c.text, '-') && has(c.text, '+'));
    el.innerHTML = `${both && roomy() ? `<div class="net-code-ways net-views" role="group" aria-label="How to show it">${[[false, 'One Column'], [true, 'Side by Side']].map(([way, label]) => `<button type="button" data-sides="${way}" aria-pressed="${split === way}">${label}</button>`).join('')}</div>` : ''}${got.changes.map((c, k) => partHtml(c, k, name, clock, got.placed)).join('')}<p class="insight-quiet" data-copied role="status">How it was then. The file may read differently now.</p>`;
  }

  let wasRoomy = null;
  const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    if (wasRoomy !== null && wasRoomy !== roomy()) open().forEach(draw);
    wasRoomy = roomy();
  });
  watcher?.observe(root);

  return {
    /** Shows an answer (`got`) in a place that is empty otherwise. */
    show(box, got, name, clock) {
      if (got.withheld || !got.changes.length) {
        box.innerHTML = quiet(got.withheld ? 'Not shown: a file like this can hold keys or passwords.' : 'The record of this change could not be found any more.');
        return;
      }
      box.innerHTML = '<div data-changes></div>';
      shown.set(box.firstElementChild, { got, name, clock });
      draw(box.firstElementChild);
    },
    /** One of its own buttons; false for any other. */
    async press(button) {
      const place = button.closest('[data-changes]');
      if (!place || !shown.has(place)) return false;
      if (button.dataset.sides !== undefined) {
        split = button.dataset.sides === 'true';
        open().forEach(draw);
        place.querySelector(`[data-sides="${split}"]`)?.focus({ preventScroll: true });
        return true;
      }
      if (button.dataset.copy === undefined) return false;
      const { text } = shown.get(place).got.changes[Number(button.dataset.copyOf)];
      const said = place.querySelector('[data-copied]');
      const long = text.cut || text.hunks.some((h) => h.lines.some((l) => l.length > 2000));
      try {
        await copy(textToCopy(text, button.dataset.copy));
        said.textContent = `Copied ${button.dataset.copy === 'before' ? 'the lines as they were before' : 'the lines as they became'}${text.hunks.length > 1 ? `, ${text.hunks.length} parts one after another` : ''}.${long ? ' Only what is shown here: the change is longer.' : ''}`;
      } catch {
        said.textContent = 'Could not copy. Select the lines and copy them yourself.';
      }
      return true;
    }
  };
}
