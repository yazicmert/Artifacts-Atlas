/** The Settings window and its tabs. */
import { helpPanelHtml, wireHelpPanel } from '/help.js';
import { apiRequest } from '/window/api.js';
import { loadPermissions, openSystemTarget, placePermissions } from '/window/permissions.js';
import {
  CHECK_EVERY,
  addWslHome,
  bindFollowSetting,
  bindMenuBarSetting,
  isLive,
  loadCleanupSettings,
  loadDefinitionsList,
  loadWslHomes,
  menuBarBridge,
  quarantineWaits
} from '/window/settings-parts.js';
import { syncShellMenu } from '/window/shell-menus.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { noteNewVersion, renderUpdatePill, updateCheckedText } from '/window/updates.js';
import { deviceName, escapeHtml, isWindows } from '/window/words.js';

// Settings is split in a few sections, so each stays short; the last one opened is opened again
const SETTINGS_TABS = [
  { id: 'general', label: 'General' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'cleanup', label: 'Cleanup' },
  { id: 'apps', label: 'Other Apps' },
  { id: 'help', label: 'Help' }
];

function wireSettingsTabs(body) {
  const tabs = [...body.querySelectorAll('[data-settings-tab]')];
  const select = (id, focus) => {
    uiState.settingsTab = id;
    for (const t of tabs) {
      const on = t.dataset.settingsTab === id;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    }
    for (const p of body.querySelectorAll('.settings-panel')) p.hidden = p.id !== `settings-panel-${id}`;
    body.scrollTop = 0;
    if (id === 'permissions') loadPermissions();
  };
  for (const t of tabs) {
    t.addEventListener('click', () => select(t.dataset.settingsTab));
    t.addEventListener('keydown', (e) => {
      const at = tabs.indexOf(t);
      const next = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
      if (next === null) return;
      e.preventDefault();
      select(tabs[(next + tabs.length) % tabs.length].dataset.settingsTab, true);
    });
  }
}

export function openHelp() {
  uiState.settingsTab = 'help';
  openSettingsModal();
}

/** What Settings says about the data shown; it changes with the home folder permission. */
export function showSettingsFacts() {
  const boot = uiState.bootstrap || {};
  const isLive = boot.mode === 'live';
  document.getElementById('reset-demo-sandbox-btn').classList.toggle('hidden', isLive);
  const box = document.getElementById('settings-facts');
  if (!box) return;
  box.innerHTML = `
    <div class="kv-item"><span class="kv-key">Showing</span><span class="kv-val">${isLive ? (isWindows() ? 'Your PC' : 'Your Mac') : 'Sample data'}</span></div>
    <div class="kv-item"><span class="kv-key">Home folder</span><span class="kv-val mono">${escapeHtml(boot.homeDir || '')}</span></div>
    <div class="kv-item"><span class="kv-key">Quarantine folder</span><span class="kv-val mono">${escapeHtml(boot.quarantineVaultLocation || '')}</span></div>`;
}

export function openSettingsModal() {
  const modal = document.getElementById('settings-modal');
  const body = document.getElementById('settings-modal-body');
  const boot = uiState.bootstrap || {};

  const tab = SETTINGS_TABS.some((t) => t.id === uiState.settingsTab) ? uiState.settingsTab : 'general';
  // Out of the way before the sections are written anew
  placePermissions('permissions-modal-body');
  body.innerHTML = `
    <div class="view-mode-tabs settings-tabs" role="tablist" aria-label="Settings sections">
      ${SETTINGS_TABS.map((t) => `<button type="button" class="view-tab${t.id === tab ? ' active' : ''}" role="tab" id="settings-tab-${t.id}" aria-controls="settings-panel-${t.id}" aria-selected="${t.id === tab}" tabindex="${t.id === tab ? 0 : -1}" data-settings-tab="${t.id}">${t.label}</button>`).join('')}
    </div>
    <div class="settings-panel" id="settings-panel-general" role="tabpanel" aria-labelledby="settings-tab-general"${tab === 'general' ? '' : ' hidden'}>
    <div class="kv-list" id="settings-facts"></div>
    <p class="inspector-note">Nothing about you or your files leaves ${deviceName()}. Apps you choose are read, never opened. Removed files go to Quarantine and can be put back. Unused leftovers you cleaned up are deleted after ${quarantineWaits().scheduledDays} days unless their app makes them again; anything else can be emptied after ${quarantineWaits().manualDays} days.</p>
    <div class="inspector-section">
      <div class="inspector-section-title">Updates</div>
      <div class="kv-list">
        <div class="kv-item"><span class="kv-key">This version</span><span class="kv-val" id="settings-current-version">…</span></div>
        <div class="kv-item"><span class="kv-key">Latest version</span><span class="kv-val" id="settings-latest-version">…</span></div>
      </div>
      <div class="settings-update-row">
        <label class="settings-check">
          <input type="checkbox" id="settings-update-check" />
          <span>Check for new versions</span>
        </label>
        <button class="secondary-btn" id="settings-update-now" type="button">Check Now</button>
        <span class="settings-update-when" id="settings-update-when" aria-live="polite"></span>
      </div>
      <p class="inspector-note">The check asks GitHub for the latest release number and sends nothing about you or your files. A new version is downloaded only when you click the update button; it is checked against its published SHA-256 before it replaces this copy. These are the only times the app uses the network.</p>
    </div>
    ${isLive() ? `<div class="inspector-section">
      <div class="inspector-section-title">Following changes</div>
      <label class="settings-check">
        <input type="checkbox" id="settings-follow" disabled />
        <span>Notice new and changed files while the window is open</span>
      </label>
      <p class="inspector-note" id="settings-follow-note">Only in the folders of the app you scanned last, not in your projects. Names and sizes are looked at, no prompt is read for it and nothing is removed. Once things are quiet for two minutes and you are not working in the window, the scan is made again with the permissions it had.</p>
    </div>` : ''}
    ${menuBarBridge() ? `<div class="inspector-section">
      <div class="inspector-section-title">${isWindows() ? 'Notification area' : 'Menu bar'}</div>
      <label class="settings-check">
        <input type="checkbox" id="settings-menu-bar" disabled />
        <span>Show a summary in the ${isWindows() ? 'notification area, next to the clock' : 'menu bar'}</span>
      </label>
      <p class="inspector-note">The size of each app at your last scans, what can be removed, and the next deletion. Only app names and numbers, never a prompt, a project or a path. It deletes nothing, and it scans only when you press Refresh there or choose a time below. While it is on, Artifact Atlas stays ${isWindows() ? 'there after you close its window. Windows may keep new icons behind the arrow; drag it out to keep it in sight.' : 'in the menu bar after you close its window.'}</p>
      <label class="settings-row" for="settings-check-every">
        <span>Look for new files while the window is closed</span>
        <select id="settings-check-every" class="filter-select" disabled>${CHECK_EVERY.map(([minutes, label]) => `<option value="${minutes}">${label}</option>`).join('')}</select>
      </label>
      <p class="inspector-note" id="settings-check-note">Scans the apps in the summary again with the permissions you gave, shows there how many files are new, and removes nothing. ${isWindows() ? 'An app with a Linux (WSL) home is left to the window, because reading it starts Linux.' : 'Without Full Disk Access, an app whose folders macOS would ask about is left to the window.'} It works only while Artifact Atlas is in the ${isWindows() ? 'notification area' : 'menu bar'}; it does not start by itself when you sign in.</p>
      <label class="settings-check">
        <input type="checkbox" id="settings-live" disabled />
        <span>Show which app is at work now</span>
      </label>
      <p class="inspector-note" id="settings-live-note">Watches the own folders of the apps in the summary all the time, also while the window is closed. An app is at work while one of its session records is being written. The summary says so within seconds and counts the files written in those folders. Your projects are not watched, no file is opened and nothing is removed. ${isWindows() ? 'An app with a Linux (WSL) home is not watched.' : 'Without Full Disk Access, an app whose folders macOS would ask about is not watched.'} <span id="settings-live-left" aria-live="polite"></span></p>
    </div>` : ''}
    </div>
    <div class="settings-panel" id="settings-panel-permissions" role="tabpanel" aria-labelledby="settings-tab-permissions"${tab === 'permissions' ? '' : ' hidden'}></div>
    <div class="settings-panel" id="settings-panel-cleanup" role="tabpanel" aria-labelledby="settings-tab-cleanup"${tab === 'cleanup' ? '' : ' hidden'}>
      <div id="settings-cleanup" aria-live="polite"><p class="inspector-note">Loading…</p></div>
    </div>
    <div class="settings-panel" id="settings-panel-apps" role="tabpanel" aria-labelledby="settings-tab-apps"${tab === 'apps' ? '' : ' hidden'}>
    ${isWindows() ? `<div class="inspector-section">
      <div class="inspector-section-title">Linux (WSL)</div>
      <p class="inspector-note">Claude Code and Codex run inside WSL keep their sessions in your Linux home. Add it to read them in scans of this PC, like the ones in your Windows home. Only their own folders there (<span class="mono">.claude</span>, <span class="mono">.codex</span>) are read, and nothing in Linux is run. Windows starts the Linux distribution when it is read, if it is not running.</p>
      <div id="settings-wsl-homes" class="kv-list" aria-live="polite"><div class="kv-item"><span class="kv-key">Loading…</span></div></div>
      <div class="settings-actions settings-wsl-add">
        <input id="settings-wsl-path" class="text-input mono" type="text" spellcheck="false" autocomplete="off" placeholder="\\\\wsl.localhost\\Ubuntu\\home\\you" aria-label="Linux home in WSL" />
        <button id="settings-wsl-add" class="secondary-btn" type="button">Add</button>
        ${boot.systemPicker ? '<button id="settings-wsl-browse" class="secondary-btn" type="button">Browse…</button>' : ''}
      </div>
    </div>` : ''}
    <div class="inspector-section">
      <div class="inspector-section-title">Session records of other apps</div>
      <p class="inspector-note">For an app Atlas has no adapter for, a small definition file says where it keeps its session records and which fields hold what. Add your own to the definitions folder; it is read at the next scan. A definition only reads inside the app's own folders, and what it finds counts as likely, never verified.</p>
      <div id="settings-definitions" class="kv-list" aria-live="polite"><div class="kv-item"><span class="kv-key">Loading…</span></div></div>
      <div class="settings-actions">
        <button id="settings-definitions-open" class="secondary-btn" type="button">Open Definitions Folder</button>
        <button id="settings-definitions-reload" class="secondary-btn" type="button">Read Again</button>
      </div>
    </div>
    </div>
    <div class="settings-panel" id="settings-panel-help" role="tabpanel" aria-labelledby="settings-tab-help"${tab === 'help' ? '' : ' hidden'}>
    ${helpPanelHtml({ windows: isWindows(), device: deviceName(), waits: quarantineWaits(), escapeHtml })}
    </div>
  `;
  showSettingsFacts();
  placePermissions('settings-panel-permissions');
  modal.classList.remove('hidden');
  wireSettingsTabs(body);
  if (tab === 'permissions') loadPermissions();
  loadCleanupSettings();

  if (isWindows()) {
    loadWslHomes();
    document.getElementById('settings-wsl-homes').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-wsl-remove]');
      if (!btn) return;
      try {
        await apiRequest('/api/wsl/remove', 'POST', { index: Number(btn.dataset.wslRemove) });
        loadWslHomes();
      } catch (err) {
        showToast(`Could not remove it: ${err.message}`);
      }
    });
    document.getElementById('settings-wsl-add').addEventListener('click', () => {
      const value = document.getElementById('settings-wsl-path').value.trim();
      if (value) addWslHome({ path: value });
    });
    document.getElementById('settings-wsl-path').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') document.getElementById('settings-wsl-add').click();
    });
    const browse = document.getElementById('settings-wsl-browse');
    if (browse) browse.addEventListener('click', () => addWslHome({ pick: true }));
  }

  loadDefinitionsList();
  document.getElementById('settings-definitions-reload').addEventListener('click', () => loadDefinitionsList());
  document.getElementById('settings-definitions-open').addEventListener('click', async () => {
    try {
      const res = await apiRequest('/api/definitions/reveal', 'POST', {});
      if (!res.shown) showToast(`Definitions folder: ${res.folder}`);
    } catch (err) {
      showToast(`Could not open the definitions folder: ${err.message}`);
    }
  });

  uiState.reportDraft ||= {};
  wireHelpPanel({ root: document.getElementById('settings-panel-help'), draft: uiState.reportDraft, apiRequest, showToast, openTarget: openSystemTarget, windows: isWindows() });

  bindFollowSetting();
  bindMenuBarSetting();
  const checkbox = document.getElementById('settings-update-check');
  const showUpdate = (update) => {
    uiState.update = update;
    checkbox.checked = Boolean(update.enabled);
    document.getElementById('settings-current-version').textContent = update.currentVersion || 'Unknown';
    document.getElementById('settings-latest-version').textContent = !update.enabled
      ? 'Not checked'
      : update.latestVersion
        ? update.updateAvailable
          ? `${update.latestVersion} is available`
          : `${update.latestVersion} (up to date)`
        : 'Could not check';
    const nowBtn = document.getElementById('settings-update-now');
    if (nowBtn) nowBtn.disabled = !update.enabled;
    const when = document.getElementById('settings-update-when');
    if (when) when.textContent = update.enabled ? updateCheckedText(update) : '';
    renderUpdatePill();
    syncShellMenu();
  };
  checkbox.addEventListener('change', async () => {
    try {
      const res = await apiRequest('/api/update', 'POST', { enabled: checkbox.checked, checkNow: true });
      showUpdate(res.update);
    } catch (err) {
      showToast(`Could not change the setting: ${err.message}`);
    }
  });
  document.getElementById('settings-update-now').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Checking…';
    try {
      const res = await apiRequest('/api/update', 'POST', { checkNow: true });
      uiState.updateCheckedAt = Date.now();
      showUpdate(res.update);
      noteNewVersion(res.update);
      if (res.update.enabled && !res.update.updateAvailable && !res.update.error) {
        showToast(`Artifact Atlas ${res.update.currentVersion} is the latest version.`);
      }
    } catch (err) {
      showToast(`Could not check: ${err.message}`);
    } finally {
      btn.textContent = label;
      btn.disabled = !checkbox.checked;
    }
  });
  apiRequest('/api/update')
    .then((res) => showUpdate(res.update))
    .catch(() => {});
}
