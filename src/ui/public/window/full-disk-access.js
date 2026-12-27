/** Full Disk Access: its card, and noticing that it was turned on in System Settings without being asked. */
import { apiRequest } from '/window/api.js';
import { openSystemTarget, permissionsShown, renderPermissions } from '/window/permissions.js';
import { answerScanPermission } from '/window/scanning.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, shortPath } from '/window/words.js';

// Full Disk Access on a Mac: a guided panel while it is off (steps, the copy to add, a live
// watch and what the check saw), a quiet confirmation once it is on.
const FDA_CHECK_FOLDERS = {
  user: 'Your privacy folder (~/Library/Application Support/com.apple.TCC)',
  system: 'The system privacy folder (/Library/Application Support/com.apple.TCC)'
};
const FDA_CHECK_RESULTS = {
  listed: 'listed: Full Disk Access is on',
  refused: 'refused by macOS: this copy does not have Full Disk Access',
  missing: 'not on this Mac',
  error: 'could not be read'
};

export function renderFullDiskAccessCard(perm, payload) {
  const card = document.createElement('div');
  card.dataset.permissionId = perm.id;
  const on = perm.status === 'GRANTED';
  if (on) {
    card.className = `permission-card fda-card is-on${uiState.fdaJustGranted ? ' just-granted' : ''}`;
    uiState.fdaJustGranted = false;
    card.innerHTML = `
      <div class="permission-card-head">
        <span class="permission-card-title">${escapeHtml(perm.title)}<span class="permission-tag">Recommended</span></span>
        <span class="fda-pill is-on"><span class="fda-check" aria-hidden="true"></span>On</span>
      </div>
      <p class="permission-card-summary">Scans read other apps' containers and protected Library folders without asking again. Mail, Messages, Safari and Keychains stay excluded.</p>
      <div class="permission-card-actions"><button class="ghost-btn" data-action="open-docs" type="button">Learn More</button></div>`;
  } else {
    card.className = 'permission-card fda-card';
    const copy = payload.appCopyPath;
    const checks = Array.isArray(perm.checks) ? perm.checks : [];
    card.innerHTML = `
      <div class="permission-card-head">
        <span class="permission-card-title">${escapeHtml(perm.title)}<span class="permission-tag">Recommended</span></span>
        <span class="fda-pill"><span class="fda-dot" aria-hidden="true"></span>${perm.status === 'NOT_GRANTED' ? 'Not on for this copy' : 'Not detected yet'}</span>
      </div>
      <p class="permission-card-summary">Lets scans read other apps' containers and protected Library folders without asking again, so no leftovers are missed. Mail, Messages, Safari and Keychains stay excluded.</p>
      <ol class="fda-steps">
        <li>
          <span class="fda-step-num" aria-hidden="true">1</span>
          <div class="fda-step-body">
            <div class="fda-step-title">Open Full Disk Access</div>
            <div class="fda-step-note">System Settings opens on the list of apps that have it.</div>
            <div class="fda-step-actions"><button class="primary-btn" data-action="open-settings" type="button">Open System Settings</button></div>
          </div>
        </li>
        <li>
          <span class="fda-step-num" aria-hidden="true">2</span>
          <div class="fda-step-body">
            <div class="fda-step-title">Add this copy of Artifact Atlas</div>
            <div class="fda-step-note">Click <kbd>+</kbd> under the list and choose ArtifactAtlas in Applications, or drag it into the list from Finder. Then turn its switch on.</div>
            ${copy ? `<div class="fda-copy"><span class="fda-copy-label">This copy</span><span class="mono">${escapeHtml(shortPath(copy))}</span></div>
            <div class="fda-step-actions"><button class="secondary-btn" data-action="reveal-app" type="button">Show in Finder</button></div>` : ''}
          </div>
        </li>
        <li>
          <span class="fda-step-num" aria-hidden="true">3</span>
          <div class="fda-step-body">
            <div class="fda-step-title">Already in the list and switched on?</div>
            <div class="fda-step-note">That entry belongs to another copy or an earlier version, and macOS does not count it for this one. Select it, remove it with <kbd>−</kbd>, then add this copy as in step 2.</div>
          </div>
        </li>
        <li>
          <span class="fda-step-num" aria-hidden="true">4</span>
          <div class="fda-step-body">
            <div class="fda-step-title">Come back here</div>
            <div class="fda-step-note">This window notices the change by itself.${payload.canReopen ? ' If it does not, macOS may need Artifact Atlas to be reopened.' : ''}</div>
            ${payload.canReopen ? '<div class="fda-step-actions"><button class="ghost-btn" data-action="reopen-app" type="button">Reopen Artifact Atlas</button></div>' : ''}
          </div>
        </li>
      </ol>
      <div class="fda-live" role="status"><span class="fda-dot is-live" aria-hidden="true"></span>Watching for Full Disk Access…</div>
      ${checks.length ? `<details class="fda-detail"><summary>What the check saw</summary><ul>${checks
        .map((c) => `<li>${escapeHtml(FDA_CHECK_FOLDERS[c.folder] || c.folder)}: ${escapeHtml(FDA_CHECK_RESULTS[c.result] || c.result)}${c.code ? ` <span class="mono">(${escapeHtml(c.code)})</span>` : ''}</li>`)
        .join('')}</ul><p>The check only lists these folders; it opens no file and never makes macOS ask.</p></details>` : ''}
      <div class="permission-card-actions"><button class="ghost-btn" data-action="open-docs" type="button">Learn More</button></div>`;
  }
  card.querySelectorAll('button[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      if (action === 'open-docs') {
        await openSystemTarget(`docs:${perm.id}`);
      } else if (action === 'open-settings') {
        noteSettingsOpened(perm.id);
        await openSystemTarget(`settings:${perm.id}`);
      } else if (action === 'reveal-app') {
        try {
          await apiRequest('/api/app/reveal', 'POST', {});
        } catch (err) {
          showToast(`Could not show Artifact Atlas in Finder: ${err.message}`);
        }
      } else if (action === 'reopen-app') {
        reopenApp(btn, Boolean(uiState.scanPermissionId));
      }
    });
  });
  return card;
}

// While the permissions are shown or a scan waits on folders, the window looks again
// when it is back in front and every few seconds. Turning Full Disk Access on updates the
// permissions shown and lets a waiting scan try those folders again. Looking is listing one
// folder (probeFullDiskAccess); it never makes macOS ask anything.
const PERMISSION_WATCH_MS = 3000;

function fullDiskAccessStatus(payload) {
  return payload?.permissions?.find((p) => p.id === 'full-disk-access')?.status || null;
}

export function rememberPermissionStatus(payload) {
  uiState.fullDiskAccess = fullDiskAccessStatus(payload);
  uiState.canReopen = Boolean(payload?.canReopen);
}

export function noteSettingsOpened(permissionId) {
  if (permissionId === 'full-disk-access' || permissionId === 'app-data' || permissionId === 'files-and-folders') {
    uiState.settingsOpenedAt = Date.now();
  }
}

function permissionWatchActive() {
  const visible = (id) => !document.getElementById(id)?.classList.contains('hidden');
  return permissionsShown() || (visible('scan-permission-modal') && uiState.scanPermissionMac);
}

async function checkPermissionsAgain({ returned = false } = {}) {
  if (!permissionWatchActive() || uiState.permissionCheckRunning) return;
  uiState.permissionCheckRunning = true;
  try {
    const payload = await apiRequest('/api/permissions');
    const before = uiState.fullDiskAccess;
    rememberPermissionStatus(payload);
    const now = uiState.fullDiskAccess;
    if (now === 'GRANTED' && before && before !== 'GRANTED') {
      uiState.settingsOpenedAt = null;
      uiState.fdaJustGranted = true;
      renderReopenHints();
      if (permissionsShown()) renderPermissions(payload);
      if (uiState.scanPermissionId && uiState.scanPermissionMac) {
        showToast('Full Disk Access is on. Reading those folders again.', 6000);
        answerScanPermission('retry');
      } else {
        showToast('Full Disk Access is on.', 5000);
      }
      return;
    }
    // Back from System Settings and still not on: macOS may apply it only after a reopen
    if (returned && now !== 'GRANTED' && uiState.settingsOpenedAt) renderReopenHints(true);
  } catch {
    // The next look tries again
  } finally {
    uiState.permissionCheckRunning = false;
  }
}

export function renderReopenHints(show = false) {
  for (const id of ['permissions-reopen', 'scan-permission-reopen']) {
    const box = document.getElementById(id);
    if (!box) continue;
    if (!show || !uiState.canReopen) {
      box.classList.add('hidden');
      box.innerHTML = '';
      continue;
    }
    const scanning = id === 'scan-permission-reopen';
    box.innerHTML = `<p><strong>Still not on for this copy.</strong> If ArtifactAtlas is already switched on in the list, that entry is for another copy or an earlier version: remove it with − and add this copy with +. If you have just added it, macOS may apply it only after Artifact Atlas is reopened.${scanning ? ' Reopening stops this scan; start it again afterwards.' : ''}</p><button type="button" class="secondary-btn">Reopen Artifact Atlas</button>`;
    const btn = box.querySelector('button');
    btn.addEventListener('click', () => reopenApp(btn, scanning));
    box.classList.remove('hidden');
  }
}

// The first click asks, the second quits Artifact Atlas and opens it again
async function reopenApp(btn, scanning) {
  if (!btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = scanning ? 'Stop the Scan and Reopen?' : 'Reopen Now?';
    setTimeout(() => {
      if (btn.isConnected && btn.dataset.armed) {
        delete btn.dataset.armed;
        btn.textContent = 'Reopen Artifact Atlas';
      }
    }, 8000);
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Reopening…';
  try {
    await apiRequest('/api/app/reopen', 'POST', {});
  } catch (err) {
    btn.disabled = false;
    delete btn.dataset.armed;
    btn.textContent = 'Reopen Artifact Atlas';
    showToast(`Artifact Atlas could not reopen itself (${err.message}). Quit it and open it again.`, 10000);
  }
}

export function bindPermissionWatch() {
  setInterval(() => {
    if (!document.hidden) checkPermissionsAgain();
  }, PERMISSION_WATCH_MS);
  const back = () => {
    if (!document.hidden) checkPermissionsAgain({ returned: true });
  };
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', back);
}
