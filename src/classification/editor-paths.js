/**
 * VS Code and the editors built on it keep their data in the same layout, so a path alone says
 * which extension a file belongs to and what kind of place it is in:
 *
 *   ~/.vscode/extensions/<publisher>.<name>-<version>/   an installed extension
 *   <data>/User/globalStorage/<publisher>.<name>/        what an extension keeps for all projects
 *   <data>/User/workspaceStorage/<id>/<publisher>.<name>/  and for one project
 *   <data>/CachedExtensionVSIXs/<publisher>.<name>-<version>  the package it was installed from
 *   <data>/logs/<date>/window<n>/exthost/<publisher>.<name>/  its logs
 *
 * where <data> is ~/Library/Application Support/<editor> on a Mac and %APPDATA%\<editor> on
 * Windows. Paths only: no file is opened here. One list for the classifier, the map and Insights.
 */

/** Each editor's data folder with the home folder its extensions are in (both lower case). */
export const EDITORS = Object.freeze([
  { data: 'code', home: '.vscode' },
  { data: 'code - insiders', home: '.vscode-insiders' },
  { data: 'vscodium', home: '.vscode-oss' },
  { data: 'vscodium - insiders', home: '.vscode-oss-insiders' },
  { data: 'cursor', home: '.cursor' },
  { data: 'windsurf', home: '.windsurf' },
  { data: 'devin', home: '.devin' },
  { data: 'trae', home: '.trae' },
  { data: 'kiro', home: '.kiro' },
  { data: 'antigravity', home: '.antigravity' },
  { data: 'antigravity ide', home: '.antigravity-ide' }
]);

const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DATA_RX = new RegExp(`/(?:library/application support|appdata/roaming|\\.config)/(${EDITORS.map((e) => escapeRx(e.data)).join('|')})/(.*)$`);
const HOME_RX = new RegExp(`/(${EDITORS.map((e) => escapeRx(e.home)).join('|')})/extensions/([^/]+)/`);
// The editor's own files beside the extensions: its list of them, argv.json
const HOME_FILE_RX = /\/\.(?:vscode|vscode-insiders|vscode-oss|vscode-oss-insiders)\/(?:argv\.json|extensions\/[^/]+)$/;
const EXTENSION_ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]*$/;
const VERSIONED = /^([a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]*?)-(\d+\.\d+\.\d+[a-z0-9.+_-]*)$/;

/** "publisher.name-1.2.3-darwin-arm64" (lower case) → its ID and version, or null. */
export function parseExtensionFolder(name) {
  const m = VERSIONED.exec(String(name || '').toLowerCase());
  return m ? { id: m[1], version: m[2] } : null;
}

/** Folders of the editor's own chat view, which GitHub Copilot Chat works in. */
const CHAT_FOLDERS = new Set(['chatsessions', 'chateditingsessions', 'emptywindowchatsessions', 'transferredchatsessions']);

/** For a '/'-separated lower-case path: the editor and what is below its data folder, or null. */
export function editorDataPath(lowerPath) {
  const m = DATA_RX.exec(lowerPath);
  return m ? { editor: m[1], rest: m[2] } : null;
}

/**
 * For a '/'-separated lower-case path in an editor's folders: `{ place, id, folder, version }`.
 * `place` is installed, storage, project-storage, package, log, chat or editor; `id` is the
 * extension's, or null for the editor's own files. Null for a path outside these folders.
 */
export function editorPlace(lowerPath) {
  const inHome = HOME_RX.exec(lowerPath);
  if (inHome) {
    const parsed = parseExtensionFolder(inHome[2]);
    return parsed
      ? { place: 'installed', id: parsed.id, version: parsed.version, folder: inHome[2], home: inHome[1] }
      : { place: 'editor', id: null };
  }
  if (HOME_FILE_RX.test(lowerPath)) return { place: 'editor', id: null };
  const data = editorDataPath(lowerPath);
  if (!data) return null;
  const parts = data.rest.split('/');
  const dirs = parts.length - 1;
  const own = { place: 'editor', id: null };
  if (parts[0] === 'user' && parts[1] === 'globalstorage' && dirs > 2) {
    if (CHAT_FOLDERS.has(parts[2])) return { place: 'chat', id: null };
    return EXTENSION_ID.test(parts[2]) ? { place: 'storage', id: parts[2] } : own;
  }
  if (parts[0] === 'user' && parts[1] === 'workspacestorage' && dirs > 3) {
    if (CHAT_FOLDERS.has(parts[3])) return { place: 'chat', id: null };
    return EXTENSION_ID.test(parts[3]) ? { place: 'project-storage', id: parts[3] } : own;
  }
  if (parts[0] === 'cachedextensionvsixs' && parts[1]) {
    const parsed = parseExtensionFolder(parts[1].replace(/\.vsix$/, ''));
    return parsed ? { place: 'package', id: parsed.id, version: parsed.version } : own;
  }
  if (parts[0] === 'logs') {
    const at = parts.indexOf('exthost');
    if (at > 0 && at + 1 < dirs && EXTENSION_ID.test(parts[at + 1])) return { place: 'log', id: parts[at + 1] };
  }
  return own;
}

/** Extensions that keep one folder per task, with its conversation, below their storage. */
const TASK_EXTENSIONS = new Set(['saoudrizwan.claude-dev', 'rooveterinaryinc.roo-cline', 'kilocode.kilo-code']);

/**
 * What a file in an editor's data folder is, where its place says so, as a short word:
 * unsaved, history, settings, state, chat, chat-edits, task, checkpoint, extension-settings,
 * package or log. Null where the place says nothing. Used by the classifier.
 */
export function editorFileKind(lowerPath) {
  const data = editorDataPath(lowerPath);
  if (!data) return null;
  const parts = data.rest.split('/');
  const name = parts[parts.length - 1];
  if (parts[0] === 'backups') return 'unsaved';
  if (parts[0] === 'cachedextensionvsixs') return 'package';
  if (parts[0] === 'logs' && parts.length > 1) return 'log';
  if (parts[0] !== 'user') return null;
  if (parts[1] === 'history') return 'history';
  if (/^state\.vscdb(\.backup)?(-wal|-shm|-journal)?$/.test(name)) return 'state';
  if (parts.length === 2 || parts[1] === 'snippets' || parts[1] === 'prompts' || parts[1] === 'profiles') return 'settings';
  const at = parts[1] === 'globalstorage' ? 2 : parts[1] === 'workspacestorage' ? 3 : -1;
  if (at < 0 || parts.length <= at + 1) return null;
  if (parts[at] === 'chateditingsessions') return 'chat-edits';
  if (CHAT_FOLDERS.has(parts[at])) return 'chat';
  if (at === 2 && TASK_EXTENSIONS.has(parts[2])) {
    const rest = parts.slice(3, -1);
    if (rest.includes('checkpoints')) return 'checkpoint';
    if (rest[0] === 'tasks' || rest[0] === 'state') return 'task';
    if (rest[0] === 'settings') return 'extension-settings';
  }
  return null;
}
