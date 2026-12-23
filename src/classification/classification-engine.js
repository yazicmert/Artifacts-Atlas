import path from 'node:path';
import { keptFolderInAppHome, keptFolderDescription, isAppHomeTopLevelFile, PLUGIN_FOLDER_RX } from './app-folders.js';
import { CLAUDE_JSON_COPY } from '../discovery/claude-config.js';
import {
  ArtifactType,
  RiskCategory,
  ProvenanceConfidence,
  createCleanupRecommendationModel,
  createArtifactGroupModel
} from '../models/entities.js';
import { PlatformServices } from '../platform/platform-services.js';
import { toPathKey } from '../platform/path-keys.js';
import { editorFileKind } from './editor-paths.js';
import { knownPlace, placeRef } from './known-places.js';

const CREDENTIAL_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^(id_rsa|id_ed25519|credentials\.json|secrets\.json|\.netrc|\.npmrc)$/i,
  // Sign-in files of AI tools: Claude Code's .credentials.json, Codex's auth.json, OAuth tokens
  /^\.credentials(\.json)?$/i,
  /^auth\.json$/i,
  /^oauth[_-]?(creds|credentials|tokens?)(\.json)?$/i
];

// More names of such files, for never showing their text; they change no label
const SECRET_PATTERNS = [
  /^\.claude\.json/i,
  // MCP servers are often set up with their keys written in
  /^\.?(mcp|mcp_config|claude_desktop_config)\.json$/i,
  /^\.(git-credentials|pgpass|htpasswd|pypirc|dockercfg)$/i,
  /^(credentials|secrets?)(\.[a-z0-9]+)?$/i,
  /\.(tfvars|env|kdbx|ovpn|asc|gpg)$/i,
  /^id_[a-z0-9]+$/i,
  /service[_-]?account.*\.json$/i
];

/** Whether a file's name or folder says it holds keys, passwords or sign-ins. */
export function holdsSecrets(filePath) {
  const key = String(filePath || '').replace(/\\/g, '/');
  const name = key.split('/').pop();
  return [...CREDENTIAL_PATTERNS, ...SECRET_PATTERNS].some((rx) => rx.test(name)) || key.toLowerCase().includes('/.ssh/');
}

const CONFIG_FILENAMES = new Set([
  // AI tools' own settings and sign-in state
  '.claude.json',
  'settings.local.json',
  'claude_desktop_config.json',
  'config.toml',
  'mcp.json',
  '.mcp.json',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'tsconfig.json',
  'cargo.toml',
  'cargo.lock',
  'package.swift',
  'pyproject.toml',
  'requirements.txt',
  'settings.json',
  'config.json',
  'config.toml',
  'workspace.json',
  '.gitignore',
  'makefile',
  'dockerfile'
]);

const SOURCE_CODE_EXTENSIONS = new Set([
  '.swift',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.cs',
  '.html',
  '.css',
  '.scss',
  '.sql',
  '.sh',
  '.md'
]);

const MODEL_WEIGHT_EXTENSIONS = new Set([
  '.gguf',
  '.safetensors',
  '.onnx',
  '.pt',
  '.pth',
  '.ckpt',
  '.tflite',
  '.mlmodel'
]);

// Cache directories that Chromium / Electron based applications keep inside their own data
// folder. They count as dedicated cache directories only when they sit inside an application
// data container, never by name alone somewhere else on disk.
const APP_CONTAINER_MARKERS = [
  '/library/application support/',
  '/library/containers/',
  '/library/group containers/',
  // Windows: per-user application data
  '/appdata/roaming/',
  '/appdata/local/',
  '/appdata/locallow/'
];
const APP_CONTAINER_CACHE_DIRS = [
  '/cache/',
  '/cache_data/',
  '/dawncache/',
  '/dawngraphitecache/',
  '/dawnwebgpucache/',
  '/grshadercache/',
  '/graphitedawncache/',
  '/shadercache/',
  '/service worker/cachestorage/',
  '/service worker/scriptcache/',
  '/component_crx_cache/'
];

/**
 * The origin the risk rules may rely on. A link that comes only from a command a session ran
 * (a path it named as output, AGENTS.md rule 3) is shown, but it never makes a file safer to
 * remove: for risk it counts as unknown, so such a file is classified as it was without it.
 */
export function originForRisk(artifact) {
  return artifact.provenanceBasis === 'SHELL_OUTPUT' ? ProvenanceConfidence.UNKNOWN : artifact.provenanceConfidence;
}

export function isAppContainerCachePath(lowerPath) {
  // The first place any container marker appears (a loop: this runs for many files)
  let first = -1;
  for (const marker of APP_CONTAINER_MARKERS) {
    const at = lowerPath.indexOf(marker);
    if (at >= 0 && (first < 0 || at < first)) first = at;
  }
  if (first < 0) {
    return false;
  }
  const insideContainer = lowerPath.slice(first);
  return APP_CONTAINER_CACHE_DIRS.some((dir) => insideContainer.includes(dir));
}

// Claude Code's background jobs (`claude agents`): ~/.claude/jobs/<id>/ holds the job's record
// (its state, and a copy of the transcript it started from) and tmp/, the job's own temp folder,
// which it uses instead of /tmp and "is cleaned up when the job is deleted" (read from the
// published package). Packages a build fetched into it are checkouts it fetches again.
const JOB_RECORD_RX = /\/\.claude(?:-[^/]+)?\/jobs\/[^/]+\/[^/]+$/;
const JOB_TEMP_RX = /\/\.claude(?:-[^/]+)?\/jobs\/[^/]+\/tmp\//;
const DEPENDENCY_CHECKOUT_RX = /\/(?:sourcepackages\/checkouts|\.build\/checkouts|carthage\/checkouts|node_modules|pods)\//;

/** For a '/'-separated lower-case path: whether it is in a background job's temp folder, and in a fetched package there. */
export function jobTempContext(lowerPath) {
  if (!JOB_TEMP_RX.test(lowerPath)) return null;
  return { dependency: DEPENDENCY_CHECKOUT_RX.test(lowerPath.slice(lowerPath.search(JOB_TEMP_RX))) };
}

export class ClassificationEngine {
  constructor(options = {}) {
    this.platformServices = options.platformServices || new PlatformServices();
  }

  /**
   * Classifies all artifacts using multi-factor contextual rules (never extension alone)
   * and builds ArtifactGroup aggregations + CleanupRecommendations.
   */
  classifyArtifacts({ artifacts = [], application = null, replacedExtensionFolders = [] }) {
    // Versions of an editor's extensions it replaced, by its own list (discovery/editor-extensions.js)
    this.replacedExtensionFolders = replacedExtensionFolders;
    const recommendations = [];
    const groupsByKey = new Map();
    const seenInodesPerGroup = new Map();
    const gitRootCache = new Map();

    for (const artifact of artifacts) {
      const result = this.classifySingleArtifact(artifact, gitRootCache);
      artifact.gitRepositoryRoot = result.gitRepositoryRoot;
      artifact.artifactType = result.artifactType;
      artifact.cleanupClassification = result.riskCategory;
      artifact.cleanupExplanation = result.explanation;
      artifact.deletionConsequences = result.consequences;
      // What the place is, for the details pane and the review groups (known-places.js)
      artifact.knownPlace = placeRef(result.place);

      const groupKey = `${artifact.applicationId || 'workspace'}:${artifact.artifactType}`;
      if (!groupsByKey.has(groupKey)) {
        groupsByKey.set(
          groupKey,
          createArtifactGroupModel({
            name: formatArtifactTypeLabel(artifact.artifactType),
            categoryKey: groupKey,
            artifactType: artifact.artifactType,
            applicationId: artifact.applicationId || (application ? application.id : null),
            workspaceId: artifact.workspaceId,
            artifactIds: [],
            totalBytes: 0,
            deduplicatedBytes: 0,
            riskSummary: result.riskCategory
          })
        );
        seenInodesPerGroup.set(groupKey, new Set());
      }

      const group = groupsByKey.get(groupKey);
      group.artifactIds.push(artifact.id);
      group.totalBytes += artifact.sizeBytes;
      const groupInodes = seenInodesPerGroup.get(groupKey);
      const inodeKey = artifact.physicalInodeKey || artifact.canonicalPath;
      if (!groupInodes.has(inodeKey)) {
        groupInodes.add(inodeKey);
        group.deduplicatedBytes += artifact.sizeBytes;
      }
      group.riskSummary = elevateRisk(group.riskSummary, result.riskCategory);
      artifact.groupId = group.id;

      // A recommendation per file was never read back: the file carries its risk, explanation
      // and consequences itself, and a million files would hold a million copies
    }
    void createCleanupRecommendationModel;

    return {
      artifacts,
      artifactGroups: Array.from(groupsByKey.values()),
      recommendations
    };
  }

  /**
   * Classifies one artifact: contextual rules first, then a final safety clamp that can only
   * raise risk. `LOW` is granted only when every independent signal agrees it is disposable:
   * known (non-UNKNOWN) provenance, no shared/multi-session dependency, not source code inside a
   * workspace or Git repository, and not an arbitrary file inside a Git working tree.
   */
  classifySingleArtifact(artifact, gitRootCache = null) {
    const result = this.classifyWithKnownPlaces(artifact);
    const gitRepositoryRoot = this.platformServices.findGitRepositoryRoot(
      artifact.parentDir || path.dirname(artifact.canonicalPath),
      gitRootCache
    );
    result.gitRepositoryRoot = gitRepositoryRoot;

    // A Git working copy in a background job's temp folder that is not a package a build fetched
    // may hold commits that exist nowhere else: kept like the user's own work
    const logicalKey = (p) => toPathKey(this.platformServices?.logicalPath ? this.platformServices.logicalPath(p) : p).toLowerCase();
    const jobTemp = jobTempContext(logicalKey(artifact.canonicalPath));
    if (jobTemp && !jobTemp.dependency && gitRepositoryRoot && jobTempContext(`${logicalKey(gitRepositoryRoot)}/`) &&
        (result.riskCategory === RiskCategory.LOW || result.riskCategory === RiskCategory.REVIEW)) {
      return {
        ...result,
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.HIGH,
        explanation: 'In a Git working copy inside the temp folder of a Claude Code background job. It may hold changes or commits that were never pushed.',
        consequences: 'Removing it can lose work that exists nowhere else; push or copy what you need first.'
      };
    }

    if (result.riskCategory !== RiskCategory.LOW) {
      return result;
    }

    const ext = String(artifact.extension || '').toLowerCase();
    const insideProject = Boolean(gitRepositoryRoot || artifact.workspaceId);
    const escalations = [];

    // A `scratch` folder in a project is the user's, not the app's
    if (artifact.workspaceId && result.artifactType === ArtifactType.TEMP_FILE) escalations.push('it is in one of your project folders');

    if (originForRisk(artifact) === ProvenanceConfidence.UNKNOWN) {
      escalations.push(
        artifact.provenanceBasis === 'SHELL_OUTPUT'
          ? 'its only link to a session is a command the session ran'
          : 'its provenance is UNKNOWN'
      );
    }
    if ((artifact.sharedDependencyIndicators || []).length > 0 || (artifact.sessionIds || []).length > 1) {
      escalations.push('it is shared across hardlinks or multiple sessions');
    }
    if (SOURCE_CODE_EXTENSIONS.has(ext) && insideProject) {
      escalations.push(
        'it is a source-code file inside a workspace or Git repository (directory name alone does not prove it is disposable)'
      );
    } else if (gitRepositoryRoot && result.artifactType !== ArtifactType.REGENERABLE_CACHE) {
      escalations.push(
        `it lives inside the Git working tree at '${gitRepositoryRoot}' and may be tracked project content`
      );
    }

    if (escalations.length === 0) {
      return result;
    }

    return {
      ...result,
      riskCategory: RiskCategory.REVIEW,
      explanation: `Located in a ${formatArtifactTypeLabel(result.artifactType).toLowerCase()} container, but raised to REVIEW because ${escalations.join('; ')}.`,
      consequences:
        'If this file is project content or still referenced elsewhere, removing it may lose work or interrupt another session; inspect before quarantining.'
    };
  }

  /**
   * The '/'-separated path the rules read: below the home folder, so a folder above it (a home
   * under `/scratch/`, a user called `build`) never says what a file is. A file in a moved Claude
   * Code or Codex folder is read as if it were in ~/.claude or ~/.codex.
   */
  placeOf(filePath) {
    const key = toPathKey(this.platformServices?.logicalPath ? this.platformServices.logicalPath(filePath) : filePath);
    if (this.homeKeyFor !== this.platformServices?.homeDir) {
      this.homeKeyFor = this.platformServices?.homeDir;
      this.homeKey = this.homeKeyFor ? `${toPathKey(this.homeKeyFor).replace(/\/+$/, '').toLowerCase()}/` : null;
    }
    return this.homeKey && this.homeKey.length > 1 && key.toLowerCase().startsWith(this.homeKey) ? key.slice(this.homeKey.length - 1) : key;
  }

  /** The label the place alone gives, with everything else assumed in favour of removing the file. */
  classifyByPlace(filePath) {
    const name = path.basename(filePath);
    return this.classifyWithKnownPlaces({
      canonicalPath: filePath, name, extension: path.extname(name), workspaceId: null, provenanceConfidence: ProvenanceConfidence.INFERRED,
      sharedDependencyIndicators: [], sessionIds: [], evidence: []
    });
  }

  /**
   * The rules below, with what is known of the place (known-places.js): it explains a file they do
   * not recognise, and raises a label where the place holds what nobody makes again. Never lowers one.
   */
  classifyWithKnownPlaces(artifact) {
    const result = this.classifyByContextRules(artifact);
    const place = knownPlace(this.placeOf(artifact.canonicalPath).toLowerCase(), { inProject: Boolean(artifact.workspaceId) });
    if (!place) return result;
    // A file recognised as a session's record is known by more than its place
    if (result.artifactType === ArtifactType.SESSION_HISTORY && result.riskCategory === RiskCategory.HIGH) return { ...result, place };
    if (place.raise && elevateRisk(result.riskCategory, place.raise.raise) !== result.riskCategory) {
      const by = place.raise;
      return { artifactType: by.type || ArtifactType.USER_CONTENT, riskCategory: by.raise, explanation: by.what, consequences: by.lose, place };
    }
    if (result.artifactType === ArtifactType.UNKNOWN) {
      return { ...result, artifactType: place.raise?.type || result.artifactType, explanation: place.rule.what, consequences: place.rule.lose, place };
    }
    // Protected by its ending alone, in an app's folder: not a project's source
    if (result.byExtension) {
      return { ...result, explanation: 'A document or source file by its ending. Protected because someone may have written it.', consequences: place.rule.lose, place };
    }
    return { ...result, place };
  }

  classifyByContextRules(artifact) {
    // Matched as a '/'-separated key so the same rules read Windows paths
    const canonical = this.placeOf(artifact.canonicalPath);
    const lowerPath = canonical.toLowerCase();
    const fileName = artifact.name;
    const lowerName = fileName.toLowerCase();
    const ext = artifact.extension.toLowerCase();
    const hasSharedDeps = artifact.sharedDependencyIndicators.length > 0;
    const isMultiSession = artifact.sessionIds.length > 1;

    const jobTemp = jobTempContext(lowerPath);
    // VS Code and the editors built on it: what the file's place in their data folder says
    const editorKind = editorFileKind(lowerPath);

    // 0. The Git repositories Cline, Roo Code and Kilo Code keep to roll a task back. They are
    // not the user's, but one file of a repository cannot go without breaking it.
    if (editorKind === 'checkpoint' && lowerPath.includes('/.git')) {
      return {
        artifactType: ArtifactType.CHECKPOINT,
        riskCategory: RiskCategory.PROTECTED,
        explanation:
          'Part of a Git repository an AI extension keeps in its own storage to roll your files back to an earlier point of a task. Delete the task in the extension to remove it as a whole.',
        consequences: 'Removing single files breaks the checkpoints of every task that shares this repository.'
      };
    }

    // 1. Git repository & Git metadata -> PROTECTED (but a package a build fetched into a
    // background job's temp folder is fetched again: rule 2c below)
    if ((canonical.includes('/.git/') || lowerName === '.git' || lowerName === '.gitignore') && !jobTemp?.dependency) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.PROTECTED,
        explanation:
          'Protected Git repository metadata or version-control configuration. Never eligible for automated cleanup.',
        consequences: 'Deleting Git objects or refs will corrupt repository history and uncommitted state.'
      };
    }

    // 2. Credentials & Secrets -> PROTECTED
    if (CREDENTIAL_PATTERNS.some((rx) => rx.test(fileName)) || lowerPath.includes('/.ssh/')) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.PROTECTED,
        explanation:
          'Credential, environment secret, or cryptographic key material detected by path and naming policy.',
        consequences: 'Removing credentials can break authentication or permanently lose cryptographic keys.'
      };
    }

    // 2b. Copies Claude Code leaves of ~/.claude.json (a backup, a half-finished save) hold the
    // same MCP server keys and account details as the file itself -> PROTECTED like it
    if (CLAUDE_JSON_COPY.test(fileName)) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.PROTECTED,
        explanation:
          'A copy Claude Code made of its settings file (.claude.json): it can hold MCP server keys and your account details.',
        consequences: 'Removing it loses that copy of your settings and of the keys in it.'
      };
    }

    // 2d. An editor's data folder, where the place alone says what a file is
    const inEditor = editorKind ? classifyEditorFile(editorKind, lowerPath) : null;
    if (inEditor) return inEditor;
    if (this.replacedExtensionFolders?.length && this.replacedExtensionFolders.some((f) => artifact.canonicalPath.startsWith(f) && /[\\/]/.test(artifact.canonicalPath[f.length] || ''))) {
      return {
        artifactType: ArtifactType.DERIVED_DATA,
        riskCategory: RiskCategory.REVIEW,
        explanation: 'An earlier version of an extension. The editor\'s own list names a newer folder for it, and no profile uses this one.',
        consequences: 'The editor runs the version in its list. A window that has been open since before the update may need a reload.'
      };
    }

    // 2c. The temp folder of a Claude Code background job: made for the job and deleted with it,
    // so reviewable whatever the files are named; never LOW, since the job may still use it
    if (jobTemp) {
      return {
        artifactType: jobTemp.dependency ? ArtifactType.DERIVED_DATA : ArtifactType.TEMP_FILE,
        riskCategory: RiskCategory.REVIEW,
        explanation: jobTemp.dependency
          ? 'A package a build fetched into the temp folder of a Claude Code background job (claude agents). Claude Code deletes this folder with the job, and the build fetches the package again.'
          : 'In the temp folder of a Claude Code background job (claude agents), which the job uses instead of /tmp and Claude Code deletes with the job. Kept for review: the job may still be using it.',
        consequences: 'If the job is still running or is resumed, it may need these files again. They stay in the Quarantine until it is emptied.'
      };
    }

    // 3. Configuration files -> PROTECTED
    if (CONFIG_FILENAMES.has(lowerName)) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.PROTECTED,
        explanation:
          'Project or application configuration manifest required for builds, dependencies, or workspace state.',
        consequences: 'Removing configuration files breaks workspace resolution or resets user preferences.'
      };
    }

    // 4. Session History (.jsonl transcripts, composer ledgers, chat histories) -> HIGH
    const isSessionDir =
      lowerPath.includes('/.claude/projects/') ||
      lowerPath.includes('/.codex/sessions/') ||
      lowerPath.includes('/.codex/archived_sessions/') ||
      lowerPath.includes('/workspacestorage/') ||
      lowerName === 'composerdata.json' ||
      lowerName.includes('chat.history');

    // Records an app keeps of its conversations, read by where they are, never by their text:
    // Codex's thread database and prompt history, Claude Code's prompt history, Cursor's chat
    // databases and agent transcripts
    // Gemini CLI keeps saved chats and logs per project under ~/.gemini/tmp/<hash>/; Antigravity
    // (the app, its 2.x IDE and its CLI: antigravity/, antigravity-ide/, antigravity-cli/, and the antigravity-backup/ it leaves) keeps
    // each conversation under conversations/, the plans and notes its agent wrote for it under
    // brain/<id>/, and the user's notes on them under annotations/. None of it is made again.
    const isGeminiRecord =
      (lowerPath.includes('/.gemini/tmp/') && (lowerPath.includes('/chats/') || lowerName === 'logs.json' || lowerPath.includes('/checkpoints/'))) ||
      /\/\.gemini\/antigravity(-ide|-cli|-backup)?\/(conversations|brain|annotations)\//.test(lowerPath);
    const isSessionStore =
      isGeminiRecord ||
      // ChatGPT Classic's copies of conversations, and drafts that exist nowhere else
      /\/com\.openai\.chat\/(conversations|drafts)[^/]*\//.test(lowerPath) ||
      (lowerPath.includes('/.codex/') && (/^(state|thread_history|turn_metadata)(_\d+)?\.sqlite(-wal|-shm)?$/.test(lowerName) || lowerName === 'history.jsonl' || lowerName === 'session_index.jsonl')) ||
      // Claude Code's prompt history: what is left of a session after its record was deleted
      /\/\.claude(-[^/]+)?\/history\.jsonl$/.test(lowerPath) ||
      // A background job's record: its state and the transcript it started from
      (JOB_RECORD_RX.test(lowerPath) && lowerName !== 'tmp') ||
      (lowerPath.includes('/.cursor/projects/') && lowerPath.includes('/agent-transcripts/')) ||
      ((lowerPath.includes('/cursor/user/globalstorage/') || lowerPath.includes('/cursor/user/workspacestorage/')) &&
        /^state\.vscdb(\.backup)?(-wal|-shm)?$/.test(lowerName));

    if (
      (isSessionDir && (ext === '.jsonl' || lowerName.endsWith('.jsonl.zst') || lowerName === 'composerdata.json')) ||
      isSessionStore ||
      // A session's record, verified or only recognised by its shape, is never easy to remove
      artifact.evidence.some((e) => e.ruleId === 'provenance.verified.session_transcript' || e.ruleId === 'provenance.inferred.session_record')
    ) {
      return {
        artifactType: ArtifactType.SESSION_HISTORY,
        riskCategory: RiskCategory.HIGH,
        explanation: JOB_RECORD_RX.test(lowerPath)
          ? 'The record of a Claude Code background job (claude agents): its state and the conversation it started from.'
          : 'Authoritative AI conversation history and tool operation ledger. Contains irreplaceable local session records and provenance ground truth.',
        consequences:
          'Quarantining this file removes local conversation history and breaks verified provenance links for files created in this session.'
      };
    }

    // 4b. What people keep in an AI app's own folder: skills, agents, commands, memory and the
    // app's backups of their settings are theirs (PROTECTED); plug-ins can be installed again,
    // but only by the user (HIGH); a file directly in the app's folder is its settings or state
    const kept = keptFolderInAppHome(lowerPath);
    if (kept) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.PROTECTED,
        explanation: `${keptFolderDescription(kept)}. Kept by you, not made again by the app.`,
        consequences: 'Removing it loses what you set up; the app does not make it again.'
      };
    }
    if (PLUGIN_FOLDER_RX.test(lowerPath)) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.HIGH,
        explanation: 'A plug-in or extension you installed in the app.',
        consequences: 'Removing it uninstalls part of a plug-in; you would have to install it again.'
      };
    }
    // Images made in a Codex or ChatGPT chat stay here until the person moves them
    if (lowerPath.includes('/.codex/generated_images/')) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.HIGH,
        explanation: 'An image made for you in a chat. This may be its only copy.',
        consequences: 'Removing it loses the image; the app does not make it again.'
      };
    }
    if (isAppHomeTopLevelFile(lowerPath)) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.HIGH,
        explanation: 'A settings or state file directly in the app\'s own folder.',
        consequences: 'Removing it can reset the app\'s settings or sign you out.'
      };
    }


    // 5. Model Checkpoints -> HIGH
    const isCheckpointContext =
      lowerPath.includes('/checkpoints/') ||
      lowerPath.includes('/checkpoint-') ||
      lowerPath.includes('/shadow-workspace/') ||
      lowerPath.includes('/snapshots/') ||
      ext === '.ckpt';

    if (isCheckpointContext) {
      return {
        artifactType: ArtifactType.CHECKPOINT,
        riskCategory: RiskCategory.HIGH,
        explanation:
          'Model or workspace state checkpoint snapshot. May be required to roll back AI edits or resume training/evaluation.',
        consequences:
          'Removing checkpoints prevents reverting workspace state to earlier conversation milestones.'
      };
    }

    // 6. Model Weights & Training Datasets -> HIGH
    const isModelContext =
      MODEL_WEIGHT_EXTENSIONS.has(ext) ||
      lowerPath.includes('/models/') ||
      lowerPath.includes('/weights/') ||
      lowerPath.includes('/datasets/');

    if (isModelContext) {
      return {
        artifactType: ArtifactType.MODEL_DATA,
        riskCategory: RiskCategory.HIGH,
        explanation:
          'Local AI model weights, tokenizer blobs, or training/evaluation dataset.',
        consequences:
          'Removing model weights or datasets requires large re-downloads or loses custom local fine-tuning data.'
      };
    }

    // 7. Build Outputs & Derived Data (checked before source code so compiled .js in dist/ is BUILD_OUTPUT)
    const isBuildDir = /\/(dist|build|out|\.next|target|DerivedData)\//.test(canonical);
    if (isBuildDir) {
      const isSourceMapOrIndex = ext === '.map' || lowerName.endsWith('.d.ts');
      return {
        artifactType: isSourceMapOrIndex ? ArtifactType.DERIVED_DATA : ArtifactType.BUILD_OUTPUT,
        riskCategory: RiskCategory.REVIEW,
        explanation:
          'Compiled build output or derived bundle inside a workspace build directory. Usually regenerable via project build commands, but marked REVIEW to confirm no unscripted manual edits exist.',
        consequences:
          'Requires re-running the project build (`npm run build` / `swift build` / `cargo build`) before deployment.'
      };
    }

    // 8. Regenerable Caches (strict directory context check — never extension alone!)
    const isDedicatedCacheDir =
      lowerPath.includes('/library/caches/') ||
      lowerPath.includes('/cacheddata/') ||
      lowerPath.includes('/gpucache/') ||
      lowerPath.includes('/code cache/') ||
      lowerPath.includes('/.claude/statsig/') ||
      lowerPath.includes('/.codex/cache/') ||
      (lowerPath.includes('/.cache/') && !lowerPath.includes('/.cache/lm-studio/')) ||
      lowerPath.includes('/__pycache__/') ||
      isAppContainerCachePath(lowerPath);

    if (isDedicatedCacheDir) {
      const risk = hasSharedDeps || isMultiSession ? RiskCategory.REVIEW : RiskCategory.LOW;
      return {
        artifactType: ArtifactType.REGENERABLE_CACHE,
        riskCategory: risk,
        explanation:
          risk === RiskCategory.LOW
            ? 'Located inside a dedicated application cache directory with no shared cross-session dependencies. Can be safely regenerated by the host application.'
            : 'Located in a cache directory, but flagged for review because it shares a physical inode or multi-session reference.',
        consequences:
          'Application may take slightly longer on next launch while rebuilding cached metadata or bytecode.'
      };
    }

    // 9. Application & Session Logs (requires dedicated log directory context for LOW risk!)
    const isDedicatedLogDir =
      lowerPath.includes('/library/logs/') ||
      lowerPath.includes('/.claude/debug/') ||
      lowerPath.includes('/.codex/log/') ||
      lowerPath.includes('/cursor/logs/') ||
      editorKind === 'log';

    if (isDedicatedLogDir || ext === '.log') {
      const isSafeLogContainer =
        isDedicatedLogDir &&
        !hasSharedDeps &&
        !isMultiSession &&
        originForRisk(artifact) !== ProvenanceConfidence.UNKNOWN;

      return {
        artifactType: ArtifactType.LOG,
        riskCategory: isSafeLogContainer ? RiskCategory.LOW : RiskCategory.REVIEW,
        explanation: isSafeLogContainer
          ? 'Diagnostic log file inside a dedicated application log directory (`Library/Logs` or `.claude/debug`). Safe to quarantine once debugging is complete.'
          : 'Log file located inside a project workspace or lacking dedicated log-container isolation; review before removal because extension `.log` alone does not prove disposability.',
        consequences:
          'Historical diagnostic trace lines in this log file will be moved to quarantine.'
      };
    }

    // 10. Temporary Files (requires dedicated AI tool temp/scratch directory context for LOW risk!)
    const isDedicatedTempDir =
      lowerPath.includes('/.claude/shell-snapshots/') ||
      lowerPath.includes('/.codex/tmp/') ||
      lowerPath.includes('/library/caches/temporaryitems/') ||
      /\/(scratch|temp-work)\//.test(lowerPath);
    const hasTempNaming =
      ext === '.tmp' ||
      ext === '.temp' ||
      ext === '.bak' ||
      lowerName.startsWith('.tmp') ||
      lowerName.endsWith('~');

    if (isDedicatedTempDir || hasTempNaming) {
      // Safety invariant: extension alone (.tmp) outside a dedicated temp directory is REVIEW, never LOW!
      const isSafeTempContainer =
        isDedicatedTempDir &&
        !hasSharedDeps &&
        !isMultiSession &&
        originForRisk(artifact) !== ProvenanceConfidence.UNKNOWN;

      return {
        artifactType: ArtifactType.TEMP_FILE,
        riskCategory: isSafeTempContainer ? RiskCategory.LOW : RiskCategory.REVIEW,
        explanation: isSafeTempContainer
          ? 'Transient scratch file inside a dedicated AI tool temporary directory with verified/inferred tool ownership.'
          : 'File exhibits temporary naming (.tmp/.bak) or resides in a workspace folder without dedicated temp-container isolation; manual review required because filename extension alone does not guarantee safe deletion.',
        consequences: isSafeTempContainer
          ? 'No impact on finished sessions; transient shell snapshot or scratch buffer will be reclaimed.'
          : 'If an active process or user script relies on this file, removing it may interrupt an uncompleted task.'
      };
    }

    // 11. Saved Application State / WebKit Derived Data
    if (
      lowerPath.includes('/saved application state/') ||
      lowerPath.includes('/library/webkit/')
    ) {
      return {
        artifactType: ArtifactType.DERIVED_DATA,
        riskCategory: RiskCategory.REVIEW,
        explanation:
          'macOS window restoration state or embedded WebKit storage container.',
        consequences:
          'Resetting saved state clears remembered window geometry or embedded browser local storage.'
      };
    }

    // 12. Source Code & User Content inside Workspaces -> PROTECTED
    if (SOURCE_CODE_EXTENSIONS.has(ext) || lowerPath.includes('/src/') || lowerPath.includes('/sources/')) {
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: RiskCategory.PROTECTED,
        byExtension: !artifact.workspaceId,
        explanation: isMultiSession
          ? `Project source code or documentation modified across ${artifact.sessionIds.length} AI sessions. Protected from automated cleanup.`
          : 'Project source code or documentation file inside workspace. Protected from automated cleanup.',
        consequences:
          'Deleting source code or documentation causes immediate loss of application logic and project files.'
      };
    }

    // 13. Anything else inside a project folder is the user's own work (images, documents,
    // data). This rule only raises protection: without a recorded origin it is PROTECTED, and
    // a file a session recorded stays reviewable but is never LOW.
    if (artifact.workspaceId) {
      const confidence = originForRisk(artifact);
      return {
        artifactType: ArtifactType.USER_CONTENT,
        riskCategory: confidence === ProvenanceConfidence.UNKNOWN ? RiskCategory.PROTECTED : RiskCategory.REVIEW,
        explanation: artifact.provenanceBasis === 'SHELL_OUTPUT'
          ? 'File in a project folder that a command a session ran names as its output, so likely made with the app. Only a write tool call is a record; project files are your work, so it stays protected.'
          : confidence === ProvenanceConfidence.VERIFIED
            ? 'File in a project folder that an AI session created or changed. Kept for review because project files are your work, not the application\'s.'
            : confidence === ProvenanceConfidence.INFERRED
              ? 'File in a project folder that is likely related to this application. Kept for review because project files are your work.'
              : 'File in one of your project folders that no session recorded. Your own work; protected from cleanup.',
        consequences: 'Removing project files can lose work that exists nowhere else.'
      };
    }

    // 14. Fallback: Unknown Artifact Type
    return {
      artifactType: ArtifactType.UNKNOWN,
      riskCategory:
        originForRisk(artifact) === ProvenanceConfidence.UNKNOWN || hasSharedDeps
          ? RiskCategory.HIGH
          : RiskCategory.REVIEW,
      explanation:
        'Unclassified file with insufficient structural markers to prove regenerability. Preserved as high-caution by default.',
      consequences:
        'Unknown impact; inspect file contents and provenance before moving to quarantine.'
    };
  }
}

/** A file whose place in an editor's data folder says what it is, or null (the other rules decide). */
function classifyEditorFile(kind, lowerPath) {
  const made = (artifactType, riskCategory, explanation, consequences) => ({ artifactType, riskCategory, explanation, consequences });
  switch (kind) {
    case 'unsaved':
      return made(ArtifactType.USER_CONTENT, RiskCategory.PROTECTED, 'Where the editor keeps files you have not saved yet, so it can bring them back.', 'Removing it loses unsaved work that exists nowhere else.');
    case 'history':
      return made(ArtifactType.USER_CONTENT, RiskCategory.HIGH, 'The editor\'s local history: earlier versions of files you saved.', 'Removing it loses those earlier versions; Git may not have them.');
    case 'settings':
      return made(ArtifactType.USER_CONTENT, RiskCategory.PROTECTED, 'Your settings of the editor: preferences, keyboard shortcuts, snippets, prompts and profiles.', 'Removing it loses what you set up; the editor does not make it again.');
    case 'extension-settings':
      return made(ArtifactType.USER_CONTENT, RiskCategory.PROTECTED, 'Settings an AI extension keeps, such as its MCP servers. They can hold keys.', 'Removing it loses what you set up in the extension.');
    case 'state':
      // Cursor's hold its chats: the session rules below name them
      return lowerPath.includes('/cursor/user/')
        ? null
        : made(ArtifactType.USER_CONTENT, RiskCategory.HIGH, 'The editor\'s state database: open files and layout, what extensions remember, sign-ins, and the list of chats.', 'Removing it resets the editor and its extensions, and can hide chats that are still on disk.');
    case 'chat':
    case 'task':
      return made(ArtifactType.SESSION_HISTORY, RiskCategory.HIGH, 'A conversation with an AI extension, or what it keeps to list and resume one.', 'Removing it loses that conversation in the extension\'s history.');
    case 'chat-edits':
      return made(ArtifactType.CHECKPOINT, RiskCategory.HIGH, 'Copies of files from before and after a chat changed them, which the editor keeps to undo the chat\'s edits.', 'Removing it means the edits of that chat can no longer be undone from the editor.');
    case 'package':
      return made(ArtifactType.REGENERABLE_CACHE, RiskCategory.REVIEW, 'The package an extension was installed from. The editor downloads it again when it needs it.', 'Installing the same version again downloads it once more.');
    default:
      return null;
  }
}

function elevateRisk(current, candidate) {
  const rank = {
    [RiskCategory.LOW]: 1,
    [RiskCategory.REVIEW]: 2,
    [RiskCategory.HIGH]: 3,
    [RiskCategory.PROTECTED]: 4
  };
  return (rank[candidate] || 2) > (rank[current] || 1) ? candidate : current;
}

export function formatArtifactTypeLabel(type) {
  const labels = {
    [ArtifactType.REGENERABLE_CACHE]: 'Regenerable Caches',
    [ArtifactType.TEMP_FILE]: 'Temporary Files',
    [ArtifactType.LOG]: 'Diagnostic Logs',
    [ArtifactType.BUILD_OUTPUT]: 'Build Outputs',
    [ArtifactType.DERIVED_DATA]: 'Derived Data',
    [ArtifactType.SESSION_HISTORY]: 'Session Histories',
    [ArtifactType.USER_CONTENT]: 'Source & User Content',
    [ArtifactType.MODEL_DATA]: 'Model Weights & Datasets',
    [ArtifactType.CHECKPOINT]: 'State Checkpoints',
    [ArtifactType.UNKNOWN]: 'Unclassified Artifacts'
  };
  return labels[type] || 'Artifacts';
}
