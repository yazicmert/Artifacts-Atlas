/** Parts of Settings: session records of other apps, Linux homes, waits in the Quarantine, following, the menu bar. */
import { apiRequest } from '/window/api.js';
import { followChanges } from '/window/explorer.js';
import { renderInsightsView } from '/window/insights.js';
import { renderQuarantineVaultView } from '/window/quarantine.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, formatBytes, pluralize, shortPath } from '/window/words.js';

/** The definitions Atlas reads other apps' session records by, and the files it left out. */
export async function loadDefinitionsList() {
  const box = document.getElementById('settings-definitions');
  if (!box) return;
  try {
    const res = await apiRequest('/api/definitions');
    const rows = res.definitions.map((d) => {
      const who = d.source === 'user' ? (res.replaced.includes(d.id) ? 'Yours, replaces the built-in one' : 'Yours') : 'Built in';
      const state = d.checked ? 'checked against real files' : 'not yet checked against real files';
      const folders = d.records.map((r) => r.folder).join(', ');
      return `<div class="kv-item"><span class="kv-key">${escapeHtml(d.name)}</span><span class="kv-val">${escapeHtml(who)} · ${escapeHtml(state)}<br><span class="mono">${escapeHtml(folders)}</span></span></div>`;
    });
    const left = res.rejected.map(
      (r) => `<div class="kv-item"><span class="kv-key">${escapeHtml(r.file)}</span><span class="kv-val">Left out: ${escapeHtml(String(r.reason).replace(/^Definition [^:]+:\s*/, ''))}</span></div>`
    );
    box.innerHTML = rows.concat(left).join('') || '<div class="kv-item"><span class="kv-key">No definitions</span></div>';
  } catch (err) {
    box.innerHTML = `<div class="kv-item"><span class="kv-key">Could not read the definitions: ${escapeHtml(err.message)}</span></div>`;
  }
}

/** Linux homes inside WSL the user added (Windows only). Listed without being read. */
const WSL_ERRORS = {
  NOT_A_WSL_HOME: 'That is not a Linux home in WSL. It looks like \\\\wsl.localhost\\Ubuntu\\home\\you.',
  WSL_HOME_NOT_FOUND: 'That folder could not be found. Check the distribution and user names.',
  TOO_MANY_WSL_HOMES: 'No more homes can be added. Remove one first.',
  NO_SYSTEM_PICKER: 'The folder dialog is not available here. Type the path instead.'
};

export async function loadWslHomes() {
  const box = document.getElementById('settings-wsl-homes');
  if (!box) return;
  try {
    const res = await apiRequest('/api/wsl');
    box.innerHTML = res.homes.length
      ? res.homes
          .map(
            (h) => `<div class="kv-item"><span class="kv-key">${escapeHtml(h.distro || 'WSL')}</span><span class="kv-val settings-wsl-home"><span class="mono">${escapeHtml(h.path)}</span><button class="link-btn" type="button" data-wsl-remove="${h.index}">Remove</button></span></div>`
          )
          .join('')
      : '<div class="kv-item"><span class="kv-key">None added</span></div>';
  } catch (err) {
    box.innerHTML = `<div class="kv-item"><span class="kv-key">Could not list them: ${escapeHtml(err.message)}</span></div>`;
  }
}

export async function addWslHome(body) {
  try {
    const res = await apiRequest('/api/wsl/add', 'POST', body);
    if (res.cancelled) return;
    const input = document.getElementById('settings-wsl-path');
    if (input) input.value = '';
    showToast(res.added ? 'Added. It is read at the next scan.' : 'That home is already in the list.');
    loadWslHomes();
  } catch (err) {
    showToast(WSL_ERRORS[err.message] || `Could not add it: ${err.message}`);
  }
}

// Settings → Cleanup: what the Quarantine holds, what scheduled deletions did, and the review
// groups kept per app, each of which can be forgotten so the group is offered again.
export async function loadCleanupSettings() {
  const box = document.getElementById('settings-cleanup');
  if (!box) return;
  try {
    renderCleanupSettings((await apiRequest('/api/settings/cleanup')).cleanup);
  } catch (err) {
    box.innerHTML = `<p class="inspector-note">Could not read the Quarantine: ${escapeHtml(err.message)}</p>`;
  }
}

/** How long files wait in the Quarantine, as chosen in Settings. */
export function quarantineWaits() {
  return { manualDays: uiState.quarantine?.minAgeDays || 30, scheduledDays: uiState.quarantine?.scheduledDays || 7 };
}

function waitSelect(key, choices, value) {
  return `<select class="filter-select" data-quarantine-wait="${key}">${choices.map((d) => `<option value="${d}"${d === value ? ' selected' : ''}>${d} days</option>`).join('')}</select>`;
}

async function onQuarantineWaitChange(e) {
  const select = e.target.closest('[data-quarantine-wait]');
  if (!select) return;
  select.disabled = true;
  try {
    const res = await apiRequest('/api/settings/quarantine-waits', 'POST', { [select.dataset.quarantineWait]: Number(select.value) });
    uiState.quarantine = res.quarantine;
    renderCleanupSettings(res.cleanup);
    renderQuarantineVaultView();
    if (uiState.activeTab === 'insights') renderInsightsView();
    showToast('Saved.');
  } catch (err) {
    showToast(`Could not save that: ${err.message}`);
    loadCleanupSettings();
  }
}

function renderCleanupSettings(c) {
  const box = document.getElementById('settings-cleanup');
  if (!box || !c) return;
  const q = c.quarantine || {};
  const day = (iso) => {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  };
  const sched = q.scheduled || { count: 0 };
  const done = c.scheduledDeletions;
  const kept = c.kept || [];
  box.innerHTML = `
    <div class="inspector-section">
      <div class="inspector-section-title">Quarantine</div>
      <div class="kv-list">
        <div class="kv-item"><span class="kv-key">Held now</span><span class="kv-val">${q.heldCount ? `${formatBytes(q.heldBytes)} in ${pluralize(q.heldCount, 'file')}` : 'Nothing'}</span></div>
        ${q.heldCount && q.oldestHeldAt ? `<div class="kv-item"><span class="kv-key">Waiting since</span><span class="kv-val">${escapeHtml(day(q.oldestHeldAt))}</span></div>` : ''}
        <div class="kv-item"><span class="kv-key">Due for deletion</span><span class="kv-val">${sched.count ? `${pluralize(sched.count, 'file')}${sched.nextDueAt ? `, first on ${escapeHtml(day(sched.nextDueAt))}` : ''}` : 'Nothing scheduled'}</span></div>
        <div class="kv-item"><span class="kv-key">Freed by emptying</span><span class="kv-val">${q.purgedCount ? `${formatBytes(q.purgedBytes)} in ${pluralize(q.purgedCount, 'file')}` : 'Nothing yet'}</span></div>
      </div>
      <div class="settings-waits">
        <label class="settings-wait"><span>Files you move can be emptied after</span>${waitSelect('manualDays', c.waits.manualChoices, c.waits.manualDays)}</label>
        <label class="settings-wait"><span>Cleanups you confirm are deleted after</span>${waitSelect('scheduledDays', c.waits.scheduledChoices, c.waits.scheduledDays)}</label>
      </div>
      <p class="inspector-note">Files you move stay in the Quarantine until you empty it, from a list you confirm. A cleanup is deleted on its date unless its app makes the files again; one already waiting keeps the date you confirmed. The shortest wait is a week, so an app has time to miss a file.</p>
      <div class="settings-actions">
        <button id="settings-open-quarantine" class="secondary-btn" type="button">Open Quarantine Tab</button>
      </div>
    </div>
    <div class="inspector-section">
      <div class="inspector-section-title">Scheduled deletions</div>
      ${done
        ? `<div class="kv-list">
        <div class="kv-item"><span class="kv-key">Deleted so far</span><span class="kv-val">${formatBytes(done.freedBytes)} in ${pluralize(done.deleted, 'file')}</span></div>
        <div class="kv-item"><span class="kv-key">Made again, kept</span><span class="kv-val">${pluralize(done.neededAgain, 'file')}</span></div>
        <div class="kv-item"><span class="kv-key">Last run</span><span class="kv-val">${escapeHtml(day(done.lastAt))}</span></div>
      </div>`
        : '<p class="inspector-note">None has run yet. The check runs every hour while the app is open.</p>'}
    </div>
    <div class="inspector-section">
      <div class="inspector-section-title">Groups you kept</div>
      <p class="inspector-note">Review groups you chose to keep are not offered again for that app. Forget one to see it in the review again; nothing is moved.</p>
      ${kept.length
        ? kept
            .map(
              (a) => `<div class="settings-kept-app">
          <div class="settings-kept-head"><strong>${escapeHtml(a.name)}</strong><button class="ghost-btn" type="button" data-forget-app="${a.index}">Forget All</button></div>
          <div class="kv-list">${a.groups
            .map((g) => `<div class="kv-item settings-kept-row"><span class="mono settings-kept-path" title="${escapeHtml(g.label)}">${escapeHtml(shortPath(g.label))}</span><button class="ghost-btn" type="button" data-forget-app="${a.index}" data-forget-group="${g.index}">Forget</button></div>`)
            .join('')}</div>
        </div>`
            )
            .join('')
        : '<p class="inspector-note">None kept.</p>'}
    </div>`;
  document.getElementById('settings-open-quarantine').addEventListener('click', () => {
    document.getElementById('settings-modal').classList.add('hidden');
    if (typeof uiState.switchTab === 'function' && !document.getElementById('tab-quarantine-btn')?.closest('.hidden')) uiState.switchTab('quarantine');
    else showToast('Choose an app first; the Quarantine is one of its tabs.');
  });
  // One handler, replaced on each render rather than added again
  box.onclick = onForgetKeptGroup;
  box.onchange = onQuarantineWaitChange;
}

async function onForgetKeptGroup(e) {
  const btn = e.target.closest('[data-forget-app]');
  if (!btn) return;
  const payload = { app: Number(btn.dataset.forgetApp) };
  if (btn.dataset.forgetGroup !== undefined) payload.group = Number(btn.dataset.forgetGroup);
  btn.disabled = true;
  try {
    const res = await apiRequest('/api/settings/kept-groups/forget', 'POST', payload);
    renderCleanupSettings(res.cleanup);
    showToast('Forgotten. The group is offered again at the next review.');
  } catch (err) {
    btn.disabled = false;
    showToast(`Could not forget it: ${err.message}`);
  }
}

/* The summary in the Mac's menu bar or in Windows' notification area. The Mac app keeps the
   setting itself; on Windows the backend does, and ArtifactAtlas.exe follows it. Asked with null
   it answers whether the summary is on; with true or false it changes it. */
export function menuBarBridge() {
  const mac = window.webkit?.messageHandlers?.atlasMenuBar;
  if (mac) return mac;
  if (!uiState.bootstrap?.windowsShell) return null;
  return { postMessage: async (value) => (value === null ? uiState.bootstrap.menuBar === true : value) };
}

/* The backend writes the summary's numbers only while it is on, so it is told each time: also at
   the start, since the item can be dragged out of the menu bar while no window is open. */
export async function syncMenuBar(value = null) {
  const bridge = menuBarBridge();
  if (!bridge) return false;
  const on = (await bridge.postMessage(value)) === true;
  const { liveLeft } = await apiRequest('/api/settings/menu-bar', 'POST', { on });
  if (uiState.bootstrap) Object.assign(uiState.bootstrap, { menuBar: on, liveLeft });
  return on;
}

export const isLive = () => uiState.bootstrap?.mode === 'live';

export async function bindFollowSetting() {
  const box = document.getElementById('settings-follow');
  if (!box) return;
  box.addEventListener('change', async () => {
    try {
      box.checked = await followChanges().set(box.checked);
    } catch (err) {
      box.checked = !box.checked;
      showToast(`Could not change that: ${err.message}`);
    }
  });
  try {
    const { follow } = await apiRequest('/api/follow');
    box.checked = follow.on;
    box.disabled = false;
    const left = follow.changes?.notFollowed || [];
    if (left.length) document.getElementById('settings-follow-note').append(` Not followed, because the system does not report changes there: ${left.map(shortPath).join(', ')}.`);
  } catch {
    // Stays as it is; opening Settings again asks again
  }
}

export const CHECK_EVERY = [[0, 'Only when I press Refresh'], [60, 'Every hour'], [180, 'Every 3 hours'], [360, 'Every 6 hours'], [1440, 'Once a day']];

export async function bindMenuBarSetting() {
  const box = document.getElementById('settings-menu-bar');
  if (!box) return;
  const every = document.getElementById('settings-check-every');
  const live = document.getElementById('settings-live');
  const left = document.getElementById('settings-live-left');
  const showEvery = () => {
    every.value = String(uiState.bootstrap?.checkEveryMinutes || 0);
    // The summary is where it is shown, and what keeps the app running
    every.disabled = !box.checked || !isLive();
    live.checked = uiState.bootstrap?.live === true;
    live.disabled = every.disabled;
    const names = live.checked && !live.disabled ? uiState.bootstrap.liveLeft || [] : [];
    left.textContent = names.length ? `Not watched: ${names.join(', ')}.` : '';
  };
  live.addEventListener('change', async () => {
    try {
      const now = await apiRequest('/api/settings/live', 'POST', { on: live.checked });
      Object.assign(uiState.bootstrap, { live: now.on, liveLeft: now.left });
    } catch (err) {
      showToast(`Could not change that: ${err.message}`);
    }
    showEvery();
  });
  every.addEventListener('change', async () => {
    try {
      uiState.bootstrap.checkEveryMinutes = (await apiRequest('/api/settings/background-check', 'POST', { everyMinutes: Number(every.value) })).everyMinutes;
    } catch (err) {
      showToast(`Could not change that: ${err.message}`);
    }
    showEvery();
  });
  const ask = async (value) => {
    try {
      box.checked = await syncMenuBar(value);
      box.disabled = false;
      showEvery();
    } catch (err) {
      showToast(`Could not change the summary: ${err?.message || err}`);
    }
  };
  box.addEventListener('change', () => ask(box.checked));
  await ask(null);
}
