import fs from 'node:fs';
import path from 'node:path';
import { distinctNames } from './insights/project-names.js';
import { isBroadUserFolder } from './platform/broad-folders.js';
import crypto from 'node:crypto';
import { PlatformServices } from './platform/platform-services.js';
import { AdapterRegistry } from './adapters/adapter-registry.js';
import { ApplicationDiscovery } from './discovery/application-discovery.js';
import { Scanner } from './scanner/scanner.js';
import { ArtifactIndexer } from './indexer/artifact-indexer.js';
import { ProvenanceEngine } from './provenance/provenance-engine.js';
import { ClassificationEngine, holdsSecrets } from './classification/classification-engine.js';
import { GraphEngine } from './graph/graph-engine.js';
import {
  CleanupEngine,
  normalizeQuarantineWaits,
  SCHEDULED_BY_UNUSED_CLEANUP,
  SCHEDULED_BY_SUGGESTED_CLEANUP
} from './cleanup/cleanup-engine.js';
import {
  SUGGESTION_DAY_CHOICES,
  SUGGESTION_DEFAULT_DAYS,
  suggestionCandidates,
  groupSuggestions,
  summarizeSuggestions
} from './graph/cleanup-suggestions.js';

/** How long a safe file must have gone unused to be offered by the unused-files cleanup. */
export const UNUSED_DEFAULT_DAYS = 30;
export const UNUSED_DAY_CHOICES = [30, 90, 180];
import { SQLiteStore } from './persistence/sqlite-store.js';
import { WRITE_OPERATION_TYPES } from './models/entities.js';
import { normalizeScanScope } from './platform/permissions.js';
import { readSessionFirstPrompt, promptExcerpt } from './provenance/session-prompt.js';
import { computePromptCosts } from './graph/prompt-costs.js';
import { summarizeScanForHistory, compareScans } from './graph/scan-history.js';
import { changedSince } from './graph/changed-files.js';
import { folderTrends } from './graph/folder-history.js';
import { belongings } from './graph/belongs-to.js';
import { fileFacts } from './graph/file-facts.js';
import { sessionLabel } from './graph/report.js';
import { buildReviewGroups } from './graph/review-groups.js';
import { buildCleanupHistory, groupLeftOut } from './graph/cleanup-history.js';
import { explainDecision } from './graph/decision-factors.js';
import { buildMenuSummary } from './graph/menu-summary.js';
import { reclaimableNow, spaceOutlook } from './graph/reclaimable-space.js';
import { buildWrapped, fileStatus, filesOver, writeHistory } from './insights/prompt-flow.js';
import { buildPromptNetwork, withoutWorktree } from './insights/prompt-network.js';
import { appWorktrees, outOfWorktrees } from './discovery/app-worktrees.js';
import { UNDO } from './insights/undo-reach.js';
import { resumeCommand, toolOfSession } from './provenance/resume-command.js';
import { previewOfText } from './insights/change-text.js';
import { promptReasoning } from './insights/prompt-reasoning.js';
import { sessionTimeline } from './insights/wrapped-timeline.js';
import { workResults } from './insights/work-results.js';
import { recordlessActivity } from './insights/wrapped-activity.js';
import { promptHistorySessions, recordProjectKey } from './insights/prompt-history.js';
import { cursorGlobalDbFor, isCursorAgentTranscript } from './insights/cursor-records.js';
import { recordsOfSession } from './adapters/record-formats.js';
import { combinedDefinitions, definitionsForApplication, findDefinition } from './adapters/app-definitions.js';
import { findKnownAppProfile } from './discovery/app-footprint.js';
import { readInstalledExtensions } from './discovery/editor-extensions.js';
import { extensionHomesFor, readingOfExtensionHome } from './discovery/extension-homes.js';
import { PEER_APPS, isEditorApplication, peerAppOf, peerAppsFor } from './discovery/peer-apps.js';
import { linkPeers, peerActivity, peerFromRecords, peerWriteHistory } from './graph/peer-links.js';
import { extensionOfSession, extensionsWithSessions } from './graph/editor-extensions.js';
import { readSkillSources, skillHomesOfProfile, skillUseBySource } from './insights/skill-sources.js';

// No limit on the files of one scan: every file is listed. The map and the UI work from
// summaries, and a listed file takes about 2 KB of memory, so a million files fit well within
// the backend's heap (raised by the launchers). A limit can still be set (maxFiles); past it
// files are measured, not listed.
export const DEFAULT_MAX_FILES = Infinity;

/** Upper bound on files named by session tool calls that are read inside project folders. */
export const MAX_RECORDED_FILES = 50000;

/** Tool calls that name one file they looked at or changed, as the scan recorded them. */
const CHANGE_OPERATION_TYPES = new Set([...WRITE_OPERATION_TYPES, 'LIKELY_WRITE', 'LIKELY_EDIT']);
const FILE_OPERATION_TYPES = new Set([...CHANGE_OPERATION_TYPES, 'READ']);

/**
 * The projects of these sessions, the one worked in last first: names and counts. `lastFiles` is
 * when a session with a recorded file (`withFiles`, session IDs) was last at work there, or null.
 */
function projectsByLastSession(sessions, workspaces, withFiles = new Set()) {
  const found = new Map();
  for (const s of sessions) {
    const ws = workspaces.get(s.workspaceId);
    if (!ws) continue;
    const last = Date.parse(s.endedAt || s.startedAt || '') || 0;
    const p = found.get(ws.id) || found.set(ws.id, { id: ws.id, name: ws.name, sessions: 0, last: 0, lastFiles: null }).get(ws.id);
    p.sessions += 1;
    p.last = Math.max(p.last, last);
    if (withFiles.has(s.id)) p.lastFiles = Math.max(p.lastFiles || 0, last);
  }
  return [...found.values()].sort((a, b) => b.last - a.last);
}

const withoutProject = (shown, name) => (name && shown.startsWith(`${name}/`) ? shown.slice(name.length + 1) : shown);

/** Titles the adapters make up from a session ID when the record names none. */
const GENERATED_SESSION_TITLE = /^(Claude Session|Codex Rollout|Cursor Composer|Cursor Agent|Session) \S+$/;

export class ArtifactAtlasService {
  constructor(options = {}) {
    this.setQuarantineWaits(options.quarantineWaits);
    this.platformServices = new PlatformServices({
      homeDir: options.homeDir,
      platform: options.platform,
      env: options.env,
      liveHome: options.liveHome,
      tempBases: options.tempBases,
      wslHomes: options.wslHomes
    });
    this.adapterRegistry = new AdapterRegistry();
    // The user's own definitions of where other apps keep their session records (app-definitions.js)
    this.definitionsDir = options.definitionsDir || null;
    // The definitions the active scan read its records by: Wrapped and the first prompt use the same
    this.scanDefinitions = null;
    this.applicationDiscovery = new ApplicationDiscovery({
      platformServices: this.platformServices,
      adapterRegistry: this.adapterRegistry
    });
    this.scanner = new Scanner({
      platformServices: this.platformServices,
      maxFiles: options.maxFiles || DEFAULT_MAX_FILES
    });
    this.indexer = new ArtifactIndexer();
    this.provenanceEngine = new ProvenanceEngine();
    this.classificationEngine = new ClassificationEngine({ platformServices: this.platformServices });
    this.graphEngine = new GraphEngine();
    this.sqliteStore = new SQLiteStore(options.dbPath || ':memory:');
    this.cleanupEngine = new CleanupEngine({
      platformServices: this.platformServices,
      sqliteStore: this.sqliteStore,
      quarantineRoot: options.quarantineRoot
    });

    this.activeState = {
      application: null,
      workspaces: [],
      sessions: [],
      operations: [],
      scan: null,
      artifacts: [],
      artifactGroups: [],
      provenanceEdges: [],
      evidence: [],
      recommendations: [],
      malformedRecords: [],
      graph: null,
      authorizedRoots: [],
      isDemoEnvironment: Boolean(options.isDemoEnvironment)
    };

    this.currentScanAbortController = null;
    this.lastProgress = null;
    this.scanInProgress = false;
  }

  /**
   * Step 1: Identify a dropped or selected macOS .app bundle without executing it.
   */
  identifyApplication(bundlePath) {
    const app = this.applicationDiscovery.identifyApplication(bundlePath);
    this.activeState.application = app;
    return app;
  }

  /**
   * Step 2: Run full discovery, session provenance analysis, classification,
   * SQLite persistence, and Knowledge Graph + Treemap construction.
   */
  async scanAndAnalyze(params = {}) {
    this.lastProgress = null;
    this.scanInProgress = true;
    const run = (this.scanRun = {});
    // Until it is done the scan changes nothing of what is shown, also not which application it is:
    // cancelled or failed, everything is as it was
    try {
      return await this.runScanAndAnalyze(params);
    } finally {
      // A refresh that gave way to a scan the user started does not end that one
      if (this.scanRun === run) this.scanInProgress = false;
    }
  }

  async runScanAndAnalyze({
    bundlePath = null,
    additionalWorkspacePaths = [],
    onProgress = null,
    artificialDelayMs = 0,
    scanScope = null,
    // Keys of the editor's AI extensions whose own folders outside it the user added to its scan
    extensionHomes = [],
    // Keys of other coding apps whose session records the user added, to tell apart who wrote what
    // in projects they share (peer-apps.js)
    peerApps = [],
    // The same for a scan of an editor, which the user is asked about apart
    editorPeerApps = [],
    // Only the folders given, without an application: else the one shown (or identified before) is scanned
    folderOnly = false,
    // Asked with the folders that could not be read: resolves to 'retry', 'skip' or 'skip-all'.
    // Only the window passes it; without it unreadable folders are recorded and skipped.
    onPermissionNeeded = null,
    // The scan now shown, made again by itself (monitoring/folder-follow.js): it asks nothing and
    // leaves what is shown untouched until it is done
    refresh = false,
    // A refresh with no window open (monitoring/background-check.js): only its numbers are kept
    background = false
  }) {
    const scope = normalizeScanScope(scanScope);
    if (this.currentScanAbortController) {
      this.currentScanAbortController.abort();
    }
    this.currentScanAbortController = new AbortController();
    const signal = this.currentScanAbortController.signal;

    let application = folderOnly ? null : this.activeState.application;
    if (bundlePath) {
      application = this.applicationDiscovery.identifyApplication(bundlePath);
    }
    // A folder that could not be read waits for the user: allowed and tried again, or skipped
    let skipAllDenied = typeof onPermissionNeeded !== 'function';
    const askPermission = async (paths) => {
      if (skipAllDenied || signal.aborted) return 'skip';
      // The window shows that the scan is waiting for the user, not stuck
      const before = this.lastProgress;
      this.lastProgress = { ...(before || {}), phase: 'permission', currentPath: paths[0] || null };
      const decision = await onPermissionNeeded(paths);
      this.lastProgress = before;
      if (decision === 'skip-all') skipAllDenied = true;
      if (signal.aborted) throw new Error('SCAN_CANCELLED');
      return decision === 'retry' ? 'retry' : 'skip';
    };
    while (bundlePath && application && (application.unreadableContainers || []).length > 0 && !skipAllDenied) {
      if ((await askPermission(application.unreadableContainers)) !== 'retry') break;
      application = this.applicationDiscovery.identifyApplication(bundlePath);
    }

    // The folders some of an editor's AI extensions keep their sessions in, when the user added
    // them to this scan: read as a scan of that tool reads them (extension-homes.js)
    const added = application
      ? extensionHomesFor(application, this.platformServices)
          .filter((h) => (extensionHomes || []).includes(h.key))
          .map((home) => ({ home, ...readingOfExtensionHome(home, { application, adapterRegistry: this.adapterRegistry, platformServices: this.platformServices }) }))
      : [];
    if (application) {
      const own = application.knownDataDirectories.filter((d) => !d.extensionKey);
      const ownPaths = new Set(own.map((d) => path.resolve(d.path)));
      application = {
        ...application,
        knownDataDirectories: [...own, ...added.flatMap((a) => a.directories).filter((d) => !ownPaths.has(d.path))],
        extensionHomes: added.map((a) => a.home)
      };
    }

    const candidateRoots = [];
    if (application) {
      for (const dirEntry of application.knownDataDirectories) {
        if (fs.existsSync(dirEntry.path)) {
          candidateRoots.push(dirEntry.path);
        }
      }
    }

    for (const wsPath of additionalWorkspacePaths) {
      if (wsPath && fs.existsSync(wsPath)) {
        candidateRoots.push(this.platformServices.resolveRealPathSafe(wsPath));
      }
    }

    // Parse adapter provenance records first so any workspaces referenced in session transcripts
    // within the user's home/workspace scope are discovered
    const adapter = application
      ? this.adapterRegistry.getAdapterById(application.adapterId)
      : this.adapterRegistry.fallbackAdapter;

    // Session records are read a transcript at a time where the adapter can, so a large
    // history shows its progress and Cancel answers while it is read
    const definitions = this.appDefinitions().definitions;
    // The application's own readers get its own folders only: those added for an AI extension are
    // read below, each by the reader of its tool
    const addedPaths = new Set(added.flatMap((a) => a.directories.map((d) => d.path)));
    const recordArgs = {
      application: added.length ? { ...application, knownDataDirectories: application.knownDataDirectories.filter((d) => !d.extensionKey) } : application,
      authorizedRoots: candidateRoots.filter((r) => !addedPaths.has(path.resolve(r))),
      platformServices: this.platformServices,
      definitions
    };
    this.lastProgress = { phase: 'records', recordsDone: 0, recordBytes: 0 };
    let parsedRecords = { workspaces: [], sessions: [], operations: [], malformedRecords: [] };
    if (application && typeof adapter.parseProvenanceRecordsAsync === 'function') {
      parsedRecords = await adapter.parseProvenanceRecordsAsync(recordArgs, {
        signal,
        onProgress: (p) => {
          this.lastProgress = { phase: 'records', ...p };
          if (typeof onProgress === 'function') onProgress(this.lastProgress);
        }
      });
    } else if (application) {
      parsedRecords = adapter.parseProvenanceRecords(recordArgs);
    }
    if (signal.aborted) throw new Error('SCAN_CANCELLED');
    // An application with an adapter of its own may also hold records a definition describes:
    // an extension's, kept inside the editor it runs in (Cline in Cursor). Those are read as for
    // any application without an adapter: inside its own data folders, recognised, not verified.
    if (application && adapter !== this.adapterRegistry.fallbackAdapter && definitionsForApplication(application, definitions).length) {
      const extra = await this.adapterRegistry.fallbackAdapter.parseProvenanceRecordsAsync({ ...recordArgs, shapes: false }, { signal });
      const known = new Set(parsedRecords.sessions.map((sess) => sess.externalSessionId));
      const kept = extra.sessions.filter((sess) => !known.has(sess.externalSessionId));
      const keptIds = new Set(kept.map((sess) => sess.id));
      parsedRecords = {
        ...parsedRecords,
        sessions: [...parsedRecords.sessions, ...kept],
        operations: [...parsedRecords.operations, ...extra.operations.filter((op) => keptIds.has(op.sessionId))],
        definitionHealth: extra.definitionHealth || []
      };
    }
    for (const { home, adapter: reader, application: readAs, directories } of added) {
      const before = this.lastProgress;
      const more = await reader.parseProvenanceRecordsAsync(
        { application: readAs, authorizedRoots: directories.map((d) => d.path).filter((p) => fs.existsSync(p)), platformServices: this.platformServices, definitions },
        {
          signal,
          onProgress: (p) => {
            this.lastProgress = { phase: 'records', recordsDone: (before?.recordsDone || 0) + (p.recordsDone || 0), recordBytes: (before?.recordBytes || 0) + (p.recordBytes || 0) };
            if (typeof onProgress === 'function') onProgress(this.lastProgress);
          }
        }
      );
      // A session the editor's own folders already gave (one the extension moved) stays one
      const known = new Set(parsedRecords.sessions.map((sess) => sess.externalSessionId));
      const kept = more.sessions.filter((sess) => !known.has(sess.externalSessionId));
      for (const sess of kept) sess.extensionKey = home.key;
      const keptIds = new Set(kept.map((sess) => sess.id));
      const places = new Set(parsedRecords.workspaces.map((ws) => ws.canonicalPath));
      parsedRecords = {
        ...parsedRecords,
        workspaces: [...parsedRecords.workspaces, ...more.workspaces.filter((ws) => !places.has(ws.canonicalPath))],
        sessions: [...parsedRecords.sessions, ...kept],
        operations: [...parsedRecords.operations, ...more.operations.filter((op) => keptIds.has(op.sessionId))],
        malformedRecords: [...parsedRecords.malformedRecords, ...(more.malformedRecords || [])],
        unreadableRecords: [...(parsedRecords.unreadableRecords || []), ...(more.unreadableRecords || [])],
        definitionHealth: [...(parsedRecords.definitionHealth || []), ...(more.definitionHealth || [])]
      };
    }
    if (signal.aborted) throw new Error('SCAN_CANCELLED');

    // Other coding apps' session records the user added: which files they wrote and when, kept
    // apart from this scan's own sessions (peer-links.js). They widen nothing that is listed
    const peers = [];
    const peersFailed = [];
    const addedPeers = (isEditorApplication(application) ? editorPeerApps : peerApps) || [];
    for (const peer of peerAppsFor(application, this.platformServices).filter((p) => addedPeers.includes(p.key))) {
      const before = this.lastProgress;
      try {
        const records = await this.adapterRegistry.getAdapterById(peer.adapterId).parseProvenanceRecordsAsync(
          { application: peer.readAs, authorizedRoots: peer.folders, platformServices: this.platformServices, definitions, shapes: false },
          {
            signal,
            onProgress: (p) => {
              this.lastProgress = { phase: 'records', recordsDone: (before?.recordsDone || 0) + (p.recordsDone || 0), recordBytes: (before?.recordBytes || 0) + (p.recordBytes || 0) };
              if (typeof onProgress === 'function') onProgress(this.lastProgress);
            }
          }
        );
        peers.push(peerFromRecords({ key: peer.key, name: peer.name, records }));
      } catch (err) {
        if (err.message === 'SCAN_CANCELLED') throw err;
        // Records of another app that cannot be read must not cost the user this scan
        peersFailed.push(peer.name);
      }
    }
    if (signal.aborted) throw new Error('SCAN_CANCELLED');

    // Project folders named in session transcripts hold the user's own work. By default only
    // the files a session's tool calls name are read there. With the "whole project folders"
    // scan permission they are walked in full; that is the user's choice, made before the scan.
    // A folder the user picks explicitly (additionalWorkspacePaths) is always scanned in full.
    const workspacesByPath = new Map();
    const projectFoldersLeftOut = [];
    for (const ws of parsedRecords.workspaces) {
      workspacesByPath.set(ws.canonicalPath, ws);
      if (!scope.projectFolders || !fs.existsSync(ws.canonicalPath)) {
        continue;
      }
      if (this.isWalkableProjectFolder(ws.canonicalPath) && !isBroadUserFolder(ws.canonicalPath, this.platformServices.homeDir)) {
        candidateRoots.push(ws.canonicalPath);
      } else {
        projectFoldersLeftOut.push(ws.canonicalPath);
      }
    }
    const recordedFiles = new Set();
    const checkedTargets = new Set();
    for (const op of parsedRecords.operations) {
      const target = op.targetPath;
      // Only files a session wrote are read in project folders; a file it only read is the
      // user's own and is not part of the application's footprint
      if (
        typeof target !== 'string' ||
        !path.isAbsolute(target) ||
        !WRITE_OPERATION_TYPES.has(op.operationType) ||
        recordedFiles.size >= MAX_RECORDED_FILES
      ) {
        continue;
      }
      const resolved = path.resolve(target);
      if (checkedTargets.has(resolved)) continue;
      checkedTargets.add(resolved);
      if (this.platformServices.isProtectedSystemPath(resolved)) {
        continue;
      }
      try {
        if (fs.lstatSync(resolved, { throwIfNoEntry: false })?.isFile()) recordedFiles.add(resolved);
      } catch {
        // In a folder that cannot be read: one such file must not end the scan
      }
    }

    for (const manualWsPath of additionalWorkspacePaths) {
      if (!manualWsPath || !fs.existsSync(manualWsPath)) {
        continue;
      }
      const wsModel = this.applicationDiscovery.identifyWorkspaceTarget
        ? this.applicationDiscovery.identifyWorkspaceTarget(manualWsPath)
        : this.applicationDiscovery.identifyWorkspaceDirectory(
            manualWsPath,
            application ? [application.id] : []
          );
      if (!workspacesByPath.has(wsModel.canonicalPath)) {
        workspacesByPath.set(wsModel.canonicalPath, wsModel);
      }
    }

    const workspaces = Array.from(workspacesByPath.values());
    // A session that ran in the home folder (or above it) names no project: files there are
    // the application's, not the user's project. Only real project folders count as projects.
    const projectWorkspaces = workspaces.filter((ws) => this.isWalkableProjectFolder(ws.canonicalPath));
    // Recorded files are authorized one by one, so cleanup can reach them and nothing next to them
    const authorizedRoots = Array.from(new Set([...candidateRoots, ...recordedFiles]));
    const walkRoots = Array.from(new Set(candidateRoots));

    // Execute cancellable permission-aware scan
    const { scan, rawEntries } = await this.scanner.scan({
      applicationId: application ? application.id : null,
      authorizedRoots: walkRoots,
      extraFiles: Array.from(recordedFiles),
      projectRoots: projectWorkspaces.map((ws) => ws.canonicalPath),
      bulkDirectoryMode: scope.dependencyFolders ? 'measure' : 'skip',
      onPermissionDenied: (dirPath) => askPermission([dirPath]),
      signal,
      artificialDelayMs,
      onProgress: (prog) => {
        this.lastProgress = prog;
        if (typeof onProgress === 'function') {
          onProgress(prog);
        }
      }
    });

    // Definitions whose files were found but gave no session: the application may have changed
    // how it keeps them (names and counts only)
    // Session records that are there and could not be read: their sessions are missing from the scan
    scan.unreadableRecords = [...new Set(parsedRecords.unreadableRecords || [])].filter((p) => fs.lstatSync(p, { throwIfNoEntry: false }));
    scan.definitionHealth = (parsedRecords.definitionHealth || []).map((h) => ({ ...h, stale: h.files > 0 && h.sessions === 0 }));
    // Sessions recognised from records an app without an adapter keeps (likely, not verified)
    scan.recognisedSessionCount = (parsedRecords.sessions || []).filter((s) => s.recordSource).length;
    // What this scan was allowed to read, so the result can say what it left out
    scan.scope = {
      ...scope,
      extensionHomes: added.map((a) => a.home.key).sort(),
      projectFolderCount: parsedRecords.workspaces.length,
      projectFoldersLeftOut
    };

    // The walk is done. The remaining steps run without touching the disk tree; report the
    // phase and yield so the progress endpoint can answer between them.
    const enterPhase = async (phase) => {
      this.lastProgress = { ...(this.lastProgress || {}), phase, currentPath: null };
      await new Promise((resolve) => setImmediate(resolve));
      // Up to the end, so a refresh never replaces what the user has begun to work on
      // Cancelled: stop here and keep what was shown before; a half scan is never analysed
      if (signal.aborted) throw new Error('SCAN_CANCELLED');
    };
    if (signal.aborted) throw new Error('SCAN_CANCELLED');
    await enterPhase('analyzing');

    // Index raw entries into canonical Artifact models
    const indexedArtifacts = this.indexer.indexEntries({
      rawEntries,
      scanId: scan.id,
      applicationId: application ? application.id : null,
      workspaces: projectWorkspaces
    });
    // A file in a folder added for an extension belongs to that extension
    const addedDirs = added.flatMap((a) => a.directories.map((d) => ({ key: a.home.key, dir: this.platformServices.resolveRealPathSafe(d.path) })));
    if (addedDirs.length) {
      for (const art of indexedArtifacts) {
        const at = addedDirs.find(({ dir }) => art.canonicalPath === dir || art.canonicalPath.startsWith(dir + path.sep));
        if (at) art.extensionKey = at.key;
      }
    }

    await enterPhase('linking');
    // Resolve provenance links (VERIFIED, INFERRED, UNKNOWN) & multi-session sharing
    const provenanceResult = this.provenanceEngine.analyzeProvenance({
      artifacts: indexedArtifacts,
      application,
      workspaces,
      sessions: parsedRecords.sessions,
      operations: parsedRecords.operations,
      // Measured dependency and Git folders a command's output covers get its session IDs
      bulkFolders: scan.bulkFolders || []
    });
    // Before the labels: a file another app wrote too is a shared one
    const keyOf = this.fileKeys(this.worktreesOf({ workspaces, sessions: parsedRecords.sessions, peers, scan }));
    const linkedPeers = linkPeers({
      keyOf,
      peers,
      artifacts: provenanceResult.artifacts,
      projects: projectWorkspaces,
      scan,
      appDataRoots: (application?.knownDataDirectories || []).map((d) => d.path),
      platformServices: this.platformServices,
      provenanceEdges: provenanceResult.provenanceEdges,
      workFolders: [...new Set(parsedRecords.sessions.map((s) => s.recordFolder).filter(Boolean))],
      ownWrites: new Set(parsedRecords.operations.filter((op) => op.targetPath && CHANGE_OPERATION_TYPES.has(op.operationType)).map((op) => keyOf(op.targetPath)))
    });
    scan.peerApps = { read: linkedPeers.map((p) => p.key), failed: peersFailed };

    await enterPhase('classifying');
    // An editor's own list of its extensions says which versions it replaced
    const editorExtensions = readInstalledExtensions((application?.knownDataDirectories || []).map((d) => d.path));
    // Classify artifact types and risk levels (LOW, REVIEW, HIGH, PROTECTED)
    const classificationResult = this.classificationEngine.classifyArtifacts({
      artifacts: provenanceResult.artifacts,
      application,
      replacedExtensionFolders: editorExtensions.flatMap((e) => [...e.replaced])
    });

    await enterPhase('mapping');
    // Build Knowledge Graph & Space Treemap
    const graph = this.graphEngine.buildKnowledgeGraph({
      application,
      workspaces,
      sessions: parsedRecords.sessions,
      operations: parsedRecords.operations,
      artifacts: classificationResult.artifacts,
      artifactGroups: classificationResult.artifactGroups,
      provenanceEdges: provenanceResult.provenanceEdges,
      unknownOriginNodeId: provenanceResult.unknownOriginNodeId,
      bulkFolders: scan.bulkFolders || []
    });

    await enterPhase('saving');

    // Persist snapshot in SQLite (the per-file index follows in the background, below)
    if (!background) this.sqliteStore.saveSnapshot({
      application,
      workspaces,
      sessions: parsedRecords.sessions,
      operations: parsedRecords.operations,
      scan,
      artifacts: classificationResult.artifacts,
      artifactGroups: classificationResult.artifactGroups,
      evidence: provenanceResult.evidence,
      provenanceEdges: provenanceResult.provenanceEdges,
      recommendations: classificationResult.recommendations
    });

    this.scanDefinitions = definitions;
    const refreshed = refresh && !background ? { growth: this.activeState.growth, scan: this.activeState.scan } : null;
    this.activeState = {
      application,
      workspaces,
      sessions: parsedRecords.sessions,
      operations: parsedRecords.operations,
      scan,
      artifacts: classificationResult.artifacts,
      artifactGroups: classificationResult.artifactGroups,
      provenanceEdges: provenanceResult.provenanceEdges,
      evidence: provenanceResult.evidence,
      recommendations: classificationResult.recommendations,
      malformedRecords: parsedRecords.malformedRecords,
      unknownOriginNodeId: provenanceResult.unknownOriginNodeId,
      graph,
      authorizedRoots,
      editorExtensions,
      peers: linkedPeers,
      isDemoEnvironment: this.activeState.isDemoEnvironment
    };

    // What each session left behind (numbers only)
    this.activeState.promptCosts = computePromptCosts(this.activeState);

    // Compared with the previous scan of this application, then kept for the next one
    const summary = { ...summarizeScanForHistory(this.activeState), ...(refresh ? { refresh: true } : {}) };
    // The newest earlier scan that counted the same things; else the newest, to say why not.
    // "Since the last scan" means one the user started: a refresh is compared with what the scan it
    // refreshes was compared with, and is itself passed over by the next one
    const all = this.sqliteStore.listScanSummaries(summary.applicationId, 100).filter((s) => !s.cancelled);
    const since = refreshed?.growth?.previousScannedAt || null;
    const earlier = refreshed ? all.filter((s) => since && s.scannedAt <= since) : all.some((s) => !s.refresh) ? all.filter((s) => !s.refresh) : all;
    const previous = earlier.find((s) => s.scope === summary.scope) || earlier[0] || null;
    this.activeState.growth = { ...compareScans(previous, summary), history: [] };
    if (background) {
      // What the panel says is new, since the last scan the user started
      const { since: from, total, newFiles, newBytes } = changedSince(this.activeState, { limit: 0 });
      if (from) summary.changed = { since: from, files: total, newFiles, newBytes };
    }
    // Names for the sessions that grew: their stored title, or their ID (never prompt text)
    const sessionById = new Map((this.activeState.sessions || []).map((s) => [s.id, s]));
    for (const s of this.activeState.growth.sessions || []) {
      const session = sessionById.get(s.sessionId);
      s.label = session ? sessionLabel(session) : 'Session';
    }
    if (scan.status !== 'CANCELLED') {
      this.sqliteStore.saveScanSummary(summary);
      // Of a day's refreshes the last one is kept
      // (with what was moved to the Quarantine since, which the summary of that scan holds)
      const replaced = background ? all : all.filter((s) => s.scanId === refreshed?.scan?.id);
      for (const s of replaced) {
        if (s.refresh && !s.movedBytes && s.scannedAt.slice(0, 10) === summary.scannedAt.slice(0, 10)) this.sqliteStore.deleteScanSummary(s.scanId);
      }
    }
    this.activeState.growth.history = this.sqliteStore
      .listScanSummaries(summary.applicationId, 12)
      .filter((s) => s.scope === summary.scope)
      .map((s) => ({ scannedAt: s.scannedAt, bytes: s.listedBytes + s.measuredBytes }))
      .reverse();

    return this.activeState;
  }

  /**
   * A project folder may be walked in full only when it is a real project location: never the
   * home folder, a folder that contains it, a drive or filesystem root, or a protected path.
   * (Nor a folder where everything is kept, such as Documents: see broad-folders.js.)
   */
  isWalkableProjectFolder(folderPath) {
    const resolved = path.resolve(folderPath);
    const home = this.platformServices.homeDir;
    if (this.platformServices.isProtectedSystemPath(resolved)) {
      return false;
    }
    if (path.parse(resolved).root === resolved) {
      return false;
    }
    return !(home === resolved || home.startsWith(resolved + path.sep));
  }

  /**
   * Quarantine entries with the IDs of the sessions their file belonged to, so the window can
   * name the prompt each came from. Only IDs are added; no conversation text.
   */
  /**
   * The Quarantine as the window shows it (see SQLiteStore.quarantineOverview): totals, one row
   * per scheduled cleanup and the newest 300 other entries, each with only what a row shows.
   */
  quarantineView({ now = Date.now() } = {}) {
    const view = this.sqliteStore.quarantineOverview({ limit: 300, minAgeDays: this.quarantineWaits.manualDays, now });
    view.scheduledDays = this.quarantineWaits.scheduledDays;
    const byId = new Map();
    for (const a of this.activeState.artifacts || []) byId.set(a.id, a);
    view.entries = view.entries.map((e) => ({
      id: e.id,
      batchId: e.batchId,
      artifactName: e.artifactName,
      originalPath: e.originalPath,
      sizeBytes: e.sizeBytes,
      sha256: e.sha256,
      status: e.status,
      quarantinedAt: e.quarantinedAt,
      restoredAt: e.restoredAt,
      purgedAt: e.purgedAt,
      sessionIds: e.sessionIds?.length ? e.sessionIds : byId.get(e.artifactId)?.sessionIds || []
    }));
    return view;
  }

  quarantineEntriesWithSessions() {
    const byId = new Map((this.activeState.artifacts || []).map((a) => [a.id, a]));
    return this.sqliteStore.listQuarantineEntries().map((entry) => ({
      ...entry,
      // Stored with the entry; entries made before this was stored fall back to the scan
      sessionIds: entry.sessionIds?.length ? entry.sessionIds : byId.get(entry.artifactId)?.sessionIds || []
    }));
  }

  cancelActiveScan() {
    if (this.currentScanAbortController) {
      this.currentScanAbortController.abort();
      return { cancelled: true };
    }
    return { cancelled: false };
  }

  inspectNodeProvenance(nodeId) {
    if (!this.activeState.graph) {
      return null;
    }
    const onMap = this.activeState.graph.nodes.some((n) => n.id === nodeId);
    if (onMap) {
      return this.graphEngine.traceProvenancePaths(this.activeState.graph, nodeId);
    }
    // A file without a mark on the overview map: trace it on a small graph of its own
    const art = (this.activeState.artifacts || []).find((a) => a.id === nodeId);
    if (!art) {
      return null;
    }
    const opIds = new Set(art.operationIds || []);
    const group = (this.activeState.artifactGroups || []).find((g) => g.artifactIds.includes(art.id));
    const graph = this.graphEngine.buildKnowledgeGraph({
      application: this.activeState.application,
      workspaces: this.activeState.workspaces,
      sessions: this.activeState.sessions,
      operations: (this.activeState.operations || []).filter((op) => opIds.has(op.id)),
      artifacts: [art],
      artifactGroups: group ? [{ ...group, artifactIds: [art.id] }] : [],
      provenanceEdges: (this.activeState.provenanceEdges || []).filter(
        (e) => e.sourceId === art.id || e.targetId === art.id || opIds.has(e.sourceId) || opIds.has(e.targetId)
      ),
      unknownOriginNodeId: this.activeState.unknownOriginNodeId
    });
    return this.graphEngine.traceProvenancePaths(graph, art.id);
  }

  /**
   * The sessions a map node belongs to: a session itself, anything inside a session's levels,
   * a tool call, or a file (every session linked to it).
   */
  sessionsForNode(nodeId) {
    const state = this.activeState;
    const id = String(nodeId || '');
    const byId = new Map((state.sessions || []).map((s) => [s.id, s]));
    const scoped = /(?:^|:)session:([^:]+)/.exec(id);
    if (scoped && byId.has(scoped[1])) {
      return [byId.get(scoped[1])];
    }
    if (byId.has(id)) {
      return [byId.get(id)];
    }
    const op = (state.operations || []).find((o) => o.id === id);
    if (op) {
      return byId.has(op.sessionId) ? [byId.get(op.sessionId)] : [];
    }
    const art = (state.artifacts || []).find((a) => a.id === id);
    if (art) {
      return (art.sessionIds || []).map((sid) => byId.get(sid)).filter(Boolean);
    }
    return [];
  }

  /**
   * First prompt of a session, read from its transcript now. Only a transcript inside the
   * folders this scan covered is read. Nothing is stored.
   */
  readPromptOf(session) {
    const roots = this.activeState.authorizedRoots || [];
    const inScope =
      session && session.sourcePath && this.platformServices.isWithinAuthorizedRoots(session.sourcePath, roots);
    if (!inScope) return { available: false, reason: 'NOT_RECORDED_FOR_THIS_APP' };
    // A record recognised by its shape or a definition is read the way the scan recognised it
    if (session.recordSource) {
      const records = recordsOfSession(session, { definitions: this.scanDefinitions || undefined });
      return records ? readSessionFirstPrompt(session, { records }) : { available: false, reason: 'NOT_RECORDED_FOR_THIS_APP' };
    }
    return readSessionFirstPrompt(session);
  }

  /**
   * Adds each session's first prompt to the session marks of a map level, for display. The
   * level is built fresh for every request; the prompt is put on that copy only, never on
   * the session, the scan state or the index. A session whose title was made up from its ID
   * is labelled by its prompt instead.
   */
  decorateLevelWithPrompts(level) {
    if (!level || !Array.isArray(level.nodes)) {
      return level;
    }
    const byId = new Map((this.activeState.sessions || []).map((s) => [s.id, s]));
    const labels = new Map();
    for (const node of level.nodes) {
      const session = node.metadata && node.metadata.session ? byId.get(node.metadata.session.id) : null;
      if (!session) {
        continue;
      }
      const prompt = this.readPromptOf(session);
      if (!prompt.available) {
        continue;
      }
      node.metadata = { ...node.metadata, firstPrompt: promptExcerpt(prompt.text, 200) };
      if (GENERATED_SESSION_TITLE.test(node.label || '')) {
        // About as long as the made-up title it replaces, so a full ring of sessions stays readable
        node.label = promptExcerpt(prompt.text, 24);
        labels.set(session.id, node.label);
      }
    }
    // The breadcrumb names an opened session the same way its mark does
    level.breadcrumb = (level.breadcrumb || []).map((crumb) => {
      const sessionId = /^session:(.+)$/.exec(crumb.id || '')?.[1];
      return sessionId && labels.has(sessionId) ? { ...crumb, title: labels.get(sessionId) } : crumb;
    });
    return level;
  }

  /**
   * First prompt of each session behind a node. Read from the transcripts now, for display;
   * nothing is stored. A transcript is only read from inside the folders this scan covered.
   */
  describeNodePrompts(nodeId, { limit = 3 } = {}) {
    const sessions = this.sessionsForNode(nodeId).sort((a, b) =>
      String(a.startedAt || '').localeCompare(String(b.startedAt || ''))
    );
    const prompts = sessions.slice(0, limit).map((session) => {
      const prompt = this.readPromptOf(session);
      return {
        sessionId: session.id,
        // A title made up from the session ID says nothing; the window shows "Session" instead
        title: GENERATED_SESSION_TITLE.test(session.title || '') ? null : session.title,
        startedAt: session.startedAt,
        ...prompt
      };
    });
    return { prompts, sessionCount: sessions.length };
  }

  /**
   * Splits a selection into files that may be reviewed and files of a session that may
   * still be running (changed in the last hour, or with no date). Those are never moved,
   * however they were selected: the tool using them would break.
   */
  splitBySessionActivity(artifactIds) {
    const wanted = new Set(artifactIds);
    const selected = this.activeState.artifacts.filter((a) => wanted.has(a.id) && !a.quarantined);
    const costs = computePromptCosts(this.activeState);
    const runningPeer = peerActivity(this.activeState);
    const runningHere = (art) => (art.sessionIds || []).some((sid) => costs.sessions[sid]?.possiblyRunning);
    const running = (art) => runningHere(art) || Boolean(runningPeer(art));
    return {
      selectionSize: selected.length,
      allowed: selected.filter((art) => !running(art)),
      blocked: selected.filter(running).map((art) => ({
        artifactId: art.id,
        name: art.name,
        canonicalPath: art.canonicalPath,
        riskCategory: art.cleanupClassification,
        provenanceConfidence: art.provenanceConfidence,
        code: 'SESSION_MAY_BE_RUNNING',
        reasons: [
          runningHere(art)
            ? 'A session this file belongs to changed in the last hour or has no date, so it may still be running. Its files are not moved.'
            : `A ${runningPeer(art)} session that worked on this file changed in the last hour or has no date, so it may still be running. Its files are not moved.`
        ]
      }))
    };
  }

  prepareCleanupReview(artifactIds = [], allowHighRiskSingleOverride = false) {
    const { allowed, blocked, selectionSize } = this.splitBySessionActivity(artifactIds);
    // Bulk rules follow what the user selected, not what is left after setting files aside
    const review = this.cleanupEngine.prepareCleanupReview({
      artifacts: allowed,
      authorizedRoots: this.activeState.authorizedRoots,
      allowHighRiskSingleOverride,
      selectionSize
    });
    const blockedItems = [...(review.blockedItems || []), ...blocked];
    // What the user is about to confirm: exactly these files, under these rules, for ten minutes
    this.pendingCleanupReview = review.confirmationToken
      ? {
          token: review.confirmationToken,
          eligibleIds: new Set(review.eligibleItems.map((i) => i.artifactId)),
          allowHighRiskSingleOverride,
          selectionSize,
          preparedAt: Date.now()
        }
      : null;
    return { ...review, blockedItems, totalBlockedCount: blockedItems.length };
  }

  /**
   * Moves the files of a confirmed review. With the review this window just showed, only the
   * files it listed as eligible can move, and each is checked again now: a file that changed,
   * vanished or whose session became active since the review stays where it is and is reported,
   * while the others move. Any other token (such as the command line's, from another process)
   * must match a fresh review of the whole selection.
   */
  executeQuarantine(args) {
    const plan = this.planQuarantine(args);
    const moved = plan.engineArgs ? this.cleanupEngine.executeQuarantine(plan.engineArgs) : null;
    return this.finishQuarantine(plan, moved);
  }

  /**
   * The same move in batches, with a pause between them, so the app keeps answering while tens
   * of thousands of files move (a large selection takes minutes). onProgress gets { done, total }.
   */
  async executeQuarantineAsync(args, { onProgress = () => {}, signal = null } = {}) {
    const plan = this.planQuarantine(args);
    const moved = plan.engineArgs ? await this.cleanupEngine.executeQuarantineAsync(plan.engineArgs, { onProgress, signal }) : null;
    return this.finishQuarantine(plan, moved);
  }

  /** What a confirmed move will move, checked again now, and what stays and why. */
  planQuarantine({ artifactIds = [], confirmationToken, allowHighRiskSingleOverride = false, now = Date.now() }) {
    const pending = this.pendingCleanupReview;
    const fromReview =
      pending && confirmationToken && confirmationToken === pending.token && now - pending.preparedAt <= 10 * 60 * 1000;
    if (!fromReview) {
      const { allowed: selected, selectionSize } = this.splitBySessionActivity(artifactIds);
      return {
        fromReview: false,
        engineArgs: {
          selectionSize,
          artifacts: selected,
          authorizedRoots: this.activeState.authorizedRoots,
          confirmationToken,
          allowHighRiskSingleOverride
        },
        dropped: [],
        missing: 0
      };
    }
    this.pendingCleanupReview = null;
    const { allowed, blocked: running } = this.splitBySessionActivity(artifactIds);
    const confirmed = allowed.filter((a) => pending.eligibleIds.has(a.id));
    const recheck = this.cleanupEngine.prepareCleanupReview({
      artifacts: confirmed,
      authorizedRoots: this.activeState.authorizedRoots,
      allowHighRiskSingleOverride: pending.allowHighRiskSingleOverride,
      selectionSize: pending.selectionSize
    });
    const stillThere = new Set(this.activeState.artifacts.filter((a) => !a.quarantined).map((a) => a.id));
    const dropped = [...recheck.blockedItems, ...running.filter((b) => pending.eligibleIds.has(b.artifactId))];
    const missing = [...pending.eligibleIds].filter((id) => !stillThere.has(id)).length;
    if (!recheck.confirmationToken) return { fromReview: true, engineArgs: null, dropped, missing };
    const eligible = new Set(recheck.eligibleItems.map((i) => i.artifactId));
    return {
      fromReview: true,
      engineArgs: {
        selectionSize: pending.selectionSize,
        artifacts: confirmed.filter((a) => eligible.has(a.id)),
        authorizedRoots: this.activeState.authorizedRoots,
        confirmationToken: recheck.confirmationToken,
        allowHighRiskSingleOverride: pending.allowHighRiskSingleOverride,
        reviewed: { ...recheck, blockedItems: [] }
      },
      dropped,
      missing
    };
  }

  finishQuarantine(plan, moved) {
    const result = moved
      ? { ...moved, blockedItems: [...plan.dropped, ...(moved.blockedItems || [])] }
      : { batchId: null, quarantinedEntries: [], blockedItems: plan.dropped };
    if (plan.fromReview) result.leftSinceReview = result.blockedItems.length + plan.missing;
    // Refresh Knowledge Graph and Treemap after quarantining items
    this.rebuildActiveGraph();
    return {
      ...result,
      updatedGraph: this.activeState.graph,
      quarantine: this.quarantineView()
    };
  }

  restoreQuarantineEntry({ entryId, conflictStrategy }) {
    const result = this.cleanupEngine.restoreQuarantineEntry({
      entryId,
      conflictStrategy
    });

    // Unmark artifact in activeState if present and refresh graph
    const entry = this.sqliteStore.getQuarantineEntryById(entryId);
    if (entry) {
      const art = this.activeState.artifacts.find((a) => a.id === entry.artifactId);
      if (art && result.restoredToPath === art.canonicalPath) {
        art.quarantined = false;
      }
    }
    this.rebuildActiveGraph();

    return {
      ...result,
      updatedGraph: this.activeState.graph,
      quarantine: this.quarantineView()
    };
  }

  /**
   * What "Empty Quarantine" would delete: entries held as long as the user chose (30 days by default). The confirmation
   * token is bound to exactly this list; anything that changes in between is not deleted.
   */
  preparePurge({ now = Date.now() } = {}) {
    const entries = this.cleanupEngine.listPurgeableEntries({ now, minAgeDays: this.quarantineWaits.manualDays });
    const ids = entries.map((e) => e.id).sort();
    const token = ids.length > 0 ? `purge_${crypto.createHash('sha256').update(ids.join('\n')).digest('hex').slice(0, 24)}` : null;
    this.pendingPurge = token ? { token, ids, preparedAt: now } : null;
    // The largest are shown; the confirmation still covers exactly the whole list
    const shown = [...entries].sort((a, b) => (b.payloadBytes || 0) - (a.payloadBytes || 0)).slice(0, 200);
    return {
      minAgeDays: this.quarantineWaits.manualDays,
      token,
      count: entries.length,
      totalBytes: entries.reduce((s, e) => s + (e.payloadBytes || 0), 0),
      entries: shown.map((e) => ({ id: e.id, artifactName: e.artifactName, originalPath: e.originalPath, sizeBytes: e.payloadBytes, quarantinedAt: e.quarantinedAt }))
    };
  }

  async purgeQuarantine({ token, now = Date.now() }) {
    const pending = this.pendingPurge;
    // One use, within ten minutes of the list the user saw
    if (!pending || !token || token !== pending.token || now - pending.preparedAt > 10 * 60 * 1000) {
      throw new Error('PURGE_CONFIRMATION_EXPIRED: Open the list again and confirm.');
    }
    this.pendingPurge = null;
    const purged = await this.cleanupEngine.purgeEntries(pending.ids, { now, minAgeDays: this.quarantineWaits.manualDays });
    return {
      purgedCount: purged.length,
      skippedCount: pending.ids.length - purged.length,
      freedBytes: purged.reduce((s, p) => s + (p.sizeBytes || 0), 0),
      quarantine: this.quarantineView()
    };
  }

  /**
   * Safe files that have not been used for minDays: marked safe to remove, not changed for
   * that long, and not opened for that long where the system records it (an access time only
   * rules a file out, never in). The confirmation is bound to this exact list and the date
   * they will be deleted.
   */
  prepareUnusedCleanup({ minDays = UNUSED_DEFAULT_DAYS, now = Date.now(), preview = false, choices = {} } = {}) {
    const days = UNUSED_DAY_CHOICES.includes(Number(minDays)) ? Number(minDays) : UNUSED_DEFAULT_DAYS;
    const cutoff = now - days * 86400000;
    const unused = (this.activeState.artifacts || []).filter((a) => {
      if (a.quarantined || a.cleanupClassification !== 'LOW') return false;
      const changed = Date.parse(a.modifiedAt || '');
      if (!Number.isFinite(changed) || changed > cutoff) return false;
      const opened = Date.parse(a.accessedAt || '');
      return !(Number.isFinite(opened) && opened > cutoff);
    });
    // Folders the user keeps, or put files back from, are theirs to decide
    const history = this.cleanupHistory(choices);
    const candidates = unused.filter((a) => !history.leftOut(a.canonicalPath));
    return {
      minDays: days,
      dayChoices: UNUSED_DAY_CHOICES,
      leftOut: groupLeftOut(unused, history),
      ...this.stageScheduledCleanup(candidates, { scheduledBy: SCHEDULED_BY_UNUSED_CLEANUP, now, preview })
    };
  }

  /**
   * Review-first files grouped by folder, so they are decided a group at a time. Worked out once
   * per scan, move or restore (the cache is keyed by what can change them).
   */
  reviewGroups({ kept = new Set(), now = Date.now() } = {}) {
    const state = this.activeState;
    const stamp = `${state.scan?.id || ''}:${(state.artifacts || []).reduce((n, a) => n + (a.quarantined ? 1 : 0), 0)}:${[...kept].sort().join('|')}`;
    if (!this.reviewGroupsCache || this.reviewGroupsCache.stamp !== stamp || this.reviewGroupsCache.artifacts !== state.artifacts) {
      this.reviewGroupsCache = { stamp, artifacts: state.artifacts, result: buildReviewGroups(state, { kept, now, belongs: this.belongs() }) };
    }
    return this.reviewGroupsCache.result;
  }

  /** What the files of the scan still belong to (graph/belongs-to.js), worked out once per scan, move or restore. */
  belongs() {
    const state = this.activeState;
    const stamp = `${state.scan?.id || ''}:${(state.artifacts || []).reduce((n, a) => n + (a.quarantined ? 1 : 0), 0)}`;
    if (this.belongsCache?.stamp !== stamp || this.belongsCache.artifacts !== state.artifacts) {
      this.belongsCache = { stamp, artifacts: state.artifacts, result: belongings(state) };
    }
    return this.belongsCache.result;
  }

  /** How the app's folders behaved over its last scans, up to the one shown (graph/folder-history.js). */
  folderTrends(history = this.cleanupHistory()) {
    const summaries = this.sqliteStore.listScanSummaries(this.activeState.application?.id || null, 50);
    return folderTrends(summaries[0]?.scanId === this.activeState.scan?.id ? summaries : [], { movedAt: history.lastTouched });
  }

  /**
   * What earlier cleanups showed about the scanned folders, and which the user keeps.
   * `choices` is { kept, suggestAgain } from the settings (see graph/cleanup-history.js).
   */
  cleanupHistory(choices = {}) {
    return buildCleanupHistory(this.activeState, this.sqliteStore.listQuarantineEntries(), choices);
  }

  /**
   * What a cleanup would give back, against the free space of the disk the home folder is on.
   * The disk is left out for the sample data, whose files are not the user's.
   */
  async spaceOutlook({ choices = {}, now = Date.now(), withDisk = true } = {}) {
    const removable = reclaimableNow(this.activeState, { history: this.cleanupHistory(choices), now });
    const held = this.sqliteStore.quarantineOverview({ limit: 0 });
    let disk = null;
    if (withDisk) {
      try {
        const s = await fs.promises.statfs(this.platformServices.homeDir);
        disk = { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
      } catch {
        // Not known: the window leaves the comparison out
      }
    }
    return spaceOutlook(removable, { count: held.heldCount, bytes: held.heldBytes }, disk);
  }

  /**
   * How long files wait in the Quarantine, as chosen in Settings. A cleanup already confirmed
   * keeps the date it was confirmed with; a list open for confirmation is checked again with
   * the new wait before anything is deleted.
   */
  setQuarantineWaits(waits) {
    this.quarantineWaits = normalizeQuarantineWaits(waits);
  }

  /**
   * Keeps with the last scan's summary what the app has to remove and what the user moved to the
   * Quarantine from it, for the menu bar summary once another app is scanned. Numbers only.
   */
  keepScanNumbers({ choices = {}, now = Date.now() } = {}) {
    const state = this.activeState;
    if (!state?.scan?.id || !state.application?.id) return;
    const kept = this.sqliteStore.listScanSummaries(state.application.id, 1)[0];
    if (kept?.scanId !== state.scan.id) return;
    const { bytes: removableBytes } = reclaimableNow(state, { history: this.cleanupHistory(choices), now });
    let movedBytes = 0;
    let movedLeftoverBytes = 0; // without the user's project folders
    for (const a of state.artifacts || []) {
      if (!a.quarantined) continue;
      movedBytes += a.sizeBytes || 0;
      if (!a.workspaceId) movedLeftoverBytes += a.sizeBytes || 0;
    }
    if (kept.removableBytes === removableBytes && (kept.movedBytes || 0) === movedBytes) return;
    this.sqliteStore.saveScanSummary({ ...kept, removableBytes, movedBytes, movedLeftoverBytes });
  }

  /** The numbers of the summary in the menu bar and beside the clock (graph/menu-summary.js). */
  menuSummary({ now = Date.now(), picture = null, update = null, check = null, live = false } = {}) {
    const apps = this.sqliteStore
      .listScannedApplications()
      .map((a) => ({ name: a.name, bundleId: a.bundleId, twin: a.twin, bundlePath: a.bundlePath, summaries: this.sqliteStore.listScanSummaries(a.id, 100) }));
    const quarantine = this.sqliteStore.quarantineOverview({ limit: 0, minAgeDays: this.quarantineWaits.manualDays, now });
    return buildMenuSummary(apps, quarantine, { now, picture, update, check, live });
  }

  /** What a file is, why it has its label and whether it is suggested, for the details pane; null for anything but a file. */
  explainFile(artifactId, { choices = {}, now = Date.now() } = {}) {
    const artifact = (this.activeState.artifacts || []).find((a) => a.id === artifactId);
    if (!artifact) return null;
    const history = this.cleanupHistory(choices);
    return {
      ...explainDecision(artifact, { state: this.activeState, history, now }),
      ...fileFacts(artifact, { belongs: this.belongs(), trends: this.folderTrends(history), keyOf: history.keyOf, now }),
      hasStory: this.changedFiles().has(this.platformServices.pathKey(artifact.canonicalPath))
    };
  }

  /**
   * The files a record of this scan says a session changed, with those that did: the ones the
   * Network view has a story of. From the paths the scan kept; no record is read.
   * @returns {Map<string, string[]>} by the file's key, the projects of the sessions, the last one last
   */
  changedFiles() {
    if (this.changedFilesOf?.state === this.activeState) return this.changedFilesOf.files;
    const files = new Map();
    const out = outOfWorktrees(this.worktreesOf());
    const add = (p, workspaceId) => {
      const key = this.platformServices.pathKey(out(withoutWorktree(p)));
      (files.get(key) || files.set(key, []).get(key)).push(workspaceId || null);
    };
    const projectOf = new Map((this.activeState.sessions || []).map((s) => [s.id, s.workspaceId]));
    const readable = (op) => op.targetPath && CHANGE_OPERATION_TYPES.has(op.operationType) && projectOf.has(op.sessionId);
    for (const op of (this.activeState.operations || []).filter(readable).sort((a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0))) add(op.targetPath, projectOf.get(op.sessionId));
    this.changedFilesOf = { state: this.activeState, files };
    return files;
  }

  /** The project to tell a file's story in: the innermost it is in, else the one of the session that changed it last. */
  storyProject(file, projects) {
    const known = projects.filter((w) => w?.canonicalPath);
    const inside = known
      .filter((w) => this.platformServices.isWithinAuthorizedRoots(file, [w.canonicalPath]))
      .sort((a, b) => b.canonicalPath.length - a.canonicalPath.length)[0];
    if (inside) return inside.id;
    const by = this.changedFiles().get(this.platformServices.pathKey(file)) || [];
    return by.findLast((id) => known.some((w) => w.id === id)) || null;
  }

  /** Suggested cleanups for the Insights card: folders of the app's own files left untouched. */
  cleanupSuggestions({ minDays = SUGGESTION_DEFAULT_DAYS, now = Date.now(), choices = {} } = {}) {
    const days = SUGGESTION_DAY_CHOICES.includes(Number(minDays)) ? Number(minDays) : SUGGESTION_DEFAULT_DAYS;
    return { ...summarizeSuggestions(this.activeState, { minDays: days, now, history: this.cleanupHistory(choices) }), deleteAfterDays: this.quarantineWaits.scheduledDays };
  }

  /**
   * The files of the suggested folders the user ticked, worked out again now. The confirmation
   * is bound to this exact list and its deletion date, like the unused cleanup's.
   */
  prepareSuggestedCleanup({ groupIds = [], minDays = SUGGESTION_DEFAULT_DAYS, now = Date.now(), choices = {} } = {}) {
    const days = SUGGESTION_DAY_CHOICES.includes(Number(minDays)) ? Number(minDays) : SUGGESTION_DEFAULT_DAYS;
    const wanted = new Set(groupIds);
    const groups = groupSuggestions(this.activeState, suggestionCandidates(this.activeState, { minDays: days, now, history: this.cleanupHistory(choices) })).filter((g) =>
      wanted.has(g.id)
    );
    const ids = new Set(groups.flatMap((g) => g.artifactIds));
    const candidates = this.activeState.artifacts.filter((a) => ids.has(a.id));
    return {
      minDays: days,
      dayChoices: SUGGESTION_DAY_CHOICES,
      folders: groups.map((g) => ({ id: g.id, folder: g.folder, topLevel: g.topLevel, count: g.count, bytes: g.bytes })),
      reviewCount: candidates.filter((a) => a.cleanupClassification !== 'LOW').length,
      ...this.stageScheduledCleanup(candidates, { scheduledBy: SCHEDULED_BY_SUGGESTED_CLEANUP, now })
    };
  }

  /**
   * The list, its deletion date and, unless only previewed, the one-use confirmation for it.
   * A preview (the Insights card) never replaces a confirmation the user is looking at.
   */
  stageScheduledCleanup(candidates, { scheduledBy, now, preview = false }) {
    const purgeAt = new Date(now + this.quarantineWaits.scheduledDays * 86400000).toISOString();
    const ids = candidates.map((a) => a.id).sort();
    const token = ids.length
      ? `${scheduledBy === SCHEDULED_BY_UNUSED_CLEANUP ? 'unused' : 'suggested'}_${crypto
          .createHash('sha256')
          .update(`${scheduledBy}\n${purgeAt}\n${ids.join('\n')}`)
          .digest('hex')
          .slice(0, 24)}`
      : null;
    if (!preview) {
      this.pendingUnusedCleanup = token ? { token, ids, purgeAt, scheduledBy, preparedAt: now } : null;
    }
    const byKind = new Map();
    let bytes = 0;
    // A hardlinked file is one file on disk: its space is counted once
    const seen = new Set();
    for (const a of candidates) {
      const key = a.physicalInodeKey || a.canonicalPath;
      const size = seen.has(key) ? 0 : a.sizeBytes || 0;
      seen.add(key);
      const k = byKind.get(a.artifactType) || { artifactType: a.artifactType, count: 0, bytes: 0 };
      k.count += 1;
      k.bytes += size;
      byKind.set(a.artifactType, k);
      bytes += size;
    }
    return {
      scheduledBy,
      deleteAfterDays: this.quarantineWaits.scheduledDays,
      purgeAt,
      token: preview ? null : token,
      count: candidates.length,
      bytes,
      kinds: [...byKind.values()].sort((a, b) => b.bytes - a.bytes)
    };
  }

  /** Moves the confirmed list to the Quarantine, to be deleted on its date unless made again. */
  async executeUnusedCleanup({ token, now = Date.now(), onProgress, signal = null } = {}) {
    const pending = this.pendingUnusedCleanup;
    if (!pending || !token || token !== pending.token || now - pending.preparedAt > 10 * 60 * 1000) {
      throw new Error('CLEANUP_CONFIRMATION_EXPIRED: Open the list again and confirm.');
    }
    this.pendingUnusedCleanup = null;
    // Files of a session that became active since stay where they are
    const { allowed } = this.splitBySessionActivity(pending.ids);
    const selected = allowed.filter((a) => !a.quarantined);
    // The cleanup review still checks every file (changed files, places, …)
    const review = this.cleanupEngine.prepareCleanupReview({
      artifacts: selected,
      authorizedRoots: this.activeState.authorizedRoots,
      selectionSize: selected.length
    });
    const result = await this.cleanupEngine.executeQuarantineAsync(
      {
        artifacts: selected,
        authorizedRoots: this.activeState.authorizedRoots,
        confirmationToken: review.confirmationToken,
        selectionSize: selected.length,
        schedule: { purgeAt: pending.purgeAt, scheduledBy: pending.scheduledBy || SCHEDULED_BY_UNUSED_CLEANUP }
      },
      { onProgress, signal }
    );
    this.rebuildActiveGraph();
    return {
      batchId: result.batchId,
      purgeAt: pending.purgeAt,
      movedCount: result.quarantinedEntries.length,
      // Space on disk: a hardlinked file counts once
      movedBytes: (() => {
        const byId = new Map(selected.map((a) => [a.id, a]));
        const seen = new Set();
        let total = 0;
        for (const e of result.quarantinedEntries) {
          const key = byId.get(e.artifactId)?.physicalInodeKey || e.originalPath;
          if (!seen.has(key)) total += e.sizeBytes || 0;
          seen.add(key);
        }
        return total;
      })(),
      blockedCount: result.blockedItems.length + (pending.ids.length - selected.length),
      quarantine: this.quarantineView()
    };
  }

  /** Puts back every file of one cleanup that is still held; files whose place is taken stay. */
  restoreQuarantineBatch({ batchId }) {
    // By path, so a database is back before the files beside it
    const entries = this.sqliteStore
      .listQuarantineEntries('QUARANTINED')
      .filter((e) => e.batchId === batchId)
      .sort((a, b) => (a.originalPath < b.originalPath ? -1 : 1));
    let restored = 0;
    let kept = 0;
    // One look-up table, not a search of every file per entry
    const byId = new Map((this.activeState.artifacts || []).map((a) => [a.id, a]));
    for (const entry of entries) {
      try {
        const result = this.cleanupEngine.restoreQuarantineEntry({ entryId: entry.id, conflictStrategy: 'FAIL_IF_EXISTS' });
        const art = byId.get(entry.artifactId);
        if (art && result.restoredToPath === art.canonicalPath) art.quarantined = false;
        restored += 1;
      } catch {
        kept += 1;
      }
    }
    this.rebuildActiveGraph();
    return { restored, kept, quarantine: this.quarantineView() };
  }

  /**
   * Wrapped for the active scan: how the work in its sessions went (see prompt-flow.js). The
   * transcripts are read now, only from inside the folders this scan covered; prompt excerpts
   * and words are on the result for the window and kept nowhere (AGENTS.md rule 6).
   * `from` / `to` are times in ms; `projectPath` keeps the sessions of one project, and
   * `extensionKey` those of one AI extension of a scanned editor (VS Code).
   */
  async wrappedView({ from = null, to = null, projectPath = null, projectKey = null, extensionKey = null, signal = null, network = false, peerPrompts = [], artifactId = null } = {}) {
    const roots = this.activeState.authorizedRoots || [];
    const workspaces = new Map((this.activeState.workspaces || []).map((w) => [w.id, w]));
    const scanned = (this.activeState.sessions || []).filter((s) => s.sourcePath && this.platformServices.isWithinAuthorizedRoots(s.sourcePath, roots));
    // Claude Code deletes a session's record after a while; the sessions it deleted are added
    // from its prompt history, as prompts and times only (prompt-history.js, AGENTS.md rule 6).
    // Wrapped's only: they are not added to the scan
    const addedHomes = this.activeState.application?.extensionHomes || [];
    // Claude Code itself, or its folder added to the scan of an editor it runs in
    const isClaude = this.activeState.application?.adapterId === 'claude-code';
    const readsClaude = isClaude || addedHomes.some((h) => h.key === 'claude-code');
    const fromHistory = readsClaude
      ? promptHistorySessions(
          this.platformServices.claudeConfigHomes().filter((home) => this.platformServices.isWithinAuthorizedRoots(home, roots)),
          { knownSessionIds: new Set((this.activeState.sessions || []).map((s) => s.externalSessionId).filter(Boolean)), platformServices: this.platformServices, roots }
        )
      : { sessions: [], projects: [] };
    if (!isClaude) for (const s of fromHistory.sessions) s.extensionKey = 'claude-code';
    for (const p of fromHistory.projects) {
      // A project folder the scan already knows keeps its own entry
      const known = (this.activeState.workspaces || []).find((w) => w.canonicalPath === p.canonicalPath);
      if (known) {
        for (const s of fromHistory.sessions) if (s.workspaceId === p.id) s.workspaceId = known.id;
      } else workspaces.set(p.id, p);
    }
    // The folder a recognised record names is its project here and nowhere else: it is not one
    // of the scan's project folders, so it widens nothing (AGENTS.md rule 3)
    const recordProjects = new Map();
    const placed = scanned.map((s) => {
      if (s.workspaceId || !s.recordFolder) return s;
      const known = (this.activeState.workspaces || []).find((w) => w.canonicalPath === s.recordFolder);
      if (known) return { ...s, workspaceId: known.id };
      const id = recordProjectKey(s.recordFolder);
      if (!recordProjects.has(id)) recordProjects.set(id, { id, name: path.basename(s.recordFolder), canonicalPath: s.recordFolder });
      return { ...s, workspaceId: id };
    });
    for (const [id, p] of recordProjects) workspaces.set(id, p);
    // A session in a worktree an app made worked on the project it is of
    const worktrees = this.worktreesOf();
    const moved = new Map();
    const out = outOfWorktrees(worktrees);
    for (const w of [...workspaces.values()]) {
      const project = w.canonicalPath ? out(withoutWorktree(w.canonicalPath + path.sep)).slice(0, -1) : null;
      if (!project || project === w.canonicalPath) continue;
      workspaces.delete(w.id);
      const known = [...workspaces.values()].find((x) => x.canonicalPath === project);
      if (!known) workspaces.set(recordProjectKey(project), { id: recordProjectKey(project), name: path.basename(project), canonicalPath: project });
      moved.set(w.id, { workspaceId: known ? known.id : recordProjectKey(project), ranIn: w.canonicalPath });
    }
    for (const list of [placed, fromHistory.sessions]) for (const [i, s] of list.entries()) if (moved.has(s.workspaceId)) list[i] = { ...s, ...moved.get(s.workspaceId) };
    // Two folders of one name are told apart by the folder they are in
    const shownNames = distinctNames([...workspaces.values()]);
    for (const [id, name] of shownNames) if (name !== workspaces.get(id).name) workspaces.set(id, { ...workspaces.get(id), name });
    const all = placed.concat(fromHistory.sessions);
    // In an editor each AI extension keeps its own sessions: one can be shown on its own, with
    // its own timeline and projects
    const extensions = extensionsWithSessions(all);
    const extension = extensionKey ? extensions.find((e) => e.key === extensionKey) || null : null;
    const readable = extensionKey ? all.filter((s) => extensionOfSession(s)?.key === extensionKey) : all;
    // The network opens on the project worked in last: another project's prompts say nothing
    // about its files. One whose sessions name no file (a short chat, or prompts from the
    // history only) has nothing to draw, so the last one with files in the period comes first
    const withFiles = new Set();
    if (network) for (const op of this.activeState.operations || []) if (op.targetPath && FILE_OPERATION_TYPES.has(op.operationType)) withFiles.add(op.sessionId);
    const networkProjects = network ? projectsByLastSession(readable, workspaces, withFiles) : [];
    const filled = networkProjects.filter((p) => p.lastFiles !== null && (from === null || p.lastFiles >= from)).sort((a, b) => b.lastFiles - a.lastFiles)[0] || null;
    const storyOf = network && artifactId ? (this.activeState.artifacts || []).find((a) => a.id === artifactId)?.canonicalPath || null : null;
    if (storyOf) projectKey = this.storyProject(storyOf, networkProjects.map((p) => workspaces.get(p.id)));
    else if (network && projectKey === 'latest') projectKey = (filled || networkProjects[0])?.id || null;
    const sessions = readable.filter((s) => {
      if (projectKey) return s.workspaceId === projectKey;
      if (!projectPath) return true;
      const ws = workspaces.get(s.workspaceId);
      return Boolean(ws && ws.canonicalPath === projectPath);
    });
    // Cursor keeps its chats in its global state database, next to the workspace files that
    // list them; read only when that database is inside the folders this scan read
    const cursorDb = new Map();
    // Its agent transcript (~/.cursor/projects/…/agent-transcripts) is read when the database
    // does not have the chat, or for a chat only the transcript records
    const cursorOf = (s) => {
      if (s.adapterId !== 'cursor-ide') return null;
      let dbPath = cursorGlobalDbFor(s.sourcePath);
      if (dbPath && !cursorDb.has(dbPath)) {
        const st = fs.lstatSync(dbPath, { throwIfNoEntry: false });
        cursorDb.set(dbPath, Boolean(st && st.isFile() && this.platformServices.isWithinAuthorizedRoots(dbPath, roots)));
      }
      if (dbPath && !cursorDb.get(dbPath)) dbPath = null;
      const candidate = isCursorAgentTranscript(s.sourcePath) ? s.sourcePath : s.transcriptPath;
      const transcriptPath = candidate && isCursorAgentTranscript(candidate) && this.platformServices.isWithinAuthorizedRoots(candidate, roots) ? candidate : null;
      if (!dbPath && !transcriptPath) return null;
      const ws = workspaces.get(s.workspaceId);
      return { dbPath, transcriptPath, cwd: s.ranIn || (ws ? ws.canonicalPath : null) };
    };
    const history = writeHistory(this.activeState.operations || [], this.activeState.sessions || [], { writeTypes: WRITE_OPERATION_TYPES, peers: peerWriteHistory(this.activeState) });
    const missingFolders = [...[...workspaces.values()].map((w) => w.canonicalPath), ...[...moved.values()].map((m) => m.ranIn)].filter((p) => p && !fs.existsSync(p));
    const sourceOf = (s) => ({
      ...s,
      cursor: cursorOf(s),
      // An application without an adapter: its records, read as the scan recognised them
      readRecords: s.fromPromptHistory ? s.readRecords : s.recordSource ? (options = {}) => recordsOfSession(s, { ...options, definitions: this.scanDefinitions || undefined }) : null,
      // A title made up from the session ID says nothing; the window names it by its prompt
      title: GENERATED_SESSION_TITLE.test(s.title || '') ? null : s.title
    });
    const wrapped = await buildWrapped(
      sessions.map(sourceOf),
      {
        platformServices: this.platformServices,
        signal,
        from,
        to,
        // Every session's recorded writes and hours, so a file another session wrote later, or
        // changed while no session ran, is told apart (dates and paths only)
        // Project folders that are no longer where the sessions ran
        missingFolders,
        history,
        withLinks: network
      }
    );
    // Projects: the sessions' folders, with their totals. AI extensions: the same, by extension
    const byProject = new Map();
    const byExtension = new Map();
    const flowsOf = new Map();
    const extensionBySession = new Map(extensions.length ? sessions.map((s) => [s.id, extensionOfSession(s)]) : []);
    for (const flow of wrapped.sessions) {
      const ext = extensionBySession.get(flow.sessionId);
      if (ext) {
        flow.extension = ext.name;
        const e = byExtension.get(ext.key) || { key: ext.key, name: ext.name, sessions: 0, prompts: 0, steps: 0, corrections: 0, filesWritten: 0, filesKept: 0, activeMs: 0 };
        e.sessions += 1;
        e.prompts += flow.numbers.promptCount;
        e.steps += flow.numbers.stepCount;
        e.corrections += flow.numbers.corrections;
        e.activeMs += flow.numbers.activeMs;
        byExtension.set(ext.key, e);
        flowsOf.set(e, [...(flowsOf.get(e) || []), flow]);
      }
      const ws = workspaces.get(flow.workspaceId);
      flow.project = ws ? { name: ws.name, path: ws.canonicalPath } : null;
      const key = ws ? ws.canonicalPath : '';
      const p = byProject.get(key) || { id: ws ? ws.id : null, name: ws ? ws.name : null, path: ws ? ws.canonicalPath : null, sessions: 0, prompts: 0, steps: 0, corrections: 0, filesWritten: 0, filesKept: 0, filesFolderGone: 0, activeMs: 0 };
      p.sessions += 1;
      p.prompts += flow.numbers.promptCount;
      p.steps += flow.numbers.stepCount;
      p.corrections += flow.numbers.corrections;
      p.activeMs += flow.numbers.activeMs;
      byProject.set(key, p);
      flowsOf.set(p, [...(flowsOf.get(p) || []), flow]);
    }
    // A file several of its sessions wrote is one file, as in the totals
    for (const [row, flows] of flowsOf) {
      const { filesWritten, filesKept, filesFolderGone } = filesOver(flows).outcomes;
      Object.assign(row, { filesWritten, filesKept, filesFolderGone });
    }
    wrapped.projects = [...byProject.values()].sort((a, b) => b.prompts - a.prompts);
    // How the work was asked and done, set against what became of it (work-results.js)
    wrapped.results = workResults(wrapped.sessions, { history, from, to });
    wrapped.extensions = {
      picked: extension ? { key: extension.key, name: extension.name } : null,
      choices: extensions,
      rows: [...byExtension.values()].sort((a, b) => b.prompts - a.prompts)
    };
    wrapped.application = extension ? { name: extension.name } : this.activeState.application ? { name: this.activeState.application.name } : null;
    wrapped.period = { from, to };
    // Every session of the scan by week or month and project, from the dates the scan has: the
    // way into an earlier period, whatever period and project are picked now
    // (An agent another session started belongs to that session and is not counted again)
    wrapped.timeline = sessionTimeline(readable.filter((s) => !s.startedByAgent), workspaces);
    // An app that keeps its conversations encoded (`opaque` records, such as Antigravity's): when
    // they were and what files they left, from the dates and links the scan has (no file is
    // opened). For those without a transcript this is all there is (`encodedOnly`)
    const recordOf = (s) => {
      const rs = s.recordSource;
      const def = rs && rs.kind === 'definition' ? findDefinition(rs.definitionId, this.scanDefinitions || undefined) : null;
      return def ? { def, spec: def.records[rs.record] } : null;
    };
    const encodes = sessions.filter((s) => recordOf(s)?.def.records.some((r) => r.container === 'opaque'));
    const encodedOnly = encodes.filter((s) => recordOf(s).spec?.container === 'opaque');
    wrapped.activity = encodes.length ? recordlessActivity(encodes, this.activeState.artifacts || [], { from, to }) : null;
    if (wrapped.activity) wrapped.activity.encodedOnly = recordlessActivity(encodedOnly, [], { from, to })?.sessionCount || 0;
    // Claude Code deletes a session's record 30 days after its last activity unless its
    // cleanupPeriodDays setting says otherwise: older work may simply not be on disk any more
    wrapped.retention = readsClaude && (!extensionKey || extensionKey === 'claude-code')
      ? { defaultDays: 30, setting: 'cleanupPeriodDays', historySessions: fromHistory.sessions.length, historyOldest: fromHistory.sessions.length ? Date.parse(fromHistory.sessions[0].startedAt) : null }
      : null;
    // Where the app's skills came from: only config folders this scan was allowed to read
    const app = this.activeState.application;
    const profile = app && app.adapterId === 'generic-macos-app' ? findKnownAppProfile({ name: app.name, bundleId: app.bundleId }) : null;
    const configHomes = [...this.platformServices.claudeConfigHomes(), ...this.platformServices.codexHomes(), ...[app?.adapterId === 'codex-cli' ? 'codex' : profile?.id, ...addedHomes.map((h) => h.profileId)].flatMap((id) => skillHomesOfProfile(id, this.platformServices.homeDir))].filter((home) =>
      this.platformServices.isWithinAuthorizedRoots(home, roots) || this.platformServices.isWithinAuthorizedRoots(path.join(home, 'skills'), roots)
    );
    // Markdown files are shown by a name, never by their full path: inside a project, the
    // project's name and the path in it; inside the home folder, ~/ and the path in it
    const places = [...(this.activeState.workspaces || []), ...recordProjects.values()]
      .filter((w) => w.canonicalPath)
      .sort((a, b) => b.canonicalPath.length - a.canonicalPath.length);
    const home = this.platformServices.homeDir;
    const shownName = (p) => {
      const inside = (dir) => dir && (p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep));
      const ws = places.find((w) => inside(w.canonicalPath));
      if (ws) return [shownNames.get(ws.id) || ws.name, ...path.relative(ws.canonicalPath, p).split(path.sep)].join('/');
      if (home && inside(home)) return ['~', ...path.relative(home, p).split(path.sep)].join('/');
      return path.basename(p);
    };
    for (const d of wrapped.numbers.docs.files) d.name = shownName(d.path);
    for (const s of wrapped.numbers.skills) s.places = s.places.map((x) => ({ name: workspaces.get(x.workspaceId)?.name || null, calls: x.calls })).sort((a, b) => b.calls - a.calls);
    if (network) {
      // Several apps in one network: the scanned one, or each extension of an editor, and those
      // the user added (peer-links.js). What a recognised record names as written is likely
      const sessionById = new Map(readable.map((s) => [s.id, s]));
      const recognised = new Set(readable.filter((s) => s.recordSource).map((s) => s.id));
      const ownKey = peerAppOf(this.activeState.application)?.key || 'own';
      const appOf = (id) => {
        const ext = extensions.length ? extensionOfSession(sessionById.get(id)) : null;
        return { app: ext ? { key: ext.key, name: ext.name } : { key: ownKey, name: this.activeState.application?.name || 'This app' }, likely: recognised.has(id), tool: toolOfSession(sessionById.get(id)) };
      };
      for (const flow of wrapped.sessions) Object.assign(flow, appOf(flow.sessionId));
      const folders = (projectKey ? [workspaces.get(projectKey)] : networkProjects.map((p) => workspaces.get(p.id))).filter((w) => w?.canonicalPath);
      const keyOf = this.fileKeys(worktrees);
      const ownFiles = new Set(wrapped.sessions.flatMap((s) => (s.links || []).filter((l) => l.kind === 'changed').map((l) => keyOf(l.path))));
      const matcher = this.projectMatcher(folders, [...workspaces.values()], ownFiles, keyOf);
      // This app's sessions started elsewhere that changed files here: only those prompts
      const here = new Set(sessions.map((s) => s.id));
      const visiting = new Set();
      if (projectKey) for (const op of this.activeState.operations || []) if (op.targetPath && !here.has(op.sessionId) && !visiting.has(op.sessionId) && CHANGE_OPERATION_TYPES.has(op.operationType) && matcher.projectOf(op.targetPath)) visiting.add(op.sessionId);
      const visits = visiting.size ? (await buildWrapped(readable.filter((s) => visiting.has(s.id)).map(sourceOf), { platformServices: this.platformServices, signal, from, to, withLinks: true })).sessions : [];
      for (const flow of visits) {
        const touched = flow.links.filter((l) => matcher.projectOf(l.path));
        Object.assign(flow, { ...appOf(flow.sessionId), project: { name: folders[0].name, path: folders[0].canonicalPath }, onlyTurns: new Set(touched.map((l) => l.turn)), links: flow.links.filter((l) => !matcher.elsewhere(l.path)) });
      }
      // Where each session shown was read from, and the files by the key the window knows them by:
      // for reading one change when the user opens it (promptChange). Paths only, for this scan
      const opened = { state: this.activeState, sessions: new Map(), files: new Map(), keyOf };
      for (const s of readable) opened.sessions.set(s.id, { source: sourceOf(s), peer: null });
      const others = [...visits, ...(await this.peerNetworkFlows({ matcher, withPrompts: peerPrompts, from, to, signal, opened: opened.sessions }))];
      wrapped.network = {
        ...buildPromptNetwork([...wrapped.sessions, ...others].map(matcher.spelled), {
          from,
          to,
          isHere: (p) => !matcher.elsewhere(p),
          // Asked for by name: its prompts are shown however old they are
          wanted: storyOf ? (p) => keyOf(p) === keyOf(storyOf) : null,
          // In one project the names start inside it
          nameOf: (p) => (projectKey ? withoutProject(shownName(p), workspaces.get(projectKey)?.name) : shownName(p)),
          statusOf: (p) => fileStatus(p, null, this.platformServices, { missingFolders }),
          keyOf: (p) => {
            const key = crypto.createHash('sha256').update(p).digest('hex').slice(0, 20);
            opened.files.set(key, p);
            return key;
          },
          savedAt: (p) => {
            try {
              return fs.lstatSync(p).mtimeMs;
            } catch {
              return null;
            }
          }
        }),
        projects: networkProjects,
        projectId: projectKey,
        // For an empty project: where files are recorded, and whether only its prompts are left
        filledProject: filled && filled.id !== projectKey ? { id: filled.id, name: filled.name } : null,
        onlyFromHistory: wrapped.sessions.length > 0 && wrapped.sessions.every((s) => s.fromPromptHistory),
        retention: wrapped.retention ? { defaultDays: wrapped.retention.defaultDays, setting: wrapped.retention.setting } : null
      };
      // How to open each session shown again in its own tool, and what that tool's undo reaches
      wrapped.network.sessions = {};
      for (const { sessionId, unread } of wrapped.network.prompts) {
        if (unread || wrapped.network.sessions[sessionId] || !opened.sessions.has(sessionId)) continue;
        const { source } = opened.sessions.get(sessionId);
        wrapped.network.sessions[sessionId] = { resume: resumeCommand(source, { platform: this.platformServices.platform }), undo: UNDO[toolOfSession(source)] || null };
      }
      wrapped.network.openFile = storyOf ? [...opened.files].find(([, p]) => keyOf(p) === keyOf(storyOf))?.[0] || null : null;
      this.openedNetwork = opened;
    }
    // A project's own skills: only in project folders this scan walked (the project-folders
    // permission), in the folder the app reads them from
    const projectList = [...(this.activeState.workspaces || []), ...recordProjects.values()].map((w) => ({ name: w.name, path: w.canonicalPath }));
    const adapterId = this.activeState.application?.adapterId;
    const projectSkillDirs = [
      ...(readsClaude ? [['.claude', 'skills']] : []),
      ...(adapterId === 'codex-cli' || addedHomes.some((h) => h.key === 'codex') ? [['.agents', 'skills']] : [])
    ];
    const walked = new Set((this.activeState.scan?.scannedLocations || []).map((p) => path.resolve(p)));
    const projectSkillFolders = projectSkillDirs.flatMap((dir) =>
      projectList
        .map((p, index) => ({ index, name: p.name, root: p.path, dir: p.path ? path.join(p.path, ...dir) : null }))
        .filter((p) => p.root && roots.some((r) => path.resolve(r) === path.resolve(p.root)) && walked.has(path.resolve(p.root)) &&
          !this.platformServices.isProtectedSystemPath(p.root))
    );
    wrapped.skillSources = skillUseBySource(wrapped.numbers.skills, readSkillSources(configHomes, { projectSkillFolders }), {
      projects: projectList
    });
    return wrapped;
  }

  /**
   * The network of prompts and files for the active scan (prompt-network.js): read like
   * Wrapped, from the same records and under the same rules, and kept nowhere.
   */
  async promptNetwork(options = {}) {
    return (await this.wrappedView({ ...options, network: true })).network;
  }

  /**
   * What one prompt changed in one file, as its record has it (change-text.js): read now, from
   * the one session, because the user opened that change, and kept nowhere (AGENTS.md rule 6).
   * Session, prompt and file are names from the network the window shows, never a path. Another
   * app's only while the user allows its prompts (`peerPrompts`); never of a file for keys,
   * passwords or sign-ins, nor of a protected place.
   */
  async promptChange({ sessionId, turn, file, peerPrompts = [] } = {}) {
    const opened = this.openedNetwork;
    if (!opened || opened.state !== this.activeState) throw new Error('NETWORK_NOT_OPEN');
    const session = opened.sessions.get(sessionId);
    const target = opened.files.get(file);
    if (!session || !target || !Number.isSafeInteger(turn) || turn < 0) throw new Error('UNKNOWN_CHANGE');
    if (session.peer && !(peerPrompts.includes(session.peer) && (this.activeState.peers || []).some((p) => p.key === session.peer))) throw new Error('UNKNOWN_CHANGE');
    if (holdsSecrets(target) || this.platformServices.isProtectedSystemPath(target)) return { withheld: true, changes: [] };
    const key = opened.keyOf(target);
    const { sessions } = await buildWrapped([session.source], { platformServices: this.platformServices, withLinks: true, textOf: (p) => opened.keyOf(p) === key });
    const changes = (sessions[0]?.links || []).filter((l) => l.kind === 'changed' && l.turn === turn && opened.keyOf(l.path) === key);
    return {
      withheld: false,
      changes: changes.map((l) => ({ at: l.time, by: l.how, subagent: Boolean(l.subagent), copy: opened.keyOf.copy(l.path), text: l.text ? previewOfText(l.text) : null }))
    };
  }

  /**
   * How the AI worked its way from one prompt to what it did: what it looked at, wrote, thought
   * and did, in order (prompt-reasoning.js). The only place where what an AI wrote is read
   * (AGENTS.md rule 6): now, of the one prompt the user opened, and kept nowhere. The window names
   * the prompt as the network it shows does; another app's only while the user allows its prompts.
   */
  async promptReasoning({ sessionId, turn, peerPrompts = [] } = {}) {
    const opened = this.openedNetwork;
    if (!opened || opened.state !== this.activeState) throw new Error('NETWORK_NOT_OPEN');
    const session = opened.sessions.get(sessionId);
    if (!session || !Number.isSafeInteger(turn) || turn < 0) throw new Error('UNKNOWN_PROMPT');
    if (session.peer && !(peerPrompts.includes(session.peer) && (this.activeState.peers || []).some((p) => p.key === session.peer))) throw new Error('UNKNOWN_PROMPT');
    const { sessions } = await buildWrapped([session.source], { platformServices: this.platformServices, withLinks: true, notesOf: turn });
    const flow = sessions[0];
    const prompt = flow?.prompts?.[turn];
    if (!prompt) throw new Error('UNKNOWN_PROMPT');
    // A file is named by its name only, and by its key where the window has it already
    const known = new Map([...opened.files].map(([key, p]) => [opened.keyOf(p), key]));
    const nameOf = (p) => ({ name: path.basename(p), key: known.get(opened.keyOf(p)) || null });
    return promptReasoning({ text: prompt.text, time: prompt.time, interrupted: prompt.interrupted, notes: flow.notes, calls: flow.calls.filter((c) => c.turn === turn), skills: flow.skillUses.filter((s) => s.turn === turn && !s.subagent && !s.looked), changed: flow.links.filter((l) => l.turn === turn && l.kind === 'changed').map((l) => l.path) }, nameOf);
  }

  /**
   * Which of the projects shown (`folders`) a file or a session's folder belongs to.
   *
   * A project can hold others (a session started in the home folder makes one of it). Work in an
   * inner one is that project's: told in the outer one it would miss what the scanned app did
   * there. So a file counts for the innermost project it is in (`all`: every project known), or
   * where the scanned app's own sessions shown here changed it too (`ownFiles`). In a folder that
   * holds everything, only what sessions started in that very folder did counts.
   */
  projectMatcher(folders, all, ownFiles, keyOf = this.fileKeys()) {
    const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
    const deepestFirst = (list) => list.filter((w) => w.canonicalPath).map((w) => ({ name: w.name, canonicalPath: w.canonicalPath, key: keyOf(w.canonicalPath) })).sort((a, b) => b.key.length - a.key.length);
    const places = deepestFirst(all);
    const byDepth = deepestFirst(folders);
    const holdsAll = (dir) => !this.isWalkableProjectFolder(dir) || isBroadUserFolder(dir, this.platformServices.homeDir);
    const innermost = (p) => {
      const key = p ? keyOf(p) : null;
      const place = key ? places.find((w) => inside(key, w.key)) : null;
      return place ? byDepth.find((w) => w.key === place.key) || null : null;
    };
    const projectOf = (p) => {
      const w = innermost(p);
      if (w && !holdsAll(w.canonicalPath)) return w;
      const key = p ? keyOf(p) : null;
      return ownFiles.has(key) ? byDepth.find((f) => inside(key, f.key)) || null : null;
    };
    const projectOfFolder = (dir) => {
      const w = innermost(dir);
      return w && (keyOf(dir) === w.key || !holdsAll(w.canonicalPath)) ? w : null;
    };
    // One spelling of a file for every app: inside a project, as the scan names that project
    const spelling = new Map();
    const spell = (p) => {
      const key = keyOf(p);
      if (!spelling.has(key)) {
        const place = places.find((w) => inside(key, w.key));
        const parts = keyOf.file(p).split(path.sep);
        spelling.set(key, place ? [place.canonicalPath, ...parts.slice(place.key.split(path.sep).length)].join(path.sep) : parts.join(path.sep));
      }
      return spelling.get(key);
    };
    const spellCall = (c) => ({ ...c, changed: c.changed.map(spell), read: c.read.map(spell), ...(c.agent ? { agent: c.agent.map(spellCall) } : {}) });
    const spelled = (flow) => ({
      ...flow,
      // A change in a worktree says nothing about the lines of the project's own copy
      links: (flow.links || []).map((l) => ({ ...l, path: spell(l.path), ...(l.change && keyOf.copy(l.path) ? { change: null } : {}) })),
      gitPlaced: (flow.gitPlaced || []).filter((g) => !keyOf.copy(g.path)).map((g) => ({ ...g, path: spell(g.path) })),
      calls: (flow.calls || []).map(spellCall)
    });
    // Of a session started in one of these projects: its work outside them. Who else changed such
    // a file is not looked up, so its story would have holes
    const elsewhere = (p) => !projectOf(p) && !innermost(p);
    return { innermost, projectOf, projectOfFolder, elsewhere, spelled, any: byDepth.length > 0 };
  }

  /**
   * The worktrees Codex and Cursor made for the sessions of a scan and of the other apps added to
   * it (discovery/app-worktrees.js). Git's files are read only with the dependency-folders
   * permission that scan had.
   */
  worktreesOf({ workspaces, sessions, peers, scan } = this.activeState) {
    if (!scan?.scope?.dependencyFolders) return new Map();
    const folders = new Set([...(workspaces || []).map((w) => w.canonicalPath), ...(sessions || []).map((s) => s.recordFolder), ...(peers || []).flatMap((p) => p.sessions.map((s) => s.folder))]);
    return appWorktrees(folders, this.platformServices);
  }

  /**
   * The one key of a file, however an app wrote its path: links in it followed, a worktree an app
   * made taken as its project (`worktrees`, besides Claude Code's), and one spelling (pathKey).
   * `file` is the path before that, and `copy` whether the path is in such a worktree.
   */
  fileKeys(worktrees = new Map()) {
    const out = outOfWorktrees(worktrees);
    const memo = new Map();
    const folders = new Map();
    // What is gone still has its place, by the folder that is there
    const real = (dir) => {
      if (!folders.has(dir)) {
        const up = path.dirname(dir);
        let at;
        try {
          at = fs.realpathSync(dir);
        } catch {
          at = up === dir ? dir : path.join(real(up), path.basename(dir));
        }
        folders.set(dir, at);
      }
      return folders.get(dir);
    };
    const look = (p) => {
      let found = memo.get(p);
      if (!found) {
        const file = real(path.resolve(out(withoutWorktree(p))));
        memo.set(p, (found = { file, key: this.platformServices.pathKey(file) }));
      }
      return found;
    };
    const keyOf = (p) => look(p).key;
    keyOf.file = (p) => look(p).file;
    keyOf.copy = (p) => out(withoutWorktree(p)) !== p;
    return keyOf;
  }

  /**
   * What the other apps the user added did in these projects (`matcher`), for the network. With
   * `withPrompts` (their keys, allowed by the user apart) an app's sessions are read like the
   * scan's own, now and in memory; else, and for a session whose prompts cannot be read, only when
   * it wrote which files is told, as kept with the scan. Nothing of it is added to the scan.
   */
  async peerNetworkFlows({ matcher, withPrompts = [], from = null, to = null, signal = null, opened = null }) {
    const { innermost, projectOf, projectOfFolder, elsewhere } = matcher;
    const shown = (w) => (w ? { name: w.name, path: w.canonicalPath } : null);
    const flows = [];
    for (const peer of matcher.any ? this.activeState.peers || [] : []) {
      const app = { key: peer.key, name: peer.name };
      const stretches = new Map();
      const startedHere = new Set(peer.sessions.filter((s) => projectOfFolder(s.folder)).map((s) => s.id));
      for (const s of peer.stretches || []) {
        const files = s.files.filter((f) => projectOf(f.path) || (startedHere.has(s.sessionId) && innermost(f.path)));
        if (files.length) (stretches.get(s.sessionId) || stretches.set(s.sessionId, []).get(s.sessionId)).push({ ...s, files });
      }
      const here = peer.sessions.filter((s) => stretches.has(s.id) || startedHere.has(s.id));
      const read = new Set();
      if (withPrompts.includes(peer.key)) {
        const spec = PEER_APPS.find((p) => p.key === peer.key);
        // The same places the scan read its records from, looked at again, and its prompt files
        const recordFolders = spec.recordFolders(this.platformServices).filter((dir) => !this.platformServices.isProtectedSystemPath(dir));
        const promptFiles = spec.promptFiles ? spec.promptFiles(this.platformServices) : [];
        const isFile = (p) => Boolean(fs.lstatSync(p, { throwIfNoEntry: false })?.isFile());
        const allowed = (p) => Boolean(p) && (promptFiles.includes(p) || this.platformServices.isWithinAuthorizedRoots(p, recordFolders)) && isFile(p);
        const sources = here
          .filter((s) => allowed(s.record.sourcePath))
          .map((s) => {
            const r = s.record;
            const session = { id: s.id, externalSessionId: r.externalSessionId, sourcePath: r.sourcePath, adapterId: r.adapterId, recordSource: r.recordSource, startedAt: s.startedAt, endedAt: s.endedAt };
            if (r.adapterId === 'cursor-ide') {
              const db = cursorGlobalDbFor(r.sourcePath);
              const transcript = [r.sourcePath, r.transcriptPath].find((p) => p && isCursorAgentTranscript(p) && allowed(p)) || null;
              session.cursor = { dbPath: db && allowed(db) ? db : null, transcriptPath: transcript, cwd: s.folder };
            }
            session.readRecords = r.recordSource ? (options = {}) => recordsOfSession(session, { ...options, definitions: this.scanDefinitions || undefined }) : null;
            return session;
          });
        const wrapped = await buildWrapped(sources, { platformServices: this.platformServices, signal, from, to, withLinks: true });
        const byId = new Map(here.map((s) => [s.id, s]));
        for (const flow of wrapped.sessions) {
          const s = byId.get(flow.sessionId);
          const home = projectOfFolder(s.folder);
          const project = home || projectOf(flow.links.find((l) => projectOf(l.path))?.path);
          if (!project) continue;
          read.add(s.id);
          opened?.set(`${peer.key}:${s.id}`, { source: sources.find((x) => x.id === s.id), peer: peer.key });
          // A session of another folder: only its prompts that touched these projects
          const kept = home ? null : new Set(flow.links.filter((l) => projectOf(l.path)).map((l) => l.turn));
          flows.push({ ...flow, links: flow.links.filter((l) => !elsewhere(l.path)), app, tool: toolOfSession(sources.find((x) => x.id === s.id)), sessionId: `${peer.key}:${s.id}`, project: shown(project), likely: Boolean(s.record.recordSource), onlyTurns: kept });
        }
      }
      for (const s of here) {
        if (read.has(s.id)) continue;
        for (const stretch of stretches.get(s.id) || []) {
          if (stretch.time !== null && ((from !== null && stretch.time < from) || (to !== null && stretch.time > to))) continue;
          flows.push({
            app,
            sessionId: `${peer.key}:${s.id}:${flows.length}`,
            project: shown(projectOfFolder(s.folder) || projectOf(stretch.files[0].path)),
            unread: true,
            numbers: { startedAt: Date.parse(s.startedAt || '') || null },
            prompts: [{ time: stretch.time, text: null }],
            links: stretch.files.flatMap((f) => (f.times.length ? f.times : [null]).map((time) => ({ turn: 0, path: f.path, kind: 'changed', how: 'tool', time, lines: null, likely: f.likely }))),
            calls: []
          });
        }
      }
    }
    return flows;
  }

  /** The shipped definitions and the user's own, read now; files that did not validate, with why. */
  appDefinitions() {
    return combinedDefinitions(this.definitionsDir);
  }

  rebuildActiveGraph() {
    if (!this.activeState.artifacts) {
      return;
    }
    this.activeState.promptCosts = computePromptCosts(this.activeState);
    const activeArtifacts = this.activeState.artifacts.filter((a) => !a.quarantined);
    const classificationResult = this.classificationEngine.classifyArtifacts({
      artifacts: activeArtifacts,
      application: this.activeState.application,
      replacedExtensionFolders: (this.activeState.editorExtensions || []).flatMap((e) => [...e.replaced])
    });
    this.activeState.artifactGroups = classificationResult.artifactGroups;
    this.activeState.graph = this.graphEngine.buildKnowledgeGraph({
      application: this.activeState.application,
      workspaces: this.activeState.workspaces,
      sessions: this.activeState.sessions,
      operations: this.activeState.operations,
      artifacts: this.activeState.artifacts,
      artifactGroups: this.activeState.artifactGroups,
      provenanceEdges: this.activeState.provenanceEdges,
      unknownOriginNodeId: this.activeState.unknownOriginNodeId,
      bulkFolders: this.activeState.scan?.bulkFolders || []
    });
  }
}
