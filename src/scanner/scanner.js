import fs from 'node:fs';
import path from 'node:path';
import { ScanStatus, createScanModel } from '../models/entities.js';
import { isoFromMs } from './iso-time.js';
import { physicalInodeKey, isOnlineOnly, isNotDownloaded } from '../platform/platform-services.js';

/** Dependency and version-control folders that are skipped inside project folders. */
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

/** A folder that has not answered after this long is skipped (a disk or sync app that hangs). */
export const LIST_TIMEOUT_MS = 20000;
/** After this long the window says the scan is waiting for a folder. */
const LIST_SLOW_MS = 1500;

async function listDirectory(dirPath) {
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  // Listed, so the disk answers; its files can be looked at only with this permission too
  fs.accessSync(dirPath, fs.constants.R_OK | fs.constants.X_OK);
  return entries;
}

export class Scanner {
  constructor({ platformServices, maxFiles = Infinity, listImpl = listDirectory, listTimeoutMs = LIST_TIMEOUT_MS }) {
    this.platformServices = platformServices;
    this.maxFiles = maxFiles;
    this.listImpl = listImpl;
    this.listTimeoutMs = listTimeoutMs;
  }

  /**
   * Executes a permission-aware, cancellable background scan across authorized roots.
   *
   * @param {Object} params
   * @param {string|null} params.applicationId
   * @param {string[]} params.authorizedRoots
   * @param {AbortSignal} [params.signal]
   * @param {Function} [params.onProgress]
   * @param {boolean} [params.followInBoundarySymlinks=false]
   */
  async scan({
    applicationId = null,
    authorizedRoots = [],
    signal = null,
    onProgress = null,
    followInBoundarySymlinks = false,
    artificialDelayMs = 0,
    projectRoots = [],
    extraFiles = [],
    // 'skip': dependency and Git folders inside project folders are left out.
    // 'measure': they are measured as a whole (file count and size), never listed.
    bulkDirectoryMode = 'skip',
    // Asked when a folder cannot be listed for lack of permission: resolves to 'retry' (the
    // user allowed it; list it again) or 'skip'. Without it the folder is recorded and skipped.
    onPermissionDenied = null
  }) {
    // Inside project folders, dependency and version-control folders are not listed file by
    // file: they can hold hundreds of thousands of files that no cleanup should touch one at
    // a time. They are recorded as skipped so the result says what it left out.
    const normalizedProjectRoots = projectRoots
      .filter(Boolean)
      .map((r) => this.platformServices.resolveRealPathSafe(r));
    const isInsideProject = (dirPath) =>
      normalizedProjectRoots.some((root) => dirPath === root || dirPath.startsWith(root + path.sep));
    const normalizedRoots = Array.from(
      new Set(
        authorizedRoots
          .filter(Boolean)
          .map((r) => this.platformServices.resolveRealPathSafe(r))
      )
    );

    const scanRecord = createScanModel({
      status: ScanStatus.RUNNING,
      applicationId,
      authorizedRoots: normalizedRoots
    });
    // Files whose content is online only (a sync app's placeholders): listed, never read, and
    // counted as taking no space here. Their size online is told apart.
    // A folder kept online only is not listed: that alone would download it.
    scanRecord.onlineOnly = { fileCount: 0, bytes: 0, folderCount: 0, firstFolder: null };
    // Folders that did not answer in time, and what was skipped because of them
    scanRecord.slowFolders = [];

    const rawEntries = [];
    const seenInodes = new Map(); // physicalInodeKey -> first canonicalPath
    // Inodes of measured files with more than one link, so a hardlinked file is counted once
    // across listed and measured files. Single-link files cannot be seen twice.
    const measuredInodes = new Set();
    let entriesSinceYield = 0;
    const visitedDirectories = new Set();
    const indexedFilePaths = new Set();
    let currentPath = null;
    let lastProgressAt = 0;
    let waiting = false;
    // Listings given up on that have still not come back. Each holds one of the few threads
    // Node reads files with, so a disk that hangs is left before it takes them all.
    let stuckListings = 0;
    let hungInThisRoot = false;
    const mustSkipRest = () => stuckListings >= 3;
    const mustSkipRoot = () => mustSkipRest() || (hungInThisRoot && stuckListings >= 2);

    const emitProgress = () => {
      if (typeof onProgress === 'function') {
        onProgress({
          scanId: scanRecord.id,
          status: scanRecord.status,
          currentPath,
          // The folder has not answered yet: the scan waits, it is not stuck
          waiting,
          scannedLocationsCount: scanRecord.scannedLocations.length,
          discoveredArtifactCount: scanRecord.discoveredArtifactCount,
          totalLogicalBytes: scanRecord.totalLogicalBytes,
          totalPhysicalBytes: scanRecord.totalPhysicalBytes,
          deduplicatedHardlinkCount: scanRecord.deduplicatedHardlinkCount,
          permissionLimitationsCount: scanRecord.permissionLimitations.length,
          skippedSymlinksCount: scanRecord.skippedSymlinks.length,
          measuredFileCount: scanRecord.measuredFileCount,
          measuredPhysicalBytes: scanRecord.measuredPhysicalBytes,
          truncated: scanRecord.truncated
        });
      }
    };

    // Hitting the file cap must never look like a complete scan: totals and provenance
    // coverage are partial, so the scan record says so explicitly.
    const markTruncated = () => {
      scanRecord.truncated = true;
      scanRecord.maxFilesLimit = this.maxFiles;
    };

    /**
     * Lists a folder without blocking the app: progress and Cancel answer while a slow disk is
     * read. Null when cancelled or when the folder does not answer in time (recorded).
     */
    const listFolder = async (dirPath) => {
      if (signal?.aborted) return null;
      const listing = this.listImpl(dirPath);
      let settled = false;
      listing.then(() => (settled = true), () => (settled = true));
      let slowTimer;
      let limitTimer;
      let onAbort;
      try {
        const outcome = await Promise.race([
          listing,
          new Promise((resolve) => {
            slowTimer = setTimeout(() => {
              waiting = true;
              emitProgress();
            }, Math.min(LIST_SLOW_MS, this.listTimeoutMs));
            limitTimer = setTimeout(() => resolve('timeout'), this.listTimeoutMs);
            onAbort = () => resolve('aborted');
            signal?.addEventListener('abort', onAbort, { once: true });
          })
        ]);
        if (outcome === 'timeout') {
          scanRecord.slowFolders.push(dirPath);
          hungInThisRoot = true;
          if (!settled) {
            stuckListings += 1;
            const back = () => (stuckListings -= 1);
            listing.then(back, back);
          }
          return null;
        }
        return outcome === 'aborted' ? null : outcome;
      } finally {
        clearTimeout(slowTimer);
        clearTimeout(limitTimer);
        signal?.removeEventListener('abort', onAbort);
        waiting = false;
      }
    };

    /** A folder iCloud keeps online: listing it would download it, so it is left alone. */
    const noteOnlineFolder = (dirPath) => {
      scanRecord.onlineOnly.folderCount += 1;
      scanRecord.onlineOnly.firstFolder ||= dirPath;
    };

    /** Counts a file's size without listing it. Returns the bytes added. */
    const measureFile = (lstat, into, filePath) => {
      into.fileCount += 1;
      scanRecord.measuredFileCount += 1;
      if (isOnlineOnly(lstat, filePath)) {
        scanRecord.onlineOnly.fileCount += 1;
        scanRecord.onlineOnly.bytes += lstat.size;
        return 0;
      }
      if (Number(lstat.nlink || 1) > 1) {
        const key = physicalInodeKey(lstat, filePath);
        if (seenInodes.has(key) || measuredInodes.has(key)) {
          return 0;
        }
        measuredInodes.add(key);
      }
      into.physicalBytes += lstat.size;
      scanRecord.measuredPhysicalBytes += lstat.size;
      return lstat.size;
    };

    // Files past the limit, totalled by folder so the map can say where they are. A folder is
    // the walk root plus up to three folders below it; past 5,000 folders, one below the root.
    const overflowFolders = new Map();
    const addOverflowFolder = (filePath, bytes) => {
      const root = normalizedRoots.filter((r) => filePath.startsWith(r + path.sep)).sort((a, b) => b.length - a.length)[0];
      if (!root) return;
      const parts = path.relative(root, path.dirname(filePath)).split(path.sep).filter(Boolean);
      let key = path.join(root, ...parts.slice(0, 3));
      if (!overflowFolders.has(key) && overflowFolders.size >= 5000) key = path.join(root, ...parts.slice(0, 1));
      const entry = overflowFolders.get(key) || { path: key, fileCount: 0, physicalBytes: 0 };
      entry.fileCount += 1;
      entry.physicalBytes += bytes;
      overflowFolders.set(key, entry);
    };

    const yieldNow = async () => {
      emitProgress();
      await new Promise((r) => setImmediate(r));
    };

    /**
     * Measures a dependency or Git folder as a whole: every file is counted and sized, none is
     * listed, so the folder adds to the total without using the file limit and can never be
     * selected for cleanup. Symlinks are not followed.
     */
    const measureFolder = async (folderPath, projectRoot) => {
      const entry = {
        path: folderPath,
        name: path.basename(folderPath),
        projectRoot,
        fileCount: 0,
        physicalBytes: 0,
        unreadableCount: 0
      };
      currentPath = folderPath;
      const stack = [folderPath];
      while (stack.length > 0) {
        if (signal?.aborted) {
          scanRecord.status = ScanStatus.CANCELLED;
          break;
        }
        const dir = stack.pop();
        let children = null;
        if (!mustSkipRoot()) {
          try {
            children = await listFolder(dir);
          } catch (err) {
            if (isNotDownloaded(err)) {
              noteOnlineFolder(dir);
              continue;
            }
          }
        }
        if (!children) {
          entry.unreadableCount += 1;
          continue;
        }
        for (const child of children) {
          if (child.isSymbolicLink()) continue;
          const childPath = path.join(dir, child.name);
          if (child.isDirectory()) {
            stack.push(childPath);
          } else if (child.isFile()) {
            let st = null;
            try {
              st = fs.lstatSync(childPath, { throwIfNoEntry: false });
            } catch {
              entry.unreadableCount += 1; // One file that cannot be read never ends the scan
            }
            if (st && st.isFile()) measureFile(st, entry, childPath);
          }
          if (++entriesSinceYield >= 2000) {
            entriesSinceYield = 0;
            await yieldNow();
          }
        }
      }
      scanRecord.bulkFolders.push(entry);
    };

    const projectRootOf = (dirPath) =>
      normalizedProjectRoots
        .filter((root) => dirPath === root || dirPath.startsWith(root + path.sep))
        .sort((a, b) => b.length - a.length)[0] || null;

    const indexFile = (filePath, fileName, check) => {
      const lstat = check.lstat;
      if (indexedFilePaths.has(check.canonicalPath)) {
        return;
      }
      // Past the file limit a file is still measured, so the total stays complete even
      // though the listing is not
      if (rawEntries.length >= this.maxFiles) {
        markTruncated();
        // A folder is walked once, so a file past the limit is met once; nothing is kept per file
        if ((lstat.mode & 0o400) !== 0) {
          const added = measureFile(lstat, scanRecord.overflow, filePath);
          addOverflowFolder(filePath, added);
        }
        return;
      }
      // Also check read permission on the file if mode lacks owner read bit
      const hasOwnerRead = (lstat.mode & 0o400) !== 0;
      if (!hasOwnerRead) {
        scanRecord.permissionLimitations.push({
          path: filePath,
          reason: 'File lacks read permissions (mode 000)',
          code: 'EACCES'
        });
        return;
      }
      indexedFilePaths.add(check.canonicalPath);

      const onlineOnly = isOnlineOnly(lstat, check.canonicalPath);
      const sizeHere = onlineOnly ? 0 : lstat.size;
      if (onlineOnly) {
        scanRecord.onlineOnly.fileCount += 1;
        scanRecord.onlineOnly.bytes += lstat.size;
      }
      const inodeKey = check.physicalInodeKey;
      const isDuplicatePhysicalInode = seenInodes.has(inodeKey) || measuredInodes.has(inodeKey);
      if (!isDuplicatePhysicalInode) {
        seenInodes.set(inodeKey, check.canonicalPath);
        scanRecord.totalPhysicalBytes += sizeHere;
      } else {
        scanRecord.deduplicatedHardlinkCount += 1;
      }

      scanRecord.totalLogicalBytes += lstat.size;
      scanRecord.discoveredArtifactCount += 1;

      rawEntries.push({
        name: fileName,
        canonicalPath: check.canonicalPath,
        parentDir: path.dirname(check.canonicalPath),
        extension: path.extname(fileName).toLowerCase(),
        isDirectory: false,
        // Space on this disk: none for an online-only file, whose size online is kept apart
        sizeBytes: sizeHere,
        onlineOnly,
        onlineBytes: onlineOnly ? lstat.size : 0,
        physicalInodeKey: inodeKey,
        hardlinkCount: Math.max(check.hardlinkCount, isDuplicatePhysicalInode ? 2 : 1),
        isDuplicatePhysicalInode,
        // A measured folder holds another link to this file, and its bytes are counted there
        countedInMeasured: measuredInodes.has(inodeKey),
        primaryInodePath: seenInodes.get(inodeKey) || check.canonicalPath,
        mode: lstat.mode,
        // A stat's own dates round its millisecond times; these give the same text
        createdAt: isoFromMs(Math.round(Number.isFinite(lstat.birthtimeMs) ? lstat.birthtimeMs : lstat.ctimeMs)),
        modifiedAt: isoFromMs(Math.round(lstat.mtimeMs)),
        // Only used to rule a file out of "unused": not every system keeps it up to date
        accessedAt: Number.isFinite(lstat.atimeMs) ? isoFromMs(Math.round(lstat.atimeMs)) : null,
        mtimeMs: lstat.mtimeMs
      });
    };

    const walkDirectory = async (dirPath, knownCheck = null) => {
      if (signal?.aborted) {
        scanRecord.status = ScanStatus.CANCELLED;
        return;
      }
      if (mustSkipRoot()) return;

      const check = knownCheck || this.platformServices.inspectEntry(dirPath, normalizedRoots);
      if (!check.allowed) {
        if (check.reason === 'PERMISSION_DENIED') {
          scanRecord.permissionLimitations.push({
            path: dirPath,
            reason: 'Permission denied inspecting directory',
            code: check.errorCode || 'EACCES'
          });
        } else if (check.isSymlink) {
          scanRecord.skippedSymlinks.push({
            path: dirPath,
            target: check.realTarget || null,
            reason: check.reason
          });
        }
        return;
      }

      if (check.isSymlink && !followInBoundarySymlinks) {
        scanRecord.skippedSymlinks.push({
          path: dirPath,
          target: check.realTarget || null,
          reason: 'SYMLINK_SKIPPED_BY_POLICY'
        });
        return;
      }

      const dirRealPath = check.canonicalPath || check.realTarget || check.absPath;
      if (visitedDirectories.has(dirRealPath)) {
        return;
      }
      visitedDirectories.add(dirRealPath);
      scanRecord.scannedLocations.push(dirRealPath);

      // Live progress: report the directory being read and yield to the event loop so the
      // progress endpoint and cancellation stay responsive during large scans.
      currentPath = dirRealPath;
      const nowMs = Date.now();
      if (nowMs - lastProgressAt >= 40) {
        lastProgressAt = nowMs;
        emitProgress();
        await new Promise((r) => setImmediate(r));
        if (signal?.aborted) {
          scanRecord.status = ScanStatus.CANCELLED;
          return;
        }
      }

      // Lists the folder, which also tells whether it may be read
      let dirEntries = [];
      for (;;) {
        try {
          dirEntries = await listFolder(dirRealPath);
          if (!dirEntries) {
            if (signal?.aborted) scanRecord.status = ScanStatus.CANCELLED;
            emitProgress();
            return;
          }
          break;
        } catch (err) {
          if (isNotDownloaded(err)) {
            noteOnlineFolder(dirRealPath);
            return;
          }
          // The scan waits while the user is asked, and lists the folder again if they allowed it
          const denied = err.code === 'EACCES' || err.code === 'EPERM';
          if (denied && typeof onPermissionDenied === 'function' && !signal?.aborted) {
            emitProgress();
            const decision = await onPermissionDenied(dirRealPath);
            if (decision === 'retry' && !signal?.aborted) continue;
          }
          scanRecord.permissionLimitations.push({
            path: dirRealPath,
            reason: 'Cannot list directory contents due to permissions',
            code: err.code || 'EACCES'
          });
          emitProgress();
          return;
        }
      }

      for (const dirent of dirEntries) {
        if (signal?.aborted) {
          scanRecord.status = ScanStatus.CANCELLED;
          return;
        }

        if (artificialDelayMs > 0) {
          await new Promise((r) => setTimeout(r, artificialDelayMs));
          if (signal?.aborted) {
            scanRecord.status = ScanStatus.CANCELLED;
            return;
          }
        }

        const childPath = dirRealPath.endsWith(path.sep) ? dirRealPath + dirent.name : dirRealPath + path.sep + dirent.name;
        // dirRealPath is a real folder inside the roots (checked above): the fast check holds
        const childCheck = this.platformServices.inspectChild(dirRealPath, dirent.name, normalizedRoots);

        if (!childCheck.allowed) {
          if (childCheck.reason === 'PERMISSION_DENIED') {
            scanRecord.permissionLimitations.push({
              path: childPath,
              reason: 'Permission denied reading entry metadata',
              code: childCheck.errorCode || 'EACCES'
            });
          } else if (childCheck.isSymlink) {
            scanRecord.skippedSymlinks.push({
              path: childPath,
              target: childCheck.realTarget || null,
              reason: childCheck.reason
            });
          }
          continue;
        }

        if (childCheck.isSymlink) {
          scanRecord.skippedSymlinks.push({
            path: childPath,
            target: childCheck.realTarget || null,
            reason: followInBoundarySymlinks ? 'SYMLINK_IN_BOUNDARY' : 'SYMLINK_NOT_FOLLOWED'
          });
          if (!followInBoundarySymlinks) {
            continue;
          }
        }

        const lstat = childCheck.lstat;
        if (lstat.isDirectory()) {
          // An .app bundle inside a project folder is the user's build and is not entered. In
          // the application's own folders a bundle is part of what it keeps (an update it
          // downloaded, a tool it installed, a build in its temp folder), so its files are
          // listed like any others: by lstat only, never run.
          if (dirent.name.endsWith('.app') && isInsideProject(dirRealPath)) {
            continue;
          }
          if (PROJECT_BULK_DIRECTORIES.has(dirent.name) && isInsideProject(dirRealPath)) {
            if (bulkDirectoryMode === 'measure') {
              await measureFolder(childPath, projectRootOf(dirRealPath));
            } else {
              scanRecord.skippedBulkDirectories.push(childPath);
            }
            continue;
          }
          await walkDirectory(childPath, childCheck.isSymlink ? null : childCheck);
        } else if (lstat.isFile()) {
          indexFile(childPath, dirent.name, childCheck);
          if (++entriesSinceYield >= 25) {
            entriesSinceYield = 0;
            await yieldNow();
          }
        }
      }

      emitProgress();
    };

    // Single files named by session tool calls, each checked against itself as its root so
    // nothing beside it is reachable. They are read before any folder is walked: they are the
    // files whose origin is recorded, so a scan that reaches the file limit must not lose them.
    for (const filePath of extraFiles) {
      if (signal?.aborted) {
        scanRecord.status = ScanStatus.CANCELLED;
        break;
      }
      if (rawEntries.length >= this.maxFiles) {
        markTruncated();
        break;
      }
      const resolved = this.platformServices.resolveRealPathSafe(filePath);
      const check = this.platformServices.inspectEntry(resolved, [resolved]);
      if (check.allowed && !check.isSymlink && check.lstat.isFile()) {
        currentPath = path.dirname(resolved);
        indexFile(resolved, path.basename(resolved), check);
        if (rawEntries.length % 200 === 0) {
          emitProgress();
          await new Promise((r) => setImmediate(r));
        }
      }
    }

    for (const root of normalizedRoots) {
      if (signal?.aborted) {
        scanRecord.status = ScanStatus.CANCELLED;
        break;
      }
      hungInThisRoot = false;
      // A disk that hangs has taken most of the threads files are read with
      if (mustSkipRest()) {
        scanRecord.slowFolders.push(root);
        continue;
      }
      if (!fs.existsSync(root)) {
        continue;
      }
      // A root may be a single file (e.g. a preferences .plist attributed to the application)
      const rootCheck = this.platformServices.inspectEntry(root, normalizedRoots);
      if (rootCheck.allowed && !rootCheck.isSymlink && rootCheck.lstat.isFile()) {
        currentPath = root;
        indexFile(root, path.basename(root), rootCheck);
        continue;
      }
      await walkDirectory(root);
    }

    if (scanRecord.status !== ScanStatus.CANCELLED) {
      scanRecord.status = ScanStatus.COMPLETED;
    }
    if (overflowFolders.size > 0) {
      scanRecord.overflow.folders = Array.from(overflowFolders.values())
        .sort((a, b) => b.physicalBytes - a.physicalBytes)
        .slice(0, 200);
    }
    scanRecord.completedAt = new Date().toISOString();
    currentPath = null;
    emitProgress();

    return {
      scan: scanRecord,
      rawEntries
    };
  }
}
