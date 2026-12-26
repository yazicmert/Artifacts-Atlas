/** The Quarantine view: what waits there, putting files back, and emptying old ones (AGENTS.md rule 2). */
import { apiRequest } from '/window/api.js';
import { showAfterMove } from '/window/explorer.js';
import { loadSessionLabels } from '/window/search.js';
import { quarantineWaits } from '/window/settings-parts.js';
import { syncShellMenu } from '/window/shell-menus.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, formatBytes, formatDate, pluralize, shortPath } from '/window/words.js';

// Which prompt a quarantined file came from, by the session names the map uses
function quarantineOriginHtml(entry) {
  const ids = entry.sessionIds || [];
  if (ids.length === 0) return '';
  if (!uiState.sessionLabels) {
    loadSessionLabels().then(() => renderQuarantineVaultView());
    return '';
  }
  const names = ids.map((id) => uiState.sessionLabels.get(id)).filter(Boolean);
  if (names.length === 0) return '';
  return `<div class="quarantine-row-origin">From ${names.length === 1 ? 'the session' : 'the sessions'} <strong>${names.map(escapeHtml).join('</strong>, <strong>')}</strong></div>`;
}

export function renderQuarantineVaultView() {
  const listEl = document.getElementById('quarantine-entries-list');
  if (!listEl) return;
  const view = uiState.quarantine;

  if (!view || (view.batches.length === 0 && view.entries.length === 0)) {
    renderQuarantineSummary();
    listEl.innerHTML = `<div class="empty-note">Nothing in Quarantine. Select files on the map and choose Move to Quarantine.</div>`;
    return;
  }

  listEl.innerHTML = '';
  renderQuarantineSummary();

  // Each scheduled cleanup still waiting is one row: its count, size, date and Put All Back
  for (const batch of view.batches) {
    const due = Date.parse(batch.dueAt || '');
    const daysLeft = Number.isFinite(due) ? Math.max(0, Math.ceil((due - Date.now()) / 86400000)) : null;
    const kept = batch.keptCount || 0;
    const row = document.createElement('div');
    row.className = 'quarantine-row-card quarantine-batch';
    row.innerHTML = `
      <div class="quarantine-row-main">
        <div class="quarantine-row-title">
          <strong>${batch.scheduledBy === 'suggested-cleanup' ? 'Suggested cleanup' : 'Unused leftovers'}</strong>
          <span>${pluralize(batch.count, 'file')} · ${formatBytes(batch.bytes)}</span>
          <span class="metric-label">Removed ${escapeHtml(formatDate(batch.quarantinedAt))}</span>
        </div>
        <div class="quarantine-batch-when">${
          batch.waitingCount
            ? `${daysLeft === 0 ? 'Deleted today' : `Deleted in ${pluralize(daysLeft, 'day')}`}, on ${escapeHtml(formatDate(new Date(due).toISOString()))}, unless you put ${batch.waitingCount === 1 ? 'it' : 'them'} back.`
            : 'Nothing left to delete on a schedule.'
        }${kept ? ` ${pluralize(kept, 'file')} ${kept === 1 ? 'was' : 'were'} made again by ${kept === 1 ? 'its app and stays' : 'their apps and stay'} here, not deleted.` : ''}</div>
      </div>
      <button class="secondary-btn restore-batch-btn" data-batch-id="${escapeHtml(batch.batchId)}" type="button">Put All Back</button>`;
    listEl.appendChild(row);
  }
  const single = view.entries;

  // The rest one by one; a very long list shows its newest part
  const SHOWN = 300;
  single.slice(0, SHOWN).forEach((entry) => {
    const isHeld = entry.status === 'QUARANTINED';
    const isPurged = entry.status === 'PURGED';
    const row = document.createElement('div');
    row.className = `quarantine-row-card${isPurged ? ' is-purged' : ''}`;
    row.title = `SHA-256 ${entry.sha256 || 'not recorded'}`;
    row.innerHTML = `
      <div class="quarantine-row-main">
        <div class="quarantine-row-title">
          <strong>${escapeHtml(entry.artifactName)}</strong>
          <span>${formatBytes(entry.sizeBytes)}</span>
          <span class="metric-label">${
            isHeld
              ? `Removed ${escapeHtml(formatDate(entry.quarantinedAt))}`
              : isPurged
                ? `Emptied for good ${escapeHtml(formatDate(entry.purgedAt))}`
                : `Restored ${escapeHtml(formatDate(entry.restoredAt))}`
          }</span>
        </div>
        <div class="quarantine-row-path mono">${escapeHtml(entry.originalPath)}</div>
        ${quarantineOriginHtml(entry)}
      </div>
      ${
        isHeld
          ? `<button class="secondary-btn restore-entry-btn" data-entry-id="${escapeHtml(entry.id)}" type="button">Put Back</button>`
          : ''
      }
    `;
    listEl.appendChild(row);
  });

  if (view.moreEntries > 0) {
    const more = document.createElement('div');
    more.className = 'empty-note';
    more.textContent = `And ${pluralize(view.moreEntries, 'older entry', 'older entries')}.`;
    listEl.appendChild(more);
  }

  listEl.querySelectorAll('.restore-batch-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await apiRequest('/api/quarantine/restore-batch', 'POST', { batchId: btn.dataset.batchId });
        showAfterMove(res);
        showToast(`Put back ${pluralize(res.restored, 'file')}.${res.kept ? ` ${pluralize(res.kept, 'file')} stayed: something is at ${res.kept === 1 ? 'its' : 'their'} place again, or a database it belongs to has changed.` : ''}`);
      } catch (err) {
        showToast(`Could not put them back: ${err.message}`);
        btn.disabled = false;
      }
    });
  });

  listEl.querySelectorAll('.restore-entry-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const entryId = btn.dataset.entryId;
      const strategy = document.getElementById('restore-conflict-strategy').value;
      try {
        const res = await apiRequest('/api/cleanup/restore', 'POST', {
          entryId,
          conflictStrategy: strategy
        });
        showAfterMove(res);
        showToast(
          res.displacedEntry
            ? 'Put back. The file that was there is now in Quarantine.'
            : 'Put back.'
        );
      } catch (err) {
        const why = String(err.message || '');
        showToast(
          why.startsWith('RESTORE_CONFLICT_EXISTS')
            ? "Not put back: there is a file at its place again. Choose “Keep both” or “Replace it” above to put it back anyway."
            : `Could not put it back: ${why.replace(/^[A-Z_]+: /, '')}`
        );
      }
    });
  });
}

/* What the Quarantine holds now, and what emptying it has freed so far. */
function renderQuarantineSummary() {
  const box = document.getElementById('quarantine-summary');
  if (!box) return;
  const v = uiState.quarantine || { heldCount: 0, heldBytes: 0, purgedCount: 0, purgedBytes: 0 };
  const waitEl = document.getElementById('quarantine-wait-days');
  if (waitEl) waitEl.textContent = quarantineWaits().manualDays;
  const item = (value, text) => `<span><strong>${value}</strong> ${escapeHtml(text)}</span>`;
  box.innerHTML = [
    v.heldCount ? item(formatBytes(v.heldBytes), `still on this disk, in ${pluralize(v.heldCount, 'file')}`) : '',
    v.readyCount
      ? item(formatBytes(v.readyBytes), `can be emptied now (${pluralize(v.readyCount, 'file')})`)
      : v.nextReadyAt
        ? `<span>The next file can be emptied on ${escapeHtml(formatDate(v.nextReadyAt))}</span>`
        : '',
    v.scheduledCount ? item(formatBytes(v.scheduledBytes), `will be deleted by your cleanups${v.nextDueAt ? `, next on ${formatDate(v.nextDueAt)}` : ''}`) : '',
    v.purgedCount ? item(formatBytes(v.purgedBytes), 'freed so far') : ''
  ].join('');
}

/* Emptying the Quarantine: the server lists what has waited long enough and binds the
   confirmation to exactly that list. */
async function openPurgeModal() {
  const modal = document.getElementById('purge-modal');
  const body = document.getElementById('purge-modal-body');
  const confirmBtn = document.getElementById('confirm-purge-btn');
  let purge;
  try {
    purge = (await apiRequest('/api/quarantine/purge/prepare', 'POST', {})).purge;
  } catch (err) {
    showToast(`Could not list old files: ${err.message}`);
    return;
  }
  uiState.pendingPurge = purge;
  const heldCount = uiState.quarantine?.heldCount || 0;
  if (purge.count === 0) {
    const oldest = Date.parse(uiState.quarantine?.oldestHeldAt || '');
    const ready = Number.isFinite(oldest) ? new Date(oldest + purge.minAgeDays * 86400000) : null;
    body.innerHTML = `<div class="purge-empty">
      <div class="purge-empty-title">Nothing has waited ${purge.minAgeDays} days yet</div>
      <p class="inspector-note">${heldCount > 0 && ready ? `The oldest file can be emptied from ${escapeHtml(formatDate(ready.toISOString()))}. Until then everything here can be put back.` : 'Files moved to Quarantine wait here first, so you can put them back.'}</p>
    </div>`;
    confirmBtn.classList.add('hidden');
  } else {
    body.innerHTML = `
      <div class="purge-total">
        <span class="purge-total-value">${formatBytes(purge.totalBytes)}</span>
        <span class="purge-total-meta">${pluralize(purge.count, 'file')} that ${purge.count === 1 ? 'has' : 'have'} waited at least ${purge.minAgeDays} days</span>
      </div>
      <p class="purge-warning">These files are deleted for good and cannot be put back. Files that waited less than ${purge.minAgeDays} days stay in Quarantine.</p>
      <div class="purge-list">
        ${purge.entries
          .map(
            (e) => `<div class="purge-row">
              <div class="purge-row-main"><strong>${escapeHtml(e.artifactName)}</strong><span class="mono purge-row-path">${escapeHtml(shortPath(e.originalPath))}</span></div>
              <div class="purge-row-meta">${formatBytes(e.sizeBytes)}<span>Removed ${escapeHtml(formatDate(e.quarantinedAt))}</span></div>
            </div>`
          )
          .join('')}
      </div>
      ${purge.count > purge.entries.length ? `<p class="inspector-note">The ${purge.entries.length} largest are listed; all ${purge.count.toLocaleString('en-US')} are deleted.</p>` : ''}`;
    confirmBtn.classList.remove('hidden');
    confirmBtn.textContent = `Delete ${pluralize(purge.count, 'File')} Permanently`;
  }
  modal.classList.remove('hidden');
}

function closePurgeModal() {
  document.getElementById('purge-modal').classList.add('hidden');
  uiState.pendingPurge = null;
}

async function confirmPurge() {
  const purge = uiState.pendingPurge;
  if (!purge || !purge.token) return;
  const btn = document.getElementById('confirm-purge-btn');
  btn.disabled = true;
  try {
    const res = await apiRequest('/api/quarantine/purge', 'POST', { token: purge.token });
    uiState.quarantine = res.quarantine || null;
    closePurgeModal();
    renderQuarantineVaultView();
    updateQuarantineCountPill();
    showToast(
      `Freed ${formatBytes(res.freedBytes)}: ${pluralize(res.purgedCount, 'file')} deleted for good.${
        res.skippedCount > 0 ? ` ${pluralize(res.skippedCount, 'file')} changed since the list was shown and ${res.skippedCount === 1 ? 'was' : 'were'} kept.` : ''
      }`
    );
  } catch (err) {
    showToast(`Nothing was deleted: ${err.message.replace(/^PURGE_CONFIRMATION_EXPIRED: /, '')}`);
    closePurgeModal();
  } finally {
    btn.disabled = false;
  }
}

export function bindPurgeEvents() {
  document.getElementById('purge-open-btn').addEventListener('click', openPurgeModal);
  document.getElementById('close-purge-modal-btn').addEventListener('click', closePurgeModal);
  document.getElementById('cancel-purge-modal-btn').addEventListener('click', closePurgeModal);
  document.getElementById('confirm-purge-btn').addEventListener('click', confirmPurge);
}

export function updateQuarantineCountPill() {
  // Called after everything that changes the Quarantine
  syncShellMenu();
  const activeCount = uiState.quarantine?.heldCount || 0;
  document.getElementById('quarantine-count-pill').textContent = Number(activeCount).toLocaleString('en-US');
}
