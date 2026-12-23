/**
 * Following changes: the line under the toolbar that says what changed since the scan, the question
 * asked once, and the list of changed files in the side panel. The backend follows paths and sizes
 * (src/monitoring/folder-follow.js); this makes the scan again by itself once things are quiet and
 * nobody is working in the window.
 */
const count = (n, one, many = `${one}s`) => `${Number(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;
const list = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** "340 new files (1.2 GB) and 12 files that grew (40 MB), most of it in debug", or "" */
export function changesText(changes, formatBytes) {
  if (!changes) return '';
  const parts = [];
  if (changes.newFiles) parts.push(`${count(changes.newFiles, 'new file')} (${formatBytes(changes.newBytes)})`);
  if (changes.grownFiles) parts.push(`${count(changes.grownFiles, 'file')} that grew by ${formatBytes(changes.grownBytes)}`);
  if (changes.goneFiles) parts.push(`${count(changes.goneFiles, 'file')} gone`);
  if (!parts.length) return changes.complete ? '' : 'More changed than could be followed';
  return `${changes.complete ? '' : 'At least '}${list(parts)}${changes.mostIn ? `, most of it in ${changes.mostIn}` : ''}`;
}

export function followText(follow, { formatBytes, formatTime }) {
  if (!follow?.on || !follow.since) return '';
  if (follow.refreshing) return 'Bringing the scan up to date…';
  const said = changesText(follow.changes, formatBytes);
  return said ? `Since ${formatTime(follow.since)}: ${said}.` : `Following changes since ${formatTime(follow.since)}. Nothing new yet.`;
}

/** Quiet long enough, and nothing the user is in the middle of. */
export function mayRefresh({ follow, busy, idleMs, focused }) {
  return Boolean(follow?.on && follow.ready && !follow.refreshing && !busy && (!focused || idleMs >= 60_000));
}

const POLL_MS = 15_000;

export function createFollow({ line, panel, api, escapeHtml, formatBytes, formatTime, formatDate, shortPath, isBusy, showState, openFile, openMap, showToast, offersShown }) {
  let follow = null;
  let lastInput = Date.now();
  let refreshedAt = null;
  let refreshing = false;
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
    window.addEventListener(type, () => (lastInput = Date.now()), { passive: true, capture: true });
  }

  const render = () => {
    // One question at a time: the offers of the scan come first
    const ask = follow?.offer && !offersShown();
    const text = followText(follow && { ...follow, refreshing: refreshing || follow.refreshing }, { formatBytes, formatTime });
    line.classList.toggle('hidden', !ask && !text);
    line.classList.toggle('is-offer', Boolean(ask));
    const key = JSON.stringify([ask, text, refreshing, refreshedAt]);
    if (line.dataset.shown === key) return;
    line.dataset.shown = key;
    if (ask) {
      line.innerHTML = `
        <div class="offer-text">
          <strong>Follow what changes from now on?</strong>
          <span>While this window is open, Atlas notices new and changed files in this app's own folders and brings the scan up to date once things are quiet. It looks at names and sizes only, reads no prompt for it and removes nothing. You can turn it off under Settings → General.</span>
        </div>
        <div class="offer-actions">
          <button type="button" class="primary-btn" data-follow="on">Follow Changes</button>
          <button type="button" class="link-btn" data-follow="off">Not Now</button>
        </div>`;
      return;
    }
    line.innerHTML = text
      ? `<span class="follow-text">${escapeHtml(text)}${refreshedAt && !refreshing ? ` <span class="follow-when">Brought up to date at ${escapeHtml(formatTime(refreshedAt))}.</span>` : ''}</span>
         <button type="button" class="link-btn" data-follow="files">Show Files</button>
         ${refreshing ? '' : '<button type="button" class="link-btn" data-follow="refresh">Refresh Now</button>'}`
      : '';
  };

  const look = async () => {
    try {
      follow = (await api('/api/follow')).follow;
    } catch {
      return; // Asked again in a moment
    }
    render();
    if (!refreshing && mayRefresh({ follow, busy: isBusy(), idleMs: Date.now() - lastInput, focused: document.hasFocus() && !document.hidden })) await refresh();
  };

  const refresh = async ({ asked = false } = {}) => {
    if (refreshing) return;
    refreshing = true;
    render();
    try {
      await api('/api/scan/refresh', 'POST', {});
      let res = null;
      while (!res) {
        await new Promise((r) => setTimeout(r, 500));
        // The user began something meanwhile: what is shown stays as it is
        if (!asked && isBusy()) await api('/api/scan/refresh/cancel', 'POST', {});
        const r = await api('/api/scan/refresh');
        if (!r.pending) res = r;
      }
      refreshedAt = new Date().toISOString();
      showState(res);
    } catch (err) {
      if (asked && !/SCAN_CANCELLED/.test(err.message)) showToast(/BUSY/.test(err.message) ? 'Atlas is still working on something else. Try again in a moment.' : `Could not refresh the scan: ${err.message}`);
    } finally {
      refreshing = false;
      await look();
    }
  };

  const set = async (on) => {
    follow = (await api('/api/follow', 'POST', { on })).follow;
    render();
    return follow.on;
  };

  const close = () => {
    panel.classList.add('hidden');
    panel.innerHTML = '';
  };

  const showFiles = async () => {
    openMap();
    let res;
    try {
      res = await api('/api/follow/files');
    } catch (err) {
      showToast(`Could not list the files: ${err.message}`);
      return;
    }
    const { now, scan } = res;
    const nowRows = now.results
      .map(
        (f) => `<div class="search-row follow-row">
          <span></span><span class="search-row-name">${escapeHtml(f.name)}</span>
          <span class="search-row-size">${f.isNew ? `new · ${formatBytes(f.sizeBytes)}` : `${f.deltaBytes < 0 ? '−' : '+'}${formatBytes(Math.abs(f.deltaBytes))}`}</span>
          <span class="search-row-path mono">${escapeHtml(shortPath(f.path))}</span></div>`
      )
      .join('');
    const rows = scan.results
      .map(
        (f, i) => `<button type="button" class="search-row" data-index="${i}">
          <span></span><span class="search-row-name">${escapeHtml(f.label)}</span>
          <span class="search-row-size">${f.isNew ? 'new' : 'changed'} · ${formatBytes(f.sizeBytes)}</span>
          <span class="search-row-path mono">${escapeHtml(shortPath(f.metadata.canonicalPath))}</span></button>`
      )
      .join('');
    const shownOf = (part, order) => (part.total > part.results.length ? `<div class="inspector-note">Showing the ${part.results.length} ${order}.</div>` : '');
    panel.innerHTML = `
      <div class="inspector-section">
        <div class="search-head"><div class="inspector-section-title">New and changed files</div><button type="button" class="link-btn" data-close>Close</button></div>
        ${
          res.following
            ? `<div class="follow-head">After this scan${now.total ? ` · ${count(now.total, 'file')}` : ''}</div>
               ${now.total ? `<div class="inspector-note">Seen in the app's own folders. The next refresh says where they came from.</div>${shownOf(now, 'largest')}<div class="search-list">${nowRows}</div>` : '<div class="inspector-note">Nothing new yet.</div>'}`
            : ''
        }
        ${
          scan.since
            ? `<div class="follow-head">Since your scan of ${escapeHtml(formatDate(scan.since))}${scan.total ? ` · ${count(scan.total, 'file')}, ${scan.newFiles.toLocaleString('en-US')} of them new` : ''}</div>
               <div class="inspector-note">${scan.total ? 'By the dates of the files. Choose one to see where it came from.' : 'No file has a later date.'}</div>${shownOf(scan, 'newest')}<div class="search-list">${rows}</div>`
            : '<div class="inspector-note">This is the first scan of this app, so there is no earlier one to compare with.</div>'
        }
      </div>`;
    panel.classList.remove('hidden');
    panel.parentElement.scrollTop = 0;
    panel.querySelector('[data-close]').addEventListener('click', close);
    panel.querySelectorAll('button.search-row').forEach((row) => row.addEventListener('click', () => openFile(scan.results[Number(row.dataset.index)])));
  };

  line.addEventListener('click', async (e) => {
    const what = e.target.closest('[data-follow]')?.dataset.follow;
    if (what === 'files') return showFiles();
    if (what === 'refresh') return refresh({ asked: true });
    if (what !== 'on' && what !== 'off') return;
    try {
      await set(what === 'on');
      if (what === 'off') showToast('You can turn it on later under Settings → General.');
    } catch (err) {
      showToast(`Could not save that: ${err.message}`);
    }
  });
  setInterval(look, POLL_MS);

  return {
    /** A scan the user started is shown: nothing of the one before stays. */
    scanned() {
      refreshedAt = null;
      close();
      return look();
    },
    look,
    set,
    isListOpen: () => !panel.classList.contains('hidden'),
    showFiles,
    render
  };
}
