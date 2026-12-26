/**
 * The adapter of every application without one of its own. Its sessions come from records that
 * are recognised, never verified (AGENTS.md rule 3).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ProvenanceConfidence } from '../models/entities.js';
import { definitionsForApplication, loadAppDefinitions } from './app-definitions.js';
import { RecognisedFiles } from './recognised-files.js';
import { RecordAdapter, RecordCollector, fullPathOf, isRealDirectory } from './record-adapter.js';
import { readRecordFile } from './record-formats.js';
import { RECORD_READERS } from './record-readers.js';
import { patchTargets } from './rollout-structure.js';
import { failedCallIds } from './transcript-structure.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

const MAX_ID = 120;
const isoOf = (ms) => new Date(Math.round(ms)).toISOString();
const stemOf = (file) => path.basename(file, path.extname(file));

/** A session as the records of one file tell it. */
class FoundSession {
  /** `key` tells it from the others in a file that holds many. */
  constructor(id, key = null) {
    this.id = id && id.slice(0, MAX_ID);
    this.key = key && key.slice(0, MAX_ID);
    this.first = null;
    this.last = null;
    this.calls = [];
    this.failed = new Set();
    /** How many records name each folder. */
    this.folders = new Map();
  }

  add(record, line) {
    for (const id of failedCallIds(record)) this.failed.add(id);
    if (!this.id && record.sessionId) this.id = String(record.sessionId).slice(0, MAX_ID);
    const time = Date.parse(record.timestamp || '') || null;
    if (time !== null) {
      this.first = Math.min(this.first ?? time, time);
      this.last = Math.max(this.last ?? time, time);
    }
    this.countFolder(record.cwd);
    if (record.type !== 'assistant') return;
    for (const block of record.message.content) if (block.type === 'tool_use') this.addCall(block, { cwd: record.cwd, time, line });
  }

  addCall(call, { cwd, time, line }) {
    this.countFolder(call.input.workdir);
    // The call's own time, where the record gives the whole reply that of its request
    if (call.time && this.last !== null) this.last = Math.max(this.last, Date.parse(call.time) || 0);
    this.calls.push({ call, cwd, time: call.time || (time === null ? null : isoOf(time)), line });
  }

  countFolder(dir) {
    if (dir) this.folders.set(dir, (this.folders.get(dir) || 0) + 1);
  }

  /** The folder most of its records name, of those `isWorkFolder` takes. */
  mainFolder(isWorkFolder) {
    return [...this.folders].sort((a, b) => b[1] - a[1]).find(([dir]) => isWorkFolder(dir))?.[0];
  }
}

/** The sessions a record file holds: one, or in a database one for each session ID. */
function sessionsIn(file, source) {
  const { definition } = source;
  // A file that is never opened: its name is its session's ID, its dates the session's
  if (definition?.container === 'opaque') return [new FoundSession(definition.session.id[0] === '$dirName' ? path.basename(path.dirname(file)) : stemOf(file))];
  const holdsMany = Boolean(readerOf(source)?.many);
  const sessions = new Map();
  let line = 0;
  for (const record of readRecordFile(file, source, { withText: false })) {
    line += 1;
    const key = holdsMany ? String(record.sessionId || '') : '';
    if (holdsMany && !key) continue;
    if (!sessions.has(key)) sessions.set(key, new FoundSession(key || null, key || null));
    sessions.get(key).add(record, line);
  }
  return [...sessions.values()];
}

function cannotBeOpened(file) {
  try {
    fs.closeSync(fs.openSync(file, 'r'));
    return false;
  } catch (err) {
    return err.code !== 'ENOENT';
  }
}

/** The scan names it; that it gave no session says nothing about its format. */
function nameUnreadable(all, { file, health }) {
  all.unreadableRecords.push(file);
  if (health) health.files -= 1;
}

/** The reader in code of a definition's format, or undefined. */
const readerOf = ({ definition }) => (definition?.container === 'reader' ? RECORD_READERS[definition.reader] : undefined);

/** What a recognised call did, as operations that are not writes. */
const OPERATIONS = new Map(Object.entries({ Write: 'LIKELY_WRITE', Edit: 'LIKELY_EDIT', MultiEdit: 'LIKELY_EDIT', Read: 'READ', Bash: 'SHELL', PowerShell: 'SHELL' }));

/** What one recognised call names, one entry a file. */
function targetsOf({ name, input }) {
  if (name === 'apply_patch') {
    const named = patchTargets(input.input).map((t) => ({ file: t.target, operation: t.operationType === 'WRITE' ? 'LIKELY_WRITE' : 'LIKELY_EDIT' }));
    return named.length ? named : [{ file: null, operation: 'LIKELY_EDIT' }];
  }
  const files = Array.isArray(input.file_paths) ? input.file_paths : [input.file_path];
  return files.map((file) => ({ file, operation: OPERATIONS.get(name) || 'TOOL_CALL' }));
}

function addCalls(all, session, found, sourcePath) {
  for (const { call, cwd, time, line } of found.calls) {
    for (const { file, operation } of targetsOf(call)) {
      all.call(session, {
        toolName: String(call.name || 'tool').slice(0, 80),
        operationType: operation.startsWith('LIKELY_') && found.failed.has(call.id) ? 'TOOL_CALL' : operation,
        // A path without its folder is read from the folder the record names, never guessed
        target: fullPathOf(file, cwd && path.isAbsolute(cwd) ? cwd : null),
        timestamp: time,
        sourceRecordRef: `${sourcePath}#${line}`,
        confidence: ProvenanceConfidence.INFERRED
      });
    }
  }
}

/** A folder work may be done in: absolute, not a root, the home folder or a folder above it. */
function isWorkFolder(dir, homeDir) {
  if (typeof dir !== 'string' || dir.length > 1000 || !path.isAbsolute(dir)) return false;
  const at = path.resolve(dir);
  if (at === path.parse(at).root) return false;
  const toHome = homeDir ? path.relative(at, path.resolve(homeDir)) : '..';
  return toHome !== '' && (toHome.startsWith('..') || path.isAbsolute(toHome));
}

/** Widens a session's dates by a copy's. One without times of its own does not change the dates the record itself gives. */
function addCopy(session, copy, dates) {
  if (copy.first === null && session.recordTimed) return;
  if (dates.from < Date.parse(session.startedAt)) session.startedAt = isoOf(dates.from);
  if (dates.to > Date.parse(session.endedAt)) session.endedAt = isoOf(dates.to);
}

function addFoundSession(all, found, { file, source, recordSource }, st, isDataDir) {
  const id = found.id || stemOf(file);
  const dates = { from: found.first ?? (st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs), to: found.last ?? st.mtimeMs };
  const known = all.sessionsById.get(id);
  // A file named like one already read is a copy of that conversation (an app that moved its
  // folder keeps both, or imported its older files into a database and left them): one session,
  // whose dates span both; an opaque copy is linked by the ID in its name
  const canBeCopy = source.definition?.container === 'opaque' || readerOf(source);
  if (known && canBeCopy && known.recordSource.definitionId === recordSource.definitionId) {
    addCopy(known, found, dates);
    return;
  }
  const sourcePath = all.real(file);
  // Two files that give the same ID are two sessions
  const ownId = known ? `${id}:${path.basename(file)}` : id;
  const session = all.addSession(ownId, { title: `Session ${ownId.slice(0, 8)}`, startedAt: isoOf(dates.from), endedAt: isoOf(dates.to), sourcePath });
  // Recognised, not verified: the window and the provenance engine say so. A session of a file
  // that holds many is read again by its key
  session.recordSource = found.key ? { ...recordSource, sessionKey: found.key } : recordSource;
  session.recordUnverified = true;
  if (found.first !== null) session.recordTimed = true;
  // Shown as its project in Wrapped only. Never a project folder of the scan, so it widens nothing
  const folder = found.mainFolder((dir) => isWorkFolder(dir, all.platformServices.homeDir) && !isDataDir(dir));
  if (folder) session.recordFolder = path.resolve(folder);
  addCalls(all, session, found, sourcePath);
}

export class GenericMacOSAppAdapter extends RecordAdapter {
  constructor() {
    super({ id: 'generic-macos-app', displayName: 'Generic macOS Application', isSpecializedAIAdapter: false });
  }

  matches() {
    return true;
  }

  getCandidateDataDirectories({ name, bundleId, platformServices }) {
    if (platformServices.isWindowsLayout) return platformServices.getStandardWindowsLocations({ appName: name });
    return platformServices.getStandardMacOSLocations({ bundleId, appName: name });
  }

  /**
   * `definitions`: the shipped ones and the user's own (a scan passes both). `shapes`:
   * false for an application with an adapter of its own, which reads its records itself.
   */
  *parseProvenanceSteps({ application, authorizedRoots = [], platformServices, definitions = null, shapes = true }) {
    const all = new RecordCollector({ application, platformServices, adapterId: this.id });
    const dataDirs = (application?.knownDataDirectories || [])
      .map((d) => d.path)
      .filter((p) => p && platformServices.isWithinAuthorizedRoots(p, authorizedRoots) && isRealDirectory(p));
    const files = new RecognisedFiles({ dataDirs, platformServices });
    if (dataDirs.length) {
      for (const def of definitionsForApplication(application, definitions || loadAppDefinitions().definitions)) files.addDefinition(def);
      if (shapes) files.addByShape();
    }
    for (const record of files.found) {
      const st = lstatOrNull(record.file);
      const sessions = st?.isFile() ? sessionsIn(record.file, record.source) : [];
      if (!sessions.length) {
        if (cannotBeOpened(record.file)) nameUnreadable(all, record);
        continue;
      }
      if (record.health) record.health.sessions += sessions.length;
      for (const found of sessions) addFoundSession(all, found, record, st, (dir) => files.isInDataDirs(dir));
      all.recordsDone += 1;
      all.recordBytes += st.size;
      yield all.progress();
    }
    return { ...all.result(), definitionHealth: files.health };
  }
}
