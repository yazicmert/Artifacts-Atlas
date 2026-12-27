/** Cards of Insights on cleaning up: space, suggestions, earlier cleanups, files to review, unused files. */
import { BASIS_LABELS } from '/window/details-parts.js';
import { insightCard } from '/window/insights-cards.js';
import { quarantineWaits } from '/window/settings-parts.js';
import { uiState } from '/window/state.js';
import { escapeHtml, fileManagerName, formatArtifactTypeLabelClient, formatBytes, formatDate, pluralize, shortPath } from '/window/words.js';

/* How much space a cleanup gives back, and by how much the disk's free space grows. A file in the
   Quarantine still takes its space, so the figures are for after it is deleted there. */
function growthPercentText(percent) {
  if (percent < 0.1) return 'less than 0.1%';
  return `${percent < 10 ? percent.toFixed(1).replace(/\.0$/, '') : Math.round(percent).toLocaleString('en-US')}%`;
}

export function spaceCardHtml(space) {
  if (!space || space.gainBytes <= 0) return '';
  const { removable, held, disk } = space;
  const row = (cls, label, bytes, note = '') =>
    `<div class="insight-row"><span><span class="space-dot ${cls}"></span>${label}${note ? ` <span class="space-note">${note}</span>` : ''}</span><span class="insight-num">${formatBytes(bytes)}</span></div>`;
  let bar = '';
  if (disk) {
    // Free space after the cleanup is the whole bar, so what it adds stays visible
    const width = (bytes) => (bytes > 0 ? Math.max(0.6, (bytes / space.freeAfterBytes) * 100) : 0);
    bar = `<div class="space-bar" role="img" aria-label="Free space grows from ${formatBytes(disk.freeBytes)} to about ${formatBytes(space.freeAfterBytes)}">
        <span class="space-free" style="flex:1 1 0"></span>${removable.bytes ? `<span class="space-removable" style="width:${width(removable.bytes)}%"></span>` : ''}${held.bytes ? `<span class="space-held" style="width:${width(held.bytes)}%"></span>` : ''}
      </div>`;
  }
  return insightCard(
    'Space you can get back',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${formatBytes(space.gainBytes)}</div>
         <div class="insight-meta">${
           disk
             ? space.growthPercent === null
               ? `This disk is full: it would have about ${formatBytes(space.freeAfterBytes)} free`
               : `Free space grows by ${growthPercentText(space.growthPercent)}, from ${formatBytes(disk.freeBytes)} to about ${formatBytes(space.freeAfterBytes)} of ${formatBytes(disk.totalBytes)}`
             : 'once it is deleted from the Quarantine'
         }</div>
       </div>
       <div>
         ${disk ? row('space-free', 'Free now', disk.freeBytes) : ''}
         ${removable.bytes ? row('space-removable', 'Can be removed', removable.bytes, pluralize(removable.count, 'file')) : ''}
         ${held.bytes ? row('space-held', 'Already in Quarantine', held.bytes, pluralize(held.count, 'file')) : ''}
       </div>
     </div>
     ${bar}
     <p class="insight-quiet">Safe files, and the folders suggested below. Moving a file to the Quarantine frees nothing yet: its space comes back when it is deleted there, after ${quarantineWaits().scheduledDays} days for a suggested cleanup, or when you empty old files after ${quarantineWaits().manualDays}.</p>`,
    { wide: true }
  );
}

/* What earlier cleanups of a folder showed, from the Quarantine's records. */
function pastCleanupText(h) {
  if (!h?.moved) return '';
  return [
    h.madeAgain ? `the app made ${pluralize(h.madeAgain, 'file')} here again after an earlier cleanup` : '',
    h.quiet ? `${pluralize(h.quiet, 'file')} cleaned up here a week or more ago ${h.quiet === 1 ? 'was' : 'were'} not made again` : '',
    h.putBack ? `you put ${pluralize(h.putBack, 'file')} back` : ''
  ].filter(Boolean).join(' · ');
}

function pastCleanupHtml(h) {
  const text = pastCleanupText(h);
  return text ? `<span class="suggestion-meta suggestion-past">Earlier: ${escapeHtml(text)}</span>` : '';
}

/* Folders the cleanups leave out because the user keeps them or put files back from them. */
function leftOutHtml(folders) {
  if (!folders?.length) return '';
  const bytes = folders.reduce((sum, f) => sum + f.bytes, 0);
  const rows = folders
    .map(
      (f) => `
      <div class="suggestion-row review-group-row">
        <span class="suggestion-main">
          <span class="suggestion-folder mono" title="${escapeHtml(f.key)}">${escapeHtml(shortPath(f.key))}</span>
          <span class="suggestion-meta">${pluralize(f.count, 'file')} · ${f.reason === 'kept' ? 'you chose to keep it' : `you put ${pluralize(f.putBack, 'file')} back${f.putBackAt ? ` on ${escapeHtml(formatDate(f.putBackAt))}` : ''}`}</span>
          <span class="review-group-actions"><button class="link-btn" type="button" data-suggest-again="${escapeHtml(f.id)}">Suggest Again</button></span>
        </span>
        <span class="insight-num">${formatBytes(f.bytes)}</span>
      </div>`
    )
    .join('');
  return `<details class="review-kept"><summary>${pluralize(folders.length, 'folder')} left out by your choices · ${formatBytes(bytes)}</summary>${rows}</details>`;
}

/* Suggested cleanups: the app's own folders it has left untouched, each ticked by default and
   cleared in one step. Unticking a folder leaves it out. */
export function suggestionsCardHtml(plan) {
  if (!plan) return '';
  const choices = (plan.dayChoices || [7, 30, 90])
    .map((d) => `<option value="${d}"${d === plan.minDays ? ' selected' : ''}>${d} days</option>`)
    .join('');
  const picker = `<label class="unused-picker">Untouched for at least <select id="suggestion-days" class="filter-select">${choices}</select></label>`;
  if (!plan.groups?.length) {
    return insightCard('Suggested cleanup', `<div class="insight-split"><div><p class="insight-quiet">Nothing to suggest: ${plan.leftOut?.length ? 'what is left is in folders you keep.' : plan.recentCount ? `the caches, logs and temporary files here were used in the last ${plan.minDays} days.` : 'there are no caches, logs or temporary files here that the app makes again by itself.'}</p></div><div>${picker}</div></div>${leftOutHtml(plan.leftOut)}`, { wide: true });
  }
  uiState.suggestionPicks = uiState.suggestionPicks || {};
  const largest = Math.max(...plan.groups.map((g) => g.bytes), 1);
  const rows = plan.groups
    .map((g) => {
      const on = uiState.suggestionPicks[g.id] !== false;
      const mix = [g.safeCount ? `${g.safeCount} safe` : '', g.reviewCount ? `${g.reviewCount} review first` : ''].filter(Boolean).join(' · ');
      return `
        <label class="suggestion-row">
          <input type="checkbox" data-suggestion="${escapeHtml(g.id)}"${on ? ' checked' : ''} />
          <span class="suggestion-main">
            <span class="suggestion-folder mono" title="${escapeHtml(g.folder)}">${escapeHtml(shortPath(g.folder))}${g.topLevel ? '<span class="suggestion-top"> · files directly in it</span>' : ''}</span>
            <span class="suggestion-meta">${pluralize(g.count, 'file')} · ${escapeHtml(mix)}${g.newestChange ? ` · last changed ${escapeHtml(formatDate(g.newestChange))}` : ''}</span>
            ${pastCleanupHtml(g.history)}
            <span class="suggestion-bar"><span style="width:${Math.max(2, Math.round((g.bytes / largest) * 100))}%"></span></span>
          </span>
          <span class="insight-num">${formatBytes(g.bytes)}</span>
        </label>`;
    })
    .join('');
  const picked = plan.groups.filter((g) => uiState.suggestionPicks[g.id] !== false);
  const pickedBytes = picked.reduce((sum, g) => sum + g.bytes, 0);
  return insightCard(
    'Suggested cleanup',
    `<div class="insight-split">
       <div>
         <div class="insight-figure" id="suggestion-figure">${formatBytes(pickedBytes)}</div>
         <div class="insight-meta" id="suggestion-meta">${pluralize(picked.length, 'folder')} picked, of ${formatBytes(plan.bytes)} the app has left untouched</div>
         <button id="suggestion-clean-btn" class="primary-btn insight-cta" type="button"${picked.length ? '' : ' disabled'}>Clean Up…</button>
       </div>
       <div>${picker}</div>
     </div>
     <div class="suggestion-list">${rows}</div>
     ${plan.otherGroups ? `<p class="insight-quiet">${pluralize(plan.otherGroups, 'smaller folder')} not listed.</p>` : ''}
     ${leftOutHtml(plan.leftOut)}
     <p class="insight-quiet">Only files the app keeps for itself and can make again, such as caches, temporary files and logs: never your projects, settings, skills, plug-ins, backups, session records, protected or high-risk files, or files of a session that may be running. They move to the Quarantine and are deleted after ${plan.deleteAfterDays} days; one the app makes again is kept.</p>`,
    { wide: true }
  );
}

/* Review-first files, a folder at a time: what each group is, how big, which sessions, and one
   decision for all of it. A move goes through the usual review and can be put back. */
const REVIEW_KIND_LABELS = { remade: 'Made again by the app', 'session-work': 'Session working files', unrecognised: 'Not recognised' };
const ifRemoved = (lose) => (lose ? ` If you remove it: ${escapeHtml(lose.replace(/^(?:You|Nothing|It|The|A|Removing) /, (w) => w.toLowerCase()))}` : '');

function reviewGroupRowHtml(g, { kept = false } = {}) {
  const meta = [
    `${pluralize(g.count, 'file')}`,
    g.sessionCount ? pluralize(g.sessionCount, 'session') : '',
    g.newestChange ? `last changed ${formatDate(g.newestChange)}` : ''
  ].filter(Boolean).join(' · ');
  return `
    <div class="suggestion-row review-group-row">
      <span class="suggestion-main">
        <span class="suggestion-folder mono" title="${escapeHtml(g.label)}">${escapeHtml(shortPath(g.label))}</span>
        <span class="suggestion-meta">${g.kind === 'unrecognised' || g.kind === 'partly' ? '' : `<strong>${escapeHtml(REVIEW_KIND_LABELS[g.kind] || BASIS_LABELS[g.basis] || '')}</strong> · `}${escapeHtml(g.what)}${ifRemoved(g.lose)}</span>
        ${(g.several || []).map((s) => `<span class="suggestion-meta">${pluralize(s.count, 'file')}: ${escapeHtml(s.what)}${ifRemoved(s.lose)}</span>`).join('')}
        ${(g.facts || []).map((f) => `<span class="suggestion-meta">${escapeHtml(f)}</span>`).join('')}
        <span class="suggestion-meta">${escapeHtml(meta)}${g.inUse ? ' · <span class="review-in-use">a session may still be running; its files stay</span>' : ''}</span>
        ${pastCleanupHtml(g.history)}
        <span class="suggestion-meta">For example: <span class="mono">${g.examples.map(escapeHtml).join(', ')}</span></span>
        <span class="review-group-actions">
          ${kept
            ? `<button class="link-btn" type="button" data-review-unkeep="${escapeHtml(g.id)}">Show Again</button>`
            : `<button class="secondary-btn" type="button" data-review-move="${escapeHtml(g.id)}">Move to Quarantine…</button>
               <button class="link-btn" type="button" data-review-keep="${escapeHtml(g.id)}">Keep</button>`}
          <button class="link-btn" type="button" data-reveal="review-group:${escapeHtml(g.id)}" data-label="${escapeHtml(shortPath(g.label))}">Show in ${escapeHtml(fileManagerName())}</button>
        </span>
      </span>
      <span class="insight-num">${formatBytes(g.bytes)}</span>
    </div>`;
}

export function reviewGroupsCardHtml(review) {
  if (!review) return '';
  if (!review.groups.length && !review.kept.length) return '';
  const rows = review.groups.map((g) => reviewGroupRowHtml(g)).join('');
  const kept = review.kept.length
    ? `<details class="review-kept"><summary>${pluralize(review.kept.length, 'group')} you kept</summary>${review.kept.map((g) => reviewGroupRowHtml(g, { kept: true })).join('')}</details>`
    : '';
  return insightCard(
    'Review first, by folder',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${pluralize(review.groups.length, 'group')}</div>
         <div class="insight-meta">${review.count.toLocaleString('en-US')} review-first files, ${formatBytes(review.bytes)}: decide a folder at a time</div>
       </div>
       <div><p class="insight-quiet">Moving a group shows the usual review, then puts the files in the Quarantine: you can put them back, and they free their space when you empty old files after ${quarantineWaits().manualDays} days. Keep hides a group until you show it again.</p></div>
     </div>
     ${rows ? `<div class="suggestion-list">${rows}</div>` : '<p class="insight-quiet">Every group is decided.</p>'}
     ${review.otherGroups ? `<p class="insight-quiet">${pluralize(review.otherGroups, 'smaller group')} not listed.</p>` : ''}
     ${review.notListed ? `<p class="insight-quiet">${review.notListed.toLocaleString('en-US')} files past the file limit were measured but not listed, so they are in no group.</p>` : ''}
     ${kept}`,
    { wide: true }
  );
}

export function updateSuggestionPick() {
  const plan = uiState.suggestions;
  if (!plan?.groups) return;
  const picked = plan.groups.filter((g) => uiState.suggestionPicks[g.id] !== false);
  document.getElementById('suggestion-figure').textContent = formatBytes(picked.reduce((sum, g) => sum + g.bytes, 0));
  document.getElementById('suggestion-meta').textContent = `${pluralize(picked.length, 'folder')} picked, of ${formatBytes(plan.bytes)} the app has left untouched`;
  document.getElementById('suggestion-clean-btn').disabled = picked.length === 0;
}

/* Safe files nobody has used for a while: moved to the Quarantine together, deleted after a wait
   unless their app makes them again. */
export function unusedCardHtml(plan) {
  if (!plan) return '';
  const choices = (plan.dayChoices || [30, 90, 180])
    .map((d) => `<option value="${d}"${d === plan.minDays ? ' selected' : ''}>${d} days</option>`)
    .join('');
  const picker = `<label class="unused-picker">Unused for at least <select id="unused-days" class="filter-select">${choices}</select></label>`;
  if (plan.count === 0) {
    return insightCard('Unused leftovers', `<div class="insight-split"><div><p class="insight-quiet">No file marked safe to remove has gone unused that long${plan.leftOut?.length ? ', outside the folders you keep' : ''}.</p></div><div>${picker}</div></div>${leftOutHtml(plan.leftOut)}`, { wide: true });
  }
  const kinds = plan.kinds
    .slice(0, 4)
    .map((k) => `<div class="insight-row"><span>${escapeHtml(formatArtifactTypeLabelClient(k.artifactType))}</span><span class="insight-num">${pluralize(k.count, 'file')} · ${formatBytes(k.bytes)}</span></div>`)
    .join('');
  return insightCard(
    'Unused leftovers',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${formatBytes(plan.bytes)}</div>
         <div class="insight-meta">${pluralize(plan.count, 'safe file')} unused for ${plan.minDays} days or more</div>
         <button id="unused-clean-btn" class="primary-btn insight-cta" type="button">Clean Up…</button>
       </div>
       <div>${picker}<div class="insight-subtitle">By kind</div>${kinds}</div>
     </div>
     ${leftOutHtml(plan.leftOut)}
     <p class="insight-quiet">They move to the Quarantine and are deleted after ${plan.deleteAfterDays} days. If an app makes one of them again before then, that one is kept. You can put them back until the day they are deleted.</p>`,
    { wide: true }
  );
}
