/**
 * The session record files of an application without an adapter: those its definitions name, and
 * those recognised by their shape. Only in the application's own data folders.
 */
import fs from 'node:fs';
import path from 'node:path';
import { RECORD_READERS } from './record-readers.js';
import { sniffRecordShape } from './record-formats.js';
import { filesBelow, isRealDirectory } from './record-adapter.js';

const RECORD_FILE = /\.(jsonl|ndjson|json)$/i;
const SHAPE_MAX_DEPTH = 6;
const COMPANIONS_MAX_DEPTH = 8;
const MAX_RECORD_FILES = 3000;
const SKIPPED_FOLDERS = new Set(['node_modules', '.git', 'Cache', 'cache', 'Code Cache', 'GPUCache', 'CachedData', 'blob_storage', 'IndexedDB', 'Service Worker', 'extensions', 'models']);

const recordFilesBelow = (dir, maxDepth, accept) => filesBelow(dir, { maxDepth, accept, skip: SKIPPED_FOLDERS, limit: MAX_RECORD_FILES });
const stemOf = (file) => path.basename(file, path.extname(file));

/** Whether the application already moved an older file to a new one beside it: that one only is read. */
function isReplaced(file, ending) {
  if (!ending) return false;
  const newer = path.join(path.dirname(file), stemOf(file) + ending);
  return newer !== file && Boolean(fs.lstatSync(newer, { throwIfNoEntry: false })?.isFile());
}

const changedAt = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.mtimeMs || 0;

/** The files changed last first. */
function newestFirst(files) {
  const at = new Map(files.map((f) => [f, changedAt(f)]));
  return files.toSorted((a, b) => at.get(b) - at.get(a));
}

export class RecognisedFiles {
  constructor({ dataDirs, platformServices }) {
    this.dataDirs = dataDirs;
    this.platformServices = platformServices;
    /** What was found: each file, how it is read (`source`), what the window says of it, and its row in `health`. */
    this.found = [];
    this.claimed = new Set();
    /**
     * How many files each kind of record matched and how many sessions they gave: a definition
     * whose files are there but give nothing may describe a format the application has since changed.
     */
    this.health = [];
  }

  isInDataDirs(p) {
    return this.platformServices.isWithinAuthorizedRoots(p, this.dataDirs);
  }

  /** The files of `list` that are in the data folders and not taken yet; they are taken now. */
  claim(list) {
    const files = list.filter((file) => !this.claimed.has(file) && this.isInDataDirs(file));
    for (const file of files) this.claimed.add(file);
    return files;
  }

  addDefinition(def) {
    def.records.forEach((spec, record) => {
      const isNamed = (file) => !spec.dirName || spec.dirName.test(path.basename(path.dirname(file)));
      const folders = this.foldersOf(spec);
      const named = folders.flatMap((dir) => recordFilesBelow(dir, spec.maxDepth, (name) => spec.fileName.test(name)));
      const files = this.claim(named.filter(isNamed)).filter((file) => !isReplaced(file, spec.replacedBy));
      // Files beside the records that are no session of their own: not looked at by shape either
      if (spec.companions) this.claim(folders.flatMap((dir) => recordFilesBelow(dir, COMPANIONS_MAX_DEPTH, (name) => spec.companions.test(name))));
      if (files.length) this.addRecords(def, spec, record, files);
    });
  }

  addRecords(def, spec, record, files) {
    const from = { definitionId: def.id, record, user: def.source === 'user', checked: def.checked };
    const health = { ...from, name: def.name, files: files.length, sessions: 0 };
    this.health.push(health);
    // A format whose copies sit in several folders: the copy changed last comes first
    const isNewestFirst = spec.container === 'reader' && RECORD_READERS[spec.reader]?.newestFirst;
    for (const file of isNewestFirst ? newestFirst(files) : files) this.found.push({ file, source: { definition: spec }, recordSource: { kind: 'definition', ...from }, health });
  }

  /** From the home folder, or from each of the application's own data folders (an extension's records inside the editor it runs in). */
  foldersOf(spec) {
    const starts = spec.base === 'appData' ? this.dataDirs : [this.platformServices.homeDir];
    const folders = starts.flatMap((start) => (spec.folders || [spec.folder]).map((folder) => path.join(start, ...folder)));
    return [...new Set(folders)].filter((dir) => this.isInDataDirs(dir) && isRealDirectory(dir));
  }

  /** The other files whose lines look like session records. */
  addByShape() {
    for (const file of this.dataDirs.flatMap((dir) => this.claim(recordFilesBelow(dir, SHAPE_MAX_DEPTH, (name) => RECORD_FILE.test(name))))) {
      const shape = sniffRecordShape(file);
      if (shape) this.found.push({ file, source: shape, recordSource: { kind: 'shape', shape: shape.shape, container: shape.container } });
    }
  }
}
