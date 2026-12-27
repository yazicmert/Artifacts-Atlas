/** The review before files move to the Quarantine, and what stayed when they did. */
import { apiRequest } from '/window/api.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, formatBytes, originBadge, plain, pluralize, riskBadge } from '/window/words.js';

export async function openCleanupReviewModal(allowHighRiskSingleOverride = false) {
  const artifactIds = Array.from(uiState.selectedArtifactIds);
  if (artifactIds.length === 0) return;
  if (artifactIds.length > 2000) showToast(`Checking ${artifactIds.length.toLocaleString('en-US')} files…`);

  try {
    uiState.allowHighRiskSingleOverride = allowHighRiskSingleOverride;
    const res = await apiRequest('/api/cleanup/review', 'POST', {
      artifactIds,
      allowHighRiskSingleOverride
    });
    const review = res.review;
    uiState.pendingReview = review;

    const modal = document.getElementById('cleanup-review-modal');
    const body = document.getElementById('cleanup-review-modal-body');
    const confirmBtn = document.getElementById('confirm-quarantine-btn');

    confirmBtn.disabled = review.totalEligibleCount === 0;
    confirmBtn.classList.remove('hidden');
    document.getElementById('cancel-cleanup-modal-btn').textContent = 'Cancel';
    document.getElementById('cleanup-modal-title').textContent = 'Move to Quarantine';

    const eligibleHtml = review.eligibleItems
      .map(
        (item) => `
            <div class="evidence-card">
              <div class="evidence-card-header">
                <span>${escapeHtml(item.name)}</span>
                <span>${formatBytes(item.sizeBytes)}</span>
              </div>
              <div class="badge-row">${riskBadge(item.riskCategory)}${originBadge(item.provenanceConfidence)}</div>
              <div class="row-path mono">${escapeHtml(item.canonicalPath)}</div>
              <div class="row-detail">${plain(item.explanation)}</div>
              ${
                item.warnings?.length > 0
                  ? `<div class="row-warning">Note: ${escapeHtml(item.warnings.join(' '))}</div>`
                  : ''
              }
            </div>
          `
      )
      .join('');

    const blockedHtml =
      review.blockedItems.length > 0
        ? `
        <div>
          <div class="field-label">Not moved (${review.totalBlockedCount})</div>
          ${review.blockedItems
            .map(
              (b) => `
              <div class="evidence-card">
                <div class="evidence-card-header">
                  <span>${escapeHtml(b.name)}</span>
                  ${riskBadge(b.riskCategory)}
                </div>
                <div class="row-detail">${plain((b.reasons || []).join(' '))}</div>
                ${
                  b.code === 'HIGH_RISK_CONFIRMATION_REQUIRED' && !review.isBulkRequest
                    ? `<div><button id="override-high-risk-btn" class="secondary-btn" type="button">Move It Anyway</button></div>`
                    : ''
                }
              </div>
            `
            )
            .join('')}
        </div>
      `
        : '';

    body.innerHTML = `
      <div class="review-summary">
        <div class="review-summary-head">
          <span>${pluralize(review.totalEligibleCount, 'file')} will be moved${
            review.totalEligibleCount > review.eligibleItems.length
              ? ` (first ${review.eligibleItems.length} listed)`
              : ''
          }</span>
          <span>${formatBytes(review.totalReclaimableBytes)}</span>
        </div>
        <div class="row-detail">Each file is checked again right before it moves. You can put files back from Quarantine at any time.</div>
      </div>

      ${
        eligibleHtml
          ? `<div>
        <div class="field-label">To be moved</div>
        ${eligibleHtml}
      </div>`
          : ''
      }

      ${blockedHtml}
    `;

    const overrideBtn = document.getElementById('override-high-risk-btn');
    if (overrideBtn) {
      overrideBtn.addEventListener('click', () => {
        openCleanupReviewModal(true);
      });
    }

    modal.classList.remove('hidden');
  } catch (err) {
    showToast(`Could not prepare the review: ${err.message}`);
  }
}

/** Why a file stayed, in words: what the check found, without inode numbers or modes. */
function reasonFileStayed(item) {
  switch (item.code) {
    case 'FILE_CHANGED_SINCE_SCAN':
      return 'Changed after the scan: its app wrote to it, so it may be in use.';
    case 'SESSION_MAY_BE_RUNNING':
      return 'Its session became active again, so it may be in use.';
    default:
      return plain((item.reasons || []).join(' ')) || 'It did not pass the check right before the move.';
  }
}

/**
 * After a move in which some reviewed files changed in the meantime: the dialog stays open
 * and lists those files, which stayed where they were. A new scan sees them as they are now.
 */
export function showFilesLeftSinceReview(movedCount, items, leftCount) {
  const body = document.getElementById('cleanup-review-modal-body');
  const shown = items.slice(0, 300);
  document.getElementById('cleanup-modal-title').textContent = 'Some Files Stayed';
  document.getElementById('confirm-quarantine-btn').classList.add('hidden');
  document.getElementById('cancel-cleanup-modal-btn').textContent = 'Done';
  body.innerHTML = `
    <div class="review-summary">
      <div class="review-summary-head">
        <span>${pluralize(movedCount, 'file')} moved to Quarantine</span>
        <span>${pluralize(leftCount, 'file')} stayed</span>
      </div>
      <div class="row-detail">These files changed between the review and the move, so they were not moved. Scan again to see them as they are now${
        leftCount > shown.length ? `; the first ${shown.length} are listed` : ''
      }.</div>
    </div>
    <div>
      <div class="field-label">Changed since the review</div>
      ${shown
        .map(
          (b) => `
          <div class="evidence-card">
            <div class="evidence-card-header">
              <span>${escapeHtml(b.name || '')}</span>
              ${riskBadge(b.riskCategory)}
            </div>
            ${b.canonicalPath ? `<div class="row-path mono">${escapeHtml(b.canonicalPath)}</div>` : ''}
            <div class="row-detail">${reasonFileStayed(b)}</div>
          </div>`
        )
        .join('')}
    </div>
  `;
  body.scrollTop = 0;
}
