/**
 * The Network view's File History: one file, change by change, from the first the records hold to
 * the last. The steps come from what the network already says (fileStory); a step's lines are read
 * when the user opens that step, one at a time, and are gone when another is opened. Nothing is
 * read ahead, and the file itself is never put together or opened (AGENTS.md rule 6).
 */
export const HISTORY_FILES = 12;
const HISTORY_MORE = 40;
/** Stepping past with a key held down opens nothing: only a step the user stays on is read. */
const STEP_WAIT = 150;

/** The files prompts changed, the most often changed first. */
export function historyFiles(net) {
  return net.files
    .map((f, i) => i)
    .filter((i) => net.files[i].changedBy > 0)
    .sort((a, b) => net.files[b].changedBy - net.files[a].changedBy || net.files[a].name.localeCompare(net.files[b].name, 'en', { numeric: true }));
}

/**
 * The steps of a file: every change, and every try that failed, in the order of its story
 * (fileStory); with several apps, those without a time at the end, since their place is not
 * recorded. `why` says why a step has no lines to show; `missing` counts prompts that changed the
 * file too but are not among those the network shows.
 */
export function historySteps(net, file, story) {
  const step = (e, undated) => ({
    ...e,
    undated,
    why: !e.link ? 'tried' : net.prompts[e.prompt].unread ? 'not-allowed' : !net.files[file].key ? 'no-record' : null
  });
  const steps = [...story.chapters.flatMap((c) => c.entries).map((e) => step(e, false)), ...story.undated.map((e) => step(e, true))];
  const told = new Set(steps.filter((s) => s.link).map((s) => s.prompt)).size;
  return { steps, missing: Math.max(0, net.files[file].changedBy - told) };
}

/**
 * Where a step changed the file, from the line numbers the network already says (its `moments`):
 * the file as it was after the step, its prompt's lines in it, and how long the file was at most,
 * so one step can be held against another. Null when the records do not say where.
 */
export function placeOfStep(net, file, step) {
  const moments = net.files[file].moments || [];
  if (step.why === 'tried' || !moments.length) return null;
  const m = moments.findLast((x) => x.prompt === step.prompt && (step.until === undefined || (x.at >= step.at && x.at <= step.until)));
  if (!m) return null;
  const reach = (x) => x.length ?? Math.max(1, ...x.spans.map((s) => s[1]), ...x.cuts) * 1.08;
  return { ...m, total: reach(m), longest: Math.max(...moments.map(reach)) };
}

/** Of a prompt told in parts, only the changes of this part; one without a time belongs to each. */
export function changesWithin(changes, from, until) {
  return from === null || from === undefined ? changes : changes.filter((c) => c.at === null || (c.at >= from && c.at <= until));
}

/** Reads the change of the step that is open, and only that: a later step or leaving drops it. */
export function createStepReader(load, { wait = STEP_WAIT } = {}) {
  let ticket = 0;
  let timer = null;
  const leave = () => {
    ticket += 1;
    clearTimeout(timer);
  };
  return {
    leave,
    /** `show` gets the changes, or null when they could not be read; never those of a step left. */
    open(asked, show) {
      leave();
      const mine = ticket;
      timer = setTimeout(async () => {
        const got = await Promise.resolve(load(asked)).catch(() => null);
        if (mine === ticket) show(got);
      }, wait);
    }
  };
}

/** The view itself. The words and rows it shares with the rest of Network are given to it. */
export function createFileHistory({ root, loadChange, escapeHtml, plural, words }) {
  const reader = createStepReader(loadChange || (async () => null));
  let rows = HISTORY_FILES;
  // The file that is open: its steps, and where the user is
  let now = null;

  function filesHtml(net) {
    const files = historyFiles(net);
    const more = files.length - rows;
    return `<p class="net-summary">Choose a file to go through its changes one by one, as each was made.</p>
      <div class="net-history-files">${files.slice(0, rows).map((i) => words.fileRow(i, plural(net.files[i].changedBy, net.files[i].apps.some((a) => net.apps[a].unread) ? 'change' : 'prompt')).replace(' data-file=', ' data-history=')).join('')}</div>
      ${more > 0 ? `<button type="button" class="chip-btn net-all" data-history-more>Show ${Math.min(more, HISTORY_MORE)} More</button>` : ''}`;
  }

  const whenOf = (net, s) => (s.at === null ? 'no recorded time' : words.day(s.at));
  function rowHtml(net, s, k) {
    const p = net.prompts[s.prompt];
    const app = net.apps[s.app];
    const meta = [whenOf(net, s), net.apps.length > 1 && !p.unread ? app.name : '', s.why === 'tried' ? 'tried, ended with an error' : '', s.again && !p.unread ? 'the same prompt again' : ''].filter(Boolean).join(' · ');
    const first = s.undated && !now.steps[k - 1]?.undated ? '<li class="net-history-gap net-meta">When is not recorded</li>' : '';
    return `${first}<li><button type="button" class="net-history-step${s.why === 'tried' ? ' is-tried' : ''}" data-step="${k}" tabindex="${k === now.at ? 0 : -1}"${k === now.at ? ' aria-current="step"' : ''}>${net.apps.length > 1 ? words.appMark(app) : ''}<span class="net-history-said">${words.said(p)}<span class="net-meta">${escapeHtml(meta)}</span></span></button></li>`;
  }

  const WHY = {
    tried: () => 'This try ended with an error, so it changed nothing to show.',
    'not-allowed': (name) => `What ${name} changed here is not shown, since its prompts are not.`,
    'no-record': () => 'The record of this change could not be found any more.'
  };
  const quiet = (text) => `<p class="insight-quiet">${escapeHtml(text)}</p>`;
  function detailHtml(net) {
    const s = now.steps[now.at];
    const why = s.why ? quiet(WHY[s.why](net.apps[s.app].name)) : '';
    return `${words.promptRow(s.prompt, { note: words.note(s) })}<div class="net-history-change">${why || (now.open ? quiet('Reading the record…') : `<button type="button" class="chip-btn" data-step="${now.at}">Show Change</button>`)}</div>`;
  }

  /** The file as a strip, first line to last, and where this step's lines are in it. */
  function whereHtml(net) {
    const m = placeOfStep(net, now.file, now.steps[now.at]);
    if (!m) return `<p class="net-meta">${now.steps[now.at].why === 'tried' ? 'This try changed no line.' : 'Where in the file this was is not recorded.'}</p>`;
    const at = (line) => `${((line - 1) / m.total) * 100}%`;
    const of = m.length === null ? '' : ` of ${m.length.toLocaleString('en-US')}`;
    const range = words.range(m.spans.length ? m.spans : m.cuts.map((c) => [c, c]));
    const said = `${m.spans.length ? `${range[0].toUpperCase()}${range.slice(1)}${of} ${range.startsWith('line ') ? 'was' : 'were'} this prompt's after this step.` : `It only took lines out, at ${range}${of}.`}${m.length === null ? ' How long the file was is not recorded.' : ''}`;
    return `<div class="net-where-track" aria-hidden="true"><div class="net-where-file${m.length === null ? ' is-open' : ''}" style="width:${(m.total / m.longest) * 100}%">${m.spans.map(([a, b]) => `<i style="left:${at(a)};width:${((b - a + 1) / m.total) * 100}%"></i>`).join('')}${m.cuts.map((c) => `<i class="is-cut" style="left:${at(c)}"></i>`).join('')}</div></div><p class="net-meta">${escapeHtml(said)}</p>`;
  }

  function html(net, file, story, at) {
    now = { net, file, ...historySteps(net, file, story), at: 0, open: false };
    now.at = Math.min(Math.max(0, at), now.steps.length - 1);
    const f = net.files[file];
    const notes = [
      now.missing ? `${plural(now.missing, 'more prompt')} changed it, too far back for this view.` : '',
      net.days ? `Only the last ${net.days} days are looked at.` : '',
      f.gone ? 'The file is not there any more.' : ''
    ].filter(Boolean).join(' ');
    return `${words.head(file)}${notes ? `<p class="net-more">${notes}</p>` : ''}
      <div class="net-history">
        <div class="net-history-bar" role="group" aria-label="Steps"><button type="button" class="chip-btn" data-step-by="-1">‹ Previous</button><span class="net-meta" data-step-count aria-live="polite"></span><button type="button" class="chip-btn" data-step-by="1">Next ›</button></div>
        ${net.files[file].moments ? `<div class="net-where">${whereHtml(net)}</div>` : ''}
        <ol class="net-history-steps" aria-label="Changes, first to last">${now.steps.map((s, k) => rowHtml(net, s, k)).join('')}</ol>
        <div class="net-history-detail">${detailHtml(net)}</div>
      </div>
      <p class="insight-quiet net-story-note">From the apps' own records. What you or another program changed in between is not in them.</p>`;
  }

  /** After the page is drawn: where the user is, in the bar and in the list. */
  function settle({ focusRow = false } = {}) {
    const box = root.querySelector('.net-history');
    if (!box || !now) return;
    const [first, last] = [now.at === 0, now.at === now.steps.length - 1];
    box.querySelector('[data-step-count]').textContent = `${(now.at + 1).toLocaleString('en-US')} of ${now.steps.length.toLocaleString('en-US')}`;
    // Not disabled: the one with the focus would lose it at the end
    box.querySelector('[data-step-by="-1"]').setAttribute('aria-disabled', String(first));
    box.querySelector('[data-step-by="1"]').setAttribute('aria-disabled', String(last));
    for (const el of box.querySelectorAll('.net-history-step')) {
      const here = Number(el.dataset.step) === now.at;
      el.tabIndex = here ? 0 : -1;
      if (here) el.setAttribute('aria-current', 'step');
      else el.removeAttribute('aria-current');
      if (!here) continue;
      const list = el.closest('ol');
      const [a, b] = [el.getBoundingClientRect(), list.getBoundingClientRect()];
      if (a.top < b.top + 4) list.scrollTop -= b.top + 4 - a.top;
      else if (a.bottom > b.bottom - 4) list.scrollTop += a.bottom - b.bottom + 4;
      if (focusRow) el.focus({ preventScroll: true });
    }
  }

  /** Opens a step because the user chose it: its lines are read now, those shown before are gone. */
  function go(at, options = {}) {
    if (!now || at < 0 || at >= now.steps.length || (at === now.at && now.open)) return;
    const { net, file } = now;
    const s = now.steps[at];
    now.at = at;
    now.open = true;
    reader.leave();
    root.querySelector('.net-history-detail').innerHTML = detailHtml(net);
    const strip = root.querySelector('.net-where');
    if (strip) {
      const [was, next] = [strip.querySelector('.net-where-file')?.style.width, whereHtml(net)];
      strip.innerHTML = next;
      const drawn = strip.querySelector('.net-where-file');
      if (was && drawn) {
        // The file grows or shrinks from how it was drawn before
        const to = drawn.style.width;
        drawn.style.width = was;
        drawn.getBoundingClientRect();
        drawn.style.width = to;
      }
    }
    settle(options);
    if (s.why) return;
    const p = net.prompts[s.prompt];
    reader.open({ sessionId: p.sessionId, turn: p.turn, file: net.files[file].key }, (got) => {
      const box = root.querySelector('.net-history-change');
      if (!box) return;
      if (got) words.changes(box, { ...got, changes: changesWithin(got.changes, s.until === undefined ? null : s.at, s.until) }, file);
      else box.innerHTML = quiet('The change could not be read. Open Network again to try once more.');
    });
  }

  return {
    filesHtml,
    html,
    settle,
    go,
    /** Where the user is, to come back to. */
    at: () => now?.at ?? 0,
    more: () => (rows += HISTORY_MORE),
    /** Another view, or another file: nothing asked for before may still arrive. */
    leave: () => {
      reader.leave();
      now = null;
    },
    reset: () => (rows = HISTORY_FILES),
    /** Left and right step anywhere here; up, down, Home and End in the list. */
    key(e) {
      if (!now || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target.closest?.('.net-code, input, select, textarea')) return false;
      const inList = Boolean(e.target.closest?.('.net-history-steps'));
      const to = { ArrowLeft: now.at - 1, ArrowRight: now.at + 1, ...(inList ? { ArrowUp: now.at - 1, ArrowDown: now.at + 1, Home: 0, End: now.steps.length - 1 } : {}) }[e.key];
      if (to === undefined) return false;
      go(to, { focusRow: inList });
      return true;
    }
  };
}
