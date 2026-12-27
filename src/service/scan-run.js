/**
 * One scan, step by step: which application and folders, its session records, the walk, and what
 * is made of it (origins, labels, map). Nothing of what is shown changes until it is done: a scan
 * that is cancelled or fails leaves everything as it was.
 */
import fs from 'node:fs';
import path from 'node:path';
import { WRITE_OPERATION_TYPES } from '../models/entities.js';
import { normalizeScanScope } from '../platform/permissions.js';
import { isBroadUserFolder } from '../platform/broad-folders.js';
import { readInstalledExtensions } from '../discovery/editor-extensions.js';
import { extensionHomesFor, readingOfExtensionHome } from '../discovery/extension-homes.js';
import { linkPeers } from '../graph/peer-links.js';
import { computePromptCosts } from '../graph/prompt-costs.js';
import { isInside } from '../platform/is-inside.js';
import { fileKeys, isRegularFile, isWalkableProjectFolder, worktreesOf } from './project-files.js';
import { CHANGE_OPERATION_TYPES } from './operation-types.js';
import { ScanRecords } from './scan-records.js';
import { compareAndKeep } from './scan-growth.js';

/** Upper bound on files named by session tool calls that are read inside project folders. */
export const MAX_RECORDED_FILES = 50000;

const DEFAULTS = {
  bundlePath: null,
  additionalWorkspacePaths: [],
  onProgress: null,
  artificialDelayMs: 0,
  scanScope: null,
  // Keys of the editor's AI extensions whose own folders outside it the user added to its scan
  extensionHomes: [],
  // Keys of other coding apps whose session records the user added, to tell apart who wrote what
  // in projects they share (peer-apps.js)
  peerApps: [],
  // The same for a scan of an editor, which the user is asked about apart
  editorPeerApps: [],
  // Only the folders given, without an application: else the one shown (or identified before) is scanned
  folderOnly: false,
  // Asked with the folders that could not be read: resolves to 'retry', 'skip' or 'skip-all'.
  // Only the window passes it; without it unreadable folders are recorded and skipped.
  onPermissionNeeded: null,
  // The scan now shown, made again by itself (monitoring/folder-follow.js): it asks nothing and
  // leaves what is shown untouched until it is done
  refresh: false,
  // A refresh with no window open (monitoring/background-check.js): only its numbers are kept
  background: false
};

/** The options given, with the defaults for those left out. */
function withDefaults(options) {
  const given = Object.entries(options).filter(([, value]) => value !== undefined);
  return { ...DEFAULTS, ...Object.fromEntries(given) };
}

const uniquePaths = (...lists) => Array.from(new Set(lists.flat()));

export class ScanRun {
  constructor(service, options) {
    this.service = service;
    this.options = withDefaults(options);
    this.scope = normalizeScanScope(this.options.scanScope);
    this.definitions = service.appDefinitions().definitions;
    this.skipAllDenied = typeof this.options.onPermissionNeeded !== 'function';
    // One scan at a time: a new one ends the one before
    service.currentScanAbortController?.abort();
    service.currentScanAbortController = new AbortController();
    this.signal = service.currentScanAbortController.signal;
    service.scanRun = this;
  }

  async run() {
    await this.identify();
    this.roots = this.givenRoots();
    await this.readRecords();
    this.chooseProjectFolders();
    await this.walk();
    return this.keep(await this.analyse());
  }

  /* ---------- what the window is told meanwhile ---------- */

  /** What the progress endpoint answers. A scan that was replaced says nothing of the new one. */
  show(progress) {
    if (this.service.scanRun === this) this.service.lastProgress = progress;
  }

  report(progress) {
    this.show(progress);
    this.options.onProgress?.(progress);
  }

  /** Cancelled: stop here and keep what was shown before; a half scan is never analysed. */
  stopIfCancelled() {
    if (this.signal.aborted) throw new Error('SCAN_CANCELLED');
  }

  /**
   * The walk is done and the remaining steps run without touching the disk tree: names the phase
   * and yields, so the progress endpoint can answer between them.
   */
  async enterPhase(phase) {
    this.show({ ...this.service.lastProgress, phase, currentPath: null });
    await new Promise((resolve) => setImmediate(resolve));
    this.stopIfCancelled();
  }

  /** A folder that could not be read waits for the user: allowed and tried again, or skipped. */
  async askPermission(paths) {
    if (this.skipAllDenied || this.signal.aborted) return 'skip';
    // The window shows that the scan is waiting for the user, not stuck
    const before = this.service.lastProgress;
    this.show({ ...before, phase: 'permission', currentPath: paths[0] || null });
    const decision = await this.options.onPermissionNeeded(paths);
    this.show(before);
    if (decision === 'skip-all') this.skipAllDenied = true;
    this.stopIfCancelled();
    return decision === 'retry' ? 'retry' : 'skip';
  }

  /* ---------- the application and its folders ---------- */

  async identify() {
    const { bundlePath, folderOnly } = this.options;
    const { applicationDiscovery, activeState } = this.service;
    let application = folderOnly ? null : activeState.application;
    if (bundlePath) application = applicationDiscovery.identifyApplication(bundlePath);
    while (bundlePath && application?.unreadableContainers?.length && !this.skipAllDenied) {
      if ((await this.askPermission(application.unreadableContainers)) !== 'retry') break;
      application = applicationDiscovery.identifyApplication(bundlePath);
    }
    this.added = application ? this.addedExtensionHomes(application) : [];
    this.application = application && this.withAddedFolders(application);
  }

  /**
   * The folders some of an editor's AI extensions keep their sessions in, when the user added
   * them to this scan: read as a scan of that tool reads them (extension-homes.js).
   */
  addedExtensionHomes(application) {
    const { platformServices, adapterRegistry } = this.service;
    const wanted = this.options.extensionHomes || [];
    return extensionHomesFor(application, platformServices)
      .filter((home) => wanted.includes(home.key))
      .map((home) => ({ home, ...readingOfExtensionHome(home, { application, adapterRegistry, platformServices }) }));
  }

  withAddedFolders(application) {
    const own = application.knownDataDirectories.filter((d) => !d.extensionKey);
    const ownPaths = new Set(own.map((d) => path.resolve(d.path)));
    const added = this.added.flatMap((a) => a.directories).filter((d) => !ownPaths.has(d.path));
    return { ...application, knownDataDirectories: [...own, ...added], extensionHomes: this.added.map((a) => a.home) };
  }

  get dataFolders() {
    return (this.application?.knownDataDirectories || []).map((d) => d.path);
  }

  /** The folders the user picked for this scan that are there. */
  get pickedFolders() {
    return (this.options.additionalWorkspacePaths || []).filter((p) => p && fs.existsSync(p));
  }

  givenRoots() {
    const picked = this.pickedFolders.map((p) => this.service.platformServices.resolveRealPathSafe(p));
    return [...this.dataFolders.filter((p) => fs.existsSync(p)), ...picked];
  }

  /* ---------- session records and the project folders they name ---------- */

  async readRecords() {
    const reading = new ScanRecords(this);
    this.records = await reading.ofApplication(this.application, this.roots, this.added);
    this.stopIfCancelled();
    this.peers = await reading.ofPeers(this.application, this.options);
  }

  /**
   * Project folders named in session transcripts hold the user's own work. By default only
   * the files a session's tool calls name are read there. With the "whole project folders"
   * scan permission they are walked in full; that is the user's choice, made before the scan.
   * A folder the user picks explicitly (additionalWorkspacePaths) is always scanned in full.
   */
  chooseProjectFolders() {
    const { platformServices, applicationDiscovery } = this.service;
    const isWalkable = (folder) => isWalkableProjectFolder(folder, platformServices);
    const byPath = new Map(this.records.workspaces.map((w) => [w.canonicalPath, w]));
    this.leftOut = [];
    for (const folder of this.scope.projectFolders ? this.records.workspaces.map((w) => w.canonicalPath) : []) {
      if (!fs.existsSync(folder)) continue;
      const list = isWalkable(folder) && !isBroadUserFolder(folder, platformServices.homeDir) ? this.roots : this.leftOut;
      list.push(folder);
    }
    for (const folder of this.pickedFolders) {
      const picked = applicationDiscovery.identifyWorkspaceDirectory(folder, this.application ? [this.application.id] : []);
      if (!byPath.has(picked.canonicalPath)) byPath.set(picked.canonicalPath, picked);
    }
    this.workspaces = [...byPath.values()];
    // A session that ran in the home folder (or above it) names no project: files there are
    // the application's, not the user's project. Only real project folders count as projects.
    this.projects = this.workspaces.filter((w) => isWalkable(w.canonicalPath));
  }

  /**
   * The files sessions wrote. Only those are read in project folders; a file a session only read
   * is the user's own and is not part of the application's footprint.
   */
  recordedFiles() {
    const files = new Set();
    const checked = new Set();
    for (const { targetPath, operationType } of this.records.operations) {
      if (files.size >= MAX_RECORDED_FILES) break;
      if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || !WRITE_OPERATION_TYPES.has(operationType)) continue;
      const file = path.resolve(targetPath);
      if (checked.has(file)) continue;
      checked.add(file);
      if (!this.service.platformServices.isProtectedSystemPath(file) && isRegularFile(file)) files.add(file);
    }
    return [...files];
  }

  /* ---------- the walk ---------- */

  async walk() {
    const recorded = this.recordedFiles();
    // Recorded files are authorized one by one, so cleanup can reach them and nothing next to them
    this.authorizedRoots = uniquePaths(this.roots, recorded);
    const { scan, rawEntries } = await this.service.scanner.scan({
      applicationId: this.application?.id ?? null,
      authorizedRoots: uniquePaths(this.roots),
      extraFiles: recorded,
      projectRoots: this.projects.map((w) => w.canonicalPath),
      bulkDirectoryMode: this.scope.dependencyFolders ? 'measure' : 'skip',
      onPermissionDenied: (dirPath) => this.askPermission([dirPath]),
      signal: this.signal,
      artificialDelayMs: this.options.artificialDelayMs,
      onProgress: (progress) => this.report(progress)
    });
    this.rawEntries = rawEntries;
    this.scan = Object.assign(scan, this.whatWasRead());
    this.stopIfCancelled();
  }

  /** What this scan read and was allowed to read, so the result can say what it left out. */
  whatWasRead() {
    const { records } = this;
    return {
      // Session records that are there and could not be read: their sessions are missing from the scan
      unreadableRecords: [...new Set(records.unreadableRecords || [])].filter(isStillThere),
      // Definitions whose files were found but gave no session: the application may have changed
      // how it keeps them (names and counts only)
      definitionHealth: (records.definitionHealth || []).map((h) => ({ ...h, stale: h.files > 0 && h.sessions === 0 })),
      // Sessions recognised from records an app without an adapter keeps (likely, not verified)
      recognisedSessionCount: records.sessions.filter((s) => s.recordSource).length,
      scope: {
        ...this.scope,
        extensionHomes: this.added.map((a) => a.home.key).sort(),
        projectFolderCount: records.workspaces.length,
        projectFoldersLeftOut: this.leftOut
      }
    };
  }

  /* ---------- what is made of it ---------- */

  /** Origins, labels and the map of the files found: the new state of the window. */
  async analyse() {
    const { application, workspaces, records, scan } = this;
    const { sessions, operations } = records;
    await this.enterPhase('analyzing');
    const indexed = this.indexed();
    await this.enterPhase('linking');
    const bulkFolders = scan.bulkFolders || []; // A command's output that covers one gives it its session IDs
    const origins = this.service.provenanceEngine.analyzeProvenance({ artifacts: indexed, application, workspaces, sessions, operations, bulkFolders });
    // Before the labels: a file another app wrote too is a shared one
    const peers = this.linkPeers(origins);
    await this.enterPhase('classifying');
    // An editor's own list of its extensions says which versions it replaced
    const editorExtensions = readInstalledExtensions(this.dataFolders);
    const { artifacts, artifactGroups, recommendations } = this.service.classify(origins.artifacts, application, editorExtensions);
    await this.enterPhase('mapping');
    const state = {
      application,
      workspaces,
      sessions,
      operations,
      scan,
      artifacts,
      artifactGroups,
      provenanceEdges: origins.provenanceEdges,
      evidence: origins.evidence,
      recommendations,
      malformedRecords: records.malformedRecords,
      unknownOriginNodeId: origins.unknownOriginNodeId,
      authorizedRoots: this.authorizedRoots,
      editorExtensions,
      peers,
      isDemoEnvironment: this.service.activeState.isDemoEnvironment
    };
    state.graph = this.service.graphOf(state);
    // What each session left behind (numbers only)
    state.promptCosts = computePromptCosts(state);
    return state;
  }

  indexed() {
    const { indexer, platformServices } = this.service;
    const artifacts = indexer.indexEntries({ rawEntries: this.rawEntries, scanId: this.scan.id, applicationId: this.application?.id ?? null, workspaces: this.projects });
    // A file in a folder added for an extension belongs to that extension
    const added = this.added.flatMap(({ home, directories }) => directories.map((d) => ({ key: home.key, dir: platformServices.resolveRealPathSafe(d.path) })));
    for (const file of added.length ? artifacts : []) {
      const at = added.find(({ dir }) => isInside(file.canonicalPath, dir));
      if (at) file.extensionKey = at.key;
    }
    return artifacts;
  }

  linkPeers({ artifacts, provenanceEdges }) {
    const { platformServices } = this.service;
    const { sessions, operations } = this.records;
    const { read, failed } = this.peers;
    const keyOf = fileKeys(platformServices, worktreesOf({ workspaces: this.workspaces, sessions, peers: read, scan: this.scan }, platformServices));
    const written = operations.filter((op) => op.targetPath && CHANGE_OPERATION_TYPES.has(op.operationType));
    const peers = linkPeers({
      keyOf,
      peers: read,
      artifacts,
      projects: this.projects,
      scan: this.scan,
      appDataRoots: this.dataFolders,
      platformServices,
      provenanceEdges,
      workFolders: uniquePaths(sessions.map((s) => s.recordFolder).filter(Boolean)),
      ownWrites: new Set(written.map((op) => keyOf(op.targetPath)))
    });
    this.scan.peerApps = { read: peers.map((p) => p.key), failed };
    return peers;
  }

  keep(state) {
    const { service } = this;
    const { refresh, background } = this.options;
    const shown = service.activeState;
    if (this.application && !background) service.sqliteStore.saveApplication(this.application);
    service.scanDefinitions = this.definitions;
    state.growth = compareAndKeep(service.sqliteStore, state, { refresh, background, shown });
    service.activeState = state;
    return state;
  }
}

/** Whether a record is still there; one in a folder that cannot be entered is. */
function isStillThere(file) {
  try {
    return Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
  } catch {
    return true;
  }
}
