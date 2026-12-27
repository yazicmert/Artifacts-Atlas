import fs from 'node:fs';

/** A folder that has not answered after this long is skipped (a disk or sync app that hangs). */
export const LIST_TIMEOUT_MS = 20000;
/** After this long the window says the scan is waiting for a folder. */
const LIST_SLOW_MS = 1500;

export async function listDirectory(dirPath) {
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  // Listed, so the disk answers; its files can be looked at only with this permission too
  fs.accessSync(dirPath, fs.constants.R_OK | fs.constants.X_OK);
  return entries;
}

/**
 * Lists folders without blocking the app: progress and Cancel answer while a slow disk is read,
 * and a disk that hangs is left before it holds every thread Node reads files with.
 */
export class FolderReader {
  /** @param {{listImpl: Function, timeoutMs: number, signal: AbortSignal|null, onSlow: Function, onTimeout: Function}} options */
  constructor(options) {
    Object.assign(this, options);
    /** The folder has not answered yet: the scan waits, it is not stuck. */
    this.isWaiting = false;
    /** Listings given up on that have still not come back; each holds a thread. */
    this.stuck = 0;
    this.hungInThisRoot = false;
  }

  startRoot() {
    this.hungInThisRoot = false;
  }

  /** A disk that hangs has taken most of the threads. */
  get mustSkipRest() {
    return this.stuck >= 3;
  }

  get mustSkipRoot() {
    return this.mustSkipRest || (this.hungInThisRoot && this.stuck >= 2);
  }

  /** What a folder holds; null when cancelled or when it does not answer in time. */
  async list(dirPath) {
    if (this.signal?.aborted) return null;
    const listing = this.listImpl(dirPath);
    const { promise: gaveUp, resolve } = Promise.withResolvers();
    const giveUp = () => resolve(null);
    const slow = setTimeout(() => this.sayWaiting(), Math.min(LIST_SLOW_MS, this.timeoutMs));
    const limit = setTimeout(() => {
      this.leave(dirPath, listing);
      giveUp();
    }, this.timeoutMs);
    this.signal?.addEventListener('abort', giveUp, { once: true });
    try {
      return await Promise.race([listing, gaveUp]);
    } finally {
      clearTimeout(slow);
      clearTimeout(limit);
      this.signal?.removeEventListener('abort', giveUp);
      this.isWaiting = false;
    }
  }

  sayWaiting() {
    this.isWaiting = true;
    this.onSlow();
  }

  leave(dirPath, listing) {
    this.hungInThisRoot = true;
    this.stuck += 1;
    const back = () => (this.stuck -= 1);
    listing.then(back, back);
    this.onTimeout(dirPath);
  }
}
