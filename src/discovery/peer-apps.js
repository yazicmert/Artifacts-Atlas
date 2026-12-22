/**
 * The coding apps whose session records tell, in a project several of them worked in, which of
 * them wrote a file. A scan of one reads another's records only when the user added that app;
 * then only its session records, as a scan of that app reads them, and of those only which files
 * its tool calls wrote, which paths its commands name as output, and when (graph/peer-links.js).
 */
import fs from 'node:fs';
import path from 'node:path';

const cursorData = (ps) => (ps.isWindowsLayout ? path.join(ps.getWindowsAppDataDirs().roaming, 'Cursor') : path.join(ps.homeDir, 'Library', 'Application Support', 'Cursor'));

/** `recordFolders`: where each keeps its session records, the places its reader opens. */
export const PEER_APPS = Object.freeze([
  { key: 'claude-code', adapterId: 'claude-code', name: 'Claude Code', recordFolders: (ps) => ps.claudeConfigHomes().map((dir) => path.join(dir, 'projects')) },
  { key: 'codex', adapterId: 'codex-cli', name: 'Codex', recordFolders: (ps) => ps.codexHomes().flatMap((dir) => [path.join(dir, 'sessions'), path.join(dir, 'archived_sessions')]) },
  { key: 'cursor', adapterId: 'cursor-ide', name: 'Cursor', recordFolders: (ps) => [path.join(ps.homeDir, '.cursor', 'projects'), path.join(cursorData(ps), 'User', 'workspaceStorage')] }
]);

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
 * not one of them; one already part of the scan (an editor's extension) is left out.
 */
export function peerAppsFor(application, platformServices) {
  if (!application || !PEER_APPS.some((p) => p.adapterId === application.adapterId)) return [];
  const inScan = new Set((application.extensionHomes || []).map((h) => h.key));
  return PEER_APPS.filter((p) => p.adapterId !== application.adapterId && !inScan.has(p.key))
    .map((p) => {
      const folders = p.recordFolders(platformServices).filter((dir) => !platformServices.isProtectedSystemPath(dir) && holdsSomething(dir));
      return { key: p.key, name: p.name, adapterId: p.adapterId, folder: folders[0] || null, folders };
    })
    .filter((p) => p.folder);
}
