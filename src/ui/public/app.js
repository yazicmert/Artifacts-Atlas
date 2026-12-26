import { placeMarks, shortLabel } from '/map-layout.js';
import { createPromptNetworkView } from '/prompt-network.js';
import { helpPanelHtml, wireHelpPanel } from '/help.js';
import { mountShareCard, shareCardHtml } from '/share-card.js';
import { createFollow } from '/follow.js';
import { foldText, wordsOf } from '/network-search.js';
import { sizeRows } from '/sizes-list.js';
import { finishUpdateView, startUpdateView } from '/update-animation.js';

const uiState = {
  bootstrap: null,
  activeState: null,
  // The Quarantine as the server sums it up (totals, scheduled cleanups, newest entries)
  quarantine: null,
  selectedNodeId: null,
  selectedArtifactIds: new Set(),
  activeTrace: null,
  focusMode: false,
  searchQuery: '',
  filterConfidence: 'ALL',
  filterRisk: 'ALL',
  activeTab: 'graph', // 'graph' | 'treemap' | 'quarantine'
  treemapGroupBy: 'byGroup',
  sizesQuery: '',
  sizesOrder: 'bytes',
  sizesRow: null,
  pendingBundlePath: null,
  pendingWorkspacePath: '',
  pendingReview: null,
  allowHighRiskSingleOverride: false,
  // Canvas graph camera & physics
  camera: { x: 0, y: 0, scale: 0.72 },
  nodes: [],
  edges: [],
  hoveredNode: null,
  draggingNode: null,
  isPanning: false,
  panStart: { x: 0, y: 0 },
  animTick: 0,
  // The map level being shown (see src/graph/map-levels.js)
  mapLevel: null
};

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const RISK_LABELS = {
  LOW: 'Safe to remove',
  REVIEW: 'Review first',
  HIGH: 'High risk',
  PROTECTED: 'Protected'
};
const ORIGIN_LABELS = {
  VERIFIED: 'Recorded by a session',
  INFERRED: 'Likely from this app',
  UNKNOWN: 'Unknown origin'
};
const NODE_TYPE_LABELS = {
  AI_APPLICATION: 'App',
  WORKSPACE: 'Project folder',
  SESSION: 'Session',
  OPERATION: 'Tool call',
  ARTIFACT: 'File',
  ARTIFACT_GROUP: 'Group',
  FOLDER: 'Folder',
  UNKNOWN_ORIGIN: 'Unknown origin'
};
const RISK_DOT_CLASS = {
  LOW: 'dot-safe',
  REVIEW: 'dot-review',
  HIGH: 'dot-high',
  PROTECTED: 'dot-protected'
};

/** "REGENERABLE_CACHE" -> "Regenerable cache" */
/* Icons. `AtlasIcons` comes from icons.js. An application shows its own icon when its
   bundle has one that can be read; the glyph underneath is the fallback. */
const Icons = window.AtlasIcons;

function iconSvg(name, size = 16) {
  return Icons ? Icons.svg(name, size) : '';
}

/* Logos of languages, tools and code hosts, from brand-logos.js: chosen by an exact name only,
   drawn in one ink and always next to the name written out. '' when there is none. */
const Logos = window.AtlasLogos;

function brandLogo(slug) {
  return Logos && slug ? Logos.html(slug) : '';
}

function logoFor(kind, value) {
  return Logos && typeof Logos[kind] === 'function' ? Logos[kind](value) : null;
}

function extensionIconUrl(key) {
  const state = uiState.activeState;
  return state?.extensionIcons?.includes(key) ? `/api/extension-icon?key=${encodeURIComponent(key)}&scan=${encodeURIComponent(state.scan?.id || '')}` : null;
}

/* An AI extension's mark next to its name: the icon its installed copy carries, else a logo */
function extensionLogo(key) {
  const src = extensionIconUrl(key);
  return src ? `<img class="extension-icon" src="${escapeHtml(src)}" alt="" aria-hidden="true" />` : brandLogo(logoFor('forExtension', key));
}

function appIconUrl(bundlePath) {
  return `/api/app/icon?bundlePath=${encodeURIComponent(bundlePath)}`;
}

// Fills an `.app-icon` element for an application ({ name, adapterId, bundlePath, isDemoFixture }).
// Order of preference: the application's own icon from its bundle, a known logo, a glyph.
function fillAppIcon(el, app) {
  if (!el) return;
  el.classList.remove('has-image');
  const logo = app ? Icons.logoForApp(app) : null;
  if (logo) {
    el.innerHTML = `<i class="app-logo" style="-webkit-mask-image:url(/logos/${logo}.svg);mask-image:url(/logos/${logo}.svg)"></i>`;
  } else {
    el.innerHTML = iconSvg(app && !app.dataOnly ? Icons.forApp(app) : 'folder', 16);
  }
  if (app && app.bundlePath && !app.isDemoFixture) {
    // The image sits in the page from the start so the browser loads it when its row is
    // visible; it replaces the fallback only once it has loaded.
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.className = 'app-icon-image';
    img.addEventListener('load', () => {
      el.classList.add('has-image');
      el.replaceChildren(img);
    });
    img.addEventListener('error', () => img.remove());
    img.src = appIconUrl(app.bundlePath);
    el.appendChild(img);
  }
}

function sentenceCase(value) {
  const text = String(value || '').replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function riskBadge(risk) {
  if (!RISK_LABELS[risk]) return '';
  return `<span class="badge badge-${risk}">${RISK_LABELS[risk]}</span>`;
}

const ORIGIN_SHORT_LABELS = { VERIFIED: 'Recorded', INFERRED: 'Likely', UNKNOWN: 'Unknown' };

function originShortBadge(confidence) {
  if (!ORIGIN_SHORT_LABELS[confidence]) return '';
  return `<span class="badge">${ORIGIN_SHORT_LABELS[confidence]}</span>`;
}

/** Explanations from the engine use inline code marks; show them as plain text. */
function plain(text) {
  return escapeHtml(String(text || '').replace(/`/g, ''));
}

function originBadge(confidence) {
  if (!ORIGIN_LABELS[confidence]) return '';
  return `<span class="badge">${ORIGIN_LABELS[confidence]}</span>`;
}

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Canvas colors come from the same CSS tokens as the rest of the UI, in both themes. */
let cachedThemeColors = null;
function themeColors() {
  if (!cachedThemeColors) {
    const css = getComputedStyle(document.documentElement);
    const read = (name) => css.getPropertyValue(name).trim();
    cachedThemeColors = {
      surface: read('--surface'),
      ink: read('--ink'),
      ink2: read('--ink-2'),
      ink3: read('--ink-3'),
      line: read('--line-strong'),
      LOW: read('--risk-safe'),
      REVIEW: read('--risk-review'),
      HIGH: read('--risk-high'),
      PROTECTED: read('--risk-protected')
    };
  }
  return cachedThemeColors;
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  cachedThemeColors = null;
  // The app's logo in the middle of the map is tinted in the theme's color
  loadGraphAppIcon(uiState.graphIconApp || null);
});

function showToast(message, durationMs = 3800) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, durationMs);
}

/* The app's own mistake, not a refusal it words itself: one offer to report it, at the only place
   all of them pass. The message is not put into the report, since it can name a file. */
function offerReport() {
  const container = document.getElementById('toast-container');
  if (!container || container.querySelector('.toast-report') || uiState.reportOffered) return;
  uiState.reportOffered = true;
  const el = document.createElement('div');
  el.className = 'toast-item toast-report';
  const text = document.createElement('span');
  text.textContent = 'Something went wrong in Artifact Atlas.';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'link-btn';
  button.textContent = 'Report a Problem';
  button.addEventListener('click', () => {
    el.remove();
    openHelp();
  });
  el.append(text, button);
  container.appendChild(el);
  setTimeout(() => el.remove(), 15000);
}
// The backend not answering (the app is quitting) is a TypeError too, and no mistake
const isOwnMistake = (err) => (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError) && !/fetch|network|load failed/i.test(err.message);
window.addEventListener('error', (e) => isOwnMistake(e.error) && offerReport());
window.addEventListener('unhandledrejection', (e) => isOwnMistake(e.reason) && offerReport());

/* Platform wording: the same window runs inside the macOS app and the Windows app. */
function isWindows() {
  return uiState.bootstrap?.platform === 'win32';
}

function deviceName() {
  return isWindows() ? 'this PC' : 'this Mac';
}

function fileManagerName() {
  return isWindows() ? 'File Explorer' : 'Finder';
}

/** Last segment of a path written with either separator. */
function baseName(filePath) {
  return String(filePath || '').split(/[\\/]/).filter(Boolean).pop() || '';
}

function appNameFromPath(appPath) {
  // The picker knows the application's name; a typed path only has its file name
  const listed = [...(uiState.bootstrap?.availableBundles || []), uiState.menuApp].find((b) => b?.bundlePath === appPath);
  return listed ? listed.name : baseName(appPath).replace(/\.(app|lnk|exe)$/i, '');
}

// The key the window was opened with does not stay in its address; loading again uses the cookie
if (new URLSearchParams(window.location.search).has('token')) window.history.replaceState(null, '', window.location.pathname);

function getLocalApiToken() {
  return document.querySelector('meta[name="atlas-api-token"]')?.content || '';
}

async function apiRequest(path, method = 'GET', body = null) {
  const token = getLocalApiToken();
  const opts = { method, headers: {} };
  if (token) {
    opts.headers['X-Atlas-Token'] = token;
  }
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    if (data.unexpected) offerReport();
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

/* =========================================================================
   INITIALIZATION & BOOTSTRAP
   ========================================================================= */

async function initApp() {
  // Expose hooks for the native macOS SwiftUI + WKWebView host application
  window.handleNativeMacOSAppDrop = (bundlePath) => {
    if (bundlePath) {
      handleDroppedOrSelectedBundle(String(bundlePath).trim());
    }
  };
  // The Dock menu's items
  window.handleNativeShellAction = (action) => handleShellAction(action);
  window.handleNativeMacOSWorkspacePicked = (workspacePath) => {
    if (workspacePath) {
      uiState.pendingWorkspacePath = String(workspacePath).trim();
      requestScan({
        bundlePath: uiState.pendingBundlePath || null,
        workspacePath: uiState.pendingWorkspacePath
      });
    }
  };

  bindTopBarEvents();
  bindDropzoneEvents();
  bindExplorerControls();
  bindContextualToolbarEvents();
  bindModalEvents();
  initGraphCanvas();

  bindPermissionsEvents();
  bindPurgeEvents();
  bindUnusedEvents();

  // Inside the macOS app (WKWebView) the real window controls overlap the top-left corner
  if (/AppleWebKit/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent)) {
    document.documentElement.classList.add('native-shell');
  }

  // Permissions are asked when a scan of a real application starts (see requestScan), and
  // can be changed afterwards under Settings → Permissions.
  uiState.ready = loadBootstrap().then(syncShellMenu);
  await uiState.ready;
}

/**
 * (Re)loads server state. Called at startup and whenever the data scope changes.
 */
async function loadBootstrap() {
  try {
    const boot = await apiRequest('/api/bootstrap');
    uiState.bootstrap = boot;
    // What the scheduled deletion did while the app was closed or in the background, told once
    const sd = boot.lastScheduledDeletion;
    if (sd && (sd.deleted || sd.neededAgain || sd.unscheduled)) {
      setTimeout(() => showToast(
        `${sd.deleted ? `Deleted ${pluralize(sd.deleted, 'file')} (${formatBytes(sd.freedBytes)}) that had waited in Quarantine.` : ''}${
          sd.neededAgain ? ` ${pluralize(sd.neededAgain, 'file')} ${sd.neededAgain === 1 ? 'was' : 'were'} made again by ${sd.neededAgain === 1 ? 'its app and is' : 'their apps and are'} kept.` : ''
        }${
          sd.unscheduled ? ` ${pluralize(sd.unscheduled, 'file')} in Quarantine will not be deleted by schedule any more: ${sd.unscheduled === 1 ? 'it may be something its app does' : 'they may be something their apps do'} not make again. See the Quarantine tab.` : ''
        }`.trim(), sd.unscheduled ? 14000 : 8000), 800);
    }
    syncMenuBar().catch(() => {});
    syncShellMenu();
    listenForShellActions();
    uiState.quarantine = boot.quarantine || null;
    uiState.pendingWorkspacePath = boot.defaultWorkspacePath || '';
    uiState.pendingBundlePath = null;

    const isLive = boot.mode === 'live';
    document.getElementById('demo-env-badge').classList.toggle('hidden', isLive);
    document.getElementById('live-env-badge').classList.toggle('hidden', !isLive);
    document.getElementById('bundle-dock-caption').textContent = isLive
      ? `AI apps on ${deviceName()}`
      : 'Sample apps';
    applyPlatformWording();
    document.getElementById('custom-bundle-path-input').value = '';

    renderDraggableBundles(boot.availableBundles || []);
    updateQuarantineCountPill();
    return boot;
  } catch (err) {
    // Without the list there is nothing to start from: say so in its place, with a way on
    const list = document.getElementById('draggable-bundles-list');
    list.innerHTML = `<p class="insight-quiet">The list of apps could not be read (${escapeHtml(err.message)}).</p><button class="secondary-btn" type="button">Try Again</button>`;
    list.querySelector('button').addEventListener('click', (e) => {
      e.target.disabled = true;
      loadBootstrap();
    });
    return null;
  }
}

/* =========================================================================
   PERMISSIONS & DATA SCOPE
   ========================================================================= */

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

async function openSystemTarget(target) {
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
function placePermissions(where) {
  document.getElementById(where).appendChild(document.getElementById('permissions-content'));
}

const permissionsShown = () => document.getElementById('permissions-content').getClientRects().length > 0;

function renderPermissions(payload) {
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

function renderFullDiskAccessCard(perm, payload) {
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

async function loadPermissions() {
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
async function askBeforeScan() {
  placePermissions('permissions-modal-body');
  if (await loadPermissions()) document.getElementById('permissions-modal').classList.remove('hidden');
}

/** Settings → Permissions. */
function openPermissions() {
  uiState.pendingScan = null;
  uiState.settingsTab = 'permissions';
  openSettingsModal();
}

/* =========================================================================
   Full Disk Access turned on in System Settings: noticed without being asked
   ========================================================================= */

// While the permissions are shown or a scan waits on folders, the window looks again
// when it is back in front and every few seconds. Turning Full Disk Access on updates the
// permissions shown and lets a waiting scan try those folders again. Looking is listing one
// folder (probeFullDiskAccess); it never makes macOS ask anything.
const PERMISSION_WATCH_MS = 3000;

function fullDiskAccessStatus(payload) {
  return payload?.permissions?.find((p) => p.id === 'full-disk-access')?.status || null;
}

function rememberPermissionStatus(payload) {
  uiState.fullDiskAccess = fullDiskAccessStatus(payload);
  uiState.canReopen = Boolean(payload?.canReopen);
}

function noteSettingsOpened(permissionId) {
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

function renderReopenHints(show = false) {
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

function bindPermissionWatch() {
  setInterval(() => {
    if (!document.hidden) checkPermissionsAgain();
  }, PERMISSION_WATCH_MS);
  const back = () => {
    if (!document.hidden) checkPermissionsAgain({ returned: true });
  };
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', back);
}

function closePermissionsModal() {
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

/**
 * Every scan starts here. A scan of a real application first asks for the permissions it
 * needs: always while the home folder scan is not allowed, and once more the first time so
 * the user chooses what a scan counts. Sample apps are scanned without questions.
 */
async function requestScan({ bundlePath = null, workspacePath = null }) {
  const boot = uiState.bootstrap || {};
  const isSampleApp = (boot.availableBundles || []).some(
    (b) => b.isDemoFixture && b.bundlePath === bundlePath
  );
  const sampleScan = boot.mode !== 'live' && (isSampleApp || !bundlePath);
  if (sampleScan) {
    await executeScan({ bundlePath, workspacePath });
    return;
  }
  if (boot.mode !== 'live' && !boot.canSwitchMode) {
    showToast('This window only shows sample data.');
    return;
  }
  if (boot.mode !== 'live' || !boot.scanPermissionsReviewed) {
    uiState.pendingScan = {
      bundlePath,
      workspacePath,
      label: bundlePath ? appNameFromPath(bundlePath) : baseName(workspacePath) || 'this folder'
    };
    document.getElementById('app-picker-modal').classList.add('hidden');
    await askBeforeScan();
    return;
  }
  await executeScan({ bundlePath, workspacePath });
}

/** The Scan button of the pre-scan questions. */
async function startPendingScan() {
  const pending = uiState.pendingScan;
  if (!pending) return;
  try {
    const payload = await apiRequest('/api/permissions/reviewed', 'POST', {});
    closePermissionsModal();
    if (uiState.bootstrap) {
      uiState.bootstrap.scanPermissionsReviewed = payload.scanPermissionsReviewed;
      uiState.bootstrap.mode = payload.mode;
    }
    await executeScan({ bundlePath: pending.bundlePath, workspacePath: pending.workspacePath });
  } catch (err) {
    showToast(`Could not start the scan: ${err.message}`);
  }
}

/* Text that names the system: the Mac wording is in the markup, Windows replaces it. */
function applyPlatformWording() {
  const win = isWindows();
  document.getElementById('live-env-badge').textContent = win ? 'Your PC' : 'Your Mac';
  document.getElementById('ctx-reveal-finder-btn').textContent = `Show in ${fileManagerName()}`;
  const picker = Boolean(uiState.bootstrap?.systemPicker);
  document.getElementById('browse-app-btn').classList.toggle('hidden', !picker);
  document.getElementById('browse-workspace-btn').classList.toggle('hidden', !picker);
  document.getElementById('dropzone-how').textContent = win
    ? 'Drag a program or its Start Menu shortcut here, pick an app from the list below, or browse for one in Choose App.'
    : 'Drag an app from the Applications folder in Finder. Apps cannot be dragged out of the Dock; pick one from the list below instead.';
  document.getElementById('dropzone-headline').textContent = win
    ? 'Drop or choose an app to see what it left behind.'
    : 'Drop an app to see what it left behind.';
  document.getElementById('custom-bundle-path-input').placeholder = win
    ? 'C:\\Users\\you\\AppData\\Local\\Programs\\cursor\\Cursor.exe'
    : '/Applications/Claude.app';
  document.getElementById('custom-workspace-path-input').placeholder = win
    ? 'C:\\Users\\you\\Projects\\my-project'
    : '/Users/you/Projects/my-project';
}

function resetToEmptyWorkspace() {
  uiState.activeState = null;
  uiState.selectedNodeId = null;
  uiState.selectedArtifactIds.clear();
  uiState.activeTrace = null;
  document.getElementById('explorer-view').classList.add('hidden');
  document.getElementById('scanning-view').classList.add('hidden');
  document.getElementById('empty-workspace-view').classList.remove('hidden');
  document.getElementById('back-to-dropzone-btn').classList.add('hidden');
}

function bindPermissionsEvents() {
  const close = closePermissionsModal;
  bindPermissionWatch();
  document.getElementById('close-permissions-modal-btn').addEventListener('click', close);
  document.getElementById('done-permissions-modal-btn').addEventListener('click', startPendingScan);
  document.getElementById('permissions-recheck-btn').addEventListener('click', loadPermissions);
  document.getElementById('permissions-overview-btn').addEventListener('click', () =>
    openSystemTarget('docs:overview')
  );
}

function bindTopBarEvents() {
  document.getElementById('back-to-dropzone-btn').addEventListener('click', () => {
    document.getElementById('explorer-view').classList.add('hidden');
    document.getElementById('scanning-view').classList.add('hidden');
    document.getElementById('empty-workspace-view').classList.remove('hidden');
    document.getElementById('back-to-dropzone-btn').classList.add('hidden');
  });

  document.getElementById('settings-btn').addEventListener('click', () => {
    openSettingsModal();
  });
}

/* =========================================================================
   EMPTY WORKSPACE & DRAG-AND-DROP RECOGNITION (Sections 4.1 & 4.2)
   ========================================================================= */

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

function renderDraggableBundles(bundles) {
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

function bindDropzoneEvents() {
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

async function handleDroppedOrSelectedBundle(bundlePath) {
  try {
    uiState.pendingBundlePath = bundlePath;
    await requestScan({ bundlePath, workspacePath: uiState.pendingWorkspacePath });
  } catch (err) {
    showToast(`Could not read this app: ${err.message}`);
  }
}

async function openAppPickerModal(focusWorkspace = false) {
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
async function previewIdentifiedBundleInModal(bundlePath) {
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

/* =========================================================================
   SCANNING WORKFLOW (Section 4.3)
   ========================================================================= */

/* Live map while scanning: the app in the middle, and a mark for every top-level folder the
   scan walks into. A mark appears when its folder is first read and grows as more of it is
   read. It is a picture of progress only; the real map is built when the scan finishes. */
const scanViz = {
  running: false,
  nodes: new Map(),
  appName: '',
  home: '',
  current: null,
  lastCount: 0,

  start(appName) {
    this.nodes = new Map();
    this.appName = appName;
    this.home = uiState.bootstrap?.homeDir || '';
    this.current = null;
    this.lastCount = 0;
    if (this.running) return;
    this.running = true;
    requestAnimationFrame(() => this.frame());
  },

  stop() {
    this.running = false;
  },

  // The folder key: up to three path segments below the home folder
  keyFor(dirPath) {
    let rel = dirPath;
    if (this.home && (dirPath.startsWith(this.home + '/') || dirPath.startsWith(this.home + '\\'))) {
      rel = dirPath.slice(this.home.length + 1);
    }
    const parts = rel.split(/[\\/]/).filter(Boolean);
    const depth = parts[0] === 'Library' || parts[0] === 'AppData' ? 3 : 2;
    return parts.slice(0, depth).join('/') || rel;
  },

  visit(dirPath, totalCount) {
    const key = this.keyFor(dirPath);
    let node = this.nodes.get(key);
    if (!node && this.nodes.size < 28) {
      const index = this.nodes.size;
      const angle = index * 2.399963; // golden angle spreads marks evenly as they arrive
      const ring = 150 + (index % 3) * 62;
      node = { key, label: key.split('/').slice(-2).join('/'), tx: Math.cos(angle) * ring, ty: Math.sin(angle) * ring * 0.72, born: performance.now(), files: 0 };
      this.nodes.set(key, node);
    }
    if (node) {
      node.files += Math.max(0, (totalCount || 0) - this.lastCount);
      this.current = key;
    }
    this.lastCount = totalCount || 0;
  },

  frame() {
    if (!this.running) return;
    const canvas = document.getElementById('scan-live-canvas');
    if (canvas && !document.getElementById('scanning-view').classList.contains('hidden')) {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
        canvas.width = Math.round(rect.width * dpr);
        canvas.height = Math.round(rect.height * dpr);
      }
      const ctx = canvas.getContext('2d');
      const colors = themeColors();
      const now = performance.now();
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, rect.width, rect.height);
      // The map sits above the progress card
      ctx.translate(rect.width / 2, rect.height * 0.36);
      const fit = Math.min(1, rect.width / 760, (rect.height * 0.62) / 420);
      ctx.scale(fit, fit);

      for (const node of this.nodes.values()) {
        const t = still ? 1 : Math.max(0, Math.min(1, (now - node.born) / 520));
        const eased = 1 - Math.pow(1 - t, 3);
        const x = node.tx * eased;
        const y = node.ty * eased;
        const active = node.key === this.current;
        const r = Math.max(11, Math.min(26, 9 + Math.log10(node.files + 10) * 4.2));

        ctx.globalAlpha = (active ? 0.9 : 0.3) * eased;
        ctx.strokeStyle = active ? colors.ink : colors.ink3;
        ctx.lineWidth = active ? 1.4 : 1;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(x, y);
        ctx.stroke();

        ctx.globalAlpha = eased;
        ctx.beginPath();
        ctx.roundRect(x - r, y - r, r * 2, r * 2, 6);
        ctx.fillStyle = colors.surface;
        ctx.fill();
        ctx.strokeStyle = active ? colors.ink : colors.ink3;
        ctx.lineWidth = active ? 1.8 : 1.2;
        ctx.stroke();
        if (Icons) Icons.draw(ctx, 'folder', x, y, r * 1.05, active ? colors.ink : colors.ink2);
        if (active && !still) {
          // A soft ring around the folder being read right now
          const pulse = (now % 1100) / 1100;
          ctx.globalAlpha = (1 - pulse) * 0.5;
          ctx.beginPath();
          ctx.roundRect(x - r - 4 - pulse * 8, y - r - 4 - pulse * 8, (r + 4 + pulse * 8) * 2, (r + 4 + pulse * 8) * 2, 9);
          ctx.strokeStyle = colors.ink;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.globalAlpha = eased * (active ? 1 : 0.75);
        ctx.font = '11px -apple-system, sans-serif';
        ctx.fillStyle = active ? colors.ink : colors.ink2;
        ctx.textAlign = 'center';
        ctx.fillText(node.label.length > 26 ? '…' + node.label.slice(-25) : node.label, x, y + r + 14);
        if (node.files > 0) {
          ctx.font = '10px -apple-system, sans-serif';
          ctx.fillStyle = colors.ink3;
          ctx.fillText(`${node.files.toLocaleString('en-US')} files`, x, y + r + 26);
        }
      }

      // The application in the middle
      ctx.globalAlpha = 1;
      ctx.beginPath();
      if (uiState.appIconImage) {
        ctx.drawImage(uiState.appIconImage, -26, -26, 52, 52);
      } else {
        ctx.arc(0, 0, 24, 0, Math.PI * 2);
        ctx.fillStyle = colors.ink;
        ctx.fill();
        if (uiState.appLogoImage) ctx.drawImage(uiState.appLogoImage, -14, -14, 28, 28);
        else if (Icons) Icons.draw(ctx, Icons.forApp({ name: this.appName }), 0, 0, 26, colors.surface);
      }
      ctx.font = '600 12px -apple-system, sans-serif';
      ctx.fillStyle = colors.ink;
      ctx.textAlign = 'center';
      ctx.fillText(this.appName, 0, 44);
      ctx.restore();
    }
    requestAnimationFrame(() => this.frame());
  }
};

// The scan the window shows. One that was cancelled may still be stopping when the next one is
// started: it leaves the window, and the new scan's result, alone
let scanRun = 0;
async function executeScan({ bundlePath, workspacePath }) {
  const run = ++scanRun;
  document.getElementById('app-picker-modal').classList.add('hidden');
  document.getElementById('empty-workspace-view').classList.add('hidden');
  document.getElementById('explorer-view').classList.add('hidden');
  document.getElementById('scanning-view').classList.remove('hidden');

  document.getElementById('scan-status-title').textContent = `Scanning ${
    bundlePath ? appNameFromPath(bundlePath) : 'folder'
  }…`;
  document.getElementById('scan-current-path').textContent = 'Preparing…';
  const scannedBundle = (uiState.bootstrap?.availableBundles || []).find((b) => b.bundlePath === bundlePath);
  loadGraphAppIcon(scannedBundle || (bundlePath ? { name: appNameFromPath(bundlePath), bundlePath } : null));
  scanViz.start(bundlePath ? appNameFromPath(bundlePath) : 'Folder');
  uiState.scanningName = bundlePath ? appNameFromPath(bundlePath) : 'A folder';
  syncShellMenu();
  document.getElementById('scan-metric-roots').textContent = '0';
  document.getElementById('scan-metric-count').textContent = '0';
  document.getElementById('scan-metric-bytes').textContent = '0 B';

  // Live progress: show the folder being scanned right now and running totals
  const pollProgress = async () => {
    while (run === scanRun) {
      try {
        const res = await apiRequest('/api/scan/progress');
        // A scan can ask before it reports any progress (an app folder it cannot read is found
        // first), so the question is shown whatever the progress says
        if (run === scanRun) showScanPermission(res.permission || null);
        if (run === scanRun && res.progress) {
          const prog = res.progress;
          const title = document.getElementById('scan-status-title');
          if (prog.waiting) {
            title.textContent = 'Waiting for a slow folder to answer…';
          } else if (prog.phase === 'permission') {
            title.textContent = 'Waiting for your answer…';
          } else if (prog.phase === 'records') {
            title.textContent = `Reading session records… ${Number(prog.recordsDone || 0).toLocaleString('en-US')}${prog.recordBytes ? `, ${formatBytes(prog.recordBytes)}` : ''}`;
          } else if (prog.phase === 'analyzing') {
            title.textContent = `Analyzing ${Number(prog.discoveredArtifactCount || 0).toLocaleString('en-US')} files…`;
          } else if (prog.phase === 'linking') {
            title.textContent = 'Linking files to their sessions…';
          } else if (prog.phase === 'classifying') {
            title.textContent = 'Judging what is safe to remove…';
          } else if (prog.phase === 'mapping') {
            title.textContent = 'Drawing the map…';
          } else if (prog.phase === 'saving') {
            title.textContent = 'Saving the index…';
          } else {
            title.textContent = `Scanning ${bundlePath ? appNameFromPath(bundlePath) : 'folder'}…`;
          }
          if (prog.currentPath) {
            document.getElementById('scan-current-path').textContent = prog.currentPath;
            scanViz.visit(prog.currentPath, prog.discoveredArtifactCount);
          }
          document.getElementById('scan-metric-roots').textContent = Number(prog.scannedLocationsCount || 0).toLocaleString('en-US');
          document.getElementById('scan-metric-count').textContent = (
            (prog.discoveredArtifactCount || 0) + (prog.measuredFileCount || 0)
          ).toLocaleString('en-US');
          document.getElementById('scan-metric-bytes').textContent = formatBytes(
            (prog.totalPhysicalBytes || 0) + (prog.measuredPhysicalBytes || 0)
          );
        }
      } catch {
        // Progress is best-effort; the scan request itself reports failures
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  };
  pollProgress();

  try {
    // The scan runs in the background (it may wait for the user to allow a folder); the window
    // takes its result when it is done
    const { job } = await apiRequest('/api/scan/start', 'POST', {
      bundlePath,
      workspacePaths: workspacePath ? [workspacePath] : [],
      background: true
    });
    // Cancelled before the backend had begun
    if (run === uiState.cancelledRun && !uiState.scanningName) await apiRequest('/api/scan/cancel', 'POST');
    let res = null;
    while (!res) {
      await new Promise((r) => setTimeout(r, 300));
      const r = await apiRequest(`/api/scan/result?job=${job}`, 'GET');
      if (!r.pending) res = r;
    }
    if (run !== scanRun) {
      // Cancelled just as it finished: the backend has it as its scan now, so the window shows it
      if (uiState.scanningName || run !== uiState.cancelledRun) return;
      showToast('The scan was already done when you cancelled it.');
    }
    showScanPermission(null);

    uiState.activeState = res.state;
    uiState.quarantine = res.quarantine || null;
    clearNodeSelection();

    document.getElementById('scan-metric-roots').textContent =
      Number(res.state.scan.scannedLocationsCount || 0).toLocaleString('en-US');
    document.getElementById('scan-metric-count').textContent = (
      res.state.scan.discoveredArtifactCount + (res.state.scan.measuredFileCount || 0)
    ).toLocaleString('en-US');
    document.getElementById('scan-metric-bytes').textContent =
      formatBytes(scanTotalBytes(res.state.scan));

    transitionToExplorerView();
  } catch (err) {
    if (run !== scanRun) return;
    leaveScanningView();
    if (!/SCAN_CANCELLED/.test(err.message || '')) showToast(`Scan failed: ${err.message}`);
  } finally {
    if (run === scanRun) endScanRun();
  }
}

/* The window is not scanning any more: what was meant for that scan is forgotten. */
function endScanRun() {
  scanRun += 1;
  uiState.scanningName = null;
  uiState.tabAfterScan = null;
  uiState.filesAfterScan = false;
  scanViz.stop();
  syncShellMenu();
}

/* A scan waiting to be allowed to read folders: which ones, and the user's answer. */
function showScanPermission(request) {
  const modal = document.getElementById('scan-permission-modal');
  if (!request) {
    uiState.scanPermissionId = null;
    uiState.scanPermissionMac = false;
    modal.classList.add('hidden');
    return;
  }
  if (uiState.scanPermissionId === request.id) return;
  uiState.scanPermissionId = request.id;
  const mac = Boolean(request.settingsTarget);
  uiState.scanPermissionMac = mac;
  if (mac) {
    // What Full Disk Access is now, so turning it on is noticed
    apiRequest('/api/permissions')
      .then((payload) => {
        rememberPermissionStatus(payload);
        renderReopenHints(Boolean(uiState.settingsOpenedAt) && uiState.fullDiskAccess !== 'GRANTED');
      })
      .catch(() => {});
  }
  document.getElementById('scan-permission-body').innerHTML = `
    <p class="inspector-note">${
      mac
        ? 'macOS did not let Artifact Atlas read these folders. To include them, turn on Full Disk Access for Artifact Atlas in System Settings, then choose Try Again. If it still cannot read them, macOS may need Artifact Atlas to be reopened; Skip goes on without them.'
        : 'The system did not let Artifact Atlas read these folders. Give your account access to them, then choose Try Again, or Skip to go on without them.'
    }</p>
    <div class="kv-list">${request.paths.map((p) => `<div class="kv-item"><span class="kv-key mono">${escapeHtml(shortPath(p))}</span></div>`).join('')}</div>
    ${request.more ? `<p class="inspector-note">and ${pluralize(request.more, 'more folder')}</p>` : ''}
    <p class="inspector-note">The scan waits until you choose.</p>`;
  document.getElementById('scan-permission-settings').classList.toggle('hidden', !mac);
  modal.classList.remove('hidden');
}

async function answerScanPermission(decision) {
  const id = uiState.scanPermissionId;
  if (!id) return;
  showScanPermission(null);
  try {
    await apiRequest('/api/scan/permission', 'POST', { id, decision });
  } catch {
    // The scan has moved on (cancelled or finished)
  }
}

function bindScanPermissionEvents() {
  document.getElementById('scan-permission-retry').addEventListener('click', () => answerScanPermission('retry'));
  document.getElementById('scan-permission-skip').addEventListener('click', () => answerScanPermission('skip'));
  document.getElementById('scan-permission-skip-all').addEventListener('click', () => answerScanPermission('skip-all'));
  document.getElementById('scan-permission-settings').addEventListener('click', () => {
    noteSettingsOpened('full-disk-access');
    openSystemTarget('settings:full-disk-access');
  });
}

/* Back to what was on screen before the scan: the last scan's map, or the start. */
function leaveScanningView() {
  document.getElementById('scanning-view').classList.add('hidden');
  // The icon in the middle of the map is the shown app's again
  loadGraphAppIcon(appOnMap(uiState.activeState));
  if (uiState.activeState?.scan) {
    document.getElementById('explorer-view').classList.remove('hidden');
  } else {
    document.getElementById('empty-workspace-view').classList.remove('hidden');
  }
}

const appOnMap = (state) => (state?.application ? { ...state.application, isDemoFixture: Boolean(state.isDemoEnvironment) } : null);

function transitionToExplorerView() {
  document.getElementById('scanning-view').classList.add('hidden');
  document.getElementById('explorer-view').classList.remove('hidden', 'quarantine-only');
  document.getElementById('back-to-dropzone-btn').classList.remove('hidden');
  // A scan shows what it found, also when the Quarantine was open before it
  if (uiState.tabAfterScan || uiState.activeTab === 'quarantine') uiState.switchTab(uiState.tabAfterScan || 'graph');

  const state = uiState.activeState;
  const app = state.application;

  document.getElementById('active-app-name').textContent = app ? app.name : 'Project folder';
  const appBundle = appOnMap(state);
  fillAppIcon(document.getElementById('active-app-icon'), appBundle);
  loadGraphAppIcon(appBundle);
  document.getElementById('active-app-meta').textContent = scanTotalsLine(state);

  renderScanNoticesBanner(state);
  renderExtensionHomesOffer(state);
  renderPeerAppsOffer(state);
  // Asked for in the summary outside the window: what is new opens with the scan
  const showNew = uiState.filesAfterScan;
  followChanges().scanned().then(() => showNew && followChanges().showFiles());
  uiState.sessionLabels = null;
  sessionLabelsAsked = null;
  runScanSearch();
  // VS Code's own kinds of files say little about its AI: its map opens by extension
  loadMapLevel(state.isEditor && state.aiExtensions ? 'root:extension' : 'root');
  renderGlobalInspectorSummary();
  renderTreemapView();
  renderQuarantineVaultView();
  updateContextualToolbar();
  updateQuarantineCountPill();
  // What was picked in Wrapped belongs to the scan before; an open tab shows the new scan
  uiState.wrappedExtension = null;
  uiState.wrappedProject = null;
  uiState.wrappedRange = null;
  if (uiState.activeTab === 'wrapped') renderWrappedView();
  if (uiState.activeTab === 'network') renderNetworkView();
  if (uiState.activeTab === 'insights') renderInsightsView();
}

/* Following changes (follow.js): what is new since the scan, and the scan made again by itself
   when nobody is working in the window */
let followView = null;
function followChanges() {
  followView ||= createFollow({
    line: document.getElementById('follow-line'),
    panel: document.getElementById('changed-files'),
    api: apiRequest,
    escapeHtml,
    formatBytes,
    formatTime: (iso) => new Date(iso).toLocaleString(undefined, new Date(iso).toDateString() === new Date().toDateString() ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' }),
    formatDate,
    shortPath,
    showToast,
    isBusy: () =>
      Boolean(uiState.scanningName) ||
      uiState.selectedArtifactIds.size > 0 ||
      Boolean(uiState.selectedNodeId) ||
      // Both work on the scan they were opened with
      ['wrapped', 'network'].includes(uiState.activeTab) ||
      scanSearchActive() ||
      followView.isListOpen() ||
      Boolean(document.querySelector('.modal-backdrop:not(.hidden)')),
    offersShown: () => ['extension-homes-offer', 'peer-apps-offer'].some((id) => !document.getElementById(id).classList.contains('hidden')),
    openMap: () => {
      if (uiState.activeTab !== 'graph') uiState.switchTab('graph');
    },
    openFile: (node) => selectNodeInGraph(node),
    showState: showRefreshedState
  });
  return followView;
}

/* Files moved to the Quarantine or came back: every view that lists or counts files is told */
function showAfterMove(res) {
  uiState.activeState = res.activeState;
  uiState.quarantine = res.quarantine || null;
  document.getElementById('active-app-meta').textContent = scanTotalsLine(res.activeState);
  runScanSearch();
  reloadMapLevel();
  renderGlobalInspectorSummary();
  renderTreemapView();
  renderQuarantineVaultView();
  updateQuarantineCountPill();
  if (uiState.activeTab === 'insights') renderInsightsView();
}

/* The same scan, brought up to date: the user stays where they are */
function showRefreshedState(res) {
  uiState.activeState = res.state;
  uiState.quarantine = res.quarantine || uiState.quarantine;
  document.getElementById('active-app-meta').textContent = scanTotalsLine(res.state);
  renderScanNoticesBanner(res.state);
  uiState.sessionLabels = null;
  sessionLabelsAsked = null;
  runScanSearch();
  reloadMapLevel();
  renderGlobalInspectorSummary();
  renderTreemapView();
  renderQuarantineVaultView();
  updateContextualToolbar();
  updateQuarantineCountPill();
  if (uiState.activeTab === 'wrapped') renderWrappedView();
  if (uiState.activeTab === 'network') renderNetworkView();
  if (uiState.activeTab === 'insights') renderInsightsView();
}

// A path with the home folder written as ~, for notices
function shortPath(filePath) {
  const home = uiState.bootstrap?.homeDir || '';
  const value = String(filePath || '');
  return home && value.startsWith(home) ? `~${value.slice(home.length)}` : value;
}

/* After a scan of an editor: the AI extensions that keep their sessions in a folder of their own,
   which the scan did not read. Added ones are read with every later scan of an editor. */
function renderExtensionHomesOffer(state) {
  const box = document.getElementById('extension-homes-offer');
  const offered = (state.extensionHomes || []).filter((h) => !h.included && !h.declined);
  box.classList.toggle('hidden', offered.length === 0);
  if (!offered.length) {
    box.innerHTML = '';
    return;
  }
  const one = offered.length === 1;
  box.innerHTML = `
    <div class="offer-text">
      <strong>${one ? `${escapeHtml(offered[0].name)} keeps its sessions in a folder of its own` : `${offered.length} AI extensions keep their sessions in folders of their own`}</strong>
      <span>This scan read only the editor's folders. Add ${one ? 'it' : 'them'} to see everything on one map and in one Wrapped, sessions started outside the editor too.</span>
    </div>
    <div class="offer-choices">
      ${offered.map((h) => `<label class="offer-choice" title="${escapeHtml(h.folder)}"><input type="checkbox" value="${escapeHtml(h.key)}" />${extensionLogo(h.key)}<span>${escapeHtml(h.name)}</span><span class="mono">${escapeHtml(shortPath(h.folder))}</span></label>`).join('')}
    </div>
    <div class="offer-actions">
      <button type="button" class="primary-btn" data-offer="add" disabled>Add and Scan Again</button>
      <button type="button" class="link-btn" data-offer="later">Not Now</button>
    </div>`;
  const add = box.querySelector('[data-offer="add"]');
  const picked = () => [...box.querySelectorAll('input:checked')].map((i) => i.value);
  box.addEventListener('change', () => {
    add.disabled = picked().length === 0;
  });
  add.addEventListener('click', () => {
    const include = picked();
    changeExtensionHomes({ include, decline: offered.map((h) => h.key).filter((key) => !include.includes(key)) });
  });
  box.querySelector('[data-offer="later"]').addEventListener('click', async () => {
    try {
      const res = await apiRequest('/api/extension-homes', 'POST', { decline: offered.map((h) => h.key) });
      uiState.activeState.extensionHomes = res.extensionHomes;
      renderExtensionHomesOffer(uiState.activeState);
      renderPeerAppsOffer(uiState.activeState);
      showToast('You can add them later under Insights → AI extensions.');
    } catch (err) {
      showToast(`Could not save that: ${err.message}`);
    }
  });
}

/* Adds AI extensions' own folders to the editor's scans, or leaves them out, and scans again */
async function changeExtensionHomes(change) {
  const bundlePath = uiState.activeState?.application?.bundlePath;
  if (!bundlePath) return;
  try {
    await apiRequest('/api/extension-homes', 'POST', change);
    await requestScan({ bundlePath });
  } catch (err) {
    showToast(`Could not change the scan: ${err.message}`);
  }
}

/* Names in a sentence: "A, B and C" */
const nameList = (names, type = 'conjunction') => new Intl.ListFormat('en-GB', { type }).format(names);

/* After a scan of a coding app: other ones with session records here. With them a project they
   share is counted once and told apart by who wrote what (src/graph/peer-links.js). */
function renderPeerAppsOffer(state) {
  const box = document.getElementById('peer-apps-offer');
  // One question at a time: an editor's own extensions come first
  const waits = !document.getElementById('extension-homes-offer').classList.contains('hidden');
  const offered = waits ? [] : (state.peerApps || []).filter((p) => p.offer);
  box.classList.toggle('hidden', offered.length === 0);
  if (!offered.length) {
    box.innerHTML = '';
    return;
  }
  const one = offered.length === 1;
  const app = state.application.name;
  box.innerHTML = `
    <div class="offer-text">
      <strong>${one ? `${escapeHtml(offered[0].name)} also works on ${escapeHtml(deviceName())}` : `Other AI apps also work on ${escapeHtml(deviceName())}`}</strong>
      <span>In projects you use ${one ? 'both' : 'several'} in, this scan knows only what ${escapeHtml(app)} wrote. Read ${one ? 'its' : 'their'} session records too to see who wrote what, and to keep files an open session is using. Only file paths and times are kept, never a prompt.</span>
    </div>
    <div class="offer-choices">
      ${offered.map((p) => `<label class="offer-choice" title="${escapeHtml(p.folder)}"><input type="checkbox" value="${escapeHtml(p.key)}" /><span>${escapeHtml(p.name)}</span><span class="mono">${escapeHtml(shortPath(p.folder))}</span></label>`).join('')}
    </div>
    <div class="offer-actions">
      <button type="button" class="primary-btn" data-offer="add" disabled>Add and Scan Again</button>
      <button type="button" class="link-btn" data-offer="later">Not Now</button>
    </div>`;
  const add = box.querySelector('[data-offer="add"]');
  const inputs = [...box.querySelectorAll('input')];
  const picked = () => inputs.filter((i) => i.checked).map((i) => i.value);
  for (const input of inputs) input.addEventListener('change', () => (add.disabled = picked().length === 0));
  add.addEventListener('click', () => {
    const include = picked();
    changePeerApps({ include, decline: offered.map((p) => p.key).filter((key) => !include.includes(key)) });
  });
  box.querySelector('[data-offer="later"]').addEventListener('click', async () => {
    try {
      const res = await apiRequest('/api/peer-apps', 'POST', { decline: offered.map((p) => p.key) });
      uiState.activeState.peerApps = res.peerApps;
      renderPeerAppsOffer(uiState.activeState);
      showToast('You can add them later under Insights → Shared projects.');
    } catch (err) {
      showToast(`Could not save that: ${err.message}`);
    }
  });
}

/* Reads another app's session records with this app's scans, or no longer, and scans again */
async function changePeerApps(change) {
  const bundlePath = uiState.activeState?.application?.bundlePath;
  if (!bundlePath) return;
  try {
    await apiRequest('/api/peer-apps', 'POST', change);
    await requestScan({ bundlePath });
  } catch (err) {
    showToast(`Could not change the scan: ${err.message}`);
  }
}

function renderScanNoticesBanner(state) {
  const banner = document.getElementById('scan-notices-banner');
  const notices = [];

  if (state.application && !state.application.isSupportedAIApp) {
    // Sessions recognised from records the app keeps (a definition or a known shape): likely, not verified
    const recognised = state.scan.recognisedSessionCount || 0;
    notices.push(
      recognised > 0
        ? `${pluralize(recognised, 'session')} of ${state.application.name} ${recognised === 1 ? 'was' : 'were'} recognised from the records it keeps. Their links are likely, not verified; other files are linked to ${state.application.name} as a whole.`
        : `Files are linked to ${state.application.name} as a whole: no session records of it were recognised. If it keeps its conversations in files, a definition can tell Atlas where and how (Settings → Session records of other apps).`
    );
  }
  const addedHomes = (state.extensionHomes || []).filter((h) => h.included);
  if (addedHomes.length) notices.push(`Also read, as you chose: ${addedHomes.map((h) => `${shortPath(h.folder)} (${h.name})`).join(', ')}.`);
  const unread = (state.peerApps || []).filter((p) => p.failed).map((p) => p.name);
  if (unread.length) notices.push(`The session records of ${nameList(unread)} could not be read, so what ${unread.length === 1 ? 'it' : 'they'} wrote in your projects is not told apart in this scan.`);
  if (state.application && (state.application.unreadableContainers || []).length > 0) {
    const folders = state.application.unreadableContainers;
    notices.push(
      `${folders.length === 1 ? `${shortPath(folders[0])} could not be read` : `${folders.length} folders could not be read (${folders.slice(0, 2).map(shortPath).join(', ')}${folders.length > 2 ? ', …' : ''})`}, so some files may be missing. ${isWindows() ? 'Check Permissions and scan again.' : 'Allow Full Disk Access under Permissions and scan again.'}`
    );
  }
  if (state.application && state.scan.discoveredArtifactCount === 0) {
    notices.push(`No data folders were found for ${state.application.name}.`);
  }
  if (state.scan.status === 'CANCELLED') {
    notices.push('You cancelled this scan. It shows only what was read before that; totals are partial. Scan again for the full picture.');
  }
  if (state.scan.truncated) {
    const over = state.scan.overflow || { fileCount: 0, physicalBytes: 0 };
    notices.push(
      over.fileCount > 0
        ? `The first ${state.scan.maxFilesLimit.toLocaleString('en-US')} files are listed. ${pluralize(over.fileCount, 'more file')} (${formatBytes(over.physicalBytes)}) were measured and are in the total, but are not on the map or offered for cleanup.`
        : `The scan stopped at ${state.scan.maxFilesLimit.toLocaleString('en-US')} files. Results and sizes are partial.`
    );
  }
  if (state.scan.onlineOnly?.fileCount > 0) {
    notices.push(
      `${pluralize(state.scan.onlineOnly.fileCount, 'file')} (${formatBytes(state.scan.onlineOnly.bytes)}) ${state.scan.onlineOnly.fileCount === 1 ? 'is' : 'are'} stored online only, for example by iCloud Drive or OneDrive. ${state.scan.onlineOnly.fileCount === 1 ? 'It takes' : 'They take'} no space on this disk, so ${state.scan.onlineOnly.fileCount === 1 ? 'it is' : 'they are'} counted as 0 bytes, never read (reading would download ${state.scan.onlineOnly.fileCount === 1 ? 'it' : 'them'}) and not offered for cleanup.`
    );
  }
  if (state.scan.onlineOnly?.folderCount > 0) {
    const n = state.scan.onlineOnly.folderCount;
    notices.push(
      `${pluralize(n, 'folder')} ${n === 1 ? 'is' : 'are'} kept online only by iCloud Drive (first: ${shortPath(state.scan.onlineOnly.firstFolder)}). Listing ${n === 1 ? 'it' : 'them'} would download ${n === 1 ? 'it' : 'them'}, so ${n === 1 ? 'it was' : 'they were'} left out.`
    );
  }
  if (state.scan.slowFolders?.length > 0) {
    const n = state.scan.slowFolders.length;
    notices.push(
      `${pluralize(n, 'folder')} did not answer in time and ${n === 1 ? 'was' : 'were'} skipped, with what is inside (first: ${shortPath(state.scan.slowFolders[0])}). A disk or sync app may be busy or not connected. The total is smaller than what is on disk.`
    );
  }
  if (state.scan.unreadableRecords?.length > 0) {
    const n = state.scan.unreadableRecords.length;
    notices.push(
      `${pluralize(n, 'session record')} could not be read (first: ${shortPath(state.scan.unreadableRecords[0])}). ${n === 1 ? 'Its session is' : 'Their sessions are'} missing here, and files ${n === 1 ? 'it' : 'they'} made may show an unknown origin.`
    );
  }
  // A definition whose files are there but give no session: the app may keep them another way now
  const staleDefinitions = [...new Set((state.scan.definitionHealth || []).filter((h) => h.stale).map((h) => h.name))];
  if (staleDefinitions.length) {
    notices.push(
      `Session records of ${staleDefinitions.join(', ')} were found but none could be read. The app may have changed how it keeps them. Its files are still listed; Settings → Session records of other apps shows the definition, and Collect Diagnostics there gives the shape of the records it knows (field names only) to report it.`
    );
  }
  if (state.scan.bulkFolderCount > 0) {
    notices.push(
      `${pluralize(state.scan.bulkFolderCount, 'dependency or Git folder')} ${state.scan.bulkFolderCount === 1 ? 'was' : 'were'} measured as a whole (Dependencies & Git on the map). They are never cleaned up from here.`
    );
  }
  if (state.scan.skippedBulkDirectoryCount > 0) {
    notices.push(
      `${pluralize(state.scan.skippedBulkDirectoryCount, 'dependency or Git folder')} inside project folders ${state.scan.skippedBulkDirectoryCount === 1 ? 'was' : 'were'} left out (node_modules, .git and similar). They are never cleaned up from here.`
    );
  }
  if (state.scan.permissionLimitations.length > 0) {
    notices.push(
      `${pluralize(state.scan.permissionLimitations.length, 'item')} could not be read and ${state.scan.permissionLimitations.length === 1 ? 'was' : 'were'} skipped (first: ${shortPath(state.scan.permissionLimitations[0].path)}), so the total is smaller than what is on disk.`
    );
  }

  if (notices.length === 0) {
    banner.classList.add('hidden');
  } else {
    banner.classList.remove('hidden');
    banner.textContent = notices.join(' ');
    // Anything that could not be read can usually be fixed under Permissions
    const unreadable =
      (state.application?.unreadableContainers || []).length > 0 || state.scan.permissionLimitations.length > 0;
    if (unreadable && uiState.bootstrap?.canSwitchMode !== false) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'link-btn banner-action';
      btn.textContent = 'Open Permissions';
      btn.addEventListener('click', () => {
        uiState.pendingScan = null;
        openPermissions();
      });
      banner.appendChild(btn);
    }
  }
}

/* =========================================================================
   INTERACTIVE KNOWLEDGE GRAPH ENGINE (Section 5)
   ========================================================================= */

/* Map levels: the map shows one level at a time. Clicking a kind, a session or a folder
   opens it; the breadcrumb and Escape go back up. */
window.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  const anyDialogOpen = [...document.querySelectorAll('.modal-backdrop')].some((m) => !m.classList.contains('hidden'));
  if (typing || anyDialogOpen || uiState.activeTab !== 'graph' || !uiState.mapLevel?.parentId) return;
  if (e.key === 'Escape' || e.key === 'Backspace') {
    e.preventDefault();
    loadMapLevel(uiState.mapLevel.parentId);
  }
});

// Only the level asked for last is shown: an answer that comes late (a slow level, or one of the
// scan before) is left aside
let mapLevelRequest = 0;
async function loadMapLevel(levelId) {
  const request = ++mapLevelRequest;
  const filter = scanSearchActive() ? scanSearchDescription() : null;
  try {
    const res = await apiRequest('/api/map/level', 'POST', { levelId, filter });
    if (request !== mapLevelRequest) return;
    uiState.mapMatches = filter ? { levelId: res.level.id, key: JSON.stringify(filter), counts: res.level.matches || {} } : null;
    showMapLevel(res.level);
    renderMapSearchNote();
    // The search changed while the level was loading
    if (scanSearchActive() && uiState.mapMatches?.key !== JSON.stringify(scanSearchDescription())) scheduleScanSearch();
  } catch (err) {
    if (request !== mapLevelRequest) return;
    if (levelId !== 'root') {
      // The level may have emptied (for example after a cleanup): fall back to the top
      await loadMapLevel('root');
    } else {
      showToast(`Could not load the map: ${err.message}`);
    }
  }
}

function reloadMapLevel() {
  return loadMapLevel(uiState.mapLevel?.id || 'root');
}

function showMapLevel(level) {
  uiState.mapLevel = level;
  detailsRequest += 1;
  uiState.selectedNodeId = null;
  uiState.activeTrace = null;
  uiState.hoveredNode = null;
  document.getElementById('graph-hover-tooltip')?.classList.add('hidden');
  loadGraphFromState(level);
  renderMapBreadcrumb();
  const center = uiState.nodes.find((n) => n.pinned);
  if (center && level.parentId) {
    renderNodeInspector(center, null);
  } else {
    document.getElementById('inspector-detail-content').classList.add('hidden');
    document.getElementById('inspector-empty-state').classList.remove('hidden');
  }
}

// Ways to split the scan at the top of the map (see GROUPINGS in src/graph/map-levels.js)
const MAP_GROUPINGS = [
  ['kind', 'Kind'],
  ['risk', 'Cleanup risk'],
  ['origin', 'Origin'],
  ['age', 'Last change'],
  ['type', 'File type'],
  ['extension', 'AI extension']
];

function renderMapBreadcrumb() {
  const nav = document.getElementById('map-breadcrumb');
  const level = uiState.mapLevel;
  if (!nav || !level) return;
  const crumbs = level.breadcrumb
    .map((crumb, i) =>
      i === level.breadcrumb.length - 1
        ? `<span class="crumb current" aria-current="page">${escapeHtml(crumb.title)}</span>`
        : `<button class="crumb" type="button" data-level="${escapeHtml(crumb.id)}">${escapeHtml(crumb.title)}</button>`
    )
    .join('<span class="crumb-sep" aria-hidden="true">/</span>');
  nav.innerHTML = `
    ${level.parentId ? `<button class="crumb-up" type="button" data-level="${escapeHtml(level.parentId)}" title="Up one level (Esc)">←</button>` : ''}
    <div class="crumbs">${crumbs}</div>
    ${level.note ? `<span class="crumb-note">${escapeHtml(level.note)}</span>` : '<span class="crumb-note">Click a mark to open it.</span>'}
    <label class="map-group-by">
      <span>Group by</span>
      <select id="map-group-by" class="filter-select">
        ${MAP_GROUPINGS.filter(([value]) => value !== 'extension' || uiState.activeState?.aiExtensions).map(([value, label]) => `<option value="${value}"${level.grouping === value ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
    </label>
  `;
  nav.querySelectorAll('[data-level]').forEach((btn) => {
    btn.addEventListener('click', () => loadMapLevel(btn.dataset.level));
  });
  nav.querySelector('#map-group-by').addEventListener('change', (e) => {
    loadMapLevel(e.target.value === 'kind' ? 'root' : `root:${e.target.value}`);
  });
}

function loadGraphFromState(graphData) {
  if (!graphData) return;
  uiState.nodes = graphData.nodes.map((n) => ({
    ...n
  }));
  uiState.edges = graphData.edges.map((e) => ({ ...e }));
  uiState.levelLayout = null;
  uiState.marksMoved = false;
  uiState.lastDrawnSignature = null;
  // A level arrives already laid out. Its marks grow out of the middle one, then rest.
  const origin = uiState.nodes.find((n) => n.pinned) || { x: 0, y: 0 };
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const now = performance.now();
  uiState.nodes.forEach((n, i) => {
    n.toX = n.x;
    n.toY = n.y;
    n.enterStart = now + (n.pinned ? 0 : 60 + Math.min(i, 30) * 14);
    n.enter = reduceMotion || n.pinned ? 1 : 0;
    if (!reduceMotion && !n.pinned) {
      n.x = origin.x;
      n.y = origin.y;
    }
  });
  resizeCanvas();
  fitCameraToGraph();
  uiState.fitCameraAtTick = null;
}

// The application's own icon for its node on the map, when the bundle has a readable one.
function loadGraphAppIcon(app) {
  uiState.graphIconApp = app;
  uiState.appIconImage = null;
  uiState.appLogoImage = null;
  if (!app) return;
  // A known logo, tinted to sit on the ink disc, in case the app's own icon cannot be read
  const logo = Icons.logoForApp(app);
  if (logo) {
    const logoImg = new Image();
    logoImg.addEventListener('load', () => {
      if (uiState.graphIconApp !== app) return;
      const tinted = document.createElement('canvas');
      tinted.width = 128;
      tinted.height = 128;
      const tctx = tinted.getContext('2d');
      tctx.drawImage(logoImg, 0, 0, 128, 128);
      tctx.globalCompositeOperation = 'source-in';
      tctx.fillStyle = themeColors().surface;
      tctx.fillRect(0, 0, 128, 128);
      uiState.appLogoImage = tinted;
      uiState.lastDrawnSignature = null;
    });
    logoImg.src = `/logos/${logo}.svg`;
  }
  if (!app.bundlePath || app.isDemoFixture) return;
  const img = new Image();
  img.addEventListener('load', () => {
    if (uiState.graphIconApp !== app) return;
    uiState.appIconImage = img;
    uiState.lastDrawnSignature = null;
  });
  img.src = appIconUrl(app.bundlePath);
}

// A dependency or Git folder measured as a whole, by its exact folder name (node_modules,
// .git, .venv, …): the logo of its tool. Nothing in them is listed. An AI extension's mark on the
// map split by extension gets its logo too, when it has one.
function mapNodeLogo(node) {
  const bucket = node?.metadata?.bucket;
  if (bucket?.grouping === 'extension') return logoFor('forExtension', bucket.key);
  if (!node || !node.metadata?.measuredOnly || !String(node.id || '').startsWith('measured-folder:')) return null;
  const folder = String(node.metadata.path || node.label || '').split(/[\\/]/).filter(Boolean).pop();
  return logoFor('forFolderName', folder);
}

// Logos drawn on the map, tinted in one color. Loaded once per logo and color; the map is
// drawn again when one arrives.
const mapLogoImages = new Map();

/* The icon an installed AI extension carries, drawn as it is. Loaded once per address. */
function mapExtensionIcon(node) {
  const bucket = node?.metadata?.bucket;
  const iconUrl = bucket?.grouping === 'extension' ? extensionIconUrl(bucket.key) : null;
  if (!iconUrl) return null;
  if (!mapLogoImages.has(iconUrl)) {
    mapLogoImages.set(iconUrl, null);
    const img = new Image();
    img.addEventListener('load', () => {
      mapLogoImages.set(iconUrl, img);
      uiState.lastDrawnSignature = null;
    });
    img.src = iconUrl;
  }
  return mapLogoImages.get(iconUrl);
}

function mapLogoImage(slug, color) {
  const src = Logos?.url(slug);
  if (!src) return null;
  const key = `${slug}|${color}`;
  const hit = mapLogoImages.get(key);
  if (hit !== undefined) return hit;
  mapLogoImages.set(key, null);
  const img = new Image();
  img.addEventListener('load', () => {
    const tinted = document.createElement('canvas');
    tinted.width = 96;
    tinted.height = 96;
    const tctx = tinted.getContext('2d');
    tctx.drawImage(img, 0, 0, 96, 96);
    tctx.globalCompositeOperation = 'source-in';
    tctx.fillStyle = color;
    tctx.fillRect(0, 0, 96, 96);
    mapLogoImages.set(key, tinted);
    uiState.lastDrawnSignature = null;
  });
  img.src = src;
  return null;
}

// Glyph color on a risk-colored file mark: dark on amber, light on the others.
function glyphColorOnRisk(risk) {
  return risk === 'REVIEW' ? '#1b1b1a' : '#ffffff';
}

function resizeCanvas() {
  const canvas = document.getElementById('knowledge-graph-canvas');
  const parent = canvas.parentElement;
  if (!parent) return;
  const rect = parent.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(300, rect.width) * dpr;
  canvas.height = Math.max(300, rect.height) * dpr;
}

function isNodeVisibleByFilter(node) {
  // Focus keeps the files linked to the selected one. Marks that stand for many files (the
  // level's centre, kinds, folders, sessions) stay, so the level keeps its shape.
  if (uiState.focusMode && uiState.activeTrace && node.nodeType === 'ARTIFACT' && node.id !== uiState.selectedNodeId) {
    if (!uiState.activeTrace.highlightedNodeIds.includes(node.id)) {
      return false;
    }
  }

  if (!scanSearchActive() || node.pinned) return true;
  // A mark stays while a file it stands for matches; the backend counts them for the open level.
  // Until its answer is there the level is shown as it is
  const found = uiState.mapMatches;
  if (!found || found.levelId !== uiState.mapLevel?.id || found.counts[node.id]) return true;
  // Searched by name alone, a kind, folder or session of that name stays too
  if (uiState.filterRisk !== 'ALL' || uiState.filterConfidence !== 'ALL') return false;
  const name = foldText(node.label || '').text;
  return wordsOf(uiState.searchQuery).every((w) => name.includes(w));
}

/** Centers and scales the map so every visible item fits inside the canvas. */
function fitCameraToGraph() {
  const canvas = document.getElementById('knowledge-graph-canvas');
  const nodes = uiState.nodes.filter(isNodeVisibleByFilter);
  if (!canvas || nodes.length === 0) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;

  // A whole level is placed for the window's size, also the marks a filter leaves out for now;
  // marks the user moved stay where they are
  if (!uiState.marksMoved) {
    const fits = uiState.levelLayout && uiState.levelLayout.width === rect.width && uiState.levelLayout.height === rect.height;
    if (!fits) uiState.levelLayout = layOutLevel(rect);
    if (uiState.levelLayout) {
      uiState.camera = { ...uiState.levelLayout.camera };
      uiState.lastDrawnSignature = null;
      return;
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of nodes) {
    // Marks that are still animating in are measured where they will come to rest
    const x = n.toX ?? n.x;
    const y = n.toY ?? n.y;
    minX = Math.min(minX, x - n.radius - 60);
    maxX = Math.max(maxX, x + n.radius + 60);
    minY = Math.min(minY, y - n.radius - 40);
    maxY = Math.max(maxY, y + n.radius + 46);
  }
  const scale = Math.min(
    (rect.width - 96) / Math.max(1, maxX - minX),
    (rect.height - 120) / Math.max(1, maxY - minY),
    1.1
  );
  const fitted = Math.max(MIN_ZOOM, scale);
  uiState.camera = {
    scale: fitted,
    x: -((minX + maxX) / 2) * fitted,
    y: -((minY + maxY) / 2) * fitted - 10
  };
}

const ENTER_MS = 420;

// Moves entering marks from the middle to their place with an ease-out.
function stepEntrance() {
  const now = performance.now();
  for (const n of uiState.nodes) {
    if (n.enter >= 1 || n.toX === undefined) continue;
    const t = Math.max(0, Math.min(1, (now - n.enterStart) / ENTER_MS));
    const eased = 1 - Math.pow(1 - t, 3);
    const origin = uiState.nodes.find((m) => m.pinned) || { x: 0, y: 0 };
    n.enter = eased;
    n.x = origin.x + (n.toX - origin.x) * eased;
    n.y = origin.y + (n.toY - origin.y) * eased;
  }
}

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;

// Everything a drawn frame depends on, apart from node positions while the layout moves.
function mapSignature() {
  const cam = uiState.camera;
  const canvas = document.getElementById('knowledge-graph-canvas');
  return [
    uiState.nodes.length,
    uiState.mapLevel?.id,
    cam.x.toFixed(1),
    cam.y.toFixed(1),
    cam.scale.toFixed(4),
    uiState.hoveredNode?.id,
    uiState.selectedNodeId,
    uiState.selectedArtifactIds.size,
    uiState.activeTrace ? uiState.activeTrace.highlightedNodeIds?.length : -1,
    uiState.searchQuery,
    uiState.filterRisk,
    uiState.filterConfidence,
    uiState.mapMatches?.key,
    uiState.focusMode,
    canvas ? `${canvas.width}x${canvas.height}` : '',
    cachedThemeColors ? 1 : 0,
    uiState.appIconImage ? 1 : 0,
    uiState.appLogoImage ? 1 : 0
  ].join('|');
}

function renderGraphCanvas() {
  uiState.animTick += 1;
  if (uiState.fitCameraAtTick && uiState.animTick >= uiState.fitCameraAtTick && uiState.activeTab === 'graph') {
    uiState.fitCameraAtTick = null;
    fitCameraToGraph();
  }
  if (uiState.activeTab === 'graph' && uiState.nodes.length > 0) {
    // Marks grow into their places, then rest; dragging moves only the mark that is held. A
    // map at rest is only redrawn when something it shows has changed.
    // (also after a tab was open meanwhile: until every mark has arrived)
    const entering = uiState.nodes.some((n) => n.enter < 1);
    if (entering) {
      stepEntrance();
    }
    const moving = entering || uiState.draggingNode;
    const signature = mapSignature();
    if (moving || signature !== uiState.lastDrawnSignature) {
      uiState.lastDrawnSignature = signature;
      drawGraph();
    }
  }
  requestAnimationFrame(renderGraphCanvas);
}

// Marks keep a minimum on-screen size so the glyph inside stays readable when zoomed out.
function minScreenRadius(node) {
  return node.nodeType === 'AI_APPLICATION' ? 14 : node.nodeType === 'ARTIFACT' ? 8 : node.nodeType === 'OPERATION' ? 0 : 11;
}

/** The lines under a mark, in screen pixels: its name, then its files and size. `base` is measured from the mark's edge. */
function mapLabelLines(node, withTotals = true, maxLength = uiState.levelLayout?.maxLabel) {
  const isApp = node.nodeType === 'AI_APPLICATION';
  const size = isApp ? 12 : 11;
  const summary = node.nodeType !== 'ARTIFACT' ? node.metadata?.summary : null;
  const bar = summary ? 9 : 0;
  const lines = [{ text: shortLabel(node.label, maxLength), size, weight: isApp ? '600 ' : '', base: 3 + size + bar, quiet: false }];
  if (summary && withTotals) {
    // While searching or filtering, how many of its files match
    const found = scanSearchActive() && uiState.mapMatches?.levelId === uiState.mapLevel?.id ? uiState.mapMatches.counts[node.id] : 0;
    lines.push({ text: found && !node.pinned ? `${found.toLocaleString('en-US')} of ${pluralize(summary.artifactCount, 'file')}` : totalsLine(summary.artifactCount, summary.bytes, summary.measuredBytes), size: 10, weight: '', base: 17 + size + bar, quiet: true });
  }
  return lines;
}

/** A line's width in screen pixels, at the size it is drawn: a font spaces its letters by size. */
function lineWidth(ctx, line) {
  ctx.font = `${line.weight}${line.size}px -apple-system, sans-serif`;
  return ctx.measureText(line.text).width;
}

/** Places the level's marks for the window as it is now, so that no label lies on another. */
function layOutLevel(rect) {
  // Measured on the map's own canvas: its letter spacing comes from the page's styles
  const ctx = document.getElementById('knowledge-graph-canvas').getContext('2d');
  const files = uiState.nodes.filter((n) => n.nodeType === 'ARTIFACT').length;
  const marksWith = ({ withTotals, maxLabel }) => uiState.nodes.map((n) => {
    const lines = n.nodeType === 'ARTIFACT' && files > 14 ? [] : mapLabelLines(n, withTotals, maxLabel);
    const widths = lines.map((l) => lineWidth(ctx, l));
    return { id: n.id, radius: n.radius, minRadius: minScreenRadius(n), pinned: n.pinned, labelWidth: Math.max(0, ...widths), labelHeight: lines.length ? lines[lines.length - 1].base + 3 : 0 };
  });
  // Clear of the path above the map and the legend below it
  const area = { width: rect.width - 32, height: rect.height - 120 };
  // Too many for this window: room for the names comes first, then for the start and end of them
  let placed = null;
  let maxLabel;
  for (const labels of [{ withTotals: true, maxLabel: 34 }, { withTotals: false, maxLabel: 34 }, { withTotals: false, maxLabel: 24 }, { withTotals: false, maxLabel: 16 }]) {
    placed = placeMarks(marksWith(labels), area);
    maxLabel = labels.maxLabel;
    if (!placed || placed.overlaps === 0) break;
  }
  if (!placed) return null;
  for (const n of uiState.nodes) {
    const at = placed.positions.get(n.id);
    n.toX = at.x;
    n.toY = at.y;
    if ((n.enter ?? 1) >= 1) {
      n.x = at.x;
      n.y = at.y;
    }
  }
  return { width: rect.width, height: rect.height, maxLabel, camera: { scale: placed.zoom, x: 0, y: 0 } };
}

/**
 * Map drawing. Color means cleanup risk and nothing else: files are filled with their risk
 * color, everything structural (app, folders, sessions, tool calls) is drawn in neutral ink.
 * Line style shows how a link is known: solid = recorded, dashed = likely, dotted = unknown.
 */
function drawGraph() {
  const canvas = document.getElementById('knowledge-graph-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.width / dpr;
  const height = canvas.height / dpr;
  const colors = themeColors();

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const visibleNodeIds = new Set(
    uiState.nodes.filter(isNodeVisibleByFilter).map((n) => n.id)
  );
  const nodeMap = new Map(uiState.nodes.map((n) => [n.id, n]));

  const highlightedNodes = uiState.activeTrace
    ? new Set(uiState.activeTrace.highlightedNodeIds)
    : null;
  const highlightedEdges = uiState.activeTrace
    ? new Set(uiState.activeTrace.highlightedEdgeIds)
    : null;

  ctx.translate(width / 2 + uiState.camera.x, height / 2 + uiState.camera.y);
  ctx.scale(uiState.camera.scale, uiState.camera.scale);

  // Links
  for (const edge of uiState.edges) {
    if (!visibleNodeIds.has(edge.sourceId) || !visibleNodeIds.has(edge.targetId)) {
      continue;
    }
    const source = nodeMap.get(edge.sourceId);
    const target = nodeMap.get(edge.targetId);
    if (!source || !target) continue;

    const isHighlighted = highlightedEdges ? highlightedEdges.has(edge.id) : false;
    const isDimmed = highlightedEdges && !isHighlighted;

    ctx.save();
    ctx.globalAlpha =
      (isDimmed ? 0.1 : isHighlighted ? 1 : 0.4) * Math.min(source.enter ?? 1, target.enter ?? 1);
    ctx.strokeStyle = isHighlighted ? colors.ink : colors.ink3;
    ctx.lineWidth = isHighlighted ? 1.6 : 1;
    ctx.setLineDash(
      edge.confidence === 'VERIFIED' ? [] : edge.confidence === 'INFERRED' ? [6, 4] : [1.5, 4]
    );
    ctx.beginPath();
    ctx.moveTo(source.x, source.y);
    ctx.lineTo(target.x, target.y);
    ctx.stroke();

    if (isHighlighted) {
      ctx.setLineDash([]);
      ctx.font = `${10 / uiState.camera.scale}px -apple-system, sans-serif`;
      ctx.fillStyle = colors.ink2;
      ctx.textAlign = 'center';
      ctx.fillText(
        String(edge.edgeType || '').replace(/_/g, ' ').toLowerCase(),
        (source.x + target.x) / 2,
        (source.y + target.y) / 2 - 5
      );
    }
    ctx.restore();
  }

  // Items
  const showFileLabels =
    uiState.camera.scale >= 0.95 || uiState.nodes.filter((n) => n.nodeType === 'ARTIFACT').length <= 14;
  const marks = [];
  for (const node of uiState.nodes) {
    if (!visibleNodeIds.has(node.id)) continue;

    const isSelected =
      uiState.selectedNodeId === node.id || uiState.selectedArtifactIds.has(node.id);
    const isHighlighted = highlightedNodes ? highlightedNodes.has(node.id) : true;
    const isDimmed = highlightedNodes && !isHighlighted;
    const isFile = node.nodeType === 'ARTIFACT';
    const r = Math.max(node.radius, minScreenRadius(node) / uiState.camera.scale);

    ctx.save();
    ctx.globalAlpha = (isDimmed ? 0.15 : 1) * (node.enter ?? 1);

    if (isSelected) {
      ctx.beginPath();
      ctx.arc(node.x, node.y, r + 5, 0, Math.PI * 2);
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (isFile && node.metadata?.sessionIds?.length > 1) {
      // Shared by more than one session
      ctx.beginPath();
      ctx.arc(node.x, node.y, r + 4, 0, Math.PI * 2);
      ctx.strokeStyle = colors.ink3;
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.beginPath();
    const isSquare =
      node.nodeType === 'WORKSPACE' || node.nodeType === 'ARTIFACT_GROUP' || node.nodeType === 'FOLDER';
    if (isSquare) {
      ctx.roundRect(node.x - r, node.y - r, r * 2, r * 2, 5);
    } else {
      ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
    }

    const isHollow =
      isSquare || node.nodeType === 'UNKNOWN_ORIGIN' || node.nodeType === 'OPERATION';
    if (isHollow) {
      ctx.fillStyle = colors.surface;
      ctx.fill();
      ctx.strokeStyle = node.nodeType === 'WORKSPACE' ? colors.ink : colors.ink3;
      ctx.lineWidth = 1.5;
      if (node.nodeType === 'UNKNOWN_ORIGIN') ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = isFile
        ? colors[node.riskCategory] || colors.PROTECTED
        : node.nodeType === 'AI_APPLICATION'
          ? uiState.appIconImage
            ? colors.surface
            : colors.ink
          : node.nodeType === 'SESSION'
            ? colors.ink2
            : colors.ink3;
      ctx.fill();
      // Surface-colored ring keeps overlapping marks separate
      ctx.strokeStyle = colors.surface;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Glyph inside the mark. Skipped when the mark is too small on screen to read.
    if (Icons && r * uiState.camera.scale >= 6) {
      const isApp = node.nodeType === 'AI_APPLICATION';
      // A measured dependency or Git folder shows its tool's logo, in the color its glyph would have
      const ownIcon = !isApp && !isFile ? mapExtensionIcon(node) : null;
      const logoImage = !isApp && !isFile && !ownIcon ? mapLogoImage(mapNodeLogo(node), isHollow ? colors.ink2 : colors.surface) : null;
      if (isApp && uiState.appIconImage) {
        const side = r * 2.1;
        ctx.drawImage(uiState.appIconImage, node.x - side / 2, node.y - side / 2, side, side);
      } else if (isApp && uiState.appLogoImage) {
        const side = r * 1.15;
        ctx.drawImage(uiState.appLogoImage, node.x - side / 2, node.y - side / 2, side, side);
      } else if (ownIcon) {
        const side = r * 1.1;
        ctx.drawImage(ownIcon, node.x - side / 2, node.y - side / 2, side, side);
      } else if (logoImage) {
        const side = r * 0.8;
        ctx.drawImage(logoImage, node.x - side / 2, node.y - side / 2, side, side);
      } else {
        const glyphColor = isFile
          ? glyphColorOnRisk(node.riskCategory)
          : isHollow
            ? node.nodeType === 'WORKSPACE'
              ? colors.ink
              : colors.ink2
            : colors.surface;
        ctx.setLineDash([]);
        Icons.draw(ctx, Icons.forNode(node), node.x, node.y, r * (isFile ? 1.2 : 1.1), glyphColor);
      }
    }

    ctx.restore();
    marks.push({ node, r, isFile, isSelected, isHighlighted, isDimmed });
  }

  // Labels last, so no mark lies on one. They keep a constant on-screen size at any zoom, so
  // zoomed out they may meet: then the one that matters less gives way
  const px = 1 / uiState.camera.scale;
  const taken = marks.map(({ node, r }) => ({ node, left: node.x - r, right: node.x + r, top: node.y - r, bottom: node.y + r }));
  const isFree = (box, node) =>
    taken.every((t) => t.node === node || box.right <= t.left || box.left >= t.right || box.bottom <= t.top || box.top >= t.bottom);
  const weight = (m) =>
    (uiState.hoveredNode === m.node ? 8 : 0) + (m.isSelected ? 4 : 0) + (m.node.nodeType === 'AI_APPLICATION' ? 2 : 0) + (m.isFile ? 0 : 1);
  const bytesOf = (m) => (m.node.metadata?.summary ? m.node.metadata.summary.bytes + (m.node.metadata.summary.measuredBytes || 0) : m.node.sizeBytes) || 0;
  marks.sort((a, b) => weight(b) - weight(a) || bytesOf(b) - bytesOf(a));
  // Every name first, then the totals where there is still room
  for (const pass of [0, 1]) for (const mark of marks) {
    const { node, r, isFile, isSelected, isHighlighted, isDimmed } = mark;
    const isStructural = !isFile && node.nodeType !== 'OPERATION';
    const isHovered = uiState.hoveredNode === node;
    const showLabel = isStructural || isSelected || isHovered || (highlightedNodes && isHighlighted) || showFileLabels;
    if (!showLabel) continue;
    const line = mapLabelLines(node, isStructural || isSelected)[pass];
    if (!line || (pass === 1 && !mark.named)) continue;
    ctx.save();
    ctx.globalAlpha = (isDimmed ? 0.15 : 1) * (node.enter ?? 1);
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    const summary = !isFile ? node.metadata?.summary : null;
    // Kinds, sessions and folders carry a thin bar with their share of each risk level
    if (pass === 0 && summary && summary.artifactCount > 0) {
      const barWidth = Math.max(r * 2, 44 * px);
      let x = node.x - barWidth / 2;
      for (const risk of ['LOW', 'REVIEW', 'HIGH', 'PROTECTED']) {
        const share = (summary.riskCounts?.[risk] || 0) / summary.artifactCount;
        if (share <= 0) continue;
        ctx.fillStyle = colors[risk];
        ctx.fillRect(x, node.y + r + 5 * px, Math.max(px, barWidth * share - px), 3 * px);
        x += barWidth * share;
      }
    }
    const half = (lineWidth(ctx, line) * px) / 2;
    const base = node.y + r + line.base * px;
    const box = { node, left: node.x - half, right: node.x + half, top: base - line.size * px, bottom: base + 2 * px };
    if (!isFree(box, node) && !isHovered && !isSelected) {
      ctx.restore();
      continue;
    }
    if (pass === 0) mark.named = true;
    taken.push(box);
    // In screen pixels, as measured. The links pass behind the letters, not through them
    ctx.translate(node.x, base);
    ctx.scale(px, px);
    ctx.strokeStyle = colors.surface;
    ctx.lineWidth = 4;
    ctx.strokeText(line.text, 0, 0);
    ctx.fillStyle = line.quiet ? colors.ink3 : isStructural || isSelected ? colors.ink : colors.ink2;
    ctx.fillText(line.text, 0, 0);
    ctx.restore();
  }

  ctx.restore();
}

function screenToWorld(clientX, clientY) {
  const canvas = document.getElementById('knowledge-graph-canvas');
  const rect = canvas.getBoundingClientRect();
  const cx = clientX - rect.left - rect.width / 2 - uiState.camera.x;
  const cy = clientY - rect.top - rect.height / 2 - uiState.camera.y;
  return {
    x: cx / uiState.camera.scale,
    y: cy / uiState.camera.scale
  };
}

/** The mark at a place: as large as it is drawn, and the nearest where two meet. */
function findNodeAtWorld(wx, wy) {
  const { scale } = uiState.camera;
  let best = null;
  let least = 1;
  for (const n of uiState.nodes) {
    if (!isNodeVisibleByFilter(n)) continue;
    const near = Math.hypot(wx - n.x, wy - n.y) / (Math.max(n.radius, minScreenRadius(n) / scale) + 5 / scale);
    if (near <= least) {
      best = n;
      least = near;
    }
  }
  return best;
}

function initGraphCanvas() {
  const canvas = document.getElementById('knowledge-graph-canvas');
  const tooltip = document.getElementById('graph-hover-tooltip');

  // The map's room changes with the window and with the notices above it. An untouched map is
  // placed again for its new size; one the user zoomed or moved stays as they left it
  new ResizeObserver(() => {
    const layout = uiState.levelLayout;
    const cam = uiState.camera;
    const untouched = !layout || (cam.scale === layout.camera.scale && cam.x === layout.camera.x && cam.y === layout.camera.y);
    resizeCanvas();
    if (uiState.nodes.length > 0 && !uiState.marksMoved && untouched) fitCameraToGraph();
    uiState.lastDrawnSignature = null;
  }).observe(canvas.parentElement);

  let pointerDownPos = { x: 0, y: 0 };
  let pressed = false;
  const hideTooltip = () => {
    uiState.hoveredNode = null;
    tooltip.classList.add('hidden');
  };
  canvas.addEventListener('mouseleave', hideTooltip);

  canvas.addEventListener('mousedown', (e) => {
    // The main button only: a right click opens nothing
    if (e.button !== 0) return;
    pressed = true;
    pointerDownPos = { x: e.clientX, y: e.clientY };
    const world = screenToWorld(e.clientX, e.clientY);
    const hit = findNodeAtWorld(world.x, world.y);

    if (hit) {
      uiState.draggingNode = hit;
    } else {
      uiState.isPanning = true;
      uiState.fitCameraAtTick = null;
      uiState.panStart = {
        x: e.clientX - uiState.camera.x,
        y: e.clientY - uiState.camera.y
      };
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (uiState.draggingNode) {
      const world = screenToWorld(e.clientX, e.clientY);
      uiState.draggingNode.x = world.x;
      uiState.draggingNode.y = world.y;
      // Clicking with a trembling hand is not moving a mark
      if (Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 4) {
        uiState.marksMoved = true;
        hideTooltip();
      }
      return;
    }

    if (uiState.isPanning) {
      uiState.camera.x = e.clientX - uiState.panStart.x;
      uiState.camera.y = e.clientY - uiState.panStart.y;
      return;
    }

    if (e.target === canvas) {
      const world = screenToWorld(e.clientX, e.clientY);
      const hit = findNodeAtWorld(world.x, world.y);
      uiState.hoveredNode = hit;
      if (hit) {
        const rect = canvas.getBoundingClientRect();
        tooltip.classList.remove('hidden');
        const tooltipMeta = [
          NODE_TYPE_LABELS[hit.nodeType] || sentenceCase(hit.nodeType),
          hit.nodeType === 'ARTIFACT' ? RISK_LABELS[hit.riskCategory] : null,
          hit.sizeBytes ? formatBytes(hit.sizeBytes) : null,
          hit.metadata?.session?.endedAt ? `last active ${formatDate(hit.metadata.session.endedAt)}` : null,
          hit.metadata?.cost ? `cost at least ${formatBytes(hit.metadata.cost.costBytes)}` : null
        ].filter(Boolean);
        const firstPrompt = hit.metadata?.firstPrompt;
        tooltip.innerHTML = `
          <div>${escapeHtml(hit.label)}</div>
          <div class="tooltip-meta">${escapeHtml(tooltipMeta.join(' · '))}</div>
          ${firstPrompt && firstPrompt !== hit.label ? `<div class="tooltip-prompt">${escapeHtml(firstPrompt)}</div>` : ''}
        `;
        // Beside the pointer, and inside the map also at its edges
        const beside = (at, size, room) => Math.max(12, at + 14 + size > room - 12 ? Math.min(at - 14 - size, room - 12 - size) : at + 14);
        tooltip.style.left = '0px';
        tooltip.style.left = `${beside(e.clientX - rect.left, tooltip.offsetWidth, rect.width)}px`;
        tooltip.style.top = `${beside(e.clientY - rect.top, tooltip.offsetHeight, rect.height)}px`;
      } else {
        tooltip.classList.add('hidden');
      }
    }
  });

  window.addEventListener('mouseup', async (e) => {
    if (e.button !== 0 || !pressed) return;
    pressed = false;
    uiState.draggingNode = null;
    uiState.isPanning = false;
    const movedDist = Math.hypot(
      e.clientX - pointerDownPos.x,
      e.clientY - pointerDownPos.y
    );

    if (movedDist < 6 && e.target === canvas) {
      const world = screenToWorld(e.clientX, e.clientY);
      const hit = findNodeAtWorld(world.x, world.y);
      // Shift, or Command on a Mac and Ctrl on Windows, adds to the selection
      const several = e.shiftKey || e.metaKey || e.ctrlKey;
      if (hit && hit.drillId && !several) {
        await loadMapLevel(hit.drillId);
      } else if (hit) {
        await selectNodeInGraph(hit, several, several);
      } else {
        clearNodeSelection();
      }
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      uiState.fitCameraAtTick = null;
      // Proportional to the scroll distance, so trackpads and pinch zoom feel even, and
      // anchored on the pointer so the point under it stays put.
      const step = Math.max(-0.5, Math.min(0.5, -e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)));
      const cam = uiState.camera;
      const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.scale * Math.exp(step)));
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left - rect.width / 2;
      const sy = e.clientY - rect.top - rect.height / 2;
      const wx = (sx - cam.x) / cam.scale;
      const wy = (sy - cam.y) / cam.scale;
      cam.scale = next;
      cam.x = sx - wx * next;
      cam.y = sy - wy * next;
    },
    { passive: false }
  );

  requestAnimationFrame(renderGraphCanvas);
}

// Only the details asked for last are shown
let detailsRequest = 0;
/** @param {boolean} takesOut a selected file is taken out of the selection again */
async function selectNodeInGraph(node, multiSelect = false, takesOut = false) {
  showDetailsBeside(true);
  const request = ++detailsRequest;
  if (takesOut && uiState.selectedArtifactIds.delete(node.id)) {
    if (uiState.selectedNodeId === node.id) {
      showDetailsBeside(false);
      uiState.selectedNodeId = null;
      uiState.activeTrace = null;
      document.getElementById('inspector-detail-content').classList.add('hidden');
      document.getElementById('inspector-empty-state').classList.remove('hidden');
    }
    updateContextualToolbar();
    return;
  }
  uiState.selectedNodeId = node.id;

  if (node.nodeType === 'ARTIFACT') {
    if (!multiSelect) {
      uiState.selectedArtifactIds.clear();
    }
    uiState.selectedArtifactIds.add(node.id);
  } else if (!multiSelect) {
    uiState.selectedArtifactIds.clear();
  }
  updateContextualToolbar();

  // Marks that stand for many files (kinds, folders, measured folders) have no trace of
  // their own; their details are already on the mark
  if (node.metadata?.summary && node.nodeType !== 'ARTIFACT') {
    uiState.activeTrace = null;
    renderNodeInspector(node, null);
    return;
  }

  try {
    const res = await apiRequest('/api/graph/trace', 'POST', { nodeId: node.id });
    if (request !== detailsRequest) return;
    uiState.activeTrace = res.trace;
    uiState.lastDrawnSignature = null;
    renderNodeInspector(node, res.trace, res.decision);
  } catch (err) {
    if (request !== detailsRequest) return;
    showToast(`Could not load details: ${err.message}`);
  }
}

function clearNodeSelection() {
  showDetailsBeside(false);
  detailsRequest += 1;
  uiState.selectedNodeId = null;
  uiState.selectedArtifactIds.clear();
  uiState.activeTrace = null;
  uiState.focusMode = false;
  document.getElementById('toggle-focus-mode-btn').classList.remove('active');
  document.getElementById('inspector-detail-content').classList.add('hidden');
  document.getElementById('inspector-empty-state').classList.remove('hidden');
  updateContextualToolbar();
}

/* =========================================================================
   PROVENANCE & EVIDENCE INSPECTOR (Sections 5, 7, 8, 9)
   ========================================================================= */

// Totals for the finished scan. Sizes are physical (hardlinked data counted once) and come
// from the server.
/* Everything the scan found: listed files plus folders and files that were measured as a
   whole (dependency and Git folders, and files past the file limit). */
function scanTotalBytes(scan) {
  return (scan?.totalPhysicalBytes || 0) + (scan?.measuredPhysicalBytes || 0);
}

/* Listed files and their size, then what measured folders add. The header and the map's
   root mark both read this way, from the same totals (graph/scan-totals.js), so they match. */
function totalsLine(fileCount, listedBytes, measuredBytes) {
  return `${pluralize(Number(fileCount || 0), 'file')} · ${formatBytes(listedBytes || 0)}${
    measuredBytes > 0 ? ` + ${formatBytes(measuredBytes)} measured` : ''
  }`;
}

/* What is still in place of the files the scan listed (`totals`, graph/scan-totals.js) */
function scanTotalsLine(state) {
  const totals = state?.totals;
  return totalsLine(totals?.fileCount, totals?.listedBytes, totals?.measuredBytes);
}

/* Once files were moved, the totals are no longer what the scan found: say both. */
function movedSinceScanNote(scan, totals) {
  if (!totals.movedCount) return '';
  const found = totalsLine(scan?.discoveredArtifactCount, scan?.totalPhysicalBytes, scan?.measuredPhysicalBytes);
  return `<div class="inspector-note">Without the ${pluralize(totals.movedCount, 'file')} you moved to the Quarantine since. The scan found ${escapeHtml(found)}.</div>`;
}

function summarizeScan() {
  const g = uiState.activeState?.graph;
  if (!g) return null;
  const tm = g.treemap || {};
  const totals = uiState.activeState.totals || {};
  // Counts cover every file in the scan, including files that have no mark on the map.
  const countByRisk = { LOW: 0, REVIEW: 0, HIGH: 0, PROTECTED: 0, ...(g.stats.riskCounts || {}) };
  const largest = g.stats.largestArtifact
    ? { label: g.stats.largestArtifact.name, sizeBytes: g.stats.largestArtifact.sizeBytes }
    : null;
  return {
    fileCount: totals.fileCount || 0,
    // The risk bar covers listed files; measured folders have no risk of their own
    totalBytes: totals.listedBytes || 0,
    allBytes: (totals.listedBytes || 0) + (totals.measuredBytes || 0),
    measuredFileCount: totals.measuredFileCount || 0,
    movedNote: movedSinceScanNote(uiState.activeState.scan, totals),
    risks: [
      { key: 'LOW', count: countByRisk.LOW, bytes: tm.reclaimablePhysicalBytes || 0 },
      { key: 'REVIEW', count: countByRisk.REVIEW, bytes: tm.reviewPhysicalBytes || 0 },
      { key: 'HIGH', count: countByRisk.HIGH, bytes: tm.highRiskPhysicalBytes || 0 },
      { key: 'PROTECTED', count: countByRisk.PROTECTED, bytes: tm.protectedOrUncertainPhysicalBytes ?? null }
    ],
    origins: [
      { key: 'VERIFIED', label: 'Recorded by a session', count: g.stats.verifiedArtifactCount },
      { key: 'INFERRED', label: 'Likely from this app', count: g.stats.inferredArtifactCount },
      ...(g.stats.unknownInProjectsCount > 0
        ? [
            { key: 'UNKNOWN', label: 'Unknown, in your project folders', count: g.stats.unknownInProjectsCount },
            { key: 'UNKNOWN', label: 'Unknown, elsewhere', count: g.stats.unknownArtifactCount - g.stats.unknownInProjectsCount }
          ].filter((o) => o.count > 0)
        : [{ key: 'UNKNOWN', label: 'Unknown origin', count: g.stats.unknownArtifactCount }])
    ],
    kinds: [...(tm.byGroup || [])].sort((x, y) => y.bytes - x.bytes),
    sessionCount: g.stats.sessionCount || 0,
    largest
  };
}

// Listed files plus measured dependency folders that commands named as their output
function likelyPart(listed, measured) {
  return {
    count: (listed?.count || 0) + (measured?.count || 0),
    bytes: (listed?.bytes || 0) + (measured?.bytes || 0)
  };
}

// How much of the listed files can be traced to a session, and so to the prompt that started it
function traceTotalsHtml(costs) {
  if (!costs || !costs.totals || (uiState.activeState?.graph?.stats?.sessionCount || 0) === 0) return '';
  const t = costs.totals;
  const row = (label, part) =>
    part.count > 0
      ? `<div class="kv-item"><span class="kv-key">${escapeHtml(label)}</span><span class="kv-val">${pluralize(part.count, 'file')} · ${formatBytes(part.bytes)}</span></div>`
      : '';
  return `
    <div class="inspector-section">
      <div class="inspector-section-title">Traced to a prompt</div>
      <div class="kv-list">
        ${row('From a session', t.traced)}
        ${row("Likely from a session's commands", likelyPart(t.likely, t.likelyMeasured))}
        ${row('The app as a whole', t.appWide)}
        ${row('Your project files', t.projects)}
      </div>
      <div class="inspector-note">Open Sessions on the map: each is named by the prompt that started it and shows what it cost. Caches, updates and plug-ins belong to the app as a whole, not to one prompt.</div>
    </div>`;
}

// Lines for what was measured but not listed, so the parts add up to the total. With the
// made-with split, measured dependency folders are counted in its rows instead.
function measuredRows(scan, { withBulk = true } = {}) {
  const rows = [];
  const bulkBytes = (scan?.measuredPhysicalBytes || 0) - (scan?.overflow?.physicalBytes || 0);
  const bulkFiles = (scan?.measuredFileCount || 0) - (scan?.overflow?.fileCount || 0);
  if (withBulk && scan?.bulkFolderCount > 0) {
    rows.push(`<div class="kv-item"><span class="kv-key">Dependency and Git folders, measured</span><span class="kv-val">${pluralize(bulkFiles, 'file')} · ${formatBytes(bulkBytes)}</span></div>`);
  }
  if (scan?.overflow?.fileCount > 0) {
    rows.push(`<div class="kv-item"><span class="kv-key">Past the file limit, measured</span><span class="kv-val">${pluralize(scan.overflow.fileCount, 'file')} · ${formatBytes(scan.overflow.physicalBytes)}</span></div>`);
  }
  return rows.join('');
}

// One sentence on what the scan counted inside project folders
function scopeNote(scan) {
  const scope = scan?.scope || {};
  const leftOut = (scope.projectFoldersLeftOut || []).length;
  if (scope.projectFolders) {
    return `Project folders are counted in full${
      scope.dependencyFolders ? ', with dependency and Git folders' : ', without dependency and Git folders'
    }.${leftOut > 0 ? ` ${pluralize(leftOut, 'folder')} too broad to walk (such as the home folder or Documents) ${leftOut === 1 ? 'was' : 'were'} left out.` : ''} They hold your own work.`;
  }
  return "Project folders are your own work. Only files a session's tool calls named are counted there, so this total is smaller than the folders themselves.";
}

/* Where the scan's files came from: made with the app (recorded by write tool calls, or likely
   from commands its sessions ran), the app's own folders, and project folders, which are the
   user's own and not counted as made by the app. The rows add up to the scan's total. */
function madeWithHtml(m) {
  const appName = uiState.activeState.application?.name || 'the app';
  const scan = uiState.activeState.scan;
  // Each part stays on one line; what does not fit goes below it
  const part = (text) => `<span class="kv-part">${text}</span>`;
  const size = (count, bytes) => part(`${pluralize(count, 'file')} · ${formatBytes(bytes)}`);
  const measured = (bytes) => (bytes > 0 ? ` ${part(`(${formatBytes(bytes)} measured)`)}` : '');
  const likelyCount = m.likely.count + (m.likely.measuredFileCount || 0);
  const likelyBytes = m.likely.bytes + (m.likely.measuredBytes || 0);
  const projectCount = m.projects.count + (m.projects.measuredFileCount || 0);
  const projectBytes = m.projects.bytes + (m.projects.measuredBytes || 0);
  // Records that are only recognised link no file (AGENTS.md rule 3): a zero would read as "it wrote nothing"
  const sessions = uiState.activeState.graph?.stats?.sessionCount || 0;
  const uncounted = m.recorded.count === 0 && likelyCount === 0 && sessions > 0 && scan.recognisedSessionCount >= sessions;
  return `<div class="inspector-section">
      <div class="inspector-section-title">Where it is</div>
      <div class="kv-list">
        ${uncounted ? `<div class="kv-item"><span class="kv-key">Made with ${escapeHtml(appName)}</span><span class="kv-val">Not counted</span></div>` : `<div class="kv-item" title="Recorded: files a write tool call of a session names. Likely: files and folders a command a session ran names as its output, such as installs, builds and redirected output."><span class="kv-key">Made with ${escapeHtml(appName)}</span><span class="kv-val">${part(`${formatBytes(m.recorded.bytes)} recorded`)} ${part(`+ ${formatBytes(likelyBytes)} likely`)}</span></div>
        <div class="kv-item"><span class="kv-key kv-sub">Recorded by its tool calls</span><span class="kv-val">${size(m.recorded.count, m.recorded.bytes)}</span></div>
        <div class="kv-item"><span class="kv-key kv-sub">Likely, from commands it ran</span><span class="kv-val">${size(likelyCount, likelyBytes)}${measured(m.likely.measuredBytes)}</span></div>`}
        <div class="kv-item"><span class="kv-key">${escapeHtml(appName)}'s own folders</span><span class="kv-val">${size(m.appData.count, m.appData.bytes)}</span></div>
        <div class="kv-item" title="Your own work. Files here are not counted as made by ${escapeHtml(appName)} unless a session named them."><span class="kv-key">Your project folders</span><span class="kv-val">${size(projectCount, projectBytes)}${measured(m.projects.measuredBytes)}</span></div>
        ${measuredRows(scan, { withBulk: false })}
      </div>
      <div class="inspector-note">${uncounted ? `The records ${escapeHtml(appName)} keeps are recognised, not verified, so the files they name are not counted here. Wrapped and Network show them.` : `Made with ${escapeHtml(appName)} is a lower bound: a command counts only when it names what it makes, and likely is inferred, never recorded. Files in your project folders are not counted as made by it.`} ${escapeHtml(uncounted && !scan?.scope?.projectFolders ? 'Project folders are your own work.' : scopeNote(scan))} <button id="scope-open-permissions-btn" class="link-btn" type="button">Change under Permissions</button></div>
    </div>`;
}

function renderGlobalInspectorSummary() {
  const box = document.getElementById('inspector-global-stats');
  const sum = summarizeScan();
  if (!sum) return;
  const g = uiState.activeState.graph;

  const share = (bytes) => (sum.totalBytes > 0 ? Math.max(0, (bytes / sum.totalBytes) * 100) : 0);
  const riskRows = sum.risks
    .map(
      (r) => `
        <div class="kv-item">
          <span class="kv-key"><span class="legend-dot ${RISK_DOT_CLASS[r.key]}"></span>${escapeHtml(RISK_LABELS[r.key])}</span>
          <span class="kv-val">${pluralize(r.count, 'file')}${r.bytes === null ? '' : ` · ${formatBytes(r.bytes)}`}</span>
        </div>`
    )
    .join('');
  const originRows = sum.origins
    .map(
      (o) => `
        <div class="kv-item">
          <span class="kv-key"><span class="origin-line origin-${o.key}"></span>${escapeHtml(o.label)}</span>
          <span class="kv-val">${pluralize(o.count, 'file')}</span>
        </div>`
    )
    .join('');
  const kindRows = sum.kinds
    .map(
      (k) => `
        <div class="kv-item">
          <span class="kv-key">${iconSvg(Icons.forArtifactType(k.artifactType), 14)}${escapeHtml(k.label)}</span>
          <span class="kv-val">${pluralize(k.artifactCount, 'file')} · ${formatBytes(k.bytes)}</span>
        </div>`
    )
    .join('');

  box.innerHTML = `
    <div class="inspector-section">
      <div class="inspector-section-title">This scan</div>
      <div class="scan-total">
        <span class="scan-total-value">${formatBytes(sum.allBytes)}</span>
        <span class="scan-total-meta">${pluralize(sum.fileCount, 'file')}${sum.measuredFileCount > 0 ? ` listed, ${sum.measuredFileCount.toLocaleString('en-US')} measured` : ''} · ${pluralize(sum.sessionCount, 'session')}</span>
      </div>
      <div class="scan-share-bar" role="img" aria-label="Share of disk space by cleanup risk">
        <span class="dot-safe" style="width:${share(sum.risks[0].bytes)}%"></span>
        <span class="dot-review" style="width:${share(sum.risks[1].bytes)}%"></span>
        <span class="dot-high" style="width:${share(sum.risks[2].bytes)}%"></span>
      </div>
      ${sum.movedNote}
    </div>
    ${
      g.stats.madeWith
        ? madeWithHtml(g.stats.madeWith)
        : g.stats.scopeTotals
        ? `<div class="inspector-section">
      <div class="inspector-section-title">Where it is</div>
      <div class="kv-list">
        <div class="kv-item"><span class="kv-key">${escapeHtml(uiState.activeState.application?.name || 'App')}'s own folders</span><span class="kv-val">${pluralize(g.stats.scopeTotals.appData.count, 'file')} · ${formatBytes(g.stats.scopeTotals.appData.bytes)}</span></div>
        <div class="kv-item"><span class="kv-key">In project folders</span><span class="kv-val">${pluralize(g.stats.scopeTotals.projects.count, 'file')} · ${formatBytes(g.stats.scopeTotals.projects.bytes)}</span></div>
        ${measuredRows(uiState.activeState.scan)}
      </div>
      <div class="inspector-note">${escapeHtml(scopeNote(uiState.activeState.scan))} <button id="scope-open-permissions-btn" class="link-btn" type="button">Change under Permissions</button></div>
    </div>`
        : ''
    }
    ${traceTotalsHtml(uiState.activeState.promptCosts)}
    <div class="inspector-section">
      <div class="inspector-section-title">By cleanup risk</div>
      <div class="kv-list">${riskRows}</div>
    </div>
    <div class="inspector-section">
      <div class="inspector-section-title">By origin</div>
      <div class="kv-list">${originRows}</div>
    </div>
    <div class="inspector-section">
      <div class="inspector-section-title">By kind</div>
      <div class="kv-list">${kindRows}</div>
    </div>
    ${
      sum.largest
        ? `<div class="inspector-section">
            <div class="inspector-section-title">Largest file</div>
            <div class="kv-list"><div class="kv-item">
              <span class="kv-key kv-key-wrap">${escapeHtml(sum.largest.label)}</span>
              <span class="kv-val">${formatBytes(sum.largest.sizeBytes)}</span>
            </div></div>
          </div>`
        : ''
    }
  `;
  const scopeBtn = document.getElementById('scope-open-permissions-btn');
  if (scopeBtn) {
    scopeBtn.addEventListener('click', () => {
      uiState.pendingScan = null;
      openPermissions();
    });
  }
}

const COST_PART_LABELS = {
  output: ['Its output', 'Files it wrote into your projects, and existing files it changed. The work it delivered; never offered as a leftover.'],
  likely: ['Likely made by its commands', 'Files and dependency folders a command it ran names as its output (installs, builds, folders, redirected output). Inferred, not recorded; never offered as a leftover.'],
  scratch: ['Created elsewhere', 'Files a tool call of the session created outside your projects: screenshots, tests, temporary scripts.'],
  kept: ['Kept by the app for it', 'Files the application stores for the session: tool results, subagent files, todo lists, debug logs.'],
  record: ['Its own record', 'The conversation record. It links the prompt to every file here, so it is never offered with the leftovers.']
};

/* What one session (named by the prompt that started it) left behind, and what it cost
   beyond the work it delivered. These are lower bounds: files made by commands it ran,
   such as installs and builds, count only as likely and only when the command names them. */
function sessionCostHtml(meta) {
  const cost = meta.cost;
  if (!meta.session || !cost) return '';
  const rows = ['output', 'likely', 'scratch', 'kept', 'record']
    .map((part) => {
      const p = part === 'likely' ? likelyPart(cost.parts.likely, cost.likelyMeasured) : cost.parts[part];
      if (!p || (part === 'likely' && p.count === 0)) return '';
      const [label, hint] = COST_PART_LABELS[part];
      const value =
        part === 'output' && p.count === 0 && cost.recordedOperations === 0
          ? 'Not recorded'
          : `${pluralize(p.count, 'file')} · ${formatBytes(p.bytes)}`;
      return `<div class="kv-item" title="${escapeHtml(hint)}"><span class="kv-key">${escapeHtml(label)}</span><span class="kv-val">${value}</span></div>`;
    })
    .join('');
  const truncated = uiState.activeState?.scan?.truncated;
  const action = cost.possiblyRunning
    ? `<div class="inspector-note">This session changed in the last hour or has no date, so it may still be running. Its files are not offered for removal.</div>`
    : `<button id="select-session-leftovers-btn" class="secondary-btn" type="button">Select What It Left Behind</button>
       <div class="inspector-note">Selects files it created outside your projects and files the app keeps for this session only. Its record, your project files and files shared with other sessions stay. Every file is reviewed before it moves.</div>`;
  return `
    <div class="inspector-section">
      <div class="inspector-section-title">What this prompt cost</div>
      <div class="cost-headline">
        <span class="cost-value">${formatBytes(cost.costBytes)}</span>
        <span class="cost-meta">at least ${pluralize(cost.costCount, 'file')} beyond its output${cost.shared > 0 ? ` · ${cost.shared} shared with other sessions` : ''}</span>
      </div>
      <div class="kv-list">${rows}</div>
      <div class="inspector-note">At least: files made by commands it ran count only as likely, and only when the command names them.${truncated ? ' This scan reached the file limit, so files past it are not counted here.' : ''}</div>
      ${action}
    </div>`;
}

// What a kind is made of, by file type, largest first
function breakdownHtml(breakdown) {
  if (!breakdown || !Array.isArray(breakdown.types) || breakdown.types.length === 0) return '';
  const rows = breakdown.types
    .map(
      (t) => `<div class="kv-item"><span class="kv-key mono">${escapeHtml(t.type)}</span><span class="kv-val">${pluralize(t.count, 'file')} · ${formatBytes(t.bytes)}</span></div>`
    )
    .join('');
  return `
    <div class="inspector-section">
      <div class="inspector-section-title">Largest file types</div>
      <div class="kv-list">${rows}</div>
      ${breakdown.otherTypes > 0 ? `<div class="inspector-note">And ${pluralize(breakdown.otherTypes, 'other type')}. Open the kind on the map to see its folders.</div>` : ''}
    </div>`;
}

const PROMPT_UNAVAILABLE_REASONS = {
  NOT_RECORDED_FOR_THIS_APP: 'Prompts cannot be read from this app\'s session records.',
  NO_PROMPT_IN_TRANSCRIPT: 'No prompt was found at the start of this session\'s record.',
  TRANSCRIPT_NOT_FOUND: 'The session\'s record is no longer on disk.',
  TRANSCRIPT_NOT_READABLE: 'The session\'s record could not be read. See Permissions.'
};

/* The prompt that started the session(s) behind the selected item. It is read from the
   session's own record when the item is selected and is not kept by Artifact Atlas. */
async function loadNodePrompts(node) {
  const box = document.getElementById('inspector-prompt-section');
  if (!box) return;
  let res;
  try {
    res = await apiRequest('/api/node/prompt', 'POST', { nodeId: node.id });
  } catch {
    return;
  }
  // The selection may have changed while the request was running
  const current = document.getElementById('inspector-prompt-section');
  if (current !== box || uiState.inspectedNodeId !== node.id || !res.prompts || res.prompts.length === 0) {
    return;
  }
  const many = res.sessionCount > 1;
  const cards = res.prompts
    .map(
      (p) => `
      <div class="prompt-card">
        <div class="prompt-card-head">
          <strong>${escapeHtml(p.title || 'Session')}</strong>
          <span>${escapeHtml(formatDate(p.startedAt) || '')}</span>
        </div>
        ${
          p.available
            ? `<pre class="prompt-text">${escapeHtml(p.text)}${p.truncated ? '…' : ''}</pre>`
            : `<div class="row-detail">${escapeHtml(PROMPT_UNAVAILABLE_REASONS[p.reason] || 'Not available.')}</div>`
        }
      </div>`
    )
    .join('');
  box.innerHTML = `
    <div class="inspector-section">
      <div class="inspector-section-title">${many ? 'Starting prompts' : 'Starting prompt'}</div>
      ${cards}
      ${
        res.sessionCount > res.prompts.length
          ? `<div class="inspector-note">Showing the first ${res.prompts.length} of ${res.sessionCount} sessions linked to this item.</div>`
          : ''
      }
      <div class="inspector-note">Read from the session's own record just now. Artifact Atlas does not keep it.</div>
    </div>`;
}

/* How well a place is known: the app's own documentation names it, or only its layout is known. */
const BASIS_LABELS = { documented: 'Documented', known: 'Known layout' };
const BASIS_TITLES = {
  documented: "The app's own documentation says what this is.",
  known: "Known from the app's folder layout. The app's documentation, as far as checked, does not describe it."
};
function basisTag(basis, source) {
  const label = BASIS_LABELS[basis] || 'Not recognised';
  const title = source ? `From ${source}` : BASIS_TITLES[basis] || 'Artifact Atlas does not know this place.';
  return `<span class="extension-tag" title="${escapeHtml(title)}">${escapeHtml(label)}</span>`;
}

/* What a file is and what it still belongs to: facts only, they decide nothing. */
function whatItIsHtml(decision, meta) {
  if (!decision) return '';
  const { place, facts = [] } = decision;
  const unknown = !place && meta.artifactType === 'UNKNOWN';
  if (!place && !unknown && !facts.length) return '';
  const lead = place ? place.what : unknown ? 'Artifact Atlas does not know what this file is. Look at it before you decide.' : '';
  return `
    <div class="inspector-section" id="inspector-place">
      <div class="inspector-section-title">What it is${place || unknown ? ` ${basisTag(place?.basis, place?.source)}` : ''}</div>
      ${lead ? `<div class="inspector-note">${escapeHtml(lead)}</div>` : ''}
      ${facts.map((f) => `<div class="inspector-note">${escapeHtml(f)}</div>`).join('')}
      ${place?.source ? `<div class="inspector-note fact-source">Source: ${escapeHtml(place.source)}</div>` : ''}
    </div>`;
}

/* Why a file has its label: what the rules went by, and whether the app proposes it by itself. */
function decisionHtml(decision, risk) {
  if (!decision) return '';
  const list = (title, items) =>
    items.length ? `<div class="decision-group"><div class="decision-head">${title}</div><ul>${items.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul></div>` : '';
  return `
    <div class="inspector-section" id="inspector-decision">
      <div class="inspector-section-title">Why “${escapeHtml(RISK_LABELS[risk] || risk)}”</div>
      ${list('Speaks for removing it', decision.for)}
      ${list('Speaks for keeping it', decision.against)}
      <div class="inspector-note">${escapeHtml(decision.suggestion)}</div>
    </div>`;
}

function renderNodeInspector(node, trace, decision = null) {
  uiState.inspectedNodeId = node.id;
  document.getElementById('inspector-empty-state').classList.add('hidden');
  const detail = document.getElementById('inspector-detail-content');
  detail.classList.remove('hidden');

  const meta = node.metadata || {};
  const isArtifact = node.nodeType === 'ARTIFACT';

  const evidenceHtml =
    isArtifact && Array.isArray(meta.evidence) && meta.evidence.length > 0
      ? meta.evidence
          .map(
            (ev) => `
          <div class="evidence-card">
            <div class="evidence-card-header">
              <span>${escapeHtml(sentenceCase(ev.sourceType))}</span>
              ${originShortBadge(ev.confidence)}
            </div>
            <div class="row-detail">${plain(ev.summary)}</div>
            ${ev.sourceRef ? `<div class="row-path mono">${escapeHtml(ev.sourceRef)}</div>` : ''}
          </div>
        `
          )
          .join('')
      : '';

  const hopsHtml =
    trace?.provenanceHops?.length > 0
      ? trace.provenanceHops
          .map(
            (hop) => `
          <div class="hop-card">
            <div class="hop-card-header">
              <span>${escapeHtml(sentenceCase(hop.edgeType))} ${escapeHtml(hop.toNodeLabel)}</span>
              ${originShortBadge(hop.confidence)}
            </div>
            ${hop.explanation ? `<div class="row-detail">${plain(hop.explanation)}</div>` : ''}
          </div>
        `
          )
          .join('')
      : '';

  const sharedHtml =
    isArtifact && Array.isArray(meta.sharedDependencyIndicators) && meta.sharedDependencyIndicators.length > 0
      ? `
      <div class="inspector-section">
        <div class="inspector-section-title">Also used elsewhere</div>
        ${meta.sharedDependencyIndicators
          .map((ind) => `<div class="inspector-note">${escapeHtml(ind)}</div>`)
          .join('')}
      </div>
    `
      : '';

  // The place's own words, and the label's when they say more: why it asks for more care
  const place = decision?.place;
  const labelSaysMore = !place || (['HIGH', 'PROTECTED'].includes(meta.cleanupClassification) && meta.cleanupExplanation !== place.what);
  const cleanupSectionHtml = isArtifact
    ? `
      <div class="inspector-section">
        <div class="inspector-section-title">If you remove it</div>
        ${place ? `<div class="inspector-note">${escapeHtml(place.lose)}</div>` : ''}
        ${labelSaysMore ? `<div class="inspector-note">${plain(meta.cleanupExplanation)}</div>` : ''}
        ${labelSaysMore && meta.deletionConsequences !== place?.lose ? `<div class="inspector-note">${plain(meta.deletionConsequences)}</div>` : ''}
      </div>
    `
    : '';

  detail.innerHTML = `
    <div class="inspector-head">
      <div>
        <div class="inspector-kicker">${iconSvg(Icons ? Icons.forNode(node) : 'unknown', 14)}${escapeHtml(
          isArtifact
            ? meta.artifactType === 'UNKNOWN' && decision?.place ? 'App file' : sentenceCase(meta.artifactType)
            : NODE_TYPE_LABELS[node.nodeType] || sentenceCase(node.nodeType)
        )}</div>
        <h3 class="inspector-title">${brandLogo(mapNodeLogo(node))}${escapeHtml(node.label)}</h3>
      </div>
      ${
        isArtifact
          ? `<div class="badge-row">${riskBadge(meta.cleanupClassification)}${originBadge(meta.provenanceConfidence)}</div>`
          : ''
      }
      <div class="kv-list">
        ${
          isArtifact
            ? `
          <div class="kv-item"><span class="kv-key">Size</span><span class="kv-val">${meta.onlineOnly ? `Online only: ${formatBytes(meta.onlineBytes)}, none on this disk` : formatBytes(meta.sizeBytes)}</span></div>
          <div class="kv-item"><span class="kv-key">Modified</span><span class="kv-val">${escapeHtml(formatDate(meta.modifiedAt) || 'Unknown')}</span></div>
          <div class="kv-item"><span class="kv-key">Sessions</span><span class="kv-val">${meta.sessionIds?.length || 0}</span></div>
        `
            : ''
        }
        ${
          meta.canonicalPath
            ? `<div class="kv-item"><span class="kv-key">Path</span><span class="kv-val mono">${escapeHtml(meta.canonicalPath)}</span></div>`
            : ''
        }
        ${
          meta.summary
            ? `
          <div class="kv-item"><span class="kv-key">Files</span><span class="kv-val">${Number(meta.summary.artifactCount || 0).toLocaleString('en-US')}</span></div>
          <div class="kv-item"><span class="kv-key">Size</span><span class="kv-val">${formatBytes(meta.summary.bytes || 0)}</span></div>
          ${
            meta.summary.measuredBytes > 0
              ? `<div class="kv-item" title="Dependency and Git folders and files past the file limit: counted and sized, not listed"><span class="kv-key">Measured, not listed</span><span class="kv-val">${pluralize(meta.summary.measuredFileCount || 0, 'file')} · ${formatBytes(meta.summary.measuredBytes)}</span></div>`
              : ''
          }
          ${['LOW', 'REVIEW', 'HIGH', 'PROTECTED']
            .filter((risk) => meta.summary.riskCounts?.[risk] > 0)
            .map(
              (risk) =>
                `<div class="kv-item"><span class="kv-key"><span class="legend-dot ${RISK_DOT_CLASS[risk]}"></span> ${escapeHtml(RISK_LABELS[risk])}</span><span class="kv-val">${pluralize(meta.summary.riskCounts[risk], 'file')}</span></div>`
            )
            .join('')}
          ${meta.path && !meta.session ? `<div class="kv-item"><span class="kv-key">Path</span><span class="kv-val mono">${escapeHtml(meta.path)}</span></div>` : ''}
        `
            : ''
        }
      </div>
      ${
        (isArtifact || meta.path || meta.measuredOnly) && !meta.session && node.nodeType !== 'AI_APPLICATION'
          ? `<button id="node-reveal-btn" class="secondary-btn inspector-reveal-btn" type="button">Show in ${fileManagerName()}</button>`
          : ''
      }
      ${isArtifact && decision?.hasStory ? '<button id="node-story-btn" class="secondary-btn inspector-reveal-btn" type="button">Show Its Story in Network</button>' : ''}
      ${
        meta.measuredOnly && meta.pastLimit
          ? `<div class="inspector-note">${node.drillId ? 'Click it on the map to open it. ' : ''}These files are past the scan's file limit: counted and sized by folder, but not listed, so they cannot be selected here. Show the folder to look at them, or scan a narrower set of folders.</div>`
          : meta.measuredOnly
          ? `<div class="inspector-note">${node.drillId ? 'Click it on the map to open it. ' : ''}Dependency and Git folders are measured as a whole: counted and sized, never listed file by file. They are never offered for cleanup; remove them with your package manager or Git.</div>`
          : meta.summary && node.nodeType !== 'AI_APPLICATION' && !meta.cost
          ? `<div class="inspector-note">${node.drillId ? 'Click it on the map to open it. ' : ''}Cleanup moves files one by one; protected files are never moved.</div>
             <button id="select-level-files-btn" class="secondary-btn" type="button">Select These ${pluralize(meta.summary.artifactCount, 'File')}</button>`
          : ''
      }
    </div>

    ${sessionCostHtml(meta)}
    <div id="inspector-prompt-section"></div>

    ${breakdownHtml(meta.breakdown)}
    ${isArtifact ? whatItIsHtml(decision, meta) : ''}
    ${isArtifact ? decisionHtml(decision, meta.cleanupClassification) : ''}
    ${cleanupSectionHtml}
    ${sharedHtml}

    ${
      evidenceHtml
        ? `<div class="inspector-section">
      <div class="inspector-section-title">How we know</div>
      ${evidenceHtml}
    </div>`
        : ''
    }

    ${
      hopsHtml
        ? `<div class="inspector-section">
      <div class="inspector-section-title">Where it came from</div>
      ${hopsHtml}
    </div>`
        : ''
    }
  `;

  loadNodePrompts(node);

  const leftoversBtn = document.getElementById('select-session-leftovers-btn');
  if (leftoversBtn) {
    leftoversBtn.addEventListener('click', async () => {
      try {
        const count = await selectByDescription({ kind: 'session-leftovers', sessionId: meta.session.id });
        showToast(
          count > 0
            ? `Selected ${pluralize(count, 'file')} this session left behind. Review ${count === 1 ? 'it' : 'them'} before moving.`
            : 'Nothing this session left behind can be offered for removal.'
        );
      } catch (err) {
        showToast(`Could not select files: ${err.message}`);
      }
    });
  }

  const revealBtn = document.getElementById('node-reveal-btn');
  if (revealBtn) {
    revealBtn.addEventListener('click', () => revealById(node.id, node.label));
  }

  document.getElementById('node-story-btn')?.addEventListener('click', () => showFileStory(node.id));

  const folderBtn = document.getElementById('select-level-files-btn');
  if (folderBtn) {
    folderBtn.addEventListener('click', async () => {
      try {
        const count = await selectByDescription({
          kind: 'level',
          levelId: node.drillId || uiState.mapLevel?.id || 'root'
        });
        showToast(`Selected ${pluralize(count, 'file')} in ${node.label}.`);
      } catch (err) {
        showToast(`Could not select files: ${err.message}`);
      }
    });
  }
}

/* The folders a selection is spread over, largest first; each row opens its folder. */
function openRevealMenu(anchor, reveal, onPick) {
  closeRevealMenu();
  const menu = document.createElement('div');
  menu.id = 'reveal-menu';
  menu.className = 'reveal-menu';
  menu.setAttribute('role', 'menu');
  const more = reveal.regionCount - reveal.regions.length;
  menu.innerHTML = `
    <div class="reveal-menu-title">${pluralize(reveal.totalCount, 'selected file')} in ${pluralize(reveal.regionCount, 'folder')}</div>
    ${reveal.regions
      .map(
        (r, i) => `<button class="reveal-menu-row" type="button" role="menuitem" data-index="${i}">
          <span class="reveal-menu-path mono">${escapeHtml(shortPath(r.path))}</span>
          <span class="reveal-menu-meta">${pluralize(r.fileCount, 'file')} · ${formatBytes(r.bytes)}</span>
        </button>`
      )
      .join('')}
    ${more > 0 ? `<div class="reveal-menu-note">and ${pluralize(more, 'smaller folder')}</div>` : ''}`;
  document.body.appendChild(menu);
  const box = anchor.getBoundingClientRect();
  const width = Math.min(440, window.innerWidth - 32);
  menu.style.width = `${width}px`;
  menu.style.left = `${Math.max(16, Math.min(box.left, window.innerWidth - width - 16))}px`;
  menu.style.bottom = `${window.innerHeight - box.top + 8}px`;
  menu.addEventListener('click', async (e) => {
    const row = e.target.closest('.reveal-menu-row');
    if (!row) return;
    closeRevealMenu();
    try {
      await onPick(Number(row.dataset.index));
    } catch (err) {
      showToast(`Reveal failed: ${err.message}`);
    }
  });
  menu.querySelector('.reveal-menu-row')?.focus();
  setTimeout(() => document.addEventListener('mousedown', closeRevealMenuOutside), 0);
  document.addEventListener('keydown', closeRevealMenuOnEscape);
}
function closeRevealMenuOutside(e) {
  if (!e.target.closest('#reveal-menu')) closeRevealMenu();
}
function closeRevealMenuOnEscape(e) {
  if (e.key === 'Escape') closeRevealMenu();
}
function closeRevealMenu() {
  document.getElementById('reveal-menu')?.remove();
  document.removeEventListener('mousedown', closeRevealMenuOutside);
  document.removeEventListener('keydown', closeRevealMenuOnEscape);
}

/* Shows a mark, a worktree or a project in Finder / File Explorer by its id. */
async function revealById(targetId, label) {
  try {
    const res = await apiRequest('/api/finder/reveal', 'POST', { targetId });
    showToast(`Showing ${label} in ${fileManagerName()}.${res.commandPreview ? ` ${res.commandPreview}` : ''}`);
  } catch (err) {
    showToast(`Reveal failed: ${err.message}`);
  }
}

/* =========================================================================
   INSIGHTS: growth, worktrees, build outputs, identical files, report
   ========================================================================= */

const GROWTH_REASONS = {
  FIRST_SCAN: 'This is the first scan of this app. The next one will show what changed.',
  DIFFERENT_SCOPE: 'The last scan counted different folders (a permission changed, or this version reads more places), so the totals are not comparable.',
  CANCELLED: 'This scan was stopped before the end.',
  OTHER_APPLICATION: 'The last scan was of another app.'
};

// A title made up from the session's ID says nothing; the map names those by their prompt
const MADE_UP_TITLE = /^(Claude|Cursor|Codex) Session [\w-]{1,12}$/;

function signedBytes(bytes) {
  if (!bytes) return 'No change';
  return `${bytes > 0 ? '+' : '−'}${formatBytes(Math.abs(bytes))}`;
}

/* A small line of the totals of earlier comparable scans. Ink only: color means risk. */
function sparklineSvg(points) {
  if (!points || points.length < 2) return '';
  const w = 220;
  const h = 44;
  const values = points.map((p) => p.bytes);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const xy = values.map((v, i) => [Math.round((i / (values.length - 1)) * (w - 4)) + 2, Math.round(h - 4 - ((v - min) / span) * (h - 8))]);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const [lx, ly] = xy[xy.length - 1];
  return `<svg class="sparkline" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Total size over the last ${points.length} scans"><path d="${d}" /><circle cx="${lx}" cy="${ly}" r="2.5" /></svg>`;
}

function insightCard(title, body, { wide = false, id = '' } = {}) {
  return `<section class="insight-card${wide ? ' insight-card-wide' : ''}"${id ? ` id="${id}"` : ''}><h3 class="insight-title">${escapeHtml(title)}</h3>${body}</section>`;
}

function growthCardHtml(growth) {
  if (!growth) return '';
  if (!growth.comparable) {
    return insightCard('Since the last scan', `<p class="insight-quiet">${escapeHtml(GROWTH_REASONS[growth.reason] || 'Nothing to compare yet.')}</p>${sparklineSvg(growth.history)}`);
  }
  const kinds = (growth.kinds || [])
    .slice(0, 4)
    .map((k) => `<div class="insight-row"><span>${escapeHtml(formatArtifactTypeLabelClient(k.artifactType))}</span><span class="insight-num">${signedBytes(k.deltaBytes)}</span></div>`)
    .join('');
  const sessions = (growth.sessions || [])
    .slice(0, 3)
    .map((s) => `<div class="insight-row"><span class="insight-ellipsis">${escapeHtml(s.label || 'Session')}${s.isNew ? ' <span class="insight-tag">new</span>' : ''}</span><span class="insight-num">${signedBytes(s.deltaBytes)}</span></div>`)
    .join('');
  return insightCard(
    'Since the last scan',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${signedBytes(growth.deltaBytes)}</div>
         <div class="insight-meta">since ${escapeHtml(formatDate(growth.previousScannedAt))}${growth.deltaFiles === null ? '' : ` · ${growth.deltaFiles >= 0 ? '+' : '−'}${Math.abs(growth.deltaFiles).toLocaleString('en-US')} files`}</div>
         ${sparklineSvg(growth.history)}
         <button type="button" class="link-btn" data-changed-files>Show New and Changed Files</button>
       </div>
       <div>
         ${kinds ? `<div class="insight-subtitle">By kind</div>${kinds}` : ''}
         ${sessions ? `<div class="insight-subtitle">Sessions that grew</div>${sessions}` : ''}
         ${
           growth.totalsOnly
             ? '<p class="insight-quiet">A scan reached the file limit, so only the total is compared. It is complete: files past the limit are measured. The breakdown by kind and session covers listed files only and is left out.</p>'
             : !kinds && !sessions
               ? '<p class="insight-quiet">Nothing was added or removed since then.</p>'
               : ''
         }
       </div>
     </div>`
  );
}

function formatArtifactTypeLabelClient(type) {
  return (
    {
      REGENERABLE_CACHE: 'Regenerable caches',
      TEMP_FILE: 'Temporary files',
      LOG: 'Diagnostic logs',
      BUILD_OUTPUT: 'Build outputs',
      DERIVED_DATA: 'Derived data',
      SESSION_HISTORY: 'Session histories',
      USER_CONTENT: 'Source & user content',
      MODEL_DATA: 'Model weights & datasets',
      CHECKPOINT: 'State checkpoints',
      UNKNOWN: 'Unclassified'
    }[type] || type
  );
}

function worktreesCardHtml(data) {
  if (!data || data.worktreeCount === 0) return '';
  const atLeast = data.lowerBound ? 'at least ' : '';
  const sessionsLine = (sessions) => {
    const list = sessions || [];
    if (list.length === 0) return '';
    const titles = list.map((s) => s.title).filter((t) => t && !MADE_UP_TITLE.test(t));
    if (titles.length === 0) return `${pluralize(list.length, 'session')} worked here.`;
    return `Sessions: ${titles.slice(0, 2).map((t) => `“${t}”`).join(', ')}${list.length > 2 ? ` and ${list.length - 2} more` : ''}.`;
  };
  const gitLine = (w) => {
    if (!w.isGitWorktree) return 'No longer a Git worktree.';
    if (!w.git) return data.gitMetadataRead ? '' : 'Branch shown with Dependency and Git folders allowed.';
    if (w.git.registered === false) return 'Git no longer lists it.';
    if (!w.git.branch) return w.git.detached ? 'No branch (detached).' : '';
    return `${w.git.branch} · ${w.git.branchExists ? 'branch still in the repository' : 'branch no longer in the repository'}.`;
  };
  const rows = data.worktrees
    .map(
      (w) => `<div class="leftover-row">
        <div class="leftover-head"><span class="leftover-name">${escapeHtml(w.name)}</span><span class="insight-num">${atLeast}${formatBytes(w.bytes)}</span></div>
        <div class="leftover-facts">${escapeHtml([`${pluralize(w.fileCount, 'file')}${w.newestChange ? `, changed ${formatDate(w.newestChange)}` : ''}.`, gitLine(w), sessionsLine(w.sessions)].filter(Boolean).join(' '))}</div>
        <div class="leftover-actions">
          <button class="link-btn" type="button" data-reveal="${escapeHtml(w.id)}" data-label="${escapeHtml(w.name)}">Show in ${fileManagerName()}</button>
          ${w.buildOutputs.count > 0 ? `<button class="link-btn" type="button" data-select-build="${escapeHtml(w.id)}">Select build outputs · ${formatBytes(w.buildOutputs.bytes)}</button>` : ''}
          ${w.removeCommand ? `<button class="link-btn" type="button" data-command="${escapeHtml(w.removeCommand)}">Git command to remove it</button>` : ''}
        </div>
        <div class="command-box hidden"></div>
      </div>`
    )
    .join('');
  return insightCard(
    `Worktrees · ${data.worktreeCount}`,
    `<p class="insight-quiet">Second copies of a project that sessions work in. Whether a branch was merged or has unsaved work can only be checked with Git, which this app never runs, so a worktree is never moved as a whole.</p>
     ${rows}
     ${data.worktreeCount > data.worktrees.length ? `<p class="insight-quiet">The ${data.worktrees.length} largest of ${data.worktreeCount}.</p>` : ''}`,
    { wide: true }
  );
}

function buildOutputsCardHtml(data) {
  if (!data || data.buildProjectCount === 0) return '';
  const rows = data.buildProjects
    .map(
      (b) => `<div class="leftover-row">
        <div class="leftover-head"><span class="leftover-name">${escapeHtml(b.name)}</span><span class="insight-num">${formatBytes(b.bytes)}</span></div>
        <div class="leftover-facts">${escapeHtml(`${pluralize(b.count, 'file')}.`)} ${
          b.manifest
            ? `${brandLogo(logoFor('forBuildFile', b.manifest))}${escapeHtml(`${b.manifest} next to it: usually rebuilt with ${b.rebuild}.`)}`
            : escapeHtml('No build file next to it; check how it was made first.')
        }</div>
        <div class="leftover-actions">
          <button class="link-btn" type="button" data-reveal="${escapeHtml(b.id)}" data-label="${escapeHtml(b.name)}">Show in ${fileManagerName()}</button>
          <button class="link-btn" type="button" data-select-build="${escapeHtml(b.id)}">Select for review</button>
        </div>
      </div>`
    )
    .join('');
  return insightCard(`Build outputs · ${data.buildProjectCount} ${data.buildProjectCount === 1 ? 'project' : 'projects'}`, rows);
}

function copiesCardHtml(copies) {
  const intro = '<p class="insight-quiet">Files with exactly the same content in different places. Listed files of 64 KB or more are compared by reading them; nothing is changed.</p>';
  if (!copies || copies.status === 'idle' || copies.status === 'cancelled' || copies.status === 'failed') {
    return insightCard(
      'Identical files',
      `${intro}${copies?.status === 'failed' ? '<p class="insight-quiet">The last search stopped with an error.</p>' : ''}<button id="copies-start-btn" class="secondary-btn" type="button">Find Identical Files</button>`,
      { id: 'copies-card' }
    );
  }
  if (copies.status === 'running') {
    const pct = copies.progress.totalBytes > 0 ? Math.min(100, Math.round((copies.progress.doneBytes / copies.progress.totalBytes) * 100)) : 0;
    return insightCard(
      'Identical files',
      `${intro}<div class="progress-line" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
       <div class="insight-meta">Comparing ${formatBytes(copies.progress.totalBytes)} of same-sized files · ${pct}%</div>
       <button id="copies-cancel-btn" class="ghost-btn" type="button">Stop</button>`,
      { id: 'copies-card' }
    );
  }
  const r = copies.result;
  if (!r || r.groupCount === 0) {
    return insightCard('Identical files', `<p class="insight-quiet">No two listed files of 64 KB or more have the same content.</p><button id="copies-start-btn" class="link-btn" type="button">Search again</button>`, { id: 'copies-card' });
  }
  const groups = r.groups
    .slice(0, 8)
    .map((g) => {
      const keeper = g.files.find((f) => f.id === g.keeperId);
      return `<div class="leftover-row">
        <div class="leftover-head"><span class="leftover-name">${escapeHtml(g.name)}</span><span class="insight-num">${g.files.length} × ${formatBytes(g.sizeBytes)}</span></div>
        <div class="leftover-facts">Keeps <span class="mono">${escapeHtml(shortPath(keeper.path))}</span>${keeper.risk === 'PROTECTED' ? ' (protected)' : keeper.inProject ? ' (in a project)' : ' (the oldest)'}.</div>
        <div class="leftover-actions"><button class="link-btn" type="button" data-select-copies="${escapeHtml(g.id)}">Select the other ${pluralize(g.files.length - 1, 'copy', 'copies')}</button></div>
      </div>`;
    })
    .join('');
  return insightCard(
    'Identical files',
    `<div class="insight-figure">${formatBytes(r.duplicateBytes)}</div>
     <div class="insight-meta">in copies beyond one of each · ${pluralize(r.groupCount, 'group')}</div>
     ${groups}
     <div class="leftover-actions insight-actions">
       <button class="secondary-btn" type="button" data-select-copies="*">Select All But One in Every Group</button>
       <button id="copies-start-btn" class="link-btn" type="button">Search again</button>
     </div>
     <p class="insight-quiet">Whether a copy is still needed is your call: every selected file is reviewed before it moves, and protected copies are never selected.</p>`,
    { wide: true, id: 'copies-card' }
  );
}

function pastLimitCardHtml(scan) {
  const o = scan?.overflow;
  if (!o || !(o.fileCount > 0)) return '';
  return insightCard(
    'Past the file limit',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${formatBytes(o.physicalBytes)}</div>
         <div class="insight-meta">${pluralize(o.fileCount, 'file')} counted, not listed, so they cannot be selected</div>
         <button class="link-btn insight-link" type="button" id="insights-open-overflow">Open on the map</button>
       </div>
       <div>
         <div class="insight-subtitle">Largest folders</div>
         ${(o.folders || [])
           .slice(0, 5)
           .map((f) => `<div class="insight-row"><span class="insight-ellipsis mono">${escapeHtml(shortPath(f.path))}</span><span class="insight-num">${formatBytes(f.physicalBytes)}</span></div>`)
           .join('')}
       </div>
     </div>`
  );
}

async function renderInsightsView() {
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

/* Wrapped: how the work in the scanned sessions went (src/insights/prompt-flow.js). Prompts
   and words arrive with the response and are only shown here. */
const WRAPPED_STATUS_LABELS = {
  kept: 'as left',
  reworked: 'rewritten in a later request',
  'rewritten-later': 'rewritten in a later session',
  'rewritten-by-other-app': 'rewritten later by another app',
  'changed-in-session': 'changed while the session ran',
  'changed-in-other-session': 'changed during another session',
  'changed-outside': 'changed outside sessions',
  'changed-later': 'changed later',
  gone: 'gone',
  'folder-gone': 'its project folder moved or was deleted',
  unknown: 'not checked'
};

function formatDuration(ms) {
  const minutes = Math.round(Number(ms || 0) / 60000);
  if (minutes < 1 && ms > 0) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

function formatCount(n) {
  const v = Number(n || 0);
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(0)}K`;
  return v.toLocaleString('en-US');
}

function formatShare(x) {
  return x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`;
}

function wrappedStat(value, label) {
  return `<div class="wrapped-stat"><div class="insight-figure">${escapeHtml(String(value))}</div><div class="insight-meta">${escapeHtml(label)}</div></div>`;
}

/* The top of Wrapped: what period it shows, four figures, the timeline that leads to any
   earlier week or month, and the numbers in plain sentences (wrapped-story.js), each next to a
   chart of what it says. Bars that lead somewhere are buttons: a week or month, a project. */
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(t) {
  const d = new Date(t);
  return `${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

function wrappedPeriodLabel(w) {
  if (uiState.wrappedRange && w.range) return uiState.wrappedRange.label;
  return w.days ? `the last ${w.days} days` : 'all recorded time';
}

function wrappedStatCount(value, label, { format = (v) => formatCount(v) } = {}) {
  // A figure that counts up when it appears; the final text is there from the start
  return `<div class="wrapped-stat"><div class="insight-figure" data-count="${Number(value) || 0}" data-format="${format === formatDuration ? 'duration' : format === formatShare ? 'share' : 'count'}">${escapeHtml(String(format(value)))}</div><div class="insight-meta">${escapeHtml(label)}</div></div>`;
}

function wrappedFilterBarHtml(w) {
  const parts = [];
  if (uiState.wrappedRange && w.range) parts.push(escapeHtml(uiState.wrappedRange.label));
  else if (w.days) parts.push(`last ${w.days} days`);
  const project = w.projectId ? wrappedProjectChoices(w).find((p) => p.id === w.projectId) : null;
  if (w.projectId) parts.push(escapeHtml(project?.name || 'one project'));
  if (w.extensions?.picked) parts.unshift(escapeHtml(w.extensions.picked.name));
  if (!parts.length) return '';
  return `<div class="wrapped-filterbar"><span>Showing ${parts.join(' · ')}</span><button type="button" class="link-btn" data-wrapped-clear>Show everything</button></div>`;
}

function wrappedTimelineHtml(w) {
  const t = w.timeline;
  if (!t || !t.buckets.length) return '';
  const max = Math.max(...t.buckets.map((b) => b.total), 1);
  const every = Math.ceil(t.buckets.length / 14);
  const picked = uiState.wrappedRange && w.range ? w.range : null;
  const pickedProject = w.projectId ? t.projects.find((p) => p.id === w.projectId) : null;
  const named = t.projects.filter((p) => p.slot !== 'other');
  const nameOfSlot = (slot) => (slot === 'other' ? 'Other projects' : named.find((p) => p.slot === slot)?.name || 'No project');
  const unitWord = t.unit === 'week' ? 'week' : 'month';
  const cols = t.buckets
    .map((b, i) => {
      const slots = Object.entries(b.byProject).sort((x, y) => (x[0] === 'other') - (y[0] === 'other') || Number(x[0]) - Number(y[0]));
      const segs = slots
        .map(([slot, n]) => `<span class="viz-col-seg viz-s-${slot}${pickedProject && pickedProject.slot !== slot ? ' viz-dim' : ''}" style="flex-grow:${n}"></span>`)
        .join('');
      const breakdown = slots.map(([slot, n]) => `${nameOfSlot(slot)} ${n}`).join(', ');
      const goingOn = b.goingOn ? `${pluralize(b.goingOn, 'session')} begun earlier still in use` : '';
      const open = b.total || b.goingOn;
      const tip = open ? `${b.long}: ${[b.total ? `${pluralize(b.total, 'session')} · ${breakdown}` : 'no session began', goingOn].filter(Boolean).join('; ')}. Click to see this ${unitWord}.` : `${b.long}: no sessions`;
      const on = picked && picked.from === b.from;
      return `<button type="button" class="viz-col${on ? ' is-picked' : ''}${picked && !on ? ' is-faded' : ''}" style="--i:${i}" ${open ? `data-wrapped-range="${b.from}:${b.to}" data-range-label="${escapeHtml(b.long)}"` : 'disabled'} data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}" aria-pressed="${on ? 'true' : 'false'}">
        <span class="viz-col-track"><span class="viz-col-stack" style="height:${b.total ? Math.max(4, Math.round((b.total / max) * 100)) : open ? 4 : 0}%">${segs || (open ? '<span class="viz-col-seg viz-s-other viz-dim" style="flex-grow:1"></span>' : '')}</span></span>
        <span class="viz-col-label">${i % every === 0 || i === t.buckets.length - 1 ? escapeHtml(b.label) : ''}</span>
      </button>`;
    })
    .join('');
  const legend = named
    .map((p) => `<button type="button" class="viz-legend-item viz-legend-btn${w.projectId === p.id ? ' is-picked' : ''}" ${p.id ? `data-wrapped-project="${escapeHtml(p.id)}"` : 'disabled'} data-tip="${escapeHtml(`${p.name || 'No project'}: ${pluralize(p.sessions, 'session')}${p.id ? '. Click to see only this project.' : ''}`)}"><span class="viz-swatch viz-s-${p.slot}"></span>${escapeHtml(p.name || 'No project')}</button>`)
    .concat(t.projects.length > named.length ? [`<span class="viz-legend-item"><span class="viz-swatch viz-s-other"></span>${pluralize(t.projects.length - named.length, 'other project')}</span>`] : [])
    .join('');
  const app = escapeHtml(w.application?.name || 'The app');
  const fromHistory = w.retention && w.retention.historySessions > 0;
  const retention = w.retention
    ? `<p class="wrapped-note">${app} deletes a session's record ${w.retention.defaultDays} days after it was last used, unless <code>${escapeHtml(w.retention.setting)}</code> in its settings keeps them longer. ${
        fromHistory
          ? `${pluralize(w.retention.historySessions, 'session')} whose record is gone ${w.retention.historySessions === 1 ? 'is' : 'are'} shown from its prompt history (<code>history.jsonl</code>)${w.retention.historyOldest ? `, back to ${escapeHtml(shortDate(w.retention.historyOldest))}` : ''}: the prompts you typed and when, without tool calls, files or tokens. Newer versions prune that history after the same period, so work older than what is left cannot be shown.`
          : 'Older work is no longer on disk, so it cannot be shown here.'
      }</p>`
    : '';
  return `<div class="wrapped-timeline">
      <div class="insight-subtitle">Sessions by the ${unitWord} they began in and by project · records from ${escapeHtml(shortDate(t.oldest))} to ${escapeHtml(shortDate(t.newest))}</div>
      <div class="viz-columns" role="group" aria-label="Sessions by ${unitWord}">${cols}</div>
      <div class="viz-legend">${legend}</div>
      ${t.earlierSessions ? `<p class="insight-quiet">${pluralize(t.earlierSessions, 'earlier session')} not shown on the timeline.</p>` : ''}
      ${vizTableHtml([unitWord[0].toUpperCase() + unitWord.slice(1), 'Sessions'], t.buckets.map((b) => [b.long, b.total]))}
      ${retention}
    </div>`;
}

/* Wrapped for an app that keeps its conversations encoded (Antigravity): what the
   conversations' dates and the files linked to them say. On its own when no conversation has a
   transcript a prompt can be read from, else after the rest. Numbers,
   dates, file names and kinds only (wrapped-activity.js). */
const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function staticColumnsHtml(values, { labels, tipOf, ariaLabel, every = 1 }) {
  const max = Math.max(...values, 1);
  const cols = values
    .map((v, i) => {
      const tip = tipOf(v, i);
      return `<div class="viz-col viz-col-static" style="--i:${i}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-col-track"><span class="viz-col-stack" style="height:${v ? Math.max(4, Math.round((v / max) * 100)) : 0}%">${v ? `<span class="viz-col-seg viz-s-1" style="flex-grow:1"></span>` : ''}</span></span>
        <span class="viz-col-label">${i % every === 0 ? escapeHtml(labels[i]) : ''}</span>
      </div>`;
    })
    .join('');
  return `<div class="viz-columns viz-columns-small" role="img" aria-label="${escapeHtml(ariaLabel)}">${cols}</div>`;
}

// Where the conversations' files are: path patterns below the folder they all share
function activityPlacesHtml(places, conv) {
  if (!places.length) return '';
  const split = places.map((pl) => pl.place.split('/'));
  let common = 0;
  while (split.every((parts) => parts.length - 1 > common && parts[common] === split[0][common])) common += 1;
  const base = split[0].slice(0, common).join('/');
  return `<div class="insight-subtitle">Where they are${base ? ` · in ~/${escapeHtml(base)}/` : ''}</div>${rankedBarsHtml(
    places.map((pl, i) => ({ name: split[i].slice(common).join('/'), value: pl.bytes, figure: formatBytes(pl.bytes), note: `${pluralize(pl.files, 'file')} · ${conv(pl.sessions)}` })),
    { unit: 'bytes', stacked: true }
  )}`;
}

// A span that can run for months: days past two days
function formatSpan(ms) {
  const days = Number(ms || 0) / 86400000;
  return days >= 2 ? `${Math.round(days)} days` : formatDuration(ms);
}

function wrappedActivityHtml(w, { withTop = true } = {}) {
  const a = w.activity;
  const app = w.application?.name || 'This app';
  const conv = (n) => pluralize(n, 'conversation');
  const stats = [
    wrappedStatCount(a.sessionCount, a.sessionCount === 1 ? 'conversation' : 'conversations'),
    wrappedStatCount(a.activeDays, a.activeDays === 1 ? 'day with one' : 'days with one'),
    wrappedStatCount(a.longestStreak.days, a.longestStreak.days === 1 ? 'day in a row, at most' : 'days in a row, at most'),
    wrappedStat(formatBytes(a.files.bytes), `in ${pluralize(a.files.count, 'file')} kept for them`)
  ].join('');
  const busiestWeekday = a.weekdays.indexOf(Math.max(...a.weekdays));
  const hourPeak = a.hours.indexOf(Math.max(...a.hours));
  const lede = [
    a.encodedOnly === a.sessionCount
      ? `${app} keeps each conversation encoded, and none of these has a transcript beside it, so no prompt can be read here. What the files say: `
      : 'No prompt was found in the transcripts of these conversations. What the files say: ',
    `${conv(a.sessionCount)} on ${pluralize(a.activeDays, 'day')}`,
    a.busiestDay ? `, the busiest ${shortDate(a.busiestDay.day)} with ${a.busiestDay.sessions}` : '',
    a.longestStreak.days > 1 ? `; the longest run was ${a.longestStreak.days} days in a row, ending ${shortDate(a.longestStreak.to)}` : '',
    `. Most started on a ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][busiestWeekday]}, around ${String(hourPeak).padStart(2, '0')}:00.`
  ].join('');
  const top = insightCard(
    `${app} in ${wrappedPeriodLabel(w)}`,
    `${wrappedFilterBarHtml(w)}
     <div class="wrapped-stats wrapped-stats-key">${stats}</div>
     <p class="wrapped-lede">${escapeHtml(lede)}</p>
     ${wrappedTimelineHtml(w)}`,
    { wide: true }
  );
  const when = insightCard(
    'When conversations started',
    `<div class="insight-meta">By day of the week</div>
     ${staticColumnsHtml(a.weekdays, { labels: WEEKDAY_NAMES, tipOf: (v, i) => `${WEEKDAY_NAMES[i]}: ${conv(v)}`, ariaLabel: 'Conversations by day of the week' })}
     <div class="insight-meta">By hour of the day</div>
     ${staticColumnsHtml(a.hours, { labels: a.hours.map((_, h) => String(h).padStart(2, '0')), tipOf: (v, h) => `${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59: ${conv(v)}`, ariaLabel: 'Conversations by hour of the day', every: 3 })}
     ${a.spans.medianMs ? `<p class="insight-quiet">A conversation's file was written over ${escapeHtml(formatDuration(a.spans.medianMs))} for half of them (first to last save), at most ${escapeHtml(formatSpan(a.spans.longestMs))}. That is when the file changed, not time spent.</p>` : ''}
     ${vizTableHtml(['Day', 'Conversations'], a.weekdays.map((v, i) => [WEEKDAY_NAMES[i], v]))}`
  );
  const kinds = a.files.kinds;
  const parts = foldParts(kinds, (k) => k.bytes, (k) => formatArtifactTypeLabelClient(k.kind));
  const files = a.files.count
    ? insightCard(
        'What they left',
        `<div class="insight-meta">${formatBytes(a.files.bytes)} in ${pluralize(a.files.count, 'file')}, linked to ${conv(a.files.withFiles)} by the ID in their path</div>
         ${segmentedBarHtml(parts, { label: `Space by kind: ${parts.map((p) => p.name).join(', ')}`, unit: 'bytes' })}
         ${vizTableHtml(['Kind', 'Files', 'Size'], kinds.map((k) => [formatArtifactTypeLabelClient(k.kind), k.files, formatBytes(k.bytes)]))}
         ${activityPlacesHtml(a.files.places || [], conv)}
         ${a.files.names.length ? `<div class="insight-subtitle">Files most conversations have</div>${rankedBarsHtml(a.files.names.map((n) => ({ name: n.name, value: n.sessions, figure: conv(n.sessions) })), { unit: 'conversations' })}` : ''}
         <p class="insight-quiet">Linked by the conversation's ID in their folder or file name, so the links are likely, not verified. Names only; no file is opened.</p>`
      )
    : '';
  const largest = a.conversations.length
    ? insightCard(
        'Largest conversations',
        `${rankedBarsHtml(
          a.conversations.map((c) => ({ name: c.label, value: c.bytes, figure: formatBytes(c.bytes), note: `${pluralize(c.files, 'file')} · started ${shortDate(c.startedAt)}` })),
          { unit: 'bytes' }
        )}
         <p class="insight-quiet">By the size of the files linked to each. Search the map for its ID to see or clean up its files.</p>`
      )
    : '';
  const cards = `<div class="wrapped-charts">${[when, files, largest].filter(Boolean).join('')}</div>`;
  if (withTop) return top + cards;
  const note = a.encodedOnly
    ? `${conv(a.sessionCount)} in ${wrappedPeriodLabel(w)}. ${a.encodedOnly} of them ${a.encodedOnly === 1 ? 'is' : 'are'} kept encoded only, with no transcript beside ${a.encodedOnly === 1 ? 'it' : 'them'}: counted here, but not in the prompts above.`
    : `${conv(a.sessionCount)} in ${wrappedPeriodLabel(w)}.`;
  return `<h3 class="wrapped-section-title">All conversations and their files</h3><p class="insight-quiet">${escapeHtml(note)}</p>${cards}`;
}

/* A chart for each sentence that has one */
function wrappedStoryVizHtml(item, w) {
  const n = w.numbers;
  switch (item.id) {
    case 'projects': {
      const rows = w.projects.filter((p) => p.prompts > 0).slice(0, 5);
      const max = Math.max(...rows.map((p) => p.prompts), 1);
      return `<div class="viz-ranked">${rows
        .map((p, i) => {
          const tip = `${p.name || 'No project'}: ${pluralize(p.prompts, 'prompt')} in ${pluralize(p.sessions, 'session')}${p.id && p.id !== w.projectId ? '. Click to see only this project.' : ''}`;
          const tag = p.id && p.id !== w.projectId ? 'button type="button"' : 'div';
          return `<${tag} class="viz-ranked-row${p.id && p.id !== w.projectId ? ' viz-clickable' : ''}" ${p.id ? `data-wrapped-project="${escapeHtml(p.id)}"` : ''} data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
            <span class="viz-ranked-name">${escapeHtml(p.name || 'No project')}</span>
            <span class="viz-ranked-track"><span class="viz-ranked-bar viz-s-${p.slot || 'other'}" style="width:${Math.max(1, Math.round((p.prompts / max) * 100))}%;--i:${i}"></span></span>
            <span class="insight-num">${formatCount(p.prompts)}</span>
          </${tag.split(' ')[0]}>`;
        })
        .join('')}</div>`;
    }
    case 'requests': {
      const bins = w.requestSizes || [];
      const max = Math.max(...bins.map((b) => b.requests), 1);
      const cols = bins
        .map((b, i) => {
          const clean = b.requests - b.corrected;
          const tip = `${b.label} ${b.label === '1' ? 'prompt' : 'prompts'}: ${pluralize(b.requests, 'request')}${b.corrected ? `, ${b.corrected} with a correction` : ''}`;
          return `<div class="viz-col viz-col-static" style="--i:${i}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
            <span class="viz-col-value">${b.requests || ''}</span>
            <span class="viz-col-track"><span class="viz-col-stack" style="height:${b.requests ? Math.max(4, Math.round((b.requests / max) * 100)) : 0}%">${b.corrected ? `<span class="viz-col-seg viz-s-2" style="flex-grow:${b.corrected}"></span>` : ''}${clean ? `<span class="viz-col-seg viz-s-1" style="flex-grow:${clean}"></span>` : ''}</span></span>
            <span class="viz-col-label">${escapeHtml(b.label)}</span>
          </div>`;
        })
        .join('');
      return `<div class="viz-columns viz-columns-small" role="img" aria-label="Requests by the number of prompts they took">${cols}</div>
        <div class="viz-axis-note">prompts per request</div>
        <div class="viz-legend"><span class="viz-legend-item"><span class="viz-swatch viz-s-1"></span>No correction</span><span class="viz-legend-item"><span class="viz-swatch viz-s-2"></span>With a correction</span></div>`;
    }
    case 'files':
      return segmentedBarHtml(
        [
          { name: 'Still as last left', value: n.filesKept, slot: 3 },
          { name: 'Rewritten in a later session', value: n.filesRewrittenLater, slot: 1 },
          { name: 'Changed while a session ran', value: (n.filesChangedInSession || 0) + (n.filesChangedInOtherSession || 0), slot: 1, striped: true },
          { name: 'Rewritten by another app', value: n.filesRewrittenByOtherApp || 0, slot: 4, striped: true },
          { name: 'Changed outside sessions', value: n.filesChangedOutside, slot: 4 },
          { name: 'Changed later', value: n.filesChangedLater - (n.filesChangedInSession || 0) - (n.filesChangedInOtherSession || 0) - (n.filesChangedOutside || 0), slot: 4 },
          { name: 'Gone', value: n.filesGone, slot: 'other' },
          { name: 'Project folder moved or deleted', value: n.filesFolderGone, slot: 'other', striped: true }
        ].filter((p) => p.value > 0),
        { label: 'Files it wrote by what became of them', unit: 'files' }
      );
    case 'errors':
      return segmentedBarHtml(
        [
          { name: 'Worked', value: n.toolCalls - n.toolErrors, slot: 1 },
          { name: 'Failed', value: n.toolErrors, slot: 2 }
        ].filter((p) => p.value > 0),
        { label: 'Tool calls that worked and failed', unit: 'calls' }
      );
    case 'tokens':
      return segmentedBarHtml(
        [
          { name: 'Read from cache', value: n.tokens.cacheRead, slot: 1 },
          { name: 'Read new', value: n.tokens.input, slot: 2 },
          { name: 'Written to cache', value: n.tokens.cacheWrite, slot: 3 },
          { name: 'Written by the model', value: n.tokens.output, slot: 4 }
        ].filter((p) => p.value > 0),
        { label: 'Tokens by kind', unit: 'tokens' }
      );
    case 'context': {
      const c = n.context;
      if (!c?.columns.length) return '';
      const size = (x) => (x >= 1e6 ? `${x / 1e6}M` : `${x / 1000}K`);
      const name = (b) => (b.to === null ? `${size(b.from)}+` : b.from ? `${b.from / 1000}–${size(b.to)}` : `< ${size(b.to)}`);
      const max = Math.max(...c.columns.map((b) => b.prompts), 1);
      const cols = c.columns
        .map((b, i) => {
          const tip = `${name(b)} tokens: ${pluralize(b.prompts, 'prompt')}`;
          return `<div class="viz-col viz-col-static" style="--i:${i}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
            <span class="viz-col-value">${b.prompts || ''}</span>
            <span class="viz-col-track"><span class="viz-col-stack" style="height:${b.prompts ? Math.max(4, Math.round((b.prompts / max) * 100)) : 0}%">${b.prompts ? `<span class="viz-col-seg viz-s-1" style="flex-grow:1"></span>` : ''}</span></span>
            <span class="viz-col-label">${escapeHtml(name(b))}</span>
          </div>`;
        })
        .join('');
      return `<div class="viz-columns viz-columns-small" role="img" aria-label="Prompts by the size of the context">${cols}</div>
        <div class="viz-axis-note">prompts by tokens in the context</div>`;
    }
    case 'languages': {
      const parts = foldParts(w.languages || [], (l) => l.lines, (l) => l.language);
      for (const p of parts) p.logo = p.other ? null : logoFor('forLanguage', p.name);
      return segmentedBarHtml(parts, { label: 'Lines written by language', unit: 'lines' });
    }
    case 'words': {
      const words = (w.addedWords || []).filter((x) => x.steps > 1).slice(0, 8);
      return `<div class="word-chips">${words.map((x) => `<span class="word-chip">${escapeHtml(x.word)} <span class="chip-count">· ${x.steps}</span></span>`).join('')}</div>`;
    }
    case 'skills': {
      const rows = (w.skills || []).slice(0, 3).map((s) => ({ name: s.name, value: s.calls, figure: `${s.calls}×` }));
      return rankedBarsHtml(rows, { unit: 'uses' });
    }
    case 'stuck':
      return '<button type="button" class="link-btn" data-wrapped-jump="wrapped-stuck">See how it went ↓</button>';
    default:
      return '';
  }
}

function wrappedSummaryHtml(w) {
  const n = w.numbers;
  const app = w.application?.name || 'the app';
  const keyStats = [
    wrappedStatCount(n.sessionCount, n.sessionCount === 1 ? 'session' : 'sessions'),
    wrappedStatCount(n.promptCount, n.promptCount === 1 ? 'prompt' : 'prompts'),
    wrappedStatCount(n.activeMs, 'active time', { format: formatDuration }),
    n.keptShare !== null && n.keptShare !== undefined ? wrappedStatCount(n.keptShare, 'of the files it wrote still as last left', { format: formatShare }) : wrappedStat('–', 'of the files it wrote still as last left')
  ].join('');
  const overall = (w.story || []).find((s) => s.id === 'overall');
  const glossary = (w.glossary || []).map((g) => `<dt>${escapeHtml(g.term)}</dt><dd>${escapeHtml(g.text)}</dd>`).join('');
  return insightCard(
    `${app} in ${wrappedPeriodLabel(w)}`,
    `${wrappedFilterBarHtml(w)}
     <div class="wrapped-stats wrapped-stats-key">${keyStats}</div>
     ${overall ? `<p class="wrapped-lede">${escapeHtml(overall.text)}</p>` : ''}
     ${wrappedTimelineHtml(w)}
     ${glossary ? `<details class="wrapped-details"><summary>What the words mean</summary><dl class="wrapped-glossary">${glossary}</dl></details>` : ''}
     <details class="wrapped-details"><summary>All the numbers</summary>${wrappedAllNumbersHtml(w)}</details>
     ${w.card && !w.card.reason ? '<button type="button" class="link-btn" data-wrapped-jump="wrapped-share">Make a picture to share ↓</button>' : ''}`,
    { wide: true }
  );
}

function wrappedStoryCardsHtml(w) {
  const items = (w.story || []).filter((s) => s.id !== 'overall');
  if (!items.length) return '';
  const cards = items
    .map((s, i) => `<section class="wrapped-story-card" style="--i:${i}"><div class="wrapped-story-title">${escapeHtml(s.title)}</div><p class="wrapped-story-text">${escapeHtml(s.text)}</p>${wrappedStoryVizHtml(s, w)}</section>`)
    .join('');
  return `<h3 class="wrapped-section-title">In short</h3>
    <div class="wrapped-story-grid">${cards}</div>
    <p class="insight-quiet wrapped-signals">Requests, corrections and added words are read from the wording of your prompts and the files each one touched: signals, not verdicts.</p>`;
}

/* Results (work-results.js): how the work was asked and done, set against what became of it.
   Only differences that hold up are cards; everything that was compared is in the table. */
const RESULT_OUTCOMES = {
  rewritten: { name: 'Files written again', figure: (v) => formatShare(v) },
  failed: { name: 'Failed tool calls', figure: (v) => formatShare(v) },
  time: { name: 'Working time', figure: (v) => formatDuration(v) },
  tokens: { name: 'Tokens written', figure: (v) => formatCount(Math.round(v)) }
};
const RESULT_STATES = { found: 'Differs', 'no-clear-difference': 'No clear difference', 'not-enough': 'Not enough changes' };

function resultExampleHtml(x, outcome) {
  const what = {
    rewritten: `${x.filesAgain} of ${pluralize(x.filesCounted, 'file')} written again`,
    failed: `${x.toolErrors} of ${pluralize(x.toolCalls, 'tool call')} failed`,
    time: formatDuration(x.activeMs),
    tokens: `${formatCount(x.outputTokens)} tokens`
  }[outcome];
  const about = [x.startedAt ? shortDate(x.startedAt) : '', x.project || '', what].filter(Boolean).join(' · ');
  return `<li><span class="result-example-prompt">${escapeHtml(x.firstPrompt || 'No text')}</span><span class="result-example-about">${escapeHtml(about)}</span></li>`;
}

function resultCardHtml(f, i) {
  const rows = [f.with, f.without].map((s, k) => ({
    name: s.label,
    value: s.value,
    figure: k ? f.figures.without : f.figures.with,
    note: pluralize(s.changes, 'change'),
    sub: escapeHtml(pluralize(s.changes, 'change'))
  }));
  const side = (s, list) => (list.length ? `<div class="result-side"><div class="result-side-title">${escapeHtml(s.label)}</div><ul>${list.map((x) => resultExampleHtml(x, f.outcome)).join('')}</ul></div>` : '');
  return `<section class="wrapped-story-card result-card" style="--i:${i}">
    <div class="result-title">${escapeHtml(f.title)}</div>
    <p class="wrapped-story-text">${escapeHtml(f.text)}</p>
    ${rankedBarsHtml(rows, { unit: '', stacked: true, max: Math.max(rows[0].value, rows[1].value) || 1 })}
    <details class="wrapped-details"><summary>The latest changes on each side</summary>${side(f.with, f.examples.with)}${side(f.without, f.examples.without)}</details>
  </section>`;
}

function resultPeriodsHtml(r) {
  const list = r.periods.list;
  if (list.length < 2) return '';
  const label = (t) => (r.periods.unit === 'month' ? MONTH_NAMES[new Date(t).getMonth()] : `${new Date(t).getDate()} ${MONTH_NAMES[new Date(t).getMonth()]}`);
  const top = Math.max(...list.map((p) => p.rewritten || 0), 0.01);
  const cols = list
    .map((p, i) => {
      const known = p.rewritten !== null;
      const tip = `${label(p.from)}: ${pluralize(p.changes, 'change')}, ${known ? `${formatShare(p.rewritten)} of files written again` : 'too recent to tell'}, ${formatShare(p.failed)} of tool calls failed`;
      return `<div class="viz-col viz-col-static" style="--i:${i}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-col-value">${known ? formatShare(p.rewritten) : '–'}</span>
        <span class="viz-col-track"><span class="viz-col-stack" style="height:${known && p.rewritten ? Math.max(3, Math.round((p.rewritten / top) * 100)) : 0}%"><span class="viz-col-seg viz-s-1" style="flex-grow:1"></span></span></span>
        <span class="viz-col-label">${escapeHtml(label(p.from))}</span>
      </div>`;
    })
    .join('');
  return insightCard(
    `Files written again, by ${r.periods.unit}`,
    `<div class="viz-columns viz-columns-small" role="group" aria-label="Share of files written again within a week, by ${r.periods.unit}">${cols}</div>
     <p class="insight-quiet">Of the files written in that ${r.periods.unit}, how many were written again within seven days. The latest days are left out until seven have passed.${r.totals.listedFrom ? ' Earlier figures can be lower only because files changed by commands were not listed yet.' : ''}</p>
     ${vizTableHtml([r.periods.unit === 'month' ? 'Month' : 'Week of', 'Changes', 'Written again', 'Failed calls', 'Typical time'], list.map((p) => [label(p.from), p.changes, formatShare(p.rewritten), formatShare(p.failed), p.medianMs ? formatDuration(p.medianMs) : '–']))}`
  );
}

function resultProjectsHtml(r) {
  if (r.projects.length < 2) return '';
  const rows = r.projects.map((p) => `<tr><td>${escapeHtml(p.name || 'No project')}</td><td class="num">${formatCount(p.changes)}</td><td class="num">${formatShare(p.rewritten)}</td><td class="num">${formatShare(p.failed)}</td><td class="num">${p.medianMs ? formatDuration(p.medianMs) : '–'}</td></tr>`).join('');
  return insightCard(
    'By project',
    `<div class="viz-table result-table"><table><thead><tr><th>Project</th><th class="num">Changes</th><th class="num">Written again</th><th class="num">Failed calls</th><th class="num">Typical time</th></tr></thead><tbody>${rows}</tbody></table></div>`
  );
}

function wrappedResultsHtml(w) {
  const r = w.results;
  if (!r) return '';
  const t = r.totals;
  const stats = [
    wrappedStatCount(t.changes, t.changes === 1 ? 'change' : 'changes'),
    t.rewritten === null ? wrappedStat('–', 'of files written again within a week') : wrappedStatCount(t.rewritten, 'of files written again within a week', { format: formatShare }),
    t.failed === null ? wrappedStat('–', 'of tool calls failed') : wrappedStatCount(t.failed, 'of tool calls failed', { format: formatShare }),
    t.medianMs ? wrappedStatCount(t.medianMs, 'typical time for a change', { format: formatDuration }) : wrappedStat('–', 'typical time for a change')
  ].join('');
  const count = (state) => r.comparisons.filter((c) => c.state === state).length;
  const enough = count('found') + count('no-clear-difference');
  const lede = r.findings.length
    ? `${pluralize(enough, 'comparison')} had enough changes behind ${enough === 1 ? 'it' : 'them'}; ${count('found')} showed a difference that holds up.`
    : enough
      ? `${pluralize(enough, 'comparison')} had enough changes behind ${enough === 1 ? 'it' : 'them'}, and none showed a difference that holds up. That is a result too: how you asked made no clear difference here.`
      : `There are not enough changes here to compare: each side needs at least ${r.minimum}. A longer period or all projects may have them.`;
  const recent = t.tooRecent ? ` ${pluralize(t.tooRecent, 'change')} ${t.tooRecent === 1 ? 'is' : 'are'} less than a week old, so whether the files get written again is not known yet.` : '';
  // Mostly commands: the figures stand for the smaller part of the work, so that comes first
  const unseen = t.commandsOnly
    ? `${pluralize(t.commandsOnly, 'more prompt')} ran commands and ${t.commandsOnly === 1 ? 'has' : 'have'} no recorded change. If a command changed files there without a record of it, they are not in these figures.`
    : '';
  // Claude Code lists the files its commands changed, in newer versions only
  const byCommand = t.byCommand
    ? `${pluralize(t.byCommand, 'change')} ${t.byCommand === 1 ? 'was' : 'were'} made by commands alone, known from the list of changed files Claude Code keeps for them. Files Git only brought in, as with a merge, are left out.${t.listedFrom ? ` That list begins on ${new Date(t.listedFrom).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}: more is seen from then on, so changes from before and after it are not compared with each other.` : ''}`
    : '';
  const level = (s, o) => (s.value === null ? '–' : RESULT_OUTCOMES[o].figure(s.value));
  const table = r.comparisons.length
    ? vizTableHtml(
        ['Compared', 'Measured', 'With', 'Without', 'Changes', 'Result'],
        r.comparisons.map((c) => [`${c.with.label} / ${c.without.label}`, RESULT_OUTCOMES[c.outcome].name, level(c.with, c.outcome), level(c.without, c.outcome), `${c.with.changes} / ${c.without.changes}`, RESULT_STATES[c.state]]),
        `Everything that was compared (${r.comparisons.length})`
      )
    : '';
  const more = [resultPeriodsHtml(r), resultProjectsHtml(r)].filter(Boolean).join('');
  return `<h3 class="wrapped-section-title">Results</h3>
    ${insightCard(
      'What the traces show',
      `<div class="wrapped-stats wrapped-stats-key">${stats}</div>
       <p class="wrapped-lede">${escapeHtml(lede)}</p>
       ${unseen ? `<p class="${t.commandsOnly > t.changes ? 'wrapped-note' : 'insight-quiet'}">${escapeHtml(unseen)}</p>` : ''}
       ${byCommand ? `<p class="insight-quiet">${escapeHtml(byCommand)}</p>` : ''}
       <p class="insight-quiet">Counted from files, tool calls and times, not from anyone's opinion of the work. The two sides are set against each other within one project and one size of change, and a difference has to hold in the earlier and the later half of the work. It says what went together, not what caused what.${escapeHtml(recent)}</p>
       ${table}`,
      { wide: true }
    )}
    ${r.findings.length ? `<div class="wrapped-story-grid result-grid">${r.findings.map(resultCardHtml).join('')}</div>` : ''}
    ${more ? `<div class="wrapped-charts result-more">${more}</div>` : ''}`;
}

/* Figures count up when they appear, unless the system asks for less motion */
function animateWrappedFigures(root) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const formats = { count: (v) => formatCount(Math.round(v)), duration: (v) => formatDuration(v), share: (v) => formatShare(v) };
  const figures = [...root.querySelectorAll('.insight-figure[data-count]')];
  const start = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - start) / 700);
    const ease = 1 - Math.pow(1 - k, 3);
    for (const el of figures) el.textContent = formats[el.dataset.format](Number(el.dataset.count) * ease);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* Clicks inside Wrapped: a week or month, a project, back to everything, or a card below */
function bindWrappedActions(body) {
  if (body.dataset.bound) return;
  body.dataset.bound = '1';
  body.addEventListener('click', (e) => {
    const el = e.target.closest('[data-wrapped-range],[data-wrapped-project],[data-wrapped-extension],[data-wrapped-add],[data-wrapped-clear],[data-wrapped-jump],[data-wrapped-skills]');
    if (!el || el.disabled) return;
    if (el.dataset.wrappedSkills !== undefined) return void showSkillPrompts();
    if (el.dataset.wrappedRange) {
      const [from, to] = el.dataset.wrappedRange.split(':').map(Number);
      const same = uiState.wrappedRange && uiState.wrappedRange.from === from;
      uiState.wrappedRange = same ? null : { from, to, label: el.dataset.rangeLabel };
      uiState.wrappedDays = null;
    } else if (el.dataset.wrappedProject) {
      uiState.wrappedProject = uiState.wrappedProject === el.dataset.wrappedProject ? null : el.dataset.wrappedProject;
    } else if (el.dataset.wrappedExtension) {
      pickWrappedExtension(el.dataset.wrappedExtension);
      document.querySelector('#panel-wrapped .insights-head')?.scrollIntoView({ block: 'start' });
    } else if (el.dataset.wrappedAdd) {
      // Its sessions are in a folder of their own: the editor is scanned again with it, and
      // Wrapped stays open
      changeExtensionHomes({ include: [el.dataset.wrappedAdd] });
      return;
    } else if ('wrappedClear' in el.dataset) {
      uiState.wrappedExtension = null;
      uiState.wrappedRange = null;
      uiState.wrappedDays = null;
      uiState.wrappedProject = null;
    } else if (el.dataset.wrappedJump) {
      document.getElementById(el.dataset.wrappedJump)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    renderWrappedView();
  });
}

function wrappedAllNumbersHtml(w) {
  const n = w.numbers;
  const tokens = n.tokens.input + n.tokens.output + n.tokens.cacheRead + n.tokens.cacheWrite;
  const stats = [
    wrappedStat(n.sessionCount, n.sessionCount === 1 ? 'session' : 'sessions'),
    wrappedStat(n.promptCount, 'prompts'),
    wrappedStat(n.stepCount, 'steps'),
    wrappedStat(n.promptsPerStep ? n.promptsPerStep.toFixed(1) : '–', 'prompts per step'),
    wrappedStat(formatShare(n.correctedStepShare), 'steps with a correction (estimated)'),
    wrappedStat(formatDuration(n.activeMs), 'active time'),
    wrappedStat(`${n.filesKept}/${n.filesWritten}`, 'files written still as left'),
    wrappedStat(tokens ? formatCount(tokens) : '–', tokens ? 'tokens' : 'tokens: not recorded')
  ].join('');
  const models = Object.entries(n.models || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([m, c]) => `${brandLogo(logoFor('forModel', m))}${escapeHtml(m)} (${c})`)
    .join(', ');
  return `<div class="wrapped-stats">${stats}</div>
     <p class="insight-quiet">${pluralize(n.corrections, 'correction')}, ${pluralize(n.interrupts, 'interruption')} and ${pluralize(n.toolErrors, 'failed tool call')}. Of the ${pluralize(n.filesWritten, 'file')} written, ${n.filesRewrittenLater || 0} were rewritten in a later session,${n.filesRewrittenByOtherApp ? ` ${n.filesRewrittenByOtherApp} by another app,` : ''} ${n.filesChangedLater} were changed afterwards and ${n.filesGone} are gone${n.filesFolderGone ? ` and ${n.filesFolderGone} were in project folders that moved or were deleted` : ''}${n.filesUnknown ? `; what became of ${n.filesUnknown} is not known` : ''}; ${n.filesInManySessions || 0} were written in more than one session.${models ? ` Replies by ${models}.` : ''} Files changed by commands count in Results only.</p>`;
}

function wrappedStepHtml(step) {
  const n = step.numbers;
  const files = step.files
    .map((f) => `<span class="wrapped-file" title="${escapeHtml(f.name)}">${escapeHtml(f.name)} <span class="insight-tag">${escapeHtml(WRAPPED_STATUS_LABELS[f.status] || f.status)}${f.edits > 1 ? ` · ${f.edits}×` : ''}</span></span>`)
    .join('');
  const corrections = (step.correctionPrompts || []).map((p) => `<li>${escapeHtml(p)}</li>`).join('');
  const words = (step.addedWords || []).map((w) => `<span class="word-chip">${escapeHtml(w)}</span>`).join('');
  return `<div class="wrapped-step">
    <div class="insight-row"><span class="insight-ellipsis"><strong>${escapeHtml(step.sessionLabel)}</strong>${step.project ? ` · ${escapeHtml(step.project)}` : ''} · step ${step.index + 1}</span>
      <span class="insight-num">${pluralize(n.prompts, 'prompt')} · ${pluralize(n.corrections, 'correction')} · ${pluralize(n.interrupts, 'stop')} · ${pluralize(n.toolErrors, 'failed call')}</span></div>
    <div class="wrapped-ask-did">
      <div><div class="insight-subtitle">You asked</div><p class="wrapped-prompt">${escapeHtml(step.firstPrompt || '')}</p></div>
      <div><div class="insight-subtitle">What happened</div>
        <p class="insight-quiet">${pluralize(n.filesWritten, 'file')} written${n.repeatEdits ? `, with ${pluralize(n.repeatEdits, 'more edit')} to the same ${n.filesWritten === 1 ? 'file' : 'files'}` : ''}${n.shellCalls ? `, ${pluralize(n.shellCalls, 'command')} run` : ''}.</p>
        <div class="wrapped-files">${files}${step.moreFiles ? `<span class="insight-quiet">and ${step.moreFiles} more</span>` : ''}</div>
      </div>
    </div>
    ${corrections ? `<details class="wrapped-details"><summary>Your corrections</summary><ul>${corrections}</ul></details>` : ''}
    ${words ? `<div class="insight-subtitle">Added after the first prompt</div><div class="word-chips">${words}</div>` : ''}
  </div>`;
}

function wrappedStuckHtml(w) {
  if (!w.hardestSteps.length) {
    return insightCard('Where it got stuck', '<p class="insight-quiet">No step needed a correction, a stop or a second try.</p>', { wide: true, id: 'wrapped-stuck' });
  }
  return insightCard(
    'Where it got stuck',
    `<p class="insight-quiet">The requests that took the most going back and forth, at most two from one project: prompts after the first, corrections and stops weigh most, then failed tool calls and files rewritten.</p>${w.hardestSteps.map(wrappedStepHtml).join('')}`,
    { wide: true, id: 'wrapped-stuck' }
  );
}

function wrappedWordsHtml(w) {
  if (!w.addedWords.length) return '';
  const chips = w.addedWords.map((x) => `<span class="word-chip">${escapeHtml(x.word)} <span class="insight-num">${x.steps}</span></span>`).join('');
  return insightCard(
    'Words you added later',
    `<p class="insight-quiet">Words that were not in a step's first prompt but came in the prompts after it, by the number of steps. Saying them up front may save a round.</p><div class="word-chips">${chips}</div>`
  );
}

/* An AI extension has projects of its own, so a picked project is let go */
function pickWrappedExtension(key) {
  uiState.wrappedExtension = key || null;
  uiState.wrappedProject = null;
}

/* In an editor such as VS Code: how the work with each AI extension went, each a way into its own
   Wrapped, and the extensions whose sessions this scan does not have */
function wrappedExtensionsHtml(w) {
  const x = w.extensions;
  if (!x || x.picked) return '';
  const elsewhere = x.elsewhere || [];
  const unreadable = x.unreadable || [];
  if (!x.choices.length && !elsewhere.length && !unreadable.length) return '';
  const max = Math.max(...x.rows.map((e) => e.prompts), 1);
  const rows = x.rows
    .map((e, i) => {
      const sub = [
        pluralize(e.sessions, 'session'),
        e.steps ? `${(e.prompts / e.steps).toFixed(1)} prompts per request` : '',
        pluralize(e.corrections, 'correction'),
        e.filesWritten ? `${e.filesKept} of ${pluralize(e.filesWritten, 'file')} still as left` : '',
        formatDuration(e.activeMs)
      ]
        .filter(Boolean)
        .join(' · ');
      const tip = `${e.name}: ${pluralize(e.prompts, 'prompt')} · ${sub}. Click to see its own Wrapped.`;
      return `<button type="button" class="viz-ranked-row viz-clickable" data-wrapped-extension="${escapeHtml(e.key)}" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-ranked-name">${extensionLogo(e.key)}${escapeHtml(e.name)}</span>
        <span class="insight-num">${pluralize(e.prompts, 'prompt')}</span>
        <span class="viz-ranked-track"><span class="viz-ranked-bar viz-s-other" style="width:${Math.max(1, Math.round((e.prompts / max) * 100))}%;--i:${i}"></span></span>
        <span class="viz-ranked-sub">${escapeHtml(sub)}</span>
      </button>`;
    })
    .join('');
  const scans = elsewhere
    .map((e) => `<div class="insight-row wrapped-elsewhere"><span>${extensionLogo(e.key)}<strong>${escapeHtml(e.name)}</strong> <span class="insight-quiet">${e.here ? 'also keeps sessions' : 'keeps its sessions'} in <span class="mono">${escapeHtml(shortPath(e.folder))}</span></span></span><button type="button" class="link-btn" data-wrapped-add="${escapeHtml(e.key)}">Add to the Scan</button></div>`)
    .join('');
  return insightCard(
    'By AI extension',
    `${rows ? `<div class="viz-ranked viz-ranked-stacked">${rows}</div>
     ${vizTableHtml(['AI extension', 'Sessions', 'Prompts', 'Requests', 'Corrections', 'Files written', 'Still as left'], x.rows.map((e) => [e.name, e.sessions, e.prompts, e.steps, e.corrections, e.filesWritten, e.filesKept]))}
     <p class="insight-quiet">Click one to see its own Wrapped.</p>` : '<p class="insight-quiet">No AI extension has prompts in this editor\'s folders for this period.</p>'}
     ${scans ? `<div class="insight-subtitle">Not in this scan</div>${scans}` : ''}
     ${unreadable.length ? `<p class="insight-quiet">No conversation Artifact Atlas can read was found for ${escapeHtml(unreadable.join(', '))}.</p>` : ''}`,
    { wide: true, id: 'wrapped-extensions' }
  );
}

function wrappedProjectsHtml(w) {
  if (!w.projects.length) return '';
  const max = Math.max(...w.projects.map((p) => p.prompts), 1);
  const rows = w.projects
    .map((p, i) => {
      const clickable = p.id && p.id !== w.projectId;
      const tag = clickable ? 'button type="button"' : 'div';
      const sub = [
        pluralize(p.sessions, 'session'),
        p.steps ? `${(p.prompts / p.steps).toFixed(1)} prompts per request` : '',
        pluralize(p.corrections, 'correction'),
        !p.filesWritten ? '' : p.filesFolderGone && p.filesFolderGone === p.filesWritten ? `${pluralize(p.filesWritten, 'file')} written; the folder moved or was deleted` : `${p.filesKept} of ${pluralize(p.filesWritten, 'file')} still as left`,
        formatDuration(p.activeMs)
      ]
        .filter(Boolean)
        .join(' · ');
      const tip = `${p.name || 'No project'}: ${pluralize(p.prompts, 'prompt')} · ${sub}${clickable ? '. Click to see only this project.' : ''}`;
      return `<${tag} class="viz-ranked-row${clickable ? ' viz-clickable' : ''}" ${clickable ? `data-wrapped-project="${escapeHtml(p.id)}"` : 'tabindex="0"'} data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-ranked-name">${escapeHtml(p.name || 'No project')}</span>
        <span class="insight-num">${pluralize(p.prompts, 'prompt')}</span>
        <span class="viz-ranked-track"><span class="viz-ranked-bar viz-s-${p.slot || 'other'}" style="width:${Math.max(1, Math.round((p.prompts / max) * 100))}%;--i:${i}"></span></span>
        <span class="viz-ranked-sub">${escapeHtml(sub)}</span>
      </${tag.split(' ')[0]}>`;
    })
    .join('');
  return insightCard(
    'By project',
    `<div class="viz-ranked viz-ranked-stacked">${rows}</div>
     ${vizTableHtml(['Project', 'Sessions', 'Prompts', 'Requests', 'Corrections', 'Files written', 'Still as left'], w.projects.map((p) => [p.name || 'No project', p.sessions, p.prompts, p.steps, p.corrections, p.filesWritten, p.filesKept]))}
     <p class="insight-quiet">Each project keeps its color from the timeline. Click one to see Wrapped for it alone.${w.projectCount > w.projects.length ? ` The ${w.projects.length} with the most prompts of ${w.projectCount}.` : ''}</p>`
  );
}

function wrappedSessionsHtml(w) {
  if (!w.sessions.length) return '';
  const rows = w.sessions
    .map((s) => `<div class="insight-row"><span class="insight-ellipsis" title="${escapeHtml(s.label)}">${escapeHtml(s.label)}${s.project ? ` <span class="insight-tag">${escapeHtml(s.project)}</span>` : ''}${s.extension && !w.extensions?.picked ? ` <span class="insight-tag">${escapeHtml(s.extension)}</span>` : ''}${s.fromPromptHistory ? ' <span class="insight-tag" data-tip="Its record is gone; only the prompts in the prompt history are left">prompt history only</span>' : ''}</span><span class="insight-num">${[pluralize(s.prompts, 'prompt'), pluralize(s.steps, 'step'), pluralize(s.corrections, 'correction'), s.fromPromptHistory ? '' : s.filesFolderGone && s.filesFolderGone === s.filesWritten ? 'folder moved or deleted' : `${s.filesKept}/${s.filesWritten} kept`, s.tokens ? `${formatCount(s.tokens)} tokens${s.helperTokens ? ` + ${formatCount(s.helperTokens)} by its agents` : ''}` : '', s.compactions ? `compacted ${s.compactions === 1 ? 'once' : s.compactions === 2 ? 'twice' : `${s.compactions} times`}` : ''].filter(Boolean).join(' · ')}</span></div>`)
    .join('');
  const more = w.sessionCount > w.sessions.length ? `<p class="insight-quiet">The ${w.sessions.length} sessions with the most prompts of ${w.sessionCount}.</p>` : '';
  return insightCard('Sessions', rows + more, { wide: true });
}

/* Charts for Wrapped. A whole split into parts is a tall segmented bar (at most five named
   parts and "Other"), parts compared with each other are ranked bars in one hue. Series colors
   come from --series-N in fixed order and never from the cleanup-risk colors; every chart has
   a legend or row labels, a hover and focus tooltip and a table view. */
const VIZ_MAX_PARTS = 6;

function foldParts(parts, valueOf, nameOf) {
  const sorted = [...parts].filter((p) => valueOf(p) > 0).sort((a, b) => valueOf(b) - valueOf(a));
  if (sorted.length <= VIZ_MAX_PARTS) return sorted.map((p) => ({ name: nameOf(p), value: valueOf(p), item: p, other: false }));
  const head = sorted.slice(0, VIZ_MAX_PARTS - 1).map((p) => ({ name: nameOf(p), value: valueOf(p), item: p, other: false }));
  const tail = sorted.slice(VIZ_MAX_PARTS - 1);
  head.push({ name: `Other (${tail.length})`, value: tail.reduce((n, p) => n + valueOf(p), 0), item: null, other: true, names: tail.map(nameOf) });
  return head;
}

// Empty parts are left out, so any two can end up side by side, and some pairs of the six colors look
// the same to a color-blind reader. A related part takes the same color, striped, not another one.
function segmentedBarHtml(parts, { label, unit }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  if (!total) return '';
  const blocks = parts
    .map((p, i) => {
      const share = p.value / total;
      const slot = p.other ? 'other' : String(p.slot ?? i + 1);
      const pct = `${Math.round(share * 100)}%`;
      const tip = `${p.name}: ${p.figure ?? `${formatCount(p.value)} ${unit}`} · ${pct}${p.other ? ` · ${p.names.slice(0, 8).join(', ')}${p.names.length > 8 ? '…' : ''}` : ''}`;
      return `<span class="viz-seg viz-s-${slot}${p.striped ? ' viz-striped' : ''}" style="flex-grow:${p.value}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">${share >= 0.07 ? `<span class="viz-seg-label">${pct}</span>` : ''}</span>`;
    })
    .join('');
  const legend = parts
    .map((p, i) => `<span class="viz-legend-item"><span class="viz-swatch viz-s-${p.other ? 'other' : p.slot ?? i + 1}${p.striped ? ' viz-striped' : ''}"></span>${brandLogo(p.logo)}${escapeHtml(p.name)}</span>`)
    .join('');
  return `<div class="viz-segbar" role="img" aria-label="${escapeHtml(label)}">${blocks}</div><div class="viz-legend">${legend}</div>`;
}

function rankedBarsHtml(rows, { unit, max = null, stacked = false }) {
  const top = max ?? Math.max(...rows.map((r) => r.value), 1);
  return `<div class="viz-ranked${stacked ? ' viz-ranked-stacked' : ''}">${rows
    .map((r) => {
      const tip = `${r.name}: ${r.figure ?? `${formatCount(r.value)} ${unit}`}${r.note ? ` · ${r.note}` : ''}`;
      return `<div class="viz-ranked-row" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-ranked-name" title="${escapeHtml(r.name)}">${brandLogo(r.logo)}${escapeHtml(r.name)}</span>
        <span class="viz-ranked-track"><span class="viz-ranked-bar" style="width:${Math.max(1, Math.round((r.value / top) * 100))}%"></span></span>
        <span class="insight-num">${escapeHtml(r.figure ?? formatCount(r.value))}</span>
        ${r.sub ? `<span class="viz-ranked-sub">${r.sub}</span>` : ''}
      </div>`;
    })
    .join('')}</div>`;
}

// `logos`: a logo for the first cell of each row, or null.
function vizTableHtml(headers, rows, summary = 'Show as a table', { logos = null } = {}) {
  const head = headers.map((h, i) => `<th${i ? ' class="num"' : ''}>${escapeHtml(h)}</th>`).join('');
  const body = rows
    .map((r, ri) => `<tr>${r.map((c, i) => `<td${i ? ' class="num"' : ''}>${i === 0 && logos ? brandLogo(logos[ri]) : ''}${escapeHtml(String(c))}</td>`).join('')}</tr>`)
    .join('');
  return `<details class="viz-table"><summary>${escapeHtml(summary)}</summary><div class="viz-table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></details>`;
}

function wrappedLanguagesHtml(w) {
  const langs = w.languages || [];
  if (!langs.length) return '';
  const totalLines = langs.reduce((n, l) => n + l.lines, 0);
  const totalFiles = langs.reduce((n, l) => n + l.files, 0);
  const parts = foldParts(langs, (l) => l.lines, (l) => l.language);
  for (const p of parts) p.logo = p.other ? null : logoFor('forLanguage', p.name);
  return insightCard(
    'Languages written',
    `<div class="insight-meta">${formatCount(totalLines)} lines in ${pluralize(totalFiles, 'file')}, by language</div>
     ${segmentedBarHtml(parts, { label: `Lines written by language: ${parts.map((p) => `${p.name} ${Math.round((p.value / totalLines) * 100)}%`).join(', ')}`, unit: 'lines' })}
     ${vizTableHtml(['Language', 'Files', 'Writes', 'Lines'], langs.map((l) => [l.language, l.files, l.writes, l.lines]), undefined, { logos: langs.map((l) => logoFor('forLanguage', l.language)) })}
     <p class="insight-quiet">Lines carried by the app's write and edit tool calls, by file name; a file rewritten counts again. Files made by commands are not counted.</p>`
  );
}

const MARKDOWN_ELEMENT_LABELS = {
  headings: 'Headings',
  listItems: 'List items',
  tasks: 'Checklist items',
  tableRows: 'Table rows',
  codeBlocks: 'Code blocks',
  links: 'Links',
  paragraphs: 'Paragraphs'
};

function wrappedMarkdownHtml(w) {
  const md = w.markdown || {};
  const kinds = md.kinds || [];
  if (!kinds.length) return '';
  const totalLines = kinds.reduce((n, k) => n + k.lines, 0);
  const parts = foldParts(kinds, (k) => k.lines, (k) => k.kind);
  const elements = Object.entries(MARKDOWN_ELEMENT_LABELS)
    .map(([key, name]) => ({ name, value: Number(md.elements?.[key] || 0) }))
    .filter((e) => e.value > 0)
    .sort((a, b) => b.value - a.value);
  const headings = (md.headings || [])
    .map((h) => `<span class="word-chip">${escapeHtml(h.text)}${h.files > 1 ? ` <span class="chip-count" title="In ${h.files} files">· ${h.files}</span>` : ''}</span>`)
    .join('');
  return insightCard(
    'Markdown written',
    `<div class="insight-meta">${formatCount(totalLines)} lines in ${pluralize(kinds.reduce((n, k) => n + k.files, 0), 'Markdown file')}, by kind of document</div>
     ${segmentedBarHtml(parts, { label: `Markdown lines by kind: ${parts.map((p) => `${p.name} ${Math.round((p.value / totalLines) * 100)}%`).join(', ')}`, unit: 'lines' })}
     ${vizTableHtml(['Kind', 'Files', 'Writes', 'Lines'], kinds.map((k) => [k.kind, k.files, k.writes, k.lines]))}
     ${elements.length ? `<div class="insight-subtitle">What it was made of</div>${rankedBarsHtml(elements, { unit: '' })}` : ''}
     ${headings ? `<div class="insight-subtitle">Headings written most</div><div class="word-chips">${headings}</div>` : ''}
     <p class="insight-quiet">The kind comes from the file's name and folder. Headings are shown here only and kept nowhere.</p>`
  );
}

const SKILL_SOURCE_KIND_LABELS = { github: 'GitHub', git: 'Git', local: 'Local folder', linked: 'Linked', own: 'Skills folder', url: 'Address', builtin: 'Built in', project: 'Project', unknown: 'Unknown', none: 'Not found' };

/* Ways a skill or a document came into a session. Each keeps its color slot whatever the
   counts, so a color always means the same way. */
const SKILL_HOW = [
  ['tool', 'Called by the app'],
  ['typed', 'Chosen in a prompt'],
  ['read', 'SKILL.md read'],
  ['shell', 'Read by a command']
];
const DOC_HOW = [
  ['loaded', 'Loaded as instructions'],
  ['read', 'Read by a tool'],
  ['shell', 'Read by a command'],
  ['written', 'Written']
];

function howParts(counts, hows) {
  return hows
    .map(([key, name], i) => ({ name, value: Number(counts?.[key] || 0), slot: i + 1, other: false }))
    .filter((p) => p.value > 0);
}

function howText(counts, hows) {
  return hows
    .filter(([key]) => counts?.[key] > 0)
    .map(([key, name]) => `${name.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())} ${formatCount(counts[key])}`)
    .join(' · ');
}

/* The projects a skill was used in, by name: "garden-shop 3×, docs 1×" */
function skillPlaces(u) {
  const places = (u.places || []).filter((p) => p.name);
  const shown = places.slice(0, 3).map((p) => `${p.name}${places.length > 1 ? ` ${p.calls}×` : ''}`);
  return `${shown.join(', ')}${places.length > shown.length ? ` and ${pluralize(places.length - shown.length, 'more project')}` : ''}`;
}

function wrappedSkillsHtml(w) {
  const sources = w.skillSources || [];
  const used = w.skills || [];
  if (!sources.length && !used.length) return '';
  const sourceRows = sources.map((s) => ({
    name: s.label,
    logo: logoFor('forSkillSource', s),
    value: s.skills || s.calls,
    figure: s.kind === 'none' ? `used ${s.calls}×` : `${pluralize(s.skills, 'skill')}${s.calls ? ` · used ${s.calls}×` : ''}`,
    note: [SKILL_SOURCE_KIND_LABELS[s.kind] || s.kind, s.plugins ? pluralize(s.plugins, 'plugin') : ''].filter(Boolean).join(' · '),
    sub: s.skillNames.length ? `${s.skillNames.map(escapeHtml).join(', ')}${s.moreSkills ? ` and ${s.moreSkills} more` : ''}` : ''
  }));
  const usedRows = used.map((u) => ({
    name: u.name,
    value: u.calls,
    figure: `${u.calls}×`,
    note: howText(u.via, SKILL_HOW),
    sub: escapeHtml(
      [`in ${pluralize(u.sessions || 1, 'session')}`, skillPlaces(u), howText(u.via, SKILL_HOW), u.subagent ? `${formatCount(u.subagent)} by subagents` : ''].filter(Boolean).join(' · ')
    )
  }));
  const how = howParts(w.skillsByHow, SKILL_HOW);
  const howTotal = how.reduce((n, p) => n + p.value, 0);
  // Installed but named by no use in this period (only said when the period has sessions)
  const unusedSources = (w.numbers?.sessionCount || 0) > 0 ? sources.filter((s) => s.unused > 0) : [];
  const unusedRows = unusedSources.map((s) => ({
    name: s.label,
    logo: logoFor('forSkillSource', s),
    value: s.unused,
    figure: `${formatCount(s.unused)} of ${formatCount(s.skills)}`,
    note: SKILL_SOURCE_KIND_LABELS[s.kind] || s.kind,
    sub: `${s.unusedNames.map(escapeHtml).join(', ')}${s.moreUnused ? ` and ${formatCount(s.moreUnused)} more` : ''}`
  }));
  const unusedHtml = unusedRows.length
    ? `<div class="insight-subtitle">Installed, not used in this period</div>
       <div class="insight-meta">${pluralize(w.skillsUnused || unusedRows.reduce((n, r) => n + r.value, 0), 'installed skill')} no session of this period used</div>
       ${rankedBarsHtml(unusedRows, { unit: 'skills', stacked: true })}
       ${vizTableHtml(['Source', 'Not used', 'Installed'], unusedSources.map((s) => [s.label, s.unused, s.skills]), 'Show as a table', { logos: unusedSources.map((s) => logoFor('forSkillSource', s)) })}
       <p class="insight-quiet">From the session records still on disk. Apps delete old records (Claude Code after cleanupPeriodDays), so a skill used before that, or typed as a /command in a session known only from the prompt history, shows here too. A skill counts as used when a use names it as the app calls it.</p>`
    : '';
  return insightCard(
    'Skills',
    `${how.length ? `<div class="insight-subtitle">How they were started</div>${segmentedBarHtml(how, { label: `Skill uses by how they started: ${how.map((p) => `${p.name} ${Math.round((p.value / howTotal) * 100)}%`).join(', ')}`, unit: 'uses' })}` : ''}
     ${usedRows.length ? `<div class="insight-subtitle">Used most in this period</div>${rankedBarsHtml(usedRows, { unit: 'uses', stacked: true })}<button type="button" class="chip-btn wrapped-to-skills" data-wrapped-skills>Show Their Prompts in Network</button>` : '<p class="insight-quiet">No skill was used in this period.</p>'}
     ${sources.length ? `<div class="insight-subtitle">Where they came from</div>${rankedBarsHtml(sourceRows, { unit: 'skills', stacked: true })}` : '<p class="insight-quiet">No installed skills or plugins were found in the folders this scan read.</p>'}
     ${(w.skillsLooked || []).length ? `<p class="insight-quiet">Only the SKILL.md was read, which is no use of it: ${escapeHtml(w.skillsLooked.slice(0, 8).join(', '))}${w.skillsLooked.length > 8 ? ` and ${w.skillsLooked.length - 8} more` : ''}.</p>` : ''}
     ${unusedHtml}
     ${vizTableHtml(['Skill', 'Uses', 'Sessions', ...SKILL_HOW.map(([, name]) => name)], used.map((u) => [u.name, u.calls, u.sessions || 1, ...SKILL_HOW.map(([key]) => u.via?.[key] || 0)]), 'Show uses as a table')}
     ${vizTableHtml(['Source', 'Kind', 'Plugins', 'Skills', 'Used'], sources.map((s) => [s.label, SKILL_SOURCE_KIND_LABELS[s.kind] || s.kind, s.plugins, s.skills, s.calls]), 'Show sources as a table', { logos: sources.map((s) => logoFor('forSkillSource', s)) })}
     <p class="insight-quiet">A use is a call of the Skill tool, a skill typed as a /command (or chosen with $ in Codex and ChatGPT), or, in apps that start skills that way, its SKILL.md read by a tool or named by a command (inferred from the command, which is read here and kept nowhere). Claude Code has the Skill tool, so a SKILL.md read there is not a use, nor is one read in a session that wrote it. Sources come from the app's plugin lists, each skill folder's Git address, the path the app loaded a skill from, and a project's own skills folder (.claude/skills, or .agents/skills for Codex) when project folders are scanned; nothing is fetched.</p>`
  );
}

function wrappedDocsHtml(w) {
  const docs = w.docs || {};
  const files = docs.files || [];
  if (!files.length) return '';
  const how = howParts(docs.byHow, DOC_HOW);
  const howTotal = how.reduce((n, p) => n + p.value, 0);
  const rows = files.map((d) => ({
    name: d.name,
    logo: logoFor('forInstructionFile', d.name),
    value: d.sessions,
    figure: pluralize(d.sessions, 'session'),
    note: d.kind,
    sub: escapeHtml(
      [
        d.kind,
        d.loaded ? `loaded in ${formatCount(d.loaded)}` : '',
        d.reads ? `read ${formatCount(d.reads)}×` : '',
        d.writes ? `written ${formatCount(d.writes)}×` : ''
      ]
        .filter(Boolean)
        .join(' · ')
    )
  }));
  return insightCard(
    'Instructions & docs',
    `<div class="insight-meta">${pluralize(docs.fileCount || files.length, 'Markdown file')} the app loaded, read or wrote</div>
     ${how.length ? `${segmentedBarHtml(how, { label: `Markdown files by how they were used, counted once per session: ${how.map((p) => `${p.name} ${Math.round((p.value / howTotal) * 100)}%`).join(', ')}`, unit: 'session files' })}` : ''}
     <div class="insight-subtitle">In the most sessions</div>
     ${rankedBarsHtml(rows, { unit: 'sessions', stacked: true })}
     ${vizTableHtml(['File', 'Kind', 'Sessions', 'Loaded', 'Read', 'By command', 'Written'], files.map((d) => [d.name, d.kind, d.sessions, d.loaded, d.read, d.shell, d.written]), undefined, { logos: files.map((d) => logoFor('forInstructionFile', d.name)) })}
     <p class="insight-quiet">From the paths in the session records: instructions the app put in context, files its tools read or wrote, and files a command names (inferred). Each way counts once per session. What the files say is never read.</p>`
  );
}

function ensureVizTooltip() {
  let tip = document.getElementById('viz-tooltip');
  if (tip) return tip;
  tip = document.createElement('div');
  tip.id = 'viz-tooltip';
  tip.className = 'graph-hover-tooltip viz-tooltip hidden';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  const show = (el, x, y) => {
    tip.textContent = el.dataset.tip;
    tip.classList.remove('hidden');
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(window.innerWidth - r.width - 8, x + 12))}px`;
    tip.style.top = `${Math.max(8, Math.min(window.innerHeight - r.height - 8, y + 14))}px`;
  };
  const hide = () => tip.classList.add('hidden');
  document.addEventListener('mousemove', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (el) show(el, e.clientX, e.clientY);
    else hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (!el) return hide();
    const r = el.getBoundingClientRect();
    show(el, r.left, r.bottom);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('scroll', hide, true);
  return tip;
}

/** The projects to pick from: those of the period first, then every other one of the scan. */
function wrappedProjectChoices(w) {
  const list = uiState.wrappedProjects || [];
  return list.concat((w.timeline?.projects || []).filter((p) => p.id && !list.some((x) => x.id === p.id)));
}

function fillWrappedFilters(w) {
  const days = document.getElementById('wrapped-days');
  const project = document.getElementById('wrapped-project');
  const range = uiState.wrappedRange && w.range ? uiState.wrappedRange : null;
  days.innerHTML = [`<option value="all"${w.days || range ? '' : ' selected'}>All time</option>`]
    .concat((w.dayChoices || []).map((d) => `<option value="${d}"${w.days === d ? ' selected' : ''}>Last ${d} days</option>`))
    .concat(range ? [`<option value="range" selected>${escapeHtml(range.label)}</option>`] : [])
    .join('');
  // In an editor, its AI extensions with sessions of their own
  const extension = document.getElementById('wrapped-extension');
  const choices = w.extensions?.choices || [];
  extension.classList.toggle('hidden', choices.length < 2 && !w.extensions?.picked);
  extension.innerHTML = ['<option value="">All AI extensions</option>']
    .concat(choices.map((e) => `<option value="${escapeHtml(e.key)}"${w.extensions.picked?.key === e.key ? ' selected' : ''}>${escapeHtml(e.name)}</option>`))
    .join('');
  // The project list comes from the whole period, so a chosen project can be changed back
  if (!w.projectId) uiState.wrappedProjects = w.projects.filter((p) => p.id);
  project.innerHTML = ['<option value="">All projects</option>']
    .concat(wrappedProjectChoices(w).map((p) => `<option value="${escapeHtml(p.id)}"${w.projectId === p.id ? ' selected' : ''}>${escapeHtml(p.name)}</option>`))
    .join('');
}

/** Saves the picture Wrapped drew and says where it is. */
async function saveSharePicture(png) {
  const res = await apiRequest('/api/share-card', 'POST', { png });
  return `Saved${res.shown ? ` and shown in ${fileManagerName()}` : ''}: ${shortPath(res.path)}`;
}

async function renderWrappedView() {
  const body = document.getElementById('wrapped-body');
  if (!body || !uiState.activeState?.scan) return;
  const params = new URLSearchParams();
  if (uiState.wrappedRange) {
    params.set('from', String(uiState.wrappedRange.from));
    params.set('to', String(uiState.wrappedRange.to));
  } else if (uiState.wrappedDays) params.set('days', String(uiState.wrappedDays));
  if (uiState.wrappedProject) params.set('project', uiState.wrappedProject);
  if (uiState.wrappedExtension) params.set('extension', uiState.wrappedExtension);
  const ticket = (uiState.wrappedTicket = (uiState.wrappedTicket || 0) + 1);
  body.innerHTML = '<p class="insight-quiet">Reading the session records…</p>';
  let w;
  try {
    w = (await apiRequest(`/api/wrapped?${params}`, 'GET')).wrapped;
  } catch (err) {
    if (ticket !== uiState.wrappedTicket) return;
    // A newer request took over, or the chosen project belongs to an earlier scan
    if (err.message === 'WRAPPED_CANCELLED') return;
    if (err.message === 'UNKNOWN_EXTENSION') {
      pickWrappedExtension(null);
      return renderWrappedView();
    }
    if (err.message === 'UNKNOWN_PROJECT') {
      uiState.wrappedProject = null;
      return renderWrappedView();
    }
    body.innerHTML = '<p class="insight-quiet">The session records could not be read.</p>';
    return;
  }
  if (ticket !== uiState.wrappedTicket) return;
  fillWrappedFilters(w);
  ensureVizTooltip();
  const share = shareCardHtml(w.card, { escapeHtml });
  if (!w.numbers.sessionCount && w.activity) {
    bindWrappedActions(body);
    body.innerHTML = wrappedActivityHtml(w) + wrappedExtensionsHtml(w) + share;
    mountShareCard(body, w.card, { save: saveSharePicture });
    return;
  }
  if (!w.numbers.sessionCount) {
    bindWrappedActions(body);
    body.innerHTML = insightCard(
      `Nothing in ${wrappedPeriodLabel(w)}`,
      `${wrappedFilterBarHtml(w)}<p class="insight-quiet">No sessions with prompts in this period. Wrapped reads the session records of apps that keep them (Claude Code, Codex, Cursor, Gemini CLI and the other apps whose records it recognises).</p>${wrappedTimelineHtml(w)}`,
      { wide: true }
    ) + wrappedExtensionsHtml(w) + share;
    mountShareCard(body, w.card, { save: saveSharePicture });
    return;
  }
  const charts = [wrappedLanguagesHtml(w), wrappedMarkdownHtml(w), wrappedSkillsHtml(w), wrappedDocsHtml(w)].filter(Boolean);
  bindWrappedActions(body);
  body.innerHTML = [
    wrappedSummaryHtml(w),
    wrappedExtensionsHtml(w),
    wrappedResultsHtml(w),
    wrappedStoryCardsHtml(w),
    '<h3 class="wrapped-section-title">The details</h3>',
    charts.length ? `<div class="wrapped-charts">${charts.join('')}</div>` : '',
    wrappedStuckHtml(w),
    wrappedWordsHtml(w),
    wrappedProjectsHtml(w),
    wrappedSessionsHtml(w),
    w.activity ? wrappedActivityHtml(w, { withTop: false }) : '',
    share
  ]
    .filter(Boolean)
    .join('');
  mountShareCard(body, w.card, { save: saveSharePicture });
  animateWrappedFigures(body);
}

/* An app's mark where several are named: the icon of the user's own copy (an installed app, or the
   extension of the scanned editor), over a logo or a glyph until it has loaded */
// Codex runs inside the ChatGPT desktop app
const NETWORK_BUNDLES = { codex: 'com.openai.codex' };
const loadedMarks = new Set();
function appMark({ key, name }) {
  const own = uiState.activeState?.application;
  const listed = (uiState.bootstrap?.availableBundles || []).filter((b) => b.bundlePath && !b.dataOnly && !b.isDemoFixture);
  const bundle = own?.name === name && listed.some((b) => b.bundlePath === own.bundlePath) ? own : listed.find((b) => b.name === name || (NETWORK_BUNDLES[key] && b.bundleId === NETWORK_BUNDLES[key]));
  const src = extensionIconUrl(key) || (bundle ? appIconUrl(bundle.bundlePath) : null);
  const logo = Icons.logoForApp({ name });
  return `<span class="net-app-mark${loadedMarks.has(src) ? ' has-image' : ''}" aria-hidden="true">${src ? `<img src="${escapeHtml(src)}" alt="" />` : ''}${logo ? `<i class="app-logo" style="-webkit-mask-image:url(/logos/${logo}.svg);mask-image:url(/logos/${logo}.svg)"></i>` : iconSvg(Icons.forApp({ name }), 14)}</span>`;
}

/* Other apps in the same projects: adding one shows where it changed the same files; its prompts
   are asked for apart. One line, the next step only */
function renderNetworkPeers(net) {
  const box = document.getElementById('network-peers');
  const list = (peers) => nameList(peers.map((p) => p.name));
  const missing = net.peers.filter((p) => !p.included && !p.failed);
  const silent = net.peers.filter((p) => p.included && !p.prompts);
  const shown = net.peers.filter((p) => p.included && p.prompts);
  const line = (text, buttons) => `<p class="insight-quiet">${text}</p><div class="net-peer-actions">${buttons}</div>`;
  const button = (p, act, label, cls = 'secondary-btn') => `<button type="button" class="${cls}" data-peer="${escapeHtml(p.key)}" data-act="${act}">${escapeHtml(label)}</button>`;
  const parts = [];
  if (silent.length) parts.push(line(`What you asked ${escapeHtml(list(silent))} is not shown. ${silent.length === 1 ? 'Its' : 'Their'} prompts can be: they are read when this view opens, shown only here and never kept.${silent.some((p) => p.key === 'cursor') ? ' Cursor keeps the files it changed in its chats too, so some are missing here until then.' : ''}`, silent.map((p) => button(p, 'prompts', `Show ${p.name}'s Prompts`)).join('')));
  if (missing.length) parts.push(line(`${escapeHtml(list(missing))} ${missing.length === 1 ? 'keeps' : 'keep'} session records here too. Add ${missing.length === 1 ? 'it' : 'one'} to see the files several apps changed. Atlas scans again and keeps only file paths and times from ${missing.length === 1 ? 'it' : 'them'}.`, missing.map((p) => button(p, 'add', `Add ${p.name}`)).join('')));
  const read = net.peers.filter((p) => p.included);
  if (read.length) parts.push(line(`${escapeHtml(list(read))} ${read.length === 1 ? 'is' : 'are'} here because you added ${read.length === 1 ? 'it' : 'them'}. Every scan${uiState.activeState?.isEditor ? ' of an editor' : ''} reads ${read.length === 1 ? 'it' : 'them'} until you leave ${read.length === 1 ? 'it' : 'one'} out; Atlas then scans again.`, [...shown.map((p) => button(p, 'hide', `Hide ${p.name}'s Prompts`, 'link-btn')), ...read.map((p) => button(p, 'leave', `Leave Out ${p.name}`, 'link-btn'))].join('')));
  box.innerHTML = parts.join('');
  box.classList.toggle('hidden', !parts.length);
  for (const b of box.querySelectorAll('button')) {
    b.addEventListener('click', async () => {
      const key = b.dataset.peer;
      if (b.dataset.act === 'add') return changePeerApps({ include: [key] });
      if (b.dataset.act === 'leave') return changePeerApps({ leaveOut: [key] });
      try {
        await apiRequest('/api/peer-apps', 'POST', b.dataset.act === 'prompts' ? { showPrompts: [key] } : { hidePrompts: [key] });
        await renderNetworkView();
      } catch (err) {
        showToast(`Could not save that: ${err.message}`);
      }
    });
  }
}

/* Beside the map the panel is always there. In the other views a file's details stand in it only
   when they were asked for, until they are closed; Network also shows its Preview there, while
   the pointer is on a change or until one that was clicked is closed. */
function showDetailsBeside(on) {
  document.getElementById('explorer-view').classList.toggle('details-asked', on);
}
function showPreviewInNetwork(shown) {
  const view = document.getElementById('explorer-view');
  if (shown?.kept) showDetailsBeside(false);
  view.classList.toggle('preview-open', Boolean(shown));
  view.classList.toggle('preview-over', Boolean(shown) && !shown.kept);
  const panel = document.getElementById('provenance-inspector');
  panel.setAttribute('aria-label', shown ? 'Preview' : 'Details');
  if (!shown || shown.kept) return;
  const pane = panel.parentElement.getBoundingClientRect();
  view.classList.toggle('preview-left', shown.side(pane, panel.offsetWidth) === 'left');
}

/* The network of prompts and files (prompt-network.js), read when the view opens */
let networkView = null;
async function renderNetworkView() {
  const body = document.getElementById('network-body');
  if (!body || !uiState.activeState?.scan) return;
  const params = new URLSearchParams();
  if (uiState.networkDays) params.set('days', uiState.networkDays);
  if (uiState.networkProject) params.set('project', uiState.networkProject);
  // Opened from a file on the map: its whole story, in the project it is in
  const wanted = uiState.networkFile || null;
  uiState.networkFile = null;
  // Opened from Wrapped's skills
  const wantSkills = uiState.networkSkills;
  uiState.networkSkills = false;
  if (wanted) params.set('file', wanted);
  const ticket = (uiState.networkTicket = (uiState.networkTicket || 0) + 1);
  if (!networkView) {
    const box = document.getElementById('network-search');
    box.addEventListener('input', () => networkView.search(box.value));
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && box.value) {
        e.stopPropagation();
        box.value = '';
        networkView.search('');
      } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault();
        networkView.enterResults();
      }
    });
    const onAllProjects = () => {
      uiState.networkProject = 'all';
      box.focus();
      renderNetworkView();
    };
    networkView = createPromptNetworkView({
      root: body, preview: document.getElementById('network-preview'), escapeHtml, pluralize, appMark, onAllProjects,
      onPreview: showPreviewInNetwork,
      onWider: (wide) => document.getElementById('explorer-view').classList.toggle('preview-wide', wide),
      loadChange: async (asked) => (await apiRequest('/api/prompt-network/change', 'POST', asked)).change,
      loadReasoning: async (asked) => (await apiRequest('/api/prompt-network/reasoning', 'POST', asked)).reasoning
    });
    // A mark's own icon replaces the logo once it has loaded, and goes when there is none
    body.addEventListener('load', (e) => {
      const mark = e.target.closest?.('.net-app-mark');
      if (!mark) return;
      loadedMarks.add(e.target.getAttribute('src'));
      mark.classList.add('has-image');
    }, true);
    body.addEventListener('error', (e) => e.target.closest?.('.net-app-mark') && e.target.remove(), true);
  }
  networkView.clear();
  body.innerHTML = '<p class="insight-quiet">Reading the session records…</p>';
  let net;
  try {
    net = (await apiRequest(`/api/prompt-network?${params}`, 'GET')).network;
  } catch (err) {
    if (ticket !== uiState.networkTicket || err.message === 'WRAPPED_CANCELLED') return;
    // The chosen project belongs to an earlier scan
    if (err.message === 'UNKNOWN_PROJECT') {
      uiState.networkProject = null;
      // Still opened for that file, or for the skills
      uiState.networkFile = wanted;
      uiState.networkSkills = wantSkills;
      return renderNetworkView();
    }
    body.innerHTML = '<p class="insight-quiet">The session records could not be read.</p>';
    return;
  }
  if (ticket !== uiState.networkTicket) return;
  document.getElementById('network-days').innerHTML = [`<option value="">All time</option>`]
    .concat(net.dayChoices.map((d) => `<option value="${d}"${net.days === d ? ' selected' : ''}>Last ${d} days</option>`))
    .join('');
  document.getElementById('network-project').innerHTML = [`<option value="all"${net.projectId ? '' : ' selected'}>All projects</option>`]
    .concat(net.projects.map((p) => `<option value="${escapeHtml(p.id)}"${net.projectId === p.id ? ' selected' : ''}>${escapeHtml(p.name)}</option>`))
    .join('');
  renderNetworkPeers(net);
  if (!net.prompts.length) {
    const where = net.projectId ? 'in this project' : 'in this period';
    const why = !net.numbers.prompts
      ? `No prompts ${where}. The network needs the session records of an app that keeps them.`
      : net.onlyFromHistory
        ? `${pluralize(net.numbers.prompts, 'prompt')} ${where}, known only from Claude Code's prompt history. It deleted the records of these sessions, and with them which files they looked at or changed.`
        : `${pluralize(net.numbers.prompts, 'prompt')} ${where}, and no record of a file one looked at or changed.`;
    const go = [
      net.filledProject ? `<button type="button" class="chip-btn" data-network-project="${escapeHtml(net.filledProject.id)}">Show ${escapeHtml(net.filledProject.name)}</button>` : '',
      net.projectId && net.projects.length > 1 ? '<button type="button" class="chip-btn" data-network-project="all">Show All Projects</button>' : ''
    ].join('');
    body.innerHTML = `<p class="insight-quiet">${why}</p>${go ? `<div class="net-empty">${go}</div>` : ''}`;
    for (const b of body.querySelectorAll('[data-network-project]')) {
      b.addEventListener('click', () => {
        uiState.networkProject = b.dataset.networkProject;
        document.getElementById('network-project').focus();
        renderNetworkView();
      });
    }
    return;
  }
  networkView.show(net);
  if (wantSkills && !networkView.openSkills()) showToast('The prompts listed here used no skill.');
  if (!wanted) return;
  uiState.networkProject = net.projectId || 'all';
  if (!net.openFile || !networkView.openFile(net.openFile)) showToast('The records name no prompt that changed this file.');
}

/* The prompts that used skills, in the Network view, from Wrapped's Skills: the same project and,
   where it is one of Network's own, the same period */
function showSkillPrompts() {
  uiState.networkSkills = true;
  uiState.networkFile = null;
  uiState.networkDays = uiState.wrappedRange ? null : uiState.wrappedDays;
  uiState.networkProject = uiState.wrappedProject || 'all';
  document.getElementById('network-search').value = '';
  networkView?.search('');
  uiState.switchTab('network');
}

/* A file's story in the Network view, from its details on the map */
function showFileStory(artifactId) {
  uiState.networkFile = artifactId;
  uiState.networkDays = null;
  uiState.networkProject = null;
  document.getElementById('network-search').value = '';
  networkView?.search('');
  uiState.switchTab('network');
}

/* How much space a cleanup gives back, and by how much the disk's free space grows. A file in the
   Quarantine still takes its space, so the figures are for after it is deleted there. */
function growthPercentText(percent) {
  if (percent < 0.1) return 'less than 0.1%';
  return `${percent < 10 ? percent.toFixed(1).replace(/\.0$/, '') : Math.round(percent).toLocaleString('en-US')}%`;
}

function spaceCardHtml(space) {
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
function suggestionsCardHtml(plan) {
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

function reviewGroupsCardHtml(review) {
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

/* What each AI extension of VS Code (or an editor built on it) left: the extension itself, what
   it stores, its chats and logs, versions the editor replaced, and where its sessions are when
   they are kept outside the editor. */
function extensionRowHtml(e, largest) {
  const places = e.places.map((p) => `${p.label} ${formatBytes(p.bytes)}`).join(' · ');
  const meta = [pluralize(e.count, 'file'), e.sessions ? pluralize(e.sessions, 'conversation') : '', e.newestChange ? `last changed ${formatDate(e.newestChange)}` : ''].filter(Boolean).join(' · ');
  const old = e.old
    ? `<span class="suggestion-meta">${pluralize(e.old.versions.length, 'earlier version')} the editor no longer uses: ${formatBytes(e.old.bytes)} (${e.old.versions.slice(0, 4).map((v) => escapeHtml(v)).join(', ')}${e.old.versions.length > 4 ? ', …' : ''})</span>`
    : '';
  const elsewhere = e.elsewhere
    ? `<span class="suggestion-meta">${e.elsewhere.included ? 'Its own folder' : 'Its sessions are kept in'} <span class="mono">${escapeHtml(shortPath(e.elsewhere.folder))}</span>${e.elsewhere.included ? ' is part of this scan, with the sessions started outside the editor.' : ', outside the editor, and are not counted here.'}</span>`
    : '';
  return `
    <div class="suggestion-row review-group-row">
      <span class="suggestion-main">
        <span class="suggestion-folder"><strong>${extensionLogo(e.key)}${escapeHtml(e.name)}</strong>${e.status === 'not-installed' ? ' <span class="extension-tag">No longer installed</span>' : ''}</span>
        <span class="suggestion-meta">${escapeHtml(meta)}</span>
        <span class="suggestion-meta">${escapeHtml(places)}</span>
        ${old}
        ${elsewhere}
        <span class="suggestion-bar"><span style="width:${Math.max(2, Math.round((e.bytes / largest) * 100))}%"></span></span>
        <span class="review-group-actions">
          ${e.old?.movable ? `<button class="secondary-btn" type="button" data-extension-old="${escapeHtml(e.key)}">Move Earlier Versions to Quarantine…</button>` : ''}
          ${e.elsewhere ? `<button class="${e.elsewhere.included ? 'link-btn' : 'secondary-btn'}" type="button" data-extension-home="${escapeHtml(e.key)}" data-add="${e.elsewhere.included ? '' : '1'}">${e.elsewhere.included ? 'Leave Its Folder Out' : 'Add to the Scan'}</button>` : ''}
          <button class="link-btn" type="button" data-extension-map="${escapeHtml(e.key)}">Show on the Map</button>
        </span>
      </span>
      <span class="insight-num">${formatBytes(e.bytes)}</span>
    </div>`;
}

function extensionsCardHtml(x) {
  if (!x) return '';
  const rest = [
    x.other.count ? `${pluralize(x.other.extensions, 'other extension')}: ${formatBytes(x.other.bytes)}` : '',
    x.editor.count ? `the editor itself: ${formatBytes(x.editor.bytes)}` : ''
  ].filter(Boolean).join(' · ');
  if (!x.extensions.length) {
    return uiState.activeState?.isEditor
      ? insightCard('AI extensions', `<p class="insight-quiet">No AI extension Artifact Atlas knows left files in this editor.${rest ? ` Counted apart: ${escapeHtml(rest)}.` : ''}</p>`, { wide: true })
      : '';
  }
  const largest = Math.max(...x.extensions.map((e) => e.bytes), 1);
  return insightCard(
    'AI extensions',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${formatBytes(x.extensions.reduce((s, e) => s + e.bytes, 0))}</div>
         <div class="insight-meta">${pluralize(x.extensions.length, 'AI extension')} left files in this editor${x.extensions.some((e) => e.elsewhere?.included) ? ' and in folders of their own' : ''}</div>
       </div>
       <div><p class="insight-quiet">Told apart by the folder each file is in.${rest ? ` Counted apart: ${escapeHtml(rest)}.` : ''}</p></div>
     </div>
     <div class="suggestion-list">${x.extensions.map((e) => extensionRowHtml(e, largest)).join('')}</div>`,
    { wide: true }
  );
}

/* Projects this app shares with other AI apps the user added: each file once, by who wrote it
   (src/graph/peer-links.js). A file several wrote is not split: whose bytes are whose is not recorded. */
function sharedProjectsCardHtml(x) {
  const state = uiState.activeState;
  const known = state?.peerApps || [];
  const app = state?.application?.name || 'This app';
  const missing = state?.isDemoEnvironment ? [] : known.filter((p) => !p.included);
  const read = state?.isDemoEnvironment ? [] : known.filter((p) => p.included);
  const addButtons = missing.map((p) => `<button class="secondary-btn" type="button" data-peer-app="${escapeHtml(p.key)}" data-add="1">Add ${escapeHtml(p.name)}</button>`).join('');
  const leaveButtons = read.map((p) => `<button class="link-btn" type="button" data-peer-app="${escapeHtml(p.key)}">Stop Reading ${escapeHtml(p.name)}</button>`).join('');
  const actions = addButtons || leaveButtons ? `<div class="settings-actions">${addButtons}${leaveButtons}</div>` : '';
  if (!x) {
    if (!missing.some((p) => p.inProjects)) return '';
    const names = nameList(missing.map((p) => p.name));
    return insightCard('Shared projects', `<p class="insight-quiet">Which files in your projects ${escapeHtml(names)} wrote is not known to this scan. Add ${missing.length === 1 ? 'it' : 'them'} to tell apart projects you use with ${escapeHtml(app)} too. Only file paths and times are kept from the session records, never a prompt.</p>${actions}`, { wide: true });
  }
  const others = x.apps.map((a) => a.name);
  if (!x.projects.length && !state?.workspaces?.length) {
    return insightCard('Shared projects', `<p class="insight-quiet">The projects here are known only from recognised records, so their files are not counted. Network shows the files several apps changed.</p>${actions}`, { wide: true });
  }
  if (!x.projects.length) {
    return insightCard('Shared projects', `<p class="insight-quiet">No project that both ${escapeHtml(app)} and ${escapeHtml(nameList(others, 'disjunction'))} worked in was found.</p>${actions}`, { wide: true });
  }
  // One colour per app in every row, whatever is missing from it
  const partsOf = (r) =>
    [
      { name: `Only ${app}`, slot: 1, ...r.own },
      ...x.apps.map((a, i) => ({ name: `Only ${a.name}`, slot: i > 1 ? 1 : 2, striped: i > 0, ...r.peers[a.key] })),
      { name: x.apps.length > 1 ? 'More than one of them' : 'Both', slot: 3, ...r.several },
      ...(r.none ? [{ name: 'No record of either', slot: 'other', ...r.none }] : [])
    ].map((p) => (p.name === 'No record of either' && x.apps.length > 1 ? { ...p, name: 'No record of any' } : p));
  const bar = (r, label) => segmentedBarHtml(partsOf(r).filter((p) => p.bytes > 0).map((p) => ({ name: p.name, slot: p.slot, striped: p.striped, value: p.bytes, figure: formatBytes(p.bytes) })), { label, unit: '' });
  const table = (r) =>
    partsOf(r)
      .filter((p) => p.count > 0)
      .map((p) => `<div class="insight-row"><span class="shared-part"><span class="viz-swatch viz-s-${p.slot}${p.striped ? ' viz-striped' : ''}"></span>${escapeHtml(p.name)}</span><span class="insight-num">${formatBytes(p.bytes)} <span class="insight-quiet">${pluralize(p.count, 'file')}</span></span></div>`)
      .join('');
  const rows = x.projects
    .slice(0, 12)
    .map((r) => {
      const sessions = [`${pluralize(r.sessions, 'session')} of ${app}`, ...x.apps.map((a) => `${r.peerSessions[a.key].toLocaleString('en-US')} of ${a.name}`)].join(', ');
      return `<details class="shared-project"${x.projects.length === 1 ? ' open' : ''}><summary><span class="shared-project-name"><strong>${escapeHtml(r.name)}</strong> <span class="mono">${escapeHtml(shortPath(r.path))}</span></span><span class="insight-num">${formatBytes(r.bytes)}</span></summary>
        <p class="insight-quiet">${escapeHtml(sessions)}</p>${x.projects.length === 1 ? '' : bar(r, `${r.name} by who wrote it`)}${table(r)}</details>`;
    })
    .join('');
  const notes = [
    'A file several apps wrote is counted once and not split: whose part is whose is not recorded.',
    x.everyFile ? 'No record means you, another program, or a command that does not say what it makes.' : 'Only files a session recorded are counted here. To count the rest of these projects, allow whole project folders under Permissions.',
    x.everyFile && !x.dependencies ? 'Dependency and Git folders are left out, as set under Permissions.' : ''
  ].filter(Boolean).join(' ');
  return insightCard(
    'Shared projects',
    `<div class="insight-split">
       <div><div class="insight-figure">${formatBytes(x.bytes)}</div><div class="insight-meta">in ${pluralize(x.projects.length, 'project')} ${escapeHtml(nameList([app, ...others]))} worked in, each file counted once</div></div>
       <div>${bar({ own: x.totals.own, peers: x.totals.peers, several: x.totals.several, none: x.totals.none }, 'Shared projects by who wrote the files')}</div>
     </div>
     <div class="shared-projects">${rows}</div>${x.projects.length > 12 ? `<p class="insight-quiet">${pluralize(x.projects.length - 12, 'smaller project')} not shown; all are in the total.</p>` : ''}
     <p class="insight-quiet">${escapeHtml(notes)}</p>${actions}`,
    { wide: true }
  );
}

/* Caches AI tools share with other programs: measured on request, never anyone's leftovers,
   never cleaned up from here. Each row says which tool clears it. */
function sharedCachesCardHtml(shared) {
  const intro = '<p class="insight-quiet">Packages npx and uvx fetch to start MCP servers, browsers that browser tools download, models from Hugging Face. Other programs use them too, so they are not counted as any app\'s leftovers and are never cleaned up from here.</p>';
  if (!shared) {
    return insightCard('Caches AI tools share', `${intro}<button id="shared-measure-btn" class="secondary-btn" type="button">Measure</button>`);
  }
  if (!shared.caches.length) {
    return insightCard('Caches AI tools share', `${intro}<p class="insight-quiet">None of these caches is on this computer.</p>`);
  }
  const largest = Math.max(...shared.caches.map((c) => c.bytes), 1);
  // A row's id is `<cache id>:<folder>`; the cache id picks the tool's logo
  const rows = shared.caches
    .map(
      (c) => `
      <div class="suggestion-row shared-row">
        <span class="suggestion-main">
          <span class="suggestion-folder"><strong>${brandLogo(logoFor('forSharedCache', String(c.id).split(':')[0]))}${escapeHtml(c.name)}</strong> <span class="mono">${escapeHtml(shortPath(c.path))}</span></span>
          <span class="suggestion-meta">${c.truncated ? 'at least ' : ''}${pluralize(c.files, 'file')} · ${escapeHtml(c.usedBy)}${c.newestChange ? ` · last changed ${escapeHtml(formatDate(c.newestChange))}` : ''}</span>
          ${c.clearWith ? `<span class="suggestion-meta">Cleared with <code>${escapeHtml(c.clearWith)}</code></span>` : ''}
          <span class="suggestion-bar"><span style="width:${Math.max(2, Math.round((c.bytes / largest) * 100))}%"></span></span>
          <button class="link-btn" type="button" data-reveal="shared-cache:${escapeHtml(c.id)}" data-label="${escapeHtml(c.name)}">Show in ${escapeHtml(fileManagerName())}</button>
        </span>
        <span class="insight-num">${c.truncated ? '≥ ' : ''}${formatBytes(c.bytes)}</span>
      </div>`
    )
    .join('');
  return insightCard('Caches AI tools share', `${intro}<div class="suggestion-list">${rows}</div><button id="shared-measure-btn" class="link-btn insight-link" type="button">Measure Again</button>`, { wide: true });
}

function updateSuggestionPick() {
  const plan = uiState.suggestions;
  if (!plan?.groups) return;
  const picked = plan.groups.filter((g) => uiState.suggestionPicks[g.id] !== false);
  document.getElementById('suggestion-figure').textContent = formatBytes(picked.reduce((sum, g) => sum + g.bytes, 0));
  document.getElementById('suggestion-meta').textContent = `${pluralize(picked.length, 'folder')} picked, of ${formatBytes(plan.bytes)} the app has left untouched`;
  document.getElementById('suggestion-clean-btn').disabled = picked.length === 0;
}

/* Safe files nobody has used for a while: moved to the Quarantine together, deleted after a wait
   unless their app makes them again. */
function unusedCardHtml(plan) {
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

async function openUnusedCleanup() {
  await openScheduledCleanup(() => apiRequest('/api/cleanup/unused/prepare', 'POST', { minDays: uiState.unusedDays || 30 }));
}

async function openSuggestedCleanup() {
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
    showToast(
      `Moved ${pluralize(res.movedCount, 'file')} (${formatBytes(res.movedBytes)}). They are deleted on ${formatDate(res.purgeAt)} unless you put them back.${
        res.blockedCount ? ` ${pluralize(res.blockedCount, 'file')} stayed where ${res.blockedCount === 1 ? 'it was' : 'they were'}.` : ''
      }`,
      7000
    );
  } catch (err) {
    showToast(`Nothing was moved: ${err.message.replace(/^CLEANUP_CONFIRMATION_EXPIRED: /, '')}`);
    document.getElementById('unused-modal').classList.add('hidden');
  } finally {
    clearInterval(progress);
  }
}

function bindUnusedEvents() {
  const close = () => document.getElementById('unused-modal').classList.add('hidden');
  document.getElementById('close-unused-modal-btn').addEventListener('click', close);
  document.getElementById('cancel-unused-modal-btn').addEventListener('click', close);
  document.getElementById('confirm-unused-btn').addEventListener('click', confirmUnusedCleanup);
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
  const setKept = async (groupId, keep) => {
    try {
      await apiRequest('/api/review-groups/keep', 'POST', { groupId, keep });
      renderInsightsView();
    } catch (err) {
      showToast(`Could not save that: ${err.message}`);
    }
  };
  box.querySelectorAll('[data-review-keep]').forEach((btn) => btn.addEventListener('click', () => setKept(btn.dataset.reviewKeep, true)));
  box.querySelectorAll('[data-review-unkeep]').forEach((btn) => btn.addEventListener('click', () => setKept(btn.dataset.reviewUnkeep, false)));
  box.querySelectorAll('[data-suggest-again]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        await apiRequest('/api/cleanup/suggest-again', 'POST', { id: btn.dataset.suggestAgain });
        renderInsightsView();
      } catch (err) {
        showToast(`Could not save that: ${err.message}`);
      }
    })
  );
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

async function exportReport() {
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

/* =========================================================================
   EXPLORER CONTROLS, TREEMAP VIEW & QUARANTINE VAULT (Sections 6 & 9)
   ========================================================================= */

/* Search and the risk and origin filters look through every file of the scan. The marks on
   the open level are dimmed as before; the matches are listed in the details panel. */
let scanSearchTimer = null;
function scheduleScanSearch() {
  clearTimeout(scanSearchTimer);
  scanSearchTimer = setTimeout(runScanSearch, 250);
}

function scanSearchActive() {
  return Boolean(uiState.searchQuery) || uiState.filterRisk !== 'ALL' || uiState.filterConfidence !== 'ALL';
}

const scanSearchDescription = () => ({ query: uiState.searchQuery, risk: uiState.filterRisk, origin: uiState.filterConfidence });

/* What the search found, over the map, and whether the open level holds any of it. */
let scanSearchFound = null;
function renderMapSearchNote() {
  const mapNote = document.getElementById('map-search-note');
  const found = scanSearchFound;
  if (!mapNote || !found) return;
  const what = found.query ? `“${found.query}”` : 'these filters';
  const here = Object.keys(uiState.mapMatches?.counts || {}).length;
  mapNote.textContent = found.total === 0
    ? `No files in this scan match ${what}. Files already moved to the Quarantine are not searched: look in the Quarantine tab.`
    : `${pluralize(found.total, 'file')} ${found.total === 1 ? 'matches' : 'match'} ${what}${here ? '' : `, ${found.total === 1 ? 'but not' : 'none of them'} in the part of the map that is open`}. ${found.total === 1 ? 'It is' : 'They are'} listed beside the map.`;
  mapNote.classList.toggle('is-line', found.total > 0);
  mapNote.classList.remove('hidden');
}

const fileRowHtml = (n, i) => `
      <button type="button" class="search-row" data-index="${i}">
        <span class="legend-dot ${RISK_DOT_CLASS[n.riskCategory] || ''}"></span>
        <span class="search-row-name">${escapeHtml(n.label)}</span>
        <span class="search-row-size">${formatBytes(n.sizeBytes)}</span>
        <span class="search-row-path mono">${escapeHtml(shortPath(n.metadata.canonicalPath))}</span>
      </button>`;

let scanSearchRequest = 0;
async function runScanSearch() {
  clearTimeout(scanSearchTimer);
  const box = document.getElementById('search-results');
  if (!box) return;
  const mapNote = document.getElementById('map-search-note');
  const request = ++scanSearchRequest;
  const hide = () => {
    box.classList.add('hidden');
    box.innerHTML = '';
    scanSearchFound = null;
    if (mapNote) mapNote.classList.add('hidden');
  };
  if (!scanSearchActive() || !uiState.activeState) {
    uiState.mapMatches = null;
    hide();
    return;
  }
  const description = scanSearchDescription();
  const levelId = uiState.mapLevel?.id || null;
  let res;
  try {
    res = await apiRequest('/api/search', 'POST', { ...description, levelId });
  } catch (err) {
    if (request !== scanSearchRequest) return;
    // What was found before does not answer this search
    uiState.mapMatches = null;
    hide();
    showToast(`Could not search: ${err.message}`);
    return;
  }
  // A newer search, or a search in a newer scan, may have started meanwhile
  if (request !== scanSearchRequest) return;
  if (levelId && levelId === uiState.mapLevel?.id) {
    uiState.mapMatches = { levelId, key: JSON.stringify(description), counts: res.matches || {} };
  } else if (uiState.mapMatches?.key !== JSON.stringify(description)) {
    // Another level was opened meanwhile
    scheduleScanSearch();
  }
  box.classList.remove('hidden');
  // The results are at the top of the side panel, which may be scrolled down
  const inspector = document.getElementById('provenance-inspector');
  if (inspector) inspector.scrollTop = 0;
  scanSearchFound = { ...description, total: res.total };
  renderMapSearchNote();
  const rows = res.results.map(fileRowHtml).join('');
  box.innerHTML = `
    <div class="inspector-section">
      <div class="search-head">
        <div class="inspector-section-title">${res.total === 0 ? 'No files match' : `${pluralize(res.total, 'file')} ${res.total === 1 ? 'matches' : 'match'} · ${formatBytes(res.bytes)}`}</div>
        <button type="button" class="link-btn" id="search-clear-btn">Clear</button>
      </div>
      ${res.total > res.results.length ? `<div class="inspector-note">Showing the ${res.results.length} largest. Narrow the search or the filters to see others.</div>` : ''}
      <div class="search-list">${rows}</div>
      ${res.total > 0 ? `<button id="search-select-all-btn" class="secondary-btn" type="button">Select All ${pluralize(res.total, 'File')}</button>` : ''}
    </div>`;
  box.querySelectorAll('.search-row').forEach((row) => {
    row.addEventListener('click', () => selectNodeInGraph(res.results[Number(row.dataset.index)]));
  });
  document.getElementById('search-clear-btn').addEventListener('click', () => {
    uiState.searchQuery = '';
    uiState.filterRisk = 'ALL';
    uiState.filterConfidence = 'ALL';
    document.getElementById('graph-search-input').value = '';
    document.getElementById('filter-risk').value = 'ALL';
    document.getElementById('filter-confidence').value = 'ALL';
    runScanSearch();
  });
  const selectAll = document.getElementById('search-select-all-btn');
  if (selectAll) {
    selectAll.addEventListener('click', async () => {
      try {
        const count = await selectByDescription({ kind: 'search', ...description });
        showToast(`Selected ${pluralize(count, 'file')}. Every file is reviewed before it moves.`);
      } catch (err) {
        showToast(`Could not select files: ${err.message}`);
      }
    });
  }
}

/* A long page's parts in a menu of the toolbar: choosing one goes there */
function bindPartsMenu(menuId, bodyId) {
  const menu = document.getElementById(menuId);
  const body = document.getElementById(bodyId);
  const parts = () => [...body.querySelectorAll('.wrapped-section-title, .insight-title')];
  const fill = () => {
    const list = parts();
    menu.innerHTML = `<option value="">Go to…</option>${list.map((el, i) => `<option value="${i}">${escapeHtml(el.textContent.trim())}</option>`).join('')}`;
    menu.classList.toggle('hidden', list.length < 2);
  };
  menu.addEventListener('change', () => {
    const el = menu.value === '' ? null : parts()[Number(menu.value)];
    menu.value = '';
    if (!el) return;
    (el.closest('.insight-card') || el).scrollIntoView({ block: 'start' });
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  });
  new MutationObserver(fill).observe(body, { childList: true });
  fill();
}

function bindExplorerControls() {
  const switchTab = (tab) => {
    uiState.activeTab = tab;
    document.getElementById('explorer-view').dataset.tab = tab;
    for (const tools of document.querySelectorAll('.view-tools')) tools.classList.toggle('hidden', tools.dataset.for !== tab);
    for (const name of ['graph', 'treemap', 'insights', 'wrapped', 'network', 'quarantine']) {
      const btn = document.getElementById(`tab-${name}-btn`);
      btn.classList.toggle('active', tab === name);
      btn.setAttribute('aria-selected', String(tab === name));
    }

    document.getElementById('panel-graph').classList.toggle('hidden', tab !== 'graph');
    document.getElementById('panel-network').classList.toggle('hidden', tab !== 'network');
    document.getElementById('panel-insights').classList.toggle('hidden', tab !== 'insights');
    document.getElementById('panel-wrapped').classList.toggle('hidden', tab !== 'wrapped');
    document.getElementById('panel-treemap').classList.toggle('hidden', tab !== 'treemap');
    document.getElementById('panel-quarantine').classList.toggle('hidden', tab !== 'quarantine');

    document.getElementById('explorer-view').classList.toggle('on-network', tab === 'network');
    showDetailsBeside(false);
    // A change that was read is gone when the view is left
    if (tab !== 'network') networkView?.clear();

    if (tab === 'graph') resizeCanvas();
    if (tab === 'treemap') renderTreemapView();
    if (tab === 'quarantine') renderQuarantineVaultView();
    if (tab === 'insights') renderInsightsView();
    if (tab === 'wrapped') renderWrappedView();
    if (tab === 'network') renderNetworkView();
  };
  uiState.switchTab = switchTab;

  document.getElementById('tab-graph-btn').addEventListener('click', () => switchTab('graph'));
  document.getElementById('tab-treemap-btn').addEventListener('click', () => switchTab('treemap'));
  document.getElementById('tab-quarantine-btn').addEventListener('click', () => switchTab('quarantine'));
  document.getElementById('tab-insights-btn').addEventListener('click', () => switchTab('insights'));
  document.getElementById('tab-wrapped-btn').addEventListener('click', () => switchTab('wrapped'));
  document.getElementById('tab-network-btn').addEventListener('click', () => switchTab('network'));
  for (const id of ['network-days', 'network-project']) {
    document.getElementById(id).addEventListener('change', (e) => {
      uiState[id === 'network-days' ? 'networkDays' : 'networkProject'] = e.target.value || null;
      renderNetworkView();
    });
  }
  document.getElementById('wrapped-days').addEventListener('change', (e) => {
    if (e.target.value === 'range') return;
    uiState.wrappedRange = null;
    uiState.wrappedDays = e.target.value === 'all' ? null : Number(e.target.value);
    renderWrappedView();
  });
  document.getElementById('wrapped-extension').addEventListener('change', (e) => {
    pickWrappedExtension(e.target.value);
    renderWrappedView();
  });
  document.getElementById('wrapped-project').addEventListener('change', (e) => {
    uiState.wrappedProject = e.target.value || null;
    renderWrappedView();
  });
  document.getElementById('insights-report-btn').addEventListener('click', exportReport);

  document.getElementById('graph-search-input').addEventListener('input', (e) => {
    uiState.searchQuery = e.target.value.trim();
    scheduleScanSearch();
  });

  document.getElementById('filter-confidence').addEventListener('change', (e) => {
    uiState.filterConfidence = e.target.value;
    scheduleScanSearch();
  });

  document.getElementById('filter-risk').addEventListener('change', (e) => {
    uiState.filterRisk = e.target.value;
    scheduleScanSearch();
  });

  document.getElementById('toggle-focus-mode-btn').addEventListener('click', (e) => {
    if (!uiState.activeTrace) {
      showToast('Select an item on the map first.');
      return;
    }
    uiState.focusMode = !uiState.focusMode;
    e.currentTarget.classList.toggle('active', uiState.focusMode);
  });

  document.getElementById('select-low-risk-btn').addEventListener('click', async () => {
    if (!uiState.activeState) return;
    try {
      const count = await selectByDescription({ kind: 'safe' });
      showToast(
        count > 0
          ? `Selected ${pluralize(count, 'file')} that ${count === 1 ? 'is' : 'are'} safe to remove.`
          : 'Nothing here is marked safe to remove.'
      );
    } catch (err) {
      showToast(`Could not select files: ${err.message}`);
    }
  });

  document.getElementById('reset-camera-btn').addEventListener('click', () => {
    // Marks the user moved go back to their places too
    uiState.marksMoved = false;
    uiState.levelLayout = null;
    fitCameraToGraph();
  });

  document.getElementById('treemap-group-by').addEventListener('change', (e) => {
    uiState.treemapGroupBy = e.target.value;
    renderTreemapView();
  });
  document.getElementById('sizes-search').addEventListener('input', (e) => {
    uiState.sizesQuery = e.target.value.trim();
    renderTreemapView();
  });
  document.getElementById('sizes-order').addEventListener('change', (e) => {
    uiState.sizesOrder = e.target.value;
    renderTreemapView();
  });
  document.getElementById('details-close').addEventListener('click', () => showDetailsBeside(false));
  bindPartsMenu('insights-parts', 'insights-body');
  bindPartsMenu('wrapped-parts', 'wrapped-body');

  bindScanPermissionEvents();
  document.getElementById('cancel-scan-btn').addEventListener('click', async () => {
    // The window goes back at once; the scan stops at its next step and keeps nothing
    uiState.cancelledRun = scanRun;
    endScanRun();
    showScanPermission(null);
    leaveScanningView();
    showToast('Scan cancelled.');
    try {
      await apiRequest('/api/scan/cancel', 'POST');
    } catch {
      // The scan request reports how it ended
    }
  });
}

// Session names as the map shows them, for the Sizes tab
// (asked for once per scan, however many rows wait for them)
let sessionLabelsAsked = null;
function loadSessionLabels() {
  const state = uiState.activeState;
  if (sessionLabelsAsked?.state !== state) sessionLabelsAsked = { state, done: readSessionLabels(state) };
  return sessionLabelsAsked.done;
}
async function readSessionLabels(state) {
  try {
    const res = await apiRequest('/api/map/level', 'POST', { levelId: 'sessions' });
    // A newer scan has sessions of its own
    if (state !== uiState.activeState) return;
    uiState.sessionLabels = new Map(
      res.level.nodes
        .filter((n) => n.metadata?.session?.id)
        .map((n) => [n.metadata.session.id, n.label])
    );
  } catch {
    if (state === uiState.activeState) uiState.sessionLabels = new Map();
  }
}

function renderTreemapView() {
  const tm = uiState.activeState?.graph?.treemap;
  if (!tm) return;

  const keepBytes = tm.highRiskPhysicalBytes + tm.protectedOrUncertainPhysicalBytes;
  const shares = [
    ['dot-safe', tm.reclaimablePhysicalBytes, 'Safe to remove'],
    ['dot-review', tm.reviewPhysicalBytes, 'Review first'],
    ['dot-high', keepBytes, 'High risk or protected']
  ].filter(([, bytes]) => bytes > 0);

  const strip = document.getElementById('treemap-summary-strip');
  strip.innerHTML = `
    <div class="size-totals">
      <div class="size-total">
        <span class="metric-value">${formatBytes(tm.totalPhysicalBytes)}</span>
        <span class="metric-label">${uiState.activeState?.scan?.measuredPhysicalBytes > 0 ? `Listed files (plus ${formatBytes(uiState.activeState.scan.measuredPhysicalBytes)} measured)` : 'Total'}</span>
      </div>
      <div class="size-total">
        <span class="metric-value">${formatBytes(tm.reclaimablePhysicalBytes)}</span>
        <span class="badge badge-LOW">Safe to remove</span>
      </div>
      <div class="size-total">
        <span class="metric-value">${formatBytes(tm.reviewPhysicalBytes)}</span>
        <span class="badge badge-REVIEW">Review first</span>
      </div>
      <div class="size-total">
        <span class="metric-value">${formatBytes(keepBytes)}</span>
        <span class="badge badge-HIGH">High risk or protected</span>
      </div>
    </div>
    <div class="risk-share-bar" role="img" aria-label="Share of disk space by risk">
      ${shares
        .map(
          ([cls, bytes, label]) =>
            `<span class="${cls}" style="flex:${bytes} 1 0" title="${label}: ${formatBytes(bytes)}"></span>`
        )
        .join('')}
    </div>
  `;

  const grid = document.getElementById('treemap-grid-container');
  grid.innerHTML = '';

  const all = tm[uiState.treemapGroupBy] || tm.byGroup || [];
  const maxBytes = Math.max(1, ...all.map((c) => c.bytes));

  // Sessions are named by their prompt, as on the map (labels come with the sessions level)
  const sessionLabels = uiState.treemapGroupBy === 'bySession' ? uiState.sessionLabels || null : null;
  if (uiState.treemapGroupBy === 'bySession' && !uiState.sessionLabels) {
    loadSessionLabels().then(() => {
      if (uiState.treemapGroupBy === 'bySession') renderTreemapView();
    });
  }

  const named = all.map((c) => (sessionLabels && sessionLabels.has(c.id) ? { ...c, label: sessionLabels.get(c.id) } : c));
  const cells = sizeRows(named, { query: uiState.sizesQuery, order: uiState.sizesOrder });
  if (!cells.length && all.length) grid.innerHTML = `<p class="insight-quiet">Nothing in this list has “${escapeHtml(uiState.sizesQuery)}”.</p>`;

  // The first row stands beside the list until another is chosen
  if (!cells.some((c) => c.id === uiState.sizesRow)) uiState.sizesRow = cells[0]?.id ?? null;
  showSizeDetails(cells.find((c) => c.id === uiState.sizesRow) || null);

  cells.forEach((cell) => {
    const risk = cell.riskCategory || 'REVIEW';
    const tile = document.createElement('div');
    tile.className = 'treemap-tile';
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      tile.click();
    });
    tile.title = `${cell.label}: ${formatBytes(cell.bytes)} · ${RISK_LABELS[risk] || ''}`;
    tile.innerHTML = `
      <div class="size-row-label">
        <div class="size-row-name">${
          cell.artifactType ? iconSvg(Icons.forArtifactType(cell.artifactType), 15) : ''
        }${escapeHtml(cell.label)}</div>
        <div class="size-row-count">${pluralize(cell.artifactCount, 'file')}</div>
      </div>
      <div class="size-row-track">
        <div class="size-row-bar ${RISK_DOT_CLASS[risk] || 'dot-review'}" style="width:${Math.max(0.5, (cell.bytes / maxBytes) * 100)}%"></div>
      </div>
      <div class="size-row-value">${formatBytes(cell.bytes)}</div>
    `;

    // Clicking a row shows beside the list what it consists of
    const chosen = cell.id === uiState.sizesRow;
    tile.classList.toggle('is-chosen', chosen);
    tile.setAttribute('aria-pressed', String(chosen));
    tile.addEventListener('click', () => {
      showDetailsBeside(false);
      uiState.sizesRow = cell.id;
      for (const other of grid.querySelectorAll('.treemap-tile')) {
        other.classList.toggle('is-chosen', other === tile);
        other.setAttribute('aria-pressed', String(other === tile));
      }
      showSizeDetails(cell);
    });

    grid.appendChild(tile);
  });
}

/* Beside the list of Sizes: what the chosen row consists of, its largest files, and the way to
   them on the map. Only the row asked for last is shown. */
let sizeDetailsRequest = 0;
async function showSizeDetails(cell) {
  const request = ++sizeDetailsRequest;
  const box = document.getElementById('size-details');
  if (uiState.activeTab !== 'treemap') return;
  if (!cell) {
    box.innerHTML = '';
    return;
  }
  const groupBy = uiState.treemapGroupBy;
  let row;
  try {
    row = await apiRequest('/api/sizes/row', 'POST', { groupBy, cellId: cell.id });
  } catch (err) {
    if (request === sizeDetailsRequest) box.innerHTML = `<h3>${escapeHtml(cell.label)}</h3><p class="insight-quiet">Its files could not be read: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (request !== sizeDetailsRequest) return;
  const all = uiState.activeState?.graph?.treemap?.totalPhysicalBytes || 0;
  const share = all > 0 ? (row.bytes / all) * 100 : 0;
  const risks = ['LOW', 'REVIEW', 'HIGH', 'PROTECTED'].filter((r) => row.risks[r]);
  box.innerHTML = `
    <h3>${escapeHtml(cell.label)}</h3>
    ${cell.path ? `<p class="search-row-path mono" title="${escapeHtml(cell.path)}">${escapeHtml(shortPath(cell.path))}</p>` : ''}
    <div class="scan-total">
      <span class="scan-total-value">${formatBytes(row.bytes)}</span>
      <span class="scan-total-meta">${pluralize(row.total, 'file')} · ${share > 0 && share < 1 ? 'less than 1' : Math.round(share)}% of the listed files' size</span>
    </div>
    <div class="scan-share-bar" role="img" aria-label="Share of its space by cleanup risk">
      ${risks.map((r) => `<span class="${RISK_DOT_CLASS[r]}" style="flex:${row.risks[r].bytes} 1 0"></span>`).join('')}
    </div>
    <div class="kv-list">${risks
      .map((r) => `<div class="kv-item"><span class="kv-key"><span class="legend-dot ${RISK_DOT_CLASS[r]}"></span>${escapeHtml(RISK_LABELS[r])}</span><span class="kv-val">${pluralize(row.risks[r].count, 'file')} · ${formatBytes(row.risks[r].bytes)}</span></div>`)
      .join('')}</div>
    <div class="size-details-actions">
      <button type="button" class="secondary-btn" data-select>Select ${row.total === 1 ? 'Its File' : 'Its Files'}</button>
      <button type="button" class="link-btn" data-map>Show on Map</button>
    </div>
    <div class="inspector-section-title">${row.results.length < row.total ? `Its ${row.results.length} largest files` : row.total === 1 ? 'Its file' : 'Its files'}</div>
    <div>${row.results.map(fileRowHtml).join('')}</div>`;
  const select = async () => {
    try {
      const count = await selectByDescription({ kind: 'cell', groupBy, cellId: cell.id });
      showToast(`Selected ${pluralize(count, 'file')} in ${cell.label}.`);
    } catch (err) {
      showToast(`Could not select files: ${err.message}`);
    }
  };
  box.querySelector('[data-select]').addEventListener('click', select);
  box.querySelector('[data-map]').addEventListener('click', async () => {
    uiState.switchTab('graph');
    const levelId =
      groupBy === 'byGroup'
        ? `group:${cell.id}`
        : groupBy === 'bySession' && !cell.id.startsWith('__')
          ? `session:${cell.id}`
          : groupBy === 'byFolder' && cell.path
            ? `dir:all::${cell.path}`
            : null;
    if (levelId) await loadMapLevel(levelId);
    else clearNodeSelection();
    await select();
  });
  box.querySelectorAll('.search-row').forEach((el) => el.addEventListener('click', () => selectNodeInGraph(row.results[Number(el.dataset.index)])));
}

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

function renderQuarantineVaultView() {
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

function bindPurgeEvents() {
  document.getElementById('purge-open-btn').addEventListener('click', openPurgeModal);
  document.getElementById('close-purge-modal-btn').addEventListener('click', closePurgeModal);
  document.getElementById('cancel-purge-modal-btn').addEventListener('click', closePurgeModal);
  document.getElementById('confirm-purge-btn').addEventListener('click', confirmPurge);
}

function updateQuarantineCountPill() {
  // Called after everything that changes the Quarantine
  syncShellMenu();
  const activeCount = uiState.quarantine?.heldCount || 0;
  document.getElementById('quarantine-count-pill').textContent = Number(activeCount).toLocaleString('en-US');
}

/* =========================================================================
   BOTTOM CONTEXTUAL ACTION TOOLBAR & CLEANUP REVIEW MODAL (Section 9)
   ========================================================================= */

// Count, size and first path of the current selection. The file list lives on the server,
// so the summary is requested whenever the selection changes; the latest request wins.
let selectionSummary = { count: 0, physicalBytes: 0, firstName: null, firstPath: null };
let selectionSummaryRequest = 0;

function updateContextualToolbar(knownSummary = null) {
  const toolbar = document.getElementById('contextual-toolbar');
  const count = uiState.selectedArtifactIds.size;
  // The map marks what is selected
  uiState.lastDrawnSignature = null;

  if (count === 0) {
    toolbar.classList.add('hidden');
    selectionSummary = { count: 0, physicalBytes: 0, firstName: null, firstPath: null };
    selectionSummaryRequest += 1;
    return;
  }

  toolbar.classList.remove('hidden');
  document.getElementById('selected-count-badge').textContent = `${pluralize(count, 'file')} selected`;

  const show = (summary) => {
    selectionSummary = summary;
    document.getElementById('selected-size-label').textContent = formatBytes(summary.physicalBytes);
  };
  const request = ++selectionSummaryRequest;
  if (knownSummary) {
    show(knownSummary);
    return;
  }
  apiRequest('/api/selection/summary', 'POST', { artifactIds: Array.from(uiState.selectedArtifactIds) })
    .then((res) => {
      if (request === selectionSummaryRequest) show(res.summary);
    })
    .catch(() => {
      // The size label is informative only; the review step recomputes everything
    });
}

// Replaces the selection with files chosen by description (all safe files, a Sizes row).
let selectionRequest = 0;
async function selectByDescription(description) {
  const request = ++selectionRequest;
  const res = await apiRequest('/api/selection/resolve', 'POST', description);
  // Another choice was made meanwhile: that one stands
  if (request !== selectionRequest) return res.artifactIds.length;
  uiState.selectedArtifactIds = new Set(res.artifactIds);
  updateContextualToolbar(res.summary);
  return res.artifactIds.length;
}

function bindContextualToolbarEvents() {
  document.getElementById('ctx-inspect-btn').addEventListener('click', async () => {
    const firstId = Array.from(uiState.selectedArtifactIds)[0];
    if (!firstId) return;
    try {
      // A file found by search or picked by description may not be on the open level
      const node = uiState.nodes.find((n) => n.id === firstId) || (await apiRequest('/api/graph/trace', 'POST', { nodeId: firstId })).node;
      if (node) await selectNodeInGraph(node, true);
    } catch (err) {
      showToast(`Could not load details: ${err.message}`);
    }
  });

  document.getElementById('ctx-reveal-finder-btn').addEventListener('click', async () => {
    if (uiState.selectedArtifactIds.size === 0) return;
    const button = document.getElementById('ctx-reveal-finder-btn');
    try {
      const artifactIds = Array.from(uiState.selectedArtifactIds);
      const res = await apiRequest('/api/finder/reveal', 'POST', { artifactIds });
      if (res.chooseRegion) {
        // Spread over several folders: the user picks which one to open
        openRevealMenu(button, res.reveal, async (index) => {
          const opened = await apiRequest('/api/finder/reveal', 'POST', { artifactIds, region: index });
          const region = res.reveal.regions[index];
          showToast(`Opened ${shortPath(region.path)}: ${pluralize(region.fileCount, 'selected file')}, ${formatBytes(region.bytes)}.${opened.commandPreview ? ` ${opened.commandPreview}` : ''}`);
        });
        return;
      }
      const r = res.reveal;
      const message =
        !r || r.kind === 'file'
          ? `Showing ${selectionSummary.firstName || baseName(res.path)} in ${fileManagerName()}.`
          : `Opened ${shortPath(r.path)}, the folder that holds all ${pluralize(r.totalCount, 'selected file')}.`;
      showToast(res.commandPreview ? `${message} ${res.commandPreview}` : message);
    } catch (err) {
      showToast(`Reveal failed: ${err.message}`);
    }
  });

  document.getElementById('ctx-select-related-btn').addEventListener('click', () => {
    if (uiState.activeTrace?.relatedArtifactIds?.length > 0) {
      for (const id of uiState.activeTrace.relatedArtifactIds) {
        uiState.selectedArtifactIds.add(id);
      }
      updateContextualToolbar();
      showToast(`Added ${pluralize(uiState.activeTrace.relatedArtifactIds.length, 'related file')}.`);
    } else {
      showToast('No related files found.');
    }
  });

  document.getElementById('ctx-clear-selection-btn').addEventListener('click', () => {
    clearNodeSelection();
  });

  document.getElementById('ctx-delete-quarantine-btn').addEventListener('click', async () => {
    await openCleanupReviewModal(false);
  });
}

async function openCleanupReviewModal(allowHighRiskSingleOverride = false) {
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
function showFilesLeftSinceReview(movedCount, items, leftCount) {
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

/* =========================================================================
   MODAL DIALOG HANDLERS
   ========================================================================= */

function bindModalEvents() {
  const closePicker = () =>
    document.getElementById('app-picker-modal').classList.add('hidden');
  document.getElementById('close-picker-modal-btn').addEventListener('click', closePicker);
  document.getElementById('cancel-picker-modal-btn').addEventListener('click', closePicker);

  document.getElementById('identify-custom-bundle-btn').addEventListener('click', async () => {
    const val = document.getElementById('custom-bundle-path-input').value.trim();
    if (val) {
      await previewIdentifiedBundleInModal(val);
    }
  });

  document.getElementById('authorize-start-scan-btn').addEventListener('click', async () => {
    const bundlePath = document.getElementById('custom-bundle-path-input').value.trim();
    const wsPath = document.getElementById('custom-workspace-path-input').value.trim();
    uiState.pendingWorkspacePath = wsPath;
    await requestScan({
      bundlePath: bundlePath || null,
      workspacePath: wsPath || null
    });
  });

  const closeCleanup = () =>
    document.getElementById('cleanup-review-modal').classList.add('hidden');
  document.getElementById('close-cleanup-modal-btn').addEventListener('click', closeCleanup);
  document.getElementById('cancel-cleanup-modal-btn').addEventListener('click', closeCleanup);

  document.getElementById('confirm-quarantine-btn').addEventListener('click', async () => {
    if (!uiState.pendingReview?.confirmationToken) return;
    const confirmBtn = document.getElementById('confirm-quarantine-btn');
    if (confirmBtn.disabled) return;
    // A large selection takes minutes: the button says so and the count moves
    const label = confirmBtn.textContent;
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Moving…';
    let progress = null;
    try {
      // Started in the background; the window asks how far it is and takes the result at the end
      await apiRequest('/api/cleanup/quarantine', 'POST', {
        artifactIds: Array.from(uiState.selectedArtifactIds),
        confirmationToken: uiState.pendingReview.confirmationToken,
        allowHighRiskSingleOverride: uiState.allowHighRiskSingleOverride,
        background: true
      });
      await new Promise((resolve) => {
        progress = setInterval(async () => {
          try {
            const state = await apiRequest('/api/cleanup/quarantine/progress', 'GET');
            const p = state.progress;
            if (p && p.total) confirmBtn.textContent = `Moving ${p.done.toLocaleString('en-US')} of ${p.total.toLocaleString('en-US')}…`;
            if (!p) resolve();
          } catch {
            // Asked again on the next tick
          }
        }, 700);
      });
      clearInterval(progress);
      const res = await apiRequest('/api/cleanup/quarantine/result', 'GET');

      const leftFiles = res.leftSinceReview > 0 ? res.blockedItems || [] : [];
      if (leftFiles.length > 0) {
        showFilesLeftSinceReview(res.quarantinedEntries.length, leftFiles, res.leftSinceReview);
      } else {
        closeCleanup();
      }
      clearNodeSelection();
      showAfterMove(res);

      showToast(`Moved ${pluralize(res.quarantinedEntries.length, 'file')} to Quarantine. The space is freed when you empty old files there.`, 6000);
    } catch (err) {
      if (/BUSY_MOVING/.test(err.message || '')) {
        showToast(err.message.replace(/^BUSY_MOVING: /, ''));
        return;
      }
      const expired = /EXPLICIT_CONFIRMATION_REQUIRED/.test(err.message || '');
      showToast(
        expired
          ? 'The review is out of date (files changed, or it was open over ten minutes). Nothing was moved. Review the selection again.'
          : `Could not move to Quarantine: ${err.message}`
      );
      if (expired) closeCleanup();
    } finally {
      if (progress) clearInterval(progress);
      confirmBtn.disabled = false;
      confirmBtn.textContent = label;
    }
  });

  const closeSettings = () =>
    document.getElementById('settings-modal').classList.add('hidden');
  document.getElementById('close-settings-modal-btn').addEventListener('click', closeSettings);
  document.getElementById('done-settings-modal-btn').addEventListener('click', closeSettings);

  document.getElementById('reset-demo-sandbox-btn').addEventListener('click', async () => {
    try {
      const res = await apiRequest('/api/demo/reset', 'POST');
      renderDraggableBundles(res.availableBundles || []);
      closeSettings();
      document.getElementById('back-to-dropzone-btn').click();
      showToast('Sample data reset.');
    } catch (err) {
      showToast(`Could not reset: ${err.message}`);
    }
  });
}

/** The definitions Atlas reads other apps' session records by, and the files it left out. */
async function loadDefinitionsList() {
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

async function loadWslHomes() {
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

async function addWslHome(body) {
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

// Settings → Cleanup: what the Quarantine holds, what scheduled deletions did, and the review
// groups kept per app, each of which can be forgotten so the group is offered again.
async function loadCleanupSettings() {
  const box = document.getElementById('settings-cleanup');
  if (!box) return;
  try {
    renderCleanupSettings((await apiRequest('/api/settings/cleanup')).cleanup);
  } catch (err) {
    box.innerHTML = `<p class="inspector-note">Could not read the Quarantine: ${escapeHtml(err.message)}</p>`;
  }
}

/** How long files wait in the Quarantine, as chosen in Settings. */
function quarantineWaits() {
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
function menuBarBridge() {
  const mac = window.webkit?.messageHandlers?.atlasMenuBar;
  if (mac) return mac;
  if (!uiState.bootstrap?.windowsShell) return null;
  return { postMessage: async (value) => (value === null ? uiState.bootstrap.menuBar === true : value) };
}

/* The backend writes the summary's numbers only while it is on, so it is told each time: also at
   the start, since the item can be dragged out of the menu bar while no window is open. */
async function syncMenuBar(value = null) {
  const bridge = menuBarBridge();
  if (!bridge) return false;
  const on = (await bridge.postMessage(value)) === true;
  const { liveLeft } = await apiRequest('/api/settings/menu-bar', 'POST', { on });
  if (uiState.bootstrap) Object.assign(uiState.bootstrap, { menuBar: on, liveLeft });
  return on;
}

/* =========================================================================
   THE MENUS OUTSIDE THE WINDOW: the Dock menu on a Mac, the taskbar's jump list and the
   notification area on Windows (src/ui/shell-bridge.js)
   ========================================================================= */

function hasShellMenu() {
  return Boolean(window.webkit?.messageHandlers?.atlasDock || uiState.bootstrap?.windowsShell);
}

/* Says what those menus have to offer now. Asked after anything that changes it. */
async function syncShellMenu() {
  if (!hasShellMenu()) return;
  try {
    const scanning = uiState.scanningName || null;
    const state = await apiRequest('/api/shell', 'POST', { scanning });
    const quarantine = state.quarantineBytes > 0 ? formatBytes(state.quarantineBytes) : null;
    await window.webkit?.messageHandlers?.atlasDock?.postMessage({ recent: state.recent.map((a) => a.name), scanning, update: state.update, quarantine });
  } catch {
    // The menus keep what they had; the next change tries again
  }
}

/* An item chosen in one of those menus, or an app's row in the summary: the same as the window's
   own button for it, with the same questions. A dialog that is open is not swept away: it may be
   in the middle of a decision. */
async function handleShellAction({ action, name = '', bundleId = null, twin = null } = {}) {
  // Chosen while the window was still opening
  await uiState.ready;
  // Asked before anything else, so nothing below waits and a second click finds the first one's scan
  let app = null;
  const ofApp = action === 'scan-app' || action === 'new-files';
  if (ofApp) {
    try {
      app = (await apiRequest('/api/shell/app', 'POST', { name, bundleId, twin })).app;
    } catch (err) {
      showToast(`Could not scan ${name || 'that app'}: ${err.message}`);
      return;
    }
  }
  const openDialog = [...document.querySelectorAll('.modal-backdrop:not(.hidden)')];
  const settings = document.getElementById('settings-modal');
  if (openDialog.some((d) => d !== settings && d.id !== 'app-picker-modal')) {
    showToast('Finish or close the open window first.');
    return;
  }
  openDialog.forEach((d) => d.classList.add('hidden'));
  if (action === 'settings') return openSettingsModal();
  if (action === 'update') return showUpdateFromMenu();
  if (uiState.scanningName) {
    showToast(`${uiState.scanningName} is still being scanned.`);
    return;
  }
  if (action === 'scan') return openAppPickerModal();
  if (ofApp) {
    // What was asked last counts, not a Wrapped that waited for another app
    uiState.tabAfterScan = null;
    uiState.filesAfterScan = action === 'new-files' && Boolean(app);
    if (app) {
      uiState.menuApp = app;
      return handleDroppedOrSelectedBundle(app.bundlePath);
    }
    showToast(`${name || 'That app'} was not found on ${deviceName()}. If you moved it, choose it here.`, 8000);
    return openAppPickerModal();
  }
  if (action === 'quarantine') return showExplorerTab('quarantine');
  if (action === 'wrapped') {
    if (uiState.activeState?.scan) return showExplorerTab('wrapped');
    // Wrapped is about one scanned app: it opens when the scan of the app chosen now is done
    uiState.tabAfterScan = 'wrapped';
    showToast('Choose an app. Wrapped opens when it has been scanned.', 6000);
    return openAppPickerModal();
  }
}

/* Shows a tab whatever the window shows now. Without a scan there is only the Quarantine. */
function showExplorerTab(tab) {
  const scanned = Boolean(uiState.activeState?.scan);
  document.getElementById('empty-workspace-view').classList.add('hidden');
  document.getElementById('scanning-view').classList.add('hidden');
  const explorer = document.getElementById('explorer-view');
  explorer.classList.toggle('quarantine-only', !scanned);
  explorer.classList.remove('hidden');
  document.getElementById('back-to-dropzone-btn').classList.remove('hidden');
  uiState.switchTab(tab);
}

async function showUpdateFromMenu() {
  await checkForAppUpdate({ force: true });
  const update = uiState.update;
  if (!update?.enabled) {
    uiState.settingsTab = 'general';
    openSettingsModal();
    showToast('Checking for new versions is turned off. You can turn it on here.', 6000);
  } else if (update.updateAvailable) {
    showToast(`Artifact Atlas ${update.latestVersion} is available. Use the button at the top to update.`, 8000);
    document.getElementById('update-available-btn').focus();
  } else {
    showToast(update.error ? 'Could not reach GitHub to check for a new version.' : `Artifact Atlas ${update.currentVersion} is the latest version.`);
  }
}

/* Windows: actions come from ArtifactAtlas.exe through the backend, as an event stream. */
function listenForShellActions() {
  if (!uiState.bootstrap?.windowsShell || uiState.shellEvents) return;
  uiState.shellEvents = new EventSource('/api/shell/actions');
  uiState.shellEvents.onmessage = (e) => {
    try {
      handleShellAction(JSON.parse(e.data));
    } catch {
      // Not an action
    }
  };
}

const isLive = () => uiState.bootstrap?.mode === 'live';

async function bindFollowSetting() {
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

const CHECK_EVERY = [[0, 'Only when I press Refresh'], [60, 'Every hour'], [180, 'Every 3 hours'], [360, 'Every 6 hours'], [1440, 'Once a day']];

async function bindMenuBarSetting() {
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

function openHelp() {
  uiState.settingsTab = 'help';
  openSettingsModal();
}

/** What Settings says about the data shown; it changes with the home folder permission. */
function showSettingsFacts() {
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

function openSettingsModal() {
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

const UPDATE_BLOCKED_REASONS = {
  FOLDER_NOT_WRITABLE: 'This copy is in a folder you cannot change, and neither Applications folder can be written to',
  TRANSLOCATED: 'macOS is running this copy from a temporary location and no Applications folder can be written to',
  RUNNING_FROM_DISK_IMAGE: 'This copy runs from the disk image and no Applications folder can be written to',
  NOT_PACKAGED: 'This copy runs from source',
  NOT_MACOS: null,
  NOT_PACKAGED_WINDOWS: null
};

// A download that is not what the project published. The download page has the same file, so
// the window never leads there after one of these.
const UPDATE_REFUSED_REASONS = {
  UPDATE_SIGNED_BY_SOMEONE_ELSE: 'it was not signed by the developer of Artifact Atlas',
  UPDATE_SIGNATURE_BROKEN: 'its signature does not match its files',
  UPDATE_DIGEST_MISMATCH: 'it is not the file its release lists',
  UPDATE_BUNDLE_ID_MISMATCH: 'it is not Artifact Atlas',
  UPDATE_VERSION_MISMATCH: 'it is not the version its release names'
};
const updateRefused = (install) => (install?.phase === 'failed' && UPDATE_REFUSED_REASONS[install.error]) || null;
const refusedText = (why) =>
  `The update was refused: ${why}. Nothing was changed. Please do not install it by hand, and tell the project under Settings, Help.`;

// Shows a button in the title bar when a newer version has been released.
function renderUpdatePill() {
  const pill = document.getElementById('update-available-btn');
  const update = uiState.update;
  if (!pill) return;
  if (update && update.enabled && update.updateAvailable) {
    const phase = update.install?.phase;
    const canInstall = Boolean(update.install?.ok);
    const where = update.install?.relocates ? ' in Applications' : '';
    pill.disabled = phase === 'downloading' || phase === 'verifying' || phase === 'restarting';
    pill.textContent =
      phase === 'downloading'
        ? update.install.total > 0
          ? `Downloading ${update.latestVersion}… ${Math.round((update.install.received / update.install.total) * 100)}%`
          : `Downloading ${update.latestVersion}…`
        : phase === 'verifying'
          ? 'Checking the download…'
          : phase === 'restarting'
            ? 'Restarting…'
            : phase === 'failed'
              ? updateRefused(update.install)
                ? 'Update refused'
                : 'Update failed. Open download page'
              : uiState.updateArmed
                ? `Install ${update.latestVersion}${where} and restart?`
                : `Update available: ${update.latestVersion}`;
    pill.title = updateRefused(update.install)
      ? refusedText(updateRefused(update.install))
      : canInstall
      ? `You have ${update.currentVersion}. Click to download, check and install the new version${where}.`
      : `You have ${update.currentVersion}. Open the download page.`;
    pill.classList.toggle('armed', Boolean(uiState.updateArmed));
    pill.classList.remove('hidden');
  } else {
    pill.classList.add('hidden');
  }
}

// The update button: the first click asks, the second downloads, checks and installs, then
// the app restarts. A copy that cannot be replaced where it is goes into Applications. Only
// when nothing can be installed from here does the button open the download page, and it
// says why first.
async function installOrOpenUpdate() {
  const update = uiState.update;
  if (updateRefused(update?.install)) {
    showToast(refusedText(updateRefused(update.install)), 15000);
    return;
  }
  if (update?.install?.phase === 'failed') {
    openSystemTarget('update:latest');
    return;
  }
  if (!update?.install?.ok) {
    const why = UPDATE_BLOCKED_REASONS[update?.install?.reason];
    if (why) showToast(`${why}, so the update cannot be installed from here. Opening the download page.`, 12000);
    openSystemTarget('update:latest');
    return;
  }
  if (!uiState.updateArmed) {
    uiState.updateArmed = true;
    renderUpdatePill();
    setTimeout(() => {
      if (uiState.updateArmed) {
        uiState.updateArmed = false;
        renderUpdatePill();
      }
    }, 8000);
    return;
  }
  uiState.updateArmed = false;
  uiState.updateInstalling = true;
  uiState.update = { ...update, install: { ...update.install, phase: 'downloading', received: 0, total: 0 } };
  renderUpdatePill();
  // Drawn while the update runs, never waited for
  const view = startUpdateView(update.latestVersion, update.currentVersion);
  view?.update(uiState.update.install);
  const poll = setInterval(async () => {
    try {
      const res = await apiRequest('/api/update');
      if (uiState.updateInstalling && res.update.install?.phase && res.update.install.phase !== 'idle') {
        uiState.update = res.update;
        renderUpdatePill();
        view?.update(res.update.install);
      }
    } catch {
      // The backend stops while the app restarts
    }
  }, 250);
  try {
    await apiRequest('/api/update/install', 'POST', {});
    clearInterval(poll);
    uiState.update = { ...uiState.update, install: { ...update.install, phase: 'restarting' } };
    renderUpdatePill();
    view?.update({ phase: 'restarting' });
    if (!view?.isOpen()) showToast(`Installing ${update.latestVersion}. Artifact Atlas will reopen in a moment.`);
    // On Windows the window is a browser app window: closing it lets the launcher quit, so
    // the helper can replace the app and open it again
    if (isWindows()) setTimeout(() => window.close(), 1500);
  } catch (err) {
    clearInterval(poll);
    view?.close();
    uiState.updateInstalling = false;
    uiState.update = { ...update, install: { ...update.install, phase: 'failed', error: err.message } };
    renderUpdatePill();
    const refused = updateRefused(uiState.update.install);
    // The reason stays on screen; the button now leads to the download page, unless it was refused
    if (refused) showToast(refusedText(refused), 15000);
    else showToast(`The update could not be installed (${err.message}). Nothing was changed.`, 12000);
  }
}

// When the last check reached GitHub, in words, and why it did not if it did not
function updateCheckedText(update) {
  const at = Date.parse(update?.checkedAt || '');
  if (!Number.isFinite(at)) return '';
  const minutes = Math.floor((Date.now() - at) / 60000);
  const ago = minutes < 1 ? 'just now' : minutes === 1 ? '1 minute ago' : minutes < 60 ? `${minutes} minutes ago` : 'over an hour ago';
  if (update.error === 'HTTP_403' || update.error === 'HTTP_429') {
    return `GitHub asked to wait (too many checks from this network); trying again in half an hour. Last asked ${ago}.`;
  }
  if (update.error) return `Could not reach GitHub ${ago}. It tries again every 5 minutes.`;
  return `Checked ${ago}. Looks again every 5 minutes while open.`;
}

// A version found while the window is open is announced once, besides the button
function noteNewVersion(update) {
  if (!update?.enabled || !update.updateAvailable || !update.latestVersion) return;
  if (uiState.announcedVersion === update.latestVersion) return;
  const first = uiState.announcedVersion === undefined;
  uiState.announcedVersion = update.latestVersion;
  if (!first) showToast(`Artifact Atlas ${update.latestVersion} is available. Use the button at the top to update.`, 8000);
}

async function checkForAppUpdate({ force = false } = {}) {
  if (uiState.updateInstalling) return;
  uiState.updateCheckedAt = Date.now();
  try {
    const res = force ? await apiRequest('/api/update', 'POST', { checkNow: true }) : await apiRequest('/api/update');
    if (uiState.updateInstalling) return;
    const firstLook = !uiState.update;
    uiState.update = res.update;
    renderUpdatePill();
    if (firstLook) uiState.announcedVersion = res.update.updateAvailable ? res.update.latestVersion : null;
    else noteNewVersion(res.update);
    // An update started before this launch did not finish: say so once
    if (firstLook && res.update.install?.lastFailure) {
      const failure = res.update.install.lastFailure;
      showToast(`Version ${failure.version} could not be installed: ${failure.detail}. This is still ${res.update.currentVersion}.`, 12000);
    }
    if (firstLook) renderAppCopyNotice(res.update);
    syncShellMenu();
  } catch {
    // Offline or blocked: stay quiet
  }
}

// The Dock keeps an app by where it is. A copy opened from the disk image is never updated
// where it is, so its Dock icon keeps opening the old version beside the updated one in
// Applications. Says which copy to keep, when this copy runs from the disk image or an update
// has just moved it.
function appCopyNoticeText(update) {
  const copy = update?.install?.copy;
  if (!copy) return null;
  const keepSteps = 'Control-click its icon in the Dock, then choose Options › Keep in Dock';
  if (copy.relocatedFrom) {
    const from = copy.relocatedFrom.startsWith('/Volumes/') ? 'the disk image' : shortPath(copy.relocatedFrom);
    return {
      title: `Version ${update.currentVersion} was installed in Applications`,
      body: `This is the new copy. The Dock icon you opened Artifact Atlas from belongs to the old copy on ${from} and keeps opening the old version: remove it (Control-click it, then Options › Remove from Dock)${copy.relocatedFrom.startsWith('/Volumes/') ? ', eject the disk image' : ''}, and keep this one (${keepSteps}).`
    };
  }
  if (copy.onDiskImage) {
    if (copy.installed) {
      return {
        title: 'This copy runs from the disk image',
        body: `${copy.installed.version ? `Version ${copy.installed.version}` : 'A copy'} is already in ${shortPath(copy.installed.path.replace(/\/ArtifactAtlas\.app$/, ''))}. Quit this copy, eject the disk image, open the one in Applications and keep it in the Dock (${keepSteps}). Updates replace that copy; a Dock icon from the disk image keeps opening the old version.`
      };
    }
    return {
      title: 'This copy runs from the disk image',
      body: `Quit it, drag ArtifactAtlas.app from the disk image to Applications, eject the disk image, then open the copy in Applications and keep it in the Dock (${keepSteps}). A Dock icon from the disk image keeps opening this version, even after an update.`
    };
  }
  const images = Array.isArray(copy.mountedImages) ? copy.mountedImages : [];
  if (images.length) {
    const names = images.map((image) => `“${image.volume}”${image.version ? ` (${image.version})` : ''}`).join(', ');
    return {
      title: images.length === 1 ? 'The Artifact Atlas disk image is still open' : 'Artifact Atlas disk images are still open',
      body: `${names} ${images.length === 1 ? 'holds' : 'hold'} another copy of the app. Spotlight, Launchpad or a Dock icon may open ${images.length === 1 ? 'it' : 'one of them'} instead of this one, and an update started there installs beside this copy, so the Dock shows two icons. Eject ${images.length === 1 ? 'it' : 'them'} in Finder (the ⏏ button in the sidebar) and keep this copy in the Dock (${keepSteps}).`
    };
  }
  return null;
}

function renderAppCopyNotice(update) {
  const box = document.getElementById('app-copy-notice');
  if (!box) return;
  const text = appCopyNoticeText(update);
  if (!text) {
    box.classList.add('hidden');
    return;
  }
  box.innerHTML = `<div><div class="app-copy-notice-title">${escapeHtml(text.title)}</div><div>${escapeHtml(text.body)}</div></div><button type="button" class="chip-btn">Got It</button>`;
  box.querySelector('button').onclick = () => box.classList.add('hidden');
  box.classList.remove('hidden');
}

window.addEventListener('DOMContentLoaded', () => {
  initApp();
  // The first start of a new version (the backend marks the page once)
  const { updatedTo, updatedFrom } = document.documentElement.dataset;
  if (updatedTo) finishUpdateView(updatedTo, updatedFrom).finally(() => document.documentElement.classList.remove('is-opening'));
  document.getElementById('update-available-btn').addEventListener('click', installOrOpenUpdate);
  checkForAppUpdate();
  // A window that stays open keeps looking, so a new version shows up without a restart.
  // The backend asks GitHub at most once every five minutes however often it is asked.
  setInterval(checkForAppUpdate, 5 * 60 * 1000);
  const checkWhenBack = () => {
    if (!document.hidden && Date.now() - (uiState.updateCheckedAt || 0) > 60 * 1000) {
      checkForAppUpdate();
    }
  };
  document.addEventListener('visibilitychange', checkWhenBack);
  window.addEventListener('focus', checkWhenBack);
  // The Mac app has these in its File menu; a window on Windows has no menu
  window.addEventListener('keydown', (e) => {
    if (!isWindows() || !e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'o') return;
    e.preventDefault();
    if (uiState.scanningName || document.querySelector('.modal-backdrop:not(.hidden)')) return;
    document.getElementById(e.shiftKey ? 'browse-workspace-btn' : 'choose-app-btn').dispatchEvent(new Event('click'));
    if (e.shiftKey) openAppPickerModal(true);
  });
});
