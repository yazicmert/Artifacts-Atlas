/**
 * What the window, the command line and the background check ask of a home folder: scan it, show
 * the scan, clean up, tell how the work went. This class holds what they share (the engines, the
 * scan shown and what the user is about to confirm); each part of the work is in src/service/.
 */
import { PlatformServices } from './platform/platform-services.js';
import { AdapterRegistry } from './adapters/adapter-registry.js';
import { combinedDefinitions } from './adapters/app-definitions.js';
import { ApplicationDiscovery } from './discovery/application-discovery.js';
import { Scanner } from './scanner/scanner.js';
import { ArtifactIndexer } from './indexer/artifact-indexer.js';
import { ProvenanceEngine } from './provenance/provenance-engine.js';
import { ClassificationEngine } from './classification/classification-engine.js';
import { GraphEngine } from './graph/graph-engine.js';
import { computePromptCosts } from './graph/prompt-costs.js';
import { CleanupEngine, normalizeQuarantineWaits } from './cleanup/cleanup-engine.js';
import { SQLiteStore } from './persistence/sqlite-store.js';
import * as details from './service/node-details.js';
import * as facts from './service/scan-facts.js';
import * as moves from './service/cleanup-moves.js';
import * as scheduled from './service/scheduled-cleanups.js';
import { promptNetwork } from './service/network-view.js';
import { promptChange, promptReasoning } from './service/opened-prompt.js';
import { isWalkableProjectFolder } from './service/project-files.js';
import { ScanRun } from './service/scan-run.js';
import { wrappedView } from './service/wrapped-view.js';

// No limit on the files of one scan: every file is listed. The map and the UI work from
// summaries, and a listed file takes about 2 KB of memory, so a million files fit well within
// the backend's heap (raised by the launchers). A limit can still be set (maxFiles); past it
// files are measured, not listed.
export const DEFAULT_MAX_FILES = Infinity;

const nothingScanned = (isDemoEnvironment) => ({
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
  isDemoEnvironment
});

export class ArtifactAtlasService {
  constructor({ homeDir, platform, env, liveHome, tempBases, wslHomes, dbPath, quarantineRoot, ...options } = {}) {
    this.platformServices = new PlatformServices({ homeDir, platform, env, liveHome, tempBases, wslHomes });
    const { platformServices } = this;
    this.adapterRegistry = new AdapterRegistry();
    this.applicationDiscovery = new ApplicationDiscovery({ platformServices, adapterRegistry: this.adapterRegistry });
    this.scanner = new Scanner({ platformServices, maxFiles: options.maxFiles || DEFAULT_MAX_FILES });
    this.indexer = new ArtifactIndexer();
    this.provenanceEngine = new ProvenanceEngine();
    this.classificationEngine = new ClassificationEngine({ platformServices });
    this.graphEngine = new GraphEngine();
    this.sqliteStore = new SQLiteStore(dbPath || ':memory:');
    this.cleanupEngine = new CleanupEngine({ platformServices, sqliteStore: this.sqliteStore, quarantineRoot });
    this.setQuarantineWaits(options.quarantineWaits);

    // The user's own definitions of where other apps keep their session records (app-definitions.js)
    this.definitionsDir = options.definitionsDir || null;
    // The definitions the active scan read its records by: Wrapped and the first prompt use the same
    this.scanDefinitions = null;
    this.activeState = nothingScanned(Boolean(options.isDemoEnvironment));
    // What was worked out from it and holds until it changes (scan-facts.js)
    this.workedOut = new Map();

    // The scan going on, or the last one (scan-run.js)
    this.scanRun = null;
    this.currentScanAbortController = null;
    this.lastProgress = null;
    this.scanInProgress = false;

    // What the user is about to confirm (confirmations.js), and the network the window shows
    this.pendingCleanupReview = null;
    this.pendingUnusedCleanup = null;
    this.pendingPurge = null;
    this.openedNetwork = null;
  }

  /* ---------- the scan ---------- */

  /** Identifies a dropped or selected application without running it. */
  identifyApplication(bundlePath) {
    const app = this.applicationDiscovery.identifyApplication(bundlePath);
    this.activeState.application = app;
    return app;
  }

  /**
   * Finds the application's folders, reads its session records, walks what the user allowed and
   * makes origins, labels and the map of it (scan-run.js, which names the options).
   */
  async scanAndAnalyze(options = {}) {
    const run = new ScanRun(this, options);
    this.lastProgress = null;
    this.scanInProgress = true;
    try {
      return await run.run();
    } finally {
      // A refresh that gave way to a scan the user started does not end that one
      if (this.scanRun === run) this.scanInProgress = false;
    }
  }

  cancelActiveScan() {
    this.currentScanAbortController?.abort();
    return { cancelled: Boolean(this.currentScanAbortController) };
  }

  /** The shipped definitions and the user's own, read now; files that did not validate, with why. */
  appDefinitions() {
    return combinedDefinitions(this.definitionsDir);
  }

  isWalkableProjectFolder(folderPath) {
    return isWalkableProjectFolder(folderPath, this.platformServices);
  }

  /** Types and labels of these files; an editor's own list says which extension versions it replaced. */
  classify(artifacts, application, editorExtensions = []) {
    const replacedExtensionFolders = editorExtensions.flatMap((e) => [...e.replaced]);
    return this.classificationEngine.classifyArtifacts({ artifacts, application, replacedExtensionFolders });
  }

  /** The map of a state. */
  graphOf({ application, workspaces, sessions, operations, artifacts, artifactGroups, provenanceEdges, unknownOriginNodeId, scan }) {
    const bulkFolders = scan?.bulkFolders || [];
    return this.graphEngine.buildKnowledgeGraph({ application, workspaces, sessions, operations, artifacts, artifactGroups, provenanceEdges, unknownOriginNodeId, bulkFolders });
  }

  /** The map again, after files moved to the Quarantine or came back. */
  rebuildActiveGraph() {
    const state = this.activeState;
    if (!state.artifacts) return;
    state.promptCosts = computePromptCosts(state);
    const stillThere = state.artifacts.filter((a) => !a.quarantined);
    state.artifactGroups = this.classify(stillThere, state.application, state.editorExtensions).artifactGroups;
    state.graph = this.graphOf(state);
  }

  /* ---------- one mark on the map (node-details.js) ---------- */

  inspectNodeProvenance(nodeId) {
    return details.inspectNodeProvenance(this, nodeId);
  }

  readPromptOf(session) {
    return details.readPromptOf(this, session);
  }

  decorateLevelWithPrompts(level) {
    return details.decorateLevelWithPrompts(this, level);
  }

  describeNodePrompts(nodeId, options) {
    return details.describeNodePrompts(this, nodeId, options);
  }

  /* ---------- what is said of the scan (scan-facts.js) ---------- */

  reviewGroups(options) {
    return facts.reviewGroups(this, options);
  }

  folderTrends(history) {
    return facts.folderTrends(this, history);
  }

  cleanupHistory(choices) {
    return facts.cleanupHistory(this, choices);
  }

  spaceOutlook(options) {
    return facts.spaceOutlook(this, options);
  }

  keepScanNumbers(options) {
    return facts.keepScanNumbers(this, options);
  }

  menuSummary(options) {
    return facts.menuSummary(this, options);
  }

  explainFile(artifactId, options) {
    return facts.explainFile(this, artifactId, options);
  }

  /* ---------- the Quarantine (cleanup-moves.js) ---------- */

  /**
   * How long files wait in the Quarantine, as chosen in Settings. A cleanup already confirmed
   * keeps the date it was confirmed with; a list open for confirmation is checked again with
   * the new wait before anything is deleted.
   */
  setQuarantineWaits(waits) {
    this.quarantineWaits = normalizeQuarantineWaits(waits);
  }

  quarantineView(options) {
    return moves.quarantineView(this, options);
  }

  splitBySessionActivity(artifactIds) {
    return moves.splitBySessionActivity(this, artifactIds);
  }

  prepareCleanupReview(artifactIds = [], allowHighRiskSingleOverride = false) {
    return moves.prepareCleanupReview(this, artifactIds, allowHighRiskSingleOverride);
  }

  /** Moves the files of a confirmed review. */
  executeQuarantine(args) {
    const plan = moves.planQuarantine(this, args);
    const moved = plan.engineArgs ? this.cleanupEngine.executeQuarantine(plan.engineArgs) : null;
    return moves.finishQuarantine(this, plan, moved);
  }

  /**
   * The same move in batches, with a pause between them, so the app keeps answering while tens
   * of thousands of files move (a large selection takes minutes). onProgress gets { done, total }.
   */
  async executeQuarantineAsync(args, how = {}) {
    const plan = moves.planQuarantine(this, args);
    const moved = plan.engineArgs ? await this.cleanupEngine.executeQuarantineAsync(plan.engineArgs, how) : null;
    return moves.finishQuarantine(this, plan, moved);
  }

  restoreQuarantineEntry(args) {
    return moves.restoreQuarantineEntry(this, args);
  }

  restoreQuarantineBatch(args) {
    return moves.restoreQuarantineBatch(this, args);
  }

  preparePurge(options) {
    return moves.preparePurge(this, options);
  }

  purgeQuarantine(args) {
    return moves.purgeQuarantine(this, args);
  }

  /* ---------- cleanups with a deletion date (scheduled-cleanups.js) ---------- */

  prepareUnusedCleanup(options) {
    return scheduled.prepareUnusedCleanup(this, options);
  }

  cleanupSuggestions(options) {
    return scheduled.cleanupSuggestions(this, options);
  }

  prepareSuggestedCleanup(options) {
    return scheduled.prepareSuggestedCleanup(this, options);
  }

  executeUnusedCleanup(args) {
    return scheduled.executeUnusedCleanup(this, args);
  }

  /* ---------- how the work went ---------- */

  wrappedView(options) {
    return wrappedView(this, options);
  }

  promptNetwork(options) {
    return promptNetwork(this, options);
  }

  promptChange(asked) {
    return promptChange(this, asked);
  }

  promptReasoning(asked) {
    return promptReasoning(this, asked);
  }
}
