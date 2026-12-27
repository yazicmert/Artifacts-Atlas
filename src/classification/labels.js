/** The words and the order of the labels a file can get. */
import { ArtifactType, ProvenanceConfidence, RiskCategory } from '../models/entities.js';

/** What a file is, how careful to be with it, why, and what is lost without it. */
export const label = (artifactType, riskCategory, explanation, consequences) => ({ artifactType, riskCategory, explanation, consequences });

const CARE = [RiskCategory.LOW, RiskCategory.REVIEW, RiskCategory.HIGH, RiskCategory.PROTECTED];

/** The label of the two that asks for more care. */
export const moreCareful = (a, b) => (CARE.indexOf(b) > CARE.indexOf(a) ? b : a);

/**
 * The origin the risk rules may rely on. A link that comes only from a command a session ran
 * (a path it named as output, AGENTS.md rule 3) is shown, but it never makes a file safer to
 * remove: for risk it counts as unknown, so such a file is classified as it was without it.
 */
export function originForRisk(artifact) {
  return artifact.provenanceBasis === 'SHELL_OUTPUT' ? ProvenanceConfidence.UNKNOWN : artifact.provenanceConfidence;
}

const TYPE_LABELS = {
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

export const formatArtifactTypeLabel = (type) => TYPE_LABELS[type] || 'Artifacts';
