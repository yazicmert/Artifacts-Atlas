import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { wslRootOf, linuxPathOf, normalizeWslHomes } from './wsl.js';

/**
 * A file's physical identity, `${dev}:${ino}`. Node gives `ino` as a plain number, which
 * cannot hold every 64-bit file ID: on NTFS the ID carries a sequence number in its high bits,
 * so it is often above 2^53, where neighbouring IDs round to the same number and two different
 * files would look like one hardlinked file. Such an ID is read again exactly, as a BigInt.
 */
export function physicalInodeKey(lstat, filePath) {
  // Files in a WSL distribution all report device 0: the distribution stands in for it, so two
  // distributions' files never look like one
  if (Number(lstat.dev) === 0) {
    const root = wslRootOf(filePath);
    if (root) return `${root.toLowerCase()}:${lstat.ino}`;
  }
  if (Number.isSafeInteger(lstat.ino) && Number.isSafeInteger(lstat.dev)) return `${lstat.dev}:${lstat.ino}`;
  try {
    const exact = fs.lstatSync(filePath, { bigint: true });
    return `${exact.dev}:${exact.ino}`;
  } catch {
    return `${lstat.dev}:${lstat.ino}`;
  }
}

/** Where macOS keeps what iCloud Drive and other sync apps manage, in any home folder. */
const MAC_SYNCED_PLACES = /^\/Users\/[^/]+\/(Desktop|Documents|Library\/(Mobile Documents|CloudStorage))\//;

/**
 * True for a file that is listed on this disk but whose content is not on it: an online-only
 * file of a sync app such as OneDrive or iCloud Drive (a placeholder), which the system
 * downloads when it is read. No space is allocated to it. A small file can hold its content in
 * the volume's own records with no space allocated either, so only files over 4 KB count.
 * Windows drive paths (a WSL distribution's share reports space its own way), and on a Mac the
 * places sync apps manage.
 */
export function isOnlineOnly(lstat, filePath, platform = process.platform) {
  if (!lstat || typeof filePath !== 'string') return false;
  if (platform === 'win32' ? !/^[A-Za-z]:\\/.test(filePath) : platform !== 'darwin' || !MAC_SYNCED_PLACES.test(filePath)) return false;
  return Number(lstat.size) > 4096 && Number(lstat.blocks) === 0;
}

/**
 * True when macOS refused to download something for this process (EDEADLK): the Mac app starts
 * the backend with downloads turned off, so a folder or file iCloud keeps online answers with
 * this error at once instead of being fetched. Node has no name for it, only its number.
 */
export function isNotDownloaded(err, platform = process.platform) {
  return Boolean(err) && (err.code === 'EDEADLK' || (platform === 'darwin' && err.errno === -11));
}

const SYSTEM_PROTECTED_PREFIXES = [
  '/System',
  '/bin',
  '/sbin',
  '/usr',
  '/etc',
  '/private/etc',
  '/dev',
  '/proc',
  '/sys',
  '/Library/Apple',
  '/Library/Application Support/com.apple.TCC',
  '/private/var/db',
  '/var/db'
];

const HOME_PROTECTED_RELATIVES = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.config/gcloud',
  'Library/Keychains',
  'Library/Application Support/com.apple.TCC',
  'Library/Safari',
  'Library/Mail',
  'Library/Messages'
];

/** Windows system locations, relative to the system drive. Compared without regard to case. */
const WINDOWS_PROTECTED_RELATIVES = [
  'Windows',
  'Program Files',
  'Program Files (x86)',
  'ProgramData\\Microsoft',
  'System Volume Information',
  '$Recycle.Bin',
  'Recovery'
];

const WINDOWS_HOME_PROTECTED_RELATIVES = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  'AppData\\Roaming\\gnupg',
  'AppData\\Roaming\\Microsoft\\Credentials',
  'AppData\\Roaming\\Microsoft\\Protect',
  'AppData\\Roaming\\Microsoft\\Crypto',
  'AppData\\Roaming\\Microsoft\\SystemCertificates',
  'AppData\\Local\\Microsoft\\Credentials',
  'AppData\\Local\\Microsoft\\Vault'
];

const isWindowsPath = (p) => /^[A-Za-z]:[\\/]/.test(p);

/** True when `candidate` is `base` or inside it; Windows paths compare without case. */
function isSameOrInside(candidate, base, separator, ignoreCase) {
  const a = ignoreCase ? candidate.toLowerCase() : candidate;
  const b = ignoreCase ? base.toLowerCase() : base;
  return a === b || a.startsWith(b.endsWith(separator) ? b : b + separator);
}

export class PlatformServices {
  constructor(options = {}) {
    // Past this many roots, root checks look up a path's ancestors in an index of the roots
    // instead of comparing it with each root (same answers; tests compare the two)
    this.rootIndexMinRoots = 8;
    const rawHome = path.resolve(options.homeDir || os.homedir());
    try {
      this.homeDir = fs.realpathSync(rawHome);
    } catch {
      this.homeDir = rawHome;
    }
    this.platform = options.platform || process.platform;
    // The environment the app's own folders may be moved by (CLAUDE_CONFIG_DIR, CODEX_HOME, …)
    this.env = options.env || process.env;
    this.liveHomeOverride = typeof options.liveHome === 'boolean' ? options.liveHome : null;
    this.overridesCache = null;
    // Tests name their own temp folders; otherwise this machine's are used
    this.tempBases = Array.isArray(options.tempBases) ? options.tempBases : null;
    this.setWslHomes(options.wslHomes);
  }

  /**
   * Linux homes inside WSL that the user added in Settings (see wsl.js). Read only with the
   * live home of a Windows user on Windows; their Claude Code and Codex folders are read like
   * ~/.claude and ~/.codex.
   */
  setWslHomes(list) {
    this.wslHomesWanted = normalizeWslHomes(list);
    this.claudeHomesCache = null;
    this.codexHomesCache = null;
  }

  get wslHomes() {
    if (!this.wslHomesWanted || this.wslHomesWanted.length === 0) return [];
    if (this.platform !== 'win32' || process.platform !== 'win32' || !this.isLiveHome) return [];
    return this.wslHomesWanted;
  }

  /** A real folder (not a link, not protected) named `name` in each WSL home that has one. */
  wslAppFolders(name) {
    const out = [];
    for (const home of this.wslHomes) {
      const dir = path.join(home, name);
      const st = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (st && st.isDirectory() && !this.isProtectedSystemPath(dir)) out.push(dir);
    }
    return out;
  }

  /**
   * True when this is the home folder of the user running the app, laid out like this system:
   * not the sample, not a folder named with --home, not a Windows layout read on a Mac. Only
   * then do this machine's temp folder and environment variables describe it.
   */
  get isLiveHome() {
    if (this.liveHomeOverride !== null) return this.liveHomeOverride;
    let real;
    try {
      real = fs.realpathSync(os.homedir());
    } catch {
      real = path.resolve(os.homedir());
    }
    return real === this.homeDir && (this.platform === 'win32') === (process.platform === 'win32');
  }

  /**
   * Folders an app was told to use instead of its default by an environment variable the app
   * itself reads: CLAUDE_CONFIG_DIR for Claude Code, CODEX_HOME for Codex. Used only for the
   * live home, and only when the folder exists, is a real folder and is not a protected place.
   */
  appHomeOverrides() {
    if (this.overridesCache) return this.overridesCache;
    const out = {};
    if (this.isLiveHome) {
      for (const [id, name] of [['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME']]) {
        const dir = this.validOverrideDir(this.env[name]);
        if (dir) out[id] = dir;
      }
    }
    this.overridesCache = out;
    return out;
  }

  validOverrideDir(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    let raw = value.trim();
    if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) raw = path.join(this.homeDir, raw.slice(1));
    if (!path.isAbsolute(raw)) return null;
    let real;
    try {
      real = fs.realpathSync(raw);
    } catch {
      return null;
    }
    const stat = fs.lstatSync(real, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory() || this.isProtectedSystemPath(real)) return null;
    // Never a folder that holds the home folder
    if (this.homeDir === real || this.homeDir.startsWith(real.endsWith(path.sep) ? real : real + path.sep)) return null;
    return real;
  }

  /** Claude Code's or Codex's own folder: the moved one when set, else ~/.claude or ~/.codex. */
  appHome(id) {
    const moved = this.appHomeOverrides()[id];
    if (moved) return moved;
    return path.join(this.homeDir, id === 'codex' ? '.codex' : '.claude');
  }

  /**
   * Every Claude Code config folder in the home folder being read: its own (appHome) first,
   * then ~/.claude when CLAUDE_CONFIG_DIR moved it, then `~/.claude-<name>` folders people make
   * for another account (`CLAUDE_CONFIG_DIR=~/.claude-work claude`). The Mac app never sees a
   * shell's variables, so the others are found by name and layout: a real folder (not a link,
   * not protected) with a real `projects` folder, which other tools named `.claude-…`
   * (claude-code-router) do not have. Listed again after two seconds, so a new one is seen.
   */
  claudeConfigHomes() {
    const now = Date.now();
    if (this.claudeHomesCache && now - this.claudeHomesAt < 2000) return this.claudeHomesCache;
    const homes = [this.appHome('claude')];
    let names = [];
    try {
      names = fs.readdirSync(this.homeDir).sort();
    } catch {
      names = [];
    }
    for (const name of names) {
      if (name !== '.claude' && !/^\.claude-./.test(name)) continue;
      const dir = path.join(this.homeDir, name);
      if (homes.includes(dir) || this.isProtectedSystemPath(dir)) continue;
      const st = fs.lstatSync(dir, { throwIfNoEntry: false });
      const projects = st && st.isDirectory() ? fs.lstatSync(path.join(dir, 'projects'), { throwIfNoEntry: false }) : null;
      if (projects && projects.isDirectory()) homes.push(dir);
    }
    // Claude Code run inside WSL: its folders in each Linux home the user added, by the same rules
    for (const wslHome of this.wslHomes) {
      let wslNames = [];
      try {
        wslNames = fs.readdirSync(wslHome).sort();
      } catch {
        wslNames = [];
      }
      for (const name of wslNames) {
        if (name !== '.claude' && !/^\.claude-./.test(name)) continue;
        const dir = path.join(wslHome, name);
        if (homes.includes(dir) || this.isProtectedSystemPath(dir)) continue;
        const st = fs.lstatSync(dir, { throwIfNoEntry: false });
        const projects = st && st.isDirectory() ? fs.lstatSync(path.join(dir, 'projects'), { throwIfNoEntry: false }) : null;
        if (projects && projects.isDirectory()) homes.push(dir);
      }
    }
    this.claudeHomesCache = homes;
    this.claudeHomesAt = now;
    return homes;
  }

  /** Codex's folders: its own (appHome), then `.codex` in each WSL home the user added. */
  codexHomes() {
    const now = Date.now();
    if (this.codexHomesCache && now - this.codexHomesAt < 2000) return this.codexHomesCache;
    this.codexHomesCache = [this.appHome('codex'), ...this.wslAppFolders('.codex')];
    this.codexHomesAt = now;
    return this.codexHomesCache;
  }

  /**
   * A path as the classification rules read it: inside a moved app folder or another Claude
   * Code config folder, the same path under ~/.claude or ~/.codex, so a transcript there is
   * still a session record and a skill there is still kept.
   */
  logicalPath(p) {
    const overrides = this.appHomeOverrides();
    for (const [id, dir] of Object.entries(overrides)) {
      if (p === dir || p.startsWith(dir + path.sep)) {
        return path.join(this.homeDir, id === 'codex' ? '.codex' : '.claude') + p.slice(dir.length);
      }
    }
    if (!this.claudeHomePath) {
      this.claudeHomePath = path.join(this.homeDir, '.claude');
      this.claudeSiblingPrefix = `${this.claudeHomePath}-`;
    }
    const claudeHome = this.claudeHomePath;
    // Inside a WSL home: its Claude Code and Codex folders read as ~/.claude and ~/.codex
    if (p.startsWith('\\\\') && this.wslHomes.length > 0) {
      for (const dir of this.claudeConfigHomes()) {
        if (dir !== claudeHome && wslRootOf(dir) && (p === dir || p.startsWith(dir + path.sep))) return claudeHome + p.slice(dir.length);
      }
      for (const dir of this.codexHomes().slice(1)) {
        if (p === dir || p.startsWith(dir + path.sep)) return path.join(this.homeDir, '.codex') + p.slice(dir.length);
      }
      return p;
    }
    if (p.startsWith(this.claudeSiblingPrefix)) {
      for (const dir of this.claudeConfigHomes()) {
        if (dir !== claudeHome && p.startsWith(dir + path.sep)) {
          return claudeHome + p.slice(dir.length);
        }
      }
    }
    return p;
  }

  /**
   * realpath of an authorized root or an ancestor folder, remembered for two seconds: a cleanup
   * of tens of thousands of files asks the same few folders for every file. Files themselves
   * are always resolved afresh.
   */
  memoRealPath(p) {
    const now = Date.now();
    if (!this.realMemo || now - this.realMemoAt > 2000) {
      this.realMemo = new Map();
      this.linkMemo = new Map();
      this.realMemoAt = now;
    }
    let real = this.realMemo.get(p);
    if (real === undefined) {
      real = this.resolveRealPathSafe(p);
      this.realMemo.set(p, real);
    }
    return real;
  }

  /** Whether a folder is a link (or unreadable), remembered like memoRealPath. */
  memoIsLinkOrMissing(dir) {
    this.memoRealPath(dir);
    let v = this.linkMemo.get(dir);
    if (v === undefined) {
      try {
        v = fs.lstatSync(dir).isSymbolicLink();
      } catch {
        v = true;
      }
      this.linkMemo.set(dir, v);
    }
    return v;
  }

  /**
   * One key for every way apps write the same path: an accented letter as one character or two
   * (a Mac's folders and an AI's text differ there), and upper or lower case, which Windows and
   * macOS do not tell apart. For comparing only, never for opening a file.
   */
  pathKey(p) {
    const key = String(p).normalize('NFC');
    return this.platform === 'win32' || this.platform === 'darwin' ? key.toLowerCase() : key;
  }

  /**
   * Resolves canonical path safely without throwing when path doesn't exist.
   */
  resolveRealPathSafe(targetPath) {
    try {
      return fs.realpathSync(targetPath);
    } catch {
      return path.resolve(targetPath);
    }
  }

  /** Roots by path, normalized and real, each with its first position in the list. */
  rootIndex(authorizedRoots) {
    this.memoRealPath('/');
    if (!this.rootIndexes || this.rootIndexesAt !== this.realMemoAt) {
      this.rootIndexes = new WeakMap();
      this.rootIndexesAt = this.realMemoAt;
    }
    let ix = this.rootIndexes.get(authorizedRoots);
    if (!ix) {
      ix = { norm: new Map(), real: new Map(), normRoots: [] };
      authorizedRoots.forEach((root, i) => {
        const n = path.resolve(root);
        const r = this.memoRealPath(n);
        ix.normRoots.push(n);
        if (!ix.norm.has(n)) ix.norm.set(n, i);
        if (!ix.real.has(r)) ix.real.set(r, i);
      });
      this.rootIndexes.set(authorizedRoots, ix);
    }
    return ix;
  }

  /** Smallest list position among roots that are `p` or one of its ancestors (not '/', as before). */
  firstRootOf(p, map) {
    let best = Infinity;
    let cur = p;
    for (;;) {
      const i = map.get(cur);
      if (i !== undefined && i < best && (cur !== path.parse(cur).root || cur === p)) best = i;
      const cut = cur.lastIndexOf(path.sep);
      if (cut <= 0) break;
      cur = cur.slice(0, cut);
    }
    return best;
  }

  /**
   * Checks whether a candidate path is within at least one authorized root directory.
   */
  isWithinAuthorizedRoots(candidatePath, authorizedRoots = []) {
    const normalizedCandidate = path.resolve(candidatePath);
    const realCandidate = this.resolveRealPathSafe(candidatePath);
    if (!isWindowsPath(normalizedCandidate) && authorizedRoots.length > this.rootIndexMinRoots) {
      const ix = this.rootIndex(authorizedRoots);
      return (
        this.firstRootOf(normalizedCandidate, ix.norm) !== Infinity ||
        this.firstRootOf(normalizedCandidate, ix.real) !== Infinity ||
        this.firstRootOf(realCandidate, ix.norm) !== Infinity ||
        this.firstRootOf(realCandidate, ix.real) !== Infinity
      );
    }
    for (const root of authorizedRoots) {
      const normalizedRoot = path.resolve(root);
      const realRoot = this.memoRealPath(normalizedRoot);
      if (
        normalizedCandidate === normalizedRoot ||
        normalizedCandidate.startsWith(normalizedRoot + path.sep) ||
        normalizedCandidate === realRoot ||
        normalizedCandidate.startsWith(realRoot + path.sep) ||
        realCandidate === normalizedRoot ||
        realCandidate.startsWith(normalizedRoot + path.sep) ||
        realCandidate === realRoot ||
        realCandidate.startsWith(realRoot + path.sep)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns true if the path falls inside a protected OS or sensitive credential location.
   */
  isProtectedSystemPath(targetPath) {
    const resolved = path.resolve(targetPath);
    // A filesystem or drive root, or the home folder itself
    if (path.parse(resolved).root === resolved || resolved === this.homeDir) {
      return true;
    }

    // Inside a WSL distribution: the places a Mac or Linux home protects, as Linux names them
    const linux = linuxPathOf(resolved);
    if (linux !== null) {
      if (linux === '/' || linux === '/home' || /^\/home\/[^/]+$/.test(linux) || linux === '/root') return true;
      for (const prefix of SYSTEM_PROTECTED_PREFIXES) {
        if (linux === prefix || linux.startsWith(prefix + '/')) return true;
      }
      const home = /^\/home\/[^/]+|^\/root/.exec(linux);
      if (home) {
        const rel = linux.slice(home[0].length + 1);
        for (const prot of HOME_PROTECTED_RELATIVES) {
          if (rel === prot || rel.startsWith(prot + '/')) return true;
        }
      }
      return false;
    }

    if (isWindowsPath(resolved)) {
      if (resolved.toLowerCase() === this.homeDir.toLowerCase()) {
        return true;
      }
      const drive = resolved.slice(0, 3);
      for (const rel of WINDOWS_PROTECTED_RELATIVES) {
        if (isSameOrInside(resolved, drive + rel, '\\', true)) {
          return true;
        }
      }
      for (const rel of WINDOWS_HOME_PROTECTED_RELATIVES) {
        if (isSameOrInside(resolved, `${this.homeDir}\\${rel}`, '\\', true)) {
          return true;
        }
      }
      return false;
    }

    for (const prefix of SYSTEM_PROTECTED_PREFIXES) {
      if (resolved === prefix || resolved.startsWith(prefix + '/')) {
        return true;
      }
    }

    if (!this.homeProtectedPaths) this.homeProtectedPaths = HOME_PROTECTED_RELATIVES.map((rel) => path.join(this.homeDir, rel));
    for (const fullProtected of this.homeProtectedPaths) {
      if (resolved === fullProtected || resolved.startsWith(fullProtected + path.sep)) {
        return true;
      }
    }

    return false;
  }

  /**
   * For a child of a folder that is itself allowed (not protected): only an exact match on a
   * protected path (or the home folder) can make the child protected, because anything strictly
   * inside a protected path has a protected parent. Windows paths keep the full check.
   */
  isProtectedChildPath(childPath) {
    if (isWindowsPath(childPath) || childPath.startsWith('\\\\')) return this.isProtectedSystemPath(childPath);
    if (!this.exactProtected) {
      this.exactProtected = new Set([...SYSTEM_PROTECTED_PREFIXES, this.homeDir, ...HOME_PROTECTED_RELATIVES.map((rel) => path.join(this.homeDir, rel))]);
    }
    return this.exactProtected.has(childPath);
  }

  /**
   * Inspects an entry with lstat (does not follow symlinks by default) and validates symlink boundaries.
   */
  inspectEntry(entryPath, authorizedRoots = []) {
    const absPath = path.resolve(entryPath);
    if (this.isProtectedSystemPath(absPath)) {
      return {
        allowed: false,
        reason: 'PROTECTED_SYSTEM_PATH',
        absPath
      };
    }

    let lstat;
    try {
      lstat = fs.lstatSync(absPath);
    } catch (err) {
      return {
        allowed: false,
        reason: err.code === 'EACCES' || err.code === 'EPERM' ? 'PERMISSION_DENIED' : 'NOT_FOUND',
        errorCode: err.code || 'UNKNOWN',
        absPath
      };
    }

    if (lstat.isSymbolicLink()) {
      let realTarget;
      try {
        realTarget = fs.realpathSync(absPath);
      } catch {
        return {
          allowed: false,
          isSymlink: true,
          reason: 'BROKEN_SYMLINK',
          absPath
        };
      }

      if (this.isProtectedSystemPath(realTarget)) {
        return {
          allowed: false,
          isSymlink: true,
          realTarget,
          reason: 'SYMLINK_TO_PROTECTED_PATH',
          absPath
        };
      }

      const insideBoundary = this.isWithinAuthorizedRoots(realTarget, authorizedRoots);
      if (!insideBoundary) {
        return {
          allowed: false,
          isSymlink: true,
          realTarget,
          reason: 'SYMLINK_OUTSIDE_BOUNDARY',
          absPath
        };
      }

      return {
        allowed: true,
        isSymlink: true,
        realTarget,
        lstat,
        absPath
      };
    }

    if (authorizedRoots.length > 0 && !this.isWithinAuthorizedRoots(absPath, authorizedRoots)) {
      return {
        allowed: false,
        reason: 'OUTSIDE_AUTHORIZED_BOUNDARY',
        absPath
      };
    }

    return {
      allowed: true,
      isSymlink: false,
      lstat,
      absPath,
      canonicalPath: this.resolveRealPathSafe(absPath),
      physicalInodeKey: physicalInodeKey(lstat, absPath),
      hardlinkCount: Number(lstat.nlink || 1)
    };
  }

  /**
   * The same check for an entry of a folder the walk already inspected: the folder is a real
   * path inside the authorized roots, so a child that is not a link is inside them too and its
   * real path is the folder's joined with its name. Saves two realpath calls and a boundary
   * check per file. Links and protected places go through inspectEntry as before.
   */
  inspectChild(parentRealPath, name, authorizedRoots = []) {
    const childPath = parentRealPath.endsWith(path.sep) ? parentRealPath + name : parentRealPath + path.sep + name;
    if (this.isProtectedChildPath(childPath)) {
      return { allowed: false, reason: 'PROTECTED_SYSTEM_PATH', absPath: childPath };
    }
    let lstat;
    try {
      lstat = fs.lstatSync(childPath);
    } catch (err) {
      return {
        allowed: false,
        reason: err.code === 'EACCES' || err.code === 'EPERM' ? 'PERMISSION_DENIED' : 'NOT_FOUND',
        errorCode: err.code || 'UNKNOWN',
        absPath: childPath
      };
    }
    if (lstat.isSymbolicLink()) return this.inspectEntry(childPath, authorizedRoots);
    return {
      allowed: true,
      isSymlink: false,
      lstat,
      absPath: childPath,
      canonicalPath: childPath,
      physicalInodeKey: physicalInodeKey(lstat, childPath),
      hardlinkCount: Number(lstat.nlink || 1)
    };
  }

  /**
   * Verifies that no ancestor component between an authorized root and targetPath is a symlink.
   */
  hasSymlinkedAncestor(targetPath, authorizedRoots = []) {
    const absTarget = path.resolve(targetPath);
    const realTarget = this.resolveRealPathSafe(targetPath);
    let fast;
    if (!isWindowsPath(absTarget) && authorizedRoots.length > this.rootIndexMinRoots) {
      const ix = this.rootIndex(authorizedRoots);
      const i = Math.min(this.firstRootOf(absTarget, ix.norm), this.firstRootOf(realTarget, ix.real));
      fast = i === Infinity ? null : ix.normRoots[i];
    }
    const matchingRoot = fast !== undefined ? fast : authorizedRoots
      .map((r) => path.resolve(r))
      .find((r) => {
        const realRoot = this.memoRealPath(r);
        return (
          absTarget === r ||
          absTarget.startsWith(r + path.sep) ||
          realTarget === realRoot ||
          realTarget.startsWith(realRoot + path.sep)
        );
      });

    if (!matchingRoot) {
      return false;
    }

    const effectiveRoot = this.memoRealPath(matchingRoot);
    const effectiveTarget = absTarget.startsWith(effectiveRoot + path.sep) ? absTarget : realTarget;
    const rel = path.relative(effectiveRoot, effectiveTarget);
    if (!rel || rel.startsWith('..')) {
      return false;
    }

    const parts = rel.split(path.sep);
    let current = effectiveRoot;
    for (let i = 0; i < parts.length - 1; i++) {
      current = path.join(current, parts[i]);
      if (this.memoIsLinkOrMissing(current)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Computes the SHA-256 hash of a regular file using bounded-memory chunked reads.
   * There is no size cutoff: every quarantined payload (including multi-GB model weights)
   * gets an integrity digest. Returns null only when the path is not a regular file.
   */
  computeFileSha256(filePath) {
    const st = fs.lstatSync(filePath);
    if (!st.isFile()) {
      return null;
    }
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    const fd = fs.openSync(filePath, 'r');
    try {
      let bytesRead;
      while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        hash.update(buffer.subarray(0, bytesRead));
      }
    } finally {
      fs.closeSync(fd);
    }
    return hash.digest('hex');
  }

  /**
   * lstat-based existence check: true for dangling symlinks too (fs.existsSync follows links
   * and would report them as absent, letting a rename silently replace them).
   */
  entryExists(targetPath) {
    try {
      fs.lstatSync(targetPath);
      return true;
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        return false;
      }
      throw err;
    }
  }

  /**
   * Moves a regular file without ever overwriting an existing destination and without losing
   * the source: same-volume moves are an atomic rename; cross-volume moves (EXDEV) copy with
   * COPYFILE_EXCL, verify the copy's SHA-256 against the source digest, and only then unlink
   * the source. A failed or mismatching copy is removed and the source is left untouched.
   */
  moveFileNoClobber(sourcePath, destinationPath, expectedSha256 = null) {
    if (this.entryExists(destinationPath)) {
      const err = new Error(`MOVE_DESTINATION_EXISTS: '${destinationPath}' already exists.`);
      err.code = 'EEXIST';
      throw err;
    }
    try {
      fs.renameSync(sourcePath, destinationPath);
      return { method: 'RENAME' };
    } catch (err) {
      if (err.code !== 'EXDEV') {
        throw err;
      }
    }

    const sourceStat = fs.lstatSync(sourcePath);
    const sourceSha = expectedSha256 || this.computeFileSha256(sourcePath);
    fs.copyFileSync(sourcePath, destinationPath, fs.constants.COPYFILE_EXCL);
    let copySha = null;
    try {
      copySha = this.computeFileSha256(destinationPath);
    } catch {
      copySha = null;
    }
    if (!sourceSha || copySha !== sourceSha) {
      fs.rmSync(destinationPath, { force: true });
      const err = new Error(
        'MOVE_COPY_VERIFICATION_FAILED: Cross-volume copy did not match the source SHA-256; source left in place.'
      );
      err.code = 'ECOPYVERIFY';
      throw err;
    }
    try {
      fs.utimesSync(destinationPath, sourceStat.atime, sourceStat.mtime);
      fs.chmodSync(destinationPath, sourceStat.mode & 0o7777);
    } catch {
      // Metadata preservation is best-effort on non-POSIX mounts
    }
    fs.unlinkSync(sourcePath);
    return { method: 'COPY_VERIFY_UNLINK' };
  }

  /**
   * Returns the nearest ancestor directory (inclusive) that contains a `.git` entry
   * (directory, or gitfile for worktrees/submodules), or null. Uses lstat only.
   */
  findGitRepositoryRoot(startDir, cache = null) {
    // A cache key is a resolved path, so a folder found as it is needs no resolving
    if (cache && cache.has(startDir)) return cache.get(startDir);
    const visited = [];
    let current = path.resolve(startDir);
    let found = null;
    for (;;) {
      if (cache && cache.has(current)) {
        found = cache.get(current);
        break;
      }
      visited.push(current);
      try {
        // Nothing here comes back as undefined instead of an error, which costs far less
        if (fs.lstatSync(path.join(current, '.git'), { throwIfNoEntry: false })) {
          found = current;
          break;
        }
      } catch {
        // Not readable here; keep walking up
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
    if (cache) {
      for (const dir of visited) {
        cache.set(dir, found);
      }
    }
    return found;
  }

  /** True when this home folder is laid out the Windows way (AppData instead of Library). */
  get isWindowsLayout() {
    return this.platform === 'win32';
  }

  /** Per-user application data folders on Windows: Roaming, Local and LocalLow. */
  getWindowsAppDataDirs() {
    const appData = path.join(this.homeDir, 'AppData');
    return {
      roaming: path.join(appData, 'Roaming'),
      local: path.join(appData, 'Local'),
      localLow: path.join(appData, 'LocalLow')
    };
  }

  /** Standard per-user data locations for an application, by its name, on Windows. */
  getStandardWindowsLocations({ appName }) {
    if (!appName) {
      return [];
    }
    const dirs = this.getWindowsAppDataDirs();
    return [
      { role: 'APP_SUPPORT', path: path.join(dirs.roaming, appName) },
      { role: 'LOCAL_APP_DATA', path: path.join(dirs.local, appName) },
      { role: 'LOCAL_APP_DATA', path: path.join(dirs.localLow, appName) }
    ];
  }

  /**
   * Standard macOS Library and dotfile roots for an application identity.
   */
  getStandardMacOSLocations({ bundleId, appName }) {
    const locations = [];
    const libraryDir = path.join(this.homeDir, 'Library');
    if (appName) {
      locations.push(
        { role: 'APP_SUPPORT', path: path.join(libraryDir, 'Application Support', appName) },
        { role: 'LOGS', path: path.join(libraryDir, 'Logs', appName) },
        { role: 'CACHES', path: path.join(libraryDir, 'Caches', appName) }
      );
    }
    if (bundleId) {
      locations.push(
        { role: 'APP_SUPPORT', path: path.join(libraryDir, 'Application Support', bundleId) },
        { role: 'CACHES', path: path.join(libraryDir, 'Caches', bundleId) },
        { role: 'LOGS', path: path.join(libraryDir, 'Logs', bundleId) },
        {
          role: 'SAVED_STATE',
          path: path.join(libraryDir, 'Saved Application State', `${bundleId}.savedState`)
        },
        { role: 'WEBKIT_DATA', path: path.join(libraryDir, 'WebKit', bundleId) }
      );
    }
    return locations;
  }

  /**
   * Reveals a file in Finder on macOS (or returns dry-run action info on non-macOS).
   */
  async revealInFinder(targetPath, { simulate = false } = {}) {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: 'FILE_NOT_FOUND', path: resolved };
    }
    // A folder is opened to show what is in it; a file is selected in its folder
    let isFolder = false;
    try {
      const st = fs.lstatSync(resolved);
      isFolder = st.isDirectory() && !st.isSymbolicLink();
    } catch {
      isFolder = false;
    }
    if (this.platform === 'darwin' && process.platform === 'darwin' && !simulate) {
      return new Promise((resolve) => {
        execFile('/usr/bin/open', isFolder ? [resolved] : ['-R', resolved], (err) => {
          if (err) {
            resolve({ ok: false, error: err.message, path: resolved });
          } else {
            resolve({ ok: true, action: 'OPEN_REVEAL_MACOS', path: resolved });
          }
        });
      });
    }
    if (this.platform === 'win32' && process.platform === 'win32' && !simulate) {
      return new Promise((resolve) => {
        // File Explorer selects the file; it reports a non-zero exit code even when it worked
        execFile('explorer.exe', [isFolder ? resolved : `/select,${resolved}`], () => {
          resolve({ ok: true, action: 'EXPLORER_SELECT_WINDOWS', path: resolved });
        });
      });
    }
    return {
      ok: true,
      action: 'REVEAL_SIMULATED_NON_MACOS',
      commandPreview: `open ${isFolder ? '' : '-R '}${JSON.stringify(resolved)}`,
      path: resolved
    };
  }
}
