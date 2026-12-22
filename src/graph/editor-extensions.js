/**
 * What each AI extension of an editor (VS Code and those built on it) left behind: the files of a
 * scan by the extension their place belongs to (classification/editor-paths.js), for the map's
 * "AI extension" grouping and the Insights card. Numbers, names and versions only.
 */
import { toPathKey } from '../platform/path-keys.js';
import { editorPlace } from '../classification/editor-paths.js';
import { AI_EXTENSIONS, CHAT_VIEW_OWNER, aiExtensionById } from '../discovery/editor-extensions.js';

export const OTHER_EXTENSIONS = 'other-extensions';
export const EDITOR_ITSELF = 'editor';
export const OUTSIDE = 'outside';

// A file's place never changes: worked out once per file and kept with it
const places = new WeakMap();
function placeOf(art) {
  let hit = places.get(art);
  if (!hit && art.extensionKey) {
    // In a folder the user added to the scan for this extension (discovery/extension-homes.js)
    hit = { place: { place: 'home', id: null }, key: art.extensionKey };
    places.set(art, hit);
  }
  if (!hit) {
    const place = editorPlace(toPathKey(art.canonicalPath).toLowerCase());
    const ext = !place ? null : place.place === 'chat' ? CHAT_VIEW_OWNER : aiExtensionById(place.id);
    hit = { place, key: ext ? ext.key : !place ? OUTSIDE : place.id ? OTHER_EXTENSIONS : EDITOR_ITSELF };
    places.set(art, hit);
  }
  return hit;
}

/** Which bucket a file is in: an AI extension's key, or one of the three words above. */
export function extensionKeyOf(art) {
  return placeOf(art).key;
}

const NOT_AI = new Set([OTHER_EXTENSIONS, EDITOR_ITSELF, OUTSIDE]);

/** The AI extension a session was held in, by where its record is, or null. */
export function extensionOfSession(session) {
  if (!session?.sourcePath && !session?.extensionKey) return null;
  const key = session.extensionKey || extensionKeyOf({ canonicalPath: session.sourcePath });
  return NOT_AI.has(key) ? null : AI_EXTENSIONS.find((e) => e.key === key);
}

/** The AI extensions with sessions in this list, those with the most first: what Wrapped can show apart. */
export function extensionsWithSessions(sessions) {
  const found = new Map();
  for (const s of sessions || []) {
    const e = extensionOfSession(s);
    if (!e) continue;
    if (!found.has(e.key)) found.set(e.key, { key: e.key, name: e.name, sessions: 0 });
    found.get(e.key).sessions += 1;
  }
  return [...found.values()].sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name));
}

/** The map's buckets for these files, AI extensions first. */
export function extensionBuckets(files) {
  const present = new Set(files.map(extensionKeyOf));
  return [
    ...AI_EXTENSIONS.map((e) => ({ key: e.key, label: e.name })),
    { key: OTHER_EXTENSIONS, label: 'Other extensions' },
    { key: EDITOR_ITSELF, label: 'The editor itself' },
    { key: OUTSIDE, label: 'Other places' }
  ].filter((b) => present.has(b.key));
}

// Whether a scan holds an AI extension's files: asked with every state, so kept per file list
const holdsAi = new WeakMap();
export function hasAiExtensions(state) {
  const files = state?.artifacts;
  if (!files) return false;
  if (!holdsAi.has(files)) holdsAi.set(files, files.some((a) => !NOT_AI.has(extensionKeyOf(a))));
  return holdsAi.get(files);
}

const PLACE_LABELS = {
  installed: 'the extension itself',
  storage: 'its storage',
  'project-storage': 'its storage per project',
  chat: 'chats in the editor',
  home: 'its own folder',
  package: 'downloaded packages',
  log: 'logs'
};

function newBucket() {
  return { count: 0, bytes: 0, seen: new Set() };
}
function add(bucket, art) {
  bucket.count += 1;
  const inode = art.physicalInodeKey || art.canonicalPath;
  if (bucket.seen.has(inode)) return;
  bucket.seen.add(inode);
  bucket.bytes += art.sizeBytes || 0;
}
const totals = ({ count, bytes }) => ({ count, bytes });

function isBelow(filePath, folders) {
  for (const f of folders) if (filePath.startsWith(f) && /[\\/]/.test(filePath[f.length] || '')) return true;
  return false;
}

function replacedFolders(state) {
  return (state.editorExtensions || []).flatMap((e) => [...e.replaced]);
}

/** The files of AI extensions' replaced versions that may be moved (review-first ones). */
export function replacedVersionIds(state, key = '*') {
  const folders = replacedFolders(state);
  if (!folders.length) return [];
  return (state.artifacts || [])
    .filter((a) => {
      if (a.quarantined || a.cleanupClassification !== 'REVIEW') return false;
      const { place, key: k } = placeOf(a);
      return place?.place === 'installed' && k !== OTHER_EXTENSIONS && (key === '*' || k === key) && isBelow(a.canonicalPath, folders);
    })
    .map((a) => a.id);
}

/**
 * One row per AI extension, largest first, or null when the scan holds no editor's files.
 * `status`: installed, not-installed (the editor's own list, read in full, has no such
 * extension, yet it left data), or null when that cannot be said. `homes` are the extensions
 * whose sessions are in a folder outside the editor (extensionHomesFor); `elsewhere.included`
 * says whether this scan read it.
 */
export function summarizeEditorExtensions(state, { homes = [] } = {}) {
  const live = (state?.artifacts || []).filter((a) => !a.quarantined);
  const rows = new Map();
  const other = newBucket();
  const otherIds = new Set();
  const editor = newBucket();
  const folders = replacedFolders(state);
  for (const art of live) {
    const { place, key } = placeOf(art);
    if (key === OUTSIDE) continue;
    if (key === EDITOR_ITSELF) {
      add(editor, art);
      continue;
    }
    if (key === OTHER_EXTENSIONS) {
      add(other, art);
      otherIds.add(place.id);
      continue;
    }
    let row = rows.get(key);
    if (!row) {
      row = { all: newBucket(), old: newBucket(), oldVersions: new Set(), places: new Map(), homes: new Set(), sessions: new Set(), newestChange: null };
      rows.set(key, row);
    }
    add(row.all, art);
    if (!row.places.has(place.place)) row.places.set(place.place, newBucket());
    add(row.places.get(place.place), art);
    if (place.place === 'installed' && isBelow(art.canonicalPath, folders)) {
      add(row.old, art);
      row.oldVersions.add(place.version);
    }
    if (art.artifactType === 'SESSION_HISTORY') for (const sid of art.sessionIds || []) row.sessions.add(sid);
    if (art.modifiedAt && (!row.newestChange || art.modifiedAt > row.newestChange)) row.newestChange = art.modifiedAt;
  }
  if (!rows.size && !editor.count && !other.count) return null;
  const lists = state.editorExtensions || [];
  const allKnown = lists.length > 0 && lists.every((l) => l.known);
  const included = new Set((state.application?.extensionHomes || []).map((h) => h.key));
  const homeOf = (key) => {
    const home = homes.find((h) => h.key === key);
    return home ? { name: home.app, folder: home.folder, included: included.has(key) } : null;
  };
  const movable = new Map();
  for (const ext of AI_EXTENSIONS) if (rows.get(ext.key)?.old.count) movable.set(ext.key, replacedVersionIds(state, ext.key).length);
  const extensions = AI_EXTENSIONS.filter((e) => rows.has(e.key)).map((e) => {
    const r = rows.get(e.key);
    const installed = lists.some((l) => e.ids.some((id) => l.installed.has(id)));
    return {
      key: e.key,
      name: e.name,
      ...totals(r.all),
      places: [...r.places].map(([place, b]) => ({ place, label: PLACE_LABELS[place] || place, ...totals(b) })).sort((a, b) => b.bytes - a.bytes),
      sessions: r.sessions.size,
      newestChange: r.newestChange,
      // The editor may ship an extension itself (Copilot): its list does not say so
      status: installed ? 'installed' : allKnown && !e.builtIn && !r.places.has('installed') ? 'not-installed' : null,
      old: r.old.count ? { ...totals(r.old), versions: [...r.oldVersions].sort(), movable: movable.get(e.key) || 0 } : null,
      elsewhere: homeOf(e.key)
    };
  });
  extensions.sort((a, b) => b.bytes - a.bytes || b.count - a.count);
  return { extensions, other: { ...totals(other), extensions: otherIds.size }, editor: totals(editor) };
}
