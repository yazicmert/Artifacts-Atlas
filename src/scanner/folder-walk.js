import fs from 'node:fs';
import path from 'node:path';
import { ScanStatus, createScanModel } from '../models/entities.js';
import { isInside } from '../platform/is-inside.js';
import { isNotDownloaded } from '../platform/platform-services.js';
import { FileTally } from './file-tally.js';
import { FolderReader } from './folder-reader.js';

/**
 * Dependency and version-control folders. Inside project folders they are not listed file by
 * file: they can hold hundreds of thousands of files no cleanup should touch one at a time.
 */
export const PROJECT_BULK_DIRECTORIES = new Set([
  'node_modules',
  'bower_components',
  '.pnpm-store',
  '.git',
  '.hg',
  '.svn',
  '.venv',
  'venv',
  'Pods',
  '.gradle'
]);

/** The window hears of a new folder at most this often. */
const PROGRESS_EVERY_MS = 40;
// After this many files the app gets a turn, so progress and Cancel answer
const LISTED_PER_TURN = 25;
const RECORDED_PER_TURN = 200;
const MEASURED_PER_TURN = 2000;

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isDenied = (err) => err.code === 'EACCES' || err.code === 'EPERM';

/** One walk through the folders of a scan. Links are recorded, never followed. */
export class FolderWalk {
  constructor({ platformServices, maxFiles, listImpl, listTimeoutMs, applicationId = null, authorizedRoots = [], projectRoots = [], extraFiles = [], bulkDirectoryMode = 'skip', onPermissionDenied = null, onProgress = null, signal = null, artificialDelayMs = 0 }) {
    this.platformServices = platformServices;
    this.roots = this.realPaths(authorizedRoots);
    this.ownRoots = new Set(this.roots);
    this.projectRoots = this.realPaths(projectRoots).sort((a, b) => b.length - a.length);
    this.extraFiles = extraFiles;
    this.measuresBulk = bulkDirectoryMode === 'measure';
    this.onPermissionDenied = onPermissionDenied;
    this.onProgress = onProgress;
    this.signal = signal;
    this.delayMs = artificialDelayMs;
    this.record = {
      ...createScanModel({ status: ScanStatus.RUNNING, applicationId, authorizedRoots: this.roots }),
      // Files and folders a sync app keeps online: never read, since that would download them.
      // Such a file is listed and takes no space here; such a folder is not even listed.
      onlineOnly: { fileCount: 0, bytes: 0, folderCount: 0, firstFolder: null },
      // Folders that did not answer in time, and what was skipped because of them
      slowFolders: []
    };
    this.files = new FileTally(this.record, { maxFiles });
    this.reader = new FolderReader({
      listImpl,
      timeoutMs: listTimeoutMs,
      signal,
      onSlow: () => this.tellProgress(),
      onTimeout: (dir) => this.record.slowFolders.push(dir)
    });
    this.visited = new Set();
    this.denied = new Set();
    this.currentPath = null;
    this.toldAt = 0;
    this.sinceTurn = 0;
  }

  realPaths(paths) {
    return [...new Set(paths.filter(Boolean).map((p) => this.platformServices.resolveRealPathSafe(p)))];
  }

  async run() {
    // The files whose origin is recorded come first: a scan that reaches the file limit must not lose them
    await this.readRecordedFiles();
    for (const root of this.roots) {
      if (this.isCancelled()) break;
      await this.readRoot(root);
    }
    if (!this.isCancelled()) this.record.status = ScanStatus.COMPLETED;
    this.files.finish();
    this.record.completedAt = new Date().toISOString();
    this.currentPath = null;
    this.tellProgress();
    return { scan: this.record, rawEntries: this.files.entries };
  }

  isCancelled() {
    if (this.signal?.aborted) this.record.status = ScanStatus.CANCELLED;
    return Boolean(this.signal?.aborted);
  }

  tellProgress() {
    const { id, status, scannedLocations, permissionLimitations, skippedSymlinks } = this.record;
    const { discoveredArtifactCount, totalLogicalBytes, totalPhysicalBytes, deduplicatedHardlinkCount, measuredFileCount, measuredPhysicalBytes, truncated } = this.record;
    this.onProgress?.({
      scanId: id,
      status,
      currentPath: this.currentPath,
      waiting: this.reader.isWaiting,
      scannedLocationsCount: scannedLocations.length,
      permissionLimitationsCount: permissionLimitations.length,
      skippedSymlinksCount: skippedSymlinks.length,
      discoveredArtifactCount,
      totalLogicalBytes,
      totalPhysicalBytes,
      deduplicatedHardlinkCount,
      measuredFileCount,
      measuredPhysicalBytes,
      truncated
    });
  }

  /** Gives the app a turn after every so many files. */
  async breathe(every) {
    this.sinceTurn += 1;
    if (this.sinceTurn < every) return;
    this.sinceTurn = 0;
    this.tellProgress();
    await nextTurn();
  }

  /** Single files session records name, each checked against itself as its root so nothing beside it is reachable. */
  async readRecordedFiles() {
    for (const filePath of this.extraFiles) {
      if (this.isCancelled()) return;
      if (this.files.isFull) return this.files.markTruncated();
      const real = this.platformServices.resolveRealPathSafe(filePath);
      const check = this.platformServices.inspectEntry(real, [real]);
      if (check.reason === 'PERMISSION_DENIED') this.noteDenied(path.dirname(real), 'Permission denied reading a file that a session record names', check.errorCode);
      if (!check.allowed || check.isSymlink || !check.lstat.isFile()) continue;
      this.currentPath = path.dirname(real);
      this.files.add(check);
      await this.breathe(RECORDED_PER_TURN);
    }
  }

  async readRoot(root) {
    this.reader.startRoot();
    if (this.reader.mustSkipRest) return this.record.slowFolders.push(root);
    const check = this.platformServices.inspectEntry(root, this.roots);
    // A root may be a single file (e.g. a preferences .plist attributed to the application)
    if (check.allowed && !check.isSymlink && check.lstat.isFile()) {
      this.currentPath = root;
      return this.files.add(check);
    }
    return this.walk(root, check);
  }

  /** Each place once, however often it was tried. */
  noteDenied(at, reason, code) {
    if (this.denied.has(at)) return;
    this.denied.add(at);
    this.record.permissionLimitations.push({ path: at, reason, code: code || 'EACCES' });
  }

  /** Records why an entry is not read: no permission, or a link. What is protected or gone needs no word. */
  noteLeftOut(at, { reason, errorCode, isSymlink, realTarget = null }) {
    if (reason === 'PERMISSION_DENIED') this.noteDenied(at, 'Permission denied reading entry metadata', errorCode);
    else if (isSymlink) this.record.skippedSymlinks.push({ path: at, target: realTarget, reason: reason || 'SYMLINK_NOT_FOLLOWED' });
  }

  /** Reads a folder and all below it. `check` is what the platform said of it. */
  async walk(dirPath, check) {
    if (this.isCancelled() || this.reader.mustSkipRoot) return;
    if (!check.allowed || check.isSymlink) return this.noteLeftOut(dirPath, check);
    const dir = check.canonicalPath;
    if (this.visited.has(dir)) return;
    this.visited.add(dir);
    this.record.scannedLocations.push(dir);
    await this.tellFolder(dir);
    const entries = await this.listAsking(dir);
    for (const entry of entries || []) {
      if (this.delayMs > 0) await pause(this.delayMs);
      if (this.isCancelled()) return;
      await this.readEntry(dir, entry.name);
    }
    this.tellProgress();
  }

  async tellFolder(dir) {
    this.currentPath = dir;
    const now = Date.now();
    if (now - this.toldAt < PROGRESS_EVERY_MS) return;
    this.toldAt = now;
    this.tellProgress();
    await nextTurn();
  }

  /** What a folder holds, after asking the user where it may not be read; null when it stays unread. */
  async listAsking(dir) {
    for (;;) {
      try {
        const entries = await this.reader.list(dir);
        this.isCancelled();
        return entries;
      } catch (err) {
        if (isNotDownloaded(err)) return this.noteOnlineFolder(dir);
        // The scan waits while the user is asked, and lists the folder again if they allowed it
        if (isDenied(err) && this.onPermissionDenied && !this.isCancelled()) {
          this.tellProgress();
          const answer = await this.onPermissionDenied(dir);
          if (answer === 'retry' && !this.isCancelled()) continue;
        }
        this.noteDenied(dir, 'Cannot list directory contents due to permissions', err.code);
        return null;
      }
    }
  }

  /** A folder iCloud keeps online: listing it would download it, so it is left alone. */
  noteOnlineFolder(dir) {
    this.record.onlineOnly.folderCount += 1;
    this.record.onlineOnly.firstFolder ||= dir;
    return null;
  }

  async readEntry(dir, name) {
    // `dir` is a real folder inside the roots, so the fast check holds
    const check = this.platformServices.inspectChild(dir, name, this.roots);
    const entryPath = path.join(dir, name);
    if (!check.allowed || check.isSymlink) return this.noteLeftOut(entryPath, check);
    if (check.lstat.isDirectory()) return this.readFolderEntry(dir, name, check);
    if (!check.lstat.isFile()) return;
    this.files.add(check);
    await this.breathe(LISTED_PER_TURN);
  }

  async readFolderEntry(dir, name, check) {
    const folder = check.canonicalPath;
    const projectRoot = this.projectRoots.find((root) => isInside(dir, root)) || null;
    // An .app bundle inside a project folder is the user's build and is not entered. In the
    // application's own folders a bundle is part of what it keeps (an update it downloaded, a
    // tool it installed), so its files are listed like any others: by lstat only, never run.
    if (projectRoot && name.endsWith('.app')) return;
    if (!projectRoot || !PROJECT_BULK_DIRECTORIES.has(name)) return this.walk(folder, check);
    // One that is a root itself is listed as such
    if (this.ownRoots.has(folder)) return;
    if (this.measuresBulk) await this.measureFolder(folder, projectRoot);
    else this.record.skippedBulkDirectories.push(folder);
  }

  /**
   * Measures a dependency or Git folder as a whole: every file is counted and sized, none is
   * listed, so the folder adds to the total without using the file limit and can never be
   * selected for cleanup.
   */
  async measureFolder(folder, projectRoot) {
    const measured = { path: folder, name: path.basename(folder), projectRoot, fileCount: 0, physicalBytes: 0, unreadableCount: 0 };
    this.currentPath = folder;
    const folders = [folder];
    while (folders.length > 0 && !this.isCancelled()) {
      const dir = folders.pop();
      for (const child of await this.listMeasured(dir, measured)) {
        const childPath = path.join(dir, child.name);
        // What is a root itself is listed as such
        if (this.ownRoots.has(childPath)) continue;
        if (child.isDirectory()) folders.push(childPath);
        else if (child.isFile()) this.measureFile(childPath, measured);
        await this.breathe(MEASURED_PER_TURN);
      }
    }
    this.record.bulkFolders.push(measured);
  }

  async listMeasured(dir, measured) {
    try {
      const children = this.reader.mustSkipRoot ? null : await this.reader.list(dir);
      if (children) return children;
    } catch (err) {
      if (isNotDownloaded(err)) return this.noteOnlineFolder(dir) || [];
    }
    measured.unreadableCount += 1;
    return [];
  }

  measureFile(filePath, measured) {
    try {
      const lstat = fs.lstatSync(filePath, { throwIfNoEntry: false });
      if (lstat?.isFile()) this.files.measure(filePath, lstat, measured);
    } catch {
      measured.unreadableCount += 1; // One file that cannot be read never ends the scan
    }
  }
}
