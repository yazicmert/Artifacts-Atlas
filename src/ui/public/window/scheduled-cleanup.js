/** The window that confirms a cleanup with a deletion date (AGENTS.md rule 2). */
import { apiRequest } from '/window/api.js';
import { clearNodeSelection } from '/window/details.js';
import { showAfterMove } from '/window/explorer.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, formatArtifactTypeLabelClient, formatBytes, formatDate, pluralize, shortPath } from '/window/words.js';

export async function openUnusedCleanup() {
  await openScheduledCleanup(() => apiRequest('/api/cleanup/unused/prepare', 'POST', { minDays: uiState.unusedDays || 30 }));
}

export async function openSuggestedCleanup() {
  const groupIds = (uiState.suggestions?.groups || []).filter((g) => uiState.suggestionPicks[g.id] !== false).map((g) => g.id);
  if (groupIds.length === 0) return;
  await openScheduledCleanup(() => apiRequest('/api/cleanup/suggested/prepare', 'POST', { groupIds, minDays: uiState.suggestionDays || 7 }));
}

async function openScheduledCleanup(prepare) {
  let plan;
  try {
    plan = (await prepare()).cleanup;
  } catch (err) {
    showToast(`Could not list the files: ${err.message}`);
    return;
  }
  if (!plan.token) {
    showToast('Nothing to clean up.');
    return;
  }
  uiState.unusedPlan = plan;
  const suggested = plan.scheduledBy === 'suggested-cleanup';
  const date = formatDate(plan.purgeAt);
  document.getElementById('unused-modal-title').textContent = suggested ? 'Suggested Cleanup' : 'Clean Up Unused Leftovers';
  const what = suggested
    ? `${pluralize(plan.count, 'file')} in ${pluralize(plan.folders.length, 'folder')}, untouched for ${plan.minDays} days`
    : `${pluralize(plan.count, 'safe file')} unused for ${plan.minDays} days`;
  const folders = suggested
    ? `<div class="kv-list">${plan.folders
        .map((f) => `<div class="kv-item"><span class="kv-key mono">${escapeHtml(shortPath(f.folder))}${f.topLevel ? ' · files directly in it' : ''}</span><span class="kv-val">${pluralize(f.count, 'file')} · ${formatBytes(f.bytes)}</span></div>`)
        .join('')}</div>`
    : '';
  const reviewNote =
    suggested && plan.reviewCount
      ? `<p class="inspector-note">${pluralize(plan.reviewCount, 'file')} ${plan.reviewCount === 1 ? 'is' : 'are'} marked review first: the app keeps ${plan.reviewCount === 1 ? 'it' : 'them'} in its own folders but could not prove it can make ${plan.reviewCount === 1 ? 'it' : 'them'} again. If something stops working, put the cleanup back from the Quarantine.</p>`
      : '';
  document.getElementById('unused-modal-body').innerHTML = `
    <div class="purge-total">
      <span class="purge-total-value">${formatBytes(plan.bytes)}</span>
      <span class="purge-total-meta">${what}</span>
    </div>
    ${folders}
    ${reviewNote}
    <div class="unused-steps">
      <div><strong>Now</strong><span>They move to the Quarantine, so their apps no longer see them.</span></div>
      <div><strong>Until ${escapeHtml(date)}</strong><span>You can put any or all of them back. If an app makes one again, that one is kept.</span></div>
      <div><strong>${escapeHtml(date)}</strong><span>The rest are deleted for good, the next time Artifact Atlas is open.</span></div>
    </div>
    <div class="kv-list">${plan.kinds
      .map((k) => `<div class="kv-item"><span class="kv-key">${escapeHtml(formatArtifactTypeLabelClient(k.artifactType))}</span><span class="kv-val">${pluralize(k.count, 'file')} · ${formatBytes(k.bytes)}</span></div>`)
      .join('')}</div>
    <p class="inspector-note" id="unused-progress"></p>`;
  const confirm = document.getElementById('confirm-unused-btn');
  confirm.disabled = false;
  confirm.textContent = `Move ${pluralize(plan.count, 'File')}, Delete on ${date}`;
  document.getElementById('unused-modal').classList.remove('hidden');
}

async function confirmUnusedCleanup() {
  const plan = uiState.unusedPlan;
  if (!plan?.token) return;
  const confirm = document.getElementById('confirm-unused-btn');
  confirm.disabled = true;
  confirm.textContent = 'Moving…';
  const progress = setInterval(async () => {
    try {
      const p = (await apiRequest('/api/cleanup/unused/progress', 'GET')).progress;
      if (p && p.total) document.getElementById('unused-progress').textContent = `Moving ${p.done.toLocaleString('en-US')} of ${p.total.toLocaleString('en-US')}…`;
    } catch {
      // The move itself reports the result
    }
  }, 700);
  try {
    const res = await apiRequest('/api/cleanup/unused', 'POST', { token: plan.token });
    document.getElementById('unused-modal').classList.add('hidden');
    // What was selected may just have moved
    clearNodeSelection();
    showAfterMove(res);
    showToast(scheduledMoveText(res), 7000);
  } catch (err) {
    showToast(`Nothing was moved: ${err.message.replace(/^CLEANUP_CONFIRMATION_EXPIRED: /, '')}`);
    document.getElementById('unused-modal').classList.add('hidden');
  } finally {
    clearInterval(progress);
  }
}

function scheduledMoveText({ movedCount, movedBytes, purgeAt, blockedCount }) {
  if (!movedCount) return 'Nothing was moved: the files changed, are gone or are in use. Scan again to see them as they are now.';
  const stayed = blockedCount ? ` ${pluralize(blockedCount, 'file')} stayed where ${blockedCount === 1 ? 'it was' : 'they were'}.` : '';
  return `Moved ${pluralize(movedCount, 'file')} (${formatBytes(movedBytes)}). They are deleted on ${formatDate(purgeAt)} unless you put them back.${stayed}`;
}

export function bindUnusedEvents() {
  const close = () => document.getElementById('unused-modal').classList.add('hidden');
  document.getElementById('close-unused-modal-btn').addEventListener('click', close);
  document.getElementById('cancel-unused-modal-btn').addEventListener('click', close);
  document.getElementById('confirm-unused-btn').addEventListener('click', confirmUnusedCleanup);
}
