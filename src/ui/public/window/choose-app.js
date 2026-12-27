/** The first view: the list of applications, what is dropped on the window, and the Choose App window. */
import { apiRequest } from '/window/api.js';
import { fillAppIcon } from '/window/marks.js';
import { requestScan } from '/window/scanning.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { baseName, escapeHtml, pluralize, shortPath } from '/window/words.js';

export function resetToEmptyWorkspace() {
  uiState.activeState = null;
  uiState.selectedNodeId = null;
  uiState.selectedArtifactIds.clear();
  uiState.activeTrace = null;
  document.getElementById('explorer-view').classList.add('hidden');
  document.getElementById('scanning-view').classList.add('hidden');
  document.getElementById('empty-workspace-view').classList.remove('hidden');
  document.getElementById('back-to-dropzone-btn').classList.add('hidden');
}

// What a row says about where the app is: the sample, its install path, or the data folder
// that was found for a known app that is not installed
function bundleMeta(b) {
  if (b.isDemoFixture) return 'Sample';
  if (b.aiExtensions?.length) {
    const more = b.aiExtensions.length - 3;
    return `${b.dataOnly ? 'Data only. ' : ''}AI extensions: ${b.aiExtensions.slice(0, 3).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  }
  if (b.dataOnly) return `Data only: ${shortPath(b.evidencePath)}`;
  return b.bundlePath;
}

// The start screen keeps rows quiet: the name, and a tag only where it says something
function dockTag(b) {
  if (b.isDemoFixture) return '<span class="bundle-pill-meta">Sample</span>';
  if (b.aiExtensions?.length && b.profileId !== 'cursor') return `<span class="bundle-pill-tag">${pluralize(b.aiExtensions.length, 'AI extension')}</span>`;
  if (b.readsPrompts) return '<span class="bundle-pill-tag">Sessions and prompts</span>';
  return '';
}

/**
 * The line below the start screen's list: command-line tools and apps that are gone have
 * nothing to list there, but what they left can be scanned from Choose App.
 */
function dataOnlyLine(bundles) {
  const names = bundles.filter((b) => b.dataOnly && b.isKnownAIApp).map((b) => b.name);
  if (!names.length) return null;
  const more = names.length - 3;
  const said = more > 0 ? `${names.slice(0, 3).join(', ')} and ${more} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `Also found: data of ${said}.`;
}

// A known app that left data but is not installed: its logo when it has one (there is no
// bundle to read an icon from), else a folder.
function dataOnlyApp(b) {
  return { name: b.name, bundleId: b.bundleId, dataOnly: true };
}

export function renderDraggableBundles(bundles) {
  const dockList = document.getElementById('draggable-bundles-list');
  const modalList = document.getElementById('modal-bundles-list');
  dockList.innerHTML = '';
  modalList.innerHTML = '';

  // With real applications the dock shows installed AI apps first and stays short; known
  // apps that are not installed but left data follow under their own caption. The full
  // list remains available in the picker.
  // The start screen lists only AI apps installed on this computer. Known apps that are not
  // installed but left data stay in the Choose App list, marked as such.
  const realScan = bundles.some((b) => !b.isDemoFixture);
  const dockBundles = realScan ? bundles.filter((b) => b.isKnownAIApp && !b.dataOnly).slice(0, 12) : bundles;
  if (bundles.length > 0 && dockBundles.length === 0) {
    dockList.innerHTML =
      '<div class="empty-note">No known AI apps are installed. Drop any app here, or use Choose App.</div>';
  }
  const also = document.getElementById('bundle-dock-also');
  const line = dataOnlyLine(bundles);
  also.classList.toggle('hidden', !line);
  also.querySelector('span').textContent = line || '';

  bundles.forEach((b) => {
    // Dock draggable pill
    const pill = document.createElement('div');
    pill.className = 'bundle-pill';
    pill.draggable = true;
    pill.setAttribute('role', 'listitem');
    pill.dataset.bundlePath = b.bundlePath;
    pill.innerHTML = `
      <span class="app-icon" aria-hidden="true"></span>
      <span class="bundle-pill-name">${escapeHtml(b.name)}</span>
      ${dockTag(b)}
    `;
    fillAppIcon(pill.querySelector('.app-icon'), b.dataOnly ? dataOnlyApp(b) : b);

    pill.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', b.bundlePath);
      e.dataTransfer.setData('application/x-artifact-atlas-bundle', b.bundlePath);
    });

    pill.addEventListener('click', () => {
      handleDroppedOrSelectedBundle(b.bundlePath);
    });

    if (dockBundles.includes(b)) {
      dockList.appendChild(pill);
    }

    // Modal picker item
    const item = document.createElement('div');
    item.className = 'modal-bundle-item';
    item.dataset.bundlePath = b.bundlePath;
    item.innerHTML = `
      <span class="app-icon" aria-hidden="true"></span>
      <span class="bundle-pill-name">${escapeHtml(b.name)}</span>
      <span class="bundle-pill-meta">${escapeHtml(bundleMeta(b))}</span>
    `;
    fillAppIcon(item.querySelector('.app-icon'), b.dataOnly ? dataOnlyApp(b) : b);
    item.addEventListener('click', async () => {
      document.getElementById('custom-bundle-path-input').value = b.bundlePath;
      await previewIdentifiedBundleInModal(b.bundlePath);
    });
    modalList.appendChild(item);
  });
}

export function bindDropzoneEvents() {
  const dropzone = document.getElementById('app-dropzone');

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('drag-over');
  });

  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');

    let droppedPath =
      e.dataTransfer.getData('application/x-artifact-atlas-bundle') ||
      e.dataTransfer.getData('text/plain');

    if (!droppedPath && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const f = e.dataTransfer.files[0];
      droppedPath = f.path || f.name;
    }

    if (droppedPath && !/[\\/]/.test(droppedPath)) {
      // A browser only reveals the file name. Match it against the listed applications by
      // name, with or without .app, .lnk or .exe ("Cursor.exe" finds the Cursor shortcut).
      const bare = (n) => String(n || '').trim().toLowerCase().replace(/\.(app|lnk|exe)$/, '');
      const wanted = bare(droppedPath);
      const listed = uiState.bootstrap?.availableBundles || [];
      const match =
        listed.find((b) => baseName(b.bundlePath).toLowerCase() === droppedPath.trim().toLowerCase()) ||
        listed.find((b) => !b.dataOnly && (bare(baseName(b.bundlePath)) === wanted || bare(b.name) === wanted));
      droppedPath = match ? match.bundlePath : '';
      if (!match) {
        showToast('Could not tell where that app is. Use Choose App instead.');
      }
    }

    if (droppedPath) {
      await handleDroppedOrSelectedBundle(droppedPath.trim());
    }
  });

  document.getElementById('choose-app-btn').addEventListener('click', () => {
    openAppPickerModal();
  });

  document.getElementById('choose-workspace-btn').addEventListener('click', () => {
    openAppPickerModal(true);
  });

  document.getElementById('bundle-dock-also-btn').addEventListener('click', () => openAppPickerModal());

  // Windows: the system's own dialogs, which give the full path a browser window cannot
  const browse = async (kind, inputId) => {
    try {
      const res = await apiRequest('/api/system/pick', 'POST', { kind });
      if (!res.path) return;
      document.getElementById(inputId).value = res.path;
      if (kind === 'app') await previewIdentifiedBundleInModal(res.path);
      else uiState.pendingWorkspacePath = res.path;
    } catch (err) {
      showToast(`Could not open the dialog: ${err.message}`);
    }
  };
  document.getElementById('browse-app-btn').addEventListener('click', () => browse('app', 'custom-bundle-path-input'));
  document.getElementById('browse-workspace-btn').addEventListener('click', () => browse('folder', 'custom-workspace-path-input'));
}

export async function handleDroppedOrSelectedBundle(bundlePath) {
  try {
    uiState.pendingBundlePath = bundlePath;
    await requestScan({ bundlePath, workspacePath: uiState.pendingWorkspacePath });
  } catch (err) {
    showToast(`Could not read this app: ${err.message}`);
  }
}

export async function openAppPickerModal(focusWorkspace = false) {
  const modal = document.getElementById('app-picker-modal');
  modal.classList.remove('hidden');

  const bundleInput = document.getElementById('custom-bundle-path-input');
  const wsInput = document.getElementById('custom-workspace-path-input');
  wsInput.value = uiState.pendingWorkspacePath || '';

  if (!bundleInput.value && uiState.bootstrap?.availableBundles?.length > 0) {
    bundleInput.value = uiState.bootstrap.availableBundles[0].bundlePath;
    await previewIdentifiedBundleInModal(bundleInput.value);
  }

  if (focusWorkspace) {
    wsInput.focus();
  } else {
    bundleInput.focus();
  }
}

/* How the sessions of an app are read, before it is scanned (/api/app/identify). */
const SESSION_RECORD_LABELS = {
  traced: 'Traced to each tool call',
  recognised: 'Read from its own records',
  counted: 'Counted, never opened',
  searched: 'Listed if its records are recognised'
};
let previewRequest = 0;

export async function previewIdentifiedBundleInModal(bundlePath) {
  const previewEl = document.getElementById('identified-app-preview');
  const request = ++previewRequest;
  try {
    const res = await apiRequest('/api/app/identify', 'POST', { bundlePath });
    // Another app was picked meanwhile
    if (request !== previewRequest) return;
    const app = res.application;
    uiState.pendingBundlePath = app.bundlePath;
    previewEl.classList.remove('hidden');
    const folderCount = app.knownDataDirectories.filter((d) => d.matchedBy || d.role).length;
    previewEl.innerHTML = `
      <strong>${escapeHtml(app.name)}${app.version && app.version !== 'Unknown' ? ` ${escapeHtml(app.version)}` : ''}</strong>
      <div class="kv-list">
        <div class="kv-item"><span class="kv-key">Identifier</span><span class="kv-val mono">${escapeHtml(app.bundleId || 'None')}</span></div>
        <div class="kv-item"><span class="kv-key">Data folders to check</span><span class="kv-val">${folderCount}</span></div>
        <div class="kv-item"><span class="kv-key">Sessions</span><span class="kv-val">${SESSION_RECORD_LABELS[res.sessionRecords] || SESSION_RECORD_LABELS.searched}</span></div>
      </div>
    `;
  } catch (err) {
    if (request !== previewRequest) return;
    previewEl.classList.remove('hidden');
    previewEl.innerHTML = `<div>${escapeHtml(err.message)}</div>`;
  }
}
