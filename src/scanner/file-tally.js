import path from 'node:path';
import { isOnlineOnly, physicalInodeKey } from '../platform/platform-services.js';
import { isoFromMs } from './iso-time.js';
import { OverflowFolders } from './overflow-folders.js';

const OWNER_MAY_READ = 0o400;
// A stat's own dates round its millisecond times; these give the same text
const isoOf = (ms) => isoFromMs(Math.round(ms));

/**
 * The files of a scan: those listed one by one and those only measured (dependency and Git
 * folders, files past the limit), in the scan's record. A file is in one of the two, and a
 * hardlinked file's bytes are counted once across both.
 */
export class FileTally {
  constructor(record, { maxFiles }) {
    this.record = record;
    this.maxFiles = maxFiles;
    /** The files listed, for the indexer. */
    this.entries = [];
    this.listedPaths = new Set();
    this.listedInodes = new Set();
    // Only of files with more than one link: another cannot be met twice
    this.measuredInodes = new Set();
    this.overflowFolders = new OverflowFolders(record.authorizedRoots);
  }

  get isFull() {
    return this.entries.length >= this.maxFiles;
  }

  /** Reaching the limit must never look like a complete scan, so the record says so. */
  markTruncated() {
    this.record.truncated = true;
    this.record.maxFilesLimit = this.maxFiles;
  }

  /** Lists a file the platform's check allowed; past the limit it is measured, so the total stays complete. */
  add(check) {
    const { lstat, canonicalPath } = check;
    if (this.listedPaths.has(canonicalPath)) return;
    if ((lstat.mode & OWNER_MAY_READ) === 0) {
      this.record.permissionLimitations.push({ path: canonicalPath, reason: 'File lacks read permissions (mode 000)', code: 'EACCES' });
    } else if (this.isFull) {
      this.markTruncated();
      this.overflowFolders.add(canonicalPath, this.measure(canonicalPath, lstat, this.record.overflow));
    } else {
      this.list(check);
    }
  }

  list({ lstat, canonicalPath, physicalInodeKey: inode, hardlinkCount }) {
    const { record } = this;
    this.listedPaths.add(canonicalPath);
    const sizeOnline = isOnlineOnly(lstat, canonicalPath) ? this.noteOnlineFile(lstat) : 0;
    // Space on this disk: none for an online-only file, whose size online is kept apart
    const sizeBytes = sizeOnline ? 0 : lstat.size;
    const isCounted = this.listedInodes.has(inode) || this.measuredInodes.has(inode);
    this.listedInodes.add(inode);
    if (isCounted) record.deduplicatedHardlinkCount += 1;
    else record.totalPhysicalBytes += sizeBytes;
    record.totalLogicalBytes += lstat.size;
    record.discoveredArtifactCount += 1;
    const name = path.basename(canonicalPath);
    this.entries.push({
      name,
      canonicalPath,
      parentDir: path.dirname(canonicalPath),
      extension: path.extname(name).toLowerCase(),
      sizeBytes,
      onlineOnly: sizeOnline > 0,
      onlineBytes: sizeOnline,
      physicalInodeKey: inode,
      hardlinkCount: Math.max(hardlinkCount, isCounted ? 2 : 1),
      // Its bytes are in the measured total already, through a link in a measured folder
      countedInMeasured: this.measuredInodes.has(inode),
      mode: lstat.mode,
      createdAt: isoOf(Number.isFinite(lstat.birthtimeMs) ? lstat.birthtimeMs : lstat.ctimeMs),
      modifiedAt: isoOf(lstat.mtimeMs),
      // Only used to rule a file out of "unused": not every system keeps it up to date
      accessedAt: Number.isFinite(lstat.atimeMs) ? isoOf(lstat.atimeMs) : null,
      mtimeMs: lstat.mtimeMs
    });
  }

  /** Counts a file without listing it, also in `into`. Returns the bytes added. */
  measure(filePath, lstat, into) {
    // One a session wrote in such a folder is listed already
    if (this.listedPaths.has(filePath)) return 0;
    into.fileCount += 1;
    this.record.measuredFileCount += 1;
    if (isOnlineOnly(lstat, filePath)) {
      this.noteOnlineFile(lstat);
      return 0;
    }
    if (Number(lstat.nlink || 1) > 1) {
      const inode = physicalInodeKey(lstat, filePath);
      if (this.listedInodes.has(inode) || this.measuredInodes.has(inode)) return 0;
      this.measuredInodes.add(inode);
    }
    into.physicalBytes += lstat.size;
    this.record.measuredPhysicalBytes += lstat.size;
    return lstat.size;
  }

  noteOnlineFile({ size }) {
    this.record.onlineOnly.fileCount += 1;
    this.record.onlineOnly.bytes += size;
    return size;
  }

  finish() {
    const folders = this.overflowFolders.largest();
    if (folders.length) this.record.overflow.folders = folders;
  }
}
