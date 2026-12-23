import fs from 'node:fs';
import path from 'node:path';
import { isOnlineOnly } from '../platform/platform-services.js';
import { wslRootOf } from '../platform/wsl.js';

/**
 * What changed in an application's own folders since its scan, while the app is open and only
 * when the user turned it on. The system says which paths changed; of those only what `lstat`
 * says is looked at (kind, size), never a file's content. It links nothing to a session, gives no
 * label and moves nothing: that is left to a scan. Nothing of it is kept.
 */

/** Paths looked at once events stop coming for this long. */
const SETTLE_MS = 700;
/** With more changed paths than this between two looks, the numbers are "at least". */
const MAX_PENDING = 20000;
/** Files looked at in a folder that appeared as a whole. */
const MAX_IN_NEW_FOLDER = 5000;

/** Folders without the ones inside another of them. */
export function outermost(folders) {
  const unique = [...new Set(folders)].sort((a, b) => a.length - b.length);
  return unique.filter((dir, i) => !unique.slice(0, i).some((up) => dir.startsWith(up.endsWith(path.sep) ? up : up + path.sep)));
}

/** A lock or index a program lays beside a database it opens: reading one makes them too. */
const isDatabaseSide = (filePath) => /-(shm|journal)$/.test(filePath);

export class FolderFollow {
  /**
   * @param {Object} o
   * @param {string[]} o.folders real folders of the application the scan read
   * @param {Map<string, number>} o.known size of every file the scan found, by its real path
   * @param {(filePath: string) => boolean} [o.isMoved] whether Atlas itself moved this file away
   * @param {string[]} [o.leaveOut] folders never looked at (Atlas's own data)
   */
  constructor({ folders, known, isMoved = () => false, leaveOut = [], watch = fs.watch, now = Date.now, settleMs = SETTLE_MS }) {
    this.known = known;
    this.isMoved = isMoved;
    this.leaveOut = leaveOut;
    this.now = now;
    this.settleMs = settleMs;
    this.startedAt = now();
    this.lastChangeAt = null;
    this.complete = true;
    this.pending = new Set();
    this.added = new Map();
    this.grown = new Map();
    this.gone = new Set();
    this.watchers = [];
    this.folders = [];
    // A folder the system cannot watch is named, never passed over silently
    this.notFollowed = [];
    for (const folder of outermost(folders)) {
      // Watching a WSL folder would keep its distribution running, and Windows is told of no changes there
      if (wslRootOf(folder)) {
        this.notFollowed.push(folder);
        continue;
      }
      try {
        const watcher = watch(folder, { recursive: true, persistent: false }, (_event, name) => this.note(folder, name));
        watcher.on('error', () => this.lose(folder, watcher));
        this.watchers.push(watcher);
        this.folders.push(folder);
      } catch {
        this.notFollowed.push(folder);
      }
    }
  }

  lose(folder, watcher) {
    try {
      watcher.close();
    } catch {
      // Already closed
    }
    this.folders = this.folders.filter((f) => f !== folder);
    if (!this.notFollowed.includes(folder)) this.notFollowed.push(folder);
  }

  note(folder, name) {
    if (!name) {
      // The system lost count of what changed
      this.complete = false;
      return;
    }
    const full = path.join(folder, String(name));
    if (this.leaveOut.some((dir) => full === dir || full.startsWith(dir + path.sep))) return;
    if (this.pending.size >= MAX_PENDING) this.complete = false;
    else this.pending.add(full);
    if (!this.timer) {
      this.timer = setTimeout(() => this.look(), this.settleMs);
      this.timer.unref?.();
    }
  }

  /** Looks at the paths that changed since the last look. */
  look() {
    clearTimeout(this.timer);
    this.timer = null;
    const paths = [...this.pending];
    this.pending.clear();
    const missing = [];
    let changed = false;
    for (const filePath of paths) {
      const found = this.check(filePath);
      if (found === null) missing.push(filePath);
      else if (found) changed = true;
    }
    if (missing.length && this.markGone(missing)) changed = true;
    if (changed) this.lastChangeAt = this.now();
  }

  /** null when nothing is there; else whether it changes what is known. */
  check(filePath, budget = { left: MAX_IN_NEW_FOLDER }) {
    let stat;
    try {
      stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    } catch {
      return false; // Not to be read: the scan names such folders
    }
    if (!stat) return null;
    if (stat.isSymbolicLink()) return false;
    if (stat.isDirectory()) return this.checkFolder(filePath, budget);
    if (!stat.isFile() || isDatabaseSide(filePath)) return false;
    this.gone.delete(filePath);
    const size = isOnlineOnly(stat, filePath) ? 0 : stat.size;
    const before = this.known.get(filePath);
    if (before === undefined) {
      if (this.added.get(filePath) === size) return false;
      // An empty file says nothing yet
      if (size === 0) return this.added.delete(filePath);
      this.added.set(filePath, size);
      return true;
    }
    const had = this.grown.get(filePath) || 0;
    if (size - before === had) return false;
    if (size === before) this.grown.delete(filePath);
    else this.grown.set(filePath, size - before);
    return true;
  }

  /** A folder moved in as a whole is told as one change on some systems: its files are new too. */
  checkFolder(folder, budget) {
    let entries;
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return false;
    }
    let changed = false;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = path.join(folder, entry.name);
      if (this.known.has(child) || this.added.has(child) || this.pending.has(child)) continue;
      if (budget.left-- <= 0) {
        this.complete = false;
        break;
      }
      if (this.check(child, budget)) changed = true;
    }
    return changed;
  }

  markGone(paths) {
    let changed = false;
    const folders = [];
    for (const filePath of paths) {
      this.grown.delete(filePath);
      if (this.added.delete(filePath)) changed = true;
      else if (this.known.has(filePath)) {
        if (!this.gone.has(filePath) && !this.isMoved(filePath)) {
          this.gone.add(filePath);
          changed = true;
        }
      } else folders.push(filePath);
    }
    // What is not a known file may be a folder that went with everything in it
    if (folders.length) {
      const gone = new Set(folders);
      const isIn = (filePath) => {
        for (let dir = path.dirname(filePath); dir.length > 1; dir = path.dirname(dir)) {
          if (gone.has(dir)) return true;
          if (dir === path.dirname(dir)) return false;
        }
        return false;
      };
      for (const filePath of this.known.keys()) {
        if (!this.gone.has(filePath) && isIn(filePath) && !this.isMoved(filePath)) {
          this.gone.add(filePath);
          this.grown.delete(filePath);
          changed = true;
        }
      }
      for (const filePath of [...this.added.keys()]) {
        if (isIn(filePath)) {
          this.added.delete(filePath);
          changed = true;
        }
      }
    }
    return changed;
  }

  /** Numbers and folder names since the scan. */
  summary() {
    let newBytes = 0;
    let grownBytes = 0;
    let shrunkBytes = 0;
    const places = new Map();
    const add = (filePath, bytes, files) => {
      const root = this.folders.find((f) => filePath.startsWith(f + path.sep));
      const rest = root ? path.relative(root, filePath).split(path.sep) : [];
      // The folder of the app it is in; a file directly in the app's folder has none
      const name = rest.length > 1 ? rest[0] : null;
      const at = places.get(name) || { name, bytes: 0, files: 0 };
      at.bytes += bytes;
      at.files += files;
      places.set(name, at);
    };
    for (const [filePath, size] of this.added) {
      newBytes += size;
      add(filePath, size, 1);
    }
    for (const [filePath, delta] of this.grown) {
      if (delta > 0) {
        grownBytes += delta;
        add(filePath, delta, 0);
      } else shrunkBytes -= delta;
    }
    const total = newBytes + grownBytes;
    const top = [...places.values()].filter((p) => p.name).sort((a, b) => b.bytes - a.bytes)[0] || null;
    return {
      newFiles: this.added.size,
      newBytes,
      grownFiles: [...this.grown.values()].filter((d) => d > 0).length,
      grownBytes,
      shrunkBytes,
      goneFiles: this.gone.size,
      // Named only when more than half is there
      mostIn: top && total > 0 && top.bytes * 2 > total ? top.name : null,
      complete: this.complete,
      lastChangeAt: this.lastChangeAt,
      notFollowed: [...this.notFollowed]
    };
  }

  /** The files behind the numbers, largest change first. */
  files(limit = 100) {
    const all = [
      ...[...this.added].map(([filePath, size]) => ({ path: filePath, sizeBytes: size, deltaBytes: size, isNew: true })),
      ...[...this.grown].map(([filePath, delta]) => ({ path: filePath, sizeBytes: (this.known.get(filePath) || 0) + delta, deltaBytes: delta, isNew: false }))
    ];
    return { total: all.length, results: all.sort((a, b) => Math.abs(b.deltaBytes) - Math.abs(a.deltaBytes)).slice(0, limit) };
  }

  get hasChanges() {
    return !this.complete || this.added.size > 0 || this.grown.size > 0 || this.gone.size > 0;
  }

  close() {
    clearTimeout(this.timer);
    this.timer = null;
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // Already closed
      }
    }
    this.watchers = [];
  }
}
