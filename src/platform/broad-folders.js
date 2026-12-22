/**
 * Folders where a person keeps everything: Documents, Desktop, Downloads, iCloud Drive and the
 * like. A session that was started in one of them does not make it a project, and walking it in
 * full reads the whole of someone's files, for a sync app's folders over the network. The scan
 * leaves such a folder out; the files sessions wrote in it, and the projects inside it that had
 * sessions of their own, are still read. Paths only; nothing is opened.
 */
const HOME_FOLDERS = new Set([
  'desktop', 'documents', 'downloads', 'library', 'movies', 'music', 'pictures', 'public', 'videos', 'applications',
  'library/mobile documents', 'library/cloudstorage', 'library/mobile documents/com~apple~clouddocs',
  'library/mobile documents/com~apple~clouddocs/documents', 'library/mobile documents/com~apple~clouddocs/desktop'
]);
// One account of a sync app: ~/OneDrive - Name, ~/Library/CloudStorage/Dropbox
const SYNC_ACCOUNT = /^(onedrive( - [^/]+)?|dropbox|google drive|icloud ?drive|library\/cloudstorage\/[^/]+)$/;
const SYNC_ACCOUNT_FOLDER = /^onedrive( - [^/]+)?\/(desktop|documents|pictures)$/;
// What iCloud Drive makes when a second Mac's Desktop and Documents join: "Documents - Ada's
// MacBook Pro", named in the person's language, inside Documents, Desktop or iCloud Drive
const OTHER_MAC_COPY = /^(desktop|documents|library\/mobile documents\/com~apple~clouddocs(\/(desktop|documents))?)\/[^/]+ [-\u2013\u2014] [^/]*\b(macbook|imac|mac)\b[^/]*$/;

export function isBroadUserFolder(folderPath, homeDir) {
  const norm = (p) => String(p || '').normalize('NFC').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  const full = norm(folderPath);
  const home = norm(homeDir);
  if (/^\/volumes(\/[^/]+)?$/.test(full)) return true; // Another disk, whole
  if (!home || !full.startsWith(home + '/')) return false;
  const rel = full.slice(home.length + 1);
  return HOME_FOLDERS.has(rel) || SYNC_ACCOUNT.test(rel) || SYNC_ACCOUNT_FOLDER.test(rel) || OTHER_MAC_COPY.test(rel);
}
