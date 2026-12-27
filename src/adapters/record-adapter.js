/**
 * What the adapters share: finding an app's record files, and making models (sessions, their
 * project folders, their tool calls) of what the records say.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ProvenanceConfidence, createOperationModel, createSessionModel, createWorkspaceModel } from '../models/entities.js';
import { pathOfAddress } from '../platform/file-address.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

/** A path a record names, in full; null when it is not known which file is meant. */
export function fullPathOf(named, folder = null) {
  const p = typeof named === 'string' ? pathOfAddress(named.trim()) : '';
  if (!p) return null;
  if (path.isAbsolute(p)) return path.resolve(p);
  // Never one of the folder Atlas runs in
  return folder ? path.resolve(folder, p) : null;
}

export function isRealDirectory(p) {
  return Boolean(lstatOrNull(p)?.isDirectory());
}

/** What a folder holds; nothing when it is not there or may not be read. */
export function entriesOf(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Regular files below a folder whose name passes, by their path, without following links. */
export function filesBelow(root, { maxDepth, accept = (name) => name.endsWith('.jsonl'), skip = null, limit = Infinity }) {
  const files = [];
  const folders = [{ dir: root, depth: 0 }];
  while (folders.length && files.length < limit) {
    const { dir, depth } = folders.pop();
    // By name, so a limit always leaves the same files
    for (const entry of entriesOf(dir).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, entry.name);
      // A link is neither: withFileTypes does not follow it
      if (entry.isDirectory() && depth < maxDepth && !skip?.has(entry.name)) folders.push({ dir: full, depth: depth + 1 });
      if (entry.isFile() && accept(entry.name) && files.length < limit) files.push(full);
    }
  }
  return files.sort();
}

/** An app's own record folders, and the same ones inside each folder the scan may read. */
export function withFoldersIn(own, authorizedRoots, ...places) {
  return [...new Set([...own, ...authorizedRoots.flatMap((root) => places.map((place) => path.join(root, ...place)))])];
}

/** `parseProvenanceSteps` of an adapter reads one record at a time and yields its progress. */
export class RecordAdapter {
  /** `names` and `bundles`: an app is this adapter's when its name or its bundle ID has one of them in it. */
  constructor({ id, displayName, isSpecializedAIAdapter = true, names = [], bundles = names }) {
    Object.assign(this, { id, displayName, isSpecializedAIAdapter, names, bundles });
  }

  matches({ name = '', bundleId = '' }) {
    const has = (text, parts) => parts.some((part) => String(text).toLowerCase().includes(part));
    return has(bundleId, this.bundles) || has(name, this.names);
  }

  parseProvenanceRecords(args) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  /**
   * The same, a transcript at a time with a pause between them, so a scan of gigabytes of
   * session records shows its progress and can be cancelled. onProgress gets
   * { recordsDone, recordBytes }.
   */
  async parseProvenanceRecordsAsync(args, { signal = null, onProgress = () => {} } = {}) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) {
      onProgress(step.value);
      await new Promise((resolve) => setImmediate(resolve));
      if (signal?.aborted) {
        steps.return();
        throw new Error('SCAN_CANCELLED');
      }
      step = steps.next();
    }
    return step.value;
  }
}

/** What is gathered from an app's records, and the models made of it, for one read. */
export class RecordCollector {
  constructor({ application, platformServices, adapterId }) {
    this.application = application;
    this.platformServices = platformServices;
    this.adapterId = adapterId;
    this.workspacesByPath = new Map();
    this.sessionsById = new Map();
    this.operations = [];
    this.malformedRecords = [];
    this.unreadableRecords = [];
    this.recordsDone = 0;
    this.recordBytes = 0;
    this.realMemo = new Map();
    this.usableOutputs = new Map();
    this.sequences = new Map();
  }

  /** realpath once per path, not once per line. */
  real(p) {
    if (!this.realMemo.has(p)) this.realMemo.set(p, this.platformServices.resolveRealPathSafe(p));
    return this.realMemo.get(p);
  }

  /** Counts a record read by `readStructure`; one that cannot be read is named, and null. */
  read(filePath, readStructure) {
    const read = readStructure(filePath, { homeDir: this.platformServices.homeDir });
    if (!read) {
      this.unreadableRecords.push(filePath);
      return null;
    }
    this.recordsDone += 1;
    this.recordBytes += read.bytes;
    this.malformedRecords.push(...read.malformed);
    return read;
  }

  /** What a small JSON file holds; null without one, and one that is damaged is named. */
  readJson(filePath) {
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      this.malformedRecords.push({ sourcePath: filePath, lineNumber: 1, error: err.message });
      return null;
    }
  }

  progress() {
    return { recordsDone: this.recordsDone, recordBytes: this.recordBytes };
  }

  /** The project folder a record names, or null without one. */
  workspace(cwd) {
    if (!cwd) return null;
    if (!this.workspacesByPath.has(cwd)) {
      this.workspacesByPath.set(
        cwd,
        createWorkspaceModel({
          name: path.basename(cwd),
          canonicalPath: cwd,
          applicationIds: [this.application.id],
          hasGitRepository: fs.existsSync(path.join(cwd, '.git'))
        })
      );
    }
    return this.workspacesByPath.get(cwd);
  }

  addSession(externalSessionId, { workspace = null, ...fields }) {
    const session = createSessionModel({ externalSessionId, applicationId: this.application.id, workspaceId: workspace?.id, adapterId: this.adapterId, ...fields });
    this.sessionsById.set(externalSessionId, session);
    return session;
  }

  /** The session of an ID, made from what `fields` gives when it is new, and in `workspace` when it was in none. */
  session(externalSessionId, workspace, fields) {
    const session = this.sessionsById.get(externalSessionId) || this.addSession(externalSessionId, { workspace, ...fields() });
    if (workspace && !session.workspaceId) session.workspaceId = workspace.id;
    return session;
  }

  /** The place of the next call in its session, whichever of its files the call is in. */
  nextSequence(session) {
    const next = (this.sequences.get(session.id) || 0) + 1;
    this.sequences.set(session.id, next);
    return next;
  }

  operation(session, { target, ...fields }) {
    this.operations.push(createOperationModel({ sessionId: session.id, applicationId: this.application.id, workspaceId: session.workspaceId, targetPath: target && this.real(target), ...fields }));
  }

  /** A tool call of a session, VERIFIED when its record names a file. Returns its place in the session. */
  call(session, fields) {
    const sequence = this.nextSequence(session);
    session.operationCount += 1;
    this.operation(session, { sequence, confidence: fields.target ? ProvenanceConfidence.VERIFIED : ProvenanceConfidence.INFERRED, ...fields });
    return sequence;
  }

  /**
   * Paths a command names as its output (derived when the record was read; the command itself is
   * not kept). INFERRED only, and not a write tool call.
   */
  shellOutputs(session, outputs, call) {
    for (const out of outputs) {
      if (!this.isUsableOutput(out.path)) continue;
      this.operation(session, { ...call, operationType: out.tree ? 'SHELL_OUTPUT_DIR' : 'SHELL_OUTPUT', target: out.path, confidence: ProvenanceConfidence.INFERRED });
    }
  }

  /**
   * An output is used only when it is an absolute path that is not the home folder, a folder
   * above it, a root or a protected location (the parser checks the same; this guards the scan's
   * own home folder and protected paths). Commands name the same few paths again and again.
   */
  isUsableOutput(p) {
    if (!this.usableOutputs.has(p)) this.usableOutputs.set(p, path.isAbsolute(p) && !this.holdsHome(path.resolve(p)) && !this.platformServices.isProtectedSystemPath(path.resolve(p)));
    return this.usableOutputs.get(p);
  }

  holdsHome(dir) {
    const home = this.platformServices.homeDir;
    return Boolean(home) && (home === dir || home.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep));
  }

  result() {
    return {
      workspaces: [...this.workspacesByPath.values()],
      sessions: [...this.sessionsById.values()],
      operations: this.operations,
      malformedRecords: this.malformedRecords,
      unreadableRecords: this.unreadableRecords
    };
  }
}

/** Widens a session's dates to hold a recorded time. */
export function widenDates(session, timestamp) {
  if (!timestamp) return;
  if (!session.startedAt || timestamp < session.startedAt) session.startedAt = timestamp;
  if (!session.endedAt || timestamp > session.endedAt) session.endedAt = timestamp;
}
