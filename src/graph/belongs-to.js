/**
 * What a file still belongs to: whether the session its path or link names still has a record on
 * this disk, and whether its project's folder is where it was. It explains only; no label and no
 * suggestion follows from it.
 *
 * "Gone" is said only when it is sure to be: the app's folders were read completely (nothing
 * skipped, unreadable, slow, online only or past a file limit) and no record has that ID; a
 * project only when the folder that held it is still there. Otherwise nothing is said.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const RECORD_FOLDERS = new Set(['projects', 'sessions', 'archived_sessions', 'antigravity', 'antigravity-ide', 'antigravity-cli', 'conversations']);
const MAX_WORKSPACE_JSON = 64 * 1024;

const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** Whether the scan read every folder the app may keep session records in. */
export function readCompletely(state) {
  const scan = state.scan;
  if (!scan || scan.status !== 'COMPLETED' || scan.truncated || scan.overflow?.fileCount) return false;
  const roots = (state.application?.knownDataDirectories || []).map((d) => d.path).filter(Boolean);
  const within = (p) => typeof p === 'string' && roots.some((r) => inside(p, r) || inside(r, p));
  if ((state.application?.unreadableContainers || []).length) return false;
  if ((scan.permissionLimitations || []).some((l) => within(l.path))) return false;
  if ((scan.slowFolders || []).some(within)) return false;
  if (scan.onlineOnly?.folderCount) return false;
  // A record folder that is a link was not followed
  return !(scan.skippedSymlinks || []).some((l) => {
    const p = typeof l === 'string' ? l : l?.path || l?.symlinkPath;
    const root = roots.find((r) => p && inside(p, r));
    if (!root) return false;
    const parts = path.relative(root, p).split(path.sep);
    return parts.length <= 2 && parts.some((x) => RECORD_FOLDERS.has(x.toLowerCase()));
  });
}

/** The folder an editor's `workspace.json` names: a path on this computer, or null (a remote, a file of several folders, not readable). */
export function workspaceFolderOf(workspaceJson) {
  try {
    const st = fs.lstatSync(workspaceJson, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > MAX_WORKSPACE_JSON) return null;
    const { folder } = JSON.parse(fs.readFileSync(workspaceJson, 'utf8'));
    return typeof folder === 'string' && /^file:\/\/\//i.test(folder) ? fileURLToPath(folder) : null;
  } catch {
    return null;
  }
}

// A disk that is not connected is missing from here too, so a folder directly in one says nothing
const MOUNTS = /^\/(?:volumes|mnt|media(?:\/[^/]+)?|run\/media\/[^/]+)$/i;

/** 'here', 'gone' or null (cannot say: another disk, no permission, a network share). */
export function folderState(folder) {
  if (!folder || folder.startsWith('\\\\') || MOUNTS.test(path.dirname(folder))) return null;
  try {
    if (fs.lstatSync(folder, { throwIfNoEntry: false })) return 'here';
    return fs.lstatSync(path.dirname(folder), { throwIfNoEntry: false }) ? 'gone' : null;
  } catch {
    return null;
  }
}

/** Answers for the files of one scan; what it looked up is remembered with it. */
export function belongings(state) {
  const complete = readCompletely(state);
  const sessions = new Map();
  for (const s of state.sessions || []) if (s.externalSessionId) sessions.set(String(s.externalSessionId).toLowerCase(), s);
  // A record that could not be parsed is still a record: its file's name holds the ID. One set
  // aside is not the session's record any more
  const recorded = new Set(sessions.keys());
  for (const a of state.artifacts || []) {
    if (a.artifactType !== 'SESSION_HISTORY' || a.quarantined || a.knownPlace?.id === 'claude-transcript-aside') continue;
    for (const id of a.canonicalPath.match(ID) || []) recorded.add(id.toLowerCase());
  }
  const byId = new Map((state.sessions || []).map((s) => [s.id, s]));
  const workspaceById = new Map((state.workspaces || []).map((w) => [w.id, w]));
  const workspaceJson = new Map();
  for (const a of state.artifacts || []) {
    if (a.name === 'workspace.json' && /[\\/]workspaceStorage[\\/][^\\/]+[\\/]workspace\.json$/i.test(a.canonicalPath) && !a.onlineOnly) workspaceJson.set(path.dirname(a.canonicalPath), a.canonicalPath);
  }
  const folders = new Map();
  const stateOf = (folder) => {
    if (!folders.has(folder)) folders.set(folder, folderState(folder));
    return folders.get(folder);
  };
  const storages = new Map();

  const sessionOf = (a) => {
    if (a.knownPlace?.sessionId) return sessions.get(a.knownPlace.sessionId) || null;
    return (a.sessionIds || []).length === 1 ? byId.get(a.sessionIds[0]) || null : null;
  };
  return {
    complete,
    /** `{ state: 'here'|'gone', session }` or null. */
    session(a) {
      const id = a.knownPlace?.sessionId;
      const session = sessionOf(a);
      if (session) return { state: 'here', session };
      if (!id) return null;
      if (recorded.has(id)) return { state: 'here', session: null };
      return complete ? { state: 'gone', session: null } : null;
    },
    /** `{ state: 'here'|'gone', name }` or null. */
    project(a) {
      const m = /^(.*[\\/]workspaceStorage[\\/][^\\/]+)[\\/]/i.exec(a.canonicalPath);
      let folder = null;
      if (m) {
        if (!storages.has(m[1])) storages.set(m[1], workspaceJson.has(m[1]) ? workspaceFolderOf(workspaceJson.get(m[1])) : null);
        folder = storages.get(m[1]);
      } else {
        folder = workspaceById.get(sessionOf(a)?.workspaceId)?.canonicalPath || null;
      }
      const at = folder ? stateOf(folder) : null;
      return at ? { state: at, name: path.basename(folder) } : null;
    }
  };
}
