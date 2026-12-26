import { FolderWalk } from './folder-walk.js';
import { LIST_TIMEOUT_MS, listDirectory } from './folder-reader.js';

/**
 * Lists the files an application left, in the folders the scan was given and nowhere else. Looks
 * at names, sizes and dates only: no file is opened.
 */
export class Scanner {
  constructor({ platformServices, maxFiles = Infinity, listImpl = listDirectory, listTimeoutMs = LIST_TIMEOUT_MS }) {
    this.settings = { platformServices, maxFiles, listImpl, listTimeoutMs };
  }

  /**
   * @param {Object} params
   * @param {string|null} [params.applicationId]
   * @param {string[]} [params.authorizedRoots] the folders (or single files) read
   * @param {string[]} [params.projectRoots] those that are project folders
   * @param {string[]} [params.extraFiles] files session records name, read without what is beside them
   * @param {'skip'|'measure'} [params.bulkDirectoryMode] whether dependency and Git folders inside
   *   project folders are left out, or measured as a whole (count and size), never listed
   * @param {Function|null} [params.onPermissionDenied] asked when a folder may not be listed; resolves
   *   to 'retry' (the user allowed it) or 'skip'. Without it the folder is recorded and skipped.
   * @param {Function|null} [params.onProgress]
   * @param {AbortSignal|null} [params.signal]
   * @param {number} [params.artificialDelayMs] a pause before every entry, for the sample
   * @returns {Promise<{scan: Object, rawEntries: Object[]}>}
   */
  scan(params) {
    return new FolderWalk({ ...this.settings, ...params }).run();
  }
}
