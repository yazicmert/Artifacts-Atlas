/**
 * Gives each file its label: what it is, how careful to be with it, why, and what is lost without
 * it. The rules by place come first (context-rules.js), then what is known of the folders of AI
 * apps (known-places.js), then a last check that can only ask for more care.
 */
import path from 'node:path';
import { countedOnce } from '../graph/files.js';
import { ArtifactType, RiskCategory, ProvenanceConfidence, createArtifactGroupModel } from '../models/entities.js';
import { toPathKey } from '../platform/path-keys.js';
import { PlatformServices } from '../platform/platform-services.js';
import { labelByContext } from './context-rules.js';
import { jobTempContext } from './job-folders.js';
import { knownPlace, placeRef } from './known-places.js';
import { formatArtifactTypeLabel, label, moreCareful, originForRisk } from './labels.js';
import { isSourceEnding } from './rules/your-work.js';

const { LOW, REVIEW, HIGH } = RiskCategory;

export class ClassificationEngine {
  constructor(options = {}) {
    this.platformServices = options.platformServices || new PlatformServices();
    // Versions of an editor's extensions it replaced, by its own list (discovery/editor-extensions.js)
    this.replacedExtensionFolders = [];
  }

  /** Labels the files, on the files themselves, and groups them by kind. */
  classifyArtifacts({ artifacts = [], application = null, replacedExtensionFolders = [] }) {
    this.replacedExtensionFolders = replacedExtensionFolders;
    const gitRootCache = new Map();
    const groups = new Map();
    for (const file of artifacts) {
      const result = this.classifySingleArtifact(file, gitRootCache);
      file.gitRepositoryRoot = result.gitRepositoryRoot;
      file.artifactType = result.artifactType;
      file.cleanupClassification = result.riskCategory;
      file.cleanupExplanation = result.explanation;
      file.deletionConsequences = result.consequences;
      // What the place is, for the details pane and the review groups (known-places.js)
      file.knownPlace = placeRef(result.place);
      addToGroup(groups, file, application);
    }
    return { artifacts, artifactGroups: [...groups.values()].map((g) => g.group) };
  }

  /**
   * The label of one file. `LOW` is granted only when every independent signal agrees that it is
   * disposable: a known origin, one session at most, no source code in a project and no arbitrary
   * file of a Git working tree.
   */
  classifySingleArtifact(file, gitRootCache = null) {
    const gitRepositoryRoot = this.platformServices.findGitRepositoryRoot(file.parentDir || path.dirname(file.canonicalPath), gitRootCache);
    const result = { ...this.classifyWithKnownPlaces(file), gitRepositoryRoot };
    if ((result.riskCategory === LOW || result.riskCategory === REVIEW) && this.isWorkingCopyOfJob(file, gitRepositoryRoot)) {
      return {
        ...result,
        ...label(ArtifactType.USER_CONTENT, HIGH,
          'In a Git working copy inside the temp folder of a Claude Code background job. It may hold changes or commits that were never pushed.',
          'Removing it can lose work that exists nowhere else; push or copy what you need first.')
      };
    }
    const doubts = result.riskCategory === LOW ? doubtsAbout(file, result) : [];
    if (!doubts.length) return result;
    return {
      ...result,
      riskCategory: REVIEW,
      explanation: `Located in a ${formatArtifactTypeLabel(result.artifactType).toLowerCase()} container, but raised to REVIEW because ${doubts.join('; ')}.`,
      consequences: 'If this file is project content or still referenced elsewhere, removing it may lose work or interrupt another session; inspect before quarantining.'
    };
  }

  /**
   * A Git working copy in a background job's temp folder that is not a package a build fetched
   * may hold commits that exist nowhere else: kept like the user's own work.
   */
  isWorkingCopyOfJob(file, gitRepositoryRoot) {
    if (!gitRepositoryRoot) return false;
    const jobTemp = jobTempContext(this.logicalKey(file.canonicalPath).toLowerCase());
    return Boolean(jobTemp && !jobTemp.dependency && jobTempContext(`${this.logicalKey(gitRepositoryRoot).toLowerCase()}/`));
  }

  /** The '/'-separated path; one in a moved Claude Code or Codex folder reads as if it were in ~/.claude or ~/.codex. */
  logicalKey(filePath) {
    return toPathKey(this.platformServices.logicalPath(filePath));
  }

  /**
   * The '/'-separated path the rules read: below the home folder, so a folder above it (a home
   * under `/scratch/`, a user called `build`) never says what a file is.
   */
  placeOf(filePath) {
    const { homeDir } = this.platformServices;
    if (this.homeKeyFor !== homeDir) {
      this.homeKeyFor = homeDir;
      this.homeKey = homeDir ? `${toPathKey(homeDir).replace(/\/+$/, '').toLowerCase()}/` : '';
    }
    const key = this.logicalKey(filePath);
    return this.homeKey.length > 1 && key.toLowerCase().startsWith(this.homeKey) ? key.slice(this.homeKey.length - 1) : key;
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
   * The rules by place, with what is known of the place (known-places.js): it explains a file they
   * do not recognise, and raises a label where the place holds what nobody makes again. Never lowers one.
   */
  classifyWithKnownPlaces(file) {
    const result = this.classifyByContextRules(file);
    const place = knownPlace(this.placeOf(file.canonicalPath).toLowerCase(), { inProject: Boolean(file.workspaceId) });
    if (!place) return result;
    // A file recognised as a session's record is known by more than its place
    if (result.artifactType === ArtifactType.SESSION_HISTORY && result.riskCategory === HIGH) return { ...result, place };
    const { rule, raise } = place;
    if (raise && moreCareful(result.riskCategory, raise.raise) !== result.riskCategory) {
      return { ...label(raise.type || ArtifactType.USER_CONTENT, raise.raise, raise.what, raise.lose), place };
    }
    if (result.artifactType === ArtifactType.UNKNOWN) {
      return { ...result, artifactType: raise?.type || result.artifactType, explanation: rule.what, consequences: rule.lose, place };
    }
    // Protected by its ending alone, in an app's folder: not a project's source
    if (result.byExtension) {
      return { ...result, explanation: 'A document or source file by its ending. Protected because someone may have written it.', consequences: rule.lose, place };
    }
    return { ...result, place };
  }

  classifyByContextRules(file) {
    return labelByContext(file, this.placeOf(file.canonicalPath), this.replacedExtensionFolders);
  }
}

/** Why a file whose place reads as disposable is looked at first all the same. */
function doubtsAbout(file, { artifactType, gitRepositoryRoot }) {
  const doubts = [];
  // A `scratch` folder in a project is the user's, not the app's
  if (file.workspaceId && artifactType === ArtifactType.TEMP_FILE) doubts.push('it is in one of your project folders');
  if (originForRisk(file) === ProvenanceConfidence.UNKNOWN) {
    doubts.push(file.provenanceBasis === 'SHELL_OUTPUT' ? 'its only link to a session is a command the session ran' : 'its provenance is UNKNOWN');
  }
  if (file.sharedDependencyIndicators.length > 0 || file.sessionIds.length > 1) doubts.push('it is shared across hardlinks or multiple sessions');
  if (isSourceEnding(file.extension.toLowerCase()) && (gitRepositoryRoot || file.workspaceId)) {
    doubts.push('it is a source-code file inside a workspace or Git repository (directory name alone does not prove it is disposable)');
  } else if (gitRepositoryRoot && artifactType !== ArtifactType.REGENERABLE_CACHE) {
    doubts.push(`it lives inside the Git working tree at '${gitRepositoryRoot}' and may be tracked project content`);
  }
  return doubts;
}

/** Files of one kind and app are a group; its label is the one that asks for the most care. */
function addToGroup(groups, file, application) {
  const key = `${file.applicationId || 'workspace'}:${file.artifactType}`;
  if (!groups.has(key)) {
    const group = createArtifactGroupModel({
      name: formatArtifactTypeLabel(file.artifactType),
      categoryKey: key,
      artifactType: file.artifactType,
      applicationId: file.applicationId || application?.id,
      workspaceId: file.workspaceId,
      riskSummary: file.cleanupClassification
    });
    groups.set(key, { group, newBytes: countedOnce() });
  }
  const { group, newBytes } = groups.get(key);
  group.artifactIds.push(file.id);
  group.totalBytes += file.sizeBytes;
  group.deduplicatedBytes += newBytes(file);
  group.riskSummary = moreCareful(group.riskSummary, file.cleanupClassification);
  file.groupId = group.id;
}
