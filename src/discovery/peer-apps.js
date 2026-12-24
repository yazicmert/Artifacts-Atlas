/**
 * The coding apps whose session records tell, in a project several of them worked in, which of
 * them wrote a file. A scan of one reads another's records only when the user added that app;
 * then only its session records, as a scan of that app reads them, and of those only which files
 * its tool calls wrote, which paths its commands name as output, and when (graph/peer-links.js).
 * Its prompts are read for the Network view only, and only when the user allowed that apart.
 */
import fs from 'node:fs';
import path from 'node:path';
import { findKnownAppProfile } from './app-footprint.js';

const cursorData = (ps) => (ps.isWindowsLayout ? path.join(ps.getWindowsAppDataDirs().roaming, 'Cursor') : path.join(ps.homeDir, 'Library', 'Application Support', 'Cursor'));

/**
 * `recordFolders`: where each keeps its session records, the places its reader opens.
 * `promptFiles`: files that hold its prompts and are read for the Network view only.
 * An app without an adapter of its own is known by its profile; its records are recognised, so
 * what it wrote is likely, never verified. Antigravity's encoded conversations are not opened:
 * only the transcripts it keeps beside them.
 */
export const PEER_APPS = Object.freeze([
  { key: 'claude-code', adapterId: 'claude-code', name: 'Claude Code', recordFolders: (ps) => ps.claudeConfigHomes().map((dir) => path.join(dir, 'projects')) },
  { key: 'codex', adapterId: 'codex-cli', name: 'Codex', recordFolders: (ps) => ps.codexHomes().flatMap((dir) => [path.join(dir, 'sessions'), path.join(dir, 'archived_sessions')]) },
  { key: 'cursor', adapterId: 'cursor-ide', name: 'Cursor', recordFolders: (ps) => [path.join(ps.homeDir, '.cursor', 'projects'), path.join(cursorData(ps), 'User', 'workspaceStorage')], promptFiles: (ps) => [path.join(cursorData(ps), 'User', 'globalStorage', 'state.vscdb')] },
  { key: 'antigravity', adapterId: 'generic-macos-app', profileId: 'gemini', name: 'Antigravity', recordFolders: (ps) => ['antigravity', 'antigravity-ide', 'antigravity-cli', 'antigravity-backup'].map((dir) => path.join(ps.homeDir, '.gemini', dir, 'brain')) }
]);

/** Which of them an application is, or null. */
export function peerAppOf(application) {
  if (!application) return null;
  return PEER_APPS.find((p) => (p.profileId ? application.adapterId === p.adapterId && findKnownAppProfile({ name: application.name, bundleId: application.bundleId })?.id === p.profileId : application.adapterId === p.adapterId)) || null;
}

/** An editor of the VS Code family: its AI is in extensions, whose own folders are added apart (extension-homes.js). */
export function isEditorApplication(application) {
  return Boolean(application) && findKnownAppProfile({ name: application.name, bundleId: application.bundleId })?.editor === true;
}

/** What a scan of such an editor can read besides: the apps beside it. Claude Code and Codex come with their extension. */
const BESIDE_AN_EDITOR = new Set(['cursor', 'antigravity']);

/** A real folder with something in it. */
function holdsSomething(dir) {
  try {
    return Boolean(fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) && fs.readdirSync(dir).some((name) => !name.startsWith('.'));
  } catch {
    return false;
  }
}

/**
 * The other apps with session records here that a scan of this application could read too:
 * [{ key, name, folder, folders }]. Folder names only; nothing is opened. None for an app that is
 * neither one of them nor such an editor, which is asked about apart; one already part of the scan (an editor's extension) is left out.
 */
export function peerAppsFor(application, platformServices) {
  const own = peerAppOf(application);
  const editor = !own && isEditorApplication(application);
  if (!own && !editor) return [];
  const inScan = new Set((application.extensionHomes || []).map((h) => h.key));
  return PEER_APPS.filter((p) => p !== own && !inScan.has(p.key) && (!editor || BESIDE_AN_EDITOR.has(p.key)))
    .map((p) => {
      const folders = p.recordFolders(platformServices).filter((dir) => !platformServices.isProtectedSystemPath(dir) && holdsSomething(dir));
      return {
        key: p.key,
        name: p.name,
        adapterId: p.adapterId,
        folder: folders[0] || null,
        folders,
        promptFiles: p.promptFiles ? p.promptFiles(platformServices).filter((f) => !platformServices.isProtectedSystemPath(f)) : [],
        // Read by its definition: as itself, inside these folders only
        readAs: p.profileId ? { ...application, name: p.name, bundleId: null, bundlePath: null, adapterId: p.adapterId, knownDataDirectories: folders.map((dir) => ({ role: 'KNOWN_APP_LOCATION', path: dir })) } : application
      };
    })
    .filter((p) => p.folder);
}
