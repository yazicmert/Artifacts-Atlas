/** The permissions: asked before a scan of a real application, and the same content in Settings (AGENTS.md rule 7). */
import { loadBootstrap } from '/app.js';
import { apiRequest } from '/window/api.js';
import { resetToEmptyWorkspace } from '/window/choose-app.js';
import { followChanges } from '/window/explorer.js';
import { bindPermissionWatch, noteSettingsOpened, rememberPermissionStatus, renderFullDiskAccessCard, renderReopenHints } from '/window/full-disk-access.js';
import { startPendingScan } from '/window/scanning.js';
import { openSettingsModal, showSettingsFacts } from '/window/settings.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml } from '/window/words.js';

const PERMISSION_STATUS_LABELS = {
  GRANTED: 'Allowed',
  NOT_GRANTED: 'Not allowed',
  ASKED_ON_DEMAND: 'macOS asks when needed',
  COVERED_BY_FULL_DISK_ACCESS: 'Covered by Full Disk Access',
  NOT_APPLICABLE: 'Not needed on this system',
  UNKNOWN: 'Could not be checked'
};

function homeScanGranted(permissions = []) {
  return permissions.some((p) => p.id === 'home-folder-scan' && p.status === 'GRANTED');
}

export async function openSystemTarget(target) {
  try {
    const res = await apiRequest('/api/system/open', 'POST', { target });
    if (!res.opened && res.url && /^https:/.test(res.url)) {
      window.open(res.url, '_blank', 'noopener');
    } else if (!res.opened) {
      showToast('System Settings can only be opened on macOS.');
    }
  } catch (err) {
    showToast(`Could not open: ${err.message}`);
  }
}

/* The permissions are shown in two places, with one and the same content: Settings →
   Permissions shows and changes them; a scan ("pre-scan") asks them in a window of its own
   before anything on the real disk is read, and that window's main button starts the scan. */
export function placePermissions(where) {
  document.getElementById(where).appendChild(document.getElementById('permissions-content'));
}

export const permissionsShown = () => document.getElementById('permissions-content').getClientRects().length > 0;

export function renderPermissions(payload) {
  const granted = homeScanGranted(payload.permissions);
  const isLive = payload.mode === 'live';
  const pending = uiState.pendingScan;
  const where = payload.platform === 'win32' ? 'this PC' : 'this Mac';

  if (pending) document.getElementById('permissions-modal-title').textContent = `Before scanning ${pending.label}`;
  document.getElementById('permissions-intro').textContent = pending
    ? `Choose what this scan may read. Nothing about your files leaves ${where}. You can change these later in Settings, under Permissions.`
    : !payload.canSwitchMode
      ? `The home folder is fixed by the command line to ${payload.liveHomeDir}.`
      : isLive
        ? `Artifact Atlas can read your home folder. Nothing about your files leaves ${where}, and files are only moved to Quarantine after you confirm.`
        : `You are looking at sample data. To see what the apps on ${where} left behind, allow Artifact Atlas to read your home folder.`;

  const list = document.getElementById('permissions-list');
  list.innerHTML = '';
  const sections = [
    { title: 'Access', kinds: ['IN_APP_CONSENT'] },
    { title: 'What a scan counts', kinds: ['SCAN_SCOPE'] },
    { title: 'macOS privacy settings', kinds: ['MACOS_PRIVACY'] }
  ];
  // Before the long Mac part, so it is seen before the scan is started
  const addFollow = () => {
    if (!payload.follow || !(pending || isLive)) return;
    const heading = document.createElement('div');
    heading.className = 'permissions-section-title';
    heading.textContent = 'After a scan';
    list.append(heading, renderFollowCard(payload.follow));
  };
  for (const section of sections) {
    if (section.kinds.includes('MACOS_PRIVACY')) addFollow();
    // Permissions that do not exist on this system are left out
    const perms = payload.permissions.filter(
      (p) => section.kinds.includes(p.kind) && p.status !== 'NOT_APPLICABLE'
    );
    if (perms.length === 0) continue;
    const heading = document.createElement('div');
    heading.className = 'permissions-section-title';
    heading.textContent = section.title;
    list.appendChild(heading);
    for (const perm of perms) {
      list.appendChild(renderPermissionCard(perm, payload));
    }
  }

  const done = document.getElementById('done-permissions-modal-btn');
  if (pending) {
    done.disabled = !granted && payload.canSwitchMode;
    done.title = done.disabled ? 'Allow the home folder scan first' : '';
  }
}

function renderPermissionCard(perm, payload) {
  if (perm.id === 'full-disk-access' && payload.platform === 'darwin') return renderFullDiskAccessCard(perm, payload);
  const label =
    perm.kind === 'SCAN_SCOPE'
      ? perm.status === 'GRANTED' ? 'Included' : 'Left out'
      : PERMISSION_STATUS_LABELS[perm.status] || perm.status;
  const isGranted = perm.status === 'GRANTED' || perm.status === 'COVERED_BY_FULL_DISK_ACCESS';
  const card = document.createElement('div');
  card.className = 'permission-card';
  card.dataset.permissionId = perm.id;

  const actions = [];
  if (perm.id === 'home-folder-scan' && payload.canSwitchMode) {
    actions.push(
      perm.status === 'GRANTED'
        ? '<button class="secondary-btn" data-action="revoke-home" type="button">Stop Scanning</button>'
        : '<button class="primary-btn" data-action="grant-home" type="button">Allow</button>'
    );
  }
  if (perm.kind === 'SCAN_SCOPE') {
    actions.push(
      perm.status === 'GRANTED'
        ? '<button class="secondary-btn" data-action="scope-off" type="button">Leave Out</button>'
        : '<button class="secondary-btn" data-action="scope-on" type="button">Include</button>'
    );
  }
  // A macOS permission Full Disk Access already covers needs nothing more; one macOS only asks
  // about when a scan needs it has no switch of its own, so the way to answer it ahead of time
  // is Full Disk Access.
  const covered = perm.status === 'COVERED_BY_FULL_DISK_ACCESS';
  const onDemandOnly = perm.kind === 'MACOS_PRIVACY' && !perm.settingsUrl && perm.status === 'ASKED_ON_DEMAND';
  let note = '';
  if (payload.platform === 'darwin' && perm.kind === 'MACOS_PRIVACY') {
    if (covered) {
      note = 'Nothing to do here: Full Disk Access already covers this.';
    } else if (onDemandOnly) {
      note = 'macOS has no switch for this in System Settings. It asks when a scan needs it; turning on Full Disk Access answers it ahead of time.';
    }
  }
  if (perm.settingsUrl && payload.platform === 'darwin' && !covered) {
    actions.push('<button class="secondary-btn" data-action="open-settings" type="button">Open System Settings</button>');
  }
  if (onDemandOnly && payload.platform === 'darwin') {
    actions.push('<button class="secondary-btn" data-action="open-fda-settings" type="button">Open Full Disk Access</button>');
  }
  actions.push('<button class="ghost-btn" data-action="open-docs" type="button">Learn More</button>');

  card.innerHTML = `
    <div class="permission-card-head">
      <span class="permission-card-title">${escapeHtml(perm.title)}<span class="permission-tag">${perm.required ? 'Required' : 'Optional'}</span></span>
      <span class="permission-status ${isGranted ? 'is-granted' : ''}">${escapeHtml(label)}</span>
    </div>
    <p class="permission-card-summary">${escapeHtml(perm.summary)}</p>
    ${note ? `<p class="permission-card-note${covered ? ' is-covered' : ''}">${escapeHtml(note)}</p>` : ''}
    <div class="permission-card-actions">${actions.join('')}</div>
  `;

  card.querySelectorAll('button[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      if (action === 'open-docs') {
        await openSystemTarget(`docs:${perm.id}`);
      } else if (action === 'open-settings') {
        noteSettingsOpened(perm.id);
        await openSystemTarget(`settings:${perm.id}`);
      } else if (action === 'open-fda-settings') {
        noteSettingsOpened('full-disk-access');
        await openSystemTarget('settings:full-disk-access');
      } else if (action === 'grant-home' || action === 'revoke-home') {
        await setHomeScanConsent(action === 'grant-home');
      } else if (action === 'scope-on' || action === 'scope-off') {
        await setScanScope(perm.id, action === 'scope-on');
      }
    });
  });
  return card;
}

/** Whether to follow what changes after a scan: asked once with the permissions, off until chosen. */
function renderFollowCard({ on }) {
  const card = document.createElement('div');
  card.className = 'permission-card';
  card.dataset.permissionId = 'follow-changes';
  card.innerHTML = `
    <div class="permission-card-head">
      <span class="permission-card-title">Follow Changes<span class="permission-tag">Optional</span></span>
      <span class="permission-status ${on ? 'is-granted' : ''}">${on ? 'On' : 'Off'}</span>
    </div>
    <p class="permission-card-summary">While the window is open, Atlas notices new and changed files in the scanned app's own folders and brings the scan up to date once things are quiet. It looks at names and sizes only, reads no prompt for it and removes nothing.</p>
    <p class="permission-card-note">${on ? 'You can turn this off' : 'Leave it off if you like; you can turn it on'} at any time under Settings → General.</p>
    <div class="permission-card-actions"><button class="secondary-btn" type="button">${on ? 'Turn Off' : 'Turn On'}</button></div>`;
  card.querySelector('button').addEventListener('click', async () => {
    try {
      const now = await followChanges().set(!on);
      const next = renderFollowCard({ on: now });
      card.replaceWith(next);
      next.querySelector('button').focus();
      const box = document.getElementById('settings-follow');
      if (box) box.checked = now;
    } catch (err) {
      showToast(`Could not change that: ${err.message}`);
    }
  });
  return card;
}

export async function loadPermissions() {
  try {
    const payload = await apiRequest('/api/permissions');
    rememberPermissionStatus(payload);
    renderPermissions(payload);
    renderReopenHints(Boolean(uiState.settingsOpenedAt) && uiState.fullDiskAccess !== 'GRANTED');
    return true;
  } catch (err) {
    showToast(`Could not load permissions: ${err.message}`);
    return false;
  }
}

/** The questions a scan asks before it starts (uiState.pendingScan). */
export async function askBeforeScan() {
  placePermissions('permissions-modal-body');
  if (await loadPermissions()) document.getElementById('permissions-modal').classList.remove('hidden');
}

/** Settings → Permissions. */
export function openPermissions() {
  uiState.pendingScan = null;
  uiState.settingsTab = 'permissions';
  openSettingsModal();
}

export function closePermissionsModal() {
  uiState.pendingScan = null;
  document.getElementById('permissions-modal').classList.add('hidden');
}

async function setHomeScanConsent(granted) {
  try {
    const payload = await apiRequest('/api/permissions/home-folder-scan', 'POST', { granted });
    // The data scope changed: reload the app list. A scan that is waiting for an answer stays
    // waiting; it starts from the Scan button.
    const pending = uiState.pendingScan;
    const sampleFolder = uiState.bootstrap?.defaultWorkspacePath || '';
    resetToEmptyWorkspace();
    await loadBootstrap();
    uiState.pendingScan = pending;
    if (pending) {
      uiState.pendingBundlePath = pending.bundlePath;
      // The sample project folder belongs to the sample data, not to a real scan
      if (sampleFolder && pending.workspacePath === sampleFolder) pending.workspacePath = '';
    }
    renderPermissions(payload);
    showSettingsFacts();
    if (!pending) {
      showToast(granted ? 'Ready. Choose an app to see what it left behind.' : 'Back to sample data.');
    }
  } catch (err) {
    showToast(`Could not change permission: ${err.message}`);
  }
}

async function setScanScope(id, granted) {
  try {
    const payload = await apiRequest('/api/permissions/scan-scope', 'POST', { id, granted });
    if (uiState.bootstrap) uiState.bootstrap.scanScope = payload.scanScope;
    renderPermissions(payload);
    if (!uiState.pendingScan && uiState.activeState && !uiState.activeState.isDemoEnvironment) {
      showToast('Saved. Scan again to see the change.');
    }
  } catch (err) {
    showToast(`Could not change permission: ${err.message}`);
  }
}

export function bindPermissionsEvents() {
  const close = closePermissionsModal;
  bindPermissionWatch();
  document.getElementById('close-permissions-modal-btn').addEventListener('click', close);
  document.getElementById('done-permissions-modal-btn').addEventListener('click', startPendingScan);
  document.getElementById('permissions-recheck-btn').addEventListener('click', loadPermissions);
  document.getElementById('permissions-overview-btn').addEventListener('click', () =>
    openSystemTarget('docs:overview')
  );
}
