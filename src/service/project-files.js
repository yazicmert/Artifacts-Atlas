/**
 * Which project a file or folder belongs to, and one name for a file however an app wrote its
 * path. For the scan, Wrapped and the Network view. Paths only; no file is opened, besides Git's
 * own in app-worktrees.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isBroadUserFolder } from '../platform/broad-folders.js';
import { withoutWorktree } from '../insights/prompt-network.js';
import { appWorktrees, outOfWorktrees } from '../discovery/app-worktrees.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

/** Whether a path is a folder or in it. */
export const isInside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** Whether a regular file is there. One in a folder that cannot be read is taken as not there: it must not end a scan. */
export function isRegularFile(p) {
  return Boolean(lstatOrNull(p)?.isFile());
}

/**
 * A project folder may be walked in full only when it is a real project location: never the
 * home folder, a folder that contains it, a drive or filesystem root, or a protected path.
 * (Nor a folder where everything is kept, such as Documents: see broad-folders.js.)
 */
export function isWalkableProjectFolder(folderPath, platformServices) {
  const resolved = path.resolve(folderPath);
  const isRoot = path.parse(resolved).root === resolved;
  return !isRoot && !platformServices.isProtectedSystemPath(resolved) && !isInside(platformServices.homeDir, resolved);
}

/**
 * The worktrees Codex and Cursor made for the sessions of a scan and of the other apps added to
 * it (discovery/app-worktrees.js). Git's files are read only with the dependency-folders
 * permission that scan had.
 */
export function worktreesOf({ workspaces, sessions, peers, scan }, platformServices) {
  if (!scan?.scope?.dependencyFolders) return new Map();
  const folders = [
    ...(workspaces || []).map((w) => w.canonicalPath),
    ...(sessions || []).map((s) => s.recordFolder),
    ...(peers || []).flatMap((p) => p.sessions.map((s) => s.folder))
  ];
  return appWorktrees(new Set(folders), platformServices);
}

/** A folder with the links in it followed; what is gone still has its place, by the folder that is there. */
function followedFolders() {
  const known = new Map();
  const real = (dir) => {
    if (!known.has(dir)) {
      const up = path.dirname(dir);
      let at;
      try {
        at = fs.realpathSync(dir);
      } catch {
        at = up === dir ? dir : path.join(real(up), path.basename(dir));
      }
      known.set(dir, at);
    }
    return known.get(dir);
  };
  return real;
}

/**
 * The one key of a file, however an app wrote its path: links in it followed, a worktree an app
 * made taken as its project (`worktrees`, besides Claude Code's), and one spelling (pathKey).
 * `file` is the path before that, and `copy` whether the path is in such a worktree.
 */
export function fileKeys(platformServices, worktrees = new Map()) {
  const out = outOfWorktrees(worktrees);
  const inProject = (p) => out(withoutWorktree(p));
  const real = followedFolders();
  const memo = new Map();
  const look = (p) => {
    if (!memo.has(p)) {
      const file = real(path.resolve(inProject(p)));
      memo.set(p, { file, key: platformServices.pathKey(file) });
    }
    return memo.get(p);
  };
  const keyOf = (p) => look(p).key;
  keyOf.file = (p) => look(p).file;
  keyOf.copy = (p) => inProject(p) !== p;
  return keyOf;
}

/**
 * Which of the projects shown (`folders`) a file or a session's folder belongs to.
 *
 * A project can hold others (a session started in the home folder makes one of it). Work in an
 * inner one is that project's: told in the outer one it would miss what the scanned app did
 * there. So a file counts for the innermost project it is in (`all`: every project known), or
 * where the scanned app's own sessions shown here changed it too (`ownFiles`). In a folder that
 * holds everything, only what sessions started in that very folder did counts.
 */
export class ProjectMatcher {
  constructor({ folders, all, ownFiles, keyOf, platformServices }) {
    this.keyOf = keyOf;
    this.ownFiles = ownFiles;
    this.platformServices = platformServices;
    this.places = this.deepestFirst(all);
    this.shown = this.deepestFirst(folders);
    this.spelling = new Map();
  }

  deepestFirst(list) {
    return list
      .filter((w) => w.canonicalPath)
      .map((w) => ({ name: w.name, canonicalPath: w.canonicalPath, key: this.keyOf(w.canonicalPath) }))
      .sort((a, b) => b.key.length - a.key.length);
  }

  get any() {
    return this.shown.length > 0;
  }

  holdsAll(dir) {
    return !isWalkableProjectFolder(dir, this.platformServices) || isBroadUserFolder(dir, this.platformServices.homeDir);
  }

  /** The project shown a path is in, when no other project further in holds it. */
  innermost(p) {
    if (!p) return null;
    const key = this.keyOf(p);
    const place = this.places.find((w) => isInside(key, w.key));
    return (place && this.shown.find((w) => w.key === place.key)) || null;
  }

  projectOf(p) {
    if (!p) return null;
    const inner = this.innermost(p);
    if (inner && !this.holdsAll(inner.canonicalPath)) return inner;
    const key = this.keyOf(p);
    return (this.ownFiles.has(key) && this.shown.find((w) => isInside(key, w.key))) || null;
  }

  projectOfFolder(dir) {
    const inner = this.innermost(dir);
    return inner && (this.keyOf(dir) === inner.key || !this.holdsAll(inner.canonicalPath)) ? inner : null;
  }

  /**
   * Of a session started in one of these projects: its work outside them. Who else changed such
   * a file is not looked up, so its story would have holes.
   */
  elsewhere(p) {
    return !this.projectOf(p) && !this.innermost(p);
  }

  /** One spelling of a file for every app: inside a project, as the scan names that project. */
  spell(p) {
    const key = this.keyOf(p);
    if (!this.spelling.has(key)) {
      const place = this.places.find((w) => isInside(key, w.key));
      const parts = this.keyOf.file(p).split(path.sep);
      const spelled = place ? [place.canonicalPath, ...parts.slice(place.key.split(path.sep).length)] : parts;
      this.spelling.set(key, spelled.join(path.sep));
    }
    return this.spelling.get(key);
  }

  spellCall(call) {
    const spell = (p) => this.spell(p);
    const spelled = { ...call, changed: call.changed.map(spell), read: call.read.map(spell) };
    if (call.agent) spelled.agent = call.agent.map((c) => this.spellCall(c));
    return spelled;
  }

  /** What a session did, with its files in that spelling. */
  spelled(flow) {
    const { copy } = this.keyOf;
    return {
      ...flow,
      // A change in a worktree says nothing about the lines of the project's own copy
      links: (flow.links || []).map((l) => ({ ...l, path: this.spell(l.path), ...(l.change && copy(l.path) ? { change: null } : {}) })),
      gitPlaced: (flow.gitPlaced || []).filter((g) => !copy(g.path)).map((g) => ({ ...g, path: this.spell(g.path) })),
      calls: (flow.calls || []).map((c) => this.spellCall(c))
    };
  }
}
