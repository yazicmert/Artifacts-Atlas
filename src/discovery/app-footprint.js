import fs from 'node:fs';
import path from 'node:path';
import { storePackageNames } from './windows-apps.js';

/**
 * Generic, adapter-independent discovery of where a macOS application keeps its data.
 *
 * Works for any `.app` (not only the applications with a session adapter) by matching the
 * bundle identifier and application name against the well-known per-user container locations,
 * including hidden dot-directories in the home folder. Matching is deliberately strict
 * (exact name, or bundle-identifier prefix) so that a directory is only attributed to an
 * application on structural evidence; attribution stays INFERRED, never VERIFIED.
 *
 * Nothing here executes the application or reads file contents: it only lists directory names.
 */

/** Per-user Library containers whose direct children are named after an app or bundle id. */
const LIBRARY_CONTAINERS = [
  { rel: 'Application Support', role: 'APP_SUPPORT' },
  { rel: 'Caches', role: 'CACHES' },
  { rel: 'Logs', role: 'LOGS' },
  { rel: 'Preferences', role: 'PREFERENCES' },
  { rel: 'Preferences/ByHost', role: 'PREFERENCES' },
  { rel: 'Saved Application State', role: 'SAVED_STATE' },
  { rel: 'WebKit', role: 'WEBKIT_DATA' },
  { rel: 'HTTPStorages', role: 'HTTP_STORAGE' },
  { rel: 'Cookies', role: 'COOKIES' },
  { rel: 'Containers', role: 'SANDBOX_CONTAINER' },
  { rel: 'Group Containers', role: 'GROUP_CONTAINER' },
  { rel: 'Application Scripts', role: 'APP_SCRIPTS' },
  { rel: 'LaunchAgents', role: 'LAUNCH_AGENT' }
];

/** Hidden / XDG-style parents in the home folder that hold `<app-slug>` children. */
const HOME_SLUG_PARENTS = [
  { rel: '', prefix: '.', role: 'HOME_DOT_DIRECTORY' },
  { rel: '.config', prefix: '', role: 'XDG_CONFIG' },
  { rel: '.cache', prefix: '', role: 'XDG_CACHE' },
  { rel: '.local/share', prefix: '', role: 'XDG_DATA' },
  { rel: '.local/state', prefix: '', role: 'XDG_STATE' }
];

/** Windows per-user data folders whose direct children are named after an application. */
const WINDOWS_APPDATA_CONTAINERS = [
  { rel: 'AppData/Roaming', role: 'APP_SUPPORT' },
  { rel: 'AppData/Local', role: 'LOCAL_APP_DATA' },
  { rel: 'AppData/LocalLow', role: 'LOCAL_APP_DATA' },
  { rel: 'AppData/Local/Packages', role: 'LOCAL_APP_DATA', storePackages: true }
];

/** Folder name endings an application adds to its own name on Windows ("cursor-updater"). */
const WINDOWS_NAME_SUFFIXES = ['-updater', '-nightly', '.exe'];

const STRIPPABLE_SUFFIXES = ['.savedstate', '.binarycookies', '.plist.lockfile', '.plist'];

/** Names too generic to attribute a shared directory to one application. */
const GENERIC_NAME_TOKENS = new Set([
  'app',
  'application',
  'helper',
  'data',
  'cache',
  'caches',
  'logs',
  'log',
  'temp',
  'tmp',
  'apple',
  'google',
  'microsoft',
  'electron',
  'node',
  'python',
  'java'
]);

/**
 * Applications with data in places the generic name / bundle-id matching cannot derive.
 * `ai: true` only drives ordering in the application picker; it never affects provenance.
 *
 * `extraLocations` are home-relative and read on every layout (a dot-folder such as `.codex`
 * is `%USERPROFILE%\.codex` on Windows); `windowsLocations` are added on a Windows home. Only
 * locations an application's own documentation or source names are listed; the source is
 * cited next to each Windows one.
 */
export const KNOWN_APP_PROFILES = [
  {
    id: 'claude',
    ai: true,
    bundleIdPrefixes: ['com.anthropic.'],
    names: ['claude', 'claude code'],
    extraLocations: ['.claude', '.claude.json', '.config/claude'],
    // Claude Desktop keeps its data in %APPDATA%\Claude (claude_desktop_config.json and logs\,
    // per modelcontextprotocol.io, "Connect to local MCP servers" and "Debugging"). Installed as
    // an MSIX package, Windows keeps what it writes in the package's folder
    // %LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc (LocalCache\Roaming, LocalCache\Local);
    // with third-party inference its data is %LOCALAPPDATA%\Claude-3p, %APPDATA%\Claude-3p
    // before version 1.5186.0 (Anthropic, "User identity and local data",
    // claude.com/docs/third-party/claude-desktop/data-storage).
    windowsLocations: [
      'AppData/Roaming/Claude',
      'AppData/Local/claude-cli-nodejs',
      'AppData/Local/Packages/Claude_pzs8sxrjxfjjc',
      'AppData/Local/Claude-3p',
      'AppData/Roaming/Claude-3p'
    ]
  },
  {
    id: 'cursor',
    ai: true,
    bundleIdPrefixes: ['com.todesktop.230313mzl4w4u92'],
    names: ['cursor'],
    extraLocations: ['.cursor'],
    windowsLocations: ['AppData/Roaming/Cursor', 'AppData/Local/cursor-updater']
  },
  {
    id: 'codex',
    ai: true,
    bundleIdPrefixes: ['com.openai.codex'],
    // The Codex app became the new ChatGPT desktop app in July 2026 (Chat, Work and Codex in
    // one app) and kept its bundle identifier (openai/codex issue 32022); the Codex CLI is
    // separate. An app is matched to this profile by that identifier or the name Codex, never
    // by the name ChatGPT alone, which ChatGPT Classic also uses.
    names: ['codex', 'codex cli'],
    // CODEX_HOME, else ~/.codex on every system (openai/codex, codex-rs/utils/home-dir: dirs::home_dir().join(".codex"))
    extraLocations: ['.codex']
  },
  {
    id: 'chatgpt',
    ai: true,
    bundleIdPrefixes: ['com.openai.chat'],
    // ChatGPT Classic: the earlier ChatGPT desktop app, renamed in July 2026
    names: ['chatgpt', 'chatgpt classic'],
    // Its data stays when the new ChatGPT app replaces it, so it is offered by that data too
    dataName: 'ChatGPT Classic',
    extraLocations: ['Library/Application Support/com.openai.chat']
  },
  {
    id: 'windsurf',
    ai: true,
    bundleIdPrefixes: ['com.exafunction.windsurf'],
    // Renamed Devin Desktop (Devin.app) in June 2026. It writes new data under Devin paths and
    // still reads the Windsurf and Codeium ones, which old installs keep.
    names: ['windsurf', 'devin', 'devin desktop'],
    extraLocations: ['.codeium', '.windsurf', '.devin']
  },
  // Insiders and VSCodium keep folders of their own (VSCodium's docs/index.md; its extensions are
  // in ~/.vscode-oss). Insiders comes first: its identifier starts like VS Code's.
  {
    id: 'vscode-insiders',
    ai: false,
    editor: true,
    bundleIdPrefixes: ['com.microsoft.vscodeinsiders'],
    names: ['visual studio code - insiders', 'code - insiders'],
    extraLocations: ['.vscode-insiders', 'Library/Application Support/Code - Insiders'],
    windowsLocations: ['AppData/Roaming/Code - Insiders']
  },
  {
    id: 'vscodium',
    ai: false,
    editor: true,
    bundleIdPrefixes: ['com.vscodium'],
    names: ['vscodium'],
    extraLocations: ['.vscode-oss', 'Library/Application Support/VSCodium'],
    windowsLocations: ['AppData/Roaming/VSCodium']
  },
  {
    id: 'vscode',
    ai: false,
    // Its AI is in its extensions: the app list and the map show those
    editor: true,
    bundleIdPrefixes: ['com.microsoft.vscode'],
    names: ['visual studio code', 'code'],
    extraLocations: ['.vscode', 'Library/Application Support/Code'],
    windowsLocations: ['AppData/Roaming/Code']
  },
  {
    id: 'ollama',
    ai: true,
    bundleIdPrefixes: ['com.electron.ollama', 'com.ollama.'],
    names: ['ollama'],
    extraLocations: ['.ollama'],
    // Logs and downloaded updates; models stay in %HOMEPATH%\.ollama (ollama/ollama, docs/windows.md)
    windowsLocations: ['AppData/Local/Ollama']
  },
  {
    id: 'lmstudio',
    ai: true,
    bundleIdPrefixes: ['ai.elementlabs.lmstudio'],
    names: ['lm studio'],
    extraLocations: ['.lmstudio', '.cache/lm-studio'],
    windowsLocations: ['AppData/Roaming/LM Studio']
  },
  {
    id: 'gpt4all',
    ai: true,
    bundleIdPrefixes: ['io.gpt4all.'],
    names: ['gpt4all'],
    extraLocations: ['Library/Application Support/nomic.ai'],
    windowsLocations: ['AppData/Roaming/nomic.ai', 'AppData/Local/nomic.ai']
  },
  {
    id: 'zed',
    ai: true,
    bundleIdPrefixes: ['dev.zed.'],
    names: ['zed'],
    extraLocations: [],
    // Settings in %APPDATA%\Zed, data (database, logs, extensions) in %LOCALAPPDATA%\Zed
    // (zed-industries/zed, crates/paths/src/paths.rs: config_dir and data_dir on Windows)
    windowsLocations: ['AppData/Roaming/Zed', 'AppData/Local/Zed']
  },
  // Antigravity: Google's app and its CLI (`agy`, which replaced Gemini CLI in 2026). They share
  // ~/.gemini, %USERPROFILE%\.gemini on Windows (google-gemini/gemini-cli, packages/core/src/utils/paths.ts
  // and config/storage.ts: os.homedir() joined with '.gemini') (conversations in antigravity/, antigravity-ide/ for the 2.x IDE, antigravity-cli/;
  // Gemini CLI's chats in tmp/). Built on VS Code, it keeps its extensions in ~/.antigravity like
  // Cursor's ~/.cursor, and its window state where VS Code does, as Antigravity or Antigravity IDE.
  // The id stays `gemini`: definitions name it.
  {
    id: 'gemini',
    ai: true,
    bundleIdPrefixes: ['com.google.antigravity'],
    names: ['gemini', 'antigravity', 'antigravity ide'],
    extraLocations: ['.gemini', '.antigravity', '.antigravity-ide', 'Library/Application Support/Antigravity', 'Library/Application Support/Antigravity IDE'],
    windowsLocations: ['AppData/Roaming/Antigravity', 'AppData/Roaming/Antigravity IDE']
  },
  // Microsoft's own Copilot app is a different product; its Store package is not GitHub Copilot.
  // Its editor plugins keep their sign-in and settings in ~/.config/github-copilot, on Windows in
  // %LOCALAPPDATA%\github-copilot (a name its app's name does not give).
  // GitHub Copilot CLI keeps its user settings in ~/.copilot on every system (github/copilot-cli, README.md).
  {
    id: 'copilot',
    ai: true,
    bundleIdPrefixes: [],
    names: ['copilot', 'github copilot'],
    extraLocations: ['.config/github-copilot', '.copilot'],
    windowsLocations: ['AppData/Local/github-copilot'],
    notStorePublishers: ['microsoft']
  },
  { id: 'jan', ai: true, bundleIdPrefixes: ['jan.ai.'], names: ['jan'], extraLocations: [] },
  { id: 'perplexity', ai: true, bundleIdPrefixes: ['ai.perplexity.'], names: ['perplexity'], extraLocations: [] },
  { id: 'msty', ai: true, bundleIdPrefixes: [], names: ['msty'], extraLocations: [] },
  { id: 'continue', ai: true, bundleIdPrefixes: [], names: ['continue'], extraLocations: ['.continue'] },
  { id: 'aider', ai: true, bundleIdPrefixes: [], names: ['aider'], extraLocations: ['.aider'] },
  { id: 'trae', ai: true, bundleIdPrefixes: [], names: ['trae'], extraLocations: ['.trae'] },
  { id: 'kiro', ai: true, bundleIdPrefixes: [], names: ['kiro'], extraLocations: ['.kiro'] },
  // Qwen Code keeps everything in ~/.qwen on every system, moved by QWEN_HOME (QwenLM/qwen-code,
  // packages/core/src/config/storage.ts: os.homedir() joined with '.qwen')
  { id: 'qwen', ai: true, bundleIdPrefixes: [], names: ['qwen code', 'qwen'], extraLocations: ['.qwen'] },
  // Cline's command line and its 4.x sessions keep their data in ~/.cline on every system, moved
  // by CLINE_DIR (cline/cline, sdk/packages/shared/src/storage/paths.ts); in an editor it runs
  // inside the editor's own folder
  { id: 'cline', ai: true, bundleIdPrefixes: [], names: ['cline'], extraLocations: ['.cline'] },
  // OpenCode keeps its database in ~/.local/share/opencode on every system, Windows and macOS
  // included (anomalyco/opencode, packages/util/src/global-roots.ts: os.homedir() joined with
  // .local/share unless XDG_DATA_HOME is set)
  { id: 'opencode', ai: true, bundleIdPrefixes: [], names: ['opencode'], extraLocations: ['.local/share/opencode'] },
  // Kilo Code 7 and its command line (an OpenCode fork) keep theirs in ~/.local/share/kilo
  // (Kilo-Org/kilocode, packages/opencode/src/storage/db.ts)
  { id: 'kilo', ai: true, bundleIdPrefixes: [], names: ['kilo code', 'kilo'], extraLocations: ['.local/share/kilo'] },
  // Goose uses the XDG layout on macOS and Linux and %APPDATA%\Block\goose\data on Windows
  // (block/goose, crates/goose/src/config/paths.rs with etcetera's choose_app_strategy)
  { id: 'goose', ai: true, bundleIdPrefixes: [], names: ['goose'], extraLocations: ['.local/share/goose'], windowsLocations: ['AppData/Roaming/Block/goose'] }
];

/** Every location a known application may keep data in, for the given home layout. */
export function profileLocations(profile, isWindowsLayout) {
  return [...profile.extraLocations, ...(isWindowsLayout ? profile.windowsLocations || [] : [])];
}

/** "lm studio" -> "LM Studio"-like display name for a known application. */
export function profileDisplayName(profile) {
  const special = {
    claude: 'Claude Code',
    chatgpt: 'ChatGPT',
    codex: 'Codex',
    windsurf: 'Devin Desktop (Windsurf)',
    lmstudio: 'LM Studio',
    gpt4all: 'GPT4All',
    vscode: 'Visual Studio Code',
    'vscode-insiders': 'Visual Studio Code - Insiders',
    vscodium: 'VSCodium',
    copilot: 'GitHub Copilot',
    gemini: 'Antigravity',
    opencode: 'OpenCode'
  };
  return special[profile.id] || profile.names[0].replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Known applications that have data in this home folder. Command-line tools (Claude Code,
 * Codex, Ollama) have no application to drop; they are offered by the data they left.
 * Only the existence of each location is checked.
 */
export function listKnownApplicationsWithData({ platformServices }) {
  const found = [];
  for (const profile of KNOWN_APP_PROFILES) {
    for (const rel of profileLocations(profile, platformServices.isWindowsLayout)) {
      const location = path.join(platformServices.homeDir, rel);
      if (holdsData(location)) {
        // The folder that matched is shown to the user as the evidence
        found.push({ profileId: profile.id, name: profile.dataName || profileDisplayName(profile), ai: profile.ai, location });
        break;
      }
    }
  }
  return found;
}

/** A real (not symlinked) folder with something in it, or a non-empty file. */
function holdsData(location) {
  const st = lstatSafe(location);
  if (!st || st.isSymbolicLink()) return false;
  if (st.isFile()) return st.size > 0;
  if (!st.isDirectory()) return false;
  try {
    return fs.readdirSync(location).some((name) => name !== '.DS_Store');
  } catch {
    // Unreadable: it exists, and the scan will report it
    return true;
  }
}

/** Whether a Store data folder belongs to the application named by these tokens. */
export function storePackageMatches(folderName, nameTokens, profile = null) {
  const names = storePackageNames(folderName);
  if (names.length === 0) return false;
  const publisher = names[0].includes('.') ? names[0].slice(0, names[0].indexOf('.')) : '';
  if (profile && (profile.notStorePublishers || []).includes(publisher)) return false;
  return names.some((n) => nameTokens.has(n));
}

/** The known application a Store package belongs to, or null. */
export function findStorePackageProfile(folderName) {
  return (
    KNOWN_APP_PROFILES.find((profile) => storePackageMatches(folderName, new Set(profile.names), profile)) || null
  );
}

export function findKnownAppProfile({ name = '', bundleId = '' }) {
  const lowerName = String(name || '').trim().toLowerCase();
  const lowerBundle = String(bundleId || '').trim().toLowerCase();
  return (
    KNOWN_APP_PROFILES.find(
      (profile) =>
        (lowerBundle && profile.bundleIdPrefixes.some((prefix) => lowerBundle.startsWith(prefix))) ||
        (lowerName && profile.names.includes(lowerName))
    ) || null
  );
}

/**
 * Name variants an application may use for its own directories:
 * "LM Studio" -> ["lm studio", "lmstudio", "lm-studio", "lm_studio"].
 */
export function deriveNameTokens(...names) {
  const tokens = new Set();
  for (const raw of names) {
    const lower = String(raw || '').trim().toLowerCase();
    if (lower.length < 3 || GENERIC_NAME_TOKENS.has(lower)) {
      continue;
    }
    tokens.add(lower);
    if (/\s/.test(lower)) {
      tokens.add(lower.replace(/\s+/g, ''));
      tokens.add(lower.replace(/\s+/g, '-'));
      tokens.add(lower.replace(/\s+/g, '_'));
    }
  }
  return tokens;
}

/**
 * Returns how a container entry name matches the application, or null.
 */
export function matchContainerEntry(entryName, { nameTokens, bundleId }) {
  const lower = String(entryName).toLowerCase();
  const candidates = [lower];
  for (const suffix of STRIPPABLE_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      candidates.push(lower.slice(0, -suffix.length));
      break;
    }
  }

  const lowerBundle = String(bundleId || '').toLowerCase();
  if (lowerBundle) {
    for (const candidate of candidates) {
      if (
        candidate === lowerBundle ||
        candidate.startsWith(`${lowerBundle}.`) ||
        candidate.endsWith(`.${lowerBundle}`) ||
        candidate.includes(`.${lowerBundle}.`)
      ) {
        return 'BUNDLE_IDENTIFIER';
      }
    }
  }
  for (const candidate of candidates) {
    if (nameTokens.has(candidate)) {
      return 'APPLICATION_NAME';
    }
  }
  return null;
}

/** Windows: the folder is named after the application, optionally with a known ending. */
function matchWindowsEntry(entryName, nameTokens, { storePackages = false } = {}, profile = null) {
  if (storePackages) {
    // Store data folders: "<Publisher>.<Name>_<hash>"; matched by the name part only
    return storePackageMatches(entryName, nameTokens, profile) ? 'APPLICATION_NAME' : null;
  }
  const lower = String(entryName).toLowerCase();
  if (nameTokens.has(lower)) {
    return 'APPLICATION_NAME';
  }
  for (const suffix of WINDOWS_NAME_SUFFIXES) {
    if (lower.endsWith(suffix) && nameTokens.has(lower.slice(0, -suffix.length))) {
      return 'APPLICATION_NAME';
    }
  }
  return null;
}

function lstatSafe(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

/**
 * Discovers existing data locations for an application under the given home directory.
 *
 * @returns {{ locations: Array<{role:string,path:string,matchedBy:string}>, unreadableContainers: string[] }}
 */
export function discoverApplicationFootprint({
  name,
  bundleId,
  bundleFileName = null,
  platformServices
}) {
  const homeDir = platformServices.homeDir;
  const profile = findKnownAppProfile({ name, bundleId });
  const nameTokens = deriveNameTokens(name, bundleFileName, ...(profile ? profile.names : []));
  const locations = new Map();
  const unreadableContainers = [];

  const add = (role, candidatePath, matchedBy) => {
    if (platformServices.isProtectedSystemPath(candidatePath)) {
      return;
    }
    const st = lstatSafe(candidatePath);
    // Regular files and real directories only: symlinked containers are never followed.
    if (!st || st.isSymbolicLink() || !(st.isDirectory() || st.isFile())) {
      return;
    }
    if (!locations.has(candidatePath)) {
      locations.set(candidatePath, { role, path: candidatePath, matchedBy });
    }
  };

  // 1 (Windows). AppData folders: one directory listing each, matched by application name
  for (const container of platformServices.isWindowsLayout ? WINDOWS_APPDATA_CONTAINERS : []) {
    const containerDir = path.join(homeDir, container.rel);
    let entries;
    try {
      entries = fs.readdirSync(containerDir);
    } catch (err) {
      if (err.code === 'EACCES' || err.code === 'EPERM') {
        unreadableContainers.push(containerDir);
      }
      continue;
    }
    for (const entry of entries) {
      const matchedBy = matchWindowsEntry(entry, nameTokens, container, profile);
      if (matchedBy) {
        add(container.role, path.join(containerDir, entry), matchedBy);
      }
    }
  }

  // 1. Library containers: one directory listing each, matched by bundle id / app name
  for (const container of platformServices.isWindowsLayout ? [] : LIBRARY_CONTAINERS) {
    const containerDir = path.join(homeDir, 'Library', container.rel);
    let entries;
    try {
      entries = fs.readdirSync(containerDir);
    } catch (err) {
      if (err.code === 'EACCES' || err.code === 'EPERM') {
        unreadableContainers.push(containerDir);
      }
      continue;
    }
    for (const entry of entries) {
      const matchedBy = matchContainerEntry(entry, { nameTokens, bundleId });
      if (matchedBy) {
        add(container.role, path.join(containerDir, entry), matchedBy);
      }
    }
  }

  // 2. Hidden dot-directories and XDG-style locations in the home folder
  for (const parent of HOME_SLUG_PARENTS) {
    for (const token of nameTokens) {
      if (/\s/.test(token)) {
        continue;
      }
      add(parent.role, path.join(homeDir, parent.rel, `${parent.prefix}${token}`), 'APPLICATION_NAME');
    }
  }

  // 3. Locations known for this specific application
  if (profile) {
    for (const rel of profileLocations(profile, platformServices.isWindowsLayout)) {
      add('KNOWN_APP_LOCATION', path.join(homeDir, rel), 'KNOWN_APP_PROFILE');
    }
  }

  return {
    profileId: profile ? profile.id : null,
    isKnownAIApp: Boolean(profile && profile.ai),
    locations: Array.from(locations.values()),
    unreadableContainers
  };
}
