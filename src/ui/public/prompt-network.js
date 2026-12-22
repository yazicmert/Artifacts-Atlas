/**
 * The Network view: prompts, the files each looked at and changed, and the later prompts that
 * came back to them. Rows are real buttons and the links are curves drawn between them, so no
 * label can lie on another and the keyboard and a screen reader reach everything. The data is
 * worked out in src/insights/prompt-network.js; prompt text is shown here and kept nowhere.
 *
 * With several apps the first view stays the same: each row names its app, and one line lists
 * the files they meet in. A file opened is one story from top to bottom: which app changed it
 * with which prompt, what did not work, and where another app took over.
 */
export const PROMPTS_PER_PAGE = 16;
export const FILES_PER_PAGE = 22;
const SIDE_ROWS = 10;
const PATH_ROWS = 14;
const PATH_FILES = 6;
const WORK_ROWS = 8;
const STORY_ROWS = 24;
const RUN_WORDS = { test: ['ran tests', 'tests'], build: ['ran a build', 'a build'], check: ['ran a code check', 'a code check'] };
const SVG_NS = 'http://www.w3.org/2000/svg';

/** The prompts of a page and the files they share it with, in an order that crosses few links. */
export function networkPage(net, page = 0, only = null) {
  // Newest on top; a prompt that only touched hubs has no link to draw. With `only`, the files
  // some apps meet in: those and the prompts that changed them
  // (in a small project every file can be one: then they are what there is to draw)
  const hubsDrawn = !only && !net.prompts.some((p) => p.files.some((f) => !net.files[f.file].hub));
  const draws = (f) => hubsDrawn || (only ? only.has(f.file) && f.changed : !net.files[f.file].hub);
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
  return { prompts, files, moreFiles: ranked.length - files.length, hubsDrawn, onlyHubs: only ? 0 : net.prompts.filter((p) => p.files.length).length - drawn.length, pages: Math.max(1, Math.ceil(drawn.length / PROMPTS_PER_PAGE)) };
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

/**
 * A file's story: the prompts that changed it, or tried to, from the first to the last, in
 * chapters that end where another app took over. With several apps, those without a time stand
 * apart (`undated`): which came first is not recorded.
 */
export function fileStory(net, file) {
  const entries = [];
  net.prompts.forEach((p, i) => {
    const link = p.files.find((f) => f.file === file && f.changed) || null;
    const tried = (p.tried || []).find((t) => t.file === file)?.n || 0;
    if (!link && !tried) return;
    // What it ran after its last change of the file
    const parts = p.path.parts;
    const at = parts.findLastIndex((x) => x.kind === 'change' && x.files.includes(file));
    const run = at < 0 ? null : parts.slice(at + 1).findLast((x) => RUN_WORDS[x.kind]) || null;
    entries.push({ prompt: i, app: p.app, at: link ? link.at : p.timed ? p.time : null, link, tried, run: run ? { kind: run.kind, failed: run.failed > 0 } : null });
  });
  const several = new Set(entries.map((e) => e.app)).size > 1;
  const undated = several ? entries.filter((e) => e.at === null) : [];
  const told = entries.filter((e) => !undated.includes(e));
  if (several) told.sort((a, b) => a.at - b.at || a.prompt - b.prompt);
  const chapters = [];
  for (const e of told) {
    if (chapters.at(-1)?.app !== e.app) chapters.push({ app: e.app, entries: [] });
    chapters.at(-1).entries.push(e);
  }
  return { chapters, undated, several, count: entries.length };
}

/** What a prompt did to the file, in words. */
export function storyNote(net, e) {
  const p = net.prompts[e.prompt];
  const did = !e.link ? 'tried to change it, which ended with an error' : e.link.lines ? `changed it, ${e.link.lines.toLocaleString('en-US')} ${e.link.lines === 1 ? 'line' : 'lines'}` : 'changed it';
  return [
    did + (e.link?.likely ? ' (likely)' : ''),
    e.link && e.tried ? 'one try ended with an error' : '',
    e.run ? (e.run.failed ? `${RUN_WORDS[e.run.kind][1]} after it ended with an error` : `then ${RUN_WORDS[e.run.kind][0]}`) : '',
    p.interrupted ? 'you stopped it' : '',
    p.correction ? 'seems a correction' : '',
    e.link?.subagent ? 'by a subagent' : ''
  ].filter(Boolean).join(' · ');
}

/** What a part of a prompt's path says, in words. */
export function pathPartText(part) {
  const n = part.calls;
  const failed = !part.failed ? '' : part.failed === n ? (n === 1 ? 'ended with an error' : `all ${n} ended with an error`) : `${part.failed} of ${n} ended with an error`;
  const files = part.files.length > 0;
  const said = {
    look: files ? 'Looked at' : 'Searched',
    change: files ? 'Changed' : 'Tried to change a file',
    test: n === 1 ? 'Ran tests' : `Ran tests ${n} times`,
    build: n === 1 ? 'Ran a build' : `Ran a build ${n} times`,
    check: n === 1 ? 'Ran a code check' : `Ran a code check ${n} times`,
    command: n === 1 ? 'Ran a command' : `Ran ${n} commands`,
    agent: n === 1 ? 'Gave work to an agent' : `Gave work to an agent ${n} times`,
    web: n === 1 ? 'Looked on the web' : `Looked on the web ${n} times`
  };
  return { title: said[part.kind] || 'Used a tool', failed };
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

const curve = (a, b) => {
  const mid = (a.x + b.x) / 2;
  return `M${a.x} ${a.y}C${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`;
};
const arc = (x, y1, y2, reach) => `M${x} ${y1}C${x - reach} ${y1} ${x - reach} ${y2} ${x} ${y2}`;

const shortTokens = (n) => (n >= 999500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n)));

/** What is recorded of the model's context at one prompt, in words; empty when nothing is. */
export function contextText(p) {
  const out = [];
  const c = p.context;
  if (c) {
    const size = c.first ?? c.last;
    const share = c.limit ? ` (${Math.round((size / c.limit) * 100)}% of its limit)` : '';
    const more = c.first !== null && c.peak >= size * 1.1 ? `, ${shortTokens(c.peak)} at most while it worked` : '';
    out.push(`The model had ${shortTokens(size)} tokens in front of it${share} ${c.first === null ? 'at the end of its answer' : 'when it began to answer'}${more}.`);
  }
  if (p.compactions) out.push(`Older messages were replaced by a summary ${p.compactions === 1 ? 'once' : p.compactions === 2 ? 'twice' : `${p.compactions} times`} while it worked.`);
  if (p.afterCompaction) out.push('This was the first prompt after older messages were replaced by a summary.');
  return out.join(' ');
}

export function createPromptNetworkView({ root, escapeHtml, pluralize, appMark = () => '' }) {
  let net = null;
  let page = 0;
  let focus = null;
  // Every row of an opened prompt or file, not only the first of each side
  let whole = false;
  // The files some apps meet in, when picked: a place in net.meetings
  let meeting = null;
  const plural = pluralize;
  const day = (t) => (t === null ? '' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
  const many = () => new Set(net.prompts.map((p) => p.project)).size > 1;

  const severalApps = () => net.apps.length > 1;
  const appNames = (list) => list.map((a) => net.apps[a].name).join(' + ');
  const andList = (words) => (words.length > 2 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words.join(' and '));
  const said = (p) => (p.unread ? `<span class="net-text is-unread">${escapeHtml(net.apps[p.app].name)} worked here</span>` : `<span class="net-text">${escapeHtml(p.text)}</span>`);

  const promptRow = (i, { note = '', cls = '', app = severalApps(), when = true } = {}) => {
    const p = net.prompts[i];
    const changed = p.files.filter((f) => f.changed).length;
    const read = p.files.length - changed;
    const meta = [app && !p.unread ? net.apps[p.app].name : '', !when || (p.unread && !p.timed) ? '' : day(p.time), many() && p.project ? p.project : '', note || [changed ? `${changed} changed` : '', read ? `${read} looked at` : ''].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    return `<button type="button" class="net-row net-prompt ${cls}" data-prompt="${i}">${said(p)}<span class="net-meta">${escapeHtml(meta)}</span></button>`;
  };
  const splitName = (name) => {
    const at = name.lastIndexOf('/');
    return { base: name.slice(at + 1), folder: at > 0 ? name.slice(0, at) : '' };
  };
  const fileRow = (i, note = '', cls = '') => {
    const f = net.files[i];
    const { base, folder } = splitName(f.name);
    const gone = f.gone ? 'not there any more' : f.folderGone ? 'its project folder is elsewhere' : '';
    const meta = [note, f.apps.length > 1 ? appNames(f.apps) : '', folder, gone].filter(Boolean).join(' · ');
    return `<button type="button" class="net-row net-file ${cls}" data-file="${i}" title="${escapeHtml(f.name)}"><span class="net-name">${escapeHtml(base)}</span>${meta ? `<span class="net-meta">${escapeHtml(meta)}</span>` : ''}</button>`;
  };
  const linkNote = (l) =>
    [
      l.changed ? (l.lines ? `${plural(l.lines, 'line')}` : 'changed') : '',
      l.changed && l.read ? 'looked at too' : '',
      l.likely ? 'likely' : '',
      l.subagent ? 'by a subagent' : ''
    ].filter(Boolean).join(', ');
  const column = (title, rows, more, empty) =>
    `<div class="net-column"><h3 class="net-column-title">${title}</h3>${rows.join('') || `<p class="insight-quiet">${empty}</p>`}${more > 0 ? `<p class="net-more">${plural(more, 'more file')} not drawn</p>` : ''}</div>`;
  const showAll = (hidden) => (hidden > 0 ? `<button type="button" class="chip-btn net-all" data-all>Show ${hidden.toLocaleString('en-US')} More</button>` : '');

  function overviewHtml() {
    const picked = meeting === null ? null : net.meetings[meeting];
    const p = networkPage(net, page, picked ? new Set(picked.files) : null);
    const hubs = net.files.map((f, i) => [f, i]).filter(([f]) => f.hub).sort((a, b) => b[0].changedBy - a[0].changedBy);
    const n = net.numbers;
    const pager = p.pages > 1
      ? `<div class="net-pager"><button type="button" class="chip-btn" data-page="${page + 1}"${page + 1 >= p.pages ? ' disabled' : ''}>Earlier Prompts</button><span class="net-meta">${page + 1} of ${p.pages}</span><button type="button" class="chip-btn" data-page="${page - 1}"${page === 0 ? ' disabled' : ''}>Later Prompts</button></div>`
      : '';
    const crossed = net.steps.some((s) => s.changed.length && net.prompts[s.from].app !== net.prompts[s.to].app && p.prompts.includes(s.from) && p.prompts.includes(s.to));
    return `${meetingsHtml()}<p class="net-summary">${picked ? `${plural(picked.count, 'file')} that ${escapeHtml(andList(picked.apps.map((a) => net.apps[a].name)))} ${picked.apps.length > 2 ? 'all' : 'both'} changed. Open ${picked.count === 1 ? 'it' : 'one'} to read its story.</p>` : `${n.changing.toLocaleString('en-US')} of ${plural(n.prompts, 'prompt')} changed files, ${plural(n.filesChanged, 'file')} in all.${n.cameBack ? ` ${n.cameBack.toLocaleString('en-US')} came back to a file an earlier prompt had changed.` : ''}</p>`}
      <div class="net-stage net-overview" data-stage="overview">
        <svg class="net-links" aria-hidden="true"></svg>
        <div class="net-column"><h3 class="net-column-title">Prompts, newest first</h3>${p.prompts.map((i) => promptRow(i)).join('')}</div>
        ${column('Files', p.files.map((i) => fileRow(i)), p.moreFiles, 'No file that is not a hub.')}
      </div>
      ${legendHtml(true, crossed)}${pager}
      ${hubs.length && !picked && !p.hubsDrawn ? `<section class="net-hubs"><h3 class="net-column-title">Files most work passes through</h3><p class="insight-quiet">Changed by a fifth of the prompts or more. They would join everything with everything, so they are not drawn above.${p.onlyHubs ? ` ${plural(p.onlyHubs, 'prompt')} touched only these.` : ''}</p><div class="word-chips">${hubs.map(([f, i]) => `<button type="button" class="word-chip net-hub" data-file="${i}">${escapeHtml(f.name)} <span class="insight-num">${f.changedBy}</span></button>`).join('')}</div></section>` : ''}
      ${likelyHtml()}${n.notShown ? `<p class="insight-quiet">The latest ${n.shown.toLocaleString('en-US')} prompts with files; ${n.notShown.toLocaleString('en-US')} earlier ones are only in the numbers.</p>` : ''}`;
  }

  /** One line: where the apps meet. Every file more than one of them changed is in one of these. */
  function meetingsHtml() {
    if (!severalApps()) return '';
    if (!net.meetings.length) return `<p class="insight-quiet net-meet-none">No file here was changed by more than one of ${escapeHtml(andList(net.apps.map((a) => a.name)))}.</p>`;
    const chip = (key, label, count) => `<button type="button" class="word-chip net-meet" data-meeting="${key}" aria-pressed="${String(meeting ?? 'all') === String(key)}">${escapeHtml(label)}${count === null ? '' : ` <span class="insight-num">${plural(count, 'file')}</span>`}</button>`;
    return `<div class="net-meets" role="group" aria-label="Files more than one app changed">${chip('all', 'All prompts', null)}${net.meetings.map((m, k) => chip(k, appNames(m.apps), m.count)).join('')}</div>`;
  }
  const likelyHtml = () => {
    const names = net.apps.filter((a) => a.likely).map((a) => a.name);
    return names.length ? `<p class="insight-quiet">What ${escapeHtml(andList(names))} changed is likely: Atlas recognises ${names.length === 1 ? 'its' : 'their'} records but has not verified them.</p>` : '';
  };

  const legendHtml = (arcs, crossed = false) => `<div class="net-legend"><span><i class="net-key net-key-changed"></i>Changed</span><span><i class="net-key net-key-read"></i>Looked at</span><span><i class="net-key net-key-likely"></i>Likely looked at, from a command</span>${arcs ? '<span><i class="net-key net-key-back"></i>Came back to its file</span>' : ''}${crossed ? '<span><i class="net-key net-key-other"></i>Another app came back to it</span>' : ''}</div>`;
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

  const took = (ms) => {
    const min = Math.round(ms / 60000);
    return ms < 60000 ? 'under a minute' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
  };

  /** What the app did for a prompt, in order. */
  function pathHtml(p) {
    const { parts, other, calls, ms, unchecked, cut: missing, cutAt } = p.path;
    if (!parts.length) return { html: '', hidden: 0 };
    const { again } = pathReturns(parts);
    const likely = new Set(p.files.filter((f) => f.likely && !f.changed).map((f) => f.file));
    const rows = whole ? parts : parts.slice(0, PATH_ROWS);
    let hidden = parts.length - rows.length;
    const items = rows.map((part, k) => {
      const { title, failed } = pathPartText(part);
      const files = whole ? part.files : part.files.slice(0, PATH_FILES);
      const more = part.files.length - files.length;
      hidden += more;
      const chips = files
        .map((f) => `<button type="button" class="word-chip net-hub${likely.has(f) ? ' is-likely' : ''}" data-file="${f}" title="${escapeHtml(net.files[f].name)}${likely.has(f) ? ' (likely, from a command)' : ''}">${escapeHtml(splitName(net.files[f].name).base)}${again[k].has(f) ? ' <span class="net-again">again</span>' : ''}</button>`)
        .join('');
      const gap = missing && k === cutAt ? `<li class="net-part net-part-gap"><span class="net-meta">${plural(missing, 'part')} in between not shown</span></li>` : '';
      return `${gap}<li class="net-part is-${part.kind}${part.failed ? ' has-failed' : ''}" data-part="${k}"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body"><span class="net-part-title">${title}${failed ? ` <span class="net-failed">${failed}</span>` : ''}</span>${chips}${more ? `<span class="net-meta">and ${plural(more, 'more file')}</span>` : ''}</div></li>`;
    });
    const notes = [
      parts.length === rows.length && p.interrupted ? 'You stopped it here.' : '',
      parts.length === rows.length && unchecked ? 'No test, build or check is recorded after its last change.' : ''
    ].filter(Boolean);
    const sum = [plural(calls, 'tool call'), ms !== null ? `over ${took(ms)}` : ''].filter(Boolean).join(' ');
    return {
      hidden,
      html: `<section class="net-path-section"><h3 class="net-column-title">What it did, in order</h3>
        <p class="insight-quiet">${sum}${other ? `, ${other.toLocaleString('en-US')} of them to other tools` : ''}. These are its steps, not its thoughts: what the app wrote or reasoned is not read.</p>
        <div class="net-path"><svg class="net-links" aria-hidden="true"></svg><ol class="net-parts">${items.join('')}</ol></div>
        ${notes.map((t) => `<p class="net-more">${t}</p>`).join('')}</section>`
    };
  }

  /** The prompts of one piece of work, where it began and where it was put right. */
  function workHtml(i) {
    const work = net.prompts[i].work;
    if (work === null) return { html: '', hidden: 0 };
    const all = net.prompts.map((p, k) => k).filter((k) => net.prompts[k].work === work);
    const at = all.indexOf(i);
    const from = whole ? 0 : Math.max(0, Math.min(at - 3, all.length - WORK_ROWS));
    const rows = whole ? all : all.slice(from, from + WORK_ROWS);
    const items = rows.map((k) => {
      const p = net.prompts[k];
      const changed = p.files.filter((f) => f.changed).length;
      const note = [k === all[0] ? 'started it' : p.correction ? 'seems a correction' : '', changed ? `${changed} changed` : '', p.interrupted ? 'you stopped it' : ''].filter(Boolean).join(' · ') || 'no file changed';
      return `<li${k === i ? ' aria-current="true"' : ''}>${promptRow(k, { note, cls: k === i ? 'is-current' : '' })}</li>`;
    });
    return {
      hidden: all.length - rows.length,
      html: `<section class="net-steps"><h3 class="net-column-title">The piece of work it belongs to</h3><p class="insight-quiet">Which prompts belong together is an estimate, from their wording, their time and the files they changed.</p><ol class="net-work">${items.join('')}</ol></section>`
    };
  }

  function promptHtml(i) {
    const n = promptNeighbours(net, i);
    const read = cut(n.read);
    const changed = cut(n.changed);
    const p = net.prompts[i];
    const way = pathHtml(p);
    const work = workHtml(i);
    const about = [severalApps() ? net.apps[p.app].name : '', p.unread && !p.timed ? '' : day(p.time), p.project].filter(Boolean).join(' · ');
    const head = `<div class="net-asked"><p class="net-cell-text">${p.unread ? `${escapeHtml(net.apps[p.app].name)} worked here. What you asked it is not shown.` : escapeHtml(p.text)}</p><p class="net-meta">${escapeHtml(about)}</p>${contextText(p) ? `<p class="net-meta net-context">${escapeHtml(contextText(p))}</p>` : ''}</div>`;
    if (!n.read.length && !n.changed.length) return `${head}${way.html}${showAll(way.hidden + work.hidden)}${work.html}`;
    return `${head}${way.html}${work.html}
      <h3 class="net-column-title net-files-title">All its files</h3>
      <div class="net-stage net-focus" data-stage="focus">
        <svg class="net-links" aria-hidden="true"></svg>
        ${column('Looked at', read.rows.map((l) => fileRow(l.file, linkNote(l), l.likely ? 'is-likely' : '')), 0, 'No file it only looked at is recorded.')}
        <div class="net-column net-center"><div class="net-cell"><p class="net-cell-name">${p.unread ? 'This work' : 'This prompt'}</p></div></div>
        ${column('Changed', changed.rows.map((l) => fileRow(l.file, linkNote(l), 'is-changed')), 0, 'It changed no file.')}
      </div>
      ${showAll(read.more + changed.more + way.hidden + work.hidden)}${legendHtml(false)}
      ${stepList('It built on', n.before, 'from')}${stepList('Later prompts that came back to its files', n.after, 'to')}`;
  }

  /** A file's story, top to bottom: who changed it with which prompt, and what did not work. */
  function fileHtml(i) {
    const f = net.files[i];
    const { base, folder } = splitName(f.name);
    const story = fileStory(net, i);
    const read = fileNeighbours(net, i).read.reverse();
    const head = `<div class="net-asked"><p class="net-cell-name">${escapeHtml(base)}</p>${folder ? `<p class="net-meta">${escapeHtml(folder)}</p>` : ''}</div>`;
    const looks = read.length
      ? `<details class="net-looks"><summary>${plural(read.length, 'prompt')} only looked at it</summary>${read.map((l) => promptRow(l.prompt, { note: linkNote(l) || 'looked at', cls: l.likely ? 'is-likely' : '' })).join('')}</details>`
      : '';
    if (!story.count) return `${head}<p class="insight-quiet">No prompt here changed it.</p>${looks}`;
    // The latest part of a long story; the earlier one is a click away
    let skip = whole ? 0 : Math.max(0, story.count - story.undated.length - STORY_ROWS);
    const hidden = skip;
    const row = (e, app = false) => `<li class="net-part ${e.link ? 'is-change' : 'has-failed'}"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body">${promptRow(e.prompt, { note: storyNote(net, e), app, when: !app })}</div></li>`;
    const chapters = story.chapters
      .map((c) => {
        const rows = c.entries.slice(skip);
        skip = Math.max(0, skip - c.entries.length);
        if (!rows.length) return '';
        return `<section class="net-chapter">${severalApps() ? `<h3 class="net-chapter-app">${appMark(net.apps[c.app].name)}${escapeHtml(net.apps[c.app].name)}</h3>` : ''}<ol class="net-parts">${rows.map(row).join('')}</ol></section>`;
      })
      .join('');
    const counts = net.apps.map((a, k) => [a.name, [...story.chapters.flatMap((c) => c.entries), ...story.undated].filter((e) => e.app === k && e.link).length, a]).filter(([, n]) => n);
    const total = counts.reduce((n, c) => n + c[1], 0);
    const passed = story.chapters.length - 1;
    const sum = story.several
      ? `${andList(counts.map(([name, n]) => `${name} changed it ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}`))}.${passed > 0 && !story.undated.length ? ` It passed from one app to another ${passed === 1 ? 'once' : passed === 2 ? 'twice' : `${passed} times`}.` : ''}`
      : total ? `${plural(total, 'prompt')} changed it.` : 'No prompt changed it.';
    return `${head}<p class="net-summary">${escapeHtml(sum)}</p>
      ${hidden ? `<button type="button" class="chip-btn net-all" data-all>Show ${hidden.toLocaleString('en-US')} Earlier</button>` : ''}
      <div class="net-story">${chapters}</div>
      ${story.undated.length ? `<section class="net-chapter"><h3 class="net-column-title">When is not recorded</h3><ol class="net-parts">${story.undated.map((e) => row(e, true).replace('<li class="net-part', '<li class="net-part is-undated')).join('')}</ol></section>` : ''}
      ${f.gone ? '<p class="net-more">The file is not there any more.</p>' : ''}
      <p class="insight-quiet net-story-note">From the apps' own records. What you or another program changed in between is not in them.</p>
      ${likelyHtml()}${looks}`;
  }

  /** From a part of the path that changed a file again, back to the part that changed it before. */
  function drawPath() {
    const box = root.querySelector('.net-path');
    if (!box || box.offsetParent === null) return;
    const svg = box.querySelector('.net-links');
    const at = box.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${at.width} ${at.height}`);
    svg.replaceChildren();
    const dot = new Map([...box.querySelectorAll('[data-part]')].map((el) => [Number(el.dataset.part), el.querySelector('.net-dot').getBoundingClientRect()]));
    for (const { from, to } of pathReturns(net.prompts[focus.index].path.parts).back) {
      const [a, b] = [dot.get(to), dot.get(from)];
      if (!a || !b) continue;
      const [y1, y2] = [a, b].map((r) => r.top + r.height / 2 - at.top);
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', arc(a.left - at.left - 3, y1, y2, Math.min(40, 14 + Math.abs(y1 - y2) / 12)));
      p.setAttribute('class', 'net-link is-back');
      svg.append(p);
    }
  }

  /** The curves, from where the rows are now. */
  function drawLinks() {
    if (focus?.kind === 'prompt') drawPath();
    const stage = root.querySelector('.net-stage');
    if (!stage || stage.offsetParent === null) return;
    const svg = stage.querySelector(':scope > .net-links');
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
    const kind = (l) => (l.changed ? (l.likely ? 'is-changed is-likely' : 'is-changed') : l.likely ? 'is-likely' : 'is-read');
    if (stage.dataset.stage === 'overview') {
      const promptEl = new Map([...stage.querySelectorAll('[data-prompt]')].map((e) => [Number(e.dataset.prompt), e]));
      const fileEl = new Map([...stage.querySelectorAll('[data-file]')].map((e) => [Number(e.dataset.file), e]));
      for (const s of net.steps) {
        if (!s.changed.length || !promptEl.has(s.from) || !promptEl.has(s.to)) continue;
        const a = side(promptEl.get(s.to), false);
        const b = side(promptEl.get(s.from), false);
        add(arc(a.x, a.y, b.y, Math.min(44, 14 + Math.abs(b.y - a.y) / 9)), net.prompts[s.to].app === net.prompts[s.from].app ? 'is-back' : 'is-back is-other', { p: s.to, q: s.from });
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
    else if (el.dataset.meeting !== undefined) {
      meeting = el.dataset.meeting === 'all' ? null : Number(el.dataset.meeting);
      page = 0;
      render({ focusRow: `[data-meeting="${el.dataset.meeting}"]` });
    } else if (el.dataset.all !== undefined) {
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
      meeting = null;
      render();
    },
    clear() {
      net = null;
      focus = null;
    }
  };
}
