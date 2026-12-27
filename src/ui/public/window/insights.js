/** The Insights view: its cards in order, and what their buttons do. */
import { apiRequest } from '/window/api.js';
import { reviewGroupsCardHtml, spaceCardHtml, suggestionsCardHtml, unusedCardHtml, updateSuggestionPick } from '/window/cleanup-cards.js';
import { openCleanupReviewModal } from '/window/cleanup-review.js';
import { followChanges } from '/window/explorer.js';
import { buildOutputsCardHtml, copiesCardHtml, growthCardHtml, pastLimitCardHtml, worktreesCardHtml } from '/window/insights-cards.js';
import { loadMapLevel } from '/window/map.js';
import { revealById } from '/window/reveal-menu.js';
import { changeExtensionHomes, changePeerApps } from '/window/scan-offers.js';
import { openSuggestedCleanup, openUnusedCleanup } from '/window/scheduled-cleanup.js';
import { selectByDescription } from '/window/selection.js';
import { extensionsCardHtml, sharedCachesCardHtml, sharedProjectsCardHtml } from '/window/shared-cards.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, fileManagerName, isWindows, pluralize, shortPath } from '/window/words.js';

export async function renderInsightsView() {
  const body = document.getElementById('insights-body');
  if (!body || !uiState.activeState?.scan) return;
  const ticket = (uiState.insightsTicket = (uiState.insightsTicket || 0) + 1);
  clearTimeout(uiState.copiesPoll);
  // The cards of the scan before say nothing about this one
  const scanId = uiState.activeState.scan.id;
  if (body.dataset.scan !== String(scanId)) {
    body.innerHTML = '<p class="insight-quiet">Working out the insights…</p>';
    body.dataset.scan = String(scanId);
  }
  const [leftovers, copies, unused, suggestions, shared, reviewGroups, extensions, space, projects] = await Promise.all([
    apiRequest('/api/project-leftovers', 'GET').then((r) => r.leftovers).catch(() => null),
    apiRequest('/api/insights/copies', 'GET').then((r) => r.copies).catch(() => null),
    // A preview: it never replaces a confirmation that is open
    apiRequest('/api/cleanup/unused/prepare', 'POST', { minDays: uiState.unusedDays || 30, preview: true }).then((r) => r.cleanup).catch(() => null),
    apiRequest('/api/cleanup/suggestions', 'POST', { minDays: uiState.suggestionDays || 7 }).then((r) => r.suggestions).catch(() => null),
    apiRequest('/api/insights/shared-caches', 'GET').then((r) => r.shared).catch(() => null),
    apiRequest('/api/review-groups', 'GET').then((r) => r.review).catch(() => null),
    apiRequest('/api/insights/extensions', 'GET').then((r) => r.extensions).catch(() => null),
    apiRequest('/api/insights/space', 'GET').then((r) => r.space).catch(() => null),
    apiRequest('/api/insights/shared-projects', 'GET').then((r) => r.shared).catch(() => null)
  ]);
  // Another period was chosen, or another scan shown, meanwhile
  if (ticket !== uiState.insightsTicket) return;
  uiState.suggestions = suggestions;
  uiState.reviewGroups = reviewGroups;
  const cards = [
    spaceCardHtml(space),
    extensionsCardHtml(extensions),
    sharedProjectsCardHtml(projects),
    suggestionsCardHtml(suggestions),
    reviewGroupsCardHtml(reviewGroups),
    unusedCardHtml(unused),
    growthCardHtml(uiState.activeState.growth),
    pastLimitCardHtml(uiState.activeState.scan),
    copiesCardHtml(copies),
    sharedCachesCardHtml(shared),
    worktreesCardHtml(leftovers),
    buildOutputsCardHtml(leftovers)
  ].filter(Boolean);
  body.innerHTML = cards.join('') || '<p class="insight-quiet">Scan an app to see insights.</p>';
  bindInsightsActions(body);
  followCopies(copies);
}

/* While the search for identical files runs, its own card is kept up to date; the rest of Insights
   stays as it is, with what the user has open there. */
function followCopies(copies) {
  clearTimeout(uiState.copiesPoll);
  if (copies?.status === 'running' && uiState.activeTab === 'insights') uiState.copiesPoll = setTimeout(refreshCopiesCard, 800);
}

async function refreshCopiesCard() {
  const ticket = uiState.insightsTicket;
  const copies = await apiRequest('/api/insights/copies', 'GET').then((r) => r.copies).catch(() => null);
  const card = document.getElementById('copies-card');
  if (ticket !== uiState.insightsTicket || !card) return;
  const holder = document.createElement('div');
  holder.innerHTML = copiesCardHtml(copies);
  const next = holder.firstElementChild;
  if (copies?.status === 'running' && card.querySelector('.progress-line')) {
    // Only the numbers move, so Stop keeps the focus
    for (const part of ['.progress-line', '.insight-meta']) card.querySelector(part).replaceWith(next.querySelector(part));
  } else {
    card.replaceWith(next);
    bindCopiesActions(next);
  }
  followCopies(copies);
}

function bindCopiesActions(box) {
  box.querySelectorAll('[data-select-copies]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        const count = await selectByDescription({ kind: 'copies', groupId: btn.dataset.selectCopies });
        showToast(count > 0 ? `Selected ${pluralize(count, 'copy', 'copies')}. Each is checked in the review before it moves.` : 'Nothing to select: the other copies are protected.');
      } catch (err) {
        showToast(`Could not select files: ${err.message}`);
      }
    })
  );
  box.querySelector('#copies-start-btn')?.addEventListener('click', async () => {
    try {
      await apiRequest('/api/insights/copies/start', 'POST', {});
      await refreshCopiesCard();
    } catch (err) {
      showToast(`Could not start the search: ${err.message}`);
    }
  });
  box.querySelector('#copies-cancel-btn')?.addEventListener('click', async () => {
    try {
      await apiRequest('/api/insights/copies/cancel', 'POST', {});
    } catch {
      // It had ended by itself
    }
    setTimeout(refreshCopiesCard, 200);
  });
}

function bindInsightsActions(box) {
  box.querySelector('[data-changed-files]')?.addEventListener('click', () => followChanges().showFiles());
  box.querySelector('#unused-clean-btn')?.addEventListener('click', openUnusedCleanup);
  box.querySelector('#suggestion-clean-btn')?.addEventListener('click', openSuggestedCleanup);
  box.querySelectorAll('[data-review-move]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        const count = await selectByDescription({ kind: 'review-group', groupId: btn.dataset.reviewMove });
        if (count === 0) {
          showToast('Nothing left to move in this group.');
          return;
        }
        await openCleanupReviewModal(false);
      } catch (err) {
        showToast(`Could not select the group: ${err.message}`);
      }
    })
  );
  box.querySelectorAll('[data-extension-old]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        const count = await selectByDescription({ kind: 'replaced-extensions', extension: btn.dataset.extensionOld });
        if (count === 0) return showToast('Nothing left to move.');
        await openCleanupReviewModal(false);
      } catch (err) {
        showToast(`Could not select the files: ${err.message}`);
      }
    })
  );
  box.querySelectorAll('[data-extension-map]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      uiState.switchTab('graph');
      await loadMapLevel(`bucket:extension:${btn.dataset.extensionMap}`);
    })
  );
  box.querySelectorAll('[data-extension-home]').forEach((btn) =>
    btn.addEventListener('click', () => changeExtensionHomes(btn.dataset.add ? { include: [btn.dataset.extensionHome] } : { leaveOut: [btn.dataset.extensionHome] }))
  );
  box.querySelectorAll('[data-peer-app]').forEach((btn) =>
    btn.addEventListener('click', () => changePeerApps(btn.dataset.add ? { include: [btn.dataset.peerApp] } : { leaveOut: [btn.dataset.peerApp] }))
  );
  // One choice about what to suggest, then the view anew; until then the button takes no second click
  const choose = (selector, route, body) =>
    box.querySelectorAll(selector).forEach((btn) =>
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await apiRequest(route, 'POST', body(btn.dataset));
          renderInsightsView();
        } catch (err) {
          btn.disabled = false;
          showToast(`Could not save that: ${err.message}`);
        }
      })
    );
  choose('[data-review-keep]', '/api/review-groups/keep', (d) => ({ groupId: d.reviewKeep, keep: true }));
  choose('[data-review-unkeep]', '/api/review-groups/keep', (d) => ({ groupId: d.reviewUnkeep, keep: false }));
  choose('[data-suggest-again]', '/api/cleanup/suggest-again', (d) => ({ id: d.suggestAgain }));
  box.querySelector('#shared-measure-btn')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Measuring…';
    try {
      await apiRequest('/api/insights/shared-caches', 'POST', {});
    } catch (err) {
      showToast(`Could not measure: ${err.message}`);
    }
    renderInsightsView();
  });
  box.querySelector('#suggestion-days')?.addEventListener('change', (e) => {
    uiState.suggestionDays = Number(e.target.value);
    renderInsightsView();
  });
  box.querySelectorAll('[data-suggestion]').forEach((input) =>
    input.addEventListener('change', () => {
      uiState.suggestionPicks[input.dataset.suggestion] = input.checked;
      updateSuggestionPick();
    })
  );
  box.querySelector('#unused-days')?.addEventListener('change', (e) => {
    uiState.unusedDays = Number(e.target.value);
    renderInsightsView();
  });
  box.querySelectorAll('[data-reveal]').forEach((btn) => btn.addEventListener('click', () => revealById(btn.dataset.reveal, btn.dataset.label)));
  box.querySelectorAll('[data-select-build]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        const count = await selectByDescription({ kind: 'project-build', targetId: btn.dataset.selectBuild });
        showToast(`Selected ${pluralize(count, 'build output')}. Each is checked in the review before it moves.`);
      } catch (err) {
        showToast(`Could not select files: ${err.message}`);
      }
    })
  );
  // The command is shown as selectable text, and copied when the clipboard allows it
  box.querySelectorAll('[data-command]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const holder = btn.closest('.leftover-row').querySelector('.command-box');
      holder.innerHTML = `<input class="command-text mono" readonly value="${escapeHtml(btn.dataset.command)}" aria-label="Git command" /><span class="insight-quiet">Run it in ${isWindows() ? 'a terminal' : 'Terminal'} when you are sure the worktree is no longer needed.</span>`;
      holder.classList.remove('hidden');
      const input = holder.querySelector('input');
      input.focus();
      input.select();
      try {
        await navigator.clipboard.writeText(btn.dataset.command);
        showToast('Copied.');
      } catch {
        // Selected above, so the usual copy shortcut works
      }
    })
  );
  bindCopiesActions(box);
  const overflow = box.querySelector('#insights-open-overflow');
  if (overflow) {
    overflow.addEventListener('click', async () => {
      uiState.switchTab('graph');
      await loadMapLevel('overflow');
    });
  }
}

export async function exportReport() {
  const btn = document.getElementById('insights-report-btn');
  btn.disabled = true;
  try {
    const res = await apiRequest('/api/report', 'POST', {});
    showToast(`Report saved as a page and a spreadsheet file, and shown in ${fileManagerName()}: ${shortPath(res.htmlPath)}`, 6000);
  } catch (err) {
    showToast(`Could not write the report: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
}
