/**
 * The Network view: prompts, the files each looked at and changed, and the later prompts that
 * came back to them. Rows are real buttons and the links are curves drawn between them, so no
 * label can lie on another and the keyboard and a screen reader reach everything. The data is
 * worked out in src/insights/prompt-network.js; prompt text is shown here and kept nowhere.
 */
export const PROMPTS_PER_PAGE = 16;
export const FILES_PER_PAGE = 22;
const SIDE_ROWS = 10;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** The prompts of a page and the files they share it with, in an order that crosses few links. */
export function networkPage(net, page = 0) {
  // Newest on top; a prompt that only touched hubs has no link to draw
  const drawn = net.prompts.map((p, i) => i).filter((i) => net.prompts[i].files.some((f) => !net.files[f.file].hub)).reverse();
  const prompts = drawn.slice(page * PROMPTS_PER_PAGE, (page + 1) * PROMPTS_PER_PAGE);
  const row = new Map(prompts.map((p, r) => [p, r]));
  const touched = new Map();
  for (const p of prompts) {
    for (const f of net.prompts[p].files) {
      if (net.files[f.file].hub) continue;
      const t = touched.get(f.file) || touched.set(f.file, { changed: 0, links: 0, rows: 0 }).get(f.file);
      t.links += 1;
      t.rows += row.get(p);
      if (f.changed) t.changed += 1;
    }
  }
  // Those that join prompts first, then those that were changed
  const ranked = [...touched].sort((a, b) => b[1].links - a[1].links || b[1].changed - a[1].changed || a[0] - b[0]);
  const files = ranked.slice(0, FILES_PER_PAGE).sort((a, b) => a[1].rows / a[1].links - b[1].rows / b[1].links || a[0] - b[0]).map(([f]) => f);
  return { prompts, files, moreFiles: ranked.length - files.length, onlyHubs: net.prompts.length - drawn.length, pages: Math.max(1, Math.ceil(drawn.length / PROMPTS_PER_PAGE)) };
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

const curve = (a, b) => {
  const mid = (a.x + b.x) / 2;
  return `M${a.x} ${a.y}C${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`;
};
const arc = (x, y1, y2, reach) => `M${x} ${y1}C${x - reach} ${y1} ${x - reach} ${y2} ${x} ${y2}`;

export function createPromptNetworkView({ root, escapeHtml, pluralize }) {
  let net = null;
  let page = 0;
  let focus = null;
  // Every row of an opened prompt or file, not only the first of each side
  let whole = false;
  const plural = pluralize;
  const day = (t) => (t === null ? '' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
  const many = () => new Set(net.prompts.map((p) => p.project)).size > 1;

  const promptRow = (i, { note = '', cls = '' } = {}) => {
    const p = net.prompts[i];
    const changed = p.files.filter((f) => f.changed).length;
    const read = p.files.length - changed;
    const meta = [day(p.time), many() && p.project ? p.project : '', note || [changed ? `${changed} changed` : '', read ? `${read} looked at` : ''].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    return `<button type="button" class="net-row net-prompt ${cls}" data-prompt="${i}"><span class="net-text">${escapeHtml(p.text)}</span><span class="net-meta">${escapeHtml(meta)}</span></button>`;
  };
  const splitName = (name) => {
    const at = name.lastIndexOf('/');
    return { base: name.slice(at + 1), folder: at > 0 ? name.slice(0, at) : '' };
  };
  const fileRow = (i, note = '', cls = '') => {
    const f = net.files[i];
    const { base, folder } = splitName(f.name);
    const gone = f.gone ? 'not there any more' : f.folderGone ? 'its project folder is elsewhere' : '';
    const meta = [note, folder, gone].filter(Boolean).join(' · ');
    return `<button type="button" class="net-row net-file ${cls}" data-file="${i}" title="${escapeHtml(f.name)}"><span class="net-name">${escapeHtml(base)}</span>${meta ? `<span class="net-meta">${escapeHtml(meta)}</span>` : ''}</button>`;
  };
  const linkNote = (l) =>
    [
      l.changed ? (l.lines ? `${plural(l.lines, 'line')}` : 'changed') : '',
      l.changed && l.read ? 'looked at too' : '',
      !l.changed && l.likely ? 'likely' : '',
      l.subagent ? 'by a subagent' : ''
    ].filter(Boolean).join(', ');
  const column = (title, rows, more, empty) =>
    `<div class="net-column"><h3 class="net-column-title">${title}</h3>${rows.join('') || `<p class="insight-quiet">${empty}</p>`}${more > 0 ? `<p class="net-more">${plural(more, 'more file')} not drawn</p>` : ''}</div>`;
  const showAll = (hidden) => (hidden > 0 ? `<button type="button" class="chip-btn net-all" data-all>Show ${hidden.toLocaleString('en-US')} More</button>` : '');

  function overviewHtml() {
    const p = networkPage(net, page);
    const hubs = net.files.map((f, i) => [f, i]).filter(([f]) => f.hub).sort((a, b) => b[0].changedBy - a[0].changedBy);
    const n = net.numbers;
    const pager = p.pages > 1
      ? `<div class="net-pager"><button type="button" class="chip-btn" data-page="${page + 1}"${page + 1 >= p.pages ? ' disabled' : ''}>Earlier Prompts</button><span class="net-meta">${page + 1} of ${p.pages}</span><button type="button" class="chip-btn" data-page="${page - 1}"${page === 0 ? ' disabled' : ''}>Later Prompts</button></div>`
      : '';
    return `<p class="net-summary">${n.changing.toLocaleString('en-US')} of ${plural(n.prompts, 'prompt')} changed files, ${plural(n.filesChanged, 'file')} in all.${n.cameBack ? ` ${n.cameBack.toLocaleString('en-US')} came back to a file an earlier prompt had changed.` : ''}</p>
      <div class="net-stage net-overview" data-stage="overview">
        <svg class="net-links" aria-hidden="true"></svg>
        <div class="net-column"><h3 class="net-column-title">Prompts, newest first</h3>${p.prompts.map((i) => promptRow(i)).join('')}</div>
        ${column('Files', p.files.map((i) => fileRow(i)), p.moreFiles, 'No file that is not a hub.')}
      </div>
      ${legendHtml(true)}${pager}
      ${hubs.length ? `<section class="net-hubs"><h3 class="net-column-title">Files most work passes through</h3><p class="insight-quiet">Changed by a fifth of the prompts or more. They would join everything with everything, so they are not drawn above.${p.onlyHubs ? ` ${plural(p.onlyHubs, 'prompt')} touched only these.` : ''}</p><div class="word-chips">${hubs.map(([f, i]) => `<button type="button" class="word-chip net-hub" data-file="${i}">${escapeHtml(f.name)} <span class="insight-num">${f.changedBy}</span></button>`).join('')}</div></section>` : ''}
      ${n.notShown ? `<p class="insight-quiet">The latest ${net.prompts.length.toLocaleString('en-US')} prompts with files; ${n.notShown.toLocaleString('en-US')} earlier ones are only in the numbers.</p>` : ''}`;
  }

  const legendHtml = (arcs) => `<div class="net-legend"><span><i class="net-key net-key-changed"></i>Changed</span><span><i class="net-key net-key-read"></i>Looked at</span><span><i class="net-key net-key-likely"></i>Likely looked at, from a command</span>${arcs ? '<span><i class="net-key net-key-back"></i>Came back to its file</span>' : ''}</div>`;
  const cut = (list) => ({ rows: whole ? list : list.slice(0, SIDE_ROWS), more: whole ? 0 : Math.max(0, list.length - SIDE_ROWS) });
  const stepList = (title, steps, key) =>
    steps.length
      ? `<section class="net-steps"><h3 class="net-column-title">${title}</h3>${steps
          .slice(0, 8)
          .map((s) => {
            const names = (list) => list.slice(0, 3).map((f) => splitName(net.files[f].name).base).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
            const note = [s.changed.length ? `changed again: ${names(s.changed)}` : '', s.read.length ? `looked at: ${names(s.read)}` : ''].filter(Boolean).join(' · ');
            return promptRow(s[key], { note });
          })
          .join('')}${steps.length > 8 ? `<p class="net-more">${plural(steps.length - 8, 'more prompt')}</p>` : ''}</section>`
      : '';

  function promptHtml(i) {
    const n = promptNeighbours(net, i);
    const read = cut(n.read);
    const changed = cut(n.changed);
    return `<div class="net-stage net-focus" data-stage="focus">
        <svg class="net-links" aria-hidden="true"></svg>
        ${column('Looked at', read.rows.map((l) => fileRow(l.file, linkNote(l), l.likely ? 'is-likely' : '')), 0, 'No file it only looked at is recorded.')}
        <div class="net-column net-center"><div class="net-cell"><p class="net-cell-text">${escapeHtml(net.prompts[i].text)}</p><p class="net-meta">${escapeHtml([day(net.prompts[i].time), net.prompts[i].project].filter(Boolean).join(' · '))}</p></div></div>
        ${column('Changed', changed.rows.map((l) => fileRow(l.file, linkNote(l), 'is-changed')), 0, 'It changed no file.')}
      </div>
      ${showAll(read.more + changed.more)}${legendHtml(false)}
      ${stepList('It built on', n.before, 'from')}${stepList('Later prompts that came back to its files', n.after, 'to')}`;
  }

  function fileHtml(i) {
    const n = fileNeighbours(net, i);
    const f = net.files[i];
    const { base, folder } = splitName(f.name);
    const latest = (list) => [...list].reverse();
    const read = cut(latest(n.read));
    const changed = cut(latest(n.changed));
    const rows = (part) => part.rows.map((l) => promptRow(l.prompt, { note: linkNote(l) || 'looked at', cls: l.changed ? 'is-changed' : l.likely ? 'is-likely' : '' }));
    const col = (title, part, empty) => column(title, rows(part), 0, empty);
    return `<div class="net-stage net-focus" data-stage="focus">
        <svg class="net-links" aria-hidden="true"></svg>
        ${col('Looked at it', read, 'No prompt that only looked at it.')}
        <div class="net-column net-center"><div class="net-cell"><p class="net-cell-name">${escapeHtml(base)}</p><p class="net-meta">${escapeHtml([folder, f.gone ? 'not there any more' : ''].filter(Boolean).join(' · '))}</p></div></div>
        ${col('Changed it', changed, 'No prompt changed it.')}
      </div>
      ${showAll(read.more + changed.more)}${legendHtml(false)}`;
  }

  /** The curves, from where the rows are now. */
  function drawLinks() {
    const stage = root.querySelector('.net-stage');
    if (!stage || stage.offsetParent === null) return;
    const svg = stage.querySelector('.net-links');
    const box = stage.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    svg.replaceChildren();
    const side = (el, right) => {
      const r = el.getBoundingClientRect();
      return { x: (right ? r.right : r.left) - box.left, y: r.top + r.height / 2 - box.top };
    };
    const add = (d, cls, data) => {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('class', `net-link ${cls}`);
      for (const [k, v] of Object.entries(data)) p.dataset[k] = v;
      svg.append(p);
    };
    const kind = (l) => (l.changed ? 'is-changed' : l.likely ? 'is-likely' : 'is-read');
    if (stage.dataset.stage === 'overview') {
      const promptEl = new Map([...stage.querySelectorAll('[data-prompt]')].map((e) => [Number(e.dataset.prompt), e]));
      const fileEl = new Map([...stage.querySelectorAll('[data-file]')].map((e) => [Number(e.dataset.file), e]));
      for (const s of net.steps) {
        if (!s.changed.length || !promptEl.has(s.from) || !promptEl.has(s.to)) continue;
        const a = side(promptEl.get(s.to), false);
        const b = side(promptEl.get(s.from), false);
        add(arc(a.x, a.y, b.y, Math.min(44, 14 + Math.abs(b.y - a.y) / 9)), 'is-back', { p: s.to, q: s.from });
      }
      // Changes on top of looks
      for (const pass of [false, true]) {
        for (const [p, el] of promptEl) {
          for (const l of net.prompts[p].files) if (Boolean(l.changed) === pass && fileEl.has(l.file)) add(curve(side(el, true), side(fileEl.get(l.file), false)), kind(l), { p, f: l.file });
        }
      }
      return;
    }
    const cell = stage.querySelector('.net-cell');
    const [left, , right] = stage.querySelectorAll('.net-column');
    // Stacked in a narrow window: the columns say it without curves
    if (left.getBoundingClientRect().right > cell.getBoundingClientRect().left) return;
    for (const el of left.querySelectorAll('.net-row')) add(curve(side(el, true), side(cell, false)), el.classList.contains('is-likely') ? 'is-likely' : 'is-read', {});
    for (const el of right.querySelectorAll('.net-row')) add(curve(side(cell, true), side(el, false)), 'is-changed', {});
  }

  /** Lights what a row is linked to, and dims the rest. */
  function light(row) {
    const stage = root.querySelector('.net-overview');
    if (!stage) return;
    stage.classList.toggle('is-lit', Boolean(row));
    const rows = new Set(row ? [row] : []);
    for (const path of stage.querySelectorAll('.net-link')) {
      const { p, q, f } = path.dataset;
      const on = Boolean(row) && (row.dataset.prompt !== undefined ? p === row.dataset.prompt || q === row.dataset.prompt : f === row.dataset.file);
      path.classList.toggle('is-on', on);
      if (!on) continue;
      for (const v of [p, q]) if (v !== undefined) rows.add(stage.querySelector(`[data-prompt="${v}"]`));
      if (f !== undefined) rows.add(stage.querySelector(`[data-file="${f}"]`));
    }
    for (const el of stage.querySelectorAll('.net-row')) el.classList.toggle('is-on', rows.has(el));
  }

  function render({ focusRow = null } = {}) {
    if (!net) return;
    const back = focus ? `<nav class="net-crumb" aria-label="Network level"><button type="button" class="chip-btn" data-back><span aria-hidden="true">‹</span> All Prompts</button></nav>` : '';
    root.innerHTML = back + (focus ? (focus.kind === 'prompt' ? promptHtml(focus.index) : fileHtml(focus.index)) : overviewHtml());
    drawLinks();
    // Back to the row it was opened from, or the first when that one is on another page
    if (focusRow) (root.querySelector(focusRow) || root.querySelector('.net-row'))?.focus();
  }

  const open = (next) => {
    focus = next;
    whole = false;
    render({ focusRow: '[data-back]' });
    root.closest('.stage-panel')?.scrollTo({ top: 0 });
  };
  const goBack = () => {
    const was = focus;
    focus = null;
    render({ focusRow: `[data-${was.kind}="${was.index}"]` });
  };

  root.addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el || !net) return;
    if (el.dataset.back !== undefined) goBack();
    else if (el.dataset.all !== undefined) {
      whole = true;
      render({ focusRow: '[data-back]' });
    }
    else if (el.dataset.page !== undefined) {
      page = Number(el.dataset.page);
      render();
    } else if (el.dataset.prompt !== undefined) open({ kind: 'prompt', index: Number(el.dataset.prompt) });
    else if (el.dataset.file !== undefined) open({ kind: 'file', index: Number(el.dataset.file) });
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && focus) {
      e.stopPropagation();
      goBack();
    }
  });
  const rowOf = (e) => e.target.closest?.('.net-overview .net-row') || null;
  root.addEventListener('pointerover', (e) => light(rowOf(e)));
  root.addEventListener('pointerleave', () => light(null));
  root.addEventListener('focusin', (e) => light(rowOf(e)));
  root.addEventListener('focusout', () => light(null));
  new ResizeObserver(() => drawLinks()).observe(root);

  return {
    show(next) {
      net = next;
      page = 0;
      focus = null;
      render();
    },
    clear() {
      net = null;
      focus = null;
    }
  };
}
