import fs from 'node:fs';
import { RELEASES_PAGE_URL } from './update-check.js';
import path from 'node:path';

/**
 * Permission model for scanning the user's real home folder.
 *
 * Each permission has a stable id, a documentation page on the project site, and (on macOS) the
 * System Settings pane where the user grants it. Status is determined passively: no probe here
 * triggers a macOS consent prompt or reads file contents.
 */

export const SITE_BASE_URL = 'https://artifactatlas.muzaffermertyazici.engineer';

export const PermissionStatus = Object.freeze({
  GRANTED: 'GRANTED',
  NOT_GRANTED: 'NOT_GRANTED',
  ASKED_ON_DEMAND: 'ASKED_ON_DEMAND',
  COVERED_BY_FULL_DISK_ACCESS: 'COVERED_BY_FULL_DISK_ACCESS',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
  UNKNOWN: 'UNKNOWN'
});

const DEFINITIONS = [
  {
    id: 'home-folder-scan',
    title: 'Scan my home folder',
    kind: 'IN_APP_CONSENT',
    required: true,
    summary:
      'Lets Artifact Atlas read file names, sizes and timestamps in the data folders of the application you drop, including hidden folders such as ~/.claude and ~/Library, and for Claude Code its own folder and logs in the system temp folder. Without it the app only shows built-in sample data.',
    docsPath: '/permissions/home-folder-scan/',
    settingsUrl: null
  },
  {
    id: 'full-disk-access',
    title: 'Full Disk Access',
    kind: 'MACOS_PRIVACY',
    required: false,
    summary:
      'A macOS privacy setting. Recommended: it lets the scan read other applications\' sandbox containers and protected Library folders without repeated prompts, so no leftovers are missed.',
    docsPath: '/permissions/full-disk-access/',
    settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
  },
  {
    id: 'app-data',
    title: 'Data from other apps',
    kind: 'MACOS_PRIVACY',
    required: false,
    summary:
      'On macOS 14 and newer, macOS asks before one app reads another app\'s sandbox container (~/Library/Containers). Needed for sandboxed AI apps; covered automatically by Full Disk Access.',
    docsPath: '/permissions/app-data/',
    // macOS has no list of its own for this: it asks when a scan reaches a container, and
    // Full Disk Access covers it. Opening Privacy & Security would only show the top page.
    settingsUrl: null
  },
  {
    id: 'files-and-folders',
    title: 'Desktop, Documents and Downloads',
    kind: 'MACOS_PRIVACY',
    required: false,
    summary:
      'macOS asks the first time a scan reaches a project stored in Desktop, Documents or Downloads. Needed only when an AI session worked in those folders; covered automatically by Full Disk Access.',
    docsPath: '/permissions/files-and-folders/',
    settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'
  },
  {
    id: 'project-folders',
    title: 'Whole project folders',
    kind: 'SCAN_SCOPE',
    required: false,
    summary:
      'Counts every file in the project folders an AI session worked in. When this is off, only the files a session\'s tool calls named are counted there, so totals are smaller. Project folders hold your own work; it is never marked safe to remove.',
    docsPath: '/permissions/project-folders/',
    settingsUrl: null
  },
  {
    id: 'dependency-folders',
    title: 'Dependency and Git folders',
    kind: 'SCAN_SCOPE',
    required: false,
    summary:
      'Also measures node_modules, .git, virtual environments and similar folders inside project folders. Each is counted and sized as a whole, never listed file by file and never offered for cleanup. Measuring them makes a scan slower.',
    docsPath: '/permissions/dependency-folders/',
    settingsUrl: null
  }
];

/** Scan scope choices and the permission id that stands for each. */
export const SCAN_SCOPE_PERMISSIONS = Object.freeze({
  'project-folders': 'projectFolders',
  'dependency-folders': 'dependencyFolders'
});

/** Normalizes stored scan scope settings; everything is off unless explicitly turned on. */
export function normalizeScanScope(raw) {
  return {
    projectFolders: Boolean(raw && raw.projectFolders === true),
    dependencyFolders: Boolean(raw && raw.dependencyFolders === true)
  };
}

const WINDOWS_SUMMARIES = {
  'home-folder-scan':
    'Lets Artifact Atlas read file names, sizes and timestamps in the data folders of the application you choose, including AppData and hidden folders such as .claude in your user folder, and for Claude Code its own folder in the temp folder. Without it the app only shows built-in sample data.'
};

export function listPermissionDefinitions(platform = null) {
  return DEFINITIONS.map((d) => ({
    ...d,
    summary: (platform === 'win32' && WINDOWS_SUMMARIES[d.id]) || d.summary,
    docsUrl: `${SITE_BASE_URL}${d.docsPath}`
  }));
}

// The system's own privacy folder, on every Mac: listable only with Full Disk Access
export const SYSTEM_TCC_DIR = '/Library/Application Support/com.apple.TCC';

/**
 * Detects Full Disk Access without prompting: macOS's privacy folders (the user's and the
 * system's com.apple.TCC) are only listable by processes that hold it. Listing a folder never
 * raises a consent dialog, and no file in it is opened. The user's folder may not exist on
 * every Mac, so the system's is looked at too: either one listed means granted, either one
 * refused (and none listed) means not granted. Returns the status and what each folder said
 * (`listed`, `refused`, `missing`, `error`), which the window shows so a wrong answer can be
 * told apart from a missing permission.
 */
export function checkFullDiskAccess({ platform, homeDir, systemTccDir = SYSTEM_TCC_DIR, readdir = fs.readdirSync }) {
  if (platform !== 'darwin') {
    return { status: PermissionStatus.NOT_APPLICABLE, checks: [] };
  }
  const checks = [];
  for (const [folder, dir] of [
    ['user', path.join(homeDir, 'Library', 'Application Support', 'com.apple.TCC')],
    ['system', systemTccDir]
  ]) {
    if (!dir) continue;
    try {
      readdir(dir);
      checks.push({ folder, result: 'listed' });
      return { status: PermissionStatus.GRANTED, checks };
    } catch (err) {
      const code = typeof err?.code === 'string' ? err.code : null;
      const result =
        code === 'EPERM' || code === 'EACCES' ? 'refused' : code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'error';
      checks.push({ folder, result, code });
    }
  }
  return {
    status: checks.some((c) => c.result === 'refused') ? PermissionStatus.NOT_GRANTED : PermissionStatus.UNKNOWN,
    checks
  };
}

export function probeFullDiskAccess(options) {
  return checkFullDiskAccess(options).status;
}

/**
 * Current status of every permission for the given home folder.
 */
export function describePermissions({ platform, homeDir, homeScanConsentAt = null, scanScope = null, systemTccDir = SYSTEM_TCC_DIR }) {
  const scope = normalizeScanScope(scanScope);
  const fdaCheck = checkFullDiskAccess({ platform, homeDir, systemTccDir });
  const fullDiskAccess = fdaCheck.status;
  const coveredOrOnDemand =
    platform !== 'darwin'
      ? PermissionStatus.NOT_APPLICABLE
      : fullDiskAccess === PermissionStatus.GRANTED
        ? PermissionStatus.COVERED_BY_FULL_DISK_ACCESS
        : PermissionStatus.ASKED_ON_DEMAND;

  const statusById = {
    'home-folder-scan': homeScanConsentAt ? PermissionStatus.GRANTED : PermissionStatus.NOT_GRANTED,
    'full-disk-access': fullDiskAccess,
    'app-data': coveredOrOnDemand,
    'files-and-folders': coveredOrOnDemand,
    'project-folders': scope.projectFolders ? PermissionStatus.GRANTED : PermissionStatus.NOT_GRANTED,
    'dependency-folders': scope.dependencyFolders ? PermissionStatus.GRANTED : PermissionStatus.NOT_GRANTED
  };

  return listPermissionDefinitions(platform).map((definition) => ({
    ...definition,
    status: statusById[definition.id],
    grantedAt: definition.id === 'home-folder-scan' ? homeScanConsentAt : null,
    ...(definition.id === 'full-disk-access' && fdaCheck.checks.length ? { checks: fdaCheck.checks } : {})
  }));
}

// The pages Settings → Help links to
const REPOSITORY_URL = 'https://github.com/yazicmert/Artifacts-Atlas';
const HELP_PAGES = Object.freeze({
  issues: `${REPOSITORY_URL}/issues`,
  security: `${REPOSITORY_URL}/security/advisories/new`,
  privacy: `${SITE_BASE_URL}/legal/privacy/`
});

/**
 * Resolves an allowlisted "open" target to a URL. The UI can only ask for a permission's
 * documentation page or its System Settings pane, or a page Help links to, never an arbitrary
 * URL or path.
 */
export function resolveOpenTarget(target) {
  const [kind, id] = String(target || '').split(':');
  if (kind === 'update' && id === 'latest') {
    return RELEASES_PAGE_URL;
  }
  if (kind === 'help') {
    return Object.hasOwn(HELP_PAGES, id || '') ? HELP_PAGES[id] : null;
  }
  const definition = listPermissionDefinitions().find((d) => d.id === id);
  if (kind === 'docs' && id === 'overview') {
    return `${SITE_BASE_URL}/permissions/`;
  }
  if (!definition) {
    return null;
  }
  if (kind === 'docs') {
    return definition.docsUrl;
  }
  if (kind === 'settings') {
    return definition.settingsUrl;
  }
  return null;
}
