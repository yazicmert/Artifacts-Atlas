/** The lines above the map on what a scan could not read or left out, each only when it is so. */
import { openPermissions } from '/window/permissions.js';
import { uiState } from '/window/state.js';
import { formatBytes, isWindows, nameList, pluralize, shortPath } from '/window/words.js';

const byCount = (n, one, several) => (n === 1 ? one : several);

/** Sessions recognised from records the app keeps (a definition or a known shape): likely, not verified. */
function withoutAdapter({ application, scan }) {
  if (!application || application.isSupportedAIApp) return null;
  const { name } = application;
  const recognised = scan.recognisedSessionCount || 0;
  return recognised > 0
    ? `${pluralize(recognised, 'session')} of ${name} ${byCount(recognised, 'was', 'were')} recognised from the records it keeps. Their links are likely, not verified; other files are linked to ${name} as a whole.`
    : `Files are linked to ${name} as a whole: no session records of it were recognised. If it keeps its conversations in files, a definition can tell Atlas where and how (Settings → Session records of other apps).`;
}

function addedHomes({ extensionHomes }) {
  const added = (extensionHomes || []).filter((h) => h.included);
  return added.length ? `Also read, as you chose: ${added.map((h) => `${shortPath(h.folder)} (${h.name})`).join(', ')}.` : null;
}

function unreadPeers({ peerApps }) {
  const unread = (peerApps || []).filter((p) => p.failed).map((p) => p.name);
  return unread.length
    ? `The session records of ${nameList(unread)} could not be read, so what ${byCount(unread.length, 'it', 'they')} wrote in your projects is not told apart in this scan.`
    : null;
}

const unreadableContainersOf = (state) => state.application?.unreadableContainers || [];

function unreadableContainers(state) {
  const folders = unreadableContainersOf(state);
  if (!folders.length) return null;
  const first = `${folders.slice(0, 2).map(shortPath).join(', ')}${folders.length > 2 ? ', …' : ''}`;
  const which = folders.length === 1 ? `${shortPath(folders[0])} could not be read` : `${folders.length} folders could not be read (${first})`;
  return `${which}, so some files may be missing. ${isWindows() ? 'Check Permissions and scan again.' : 'Allow Full Disk Access under Permissions and scan again.'}`;
}

const nothingFound = ({ application, scan }) =>
  application && scan.discoveredArtifactCount === 0 ? `No data folders were found for ${application.name}.` : null;

const cancelled = ({ scan }) =>
  scan.status === 'CANCELLED' ? 'You cancelled this scan. It shows only what was read before that; totals are partial. Scan again for the full picture.' : null;

function pastLimit({ scan }) {
  if (!scan.truncated) return null;
  const limit = scan.maxFilesLimit.toLocaleString('en-US');
  const over = scan.overflow;
  return over?.fileCount > 0
    ? `The first ${limit} files are listed. ${pluralize(over.fileCount, 'more file')} (${formatBytes(over.physicalBytes)}) were measured and are in the total, but are not on the map or offered for cleanup.`
    : `The scan stopped at ${limit} files. Results and sizes are partial.`;
}

function onlineFiles({ scan }) {
  const n = scan.onlineOnly?.fileCount;
  if (!(n > 0)) return null;
  return `${pluralize(n, 'file')} (${formatBytes(scan.onlineOnly.bytes)}) ${byCount(n, 'is', 'are')} stored online only, for example by iCloud Drive or OneDrive. ${byCount(n, 'It takes', 'They take')} no space on this disk, so ${byCount(n, 'it is', 'they are')} counted as 0 bytes, never read (reading would download ${byCount(n, 'it', 'them')}) and not offered for cleanup.`;
}

function onlineFolders({ scan }) {
  const n = scan.onlineOnly?.folderCount;
  if (!(n > 0)) return null;
  return `${pluralize(n, 'folder')} ${byCount(n, 'is', 'are')} kept online only by iCloud Drive (first: ${shortPath(scan.onlineOnly.firstFolder)}). Listing ${byCount(n, 'it', 'them')} would download ${byCount(n, 'it', 'them')}, so ${byCount(n, 'it was', 'they were')} left out.`;
}

function slowFolders({ scan }) {
  const n = scan.slowFolders?.length;
  if (!n) return null;
  return `${pluralize(n, 'folder')} did not answer in time and ${byCount(n, 'was', 'were')} skipped, with what is inside (first: ${shortPath(scan.slowFolders[0])}). A disk or sync app may be busy or not connected. The total is smaller than what is on disk.`;
}

function unreadableRecords({ scan }) {
  const n = scan.unreadableRecords?.length;
  if (!n) return null;
  return `${pluralize(n, 'session record')} could not be read (first: ${shortPath(scan.unreadableRecords[0])}). ${byCount(n, 'Its session is', 'Their sessions are')} missing here, and files ${byCount(n, 'it', 'they')} made may show an unknown origin.`;
}

/** A definition whose files are there but give no session: the app may keep them another way now. */
function staleDefinitions({ scan }) {
  const names = [...new Set((scan.definitionHealth || []).filter((h) => h.stale).map((h) => h.name))];
  return names.length
    ? `Session records of ${names.join(', ')} were found but none could be read. The app may have changed how it keeps them. Its files are still listed; Settings → Session records of other apps shows the definition, and Collect Diagnostics there gives the shape of the records it knows (field names only) to report it.`
    : null;
}

const measuredFolders = ({ scan }) =>
  scan.bulkFolderCount > 0
    ? `${pluralize(scan.bulkFolderCount, 'dependency or Git folder')} ${byCount(scan.bulkFolderCount, 'was', 'were')} measured as a whole (Dependencies & Git on the map). They are never cleaned up from here.`
    : null;

const leftOutFolders = ({ scan }) =>
  scan.skippedBulkDirectoryCount > 0
    ? `${pluralize(scan.skippedBulkDirectoryCount, 'dependency or Git folder')} inside project folders ${byCount(scan.skippedBulkDirectoryCount, 'was', 'were')} left out (node_modules, .git and similar). They are never cleaned up from here.`
    : null;

function skippedItems({ scan }) {
  const skipped = scan.permissionLimitations;
  return skipped.length > 0
    ? `${pluralize(skipped.length, 'item')} could not be read and ${byCount(skipped.length, 'was', 'were')} skipped (first: ${shortPath(skipped[0].path)}), so the total is smaller than what is on disk.`
    : null;
}

/** In the order they are shown. */
const NOTICES = [
  withoutAdapter,
  addedHomes,
  unreadPeers,
  unreadableContainers,
  nothingFound,
  cancelled,
  pastLimit,
  onlineFiles,
  onlineFolders,
  slowFolders,
  unreadableRecords,
  staleDefinitions,
  measuredFolders,
  leftOutFolders,
  skippedItems
];

function permissionsButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'link-btn banner-action';
  btn.textContent = 'Open Permissions';
  btn.addEventListener('click', () => {
    uiState.pendingScan = null;
    openPermissions();
  });
  return btn;
}

export function renderScanNoticesBanner(state) {
  const banner = document.getElementById('scan-notices-banner');
  const notices = NOTICES.map((notice) => notice(state)).filter(Boolean);
  banner.classList.toggle('hidden', notices.length === 0);
  if (!notices.length) return;
  banner.textContent = notices.join(' ');
  // Anything that could not be read can usually be fixed under Permissions
  const unreadable = unreadableContainersOf(state).length > 0 || state.scan.permissionLimitations.length > 0;
  if (unreadable && uiState.bootstrap?.canSwitchMode !== false) banner.appendChild(permissionsButton());
}
